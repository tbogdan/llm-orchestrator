// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// Group 10, shard B: the hook timeout every footprint writes (B1), other installed copies of orchestrate-core named by
// doctor and the install report (B2), the Codex trust warning of `run start` and `dispatch` (B3) and the bash 3.2
// heredoc gap in the reference (B4). Every test works in temporary home directories: HOME points at one, CODEX_HOME,
// XDG_CONFIG_HOME and CLAUDE_CONFIG_DIR are removed, and nothing outside the temporary tree is read or written.
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import { claudeHookGroups, codexHookGroups, opencodePluginFile, pluginHooksFile } from '../adapters/hooks.mjs';
import { READ_DEADLINE_MS } from '../lib/flow-gate.mjs';

const REPO = fileURLToPath(new URL('../', import.meta.url));
const VERSION = JSON.parse(await readFile(join(REPO, 'package.json'), 'utf8')).version;
const BIN = (name) => join(REPO, 'bin', name);

async function tempTree(t, prefix) {
  const base = await realpath(await mkdtemp(join(tmpdir(), prefix)));
  t.after(() => rm(base, { recursive: true, force: true }));
  const home = join(base, 'home');
  const project = join(base, 'project');
  await mkdir(home, { recursive: true });
  await mkdir(join(project, '.git'), { recursive: true });
  return { base, home, project };
}

/** The environment of a child process confined to `home`: no variable points at the real user scope. */
function confined(home, extra = {}) {
  const env = { ...process.env, HOME: home, ...extra };
  for (const name of ['CODEX_HOME', 'XDG_CONFIG_HOME', 'CLAUDE_CONFIG_DIR', 'CLAUDECODE', 'CLAUDE_PROJECT_DIR', 'OPENCODE',
    'CODEX_THREAD_ID', 'CODEX_SANDBOX', 'CODEX_MANAGED_BY_NPM', 'LLM_ORCHESTRATOR_STATE', 'LLM_ORCHESTRATOR_OFF']) {
    if (!(name in extra)) delete env[name];
  }
  return env;
}

/** Every file under `root` with a hash of its bytes, so a test can show that nothing changed. */
async function snapshot(root) {
  const out = {};
  const walk = async (dir) => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isSymbolicLink()) out[relative(root, path)] = 'link';
      else if (entry.isDirectory()) await walk(path);
      else out[relative(root, path)] = createHash('sha256').update(await readFile(path)).digest('hex');
    }
  };
  await walk(root);
  return out;
}

// ------------------------------------------------------------------ B1: the hook timeout

test('B1: every footprint the package writes gives the gate a 10 s hook timeout; the reading deadline stays 500 ms', async () => {
  const timeouts = [
    ...Object.values(claudeHookGroups('/opt/runtime')).flat(),
    ...Object.values(codexHookGroups('/opt/runtime')).flat(),
    ...Object.values(JSON.parse(pluginHooksFile()).hooks).flat(),
  ].flatMap((group) => group.hooks.map((entry) => entry.timeout));
  assert.ok(timeouts.length > 0);
  assert.deepEqual([...new Set(timeouts)], [10], 'Claude Code and Codex hook entries: seconds');
  assert.deepEqual([...new Set(Object.values(JSON.parse(await readFile(join(REPO, 'hooks', 'hooks.json'), 'utf8')).hooks).flat()
    .flatMap((group) => group.hooks.map((entry) => entry.timeout)))], [10], 'the shipped plugin hooks/hooks.json');
  for (const harness of ['opencode', 'kilo']) {
    const plugin = opencodePluginFile('/opt/runtime', harness);
    assert.match(plugin, /timeout: 10000,/, `${harness}: the plugin's spawnSync timeout, in milliseconds`);
    assert.doesNotMatch(plugin, /timeout: 3000\b/, `${harness}: no 3 s timeout left`);
  }
  assert.equal(READ_DEADLINE_MS, 500, 'the internal reading deadline does not change');
  const reference = (await readFile(join(REPO, 'docs', 'REFERENCE.md'), 'utf8')).replace(/\s+/g, ' ');
  assert.match(reference, /The hook runs under a 10 s timeout/);
  assert.doesNotMatch(reference, /under a 3 s timeout/);
});

// ------------------------------------------------------------------ B2: other copies of orchestrate-core

/** A full copy (SKILL.md and package.json) or a pointer (SKILL.md only) of orchestrate-core under `skillsRoot`. */
async function copyAt(skillsRoot, version) {
  const dir = join(skillsRoot, 'orchestrate-core');
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, 'SKILL.md'), '---\nname: orchestrate-core\ndescription: x\n---\n');
  if (version) await writeFile(join(dir, 'package.json'), `${JSON.stringify({ name: 'llm-orchestrator', version })}\n`);
  return dir;
}

