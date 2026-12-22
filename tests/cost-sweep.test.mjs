// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// The cost sweep: ONE table of entry points (CLI_MODES), every bin/*.mjs mode run on a synthetic registry and on its twin,
// read by a context-free oracle. It replaces "a list of surfaces" with "a list of entry points": a printer added behind any
// mode is read here whatever file it lives in. Layer 1 of tests/cost-printer-guard.test.mjs is frozen as a lint.
//
// Runs (tests/cost-registry-fixture.mjs builds each as a scratch copy of the package; nothing touches the repository):
//   carried         every priced registry point is carried (`usd_estimated`): EVERY figure an output shows is estimated
//   measured        the identical measured twin: NO figure carries a marker or a flag
//   bridged         GPT-5.6 Terra and Luna bridged at low..xhigh and their measured `max` carried, on codex with an
//                   inventory exposing only those two: every seat point is estimated, so every figure is
//   bridged-twin    the same inventory on the measured twin: no figure is marked
//
// Frozen invariant (the oracle enforces it, the builder implements it in lib/cost-figure.mjs):
//   * a `$` figure gets the word `estimated` after it (a leading `~` is optional; the oracle accepts `~` before it or
//     `estimated` after it, any marker form renderCost produces: ` estimated`, ` (estimated)`, ` (estimated, not measured)`);
//   * a dimensionless value derived from a cost (a thinking-cost index, a benchmark cost index, a cost_multiplier, a
//     `N×` ratio) gets a leading `~` ONLY (never the word `estimated`), and in JSON `<key>_estimated: true`;
//   * ONE marker style per output: the marked `$` figures of one output all have the `~` or all go without it;
//   * on a twin no figure carries `~` or `estimated`, and no JSON key `usd_estimated` / `<key>_estimated` is present (the
//     key is absent, never false).
// JSON: every key matching /usd|cost|saving|total|mean|index|multiplier/ whose value is a number has a sibling
// `usd_estimated: true` or `<key>_estimated: true` on a carried or bridged run.
// Non-cost grammar (shared with layer 3, tests/cost-registry-fixture.mjs withoutNonCostFigures): `$X/$Y per MTok` list
// prices, `(healthy band ...)`, `above|below $X` thresholds, and a table column whose header names `MTok`. There is no
// per-mode or per-line allow-list: a mode that legitimately prints no figure says so (`figures: 'none'`) and is held to it.
//
// Sabotage canary: with LLM_ORCHESTRATOR_TEST_COST_FLAG_OFF=1, lib/cost-figure.mjs costFlag() returns false (test-only);
// the sweep must then find new violations on at least 3 bins, so the oracle is proven to read live output.
import './state-preload.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { inventoryFile, packageCopy as fixturePackageCopy, root, runCli, scratchProject, variantPackage as fixturePackage, variantRegistry, withoutNonCostFigures } from './cost-registry-fixture.mjs';
import { FRONTIER_SWAP_REGISTRY } from './dispatch-fixture.mjs';

export const CANARY_ENV = 'LLM_ORCHESTRATOR_TEST_COST_FLAG_OFF';

// Real paths: on macOS the temporary directory is a symlink, and a bin that compares process.argv[1] with its own
// (resolved) module URL would then skip its main block and print nothing.
const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'cost-sweep-')));
const variantPackage = (spec) => `${realpathSync(fixturePackage(spec))}/`;
const packageCopy = (spec) => `${realpathSync(fixturePackageCopy(spec))}/`;
const scratchDir = (prefix) => mkdtempSync(join(scratch, `${prefix}-`));

// ---------------------------------------------------------------------------
// The runs
// ---------------------------------------------------------------------------

const BRIDGE_EFFORTS = ['low', 'medium', 'high', 'xhigh'];
const BRIDGED_SPEC = {
  carried: ['gpt-5-6-terra:max', 'gpt-5-6-luna:max'],
  bridged: [...BRIDGE_EFFORTS.map((effort) => `gpt-5-6-terra:${effort}`), ...BRIDGE_EFFORTS.map((effort) => `gpt-5-6-luna:${effort}`)],
};
const BRIDGED_INVENTORY = inventoryFile('codex', ['gpt-5.6-terra', 'gpt-5.6-luna']);
/** The bridged run's twin: the same seats, their bridge figures written as MEASURED points (no map, no flag). */
const BRIDGED_TWIN_SPEC = (() => {
  const bridges = new Map(variantRegistry(BRIDGED_SPEC).models.filter((model) => model.estimated).map((model) => [model.key, model.estimated]));
  const patch = {};
  for (const key of BRIDGED_SPEC.bridged) {
    const [model, effort] = key.split(':');
    const estimate = bridges.get(model)[effort];
    patch[key] = { score: estimate.score, usd_per_task: estimate.usd_per_task };
  }
  return { carried: 'none', patch };
})();

