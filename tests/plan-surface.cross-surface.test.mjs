// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// The plan surface (buildShardContracts, rerouteRemaining, buildShardRouting, flowLedger) reads each shard's review context
// from the dispatches before it, as estimateFlow and `route --ledger` do. Invariant: plan surface == route --ledger ==
// estimateFlow for every shard, and the line REVIEW_INDEPENDENCE_NONE appears exactly when the final seat's model equals
// the context's writer key at the writer's effort or lower (the writer's model at a strictly higher effort says `effort`, or `none` when not admitted).
import './state-preload.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';

import { run as routeRun } from '../bin/route.mjs';
import { buildShardContracts, buildShardRouting, rerouteRemaining } from '../lib/dispatch-contract.mjs';
import { ledgerArgument } from '../lib/decisions.mjs';
import { ALIAS_HARNESS, aliasTable } from '../lib/model-families.mjs';
import * as router from '../lib/router.mjs';
import { random } from './review-seat-fixtures.mjs';

const { estimateFlow, loadMatrix, loadTopModels, REVIEW_INDEPENDENCE_NONE, resolveInventoryModel } = router;
const matrix = loadMatrix();
const keyOf = (id) => (id ? resolveInventoryModel(id).model?.key ?? id : null);
const shardOf = (result, id) => result.shards.find((entry) => entry.shard_id === id).routing;
const shuffle = (rand, list) => list.map((item) => [rand(), item]).sort((a, b) => a[0] - b[0]).map(([, item]) => item);

/** The ledger entry a routed shard adds: its phase and the seat it runs. */
const entryOf = (shard, routing) => ({ kind: 'dispatch', phase: shard.phase, model: keyOf(routing.model_effective), effort: routing.effort_effective });

function routeFor(shard, ledger, { harness = 'claude', area = null } = {}) {
  return JSON.parse(routeRun(['--task', shard.task_type ?? 'BUG_FIX', '--phase', shard.phase, ...(shard.role ? ['--role', shard.role] : []),
    ...(harness ? ['--harness', harness] : []), ...(area ? ['--area', area] : []), '--ledger', ledgerArgument(ledger), '--json']));
}

/** The main seat's lines of a routing's trace (prefixed `seat: `), apart from the review floor seat's. */
const mainLines = (routing) => routing.selection_reason.split('; ').filter((line) => line.startsWith('seat: ')).join('; ');

/** The seat is the context's writer model at the writer's effort or lower (never a higher thinking level of it). */
function onWriterSeat(context, model, effort) {
  if (!(context?.reviewSeat && context.writerKey) || keyOf(model) !== context.writerKey) return false;
  const scale = [router.EFFORT_ORDER, ['disabled', 'enabled']].find((order) => order.includes(context.writerEffort) && order.includes(effort)) ?? [];
  return !(scale.indexOf(effort) > scale.indexOf(context.writerEffort));
}

function assertNoneLine(routing) {
  const context = routing.review_context;
  const onWriter = onWriterSeat(context, routing.model_effective, routing.effort_effective);
  const higher = Boolean(context?.reviewSeat && context.writerKey) && keyOf(routing.model_effective) === context.writerKey && !onWriter;
  const mainNone = mainLines(routing).includes(REVIEW_INDEPENDENCE_NONE);
  if (higher) assert.equal(mainNone, routing.review_independence === 'none', `${routing.shard_id}: ${routing.selection_reason}`);
  else assert.equal(mainNone, onWriter, `${routing.shard_id}: ${routing.selection_reason}`);
  // The review floor seat's lines say it of the floor seat alone.
  const floor = routing.review_floor_context;
  const floorOnWriter = Boolean(floor?.writerKey) && keyOf(routing.review_model_effective) === floor.writerKey && onWriterSeat({ ...floor, reviewSeat: true }, routing.review_model_effective, routing.review_effort_effective ?? null);
  const floorLines = routing.selection_reason.split('; ').filter((line) => line.startsWith('review floor seat: ')).join('; ');
  if (Boolean(floor?.writerKey) && keyOf(routing.review_model_effective) === floor.writerKey && !floorOnWriter) {
    assert.equal(floorLines.includes(REVIEW_INDEPENDENCE_NONE), routing.review_floor_independence === 'none', `${routing.shard_id} floor: ${routing.selection_reason}`);
  } else {
    assert.equal(floorLines.includes(REVIEW_INDEPENDENCE_NONE), floorOnWriter, `${routing.shard_id} floor: ${routing.selection_reason}`);
  }
}

