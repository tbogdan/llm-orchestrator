// Reviewer independence and SIMPLE-complexity lowering (strategy card s-4ca2ecc3c2, task t447).
//
//   1. On a review seat, equalScoreDecision({ writerModel }) takes the first admitted row (the mapped seat included) under
//      the one review order: another model than the writer's, at or above the review bar, within 2x the mapped cost, never
//      a tier down; at the mapped price a different provider wins. An effort-only difference on the writer's model is not
//      independence (tests/review-seat.property.test.mjs holds the rule as a property).
//   2. When the final seat is the writer's model, the reason says `review independence: none within the ceiling`.
//   3. classify(): SIMPLE complexity on a bounded writing phase lowers the pair one T level, never below the area floor.
//   4. estimateFlow() adds `picked_tier_histogram` beside `tier_histogram`.
import './state-preload.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';

import { rankModels, admittedModels, equalScoreDecision, classify, estimateFlow, parsePair, resolveWriterKey } from '../lib/router.mjs';
import { withCtx } from './review-seat-fixtures.mjs';
import { buildShardRouting } from '../lib/dispatch-contract.mjs';
import { spawnSync } from 'node:child_process';
import { bin } from './dispatch-fixture.mjs';

const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
const NONE_LINE = 'review independence: none within the ceiling';

function model({ key, provider = 'anthropic', ladder = 'claude', tier, measured = {} }) {
  const points = {};
  for (const effort of EFFORTS) points[effort] = { score: null, usd_per_task: null };
  for (const [effort, [score, usd]] of Object.entries(measured)) points[effort] = { score, usd_per_task: usd };
  return {
    key, display_name: key, provider, ladder, admission: 'incumbent', tier, eligible_tiers: [tier],
    api_ids: { codex: null, claude: null, opencode: null, kilo: null }, canonical_api_id: key,
    context_window: null, max_output_tokens: null,
    thinking: { control: 'effort', levels: EFFORTS, always_on: false },
    price: { input_usd_per_mtok: 1, output_usd_per_mtok: 5, cache_read_usd_per_mtok: null, cache_write_multiplier: null },
    long_context_surcharge: null, measured: points, indices: { thinking_cost_index: {}, marginal_thinking: {} },
    caps: { max_effort: 'max', share_max: null }, notes: [], sources: [], observed_at: '2026-12-09',
    price_as_of: '2026-12-09', price_source: 'fixture',
  };
}

const registry = (...models) => ({ schema_version: 1, models: [...models].sort((a, b) => a.key.localeCompare(b.key)) });
const SONNET = 'claude-sonnet-5-6';
const sonnet = (measured = { low: [26, 0.51], medium: [31, 0.78], high: [41, 1.64] }) => model({ key: SONNET, tier: 'S', measured });

function review(topModels, overrides = {}) {
  const pair = 'S T2';
  const rows = admittedModels(rankModels({ pair, topModels, reviewSeat: true, ...(overrides.rank ?? {}) }));
  const mapped = rows.find((row) => row.model === (overrides.mappedModel ?? SONNET)) ?? rows[0];
  assert.ok(mapped, 'the fixture maps a review seat');
  const { rank, mappedModel, ...options } = overrides;
  return { mapped, decision: equalScoreDecision(mapped, withCtx({ pair, topModels, seat: 'review', reviewSeat: true, complexity: 'MODERATE', phase: 'review', ...options })) };
}
const pickOf = (result) => result.decision.swap?.row ?? result.mapped;

test('a review seat takes a different model at or under the mapped cost', () => {
  // With the writer's score unknown the review bar is the mapped seat's score (31): the alt clears it, cheaper.
  const other = model({ key: 'alt-s-model', tier: 'S', measured: { medium: [31, 0.6] } });
  const result = review(registry(sonnet(), other), { writerModel: SONNET });
  assert.equal(pickOf(result).model, 'alt-s-model');
  assert.ok(pickOf(result).est_usd_per_task <= result.mapped.est_usd_per_task);
  assert.ok(!result.decision.reason.includes(NONE_LINE));
});

