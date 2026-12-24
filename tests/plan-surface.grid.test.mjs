// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// Invariant: for every task type x phase x role x complexity x harness x writer, a one-shard plan's routing gives the same
// pair, model, effort, est cost, blocked flag, fan_out_min, review context and independence line as estimateFlow's seat for
// that phase, when the plan is given the flow's complexity (never on the shard) and the dispatches the flow made before
// that phase. A null harness prices across the registry on both surfaces.
import './state-preload.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';

import { buildShardContracts, buildShardRouting, fanOutWarning, rerouteRemaining } from '../lib/dispatch-contract.mjs';
import { loadLearning } from '../lib/budget.mjs';
import { FRONTIER_SWAP_REGISTRY } from './dispatch-fixture.mjs';
import { estimateFlow, loadMatrix, loadTopModels, resolveInventoryModel } from '../lib/router.mjs';

// The live registry has no swap onto tier F since Opus 5.6 undercuts every Fable 5.2 point, so the paid frontier pick these
// invariants walk (the cap window, the paid dispatches) would never occur. This file runs on the registry of
// FRONTIER_SWAP_REGISTRY (tests/dispatch-fixture.mjs), applied to the in-process registry the router, the plan and route.mjs
// all read: Fable 5.2 `xhigh` is 62 @ $2.00 and replaces Opus 5.6 `xhigh` (62 @ $3.48) on the X T4 seats.
for (const [point, change] of Object.entries(FRONTIER_SWAP_REGISTRY.patch)) {
  const [key, effort] = point.split(':');
  Object.assign(loadTopModels().models.find((entry) => entry.key === key).measured[effort], change);
}
const matrix = loadMatrix();
const COMPLEXITIES = ['SIMPLE', 'MODERATE', 'COMPLEX', 'CRITICAL'];
const HARNESSES = ['claude', 'codex', 'opencode', 'kilo', null];
const writerKey = loadTopModels().models.find((entry) => entry.tier === 'S' && entry.provider === 'anthropic').key;
const keyOf = (id) => (id ? resolveInventoryModel(id).model?.key ?? id : null);

/**
 * The estimate's dispatches of one phase in spend order, one `{ role, model, effort, frontier }` per dispatch: its role
 * groups expanded in order (each group repeated `dispatches` times), else the phase's one seat `dispatches` times. `role`
 * is the role a mixed phase seated on that dispatch, null where the phase took the flow's role.
 */
function expandPhase(phase) {
  const groups = phase.role_groups ?? [{ roles: null, writes: null, dispatches: phase.dispatches, model: phase.model, effort: phase.effort, frontier: phase.review_frontier }];
  return groups.flatMap((group) => Array.from({ length: group.dispatches }, () => ({ role: group.writes === null ? null : group.roles[0], model: group.model, effort: group.effort, frontier: group.frontier ?? null })));
}

/** The plan shards of an estimate: one per dispatch it assumes, in spend order, on the role it seated (else `role`). */
function estimateShards(task_type, estimate, role = null) {
  return estimate.phases.flatMap((phase) => expandPhase(phase).map((dispatch, at) => {
    const agent = dispatch.role ?? role;
    return { id: `${phase.phase}-${at}`, task_type, phase: phase.phase, ...(agent ? { agent } : {}) };
  }));
}

/** The plan's shards of one phase, in shard order, as `{ model, effort, frontier }` (the model as a registry key). */
function planPhase(plan, phase) {
  return plan.shards.filter((entry) => entry.shard_id.slice(0, entry.shard_id.lastIndexOf('-')) === phase)
    .sort((a, b) => Number(a.shard_id.slice(a.shard_id.lastIndexOf('-') + 1)) - Number(b.shard_id.slice(b.shard_id.lastIndexOf('-') + 1)))
    .map((entry) => ({ model: keyOf(entry.routing.model_effective), effort: entry.routing.effort_effective ?? null, frontier: entry.routing.frontier ?? null }));
}

/** Every phase of the estimate, expanded in spend order, equals the plan of its shards; and the window after both. */
function assertSequences(where, estimate, plan) {
  for (const phase of estimate.phases) {
    if (phase.blocked) continue;
    const want = expandPhase(phase).map(({ model, effort, frontier }) => ({ model, effort, frontier }));
    assert.deepEqual(planPhase(plan, phase.phase), want, `${where} ${phase.phase}: plan shards == estimate dispatches, in spend order`);
  }
  assert.deepEqual(plan.ledger.frontier, estimate.frontier, `${where}: the window after the flow`);
}

/** The ledger estimateFlow had before `index`: its writer seed, then every earlier phase's entries. */
function ledgerBefore(estimate, index, writerModel, writerEffort) {
  const seed = writerModel ? [{ kind: 'dispatch', phase: matrix.writing_phases[0], model: writerModel, effort: writerEffort }] : [];
  return [...seed, ...estimate.phases.slice(0, index).flatMap((phase) => phase.ledger_entries)];
}

function compare(label, phase, routing, complexity) {
  assert.equal(routing.pair, phase.pair, `${label}: pair`);
  assert.equal(keyOf(routing.model_effective), phase.model, `${label}: model`);
  assert.equal(routing.effort_effective, phase.effort, `${label}: effort`);
  assert.equal(routing.est_usd_per_task, phase.est_usd_per_task, `${label}: est`);
  assert.equal(Boolean(routing.blocked), Boolean(phase.blocked), `${label}: blocked ${routing.blocked} / ${phase.blocked}`);
  assert.equal(routing.review_independence, phase.review_independence, `${label}: independence ${routing.selection_reason}`);
  assert.equal(routing.frontier, phase.review_frontier, `${label}: frontier`);
  assert.deepEqual(routing.review_context, phase.review_context, `${label}: review context`);
  assert.equal(routing.fan_out_min, matrix.fan_out_minimum[complexity], `${label}: fan_out_min`);
}

test('grid: a one-shard plan seats each phase as estimateFlow does (every type, phase, role, complexity, harness, writer)', () => {
  let compared = 0;
  for (const [task, flow] of Object.entries(matrix.task_flows)) {
    const roles = [null, ...new Set(flow.phases.flatMap((phase) => phase.roles ?? []))];
    for (const role of roles) {
      for (const complexity of COMPLEXITIES) {
        for (const harness of HARNESSES) {
          for (const writerModel of [null, writerKey]) {
            const writerEffort = writerModel ? 'medium' : null;
            const estimate = estimateFlow(task, complexity, null, { harness, role, writerModel, writerEffort });
            estimate.phases.forEach((phase, index) => {
              if (!role && phase.role_groups) return;
              const label = `${task} ${phase.phase} role ${role} ${complexity} harness ${harness} writer ${writerModel}`;
              const routing = buildShardRouting({ id: 's', task_type: task, phase: phase.phase, agent: role }, {
                harness, complexity, ledger: ledgerBefore(estimate, index, writerModel, writerEffort),
              });
              compare(label, phase, routing, complexity);
              compared += 1;
            });
          }
        }
      }
    }
  }
  assert.ok(compared > 2000, `compared ${compared}`);
});

test('grid: lowercase complexity is read the same on both surfaces', () => {
  for (const complexity of COMPLEXITIES) {
    const lower = complexity.toLowerCase();
    const estimate = estimateFlow('FEATURE', lower, null, { harness: 'claude' });
    assert.deepEqual(estimate.phases.map((phase) => phase.pair), estimateFlow('FEATURE', complexity, null, { harness: 'claude' }).phases.map((phase) => phase.pair));
    estimate.phases.forEach((phase, index) => {
      if (phase.role_groups) return;
      const routing = buildShardRouting({ id: 's', task_type: 'FEATURE', phase: phase.phase }, { harness: 'claude', complexity: lower, ledger: ledgerBefore(estimate, index, null, null) });
      compare(`FEATURE ${phase.phase} ${lower}`, phase, routing, complexity);
    });
    const plan = buildShardContracts({ task_type: 'FEATURE', complexity: lower, shards: [] }, { harness: 'claude' });
    assert.equal(plan.complexity, complexity, 'the plan returns the canonical complexity');
  }
});

