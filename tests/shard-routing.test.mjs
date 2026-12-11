// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
/**
 * Per-shard cost-aware model selection: every shard is routed on its own, at
 * dispatch time, against the live inventory. These tests pin the four
 * properties that make that real rather than advisory.
 */
import './state-preload.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';

import { SHARD_ROUTING_FIELDS, buildShardRouting, buildShardContracts, rerouteRemaining } from '../lib/dispatch-contract.mjs';

/** A FEATURE COMPLEX flow: one shard per phase, each with its own role. */
const featureFlow = {
  task_id: 'task-1',
  task_type: 'FEATURE',
  complexity: 'COMPLEX',
  harness: 'claude',
  plan_shards: [
    { shard_id: 'plan.design', phase: 'plan', agent: 'orchestrator', status: 'pending' },
    { shard_id: 'red.tests', phase: 'tdd', agent: 'test-engineer', status: 'pending' },
    { shard_id: 'build.api', phase: 'implementation', agent: 'backend-fixer', status: 'pending' },
    { shard_id: 'build.ui', phase: 'implementation', agent: 'frontend-fixer', status: 'pending' },
    { shard_id: 'mechanical.rename', phase: 'mechanical', agent: 'explore', status: 'pending' },
    { shard_id: 'review.diff', phase: 'review', agent: 'code-reviewer', status: 'pending' },
  ],
};

test('a FEATURE COMPLEX flow routes every shard separately, each with a full routing block', () => {
  const routed = buildShardContracts(featureFlow, { inventory: null, harness: 'claude' });
  assert.equal(routed.shards.length, featureFlow.plan_shards.length);

  for (const entry of routed.shards) {
    for (const field of SHARD_ROUTING_FIELDS) {
      assert.ok(field in entry.routing, `${entry.shard_id} is missing routing.${field}`);
    }
    assert.ok(entry.routing.selection_reason.length > 0, `${entry.shard_id} has an empty selection_reason`);
    assert.ok(entry.routing.price_source.includes('Artificial Analysis'), 'price_source must carry dated provenance');
  }

  // The ledger is a real ledger: histogram, mean cost, warnings.
  assert.equal(routed.ledger.dispatches, 6);
  assert.deepEqual(Object.keys(routed.ledger.tier_histogram), ['W', 'S', 'X', 'F']);
  assert.ok(Array.isArray(routed.ledger.warnings));
  assert.ok(routed.ledger.flow_estimate, 'the ledger reuses estimateFlow for the reference estimate');
  assert.equal(routed.ledger.flow_estimate.task_type, 'FEATURE');
});

test('two shards with different roles resolve to different pairs', () => {
  const mechanical = buildShardRouting({ shard_id: 'm', task_type: 'FEATURE', phase: 'mechanical', agent: 'explore' }, { harness: 'claude' });
  const plan = buildShardRouting({ shard_id: 'p', task_type: 'FEATURE', phase: 'plan', agent: 'orchestrator' }, { harness: 'claude' });

  assert.notEqual(mechanical.pair, plan.pair);
  assert.equal(mechanical.tier, 'W');
  assert.equal(plan.tier, 'S');
  assert.notEqual(mechanical.model_requested, plan.model_requested);

  // One pair for the whole flow would be a routing failure: the flow must show spread.
  const routed = buildShardContracts(featureFlow, { harness: 'claude' });
  const pairs = new Set(routed.shards.map((entry) => entry.routing.pair));
  assert.ok(pairs.size > 1, 'a COMPLEX flow that resolves to a single pair has not been routed per shard');
});

