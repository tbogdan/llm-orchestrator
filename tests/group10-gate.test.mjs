// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// Group 10, shard A: the gate rows A2..A7 (A1 moved to group10-generalist.test.mjs; the harness memory folder under the mandatory-tool
// hold, the close and routing refusal texts, a here-string at the start of a `bash -c` script, a version-only edit of
// package.json, `--norc` / `--noprofile`). Each relaxing row (A2, A6, A7) carries a table of what stays refused,
// written before the change. Gate rows go through `handleHook` in real temporary projects and homes.
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { link, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { denialFor, handleHook, normalizePayload, parseRoutingCalls } from '../lib/flow-gate.mjs';
import { requestPath } from '../lib/request-file.mjs';
import * as toolUse from '../lib/tool-use.mjs';

const denied = (output) => (output?.hookSpecificOutput?.permissionDecision === 'deny' ? output.hookSpecificOutput.permissionDecisionReason : null);
const said = (output) => output?.hookSpecificOutput?.additionalContext ?? '';
const { skippableIds, toolUseRules } = toolUse;
const versionOnlyEdit = (...args) => toolUse.versionOnlyEdit(...args);
const FIXER = 'llm-orchestrator:backend-fixer';
const SIMPLE = 'Add a slugify(text) function to src/slug.mjs: lowercase the text and join the words with dashes. Add a test for it.';
/** A request the router reads MODERATE: the mandatory memory tools are due, and their hold applies. */
const MODERATE = (() => {
  const parts = ['Implement the following interfaces.'];
  for (let index = 0; index < 2; index += 1) parts.push(`### Interface ${index}\n\`\`\`python\ndef handler_${index}(value, strict=False):\n    ...\n\`\`\`\nIt raises ValueError when the value is invalid.`);
  let text = parts.join('\n\n');
  while (Buffer.byteLength(text) < 3000) text += '\nThe behaviour is described in prose here, with the surrounding context of the product.';
  return text;
})();

/** Every tool skipped but review, delegation and the ones named in `keep` (rule ids). */
function skipsBut(keep = []) {
  const kept = new Set(toolUseRules().filter((rule) => keep.includes(rule.id)).flatMap((rule) => [rule.id, ...rule.aliases]));
  return skippableIds().filter((id) => id !== 'review' && id !== 'delegation' && !kept.has(id)).join(',');
}

async function rig(t, { request = SIMPLE, harness = null, keep = [], env: extraEnv = {} } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'g10-'));
  const home = await mkdtemp(join(tmpdir(), 'g10-home-'));
  t.after(() => Promise.all([rm(root, { recursive: true, force: true }), rm(home, { recursive: true, force: true })]));
  await mkdir(join(root, '.git'));
  await mkdir(join(root, '.orchestrator-run'));
  let now = Date.now();
  let calls = 0;
  const env = { LLM_ORCHESTRATOR_SKIP_TOOLS: skipsBut(keep), LLM_ORCHESTRATOR_STATE: join(home, 'state'), ...extraEnv };
  const send = (hook_event_name, more = {}) => handleHook({
    payload: { hook_event_name, session_id: 's1', cwd: root, tool_use_id: `t${++calls}`, prompt_id: `p${++calls}`, ...(harness ? { harness } : {}), ...more },
    project: root, env, home, now: (now += 1000),
  });
  const tool = (tool_name, tool_input, more = {}) => send('PreToolUse', { tool_name, tool_input, ...more });
  const shell = (command, more) => tool('Bash', { command }, more);
  const file = requestPath(root, 's1');
  await send('UserPromptSubmit', { prompt: request });
  return {
    root, home, env, send, tool, shell, file,
    state: async () => JSON.parse(await readFile(join(root, '.orchestrator-run', 'sessions', 's1.json'), 'utf8')),
    // S3: a FEATURE reads MODERATE until its level is declared; `complexity` declares it at start.
    async open(type = 'FEATURE', shards = 1, complexity = null) {
      assert.equal(denied(await tool('Skill', { skill: 'orchestrate-core' })), null, 'the skill loads');
      assert.equal(denied(await shell(`llm-orchestrator run start --type ${type} --shards ${shards}${complexity ? ` --complexity ${complexity}` : ''}`)), null, 'the run opens');
    },
    /** Main-thread work calls (reads), returning everything they were told. */
    async work(count) {
      const told = [];
      for (let index = 0; index < count; index += 1) told.push(said(await tool('Read', { file_path: join(root, `src/f${index}.mjs`) })));
      return told.join('\n');
    },
  };
}

// A1 was replaced by the user's decision after the first review: see tests/group10-generalist.test.mjs (R1..R5).

// ------------------------------------------------------------------ A2(a): the harness memory folder under the mandatory-tool hold

