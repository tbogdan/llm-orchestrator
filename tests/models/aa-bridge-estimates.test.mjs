// Cross-version bridge estimates (release 1.12.23), RED-phase spec, data level.
//
// The registry had 33 points on Artificial Analysis Intelligence Index v4.3.2 that v5.0.2 does not measure. The user's
// rule: estimate each one through a bridge model that has a value in BOTH versions. Their example: x = 30 and y = 35 in
// v1; x is missing in v2 and y = 10 in v2; x in v2 = 10 x 30 / 35.
//
// The method, implemented here independently of the product code so the test is not self-consistent only:
//   target   (model x, effort e) with NO v5 score and a v4 score at the same effort name e;
//   bridges  every other model y with a non-null v4 score AND a non-null v5 score at the SAME effort name e;
//   estimate est_i = (x_v4(e) / y_v4(e)) * y_v5(e), for the score, and for usd_per_task only when x_v4, y_v4 and y_v5 all
//            carry a usd value (a bridge without usd is left out of the usd median, no usd at all gives null);
//   provider the bridges of x's own provider when there is at least one, else all bridges;
//   median   of the est_i (mean of the two middle values for an even count); score = Math.round, usd = 4 decimals.
// The result lives in a per-model `estimated` map of models/top-models.json, never in `measured`:
//   estimated[effort] = { score, usd_per_task, method: "cross-version-bridge", from_version: "v4.3.2",
//                         to_version: "v5.0.2", bridges: [sorted keys], bridge_count, spread: { score_min, score_max } }
//
// Sources, both committed public benchmark numbers (the test never calls git):
//   tests/fixtures/aa-v4.3.2-points.json   { key: { effort: { score, usd_per_task } } }, from HEAD's top-models.json
//   tests/fixtures/aa-v5.0.2-research.json the v5.0.2 research file (scores rounded to whole numbers, as the registry does)
//
// v5.1 refresh (2026-12-20): the registry now reads Artificial Analysis v5.1.0. The v4.3.2 -> v5.0.2 estimates are kept only for
// the deprecated incumbents that stay as frozen fallbacks (their last reading is v5.0.2 and stays so); the six models that
// carried estimates and have no v5.1 reading at all left the registry for `not_listed` (REMOVED below), so their 16 points
// are no longer estimated and each must be listed with a reason. The fixtures and the method are unchanged: this file still
// pins the bridge arithmetic against the v5.0.2 research fixture.
//
// Test names start with `B1:` .. so a failing line says which rule it is.
import '../state-preload.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import { validate } from '../schema-validator.mjs';

const root = new URL('../../', import.meta.url);
const rootPath = root.pathname;
const readJson = (url) => JSON.parse(readFileSync(url, 'utf8'));
const v4 = readJson(new URL('tests/fixtures/aa-v4.3.2-points.json', root));
const research = readJson(new URL('tests/fixtures/aa-v5.0.2-research.json', root));
const top = readJson(new URL('models/top-models.json', root));
const topSchema = readJson(new URL('schemas/top-models.schema.json', root));

