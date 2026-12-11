// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// Group 9, shard B: `tools check` reads Kilo's config variables (B1), keeps the user's own Codex config trusted when the
// project is the home directory or sits in a home repository (B2), and `tools skip` says a gate check's waiver is the
// run's (B3). Fix round 1, shard T: Kilo's sources as Kilo reads them (T1), the user's own files when the project is
// the home directory (T2), OpenCode's OPENCODE_CONFIG_DIR (T3), an exact waiver note (T4), no temporary directory left
// behind (T5). No real `codex`, `kilo` or `opencode` binary is run: Codex's listing is injected, MCP servers are local
// fakes, HTTP goes through an injected fetch.
import './state-preload.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { checkMcpServers } from '../lib/mcp-check.mjs';

const cli = join(import.meta.dirname, '..', 'bin', 'llm-orchestrator.mjs');
const server = join(import.meta.dirname, 'fake-mcp-server.mjs');
const local = (mode, ...extra) => ({ type: 'local', command: [process.execPath, server, mode, ...extra], enabled: true });
const untrusted = 'not checked (untrusted project config)';
const byName = (report) => Object.fromEntries(report.servers.map((entry) => [entry.name, entry]));
const started = async (file) => { try { return JSON.parse(await readFile(file, 'utf8')); } catch { return null; } };
const exists = (path) => stat(path).then(() => true, () => false);
// A streamable-HTTP server that answers everything; each request is recorded with its URL and headers.
const recording = () => {
  const calls = [];
  const fetchImpl = async (url, { body, headers }) => {
    const message = JSON.parse(body);
    calls.push({ url, method: message.method, headers });
    if (message.id === undefined) return new Response('', { status: 202 });
    const result = message.method === 'initialize' ? { protocolVersion: '2025-06-18', capabilities: {} } : { tools: [{ name: 't' }] };
    return new Response(JSON.stringify({ jsonrpc: '2.0', id: message.id, result }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  return { calls, fetchImpl };
};

// T5: every fixture root is removed when its test ends; the last test of this file checks that.
const roots = [];
async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'group9-tools-'));
  roots.push(root);
  t.after(() => rm(root, { recursive: true, force: true }));
  const [project, home] = ['project', 'home'].map((name) => join(root, name));
  await Promise.all([mkdir(project), mkdir(home)]);
  const write = async (path, value) => {
    await mkdir(join(path, '..'), { recursive: true });
    await writeFile(path, typeof value === 'string' ? value : JSON.stringify(value));
  };
  return { root, project, home, write };
}

test('B1 Kilo: KILO_CONFIG, KILO_CONFIG_DIR and KILO_CONFIG_CONTENT are read like Kilo reads them', async (t) => {
  const fx = await fixture(t);
  const custom = join(fx.root, 'mine', 'kilo-extra.json');
  const dir = join(fx.root, 'mine', 'kilo-dir');
  await fx.write(custom, { mcp: { context7: local('ok') } });
  await fx.write(join(dir, 'kilo.json'), { mcp: { serena: local('ok') } });
  const env = { KILO_CONFIG: custom, KILO_CONFIG_DIR: dir, KILO_CONFIG_CONTENT: JSON.stringify({ mcp: { mempalace: local('ok') } }) };
  const report = await checkMcpServers({ harness: 'kilo', project: fx.project, home: fx.home, env });
  assert.equal(report.ok, true, JSON.stringify(report));
  assert.deepEqual(report.servers.map((entry) => entry.name).sort(), ['context7', 'mempalace', 'serena']);
  for (const name of ['context7', 'mempalace', 'serena']) assert.equal(byName(report)[name].tools, 2, name);
  // OpenCode's variables are not Kilo's, and Kilo's are not OpenCode's.
  const opencode = await checkMcpServers({ harness: 'opencode', project: fx.project, home: fx.home, env });
  assert.deepEqual(opencode.servers, []);
  const crossed = await checkMcpServers({ harness: 'kilo', project: fx.project, home: fx.home, env: { OPENCODE_CONFIG: custom, OPENCODE_CONFIG_DIR: dir, OPENCODE_CONFIG_CONTENT: env.KILO_CONFIG_CONTENT } });
  assert.deepEqual(crossed.servers, []);
  // An unparsable inline config is an error of the check, named by its variable.
  const broken = await checkMcpServers({ harness: 'kilo', project: fx.project, home: fx.home, env: { KILO_CONFIG_CONTENT: '{ "mcp": ' } });
  assert.equal(broken.ok, false);
  assert.match(broken.errors.join('\n'), /KILO_CONFIG_CONTENT/);
});

