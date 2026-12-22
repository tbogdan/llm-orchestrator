// Registry refresh spec (RED phase): the models/top-models.json refresh from the new Artificial Analysis leaderboard.
//
// Data-driven: no score, price or tier is hardcoded here. The band edges come from top.tier_bands, the model list from
// top.models and top.candidates, the harness ids from models/harness-models.json. The only literal values are the
// previous source (v5.0.2, 2026-12-09, which the refresh must move past) and the names the refresh must cover.
//
// Expected RED on the current tree: the source version/date are still v5.0.2/2026-12-09, the top.not_listed array
// does not exist, and several named models have no registry entry.
import './state-preload.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const root = new URL('../', import.meta.url);
const readJson = (relative) => JSON.parse(readFileSync(new URL(relative, root), 'utf8'));

const top = readJson('models/top-models.json');
const thinking = readJson('models/model-thinking-data.json');
const harness = readJson('models/harness-models.json');

const PREVIOUS_VERSION = [5, 0, 2];
const PREVIOUS_DATE = '2026-12-09';

// Models the refresh must carry (display names as the leaderboard prints them).
const REQUIRED_MODELS = [
  'GPT-6.3 Astra',
  'Gemini Helium',
  'Mistral 5 Flash',
  'Mistral 5 Nano',
  'Tencent Hy4',
  'Amazon Ergo',
  'Muse Wonder',
  'Muse Ember',
  'DeepSeek V4.1 Flash',
  'Kimi K3.1 Pro',
  'MiniMax-M4',
  'Qwen4 Max',
  'GLM-5.4',
];

