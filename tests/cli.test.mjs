// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
import './state-preload.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..');
const cli = join(repoRoot, 'bin', 'llm-orchestrator.mjs');

function run(args) {
  const result = spawnSync(process.execPath, [cli, ...args], { cwd: repoRoot, encoding: 'utf8' });
  return { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}

test('no subcommand prints help and exits 0', () => {
  const { status, stdout } = run([]);
  assert.equal(status, 0);
  assert.match(stdout, /llm-orchestrator <install\|uninstall\|doctor\|render\|route\|models\|run\|dispatch\|budget\|strategy\|todo\|tools\|gate\|check\|init\|help>/);
});

for (const flag of ['help', '-h', '--help']) {
  test(`"${flag}" prints help and exits 0`, () => {
    const { status, stdout } = run([flag]);
    assert.equal(status, 0);
    assert.match(stdout, /install\s+Install the orchestration core/);
  });
}

test('an unknown subcommand exits 1 and prints the help', () => {
  const { status, stderr } = run(['not-a-real-subcommand']);
  assert.equal(status, 1);
  assert.match(stderr, /Unknown subcommand: not-a-real-subcommand/);
  assert.match(stderr, /llm-orchestrator <install\|uninstall\|doctor\|render\|route\|models\|run\|dispatch\|budget\|strategy\|todo\|tools\|gate\|check\|init\|help>/);
});

test('check passes against this package\'s own tree', () => {
  const { status, stdout } = run(['check']);
  assert.equal(status, 0, stdout);
  assert.match(stdout, /Attribution check: \d+ files? OK\./);
});

test('route forwards to bin/route.mjs when present, or reports unavailable otherwise', () => {
  const { status, stdout, stderr } = run(['route', '--help']);
  if (status === 1 && /route: not available in this build/.test(stderr)) return; // bin/route.mjs not shipped yet
  assert.equal(status, 0, stderr);
  assert.match(stdout, /Usage: route\.mjs/);
});

test('install --help forwards to the install subcommand usage', () => {
  const { status, stdout } = run(['install', '--help']);
  assert.equal(status, 0);
  assert.match(stdout, /Usage: .*\(--project ROOT \| --global\) --harness/);
});

test('doctor without --project fails with a usage message, not a stack trace', () => {
  const { status, stderr } = run(['doctor', '--harness', 'codex']);
  assert.equal(status, 2);
  assert.match(stderr, /Usage: doctor/);
});

test('init --help prints usage and exits 0', () => {
  const { status, stdout } = run(['init', '--help']);
  assert.equal(status, 0);
  assert.match(stdout, /Usage: llm-orchestrator init --project ROOT/);
});

test('init without --project fails with a usage message', () => {
  const { status, stderr } = run(['init']);
  assert.equal(status, 1);
  assert.match(stderr, /Usage: llm-orchestrator init --project ROOT/);
});

test('next-command hints match how the CLI was invoked', async () => {
  const { cliInvocation } = await import('../lib/first-run.mjs');
  const cloneScript = join(process.cwd(), 'bin', 'llm-orchestrator.mjs');
  assert.equal(cliInvocation(['node', cloneScript]), 'node bin/llm-orchestrator.mjs');
  assert.equal(
    cliInvocation(['node', '/usr/local/lib/node_modules/llm-orchestrator/bin/llm-orchestrator.mjs']),
    'llm-orchestrator',
  );
  assert.equal(cliInvocation(['node']), 'llm-orchestrator');
});

test('every subcommand answers --help on stdout with exit 0', () => {
  for (const subcommand of ['install', 'uninstall', 'doctor', 'render', 'route', 'check', 'init', 'models', 'run', 'gate', 'budget', 'strategy', 'tools', 'dispatch']) {
    const result = run([subcommand, '--help']);
    assert.equal(result.status, 0, `${subcommand} --help exited ${result.status}`);
    assert.ok(result.stdout.trim().length > 0, `${subcommand} --help wrote nothing to stdout`);
    assert.equal(result.stderr.trim(), '', `${subcommand} --help wrote to stderr`);
  }
});

test('install --apply says whether the project bindings section exists and how to add it', async () => {
  const { mkdtemp, writeFile, mkdir } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const base = await mkdtemp(join(tmpdir(), 'llm-orchestrator-bindings-'));
  const project = join(base, 'app');
  await mkdir(project, { recursive: true });
  await writeFile(join(project, 'package.json'), '{"name":"demo"}\n');
  const common = ['--project', project, '--harness', 'codex', '--skills-root', join(base, 'skills'), '--state-root', join(base, 'state'), '--codex-prompts-root', join(base, 'prompts'), '--apply'];
  const env = { ...process.env, HOME: base, XDG_STATE_HOME: join(base, 'state') };

  const first = spawnSync(process.execPath, [cli, 'install', ...common], { cwd: repoRoot, encoding: 'utf8', env });
  assert.equal(first.status, 0, first.stderr);
  const before = JSON.parse(first.stdout).bindings;
  assert.equal(before.present, false);
  assert.equal(before.section, '## Orchestration bindings (project)');
  assert.match(before.next, /^node bin\/llm-orchestrator\.mjs init --project .* --apply$/);

  const init = spawnSync(process.execPath, [cli, 'init', '--project', project, '--harness', 'codex', '--skills-root', join(base, 'skills'), '--state-root', join(base, 'state'), '--apply'], { cwd: repoRoot, encoding: 'utf8', env });
  assert.equal(init.status, 0, init.stderr);

  const second = spawnSync(process.execPath, [cli, 'install', ...common], { cwd: repoRoot, encoding: 'utf8', env });
  assert.equal(second.status, 0, second.stderr);
  assert.deepEqual(JSON.parse(second.stdout).bindings, { present: true });
});

test('install --global needs no --project, stays inside --home, and uninstall --global removes exactly what it wrote', async () => {
  const { mkdtemp, writeFile, mkdir, readFile, readdir } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const base = await mkdtemp(join(tmpdir(), 'llm-orchestrator-global-'));
  const home = join(base, 'home');
  const elsewhere = join(base, 'real-home');
  await mkdir(join(home, '.codex'), { recursive: true });
  await mkdir(elsewhere, { recursive: true });
  await writeFile(join(home, '.codex', 'AGENTS.md'), '# mine\n');
  // HOME points somewhere else on purpose: only --home may decide where user scope is.
  const env = { ...process.env, HOME: elsewhere, XDG_STATE_HOME: join(elsewhere, 'xdg-state') };
  const call = (args) => spawnSync(process.execPath, [cli, ...args], { cwd: repoRoot, encoding: 'utf8', env });

  const dry = call(['install', '--global', '--harness', 'codex', '--home', home]);
  assert.equal(dry.status, 0, dry.stderr);
  const plan = JSON.parse(dry.stdout);
  assert.equal(plan.global, true);
  assert.deepEqual(plan.conflicts, []);
  assert.ok(plan.changes.some(({ path, action }) => path === '.codex/hooks.json' && action === 'create'));
  assert.equal(plan.engagement.scope, 'global');
  assert.equal(plan.bindings, undefined, 'bindings are a project matter');
  assert.equal(await readFile(join(home, '.codex', 'AGENTS.md'), 'utf8'), '# mine\n', 'without --apply nothing is written');

  const applied = call(['install', '--global', '--harness', 'codex', '--home', home, '--apply']);
  assert.equal(applied.status, 0, applied.stderr);
  assert.match(await readFile(join(home, '.codex', 'AGENTS.md'), 'utf8'), /orchestrate-core:global:begin/);
  await readFile(join(home, '.agents', 'skills', 'orchestrate-core', 'SKILL.md'), 'utf8');
  await readFile(JSON.parse(applied.stdout).manifestPath, 'utf8');
  const { realpath } = await import('node:fs/promises');
  assert.ok(JSON.parse(applied.stdout).manifestPath.startsWith(join(await realpath(home), '.local', 'state')), 'state defaults under --home');
  assert.deepEqual(await readdir(elsewhere), [], 'nothing may be written under the real HOME');

  const doctor = call(['doctor', '--project', repoRoot, '--harness', 'codex', '--home', home]);
  assert.equal(doctor.status, 0, doctor.stderr);
  assert.equal(JSON.parse(doctor.stdout).flow.engagement.mode, 'global');

  const removed = call(['uninstall', '--global', '--harness', 'codex', '--home', home, '--apply']);
  assert.equal(removed.status, 0, removed.stderr);
  assert.equal(await readFile(join(home, '.codex', 'AGENTS.md'), 'utf8'), '# mine\n');
  await assert.rejects(readFile(join(home, '.codex', 'hooks.json'), 'utf8'));
  assert.deepEqual(await readdir(elsewhere), []);

  for (const args of [['install', '--harness', 'codex'], ['install', '--global', '--project', home, '--harness', 'codex']]) {
    const bad = call(args);
    assert.equal(bad.status, 1);
    assert.match(bad.stderr, /^Usage: .*\(--project ROOT \| --global\)/);
  }
});

test('doctor reports whether a project is steered globally, per project, or opted out', async () => {
  const { mkdtemp, writeFile, mkdir } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const base = await mkdtemp(join(tmpdir(), 'llm-orchestrator-engagement-'));
  const home = join(base, 'home');
  const project = join(base, 'app');
  await mkdir(join(project, '.git'), { recursive: true });
  await mkdir(home, { recursive: true });
  const env = { ...process.env, HOME: home, XDG_STATE_HOME: join(base, 'state') };
  delete env.LLM_ORCHESTRATOR_OFF;
  const engagement = (harness = 'codex') => {
    const result = spawnSync(process.execPath, [cli, 'doctor', '--project', project, '--harness', harness, '--home', home], { cwd: repoRoot, encoding: 'utf8', env });
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout).flow;
  };
  assert.equal(engagement().engagement.mode, 'none');
  assert.equal(engagement().hooks.installed, false);

  const install = spawnSync(process.execPath, [cli, 'install', '--project', project, '--harness', 'codex', '--home', home, '--apply'], { cwd: repoRoot, encoding: 'utf8', env });
  assert.equal(install.status, 0, install.stderr);
  const perProject = engagement();
  assert.equal(perProject.engagement.mode, 'per_project');
  assert.deepEqual(perProject.engagement.per_project, { hooks: '.codex/hooks.json', instruction: 'AGENTS.md' });

  await mkdir(join(home, '.claude', 'plugins'), { recursive: true });
  await writeFile(join(home, '.claude', 'plugins', 'installed_plugins.json'), '{"plugins":{"llm-orchestrator@tbogdan":[{}]}}\n');
  assert.equal(engagement('claude').engagement.global.hooks, null, 'installed is not enabled: only an enabledPlugins entry counts');
  await writeFile(join(home, '.claude', 'settings.json'), '{"enabledPlugins":{"llm-orchestrator@tbogdan":true}}\n');
  assert.equal(engagement('claude').engagement.mode, 'global');
  assert.deepEqual(engagement('claude').hooks.double_firing, []);
  assert.equal(engagement('claude').engagement.global.hooks, 'claude plugin');
  assert.equal(engagement('codex').engagement.mode, 'per_project', 'the Claude plugin says nothing about Codex');

  await writeFile(join(project, '.orchestrator-off'), '');
  const off = engagement('claude');
  assert.equal(off.engagement.mode, 'opted_out');
  assert.equal(off.engagement.signal, '.orchestrator-off');
  assert.ok(off.notes.some((note) => /opted out/.test(note)));
});

