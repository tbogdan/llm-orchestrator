// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
import './state-preload.mjs';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { readFileSync } from 'node:fs';

import { applyConfigBlock, findTool, installPlanFor, installTools, INSTALL_HARNESSES, missingToolsBrief } from '../lib/tool-install.mjs';

const json = (path) => JSON.parse(readFileSync(new URL(`../${path}`, import.meta.url), 'utf8'));

test('every tool the gate reminds about, and every core tool, says where it comes from, why it matters and how it installs on every harness it supports', () => {
  const tools = json('registries/preferred-tools.json').tools;
  const required = new Set([
    ...json('registries/tool-use.json').rules.map((rule) => rule.tool),
    'mempalace', 'sequential-thinking', 'caveman', 'rtk', 'context7', 'exa-search', 'serena', 'impeccable', 'superpowers-workflows',
  ]);
  for (const id of required) {
    if (id === 'verification-before-completion') continue; // part of superpowers
    const tool = tools.find((entry) => entry.id === id);
    assert.ok(tool, `${id} is not registered`);
    assert.match(tool.source_url ?? '', /^https:\/\/(github\.com|oraios\.github\.io|impeccable\.style)\b/, `${id}: source_url must point at the official repository`);
    assert.ok(tool.license, `${id}: license`);
    assert.ok(tool.importance && tool.importance.length > 20, `${id}: importance`);
    assert.ok(tool.install_steps, `${id}: install_steps`);
    const covered = INSTALL_HARNESSES.filter((harness) => installPlanFor(tool, harness).supported);
    assert.ok(covered.includes('claude') && covered.includes('codex'), `${id}: Claude Code and Codex must have an install route (has ${covered.join(', ')})`);
  }
});

test('the plan for a harness lists the commands, and the config block where a harness has no installer', () => {
  const serena = findTool('serena');
  assert.deepEqual(installPlanFor(serena, 'claude').commands, ['command -v serena >/dev/null || uv tool install -p 3.13 serena-agent==2.1.0', 'serena init', 'serena setup claude-code']);
  const kilo = installPlanFor(findTool('context7'), 'kilo');
  assert.deepEqual(kilo.commands, []);
  assert.equal(kilo.manual.path, '~/.config/kilo/kilo.jsonc');
  assert.equal(findTool('using-superpowers').id, 'superpowers-workflows', 'the presence check names map to registry ids');
  assert.equal(findTool('exa').id, 'exa-search');
});

test('without --yes nothing runs; with it the steps run in order, stop at the first failure, and verify last', async () => {
  const ran = [];
  const run = async (command) => { ran.push(command); return { command, code: command.includes('serena init') ? 1 : 0, output: '' }; };
  const planned = await installTools(['serena'], { harness: 'claude', run });
  assert.equal(planned[0].status, 'planned');
  assert.deepEqual(ran, []);
  const failed = await installTools(['serena'], { harness: 'claude', yes: true, run });
  assert.equal(failed[0].status, 'failed');
  assert.deepEqual(ran, ['command -v serena >/dev/null || uv tool install -p 3.13 serena-agent==2.1.0', 'serena init'], 'stops at the failing step');
  ran.length = 0;
  const ok = await installTools(['rtk', 'nope'], { harness: 'codex', yes: true, run: async (command) => { ran.push(command); return { command, code: 0, output: '' }; } });
  assert.deepEqual(ok.map((result) => result.status), ['installed', 'unknown']);
  assert.equal(ok[0].verified, true);
  assert.equal(ran.at(-1), 'rtk gain', 'verify runs last');
});

test('a config block is merged into a plain JSON config with a backup, and into a JSONC file by insertion, comments kept', async () => {
  const home = await mkdtemp(join(tmpdir(), 'tool-install-'));
  await mkdir(join(home, '.config', 'opencode'), { recursive: true });
  await writeFile(join(home, '.config', 'opencode', 'opencode.json'), JSON.stringify({ theme: 'dark', mcp: { servers: { other: { type: 'local', command: ['x'] } } } }));
  const result = await applyConfigBlock({ path: '~/.config/opencode/opencode.json', block: { mcp: { servers: { context7: { type: 'remote', url: 'https://mcp.context7.com/mcp' } } } } }, { home, now: new Date('2026-12-02T00:00:00Z') });
  assert.equal(result.applied, true);
  const merged = JSON.parse(await readFile(join(home, '.config', 'opencode', 'opencode.json'), 'utf8'));
  assert.deepEqual(Object.keys(merged.mcp.servers).sort(), ['context7', 'other']);
  assert.equal(merged.theme, 'dark');
  assert.ok(result.backup.endsWith('.bak-2026-12-02'));
  await mkdir(join(home, '.config', 'kilo'), { recursive: true });
  await writeFile(join(home, '.config', 'kilo', 'kilo.jsonc'), '{\n  // mine\n  "mcp": {}\n}\n');
  // A commented file is merged by insertion only: the comments stay (t157); a value the user has is never changed.
  const jsonc = await applyConfigBlock({ path: '~/.config/kilo/kilo.jsonc', block: { mcp: { exa: { type: 'remote' } } } }, { home });
  assert.equal(jsonc.applied, true);
  assert.equal(jsonc.comments_kept, true);
  assert.match(await readFile(join(home, '.config', 'kilo', 'kilo.jsonc'), 'utf8'), /\/\/ mine[\s\S]*"exa"/, 'the comment stays');
  const differs = await applyConfigBlock({ path: '~/.config/kilo/kilo.jsonc', block: { mcp: { exa: { type: 'local' } } } }, { home });
  assert.equal(differs.applied, false, 'an entry that differs is left for a manual edit');
  const fresh = await applyConfigBlock({ path: '~/.config/kilo2/kilo.json', block: { mcp: { exa: { type: 'remote', enabled: true } } } }, { home });
  assert.equal(fresh.applied, true);
  assert.equal(fresh.backup, null);
});

test('the missing-tools brief says why each matters and where it comes from, asks first, and gives the one install command', () => {
  const missing = [{ ...installPlanFor(findTool('serena'), 'codex'), level: 'mandatory for this project', capability: 'code.semantic_edit' }];
  const text = missingToolsBrief(missing, 'node /x/cli.mjs', 'codex');
  assert.match(text, /Serena \(mandatory for this project\): Finds and edits code by symbol.*https:\/\/github\.com\/oraios\/serena/);
  assert.match(text, /ask once, through the question tool/);
  assert.match(text, /node \/x\/cli\.mjs tools install serena --harness codex --yes/);
  assert.match(text, /On a no, record it/);
  assert.equal(missingToolsBrief([], 'x'), null);
});
