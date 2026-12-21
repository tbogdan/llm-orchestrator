// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// Equal-score, same price: besides the strictly cheaper seat within `margin` points of the bar, a seat whose cost per task
// is the mapped seat's within 1% and whose score is strictly higher than the bar takes the seat ("same price, higher
// score", saves $0). Every filter of the cheaper swap applies unchanged (provider and harness, exposed efforts, caps, no
// candidate or unmeasured seat on a review seat, W only on non-strict writing seats, the downward task fit, no downward
// swap on an escalated seat). A same-price swap onto the frontier tier is ledger kind `equal-score` like a cheaper one,
// outside the frontier cap; its evidence is `--saves 0` with `--score-gain <points>` > 0.
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { admittedModels, equalScoreDecision, rankModels, SAME_PRICE_SHARE } from '../lib/router.mjs';
import { validateDispatch } from '../lib/budget.mjs';
import { fixture } from './dispatch-fixture.mjs';
import { withCtx } from './review-seat-fixtures.mjs';

const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
function model(key, tier, measured, { caps = {}, admission = 'incumbent', estimated = null } = {}) {
  const points = Object.fromEntries(EFFORTS.map((effort) => [effort, { score: null, usd_per_task: null }]));
  for (const [effort, [score, usd]] of Object.entries(measured)) points[effort] = { score, usd_per_task: usd };
  const entry = {
    key, display_name: key, provider: 'anthropic', ladder: 'claude', admission, tier, eligible_tiers: [tier],
    api_ids: { codex: null, claude: key, opencode: null, kilo: null }, canonical_api_id: key, context_window: null, max_output_tokens: null,
    thinking: { control: 'effort', levels: EFFORTS, always_on: false },
    price: { input_usd_per_mtok: 1, output_usd_per_mtok: 5, cache_read_usd_per_mtok: null, cache_write_multiplier: null },
    long_context_surcharge: null, measured: points, indices: { thinking_cost_index: {}, marginal_thinking: {} },
    caps: { max_effort: 'max', share_max: null, ...caps }, notes: [], sources: [], observed_at: '2026-12-09', price_as_of: '2026-12-09', price_source: 'fixture',
  };
  if (estimated) entry.estimated = estimated;
  return entry;
}
const OPUS = 'claude-opus-5-5';
const FABLE = 'claude-fable-5-2';
const SONNET = 'claude-sonnet-5-5';
const HAIKU = 'claude-haiku-5-5';
const registry = (...models) => ({ schema_version: 1, models: [...models].sort((a, b) => a.key.localeCompare(b.key)) });
const opus = (measured = { low: [35, 0.98], medium: [48, 2.45], high: [52, 3.46], xhigh: [57, 6.05] }) => model(OPUS, 'X', measured, { caps: { max_effort: 'xhigh' } });
const sonnet = (measured = { low: [26, 0.51], medium: [31, 0.78], high: [41, 1.64], xhigh: [50, 4.09] }) => model(SONNET, 'S', measured);
const haiku = (measured = { low: [19, 0.04], medium: [25, 0.09], high: [30, 0.16] }) => model(HAIKU, 'W', measured);

function decide(topModels, pair, options = {}) {
  const review = options.seat === 'review' || options.reviewSeat === true;
  const mapped = admittedModels(rankModels({ pair, topModels, harness: 'claude', reviewSeat: review, independentReview: options.independentReview === true }))
    .find((row) => (options.mappedModel ? row.model === options.mappedModel : true));
  return { mapped, decision: equalScoreDecision(mapped, withCtx({ pair, topModels, harness: 'claude', seat: 'write', complexity: 'MODERATE', phase: 'implementation', ...options })) };
}

test('same price and a higher score takes the seat: the line says so and saves $0', () => {
  // Fable low at opus high's price (+0.5%), 2 points higher.
  const reg = registry(opus(), model(FABLE, 'F', { low: [54, 3.477], medium: [56, 3.8] }), sonnet(), haiku());
  const { mapped, decision } = decide(reg, 'X T3');
  assert.equal(mapped.model, OPUS);
  assert.equal(decision.outcome, 'swap', decision.reason);
  assert.equal(decision.swap.row.model, FABLE);
  assert.equal(decision.swap.row.effort, 'low');
  assert.equal(decision.swap.saved_usd, 0);
  assert.equal(decision.swap.score_gain, 2);
  assert.match(decision.reason, /same price, higher score/);
});

