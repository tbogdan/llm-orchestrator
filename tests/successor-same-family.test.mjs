// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// Same-family successors (RED spec). A newer model that supersedes a predecessor of its own family is preferred at an
// equal score, and at a price within registries/routing-matrix.json `successor_preference`.max_price_share (25%) above
// the mapped seat, instead of only at a strictly higher score. The estimated cost of a successor does not stop it;
// an estimated SCORE does, on a critical seat. Review independence is not a model change alone: the same model at a
// higher thinking level may review its own writer's work (a new status, `effort`, distinct from `none`).
//
// Every registry here is a small synthetic one (the shape of models/top-models.json entries) built by the helper below,
// so the values are controlled. Functions under test: lib/router.mjs equalScoreDecision / equalScoreSwap / rankModels,
// and bin/dispatch.mjs for the residual-limit line. Assumed API (not yet in lib/): the independence status value 'effort'.
import './state-preload.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

import { admittedModels, equalScoreDecision, equalScoreSwap, rankModels } from '../lib/router.mjs';
import { validate } from './schema-validator.mjs';
import { withCtx } from './review-seat-fixtures.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const readJson = (path) => JSON.parse(readFileSync(root + path, 'utf8'));
const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];

const PRED = 'claude-opus-5-5';
const SUCC = 'claude-opus-5-6';
const OTHER = 'gpt-6-sol-x';

// ---------------------------------------------------------------------------
// Fixture builder
// ---------------------------------------------------------------------------

/**
 * A registry model. `measured` maps an effort to [score, usd] (a third `true` element marks the $/task as estimated,
 * `usd_estimated`); `estimated` maps an effort to [score, usd] (the score itself is an estimate, the bridge model's).
 */
function model({ key, provider = 'anthropic', ladder = 'claude', tier = 'X', measured = {}, estimated = {}, supersedes = null, caps = {}, cacheRead = 0.2, observed = '2026-12-09' }) {
  const points = Object.fromEntries(EFFORTS.map((effort) => [effort, { score: null, usd_per_task: null }]));
  for (const [effort, [score, usd, costEstimated = false]] of Object.entries(measured)) {
    points[effort] = costEstimated === true ? { score, usd_per_task: usd, usd_estimated: true } : { score, usd_per_task: usd };
  }
  const entry = {
    key, display_name: key, provider, ladder, admission: 'incumbent', tier, eligible_tiers: [tier],
    api_ids: { codex: ladder === 'codex' ? key : null, claude: ladder === 'claude' ? key : null, opencode: null, kilo: null },
    canonical_api_id: key, context_window: null, max_output_tokens: null,
    // An X model maps its T3 thinking level to medium, as Opus 5.5 does in the registry (thinking.tier_effort).
    thinking: { control: 'effort', levels: EFFORTS, always_on: false, ...(tier === 'X' ? { tier_effort: { X: { T3: 'medium' } } } : {}) },
    price: { input_usd_per_mtok: 4, output_usd_per_mtok: 20, cache_read_usd_per_mtok: cacheRead, cache_write_multiplier: 1.25 },
    long_context_surcharge: null, measured: points, indices: { thinking_cost_index: {}, marginal_thinking: {} },
    caps: { max_effort: 'max', share_max: null, ...caps }, notes: [], sources: [], observed_at: observed, price_as_of: observed, price_source: 'fixture',
  };
  if (Object.keys(estimated).length > 0) {
    entry.estimated = Object.fromEntries(Object.entries(estimated).map(([effort, [score, usd]]) => [effort, { score, usd_per_task: usd, bridges: [] }]));
  }
  if (supersedes) entry.supersedes = supersedes;
  return entry;
}
const registry = (...models) => ({ schema_version: 1, models: [...models].sort((a, b) => a.key.localeCompare(b.key)) });

/** The predecessor: Opus 5.5 at medium, 45 @ $2.91 (the X T3 seat today). */
const predecessor = (extra = {}) => model({ key: PRED, measured: { medium: [45, 2.91] }, caps: { max_effort: 'xhigh' }, ...extra });

