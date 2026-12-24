// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
/**
 * The security review gate: every security-area review brief carries the built-in checklist (adapted from
 * Anthropic's MIT security-review prompt), names the Trail of Bits skills (differential-review, then fp-check)
 * when they are installed, declares the gap when they are not, and states the verdict rule. The semgrep scan of the
 * changed files is there in both cases when semgrep is on PATH; without it, that is a declared gap too. The skills and
 * semgrep are recommended companions: offered at setup, installed only with --yes, reported by doctor.
 */
import './state-preload.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test, { after } from 'node:test';

import { SECURITY_VERDICT_RULE } from '../lib/security-review.mjs';
import { writeRequest } from '../lib/request-file.mjs';
import { BLOCK_FINDING_KEYS } from '../lib/review-tokens.mjs';
import { bin, fixture, linesWith } from './dispatch-fixture.mjs';
import { validate } from './schema-validator.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const read = (relative) => readFileSync(join(root, relative), 'utf8');
const json = (relative) => JSON.parse(read(relative));
const CHECKLIST = 'policies/security-review-checklist.md';
// A folder with only a link to node: node's own folder can hold a semgrep too (Homebrew).
const NODE_DIR = mkdtempSync(join(tmpdir(), 'sr-node-'));
symlinkSync(process.execPath, join(NODE_DIR, 'node'));
after(() => rmSync(NODE_DIR, { recursive: true, force: true }));

