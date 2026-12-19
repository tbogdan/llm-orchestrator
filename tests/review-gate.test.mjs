// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// Independent review at close: a typed FEATURE, BUG_FIX or REFACTOR run with a change no reviewer
// has seen is not closed.
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { decide, denialFor, emptySession, handleHook, normalizePayload } from '../lib/flow-gate.mjs';
import { skippableIds } from '../lib/tool-use.mjs';

const T0 = Date.parse('2026-12-02T10:00:00Z');
const claude = (event, extra = {}) => normalizePayload({ hook_event_name: event, session_id: 's1', cwd: '/p', ...extra });
const tool = (tool_name, tool_input, extra = {}) => claude('PreToolUse', { tool_name, tool_input, ...extra });
const bash = (command) => tool('Bash', { command });
const edit = (file_path) => tool('Edit', { file_path, old_string: 'a', new_string: 'b' });
const started = (agent_type, agent_id = 'a1') => claude('SubagentStart', { agent_id, agent_type });
// The check a review waits for, as the reviewer's own call.
const checked = (agent_type, agent_id = 'a1', extra = {}) => tool('Bash', { command: 'npm test' }, { agent_id, agent_type, ...extra });

const PROMPT = claude('UserPromptSubmit');
const SKILL = tool('Skill', { skill: 'orchestrate-core' });
const typed = (type = 'FEATURE') => bash(`llm-orchestrator run start --type ${type} --shards 1`);
const CLOSE = bash('llm-orchestrator run close');
const DISPATCH = bash('llm-orchestrator dispatch --task-type FEATURE --area none --phase review --role code-reviewer');
// The main thread of such a run edits nothing on Claude Code: the change is a subagent's.
const EDIT = tool('Edit', { file_path: '/p/src/a.mjs', old_string: 'a', new_string: 'b' }, { agent_id: 'impl', agent_type: 'llm-orchestrator:backend-fixer' });
// Kilo is review-only: there the main thread's own writes happen, and count.
const kilo = (tool_name, tool_input) => tool(tool_name, tool_input, { harness: 'kilo' });

// Every tool reminder is skipped, so the review is the only thing a close can miss.
const SKIPS = new Set(skippableIds().filter((id) => id !== 'review'));

function play(events, { skips = SKIPS, ...flags } = {}) {
  let session = emptySession('s1');
  const outputs = [];
  const history = [];
  let now = T0;
  for (const event of events) {
    const result = decide(session, { ...event, skips, ...flags }, (now += 1000));
    session = result.session;
    outputs.push(result.output?.kind === 'entrypoint' ? null : result.output);
    history.push(...result.history);
  }
  return { session, outputs, history };
}
const label = (output) => (output ? (output.kind === 'deny' ? `deny:${output.why}` : output.kind) : null);
const last = (events, flags) => label(play(events, flags).outputs.at(-1));
const run = (...events) => [PROMPT, SKILL, typed(), ...events];

test('a typed run that changed files and started no reviewer is refused at every close', () => {
  for (const type of ['FEATURE', 'BUG_FIX', 'REFACTOR']) {
    const { outputs, history, session } = play([PROMPT, SKILL, typed(type), EDIT, CLOSE, CLOSE]);
    assert.deepEqual(outputs.slice(-2).map(label), ['deny:close_incomplete', 'deny:close_incomplete'], type);
    const reason = denialFor('node /x/cli.mjs', 'close_incomplete', outputs.at(-2));
    assert.ok(reason.includes(`node /x/cli.mjs dispatch --task-type ${type} --phase review --role code-reviewer`), reason);
    for (const needle of ['original requirements', 'EVERY requirement', 'test', 'Fix', 'close']) assert.ok(reason.includes(needle), needle);
    assert.deepEqual(history, [], type);
    assert.ok(session.run, type);
  }
});

test('the review phase and role the message names are in every reviewed flow', () => {
  const flows = JSON.parse(readFileSync(new URL('../registries/routing-matrix.json', import.meta.url), 'utf8')).task_flows;
  for (const type of ['FEATURE', 'BUG_FIX', 'REFACTOR']) {
    assert.ok(flows[type].phases.find((phase) => phase.phase === 'review' || phase.id === 'review' || phase.name === 'review')?.roles.includes('code-reviewer'), type);
  }
});

test('shell and MCP writes count as edits, also in the closing command itself', () => {
  const write = (command) => kilo('Bash', { command });
  assert.equal(last(run(write('echo x > src/a.mjs'), CLOSE)), 'deny:close_incomplete');
  assert.equal(last(run(kilo('mcp__filesystem__write_file', { path: '/p/src/a.mjs', content: 'x' }), CLOSE)), 'deny:close_incomplete');
  assert.equal(last(run(write("sed -i 's/a/b/' src/a.mjs && llm-orchestrator run close"))), 'deny:close_incomplete');
  // A run start joined to a write in one line is refused by the no-run hold: the run is opened first, on its own.
  assert.equal(last([PROMPT, SKILL, write('llm-orchestrator run start --type FEATURE --shards 1 && echo x > src/a.mjs')]), 'deny:no_run_work');
});

