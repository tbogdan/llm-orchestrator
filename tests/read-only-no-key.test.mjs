// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// INVARIANT: a command that only reads makes no `signal-key` in the install's state root. Only the gate's writers make it.
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { currentRequestFile } from '../lib/request-file.mjs';
import { peekSealed, sealedCopy } from '../lib/session-seal.mjs';
import { gateBench } from './fixtures/gate-bench.mjs';

const CLI = fileURLToPath(new URL('../bin/llm-orchestrator.mjs', import.meta.url));
const exists = (path) => stat(path).then(() => true, () => false);
/** Every command that only reads, with the arguments it needs to get to its answer. */
const readOnly = (project) => [
  ['doctor', '--project', project, '--harness', 'claude'], ['doctor', '--project', project, '--harness', 'codex'],
  ['todo', 'list'], ['impact', 'show'], ['report'], ['profile', 'show'], ['profile', 'show', '--global'],
  ['budget', 'status'], ['budget', 'check', '--tier', 'S'],
  ['strategy', 'list'], ['strategy', 'match', '--task-type', 'BUG_FIX', '--phase', 'implementation', '--role', 'backend-fixer', '--area', 'none'],
  ['tools', 'status'], ['tools', 'missing'], ['tools', 'check', '--harness', 'claude'],
  ['route', '--task', 'BUG_FIX', '--phase', 'implementation'], ['models', 'report', '--check'], ['render', '--harness', 'claude'],
  ['dispatch', '--task-type', 'BUG_FIX', '--phase', 'build', '--role', 'backend-fixer', '--area', 'none', '--dry-run'],
  ['install', '--project', project, '--harness', 'claude'], ['init', '--project', project, '--harness', 'claude'],
];
/** Runs each command in `cwd` and names those after which the key is there. */
async function makers(commands, { cwd, home, state, session }) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/SESSION|THREAD_ID|CLAUDE_PROJECT_DIR|XDG_STATE_HOME/.test(name)));
  const found = [];
  for (const args of commands) {
    const result = spawnSync(process.execPath, [CLI, ...args], { cwd, encoding: 'utf8', env: { ...env, HOME: home, LLM_ORCHESTRATOR_STATE: state, ...(session ? { LLM_ORCHESTRATOR_SESSION: session } : {}) } });
    assert.equal(result.status, 0, `${args.join(' ')}: ${result.stderr.slice(0, 300)}`);
    if (await exists(join(state, 'signal-key'))) found.push(args.slice(0, 2).join(' '));
    await rm(join(state, 'signal-key'), { force: true });
  }
  return found;
}

test('no read-only command makes the key, below a folder with a ledger and with a session named', async (t) => {
  const base = await mkdtemp(join(tmpdir(), 'read-only-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const [home, state] = [join(base, 'home'), join(base, 'state')];
  const project = join(home, 'app');
  await mkdir(join(project, '.git'), { recursive: true });
  await mkdir(join(project, '.orchestrator-run'));
  await mkdir(join(project, 'pkg'));
  assert.deepEqual(await makers(readOnly(project), { cwd: join(project, 'pkg'), home, state, session: 's1' }), []);
});

test('a seal whose key is gone: a look answers as before and makes no key', async (t) => {
  const s = await gateBench(t);
  await s.prompt('fix the parser of the loader');
  await s.run('start --type BUG_FIX --shards 1');
  const key = join(s.state, 'signal-key');
  assert.equal(await exists(key), true, 'control: the gate made the key');
  await rm(key);
  assert.equal(await sealedCopy({ env: s.env, home: s.home, folder: s.project, file: `${s.id}.json` }), null);
  assert.equal(await exists(key), false, 'the reader of the root lookup');
  const peeked = await peekSealed({ path: s.sessionFile, env: s.env, home: s.home, project: s.project });
  assert.deepEqual(peeked, JSON.parse(await readFile(s.sessionFile, 'utf8')), 'no seal can be checked: the file as it is');
  assert.equal(await exists(key), false, 'the peek');
  assert.equal((await currentRequestFile(s.project, s.env, { home: s.home }))?.path, s.requestFile);
  assert.deepEqual(await makers(readOnly(s.project).filter(([name]) => name === 'dispatch'), { cwd: s.project, home: s.home, state: s.state }), []);
});
