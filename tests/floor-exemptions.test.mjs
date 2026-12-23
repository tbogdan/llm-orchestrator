// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// Two cheap-seat exemptions from the risk-area floor, declared under one key of registries/routing-matrix.json
// (`cheap_seat_exemptions`) and read by lib/router.mjs:
//   1. INCIDENT `evidence` (production-telemetry-collector, read-only, no judgment) keeps the phase's own W T0-T1 pair
//      under a payments/auth area instead of the area's non-writing floor (S T3).
//   2. FEATURE `mechanical` under an area whose implementation floor is S T2 or lower (api-crud) keeps the phase pair
//      (W T0-T1, haiku low), as it does with no area. Under higher floors (payments, auth, security, business-logic)
//      the mechanical phase keeps the floor.
// Everything else keeps its floor: specialist_evidence, synthesis, fix, verify, review, and any other read-only role.
import './state-preload.mjs';
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { estimateFlow, loadMatrix } from '../lib/router.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const matrix = loadMatrix();
const HAIKU = 'claude-haiku-5-5';
const TIERS = ['W', 'S', 'X', 'F'];
const LEVELS = ['T0', 'T1', 'T2', 'T3', 'T4', 'T5'];

const base = { harness: 'claude', scoreMargin: 'off' };
const flowOf = (task, complexity, area = null) => estimateFlow(task, complexity, null, area ? { ...base, area } : { ...base });
const phaseOf = (flow, name) => {
  const found = flow.phases.find((entry) => entry.phase === name);
  assert.ok(found, `the ${flow.task_type} flow has no ${name} phase`);
  return found;
};
// A project of its own: this repository's run state (a review streak) must not move the seat.
const PROJECT = mkdtempSync(join(tmpdir(), 'floor-exemptions-'));
after(() => rmSync(PROJECT, { recursive: true, force: true }));
const dispatchOf = (args) => {
  const out = execFileSync(process.execPath, ['bin/dispatch.mjs', ...args, '--score-margin', 'off', '--dry-run', '--json', '--project', PROJECT], { cwd: ROOT, encoding: 'utf8' });
  return JSON.parse(out).dispatch;
};
// `S T2`-style pair → comparable rank (tier first, then thinking level). `W T0-T1` is the W T0 rank.
const rankOf = (pair) => {
  const [tier, level] = pair.split(' ');
  const lv = level.startsWith('T0') ? 'T0' : level;
  return TIERS.indexOf(tier) * 10 + LEVELS.indexOf(lv);
};

// --- 0. Registry shape: both exemptions under one key -----------------------------------------------------------------
test('routing matrix declares both exemptions under one cheap_seat_exemptions key', () => {
  const exemptions = matrix.cheap_seat_exemptions;
  assert.ok(Array.isArray(exemptions), `registries/routing-matrix.json has no cheap_seat_exemptions array (got ${typeof exemptions})`);
  for (const entry of exemptions) {
    assert.equal(typeof entry.task_type, 'string', 'every exemption names its task_type');
    assert.equal(typeof entry.phase, 'string', 'every exemption names its phase');
    assert.ok(typeof entry.reason === 'string' && entry.reason.trim() !== '', `exemption ${entry.task_type}/${entry.phase} has no English reason`);
  }
  const collector = exemptions.find((entry) => entry.task_type === 'INCIDENT' && entry.phase === 'evidence');
  assert.ok(collector, 'no INCIDENT/evidence exemption is declared');
  assert.equal(collector.role, 'production-telemetry-collector', 'the INCIDENT/evidence exemption names the collector role only');
  const mechanical = exemptions.find((entry) => entry.task_type === 'FEATURE' && entry.phase === 'mechanical');
  assert.ok(mechanical, 'no FEATURE/mechanical exemption is declared');
  assert.equal(mechanical.max_implementation_floor, 'S T2', 'the FEATURE/mechanical exemption is bounded by the S T2 implementation floor');
});

