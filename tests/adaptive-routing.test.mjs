// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// Automatic decisions in dispatch (adaptive orchestration, Task 5). The observed signals of a topic (rounds,
// a reopened complaint, a failed review) and the files touched in risk areas decide the complexity, the tier
// step and the area floor; the model sets no flag for them. Everything runs through the real
// `bin/dispatch.mjs --dry-run --json` in a temp project whose session state (`.orchestrator-run/sessions/s1.json`,
// key `signals`) was prepared with the same `recordRound` the gate uses, plus the pure `decideRouting`.
//
// Interfaces these tests fix where the plan leaves them open:
//   - the topic of a dispatch is the topic key of the session's request file (`request-<hash>.md`), hashed with the
//     install's `<state root>/signal-key`, matched against `signals.topics` of the session state (`sameTopic`);
//   - files touched in risk areas are `signals.risk_files` in the session state: project-relative paths, readable;
//   - `decideRouting({ inferred, declared, reason, signals, area, riskFiles, profile })`, exported by
//     `lib/complexity.mjs`: `inferred` and `declared` are level names, `signals` is `{ rounds, reopened, review_failed }`,
//     `area` is an area name or 'none'/null/undefined, `profile` defaults to 'balanced'; it returns
//     `{ complexity, stepUp: 0|1, area, why: string[] }` with `area` 'none' when no risk applies;
//   - the JSON brief carries `decided: string[]` and `dispatch.complexity.source === 'signals'` when signals
//     raised the level; the text brief prints one `decided: <why>` line per automatic decision.
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import * as complexity from '../lib/complexity.mjs';
import { writeRequest } from '../lib/request-file.mjs';
import { recordRound, topicKey } from '../lib/signals.mjs';

const BIN = fileURLToPath(new URL('../bin/dispatch.mjs', import.meta.url));
const KEY = 'a1b2c3d4'.repeat(8);
const FIRST = 'fix the checkout total rounding in the cart';
const OTHER = 'rename the sidebar navigation labels for the settings screen';
const NOW = Date.parse('2026-12-03T10:00:00Z');

const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('LLM_ORCHESTRATOR_') && !name.startsWith('CLAUDE')));

