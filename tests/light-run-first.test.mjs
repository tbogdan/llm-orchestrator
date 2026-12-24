// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// Every entry text offers the light run before it asks for the skill, keeps its limits and does not grow;
// an install of the present release is still ours on update; SKILL.md and protocol.md stay under one size.
import './state-preload.mjs';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';

import * as claude from '../adapters/claude/index.mjs';
import * as codex from '../adapters/codex/index.mjs';
import * as kilo from '../adapters/kilo/index.mjs';
import * as opencode from '../adapters/opencode/index.mjs';
import { AGENTS_SENTENCE, bridgeContent, globalSentence } from '../lib/adapter-renderer.mjs';
import { denialFor, entrypointNoticeFor, nudgeFor, parseRunCommand } from '../lib/flow-gate.mjs';
import { applyInstallation } from '../lib/installation.mjs';
import { sandbox } from './install-fixture.mjs';

const read = (name) => readFileSync(join(import.meta.dirname, '..', name), 'utf8');
const bytes = (text) => Buffer.byteLength(text);

const LIGHT = 'run start --light --type';
// The names a load instruction has to carry, so their place is the place of that instruction.
const SKILL_TOOL_NAME = 'llm-orchestrator:orchestrate-core';
const BRIDGE_PATH = '.agents/skills/orchestrate/SKILL.md';
const RISK_AREAS = ['risk area', 'auth', 'payments', 'migrations', 'security', 'production'];
const SCOPE = [...RISK_AREAS, 'feature', 'one cause', 'public interface', 'few files'];

const body = bridgeContent.slice(bridgeContent.indexOf('\n---\n') + 5);

function lightBefore(text, loadName) {
  const light = text.indexOf(LIGHT);
  const load = text.indexOf(loadName);
  assert.ok(light !== -1, `the light run command is missing: ${text}`);
  assert.ok(load !== -1, `the load instruction (${loadName}) is missing: ${text}`);
  assert.ok(light < load, `the load instruction (${loadName}, at ${load}) comes before the light run command (at ${light})`);
}

function holds(text, needles) {
  for (const needle of needles) assert.ok(text.includes(needle), `the limit "${needle}" is gone from: ${text}`);
}

// ------------------------------------------------------------------ the light run comes first
test('the project instruction offers the light run before it asks for the skill', () => {
  lightBefore(AGENTS_SENTENCE, BRIDGE_PATH);
});

test('the user-wide instruction offers the light run before it asks for the skill', () => {
  lightBefore(globalSentence('~/x/SKILL.md'), SKILL_TOOL_NAME);
  lightBefore(globalSentence('~/x/SKILL.md'), '~/x/SKILL.md');
});

test('the session-start text for an unloaded skill offers the light run before it asks for the skill', () => {
  lightBefore(nudgeFor(undefined, { loadEntrypoint: true }), SKILL_TOOL_NAME);
});

test('control: the bridge offers the light run before it asks for the skill', () => {
  lightBefore(body, '`orchestrate-core` skill');
});

test('control: the first-prompt notice offers the light run before it asks for the skill', () => {
  lightBefore(entrypointNoticeFor(), SKILL_TOOL_NAME);
});

test('SKILL.md offers the light run before it sends the reader to the protocol', () => {
  lightBefore(read('SKILL.md'), '](protocol.md');
});

test('control: protocol.md offers the light run above its first section', () => {
  lightBefore(read('protocol.md'), '\n## ');
});

const LOAD_SENTENCE = 'Load and follow the `orchestrate-core` skill';

test('the task command of every harness offers the light run before it asks for the skill, and no other command offers it', () => {
  for (const [harness, commands] of Object.entries({ claude: claude.commands, codex: codex.prompts, opencode: opencode.commands, kilo: kilo.commands })) {
    const isTask = ({ path }) => path.split('/').at(-1) === 'task.md';
    const task = commands.filter(isTask);
    assert.equal(task.length, 1, `${harness} has one task command: ${commands.map(({ path }) => path).join(', ')}`);
    lightBefore(task[0].content, LOAD_SENTENCE);
    for (const { path, content } of commands.filter((entry) => !isTask(entry))) assert.ok(!content.includes(LIGHT), `${harness}: ${path}`);
  }
  lightBefore(read('commands/task.md'), LOAD_SENTENCE);
});

