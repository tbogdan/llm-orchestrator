// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// Review findings on adaptive routing (Tasks 5-6), each pinned by a probe:
//   M1 rounds are not counted twice (the session's own closed runs are in its state already);
//   M2 risk files come from allowed writes of writers in the open run, are cleared at close, and the topic's file
//      hashes are built from project-relative paths;
//   M4 a step-up answers a new failure once, and a complaint that exists only in another session's ledger row steps nothing up;
//   M5 a phase that seats a read-only role by name keeps its pair.
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { decideRouting } from '../lib/complexity.mjs';
import { handleHook, normalizePayload, recordImplementation } from '../lib/flow-gate.mjs';
import { writeRequest } from '../lib/request-file.mjs';
import { readSessionSignals } from '../lib/session-signals.mjs';
import { hashPath, recordRound, sessionFailures, topicKey } from '../lib/signals.mjs';

const DISPATCH = fileURLToPath(new URL('../bin/dispatch.mjs', import.meta.url));
const ROUTE = fileURLToPath(new URL('../bin/route.mjs', import.meta.url));
const KEY = 'a1b2c3d4'.repeat(8);
const FIRST = 'fix the checkout total rounding in the cart';
const NOW = Date.parse('2026-12-03T10:00:00Z');
const CLI = 'node "/rt/bin/llm-orchestrator.mjs"';
const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('LLM_ORCHESTRATOR_') && !name.startsWith('CLAUDE')));
import { sessionKey as sessionKeyOf } from '../lib/request-file.mjs';
const topicOf = (text = FIRST) => topicKey({ requestText: text, files: [] }, { key: KEY });
const rounds = (kinds, state = {}) => kinds.reduce((acc, kind, index) => recordRound(acc, topicOf(), kind, { now: NOW + (index + 1) * 1000 }), state);

