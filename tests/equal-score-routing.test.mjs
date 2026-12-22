// Equal-score routing (release 1.12.23), RED-phase spec.
//
// User rule: when a lower model at higher thinking scores the same (or within 2 points) as a higher model at lower
// thinking, dispatch picks the cheaper pair, even across tiers (W < S < X < F). The bar is the measured score of the
// pair the router already maps for the task, after risk floors. Equal score is not equal fit: a DOWNWARD swap is made
// only for bounded work (see "task fit" below).
//
// Contract the implementation must meet (lib/router.mjs unless noted):
//   equalScoreSwap(mapped, options) -> null | { row, bar, margin, saved_usd, reason }
//     mapped   an admitted rankModels() row of the mapped seat
//     options  { pair, topModels, provider, harness, inventory, explicitCapped, includeCandidates, independentReview,
//                reviewSeat, area, complexity, phase, margin = 2, seat = 'write' | 'review' }
//     margin   number (0 = exact ties only), or 'off' / false to disable
//   buildShardRouting(shard, { ..., topModels, scoreMargin })   (lib/dispatch-contract.mjs)
//   estimateFlow(type, complexity, provider, { harness, topModels, scoreMargin })
//   bin/route.mjs and bin/dispatch.mjs accept --score-margin <n|off>
//
// Every registry here is a small synthetic one (the shape of models/top-models.json entries) so the tests do not depend
// on the data. The models carry the real keys of the Claude ladder because the routing matrix names them.
import './state-preload.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import * as router from '../lib/router.mjs';
import { buildShardRouting } from '../lib/dispatch-contract.mjs';
import { bin, fixture } from './dispatch-fixture.mjs';
import { withCtx } from './review-seat-fixtures.mjs';

const { rankModels, admittedModels, estimateFlow, loadMatrix } = router;
const root = fileURLToPath(new URL('../', import.meta.url));
const readJson = (path) => JSON.parse(readFileSync(root + path, 'utf8'));

// ---------------------------------------------------------------------------
// Fixture builders
// ---------------------------------------------------------------------------

const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];

/** A registry model of the shape models/top-models.json carries, with `measured` given as { effort: [score, usd] }. */
function model({ key, provider = 'anthropic', ladder = 'claude', admission = 'incumbent', tier, eligible = null, levels = EFFORTS, measured = {}, caps = {}, price = [1, 5], lifecycle = null, supersedes = null, control = 'effort' }) {
  const points = {};
  for (const effort of levels) points[effort] = { score: null, usd_per_task: null };
  for (const [effort, [score, usd]] of Object.entries(measured)) points[effort] = { score, usd_per_task: usd };
  const entry = {
    key,
    display_name: key,
    provider,
    ladder,
    admission,
    tier,
    eligible_tiers: eligible ?? [tier],
    api_ids: { codex: ladder === 'codex' ? key : null, claude: ladder === 'claude' ? key : null, opencode: null, kilo: null },
    canonical_api_id: key,
    context_window: null,
    max_output_tokens: null,
    thinking: { control, levels, always_on: false },
    price: { input_usd_per_mtok: price[0], output_usd_per_mtok: price[1], cache_read_usd_per_mtok: null, cache_write_multiplier: null },
    long_context_surcharge: null,
    measured: points,
    indices: { thinking_cost_index: {}, marginal_thinking: {} },
    caps: { max_effort: 'max', share_max: null, ...caps },
    notes: [],
    sources: [],
    observed_at: '2026-12-09',
    price_as_of: '2026-12-09',
    price_source: 'fixture',
  };
  if (lifecycle) entry.lifecycle = lifecycle;
  if (supersedes) entry.supersedes = supersedes;
  return entry;
}

const HAIKU = 'claude-haiku-5-5';
const SONNET = 'claude-sonnet-5-5';
const OPUS = 'claude-opus-5-5';
const FABLE = 'claude-fable-5-2';

const BASE = {
  haiku: { low: [19, 0.04], medium: [25, 0.09], high: [30, 0.16], xhigh: [35, 0.248], max: [37, 0.41] },
  sonnet: { low: [26, 0.51], medium: [31, 0.78], high: [41, 1.64], xhigh: [50, 4.09], max: [55, 10.02] },
  opus: { low: [35, 0.98], medium: [48, 2.45], high: [52, 3.46], xhigh: [57, 6.05], max: [59, 10.04] },
  fable: { low: [54, 3.1], medium: [56, 3.8], high: [62, 9.08], xhigh: [62, 14.83], max: [65, 26.54] },
};

const haiku = (measured = BASE.haiku, extra = {}) => model({ key: HAIKU, tier: 'W', measured, ...extra });
const sonnet = (measured = BASE.sonnet, extra = {}) => model({ key: SONNET, tier: 'S', measured, ...extra });
const opus = (measured = BASE.opus, extra = {}) => model({ key: OPUS, tier: 'X', measured, caps: { max_effort: 'xhigh' }, ...extra });
const fable = (measured = BASE.fable, extra = {}) => model({ key: FABLE, tier: 'F', measured, ...extra });
/** Registry models in ascending key order, the order the tie-break rule is written in. */
const registry = (...models) => ({ schema_version: 1, models: [...models].sort((a, b) => a.key.localeCompare(b.key)) });

/** The standard four-model Claude registry. */
const R1 = () => registry(haiku(), sonnet(), opus(), fable());

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const inner of Object.values(value)) deepFreeze(inner);
  }
  return value;
}

/** The admitted row the router maps for a pair (the cheapest of the pair's tier, or the named model's). */
function mappedRow(topModels, pair, { model: wanted = null, harness = 'claude', ...options } = {}) {
  const rows = admittedModels(rankModels({ pair, topModels, harness, ...options }));
  const row = wanted ? rows.find((candidate) => candidate.model === wanted) : rows[0];
  assert.ok(row, `the fixture maps no admitted row for ${pair}${wanted ? ` (${wanted})` : ''}`);
  return row;
}

