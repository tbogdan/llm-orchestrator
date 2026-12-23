// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// Group 8, shard C: the short flow of a SIMPLE FEATURE (S1), headless sessions (H1), the ledger schema key `test_starts`
// (X1), the bounded open-call scan (X2) and the docs (D1). Everything goes through `handleHook` in real temporary
// projects with the payloads Claude Code sends. Each relaxation is shown next to a probe of the same steps on a run that
// does not qualify, where HEAD's behaviour (the reminder, the refusal) is unchanged.
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { handleHook, readHistory } from '../lib/flow-gate.mjs';
import { requestPath } from '../lib/request-file.mjs';
import { skippableIds, toolUseRules } from '../lib/tool-use.mjs';
import { codeWrites } from '../lib/script-writes.mjs';
import { validate } from './schema-validator.mjs';

const REPO = fileURLToPath(new URL('../', import.meta.url));
const denied = (output) => (output?.hookSpecificOutput?.permissionDecision === 'deny' ? output.hookSpecificOutput.permissionDecisionReason : null);
const said = (output) => output?.hookSpecificOutput?.additionalContext ?? '';
const FIXER = 'llm-orchestrator:backend-fixer';
const REVIEWER = 'llm-orchestrator:code-reviewer';

// The short flow leaves these out; every other tool is skipped so its reminder does not get in the way.
const SHORT_RULES = ['memory.recall', 'memory.checkpoint', 'reasoning.checkpoints'];
const KEPT = new Set(toolUseRules().filter((rule) => SHORT_RULES.includes(rule.id)).flatMap((rule) => [rule.id, ...rule.aliases]));
const TOOL_SKIPS = skippableIds().filter((id) => id !== 'review' && id !== 'delegation' && !KEPT.has(id)).join(',');

const SIMPLE = 'Add a slugify(text) function to src/slug.mjs: lowercase the text and join the words with dashes. Add a test for it.';
/** A request the router reads MODERATE (two interfaces, a few kilobytes). */
const MODERATE = (() => {
  const parts = ['Implement the following interfaces.'];
  for (let index = 0; index < 2; index += 1) parts.push(`### Interface ${index}\n\`\`\`python\ndef handler_${index}(value, strict=False):\n    ...\n\`\`\`\nIt raises ValueError when the value is invalid.`);
  let text = parts.join('\n\n');
  while (Buffer.byteLength(text) < 3000) text += '\nThe behaviour is described in prose here, with the surrounding context of the product.';
  return text;
})();

async function rig(t, { request = SIMPLE, env: extraEnv = {}, extra = {} } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'g8-short-'));
  const home = await mkdtemp(join(tmpdir(), 'g8-short-home-'));
  t.after(() => Promise.all([rm(root, { recursive: true, force: true }), rm(home, { recursive: true, force: true })]));
  await mkdir(join(root, '.git'));
  await mkdir(join(root, '.orchestrator-run'));
  let now = Date.now();
  let calls = 0;
  let agents = 0;
  const env = { LLM_ORCHESTRATOR_SKIP_TOOLS: TOOL_SKIPS, LLM_ORCHESTRATOR_STATE: join(home, 'state'), ...extraEnv };
  const log = [];
  const send = async (hook_event_name, more = {}) => {
    const output = await handleHook({
      payload: { hook_event_name, session_id: 's1', cwd: root, tool_use_id: `t${++calls}`, prompt_id: `p${++calls}`, ...extra, ...more },
      project: root, env, home, now: (now += 1000),
    });
    log.push(said(output));
    return output;
  };
  const tool = (tool_name, tool_input, more = {}) => send('PreToolUse', { tool_name, tool_input, ...more });
  const shell = (command, more) => tool('Bash', { command }, more);
  const file = requestPath(root, 's1');
  const r = {
    root, send, tool, shell, log,
    first: request === null ? null : await send('UserPromptSubmit', { prompt: request }),
    state: async () => JSON.parse(await readFile(join(root, '.orchestrator-run', 'sessions', 's1.json'), 'utf8')),
    // S3: a FEATURE reads MODERATE until its level is declared; `complexity` declares it at start.
    async open(type = 'FEATURE', complexity = null) {
      assert.equal(denied(await tool('Skill', { skill: 'orchestrate-core' })), null, 'the skill loads');
      const opened = await shell(`llm-orchestrator run start --type ${type} --shards 1${complexity ? ` --complexity ${complexity}` : ''}`);
      assert.equal(denied(opened), null, 'the run opens');
      return opened;
    },
    /** Main-thread work calls (reads), returning everything they were told. */
    async work(count) {
      const told = [];
      for (let index = 0; index < count; index += 1) told.push(said(await tool('Read', { file_path: join(root, `src/f${index}.mjs`) })));
      return told.join('\n');
    },
    async implementer(area = 'none') {
      await shell(`llm-orchestrator dispatch --task-type FEATURE --phase implementation --role backend-fixer --area ${area}`);
      return tool('Agent', { subagent_type: FIXER, prompt: `Read ${file} first, then build it.` });
    },
    /** The implementer's own edits, as its tool calls report them. */
    async edits(...paths) {
      await send('SubagentStart', { agent_id: 'impl-1', agent_type: FIXER });
      for (const path of paths) await tool('Edit', { file_path: join(root, path), old_string: 'a', new_string: 'b' }, { agent_id: 'impl-1', agent_type: FIXER });
    },
    async review() {
      const agent = { agent_id: `review-${(agents += 1)}`, agent_type: REVIEWER };
      assert.equal(denied(await shell('llm-orchestrator dispatch --task-type FEATURE --phase review --role code-reviewer --area none')), null, 'the review dispatch');
      assert.equal(denied(await tool('Agent', { subagent_type: REVIEWER, prompt: `Read ${file}, then review the change and run the tests.` })), null, 'the reviewer starts');
      await send('SubagentStart', agent);
      await shell('npm test', agent);
    },
    close: () => shell('llm-orchestrator run close'),
  };
  return r;
}

