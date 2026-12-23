// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// Group 7 addendum: the orchestrator only advises, so a decision the model overrides in silence leaves no trace. These rows
// make a deviation declared and recorded (G7-12), compare the declared area with the files the implementers changed (G7-13),
// record the reviewer's verdict and stop a new implementer after an APPROVE (G7-14), take the brief as the router's input (R7-6) and put
// the evidence behind every dispatch decision in the brief (R7-7). One test per row (a row with several behaviours has one
// test per behaviour, suffixed a, b, c); every row id is in the test name.
//
// Everything runs through the real CLI (`bin/llm-orchestrator.mjs dispatch|report|review ...`) and the real `handleHook`, in
// temp projects, with the payload shapes Claude Code sends (tests/resume-round.test.mjs, tests/dispatch-fixture.mjs). Where a
// row spans the CLI and the gate, a step is done twice, as it is in a session: the command really runs (it writes the ledger)
// and the same command line goes through the PreToolUse hook (the gate sees it).
//
// Interfaces these tests fix where the matrix leaves them open (the implementer may choose the rest):
//   - `dispatch --decline-upgrade "<reason>"`: the tier below the step-up (`X T3` -> `S T3`), a `declined` entry in
//     `.orchestrator-run/dispatches.jsonl` (any key or value spelled `declined`) that carries the reason text;
//     `report` prints the declines (a line with `declin`, with the reason).
//   - The model the gate compares is the Agent tool `model` input against the family the last dispatch of that role printed
//     (`dispatch.agent_model`: sonnet, opus, haiku). A missing `model` is the harness default (the main thread's model); it
//     is refused when the dispatch printed another family (here `haiku`, the family of a read-only explore, which the
//     default of a main thread never is).
//   - An under-declaration is recorded in the dispatch ledger as an entry spelled `under-declared` / `underdeclared` /
//     `under_declared`; the review brief says it in a `decided:` or `why:` line that names the implementation dispatch,
//     `declared`, the declared area (`none`) and the real one (`auth`).
//   - `review record --verdict APPROVE|BLOCK [--findings N]`: exit 0, one record (the verdict, case aside) under
//     `.orchestrator-run/`; any other verdict, or a non-integer `--findings`, exits 1.
//   - `dispatch --brief-file <path>` prints a line that has the word `marker`; pasting that whole line into the subagent's
//     prompt satisfies the gate, as does the first line of the brief.
//   - R7-7 evidence lines: an earlier-tasks count (a line with `earlier`, `previous` or `prior` and the count), a cost
//     difference line (a `$` amount and a comparison word), a `to deviate:` line naming a flag, and for explore the settle
//     command `strategy explored ... --result same|different` and what is measured; at most 6 evidence lines of 180 chars.
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { handleHook } from '../lib/flow-gate.mjs';
import { requestPath } from '../lib/request-file.mjs';
import { fixture, linesWith } from './dispatch-fixture.mjs';

const CLI = fileURLToPath(new URL('../bin/llm-orchestrator.mjs', import.meta.url));
const denied = (output) => (output?.hookSpecificOutput?.permissionDecision === 'deny' ? output.hookSpecificOutput.permissionDecisionReason : null);

/** A request that reads MODERATE: two interfaces, a few kilobytes. A SIMPLE one owes no failing test first. */
const MODERATE = (() => {
  const parts = ['Implement the following interfaces.'];
  for (let index = 0; index < 2; index += 1) parts.push(`### Interface ${index}\n\`\`\`python\ndef handler_${index}(value, strict=False):\n    ...\n\`\`\`\nIt raises ValueError when the value is invalid.`);
  let text = parts.join('\n\n');
  while (Buffer.byteLength(text) < 3000) text += '\nThe behaviour is described in prose here, with the surrounding context of the product.';
  return text;
})();
const FIRST = 'fix the checkout total rounding in the cart';
const FAILED_REVIEW = ['implementation', 'review', 'implementation'];
const ROLE = (name) => `llm-orchestrator:${name}`;

