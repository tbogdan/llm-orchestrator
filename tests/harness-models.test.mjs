// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
import './state-preload.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { chmod, copyFile, mkdir, mkdtemp, readFile, realpath, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { refresh as refreshMap } from '../bin/model-map.mjs';
import { resolveAlias } from '../lib/model-aliases.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const CLI = join(ROOT, 'bin', 'llm-orchestrator.mjs');
const REFRESH = join(ROOT, 'bin', 'model-map.mjs');
const PROBE = 'models discover --harness claude --probe';
const day = (ago = 0) => new Date(Date.now() - ago * 86_400_000).toISOString().slice(0, 10);

const claudeEntry = (observed = day(), version = '2.1.310') => ({
  observed_at: observed, cli_version: version,
  aliases: { haiku: 'claude-haiku-5-5', sonnet: 'claude-sonnet-5-5', opus: 'claude-opus-5-5', fable: 'claude-fable-5-2' },
});

const FAKE_CLAUDE = `#!${process.execPath}
const fs = require('node:fs');
const args = process.argv.slice(2);
if (process.env.FAKE_LOG) fs.appendFileSync(process.env.FAKE_LOG, args[0] + '\\n');
if (args[0] === '--version') { console.log((process.env.FAKE_VERSION || '2.1.310') + ' (Claude Code)'); process.exit(0); }
const alias = args[args.indexOf('--model') + 1];
console.log(JSON.stringify({ result: 'ok', modelUsage: { ['claude-' + alias + '-9']: {} } }));
`;

// What the first-party catalogs vouch for in this file; no test here reaches the network.
const PUBLIC = {
  claude: ['haiku', 'sonnet', 'opus', 'fable'].flatMap((alias) => [`claude-${alias}-9`, `claude-${alias}-5-5`, `claude-${alias}-5-2`]),
  opencode: ['big-pickle'],
  kilo: ['b/two', '~a/one-latest'],
};
const catalogResponse = (url, ids = PUBLIC) => new Response(
  url.includes('models.dev') ? JSON.stringify({ opencode: { models: Object.fromEntries(ids.opencode.map((id) => [id, {}])) } })
    : url.includes('kilo.ai') ? JSON.stringify({ data: ids.kilo.map((id) => ({ id })) })
      : ids.claude.map((id) => `| [\`${id}\`](#m) | anthropic.${id}-v1 |`).join('\n'));
// For the CLI run as a child: the same catalogs in place of `fetch`.
const FETCH_STUB = `const PUBLIC = ${JSON.stringify(PUBLIC)};
const catalogResponse = ${catalogResponse};
globalThis.fetch = async (url) => catalogResponse(String(url));
`;

const fake = async (path, body) => {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, body);
  await chmod(path, 0o755);
};
const shell = (body) => `#!/bin/sh\n${body}\n`;

async function sandbox(t, map) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'harness-models-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const [bin, project, state, home] = ['bin', 'project', 'state', 'home'].map((name) => join(root, name));
  for (const directory of [bin, project, state, home]) await mkdir(directory);
  await writeFile(join(project, 'AGENTS.md'), '# project\n');
  await fake(join(bin, 'claude'), FAKE_CLAUDE);
  const file = join(root, 'harness-models.json');
  if (map) await writeFile(file, JSON.stringify(map));
  const log = join(root, 'claude.log');
  const stub = join(root, 'fetch-stub.mjs');
  await writeFile(stub, FETCH_STUB);
  const base = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(ANTHROPIC_|CLAUDE|CODEX|OPENCODE|KILO|XDG_|GIT_)/.test(key)));
  // Only the stand-ins and the system tools are on PATH: no test here may reach a real harness.
  const env = { ...base, HOME: home, PATH: [bin, dirname(process.execPath), '/usr/bin', '/bin'].join(delimiter), LLM_ORCHESTRATOR_STATE: state, LLM_ORCHESTRATOR_MODEL_MAP: file, FAKE_LOG: log };
  // The node directory may also hold real harness binaries: every stand-in must shadow them.
  for (const name of ['codex', 'opencode', 'kilo']) await fake(join(bin, name), shell('exit 127'));
  const run = (script, args, extra = {}) => spawnSync(process.execPath, ['--import', stub, script, ...args], { cwd: project, env: { ...env, ...extra }, encoding: 'utf8' });
  const cli = (args, extra) => run(CLI, args, extra);
  const dispatch = (extra, harness = 'claude') => {
    const result = cli(['dispatch', '--task-type', 'FEATURE', '--phase', 'implementation', '--harness', harness, '--dry-run', '--json', '--project', project], extra);
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  };
  const doctor = (harness = 'claude', extra) => {
    const result = cli(['doctor', '--project', project, '--harness', harness, '--home', home], extra);
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout).flow;
  };
  const refresh = (extra) => run(REFRESH, ['--refresh', '--file', file], extra);
  const read = async () => JSON.parse(await readFile(file, 'utf8'));
  const probes = async () => (existsSync(log) ? (await readFile(log, 'utf8')).split('\n').filter((line) => line === '-p').length : 0);
  return { root, bin, project, state, home, file, env, cli, dispatch, doctor, refresh, read, probes };
}