// ------------------------------------------------------------------ the same limits
test('control: every short instruction keeps the risk areas the light run may not touch', () => {
  for (const text of [AGENTS_SENTENCE, globalSentence('~/x/SKILL.md'), body]) holds(text, [LIGHT, ...RISK_AREAS]);
});

test('control: every hook text that offers the light run keeps all its limits', () => {
  for (const text of [entrypointNoticeFor(), nudgeFor(), nudgeFor(undefined, { loadEntrypoint: true })]) holds(text, [LIGHT, ...SCOPE]);
});

const NOT_FEATURE = 'not a new feature';

test('every text that offers the light run says that a new feature cannot take it', () => {
  // The rule the texts state: the CLI gives a FEATURE no light run, and gives one to a BUG_FIX.
  assert.equal(parseRunCommand('llm-orchestrator run start --light --type FEATURE'), null);
  assert.ok(parseRunCommand('llm-orchestrator run start --light --type BUG_FIX')?.light);
  const texts = {
    'project instruction': AGENTS_SENTENCE,
    'user-wide instruction': globalSentence('~/x/SKILL.md'),
    'first-prompt notice': entrypointNoticeFor(),
    'start text': nudgeFor(),
    'start text, skill not loaded': nudgeFor(undefined, { loadEntrypoint: true }),
    'refusal without a run': denialFor(undefined, 'no_run_work', {}),
    'refusal without the skill': denialFor(undefined, 'no_skill', {}),
  };
  for (const [name, text] of Object.entries(texts)) {
    assert.ok(text.includes(LIGHT), `${name} offers it: ${text}`);
    assert.ok(text.includes(NOT_FEATURE), `${name}: ${text}`);
  }
  // Every paragraph or list item of a shipped text that gives the start command to the reader.
  const files = execFileSync('git', ['ls-files', '*.md'], { cwd: join(import.meta.dirname, '..'), encoding: 'utf8' }).split('\n')
    .filter((name) => name && !name.startsWith('tests/'));
  const offers = [['the bridge', bridgeContent], ...files.map((name) => [name, read(name)])]
    .flatMap(([name, text]) => text.split(/\n\s*\n|\n(?=- )/).filter((part) => part.includes(`${LIGHT} <TYPE>`)).map((part) => [name, part.replace(/\s+/g, ' ')]));
  for (const name of ['the bridge', 'SKILL.md', 'protocol.md', 'commands/task.md', 'docs/REFERENCE.md']) assert.ok(offers.some(([from]) => from === name), `${name} offers it`);
  for (const [name, part] of offers) assert.ok(part.includes(NOT_FEATURE) || part.includes('`FEATURE`'), `${name}: ${part}`);
});

test('control: the hook texts of a session that may not go light still do not offer it', () => {
  for (const loadEntrypoint of [false, true]) {
    const text = nudgeFor(undefined, { loadEntrypoint, noLight: true });
    assert.ok(!text.includes('--light'), text);
    assert.equal(text.includes(SKILL_TOOL_NAME), loadEntrypoint, text);
  }
});

test('control: the light run rules of SKILL.md and protocol.md keep their limits', () => {
  const skill = read('SKILL.md');
  const start = skill.indexOf('\n## Light run');
  assert.ok(start !== -1, 'the Light run section is gone');
  const section = skill.slice(start, skill.indexOf('\n## ', start + 4)).replace(/\s+/g, ' ');
  holds(section, ['risk area', 'auth', 'payments', 'schema-migration', 'security', 'secrets', 'deploy', 'production', 'public interface', 'FEATURE', 'fourth file', 'subagent']);
  const protocol = read('protocol.md').replace(/\s+/g, ' ');
  holds(protocol, ['no risk area', 'SKILL.md#light-run']);
});

