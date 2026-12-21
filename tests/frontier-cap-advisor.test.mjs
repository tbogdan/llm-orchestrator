// The 10% frontier cap applies to tier F seats on normal tasks. An advisor dispatch (kind advisor) is outside it: it is
// not counted in the cap's share and the cap never refuses it. Reviewer independence may pick tier F (counted like any
// normal-task F seat) and falls back to a non-F model, or the none line, when the cap is spent.
import './state-preload.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';

import { budgetStatus, checkDispatch, loadLearning } from '../lib/budget.mjs';
import { rankModels, admittedModels, equalScoreDecision } from '../lib/router.mjs';
import { withCtx } from './review-seat-fixtures.mjs';

const config = loadLearning();
const rec = (tier, kind = 'task') => ({ tier, kind, ts: 1 });
const fill = (frontier, rest) => [...Array(frontier).fill(null).map(() => rec('F')), ...Array(rest).fill(null).map(() => rec('S'))];

test('cap free: a normal F task is allowed', () => {
  assert.equal(checkDispatch(fill(1, 30), { tier: 'F', kind: 'task' }, config).allowed, true);
});

test('cap exhausted: a normal F task is refused', () => {
  const result = checkDispatch(fill(10, 90), { tier: 'F', kind: 'task' }, config);
  assert.equal(result.allowed, false);
});

test('advisor dispatches are not counted in the frontier share', () => {
  const records = [...fill(2, 50), ...Array(20).fill(null).map(() => rec('F', 'advisor'))];
  const status = budgetStatus(records, config);
  assert.equal(status.frontier.count, 2, 'only normal-task F seats count');
  assert.equal(status.frontier.advisor_count, 20);
  assert.equal(status.tiers.F, 22, 'the tier row and the window still show every dispatch');
});

test('advisor is allowed with the cap spent, and does not spend it', () => {
  const spent = fill(10, 89);
  const result = checkDispatch(spent, { tier: 'F', kind: 'advisor' }, config);
  assert.equal(result.allowed, true);
  assert.equal(checkDispatch([...spent, rec('F', 'advisor')], { tier: 'F', kind: 'task' }, config).allowed, false, 'the normal-task cap is as before');
  assert.equal(checkDispatch(fill(5, 95), { tier: 'F', kind: 'task' }, config).allowed, true);
  assert.equal(checkDispatch([...fill(5, 75), ...Array(20).fill(null).map(() => rec('F', 'advisor'))], { tier: 'F', kind: 'task' }, config).allowed, true, 'advisor lines never fill the cap');
});

// ---- reviewer independence picking tier F -----------------------------------------------------------------------------

const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
function model({ key, provider = 'anthropic', ladder = 'claude', tier, measured = {}, estimated = null }) {
  const points = Object.fromEntries(EFFORTS.map((effort) => [effort, { score: null, usd_per_task: null }]));
  for (const [effort, [score, usd]] of Object.entries(measured)) points[effort] = { score, usd_per_task: usd };
  const entry = {
    key, display_name: key, provider, ladder, admission: 'incumbent', tier, eligible_tiers: [tier],
    api_ids: { codex: null, claude: null, opencode: null, kilo: null }, canonical_api_id: key, context_window: null, max_output_tokens: null,
    thinking: { control: 'effort', levels: EFFORTS, always_on: false },
    price: { input_usd_per_mtok: 1, output_usd_per_mtok: 5, cache_read_usd_per_mtok: null, cache_write_multiplier: null },
    long_context_surcharge: null, measured: points, indices: { thinking_cost_index: {}, marginal_thinking: {} },
    caps: { max_effort: 'max', share_max: null }, notes: [], sources: [], observed_at: '2026-12-09', price_as_of: '2026-12-09', price_source: 'fixture',
  };
  if (estimated) entry.estimated = estimated;
  return entry;
}
const registry = (...models) => ({ schema_version: 1, models: [...models].sort((a, b) => a.key.localeCompare(b.key)) });
const SONNET = 'claude-sonnet-5-5';
const sonnet = () => model({ key: SONNET, tier: 'S', measured: { low: [26, 0.51], medium: [31, 0.78], high: [41, 1.64] } });
const NONE = 'review independence: none within the ceiling';