test('resolution order: env override, then the local probe, then the committed map on the first-party provider', async (t) => {
  const s = await sandbox(t, { claude: claudeEntry() });
  const env = { PATH: s.env.PATH, LLM_ORCHESTRATOR_MODEL_MAP: s.file };
  const ask = (extra = {}) => resolveAlias('fable', { env: { ...env, ...extra }, stateRoot: s.state });
  assert.deepEqual(await ask(), { model: 'claude-fable-5-2', status: 'ok', source: 'package', observedAt: day() });
  for (const other of [{ CLAUDE_CODE_USE_BEDROCK: '1' }, { CLAUDE_CODE_USE_VERTEX: '1' }, { CLAUDE_CODE_USE_FOUNDRY: '1' }, { ANTHROPIC_BASE_URL: 'https://gateway.example' }]) {
    assert.equal((await ask(other)).model, null, JSON.stringify(other));
    assert.equal((await ask(other)).status, 'missing');
  }
  assert.equal((await ask({ LLM_ORCHESTRATOR_MODEL_MAP: 'off' })).model, null);
  assert.equal((await ask({ ANTHROPIC_DEFAULT_FABLE_MODEL: 'claude-other-9' })).model, 'claude-other-9');
  assert.equal(s.cli(PROBE.split(' ')).status, 0);
  const local = await ask();
  assert.equal(local.model, 'claude-fable-9');
  assert.equal(local.source, 'probe');
  assert.equal((await ask({ FAKE_VERSION: '2.2.0' })).source, 'package', 'a stale probe falls back to the package map');
});

test('an alias neither the committed map nor the registry has a model for stays unknown, not "runs nothing"', async (t) => {
  const entry = claudeEntry();
  entry.aliases.zeta = null; // a family no registry model carries: nothing to derive
  const s = await sandbox(t, { claude: entry });
  const answer = await resolveAlias('zeta', { env: s.env, stateRoot: s.state });
  assert.equal(answer.model, null);
  assert.notEqual(answer.status, 'ok', 'flow-gate reads ok + no model as "use opus"');
});

test('dispatch and doctor answer from the committed map with no probe', async (t) => {
  const s = await sandbox(t, { claude: claudeEntry() });
  const brief = s.dispatch();
  assert.equal(brief.dispatch.model_effective, claudeEntry().aliases[brief.dispatch.agent_model]);
  assert.ok(!brief.next.some((line) => line.includes(PROBE) || line.includes('older than')), brief.next.join('\n'));
  const flow = s.doctor();
  assert.equal(flow.model_aliases.status, 'ok');
  assert.equal(flow.model_aliases.source, 'package');
  assert.ok(!flow.notes.some((note) => note.includes('model map') || note.includes(PROBE)));
  assert.equal(await s.probes(), 0);
});

test('a map older than 28 days asks the user to update, in dispatch and doctor', async (t) => {
  const s = await sandbox(t, { claude: claudeEntry(day(40)), codex: { observed_at: day(40), cli_version: '1.0.0', models: [] }, kilo: { observed_at: day(3), models: [] } });
  const old = (lines) => lines.filter((line) => line.includes('older than 28 days'));
  const claude = old(s.dispatch().next);
  assert.equal(claude.length, 1);
  assert.match(claude[0], /ask the user[\s\S]*update the llm-orchestrator package[\s\S]*models discover --harness claude --probe[\s\S]*it spends money: a few cents/);
  assert.equal(old(s.doctor().notes).length, 1);
  const codex = old(s.dispatch({}, 'codex').next);
  assert.equal(codex.length, 1);
  assert.match(codex[0], /ask the user[\s\S]*update the llm-orchestrator package[\s\S]*--harness codex --probe[\s\S]*free/);
  assert.doesNotMatch(codex[0], /spends money/);
  assert.equal(old(s.doctor('codex').notes).length, 1);
  assert.deepEqual(old(s.dispatch({}, 'kilo').next), []);
  assert.deepEqual(old(s.doctor('kilo').notes), []);
  // An override answers without any map.
  const alias = s.dispatch().dispatch.agent_model;
  assert.deepEqual(old(s.dispatch({ [`ANTHROPIC_DEFAULT_${alias.toUpperCase()}_MODEL`]: 'claude-other-9' }).next), []);
  assert.equal(await s.probes(), 0);
});