/** equalScoreSwap with the defaults every test shares: Claude harness, a writing seat, a bounded implementation shard. */
function swap(topModels, pair, overrides = {}, mapped = null) {
  assert.equal(typeof router.equalScoreSwap, 'function', 'lib/router.mjs must export equalScoreSwap(mapped, options)');
  const { mappedModel = null, ...options } = overrides;
  const base = { pair, topModels, harness: 'claude', seat: 'write', complexity: 'MODERATE', phase: 'implementation', ...options };
  const seat = mapped ?? mappedRow(topModels, pair, {
    model: mappedModel,
    harness: base.harness,
    provider: base.provider,
    inventory: base.inventory,
    reviewSeat: base.reviewSeat === true || base.seat === 'review',
    independentReview: base.independentReview === true,
    explicitCapped: base.explicitCapped ?? null,
  });
  return router.equalScoreSwap(seat, withCtx(base));
}

const keyOf = (result) => (result ? `${result.row.model} ${result.row.effort} ${result.row.score}@${result.row.est_usd_per_task}` : null);

// ---------------------------------------------------------------------------
// 1. The bar is the mapped seat's measured score
// ---------------------------------------------------------------------------

test('equalScoreSwap is exported by lib/router.mjs', () => {
  assert.equal(typeof router.equalScoreSwap, 'function');
});

test('a mapped seat with no measured score is kept: there is no bar to match', () => {
  const unmeasured = registry(haiku(), sonnet(), opus({ ...BASE.opus, high: [null, null] }), fable());
  const mapped = mappedRow(unmeasured, 'X T3');
  assert.equal(mapped.score, null);
  assert.equal(swap(unmeasured, 'X T3', {}, mapped), null);
});

test('buildShardRouting keeps an unmeasured mapped seat and says there was no bar to match', () => {
  const unmeasured = registry(haiku(), sonnet(), opus({ ...BASE.opus, high: [null, null] }), fable());
  const routing = buildShardRouting({ id: 's1', kind: 'difficult_debug_review' }, { harness: 'claude', topModels: unmeasured });
  assert.equal(routing.model_effective, OPUS);
  assert.equal(routing.effort_effective, 'high');
  assert.match(routing.selection_reason, /equal-score/);
  assert.match(routing.selection_reason, /no measured score/i);
});

// ---------------------------------------------------------------------------
// 2. Candidates: any tier, score within the margin, strictly cheaper; cheapest wins. Both directions.
// ---------------------------------------------------------------------------

test('a cheaper HIGHER-tier point wins: fable low (54 @ $3.10) replaces opus high (52 @ $3.46)', () => {
  const result = swap(R1(), 'X T3');
  assert.equal(keyOf(result), `${FABLE} low 54@3.1`);
  assert.equal(result.bar, 52);
  assert.equal(result.margin, 2);
  assert.ok(Math.abs(result.saved_usd - 0.36) < 1e-9, `saved_usd ${result.saved_usd}`);
  assert.equal(typeof result.reason, 'string');
  assert.ok(result.reason.includes(FABLE), 'the reason names the seat that was chosen');
});

test('the returned row has the shape of a rankModels row', () => {
  const mapped = mappedRow(R1(), 'X T3');
  const result = swap(R1(), 'X T3', {}, mapped);
  for (const field of Object.keys(mapped)) assert.ok(field in result.row, `row.${field} is missing`);
  assert.equal(result.row.admission, 'incumbent');
  assert.equal(result.row.excluded_reason, null);
});

test('a cheaper LOWER-tier point wins on a bounded writing seat: haiku xhigh (35 @ $0.248) replaces opus medium (35 @ $0.98)', () => {
  const reg = registry(haiku(), sonnet(), opus({ low: [28, 0.6], medium: [35, 0.98] }), fable());
  const result = swap(reg, 'X T2');
  assert.equal(keyOf(result), `${HAIKU} xhigh 35@0.248`);
  assert.equal(result.bar, 35);
  assert.ok(Math.abs(result.saved_usd - 0.732) < 1e-9);
});

test('the lowest cost among the qualifying points wins, whatever its tier or effort', () => {
  // haiku high 30 is not within 2 of 35, haiku xhigh 35 @ 0.248 and max 37 @ 0.41 are; xhigh is the cheaper.
  const reg = registry(haiku(), opus({ medium: [35, 0.98] }));
  assert.equal(keyOf(swap(reg, 'X T2')), `${HAIKU} xhigh 35@0.248`);
});

test('only a strictly cheaper point qualifies: an equal-cost point does not replace the mapped seat', () => {
  const reg = registry(sonnet({ xhigh: [52, 3.46] }), opus());
  assert.equal(swap(reg, 'X T3'), null);
});

test('when nothing qualifies the mapped seat is kept (null)', () => {
  assert.equal(swap(registry(haiku(), opus()), 'X T3'), null);
});

test('ties on cost go to the higher score', () => {
  const reg = registry(fable({ low: [54, 2.0] }), opus(), sonnet({ xhigh: [52, 2.0] }));
  assert.equal(keyOf(swap(reg, 'X T3')), `${FABLE} low 54@2`);
});

test('ties on cost and score go to the lower model key, not to the registry order', () => {
  const reg = registry(opus(), sonnet({ xhigh: [53, 2.0] }, {}), model({ key: 'claude-sonnet-5', tier: 'S', measured: { xhigh: [53, 2.0] } }));
  // registry() sorts ascending; flip the array so the registry order disagrees with the key order.
  reg.models.reverse();
  assert.equal(reg.models[0].key, SONNET);
  assert.equal(swap(reg, 'X T3').row.model, 'claude-sonnet-5');
});

// ---------------------------------------------------------------------------
// 3. The margin
// ---------------------------------------------------------------------------

const withSonnetAt = (score) => registry(opus(), sonnet({ xhigh: [score, 2.0] }));

test('the default margin is 2: a point at bar - 2 qualifies', () => {
  assert.equal(swap(withSonnetAt(50), 'X T3').row.model, SONNET);
  assert.equal(swap(withSonnetAt(50), 'X T3').margin, 2);
});