test('an inventory without Opus resolves an X-tier shard to the next eligible exposed model', () => {
  // Anthropic-only inventory that exposes Sonnet but not Opus/Fable.
  const withoutOpus = {
    revision: 11,
    models: [
      { id: 'claude-sonnet-5', availability: 'exposed', efforts: ['low', 'medium', 'high', 'xhigh', 'max'] },
      { id: 'gpt-5.6-sol', availability: 'exposed', efforts: ['low', 'medium', 'high'] },
    ],
  };
  const shard = { shard_id: 'fix.refund', task_type: 'BUG_FIX', phase: 'fix', area: 'refund', agent: 'backend-fixer' };

  const routed = buildShardRouting(shard, { inventory: withoutOpus, inventoryRevision: 11 });
  assert.equal(routed.tier, 'X', 'the risk floor keeps this shard on X');
  assert.equal(routed.blocked, null);
  assert.equal(routed.model_effective, 'gpt-5.6-sol', 'the next eligible exposed X model takes the seat');
  assert.equal(routed.inventory_revision, 11);
  // No harness and no provider: there is no hard-coded ladder, so the seat is read off the
  // inventory ladder and the requested model is that seat — never a default to the Claude row.
  assert.equal(routed.ladder, 'inventory');
  assert.equal(routed.model_requested, 'gpt-5.6-sol');
  assert.match(routed.selection_reason, /inventory ladder: the X T3 seat/);

  // Nothing eligible at all → blocked, never a quieter tier.
  const emptyInventory = { revision: 12, models: [{ id: 'claude-haiku-4-5', availability: 'exposed', efforts: ['disabled', 'enabled'] }] };
  const blocked = buildShardRouting(shard, { inventory: emptyInventory, inventoryRevision: 12 });
  assert.equal(blocked.tier, 'X', 'the tier floor is never lowered to fit an inventory');
  assert.equal(blocked.model_effective, null);
  assert.equal(blocked.blocked, 'no eligible model');
  assert.match(blocked.selection_reason, /never lowered/);
});

test('rerouteRemaining changes only pending shards', () => {
  const started = buildShardContracts(featureFlow, { harness: 'claude', inventoryRevision: 1 });
  const inFlight = {
    ...featureFlow,
    plan_shards: featureFlow.plan_shards.map((shard, index) => ({
      ...shard,
      status: index < 2 ? 'done' : index === 2 ? 'running' : 'pending',
      routing: started.shards[index].routing,
    })),
  };

  const newInventory = {
    revision: 2,
    models: [{ id: 'gpt-5.6-terra', availability: 'exposed', efforts: ['low', 'medium', 'high'] }, { id: 'gpt-5.6-luna', availability: 'exposed', efforts: ['low', 'medium', 'high', 'xhigh', 'max'] }],
  };
  const rerouted = rerouteRemaining(inFlight, newInventory, { harness: 'codex' });

  assert.deepEqual(rerouted.rerouted_shard_ids, ['build.ui', 'mechanical.rename', 'review.diff']);
  for (const entry of rerouted.shards) {
    if (entry.rerouted) {
      assert.equal(entry.routing.inventory_revision, 2);
      assert.equal(entry.routing.model_effective?.startsWith('gpt-'), true, 'a re-routed shard uses the new inventory');
    } else {
      assert.equal(entry.routing.inventory_revision, 1, 'a finished or in-flight shard keeps the routing it was dispatched with');
    }
  }
});

test('a dispatch contract can carry the shard routing block', () => {
  const capabilityPlan = {
    required: [{ id: 'shell.rtk', level: 'required', scope: 'phase', acceptance: ['command-exit-status'], status: 'satisfied' }],
    optional: [],
    bindings: { 'shell.rtk': { capability: 'shell.rtk', implementation: 'rtk', kind: 'cli', source: 'project-callable', permission: 'read_only', evidence: ['--version'] } },
    fallback_plan: [],
    available_tools: [],
  };
  const contract = buildShardContracts({ ...featureFlow, capability_plan: capabilityPlan }, { harness: 'claude' });
  const first = contract.shards[0];
  assert.ok(first.contract, 'a capability plan produces a full child contract');
  assert.deepEqual(first.contract.routing, first.routing, 'the contract carries the same routing block as the shard');
});

// ---------------------------------------------------------------------------
// Inventory ladder: harnesses and providers without a hard-coded ladder
// ---------------------------------------------------------------------------
const exposedModel = (id, extra = {}) => ({ id, provider: 'gateway', availability: 'exposed', source: 'test', ...extra });

