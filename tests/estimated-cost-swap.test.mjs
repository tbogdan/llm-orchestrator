// Estimated-cost equal-score swaps (todo t552). Decision (user, 2026-12-20): a swap that rests on a `usd_estimated`
// point STAYS ALLOWED, but it is MARKED as estimated on every printer, so nobody reads a carried $/task as measured.
//
// Contract (lib/router.mjs, bin/route.mjs, bin/dispatch.mjs):
//   seatRow(...)            carries the point's `usd_estimated` flag onto the rankModels row (`usd_estimated: true`).
//   equalScoreDecision(...) swaps as before; its reason carries the fixed token `estimated` next to the figure of every
//                           seat whose $/task is estimated.
//   route --json            the seat, `equal_score.swap` / `.mapped` and the flow phase rows carry `usd_estimated`.
//   route --flow (text)     a swap resting on an estimated cost says `estimated` on its line.
//   dispatch --dry-run      the brief's why lines (the equal-score reason) carry `estimated`, and so does its seat JSON.
//
// Synthetic registries use the shape of models/top-models.json entries (see tests/equal-score-routing.test.mjs). The
// real-registry cases read the flags from models/top-models.json, not from a copy, and name no model.
import './state-preload.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import * as router from '../lib/router.mjs';
import { variantPackage, variantRegistry } from './cost-registry-fixture.mjs';
import { withCtx } from './review-seat-fixtures.mjs';

const { rankModels, admittedModels } = router;
const root = fileURLToPath(new URL('../', import.meta.url));
const readJson = (path) => JSON.parse(readFileSync(root + path, 'utf8'));

// ---------------------------------------------------------------------------
// Fixture builders (the same shape as tests/equal-score-routing.test.mjs)
// ---------------------------------------------------------------------------

const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];