test('a point at bar - 3 does not qualify at the default margin', () => {
  assert.equal(swap(withSonnetAt(49), 'X T3'), null);
});

test('margin 3 admits a point at bar - 3', () => {
  const result = swap(withSonnetAt(49), 'X T3', { margin: 3 });
  assert.equal(result.row.model, SONNET);
  assert.equal(result.margin, 3);
});

test('margin 0 needs exact equality', () => {
  assert.equal(swap(withSonnetAt(52), 'X T3', { margin: 0 }).row.model, SONNET);
  assert.equal(swap(withSonnetAt(51), 'X T3', { margin: 0 }), null);
});

test("margin 'off' and margin false disable the rule", () => {
  assert.equal(swap(withSonnetAt(52), 'X T3', { margin: 'off' }), null);
  assert.equal(swap(withSonnetAt(52), 'X T3', { margin: false }), null);
});

// ---------------------------------------------------------------------------
// 4. W-tier models replace a higher seat only on a writing seat outside the strict-risk areas
// ---------------------------------------------------------------------------

const matrix = loadMatrix();
const STRICT_AREAS = Object.entries(matrix.risk_floors).filter(([, row]) => row.independent_review === true).map(([area]) => area);
const OPEN_AREAS = Object.keys(matrix.risk_floors).filter((area) => !STRICT_AREAS.includes(area));
// The only point that could qualify is the W one, so a null result is the W rule and nothing else.
const W_ONLY = () => registry(haiku(), opus({ low: [28, 0.6], medium: [35, 0.98] }));

test('the strict-risk areas are the matrix rows with independent_review (sanity of the fixture)', () => {
  for (const area of ['business-logic', 'schema-migration', 'realtime', 'client-compatibility', 'auth', 'security', 'payments']) {
    assert.ok(STRICT_AREAS.includes(area), area);
  }
  assert.ok(OPEN_AREAS.length > 0 && OPEN_AREAS.includes('api-crud'));
});

test('a W model replaces a higher seat on a writing seat with no area', () => {
  assert.equal(swap(W_ONLY(), 'X T2').row.model, HAIKU);
});

for (const area of OPEN_AREAS) {
  test(`a W model may replace a higher seat in the ${area} area (no strict risk floor)`, () => {
    assert.equal(swap(W_ONLY(), 'X T2', { area }).row.model, HAIKU);
  });
}

for (const area of STRICT_AREAS) {
  test(`a W model never replaces a higher seat in the ${area} area (strict risk floor)`, () => {
    assert.equal(swap(W_ONLY(), 'X T2', { area }), null);
  });
}

test('a W model never replaces a review seat, an independent-review seat or a critical seat', () => {
  assert.equal(swap(W_ONLY(), 'X T2', { seat: 'review' }), null, "seat: 'review'");
  assert.equal(swap(W_ONLY(), 'X T2', { reviewSeat: true }), null, 'reviewSeat');
  assert.equal(swap(W_ONLY(), 'X T2', { independentReview: true }), null, 'independentReview');
});

test('a W model never takes a T4 or T5 pair, and does take the same seat one level down', () => {
  const t4 = registry(haiku({ max: [57, 0.4] }), opus({ high: [57, 6.05], xhigh: [57, 6.05] }));
  assert.equal(swap(t4, 'X T3').row.model, HAIKU, 'control: X T3 is a writing seat');
  assert.equal(swap(t4, 'X T4'), null, 'X T4');
  const t5 = registry(haiku({ max: [65, 0.4] }), fable({ high: [65, 26.54], max: [65, 26.54] }));
  assert.equal(swap(t5, 'F T3').row.model, HAIKU, 'control: F T3 is a writing seat');
  assert.equal(swap(t5, 'F T5'), null, 'F T5');
});

// ---------------------------------------------------------------------------
// 5. Review seats: the mapped tier or higher, never a candidate, a free/gateway variant or an unmeasured model
// ---------------------------------------------------------------------------

const LOWER_AND_HIGHER = () => registry(fable(), opus(), sonnet({ xhigh: [52, 2.0], max: [56, 2.0] }));

test('a review seat swaps only to the mapped tier or higher: fable low replaces opus high, cheaper sonnet is never taken', () => {
  for (const flags of [{ reviewSeat: true }, { independentReview: true }, { seat: 'review' }]) {
    assert.equal(keyOf(swap(LOWER_AND_HIGHER(), 'X T3', flags)), `${FABLE} low 54@3.1`, JSON.stringify(flags));
  }
});

test('a T4 pair is a critical seat even without a flag: tier is mapped-or-higher only', () => {
  // X T4 maps opus xhigh 57; sonnet max 56 @ 2.0 is within the margin and cheapest but lower-tier.
  assert.equal(keyOf(swap(LOWER_AND_HIGHER(), 'X T4')), `${FABLE} medium 56@3.8`);
});

test('a review seat with only lower-tier qualifiers is kept', () => {
  assert.equal(swap(registry(opus(), sonnet({ xhigh: [52, 2.0] })), 'X T3', { reviewSeat: true }), null);
});

const KIMI = () => model({ key: 'kimi-test', provider: 'moonshot', ladder: 'open', admission: 'candidate', tier: 'F', levels: ['max'], control: 'provider-default', measured: { max: [53, 1.0] } });
const WITH_CANDIDATE = () => registry(opus(), KIMI());
const NO_FILTER = { harness: null };

test('a candidate-admission model is not taken on a writing seat unless includeCandidates is set', () => {
  assert.equal(swap(WITH_CANDIDATE(), 'X T3', { ...NO_FILTER, mappedModel: OPUS }), null);
  const result = swap(WITH_CANDIDATE(), 'X T3', { ...NO_FILTER, mappedModel: OPUS, includeCandidates: true });
  assert.equal(result.row.model, 'kimi-test');
  assert.equal(result.row.admission, 'candidate');
});