// ------------------------------------------------------------------ S1: the short flow

test('S1: a SIMPLE FEATURE with no risk area takes the short flow: one implementer and one reviewer, no tdd/advisor, no memory or sequential-thinking reminder, hold or close check', async (t) => {
  const r = await rig(t);
  assert.match(said(await r.open('FEATURE', 'SIMPLE')), /Short flow: this FEATURE reads SIMPLE/, 'the run start names the short flow');
  const told = await r.work(14);
  assert.doesNotMatch(told, /MemPalace|Sequential/i, 'no memory or sequential-thinking reminder');
  // A main-thread command after many work calls: never held for an unused memory tool.
  assert.equal(denied(await r.shell('npm test')), null, 'no tool_required refusal');
  // Delegation stays enforced.
  assert.match(denied(await r.tool('Edit', { file_path: join(r.root, 'src/slug.mjs'), old_string: 'a', new_string: 'b' })) ?? '', /main thread does not change project files/);
  assert.equal(denied(await r.implementer()), null, 'the implementer starts with no tdd phase before it');
  await r.edits('src/slug.mjs', 'tests/slug.test.mjs');
  // Review stays enforced.
  assert.match(denied(await r.close()) ?? '', /reviewer/, 'the close waits for the review');
  await r.review();
  const closed = await r.close();
  assert.equal(denied(closed), null, `the close goes through: ${denied(closed)}`);
  assert.doesNotMatch(said(closed), /MemPalace/, 'no memory checkpoint reminder at close');
  const row = (await readHistory(r.root)).at(-1);
  assert.equal(row.short_flow, 'kept');
  assert.deepEqual(row.closed_without, []);
  const ledger = JSON.parse(readFileSync(join(REPO, 'schemas', 'flow-ledger.schema.json'), 'utf8'));
  assert.deepEqual(validate({ ...ledger.$defs.historyLine, $defs: ledger.$defs }, row), [], 'the row validates');
});

test('S1 probe (HEAD unchanged): a MODERATE FEATURE gets the memory reminder, the tool hold, the tdd order and the close check', async (t) => {
  const r = await rig(t, { request: MODERATE });
  assert.doesNotMatch(said(await r.open()), /Short flow/, 'no short flow');
  assert.match(await r.work(14), /MemPalace/, 'the memory reminder');
  assert.match(denied(await r.shell('npm test')) ?? '', /mandatory here[\s\S]*short flow[^.]*only for a FEATURE the router reads SIMPLE/, 'the tool hold names the short path');
  assert.match(denied(await r.implementer()) ?? '', /test-engineer writes the failing test first[\s\S]*short flow/, 'the tdd order names the short path');
});