async function copiesFixture(t) {
  const tree = await tempTree(t, 'g10-copies-');
  const { home, project } = tree;
  const old = await copyAt(join(home, '.agents', 'skills'), '1.12.9');
  await copyAt(join(home, '.claude', 'skills'), VERSION);
  await copyAt(join(home, '.kilo', 'skills'), null);
  await mkdir(join(home, '.config', 'opencode'), { recursive: true });
  await symlink(join(home, '.agents', 'skills'), join(home, '.config', 'opencode', 'skills'));
  const projectOld = await copyAt(join(project, '.claude', 'skills'), '1.11.0');
  await mkdir(join(home, '.codex', 'skills', 'orchestrate-core'), { recursive: true });
  await writeFile(join(home, '.codex', 'skills', 'orchestrate-core', 'package.json'), '{"name":"llm-orchestrator","version":"0.0.1"}');
  return { ...tree, old, projectOld };
}

test('B2: other-copy check names every installed copy whose version differs, once each, and never a pointer or an equal one', async (t) => {
  const { otherCoreCopies } = await import('../lib/install-health.mjs');
  const fx = await copiesFixture(t);
  const before = await snapshot(fx.base);
  const copies = await otherCoreCopies({ project: fx.project, home: fx.home, env: {} });
  assert.deepEqual(copies.map(({ path, version }) => ({ path, version })).sort((a, b) => a.path.localeCompare(b.path)), [
    { path: fx.old, version: '1.12.9' },
    { path: fx.projectOld, version: '1.11.0' },
  ].sort((a, b) => a.path.localeCompare(b.path)));
  assert.deepEqual(await snapshot(fx.base), before, 'nothing is deleted, written or overwritten');
  // The running package's own copy is never another copy, even when it sits in a skills root.
  assert.deepEqual(await otherCoreCopies({ project: fx.project, home: fx.home, env: {}, exclude: [fx.old, fx.projectOld] }), []);
});

test('B2: doctor reports the other copies with their versions and changes nothing', async (t) => {
  const fx = await copiesFixture(t);
  const before = await snapshot(fx.base);
  const result = spawnSync(process.execPath, [BIN('doctor.mjs'), '--project', fx.project, '--harness', 'opencode', '--home', fx.home], { encoding: 'utf8', env: confined(fx.home) });
  assert.equal(result.status, 0, result.stderr);
  const flow = JSON.parse(result.stdout).flow;
  assert.deepEqual(flow.other_core_copies.map((copy) => copy.version).sort(), ['1.11.0', '1.12.9']);
  const note = flow.notes.find((line) => /other cop/i.test(line)) ?? '';
  assert.match(note, /1\.12\.9/);
  assert.match(note, /1\.11\.0/);
  assert.match(note, new RegExp(VERSION.replaceAll('.', '\\.')));
  assert.match(note, /~\/\.agents\/skills\/orchestrate-core/);
  assert.doesNotMatch(note, /0\.0\.1/, 'a folder with no SKILL.md is no copy');
  assert.deepEqual(await snapshot(fx.base), before, 'doctor deletes and overwrites nothing');
});

test('B2: doctor says nothing about copies when every copy has the running version', async (t) => {
  const { home, project } = await tempTree(t, 'g10-copies-same-');
  await copyAt(join(home, '.agents', 'skills'), VERSION);
  const result = spawnSync(process.execPath, [BIN('doctor.mjs'), '--project', project, '--harness', 'opencode', '--home', home], { encoding: 'utf8', env: confined(home) });
  assert.equal(result.status, 0, result.stderr);
  const flow = JSON.parse(result.stdout).flow;
  assert.deepEqual(flow.other_core_copies, []);
  assert.equal(flow.notes.some((line) => /other cop/i.test(line)), false);
});

test('B2: the install report names the other copies, leaving out the runtime it installs', async (t) => {
  const fx = await copiesFixture(t);
  const before = await snapshot(fx.home);
  const result = spawnSync(process.execPath, [BIN('install.mjs'), '--project', fx.project, '--harness', 'opencode', '--home', fx.home], { encoding: 'utf8', env: confined(fx.home) });
  assert.equal(result.status, 0, result.stderr);
  const report = JSON.parse(result.stdout);
  assert.deepEqual(report.other_core_copies.map((copy) => copy.version).sort(), ['1.11.0', '1.12.9']);
  assert.deepEqual(await snapshot(fx.home), before, 'a dry run writes nothing in the home');
});

// ------------------------------------------------------------------ B3: the Codex trust warning

const SECRET = 'sk-live-DO-NOT-PRINT-4242';

async function codexFixture(t, { config = null, hooks = true } = {}) {
  const tree = await tempTree(t, 'g10-codex-');
  const codex = join(tree.home, '.codex');
  await mkdir(codex, { recursive: true });
  const hooksFile = join(codex, 'hooks.json');
  if (hooks) await writeFile(hooksFile, `${JSON.stringify({ hooks: codexHookGroups(join(tree.home, '.agents', 'skills', 'orchestrate-core')) }, null, 2)}\n`);
  if (typeof config === 'function') await config(join(codex, 'config.toml'), hooksFile);
  else if (config !== null) await writeFile(join(codex, 'config.toml'), config);
  return { ...tree, codex, hooksFile };
}