test('grid: profile, cheap read-only, step-up, review streak and thresholds, flow risk and area reach both surfaces alike', () => {
  const thresholds = loadLearning().review_streak ?? null;
  const terms = [
    { profile: 'economy' }, { profile: 'quality' }, { cheapReadOnly: true }, { stepUp: true },
    { reviewStreak: 3, reviewThresholds: thresholds }, { risk: 'high' }, { area: 'auth' }, { area: 'payments', risk: 'critical' },
  ];
  let compared = 0;
  for (const extra of terms) {
    for (const [task, role] of [['BUG_FIX', null], ['FEATURE', 'backend-fixer'], ['FEATURE', 'code-reviewer'], ['INCIDENT', 'explore']]) {
      for (const complexity of ['SIMPLE', 'COMPLEX']) {
        // The cap is spent on both surfaces: a single seat has no window of the flow's own dispatches to read the cap from.
        const estimate = estimateFlow(task, complexity, null, { harness: 'claude', role, ...extra, frontierRoom: false });
        estimate.phases.forEach((phase, index) => {
          if (!role && phase.role_groups) return;
          const routing = buildShardRouting({ id: 's', task_type: task, phase: phase.phase, agent: role }, {
            harness: 'claude', complexity, ledger: ledgerBefore(estimate, index, null, null), ...extra, frontierRoom: false,
          });
          compare(`${task} ${phase.phase} role ${role} ${complexity} ${JSON.stringify(extra)}`, phase, routing, complexity);
          compared += 1;
        });
      }
    }
  }
  assert.ok(compared > 100, `compared ${compared}`);
});

const TIER_ORDER = ['W', 'S', 'X', 'F'];
const LEVELS = ['T0-T1', 'T1', 'T2', 'T3', 'T4', 'T5'];
const rankOf = (pair) => { const [tier, level] = pair.split(' '); return TIER_ORDER.indexOf(tier) * 10 + LEVELS.indexOf(level); };

test('grid: the SIMPLE notch fires only on writing phases and never below the area\'s implementation floor', () => {
  let notched = 0;
  for (const task of Object.keys(matrix.task_flows)) {
    for (const area of [null, ...Object.keys(matrix.risk_floors)]) {
      for (const harness of ['claude', 'codex']) {
        const simple = estimateFlow(task, 'SIMPLE', null, { harness, area }).phases;
        const moderate = estimateFlow(task, 'MODERATE', null, { harness, area }).phases;
        simple.forEach((phase, index) => {
          if (rankOf(phase.pair) >= rankOf(moderate[index].pair)) return;
          notched += 1;
          const label = `${task} ${phase.phase} area ${area} ${harness}: ${moderate[index].pair} -> ${phase.pair}`;
          assert.ok(matrix.writing_phases.includes(phase.phase), `${label}: only a writing phase`);
          const floor = area ? matrix.risk_floors[area].implementation : null;
          if (floor) assert.ok(rankOf(phase.pair) >= rankOf(floor), `${label}: never below the ${floor} floor`);
        });
      }
    }
  }
  assert.ok(notched > 0, 'the notch fires somewhere');
});

test('route --tier refuses a lowered pair with no matrix row and names the pairs of that tier', async () => {
  const { run } = await import('../bin/route.mjs');
  // A pair whose level the lower tier has no row for: X T4 lowered to S is S T4, which the matrix does not resolve.
  assert.throws(() => run(['--task', 'FEATURE', '--phase', 'review', '--area', 'auth', '--harness', 'claude', '--tier', 'S', '--json']), /has no matrix row; pairs on tier S: S T1, S T2, S T3/);
});

test('assertWriter names the alias table only for a harness that has one', async () => {
  const { assertWriter } = await import('../lib/router.mjs');
  assert.throws(() => assertWriter({ writerModel: 'no-such-model', harness: 'claude' }), /alias of the claude alias table/);
  for (const harness of ['codex', null]) {
    assert.throws(() => assertWriter({ writerModel: 'no-such-model', harness }), (error) => /Unknown writer model/.test(error.message) && !/alias/.test(error.message));
  }
});

// One input value, one seat, on every surface: estimateFlow, buildShardRouting, a one-shard buildShardContracts and
// `route --ledger --json`. The sweep varies inputs each surface used to default or normalise its own way: a review streak
// with no thresholds passed, a truthy step-up that is not `true`, a harness spelled another way, the area and the risk,
// and the writer named by key, api id or alias. The none line is present exactly when the final model is the writer's at the writer's effort or lower.
test('sweep: the same input value gives the same seat on every surface (defaults and spellings read once)', async () => {
  const { random } = await import('./review-seat-fixtures.mjs');
  const { run: routeRun } = await import('../bin/route.mjs');
  const { ledgerArgument } = await import('../lib/decisions.mjs');
  const { ALIAS_HARNESS, aliasTable } = await import('../lib/model-families.mjs');
  const { REVIEW_INDEPENDENCE_NONE } = await import('../lib/router.mjs');
  const writer = loadTopModels().models.find((entry) => entry.key === writerKey);
  const alias = Object.entries(aliasTable({}, ALIAS_HARNESS)).find(([, id]) => keyOf(id) === writerKey)?.[0] ?? null;
  const rand = random(0x5eed7);
  const pick = (list) => list[Math.floor(rand() * list.length)];
  const flows = Object.entries(matrix.task_flows);
  let compared = 0;
  for (let index = 0; index < 160; index += 1) {
    const [task, flow] = pick(flows);
    const phaseIndex = Math.floor(rand() * flow.phases.length);
    const entry = flow.phases[phaseIndex];
    const role = pick([null, ...(entry.roles ?? []), 'code-reviewer']);
    const complexity = pick(COMPLEXITIES);
    const harness = pick(['claude-code', 'Claude', 'CODEX', 'claude', 'codex']);
    const onClaude = /claude/i.test(harness);
    const reviewStreak = pick([0, 2, 5]);
    const stepUp = pick([true, 1, 'yes', false]);
    const area = pick([null, 'auth', 'payments', 'ui-cosmetic', 'business-logic']);
    const risk = pick([null, 'low', 'high']);
    // The writer by registry key, by a provider-prefixed id, by an api id that differs from its key, or by alias (claude).
    const writerName = pick([null, writerKey, `${writer.provider}/${writerKey}`, 'gpt-6.1-terra', onClaude ? alias : null].filter((name, at) => at === 0 || name));
    const terms = { reviewStreak, stepUp, area, risk };
    // The cap is spent on every surface (a single seat reads no window of the flow's dispatches), so the swaps are barred alike.
    const estimate = estimateFlow(task, complexity, null, { harness, role, writerModel: writerName, writerEffort: writerName ? 'medium' : null, ...terms, frontierRoom: false });
    const phase = estimate.phases[phaseIndex];
    if (!role && phase.role_groups) continue;
    const label = `#${index} ${task} ${phase.phase} role ${role} ${complexity} harness ${harness} ${JSON.stringify(terms)} writer ${writerName}`;
    const ledger = ledgerBefore(estimate, phaseIndex, writerName, writerName ? 'medium' : null);
    const shard = { id: 's', task_type: task, phase: phase.phase, agent: role };
    const routing = buildShardRouting(shard, { harness, complexity, ledger, ...terms, frontierRoom: false });
    compare(`${label} buildShardRouting`, phase, routing, complexity);
    const contracts = buildShardContracts({ task_type: task, complexity, shards: [shard] }, { harness, ledger, ...terms, frontierRoom: false });
    compare(`${label} buildShardContracts`, phase, contracts.shards[0].routing, complexity);
    // The none line: present exactly when the final model is the writer's (the main seat's lines only).
    const main = routing.selection_reason.split('; ').filter((line) => line.startsWith('seat: ')).join('; ');
    const onWriterModel = Boolean(phase.review_context?.writerKey) && phase.model === phase.review_context.writerKey;
    // The writer's model at a strictly higher effort is a review on a higher thinking level (status `effort`, no none line),
    // or `none` when that seat is not admitted: the line and the status agree.
    const { EFFORT_ORDER } = await import('../lib/router.mjs');
    const higher = onWriterModel && EFFORT_ORDER.indexOf(phase.effort) > EFFORT_ORDER.indexOf(phase.review_context.writerEffort) && EFFORT_ORDER.indexOf(phase.review_context.writerEffort) !== -1;
    const onWriter = higher ? phase.review_independence === 'none' : onWriterModel;
    assert.equal(main.includes(REVIEW_INDEPENDENCE_NONE), onWriter, `${label}: none line`);
    const routed = JSON.parse(routeRun(['--task', task, '--phase', phase.phase, ...(role ? ['--role', role] : []), '--complexity', complexity,
      '--harness', harness, ...(area ? ['--area', area] : []), ...(risk ? ['--risk', risk] : []), '--review-streak', String(reviewStreak),
      ...(stepUp ? ['--step-up'] : []), '--ledger', ledgerArgument(ledger), '--frontier-spent', '--json']));
    const final = routed.equal_score.swap ?? routed.equal_score.mapped;
    assert.equal(routed.pair, phase.pair, `${label} route: pair`);
    assert.deepEqual(routed.review_context, phase.review_context, `${label} route: review context`);
    if (!phase.blocked) {
      assert.equal(final?.model ?? null, phase.model, `${label} route: model`);
      assert.equal(final?.effort ?? null, phase.effort, `${label} route: effort`);
      assert.equal(final?.est_usd_per_task ?? null, phase.est_usd_per_task, `${label} route: est`);
      assert.equal(routed.equal_score.independence, phase.review_independence, `${label} route: independence`);
      assert.equal(routed.equal_score.reason.includes(REVIEW_INDEPENDENCE_NONE), onWriter, `${label} route: none line`);
    }
    compared += 1;
  }
  assert.ok(compared > 100, `compared ${compared}`);
});

