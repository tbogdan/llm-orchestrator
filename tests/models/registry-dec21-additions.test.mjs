// Registry additions of 2026-12-21, RED-phase spec (data level). It pins the data only; no product code is read.
//
// Sources the facts come from: the Artificial Analysis v5.1 pages read 2026-12-21 and the Anthropic announcement.
//
// Presence of the keys named in the brief, checked against models/top-models.json (both the `models` and the
// `candidates` arrays) when this file was written:
//   already present: step-5 (in `candidates`, provider stepfun), gpt-6-2-sol, claude-opus-5-5, gpt-6-1-sol, gpt-6-sol.
//   absent:          gemini-4-argon, mistral-large-4, mistral-medium-3-5, devstral-2, qwen4-35b-a3b,
//                    claude-opus-5-6, claude-sonnet-5-6.
// Only the absent keys are asserted in the presence block below; step-5 is not, as the brief requires.
//
// Cost-marker rule used here: a $/task that is not a published max point must carry usd_estimated: true and a
// non-empty usd_method. The four Opus 5.5 points the research now publishes are measurements, so they must NOT be
// flagged estimated (test D1b), and they are exempt from the marker invariant (test D9) for that reason.
//
// Test names start with `D<n>:` so a failing line says which rule it is.
import '../state-preload.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const root = new URL('../../', import.meta.url);
const top = JSON.parse(readFileSync(new URL('models/top-models.json', root), 'utf8'));
const ALL = [...(top.models ?? []), ...(top.candidates ?? [])];

const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
const NON_MAX = ['low', 'medium', 'high', 'xhigh'];
const OPUS_55_SOURCE = 'https://artificialanalysis.ai/models/comparisons/claude-opus-5-5-xhigh-vs-gpt-6-luna-xhigh';

const find = (key) => ALL.find((model) => model.key === key);

function need(key) {
  const model = find(key);
  assert.ok(model, `registry has no entry for ${key}`);
  return model;
}

const isHttpsUrl = (value) => typeof value === 'string' && /^https:\/\/\S+$/.test(value);

// ---------------------------------------------------------------------------
// 1. claude-opus-5-5: the four non-max points are measured, scores unchanged.
// ---------------------------------------------------------------------------

test('D1a: claude-opus-5-5 low/medium/high/xhigh $/task are the published values 1.16, 2.91, 4.17, 7.40', () => {
  const model = need('claude-opus-5-5');
  const expected = { low: 1.16, medium: 2.91, high: 4.17, xhigh: 7.4 };
  for (const [effort, usd] of Object.entries(expected)) {
    assert.equal(model.measured[effort].usd_per_task, usd, `claude-opus-5-5 ${effort} usd_per_task`);
  }
});

test('D1b: claude-opus-5-5 low/medium/high/xhigh are no longer flagged usd_estimated', () => {
  const model = need('claude-opus-5-5');
  for (const effort of NON_MAX) {
    assert.notEqual(model.measured[effort].usd_estimated, true, `claude-opus-5-5 ${effort} still usd_estimated`);
  }
});

test('D1c: claude-opus-5-5 sources carry the Artificial Analysis comparison URL', () => {
  const model = need('claude-opus-5-5');
  assert.ok(Array.isArray(model.sources), 'sources is an array');
  assert.ok(model.sources.includes(OPUS_55_SOURCE), `sources lacks ${OPUS_55_SOURCE}`);
});

test('D1d: claude-opus-5-5 scores stay 32, 45, 48, 54, 55 across low..max', () => {
  const model = need('claude-opus-5-5');
  const scores = EFFORTS.map((effort) => model.measured[effort].score);
  assert.deepEqual(scores, [32, 45, 48, 54, 55]);
});

test('D1e: claude-opus-5-5 max $/task stays the published 12.22', () => {
  const model = need('claude-opus-5-5');
  assert.equal(model.measured.max.usd_per_task, 12.22);
});

// ---------------------------------------------------------------------------
// 2. claude-opus-5-6 and claude-sonnet-5-6: added as candidates on 21 Dec, promoted to incumbents on 22 Dec with every $/task measured.
// ---------------------------------------------------------------------------

