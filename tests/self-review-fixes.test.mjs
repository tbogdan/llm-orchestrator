// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// RED-phase spec for the defects the self-review of 9 Dec 2026 found (S1-S8, S10, S13). Every test goes through the
// real gate (`handleHook`) or the real CLI, in a temporary project with its own state root and home.
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { noteDecision } from '../lib/decisions.mjs';
import { handleHook } from '../lib/flow-gate.mjs';
import { requestPath } from '../lib/request-file.mjs';
import { variantPackage } from './cost-registry-fixture.mjs';
import { FRONTIER_SWAP_REGISTRY } from './dispatch-fixture.mjs';

// The CLI runs from a scratch copy of the package whose registry has a cheaper swap onto tier F (the live one has none since
// Opus 5.6 undercuts every Fable 5.2 point): FRONTIER_SWAP_REGISTRY, tests/dispatch-fixture.mjs.
const CLI = `${variantPackage(FRONTIER_SWAP_REGISTRY)}bin/llm-orchestrator.mjs`;
const ROLE = (name) => `llm-orchestrator:${name}`;
const denied = (output) => (output?.hookSpecificOutput?.permissionDecision === 'deny' ? output.hookSpecificOutput.permissionDecisionReason : null);
const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('LLM_ORCHESTRATOR_') && !name.startsWith('CLAUDE') && name !== 'XDG_STATE_HOME'));
const quote = (word) => (/[\s"']/.test(word) ? JSON.stringify(word) : word);

/** A request that reads MODERATE: two interfaces, a few kilobytes. */
const MODERATE = (() => {
  const parts = ['Implement the following interfaces.'];
  for (let index = 0; index < 2; index += 1) parts.push(`### Interface ${index}\n\`\`\`python\ndef handler_${index}(value, strict=False):\n    ...\n\`\`\`\nIt raises ValueError when the value is invalid.`);
  let text = parts.join('\n\n');
  while (Buffer.byteLength(text) < 3000) text += '\nThe behaviour is described in prose here, with the surrounding context of the product.';
  return text;
})();

/**
 * A temp project with its own state root and home; the gate and the CLI share the session `s1`. `shell`, `tool` and `send`
 * go through `handleHook`; `cli` is a real command; `dispatch` is both, the way a session runs it.
 */
async function bench(t, { text = MODERATE, type = 'FEATURE', env: extraEnv = {}, git = true } = {}) {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'self-review-')));
  t.after(() => rm(base, { recursive: true, force: true }));
  const root = join(base, 'project');
  const home = join(base, 'home');
  const state = join(base, 'state');
  for (const directory of [...(git ? [join(root, '.git')] : [root]), home, state]) await mkdir(directory, { recursive: true });
  // The gate's clock follows the wall clock, always moving forward: a free-running clock that adds a second per call drifts ahead of the
  // real timestamps the CLI writes (decisions, verdicts) when the machine is loaded, and the order of those rows is what
  // the gate reads (tests/escalation.test.mjs uses the same clock).
  let now = Date.now();
  // A call in the same millisecond as the one before waits for the next, so that the clock is never ahead of the one the CLI reads.
  const tick = () => { while (Date.now() <= now); return (now = Math.max(Date.now(), now + 1)); };
  let calls = 0;
  const env = { LLM_ORCHESTRATOR_STATE: state, ...extraEnv };
  const send = (hook_event_name, extra = {}) => handleHook({ payload: { hook_event_name, session_id: 's1', cwd: root, tool_use_id: `t${++calls}`, prompt_id: `p${++calls}`, ...extra }, project: root, env, home, now: tick() });
  const tool = (tool_name, tool_input, extra = {}) => send('PreToolUse', { tool_name, tool_input, ...extra });
  const shell = (command, extra) => tool('Bash', { command }, extra);
  const file = requestPath(root, 's1');
  const cli = (args, more = {}) => spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', cwd: root, env: { ...cleanEnv(), HOME: home, LLM_ORCHESTRATOR_STATE: state, LLM_ORCHESTRATOR_SESSION: 's1', CLAUDE_PROJECT_DIR: root, ...more } });
  const printed = {};
  const b = { root, base, home, state, file, send, tool, shell, cli, printed, type };
  b.open = async ({ shards = 3 } = {}) => {
    await send('UserPromptSubmit', { prompt: text });
    await tool('Skill', { skill: 'orchestrate-core' });
    await shell(`llm-orchestrator run start --type ${type} --shards ${shards}`);
    assert.equal(cli(['run', 'start', '--type', type, '--shards', String(shards)]).status, 0);
  };
  b.dispatch = async (args, { json = true } = {}) => {
    const run = cli(['dispatch', ...args, '--harness', 'claude', ...(json ? ['--json'] : []), '--project', root]);
    await shell(`llm-orchestrator dispatch ${args.map(quote).join(' ')}`);
    const brief = json && run.status === 0 ? JSON.parse(run.stdout) : null;
    const role = args[args.indexOf('--role') + 1];
    if (brief && role) printed[role.replace(/^llm-orchestrator:/, '')] = brief.dispatch.agent_model;
    return { run, brief };
  };
  b.command = async (args) => {
    const run = cli(args);
    await shell(`llm-orchestrator ${args.map(quote).join(' ')}`);
    return run;
  };
  b.start = async (role, opts = {}) => {
    const { prompt = `Read ${file} first, then do the work.`, model: _ignored, ...rest } = opts;
    const model = Object.hasOwn(opts, 'model') ? opts.model : printed[role];
    await shell('llm-orchestrator budget spend --tier S --area none');
    return tool('Agent', { subagent_type: ROLE(role), description: `${role} shard`, name: `${role}-1`, prompt, ...(model === undefined ? {} : { model }), ...rest });
  };
  /** What \`dispatch\` records for a seat it printed (the way tests/equal-score-gate.test.mjs writes it: the registry is data in flux). */
  b.noted = async ({ role, phase, family, tier }) => {
    const written = await noteDecision(root, { kind: 'dispatch', role, phase, family, tier, declared_area: 'none', area: 'none' }, { env: { LLM_ORCHESTRATOR_SESSION: 's1' }, now: tick() });
    assert.equal(written, true, 'the run is open, so the decision is recorded');
  };
  b.state = async () => JSON.parse(await readFile(join(root, '.orchestrator-run', 'sessions', 's1.json'), 'utf8'));
  b.jsonl = async (name) => (await readFile(join(root, '.orchestrator-run', name), 'utf8').catch(() => '')).split('\n').filter(Boolean).flatMap((line) => { try { return [JSON.parse(line)]; } catch { return []; } });
  return b;
}

