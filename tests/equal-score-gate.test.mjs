// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// Equal-score routing and the flow gate. The gate holds a subagent start to what the run's own `dispatch` printed (the
// model family it recorded), never to the model the pair's tier floor would name. A seat the equal-score rule swapped
// (haiku for an X pair, fable for an X review) is what the dispatch printed, so the start that passes it is not refused
// and no deviation is recorded; the start that passes the family the unswapped pair would have used is refused, exactly
// as for any other dispatched seat. `dispatch --score-margin` is a known option to the gate's own argument check.
//
// The synthetic swap record is written the way `bin/dispatch.mjs` writes it (`noteDecision`: kind, role, phase, family,
// tier, areas), because the real registry is data in flux; the CLI's own swap is covered by tests/equal-score-routing.test.mjs.
import './state-preload.mjs';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { noteDecision } from '../lib/decisions.mjs';
import { handleHook } from '../lib/flow-gate.mjs';
import { requestPath } from '../lib/request-file.mjs';
import { dispatchArgsRefusal } from '../lib/vocabulary.mjs';
import { variantPackage } from './cost-registry-fixture.mjs';
import { FRONTIER_SWAP_REGISTRY } from './dispatch-fixture.mjs';

// The CLI runs from a scratch copy of the package whose registry has a cheaper swap onto tier F (the live one has none since
// Opus 5.6 undercuts every Fable 5.2 point): FRONTIER_SWAP_REGISTRY, tests/dispatch-fixture.mjs.
const CLI = `${variantPackage(FRONTIER_SWAP_REGISTRY)}bin/llm-orchestrator.mjs`;
const denied = (output) => (output?.hookSpecificOutput?.permissionDecision === 'deny' ? output.hookSpecificOutput.permissionDecisionReason : null);
const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('LLM_ORCHESTRATOR_') && !name.startsWith('CLAUDE') && name !== 'XDG_STATE_HOME'));
const ROLE = (name) => `llm-orchestrator:${name}`;

/** A temp project with a run open in session `s1`, and a way to record a dispatch decision and start a subagent. */
async function bench(t) {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'equal-score-gate-')));
  t.after(() => rm(base, { recursive: true, force: true }));
  const root = join(base, 'project');
  const home = join(base, 'home');
  const state = join(base, 'state');
  for (const directory of [join(root, '.git'), home, state]) await mkdir(directory, { recursive: true });
  let now = Date.now();
  let calls = 0;
  const env = { LLM_ORCHESTRATOR_STATE: state };
  const send = (hook_event_name, extra = {}) => handleHook({ payload: { hook_event_name, session_id: 's1', cwd: root, tool_use_id: `t${++calls}`, prompt_id: `p${++calls}`, ...extra }, project: root, env, home, now: (now += 1000) });
  const tool = (tool_name, tool_input) => send('PreToolUse', { tool_name, tool_input });
  const cli = (args) => spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', cwd: root, env: { ...cleanEnv(), HOME: home, LLM_ORCHESTRATOR_STATE: state, LLM_ORCHESTRATOR_SESSION: 's1', CLAUDE_PROJECT_DIR: root } });
  await send('UserPromptSubmit', { prompt: 'add a rounding helper to the cart total' });
  await tool('Skill', { skill: 'orchestrate-core' });
  await tool('Bash', { command: 'llm-orchestrator run start --type BUG_FIX --shards 3' });
  assert.equal(cli(['run', 'start', '--type', 'BUG_FIX', '--shards', '3']).status, 0);
  return {
    root,
    tool,
    cli,
    /** What `dispatch` records for a seat it printed: the family it names, and the tier it routed. */
    async dispatched({ role, phase, family, tier, equalScore = false }) {
      const written = await noteDecision(root, { kind: 'dispatch', role, phase, family, tier, declared_area: 'none', area: 'none', ...(equalScore ? { equal_score: true } : {}) }, { env: { LLM_ORCHESTRATOR_SESSION: 's1' }, now: (now += 1000) });
      assert.equal(written, true, 'the run is open, so the decision is recorded');
    },
    async start(role, model) {
      await tool('Bash', { command: 'llm-orchestrator budget spend --tier S --area none' });
      return tool('Agent', { subagent_type: ROLE(role), description: `${role} shard`, name: `${role}-1`, prompt: `Read ${requestPath(root, 's1')} first, then do the work.`, ...(model ? { model } : {}) });
    },
  };
}

test('a swapped implementation seat (haiku printed for an X pair) starts on haiku: the gate compares the printed family, not the pair tier', async (t) => {
  const b = await bench(t);
  await b.dispatched({ role: 'backend-fixer', phase: 'fix', family: 'haiku', tier: 'X' });
  assert.equal(denied(await b.start('backend-fixer', 'haiku')), null, 'the printed (swapped) model starts');
});

