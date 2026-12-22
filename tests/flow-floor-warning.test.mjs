// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// The cost ceiling and the tier-share targets judge the discretionary dispatches only: a seat a risk floor raised is policy,
// not an escalation a cheaper tier would have solved. A flow every dispatch of which was forced prints a note instead.
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';

import { classify, costSummary } from '../lib/router.mjs';
import { buildShardContracts, buildShardRouting } from '../lib/dispatch-contract.mjs';
import { CLI } from './fixtures/dod-bench.mjs';
import { variantPackage, variantRegistry } from './cost-registry-fixture.mjs';

const flowArgs = (extra) => ['route', '--flow', '--task', 'BUG_FIX', '--complexity', 'MODERATE', '--complexity-reason', 'x', '--harness', 'claude', '--score-margin', 'off', ...extra];
const run = (cli, args) => {
  const out = spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8' });
  assert.equal(out.status, 0, out.stderr);
  return out.stdout;
};

test('classify sets floor_forced when a risk floor raised the seat, and not otherwise', () => {
  const plain = classify({ task_type: 'BUG_FIX', phase: 'fix', complexity: 'MODERATE', harness: 'claude' });
  const floored = classify({ task_type: 'BUG_FIX', phase: 'fix', complexity: 'MODERATE', area: 'auth', harness: 'claude' });
  assert.equal(plain.floor_forced, false);
  assert.equal(floored.floor_forced, true);
});

test('an auth BUG_FIX flow prints the neutral note and no above-ceiling or share warning', () => {
  const text = run(CLI, flowArgs(['--area', 'auth']));
  assert.doesNotMatch(text, /escalating work a cheaper tier/);
  assert.doesNotMatch(text, /target band/);
  assert.match(text, /note: risk floor sets the seats; band and share checks skipped/);
  assert.match(text, /Risk floors forced 6 of 6 dispatches/);
});

test('--flow --json says which dispatches were floor-forced', () => {
  const flow = JSON.parse(run(CLI, flowArgs(['--area', 'auth', '--json'])));
  assert.equal(flow.floor_forced_dispatches, flow.dispatches);
  assert.ok(flow.floor_forced_phases.length > 0);
  assert.deepEqual(flow.floor_forced_phases.map((entry) => entry.phase), flow.phases.map((phase) => phase.phase));
  for (const phase of flow.phases) assert.equal(phase.floor_forced_dispatches, phase.dispatches);
  assert.equal(flow.warnings.length, 0, flow.warnings.join(' | '));
  assert.ok(flow.notes.length === 1);
  const free = JSON.parse(run(CLI, flowArgs(['--json'])));
  assert.equal(free.floor_forced_dispatches, 0);
  assert.deepEqual(free.notes, []);
});

test('a no-area COMPLEX flow whose mean really exceeds the ceiling still warns', () => {
  const patch = {};
  for (const model of variantRegistry({}).models) {
    for (const [effort, point] of Object.entries(model.measured).filter(([, entry]) => typeof entry.usd_per_task === 'number')) patch[`${model.key}:${effort}`] = { usd_per_task: Math.round(point.usd_per_task * 3 * 10000) / 10000 };
  }
  const cli = `${variantPackage({ patch })}bin/llm-orchestrator.mjs`;
  const flow = JSON.parse(run(cli, ['route', '--flow', '--task', 'FEATURE', '--complexity', 'COMPLEX', '--complexity-reason', 'x', '--harness', 'claude', '--score-margin', 'off', '--json']));
  assert.ok(flow.mean_usd_per_task > 2.84, `setup: the mean is above twice the ceiling: ${flow.mean_usd_per_task}`);
  assert.equal(flow.floor_forced_dispatches, 0);
  assert.match(flow.warnings.join('\n'), /escalating work a cheaper tier would have solved/);
});

