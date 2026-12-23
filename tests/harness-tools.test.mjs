// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
import './state-preload.mjs';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { checkMandatoryTools, checkRecommendedTools, detectHarnesses, stripJsonComments } from '../lib/first-run.mjs';
import { findTool, installPlanFor, installTools, installableTools } from '../lib/tool-install.mjs';

/** Run `body` with HOME (and XDG_CONFIG_HOME when given) pointing at a fresh directory. */
async function withHome(body, { xdg = false } = {}) {
  const base = await mkdtemp(join(tmpdir(), 'harness-tools-'));
  const home = join(base, 'home');
  const project = join(base, 'project');
  await mkdir(home, { recursive: true });
  await mkdir(project, { recursive: true });
  const saved = { HOME: process.env.HOME, XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME };
  process.env.HOME = home;
  if (xdg) process.env.XDG_CONFIG_HOME = join(home, 'xdg'); else delete process.env.XDG_CONFIG_HOME;
  try {
    return await body({ home, project, config: xdg ? join(home, 'xdg') : join(home, '.config') });
  } finally {
    for (const [key, value] of Object.entries(saved)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
  }
}

const present = (list, id) => list.find((item) => item.id === id)?.present;

test('registry: every OpenCode MCP block uses the 1.x shape that 1.x, 2.x and Kilo all read', () => {
  const blocks = installableTools().flatMap((tool) => {
    const own = tool.install_steps?.opencode;
    return own && !Array.isArray(own) && own.block?.mcp ? [[tool.id, own]] : [];
  });
  assert.deepEqual(blocks.map(([id]) => id).sort(), ['cloudflare-builds', 'context7', 'exa-search', 'mempalace', 'playwright', 'sequential-thinking', 'serena', 'xcodebuildmcp']);
  for (const [id, own] of blocks) {
    assert.equal(own.block.mcp.servers, undefined, `${id}: mcp.servers is OpenCode 2.x only`);
    const [name, server] = Object.entries(own.block.mcp)[0];
    assert.equal(server.enabled, true, `${id}: mcp.${name} carries enabled: true`);
    assert.ok(['local', 'remote'].includes(server.type), id);
    assert.ok(server.type === 'local' ? Array.isArray(server.command) : typeof server.url === 'string', id);
    assert.equal(own.path, '~/.config/opencode/opencode.json');
    assert.ok(!own.commands.some((command) => /^opencode mcp add /.test(command)), `${id}: opencode mcp add is 2.x-only and interactive on 1.x`);
  }
});

test('registry: Kilo MCP blocks use mcp.<name> with enabled, and every block is a plain-JSON-safe object', () => {
  for (const tool of installableTools()) {
    const own = tool.install_steps?.kilo;
    if (!own || Array.isArray(own) || !own.block?.mcp) continue;
    const [, server] = Object.entries(own.block.mcp)[0];
    assert.equal(server.enabled, true, tool.id);
    assert.equal(own.block.mcp.servers, undefined, tool.id);
  }
});

test('registry: superpowers on OpenCode writes the one key both versions read; impeccable and superpowers install on Kilo with the skills installer', () => {
  const superpowers = findTool('superpowers-workflows');
  const block = installPlanFor(superpowers, 'opencode').manual.block;
  assert.deepEqual(Object.keys(block), ['plugin'], '`plugins` is rejected or reported by OpenCode 1.x');
  assert.match(block.plugin[0], /^superpowers@git\+https:\/\/github\.com\/obra\/superpowers\.git#[0-9a-f]{40}$/);
  assert.deepEqual(installPlanFor(superpowers, 'kilo').commands, ['npx -y skills@1.11.0 add obra/superpowers#522986dabe61efd8bee711a6ffe30df679cf6195 -a kilo -g -y']);
  assert.deepEqual(installPlanFor(findTool('impeccable'), 'kilo').commands, ['npx -y skills@1.11.0 add pbakaus/impeccable#6df22262fda8ad18dafced5b4f5ab5c77c5250e3 -a kilo -g -y']);
  for (const id of ['context7', 'exa-search']) assert.match(findTool(id).notes, /sign-in/, `${id}: a challenging remote server may ask for sign-in`);
});

test('a failing command no longer keeps the config block from being written', async () => {
  await withHome(async ({ home, config }) => {
    const tool = findTool('mempalace');
    assert.ok(installPlanFor(tool, 'opencode').commands.length > 0, 'the fixture needs a prerequisite command to fail');
    const [result] = await installTools(['mempalace'], { harness: 'opencode', yes: true, home, env: {}, run: async (command) => ({ command, code: 1, output: 'boom' }) });
    assert.equal(result.status, 'failed');
    assert.equal(result.config.applied, true);
    const written = JSON.parse(await readFile(join(config, 'opencode', 'opencode.json'), 'utf8'));
    assert.deepEqual(written.mcp.mempalace, { type: 'local', command: ['mempalace-mcp'], enabled: true });
    assert.equal(written.mcp.servers, undefined);
  });
});

test('the OpenCode config block lands under XDG_CONFIG_HOME when it is set', async () => {
  await withHome(async ({ home }) => {
    const xdg = join(home, 'xdg');
    const [result] = await installTools(['context7'], { harness: 'opencode', yes: true, home, env: { XDG_CONFIG_HOME: xdg }, run: async (command) => ({ command, code: 0, output: '' }) });
    assert.equal(result.status, 'installed');
    assert.equal(JSON.parse(await readFile(join(xdg, 'opencode', 'opencode.json'), 'utf8')).mcp.context7.enabled, true);
    await assert.rejects(readFile(join(home, '.config', 'opencode', 'opencode.json'), 'utf8'));
  });
});

test('stripJsonComments removes comments but never touches a string', () => {
  const stripped = stripJsonComments('{\n  // "context7" is off\n  "url": "https://x.example/a//b/*c*/", /* gone */ "n": 1\n}');
  assert.deepEqual(JSON.parse(stripped), { url: 'https://x.example/a//b/*c*/', n: 1 });
});

test('detection: an MCP declared in a commented ~/.config/opencode/opencode.jsonc is found, a commented-out one is not', async () => {
  await withHome(async ({ project, config }) => {
    await mkdir(join(config, 'opencode'), { recursive: true });
    await writeFile(join(config, 'opencode', 'opencode.jsonc'), `{
  // my servers
  "mcp": {
    "mempalace": { "type": "local", "command": ["mempalace-mcp"], "enabled": true },
    /* "context7": { "type": "remote", "url": "https://mcp.context7.com/mcp" }, */
    "exa": { "type": "remote", "url": "https://mcp.exa.ai/mcp", "enabled": true, },
  },
}
`);
    const tools = await checkMandatoryTools(project);
    assert.equal(present(tools, 'memory.recall'), true);
    assert.equal(present(tools, 'research.retrieve'), true);
    assert.equal(present(tools, 'docs.current'), false, 'a server inside a comment is not installed');
  });
});

test('detection: Kilo global ~/.config/kilo/kilo.jsonc, project .kilo/kilo.jsonc and project opencode.json are read', async () => {
  await withHome(async ({ project, config }) => {
    await mkdir(join(config, 'kilo'), { recursive: true });
    await writeFile(join(config, 'kilo', 'kilo.jsonc'), '{\n  // kilo\n  "mcp": { "sequential-thinking": { "type": "local", "command": ["npx", "-y", "@modelcontextprotocol/server-sequential-thinking"], "enabled": true } }\n}\n');
    await mkdir(join(project, '.kilo'), { recursive: true });
    await writeFile(join(project, '.kilo', 'kilo.jsonc'), '{ "mcp": { "context7": { "type": "remote", "url": "https://mcp.context7.com/mcp" } } } // trailing\n');
    await writeFile(join(project, 'opencode.json'), JSON.stringify({ mcp: { mempalace: { type: 'local', command: ['mempalace-mcp'] } } }));
    const tools = await checkMandatoryTools(project);
    assert.equal(present(await checkRecommendedTools(project), 'reasoning.checkpoints'), true);
    assert.equal(present(tools, 'docs.current'), true);
    assert.equal(present(tools, 'memory.recall'), true);
    assert.equal(present(tools, 'research.retrieve'), false);
  });
});

test('detection honours XDG_CONFIG_HOME for the OpenCode and Kilo config files', async () => {
  await withHome(async ({ project, config }) => {
    await mkdir(join(config, 'opencode'), { recursive: true });
    await writeFile(join(config, 'opencode', 'opencode.json'), JSON.stringify({ mcp: { context7: { type: 'remote', url: 'https://mcp.context7.com/mcp', enabled: true } } }));
    assert.equal(present(await checkMandatoryTools(project), 'docs.current'), true);
  }, { xdg: true });
});

test('detection: superpowers listed in a plugin array (`plugin` 1.x, `plugins` 2.x, tuple or object) satisfies orchestration.bootstrap', async () => {
  const spec = 'superpowers@git+https://github.com/obra/superpowers.git';
  const cases = [
    ['opencode/opencode.json', { plugin: [spec] }],
    ['opencode/opencode.jsonc', { plugins: [{ package: spec, options: {} }] }],
    ['kilo/kilo.jsonc', { plugin: [[spec, { a: 1 }]] }],
  ];
  for (const [file, content] of cases) {
    await withHome(async ({ project, config }) => {
      assert.equal(present(await checkMandatoryTools(project), 'orchestration.bootstrap'), false, `${file}: absent before`);
      await mkdir(join(config, file.split('/')[0]), { recursive: true });
      await writeFile(join(config, file), `// config\n${JSON.stringify(content)}\n`);
      const tools = await checkMandatoryTools(project);
      assert.equal(present(tools, 'orchestration.bootstrap'), true, file);
      assert.equal(present(tools, 'skill.check'), true, file);
    });
  }
  await withHome(async ({ project, config }) => {
    await mkdir(join(config, 'opencode'), { recursive: true });
    await writeFile(join(config, 'opencode', 'opencode.json'), JSON.stringify({ plugin: ['other-plugin'], instructions: ['superpowers.md'] }));
    assert.equal(present(await checkMandatoryTools(project), 'orchestration.bootstrap'), false, 'a mention outside a plugin array is not an install');
  });
});

test('harness detection finds Kilo through ~/.config/kilo (and XDG_CONFIG_HOME) and OpenCode through its project config file', async () => {
  await withHome(async ({ project, config }) => {
    assert.deepEqual(await detectHarnesses(project), []);
    await mkdir(join(config, 'kilo'), { recursive: true });
    assert.deepEqual(await detectHarnesses(project), ['kilo']);
    await writeFile(join(project, 'opencode.jsonc'), '{}');
    assert.deepEqual(await detectHarnesses(project), ['opencode', 'kilo']);
  });
  await withHome(async ({ project, config }) => {
    await mkdir(join(config, 'kilo'), { recursive: true });
    assert.deepEqual(await detectHarnesses(project), ['kilo']);
  }, { xdg: true });
});

// A10: `tools install mempalace` left no palace, so the server answered "no palace found".
async function installMempalace({ status, harness = 'codex', initCode = 0 }) {
  const base = await mkdtemp(join(tmpdir(), 'palace-'));
  const [home, project, stateRoot] = ['home', 'project', 'state'].map((name) => join(base, name));
  await Promise.all([home, project].map((dir) => mkdir(dir, { recursive: true })));
  await writeFile(join(project, 'secret.txt'), 'the user project');
  const ran = [];
  let initialised = false;
  const run = async (command, options = {}) => {
    ran.push({ command, cwd: options.cwd });
    if (command === 'mempalace status') return { command, code: 0, output: initialised ? 'MemPalace Status -- 0 drawers' : status };
    if (command.startsWith('mempalace init ')) { initialised = initCode === 0; return { command, code: initCode, output: initCode ? 'init broke' : 'mined 0 files' }; }
    return { command, code: 0, output: '' };
  };
  const [result] = await installTools(['mempalace'], { harness, yes: true, cwd: project, home, env: {}, run, stateRoot });
  return { result, ran, stateRoot, project };
}

test('A10 after install with no palace, one is initialised from an empty seed under the package state, never from the project', async () => {
  for (const status of ['\n  No palace found.\n', '  Palace dir at /x exists but has no chroma.sqlite3 yet.\n  Run: mempalace mine <dir>']) {
    const { result, ran, stateRoot, project } = await installMempalace({ status });
    const seed = join(stateRoot, 'mempalace-seed');
    const init = ran.find((step) => step.command.startsWith('mempalace init '));
    assert.ok(init, `${status}: ${JSON.stringify(ran)}`);
    assert.equal(init.command, `mempalace init '${seed}' --yes --auto-mine`);
    assert.notEqual(init.cwd, project, 'init does not run in the project');
    assert.doesNotMatch(init.command, new RegExp(project.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    assert.deepEqual(await readdir(seed), [], 'the seed stays empty');
    assert.equal(result.status, 'installed', JSON.stringify(result));
    assert.equal(result.palace.status, 'initialized');
    assert.equal(ran.filter((step) => step.command === 'mempalace status').length, 2, 'the palace is checked again after init');
  }
});

test('A10 an existing palace is never touched; a failed init fails the install', async () => {
  const { result, ran } = await installMempalace({ status: 'MemPalace Status -- 409070 drawers' });
  assert.equal(ran.some((step) => step.command.startsWith('mempalace init')), false);
  assert.equal(result.palace.status, 'existing');
  assert.equal(result.status, 'installed');
  const broken = await installMempalace({ status: 'No palace found', initCode: 1 });
  assert.equal(broken.result.status, 'failed');
  assert.match(broken.result.reason, /palace/);
  for (const harness of ['claude', 'opencode', 'kilo']) {
    assert.ok((await installMempalace({ status: 'No palace found', harness })).ran.some((step) => step.command.startsWith('mempalace init')), harness);
  }
});

test('A10 without --yes nothing runs, and other tools get no palace step', async () => {
  const ran = [];
  const [planned] = await installTools(['mempalace'], { harness: 'codex', yes: false, run: async (command) => { ran.push(command); return { command, code: 0, output: '' }; } });
  assert.equal(planned.status, 'planned');
  assert.deepEqual(ran, []);
  const [other] = await installTools(['sequential-thinking'], { harness: 'codex', yes: true, home: await mkdtemp(join(tmpdir(), 'h-')), env: {}, run: async (command) => { ran.push(command); return { command, code: 0, output: '' }; } });
  assert.equal(other.palace, undefined);
  assert.equal(ran.includes('mempalace status'), false);
});