test('same price and an equal score does not swap; neither does a seat more than 1% dearer', () => {
  const equal = decide(registry(opus(), model(FABLE, 'F', { low: [52, 3.46] }), sonnet(), haiku()), 'X T3').decision;
  assert.equal(equal.outcome, 'none', equal.reason);
  const dearer = decide(registry(opus(), model(FABLE, 'F', { low: [60, 3.50] }), sonnet(), haiku()), 'X T3').decision;
  assert.equal(dearer.outcome, 'none', `$3.50 is 1.2% above $3.46: ${dearer.reason}`);
});

test('a cheaper seat out of the margin does not swap (the cheaper rule is unchanged)', () => {
  const { decision } = decide(registry(opus(), model(FABLE, 'F', { low: [49, 3.0] }), sonnet(), haiku()), 'X T3');
  assert.equal(decision.outcome, 'none', decision.reason);
});

test('a cheaper seat in the margin still wins over a same-price higher score (lowest cost first)', () => {
  const reg = registry(opus({ low: [35, 0.98], medium: [51, 2.45], high: [52, 3.46], xhigh: [57, 6.05] }), model(FABLE, 'F', { low: [55, 3.46] }), sonnet(), haiku());
  const { decision } = decide(reg, 'X T3');
  assert.equal(decision.swap.row.model, OPUS);
  assert.equal(decision.swap.row.effort, 'medium');
  assert.ok(decision.swap.saved_usd > 0);
});

test('a review seat never takes an unmeasured (estimated) or candidate seat at the same price', () => {
  const estimated = model(FABLE, 'F', {}, { estimated: { low: { score: 60, usd_per_task: 6.05, bridges: ['x'] } } });
  const reg = registry(opus(), estimated, sonnet(), haiku());
  const { decision } = decide(reg, 'X T4', { seat: 'review' });
  assert.notEqual(decision.swap?.row.model, FABLE, decision.reason);
  const candidate = registry(opus(), model(FABLE, 'F', { xhigh: [60, 6.05] }, { admission: 'candidate' }), sonnet(), haiku());
  assert.notEqual(decide(candidate, 'X T4', { seat: 'review', includeCandidates: true }).decision.swap?.row.model, FABLE);
});

test('an escalated seat takes no downward same-price swap; the task fit and the W rule still hold', () => {
  // Sonnet xhigh at opus high's price, 1 point higher: a downward swap.
  const reg = registry(opus(), sonnet({ low: [26, 0.51], medium: [31, 0.78], high: [41, 1.64], xhigh: [53, 3.46] }), haiku());
  assert.equal(decide(reg, 'X T3').decision.swap?.row.model, SONNET, 'control: a bounded seat swaps');
  assert.equal(decide(reg, 'X T3', { escalated: true }).decision.swap, null, 'escalated');
  assert.equal(decide(reg, 'X T3', { complexity: 'COMPLEX' }).decision.swap, null, 'task fit');
  const w = registry(sonnet(), haiku({ low: [19, 0.04], medium: [25, 0.09], high: [33, 0.78] }));
  assert.equal(decide(w, 'S T2', { area: 'payments' }).decision.swap, null, 'W in a strict-risk area');
});