/** The mapped seat of a pair: the admitted row of one model at one effort, as rankModels gives it. */
function mappedRow(topModels, key, effort = 'medium', { pair = 'X T3', harness = 'claude', ...options } = {}) {
  const row = admittedModels(rankModels({ pair, topModels, harness, ...options })).find((candidate) => candidate.model === key && candidate.effort === effort);
  assert.ok(row, `the fixture maps no admitted row for ${key} ${effort} on ${pair}`);
  return row;
}

/** A write-seat decision on a bounded MODERATE implementation shard, the defaults every test shares. */
function decide(topModels, mapped, overrides = {}) {
  const { harness = 'claude', ...rest } = overrides;
  return equalScoreDecision(mapped, withCtx({ pair: 'X T3', topModels, harness, seat: 'write', complexity: 'MODERATE', phase: 'implementation', ...rest }));
}

// ---------------------------------------------------------------------------
// S1: equal score, equal price: the newer same-family successor wins
// ---------------------------------------------------------------------------

test('S1 a successor at an equal score and an equal price replaces its predecessor (a newer same-family model wins a tie)', () => {
  const topModels = registry(predecessor(), model({ key: SUCC, measured: { medium: [45, 2.91] }, supersedes: PRED, caps: { max_effort: 'xhigh' } }));
  const mapped = mappedRow(topModels, PRED);
  const result = equalScoreSwap(mapped, withCtx({ pair: 'X T3', topModels, harness: 'claude', seat: 'write', complexity: 'MODERATE', phase: 'implementation' }));
  assert.ok(result, 'the successor is taken: a tie with the predecessor is no longer a keep');
  assert.equal(result.row.model, SUCC);
  assert.equal(result.row.effort, 'medium');
});

test('S1 the reason line names the predecessor the successor replaces', () => {
  const topModels = registry(predecessor(), model({ key: SUCC, measured: { medium: [45, 2.91] }, supersedes: PRED, caps: { max_effort: 'xhigh' } }));
  const decision = decide(topModels, mappedRow(topModels, PRED));
  assert.equal(decision.swap?.row.model, SUCC, `outcome ${decision.outcome}: ${decision.reason}`);
  assert.match(decision.reason, new RegExp(PRED), 'the reason names the predecessor it replaces');
  assert.match(decision.reason, new RegExp(SUCC), 'the reason names the successor');
});

// ---------------------------------------------------------------------------
// S2: a similar price: up to +25% over the mapped cost, the successor still wins; +41% does not
// ---------------------------------------------------------------------------

test('S2 a successor at an equal score and up to 25% more per task (3.50 against 2.91, +20%) still wins', () => {
  const topModels = registry(predecessor(), model({ key: SUCC, measured: { medium: [45, 3.5] }, supersedes: PRED, caps: { max_effort: 'xhigh' } }));
  const decision = decide(topModels, mappedRow(topModels, PRED));
  assert.equal(decision.swap?.row.model, SUCC, `outcome ${decision.outcome}: ${decision.reason}`);
});

test('S2 a successor at an equal score and about 41% more per task (4.10 against 2.91) does not win', () => {
  const topModels = registry(predecessor(), model({ key: SUCC, measured: { medium: [45, 4.1] }, supersedes: PRED, caps: { max_effort: 'xhigh' } }));
  const decision = decide(topModels, mappedRow(topModels, PRED));
  assert.equal(decision.swap, null, `the successor costs more than the band allows: ${decision.reason}`);
});

test('S2 the successor_preference band is in registries/routing-matrix.json at max_price_share 0.25, with a reason', () => {
  const band = readJson('registries/routing-matrix.json').successor_preference;
  assert.ok(band, 'registries/routing-matrix.json has a successor_preference key');
  assert.equal(band.max_price_share, 0.25);
  assert.equal(typeof band.reason, 'string');
  assert.ok(band.reason.length > 0);
});

