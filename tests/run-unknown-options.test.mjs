// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// `run` refuses what it does not know instead of dropping it: a dropped `--project` acted on the wrong ledger.
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

import { parseRunArgs } from '../lib/flow-gate.mjs';
import { gateBench } from './fixtures/gate-bench.mjs';

const CLI = fileURLToPath(new URL('../bin/llm-orchestrator.mjs', import.meta.url));

test('an unknown option of run start and run close exits 2, is named, and changes nothing', async (t) => {
  const s = await gateBench(t);
  const run = (...args) => spawnSync(process.execPath, [CLI, 'run', ...args], { cwd: s.project, encoding: 'utf8', env: { PATH: process.env.PATH, HOME: s.home, ...s.env } });
  for (const [args, named] of [
    [['start', '--type', 'BUG_FIX', '--shard', '2'], /--shard\b/],
    [['start', '--light', '--type', 'BUG_FIX', '--force'], /--force/],
    [['start', '--trivial', 'typo', '--why=x'], /--why/],
    [['close', '--force'], /--force/],
    [['close', 'now'], /now/],
    [['start', '--type', 'BUG_FIX', '--project', '/elsewhere'], /--project.*directory/s],
    [['close', '--project', '/elsewhere'], /--project.*directory/s],
  ]) {
    const result = run(...args);
    assert.equal(result.status, 2, args.join(' '));
    assert.match(result.stderr, named, args.join(' '));
    assert.equal(result.stdout, '');
    assert.equal(parseRunArgs(args), null, `the gate opens nothing for ${args.join(' ')}`);
  }
  assert.deepEqual((await readdir(s.project)).filter((name) => name !== '.git'), []);
  assert.equal(run('start', '--type', 'BUG_FIX', '--shards', '2').status, 0);
  assert.equal(run('close').status, 0);
});

test('a value that starts with a dash is a value, not an option', () => {
  assert.equal(parseRunArgs(['start', '--trivial', '-- a typo']).reason, '-- a typo');
  assert.equal(parseRunArgs(['start', '--type', 'OPS', '--shards', '1', '--pre', '--rollback', 'v0 up']), null);
  assert.equal(parseRunArgs(['start', '--type', 'OPS', '--shards', '1', '--pre', 'v1 up', '--rollback', 'v0 up']).pre, 'v1 up');
});
