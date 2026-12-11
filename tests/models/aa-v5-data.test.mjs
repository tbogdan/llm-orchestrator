// Artificial Analysis Intelligence Index v5.0.2 import (release 1.12.23), RED-phase spec.
//
// Source of truth: tests/fixtures/aa-v5.0.2-research.json, a public-data copy of the research file (observed 2026-12-09,
// 40 models, scores to 2 decimals, $/task to 4).
// The registry convention: scores are the WHOLE-NUMBER displayed scores (Math.round of the 2-decimal value),
// usd_per_task is kept exactly as the research has it (up to 4 decimals: rounding would collapse cheap points into ties
// and the router chooses by cost), a point the research has no value for stays null/absent, nothing is
// interpolated, and v5.0.2 is never mixed with v4.3.2.
//
// The fixture holds only public benchmark scores, list prices and source URLs, so it is committed and no test is skipped.
import '../state-preload.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const root = new URL('../../', import.meta.url);
const RESEARCH_PATH = new URL('tests/fixtures/aa-v5.0.2-research.json', root);

const readJson = (url) => JSON.parse(readFileSync(url, 'utf8'));
const research = readJson(RESEARCH_PATH);
const top = readJson(new URL('models/top-models.json', root));
const thinking = readJson(new URL('models/model-thinking-data.json', root));

const VERSION = 'v5.0.2';
const OBSERVED = '2026-12-09';

// ---------------------------------------------------------------------------
// Explicit tables the tests rely on. Anything not listed here is checked strictly.
// ---------------------------------------------------------------------------

/** Research key -> registry key, where the registry names the model differently (top-models.json `alias_note`). */
const REGISTRY_KEY = { 'claude-haiku-4-5': 'claude-4-5-haiku' };

/**
 * Research effort name -> the registry effort names that may carry it.
 *  - Claude Haiku 4.5 has no effort enum: the research calls its one thinking-on point `reasoning`, the registry's
 *    budget control calls it `enabled` (and `disabled` stays an unscored row).
 *  - Qwen3.8 Max: the research reads the one point as `xhigh` (it has no official level list); the registry has so far
 *    filed it as `default`. Either name is accepted, the point itself is not negotiable.
 */
const EFFORT_NAMES = {
  'claude-haiku-4-5': { reasoning: ['enabled'] },
  'qwen3-8-max': { xhigh: ['xhigh', 'default'] },
};

/** Rounding exceptions: a research point whose registry value is allowed to differ from the rule. Empty on purpose. */
const ROUNDING_EXCEPTIONS = [];

/** Research models with no value at all: the registry must carry no measured score for them. */
const NO_VALUE = ['claude-sonnet-5', 'claude-fable-5', 'gpt-5-6-sol', 'qwen3-8-flash'];

/** New in the research, absent from the registry today: must arrive as `admission: "candidate"` entries. */
const NEW_CANDIDATES = ['qwen4-max', 'glm-5-4', 'kimi-k3-1-pro', 'minimax-m4', 'minimax-m3-1-flash'];

/**
 * qwen3-8-flash has no AA entry at all, so no data. Decision documented here: it MAY be added (then it must be a
 * candidate with no measured score) or left out; either is accepted, a measured score is not.
 */
const OPTIONAL_NO_DATA = ['qwen3-8-flash'];

/** The 23 incumbents (admission "incumbent") of models/top-models.json at HEAD before the import: tier and eligible_tiers must not move. */
const INCUMBENT_TIERS = {
  'gpt-5-6-luna': { tier: 'W', eligible_tiers: ['W'] },
  'gpt-6-luna': { tier: 'W', eligible_tiers: ['W'] },
  'gpt-5-6-terra': { tier: 'S', eligible_tiers: ['S'] },
  'gpt-6-1-terra': { tier: 'S', eligible_tiers: ['S'] },
  'gpt-5-6-sol': { tier: 'X', eligible_tiers: ['X'] },
  'gpt-6-sol': { tier: 'X', eligible_tiers: ['S', 'X'] },
  'gpt-6-1-sol': { tier: 'X', eligible_tiers: ['X'] },
  'gpt-6-2-sol': { tier: 'X', eligible_tiers: ['X'] },
  'gpt-6-astra': { tier: 'F', eligible_tiers: ['F'] },
  'gpt-6-2-astra': { tier: 'F', eligible_tiers: ['F'] },
  'claude-4-5-haiku': { tier: 'W', eligible_tiers: ['W'] },
  'claude-haiku-5-5': { tier: 'W', eligible_tiers: ['W'] },
  'claude-sonnet-5': { tier: 'S', eligible_tiers: ['S'] },
  'claude-sonnet-5-5': { tier: 'S', eligible_tiers: ['S'] },
  'claude-opus-5': { tier: 'X', eligible_tiers: ['X'] },
  'claude-opus-5-5': { tier: 'X', eligible_tiers: ['X'] },
  'claude-fable-5': { tier: 'F', eligible_tiers: ['F'] },
  'claude-fable-5-2': { tier: 'F', eligible_tiers: ['F'] },
  'claude-fable-5-1': { tier: 'F', eligible_tiers: ['F'] },
  'grok-4-7': { tier: null, eligible_tiers: [] },
  'gemini-4-carbon': { tier: null, eligible_tiers: [] },
  'gemini-4-neon': { tier: null, eligible_tiers: [] },
  'gemini-4-hydrogen': { tier: null, eligible_tiers: [] },
};

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const roundScore = (value) => Math.round(value);