test('a harness with no hard-coded ladder takes its seats from the inventory, under the ids the inventory uses', () => {
  const inventory = {
    revision: 21,
    models: [
      exposedModel('openrouter/openai/gpt-6-luna'),
      exposedModel('opencode/glm-5.4-free'),
      exposedModel('openrouter/anthropic/claude-opus-5-5', { efforts: ['medium', 'high', 'xhigh'] }),
      exposedModel('kilo/kilo-auto/free'),
    ],
  };
  const mechanical = buildShardRouting({ shard_id: 'm', task_type: 'FEATURE', phase: 'mechanical', agent: 'explore' }, { harness: 'opencode', inventory });
  assert.equal(mechanical.ladder, 'inventory');
  assert.equal(mechanical.blocked, null);
  assert.equal(mechanical.model_effective, 'openrouter/openai/gpt-6-luna', 'model_effective is the string the harness can dispatch');
  assert.equal(mechanical.model_requested, 'gpt-6-luna', 'the requested model is the derived seat, not a default to the Claude row');
  assert.equal(mechanical.effort_requested, mechanical.effort_effective);
  assert.match(mechanical.selection_reason, /efforts not listed by the inventory/);
  assert.doesNotMatch(mechanical.selection_reason, /not available in this inventory/);

  // An exposed candidate may take a noncritical seat; the critical review seat stays closed to it.
  // On AA v5.0.2 the S-band candidate is GLM 5.4 (`high` 36 @ $3.3018). Opus 5.5 `medium` (48 @ $2.4511) is
  // cheaper and stronger, so the lane is checked on an inventory that does not expose Opus.
  const withoutOpus = { ...inventory, models: inventory.models.filter((model) => !model.id.includes('claude-opus')) };
  const build = buildShardRouting({ shard_id: 'b', task_type: 'FEATURE', phase: 'implementation', agent: 'backend-fixer' }, { harness: 'kilo', inventory: withoutOpus });
  assert.equal(build.pair, 'S T2');
  assert.equal(build.model_effective, 'opencode/glm-5.4-free');
  assert.match(build.selection_reason, /free variant/);

  const refund = buildShardRouting({ shard_id: 'r', task_type: 'BUG_FIX', phase: 'fix', area: 'refund', agent: 'backend-fixer' }, { harness: 'kilo', inventory });
  assert.equal(refund.model_effective, 'openrouter/anthropic/claude-opus-5-5');
  assert.equal(refund.review_model_effective, 'openrouter/anthropic/claude-opus-5-5');

  const candidatesOnly = { revision: 22, models: [exposedModel('opencode/muse-spark-1.3-contributor-free'), exposedModel('mystery-9')] };
  const blocked = buildShardRouting({ shard_id: 'r2', task_type: 'BUG_FIX', phase: 'fix', area: 'refund', agent: 'backend-fixer' }, { harness: 'kilo', inventory: candidatesOnly });
  assert.equal(blocked.tier, 'X');
  assert.equal(blocked.blocked, 'no eligible model', 'a candidate never takes the seat of a dispatch that needs an independent reviewer');
  assert.equal(blocked.model_effective, null);
  assert.equal(blocked.model_requested, null, 'nothing eligible means nothing requested — never the Claude row');
  assert.match(blocked.selection_reason, /1 inventory model\(s\) are unrated/);
});

test('no hard-coded ladder and no inventory blocks the shard instead of defaulting to Claude', () => {
  for (const options of [{ harness: 'opencode' }, { harness: 'kilo' }, { provider: 'google', includeCandidates: true }, {}]) {
    const routed = buildShardRouting({ shard_id: 'x', task_type: 'FEATURE', phase: 'implementation', agent: 'backend-fixer' }, options);
    assert.equal(routed.pair, 'S T2', 'the pair is still classified');
    assert.equal(routed.blocked, 'no eligible model');
    assert.equal(routed.model_requested, null);
    assert.equal(routed.model_effective, null);
    assert.match(routed.selection_reason, /no hard-coded ladder .* and no runtime inventory/);
  }
  // The two first-party harnesses keep their ladder without an inventory.
  assert.equal(buildShardRouting({ task_type: 'FEATURE', phase: 'implementation' }, { harness: 'claude' }).blocked, null);
  assert.equal(buildShardRouting({ task_type: 'FEATURE', phase: 'implementation' }, { provider: 'openai' }).blocked, null);
});

