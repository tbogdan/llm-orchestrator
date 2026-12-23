// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// Shared fixture of the cost-printer tests (cost-printer-guard, cost-surfaces): a SYNTHETIC registry the real CLIs run on.
//
// The CLIs read models/top-models.json next to their own file, with no override, so a registry variant is a scratch copy of
// the package (bin, lib, models, registries, policies, ...) whose models/top-models.json is rewritten: the real files are
// never touched and a dispatch run from it never reaches the repository ledger (every dispatch also runs with --dry-run
// from a fresh scratch cwd).
//
// A variant is the REAL registry with every `estimated` bridge map removed (the only `estimated` word left on a printed
// line is the carried-cost marker under test) and its `$/task` flags set by `carried`:
//   'all'                        every priced point is flagged `usd_estimated` (a carried $/task)
//   'none'                       no point is flagged: the identical measured twin
//   ['model:effort', ...]        exactly those points are flagged
// `patch` rewrites points: { 'model:effort': { score, usd_per_task, ... } } merged over the point.
// `bridged: ['model:effort', ...]` keeps that model's `estimated` (bridge) map entry for the effort, and only it, and sets
// measured[effort].score = null so the router's pointOf takes the bridge: the seat's score AND its $/task are estimated
// (owner decision: a bridged point's cost counts as estimated everywhere). Models with a map: gpt-5-6-luna, gpt-5-6-terra,
// gpt-6-sol, claude-opus-5.
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const root = fileURLToPath(new URL('../', import.meta.url));
const PACKAGE_PARTS = ['bin', 'lib', 'models', 'registries', 'policies', 'schemas', 'adapters', 'hooks', 'agents', 'commands', 'skills', 'workflows'];
const PACKAGE_FILES = ['package.json', 'SKILL.md', 'protocol.md'];

const base = mkdtempSync(join(tmpdir(), 'cost-registry-'));
process.on('exit', () => rmSync(base, { recursive: true, force: true }));
const cache = new Map();

/** The synthetic registry (parsed JSON) of a variant. */
export function variantRegistry({ carried = 'none', patch = {}, bridged = [] } = {}) {
  const registry = JSON.parse(readFileSync(join(root, 'models/top-models.json'), 'utf8'));
  const wanted = Array.isArray(carried) ? new Set(carried) : null;
  const bridges = new Set(bridged);
  for (const model of [...registry.models, ...(registry.candidates ?? [])]) {
    const kept = {};
    for (const [effort, estimate] of Object.entries(model.estimated ?? {})) {
      if (!bridges.has(`${model.key}:${effort}`)) continue;
      if (typeof estimate?.score !== 'number' || typeof estimate?.usd_per_task !== 'number') throw new Error(`bridged ${model.key}:${effort}: the bridge map has no score and cost`);
      kept[effort] = estimate;
      model.measured ??= {};
      model.measured[effort] = { ...(model.measured[effort] ?? {}), score: null };
    }
    for (const key of bridges) {
      if (key.startsWith(`${model.key}:`) && !kept[key.slice(model.key.length + 1)]) throw new Error(`bridged ${key}: the model has no bridge map entry for it`);
    }
    delete model.estimated;
    if (Object.keys(kept).length > 0) model.estimated = kept;
    for (const [effort, point] of Object.entries(model.measured ?? {})) {
      const key = `${model.key}:${effort}`;
      if (patch[key]) Object.assign(point, patch[key]);
      if (point.usd_per_task === null || point.usd_per_task === undefined) continue;
      const flagged = carried === 'all' || (wanted !== null && wanted.has(key));
      if (flagged) Object.assign(point, { usd_estimated: true, usd_method: 'fixture: carried from another benchmark version' });
      else { delete point.usd_estimated; delete point.usd_method; }
    }
  }
  return registry;
}

/** The scratch package of a variant, built once; returns its absolute directory (with a trailing slash). */
export function variantPackage(spec = {}) {
  const key = JSON.stringify(spec);
  if (cache.has(key)) return cache.get(key);
  const dir = join(base, `pkg-${cache.size}`);
  mkdirSync(dir, { recursive: true });
  for (const part of PACKAGE_PARTS) cpSync(join(root, part), join(dir, part), { recursive: true });
  for (const file of PACKAGE_FILES) cpSync(join(root, file), join(dir, file));
  writeFileSync(join(dir, 'models/top-models.json'), JSON.stringify(variantRegistry(spec)));
  cache.set(key, `${dir}/`);
  return `${dir}/`;
}

/**
 * A fresh scratch copy of a variant's package with files rewritten (a mutation test): `edits` maps a package-relative path
 * to (text) => newText. Returns its absolute directory (with a trailing slash). Never cached.
 */
export function packageCopy(spec = {}, edits = {}) {
  const dir = mkdtempSync(join(base, 'mutant-'));
  cpSync(variantPackage(spec), dir, { recursive: true });
  for (const [relative, edit] of Object.entries(edits)) {
    const path = join(dir, relative);
    let before = '';
    try { before = readFileSync(path, 'utf8'); } catch { /* a new file */ }
    writeFileSync(path, edit(before));
  }
  return `${dir}/`;
}