test('counterexample: a BUG_FIX plan reviews the fix against the fix shard\'s model, in either shard order', () => {
  const fix = { id: 'fix', task_type: 'BUG_FIX', phase: 'fix', role: 'backend-fixer', area: 'auth' };
  const review = { id: 'review', task_type: 'BUG_FIX', phase: 'review', role: 'code-reviewer', area: 'auth', depends_on: ['fix'] };
  const results = [[fix, review], [review, fix]].map((shards) => buildShardContracts({ task_type: 'BUG_FIX', complexity: 'MODERATE', harness: 'claude', shards }, { harness: 'claude' }));
  for (const result of results) {
    const fixed = shardOf(result, 'fix');
    const reviewed = shardOf(result, 'review');
    assert.equal(reviewed.review_context.writerKey, keyOf(fixed.model_effective), 'the writer is the fix shard\'s seat');
    assert.notEqual(reviewed.review_independence, 'none', reviewed.selection_reason);
    const routed = routeFor(review, [entryOf(fix, fixed)], { area: 'auth' });
    assert.deepEqual(reviewed.review_context, routed.review_context, 'plan == route --ledger');
    assert.equal(reviewed.review_independence, routed.equal_score.independence);
    assertNoneLine(reviewed);
  }
  assert.deepEqual(shardOf(results[0], 'review'), shardOf(results[1], 'review'), 'the shard order does not change the review seat');
});

test(`plan surface == estimateFlow for every shard of every flow (every complexity, claude/codex/no harness, seeded orders, named writers)`, () => {
  const rand = random(0x91a5);
  const keyed = loadTopModels().models.find((entry) => entry.tier === 'S' && entry.provider === 'anthropic');
  const alias = Object.entries(aliasTable({}, ALIAS_HARNESS)).find(([, id]) => keyOf(id) === keyed.key)?.[0] ?? null;
  let compared = 0;
  for (const [task, flow] of Object.entries(matrix.task_flows)) {
    for (const complexity of ['SIMPLE', 'MODERATE', 'COMPLEX', 'CRITICAL']) {
      for (const harness of ['claude', 'codex', null]) {
        // The writer by key, by a provider-prefixed id, by an api id unlike its key, or by alias (the claude table only).
        for (const writerModel of [null, keyed.key, `${keyed.provider}/${keyed.key}`, 'gpt-6.1-terra', harness === 'claude' ? alias : null].filter((name, index) => index === 0 || name)) {
          const estimate = estimateFlow(task, complexity, null, { harness, writerModel, writerEffort: writerModel ? 'medium' : null });
          // A phase the estimate seats per role (no role named, writers and read-only roles together) names its dearest
          // group's seat: its shard takes that group's role.
          const headRole = (phase) => phase.role_groups?.find((group) => group.writes !== null && group.pair === phase.pair && group.model === phase.model)?.roles[0] ?? null;
          const shards = estimate.phases.map((phase) => ({ id: phase.phase, task_type: task, phase: phase.phase, ...(headRole(phase) ? { agent: headRole(phase) } : {}) }));
          for (const order of [shards, shuffle(rand, shards)]) {
            const plan = buildShardContracts({ task_type: task, complexity, harness, shards: order }, { harness, writerModel, writerEffort: writerModel ? 'medium' : null });
            for (const phase of estimate.phases) {
              const routing = shardOf(plan, phase.phase);
              assert.deepEqual(routing.review_context, phase.review_context, `${task} ${phase.phase} writer ${writerModel}`);
              if (!phase.blocked && !routing.blocked) {
                assert.equal(routing.review_independence, phase.review_independence, `${task} ${phase.phase}: ${routing.selection_reason}`);
                assert.equal(routing.frontier, phase.review_frontier, `${task} ${phase.phase}`);
              }
              assertNoneLine(routing);
              compared += 1;
            }
          }
        }
      }
    }
  }
  assert.ok(compared > 500, `compared ${compared}`);
});

test('depends_on orders the shards; a cycle warns and still routes', () => {
  const shards = [
    { id: 'r', task_type: 'BUG_FIX', phase: 'review', role: 'code-reviewer', depends_on: ['f2'] },
    { id: 'f2', task_type: 'BUG_FIX', phase: 'fix', role: 'backend-fixer', depends_on: ['f1'] },
    { id: 'f1', task_type: 'BUG_FIX', phase: 'fix', role: 'backend-fixer' },
  ];
  const plan = buildShardContracts({ task_type: 'BUG_FIX', complexity: 'MODERATE', harness: 'claude', shards }, { harness: 'claude' });
  assert.equal(shardOf(plan, 'r').review_context.writerKey, keyOf(shardOf(plan, 'f2').model_effective));
  const cyclic = [{ ...shards[0], depends_on: ['f1'] }, shards[1], { ...shards[2], depends_on: ['r'] }];
  const looped = buildShardContracts({ task_type: 'BUG_FIX', complexity: 'MODERATE', harness: 'claude', shards: cyclic }, { harness: 'claude' });
  assert.ok(looped.ledger.warnings.some((line) => /cycle/.test(line)), looped.ledger.warnings.join('\n'));
  assert.equal(looped.shards.length, 3);
});

