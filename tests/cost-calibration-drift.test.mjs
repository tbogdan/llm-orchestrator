import './state-preload.mjs';
// The stored cost bands of registries/routing-matrix.json cost_discipline are derived from the live registry by the rule in
// `cost_discipline.calibration` (calibratedCostBands in lib/router.mjs). A promoted or repriced model moves the basket mean;
// this test fails until the stored bands are rewritten, so the band cannot go stale.
import test from 'node:test';
import assert from 'node:assert/strict';
import { calibratedCostBands, loadMatrix, costBand } from '../lib/router.mjs';

const stored = (matrix) => ({
  default: matrix.cost_discipline,
  ...Object.fromEntries(Object.entries(matrix.cost_discipline.by_ladder ?? {}).map(([ladder, band]) => [ladder, band])),
});
const figures = (band) => ({
  healthy_band_usd_per_task: band.healthy_band_usd_per_task,
  too_expensive_above_usd_per_task: band.too_expensive_above_usd_per_task,
  too_cheap_below_usd_per_task: band.too_cheap_below_usd_per_task,
});

test('every stored cost band equals the band recomputed from the live registry', () => {
  const matrix = loadMatrix();
  const derived = calibratedCostBands(matrix);
  const have = stored(matrix);
  assert.deepEqual(Object.keys(derived).sort(), Object.keys(have).sort());
  for (const [name, band] of Object.entries(derived)) {
    const { basket_mean_usd_per_task: mean, ...expected } = band;
    assert.deepEqual(figures(have[name]), expected, `band "${name}" is stale: rewrite it to ${JSON.stringify(expected)} (basket mean $${mean} per task)`);
  }
});

test('costBand serves the recomputed figures for the claude and codex ladders', () => {
  const derived = calibratedCostBands();
  assert.deepEqual(costBand({ harness: 'claude' }).healthy_band_usd_per_task, derived.default.healthy_band_usd_per_task);
  assert.deepEqual(costBand({ harness: 'codex' }).healthy_band_usd_per_task, derived.codex.healthy_band_usd_per_task);
  assert.equal(costBand({ harness: 'codex' }).too_cheap_below_usd_per_task, derived.codex.too_cheap_below_usd_per_task);
});

test('the rule is data: a heavier multiple moves the recomputed ceiling, and an absent rule is refused', () => {
  const matrix = structuredClone(loadMatrix());
  const base = calibratedCostBands(matrix).default.too_expensive_above_usd_per_task;
  matrix.cost_discipline.calibration.multiples.too_expensive *= 2;
  assert.ok(calibratedCostBands(matrix).default.too_expensive_above_usd_per_task > base);
  delete matrix.cost_discipline.calibration;
  assert.throws(() => calibratedCostBands(matrix), /calibration is missing/);
});

test('the rule names no model: the registry keys appear nowhere in the calibration block', () => {
  const text = JSON.stringify(loadMatrix().cost_discipline);
  for (const model of loadMatrix().models ?? []) assert.ok(!text.includes(model.key ?? '\u0000'));
  assert.doesNotMatch(text, /opus|sonnet|haiku|gpt|fable|gemini|deepseek|kimi/i);
});
