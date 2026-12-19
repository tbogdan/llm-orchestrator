// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// Install routes per platform and harness. No network: platform, uid and the step runner are injected.
import './state-preload.mjs';
import assert from 'node:assert/strict';
import { chmod, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { checkMandatoryTools } from '../lib/first-run.mjs';
import { findTool, installPlanFor, installTools, missingTools, toolNotices } from '../lib/tool-install.mjs';

const RTK_SCRIPT = 'https://raw.githubusercontent.com/rtk-ai/rtk/53db0fe8254ac6589b4c7f8ff8e4d00b880a3a56/install.sh';
const BROWSER = 'npx -y playwright@1.66.0 install --with-deps chrome';
const FLAGS = ['--headless', '--no-sandbox', '--isolated'];
const mac = { platform: 'darwin', arch: 'arm64', uid: 501 };
const linuxUser = { platform: 'linux', arch: 'x64', uid: 1000 };
const linuxRoot = { platform: 'linux', arch: 'x64', uid: 0 };
const ran = (list) => async (command, options) => { list.push({ command, ...options }); return { command, code: 0, output: '' }; };
const scratch = () => mkdtemp(join(tmpdir(), 'install-routes-'));

test('A1 rtk installs with the upstream script on Linux and with brew on macOS, for every harness', () => {
  for (const harness of ['claude', 'codex', 'opencode', 'kilo']) {
    const linux = installPlanFor(findTool('rtk'), harness, linuxRoot).commands;
    assert.equal(linux.some((command) => /\bbrew\b/.test(command)), false, `${harness}: no brew on Linux`);
    assert.ok(linux[0].includes(RTK_SCRIPT), `${harness}: ${linux[0]}`);
    assert.equal(/\|\s*sh\b/.test(linux[0]), false, 'a failed download must fail the step, not feed sh an empty script');
    assert.equal(linux.length, 2);
    assert.equal(installPlanFor(findTool('rtk'), harness, mac).commands[0], 'brew install rtk');
    assert.equal(installPlanFor(findTool('rtk'), harness, mac).commands.length, 2);
  }
});

test('A1 on Linux the steps after the script find rtk in ~/.local/bin; macOS keeps the environment as it is', async () => {
  const home = await scratch();
  const calls = [];
  await installTools(['rtk'], { harness: 'claude', yes: true, home, env: { PATH: '/usr/bin' }, run: ran(calls), ...linuxRoot });
  assert.deepEqual(calls.map((call) => call.env?.PATH), Array(3).fill(`${join(home, '.local', 'bin')}:/usr/bin`), 'install, init and verify');
  calls.length = 0;
  await installTools(['rtk'], { harness: 'claude', yes: true, home, env: { PATH: '/usr/bin' }, run: ran(calls), ...mac });
  assert.deepEqual(calls.map((call) => call.env), [undefined, undefined, undefined]);
});

test('A1 the rtk hint of the mandatory check names the Linux route on Linux', async () => {
  const project = await scratch();
  const hint = async (platform) => (await checkMandatoryTools(project, { platform })).find((item) => item.id === 'shell.rtk').install_hint;
  assert.equal(await hint('darwin'), 'brew install rtk');
  assert.ok((await hint('linux')).includes(RTK_SCRIPT));
});

test('A2 rtk on Codex is initialised with `rtk init -g --codex`, without --auto-patch', () => {
  for (const platform of [mac, linuxRoot]) assert.equal(installPlanFor(findTool('rtk'), 'codex', platform).commands[1], 'rtk init -g --codex');
  assert.equal(installPlanFor(findTool('rtk'), 'claude', mac).commands[1], 'rtk init -g --auto-patch');
});

test('A3 A4 Kilo has an install route for Impeccable and for Superpowers', async () => {
  for (const [id, source] of [['impeccable', 'pbakaus/impeccable#6df22262fda8ad18dafced5b4f5ab5c77c5250e3'], ['superpowers-workflows', 'obra/superpowers#522986dabe61efd8bee711a6ffe30df679cf6195']]) {
    const plan = installPlanFor(findTool(id), 'kilo', linuxRoot);
    assert.equal(plan.supported, true, id);
    assert.deepEqual(plan.commands, [`npx -y skills@1.11.0 add ${source} -a kilo -g -y`]);
    const calls = [];
    const [result] = await installTools([id], { harness: 'kilo', yes: true, home: await scratch(), env: {}, run: ran(calls), ...linuxRoot });
    assert.equal(result.status, 'installed', id);
  }
});

test('A5 installing playwright also installs the browser, on every harness and platform', () => {
  for (const platform of [mac, linuxUser, linuxRoot]) {
    for (const harness of ['claude', 'codex', 'opencode', 'kilo']) {
      assert.equal(installPlanFor(findTool('playwright'), harness, platform).commands.at(-1), BROWSER, `${harness} ${platform.platform}`);
    }
  }
});

test('A5 as root on Linux the server entry gets --headless --no-sandbox --isolated; elsewhere it stays as before', () => {
  const server = (harness, platform) => installPlanFor(findTool('playwright'), harness, platform);
  for (const [harness, add] of [['claude', 'claude mcp add --scope user playwright -- npx @playwright/mcp@0.0.87'], ['codex', 'codex mcp add playwright -- npx @playwright/mcp@0.0.87']]) {
    assert.equal(server(harness, linuxRoot).commands[0], `${add} ${FLAGS.join(' ')}`);
    for (const platform of [linuxUser, mac, { platform: 'darwin', arch: 'x64', uid: 0 }]) assert.equal(server(harness, platform).commands[0], add);
  }
  for (const harness of ['opencode', 'kilo']) {
    assert.deepEqual(server(harness, linuxRoot).manual.block.mcp.playwright.command, ['npx', '@playwright/mcp@0.0.87', ...FLAGS]);
    for (const platform of [linuxUser, mac]) assert.deepEqual(server(harness, platform).manual.block.mcp.playwright.command, ['npx', '@playwright/mcp@0.0.87']);
  }
});

test('A5 the root flags reach the config file, also over an entry that is already there', async () => {
  const home = await scratch();
  await mkdir(join(home, '.config', 'kilo'), { recursive: true });
  const file = join(home, '.config', 'kilo', 'kilo.jsonc');
  await writeFile(file, JSON.stringify({ mcp: { playwright: { type: 'local', command: ['npx', '@playwright/mcp@latest'], enabled: true } } }));
  const calls = [];
  const [result] = await installTools(['playwright'], { harness: 'kilo', yes: true, home, env: {}, run: ran(calls), ...linuxRoot });
  assert.equal(result.status, 'installed');
  assert.deepEqual(calls.map((call) => call.command), [BROWSER]);
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')).mcp.playwright.command, ['npx', '@playwright/mcp@latest', ...FLAGS]);
});

/** A Codex home whose config.toml `codex mcp add` (faked) writes into. */
async function codexAdds(id, { existing = '', platform = linuxUser } = {}) {
  const home = await scratch();
  const codexHome = join(home, '.codex');
  const config = join(codexHome, 'config.toml');
  await mkdir(codexHome, { recursive: true });
  await writeFile(config, existing);
  const run = async (command) => {
    const added = /^codex mcp add (\S+) -- (\S+)/.exec(command);
    if (added) {
      const text = await readFile(config, 'utf8');
      if (!text.includes(`[mcp_servers.${added[1]}]`)) await writeFile(config, `${text}[mcp_servers.${added[1]}]\ncommand = "${added[2]}"\n\n[mcp_servers.${added[1]}.env]\nA = "1"\n`);
    }
    return { command, code: 0, output: '' };
  };
  const [result] = await installTools([id], { harness: 'codex', yes: true, home, env: {}, run, ...platform });
  return { result, config, text: await readFile(config, 'utf8') };
}

test('A6 an npx server written for Codex gets startup_timeout_sec = 180 in its own table', async () => {
  for (const id of ['sequential-thinking', 'context7', 'playwright']) {
    const { result, text } = await codexAdds(id, { existing: 'model = "x"\n\n[mcp_servers.other]\ncommand = "y"\n\n' });
    assert.equal(result.status, 'installed', id);
    assert.match(text, new RegExp(`\\[mcp_servers\\.${id}\\]\\nstartup_timeout_sec = 180\\ncommand = "npx"`), id);
    assert.equal(text.match(/startup_timeout_sec/g).length, 1, 'only the npx server this install added');
    assert.equal(result.codex_startup_timeout[0].applied, true);
  }
});

test('A6 a timeout the user already set is kept, and a server that is not npx-based is left alone', async () => {
  const kept = await codexAdds('context7', { existing: '[mcp_servers.context7]\nstartup_timeout_sec = 30\ncommand = "npx"\n' });
  assert.match(kept.text, /startup_timeout_sec = 30/);
  assert.doesNotMatch(kept.text, /= 180/);
  const uv = await codexAdds('mempalace');
  assert.doesNotMatch(uv.text, /startup_timeout_sec/);
});

test('A6 when the table cannot be found the result says the line has to be added by hand', async () => {
  const [result] = await installTools(['context7'], { harness: 'codex', yes: true, home: await scratch(), env: {}, run: ran([]), ...linuxUser });
  assert.equal(result.status, 'needs_manual_step');
  assert.equal(result.codex_startup_timeout[0].applied, false);
  assert.match(result.reason, /startup_timeout_sec = 180.*\[mcp_servers\.context7\]/);
});

const ADD = {
  claude: 'claude mcp add --scope user playwright -- npx @playwright/mcp@0.0.87',
  codex: 'codex mcp add playwright -- npx @playwright/mcp@0.0.87',
};
const CHROMIUM = ['--browser', 'chromium'];
const CHROMIUM_WITH_DEPS = 'npx -y @playwright/mcp@0.0.87 install-browser --with-deps chromium';
const CHROMIUM_ONLY = 'npx -y @playwright/mcp@0.0.87 install-browser chromium';
const DEPS = 'npx -y playwright@1.66.0 install-deps chromium';
const SUDO_PROBE = 'sudo -n true';
const linuxArm = { platform: 'linux', arch: 'arm64', uid: 1000 };

/** A runner that fails the commands `fail` matches, with that output, and passes the rest. */
const failing = (list, fail) => async (command) => {
  list.push(command);
  const output = fail(command);
  return output === undefined ? { command, code: 0, output: '' } : { command, code: 1, output };
};
const alreadyThere = (command) => (/\bmcp add\b/.test(command) ? 'MCP server playwright already exists in user config' : undefined);

async function claudeHome(entry) {
  const home = await scratch();
  const file = join(home, '.claude.json');
  await writeFile(file, `${JSON.stringify({ numStartups: 3, mcpServers: { playwright: entry, other: { command: 'x', args: ['y'] } } }, null, 2)}\n`);
  return { home, file, read: async () => JSON.parse(await readFile(file, 'utf8')) };
}

const PINNED = { type: 'stdio', command: 'npx', args: ['@playwright/mcp@1.0.0', '--caps', 'vision'], env: { A: '1' } };

test('E1 an "already exists" add does not stop the browser step; as root on Linux the missing flags reach the Claude entry', async () => {
  const fx = await claudeHome(PINNED);
  const calls = [];
  const [result] = await installTools(['playwright'], { harness: 'claude', yes: true, home: fx.home, env: {}, run: failing(calls, alreadyThere), ...linuxRoot });
  assert.equal(result.status, 'installed', JSON.stringify(result));
  assert.deepEqual(calls, [`${ADD.claude} ${FLAGS.join(' ')}`, BROWSER]);
  assert.equal(result.steps[0].already_configured, true);
  assert.equal(result.steps[0].exit_code, 1);
  const data = await fx.read();
  assert.deepEqual(data.mcpServers.playwright, { ...PINNED, args: [...PINNED.args, ...FLAGS] });
  assert.deepEqual(data.mcpServers.other, { command: 'x', args: ['y'] });
  assert.equal(data.numStartups, 3);
  assert.deepEqual(result.kept_servers[0].added, FLAGS);
});

test('E1 where no root flags are due the existing Claude entry is not touched, CLAUDE_CONFIG_DIR is honoured, and a re-run changes nothing', async () => {
  const fx = await claudeHome(PINNED);
  const before = await readFile(fx.file, 'utf8');
  const calls = [];
  const [result] = await installTools(['playwright'], { harness: 'claude', yes: true, home: fx.home, env: {}, run: failing(calls, alreadyThere), ...mac });
  assert.equal(result.status, 'installed');
  assert.deepEqual(calls, [ADD.claude, BROWSER]);
  assert.equal(await readFile(fx.file, 'utf8'), before);
  const elsewhere = await claudeHome(PINNED);
  const home = await scratch();
  const options = { harness: 'claude', yes: true, home, env: { CLAUDE_CONFIG_DIR: elsewhere.home }, run: failing([], alreadyThere), ...linuxRoot };
  await installTools(['playwright'], options);
  await installTools(['playwright'], options);
  assert.deepEqual((await elsewhere.read()).mcpServers.playwright.args, [...PINNED.args, ...FLAGS], 'added once');
});

test('E1 any other failure of the add still stops the later steps', async () => {
  const calls = [];
  const [result] = await installTools(['playwright'], { harness: 'claude', yes: true, home: await scratch(), env: {}, run: failing(calls, (command) => (/\bmcp add\b/.test(command) ? 'permission denied' : undefined)), ...mac });
  assert.equal(result.status, 'failed');
  assert.deepEqual(calls, [ADD.claude]);
});

test('E1 when the existing entry cannot be found for the root flags, the result says to add them by hand', async () => {
  const [result] = await installTools(['playwright'], { harness: 'claude', yes: true, home: await scratch(), env: {}, run: failing([], alreadyThere), ...linuxRoot });
  assert.equal(result.status, 'needs_manual_step');
  assert.match(result.manual_steps.join('\n'), /--headless --no-sandbox --isolated/);
});

async function codexHomeWith(text) {
  const home = await scratch();
  await mkdir(join(home, '.codex'), { recursive: true });
  const file = join(home, '.codex', 'config.toml');
  await writeFile(file, text);
  return { home, file, read: () => readFile(file, 'utf8') };
}

const CODEX_PINNED = 'model = "x"\n\n[mcp_servers.playwright]\ncommand = "npx"\nargs = ["@playwright/mcp@1.0.0", "--caps", "vision"] # pinned\nstartup_timeout_sec = 30\n\n[mcp_servers.playwright.env]\nA = "1"\n';

test('E1 E2 a server already in the Codex config is not added again (`codex mcp add` would replace it); the browser step runs', async () => {
  const fx = await codexHomeWith(CODEX_PINNED);
  const calls = [];
  const [result] = await installTools(['playwright'], { harness: 'codex', yes: true, home: fx.home, env: {}, run: failing(calls, () => undefined), ...mac });
  assert.equal(result.status, 'installed', JSON.stringify(result));
  assert.deepEqual(calls, [BROWSER]);
  assert.equal(result.steps[0].skipped, true);
  assert.equal(await fx.read(), CODEX_PINNED);
});

test('E2 as root on Linux only the missing flags are added to the Codex args, whatever their layout', async () => {
  for (const [text, expected] of [
    [CODEX_PINNED, CODEX_PINNED.replace('"vision"]', '"vision", "--headless", "--no-sandbox", "--isolated"]')],
    ['[mcp_servers.playwright]\ncommand = "npx"\nargs = [\n  \'@playwright/mcp@1.0.0\', # pin ] here\n  "--headless",\n]\n',
      '[mcp_servers.playwright]\nstartup_timeout_sec = 180\ncommand = "npx"\nargs = [\n  \'@playwright/mcp@1.0.0\', # pin ] here\n  "--headless", "--no-sandbox", "--isolated",\n]\n'],
    ['[mcp_servers.playwright]\nstartup_timeout_sec = 9\ncommand = "playwright-mcp"\n', '[mcp_servers.playwright]\nstartup_timeout_sec = 9\ncommand = "playwright-mcp"\nargs = ["--headless", "--no-sandbox", "--isolated"]\n'],
  ]) {
    const fx = await codexHomeWith(text);
    const [result] = await installTools(['playwright'], { harness: 'codex', yes: true, home: fx.home, env: {}, run: failing([], () => undefined), ...linuxRoot });
    assert.equal(result.status, 'installed', JSON.stringify(result));
    assert.equal(await fx.read(), expected);
  }
});

async function kiloHome(entry, extra = {}) {
  const home = await scratch();
  await mkdir(join(home, '.config', 'kilo'), { recursive: true });
  const file = join(home, '.config', 'kilo', 'kilo.jsonc');
  await writeFile(file, JSON.stringify({ ...extra, mcp: { playwright: entry } }));
  return { home, file, read: async () => JSON.parse(await readFile(file, 'utf8')).mcp.playwright };
}
const kiloInstall = (home, platform) => installTools(['playwright'], { harness: 'kilo', yes: true, home, env: {}, run: failing([], () => undefined), ...platform });

test('E2 an existing command array is kept as written; as root on Linux only the missing root flags are appended', async () => {
  const command = ['npx', '@playwright/mcp@1.0.0', '--caps', 'vision'];
  const kept = await kiloHome({ type: 'local', command, enabled: false });
  await kiloInstall(kept.home, mac);
  assert.deepEqual(await kept.read(), { type: 'local', command, enabled: false });
  await kiloInstall(kept.home, linuxRoot);
  assert.deepEqual((await kept.read()).command, [...command, ...FLAGS]);
  await kiloInstall(kept.home, linuxRoot);
  assert.deepEqual((await kept.read()).command, [...command, ...FLAGS], 'a re-run adds nothing');

  const wrapper = await kiloHome({ type: 'local', command: ['/opt/pw', '--headless'], enabled: true });
  await kiloInstall(wrapper.home, linuxRoot);
  assert.deepEqual((await wrapper.read()).command, ['/opt/pw', '--headless', '--no-sandbox', '--isolated']);

  // The server refuses --isolated together with a user data directory, and --no-sandbox against --sandbox is the user's call.
  const profile = await kiloHome({ type: 'local', command: ['npx', '@playwright/mcp@latest', '--user-data-dir=/p', '--sandbox'], enabled: true });
  await kiloInstall(profile.home, linuxRoot);
  assert.deepEqual((await profile.read()).command, ['npx', '@playwright/mcp@latest', '--user-data-dir=/p', '--sandbox', '--headless']);
});

test('E2 a remote server entry gets no command, and other arrays are still merged', async () => {
  const remote = await kiloHome({ type: 'remote', url: 'http://localhost:8931/mcp' });
  await kiloInstall(remote.home, linuxRoot);
  assert.deepEqual(await remote.read(), { type: 'remote', url: 'http://localhost:8931/mcp', enabled: true });
  const home = await scratch();
  await mkdir(join(home, '.config', 'opencode'), { recursive: true });
  const file = join(home, '.config', 'opencode', 'opencode.json');
  await writeFile(file, JSON.stringify({ plugin: ['mine'] }));
  await installTools(['superpowers-workflows'], { harness: 'opencode', yes: true, home, env: {}, run: failing([], () => undefined), ...mac });
  assert.equal(JSON.parse(await readFile(file, 'utf8')).plugin.length, 2);
});

test('E3 on Linux arm64 the Chromium build is installed and the server gets --browser chromium, on every harness', () => {
  for (const uid of [0, 1000]) {
    const platform = { platform: 'linux', arch: 'arm64', uid };
    const flags = [...CHROMIUM, ...(uid === 0 ? FLAGS : [])];
    for (const harness of ['claude', 'codex']) {
      assert.deepEqual(installPlanFor(findTool('playwright'), harness, platform).commands, [`${ADD[harness]} ${flags.join(' ')}`, CHROMIUM_WITH_DEPS]);
    }
    for (const harness of ['opencode', 'kilo']) {
      const plan = installPlanFor(findTool('playwright'), harness, platform);
      assert.deepEqual(plan.manual.block.mcp.playwright.command, ['npx', '@playwright/mcp@0.0.87', ...flags]);
      assert.deepEqual(plan.commands, [CHROMIUM_WITH_DEPS]);
    }
  }
  assert.deepEqual(installPlanFor(findTool('playwright'), 'claude', mac).commands, [ADD.claude, BROWSER], 'macOS arm64 keeps Google Chrome');
});

test('E3 on Linux without root or passwordless sudo the browser installs without system deps and the deps command is a manual step', async () => {
  for (const harness of ['claude', 'codex', 'kilo']) {
    const calls = [];
    const [result] = await installTools(['playwright'], { harness, yes: true, home: await scratch(), env: {}, run: failing(calls, (command) => (command === SUDO_PROBE ? 'a password is required' : undefined)), ...linuxUser });
    assert.equal(calls[0], SUDO_PROBE, harness);
    assert.equal(calls.at(-1), CHROMIUM_ONLY, harness);
    assert.equal(calls.some((command) => command.includes('--with-deps')), false, harness);
    if (ADD[harness]) assert.equal(calls[1], `${ADD[harness]} --browser chromium`);
    else assert.deepEqual(result.manual.block.mcp.playwright.command.slice(-2), CHROMIUM);
    assert.ok(result.manual_steps.some((step) => step.includes(DEPS)), `${harness}: ${JSON.stringify(result.manual_steps)}`);
    assert.notEqual(result.status, 'failed', harness);
    if (harness !== 'codex') assert.equal(result.status, 'needs_manual_step', harness);
  }
});

test('E3 with passwordless sudo on Linux x64 Google Chrome and its deps are installed as before; root and macOS are never probed', async () => {
  const calls = [];
  const [result] = await installTools(['playwright'], { harness: 'claude', yes: true, home: await scratch(), env: {}, run: failing(calls, () => undefined), ...linuxUser });
  assert.deepEqual(calls, [SUDO_PROBE, ADD.claude, BROWSER]);
  assert.equal(result.status, 'installed');
  assert.equal(result.manual_steps, undefined);
  for (const platform of [linuxRoot, mac]) {
    calls.length = 0;
    await installTools(['playwright'], { harness: 'claude', yes: true, home: await scratch(), env: {}, run: failing(calls, () => undefined), ...platform });
    assert.equal(calls.includes(SUDO_PROBE), false, platform.platform);
  }
  calls.length = 0;
  await installTools(['playwright'], { harness: 'claude', run: failing(calls, () => undefined), ...linuxUser });
  assert.deepEqual(calls, [], 'a plan runs nothing, the probe included');
});

test('E3 an existing entry on Linux arm64 is kept, and adding --browser chromium to it is left to the user', async () => {
  const claude = await claudeHome(PINNED);
  const [result] = await installTools(['playwright'], { harness: 'claude', yes: true, home: claude.home, env: {}, run: failing([], alreadyThere), ...linuxArm });
  assert.equal(result.status, 'needs_manual_step', JSON.stringify(result));
  assert.deepEqual((await claude.read()).mcpServers.playwright, PINNED);
  assert.match(result.manual_steps.join('\n'), /--browser chromium/);
  const kilo = await kiloHome({ type: 'local', command: ['npx', '@playwright/mcp@latest'], enabled: true });
  const [other] = await kiloInstall(kilo.home, linuxArm);
  assert.deepEqual((await kilo.read()).command, ['npx', '@playwright/mcp@latest']);
  assert.match(other.manual_steps.join('\n'), /--browser chromium/);
  const set = await kiloHome({ type: 'local', command: ['npx', '@playwright/mcp@latest', '--browser', 'chromium'], enabled: true });
  const [fine] = await kiloInstall(set.home, linuxArm);
  assert.equal(fine.status, 'installed', JSON.stringify(fine));
});

/** A home whose ~/.local/bin holds a fake rtk, and a PATH without it. */
async function rtkInLocalBin() {
  const home = await scratch();
  const bin = join(home, '.local', 'bin');
  const empty = join(home, 'empty');
  await mkdir(bin, { recursive: true });
  await mkdir(empty);
  await writeFile(join(bin, 'rtk'), '#!/bin/sh\necho rtk 0.0.0\n');
  await chmod(join(bin, 'rtk'), 0o755);
  return { home, bin, empty };
}

test('E5 on Linux rtk in ~/.local/bin counts as installed and the report says PATH needs that directory', async () => {
  const fx = await rtkInLocalBin();
  const project = await scratch();
  const at = { platform: 'linux', home: fx.home, env: { PATH: fx.empty } };
  const rtk = async (options) => (await checkMandatoryTools(project, options)).find((item) => item.id === 'shell.rtk');
  const found = await rtk(at);
  assert.equal(found.present, true);
  assert.match(found.note, /PATH/);
  assert.ok(found.note.includes(fx.bin), found.note);
  assert.equal((await missingTools(project, { harness: 'claude', ...at })).some((tool) => tool.id === 'rtk'), false);
  const notices = await toolNotices(project, at);
  assert.equal(notices.length, 1);
  assert.match(notices[0], /PATH/);

  const onPath = await rtk({ ...at, env: { PATH: fx.bin } });
  assert.deepEqual([onPath.present, onPath.note], [true, undefined]);
  assert.deepEqual(await toolNotices(project, { ...at, env: { PATH: fx.bin } }), []);
  assert.equal((await rtk({ ...at, platform: 'darwin' })).present, false, 'macOS looks on PATH only');
  assert.equal((await rtk({ ...at, home: await scratch() })).present, false);
});

test('E1 E3 the command line names the entry that was kept and the manual step', async () => {
  const { spawnSync } = await import('node:child_process');
  const fx = await claudeHome(PINNED);
  const bin = join(fx.home, 'bin');
  await mkdir(bin);
  // Stand-ins for `claude` and `npx`: the add is refused as taken, the browser step passes, nothing reaches the network.
  await writeFile(join(bin, 'claude'), '#!/bin/sh\necho "MCP server playwright already exists in user config" >&2\nexit 1\n');
  await writeFile(join(bin, 'npx'), '#!/bin/sh\nexit 0\n');
  await Promise.all(['claude', 'npx'].map((name) => chmod(join(bin, name), 0o755)));
  const out = spawnSync(process.execPath, [join(import.meta.dirname, '..', 'bin', 'tools.mjs'), 'install', 'playwright', '--harness', 'claude', '--yes', '--project', fx.home], {
    encoding: 'utf8', env: { PATH: `${bin}:/usr/bin:/bin`, HOME: fx.home, XDG_STATE_HOME: join(fx.home, 'state') },
  });
  // On a Linux host the machine's own architecture and sudo decide whether a manual step follows.
  assert.equal(out.status, 0, `${out.stdout}${out.stderr}`);
  assert.match(out.stdout, /claude mcp add .* → already configured, kept/);
  assert.match(out.stdout, /Playwright: (installed|needs_manual_step)/);
});

test('E2 a Codex URL add leaves alone an entry that has its own command line', async () => {
  const text = '[mcp_servers.exa]\ncommand = "npx"\nargs = ["exa-mcp-server@1.0.0"]\n';
  const fx = await codexHomeWith(text);
  const calls = [];
  const [result] = await installTools(['exa-search'], { harness: 'codex', yes: true, home: fx.home, env: {}, run: failing(calls, () => undefined), ...mac });
  assert.equal(result.status, 'installed');
  assert.deepEqual(calls, []);
  assert.equal(await fx.read(), text);
});

test('t168: the kept Claude entry is rewritten with the file\'s own CRLF line ending and indent', async () => {
  const home = await scratch();
  const file = join(home, '.claude.json');
  const original = JSON.stringify({ numStartups: 3, mcpServers: { playwright: PINNED } }, null, 4).replace(/\n/g, '\r\n') + '\r\n';
  await writeFile(file, original);
  const [result] = await installTools(['playwright'], { harness: 'claude', yes: true, home, env: {}, run: failing([], alreadyThere), ...linuxRoot });
  assert.deepEqual(result.kept_servers[0].added, FLAGS);
  const text = await readFile(file, 'utf8');
  assert.equal(text.replace(/\r\n/g, '').includes('\n'), false, 'no bare LF');
  assert.ok(text.endsWith('}\r\n'));
  assert.match(text, /^\{\r\n {4}"numStartups": 3,\r\n {4}"mcpServers"/);
  assert.deepEqual(JSON.parse(text).mcpServers.playwright.args, [...PINNED.args, ...FLAGS]);
});

test('t167: a link planted at the old guessable temporary path is never followed', async () => {
  const { symlink, readdir } = await import('node:fs/promises');
  const home = await scratch();
  const file = join(home, '.claude.json');
  await writeFile(file, `${JSON.stringify({ mcpServers: { playwright: PINNED } }, null, 2)}\n`);
  const victim = join(home, 'victim.txt');
  await writeFile(victim, 'untouched');
  await symlink(victim, `${file}.tmp-${process.pid}`);
  await installTools(['playwright'], { harness: 'claude', yes: true, home, env: {}, run: failing([], alreadyThere), ...linuxRoot });
  assert.equal(await readFile(victim, 'utf8'), 'untouched');
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')).mcpServers.playwright.args, [...PINNED.args, ...FLAGS]);
  assert.deepEqual((await readdir(home)).filter((name) => name.includes('.tmp-') && !name.endsWith(`.tmp-${process.pid}`)), [], 'no temporary file left');
});

test('t172: a dangling link at the backup path is kept as is and never written through', async () => {
  const { symlink, lstat, readlink } = await import('node:fs/promises');
  const home = await scratch();
  const file = join(home, '.claude.json');
  await writeFile(file, `${JSON.stringify({ mcpServers: { playwright: PINNED } }, null, 2)}\n`);
  const target = join(home, 'planted-target.txt');
  const backup = `${file}.bak-${new Date().toISOString().slice(0, 10)}`;
  await symlink(target, backup);
  await installTools(['playwright'], { harness: 'claude', yes: true, home, env: {}, run: failing([], alreadyThere), ...linuxRoot });
  await assert.rejects(readFile(target), { code: 'ENOENT' }, 'the link target is not written');
  assert.ok((await lstat(backup)).isSymbolicLink());
  assert.equal(await readlink(backup), target);
});
