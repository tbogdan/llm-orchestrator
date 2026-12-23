// Carried $/task marker (todo t557, t558). A cost carried from the v5.0.2 effort curve is a `usd_estimated` point of
// models/top-models.json. Every printer that shows such a cost must say `estimated`, whether the seat is a swap or is KEPT
// (not swapped), and a measured cost carries no marker.
//
// Contract (bin/route.mjs, lib/router.mjs, bin/dispatch.mjs, lib/dispatch-evidence.mjs):
//   route --help          the `--json` seat field list names `usd_estimated` (the seat carries the flag).
//   route --flow (text)   a phase whose cost is usd_estimated says `estimated` after its cost, kept or swapped.
//   dispatch --dry-run    the first line `about $X per task (estimated ...)` and the evidence line `$X per task (estimated) on`.
//   dispatch --dry-run --json   dispatch.est_usd_per_task gets a sibling `usd_estimated: true`.
//
// The kept-seat cases read the flags from models/top-models.json and name no model; the control uses a synthetic registry. Every dispatch runs with
// --dry-run from a fresh temporary cwd (never the repo cwd): a real dispatch writes the ledger.
import './state-preload.mjs';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import * as router from '../lib/router.mjs';
import { dispatchHeader, evidenceLines } from '../lib/dispatch-evidence.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const readJson = (path) => JSON.parse(readFileSync(root + path, 'utf8'));

const HARNESS = 'claude';
const FLOW_CASE = ['--task', 'INVESTIGATION', '--flow', '--complexity', 'MODERATE', '--harness', HARNESS];

function run(script, args, cwd = root) {
  return spawnSync(process.execPath, [root + script, ...args], { encoding: 'utf8', cwd });
}

function flowJson(args) {
  const result = run('bin/route.mjs', [...args, '--json']);
  assert.equal(result.status, 0, `bin/route.mjs exited ${result.status}: ${result.stderr}`);
  return JSON.parse(result.stdout);
}

function flowText(args) {
  const result = run('bin/route.mjs', [...args]);
  assert.equal(result.status, 0, `bin/route.mjs exited ${result.status}: ${result.stderr}`);
  return result.stdout.split('\n');
}

/** The registry point (model, effort) of models/top-models.json, or null. */
function registryPoint(topModels, modelKey, effort) {
  return topModels.models.find((entry) => entry.key === modelKey)?.measured?.[effort] ?? null;
}

