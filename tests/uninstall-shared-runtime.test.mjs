// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// A runtime used from another state root stays; a record of a project folder that is gone does not keep it.
import './state-preload.mjs';
import assert from 'node:assert/strict';
import {access, mkdir, readdir, rm, unlink} from 'node:fs/promises';
import {join} from 'node:path';
import test from 'node:test';

import {applyInstallation, planUninstall, uninstallInstallation} from '../lib/installation.mjs';
import {filesUnder, sandbox} from './install-fixture.mjs';

const exists = (path) => access(path).then(() => true, () => false);

async function twoProjects(t) {
  const box = await sandbox(t);
  const other = join(box.base, 'other');
  const otherState = join(box.base, 'other-state');
  await mkdir(other);
  await mkdir(otherState);
  return {box, other, otherState};
}

test('a runtime another state root installed stays until that state root lets it go', async (t) => {
  const {box, other, otherState} = await twoProjects(t);
  const second = box.options({project: other, stateRoot: otherState});
  await applyInstallation(box.options());
  await applyInstallation(second);
  assert.equal((await planUninstall(box.options())).changes.filter(({scope}) => scope === 'skills').length, 0);
  const kept = await uninstallInstallation(box.options());
  assert.equal(await exists(join(box.runtime, 'SKILL.md')), true);
  assert.match(kept.retained_runtime_reason, new RegExp(`another state root.*${otherState}`));
  await uninstallInstallation(second);
  assert.deepEqual(await filesUnder(box.home), []);
});

test('a runtime that was there before this state root, from an unknown owner, is kept and said so', async (t) => {
  const {box, other, otherState} = await twoProjects(t);
  await applyInstallation(box.options());
  // As an earlier release left it: no note of which state root installed it.
  for (const name of await readdir(box.runtime)) if (name.startsWith('.installed-by.')) await unlink(join(box.runtime, name));
  const second = box.options({project: other, stateRoot: otherState});
  await applyInstallation(second);
  const result = await uninstallInstallation(second);
  assert.equal(await exists(join(box.runtime, 'SKILL.md')), true);
  assert.match(result.retained_runtime_reason, /cannot tell which state root.*\.installed-by\.unknown/);
});

test('a record of a project folder that is gone does not keep the runtime', async (t) => {
  const {box, other} = await twoProjects(t);
  await applyInstallation(box.options());
  await applyInstallation(box.options({project: other}));
  await rm(other, {recursive: true});
  const result = await uninstallInstallation(box.options());
  assert.deepEqual(result.retained_shared_runtime, []);
  assert.equal(await exists(box.runtime), false);
});

test('nor does another state root whose only project folder is gone', async (t) => {
  const {box, other, otherState} = await twoProjects(t);
  await applyInstallation(box.options());
  await applyInstallation(box.options({project: other, stateRoot: otherState}));
  await rm(other, {recursive: true});
  await uninstallInstallation(box.options());
  assert.deepEqual(await filesUnder(box.home), []);
});
