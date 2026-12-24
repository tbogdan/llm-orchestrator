// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
/**
 * Every third-party fetch of an install step names an exact version, commit or tag, or says in the registry why it
 * cannot. A stored acceptance of automatic installs never covers the latter. No test runs an install: fake runners,
 * the dry-run switch and temporary homes only.
 */
import './state-preload.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

import { checkMandatoryTools } from '../lib/first-run.mjs';
import { findTool, INSTALL_HARNESSES, installPlanFor, installTools, missingToolsBrief } from '../lib/tool-install.mjs';

const registry = JSON.parse(readFileSync(new URL('../registries/preferred-tools.json', import.meta.url), 'utf8')).tools;
const scratch = () => mkdtemp(join(tmpdir(), 'install-pins-'));
const mac = { platform: 'darwin', arch: 'arm64', uid: 501 };
const ok = (calls = []) => async (command) => { calls.push(command); return { command, code: 0, output: '' }; };

const VERSION = /^\d+\.\d+\.\d+[\w.-]*$/;
const REF = /^(?:[0-9a-f]{40}|[a-z-]*v\d+\.\d+\.\d+)$/;
const afterAt = (word) => /^@?[^@]+@(.+)$/.exec(word)?.[1] ?? '';

/** The sources a command line (or a server's words, joined) fetches with nothing that fixes their version. */
function floating(text) {
  const found = [];
  const add = (source, fixed) => { if (!fixed) found.push(source); };
  for (const [, word] of text.matchAll(/\bnpx (?:--?[\w-]+(?:=\S+)? )*([^\s-]\S*)/g)) {
    if (word.startsWith('github:')) add(word, REF.test(word.split('#')[1] ?? ''));
    else add(word, VERSION.test(afterAt(word)));
  }
  for (const [, word] of text.matchAll(/\bnpm (?:install|i) (?:-\S+ )*([^\s-]\S*)/g)) add(word, VERSION.test(afterAt(word)));
  for (const [, word] of text.matchAll(/\b(?:uv tool|pip3?|pipx|uv pip) install (?:-p \S+ |-\S+ )*([^\s-]\S*)/g)) add(word, VERSION.test(word.split('==')[1] ?? ''));
  for (const [, word] of text.matchAll(/\bskills(?:@\S+)? add (\S+)/g)) add(word, REF.test(word.split('#')[1] ?? ''));
  for (const [, word, ref] of text.matchAll(/\bplugin marketplace add ([^\s`]+)(?: --ref ([^\s`]+))?/g)) add(word, REF.test(ref ?? word.split('#')[1] ?? ''));
  for (const [, word] of text.matchAll(/(git\+https:\S+)/g)) add(word, REF.test(word.split('#')[1] ?? ''));
  for (const [, word, ref] of text.matchAll(/(raw\.githubusercontent\.com\/[^/\s]+\/[^/\s]+\/([^/\s]+)\S*)/g)) add(word, REF.test(ref));
  for (const [word] of text.matchAll(/\bbrew install \S+|\bplaywright@\S+ install .*\bchrome\b/g)) add(word, false);
  return found;
}

/** Every place of a tool's entry that fetches: [where, text, its marker]. */
function fetches(tool) {
  const places = [];
  const step = (where, entry) => places.push([where, entry.command ?? entry, entry.unpinned]);
  const block = (where, value) => {
    for (const [name, server] of Object.entries(value?.mcp ?? {})) if (server.command) places.push([`${where} ${name}`, server.command.join(' '), server.unpinned]);
    for (const spec of value?.plugin ?? []) places.push([where, spec, undefined]);
  };
  for (const [harness, own] of Object.entries(tool.install_steps ?? {})) {
    for (const entry of Array.isArray(own) ? own : own.commands ?? []) step(harness, entry);
    block(harness, own.block);
  }
  for (const key of ['command', 'command_without_root', 'deps_command']) if (tool.linux_chromium?.[key]) places.push([key, tool.linux_chromium[key], undefined]);
  for (const [harness, steps] of Object.entries(tool.manual_steps ?? {})) for (const text of steps) places.push([`manual ${harness}`, text, undefined]);
  if (tool.opencode_v2) places.push(['opencode_v2', `plugin marketplace add ${tool.opencode_v2.source}`, tool.opencode_v2.unpinned]);
  return places;
}

