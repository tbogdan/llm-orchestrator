// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
import './state-preload.mjs';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { classify, escalateSeat, loadMatrix, loadTopModels } from '../lib/router.mjs';

/**
 * The single model registry (models/top-models.json): every model lives there and nowhere else. The routing matrix keeps
 * policy only (tiers, thinking levels, floors, flows); the seat of a (ladder, tier, level) pair is derived from the
 * registry by lib/seats.mjs. These tests are the contract of that change.
 *
 * Assumed API (lib/seats.mjs, not written yet):
 *   deriveSeats(registry, matrix) -> { errors: string[], seats: { <ladder-or-provider>: { W|S|X|F: { incumbent: key|null,
 *       fallbacks: key[], candidates: key[] } } } }
 *     the seats key is the ladder name for the claude and codex ladders and the provider name for every other provider;
 *     a registry with a broken `supersedes` chain (cycle, missing key) reports it in `errors` and never throws.
 *   seatFor(registry, matrix, { ladder?, provider?, pair }) -> { model: key, effort } | null
 */

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const FIXTURE = new URL('./fixtures/seat-table.json', import.meta.url);
const SEATS_MODULE = new URL('../lib/seats.mjs', import.meta.url);

const registry = loadTopModels();
const allModels = [...registry.models, ...registry.candidates];
const everyEntry = [...allModels, ...registry.watchlist];

/** Every id the registry records for a model: its key and its per-harness and canonical API ids. */
const idsOf = (model) => [model.key, ...Object.values(model.api_ids ?? {}), model.canonical_api_id].filter((id) => typeof id === 'string' && id);
const REGISTRY_IDS = new Set(everyEntry.flatMap(idsOf));
const KEYS = new Set(everyEntry.map((model) => model.key));

const FAMILY_ID = /\b(claude|gpt|gemini|deepseek|kimi|qwen|glm|mistral|minimax|grok|muse|mimo|hy4|devstral|step)-[a-z0-9.-]*\d/i;

async function seats() {
  assert.ok(existsSync(SEATS_MODULE), 'lib/seats.mjs is missing: deriveSeats and seatFor must live there');
  return import(SEATS_MODULE.href);
}

const PAIRS = ['W T0-T1', 'W T2', 'W T3', 'S T1', 'S T2', 'S T3', 'X T2', 'X T3', 'X T4', 'F T3', 'F T4', 'F T5'];

/**
 * The recipes that make the router seat each pair: a default-routing kind, a step-up, a tier lowering. The seat is read from
 * the classification the router returns (`resolution`), never from the matrix directly. F T4 has no recipe: the router
 * reaches it by no input (an exploration raises only a non-review writing phase and none of them routes to X T4), so it is
 * read from the matrix row while the matrix still carries one.
 */
const RECIPES = {
  'W T0-T1': { kind: 'mechanical' },
  'W T2': { kind: 'standard_implementation', lowered_tier: 'W' },
  'W T3': { kind: 'complex_implementation', lowered_tier: 'W' },
  'S T1': { kind: 'mechanical', step_up: 1 },
  'S T2': { kind: 'standard_implementation' },
  'S T3': { kind: 'complex_implementation' },
  'X T2': { kind: 'standard_implementation', step_up: 1 },
  'X T3': { kind: 'complex_implementation', step_up: 1 },
  'X T4': { kind: 'critical_risk' },
  'F T3': { kind: 'frontier_planning' },
  'F T5': { kind: 'last_escalation' },
};

function routerSeat(pair, ladder) {
  const recipe = RECIPES[pair];
  if (!recipe) {
    const rows = loadMatrix().resolution?.[pair];
    // Once the matrix drops its resolution rows the router cannot be asked for this pair at all: the frozen value stands.
    if (!rows) return existsSync(FIXTURE) ? fixture()[ladder]?.[pair] ?? null : null;
    const row = rows[ladder];
    return row ? { model: row.model, effort: row.effort } : null;
  }
  const out = classify({ ...recipe, harness: ladder });
  // A pair the ladder has no seat for is redirected to another pair: that is "no seat" here.
  if (out.pair !== pair || !out.resolution) return null;
  return { model: out.resolution.model, effort: out.resolution.effort };
}

function routerSeatTable() {
  const table = {};
  for (const ladder of ['claude', 'codex']) {
    table[ladder] = {};
    for (const pair of PAIRS) table[ladder][pair] = routerSeat(pair, ladder);
  }
  return table;
}

