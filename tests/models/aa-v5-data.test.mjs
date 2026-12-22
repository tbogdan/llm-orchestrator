// Artificial Analysis Intelligence Index v5.1 import (registry refresh of 2026-12-20; the file keeps its v5 name).
//
// Source of truth: tests/fixtures/aa-v5.1-research.json, a public-data copy of the Artificial Analysis model pages and
// leaderboard (observed 2026-12-20, 48 models, whole-number scores, $/task of the leaderboard variant). The site labels the
// version `v5.1` and shows no patch number; the registry spells it `v5.1.0`.
// The registry convention: scores are the whole-number displayed scores, usd_per_task of the leaderboard variant is kept
// exactly as published (up to 4 decimals), a point the research has no score for stays null/absent, nothing is interpolated.
// v5.1 publishes the $/task of ONE variant per model: every other scored effort carries a $/task that is flagged
// `usd_estimated` and recomputed here from the v5.0.2 effort curve (tests/fixtures/aa-v5.0.2-research.json). v5.0.2 is never
// mixed with v5.1 on the same scale, except by the nine deprecated incumbents Artificial Analysis no longer scores: they keep
// their last reading, stamped `measured_version: v5.0.2`, `lifecycle.status: deprecated`.
//
// Pin changes against the v5.0.2 version of this file, each because the data changed: version/date (v5.0.2 -> v5.1.0,
// 2026-12-09 -> 2026-12-20), fixture (40 -> 48 records), the incumbent list (GPT-5.6 Sol, Sonnet 5 and Fable 5 left the
// registry, GPT-6.3 Astra joined, Grok 4.7 and the Gemini 4 models became candidates), the candidate list, the NO_VALUE rule
// (Artificial Analysis now scores no deprecated model) and the tier bands.
import '../state-preload.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const root = new URL('../../', import.meta.url);
const readJson = (url) => JSON.parse(readFileSync(url, 'utf8'));
const research = readJson(new URL('tests/fixtures/aa-v5.1-research.json', root));
const research502 = readJson(new URL('tests/fixtures/aa-v5.0.2-research.json', root));
const top = readJson(new URL('models/top-models.json', root));
const thinking = readJson(new URL('models/model-thinking-data.json', root));

const VERSION = 'v5.1.0';
const OBSERVED = '2026-12-20';
const FROZEN_VERSION = 'v5.0.2';

/**
 * Research effort name -> the registry effort names that may carry it.
 *  - Kimi K3.1 Pro and Qwen4 Max: Artificial Analysis shows one unlabelled variant. The registry files Kimi under `max` and
 *    Qwen4 Max under `xhigh`, the names it used for the same single point on v5.0.2; the point itself is not negotiable.
 */
const EFFORT_NAMES = {
  'kimi-k3-1-pro': { default: ['max'] },
  'qwen4-max': { default: ['xhigh'] },
};

/** Research models with no v5.1 score at any effort that left the registry (listed in not_listed with a reason). */
const REMOVED = ['gpt-5-6-sol', 'claude-sonnet-5', 'claude-fable-5', 'grok-4-6', 'gemini-3-8-flash', 'muse-spark-1-3', 'qwen3-8-max', 'glm-5-3', 'kimi-k3', 'minimax-m3', 'minimax-m3-1-flash', 'muse-wonder-full'];

/** Research models with no v5.1 score that the registry keeps as deprecated incumbents with a frozen, version-stamped v5.0.2 reading. */
const FROZEN = ['gpt-5-6-luna', 'gpt-5-6-terra', 'gpt-6-sol', 'gpt-6-1-sol', 'gpt-6-astra', 'gpt-6-2-astra', 'claude-4-5-haiku', 'claude-opus-5', 'claude-fable-5-1'];

/** New in the research, absent from the registry before this refresh: must arrive as `admission: "candidate"` entries. */
const NEW_CANDIDATES = ['gemini-helium', 'mistral-5-flash', 'mistral-5-nano', 'tencent-hy4', 'amazon-ergo', 'muse-wonder', 'muse-ember'];