test('the scanner sees an unpinned source of every kind, and accepts its pinned form', () => {
  const sha = 'a'.repeat(40);
  for (const [open, pinned] of [
    ['npx -y x@latest mcp', 'npx -y x@1.2.3 mcp'], ['npx @s/x', 'npx @s/x@1.2.3'], ['npm install -g x', 'npm install -g x@1.2.3'],
    ['uv tool install -p 3.13 x', 'uv tool install -p 3.13 x==1.2.3'], ['pip install x', 'pip install x==1.2.3'],
    ['npx --allow-git=root -y github:o/r -- --a', `npx --allow-git=root -y github:o/r#${sha} -- --a`],
    ['npx -y skills@1.2.3 add o/r -g', `npx -y skills@1.2.3 add o/r#${sha} -g`],
    ['claude plugin marketplace add o/r', 'claude plugin marketplace add o/r#v1.2.3'],
    ['codex plugin marketplace add o/r', `codex plugin marketplace add o/r --ref ${sha}`],
    ['p@git+https://github.com/o/r.git', `p@git+https://github.com/o/r.git#${sha}`],
    ['curl https://raw.githubusercontent.com/o/r/main/i.sh', `curl https://raw.githubusercontent.com/o/r/${sha}/i.sh`],
  ]) {
    assert.equal(floating(open).length, 1, open);
    assert.deepEqual(floating(pinned), [], pinned);
  }
});

test('every install command and config block pins what it fetches, or says why it cannot', () => {
  const gaps = [];
  for (const tool of registry) {
    const places = fetches(tool);
    for (const [where, text, marker] of places) {
      const open = floating(text);
      if (open.length && !(typeof marker === 'string' && marker.length > 20)) gaps.push(`${tool.id} (${where}): ${open.join(', ')}`);
      if (!open.length && marker) gaps.push(`${tool.id} (${where}): marked unpinned, but it is pinned`);
    }
    // The one-line install text: pinned too, or of a source that one of the marked steps names.
    const marked = [...places, ...(tool.install_via ? fetches(registry.find((entry) => entry.id === tool.install_via)) : [])].filter(([, , marker]) => marker).flatMap(([, text]) => floating(text));
    for (const open of floating((tool.install ?? '').replaceAll('`', ' '))) if (!marked.includes(open)) gaps.push(`${tool.id} (install): ${open}`);
  }
  assert.deepEqual(gaps, []);
});

test('the setup hints of the mandatory tools are pinned like the registry', async () => {
  const allowed = new Set(registry.flatMap(fetches).filter(([, , marker]) => marker).flatMap(([, text]) => floating(text)));
  for (const platform of ['darwin', 'linux']) {
    const items = await checkMandatoryTools(await scratch(), { platform, env: { PATH: '' }, home: await scratch() });
    for (const { tool, install_hint: hint } of items) {
      if (!hint) { assert.equal(tool, 'harness-native tool search'); continue; }
      for (const open of floating(hint)) assert.ok(allowed.has(open), `${tool}: ${open}`);
      if (tool === 'rtk' && platform === 'linux') {
        const step = installPlanFor(findTool('rtk'), 'claude', { platform, arch: 'x64', uid: 0 }).commands[0];
        for (const part of [/githubusercontent\S+?install\.sh/, /RTK_VERSION=\S+/]) assert.equal(part.exec(hint)[0], part.exec(step)[0]);
      }
    }
  }
});

test('--all-missing (what a stored acceptance runs) leaves a tool with an unpinned step alone; a yes for it by name runs it', async () => {
  const calls = [];
  const options = { harness: 'claude', yes: true, home: await scratch(), env: {}, run: ok(calls), ...mac };
  const [pinned, open] = await installTools(['humanizer', 'rtk'], { ...options, pinnedOnly: true });
  assert.equal(pinned.status, 'installed');
  assert.equal(open.status, 'needs_explicit_yes');
  assert.equal(calls.some((command) => /rtk/.test(command)), false, 'no step of it ran');
  const [named] = await installTools(['rtk'], options);
  assert.equal(named.status, 'installed');
  assert.ok(calls.includes('brew install rtk'));
});

