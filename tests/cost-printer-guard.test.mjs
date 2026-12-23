// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// The cost-printer guard. Invariant: every `$`-figure printed or emitted as a cost, including every derived saving, total and
// mean, comes from the registry point(s) it was derived from and carries `estimated` (text) or `usd_estimated: true` (JSON) if
// and only if at least one of those points is `usd_estimated`; no module outside lib/cost-figure.mjs formats a cost or copies
// `est_usd_per_task` by hand. A carried cost stays in totals and means; those carry the flag and print `estimated`.
//
//   Layer 1  a source scan: a printer or a key that bypasses lib/cost-figure.mjs fails the suite (file:line named).
//   Layer 2  a JSON walker over the output of every CLI on a synthetic registry: a carried run flags every cost figure
//            and a measured twin flags none, at any depth.
//   Layer 3  the text lines of each text surface: a carried run marks every figure `estimated`, the measured twin none.
//
// The synthetic registries are scratch copies of the package (tests/cost-registry-fixture.mjs); every dispatch is --dry-run.
import './state-preload.mjs';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

import { buildShardContracts } from '../lib/dispatch-contract.mjs';
import { costFlagViolations, costLines, flowTotalFigures, dispatchDry, inventoryFile, packageCopy, printedFigures, root, routeJson, routeText, runCli, variantRegistry } from './cost-registry-fixture.mjs';

// ---------------------------------------------------------------------------
// Layer 1: source scan
// ---------------------------------------------------------------------------

const SCANNED = ['lib', 'bin', 'adapters', 'hooks'];
/**
 * Whole files allowed to print or key costs: the one helper, and nothing else. (bin/model-thinking-report.mjs was a whole
 * allowed file; its lines are now listed one by one below, each with why, so a new printer there is caught.)
 */
const ALLOWED_FILES = ['lib/cost-figure.mjs'];
/**
 * Exact `file` + trimmed line content of a use that is not a cost: each entry must match a line (a stale entry fails), and
 * a refactor that moves or rewrites one of these lines prunes the entry with it.
 */
const ALLOWED_LINES = [
  { file: 'bin/discover-models.mjs', line: '? { root: override, relative: relative.slice(prefix.length), display: `$${variable}/${relative.slice(prefix.length)}`, label: `$${variable}`, read }', why: 'an environment variable name, not a cost' },
  { file: 'bin/budget.mjs', line: 'const SAME_PRICE_PERCENT = Number((SAME_PRICE_SHARE * 100).toFixed(2));', why: 'a percentage of the same-price rule' },
  { file: 'bin/route.mjs', line: 'runs as seat: {model, api_id, effort, est_usd_per_task, usd_estimated}, null when blocked', why: 'help text naming the seat fields' },
  { file: 'lib/dispatch-contract.mjs', line: "'est_usd_per_task',", why: 'the name in the routing field list, not a copied value' },
  { file: 'lib/dispatch-contract.mjs', line: 'selection_reason: reason, inventory_revision: inventoryRevision, price_source: null, est_usd_per_task: null,', why: 'a blocked routing: the null placeholder has no figure to flag' },
  { file: 'lib/router.mjs', line: 'est_usd_per_task: null,', why: 'a blocked or unpriced row: the null placeholder has no figure to flag' },
  { file: 'lib/router.mjs', line: 'picked_tier_histogram[tier] = { dispatches: pickedHistogram[tier], share_pct: pickedTotal === 0 ? 0 : Number(((100 * pickedHistogram[tier]) / pickedTotal).toFixed(1)) };', why: 'a share of dispatches (pickedTotal counts dispatches), not a cost' },
  { file: "bin/model-thinking-report.mjs", line: "for (const model of data.models) lines.push(`| ${model.display_name} | $${model.input_usd_per_mtok.toFixed(3)} | $${model.output_usd_per_mtok.toFixed(3)} | ${model.price_note ?? 'Not a live account tariff.'} |`);", why: "list prices per MTok in the price table, not a $/task figure" },
  { file: "lib/review-tokens.mjs", line: "export const MAX_HOOK_PAYLOAD_BYTES_TEXT = `${MAX_HOOK_PAYLOAD_BYTES.toLocaleString('en-US')} bytes`;", why: "toLocaleString on a byte count (the hook payload cap), not a cost" },
  { file: "lib/review-tokens.mjs", line: "export const REVIEW_MESSAGE_LIMIT_TEXT = `${REVIEW_MESSAGE_LIMIT.toLocaleString('en-US')} UTF-16 code units`;", why: "toLocaleString on a count of UTF-16 code units (the review message limit), not a cost" },
];
const COST_WORDS = /usd|cost|saved|saves|mean|total|price/i;