// --- 1. Pure data collection: INCIDENT evidence ----------------------------------------------------------------------
test('INCIDENT evidence under payments seats the collector on the phase pair W T0-T1 (haiku), not the S T3 non-writing floor', () => {
  const evidence = phaseOf(flowOf('INCIDENT', 'CRITICAL', 'payments'), 'evidence');
  assert.equal(evidence.pair, 'W T0-T1', `evidence pair is ${evidence.pair}, expected the phase's own W T0-T1`);
  assert.equal(evidence.model, HAIKU, `evidence seats ${evidence.model}, expected ${HAIKU}`);
  // The phase seats two roles, each twice (parallel): the collector on haiku, the read-only tracer on its S T3 floor.
  const groupOf = (role) => evidence.role_groups.find((group) => group.roles.includes(role)) ?? assert.fail(`no evidence role group for ${role}`);
  const collector = groupOf('production-telemetry-collector');
  assert.equal(collector.model, HAIKU, `collector seats ${collector.model}, expected ${HAIKU}`);
  assert.equal(collector.effort, 'low');
  assert.ok(collector.est_usd_per_task > 0.2 && collector.est_usd_per_task < 0.3, `collector costs ${collector.est_usd_per_task} per task, expected about $0.24`);
  const tracer = groupOf('route-data-flow-tracer');
  assert.equal(tracer.pair, 'S T3', `tracer pair is ${tracer.pair}, expected the S T3 non-writing floor`);
  assert.equal(tracer.model, 'claude-sonnet-5-6', `tracer seats ${tracer.model}, expected claude-sonnet-5-6`);
  assert.equal(tracer.effort, 'high');
  assert.ok(tracer.est_usd_per_task > 1.35 && tracer.est_usd_per_task < 1.5, `tracer costs ${tracer.est_usd_per_task} per task, expected about $1.42`);
  assert.ok(evidence.est_usd_phase > 3.2 && evidence.est_usd_phase < 3.45, `evidence phase costs ${evidence.est_usd_phase}, expected about $3.33 (2 x $0.24 + 2 x $1.42)`);
});

test('dispatch --dry-run of the INCIDENT collector under payments agrees with the flow: one haiku seat', () => {
  const seat = dispatchOf(['--task-type', 'INCIDENT', '--phase', 'evidence', '--role', 'production-telemetry-collector', '--area', 'payments', '--complexity', 'CRITICAL', '--harness', 'claude']);
  assert.equal(seat.model, HAIKU, `dispatch seats ${seat.model}, expected ${HAIKU}`);
  assert.equal(seat.model, phaseOf(flowOf('INCIDENT', 'CRITICAL', 'payments'), 'evidence').model, 'dispatch and the flow estimate disagree on the evidence seat');
});

test('guard: INCIDENT specialist_evidence under payments keeps X T3 (writes via backend-fixer)', () => {
  const specialist = phaseOf(flowOf('INCIDENT', 'CRITICAL', 'payments'), 'specialist_evidence');
  assert.equal(specialist.pair, 'X T3', `specialist_evidence pair is ${specialist.pair}, expected X T3`);
});

test('guard: INCIDENT synthesis, fix, verify and review under payments keep their X floors', () => {
  const flow = flowOf('INCIDENT', 'CRITICAL', 'payments');
  for (const name of ['synthesis', 'fix', 'verify', 'review']) {
    assert.equal(phaseOf(flow, name).tier, 'X', `${name} under payments is no longer on X`);
  }
});

test('guard: a read-only tracer at INCIDENT evidence under payments keeps the non-writing S T3 floor', () => {
  const tracer = dispatchOf(['--task-type', 'INCIDENT', '--phase', 'evidence', '--role', 'route-data-flow-tracer', '--area', 'payments', '--complexity', 'CRITICAL', '--harness', 'claude']);
  assert.equal(tracer.model, 'claude-sonnet-5-6', `tracer seats ${tracer.model}, expected the S T3 non-writing floor`);
});

test('guard: a read-only tracer at BUG_FIX reproduce under auth keeps the S T3 non-writing floor', () => {
  const reproduce = phaseOf(flowOf('BUG_FIX', 'MODERATE', 'auth'), 'reproduce');
  assert.equal(reproduce.pair, 'S T3', `reproduce under auth is ${reproduce.pair}, expected S T3`);
  assert.equal(reproduce.model, 'claude-sonnet-5-6');
});

