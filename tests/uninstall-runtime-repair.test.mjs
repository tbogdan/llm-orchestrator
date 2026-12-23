// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// The runtime goes when no install uses it any more, what stays is named, and `--repair` restores package files.
import './state-preload.mjs';
import assert from 'node:assert/strict';
import {access, lstat, mkdir, readFile, symlink, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import test from 'node:test';

import {parseOptions} from '../bin/cli-options.mjs';
import {applyInstallation, planInstallation, planUninstall, uninstallInstallation} from '../lib/installation.mjs';
import {filesUnder, makePackage, packageFiles, sandbox} from './install-fixture.mjs';

const exists = (path) => access(path).then(() => true, () => false);

test('the runtime is removed with the last install that uses it, and named while it stays', async (t) => {
  const box = await sandbox(t);
  const other = join(box.base, 'other');
  await mkdir(other);
  await applyInstallation(box.options());
  await applyInstallation(box.options({project: other}));
  const kept = await uninstallInstallation(box.options());
  assert.deepEqual(kept.retained_shared_runtime.sort(), Object.keys(packageFiles('1.0.0')).sort());
  assert.match(kept.retained_runtime_reason, /still used/);
  const plan = await planUninstall(box.options({project: other}));
  assert.deepEqual(plan.retained_shared_runtime, []);
  assert.equal(plan.changes.filter(({scope}) => scope === 'skills').length, 5);
  assert.equal(await exists(box.runtime), true, 'a plan removes nothing');
  const gone = await uninstallInstallation(box.options({project: other}));
  assert.deepEqual(gone.retained_shared_runtime, []);
  assert.equal(await exists(box.runtime), false);
  assert.deepEqual(await filesUnder(box.home), []);
});

test('a global install keeps the runtime a project install shares, and a partial uninstall keeps it too', async (t) => {
  const box = await sandbox(t);
  const global = box.options({global: true, project: box.home, harnesses: ['claude', 'codex']});
  await applyInstallation(global);
  await uninstallInstallation({...global, harnesses: ['codex']});
  assert.equal(await exists(join(box.runtime, 'SKILL.md')), true);
  await applyInstallation(box.options());
  await uninstallInstallation({...global, harnesses: null});
  assert.equal(await exists(join(box.runtime, 'SKILL.md')), true);
  await uninstallInstallation(box.options());
  assert.equal(await exists(box.runtime), false);
});

test('a Claude skill link to a removed runtime goes with it', async (t) => {
  const box = await sandbox(t);
  await applyInstallation(box.options());
  const link = join(box.home, '.claude', 'skills', 'orchestrate-core');
  await mkdir(join(box.home, '.claude', 'skills'), {recursive: true});
  await symlink(box.runtime, link, 'dir');
  await uninstallInstallation(box.options());
  await assert.rejects(lstat(link), {code: 'ENOENT'});
});

test('an edited runtime file is kept by uninstall and named', async (t) => {
  const box = await sandbox(t);
  await applyInstallation(box.options());
  await writeFile(join(box.runtime, 'protocol.md'), 'mine\n');
  const result = await uninstallInstallation(box.options());
  assert.deepEqual(result.retained_shared_runtime, ['protocol.md']);
  assert.ok(result.preserved.includes('skills/orchestrate-core/protocol.md'));
  assert.deepEqual(await filesUnder(box.runtime), ['protocol.md']);
});

test('install --repair keeps a .bak of each edited package file, names it and restores the file', async (t) => {
  assert.equal(parseOptions(['--project', '/p', '--repair'], 'node bin/install.mjs').repair, true);
  assert.throws(() => parseOptions(['--project', '/p', '--repair'], 'node bin/uninstall.mjs'), /Unknown option --repair/);
  const box = await sandbox(t);
  await applyInstallation(box.options());
  const command = join(box.project, '.claude', 'commands', 'task.md');
  const settings = join(box.project, '.claude', 'settings.json');
  const agents = join(box.project, 'AGENTS.md');
  const packaged = {command: await readFile(command, 'utf8'), agents: await readFile(agents, 'utf8'), settings: await readFile(settings, 'utf8')};
  await writeFile(join(box.runtime, 'protocol.md'), 'mine\n');
  await writeFile(command, 'my command\n');
  await writeFile(agents, packaged.agents.replace('<!-- ', 'my note\n<!-- ').replace(/\n(<!-- [^\n]*end)/i, '\nmine too\n$1'));
  const editedAgents = await readFile(agents, 'utf8');
  const hooks = JSON.parse(packaged.settings);
  hooks.hooks.Stop[0].hooks[0].timeout = 99;
  await writeFile(settings, JSON.stringify(hooks, null, 2));

  const blocked = await applyInstallation(box.options());
  assert.equal(blocked.applicable, false);
  assert.match(blocked.conflict_reasons.map(({reason}) => reason).join('\n'), /--repair/);

  const dry = await planInstallation(box.options({repair: true}));
  assert.equal(dry.applicable, true);
  assert.equal(await readFile(command, 'utf8'), 'my command\n', 'a dry run writes nothing');
  const result = await applyInstallation(box.options({repair: true}));
  assert.equal(result.applicable, true, JSON.stringify(result.conflict_reasons));
  const named = Object.fromEntries(result.backups.map(({file, backup}) => [file, backup]));
  assert.equal(named[command], `${command}.bak`);
  assert.equal(await readFile(`${command}.bak`, 'utf8'), 'my command\n');
  assert.equal(await readFile(command, 'utf8'), packaged.command);
  assert.equal(await readFile(join(box.runtime, 'protocol.md.bak'), 'utf8'), 'mine\n');
  assert.equal(await readFile(join(box.runtime, 'protocol.md'), 'utf8'), 'protocol 1.0.0\n');
  assert.equal(await readFile(`${settings}.bak`, 'utf8'), JSON.stringify(hooks, null, 2));
  assert.deepEqual(JSON.parse(await readFile(settings, 'utf8')), JSON.parse(packaged.settings));
  if (editedAgents !== packaged.agents) assert.equal(await readFile(`${agents}.bak`, 'utf8'), editedAgents);

  // The copy does not block what comes next, and a second edit gets its own copy.
  assert.equal((await applyInstallation(box.options())).applicable, true);
  await writeFile(join(box.runtime, 'protocol.md'), 'mine again\n');
  const source = await makePackage(join(box.base, 'v2'), packageFiles('2.0.0'));
  const again = await applyInstallation(box.options({packageRoot: source, repair: true}));
  assert.equal(again.applicable, true, JSON.stringify(again.conflict_reasons));
  assert.equal(await readFile(join(box.runtime, 'protocol.md.bak.1'), 'utf8'), 'mine again\n');
});

test('--repair does not take a file the package never wrote', async (t) => {
  const box = await sandbox(t);
  const command = join(box.project, '.claude', 'commands', 'task.md');
  await mkdir(join(box.project, '.claude', 'commands'), {recursive: true});
  await writeFile(command, 'my own command\n');
  const result = await applyInstallation(box.options({repair: true}));
  assert.equal(result.applicable, false);
  assert.equal(await readFile(command, 'utf8'), 'my own command\n');
  assert.equal(await exists(`${command}.bak`), false);
});