/** The incumbents (admission "incumbent") of models/top-models.json after the refresh: tier and eligible_tiers must not move. */
const INCUMBENT_TIERS = {
  'gpt-5-6-luna': { tier: 'W', eligible_tiers: ['W'] },
  'gpt-6-luna': { tier: 'W', eligible_tiers: ['W'] },
  'gpt-5-6-terra': { tier: 'S', eligible_tiers: ['S'] },
  'gpt-6-1-terra': { tier: 'S', eligible_tiers: ['S'] },
  'gpt-6-sol': { tier: 'X', eligible_tiers: ['S', 'X'] },
  'gpt-6-1-sol': { tier: 'X', eligible_tiers: ['X'] },
  'gpt-6-2-sol': { tier: 'X', eligible_tiers: ['X'] },
  'gpt-6-astra': { tier: 'F', eligible_tiers: ['F'] },
  'gpt-6-2-astra': { tier: 'F', eligible_tiers: ['F'] },
  'gpt-6-3-astra': { tier: 'F', eligible_tiers: ['F'] },
  'claude-4-5-haiku': { tier: 'W', eligible_tiers: ['W'] },
  'claude-haiku-5-5': { tier: 'W', eligible_tiers: ['W'] },
  'claude-sonnet-5-5': { tier: 'S', eligible_tiers: ['S'] },
  'claude-opus-5': { tier: 'X', eligible_tiers: ['X'] },
  'claude-opus-5-5': { tier: 'X', eligible_tiers: ['X'] },
  'claude-sonnet-5-6': { tier: 'S', eligible_tiers: ['S'] },
  'claude-opus-5-6': { tier: 'X', eligible_tiers: ['X'] },
  'claude-fable-5-2': { tier: 'F', eligible_tiers: ['F'] },
  'claude-fable-5-1': { tier: 'F', eligible_tiers: ['F'] },
};

/** Models that were `tier: null` incumbents (available-but-unrated) before the refresh and are now candidates placed by tier_bands. */
const NOW_CANDIDATES = ['grok-4-7', 'gemini-4-carbon', 'gemini-4-neon', 'gemini-4-hydrogen'];

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const round4 = (value) => Math.round(value * 10000) / 10000;

/** The registry entry for a research key: an entry of `models`, else of the top-level `candidates` list. */
function registryEntry(key) {
  const inModels = top.models.find((model) => model.key === key);
  if (inModels) return { entry: inModels, where: 'models', key };
  const inCandidates = (top.candidates ?? []).find((model) => model.key === key);
  return inCandidates ? { entry: inCandidates, where: 'candidates', key } : null;
}

/** research effort name -> the name used to compare (the research's). Registry names are folded onto it. */
function canonicalEffort(researchKey, registryEffort) {
  const names = EFFORT_NAMES[researchKey] ?? {};
  for (const [researchName, accepted] of Object.entries(names)) if (accepted.includes(registryEffort)) return researchName;
  return registryEffort;
}

/** The scored points of a research model: `{ effort: [score, published usd or null] }`. */
function researchPoints(model) {
  const out = {};
  for (const [effort, point] of Object.entries(model.measured ?? {})) {
    if (typeof point?.score !== 'number') continue;
    out[effort] = [point.score, typeof point.usd_per_task === 'number' ? point.usd_per_task : null];
  }
  return out;
}

/** The scored points of a registry `measured` map, folded onto the research's effort names (score only, plus the cost kind). */
function registryPoints(researchKey, measured) {
  const out = {};
  for (const [effort, point] of Object.entries(measured ?? {})) {
    if (typeof point?.score !== 'number') continue;
    out[canonicalEffort(researchKey, effort)] = point;
  }
  return out;
}

/** The scored rows of a model-thinking-data `measurements` list, as a `measured`-shaped map. */
function thinkingRowsAsMeasured(model) {
  const measured = {};
  for (const [effort, score, usd] of model.measurements ?? []) measured[effort] = { score, usd_per_task: usd };
  return measured;
}