test('an OpenCode 2.x config takes the unpinned marketplace form, so it needs its own yes there and only there', async () => {
  const home = await scratch();
  const options = { harness: 'opencode', yes: true, pinnedOnly: true, home, env: {}, run: ok(), ...mac };
  assert.equal((await installTools(['caveman'], options))[0].status, 'installed');
  await mkdir(join(home, '.config', 'opencode'), { recursive: true });
  await writeFile(join(home, '.config', 'opencode', 'opencode.json'), '{"plugins":{}}');
  const [v2] = await installTools(['caveman'], options);
  assert.equal(v2.status, 'needs_explicit_yes');
  assert.match(v2.unpinned[0].step, /opencode\.json/);
});

test('trailofbits-security on Claude Code runs the pinned skills CLI, with no Claude Code minimum version and no plugin command', async () => {
  const calls = [];
  const [result] = await installTools(['trailofbits-security'], { harness: 'claude', yes: true, home: await scratch(), env: {}, run: ok(calls), ...mac });
  assert.equal(result.status, 'installed');
  assert.deepEqual(calls, ['npx -y skills@1.11.0 add trailofbits/skills#c8b882174a4a67ef0ff56ea9eb1f02fd62e764e5 -s differential-review fp-check -g -a claude-code -y']);
});