const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('LLM_ORCHESTRATOR_') && !name.startsWith('CLAUDE') && name !== 'XDG_STATE_HOME'));
const quote = (word) => (/[\s"']/.test(word) ? JSON.stringify(word) : word);

/** Every JSON line of the project's dispatch ledger, read raw (an entry that is no dispatch is still an entry). */
async function ledgerEntries(project) {
  const text = await readFile(join(project, '.orchestrator-run', 'dispatches.jsonl'), 'utf8').catch(() => '');
  return text.split('\n').filter(Boolean).flatMap((line) => { try { return [JSON.parse(line)]; } catch { return []; } });
}
const mentions = (entries, pattern) => entries.filter((entry) => pattern.test(JSON.stringify(entry)));

/** Every file under `.orchestrator-run/` (the session state, the ledgers), as text, to find a record wherever it is kept. */
async function ledgerText(project) {
  const walk = async (directory) => (await Promise.all((await readdir(directory, { withFileTypes: true }).catch(() => [])).map(async (entry) => (entry.isDirectory()
    ? walk(join(directory, entry.name)) : readFile(join(directory, entry.name), 'utf8').catch(() => ''))))).flat();
  return (await walk(join(project, '.orchestrator-run'))).join('\n');
}

/**
 * A temp project with its own state root and home, the gate and the CLI in the same session (`s1`). `shell`, `tool` and
 * `send` go through `handleHook`; `cli` is a real command; `dispatch` is both, the way a session runs it. `start` starts a
 * subagent with the model the last dispatch of the role printed, as the brief tells the model to.
 */
async function bench(t, { text = MODERATE, type = 'FEATURE' } = {}) {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'group7-decisions-')));
  t.after(() => rm(base, { recursive: true, force: true }));
  const root = join(base, 'project');
  const home = join(base, 'home');
  const state = join(base, 'state');
  for (const directory of [join(root, '.git'), home, state]) await mkdir(directory, { recursive: true });
  // The gate's clock follows the wall clock, always moving forward: a free-running clock that adds a second per call drifts ahead of the
  // real timestamps the CLI writes (decisions, verdicts) when the machine is loaded, and the order of those rows is what
  // the gate reads (tests/escalation.test.mjs uses the same clock).
  let now = Date.now();
  // A call in the same millisecond as the one before waits for the next, so that the clock is never ahead of the one the CLI reads.
  const tick = () => { while (Date.now() <= now); return (now = Math.max(Date.now(), now + 1)); };
  let calls = 0;
  const env = { LLM_ORCHESTRATOR_STATE: state };
  const send = (hook_event_name, extra = {}) => handleHook({ payload: { hook_event_name, session_id: 's1', cwd: root, tool_use_id: `t${++calls}`, prompt_id: `p${++calls}`, ...extra }, project: root, env, home, now: tick() });
  const tool = (tool_name, tool_input, extra = {}) => send('PreToolUse', { tool_name, tool_input, ...extra });
  const shell = (command) => tool('Bash', { command });
  const file = requestPath(root, 's1');
  const cli = (args) => spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', cwd: root, env: { ...cleanEnv(), HOME: home, LLM_ORCHESTRATOR_STATE: state, LLM_ORCHESTRATOR_SESSION: 's1', CLAUDE_PROJECT_DIR: root } });
  const printed = {};
  const b = { root, home, state, file, send, tool, shell, cli, printed };
  /** The prompt, the entrypoint skill and the run start: the way a run opens. */
  b.open = async (shards = '3') => {
    await send('UserPromptSubmit', { prompt: text });
    await tool('Skill', { skill: 'orchestrate-core' });
    await shell(`llm-orchestrator run start --type ${type} --shards ${shards}`);
    assert.equal(cli(['run', 'start', '--type', type, '--shards', shards]).status, 0);
  };
  /** A dispatch: really run (its brief is the result) and seen by the gate. `args` is the CLI argument list. */
  b.dispatch = async (args, { json = true } = {}) => {
    const run = cli(['dispatch', ...args, '--harness', 'claude', '--explain', ...(json ? ['--json'] : []), '--project', root]);
    await shell(`llm-orchestrator dispatch ${args.map(quote).join(' ')}`);
    const brief = json && run.status === 0 ? JSON.parse(run.stdout) : null;
    const role = args[args.indexOf('--role') + 1];
    if (brief && role) printed[role.replace(/^llm-orchestrator:/, '')] = brief.dispatch.agent_model;
    return { run, brief };
  };
  /** The command, really run and seen by the gate. */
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
  b.state = async () => JSON.parse(await readFile(join(root, '.orchestrator-run', 'sessions', 's1.json'), 'utf8'));
  b.ledger = () => ledgerEntries(root);
  return b;
}

