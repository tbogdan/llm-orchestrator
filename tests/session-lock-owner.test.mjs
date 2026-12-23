// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// The session lock belongs to who made it: a live owner keeps it past 5 s, and a release removes only one's own.
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile, readdir, rm, utimes, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { withSessionLock } from '../lib/flow-gate.mjs';
import { gateBench } from './fixtures/gate-bench.mjs';

async function held(s, owner, ageMs) {
  const lock = `${s.sessionFile}.lock`;
  await mkdir(lock, { recursive: true });
  await writeFile(join(lock, 'owner'), `${owner}\n`);
  const at = new Date(Date.now() - ageMs);
  await utimes(lock, at, at);
  return lock;
}

test('a live owner keeps a lock 20 s old; a dead one and one far past any hook lose it', async (t) => {
  const s = await gateBench(t);
  const lock = await held(s, `${process.pid} other`, 20_000);
  await assert.rejects(withSessionLock(s.sessionFile, async () => 'ran', Date.now() + 200), /locked/);
  assert.equal(await readFile(join(lock, 'owner'), 'utf8'), `${process.pid} other\n`);
  await rm(lock, { recursive: true });
  await held(s, '999999 gone', 0);
  assert.equal(await withSessionLock(s.sessionFile, async () => 'ran', Date.now() + 200), 'ran');
  await held(s, `${process.pid} other`, 10 * 60_000);
  assert.equal(await withSessionLock(s.sessionFile, async () => 'ran', Date.now() + 200), 'ran');
  assert.deepEqual(await readdir(dirname(s.sessionFile)), [], 'nothing stays behind');
});

test('a release leaves a lock that another handler holds by now', async (t) => {
  const s = await gateBench(t);
  await mkdir(dirname(s.sessionFile), { recursive: true });
  const lock = `${s.sessionFile}.lock`;
  await withSessionLock(s.sessionFile, async () => {
    await rm(lock, { recursive: true });
    await held(s, `${process.pid} other`, 0);
  });
  assert.equal(await readFile(join(lock, 'owner'), 'utf8'), `${process.pid} other\n`);
});

test('many handlers after one dead owner never work at the same time', async (t) => {
  const s = await gateBench(t);
  await held(s, '999999 gone', 0);
  let inside = 0;
  let most = 0;
  await Promise.all(Array.from({ length: 12 }, () => withSessionLock(s.sessionFile, async () => {
    inside += 1;
    most = Math.max(most, inside);
    await new Promise((done) => setTimeout(done, 5));
    inside -= 1;
  }, Date.now() + 10_000)));
  assert.equal(most, 1);
});
