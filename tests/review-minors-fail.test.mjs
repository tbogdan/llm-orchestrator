// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// A review verdict APPROVE means zero findings; the only path from a finding to done is fix, then re-review. Sessions showed
// reviews that APPROVEd with minor findings, each nit then sent to the todo list, reopened and fixed in a round of its own
// (53 such APPROVEs in 9 sessions), with the fix-loop breaker refusing each fix round. These tests pin the rule end to end:
// the CLI refuses an APPROVE with findings, the first round after a BLOCK with findings starts with no --reopen and no
// breaker and owes only the systematic-debugging load (the second BLOCK in a row still escalates), no brief sends a finding to a later round, a review finding is not
// removed as it is added, and a refused close lists every missing item at once.
//
// Everything goes through the real CLI (`bin/llm-orchestrator.mjs`) and the real `handleHook`, in temp projects, with the
// payload shapes Claude Code sends (as tests/group7-decisions.test.mjs and tests/security-records.test.mjs do).
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { handleHook, REVIEW_RUNS, SCRIPT_AFTER_REVIEW } from '../lib/flow-gate.mjs';
import { REVIEWING_PHASES, reviewingShard } from '../lib/roles.mjs';
import { requestPath } from '../lib/request-file.mjs';
import { addItem, doneItem, dropItem, handoffItem, REVIEW_DROP_WAIT_MS, settledReviewFinding } from '../lib/todo.mjs';
import { blockingRecords, SECURITY_VERDICT_RULE } from '../lib/security-review.mjs';
import { runDecisions } from '../lib/decisions.mjs';
import { HOLD_ACTIONS, HOLD_CAUSES, MINOR_LIFT_RULE, reviewState } from '../lib/review-state.mjs';
import { REVIEW_ANY_FINDING_RULE, REVIEW_FIX_ROUND_RULE } from '../lib/review-tokens.mjs';

const CLI = fileURLToPath(new URL('../bin/llm-orchestrator.mjs', import.meta.url));
const ROLE = (name) => `llm-orchestrator:${name}`;
const denied = (output) => (output?.hookSpecificOutput?.permissionDecision === 'deny' ? output.hookSpecificOutput.permissionDecisionReason : null);
const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('LLM_ORCHESTRATOR_') && !name.startsWith('CLAUDE') && name !== 'XDG_STATE_HOME'));
const quote = (word) => (/[\s"']/.test(word) ? JSON.stringify(word) : word);

/** A request that reads MODERATE (two interfaces, a few kilobytes), so the FEATURE flow holds its full order. */
const MODERATE = (() => {
  const parts = ['Implement the following interfaces.'];
  for (let index = 0; index < 2; index += 1) parts.push(`### Interface ${index}\n\`\`\`python\ndef handler_${index}(value, strict=False):\n    ...\n\`\`\`\nIt raises ValueError when the value is invalid.`);
  let text = parts.join('\n\n');
  while (Buffer.byteLength(text) < 3000) text += '\nThe behaviour is described in prose here, with the surrounding context of the product.';
  return text;
})();

const WORK_LIST_RULE = 'each finding goes on the work list as a review finding and is settled there in the same run with its check, none goes to a later round';
const TDD = ['--task-type', 'FEATURE', '--phase', 'tdd', '--role', ROLE('test-engineer'), '--area', 'none'];
const IMPLEMENT = ['--task-type', 'FEATURE', '--phase', 'implementation', '--role', ROLE('backend-fixer'), '--area', 'none'];
const REVIEW = ['--task-type', 'FEATURE', '--phase', 'review', '--role', ROLE('code-reviewer'), '--area', 'none'];

/** A temp project, the gate and the CLI in one session (`s1`), with a clock that never runs ahead of the CLI's. */
async function bench(t) {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'review-minors-')));
  t.after(() => rm(base, { recursive: true, force: true }));
  const root = join(base, 'project');
  const home = join(base, 'home');
  const state = join(base, 'state');
  for (const directory of [join(root, '.git'), home, state]) await mkdir(directory, { recursive: true });
  let now = Date.now();
  const tick = () => { while (Date.now() <= now); return (now = Math.max(Date.now(), now + 1)); };
  let calls = 0;
  const env = { LLM_ORCHESTRATOR_STATE: state };
  const send = (hook_event_name, extra = {}) => handleHook({ payload: { hook_event_name, session_id: 's1', cwd: root, tool_use_id: `t${++calls}`, prompt_id: `p${++calls}`, ...extra }, project: root, env, home, now: tick() });
  const tool = (tool_name, tool_input, extra = {}) => send('PreToolUse', { tool_name, tool_input, ...extra });
  const shell = (command, extra = {}) => tool('Bash', { command }, extra);
  const file = requestPath(root, 's1');
  const cli = (args) => {
    tick();
    return spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', cwd: root, env: { ...cleanEnv(), HOME: home, LLM_ORCHESTRATOR_STATE: state, LLM_ORCHESTRATOR_SESSION: 's1', CLAUDE_PROJECT_DIR: root } });
  };
  const printed = {};
  const agent = (id, role) => ({ agent_id: id, agent_type: ROLE(role) });
  const b = { root, send, tool, shell, cli, agent };
  // One planned shard: every later implementer start is a further round (tests/planned-shards.test.mjs has the plans of several).
  b.open = async () => {
    await send('UserPromptSubmit', { prompt: MODERATE });
    await tool('Skill', { skill: 'orchestrate-core' });
    await shell('llm-orchestrator run start --type FEATURE --shards 1');
    assert.equal(cli(['run', 'start', '--type', 'FEATURE', '--shards', '1']).status, 0);
  };
  b.dispatch = async (args) => {
    const run = cli(['dispatch', ...args, '--harness', 'claude', '--json', '--project', root]);
    await shell(`llm-orchestrator dispatch ${args.map(quote).join(' ')}`);
    assert.equal(run.status, 0, run.stderr);
    const brief = JSON.parse(run.stdout);
    printed[args[args.indexOf('--role') + 1].replace(/^llm-orchestrator:/, '')] = brief.dispatch.agent_model;
    return brief;
  };
  /** The command, really run and seen by the gate. */
  b.command = async (args) => {
    const run = cli(args);
    await shell(`llm-orchestrator ${args.map(quote).join(' ')}`);
    return run;
  };
  b.start = async (role, name) => {
    await shell('llm-orchestrator budget spend --tier S --area none');
    return tool('Agent', { subagent_type: ROLE(role), description: `${role} shard`, name, prompt: `Read ${file} first, then do the work.`, model: printed[role] });
  };
  /** An implementer round: dispatched, started, and its change made. Returns the start's refusal, or null. */
  b.implement = async (id) => {
    await b.dispatch(IMPLEMENT);
    const refusal = denied(await b.start('backend-fixer', id));
    if (refusal) return refusal;
    await send('SubagentStart', agent(id, 'backend-fixer'));
    await tool('Edit', { file_path: join(root, 'src', 'a.js'), old_string: 'a', new_string: 'b' }, agent(id, 'backend-fixer'));
    return null;
  };
  /** A reviewer dispatched and started after the change, which runs a check. */
  b.review = async (id) => {
    const brief = await b.dispatch(REVIEW);
    assert.equal(denied(await b.start('code-reviewer', id)), null, 'the reviewer starts');
    await send('SubagentStart', agent(id, 'code-reviewer'));
    await shell('npm test', agent(id, 'code-reviewer'));
    return brief;
  };
  b.decisions = () => runDecisions(root, { session: 's1' });
  return b;
}