/** The registry entry for a research key: an entry of `models`, else of the top-level `candidates` list. */
function registryEntry(researchKey) {
  const key = REGISTRY_KEY[researchKey] ?? researchKey;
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

/** The scored points of a research model: `{ effort: [score, usd] }`, rounded by the registry rule. */
function researchPoints(model) {
  const out = {};
  for (const [effort, point] of Object.entries(model.measured ?? {})) {
    if (typeof point?.score !== 'number') continue;
    out[effort] = [roundScore(point.score), typeof point.usd_per_task === 'number' ? point.usd_per_task : null];
  }
  return out;
}

/** The scored points of a registry `measured` map, folded onto the research's effort names. */
function registryPoints(researchKey, measured) {
  const out = {};
  for (const [effort, point] of Object.entries(measured ?? {})) {
    if (typeof point?.score !== 'number') continue;
    out[canonicalEffort(researchKey, effort)] = [point.score, typeof point.usd_per_task === 'number' ? point.usd_per_task : null];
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

// ---------------------------------------------------------------------------
// Versions, dates, the staleness note
// ---------------------------------------------------------------------------

test('top-models.json measurement_source and observed_at say v5.0.2 observed 2026-12-09', () => {
  assert.equal(top.measurement_source.version, VERSION);
  assert.equal(top.observed_at, OBSERVED);
});

test('model-thinking-data.json benchmark and observed_at say v5.0.2 observed 2026-12-09', () => {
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
// Every research model: measured points, list price, limits
// ---------------------------------------------------------------------------

test('the research fixture exists, is an array of 40 records, and every record has key, provider and measured', () => {
  assert.ok(Array.isArray(research), 'the fixture is an array');
  assert.equal(research.length, 40);
  for (const record of research) {
    assert.equal(typeof record.key, 'string', 'key');
    assert.equal(typeof record.provider, 'string', `${record.key} provider`);
    assert.ok(record.measured && typeof record.measured === 'object', `${record.key} measured`);
  }
});

for (const model of research) {
  const found = registryEntry(model.key);

  if (!found) {
    if (NEW_CANDIDATES.includes(model.key) || OPTIONAL_NO_DATA.includes(model.key)) continue;
    test(`research model ${model.key} is in the registry`, () => assert.fail(`${model.key} is in the research but neither in models nor in candidates, and is not on the documented lists`));
    continue;
  }
  const { entry, where, key } = found;

  test(`${key}: measured points equal the v5.0.2 research (scores to whole numbers, $/task exactly as the research has it)`, () => {
    const expected = researchPoints(model);
    for (const exception of ROUNDING_EXCEPTIONS.filter((item) => item.key === key)) delete expected[exception.effort];
    const actual = registryPoints(model.key, entry.measured);
    for (const exception of ROUNDING_EXCEPTIONS.filter((item) => item.key === key)) delete actual[exception.effort];
    // The set of scored points in the registry is exactly the set the research derives: no leftover v4.3.2 point, none missing.
    assert.deepEqual(sortedEntries(actual), sortedEntries(expected));
  });

  test(`${key}: an effort the research has no value for is null or absent in the registry`, () => {
    for (const [effort, point] of Object.entries(model.measured ?? {})) {
      if (typeof point?.score === 'number') continue;
      const names = EFFORT_NAMES[model.key]?.[effort] ?? [effort];
      for (const name of names) {
        const held = entry.measured?.[name];
        assert.ok(held === undefined || (held.score === null && held.usd_per_task === null), `${key} ${name} must stay null (research has no v5.0.2 value), got ${JSON.stringify(held)}`);
      }
    }
  });

  test(`${key}: list price matches the research input and output`, () => {
    assert.equal(entry.price?.input_usd_per_mtok, model.price.input, `${key} input`);
    assert.equal(entry.price?.output_usd_per_mtok, model.price.output, `${key} output`);
  });

  if (where === 'models') {
    test(`${key}: price_as_of is the research read date`, () => {
      // Every one of the 40 prices was read on the provider's own page on 2026-12-09 (update note, "Source and method").
      assert.equal(entry.price_as_of, model.price.as_of);
    });

    test(`${key}: context_window and max_output_tokens match the research where it has them`, () => {
      if (typeof model.context_window === 'number') assert.equal(entry.context_window, model.context_window, `${key} context_window`);
      if (typeof model.max_output_tokens === 'number') assert.equal(entry.max_output_tokens, model.max_output_tokens, `${key} max_output_tokens`);
    });
  }
}

// ---------------------------------------------------------------------------
// The four models with no value at all
// ---------------------------------------------------------------------------

for (const key of NO_VALUE) {
  test(`${key}: no measured score survives (research has no v5.0.2 value at any effort)`, () => {
    const found = registryEntry(key);
    if (!found) {
      assert.ok(OPTIONAL_NO_DATA.includes(key), `${key} may be absent only when it is on the optional list`);
      return;
    }
    const scored = Object.entries(found.entry.measured ?? {}).filter(([, point]) => typeof point?.score === 'number');
    assert.deepEqual(scored, [], `${key} still carries a score`);
    // A model with no data is placed by list price and succession, never by score; nothing may be stored as $/task either.
    const costed = Object.entries(found.entry.measured ?? {}).filter(([, point]) => typeof point?.usd_per_task === 'number');
    assert.deepEqual(costed, [], `${key} still carries a $/task`);
  });
}

// ---------------------------------------------------------------------------
// New research models arrive as candidates
// ---------------------------------------------------------------------------

for (const key of NEW_CANDIDATES) {
  test(`${key} is added to models as an admission "candidate" with its v5.0.2 points`, () => {
    const entry = top.models.find((model) => model.key === key);
    assert.ok(entry, `${key} is missing from models/top-models.json`);
    assert.equal(entry.admission, 'candidate');
    assert.ok(['W', 'S', 'X', 'F'].includes(entry.tier), `${key} tier is a band placement, got ${entry.tier}`);
    assert.deepEqual(entry.eligible_tiers, [entry.tier]);
    assert.ok(['open', 'third-party'].includes(entry.ladder), `${key} sits on no first-party ladder, got ${entry.ladder}`);
    const source = research.find((model) => model.key === key);
    assert.deepEqual(sortedEntries(registryPoints(key, entry.measured)), sortedEntries(researchPoints(source)));
  });
}

test('qwen3-8-flash (no AA data) is either absent or a candidate with no measured score', () => {
  const entry = top.models.find((model) => model.key === 'qwen3-8-flash');
  if (!entry) return;
  assert.equal(entry.admission, 'candidate');
  assert.deepEqual(Object.values(entry.measured ?? {}).filter((point) => typeof point?.score === 'number'), []);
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

test('every registry model with a measured point also has its rows in model-thinking-data', () => {
  const have = new Set(thinking.models.map((row) => row.key));
  for (const model of [...top.models, ...(top.candidates ?? [])]) {
    const scored = Object.values(model.measured ?? {}).some((point) => typeof point?.score === 'number');
    if (scored) assert.ok(have.has(model.key), `${model.key} has measured points but no model-thinking-data row`);
  }
});

for (const model of research) {
  const found = registryEntry(model.key);
  if (!found) continue;
  test(`${found.key}: model-thinking-data rows equal the v5.0.2 research (whole scores, $/task exactly)`, () => {
    const row = thinking.models.find((entry) => entry.key === found.key);
    const expected = researchPoints(model);
    if (Object.keys(expected).length === 0) {
      assert.deepEqual(Object.values(thinkingRowsAsMeasured(row ?? {})).filter((point) => typeof point?.score === 'number'), []);
      return;
    }
    assert.ok(row, `${found.key} is missing from model-thinking-data.json`);
    assert.deepEqual(sortedEntries(registryPoints(model.key, thinkingRowsAsMeasured(row))), sortedEntries(expected));
  });
}

// ---------------------------------------------------------------------------
// Tier bands
// ---------------------------------------------------------------------------

test('tier_bands basis names v5.0.2 and no longer v4.3.2', () => {
  assert.match(top.tier_bands.basis, /v5\.0\.2/);
  assert.doesNotMatch(top.tier_bands.basis, /v4\.3\.2/);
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

test('candidate tiers are the tier_bands placement of their best v5.0.2 score', () => {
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

test('the 23 incumbents are still incumbents, with the tier and eligible_tiers they had before the import', () => {
  const incumbents = top.models.filter((model) => model.admission === 'incumbent');
  assert.deepEqual(incumbents.map((model) => model.key).sort(), Object.keys(INCUMBENT_TIERS).sort());
  for (const model of incumbents) {
    assert.equal(model.tier, INCUMBENT_TIERS[model.key].tier, `${model.key} tier`);
    assert.deepEqual(model.eligible_tiers, INCUMBENT_TIERS[model.key].eligible_tiers, `${model.key} eligible_tiers`);
  }
});