/** A MODERATE FEATURE run whose memory reminder was ignored: changes are held for it. */
async function held(t, options = {}) {
  const r = await rig(t, { request: MODERATE, keep: ['memory.recall', 'memory.checkpoint', 'reasoning.checkpoints'], ...options });
  await r.open();
  await r.work(14);
  assert.match(denied(await r.shell('npm test')) ?? '', /is mandatory here/, 'the hold is on');
  return r;
}

test('A2(a): on Claude Code a file-tool write into ~/.claude/projects/<slug>/memory/ is not held for an unused mandatory tool', async (t) => {
  const r = await held(t);
  const memory = join(r.home, '.claude', 'projects', '-tmp-proj', 'memory');
  await mkdir(memory, { recursive: true });
  for (const [name, input] of [
    ['Write', { file_path: join(memory, 'note.md'), content: 'x' }],
    ['Edit', { file_path: join(memory, 'MEMORY.md'), old_string: 'a', new_string: 'b' }],
    ['Write', { file_path: join(memory, 'deeper', 'note.md'), content: 'x' }],
    ['Write', { file_path: '~/.claude/projects/-tmp-proj/memory/tilde.md', content: 'x' }],
  ]) assert.equal(denied(await r.tool(name, input)), null, `${name} ${input.file_path}`);
});

test('A2(a) must stay refused: outside the memory folder, `..`, symlinks, shell writes, multi-path MCP writes, other harnesses', async (t) => {
  const r = await held(t);
  const projects = join(r.home, '.claude', 'projects');
  const memory = join(projects, '-tmp-proj', 'memory');
  await mkdir(memory, { recursive: true });
  const elsewhere = await mkdtemp(join(tmpdir(), 'g10-elsewhere-'));
  t.after(() => rm(elsewhere, { recursive: true, force: true }));
  await mkdir(join(projects, '-linked'), { recursive: true });
  await symlink(elsewhere, join(projects, '-linked', 'memory'));
  await symlink(join(r.root, 'package.json'), join(memory, 'linked.md'));
  await symlink(elsewhere, join(memory, 'sub'));
  await symlink(elsewhere, join(projects, '-whole'));
  await writeFile(join(r.root, 'shared.mjs'), 'x');
  await link(join(r.root, 'shared.mjs'), join(memory, 'hard.md'));
  const table = [
    ['a project file', 'Write', { file_path: join(r.root, 'src/a.mjs'), content: 'x' }],
    ['~/.claude/settings.json', 'Write', { file_path: join(r.home, '.claude', 'settings.json'), content: '{}' }],
    ['memory/../escape.md', 'Write', { file_path: join(memory, '..', 'escape.md'), content: 'x' }],
    ['memory/./x.md', 'Write', { file_path: `${memory}/./x.md`, content: 'x' }],
    ['projects/memory/x.md (no slug)', 'Write', { file_path: join(projects, 'memory', 'x.md'), content: 'x' }],
    ['projects/a/b/memory/x.md (two segments)', 'Write', { file_path: join(projects, 'a', 'b', 'memory', 'x.md'), content: 'x' }],
    ['a symlinked memory folder', 'Write', { file_path: join(projects, '-linked', 'memory', 'x.md'), content: 'x' }],
    ['a symlinked slug folder', 'Write', { file_path: join(projects, '-whole', 'memory', 'x.md'), content: 'x' }],
    ['a symlinked file', 'Edit', { file_path: join(memory, 'linked.md'), old_string: 'a', new_string: 'b' }],
    ['a hard link to a project file', 'Edit', { file_path: join(memory, 'hard.md'), old_string: 'x', new_string: 'y' }],
    ['a symlinked sub-folder', 'Write', { file_path: join(memory, 'sub', 'x.md'), content: 'x' }],
    ['a shell append', 'Bash', { command: `printf 'x\\n' >> ${join(memory, 'MEMORY.md')}` }],
    ['an MCP move out of the folder', 'mcp__filesystem__move_file', { source: join(memory, 'a.md'), destination: join(r.root, 'src', 'a.mjs') }],
  ];
  for (const [label, name, input] of table) {
    // A project file is refused before the hold, by the delegation rule; refused either way.
    assert.match(denied(await r.tool(name, input)) ?? '', /is mandatory here|main thread does not change project files/, `${label}: held`);
  }
});

test('A2(a) must stay refused: the same memory write from OpenCode stays held', async (t) => {
  const r = await held(t, { harness: 'opencode' });
  const memory = join(r.home, '.claude', 'projects', '-tmp-proj', 'memory');
  await mkdir(memory, { recursive: true });
  assert.match(denied(await r.tool('write', { filePath: join(memory, 'note.md'), content: 'x' })) ?? '', /is mandatory here/);
});

// ------------------------------------------------------------------ A3: the light close's sentence