test('the frontier count: a one-shard-per-phase plan seats each phase as estimateFlow, and counts one line per shard', () => {
  const writer = 'claude-opus-5-6';
  for (const [task, complexity] of [['INVESTIGATION', 'MODERATE'], ['FEATURE', 'COMPLEX'], ['BUG_FIX', 'CRITICAL']]) {
    const frontier = { count: 2, total: 26 };
    const estimate = estimateFlow(task, complexity, null, { harness: 'claude', writerModel: writer, frontier });
    // One shard per phase, on the role the estimate seated on the phase's first dispatch (a mixed phase seats one per role).
    const shards = estimate.phases.map((phase) => ({ id: phase.phase, task_type: task, phase: phase.phase, ...(expandPhase(phase)[0].role ? { agent: expandPhase(phase)[0].role } : {}) }));
    const plan = buildShardContracts({ task_type: task, complexity, shards }, { harness: 'claude', writerModel: writer, frontier });
    for (const phase of estimate.phases) {
      const routing = plan.shards.find((entry) => entry.shard_id === phase.phase).routing;
      const first = expandPhase(phase)[0];
      assert.equal(routing.frontier, first.frontier, `${task} ${phase.phase}: frontier`);
      assert.equal(keyOf(routing.model_effective), first.model, `${task} ${phase.phase}: model`);
    }
    // One shard per phase: the plan records one line per shard; the estimate assumes the fan-out minimum on a parallel
    // phase, so the two agree only where every parallel phase has exactly that many shards (here: a minimum of one).
    assert.equal(plan.ledger.frontier.total - frontier.total, shards.length, `${task}: one window line per shard`);
    const notExact = estimate.phases.some((phase) => phase.parallelizable && phase.dispatches !== 1);
    if (!notExact) assert.deepEqual(plan.ledger.frontier, estimate.frontier, `${task}: the count after the plan`);
  }
});

test('the SIMPLE notch reads the seats the runtime exposes: an inventory with nothing measured at the lowered pair keeps the pair', () => {
  const shard = { id: 's', task_type: 'FEATURE', phase: 'implementation', agent: 'backend-fixer' };
  // With no inventory the ladder's S T1 seat measures above the W T0-T1 seat, so SIMPLE work lowers S T2 to S T1.
  const registry = estimateFlow('FEATURE', 'SIMPLE', null, { harness: 'claude', role: 'backend-fixer' }).phases.find((phase) => phase.phase === 'implementation');
  assert.equal(registry.pair, 'S T1');
  // An inventory that exposes no registry model has no measured seat at S T1: the notch does not fire, on every surface.
  const inventory = { revision: 1, models: [{ id: 'unrated-runtime-model', provider: 'gateway', availability: 'exposed', source: 'test' }] };
  const estimate = estimateFlow('FEATURE', 'SIMPLE', null, { harness: 'claude', role: 'backend-fixer', inventory }).phases.find((phase) => phase.phase === 'implementation');
  assert.equal(estimate.pair, 'S T2');
  assert.equal(buildShardRouting(shard, { harness: 'claude', complexity: 'SIMPLE', inventory }).pair, 'S T2');
  assert.equal(buildShardContracts({ task_type: 'FEATURE', complexity: 'SIMPLE', shards: [shard] }, { harness: 'claude', inventory }).shards[0].routing.pair, 'S T2');
});

test('fanOutMinimum reads the matrix table through the one complexity spelling', async () => {
  const { fanOutMinimum } = await import('../lib/dispatch-contract.mjs');
  for (const complexity of COMPLEXITIES) {
    assert.equal(fanOutMinimum(complexity), matrix.fan_out_minimum[complexity]);
    assert.equal(fanOutMinimum(complexity.toLowerCase()), matrix.fan_out_minimum[complexity]);
  }
  assert.throws(() => fanOutMinimum('HUGE'), /Unknown complexity/);
});

test('the writer is one pair: the shard\'s model and effort, else the plan\'s, never one\'s model with the other\'s effort', () => {
  const shardWriter = loadTopModels().models.find((entry) => entry.tier === 'X' && entry.provider === 'anthropic').key;
  const shard = { id: 'r', task_type: 'BUG_FIX', phase: 'review', agent: 'code-reviewer', writer_model: shardWriter };
  const routed = buildShardRouting(shard, { harness: 'claude', writerModel: writerKey, writerEffort: 'xhigh' });
  assert.equal(routed.review_context.writerKey, shardWriter, 'the shard names the writer');
  assert.equal(routed.review_context.writerEffort, null, 'the plan\'s effort is not paired with the shard\'s model');
  const paired = buildShardRouting({ ...shard, writer_effort: 'low' }, { harness: 'claude', writerModel: writerKey, writerEffort: 'xhigh' });
  assert.equal(paired.review_context.writerEffort, 'low');
  const planOnly = buildShardRouting({ ...shard, writer_model: undefined }, { harness: 'claude', writerModel: writerKey, writerEffort: 'xhigh' });
  assert.equal(planOnly.review_context.writerKey, writerKey);
  assert.equal(planOnly.review_context.writerEffort, 'xhigh');
});

// The window: a plan counts exactly what `budget spend` records, one line per shard, no minimum and no pad.
// estimateFlow keeps the fan-out minimum as its planning assumption; the two agree only where every parallel phase of the
// plan has exactly the fan-out minimum of shards (above or below it the plan, not the estimate, matches the budget and
// route --ledger --frontier), and a plan below it says so in a warning.

/** The shards of a flow: `perParallel` shards on each parallel phase, one on every other phase. */
function flowShards(task_type, perParallel) {
  const shards = [];
  for (const phase of matrix.task_flows[task_type].phases) {
    const count = phase.parallelizable ? perParallel : 1;
    for (let at = 0; at < count; at += 1) shards.push({ id: `${phase.phase}-${at}`, task_type, phase: phase.phase });
  }
  return shards;
}

test('a fan-out plan (one shard per dispatch) records the window total estimateFlow and the budget record', () => {
  for (const complexity of ['MODERATE', 'COMPLEX']) {
    const shards = flowShards('FEATURE', matrix.fan_out_minimum[complexity]);
    const frontier = { count: 0, total: 0 };
    const plan = buildShardContracts({ task_type: 'FEATURE', complexity, harness: 'claude', shards }, { harness: 'claude', frontier });
    const estimate = estimateFlow('FEATURE', complexity, null, { harness: 'claude', frontier });
    assert.equal(plan.ledger.frontier.total, shards.length, `${complexity}: one budget line per shard`);
    assert.deepEqual(plan.ledger.frontier, estimate.frontier, `${complexity}: plan == estimateFlow`);
  }
});

test('every plan shape counts one window line per shard; the estimate agrees only at exactly the fan-out minimum', () => {
  for (const task_type of Object.keys(matrix.task_flows)) {
    const flowPhases = matrix.task_flows[task_type].phases;
    const parallel = flowPhases.filter((phase) => phase.parallelizable);
    for (const complexity of Object.keys(matrix.fan_out_minimum)) {
      const fanOut = matrix.fan_out_minimum[complexity];
      for (const harness of ['claude', 'codex']) {
        for (let perParallel = 1; perParallel <= fanOut + 1; perParallel += 1) {
          const shards = flowShards(task_type, perParallel);
          const frontier = { count: 1, total: 20 };
          const plan = buildShardContracts({ task_type, complexity, harness, shards }, { harness, frontier });
          const where = `${task_type}/${complexity}/${harness}/${perParallel}`;
          assert.equal(plan.ledger.frontier.total - frontier.total, shards.length, `${where}: one window line per shard`);
          assert.equal(plan.ledger.dispatches, shards.length, `${where}: one dispatch per shard`);
          assert.equal(plan.ledger.count_basis.ledger, 'one dispatch per shard routed, as the budget records it');
          for (const phase of parallel) {
            const text = fanOutWarning(phase.phase, perParallel, fanOut);
            assert.equal(plan.ledger.warnings.filter((line) => line === text).length, perParallel < fanOut ? 1 : 0, `${where} ${phase.phase}: warning`);
          }
          if (perParallel < fanOut && parallel.length > 0) continue;
          const estimate = estimateFlow(task_type, complexity, null, { harness, frontier });
          if (perParallel === fanOut || parallel.length === 0) {
            // At exactly the fan-out minimum the plan of the estimate's own dispatches (a mixed phase's roles in turn) is
            // the estimate, dispatch by dispatch, and so is the window.
            const exact = buildShardContracts({ task_type, complexity, harness, shards: estimateShards(task_type, estimate) }, { harness, frontier });
            assertSequences(where, estimate, exact);
            assert.equal(exact.ledger.dispatches, estimate.dispatches, `${where}: dispatches`);
          }
        }
      }
    }
  }
  assert.equal(fanOutWarning('mechanical_steps', 1, 2), 'phase mechanical_steps has 1 shard, below the fan-out minimum 2: the estimate assumes 2; the plan and the budget record 1');
});