const sortedEntries = (points) => Object.entries(points).sort(([a], [b]) => a.localeCompare(b));
const scoresOf = (points) => sortedEntries(Object.fromEntries(Object.entries(points).map(([effort, point]) => [effort, Array.isArray(point) ? point[0] : point.score])));

const usd502 = (key, effort) => {
  const point = research502.find((record) => record.key === key)?.measured?.[effort];
  return typeof point?.score === 'number' && typeof point?.usd_per_task === 'number' ? point.usd_per_task : null;
};
const median = (values) => {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length / 2;
  return sorted.length % 2 ? sorted[(sorted.length - 1) / 2] : (sorted[mid - 1] + sorted[mid]) / 2;
};

// ---------------------------------------------------------------------------
// Versions, dates, the staleness note
// ---------------------------------------------------------------------------

test('top-models.json measurement_source and observed_at say v5.1.0 observed 2026-12-20', () => {
  assert.equal(top.measurement_source.version, VERSION);
  assert.equal(top.observed_at, OBSERVED);
});

test('model-thinking-data.json benchmark and observed_at say v5.1.0 observed 2026-12-20', () => {
  assert.equal(thinking.benchmark.version, VERSION);
  assert.equal(thinking.observed_at, OBSERVED);
});

for (const [name, file] of [['top-models.json', 'models/top-models.json'], ['model-thinking-data.json', 'models/model-thinking-data.json']]) {
  test(`${name} no longer carries the old staleness note`, () => {
    const text = readFileSync(new URL(file, root), 'utf8');
    assert.doesNotMatch(text, /one major version behind/i);
    assert.doesNotMatch(text, /"staleness_note"/);
  });
}

// ---------------------------------------------------------------------------
// Every research model: measured points, list price
// ---------------------------------------------------------------------------

test('the research fixture exists, is an array of 50 records, and every record has key, provider and measured', () => {
  assert.ok(Array.isArray(research), 'the fixture is an array');
  assert.equal(research.length, 50);
  for (const record of research) {
    assert.equal(typeof record.key, 'string', 'key');
    assert.equal(typeof record.provider, 'string', `${record.key} provider`);
    assert.ok(record.measured && typeof record.measured === 'object', `${record.key} measured`);
  }
});

test('the research publishes a $/task for the headline variant of every scored model, and for no other variant', () => {
  for (const record of research) {
    const scored = Object.entries(record.measured).filter(([, point]) => typeof point.score === 'number');
    if (scored.length === 0) continue;
    const costed = scored.filter(([, point]) => typeof point.usd_per_task === 'number').map(([effort]) => effort);
    if (record.key === 'muse-wonder-full') { assert.deepEqual(costed, [], 'Muse Wonder Full has no published cost'); continue; }
    // The headline variant is always costed. A cost on another variant is allowed only when that point is itself sourced
    // (Opus 5.5 publishes every effort's $/task on its comparison page, each point with its own `source`); an unsourced one is
    // a scaled estimate and has no place in the research.
    assert.ok(costed.includes(record.headline_effort), `${record.key}: the headline variant carries a $/task`);
    const unsourced = scored
      .filter(([effort, point]) => effort !== record.headline_effort && typeof point.usd_per_task === 'number' && typeof point.source !== 'string')
      .map(([effort]) => effort);
    assert.deepEqual(unsourced, [], `${record.key}: a $/task off the headline variant needs its own source`);
  }
});