const NEW_CLAUDE = {
  'claude-opus-5-6': {
    input: 4,
    output: 20,
    scores: { low: 59, medium: 59, high: 61, xhigh: 62, max: 65 },
    maxUsd: 11.56,
  },
  'claude-sonnet-5-6': {
    input: 2,
    output: 10,
    scores: { low: 46, medium: 49, high: 54, xhigh: 57, max: 59 },
    maxUsd: 7.89,
  },
};

for (const [key, spec] of Object.entries(NEW_CLAUDE)) {
  const base = `D2.${key === "claude-opus-5-6" ? "opus" : "sonnet"}`;

  test(`${base}a: ${key} is an anthropic incumbent on the claude ladder (promoted on 22 Dec)`, () => {
    const model = need(key);
    assert.equal(model.admission, 'incumbent');
    assert.equal(model.provider, 'anthropic');
    assert.equal(model.ladder, 'claude');
  });

  test(`${base}b: ${key} api_ids.claude equals its key, with 1M context and 128K output`, () => {
    const model = need(key);
    assert.equal(model.api_ids?.claude, key);
    assert.equal(model.context_window, 1000000);
    assert.equal(model.max_output_tokens, 128000);
  });

  test(`${base}c: ${key} thinking is effort-controlled, always on, with levels low..max`, () => {
    const model = need(key);
    assert.equal(model.thinking?.control, 'effort');
    assert.equal(model.thinking?.always_on, true);
    assert.deepEqual(model.thinking?.levels, ['low', 'medium', 'high', 'xhigh', 'max']);
  });

  test(`${base}d: ${key} price is ${spec.input}/${spec.output} USD per MTok`, () => {
    const model = need(key);
    assert.equal(model.price?.input_usd_per_mtok, spec.input);
    assert.equal(model.price?.output_usd_per_mtok, spec.output);
  });

  test(`${base}e: ${key} scores per effort are ${Object.values(spec.scores).join(', ')}`, () => {
    const model = need(key);
    for (const [effort, score] of Object.entries(spec.scores)) {
      assert.equal(model.measured?.[effort]?.score, score, `${key} ${effort} score`);
    }
  });

  test(`${base}f: ${key} max $/task is the published ${spec.maxUsd} and not estimated`, () => {
    const model = need(key);
    assert.equal(model.measured?.max?.usd_per_task, spec.maxUsd);
    assert.notEqual(model.measured?.max?.usd_estimated, true);
  });

  test(`${base}g: ${key} non-max $/task are positive, strictly increasing, below the max figure`, () => {
    const model = need(key);
    const values = NON_MAX.map((effort) => model.measured?.[effort]?.usd_per_task);
    for (const [index, value] of values.entries()) {
      assert.equal(typeof value, 'number', `${key} ${NON_MAX[index]} usd_per_task is numeric`);
      assert.ok(value > 0, `${key} ${NON_MAX[index]} usd_per_task is positive`);
      assert.ok(value < spec.maxUsd, `${key} ${NON_MAX[index]} usd_per_task is below the max ${spec.maxUsd}`);
    }
    for (let index = 1; index < values.length; index += 1) {
      assert.ok(values[index] > values[index - 1], `${key} ${NON_MAX[index]} is above ${NON_MAX[index - 1]}`);
    }
  });

  test(`${base}h: ${key} non-max $/task are published measurements (22 Dec comparison page), so none is flagged usd_estimated`, () => {
    const model = need(key);
    for (const effort of NON_MAX) {
      const point = model.measured?.[effort];
      assert.equal(typeof point?.usd_per_task, 'number', `${key} ${effort} usd_per_task`);
      assert.notEqual(point?.usd_estimated, true, `${key} ${effort} is measured, not estimated`);
      assert.equal('usd_method' in point, false, `${key} ${effort} carries no estimate method`);
    }
  });
}

// ---------------------------------------------------------------------------
// 3. gpt-6-2-sol: non-max $/task estimated from the gpt-6-1-sol v5.0.2 shape over the v5.1 max 1.14.
// ---------------------------------------------------------------------------

const SOL_EXPECTED = { low: 0.1447, medium: 0.3221, high: 0.5296, xhigh: 0.6847 };

