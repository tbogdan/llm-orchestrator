// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// 1.12.23 batch 3, the minor gaps left after batch 2:
//   M1  the cost ceiling is a MODERATE-flow expectation: a COMPLEX or CRITICAL flow is flagged `too expensive` only above
//       `complex_ceiling_factor` times the ceiling of its ladder (data in registries/routing-matrix.json cost_discipline);
//       SIMPLE and MODERATE keep their bands, and `too cheap` is unchanged.
//   M2  the flow ledger of a plan prices its reference `flow_estimate` with the area and the risk of the plan's shards, so a
//       payments plan carries the payments floors.
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';

import { costBand, costSummary, estimateFlow, loadMatrix } from '../lib/router.mjs';
import { buildShardContracts } from '../lib/dispatch-contract.mjs';
import { validate } from './schema-validator.mjs';
import { CLI, ROOT } from './fixtures/dod-bench.mjs';
import { variantPackage, variantRegistry } from './cost-registry-fixture.mjs';

const readJson = (file) => JSON.parse(readFileSync(join(ROOT, file), 'utf8'));
const verdict = (mean, harness, complexity) => costSummary({ total: mean * 6, measured: 6, dispatches: 6, harness, complexity }).warnings;

// ------------------------------------------------------------------ M1. the ceiling of a COMPLEX flow