test('price_source carries the list-price provenance of the effective model, and the block stays thirteen fields', () => {
  assert.equal(SHARD_ROUTING_FIELDS.length, 13);
  const routed = buildShardRouting({ task_type: 'FEATURE', phase: 'implementation' }, { harness: 'codex' });
  assert.match(routed.price_source, /Artificial Analysis Intelligence Index v5\.0\.2/);
  assert.match(routed.price_source, /list price https:\/\/\S+ as of \d{4}-\d{2}-\d{2}/);
  assert.match(routed.price_as_of, /^\d{4}-\d{2}-\d{2}$/);
  const blocked = buildShardRouting({ task_type: 'FEATURE', phase: 'implementation' }, { harness: 'kilo' });
  assert.equal(blocked.price_as_of, null);
  assert.equal(typeof blocked.price_source, 'string');
});

test('a requested model that is exposed but outranked is not reported as unavailable', () => {
  // Fable 5.2 is the F T3 resolution model; with the explicit flag, the cheaper Fable 5.1 `high` (47 @ $7.54) ranks
  // ahead of Fable 5.2 `high` (62 @ $9.0784). Fable 5.2 is measured on AA v5.0.2, so the equal-score step then
  // seats its `low` (54 @ $3.0972): cheaper than Fable 5.1 `high` and above its score.
  const inventory = { revision: 3, models: [exposedModel('claude-fable-5-2'), exposedModel('claude-fable-5-1')] };
  const routed = buildShardRouting({ kind: 'frontier' }, { harness: 'claude', inventory, explicitFable51: true });
  assert.equal(routed.pair, 'F T3');
  assert.equal(routed.model_requested, 'claude-fable-5-2');
  assert.equal(routed.model_effective, 'claude-fable-5-2');
  assert.equal(routed.effort_effective, 'low');
  assert.doesNotMatch(routed.selection_reason, /not available in this inventory/);
  assert.match(routed.selection_reason, /ranks ahead of it/);
  const missing = buildShardRouting({ task_type: 'BUG_FIX', phase: 'fix', area: 'refund' }, { harness: 'codex', inventory: { revision: 4, models: [exposedModel('gpt-5.6-sol', { efforts: ['high'] })] } });
  assert.match(missing.selection_reason, /is not available in this inventory/);
  assert.equal(missing.model_effective, 'gpt-5.6-sol');
});

// ---------------------------------------------------------------------------
// Audit fixes: review-seat trace, variants, measured means
// ---------------------------------------------------------------------------
test('the reason trace carries the review seat: what holds it, its notes, and what it refused', () => {
  const critical = buildShardRouting({ shard_id: 'pay', task_type: 'FEATURE', phase: 'implementation', area: 'payments', risk: 'critical' }, { harness: 'codex' });
  assert.equal(critical.review_floor, 'X T4');
  assert.equal(critical.review_model_effective, 'gpt-6.2-sol', 'the critical review seat keeps the measured model: GPT-6.2 Sol `high` is 55 @ $0.5636 on AA v5.0.2');
  assert.equal(critical.review_effort_effective, 'high');
  assert.match(critical.selection_reason, /review seat X T4 → gpt-6\.2-sol high/);
  assert.match(critical.selection_reason, /review seat: T4 requires an independent second reviewer on this model/);
  assert.match(critical.selection_reason, /review seat: gpt-5\.6-sol high — unmeasured: not seated for critical review/);
  assert.deepEqual(Object.keys(critical).filter((key) => SHARD_ROUTING_FIELDS.includes(key)), SHARD_ROUTING_FIELDS, 'the routing block stays the thirteen fields, in order');

  // A free id is the only X model the inventory exposes: it may build, it may not review.
  const freeOnly = { revision: 31, models: [exposedModel('openrouter/openai/gpt-6-sol:free', { efforts: ['low', 'medium', 'high'] })] };
  const routed = buildShardRouting({ shard_id: 'f', task_type: 'FEATURE', phase: 'implementation', risk: 'high' }, { harness: 'opencode', inventory: freeOnly });
  assert.equal(routed.review_floor, 'X T3');
  assert.equal(routed.review_model_effective, null);
  assert.equal(routed.blocked, 'no eligible model', 'a dispatch that needs an independent reviewer is a critical seat too');
  assert.match(routed.selection_reason, /review seat: openrouter\/openai\/gpt-6-sol:free high held — free variant: not admitted for critical review/);

  const gateway = { revision: 32, models: [exposedModel('us.claude-opus-5-5', { efforts: ['medium', 'high', 'xhigh'] }), exposedModel('openai/gpt-6.2-sol', { efforts: ['low', 'medium', 'high'] })] };
  const lane = buildShardRouting({ shard_id: 'g', kind: 'difficult_debug_review' }, { harness: 'kilo', inventory: gateway });
  assert.equal(lane.pair, 'X T3');
  assert.equal(lane.model_effective, 'openai/gpt-6.2-sol', 'the provider-named id outranks the gateway variant');
  const review = buildShardRouting({ shard_id: 'h', task_type: 'BUG_FIX', phase: 'fix', area: 'refund' }, { harness: 'kilo', inventory: gateway });
  assert.equal(review.review_model_effective, 'openai/gpt-6.2-sol');
  assert.match(review.selection_reason, /review seat: us\.claude-opus-5-5 xhigh held — gateway variant: not admitted for critical review/);
});