const TDD = ['--task-type', 'FEATURE', '--phase', 'tdd', '--role', ROLE('test-engineer'), '--area', 'none'];
const IMPLEMENT = () => ['--task-type', 'FEATURE', '--phase', 'implementation', '--role', ROLE('backend-fixer'), '--area', 'none'];
const REVIEW = () => ['--task-type', 'FEATURE', '--phase', 'review', '--role', ROLE('code-reviewer'), '--area', 'none'];
const PLAN = ['--task-type', 'FEATURE', '--phase', 'plan', '--role', ROLE('orchestrator'), '--area', 'none'];

/** A FEATURE run in which the failing test ran, an implementer started and changed a file, and a reviewer started. */
async function delivered(t) {
  const b = await bench(t);
  await b.open();
  await b.dispatch(TDD);
  assert.equal(denied(await b.start('test-engineer')), null, 'the test-engineer starts');
  await b.dispatch(IMPLEMENT());
  assert.equal(denied(await b.start('backend-fixer')), null, 'the implementer starts');
  await b.send('SubagentStart', { agent_id: 'fix1', agent_type: ROLE('backend-fixer') });
  await b.tool('Edit', { file_path: join(b.root, 'src/a.js'), old_string: 'a', new_string: 'b' }, { agent_id: 'fix1', agent_type: ROLE('backend-fixer') });
  await b.dispatch(REVIEW());
  assert.equal(denied(await b.start('code-reviewer')), null, 'the reviewer starts');
  await b.send('SubagentStart', { agent_id: 'rev1', agent_type: ROLE('code-reviewer') });
  return b;
}

