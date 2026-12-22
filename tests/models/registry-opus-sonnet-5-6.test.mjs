// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// Registry data for Claude Opus 5.6 and Sonnet 5.6 (RED spec). Both are promoted from candidates to incumbents that
// supersede the 5.5 models of their family. The 5.5 models stay routable as incumbent fallbacks: no lifecycle flag.
//
// Source of truth for the measured points: Artificial Analysis v5.1, read 2026-12-22,
// https://artificialanalysis.ai/models/comparisons/claude-opus-5-6-vs-claude-sonnet-5-6 (measured, not estimated).
// Reads models/top-models.json and registries/routing-matrix.json with node:fs, and bin/route.mjs --json for the live seats.
// No network.
import '../state-preload.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { seatFor } from '../../lib/seats.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const readJson = (path) => JSON.parse(readFileSync(root + path, 'utf8'));
const COMPARISON = 'https://artificialanalysis.ai/models/comparisons/claude-opus-5-6-vs-claude-sonnet-5-6';
const OPUS_56 = 'claude-opus-5-6';
const SONNET_56 = 'claude-sonnet-5-6';
const OPUS_55 = 'claude-opus-5-5';
const SONNET_55 = 'claude-sonnet-5-5';
const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];

const topModels = readJson('models/top-models.json');
/** The models-array entry of a key; a key missing from the array fails with its name, not a TypeError. */
function byKey(key) {
  const entry = topModels.models.find((model) => model.key === key);
  assert.ok(entry, `${key} is not in the models array of models/top-models.json`);
  return entry;
}

/** The live seat of one route.mjs call, as the JSON the CLI prints (`seat` is the dispatch seat, `equal_score` its decision). */
function route(args) {
  const result = spawnSync(process.execPath, [root + 'bin/route.mjs', ...args, '--json'], { encoding: 'utf8', cwd: root, env: process.env });
  assert.equal(result.status, 0, `route ${args.join(' ')} exited ${result.status}: ${result.stderr || result.stdout}`);
  return JSON.parse(result.stdout);
}
const seatOf = (json) => ({ model: json.seat?.model ?? null, effort: json.seat?.effort ?? null });

// ---------------------------------------------------------------------------
// D1: admission, ladder, supersession, tier, and no lifecycle flag
// ---------------------------------------------------------------------------

test('D1 Opus 5.6 and Sonnet 5.6 are incumbents in the models array, not candidates', () => {
  for (const key of [OPUS_56, SONNET_56]) {
    assert.ok(byKey(key), `${key} is in models`);
    assert.equal(byKey(key).admission, 'incumbent', `${key} admission`);
    assert.equal(topModels.candidates.some((entry) => entry.key === key), false, `${key} is no longer a candidate`);
  }
});

test('D1 both 5.6 models sit on the claude ladder with their own key as the Claude API id', () => {
  for (const key of [OPUS_56, SONNET_56]) {
    assert.equal(byKey(key).ladder, 'claude', `${key} ladder`);
    assert.equal(byKey(key).api_ids.claude, key, `${key} api_ids.claude`);
  }
});

test('D1 Opus 5.6 supersedes Opus 5.5 and Sonnet 5.6 supersedes Sonnet 5.5', () => {
  assert.equal(byKey(OPUS_56).supersedes, OPUS_55);
  assert.equal(byKey(SONNET_56).supersedes, SONNET_55);
});

test('D1 Opus 5.6 takes tier X and Sonnet 5.6 tier S, each eligible for its own tier only', () => {
  assert.equal(byKey(OPUS_56).tier, 'X');
  assert.deepEqual(byKey(OPUS_56).eligible_tiers, ['X']);
  assert.equal(byKey(SONNET_56).tier, 'S');
  assert.deepEqual(byKey(SONNET_56).eligible_tiers, ['S']);
});

test('D1 neither 5.5 nor 5.6 model carries a lifecycle flag, and both 5.5 models stay incumbents', () => {
  for (const key of [OPUS_55, SONNET_55, OPUS_56, SONNET_56]) {
    assert.equal('lifecycle' in byKey(key), false, `${key} has no lifecycle flag`);
  }
  assert.equal(byKey(OPUS_55).admission, 'incumbent');
  assert.equal(byKey(SONNET_55).admission, 'incumbent');
});