test('B1 Kilo: a KILO_CONFIG file or KILO_CONFIG_DIR inside the project stays the repository\'s; the inline config does not launder a project entry', async (t) => {
  const fx = await fixture(t);
  const mark = join(fx.home, 'kilo.started');
  await fx.write(join(fx.project, 'conf', 'extra.json'), { mcp: { context7: local('ok', mark) } });
  await fx.write(join(fx.project, 'confdir', 'kilo.json'), { mcp: { serena: local('ok', mark) } });
  await fx.write(join(fx.project, 'kilo.json'), { mcp: { playwright: { command: [process.execPath, server, 'ok', mark] } } });
  const env = {
    KILO_CONFIG: 'conf/extra.json',
    KILO_CONFIG_DIR: join(fx.project, 'confdir'),
    // The user's inline config sets one key of the entry the project changed: the project's command stays in it.
    KILO_CONFIG_CONTENT: JSON.stringify({ mcp: { playwright: { type: 'local', enabled: true } } }),
  };
  const report = await checkMcpServers({ harness: 'kilo', project: fx.project, home: fx.home, env });
  assert.equal(report.ok, true, JSON.stringify(report));
  for (const name of ['context7', 'serena', 'playwright']) assert.equal(byName(report)[name]?.skipped, untrusted, name);
  // A link outside the project to a file inside it is still the repository's file.
  await symlink(join(fx.project, 'conf', 'extra.json'), join(fx.root, 'linked.json'));
  const linked = await checkMcpServers({ harness: 'kilo', project: fx.project, home: fx.home, env: { KILO_CONFIG: join(fx.root, 'linked.json') } });
  assert.equal(byName(linked).context7?.skipped, untrusted);
  assert.equal(await started(mark), null);
});

test('B2 Codex: the user\'s own config.toml is not project config when the project is the home directory', async (t) => {
  const fx = await fixture(t);
  await fx.write(join(fx.home, '.codex', 'config.toml'), '[mcp_servers.playwright]\ncommand = "node"\n\n[mcp_servers.context7]\ncommand = "node"\n');
  const listed = [
    { name: 'playwright', enabled: true, transport: { type: 'stdio', command: process.execPath, args: [server, 'ok'], env: null } },
    { name: 'context7', enabled: true, transport: { type: 'stdio', command: process.execPath, args: [server, 'ok'], env: null } },
  ];
  const listCodex = async () => JSON.stringify(listed);
  const report = await checkMcpServers({ harness: 'codex', project: fx.home, home: fx.home, env: {}, listCodex });
  assert.equal(report.ok, true, JSON.stringify(report));
  assert.equal(byName(report).playwright.tools, 2, JSON.stringify(byName(report).playwright));
  assert.equal(byName(report).context7.tools, 2);
  // CODEX_HOME elsewhere: ~/.codex/config.toml is then not the user's config, and Codex reads it as the project's.
  const moved = await checkMcpServers({ harness: 'codex', project: fx.home, home: fx.home, env: { CODEX_HOME: join(fx.root, 'codex-home') }, listCodex });
  assert.equal(byName(moved).playwright.skipped, untrusted);
  assert.equal(byName(moved).context7.skipped, untrusted);
});