for (const model of research) {
  const found = registryEntry(model.key);
  const scored = Object.keys(researchPoints(model));

  if (scored.length === 0 || (!found && REMOVED.includes(model.key))) {
    // No v5.1 score (or a score but no cost, price or latency: Muse Wonder Full) at any effort: the model left the registry (not_listed with a reason) or is a frozen deprecated incumbent.
    test(`${model.key}: no v5.1 score, so it is not_listed with a reason or a frozen deprecated incumbent`, () => {
      if (!found) {
        const row = (top.not_listed ?? []).find((item) => item.key === model.key);
        assert.ok(row, `${model.key} is neither in the registry nor in not_listed`);
        assert.ok(typeof row.reason === 'string' && row.reason.trim(), `${model.key} not_listed reason`);
        return;
      }
      assert.ok(FROZEN.includes(model.key), `${model.key} has no v5.1 score and is not on the frozen list`);
      assert.equal(model.deprecated, true, `${model.key}: Artificial Analysis marks it deprecated`);
      assert.equal(found.entry.lifecycle?.status, 'deprecated');
      assert.equal(found.entry.measured_version, FROZEN_VERSION, 'the frozen points say which version they are');
      assert.match(found.entry.measurement_note ?? '', /fallback/i, 'the fallback note keeps it out of dominance checks and the report comparisons');
    });
    continue;
  }

  if (!found) {
    if (NEW_CANDIDATES.includes(model.key) || model.key === 'gpt-6-3-astra') test(`research model ${model.key} is in the registry`, () => assert.fail(`${model.key} is missing from models/top-models.json`));
    else test(`research model ${model.key} is in the registry`, () => assert.fail(`${model.key} is scored by the research but absent from the registry`));
    continue;
  }
  const { entry, where, key } = found;

  test(`${key}: measured scores equal the v5.1 research (whole numbers) and the set of scored efforts is the same`, () => {
    assert.deepEqual(scoresOf(registryPoints(model.key, entry.measured)), scoresOf(researchPoints(model)));
  });

  test(`${key}: the headline $/task is the published one; every other cost is flagged usd_estimated or null`, () => {
    const points = registryPoints(model.key, entry.measured);
    const published = researchPoints(model);
    for (const [effort, [, publishedUsd]] of Object.entries(published)) {
      const point = points[effort];
      if (publishedUsd !== null) {
        assert.equal(point.usd_per_task, publishedUsd, `${key} ${effort} published $/task`);
        assert.notEqual(point.usd_estimated, true, `${key} ${effort} is published, not estimated`);
      } else if (typeof point.usd_per_task === 'number') {
        assert.equal(point.usd_estimated, true, `${key} ${effort} carries a $/task the research does not publish: it must be flagged`);
        assert.equal(typeof point.usd_method, 'string', `${key} ${effort} usd_method`);
      } else {
        assert.equal(point.usd_per_task, null, `${key} ${effort} no cost basis stays null`);
      }
    }
  });

  test(`${key}: a flagged $/task is the v5.0.2 effort curve scaled to the v5.1 headline cost`, () => {
    const published = researchPoints(model);
    const headline = model.headline_effort;
    const headlineUsd = published[headline][1];
    const registryHeadline = Object.entries(EFFORT_NAMES[model.key] ?? {}).find(([name]) => name === headline)?.[1][0] ?? headline;
    for (const [effort, point] of Object.entries(entry.measured ?? {})) {
      if (point?.usd_estimated !== true) continue;
      // A method that names its shape is checked as it computes: the frozen gpt-6-1-sol v5.0.2 curve (GPT-6.2 Sol has its own
      // v5.0.2 reading, but its $/task is scaled from the gpt-6-1-sol shape by the method), unrounded; or a peer's v5.1
      // measured $/task ratio to its max (the 5.6 candidates scale Opus 5.5's measured shape), rounded to four decimals.
      const frozenShape = point.usd_method.match(/^v5\.0\.2 ([a-z0-9.-]+) effort\/max cost shape/);
      const measuredShape = point.usd_method.match(/^([a-z0-9.-]+) measured \$\/task ratio to its max/);
      if (frozenShape) {
        const peer = frozenShape[1];
        const shape = usd502(peer, effort) / usd502(peer, 'max');
        assert.equal(point.usd_per_task, round4(shape * headlineUsd), `${key} ${effort} frozen-curve shape of ${peer}`);
        continue;
      }
      if (measuredShape) {
        const peer = research.find((record) => record.key === measuredShape[1]);
        const shape = round4(peer.measured[effort].usd_per_task / peer.measured.max.usd_per_task);
        assert.equal(point.usd_per_task, round4(shape * headlineUsd), `${key} ${effort} measured-ratio shape of ${measuredShape[1]}`);
        continue;
      }
      const own = usd502(key, effort);
      const ownHeadline = usd502(key, registryHeadline);
      if (own !== null && ownHeadline !== null) {
        assert.equal(point.usd_per_task, round4((own * headlineUsd) / ownHeadline), `${key} ${effort} own-curve estimate`);
        continue;
      }
      // No v5.0.2 reading of its own: the median ratio of the same-provider peers the usd_method names.
      const peers = (point.usd_method.match(/ratio of ([a-z0-9, -]+) ×/)?.[1] ?? '').split(', ').filter(Boolean);
      assert.ok(peers.length > 0, `${key} ${effort}: no own v5.0.2 curve and no peers named in usd_method`);
      const ratios = peers.map((peer) => usd502(peer, effort) / usd502(peer, registryHeadline));
      assert.equal(point.usd_per_task, round4(median(ratios) * headlineUsd), `${key} ${effort} peer-curve estimate`);
    }
  });

  test(`${key}: list price matches the research input and output`, () => {
    if (key === 'mimo-v2-6-pro') { assert.equal(entry.price?.input_usd_per_mtok, 0.435, 'MiMo input: 0.435 on the provider page, 0.43 rounded by Artificial Analysis'); assert.equal(entry.price?.output_usd_per_mtok, model.price.output); return; }
    const price = where === 'models' ? entry.price : entry.price;
    assert.equal(price?.input_usd_per_mtok, model.price.input, `${key} input`);
    assert.equal(price?.output_usd_per_mtok, model.price.output, `${key} output`);
  });

  if (where === 'models') {
    test(`${key}: price_as_of is the provider page read (2026-12-09) or, for a model added now, the research read date`, () => {
      assert.ok([model.price.as_of, '2026-12-09'].includes(entry.price_as_of), `${key} price_as_of ${entry.price_as_of}`);
      if (NEW_CANDIDATES.includes(key) || key === 'gpt-6-3-astra') assert.equal(entry.price_as_of, model.price.as_of);
    });
  }
}