test('a candidate-admission model exposed in the inventory may be taken on a writing seat', () => {
  const inventory = { models: [{ id: OPUS, availability: 'exposed' }, { id: 'kimi-test', availability: 'exposed' }] };
  const result = swap(WITH_CANDIDATE(), 'X T3', { ...NO_FILTER, mappedModel: OPUS, inventory });
  assert.equal(result.row.model, 'kimi-test');
});

test('a candidate-admission model is never taken on a review seat, even with includeCandidates or an exposed inventory', () => {
  const inventory = { models: [{ id: OPUS, availability: 'exposed' }, { id: 'kimi-test', availability: 'exposed' }] };
  for (const flags of [{ reviewSeat: true }, { independentReview: true }, { seat: 'review' }]) {
    assert.equal(swap(WITH_CANDIDATE(), 'X T3', { ...NO_FILTER, mappedModel: OPUS, includeCandidates: true, ...flags }), null, `includeCandidates ${JSON.stringify(flags)}`);
    assert.equal(swap(WITH_CANDIDATE(), 'X T3', { ...NO_FILTER, mappedModel: OPUS, inventory, ...flags }), null, `inventory ${JSON.stringify(flags)}`);
  }
});

test('a free or gateway variant is never taken on a review seat; the provider\'s own id is', () => {
  const reg = registry(fable(), opus());
  const inventoryWith = (fableId) => ({ models: [{ id: OPUS, availability: 'exposed' }, { id: fableId, availability: 'exposed' }] });
  const base = { reviewSeat: true, mappedModel: OPUS };
  assert.equal(swap(reg, 'X T3', { ...base, inventory: inventoryWith(FABLE) }).row.model, FABLE, 'control: the plain id');
  assert.equal(swap(reg, 'X T3', { ...base, inventory: inventoryWith(`${FABLE}:free`) }), null, 'free variant');
  assert.equal(swap(reg, 'X T3', { ...base, inventory: inventoryWith(`ollama/${FABLE}`) }), null, 'gateway variant');
});

test('an unmeasured model is never a candidate, however cheap its list price', () => {
  const unmeasured = model({ key: 'claude-sonnet-5', tier: 'S', price: [0.1, 0.5], measured: {}, supersedes: null });
  assert.equal(swap(registry(opus(), unmeasured), 'X T3'), null);
});

// ---------------------------------------------------------------------------
// 6. A writing seat may take a lower non-W tier
// ---------------------------------------------------------------------------

test('on a bounded writing seat a lower non-W tier replaces the mapped seat: sonnet xhigh 52 @ $2.50 replaces opus high 52 @ $3.46', () => {
  const result = swap(registry(opus(), sonnet({ low: [26, 0.51], xhigh: [52, 2.5] })), 'X T3');
  assert.equal(keyOf(result), `${SONNET} xhigh 52@2.5`);
});

// ---------------------------------------------------------------------------
// 7. Filters kept from rankModels
// ---------------------------------------------------------------------------

test('a Claude seat never swaps to an OpenAI model', () => {
  const gpt = model({ key: 'gpt-6-sol', provider: 'openai', ladder: 'codex', tier: 'S', measured: { xhigh: [54, 0.2] } });
  const reg = registry(opus(), sonnet({ xhigh: [53, 2.0] }), gpt);
  assert.equal(swap(reg, 'X T3').row.model, SONNET, 'harness claude');
  assert.equal(swap(reg, 'X T3', { harness: null, provider: 'anthropic', mappedModel: OPUS }).row.model, SONNET, 'provider anthropic');
});

test('an OpenAI seat never swaps to a Claude model', () => {
  const sol = model({ key: 'gpt-6-2-sol', provider: 'openai', ladder: 'codex', tier: 'X', measured: { high: [52, 1.0] } });
  const reg = registry(opus({ high: [60, 0.1] }), sol);
  assert.equal(swap(reg, 'X T3', { harness: 'codex' }), null);
  assert.equal(swap(reg, 'X T3', { harness: null, provider: 'openai', mappedModel: 'gpt-6-2-sol' }), null);
});

test('with an inventory only exposed or verified models are candidates', () => {
  const reg = registry(opus(), sonnet({ xhigh: [52, 2.0] }));
  const entry = (id, availability, extra = {}) => ({ id, availability, ...extra });
  assert.equal(swap(reg, 'X T3', { inventory: { models: [entry(OPUS, 'exposed'), entry(SONNET, 'exposed')] } }).row.model, SONNET, 'exposed');
  assert.equal(swap(reg, 'X T3', { inventory: { models: [entry(OPUS, 'exposed'), entry(SONNET, 'verified')] } }).row.model, SONNET, 'verified');
  assert.equal(swap(reg, 'X T3', { inventory: { models: [entry(OPUS, 'exposed')] } }), null, 'absent from the inventory');
  assert.equal(swap(reg, 'X T3', { inventory: { models: [entry(OPUS, 'exposed'), entry(SONNET, 'configured')] } }), null, 'configured only');
});

test('with an inventory the candidate effort must be one the inventory lists', () => {
  const reg = registry(opus(), sonnet({ xhigh: [52, 2.0] }));
  const inventory = (efforts) => ({ models: [{ id: OPUS, availability: 'exposed' }, { id: SONNET, availability: 'exposed', efforts }] });
  assert.equal(swap(reg, 'X T3', { inventory: inventory(['low', 'medium', 'high']) }), null, 'xhigh not listed');
  assert.equal(swap(reg, 'X T3', { inventory: inventory(['low', 'xhigh']) }).row.effort, 'xhigh', 'xhigh listed');
});

test('caps.max_effort holds: a point above the cap is never taken', () => {
  const capped = registry(opus(), sonnet({ max: [55, 2.0] }, { caps: { max_effort: 'xhigh' } }));
  assert.equal(swap(capped, 'X T3'), null);
  const open = registry(opus(), sonnet({ max: [55, 2.0] }, { caps: { max_effort: 'max' } }));
  assert.equal(swap(open, 'X T3').row.effort, 'max', 'control: the same point under a higher cap');
});