test('A3: the "nothing ran after the last edit" refusal says that `test`, `[` and `grep` are not that run', () => {
  const text = denialFor('llm-orchestrator', 'light_unverified');
  assert.match(text, /nothing ran after the last edit/);
  assert.match(text, /`test`, `\[` and `grep` do not count as that run/);
});

// ------------------------------------------------------------------ A4: a routing loop credited once

test('A4: a dispatch in a loop over `$(seq …)` or `{1..12}` is credited once, and the later refusal says so; the credit is unchanged', async (t) => {
  for (const loop of ['for i in $(seq 1 3); do', 'for i in {1..12}; do', 'for i in `seq 3`; do']) {
    const line = `${loop} llm-orchestrator dispatch --task-type FEATURE --phase implementation --role backend-fixer --area none; done`;
    assert.equal(parseRoutingCalls(line).spend, 1, `${loop}: credited once`);
    const r = await rig(t);
    await r.open('FEATURE', 2, 'SIMPLE');
    await r.shell(line);
    assert.equal(denied(await r.tool('Agent', { subagent_type: FIXER, prompt: `Read ${r.file} first, then build it.` })), null, `${loop}: the first start is paid`);
    const refused = denied(await r.tool('Agent', { subagent_type: FIXER, prompt: `Read ${r.file} first, then build the rest.` })) ?? '';
    assert.match(refused, /cost-effective routing is enforced/, refused);
    assert.match(refused, /loop over `\$\(seq …\)` or a brace range \(`\{1\.\.12\}`\) is credited once/, `${loop}: ${refused}`);
  }
});

test('A4 probe (unchanged): a literal list is still credited per item; with no run open the refusal is the old one', async () => {
  assert.equal(parseRoutingCalls('for i in 1 2; do llm-orchestrator dispatch --task-type FEATURE --phase implementation --role backend-fixer --area none; done').spend, 2);
  assert.equal(parseRoutingCalls('for i in $(seq 1 2); do llm-orchestrator dispatch --task-type FEATURE --phase implementation --role backend-fixer --area none; done').spend, 1);
  assert.doesNotMatch(denialFor('llm-orchestrator', 'no_run'), /credited once/);
});

// ------------------------------------------------------------------ A5: a leading here-string in a `bash -c` script

const event = (command) => normalizePayload({ hook_event_name: 'PreToolUse', session_id: 's', cwd: '/tmp/p', tool_name: 'Bash', tool_input: { command } }, { root: '/tmp/p' });

test('A5: a here-string that starts a `bash -c` / `sh -c` script no longer hides what it releases or writes; it earns no check', () => {
  for (const command of ["bash -c '<<<x git push'", "sh -c '<<<x git push'", "bash -c '0<<<x npm publish'", "bash -ec '<<<x git push origin main'", "bash -c -- '<<<x git push'", "sh -c - '<<<x git push'"]) {
    assert.equal(event(command).releases, true, `${command}: a release`);
  }
  for (const command of ["bash -c '<<<x rm -rf src'", "sh -c '<<<x cp a src/b.js'"]) {
    assert.equal(event(command).projectChange, true, `${command}: a change`);
  }
  for (const command of ["bash -c '<<<x npm test'", "sh -c '<<<x npm test'", "bash -c -- '<<<x npm test'"]) {
    const read = event(command);
    assert.equal(read.check, false, `${command}: no check`);
    assert.equal(read.testOnly, false, `${command}: no test-only run`);
    assert.equal(read.testStart, null, `${command}: no test suite start`);
  }
  // Unchanged: a here-string beside a `-c` script feeds stdin; the script is still read.
  assert.equal(event("bash -c <<<'x' 'git push'").releases, true);
  assert.equal(event("bash -c 'git status'").releases, false);
});

test('A5: in a DEPLOY run `bash -c \'<<<x git push\'` is held as `git push` is', async (t) => {
  const r = await rig(t);
  await r.open('DEPLOY');
  assert.match(denied(await r.shell('git push')) ?? '', /Not released yet/);
  assert.match(denied(await r.shell("bash -c '<<<x git push'")) ?? '', /Not released yet/);
  assert.match(denied(await r.shell("sh -c '<<<x npm publish'")) ?? '', /Not released yet/);
  assert.match(denied(await r.shell("bash -c -- '<<<x git push'")) ?? '', /Not released yet/);
});

// ------------------------------------------------------------------ A6: a version-only edit of package.json

const PACKAGE = `${JSON.stringify({ name: 'p', version: '1.0.0', dependencies: { lodash: '^4.0.0' }, engines: { version: '1' } }, null, 2)}\n`;