test('a local probe older than 28 days is still used, with the same note', async (t) => {
  const s = await sandbox(t, { claude: claudeEntry() });
  assert.equal(s.cli(PROBE.split(' ')).status, 0);
  const path = join(s.state, 'claude-model-aliases.json');
  const cache = JSON.parse(await readFile(path, 'utf8'));
  cache.entries[0].probedAt = `${day(40)}T00:00:00.000Z`;
  await writeFile(path, JSON.stringify(cache));
  const brief = s.dispatch();
  assert.match(brief.dispatch.model_effective, /-9$/);
  assert.equal(brief.next.filter((line) => line.includes('older than 28 days')).length, 1);
});

test('a global claude install asks for no probe when the committed map answers', async (t) => {
  const s = await sandbox(t, { claude: claudeEntry() });
  const result = s.cli(['install', '--global', '--harness', 'claude', '--home', s.home, '--apply']);
  assert.equal(result.status, 0, result.stderr);
  assert.ok(!result.stdout.includes(PROBE));
});

const CACHE = {
  client_version: '0.1.0',
  models: [
    { slug: 'gpt-6-sol', visibility: 'list', supported_reasoning_levels: [{ effort: 'low' }, { effort: 'high' }] },
    { slug: 'gpt-reserve', visibility: 'hide', supported_reasoning_levels: [] },
    { slug: 'my-company-model', visibility: 'list', supported_reasoning_levels: [] },
    { slug: 'google_bun/gemini', visibility: 'list', supported_reasoning_levels: [] },
  ],
};

const codexStandIn = (s, version = '0.162.1') => fake(join(s.bin, 'codex'), shell(`[ "$1" = --version ] && echo "codex-cli ${version}" && exit 0\n[ "$*" = "debug models --bundled" ] && cat "${join(s.root, 'bundled.json')}"`));

async function harnesses(s) {
  await codexStandIn(s);
  await writeFile(join(s.root, 'bundled.json'), JSON.stringify(CACHE));
  await mkdir(join(s.home, '.codex'), { recursive: true });
  await writeFile(join(s.home, '.codex', 'models_cache.json'), JSON.stringify(CACHE));
  await mkdir(join(s.home, '.config', 'opencode'), { recursive: true });
  await writeFile(join(s.home, '.config', 'opencode', 'opencode.jsonc'), '{\n  // mine\n  "provider": { "opencode": { "models": { "private-model": {} } } },\n}\n');
  await rm(join(s.bin, 'opencode'));
  // Not on PATH: found in ~/.opencode/bin.
  await fake(join(s.home, '.opencode', 'bin', 'opencode'), shell('[ "$1" = --version ] && echo "opencode v2.0.10" && exit 0\n[ -f asked ] || { : > asked; exit 0; }\nprintf "opencode/big-pickle\\nopencode/private-model\\ngoogle_bun/x\\ngithub-copilot/y\\nopencode-go/z\\n"'));
  // The user's own HOME holds entitlements and custom models: the listing must not see it.
  await mkdir(join(s.home, '.config', 'kilo'), { recursive: true });
  await writeFile(join(s.home, '.config', 'kilo', 'marker'), '1');
  await fake(join(s.bin, 'kilo'), shell('[ "$1" = --version ] && echo 7.8.40 && exit 0\nprintf "kilo/b/two\\nkilo/~a/one-latest\\nkimmi/x\\nkilo/sk-abcdef\\nkilo/b/two\\n"\n[ -f "$HOME/.config/kilo/marker" ] && echo kilo/private/mine\nexit 0'));
}