test('a requires_explicit_flag model is taken only when named by explicitCapped', () => {
  const gated = () => model({ key: 'claude-fable-5-1', tier: 'F', measured: { low: [54, 2.0] }, caps: { max_effort: 'max', share_max: 0.02, requires_explicit_flag: true } });
  const reg = registry(opus(), gated());
  assert.equal(swap(reg, 'X T3'), null);
  assert.equal(swap(reg, 'X T3', { explicitCapped: 'claude-fable-5-1' }).row.model, 'claude-fable-5-1');
});

test('a deprecated model is skipped', () => {
  const deprecated = registry(opus(), sonnet({ xhigh: [52, 2.0] }, { lifecycle: { status: 'deprecated', successor: null } }));
  assert.equal(swap(deprecated, 'X T3'), null);
  assert.equal(swap(registry(opus(), sonnet({ xhigh: [52, 2.0] })), 'X T3').row.model, SONNET, 'control');
});

test('a model whose pair the matrix gives no seat on its ladder is skipped', () => {
  // `W T3` has no Claude seat (pair_policy no_seat names the claude ladder); `W T2` has one.
  const luna = model({ key: 'gpt-6-luna', provider: 'openai', ladder: 'codex', tier: 'W', levels: ['none', ...EFFORTS], measured: { medium: [30, 0.05], high: [36, 0.05] } });
  const cheapClaude = haiku({ xhigh: [40, 0.01] });
  const reg = registry(luna, cheapClaude);
  assert.ok(matrix.pair_policy['W T3'].no_seat.claude);
  assert.equal(swap(reg, 'W T3', { harness: null, mappedModel: 'gpt-6-luna' }), null);
  assert.equal(swap(reg, 'W T2', { harness: null, mappedModel: 'gpt-6-luna' }).row.model, HAIKU, 'control: W T2 resolves on the Claude ladder');
});

// ---------------------------------------------------------------------------
// 8. Determinism, no mutation
// ---------------------------------------------------------------------------

test('same input, same output; the input registry and the mapped row are not mutated', () => {
  const reg = R1();
  const before = JSON.stringify(reg);
  const mapped = mappedRow(reg, 'X T3');
  const mappedBefore = JSON.stringify(mapped);
  deepFreeze(reg);
  deepFreeze(mapped);
  const first = swap(reg, 'X T3', {}, mapped);
  const second = swap(reg, 'X T3', {}, mapped);
  assert.deepEqual(first, second);
  assert.ok(first, 'there is a swap to repeat');
  assert.equal(JSON.stringify(reg), before);
  assert.equal(JSON.stringify(mapped), mappedBefore);
});

// ---------------------------------------------------------------------------
// Task fit: equal score is not equal fit. DOWNWARD swaps only for bounded work.
//
// Judgment phases, sources: registries/learning.json advisor.decision_phases (plan, design, hypothesis, synthesis,
// analysis) plus every flow phase of registries/routing-matrix.json whose gate is a review or a challenge gate
// (risk_floor_review, independent_review, independent_challenge, fixes_landed) plus `challenge`.
// ---------------------------------------------------------------------------

const REVIEW_GATES = ['risk_floor_review', 'independent_review', 'independent_challenge', 'fixes_landed'];
const DECISION_PHASES = readJson('registries/learning.json').advisor.decision_phases;
const GATED_PHASES = Object.values(matrix.task_flows).flatMap((flow) => flow.phases).filter((phase) => REVIEW_GATES.includes(phase.gate)).map((phase) => phase.phase);
const JUDGMENT_PHASES = [...new Set([...DECISION_PHASES, ...GATED_PHASES, 'challenge'])];
const BOUNDED_PHASES = ['implementation', 'fix', 'tdd', 'regression_test', 'mechanical', 'change', 'verification'];

test('the judgment-phase list covers plan, design, hypothesis, analysis, synthesis, review, re_review and challenge', () => {
  for (const phase of ['plan', 'design', 'hypothesis', 'analysis', 'synthesis', 'review', 're_review', 'challenge']) assert.ok(JUDGMENT_PHASES.includes(phase), phase);
  for (const phase of BOUNDED_PHASES) assert.ok(!JUDGMENT_PHASES.includes(phase), `${phase} is a bounded phase`);
});

const HAIKU_FOR_OPUS = () => registry(haiku(), sonnet(), opus({ low: [28, 0.6], medium: [35, 0.98] }), fable());

test('haiku xhigh vs opus medium on a MODERATE implementation shard swaps', () => {
  assert.equal(keyOf(swap(HAIKU_FOR_OPUS(), 'X T2', { complexity: 'MODERATE', phase: 'implementation' })), `${HAIKU} xhigh 35@0.248`);
});

test('the same pair swaps on a SIMPLE shard, and with no phase given (not a judgment phase)', () => {
  assert.equal(swap(HAIKU_FOR_OPUS(), 'X T2', { complexity: 'SIMPLE' }).row.model, HAIKU);
  assert.equal(swap(HAIKU_FOR_OPUS(), 'X T2', { phase: null }).row.model, HAIKU);
  assert.equal(swap(HAIKU_FOR_OPUS(), 'X T2', { phase: undefined }).row.model, HAIKU);
});

test('the same pair stays on opus on COMPLEX and on CRITICAL complexity', () => {
  assert.equal(swap(HAIKU_FOR_OPUS(), 'X T2', { complexity: 'COMPLEX' }), null);
  assert.equal(swap(HAIKU_FOR_OPUS(), 'X T2', { complexity: 'CRITICAL' }), null);
});

for (const phase of JUDGMENT_PHASES) {
  test(`the same pair stays on opus in the ${phase} phase (judgment), even when bounded by complexity`, () => {
    assert.equal(swap(HAIKU_FOR_OPUS(), 'X T2', { complexity: 'MODERATE', phase }), null);
    assert.equal(swap(HAIKU_FOR_OPUS(), 'X T2', { complexity: 'SIMPLE', phase }), null);
  });
}