// ---------------------------------------------------------------------------
// Frozen deprecated incumbents keep their last reading and nothing else
// ---------------------------------------------------------------------------

for (const key of FROZEN) {
  test(`${key}: frozen reading equals the v5.0.2 research and is excluded from the cost-aware pool`, () => {
    const found = registryEntry(key);
    assert.ok(found, `${key} stays in the registry (harness ids and fallback seats resolve to it)`);
    const old = research502.find((record) => record.key === (key === 'claude-4-5-haiku' ? 'claude-haiku-4-5' : key));
    const frozen = Object.entries(old.measured).filter(([, point]) => typeof point.score === 'number').map(([effort, point]) => [effort === 'reasoning' ? 'enabled' : effort, Math.round(point.score), point.usd_per_task]);
    const held = Object.entries(found.entry.measured).filter(([, point]) => typeof point.score === 'number').map(([effort, point]) => [effort, point.score, point.usd_per_task]);
    assert.deepEqual(held.sort(), frozen.sort());
    assert.equal(found.entry.lifecycle.status, 'deprecated');
    assert.equal(found.entry.admission, 'incumbent');
  });
}

// ---------------------------------------------------------------------------
// Models that left the registry
// ---------------------------------------------------------------------------

for (const key of REMOVED) {
  test(`${key}: not in the registry, listed in not_listed with a reason`, () => {
    assert.equal(registryEntry(key), null, `${key} must not be in models or candidates`);
    const row = (top.not_listed ?? []).find((item) => item.key === key);
    assert.ok(row && typeof row.reason === 'string' && row.reason.trim().length > 20, `${key} not_listed reason`);
    assert.equal(thinking.models.some((entry) => entry.key === key), false, `${key} has no model-thinking-data row`);
  });
}