// ------------------------------------------------------------------ S1: the fix-loop breaker is not a cosmetic command
const REOPEN = 'the reviewer missed the empty-cart case';
const BARE_BRIEF = (b) => `Read ${b.file} first, then fix the empty-cart case.`;
const CLASS_LEVEL_BRIEF = (b) => `Read ${b.file} first. Class-level step: every caller of totalOf() and every sibling path that rounds a total is listed in the plan: cart.mjs, invoice.mjs. Add one regression test at the invariant "total equals the sum of the rounded lines"; the reviewer runs that regression test.`;

/** Delivered work, an APPROVE, the debugging skill loaded, a plan dispatch and a --reopen implementation dispatch: the steps the model has cleared by commands alone. */
async function reopenedAfterApprove(t) {
  const b = await delivered(t);
  assert.equal((await b.command(['review', 'record', '--verdict', 'APPROVE'])).status, 0);
  await b.tool('Skill', { skill: 'superpowers:systematic-debugging' });
  await b.dispatch(PLAN);
  const reopened = await b.dispatch([...IMPLEMENT(), '--reopen', REOPEN]);
  assert.equal(reopened.run.status, 0, reopened.run.stderr);
  return b;
}

test('S1: after an APPROVE and a --reopen implementation dispatch, an implementer start is refused when only a plan dispatch ran and no plan subagent started', async (t) => {
  const b = await reopenedAfterApprove(t);
  const reason = denied(await b.start('backend-fixer', { prompt: BARE_BRIEF(b) }));
  assert.ok(reason, 'a plan dispatch with no plan subagent and a bare brief must not release the fix-loop breaker');
});

test('S1: the refusal that holds an implementer after a plan dispatch alone says what clears it: a started plan subagent, or a brief naming callers, siblings and a regression test', async (t) => {
  const b = await reopenedAfterApprove(t);
  const reason = denied(await b.start('backend-fixer', { prompt: BARE_BRIEF(b) })) ?? '';
  assert.notEqual(reason, '', 'the start is refused at all (see the test above)');
  assert.match(reason, /breaker/i, 'the refusal is the fix-loop breaker');
  assert.match(reason, /caller/i);
  assert.match(reason, /sibling/i);
  assert.match(reason, /regression test/i);
  assert.match(reason, /plan (sub)?agent|start(ed)? (a|the) plan/i, 'it names the plan subagent that clears it too');
});

test('S1: after a --reopen and a plan dispatch, an implementer whose brief names the callers, the siblings and a regression test starts', async (t) => {
  const b = await reopenedAfterApprove(t);
  assert.equal(denied(await b.start('backend-fixer', { prompt: CLASS_LEVEL_BRIEF(b) })), null);
});

test('S1: after a --reopen and a plan dispatch, an implementer starts once a plan subagent started after the plan dispatch', async (t) => {
  const b = await delivered(t);
  assert.equal((await b.command(['review', 'record', '--verdict', 'APPROVE'])).status, 0);
  await b.tool('Skill', { skill: 'superpowers:systematic-debugging' });
  await b.dispatch(PLAN);
  assert.equal(denied(await b.start('orchestrator')), null, 'the plan subagent starts');
  await b.send('SubagentStart', { agent_id: 'plan1', agent_type: ROLE('orchestrator') });
  await b.dispatch([...IMPLEMENT(), '--reopen', REOPEN]);
  assert.equal(denied(await b.start('backend-fixer', { prompt: BARE_BRIEF(b) })), null);
});



// ------------------------------------------------------------------ BUG_FIX helpers (S2, S3, S4)
// A writer seat is recorded the way `bin/dispatch.mjs` writes it (`noteDecision`: role, phase, family, tier), because which
// models the registry seats on the frontier tier is data in flux; the CLI's own routing is covered by the routing tests.
const FIX = 'fix the checkout total rounding in the cart';
const SUBAGENT = { agent_id: 'fix1', agent_type: ROLE('backend-fixer') };
const REVIEWER = { agent_id: 'rev1', agent_type: ROLE('code-reviewer') };
const BUG_REVIEW = ['--task-type', 'BUG_FIX', '--phase', 'review', '--role', ROLE('code-reviewer'), '--area', 'none'];