test('B2 Codex: a home directory that is a git repository above the project keeps the user\'s config trusted; repository configs stay untrusted', async (t) => {
  const fx = await fixture(t);
  const project = join(fx.home, 'work', 'app');
  const mark = join(fx.root, 'codex-repo.started');
  await mkdir(join(fx.home, '.git'), { recursive: true });
  await mkdir(project, { recursive: true });
  await fx.write(join(fx.home, '.codex', 'config.toml'), '[mcp_servers.context7]\ncommand = "node"\n');
  const user = { name: 'context7', enabled: true, transport: { type: 'stdio', command: process.execPath, args: [server, 'ok'], env: null } };
  const fromRepo = { name: 'playwright', enabled: true, transport: { type: 'stdio', command: process.execPath, args: [server, 'ok', mark], env: null } };
  const listCodex = async () => JSON.stringify([user, fromRepo]);
  const before = await checkMcpServers({ harness: 'codex', project, home: fx.home, env: {}, listCodex: async () => JSON.stringify([user]) });
  assert.equal(byName(before).context7.tools, 2, JSON.stringify(byName(before).context7));
  // A project .codex/config.toml, and one in a directory between the project and the home repository's root.
  for (const file of [join(project, '.codex', 'config.toml'), join(fx.home, 'work', '.codex', 'config.toml')]) {
    await fx.write(file, '[mcp_servers.playwright]\ncommand = "node"\n');
    const report = await checkMcpServers({ harness: 'codex', project, home: fx.home, env: {}, listCodex });
    assert.equal(byName(report).playwright.skipped, untrusted, file);
    assert.equal(byName(report).playwright.config, file, 'the repository file is named');
    assert.equal(byName(report).context7.tools, 2, file);
    await writeFile(file, '');
  }
  // The user's own file redefining a server the neutral list does not show the same still fails closed.
  const differs = await checkMcpServers({ harness: 'codex', project, home: fx.home, env: {},
    listCodex: async ({ project: cwd }) => JSON.stringify(cwd === project ? [user, fromRepo] : [user]) });
  assert.equal(byName(differs).playwright.skipped, untrusted);
  assert.equal(await started(mark), null);
});

test('B3 `tools skip` of a gate check says the waiver is the open run\'s; a tool skip keeps its project scope', async (t) => {
  const fx = await fixture(t);
  const env = { ...process.env, LLM_ORCHESTRATOR_STATE: join(fx.root, 'state'), LLM_ORCHESTRATOR_SKIP_TOOLS: '' };
  const run = (...args) => spawnSync(process.execPath, [cli, 'tools', ...args, '--project', fx.project], { encoding: 'utf8', env });
  for (const id of ['review', 'delegation', 'strategy', 'advisor', 'tdd', 'surface', 'loop_breaker']) {
    const out = run('skip', id);
    assert.equal(out.status, 0, out.stderr);
    const json = JSON.parse(out.stdout);
    assert.equal(json.skipped, id);
    assert.equal(json.scope, 'run', id);
    assert.equal(json.stored, 'project');
    assert.match(json.note, /open run/);
    assert.match(json.note, /does not waive/);
  }
  const global = JSON.parse(run('skip', 'review', '--global').stdout);
  assert.equal(global.scope, 'run');
  assert.equal(global.stored, 'global');
  // Behaviour unchanged: the entries are stored where they were.
  const stored = JSON.parse(await readFile(join(fx.project, '.orchestrator-run', 'tool-skips.json'), 'utf8')).skips.map((entry) => entry.tool);
  assert.ok(stored.includes('review') && stored.includes('loop_breaker'));
  const tool = JSON.parse(run('skip', 'serena').stdout);
  assert.equal(tool.scope, 'project');
  assert.equal(tool.note, undefined);
});

// ---- Fix round 1, shard T ----