for (const phase of BOUNDED_PHASES) {
  test(`the same pair swaps in the ${phase} phase (bounded work)`, () => {
    assert.equal(swap(HAIKU_FOR_OPUS(), 'X T2', { complexity: 'MODERATE', phase }).row.model, HAIKU);
  });
}

const SONNET_FOR_OPUS = () => registry(opus(), sonnet({ low: [26, 0.51], xhigh: [52, 2.5] }));

test('sonnet replacing opus swaps on a MODERATE implementation shard and not on CRITICAL, COMPLEX or a judgment phase', () => {
  assert.equal(keyOf(swap(SONNET_FOR_OPUS(), 'X T3', { complexity: 'MODERATE', phase: 'implementation' })), `${SONNET} xhigh 52@2.5`);
  assert.equal(swap(SONNET_FOR_OPUS(), 'X T3', { complexity: 'CRITICAL' }), null, 'CRITICAL');
  assert.equal(swap(SONNET_FOR_OPUS(), 'X T3', { complexity: 'COMPLEX' }), null, 'COMPLEX');
  assert.equal(swap(SONNET_FOR_OPUS(), 'X T3', { complexity: 'MODERATE', phase: 'plan' }), null, 'plan');
});

test('an UPWARD swap needs no fit check: fable low replaces opus high on CRITICAL, COMPLEX and in a judgment phase', () => {
  for (const flags of [{ complexity: 'CRITICAL' }, { complexity: 'COMPLEX' }, { complexity: 'CRITICAL', phase: 'plan' }, { complexity: 'MODERATE', phase: 'review' }]) {
    assert.equal(keyOf(swap(R1(), 'X T3', flags)), `${FABLE} low 54@3.1`, JSON.stringify(flags));
  }
});

test('a SAME-tier swap needs no fit check: opus medium replaces opus high on CRITICAL and in a judgment phase', () => {
  const reg = registry(opus({ medium: [51, 2.0], high: [52, 3.46] }));
  for (const flags of [{ complexity: 'CRITICAL' }, { complexity: 'COMPLEX' }, { phase: 'plan' }]) {
    assert.equal(keyOf(swap(reg, 'X T3', flags)), `${OPUS} medium 51@2`, JSON.stringify(flags));
  }
});

test('a refused downward swap leaves the next cheapest same-or-higher tier seat in play', () => {
  const reg = registry(fable(), opus(), sonnet({ xhigh: [52, 2.5] }));
  assert.equal(keyOf(swap(reg, 'X T3', { complexity: 'MODERATE' })), `${SONNET} xhigh 52@2.5`, 'bounded: the cheapest wins');
  assert.equal(keyOf(swap(reg, 'X T3', { complexity: 'COMPLEX' })), `${FABLE} low 54@3.1`, 'COMPLEX: the cheaper sonnet is out, fable is not');
  assert.equal(keyOf(swap(reg, 'X T3', { complexity: 'MODERATE', phase: 'synthesis' })), `${FABLE} low 54@3.1`, 'judgment phase');
});

test('the W-tier rules stay on top of task fit: bounded work in a strict-risk area still keeps the mapped seat', () => {
  assert.equal(swap(HAIKU_FOR_OPUS(), 'X T2', { complexity: 'SIMPLE', phase: 'implementation', area: 'payments' }), null);
});

// ---------------------------------------------------------------------------
// 9. buildShardRouting
// ---------------------------------------------------------------------------

/** The mapped X T3 seat on a shard with no phase and no area: the `difficult_debug_review` default routing kind. */
const SHARD = { id: 'impl', kind: 'difficult_debug_review' };
const route = (shard, topModels, options = {}) => buildShardRouting(shard, { harness: 'claude', topModels, ...options });

test('a swapped seat reaches model_effective, effort_effective and est_usd_per_task; model_requested stays the matrix model', () => {
  const routing = route(SHARD, R1());
  // The requested seat is the matrix's: derived from the LIVE registry (lib/seats.mjs), where Opus 5.6 holds the X T3 seat; the scratch
  // registry of this file holds Opus 5.5 only, so the ranking decides the effective seat.
  assert.equal(routing.model_requested, 'claude-opus-5-6');
  assert.equal(routing.effort_requested, 'medium');
  assert.equal(routing.model_effective, FABLE);
  assert.equal(routing.effort_effective, 'low');
  assert.equal(routing.est_usd_per_task, 3.1);
  assert.equal(routing.pair, 'X T3');
  assert.equal(routing.blocked, null);
});

test('selection_reason and reason_trace say "equal-score" and give both seats\' score and cost', () => {
  const routing = route(SHARD, R1());
  assert.match(routing.selection_reason, /equal-score/);
  for (const pattern of [/\b52\b/, /3\.46/, /\b54\b/, /3\.1(0)?\b/]) assert.match(routing.selection_reason, pattern);
  assert.ok(routing.selection_reason.includes(OPUS) && routing.selection_reason.includes(FABLE), 'both seats are named');
  assert.ok(routing.reason_trace.some((line) => /equal-score/.test(line)));
});

test('scoreMargin off or false gives back the mapped seat', () => {
  for (const scoreMargin of ['off', false]) {
    const routing = route(SHARD, R1(), { scoreMargin });
    assert.equal(routing.model_effective, OPUS, `scoreMargin ${scoreMargin}`);
    assert.equal(routing.effort_effective, 'high', `scoreMargin ${scoreMargin}`);
    assert.equal(routing.est_usd_per_task, 3.46, `scoreMargin ${scoreMargin}`);
  }
});

test('scoreMargin is a number of points: 0 takes an exact tie (and anything above the bar), 4 reaches a point four below', () => {
  const tie = registry(opus(), sonnet({ xhigh: [52, 2.5] }));
  assert.equal(route(SHARD, tie, { scoreMargin: 0 }).model_effective, SONNET);
  assert.equal(route(SHARD, R1(), { scoreMargin: 0 }).model_effective, FABLE, 'fable low scores 54, above the bar of 52');
  // sonnet 48 @ $2.00 is cheaper than opus medium 48 @ $2.45, the other point that is four below the bar.
  const lower = registry(opus(), sonnet({ xhigh: [48, 2.0] }));
  assert.equal(route(SHARD, lower).model_effective, OPUS, 'default margin 2 does not reach 48');
  assert.equal(route(SHARD, lower, { scoreMargin: 4 }).model_effective, SONNET);
});