// ---------------------------------------------------------------------------
// New research models arrive as candidates
// ---------------------------------------------------------------------------

for (const key of NEW_CANDIDATES) {
  test(`${key} is added to models as an admission "candidate" with its v5.1 points`, () => {
    const entry = top.models.find((model) => model.key === key);
    assert.ok(entry, `${key} is missing from models/top-models.json`);
    assert.equal(entry.admission, 'candidate');
    assert.ok(['W', 'S', 'X', 'F'].includes(entry.tier), `${key} tier is a band placement, got ${entry.tier}`);
    assert.deepEqual(entry.eligible_tiers, [entry.tier]);
    assert.ok(['open', 'third-party'].includes(entry.ladder), `${key} sits on no first-party ladder, got ${entry.ladder}`);
    const source = research.find((model) => model.key === key);
    assert.deepEqual(scoresOf(registryPoints(key, entry.measured)), scoresOf(researchPoints(source)));
  });
}

for (const key of NOW_CANDIDATES) {
  test(`${key} (a tier-null incumbent before the refresh) is now a candidate placed by tier_bands`, () => {
    const entry = top.models.find((model) => model.key === key);
    assert.equal(entry.admission, 'candidate');
    assert.ok(['W', 'S', 'X', 'F'].includes(entry.tier));
    assert.deepEqual(entry.eligible_tiers, [entry.tier]);
  });
}

test('GPT-6.3 Astra is the Codex F incumbent, successor of GPT-6.2 Astra, with the v5.1 curve', () => {
  const entry = top.models.find((model) => model.key === 'gpt-6-3-astra');
  assert.equal(entry.admission, 'incumbent');
  assert.equal(entry.ladder, 'codex');
  assert.equal(entry.supersedes, 'gpt-6-2-astra');
  assert.equal(entry.api_ids.codex, 'gpt-6.3-astra');
  assert.deepEqual(Object.values(entry.measured).map((point) => point.score), [39, 54, 58, 59, 61]);
});

test('Claude Fable 5.2 `max` is index 62 on the new board', () => {
  assert.equal(top.models.find((model) => model.key === 'claude-fable-5-2').measured.max.score, 62);
});

// ---------------------------------------------------------------------------
// The two data files agree
// ---------------------------------------------------------------------------

test('model-thinking-data measurements equal top-models measured for every shared key', () => {
  const byKey = new Map([...top.models, ...(top.candidates ?? [])].map((model) => [model.key, model]));
  let shared = 0;
  for (const row of thinking.models) {
    const registry = byKey.get(row.key);
    if (!registry) continue;
    shared += 1;
    const fromThinking = thinkingRowsAsMeasured(row);
    const scored = (measured) => sortedEntries(Object.fromEntries(Object.entries(measured ?? {})
      .filter(([, point]) => typeof point?.score === 'number')
      .map(([effort, point]) => [effort, [point.score, point.usd_per_task ?? null]])));
    assert.deepEqual(scored(fromThinking), scored(registry.measured), `${row.key}: measurements differ between the two files`);
  }
  assert.ok(shared >= 30, `expected the files to share their models, shared ${shared}`);
});

test('every thinking-data cost_estimated effort is a usd_estimated point of the registry, and the reverse', () => {
  const byKey = new Map([...top.models, ...(top.candidates ?? [])].map((model) => [model.key, model]));
  for (const row of thinking.models) {
    const registry = byKey.get(row.key);
    const flagged = Object.entries(registry.measured ?? {}).filter(([, point]) => point?.usd_estimated === true).map(([effort]) => effort).sort();
    assert.deepEqual([...(row.cost_estimated ?? [])].sort(), flagged, `${row.key}: cost_estimated`);
  }
});

