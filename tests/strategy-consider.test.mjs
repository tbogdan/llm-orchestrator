// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// E3: before the advisor is called, memory and the strategy cards are looked at, and the outcome is a recorded decision:
// "found card X, use it" or "nothing fits, continue the advisor call". Today `strategy match` is exact (type, phase and
// a tag overlap), so a card about repeated review-block loops stored for BUG_FIX/fix (s-ca5556b524) was never seen from a
// FEATURE plan about the same loop, and the advisor was consulted blind.
//
// Everything runs through the real CLI and the real `handleHook`, in temp projects with their own state root (the strategy
// cards live there, as tests/learning.test.mjs stores them).
//
// Interfaces these tests fix where the spec leaves them open:
//   - `strategy match ... --near [--json]`: JSON has a `near` array; each entry has `id`, `signature`, `title` and `why`
//     (why it is near: the shared tag, the same area, or the same type in another phase). Near means: the same area, or at
//     least one shared tag, or the same task type with overlapping tags in another phase. The text output names each id.
//     `strategy match` without `--near` is unchanged (`match: null` when nothing matches exactly).
//   - `strategy consider --task-type T --phase P (--card ID | --none --reason TEXT) [--memory-checked] [--project ROOT]`:
//     exit 0 and one row in `.orchestrator-run/decisions.jsonl` with `kind: "consider"`, `task_type`, `phase`
//     (canonical), `card` (the id, or absent/null with --none) and `memory_checked: true` when the flag is given; exit 1
//     with nothing recorded for an unknown card id, for --none without --reason, and for neither --card nor --none.
//   - The gate refuses an advisor subagent start, and `strategy advisor ... --run` through Bash, until a `consider` row
//     exists for this run and the type/phase of the advisor's dispatch. The refusal names `strategy match --near`, memory
//     (MemPalace / memory notes), `strategy consider`, and both decisions ("use card" / "continue the advisor call").
//   - After `consider --card X`, a dispatch whose learning would answer advisor answers inject X instead
//     (`learning.action === "inject"`, `learning.strategy_id === X`; its `learning:` text line names X) and prints no
//     consult line. After `consider --none` the consult proceeds (`learning.action === "advisor"`).
//   - At an advisor trigger, before any consider, the dispatch text prints a line with `strategy match --near` and a line
//     with `strategy consider`.
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { handleHook } from '../lib/flow-gate.mjs';
import { requestPath } from '../lib/request-file.mjs';
import { fixture, linesWith } from './dispatch-fixture.mjs';