test('an effort-only change on the writer model is not independence', () => {
  // sonnet low is cheaper than the mapped sonnet medium and within the margin; the alt is the only other model, dearer
  // than sonnet low but still under the ceiling.
  const cheapSame = { low: [30, 0.3], medium: [31, 0.78] };
  const other = model({ key: 'alt-s-model', tier: 'S', measured: { medium: [31, 0.7] } });
  const result = review(registry(sonnet(cheapSame), other), { writerModel: SONNET });
  assert.equal(pickOf(result).model, 'alt-s-model', 'the first different model, not the cheaper effort of the writer');
});

test('with no different model, the pick is kept and the none line is said', () => {
  const result = review(registry(sonnet()), { writerModel: SONNET });
  assert.equal(pickOf(result).model, SONNET);
  assert.ok(result.decision.reason.includes(NONE_LINE), result.decision.reason);
});

test('relaxed path: a dearer different model takes the seat when it clears the bar within 2x the mapped cost', () => {
  const dear = model({ key: 'alt-s-model', tier: 'S', measured: { medium: [40, 0.9] } });
  const result = review(registry(sonnet(), dear), { writerModel: SONNET });
  assert.equal(pickOf(result).model, 'alt-s-model');
  assert.equal(result.decision.independence, 'relaxed');
  assert.ok(!result.decision.reason.includes(NONE_LINE));
});

test('relaxed path: the cheapest seat that clears the bar wins, not the best score per dollar; the bar and the ceiling bar the rest', () => {
  // The same order on every pair keeps the floor order: a dearer pair holds this cheap seat inside its own cost.
  const better = model({ key: 'alt-b', tier: 'S', measured: { medium: [60, 1.2] } }); // 50 per dollar
  const cheaperPoor = model({ key: 'alt-c', tier: 'S', measured: { medium: [40, 0.9] } }); // 44 per dollar, the cheapest over the bar
  const belowBar = model({ key: 'alt-d', tier: 'S', measured: { medium: [30, 0.8] } });
  const tooDear = model({ key: 'alt-e', tier: 'S', measured: { medium: [90, 1.7] } });
  const result = review(registry(sonnet(), better, cheaperPoor, belowBar, tooDear), { writerModel: SONNET });
  assert.equal(pickOf(result).model, 'alt-c');
  assert.equal(result.decision.independence, 'relaxed');
  // Not for cents: a clearly higher score at up to the clear-gain share more than the cheapest takes the seat.
  const near = model({ key: 'alt-f', tier: 'S', measured: { medium: [45, 0.92] } });
  assert.equal(pickOf(review(registry(sonnet(), better, cheaperPoor, near), { writerModel: SONNET })).model, 'alt-f');
  const level = model({ key: 'alt-g', tier: 'S', measured: { medium: [41, 0.92] } });
  assert.equal(pickOf(review(registry(sonnet(), cheaperPoor, level), { writerModel: SONNET })).model, 'alt-c', 'a gain inside the margin is not clear');
  assert.ok(pickOf(result).est_usd_per_task <= result.mapped.est_usd_per_task * 2);
});

test('none path: nothing clears the bar within 2x, so the pick is kept and the none line is said', () => {
  const belowBar = model({ key: 'alt-d', tier: 'S', measured: { medium: [30, 0.8] } });
  const tooDear = model({ key: 'alt-e', tier: 'S', measured: { medium: [90, 1.7] } });
  const result = review(registry(sonnet(), belowBar, tooDear), { writerModel: SONNET });
  assert.equal(pickOf(result).model, SONNET);
  assert.equal(result.decision.independence, 'none');
  assert.ok(result.decision.reason.includes(NONE_LINE));
});