test('every registry model with a measured point also has its rows in model-thinking-data', () => {
  const have = new Set(thinking.models.map((row) => row.key));
  for (const model of [...top.models, ...(top.candidates ?? [])]) {
    const scored = Object.values(model.measured ?? {}).some((point) => typeof point?.score === 'number');
    if (scored) assert.ok(have.has(model.key), `${model.key} has measured points but no model-thinking-data row`);
  }
});

// ---------------------------------------------------------------------------
// Tier bands
// ---------------------------------------------------------------------------

test('tier_bands basis names v5.1.0 and neither v4.3.2 nor v5.0.2', () => {
  assert.match(top.tier_bands.basis, /v5\.1\.0/);
  assert.doesNotMatch(top.tier_bands.basis, /v4\.3\.2|v5\.0\.2/);
});

test('tier_bands are monotonic W<S<X<F with no gap and no overlap', () => {
  const { W, S, X, F } = top.tier_bands.bands;
  assert.equal(W.min, null, 'W has no lower bound');
  assert.equal(F.max, null, 'F has no upper bound');
  for (const [name, band] of Object.entries({ W, S, X, F })) {
    if (band.min !== null) assert.ok(Number.isInteger(band.min), `${name}.min is a whole score`);
    if (band.max !== null) assert.ok(Number.isInteger(band.max), `${name}.max is a whole score`);
  }
  for (const band of [S, X]) assert.ok(band.min <= band.max, 'a band is not empty');
  assert.ok(W.max < S.min && S.max < X.min && X.max < F.min, 'bands are ordered');
  assert.equal(S.min, W.max + 1, 'no gap between W and S');
  assert.equal(X.min, S.max + 1, 'no gap between S and X');
  assert.equal(F.min, X.max + 1, 'no gap between X and F');
});

test('the bands are calibrated on the v5.1 incumbents: W ends at Haiku 5.5 max, X is Opus 5.5 medium-xhigh', () => {
  const { W, X } = top.tier_bands.bands;
  const opus = top.models.find((model) => model.key === 'claude-opus-5-5').measured;
  const haiku = top.models.find((model) => model.key === 'claude-haiku-5-5').measured;
  assert.equal(W.max, Math.max(...Object.values(haiku).map((point) => point.score)));
  assert.equal(X.min, opus.medium.score);
  assert.equal(X.max, opus.xhigh.score);
});

test('each incumbent best measured score falls in its own band, or the band note names the exception', () => {
  const { bands, note } = top.tier_bands;
  const inBand = (tier, score) => {
    const { min, max } = bands[tier];
    return (min === null || score >= min) && (max === null || score <= max);
  };
  const outside = [];
  for (const model of top.models) {
    if (model.admission !== 'incumbent' || !model.tier) continue;
    const scores = Object.values(model.measured ?? {}).map((point) => point?.score).filter((score) => typeof score === 'number');
    if (scores.length === 0) continue;
    const best = Math.max(...scores);
    if (!inBand(model.tier, best)) outside.push({ model, best });
  }
  for (const { model, best } of outside) {
    // The note names a model by key or by display name, with or without the vendor word ("Opus 5", "Claude Opus 5").
    const names = [model.key, model.display_name, model.display_name?.replace(/^(claude|gpt-?)\s*/i, '')];
    const named = names.some((name) => typeof name === 'string' && name.length > 0 && note.toLowerCase().includes(name.toLowerCase()));
    assert.ok(named, `${model.key} (${model.tier}) has best score ${best} outside its band and tier_bands.note does not name it`);
  }
});

test('candidate tiers are the tier_bands placement of their best v5.1 score', () => {
  const { bands } = top.tier_bands;
  const place = (score) => {
    if (score <= bands.W.max) return 'W';
    if (score <= bands.S.max) return 'S';
    if (score <= bands.X.max) return 'X';
    return 'F';
  };
  for (const model of top.models) {
    if (model.admission !== 'candidate') continue;
    const scores = Object.values(model.measured ?? {}).map((point) => point?.score).filter((score) => typeof score === 'number');
    if (scores.length === 0) continue;
    const tier = place(Math.max(...scores));
    assert.equal(model.tier, tier, `${model.key}: best score ${Math.max(...scores)} places it in ${tier}`);
    assert.deepEqual(model.eligible_tiers, [tier], `${model.key} eligible_tiers`);
  }
});