const TDD = ['--task-type', 'FEATURE', '--phase', 'tdd', '--role', ROLE('test-engineer'), '--area', 'none'];
const IMPLEMENT = (area = 'none') => ['--task-type', 'FEATURE', '--phase', 'implementation', '--role', ROLE('backend-fixer'), '--area', area];
const REVIEW = (area = 'none') => ['--task-type', 'FEATURE', '--phase', 'review', '--role', ROLE('code-reviewer'), '--area', area];
const PLAN = ['--task-type', 'FEATURE', '--phase', 'plan', '--role', ROLE('orchestrator'), '--area', 'none'];

/**
 * A FEATURE run in which the failing test ran, an implementer (`fix1`) started and changed `edit`, and a reviewer (`rev1`)
 * then started: the work is delivered. Every start passes the model its dispatch printed, so these steps stand whatever the
 * gate checks of it.
 */
async function delivered(t, { area = 'none', edit = 'src/a.js', shards = '3' } = {}) {
  const b = await bench(t);
  await b.open(shards);
  await b.dispatch(TDD);
  assert.equal(denied(await b.start('test-engineer')), null, 'the test-engineer starts');
  await b.dispatch(IMPLEMENT(area));
  assert.equal(denied(await b.start('backend-fixer')), null, 'the implementer starts');
  await b.send('SubagentStart', { agent_id: 'fix1', agent_type: ROLE('backend-fixer') });
  await b.tool('Edit', { file_path: join(b.root, edit), old_string: 'a', new_string: 'b' }, { agent_id: 'fix1', agent_type: ROLE('backend-fixer') });
  return b;
}
/** The reviewer of a delivered run: dispatched at `area`, started. */
async function reviewed(b, area = 'none') {
  const review = await b.dispatch(REVIEW(area));
  assert.equal(review.run.status, 0, review.run.stderr);
  assert.equal(denied(await b.start('code-reviewer')), null, 'the reviewer starts');
  await b.send('SubagentStart', { agent_id: 'rev1', agent_type: ROLE('code-reviewer') });
  return review.brief;
}
/** What is owed before the next implementer round besides the decision under test: the plan (dispatched and started) and the debugging skill. */
async function readyForNextRound(b) {
  await b.dispatch(PLAN);
  // A plan dispatch alone is a command: the fix-loop breaker waits for a plan subagent that started after it.
  assert.equal(denied(await b.start('orchestrator')), null, 'the plan subagent starts');
  await b.send('SubagentStart', { agent_id: 'plan1', agent_type: ROLE('orchestrator') });
  await b.tool('Skill', { skill: 'superpowers:systematic-debugging' });
}

// ------------------------------------------------------------------ G7-12
test('G7-12a: dispatch --decline-upgrade routes to the tier below the step-up, records a declined entry with the reason, and report lists it', async (t) => {
  const f = await fixture(t, { request: FIRST, rounds: FAILED_REVIEW });
  const reason = 'the failing case is one wrong constant, a bigger model adds cost and no insight';
  const args = ['dispatch', '--task-type', 'BUG_FIX', '--phase', 'fix', '--role', 'backend-fixer', '--area', 'none', '--harness', 'claude', '--project', f.project];
  const routed = JSON.parse(f.run('llm-orchestrator.mjs', [...args, '--dry-run', '--json']).stdout);
  assert.equal(routed.dispatch.routed_pair, 'X T3', 'baseline: the round after a failed review steps up to X T3');

  // --score-margin off: the decline is what is tested, not the equal-score swap that follows on the lower tier.
  const declined = f.run('llm-orchestrator.mjs', [...args, '--decline-upgrade', reason, '--score-margin', 'off', '--json']);
  assert.equal(declined.status, 0, `dispatch --decline-upgrade exited ${declined.status}: ${declined.stderr}`);
  const brief = JSON.parse(declined.stdout);
  assert.equal(brief.dispatch.tier, 'S', 'the tier below the upgrade');
  assert.equal(brief.dispatch.agent_model, 'sonnet');
  const entries = await ledgerEntries(f.project);
  const entry = mentions(entries, /declined/);
  assert.equal(entry.length, 1, `one declined entry in dispatches.jsonl: ${JSON.stringify(entries)}`);
  assert.match(JSON.stringify(entry[0]), /one wrong constant/, 'the entry carries the reason');

  // `report` reads the closed runs; one row is enough for it to print its sections.
  await writeFile(join(f.project, '.orchestrator-run', 'history.jsonl'), `${JSON.stringify({ ended_at: '2026-12-03T10:00:00.000Z', rounds: 1, complaints: 0 })}\n`);
  const report = f.run('llm-orchestrator.mjs', ['report', '--project', f.project]);
  assert.equal(report.status, 0, report.stderr);
  const lines = linesWith(report.stdout, /declin/i);
  assert.equal(lines.length >= 1, true, `report lists no decline:\n${report.stdout}`);
  assert.match(report.stdout, /one wrong constant/, 'and says why');
});