/** A BUG_FIX run whose writer was seated on `family` (tier `tier`) and changed a file. No reviewer has started yet. */
async function writerSeatedOn(t, family, tier) {
  const b = await bench(t, { type: 'BUG_FIX', text: FIX });
  await b.open();
  await b.noted({ role: 'backend-fixer', phase: 'fix', family, tier });
  assert.equal(denied(await b.start('backend-fixer', { model: family })), null, 'the printed seat starts');
  await b.send('SubagentStart', SUBAGENT);
  assert.equal(denied(await b.tool('Edit', { file_path: join(b.root, 'src/cart.mjs'), old_string: 'a', new_string: 'b' }, SUBAGENT)), null, 'the writer edits');
  return b;
}
/** A reviewer after the last change that ran a check. */
async function reviewedAfterChange(b) {
  await b.dispatch(BUG_REVIEW);
  assert.equal(denied(await b.start('code-reviewer')), null, 'the reviewer starts');
  await b.send('SubagentStart', REVIEWER);
  assert.equal(denied(await b.shell('npm test', REVIEWER)), null, 'the reviewer runs a check');
}
/** Enough main-thread work calls that `run close` owes the verification and the memory checkpoint. */
async function workCalls(b, count = 12) {
  for (let index = 0; index < count; index += 1) await b.shell(`ls src/dir${index}`);
}

// ------------------------------------------------------------------ S2: a dispatch no subagent started reserves nothing
// The ledger (`dispatches.jsonl`) is written by `dispatch` before the start. A dispatch the run never followed with a
// start (the model changed course, or the start was refused) must stop counting once the run is over: the frontier
// window and the dispatch count of `budget status` are what the next frontier decision reads. (A time limit for a run
// that stays open is not pinned here: the pinned release point is `run close`.)
// The seat that still swaps onto the frontier tier: a security review seat of code-reviewer (opus-5-6 xhigh -> fable-5-2 xhigh on the scratch registry).
// The orchestrator plan seat is opus-5-6 medium now and no longer swaps, so it cannot carry the frontier swap.
const FRONTIER_SWAP = [...BUG_REVIEW.slice(0, -1), 'security'];
const budgetStatus = (b) => JSON.parse(b.cli(['budget', 'status', '--json']).stdout);

test('S2: a frontier review dispatch that no subagent ever started counts in the window while the run is open (as a cheaper swap onto F: it uses the frontier cap)', async (t) => {
  const b = await bench(t);
  await b.open();
  const planned = await b.dispatch(FRONTIER_SWAP);
  assert.equal(planned.run.status, 0, planned.run.stderr);
  assert.equal(planned.brief.budget.frontier.tier, 'F', 'baseline: this review dispatch is a frontier seat');
  // The seat is the equal-score swap onto the frontier tier (ledger kind equal-score): a dispatch of the window, and it counts against the frontier cap.
  assert.equal(planned.brief.budget.kind, 'equal-score', 'baseline: the security review seat is the cheaper swap');
  const status = budgetStatus(b);
  assert.equal(status.dispatches, 1, 'baseline: the reservation is visible while the run is open');
  assert.equal(status.equal_score.count, 1);
  assert.equal(status.frontier.count, 1, 'and it uses the frontier cap: a swap onto tier F counts against it');
});

test('S2: once the run closes, a frontier dispatch that no subagent ever started no longer counts in the frontier window or the dispatch total', async (t) => {
  const b = await bench(t);
  await b.open();
  const planned = await b.dispatch(FRONTIER_SWAP);
  assert.equal(planned.brief.budget.frontier.tier, 'F', 'baseline: this review dispatch is a frontier seat');
  const close = await b.command(['run', 'close']);
  assert.equal(close.status, 0, close.stderr);
  const status = budgetStatus(b);
  assert.equal(status.frontier.count, 0, 'the unused frontier reservation is released at close');
  assert.equal(status.dispatches, 0, 'and so is its share of the dispatch total');
});