test('the ceiling is the mapped seat cost: equal cost counts, a different provider is preferred', () => {
  const sameProvider = model({ key: 'alt-anthropic', tier: 'S', measured: { medium: [33, 0.78] } });
  const otherProvider = model({ key: 'alt-openai', provider: 'openai', ladder: 'codex', tier: 'S', measured: { medium: [33, 0.78] } });
  const result = review(registry(sonnet(), sameProvider, otherProvider), { writerModel: SONNET });
  assert.equal(pickOf(result).model, 'alt-openai');
});

// The rows carry no `tier` field, so an assertion on `swap.row.tier` was always true; the tier is read from the registry.
test('P3/P5: a seat other than the mapped one is never a tier down, and a paid F needs room and no admitted non-F row', () => {
  const tierOf = (topModels, key) => topModels.models.find((entry) => entry.key === key).tier;
  const lower = model({ key: 'alt-w-model', tier: 'W', measured: { medium: [60, 0.3] } });
  const higher = model({ key: 'alt-x-model', tier: 'X', measured: { medium: [60, 0.7] } });
  const top = registry(sonnet(), lower, higher);
  const up = review(top, { writerModel: SONNET });
  assert.equal(pickOf(up).model, 'alt-x-model', 'a step up to X that clears the bar within the ceiling is taken');
  assert.notEqual(tierOf(top, pickOf(up).model), 'W', 'never a tier down on a review seat');
  const frontierOnly = registry(sonnet(), model({ key: 'front-f', tier: 'F', measured: { medium: [60, 1.2] } }));
  const paid = review(frontierOnly, { writerModel: SONNET, frontierRoom: true });
  assert.equal(paid.decision.frontier, 'paid');
  assert.equal(pickOf(review(frontierOnly, { writerModel: SONNET, frontierRoom: false })).model, SONNET, 'no paid F with the cap spent');
  const withNonF = registry(sonnet(), model({ key: 'front-f', tier: 'F', measured: { medium: [60, 1.2] } }), model({ key: 'alt-s-model', tier: 'S', measured: { medium: [40, 1.0] } }));
  assert.equal(pickOf(review(withNonF, { writerModel: SONNET, frontierRoom: true })).model, 'alt-s-model', 'no paid F while a non-F row is admitted');
});

test('a write seat and a review seat without a writer are unchanged', () => {
  const other = model({ key: 'alt-s-model', tier: 'S', measured: { medium: [30, 0.6] } });
  const topModels = registry(sonnet(), other);
  const withoutWriter = review(topModels, {});
  assert.ok(!withoutWriter.decision.reason.includes(NONE_LINE));
  const write = equalScoreDecision(withoutWriter.mapped, withCtx({ pair: 'S T2', topModels, seat: 'write', complexity: 'MODERATE', phase: 'implementation', writerModel: SONNET }));
  assert.ok(!write.reason.includes(NONE_LINE));
});

test('estimateFlow: a review seat on the writer model says the none line, never a different seat of the same model', () => {
  const flow = estimateFlow('BUG_FIX', 'COMPLEX', 'anthropic');
  const writer = flow.phases.find((phase) => phase.phase === 'fix');
  const reviewer = flow.phases.find((phase) => phase.phase === 'review');
  if (reviewer.model === writer.model) assert.ok(reviewer.equal_score.includes(NONE_LINE), reviewer.equal_score);
  else assert.ok(!reviewer.equal_score?.includes(NONE_LINE));
});

test('SIMPLE lowers a bounded writing phase one T level; MODERATE does not', () => {
  // On a ladder whose step costs few points; a steeper one keeps the pair (tests/floor-seat-strength.test.mjs).
  const moderate = classify({ task_type: 'BUG_FIX', phase: 'fix', complexity: 'MODERATE', harness: 'claude' });
  const simple = classify({ task_type: 'BUG_FIX', phase: 'fix', complexity: 'SIMPLE', harness: 'claude' });
  assert.equal(moderate.pair, 'S T2');
  assert.equal(simple.pair, 'S T1');
  assert.ok(simple.reason.some((line) => /SIMPLE/.test(line)));
});