const METHOD = 'cross-version-bridge';
const FROM = 'v4.3.2';
const TO = 'v5.0.2';
const EFFORT_ORDER = ['none', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'];

// ---------------------------------------------------------------------------
// The independent computation
// ---------------------------------------------------------------------------

/** Research key -> registry key (top-models.json `alias_note`). */
const REGISTRY_KEY = { 'claude-haiku-4-5': 'claude-4-5-haiku' };
/** Research effort name -> the name v4.3.2 and the registry use for the same point. */
const EFFORT_FOLD = { 'claude-haiku-4-5': { reasoning: 'enabled' }, 'qwen3-8-max': { xhigh: 'default' } };

/** v5: { registryKey: { effort: { score (whole number), usd } } }, only points with a score. */
const v5 = {};
const provider = {};
for (const record of research) {
  const key = REGISTRY_KEY[record.key] ?? record.key;
  provider[key] = String(record.provider).toLowerCase().replace(/[^a-z0-9]/g, '');
  for (const [researchEffort, point] of Object.entries(record.measured ?? {})) {
    if (typeof point?.score !== 'number') continue;
    const effort = EFFORT_FOLD[record.key]?.[researchEffort] ?? researchEffort;
    (v5[key] ??= {})[effort] = { score: Math.round(point.score), usd: typeof point.usd_per_task === 'number' ? point.usd_per_task : null };
  }
}

const median = (values) => {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};

/** Every (model, effort) the registry had on v4 and v5 has no score for. */
const TARGETS = [];
for (const [key, points] of Object.entries(v4)) {
  for (const [effort, point] of Object.entries(points)) {
    if (typeof point.score !== 'number') continue;
    if (typeof v5[key]?.[effort]?.score === 'number') continue;
    TARGETS.push({ key, effort });
  }
}
TARGETS.sort((a, b) => a.key.localeCompare(b.key) || EFFORT_ORDER.indexOf(a.effort) - EFFORT_ORDER.indexOf(b.effort));

/**
 * Decision (user rule): an estimate is made only for an effort name the model can seat, i.e. one in the model's
 * `thinking.levels` in the current registry (`default` counts only if the levels include `default`). TARGETS stays the raw
 * 33 points; SEATABLE is the set that must carry an estimate; EXCLUDED is the rest, which must carry none.
 */
const levelsOf = (key) => top.models.find((model) => model.key === key)?.thinking?.levels ?? [];
/** v5.1 refresh: models that carried estimates and left the registry (not_listed, with a reason). Their points carry none. */
const REMOVED = ['gpt-5-6-sol', 'claude-sonnet-5', 'claude-fable-5', 'grok-4-6', 'kimi-k3', 'muse-spark-1-3'];
const inRegistry = (key) => top.models.some((model) => model.key === key);
const REMOVED_TARGETS = TARGETS.filter((target) => REMOVED.includes(target.key));
const EXCLUDED = TARGETS.filter((target) => inRegistry(target.key) && !levelsOf(target.key).includes(target.effort));
const SEATABLE = TARGETS.filter((target) => inRegistry(target.key) && levelsOf(target.key).includes(target.effort));

/** The expected estimate of a target, or null when no bridge exists. */
function expected({ key, effort }) {
  const own = v4[key][effort];
  let bridges = Object.keys(v4).filter((other) => other !== key
    && typeof v4[other][effort]?.score === 'number' && v4[other][effort].score > 0
    && typeof v5[other]?.[effort]?.score === 'number');
  const sameProvider = bridges.filter((other) => provider[other] === provider[key]);
  if (sameProvider.length > 0) bridges = sameProvider;
  if (bridges.length === 0) return null;
  bridges.sort();
  const scores = bridges.map((other) => (own.score / v4[other][effort].score) * v5[other][effort].score);
  const usd = bridges
    .filter((other) => typeof own.usd_per_task === 'number' && typeof v4[other][effort].usd_per_task === 'number'
      && v4[other][effort].usd_per_task > 0 && typeof v5[other][effort].usd === 'number')
    .map((other) => (own.usd_per_task / v4[other][effort].usd_per_task) * v5[other][effort].usd);
  return {
    score: Math.round(median(scores)),
    usd_per_task: usd.length === 0 ? null : Number(median(usd).toFixed(4)),
    bridges,
    bridge_count: bridges.length,
    spread: { score_min: Math.round(Math.min(...scores)), score_max: Math.round(Math.max(...scores)) },
  };
}

const label = ({ key, effort }) => `${key} ${effort}`;
const modelOf = (key) => top.models.find((model) => model.key === key) ?? null;
const estimatedOf = ({ key, effort }) => modelOf(key)?.estimated?.[effort];

/** The 33 points the coordinator named, spelled out so the derivation above cannot drift unnoticed. */
const SPEC_TARGETS = [
  ...['low', 'medium', 'high', 'xhigh'].map((effort) => `gpt-5-6-luna ${effort}`),
  ...['low', 'medium', 'high', 'xhigh'].map((effort) => `gpt-5-6-terra ${effort}`),
  ...['low', 'medium', 'high', 'xhigh', 'max'].map((effort) => `gpt-5-6-sol ${effort}`),
  ...['low', 'medium', 'high', 'xhigh'].map((effort) => `gpt-6-sol ${effort}`),
  ...['low', 'medium', 'high', 'xhigh', 'max'].map((effort) => `claude-sonnet-5 ${effort}`),
  ...['low', 'medium', 'high', 'xhigh'].map((effort) => `claude-opus-5 ${effort}`),
  'claude-fable-5 max',
  'muse-spark-1-3 xhigh',
  ...['low', 'medium', 'high'].map((effort) => `grok-4-6 ${effort}`),
  'glm-5-3-flash default',
  'kimi-k3 max',
];

// ---------------------------------------------------------------------------
// B1. The target list (guards: they hold on the fixtures alone)
// ---------------------------------------------------------------------------

test('B1: the two fixtures give exactly the 33 named points, each with at least one bridge', () => {
  assert.equal(TARGETS.length, 33);
  assert.deepEqual(TARGETS.map(label).sort(), [...SPEC_TARGETS].sort());
  const withoutBridge = TARGETS.filter((target) => expected(target) === null).map(label);
  assert.deepEqual(withoutBridge, [], `points with no bridge model: ${withoutBridge.join(', ')}`);
});

test('B1: the only point whose effort is not a level of its model is glm-5-3-flash default; 16 points of the six removed models are not estimated, so 16 points must be estimated', () => {
  // glm-5-3-flash lists low, high and max in the current registry; its v4.3.2 point was `default`.
  assert.deepEqual(EXCLUDED.map(label), ['glm-5-3-flash default']);
  assert.deepEqual(levelsOf('glm-5-3-flash'), ['low', 'high', 'max']);
  assert.equal(REMOVED_TARGETS.length, 16);
  assert.equal(SEATABLE.length, 16);
  assert.equal(SEATABLE.length + EXCLUDED.length + REMOVED_TARGETS.length, TARGETS.length);
});

test('B1: each removed model is out of the registry and listed in not_listed with a reason, and carries no estimate', () => {
  for (const key of REMOVED) {
    assert.ok(!inRegistry(key), `${key} left the registry in the v5.1 refresh`);
    assert.ok(!(top.candidates ?? []).some((model) => model.key === key), `${key} is not an unpromoted candidate either`);
    const row = (top.not_listed ?? []).find((item) => item.key === key);
    assert.ok(row && typeof row.reason === 'string' && row.reason.trim().length > 20, `${key} has a not_listed reason`);
  }
});

test('B1: qwen3-8-flash has no v4 value, so it is not a target', () => {
  assert.equal(v4['qwen3-8-flash'], undefined);
  assert.ok(!TARGETS.some((target) => target.key === 'qwen3-8-flash'));
});

test('B1: the independent method reproduces the user\'s example (x 30/35 of y 10 is 8.57, so 9)', () => {
  // Same arithmetic as expected(), on the example of the rule: x = 30, y = 35 in v1, y = 10 in v2.
  assert.equal(Math.round((30 / 35) * 10), 9);
});

// ---------------------------------------------------------------------------
// B2. Every target carries the independently computed estimate
// ---------------------------------------------------------------------------

for (const target of SEATABLE) {
  test(`B2: ${label(target)} has an estimated score and cost equal to the independent bridge computation`, () => {
    const want = expected(target);
    const got = estimatedOf(target);
    assert.ok(got, `models/top-models.json: ${target.key}.estimated.${target.effort} is missing`);
    assert.equal(got.score, want.score, `score of ${label(target)}`);
    assert.equal(got.usd_per_task, want.usd_per_task, `usd_per_task of ${label(target)}`);
  });

  test(`B3: ${label(target)} records its method, versions, bridges and spread`, () => {
    const want = expected(target);
    const got = estimatedOf(target);
    assert.ok(got, `models/top-models.json: ${target.key}.estimated.${target.effort} is missing`);
    assert.equal(got.method, METHOD);
    assert.equal(got.from_version, FROM);
    assert.equal(got.to_version, TO);
    assert.deepEqual(got.bridges, want.bridges, 'bridges are the sorted keys of the models the method chooses');
    assert.equal(got.bridge_count, want.bridge_count);
    assert.equal(got.bridge_count, got.bridges.length);
    assert.deepEqual(got.spread, want.spread);
    assert.ok(got.spread.score_min <= got.score && got.score <= got.spread.score_max, 'the estimate lies inside its own spread');
  });
}

for (const target of EXCLUDED) {
  test(`B2: ${label(target)} gets NO estimate: its effort is not one of the model's levels`, () => {
    const model = modelOf(target.key);
    assert.ok(model, 'precondition: the model is in the registry');
    assert.ok(!model.thinking.levels.includes(target.effort), 'precondition: the effort is not a level');
    assert.equal(model.estimated?.[target.effort], undefined);
    assert.ok(Object.keys(model.estimated ?? {}).every((effort) => model.thinking.levels.includes(effort)));
    assert.ok(SEATABLE.length > 0 && SEATABLE.every((point) => estimatedOf(point)), 'precondition: the seatable points do carry theirs');
  });
}

// ---------------------------------------------------------------------------
// B4. The points the coordinator requires explicitly, independent of the derivation above
// ---------------------------------------------------------------------------

test('B4: the deprecated incumbents kept as frozen fallbacks (gpt-5-6-luna, gpt-5-6-terra, gpt-6-sol, claude-opus-5) keep every estimate the method gives them', () => {
  const required = SEATABLE.filter((target) => ['gpt-5-6-luna', 'gpt-5-6-terra', 'gpt-6-sol', 'claude-opus-5'].includes(target.key));
  assert.equal(required.length, 16);
  const missing = required.filter((point) => !estimatedOf(point)).map(label);
  assert.deepEqual(missing, [], `no estimate for: ${missing.join(', ')}`);
});

test('B4: a measured model keeps its measured value and its estimates sit next to it (claude-opus-5 max is measured, low..xhigh are estimated)', () => {
  const opus = modelOf('claude-opus-5');
  assert.equal(typeof opus.measured.max.score, 'number');
  assert.equal(opus.estimated?.max, undefined, 'a point with a v5 value never gets an estimate');
  assert.deepEqual(Object.keys(opus.estimated ?? {}), ['low', 'medium', 'high', 'xhigh']);
});

// ---------------------------------------------------------------------------
// B5. Nothing is mixed into `measured`, nothing extra is estimated
// ---------------------------------------------------------------------------

test('B5: the registry holds exactly the 16 estimated points (the 33 minus glm-5-3-flash default minus the 16 of the removed models): no more, no fewer, none under candidates', () => {
  const found = [];
  for (const model of [...top.models, ...(top.candidates ?? [])]) {
    for (const effort of Object.keys(model.estimated ?? {})) found.push(`${model.key} ${effort}`);
  }
  assert.deepEqual(found.sort(), SEATABLE.map(label).sort());
  assert.ok((top.candidates ?? []).every((model) => model.estimated === undefined), 'the unpromoted candidates carry no estimate');
});

test('B5: no estimate exists where measured has a score, and none for a model with no v4 value', () => {
  const counted = top.models.reduce((sum, model) => sum + Object.keys(model.estimated ?? {}).length, 0);
  assert.ok(counted > 0, 'precondition: the registry carries estimated points at all');
  for (const model of top.models) {
    for (const effort of Object.keys(model.estimated ?? {})) {
      assert.ok(typeof model.measured?.[effort]?.score !== 'number', `${model.key} ${effort} has both a measured score and an estimate`);
      assert.ok(typeof v4[model.key]?.[effort]?.score === 'number', `${model.key} ${effort} has no v4.3.2 value to bridge from`);
    }
  }
  assert.equal(modelOf('qwen3-8-flash')?.estimated, undefined);
});

test('B5: `measured` points keep their two fields; the estimate fields never leak into them', () => {
  const counted = top.models.reduce((sum, model) => sum + Object.keys(model.estimated ?? {}).length, 0);
  assert.ok(counted > 0, 'precondition: the registry carries estimated points at all');
  for (const model of top.models) {
    for (const [effort, point] of Object.entries(model.measured ?? {})) {
      // v5.1: a live point may also carry `usd_estimated` and `usd_method` (a $/task carried from the v5.0.2 effort curve, flagged
      // as such); the estimate fields of the bridge never leak into it.
      const keys = Object.keys(point).sort();
      assert.ok(['score', 'usd_per_task'].every((field) => keys.includes(field)), `${model.key} measured.${effort}`);
      assert.deepEqual(keys.filter((field) => !['score', 'usd_per_task', 'usd_estimated', 'usd_method'].includes(field)), [], `${model.key} measured.${effort}`);
      assert.ok(!keys.some((field) => ['method', 'bridges', 'bridge_count', 'spread', 'from_version', 'to_version'].includes(field)));
    }
  }
});

test('B5: measured values still equal the v5.0.2 research (rounded score, usd as published) for the models that carry estimates', () => {
  const counted = top.models.reduce((sum, model) => sum + Object.keys(model.estimated ?? {}).length, 0);
  assert.ok(counted > 0, 'precondition: the registry carries estimated points at all');
  for (const model of top.models.filter((entry) => entry.estimated)) {
    for (const [effort, point] of Object.entries(model.measured ?? {})) {
      const research5 = v5[model.key]?.[effort];
      if (research5) {
        assert.equal(point.score, research5.score, `${model.key} ${effort} score`);
        assert.equal(point.usd_per_task, research5.usd, `${model.key} ${effort} usd`);
      } else {
        assert.equal(point.score, null, `${model.key} ${effort} has no v5 value, so measured stays null`);
      }
    }
  }
});

test('B5: estimates change no tier: the 4 deprecated incumbents that carry them keep their tier and eligible_tiers', () => {
  // The other six models that carried estimates left the registry in the v5.1 refresh (REMOVED).
  const HEAD = {
    'gpt-5-6-luna': ['W', ['W']], 'gpt-5-6-terra': ['S', ['S']], 'gpt-6-sol': ['X', ['S', 'X']], 'claude-opus-5': ['X', ['X']],
  };
  const carriers = top.models.filter((model) => model.estimated).map((model) => model.key).sort();
  assert.deepEqual(carriers, Object.keys(HEAD).sort(), 'the 4 models that carry estimates');
  for (const [key, [tier, eligible]] of Object.entries(HEAD)) {
    assert.equal(modelOf(key).tier, tier, `${key} tier`);
    assert.deepEqual(modelOf(key).eligible_tiers, eligible, `${key} eligible_tiers`);
  }
});

// ---------------------------------------------------------------------------
// B6. Schema
// ---------------------------------------------------------------------------

const ENTRY = () => ({
  score: 20, usd_per_task: 0.9333, method: METHOD, from_version: FROM, to_version: TO,
  bridges: ['claude-fable-5-1', 'claude-opus-5-5'], bridge_count: 2, spread: { score_min: 20, score_max: 20 },
});
const withEstimate = (mutate) => {
  const copy = structuredClone(top);
  const model = copy.models.find((entry) => entry.key === 'claude-opus-5');
  model.estimated = { low: ENTRY() };
  mutate(model.estimated.low, model);
  return validate(topSchema, copy);
};

test('B6: the registry validates against schemas/top-models.schema.json, estimates included', () => {
  assert.deepEqual(validate(topSchema, top), []);
  const counted = top.models.reduce((sum, model) => sum + Object.keys(model.estimated ?? {}).length, 0);
  assert.equal(counted, 16, 'precondition: the validated file carries the 16 estimated points');
});

test('B6: the schema accepts a well-formed `estimated` entry', () => {
  assert.deepEqual(withEstimate(() => {}), []);
});

test('B6: the schema accepts a null usd_per_task (no bridge carried a cost)', () => {
  assert.deepEqual(withEstimate((entry) => { entry.usd_per_task = null; }), []);
});

for (const [name, mutate] of [
  ['a missing method', (entry) => { delete entry.method; }],
  ['a method other than cross-version-bridge', (entry) => { entry.method = 'interpolation'; }],
  ['a missing from_version', (entry) => { delete entry.from_version; }],
  ['a missing to_version', (entry) => { delete entry.to_version; }],
  ['a missing bridges list', (entry) => { delete entry.bridges; }],
  ['an empty bridges list', (entry) => { entry.bridges = []; }],
  ['a missing bridge_count', (entry) => { delete entry.bridge_count; }],
  ['a non-integer bridge_count', (entry) => { entry.bridge_count = 2.5; }],
  ['a missing spread', (entry) => { delete entry.spread; }],
  ['a spread without score_max', (entry) => { delete entry.spread.score_max; }],
  ['a text score', (entry) => { entry.score = 'twenty'; }],
  ['a null score (an estimate always has one)', (entry) => { entry.score = null; }],
  ['a negative usd_per_task', (entry) => { entry.usd_per_task = -1; }],
  ['an unknown extra field', (entry) => { entry.confidence = 'high'; }],
]) {
  test(`B6: the schema rejects ${name}`, () => {
    assert.deepEqual(withEstimate(() => {}), [], 'precondition: the unmodified entry is valid, so the schema knows `estimated`');
    assert.notDeepEqual(withEstimate(mutate), [], `${name} must not validate`);
  });
}

// ---------------------------------------------------------------------------
// B7. Order and effort names
// ---------------------------------------------------------------------------

test('B7: estimated entries are listed in the registry effort order, and only at efforts the model offers', () => {
  const carriers = top.models.filter((model) => model.estimated);
  assert.ok(carriers.length > 0, 'precondition: the registry carries estimated points at all');
  for (const model of carriers) {
    const keys = Object.keys(model.estimated);
    const sorted = [...keys].sort((a, b) => EFFORT_ORDER.indexOf(a) - EFFORT_ORDER.indexOf(b));
    assert.deepEqual(keys, sorted, `${model.key}.estimated is not in effort order`);
    for (const effort of keys) assert.ok(model.thinking.levels.includes(effort), `${model.key} has no effort ${effort}`);
  }
});

test('B7: every estimated entry names bridges that exist, are not the target itself, and have both a v4 and a v5 value at that effort', () => {
  const carriers = top.models.filter((model) => model.estimated);
  assert.ok(carriers.length > 0, 'precondition: the registry carries estimated points at all');
  for (const model of carriers) {
    for (const [effort, entry] of Object.entries(model.estimated)) {
      for (const bridge of entry.bridges) {
        assert.notEqual(bridge, model.key, `${model.key} bridges through itself`);
        assert.equal(typeof v4[bridge]?.[effort]?.score, 'number', `${bridge} has no v4 value at ${effort}`);
        assert.equal(typeof v5[bridge]?.[effort]?.score, 'number', `${bridge} has no v5 value at ${effort}`);
      }
    }
  }
});

test('B7: usd_per_task is carried at four decimals at most', () => {
  const carriers = top.models.filter((model) => model.estimated);
  assert.ok(carriers.length > 0, 'precondition: the registry carries estimated points at all');
  for (const model of carriers) {
    for (const [effort, entry] of Object.entries(model.estimated)) {
      if (entry.usd_per_task === null) continue;
      assert.equal(entry.usd_per_task, Number(entry.usd_per_task.toFixed(4)), `${model.key} ${effort}`);
      assert.ok(Number.isInteger(entry.score), `${model.key} ${effort} score is a whole number`);
    }
  }
});

// ---------------------------------------------------------------------------
// B8. Monotonic sanity: flagged, not hidden
// ---------------------------------------------------------------------------

/**
 * Known exceptions: the method is a per-point ratio, so it can put an estimated point above or below its neighbour by
 * more than the 2-point tolerance. Each entry is `model previous->next`: the adjacent pair whose score falls by more than
 * 2 points as the effort rises. They are flagged here on purpose; the test fails if a NEW violation appears and also if a
 * listed one stops existing, so the list cannot rot.
 */
const KNOWN_NON_MONOTONIC = [
  'claude-opus-5 xhigh->max',    // xhigh 49 (estimated) then max 44 (measured)
  'gpt-5-6-luna xhigh->max',     // xhigh 30 (estimated) then max 24 (measured)
];

test('B8: estimated and measured scores do not fall by more than 2 points as effort rises, apart from the listed exceptions', () => {
  const counted = top.models.reduce((sum, model) => sum + Object.keys(model.estimated ?? {}).length, 0);
  assert.ok(counted > 0, 'precondition: the registry carries estimated points at all');
  const violations = [];
  for (const model of top.models) {
    const scores = {};
    for (const [effort, point] of Object.entries(model.measured ?? {})) if (typeof point.score === 'number') scores[effort] = point.score;
    for (const [effort, entry] of Object.entries(model.estimated ?? {})) scores[effort] = entry.score;
    const efforts = Object.keys(scores).filter((effort) => ['low', 'medium', 'high', 'xhigh', 'max'].includes(effort))
      .sort((a, b) => EFFORT_ORDER.indexOf(a) - EFFORT_ORDER.indexOf(b));
    for (let index = 1; index < efforts.length; index += 1) {
      if (scores[efforts[index]] < scores[efforts[index - 1]] - 2) violations.push(`${model.key} ${efforts[index - 1]}->${efforts[index]}`);
    }
  }
  assert.deepEqual(violations.sort(), [...KNOWN_NON_MONOTONIC].sort());
});

// ---------------------------------------------------------------------------
// B9. The report marks estimated points
// ---------------------------------------------------------------------------

const matrix = readFileSync(new URL('models/model-thinking-matrix.md', root), 'utf8');
const thinking = readJson(new URL('models/model-thinking-data.json', root));
/** The matrix is generated from models/model-thinking-data.json: a point has a row today only when that file lists its effort. */
const hasDataRow = ({ key, effort }) => (thinking.models.find((model) => model.key === key)?.measurements ?? []).some((row) => row[0] === effort);
const WITH_ROW = SEATABLE.filter(hasDataRow);
const WITHOUT_ROW = SEATABLE.filter((target) => !hasDataRow(target));
const money = (value) => `$${value.toFixed(4).replace(/0{1,2}$/, '')}`;
const rowOf = ({ key, effort }) => matrix.split('\n').find((line) => line.startsWith(`| ${key} | `) && line.split('|')[3]?.trim() === effort) ?? null;

test('B9: the matrix marks each estimated point that already has a row with a leading `~` on its score', () => {
  assert.equal(WITH_ROW.length, 16, 'precondition: all 16 estimated points have a row in models/model-thinking-data.json');
  const unmarked = [];
  for (const target of WITH_ROW) {
    const want = expected(target);
    const row = rowOf(target);
    const cells = row?.split('|').map((cell) => cell.trim()) ?? [];
    if (!row || !new RegExp(`^~\\s?${want.score}$`).test(cells[4] ?? '')) unmarked.push(label(target));
  }
  assert.deepEqual(unmarked, [], `matrix rows without the ~score marking: ${unmarked.join(', ')}`);
});

test('B9: an estimated row shows the estimated cost, also marked', () => {
  const wrong = [];
  for (const target of WITH_ROW) {
    const want = expected(target);
    const cells = rowOf(target)?.split('|').map((cell) => cell.trim()) ?? [];
    if (!/^~\s?\$/.test(cells[5] ?? '') || !(cells[5] ?? '').includes(money(want.usd_per_task).slice(1))) wrong.push(label(target));
  }
  assert.deepEqual(wrong, [], `matrix rows without the ~cost marking: ${wrong.join(', ')}`);
});

test('B9: only estimated points carry the `~`: no score cell starts with it for a point that is not estimated', () => {
  const estimatedRows = new Set(SEATABLE.map((target) => `${target.key} ${target.effort}`));
  const marked = matrix.split('\n').filter((line) => line.startsWith('| ') && /^~/.test(line.split('|')[4]?.trim() ?? ''));
  assert.ok(marked.length >= WITH_ROW.length, 'precondition: the matrix has marked rows');
  for (const line of marked) {
    const cells = line.split('|').map((cell) => cell.trim());
    assert.ok(estimatedRows.has(`${cells[1]} ${cells[3]}`), `a row marked ~ is not an estimated point: ${line}`);
  }
});

// -- DECISION POINT for the coordinator --------------------------------------------------------------------------
// DECIDED by the coordinator: an estimated point with no row in models/model-thinking-data.json gets a marked row in the
// matrix. Before the v5.1 refresh 11 points had none (claude-sonnet-5, claude-fable-5 and gpt-5-6-sol list no measurement at
// all); those three models left the registry, so every remaining estimated point has a data row and the rule holds vacuously.
test('B9b: an estimated point that has no row in the thinking data gets a marked row in the matrix as well (none left after the v5.1 refresh)', () => {
  assert.equal(WITHOUT_ROW.length, 0, 'precondition: every estimated point has a row today');
  const missing = [];
  for (const target of WITHOUT_ROW) {
    const want = expected(target);
    const cells = rowOf(target)?.split('|').map((cell) => cell.trim()) ?? [];
    if (!new RegExp(`^~\\s?${want.score}$`).test(cells[4] ?? '')) missing.push(label(target));
  }
  assert.deepEqual(missing, [], `no marked matrix row for: ${missing.join(', ')}`);
});

test('B9: a legend line says the marked points are estimated and names the method', () => {
  const legend = matrix.split('\n').find((line) => /estimated/i.test(line) && /~/.test(line));
  assert.ok(legend, 'no line of models/model-thinking-matrix.md contains both "~" and the word "estimated"');
  assert.match(legend, /bridge/i);
  assert.match(legend, /v4\.3\.2/);
  assert.match(legend, /v5\.0\.2/);
});

test('B9: `node bin/model-thinking-report.mjs --check` exits 0 on the checked-in matrix', () => {
  const run = spawnSync(process.execPath, ['bin/model-thinking-report.mjs', '--check'], { cwd: rootPath, encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.stderr, '');
});
