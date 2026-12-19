import './state-preload.mjs';
// The area floor of a shard is the shard's own: the --area it declares, raised by the area its --files imply, and by
// the run's area (the files this session touched in risk areas) only when the shard gives no evidence of its own:
// no --area at all, or --area none with no --files. A review covers the run's changes and keeps the run's area.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { decideRouting } from '../lib/complexity.mjs';
import { writeRequest } from '../lib/request-file.mjs';

const BIN = fileURLToPath(new URL('../bin/dispatch.mjs', import.meta.url));
const KEY = 'a1b2c3d4'.repeat(8);
const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('LLM_ORCHESTRATOR_') && !name.startsWith('CLAUDE')));

/** A project whose session already touched a security file (an earlier shard of the run). */
async function fixture(t) {
  const base = await mkdtemp(join(tmpdir(), 'shard-area-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const project = join(base, 'project');
  const state = join(base, 'state');
  await mkdir(join(project, '.git'), { recursive: true });
  await mkdir(join(project, '.orchestrator-run', 'sessions'), { recursive: true });
  await mkdir(state, { recursive: true });
  await writeFile(join(state, 'signal-key'), `${KEY}\n`, { mode: 0o600 });
  await writeRequest(project, 's1', ['change the wording of the status line and the exit code of one command']);
  await writeFile(join(project, '.orchestrator-run', 'sessions', 's1.json'), JSON.stringify({ signals: { risk_files: ['lib/flow-gate.mjs'] } }));
  return { project, state, home: base };
}

function dispatch(f, args) {
  const run = spawnSync(process.execPath, [BIN, '--task-type', 'BUG_FIX', '--role', 'llm-orchestrator:backend-fixer', '--complexity', 'MODERATE', ...args, '--dry-run', '--json', '--harness', 'claude', '--project', f.project],
    { encoding: 'utf8', env: { ...cleanEnv(), HOME: f.home, LLM_ORCHESTRATOR_STATE: f.state, LLM_ORCHESTRATOR_SESSION: 's1' } });
  assert.equal(run.status, 0, `dispatch exited ${run.status}: ${run.stderr}`);
  return JSON.parse(run.stdout);
}

test('a shard that declares area none and touches no risk-area file is seated at its own floor even when the run raised the area; a shard whose files imply security keeps the security floor', async (t) => {
  const f = await fixture(t);
  // The text-only shard: --area none and --files that imply no area. The run's security area is not applied, and a decided line says so.
  const own = dispatch(f, ['--phase', 'implementation', '--area', 'none', '--files', 'README.md,lib/status-line.mjs']);
  assert.equal(own.dispatch.routed_pair, 'S T2', 'a MODERATE BUG_FIX fix with no risk area seats its own pair, S T2 (route --phase fix --complexity MODERATE)');
  assert.ok(!own.dispatch.why.some((line) => /risk floor security/.test(line)), `no security floor: ${own.dispatch.why.join('; ')}`);
  assert.ok(own.decided.some((line) => /not applied/.test(line) && /security/.test(line) && /--area none/.test(line)), `the brief says the run's area was not applied: ${own.decided.join(' | ')}`);
  // A shard whose own files are security code keeps the security floor, whatever it declared.
  const risky = dispatch(f, ['--phase', 'implementation', '--area', 'none', '--files', 'lib/flow-gate.mjs']);
  assert.equal(risky.dispatch.routed_pair, 'X T3', 'the security implementation floor');
  assert.ok(risky.dispatch.why.some((line) => /risk floor security/.test(line)));
  const declared = dispatch(f, ['--phase', 'implementation', '--area', 'security', '--files', 'README.md']);
  assert.equal(declared.dispatch.routed_pair, 'X T3', 'a declared security area is never lowered by its files');
  // --area none with no --files: nothing shows which files the shard changes, so the run's area stands, and the brief says why.
  const unknown = dispatch(f, ['--phase', 'implementation', '--area', 'none']);
  assert.equal(unknown.dispatch.routed_pair, 'X T3', 'no per-shard evidence: the run area applies');
  assert.ok(unknown.decided.some((line) => /area security/.test(line) && /--files/.test(line)), `the brief says the run area was applied and why: ${unknown.decided.join(' | ')}`);
  // A review covers the run's changes: the run's area applies even when the review names text files only.
  const review = dispatch(f, ['--phase', 'review', '--role', 'llm-orchestrator:code-reviewer', '--area', 'none', '--files', 'README.md']);
  assert.match(review.decided.join(' | '), /area security/, 'the review keeps the run area');
});

test('decideRouting: the run area is skipped only for a shard that declared none with --files implying none, outside a review', () => {
  const run = ['lib/flow-gate.mjs'];
  assert.equal(decideRouting({ area: 'none', areaDeclared: true, files: ['README.md'], riskFiles: run }).area, 'none');
  assert.equal(decideRouting({ area: 'none', areaDeclared: true, files: ['README.md'], riskFiles: run, review: true }).area, 'security');
  assert.equal(decideRouting({ area: 'none', areaDeclared: true, files: [], riskFiles: run }).area, 'security');
  assert.equal(decideRouting({ area: null, files: ['README.md'], riskFiles: run }).area, 'security', 'no area named at all: the run area applies');
  assert.equal(decideRouting({ area: 'none', areaDeclared: true, files: ['src/payments/charge.ts'], riskFiles: run }).area, 'payments', 'the shard\'s own files still raise it');
  assert.equal(decideRouting({ area: 'none', riskFiles: run }).area, 'security', 'the old call shape keeps its meaning');
});

function dispatchAs(f, type, role, args) {
  const run = spawnSync(process.execPath, [BIN, '--task-type', type, '--role', role, '--complexity', 'MODERATE', ...args, '--dry-run', '--json', '--harness', 'claude', '--project', f.project],
    { encoding: 'utf8', env: { ...cleanEnv(), HOME: f.home, LLM_ORCHESTRATOR_STATE: f.state, LLM_ORCHESTRATOR_SESSION: 's1' } });
  assert.equal(run.status, 0, `dispatch exited ${run.status}: ${run.stderr}`);
  return JSON.parse(run.stdout);
}

test('every reviewing phase and every reviewer role keeps the run area', async (t) => {
  const f = await fixture(t);
  const REVIEWER = 'llm-orchestrator:code-reviewer';
  const SKEPTIC = 'llm-orchestrator:adversarial-skeptic';
  // [task type, role, phase]: a reviewing phase, or a reviewer role on any phase, reads the run's changes.
  const rows = [
    ['BUG_FIX', REVIEWER, 'review'],
    ['FEATURE', REVIEWER, 're_review'],
    ['REVIEW', SKEPTIC, 'adversarial_review'],
    ['REVIEW', SKEPTIC, 'challenge'],
    ['INCIDENT', SKEPTIC, 'review'],
    ['REFACTOR', REVIEWER, 'verification'],
    ['BUG_FIX', REVIEWER, 'fix'],
  ];
  for (const [type, role, phase] of rows) {
    const brief = dispatchAs(f, type, role, ['--phase', phase, '--area', 'none', '--files', 'README.md']);
    const decided = brief.decided.join(' | ');
    assert.match(decided, /area security/, `${type} ${role} --phase ${phase} keeps the run area: ${decided}`);
    assert.doesNotMatch(decided, /not applied/, `${type} ${role} --phase ${phase}: ${decided}`);
    assert.match(brief.dispatch.routed_pair, /^X /, `${type} ${role} --phase ${phase} seats at the security floor: ${brief.dispatch.routed_pair}`);
  }
  // A phase whose role reviews keeps it too; a writer on a non-reviewing phase with its own text files does not.
  const writer = dispatchAs(f, 'BUG_FIX', 'llm-orchestrator:test-engineer', ['--phase', 'regression_test', '--area', 'none', '--files', 'tests/a.test.mjs']);
  assert.match(writer.decided.join(' | '), /not applied/);
  assert.equal(decideRouting({ area: 'none', areaDeclared: true, files: ['README.md'], riskFiles: ['lib/flow-gate.mjs'], review: true }).area, 'security');
});

test('a --files entry that names a directory or a glob is no evidence of the shard\'s own files: the run area applies and the decided line says so', async (t) => {
  const f = await fixture(t);
  await mkdir(join(f.project, 'docs'), { recursive: true });
  for (const files of ['lib/', 'lib/*.mjs', 'src/{a,b}.js', 'src/?.js', 'src/[ab].js', 'docs', 'README.md,lib/']) {
    const brief = dispatchAs(f, 'BUG_FIX', 'llm-orchestrator:backend-fixer', ['--phase', 'fix', '--area', 'none', '--files', files]);
    const decided = brief.decided.join(' | ');
    assert.equal(brief.dispatch.routed_pair, 'X T3', `--files ${files}: the run area applies: ${decided}`);
    assert.match(decided, /area security/, decided);
    assert.match(decided, /directory or a pattern/, `--files ${files}: the decided line says why: ${decided}`);
  }
  // Plain file paths are still the shard's own evidence.
  const own = dispatchAs(f, 'BUG_FIX', 'llm-orchestrator:backend-fixer', ['--phase', 'fix', '--area', 'none', '--files', 'README.md,docs/a.md']);
  assert.equal(own.dispatch.routed_pair, 'S T2');
  assert.equal(decideRouting({ area: 'none', areaDeclared: true, files: ['lib/'], riskFiles: ['lib/flow-gate.mjs'] }).area, 'security');
  assert.equal(decideRouting({ area: 'none', areaDeclared: true, files: ['lib/*.mjs'], riskFiles: ['lib/flow-gate.mjs'] }).area, 'security');
});

test('area-reason-never-lowers-a-review-seat: --area-reason keeps a lower area for a shard of its own, never for a review of the run', async (t) => {
  const run = ['lib/flow-gate.mjs'];
  // The pure rule: a reason keeps none for a writer, not for a review; a lower named area in a review is raised to the run's.
  assert.equal(decideRouting({ area: 'none', areaDeclared: true, files: ['README.md'], areaReason: 'text only', riskFiles: run }).area, 'none');
  assert.equal(decideRouting({ area: 'none', areaDeclared: true, files: ['README.md'], areaReason: 'text only', riskFiles: run, review: true }).area, 'security');
  assert.equal(decideRouting({ area: 'none', areaDeclared: true, areaReason: 'text only', riskFiles: run, review: true }).area, 'security');
  assert.equal(decideRouting({ area: 'none', areaDeclared: true, files: ['lib/flow-gate.mjs'], areaReason: 'text only', review: true }).area, 'security', 'nor below its own files');
  const ui = decideRouting({ area: 'ui', areaDeclared: true, files: ['README.md'], areaReason: 'copy only', riskFiles: run, review: true });
  assert.equal(ui.area, 'security');
  assert.ok(ui.why.some((line) => /no --area or --area-reason lowers a review seat/.test(line)), ui.why.join(' | '));
  assert.equal(decideRouting({ area: 'ui', areaDeclared: true, files: ['README.md'], areaReason: 'copy only', riskFiles: run }).area, 'ui', 'a writer keeps its reasoned area');
  // The CLI: the exact dispatch of the finding routes the review at the run's security floor, not S T2.
  const f = await fixture(t);
  const review = dispatch(f, ['--phase', 'review', '--role', 'llm-orchestrator:code-reviewer', '--area', 'none', '--files', 'README.md', '--area-reason', 'text only']);
  assert.match(review.decided.join(' | '), /area security/, review.decided.join(' | '));
  assert.equal(review.dispatch.tier, 'X', `the security review floor, not S T2: ${review.dispatch.why.join('; ')}`);
  const writer = dispatch(f, ['--phase', 'implementation', '--area', 'none', '--files', 'README.md', '--area-reason', 'text only']);
  assert.ok(!writer.dispatch.why.some((line) => /risk floor security/.test(line)), writer.dispatch.why.join('; '));
  assert.ok(!writer.decided.some((line) => /area security/.test(line)), writer.decided.join(' | '));
});