test('SIMPLE never goes below the area floor, nor lowers a judgment, review, mechanical or escalated seat', () => {
  assert.equal(classify({ task_type: 'BUG_FIX', phase: 'fix', complexity: 'SIMPLE', area: 'business-logic' }).pair, 'S T3');
  assert.equal(classify({ task_type: 'BUG_FIX', phase: 'hypothesis', complexity: 'SIMPLE' }).pair, 'S T3');
  assert.equal(classify({ task_type: 'BUG_FIX', phase: 'review', complexity: 'SIMPLE' }).pair, 'S T2');
  assert.equal(classify({ task_type: 'BUG_FIX', phase: 'regression_test', complexity: 'SIMPLE' }).pair, 'S T2');
  assert.equal(classify({ task_type: 'BUG_FIX', phase: 'reproduce', complexity: 'SIMPLE' }).pair, 'W T0-T1');
  assert.equal(classify({ task_type: 'BUG_FIX', phase: 'fix', complexity: 'SIMPLE', step_up: 1 }).pair, classify({ task_type: 'BUG_FIX', phase: 'fix', complexity: 'MODERATE', step_up: 1 }).pair);
});

test('a SIMPLE fix is cheaper than a MODERATE fix on every ladder, and X/F counts do not rise', () => {
  for (const provider of [null, 'anthropic', 'openai']) {
    const simple = estimateFlow('BUG_FIX', 'SIMPLE', provider);
    const moderate = estimateFlow('BUG_FIX', 'MODERATE', provider);
    const cost = (flow) => flow.phases.find((phase) => phase.phase === 'fix').est_usd_per_task;
    assert.ok(cost(simple) <= cost(moderate), `${provider}: ${cost(simple)} vs ${cost(moderate)}`);
    for (const tier of ['X', 'F']) assert.ok(simple.tier_histogram[tier].dispatches <= moderate.tier_histogram[tier].dispatches);
  }
});

test('estimateFlow adds a histogram by the picked model tier beside the mapped-pair one', () => {
  const flow = estimateFlow('FEATURE', 'MODERATE', 'anthropic');
  assert.ok(flow.tier_histogram.S, 'the mapped-pair histogram stays');
  assert.ok(flow.picked_tier_histogram, 'a second histogram by picked tier');
  const picked = Object.values(flow.picked_tier_histogram).reduce((sum, entry) => sum + entry.dispatches, 0);
  assert.equal(picked, flow.dispatches);
  assert.ok(parsePair('S T2'));
  const hasW = flow.phases.some((phase) => phase.model === 'claude-haiku-5-5');
  if (hasW) assert.ok(flow.picked_tier_histogram.W.dispatches > 0);
});

test('a declared risk above low keeps a SIMPLE writing seat where the matrix put it', () => {
  assert.equal(classify({ task_type: 'BUG_FIX', phase: 'fix', complexity: 'SIMPLE', risk: 'critical', harness: 'claude' }).pair, 'S T2');
  assert.equal(classify({ task_type: 'BUG_FIX', phase: 'fix', complexity: 'SIMPLE', risk: 'low', harness: 'claude' }).pair, 'S T1');
});

test('route --phase --writer-model gives the review seat the same independence the flow prices', async () => {
  const { spawnSync } = await import('node:child_process');
  const out = spawnSync(process.execPath, [new URL('../bin/route.mjs', import.meta.url).pathname, '--task', 'BUG_FIX', '--phase', 'review', '--harness', 'claude', '--writer-model', 'claude-sonnet-5-6', '--json'], { encoding: 'utf8' });
  assert.equal(out.status, 0, out.stderr);
  const seat = JSON.parse(out.stdout).equal_score.swap;
  assert.ok(seat && seat.model !== 'claude-sonnet-5-6', 'a different model takes the seat');
});

// ---- t450: the writer reaches a live dispatch; t451: re_review is a review seat in the estimate ------------------------