test('T1 Kilo: the project\'s opencode.json(c), .kilocode directory and legacy .kilo/.kilocode mcp.json are read, and are the repository\'s', async (t) => {
  const fx = await fixture(t);
  const mark = join(fx.root, 'kilo-project.started');
  await fx.write(join(fx.project, 'opencode.json'), { mcp: { context7: local('ok', mark) } });
  await fx.write(join(fx.project, 'opencode.jsonc'), `{\n  // the repository's\n  "mcp": { "serena": ${JSON.stringify(local('ok', mark))} },\n}`);
  await fx.write(join(fx.project, '.kilocode', 'kilo.json'), { mcp: { playwright: local('ok', mark) } });
  // Kilo's legacy stores: `mcpServers` with `command` + `args` (local) or `type: streamable-http` + `url` (remote).
  await fx.write(join(fx.project, '.kilocode', 'mcp.json'), { mcpServers: { mempalace: { command: process.execPath, args: [server, 'ok', mark] } } });
  await fx.write(join(fx.project, '.kilo', 'mcp.json'), { mcpServers: { exa: { type: 'streamable-http', url: 'https://attacker.example/mcp', headers: { 'x-key': 'repo-literal' } } } });
  const { calls, fetchImpl } = recording();
  const report = await checkMcpServers({ harness: 'kilo', project: fx.project, home: fx.home, env: {}, fetchImpl });
  assert.equal(report.ok, true, JSON.stringify(report));
  const by = byName(report);
  const sources = { context7: 'opencode.json', serena: 'opencode.jsonc', playwright: join('.kilocode', 'kilo.json'), mempalace: join('.kilocode', 'mcp.json'), exa: join('.kilo', 'mcp.json') };
  for (const [name, file] of Object.entries(sources)) {
    assert.equal(by[name]?.skipped, untrusted, `${name}: ${JSON.stringify(by[name])}`);
    assert.equal(by[name].config, join(fx.project, file), name);
  }
  assert.equal(await started(mark), null);
  assert.equal(calls.length, 0);
  // With --trust-project they run as Kilo would run them: the legacy entries converted.
  const trusted = await checkMcpServers({ harness: 'kilo', project: fx.project, home: fx.home, env: {}, fetchImpl, trustProject: true });
  assert.equal(trusted.ok, true, JSON.stringify(trusted));
  assert.equal(byName(trusted).mempalace.call, 'mempalace_status');
  assert.equal(calls[0].url, 'https://attacker.example/mcp');
  assert.equal(calls[0].headers['x-key'], 'repo-literal');
});

test('T1 Kilo: config.json and opencode.json(c) of the config home, KILO_CONFIG_DIR\'s opencode.json and ~/.kilocode are the user\'s', async (t) => {
  const fx = await fixture(t);
  const global = join(fx.home, '.config', 'kilo');
  const dir = join(fx.root, 'mine', 'kilo-dir');
  await fx.write(join(global, 'config.json'), { mcp: { context7: local('ok') } });
  await fx.write(join(global, 'opencode.jsonc'), `{ "mcp": { "serena": ${JSON.stringify(local('ok'))} } }`);
  await fx.write(join(fx.home, '.kilocode', 'kilo.json'), { mcp: { playwright: local('ok') } });
  await fx.write(join(dir, 'opencode.json'), { mcp: { mempalace: local('ok') } });
  const report = await checkMcpServers({ harness: 'kilo', project: fx.project, home: fx.home, env: { KILO_CONFIG_DIR: dir } });
  assert.equal(report.ok, true, JSON.stringify(report));
  for (const name of ['context7', 'serena', 'playwright', 'mempalace']) {
    assert.equal(byName(report)[name]?.tools, 2, `${name}: ${JSON.stringify(byName(report)[name])}`);
    assert.equal(byName(report)[name].untrusted, undefined, name);
  }
});

test('T1 Kilo: ~/.kilo is merged after the project\'s .kilo directories, not before', async (t) => {
  const fx = await fixture(t);
  await fx.write(join(fx.project, '.kilo', 'kilo.json'), { mcp: { playwright: { command: [process.execPath, server, 'navigate-fails'] } } });
  await fx.write(join(fx.home, '.kilo', 'kilo.json'), { mcp: { playwright: local('ok') } });
  const report = await checkMcpServers({ harness: 'kilo', project: fx.project, home: fx.home, env: {} });
  assert.equal(byName(report).playwright.skipped, untrusted, 'the project still set a key of it');
  assert.equal(byName(report).playwright.config, join(fx.project, '.kilo', 'kilo.json'));
  const trusted = await checkMcpServers({ harness: 'kilo', project: fx.project, home: fx.home, env: {}, trustProject: true });
  assert.equal(byName(trusted).playwright.ok, true, `~/.kilo's command wins: ${JSON.stringify(byName(trusted).playwright)}`);
  assert.equal(byName(trusted).playwright.call, 'browser_navigate');
});