/**
 * The seat `route --ledger --frontier` gives the plan's last shard at the real window: the window start plus one line per
 * shard routed before it (what `budget spend` records), with the ledger those shards wrote.
 */
async function routeLast({ task_type, complexity = 'MODERATE', area, writer = 'claude-opus-5-6' }, planBefore, shards, frontierIn) {
  const { run: routeRun } = await import('../bin/route.mjs');
  const { ledgerArgument } = await import('../lib/decisions.mjs');
  const before = buildShardContracts({ task_type, complexity, harness: 'claude', area, shards: shards.slice(0, -1) },
    { harness: 'claude', area, writerModel: writer, frontier: { ...frontierIn } });
  const ledger = [{ kind: 'dispatch', phase: matrix.writing_phases[0], model: writer, effort: null },
    ...planBefore.shards.slice(0, -1).map((entry, at) => ({ kind: 'dispatch', phase: shards[at].phase, model: keyOf(entry.routing.model_effective), effort: entry.routing.effort_effective }))];
  const window = `${before.ledger.frontier.count}/${before.ledger.frontier.total}`;
  const output = routeRun(['--task', task_type, '--phase', shards.at(-1).phase, '--complexity', complexity, '--harness', 'claude', '--area', area, '--ledger', ledgerArgument(ledger), '--frontier', window, '--json']);
  return { routed: JSON.parse(output), window };
}

/** The plan's last shard seats as `route --ledger --frontier` does at the real window. */
async function assertSeatAsRoute(where, input, plan, shards, start) {
  const { REVIEW_INDEPENDENCE_NONE } = await import('../lib/router.mjs');
  const seat = plan.shards.at(-1).routing;
  const { routed, window } = await routeLast(input, plan, shards, start);
  const final = routed.equal_score.swap ?? routed.equal_score.mapped;
  assert.equal(keyOf(seat.model_effective), final.model, `${where}: model == route --frontier ${window}`);
  assert.equal(seat.effort_effective, final.effort, `${where}: effort`);
  assert.equal(seat.frontier, routed.equal_score.frontier ?? null, `${where}: frontier`);
  assert.equal(seat.review_independence, routed.equal_score.independence ?? null, `${where}: independence`);
  assert.equal(seat.selection_reason.includes(REVIEW_INDEPENDENCE_NONE), routed.equal_score.reason.includes(REVIEW_INDEPENDENCE_NONE), `${where}: none line`);
  return final;
}

test('REFACTOR: the plan counts its shards as the budget does, and its review seat equals route --frontier at that window', async () => {
  const one = ['analysis', 'mechanical_steps', 'verification', 'review'].map((phase) => ({ id: phase, task_type: 'REFACTOR', phase }));
  const two = [one[0], { ...one[1], id: 'mech-a' }, { ...one[1], id: 'mech-b' }, one[2], one[3]];
  const three = [one[0], { ...one[1], id: 'mech-a' }, { ...one[1], id: 'mech-b' }, { ...one[1], id: 'mech-c' }, one[2], one[3]];
  const input = { task_type: 'REFACTOR', area: 'auth' };
  // [shards, window start, window after, the mechanical shards against the minimum of 2: below, exact or above]
  for (const [shards, start, after, against] of [
    [one, { count: 2, total: 24 }, 28, 'below'], [one, { count: 2, total: 25 }, 29, 'below'],
    [two, { count: 2, total: 24 }, 29, 'exact'], [three, { count: 2, total: 24 }, 30, 'above'],
  ]) {
    const options = { harness: 'claude', area: 'auth', writerModel: 'claude-opus-5-6', frontier: { ...start } };
    const plan = buildShardContracts({ task_type: 'REFACTOR', complexity: 'MODERATE', harness: 'claude', area: 'auth', shards }, options);
    const where = `${shards.length} shards from ${start.count}/${start.total}`;
    assert.equal(plan.ledger.frontier.total, start.total + shards.length, `${where}: window start + one line per shard`);
    assert.equal(plan.ledger.frontier.total, after);
    const estimate = estimateFlow('REFACTOR', 'MODERATE', null, options);
    const warned = plan.ledger.warnings.some((line) => line.startsWith('phase mechanical_steps has'));
    if (against === 'exact') assert.deepEqual(plan.ledger.frontier, estimate.frontier, `${where}: plan == estimateFlow at exactly the minimum`);
    else assert.notEqual(plan.ledger.frontier.total, estimate.frontier.total, `${where}: the plan, not the estimate, matches the budget`);
    if (against === 'below') assert.ok(plan.ledger.warnings.includes(fanOutWarning('mechanical_steps', 1, 2)), `${where}: below-minimum warning`);
    else assert.equal(warned, false, `${where}: no below-minimum warning`);
    const final = await assertSeatAsRoute(where, input, plan, shards, start);
    // At 2/29 before the review (three mechanical shards) the cap has room again for a paid pick: route decides it, and the
    // plan follows route, not the estimate. Below or at the minimum (2/27, 2/28) the seat stays on the writer's model.
    if (against !== 'above') assert.equal(final.model, 'claude-opus-5-6', `${where}: the seat route gives at the window the budget holds`);
  }
});

test('INVESTIGATION above the minimum: the plan window is the budget\'s, and adversarial_review seats as route --frontier at the real window', async () => {
  const fan = matrix.fan_out_minimum.MODERATE;
  const shards = matrix.task_flows.INVESTIGATION.phases.flatMap((phase) => Array.from({ length: phase.parallelizable ? fan + 1 : 1 },
    (_, at) => ({ id: `${phase.phase}-${at}`, task_type: 'INVESTIGATION', phase: phase.phase })));
  assert.equal(shards.at(-1).phase, 'adversarial_review');
  assert.equal(shards.filter((shard) => shard.phase === 'evidence_collection').length, 3);
  const start = { count: 2, total: 25 };
  const options = { harness: 'claude', area: 'auth', writerModel: 'claude-opus-5-6' };
  const plan = buildShardContracts({ task_type: 'INVESTIGATION', complexity: 'MODERATE', shards }, { ...options, frontier: { ...start } });
  const estimate = estimateFlow('INVESTIGATION', 'MODERATE', null, { ...options, frontier: { ...start } });
  assert.deepEqual(plan.ledger.frontier, { count: 3, total: 30 });
  assert.deepEqual(estimate.frontier, { count: 2, total: 29 });
  await assertSeatAsRoute('INVESTIGATION 3 evidence shards', { task_type: 'INVESTIGATION', area: 'auth' }, plan, shards, start);
});

test('rerouteRemaining adds only its pending shards to the live window, and seats them as the full plan does', () => {
  for (const complexity of ['COMPLEX', 'CRITICAL']) {
    // Three shards on the parallel phase: the fan-out minimum at COMPLEX (3), below it at CRITICAL (4).
    const perParallel = 3;
    const shards = flowShards('FEATURE', perParallel);
    const options = { harness: 'claude', writerModel: 'claude-opus-5-6' };
    const full = buildShardContracts({ task_type: 'FEATURE', complexity, harness: 'claude', shards }, { ...options, frontier: { count: 0, total: 10 } });
    const parallel = matrix.task_flows.FEATURE.phases.find((phase) => phase.parallelizable).phase;
    const firstParallel = shards.findIndex((shard) => shard.phase === parallel);
    // Every shard before the parallel phase ran, then one of its shards (a partly-ran phase: 1 done, 2 pending), or the
    // whole phase.
    for (const ranCount of [firstParallel + 1, firstParallel + perParallel]) {
      const flow = { task_type: 'FEATURE', complexity, harness: 'claude', shards: shards.map((shard, at) => (at < ranCount ? { ...shard, status: 'done', routing: full.shards[at].routing } : { ...shard, status: 'pending' })) };
      const live = { count: 0, total: 10 + ranCount };
      const rerouted = rerouteRemaining(flow, null, { ...options, frontier: { ...live } });
      const pending = shards.length - ranCount;
      assert.equal(rerouted.ledger.frontier.total, live.total + pending, `${complexity} ran ${ranCount}: live window + pending, no pad`);
      for (let at = ranCount; at < shards.length; at += 1) {
        const mine = rerouted.shards[at].routing;
        const planned = full.shards[at].routing;
        assert.deepEqual(mine.review_context, planned.review_context, `${complexity} ran ${ranCount} ${shards[at].id}: review context`);
        assert.equal(mine.model_effective, planned.model_effective, `${complexity} ran ${ranCount} ${shards[at].id}: seat`);
        assert.equal(mine.frontier, planned.frontier, `${complexity} ran ${ranCount} ${shards[at].id}: frontier`);
      }
    }
  }
});

