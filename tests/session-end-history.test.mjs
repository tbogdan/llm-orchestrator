// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// The state of an open run goes only after its history row is on disk, and a run whose row was written twice counts once.
import './state-preload.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmod, mkdir, readFile, readdir, stat, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { readHistory } from '../lib/flow-gate.mjs';
import { latestRows, ledgerRounds } from '../lib/session-signals.mjs';
import { reviewed } from './fixtures/reviewed-run.mjs';

const GATE = fileURLToPath(new URL('../lib/flow-gate.mjs', import.meta.url));
const history = (b) => join(b.ledger, 'history.jsonl');
const there = (path) => stat(path).then(() => true, () => false);
const rows = async (b) => (await readFile(history(b), 'utf8')).split('\n').filter(Boolean).map((line) => JSON.parse(line));

/** Ends the session in a process of its own that is killed at `at`: the append to the history, or the removal of the state. */
function killedEnd(b, at) {
  const [call, target] = at === 'append' ? ['open', history(b)] : ['rm', b.sessionFile];
  const script = `
    import fs from 'node:fs';
    import { syncBuiltinESMExports } from 'node:module';
    const real = fs.promises.${call};
    fs.promises.${call} = (path, ...rest) => { if (String(path) === ${JSON.stringify(target)}) process.kill(process.pid, 'SIGKILL'); return real(path, ...rest); };
    syncBuiltinESMExports();
    const { handleHook } = await import(${JSON.stringify(GATE)});
    await handleHook({ payload: ${JSON.stringify({ hook_event_name: 'SessionEnd', session_id: b.id, cwd: b.project })}, project: ${JSON.stringify(b.project)},
      env: ${JSON.stringify(b.env)}, home: ${JSON.stringify(b.home)}, now: ${Date.now() + 1000} });`;
  const run = spawnSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8', env: { PATH: process.env.PATH, HOME: b.home, ...b.env } });
  assert.equal(run.signal, 'SIGKILL', run.stderr);
}

const heldByBlock = async (b) => assert.match((await b.close()).refused ?? 'the close passed', /review verdict of this run is BLOCK|counts as BLOCK/i);

test('a SessionEnd whose history append fails keeps the run, its BLOCK and its request', async (t) => {
  const b = await reviewed(t, { message: 'rank: major\nfile:line: src/a.js:1 a name\nverdict: BLOCK' });
  const kept = await readdir(b.ledger);
  await writeFile(history(b), '');
  await chmod(history(b), 0o000);
  await b.send('SessionEnd').catch(() => {});
  assert.equal(await there(b.sessionFile), true, 'the state stays');
  assert.deepEqual(kept.filter((name) => name.startsWith('request-') || name.startsWith('prompts-')).sort(),
    (await readdir(b.ledger)).filter((name) => name.startsWith('request-') || name.startsWith('prompts-')).sort());
  await chmod(history(b), 0o600);
  await heldByBlock(b);
});

test('a SessionEnd killed before the append keeps the run and its BLOCK', async (t) => {
  const b = await reviewed(t, { message: 'rank: major\nfile:line: src/a.js:1 a name\nverdict: BLOCK' });
  killedEnd(b, 'append');
  assert.equal(await there(b.sessionFile), true, 'the state stays');
  await heldByBlock(b);
});

test('a SessionEnd killed between the append and the removal writes a second row later, and every reader counts one', async (t) => {
  const b = await reviewed(t);
  killedEnd(b, 'removal');
  assert.equal((await rows(b)).length, 1);
  assert.equal(await there(b.sessionFile), true);
  await b.send('SessionEnd');
  const written = await rows(b);
  assert.equal(written.length, 2);
  assert.equal(written[0].task_id, written[1].task_id);
  assert.deepEqual(await readHistory(b.project), [written[1]]);
});

test('a normal SessionEnd leaves one row and no state file; a linked history file stops nothing and is not followed', async (t) => {
  const b = await reviewed(t);
  await b.send('SessionEnd');
  assert.equal((await rows(b)).length, 1);
  assert.equal(await there(b.sessionFile), false);
  const linked = await reviewed(t);
  await writeFile(join(linked.base, 'elsewhere'), '');
  await symlink(join(linked.base, 'elsewhere'), history(linked));
  await linked.send('SessionEnd');
  assert.equal(await readFile(join(linked.base, 'elsewhere'), 'utf8'), '');
  assert.equal(await there(linked.sessionFile), false);
});

test('only rows of one run count once: another run, another opening and a row with no run are all kept', async (t) => {
  const row = (task_id, opened_at, rounds) => ({ task_id, opened_at, rounds });
  const list = [row('a', 1, 1), row('b', 1, 1), row('a', 2, 1), { type: 'x' }, { type: 'x' }, row('a', 1, 2)];
  assert.deepEqual(latestRows(list), list.slice(1));
  const b = await reviewed(t);
  await mkdir(b.ledger, { recursive: true });
  const now = Date.now();
  const closed = { task_id: 'run-1', opened_at: now - 5000, closed_at: now - 1000, topic: ['k1', 'k2', 'k3'], rounds: 1, implementer_starts: 1, session: 'other' };
  await writeFile(history(b), `${JSON.stringify(closed)}\n`);
  const once = await ledgerRounds({ project: b.project, topic: closed.topic, now });
  await writeFile(history(b), `${JSON.stringify(closed)}\n${JSON.stringify(closed)}\n`);
  assert.equal(await ledgerRounds({ project: b.project, topic: closed.topic, now }), once);
});