test('no review is owed without edits, for other types, or for trivial and light runs', () => {
  assert.equal(last(run(bash('npm test'), CLOSE)), null);
  for (const type of ['CONFIG', 'INCIDENT', 'INVESTIGATION', 'DEPLOY', 'REVIEW', 'RESEARCH']) {
    assert.equal(last([PROMPT, SKILL, typed(type), EDIT, CLOSE]), null, type);
  }
  assert.equal(last([PROMPT, bash('llm-orchestrator run start --trivial "typo"'), EDIT, CLOSE]), null);
  assert.equal(last([PROMPT, bash('llm-orchestrator run start --light --type BUG_FIX'), EDIT, bash('npm test'), CLOSE]), null);
});

test('a reviewer started on either channel settles it; other subagents do not', () => {
  const closes = (...events) => last(run(EDIT, ...events, CLOSE));
  for (const name of ['llm-orchestrator:code-reviewer', 'adversarial-skeptic', 'llm-orchestrator-code-reviewer', 'feature-dev:code-reviewer', 'review-bot']) {
    assert.equal(closes(DISPATCH, started(name), checked(name)), null, name);
  }
  // The call alone is not a review. OpenCode and Kilo report the child without its type: it is
  // bound to the reviewer call that started it.
  for (const call of [
    tool('Agent', { subagent_type: 'llm-orchestrator:code-reviewer', prompt: 'x' }),
    tool('task', { agent: 'code-reviewer', prompt: 'x' }),
    tool('collaboration.spawn_agent', { agent_type: 'code-reviewer', message: 'x' }),
  ]) {
    assert.equal(closes(DISPATCH, call), 'deny:close_incomplete', 'asked for, not started');
  }
  for (const harness of ['opencode', 'kilo']) {
    const call = tool('task', { subagent_type: 'code-reviewer', prompt: 'x' }, { harness });
    assert.equal(closes(DISPATCH, call, claude('SubagentStart', { agent_id: 'a1', harness }), checked(undefined, 'a1', { harness })), null, harness);
  }
  for (const name of ['llm-orchestrator:backend-fixer', 'preview-deployer', undefined]) {
    assert.equal(closes(DISPATCH, started(name)), 'deny:close_incomplete', String(name));
  }
  // A refused start is not a review.
  assert.equal(closes(tool('Agent', { subagent_type: 'llm-orchestrator:code-reviewer', prompt: 'x' })), 'deny:close_incomplete');
});

// The implementer's edits are the run's to review, whoever made them.
test('a subagent that changed files owes the review too, and nothing else of its calls counts', () => {
  const inside = { agent_id: 'a1', agent_type: 'llm-orchestrator:backend-fixer' };
  const edited = tool('Edit', { file_path: '/p/src/a.mjs', old_string: 'a', new_string: 'b' }, inside);
  const wrote = tool('Bash', { command: 'echo x > src/a.mjs && llm-orchestrator run close' }, { ...inside, tool_use_id: 'sub-1' });
  const serena = tool('mcp__serena__rename_symbol', { name_path: 'a', relative_path: 'src/a.ts', new_name: 'b' }, inside);
  for (const change of [edited, wrote, serena]) assert.equal(last(run(change, CLOSE)), 'deny:close_incomplete');
  assert.equal(last(run(tool('Bash', { command: 'grep -rn x src' }, inside), CLOSE)), null);
  const before = play(run()).session;
  const after = play(run(wrote)).session;
  assert.ok(after.run, 'a subagent closes nothing');
  // The flag, and the change's mark in the review log (what an APPROVE after a BLOCK is read against at close).
  assert.deepEqual(after.run.review_log?.map((mark) => mark[0]), ['c'], 'the change is marked in the review log');
  assert.deepEqual({ ...after.run, task_id: 0, changed: 0, review_log: 0 }, { ...before.run, task_id: 0, changed: 0, review_log: 0 }, 'only the flag and its mark');
  assert.deepEqual(after.seen, before.seen, 'it takes no room among the parent events');
  assert.equal(play([PROMPT, edited]).session.worked_without_run, false);
});

test('the hook records a subagent edit', async () => {
  const project = await mkdtemp(join(tmpdir(), 'review-gate-'));
  await mkdir(join(project, '.git'));
  let at = T0;
  const send = (payload) => handleHook({ payload: { session_id: 's', cwd: project, ...payload }, project, env: { LLM_ORCHESTRATOR_SKIP_TOOLS: [...SKIPS].join(',') }, home: '/nonexistent-home', now: (at += 1000) });
  const pre = (tool_name, tool_input, extra = {}) => send({ hook_event_name: 'PreToolUse', tool_name, tool_input, ...extra });
  await pre('Skill', { skill: 'orchestrate-core' });
  await pre('Bash', { command: 'llm-orchestrator run start --type FEATURE --shards 1' });
  assert.equal(await pre('Write', { file_path: join(project, 'a.mjs'), content: 'x' }, { agent_id: 'a1' }), null);
  const answer = await pre('Bash', { command: 'llm-orchestrator run close' });
  assert.match(answer?.hookSpecificOutput?.permissionDecisionReason ?? '', /--phase review/);
});

