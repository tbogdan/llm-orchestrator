// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// Refresh rules for models/harness-models.json: claude probe gating by numeric version (B1), a probe with one
// silent alias keeps that alias (B2), a shrunken free listing keeps the previous entry and date (B3).
// Every model CLI here is a stand-in on a sandbox PATH: nothing real is called and nothing is spent.
import './state-preload.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const REFRESH = join(ROOT, 'bin', 'model-map.mjs');
const day = (ago = 0) => new Date(Date.now() - ago * 86_400_000).toISOString().slice(0, 10);

const claudeEntry = (observed = day(), version = '2.1.310') => ({
  observed_at: observed, cli_version: version,
  aliases: { haiku: 'claude-haiku-5-5', sonnet: 'claude-sonnet-5-5', opus: 'claude-opus-5-5', fable: 'claude-fable-5-2' },
});

// Answers every alias with its own id, except the alias named by FAKE_SILENT, which answers with an error.
const FAKE_CLAUDE = `#!${process.execPath}
const fs = require('node:fs');
const args = process.argv.slice(2);
if (process.env.FAKE_LOG) fs.appendFileSync(process.env.FAKE_LOG, args[0] + '\\n');
if (args[0] === '--version') { console.log((process.env.FAKE_VERSION || '2.1.310') + ' (Claude Code)'); process.exit(0); }
const alias = args[args.indexOf('--model') + 1];
if (alias === process.env.FAKE_SILENT) { console.log(JSON.stringify({ is_error: true, result: 'refused' })); process.exit(0); }
console.log(JSON.stringify({ result: 'ok', modelUsage: { ['claude-' + alias + '-9']: {} } }));
`;

// Stands in for the public catalogs: every id these tests treat as public.
const FETCH_STUB = `const ids = ['haiku', 'sonnet', 'opus', 'fable'].flatMap((alias) => ['claude-' + alias + '-9', 'claude-' + alias + '-5-5', 'claude-' + alias + '-5-2']);
const listed = ['new-a', 'new-b'];
globalThis.fetch = async (url) => new Response(
  String(url).includes('models.dev') ? JSON.stringify({ opencode: { models: Object.fromEntries(listed.map((id) => [id, {}])) } })
    : String(url).includes('kilo.ai') ? JSON.stringify({ data: listed.map((id) => ({ id })) })
      : ids.join(' '));
`;

const fake = async (path, body) => {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, body);
  await chmod(path, 0o755);
};
const shell = (body) => `#!/bin/sh\n${body}\n`;

async function sandbox(t, map) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'model-map-fixes-')));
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
  for (const name of ['codex', 'opencode', 'kilo']) await fake(join(bin, name), shell('exit 127'));
  const refresh = (extra = {}) => spawnSync(process.execPath, ['--import', stub, REFRESH, '--refresh', '--file', file], { cwd: project, env: { ...env, ...extra }, encoding: 'utf8' });
  const read = async () => JSON.parse(await readFile(file, 'utf8'));
  const probes = async () => (await readFile(log, 'utf8').catch(() => '')).split('\n').filter((line) => line === '-p').length;
  return { root, bin, home, file, refresh, read, probes };
}

// ------------------------------------------------------------------ B1: claude probe gating by numeric version

test('B1: an installed claude OLDER than the mapped version never probes and never overwrites the entry', async (t) => {
  // Fresh entry on 2.1.310; the installed 2.1.9 is older numerically (a string compare would call it newer).
  const s = await sandbox(t, { claude: claudeEntry(day(1), '2.1.310') });
  const result = s.refresh({ FAKE_VERSION: '2.1.9' });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(await s.probes(), 0, 'no probe for an older claude');
  assert.deepEqual((await s.read()).claude, claudeEntry(day(1), '2.1.310'));
});

test('B1: an installed claude OLDER than the mapped version does not probe even when the entry is older than 14 days', async (t) => {
  const s = await sandbox(t, { claude: claudeEntry(day(30), '2.1.310') });
  const result = s.refresh({ FAKE_VERSION: '2.1.9' });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(await s.probes(), 0, 'an older claude is never probed, whatever the entry age');
  assert.deepEqual((await s.read()).claude, claudeEntry(day(30), '2.1.310'), 'the old entry is kept as it was');
});