test('an implementation seat in a strict-risk area and its review seat are both swapped upward only', () => {
  // auth: implementation floor X T3, review floor X T4, independent review. R1 has a cheaper-sonnet and a cheaper-haiku
  // point at neither bar; the fable points are the only ones that qualify, on both seats.
  const routing = route({ id: 'auth-change', kind: 'difficult_debug_review', area: 'auth' }, R1());
  assert.equal(routing.independent_review, true);
  assert.equal(routing.model_effective, FABLE);
  assert.equal(routing.effort_effective, 'low');
  assert.equal(routing.review_floor, 'X T4');
  assert.equal(routing.review_model_effective, FABLE);
  assert.equal(routing.review_effort_effective, 'medium');
  assert.ok(routing.reason_trace.filter((line) => /equal-score/.test(line)).length >= 2, 'one trace line per swapped seat');
});

test('a W model is not chosen for a strict-risk shard even when it would score the same', () => {
  const reg = registry(haiku({ high: [52, 0.2] }), opus());
  const routing = route({ id: 'auth-change', kind: 'difficult_debug_review', area: 'auth' }, reg);
  assert.equal(routing.model_effective, OPUS);
});

// -- task fit through the shard (complexity and phase come from the shard) ------------------------------------------

/** An overscoring W model: it matches sonnet at both S T2 and S T3, so only the fit rule can keep it out. */
const OVERSCORING_HAIKU = () => registry(haiku({ high: [40, 0.16] }), sonnet(), opus(), fable());

test('a MODERATE BUG_FIX fix shard swaps sonnet for haiku; the same shard on COMPLEX keeps sonnet and says why', () => {
  const moderate = route({ id: 'fix', task_type: 'BUG_FIX', phase: 'fix', complexity: 'MODERATE' }, OVERSCORING_HAIKU());
  assert.equal(moderate.pair, 'S T2');
  assert.equal(moderate.model_effective, HAIKU);
  assert.equal(moderate.effort_effective, 'high');
  assert.equal(moderate.est_usd_per_task, 0.16);
  const complex = route({ id: 'fix', task_type: 'BUG_FIX', phase: 'fix', complexity: 'COMPLEX' }, OVERSCORING_HAIKU());
  assert.equal(complex.pair, 'S T3');
  assert.equal(complex.model_effective, SONNET);
  assert.equal(complex.effort_effective, 'high');
  assert.match(complex.selection_reason, /bounded|task fit/i);
});

test('a judgment phase keeps the mapped seat and names the fit reason (INCIDENT synthesis, opus held against a cheaper sonnet)', () => {
  const reg = registry(opus(), sonnet({ xhigh: [52, 2.5] }));
  const bounded = route(SHARD, reg);
  assert.equal(bounded.model_effective, SONNET, 'control: the same registry swaps on a bounded shard');
  const synthesis = route({ id: 'synth', task_type: 'INCIDENT', phase: 'synthesis' }, reg);
  assert.equal(synthesis.pair, 'X T3');
  assert.equal(synthesis.model_effective, OPUS);
  assert.match(synthesis.selection_reason, /bounded|task fit/i);
});

test('CRITICAL complexity keeps the mapped seat against a downward swap and still takes an upward one', () => {
  const downward = route({ ...SHARD, complexity: 'CRITICAL' }, registry(opus(), sonnet({ xhigh: [52, 2.5] })));
  assert.equal(downward.model_effective, OPUS);
  assert.match(downward.selection_reason, /bounded|task fit/i);
  const upward = route({ ...SHARD, complexity: 'CRITICAL' }, R1());
  assert.equal(upward.model_effective, FABLE);
  assert.equal(upward.effort_effective, 'low');
});

test('a complexity on the options (the flow level) reaches the fit rule when the shard names none', () => {
  const reg = registry(opus(), sonnet({ xhigh: [52, 2.5] }));
  assert.equal(route(SHARD, reg, { complexity: 'MODERATE' }).model_effective, SONNET);
  assert.equal(route(SHARD, reg, { complexity: 'COMPLEX' }).model_effective, OPUS);
});

// ---------------------------------------------------------------------------
// 10. estimateFlow uses the same swap
// ---------------------------------------------------------------------------

const flowOf = (complexity, options = {}) => estimateFlow('FEATURE', complexity, null, { harness: 'claude', topModels: R1(), ...options });

test('a --step-up seat takes no downward equal-score swap: the step is an explicit decision', () => {
  const plain = flowOf('MODERATE').phases.find((entry) => entry.phase === 'implementation');
  assert.equal(plain.model, HAIKU, 'without the step-up the cheaper lower tier still wins');
  const stepped = flowOf('MODERATE', { stepUp: true }).phases.find((entry) => entry.phase === 'implementation');
  assert.equal(stepped.tier, 'X', 'the step-up raised the seat');
  assert.ok([OPUS, FABLE].includes(stepped.model), `a stepped-up X seat stays X or higher, got ${stepped.model}`);
  assert.equal(router.seatEscalated({ stepped_up: true }), true);
  assert.equal(router.seatEscalated({ escalation: { degraded: false } }), true);
  assert.equal(router.seatEscalated({ escalation: { degraded: true } }), false);
  assert.equal(router.seatEscalated({}), false);
  const seat = router.classify({ task_type: 'FEATURE', phase: 'implementation', complexity: 'MODERATE', harness: 'claude', step_up: 1 });
  assert.equal(seat.stepped_up, true);
  assert.equal(router.classify({ task_type: 'FEATURE', phase: 'implementation', complexity: 'MODERATE', harness: 'claude' }).stepped_up, undefined);
});