test('G7-12b: the gate refuses a subagent start whose Agent model differs from the model the last dispatch of the role printed', async (t) => {
  const b = await bench(t);
  await b.open();
  const { brief } = await b.dispatch([...TDD, '--score-margin', 'off']);
  assert.equal(brief.dispatch.agent_model, 'sonnet', 'baseline: a test-engineer is routed to S T2');
  const reason = denied(await b.start('test-engineer', { model: 'opus' }));
  assert.ok(reason, 'a start on opus where sonnet was printed is refused');
  assert.match(reason, /sonnet/, 'the refusal names the model the dispatch printed');
  assert.match(reason, /opus/, 'and the one that was passed');
  assert.equal(denied(await b.start('test-engineer', { model: 'sonnet' })), null, 'the printed model starts');
});

test('G7-12c: a start with no model input is the harness default, and is refused when the dispatch printed another model', async (t) => {
  const b = await bench(t);
  await b.open();
  const { brief } = await b.dispatch(['--task-type', 'FEATURE', '--phase', 'plan', '--role', ROLE('explore'), '--area', 'none']);
  assert.equal(brief.dispatch.agent_model, 'haiku', 'baseline: a read-only explore is routed to the cheapest seat');
  const reason = denied(await b.start('explore', { model: undefined }));
  assert.ok(reason, 'no model: the default runs, not the printed haiku');
  assert.match(reason, /haiku/);
  assert.equal(denied(await b.start('explore', { model: 'haiku' })), null, 'the printed model starts');
});

test('G7-12d: after a declined upgrade the declined tier starts, the upgraded model does not', async (t) => {
  // One planned shard, so that the round after the review is a fix round, not the next shard of the plan.
  const b = await delivered(t, { shards: '1' });
  await reviewed(b);
  await readyForNextRound(b);
  const plain = JSON.parse(b.cli(['dispatch', ...IMPLEMENT(), '--score-margin', 'off', '--harness', 'claude', '--json', '--dry-run', '--project', b.root]).stdout);
  assert.equal(plain.dispatch.tier, 'X', 'baseline: the round after a review steps up from S T2 to X');
  assert.equal(plain.dispatch.agent_model, 'opus');
  const asked = await b.dispatch([...IMPLEMENT(), '--score-margin', 'off', '--decline-upgrade', 'the next case is a one-line constant, no upgrade needed']);
  assert.equal(asked.run.status, 0, `dispatch --decline-upgrade exited ${asked.run.status}: ${asked.run.stderr}`);
  assert.equal(asked.brief.dispatch.tier, 'S', 'the round after the review would step up to X; declined, it stays on S');
  assert.equal(asked.brief.dispatch.agent_model, 'sonnet');
  const reason = denied(await b.start('backend-fixer', { model: 'opus' }));
  assert.ok(reason, 'the upgraded model was declined: starting it is a silent override');
  assert.match(reason, /sonnet/);
  assert.equal(denied(await b.start('backend-fixer', { model: 'sonnet' })), null, 'the declined tier starts');
});

// ------------------------------------------------------------------ G7-13
test('G7-13: a review dispatch compares the area of the files the implementers changed with the declared one: it routes at the real floor, says why, and the ledger records the under-declaration', async (t) => {
  const b = await delivered(t, { area: 'none', edit: 'src/auth/session.ts' });
  assert.deepEqual((await b.state()).signals?.risk_files, ['src/auth/session.ts'], 'baseline: the gate kept the risk file the implementer changed');
  assert.equal(mentions(await b.ledger(), /under.?declar/i).length, 0, 'nothing is recorded before the review');
  const review = await b.dispatch(REVIEW('none'));
  assert.equal(review.run.status, 0, review.run.stderr);
  assert.equal(review.brief.dispatch.routed_pair, 'X T4', 'the auth review floor applies');
  const said = [...review.brief.decided, ...review.brief.notes, ...review.brief.dispatch.why].filter((line) => /declared/i.test(line) && /implement/i.test(line) && /\bauth\b/.test(line) && /\bnone\b/.test(line));
  assert.equal(said.length >= 1, true, `no line says the implementation dispatch declared none while its files imply auth:\n${JSON.stringify([...review.brief.decided, ...review.brief.notes])}`);
  const recorded = mentions(await b.ledger(), /under.?declar/i);
  assert.equal(recorded.length, 1, `the ledger records the under-declaration once: ${JSON.stringify(await b.ledger())}`);
  assert.match(JSON.stringify(recorded[0]), /auth/);
  assert.match(JSON.stringify(recorded[0]), /none/);
});