test('blocked: every surface names a blocked seat with the one reason (blockedReason), compared as strings', async () => {
  const { BLOCKED_NO_LADDER, BLOCKED_NO_MODEL, BLOCKED_NO_REVIEW_MODEL, blockedReason } = await import('../lib/router.mjs');
  const { run: routeRun } = await import('../bin/route.mjs');
  assert.equal(blockedReason({ noLadder: true, hasPick: false, reviewFloorOpen: false }), BLOCKED_NO_LADDER);
  assert.equal(blockedReason({ hasPick: false, reviewFloorOpen: false }), BLOCKED_NO_MODEL);
  assert.equal(blockedReason({ reviewFloorOpen: false }), BLOCKED_NO_REVIEW_MODEL);
  assert.equal(blockedReason({}), null);
  const sonnet = loadTopModels().models.find((entry) => entry.key === 'claude-sonnet-5-5');
  const nothing = { revision: 1, models: [{ id: 'unrated-runtime-model', provider: 'gateway', availability: 'exposed', source: 'test' }] };
  const configured = { revision: 1, models: [{ id: sonnet.api_ids?.claude ?? sonnet.key, availability: 'configured', source: 'test' }] };
  const onlySonnet = { revision: 1, models: [{ id: sonnet.api_ids?.claude ?? sonnet.key, availability: 'exposed', source: 'test' }] };
  const { writeFileSync, mkdtempSync } = await import('node:fs');
  const { join } = await import('node:path');
  const { tmpdir } = await import('node:os');
  const dir = mkdtempSync(join(tmpdir(), 'blocked-'));
  const fileOf = (name, inventory) => { const path = join(dir, `${name}.json`); writeFileSync(path, JSON.stringify(inventory)); return path; };
  const cases = [
    { label: 'kilo, no inventory', harness: 'kilo', provider: null, inventory: null, task: 'CONFIG', area: null, expect: BLOCKED_NO_LADDER },
    { label: 'opencode, no inventory', harness: 'opencode', provider: null, inventory: null, task: 'CONFIG', area: null, expect: BLOCKED_NO_LADDER },
    { label: 'provider only (google), no inventory', harness: null, provider: 'google', inventory: null, task: 'CONFIG', area: null, expect: BLOCKED_NO_LADDER },
    { label: 'kilo, an inventory exposing nothing rated', harness: 'kilo', provider: null, inventory: nothing, task: 'CONFIG', area: null, expect: BLOCKED_NO_MODEL },
    { label: 'kilo, an inventory with configured entries only', harness: 'kilo', provider: null, inventory: configured, task: 'CONFIG', area: null, expect: BLOCKED_NO_MODEL },
    { label: 'claude, the review floor seats nothing', harness: 'claude', provider: null, inventory: onlySonnet, task: 'OPS', phase: 'pre_check', area: 'auth', expect: BLOCKED_NO_REVIEW_MODEL },
    { label: 'claude, seated', harness: 'claude', provider: null, inventory: null, task: 'CONFIG', area: null, expect: null },
  ];
  for (const entry of cases) {
    const phase = entry.phase ?? matrix.task_flows[entry.task].phases[0].phase;
    const estimate = estimateFlow(entry.task, 'MODERATE', entry.provider, { harness: entry.harness, inventory: entry.inventory, area: entry.area });
    const estimated = estimate.phases.find((row) => row.phase === phase);
    const shard = { id: 's', task_type: entry.task, phase };
    const routing = buildShardRouting(shard, { harness: entry.harness, provider: entry.provider, inventory: entry.inventory, area: entry.area });
    const plan = buildShardContracts({ task_type: entry.task, complexity: 'MODERATE', area: entry.area, shards: [shard] }, { harness: entry.harness, provider: entry.provider, inventory: entry.inventory });
    const args = ['--task', entry.task, '--phase', phase, '--json',
      ...(entry.harness ? ['--harness', entry.harness] : []), ...(entry.provider ? ['--provider', entry.provider] : []),
      ...(entry.inventory ? ['--inventory', fileOf(entry.label.replace(/\W+/g, '-'), entry.inventory)] : []), ...(entry.area ? ['--area', entry.area] : [])];
    const routed = JSON.parse(routeRun(args));
    assert.equal(estimated.blocked ?? null, entry.expect, `${entry.label}: estimateFlow`);
    assert.equal(routing.blocked ?? null, entry.expect, `${entry.label}: buildShardRouting`);
    assert.equal(routed.blocked ?? null, entry.expect, `${entry.label}: route --json`);
    // A blocked seat describes no seat: the equal-score figures (bar, mapped with its cost) are null on the JSON too (t531).
    if (entry.expect) {
      assert.equal(routed.equal_score.bar ?? null, null, `${entry.label}: equal_score.bar`);
      assert.equal(routed.equal_score.mapped ?? null, null, `${entry.label}: equal_score.mapped`);
      assert.equal(routed.equal_score_review?.mapped ?? null, null, `${entry.label}: equal_score_review.mapped`);
    }
    assert.deepEqual(plan.ledger.blocked_shards, entry.expect ? ['s'] : [], `${entry.label}: buildShardContracts`);
  }
});

test('dispatch on a harness with no ladder and no inventory says BLOCKED first, loudly, and still prints the brief', async () => {
  const { execFileSync } = await import('node:child_process');
  const { mkdtempSync } = await import('node:fs');
  const { join } = await import('node:path');
  const { tmpdir } = await import('node:os');
  const project = mkdtempSync(join(tmpdir(), 'dispatch-blocked-'));
  const output = execFileSync(process.execPath, [new URL('../bin/dispatch.mjs', import.meta.url).pathname,
    '--task-type', 'CONFIG', '--phase', matrix.task_flows.CONFIG.phases[0].phase, '--harness', 'kilo', '--dry-run', '--project', project],
  { encoding: 'utf8', env: { ...process.env, LLM_ORCHESTRATOR_NO_ENFORCE: '1' } });
  const nextLines = output.split('\n').filter((line) => line.startsWith('next: '));
  assert.equal(nextLines[0], 'next: BLOCKED: put session models in <snapshot>, run `models discover --harness kilo --input <snapshot> --output <new>`; add --inventory <new>', output);
});

test('a shard writer_effort with no writer_model applies to the ledger writer, as route --writer-effort does', async () => {
  const { run: routeRun } = await import('../bin/route.mjs');
  const { ledgerArgument } = await import('../lib/decisions.mjs');
  const ledger = [{ kind: 'dispatch', phase: 'fix', model: 'claude-sonnet-5-5', effort: 'max' }];
  const shard = buildShardRouting({ id: 'r', task_type: 'INCIDENT', phase: 'review', writer_effort: 'low' }, { harness: 'claude', ledger, complexity: 'SIMPLE' });
  const routed = JSON.parse(routeRun(['--task', 'INCIDENT', '--phase', 'review', '--harness', 'claude', '--complexity', 'SIMPLE', '--ledger', ledgerArgument(ledger), '--writer-effort', 'low', '--json']));
  const final = routed.equal_score.swap ?? routed.equal_score.mapped;
  assert.deepEqual(shard.review_context, routed.review_context);
  assert.equal(keyOf(shard.model_effective), final.model);
  assert.equal(shard.effort_effective, final.effort);
  // A grid of writers, efforts and phases: the shard field and the effort applied to the ledger seat the same.
  let compared = 0;
  for (const task of ['INCIDENT', 'BUG_FIX', 'FEATURE']) {
    for (const phase of matrix.task_flows[task].phases) {
      for (const writer of loadTopModels().models.filter((entry) => entry.provider === 'anthropic').map((entry) => entry.key)) {
        for (const effort of ['low', 'max']) {
          const entries = [{ kind: 'dispatch', phase: matrix.writing_phases[0], model: writer, effort: effort === 'low' ? 'max' : 'low' }];
          const field = buildShardRouting({ id: 'r', task_type: task, phase: phase.phase, writer_effort: effort }, { harness: 'claude', ledger: entries, complexity: 'SIMPLE' });
          const applied = buildShardRouting({ id: 'r', task_type: task, phase: phase.phase }, { harness: 'claude', ledger: [{ ...entries[0], effort }], complexity: 'SIMPLE' });
          assert.equal(field.model_effective, applied.model_effective, `${task} ${phase.phase} ${writer} ${effort}`);
          assert.equal(field.effort_effective, applied.effort_effective, `${task} ${phase.phase} ${writer} ${effort}`);
          compared += 1;
        }
      }
    }
  }
  assert.ok(compared > 50);
});