// ------------------------------------------------------------------ install --global: audit defects
async function globalFixture(prefix) {
  const { mkdtemp, mkdir } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const base = await mkdtemp(join(tmpdir(), prefix));
  const home = join(base, 'home');
  await mkdir(home, { recursive: true });
  const env = { ...process.env, HOME: join(base, 'real-home'), XDG_STATE_HOME: join(base, 'xdg-state') };
  for (const name of ['CODEX_HOME', 'XDG_CONFIG_HOME', 'CLAUDE_CONFIG_DIR', 'LLM_ORCHESTRATOR_OFF']) delete env[name];
  const call = (args, extraEnv = {}) => spawnSync(process.execPath, [cli, ...args], { cwd: repoRoot, encoding: 'utf8', env: { ...env, ...extraEnv } });
  return { base, home, call };
}

test('install --global twice with different harness lists extends one manifest; uninstall --global without --harness removes all of it', async () => {
  const { readFile } = await import('node:fs/promises');
  const { home, call } = await globalFixture('llm-orchestrator-global-lists-');
  assert.equal(call(['install', '--global', '--harness', 'claude', '--home', home, '--apply']).status, 0);
  const second = call(['install', '--global', '--harness', 'claude,codex', '--home', home, '--apply']);
  assert.equal(second.status, 0, second.stdout);
  assert.deepEqual(JSON.parse(second.stdout).conflicts, []);
  assert.match(await readFile(join(home, '.claude', 'settings.json'), 'utf8'), /orchestrate-core:flow/);

  const removed = call(['uninstall', '--global', '--home', home, '--apply']);
  assert.equal(removed.status, 0, removed.stderr);
  // Claude: span + hooks; Codex: span + hooks + its 11 prompts (a global install writes them since 1.7.8).
  const changes = JSON.parse(removed.stdout).changes;
  assert.equal(changes.filter(({ scope }) => !['skills', 'user'].includes(scope)).length, 15);
  // No install uses the runtime any more, so it goes too and nothing is reported as left.
  assert.ok(changes.some(({ scope, path }) => scope === 'skills' && path === 'SKILL.md'));
  assert.deepEqual(JSON.parse(removed.stdout).retained_shared_runtime, []);
  for (const path of ['.claude/settings.json', '.claude/CLAUDE.md', '.codex/hooks.json', '.codex/AGENTS.md', '.codex/prompts/orchestrate.md', '.codex/prompts/task.md']) await assert.rejects(readFile(join(home, path), 'utf8'), path);
});