test('rerouteRemaining: a done writer shard is the writer of a pending review shard', () => {
  const first = buildShardContracts({ task_type: 'BUG_FIX', complexity: 'MODERATE', harness: 'claude', shards: [{ id: 'fix', task_type: 'BUG_FIX', phase: 'fix', role: 'backend-fixer' }] }, { harness: 'claude' });
  const done = { id: 'fix', task_type: 'BUG_FIX', phase: 'fix', role: 'backend-fixer', status: 'done', routing: shardOf(first, 'fix') };
  const pending = { id: 'review', task_type: 'BUG_FIX', phase: 'review', role: 'code-reviewer', depends_on: ['fix'], status: 'pending' };
  const rerouted = rerouteRemaining({ task_type: 'BUG_FIX', complexity: 'MODERATE', harness: 'claude', shards: [pending, done] }, null, { harness: 'claude' });
  assert.equal(shardOf(rerouted, 'review').review_context.writerKey, keyOf(done.routing.model_effective));
});

test('a plan-level writer is the last writing dispatch before the flow, as estimateFlow seeds it (not named over the ledger)', () => {
  const keys = loadTopModels().models.filter((entry) => entry.provider === 'anthropic' && ['S', 'X'].includes(entry.tier)).map((entry) => entry.key);
  const shard = { id: 'r', task_type: 'BUG_FIX', phase: 'review', role: 'code-reviewer' };
  const ledger = [{ kind: 'dispatch', phase: 'fix', model: keys[0], effort: 'medium' }];
  const plan = buildShardContracts({ task_type: 'BUG_FIX', complexity: 'MODERATE', harness: 'claude', shards: [shard] }, { harness: 'claude', ledger, writerModel: keys[1] });
  assert.equal(shardOf(plan, 'r').review_context.writerKey, keys[1], 'the seed follows the earlier ledger');
  const estimate = estimateFlow('BUG_FIX', 'MODERATE', null, { harness: 'claude', ledger, writerModel: keys[1], role: 'code-reviewer' });
  assert.equal(estimate.phases[0].review_context.writerKey, keys[1]);
});

test('a bad writer model or effort throws on every surface before any shard is routed', () => {
  assert.equal(typeof router.assertWriter, 'function', 'router exports assertWriter');
  const flow = { task_type: 'BUG_FIX', complexity: 'MODERATE', harness: 'claude', shards: [{ id: 'r', task_type: 'BUG_FIX', phase: 'review' }] };
  for (const bad of [{ writerModel: 'no-such-model-anywhere' }, { writerModel: loadTopModels().models[0].key, writerEffort: 'enormous' }]) {
    assert.throws(() => buildShardContracts(flow, { harness: 'claude', ...bad }), /Unknown writer/);
    assert.throws(() => rerouteRemaining(flow, null, { harness: 'claude', ...bad }), /Unknown writer/);
    assert.throws(() => buildShardRouting(flow.shards[0], { harness: 'claude', ...bad }), /Unknown writer/);
    assert.throws(() => estimateFlow('BUG_FIX', 'MODERATE', null, { harness: 'claude', ...bad }), /Unknown writer/);
  }
  assert.throws(() => buildShardRouting({ ...flow.shards[0], writer_model: 'no-such-model-anywhere' }, { harness: 'claude' }), /Unknown writer/);
});

test('flowLedger: an unknown task type gives no flow estimate and a warning; nothing else is swallowed', () => {
  const plan = buildShardContracts({ task_type: 'NOT_A_TYPE', complexity: 'MODERATE', shards: [] }, {});
  assert.equal(plan.ledger.flow_estimate, null);
  assert.ok(plan.ledger.warnings.some((line) => /NOT_A_TYPE/.test(line)), plan.ledger.warnings.join('\n'));
});

test('the frontier count: the plan counts a paid tier F pick as estimateFlow does', () => {
  const shards = matrix.task_flows.BUG_FIX.phases.map((phase) => ({ id: phase.phase, task_type: 'BUG_FIX', phase: phase.phase }));
  const full = buildShardContracts({ task_type: 'BUG_FIX', complexity: 'MODERATE', harness: 'claude', shards }, { harness: 'claude', frontier: { count: 100, total: 0 } });
  assert.ok(full.shards.every((entry) => entry.routing.frontier !== 'paid'), 'a spent cap takes no paid pick');
  assert.ok(full.ledger.frontier && full.ledger.frontier.count >= 100, JSON.stringify(full.ledger.frontier));
});
