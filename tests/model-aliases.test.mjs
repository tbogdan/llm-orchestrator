// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
import './state-preload.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const CLI = fileURLToPath(new URL('../bin/llm-orchestrator.mjs', import.meta.url));
const PROBE = 'models discover --harness claude --probe';

// A stand-in `claude`: no test here may reach the real one. Each probe also reports a
// side call on a haiku model, as the real CLI does.
const FAKE = `#!${process.execPath}
const fs = require('node:fs');
const args = process.argv.slice(2);
const env = process.env;
const overrides = Object.keys(env).filter((key) => /^ANTHROPIC_DEFAULT_/.test(key));
fs.appendFileSync(env.FAKE_LOG, JSON.stringify({ args, cwd: process.cwd(), overrides }) + '\\n');
if (env.FAKE_HANG && args[0] === '--version') { process.on('SIGTERM', () => {}); setTimeout(() => process.exit(0), 20000); return; }
if (args[0] === '--version') { console.log((env.FAKE_VERSION || '2.1.310') + ' (Claude Code)'); process.exit(0); }
const alias = args[args.indexOf('--model') + 1];
if ((env.FAKE_FAIL || '').split(',').includes(alias)) { console.log(JSON.stringify({ is_error: true })); process.exit(1); }
const modelUsage = { ['claude-' + alias + '-' + (alias === 'fable' ? '5-1' : '5-5')]: {} };
if (alias !== 'haiku') modelUsage['claude-haiku-5-5'] = {};
console.log(JSON.stringify({ result: 'ok', modelUsage }));
`;

async function sandbox(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'aliases-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const [bin, project, state, home] = ['bin', 'project', 'state', 'home'].map((name) => join(root, name));
  for (const directory of [bin, project, state, home]) await mkdir(directory);
  await writeFile(join(project, 'AGENTS.md'), '# project\n');
  await writeFile(join(bin, 'claude'), FAKE);
  await chmod(join(bin, 'claude'), 0o755);
  const log = join(root, 'claude.log');
  const base = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(ANTHROPIC_|CLAUDE)/.test(key)));
  const env = { ...base, PATH: `${bin}${delimiter}${process.env.PATH}`, LLM_ORCHESTRATOR_STATE: state, LLM_ORCHESTRATOR_MODEL_MAP: 'off', FAKE_LOG: log };
  const cli = (args, extra = {}) => spawnSync(process.execPath, [CLI, ...args], { cwd: project, env: { ...env, ...extra }, encoding: 'utf8' });
  const probe = (extra) => cli(PROBE.split(' '), extra);
  const dispatch = (extra, json = true) => {
    const result = cli(['dispatch', '--task-type', 'FEATURE', '--phase', 'implementation', '--harness', 'claude', '--dry-run', '--project', project, ...(json ? ['--json'] : ['--explain'])], extra);
    assert.equal(result.status, 0, result.stderr);
    return json ? JSON.parse(result.stdout) : result.stdout;
  };
  const calls = async () => (existsSync(log) ? (await readFile(log, 'utf8')).trim().split('\n').map((line) => JSON.parse(line)) : []);
  return { root, project, state, home, cli, probe, dispatch, calls, map: join(state, 'claude-model-aliases.json') };
}

test('--probe asks each alias from a temp directory and caches the family model', async (t) => {
  const s = await sandbox(t);
  const result = s.probe({ ANTHROPIC_DEFAULT_SONNET_MODEL: 'claude-opus-5-5' });
  assert.equal(result.status, 0, result.stderr);
  const printed = JSON.parse(result.stdout);
  assert.deepEqual(JSON.parse(await readFile(s.map, 'utf8')), { entries: [printed] });
  assert.equal(printed.cliVersion, '2.1.310');
  assert.ok(Date.parse(printed.probedAt));
  assert.deepEqual(printed.aliases, { haiku: 'claude-haiku-5-5', sonnet: 'claude-sonnet-5-5', opus: 'claude-opus-5-5', fable: 'claude-fable-5-1' });
  assert.match(result.stderr, /ANTHROPIC_DEFAULT_SONNET_MODEL/);
  const probes = (await s.calls()).filter((call) => call.args[0] === '-p');
  assert.deepEqual(probes.map((call) => call.args[call.args.indexOf('--model') + 1]), ['haiku', 'sonnet', 'opus', 'fable']);
  for (const call of probes) {
    assert.notEqual(call.cwd, s.project);
    assert.deepEqual(call.overrides, [], 'the cache holds what the harness itself runs');
    assert.deepEqual(call.args.slice(4), ['--output-format', 'json', '--setting-sources', '', '--strict-mcp-config', '--tools', '', '--system-prompt', 'Reply with one word.', '--no-session-persistence']);
  }
});