/** Every handler key of ours, as Codex writes it once trusted. */
function trustAll(hooksFile) {
  const keys = [];
  const snake = (event) => event.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase();
  for (const [event, groups] of Object.entries(codexHookGroups('/x'))) groups.forEach((group, g) => group.hooks.forEach((_, h) => keys.push(`${hooksFile}:${snake(event)}:${g}:${h}`)));
  return keys.map((key) => `[hooks.state."${key}"]\ntrusted_hash = "sha256:abcd"\n`).join('\n');
}

const runStart = (fx, env) => spawnSync(process.execPath, [BIN('llm-orchestrator.mjs'), 'run', 'start', '--type', 'INVESTIGATION', '--shards', '1'], { cwd: fx.project, encoding: 'utf8', env: confined(fx.home, env) });
const dispatch = (fx, args, env = {}) => spawnSync(process.execPath, [BIN('llm-orchestrator.mjs'), 'dispatch', '--task-type', 'INVESTIGATION', '--phase', 'evidence_collection', '--role', 'explore', '--project', fx.project, '--dry-run', ...args], { cwd: fx.project, encoding: 'utf8', env: confined(fx.home, env) });
const warnings = (output) => output.split('\n').filter((line) => /trust/i.test(line) && /hook/i.test(line));

test('B3: on Codex, run start and dispatch print one warning when the flow hooks have no trust entry', async (t) => {
  const fx = await codexFixture(t, { config: `model = "gpt-5"\napi_key = "${SECRET}"\n[mcp_servers.x]\ncommand = "${SECRET}"\n` });
  const before = await snapshot(fx.home);
  const started = runStart(fx, { CODEX_THREAD_ID: 'th-1' });
  assert.equal(started.status, 0, started.stderr);
  assert.equal(warnings(started.stderr).length, 1, started.stderr);
  assert.match(warnings(started.stderr)[0], /\/hooks/, 'it says where to trust them');
  assert.match(warnings(started.stderr)[0], /~\/\.codex\/hooks\.json/);
  assert.equal(JSON.parse(started.stdout).run, 'start', 'the run still opens: warn only');
  const routed = dispatch(fx, ['--harness', 'codex']);
  assert.equal(routed.status, 0, routed.stderr);
  assert.equal(warnings(routed.stderr).length, 1, routed.stderr);
  for (const output of [started.stdout, started.stderr, routed.stdout, routed.stderr]) {
    assert.doesNotMatch(output, new RegExp(SECRET), 'nothing of config.toml is printed');
    assert.doesNotMatch(output, /gpt-5|mcp_servers|api_key/);
  }
  assert.deepEqual(await snapshot(fx.home), before, 'the Codex config and hooks are never written');
});

test('B3: no warning when every flow hook is trusted, when it cannot be told, or off Codex', async (t) => {
  const trusted = await codexFixture(t, { config: (file, hooksFile) => writeFile(file, trustAll(hooksFile)) });
  assert.deepEqual(warnings(runStart(trusted, { CODEX_THREAD_ID: 'th-1' }).stderr), [], 'all trusted');
  assert.deepEqual(warnings(dispatch(trusted, ['--harness', 'codex']).stderr), [], 'all trusted: dispatch');
  const unreadable = await codexFixture(t, { config: (file) => mkdir(file) });
  assert.deepEqual(warnings(runStart(unreadable, { CODEX_THREAD_ID: 'th-1' }).stderr), [], 'config.toml cannot be read');
  const noHooks = await codexFixture(t, { hooks: false, config: '' });
  assert.deepEqual(warnings(runStart(noHooks, { CODEX_THREAD_ID: 'th-1' }).stderr), [], 'no flow hooks in hooks.json');
  const broken = await codexFixture(t, { hooks: false, config: '' });
  await writeFile(broken.hooksFile, '{ not json');
  assert.deepEqual(warnings(runStart(broken, { CODEX_THREAD_ID: 'th-1' }).stderr), [], 'hooks.json cannot be read');
  const untrusted = await codexFixture(t, { config: '' });
  assert.deepEqual(warnings(runStart(untrusted, {}).stderr), [], 'not a Codex session');
  assert.deepEqual(warnings(runStart(untrusted, { CLAUDECODE: '1', CODEX_THREAD_ID: 'th-1' }).stderr), [], 'a Claude Code session');
  assert.deepEqual(warnings(dispatch(untrusted, ['--harness', 'claude']).stderr), [], 'dispatch for another harness');
});

// ------------------------------------------------------------------ B4: the bash 3.2 heredoc gap

test('B4: the reference names the bash 3.2 gap of a ) inside a heredoc body in $(…)', async () => {
  const reference = (await readFile(join(REPO, 'docs', 'REFERENCE.md'), 'utf8')).replace(/\s+/g, ' ');
  const sentence = /Accepted gap: on bash 3\.2 [^.]*\./.exec(reference)?.[0] ?? '';
  for (const part of [/heredoc body/, /a `\)`/, /close `\$\(…\)`/, /release command/, /hidden/]) assert.match(sentence, part);
});
