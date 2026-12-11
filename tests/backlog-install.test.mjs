// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// Backlog: the installer never deletes through a symbolic link and never writes or removes a linked file; what it
// keeps, it reports. Its own whole files are still created and upgraded through a linked folder that stays inside the
// supported root (a dotfile manager's `~/.config`), and a linked root itself stays supported. The Kilo plugin names its
// harness to the commands Kilo's shell runs. Temporary home and project directories only.
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { lstat, mkdir, mkdtemp, readdir, readFile, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { opencodePluginFile } from '../adapters/hooks.mjs';
import { applyInstallation, planUninstall, uninstallInstallation } from '../lib/installation.mjs';

const REPO = fileURLToPath(new URL('../', import.meta.url));
const sha = (text) => createHash('sha256').update(text).digest('hex');
const read = (path) => readFile(path, 'utf8');
const isLink = async (path) => (await lstat(path)).isSymbolicLink();

async function fixture(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'backlog-install-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const [project, home, skills, state] = ['project', 'home', 'skills', 'state'].map((name) => join(root, name));
  await Promise.all([mkdir(project), mkdir(home)]);
  const options = (harnesses, extra = {}) => ({ project, home, packageRoot: REPO, stateRoot: state, skillsRoot: skills, harnesses, ...extra });
  return { root, project, home, skills, options };
}

/** Moves the installed file (or folder) to `to` and leaves a link to it where it was. */
async function relink(from, to) {
  await mkdir(dirname(to), { recursive: true });
  await rename(from, to);
  await symlink(to, from);
}

/** Records `path` as written by an earlier release with `content`, so this install means to update it. */
async function claim(manifestPath, path, content) {
  const manifest = JSON.parse(await read(manifestPath));
  manifest.files.find((file) => file.path === path).hash = sha(content);
  await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
}

const PLUGIN = '.kilo/plugin/orchestrate-flow.js';

test('--no-flow-hooks keeps a linked flow plugin and the file it points to, and reports it', async (t) => {
  const fx = await fixture(t);
  await applyInstallation(fx.options(['kilo']));
  const link = join(fx.project, PLUGIN);
  const real = join(fx.project, 'mine', 'flow.js');
  await relink(link, real);
  const bytes = await read(real);

  const result = await applyInstallation(fx.options(['kilo'], { flowHooks: false }));
  assert.equal(await read(real), bytes);
  assert.ok(await isLink(link));
  assert.equal(result.changes.some(({ path }) => path === PLUGIN), false, JSON.stringify(result.changes));
  assert.ok(result.skipped.some(({ target, reason }) => target === PLUGIN && /symbolic link/.test(reason)), JSON.stringify(result.skipped));
});

test('uninstall keeps a linked command file, its target and the target folder', async (t) => {
  const fx = await fixture(t);
  await applyInstallation(fx.options(['kilo']));
  const link = join(fx.project, '.kilo', 'commands', 'task.md');
  const real = join(fx.project, 'mine', 'only', 'task.md');
  await relink(link, real);
  const bytes = await read(real);

  assert.ok((await planUninstall(fx.options(['kilo']))).preserved.includes('.kilo/commands/task.md'));
  const result = await uninstallInstallation(fx.options(['kilo']));
  assert.equal(await read(real), bytes);
  assert.ok(await isLink(link));
  assert.ok(result.preserved.includes('.kilo/commands/task.md'), JSON.stringify(result.preserved));
});

for (const [label, path, linkAt] of [
  ['a linked command file', '.kilo/commands/task.md', '.kilo/commands/task.md'],
  ['a linked flow plugin', PLUGIN, PLUGIN],
]) {
  test(`an upgrade does not overwrite the target of ${label}`, async (t) => {
    const fx = await fixture(t);
    const first = await applyInstallation(fx.options(['kilo']));
    const old = '# what an earlier release wrote\n';
    await writeFile(join(fx.project, path), old);
    await claim(first.manifestPath, path, old);
    await relink(join(fx.project, linkAt), join(fx.project, 'mine', 'moved'));

    const result = await applyInstallation(fx.options(['kilo']));
    assert.equal(await read(join(fx.project, path)), old);
    assert.ok(await isLink(join(fx.project, linkAt)));
    assert.ok(result.skipped.some(({ target, reason }) => target === path && /symbolic link/.test(reason)), JSON.stringify(result.skipped));
    // Still recorded: a later uninstall names it and keeps it.
    const removed = await uninstallInstallation(fx.options(['kilo']));
    assert.ok(removed.preserved.includes(path), JSON.stringify(removed.preserved));
    assert.equal(await read(join(fx.project, path)), old);
  });
}

test('a linked folder that stays inside the project: whole files are created and upgraded through it, never deleted', async (t) => {
  const fx = await fixture(t);
  const real = join(fx.project, 'mine', 'commands');
  await mkdir(real, { recursive: true });
  await mkdir(join(fx.project, '.kilo'));
  const link = join(fx.project, '.kilo', 'commands');
  await symlink(real, link);

  const first = await applyInstallation(fx.options(['kilo']));
  const command = join(real, 'task.md');
  const shipped = await read(command);

  const old = '# what an earlier release wrote\n';
  await writeFile(command, old);
  await claim(first.manifestPath, '.kilo/commands/task.md', old);
  await applyInstallation(fx.options(['kilo']));
  assert.equal(await read(command), shipped);
  assert.ok(await isLink(link));

  const removed = await uninstallInstallation(fx.options(['kilo']));
  assert.equal(await read(command), shipped);
  assert.ok(removed.preserved.includes('.kilo/commands/task.md'), JSON.stringify(removed.preserved));
});

test('--no-flow-hooks deletes nothing through a linked folder', async (t) => {
  const fx = await fixture(t);
  await applyInstallation(fx.options(['kilo']));
  const real = join(fx.project, 'mine', 'plugin');
  await relink(join(fx.project, '.kilo', 'plugin'), real);

  const result = await applyInstallation(fx.options(['kilo'], { flowHooks: false }));
  assert.ok(await read(join(real, 'orchestrate-flow.js')));
  assert.ok(result.skipped.some(({ target, reason }) => target === PLUGIN && /symbolic link|linked folder/.test(reason)), JSON.stringify(result.skipped));
});

test('a folder link that leaves the project is never written through', async (t) => {
  const fx = await fixture(t);
  const outside = join(fx.root, 'outside');
  await mkdir(outside);
  await mkdir(join(fx.project, '.kilo'));
  await symlink(outside, join(fx.project, '.kilo', 'commands'));

  const result = await applyInstallation(fx.options(['kilo']));
  assert.deepEqual(await readdir(outside), []);
  assert.ok(result.conflicts.includes('.kilo/commands/task.md'), JSON.stringify(result.conflicts));
});

for (const [harness, folder] of [['opencode', 'plugins'], ['kilo', 'plugin']]) {
  test(`a global ${harness} install with a linked ~/.config still installs the flow plugin; uninstall keeps and reports it`, async (t) => {
    const fx = await fixture(t);
    const real = join(fx.home, 'dotfiles', 'config');
    await mkdir(real, { recursive: true });
    await symlink(real, join(fx.home, '.config'));
    const options = fx.options([harness], { global: true, project: fx.home });

    const result = await applyInstallation(options);
    assert.deepEqual(result.conflicts, []);
    const plugin = join(real, harness, folder, 'orchestrate-flow.js');
    assert.match(await read(plugin), /tool\.execute\.before/);
    assert.ok(await isLink(join(fx.home, '.config')));
    const agent = join(real, harness, 'agent', 'generalist.md');
    assert.ok(await read(agent), 'the subagent the gate names');

    const removed = await uninstallInstallation(options);
    assert.ok(await read(plugin));
    assert.ok(await read(agent));
    assert.ok(removed.preserved.includes(`.config/${harness}/${folder}/orchestrate-flow.js`), JSON.stringify(removed.preserved));
  });
}

test('a hooks file left empty behind a link is emptied of our hooks, never deleted: uninstall', async (t) => {
  const fx = await fixture(t);
  await applyInstallation(fx.options(['claude']));
  const link = join(fx.project, '.claude', 'settings.json');
  const real = join(fx.project, 'mine', 'settings.json');
  await relink(link, real);

  assert.ok((await planUninstall(fx.options(['claude']))).preserved.includes('.claude/settings.json'));
  const result = await uninstallInstallation(fx.options(['claude']));
  assert.deepEqual(JSON.parse(await read(real)), {});
  assert.ok(await isLink(link));
  assert.ok(result.preserved.includes('.claude/settings.json'), JSON.stringify(result.preserved));
});

test('a hooks file left empty behind a link is emptied of our hooks, never deleted: --no-flow-hooks', async (t) => {
  const fx = await fixture(t);
  await applyInstallation(fx.options(['claude']));
  const link = join(fx.project, '.claude', 'settings.json');
  const real = join(fx.project, 'mine', 'settings.json');
  await relink(link, real);

  const result = await applyInstallation(fx.options(['claude'], { flowHooks: false }));
  assert.deepEqual(JSON.parse(await read(real)), {});
  assert.ok(await isLink(link));
  assert.ok(result.skipped.some(({ target, reason }) => target === '.claude/settings.json' && /symbolic link/.test(reason)), JSON.stringify(result.skipped));
});

test('an instruction file this installer created and finds behind a link is not deleted by uninstall', async (t) => {
  const fx = await fixture(t);
  await applyInstallation(fx.options(['kilo']));
  const link = join(fx.project, 'AGENTS.md');
  const real = join(fx.project, 'mine', 'AGENTS.md');
  await relink(link, real);

  const result = await uninstallInstallation(fx.options(['kilo']));
  assert.equal(await read(real), '');
  assert.ok(await isLink(link));
  assert.ok(result.preserved.includes('AGENTS.md'), JSON.stringify(result.preserved));
});

test('a linked skills root and a linked project root stay supported', async (t) => {
  const fx = await fixture(t);
  await mkdir(join(fx.root, 'real-skills'));
  await symlink(join(fx.root, 'real-skills'), fx.skills);
  const alias = join(fx.root, 'project-alias');
  await symlink(fx.project, alias);

  const result = await applyInstallation(fx.options(['kilo'], { project: alias }));
  assert.deepEqual(result.conflicts, []);
  assert.ok(await read(join(fx.root, 'real-skills', 'orchestrate-core', 'SKILL.md')));
  assert.ok(await read(join(fx.project, PLUGIN)));
  await uninstallInstallation(fx.options(['kilo'], { project: alias }));
  await assert.rejects(read(join(fx.project, PLUGIN)));
});

async function loadPlugin(t, harness) {
  const fx = await fixture(t);
  const file = join(fx.root, `plugin-${harness}.mjs`);
  await writeFile(file, opencodePluginFile(join(fx.root, 'runtime'), harness));
  const module = await import(pathToFileURL(file).href);
  return module.default.server({ directory: fx.project });
}

test('the Kilo plugin sets KILO=1 in the shell environment; the OpenCode plugin registers no such hook', async (t) => {
  const kilo = await loadPlugin(t, 'kilo');
  const output = { env: { PATH: '/bin' } };
  await kilo['shell.env']({ cwd: '/' }, output);
  assert.deepEqual(output.env, { PATH: '/bin', KILO: '1' });
  await assert.doesNotReject(async () => kilo['shell.env']({}, undefined));
  assert.equal((await loadPlugin(t, 'opencode'))['shell.env'], undefined);
});