test('--refresh writes only the public listings, never a custom provider or a configured model', async (t) => {
  const s = await sandbox(t);
  await harnesses(s);
  const result = s.refresh();
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, '');
  const map = await s.read();
  assert.match(map._attribution, /llm-orchestrator/);
  assert.deepEqual(map.claude, { observed_at: day(), cli_version: '2.1.310', aliases: { haiku: 'claude-haiku-9', sonnet: 'claude-sonnet-9', opus: 'claude-opus-9', fable: 'claude-fable-9' } });
  assert.deepEqual(map.codex, { observed_at: day(), cli_version: '0.162.1', models: [{ id: 'gpt-6-sol', efforts: ['low', 'high'] }] });
  assert.deepEqual(map.opencode, { observed_at: day(), cli_version: '2.0.10', models: ['opencode/big-pickle'] });
  assert.deepEqual(map.kilo, { observed_at: day(), cli_version: '7.8.40', models: ['kilo/b/two', 'kilo/~a/one-latest'] });
  assert.doesNotMatch(await readFile(s.file, 'utf8'), /google_bun|github-copilot|kimmi|private|my-company/);
  // Same content, same day: the file is not rewritten.
  const past = new Date(Date.now() - 3_600_000);
  await utimes(s.file, past, past);
  assert.equal(s.refresh().status, 0);
  assert.ok((await stat(s.file)).mtimeMs < Date.now() - 3_000_000);
});

test('--refresh probes claude only for another version or an entry older than 14 days', async (t) => {
  const s = await sandbox(t, { claude: claudeEntry(day(14)) });
  assert.equal(s.refresh().status, 0);
  assert.equal(await s.probes(), 0);
  assert.deepEqual((await s.read()).claude, claudeEntry(day(14)));
  assert.equal(s.refresh({ FAKE_VERSION: '2.2.0' }).status, 0);
  assert.equal(await s.probes(), 4);
  assert.equal((await s.read()).claude.cli_version, '2.2.0');
  await writeFile(s.file, JSON.stringify({ claude: claudeEntry(day(15)) }));
  assert.equal(s.refresh().status, 0);
  assert.equal(await s.probes(), 8);
  assert.equal((await s.read()).claude.observed_at, day());
});

test('--refresh records a [1m] answer the catalog vouches for without the suffix, and warns by alias name for a rejected one', async (t) => {
  const s = await sandbox(t);
  await fake(join(s.bin, 'claude'), `#!${process.execPath}
const args = process.argv.slice(2);
if (args[0] === '--version') { console.log('2.1.310 (Claude Code)'); process.exit(0); }
const id = { sonnet: 'claude-sonnet-4-acmecorp', opus: 'claude-opus-9[1m]', fable: 'claude-fable-9' }[args[args.indexOf('--model') + 1]];
console.log(JSON.stringify(id ? { result: 'ok', modelUsage: { [id]: {} } } : { is_error: true }));
`);
  const fetch = async (url) => catalogResponse(String(url));
  const claudeWarnings = async () => {
    const warnings = [];
    await refreshMap({ file: s.file, env: s.env, fetch, warn: (line) => warnings.push(line) });
    return warnings.filter((line) => line.startsWith('claude:'));
  };
  const probed = await claudeWarnings();
  assert.deepEqual((await s.read()).claude.aliases, { haiku: null, sonnet: null, opus: 'claude-opus-9[1m]', fable: 'claude-fable-9' });
  assert.equal(probed.length, 1, probed.join('\n'));
  assert.match(probed[0], /`sonnet`/);
  assert.doesNotMatch(probed[0], /acmecorp|claude-/);

  // A fresh entry, no probe: the suffix is still accepted, and a recorded value the catalog rejects is said.
  const entry = claudeEntry();
  Object.assign(entry.aliases, { opus: 'claude-opus-5-5[1m]', fable: 'claude-fable-4-acmecorp', haiku: null });
  await writeFile(s.file, JSON.stringify({ claude: entry }));
  const recorded = await claudeWarnings();
  assert.deepEqual((await s.read()).claude.aliases, { ...entry.aliases, fable: null });
  assert.equal(recorded.length, 1, recorded.join('\n'));
  assert.match(recorded[0], /`fable`/);
  assert.doesNotMatch(recorded[0], /acmecorp|claude-/);
});

test('--refresh takes the opencode ids from the public catalog, without the deprecated ones, and runs no listing', async (t) => {
  const previous = { claude: claudeEntry(), opencode: { observed_at: day(30), cli_version: '1.0.0', models: ['opencode/old'] } };
  const s = await sandbox(t, previous);
  const log = join(s.root, 'opencode.log');
  await fake(join(s.bin, 'opencode'), shell(`echo "$*" >> "${log}"\n[ "$1" = --version ] && echo "opencode v2.0.10" && exit 0\necho opencode/from-listing`));
  const fetch = async (url) => (String(url).includes('models.dev')
    ? new Response(JSON.stringify({ opencode: { models: { current: {}, early: { status: 'beta' }, retired: { status: 'deprecated' } } } }))
    : catalogResponse(String(url)));
  await refreshMap({ file: s.file, env: s.env, fetch, warn: () => {} });
  assert.deepEqual((await s.read()).opencode, { observed_at: day(), cli_version: '2.0.10', models: ['opencode/current', 'opencode/early'] });
  assert.equal(await readFile(log, 'utf8'), '--version\n', 'only the version is asked of the binary');
  // Without the binary there is no version to record: the entry stays.
  await rm(join(s.bin, 'opencode'));
  await writeFile(s.file, JSON.stringify(previous));
  const warnings = [];
  await refreshMap({ file: s.file, env: s.env, fetch, warn: (line) => warnings.push(line) });
  assert.deepEqual((await s.read()).opencode, previous.opencode);
  assert.ok(warnings.some((line) => /^opencode: opencode is not installed/.test(line)), warnings.join('\n'));
});