import { fixture } from './dispatch-fixture.mjs';
import { reviewContext } from '../lib/router.mjs';

test('dispatch takes --writer-model and the brief says the review seat is independent of it', async (t) => {
  const f = await fixture(t, { request: 'review the bug fix' });
  const result = f.dispatch(['--task-type', 'BUG_FIX', '--phase', 'review', '--role', 'code-reviewer', '--area', 'none', '--writer-model', 'claude-sonnet-5-6'], { json: true });
  assert.equal(result.status, 0, result.stderr);
  const brief = JSON.parse(result.stdout);
  const why = brief.dispatch.why.join('\n');
  assert.match(why, /review independence/, why);
  assert.notEqual(brief.dispatch.equal_score?.seat?.model, 'claude-sonnet-5-6');
});

test('dispatch without a writer says nothing about independence (the rule needs a writer)', async (t) => {
  const f = await fixture(t, { request: 'review the bug fix' });
  const result = f.dispatch(['--task-type', 'BUG_FIX', '--phase', 'review', '--role', 'code-reviewer', '--area', 'none'], { json: true });
  assert.equal(result.status, 0, result.stderr);
  assert.doesNotMatch(JSON.parse(result.stdout).dispatch.why.join('\n'), /review independence/);
});

test('reviewContext reads the writer off the run\'s last writing dispatch', () => {
  const entries = [
    { kind: 'dispatch', phase: 'fix', model: 'claude-haiku-5-5' },
    { kind: 'dispatch', phase: 'review', model: 'claude-sonnet-5-6' },
    { kind: 'dispatch', phase: 'implementation', model: 'claude-sonnet-5-6' },
    { kind: 'verdict' },
    { kind: 'dispatch', phase: 'regression_test', model: 'claude-haiku-5-5' },
  ];
  const writer = (ledger) => reviewContext({ reviewFloor: true, harness: 'claude', ledger }).writerKey;
  assert.equal(writer(entries), 'claude-sonnet-5-6');
  assert.equal(writer([]), null);
  assert.equal(writer([{ kind: 'dispatch', phase: 'fix', model: null }]), null);
});

test('estimateFlow seats re_review as a review seat, as dispatch does for the code-reviewer role', () => {
  const flow = estimateFlow('FEATURE', 'MODERATE', 'anthropic');
  const writer = flow.phases.find((phase) => phase.phase === 'implementation');
  const rereview = flow.phases.find((phase) => phase.phase === 're_review');
  // Independent of the writer: another model, or, when no other model fits under the S T1 ceiling (Opus 5.6 `low` at $1.44 is
  // dearer than 2x the mapped Sonnet 5.6 `low` at $0.56), the seat says so with independence `none` instead of claiming one.
  assert.ok(rereview.model !== writer.model || rereview.review_independence === 'none', 're_review is independent of the writer, or says it is not');
  assert.ok(rereview.review_independence, 'the phase says how independence went');
  const tiers = ['W', 'S', 'X', 'F'];
  const mapped = tiers.indexOf(rereview.pair[0]);
  const seated = tiers.indexOf(rereview.model === 'claude-haiku-5-5' ? 'W' : 'S');
  assert.ok(seated >= mapped, 'a review seat is never seated below its mapped tier');
});

// ---- review fixes: the writer resolves one way on every path (t453..t459) -----------------------------------------------

const other = (measured, extra = {}) => model({ key: 'other-s', provider: 'openai', ladder: 'codex', tier: 'S', measured, ...extra });
const frontierModel = (measured) => model({ key: 'front-f', tier: 'F', measured });

test('M2: a same-price different model (within 1%, higher score) is independence met, ahead of every dearer row', () => {
  const a = review(registry(sonnet(), other({ medium: [34, 0.784] })), { writerModel: SONNET });
  assert.equal(pickOf(a).model, 'other-s');
  assert.equal(a.decision.independence, 'met');
  const b = review(registry(sonnet(), other({ medium: [34, 0.784] }), model({ key: 'big-x', tier: 'X', measured: { low: [35, 1.2] } })), { writerModel: SONNET });
  assert.equal(pickOf(b).model, 'other-s', 'a dearer candidate never replaces the strict pick');
  assert.equal(b.decision.independence, 'met');
});