test('G7-13: a declared area that already matches the changed files is no under-declaration: nothing is said or recorded', async (t) => {
  const b = await delivered(t, { area: 'auth', edit: 'src/auth/session.ts' });
  const review = await b.dispatch(REVIEW('none'));
  assert.equal(review.run.status, 0, review.run.stderr);
  assert.equal(mentions(await b.ledger(), /under.?declar/i).length, 0);
  assert.equal([...review.brief.decided, ...review.brief.notes].some((line) => /under.?declar/i.test(line)), false);
});

// ------------------------------------------------------------------ G7-14
test('G7-14a: `review record --verdict APPROVE|BLOCK [--findings N]` records the verdict; any other verdict or a non-integer count is refused', async (t) => {
  const b = await bench(t);
  await b.open();
  assert.doesNotMatch(await ledgerText(b.root), /approve/i, 'baseline: no verdict is recorded');
  const approve = b.cli(['review', 'record', '--verdict', 'APPROVE', '--findings', '0']);
  assert.equal(approve.status, 0, `review record exited ${approve.status}: ${approve.stderr}${approve.stdout}`);
  assert.match(await ledgerText(b.root), /approve/i, 'the verdict is in the ledger');
  assert.equal(b.cli(['review', 'record', '--verdict', 'BLOCK']).status, 0, '--findings is optional');
  assert.equal(b.cli(['review', 'record', '--verdict', 'BLOCK', '--findings', '2']).status, 0, 'a BLOCK carries its findings');
  // An APPROVE means the review found nothing: one with findings is refused (tests/review-minors-fail.test.mjs).
  for (const bad of [['--verdict', 'MAYBE'], ['--verdict', 'APPROVE', '--findings', 'two'], ['--verdict', 'APPROVE', '--findings', '2'], []]) {
    const run = b.cli(['review', 'record', ...bad]);
    assert.equal(run.status, 1, `review record ${bad.join(' ')} must be refused: ${run.stdout}`);
  }
});

test('G7-14b: a review dispatch on a security area tells the reviewer or the main thread to run `review record --verdict`', async (t) => {
  const f = await fixture(t);
  const run = f.dispatch(['--task-type', 'FEATURE', '--phase', 'review', '--role', ROLE('code-reviewer'), '--area', 'security']);
  assert.equal(run.status, 0, run.stderr);
  assert.equal(linesWith(run.stdout, /review record/, /--verdict/).length >= 1, true, `no line names the command:\n${run.stdout}`);
  assert.equal(linesWith(run.stdout, /review record/, /APPROVE/, /BLOCK/).length >= 1, true, 'it names both verdicts');
});

test('G7-14c: after an APPROVE a new implementer start in the run is refused: the APPROVE found nothing, a defect seen since is reopened', async (t) => {
  // One planned shard: a shard of the plan that has not started yet starts after an APPROVE (tests/planned-shards.test.mjs).
  const b = await delivered(t, { shards: '1' });
  await reviewed(b);
  const record = await b.command(['review', 'record', '--verdict', 'APPROVE']);
  await readyForNextRound(b);
  await b.dispatch(IMPLEMENT());
  const reason = denied(await b.start('backend-fixer'));
  assert.match(reason ?? '', /an APPROVE means the review found nothing/i, `the start after an APPROVE: ${reason}`);
  assert.match(reason ?? '', /--reopen "<reason>"/, `the start after an APPROVE: ${reason}`);
  assert.equal(record.status, 0, `review record exited ${record.status}: ${record.stderr.split('\n')[0]}`);
});

