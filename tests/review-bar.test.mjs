// The review seat's score bar is the writer's effective score plus REVIEW_OVER_WRITER_POINTS (3), not the mapped review seat's
// score, on SIMPLE and MODERATE work with no T4/T5 pair (in a strict-risk area never below the mapped seat's score). At
// COMPLEX/CRITICAL, on a T4/T5 pair, or with the writer's score unknown, the mapped seat's score stays the minimum.
import './state-preload.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';

import { EFFORT_ORDER, rankModels, admittedModels, equalScoreDecision, estimateFlow, REVIEW_OVER_WRITER_POINTS } from '../lib/router.mjs';
import { withCtx } from './review-seat-fixtures.mjs';

const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
function model({ key, provider = 'anthropic', ladder = 'claude', tier, measured = {} }) {
  const points = Object.fromEntries(EFFORTS.map((effort) => [effort, { score: null, usd_per_task: null }]));
  for (const [effort, [score, usd]] of Object.entries(measured)) points[effort] = { score, usd_per_task: usd };
  return {
    key, display_name: key, provider, ladder, admission: 'incumbent', tier, eligible_tiers: [tier],
    api_ids: { codex: null, claude: null, opencode: null, kilo: null }, canonical_api_id: key, context_window: null, max_output_tokens: null,
    thinking: { control: 'effort', levels: EFFORTS, always_on: false },
    price: { input_usd_per_mtok: 1, output_usd_per_mtok: 5, cache_read_usd_per_mtok: null, cache_write_multiplier: null },
    long_context_surcharge: null, measured: points, indices: { thinking_cost_index: {}, marginal_thinking: {} },
    caps: { max_effort: 'max', share_max: null }, notes: [], sources: [], observed_at: '2026-12-09', price_as_of: '2026-12-09', price_source: 'fixture',
  };
}
const registry = (...models) => ({ schema_version: 1, models: [...models].sort((a, b) => a.key.localeCompare(b.key)) });
const HAIKU = 'claude-haiku-5-5';
const SONNET = 'claude-sonnet-5-5';
const OPUS = 'claude-opus-5-5';
const haiku = () => model({ key: HAIKU, tier: 'W', measured: { low: [19, 0.04], medium: [25, 0.09], high: [30, 0.16] } });
const sonnet = () => model({ key: SONNET, tier: 'S', measured: { low: [26, 0.51], medium: [31, 0.78], high: [41, 1.64] } });
const opus = () => model({ key: OPUS, tier: 'X', measured: { low: [35, 0.98], medium: [48, 2.45], high: [52, 3.46] } });
const R = () => registry(haiku(), sonnet(), opus());

function review(topModels, { pair = 'S T2', ...options } = {}) {
  const mapped = admittedModels(rankModels({ pair, topModels, reviewSeat: true }))[0];
  const decision = equalScoreDecision(mapped, withCtx({ pair, topModels, seat: 'review', reviewSeat: true, complexity: 'MODERATE', phase: 'review', ...options }));
  return { mapped, decision, pick: decision.swap?.row ?? mapped };
}
const seatOf = (result) => `${result.pick.model}:${result.pick.effort}`;

test('the constant is 3', () => assert.equal(REVIEW_OVER_WRITER_POINTS, 3));

test('Sonnet medium (31) wrote: the bar is 34 and Opus low (35, $0.98) takes the review seat', () => {
  const result = review(R(), { writerModel: SONNET, writerEffort: 'medium' });
  assert.equal(seatOf(result), `${OPUS}:low`);
  assert.ok(result.pick.score >= 31 + REVIEW_OVER_WRITER_POINTS);
});

test('Sonnet high (41) wrote: the bar is 44 and Opus medium (48) takes the seat', () => {
  const result = review(R(), { pair: 'S T3', writerModel: SONNET, writerEffort: 'high' });
  assert.equal(seatOf(result), `${OPUS}:medium`);
});

test('Haiku high (30) wrote: the bar is 33, the mapped Sonnet medium (31) is below it, Opus low (35) qualifies', () => {
  const result = review(R(), { writerModel: HAIKU, writerEffort: 'high' });
  assert.equal(seatOf(result), `${OPUS}:low`);
});

test('a low writer lowers the bar below the mapped seat: the cheapest seat that clears writer + 3 is taken', () => {
  const result = review(R(), { writerModel: HAIKU, writerEffort: 'low' });
  assert.equal(result.mapped.model, SONNET, 'fixture: the mapped seat is Sonnet medium');
  assert.equal(seatOf(result), `${SONNET}:low`, 'writer 19 + 3 = 22, and Sonnet low (26, $0.51) clears it below the mapped Sonnet medium (31, $0.78)');
});

test('COMPLEX keeps the mapped seat score as the minimum', () => {
  const result = review(R(), { writerModel: HAIKU, writerEffort: 'low', complexity: 'COMPLEX' });
  assert.notEqual(seatOf(result), `${SONNET}:low`, 'the bar stays at the mapped seat score');
  assert.ok(result.pick.score >= result.mapped.score);
});