test('S2: a frontier dispatch whose subagent did start keeps counting after the run closes', async (t) => {
  const b = await writerSeatedOn(t, 'sonnet', 'S');
  const review = await b.dispatch([...BUG_REVIEW.slice(0, -1), 'security']);
  assert.equal(review.brief.budget.frontier.tier, 'F', 'baseline: a security review is seated on the frontier tier');
  assert.equal(denied(await b.start('code-reviewer')), null, 'the reviewer starts');
  await b.send('SubagentStart', REVIEWER);
  assert.equal(denied(await b.shell('npm test', REVIEWER)), null);
  // The definition of done (1.12.23): the change's impact map is settled before the close.
  assert.equal((await b.command(['impact', 'none', '--reason', 'one surface'])).status, 0, 'impact none');
  assert.equal(denied(await b.shell('llm-orchestrator run close')), null, 'the run closes');
  // The security review seat is the cheaper swap onto the frontier tier: it stays in the window and in the frontier count.
  assert.equal(review.brief.budget.kind, 'equal-score');
  assert.equal(budgetStatus(b).dispatches, 1, 'a started frontier seat is spent');
  assert.equal(budgetStatus(b).equal_score.count, 1);
  assert.equal(budgetStatus(b).frontier.count, 1, 'a started swap onto tier F keeps using the frontier cap');
});

// ------------------------------------------------------------------ S3: a frontier seat that is no consult owes no strategy card
const CARD = /strategy card/i;
const closeRefusal = async (b) => denied(await b.shell('llm-orchestrator run close')) ?? '';

test('S3: a writing seat that the equal-score rule put on the frontier tier owes no strategy card at run close', async (t) => {
  const b = await writerSeatedOn(t, 'fable', 'F');
  await reviewedAfterChange(b);
  assert.doesNotMatch(await closeRefusal(b), CARD, 'a card is written from an advisor consult; a writer on the cheapest equal-score model consulted nobody');
});

test('S3: an advisor consult still owes its strategy card at run close', async (t) => {
  const b = await writerSeatedOn(t, 'sonnet', 'S');
  await reviewedAfterChange(b);
  await b.noted({ role: 'advisor', phase: 'plan', family: 'fable', tier: 'F' });
  // E3: an advisor start waits for the look at the near cards and memory; "continue the advisor call" is recorded first.
  assert.equal((await b.command(['strategy', 'consider', '--task-type', 'BUG_FIX', '--phase', 'plan', '--none', '--reason', 'no card or memory note covers this decision', '--memory-checked'])).status, 0);
  assert.equal(denied(await b.start('advisor', { model: 'fable' })), null, 'the advisor starts');
  await b.send('SubagentStart', { agent_id: 'adv1', agent_type: ROLE('advisor') });
  assert.match(await closeRefusal(b), CARD);
});

test('S3: a decision phase on the frontier tier that no equal-score dispatch paid for is still a consult; a paid swap and a writing seat are not', async (t) => {
  const b = await bench(t);
  await b.open();
  await b.noted({ role: 'orchestrator', phase: 'plan', family: 'fable', tier: 'F' });
  assert.equal(denied(await b.start('orchestrator', { model: 'fable' })), null, 'the plan subagent starts on its printed seat');
  await b.send('SubagentStart', { agent_id: 'plan1', agent_type: ROLE('orchestrator') });
  assert.match(await closeRefusal(b), CARD, 'a decision on the frontier tier is a consult, and a consult owes its card');
  // The security review seat the equal-score rule seats on fable is the cheaper variant, not a consult (kind equal-score).
  const swapped = await bench(t);
  await swapped.open();
  const planned = await swapped.dispatch(FRONTIER_SWAP);
  assert.equal(planned.brief.budget.kind, 'equal-score', 'baseline: the security review seat is the cheaper swap');
  assert.equal(denied(await swapped.start('code-reviewer')), null);
  await swapped.send('SubagentStart', REVIEWER);
  assert.doesNotMatch(await closeRefusal(swapped), CARD, 'a paid swap consulted nobody');
  const writer = await writerSeatedOn(t, 'fable', 'F');
  await reviewedAfterChange(writer);
  assert.doesNotMatch(await closeRefusal(writer), CARD, 'the writing seat on the same tier consulted nobody');
});

// ------------------------------------------------------------------ S4: one refusal lists every missing item
// The first refusal of a run with several missing items already lists them all (the guard below); a later refusal of the
// same run is the one that drops the items it already named once, while they are still missing.
const ITEMS = [/verification\.checks/, /memory\.checkpoint/, /Independent review/, /Strategy card/];