function review(topModels, options = {}) {
  const mapped = admittedModels(rankModels({ pair: 'S T2', topModels, reviewSeat: true })).find((row) => row.model === SONNET);
  const decision = equalScoreDecision(mapped, withCtx({ pair: 'S T2', topModels, seat: 'review', reviewSeat: true, complexity: 'MODERATE', phase: 'review', writerModel: SONNET, ...options }));
  return { mapped, decision, pick: decision.swap?.row ?? mapped };
}

test('F is picked when no non-F different model qualifies', () => {
  const result = review(registry(sonnet(), model({ key: 'frontier-x', tier: 'F', measured: { medium: [60, 1.2] } })));
  assert.equal(result.pick.model, 'frontier-x');
  assert.equal(result.decision.frontier, 'paid');
});

test('F is picked over a non-F pick when it costs the same or less and scores higher', () => {
  const result = review(registry(sonnet(), model({ key: 'alt-s', tier: 'S', measured: { medium: [40, 0.9] } }), model({ key: 'frontier-x', tier: 'F', measured: { medium: [62, 0.9] } })));
  assert.equal(result.pick.model, 'frontier-x');
});

test('a dearer F is not picked over a qualifying non-F model', () => {
  const result = review(registry(sonnet(), model({ key: 'alt-s', tier: 'S', measured: { medium: [40, 0.9] } }), model({ key: 'frontier-x', tier: 'F', measured: { medium: [62, 1.5] } })));
  assert.equal(result.pick.model, 'alt-s');
  assert.ok(!result.decision.frontier);
});

test('cap spent: a free F (same price or cheaper, higher score) is not taken either: a swap onto F needs room under the cap', () => {
  const pool = () => registry(sonnet(), model({ key: 'alt-s', tier: 'S', measured: { medium: [40, 0.9] } }), model({ key: 'frontier-x', tier: 'F', measured: { medium: [62, 0.9] } }));
  const spent = review(pool(), { frontierRoom: false });
  assert.equal(spent.pick.model, 'alt-s', 'no room: the best non-F candidate runs');
  const open = review(pool(), { frontierRoom: true });
  assert.equal(open.pick.model, 'frontier-x');
  assert.equal(open.decision.frontier, 'free');
  assert.equal(open.decision.swap.evidence.from_model, 'alt-s');
  assert.ok(open.decision.swap.evidence.score_gain > 0);
});

test('cap spent: a dearer F is a paid step-up and is not taken: the best non-F candidate, or the none line', () => {
  const both = review(registry(sonnet(), model({ key: 'alt-s', tier: 'S', measured: { medium: [40, 0.9] } }), model({ key: 'frontier-x', tier: 'F', measured: { medium: [62, 1.5] } })), { frontierRoom: false });
  assert.equal(both.pick.model, 'alt-s');
  const only = review(registry(sonnet(), model({ key: 'frontier-x', tier: 'F', measured: { medium: [60, 1.2] } })), { frontierRoom: false });
  assert.equal(only.pick.model, SONNET);
  assert.ok(only.decision.reason.includes(NONE));
});

test('cap free: a dearer F is taken within the 2x ceiling, and not beyond it', () => {
  const within = review(registry(sonnet(), model({ key: 'frontier-x', tier: 'F', measured: { medium: [60, 1.5] } })), { frontierRoom: true });
  assert.equal(within.pick.model, 'frontier-x');
  const beyond = review(registry(sonnet(), model({ key: 'frontier-x', tier: 'F', measured: { medium: [60, 1.7] } })), { frontierRoom: true });
  assert.equal(beyond.pick.model, SONNET);
});

test('an estimated F point never takes a review seat', () => {
  const estimatedOnly = model({ key: 'frontier-x', tier: 'F', measured: {}, estimated: { medium: { score: 60, usd_per_task: 1.2, bridges: [] } } });
  const result = review(registry(sonnet(), estimatedOnly));
  assert.equal(result.pick.model, SONNET);
  assert.ok(result.decision.reason.includes(NONE));
});