test('G7-14d: after a BLOCK a new implementer start is allowed', async (t) => {
  const b = await delivered(t);
  await reviewed(b);
  assert.doesNotMatch(await ledgerText(b.root), /block/i, 'baseline: no verdict is recorded');
  const record = await b.command(['review', 'record', '--verdict', 'BLOCK', '--findings', '2']);
  await readyForNextRound(b);
  await b.dispatch(IMPLEMENT());
  assert.equal(denied(await b.start('backend-fixer')), null);
  assert.equal(record.status, 0, `review record exited ${record.status}: ${record.stderr.split('\n')[0]}`);
  assert.match(await ledgerText(b.root), /block/i, 'the BLOCK is recorded');
});

test('G7-14e: `--reopen "<reason>"` on the dispatch lets an implementer start after an APPROVE, and the ledger records the reason', async (t) => {
  const b = await delivered(t);
  await reviewed(b);
  const record = await b.command(['review', 'record', '--verdict', 'APPROVE']);
  await readyForNextRound(b);
  const reopened = await b.dispatch([...IMPLEMENT(), '--reopen', 'the reviewer missed the empty-cart case']);
  assert.equal(denied(await b.start('backend-fixer')), null, 'an explicit reopen is allowed');
  assert.equal(record.status, 0, `review record exited ${record.status}: ${record.stderr.split('\n')[0]}`);
  assert.equal(reopened.run.status, 0, `dispatch --reopen exited ${reopened.run.status}: ${reopened.run.stderr}`);
  const entries = mentions(await b.ledger(), /empty-cart case/);
  assert.equal(entries.length, 1, `the reopen reason is recorded once: ${JSON.stringify(await b.ledger())}`);
  assert.match(JSON.stringify(entries[0]), /reopen/i);
});

// ------------------------------------------------------------------ R7-6
const BRIEF_FIRST_LINE = 'Brief: add a rate limit to POST /api/upload, reject the 11th request in a minute with 429.';
const BRIEF = `${BRIEF_FIRST_LINE}\n${MODERATE}\n`;

test('R7-6a: --brief-file raises the complexity to what the brief implies when it implies more than the request, and the decision names the source', async (t) => {
  const f = await fixture(t, { request: FIRST });
  const brief = join(f.base, 'brief.md');
  await writeFile(brief, BRIEF);
  const args = ['--task-type', 'FEATURE', '--phase', 'implementation', '--role', ROLE('backend-fixer'), '--area', 'none'];
  const without = JSON.parse(f.dispatch(args, { json: true }).stdout);
  assert.equal(without.dispatch.complexity.level, 'SIMPLE', 'baseline: a one-line request reads as SIMPLE');
  const run = f.dispatch([...args, '--brief-file', brief], { json: true });
  assert.equal(run.status, 0, `dispatch --brief-file exited ${run.status}: ${run.stderr}`);
  const withBrief = JSON.parse(run.stdout);
  assert.equal(withBrief.dispatch.complexity.level, 'MODERATE', 'the brief carries two interfaces and 3 KB');
  assert.match(JSON.stringify(withBrief.dispatch.complexity), /brief/i, 'the decision names the brief as its source');
  assert.match(f.dispatch([...args, '--brief-file', brief]).stdout, /^complexity MODERATE.*brief/mi, 'and so does the text brief');
});

test('R7-6a: the request still counts when it implies more than the brief', async (t) => {
  const f = await fixture(t, { request: MODERATE });
  const brief = join(f.base, 'brief.md');
  await writeFile(brief, 'Rename the cart label.\n');
  const run = f.dispatch(['--task-type', 'FEATURE', '--phase', 'implementation', '--role', ROLE('backend-fixer'), '--area', 'none', '--brief-file', brief], { json: true });
  assert.equal(run.status, 0, `dispatch --brief-file exited ${run.status}: ${run.stderr}`);
  assert.equal(JSON.parse(run.stdout).dispatch.complexity.level, 'MODERATE');
});

test('R7-6b: a dispatch with --brief-file prints a marker line to paste, and one without it prints none', async (t) => {
  const f = await fixture(t, { request: FIRST });
  const brief = join(f.base, 'brief.md');
  await writeFile(brief, BRIEF);
  const args = ['--task-type', 'FEATURE', '--phase', 'implementation', '--role', ROLE('backend-fixer'), '--area', 'none'];
  assert.equal(linesWith(f.dispatch(args).stdout, /marker/i).length, 0, 'baseline: no brief, no marker');
  const run = f.dispatch([...args, '--brief-file', brief]);
  assert.equal(run.status, 0, `dispatch --brief-file exited ${run.status}: ${run.stderr}`);
  assert.equal(linesWith(run.stdout, /marker/i).length, 1, `one marker line:\n${run.stdout}`);
});