const CLAUDE = { harness: 'claude', inv: [], reviewArea: ['--area', 'payments'], fixArea: ['--area', 'auth'], writer: 'claude-sonnet-5-6' };
// The bridged inventory exposes W and S models only: a seat the auth or payments floor raises to X would be blocked.
const CODEX = { harness: 'codex', inv: ['--inventory', BRIDGED_INVENTORY], reviewArea: [], fixArea: ['--area', 'none'], writer: 'gpt-5-6-luna' };
const RUNS = [
  // The Claude runs patch Fable 5.2 `xhigh` to 62 @ $2.00 (FRONTIER_SWAP_REGISTRY): the live registry has no swap onto tier F, so
  // the ledger the budget row reads would hold no swap and its saving figure would never be exercised.
  { name: 'carried', spec: { carried: 'all', ...FRONTIER_SWAP_REGISTRY }, twin: false, ctx: CLAUDE },
  { name: 'measured', spec: { carried: 'none', ...FRONTIER_SWAP_REGISTRY }, twin: true, ctx: CLAUDE },
  { name: 'bridged', spec: BRIDGED_SPEC, twin: false, bridged: true, ctx: CODEX },
  { name: 'bridged-twin', spec: BRIDGED_TWIN_SPEC, twin: true, bridged: true, ctx: CODEX },
];

/** An availability inventory that exposes every model of the thinking data (the `models report --available` input). */
function thinkingInventory() {
  const data = JSON.parse(readFileSync(join(root, 'models/model-thinking-data.json'), 'utf8'));
  const known = new Set(['openai', 'anthropic', 'xai', 'x.ai', 'xiaomi']);
  const models = data.models.filter((model) => model.api_id && known.has(String(model.provider).toLowerCase()))
    .map((model) => ({ id: model.api_id, provider: model.provider, efforts: model.measurements.map(([effort]) => effort), availability: 'exposed', source: 'cost-sweep' }));
  const path = join(scratchDir('thinking-inventory'), 'inventory.json');
  writeFileSync(path, JSON.stringify({ schema_version: 1, harness: 'claude', observed_at: new Date().toISOString(), source: 'cost-sweep', status: 'available', limitations: [], models }));
  return path;
}
const THINKING_INVENTORY = thinkingInventory();

const ADVISOR_PACKET = (() => {
  const path = join(scratchDir('packet'), 'PACKET.md');
  writeFileSync(path, '# Packet\n\nDecide between two designs for a cache.\n');
  return path;
})();

// ---------------------------------------------------------------------------
// CLI_MODES: every entry point. `args(ctx)` builds the argv; `format` is text or json; `figures: 'none'` says the mode
// legitimately prints no cost figure (with why) and is held to it; `bridged: true` runs it in the bridged runs too.
// kind 'cli' runs bin/<bin> from a scratch cwd; 'project' runs it in a scratch git project (after `setup`); 'file' reads
// the file the mode writes in a fresh package copy; 'api' imports a lib entry from the scratch package in a child node.
// ---------------------------------------------------------------------------