test('the link --link-claude creates is recognised by a later claude-only install; a foreign link is still refused, with a reason', async () => {
  const { mkdir, lstat, symlink, rm } = await import('node:fs/promises');
  const { base, home, call } = await globalFixture('llm-orchestrator-link-');
  const env = { HOME: home };
  for (const name of ['one', 'two']) await mkdir(join(base, name), { recursive: true });
  const shared = call(['install', '--project', join(base, 'one'), '--harness', 'claude,codex', '--link-claude', '--apply'], env);
  assert.equal(shared.status, 0, shared.stderr);
  const link = join(home, '.claude', 'skills', 'orchestrate-core');
  assert.ok((await lstat(link)).isSymbolicLink());

  const later = call(['install', '--project', join(base, 'two'), '--harness', 'claude', '--apply'], env);
  assert.equal(later.status, 0, later.stderr);
  assert.ok((await lstat(link)).isSymbolicLink(), 'the link is kept, not replaced by a second runtime');

  await rm(link);
  await mkdir(join(base, 'foreign', 'orchestrate-core'), { recursive: true });
  await symlink(join(base, 'foreign', 'orchestrate-core'), link);
  const refused = call(['install', '--project', join(base, 'two'), '--harness', 'claude', '--apply'], env);
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /Refusing symlink target: .*not a runtime this package installed/);
});