function model({ key, provider = 'anthropic', ladder = 'claude', admission = 'incumbent', tier, measured = {}, caps = {} }) {
  const points = {};
  for (const effort of EFFORTS) points[effort] = { score: null, usd_per_task: null };
  for (const [effort, [score, usd]] of Object.entries(measured)) points[effort] = { score, usd_per_task: usd };
  return {
    key,
    display_name: key,
    provider,
    ladder,
    admission,
    tier,
    eligible_tiers: [tier],
    api_ids: { codex: null, claude: ladder === 'claude' ? key : null, opencode: null, kilo: null },
    canonical_api_id: key,
    context_window: null,
    max_output_tokens: null,
    thinking: { control: 'effort', levels: EFFORTS, always_on: false },
    price: { input_usd_per_mtok: 1, output_usd_per_mtok: 5, cache_read_usd_per_mtok: null, cache_write_multiplier: null },
    long_context_surcharge: null,
    measured: points,
    indices: { thinking_cost_index: {}, marginal_thinking: {} },
    caps: { max_effort: 'max', share_max: null, ...caps },
    notes: [],
    sources: [],
    observed_at: '2026-12-20',
    price_as_of: '2026-12-20',
    price_source: 'fixture',
  };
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

const haiku = () => model({ key: HAIKU, tier: 'W', measured: BASE.haiku });
const sonnet = () => model({ key: SONNET, tier: 'S', measured: BASE.sonnet });
const opus = (measured = BASE.opus) => model({ key: OPUS, tier: 'X', measured, caps: { max_effort: 'xhigh' } });
const fable = (measured = BASE.fable) => model({ key: FABLE, tier: 'F', measured });
const registry = (...models) => ({ schema_version: 1, models: [...models].sort((a, b) => a.key.localeCompare(b.key)) });
const R1 = () => registry(haiku(), sonnet(), opus(), fable());

/** Mark the named efforts of a registry model as carried estimates: `usd_estimated: true` on the point. */
function estimated(entry, ...efforts) {
  for (const effort of efforts) entry.measured[effort] = { ...entry.measured[effort], usd_estimated: true, usd_method: 'fixture estimate' };
  return entry;
}

/**
 * The row the router maps for a pair. The mapped seat is named explicitly (model and effort) so that a test does not
 * depend on which row the ranking happens to list first once a cost is marked estimated.
 */
function mappedSeat(topModels, pair, model, effort) {
  const rows = admittedModels(rankModels({ pair, topModels, harness: 'claude' }));
  const row = rows.find((candidate) => candidate.model === model && candidate.effort === effort);
  assert.ok(row, `the fixture maps no admitted row for ${model} ${effort} on ${pair}`);
  return row;
}

/** The full equal-score decision for a mapped seat on a bounded writing shard (Claude harness). */
function decide(topModels, pair, mapped) {
  const base = { pair, topModels, harness: 'claude', seat: 'write', complexity: 'MODERATE', phase: 'implementation' };
  assert.equal(typeof router.equalScoreDecision, 'function', 'lib/router.mjs must export equalScoreDecision(mapped, options)');
  return router.equalScoreDecision(mapped, withCtx(base));
}

const keyOf = (result) => (result ? `${result.row.model} ${result.row.effort} ${result.row.score}@${result.row.est_usd_per_task}` : null);

// ---------------------------------------------------------------------------
// (a) An estimated cost still swaps, and says so
// ---------------------------------------------------------------------------

test('a cheaper candidate whose $/task is estimated still replaces a measured mapped seat, and the reason says estimated', () => {
  // fable low (54 @ $3.10) replaces opus high (52 @ $3.46); its $/task is an estimate here.
  const topModels = registry(haiku(), sonnet(), opus(), estimated(fable(), 'low'));
  const mapped = mappedSeat(topModels, 'X T3', OPUS, 'high');
  const decision = decide(topModels, 'X T3', mapped);
  assert.equal(keyOf(decision.swap), `${FABLE} low 54@3.1`, decision.reason);
  assert.equal(decision.swap.row.usd_estimated, true, 'the swapped row carries usd_estimated');
  assert.match(decision.reason, /estimated/, `the equal-score text must mark the estimated cost: ${decision.reason}`);
});

test('a measured candidate still replaces a mapped seat whose $/task is estimated, and the reason says estimated', () => {
  const topModels = registry(haiku(), sonnet(), estimated(opus(), 'high'), fable());
  const mapped = mappedSeat(topModels, 'X T3', OPUS, 'high');
  const decision = decide(topModels, 'X T3', mapped);
  assert.equal(keyOf(decision.swap), `${FABLE} low 54@3.1`, decision.reason);
  assert.match(decision.reason, /estimated/, `the equal-score text must mark the estimated cost of the replaced seat: ${decision.reason}`);
});

test('the estimate marker names the estimated side only: the measured side carries none', () => {
  const topModels = registry(haiku(), sonnet(), opus(), estimated(fable(), 'low'));
  const mapped = mappedSeat(topModels, 'X T3', OPUS, 'high');
  const reason = decide(topModels, 'X T3', mapped).reason;
  const [replacing, replaced] = reason.replace(/^equal-score: /, '').split(' replaces ');
  assert.match(replacing, /estimated/);
  assert.doesNotMatch(replaced.split('):')[0], /estimated/, `the measured replaced seat is marked estimated: ${reason}`);
});

// ---------------------------------------------------------------------------
// (b) The real registry: every printer of a swap that rests on a usd_estimated point shows `estimated`
// ---------------------------------------------------------------------------

const REAL_FLOWS = [
  { name: 'INCIDENT CRITICAL', args: ['--task', 'INCIDENT', '--complexity', 'CRITICAL'] },
  { name: 'BUG_FIX auth MODERATE', args: ['--task', 'BUG_FIX', '--area', 'auth', '--complexity', 'MODERATE'] },
];

function route(args, dir = root) {
  const run = spawnSync(process.execPath, [dir + 'bin/route.mjs', ...args], { encoding: 'utf8', cwd: dir });
  assert.equal(run.status, 0, `bin/route.mjs exited ${run.status}: ${run.stderr}`);
  return run.stdout;
}
const runFlow = (args, extra = [], dir = root) => JSON.parse(route([...args, '--flow', '--harness', 'claude', '--json', ...extra], dir));

/** The point of one (model, effort) in the real registry, or null. */
function realPoint(topModels, modelKey, effort) {
  return topModels.models.find((entry) => entry.key === modelKey)?.measured?.[effort] ?? null;
}

/** The swapped phases of a flow whose replacing or replaced point is usd_estimated in the registry. */
function estimatedSwaps(result, topModels) {
  return result.phases.filter((phase) => phase.swapped_from).map((phase) => {
    const replacing = realPoint(topModels, phase.model, phase.effort);
    const replaced = realPoint(topModels, phase.swapped_from.model, phase.swapped_from.effort);
    assert.ok(replacing && replaced, `registry points missing for ${phase.phase}`);
    return { phase, replacing: replacing.usd_estimated === true, replaced: replaced.usd_estimated === true };
  }).filter((swap) => swap.replacing || swap.replaced);
}

/**
 * What review independence adds to a flow. The margin-off flow keeps the writer's seat on the review phase (it runs no
 * swaps at all), so it is not a fair baseline by itself: the fair one is the off total with the same independence applied,
 * i.e. plus the surcharge of every independence pick. A pick costs its phase's dispatches times the gap to the seat it
 * replaces; flow totals are the sum of the phases' est_usd_phase (= dispatches x est_usd_per_task).
 */
const independenceSurcharge = (result) => result.phases
  .filter((phase) => phase.swapped_from && phase.review_independence)
  .reduce((sum, phase) => sum + (phase.est_usd_phase - phase.dispatches * phase.swapped_from.est_usd_per_task), 0);

for (const flow of REAL_FLOWS) {
  test(`the ${flow.name} Claude flow total with swaps is not above the margin-off total with the same review independence applied`, () => {
    const withSwaps = runFlow(flow.args);
    const mappedSeats = runFlow(flow.args, ['--score-margin', 'off']);
    const surcharge = independenceSurcharge(withSwaps);
    const fairOff = mappedSeats.est_total_usd + surcharge;
    assert.ok(withSwaps.est_total_usd <= fairOff + 1e-9, `flow total ${withSwaps.est_total_usd} is above the margin-off total ${mappedSeats.est_total_usd} plus the independence surcharge ${surcharge} (${fairOff})`);
  });

  test(`the ${flow.name} Claude flow: no equal-score swap costs more than the seat it replaces; only review-independence picks may`, () => {
    const result = runFlow(flow.args);
    for (const phase of result.phases.filter((entry) => entry.swapped_from)) {
      if (phase.review_independence) {
        assert.equal(phase.review_context?.reviewSeat, true, `${phase.phase}: a review-independence pick outside a review seat`);
        continue;
      }
      // A gain above the noise band (the default score margin) may cost up to the named price share more.
      const share = phase.score - phase.swapped_from.score > 2 ? router.loadMatrix().review_seat.clear_gain_price_share : 0;
      assert.ok(phase.est_usd_per_task <= phase.swapped_from.est_usd_per_task * (1 + share) + 1e-9, `${phase.phase}: the equal-score swap to ${phase.model} ${phase.effort} costs ${phase.est_usd_per_task}, above the replaced ${phase.swapped_from.est_usd_per_task}`);
    }
  });

  test(`the ${flow.name} Claude flow keeps its swaps that rest on a usd_estimated point, and every flow printer marks them estimated`, () => {
    const topModels = readJson('models/top-models.json');
    const result = runFlow(flow.args);
    const estimatedOnes = estimatedSwaps(result, topModels);
    const mappedSeats = runFlow(flow.args, ['--score-margin', 'off']);
    // Swaps stay allowed: with the margin on, at least one swap rests on an estimated point in these flows (data-driven check).
    assert.ok(estimatedOnes.length > 0 || mappedSeats.phases.every((phase) => !phase.swapped_from), 'no swap rests on an estimated point: the marker test has nothing to check');
    const text = route([...flow.args, '--flow', '--harness', 'claude']).split('\n');
    for (const { phase, replacing, replaced } of estimatedOnes) {
      assert.match(phase.equal_score, /estimated/, `${phase.phase}: the equal-score text does not mark the estimate: ${phase.equal_score}`);
      assert.equal(phase.usd_estimated, replacing, `${phase.phase}: the phase row's usd_estimated`);
      // A measured point carries no usd_estimated key (undefined): it is not an estimate, so only `true` marks one.
      assert.equal(phase.swapped_from.usd_estimated === true, replaced, `${phase.phase}: swapped_from.usd_estimated`);
      const line = text.find((candidate) => candidate.startsWith(`  ${phase.phase} — `));
      assert.ok(line && /estimated/.test(line), `${phase.phase}: the --flow text line does not mark the estimate: ${line}`);
    }
  });
}

// Every Claude point of the live registry is measured since Opus 5.6 and Sonnet 5.6, so no live swap rests on an estimated point.
// The two tests below run on a scratch copy of the package (tests/cost-registry-fixture.mjs) where Opus 5.6 `low` (59 @ $1.44,
// the cheaper seat of the X T3 phases) carries a carried, estimated $/task.
const ESTIMATED_SPEC = { carried: ['claude-opus-5-6:low'] };

test('the single-seat route --json and text mark an estimated swap (seat, equal_score.swap, equal_score.mapped, reason)', () => {
  const topModels = variantRegistry(ESTIMATED_SPEC);
  const dir = variantPackage(ESTIMATED_SPEC);
  const flow = runFlow(REAL_FLOWS[0].args, [], dir);
  const target = estimatedSwaps(flow, topModels)[0];
  assert.ok(target, 'the INCIDENT CRITICAL flow has no swap on an estimated point');
  const args = ['--task', 'INCIDENT', '--phase', target.phase.phase, '--complexity', 'CRITICAL', '--harness', 'claude'];
  const json = JSON.parse(route([...args, '--json'], dir));
  assert.equal(json.equal_score.outcome, 'swap');
  assert.match(json.equal_score.reason, /estimated/);
  assert.equal(json.equal_score.swap.usd_estimated === true, target.replacing);
  assert.equal(json.equal_score.mapped.usd_estimated === true, target.replaced);
  assert.equal(json.seat.usd_estimated === true, target.replacing);
  assert.match(route(args, dir), /equal-score: .*estimated/);
});

test('the dispatch brief (--dry-run --json) marks an estimated swap in its why lines and its seat', () => {
  const topModels = variantRegistry(ESTIMATED_SPEC);
  const dir = variantPackage(ESTIMATED_SPEC);
  const flow = runFlow(REAL_FLOWS[0].args, [], dir);
  const target = estimatedSwaps(flow, topModels).find(({ phase }) => phase.roles.includes('orchestrator') || phase.roles.includes('backend-fixer')) ?? estimatedSwaps(flow, topModels)[0];
  assert.ok(target, 'no swap on an estimated point to dispatch');
  const role = target.phase.roles[0];
  const run = spawnSync(process.execPath, [dir + 'bin/dispatch.mjs', '--task-type', 'INCIDENT', '--phase', target.phase.phase, '--role', role, '--complexity', 'CRITICAL', '--harness', 'claude', '--dry-run', '--json'], { encoding: 'utf8', cwd: dir });
  assert.equal(run.status, 0, `dispatch exited ${run.status}: ${run.stderr}`);
  const { dispatch } = JSON.parse(run.stdout);
  const equalLine = (dispatch.why ?? []).find((line) => /^equal-score: /.test(line));
  assert.ok(equalLine, `the brief carries no equal-score line: ${JSON.stringify(dispatch.why)}`);
  assert.match(equalLine, /estimated/, 'the brief equal-score line does not mark the estimate');
  assert.equal(dispatch.equal_score.seat.usd_estimated === true, target.replacing, 'the brief seat JSON usd_estimated');
  assert.equal(dispatch.equal_score.mapped.usd_estimated === true, target.replaced, 'the brief mapped JSON usd_estimated');
  const text = spawnSync(process.execPath, [dir + 'bin/dispatch.mjs', '--task-type', 'INCIDENT', '--phase', target.phase.phase, '--role', role, '--complexity', 'CRITICAL', '--harness', 'claude', '--dry-run', '--explain'], { encoding: 'utf8', cwd: dir }).stdout;
  assert.match(text.split('\n').find((line) => line.startsWith('why:')) ?? '', /equal-score: [^;]*estimated/, 'the brief text why line does not mark the estimate');
});

// ---------------------------------------------------------------------------
// (c) Control: a swap with measured cost on both sides still works, with no marker
// ---------------------------------------------------------------------------

test('control: a measured cheaper candidate replaces a measured mapped seat (fable low replaces opus high), unmarked', () => {
  const topModels = R1();
  const mapped = mappedSeat(topModels, 'X T3', OPUS, 'high');
  const decision = decide(topModels, 'X T3', mapped);
  assert.equal(keyOf(decision.swap), `${FABLE} low 54@3.1`, decision.reason);
  assert.match(decision.reason, /equal-score: /);
  assert.doesNotMatch(decision.reason, /estimated/, 'a measured swap must not mention an estimate');
  assert.notEqual(decision.swap.row.usd_estimated, true);
});

test('control: an estimated point on an unrelated effort neither blocks nor marks a measured swap', () => {
  const topModels = registry(haiku(), sonnet(), opus(), estimated(fable(), 'high'));
  const mapped = mappedSeat(topModels, 'X T3', OPUS, 'high');
  const decision = decide(topModels, 'X T3', mapped);
  assert.equal(keyOf(decision.swap), `${FABLE} low 54@3.1`, decision.reason);
  assert.doesNotMatch(decision.reason, /estimated/);
});