const FIX = (ctx) => ['--task', 'BUG_FIX', '--phase', 'fix', '--role', 'backend-fixer', '--harness', ctx.harness, ...ctx.inv];
const REVIEW = (ctx) => ['--task', 'BUG_FIX', '--phase', 'review', '--role', 'code-reviewer', ...ctx.reviewArea, '--harness', ctx.harness, ...ctx.inv];
const DISPATCH_FIX = (ctx) => ['--task-type', 'BUG_FIX', '--phase', 'fix', '--role', 'backend-fixer', ...ctx.fixArea, '--complexity', 'MODERATE', '--harness', ctx.harness, ...ctx.inv];
// A seat that takes the equal-score swap onto tier F on the patched Claude registry (code-reviewer, security: opus-5-6 xhigh ->
// fable-5-2 xhigh). backend-fixer on the same area swaps within tier X only, so the ledger the budget row reads would hold no F swap.
const DISPATCH_SWAP = (ctx) => ['--task-type', 'BUG_FIX', '--phase', 'review', '--role', 'llm-orchestrator:code-reviewer', '--area', 'security', '--complexity', 'MODERATE', '--harness', ctx.harness, ...ctx.inv];
const PLAN_FLOW = { task_type: 'BUG_FIX', complexity: 'MODERATE', harness: 'claude', shards: [
  { id: 'fix', task_type: 'BUG_FIX', phase: 'fix', role: 'backend-fixer', area: 'auth' },
  { id: 'review', task_type: 'BUG_FIX', phase: 'review', role: 'code-reviewer', area: 'auth', depends_on: ['fix'] },
] };

const both = (row) => [{ ...row, format: 'text' }, { ...row, mode: `${row.mode} --json`, format: 'json', args: (ctx) => [...row.args(ctx), '--json'] }];