test('the flow ledger divides by measured shards and does not judge a partial total against the band', () => {
  // AA v5.0.2 measures every Claude seat-holder, so a partial ledger needs an inventory that exposes an unmeasured
  // model: Sonnet 5 has no v5.0.2 point, Haiku 5.5 `low` is $0.0438.
  const partialInventory = { revision: 51, models: [exposedModel('claude-sonnet-5', { provider: 'anthropic' }), exposedModel('claude-haiku-5-5', { provider: 'anthropic' })] };
  const claude = buildShardContracts(featureFlow, { harness: 'claude', inventory: partialInventory }).ledger;
  assert.equal(claude.dispatches, 6);
  assert.equal(claude.measured_dispatches, 1, 'only the mechanical shard sits on a measured config');
  assert.equal(claude.est_total_usd, 0.0438);
  assert.equal(claude.est_total_partial, true);
  assert.equal(claude.mean_usd_per_task, 0.0438);
  assert.deepEqual(claude.warnings.filter((warning) => /cost band|mean \$|partial/.test(warning)), ['cost band not evaluated: 5 of 6 dispatches have no measured $/task']);
  assert.equal(claude.flow_estimate.est_total_partial, true);
  const measuredClaude = buildShardContracts(featureFlow, { harness: 'claude' }).ledger;
  assert.equal(measuredClaude.est_total_partial, false, 'with no inventory every Claude seat-holder is measured on AA v5.0.2');
  assert.equal(measuredClaude.measured_dispatches, 6);

  const codex = buildShardContracts({ ...featureFlow, harness: 'codex' }, { harness: 'codex' }).ledger;
  assert.equal(codex.est_total_partial, false);
  assert.equal(codex.measured_dispatches, 6);
  // $0.8787 / 6 = $0.14645 sits on a rounding tie at four decimals: compare within half a unit, not by string rounding.
  assert.ok(Math.abs(codex.mean_usd_per_task - codex.est_total_usd / 6) <= 0.00005 + 1e-9, `mean ${codex.mean_usd_per_task} is not total ${codex.est_total_usd} / 6`);
  // A fully measured ledger is compared against its ladder's band (1.12.23 C7e: Codex has its own): $0.146 sits inside it.
  assert.deepEqual(codex.healthy_band_usd_per_task, [0.09, 0.16]);
  assert.ok(!codex.warnings.some((warning) => /cost band not evaluated|^mean \$/.test(warning)), codex.warnings.join('; '));
  const mean = codex.mean_usd_per_task;
  assert.ok(mean >= 0.09 && mean <= 0.16, `the Codex ledger mean ${mean} is inside the Codex band`);

  const empty = buildShardContracts({ ...featureFlow, plan_shards: [] }, { harness: 'codex' }).ledger;
  assert.equal(empty.est_total_usd, null);
  assert.equal(empty.est_total_partial, false);
  assert.deepEqual(empty.warnings.filter((warning) => /cost band/.test(warning)), []);
});