test('costSummary judges the ceiling on the discretionary mean only', () => {
  const cost = (usd) => ({ usd });
  // Four floor-forced dispatches at $3 and two discretionary at $0.5: the whole mean is above the ceiling, the discretionary one is not.
  const costs = [3, 3, 3, 3, 0.5, 0.5].map(cost);
  const cheap = costSummary({ costs, dispatches: 6, harness: 'claude', complexity: 'MODERATE', forced: 4, discretionaryCosts: [0.5, 0.5].map(cost) });
  assert.doesNotMatch(cheap.warnings.join('\n'), /escalating/);
  const dear = costSummary({ costs, dispatches: 6, harness: 'claude', complexity: 'MODERATE', forced: 4, discretionaryCosts: [2, 2].map(cost) });
  assert.match(dear.warnings.join('\n'), /escalating work a cheaper tier.*4 floor-forced excluded|4 floor-forced excluded.*escalating/);
  const unforced = costSummary({ costs, dispatches: 6, harness: 'claude', complexity: 'MODERATE' });
  assert.match(unforced.warnings.join('\n'), /escalating/);
});

// ---------------------------------------------------------------------------
// The plan ledger (buildShardContracts -> flowLedger) judges the ceiling and the shares as estimateFlow does
// ---------------------------------------------------------------------------

const planShards = [
  { shard_id: 'fix-1', phase: 'fix', role: 'backend-fixer' },
  { shard_id: 'rev-1', phase: 'review', role: 'code-reviewer' },
];
const planOf = (area, extra = {}) => buildShardContracts({ task_type: 'BUG_FIX', complexity: 'MODERATE', area, plan_shards: planShards }, { harness: 'claude', scoreMargin: 'off', ...extra }).ledger;

test('a shard routing carries floor_forced from classify', () => {
  const forced = buildShardRouting({ shard_id: 'f', phase: 'fix', role: 'backend-fixer', area: 'auth' }, { task_type: 'BUG_FIX', complexity: 'MODERATE', harness: 'claude', scoreMargin: 'off' });
  const free = buildShardRouting({ shard_id: 'f', phase: 'fix', role: 'backend-fixer' }, { task_type: 'BUG_FIX', complexity: 'MODERATE', harness: 'claude', scoreMargin: 'off' });
  assert.equal(forced.floor_forced, true);
  assert.equal(free.floor_forced, false);
});

test('a plan of shards in an auth area carries the neutral note and no share warning', () => {
  const ledger = planOf('auth');
  assert.equal(ledger.floor_forced_dispatches, ledger.dispatches);
  assert.ok(ledger.notes.includes('risk floor sets the seats; band and share checks skipped'), ledger.notes.join(' | '));
  assert.doesNotMatch(ledger.warnings.join('\n'), /target band|escalating work a cheaper tier/);
});

test('a no-area plan still warns when its shares are outside the targets', () => {
  const ledger = planOf(null);
  assert.equal(ledger.floor_forced_dispatches, 0);
  assert.deepEqual(ledger.notes, []);
  assert.match(ledger.warnings.join('\n'), /target band/);
});

test('a no-area plan whose mean really exceeds the ceiling still warns', () => {
  const patch = {};
  for (const model of variantRegistry({}).models) {
    for (const [effort, point] of Object.entries(model.measured).filter(([, entry]) => typeof entry.usd_per_task === 'number')) patch[`${model.key}:${effort}`] = { usd_per_task: Math.round(point.usd_per_task * 5 * 10000) / 10000 };
  }
  const ledger = planOf(null, { topModels: variantRegistry({ patch }) });
  assert.match(ledger.warnings.join('\n'), /escalating work a cheaper tier would have solved/);
});

test('a flow or plan total is always flagged estimated, with a reason, even when every per-dispatch figure is measured', () => {
  const flow = JSON.parse(run(CLI, flowArgs(['--area', 'auth', '--json'])));
  assert.equal(flow.est_total_usd_estimated, true);
  assert.equal(flow.total_estimated, true);
  assert.ok(flow.total_estimated_reason);
  assert.match(run(CLI, flowArgs(['--area', 'auth'])), /projected total ~\$\d+\.\d{2} estimated/);
  const ledger = planOf('auth');
  assert.equal(ledger.est_total_usd_estimated, true);
  assert.equal(ledger.total_estimated, true);
});