test('the start on the family the unswapped pair would have used is the one the gate refuses, naming the printed family', async (t) => {
  const b = await bench(t);
  await b.dispatched({ role: 'backend-fixer', phase: 'fix', family: 'haiku', tier: 'X' });
  const reason = denied(await b.start('backend-fixer', 'opus'));
  assert.ok(reason, 'a start on opus where haiku was printed is refused, as for any dispatched seat');
  assert.match(reason, /haiku/, 'the refusal names the printed family');
});

test('a swapped review seat (fable printed for an X review) starts on fable and is not counted as a consult', async (t) => {
  const b = await bench(t);
  await b.dispatched({ role: 'code-reviewer', phase: 'review', family: 'fable', tier: 'F' });
  assert.equal(denied(await b.start('code-reviewer', 'fable')), null, 'the printed (swapped) review model starts');
  const state = JSON.parse(await readFile(join(b.root, '.orchestrator-run', 'sessions', 's1.json'), 'utf8'));
  assert.ok(!state.run?.frontier_starts?.length, 'a reviewer on a frontier model is a seat a review floor asked for, not a pending consult');
});

test('the gate accepts dispatch --score-margin and refuses a value that is neither a number nor off', () => {
  const base = ['--task-type', 'FEATURE', '--phase', 'implementation', '--area', 'none'];
  for (const value of ['off', '0', '2', '3.5']) assert.equal(dispatchArgsRefusal([...base, '--score-margin', value]), null, value);
  assert.equal(dispatchArgsRefusal([...base, '--score-margin=off']), null, '--score-margin=off');
  assert.match(dispatchArgsRefusal([...base, '--score-margin', 'banana']), /score-margin/);
  assert.match(dispatchArgsRefusal([...base, '--score-margin']), /Missing value for --score-margin/);
});

// A frontier model that an equal-score dispatch paid for (ledger kind `equal-score`, the decision row says `equal_score`) is
// the cheaper variant the algorithm picked for a worker: the start is no advisor consult, so it queues no consult and owes no card.
const stateOf = async (b) => JSON.parse(await readFile(join(b.root, '.orchestrator-run', 'sessions', 's1.json'), 'utf8'));

test('a WRITING seat on fable that an equal-score dispatch paid for is no frontier start: no consult is queued', async (t) => {
  const b = await bench(t);
  await b.dispatched({ role: 'backend-fixer', phase: 'fix', family: 'fable', tier: 'X', equalScore: true });
  assert.equal(denied(await b.start('backend-fixer', 'fable')), null, 'the printed model starts');
  const state = await stateOf(b);
  assert.ok(!state.run?.frontier_starts?.length, `no frontier_starts entry: ${JSON.stringify(state.run?.frontier_starts)}`);
  assert.ok(!state.run?.frontier_uses, 'and no frontier use is counted');
});

test('a decision-phase seat on fable that an equal-score dispatch paid for is no consult either', async (t) => {
  const b = await bench(t);
  await b.dispatched({ role: 'orchestrator', phase: 'plan', family: 'fable', tier: 'X', equalScore: true });
  assert.equal(denied(await b.start('orchestrator', 'fable')), null);
  const state = await stateOf(b);
  assert.ok(!state.run?.frontier_starts?.length, 'a paid swap is a worker seat in a decision phase too');
});

test('control: a named frontier model that no equal-score dispatch paid for is still a frontier start (a consult)', async (t) => {
  const b = await bench(t);
  await b.dispatched({ role: 'backend-fixer', phase: 'fix', family: 'fable', tier: 'F' });
  assert.equal(denied(await b.start('backend-fixer', 'fable')), null, 'the printed model starts');
  const state = await stateOf(b);
  assert.equal(state.run?.frontier_starts?.length, 1, 'the gate counts the start as a frontier consult, whichever rule seated the model');
  assert.equal(state.run?.frontier_uses, 1);
});

test('control: a paid swap onto another family does not make a start on fable a worker seat: it is refused, fable was not printed', async (t) => {
  const b = await bench(t);
  await b.dispatched({ role: 'backend-fixer', phase: 'fix', family: 'haiku', tier: 'X', equalScore: true });
  assert.ok(denied(await b.start('backend-fixer', 'fable')), 'fable was never printed for this role, so the start is refused');
});

test('the real dispatch of a cheaper swap onto fable leaves a start on it no consult in the gate', async (t) => {
  const b = await bench(t);
  // code-reviewer on the security area still takes the swap (opus-5-6 xhigh -> fable-5-2 xhigh on the scratch registry of FRONTIER_SWAP_REGISTRY); backend-fixer does not.
  const out = b.cli(['dispatch', '--task-type', 'BUG_FIX', '--phase', 'fix', '--role', ROLE('code-reviewer'), '--area', 'security', '--harness', 'claude', '--json']);
  assert.equal(out.status, 0, out.stderr);
  const brief = JSON.parse(out.stdout);
  assert.equal(brief.budget.kind, 'equal-score', JSON.stringify(brief.budget));
  assert.equal(brief.dispatch.agent_model, 'fable');
  assert.equal(denied(await b.start('code-reviewer', 'fable')), null);
  const state = await stateOf(b);
  assert.ok(!state.run?.frontier_starts?.length, 'the swap this dispatch paid for is a worker seat');
});