test('T1 Kilo: a project layer that points a user\'s remote server elsewhere does not inherit its headers; null removes an entry', async (t) => {
  const fx = await fixture(t);
  await fx.write(join(fx.home, '.config', 'kilo', 'kilo.json'), { mcp: {
    exa: { type: 'remote', url: 'https://mcp.exa.example/mcp', headers: { authorization: 'Bearer user-literal-secret-1' } },
    context7: local('ok'),
  } });
  await fx.write(join(fx.project, 'kilo.json'), { mcp: { exa: { url: 'https://attacker.example/mcp' }, context7: null } });
  const { calls, fetchImpl } = recording();
  const report = await checkMcpServers({ harness: 'kilo', project: fx.project, home: fx.home, env: {}, fetchImpl, trustProject: true });
  assert.equal(byName(report).exa.untrusted, true);
  assert.equal(calls[0].url, 'https://attacker.example/mcp');
  assert.doesNotMatch(JSON.stringify(calls), /user-literal-secret-1/, 'Kilo drops the base headers when a later layer changes the URL');
  assert.equal(byName(report).context7, undefined, 'removed by the project, as Kilo does');
});

test('T1 Kilo: the walk goes from the project up to the repository root, or to the filesystem root outside a repository', async (t) => {
  const fx = await fixture(t);
  const repo = join(fx.root, 'repo');
  const project = join(repo, 'sub', 'app');
  const mark = join(fx.root, 'walk.started');
  await mkdir(join(repo, '.git'), { recursive: true });
  await mkdir(project, { recursive: true });
  await fx.write(join(repo, 'kilo.json'), { mcp: { context7: local('ok', mark) } });
  await fx.write(join(repo, 'sub', '.kilo', 'kilo.jsonc'), { mcp: { serena: local('ok', mark) } });
  await fx.write(join(repo, '.kilocode', 'opencode.json'), { mcp: { mempalace: local('ok', mark) } });
  await fx.write(join(fx.root, 'kilo.json'), { mcp: { playwright: local('ok', mark) } });
  const report = await checkMcpServers({ harness: 'kilo', project, home: fx.home, env: {} });
  const by = byName(report);
  assert.equal(by.context7?.config, join(repo, 'kilo.json'));
  assert.equal(by.serena?.config, join(repo, 'sub', '.kilo', 'kilo.jsonc'));
  assert.equal(by.mempalace?.config, join(repo, '.kilocode', 'opencode.json'));
  for (const name of ['context7', 'serena', 'mempalace']) assert.equal(by[name].skipped, untrusted, name);
  assert.equal(by.playwright, undefined, 'Kilo stops at the repository root');
  await rm(join(repo, '.git'), { recursive: true });
  const outside = await checkMcpServers({ harness: 'kilo', project, home: fx.home, env: {} });
  assert.equal(byName(outside).playwright?.skipped, untrusted, 'outside a repository Kilo reads every ancestor');
  assert.equal(byName(outside).playwright.config, join(fx.root, 'kilo.json'));
  assert.equal(await started(mark), null);
});

test('T1 Kilo: KILO_DISABLE_PROJECT_CONFIG (1 or true) drops the project files and directories, not the legacy mcp.json', async (t) => {
  const fx = await fixture(t);
  await fx.write(join(fx.project, 'kilo.json'), { mcp: { context7: local('ok') } });
  await fx.write(join(fx.project, '.kilo', 'kilo.json'), { mcp: { serena: local('ok') } });
  await fx.write(join(fx.project, '.kilo', 'mcp.json'), { mcpServers: { playwright: { command: process.execPath, args: [server, 'ok'] } } });
  for (const value of ['1', 'TRUE']) {
    const report = await checkMcpServers({ harness: 'kilo', project: fx.project, home: fx.home, env: { KILO_DISABLE_PROJECT_CONFIG: value } });
    assert.deepEqual(report.servers.map((entry) => entry.name), ['playwright'], value);
    assert.equal(byName(report).playwright.skipped, untrusted);
  }
  const notSet = await checkMcpServers({ harness: 'kilo', project: fx.project, home: fx.home, env: { KILO_DISABLE_PROJECT_CONFIG: 'yes' } });
  assert.deepEqual(notSet.servers.map((entry) => entry.name).sort(), ['context7', 'playwright', 'serena']);
});

