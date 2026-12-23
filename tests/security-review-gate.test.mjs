// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
/**
 * The security review gate: every security-area review brief carries the built-in checklist (adapted from
 * Anthropic's MIT security-review prompt), names the Trail of Bits skills (differential-review, then fp-check)
 * when they are installed, declares the gap and falls back to semgrep when they are not, and states the verdict
 * rule. The skills are a recommended companion: offered at setup, installed only with --yes, reported by doctor.
 */
import './state-preload.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

import { SECURITY_VERDICT_RULE } from '../lib/security-review.mjs';
import { BLOCK_FINDING_KEYS } from '../lib/review-tokens.mjs';
import { bin, fixture, linesWith } from './dispatch-fixture.mjs';
import { validate } from './schema-validator.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const read = (relative) => readFileSync(join(root, relative), 'utf8');
const json = (relative) => JSON.parse(read(relative));
const CHECKLIST = 'policies/security-review-checklist.md';
const NODE_DIR = process.execPath.replace(/\/[^/]+$/, '');

const skill = (skills, name) => { mkdirSync(join(skills, name), { recursive: true }); writeFileSync(join(skills, name, 'SKILL.md'), `---\nname: ${name}\n---\n`); };
const plugin = (home, name, base = join(home, '.claude', 'plugins', 'cache')) => {
  const dir = join(base, 'trailofbits', name, '1.0.0');
  mkdirSync(join(dir, '.claude-plugin'), { recursive: true });
  writeFileSync(join(dir, '.claude-plugin', 'plugin.json'), JSON.stringify({ name }));
};
const securityReview = (f, env = {}, extra = []) => f.dispatch(['--task-type', 'FEATURE', '--phase', 'review', '--role', 'llm-orchestrator:code-reviewer', '--area', 'security', ...extra], { env: { PATH: NODE_DIR, ...env } });

// ---------------------------------------------------------------- registry
test('the routing matrix names the security review skills, their source and the built-in checklist; the schema still holds', () => {
  const matrix = json('registries/routing-matrix.json');
  const entry = matrix.review_skills?.security;
  assert.ok(entry, 'routing-matrix.json has no review_skills.security');
  assert.equal(entry.checklist, CHECKLIST);
  assert.ok(existsSync(join(root, entry.checklist)), 'the checklist file ships in the package');
  assert.equal(entry.source, 'trailofbits/skills');
  assert.equal(entry.tool, 'trailofbits-security');
  assert.deepEqual(entry.recommended_skills.map((skill) => skill.name), ['differential-review', 'fp-check', 'static-analysis']);
  assert.equal(entry.recommended_skills.find((skill) => skill.name === 'static-analysis').optional, true);
  assert.deepEqual(validate(json('schemas/routing-matrix.schema.json'), matrix), []);
});

test('the Trail of Bits skills are an installable recommended tool, referenced by name only (CC-BY-SA-4.0, not bundled)', () => {
  const tool = json('registries/preferred-tools.json').tools.find((entry) => entry.id === 'trailofbits-security');
  assert.ok(tool);
  assert.equal(tool.kind, 'skill');
  assert.equal(tool.license, 'CC-BY-SA-4.0');
  assert.equal(tool.source_url, 'https://github.com/trailofbits/skills');
  assert.ok(tool.aliases.includes('differential-review') && tool.aliases.includes('fp-check'));
  assert.deepEqual(tool.install_steps.claude, [{ command: 'claude plugin marketplace add trailofbits/skills#c8b882174a4a67ef0ff56ea9eb1f02fd62e764e5', min_claude_version: '2.1.324', note: 'a marketplace pinned to a commit needs Claude Code 2.1.324 or later' }, 'claude plugin install differential-review@trailofbits -y', 'claude plugin install fp-check@trailofbits -y']);
  assert.deepEqual(tool.install_steps.codex, ['codex plugin marketplace add trailofbits/skills --ref c8b882174a4a67ef0ff56ea9eb1f02fd62e764e5', 'codex plugin add differential-review@trailofbits', 'codex plugin add fp-check@trailofbits']);
  // OpenCode and Kilo: the skills CLI, which reads the repo's marketplace manifest (t157).
  assert.deepEqual(tool.install_steps.opencode, ['npx -y skills@1.11.0 add trailofbits/skills#c8b882174a4a67ef0ff56ea9eb1f02fd62e764e5 -s differential-review fp-check -g -a opencode -y']);
  assert.deepEqual(tool.install_steps.kilo, ['npx -y skills@1.11.0 add trailofbits/skills#c8b882174a4a67ef0ff56ea9eb1f02fd62e764e5 -s differential-review fp-check -g -a kilo -y']);
  assert.ok(json('registries/capabilities.json').capabilities.some((cap) => cap.id === tool.capabilities[0]));
  assert.ok(!existsSync(join(root, 'skills', 'differential-review')) && !existsSync(join(root, 'skills', 'fp-check')), 'their text is not vendored');
});