/** A FEATURE run whose failing test ran and whose first implementer (`fix1`) changed a file. */
async function built(t) {
  const b = await bench(t);
  await b.open();
  await b.dispatch(TDD);
  assert.equal(denied(await b.start('test-engineer', 'tdd1')), null, 'the test-engineer starts');
  assert.equal(await b.implement('fix1'), null, 'the first implementer starts');
  return b;
}

test('a review with any finding is BLOCK: APPROVE with findings is refused, a BLOCK round starts without reopen or breaker, and the briefs never send a finding to a later round', async (t) => {
  const b = await built(t);
  const brief = await b.review('rev1');

  // 1. An APPROVE that names findings is refused, says why and what to do, and records nothing.
  const approve = b.cli(['review', 'record', '--verdict', 'APPROVE', '--findings', '2']);
  assert.equal(approve.status, 1, `an APPROVE with findings exits 1: ${approve.stdout}`);
  assert.ok(approve.stderr.includes(`a review that finds ${REVIEW_ANY_FINDING_RULE}, not an APPROVE`), approve.stderr);
  assert.match(approve.stderr, /--verdict BLOCK --findings N/);
  assert.match(approve.stderr, /todo handoff <id> --owner user/);
  assert.doesNotMatch(approve.stderr, /todo drop <id>/, 'a non-defect is never added as a review item to be dropped');
  assert.match(approve.stderr, /--source check\|self/);
  assert.match(approve.stderr, /--findings 0/);
  assert.equal((await b.decisions()).filter((entry) => entry.kind === 'verdict').length, 0, 'nothing was recorded');
  // An APPROVE with no findings, or --findings 0, still records (checked on a dry copy below, so this run stays open to BLOCK).

  // Control: with no verdict recorded, the round after the review is held by the fix-loop breaker, as before.
  const control = await b.implement('fix-control');
  assert.ok(control, 'with no BLOCK recorded the next round is held');
  assert.match(control, /fix-loop breaker|loop_breaker/i, control);

  // 2. The review's BLOCK with findings is accepted; the next implementer round starts with no --reopen and no plan subagent:
  //    the review's finding list is the decision. It owes the debugging skill alone (pinned by the test below), loaded here.
  const block = await b.command(['review', 'record', '--verdict', 'BLOCK', '--findings', '2']);
  assert.equal(block.status, 0, block.stderr);
  assert.ok(block.stdout.includes(REVIEW_FIX_ROUND_RULE), block.stdout);
  assert.ok(reviewState(await b.decisions(), []).round, 'the BLOCK names findings');
  await b.send('SubagentStop', { ...b.agent('rev1', 'code-reviewer'), last_assistant_message: 'Verdict: BLOCK, 2 findings.' });
  await b.tool('Skill', { skill: 'superpowers:systematic-debugging' });
  assert.equal(await b.implement('fix2'), null, 'the round after a BLOCK with findings starts with no reopen or breaker once the debugging skill is loaded');

  // 3. A second BLOCK in a row still escalates: the next implementer waits for the re-analysis (review streak) as before.
  await b.review('rev2');
  assert.equal((await b.command(['review', 'record', '--verdict', 'BLOCK', '--findings', '1'])).status, 0);
  await b.send('SubagentStop', { ...b.agent('rev2', 'code-reviewer'), last_assistant_message: 'Verdict: BLOCK, 1 finding.' });
  const held = await b.implement('fix3');
  assert.ok(held, 'the second BLOCK in a row holds the next implementer');
  assert.match(held, /review_streak|loop_breaker|fix-loop/i, held);

  // 4. The briefs: every review brief says any defect, minor ones included, is a BLOCK, asks for all findings in one pass,
  //    and says each finding goes on the work list and is settled there in the same run, none in a later round.
  const lines = [...(brief.next ?? []), ...(brief.evidence ?? [])].map(String);
  const text = lines.join('\n');
  assert.ok(lines.some((line) => /minor/i.test(line) && /BLOCK/.test(line)), `no line says a minor finding is a BLOCK:\n${text}`);
  assert.ok(lines.some((line) => /every finding|all findings/i.test(line) && /one pass/i.test(line)), `no line asks for every finding in one pass:\n${text}`);
  assert.ok(MINOR_LIFT_RULE.includes(WORK_LIST_RULE));
  assert.ok(text.includes(WORK_LIST_RULE), `no line says where a finding is settled:\n${text}`);
  assert.doesNotMatch(text, /todo add --kind finding/, 'the brief gives the rule, with no command that leaves a finding for later');
  assert.doesNotMatch(text, /go(es)? on the todo list|everything else goes|any other finding is a todo/i);
  const learning = JSON.parse(await readFile(fileURLToPath(new URL('../registries/learning.json', import.meta.url)), 'utf8'));
  assert.match(learning.review_streak.block_criteria, /minor/);
  assert.doesNotMatch(learning.review_streak.block_criteria, /everything else goes to the todo list/);
  assert.doesNotMatch(SECURITY_VERDICT_RULE, /MEDIUM[^;]*goes on the todo list|LOW blocks nothing/);
  // A confirmed MEDIUM or LOW is a blocking record; so is any record whatever its checks: a false positive or a low
  // confidence goes in prose with no keys.
  for (const severity of ['HIGH', 'MEDIUM', 'LOW']) {
    assert.equal(blockingRecords(`severity: ${severity}\nconfidence: 9\nfp_verdict: TRUE POSITIVE\nfile:line: src/a.js:3`).length, 1, severity);
  }
  assert.equal(blockingRecords('severity: LOW\nconfidence: 9\nfp_verdict: FALSE POSITIVE').length, 1);
  assert.equal(blockingRecords('severity: MEDIUM\nconfidence: 7\nfp_verdict: TRUE POSITIVE').length, 1);
  assert.match(SECURITY_VERDICT_RULE, /a FALSE POSITIVE, a finding below confidence 8 and a fixed one go in plain prose/);
});