/** A dispatch --dry-run from a fresh temporary cwd: its exit status and output. */
function dryRun(args) {
  const cwd = mkdtempSync(join(tmpdir(), 'carried-cost-marker-'));
  try {
    return run('bin/dispatch.mjs', [...args, '--dry-run', ...(args.includes('--json') ? [] : ['--explain'])], cwd);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------------------
// t557: route --help names the carried flag next to the seat field list
// ---------------------------------------------------------------------------

test('route --help: the --json seat field list names usd_estimated, so a carried $/task is visible in the seat contract', () => {
  const help = run('bin/route.mjs', ['--help']);
  assert.equal(help.status, 0, `route --help exited ${help.status}: ${help.stderr}`);
  const text = `${help.stdout}${help.stderr}`;
  const seatList = text.match(/runs as seat: \{([^}]*)\}/);
  assert.ok(seatList, 'the help has no "runs as seat: {...}" field list');
  assert.ok(seatList[1].includes('est_usd_per_task'), `the seat list lost est_usd_per_task: {${seatList[1]}}`);
  assert.ok(seatList[1].split(',').map((field) => field.trim()).includes('usd_estimated'), `the seat field list does not name usd_estimated: {${seatList[1]}}`);
});

// ---------------------------------------------------------------------------
// t558 (a): route --flow text marks a KEPT seat whose $/task is carried
// ---------------------------------------------------------------------------

test('route --flow text: a kept phase whose $/task is carried (usd_estimated) says estimated after its cost', () => {
  const topModels = readJson('models/top-models.json');
  const kept = flowJson(FLOW_CASE).phases.filter((phase) => phase.model && !phase.swapped_from && phase.usd_estimated === true);
  assert.ok(kept.length > 0, 'the real registry has no kept phase on a carried $/task: the case has nothing to check');
  const text = flowText(FLOW_CASE);
  for (const phase of kept) {
    assert.equal(registryPoint(topModels, phase.model, phase.effort)?.usd_estimated, true, `${phase.phase}: the registry point is not usd_estimated`);
    const line = text.find((candidate) => candidate.startsWith(`  ${phase.phase} — `));
    assert.ok(line, `${phase.phase}: no flow text line`);
    const cost = line.split(' — ').find((part) => /\$[0-9.]+/.test(part));
    assert.ok(cost, `${phase.phase}: the flow line shows no cost: ${line}`);
    assert.match(cost, /estimated/, `${phase.phase}: the cost of a kept carried $/task is not marked estimated: ${line}`);
  }
});

// ---------------------------------------------------------------------------
// t558 (b): dispatch --dry-run marks the seat's carried $/task on its first line and its evidence line
// ---------------------------------------------------------------------------

/** The first kept phase of the flow whose $/task is carried, with the role dispatch takes for it. */
function keptCarriedPhase() {
  const phase = flowJson(FLOW_CASE).phases.find((candidate) => candidate.model && !candidate.swapped_from && candidate.usd_estimated === true);
  assert.ok(phase, 'the real registry has no kept phase on a carried $/task');
  return phase;
}

test('dispatch --dry-run text: the first line and the evidence line of a kept carried $/task say estimated', () => {
  const phase = keptCarriedPhase();
  const role = phase.roles[0];
  const dispatch = dryRun(['--task-type', 'INVESTIGATION', '--phase', phase.phase, '--role', role, '--complexity', 'MODERATE', '--harness', HARNESS]);
  assert.equal(dispatch.status, 0, `dispatch --dry-run exited ${dispatch.status}: ${dispatch.stderr}`);
  const lines = dispatch.stdout.split('\n');
  assert.match(lines[0], /about ~?\$[0-9.]+ per task \(estimated/, `the first line does not mark the carried $/task: ${lines[0]}`);
  const evidence = lines.find((line) => line.startsWith('evidence: about ')) ?? '';
  assert.match(evidence, /\$[0-9.]+ per task \(estimated\) on /, `the evidence line does not mark the carried $/task: ${evidence}`);
});

test('dispatch --dry-run --json: dispatch.est_usd_per_task of a kept carried seat has the sibling usd_estimated: true', () => {
  const phase = keptCarriedPhase();
  const dispatch = dryRun(['--task-type', 'INVESTIGATION', '--phase', phase.phase, '--role', phase.roles[0], '--complexity', 'MODERATE', '--harness', HARNESS, '--json']);
  assert.equal(dispatch.status, 0, `dispatch --dry-run --json exited ${dispatch.status}: ${dispatch.stderr}`);
  const { dispatch: brief } = JSON.parse(dispatch.stdout);
  assert.equal(typeof brief.est_usd_per_task, 'number', 'the kept seat carries no $/task');
  assert.equal(brief.usd_estimated, true, 'dispatch.usd_estimated is not true for a carried $/task');
});

// ---------------------------------------------------------------------------
// Control: a measured $/task carries no marker (synthetic registry, one measured seat, one carried seat)
// ---------------------------------------------------------------------------

const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];

function fixtureModel(key, tier, measuredPoints, carried = false) {
  const points = {};
  for (const effort of EFFORTS) points[effort] = { score: null, usd_per_task: null };
  for (const [effort, [score, usd]] of Object.entries(measuredPoints)) points[effort] = { score, usd_per_task: usd, ...(carried ? { usd_estimated: true, usd_method: 'fixture estimate' } : {}) };
  return {
    key, display_name: key, provider: 'anthropic', ladder: 'claude', admission: 'incumbent', tier, eligible_tiers: [tier],
    api_ids: { codex: null, claude: key, opencode: null, kilo: null }, canonical_api_id: key, context_window: null, max_output_tokens: null,
    thinking: { control: 'effort', levels: EFFORTS, always_on: false },
    price: { input_usd_per_mtok: 1, output_usd_per_mtok: 5, cache_read_usd_per_mtok: null, cache_write_multiplier: null },
    long_context_surcharge: null, measured: points, indices: { thinking_cost_index: {}, marginal_thinking: {} },
    caps: { max_effort: 'max', share_max: null }, notes: [], sources: [], observed_at: '2026-12-20', price_as_of: '2026-12-20', price_source: 'fixture',
  };
}

test('control: a measured $/task carries no estimated marker on any printer, a carried one carries it on every printer', () => {
  const rowsOf = (carried) => router.rankModels({
    pair: 'S T2', harness: 'claude',
    topModels: { schema_version: 1, models: [fixtureModel('fixture-model', 'S', { medium: [31, 0.78] }, carried)] },
  }).filter((row) => row.model === 'fixture-model' && row.effort === 'medium');

  const [measuredRow] = rowsOf(false);
  const [carriedRow] = rowsOf(true);
  assert.ok(measuredRow && carriedRow, 'the fixture ranks no row');
  assert.notEqual(measuredRow.usd_estimated, true);
  assert.equal(carriedRow.usd_estimated, true);

  const ranked = (row) => router.explain([row]);
  assert.doesNotMatch(ranked(measuredRow), /estimated|~/, 'a measured ranked line is marked');
  assert.match(ranked(carriedRow), /~\$0\.78/, 'a carried ranked line is not marked');

  const header = (extra) => dispatchHeader({ tier: 'S', thinking_level: 'T2', model: 'fixture-model', effort: 'medium', role: null, est_usd_per_task: 0.78, ...extra });
  assert.doesNotMatch(header({}), /estimated/, 'a measured dispatch line is marked');
  assert.match(header({ usd_estimated: true }), /about ~\$0\.78 per task \(estimated/, 'a carried dispatch line is not marked');

  const evidence = (costEstimated) => evidenceLines({ signature: 'x', tier: 'S', pair: 'S T2', thinking: 'T2', cost: 0.78, costEstimated, belowTier: null }).join('\n');
  assert.doesNotMatch(evidence(false), /estimated/, 'a measured evidence line is marked');
  assert.match(evidence(true), /\$0\.78 per task \(estimated\) on /, 'a carried evidence line is not marked');
});