if (process.env.UPDATE_SEAT_FIXTURE === '1') {
  writeFileSync(FIXTURE, `${JSON.stringify({
    _note: 'Freezes the seats of 2026-12-22 before the registry derivation: the {model, effort} the router seats for each matrix pair on the claude and codex ladders (null: no seat on that ladder). A data change that promotes a model updates this file on purpose. Regenerate with UPDATE_SEAT_FIXTURE=1 node --test tests/single-model-registry.test.mjs.',
    ...routerSeatTable(),
  }, null, 2)}\n`);
}

function fixture() { return JSON.parse(readFileSync(FIXTURE, 'utf8')); }
const clone = (value) => JSON.parse(JSON.stringify(value));

test('SM-1 the seat table the router computes equals the frozen fixture (behaviour freeze)', () => {
  const frozen = fixture();
  assert.match(frozen._note, /2026-12-22/);
  const { _note, ...expected } = frozen;
  assert.deepEqual(routerSeatTable(), expected);
  // The fixture also agrees with the matrix rows it was generated against while those rows exist.
  const matrix = loadMatrix();
  for (const ladder of ['claude', 'codex']) {
    for (const pair of PAIRS) {
      const row = matrix.resolution?.[pair]?.[ladder];
      if (row === undefined) continue;
      assert.deepEqual(expected[ladder][pair], row === null ? null : { model: row.model, effort: row.effort }, `${ladder} ${pair}`);
    }
  }
});

function* stringsOf(value, path = '$') {
  if (typeof value === 'string') yield { path, text: value };
  else if (Array.isArray(value)) for (const [index, item] of value.entries()) yield* stringsOf(item, `${path}[${index}]`);
  else if (value && typeof value === 'object') {
    for (const [key, item] of Object.entries(value)) {
      yield { path: `${path}.${key} (key)`, text: key };
      yield* stringsOf(item, `${path}.${key}`);
    }
  }
}

const isModelId = (text) => REGISTRY_IDS.has(text) || FAMILY_ID.test(text);

test('SM-2 the routing matrix names no model: not in a value, a key or a prose note', () => {
  const matrix = JSON.parse(readFileSync(join(ROOT, 'registries/routing-matrix.json'), 'utf8'));
  const offenders = [];
  for (const { path, text } of stringsOf(matrix)) if (isModelId(text)) offenders.push(`${path}: ${text.length > 80 ? `${text.slice(0, 80)}...` : text}`);
  assert.deepEqual(offenders, [], `${offenders.length} model id(s) in registries/routing-matrix.json:\n${offenders.join('\n')}`);
});

const SKIPPED_JSON = new Set(['models/top-models.json', 'models/harness-models.json', 'models/model-thinking-data.json']);

function filesUnder(dir, extension) {
  const out = [];
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) out.push(...filesUnder(path, extension));
    else if (path.endsWith(extension)) out.push(path);
  }
  return out;
}