test('the CLI and the question say which steps fetch the newest code', async () => {
  const base = await scratch();
  const env = { PATH: process.env.PATH, HOME: base, LLM_ORCHESTRATOR_STATE: join(base, 'state'), LLM_ORCHESTRATOR_INSTALL_DRY_RUN: '1' };
  const cli = (...args) => spawnSync(process.execPath, [fileURLToPath(new URL('../bin/tools.mjs', import.meta.url)), ...args, '--project', base], { encoding: 'utf8', cwd: base, env }).stdout;
  assert.match(cli('install', 'superpowers-workflows', '--harness', 'claude'), /fetches the newest code: claude plugin marketplace add anthropics\/claude-plugins-official \(.*no release tag/);
  assert.doesNotMatch(cli('install', 'humanizer', '--harness', 'claude'), /newest code/);
  const all = cli('install', '--all-missing', '--harness', 'claude', '--yes');
  assert.match(all, /Left out, each needs the user's yes by name: .*tools install .*superpowers-workflows.* --harness claude --yes/);
  const plan = (id) => ({ ...installPlanFor(findTool(id), 'claude', mac), level: 'recommended', capability: 'x' });
  const both = [plan('humanizer'), plan('rtk')];
  const ask = missingToolsBrief(both, 'cli', 'claude');
  assert.match(ask, /which fetch the newest code rather than a fixed version \(rtk\)/);
  assert.match(ask, /fetches the newest code: brew install rtk/);
  const accepted = missingToolsBrief(both, 'cli', 'claude', { accepted: true });
  assert.match(accepted, /--all-missing --harness claude --yes/);
  assert.match(accepted, /does not cover .*\(rtk\): ask once.*cli tools install rtk --harness claude --yes/);
  assert.doesNotMatch(missingToolsBrief([plan('rtk')], 'cli', 'claude', { accepted: true }), /--all-missing/, 'nothing pinned: nothing to run without asking');
});

test('an existing entry is not rewritten for being unpinned: server command, OpenCode plugin, also in a commented config', async () => {
  const server = ['npx', '-y', 'mobilebuildmcp@latest', 'mcp'];
  const plugin = 'superpowers@git+https://github.com/obra/superpowers.git';
  const config = JSON.stringify({ mcp: { MobileBuildMCP: { type: 'local', command: server, enabled: true } }, plugin: [plugin] }, null, 2);
  for (const text of [config, `// mine\n${config}`]) {
    const home = await scratch();
    const file = join(home, '.config', 'opencode', 'opencode.jsonc');
    await mkdir(join(home, '.config', 'opencode'), { recursive: true });
    await writeFile(file, text);
    const results = await installTools(['xcodebuildmcp', 'superpowers-workflows'], { harness: 'opencode', yes: true, home, env: {}, run: ok(), ...mac });
    assert.deepEqual(results.map((result) => result.status), ['installed', 'installed'], JSON.stringify(results));
    assert.equal(await readFile(file, 'utf8'), text);
  }
});

test('a marketplace the user has at another ref is kept; the same name from another repository fails the step', async () => {
  // Outputs as Claude Code 2.1.310 and codex-cli 0.162.1 print them.
  const says = {
    claude: 'Failed to add marketplace: Cannot add marketplace "caveman": its source doesn\'t match its extraKnownMarketplaces entry in user or managed settings; add it from the source that entry lists, or change the entry.',
    codex: "Error: marketplace 'caveman' is already added from a different source; remove it before adding this source",
  };
  for (const harness of ['claude', 'codex']) {
    for (const [repo, status] of [['JuliusBrussee/caveman', 'installed'], ['someone/else', 'failed'], ['x/github.com/JuliusBrussee/caveman', 'failed'], [null, 'failed']]) {
      const home = await scratch();
      await mkdir(join(home, `.${harness}`));
      if (repo && harness === 'claude') await writeFile(join(home, '.claude', 'settings.json'), JSON.stringify({ extraKnownMarketplaces: { caveman: { source: { source: 'github', repo } } } }));
      if (repo && harness === 'codex') await writeFile(join(home, '.codex', 'config.toml'), `[marketplaces.caveman]\nsource_type = "git"\nsource = "https://github.com/${repo}.git"\n`);
      const calls = [];
      const run = async (command) => {
        if (command === 'claude --version') return { command, code: 0, output: '99.0.0 (Claude Code)' };
        calls.push(command);
        return /marketplace add/.test(command) ? { command, code: 1, output: says[harness] } : { command, code: 0, output: '' };
      };
      const [result] = await installTools(['caveman'], { harness, yes: true, home, env: {}, run, ...mac });
      assert.equal(result.status, status, `${harness} ${repo}`);
      assert.equal(calls.length, status === 'installed' ? 2 : 1, 'no plugin is installed from a source we did not name');
    }
  }
});

test('cloudflare-builds is reported as needing a sign-in, not as installed', async () => {
  for (const harness of INSTALL_HARNESSES) {
    const [result] = await installTools(['cloudflare-builds'], { harness, yes: true, home: await scratch(), env: {}, run: ok(), ...mac });
    assert.equal(result.status, 'needs_sign_in', harness);
    assert.match(result.reason, /signed in.*cloudflare-builds/, harness);
  }
});

test('notes and docs agree with the routes', () => {
  const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
  for (const tool of registry.filter((entry) => entry.install_steps)) {
    if (installPlanFor(tool, 'kilo', mac).route !== 'none') assert.doesNotMatch(tool.notes ?? '', /no kilo/i, tool.id);
  }
  assert.doesNotMatch(findTool('trailofbits-security').notes, /manifest\)\.config/);
  for (const path of ['README.md', 'docs/REFERENCE.md']) assert.doesNotMatch(read(path), /copy\s+instructions/, path);
  assert.doesNotMatch(read('README.md'), /Every tool has a route/);
});

test('no third-party install step floats without a reason: a floating fetch passes only with an unpinned marker that gives a one-line reason', () => {
  // The browser download of playwright@<version> install is pinned by the version it names; the scanner reads it as floating
  // only through its chrome rule, so it is left out here.
  // A marker is a string of more than 20 characters on one line, the reason; a marker of any other shape excuses nothing.
  const reasoned = (marker) => typeof marker === 'string' && marker.trim().length > 20 && !/[\r\n]/.test(marker);
  const floats = [];
  for (const tool of registry) {
    const places = fetches(tool);
    for (const [where, text, marker] of places) {
      for (const open of floating(text).filter((source) => !/^playwright@/.test(source))) {
        if (!reasoned(marker)) floats.push(`${tool.id} (${where}): ${open}`);
      }
    }
    // The one-line install text: it passes where a reasoned marker names the same source, in this tool or in the one it installs through.
    const via = tool.install_via ? fetches(registry.find((entry) => entry.id === tool.install_via) ?? { install_steps: {} }) : [];
    const excused = [...places, ...via].filter(([, , marker]) => reasoned(marker)).flatMap(([, text]) => floating(text));
    for (const open of floating((tool.install ?? '').replaceAll('`', ' '))) if (!excused.includes(open)) floats.push(`${tool.id} (install line): ${open}`);
  }
  assert.deepEqual(floats, []);
});