test('S2 the routing-matrix schema accepts a successor_preference band and rejects a negative or non-numeric share', () => {
  const schema = readJson('schemas/routing-matrix.schema.json');
  const matrix = readJson('registries/routing-matrix.json');
  const withBand = (band) => ({ ...structuredClone(matrix), successor_preference: band });
  assert.deepEqual(validate(schema, withBand({ max_price_share: 0.25, reason: 'a newer same-family model at a similar price' })), []);
  assert.ok(validate(schema, withBand({ max_price_share: -0.1, reason: 'x' })).length > 0, 'a negative share is refused');
  assert.ok(validate(schema, withBand({ max_price_share: '0.25', reason: 'x' })).length > 0, 'a string share is refused');
});

// ---------------------------------------------------------------------------
// S3: an estimated cost does not stop the successor; its figure is marked estimated
// ---------------------------------------------------------------------------

test('S3 a successor whose $/task is estimated (usd_estimated) at an equal score still wins', () => {
  const topModels = registry(predecessor(), model({ key: SUCC, measured: { medium: [45, 2.91, true] }, supersedes: PRED, caps: { max_effort: 'xhigh' } }));
  const decision = decide(topModels, mappedRow(topModels, PRED));
  assert.equal(decision.swap?.row.model, SUCC, `outcome ${decision.outcome}: ${decision.reason}`);
});

test('S3 the reason marks the successor figure as estimated: "~$" and the word estimated', () => {
  const topModels = registry(predecessor(), model({ key: SUCC, measured: { medium: [45, 2.91, true] }, supersedes: PRED, caps: { max_effort: 'xhigh' } }));
  const decision = decide(topModels, mappedRow(topModels, PRED));
  assert.equal(decision.swap?.row.model, SUCC, `outcome ${decision.outcome}: ${decision.reason}`);
  assert.match(decision.reason, /~\$/, decision.reason);
  assert.match(decision.reason, new RegExp(`${SUCC} medium \\(score 45, ~\\$2\\.91/task estimated\\)`), decision.reason);
});

// ---------------------------------------------------------------------------
// S4: critical seats: an estimated SCORE is refused; a measured score with an estimated cost is promoted
// ---------------------------------------------------------------------------

test('S4 on a critical (independent review) seat a successor with a MEASURED score and an estimated cost is promoted', () => {
  const topModels = registry(predecessor(), model({ key: SUCC, measured: { medium: [45, 2.91, true] }, supersedes: PRED, caps: { max_effort: 'xhigh' } }));
  const decision = decide(topModels, mappedRow(topModels, PRED), { independentReview: true });
  assert.equal(decision.swap?.row.model, SUCC, `outcome ${decision.outcome}: ${decision.reason}`);
});

test('S4 on a critical (independent review) seat a successor whose SCORE is estimated is still refused', () => {
  const topModels = registry(predecessor(), model({ key: SUCC, estimated: { medium: [45, 2.91] }, supersedes: PRED, caps: { max_effort: 'xhigh' } }));
  const decision = decide(topModels, mappedRow(topModels, PRED), { independentReview: true });
  assert.notEqual(decision.swap?.row.model, SUCC, `an estimated score never takes a critical seat: ${decision.reason}`);
});

// ---------------------------------------------------------------------------
// S5: list price: a higher cache-read list price does not block a successor whose per-task cost is in the band
// ---------------------------------------------------------------------------

test('S5 a successor with a HIGHER cache-read list price but an in-band per-task cost is still preferred', () => {
  // Same input and output list prices as the predecessor (the succession gate reads them), cache read 0.5 against 0.2.
  // Per-task cost 3.00 is within 25% of 2.91, and the score is equal: the successor is ranked ahead of its predecessor.
  const topModels = registry(predecessor(), model({ key: SUCC, measured: { medium: [45, 3.0] }, supersedes: PRED, cacheRead: 0.5, caps: { max_effort: 'xhigh' } }));
  const ranked = admittedModels(rankModels({ pair: 'X T3', topModels, harness: 'claude' }));
  assert.equal(ranked[0]?.model, SUCC, `the successor leads the ranking: ${ranked.map((row) => `${row.model} ${row.effort}`).join(', ')}`);
});

