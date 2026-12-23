// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// The plan of an uninstall lists exactly the changes the apply makes, and no folder of this package is left behind, for a
// fresh install, an upgrade from a record that names no folders, and a personal skill link; a user's folder stays.
import './state-preload.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {syncBuiltinESMExports} from 'node:module';
import {mkdir, readdir, readFile, readlink, symlink, writeFile} from 'node:fs/promises';
import {dirname, join, relative} from 'node:path';
import test from 'node:test';

import {applyInstallation, manifestPathFor, planUninstall, uninstallInstallation} from '../lib/installation.mjs';
import {makePackage, packageFiles, sandbox} from './install-fixture.mjs';

const ALL = ['claude', 'codex', 'opencode', 'kilo'];

/** Every folder below `root`, relative, sorted. */
async function foldersUnder(root) {
  const found = [];
  const walk = async (current) => {
    for (const entry of await readdir(current, {withFileTypes: true})) {
      if (!entry.isDirectory()) continue;
      found.push(relative(root, join(current, entry.name)));
      await walk(join(current, entry.name));
    }
  };
  await walk(root);
  return found.sort();
}

/** Every file, link and folder below the roots, absolute, sorted. */
async function listing(...roots) {
  const found = [];
  const walk = async (current) => {
    for (const entry of await readdir(current, {withFileTypes: true})) {
      const path = join(current, entry.name);
      found.push(path);
      if (entry.isDirectory()) await walk(path);
    }
  };
  for (const root of roots) await walk(root);
  return found.sort();
}

/** Where a change of the report is on disk. */
const placeOf = (box, options) => ({scope, path}) => (scope === 'project' ? join(options.global ? box.home : box.project, path) : scope === 'skills' ? join(box.runtime, path) : path);

/** The plan equals the apply, and names exactly what goes from the home, the project and the state root's files. */
async function planMatchesDisk(box, options) {
  const plan = await planUninstall(options);
  const before = await listing(box.home, box.project, box.state);
  const applied = await uninstallInstallation(options);
  const after = new Set(await listing(box.home, box.project, box.state));
  const gone = before.filter((path) => !after.has(path));
  assert.deepEqual(plan.changes, applied.changes);
  assert.deepEqual(plan.preserved, applied.preserved);
  const named = plan.changes.map(placeOf(box, options));
  assert.equal(new Set(named).size, named.length, 'nothing is listed twice');
  assert.deepEqual(gone.filter((path) => !named.includes(path)), [], 'everything that went is in the plan');
  // Taking our text out of a file of the user's leaves the file.
  const partial = plan.changes.filter(({action}) => action === 'remove-span' || action === 'remove-hooks').map(placeOf(box, options));
  assert.deepEqual(named.filter((path) => !partial.includes(path) && !gone.includes(path)), [], 'everything the plan removes went');
  return applied;
}

/** Takes the folder records out of every runtime manifest: what an earlier release wrote. */
async function forgetFolders(state) {
  let changed = 0;
  for (const id of await readdir(join(state, 'runtime'))) {
    const path = join(state, 'runtime', id, 'runtime-manifest.json');
    const {created_directories, install_directories, install_projects, skills_root, ...old} = JSON.parse(await readFile(path, 'utf8'));
    assert.ok(created_directories && install_directories, 'control: the record named its folders');
    await writeFile(path, JSON.stringify(old));
    changed += 1;
  }
  assert.ok(changed > 0);
}

async function linkPersonalSkill(box) {
  const link = join(box.home, '.claude', 'skills', 'orchestrate-core');
  await mkdir(dirname(link), {recursive: true});
  await symlink(box.runtime, link, 'dir');
  return link;
}

const CASES = {
  'a fresh install': async () => {},
  'a record that names no folders': (box) => forgetFolders(box.state),
  'an upgrade from a record that names no folders': async (box, options) => {
    await forgetFolders(box.state);
    const next = await makePackage(join(box.base, 'v2'), packageFiles('2.0.0'));
    await applyInstallation({...options, packageRoot: next});
  },
  'a personal skill link': (box) => linkPersonalSkill(box),
};

for (const [name, prepare] of Object.entries(CASES)) {
  test(`the plan lists what the apply changes, and no package folder remains: ${name}`, async (t) => {
    const box = await sandbox(t);
    const options = box.options({harnesses: ALL});
    await mkdir(join(box.project, 'notes', 'agents'), {recursive: true});
    assert.deepEqual(await foldersUnder(box.home), [], 'control: the home starts empty');
    await applyInstallation(options);
    assert.ok((await foldersUnder(box.project)).length > 5, 'control: the install made folders');
    assert.ok((await foldersUnder(box.home)).includes('.agents/skills'), 'control: the install made the skills root');
    await prepare(box, options);
    const applied = await planMatchesDisk(box, options);
    for (const action of ['remove-directory', 'remove-note', 'remove-manifest']) assert.ok(applied.changes.some((change) => change.action === action), action);
    assert.equal(applied.changes.some(({action}) => action === 'remove-link'), name === 'a personal skill link');
    assert.deepEqual(await foldersUnder(box.project), ['notes', 'notes/agents'], 'only the folders the user made are left');
    // The home too: the skills root and its parent were made by the install; the folder of the user's own link was not.
    assert.deepEqual(await foldersUnder(box.home), name === 'a personal skill link' ? ['.claude', '.claude/skills'] : [], 'no package folder is left in the home');
  });
}

test('the plan of a global uninstall matches the disk for one harness of two, then for the other', async (t) => {
  const box = await sandbox(t);
  const global = (harnesses) => box.options({global: true, project: undefined, harnesses});
  await applyInstallation(global(['claude', 'codex']));
  const partial = await planMatchesDisk(box, global(['codex']));
  assert.equal(partial.changes.some(({action}) => action === 'remove-manifest'), false, 'the record of the other harness stays');
  const rest = await planMatchesDisk(box, global(['claude']));
  assert.equal(rest.changes.filter(({action}) => action === 'remove-manifest').length, 2);
});