test('SM-3 the registry is the only model list: no other registry or model JSON, and no module, holds a model key', () => {
  const offenders = [];
  const jsonFiles = [...filesUnder(join(ROOT, 'registries'), '.json'), ...filesUnder(join(ROOT, 'models'), '.json')];
  for (const file of jsonFiles) {
    const name = relative(ROOT, file);
    if (SKIPPED_JSON.has(name)) continue;
    for (const { path, text } of stringsOf(JSON.parse(readFileSync(file, 'utf8')))) if (KEYS.has(text) || REGISTRY_IDS.has(text)) offenders.push(`${name} ${path}: ${text}`);
  }
  const quoted = [...REGISTRY_IDS].map((id) => id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const literal = new RegExp(`['"\`](${quoted.join('|')})['"\`]`);
  for (const file of [...filesUnder(join(ROOT, 'lib'), '.mjs'), ...filesUnder(join(ROOT, 'bin'), '.mjs')]) {
    // lib/auto-install.mjs is owned elsewhere and is not read by this test.
    if (file.endsWith('lib/auto-install.mjs')) continue;
    const lines = readFileSync(file, 'utf8').split('\n');
    for (const [index, line] of lines.entries()) {
      if (/^\s*(\/\/|\*|\/\*)/.test(line)) continue;
      const hit = literal.exec(line);
      if (hit) offenders.push(`${relative(ROOT, file)}:${index + 1}: ${hit[1]}`);
    }
  }
  assert.deepEqual(offenders, [], `${offenders.length} model literal(s) outside the registry:\n${offenders.join('\n')}`);
});

/** The seats key of a registry model: the ladder name for claude and codex, the provider for every other provider. */
const ownerOf = (model) => (['claude', 'codex'].includes(model.ladder) ? model.ladder : model.provider);
const deprecated = (model) => model.lifecycle?.status === 'deprecated';

test('SM-4 deriveSeats reproduces the frozen seat table, pair by pair, from the registry', async () => {
  const { deriveSeats, seatFor } = await seats();
  const matrix = loadMatrix();
  const derived = deriveSeats(registry, matrix);
  assert.deepEqual(derived.errors, [], 'the real registry derives without errors');
  const { _note, ...expected } = fixture();
  for (const ladder of ['claude', 'codex']) {
    for (const pair of PAIRS) {
      assert.deepEqual(seatFor(registry, matrix, { ladder, pair }), expected[ladder][pair], `${ladder} ${pair}`);
    }
  }
  // The head of each chain holds the tier: the newest non-deprecated incumbent.
  assert.equal(derived.seats.claude.X.incumbent, 'claude-opus-5-6');
  assert.equal(derived.seats.codex.X.incumbent, 'gpt-6-2-sol');
  assert.equal(derived.seats.codex.F.incumbent, 'gpt-6-3-astra');
  assert.ok(derived.seats.codex.X.fallbacks.includes('gpt-6-1-sol'));
  assert.equal(derived.seats.claude.X.fallbacks[0], 'claude-opus-5-5');
});

test('SM-5 every live registry model is accounted for as incumbent, fallback or candidate of its provider and tier', async () => {
  const { deriveSeats } = await seats();
  const { seats: table } = deriveSeats(registry, loadMatrix());
  const missing = [];
  for (const model of allModels) {
    if (deprecated(model) || !model.tier) continue;
    const slot = table[ownerOf(model)]?.[model.tier];
    const placed = slot && (slot.incumbent === model.key || slot.fallbacks?.includes(model.key) || slot.candidates?.includes(model.key));
    if (!placed) missing.push(`${model.key} (${ownerOf(model)} ${model.tier})`);
  }
  assert.deepEqual(missing, [], `models missing from the derived seats: ${missing.join(', ')}`);
  // A provider that has only candidates still has its seat entries.
  for (const provider of ['deepseek', 'moonshot', 'alibaba', 'z.ai']) assert.ok(table[provider], `provider ${provider} has derived seats`);
  // A watchlist entry (no tier, not admitted) appears nowhere in the output.
  const text = JSON.stringify(table);
  for (const entry of registry.watchlist) assert.ok(!text.includes(`"${entry.key}"`), `watchlist entry ${entry.key} must not be seated`);
});

test('SM-5b candidates of a provider tier are ordered by their cheapest measured $/task, unmeasured last', async () => {
  const { deriveSeats } = await seats();
  const { seats: table } = deriveSeats(registry, loadMatrix());
  const byKey = new Map(allModels.map((model) => [model.key, model]));
  const cost = (key) => {
    const points = Object.values(byKey.get(key)?.measured ?? {}).map((point) => point?.usd_per_task).filter((value) => typeof value === 'number');
    return points.length > 0 ? Math.min(...points) : Infinity;
  };
  for (const [owner, tiers] of Object.entries(table)) {
    for (const [tier, slot] of Object.entries(tiers)) {
      const costs = (slot.candidates ?? []).map(cost);
      assert.deepEqual(costs, [...costs].sort((a, b) => a - b), `${owner} ${tier} candidates ${slot.candidates}`);
    }
  }
});

/** A registry with synthetic models of one synthetic provider appended: the real models stay, the chain under test is new. */
function withModels(...extra) {
  const copy = clone(registry);
  copy.models.push(...extra.map((model) => clone(model)));
  return copy;
}

function synthetic(key, overrides = {}) {
  return {
    key,
    display_name: key,
    provider: 'synth',
    ladder: 'third-party',
    admission: 'incumbent',
    tier: 'S',
    eligible_tiers: ['S'],
    api_ids: { codex: null, claude: null, opencode: null, kilo: null },
    thinking: { control: 'reasoning_effort', levels: ['low', 'medium', 'high'], default_for_tier: 'medium' },
    price: { input_usd_per_mtok: 1, output_usd_per_mtok: 4 },
    measured: { low: { score: 40, usd_per_task: 0.1 }, medium: { score: 45, usd_per_task: 0.2 }, high: { score: 50, usd_per_task: 0.4 } },
    ...overrides,
  };
}

const slotOf = async (reg, owner = 'synth', tier = 'S') => {
  const { deriveSeats } = await seats();
  return deriveSeats(reg, loadMatrix()).seats[owner]?.[tier];
};

test('SM-6a the superseding model holds the tier whatever the key or list order', async () => {
  const older = synthetic('zz-model-1');
  const newer = synthetic('aa-model-2', { supersedes: 'zz-model-1' });
  for (const order of [[older, newer], [newer, older]]) {
    const slot = await slotOf(withModels(...order));
    assert.equal(slot.incumbent, 'aa-model-2');
    assert.deepEqual(slot.fallbacks, ['zz-model-1']);
  }
});

test('SM-6b the head of a three-link chain wins and the fallbacks run newest first', async () => {
  const a = synthetic('m-a');
  const b = synthetic('m-b', { supersedes: 'm-a' });
  const c = synthetic('m-c', { supersedes: 'm-b' });
  for (const order of [[a, b, c], [c, a, b], [b, c, a]]) {
    const slot = await slotOf(withModels(...order));
    assert.equal(slot.incumbent, 'm-c');
    assert.deepEqual(slot.fallbacks, ['m-b', 'm-a']);
  }
});

test('SM-6c a deprecated head is skipped in favour of the next link', async () => {
  const a = synthetic('m-a');
  const b = synthetic('m-b', { supersedes: 'm-a' });
  const c = synthetic('m-c', { supersedes: 'm-b', lifecycle: { status: 'deprecated' } });
  const slot = await slotOf(withModels(a, b, c));
  assert.equal(slot.incumbent, 'm-b');
  assert.ok(slot.fallbacks.includes('m-a'));
  assert.notEqual(slot.incumbent, 'm-c');
});

test('SM-6d a cycle or a supersedes pointing at a missing key is reported in `errors`, never thrown', async () => {
  const { deriveSeats } = await seats();
  const cycle = withModels(synthetic('c-a', { supersedes: 'c-b' }), synthetic('c-b', { supersedes: 'c-a' }));
  const cycleOut = deriveSeats(cycle, loadMatrix());
  assert.ok(Array.isArray(cycleOut.errors) && cycleOut.errors.length > 0, 'a cycle is an error');
  assert.ok(cycleOut.errors.some((message) => /c-a|c-b/.test(message)), 'the error names a model of the cycle');
  const dangling = withModels(synthetic('d-a', { supersedes: 'no-such-model' }));
  const danglingOut = deriveSeats(dangling, loadMatrix());
  assert.ok(danglingOut.errors.some((message) => /no-such-model/.test(message)), 'the error names the missing key');
});

test('SM-6e deriveSeats does not mutate its input', async () => {
  const { deriveSeats } = await seats();
  const copy = withModels(synthetic('p-a'), synthetic('p-b', { supersedes: 'p-a' }));
  const matrix = clone(loadMatrix());
  const before = JSON.stringify([copy, matrix]);
  deriveSeats(copy, matrix);
  assert.equal(JSON.stringify([copy, matrix]), before);
});

test('SM-7 a new provider needs no matrix edit: its incumbent seats, and a newer model takes the seat over', async () => {
  const { seatFor } = await seats();
  const matrix = loadMatrix();
  const before = JSON.stringify(matrix);
  const first = synthetic('acme-1', { provider: 'acme' });
  const one = withModels(first);
  assert.deepEqual(seatFor(one, matrix, { provider: 'acme', pair: 'S T2' }), { model: 'acme-1', effort: 'medium' });
  const two = withModels(first, synthetic('acme-2', { provider: 'acme', supersedes: 'acme-1' }));
  assert.deepEqual(seatFor(two, matrix, { provider: 'acme', pair: 'S T2' }), { model: 'acme-2', effort: 'medium' });
  assert.equal(JSON.stringify(matrix), before, 'the matrix is untouched');
  // A tier the provider has no model for has no seat.
  assert.equal(seatFor(one, matrix, { provider: 'acme', pair: 'X T3' }), null);
});

test('SM-8 the matrix keeps policy only: no seat holders, no escalation ladder, no model ids in the resolution rows', () => {
  const matrix = JSON.parse(readFileSync(join(ROOT, 'registries/routing-matrix.json'), 'utf8'));
  for (const key of ['tier_order', 'thinking_levels', 'review_seat', 'risk_floors', 'cheap_seat_exemptions']) assert.ok(key in matrix, `${key} stays`);
  for (const [tier, row] of Object.entries(matrix.tiers)) {
    assert.ok(row.name && row.responsibility, `tier ${tier} keeps name and responsibility`);
    assert.ok(!('incumbents' in row), `tiers.${tier}.incumbents is derived from the registry`);
    assert.ok(!('fallbacks' in row), `tiers.${tier}.fallbacks is derived from the registry`);
  }
  assert.ok(!('escalation_ladder' in matrix), 'escalation_ladder is dead data and goes');
  const ids = [...stringsOf(matrix.resolution ?? {})].filter(({ text }) => isModelId(text));
  assert.deepEqual(ids, [], 'resolution rows hold no model id');

  const schema = JSON.parse(readFileSync(join(ROOT, 'schemas/routing-matrix.schema.json'), 'utf8'));
  const requiredNames = [];
  const walk = (node) => {
    if (Array.isArray(node)) node.forEach(walk);
    else if (node && typeof node === 'object') {
      if (Array.isArray(node.required)) requiredNames.push(...node.required);
      Object.values(node).forEach(walk);
    }
  };
  walk(schema);
  for (const removed of ['incumbents', 'fallbacks', 'escalation_ladder']) assert.ok(!requiredNames.includes(removed), `the schema must not require ${removed}`);
  assert.ok(!schema.required?.includes('escalation_ladder'));
});

test('SM-9 review-streak escalation works with no escalation_ladder and no seat holders in the matrix', () => {
  const matrix = clone(loadMatrix());
  delete matrix.escalation_ladder;
  for (const row of Object.values(matrix.tiers)) { delete row.incumbents; delete row.fallbacks; }
  const step = escalateSeat('S T2', { role: 'backend-fixer', taskType: 'BUG_FIX', step: 'escalate_at' }, matrix);
  assert.ok(step, 'a step is returned');
  assert.equal(step.from, 'S T2');
  assert.equal(step.degraded, false);
  assert.notEqual(step.to, step.from);
  assert.deepEqual(step, escalateSeat('S T2', { role: 'backend-fixer', taskType: 'BUG_FIX', step: 'escalate_at' }, loadMatrix()), 'the same step as with the full matrix');
});

/** Non-test code that must name no model: every directory and root module the package ships, bar the three data files. */
const CODE_DIRS = ['lib', 'bin', 'hooks', 'adapters', 'agents', 'commands', 'skills', 'registries', 'schemas', 'workflows'];
const CODE_EXTENSIONS = ['.mjs', '.js', '.json', '.sh'];
const DATA_FILES = new Set(['models/top-models.json', 'models/harness-models.json', 'models/model-thinking-data.json']);
const QUOTED_IDS = new RegExp(`['"\`](${[...REGISTRY_IDS].map((id) => id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})['"\`]`);
const ID_SHAPED = /\b(claude|gpt|gemini|deepseek|kimi|qwen|glm|mistral|minimax|grok|muse|mimo|hy4|devstral|step)-[a-z0-9.-]*\d|\b(devstral|hy4)\b/i;

function codeFiles() {
  const out = [];
  for (const dir of CODE_DIRS) {
    const path = join(ROOT, dir);
    if (!existsSync(path)) continue;
    for (const extension of CODE_EXTENSIONS) out.push(...filesUnder(path, extension));
  }
  for (const entry of readdirSync(ROOT)) if (entry.endsWith('.mjs') && statSync(join(ROOT, entry)).isFile()) out.push(join(ROOT, entry));
  // lib/auto-install.mjs is owned elsewhere and is not read by this test.
  return [...new Set(out)].filter((file) => !DATA_FILES.has(relative(ROOT, file)) && !file.endsWith('lib/auto-install.mjs'));
}

/** The text of a source line with its comment dropped (a whole-line comment is dropped entirely). */
function codeOf(line) {
  if (/^\s*(\/\/|\*|\/\*|#)/.test(line)) return '';
  return line.replace(/(^|\s)\/\/\s.*$/, '$1').replace(/\/\*.*?\*\//g, '');
}

test('SM-10 no non-test code names a model: no registry key, api id or id-shaped literal outside the three data files', () => {
  const offenders = [];
  for (const file of codeFiles()) {
    const name = relative(ROOT, file);
    if (file.endsWith('.json')) {
      for (const { path, text } of stringsOf(JSON.parse(readFileSync(file, 'utf8')))) if (REGISTRY_IDS.has(text) || ID_SHAPED.test(text)) offenders.push(`${name} ${path}: ${text.slice(0, 80)}`);
      continue;
    }
    let inBlock = false;
    for (const [index, raw] of readFileSync(file, 'utf8').split('\n').entries()) {
      if (inBlock) { if (raw.includes('*/')) inBlock = false; continue; }
      if (/^\s*\/\*/.test(raw) && !raw.includes('*/')) { inBlock = true; continue; }
      const line = codeOf(raw);
      const hit = QUOTED_IDS.exec(line) ?? ID_SHAPED.exec(line);
      if (hit) offenders.push(`${name}:${index + 1}: ${hit[0]}`);
    }
  }
  assert.deepEqual(offenders, [], `${offenders.length} model name(s) in non-test code:\n${offenders.join('\n')}`);
});