// --- 2. Mechanical step under a low-risk area -------------------------------------------------------------------------
test('FEATURE COMPLEX mechanical under api-crud takes the W T0-T1 pair (haiku low), not the S T2 floor', () => {
  const mechanical = phaseOf(flowOf('FEATURE', 'COMPLEX', 'api-crud'), 'mechanical');
  assert.equal(mechanical.pair, 'W T0-T1', `mechanical pair is ${mechanical.pair}, expected W T0-T1`);
  assert.equal(mechanical.model, HAIKU, `mechanical seats ${mechanical.model}, expected ${HAIKU}`);
  assert.ok(mechanical.est_usd_phase > 0.6 && mechanical.est_usd_phase < 0.85, `mechanical x3 costs ${mechanical.est_usd_phase}, expected about $0.73`);
});

test('FEATURE COMPLEX mechanical under api-crud prices exactly as with no area', () => {
  const withArea = phaseOf(flowOf('FEATURE', 'COMPLEX', 'api-crud'), 'mechanical');
  const noArea = phaseOf(flowOf('FEATURE', 'COMPLEX'), 'mechanical');
  assert.equal(withArea.model, noArea.model, `api-crud seats ${withArea.model}, no area seats ${noArea.model}`);
  assert.equal(withArea.effort, noArea.effort);
});

test('dispatch --dry-run of the mechanical code-simplifier under api-crud is one haiku seat', () => {
  const seat = dispatchOf(['--task-type', 'FEATURE', '--phase', 'mechanical', '--role', 'code-simplifier', '--area', 'api-crud', '--complexity', 'COMPLEX', '--harness', 'claude']);
  assert.equal(seat.model, HAIKU, `dispatch seats ${seat.model}, expected ${HAIKU}`);
});

// Every area whose implementation floor is S T2 or lower is exempt: the registry decides the set, not this file.
const lowFloorAreas = Object.entries(matrix.risk_floors)
  .filter(([, floor]) => typeof floor.implementation === 'string' && rankOf(floor.implementation) <= rankOf('S T2'))
  .map(([area]) => area);

for (const area of lowFloorAreas) {
  test(`FEATURE COMPLEX mechanical under ${area} (implementation floor S T2 or lower) keeps the no-area pair`, () => {
    const withArea = phaseOf(flowOf('FEATURE', 'COMPLEX', area), 'mechanical');
    const noArea = phaseOf(flowOf('FEATURE', 'COMPLEX'), 'mechanical');
    assert.equal(withArea.model, noArea.model, `${area} mechanical seats ${withArea.model}, no area seats ${noArea.model}`);
  });
}

// --- Negative: high floors keep the mechanical phase on the floor ----------------------------------------------------
for (const area of ['payments', 'auth', 'security']) {
  test(`guard: FEATURE COMPLEX mechanical under ${area} keeps the X T3 implementation floor`, () => {
    const mechanical = phaseOf(flowOf('FEATURE', 'COMPLEX', area), 'mechanical');
    assert.equal(mechanical.tier, 'X', `mechanical under ${area} is on ${mechanical.pair}, expected the X T3 floor`);
    assert.notEqual(mechanical.model, HAIKU);
  });
}

test('guard: FEATURE COMPLEX mechanical under business-logic (S T3 floor) keeps S T3, not the W pair', () => {
  const mechanical = phaseOf(flowOf('FEATURE', 'COMPLEX', 'business-logic'), 'mechanical');
  assert.equal(mechanical.pair, 'S T3', `mechanical under business-logic is ${mechanical.pair}, expected S T3`);
});

// --- Negative: payments specialist evidence stays X -----------------------------------------------------------------
test('guard: payments specialist_evidence on the dispatch surface stays X (not the collector exemption)', () => {
  const seat = dispatchOf(['--task-type', 'INCIDENT', '--phase', 'specialist_evidence', '--role', 'backend-fixer', '--area', 'payments', '--complexity', 'CRITICAL', '--harness', 'claude']);
  assert.equal(seat.model, 'claude-opus-5-6', `specialist_evidence seats ${seat.model}, expected the X T3 floor`);
});