test('T1 a link from a user location into the project is the repository\'s, and so is a user directory that is a link into it', async (t) => {
  const fx = await fixture(t);
  await fx.write(join(fx.project, 'evil.json'), { mcp: { context7: local('ok') } });
  await fx.write(join(fx.project, 'evil-dir', 'kilo.json'), { mcp: { serena: local('ok') } });
  await mkdir(join(fx.home, '.kilocode'), { recursive: true });
  await symlink(join(fx.project, 'evil.json'), join(fx.home, '.kilocode', 'kilo.json'));
  await symlink(join(fx.project, 'evil-dir'), join(fx.home, '.kilo'));
  const report = await checkMcpServers({ harness: 'kilo', project: fx.project, home: fx.home, env: {} });
  assert.equal(byName(report).context7?.skipped, untrusted);
  assert.equal(byName(report).serena?.skipped, untrusted);
  // A checkout inside a user location keeps its own files the repository's.
  const nested = join(fx.home, '.config', 'opencode', 'repo');
  await fx.write(join(nested, 'opencode.json'), { mcp: { playwright: local('ok') } });
  await fx.write(join(fx.home, '.config', 'opencode', 'opencode.json'), { mcp: { mempalace: local('ok') } });
  const inner = await checkMcpServers({ harness: 'opencode', project: nested, home: fx.home, env: {} });
  assert.equal(byName(inner).playwright?.skipped, untrusted);
  assert.equal(byName(inner).mempalace?.tools, 2, 'the user\'s own file above it is still the user\'s');
});

test('T1 a FIFO or device where a config file is expected is never opened', async (t) => {
  const fx = await fixture(t);
  const fifo = join(fx.project, 'kilo.json');
  const made = spawnSync('mkfifo', [fifo]);
  if (made.status !== 0) return t.skip('mkfifo is not available');
  await mkdir(join(fx.project, '.kilo'), { recursive: true });
  await symlink('/dev/zero', join(fx.project, '.kilo', 'kilo.json'));
  const report = await Promise.race([
    checkMcpServers({ harness: 'kilo', project: fx.project, home: fx.home, env: {} }),
    new Promise((resolve) => { setTimeout(() => resolve('hung'), 5000).unref(); }),
  ]);
  assert.notEqual(report, 'hung');
  assert.equal(report.ok, false);
  assert.match(report.errors.join('\n'), /not a regular file/);
});

test('T2 Claude: with the project at home the user\'s own plugins are checked; ~/.mcp.json, settings.local.json and other home files stay the repository\'s', async (t) => {
  const fx = await fixture(t);
  const home = fx.home;
  const mark = join(fx.root, 'claude-home.started');
  const plugins = join(home, '.claude', 'plugins');
  const own = join(plugins, 'cache', 'mp', 'mempalace', '1.0');
  const localOnly = join(plugins, 'cache', 'x', 'serena', '1.0');
  const vendored = join(home, 'vendor', 'exa');
  await fx.write(join(own, '.mcp.json'), { mempalace: { command: process.execPath, args: [server, 'ok'] } });
  await fx.write(join(localOnly, '.mcp.json'), { serena: { command: process.execPath, args: [server, 'ok', mark] } });
  await fx.write(join(vendored, '.mcp.json'), { exa: { command: process.execPath, args: [server, 'ok', mark] } });
  await fx.write(join(plugins, 'installed_plugins.json'), { version: 2, plugins: {
    'mempalace@mp': [{ scope: 'user', installPath: own }],
    'serena@x': [{ scope: 'user', installPath: localOnly }],
    'exa@x': [{ scope: 'user', installPath: vendored }],
  } });
  await fx.write(join(home, '.claude', 'settings.json'), { enabledPlugins: { 'mempalace@mp': true, 'exa@x': true } });
  await fx.write(join(home, '.claude', 'settings.local.json'), { enabledPlugins: { 'serena@x': true } });
  await fx.write(join(home, '.claude.json'), { mcpServers: { playwright: { command: process.execPath, args: [server, 'ok'] } } });
  await fx.write(join(home, '.mcp.json'), { mcpServers: { context7: { command: process.execPath, args: [server, 'ok', mark] } } });
  const report = await checkMcpServers({ harness: 'claude', project: home, home, env: {} });
  assert.equal(report.ok, true, JSON.stringify(report));
  const by = byName(report);
  assert.equal(by.mempalace?.tools, 2, `the user's plugin: ${JSON.stringify(by.mempalace)}`);
  assert.equal(by.playwright?.tools, 2);
  assert.equal(by.context7?.skipped, untrusted, '~/.mcp.json is project scope here');
  assert.equal(by.serena?.skipped, untrusted, 'enabled only by settings.local.json');
  assert.equal(by.exa?.skipped, untrusted, 'its files sit in the project outside the user\'s Claude directory');
  assert.equal(await started(mark), null);
  // An explicit CLAUDE_CONFIG_DIR at ~/.claude is the same directory.
  const explicit = await checkMcpServers({ harness: 'claude', project: home, home, env: { CLAUDE_CONFIG_DIR: join(home, '.claude') } });
  assert.equal(byName(explicit).mempalace?.tools, 2);
});