// ---------------------------------------------------------------------------
// D2: measured points, exactly as published; no usd_estimated; the comparison URL is cited
// ---------------------------------------------------------------------------

test('D2 Opus 5.6 measured points are the published scores and $/task, to the cent', () => {
  const expected = { low: [59, 1.44], medium: [59, 1.62], high: [61, 2.20], xhigh: [62, 3.48], max: [65, 11.56] };
  for (const [effort, [score, usd]] of Object.entries(expected)) {
    assert.equal(byKey(OPUS_56).measured[effort].score, score, `Opus 5.6 ${effort} score`);
    assert.equal(byKey(OPUS_56).measured[effort].usd_per_task, usd, `Opus 5.6 ${effort} $/task`);
  }
});

test('D2 Sonnet 5.6 measured points are the published scores and $/task, to the cent', () => {
  const expected = { low: [46, 0.56], medium: [49, 0.74], high: [54, 1.42], xhigh: [57, 2.83], max: [59, 7.89] };
  for (const [effort, [score, usd]] of Object.entries(expected)) {
    assert.equal(byKey(SONNET_56).measured[effort].score, score, `Sonnet 5.6 ${effort} score`);
    assert.equal(byKey(SONNET_56).measured[effort].usd_per_task, usd, `Sonnet 5.6 ${effort} $/task`);
  }
});

test('D2 no 5.6 point is flagged usd_estimated, and no 5.6 point is an estimate', () => {
  for (const key of [OPUS_56, SONNET_56]) {
    for (const effort of EFFORTS) {
      assert.notEqual(byKey(key).measured[effort].usd_estimated, true, `${key} ${effort} is measured, not estimated`);
    }
    assert.equal(byKey(key).estimated ?? null, null, `${key} carries no estimated block`);
  }
});

test('D2 each 5.6 model cites the Artificial Analysis comparison page among its sources', () => {
  assert.ok(byKey(OPUS_56).sources.includes(COMPARISON), 'Opus 5.6 sources');
  assert.ok(byKey(SONNET_56).sources.includes(COMPARISON), 'Sonnet 5.6 sources');
});

test('D2 the 5.6 prices are the published list prices: Opus $4/$20, Sonnet $2/$10 per MTok', () => {
  assert.equal(byKey(OPUS_56).price.input_usd_per_mtok, 4);
  assert.equal(byKey(OPUS_56).price.output_usd_per_mtok, 20);
  assert.equal(byKey(SONNET_56).price.input_usd_per_mtok, 2);
  assert.equal(byKey(SONNET_56).price.output_usd_per_mtok, 10);
});

// ---------------------------------------------------------------------------
// D3: thinking control of Opus 5.6 (the T3 effort mapping and always-on thinking, as 5.5 has them)
// ---------------------------------------------------------------------------

test('D3 Opus 5.6 maps the X T3 thinking level to medium, as Opus 5.5 does', () => {
  assert.deepEqual(byKey(OPUS_56).thinking.tier_effort, { X: { T3: 'medium' } });
});

test('D3 Opus 5.6 thinking is always on, with the levels low through max', () => {
  assert.equal(byKey(OPUS_56).thinking.always_on, true);
  assert.deepEqual(byKey(OPUS_56).thinking.levels, ['low', 'medium', 'high', 'xhigh', 'max']);
});

// ---------------------------------------------------------------------------
// D4: the live seats the CLI prints for the claude harness (no risk area, MODERATE work)
// ---------------------------------------------------------------------------

test('D4 the X T4 review seat (FEATURE review flow) is claude-opus-5-6 at xhigh', () => {
  const flow = route(['--task', 'FEATURE', '--phase', 'review', '--complexity', 'MODERATE', '--harness', 'claude', '--flow', '--score-margin', 'off', '--area', 'auth']);
  const review = flow.phases.find((phase) => phase.phase === 'review');
  assert.equal(review.pair, 'X T4', 'the review phase is seated at X T4');
  assert.equal(review.model, OPUS_56);
  assert.equal(review.effort, 'xhigh');
});