/** A FEATURE run with a test-engineer dispatched on a brief; the brief's marker line as the dispatch printed it. */
async function briefed(t) {
  const b = await bench(t);
  await b.open();
  const brief = join(b.root, 'brief.md');
  await writeFile(brief, BRIEF);
  const { run } = await b.dispatch([...TDD, '--score-margin', 'off', '--brief-file', brief], { json: false });
  b.printed['test-engineer'] = 'sonnet';
  return { b, run, marker: linesWith(run.stdout, /marker/i)[0] ?? null };
}

const dispatched = (run) => assert.equal(run.status, 0, `dispatch --brief-file exited ${run.status}: ${run.stderr}`);

test('R7-6c: the gate refuses a subagent start whose prompt has neither the brief\'s first line nor its marker', async (t) => {
  const { b, run } = await briefed(t);
  const reason = denied(await b.start('test-engineer', { prompt: `Read ${b.file} first, then do the work.` }));
  assert.ok(reason, 'a prompt that is not the brief is refused');
  assert.match(reason, /brief/i);
  dispatched(run);
});

test('R7-6c: a prompt that contains the first line of the brief starts', async (t) => {
  const { b, run } = await briefed(t);
  assert.equal(denied(await b.start('test-engineer', { prompt: `${BRIEF_FIRST_LINE}\nRead ${b.file} first.` })), null);
  dispatched(run);
});

test('R7-6c: a prompt that contains the printed marker line starts', async (t) => {
  const { b, run, marker } = await briefed(t);
  dispatched(run);
  assert.ok(marker, 'the dispatch printed a marker line');
  assert.equal(denied(await b.start('test-engineer', { prompt: `${marker}\nRead ${b.file} first.` })), null);
});

// ------------------------------------------------------------------ R7-7
/**
 * The lines of a brief that carry evidence, in any of the shapes the row lists. The lines a dispatch printed before this row
 * (the dispatch, budget, learning and routing lines) are not evidence, and are not held to the 180 characters.
 */
const EVIDENCE = /to deviate:|strategy explored|\b(earlier|previous|prior) tasks?\b|\bmeasur(ed|es|ing|e)\b|\$\d.*\b(below|lower|cheaper|than|vs|saves?)\b/i;
const evidenceLines = (text) => String(text).split('\n').filter((line) => EVIDENCE.test(line) && !/^(dispatch|budget|learning|complexity|profile):|^why: default routing|^complexity /.test(line));

test('R7-7a: a dispatch decision prints its evidence: earlier tasks of the class, the cost against the tier below, and the flag that declares a deviation, in at most 6 short lines', async (t) => {
  const f = await fixture(t);
  const args = ['--task-type', 'FEATURE', '--phase', 'review', '--role', ROLE('code-reviewer'), '--area', 'security'];
  for (const task of ['task-1', 'task-2']) {
    const earlier = f.run('llm-orchestrator.mjs', ['dispatch', ...args, '--harness', 'claude', '--task', task, '--project', f.project]);
    assert.equal(earlier.status, 0, earlier.stderr);
  }
  const run = f.dispatch([...args, '--task', 'task-3']);
  assert.equal(run.status, 0, run.stderr);
  const lines = evidenceLines(run.stdout);
  assert.equal(lines.some((line) => !/was seen/.test(line) && /\b(earlier|previous|prior)\b/i.test(line) && /(?<![\d.$])2(?![\d.])/.test(line)), true, `no line counts the 2 earlier tasks of this class:\n${run.stdout}`);
  assert.equal(lines.some((line) => /\$\d/.test(line) && /\b(below|lower|cheaper|than|vs|saves?|extra|more|differ)/i.test(line)), true, `no line gives the cost difference to the tier below:\n${run.stdout}`);
  const deviate = lines.filter((line) => /to deviate:/i.test(line));
  assert.equal(deviate.length, 1, `one "to deviate:" line:\n${run.stdout}`);
  assert.match(deviate[0], /--(decline-upgrade|area-reason|complexity-reason|reopen)\b/, 'it names the flag');
  assert.equal(lines.length <= 6, true, `${lines.length} evidence lines, at most 6:\n${lines.join('\n')}`);
  for (const line of lines) assert.equal(line.length <= 180, true, `a short line (${line.length} chars): ${line}`);
});