const SCANNED_FILES = (() => {
  const found = [];
  const walk = (directory) => {
    for (const name of readdirSync(join(root, directory))) {
      const path = `${directory}/${name}`;
      if (statSync(join(root, path)).isDirectory()) { if (name !== 'node_modules') walk(path); } else if (name.endsWith('.mjs')) found.push(path);
    }
  };
  for (const directory of SCANNED) { try { walk(directory); } catch { /* a directory the package does not have */ } }
  return found;
})();

/** The expression a `.toFixed(` is called on: a balanced parenthesised group with its head, or an identifier chain. */
function receiverOf(line, at) {
  let index = at - 1;
  if (line[index] === ')') {
    let depth = 0;
    for (; index >= 0; index -= 1) {
      if (line[index] === ')') depth += 1;
      else if (line[index] === '(') { depth -= 1; if (depth === 0) break; }
    }
    index -= 1;
  }
  const head = /[\w$.\]\[?]*$/.exec(line.slice(0, index + 1));
  return line.slice(head ? index + 1 - head[0].length : index + 1, at);
}

/** The hand-rolled cost printers and keys a line contains (a comment line has none). */
export function violationsOf(line) {
  const text = line.trim();
  if (text.startsWith('//') || text.startsWith('*') || text.startsWith('/*')) return [];
  const found = [];
  if (/\bformatUsd\(/.test(line)) found.push('formatUsd(');
  if (/(?<!function )\bpoints\(/.test(line)) found.push('points( as a cost formatter');
  if (/\$\$\{/.test(line)) found.push('a `$${...}` dollar interpolation');
  for (const match of line.matchAll(/\.toFixed\(\s*\d/g)) {
    const receiver = receiverOf(line, match.index);
    if (COST_WORDS.test(receiver)) found.push(`.toFixed on a cost identifier (${receiver.trim()})`);
  }
  if (/(^\s*|[{,]\s*)est_usd_per_task\s*(:|,|\})/.test(line) || /['"]est_usd_per_task['"]/.test(line) || /\.est_usd_per_task\s*=[^=]/.test(line)) found.push('est_usd_per_task used as an object key');
  // The forms the first scanner missed (review 20 Dec): a `$` glued by concatenation or by char code, a locale or Intl
  // currency formatter, `.toFixed(<variable>)` on a cost, and a registry `usd_per_task` written by hand.
  if (/['"`]\$['"`]\s*\+|\+\s*['"`]\$['"`]/.test(line)) found.push("a '$' + ... concatenation");
  if (/fromCharCode\(\s*(?:36|0x24)\s*\)|\\u0024|\\x24|\\u\{24\}/.test(line)) found.push('a `$` built from its char code');
  if (/\.toLocaleString\(/.test(line)) found.push('toLocaleString (a locale number formatter)');
  if (/\bIntl\.NumberFormat\b/.test(line)) found.push('Intl.NumberFormat');
  for (const match of line.matchAll(/\.toFixed\(\s*(?!\d)/g)) {
    const receiver = receiverOf(line, match.index);
    if (COST_WORDS.test(receiver)) found.push(`.toFixed(<variable>) on a cost identifier (${receiver.trim()})`);
  }
  if (/(?<![\w$])usd_per_task\s*:(?!:)/.test(line) && !/\?\s*usd_per_task\s*:/.test(line)) found.push('usd_per_task used as an object key');
  if (/\.usd_per_task\s*=(?!=)/.test(line) || /\[\s*['"]usd_per_task['"]\s*\]\s*=(?!=)/.test(line)) found.push('usd_per_task assigned by hand');
  return found;
}

function scan(fileLines = null) {
  const violations = [];
  const matched = new Set();
  for (const file of SCANNED_FILES) {
    if (ALLOWED_FILES.includes(file)) continue;
    const lines = (fileLines?.[file] ?? readFileSync(join(root, file), 'utf8')).split('\n');
    lines.forEach((line, index) => {
      const found = violationsOf(line);
      if (found.length === 0) return;
      const allowed = ALLOWED_LINES.findIndex((entry) => entry.file === file && entry.line === line.trim());
      if (allowed !== -1) { matched.add(allowed); return; }
      violations.push(`${file}:${index + 1}: ${found.join('; ')}`);
    });
  }
  return { violations, matched };
}

test('layer 1: no module outside lib/cost-figure.mjs formats a cost or copies est_usd_per_task by hand', () => {
  assert.ok(SCANNED_FILES.length > 40, 'the scan found too few files');
  const { violations } = scan();
  assert.deepEqual(violations, [], `${violations.length} hand-rolled cost printer(s) or key(s): route each through lib/cost-figure.mjs (pointCost, costFields, derivedCost, renderCost, sumCost):\n${violations.join('\n')}`);
});

test('layer 1: every allow-list entry matches a line (no stale entries)', () => {
  const { matched } = scan();
  const stale = ALLOWED_LINES.filter((_, index) => !matched.has(index)).map((entry) => `${entry.file}: ${entry.line}`);
  assert.deepEqual(stale, [], `stale allow-list entries (prune them):\n${stale.join('\n')}`);
  for (const file of ALLOWED_FILES) assert.ok(SCANNED_FILES.includes(file) || file === 'lib/cost-figure.mjs', `allowed file ${file} does not exist`);
});

test('layer 1 canary: the scanner catches each hand-rolled form', () => {
  for (const line of [
    'const text = formatUsd(row.est_usd_per_task);',
    'const text = `$${points(row.cost)}/task`;',
    'warnings.push(`mean $${mean.toFixed(2)}/task`);',
    'const saved = Number((a.cost - b.cost).toFixed(4));',
    'return { est_usd_per_task: point.usd_per_task };',
    '  est_usd_per_task: point?.usd_per_task ?? null,',
    'const share = Number(((100 * count) / dispatches).toFixed(1));',
  ]) {
    const found = violationsOf(line);
    if (line.includes('dispatches).toFixed')) assert.deepEqual(found, [], `a share is not a cost: ${line}`);
    else assert.ok(found.length > 0, `the scanner missed: ${line}`);
  }
  assert.deepEqual(violationsOf('// formatUsd(x) was removed'), [], 'a comment is not scanned');
});

test('layer 1: the only whole file allowed is lib/cost-figure.mjs; every other allowance is a line with a why', () => {
  assert.deepEqual(ALLOWED_FILES, ['lib/cost-figure.mjs']);
  assert.equal(ALLOWED_FILES.length, 1);
  for (const entry of ALLOWED_LINES) assert.ok(typeof entry.why === 'string' && entry.why.length > 10, `${entry.file}: an allowance needs a why`);
  for (const [file, lineNumber] of [['lib/review-tokens.mjs', 49], ['lib/review-tokens.mjs', 284]]) {
    const line = readFileSync(join(root, file), 'utf8').split('\n')[lineNumber - 1].trim();
    assert.ok(ALLOWED_LINES.some((entry) => entry.file === file && entry.line === line), `${file}:${lineNumber} (toLocaleString on a non-cost) is not allow-listed explicitly: ${line}`);
  }
});

test('layer 1 canary (round 2): the scanner catches the forms the first scanner missed, one line each', () => {
  for (const line of [
    "const text = '$' + cost.toFixed(2);",
    'const text = String.fromCharCode(36) + x;',
    'const text = cost.toLocaleString();',
    "const fmt = new Intl.NumberFormat('en', { style: 'currency' });",
    'const text = total.toFixed(digits);',
    'out.usd_per_task = 1;',
    'const point = { usd_per_task: p.x };',
  ]) assert.ok(violationsOf(line).length > 0, `the scanner missed: ${line}`);
});

test('layer 1 canary (round 2): the false-positive guards stay clean', () => {
  for (const line of [
    'healthy_band_usd_per_task: costBand({ harness }).healthy_band_usd_per_task,',
    '  healthy_band_usd_per_task: [0.5, 1],',
    'const pct = share.toFixed(n);',
    "// '$' + cost.toFixed(2) and out.usd_per_task = 1 were removed",
    " * cost.toLocaleString() is banned; usd_per_task: is a registry key",
    'if (point.usd_per_task === null) continue;',
    'if (point?.usd_per_task === undefined) return null;',
  ]) assert.deepEqual(violationsOf(line), [], `a false positive: ${line}`);
});

test('layer 1: the thinking report keeps its own legend (it is allow-listed, so it must still print one)', () => {
  const text = readFileSync(join(root, 'bin/model-thinking-report.mjs'), 'utf8');
  assert.match(text, /estimated/i, 'bin/model-thinking-report.mjs no longer prints its estimate legend');
  const report = readFileSync(join(root, 'models/model-thinking-matrix.md'), 'utf8');
  assert.match(report, /estimated|~/, 'the published thinking matrix lost its estimate legend');
});

// ---------------------------------------------------------------------------
// Layer 2 and 3: the surfaces on a carried registry and on its measured twin
// ---------------------------------------------------------------------------

const CARRIED = { carried: 'all' };
const MEASURED = { carried: 'none' };

/** The CLI cases both layers run: a route seat, the cheapest-thinking advisory, a review seat, flows, a dispatch brief. */
const ROUTE_CASES = [
  ['seat', ['--task', 'BUG_FIX', '--phase', 'fix', '--role', 'backend-fixer', '--harness', 'claude']],
  ['seat, auth, cheapest thinking', ['--task', 'BUG_FIX', '--phase', 'fix', '--role', 'backend-fixer', '--area', 'auth', '--harness', 'claude', '--cheapest-thinking']],
  ['review seat', ['--task', 'BUG_FIX', '--phase', 'review', '--role', 'code-reviewer', '--area', 'payments', '--harness', 'claude']],
  ['flow BUG_FIX', ['--task', 'BUG_FIX', '--flow', '--complexity', 'MODERATE', '--harness', 'claude']],
  ['flow INCIDENT auth (mixed phase)', ['--task', 'INCIDENT', '--flow', '--complexity', 'MODERATE', '--area', 'auth', '--harness', 'claude']],
  ['flow FEATURE complex payments', ['--task', 'FEATURE', '--flow', '--complexity', 'COMPLEX', '--area', 'payments', '--harness', 'claude']],
];
const DISPATCH_CASES = [
  ['dispatch fix', ['--task-type', 'BUG_FIX', '--phase', 'fix', '--role', 'backend-fixer', '--complexity', 'MODERATE', '--harness', 'claude']],
  ['dispatch fix auth', ['--task-type', 'BUG_FIX', '--phase', 'fix', '--role', 'backend-fixer', '--area', 'auth', '--complexity', 'MODERATE', '--harness', 'claude']],
];

for (const [name, args] of ROUTE_CASES) {
  test(`layer 2 route --json [${name}]: a carried run flags every cost figure, at any depth`, () => {
    const violations = costFlagViolations(routeJson(CARRIED, args), { carried: true });
    assert.ok(violations.length === 0, `${violations.length} unflagged figure(s):\n${violations.slice(0, 12).join('\n')}`);
  });
  test(`layer 2 route --json [${name}]: the measured twin flags none (the key is absent, never false)`, () => {
    const violations = costFlagViolations(routeJson(MEASURED, args), { carried: false });
    assert.ok(violations.length === 0, `${violations.length} flag(s) on a measured figure:\n${violations.slice(0, 12).join('\n')}`);
  });
  test(`layer 3 route text [${name}]: every figure of a carried run is marked estimated, none of the measured twin`, () => {
    const carried = costLines(routeText(CARRIED, args));
    assert.ok(carried.length > 0, 'the carried run prints no cost line');
    const unmarked = carried.flatMap((line) => printedFigures(line).filter((entry) => !entry.marked).map((entry) => `${entry.figure} in: ${line.trim().slice(0, 150)}`));
    assert.ok(unmarked.length === 0, `${unmarked.length} carried figure(s) not followed by estimated:\n${unmarked.slice(0, 10).join('\n')}`);
    // The measured twin marks no figure but a flow total, which is always marked (it rests on an assumed fan-out).
    const measuredLines = costLines(routeText(MEASURED, args));
    const marked = measuredLines.flatMap((line) => printedFigures(line).filter((entry) => entry.marked && !flowTotalFigures(line).includes(entry.figure.replace(/^~/, ''))).map((entry) => `${entry.figure} in: ${line.trim().slice(0, 150)}`));
    assert.deepEqual(marked, [], 'a measured figure is marked estimated');
    for (const line of measuredLines.filter((entry) => /projected total/.test(entry))) {
      const total = printedFigures(line).find((entry) => flowTotalFigures(line).includes(entry.figure.replace(/^~/, '')));
      assert.ok(total?.marked && total.figure.startsWith('~'), `a flow total is always marked ~$X estimated: ${line.trim().slice(0, 150)}`);
    }
  });
}

for (const [name, args] of DISPATCH_CASES) {
  test(`layer 2 dispatch --dry-run --json [${name}]: a carried run flags every cost figure, the measured twin none`, () => {
    const carried = costFlagViolations(dispatchDry(CARRIED, args, { json: true }), { carried: true });
    assert.ok(carried.length === 0, `${carried.length} unflagged figure(s):\n${carried.slice(0, 12).join('\n')}`);
    const measured = costFlagViolations(dispatchDry(MEASURED, args, { json: true }), { carried: false });
    assert.ok(measured.length === 0, `${measured.length} flag(s) on a measured figure:\n${measured.slice(0, 12).join('\n')}`);
  });
  test(`layer 3 dispatch --dry-run text [${name}]: every figure of a carried run is marked estimated, none of the measured twin`, () => {
    const carried = costLines(dispatchDry(CARRIED, args));
    assert.ok(carried.length > 0, 'the carried dispatch prints no cost line');
    const unmarked = carried.flatMap((line) => printedFigures(line).filter((entry) => !entry.marked).map((entry) => `${entry.figure} in: ${line.trim().slice(0, 150)}`));
    assert.ok(unmarked.length === 0, `${unmarked.length} carried figure(s) not followed by estimated:\n${unmarked.slice(0, 10).join('\n')}`);
    const marked = costLines(dispatchDry(MEASURED, args)).flatMap((line) => printedFigures(line).filter((entry) => entry.marked).map((entry) => `${entry.figure} in: ${line.trim().slice(0, 150)}`));
    assert.deepEqual(marked, [], 'a measured figure is marked estimated');
  });
}

test('layer 2 plan (buildShardContracts): every shard routing and the ledger totals carry the flag of a carried run, and none on the measured twin', () => {
  const flow = { task_type: 'BUG_FIX', complexity: 'MODERATE', harness: 'claude', shards: [
    { id: 'fix', task_type: 'BUG_FIX', phase: 'fix', role: 'backend-fixer', area: 'auth' },
    { id: 'review', task_type: 'BUG_FIX', phase: 'review', role: 'code-reviewer', area: 'auth', depends_on: ['fix'] },
  ] };
  const plan = (spec) => JSON.parse(JSON.stringify(buildShardContracts(flow, { harness: 'claude', topModels: variantRegistry(spec) })));
  const carried = costFlagViolations(plan(CARRIED), { carried: true });
  assert.ok(carried.length === 0, `${carried.length} unflagged figure(s) (lib/dispatch-contract.mjs:391 routing, :482 ledger total, flow_estimate):\n${carried.slice(0, 12).join('\n')}`);
  const measured = costFlagViolations(plan(MEASURED), { carried: false });
  assert.ok(measured.length === 0, `${measured.length} flag(s) on a measured figure:\n${measured.slice(0, 12).join('\n')}`);
});

// ---------------------------------------------------------------------------
// Layer 2, bridged mode: a bridged point's cost counts as estimated everywhere (owner decision 20 Dec). GPT-5.6 Terra and
// Luna bridged at low..xhigh, on codex with an inventory exposing only those two: the seat and its ranking sit on bridges.
// The mutation proves the case reads the bridge: router.mjs pointOf dropping `estimated: true` from the bridge point
// (so costFlag no longer sees it) must fail this guard.
// ---------------------------------------------------------------------------

const BRIDGE_EFFORTS = ['low', 'medium', 'high', 'xhigh'];
const BRIDGED = { carried: 'none', bridged: [...BRIDGE_EFFORTS.map((effort) => `gpt-5-6-terra:${effort}`), ...BRIDGE_EFFORTS.map((effort) => `gpt-5-6-luna:${effort}`)] };
const BRIDGED_INVENTORY = inventoryFile('codex', ['gpt-5.6-terra', 'gpt-5.6-luna']);
const BRIDGED_ROUTE = ['--task', 'BUG_FIX', '--phase', 'fix', '--role', 'backend-fixer', '--complexity', 'MODERATE', '--harness', 'codex', '--inventory', BRIDGED_INVENTORY, '--json'];
const BRIDGED_DISPATCH = ['--task-type', 'BUG_FIX', '--phase', 'fix', '--role', 'backend-fixer', '--area', 'none', '--complexity', 'MODERATE', '--harness', 'codex', '--inventory', BRIDGED_INVENTORY, '--dry-run', '--json'];

/** The bridged-mode layer-2 violations of route --json and dispatch --dry-run --json run from a package directory. */
function bridgedViolations(packageDir) {
  const found = [];
  for (const [name, script, args] of [['route', 'bin/route.mjs', BRIDGED_ROUTE], ['dispatch', 'bin/dispatch.mjs', BRIDGED_DISPATCH]]) {
    const result = runCli(packageDir, script, args);
    assert.ok([0, 2].includes(result.status), `${name} exited ${result.status}: ${result.stderr}`);
    const json = JSON.parse(result.stdout);
    found.push(...costFlagViolations(json, { bridged: BRIDGED.bridged }).map((entry) => `${name}: ${entry}`));
  }
  return found;
}

const POINT_OF_BRIDGE = '{ point: { ...estimate, estimated: true }, estimated: true }';

test('layer 2 bridged mode: route --json and dispatch --dry-run --json flag every bridged figure, and only those', () => {
  const pkg = packageCopy(BRIDGED);
  const seat = JSON.parse(runCli(pkg, 'bin/route.mjs', BRIDGED_ROUTE).stdout).seat;
  assert.ok(seat && BRIDGED.bridged.includes(`${seat.model}:${seat.effort}`), `GUARD: the seat is not a bridged point: ${JSON.stringify(seat)}`);
  const violations = bridgedViolations(pkg);
  assert.deepEqual(violations, [], `${violations.length} figure(s) off the bridged rule:\n${violations.slice(0, 12).join('\n')}`);
});

test('layer 2 bridged mode canary: pointOf dropping `estimated: true` from the bridge point fails the guard', () => {
  const source = readFileSync(join(root, 'lib/router.mjs'), 'utf8');
  assert.ok(source.includes(POINT_OF_BRIDGE), `GUARD: router.mjs pointOf no longer builds the bridge point as ${POINT_OF_BRIDGE}; update the mutation`);
  const mutant = packageCopy(BRIDGED, { 'lib/router.mjs': (text) => text.replace(POINT_OF_BRIDGE, '{ point: { ...estimate }, estimated: true }') });
  const violations = bridgedViolations(mutant);
  assert.ok(violations.length > 0, 'the bridged-mode guard passes with the bridge flag dropped from pointOf: it does not read the bridge');
  assert.ok(violations.some((entry) => /bridged seat .* has no usd_estimated: true/.test(entry)), `the mutation fails for another reason:\n${violations.slice(0, 6).join('\n')}`);
});

// ---------------------------------------------------------------------------
// The walker itself
// ---------------------------------------------------------------------------

test('canary: the walker fails an object with est_usd_per_task and no flag, at any depth, and passes a flagged one', () => {
  const bare = { outer: [{ inner: { est_usd_per_task: 0.78, model: 'x' } }] };
  const found = costFlagViolations(bare, { carried: true });
  assert.equal(found.length, 1);
  assert.match(found[0], /\$\.outer\[0\]\.inner\.est_usd_per_task/);
  assert.deepEqual(costFlagViolations({ outer: [{ inner: { est_usd_per_task: 0.78, usd_estimated: true } }] }, { carried: true }), []);
  assert.equal(costFlagViolations({ est_usd_per_task: 0.78, usd_estimated: true }, { carried: false }).length, 1, 'a flag on a measured figure is a violation');
  assert.equal(costFlagViolations({ est_usd_per_task: 0.78, usd_estimated: false }, { carried: false }).length, 1, 'usd_estimated: false is not the absent key');
  assert.equal(costFlagViolations({ saved_usd: 0.41 }, { carried: true }).length, 1, 'a derived saving needs its own flag');
  assert.deepEqual(costFlagViolations({ saved_usd: 0.41, saved_usd_estimated: true }, { carried: true }), []);
});

test('canary: the walker in bridged mode wants usd_estimated on the bridged seat only, and its derived figures flagged', () => {
  const bridged = ['gpt-5-6-terra:medium'];
  const row = (model, effort, extra = {}) => ({ model, effort, est_usd_per_task: 0.35, ...extra });
  assert.equal(costFlagViolations({ rows: [row('gpt-5-6-terra', 'medium')] }, { bridged }).length, 1, 'an unflagged bridged row');
  assert.deepEqual(costFlagViolations({ rows: [row('gpt-5-6-terra', 'medium', { usd_estimated: true })] }, { bridged }), []);
  assert.equal(costFlagViolations({ rows: [row('gpt-6-luna', 'max', { usd_estimated: true })] }, { bridged }).length, 1, 'a flag on a seat that is not bridged');
  assert.deepEqual(costFlagViolations({ rows: [row('gpt-6-luna', 'max')] }, { bridged }), []);
  assert.equal(costFlagViolations(row('gpt-5-6-terra', 'medium', { usd_estimated: true, est_usd_phase: 0.35 }), { bridged }).length, 0, 'usd_estimated on the object covers its derived figure');
  assert.equal(costFlagViolations({ model: 'gpt-5-6-terra', effort: 'medium', est_usd_phase: 0.35 }, { bridged }).length, 1, 'a derived figure of a bridged seat needs its flag');
});

test('canary: the text reader marks a figure only when estimated follows it', () => {
  assert.deepEqual(printedFigures('  X high — $4.22/task estimated, score 48').map((entry) => entry.marked), [true]);
  assert.deepEqual(printedFigures('about ~$0.88 per task (estimated, not measured)').map((entry) => entry.marked), [true]);
  assert.deepEqual(printedFigures('estimated total $3.44; mean $0.86/task (healthy band $0.50–$1.00)').map((entry) => entry.marked), [false, false], 'a label before the figure does not mark it');
  assert.deepEqual(printedFigures('  $4.00/$20.00 per MTok'), [], 'list prices are not $/task figures');
});