const norm = (value) => String(value).toLowerCase().replace(/[^a-z0-9]/g, '');
const entries = () => [...top.models, ...top.candidates];
const bestScore = (entry) => {
  const scores = Object.values(entry.measured ?? {})
    .map((point) => point?.score)
    .filter((score) => typeof score === 'number');
  return scores.length ? Math.max(...scores) : null;
};
const tierForScore = (score, bands) => {
  for (const [tier, edge] of Object.entries(bands)) {
    const min = edge.min ?? -Infinity;
    const max = edge.max ?? Infinity;
    if (score >= min && score <= max) return tier;
  }
  return null;
};
const parseVersion = (text) => {
  const match = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(String(text ?? ''));
  return match ? match.slice(1).map(Number) : null;
};
const isNewer = (parts, previous) => {
  for (let i = 0; i < 3; i += 1) {
    if (parts[i] !== previous[i]) return parts[i] > previous[i];
  }
  return false;
};
// Harness ids are normalised the way the registry folds them: vendor path and `:variant` suffix dropped, dots and dashes ignored.
// Only the two first-party ladders: OpenCode and Kilo ids are null / inventory-wide on purpose (top.harness_id_note), so a
// catalogue id there has no registry entry to resolve to.
const harnessIds = () => {
  const ids = [];
  for (const name of ['claude', 'codex']) {
    const section = harness[name] ?? {};
    // A null alias runs the registry's incumbent of its family (lib/model-families.mjs): it names no id to resolve.
    for (const alias of Object.values(section.aliases ?? {})) if (typeof alias === 'string') ids.push({ harness: name, id: alias });
    for (const item of section.models ?? []) {
      const id = typeof item === 'string' ? item : item?.id;
      if (typeof id === 'string') ids.push({ harness: name, id });
    }
  }
  return ids;
};
const stripId = (id) => id.replace(/^.*\//, '').replace(/:.*$/, '');

test('every registry model has a price with input and output list prices', () => {
  const missing = entries()
    .filter((entry) => typeof entry.price?.input_usd_per_mtok !== 'number' || typeof entry.price?.output_usd_per_mtok !== 'number')
    .map((entry) => entry.key);
  assert.deepEqual(missing, [], `models without a numeric input/output price: ${missing.join(', ')}`);
});

test('every registry model has a measured score at some effort', () => {
  const missing = entries().filter((entry) => bestScore(entry) === null).map((entry) => entry.key);
  assert.deepEqual(missing, [], `models without any measured score: ${missing.join(', ')}`);
});

test('every registry model has a tier that tier_bands defines', () => {
  const valid = new Set(Object.keys(top.tier_bands.bands));
  const invalid = entries().filter((entry) => !valid.has(entry.tier)).map((entry) => `${entry.key}=${entry.tier}`);
  assert.deepEqual(invalid, [], `models with a tier outside tier_bands: ${invalid.join(', ')}`);
});

test('every candidate tier matches the tier_bands edge its best measured score falls in', () => {
  const bands = top.tier_bands.bands;
  const mismatched = top.candidates
    .map((entry) => ({ key: entry.key, tier: entry.tier, expected: tierForScore(bestScore(entry), bands) }))
    .filter((row) => row.expected !== row.tier)
    .map((row) => `${row.key}: tier ${row.tier}, band ${row.expected}`);
  assert.deepEqual(mismatched, [], `candidates outside their band edges: ${mismatched.join('; ')}`);
});

test('every model named in the refresh is in the registry or listed in not_listed with a reason', () => {
  const notListed = Array.isArray(top.not_listed) ? top.not_listed : [];
  const missing = REQUIRED_MODELS.filter((name) => {
    const wanted = norm(name);
    const present = entries().some((entry) => norm(entry.display_name).includes(wanted) || norm(entry.key).includes(wanted));
    const excused = notListed.some((row) => norm(row?.name ?? '') === wanted && typeof row?.reason === 'string' && row.reason.trim());
    return !present && !excused;
  });
  assert.deepEqual(missing, [], `named models neither listed nor in not_listed with a reason: ${missing.join(', ')}`);
});

test('the registry source version is newer than v5.0.2', () => {
  const version = parseVersion(top.measurement_source?.version);
  assert.ok(version, `measurement_source.version is not a semver: ${top.measurement_source?.version}`);
  assert.ok(isNewer(version, PREVIOUS_VERSION), `measurement_source.version ${top.measurement_source.version} is not newer than v5.0.2`);
  const thinkingVersion = parseVersion(thinking.benchmark?.version);
  assert.ok(thinkingVersion && isNewer(thinkingVersion, PREVIOUS_VERSION), `models/model-thinking-data.json benchmark.version ${thinking.benchmark?.version} is not newer than v5.0.2`);
});

test('the registry observed date is later than 2026-12-09', () => {
  assert.match(top.observed_at, /^\d{4}-\d{2}-\d{2}$/);
  assert.ok(top.observed_at > PREVIOUS_DATE, `top-models observed_at ${top.observed_at} is not after ${PREVIOUS_DATE}`);
  assert.ok(thinking.observed_at > PREVIOUS_DATE, `model-thinking-data observed_at ${thinking.observed_at} is not after ${PREVIOUS_DATE}`);
});

test('every harness-models id resolves to a top-models entry', () => {
  const known = new Set();
  for (const entry of entries()) {
    known.add(norm(entry.key));
    for (const api of Object.values(entry.api_ids ?? {})) if (api) known.add(norm(stripId(api)));
  }
  // An id the registry cannot hold (Artificial Analysis scores the model nowhere) is excused only by a not_listed row that names
  // it in `harness_ids` and carries a reason.
  const excused = new Set((Array.isArray(top.not_listed) ? top.not_listed : [])
    .filter((row) => typeof row?.reason === 'string' && row.reason.trim())
    .flatMap((row) => (Array.isArray(row.harness_ids) ? row.harness_ids : [])));
  const unresolved = harnessIds()
    .filter(({ id }) => !known.has(norm(stripId(id))))
    .map(({ harness: name, id }) => `${name}:${id}`)
    .filter((id) => !excused.has(id));
  assert.deepEqual(unresolved, [], `harness ids with no top-models entry and no not_listed excuse: ${unresolved.join(', ')}`);
});

test('every registry model has a thinking-data row keyed by its key', () => {
  const rows = new Map(thinking.models.map((row) => [row.key, row]));
  const missing = entries().map((entry) => entry.key).filter((key) => !rows.has(key));
  assert.deepEqual(missing, [], `models with no models/model-thinking-data.json row: ${missing.join(', ')}`);
});

test('every thinking-data row carries the cost fields the thinking report reads', () => {
  const broken = thinking.models
    .filter((row) => typeof row.display_name !== 'string'
      || typeof row.input_usd_per_mtok !== 'number'
      || typeof row.output_usd_per_mtok !== 'number'
      || !Array.isArray(row.measurements)
      || !row.measurements.every((point) => Array.isArray(point) && point.length === 3
        && typeof point[0] === 'string'
        && (point[1] === null || typeof point[1] === 'number')
        && (point[2] === null || typeof point[2] === 'number')))
    .map((row) => row.key);
  assert.deepEqual(broken, [], `thinking-data rows missing display_name, input/output price or [effort, score, cost_usd] measurements: ${broken.join(', ')}`);
});
