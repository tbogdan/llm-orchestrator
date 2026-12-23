// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// An upgrade stopped at any write step is finished or rolled back by the next install. A child process is killed
// (SIGKILL) before its Nth write; nothing in the package is aware of it.
import './state-preload.mjs';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {readFile, utimes, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import test from 'node:test';
import {fileURLToPath, pathToFileURL} from 'node:url';

import {applyInstallation, manifestPathFor, uninstallInstallation} from '../lib/installation.mjs';
import {filesUnder, makePackage, packageFiles, sandbox} from './install-fixture.mjs';

const installer = pathToFileURL(fileURLToPath(new URL('../lib/installation.mjs', import.meta.url))).href;
const KILL = `import fsp from 'node:fs/promises';
import {syncBuiltinESMExports} from 'node:module';
const at = Number(process.env.KILL_AT);
let step = 0;
for (const name of ['open', 'rename', 'unlink', 'mkdir', 'rmdir']) {
  const real = fsp[name];
  fsp[name] = async (...args) => {
    if ((name !== 'open' || args[1] === 'wx') && ++step === at) process.kill(process.pid, 'SIGKILL');
    return real(...args);
  };
}
syncBuiltinESMExports();
`;
const RUN = `const {applyInstallation} = await import(${JSON.stringify(installer)});
const result = await applyInstallation(JSON.parse(process.env.INSTALL));
if (!result.applicable) process.exit(3);
`;

/** Version 2 changes, adds (in a new folder) and drops files; version 3 changes them again. */
const v2 = () => {
  const {['lib/a.mjs']: dropped, ...rest} = packageFiles('2.0.0');
  return {...rest, 'policies/deep/new.md': 'new in 2\n'};
};
const v3 = () => ({...packageFiles('3.0.0'), 'policies/deep/new.md': 'new in 3\n'});

async function assertInstalled(box, files) {
  assert.deepEqual((await filesUnder(box.runtime)).filter((path) => !path.startsWith('.installed-by.')), Object.keys(files).sort());
  for (const [path, content] of Object.entries(files)) assert.equal(await readFile(join(box.runtime, path), 'utf8'), content, path);
}

for (const [label, next] of [['a newer release', v3], ['the same release', v2]]) {
  test(`an upgrade killed at any write step is repaired by installing ${label}`, async (t) => {
    let steps = 0;
    for (let at = 1; ; at += 1) {
      assert.ok(at < 200, 'the upgrade ends');
      const box = await sandbox(t);
      await writeFile(join(box.base, 'kill.mjs'), KILL);
      await writeFile(join(box.base, 'run.mjs'), RUN);
      await applyInstallation(box.options());
      const second = await makePackage(join(box.base, 'v2'), v2());
      const child = spawnSync(process.execPath, ['--import', pathToFileURL(join(box.base, 'kill.mjs')).href, join(box.base, 'run.mjs')], {encoding: 'utf8', env: {PATH: process.env.PATH, KILL_AT: String(at), INSTALL: JSON.stringify(box.options({packageRoot: second}))}});
      if (child.signal !== 'SIGKILL') {
        assert.equal(child.status, 0, child.stderr);
        break;
      }
      steps = at;
      const source = await makePackage(join(box.base, 'next'), next());
      const result = await applyInstallation(box.options({packageRoot: source}));
      assert.deepEqual(result.conflicts, [], `killed at step ${at}`);
      assert.equal(result.applicable, true);
      await assertInstalled(box, next());
      const leftovers = (await filesUnder(box.base)).filter((path) => /\.(tmp|lock)$|journal/.test(path));
      assert.deepEqual(leftovers.filter((path) => path.startsWith('home') || path.startsWith('project') || /lock|journals/.test(path)), [], `killed at step ${at}`);
      const removed = await uninstallInstallation(box.options());
      assert.deepEqual(removed.preserved, [], `killed at step ${at}`);
      assert.deepEqual(await filesUnder(box.home), [], `killed at step ${at}`);
      assert.deepEqual(await filesUnder(box.project), [], `killed at step ${at}`);
    }
    assert.ok(steps > 10, `the kill reached the writes (${steps} steps)`);
  });
}

test('a lock is taken over only when its owner is gone', async (t) => {
  const box = await sandbox(t);
  await applyInstallation(box.options());
  const lock = `${manifestPathFor(box.options())}.lock`;
  await writeFile(lock, `${process.pid}\n`);
  await assert.rejects(applyInstallation(box.options()), /Installation is locked/);
  await writeFile(lock, '');
  await assert.rejects(applyInstallation(box.options()), /Installation is locked/, 'a fresh lock with no owner may still be being written');
  const old = new Date(Date.now() - 3600_000);
  await utimes(lock, old, old);
  assert.equal((await applyInstallation(box.options())).applicable, true, 'an old lock with no owner is left over');
  const gone = spawnSync(process.execPath, ['-e', '']);
  await writeFile(lock, `${gone.pid}\n`);
  assert.equal((await applyInstallation(box.options())).applicable, true);
});

test('files an older release left half-written install again without repair', async (t) => {
  const box = await sandbox(t);
  await applyInstallation(box.options());
  const source = await makePackage(join(box.base, 'v2'), packageFiles('2.0.0'));
  // What a release without a journal left when it was killed: one file already new, one temporary file.
  await writeFile(join(box.runtime, 'protocol.md'), 'protocol 2.0.0\n');
  await writeFile(join(box.runtime, 'lib', '.0f8fad5b-d9cb-469f-a165-70867728950e.tmp'), 'half');
  const result = await applyInstallation(box.options({packageRoot: source}));
  assert.deepEqual(result.conflicts, []);
  await assertInstalled(box, packageFiles('2.0.0'));
});