test('M2: a free F at +0.5% with the cap spent is not taken (a swap needs room under the cap); with room it is taken, never labelled none', () => {
  const spent = review(registry(sonnet(), frontierModel({ low: [50, 0.7839] })), { writerModel: SONNET, frontierRoom: false });
  assert.notEqual(pickOf(spent).model, 'front-f', spent.decision.reason);
  const open = review(registry(sonnet(), frontierModel({ low: [50, 0.7839] })), { writerModel: SONNET, frontierRoom: true });
  assert.equal(pickOf(open).model, 'front-f');
  assert.ok(!open.decision.reason.includes(NONE_LINE), open.decision.reason);
});

test('M1: a writer that resolves nowhere never produces an independence claim', () => {
  for (const writerModel of ['not-a-model', 'sonet', '???']) {
    const result = review(registry(sonnet(), other({ medium: [30, 0.6] })), { writerModel });
    assert.equal(result.decision.independence ?? null, null, writerModel);
    assert.ok(!/review independence/.test(result.decision.reason), `${writerModel}: ${result.decision.reason}`);
  }
});

test('M1: the writer resolves from a registry key, an api id, a vendor-prefixed id and a harness alias to one key', () => {
  const resolve = (name, harness = 'claude') => resolveWriterKey(name, null, process.env, harness);
  for (const name of ['claude-sonnet-5-6', 'anthropic/claude-sonnet-5-6', 'sonnet', 'Sonnet']) assert.equal(resolve(name), 'claude-sonnet-5-6', name);
  assert.equal(resolve('haiku'), 'claude-haiku-5-5');
  assert.equal(resolve('not-a-model'), null);
  assert.equal(resolve(''), null);
  assert.equal(resolve(null), null);
  // The harness is always named: with none, an alias resolves nowhere; a key and an id still do.
  assert.equal(resolve('sonnet', null), null);
  assert.equal(resolve('claude-sonnet-5-6', null), 'claude-sonnet-5-6');
});

test('M1: route and dispatch refuse an unresolvable --writer-model with exit 1 and a message', async (t) => {
  const route = spawnSync(process.execPath, [bin('route.mjs'), '--task', 'BUG_FIX', '--phase', 'review', '--harness', 'claude', '--writer-model', 'not-a-model'], { encoding: 'utf8' });
  assert.equal(route.status, 1);
  assert.match(route.stderr, /writer model/i);
  const f = await fixture(t, { request: 'review the bug fix' });
  const dispatch = f.dispatch(['--task-type', 'BUG_FIX', '--phase', 'review', '--role', 'code-reviewer', '--area', 'none', '--writer-model', 'not-a-model']);
  assert.notEqual(dispatch.status, 0);
  assert.match(dispatch.stderr, /writer model/i);
});