test('D4 the X T3 seats (implementation, tdd, mechanical) are claude-opus-5-6 at medium', () => {
  const flow = route(['--task', 'FEATURE', '--phase', 'review', '--complexity', 'MODERATE', '--harness', 'claude', '--flow', '--score-margin', 'off', '--area', 'auth']);
  const xT3 = flow.phases.filter((phase) => phase.pair === 'X T3');
  assert.ok(xT3.length >= 3, `the flow has X T3 seats: ${xT3.map((phase) => phase.phase).join(', ')}`);
  for (const phase of xT3) {
    assert.equal(phase.model, OPUS_56, `${phase.phase} X T3 model`);
    assert.equal(phase.effort, 'medium', `${phase.phase} X T3 effort`);
  }
});

test('D4 the FEATURE flow estimate names claude-opus-5-6 for the X seats and never claude-opus-5-5', () => {
  const result = spawnSync(process.execPath, [root + 'bin/route.mjs', '--task', 'FEATURE', '--phase', 'review', '--complexity', 'MODERATE', '--harness', 'claude', '--flow', '--score-margin', 'off', '--area', 'auth'], { encoding: 'utf8', cwd: root, env: process.env });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.match(result.stdout, /claude-opus-5-6/);
  assert.doesNotMatch(result.stdout, /claude-opus-5-5/);
});

test('D4 the S T3 seat is claude-sonnet-5-6 at high', () => {
  // The plan phase of a FEATURE flow is seated at S T3 (the S T3 mapping of the matrix).
  const flow = route(['--task', 'FEATURE', '--phase', 'review', '--complexity', 'MODERATE', '--harness', 'claude', '--flow', '--score-margin', 'off', '--area', 'auth']);
  const plan = flow.phases.find((phase) => phase.phase === 'plan');
  assert.equal(plan.pair, 'S T3');
  assert.equal(plan.model, SONNET_56);
  assert.equal(plan.effort, 'high');
});

test('D4 the S T2 seat is claude-sonnet-5-6 at medium', () => {
  const json = route(['--task', 'FEATURE', '--phase', 'implementation', '--complexity', 'MODERATE', '--harness', 'claude']);
  assert.equal(json.pair, 'S T2');
  assert.deepEqual(seatOf(json), { model: SONNET_56, effort: 'medium' });
});

test('D4 the S T1 and X T2 mappings name the 5.6 models at low and medium (seats derived from the registry)', () => {
  // No CLI task in this release seats S T1 or X T2 directly, so the seat derived from the registry is the source.
  const matrix = readJson('registries/routing-matrix.json');
  assert.deepEqual(seatFor(topModels, matrix, { ladder: 'claude', pair: 'S T1' }), { model: SONNET_56, effort: 'low' });
  assert.deepEqual(seatFor(topModels, matrix, { ladder: 'claude', pair: 'X T2' }), { model: OPUS_56, effort: 'medium' });
});

test('D4 the X T3 mapping of the matrix is claude-opus-5-6 at medium, not Opus 5.5', () => {
  const matrix = readJson('registries/routing-matrix.json');
  assert.deepEqual(seatFor(topModels, matrix, { ladder: 'claude', pair: 'X T3' }), { model: OPUS_56, effort: 'medium' });
  assert.deepEqual(seatFor(topModels, matrix, { ladder: 'claude', pair: 'X T4' }), { model: OPUS_56, effort: 'xhigh' });
});

// ---------------------------------------------------------------------------
// D5: the Opus 5.6 xhigh point clears the writer's review bar (medium + 3)
// ---------------------------------------------------------------------------

test('D5 Opus 5.6 xhigh (62) is at least 3 points above Opus 5.6 medium (59): the same-model review bar is met', () => {
  const medium = byKey(OPUS_56).measured.medium.score;
  const xhigh = byKey(OPUS_56).measured.xhigh.score;
  assert.ok(xhigh >= medium + 3, `xhigh ${xhigh} >= medium ${medium} + 3`);
});