test('install --global exits 0 when at least one harness applies and lists the skipped one; non-zero when nothing applies', async () => {
  const { mkdir, writeFile } = await import('node:fs/promises');
  const { home, call } = await globalFixture('llm-orchestrator-partial-');
  await mkdir(join(home, '.codex'), { recursive: true });
  await writeFile(join(home, '.codex', 'hooks.json'), '{ /* mine */ }\n');
  const partial = call(['install', '--global', '--harness', 'codex,kilo', '--home', home, '--apply']);
  assert.equal(partial.status, 0, partial.stdout);
  const report = JSON.parse(partial.stdout);
  assert.deepEqual(report.applied_harnesses, ['kilo']);
  assert.ok(report.skipped.some(({ harness, reason }) => harness === 'codex' && /hooks\.json.*not valid JSON/.test(reason)));
  assert.equal(call(['install', '--global', '--harness', 'codex,kilo', '--home', home, '--apply']).status, 0, 'an idempotent re-run still succeeds');
  const none = call(['install', '--global', '--harness', 'codex', '--home', home, '--apply']);
  assert.equal(none.status, 2);
  assert.match(JSON.parse(none.stdout).conflict_reasons[0].reason, /not valid JSON/);
});

test('doctor resolves user scope like install does (CODEX_HOME) and flags hooks that would fire twice', async () => {
  const { mkdir, writeFile } = await import('node:fs/promises');
  const { base, home, call } = await globalFixture('llm-orchestrator-doctor-scope-');
  const project = join(base, 'app');
  await mkdir(join(project, '.git'), { recursive: true });
  const env = { HOME: home, CODEX_HOME: join(home, 'cfg', 'codex') };
  assert.equal(call(['install', '--global', '--harness', 'codex', '--apply'], env).status, 0);
  const flow = (harness, extra = env) => JSON.parse(call(['doctor', '--project', project, '--harness', harness], extra).stdout).flow;
  assert.equal(flow('codex').engagement.global.hooks, '~/cfg/codex/hooks.json');
  assert.equal(flow('codex', { HOME: home }).engagement.global.hooks, null, 'without the variable the default location is read');

  // A forced project install plus the enabled plugin: two Stop handlers would answer.
  assert.equal(call(['install', '--project', project, '--harness', 'claude', '--apply'], env).status, 0);
  await mkdir(join(home, '.claude'), { recursive: true });
  await writeFile(join(home, '.claude', 'settings.json'), '{"enabledPlugins":{"llm-orchestrator@tbogdan":true}}\n');
  const doubled = flow('claude');
  assert.deepEqual(doubled.hooks.double_firing, ['claude plugin', '.claude/settings.json']);
  assert.ok(doubled.notes.some((note) => /twice/.test(note)));
  // Re-running the install withdraws the project copy.
  assert.equal(call(['install', '--project', project, '--harness', 'claude', '--apply'], env).status, 0);
  assert.deepEqual(flow('claude').hooks.double_firing, []);
});