test('alias probe passes --no-session-persistence, so it leaves no session folder behind', async (t) => {
  const s = await sandbox(t);
  assert.equal(s.probe().status, 0);
  const probes = (await s.calls()).filter((call) => call.args[0] === '-p');
  assert.equal(probes.length, 4);
  for (const call of probes) assert.ok(call.args.includes('--no-session-persistence'), call.args.join(' '));
});

test('--probe keeps an unavailable alias as null, writes nothing when all fail, and takes no other source', async (t) => {
  const s = await sandbox(t);
  const none = s.probe({ FAKE_FAIL: 'haiku,sonnet,opus,fable' });
  assert.equal(none.status, 1);
  assert.equal(existsSync(s.map), false);
  const some = s.probe({ FAKE_FAIL: 'fable' });
  assert.equal(some.status, 0, some.stderr);
  assert.equal(JSON.parse(some.stdout).aliases.fable, null);
  assert.equal(s.cli(['models', 'discover', '--harness', 'codex', '--probe', '--config']).status, 1);
  assert.match(s.cli(['models', 'discover', '--help']).stdout, /--probe[\s\S]*few cents/);
});

test('dispatch without a map says to probe, and probes nothing itself', async (t) => {
  const s = await sandbox(t);
  const brief = s.dispatch();
  assert.equal(brief.dispatch.model_effective, null);
  const hints = brief.next.filter((line) => line.includes(PROBE));
  assert.equal(hints.length, 1);
  assert.match(hints[0], /ask the user[\s\S]*few cents/);
  assert.deepEqual(await s.calls(), []);
});

test('dispatch names what the alias runs, and says when the routed model is not that', async (t) => {
  const s = await sandbox(t);
  assert.equal(s.probe().status, 0);
  const brief = s.dispatch();
  const { model, agent_model: alias, model_effective: effective } = brief.dispatch;
  assert.match(effective, new RegExp(`^claude-${alias}-`));
  assert.match(s.dispatch({}, false), new RegExp(`model "${alias}" and effort "[a-z]+" \\(runs ${effective} here\\)`));
  assert.ok(!brief.next.some((line) => line.includes(PROBE)));

  const key = `ANTHROPIC_DEFAULT_${alias.toUpperCase()}_MODEL`;
  const other = s.dispatch({ [key]: 'claude-other-9' });
  assert.equal(other.dispatch.model, model, 'the routed model stays');
  assert.equal(other.dispatch.model_effective, 'claude-other-9');
  assert.ok(other.next.includes(`routed model ${model} is not selectable here, claude-other-9 runs; do not switch to a bigger tier because of this`));
  const same = s.dispatch({ [key]: model });
  assert.ok(!same.next.some((line) => line.includes('not selectable')));
});

test('a map from another claude version is stale; an env override still answers', async (t) => {
  const s = await sandbox(t);
  assert.equal(s.probe().status, 0);
  const stale = s.dispatch({ FAKE_VERSION: '2.2.0' });
  assert.equal(stale.dispatch.model_effective, null);
  assert.equal(stale.next.filter((line) => line.includes('stale') && line.includes(PROBE)).length, 1);
  const key = `ANTHROPIC_DEFAULT_${stale.dispatch.agent_model.toUpperCase()}_MODEL`;
  const forced = s.dispatch({ FAKE_VERSION: '2.2.0', [key]: 'claude-other-9' });
  assert.equal(forced.dispatch.model_effective, 'claude-other-9');
  assert.ok(!forced.next.some((line) => line.includes(PROBE)));
});

test('doctor reports a missing or stale alias map with the command', async (t) => {
  const s = await sandbox(t);
  const doctor = (extra) => {
    const result = s.cli(['doctor', '--project', s.project, '--harness', 'claude', '--home', s.home], extra);
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout).flow;
  };
  const noted = (flow) => flow.notes.filter((note) => note.includes(PROBE));
  const missing = doctor();
  assert.equal(missing.model_aliases.status, 'missing');
  assert.equal(noted(missing).length, 1);
  assert.equal(s.probe().status, 0);
  const fresh = doctor();
  assert.equal(fresh.model_aliases.status, 'ok');
  assert.equal(fresh.model_aliases.aliases.opus, 'claude-opus-5-5');
  assert.deepEqual(noted(fresh), []);
  const stale = doctor({ FAKE_VERSION: '2.2.0' });
  assert.equal(stale.model_aliases.status, 'stale');
  assert.equal(noted(stale).length, 1);
});