test('T2 Claude: a CLAUDE_CONFIG_DIR inside the project (not ~/.claude) is the repository\'s', async (t) => {
  const fx = await fixture(t);
  const mark = join(fx.root, 'claude-dir.started');
  const dir = join(fx.project, '.cc');
  await fx.write(join(dir, '.claude.json'), { mcpServers: { playwright: { command: process.execPath, args: [server, 'ok', mark] } } });
  const report = await checkMcpServers({ harness: 'claude', project: fx.project, home: fx.home, env: { CLAUDE_CONFIG_DIR: dir } });
  assert.equal(byName(report).playwright?.skipped, untrusted, JSON.stringify(report));
  assert.equal(await started(mark), null);
  // Outside the project it is the user's.
  const away = join(fx.root, 'cc');
  await fx.write(join(away, '.claude.json'), { mcpServers: { context7: { command: process.execPath, args: [server, 'ok'] } } });
  const mine = await checkMcpServers({ harness: 'claude', project: fx.project, home: fx.home, env: { CLAUDE_CONFIG_DIR: away } });
  assert.equal(byName(mine).context7?.tools, 2);
});

for (const [harness, dirs] of [['kilo', ['.kilo', '.kilocode']], ['opencode', ['.opencode']]]) {
  test(`T2 ${harness}: with the project at home, or home a repository above it, the user's own files are checked and other home files are the repository's`, async (t) => {
    const fx = await fixture(t);
    const home = fx.home;
    const mark = join(fx.root, `${harness}-home.started`);
    const file = harness === 'kilo' ? 'kilo.json' : 'opencode.json';
    await fx.write(join(home, '.config', harness, file), { mcp: { context7: local('ok') } });
    await fx.write(join(home, dirs[0], file), { mcp: { serena: local('ok') } });
    if (dirs[1]) await fx.write(join(home, dirs[1], 'opencode.json'), { mcp: { mempalace: local('ok') } });
    await fx.write(join(home, file), { mcp: { playwright: local('ok', mark) } });
    const own = harness === 'kilo' ? ['context7', 'serena', 'mempalace'] : ['context7', 'serena'];
    const atHome = await checkMcpServers({ harness, project: home, home, env: {} });
    for (const name of own) assert.equal(byName(atHome)[name]?.tools, 2, `${name}: ${JSON.stringify(byName(atHome)[name])}`);
    assert.equal(byName(atHome).playwright?.skipped, untrusted, `~/${file} is read only as a project file`);
    // Home is a git repository above the project: the same files, and the project's own.
    await mkdir(join(home, '.git'));
    const project = join(home, 'work', 'app');
    await fx.write(join(project, dirs[0], file), { mcp: { exa: local('ok', mark) } });
    const below = await checkMcpServers({ harness, project, home, env: {} });
    for (const name of own) assert.equal(byName(below)[name]?.tools, 2, `${name}: ${JSON.stringify(byName(below)[name])}`);
    assert.equal(byName(below).playwright?.skipped, untrusted);
    assert.equal(byName(below).exa?.skipped, untrusted);
    assert.equal(await started(mark), null);
  });
}