test('doctor says when the installed flow hooks predate the post-tool hook, and stops saying it after install', async () => {
  const { mkdir, readFile, writeFile } = await import('node:fs/promises');
  const { base, home, call } = await globalFixture('llm-orchestrator-doctor-answer-');
  const project = join(base, 'app');
  await mkdir(join(project, '.git'), { recursive: true });
  const env = { HOME: home };
  const flow = (harness) => JSON.parse(call(['doctor', '--project', project, '--harness', harness], env).stdout).flow;
  const missing = (report) => report.notes.filter((note) => /tools skip review\|delegation/.test(note));
  const cases = [
    ['claude', '.claude/settings.json', (text) => { const document = JSON.parse(text); delete document.hooks.PostToolUse; return JSON.stringify(document); }],
    ['codex', '.codex/hooks.json', (text) => { const document = JSON.parse(text); delete document.hooks.PostToolUse; return JSON.stringify(document); }],
    ['opencode', '.opencode/plugins/orchestrate-flow.js', (text) => text.replaceAll('PostToolUse', 'Removed')],
    ['kilo', '.kilo/plugin/orchestrate-flow.js', (text) => text.replaceAll('PostToolUse', 'Removed')],
  ];
  for (const [harness, path, older] of cases) {
    const installed = call(['install', '--project', project, '--harness', harness, '--apply'], env);
    assert.equal(installed.status, 0, installed.stderr);
    assert.deepEqual(missing(flow(harness)), [], `${harness}: a current install`);
    const file = join(project, path);
    const current = await readFile(file, 'utf8');
    await writeFile(file, older(current));
    const stale = flow(harness);
    assert.equal(stale.hooks.installed, true, `${harness}: the other hooks still steer`);
    assert.equal(missing(stale).length, 1, `${harness}: ${stale.notes.join(' / ')}`);
    assert.match(missing(stale)[0], /install/);
    assert.ok(missing(stale)[0].includes(path), missing(stale)[0]);
    await writeFile(file, current);
  }
});