test('the checklist carries the categories, exclusions, severity, confidence, the >= 8 rule, the output fields and the MIT notice', () => {
  const text = read(CHECKLIST);
  for (const heading of ['Input validation', 'Authentication and authorization', 'Crypto and secrets', 'Injection and code execution', 'Data exposure', 'Hard exclusions']) assert.match(text, new RegExp(heading, 'i'));
  for (const word of ['HIGH', 'MEDIUM', 'LOW']) assert.match(text, new RegExp(`\\b${word}\\b`));
  assert.match(text, /confidence 1-10/i);
  assert.match(text, /confidence >= 8/);
  // The output is the json block every seat ends with: the checklist names each field of a finding as the reader reads it.
  for (const key of BLOCK_FINDING_KEYS) assert.ok(text.includes(`\`${key}\``), `the checklist names the finding field ${key}`);
  assert.ok(BLOCK_FINDING_KEYS.every((key) => SECURITY_VERDICT_RULE.includes(`"${key}":`)), 'the seat brief shows the same fields');
  assert.doesNotMatch(text, /fp_verdict\}/, 'the older record form is no longer the output');
  assert.match(text, /MIT License/);
  assert.match(text, /Copyright \(c\) 2025 Anthropic/);
  assert.match(text, /anthropics\/claude-code-security-review/);
  assert.match(read('NOTICE'), /security-review-checklist\.md[\s\S]*MIT/);
});