const CLI = fileURLToPath(new URL('../bin/llm-orchestrator.mjs', import.meta.url));
const ROLE = (name) => `llm-orchestrator:${name}`;
const denied = (output) => (output?.hookSpecificOutput?.permissionDecision === 'deny' ? output.hookSpecificOutput.permissionDecisionReason : null);
const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('LLM_ORCHESTRATOR_') && !name.startsWith('CLAUDE') && name !== 'XDG_STATE_HOME'));
const quote = (word) => (/[\s"']/.test(word) ? JSON.stringify(word) : word);

const CARD = `## When
- Two consecutive reviews BLOCK on the same predicate, each on the previous round's fix.

## Steps
1. When two BLOCKs cite the same predicate, stop the fix round and write the invariant in one sentence; check it has no "or".
2. When briefing the next reviewer, paste the BLOCK criteria; check the verdict names a criterion for each blocking finding.

## Traps
- Adding an arm for each reviewed case: every arm is the next round's hole.

## Verify
- The suite stays green and the next review names a criterion per blocking finding.
`;
// The query of the user's session: a FEATURE plan about a review loop.
const QUERY = ['--task-type', 'FEATURE', '--phase', 'plan', '--area', 'business-logic', '--tags', 'review-loop,escalation'];
const NEAR_TAG = { args: ['--task-type', 'BUG_FIX', '--phase', 'fix', '--tags', 'gate,review-loop,security'], title: 'Closing a repeated review-block loop on a command-parsing gate' };
const NEAR_AREA = { args: ['--task-type', 'FEATURE', '--phase', 'implementation', '--area', 'business-logic', '--tags', 'pricing,discount'], title: 'Price rules live in one table' };
const FAR = { args: ['--task-type', 'BUG_FIX', '--phase', 'hypothesis', '--area', 'security', '--tags', 'differential-test,gate,vocabulary'], title: 'Compare against the last release before shipping alias changes' };

const MODERATE = (() => {
  const parts = ['Implement the following interfaces.'];
  for (let index = 0; index < 2; index += 1) parts.push(`### Interface ${index}\n\`\`\`python\ndef handler_${index}(value, strict=False):\n    ...\n\`\`\`\nIt raises ValueError when the value is invalid.`);
  let text = parts.join('\n\n');
  while (Buffer.byteLength(text) < 3000) text += '\nThe behaviour is described in prose here, with the surrounding context of the product.';
  return text;
})();
const ADVISOR = ['--task-type', 'FEATURE', '--phase', 'plan', '--role', ROLE('advisor'), '--area', 'none'];
const CRITICAL_PLAN = ['--task-type', 'FEATURE', '--phase', 'plan', '--role', ROLE('orchestrator'), '--area', 'none', '--complexity', 'CRITICAL'];

/** A temp project with its own state root; `cli` runs the real CLI in it (session s1). */
async function cards(t) {
  const f = await fixture(t);
  f.cli = (args, input) => spawnSync(process.execPath, [CLI, ...args, '--project', f.project], { encoding: 'utf8', cwd: f.project, input, env: { ...cleanEnv(), HOME: f.base, LLM_ORCHESTRATOR_STATE: f.state, LLM_ORCHESTRATOR_SESSION: 's1' } });
  f.add = ({ args, title }) => {
    const added = f.cli(['strategy', 'add', ...args, '--new-tags', '--title', title, '--file', '-'], CARD);
    assert.equal(added.status, 0, `setup: strategy add ${title}: ${added.stderr}`);
    return JSON.parse(added.stdout).id;
  };
  f.decisions = async () => (await readFile(join(f.project, '.orchestrator-run', 'decisions.jsonl'), 'utf8').catch(() => ''))
    .split('\n').filter(Boolean).map((line) => JSON.parse(line));
  return f;
}

// ------------------------------------------------------------------ (a) strategy match --near
test('E3a: strategy match --near finds the review-loop card of another type and phase by its shared tag, and a card of the same area; each with id, signature, title and why', async (t) => {
  const f = await cards(t);
  const tagged = f.add(NEAR_TAG);
  const area = f.add(NEAR_AREA);
  const far = f.add(FAR);
  assert.equal(tagged, 's-ca5556b524', 'setup: the card of the user\'s session, by its id');
  const run = f.cli(['strategy', 'match', ...QUERY, '--near', '--json']);
  assert.equal(run.status, 0, run.stderr);
  const near = JSON.parse(run.stdout).near;
  assert.ok(Array.isArray(near), `a near list: ${run.stdout}`);
  const byId = Object.fromEntries(near.map((entry) => [entry.id, entry]));
  assert.ok(byId[tagged], `the shared-tag card is near: ${run.stdout}`);
  assert.ok(byId[area], `the same-area card is near: ${run.stdout}`);
  assert.equal(byId[far], undefined, 'a card of another type, phase and area with no shared tag is not near');
  for (const id of [tagged, area]) {
    assert.equal(typeof byId[id].title, 'string');
    assert.ok(byId[id].signature, `${id} has its signature`);
    assert.equal(typeof byId[id].why, 'string', `${id} says why it is near`);
  }
  assert.equal(byId[tagged].title, NEAR_TAG.title);
  assert.match(JSON.stringify(byId[tagged].signature), /BUG_FIX/);
  assert.match(byId[tagged].why, /review-loop/, 'the shared tag');
  assert.match(byId[area].why, /business-logic|area/, 'the same area');
  const text = f.cli(['strategy', 'match', ...QUERY, '--near']);
  assert.equal(text.status, 0, text.stderr);
  assert.match(text.stdout, new RegExp(tagged), 'the text output names the card');
});

test('E3a control: exact strategy match is unchanged: nothing matches the FEATURE plan exactly', async (t) => {
  const f = await cards(t);
  f.add(NEAR_TAG);
  f.add(NEAR_AREA);
  const run = f.cli(['strategy', 'match', ...QUERY, '--json']);
  assert.equal(run.status, 0, run.stderr);
  assert.equal(JSON.parse(run.stdout).match, null);
});

// ------------------------------------------------------------------ (b) strategy consider
/** `cards` with an open FEATURE run (a decision row needs one). */
async function opened(t) {
  const f = await cards(t);
  const started = spawnSync(process.execPath, [CLI, 'run', 'start', '--type', 'FEATURE', '--shards', '2'], { encoding: 'utf8', cwd: f.project, env: { ...cleanEnv(), HOME: f.base, LLM_ORCHESTRATOR_STATE: f.state, LLM_ORCHESTRATOR_SESSION: 's1' } });
  assert.equal(started.status, 0, 'setup: run start');
  return f;
}
const considerRows = (rows) => rows.filter((row) => row.kind === 'consider');

test('E3b: strategy consider --card records a consider decision for the run, type and phase, with the card and memory_checked', async (t) => {
  const f = await opened(t);
  const id = f.add(NEAR_TAG);
  const run = f.cli(['strategy', 'consider', '--task-type', 'FEATURE', '--phase', 'plan', '--card', id, '--memory-checked']);
  assert.equal(run.status, 0, run.stderr);
  const rows = considerRows(await f.decisions());
  assert.equal(rows.length, 1, `one consider row: ${JSON.stringify(await f.decisions())}`);
  assert.equal(rows[0].card, id);
  assert.equal(rows[0].task_type, 'FEATURE');
  assert.equal(rows[0].phase, 'plan');
  assert.equal(rows[0].memory_checked, true);
  assert.match(String(rows[0].run), /^[0-9a-f]+$/, 'tied to the open run');
});

test('E3b: strategy consider --none --reason records "continue the advisor call" with no card', async (t) => {
  const f = await opened(t);
  const run = f.cli(['strategy', 'consider', '--task-type', 'FEATURE', '--phase', 'plan', '--none', '--reason', 'no card or memory note covers this loop']);
  assert.equal(run.status, 0, run.stderr);
  const rows = considerRows(await f.decisions());
  assert.equal(rows.length, 1);
  assert.ok(!rows[0].card, `no card: ${JSON.stringify(rows[0])}`);
});

test('E3b: strategy consider refuses an unknown card, --none without a reason, and neither flag; nothing is recorded', async (t) => {
  const f = await opened(t);
  for (const bad of [
    ['--card', 's-0000000000'],
    ['--none'],
    [],
  ]) {
    const run = f.cli(['strategy', 'consider', '--task-type', 'FEATURE', '--phase', 'plan', ...bad]);
    assert.equal(run.status, 1, `strategy consider ${bad.join(' ')} must exit 1: ${run.stdout}${run.stderr}`);
  }
  assert.deepEqual(considerRows(await f.decisions()), []);
  // The refusal is a usage error, not an unknown subcommand: the good form is accepted (no deadlock).
  assert.equal(f.cli(['strategy', 'consider', '--task-type', 'FEATURE', '--phase', 'plan', '--none', '--reason', 'nothing fits']).status, 0);
});

// ------------------------------------------------------------------ (c) the gate holds the advisor consult on it
async function session(t, { optOut = false } = {}) {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'strategy-consider-')));
  t.after(() => rm(base, { recursive: true, force: true }));
  const root = join(base, 'project');
  const home = join(base, 'home');
  const state = join(base, 'state');
  for (const directory of [join(root, '.git'), home, state]) await mkdir(directory, { recursive: true });
  if (optOut) await writeFile(join(root, '.orchestrator-off'), '');
  let now = Date.now();
  // A call in the same millisecond as the one before waits for the next, so that the clock is never ahead of the one the CLI reads.
  const tick = () => { while (Date.now() <= now); return (now = Date.now()); };
  let calls = 0;
  const send = (hook_event_name, extra = {}) => handleHook({ payload: { hook_event_name, session_id: 's1', cwd: root, tool_use_id: `t${++calls}`, prompt_id: `p${++calls}`, ...extra }, project: root, env: { LLM_ORCHESTRATOR_STATE: state }, home, now: tick() });
  const tool = (tool_name, tool_input, extra = {}) => send('PreToolUse', { tool_name, tool_input, ...extra });
  const shell = (command) => tool('Bash', { command });
  const cli = (args) => spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', cwd: root, env: { ...cleanEnv(), HOME: home, LLM_ORCHESTRATOR_STATE: state, LLM_ORCHESTRATOR_SESSION: 's1', CLAUDE_PROJECT_DIR: root } });
  const printed = {};
  const s = { root, send, tool, shell, cli };
  s.command = async (args) => { const run = cli([...args, '--project', root]); await shell(`llm-orchestrator ${args.map(quote).join(' ')}`); return run; };
  s.dispatch = async (args) => {
    const run = cli(['dispatch', ...args, '--harness', 'claude', '--json', '--project', root]);
    await shell(`llm-orchestrator dispatch ${args.map(quote).join(' ')}`);
    assert.equal(run.status, 0, run.stderr);
    const brief = JSON.parse(run.stdout);
    printed[args[args.indexOf('--role') + 1].replace(/^llm-orchestrator:/, '')] = brief.dispatch.agent_model;
    return brief;
  };
  s.start = async (role) => {
    await shell(`llm-orchestrator budget spend --tier ${role === 'advisor' ? 'F --kind advisor' : 'S'} --area none`);
    return tool('Agent', { subagent_type: ROLE(role), description: `${role} shard`, prompt: `Read ${requestPath(root, 's1')} first.`, ...(printed[role] ? { model: printed[role] } : {}) });
  };
  s.consider = (extra) => s.command(['strategy', 'consider', '--task-type', 'FEATURE', '--phase', 'plan', ...extra]);
  await send('UserPromptSubmit', { prompt: MODERATE });
  await tool('Skill', { skill: 'orchestrate-core' });
  await shell('llm-orchestrator run start --type FEATURE --shards 3');
  if (!optOut) assert.equal(cli(['run', 'start', '--type', 'FEATURE', '--shards', '3']).status, 0);
  return s;
}