test('the advisor never takes an equal-score swap, cheaper or same price: it keeps its frontier seat', async (t) => {
  const f = await fixture(t);
  const out = f.dispatch(['--task-type', 'FEATURE', '--phase', 'plan', '--role', 'advisor', '--area', 'none'], { json: true });
  assert.equal(out.status, 0, out.stderr);
  const d = JSON.parse(out.stdout).dispatch;
  assert.equal(d.tier, 'F');
  assert.equal(d.equal_score.applied, false);
  // The drop in dispatch does not look at the kind of swap (bin/dispatch.mjs: `if (swap && advisorRole)`).
  const source = await readFile(new URL('../bin/dispatch.mjs', import.meta.url), 'utf8');
  assert.match(source, /if \(swap && advisorRole\) \{/);
});

test('the ledger: --saves 0 is valid only with a positive --score-gain, and only on kind equal-score', () => {
  const base = { tier: 'F', kind: 'equal-score', swappedFrom: 'claude-opus-5-5:high' };
  assert.equal(validateDispatch({ ...base, saves: '0', scoreGain: '2' }), null);
  assert.equal(validateDispatch({ ...base, saves: '0.37' }), null, 'a cheaper swap needs no gain');
  assert.match(validateDispatch({ ...base, saves: '0' }), /--saves/);
  assert.match(validateDispatch({ ...base, saves: '0', scoreGain: '0' }), /--score-gain/);
  assert.match(validateDispatch({ ...base, saves: '0', scoreGain: 'lots' }), /--score-gain/);
  assert.match(validateDispatch({ ...base, saves: '-1', scoreGain: '2' }), /--saves/);
  assert.match(validateDispatch({ tier: 'F', kind: 'task', scoreGain: '2' }), /equal-score/);
});

test('budget spend writes a same-price swap as kind equal-score, counted against the frontier cap, with its gain on the line', async (t) => {
  const f = await fixture(t);
  const budget = (args) => f.run('llm-orchestrator.mjs', ['budget', ...args, '--project', f.project]);
  const spent = budget(['spend', '--tier', 'F', '--kind', 'equal-score', '--swapped-from', 'claude-opus-5-5:high', '--saves', '0', '--score-gain', '2']);
  assert.equal(spent.status, 0, spent.stderr);
  const refused = budget(['spend', '--tier', 'F', '--kind', 'equal-score', '--swapped-from', 'claude-opus-5-5:high', '--saves', '0']);
  assert.equal(refused.status, 1);
  const [line, ...rest] = (await readFile(join(f.project, '.orchestrator-run', 'dispatches.jsonl'), 'utf8')).split('\n').filter(Boolean).map((text) => JSON.parse(text));
  assert.equal(rest.length, 0, 'the refused line was not written');
  assert.equal(line.kind, 'equal-score');
  assert.equal(line.saves_usd, 0);
  assert.equal(line.score_gain, 2);
  const status = JSON.parse(budget(['status', '--json']).stdout);
  assert.equal(status.frontier.count, 1, 'the swap is frontier work under the cap');
  assert.equal(status.equal_score.count, 1);
});

test('t219: budget status says same-price swaps count as nothing saved, with their count', async (t) => {
  const f = await fixture(t);
  const budget = (args) => f.run('llm-orchestrator.mjs', ['budget', ...args, '--project', f.project]);
  assert.equal(budget(['spend', '--tier', 'F', '--kind', 'equal-score', '--swapped-from', 'claude-opus-5-5:high', '--saves', '0', '--score-gain', '2']).status, 0);
  assert.equal(budget(['spend', '--tier', 'F', '--kind', 'equal-score', '--swapped-from', 'claude-opus-5-5:xhigh', '--saves', '0.5']).status, 0);
  const status = JSON.parse(budget(['status', '--json']).stdout);
  assert.equal(status.equal_score.count, 2);
  assert.equal(status.equal_score.same_price, 1);
  assert.equal(status.equal_score.saved_usd, 0.5, 'the saved total is the cheaper swaps\' figure alone');
  const text = budget(['status']);
  assert.equal(text.status, 0, text.stderr);
  assert.match(text.stdout, /Equal-score: 2 .*saved \$0\.50 .*1 same-price swap counts as nothing saved, though each may cost up to 1% more/);
});

test('t222: the same-price tolerance budget status prints is the router\'s SAME_PRICE_SHARE, not fixed text', async (t) => {
  const f = await fixture(t);
  const budget = (args) => f.run('llm-orchestrator.mjs', ['budget', ...args, '--project', f.project]);
  const status = JSON.parse(budget(['status', '--json']).stdout);
  assert.equal(status.equal_score.same_price_share, SAME_PRICE_SHARE);
  const text = budget(['status']);
  assert.equal(text.status, 0, text.stderr);
  assert.ok(text.stdout.includes(`may cost up to ${Number((SAME_PRICE_SHARE * 100).toFixed(2))}% more`), text.stdout);
  // The --help text of bin/budget.mjs names the same tolerance.
  const help = spawnSync(process.execPath, [fileURLToPath(new URL('../bin/budget.mjs', import.meta.url)), '--help'], { encoding: 'utf8' });
  assert.equal(help.status, 0, help.stderr);
  assert.ok(help.stdout.includes(`within ${Number((SAME_PRICE_SHARE * 100).toFixed(2))}%`), help.stdout);
});
