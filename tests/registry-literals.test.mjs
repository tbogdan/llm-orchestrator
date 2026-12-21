// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
import './state-preload.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { packageCopy, root, runCli } from './cost-registry-fixture.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

/**
 * Themes C, E and F of the hard-coded-value audit (t468, t470, t471). Each value below was a literal in a module; it is
 * now read from the registry or table that owns the concept. A pattern that matches a line of lib/ or bin/ is a copy of
 * a value that has a home, unless its file is SKIPPED with the reason it holds the value.
 */
const FORBIDDEN = [
  { id: 'task-type list', pattern: /\[\s*'INCIDENT'\s*,\s*'FEATURE'/ },
  { id: 'complexity list', pattern: /\[\s*'SIMPLE'\s*,\s*'MODERATE'/ },
  { id: 'tier, level or effort order', pattern: /(TIER|LEVEL|EFFORT)_ORDER\s*=\s*\[/ },
  { id: 'price basket blend', pattern: /0\.25\s*\*|\*\s*0\.25\b/ },
  { id: 'price basket baseline', pattern: /\(100 \* [^)]*\)\)?\s*\/\s*9\b/ },
  { id: 'money area list', pattern: /MONEY_AREAS\s*=\s*\[/ },
  { id: 'provider alias map', pattern: /PROVIDER_ALIASES\s*=|'x\.ai'|'z-ai'/ },
  { id: 'provider to ladder', pattern: /(wanted|provider)\s*===\s*'(anthropic|openai)'/ },
  { id: 'Claude model variables', pattern: /ANTHROPIC_SMALL_FAST_MODEL|CLAUDE_CODE_SUBAGENT_MODEL/ },
  { id: 'vendor catalogue URL', pattern: /https:\/\/(platform\.claude\.com|models\.dev|api\.kilo\.ai)/ },
  { id: 'Codex id grammar', pattern: /\(gpt-\|codex-\|o\\d\)/ },
  { id: 'doctor task set', pattern: /new Set\(\['diagnostic', 'feature'/ },
  { id: 'vendor family set', pattern: /(openai|anthropic|xai|xiaomi): new Set\(\['/ },
  { id: 'MODERATE default', pattern: /\?\?\s*'MODERATE'|complexity\s*=\s*'MODERATE'|complexity:\s*'MODERATE'|asked = [^;]*'MODERATE'/ },
  { id: 'review seat constant', pattern: /(REVIEW_INDEPENDENCE_COST_FACTOR|REVIEW_OVER_WRITER_POINTS|SAME_PRICE_SHARE)\s*=\s*[0-9.]+;/ },
  { id: 'gate threshold', pattern: /(SHORT_FILE_LIMIT|TRIVIAL_WORK_LIMIT|TRIVIAL_LIVE_LIMIT|LIGHT_FILE_LIMIT|LIGHT_WORK_LIMIT|MAX_STOP_CONTINUES|DISPATCH_CALLS_PER_SHARD|EVIDENCE_CALLS_PER_SHARD|MAX_DISPATCH_NUDGES|UNDISPATCHED_GRACE|RUNNING_AGENT_MS|RUNNING_AGENT_UNSEEN_MS|GATE_WINDOW_MS|CURRENT_MS)\s*=\s*[0-9]/ },
];

/**
 * The files the scan skips, each with its reason: they are the readers of the registries and the table, so they hold the
 * literals on purpose. No other line is exempt; a line that must stay gets a reason here, not a silent pass.
 */
const SKIPPED = [
  { file: 'lib/vocabulary.mjs', reason: 'reads routing-matrix.json and task-mappings.json into the one vocabulary' },
  { file: 'lib/harness.mjs', reason: 'the frozen harness table (vendor, ladder, model variables, listing URLs, id grammar)' },
];

function walk(dir) {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return walk(path);
    return path.endsWith('.mjs') ? [path] : [];
  });
}

function violations() {
  const found = [];
  for (const file of [...walk(join(ROOT, 'lib')), ...walk(join(ROOT, 'bin'))]) {
    const rel = relative(ROOT, file);
    if (SKIPPED.some((entry) => entry.file === rel)) continue;
    readFileSync(file, 'utf8').split('\n').forEach((line, index) => {
      if (/^\s*(\/\/|\/\*|\*)/.test(line)) return;
      for (const rule of FORBIDDEN) {
        if (!rule.pattern.test(line)) continue;
        found.push(`${rel}:${index + 1} [${rule.id}] ${line.trim().slice(0, 140)}`);
      }
    });
  }
  return found;
}

/** Runs `body` (which sets `value`) in a fresh process with the package copy as its directory; returns the process result. */
function readFromCopy(dir, body) {
  const script = `${body}\nconsole.log(JSON.stringify(value ?? null));`;
  return spawnSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8', cwd: dir });
}

test('no module outside the registry readers keeps a copy of a value that has a home', () => {
  assert.deepEqual(violations(), []);
});

test('the registry readers exist and hold the values the audit moved (the same answers as before)', async () => {
  const vocabulary = await import('../lib/vocabulary.mjs');
  assert.deepEqual(vocabulary.COMPLEXITIES, ['SIMPLE', 'MODERATE', 'COMPLEX', 'CRITICAL']);
  assert.equal(vocabulary.DEFAULT_COMPLEXITY, 'MODERATE');
  assert.deepEqual(vocabulary.BOUNDED_COMPLEXITIES, ['SIMPLE', 'MODERATE']);
  assert.deepEqual(vocabulary.TIER_ORDER, ['W', 'S', 'X', 'F']);
  assert.deepEqual((await import('../lib/router.mjs')).EFFORT_ORDER, ['none', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra']);
  assert.deepEqual(vocabulary.THINKING_LEVEL_ORDER, ['T0', 'T1', 'T2', 'T3', 'T4', 'T5']);
  assert.deepEqual(vocabulary.MONEY_AREAS, ['payments', 'in-app-purchase', 'store-billing', 'refund', 'entitlement']);
  assert.deepEqual(vocabulary.TASK_TYPES, ['INCIDENT', 'FEATURE', 'BUG_FIX', 'REFACTOR', 'INVESTIGATION', 'DEPLOY', 'CONFIG', 'REVIEW', 'RESEARCH', 'OPS']);
  const router = await import('../lib/router.mjs');
  assert.equal(router.REVIEW_INDEPENDENCE_COST_FACTOR, 2);
  assert.equal(router.REVIEW_OVER_WRITER_POINTS, 3);
  assert.equal(router.SAME_PRICE_SHARE, 0.01);
  assert.equal(router.canonicalProvider('x.ai'), 'xai');
  assert.equal(router.canonicalProvider('zai'), 'z.ai');
  assert.equal(router.canonicalProvider('constructor'), 'constructor');
  assert.equal(router.ladderFor({ harness: 'claude' }), 'claude');
  assert.equal(router.ladderFor({ provider: 'openai' }), 'codex');
  assert.equal(router.ladderFor({ harness: 'opencode' }), null);
  const { TASK_TYPES: flowTypes } = await import('../lib/flow-gate.mjs');
  assert.deepEqual(flowTypes, vocabulary.TASK_TYPES);
});

test('the regression: a changed registry value in a package copy is the value the code reads (themes C, E, F)', () => {
  // C: the default complexity is the routing matrix's.
  const matrixEdit = (edit) => packageCopy({}, { 'registries/routing-matrix.json': (text) => edit(text) });
  const defaultCopy = matrixEdit((text) => text.replace('"complexity_default": "MODERATE"', '"complexity_default": "SIMPLE"'));
  assert.equal(readFromCopy(defaultCopy, `const v = await import(${JSON.stringify(join(defaultCopy, 'lib/vocabulary.mjs'))}); var value = v.DEFAULT_COMPLEXITY;`).stdout.trim(), '"SIMPLE"');

  // E: the money areas are the routing matrix's (done-definition's isMoneyArea reads them).
  const moneyCopy = matrixEdit((text) => text.replace('"money_areas": ["payments",', '"money_areas": ["loyalty", "payments",'));
  assert.equal(readFromCopy(moneyCopy, `const d = await import(${JSON.stringify(join(moneyCopy, 'lib/done-definition.mjs'))}); var value = d.isMoneyArea('loyalty');`).stdout.trim(), 'true');

  // E: the gate's thresholds are the signals registry's (lib/flow-gate.mjs reads them through GATE_LIMITS).
  const gateCopy = packageCopy({}, { 'registries/signals.json': (text) => text.replace('"trivial_work_calls": 8', '"trivial_work_calls": 99') });
  assert.equal(readFromCopy(gateCopy, `const f = await import(${JSON.stringify(join(gateCopy, 'lib/flow-gate.mjs'))}); var value = f.TRIVIAL_WORK_LIMIT;`).stdout.trim(), '99');

  // F: the provider aliases are the routing matrix's.
  const aliasCopy = matrixEdit((text) => text.replace('"zai": "z.ai"}', '"zai": "z.ai", "acme.ai": "acme"}'));
  assert.equal(readFromCopy(aliasCopy, `const r = await import(${JSON.stringify(join(aliasCopy, 'lib/router.mjs'))}); var value = r.canonicalProvider('acme.ai');`).stdout.trim(), '"acme"');

  // F: the ladder a harness is seated on is the harness table's (ladderFor and providerFilter read the same record).
  const ladderCopy = packageCopy({}, { 'lib/harness.mjs': (text) => text.replace("provider: 'anthropic', ladder: 'claude',", "provider: 'anthropic', ladder: 'probe',") });
  assert.equal(readFromCopy(ladderCopy, `const r = await import(${JSON.stringify(join(ladderCopy, 'lib/router.mjs'))}); var value = r.ladderFor({ harness: 'claude' });`).stdout.trim(), '"probe"');

  // F: the listed harnesses are the table's `listed` flags.
  const listCopy = packageCopy({}, { 'lib/harness.mjs': (text) => text.replace("listed: true, catalogUrl: 'https://api.kilo.ai", "listed: false, catalogUrl: 'https://api.kilo.ai") });
  assert.equal(readFromCopy(listCopy, `const l = await import(${JSON.stringify(join(listCopy, 'lib/harness-listings.mjs'))}); var value = l.LISTED_HARNESSES;`).stdout.trim(), '["codex","opencode"]');
});

test('a malformed registry refuses the load rather than falling back to a copy of the value', () => {
  const missing = packageCopy({}, { 'registries/routing-matrix.json': (text) => text.replace('"complexities": ["SIMPLE", "MODERATE", "COMPLEX", "CRITICAL"],', '') });
  const refused = readFromCopy(missing, `const v = await import(${JSON.stringify(join(missing, 'lib/vocabulary.mjs'))}); var value = v.COMPLEXITIES;`);
  assert.notEqual(refused.status, 0);
  assert.match(refused.stderr, /routing-matrix\.json: `complexities` is missing or malformed/);

  const badGate = packageCopy({}, { 'registries/signals.json': (text) => text.replace('"light_files": 3', '"light_files": "three"') });
  const gateRefused = readFromCopy(badGate, `const s = await import(${JSON.stringify(join(badGate, 'lib/signals.mjs'))}); var value = s.GATE_LIMITS;`);
  assert.notEqual(gateRefused.status, 0);
  assert.match(gateRefused.stderr, /gate_limits\.light_files must be a whole number/);
});

test('doctor reads its task ids from the task-mappings registry, so OPS is one of them (theme C)', () => {
  const copy = packageCopy({}, { 'registries/task-mappings.json': (text) => text.replace('"id": "ops"', '"id": "zzops"') });
  const project = join(root, 'tests');
  const probe = runCli(copy, 'bin/doctor.mjs', ['--project', project, '--harness', 'claude', '--task', 'zzops']);
  assert.doesNotMatch(probe.stderr, /is not a task/, probe.stderr);
  const real = runCli(root, 'bin/doctor.mjs', ['--project', project, '--harness', 'claude', '--task', 'ops']);
  assert.doesNotMatch(real.stderr, /is not a task/, real.stderr);
});

test('the registry-read values equal the values the audit found (the pin behind the moves)', () => {
  // The price basket the router and the report both read: the same blend and baseline as the dataset's token basket.
  const matrix = JSON.parse(readFileSync(join(root, 'registries/routing-matrix.json'), 'utf8'));
  const dataset = JSON.parse(readFileSync(join(root, 'models/model-thinking-data.json'), 'utf8')).index_baselines.token_basket;
  assert.deepEqual(matrix.price_basket, { input_weight: 1, output_weight: dataset.output_mtok, baseline_usd: dataset.baseline_usd });
});
