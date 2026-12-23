// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
import './state-preload.mjs';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  builtinTypePattern, canonicalHarness, DEFAULT_HARNESS, HARNESS_IDS, HARNESSES, hasFlag, instructionFileNames,
  projectSkillDirectories, sessionIdOf, sessionKeyNames, toolNames,
} from '../lib/harness.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const IDS = ['claude', 'codex', 'opencode', 'kilo'];

/**
 * Lines that still key an object, a Set or an array by two or more of the four harness ids, or key one id in a
 * multi-line table. Each one must be listed in ALLOW with a reason: a table that is not the harness table is a copy.
 */
const ALLOW = [
  // adapter-renderer: globalTargets places each harness's instruction and hook files inside its config folder (not a
  // project path). The folder itself is the table's configDirEnv/configDirDefault; the file names stay here. Follow-up t469.
  { file: 'lib/adapter-renderer.mjs', match: 'codex: {instructions: at(codex.dir', reason: 'global instruction and hook paths relative to the config folder' },
  { file: 'lib/adapter-renderer.mjs', match: 'claude: {instructions: at(claude.dir', reason: 'global instruction and hook paths relative to the config folder' },
  { file: 'lib/adapter-renderer.mjs', match: 'opencode: {instructions: at(config.dir', reason: 'global instruction and hook paths relative to the config folder' },
  { file: 'lib/adapter-renderer.mjs', match: 'kilo: {instructions: at(config.dir', reason: 'global instruction and hook paths relative to the config folder' },
  // adapter-renderer: the command bodies per harness come from adapters/<harness>/; the table holds only the folder.
  { file: 'lib/adapter-renderer.mjs', match: 'const commands = {claude: claudeCommands', reason: 'command bodies imported from adapters/<harness>, keyed by harness' },
  // first-run: home folders are computed by this module's own env helpers (configHome, codexHomeDir); the project
  // markers now come from the table. Follow-up t469: move the env helpers into lib/harness.mjs.
  { file: 'lib/first-run.mjs', match: "codex: (home = homedir()) => resolve(home, '.agents', 'skills')", reason: 'home skill root depends on first-run env helpers (follow-up t469)' },
  { file: 'lib/first-run.mjs', match: "claude: (home = homedir()) => resolve(home, '.claude', 'skills')", reason: 'home skill root depends on first-run env helpers (follow-up t469)' },
  { file: 'lib/first-run.mjs', match: "opencode: (home = homedir()) => resolve(home, '.config', 'opencode', 'skills')", reason: 'home skill root depends on XDG helper (follow-up t469)' },
  { file: 'lib/first-run.mjs', match: "kilo: (home = homedir()) => resolve(home, '.kilo', 'skills')", reason: 'home skill root (follow-up t469)' },
  { file: 'lib/first-run.mjs', match: "claude: () => [join(homedir(), '.claude')]", reason: 'home folder of the harness (follow-up t469)' },
  { file: 'lib/first-run.mjs', match: 'codex: () => [codexHomeDir()]', reason: 'home folder depends on CODEX_HOME helper (follow-up t469)' },
  { file: 'lib/first-run.mjs', match: "opencode: () => [join(configHome(), 'opencode')]", reason: 'home folder depends on XDG helper (follow-up t469)' },
  { file: 'lib/first-run.mjs', match: "kilo: () => [join(homedir(), '.kilo'), join(configHome(), 'kilo')]", reason: 'home folders depend on XDG helper (follow-up t469)' },
  // flow-gate: the claude CLI commands the gate accepts without a role (a command grammar, not a harness fact).
  { file: 'lib/flow-gate.mjs', match: "claude: (args) => (args[0] === 'plugin'", reason: 'claude CLI command grammar of the gate (follow-up t469)' },
  // flow-gate: `codex` is a boolean field of the parsed event, not a per-harness table.
  { file: 'lib/flow-gate.mjs', match: 'codex: fromCodex(payload),', reason: 'boolean event field, not a table' },
  // harness-listings / mcp-check: model-listing readers and MCP config file names (theme F, t471; follow-up t469).
  { file: 'lib/harness-listings.mjs', match: 'claude: {', reason: 'listing reader per harness (t471)' },
  { file: 'lib/harness-listings.mjs', match: 'opencode: {', reason: 'listing reader per harness (t471)' },
  { file: 'lib/harness-listings.mjs', match: 'kilo: { url:', reason: 'listing URL and reader (t471)' },
  { file: 'lib/mcp-check.mjs', match: "for (const name of ['kilo', 'opencode'])", reason: 'MCP config file names per harness (follow-up t469)' },
  // discover-models: help text, and the per-file readers of each harness's configuration (format-specific parsers).
  { file: 'bin/discover-models.mjs', match: 'claude: ask what each Claude Code alias runs', reason: 'help text' },
  { file: 'bin/discover-models.mjs', match: 'codex, opencode, kilo: read the free local model listing', reason: 'help text' },
  { file: 'bin/discover-models.mjs', match: "claude: [['.claude/settings.json', readClaudeSettings]]", reason: 'configuration files with their format-specific readers' },
  { file: 'bin/discover-models.mjs', match: "codex: [['.codex/models_cache.json', readCodexModelsCache]", reason: 'configuration files with their format-specific readers' },
  { file: 'bin/discover-models.mjs', match: "opencode: [['.config/opencode/opencode.json', readOpenCodeConfig]", reason: 'configuration files with their format-specific readers' },
  { file: 'bin/discover-models.mjs', match: 'kilo: [', reason: 'configuration files with their format-specific readers' },
];

