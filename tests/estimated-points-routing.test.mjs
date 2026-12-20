// Estimated points in routing (release 1.12.23), RED-phase spec, router level.
//
// A model entry of models/top-models.json may carry, next to `measured`, an `estimated` map: points the registry had on
// AA v4.3.2 and the benchmark no longer publishes on v5.0.2, estimated through bridge models (see
// tests/models/aa-bridge-estimates.test.mjs for the data contract):
//   estimated[effort] = { score, usd_per_task, method: "cross-version-bridge", from_version, to_version,
//                         bridges: [keys], bridge_count, spread: { score_min, score_max } }
//
// Router contract pinned here (lib/router.mjs, lib/dispatch-contract.mjs):
//   rankModels      a (model, effort) with no measured score but an estimate is a usable seat on a NON-critical seat. Its row
//                   carries score and est_usd_per_task from the estimate, `estimated: true`, and a cap_notes line that has
//                   the word "estimated" and every bridge key. It ranks by that cost like a measured point. A measured row
//                   has no `estimated: true`.
//   hasMeasuredPoint  ignores `estimated`; and an ESTIMATED ROW is unmeasured per row on a critical seat even when the model has
//                   measured points elsewhere (E7b-E7e). A model whose only points are estimated is unmeasured for a critical seat (review
//                   seat, independent review, T4/T5): measured models rank ahead of it, applySuccession's unmeasured rules
//                   apply to it, and its row says so.
//   dominance       an estimated point never dominates another row.
//   equalScoreSwap  an estimated candidate point may be chosen only on a non-critical seat, and the reason has "estimated"; on
//                   a critical seat it is never chosen. An estimated MAPPED seat still gives a bar; the reason says the bar
//                   is estimated.
//   cheapestThinkingFor ignores estimated points (as candidates and as the baseline).
//   buildShardRouting  an estimated seat puts the estimate in est_usd_per_task and a `reason_trace` line with "estimated" and
//                   the bridge keys. The 13 routing fields are unchanged; no new field.
//   estimateFlow    a phase seated on an estimated point carries `estimated: true`; it counts as NOT measured in the cost
//                   summary (est_total_partial true, the total and the mean over the measured dispatches only).
//
// Every registry is a small synthetic one (the shape of models/top-models.json entries), with the real keys of the Claude
// ladder because the routing matrix names them. Test names start with `E1:` ..
import './state-preload.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';

import * as router from '../lib/router.mjs';
import { buildShardRouting, SHARD_ROUTING_FIELDS } from '../lib/dispatch-contract.mjs';
import { withCtx } from './review-seat-fixtures.mjs';

const { rankModels, admittedModels, estimateFlow, cheapestThinkingFor } = router;

// ---------------------------------------------------------------------------
// Fixture builders
// ---------------------------------------------------------------------------

const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
const BRIDGES = ['bridge-alpha-1', 'bridge-beta-2'];

/** An `estimated` entry of the registry shape. */
const estimate = (score, usd, bridges = BRIDGES) => ({
  score,
  usd_per_task: usd,
  method: 'cross-version-bridge',
  from_version: 'v4.3.2',
  to_version: 'v5.0.2',
  bridges: [...bridges],
  bridge_count: bridges.length,
  spread: { score_min: score - 1, score_max: score + 1 },
});

/**
 * A registry model of the shape models/top-models.json entries have. `measured` and `estimated` are { effort: [score, usd] }.
 * By default an estimated effort keeps a null point in `measured` (the shape the real data has for most models);
 * `sparse: true` leaves the effort out of `measured` altogether (the real shape of claude-fable-5).
 */