test('the first fix round after a BLOCK owes the debugging skill and nothing else: no reopen, no plan dispatch, no class-level brief; loading the skill releases it', async (t) => {
  const b = await built(t);
  await b.review('rev1');
  assert.equal((await b.command(['review', 'record', '--verdict', 'BLOCK', '--findings', '2'])).status, 0);
  await b.send('SubagentStop', { ...b.agent('rev1', 'code-reviewer'), last_assistant_message: 'Verdict: BLOCK, 2 findings.' });

  // The first round after the BLOCK, with the skill not loaded: refused for the debugging load alone.
  await b.dispatch(IMPLEMENT);
  const refusal = denied(await b.start('backend-fixer', 'fix2'));
  assert.ok(refusal, 'the first round after a BLOCK owes the debugging skill');
  assert.match(refusal, /systematic-debugging/, refusal);
  assert.match(refusal, /an implementer already worked in this run/, `refused as fix_round:\n${refusal}`);
  assert.match(refusal, /first round after a review that BLOCKed with findings: this load is the one step it owes/, refusal);
  assert.doesNotMatch(refusal, /fix-loop breaker|loop_breaker/i, `no breaker on that round:\n${refusal}`);
  assert.doesNotMatch(refusal, /dispatch [^`]*--reopen|--phase plan|review_streak|Also owed/i, `the debugging load is the only step owed:\n${refusal}`);

  // Loading the skill in the main thread releases it: the same dispatch's start goes through, with no plan dispatch,
  // no class-level brief and no --reopen.
  await b.tool('Skill', { skill: 'superpowers:systematic-debugging' });
  assert.equal(denied(await b.start('backend-fixer', 'fix2')), null, 'the skill released the round');
  await b.send('SubagentStart', b.agent('fix2', 'backend-fixer'));
  await b.tool('Edit', { file_path: join(b.root, 'src', 'a.js'), old_string: 'b', new_string: 'c' }, b.agent('fix2', 'backend-fixer'));

  // Once loaded it is not owed again in the run: a further round of the same review (no new verdict) is not held for it.
  const again = await b.implement('fix2b');
  assert.ok(!again || !/systematic-debugging/.test(again), `the skill is not owed twice:\n${again}`);
});

test('review record: APPROVE with no findings or --findings 0 records; BLOCK with --findings N records', async (t) => {
  const b = await built(t);
  await b.review('rev1');
  for (const args of [['--verdict', 'APPROVE'], ['--verdict', 'APPROVE', '--findings', '0'], ['--verdict', 'BLOCK', '--findings', '3']]) {
    const run = b.cli(['review', 'record', ...args]);
    assert.equal(run.status, 0, `${args.join(' ')}: ${run.stderr}`);
  }
  const verdicts = (await b.decisions()).filter((entry) => entry.kind === 'verdict').map((entry) => `${entry.verdict}:${entry.findings ?? '-'}`);
  assert.deepEqual(verdicts, ['APPROVE:-', 'APPROVE:0', 'BLOCK:3']);
});

test('an APPROVE with findings written by an older version is still read: the close waits for its finding items, as before', async (t) => {
  const b = await built(t);
  await b.review('rev1');
  // Written as an older `review record` wrote it: the CLI refuses it now, the ledger still holds such lines.
  const ok = b.cli(['review', 'record', '--verdict', 'APPROVE']);
  assert.equal(ok.status, 0, ok.stderr);
  const path = join(b.root, '.orchestrator-run', 'decisions.jsonl');
  const lines = (await readFile(path, 'utf8')).split('\n').filter(Boolean).map((line) => JSON.parse(line));
  const last = lines.findLast((entry) => entry.kind === 'verdict');
  last.findings = 2;
  await writeFile(path, `${lines.map((entry) => JSON.stringify(entry)).join('\n')}\n`);
  const verdict = (await b.decisions()).findLast((entry) => entry.kind === 'verdict');
  assert.equal(verdict.verdict, 'APPROVE');
  assert.equal(verdict.findings, 2);
  assert.equal(reviewState(await b.decisions(), []).round, false, 'an APPROVE is no BLOCK round');
  const refusal = denied(await b.shell('llm-orchestrator run close')) ?? '';
  assert.match(refusal, /APPROVE recorded 2 more finding/, refusal);
});

test('todo drop: a review finding is not dropped within 60 seconds of its add; a later drop, and other sources, go through', async (t) => {
  const b = await bench(t);
  const added = b.cli(['todo', 'add', '--kind', 'finding', '--source', 'review', '--title', 'the empty cart total is not rounded']);
  assert.equal(added.status, 0, added.stderr);
  const id = added.stdout.match(/added (t\d+)/)[1];
  const dropped = b.cli(['todo', 'drop', id, '--reason', 'minor']);
  assert.equal(dropped.status, 1, 'an add-then-drop of a review finding is refused');
  assert.match(dropped.stderr, /a finding is fixed or shown not to be a defect by a later check, not dropped as it is added/);
  assert.equal(REVIEW_DROP_WAIT_MS, 60000);
  // The same item, a minute later (the clock of the call), is dropped with its reason.
  // The lib calls below run as the session that added the items.
  const saved = process.env.LLM_ORCHESTRATOR_SESSION;
  process.env.LLM_ORCHESTRATOR_SESSION = 's1';
  t.after(() => { if (saved === undefined) delete process.env.LLM_ORCHESTRATOR_SESSION; else process.env.LLM_ORCHESTRATOR_SESSION = saved; });
  const later = await dropItem(b.root, id, { reason: 'a later check showed the total is rounded upstream', now: Date.now() + REVIEW_DROP_WAIT_MS + 1000 });
  assert.equal(later.status, 'dropped');
  // A finding of another source is dropped at once, as before.
  const self = await addItem(b.root, { kind: 'finding', source: 'self', title: 'a stale comment in the cart module' });
  assert.equal((await dropItem(b.root, self.id, { reason: 'not a defect' })).status, 'dropped');
});

test('todo handoff and todo done: a review finding is not handed off or marked done within 60 seconds of its add; only items settled after the wait answer an APPROVE count', async (t) => {
  const b = await bench(t);
  const add = (title) => {
    const added = b.cli(['todo', 'add', '--kind', 'finding', '--source', 'review', '--title', title]);
    assert.equal(added.status, 0, added.stderr);
    return added.stdout.match(/added (t\d+)/)[1];
  };
  const handed = add('the export needs the user key');
  const handoff = b.cli(['todo', 'handoff', handed, '--owner', 'user', '--reason', 'the user sets the key']);
  assert.equal(handoff.status, 1, 'an add-then-handoff of a review finding is refused');
  assert.match(handoff.stderr, /not handed off as it is added/);
  const fixed = add('the empty cart total is not rounded');
  const done = b.cli(['todo', 'done', fixed, '--evidence', 'x']);
  assert.equal(done.status, 1, 'an add-then-done of a review finding is refused');
  assert.match(done.stderr, /not marked done as it is added/);

  const saved = process.env.LLM_ORCHESTRATOR_SESSION;
  process.env.LLM_ORCHESTRATOR_SESSION = 's1';
  t.after(() => { if (saved === undefined) delete process.env.LLM_ORCHESTRATOR_SESSION; else process.env.LLM_ORCHESTRATOR_SESSION = saved; });
  const later = Date.now() + REVIEW_DROP_WAIT_MS + 1000;
  assert.equal((await handoffItem(b.root, handed, { reason: 'the user sets the key', owner: 'user', now: later })).status, 'handoff');
  assert.equal((await doneItem(b.root, fixed, { evidence: 'npm test: the rounding test passes', now: later })).status, 'done');
  // Other sources are settled at once, as before.
  const self = await addItem(b.root, { kind: 'finding', source: 'self', title: 'a stale comment' });
  assert.equal((await doneItem(b.root, self.id, { evidence: 'removed' })).status, 'done');

  // What answers an APPROVE's finding count: a review finding done with evidence, dropped or handed off after the wait; not
  // an open one, and not one settled within the wait (written past the CLI).
  const created = new Date(0).toISOString();
  const after = new Date(REVIEW_DROP_WAIT_MS + 1).toISOString();
  const soon = new Date(1000).toISOString();
  assert.equal(settledReviewFinding({ kind: 'finding', source: 'review', status: 'done', evidence: 'npm test', created_at: created, updated_at: after }), true);
  assert.equal(settledReviewFinding({ kind: 'finding', source: 'review', status: 'dropped', reason: 'not a defect', created_at: created, updated_at: after }), true);
  assert.equal(settledReviewFinding({ kind: 'finding', source: 'review', status: 'done', evidence: 'x', created_at: created, updated_at: soon }), false);
  assert.equal(settledReviewFinding({ kind: 'finding', source: 'review', status: 'open', created_at: created, updated_at: after }), false);
  assert.equal(settledReviewFinding({ kind: 'finding', source: 'review', status: 'done', evidence: '', created_at: created, updated_at: after }), false);
  assert.equal(settledReviewFinding({ kind: 'finding', source: 'self', status: 'done', evidence: 'x', created_at: created, updated_at: after }), false);

  // The rule the refusal of an APPROVE with findings gives: a non-defect never goes on the list as a review finding.
  const approve = b.cli(['review', 'record', '--verdict', 'APPROVE', '--findings', '1']);
  assert.doesNotMatch(approve.stderr, /todo drop <id>/, approve.stderr);
  assert.match(approve.stderr, /--source check|--source self|review text/, approve.stderr);
});

/** Every other item a FEATURE close owes, settled: the impact map, the memory checkpoint, the verification skill and a test run. */
async function settleOthers(b) {
  assert.equal(b.cli(['impact', 'none', '--reason', 'one surface']).status, 0);
  await b.shell('llm-orchestrator impact none --reason "one surface"');
  await b.tool('mcp__plugin_mempalace_mempalace__mempalace_add_drawer', { content: 'the run' });
  await b.tool('Skill', { skill: 'superpowers:verification-before-completion' });
  await b.shell('npm test');
}

test('a BLOCK with findings holds run close until a change and a later reviewer; an APPROVE with no change after the BLOCK does not release it', async (t) => {
  // A2b: a BLOCK with findings, everything else settled: the close is refused, every time, and names the BLOCK.
  const a = await built(t);
  await a.review('rev1');
  assert.equal((await a.command(['review', 'record', '--verdict', 'BLOCK', '--findings', '3'])).status, 0);
  await a.send('SubagentStop', { ...a.agent('rev1', 'code-reviewer'), last_assistant_message: 'Verdict: BLOCK, 3 findings (minor).' });
  await settleOthers(a);
  for (const attempt of [1, 2]) {
    const refusal = denied(await a.shell('llm-orchestrator run close')) ?? '';
    assert.match(refusal, /last review verdict of this run is BLOCK/, `close ${attempt} is refused for the BLOCK:\n${refusal}`);
    assert.match(refusal, /tools skip review/, refusal);
  }

  // A3: a new reviewer with no change in between, then an APPROVE: the BLOCK's findings were never fixed, so it is still held.
  await a.review('rev2');
  assert.equal((await a.command(['review', 'record', '--verdict', 'APPROVE'])).status, 0);
  await a.send('SubagentStop', { ...a.agent('rev2', 'code-reviewer'), last_assistant_message: 'Verdict: APPROVE' });
  const unchanged = denied(await a.shell('llm-orchestrator run close')) ?? '';
  assert.match(unchanged, /no change was made after that BLOCK|no reviewer started after/, `an APPROVE with no change after the BLOCK releases nothing:\n${unchanged}`);

  // The way out: the fix round, then a reviewer started after the change, then the verdict. A verdict recorded before that
  // reviewer started does not count; the same verdict recorded after it does.
  const b = await built(t);
  await b.review('rev1');
  assert.equal((await b.command(['review', 'record', '--verdict', 'BLOCK', '--findings', '2'])).status, 0);
  await b.send('SubagentStop', { ...b.agent('rev1', 'code-reviewer'), last_assistant_message: 'Verdict: BLOCK, 2 findings.' });
  await b.tool('Skill', { skill: 'superpowers:systematic-debugging' });
  assert.equal(await b.implement('fix2'), null, 'the fix round starts');
  assert.equal((await b.command(['review', 'record', '--verdict', 'APPROVE'])).status, 0, 'the main thread records early');
  await b.review('rev2');
  // Its answer in prose (no `verdict:` line): only the early APPROVE is recorded.
  await b.send('SubagentStop', { ...b.agent('rev2', 'code-reviewer'), last_assistant_message: 'The fix holds.' });
  await settleOthers(b);
  const early = denied(await b.shell('llm-orchestrator run close')) ?? '';
  assert.match(early, /no reviewer started after|recorded before/, `an APPROVE recorded before the new reviewer started does not count:\n${early}`);
  assert.equal((await b.command(['review', 'record', '--verdict', 'APPROVE'])).status, 0);
  assert.equal(denied(await b.shell('llm-orchestrator run close')), null, 'fix, then a new reviewer, then APPROVE: the close goes through');
});

test('run close: one refusal lists every missing item, the security block and the open work items together', async (t) => {
  const b = await built(t);
  await b.review('rev1');
  const item = b.cli(['todo', 'add', '--kind', 'finding', '--source', 'self', '--title', 'the cart module logs the full card number']);
  assert.equal(item.status, 0, item.stderr);
  const id = item.stdout.match(/added (t\d+)/)[1];
  // The reviewer's final message holds a confirmed MEDIUM: a blocking record under the any-severity rule.
  await b.send('SubagentStop', { ...b.agent('rev1', 'code-reviewer'), last_assistant_message: 'severity: MEDIUM\nconfidence: 9\nfp_verdict: TRUE POSITIVE\nfile:line: src/a.js:4\n\nVerdict: APPROVE' });
  const refusal = denied(await b.shell('llm-orchestrator run close')) ?? '';
  assert.match(refusal, /security_block/, refusal);
  assert.match(refusal, new RegExp(`\\b${id}\\b`), `the open work item is listed in the same refusal:\n${refusal}`);
});

test('every reviewing phase and reviewer role gets the review briefs and the review start credit, and the brief never says delivered after an APPROVE the close rejects', async (t) => {
  // 1. The review brief lines: every reviewing phase with a reviewer role, and a reviewer role on a phase that is not one.
  const b = await built(t);
  // Each reviewing phase of a flow (routing-matrix task_flows) with its reviewer role, a synonym the CLI reads as one, and a
  // reviewer role on a phase that reviews nothing.
  const shards = [
    ['FEATURE', 'review', 'code-reviewer'], ['FEATURE', 're_review', 'code-reviewer'], ['FEATURE', 'challenge', 'adversarial-skeptic'],
    ['REVIEW', 'adversarial_review', 'adversarial-skeptic'], ['INVESTIGATION', 'adversarial_review', 'adversarial-skeptic'],
    ['RESEARCH', 'corroboration', 'adversarial-skeptic'], ['INCIDENT', 'review', 'adversarial-skeptic'],
    ['REFACTOR', 'verification', 'code-reviewer'], ['INCIDENT', 'verify', 'adversarial-skeptic'],
  ];
  assert.ok(['review', 're_review', 'adversarial_review', 'corroboration'].every((phase) => REVIEWING_PHASES.has(phase)));
  for (const [type, phase, role] of shards) {
    const run = b.cli(['dispatch', '--task-type', type, '--phase', phase, '--role', ROLE(role), '--area', 'security', '--harness', 'claude', '--json', '--project', b.root]);
    assert.equal(run.status, 0, `${type} ${phase} ${role}: ${run.stderr}`);
    const text = (JSON.parse(run.stdout).next ?? []).map(String).join('\n');
    const label = `${type} ${phase} / ${role}:\n${text}`;
    assert.ok(reviewingShard(phase, ROLE(role)), label);
    assert.ok(text.includes(REVIEW_RUNS), `REVIEW_RUNS missing for ${label}`);
    assert.ok(text.includes(SCRIPT_AFTER_REVIEW), `the script-after-review rule missing for ${label}`);
    assert.match(text, /review verdict: APPROVE only when the review found nothing/, label);
    assert.match(text, /review record --verdict BLOCK --findings <n>/, label);
    assert.ok(text.includes(`block criteria: ${REVIEW_ANY_FINDING_RULE}, whatever its severity`) || /review brief \(review streak/.test(text), label);
    assert.match(text, /reviewer charter/, label);
  }
  // A writer on a phase that reviews nothing gets none of them.
  const writer = b.cli(['dispatch', ...IMPLEMENT, '--harness', 'claude', '--json', '--project', b.root]);
  assert.equal(writer.status, 0, writer.stderr);
  const writerText = (JSON.parse(writer.stdout).next ?? []).join('\n');
  assert.ok(!writerText.includes(REVIEW_RUNS), writerText);
  assert.doesNotMatch(writerText, /review record --verdict/, writerText);

  // 2. The review start credit: a role-less Codex child of a dispatch of any reviewing phase to a reviewer role is that
  //    reviewer, not a writer (a writer would be held for the failing test first); a writer role on a reviewing phase is not.
  const codexBench = async (type = 'FEATURE') => {
    const base = await realpath(await mkdtemp(join(tmpdir(), 'review-credit-')));
    t.after(() => rm(base, { recursive: true, force: true }));
    const root = join(base, 'project');
    const home = join(base, 'home');
    for (const directory of [join(root, '.git'), home]) await mkdir(directory, { recursive: true });
    let now = Date.now();
    let calls = 0;
    const send = (hook_event_name, extra = {}) => handleHook({ payload: { hook_event_name, session_id: 's1', cwd: root, tool_use_id: `t${++calls}`, prompt_id: `p${++calls}`, harness: 'codex', turn_id: 'turn-1', ...extra }, project: root, env: {}, home, now: (now += 1000) });
    const tool = (tool_name, tool_input) => send('PreToolUse', { tool_name, tool_input });
    const shell = (command) => tool('Bash', { command });
    await send('UserPromptSubmit', { prompt: MODERATE });
    await tool('Skill', { skill: 'orchestrate-core' });
    await shell(`llm-orchestrator run start --type ${type} --shards 3`);
    // The gate's record of the run's starts, in order: true for a start credited as a review.
    const starts = async () => JSON.parse(await readFile(join(root, '.orchestrator-run', 'sessions', 's1.json'), 'utf8')).run?.starts ?? [];
    return { tool, shell, starts };
  };
  // A reviewer role on a FEATURE phase that reviews nothing (tdd, implementation) is a review too: its child is no builder.
  for (const [type, phase, role] of [...shards, ['FEATURE', 'tdd', 'code-reviewer'], ['FEATURE', 'implementation', 'adversarial-skeptic']]) {
    const c = await codexBench(type);
    await c.shell(`llm-orchestrator dispatch --task-type ${type} --phase ${phase} --role ${role} --area none`);
    assert.equal(denied(await c.tool('spawn_agent', { message: 'review it' })), null, `a ${type} ${phase} dispatch to ${role} credits a review start`);
    assert.equal((await c.starts()).at(-1), true, `a ${type} ${phase} dispatch to ${role} is recorded as a review start`);
  }
  const w = await codexBench();
  await w.shell('llm-orchestrator dispatch --task-type FEATURE --phase adversarial_review --role backend-fixer --area none');
  assert.match(denied(await w.tool('spawn_agent', { message: 'build it' })) ?? '', /--phase tdd/, 'a writer role on a reviewing phase is no review start');
  const i = await codexBench('INVESTIGATION');
  await i.shell('llm-orchestrator dispatch --task-type INVESTIGATION --phase synthesis --role orchestrator --area none');
  await i.tool('spawn_agent', { message: 'synthesise' });
  assert.equal((await i.starts()).at(-1), false, 'a start routed to a role that reviews nothing is no review start');

  // 3. After a BLOCK, an APPROVE with no change since: the close rejects it, so the brief does not call the work delivered.
  const h = await built(t);
  await h.review('rev1');
  assert.equal((await h.command(['review', 'record', '--verdict', 'BLOCK', '--findings', '1'])).status, 0);
  await h.send('SubagentStop', { ...h.agent('rev1', 'code-reviewer'), last_assistant_message: 'Verdict: BLOCK, 1 finding.' });
  await h.review('rev2');
  assert.equal((await h.command(['review', 'record', '--verdict', 'APPROVE'])).status, 0);
  assert.ok(reviewState(await h.decisions(), []).hold, 'the close rule rejects this APPROVE');
  const held = (await h.dispatch(IMPLEMENT)).evidence.join('\n');
  assert.doesNotMatch(held, /a review that found nothing|delivered/, held);
  assert.match(held, /an APPROVE follows a BLOCK here: `run close` says whether it counts[^\n…]*the fix round needs none$/m, held);
  // Control: an APPROVE the close accepts (no BLOCK before it) keeps the line it had.
  const ok = await built(t);
  await ok.review('rev1');
  assert.equal((await ok.command(['review', 'record', '--verdict', 'APPROVE'])).status, 0);
  assert.equal(reviewState(await ok.decisions(), []).hold, null);
  assert.match((await ok.dispatch(IMPLEMENT)).evidence.join('\n'), /this run has an APPROVE \(a review that found nothing\)/);
});

// The regression test of the major finding (N1): the close read only recorded verdicts, so a review that BLOCKed in prose,
// with nobody running `review record`, let the run close. A reviewer's end now owes a recorded verdict (`reviewState`).
test('a reviewer that ends with a verdict in prose and no recorded verdict does not let the run close; recording the verdict, or a fix and a later reviewer, does', async (t) => {
  const stopped = (b, id, message) => b.send('SubagentStop', { ...b.agent(id, 'code-reviewer'), last_assistant_message: message });
  const close = async (b) => denied(await b.shell('llm-orchestrator run close'));

  // 1. The review found nothing and said so in prose: held until that verdict is recorded, then closed.
  const a = await built(t);
  await a.review('rev1');
  await stopped(a, 'rev1', 'I found nothing. Verdict: APPROVE.');
  await settleOthers(a);
  for (const attempt of [1, 2]) {
    const refusal = await close(a) ?? '';
    assert.match(refusal, /review_block/, `close ${attempt} is refused:\n${refusal}`);
    assert.ok(refusal.includes(HOLD_CAUSES.owed), refusal);
    assert.ok(refusal.includes(HOLD_ACTIONS.owed('llm-orchestrator')), refusal);
  }
  assert.equal((await a.command(['review', 'record', '--verdict', 'APPROVE'])).status, 0);
  assert.equal(await close(a), null, 'recording the verdict releases the close');

  // 2. The review BLOCKed in prose: held; the recorded BLOCK holds on; a fix and a later reviewer, with its verdict, release it.
  const b = await built(t);
  await b.review('rev1');
  await stopped(b, 'rev1', 'Two findings: an off-by-one in the pager, a missing null check. I would block this.');
  await settleOthers(b);
  assert.ok((await close(b) ?? '').includes(HOLD_ACTIONS.owed('llm-orchestrator')), 'the prose BLOCK does not let the run close');
  assert.equal((await b.command(['review', 'record', '--verdict', 'BLOCK', '--findings', '2'])).status, 0);
  const held = await close(b) ?? '';
  assert.ok(held.includes(HOLD_CAUSES.block) && held.includes('`findings=2'), held);
  await b.tool('Skill', { skill: 'superpowers:systematic-debugging' });
  assert.equal(await b.implement('fix2'), null, 'the fix round starts');
  await b.review('rev2');
  await stopped(b, 'rev2', 'The two findings are fixed. Verdict: APPROVE.');
  await settleOthers(b);
  assert.ok((await close(b) ?? '').includes(HOLD_ACTIONS.verdict('llm-orchestrator')), 'the later reviewer\'s prose verdict is not read either');
  assert.equal((await b.command(['review', 'record', '--verdict', 'APPROVE'])).status, 0);
  assert.equal(await close(b), null, 'a fix, a later reviewer and its recorded verdict release the close');

  // 3. Unchanged: a reviewer that recorded its own verdict before it ended owes nothing more.
  const c = await built(t);
  await c.review('rev1');
  assert.equal((await c.command(['review', 'record', '--verdict', 'APPROVE'])).status, 0);
  await stopped(c, 'rev1', 'Verdict: APPROVE');
  await settleOthers(c);
  assert.equal(await close(c), null);
});