// ---------------------------------------------------------------- dispatch
test('security review, skills absent: the checklist path, a declared gap, and no semgrep line when semgrep is not on PATH', async (t) => {
  const f = await fixture(t);
  const result = securityReview(f);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(linesWith(result.stdout, /security-review-checklist\.md/, /reviewer brief/).length, 1, result.stdout);
  assert.match(result.stdout, new RegExp(join(root, CHECKLIST).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  assert.equal(linesWith(result.stdout, /declared gap/, /differential-review/, /fp-check/).length, 1, result.stdout);
  assert.match(result.stdout, /tools install trailofbits-security --harness claude --yes/);
  assert.equal(linesWith(result.stdout, /semgrep is not on PATH/).length, 1, result.stdout);
  assert.equal(linesWith(result.stdout, /semgrep --config auto/).length, 0);
  // Any confirmed severity blocks; none goes to the todo list or a later round.
  assert.equal(linesWith(result.stdout, /BLOCK/, /HIGH, MEDIUM or LOW/, /confidence >= 8/, /TRUE POSITIVE/, /none goes to a later round or to the todo list/).length, 1, result.stdout);
  assert.equal(linesWith(result.stdout, /MEDIUM[^;]*goes on the todo list|LOW blocks nothing/).length, 0, result.stdout);
});

test('security review, skills absent and semgrep on PATH: semgrep --config auto on the changed files is the executed check', async (t) => {
  const f = await fixture(t);
  const tools = join(f.base, 'tools');
  mkdirSync(tools);
  writeFileSync(join(tools, 'semgrep'), '#!/bin/sh\nexit 0\n');
  chmodSync(join(tools, 'semgrep'), 0o755);
  const result = securityReview(f, { PATH: `${tools}:${NODE_DIR}` });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(linesWith(result.stdout, /declared gap/).length, 1);
  assert.equal(linesWith(result.stdout, /semgrep --config auto/, /changed files/).length, 1, result.stdout);
});

test('security review, skills installed: differential-review on the diff, then fp-check on each finding; no gap', async (t) => {
  const f = await fixture(t);
  for (const name of ['differential-review', 'fp-check']) skill(join(f.base, '.claude', 'skills'), name);
  const result = securityReview(f);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(linesWith(result.stdout, /security-review-checklist\.md/).length >= 1, true);
  assert.equal(linesWith(result.stdout, /`differential-review` on the diff/, /`fp-check` on each finding/).length, 1, result.stdout);
  assert.equal(linesWith(result.stdout, /declared gap/).length, 0, result.stdout);
});

test('security review, skills installed as a Claude Code plugin: found in the plugin cache', async (t) => {
  const f = await fixture(t);
  for (const name of ['differential-review', 'fp-check']) plugin(f.base, name);
  const result = securityReview(f);
  assert.equal(linesWith(result.stdout, /`differential-review` on the diff/).length, 1, result.stdout);
});

test('a review outside the security area carries no security checklist line', async (t) => {
  const f = await fixture(t);
  const result = f.dispatch(['--task-type', 'FEATURE', '--phase', 'review', '--role', 'llm-orchestrator:code-reviewer', '--area', 'ui-component'], { env: { PATH: NODE_DIR } });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(linesWith(result.stdout, /security-review-checklist/).length, 0);
});

// ---------------------------------------------------------------- install and doctor
test('install offers the skills as a recommended companion and installs nothing without --yes', async (t) => {
  const f = await fixture(t);
  const missing = f.run('tools.mjs', ['missing', '--harness', 'claude', '--project', f.project, '--json'], { PATH: NODE_DIR });
  const entry = JSON.parse(missing.stdout).missing.find((item) => item.id === 'trailofbits-security');
  assert.ok(entry, missing.stdout);
  assert.equal(entry.level, 'recommended');
  const planned = f.run('tools.mjs', ['install', 'trailofbits-security', '--harness', 'claude', '--json'], { PATH: NODE_DIR });
  const out = JSON.parse(planned.stdout);
  assert.equal(out.applied, false);
  assert.equal(out.results[0].status, 'planned');
  assert.ok(!existsSync(join(f.base, '.claude', 'plugins')), 'nothing written without --yes');
  const opencode = f.run('tools.mjs', ['install', 'trailofbits-security', '--harness', 'opencode'], { PATH: NODE_DIR });
  assert.match(opencode.stdout, /would run: npx -y skills@1\.11\.0 add trailofbits\/skills#[0-9a-f]{40} -s differential-review fp-check -g -a opencode -y/);
  assert.match(opencode.stdout, /Nothing was installed/);
});

test('doctor reports whether the security review skills are present', async (t) => {
  const f = await fixture(t);
  const doctor = () => JSON.parse(spawnSync(process.execPath, [bin('doctor.mjs'), '--project', f.project, '--harness', 'claude', '--home', f.base], { encoding: 'utf8', env: { PATH: NODE_DIR, HOME: f.base, XDG_STATE_HOME: process.env.XDG_STATE_HOME } }).stdout);
  const find = (report) => report.recommended.tools.find((item) => item.tool === 'differential-review');
  assert.equal(find(doctor()).present, false);
  for (const name of ['differential-review', 'fp-check']) skill(join(f.base, '.claude', 'skills'), name);
  assert.equal(find(doctor()).present, true);
});

test('the skills are offered at install, not asked about at every session start', async () => {
  const { missingToolsBrief } = await import('../lib/tool-install.mjs');
  const tool = json('registries/preferred-tools.json').tools.find((entry) => entry.id === 'trailofbits-security');
  assert.equal(tool.offer, 'install');
  assert.match(read('lib/flow-gate.mjs'), /tool\.offer !== 'install'/);
  assert.equal(typeof missingToolsBrief, 'function');
});

test('t153: lookalike folders do not count as installed (no prefix match, the Codex home is not scanned, an empty folder is not a skill)', async (t) => {
  const f = await fixture(t);
  mkdirSync(join(f.base, '.codex', 'fp-check-notes'), { recursive: true });
  mkdirSync(join(f.base, '.codex', 'fp-check'), { recursive: true });
  mkdirSync(join(f.base, '.claude', 'plugins', 'cache', 'someone', 'differential-review-old'), { recursive: true });
  mkdirSync(join(f.base, '.claude', 'plugins', 'cache', 'differential-review-old'), { recursive: true });
  mkdirSync(join(f.base, '.claude', 'skills', 'differential-review'), { recursive: true });
  const result = securityReview(f);
  assert.equal(linesWith(result.stdout, /declared gap/, /differential-review and fp-check/).length, 1, result.stdout);
  assert.equal(linesWith(result.stdout, /semgrep is not on PATH/).length, 1);
});

test('t153: the Codex plugin cache layout counts', async (t) => {
  const f = await fixture(t);
  for (const name of ['differential-review', 'fp-check']) plugin(f.base, name, join(f.base, '.codex', 'plugins', 'cache'));
  assert.equal(linesWith(securityReview(f).stdout, /`differential-review` on the diff/).length, 1);
});

test('t156: a Claude plugin left in the cache counts only while installed_plugins.json lists it and settings do not disable it', async (t) => {
  const f = await fixture(t);
  for (const name of ['differential-review', 'fp-check']) plugin(f.base, name);
  const installed = join(f.base, '.claude', 'plugins', 'installed_plugins.json');
  writeFileSync(installed, JSON.stringify({ version: 2, plugins: { 'fp-check@trailofbits': [{}] } }));
  assert.equal(linesWith(securityReview(f).stdout, /declared gap/, /differential-review/).length, 1, 'uninstalled plugin still in the cache');
  writeFileSync(installed, JSON.stringify({ version: 2, plugins: { 'fp-check@trailofbits': [{}], 'differential-review@trailofbits': [{}] } }));
  assert.equal(linesWith(securityReview(f).stdout, /declared gap/).length, 0);
  writeFileSync(join(f.base, '.claude', 'settings.json'), JSON.stringify({ enabledPlugins: { 'fp-check@trailofbits': false } }));
  assert.equal(linesWith(securityReview(f).stdout, /declared gap/, /fp-check/).length, 1, 'disabled plugin');
});

test('t155: the semgrep fallback names the files: --files when given', async (t) => {
  const f = await fixture(t);
  const tools = join(f.base, 'tools');
  mkdirSync(tools);
  writeFileSync(join(tools, 'semgrep'), '#!/bin/sh\nexit 0\n');
  chmodSync(join(tools, 'semgrep'), 0o755);
  const result = securityReview(f, { PATH: `${tools}:${NODE_DIR}` }, ['--files', 'lib/a.mjs,lib/b c.mjs']);
  assert.equal(linesWith(result.stdout, /semgrep --config auto -- lib\/a\.mjs 'lib\/b c\.mjs'/).length, 1, result.stdout);
  assert.doesNotMatch(result.stdout, /<changed files>/);
});

test('t155: without --files the changed files come from git diff --name-only', async () => {
  const { changedFiles } = await import('../lib/security-review.mjs');
  const { mkdtempSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const repo = mkdtempSync(join(tmpdir(), 'sr-git-'));
  try {
    const git = (...args) => spawnSync('git', ['-C', repo, '-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { encoding: 'utf8' });
    git('init', '-q');
    writeFileSync(join(repo, 'x.js'), '1');
    git('add', '.');
    git('commit', '-qm', 'i');
    writeFileSync(join(repo, 'x.js'), '2');
    assert.deepEqual(await changedFiles(repo), ['x.js']);
  } finally { rmSync(repo, { recursive: true, force: true }); }
});

test('t152: the presence checks read the home they are given, not the real one', async () => {
  const { checkRecommendedTools, checkMandatoryTools } = await import('../lib/first-run.mjs');
  const { mkdtempSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const home = mkdtempSync(join(tmpdir(), 'sr-home-'));
  const project = mkdtempSync(join(tmpdir(), 'sr-proj-'));
  try {
    const env = { PATH: '' };
    const present = async (tool) => (await checkRecommendedTools(project, { home, env })).find((item) => item.tool === tool).present;
    assert.equal(await present('copywriting'), false);
    assert.equal(await present('differential-review'), false);
    skill(join(home, '.claude', 'skills'), 'copywriting');
    skill(join(home, '.claude', 'skills'), 'differential-review');
    assert.equal(await present('copywriting'), true);
    assert.equal(await present('differential-review'), true);
    const mandatory = await checkMandatoryTools(project, { home, env, platform: 'darwin' });
    assert.equal(mandatory.find((item) => item.tool === 'mempalace').present, false);
    writeFileSync(join(home, '.claude.json'), JSON.stringify({ mcpServers: { mempalace: {} } }));
    assert.equal((await checkMandatoryTools(project, { home, env, platform: 'darwin' })).find((item) => item.tool === 'mempalace').present, true);
  } finally { rmSync(home, { recursive: true, force: true }); rmSync(project, { recursive: true, force: true }); }
});