/** A run with a writer's change, no reviewer after it, an advisor consult with no card, and no verification or memory call. */
async function manyMissing(t) {
  const b = await writerSeatedOn(t, 'sonnet', 'S');
  await workCalls(b);
  await b.noted({ role: 'advisor', phase: 'plan', family: 'fable', tier: 'F' });
  // E3: an advisor start waits for the look at the near cards and memory; "continue the advisor call" is recorded first.
  assert.equal((await b.command(['strategy', 'consider', '--task-type', 'BUG_FIX', '--phase', 'plan', '--none', '--reason', 'no card or memory note covers this decision', '--memory-checked'])).status, 0);
  assert.equal(denied(await b.start('advisor', { model: 'fable' })), null, 'the advisor starts');
  await b.send('SubagentStart', { agent_id: 'adv1', agent_type: ROLE('advisor') });
  return b;
}

test('S4: the first run close refusal lists the verification, the memory checkpoint, the review and the strategy card together', async (t) => {
  const b = await manyMissing(t);
  const reason = await closeRefusal(b);
  for (const item of ITEMS) assert.match(reason, item);
});

// The repeated refusal (`close_bounced`) deliberately does not re-block items the first refusal already named: that bounce
// design stays, so there is no test that the second refusal lists all four. Open work items (another shard's work) always block.

// ------------------------------------------------------------------ S5: a file outside the project root needs no run
const outsideOf = (b) => join(dirname(b.root), 'scratch', 'note.md');
const memoryOf = (b) => join(b.home, '.claude', 'projects', 'x', 'memory', 'note.md');

/** A session in a project: the prompt and the entrypoint skill, and no run. */
const projectEdit = (b) => b.tool('Edit', { file_path: join(b.root, 'src', 'a.js'), old_string: 'a', new_string: 'b' });
/** The first change with no run is a reminder, the next one is refused: this is the second. */
async function refusedProjectEdit(b) {
  await projectEdit(b);
  return denied(await projectEdit(b));
}

async function noRun(t) {
  const b = await bench(t);
  await b.send('UserPromptSubmit', { prompt: 'add a rounding helper to the cart total' });
  await b.tool('Skill', { skill: 'orchestrate-core' });
  return b;
}

test('S5: with no run open, a Write to a file outside the project root is not refused', async (t) => {
  const b = await noRun(t);
  // The gate reminds once and refuses from the second change on: both writes are outside the project.
  assert.equal(denied(await b.tool('Write', { file_path: outsideOf(b), content: 'a note' })), null);
  assert.equal(denied(await b.tool('Write', { file_path: outsideOf(b), content: 'a longer note' })), null);
});

test('S5: with no run open, an Edit of the harness memory file under the home directory is not refused, even after an in-project edit was refused', async (t) => {
  const b = await noRun(t);
  assert.ok(await refusedProjectEdit(b), 'baseline: an in-project edit with no run is refused');
  assert.equal(denied(await b.tool('Edit', { file_path: memoryOf(b), old_string: 'a', new_string: 'b' })), null);
});

test('S5: an edit outside the project root does not mark the session as working without a run', async (t) => {
  const b = await noRun(t);
  await b.tool('Write', { file_path: outsideOf(b), content: 'a note' });
  const state = await b.state();
  assert.equal(state.nudged, false, 'no reminder was owed for a file outside the project');
  assert.equal(state.worked_without_run, false);
});

test('S5: with no run open, an edit of a file inside the project is still refused', async (t) => {
  const b = await noRun(t);
  assert.match(await refusedProjectEdit(b) ?? '', /no orchestrate-core run (is )?open/);
});

// ------------------------------------------------------------------ S6: the phase the generic_role refusal advertises is accepted
// Reproduced as already fixed in this tree (tests/explore-phase.test.mjs routes every type): these two guard the coherence
// between the refusal text and `dispatch`, which the stale 1.12.20 plugin broke.
test('S6: dispatch --phase explore --role explore routes to a W seat and exits 0 for every typed run', async (t) => {
  const b = await bench(t);
  for (const type of ['FEATURE', 'BUG_FIX', 'REFACTOR', 'DEPLOY', 'CONFIG', 'OPS']) {
    const run = b.cli(['dispatch', '--task-type', type, '--phase', 'explore', '--role', 'explore', '--area', 'none', '--harness', 'claude', '--json', '--dry-run', '--project', b.root]);
    assert.equal(run.status, 0, `${type}: ${run.stderr}`);
    assert.equal(JSON.parse(run.stdout).dispatch.tier, 'W', type);
  }
});