async function fixture(t, { state: sessionState = {}, rows = [] } = {}) {
  const base = await mkdtemp(join(tmpdir(), 'adaptive-fixes-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const project = join(base, 'project');
  const state = join(base, 'state');
  await mkdir(join(project, '.git'), { recursive: true });
  await mkdir(join(project, '.orchestrator-run', 'sessions'), { recursive: true });
  await mkdir(state, { recursive: true });
  await writeFile(join(state, 'signal-key'), `${KEY}\n`, { mode: 0o600 });
  await writeRequest(project, 's1', [FIRST]);
  await writeFile(join(project, '.orchestrator-run', 'sessions', 's1.json'), JSON.stringify({ session: 's1', ...sessionState }));
  if (rows.length > 0) await writeFile(join(project, '.orchestrator-run', 'history.jsonl'), rows.map((row) => `${JSON.stringify(row)}\n`).join(''));
  return { project, state, home: base };
}
const env = (f) => ({ ...cleanEnv(), HOME: f.home, LLM_ORCHESTRATOR_STATE: f.state, LLM_ORCHESTRATOR_SESSION: 's1' });
const dispatch = (f, args) => {
  const run = spawnSync(process.execPath, [DISPATCH, '--task-type', 'BUG_FIX', ...args, '--dry-run', '--json', '--harness', 'claude', '--project', f.project], { encoding: 'utf8', env: env(f) });
  assert.equal(run.status, 0, run.stderr);
  return JSON.parse(run.stdout);
};
const FIX = ['--phase', 'fix', '--role', 'backend-fixer', '--area', 'none'];
const row = (extra) => ({ closed_at: new Date().toISOString(), topic: topicOf(), rounds: 1, complaints: 0, review_failed: false, ...extra });

// ------------------------------------------------------------------ M1
test('M1: one fix round stays MODERATE even though its closed run is in the ledger too', async (t) => {
  const f = await fixture(t, { state: { signals: rounds(['implementation']) }, rows: [row({ session: hashPath('s1', KEY) })] });
  const brief = dispatch(f, FIX);
  assert.notEqual(brief.dispatch.complexity.level, 'COMPLEX');
  // A SIMPLE reading lowers a standard seat one step, in dispatch as in route.
  assert.equal(`${brief.dispatch.tier} ${brief.dispatch.thinking_level}`, 'S T1');
});

test('M1: a closed run of another session still counts', async (t) => {
  const f = await fixture(t, { state: { signals: rounds(['implementation']) }, rows: [row({ session: hashPath('other', KEY) })] });
  const read = await readSessionSignals({ project: f.project, env: env(f), stateRoot: f.state });
  assert.equal(read.signals.rounds, 2);
  assert.equal(dispatch(f, FIX).dispatch.complexity.level, 'COMPLEX');
});

// ------------------------------------------------------------------ M4
test('M4: a step-up is owed once per new failure and the writing round that starts consumes it', async (t) => {
  const failed = rounds(['implementation', 'review', 'implementation']);
  assert.equal(sessionFailures(failed, topicOf()), 1);
  const owed = await fixture(t, { state: { signals: failed } });
  assert.equal(dispatch(owed, FIX).dispatch.routed_pair, 'X T3');
  const answered = await fixture(t, { state: { signals: { ...failed, stepped_for: 1 } } });
  assert.equal(dispatch(answered, FIX).dispatch.routed_pair, 'S T3', 'COMPLEX by signal, no step-up left');
  const again = await fixture(t, { state: { signals: { ...rounds(['implementation', 'review', 'implementation', 'review', 'implementation']), stepped_for: 1 } } });
  assert.equal(dispatch(again, FIX).dispatch.routed_pair, 'X T3', 'a second failure is a new step-up');
  assert.equal(decideRouting({ signals: { rounds: 2, reopened: false, review_failed: true, failures: 1, stepped_for: 1 } }).stepUp, 0);
  assert.equal(decideRouting({ signals: { rounds: 3, reopened: false, review_failed: true, failures: 2, stepped_for: 1 } }).stepUp, 1);
});

test('M4: recordImplementation marks the failures answered by the round it starts', () => {
  const run = { topic: topicOf() };
  const session = { run, signals: rounds(['implementation', 'review']) };
  recordImplementation(session, { hashKey: KEY, requestText: FIRST }, NOW + 9000);
  assert.equal(sessionFailures(session.signals, topicOf()), 1, 'the round after a review is a failure');
  assert.equal(session.signals.stepped_for, 1, 'and it answers the step-up owed for it');
});

test('M4: a complaint that exists only in another session\'s ledger row makes the topic COMPLEX but steps nothing up', async (t) => {
  const f = await fixture(t, { state: { signals: rounds(['implementation']) }, rows: [row({ session: hashPath('other', KEY), complaints: 1 })] });
  const brief = dispatch(f, FIX);
  assert.equal(brief.dispatch.complexity.level, 'COMPLEX');
  assert.equal(brief.dispatch.routed_pair, 'S T3');
});

// ------------------------------------------------------------------ M5
test('M5: a phase that seats the read-only role keeps its pair; a helper the phase does not name gets the cheap seat', () => {
  const route = (task, phase, role) => {
    const run = spawnSync(process.execPath, [ROUTE, '--task', task, '--phase', phase, '--role', role, '--cheap-read-only', '--json', '--harness', 'claude'], { encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr);
    return JSON.parse(run.stdout).pair;
  };
  assert.equal(route('INCIDENT', 'specialist_evidence', 'route-data-flow-tracer'), 'S T2');
  assert.equal(route('DEPLOY', 'soak', 'production-telemetry-collector'), 'S T2');
  assert.equal(route('BUG_FIX', 'reproduce', 'route-data-flow-tracer'), 'W T0-T1');
  assert.equal(route('BUG_FIX', 'hypothesis', 'explore'), 'W T0-T1');
});

// ------------------------------------------------------------------ M2
async function gate(t) {
  const f = await fixture(t, {});
  await rm(join(f.project, '.orchestrator-run', 'sessions', 's1.json'));
  let at = NOW;
  const send = (name, extra = {}) => handleHook({ payload: { hook_event_name: name, session_id: 's1', cwd: f.project, ...extra }, project: f.project, env: { LLM_ORCHESTRATOR_STATE: f.state }, home: '/nonexistent-home', cli: CLI, now: (at += 1000) });
  const write = (path, who = {}) => send('PreToolUse', { tool_name: 'Write', tool_input: { file_path: join(f.project, path), content: 'x' }, ...who });
  const bash = (command) => send('PreToolUse', { tool_name: 'Bash', tool_input: { command } });
  const state = async () => JSON.parse(await readFile(join(f.project, '.orchestrator-run', 'sessions', 's1.json'), 'utf8'));
  const risk = async () => (await state().catch(() => ({}))).signals?.risk_files ?? [];
  // The way a run opens: the prompt, then the entrypoint skill, then the run start.
  const open = async (type) => {
    await send('UserPromptSubmit', { prompt: FIRST });
    await send('PreToolUse', { tool_name: 'Skill', tool_input: { skill: 'orchestrate-core' } });
    const answer = await bash(`llm-orchestrator run start --type ${type} --shards 1`);
    assert.notEqual(answer?.hookSpecificOutput?.permissionDecision, 'deny', answer?.hookSpecificOutput?.permissionDecisionReason);
  };
  return { ...f, send, write, bash, state, risk, open };
}
const WRITER = { agent_id: 'impl-1', agent_type: 'llm-orchestrator:backend-fixer' };
const REVIEWER = { agent_id: 'rev-1', agent_type: 'llm-orchestrator:code-reviewer' };

test('M2: risk files come from allowed writes of writers in the open run, never from a reviewer, a refused write or no run', async (t) => {
  const g = await gate(t);
  await g.open('BUG_FIX');
  await g.write('src/auth/session.ts', WRITER);
  await g.write('src/ui/Button.tsx', WRITER);
  await g.write('src/payments/charge.ts', REVIEWER);
  const refused = await g.write('src/billing/invoice.ts');
  assert.equal(refused?.hookSpecificOutput?.permissionDecision, 'deny', 'the main thread may not edit in a delegated BUG_FIX run');
  assert.deepEqual(await g.risk(), ['src/auth/session.ts']);
});

test('M2: with no run open nothing is kept', async (t) => {
  const g = await gate(t);
  await g.write('src/auth/early.ts', WRITER);
  await g.write('src/auth/main.ts');
  assert.deepEqual(await g.risk(), []);
});

test('M2: the list is cleared when the run closes', async (t) => {
  const g = await gate(t);
  await g.open('CONFIG');
  await g.write('src/auth/session.ts', WRITER);
  assert.deepEqual(await g.risk(), ['src/auth/session.ts']);
  await g.bash('llm-orchestrator run close');
  const state = await g.state();
  assert.equal(state.run ?? null, null, 'the run closed');
  assert.deepEqual(state.signals?.risk_files ?? [], []);
});

test('M2: the topic\'s file hashes are made from project-relative paths (normalizePayload.projectPaths)', () => {
  const root = '/work/project';
  const payload = { hook_event_name: 'PreToolUse', session_id: 's1', cwd: root, tool_name: 'Write', tool_input: { file_path: `${root}/src/auth/session.ts`, content: 'x' } };
  const event = normalizePayload(payload, { root });
  assert.deepEqual(event.projectPaths, ['src/auth/session.ts']);
  assert.deepEqual(event.riskPaths, ['src/auth/session.ts']);
  assert.ok(event.writes.every((entry) => /^[0-9a-f]{12}$/.test(entry)), 'writes stay the hashed ids the rest of the gate uses');
});

// ------------------------------------------------------------------ M4 ordering
test('M4: the first fix writer after a review is stepped up, once, and only writers are', async (t) => {
  const reviewed = rounds(['implementation', 'review']);
  const before = await fixture(t, { state: { signals: reviewed } });
  const first = dispatch(before, FIX);
  assert.equal(first.dispatch.step_up, 1, 'a fix is pending after the review');
  assert.equal(first.dispatch.routed_pair, 'X T2');
  for (const role of ['explore', 'route-data-flow-tracer', 'code-reviewer']) {
    assert.equal(dispatch(before, ['--phase', 'hypothesis', '--role', role, '--area', 'none']).dispatch.step_up, 0, `${role} is never stepped up`);
  }
  // The writer starts: the gate records the round and what it answered.
  const session = { run: { topic: topicOf() }, signals: reviewed };
  recordImplementation(session, { hashKey: KEY, requestText: FIRST }, NOW + 20000);
  const after = await fixture(t, { state: { signals: session.signals } });
  assert.equal(dispatch(after, FIX).dispatch.step_up, 0, 'the next writer dispatch is not');
  assert.equal(dispatch(after, FIX).dispatch.routed_pair, 'S T3', 'COMPLEX by signal, no step');
});

test('M1: the ledger names a session by an HMAC under the signal key, not by its id hash', async (t) => {
  const f = await fixture(t, { state: { signals: rounds(['implementation']) }, rows: [row({ session: hashPath('s1', KEY) })] });
  assert.equal((await readSessionSignals({ project: f.project, env: env(f), stateRoot: f.state })).signals.rounds, 1);
  const plain = await fixture(t, { state: { signals: rounds(['implementation']) }, rows: [row({ session: sessionKeyOf('s1') })] });
  assert.equal((await readSessionSignals({ project: plain.project, env: env(plain), stateRoot: plain.state })).signals.rounds, 2, 'an unkeyed hash is another name');
});