function walk(dir) {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return walk(path);
    return path.endsWith('.mjs') ? [path] : [];
  });
}

function flaggedLines() {
  const keyPattern = new RegExp(`(^|[^\\w.])['"]?(${IDS.join('|')})['"]?\\s*:(?!:)`, 'g');
  const listPattern = /\[[^\]]*\]/g;
  const idInList = new RegExp(`['"](${IDS.join('|')})['"]`, 'g');
  const found = [];
  for (const file of [...walk(join(ROOT, 'lib')), ...walk(join(ROOT, 'bin'))]) {
    const rel = relative(ROOT, file);
    if (rel === 'lib/harness.mjs') continue;
    readFileSync(file, 'utf8').split('\n').forEach((line, index) => {
      if (/^\s*(case\s|\/\/|\/\*|\*)/.test(line)) return;
      const keyed = [...line.matchAll(keyPattern)].some((match) => !line.slice(0, match.index).includes('?'));
      const listed = [...line.matchAll(listPattern)].some((match) => new Set([...match[0].matchAll(idInList)].map((m) => m[1])).size >= 2);
      if (keyed || listed) found.push({ file: rel, line: index + 1, text: line.trim() });
    });
  }
  return found;
}

const REQUIRED_STRINGS = ['id', 'agentDir', 'agentFormat', 'configDirEnv', 'configDirDefault'];
const REQUIRED_LISTS = ['aliases', 'instructionFiles', 'builtinAgents', 'renamedAgents', 'builtinAgentTypes', 'sessionEnv', 'editTools', 'dispatchTools', 'questionTools', 'projectSkillDirs', 'projectMarkers'];
const REQUIRED_FLAGS = ['isDefault', 'delegates', 'pluginRoles', 'stopDelivering', 'quietOnStop'];