// ---------------------------------------------------------------------------
// Incumbents keep their seats
// ---------------------------------------------------------------------------

test('the incumbents are the ladder models with the tier and eligible_tiers they had before the refresh (GPT-6.3 Astra is new)', () => {
  const incumbents = top.models.filter((model) => model.admission === 'incumbent');
  assert.deepEqual(incumbents.map((model) => model.key).sort(), Object.keys(INCUMBENT_TIERS).sort());
  for (const model of incumbents) {
    assert.equal(model.tier, INCUMBENT_TIERS[model.key].tier, `${model.key} tier`);
    assert.deepEqual(model.eligible_tiers, INCUMBENT_TIERS[model.key].eligible_tiers, `${model.key} eligible_tiers`);
  }
});

// ---------------------------------------------------------------------------
// Context window: the research label ("1M", "984k", "200k") against the registry window
// ---------------------------------------------------------------------------

/** A research label as a number of tokens: "1M" is 1,000,000 and "984k" is 984,000; null when the label is neither. */
function labelTokens(label) {
  const match = /^(\d+(?:\.\d+)?)([kM])$/.exec(String(label).trim());
  if (!match) return null;
  return Number(match[1]) * (match[2] === 'M' ? 1_000_000 : 1_000);
}

/**
 * True when a registry window agrees with a research label: within 6% of the label's decimal value (the vendor rounds
 * 1M to 1,050,000 and 984k is 1,000,000 at a whole-million scale), or, for an M label, the binary form (1M = 1,048,576).
 */
function windowMatchesLabel(label, registryWindow) {
  const tokens = labelTokens(label);
  if (tokens === null) throw new Error(`unparsed context_window_label ${JSON.stringify(label)}`);
  if (Math.abs(registryWindow - tokens) / tokens <= 0.06) return true;
  return /M$/.test(label) && registryWindow === Math.round(Number(label.slice(0, -1)) * 1_048_576);
}

test('the context-window helper reads k and M labels as decimal tokens', () => {
  assert.equal(labelTokens('1M'), 1_000_000);
  assert.equal(labelTokens('984k'), 984_000);
  assert.equal(labelTokens('200k'), 200_000);
  assert.equal(labelTokens('big'), null);
});

test('the context-window helper refuses a deliberately wrong registry window (it can fail)', () => {
  assert.equal(windowMatchesLabel('1M', 200_000), false, '1M label against a 200k window');
  assert.equal(windowMatchesLabel('200k', 1_000_000), false, '200k label against a 1M window');
  assert.equal(windowMatchesLabel('1M', 500_000), false, '1M label against a 500k window');
  assert.equal(windowMatchesLabel('1M', 1_048_576), true, '1M label, binary form');
  assert.equal(windowMatchesLabel('1M', 1_050_000), true, '1M label, vendor-rounded form');
  assert.equal(windowMatchesLabel('984k', 1_000_000), true, '984k label, within 6%');
});

const windowed = research.filter((record) => {
  const found = registryEntry(record.key);
  return found && typeof found.entry.context_window === 'number';
});

test('at least 35 of the 48 research records have a registry context window to compare with their label', () => {
  assert.ok(windowed.length >= 35, `compared ${windowed.length} records`);
});

for (const record of research) {
  const found = registryEntry(record.key);
  if (!found || typeof found.entry.context_window !== 'number') continue;
  test(`${record.key}: the registry context window matches the research label ${record.context_window_label}`, () => {
    assert.ok(labelTokens(record.context_window_label) !== null, `research label ${JSON.stringify(record.context_window_label)} is parsed`);
    assert.ok(
      windowMatchesLabel(record.context_window_label, found.entry.context_window),
      `${record.key}: registry context_window ${found.entry.context_window} does not match the label ${record.context_window_label}`,
    );
  });
}