test('D3a: gpt-6-2-sol non-max $/task follow the gpt-6-1-sol v5.0.2 shape over max 1.14 (tolerance 0.0005)', () => {
  const model = need('gpt-6-2-sol');
  for (const [effort, expected] of Object.entries(SOL_EXPECTED)) {
    const actual = model.measured?.[effort]?.usd_per_task;
    assert.ok(typeof actual === 'number', `gpt-6-2-sol ${effort} usd_per_task is numeric`);
    assert.ok(Math.abs(actual - expected) <= 0.0005, `gpt-6-2-sol ${effort} usd_per_task ${actual}, expected ${expected} +/- 0.0005`);
  }
});

test('D3b: gpt-6-2-sol non-max $/task are flagged usd_estimated true', () => {
  const model = need('gpt-6-2-sol');
  for (const effort of NON_MAX) {
    assert.equal(model.measured?.[effort]?.usd_estimated, true, `gpt-6-2-sol ${effort} usd_estimated`);
  }
});

test('D3c: gpt-6-2-sol usd_method names gpt-6-1-sol and v5.0.2 for every non-max point', () => {
  const model = need('gpt-6-2-sol');
  for (const effort of NON_MAX) {
    const method = model.measured?.[effort]?.usd_method ?? '';
    assert.ok(method.includes('gpt-6-1-sol'), `gpt-6-2-sol ${effort} usd_method names gpt-6-1-sol`);
    assert.ok(method.includes('v5.0.2'), `gpt-6-2-sol ${effort} usd_method names v5.0.2`);
  }
});

test('D3d: gpt-6-2-sol max $/task stays the published 1.14', () => {
  const model = need('gpt-6-2-sol');
  assert.equal(model.measured?.max?.usd_per_task, 1.14);
});

// ---------------------------------------------------------------------------
// 4. Watchlist entries: presence and shape only, no score. A watchlist entry has no measured score, so it lives in the
//    top-level `watchlist` array, not in `candidates` (whose tier and score invariants it would break).
// ---------------------------------------------------------------------------

const watch = (key) => {
  const model = (top.watchlist ?? []).find((entry) => entry.key === key);
  assert.ok(model, `watchlist has no entry for ${key}`);
  return model;
};

// Keys listed in the watchlist. step-5 is deliberately not listed.
const MISSING_CANDIDATES = [
  { key: 'gemini-4-argon', provider: 'google' },
  { key: 'mistral-large-4', provider: 'mistral' },
  { key: 'mistral-medium-3-5', provider: 'mistral' },
  { key: 'devstral-2', provider: 'mistral' },
  { key: 'qwen4-35b-a3b', provider: 'alibaba' },
];

for (const { key, provider } of MISSING_CANDIDATES) {
  const base = `D4.${key}`;

  test(`${base}: ${key} is listed in watchlist (no score) with provider ${provider}, and in no ranked array`, () => {
    const model = watch(key);
    assert.equal(model.provider, provider);
    assert.equal(find(key), undefined, `${key} is in models or candidates; it must stay in watchlist until it has a score`);
  });

  test(`${base}-sources: ${key} lists at least one https source URL`, () => {
    const model = watch(key);
    assert.ok(Array.isArray(model.sources) && model.sources.length > 0, `${key} sources is a non-empty array`);
    for (const url of model.sources) {
      assert.ok(isHttpsUrl(url), `${key} source ${url} is an https URL`);
    }
  });

  test(`${base}-price: ${key} has a price object with numeric input and output`, () => {
    const model = watch(key);
    assert.equal(typeof model.price?.input_usd_per_mtok, 'number', `${key} input price is numeric`);
    assert.equal(typeof model.price?.output_usd_per_mtok, 'number', `${key} output price is numeric`);
  });
}

// ---------------------------------------------------------------------------
// 5. Cost-marker invariant over the new and changed entries.
// ---------------------------------------------------------------------------

test('D9: every non-max usd_per_task of gpt-6-2-sol is marked usd_estimated (the 5.6 Claude points are measured since 22 Dec and exempt)', () => {
  const offenders = [];
  for (const key of ['gpt-6-2-sol']) {
    const model = need(key);
    for (const [effort, point] of Object.entries(model.measured ?? {})) {
      if (effort === 'max' || point?.usd_per_task == null) continue;
      if (point.usd_estimated !== true) offenders.push(`${key} ${effort}`);
    }
  }
  assert.deepEqual(offenders, [], 'non-max $/task points without usd_estimated: true');
});