/** A project with its request file, the install's signal key and a session state holding `signals`. */
async function fixture(t, { signals = {}, request = FIRST } = {}) {
  const base = await mkdtemp(join(tmpdir(), 'adaptive-routing-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const project = join(base, 'project');
  const state = join(base, 'state');
  await mkdir(join(project, '.git'), { recursive: true });
  await mkdir(join(project, '.orchestrator-run', 'sessions'), { recursive: true });
  await mkdir(state, { recursive: true });
  await writeFile(join(state, 'signal-key'), `${KEY}\n`, { mode: 0o600 });
  await writeRequest(project, 's1', [request]);
  await writeFile(join(project, '.orchestrator-run', 'sessions', 's1.json'), JSON.stringify({ signals }));
  return { project, state, home: base };
}

/** The signals state of a topic after the given rounds, built with the gate's own `recordRound`. */
function roundsOf(kinds, text = FIRST) {
  const topic = topicKey({ requestText: text, files: [] }, { key: KEY });
  let at = NOW;
  return kinds.reduce((state, kind) => recordRound(state, topic, kind, { now: (at += 1000) }), {});
}
const TWO_ROUNDS = ['implementation', 'implementation'];
const FAILED_REVIEW = ['implementation', 'review', 'implementation'];
const COMPLAINT = ['implementation', 'complaint'];

function dispatch(f, args, { json = true } = {}) {
  const run = spawnSync(process.execPath, [BIN, '--task-type', 'BUG_FIX', ...args, '--dry-run', '--explain', ...(json ? ['--json'] : []), '--harness', 'claude', '--project', f.project],
    { encoding: 'utf8', env: { ...cleanEnv(), HOME: f.home, LLM_ORCHESTRATOR_STATE: f.state, LLM_ORCHESTRATOR_SESSION: 's1' } });
  assert.equal(run.status, 0, `dispatch exited ${run.status}: ${run.stderr}`);
  return json ? JSON.parse(run.stdout) : run.stdout;
}
const FIX = ['--phase', 'fix', '--role', 'backend-fixer', '--area', 'none'];
const HYPOTHESIS = ['--phase', 'hypothesis', '--role', 'backend-fixer', '--area', 'none'];
const tierOf = (brief) => `${brief.dispatch.tier} ${brief.dispatch.thinking_level}`;

// ------------------------------------------------------------------ the five tests the plan lists
test('second round on a topic makes the task COMPLEX and asks for the advisor on the decision phase', async (t) => {
  const f = await fixture(t, { signals: roundsOf(TWO_ROUNDS) });
  const brief = dispatch(f, HYPOTHESIS);
  assert.equal(brief.dispatch.complexity.level, 'COMPLEX', 'the request alone reads as a small task; two rounds make it hard');
  assert.equal(brief.dispatch.complexity.source, 'signals');
  assert.equal(brief.learning.action, 'advisor', 'a COMPLEX decision phase reaches the advisor');
  assert.ok(brief.next.some((step) => /advisor/i.test(step)), 'the brief names the consult');
});

test('a declared lower complexity with a reason is ignored when the topic was reopened', async (t) => {
  const f = await fixture(t, { signals: roundsOf(COMPLAINT) });
  const brief = dispatch(f, [...FIX, '--complexity', 'SIMPLE', '--complexity-reason', 'one line change']);
  assert.equal(brief.dispatch.complexity.level, 'COMPLEX');
  assert.equal(brief.dispatch.complexity.source, 'signals');
  assert.ok([...brief.notes, ...brief.decided].some((line) => /SIMPLE/.test(line) && /reopen/i.test(line)), 'the brief says the declaration was not taken, and why');
});

test('the round after a failed review steps up one tier (S T3 to X T3) and only once', async (t) => {
  const failed = await fixture(t, { signals: roundsOf(FAILED_REVIEW) });
  const brief = dispatch(failed, [...FIX, '--score-margin', 'off']);
  assert.equal(tierOf(brief), 'X T3', 'COMPLEX seats S T3; the failed review steps it up to X T3');
  assert.equal(brief.dispatch.agent_model, 'opus');
  // Two failed reviews are still one step: never straight to the frontier tier.
  const twice = await fixture(t, { signals: roundsOf(['implementation', 'review', 'implementation', 'review', 'implementation']) });
  assert.equal(dispatch(twice, FIX).dispatch.routed_pair, 'X T3');
});

test('two plain fix rounds raise the complexity to COMPLEX but do not step up the tier', async (t) => {
  const f = await fixture(t, { signals: roundsOf(TWO_ROUNDS) });
  assert.equal(tierOf(dispatch(f, FIX)), 'S T3');
});

test('--area none with touched auth files uses the auth floor', async (t) => {
  const f = await fixture(t, { signals: { ...roundsOf(['implementation']), risk_files: ['src/auth/session.ts'] } });
  const brief = dispatch(f, FIX);
  assert.equal(brief.dispatch.routed_pair, 'X T3', 'the auth implementation floor');
  assert.match(brief.dispatch.why.join('; '), /auth/);
  assert.ok(brief.decided.some((line) => /auth/.test(line)), 'the brief says the area came from the touched files');
});

test('read-only roles (explore, route-data-flow-tracer, production-telemetry-collector) keep the cheapest seat that clears the floor', async (t) => {
  const f = await fixture(t, { signals: roundsOf(FAILED_REVIEW) });
  const risky = await fixture(t, { signals: { ...roundsOf(FAILED_REVIEW), risk_files: ['src/auth/session.ts'] } });
  for (const role of ['explore', 'route-data-flow-tracer', 'production-telemetry-collector']) {
    const args = ['--phase', 'hypothesis', '--role', role, '--area', 'none'];
    const plain = dispatch(f, args);
    assert.equal(plain.dispatch.tier, 'W', `${role}: no floor, so the cheapest seat, whatever the signals say`);
    const text = dispatch(f, args, { json: false });
    assert.match(text, /^(decided|next): .*read-only/m, `${role}: the brief says it is routed cheap because it is read-only`);
    // The auth floor for work that does not write is S T3: not X T3 from the step-up, not W.
    assert.equal(dispatch(risky, args).dispatch.routed_pair, 'S T3', `${role}: the non-writing auth floor`);
  }
});

// ------------------------------------------------------------------ what must not change
test('signals of another topic, and a first round alone, leave the inferred level and tier alone', async (t) => {
  const elsewhere = await fixture(t, { signals: roundsOf([...FAILED_REVIEW, 'complaint'], OTHER) });
  const first = await fixture(t, { signals: roundsOf(['implementation']) });
  for (const f of [elsewhere, first]) {
    const brief = dispatch(f, FIX);
    assert.notEqual(brief.dispatch.complexity.level, 'COMPLEX');
    // The inferred SIMPLE reading keeps its own tier: one step under S T2, in dispatch as in route.
    assert.equal(tierOf(brief), 'S T1');
  }
});

test('without signals a declared lower complexity with a reason is accepted', async (t) => {
  const f = await fixture(t, { signals: {} });
  const brief = dispatch(f, [...FIX, '--complexity', 'SIMPLE', '--complexity-reason', 'one line change']);
  assert.equal(brief.dispatch.complexity.level, 'SIMPLE');
  assert.equal(brief.dispatch.complexity.source, 'declared');
});

// ------------------------------------------------------------------ decideRouting, the pure decision
const decide = (input) => {
  assert.equal(typeof complexity.decideRouting, 'function', 'lib/complexity.mjs exports decideRouting');
  return complexity.decideRouting({ inferred: 'MODERATE', declared: null, reason: null, signals: { rounds: 0, reopened: false, review_failed: false }, area: 'none', riskFiles: [], profile: 'balanced', ...input });
};

test('decideRouting: complexity is the larger of the inferred level and COMPLEX by signal, and says why', () => {
  const quiet = decide({});
  assert.deepEqual([quiet.complexity, quiet.stepUp, quiet.area], ['MODERATE', 0, 'none']);
  for (const signals of [{ rounds: 2, reopened: false, review_failed: false }, { rounds: 1, reopened: true, review_failed: false }, { rounds: 2, reopened: false, review_failed: true }]) {
    const hard = decide({ signals });
    assert.equal(hard.complexity, 'COMPLEX');
    assert.ok(hard.why.length > 0 && hard.why.every((line) => typeof line === 'string'));
  }
  assert.equal(decide({ inferred: 'CRITICAL', signals: { rounds: 3, reopened: false, review_failed: false } }).complexity, 'CRITICAL', 'a signal never lowers a level');
});

test('decideRouting: a declared lower level with a reason stands only while no signal is present', () => {
  assert.equal(decide({ inferred: 'COMPLEX', declared: 'SIMPLE', reason: 'tiny' }).complexity, 'SIMPLE');
  assert.equal(decide({ inferred: 'COMPLEX', declared: 'SIMPLE' }).complexity, 'COMPLEX', 'no reason, no lowering');
  for (const signals of [{ rounds: 2, reopened: false, review_failed: false }, { rounds: 1, reopened: true, review_failed: false }, { rounds: 1, reopened: false, review_failed: true }]) {
    assert.equal(decide({ inferred: 'MODERATE', declared: 'SIMPLE', reason: 'tiny', signals }).complexity, 'COMPLEX');
  }
  assert.equal(decide({ inferred: 'MODERATE', declared: 'CRITICAL' }).complexity, 'CRITICAL', 'a higher declaration always stands');
});

test('decideRouting: only a failed review or a complaint steps the tier up, by one, and a profile does not change that', () => {
  const some = { rounds: 2, reopened: false, review_failed: false };
  assert.equal(decide({ signals: some }).stepUp, 0);
  assert.equal(decide({ signals: { ...some, review_failed: true } }).stepUp, 1);
  assert.equal(decide({ signals: { rounds: 1, reopened: true, review_failed: false } }).stepUp, 1);
  assert.equal(decide({ signals: { rounds: 9, reopened: true, review_failed: true } }).stepUp, 1, 'once, however many failures');
  for (const profile of ['economy', 'balanced', 'quality']) assert.equal(decide({ profile, signals: { ...some, review_failed: true } }).stepUp, 1, `${profile} still steps up`);
});

test('decideRouting: the reason of a step-up names what is owed, not a complaint nobody made', () => {
  const owed = (signals) => decide({ signals: { rounds: 1, reopened: false, review_failed: false, failures: 0, stepped_for: 0, pending_fix: true, ...signals } }).why.join(' ');
  assert.match(owed({}), /: a review of this topic came before it$/);
  // The counts a session holds with these facts: each is one failure no round answered.
  assert.match(owed({ review_failed: true, failures: 1 }), /: a review failed$/);
  assert.match(owed({ reopened: true, failures: 1, complaint: true }), /: the user reopened this topic$/);
  // Without counts (a bare signals object) the facts themselves are the cause.
  assert.match(decide({ signals: { rounds: 1, reopened: false, review_failed: true } }).why.join(' '), /: a review failed$/);
  assert.match(decide({ signals: { rounds: 1, reopened: true, review_failed: true } }).why.join(' '), /: the user reopened this topic$/);
});

test('decideRouting: touched risk files give the area when none was named, and never replace one that was', () => {
  assert.equal(decide({ riskFiles: ['src/auth/session.ts'] }).area, 'auth');
  assert.equal(decide({ area: undefined, riskFiles: ['src/payments/charge.ts'] }).area, 'payments');
  assert.equal(decide({ riskFiles: ['db/migrations/20261203_add_refund_table.sql'] }).area, 'schema-migration');
  assert.equal(decide({ riskFiles: ['src/ui/Button.tsx', 'README.md'] }).area, 'none', 'files outside the risk areas change nothing');
  assert.equal(decide({ area: 'payments', riskFiles: ['src/auth/session.ts'] }).area, 'payments', 'a named area is kept');
  assert.equal(decide({ profile: 'economy', riskFiles: ['src/auth/session.ts'] }).area, 'auth', 'a cost profile never hides a risk area');
});