test('R7-7b: an explore decision says why now, what is measured and how the result is settled: strategy explored --result same|different', async (t) => {
  const f = await fixture(t);
  const klass = ['--task-type', 'FEATURE', '--phase', 'implementation', '--role', ROLE('backend-fixer'), '--area', 'api-crud', '--tags', 'rest,endpoint', '--complexity', 'SIMPLE'];
  const earlier = f.run('llm-orchestrator.mjs', ['budget', 'spend', '--tier', 'S', '--signature', 'FEATURE/implementation/api-crud', '--task', 'task-1', '--project', f.project]);
  assert.equal(earlier.status, 0, earlier.stderr);
  const run = f.dispatch([...klass, '--task', 'task-2'], { json: true });
  assert.equal(run.status, 0, run.stderr);
  assert.equal(JSON.parse(run.stdout).learning.action, 'explore', 'baseline: a second task of the class is explored');
  const text = f.dispatch([...klass, '--task', 'task-2']).stdout;
  const lines = evidenceLines(text);
  assert.equal(lines.some((line) => /strategy explored/.test(line) && /--result (same\|different|same|different)/.test(line)), true, `no line gives the settle command:\n${text}`);
  assert.equal(lines.some((line) => /measur/i.test(line)), true, `no line says what is measured:\n${text}`);
  assert.equal(lines.some((line) => /to deviate:/i.test(line) && /--[a-z]/.test(line)), true, `no deviate line:\n${text}`);
  assert.equal(lines.length <= 6, true, `${lines.length} evidence lines, at most 6:\n${lines.join('\n')}`);
  for (const line of lines) assert.equal(line.length <= 180, true, `a short line (${line.length} chars): ${line}`);
});

// ------------------------------------------------------------------ G7-12 (review findings)
// `report` lists the deviations dispatches declared ("Declared deviations"). A project that has declined an upgrade before
// its first run closed has no history rows, and that is exactly when the report must still say so: a deviation is not
// hidden behind "nothing to report".
test('G7-12e: report with no closed runs still lists a declined upgrade and its reason', async (t) => {
  const f = await fixture(t, { request: FIRST, rounds: FAILED_REVIEW });
  const reason = 'the failing case is one wrong constant, a bigger model adds cost and no insight';
  const args = ['dispatch', '--task-type', 'BUG_FIX', '--phase', 'fix', '--role', 'backend-fixer', '--area', 'none', '--harness', 'claude', '--project', f.project];
  const declined = f.run('llm-orchestrator.mjs', [...args, '--decline-upgrade', reason, '--json']);
  assert.equal(declined.status, 0, `dispatch --decline-upgrade exited ${declined.status}: ${declined.stderr}`);
  assert.equal(mentions(await ledgerEntries(f.project), /declined/).length, 1, 'the decline is in the dispatch ledger');
  // No history.jsonl: no run has closed.
  const report = f.run('llm-orchestrator.mjs', ['report', '--project', f.project]);
  assert.equal(report.status, 0, report.stderr);
  assert.equal(linesWith(report.stdout, /declin/i).length >= 1, true, `report lists no decline when no run has closed:\n${report.stdout}`);
  assert.match(report.stdout, /one wrong constant/, 'and says why');
});

test('G7-12f: report with no closed runs still lists a reopen after an APPROVE and an under-declared area', async (t) => {
  const f = await fixture(t, { request: FIRST });
  const at = '2026-12-03T10:00:00.000Z';
  const records = [
    { kind: 'dispatch', at, tier: 'X', phase: 'implementation', reopen: 'the reviewer found a race that must not wait' },
    { kind: 'dispatch', at, tier: 'X', phase: 'review', under_declared: { declared: 'none', real: 'auth' } },
  ];
  await mkdir(join(f.project, '.orchestrator-run'), { recursive: true });
  await writeFile(join(f.project, '.orchestrator-run', 'dispatches.jsonl'), `${records.map((record) => JSON.stringify(record)).join('\n')}\n`);
  const report = f.run('llm-orchestrator.mjs', ['report', '--project', f.project]);
  assert.equal(report.status, 0, report.stderr);
  assert.match(report.stdout, /reopen/i, `report lists no reopen when no run has closed:\n${report.stdout}`);
  assert.match(report.stdout, /a race that must not wait/, 'with its reason');
  assert.match(report.stdout, /under-declared/i, 'the under-declared area');
});