test('E3c: an advisor start is refused until strategy consider ran; the refusal names match --near, memory, consider and both decisions', async (t) => {
  const s = await session(t);
  await s.dispatch(ADVISOR);
  const reason = denied(await s.start('advisor'));
  assert.ok(reason, 'the advisor start before any consider decision must be refused');
  assert.match(reason, /strategy match --near/);
  assert.match(reason, /MemPalace|memory/i);
  assert.match(reason, /strategy consider/);
  assert.match(reason, /use card/i);
  assert.match(reason, /continue the advisor call/i);
  const considered = await s.consider(['--none', '--reason', 'no card or memory note covers this plan', '--memory-checked']);
  assert.equal(considered.status, 0, considered.stderr);
  assert.equal(denied(await s.start('advisor')), null, 'after "continue the advisor call" the consult goes ahead');
});

test('E3c: strategy advisor --run through Bash is refused until strategy consider ran', async (t) => {
  const s = await session(t);
  await s.dispatch(ADVISOR);
  const run = 'llm-orchestrator strategy advisor --packet packet.md --harness claude --model claude-fable-5-2 --run';
  const reason = denied(await s.shell(run));
  assert.ok(reason, 'the headless consult before any consider decision must be refused');
  assert.match(reason, /strategy consider/);
  assert.equal((await s.consider(['--none', '--reason', 'nothing fits'])).status, 0);
  assert.equal(denied(await s.shell(run)), null, 'after the decision the headless consult runs');
});