test('reopening the run, or escalating from a light one, does not drop the edits', () => {
  assert.equal(last(run(EDIT, typed('BUG_FIX'), CLOSE)), 'deny:close_incomplete');
  assert.equal(last([PROMPT, bash('llm-orchestrator run start --light --type BUG_FIX'), edit('/p/src/a.mjs'), SKILL, typed(), CLOSE]), 'deny:close_incomplete');
});

test('a review skip counts only after a question, and NO_ENFORCE makes the review a reminder that is still recorded', () => {
  assert.ok(skippableIds().includes('review'), '`tools skip review` is accepted');
  const skip = bash('llm-orchestrator tools skip review --reason x');
  assert.equal(last(run(EDIT, CLOSE), { skips: new Set(skippableIds()) }), 'deny:close_incomplete', 'a stored skip does not waive it');
  assert.equal(last(run(EDIT, skip)), 'deny:skip_needs_user');
  const asked = tool('AskUserQuestion', { questions: [] });
  const answered = claude('PostToolUse', { tool_name: 'AskUserQuestion', tool_input: {}, tool_response: { questions: [{ question: 'Skip?' }], answers: { 'Skip?': 'Yes' } } });
  assert.equal(last(run(EDIT, asked, skip)), 'deny:skip_needs_user', 'asked is not answered');
  assert.equal(last(run(EDIT, asked, answered, skip, CLOSE)), null);
  const { outputs, history } = play(run(EDIT, CLOSE), { noEnforce: true });
  assert.notEqual(outputs.at(-1)?.kind, 'deny');
  assert.match(outputs.at(-1).additionalContext, /--phase review --role code-reviewer/);
  assert.deepEqual(history[0].closed_without, ['review']);
  const both = play(run(EDIT, ...Array.from({ length: 10 }, () => bash('make x')), CLOSE), { noEnforce: true, skips: new Set() });
  assert.match(both.outputs.at(-1).additionalContext, /memory checkpoint|mempalace/i);
  assert.match(both.outputs.at(-1).additionalContext, /--phase review/);
});

test('the hook says the review refusal and the reminder with the runnable CLI', async () => {
  const project = await mkdtemp(join(tmpdir(), 'review-gate-'));
  await mkdir(join(project, '.git'));
  const cli = 'node "/rt/bin/llm-orchestrator.mjs"';
  let at = T0;
  const env = { LLM_ORCHESTRATOR_SKIP_TOOLS: [...SKIPS].join(',') };
  const send = (session, payload, extra = {}) => handleHook({ payload: { session_id: session, cwd: project, ...payload }, project, env: { ...env, ...extra }, home: '/nonexistent-home', cli, now: (at += 1000) });
  const pre = (session, tool_name, tool_input, extra) => send(session, { hook_event_name: 'PreToolUse', tool_name, tool_input }, extra);
  for (const [session, extra, field] of [['a', {}, 'permissionDecisionReason'], ['b', { LLM_ORCHESTRATOR_NO_ENFORCE: '1' }, 'additionalContext']]) {
    await send(session, { hook_event_name: 'UserPromptSubmit' }, extra);
    await pre(session, 'Skill', { skill: 'orchestrate-core' }, extra);
    await pre(session, 'Bash', { command: `${cli} run start --type REFACTOR --shards 1` }, extra);
    await send(session, { hook_event_name: 'PreToolUse', tool_name: 'Edit', tool_input: { file_path: join(project, 'a.mjs'), old_string: 'a', new_string: 'b' }, agent_id: 'impl' }, extra);
    const answer = await pre(session, 'Bash', { command: `${cli} run close` }, extra);
    const text = answer.hookSpecificOutput[field];
    assert.ok(text.includes(`${cli} dispatch --task-type REFACTOR --phase review --role code-reviewer`), text);
    assert.doesNotMatch(text, /No orchestrate-core run is open/);
  }
  const again = await pre('a', 'Bash', { command: `${cli} run close` });
  assert.equal(again.hookSpecificOutput.permissionDecision, 'deny');
  const history = (await readFile(join(project, '.orchestrator-run', 'history.jsonl'), 'utf8')).trim().split('\n').map((line) => JSON.parse(line));
  assert.deepEqual(history.map((line) => line.closed_without), [['review']], 'only the run with enforcement off was closed');
});

test('edits made by a script are changes too: a typed code run that ran one is sent back for review', () => {
  const heredoc = kilo('Bash', { command: "python - <<'EOF'\nopen('src/a.py','w').write('x')\nEOF" });
  assert.equal(last([PROMPT, SKILL, typed(), heredoc, bash('pytest -q'), CLOSE]), 'deny:close_incomplete');
  assert.equal(last([PROMPT, SKILL, typed(), bash('python3 scripts/rewrite.py'), CLOSE]), 'deny:close_incomplete');
  // Reading and running tests change nothing.
  assert.equal(last([PROMPT, SKILL, typed(), bash('grep -rn foo src'), bash('pytest -q'), CLOSE]), null);
});