test('--refresh never probes through another provider', async (t) => {
  const s = await sandbox(t, { claude: claudeEntry(day(30)) });
  const result = s.refresh({ ANTHROPIC_BASE_URL: 'https://gateway.example' });
  assert.equal(result.status, 0);
  assert.equal(await s.probes(), 0);
  assert.match(result.stderr, /^claude: [^\n]*kept/m);
  assert.doesNotMatch(result.stderr, /gateway/);
});

test('--refresh keeps a harness that is absent or fails, with one warning line each, and still succeeds', async (t) => {
  const previous = {
    claude: claudeEntry(day(30)),
    codex: { observed_at: day(30), cli_version: '0.1.0', models: [{ id: 'gpt-5', efforts: ['low'] }] },
    opencode: { observed_at: day(30), models: ['opencode/old'] },
    kilo: { observed_at: day(30), models: ['kilo/old'] },
  };
  const s = await sandbox(t, previous);
  await fake(join(s.bin, 'claude'), shell('exit 1'));
  await fake(join(s.bin, 'kilo'), shell('[ "$1" = --version ] && echo 7.8.40 && exit 0\necho google_bun/only'));
  const result = s.refresh();
  assert.equal(result.status, 0, result.stderr);
  const map = await s.read();
  for (const harness of Object.keys(previous)) assert.deepEqual(map[harness], previous[harness], harness);
  assert.deepEqual(result.stderr.trim().split('\n').map((line) => line.split(':')[0]), ['claude', 'codex', 'opencode', 'kilo']);
});

test('--probe records the listing of codex, opencode and kilo on this machine: ids and efforts only', async (t) => {
  const s = await sandbox(t);
  await harnesses(s);
  const probe = (harness) => s.cli(['models', 'discover', '--harness', harness, '--probe']);
  for (const harness of ['codex', 'opencode', 'kilo']) assert.equal(probe(harness).status, 0, harness);
  const raw = await readFile(join(s.state, 'harness-listings.json'), 'utf8');
  const cache = JSON.parse(raw);
  assert.ok(Date.parse(cache.codex.probed_at));
  assert.equal(cache.codex.cli_version, '0.162.1');
  assert.deepEqual(cache.codex.models.map((model) => model.id), ['google_bun/gemini', 'gpt-6-sol', 'my-company-model']);
  assert.ok(cache.opencode.models.includes('google_bun/x'), 'this machine keeps what its own listing shows');
  assert.ok(cache.kilo.models.includes('kilo/private/mine'));
  assert.ok(!raw.includes('sk-abcdef'), 'nothing shaped like a key');
  await fake(join(s.bin, 'codex'), shell('exit 1'));
  assert.equal(probe('codex').status, 1);
  assert.deepEqual(JSON.parse(await readFile(join(s.state, 'harness-listings.json'), 'utf8')).codex, cache.codex);
});

const installStep = (s, harness, extra, args = ['--apply']) => {
  const result = s.cli(['install', '--global', '--harness', harness, '--home', s.home, ...args], extra);
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout).next_step ?? '';
};

test('install asks for each probe that is missing or invalid, and runs none', async (t) => {
  const s = await sandbox(t, {});
  await harnesses(s);
  const asked = (step) => [...step.matchAll(/--harness (\w+) --probe/g)].map((match) => match[1]);
  assert.deepEqual(asked(installStep(s, 'claude,codex,opencode,kilo', {}, [])), ['claude', 'codex', 'opencode', 'kilo'], 'a dry run says it too');
  const step = installStep(s, 'claude,codex,opencode,kilo');
  assert.deepEqual(asked(step), ['claude', 'codex', 'opencode', 'kilo']);
  assert.match(step, /ask the user[\s\S]*few cents[\s\S]*no model call/);
  assert.equal(await s.probes(), 0);
  assert.equal(existsSync(join(s.state, 'harness-listings.json')), false);
  for (const harness of ['codex', 'opencode', 'kilo']) assert.equal(s.cli(['models', 'discover', '--harness', harness, '--probe']).status, 0);
  assert.deepEqual(asked(installStep(s, 'codex,opencode,kilo')), []);
  // Another client version, then an old probe.
  await codexStandIn(s, '0.170.0');
  assert.deepEqual(asked(installStep(s, 'codex,kilo')), ['codex']);
  const path = join(s.state, 'harness-listings.json');
  const cache = JSON.parse(await readFile(path, 'utf8'));
  cache.kilo.probed_at = `${day(40)}T00:00:00.000Z`;
  await writeFile(path, JSON.stringify(cache));
  assert.deepEqual(asked(installStep(s, 'kilo')), ['kilo']);
  const note = s.dispatch({}, 'kilo').next.filter((line) => line.includes('older than 28 days'));
  assert.equal(note.length, 1, 'this machine\'s listing is the map in use');
});