const skill = (skills, name) => { mkdirSync(join(skills, name), { recursive: true }); writeFileSync(join(skills, name, 'SKILL.md'), `---\nname: ${name}\n---\n`); };
const plugin = (home, name, base = join(home, '.claude', 'plugins', 'cache')) => {
  const dir = join(base, 'trailofbits', name, '1.0.0');
  mkdirSync(join(dir, '.claude-plugin'), { recursive: true });
  writeFileSync(join(dir, '.claude-plugin', 'plugin.json'), JSON.stringify({ name }));
};
const securityReview = (f, env = {}, extra = []) => f.dispatch(['--task-type', 'FEATURE', '--phase', 'review', '--role', 'llm-orchestrator:code-reviewer', '--area', 'security', ...extra], { env: { PATH: NODE_DIR, ...env } });
const SEMGREP_SCAN = 'semgrep scan --config p/default --metrics=off --error -- x.js';
/** A line-matching pattern for a literal text (the commands contain regex metacharacters). */
const literal = (text) => new RegExp(text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
const GIT_DIR = process.env.PATH.split(delimiter).find((dir) => existsSync(join(dir, 'git')));
/** A PATH that finds an executable semgrep (exit 0) first, then node and git (which names the changed files). */
const fakeSemgrep = (f) => {
  const tools = join(f.base, 'tools');
  mkdirSync(tools, { recursive: true });
  writeFileSync(join(tools, 'semgrep'), '#!/bin/sh\nexit 0\n');
  chmodSync(join(tools, 'semgrep'), 0o755);
  return [tools, NODE_DIR, GIT_DIR].join(delimiter);
};
/** Makes the project a real git repository: x.js committed, then changed unless `changed` is false. */
const gitProject = (f, { changed = true } = {}) => {
  rmSync(join(f.project, '.git'), { recursive: true, force: true });
  const git = (...args) => {
    const r = spawnSync('git', ['-C', f.project, '-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
  };
  git('init', '-q');
  writeFileSync(join(f.project, 'x.js'), '1');
  git('add', '.');
  git('commit', '-qm', 'i');
  if (changed) writeFileSync(join(f.project, 'x.js'), '2');
};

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
  assert.deepEqual(tool.install_steps.claude, ['npx -y skills@1.11.0 add trailofbits/skills#c8b882174a4a67ef0ff56ea9eb1f02fd62e764e5 -s differential-review fp-check -g -a claude-code -y']);
  assert.deepEqual(tool.install_steps.codex, ['npx -y skills@1.11.0 add trailofbits/skills#c8b882174a4a67ef0ff56ea9eb1f02fd62e764e5 -s differential-review fp-check -g -a codex -y']);
  // The skills CLI is the route on every harness: no plugin command, no marketplace load (the plugin ships Stop and SubagentStop prompt hooks).
  const commands = Object.values(tool.install_steps).flat().map((step) => (typeof step === 'string' ? step : step.command));
  assert.deepEqual(commands.filter((command) => /\bplugin (install|add|marketplace)\b|\bmarketplace add\b/.test(command)), []);
  assert.equal(tool.opencode_v2, undefined, 'the unpinned OpenCode 2.x plugin shape is gone');
  // OpenCode and Kilo: the skills CLI, which reads the repo's marketplace manifest (t157).
  assert.deepEqual(tool.install_steps.opencode, ['npx -y skills@1.11.0 add trailofbits/skills#c8b882174a4a67ef0ff56ea9eb1f02fd62e764e5 -s differential-review fp-check -g -a opencode -y']);
  assert.deepEqual(tool.install_steps.kilo, ['npx -y skills@1.11.0 add trailofbits/skills#c8b882174a4a67ef0ff56ea9eb1f02fd62e764e5 -s differential-review fp-check -g -a kilo -y']);
  assert.ok(json('registries/capabilities.json').capabilities.some((cap) => cap.id === tool.capabilities[0]));
  assert.ok(!existsSync(join(root, 'skills', 'differential-review')) && !existsSync(join(root, 'skills', 'fp-check')), 'their text is not vendored');
});

test('semgrep is a recommended CLI with one uv route on all four harnesses, and its notes say where uv puts it', () => {
  const tool = json('registries/preferred-tools.json').tools.find((entry) => entry.id === 'semgrep');
  assert.ok(tool, 'semgrep is in the registry');
  for (const key of ['id', 'offer', 'kind', 'capabilities', 'scope', 'source', 'display_name', 'recommendation_kind', 'installable', 'install', 'source_url', 'license', 'importance', 'prerequisites', 'install_steps', 'install_evidence']) assert.ok(key in tool, `semgrep has the field ${key}`);
  assert.equal(tool.offer, 'install');
  assert.equal(tool.kind, 'cli');
  assert.deepEqual(tool.capabilities, ['review.security']);
  assert.equal(tool.scope, 'user');
  assert.equal(tool.license, 'LGPL-2.1');
  const route = 'command -v semgrep >/dev/null || uv tool install semgrep==1.190.0';
  const head = (steps) => { const list = Array.isArray(steps) ? steps : steps.commands; return typeof list[0] === 'string' ? list[0] : list[0].command; };
  for (const harness of ['claude', 'codex', 'opencode', 'kilo']) assert.equal(head(tool.install_steps[harness]), route, harness);
  assert.match(JSON.stringify(tool.install_steps), /~\/\.local\/bin/, 'a step note says where uv puts semgrep');
  assert.match(JSON.stringify(tool.install_steps), /PATH/, 'a step note says the directory must be on PATH');
  assert.match(tool.prerequisites.join(' '), /\buv\b/);
  assert.match(tool.prerequisites.join(' '), /3\.10/);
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
  assert.equal(linesWith(result.stdout, /no executed static check/).length, 1, result.stdout);
  assert.equal(linesWith(result.stdout, /tools install semgrep --harness claude --yes/).length, 1, result.stdout);
  assert.doesNotMatch(result.stdout, /--config auto/);
  // Any confirmed severity blocks; none goes to a later round.
  assert.equal(linesWith(result.stdout, /BLOCK/, /HIGH, MEDIUM or LOW/, /confidence >= 8/, /TRUE POSITIVE/, /none goes to a later round\./).length, 1, result.stdout);
  assert.equal(linesWith(result.stdout, /MEDIUM[^;]*goes on the todo list|LOW blocks nothing/).length, 0, result.stdout);
});

test('security review, skills absent and semgrep on PATH: the exact semgrep scan of the changed files is the executed check', async (t) => {
  const f = await fixture(t);
  gitProject(f);
  const result = securityReview(f, { PATH: fakeSemgrep(f) });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(linesWith(result.stdout, /declared gap/).length, 1);
  assert.equal(linesWith(result.stdout, literal(SEMGREP_SCAN)).length, 1, result.stdout);
  assert.doesNotMatch(result.stdout, /--config auto/);
  assert.equal(linesWith(result.stdout, /no executed static check/).length, 0, result.stdout);
});

test('security review, skills installed and semgrep on PATH: the semgrep scan runs too, its exit codes are named, and fp-check checks each finding', async (t) => {
  const f = await fixture(t);
  for (const name of ['differential-review', 'fp-check']) skill(join(f.base, '.claude', 'skills'), name);
  gitProject(f);
  const result = securityReview(f, { PATH: fakeSemgrep(f) });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(linesWith(result.stdout, /`differential-review` on the diff/).length, 1, result.stdout);
  assert.equal(linesWith(result.stdout, literal(SEMGREP_SCAN)).length, 1, result.stdout);
  assert.equal(linesWith(result.stdout, /semgrep scan/, /fp-check/).length, 1, 'each semgrep finding goes through fp-check');
  assert.match(result.stdout, /\b0\b[^\n]*clean/, 'exit 0 is clean');
  assert.match(result.stdout, /\b1\b[^\n]*finding/, 'exit 1 is findings');
  assert.match(result.stdout, /2 or higher[^\n]*not run/, 'exit 2 or higher: the check did not run');
  assert.doesNotMatch(result.stdout, /--config auto/);
});

test('security review, skills installed and semgrep not on PATH: the review still says there is no executed static check', async (t) => {
  const f = await fixture(t);
  for (const name of ['differential-review', 'fp-check']) skill(join(f.base, '.claude', 'skills'), name);
  const result = securityReview(f);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(linesWith(result.stdout, /no executed static check/).length, 1, result.stdout);
  assert.equal(linesWith(result.stdout, /tools install semgrep --harness claude --yes/).length, 1, result.stdout);
  assert.equal(linesWith(result.stdout, /semgrep scan/).length, 0);
});

test('security review, static-analysis skill installed, semgrep not on PATH: its run is the executed check, so no line says there is none', async (t) => {
  // Guard: this passes today and must keep passing once the semgrep line is added to every review.
  const f = await fixture(t);
  for (const name of ['differential-review', 'fp-check', 'static-analysis']) skill(join(f.base, '.claude', 'skills'), name);
  const result = securityReview(f);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(linesWith(result.stdout, /the static-analysis skill is installed/).length, 1, result.stdout);
  assert.equal(linesWith(result.stdout, /no executed static check/).length, 0, result.stdout);
});

test('t155: the semgrep scan names the files the caller gives, quoted when the name needs it', async (t) => {
  const f = await fixture(t);
  mkdirSync(join(f.project, 'lib'), { recursive: true });
  writeFileSync(join(f.project, 'lib', 'a.mjs'), '1');
  writeFileSync(join(f.project, 'lib', 'b c.mjs'), '1');
  const result = securityReview(f, { PATH: fakeSemgrep(f) }, ['--files', 'lib/a.mjs,lib/b c.mjs']);
  assert.equal(linesWith(result.stdout, literal("semgrep scan --config p/default --metrics=off --error -- lib/a.mjs 'lib/b c.mjs'")).length, 1, result.stdout);
  assert.doesNotMatch(result.stdout, /<changed files>/);
});

test('--files names that do not exist in the project are left out, so a deleted file never reaches semgrep', async (t) => {
  const f = await fixture(t);
  mkdirSync(join(f.project, 'lib'), { recursive: true });
  writeFileSync(join(f.project, 'lib', 'a.mjs'), '1');
  const result = securityReview(f, { PATH: fakeSemgrep(f) }, ['--files', 'lib/a.mjs,gone.mjs']);
  assert.equal(linesWith(result.stdout, literal('semgrep scan --config p/default --metrics=off --error -- lib/a.mjs')).length, 1, result.stdout);
  assert.doesNotMatch(result.stdout, /gone\.mjs/);
});

test('--files that all name missing files: no scan command, and the review says there is no file to scan', async (t) => {
  const f = await fixture(t);
  const result = securityReview(f, { PATH: fakeSemgrep(f) }, ['--files', 'gone.mjs']);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(linesWith(result.stdout, /semgrep scan/).length, 0, result.stdout);
  assert.equal(linesWith(result.stdout, /no file to scan/).length, 1, result.stdout);
  assert.doesNotMatch(result.stdout, /\$\(git diff/);
});

test('a git project with no changes: no file to scan, and never the literal git diff substitution', async (t) => {
  const f = await fixture(t);
  gitProject(f, { changed: false });
  const result = securityReview(f, { PATH: fakeSemgrep(f) });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(linesWith(result.stdout, /semgrep scan/).length, 0, result.stdout);
  assert.equal(linesWith(result.stdout, /no file to scan/).length, 1, result.stdout);
  assert.doesNotMatch(result.stdout, /\$\(git diff/);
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

// The default answer is what the main thread reads: only it can ask the user, so the install offers belong there.
const REVIEW_ARGS = ['--task-type', 'FEATURE', '--phase', 'review', '--role', 'llm-orchestrator:code-reviewer', '--area', 'security', '--harness', 'claude'];
const SKILLS_OFFER = /tools install trailofbits-security --harness claude --yes/;
const SEMGREP_OFFER = /tools install semgrep --harness claude --yes/;
const BOTH_OFFER = /tools install trailofbits-security semgrep --harness claude --yes/;
const defaultAnswer = (f, PATH = NODE_DIR, extra = ['--dry-run']) => {
  const result = f.run('dispatch.mjs', [...REVIEW_ARGS, '--project', f.project, ...extra], { PATH });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout;
};

test('the default answer offers the missing skills and the missing semgrep on one line with the install command', async (t) => {
  const f = await fixture(t);
  const out = defaultAnswer(f);
  assert.equal(linesWith(out, /^next: declared gap/, /differential-review, fp-check, semgrep/, /ask the user/, BOTH_OFFER).length, 1, out);
  assert.equal(linesWith(out, /tools install/).length, 1, out);
});

test('the default answer offers only what is missing, and nothing when both are there', async (t) => {
  const f = await fixture(t);
  const semgrepThere = defaultAnswer(f, fakeSemgrep(f));
  assert.equal(linesWith(semgrepThere, /^next: declared gap/, /no differential-review, fp-check;/, SKILLS_OFFER).length, 1, semgrepThere);
  assert.equal(linesWith(semgrepThere, /tools install/).length, 1, semgrepThere);
  for (const name of ['differential-review', 'fp-check']) skill(join(f.base, '.claude', 'skills'), name);
  const skillsThere = defaultAnswer(f);
  assert.equal(linesWith(skillsThere, /no semgrep;/, SEMGREP_OFFER).length, 1, skillsThere);
  assert.equal(linesWith(skillsThere, /tools install/).length, 1, skillsThere);
  assert.doesNotMatch(skillsThere, /differential-review|fp-check/);
  assert.doesNotMatch(defaultAnswer(f, fakeSemgrep(f)), /tools install|declared gap|semgrep/);
});

test('a real dispatch keeps the offer and the brief file in its answer; the brief states the gaps and carries no offer', async (t) => {
  const f = await fixture(t, { request: 'Fix the login check in lib/login.mjs: an empty password must be refused.' });
  const out = defaultAnswer(f, NODE_DIR, []);
  assert.ok(Buffer.byteLength(out) <= 1000, `${Buffer.byteLength(out)} bytes:\n${out}`);
  assert.match(out, BOTH_OFFER);
  const [, request, path] = out.match(/^next: start its prompt with: read `([^`]+)` \([^)]*\), then `([^`]+)`/m) ?? [];
  assert.ok(path, out);
  const brief = readFileSync(resolve(dirname(request), path), 'utf8');
  assert.equal(linesWith(brief, /declared gap/, /says so in the review/, /does not offer or install/).length, 1, brief);
  assert.equal(linesWith(brief, /semgrep is not on PATH/, /says so in the review/, /does not offer or install/).length, 1, brief);
  assert.doesNotMatch(brief, /tools install/);
});

/** A project of the fixture's own whose path has `length` characters (null: the ordinary temp path). */
const projectAt = async (f, length, request = 'Fix the login check in lib/login.mjs: an empty password must be refused.') => {
  const project = length ? join(f.project, 'p'.repeat(length - f.project.length - 1)) : f.project;
  mkdirSync(join(project, '.git'), { recursive: true });
  await writeRequest(project, f.session, [request]);
  return project;
};
const KEPT_STEPS = [/^next: start the subagent with model /m, /^next: declared gap: .*tools install trailofbits-security semgrep --harness claude --yes`$/m,
  /^next: record the verdict: `review record --verdict APPROVE\|BLOCK --findings <n> --worst blocker\|major\|minor\|nit`; a script after it needs a new reviewer$/m];
const PROMPT_STEP = { real: /^next: start its prompt with: read `[^`]+` \([^)]*\), then `briefs\/[^`]+\.md` beside it, and follow it$/m, dry: /^next: put `[^`]+` in its prompt, to read first; its brief lines: / };

for (const [where, length] of [['an ordinary temp path', null], ['a project path of 120 characters', 120]]) {
  for (const kind of ['real', 'dry']) {
    test(`skills and semgrep missing, ${kind} dispatch, ${where}: the prompt, verdict and offer steps are all in 1,000 bytes`, async (t) => {
      const f = await fixture(t);
      const project = await projectAt(f, length);
      if (length) assert.equal(project.length, length);
      const out = defaultAnswer({ ...f, project }, NODE_DIR, kind === 'dry' ? ['--dry-run'] : []);
      t.diagnostic(`${Buffer.byteLength(out)} bytes`);
      assert.ok(Buffer.byteLength(out) <= 1000, `${Buffer.byteLength(out)} bytes:\n${out}`);
      for (const step of [...KEPT_STEPS, new RegExp(PROMPT_STEP[kind].source, 'm')]) assert.match(out, step);
    });
  }
}

test('an optional step that does not fit is left out before them, and the answer says where to read it', async (t) => {
  const f = await fixture(t);
  const project = await projectAt(f, 120, 'Fix it.');
  // A model map of an old date, so the answer has a note about its age: advice, and nothing goes wrong without it.
  const map = join(f.base, 'model-map.json');
  const committed = json('models/harness-models.json');
  writeFileSync(map, JSON.stringify({ ...committed, claude: { ...committed.claude, observed_at: '2025-01-01' } }));
  const result = f.run('dispatch.mjs', [...REVIEW_ARGS, '--project', project], { PATH: NODE_DIR, LLM_ORCHESTRATOR_MODEL_MAP: map });
  assert.equal(result.status, 0, result.stderr);
  const out = result.stdout;
  // The scope step is no advice: without it the subagent starts with no task.
  for (const step of [...KEPT_STEPS, PROMPT_STEP.real, /^next: the request names no task: /m]) assert.match(out, step);
  assert.doesNotMatch(out, /model map/);
  const [, all] = out.match(/^more: read `([^`]+-all\.txt)` beside the brief$/m) ?? [];
  assert.match(readFileSync(join(project, '.orchestrator-run', 'briefs', all ?? 'none'), 'utf8'), /^next: the model map for claude is from 2025-01-01/m);
});

test('a path too long for the limit: the answer goes over it, and no kept step is dropped', async (t) => {
  const f = await fixture(t);
  const project = await projectAt(f, 320);
  const out = defaultAnswer({ ...f, project }, NODE_DIR, []);
  for (const step of [...KEPT_STEPS, PROMPT_STEP.real]) assert.match(out, step);
  assert.doesNotMatch(out, /^(budget|why|credit): /m);
  // What was left out is in the file the answer names.
  const [, all] = out.match(/^more: read `([^`]+-all\.txt)` beside the brief$/m) ?? [];
  const rest = readFileSync(join(project, '.orchestrator-run', 'briefs', all ?? 'none'), 'utf8');
  for (const line of [/^complexity /m, /^why: /m, /^budget: /m, /^credit: /m]) assert.match(rest, line);
});

test('--json keeps both gaps in full, with their install commands', async (t) => {
  const f = await fixture(t);
  const next = JSON.parse(defaultAnswer(f, NODE_DIR, ['--dry-run', '--json'])).next;
  assert.equal(next.filter((step) => /declared gap/.test(step) && SKILLS_OFFER.test(step)).length, 1);
  assert.equal(next.filter((step) => /semgrep is not on PATH/.test(step) && SEMGREP_OFFER.test(step)).length, 1);
});

test('up to 100 changed files are named in the semgrep command; more than that is a scan of the project folder', async (t) => {
  const f = await fixture(t);
  gitProject(f, { changed: false });
  mkdirSync(join(f.project, 'many'));
  for (let n = 1; n <= 100; n += 1) writeFileSync(join(f.project, 'many', `f${n}.js`), '1');
  const scan = () => linesWith(securityReview(f, { PATH: fakeSemgrep(f) }).stdout, /semgrep scan/);
  const [named, ...others] = scan();
  assert.equal(others.length, 0);
  assert.equal(named.match(/many\/f\d+\.js/g).length, 100);
  writeFileSync(join(f.project, 'many', 'f101.js'), '1');
  const [folder, ...more] = scan();
  assert.equal(more.length, 0);
  assert.match(folder, /`semgrep scan --config p\/default --metrics=off --error -- \.`/);
  assert.doesNotMatch(folder, /many\//);
  assert.match(folder, /from the project folder/);
  assert.match(folder, /101 changed files/);
  assert.match(folder, /only the findings in the changed files/);
  // A folder scan leaves out what semgrep ignores by default; a file named in the command is always scanned.
  assert.match(folder, /tests/);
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

test('the semgrep row is present exactly when an executable semgrep is on the PATH it is given', async () => {
  const { checkRecommendedTools } = await import('../lib/first-run.mjs');
  const home = mkdtempSync(join(tmpdir(), 'sr-home-'));
  const dir = mkdtempSync(join(tmpdir(), 'sr-bin-'));
  try {
    const row = async (env) => (await checkRecommendedTools(home, { home, env })).find((item) => item.tool === 'semgrep');
    const none = await row({ PATH: '' });
    assert.ok(none, 'checkRecommendedTools has a semgrep row');
    assert.equal(none.id, 'review.security');
    assert.equal(none.applies, true);
    assert.equal(none.present, false);
    writeFileSync(join(dir, 'semgrep'), '#!/bin/sh\nexit 0\n');
    assert.equal((await row({ PATH: dir })).present, false, 'a file that is not executable is not installed');
    chmodSync(join(dir, 'semgrep'), 0o755);
    assert.equal((await row({ PATH: dir })).present, true);
  } finally { rmSync(home, { recursive: true, force: true }); rmSync(dir, { recursive: true, force: true }); }
});

test('tools missing lists semgrep as a recommended companion until an executable semgrep is on PATH', async (t) => {
  const f = await fixture(t);
  const missing = (PATH) => JSON.parse(f.run('tools.mjs', ['missing', '--harness', 'claude', '--project', f.project, '--json'], { PATH }).stdout).missing;
  const entry = missing(NODE_DIR).find((item) => item.id === 'semgrep');
  assert.ok(entry, 'semgrep is listed as missing');
  assert.equal(entry.level, 'recommended');
  assert.equal(missing(fakeSemgrep(f)).find((item) => item.id === 'semgrep'), undefined);
});

test('doctor reports semgrep present when an executable semgrep is on PATH', async (t) => {
  const f = await fixture(t);
  const doctor = (PATH) => JSON.parse(spawnSync(process.execPath, [bin('doctor.mjs'), '--project', f.project, '--harness', 'claude', '--home', f.base], { encoding: 'utf8', env: { PATH, HOME: f.base, XDG_STATE_HOME: process.env.XDG_STATE_HOME } }).stdout);
  const find = (report) => report.recommended.tools.find((item) => item.tool === 'semgrep');
  assert.equal(find(doctor(NODE_DIR)).present, false);
  assert.equal(find(doctor(fakeSemgrep(f))).present, true);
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
  assert.equal(linesWith(result.stdout, /no executed static check/).length, 1);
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
    assert.deepEqual((await changedFiles(repo)).files, ['x.js']);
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