// ---------------------------------------------------------------------------
// S6: no cross-family swap by recency: another family at an equal score and price is not preferred
// ---------------------------------------------------------------------------

test('S6 a model of another family, newer, at an equal score and the same price is NOT preferred by recency', () => {
  const other = model({ key: OTHER, provider: 'openai', ladder: 'codex', measured: { medium: [45, 2.91] }, observed: '2026-12-22' });
  const topModels = registry(predecessor(), other);
  const mapped = mappedRow(topModels, PRED);
  const decision = decide(topModels, mapped, { harness: null });
  assert.equal(decision.swap, null, `a different family is not a successor: ${decision.reason}`);
});

// ---------------------------------------------------------------------------
// R1-R4: the same model at a higher thinking level may review its own writer's work
// ---------------------------------------------------------------------------

/**
 * Opus 5.6 as writer and reviewer candidate: medium 59 (the writer's), xhigh 62 at $6.90 (2.1x a $3.60 medium, a ceiling
 * the fixture sets so that 2x covers it), high 61 at $3.90, low 58. `caps.max_effort` sets the highest effort on offer.
 */
function opus56(caps = { max_effort: 'xhigh' }, points = {}) {
  return model({
    key: 'claude-opus-5-6', tier: 'X', caps,
    measured: { low: [58, 1.0], medium: [59, 3.6], high: [61, 3.9], xhigh: [62, 6.9], max: [65, 11.4], ...points },
  });
}

test('R1 the same model at a higher thinking level may review: Opus 5.6 medium (59) writes, Opus 5.6 xhigh (62) reviews', () => {
  const topModels = registry(opus56());
  const mapped = mappedRow(topModels, 'claude-opus-5-6', 'medium', { reviewSeat: true });
  const decision = decide(topModels, mapped, { seat: 'review', phase: 'review', writerModel: 'claude-opus-5-6', writerEffort: 'medium' });
  assert.equal(decision.swap?.row.model, 'claude-opus-5-6', `outcome ${decision.outcome}: ${decision.reason}`);
  assert.equal(decision.swap?.row.effort, 'xhigh');
});

test('R1 the independence status is a new value, "effort", distinct from "none"; the text says it rests on a higher thinking level of the same model', () => {
  const topModels = registry(opus56());
  const mapped = mappedRow(topModels, 'claude-opus-5-6', 'medium', { reviewSeat: true });
  const decision = decide(topModels, mapped, { seat: 'review', phase: 'review', writerModel: 'claude-opus-5-6', writerEffort: 'medium' });
  assert.equal(decision.independence, 'effort', `independence was ${decision.independence}: ${decision.reason}`);
  assert.notEqual(decision.independence, 'none');
  assert.match(decision.reason, /higher thinking level/i, decision.reason);
  assert.match(decision.reason, /same model/i, decision.reason);
});

test('R2 the same model at the same effort as the writer is refused as reviewer (writer high, candidates medium and high)', () => {
  const topModels = registry(opus56({ max_effort: 'high' }));
  const mapped = mappedRow(topModels, 'claude-opus-5-6', 'medium', { reviewSeat: true });
  const decision = decide(topModels, mapped, { seat: 'review', phase: 'review', writerModel: 'claude-opus-5-6', writerEffort: 'high' });
  assert.equal(decision.swap, null, `the writer's own effort is no review: ${decision.reason}`);
  assert.equal(decision.independence, 'none');
  assert.match(decision.reason, /review independence: none within the ceiling/);
});