test('the plan matches the disk beside user files', async (t) => {
  const box = await sandbox(t);
  await writeFile(join(box.project, 'AGENTS.md'), '# mine\n');
  await applyInstallation(box.options());
  await writeFile(join(box.project, '.claude', 'commands', 'mine.md'), 'mine\n');
  await planMatchesDisk(box, box.options());
  assert.equal(await readFile(join(box.project, 'AGENTS.md'), 'utf8'), '# mine\n');
  assert.deepEqual(await foldersUnder(box.project), ['.claude', '.claude/commands']);
});

test('the plan matches the disk when one uninstall takes two records of a project', async (t) => {
  const box = await sandbox(t);
  const other = join(box.home, '.other', 'skills');
  await applyInstallation(box.options({harnesses: ['claude']}));
  await applyInstallation(box.options({harnesses: ['codex'], skillsRoot: other}));
  const options = box.options({harnesses: null, skillsRootDefaulted: true});
  const plan = await planUninstall(options);
  const applied = await uninstallInstallation(options);
  assert.equal(applied.changes.filter(({action, path}) => action === 'remove-manifest' && path.endsWith('installation-manifest.json')).length, 2, 'control: two records');
  assert.deepEqual(plan.changes, applied.changes);
  assert.deepEqual(await foldersUnder(box.project), []);
});

test('an uninstall that fails after it removed the personal skill link puts the link and every file back', async (t) => {
  const box = await sandbox(t);
  await applyInstallation(box.options());
  const link = await linkPersonalSkill(box);
  const target = await readlink(link);
  const before = await listing(box.home, box.project, box.state);
  const manifestPath = manifestPathFor(box.options());
  const {unlink} = fs.promises;
  let linkWasGone = false;
  fs.promises.unlink = async (path) => {
    if (path !== manifestPath) return unlink(path);
    linkWasGone = !fs.existsSync(link);
    throw new Error('injected failure');
  };
  syncBuiltinESMExports();
  try {
    await assert.rejects(uninstallInstallation(box.options()), /injected failure/);
  } finally {
    fs.promises.unlink = unlink;
    syncBuiltinESMExports();
  }
  assert.ok(linkWasGone, 'control: the link was removed before the failure');
  assert.equal(await readlink(link), target);
  assert.deepEqual(await listing(box.home, box.project, box.state), before);
});

test('after an upgrade from a record that names no folders, a folder that holds a user file stays', async (t) => {
  const box = await sandbox(t);
  await applyInstallation(box.options());
  await writeFile(join(box.project, '.claude', 'commands', 'mine.md'), 'mine\n');
  await forgetFolders(box.state);
  await applyInstallation(box.options());
  await uninstallInstallation(box.options());
  assert.deepEqual(await foldersUnder(box.project), ['.claude', '.claude/commands']);
});

test('a record that names no folders keeps a skills root that is not a default one beside its parent, and a parent that holds a user file', async (t) => {
  // Custom root: only the skills root itself is this package's; the folder above it is the user's, also when empty.
  const custom = await sandbox(t);
  const skillsRoot = join(custom.home, 'work', 'skills');
  const options = custom.options({skillsRoot});
  await applyInstallation(options);
  await forgetFolders(custom.state);
  await uninstallInstallation(options);
  assert.deepEqual(await foldersUnder(custom.home), ['work']);
  // Default root: a user file beside the skills root keeps the parent.
  const box = await sandbox(t);
  await applyInstallation(box.options());
  await forgetFolders(box.state);
  await writeFile(join(box.home, '.agents', 'mine.txt'), 'mine\n');
  await planMatchesDisk(box, box.options());
  assert.deepEqual(await foldersUnder(box.home), ['.agents']);
});

test('a record that names no folders never removes a parent reached through a link', async (t) => {
  const box = await sandbox(t);
  const real = join(box.base, 'elsewhere', 'agents');
  await mkdir(real, {recursive: true});
  await symlink(real, join(box.home, '.agents'), 'dir');
  await applyInstallation(box.options());
  await forgetFolders(box.state);
  await uninstallInstallation(box.options());
  assert.equal((await fs.promises.lstat(join(box.home, '.agents'))).isSymbolicLink(), true, 'the link stays');
  assert.equal((await fs.promises.stat(real)).isDirectory(), true, 'the folder the link points at stays');
});

test('a home reached through a link: no empty folder of the package remains, for a project and a global install, with and without named folders', async (t) => {
  for (const global of [false, true]) for (const forget of [false, true]) {
    const box = await sandbox(t);
    await symlink(box.base, join(box.base, 'via'), 'dir');
    const home = join(box.base, 'via', 'home');
    const options = box.options({home, skillsRoot: join(home, '.agents', 'skills'), harnesses: ['claude', 'codex'], ...(global ? {project: undefined, global: true} : {})});
    await applyInstallation(options);
    assert.ok((await foldersUnder(box.home)).includes('.agents/skills'), 'control: the install made the skills root');
    if (forget) await forgetFolders(box.state);
    const plan = await planUninstall(options);
    const applied = await uninstallInstallation(options);
    const name = `${global ? 'global' : 'project'}, ${forget ? 'a record that names no folders' : 'a fresh record'}`;
    assert.deepEqual(applied.changes, plan.changes, `${name}: the plan is what the apply did`);
    assert.deepEqual(await foldersUnder(box.home), [], `${name}: nothing is left in the home`);
    assert.deepEqual(await foldersUnder(box.project), [], `${name}: nothing is left in the project`);
  }
});