// ------------------------------------------------------------------ a rule that moved has a place, and protocol.md names it
test('protocol.md names the place of every rule it does not state itself, and that heading is there', () => {
  const protocol = read('protocol.md');
  const places = [
    ['SKILL.md#work-items', 'SKILL.md', '## Work items'],
    ['SKILL.md#definition-of-done', 'SKILL.md', '## Definition of done'],
    ['policies/verification.md#reviewer-grammar-the-one-place-its-tokens-are-named', 'policies/verification.md', '## Reviewer grammar (the one place its tokens are named)'],
    ['policies/verification.md#minor-findings-concerns-and-out-of-scope-calls', 'policies/verification.md', '## Minor findings, concerns and out-of-scope calls'],
    ['policies/security-review-checklist.md', 'policies/security-review-checklist.md', '# '],
    ['policies/learning.md', 'policies/learning.md', '# '],
    ['policies/dispatch.md', 'policies/dispatch.md', '# '],
  ];
  for (const [link, file, heading] of places) {
    assert.ok(protocol.includes(link), `protocol.md no longer names ${link}`);
    assert.ok(`\n${read(file)}`.includes(`\n${heading}`), `${file} has no heading "${heading}"`);
  }
});

// ------------------------------------------------------------------ no text grows (bytes of release 1.12.31)
test('control: no entry text is longer than in release 1.12.31', () => {
  const texts = {
    'project instruction': [AGENTS_SENTENCE, 320],
    'bridge': [bridgeContent, 1452],
    'user-wide instruction': [globalSentence('~/x/SKILL.md'), 608],
    'first-prompt notice': [entrypointNoticeFor(), 801],
    'start text': [nudgeFor(), 641],
    'start text, skill not loaded': [nudgeFor(undefined, { loadEntrypoint: true }), 975],
    'start text, no light run': [nudgeFor(undefined, { noLight: true }), 355],
    'start text, skill not loaded, no light run': [nudgeFor(undefined, { loadEntrypoint: true, noLight: true }), 637],
  };
  for (const [name, [text, limit]] of Object.entries(texts)) assert.ok(bytes(text) <= limit, `${name}: ${bytes(text)} bytes, was ${limit}`);
});

test('SKILL.md and protocol.md are at most 49,900 bytes together', () => {
  const size = bytes(read('SKILL.md')) + bytes(read('protocol.md'));
  assert.ok(size <= 49_900, `${size} bytes`);
});

// ------------------------------------------------------------------ an install of 1.12.31 is still ours
// What release 1.12.31 wrote, word for word. It stays as it is when the sentences change.
const OLD_AGENTS = 'Mandatory — before planning or executing work, load and follow the [orchestration entrypoint](.agents/skills/orchestrate/SKILL.md). Exception: a single-part task with no risk area (auth, payments, migrations, security, production) may instead open `llm-orchestrator run start --light --type <TYPE>` without loading it.';
const oldGlobal = (skillPath) => `Mandatory — in every project, before planning or executing work, load and follow the \`orchestrate-core\` skill (Claude Code: the Skill tool, \`orchestrate-core\` or \`llm-orchestrator:orchestrate-core\`; otherwise the installed skill at \`${skillPath}\`, or a project's own bridge \`.agents/skills/orchestrate/SKILL.md\`), then classify the request and open a run. Exception: a single-part task with no risk area (auth, payments, migrations, security, production) may instead open \`llm-orchestrator run start --light --type <TYPE>\` without loading it. A project opts out with a \`.orchestrator-off\` file in its root.`;
const OLD_BRIDGE = `---
name: orchestrate
description: Load the installed portable orchestration core before task work
---
<!-- llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving -->

# Orchestration entrypoint

Exception: a single-part task with no risk area (auth, payments, migrations, security, production) may open \`llm-orchestrator run start --light --type <TYPE>\` without loading anything.

Mandatory — this gate is observed before any planning or execution step. Discover the installed global \`orchestrate-core\` skill through this harness and load it before planning or executing work. If it is unavailable, declare the gap first and recommend installing it once; do not claim the core skill was loaded when it is unavailable. Continue with the native workflow only in explicitly declared degraded mode, and only after an explicit user refusal — never silently. Declared degraded mode means every plan, handoff and final report carries a \`degraded: <item>\` line naming the missing mandatory item and what it would have guaranteed.

Ask the user only through this harness's native question mechanism, batched into one question at the decision point — never free text at the end of a message. No answer means \`blocked_pending_user\`, never implied approval.

Use the \`orchestrate\` skill with the intent \`task\`, \`plan\`, \`status\`, \`cancel\`, or \`verify\` when the harness does not provide a matching native command.
`;