function model({ key, provider = 'anthropic', ladder = 'claude', admission = 'incumbent', tier, eligible = null, levels = EFFORTS, measured = {}, estimated = {}, sparse = false, caps = {}, price = [1, 5], supersedes = null, bridges = BRIDGES }) {
  const points = {};
  for (const effort of levels) points[effort] = { score: null, usd_per_task: null };
  if (sparse) for (const effort of Object.keys(estimated)) delete points[effort];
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
    thinking: { control: 'effort', levels, always_on: false },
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
  if (Object.keys(estimated).length > 0) {
    entry.estimated = {};
    for (const effort of EFFORTS) if (estimated[effort]) entry.estimated[effort] = estimate(estimated[effort][0], estimated[effort][1], bridges);
  }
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

/** Move the given efforts of a measured table into an estimated table: { measured, estimated }. */
function moved(table, ...efforts) {
  const measured = { ...table };
  const estimated = {};
  for (const effort of efforts) { estimated[effort] = measured[effort]; delete measured[effort]; }
  return { measured, estimated };
}

const haiku = (extra = {}) => model({ key: HAIKU, tier: 'W', measured: BASE.haiku, ...extra });
const sonnet = (extra = {}) => model({ key: SONNET, tier: 'S', measured: BASE.sonnet, ...extra });
const opus = (extra = {}) => model({ key: OPUS, tier: 'X', measured: BASE.opus, caps: { max_effort: 'xhigh' }, ...extra });
const fable = (extra = {}) => model({ key: FABLE, tier: 'F', measured: BASE.fable, ...extra });
const registry = (...models) => ({ schema_version: 1, models: [...models].sort((a, b) => a.key.localeCompare(b.key)) });
const R1 = () => registry(haiku(), sonnet(), opus(), fable());

/** R1 with some efforts of one model turned into estimated points (same figures). */
function withEstimated(which, ...efforts) {
  const builders = { haiku, sonnet, opus, fable };
  const base = { haiku: BASE.haiku, sonnet: BASE.sonnet, opus: BASE.opus, fable: BASE.fable }[which];
  const { measured, estimated } = moved(base, ...efforts);
  const swapped = builders[which]({ measured, estimated });
  const others = Object.fromEntries(Object.entries({ haiku: haiku(), sonnet: sonnet(), opus: opus(), fable: fable() }).filter(([name]) => name !== which));
  return registry(...Object.values({ ...others, [which]: swapped }));
}

const rows = (topModels, pair, options = {}) => admittedModels(rankModels({ pair, topModels, harness: 'claude', ...options }));
const rowFor = (list, key, effort = null) => list.find((row) => row.model === key && (effort === null || row.effort === effort));
const textOf = (row) => (row.cap_notes ?? []).join(' | ');
const mentionsBridges = (text) => BRIDGES.every((bridge) => text.includes(bridge));

/** equalScoreSwap on the mapped row of a pair, the defaults every test shares: Claude harness, a writing seat, a bounded implementation shard. */
function swap(topModels, pair, overrides = {}) {
  const { complexity = 'MODERATE', phase = 'implementation', seat = 'write', independentReview = false, ...rest } = overrides;
  const mapped = rows(topModels, pair, { reviewSeat: seat === 'review', independentReview })[0];
  assert.ok(mapped, `the fixture maps no admitted row for ${pair}`);
  return router.equalScoreSwap(mapped, withCtx({ pair, topModels, harness: 'claude', seat, reviewSeat: seat === 'review', independentReview, complexity, phase, ...rest }));
}
const keyOf = (result) => (result ? `${result.row.model} ${result.row.effort} ${result.row.score}@${result.row.est_usd_per_task}` : null);

// ---------------------------------------------------------------------------
// rankModels: an estimated point is a usable seat on a non-critical seat
// ---------------------------------------------------------------------------

test('E1: an estimated point seats a non-critical pair: the row carries the estimate\'s score and cost and `estimated: true`', () => {
  const reg = withEstimated('opus', 'high');
  const row = rows(reg, 'X T3')[0];
  assert.equal(row.model, OPUS);
  assert.equal(row.effort, 'high');
  assert.equal(row.score, 52);
  assert.equal(row.est_usd_per_task, 3.46);
  assert.equal(row.estimated, true);
});

test('E2: the row says it is estimated and names every bridge model in cap_notes', () => {
  const row = rows(withEstimated('opus', 'high'), 'X T3')[0];
  const notes = textOf(row);
  assert.match(notes, /estimated/i);
  assert.ok(mentionsBridges(notes), `cap_notes must name ${BRIDGES.join(' and ')}: ${notes}`);
});

test('E3: the same holds when the effort is absent from `measured` (the sparse shape claude-fable-5 has)', () => {
  const { measured, estimated } = moved(BASE.opus, 'high');
  const reg = registry(haiku(), sonnet(), opus({ measured, estimated, sparse: true }), fable());
  assert.equal(reg.models.find((entry) => entry.key === OPUS).measured.high, undefined);
  const row = rows(reg, 'X T3')[0];
  assert.equal(row.effort, 'high');
  assert.equal(row.score, 52);
  assert.equal(row.est_usd_per_task, 3.46);
  assert.equal(row.estimated, true);
});

test('E4: an estimated point ranks by its cost exactly like a measured point', () => {
  // Two models seat S T2 (sonnet, and opus listed S-eligible); both at `medium`. The cheaper one comes first, estimated or not.
  const ranked = (usd) => {
    const { measured } = moved(BASE.sonnet, 'medium');
    return rows(registry(sonnet({ measured, estimated: { medium: [31, usd] } }), opus({ eligible: ['S', 'X'] })), 'S T2');
  };
  const cheaper = ranked(0.5);
  assert.deepEqual(cheaper.map((row) => row.model), [SONNET, OPUS], 'estimated $0.50 is below opus medium $2.45');
  assert.equal(cheaper[0].estimated, true);
  assert.equal(cheaper[0].est_usd_per_task, 0.5);
  assert.deepEqual(ranked(3.0).map((row) => row.model), [OPUS, SONNET], 'estimated $3.00 is above opus medium $2.45');
});

test('E5: a measured row is not flagged estimated and carries no estimated note; the estimated twin is', () => {
  const measured = rows(R1(), 'X T3')[0];
  assert.notEqual(measured.estimated, true);
  assert.doesNotMatch(textOf(measured), /estimated/i);
  const twin = rows(withEstimated('opus', 'high'), 'X T3')[0];
  assert.equal(twin.estimated, true, 'control: the same seat as an estimate is flagged');
  assert.equal(twin.score, measured.score);
  assert.equal(twin.est_usd_per_task, measured.est_usd_per_task);
});

test('E6: an estimate with no cost keeps its score, has no cost, and is flagged', () => {
  const { measured } = moved(BASE.sonnet, 'medium');
  const noCost = registry(haiku(), model({ key: SONNET, tier: 'S', measured, estimated: { medium: [31, null] } }), opus(), fable());
  const row = rowFor(rows(noCost, 'S T2'), SONNET, 'medium');
  assert.equal(row.estimated, true);
  assert.equal(row.score, 31);
  assert.equal(row.est_usd_per_task, null);
});

// ---------------------------------------------------------------------------
// hasMeasuredPoint ignores `estimated`: critical seats
// ---------------------------------------------------------------------------

/** Opus holds only estimated points (cheaper than fable's measured ones), fable is measured; both are eligible for X. */
function estimatedOnlyOpusAndMeasuredFable() {
  const { estimated } = moved(BASE.opus, 'low', 'medium', 'high', 'xhigh', 'max');
  return registry(
    model({ key: OPUS, tier: 'X', estimated, caps: { max_effort: 'xhigh' } }),
    fable({ eligible: ['F', 'X'] }),
  );
}

for (const [name, pair, options] of [
  ['a review seat', 'X T3', { reviewSeat: true }],
  ['an independent reviewer', 'X T3', { independentReview: true }],
  ['a T4 seat', 'X T4', {}],
]) {
  test(`E7: on ${name} a measured model ranks ahead of a cheaper model that has only estimated points, and the row says it is unmeasured`, () => {
    const ranked = rows(estimatedOnlyOpusAndMeasuredFable(), pair, options);
    const estimatedRow = rowFor(ranked, OPUS);
    assert.ok(estimatedRow, 'the estimated-only model is still listed, as the alternative');
    assert.equal(estimatedRow.estimated, true, 'its row is the estimated point');
    assert.ok(estimatedRow.est_usd_per_task < rowFor(ranked, FABLE).est_usd_per_task, 'precondition: the estimated seat is the cheaper one');
    assert.equal(ranked[0].model, FABLE, 'measured first, whatever the cost');
    assert.match(textOf(estimatedRow), /unmeasured/);
  });
}

// A partly measured model (the real shape of claude-opus-5): measured at `max`, estimated at low..xhigh. On a critical seat
// an ESTIMATED ROW is unmeasured per row, even though the model has a measured point elsewhere.
function partlyMeasuredSonnetAndMeasuredFable() {
  const { measured, estimated } = moved(BASE.sonnet, 'low', 'medium', 'high', 'xhigh');
  return registry(
    model({ key: SONNET, tier: 'S', measured, estimated }),
    fable({ eligible: ['F', 'S'] }),
  );
}

for (const [name, pair, options] of [
  ['a review seat', 'S T3', { reviewSeat: true }],
  ['an independent reviewer', 'S T3', { independentReview: true }],
  ['a T4 seat', 'S T4', {}],
]) {
  test(`E7b: on ${name} the estimated row of a partly measured model ranks behind another model's measured row and is marked unmeasured`, () => {
    const ranked = rows(partlyMeasuredSonnetAndMeasuredFable(), pair, options);
    const estimatedRow = rowFor(ranked, SONNET);
    assert.ok(estimatedRow, 'the row is still listed, as the alternative');
    assert.equal(estimatedRow.estimated, true);
    assert.ok(estimatedRow.est_usd_per_task < rowFor(ranked, FABLE).est_usd_per_task, 'precondition: the estimated seat is the cheaper one');
    assert.equal(ranked[0].model, FABLE, 'the measured row of the other model comes first');
    assert.notEqual(ranked[0].estimated, true);
    assert.match(textOf(estimatedRow), /unmeasured/);
  });
}

test('E7c: the measured `max` row of that partly measured model is still a measured row on a critical seat (T5), no unmeasured note, and it ranks by cost', () => {
  const ranked = rows(partlyMeasuredSonnetAndMeasuredFable(), 'S T5');
  const maxRow = rowFor(ranked, SONNET, 'max');
  assert.ok(maxRow, 'precondition: the S T5 seat resolves to the measured max point');
  assert.equal(maxRow.score, 55);
  assert.notEqual(maxRow.estimated, true);
  assert.doesNotMatch(textOf(maxRow), /unmeasured|estimated/i);
  assert.equal(ranked[0].model, SONNET, 'measured and cheaper than fable max: it keeps the seat');
});

test('E7d: with no other measured model, the estimated row of a partly measured model is seated on a critical seat as the only option and says so', () => {
  const { measured, estimated } = moved(BASE.sonnet, 'low', 'medium', 'high', 'xhigh');
  const reg = registry(model({ key: SONNET, tier: 'S', measured, estimated }));
  const row = rows(reg, 'S T3', { reviewSeat: true })[0];
  assert.equal(row.model, SONNET);
  assert.equal(row.effort, 'high');
  assert.equal(row.estimated, true);
  assert.match(textOf(row), /unmeasured/);
  assert.match(textOf(row), /no measured model is available/);
});

test('E7e: on a non-critical seat the same estimated row ranks by cost, ahead of the dearer measured one', () => {
  const ranked = rows(partlyMeasuredSonnetAndMeasuredFable(), 'S T3');
  assert.equal(ranked[0].model, SONNET);
  assert.equal(ranked[0].estimated, true);
});

test('E8: on a non-critical seat the same estimated-only model is the cheaper seat and ranks first', () => {
  const ranked = rows(estimatedOnlyOpusAndMeasuredFable(), 'X T3');
  assert.equal(ranked[0].model, OPUS);
  assert.equal(ranked[0].estimated, true);
});

test('E9: with no measured model available a critical seat is still seated on the estimated one, and the row says why', () => {
  const { estimated } = moved(BASE.opus, 'low', 'medium', 'high', 'xhigh', 'max');
  const reg = registry(model({ key: OPUS, tier: 'X', estimated, caps: { max_effort: 'xhigh' } }));
  const row = rows(reg, 'X T3', { reviewSeat: true })[0];
  assert.equal(row.model, OPUS);
  assert.equal(row.estimated, true);
  assert.match(textOf(row), /no measured model is available/);
});

test('E10: a critical seat never promotes an estimated-only successor above its measured predecessor', () => {
  const { estimated } = moved(BASE.opus, 'low', 'medium', 'high', 'xhigh', 'max');
  const successor = model({ key: 'claude-opus-5-6', tier: 'X', estimated, supersedes: OPUS, price: [0.5, 2.5], caps: { max_effort: 'xhigh' } });
  const reg = registry(opus(), successor);
  const ranked = rows(reg, 'X T3', { reviewSeat: true });
  assert.deepEqual(ranked.map((row) => row.model), [OPUS, 'claude-opus-5-6']);
  assert.equal(rowFor(ranked, 'claude-opus-5-6').estimated, true);
  assert.match(textOf(rowFor(ranked, 'claude-opus-5-6')), /unmeasured/);
});

// ---------------------------------------------------------------------------
// Dominance never uses an estimated point
// ---------------------------------------------------------------------------

test('E11: an estimated point never dominates a measured row, a measured point still does', () => {
  // haiku high at 60 / $0.10 beats opus high 52 / $3.46 on both axes. Fable is left out: its measured low 54 / $3.10 would dominate opus high anyway.
  const dominator = (kind) => {
    const point = { high: [60, 0.1] };
    return kind === 'estimated'
      ? haiku({ measured: { ...BASE.haiku, high: [null, null] }, estimated: point })
      : haiku({ measured: { ...BASE.haiku, ...point } });
  };
  const estimatedDominator = registry(dominator('estimated'), sonnet(), opus());
  assert.equal(estimatedDominator.models.find((entry) => entry.key === HAIKU).estimated.high.score, 60, 'precondition: the fixture holds the estimate');
  const survivor = rows(estimatedDominator, 'X T3')[0];
  assert.equal(survivor.model, OPUS);
  assert.equal(survivor.dominated, false, 'an estimate cannot make a measured seat dominated');
  const measuredDominator = registry(dominator('measured'), sonnet(), opus());
  assert.equal(rows(measuredDominator, 'X T3')[0].dominated, true, 'control: the same point, measured, does');
});

// ---------------------------------------------------------------------------
// equalScoreSwap
// ---------------------------------------------------------------------------

test('E12: an estimated candidate point is chosen on a non-critical seat and the reason says it is estimated', () => {
  // Fable low 54 @ $3.10 replaces opus high 52 @ $3.46 (the measured rule); here that fable point is an estimate.
  const reg = withEstimated('fable', 'low');
  const result = swap(reg, 'X T3');
  assert.ok(result, 'the estimated fable low point is within the margin and cheaper');
  assert.equal(keyOf(result), `${FABLE} low 54@3.1`);
  assert.equal(result.row.estimated, true);
  assert.match(result.reason, /estimated/i);
  assert.ok(mentionsBridges(result.reason), `the reason names the bridges: ${result.reason}`);
});

test('E13: a critical seat never takes an estimated candidate; the next measured qualifier is in play', () => {
  // Mapped opus high 52 @ 3.46. Cheapest qualifier is fable low (an estimate, 54 @ 3.00); opus medium 51 @ 3.20 is measured.
  const { measured } = moved(BASE.fable, 'low');
  const reg = registry(
    haiku(), sonnet(),
    opus({ measured: { ...BASE.opus, medium: [51, 3.2] } }),
    model({ key: FABLE, tier: 'F', measured, estimated: { low: [54, 3.0] } }),
  );
  assert.equal(keyOf(swap(reg, 'X T3')), `${FABLE} low 54@3`, 'precondition: a non-critical seat takes the estimate');
  for (const flags of [{ seat: 'review' }, { independentReview: true }]) {
    assert.equal(keyOf(swap(reg, 'X T3', flags)), `${OPUS} medium 51@3.2`, JSON.stringify(flags));
  }
});

test('E14: the T4 seat never takes an estimated candidate either', () => {
  // X T4 maps opus xhigh 57 @ 6.05. Fable low is an estimate at 57 @ 3.00; fable medium 56 @ 3.80 is measured and qualifies.
  const { measured, estimated } = moved(BASE.fable, 'low');
  const reg = registry(haiku(), sonnet(), opus(), model({ key: FABLE, tier: 'F', measured, estimated: { low: [57, 3.0] } }));
  assert.equal(keyOf(swap(reg, 'X T4')), `${FABLE} medium 56@3.8`);
  assert.deepEqual(Object.keys(estimated), ['low']);
});

test('E15: an estimated MAPPED seat still gives a bar, and the reason says the bar is estimated', () => {
  // Opus high is only an estimate (52 @ 3.46); fable low is measured (54 @ 3.10) and within the margin.
  const reg = withEstimated('opus', 'high');
  const mapped = rows(reg, 'X T3')[0];
  assert.equal(mapped.estimated, true, 'precondition: the mapped seat is the estimate');
  const decision = router.equalScoreDecision(mapped, withCtx({ pair: 'X T3', topModels: reg, harness: 'claude', seat: 'write', complexity: 'MODERATE', phase: 'implementation' }));
  assert.equal(decision.outcome, 'swap', decision.reason);
  assert.equal(decision.bar, 52);
  assert.equal(decision.swap.row.model, FABLE);
  assert.match(decision.reason, /estimated/i);
  assert.match(decision.reason, /bar/i);
  assert.equal(router.equalScoreSwap(mapped, withCtx({ pair: 'X T3', topModels: reg, harness: 'claude', seat: 'write', complexity: 'MODERATE', phase: 'implementation' })).bar, 52);
});

test('E16: an estimate with no cost is never a swap candidate', () => {
  const { measured } = moved(BASE.fable, 'low');
  const reg = registry(haiku(), sonnet(), opus(), model({ key: FABLE, tier: 'F', measured, estimated: { low: [54, null] } }));
  assert.equal(keyOf(swap(reg, 'X T3')), null);
});

// ---------------------------------------------------------------------------
// cheapestThinkingFor
// ---------------------------------------------------------------------------

test('E17: cheapestThinkingFor ignores estimated points, as candidates and as the baseline', () => {
  const estimatedTwin = registry(
    haiku({ ...moved(BASE.haiku, 'high') }),
    sonnet(),
    opus({ ...moved(BASE.opus, 'high') }),
    fable(),
  );
  assert.ok(estimatedTwin.models.some((entry) => entry.estimated), 'precondition: the twin carries estimated points');
  const strip = (reg) => ({ ...reg, models: reg.models.map(({ estimated, ...rest }) => rest) });
  for (const pair of ['X T3', 'S T2', 'W T2']) {
    assert.deepEqual(cheapestThinkingFor(pair, { topModels: estimatedTwin, harness: 'claude' }), cheapestThinkingFor(pair, { topModels: strip(estimatedTwin), harness: 'claude' }), pair);
  }
});

test('E18: an estimated point that would be the cheapest qualifier is not returned by cheapestThinkingFor', () => {
  // A very cheap, high-scoring estimated sonnet point; the answer must stay on measured points.
  const { measured } = moved(BASE.sonnet, 'xhigh');
  const reg = registry(haiku(), model({ key: SONNET, tier: 'S', measured, estimated: { xhigh: [90, 0.01] } }), opus(), fable());
  const pick = cheapestThinkingFor('X T3', { topModels: reg, harness: 'claude' });
  assert.ok(pick, 'a measured pick exists');
  assert.ok(!(pick.model === SONNET && pick.effort === 'xhigh'), `returned the estimated point ${pick.model} ${pick.effort}`);
  assert.notEqual(pick.score, 90);
});

// ---------------------------------------------------------------------------
// buildShardRouting
// ---------------------------------------------------------------------------

const SHARD = { id: 'impl', kind: 'difficult_debug_review' };
const route = (topModels, options = {}, shard = SHARD) => buildShardRouting(shard, { harness: 'claude', topModels, ...options });

test('E19: a shard seated on an estimated point carries the estimate in est_usd_per_task and says so in reason_trace with the bridge keys', () => {
  const routing = route(withEstimated('opus', 'high'), { scoreMargin: 'off' });
  assert.equal(routing.model_effective, OPUS);
  assert.equal(routing.effort_effective, 'high');
  assert.equal(routing.est_usd_per_task, 3.46);
  const line = routing.reason_trace.find((entry) => /estimated/i.test(entry) && mentionsBridges(entry));
  assert.ok(line, `no reason_trace line has "estimated" and ${BRIDGES.join(' and ')}: ${JSON.stringify(routing.reason_trace)}`);
  assert.match(routing.selection_reason, /estimated/i);
});

test('E21: the seat says it is an estimated point with a structural flag, and the flag is what the flow ledger reads', () => {
  const estimated = route(withEstimated('opus', 'high'), { scoreMargin: 'off' });
  assert.equal(estimated.seated_on_estimate, true);
  const measured = route(R1(), { scoreMargin: 'off' });
  assert.equal(measured.seated_on_estimate, false);
  // The flag is read, not the trace: a trace line worded the same way does not make a measured seat an estimate.
  const reworded = { ...measured, reason_trace: [...measured.reason_trace, 'estimated point: looks like one'] };
  assert.equal(reworded.seated_on_estimate, false, 'the ledger keys on the flag, not on wording');
  assert.equal(SHARD_ROUTING_FIELDS.length, 13, 'the flag sits beside the thirteen fields, which stay as they are');
  assert.ok(!SHARD_ROUTING_FIELDS.includes('seated_on_estimate'));
});

test('E20: the same shard on a measured point has no "estimated" in its trace (control)', () => {
  const routing = route(R1(), { scoreMargin: 'off' });
  assert.equal(routing.est_usd_per_task, 3.46);
  assert.ok(!routing.reason_trace.some((entry) => /estimated/i.test(entry)), JSON.stringify(routing.reason_trace));
});

test('E21: the 13 routing fields stay as they are and an estimated seat adds only usd_estimated: true', () => {
  assert.equal(SHARD_ROUTING_FIELDS.length, 13);
  const measured = route(R1(), { scoreMargin: 'off' });
  const estimated = route(withEstimated('opus', 'high'), { scoreMargin: 'off' });
  // Changed by the owner decision of 20 Dec (a bridged point's cost counts as estimated everywhere): the bridged seat's
  // $/task carries `usd_estimated: true` right after est_usd_per_task (lib/cost-figure.mjs costFields); nothing else is added.
  const keys = Object.keys(measured);
  keys.splice(keys.indexOf('est_usd_per_task') + 1, 0, 'usd_estimated');
  assert.equal('usd_estimated' in measured, false, 'precondition: the measured seat carries no flag');
  assert.deepEqual(Object.keys(estimated), keys, 'the same keys in the same order, plus usd_estimated');
  assert.equal(estimated.usd_estimated, true);
  for (const field of SHARD_ROUTING_FIELDS) assert.ok(field in estimated, field);
  assert.equal(estimated.model_effective, OPUS, 'precondition: the estimated seat is the one routed');
  assert.equal(estimated.est_usd_per_task, 3.46);
});

test('E22: an equal-score swap onto an estimated point reaches the routing and its trace says estimated', () => {
  const routing = route(withEstimated('fable', 'low'));
  assert.equal(routing.model_effective, FABLE);
  assert.equal(routing.effort_effective, 'low');
  assert.equal(routing.est_usd_per_task, 3.1);
  const line = routing.reason_trace.find((entry) => /equal-score/.test(entry) && /estimated/i.test(entry));
  assert.ok(line, JSON.stringify(routing.reason_trace));
});

test('E23: a strict-risk shard (independent review) is never swapped onto an estimated point', () => {
  const routing = route(withEstimated('fable', 'low'), {}, { id: 'auth-change', kind: 'difficult_debug_review', area: 'auth' });
  assert.equal(routing.independent_review, true);
  assert.ok(!(routing.model_effective === FABLE && routing.effort_effective === 'low'), 'fable low is an estimate');
});

// ---------------------------------------------------------------------------
// estimateFlow
// ---------------------------------------------------------------------------

const flow = (topModels, options = {}) => estimateFlow('FEATURE', 'MODERATE', null, { harness: 'claude', topModels, scoreMargin: 'off', ...options });

test('E24: phases seated on an estimated point are flagged and are not counted as measured', () => {
  const measuredFlow = flow(R1());
  const estimatedFlow = flow(withEstimated('sonnet', 'medium'));
  const flagged = estimatedFlow.phases.filter((phase) => phase.estimated === true);
  assert.deepEqual(flagged.map((phase) => phase.phase), ['tdd', 'implementation'], 'the two S T2 phases');
  for (const phase of flagged) {
    assert.equal(phase.model, SONNET);
    assert.equal(phase.est_usd_per_task, 0.78, 'the estimate is shown');
  }
  for (const phase of estimatedFlow.phases.filter((entry) => entry.estimated !== true)) assert.notEqual(phase.estimated, true);
  assert.equal(measuredFlow.est_total_partial, false, 'precondition: the measured twin is complete');
  const estimatedDispatches = flagged.reduce((sum, phase) => sum + phase.dispatches, 0);
  assert.equal(estimatedFlow.measured_dispatches, measuredFlow.measured_dispatches - estimatedDispatches);
  assert.equal(estimatedFlow.est_total_partial, true);
});

test('E25: the total and the mean cover the measured dispatches only', () => {
  const measuredFlow = flow(R1());
  const estimatedFlow = flow(withEstimated('sonnet', 'medium'));
  const estimatedSum = estimatedFlow.phases.filter((phase) => phase.estimated === true).reduce((sum, phase) => sum + phase.est_usd_per_task * phase.dispatches, 0);
  assert.ok(estimatedSum > 0, 'precondition: some phase is estimated');
  const total = Number((measuredFlow.est_total_usd - estimatedSum).toFixed(4));
  assert.equal(estimatedFlow.est_total_usd, total);
  assert.equal(estimatedFlow.mean_usd_per_task, Number((total / estimatedFlow.measured_dispatches).toFixed(4)));
  assert.ok(estimatedFlow.warnings.some((warning) => /cost band not evaluated/.test(warning)), JSON.stringify(estimatedFlow.warnings));
});

test('E26: a phase swapped onto an estimated point by the equal-score rule is flagged estimated too', () => {
  // Implementation maps sonnet medium (31 @ 0.78); haiku high is an estimate at 31 @ 0.16: a bounded downward swap.
  const reg = withEstimated('haiku', 'high');
  const result = flow(reg, { scoreMargin: undefined });
  const phase = result.phases.find((entry) => entry.phase === 'implementation');
  assert.equal(phase.model, HAIKU);
  assert.equal(phase.effort, 'high');
  assert.equal(phase.est_usd_per_task, 0.16);
  assert.equal(phase.estimated, true);
  assert.match(phase.equal_score, /estimated/i);
  assert.equal(result.est_total_partial, true);
});

test('E27: a flow with no estimated point has no flagged phase and keeps a complete total', () => {
  const result = flow(R1());
  assert.ok(result.phases.every((phase) => phase.estimated !== true));
  assert.equal(result.est_total_partial, false);
  assert.equal(result.est_total_usd, 6.99);
});