test('a same-tier or upward cheaper swap still applies on a stepped-up seat', () => {
  // X T? after the step-up: a cheaper opus effort at the same score, and nothing cheaper below, still swaps.
  const reg = registry(haiku(), sonnet(), opus({ low: [40, 0.5], medium: [41, 0.6], high: [41, 0.9], xhigh: [57, 6.05] }), fable());
  const stepped = estimateFlow('FEATURE', 'MODERATE', null, { harness: 'claude', topModels: reg, stepUp: true }).phases.find((entry) => entry.phase === 'implementation');
  assert.equal(stepped.tier, 'X');
  assert.equal(stepped.model, OPUS);
  assert.equal(stepped.effort, 'low', 'the cheaper same-tier effort within the margin takes the seat');
  assert.equal(stepped.swapped_from?.effort, 'medium');
});

test('estimateFlow prices the swapped seat: a MODERATE FEATURE implementation phase is haiku high at $0.16, not sonnet medium', () => {
  const phase = flowOf('MODERATE').phases.find((entry) => entry.phase === 'implementation');
  assert.equal(phase.model, HAIKU);
  assert.equal(phase.effort, 'high');
  assert.equal(phase.est_usd_per_task, 0.16);
  const off = flowOf('MODERATE', { scoreMargin: 'off' }).phases.find((entry) => entry.phase === 'implementation');
  assert.equal(off.model, SONNET);
  assert.equal(off.est_usd_per_task, 0.78);
  assert.ok(flowOf('MODERATE').est_total_usd < flowOf('MODERATE', { scoreMargin: 'off' }).est_total_usd);
});

test('estimateFlow applies the same task fit: on a COMPLEX flow the downward swap is refused', () => {
  // A COMPLEX dispatch raises the implementation seat to S T3 (1.12.23 C7a: the flow prices what dispatch prints), and the
  // task fit keeps Sonnet on it: no swap down to Haiku.
  const phase = flowOf('COMPLEX').phases.find((entry) => entry.phase === 'implementation');
  assert.equal(phase.pair, 'S T3');
  assert.equal(phase.model, SONNET);
  assert.equal(phase.effort, 'high');
  assert.equal(phase.est_usd_per_task, 1.64);
});

for (const complexity of ['MODERATE', 'COMPLEX']) {
  test(`estimateFlow and buildShardRouting agree on every FEATURE phase at ${complexity} complexity`, () => {
    const flow = flowOf(complexity);
    for (const phase of flow.phases) {
      // The flow prices each phase at the flow's complexity, and so does the plan: the complexity is the flow's (passed as
      // the routing option, never on the shard), and buildShardRouting raises the phase's pair by it as estimateFlow does.
      // A review phase takes a model other than the writer's: the dispatch is told who wrote, as the flow knows.
      const writerModel = flow.phases.find((entry) => entry.phase === 'implementation').model;
      const writerEffort = flow.phases.find((entry) => entry.phase === 'implementation').effort ?? null;
      const routing = buildShardRouting({ id: phase.phase, task_type: 'FEATURE', phase: phase.phase, ...(phase.roles.every((role) => role === 'code-reviewer') ? { role: 'code-reviewer' } : {}) }, { harness: 'claude', topModels: R1(), complexity, writerModel, writerEffort });
      assert.equal(routing.model_effective, phase.model, `${phase.phase} model`);
      assert.equal(routing.effort_effective, phase.effort, `${phase.phase} effort`);
      assert.equal(routing.est_usd_per_task, phase.est_usd_per_task, `${phase.phase} cost`);
    }
    // Agreement is not enough (both could ignore the registry): the implementation phase is priced from the fixture.
    const implementation = flow.phases.find((entry) => entry.phase === 'implementation');
    assert.equal(implementation.est_usd_per_task, complexity === 'MODERATE' ? 0.16 : 1.64);
  });
}

// ---------------------------------------------------------------------------
// 11. The CLI flag
// ---------------------------------------------------------------------------

const route_cli = (...args) => spawnSync(process.execPath, [bin('route.mjs'), '--task', 'FEATURE', '--phase', 'implementation', '--harness', 'claude', ...args], { encoding: 'utf8' });

for (const value of ['off', '0', '2', '3']) {
  test(`route.mjs accepts --score-margin ${value} and names the equal-score outcome (a swap, or none)`, () => {
    const result = route_cli('--score-margin', value);
    assert.equal(result.status, 0, result.stderr);
    assert.doesNotMatch(result.stderr, /Unknown option/);
    assert.match(result.stdout, /equal-score/i);
  });
}

test('route.mjs --json carries the equal-score outcome', () => {
  const result = route_cli('--score-margin', 'off', '--json');
  assert.equal(result.status, 0, result.stderr);
  assert.match(JSON.stringify(JSON.parse(result.stdout)), /equal.?score/i);
});

test('route.mjs --flow accepts --score-margin', () => {
  const result = spawnSync(process.execPath, [bin('route.mjs'), '--task', 'FEATURE', '--flow', '--harness', 'claude', '--score-margin', 'off'], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  assert.doesNotMatch(result.stderr, /Unknown option/);
});

test('route.mjs refuses a --score-margin that is neither a number nor off', () => {
  const result = route_cli('--score-margin', 'banana');
  assert.equal(result.status, 1);
  assert.match(result.stderr, /score-margin/i);
  assert.doesNotMatch(result.stderr, /Unknown option/, 'the flag exists; its value is what is refused');
});

for (const value of ['off', '0', '3']) {
  test(`dispatch --dry-run accepts --score-margin ${value} and its brief names the equal-score outcome`, async (t) => {
    const f = await fixture(t);
    const out = f.dispatch(['--task-type', 'FEATURE', '--phase', 'implementation', '--area', 'none', '--score-margin', value]);
    assert.equal(out.status, 0, out.stderr);
    assert.doesNotMatch(out.stderr, /Unknown option/);
    assert.match(out.stdout, /equal-score/i);
  });
}