test('S1 probe (HEAD unchanged): a declared SIMPLE below the router\'s reading does not qualify; the full flow applies', async (t) => {
  const r = await rig(t, { request: MODERATE });
  await r.open();
  await r.shell('llm-orchestrator dispatch --task-type FEATURE --phase implementation --role backend-fixer --area none --complexity SIMPLE --complexity-reason "one function"');
  assert.match(await r.work(14), /MemPalace/, 'the memory reminder still comes');
  assert.match(denied(await r.shell('npm test')) ?? '', /MemPalace is mandatory here/, 'and its hold');
  assert.equal((await r.state()).run.was_short, undefined);
});

test('S1: a request that names a risk area never takes the short flow', async (t) => {
  const r = await rig(t, { request: 'Add a resetPassword(user) function to src/users.mjs that emails a reset link.' });
  assert.doesNotMatch(said(await r.open()), /Short flow/);
  assert.match(await r.work(14), /MemPalace/);
});

for (const [why, breakIt] of [
  ['a named area', async (r) => r.implementer('security')],
  ['a file in a risk area', async (r) => { await r.implementer(); await r.edits('src/slug.mjs', 'src/auth/session.mjs'); }],
  ['a fourth file', async (r) => { await r.implementer(); await r.edits('src/a.mjs', 'src/b.mjs', 'src/c.mjs', 'src/d.mjs'); }],
]) {
  test(`S1: ${why} ends the short flow, said once, and the full flow applies from then on`, async (t) => {
    const r = await rig(t);
    await r.open('FEATURE', 'SIMPLE');
    assert.doesNotMatch(await r.work(4), /MemPalace/, 'short at first');
    await breakIt(r);
    const told = await r.work(12);
    const all = r.log.join('\n');
    assert.equal(all.match(/short flow of this FEATURE run ended/g)?.length, 1, `said once: ${all}`);
    assert.match(all, /MemPalace is mandatory here/, 'the memory reminder comes back');
    assert.doesNotMatch(all + told, /Sequential Thinking is mandatory|Decision note \(/, 'a decision note is never asked of a SIMPLE run');
    assert.match(denied(await r.shell('npm test')) ?? '', /MemPalace is mandatory here/, 'and holds changes back');
    const state = await r.state();
    assert.equal(state.run.was_short, true);
    assert.ok(state.run.full, 'the reason is kept');
  });
}

// ------------------------------------------------------------------ H1: headless sessions

for (const [how, options] of [
  ['LLM_ORCHESTRATOR_HEADLESS=1', { env: { LLM_ORCHESTRATOR_HEADLESS: '1' } }],
  ['a payload marked headless', { extra: { headless: true } }],
]) {
  test(`H1: ${how}: the session asks nothing about tools and holds no change for them; review and delegation still hold`, async (t) => {
    const r = await rig(t, { request: MODERATE, ...options });
    const notice = said(r.first);
    assert.match(notice, /This session is headless/, 'the first prompt says it');
    assert.doesNotMatch(notice, /ask once, through the question tool/, 'and asks nothing');
    await r.open();
    const told = await r.work(14);
    assert.match(told, /MemPalace is mandatory here[^\n]*headless[^\n]*do not ask[^\n]*degraded: mempalace/, 'the reminder says degraded');
    assert.doesNotMatch(told, /ask once, through the question tool/);
    assert.equal(denied(await r.shell('npm test')), null, 'no tool hold');
    assert.match(denied(await r.tool('Edit', { file_path: join(r.root, 'src/a.mjs'), old_string: 'a', new_string: 'b' })) ?? '', /main thread does not change project files/, 'delegation holds');
    await r.shell('llm-orchestrator dispatch --task-type FEATURE --phase tdd --role test-engineer --area none');
    await r.tool('Agent', { subagent_type: 'llm-orchestrator:test-engineer', prompt: `Read ${requestPath(r.root, 's1')} and write the failing test.` });
    assert.equal(denied(await r.implementer()), null);
    await r.edits('src/a.mjs');
    assert.match(denied(await r.close()) ?? '', /reviewer/, 'review holds');
    assert.equal((await r.state()).headless, true);
  });
}

test('H1 probe (HEAD unchanged): an interactive session is asked to install and held after the reminder', async (t) => {
  const r = await rig(t, { request: MODERATE });
  await r.open();
  assert.match(await r.work(14), /MemPalace is mandatory here[^\n]*ask once, through the question tool/);
  assert.match(denied(await r.shell('npm test')) ?? '', /MemPalace is mandatory here/);
});

// ------------------------------------------------------------------ X1: the ledger schema

test('X1: a DEPLOY run holding test_starts validates against the flow-ledger schema', async (t) => {
  const r = await rig(t, { request: 'deploy the release: push the branch and publish the package' });
  await r.open('DEPLOY');
  await r.tool('Edit', { file_path: join(r.root, 'src/a.mjs'), old_string: 'a', new_string: 'b' });
  await r.shell('npm test');
  const state = await r.state();
  assert.ok(state.run.test_starts?.length > 0, 'a test run is held');
  const ledger = JSON.parse(readFileSync(join(REPO, 'schemas', 'flow-ledger.schema.json'), 'utf8'));
  assert.deepEqual(validate({ ...ledger.$defs.run, $defs: ledger.$defs }, state.run), []);
  assert.deepEqual(validate({ ...ledger.$defs.session, $defs: ledger.$defs }, state), []);
});

// ------------------------------------------------------------------ X2: bounded open-call scan

test('X2: a line of 40 000 unclosed open( calls is read in time linear in its length, with the answers recorded for every shape', () => {
  // The answers v1.12.21 gives, written out: a change to the scan that changes one of them fails here, in a checkout or
  // in a copy with no .git (this compared against `git show HEAD:`, which equals the tree it runs in).
  const long = (unit, length = 200000) => unit.repeat(Math.ceil(length / unit.length));
  const answer = (paths, placed = true) => ({ paths, temp: false, placed });
  const shapes = [
    [long('open('), answer([])],
    [long("x.write_text('a')\n"), answer(Array(11112).fill(null))],
    ["open('a', 'w')", answer(['a'])],
    ["open('a\\'b', \"w\")", answer([null])],
    ['Path("p").open("w")', answer(['p'])],
    ["io.open(f, mode='a', x=(1,2))", answer([null])],
    ["z.open('q').read()", answer([])],
    ["open(file='o.txt', mode='w')", answer(['o.txt'])],
    ["open('a', 'w", answer([], false)],
    ["open('a',\n 'w')", answer(['a'])],
    [`open(${'x'.repeat(398)}, 'w')`, answer([])],
    ["open('a\\", answer([])],
    ['fs.writeFileSync(`out.txt`, data)', answer(['out.txt'])],
    ["open('a', 'w'); open(b, m); open('c', mode=k)", answer(['a'], false)],
  ];
  for (const [shape, expected] of shapes) assert.deepEqual(codeWrites(shape), expected, shape.slice(0, 40));
  // Linear, by a ratio a loaded machine does not upset: four times the text takes about four times as long (the quickest
  // of seven tries each, in CPU time of this process, which a busy machine does not stretch the way it stretches wall
  // time), a scan that reads to the end of the line from every call (sixteen times) does not.
  const quickest = (text) => {
    let least = Infinity;
    for (let attempt = 0; attempt < 7; attempt += 1) {
      const started = process.cpuUsage();
      codeWrites(text);
      const used = process.cpuUsage(started);
      least = Math.min(least, (used.user + used.system) / 1000);
    }
    return least;
  };
  const small = quickest(long('open(', 50000));
  const large = quickest(long('open('));
  assert.ok(large < 4000, `${Math.round(large)} ms for 200 KB`);
  assert.ok(large / Math.max(small, 1) < 9, `${large.toFixed(1)} ms for 200 KB against ${small.toFixed(1)} ms for 50 KB`);
});

// ------------------------------------------------------------------ D1: docs

test('D1: the instructions and docs name the short flow, headless sessions, tools check, default role agents and the group-7 notes', () => {
  const read = (file) => readFileSync(join(REPO, file), 'utf8');
  const skill = read('SKILL.md');
  assert.match(skill, /short flow/i);
  assert.match(skill, /headless/i);
  assert.match(skill, /LLM_ORCHESTRATOR_HEADLESS/);
  assert.match(read('workflows/feature.md'), /short flow/i);
  assert.match(read('policies/questions.md'), /headless|no answer/i);
  for (const file of ['README.md', 'docs/REFERENCE.md']) {
    const text = read(file);
    assert.match(text, /tools check/, `${file}: tools check`);
    assert.match(text, /--trust-project/, `${file}: project servers need --trust-project`);
    assert.match(text, /--no-agents/, `${file}: --no-agents`);
    assert.match(text, /short flow/i, `${file}: the short flow`);
    assert.match(text, /LLM_ORCHESTRATOR_HEADLESS/, `${file}: headless`);
    assert.doesNotMatch(text, /(need|needs|require|requires|only with)[^\n]{0,40}--with-agents/i, `${file}: agents no longer need --with-agents`);
  }
  const reference = read('docs/REFERENCE.md');
  assert.match(reference, /install\.sh|install script/i, 'RTK on Linux');
  assert.match(reference, /send_input/, 'resumes by send_input count');
  assert.match(reference, /DEPLOY[^\n]*(push|publish)[^\n]*test/i, 'the DEPLOY release gate');
  assert.match(reference, /restart/i, 'the restart notice');
  assert.doesNotMatch(read('bin/cli-options.mjs'), /init[^\n]*\[--with-agents\]/, 'the init usage');
});

// ------------------------------------------------------------------ X3: Serena's repl tool

test('X3: a serena_repl call whose code uses s.lsp / s.edit satisfies code.semantic_edit under every harness name; s.info does not', async (t) => {
  const { toolUseFacts } = await import('../lib/tool-use.mjs');
  const names = ['serena_serena_repl', 'mcp__serena__serena_repl', 'serena.serena_repl'];
  for (const toolName of names) {
    for (const code of ["s.lsp.get_symbols_overview('src/a.py')", "s.edit.replace_content('src/a.py', 'a', 'b')", "x = s . lsp . find_symbol('A')"]) {
      assert.ok(toolUseFacts({ toolName, input: { code } }).satisfies.includes('code.semantic_edit'), `${toolName}: ${code}`);
    }
    assert.ok(!toolUseFacts({ toolName, input: { code: 's.info.project()' } }).satisfies.includes('code.semantic_edit'), `${toolName}: s.info`);
    assert.ok(!toolUseFacts({ toolName, input: {} }).satisfies.includes('code.semantic_edit'), `${toolName}: no code`);
  }
  // Another tool carrying the same code is no Serena call.
  assert.ok(!toolUseFacts({ toolName: 'python_repl', input: { code: "s.lsp.find_symbol('A')" } }).satisfies.includes('code.semantic_edit'));
  assert.match(said(await (async () => {
    // The reminder names the repl form.
    const { toolUseNudgeFor } = await import('../lib/tool-use.mjs');
    return { hookSpecificOutput: { additionalContext: toolUseNudgeFor(undefined, 'code.semantic_edit') } };
  })()), /serena_repl[^\n]*s\.lsp\.[^\n]*s\.edit\./);

  // Through the gate: six plain searches remind of Serena; a repl symbol call then lifts the hold that would refuse a change.
  const serena = new Set(toolUseRules().filter((rule) => rule.id === 'code.semantic_edit').flatMap((rule) => [rule.id, ...rule.aliases]));
  const skips = skippableIds().filter((id) => id !== 'review' && id !== 'delegation' && !serena.has(id)).join(',');
  for (const [harness, toolName] of [['opencode', 'serena_serena_repl'], [null, 'mcp__serena__serena_repl'], ['codex', 'mcp__serena__serena_repl']]) {
    for (const code of ['s.info.project()', "s.lsp.get_symbols_overview('src/a.mjs')"]) {
      const r = await rig(t, { request: MODERATE, env: { LLM_ORCHESTRATOR_SKIP_TOOLS: skips }, extra: harness ? { harness } : {} });
      await r.open('BUG_FIX');
      for (let index = 0; index < 6; index += 1) await r.tool('Grep', { pattern: `needle${index}`, path: join(r.root, 'src') });
      await r.tool(toolName, { code });
      for (let index = 0; index < 3; index += 1) await r.tool('Read', { file_path: join(r.root, `src/r${index}.mjs`) });
      const refused = denied(await r.shell('npm test')) ?? '';
      if (code.startsWith('s.info')) assert.match(refused, /Serena is mandatory here/, `${toolName} (${harness}): s.info leaves the hold`);
      else assert.doesNotMatch(refused, /Serena is mandatory here/, `${toolName} (${harness}): the repl call counts`);
    }
  }
});