export const CLI_MODES = [
  // bin/route.mjs: a seat, a review seat, --cheapest-thinking, --flow (estimate), candidates and economy, --writer-model,
  // the registry ranking (rank), --list.
  ...both({ bin: 'route.mjs', mode: 'seat', kind: 'cli', args: FIX, bridged: true, ok: [0, 2] }),
  ...both({ bin: 'route.mjs', mode: 'review seat', kind: 'cli', args: REVIEW, bridged: true, ok: [0, 2] }),
  ...both({ bin: 'route.mjs', mode: '--cheapest-thinking', kind: 'cli', args: (ctx) => [...FIX(ctx), '--cheapest-thinking'], bridged: true, ok: [0, 2] }),
  ...both({ bin: 'route.mjs', mode: '--cheapest-thinking auth', kind: 'cli', args: (ctx) => [...FIX(ctx), '--area', 'auth', '--cheapest-thinking'], ok: [0, 2] }),
  ...both({ bin: 'route.mjs', mode: '--flow (estimate)', kind: 'cli', args: (ctx) => ['--task', 'BUG_FIX', '--flow', '--complexity', 'MODERATE', '--harness', ctx.harness, ...ctx.inv], bridged: true, ok: [0, 2] }),
  ...both({ bin: 'route.mjs', mode: '--flow FEATURE COMPLEX payments', kind: 'cli', args: (ctx) => ['--task', 'FEATURE', '--flow', '--complexity', 'COMPLEX', '--area', 'payments', '--harness', ctx.harness, ...ctx.inv], ok: [0, 2] }),
  ...both({ bin: 'route.mjs', mode: '--include-candidates --profile economy', kind: 'cli', args: (ctx) => [...FIX(ctx), '--include-candidates', '--profile', 'economy'], bridged: true, ok: [0, 2] }),
  ...both({ bin: 'route.mjs', mode: '--writer-model', kind: 'cli', args: (ctx) => [...REVIEW(ctx), '--writer-model', ctx.writer, '--writer-effort', 'medium'], bridged: true, ok: [0, 2] }),
  ...both({ bin: 'route.mjs', mode: 'rank (the registry, no harness)', kind: 'cli', args: () => ['--task', 'BUG_FIX', '--phase', 'fix', '--role', 'backend-fixer', '--include-candidates'], ok: [0, 2] }),
  { bin: 'route.mjs', mode: '--list', kind: 'cli', format: 'text', args: () => ['--list'], figures: 'none', why: 'task types, roles, areas and registry keys: no figure' },
  // bin/dispatch.mjs: --dry-run only (a real dispatch writes the ledger).
  ...both({ bin: 'dispatch.mjs', mode: '--dry-run', kind: 'cli', args: (ctx) => [...DISPATCH_FIX(ctx), '--dry-run'], bridged: true }),
  ...both({ bin: 'dispatch.mjs', mode: '--dry-run review --writer-model', kind: 'cli', args: (ctx) => ['--task-type', 'BUG_FIX', '--phase', 'review', '--role', 'code-reviewer', ...ctx.fixArea, '--complexity', 'MODERATE', '--harness', ctx.harness, ...ctx.inv, '--writer-model', ctx.writer, '--writer-effort', 'medium', '--dry-run'], bridged: true }),
  // bin/budget.mjs status, after a real dispatch IN a scratch project (its ledger is the scratch project's).
  ...both({ bin: 'budget.mjs', mode: 'status', kind: 'project', args: () => ['status'], setup: (run, project, env) => runIn(run, project, 'dispatch.mjs', DISPATCH_SWAP(run.ctx), env) }),
  // bin/strategy.mjs
  ...both({ bin: 'strategy.mjs', mode: 'decide', kind: 'project', args: () => ['decide', '--task-type', 'BUG_FIX', '--phase', 'fix', '--area', 'auth', '--tags', 'auth,session'], figures: 'none', why: 'the learning decision: action, card, signature; no price' }),
  { bin: 'strategy.mjs', mode: 'advisor', kind: 'project', format: 'text', args: (ctx) => ['advisor', '--packet', ADVISOR_PACKET, '--harness', ctx.harness], figures: 'none', why: 'the advisor brief and how to consult: no price' },
  { bin: 'strategy.mjs', mode: 'list', kind: 'project', format: 'text', args: () => ['list'], figures: 'none', why: 'no card stored in a scratch project' },
  // bin/model-thinking-report.mjs (`models report`)
  { bin: 'model-thinking-report.mjs', mode: '--available', kind: 'cli', format: 'text', args: () => ['--available', THINKING_INVENTORY] },
  { bin: 'model-thinking-report.mjs', mode: '(writes the matrix)', kind: 'file', format: 'text', args: () => [], file: 'models/model-thinking-matrix.md' },
  { bin: 'model-thinking-report.mjs', mode: '--check', kind: 'cli', format: 'text', args: () => ['--check'], ok: [0, 1], figures: 'none', why: 'compares the matrix file; prints at most a stale notice on stderr' },
  // bin/llm-orchestrator.mjs: the front door forwards (one row per forwarded cost bin is enough to prove the path).
  ...both({ bin: 'llm-orchestrator.mjs', mode: 'route seat', kind: 'cli', args: (ctx) => ['route', ...FIX(ctx)], bridged: true, ok: [0, 2] }),
  { bin: 'llm-orchestrator.mjs', mode: 'models report --available', kind: 'cli', format: 'text', args: () => ['models', 'report', '--available', THINKING_INVENTORY] },
  // bin/discover-models.mjs: with no source it writes an explicit "unknown" inventory.
  { bin: 'discover-models.mjs', mode: '--harness (unknown inventory)', kind: 'cli', format: 'json', args: (ctx) => ['--harness', ctx.harness], figures: 'none', why: 'an availability inventory: ids and efforts, no price' },
  // bin/model-map.mjs: --refresh reads the harness CLIs and the network and rewrites models/harness-models.json, so it
  // cannot run side-effect free; its usage mode is the side-effect-free entry.
  { bin: 'model-map.mjs', mode: '(usage)', kind: 'cli', format: 'text', args: () => [], ok: [1], figures: 'none', why: 'usage only; --refresh is not side-effect free (network, harness CLIs)' },
  // bin/doctor.mjs
  { bin: 'doctor.mjs', mode: 'report', kind: 'project', format: 'json', args: (ctx) => ['--harness', ctx.harness, '--task', 'BUG_FIX', '--phase', 'build'], figures: 'none', why: 'capability plan and bindings: no price' },
  // plan: lib/dispatch-contract.mjs buildShardContracts, the plan every shard of a run is routed by.
  { bin: '(api) plan', mode: 'buildShardContracts', kind: 'api', format: 'json', args: () => [] },
];

/** Bins that print no cost figure, each with why; with CLI_MODES they must name every bin/*.mjs file. */
export const NO_COST = {
  'attribution-check.mjs': 'no-cost: checks the attribution marker of package files',
  'cli-options.mjs': 'no-cost: a module of option parsers, not an entry point',
  'e2e.mjs': 'no-cost: records the end-to-end answer of a money run',
  'gate.mjs': 'no-cost: the flow-adherence hook handler',
  'impact.mjs': 'no-cost: the impact map verdicts',
  'install.mjs': 'no-cost: installs package files',
  'profile.mjs': 'no-cost: sets or shows the cost profile name',
  'render.mjs': 'no-cost: renders an adapter file list',
  'report.mjs': 'no-cost: rounds, complaints and token counts, no price',
  'review.mjs': 'no-cost: records a review verdict',
  'run.mjs': 'no-cost: opens or closes a run',
  'signal.mjs': 'no-cost: classifies the latest prompt',
  'todo.mjs': 'no-cost: work items',
  'tools.mjs': 'no-cost: tool-use reminders',
  'uninstall.mjs': 'no-cost: removes installed files',
};