test('invariant: the writer, however named, is resolved the same way on every path; an unresolvable one claims nothing', () => {
  const claims = (text) => /review independence: [^;]* is not the writer/.test(text) || text.includes(NONE_LINE);
  const topModels = registry(sonnet(), other({ medium: [30, 0.6] }));
  const names = ['claude-sonnet-5-6', 'anthropic/claude-sonnet-5-6', 'sonnet'];
  const seen = new Set();
  for (const name of [...names, 'not-a-model']) {
    const decision = review(topModels, { writerModel: name, harness: 'claude' }).decision;
    if (name === 'not-a-model') assert.throws(() => estimateFlow('BUG_FIX', 'MODERATE', 'anthropic', { writerModel: name, harness: 'claude' }), /Unknown writer model/, 'estimateFlow refuses it');
    const flow = name === 'not-a-model' ? { equal_score: '' } : estimateFlow('BUG_FIX', 'MODERATE', 'anthropic', { writerModel: name, harness: 'claude' }).phases.find((phase) => phase.phase === 'review');
    // A writer that resolves nowhere is refused on every surface before anything is routed (assertWriter).
    const shardInput = { id: 'r', task_type: 'BUG_FIX', phase: 'review', role: 'code-reviewer', writer_model: name };
    if (name === 'not-a-model') assert.throws(() => buildShardRouting(shardInput, { harness: 'claude', topModels }), /Unknown writer model/, 'buildShardRouting refuses it');
    const shard = name === 'not-a-model' ? { selection_reason: '' } : buildShardRouting(shardInput, { harness: 'claude', topModels });
    const cli = spawnSync(process.execPath, [bin('route.mjs'), '--task', 'BUG_FIX', '--phase', 'review', '--harness', 'claude', '--writer-model', name, '--json'], { encoding: 'utf8' });
    if (name === 'not-a-model') {
      assert.equal(claims(decision.reason), false, 'decision');
      assert.equal(claims(flow.equal_score ?? ''), false, 'estimateFlow');
      assert.equal(claims(shard.selection_reason), false, 'buildShardRouting');
      assert.equal(cli.status, 1, 'route CLI refuses it');
    } else {
      assert.equal(cli.status, 0, `${name}: ${cli.stderr}`);
      seen.add(JSON.stringify([decision.independence, claims(decision.reason), claims(flow.equal_score ?? ''), claims(shard.selection_reason), JSON.parse(cli.stdout).equal_score.independence]));
    }
  }
  assert.equal(seen.size, 1, `every name of the writer gives one outcome on every path: ${[...seen].join(' | ')}`);
});

test('m3: buildShardRouting passes frontierRoom through (a paid F is barred with the cap spent)', () => {
  const topModels = registry(sonnet(), frontierModel({ low: [50, 1.4] }));
  const shard = { id: 'r', task_type: 'BUG_FIX', phase: 'review', role: 'code-reviewer', writer_model: SONNET };
  const room = buildShardRouting(shard, { harness: 'claude', topModels, frontierRoom: true });
  const spent = buildShardRouting(shard, { harness: 'claude', topModels, frontierRoom: false });
  assert.match(room.model_effective ?? '', /front-f/);
  assert.doesNotMatch(spent.model_effective ?? '', /front-f/);
  assert.ok(spent.selection_reason.includes(NONE_LINE), spent.selection_reason);
});

test('m4: dispatch of a review without --writer-model reads the earlier writing dispatch from the run ledger', async (t) => {
  const f = await fixture(t, { request: 'fix the bug' });
  const started = f.run('llm-orchestrator.mjs', ['run', 'start', '--type', 'BUG_FIX', '--shards', '3']);
  assert.equal(started.status, 0, started.stderr + started.stdout);
  const writing = f.run('llm-orchestrator.mjs', ['dispatch', '--task-type', 'BUG_FIX', '--phase', 'fix', '--role', 'backend-fixer', '--area', 'none', '--harness', 'claude', '--json', '--project', f.project]);
  assert.equal(writing.status, 0, writing.stderr);
  const writer = JSON.parse(writing.stdout).dispatch.model;
  assert.ok(writer, 'the writing dispatch printed a model');
  const reviewed = f.run('llm-orchestrator.mjs', ['dispatch', '--task-type', 'BUG_FIX', '--phase', 'review', '--role', 'code-reviewer', '--area', 'none', '--harness', 'claude', '--dry-run', '--json', '--project', f.project]);
  assert.equal(reviewed.status, 0, reviewed.stderr);
  const why = JSON.parse(reviewed.stdout).dispatch.why.join('\n');
  assert.match(why, /review independence/, why);
  const seat = JSON.parse(reviewed.stdout).dispatch.model;
  assert.notEqual(seat, writer, 'the reviewer is not the writer');
});