test('a strict-risk area keeps the mapped seat score as the minimum', () => {
  const result = review(R(), { writerModel: HAIKU, writerEffort: 'low', area: 'payments' });
  assert.notEqual(seatOf(result), `${SONNET}:low`, 'the bar stays at the mapped seat score');
  assert.ok(result.pick.score >= result.mapped.score);
});

test('an unknown writer effort leaves the mapped seat score as the bar', () => {
  const noEffort = review(R(), { writerModel: HAIKU });
  assert.ok(noEffort.pick.score >= noEffort.mapped.score);
  const unmeasured = review(R(), { writerModel: HAIKU, writerEffort: 'xhigh' });
  assert.ok(unmeasured.pick.score >= unmeasured.mapped.score);
});

test('estimateFlow: every review seat clears the writer score + 3 on SIMPLE and MODERATE flows', () => {
  for (const type of ['BUG_FIX', 'FEATURE']) for (const complexity of ['SIMPLE', 'MODERATE']) for (const provider of ['anthropic', 'openai']) {
    const flow = estimateFlow(type, complexity, provider);
    const writing = flow.phases.find((phase) => ['fix', 'implementation'].includes(phase.phase));
    const reviewing = flow.phases.find((phase) => phase.phase === 'review');
    assert.ok(reviewing.score >= reviewing.review_bar, 'the seat clears its own bar');
    // Another model, or the writer's own model at a strictly higher effort (review independence rests on a higher thinking level).
    if (reviewing.model === writing.model) {
      assert.ok(EFFORT_ORDER.indexOf(reviewing.effort) > EFFORT_ORDER.indexOf(writing.effort), `${type} ${complexity} ${provider}: the writer's model reviews at ${reviewing.effort}, not above the writer's ${writing.effort}`);
      assert.equal(reviewing.review_independence, 'effort', `${type} ${complexity} ${provider}`);
    }
    if (reviewing.review_independence === 'below_bar') {
      // AA v5.1 leaves one flow with no other-model seat at the writer's bar inside the independence cost limit (BUG_FIX MODERATE
      // on OpenAI: GPT-6.1 Terra `medium` 34 writes, so the bar is 37; GPT-6.2 Sol `low` is 36, its `medium` costs more than twice
      // the mapped seat). The seat says so (`below_bar`, judged against the mapped seat) and the registry proves nothing clears it.
      assert.equal(reviewing.review_bar, reviewing.swapped_from?.score ?? reviewing.review_bar, `${type} ${complexity} ${provider}: the fallback bar is the mapped seat's score`);
      assert.match(reviewing.equal_score, /below the writer's bar/);
      const mappedCost = reviewing.swapped_from?.est_usd_per_task ?? reviewing.est_usd_per_task;
      const reachable = rankModels({ pair: reviewing.pair, provider, reviewSeat: true }).filter((row) => !row.excluded_reason && row.model !== reviewing.review_context.writerKey
        && row.estimated !== true && typeof row.est_usd_per_task === 'number' && row.est_usd_per_task <= 2 * mappedCost && row.score >= writing.score + REVIEW_OVER_WRITER_POINTS);
      assert.deepEqual(reachable.map((row) => `${row.model} ${row.effort}`), [], `${type} ${complexity} ${provider}: a seat that clears the writer's bar exists, so below_bar is wrong`);
      continue;
    }
    assert.ok(reviewing.review_bar >= writing.score + REVIEW_OVER_WRITER_POINTS, `${type} ${complexity} ${provider}: bar ${reviewing.review_bar} vs writer ${writing.score}`);
  }
});

test('a T3 pair: the writer-derived bar may rise above the mapped seat, never fall below it', () => {
  const low = review(R(), { pair: 'S T3', writerModel: HAIKU, writerEffort: 'low' });
  assert.equal(low.decision.independence_bar, Math.max(19 + REVIEW_OVER_WRITER_POINTS, low.mapped.score), 'never below the mapped seat');
  assert.ok(low.pick.score >= low.mapped.score);
  const high = review(R(), { pair: 'S T3', writerModel: SONNET, writerEffort: 'high' });
  assert.equal(high.decision.independence_bar, Math.max(41 + REVIEW_OVER_WRITER_POINTS, high.mapped.score), 'it may rise');
  const t2 = review(R(), { writerModel: HAIKU, writerEffort: 'low' });
  assert.equal(t2.decision.independence_bar, 19 + REVIEW_OVER_WRITER_POINTS, 'T2 and below: the writer + 3, even under the mapped seat');
});

test('a writer of a mechanical phase keeps the mapped bar', () => {
  const result = review(R(), { writerModel: HAIKU, writerEffort: 'low', writerMechanical: true });
  assert.equal(result.decision.independence_bar, result.mapped.score);
  assert.ok(result.pick.score >= result.mapped.score);
});