test('install: a fresh committed entry covers only the client\'s own version, claude only first-party', async (t) => {
  const s = await sandbox(t, { claude: claudeEntry(), codex: { observed_at: day(), cli_version: '0.162.1', models: [] } });
  await harnesses(s);
  assert.equal(installStep(s, 'claude,codex'), '');
  assert.match(installStep(s, 'claude', { FAKE_VERSION: '2.2.0' }), /--harness claude --probe/);
  assert.match(installStep(s, 'claude', { ANTHROPIC_BASE_URL: 'https://gateway.example' }), /--harness claude --probe/);
  await writeFile(s.file, JSON.stringify({ claude: claudeEntry(day(40)), codex: { observed_at: day(), cli_version: '0.1.0', models: [] } }));
  const step = installStep(s, 'claude,codex');
  assert.match(step, /--harness claude --probe[\s\S]*--harness codex --probe/);
});

test('the pre-commit hook stages the refreshed map and never blocks the commit', async (t) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'hook-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')));
  const git = (...args) => spawnSync('git', ['-C', root, '-c', 'user.email=a@b', '-c', 'user.name=a', '-c', 'commit.gpgsign=false', ...args], { env, encoding: 'utf8' });
  assert.equal(git('init', '-q').status, 0);
  assert.equal(git('config', 'core.hooksPath', '.githooks').status, 0);
  for (const directory of ['.githooks', 'bin', 'models']) await mkdir(join(root, directory));
  await copyFile(join(ROOT, '.githooks', 'pre-commit'), join(root, '.githooks', 'pre-commit'));
  await chmod(join(root, '.githooks', 'pre-commit'), 0o755);
  await writeFile(join(root, 'bin', 'model-map.mjs'), "import { writeFileSync } from 'node:fs';\nwriteFileSync('models/harness-models.json', process.argv[2]);\n");
  await writeFile(join(root, 'a'), 'a');
  git('add', 'a');
  assert.equal(git('commit', '-qm', 'one').status, 0);
  assert.equal(git('show', 'HEAD:models/harness-models.json').stdout, '--refresh');
  await writeFile(join(root, 'bin', 'model-map.mjs'), 'process.exit(1);\n');
  await writeFile(join(root, 'b'), 'b');
  git('add', 'b');
  const second = git('commit', '-qm', 'two');
  assert.equal(second.status, 0, second.stderr);
  // A partial commit has its own index: a map added there would leave the real one behind.
  await writeFile(join(root, 'bin', 'model-map.mjs'), "import { writeFileSync } from 'node:fs';\nwriteFileSync('models/harness-models.json', 'newer');\n");
  git('add', 'bin');
  await writeFile(join(root, 'a'), 'changed');
  const partial = git('commit', '-qm', 'three', '--', 'a');
  assert.equal(partial.status, 0, partial.stderr);
  assert.equal(git('diff', '--cached', '--name-only', '--', 'models').stdout, '', 'no staged change would revert the map later');
  assert.ok((await stat(join(ROOT, '.githooks', 'pre-commit'))).mode & 0o100, 'the committed hook is executable');
});