test('A6: versionOnlyEdit accepts an edit that changes only the top-level version; everything else is a change', () => {
  const edit = (old_string, new_string, replace_all = false) => versionOnlyEdit(PACKAGE, { old_string, new_string, replace_all });
  assert.equal(edit('"version": "1.0.0"', '"version": "1.0.1"'), true);
  assert.equal(edit('1.0.0', '2.0.0'), true, 'the value alone');
  const table = [
    ['a dependency', edit('"^4.0.0"', '"^5.0.0"')],
    ['the version and a dependency', edit('"version": "1.0.0",\n  "dependencies": {\n    "lodash": "^4.0.0"', '"version": "1.0.1",\n  "dependencies": {\n    "lodash": "^5.0.0"')],
    ['a nested version', edit('"version": "1"', '"version": "2"')],
    ['replace_all over other values', versionOnlyEdit(PACKAGE.replace('"1"', '"1.0.0"'), { old_string: '1.0.0', new_string: '1.0.1', replace_all: true })],
    ['an edit that does not parse after', edit('"version": "1.0.0",', '"version": "1.0.1"')],
    ['an old string that is not there', edit('"version": "9"', '"version": "10"')],
    ['an old string found twice without replace_all', versionOnlyEdit(`${PACKAGE}`.replace('"1"', '"1.0.0"'), { old_string: '1.0.0', new_string: '1.0.1' })],
    ['a file that does not parse', versionOnlyEdit('{ "version": "1.0.0", ', { old_string: '1.0.0', new_string: '1.0.1' })],
    ['a renamed key', edit('"version"', '"versions"')],
    ['no edit at all', edit('1.0.0', '1.0.0')],
  ];
  for (const [label, result] of table) assert.equal(result, false, `${label}: still a change`);
});

/** A light CONFIG run, where the main thread edits: the call's own reading of `docs.current`. */
async function packageRun(t) {
  const r = await rig(t, { keep: ['docs.current'] });
  await writeFile(join(r.root, 'package.json'), PACKAGE);
  assert.equal(denied(await r.shell('llm-orchestrator run start --light --type CONFIG')), null, 'the light run opens');
  const owed = async () => { const run = (await r.state()).run; return [...(run.tool_use?.due ?? []), ...(run.tool_use?.nudged ?? [])].includes('docs.current'); };
  return { r, sub: {}, owed };
}

test('A6: an Edit of package.json that changes only its own version does not make context7 due', async (t) => {
  const { r, sub, owed } = await packageRun(t);
  await r.tool('Edit', { file_path: join(r.root, 'package.json'), old_string: '"version": "1.0.0"', new_string: '"version": "1.0.1"' }, sub);
  assert.equal(await owed(), false);
});

test('A6 must stay refused: a dependency edit, a whole-file write, a nested version or a MultiEdit still make context7 due (a shell edit never did: known gap)', async (t) => {
  const table = [
    ['a dependency edit', 'Edit', { old_string: '"^4.0.0"', new_string: '"^5.0.0"' }],
    ['a whole-file write', 'Write', { content: PACKAGE.replace('1.0.0', '1.0.1') }],
    ['a nested version', 'Edit', { old_string: '"version": "1"', new_string: '"version": "2"' }],
    ['an edit that cannot be told apart (MultiEdit)', 'MultiEdit', { edits: [{ old_string: '1.0.0', new_string: '1.0.1' }] }],
  ];
  for (const [label, name, input] of table) {
    const { r, sub, owed } = await packageRun(t);
    await r.tool(name, { file_path: join(r.root, 'package.json'), ...input }, sub);
    assert.equal(await owed(), true, `${label}: context7 is due`);
  }
});

// ------------------------------------------------------------------ A7: `--norc` and `--noprofile`

test('A7: `bash --norc -c` and `bash --noprofile -c` are read like plain `bash -c`: a test run is no script run', () => {
  for (const command of ["bash --norc -c 'npm test'", "bash --noprofile -c 'npm test'", "bash --noprofile --norc -c 'npm test'", "bash --norc -c 'git status'"]) {
    assert.equal(event(command).scripted, false, `${command}: no script run`);
  }
  assert.equal(event("bash --norc -c 'echo x > src/a.js'").projectChange, true, 'what it writes is still read');
});

test('A7 must stay refused: `--login`, `--posix`, `--rcfile x`, `--init-file x` and unknown long options keep today\'s reading (a script run)', () => {
  for (const command of ["bash --login -c 'npm test'", "bash --posix -c 'npm test'", "bash --rcfile x -c 'npm test'", "bash --init-file x -c 'npm test'",
    "bash --norc --login -c 'npm test'", "bash --norc --rcfile x -c 'npm test'", "bash --debugger -c 'npm test'", "BASH_ENV=x bash --norc -c 'npm test'"]) {
    assert.equal(event(command).scripted, true, `${command}: a script run`);
  }
});