test('the dispatch-contract helpers agree with the routing matrix', async () => {
  const { fanOutMinimum, parallelGroupBounds, priceSource } = await import('../lib/dispatch-contract.mjs');
  const { loadMatrix } = await import('../lib/router.mjs');
  const matrix = loadMatrix();
  for (const [complexity, minimum] of Object.entries(matrix.fan_out_minimum)) assert.equal(fanOutMinimum(complexity.toLowerCase()), minimum);
  assert.throws(() => fanOutMinimum('HUGE'), /Unknown complexity/);
  assert.deepEqual(parallelGroupBounds(), { min: matrix.parallel_bounds.min, max: matrix.parallel_bounds.max, maxActiveShards: matrix.parallel_bounds.max_active_shards });
  assert.match(priceSource(), /^Artificial Analysis Intelligence Index v5\.0\.2 \(\d{4}-\d{2}-\d{2}\) via models\/model-thinking-data\.json$/);
});

test('on a critical seat the requested model is the measured seat-holder, never an unmeasured model', async () => {
  // AA v5.0.2 measures the successors (GPT-6.2 Sol/Astra, Sonnet 5.5, Fable 5.2); Sonnet 5, Fable 5 and GPT-5.6 Sol
  // carry no v5.0.2 point, so the seat-holders are the successors.
  const { loadTopModels, resolveInventoryModel } = await import('../lib/router.mjs');
  const cases = [
    [{ task_type: 'BUG_FIX', phase: 'fix', area: 'refund' }, 'codex', 'gpt-6.2-sol', 'high'],
    [{ task_type: 'FEATURE', phase: 'review' }, 'claude', 'claude-sonnet-5-5', 'high'],
    [{ task_type: 'FEATURE', phase: 'implementation', risk: 'critical' }, 'claude', 'claude-sonnet-5-5', 'medium'],
    [{ kind: 'frontier', risk: 'critical' }, 'claude', 'claude-fable-5-2', 'high'],
    [{ kind: 'frontier', risk: 'critical' }, 'codex', 'gpt-6.2-astra', 'high'],
    [{ kind: 'critical_risk' }, 'codex', 'gpt-6.2-sol', 'high'],
  ];
  for (const [shard, harness, model, effort] of cases) {
    const routed = buildShardRouting(shard, { harness });
    assert.equal(routed.model_requested, model, `${harness} ${JSON.stringify(shard)}`);
    assert.equal(routed.model_effective, model, `${harness} ${JSON.stringify(shard)}`);
    assert.equal(routed.effort_requested, effort);
    assert.equal(routed.effort_effective, effort);
    assert.doesNotMatch(routed.selection_reason, /is the resolution row's model, but/);
    const point = loadTopModels().models.find((entry) => entry.key === resolveInventoryModel(model).model.key).measured[effort];
    assert.equal(typeof point?.score, 'number', `${model} \`${effort}\` must be a measured point`);
  }
  // Off a critical seat the same successor is requested and seated.
  const plain = buildShardRouting({ kind: 'frontier' }, { harness: 'claude' });
  assert.equal(plain.model_requested, 'claude-fable-5-2');
  assert.equal(plain.model_effective, 'claude-fable-5-2');
});

test('a harness namespace that names no provider is a gateway variant: noncritical lanes only', () => {
  // `opencode/claude-opus-5-5` carries a vendor segment and none names Anthropic. It builds; it does not review.
  const inventory = { revision: 41, models: [exposedModel('opencode/claude-opus-5-5', { efforts: ['medium', 'high', 'xhigh'] })] };
  const lane = buildShardRouting({ shard_id: 'd', kind: 'difficult_debug_review' }, { harness: 'opencode', inventory });
  assert.equal(lane.model_effective, 'opencode/claude-opus-5-5');
  assert.match(lane.selection_reason, /gateway variant/);
  const review = buildShardRouting({ shard_id: 'r', task_type: 'INCIDENT', phase: 'review' }, { harness: 'opencode', inventory });
  assert.equal(review.model_effective, null);
  assert.equal(review.blocked, 'no eligible model');
});