// Each stand-in offers, beside a public id, a private one of the public shape.
async function leaking(t, map) {
  const s = await sandbox(t, map);
  const acme = (name) => `printf '%s\\n' ${name}`;
  await fake(join(s.bin, 'claude'), `#!${process.execPath}
const args = process.argv.slice(2);
if (args[0] === '--version') { console.log('2.1.310 (Claude Code)'); process.exit(0); }
const alias = args[args.indexOf('--model') + 1];
const id = alias === 'sonnet' ? 'claude-sonnet-4-acmecorp' : alias === 'haiku' ? 'claude-haiku-7' : 'claude-' + alias + '-9';
console.log(JSON.stringify({ result: 'ok', modelUsage: { [id]: {} } }));
`);
  // The user's cache and any other home hold a gateway's names; only the bundled catalog, asked from an empty home, does not.
  const listing = (slugs) => JSON.stringify({ models: slugs.map((slug) => ({ slug, visibility: 'list', supported_reasoning_levels: [] })) });
  await writeFile(join(s.root, 'bundled.json'), listing(['gpt-6-sol']));
  await mkdir(join(s.home, '.codex'), { recursive: true });
  await writeFile(join(s.home, '.codex', 'models_cache.json'), listing(['gpt-6-sol', 'gpt-4o-acmecorp-prod']));
  await fake(join(s.bin, 'codex'), shell(`[ "$1" = --version ] && echo "codex-cli 0.162.1" && exit 0\n[ "$*" = "debug models --bundled" ] || exit 1\nif [ -f "\${CODEX_HOME:-$HOME/.codex}/models_cache.json" ] || [ -n "$ACME_BASE_URL" ]; then cat "${join(s.home, '.codex', 'models_cache.json')}"; else cat "${join(s.root, 'bundled.json')}"; fi`));
  await fake(join(s.bin, 'opencode'), shell(`[ "$1" = --version ] && echo "opencode v2.0.10" && exit 0\n${acme('opencode/big-pickle opencode/gpt-4o-acmecorp-prod')}`));
  await fake(join(s.bin, 'kilo'), shell(`[ "$1" = --version ] && echo 7.8.40 && exit 0\n${acme('kilo/b/two kilo/acme/gpt-4o-acmecorp-prod')}\n[ -z "$ACME_BASE_URL" ] || echo kilo/~a/one-latest`));
  return s;
}

test('refresh writes no id the public catalog does not vouch for', async (t) => {
  const requests = [];
  const fetch = async (url, options = {}) => {
    requests.push({ url: String(url), options });
    return catalogResponse(String(url), { ...PUBLIC, claude: [...PUBLIC.claude, 'claude-haiku-7-5'] });
  };
  const s = await leaking(t);
  const env = { ...s.env, ACME_BASE_URL: 'https://llm.acme.example' };
  const warnings = [];
  await refreshMap({ file: s.file, env, fetch, warn: (line) => warnings.push(line) });
  const text = await readFile(s.file, 'utf8');
  assert.doesNotMatch(text, /acme/);
  const map = await s.read();
  // claude-haiku-7 is not the catalog's claude-haiku-7-5: a whole id, not a prefix.
  assert.deepEqual(map.claude.aliases, { haiku: null, sonnet: null, opus: 'claude-opus-9', fable: 'claude-fable-9' });
  assert.deepEqual(map.codex.models.map((model) => model.id), ['gpt-6-sol'], warnings.join('\n'));
  assert.deepEqual(map.opencode.models, ['opencode/big-pickle']);
  assert.deepEqual(map.kilo.models, ['kilo/b/two'], 'the kilo child gets no variable of the caller beyond the allowlist');
  assert.equal(requests.length, 3);
  for (const { options } of requests) {
    assert.ok(!options.body && (options.method ?? 'GET') === 'GET');
    assert.deepEqual(Object.keys(options.headers), ['user-agent']);
    assert.ok(options.signal, 'a timeout');
  }

  // A fresh entry is returned without a probe: what it carries is checked too.
  const entry = claudeEntry();
  entry.aliases.sonnet = 'claude-sonnet-4-acmecorp';
  await writeFile(s.file, JSON.stringify({ claude: entry }));
  await refreshMap({ file: s.file, env, fetch, warn: () => {} });
  assert.deepEqual((await s.read()).claude, { ...entry, aliases: { ...entry.aliases, sonnet: null } });

  // A silent alias carries nothing the catalog does not vouch for.
  entry.observed_at = day(30);
  await writeFile(s.file, JSON.stringify({ claude: entry }));
  await refreshMap({ file: s.file, env, fetch, warn: () => {} });
  assert.doesNotMatch(await readFile(s.file, 'utf8'), /acme/);
});

