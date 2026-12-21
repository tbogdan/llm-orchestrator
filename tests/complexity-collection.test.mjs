// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// Complexity raises the seats that decide or write. Evidence collection (read-only phases) and mechanical phases keep
// their own pair at COMPLEX and CRITICAL; every risk floor and review floor still applies on top.
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';

import { classify, estimateFlow, loadMatrix } from '../lib/router.mjs';

const flow = (type, complexity, options = {}) => estimateFlow(type, complexity, null, { harness: 'claude', ...options });
const phaseOf = (result, name) => result.phases.find((phase) => phase.phase === name);

test('INCIDENT CRITICAL: evidence collection is not raised; with no area it keeps its own pair', () => {
  const result = flow('INCIDENT', 'CRITICAL');
  assert.equal(phaseOf(result, 'evidence').pair, 'W T0-T1');
  assert.equal(phaseOf(result, 'specialist_evidence').pair, 'S T2');
  // The deciding and writing seats are still raised.
  assert.equal(phaseOf(result, 'synthesis').pair, 'X T3');
  assert.equal(phaseOf(result, 'fix').pair, 'X T3');
});

test('INCIDENT CRITICAL in payments: a collecting phase of read-only roles takes the non-writing floor S T3, not X T3; writers keep the X floor', () => {
  const result = flow('INCIDENT', 'CRITICAL', { area: 'payments' });
  // The evidence phase seats two read-only roles. The tracer takes the non-writing floor; the production telemetry collector
  // is a cheap-seat exemption (registries/routing-matrix.json cheap_seat_exemptions) and keeps the phase's own W T0-T1.
  const groups = phaseOf(result, 'evidence').role_groups;
  assert.equal(groups.find((group) => group.roles[0] === 'route-data-flow-tracer').pair, 'S T3');
  assert.equal(groups.find((group) => group.roles[0] === 'production-telemetry-collector').pair, 'W T0-T1');
  // specialist_evidence seats backend-fixer, a role that writes: read-only is a property of the seated roles, not of the
  // phase name, so it takes the implementation floor (CRITICAL itself still raises no collecting phase).
  assert.equal(phaseOf(result, 'specialist_evidence').pair, 'X T3');
  for (const name of ['synthesis', 'fix', 'verify']) assert.equal(phaseOf(result, name).pair, 'X T3', name);
  assert.equal(phaseOf(result, 'review').pair, 'X T4', 'the review floor is untouched');
});

test('a read-only evidence role is seated at the non-writing floor in its collection phase, with a reason that says why', () => {
  const tracer = classify({ task_type: 'INCIDENT', phase: 'evidence', role: 'route-data-flow-tracer', complexity: 'CRITICAL', area: 'payments' });
  assert.equal(tracer.pair, 'S T3');
  assert.ok(tracer.reason.some((line) => /does not raise evidence/.test(line)), tracer.reason.join('\n'));
});

test('the production telemetry collector is the cheap-seat exemption: under payments it keeps W T0-T1, with a reason that names it', () => {
  const collector = classify({ task_type: 'INCIDENT', phase: 'evidence', role: 'production-telemetry-collector', complexity: 'CRITICAL', area: 'payments' });
  assert.equal(collector.pair, 'W T0-T1');
  assert.ok(collector.reason.some((line) => /cheap-seat exemption for INCIDENT\/evidence/.test(line)), collector.reason.join('\n'));
});

test('FEATURE COMPLEX: the mechanical phase keeps W; plan, tdd, implementation and reviews are raised as before', () => {
  const result = flow('FEATURE', 'COMPLEX');
  assert.equal(phaseOf(result, 'mechanical').pair, 'W T0-T1');
  for (const name of ['plan', 'tdd', 'implementation', 'review', 're_review']) assert.equal(phaseOf(result, name).pair, 'S T3', name);
  assert.ok(phaseOf(result, 'mechanical').est_usd_phase < phaseOf(result, 'review').est_usd_phase, 'and it is priced as the cheap seat it is');
});

test('a mechanical phase still takes the area implementation floor of whoever writes (no floor is loosened)', () => {
  const seat = classify({ task_type: 'FEATURE', phase: 'mechanical', role: 'code-simplifier', complexity: 'COMPLEX', area: 'payments' });
  assert.equal(seat.pair, 'X T3');
});

test('MODERATE flows and the flows without a collecting or mechanical phase are unchanged', () => {
  assert.equal(phaseOf(flow('FEATURE', 'MODERATE'), 'mechanical').pair, 'W T0-T1');
  assert.equal(phaseOf(flow('REVIEW', 'COMPLEX'), 'review').pair, 'S T3');
  assert.equal(phaseOf(flow('BUG_FIX', 'COMPLEX'), 'fix').pair, 'S T3');
});

test('the lists live in the matrix, and name only phases of some flow', () => {
  const matrix = loadMatrix();
  const known = new Set(Object.values(matrix.task_flows).flatMap((entry) => entry.phases.map((phase) => phase.phase)));
  for (const name of [...matrix.read_only_phases, ...matrix.mechanical_phases]) assert.ok(known.has(name), `${name} is no flow phase`);
  for (const name of matrix.read_only_phases) assert.ok(!matrix.writing_phases.includes(name), `${name} cannot be both read-only and writing`);
});