/** The bin files neither table names (a new bin must be added to one of them). */
export function uncoveredBins(files, modes = CLI_MODES, noCost = NO_COST) {
  const covered = new Set([...modes.map((row) => row.bin), ...Object.keys(noCost)]);
  return files.filter((file) => file.endsWith('.mjs') && !covered.has(file));
}

// ---------------------------------------------------------------------------
// Running one row
// ---------------------------------------------------------------------------

function runIn(run, project, bin, args, env = {}) {
  return runCli(variantPackage(run.spec), `bin/${bin}`, [...args, '--project', project], { cwd: project, env: { XDG_STATE_HOME: scratchDir('state'), LLM_ORCHESTRATOR_STATE: '', ...env } });
}

/** The output of a row on a run: { status, stdout, stderr, text } (text is what the oracle reads). */
function execute(run, row, env = {}) {
  if (row.kind === 'cli') {
    const result = runCli(variantPackage(run.spec), `bin/${row.bin}`, row.args(run.ctx), { cwd: scratchDir('cwd'), env });
    return { ...result, text: result.stdout };
  }
  if (row.kind === 'project') {
    const project = scratchProject();
    if (row.setup) {
      const prepared = row.setup(run, project, env);
      if (prepared.status !== 0) return { ...prepared, text: '', setupFailed: true };
    }
    const result = runIn(run, project, row.bin, row.args(run.ctx), env);
    return { ...result, text: result.stdout };
  }
  if (row.kind === 'file') {
    const pkg = packageCopy(run.spec);
    rmSync(join(pkg, row.file), { force: true });
    const result = runCli(pkg, `bin/${row.bin}`, row.args(run.ctx), { cwd: scratchDir('cwd'), env });
    let text = '';
    try { text = readFileSync(join(pkg, row.file), 'utf8'); } catch { /* not written: the status says why */ }
    return { ...result, text };
  }
  if (row.kind === 'api') {
    const pkg = variantPackage(run.spec);
    const code = `import { buildShardContracts } from ${JSON.stringify(`${pkg}lib/dispatch-contract.mjs`)};
process.stdout.write(JSON.stringify(buildShardContracts(${JSON.stringify(PLAN_FLOW)}, { harness: 'claude' })));`;
    const result = spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8', cwd: scratchDir('cwd'), env: { ...process.env, ...env } });
    return { status: result.status, stdout: result.stdout, stderr: result.stderr, text: result.stdout };
  }
  throw new Error(`unknown kind ${row.kind}`);
}

// ---------------------------------------------------------------------------
// The oracle
// ---------------------------------------------------------------------------