test('refresh keeps the previous entries and spends nothing when no catalog can be read', async (t) => {
  const previous = {
    claude: claudeEntry(day(30)),
    codex: { observed_at: day(30), cli_version: '0.1.0', models: [] },
    opencode: { observed_at: day(30), models: ['opencode/old'] },
    kilo: { observed_at: day(30), models: ['kilo/old'] },
  };
  const unreachable = async () => { throw new TypeError('fetch failed'); };
  const oversized = async () => new Response('x'.repeat(33 * 1024 * 1024));
  const refused = async () => new Response('no', { status: 503 });
  const empty = async (url) => catalogResponse(String(url), { claude: [], opencode: [], kilo: [] });
  for (const fetch of [unreachable, oversized, refused, empty]) {
    const s = await leaking(t, previous);
    // The bundled codex catalog needs no fetch: its stand-in is absent here.
    await fake(join(s.bin, 'codex'), shell('exit 127'));
    const warnings = [];
    await refreshMap({ file: s.file, env: s.env, fetch, warn: (line) => warnings.push(line) });
    const map = await s.read();
    for (const harness of Object.keys(previous)) assert.deepEqual(map[harness], previous[harness], harness);
    assert.equal(warnings.length, 4, warnings.join('\n'));
  }
});

test('a failed or empty claude probe is not retried for the same version within 24 hours', async (t) => {
  const s = await sandbox(t, { claude: claudeEntry(day(30)) });
  await fake(join(s.bin, 'claude'), FAKE_CLAUDE.replace("const alias", "console.log(JSON.stringify({ is_error: true })); process.exit(0);\nconst alias"));
  assert.equal(s.refresh().status, 0);
  assert.equal(await s.probes(), 4);
  const again = s.refresh();
  assert.equal(again.status, 0);
  assert.equal(await s.probes(), 4, 'not billed again');
  assert.match(again.stderr, /^claude: [^\n]*24 hours[^\n]*kept/m);
  assert.equal(s.refresh({ FAKE_VERSION: '2.2.0' }).status, 0);
  assert.equal(await s.probes(), 8, 'another version is another attempt');
  const record = join(s.state, 'model-map-probe.json');
  const failed = JSON.parse(await readFile(record, 'utf8'));
  await writeFile(record, JSON.stringify({ ...failed, failed_at: new Date(Date.now() - 25 * 3_600_000).toISOString() }));
  assert.equal(s.refresh({ FAKE_VERSION: '2.2.0' }).status, 0);
  assert.equal(await s.probes(), 12);
  // An answer the catalog vouches for nothing of is empty too.
  await fake(join(s.bin, 'claude'), FAKE_CLAUDE.replace("'-9'", "'-4-acmecorp'"));
  assert.equal(s.refresh({ FAKE_VERSION: '2.3.0' }).status, 0);
  assert.equal(s.refresh({ FAKE_VERSION: '2.3.0' }).status, 0);
  assert.equal(await s.probes(), 16);
});

test('a stale note from this machine\'s probe asks to probe again, not to update the package', async (t) => {
  const s = await sandbox(t, { claude: claudeEntry() });
  await harnesses(s);
  assert.equal(s.cli(PROBE.split(' ')).status, 0);
  assert.equal(s.cli(['models', 'discover', '--harness', 'kilo', '--probe']).status, 0);
  const age = async (name, edit) => {
    const path = join(s.state, name);
    const cache = JSON.parse(await readFile(path, 'utf8'));
    edit(cache, `${day(40)}T00:00:00.000Z`);
    await writeFile(path, JSON.stringify(cache));
  };
  await age('claude-model-aliases.json', (cache, old) => { cache.entries[0].probedAt = old; });
  await age('harness-listings.json', (cache, old) => { cache.kilo.probed_at = old; });
  for (const harness of ['claude', 'kilo']) {
    const notes = s.dispatch({}, harness).next.filter((line) => line.includes('older than 28 days'));
    assert.equal(notes.length, 1);
    assert.ok(notes[0].includes(`models discover --harness ${harness} --probe`), notes[0]);
    assert.doesNotMatch(notes[0], /update the llm-orchestrator package/);
  }
});

test('the committed map holds the public listings only', async () => {
  const map = JSON.parse(await readFile(join(ROOT, 'models', 'harness-models.json'), 'utf8'));
  assert.deepEqual(Object.keys(map), ['_attribution', 'claude', 'codex', 'opencode', 'kilo']);
  for (const harness of ['claude', 'codex', 'opencode', 'kilo']) assert.match(map[harness].observed_at, /^\d{4}-\d{2}-\d{2}$/);
  // An alias the committed table leaves null runs the registry's incumbent of its family (lib/model-families.mjs).
  for (const model of Object.values(map.claude.aliases)) if (model !== null) assert.match(model, /^claude-/);
  for (const { id } of map.codex.models) assert.match(id, /^(gpt-|codex-|o\d)[a-z0-9.-]*$/);
  for (const harness of ['opencode', 'kilo']) for (const id of map[harness].models) assert.ok(id.startsWith(`${harness}/`), id);
});