test('every harness id in the table has all its required fields', () => {
  assert.deepEqual(HARNESS_IDS, ['codex', 'claude', 'opencode', 'kilo']);
  assert.equal(Object.isFrozen(HARNESSES), true);
  for (const id of HARNESS_IDS) {
    const record = HARNESSES[id];
    assert.equal(record.id, id, `${id}: id field`);
    for (const key of REQUIRED_STRINGS) assert.equal(typeof record[key], 'string', `${id}.${key} is a string`);
    for (const key of REQUIRED_LISTS) assert.ok(Array.isArray(record[key]), `${id}.${key} is an array`);
    for (const key of REQUIRED_FLAGS) assert.equal(typeof record[key], 'boolean', `${id}.${key} is a boolean`);
    assert.ok(record.aliases.includes(id), `${id} is one of its own aliases`);
    assert.ok(['claude', 'opencode', 'kilo'].includes(record.agentFormat), `${id} agent format`);
    assert.ok(record.commandDir === null || typeof record.commandDir === 'string', `${id}.commandDir`);
    assert.ok(record.flowHook === null || (typeof record.flowHook.path === 'string' && ['json-hooks', 'flow-plugin'].includes(record.flowHook.kind)), `${id}.flowHook`);
    assert.ok(record.instructionFiles.length > 0, `${id} has an instruction file`);
    assert.ok(record.editTools.length > 0 && record.dispatchTools.length > 0, `${id} names its edit and dispatch tools`);
    assert.ok(record.projectSkillDirs.length > 0 && record.projectMarkers.length > 0, `${id} has project folders`);
  }
  assert.equal(HARNESS_IDS.filter((id) => HARNESSES[id].isDefault).length, 1, 'exactly one default harness');
  assert.equal(DEFAULT_HARNESS, 'claude');
  const aliases = HARNESS_IDS.flatMap((id) => HARNESSES[id].aliases);
  assert.equal(new Set(aliases).size, aliases.length, 'an alias names one harness only');
});

test('the accessors give the same answers the per-module tables gave', () => {
  assert.equal(canonicalHarness('claude-code'), 'claude');
  assert.equal(canonicalHarness('CodexCLI'), 'codex');
  assert.equal(canonicalHarness('kilocode'), 'kilo');
  assert.equal(canonicalHarness('nope'), null);
  assert.equal(toolNames('editTools').size, 7);
  assert.equal(toolNames('dispatchTools').size, 5);
  assert.equal(toolNames('questionTools').size, 4);
  assert.deepEqual(instructionFileNames(), ['AGENTS.override.md', 'AGENTS.md', 'CLAUDE.md']);
  assert.deepEqual(sessionKeyNames(), ['LLM_ORCHESTRATOR_SESSION', 'CLAUDE_CODE_SESSION_ID', 'CLAUDE_SESSION_ID', 'CODEX_SESSION_ID', 'CODEX_THREAD_ID']);
  assert.equal(sessionIdOf({ CODEX_THREAD_ID: 't', CODEX_SESSION_ID: 's' }), 's');
  assert.equal(sessionIdOf({ CODEX_THREAD_ID: 't' }), 't');
  assert.equal(sessionIdOf({}), null);
  assert.deepEqual(projectSkillDirectories(), ['.claude/skills', '.agents/skills', '.codex/skills', '.opencode/skill', '.opencode/skills', '.kilo/skills', '.kilocode/skills']);
  assert.equal(hasFlag('claude', 'delegates'), true);
  assert.equal(hasFlag('opencode', 'delegates'), false);
  assert.equal(hasFlag('kilo', 'pluginRoles'), true);
  assert.equal(hasFlag('constructor', 'delegates'), false, 'no prototype key reads as a harness');
  assert.equal(builtinTypePattern('codex').test('Explorer'), true);
  assert.equal(builtinTypePattern('claude', { optional: true }).test(''), true);
});

test('no other lib/ or bin/ module keeps a literal per-harness table of the four ids', () => {
  const hits = flaggedLines();
  const unlisted = hits.filter((hit) => !ALLOW.some((entry) => entry.file === hit.file && hit.text.includes(entry.match)));
  assert.deepEqual(unlisted.map((hit) => `${hit.file}:${hit.line} ${hit.text.slice(0, 120)}`), [], 'a new per-harness literal: move it into lib/harness.mjs or allow-list it with a reason');
  const stale = ALLOW.filter((entry) => !hits.some((hit) => hit.file === entry.file && hit.text.includes(entry.match)));
  assert.deepEqual(stale.map((entry) => `${entry.file}: ${entry.match}`), [], 'an allow-list entry that no longer matches a line is stale: remove it');
  for (const entry of ALLOW) assert.ok(entry.reason.length > 0, `reason for ${entry.match}`);
});