test('E3c: a consider decision for another phase does not release the advisor of the plan', async (t) => {
  const s = await session(t);
  await s.dispatch(ADVISOR);
  const other = await s.command(['strategy', 'consider', '--task-type', 'FEATURE', '--phase', 'tdd', '--none', '--reason', 'about the tests']);
  assert.equal(other.status, 0, other.stderr);
  assert.ok(denied(await s.start('advisor')), 'the consider of the tdd phase is not the plan\'s');
});

test('E3c control: a start that is not the advisor is never held by the consider step', async (t) => {
  const s = await session(t);
  await s.dispatch(['--task-type', 'FEATURE', '--phase', 'tdd', '--role', ROLE('test-engineer'), '--area', 'none']);
  const reason = denied(await s.start('test-engineer'));
  assert.doesNotMatch(reason ?? '', /strategy consider/, `the test-engineer is not held for it: ${reason}`);
});

test('E3c control: an opted-out project is untouched: the advisor start is not refused', async (t) => {
  const s = await session(t, { optOut: true });
  await s.shell(`llm-orchestrator dispatch ${ADVISOR.join(' ')}`);
  const reason = denied(await s.tool('Agent', { subagent_type: ROLE('advisor'), prompt: 'decision packet', model: 'fable' }));
  assert.equal(reason, null);
});