const scratchCwd = () => mkdtempSync(join(base, 'cwd-'));

/**
 * A fresh inventory file (observed now) that exposes exactly `ids` (inventory/api ids) on `harness`, every effort: the
 * way a case seats a deprecated bridged model the full ladder would never pick. Returns its absolute path.
 */
export function inventoryFile(harness, ids, { provider = 'openai' } = {}) {
  const dir = mkdtempSync(join(base, 'inventory-'));
  const path = join(dir, 'inventory.json');
  writeFileSync(path, JSON.stringify({
    schema_version: 1, harness, observed_at: new Date().toISOString(), source: 'cost-registry-fixture', status: 'available', limitations: [],
    models: ids.map((id) => ({ id, provider, efforts: ['none', 'low', 'medium', 'high', 'xhigh', 'max'], availability: 'exposed', source: 'cost-registry-fixture' })),
  }));
  return path;
}

/** Run a CLI of a package (the repo's, or a variant's) from a fresh scratch cwd: { status, stdout, stderr }. */
export function runCli(packageDir, script, args, { cwd = scratchCwd(), env = {} } = {}) {
  const result = spawnSync(process.execPath, [join(packageDir, script), ...args], { encoding: 'utf8', cwd, env: { ...process.env, ...env } });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

/** A fresh scratch git project: the ledger a dispatch or `budget` writes lands here, never in the repository. */
export function scratchProject() {
  const project = mkdtempSync(join(base, 'project-'));
  spawnSync('git', ['init', '-q', project]);
  return project;
}

/** A CLI of a variant run IN a scratch project (`--project` is passed), with a throwaway state root. */
export function runInProject(spec, project, script, args) {
  return runCli(variantPackage(spec), script, [...args, '--project', project], { cwd: project, env: { XDG_STATE_HOME: mkdtempSync(join(base, 'state-')), LLM_ORCHESTRATOR_STATE: '' } });
}

/** `bin/route.mjs` on a variant: the JSON document, or the text lines. Exit 2 (a blocked seat) is an answer, not a failure. */
export function routeJson(spec, args) {
  const result = runCli(variantPackage(spec), 'bin/route.mjs', [...args, '--json']);
  if (![0, 2].includes(result.status)) throw new Error(`route ${args.join(' ')} exited ${result.status}: ${result.stderr}`);
  return JSON.parse(result.stdout);
}

export function routeText(spec, args) {
  const result = runCli(variantPackage(spec), 'bin/route.mjs', args);
  if (![0, 2].includes(result.status)) throw new Error(`route ${args.join(' ')} exited ${result.status}: ${result.stderr}`);
  return result.stdout.split('\n');
}

/** `bin/dispatch.mjs --dry-run` on a variant (never a real dispatch: that writes the ledger). */
export function dispatchDry(spec, args, { json = false } = {}) {
  const result = runCli(variantPackage(spec), 'bin/dispatch.mjs', [...args, '--dry-run', ...(json ? ['--json'] : ['--explain'])]);
  if (result.status !== 0) throw new Error(`dispatch ${args.join(' ')} --dry-run exited ${result.status}: ${result.stderr}`);
  return json ? JSON.parse(result.stdout) : result.stdout.split('\n');
}

// ---------------------------------------------------------------------------
// What the three layers read off a surface
// ---------------------------------------------------------------------------

/** A dollar figure of a printed line, with an optional `~` and what follows it up to the next figure. */
const FIGURE = /~?\$\d[\d.]*(?:\/(?:task|flow|phase)| per task)?/g;
const MARKED_TAIL = /^[ ,]*\(?estimated\b/;

/** Per-MTok list prices and the configured cost-band thresholds are not registry-derived $/task figures. */
export function withoutNonCostFigures(line) {
  return line
    .replace(/\$[\d.]+\/\$[\d.]+ per MTok/g, '')
    .replace(/\(healthy band [^)]*\)/g, '')
    .replace(/\b(?:above|below) \$[\d.]+/g, '');
}

/** Every `$<digit>` figure of a line with whether `estimated` follows it directly: [{ figure, marked }]. */
export function printedFigures(line) {
  const text = withoutNonCostFigures(line);
  const found = [];
  for (const match of text.matchAll(FIGURE)) {
    const tail = text.slice(match.index + match[0].length);
    found.push({ figure: match[0], marked: MARKED_TAIL.test(tail) });
  }
  return found;
}

/** The figures of a line a measured run may mark: the flow total (`projected total ~$X estimated`), which rests on an assumed fan-out. */
export function flowTotalFigures(line) {
  const text = withoutNonCostFigures(line);
  const found = [];
  for (const match of text.matchAll(/projected total\s*(~?-?<?\$\d[\d,]*(?:\.\d+)?)/g)) found.push(match[1].replace(/^~/, ''));
  return found;
}

/** The printed lines that carry a registry-derived `$<digit>` figure. */
export const costLines = (lines) => lines.filter((line) => printedFigures(line).length > 0);

/**
 * Layer 2: every cost figure of a JSON document, at any depth, that is not marked as the run says (`carried`: every point
 * is flagged; else none is). An object with `est_usd_per_task` carries `usd_estimated: true` iff its source is flagged, the
 * key absent otherwise; a derived figure (a saving, a total, a mean) carries `<key>_estimated: true`, or its object's
 * `usd_estimated: true`, by the same rule. Returns the offending paths.
 */
export const DERIVED_COST_KEYS = ['saved_usd', 'savings_usd_per_task', 'est_total_usd', 'mean_usd_per_task', 'est_usd_phase', 'saves_usd'];
/**
 * `bridged` (an iterable of 'model:effort', the run's `bridged` spec, with carried 'none'): an object that names a bridged
 * seat (`model` + `effort`) and carries `est_usd_per_task` must have `usd_estimated: true`, and its derived keys their flag;
 * every other object with `est_usd_per_task` must have none. A derived figure of an object that names no bridged seat is
 * not judged in this mode (its sources are not on the object; the surface tests pin those).
 */
let apiIdKeys = null;
/** The registry key a seat name stands for: the key itself, or the key of the model one of whose api ids it is. */
function registryKeyOf(name) {
  if (typeof name !== 'string') return name;
  if (apiIdKeys === null) {
    apiIdKeys = new Map();
    const registry = JSON.parse(readFileSync(join(root, 'models/top-models.json'), 'utf8'));
    for (const model of [...registry.models, ...(registry.candidates ?? [])]) {
      apiIdKeys.set(model.key, model.key);
      for (const id of Object.values(model.api_ids ?? {})) if (typeof id === 'string' && !apiIdKeys.has(id)) apiIdKeys.set(id, model.key);
    }
  }
  return apiIdKeys.get(name) ?? name;
}

export function costFlagViolations(value,{ carried, bridged = null, path = '$' } = {}) {
  if (bridged !== null && !(bridged instanceof Set)) bridged = new Set(bridged);
  const found = [];
  if (Array.isArray(value)) {
    value.forEach((entry, index) => found.push(...costFlagViolations(entry, { carried, bridged, path: `${path}[${index}]` })));
  } else if (value && typeof value === 'object' && bridged !== null) {
    // The seat's registry key: `key` where the object carries both (an inventory_ladder entry names the api id in `model`
    // and the registry key in `key`), else `model` read as a registry key or an api id (a dispatch brief names the api id).
    const seatKey = typeof value.key === 'string' ? value.key : registryKeyOf(value.model);
    const names = typeof seatKey === 'string' && `${seatKey}:${value.effort}`;
    const isBridged = names !== false && bridged.has(names);
    if (typeof value.est_usd_per_task === 'number') {
      if (isBridged && value.usd_estimated !== true) found.push(`${path}.est_usd_per_task of the bridged seat ${names} has no usd_estimated: true`);
      if (!isBridged && value.usd_estimated !== undefined) found.push(`${path}.usd_estimated is present on a measured figure${names ? ` (${names})` : ''}`);
    }
    if (isBridged) {
      for (const key of DERIVED_COST_KEYS) {
        if (typeof value[key] === 'number' && value[`${key}_estimated`] !== true && value.usd_estimated !== true) found.push(`${path}.${key} of the bridged seat ${names} has no ${key}_estimated: true`);
      }
    }
    for (const [key, child] of Object.entries(value)) found.push(...costFlagViolations(child, { carried, bridged, path: `${path}.${key}` }));
  } else if (value && typeof value === 'object') {
    const flagged = (key) => value[key] === true;
    if (typeof value.est_usd_per_task === 'number') {
      if (carried && !flagged('usd_estimated')) found.push(`${path}.est_usd_per_task has no usd_estimated: true (every source point is carried)`);
      if (!carried && value.usd_estimated !== undefined) found.push(`${path}.usd_estimated is present on a measured figure`);
    }
    for (const key of DERIVED_COST_KEYS) {
      if (typeof value[key] !== 'number') continue;
      const has = flagged(`${key}_estimated`) || flagged('usd_estimated');
      if (carried && !has) found.push(`${path}.${key} (a derived cost of carried points) has no ${key}_estimated: true`);
      // A flow or plan total rests on an assumed fan-out: it is flagged on a measured run too (and must be).
      if (key === 'est_total_usd') {
        if (!carried && !flagged('est_total_usd_estimated')) found.push(`${path}.${key} (a flow total) has no est_total_usd_estimated: true on a measured run: the fan-out is assumed`);
        continue;
      }
      if (!carried && (flagged(`${key}_estimated`) || flagged('usd_estimated'))) found.push(`${path}.${key} is flagged estimated on a measured figure`);
    }
    for (const [key, child] of Object.entries(value)) found.push(...costFlagViolations(child, { carried, path: `${path}.${key}` }));
  }
  return found;
}