const sha = (text) => createHash('sha256').update(text).digest('hex');
const count = (text, part) => text.split(part).length - 1;
const spanOf = (kind, sentence) => `<!-- orchestrate-core:${kind}:begin -->\n${sentence}\n<!-- orchestrate-core:${kind}:end -->`;

/** Turns what this code just installed into what 1.12.31 installed: the file, and what the manifest records of it. */
async function asReleased(manifestPath, path, absolute, content, span = null) {
  await writeFile(absolute, content);
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  for (const entry of manifest.files.filter((file) => file.path === path && file.scope !== 'skills')) entry.hash = sha(content);
  const spans = manifest.spans.filter((entry) => entry.path === path);
  assert.equal(spans.length, span === null ? 0 : 1, `spans recorded for ${path}`);
  for (const entry of spans) Object.assign(entry, { span, hash: sha(span) });
  await writeFile(manifestPath, `${JSON.stringify(manifest)}\n`);
}

test('control: an update replaces the project texts of release 1.12.31 and leaves one copy', async (t) => {
  const box = await sandbox(t);
  const options = box.options({ harnesses: ['claude', 'codex', 'opencode', 'kilo'] });
  const first = await applyInstallation(options);
  const agents = join(box.project, 'AGENTS.md');
  const bridge = join(box.project, BRIDGE_PATH);
  const span = spanOf('agents', OLD_AGENTS);
  await asReleased(first.manifestPath, 'AGENTS.md', agents, `# Application\n\n${span}\n\n# Parent text\n`, span);
  await asReleased(first.manifestPath, BRIDGE_PATH, bridge, OLD_BRIDGE);

  const updated = await applyInstallation(options);

  assert.deepEqual(updated.conflicts, []);
  const text = await readFile(agents, 'utf8');
  assert.equal(text, `# Application\n\n${spanOf('agents', AGENTS_SENTENCE)}\n\n# Parent text\n`);
  assert.equal(count(text, LIGHT), 1);
  assert.equal(await readFile(bridge, 'utf8'), bridgeContent);
});

test('control: an update replaces the user-wide instruction of release 1.12.31 and leaves one copy', async (t) => {
  const box = await sandbox(t);
  const options = box.options({ global: true, project: undefined, harnesses: ['claude', 'codex', 'opencode', 'kilo'] });
  const first = await applyInstallation(options);
  const skillPath = '~/.agents/skills/orchestrate-core/SKILL.md';
  const span = spanOf('global', oldGlobal(skillPath));
  const files = ['.claude/CLAUDE.md', '.codex/AGENTS.md', '.config/opencode/AGENTS.md', '.config/kilo/AGENTS.md'];
  for (const path of files) await asReleased(first.manifestPath, path, join(box.home, path), `# Mine\n\n${span}\n\n# Also mine\n`, span);

  const updated = await applyInstallation(options);

  assert.deepEqual(updated.conflicts, []);
  for (const path of files) {
    const text = await readFile(join(box.home, path), 'utf8');
    assert.equal(text, `# Mine\n\n${spanOf('global', globalSentence(skillPath))}\n\n# Also mine\n`, path);
    assert.equal(count(text, LIGHT), 1, path);
  }
});