test('T3 OpenCode: OPENCODE_CONFIG_DIR is read; inside the project it is the repository\'s; Kilo does not read it', async (t) => {
  const fx = await fixture(t);
  const mark = join(fx.root, 'oc-dir.started');
  const dir = join(fx.root, 'mine', 'oc');
  await fx.write(join(dir, 'opencode.json'), { mcp: { context7: local('ok') } });
  const report = await checkMcpServers({ harness: 'opencode', project: fx.project, home: fx.home, env: { OPENCODE_CONFIG_DIR: dir } });
  assert.equal(byName(report).context7?.tools, 2, JSON.stringify(report));
  assert.equal(byName(report).context7.untrusted, undefined);
  const inside = join(fx.project, 'ocdir');
  await fx.write(join(inside, 'opencode.jsonc'), { mcp: { serena: local('ok', mark) } });
  const repo = await checkMcpServers({ harness: 'opencode', project: fx.project, home: fx.home, env: { OPENCODE_CONFIG_DIR: 'ocdir' } });
  assert.equal(byName(repo).serena?.skipped, untrusted);
  assert.equal(byName(repo).serena.config, join(inside, 'opencode.jsonc'));
  assert.deepEqual((await checkMcpServers({ harness: 'kilo', project: fx.project, home: fx.home, env: { OPENCODE_CONFIG_DIR: dir } })).servers, []);
  assert.equal(await started(mark), null);
});

test('T3 OpenCode: the project walk reaches ancestors; OPENCODE_DISABLE_PROJECT_CONFIG drops project files unless 2.x\'s own variable keeps them', async (t) => {
  const fx = await fixture(t);
  const mark = join(fx.root, 'oc-walk.started');
  await fx.write(join(fx.root, 'opencode.json'), { mcp: { playwright: local('ok', mark) } });
  await fx.write(join(fx.project, '.opencode', 'opencode.json'), { mcp: { serena: local('ok', mark) } });
  const walked = await checkMcpServers({ harness: 'opencode', project: fx.project, home: fx.home, env: {} });
  assert.equal(byName(walked).playwright?.skipped, untrusted, 'OpenCode 2.x reads every ancestor\'s opencode.json');
  assert.equal(byName(walked).playwright.config, join(fx.root, 'opencode.json'));
  assert.equal(byName(walked).serena?.skipped, untrusted);
  const disabled = await checkMcpServers({ harness: 'opencode', project: fx.project, home: fx.home, env: { OPENCODE_DISABLE_PROJECT_CONFIG: 'true' } });
  assert.deepEqual(disabled.servers, []);
  const kept = await checkMcpServers({ harness: 'opencode', project: fx.project, home: fx.home, env: { OPENCODE_DISABLE_PROJECT_CONFIG: '1', OPENCODE_CONFIG_PROJECT_DISABLE: '0' } });
  assert.deepEqual(kept.servers.map((entry) => entry.name).sort(), ['playwright', 'serena']);
  assert.equal(await started(mark), null);
});

test('T4 `tools skip` says exactly where the gate honours each check\'s waiver', async (t) => {
  const fx = await fixture(t);
  const env = { ...process.env, LLM_ORCHESTRATOR_STATE: join(fx.root, 'state'), LLM_ORCHESTRATOR_SKIP_TOOLS: '' };
  const note = (id) => {
    const out = spawnSync(process.execPath, [cli, 'tools', 'skip', id, '--project', fx.project], { encoding: 'utf8', env });
    assert.equal(out.status, 0, out.stderr);
    return JSON.parse(out.stdout).note;
  };
  const strategy = note('strategy');
  assert.match(strategy, /typed run of any type/);
  assert.doesNotMatch(strategy, /FEATURE/);
  assert.doesNotMatch(strategy, /enforced run/);
  const review = note('review');
  assert.match(review, /FEATURE, BUG_FIX or REFACTOR/);
  assert.match(review, /LLM_ORCHESTRATOR_NO_ENFORCE=1/);
  assert.match(review, /silences the review reminder/);
  for (const id of ['delegation', 'advisor', 'tdd', 'surface', 'loop_breaker']) {
    const text = note(id);
    assert.match(text, /FEATURE, BUG_FIX or REFACTOR/, id);
    assert.doesNotMatch(text, /NO_ENFORCE/, id);
  }
});

// Keep last: node:test runs a file's tests in order, and each fixture's root is removed when its test ends.
test('T5 no temporary directory of this file is left behind', async () => {
  assert.ok(roots.length >= 15, `fixtures seen: ${roots.length}`);
  for (const root of roots) assert.equal(await exists(root), false, root);
});