test('E3c: after consider --card X, a dispatch whose learning would consult the advisor injects X and skips the consult', async (t) => {
  const f = await opened(t);
  const id = f.add(NEAR_TAG);
  const before = JSON.parse(f.dispatch(CRITICAL_PLAN, { json: true }).stdout);
  assert.equal(before.learning.action, 'advisor', 'baseline: a CRITICAL FEATURE plan with no exact card consults the advisor');
  assert.equal(f.cli(['strategy', 'consider', '--task-type', 'FEATURE', '--phase', 'plan', '--card', id, '--memory-checked']).status, 0);
  const after = JSON.parse(f.dispatch(CRITICAL_PLAN, { json: true }).stdout);
  assert.equal(after.learning.action, 'inject', `the decided card is injected: ${JSON.stringify(after.learning)}`);
  assert.equal(after.learning.strategy_id, id);
  const text = f.dispatch(CRITICAL_PLAN).stdout;
  assert.equal(linesWith(text, /^learning:/, new RegExp(id)).length, 1, `the learning line names the card:\n${text}`);
  assert.deepEqual(linesWith(text, /^next: consult the advisor/), [], 'no consult is asked for');
});

test('E3c control: after consider --none the consult proceeds (learning stays advisor)', async (t) => {
  const f = await opened(t);
  f.cli(['strategy', 'consider', '--task-type', 'FEATURE', '--phase', 'plan', '--none', '--reason', 'nothing fits']);
  assert.equal(JSON.parse(f.dispatch(CRITICAL_PLAN, { json: true }).stdout).learning.action, 'advisor');
});

// ------------------------------------------------------------------ (d) the hint at the trigger
test('E3d: at an advisor trigger the dispatch prints the strategy match --near hint and the consider command', async (t) => {
  const f = await opened(t);
  const text = f.dispatch(CRITICAL_PLAN).stdout;
  assert.equal(linesWith(text, /strategy match/, /--near/).length >= 1, true, `a strategy match --near hint:\n${text}`);
  assert.equal(linesWith(text, /strategy consider/).length >= 1, true, `the consider command:\n${text}`);
});

test('E3d control: a dispatch with no advisor trigger prints no consider command', async (t) => {
  const f = await opened(t);
  const text = f.dispatch(['--task-type', 'FEATURE', '--phase', 'tdd', '--role', ROLE('test-engineer'), '--area', 'none']).stdout;
  assert.deepEqual(linesWith(text, /strategy consider/), []);
});
