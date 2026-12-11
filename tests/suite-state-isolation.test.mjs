// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// The suite must keep its session seals in a throwaway state root, never in the developer's own.
// No test here writes outside a temporary directory: paths are only resolved, and children run under a temp HOME and temp dir.
import './state-preload.mjs';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { access, mkdir, mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { stateRootFor } from '../lib/session-seal.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

test('a test process of the suite resolves its state root inside the temporary directory', () => {
  const root = stateRootFor(process.env, homedir());
  assert.ok(root.startsWith(join(tmpdir(), sep)), `a hook run from the suite would seal into ${root}`);
});

const PRELOAD = join(ROOT, 'tests', 'state-preload.mjs');

const exec = (args, env, cwd = ROOT) => new Promise((done) => {
  execFile(process.execPath, args, { cwd, env, maxBuffer: 16 * 1024 * 1024 },
    (error, stdout, stderr) => done({ error, stdout, stderr }));
});

async function tempHome(t) {
  const home = await mkdtemp(join(tmpdir(), 'suite-home-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  return home;
}

const bareEnv = (extra) => {
  const env = { ...process.env, ...extra };
  for (const name of ['LLM_ORCHESTRATOR_STATE', 'XDG_STATE_HOME', 'SUITE_STATE_BASE', 'NODE_TEST_CONTEXT']) {
    if (!(name in extra)) delete env[name];
  }
  return env;
};

// The invariant: no way of running the suite writes into the user's real state root. A launcher can forget a flag, a
// test file cannot forget its own import.
test('every test file imports the state preload before anything else', async () => {
  const files = (await readdir(join(ROOT, 'tests'), { recursive: true })).filter((name) => name.endsWith('.test.mjs'));
  assert.ok(files.length > 100, 'the test files were not found');
  const missing = [];
  for (const name of files) {
    const path = join(ROOT, 'tests', name);
    const specifier = relative(dirname(path), PRELOAD).split(sep).join('/');
    const wanted = `import '${specifier.startsWith('.') ? specifier : `./${specifier}`}';`;
    const first = (await readFile(path, 'utf8')).split('\n').find((line) => line.startsWith('import '));
    if (first !== wanted) missing.push(`tests/${name}: ${wanted}`);
  }
  assert.deepEqual(missing, []);
});

for (const [how, flagsOf] of [
  ['the bare `node --test` command', async () => []],
  // The flags `npm test` gives node (a preload, say), without its file list.
  ['the suite\'s node flags', async () => {
    const script = JSON.parse(await readFile(join(ROOT, 'package.json'), 'utf8')).scripts.test.split(/\s+/);
    return script.slice(script.indexOf('node') + 1).filter((word) => word !== '--test' && !word.startsWith('tests/'));
  }],
]) {
  test(`a test file run with ${how} leaves no session seal in the user's default state root`, async (t) => {
    const home = await tempHome(t);
    // schemas.test.mjs drives the gate's hooks with the default environment: it is one of the writers.
    const run = await exec([...await flagsOf(), '--test', '--test-reporter=tap', 'tests/schemas.test.mjs'], bareEnv({ HOME: home }));
    assert.equal(run.error, null, `the child run failed:\n${run.stdout}\n${run.stderr}`);
    assert.match(run.stdout, /^# pass [1-9]/m, 'the child ran no test');

    const seals = await readdir(join(home, '.local', 'state', 'portable-orchestrator', 'session-seals'), { recursive: true })
      .catch((error) => { if (error.code === 'ENOENT') return []; throw error; });
    assert.deepEqual([...new Set(seals.filter((name) => name.endsWith('.json')).map((name) => basename(name)))].sort(), [],
      'seals written to the default state root of the user running the suite');
  });
}

// What a process that imports the preload ends up with.
const report = `await import(${JSON.stringify(pathToFileURL(PRELOAD).href)}); console.log(JSON.stringify(process.env));`;
async function preloaded(env, script = report) {
  const run = await exec(['--input-type=module', '-e', script], env);
  assert.equal(run.error, null, run.stderr);
  return JSON.parse(run.stdout);
}
const exists = (path) => access(path).then(() => true, () => false);

test('each test process gets its own state root, under the one its runner made', async (t) => {
  const home = await tempHome(t);
  const base = join(home, 'base');
  await mkdir(base);
  const inherited = bareEnv({ HOME: home, SUITE_STATE_BASE: base, XDG_STATE_HOME: base });
  const [first, second] = [await preloaded(inherited), await preloaded(inherited)];
  assert.ok(first.XDG_STATE_HOME.startsWith(base + sep), first.XDG_STATE_HOME);
  assert.notEqual(first.XDG_STATE_HOME, second.XDG_STATE_HOME);
  // A sibling's root, inherited from a test process that spawned this one, is not reused either.
  const grandchild = await preloaded(bareEnv({ HOME: home, SUITE_STATE_BASE: base, XDG_STATE_HOME: first.XDG_STATE_HOME }));
  assert.notEqual(grandchild.XDG_STATE_HOME, first.XDG_STATE_HOME);
  assert.ok(!(await exists(first.XDG_STATE_HOME)), 'the process removes its root when it exits');
});

test('a temporary root a test passes on purpose is kept', async (t) => {
  const own = await tempHome(t);
  const env = await preloaded(bareEnv({ XDG_STATE_HOME: own }));
  assert.equal(env.XDG_STATE_HOME, own);
});

test('a state variable that only looks temporary is not trusted', async () => {
  const escaped = `${tmpdir()}${sep}..${sep}not-temporary`;
  assert.ok(!resolve(escaped).startsWith(join(tmpdir(), sep)));
  const env = await preloaded(bareEnv({ XDG_STATE_HOME: escaped, LLM_ORCHESTRATOR_STATE: escaped }));
  assert.equal(env.LLM_ORCHESTRATOR_STATE, undefined);
  assert.notEqual(env.XDG_STATE_HOME, escaped);
  assert.ok(resolve(env.XDG_STATE_HOME).startsWith(join(tmpdir(), sep)), env.XDG_STATE_HOME);
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  test(`a test process stopped by ${signal} removes its state root and still dies of the signal`, { skip: process.platform === 'win32' }, async (t) => {
    const home = await tempHome(t);
    const script = `${report} setInterval(() => {}, 1000); process.kill(process.pid, '${signal}');`;
    const run = await exec(['--input-type=module', '-e', script], bareEnv({ HOME: home, TMPDIR: home }));
    assert.equal(run.error?.signal, signal, run.stderr);
    assert.deepEqual(await readdir(home), []);
  });
}