test('R2 the same model at a LOWER effort than the writer is refused as reviewer (writer high, medium on offer)', () => {
  const topModels = registry(opus56({ max_effort: 'high' }));
  const mapped = mappedRow(topModels, 'claude-opus-5-6', 'medium', { reviewSeat: true });
  const decision = decide(topModels, mapped, { seat: 'review', phase: 'review', writerModel: 'claude-opus-5-6', writerEffort: 'high' });
  assert.notEqual(decision.swap?.row.effort, 'medium', `medium is below the writer's high: ${decision.reason}`);
  assert.notEqual(decision.independence, 'effort');
});

test('R3 when no other model and no higher effort clears the bar, the status stays "none within the ceiling"', () => {
  // xhigh 62 is above the bar 62 but costs $9.00, over 2x the mapped $3.60; there is no high point and no other model.
  const topModels = registry(opus56({ max_effort: 'xhigh' }, { high: [null, null], xhigh: [62, 9.0] }));
  const mapped = mappedRow(topModels, 'claude-opus-5-6', 'medium', { reviewSeat: true });
  const decision = decide(topModels, mapped, { seat: 'review', phase: 'review', writerModel: 'claude-opus-5-6', writerEffort: 'medium' });
  assert.equal(decision.swap, null, `nothing clears the ceiling: ${decision.reason}`);
  assert.equal(decision.independence, 'none');
  assert.match(decision.reason, /review independence: none within the ceiling/);
});

test('R4 the writer at max effort has no higher effort: behaviour as today, status "none"', () => {
  const topModels = registry(opus56({ max_effort: 'max' }));
  const mapped = mappedRow(topModels, 'claude-opus-5-6', 'medium', { reviewSeat: true });
  const decision = decide(topModels, mapped, { seat: 'review', phase: 'review', writerModel: 'claude-opus-5-6', writerEffort: 'max' });
  assert.equal(decision.swap, null, `no effort above max: ${decision.reason}`);
  assert.equal(decision.independence, 'none');
  assert.match(decision.reason, /review independence: none within the ceiling/);
});

// ---------------------------------------------------------------------------
// R5: the residual-limit line of bin/dispatch.mjs
// ---------------------------------------------------------------------------

test('R5 the residual-limit line is NOT printed for a review seat that is the writer\'s model at a higher effort', () => {
  const dir = mkdtempSync(join(tmpdir(), 'successor-residual-'));
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('LLM_ORCHESTRATOR_') && !name.startsWith('CLAUDE')));
  const result = spawnSync(process.execPath, [root + 'bin/dispatch.mjs', '--task-type', 'FEATURE', '--phase', 'review', '--role', 'code-reviewer', '--area', 'none',
    '--complexity', 'MODERATE', '--harness', 'claude', '--writer-model', 'claude-opus-5-6', '--writer-effort', 'medium', '--dry-run', '--explain', '--project', dir],
  { encoding: 'utf8', cwd: dir, env: { ...env, LLM_ORCHESTRATOR_STATE: join(dir, 'state') } });
  assert.equal(result.status, 0, `dispatch exited ${result.status}: ${result.stderr || result.stdout}`);
  assert.doesNotMatch(result.stdout, /residual limit: this review seat runs on the writer's own model/);
});

test('R5 control: the residual-limit line IS printed when the seat is the writer\'s model at the writer\'s effort (codex writer)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'successor-residual-control-'));
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('LLM_ORCHESTRATOR_') && !name.startsWith('CLAUDE')));
  const result = spawnSync(process.execPath, [root + 'bin/dispatch.mjs', '--task-type', 'FEATURE', '--phase', 'review', '--role', 'code-reviewer', '--area', 'none',
    '--complexity', 'CRITICAL', '--harness', 'codex', '--writer-model', 'gpt-6-2-sol', '--writer-effort', 'xhigh', '--dry-run', '--explain', '--project', dir],
  { encoding: 'utf8', cwd: dir, env: { ...env, LLM_ORCHESTRATOR_STATE: join(dir, 'state') } });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /residual limit: this review seat runs on the writer's own model \(gpt-6\.2-sol\)/);
});