test('B1: a NEWER installed claude is compared numerically (2.10.0 is newer than 2.9.0) and is probed', async (t) => {
  const s = await sandbox(t, { claude: claudeEntry(day(1), '2.9.0') });
  const result = s.refresh({ FAKE_VERSION: '2.10.0' });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(await s.probes(), 4, 'one probe per alias for the newer claude');
  assert.equal((await s.read()).claude.cli_version, '2.10.0');
});

// ------------------------------------------------------------------ B2: a silent alias keeps its previous value

test('B2: an alias that does not answer its probe keeps its previous value instead of null', async (t) => {
  const s = await sandbox(t, { claude: claudeEntry(day(15), '2.1.310') });
  const result = s.refresh({ FAKE_VERSION: '2.2.0', FAKE_SILENT: 'opus' });
  assert.equal(result.status, 0, result.stderr);
  const claude = (await s.read()).claude;
  assert.equal(claude.cli_version, '2.2.0', 'the probe ran and was recorded');
  assert.equal(claude.aliases.haiku, 'claude-haiku-9', 'an answering alias takes the new value');
  assert.equal(claude.aliases.opus, 'claude-opus-5-5', 'the silent alias keeps the previous value, not null');
});

// ------------------------------------------------------------------ B3: a shrunken listing keeps the previous entry

const previousOf = (harness, count, observed = day(30)) => ({
  observed_at: observed,
  cli_version: '0.1.0',
  ...(harness === 'codex'
    ? { models: Array.from({ length: count }, (_, index) => ({ id: `gpt-old-${index}`, efforts: ['low'] })) }
    : { models: Array.from({ length: count }, (_, index) => `${harness}/old-${index}`) }),
});

async function listingStandIn(s, harness, ids) {
  if (harness === 'codex') {
    const bundled = join(s.root, 'bundled.json');
    await fake(join(s.bin, 'codex'), shell(`[ "$1" = --version ] && echo "codex-cli 0.162.1" && exit 0\ncat "${bundled}"`));
    const models = ids.map((slug) => ({ slug, visibility: 'list', supported_reasoning_levels: [] }));
    await writeFile(bundled, JSON.stringify({ models }));
    return;
  }
  const version = harness === 'opencode' ? 'opencode v2.0.10' : '7.8.40';
  await fake(join(s.bin, harness), shell(`[ "$1" = --version ] && echo "${version}" && exit 0\nprintf "${ids.join('\\n')}\\n"`));
}

for (const harness of ['codex', 'opencode', 'kilo']) {
  test(`B3: ${harness} listing with fewer than half the previous models keeps the previous entry and date, with one warning line`, async (t) => {
    const previous = { claude: claudeEntry(day()), [harness]: previousOf(harness, 6) };
    const s = await sandbox(t, previous);
    const ids = harness === 'codex' ? ['gpt-new-a', 'gpt-new-b'] : [`${harness}/new-a`, `${harness}/new-b`];
    await listingStandIn(s, harness, ids);
    const result = s.refresh();
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual((await s.read())[harness], previous[harness], 'entry and date kept');
    assert.match(result.stderr, new RegExp(`^${harness}: .*kept`, 'm'), 'one warning line names the harness and the kept entry');
  });

  test(`B3: ${harness} listing with exactly half the previous models is accepted (only fewer than half is refused)`, async (t) => {
    const previous = { claude: claudeEntry(day()), [harness]: previousOf(harness, 4) };
    const s = await sandbox(t, previous);
    const ids = harness === 'codex' ? ['gpt-new-a', 'gpt-new-b'] : [`${harness}/new-a`, `${harness}/new-b`];
    await listingStandIn(s, harness, ids);
    const result = s.refresh();
    assert.equal(result.status, 0, result.stderr);
    const entry = (await s.read())[harness];
    assert.equal(entry.observed_at, day(), 'a new date');
    assert.equal(entry.models.length, 2);
  });
}