test('a phase whose review floor seats no model is blocked alike on estimateFlow and buildShardRouting, with one reason', () => {
  const sonnet = loadTopModels().models.find((entry) => entry.key === 'claude-sonnet-5-5');
  const inventory = { models: [{ id: sonnet.api_ids?.claude ?? sonnet.key, availability: 'exposed' }] };
  const estimate = estimateFlow('OPS', 'MODERATE', null, { harness: 'claude', inventory, area: 'auth' });
  for (const phase of estimate.phases) {
    // A phase with role_groups is checked group by group: each group's own role seats its routing (the pair, the blocked reason).
    for (const group of phase.role_groups ?? [null]) {
      const agent = group?.roles?.length === 1 ? group.roles[0] : null;
      const routing = buildShardRouting({ id: 's', task_type: 'OPS', phase: phase.phase, agent }, { harness: 'claude', inventory, area: 'auth' });
      assert.equal(phase.blocked ?? null, routing.blocked ?? null, `OPS ${phase.phase} ${agent ?? ''}`);
      if (group) assert.equal(group.pair, routing.pair, `OPS ${phase.phase} ${agent}: the group's pair is the routing's`);
    }
  }
  assert.ok(estimate.blocked_phases.includes('pre_check'), estimate.blocked_phases.join(', '));
});

test('wording: no file claims a plan and the estimate agree above the minimum; routing.md says exactly', async () => {
  const { existsSync, readdirSync, readFileSync } = await import('node:fs');
  const { join } = await import('node:path');
  const { fileURLToPath } = await import('node:url');
  const root = fileURLToPath(new URL('..', import.meta.url));
  // Built from pieces so this file does not match itself: every spelling of "at least / at or above the minimum".
  const above = ['at least', 'at or above', 'at or higher than', 'at or over', 'or more than', 'or higher than', 'or greater than', 'or above', 'no fewer than'].map((words) => words.replace(/ /g, '\\s+')).join('|');
  const minimum = ['fan-out minimum', 'fan_out_min', 'fan-out min', 'fanout minimum', 'fan out minimum'].map((words) => words.replace(/ /g, '\\s+')).join('|');
  const claim = new RegExp([
    `(${above})\\s+(the\\s+)?(${minimum})`,
    ['the', 'minimum', 'or', 'more'].join('\\s+'),
    `(${minimum})\\s+or\\s+(more|above|higher|greater)`,
    `(agree|agrees|match|matches)\\s+(only\\s+)?(when|where)[^.]{0,120}(${above})`,
  ].join('|'), 'i');
  // Spellings the guard must catch (red before the widening): every one is a claim the estimate agrees with a plan above the minimum.
  const samples = [
    ['the estimate agrees with a plan ', 'at or higher than', ' the fan-out minimum'],
    ['a phase of the ', 'fan-out minimum', ' or higher matches the plan'],
    ['the plan has ', 'or greater than', ' the fan_out_min shards'],
  ].map((pieces) => pieces.join(''));
  for (const sample of samples) {
    assert.ok(claim.test(sample), `the guard catches: ${sample}`);
  }
  const files = [];
  for (const dir of ['policies', 'docs', 'tests', 'lib', 'bin', 'workflows', 'skills', 'commands', 'agents', 'adapters', 'hooks', 'registries', 'schemas', 'models']) {
    if (!existsSync(join(root, dir))) continue;
    for (const entry of readdirSync(join(root, dir), { recursive: true })) {
      if (/\.(md|mjs|cjs|js)$/.test(entry)) files.push(join(dir, entry));
    }
  }
  files.push('protocol.md', 'SKILL.md', 'README.md');
  const hits = files.filter((file) => claim.test(readFileSync(join(root, file), 'utf8')));
  assert.deepEqual(hits, [], 'the estimate agrees with a plan only at exactly the fan-out minimum');
  assert.match(readFileSync(join(root, 'policies/routing.md'), 'utf8'), /exactly the fan-out minimum/);
});

// ---------------------------------------------------------------- round 12: one seat decision, one window order
// A seat is described (model, effort, cost, ledger entry, equal-score text other than the blocked one) if and only if
// blockedReason is null, and every seat is decided at the ledger and window that include every dispatch routed before it.