// The default band is [0.56, 1.00], too expensive above $1.42 and twice that ($2.84) for COMPLEX and CRITICAL. On the live Claude
// registry (Opus 5.6 and Sonnet 5.6 measured since 22 Dec) a COMPLEX FEATURE flow costs about $1.1 ($1.8 under the payments floors) and a
// CRITICAL one about the same, inside the MODERATE ceiling, so no live flow shows the scaled ceiling at work. These cases run on a
// scratch registry where every Opus 5.6 and Sonnet 5.6 $/task is scaled by 1.4 (tests/cost-registry-fixture.mjs): a COMPLEX FEATURE flow
// under the payments floors then costs about $2.5 and a CRITICAL one about $2.5, between the ceiling and twice it.
const doubled = (() => {
  const patch = {};
  for (const model of variantRegistry({}).models.filter((entry) => ['claude-opus-5-6', 'claude-sonnet-5-6'].includes(entry.key))) {
    for (const [effort, point] of Object.entries(model.measured)) patch[`${model.key}:${effort}`] = { usd_per_task: Math.round(point.usd_per_task * 1.4 * 10000) / 10000 };
  }
  return { patch };
})();
const doubledCli = `${variantPackage(doubled)}bin/llm-orchestrator.mjs`;
test('M1: reproduction through the CLI: a COMPLEX FEATURE flow on Claude costs about $2.5 and is not flagged too expensive', () => {
  const run = spawnSync(process.execPath, [doubledCli, 'route', '--flow', '--task', 'FEATURE', '--complexity', 'COMPLEX', '--area', 'payments', '--harness', 'claude', '--json'], { encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  const flow = JSON.parse(run.stdout);
  assert.ok(flow.mean_usd_per_task > 1.0 && flow.mean_usd_per_task < 2.84, `the mean is above the healthy band and below twice the ceiling: ${flow.mean_usd_per_task}`);
  assert.doesNotMatch(flow.warnings.join('\n'), /above \$/, `not flagged: ${flow.warnings.join(' | ')}`);
});

test('M1: a CRITICAL flow above twice the ceiling is still flagged, with the ceiling it was judged on', () => {
  // On the scaled registry a CRITICAL FEATURE flow on Claude under the payments floors costs about $2.5: above the MODERATE ceiling ($1.42), below twice it ($2.84).
  const run = spawnSync(process.execPath, [doubledCli, 'route', '--flow', '--task', 'FEATURE', '--complexity', 'CRITICAL', '--area', 'payments', '--harness', 'claude', '--json'], { encoding: 'utf8' });
  const flow = JSON.parse(run.stdout);
  assert.ok(flow.mean_usd_per_task > 1.42 && flow.mean_usd_per_task < 2.84, `setup: a CRITICAL FEATURE flow costs between the ceiling and twice it: ${flow.mean_usd_per_task}`);
  assert.doesNotMatch(flow.warnings.join('\n'), /above \$/, 'not flagged under the scaled ceiling');
  // The same mean priced against twice the ceiling's bound: a flow above $2.84 is flagged with the scaled ceiling named.
  assert.match(verdict(4.0, 'claude', 'CRITICAL').join('\n'), /above \$2\.84/);
});

test('M1: the multiplier is data: cost_discipline.complex_ceiling_factor, described by the schema, 2 today', () => {
  const matrix = readJson('registries/routing-matrix.json');
  assert.equal(matrix.cost_discipline.complex_ceiling_factor, 2);
  assert.deepEqual(validate(readJson('schemas/routing-matrix.schema.json'), matrix), []);
  const bad = structuredClone(matrix);
  bad.cost_discipline.complex_ceiling_factor = 0.5;
  assert.notDeepEqual(validate(readJson('schemas/routing-matrix.schema.json'), bad), [], 'a factor below 1 would tighten the ceiling: refused by the schema');
  const text = JSON.stringify(readJson('schemas/routing-matrix.schema.json'));
  assert.match(text, /complex_ceiling_factor/);
});

test('M1: costBand scales only the ceiling, only for COMPLEX and CRITICAL, on every ladder', () => {
  const discipline = loadMatrix().cost_discipline;
  const factor = discipline.complex_ceiling_factor;
  for (const harness of ['claude', 'codex', 'opencode']) {
    const base = costBand({ harness });
    for (const complexity of [undefined, null, 'SIMPLE', 'MODERATE']) {
      assert.equal(costBand({ harness, complexity }).too_expensive_above_usd_per_task, base.too_expensive_above_usd_per_task, `${harness}/${complexity}: today's ceiling`);
    }
    for (const complexity of ['COMPLEX', 'CRITICAL']) {
      const band = costBand({ harness, complexity });
      assert.ok(Math.abs(band.too_expensive_above_usd_per_task - factor * base.too_expensive_above_usd_per_task) < 1e-9, `${harness}/${complexity}: ${band.too_expensive_above_usd_per_task}`);
      assert.deepEqual(band.healthy_band_usd_per_task, base.healthy_band_usd_per_task, 'the healthy band is the same');
      assert.equal(band.too_cheap_below_usd_per_task, base.too_cheap_below_usd_per_task, 'too cheap is unchanged');
    }
  }
});

test('M1: costSummary: a COMPLEX mean between the ceiling and twice it is not flagged; above twice it is; MODERATE and SIMPLE keep $1.42', () => {
  assert.deepEqual(verdict(2.5, 'claude', 'COMPLEX'), []);
  assert.deepEqual(verdict(2.5, 'claude', 'CRITICAL'), []);
  assert.match(verdict(4.0, 'claude', 'COMPLEX').join(' '), /above \$2\.84/);
  assert.match(verdict(4.0, 'claude', 'CRITICAL').join(' '), /above \$2\.84/);
  for (const complexity of ['MODERATE', 'SIMPLE', undefined]) {
    assert.match(verdict(2.5, 'claude', complexity).join(' '), /above \$1\.42/, `${complexity}: the ceiling is unchanged`);
  }
});

test('M1: the Codex ladder scales its own ceiling: $0.45 is too expensive for MODERATE and fine for COMPLEX; $0.70 is flagged above $0.60', () => {
  assert.match(verdict(0.45, 'codex', 'MODERATE').join(' '), /above \$0\.30/);
  assert.deepEqual(verdict(0.45, 'codex', 'COMPLEX'), []);
  assert.match(verdict(0.7, 'codex', 'COMPLEX').join(' '), /above \$0\.60/);
});

test('M1: too cheap is the same for every complexity', () => {
  for (const complexity of ['SIMPLE', 'MODERATE', 'COMPLEX', 'CRITICAL']) {
    assert.match(verdict(0.3, 'claude', complexity).join(' '), /below \$0\.35/, complexity);
    assert.doesNotMatch(verdict(0.5, 'claude', complexity).join(' '), /below/, complexity);
  }
});

test('M1: estimateFlow judges its own complexity: COMPLEX is not flagged at $2.5, the same flow priced MODERATE is', () => {
  // The COMPLEX FEATURE flow itself costs $2.5 on the scaled registry (payments floors), above the MODERATE ceiling, so the verdict is shown at a mean
  // between the ceiling and twice it: the flow's own warnings stay empty, and the same total read as MODERATE is flagged.
  const complex = estimateFlow('FEATURE', 'COMPLEX', null, { harness: 'claude', area: 'payments', topModels: variantRegistry(doubled) });
  assert.ok(complex.mean_usd_per_task > 1.42 && complex.mean_usd_per_task < 2.84, `the scaled COMPLEX flow sits between the ceiling and twice it: ${complex.mean_usd_per_task}`);
  assert.deepEqual(costSummary({ total: 2.5 * complex.dispatches, measured: complex.dispatches, dispatches: complex.dispatches, harness: 'claude', complexity: 'COMPLEX' }).warnings, []);
  assert.doesNotMatch(complex.warnings.join('\n'), /above \$/);
  // The verdict is the band's, not a property of the figure: the same mean read as a MODERATE flow is flagged.
  assert.match(costSummary({ total: 2.5 * complex.dispatches, measured: complex.dispatches, dispatches: complex.dispatches, harness: 'claude', complexity: 'MODERATE' }).warnings.join(' '), /above \$1\.42/);
});

test('M1: the rule and its reason are documented in policies/routing.md Cost discipline and in the registry note', () => {
  const policy = readFileSync(join(ROOT, 'policies', 'routing.md'), 'utf8');
  assert.match(policy, /complex_ceiling_factor/);
  assert.match(policy, /MODERATE-flow expectation|MODERATE flow/);
  const note = readJson('registries/routing-matrix.json').cost_discipline.note;
  assert.match(note, /COMPLEX/);
  assert.match(note, /complex_ceiling_factor/);
});

// ------------------------------------------------------------------ M2. the plan's flow estimate carries the shards' floors

const shard = (extra = {}) => ({ shard_id: `s-${Math.random().toString(36).slice(2, 7)}`, phase: 'implementation', agent: 'backend-fixer', status: 'pending', ...extra });
const plan = (shards, extra = {}) => ({ task_type: 'FEATURE', complexity: 'MODERATE', plan_shards: shards, ...extra });

test('M2: a payments plan carries the payments floors in its flow_estimate, dearer than the same plan with no area', () => {
  const plain = buildShardContracts(plan([shard(), shard({ phase: 'review', agent: 'code-reviewer' })]), { harness: 'claude' }).ledger.flow_estimate;
  const money = buildShardContracts(plan([shard({ area: 'payments' }), shard({ phase: 'review', agent: 'code-reviewer', area: 'payments' })]), { harness: 'claude' }).ledger.flow_estimate;
  assert.equal(plain.area, null);
  assert.equal(money.area, 'payments');
  const direct = estimateFlow('FEATURE', 'MODERATE', null, { harness: 'claude', area: 'payments' });
  assert.equal(money.est_total_usd, direct.est_total_usd, 'the same estimate `route --flow --area payments` prints');
  assert.ok(money.est_total_usd > plain.est_total_usd, `${money.est_total_usd} vs ${plain.est_total_usd}`);
  const impl = money.phases.find((phase) => phase.phase === 'implementation');
  assert.match(impl.pair, /^X T3/, `the implementation floor of payments: ${impl.pair}`);
});

test('M2: the shards carry the risk too, and the strictest floor of the plan is the one priced', () => {
  const mixed = buildShardContracts(plan([shard({ area: 'text' }), shard({ area: 'payments' }), shard({ area: 'ui-cosmetic' })]), { harness: 'claude' }).ledger.flow_estimate;
  assert.equal(mixed.area, 'payments');
  const risky = buildShardContracts(plan([shard({ risk: 'critical' }), shard({ risk: 'low' })]), { harness: 'claude' }).ledger.flow_estimate;
  assert.equal(risky.risk, 'critical');
  assert.equal(risky.est_total_usd, estimateFlow('FEATURE', 'MODERATE', null, { harness: 'claude', risk: 'critical' }).est_total_usd);
});

test('M2: a flow-level area names the plan when no shard does; a shard area spelled as the hook spells it still resolves', () => {
  const flowLevel = buildShardContracts(plan([shard()], { area: 'payments' }), { harness: 'claude' }).ledger.flow_estimate;
  assert.equal(flowLevel.area, 'payments');
  const none = buildShardContracts(plan([shard({ area: 'none' })]), { harness: 'claude' }).ledger.flow_estimate;
  assert.equal(none.area, null, 'area none is no area');
});