test('S6: the phase and role the generic_role refusal names are accepted by dispatch', async (t) => {
  const b = await bench(t);
  await b.open();
  const reason = denied(await b.tool('Agent', { subagent_type: 'general-purpose', description: 'search', prompt: 'find where totalOf is defined' })) ?? '';
  const named = /--phase (\w+) --role (\w+)/.exec(reason);
  assert.ok(named, `the refusal names a phase and a role: ${reason}`);
  const run = b.cli(['dispatch', '--task-type', 'FEATURE', '--phase', named[1], '--role', named[2], '--area', 'none', '--harness', 'claude', '--dry-run', '--project', b.root]);
  assert.equal(run.status, 0, run.stderr);
});

// ------------------------------------------------------------------ S7: a dispatch row says which seat it dispatched
async function seatDispatched(t) {
  const b = await bench(t, { type: 'BUG_FIX', text: FIX });
  await b.open();
  const { run, brief } = await b.dispatch(['--task-type', 'BUG_FIX', '--phase', 'fix', '--role', ROLE('backend-fixer'), '--area', 'none', '--complexity', 'MODERATE', '--complexity-reason', 'one wrong constant in one function', '--score-margin', '20']);
  assert.equal(run.status, 0, run.stderr);
  assert.equal(typeof brief.dispatch.model, 'string', 'baseline: the dispatch printed a seat');
  return { b, seat: brief.dispatch };
}

test('S7: the dispatches.jsonl row of a dispatch carries the model and effort of the seat it printed', async (t) => {
  const { b, seat } = await seatDispatched(t);
  const rows = await b.jsonl('dispatches.jsonl');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].model, seat.model);
  assert.equal(rows[0].effort, seat.effort);
});

test('S7: the decisions.jsonl row of a dispatch carries the model and effort of the seat it printed', async (t) => {
  const { b, seat } = await seatDispatched(t);
  const rows = (await b.jsonl('decisions.jsonl')).filter((row) => row.kind === 'dispatch');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].model, seat.model);
  assert.equal(rows[0].effort, seat.effort);
});

// ------------------------------------------------------------------ S10: dogfooding on an older plugin than the tree
const RUNNING = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8')).version;
async function treeWith(t, pkg) {
  const b = await bench(t);
  await writeFile(join(b.root, 'package.json'), `${JSON.stringify(pkg)}\n`);
  return b;
}
const doctorNotes = (b) => {
  const run = b.cli(['doctor', '--project', b.root, '--harness', 'claude', '--home', b.home]);
  assert.equal(run.status, 0, run.stderr);
  return JSON.parse(run.stdout).flow.notes;
};

test('S10: doctor warns that the running package is older than the version in the package.json of this package\'s own working tree', async (t) => {
  const b = await treeWith(t, { name: 'llm-orchestrator', version: '99.0.0' });
  const note = doctorNotes(b).find((text) => /older than/.test(text));
  assert.ok(note, 'a note says the running package is older than the tree');
  assert.match(note, new RegExp(RUNNING.replaceAll('.', '\\.')));
  assert.match(note, /99\.0\.0/);
});

test('S10: doctor is silent about versions when the tree holds the version that runs', async (t) => {
  const b = await treeWith(t, { name: 'llm-orchestrator', version: RUNNING });
  assert.equal(doctorNotes(b).some((text) => /older than/.test(text)), false);
});

test('S10: doctor is silent about the version of a package that is not this package\'s own repo', async (t) => {
  const b = await treeWith(t, { name: 'some-other-app', version: '99.0.0' });
  assert.equal(doctorNotes(b).some((text) => /older than/.test(text)), false);
});

test('S10: the gate says at session start that the running package is older than this package\'s own working tree', async (t) => {
  const b = await treeWith(t, { name: 'llm-orchestrator', version: '99.0.0' });
  const output = await b.send('SessionStart', { source: 'startup' });
  assert.match(JSON.stringify(output), /older than/);
});

test('S10: the gate is silent at session start when the tree holds the version that runs', async (t) => {
  const b = await treeWith(t, { name: 'llm-orchestrator', version: RUNNING });
  assert.doesNotMatch(JSON.stringify(await b.send('SessionStart', { source: 'startup' })), /older than/);
});