/** The three blocked reasons, each on a case that reaches it. */
async function blockedCases() {
  const { BLOCKED_NO_LADDER, BLOCKED_NO_MODEL, BLOCKED_NO_REVIEW_MODEL } = await import('../lib/router.mjs');
  const sonnet = loadTopModels().models.find((entry) => entry.key === 'claude-sonnet-5-5');
  return [
    { reason: BLOCKED_NO_LADDER, task: 'CONFIG', phase: matrix.task_flows.CONFIG.phases[0].phase, harness: 'kilo', inventory: null, area: null,
      wayOut: /session('s)? model.*models discover --harness kilo --input <snapshot> --output <new>`.*(pass|add) .*--inventory/ },
    { reason: BLOCKED_NO_MODEL, task: 'CONFIG', phase: matrix.task_flows.CONFIG.phases[0].phase, harness: 'kilo', area: null,
      wayOut: /inventory (given holds no model for this seat|has no model;).*refresh.*models discover --harness kilo --input <snapshot> --output <new>`/,
      inventory: { revision: 1, models: [{ id: 'unrated-runtime-model', provider: 'gateway', availability: 'exposed', source: 'test' }] } },
    { reason: BLOCKED_NO_REVIEW_MODEL, task: 'OPS', phase: 'pre_check', harness: 'claude', area: 'auth',
      wayOut: /inventory (given holds no model for the review floor|has no review model).*refresh.*models discover --harness claude --input <snapshot> --output <new>`/,
      inventory: { revision: 1, models: [{ id: sonnet.api_ids?.claude ?? sonnet.key, availability: 'exposed', source: 'test' }] } },
  ];
}

test('T1: a blocked seat describes no seat on any surface (estimateFlow, buildShardRouting, route --json, dispatch --json)', async () => {
  const { blockedSeatText } = await import('../lib/router.mjs');
  const { run: routeRun } = await import('../bin/route.mjs');
  const { execFileSync } = await import('node:child_process');
  const { writeFileSync, mkdtempSync } = await import('node:fs');
  const { join } = await import('node:path');
  const { tmpdir } = await import('node:os');
  const dir = mkdtempSync(join(tmpdir(), 't1-blocked-'));
  for (const entry of await blockedCases()) {
    const text = `equal-score: ${blockedSeatText(entry.reason)}`;
    const where = entry.reason;
    // estimateFlow: the phase is blocked, describes no seat and adds nothing to the total or the ledger.
    const estimate = estimateFlow(entry.task, 'MODERATE', null, { harness: entry.harness, inventory: entry.inventory, area: entry.area });
    const phase = estimate.phases.find((row) => row.phase === entry.phase);
    assert.equal(phase.blocked, entry.reason, `${where}: estimateFlow blocked`);
    assert.equal(phase.model, null, `${where}: estimateFlow model`);
    assert.equal(phase.effort, null, `${where}: estimateFlow effort`);
    assert.equal(phase.est_usd_per_task, null, `${where}: estimateFlow cost`);
    assert.equal(phase.est_usd_phase, null, `${where}: estimateFlow phase cost`);
    assert.deepEqual(phase.ledger_entries, [], `${where}: estimateFlow ledger`);
    assert.equal(phase.equal_score, text, `${where}: estimateFlow equal-score text`);
    // buildShardRouting and the plan.
    const shard = { id: 's', task_type: entry.task, phase: entry.phase };
    const routing = buildShardRouting(shard, { harness: entry.harness, inventory: entry.inventory, area: entry.area });
    assert.equal(routing.blocked, entry.reason, `${where}: shard blocked`);
    for (const field of ['model_requested', 'effort_requested', 'model_effective', 'effort_effective', 'est_usd_per_task', 'review_model_effective', 'review_effort_effective']) {
      assert.equal(routing[field], null, `${where}: shard ${field}`);
    }
    const seatLines = routing.selection_reason.split('; ').filter((line) => line.startsWith('seat: '));
    assert.deepEqual(seatLines, [`seat: ${text}`], `${where}: shard seat line`);
    const plan = buildShardContracts({ task_type: entry.task, complexity: 'MODERATE', area: entry.area, shards: [shard] }, { harness: entry.harness, inventory: entry.inventory });
    assert.equal(plan.ledger.est_total_usd, null, `${where}: plan total`);
    assert.equal(plan.ledger.measured_dispatches, 0, `${where}: plan measured`);
    // route --json.
    const args = ['--task', entry.task, '--phase', entry.phase, '--harness', entry.harness, '--json', ...(entry.area ? ['--area', entry.area] : [])];
    if (entry.inventory) { const path = join(dir, `${entry.harness}-${entry.task}.json`); writeFileSync(path, JSON.stringify(entry.inventory)); args.push('--inventory', path); }
    const routed = JSON.parse(routeRun(args));
    assert.equal(routed.blocked, entry.reason, `${where}: route blocked`);
    assert.equal(routed.seat, null, `${where}: route seat`);
    assert.equal(routed.equal_score.reason, text, `${where}: route equal-score text`);
    assert.equal(routed.equal_score.mapped, null, `${where}: route mapped`);
    assert.equal(routed.equal_score.bar, null, `${where}: route bar`);
    assert.equal(routed.equal_score.swap, null, `${where}: route swap`);
    if (routed.equal_score_review) assert.equal(routed.equal_score_review.reason, text, `${where}: route review floor text`);
    // dispatch --json --dry-run.
    const project = mkdtempSync(join(tmpdir(), 't1-dispatch-'));
    const output = execFileSync(process.execPath, [new URL('../bin/dispatch.mjs', import.meta.url).pathname, '--task-type', entry.task, '--phase', entry.phase,
      ...args.slice(4).filter((arg) => arg !== '--json'), '--harness', entry.harness, '--dry-run', '--json', '--project', project],
    { encoding: 'utf8', env: { ...process.env, LLM_ORCHESTRATOR_NO_ENFORCE: '1' } });
    const brief = JSON.parse(output);
    assert.equal(brief.dispatch.model, null, `${where}: dispatch model`);
    assert.equal(brief.dispatch.effort, null, `${where}: dispatch effort`);
    assert.equal(brief.dispatch.est_usd_per_task, null, `${where}: dispatch cost`);
    assert.ok(!brief.next.some((line) => /start the subagent with model/.test(line)), `${where}: no start line: ${brief.next.join(' | ')}`);
    assert.ok(brief.next[0].startsWith(`BLOCKED: ${entry.reason}`), `${where}: the BLOCKED line first`);
    // t779: the step gives the way out of this case, in --json and in the default answer.
    const answer = execFileSync(process.execPath, [new URL('../bin/dispatch.mjs', import.meta.url).pathname, '--task-type', entry.task, '--phase', entry.phase,
      ...args.slice(4).filter((arg) => arg !== '--json'), '--dry-run', '--project', project],
    { encoding: 'utf8', env: { ...process.env, LLM_ORCHESTRATOR_NO_ENFORCE: '1' } });
    const shown = answer.split('\n').find((line) => line.startsWith('next: BLOCKED: '));
    for (const [surface, step] of [['--json', brief.next[0]], ['default answer', shown]]) {
      assert.match(step, entry.wayOut, `${where}: ${surface}`);
      assert.doesNotMatch(step, /--config|--native/, `${where}: ${surface}: neither gives an inventory that dispatch can seat`);
    }
  }
});

/** Every shard of a plan seats as `route --json --ledger <entries before it> --frontier <count/total before it>`. */
async function assertSequential(where, { task_type, complexity = 'MODERATE', area = null, writer = null, harness = 'claude' }, plan, shards, start, ledgerIn = []) {
  const { run: routeRun } = await import('../bin/route.mjs');
  const { ledgerArgument } = await import('../lib/decisions.mjs');
  const { countsAgainstFrontier, seatKind, loadBudget } = await import('../lib/router.mjs');
  const budget = loadBudget();
  const tiers = new Map(loadTopModels().models.map((entry) => [entry.key, entry.tier]));
  const ledger = [...ledgerIn, ...(writer ? [{ kind: 'dispatch', phase: matrix.writing_phases[0], model: writer, effort: null }] : [])];
  const window = { ...start };
  for (let at = 0; at < shards.length; at += 1) {
    const routing = plan.shards[at].routing;
    if (plan.shards[at].rerouted === false) {
      // A shard that ran: in the live window already; its entry joins the ledger.
      ledger.push({ kind: 'dispatch', phase: shards[at].phase, model: keyOf(routing.model_effective), effort: routing.effort_effective });
      continue;
    }
    const output = routeRun(['--task', task_type, '--phase', shards[at].phase, '--complexity', complexity, '--harness', harness, ...(area ? ['--area', area] : []),
      '--ledger', ledgerArgument(ledger), '--frontier', `${window.count}/${window.total}`, '--json']);
    const routed = JSON.parse(output);
    const label = `${where} ${shards[at].id} at ${window.count}/${window.total}`;
    for (const field of ['pair', 'tier', 'thinking_level']) assert.equal(routing[field], routed[field], `${label}: ${field}`);
    assert.equal(keyOf(routing.model_effective), routed.seat?.model ?? null, `${label}: model`);
    assert.equal(routing.effort_effective, routed.seat?.effort ?? null, `${label}: effort`);
    assert.equal(routing.frontier, routed.equal_score.frontier ?? null, `${label}: frontier`);
    if (routing.model_effective) ledger.push({ kind: 'dispatch', phase: shards[at].phase, model: keyOf(routing.model_effective), effort: routing.effort_effective });
    const charged = tiers.get(keyOf(routing.model_effective)) ?? routing.tier;
    const swap = routing.model_effective && (charged !== routing.tier || routing.frontier) ? { tier: charged, frontier: routing.frontier ?? null } : null;
    if (countsAgainstFrontier({ tier: charged, kind: seatKind({ tier: routing.tier, swap, frontierTier: budget.frontier_tier }) }, budget.frontier_tier)) window.count += 1;
    window.total += 1;
  }
  assert.deepEqual(plan.ledger.frontier, window, `${where}: the window after the plan`);
  return window;
}

test('T2: every shard is seated at the ledger and window of every shard routed before it, as route --frontier and the budget', async () => {
  const base = [
    { id: 'analysis', task_type: 'REFACTOR', phase: 'analysis' },
    { id: 'mech', task_type: 'REFACTOR', phase: 'mechanical_steps' },
    { id: 'verification', task_type: 'REFACTOR', phase: 'verification' },
    { id: 'review-a', task_type: 'REFACTOR', phase: 'review' },
    { id: 'review-b', task_type: 'REFACTOR', phase: 'review' },
  ];
  const input = { task_type: 'REFACTOR', area: 'auth', writer: 'claude-opus-5-6' };
  const flow = { task_type: 'REFACTOR', complexity: 'MODERATE', harness: 'claude', area: 'auth' };
  const options = { harness: 'claude', area: 'auth', writerModel: 'claude-opus-5-6' };
  const start = { count: 2, total: 26 };
  const plan = buildShardContracts({ ...flow, shards: base }, { ...options, frontier: { ...start } });
  const after = await assertSequential('probe2', input, plan, base, start);
  assert.equal(plan.shards[3].routing.frontier, 'paid', 'review-a takes the paid pick: 2/29 has room');
  assert.notEqual(plan.shards[4].routing.frontier, 'paid', 'review-b does not: 3/30 has none');
  assert.deepEqual(after, { count: 3, total: 31 }, 'one paid pick, then one line per shard');
  // rerouteRemaining: review-a ran, review-b pending; the live window holds review-a.
  const ran = base.map((shard, at) => (at < 4 ? { ...shard, status: 'done', routing: plan.shards[at].routing } : { ...shard, status: 'pending' }));
  const live = { count: 3, total: 30 };
  const rerouted = rerouteRemaining({ ...flow, shards: ran }, null, { ...options, frontier: { ...live } });
  await assertSequential('reroute', input, rerouted, base, live);
  // Every shape of the grid: shards per parallel phase 1..fan_out+1, writer and window near the cap.
  for (const task_type of ['FEATURE', 'REFACTOR', 'INVESTIGATION', 'BUG_FIX']) {
    for (const complexity of ['MODERATE', 'COMPLEX']) {
      for (let perParallel = 1; perParallel <= matrix.fan_out_minimum[complexity] + 1; perParallel += 1) {
        const shards = flowShards(task_type, perParallel);
        const begin = { count: 2, total: 22 };
        const shaped = buildShardContracts({ task_type, complexity, harness: 'claude', area: 'auth', shards }, { ...options, frontier: { ...begin } });
        await assertSequential(`${task_type}/${complexity}/${perParallel}`, { ...input, task_type, complexity }, shaped, shards, begin);
      }
    }
  }
});

test('T3: estimateFlow counts a paid tier F seat one dispatch at a time; the dispatches the cap no longer admits are priced again', async () => {
  const { frontierRoomFor, loadBudget } = await import('../lib/router.mjs');
  const budget = loadBudget();
  let checked = 0;
  for (const task_type of Object.keys(matrix.task_flows)) {
    for (const complexity of ['MODERATE', 'COMPLEX', 'CRITICAL']) {
      for (const total of [24, 26, 27, 28, 29, 40]) {
        const start = { count: 2, total };
        const estimate = estimateFlow(task_type, complexity, null, { harness: 'claude', area: 'auth', writerModel: 'claude-opus-5-6', role: 'code-reviewer', frontier: { ...start } });
        // Replay the window in spend order: each paid dispatch is admitted only while the window has room.
        const window = { ...start };
        for (const phase of estimate.phases) {
          const groups = phase.role_groups ?? [{ dispatches: phase.dispatches, frontier: phase.review_frontier, tier: phase.tier, model: phase.model }];
          for (const group of groups) {
            for (let at = 0; at < group.dispatches; at += 1) {
              if (group.frontier === 'paid') {
                assert.ok(frontierRoomFor(window.count, window.total, budget), `${task_type}/${complexity}/${total} ${phase.phase}: a paid F dispatch at ${window.count}/${window.total} is over the cap`);
                window.count += 1;
                checked += 1;
              }
              window.total += 1;
            }
          }
        }
        assert.equal(estimate.frontier.total, window.total, `${task_type}/${complexity}/${total}: window total`);
        assert.ok(estimate.frontier.count >= window.count, `${task_type}/${complexity}/${total}: the paid dispatches are counted`);
      }
    }
  }
  assert.ok(checked > 0, 'some paid tier F dispatch was checked');
});

// B2 (round 12): estimateFlow decides every dispatch of a phase one at a time, at the ledger and the window the
// dispatches before it left (a dispatch of the same phase included), then charges it, as the plan routes its shards.
test('B2: INCIDENT MODERATE auth, code-reviewer on every shard, window 0/26: the plan equals the estimate dispatch by dispatch', () => {
  const options = { harness: 'claude', writerModel: 'claude-opus-5-6', area: 'auth' };
  const frontier = { count: 0, total: 26 };
  const estimate = estimateFlow('INCIDENT', 'MODERATE', null, { ...options, role: 'code-reviewer', frontier: { ...frontier } });
  // Exactly the fan-out minimum (2) on every parallel phase, one shard elsewhere.
  const shards = matrix.task_flows.INCIDENT.phases.flatMap((phase) => Array.from({ length: phase.parallelizable ? matrix.fan_out_minimum.MODERATE : 1 }, (_, at) => ({ id: `${phase.phase}-${at}`, task_type: 'INCIDENT', phase: phase.phase, agent: 'code-reviewer' })));
  const plan = buildShardContracts({ task_type: 'INCIDENT', complexity: 'MODERATE', area: 'auth', shards }, { ...options, frontier: { ...frontier } });
  assertSequences('INCIDENT MODERATE code-reviewer 0/26', estimate, plan);
  // The phase where the window turns: the first dispatch is decided with no room for a paid pick, the second with room.
  const specialist = expandPhase(estimate.phases.find((phase) => phase.phase === 'specialist_evidence'));
  assert.notDeepEqual(specialist[0], specialist[1], 'specialist_evidence seats its two dispatches differently');
});

test('B2: INCIDENT COMPLEX, no role (a mixed phase seats its roles in turn), window 1/27: the plan equals the estimate dispatch by dispatch', () => {
  for (const [complexity, frontier] of [['COMPLEX', { count: 1, total: 27 }], ['MODERATE', { count: 0, total: 26 }]]) {
    const options = { harness: 'claude', writerModel: 'claude-opus-5-6', area: 'auth' };
    const estimate = estimateFlow('INCIDENT', complexity, null, { ...options, frontier: { ...frontier } });
    const fan = matrix.fan_out_minimum[complexity];
    const shards = matrix.task_flows.INCIDENT.phases.flatMap((phase) => Array.from({ length: phase.parallelizable ? fan : 1 }, (_, at) => ({ id: `${phase.phase}-${at}`, task_type: 'INCIDENT', phase: phase.phase, agent: phase.roles?.[at % phase.roles.length] })));
    // The single-dispatch phases take the role the estimate priced (its dearest role); the parallel ones their roles in turn.
    const priced = new Map(estimateShards('INCIDENT', estimate).map((shard) => [shard.id, shard.agent]));
    for (const shard of shards) if (!matrix.task_flows.INCIDENT.phases.find((phase) => phase.phase === shard.phase).parallelizable) shard.agent = priced.get(shard.id);
    const plan = buildShardContracts({ task_type: 'INCIDENT', complexity, area: 'auth', shards }, { ...options, frontier: { ...frontier } });
    assertSequences(`INCIDENT ${complexity} ${frontier.count}/${frontier.total}`, estimate, plan);
    // specialist_evidence: tracer, backend-fixer, tracer (COMPLEX) folds into three groups in that order, not two buckets.
    const groups = estimate.phases.find((phase) => phase.phase === 'specialist_evidence').role_groups;
    assert.deepEqual(groups.flatMap((group) => Array(group.dispatches).fill(group.roles[0])), shards.filter((shard) => shard.phase === 'specialist_evidence').map((shard) => shard.agent));
  }
});

test('B2 property: over the review grid (every type, complexity, harness, writer, area, reviewer role, window), the plan of the estimate\'s dispatches is the estimate, in spend order', () => {
  // A fixed stride through the round-12 reviewer's 141120 inputs (scratchpad rev12/fuzz2.mjs), every dimension varied.
  const ROLES = ['code-reviewer', 'adversarial-skeptic', 'advisor', 'db-concurrency-specialist'];
  let index = 0;
  let compared = 0;
  for (const task of Object.keys(matrix.task_flows)) for (const complexity of Object.keys(matrix.fan_out_minimum)) for (const harness of ['claude', 'codex', null]) {
    for (const writer of [null, 'claude-opus-5-6', 'claude-sonnet-5-5']) for (const area of [null, 'auth']) for (const role of ROLES) {
      for (const count of [0, 1, 2, 3]) for (const total of [0, 9, 18, 19, 20, 25, 26, 27, 28, 29, 30, 38, 39]) {
        if (count > total) continue;
        index += 1;
        if (index % 41 !== 0) continue;
        const where = `${task} ${complexity} ${harness} ${writer} ${area} ${role} ${count}/${total}`;
        const estimate = estimateFlow(task, complexity, null, { harness, writerModel: writer, area, role, frontier: { count, total } });
        const plan = buildShardContracts({ task_type: task, complexity, harness, area, shards: estimateShards(task, estimate, role) }, { harness, writerModel: writer, area, frontier: { count, total } });
        assertSequences(where, estimate, plan);
        compared += 1;
      }
    }
  }
  assert.ok(compared > 3000, `compared ${compared}`);
});

test('n2: role_groups name the role each group seated; groups are folded only when consecutive and on one seat', () => {
  const estimate = estimateFlow('INCIDENT', 'CRITICAL', null, { harness: 'claude', area: 'payments' });
  const phase = estimate.phases.find((entry) => entry.phase === 'specialist_evidence');
  // Four dispatches in turn: tracer, backend-fixer, tracer, backend-fixer, each its own group of one seated role.
  assert.deepEqual(phase.role_groups.map((group) => [group.roles, group.dispatches, group.writes]), [
    [['route-data-flow-tracer'], 1, false], [['backend-fixer'], 1, true], [['route-data-flow-tracer'], 1, false], [['backend-fixer'], 1, true],
  ]);
  // A named role seats that role on every group.
  const named = estimateFlow('INCIDENT', 'MODERATE', null, { harness: 'claude', writerModel: 'claude-opus-5-6', area: 'auth', role: 'code-reviewer', frontier: { count: 0, total: 26 } });
  for (const entry of named.phases) for (const group of entry.role_groups ?? []) assert.deepEqual(group.roles, ['code-reviewer'], entry.phase);
  // Without a frontier window, a phase of one role seats every dispatch alike: no role_groups.
  for (const entry of estimateFlow('FEATURE', 'COMPLEX', null, { harness: 'claude' }).phases) assert.equal(entry.role_groups, undefined, entry.phase);
});