const DOLLAR = /(~?)([-<]?)(~?)\$(\d[\d,]*(?:\.\d+)?)/g;
const UNIT = /^(?:\/(?:task|flow|phase)| per (?:task|flow|phase))?/;
const WORD = /^[ ,]*\(?estimated\b/;
const LABELLED_INDEX = /cost index:? (~?)(\d[\d.]*)/gi;
const RATIO = /(~?)(\d+(?:\.\d+)?)×/g;
const INDEX_HEADER = /cost index|ratio|multiplier/i;
const PRICE_HEADER = /MTok/;
const JSON_KEY = /usd|cost|saving|total|mean|index|multiplier/i;
/** A key (and its subtree) holding list prices per MTok, not a cost: the JSON side of the `per MTok` grammar. */
const LIST_PRICE_KEY = /mtok|price|surcharge/i;

const clip = (line) => line.trim().slice(0, 170);

/** The `$` figures of a piece of text: [{ figure, tilde, word }]. */
function dollars(text) {
  const found = [];
  for (const match of text.matchAll(DOLLAR)) {
    let tail = text.slice(match.index + match[0].length);
    tail = tail.slice(UNIT.exec(tail)[0].length);
    // A flow total (`projected total ~$X estimated`) rests on an assumed fan-out: it is marked on a measured run too.
    found.push({ figure: match[0], tilde: Boolean(match[1] || match[3]), word: WORD.test(tail), flowTotal: /projected total\s*$/.test(text.slice(0, match.index)) });
  }
  return found;
}

/** Labelled indices and ratios of a piece of text: [{ figure, tilde, word }]. */
function dimensionless(text) {
  const found = [];
  for (const regex of [LABELLED_INDEX, RATIO]) {
    for (const match of text.matchAll(regex)) {
      const tail = text.slice(match.index + match[0].length);
      found.push({ figure: match[0], tilde: match[1] === '~', word: WORD.test(tail) });
    }
  }
  return found;
}

const cellsOf = (line) => line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|');

/** The text oracle: { violations, figures }. */
export function textOracle(text, { twin }) {
  const violations = [];
  let figures = 0;
  const styles = new Map();
  const lines = text.split('\n');
  let header = null;
  const checkDollar = (entry, line) => {
    figures += 1;
    if (twin && entry.flowTotal) {
      // The one figure of a measured run that must be marked: a flow total always rests on an assumed fan-out.
      if (!entry.tilde || !entry.word) violations.push(`a flow total of a measured run is not marked estimated: ${entry.figure} in: ${clip(line)}`);
      return;
    }
    if (twin) {
      if (entry.tilde || entry.word) violations.push(`a measured figure is marked: ${entry.figure} in: ${clip(line)}`);
      return;
    }
    if (!entry.tilde && !entry.word) violations.push(`unmarked $ figure ${entry.figure} in: ${clip(line)}`);
    else if (!styles.has(entry.tilde)) styles.set(entry.tilde, `${entry.figure} in: ${clip(line)}`);
  };
  const checkIndex = (entry, line) => {
    figures += 1;
    if (twin) {
      if (entry.tilde || entry.word) violations.push(`a measured index or ratio is marked: ${entry.figure} in: ${clip(line)}`);
      return;
    }
    if (!entry.tilde) violations.push(`an index or ratio derived from an estimated cost has no leading ~: ${entry.figure} in: ${clip(line)}`);
    if (entry.word) violations.push(`an index or ratio carries the word estimated (a ~ only): ${entry.figure} in: ${clip(line)}`);
  };
  lines.forEach((line, number) => {
    if (/^\s*\|/.test(line)) {
      if (/^\s*\|[\s:|-]+\|\s*$/.test(line)) return;
      if (/^\s*\|[\s:|-]+\|\s*$/.test(lines[number + 1] ?? '')) { header = cellsOf(line); return; }
      cellsOf(line).forEach((cell, column) => {
        const name = header?.[column] ?? '';
        if (PRICE_HEADER.test(name)) return;
        const stripped = withoutNonCostFigures(cell);
        for (const entry of dollars(stripped)) checkDollar(entry, line);
        for (const entry of dimensionless(stripped)) checkIndex(entry, line);
        if (INDEX_HEADER.test(name) && !/\$/.test(cell)) {
          const value = /^\s*(~?)(\d[\d.]*)\s*$/.exec(cell);
          if (value) checkIndex({ figure: `${name.trim()} ${value[1]}${value[2]}`, tilde: value[1] === '~', word: false }, line);
        }
      });
      return;
    }
    header = null;
    const stripped = withoutNonCostFigures(line);
    for (const entry of dollars(stripped)) checkDollar(entry, line);
    for (const entry of dimensionless(stripped)) checkIndex(entry, line);
  });
  if (styles.size > 1) violations.push(`two marker styles in one output: ${styles.get(true)}  VERSUS  ${styles.get(false)}`);
  return { violations, figures };
}

/** The JSON oracle: { violations, figures }. */
export function jsonOracle(value, { twin }) {
  const violations = [];
  let figures = 0;
  const walk = (node, path) => {
    if (Array.isArray(node)) { node.forEach((entry, index) => walk(entry, `${path}[${index}]`)); return; }
    if (!node || typeof node !== 'object') return;
    for (const [key, child] of Object.entries(node)) {
      if (LIST_PRICE_KEY.test(key)) continue;
      // A flow or plan total is always flagged, a measured run included (it rests on an assumed fan-out).
      const flowTotalFlag = ['est_total_usd_estimated', 'total_estimated'].includes(key) && typeof node.est_total_usd === 'number';
      if (flowTotalFlag && child !== true) violations.push(`${path}.${key} must be true beside a flow total`);
      if (twin && !flowTotalFlag && /(^|_)usd_estimated$|_estimated$/.test(key)) violations.push(`${path}.${key} is present on a measured run (absent, never false)`);
      if (twin && key === 'est_total_usd' && typeof child === 'number' && node.est_total_usd_estimated !== true) violations.push(`${path}.${key} = ${child} is a flow total of a measured run without est_total_usd_estimated: true`);
      if (typeof child === 'number' && JSON_KEY.test(key) && !key.endsWith('_estimated')) {
        figures += 1;
        if (!twin && node.usd_estimated !== true && node[`${key}_estimated`] !== true) violations.push(`${path}.${key} = ${child} has no usd_estimated: true or ${key}_estimated: true beside it`);
      }
      walk(child, `${path}.${key}`);
    }
  };
  walk(value, '$');
  return { violations, figures };
}

/** The oracle of a row's output on a run: { violations, figures }. */
export function oracle(row, output, { twin }) {
  if (row.format === 'json') {
    let parsed;
    try { parsed = JSON.parse(output.text); } catch (error) { return { violations: [`the output is not JSON (${error.message}): ${output.text.slice(0, 200)} ${output.stderr?.slice(0, 200) ?? ''}`], figures: 0 }; }
    return jsonOracle(parsed, { twin });
  }
  return textOracle(output.text, { twin });
}

/** Everything wrong with one row on one run: the exit status, the figure count, the oracle. */
function judge(run, row, output) {
  const found = [];
  if (output.setupFailed) return [`setup failed (${output.status}): ${output.stderr?.slice(0, 300)}`];
  const ok = row.ok ?? [0];
  if (!ok.includes(output.status)) found.push(`exited ${output.status} (expected ${ok.join('|')}): ${output.stderr?.slice(0, 300)}`);
  const { violations, figures } = oracle(row, output, { twin: run.twin });
  if (row.figures === 'none' && figures > 0) found.push(`declared to print no figure, printed ${figures}`);
  if (row.figures !== 'none' && figures === 0) found.push('printed no figure: a mode that prints none must say so (figures: \'none\')');
  return [...found, ...violations];
}

const cache = new Map();
function outputOf(run, row, env = {}) {
  const key = JSON.stringify([run.name, row.bin, row.mode, env]);
  if (!cache.has(key)) cache.set(key, execute(run, row, env));
  return cache.get(key);
}

// ---------------------------------------------------------------------------
// The sweep
// ---------------------------------------------------------------------------

for (const run of RUNS) {
  for (const row of CLI_MODES.filter((entry) => !run.bridged || entry.bridged)) {
    test(`sweep [${run.name}] ${row.bin} ${row.mode}: ${run.twin ? 'no figure is marked' : 'every figure is marked'}`, () => {
      const found = judge(run, row, outputOf(run, row));
      assert.ok(found.length === 0, `${found.length} finding(s):\n${found.slice(0, 15).join('\n')}${found.length > 15 ? `\n... and ${found.length - 15} more` : ''}`);
    });
  }
}

// ---------------------------------------------------------------------------
// The tables cover every bin
// ---------------------------------------------------------------------------

test('meta: every bin/*.mjs file is in CLI_MODES or in NO_COST (with why)', () => {
  const files = readdirSync(join(root, 'bin')).filter((name) => name.endsWith('.mjs'));
  assert.deepEqual(uncoveredBins(files), [], 'a bin is in neither table: add its modes to CLI_MODES, or to NO_COST with why');
  for (const [bin, why] of Object.entries(NO_COST)) {
    assert.ok(files.includes(bin), `NO_COST names ${bin}, which is not in bin/ (prune it)`);
    assert.match(why, /^no-cost: .{10,}/, `${bin}: a no-cost entry needs a why`);
    assert.ok(!CLI_MODES.some((row) => row.bin === bin), `${bin} is in both tables`);
  }
  for (const row of CLI_MODES) {
    if (row.kind !== 'api') assert.ok(files.includes(row.bin), `CLI_MODES names ${row.bin}, which is not in bin/`);
    if (row.figures === 'none') assert.ok(typeof row.why === 'string' && row.why.length > 10, `${row.bin} ${row.mode}: figures 'none' needs a why`);
  }
});

test('meta canary: a dummy bin added to bin/ fails the coverage check', () => {
  const files = [...readdirSync(join(root, 'bin')).filter((name) => name.endsWith('.mjs')), 'dummy-cost-printer.mjs'];
  assert.deepEqual(uncoveredBins(files), ['dummy-cost-printer.mjs']);
});

test('oracle canary: the text oracle reads each marker form, and fails the unmarked ones', () => {
  const carried = (text) => textOracle(text, { twin: false }).violations;
  const twin = (text) => textOracle(text, { twin: true }).violations;
  assert.deepEqual(carried('cost ~$0.95/task estimated'), []);
  assert.deepEqual(carried('cost $0.95/task estimated'), []);
  assert.deepEqual(carried('about ~$0.88 per task (estimated, not measured)'), []);
  assert.deepEqual(carried('~<$0.0001/task estimated'), []);
  assert.equal(carried('saves $0.4104/task').length, 1, 'an unmarked figure');
  assert.equal(carried('thinking-cost index 190.88').length, 1, 'an index with no ~');
  assert.equal(carried('thinking-cost index ~190.88 estimated').length, 1, 'an index with the word');
  assert.deepEqual(carried('thinking-cost index ~190.88'), []);
  assert.equal(carried('-$0.12 (2.10×)').length, 2, 'a figure and a ratio, both unmarked');
  assert.equal(carried('a ~$0.95/task estimated\nb $0.88/task estimated').length, 1, 'two marker styles in one output');
  assert.deepEqual(carried('  $4.00/$20.00 per MTok'), [], 'list prices are not costs');
  assert.deepEqual(carried('| Model | Input USD/MTok |\n| --- | ---: |\n| X | $5.000 |'), [], 'a MTok column is a list price');
  assert.equal(carried('| Model | USD/task | Benchmark cost index |\n| --- | ---: | ---: |\n| X | ~$0.12 | 24 |').length, 1, 'a cost index cell with no ~');
  assert.equal(twin('cost ~$0.95/task').length, 1, 'a ~ on the twin');
  assert.equal(twin('cost $0.95/task estimated').length, 1, 'the word on the twin');
  assert.deepEqual(twin('cost $0.95/task, thinking-cost index 190.88'), []);
});

test('oracle canary: the JSON oracle wants the sibling flag on a carried run and its absence on the twin', () => {
  assert.deepEqual(jsonOracle({ a: { est_usd_per_task: 1, usd_estimated: true, thinking_cost_index: 3 } }, { twin: false }).violations, []);
  assert.equal(jsonOracle({ a: { marginal_thinking: { cost_multiplier: 2.1, score_gain: 3 } } }, { twin: false }).violations.length, 1);
  assert.deepEqual(jsonOracle({ m: { cost_multiplier: 2.1, cost_multiplier_estimated: true } }, { twin: false }).violations, []);
  assert.equal(jsonOracle({ a: { est_usd_per_task: 1, usd_estimated: false } }, { twin: true }).violations.length, 1, 'false is not absent');
  assert.deepEqual(jsonOracle({ a: { est_usd_per_task: 1 } }, { twin: true }).violations, []);
});

// ---------------------------------------------------------------------------
// Sabotage canary: costFlag() off under the test-only env var must break the sweep on at least 3 bins.
// ---------------------------------------------------------------------------

test(`canary: ${CANARY_ENV}=1 (costFlag() returns false) breaks the carried sweep on at least 3 bins`, () => {
  const run = RUNS[0];
  const broken = new Map();
  for (const row of CLI_MODES) {
    const before = new Set(judge(run, row, outputOf(run, row)));
    const after = judge(run, row, outputOf(run, row, { [CANARY_ENV]: '1' })).filter((entry) => !before.has(entry));
    if (after.length > 0) broken.set(row.bin, [...(broken.get(row.bin) ?? []), `${row.mode}: ${after[0]}`]);
  }
  assert.ok(broken.size >= 3, `with ${CANARY_ENV}=1 only ${broken.size} bin(s) show a new finding (${[...broken.keys()].join(', ') || 'none'}): lib/cost-figure.mjs must make costFlag() return false under ${CANARY_ENV}=1 (test-only), and the sweep must then fail on at least 3 bins`);
});