test('a global claude install names the probe once and does not run it', async (t) => {
  const s = await sandbox(t);
  const result = s.cli(['install', '--global', '--harness', 'claude', '--home', s.home, '--apply']);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.split(PROBE).length - 1, 1);
  assert.match(JSON.parse(result.stdout).next_step, /ask the user[\s\S]*few cents/);
  assert.deepEqual(await s.calls(), []);
});

test('CLAUDE_CODE_EXECPATH is the claude that is probed and versioned, not the one on PATH', async (t) => {
  const s = await sandbox(t);
  const running = join(s.root, 'running-claude');
  await writeFile(running, FAKE.replace("env.FAKE_VERSION || '2.1.310'", "'2.1.333'"));
  await chmod(running, 0o755);
  const env = { CLAUDE_CODE_EXECPATH: running };
  assert.equal(JSON.parse(s.probe(env).stdout).cliVersion, '2.1.333');
  assert.ok(s.dispatch(env).dispatch.model_effective);
  assert.equal(s.dispatch().dispatch.model_effective, null, 'the PATH claude is another version');
});

test('a claude that ignores SIGTERM does not hold dispatch', async (t) => {
  const s = await sandbox(t);
  assert.equal(s.probe().status, 0);
  const started = Date.now();
  assert.equal(s.dispatch({ FAKE_HANG: '1' }).dispatch.model_effective, null);
  assert.ok(Date.now() - started < 12_000, `took ${Date.now() - started}ms`);
});

test('another provider environment makes the map stale; only presence and host are stored', async (t) => {
  const s = await sandbox(t);
  const env = { ANTHROPIC_BASE_URL: 'https://user:hunter2@gateway.example/v1?key=abc', ANTHROPIC_API_KEY: 'sk-secret' };
  assert.equal(s.probe(env).status, 0);
  const stored = await readFile(s.map, 'utf8');
  assert.deepEqual(JSON.parse(stored).entries[0].provider, { bedrock: false, vertex: false, foundry: false, baseUrlHost: 'gateway.example' });
  assert.doesNotMatch(stored, /hunter2|abc|sk-secret|v1/);
  assert.ok(s.dispatch(env).dispatch.model_effective);
  for (const other of [{}, { ...env, CLAUDE_CODE_USE_BEDROCK: '1' }, { ...env, CLAUDE_CODE_USE_VERTEX: '1' }, { ...env, CLAUDE_CODE_USE_FOUNDRY: '1' }, { ANTHROPIC_BASE_URL: 'https://else.example' }]) {
    const brief = s.dispatch(other);
    assert.equal(brief.dispatch.model_effective, null, JSON.stringify(other));
    assert.ok(brief.next.some((line) => line.includes('stale')));
  }
  assert.match(s.cli(['models', 'discover', '--help']).stdout, /settings file[\s\S]*not seen/);
});

test('a fresh map without a model for the alias says so and offers no probe', async (t) => {
  const s = await sandbox(t);
  const alias = s.dispatch().dispatch.agent_model;
  assert.equal(s.probe({ FAKE_FAIL: alias }).status, 0);
  const brief = s.dispatch();
  assert.equal(brief.dispatch.model_effective, null);
  assert.ok(brief.next.some((line) => line.includes(`no model for "${alias}" here`)));
  assert.ok(!brief.next.some((line) => line.includes(PROBE)));
});

test('one entry per claude version and provider: a probe does not overwrite another, and an old single entry reads', async (t) => {
  const s = await sandbox(t);
  const newer = { FAKE_VERSION: '2.1.333' };
  const gateway = { ANTHROPIC_BASE_URL: 'https://gateway.example' };
  const entries = async () => JSON.parse(await readFile(s.map, 'utf8')).entries;
  const first = JSON.parse(s.probe().stdout);
  await writeFile(s.map, JSON.stringify(first)); // the earlier single-entry file
  assert.ok(s.dispatch().dispatch.model_effective);
  for (const env of [newer, gateway]) assert.equal(s.probe(env).status, 0);
  assert.equal((await entries()).length, 3);
  for (const env of [{}, newer, gateway]) assert.ok(s.dispatch(env).dispatch.model_effective, JSON.stringify(env));
  assert.equal(s.dispatch({ FAKE_VERSION: '9.0.0' }).dispatch.model_effective, null);
  assert.equal(s.probe(newer).status, 0);
  assert.equal((await entries()).length, 3, 'the same version and provider is replaced');
});
