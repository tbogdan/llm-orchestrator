// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, mkdir, readdir } from 'node:fs/promises';
import * as gate from '../lib/flow-gate.mjs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { turnEndSignal, continueNudgeFor, MAX_STOP_CONTINUES, shellCommands, resumeNoticeFor, envFlag } from '../lib/flow-gate.mjs';
import { skippableIds } from '../lib/tool-use.mjs';
import { decide, emptySession, normalizePayload, handleHook, adherenceSummary, NUDGE, LOAD_NUDGE, ENTRYPOINT_NOTICE, dispatchNudgeFor, parseRunCommand, parseRoutingCalls, projectEngagement, entrypointNoticeFor } from '../lib/flow-gate.mjs';

// `file` (where an opt-out stands) is read by the tests of the opt-out itself (tests/opt-out-origin.test.mjs).
const engagementOf = async (...args) => { const { root, file, chain, ...rest } = await projectEngagement(...args); return rest; };
const DISPATCH_NUDGE = (n, type) => dispatchNudgeFor('llm-orchestrator', n, type);

const root = fileURLToPath(new URL('../', import.meta.url));
const CLI = join(root, 'bin', 'llm-orchestrator.mjs');
const T0 = Date.parse('2026-09-23T10:00:00Z');

const claude = (event, extra = {}) => normalizePayload({ hook_event_name: event, session_id: 's1', cwd: '/p', ...extra });
const tool = (tool_name, tool_input, extra = {}) => claude('PreToolUse', { tool_name, tool_input, ...extra });
const bash = (command, extra) => tool('Bash', { command }, extra);

const ALL_SKIPPED = new Set(skippableIds());
function run(events) {
  // A fixture that opens a typed run loaded the skill first; one that does not starts cold.
  let session = { ...emptySession('s1'), entrypoint_seen: events.some((event) => event.run?.action === 'start' && !event.run.trivial) };
  const outputs = [];
  const raw = [];
  const history = [];
  let now = T0;
  for (const event of events) {
    // Tool-use rules have their own tests (tool-use.test.mjs); here every tool counts as skipped.
    const result = decide(session, { skips: ALL_SKIPPED, ...event }, (now += 1000));
    session = result.session;
    // The once-per-session entrypoint notice and the tool-use reminders have their own
    // tests (`raw`); everywhere else `outputs` is about the work nudges.
    raw.push(result.output);
    outputs.push(['entrypoint', 'tool_use'].includes(result.output?.kind) ? null : result.output);
    history.push(...result.history);
  }
  return { session, outputs, raw, history };
}

// ------------------------------------------------------------------ nudge
test('a main-thread work tool with no open run gets the nudge, once per prompt', () => {
  // An ssh whose remote line only reads (`ssh prod ls`) is let through by the no-run hold (field-friction A2): a remote change is not.
  const { outputs } = run([claude('UserPromptSubmit'), bash('grep -rn foo src'), bash("ssh prod 'rm -rf /tmp/x'"), tool('Edit', { file_path: '/p/a.js' })]);
  assert.equal(outputs[1]?.additionalContext, LOAD_NUDGE);
  // After the reminder, work that changes something is refused until a run is open.
  assert.equal(outputs[2]?.kind, 'deny', 'a command after the reminder');
  assert.equal(outputs[2]?.why, 'no_run_work');
  assert.equal(outputs[3]?.kind, 'deny', 'an edit after the reminder');
  assert.equal(run([claude('UserPromptSubmit'), bash('grep -rn foo src'), bash('grep -rn bar src'), tool('Read', { file_path: '/p/a.js' })]).outputs.slice(2).every((output) => output === null), true, 'reading stays allowed');
});

test('the nudge returns on the next prompt if still no run was opened', () => {
  const { outputs } = run([claude('UserPromptSubmit'), bash('grep x'), claude('UserPromptSubmit'), bash('grep y')]);
  assert.equal(outputs[1]?.additionalContext, LOAD_NUDGE);
  assert.equal(outputs[3]?.additionalContext, LOAD_NUDGE);
});

test('reading the orchestration instructions and calling the CLI never trigger the nudge', () => {
  const { outputs } = run([
    claude('UserPromptSubmit'),
    tool('Read', { file_path: '/nonexistent-home/.agents/skills/orchestrate-core/SKILL.md' }),
    tool('Read', { file_path: '/p/AGENTS.md' }),
    tool('Read', { file_path: '/nonexistent-home/.agents/skills/orchestrate-core/workflows/bug-fix.md' }),
    bash('cat protocol.md'),
    bash('llm-orchestrator route --task BUG_FIX'),
    tool('Skill', { skill: 'orchestrate-core' }),
    tool('TodoWrite', { todos: [] }),
    tool('AskUserQuestion', { questions: [] }),
  ]);
  assert.ok(outputs.every((output) => output === null), JSON.stringify(outputs));
});

test('an open run silences the nudge; subagents are never nudged', () => {
  // CONFIG: in a code run the main thread's own edit is refused (tests/enforced-flow.test.mjs).
  const opened = run([claude('UserPromptSubmit'), bash('llm-orchestrator run start --type CONFIG --shards 3'), bash('grep x'), tool('Edit', { file_path: '/p/a.js' })]);
  assert.ok(opened.outputs.every((output) => output === null));
  assert.equal(opened.session.run.task_type, 'CONFIG');
  assert.equal(opened.session.run.planned_shards, 3);

  const sub = run([claude('UserPromptSubmit'), bash('grep x', { agent_id: 'a1', agent_type: 'Explore' })]);
  assert.equal(sub.outputs[1], null);
});

test('a trivial declaration silences the nudge and closes itself at the next prompt', () => {
  const { outputs, history, session } = run([
    claude('UserPromptSubmit'),
    bash('llm-orchestrator run start --trivial "typo in README"'),
    tool('Edit', { file_path: '/p/README.md' }),
    claude('UserPromptSubmit'),
  ]);
  assert.equal(outputs[2], null);
  assert.equal(session.run, null);
  assert.equal(history.length, 1);
  assert.equal(history[0].trivial, true);
  assert.equal(history[0].reason, 'typo in README');
  assert.equal(history[0].started_outside_flow, false);
});

test('a normal run survives prompts until run close, which writes the history line', () => {
  const { session, history } = run([
    claude('UserPromptSubmit'),
    bash('llm-orchestrator run start --type FEATURE --shards 2'),
    claude('SubagentStart', { agent_id: 'a1', agent_type: 'test-engineer' }),
    claude('UserPromptSubmit'),
    claude('SubagentStart', { agent_id: 'a2', agent_type: 'backend-fixer' }),
    bash('llm-orchestrator run close'),
  ]);
  assert.equal(session.run, null);
  assert.equal(history.length, 1);
  assert.deepEqual(
    { type: history[0].task_type, planned: history[0].planned_shards, started: history[0].subagents_started, outside: history[0].started_outside_flow },
    { type: 'FEATURE', planned: 2, started: 2, outside: false },
  );
});

test('work before run start marks the run as started outside the flow', () => {
  const { history } = run([claude('UserPromptSubmit'), bash('ssh prod ls'), bash('llm-orchestrator run start --type INCIDENT'), bash('llm-orchestrator run close')]);
  assert.equal(history[0].started_outside_flow, true);
});

test('a prompt that did work but never opened a run is recorded as skipped at the next prompt', () => {
  const { history } = run([claude('UserPromptSubmit'), bash('grep x'), tool('Edit', { file_path: '/p/a.js' }), claude('UserPromptSubmit')]);
  assert.equal(history.length, 1);
  assert.equal(history[0].skipped_flow, true);
  assert.equal(history[0].task_type, null);
});

test('opening a run over an open run closes the first by succession', () => {
  const { history, session } = run([claude('UserPromptSubmit'), bash('llm-orchestrator run start --type FEATURE'), bash('llm-orchestrator run start --type BUG_FIX')]);
  assert.equal(history.length, 1);
  assert.equal(history[0].closed_by, 'succession');
  assert.equal(session.run.task_type, 'BUG_FIX');
});

test('history lines carry ids, types, counts and times only', () => {
  const { history } = run([claude('UserPromptSubmit'), bash('llm-orchestrator run start --type FEATURE'), bash('secret-tool --token abc123'), bash('llm-orchestrator run close')]);
  const text = JSON.stringify(history);
  assert.ok(!text.includes('abc123') && !text.includes('secret-tool'), 'no tool input may reach the ledger');
  assert.deepEqual(Object.keys(history[0]).sort(), ['closed_at', 'closed_by', 'decide_calls', 'denied_dispatches', 'captures', 'closed_without', 'dispatch_calls', 'dispatch_nudged', 'frontier_uses', 'plain_questions', 'route_calls', 'spend_calls', 'unrouted_dispatches', 'duration_s', 'inline_reason', 'generic_dispatches', 'inline_after_nudge', 'live_calls', 'opened_at', 'overreach', 'planned_shards', 'reason', 'role_dispatches', 'session', 'skipped_flow', 'started_outside_flow', 'stop_continues', 'subagents_started', 'task_id', 'task_type', 'tool_followed', 'tool_nudges', 'tool_skipped', 'tool_use', 'trivial'].sort());
});

// ------------------------------------------------------------------ harness payloads
test('Codex apply_patch and OpenCode tool payloads normalize to the same events', () => {
  const codex = normalizePayload({ hook_event_name: 'PreToolUse', session_id: 's', turn_id: 't', tool_name: 'apply_patch', tool_input: { command: '*** Begin Patch' } });
  assert.equal(codex.kind, 'tool');
  const opencode = normalizePayload({ harness: 'opencode', hook_event_name: 'PreToolUse', session_id: 's', tool_name: 'read', tool_input: { filePath: '/p/AGENTS.md' } });
  assert.equal(opencode.kind, 'tool');
  assert.equal(opencode.instruction, true);
});

// ------------------------------------------------------------------ guarantees
test('with no run open the gate never blocks a turn or exits non-zero, and refuses only lines outside the hold grammar', async () => {
  const project = await mkdtemp(join(tmpdir(), 'flow-gate-'));
  await mkdir(join(project, '.git'));
  const payloads = [
    { hook_event_name: 'SessionStart', session_id: 's', source: 'startup' },
    { hook_event_name: 'UserPromptSubmit', session_id: 's', prompt: 'x' },
    { hook_event_name: 'PreToolUse', session_id: 's', tool_name: 'Bash', tool_input: { command: 'rm -rf /' } },
    { hook_event_name: 'PreToolUse', session_id: 's', tool_name: 'Edit', tool_input: { file_path: '/etc/passwd' } },
    { hook_event_name: 'SubagentStart', session_id: 's', agent_id: 'a' },
    { hook_event_name: 'Stop', session_id: 's' },
    { hook_event_name: 'PreToolUse', session_id: '../../escape', tool_name: 'Bash', tool_input: { command: 'ls' } },
  ];
  const raw = [...payloads.map((payload) => JSON.stringify(payload)), 'not json', '', '{"hook_event_name":'];
  const spoke = [];
  for (const input of raw) {
    const result = spawnSync(process.execPath, [CLI, 'gate', '--project', project], { input, encoding: 'utf8' });
    assert.equal(result.status, 0, `exit ${result.status} for ${input}`);
    assert.doesNotMatch(result.stdout, /"decision"/i, `forbidden turn decision for ${input}`);
    assert.equal(result.stderr, '', `stderr for ${input}`);
    if (result.stdout.includes('"permissionDecision"')) {
      // The one refusal with no run open: a shell line outside the hold grammar (`rm -rf /`), even on the first call.
      assert.match(JSON.parse(result.stdout).hookSpecificOutput.permissionDecisionReason, /no orchestrate-core run is open, and this shell line is not one of the shapes/, input);
      continue;
    }
    if (result.stdout.trim()) {
      const parsed = JSON.parse(result.stdout);
      assert.deepEqual(Object.keys(parsed), ['hookSpecificOutput']);
      assert.deepEqual(Object.keys(parsed.hookSpecificOutput).sort(), ['additionalContext', 'hookEventName']);
      spoke.push(parsed.hookSpecificOutput.hookEventName);
    }
  }
  assert.deepEqual(spoke, ['SessionStart', 'PreToolUse'], 'the guarantee must be exercised on a steered project, not a silent one');
});

test('a corrupt or unwritable ledger fails open: exit 0, no output', async () => {
  const project = await mkdtemp(join(tmpdir(), 'flow-gate-corrupt-'));
  await mkdir(join(project, '.orchestrator-run', 'sessions'), { recursive: true });
  await writeFile(join(project, '.orchestrator-run', 'sessions', 's.json'), '{broken');
  const input = JSON.stringify({ hook_event_name: 'PreToolUse', session_id: 's', tool_name: 'Bash', tool_input: { command: 'ls' } });
  const result = spawnSync(process.execPath, [CLI, 'gate', '--project', project], { input, encoding: 'utf8' });
  assert.equal(result.status, 0);
  assert.equal(result.stderr, '');
  // A project path that is a regular file cannot hold a ledger at all.
  const notADirectory = join(project, 'plain-file');
  await writeFile(notADirectory, 'x');
  const missing = spawnSync(process.execPath, [CLI, 'gate', '--project', notADirectory], { input, encoding: 'utf8' });
  assert.equal(missing.status, 0);
  assert.equal(missing.stdout, '');
});

test('handleHook persists state across invocations and appends history', async () => {
  const project = await mkdtemp(join(tmpdir(), 'flow-gate-io-'));
  await writeFile(join(project, 'AGENTS.md'), 'load the [orchestration entrypoint](.agents/skills/orchestrate/SKILL.md)\n');
  const send = (payload, now) => handleHook({ payload: { session_id: 'sx', ...payload }, project, now });
  await send({ hook_event_name: 'UserPromptSubmit' }, T0);
  const first = await send({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'grep x' } }, T0 + 1);
  assert.equal(first?.hookSpecificOutput?.additionalContext, LOAD_NUDGE);
  const second = await send({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'grep y' } }, T0 + 2);
  assert.equal(second, null);
  await send({ hook_event_name: 'PreToolUse', tool_name: 'Skill', tool_input: { skill: 'orchestrate-core' } }, T0 + 3);
  await send({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'llm-orchestrator run start --type BUG_FIX' } }, T0 + 3);
  await send({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'llm-orchestrator run close' } }, T0 + 4);
  const lines = (await readFile(join(project, '.orchestrator-run', 'history.jsonl'), 'utf8')).trim().split('\n').map((line) => JSON.parse(line));
  assert.equal(lines.length, 1);
  assert.equal(lines[0].started_outside_flow, true);
});

// ------------------------------------------------------------------ audit
test('adherenceSummary counts runs, trivial runs, runs started outside the flow and undispatched plans', () => {
  const summary = adherenceSummary([
    { task_type: 'FEATURE', trivial: false, skipped_flow: false, started_outside_flow: false, planned_shards: 3, subagents_started: 2 },
    { task_type: 'BUG_FIX', trivial: false, skipped_flow: false, started_outside_flow: true, planned_shards: 5, subagents_started: 0 },
    { task_type: null, trivial: true, skipped_flow: false, started_outside_flow: false, planned_shards: null, subagents_started: 0 },
    { task_type: null, trivial: false, skipped_flow: true, started_outside_flow: false, planned_shards: null, subagents_started: 0 },
  ]);
  assert.deepEqual(summary, { tasks: 4, runs: 3, trivial: 1, skipped_flow: 1, started_outside_flow: 1, planned_but_not_dispatched: 1, runs_without_plan: 0, inline_declared: 0, inline_after_nudge: 0, dispatch_calls: 0, unrouted_dispatches: 0, denied_dispatches: 0, plain_questions: 0, frontier_uses: 0, strategy_captures: 0, runs_closed_incomplete: 0, runs_dispatching_without_decide: 0, tool_reminders: 0, tool_reminders_followed: 0, tool_skips_applied: 0, tool_use: {}, trivial_overreach: 0, forced_continues: 0, role_dispatches: 0, generic_dispatches: 0, runs_without_roles: 0, below_fan_out: 0, turn_end_stops: 0, turn_end_marked: 0, turn_end_agreed: 0, turn_end_disagreed: 0 });
});

test('an event delivered twice (plugin + CLI install) is counted once', () => {
  const { outputs, history, session } = run([
    claude('UserPromptSubmit', { prompt_id: 'p1' }),
    claude('UserPromptSubmit', { prompt_id: 'p1' }),
    bash('llm-orchestrator run start --type FEATURE --shards 2', { tool_use_id: 't1' }),
    bash('llm-orchestrator run start --type FEATURE --shards 2', { tool_use_id: 't1' }),
    claude('SubagentStart', { agent_id: 'a1' }),
    claude('SubagentStart', { agent_id: 'a1' }),
  ]);
  assert.ok(outputs.every((output) => output === null));
  assert.equal(history.length, 0, 'a duplicated run start must not close the run by succession');
  assert.equal(session.run.subagents_started, 1);
});

test('the runnable form the nudge prints is recognised as the run command', () => {
  // The hold accepts only this package's own CLI (or an installed one) by absolute path.
  const cli = `node "${CLI}"`;
  const { session, outputs } = run([claude('UserPromptSubmit'), bash(`${cli} run start --type REFACTOR`), bash(`${cli} route --task REFACTOR`)]);
  assert.equal(session.run.task_type, 'REFACTOR');
  assert.ok(outputs.every((output) => output === null));
});

test('after the entrypoint is loaded, discovery reads before run start are not a deviation', () => {
  // The exact order the 2026-09-23 headless run followed: skill, protocol, grep, rtk check, run start.
  const { outputs, history } = run([
    claude('UserPromptSubmit'),
    tool('Skill', { skill: 'orchestrate-core' }),
    tool('Read', { file_path: '/nonexistent-home/.claude/skills/orchestrate-core/protocol.md' }),
    tool('Grep', { pattern: 'toggleTodo' }),
    bash('ls'),
    bash('git status'),
    bash('llm-orchestrator run start --type BUG_FIX --shards 2'),
    bash('llm-orchestrator run close'),
  ]);
  assert.ok(outputs.every((output) => output === null), JSON.stringify(outputs));
  assert.equal(history[0].started_outside_flow, false);
});

test('with the entrypoint loaded, an edit or a mutating command before run start still gets the nudge', () => {
  const first = (work) => run([claude('UserPromptSubmit'), tool('Skill', { skill: 'orchestrate-core' }), work]).outputs[2];
  // A line outside the hold grammar is refused on its first call, with the run commands in the reason.
  assert.equal(first(bash('npm install left-pad'))?.why, 'no_run_work');
  // A recognised change to project files is refused instead, before any reminder.
  for (const work of [tool('Edit', { file_path: '/p/a.js' }), bash('cat a.js > b.js')]) assert.equal(first(work)?.why, 'no_run_change', JSON.stringify(work));
  // A subagent start before any run is not nudged: it is denied (routing is enforced).
  assert.equal(run([claude('UserPromptSubmit'), tool('Skill', { skill: 'orchestrate-core' }), tool('Agent', { prompt: 'fix it' })]).outputs[2]?.kind, 'deny');
});

test('without the entrypoint, even a read-only grep is the start of unplanned work', () => {
  const { outputs } = run([claude('UserPromptSubmit'), tool('Grep', { pattern: 'x' })]);
  assert.equal(outputs[1]?.additionalContext, LOAD_NUDGE);
});

// ------------------------------------------------------------------ dispatch nudge
const work = (n) => Array.from({ length: n }, (_, index) => bash(`ssh prod "grep ERROR /var/log/app.log | tail -${index + 1}"`));

test('a planned multi-shard run with no subagent gets one dispatch nudge after six main-thread work calls', () => {
  const { outputs } = run([claude('UserPromptSubmit'), bash('llm-orchestrator run start --type FEATURE --shards 3'), ...work(8)]);
  const nudges = outputs.filter(Boolean);
  assert.equal(nudges.length, 1, JSON.stringify(outputs));
  assert.equal(outputs.indexOf(nudges[0]), 7, 'fires on the sixth work call after run start (2 per shard)');
  assert.equal(nudges[0].additionalContext, DISPATCH_NUDGE(3, 'FEATURE'));
});

test('the dispatch nudge stays silent once a subagent started, for --inline, and for single-shard runs', () => {
  const dispatched = run([claude('UserPromptSubmit'), bash('llm-orchestrator run start --type INCIDENT --shards 3'), claude('SubagentStart', { agent_id: 'a1' }), ...work(8)]);
  assert.ok(dispatched.outputs.every((output) => output === null));

  const inline = run([claude('UserPromptSubmit'), bash('llm-orchestrator run start --type CONFIG --shards 1 --inline "stateful:browser checkout session"'), ...work(8)]);
  assert.ok(inline.outputs.every((output) => output === null));
  assert.equal(inline.session.run.inline_reason, 'stateful:browser checkout session');
  const fanOut = run([claude('UserPromptSubmit'), bash('llm-orchestrator run start --type BUG_FIX --shards 2 --inline "stateful:browser checkout session"')]);
  assert.deepEqual([fanOut.outputs[1]?.kind, fanOut.outputs[1]?.why, fanOut.session.run], ['deny', 'inline_shards', null], '--inline on a plan of several shards is refused');

  const single = run([claude('UserPromptSubmit'), bash('llm-orchestrator run start --type BUG_FIX --shards 1'), ...work(8)]);
  assert.ok(single.outputs.every((output) => output === null));
});

test('subagent tool calls and instruction reads do not count toward the dispatch nudge', () => {
  const { outputs } = run([
    claude('UserPromptSubmit'),
    bash('llm-orchestrator run start --type INCIDENT --shards 2'),
    ...Array.from({ length: 8 }, () => bash('grep x', { agent_id: 'a9' })),
    ...Array.from({ length: 8 }, () => tool('Read', { file_path: '/p/AGENTS.md' })),
  ]);
  assert.ok(outputs.every((output) => output === null));
});

test('the audit counts inline declarations and evidence runs below the fan-out minimum', () => {
  const summary = adherenceSummary([
    { task_type: 'INCIDENT', trivial: false, skipped_flow: false, started_outside_flow: false, planned_shards: 1, subagents_started: 0, inline_reason: null, live_calls: 5 },
    { task_type: 'INVESTIGATION', trivial: false, skipped_flow: false, started_outside_flow: false, planned_shards: null, subagents_started: 0, inline_reason: null, live_calls: 5 },
    { task_type: 'RESEARCH', trivial: false, skipped_flow: false, started_outside_flow: false, planned_shards: 1, subagents_started: 0, inline_reason: 'stateful:ssh session', live_calls: 5 },
    { task_type: 'BUG_FIX', trivial: false, skipped_flow: false, started_outside_flow: false, planned_shards: 1, subagents_started: 0, inline_reason: null, live_calls: 5 },
    { task_type: 'INCIDENT', trivial: false, skipped_flow: false, started_outside_flow: false, planned_shards: 3, subagents_started: 3, inline_reason: null, live_calls: 5 },
  ]);
  assert.equal(summary.inline_declared, 1);
  assert.equal(summary.below_fan_out, 2, 'INCIDENT@1 and INVESTIGATION@null; the declared-inline RESEARCH run is excused');
});

test('two handlers receiving the same events concurrently record each event once', async () => {
  // Claude Code runs matching hooks in parallel: plugin + CLI install both fire.
  const project = await mkdtemp(join(tmpdir(), 'flow-gate-race-'));
  await writeFile(join(project, 'AGENTS.md'), 'uses orchestrate-core\n');
  const both = (payload) => Promise.all([0, 1].map(() => handleHook({ payload: { session_id: 'race', ...payload }, project })));
  await both({ hook_event_name: 'UserPromptSubmit', prompt_id: 'p1' });
  await both({ hook_event_name: 'PreToolUse', tool_name: 'Skill', tool_input: { skill: 'orchestrate-core' }, tool_use_id: 't0' });
  await both({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'llm-orchestrator run start --type INCIDENT --shards 2' }, tool_use_id: 't1' });
  await both({ hook_event_name: 'SubagentStart', agent_id: 'a1' });
  await both({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'llm-orchestrator run close' }, tool_use_id: 't2' });
  const lines = (await readFile(join(project, '.orchestrator-run', 'history.jsonl'), 'utf8')).trim().split('\n');
  assert.equal(lines.length, 1, lines.join('\n'));
  assert.equal(JSON.parse(lines[0]).subagents_started, 1);
});

test('echo and printf without redirection are read-only discovery', () => {
  const { outputs } = run([claude('UserPromptSubmit'), tool('Skill', { skill: 'orchestrate-core' }), bash('find .agents -maxdepth 4 -type f | sort && echo --- && cat AGENTS.md')]);
  assert.ok(outputs.every((output) => output === null));
  const { outputs: redirected } = run([claude('UserPromptSubmit'), tool('Skill', { skill: 'orchestrate-core' }), bash('echo x > notes.md')]);
  assert.equal(redirected[2]?.why, 'no_run_change');
});

// ------------------------------------------------------------------ trivial overreach + turn end
const edit = (file_path, extra) => tool('Edit', { file_path, old_string: 'a', new_string: 'b' }, extra);
const TRIVIAL = bash('llm-orchestrator run start --trivial "one-line fix"');

test('the start nudge presents trivial as the narrow exception', () => {
  assert.match(NUDGE, /only for a one-line change such as a typo or a version bump/);
});

test('a trivial run that edits a second file gets one overreach nudge', () => {
  const { outputs, session } = run([claude('UserPromptSubmit'), TRIVIAL, edit('/p/src/a.mjs'), edit('/p/src/a.mjs'), edit('/p/src/b.mjs'), edit('/p/src/c.mjs')]);
  assert.deepEqual(outputs.map((output) => output?.kind ?? null), [null, null, null, null, 'overreach', 'deny'], 'the next edit after the overreach reminder is refused');
  assert.equal(outputs[5].why, 'trivial_edit');
  assert.match(outputs[4].additionalContext, /declared trivial, but it now touches 2 files/);
  assert.ok(session.run.edited_files.every((entry) => /^[0-9a-f]{12}$/.test(entry)), 'only hashes of paths, never paths');
});

test('a trivial run that adds or edits a test gets the overreach nudge at once', () => {
  for (const testFile of ['/p/test/avg.test.mjs', '/p/src/__tests__/x.js', '/p/spec/y_spec.rb', '/p/tests/test_z.py']) {
    const { outputs } = run([claude('UserPromptSubmit'), TRIVIAL, tool('Write', { file_path: testFile, content: 'x' })]);
    assert.equal(outputs[2]?.kind, 'overreach', testFile);
  }
});

test('Codex apply_patch counts every file in the patch', () => {
  const patch = '*** Begin Patch\n*** Update File: src/a.mjs\n@@\n-x\n+y\n*** Add File: src/b.mjs\n+z\n*** End Patch';
  const { outputs } = run([claude('UserPromptSubmit'), TRIVIAL, tool('apply_patch', { command: patch })]);
  assert.equal(outputs[2]?.kind, 'overreach');
});

test('a typed run never gets the overreach nudge', () => {
  const { outputs } = run([claude('UserPromptSubmit'), bash('llm-orchestrator run start --type CONFIG --shards 1'), edit('/p/a.mjs'), edit('/p/b.mjs'), edit('/p/test/a.test.mjs')]);
  assert.ok(outputs.every((output) => output === null));
});

test('Stop closes a trivial run at the end of the turn, records overreach, and emits nothing', () => {
  const { outputs, history, session } = run([claude('UserPromptSubmit'), TRIVIAL, edit('/p/a.mjs'), edit('/p/b.mjs'), claude('Stop')]);
  assert.equal(outputs[4], null);
  assert.equal(session.run, null);
  assert.equal(history.length, 1);
  assert.equal(history[0].closed_by, 'turn_end');
  assert.equal(history[0].overreach, true);
});

test('Stop leaves a typed run open across turns', () => {
  const { session, history } = run([claude('UserPromptSubmit'), bash('llm-orchestrator run start --type BUG_FIX'), claude('Stop')]);
  assert.equal(session.run.task_type, 'BUG_FIX');
  assert.equal(history.length, 0);
});

test('the audit counts trivial overreach', () => {
  const summary = adherenceSummary([
    { task_type: null, trivial: true, overreach: true, skipped_flow: false, started_outside_flow: false, planned_shards: null, subagents_started: 0, inline_reason: null },
    { task_type: null, trivial: true, overreach: false, skipped_flow: false, started_outside_flow: false, planned_shards: null, subagents_started: 0, inline_reason: null },
  ]);
  assert.equal(summary.trivial_overreach, 1);
});

test('subagent tool calls never touch the ledger, so they cannot contend for the session lock', async () => {
  const project = await mkdtemp(join(tmpdir(), 'flow-gate-subagent-io-'));
  await writeFile(join(project, 'AGENTS.md'), 'uses orchestrate-core\n');
  const out = await handleHook({ payload: { session_id: 'sub', hook_event_name: 'PreToolUse', agent_id: 'a1', tool_name: 'Edit', tool_input: { file_path: '/p/x' } }, project });
  assert.equal(out, null);
  await assert.rejects(readFile(join(project, '.orchestrator-run', 'sessions', 'sub.json'), 'utf8'), 'a subagent tool call must not create or write session state');
});

test('a lock left by a dead handler is taken over at once, not after the stale timeout', async () => {
  const project = await mkdtemp(join(tmpdir(), 'flow-gate-deadlock-'));
  await writeFile(join(project, 'AGENTS.md'), 'uses orchestrate-core\n');
  const lock = join(project, '.orchestrator-run', 'sessions', 'dead.json.lock');
  await mkdir(lock, { recursive: true });
  await writeFile(join(lock, 'owner'), '999999\n'); // no such process
  const started = Date.now();
  await handleHook({ payload: { session_id: 'dead', hook_event_name: 'SubagentStart', agent_id: 'a1' }, project });
  assert.ok(Date.now() - started < 1000, `took ${Date.now() - started}ms`);
  const session = JSON.parse(await readFile(join(project, '.orchestrator-run', 'sessions', 'dead.json'), 'utf8'));
  assert.equal(session.subagents_without_run, 1, 'the event must be recorded, not dropped');
});

// ------------------------------------------------------------------ findings from real Events sessions
test('resuming a subagent (SendMessage) is not a new dispatch, even long after it started', () => {
  // Events session 1c2aa1a8: 4 dispatches + 1 resume were counted as 5. The seen-window
  // dedup had long evicted the first SubagentStart by the time the resume fired.
  const filler = Array.from({ length: 80 }, (_, index) => bash(`grep ${index}`, { tool_use_id: `f${index}` }));
  const { session } = run([
    claude('UserPromptSubmit'),
    bash('llm-orchestrator run start --type INCIDENT --shards 4'),
    ...['a1', 'a2', 'a3', 'a4'].map((agent_id) => claude('SubagentStart', { agent_id })),
    ...filler,
    claude('SubagentStart', { agent_id: 'a1' }),
  ]);
  assert.equal(session.run.subagents_started, 4);
  assert.ok(session.run.subagent_ids.every((entry) => /^[0-9a-f]{12}$/.test(entry)));
});

test('SessionEnd closes whatever run is still open, typed or trivial', () => {
  const { history, session } = run([claude('UserPromptSubmit'), bash('llm-orchestrator run start --type INVESTIGATION --shards 5'), claude('SessionEnd')]);
  assert.equal(session.run, null);
  assert.equal(history.length, 1);
  assert.equal(history[0].closed_by, 'session_end');
  assert.equal(history[0].task_type, 'INVESTIGATION');
});

test('below_fan_out does not flag an evidence run that did dispatch two or more subagents', () => {
  const summary = adherenceSummary([
    { task_type: 'INCIDENT', trivial: false, skipped_flow: false, planned_shards: 1, subagents_started: 4, inline_reason: null, live_calls: 5 },
    { task_type: 'INCIDENT', trivial: false, skipped_flow: false, planned_shards: 1, subagents_started: 0, inline_reason: null, live_calls: 5 },
  ]);
  assert.equal(summary.below_fan_out, 1);
});

test('the dispatch reminder threshold is proportional: two main-thread work calls per planned shard', () => {
  for (const [shards, expectedAt] of [[2, 4], [3, 6], [5, 10]]) {
    const { outputs } = run([claude('UserPromptSubmit'), bash(`llm-orchestrator run start --type FEATURE --shards ${shards}`), ...work(12)]);
    const at = outputs.findIndex((output) => output?.kind === 'dispatch');
    assert.equal(at - 1, expectedAt, `--shards ${shards}: nudge after ${at - 1} work calls, expected ${expectedAt}`);
  }
});

// ------------------------------------------------------------------ role adherence
test('subagents are classified as orchestrator roles or generic by agent_type', () => {
  const { session } = run([
    claude('UserPromptSubmit'),
    bash('llm-orchestrator run start --type INCIDENT --shards 3'),
    claude('SubagentStart', { agent_id: 'a1', agent_type: 'production-telemetry-collector' }),
    claude('SubagentStart', { agent_id: 'a2', agent_type: 'llm-orchestrator:route-data-flow-tracer' }),
    claude('SubagentStart', { agent_id: 'a3', agent_type: 'general-purpose' }),
    claude('SubagentStart', { agent_id: 'a4', agent_type: 'Explore' }),
    claude('SubagentStart', { agent_id: 'a5' }),
    claude('SubagentStart', { agent_id: 'a3', agent_type: 'general-purpose' }), // resume: not counted again
  ]);
  assert.equal(session.run.subagents_started, 5);
  assert.equal(session.run.role_dispatches, 2, 'plain and plugin-namespaced role ids both count');
  assert.equal(session.run.generic_dispatches, 2, 'general-purpose and Explore are not orchestrator roles');
});

test('the dispatch reminder names the roles of the task flow', () => {
  const { outputs } = run([claude('UserPromptSubmit'), bash('llm-orchestrator run start --type INCIDENT --shards 2'), ...work(6)]);
  const text = outputs.find((output) => output?.kind === 'dispatch').additionalContext;
  assert.match(text, /production-telemetry-collector, route-data-flow-tracer/);
  assert.match(text, /not a general-purpose agent/);
  assert.doesNotMatch(text, /orchestrator,|, orchestrator/, 'the orchestrator is the main thread, never a dispatch target');
});

test('the audit counts generic dispatches and runs that used no orchestrator role', () => {
  const summary = adherenceSummary([
    { task_type: 'INCIDENT', trivial: false, skipped_flow: false, planned_shards: 3, subagents_started: 3, role_dispatches: 0, generic_dispatches: 3 },
    { task_type: 'FEATURE', trivial: false, skipped_flow: false, planned_shards: 2, subagents_started: 2, role_dispatches: 2, generic_dispatches: 0 },
    { task_type: 'BUG_FIX', trivial: false, skipped_flow: false, planned_shards: 2, subagents_started: 2, role_dispatches: 1, generic_dispatches: 1 },
  ]);
  assert.equal(summary.generic_dispatches, 4);
  assert.equal(summary.role_dispatches, 3);
  assert.equal(summary.runs_without_roles, 1);
});

test('plugin-namespaced agent types resolve to roles in both spellings', async () => {
  const { roleKind } = await import('../lib/flow-gate.mjs');
  assert.equal(roleKind('llm-orchestrator:backend-fixer'), 'role');
  assert.equal(roleKind('caveman:cavecrew-builder'), 'role');
  assert.equal(roleKind('general-purpose'), 'generic');
  assert.equal(roleKind(undefined), null);
});

// ------------------------------------------------------------------ evidence flows: earlier + second reminder
test('evidence flows get the dispatch reminder after one work call per shard', () => {
  const { outputs } = run([claude('UserPromptSubmit'), bash('llm-orchestrator run start --type INCIDENT --shards 3'), ...work(12)]);
  const first = outputs.findIndex((output) => output?.kind === 'dispatch');
  assert.equal(first - 1, 3, 'INCIDENT --shards 3: first reminder after 3 work calls');
});

test('an ignored reminder on an evidence flow gets exactly one firmer follow-up', () => {
  const { outputs, session } = run([claude('UserPromptSubmit'), bash('llm-orchestrator run start --type INVESTIGATION --shards 2'), ...work(20)]);
  const kinds = outputs.map((output, index) => output && [index - 1, output.kind]).filter(Boolean);
  assert.deepEqual(kinds, [[2, 'dispatch'], [4, 'dispatch_followup']]);
  assert.match(outputs[5].additionalContext, /reminder was not acted on/);
  assert.equal(session.run.dispatch_nudges, 2);
});

test('non-evidence flows keep one reminder at two calls per shard, never a follow-up', () => {
  const { outputs } = run([claude('UserPromptSubmit'), bash('llm-orchestrator run start --type FEATURE --shards 2'), ...work(20)]);
  assert.deepEqual(outputs.map((output, index) => output && [index - 1, output.kind]).filter(Boolean), [[4, 'dispatch']]);
});

test('no follow-up once a subagent started or the chain was declared inline', () => {
  const dispatched = run([claude('UserPromptSubmit'), bash('llm-orchestrator run start --type INCIDENT --shards 2'), ...work(3), claude('SubagentStart', { agent_id: 'a1', agent_type: 'production-telemetry-collector' }), ...work(10)]);
  assert.equal(dispatched.outputs.filter((output) => output?.kind === 'dispatch_followup').length, 0);
});

test('--inline declared after a dispatch reminder is recorded as retroactive', () => {
  const { history } = run([
    claude('UserPromptSubmit'),
    bash('llm-orchestrator run start --type INVESTIGATION --shards 3'),
    ...work(4),
    bash('llm-orchestrator run start --type INVESTIGATION --inline "stateful: evidence already read"'),
    bash('llm-orchestrator run close'),
  ]);
  assert.equal(history.length, 2);
  assert.equal(history[1].inline_after_nudge, true);
  const upfront = run([claude('UserPromptSubmit'), bash('llm-orchestrator run start --type INCIDENT --shards 1 --inline "stateful:ssh session"'), bash('llm-orchestrator run close')]);
  assert.equal(upfront.history[0].inline_after_nudge, false);
  assert.equal(adherenceSummary(history).inline_after_nudge, 1);
});

// ------------------------------------------------------------------ A: trivial is not an investigation
test('a trivial run that keeps working past eight calls gets the overreach reminder, even read-only', () => {
  const reads = Array.from({ length: 10 }, (_, index) => tool('Read', { file_path: `/p/logs/${index}.log` }, { tool_use_id: `r${index}` }));
  const { outputs, history } = run([claude('UserPromptSubmit'), TRIVIAL, ...reads, claude('Stop')]);
  const at = outputs.findIndex((output) => output?.kind === 'overreach');
  assert.equal(at - 1, 9, 'fires on the ninth work call under a trivial run');
  assert.match(outputs[at].additionalContext, /not an investigation/);
  assert.equal(history[0].overreach, true);
});

// ------------------------------------------------------------------ B: --inline must name live state
test('--inline without a stateful: reason is not a valid run', async () => {
  const { parseRunArgs } = await import('../lib/flow-gate.mjs');
  assert.equal(parseRunArgs(['start', '--type', 'INCIDENT', '--inline', 'small bounded evidence review']), null);
  assert.equal(parseRunArgs(['start', '--type', 'INCIDENT', '--inline', 'stateful:']), null, 'the state must be named');
  assert.equal(parseRunArgs(['start', '--type', 'INCIDENT', '--inline', 'stateful:browser checkout session']).inline, 'stateful:browser checkout session');
  const { session } = run([claude('UserPromptSubmit'), bash('llm-orchestrator run start --type INCIDENT --shards 2 --inline "no change requested"')]);
  assert.equal(session.run, null, 'an invalid --inline opens no run, so the steering stays on');
});

test('the run CLI rejects an --inline reason that names no state, with a pointed message', () => {
  const result = spawnSync(process.execPath, [CLI, 'run', 'start', '--type', 'INCIDENT', '--inline', 'small review'], { encoding: 'utf8' });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /--inline must name the live state/);
});

// ------------------------------------------------------------------ C: evidence size — live sources
const live = (n) => Array.from({ length: n }, (_, index) => bash(`ssh prod-api "tail -n 200 /var/log/app.log | grep -c ERROR${index}"`));
const local = (n) => Array.from({ length: n }, (_, index) => tool('Read', { file_path: `/p/logs/${index}.log` }));

test('in evidence flows the follow-up reminder is for live sources only', () => {
  const localOnly = run([claude('UserPromptSubmit'), bash('llm-orchestrator run start --type INVESTIGATION --shards 2'), ...local(12)]);
  assert.deepEqual(localOnly.outputs.map((o) => o?.kind).filter(Boolean), ['dispatch'], 'small local evidence: one reminder, no follow-up');
  const liveRun = run([claude('UserPromptSubmit'), bash('llm-orchestrator run start --type INVESTIGATION --shards 2'), ...live(12)]);
  assert.deepEqual(liveRun.outputs.map((o) => o?.kind).filter(Boolean), ['dispatch', 'dispatch_followup']);
  assert.equal(liveRun.session.run.live_calls, 12);
});

test('below_fan_out counts only evidence runs that touched live sources', () => {
  const summary = adherenceSummary([
    { task_type: 'INCIDENT', trivial: false, skipped_flow: false, planned_shards: 1, subagents_started: 0, inline_reason: null, live_calls: 0 },
    { task_type: 'INCIDENT', trivial: false, skipped_flow: false, planned_shards: 1, subagents_started: 0, inline_reason: null, live_calls: 7 },
  ]);
  assert.equal(summary.below_fan_out, 1);
});

test('live sources are recognised: ssh, remote databases, cluster and cloud CLIs, HTTP clients', async () => {
  const { isLiveSource } = await import('../lib/flow-gate.mjs');
  for (const command of ['ssh prod "uptime"', 'rtk ssh db1 ls', 'psql -h prod -c "select 1"', 'mysql -h x', 'kubectl logs api-7f', 'docker exec api cat /log', 'aws logs tail /api', 'gcloud logging read', 'curl -s https://api.example.com/health', 'redis-cli -h cache info']) {
    assert.ok(isLiveSource(command), command);
  }
  for (const command of ['cat logs/api.log', 'grep ERROR logs/*.log', 'node --test', 'git log']) assert.ok(!isLiveSource(command), command);
});

test('a trivial run counts its live calls, and querying production twice is not trivial', () => {
  const { outputs, session } = run([claude('UserPromptSubmit'), TRIVIAL, ...live(3)]);
  assert.equal(session.run.live_calls, 3);
  const at = outputs.findIndex((output) => output?.kind === 'overreach');
  assert.equal(at - 1, 2, 'fires on the second live call, long before eight work calls');
  assert.match(outputs[at].additionalContext, /live/);
});

// ------------------------------------------------------------------ chained run commands
test('a compound command with run close then run start opens the new run: the last run command wins', () => {
  const chained = 'node "/x/bin/llm-orchestrator.mjs" run close; node "/x/bin/llm-orchestrator.mjs" run start --type FEATURE --shards 2';
  assert.deepEqual(parseRunCommand(chained), { action: 'start', trivial: false, reason: null, type: 'FEATURE', shards: 2, inline: null });
  assert.deepEqual(parseRunCommand('llm-orchestrator run start --type BUG_FIX && llm-orchestrator run close'), { action: 'close' });
  const { session, history } = run([
    claude('UserPromptSubmit'),
    bash('llm-orchestrator run start --type BUG_FIX'),
    bash(chained),
  ]);
  assert.equal(session.run?.task_type, 'FEATURE', 'the run must not end up closed');
  assert.equal(history.length, 1);
});

test('a shell operator glued to a run argument ends that run command', () => {
  assert.equal(parseRunCommand('llm-orchestrator run start --type FEATURE; echo done')?.type, 'FEATURE');
  assert.equal(parseRunCommand('llm-orchestrator run start --type FEATURE --shards 3&& echo ok')?.shards, 3);
  assert.equal(parseRunCommand('llm-orchestrator run close; llm-orchestrator run start --type BOGUS')?.action, 'close', 'an invalid later command does not hide a valid earlier one');
  assert.equal(parseRunCommand('llm-orchestrator run start --trivial "typo; in README"')?.reason, 'typo; in README', 'operators inside quotes stay in the value');
});

// ------------------------------------------------------------------ engagement: opt-out, not opt-in
const HOOK_WORK = { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'grep x' } };
async function projectDir(prefix, files = { '.git/HEAD': 'ref: refs/heads/main\n' }) {
  const project = await mkdtemp(join(tmpdir(), prefix));
  for (const [path, content] of Object.entries(files)) {
    await mkdir(join(project, path, '..'), { recursive: true });
    await writeFile(join(project, path), content);
  }
  return project;
}
const ledgerExists = (project) => readFile(join(project, '.orchestrator-run', '.gitignore'), 'utf8').then(() => true, () => false);

test('any project is steered without a per-project install: a git checkout, or one with AGENTS.md / CLAUDE.md', async () => {
  for (const files of [{ '.git/HEAD': 'x\n' }, { '.git': 'gitdir: ../elsewhere\n' }, { 'AGENTS.md': '# Some other project\n' }, { 'CLAUDE.md': '# Notes\n' }]) {
    const project = await projectDir('flow-gate-any-', files);
    assert.deepEqual(await engagementOf(project, { env: {}, home: '/nonexistent-home' }), { engaged: true, state: 'engaged', signal: Object.keys(files)[0].split('/')[0] });
    const out = await handleHook({ payload: { session_id: 'z', ...HOOK_WORK }, project, env: {}, home: '/nonexistent-home' });
    assert.match(out?.hookSpecificOutput?.additionalContext ?? '', /run start/, JSON.stringify(files));
    assert.equal(await ledgerExists(project), true);
  }
});

test('a project opts out with .orchestrator-off, an "orchestrate-core: off" line, or LLM_ORCHESTRATOR_OFF=1 — and gets no ledger', async () => {
  const cases = [
    { files: { '.git/HEAD': 'x\n', '.orchestrator-off': '' }, env: {}, signal: '.orchestrator-off' },
    { files: { 'AGENTS.md': '# App\n\nOrchestrate-Core: OFF\n' }, env: {}, signal: 'AGENTS.md' },
    { files: { '.git/HEAD': 'x\n', 'CLAUDE.md': 'notes\n<!-- orchestrate-core: off -->\n' }, env: {}, signal: 'CLAUDE.md' },
    { files: { '.git/HEAD': 'x\n' }, env: { LLM_ORCHESTRATOR_OFF: '1' }, signal: 'LLM_ORCHESTRATOR_OFF' },
  ];
  for (const { files, env, signal } of cases) {
    const project = await projectDir('flow-gate-off-', files);
    assert.deepEqual(await engagementOf(project, { env, home: '/nonexistent-home' }), { engaged: false, state: 'opted_out', signal });
    for (const payload of [{ hook_event_name: 'SessionStart' }, { hook_event_name: 'UserPromptSubmit' }, HOOK_WORK,
      { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'llm-orchestrator run start --type FEATURE' } }]) {
      const answer = await handleHook({ payload: { session_id: 'off', ...payload }, project, env, home: '/nonexistent-home' });
      // The session start says that the gate is off, and by what; nothing else is said or refused.
      if (payload.hook_event_name === 'SessionStart') assert.ok(answer.hookSpecificOutput.additionalContext.includes(signal), signal);
      else assert.equal(answer, null, signal);
    }
    assert.equal(await ledgerExists(project), false, `${signal}: an opted-out project must get no ledger, even for an explicit run start`);
  }
  const mention = await projectDir('flow-gate-mention-', { 'AGENTS.md': 'To opt out, add a line saying `orchestrate-core: off` to this file.\n' });
  assert.equal((await projectEngagement(mention, { env: {}, home: '/nonexistent-home' })).engaged, true, 'a sentence that mentions the directive is not the directive');
});

test('outside a project nothing engages: a bare directory and the home directory stay untouched', async () => {
  const bare = await mkdtemp(join(tmpdir(), 'flow-gate-bare-'));
  assert.deepEqual(await engagementOf(bare, { env: {}, home: '/nonexistent-home' }), { engaged: false, state: 'not_a_project', signal: null });
  assert.equal(await handleHook({ payload: { session_id: 'b', hook_event_name: 'UserPromptSubmit' }, project: bare, env: {}, home: '/nonexistent-home' }), null);
  assert.equal(await ledgerExists(bare), false);

  const home = await projectDir('flow-gate-home-', { 'CLAUDE.md': '# my global notes\n', '.git/HEAD': 'x\n' });
  assert.deepEqual(await engagementOf(home, { env: {}, home }), { engaged: false, state: 'not_a_project', signal: 'home' });
  assert.equal(await handleHook({ payload: { session_id: 'h', ...HOOK_WORK }, project: home, env: {}, home }), null);
  assert.equal(await ledgerExists(home), false);

  // An explicit run start still opts a bare directory in.
  await handleHook({ payload: { session_id: 'b', hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'llm-orchestrator run start --type FEATURE' } }, project: bare, env: {}, home: '/nonexistent-home' });
  assert.equal(await ledgerExists(bare), true);
  assert.deepEqual(await engagementOf(bare, { env: {}, home: '/nonexistent-home' }), { engaged: true, state: 'engaged', signal: 'ledger' });
});

test('an explicit orchestrator command in the prompt opts a bare directory in: notice, ledger, and the gate stays engaged', async () => {
  const env = {};
  const home = '/nonexistent-home';
  const bare = await mkdtemp(join(tmpdir(), 'flow-gate-invoked-'));
  const out = await handleHook({ payload: { session_id: 'inv', hook_event_name: 'UserPromptSubmit', prompt: '/llm-orchestrator:task "fix it"' }, project: bare, env, home });
  assert.ok(out, 'the invoked prompt is answered');
  assert.ok(out.hookSpecificOutput.additionalContext.includes(ENTRYPOINT_NOTICE));
  assert.equal(await ledgerExists(bare), true);
  assert.deepEqual(await engagementOf(bare, { env, home }), { engaged: true, state: 'engaged', signal: 'ledger' });
  const steered = await handleHook({ payload: { session_id: 'inv', ...HOOK_WORK }, project: bare, env, home });
  assert.ok(steered, 'a work tool after the invoked prompt is steered, so the gate stayed engaged');
});

test('bare /cmd and /prompts:cmd invoke too; lookalikes, mid-sentence mentions and plain prompts do not', async () => {
  const env = {};
  const home = '/nonexistent-home';
  for (const prompt of ['/task x', '  \n/prompts:task x', '/llm-orchestrator:incident-start', '/orchestrate-core', '/llm-orchestrator:whatever now']) {
    const bare = await mkdtemp(join(tmpdir(), 'flow-gate-invoked-'));
    const out = await handleHook({ payload: { session_id: 'inv', hook_event_name: 'UserPromptSubmit', prompt }, project: bare, env, home });
    assert.ok(out, `${JSON.stringify(prompt)} engages`);
    assert.equal(await ledgerExists(bare), true, prompt);
  }
  for (const prompt of ['/taskforce x', '/task-foo x', 'please run /llm-orchestrator:task now', 'fix the bug', '/prompts:other x', '/llm-orchestrator:', '', 42]) {
    const bare = await mkdtemp(join(tmpdir(), 'flow-gate-invoked-'));
    const out = await handleHook({ payload: { session_id: 'inv', hook_event_name: 'UserPromptSubmit', prompt }, project: bare, env, home });
    assert.equal(out, null, `${JSON.stringify(prompt)} does not engage`);
    assert.equal(await ledgerExists(bare), false, String(prompt));
  }
});

test('an invoked prompt in an opted-out project stays untouched', async () => {
  const project = await projectDir('flow-gate-invoked-off-', { '.git/HEAD': 'x\n', '.orchestrator-off': '' });
  const state = await mkdtemp(join(tmpdir(), 'flow-gate-invoked-off-state-'));
  const send = () => handleHook({ payload: { session_id: 'inv', hook_event_name: 'UserPromptSubmit', prompt: '/llm-orchestrator:task "x"' }, project, env: { LLM_ORCHESTRATOR_STATE: state }, home: '/nonexistent-home' });
  // The first event of a session, of any kind, says once that the gate is off; nothing else is said or done.
  const out = await send();
  assert.deepEqual(Object.keys(out), ['hookSpecificOutput']);
  assert.match(out.hookSpecificOutput.additionalContext, /^The orchestrate-core flow gate is off in this project: `\.orchestrator-off`/);
  assert.equal(await send(), null);
  assert.equal(await ledgerExists(project), false);
});

test('an invoked prompt in the home directory leaves no ledger there', async () => {
  const home = await mkdtemp(join(tmpdir(), 'flow-gate-invoked-home-'));
  const out = await handleHook({ payload: { session_id: 'invh', hook_event_name: 'UserPromptSubmit', prompt: '/llm-orchestrator:task "x"' }, project: home, env: {}, home });
  assert.equal(out, null);
  assert.equal(await ledgerExists(home), false);
});

// ------------------------------------------------------------------ the hook gets the skill loaded
test('the first prompt of a session is told to load orchestrate-core — once per session, never after it is loaded', () => {
  const first = run([claude('UserPromptSubmit'), claude('UserPromptSubmit'), bash('grep x'), claude('UserPromptSubmit')]);
  assert.equal(first.raw[0]?.additionalContext, ENTRYPOINT_NOTICE);
  assert.equal(first.raw[0]?.kind, 'entrypoint');
  assert.equal(first.raw[1], null, 'not per prompt');
  assert.equal(first.raw[3], null);

  const viaSessionStart = run([claude('SessionStart', { source: 'startup' }), claude('UserPromptSubmit'), claude('SessionStart', { source: 'resume' })]);
  assert.equal(viaSessionStart.raw[0]?.additionalContext, ENTRYPOINT_NOTICE);
  assert.deepEqual(viaSessionStart.raw.slice(1), [null, null], 'SessionStart already said it');

  // A session file written before this field existed, in which the skill was loaded by hand.
  const loaded = { ...emptySession('s1') };
  delete loaded.entrypoint_announced;
  delete loaded.entrypoint_seen;
  let state = decide(loaded, tool('Skill', { skill: 'llm-orchestrator:orchestrate-core' }), T0);
  assert.equal(state.session.entrypoint_seen, true);
  state = decide(state.session, claude('UserPromptSubmit'), T0 + 1);
  assert.equal(state.output, null, 'never repeated once the entrypoint was loaded in the session');
});

test('the notice names the skill under each harness spelling, the run, and the opt-out', () => {
  for (const needle of ['orchestrate-core', 'llm-orchestrator:orchestrate-core', 'Skill tool', '.agents/skills/orchestrate/SKILL.md', 'open a run', '.orchestrator-off']) {
    assert.ok(ENTRYPOINT_NOTICE.includes(needle), needle);
  }
  assert.ok(ENTRYPOINT_NOTICE.split(/(?<=\.)\s+(?=[A-Z])/).length <= 2, 'one or two sentences');
  assert.doesNotMatch(ENTRYPOINT_NOTICE, /deny|block/i);
});

test('the work nudge also says to load the skill until the entrypoint was loaded in the session', () => {
  const cold = run([claude('UserPromptSubmit'), bash('grep x')]);
  assert.equal(cold.outputs[1]?.additionalContext, LOAD_NUDGE);
  assert.match(LOAD_NUDGE, /load the orchestrate-core skill/i);
  // The load instruction and its "no skill load" are the whole difference: every other word is the plain nudge.
  assert.equal(LOAD_NUDGE.replace(', no skill load', '').replace(/load the orchestrate-core skill, .*?, then /, ''), NUDGE);

  // Loaded on an earlier prompt of the same session: the per-prompt flag reset, the session one did not.
  const warm = run([claude('UserPromptSubmit'), tool('Skill', { skill: 'orchestrate-core' }), claude('UserPromptSubmit'), bash('grep x')]);
  assert.equal(warm.outputs[3]?.additionalContext, NUDGE);
});

test('hookEventName is the event that fired, on every channel the gate speaks through', async () => {
  const cliPath = 'node "/rt/bin/llm-orchestrator.mjs"';
  for (const first of ['SessionStart', 'UserPromptSubmit']) {
    const project = await projectDir('flow-gate-event-');
    const send = (payload) => handleHook({ payload: { session_id: 'e', ...payload }, project, env: {}, home: '/nonexistent-home', cli: cliPath });
    const notice = await send({ hook_event_name: first });
    // The home is empty, so every mandatory tool is missing there (the check reads that home, not the machine's);
    // tools offered at install only (the security review skills) are not asked about at session start.
    assert.deepEqual(Object.keys(notice.hookSpecificOutput).sort(), ['additionalContext', 'hookEventName']);
    assert.equal(notice.hookSpecificOutput.hookEventName, first);
    const context = notice.hookSpecificOutput.additionalContext;
    assert.ok(context.startsWith(entrypointNoticeFor(cliPath)), context);
    assert.match(context, /Tools this workflow relies on are missing:\n- Superpowers \(mandatory\)/);
    assert.doesNotMatch(context, /Trail of Bits|trailofbits-security/);
    assert.equal(await send({ hook_event_name: 'UserPromptSubmit' }), null);
    const nudge = await send(HOOK_WORK);
    assert.equal(nudge.hookSpecificOutput.hookEventName, 'PreToolUse');
    assert.ok(nudge.hookSpecificOutput.additionalContext.includes(`${cliPath} run start`));
    const session = JSON.parse(await readFile(join(project, '.orchestrator-run', 'sessions', 'e.json'), 'utf8'));
    assert.equal(session.entrypoint_announced, true);
    assert.doesNotMatch(JSON.stringify(session), /grep x/, 'the ledger stores no tool input');
  }
});

test('a subagent session start is never told to load the entrypoint', () => {
  const { raw } = run([claude('SessionStart', { agent_id: 'a1' })]);
  assert.equal(raw[0], null);
});

// ------------------------------------------------------------------ turn end
const stop = (last_assistant_message, extra = {}) => claude('Stop', { last_assistant_message, ...extra });
const START = bash('llm-orchestrator run start --type FEATURE --shards 2');

test('turnEndSignal tells an announcement from a question, a wait and a finished report', () => {
  assert.equal(turnEndSignal("Fixed the parser. Next, I'll update the README."), 'continues');
  assert.equal(turnEndSignal('Now I will wire the CLI.'), 'continues');
  // Non-English closings are sample input; the orchestrator has no lexicon. Without a question mark they read null, with one they
  // read the structural `question` (the language-neutral rule; the model maps the language).
  assert.equal(turnEndSignal('Am terminat partea 1. Urmează să scriu testele.'), null);
  assert.equal(turnEndSignal('Finished part 1. Next, I will write the tests.'), 'continues', 'the English control');
  assert.equal(turnEndSignal('I will now run the suite. Should I also commit?'), 'asks');
  assert.equal(turnEndSignal('Vrei să continui cu B?'), 'question');
  assert.equal(turnEndSignal('Do you want me to continue with B?'), 'asks', 'the English control');
  assert.equal(turnEndSignal('Two agents are running in the background; I will report when they finish.'), 'waits');
  assert.equal(turnEndSignal('Aștept confirmarea reviewer-ului, apoi fac release-ul și pornesc pilotul.'), null, 'sample input, no lexicon: no question mark, no signal');
  assert.equal(turnEndSignal('Waiting for the reviewer to confirm, then I release and start the pilot.'), 'waits', 'the English control: a status that waits is not a question');
  assert.equal(turnEndSignal('Aștept confirmarea ta?'), 'question', 'sample input: a line ending in a question mark is the structural question');
  assert.equal(turnEndSignal('Done. All 300 tests pass.'), null);
  assert.equal(turnEndSignal('Next steps for you: deploy when ready.'), null, 'advice to the user is not an announcement');
  assert.equal(turnEndSignal(undefined), null);
  const early = `I'll now start. ${'x'.repeat(900)} Done, verified.`;
  assert.equal(turnEndSignal(early), null, 'only the end of the message counts');
});

test('a typed run that ends its turn on an announcement is continued, at most twice per prompt', () => {
  const announce = stop("Parser fixed. Next, I'll update the README.");
  const { outputs, session, history } = run([claude('UserPromptSubmit'), START, announce, announce, announce, claude('UserPromptSubmit'), announce, bash('llm-orchestrator run close')]);
  assert.deepEqual(outputs.slice(2, 5).map((output) => output?.kind ?? null), ['continue', 'continue', null]);
  assert.equal(MAX_STOP_CONTINUES, 2);
  assert.equal(outputs[6]?.kind, 'continue', 'a new prompt gets a new allowance');
  assert.equal(session.run, null);
  assert.equal(history.at(-1).stop_continues, 3);
});

test('no continuation without an open typed run, for a question, a wait, background work or a subagent', () => {
  const announce = "Next, I'll update the README.";
  const kinds = (events) => run(events).outputs.map((output) => output?.kind ?? null);
  assert.equal(kinds([claude('UserPromptSubmit'), stop(announce)]).at(-1), null, 'no run');
  assert.equal(kinds([claude('UserPromptSubmit'), bash('llm-orchestrator run start --trivial "typo"'), stop(announce)]).at(-1), null, 'trivial run');
  assert.equal(kinds([claude('UserPromptSubmit'), START, stop('Which option do you want?')]).at(-1), 'ask_native', 'a plain-text question is sent back to the question tool, once');
  assert.equal(kinds([claude('UserPromptSubmit'), START, tool('AskUserQuestion', { questions: [] }), stop('Which option do you want?')]).at(-1), null, 'asked through the tool already');
  assert.equal(kinds([claude('UserPromptSubmit'), START, stop('Which option do you want?'), stop('Which option do you want?')]).at(-1), null, 'once per prompt');
  assert.equal(kinds([claude('UserPromptSubmit'), START, stop('Agents are still running; I will report when they finish.')]).at(-1), null, 'waits');
  assert.equal(kinds([claude('UserPromptSubmit'), START, stop(announce, { background_tasks: [{ id: 't1' }] })]).at(-1), null, 'background work');
  assert.equal(kinds([claude('UserPromptSubmit'), START, stop(announce, { agent_id: 'a1' })]).at(-1), null, 'subagent');
  assert.equal(kinds([claude('UserPromptSubmit'), START, stop('Done. Verified with the full suite.')]).at(-1), null, 'finished');
});

test('the Stop hook answers decision:block with a reason, stores no message text, and has an off switch', async () => {
  const project = await mkdtemp(join(tmpdir(), 'flow-gate-stop-'));
  await mkdir(join(project, '.git'));
  const send = (payload, env) => handleHook({ payload: { session_id: 's-stop', cwd: project, ...payload }, project, env: env ?? {}, home: '/nonexistent-home' });
  await send({ hook_event_name: 'UserPromptSubmit' });
  await send({ hook_event_name: 'PreToolUse', tool_name: 'Skill', tool_input: { skill: 'orchestrate-core' } });
  await send({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'llm-orchestrator run start --type FEATURE --shards 2' } });
  const secret = "The value is hunter2-marker. Next, I'll update the README.";
  const forced = await send({ hook_event_name: 'Stop', last_assistant_message: secret });
  assert.deepEqual(Object.keys(forced), ['decision', 'reason']);
  assert.equal(forced.decision, 'block');
  assert.equal(forced.reason, continueNudgeFor('llm-orchestrator'));
  const silenced = await send({ hook_event_name: 'Stop', last_assistant_message: secret }, { LLM_ORCHESTRATOR_NO_CONTINUE: '1' });
  assert.equal(silenced, null);
  const { readdir } = await import('node:fs/promises');
  const sessions = join(project, '.orchestrator-run', 'sessions');
  for (const file of await readdir(sessions)) {
    assert.ok(!(await readFile(join(sessions, file), 'utf8')).includes('hunter2-marker'), 'the last message is never written to the ledger');
  }
});

// ------------------------------------------------------------------ audit regressions
test('a run command counts only where the shell would run it — never as quoted text, a comment or a heredoc body', () => {
  const start = { action: 'start', trivial: false, reason: null, type: 'FEATURE', shards: 2, inline: null };
  assert.deepEqual(parseRunCommand('llm-orchestrator run start --type FEATURE --shards 2'), start);
  assert.deepEqual(parseRunCommand('rtk node "/opt/pkg/bin/llm-orchestrator.mjs" run start --type FEATURE --shards 2'), start);
  assert.deepEqual(parseRunCommand('FOO=1 npx -y llm-orchestrator run start --type FEATURE --shards 2 && echo ok'), start);
  assert.deepEqual(parseRunCommand('cd a && llm-orchestrator run close; llm-orchestrator run start --type FEATURE --shards 2'), start);
  for (const mention of [
    'grep -rn "llm-orchestrator run close" docs/',
    'echo "then llm-orchestrator run close"',
    "git commit -m 'feat: llm-orchestrator run start --trivial x'",
    'ls # node bin/llm-orchestrator.mjs run close',
    "python3 - <<'E'\nllm-orchestrator run start --type FEATURE --shards 2\nE\necho done",
    'cat <<EOF > notes.md\nllm-orchestrator run close\nEOF',
  ]) assert.equal(parseRunCommand(mention), null, mention);
  assert.deepEqual(parseRunCommand("python3 - <<'E'\nprint(1)\nE\nllm-orchestrator run close"), { action: 'close' }, 'a command after the heredoc is real');
  assert.deepEqual(shellCommands('a "b c" | d; e'), [['a', 'b c'], ['d'], ['e']]);
});

test('a mention of a run command leaves the open run alone', () => {
  const { session } = run([claude('UserPromptSubmit'), bash('llm-orchestrator run start --type BUG_FIX --shards 1'), bash('grep -rn "llm-orchestrator run close" docs/'), bash("python3 - <<'E'\nllm-orchestrator run start --type FEATURE --shards 2\nE")]);
  assert.equal(session.run.task_type, 'BUG_FIX');
  assert.equal(session.run.planned_shards, 1);
});

test('work that waits for approval is not continued, nor is quoted text, advice to the user or a deliberate stop', () => {
  for (const [text, expected] of [
    ['Once you approve it, I will start the migration.', 'asks'],
    // Sample input; the orchestrator has no lexicon: a non-English closing without a question mark reads null.
    ['Dacă ești de acord, trec la pasul 2.', null],
    ['If you agree, I will move on to step 2.', 'asks'],
    ['The plan is ready. With your go-ahead I will proceed with step 2.', 'asks'],
    ['The next step is to deploy it from your side.', null],
    ['Next up: you may want to rotate the key.', null],
    ['The log said "I will now retry". Done.', null],
    ['Fixed.\n```js\n// I will now retry\n```', null],
    ['I am going to stop here because the cap is spent.', 'waits'],
    ['It should include the flag. Next, I will add it.', 'continues'],
    ["I'll run the tests now.", 'continues'],
    ['Voi implementa acum testele.', null],
    ['I will now implement the tests.', 'continues'],
  ]) assert.equal(turnEndSignal(text), expected, text);
});

test('two handlers answering the same Stop count once, and a tool call restores the allowance', () => {
  const announce = stop("Next, I'll update the README.");
  let session = { ...emptySession('s1'), entrypoint_seen: true };
  const step = (event, at) => { const result = decide(session, event, at); session = result.session; return result.output?.kind ?? null; };
  step(claude('UserPromptSubmit'), T0);
  step(START, T0 + 1000);
  assert.equal(step(announce, T0 + 2000), 'continue');
  assert.equal(step(announce, T0 + 2100), null, 'the parallel duplicate is ignored');
  assert.equal(session.run.stop_continues, 1);
  assert.equal(step(announce, T0 + 4000), 'continue');
  assert.equal(step(announce, T0 + 6000), null, 'a model that only talks is pushed twice');
  step(bash('npm test'), T0 + 7000);
  assert.equal(step(announce, T0 + 9000), 'continue', 'real work restores the allowance');
});

test('after a compaction or a resume an open run is restated instead of the first-prompt notice', () => {
  const start = (source) => claude('SessionStart', { source });
  const { outputs } = run([claude('UserPromptSubmit'), START, start('compact'), start('resume'), start('startup')]);
  assert.equal(outputs[2].kind, 'resume');
  assert.equal(outputs[2].planned, 2);
  assert.equal(outputs[3].kind, 'resume');
  assert.notEqual(outputs[4]?.kind, 'resume');
  assert.match(resumeNoticeFor('llm-orchestrator', { taskType: 'FEATURE', planned: 2, dispatched: 1 }), /FEATURE, 2 planned shards, 1 subagent started/);
  assert.match(resumeNoticeFor('llm-orchestrator', { taskType: 'BUG_FIX', planned: 1, dispatched: 50 }), /BUG_FIX, 1 planned shard, 50 subagents started/);
  assert.equal(run([start('compact')]).raw[0]?.kind, 'entrypoint', 'with no run open the ordinary notice applies');
});

test('a subdirectory shares the repository ledger and opt-out; home never engages, even with a stray ledger', async () => {
  const repo = await mkdtemp(join(tmpdir(), 'flow-gate-root-'));
  await mkdir(join(repo, '.git'));
  const pkg = join(repo, 'packages', 'a');
  await mkdir(pkg, { recursive: true });
  const options = { env: {}, home: '/nonexistent-home' };
  const nested = await projectEngagement(pkg, options);
  assert.equal(nested.engaged, true);
  assert.equal(nested.root, repo);
  await handleHook({ payload: { hook_event_name: 'PreToolUse', session_id: 's-sub', tool_name: 'Bash', tool_input: { command: 'llm-orchestrator run start --type FEATURE --shards 1' } }, project: pkg, ...options });
  const { existsSync } = await import('node:fs');
  assert.ok(existsSync(join(repo, '.orchestrator-run')) && !existsSync(join(pkg, '.orchestrator-run')), 'the ledger lives at the repository root');

  await writeFile(join(pkg, 'CLAUDE.md'), '# package notes\n');
  await writeFile(join(repo, '.orchestrator-off'), '');
  assert.equal((await projectEngagement(pkg, options)).state, 'opted_out', 'the root opt-out covers its packages');

  const home = await mkdtemp(join(tmpdir(), 'flow-gate-home-'));
  await mkdir(join(home, '.orchestrator-run'));
  assert.deepEqual(await engagementOf(home, { env: {}, home }), { engaged: false, state: 'not_a_project', signal: 'home' });
});

test('the opt-out line must stand alone outside code blocks; the switches accept 1, true, yes and on', async () => {
  const project = await mkdtemp(join(tmpdir(), 'flow-gate-optline-'));
  await mkdir(join(project, '.git'));
  const options = { env: {}, home: '/nonexistent-home' };
  for (const text of ['To opt out add:\n```\norchestrate-core: off\n```\n', 'orchestrate-core: off-by-default is not a directive\n']) {
    await writeFile(join(project, 'AGENTS.md'), text);
    assert.equal((await projectEngagement(project, options)).engaged, true, text);
  }
  await writeFile(join(project, 'AGENTS.md'), '# Notes\n\n- orchestrate-core: off\n');
  assert.equal((await projectEngagement(project, options)).state, 'opted_out');
  for (const value of ['1', 'true', 'YES', 'on']) assert.equal(envFlag({ X: value }, 'X'), true, value);
  for (const value of ['0', '', 'false', undefined]) assert.equal(envFlag({ X: value }, 'X'), false, String(value));
});

test('a finished session leaves no session file, and an unchanged state is not rewritten', async () => {
  const project = await mkdtemp(join(tmpdir(), 'flow-gate-clean-'));
  await mkdir(join(project, '.git'));
  const send = (payload) => handleHook({ payload: { session_id: 's-clean', ...payload }, project, env: {}, home: '/nonexistent-home' });
  await send({ hook_event_name: 'UserPromptSubmit', prompt_id: 'p1' });
  const { readdir, stat: statFile } = await import('node:fs/promises');
  const sessions = join(project, '.orchestrator-run', 'sessions');
  const [file] = (await readdir(sessions)).filter((name) => name.endsWith('.json'));
  const before = (await statFile(join(sessions, file))).mtimeMs;
  await new Promise((resolve) => setTimeout(resolve, 20));
  await send({ hook_event_name: 'UserPromptSubmit', prompt_id: 'p1' });
  assert.equal((await statFile(join(sessions, file))).mtimeMs, before, 'a duplicate event writes nothing');
  await send({ hook_event_name: 'SessionEnd' });
  assert.deepEqual((await readdir(sessions)).filter((name) => name.endsWith('.json')), []);
});

test('the invocation list matches the package commands: every commands/*.md plus orchestrate-core', async () => {
  const { readdir } = await import('node:fs/promises');
  const { PACKAGE_COMMANDS } = await import('../lib/flow-gate.mjs');
  const files = (await readdir(new URL('../commands/', import.meta.url))).filter((name) => name.endsWith('.md')).map((name) => name.slice(0, -3));
  assert.deepEqual([...PACKAGE_COMMANDS].sort(), [...files, 'orchestrate-core'].sort());
});

test('run start accepts a loosely spelled task type: bugfix, bug-fix and Bug_Fix are BUG_FIX', () => {
  for (const spelling of ['bugfix', 'bug-fix', 'Bug_Fix', 'BUG_FIX']) {
    assert.equal(parseRunCommand(`llm-orchestrator run start --type ${spelling} --shards 1`)?.type, 'BUG_FIX', spelling);
  }
  assert.equal(parseRunCommand('llm-orchestrator run start --type incident')?.type, 'INCIDENT');
  assert.equal(parseRunCommand('llm-orchestrator run start --type bugs'), null, 'an unknown type is still refused');
});

test('a typed run that did work and ends its turn sounding finished is sent back once to verify and close', async () => {
  const { closeNudgeFor } = await import('../lib/flow-gate.mjs');
  const stopAt = (text) => claude('Stop', { last_assistant_message: text });
  const open = bash('llm-orchestrator run start --type BUG_FIX --shards 1');
  const done = 'The release build no longer crashes and valgrind reports no leaks.';
  const { outputs } = run([claude('UserPromptSubmit'), open, bash('make test'), stopAt(done), stopAt(done)]);
  assert.equal(outputs[3]?.kind, 'close', 'first finished-sounding stop with the run open');
  assert.equal(outputs[4], null, 'once per run');
  assert.match(closeNudgeFor('x'), /x run close/);

  // Nothing done yet, a question, or the run already closed: no push.
  assert.equal(run([claude('UserPromptSubmit'), open, stopAt(done)]).outputs[2], null, 'no work since run start');
  assert.notEqual(run([claude('UserPromptSubmit'), open, bash('make test'), stopAt('Should I also update the docs?')]).outputs[3]?.kind, 'close');
  assert.equal(run([claude('UserPromptSubmit'), open, bash('make test'), bash('llm-orchestrator run close'), stopAt(done)]).outputs[4], null);
  // The harness cannot continue a turn (OpenCode, Kilo) or the user turned continuation off.
  assert.equal(run([claude('UserPromptSubmit'), open, bash('make test'), { ...stopAt(done), noContinue: true }]).outputs[3], null);
});

// ------------------------------------------------------------------ OpenCode / Kilo payload shapes
test('a skill load by name or id opens the entrypoint on OpenCode and Kilo', () => {
  const load = (tool_name, tool_input) => normalizePayload({ harness: 'opencode', hook_event_name: 'PreToolUse', session_id: 's', tool_name, tool_input }).loadsEntrypoint;
  assert.equal(load('skill', { name: 'orchestrate-core' }), true);
  assert.equal(load('skill', { id: 'orchestrate-core' }), true);
  assert.equal(load('skill', { skill: 'llm-orchestrator:orchestrate-core' }), true);
  assert.equal(load('bash', { name: 'orchestrate-core' }), false, 'only a skill tool names a skill');
  assert.equal(load('skill', { name: 'something-else' }), false);
});

test('an expanded command template invokes the package command; a later mention does not', async () => {
  const { nativeCommands } = await import('../adapters/commands.mjs');
  const template = nativeCommands('/x').find((entry) => entry.path.endsWith('/task.md')).content.replace(/^---\n[\s\S]*?\n---\n/, '');
  assert.ok(template.startsWith('<!-- llm-orchestrator'));
  const invoked = (prompt) => normalizePayload({ hook_event_name: 'UserPromptSubmit', session_id: 's', prompt }).invoked;
  assert.equal(invoked(template), true);
  assert.equal(invoked(`\n  ${template.replace('Arguments: $ARGUMENTS', 'Arguments: fix the bug')}`), true, 'leading whitespace');
  assert.equal(invoked('<!-- llm-orchestrator · credit -->\n\nLoad and follow the `orchestrate-core` skill (or the bridge) before handling this request.'), true, 'a command that offers no light run, and every template of an earlier version');
  const light = template.split('\n').find((line) => line.includes('--light'));
  assert.ok(light.startsWith('Exception:') && template.indexOf(light) < template.indexOf('Load and follow'), 'the light run stands between the credit and the load sentence');
  assert.equal(invoked(`<!-- llm-orchestrator · credit -->\n\n${light}\n\nfix the bug`), false, 'the light run alone');
  assert.equal(invoked(`${light}\n\nLoad and follow the \`orchestrate-core\` skill`), false, 'no credit comment');
  assert.equal(invoked(`${'x'.repeat(500)}\n${template}`), false, 'a mention later in the prompt');
  assert.equal(invoked('<!-- llm-orchestrator · credit -->\n' + 'y'.repeat(450) + '\nLoad and follow the `orchestrate-core` skill'), false, 'beyond the first 400 characters');
  assert.equal(invoked('<!-- llm-orchestrator · credit -->\nfix the bug'), false, 'a credit comment alone');
  assert.equal(invoked('please do this: Load and follow the `orchestrate-core` skill'), false);
});

test('patchText edits are counted, and subagent / general dispatches are recognised', () => {
  const tool = (tool_name, tool_input) => normalizePayload({ harness: 'opencode', hook_event_name: 'PreToolUse', session_id: 's', tool_name, tool_input });
  const patchText = '*** Begin Patch\n*** Update File: src/a.js\n@@\n-a\n+b\n*** Add File: tests/a.test.js\n+x\n*** End Patch';
  for (const name of ['patch', 'apply_patch']) {
    const event = tool(name, { patchText });
    assert.equal(event.edits.length, 2, name);
    assert.deepEqual(event.edits.map((edit) => edit.test), [false, true]);
  }
  assert.equal(tool('apply_patch', { patchText: 'not a recognisable patch' }).edits.length, 1, 'an unparsed patch still counts as an edit');
  assert.equal(tool('bash', { patchText }).edits.length, 0, 'not an edit tool');
  assert.equal(tool('subagent', { subagent_type: 'explore', prompt: 'x' }).dispatch, true);
  assert.equal(tool('task', { subagent_type: 'general', prompt: 'x' }).genericAgent, true);
  assert.equal(tool('task', { subagent_type: 'general-purpose', prompt: 'x' }).genericAgent, true);
  assert.equal(tool('subagent', { agent: 'general', prompt: 'x' }).genericAgent, true);
  assert.equal(tool('task', { subagent_type: 'llm-orchestrator:backend-fixer', prompt: 'x' }).genericAgent, false);
  assert.equal(tool('task', { subagent_type: 'explore', prompt: 'x' }).genericAgent, false);
  assert.equal(tool('agent', { prompt: 'x' }).genericAgent, true, 'the Claude case is unchanged');
});

test('a Stop from OpenCode or Kilo (no last_assistant_message) never continues, closes or asks, and does not touch state', () => {
  const open = bash('llm-orchestrator run start --type BUG_FIX --shards 1');
  for (const harness of ['opencode', 'kilo']) {
    const stop = normalizePayload({ harness, hook_event_name: 'Stop', session_id: 's1' });
    assert.equal(stop.noContinue, true, harness);
    const { outputs, session } = run([claude('UserPromptSubmit'), open, bash('make test'), stop]);
    assert.equal(outputs[3], null, `${harness}: no output`);
    assert.ok(!session.run.close_nudged, 'no state mutation');
    assert.equal(session.run.plain_questions ?? 0, 0);
    // A plain-text question can not be nudged either: there is no message to read, and ask_native is off.
    const asking = normalizePayload({ harness, hook_event_name: 'Stop', session_id: 's1', last_assistant_message: 'Should I also update the docs?' });
    const asked = run([claude('UserPromptSubmit'), open, bash('make test'), asking]);
    assert.equal(asked.outputs[3], null);
    assert.ok(!asked.session.ask_nudged);
    const continuing = normalizePayload({ harness, hook_event_name: 'Stop', session_id: 's1', last_assistant_message: 'Next I will run the tests.' });
    assert.equal(run([claude('UserPromptSubmit'), open, bash('make test'), continuing]).outputs[3], null);
  }
  // Claude and Codex Stops are unchanged.
  const claudeStop = normalizePayload({ hook_event_name: 'Stop', session_id: 's1' });
  assert.equal(claudeStop.noContinue, undefined);
  assert.equal(run([claude('UserPromptSubmit'), open, bash('make test'), claudeStop]).outputs[3]?.kind, 'close');
});

test('Codex: a $orchestrate-core mention invokes and counts as the skill loaded; AGENTS.override.md marks a project', async () => {
  const mention = normalizePayload({ hook_event_name: 'UserPromptSubmit', session_id: 'c', turn_id: 't1', prompt: '$orchestrate-core fix the login bug' });
  assert.equal(mention.invoked, true);
  assert.equal(mention.mentionsEntrypoint, true);
  assert.equal(normalizePayload({ hook_event_name: 'UserPromptSubmit', session_id: 'c', prompt: 'costs $orchestrated money' }).mentionsEntrypoint, false);
  const after = decide(emptySession('c'), mention, T0).session;
  assert.equal(after.entrypoint_seen, true);
  const project = await projectDir('flow-gate-override-', { 'AGENTS.override.md': '# local\n' });
  assert.equal((await projectEngagement(project, { env: {}, home: '/nonexistent-home' })).engaged, true);
});

// ------------------------------------------------------------------ which commands only read
const READS = [
  'grep -n "a => b" f', 'rg "foo|bar" lib', 'grep -E "x;y" a', 'cd lib && ls', 'sed -n 1,20p f', 'cd /p && grep -n x a 2>&1 | head -3',
  'jq .version package.json', "jq '.a > 1' f", 'du -sh .', 'df -h', 'date', 'date +%s', 'env', 'ps aux', 'uname -a', 'awk "{print $1}" a', "awk -F: '{print $1}' a",
  'cut -d: -f1 a', 'diff a b', 'wc -l < f', 'grep x a 2>/dev/null', 'grep x a >/dev/null 2>&1', 'grep x a &>/dev/null', 'grep x a >& /dev/null', 'grep x a >&2',
  'git config --get user.name', 'git config user.name', 'git config --list', 'git config --global --get user.email', 'git tag', 'git tag --list', "git tag -l 'v1*'",
  'git ls-tree HEAD', 'git blame a', 'git -C /p status', 'git -c color.ui=false log --oneline -3', 'git --no-pager diff --stat', 'git ls-remote --tags origin',
  'git branch', 'git branch -a -vv', 'git branch --contains HEAD', 'git remote -v', 'git remote get-url origin', 'git stash list', 'git status; git log | head',
  'docker ps', 'docker images', 'docker logs web', 'docker system df', 'podman inspect x', 'kubectl get pods', 'kubectl -n prod describe pod x', 'kubectl logs x',
  'npm outdated', 'npm view zod version', 'npm ls --depth=0', 'npm config get registry', 'gh auth status', 'gh pr list', 'gh release list', 'gh pr view 1 --json title',
  'gh pr checks 1', 'gh api repos/o/r/pulls', 'gh api -X GET repos/o/r', 'claude plugin validate --strict .', 'claude plugin list', 'claude mcp list', 'claude --version',
  'curl -sI https://example.com', 'curl -sSL -H "Accept: application/json" https://example.com', 'curl -X HEAD https://example.com',
  'rtk proxy grep x a', '/opt/homebrew/bin/rtk grep x a', '/opt/homebrew/bin/rtk proxy grep x a', 'rtk read a', '/opt/homebrew/bin/rtk read a --max-lines 20',
  'rtk git status', 'rtk --version', 'command -v rtk && rtk --version', 'command -v node', '/usr/bin/grep x a', 'LC_ALL=C grep x a', 'timeout 5 grep x a',
  'timeout -k 1 5s grep x a', 'nice -n 5 grep x a', 'env LC_ALL=C grep x a', 'for f in a b; do cat $f; done', 'if true; then cat a; fi', 'while read f; do cat "$f"; done < list',
  'test -f a && cat a', '[ -d lib ] && ls lib', 'true || false', 'sed -n -E "/^a;b/,/c/p" f', "sed -n '/two words/p' f", "sed -n 's/a/b/p' f",
  'find . -name "*.log" -print', 'find .agents -maxdepth 4 -type f | sort && echo --- && cat AGENTS.md', 'sort -u -k1 a | uniq -c', 'tree -L 2', 'node --version', 'npm --help',
  'echo $(grep -c x a)', 'echo "found $(ls lib | wc -l)"', 'echo `git rev-parse HEAD`', "grep '$(rm x)' a", "echo 'a `b` c'", 'echo "\\$(rm x)"', 'cat <(ls) a',
  "grep -f - a <<'EOF'\n$(rm x) > y\nEOF", '# look\nls', 'X=$(git rev-parse HEAD) && git show "$X"',
  // Braces inside a word are part of it.
  'git show stash@{0}', 'git log @{u}..HEAD', 'git rev-parse --abbrev-ref @{u}', 'git log HEAD@{1}..', 'ls *.{js,mjs}', 'grep -r foo src/{a,b}', 'ls $DIR/{a,b}', '{ ls; }',
  // `find -exec` of a command that reads.
  'find . -name "*.js" -exec grep -l foo {} +', 'find . -name "*.js" -exec cat {} \\;', "find . -execdir head -3 {} ';'", 'find . -exec cat {} \\; -exec wc -l {} +', 'find . -exec rtk grep x {} +',
];

const NOT_READS = [
  'echo $(rm -rf lib)', 'echo `touch x`', 'echo "$(rm -rf lib)"', 'echo "`touch x`"', 'echo $(echo $(rm x))', 'echo ${A:-$(rm x)}', "echo $'a\\'' ; rm x ; echo '",
  'cat <<EOF\n$(rm x)\nEOF', 'cat <<EOF-1\na\nEOF-1\nrm x', 'cat <(rm x)', 'ls >(cat)', '$(which rm) x', '$CMD x',
  'find . -name "*.log" -delete', 'find . -exec rm {} \;', 'find . -execdir touch x +', 'find . -ok rm {} \;', 'find . -fprint out',
  'git branch -D main', 'git branch topic', 'git branch -m a b', 'git remote add x y', 'git remote remove x', 'git config user.name bob', 'git config --unset user.name',
  'git config --global --add a.b c', 'git tag v1', 'git tag -d v1', 'git tag -a v1 -m x', 'git stash', 'git stash pop', 'git diff --output=patch.txt', 'git log --output patch.txt',
  'git commit -m x', 'git -C /p push', 'git checkout .', 'git ls-remote --upload-pack=touch origin', 'git grep -Otouch x', 'git',
  'sort -o out.txt a', 'sort -uo out.txt a', 'sort --output=out a', 'uniq a out', 'tree -o out', 'rm -rf x --version', 'mv a b --help', 'touch x --version',
  'npm install x --help', 'node build.js --version', 'shred --version', 'sed -i s/a/b/ f', 'sed -ni p f', 'sed s/a/b/ f', "sed -n 'w out' f", "sed -n 's/a/b/w out' f",
  "sed -n '1e touch x' f", 'sed -n -f s.sed f', 'sed -n p f > g', "awk 'BEGIN{system(\"rm x\")}'", "awk '{print > \"out\"}' a", "awk '{print | \"sh\"}' a",
  "awk -f p.awk a", "awk -i inplace '{print}' a", 'echo x > f', 'echo x >> f', 'echo x >f 2>&1', 'echo x >& f', 'echo x >&f', 'echo x &> f', 'echo x >| f', 'cat a > /dev/nullx',
  'ls > $(echo /dev/null)', 'cat <> f', 'for f in a b; do rm $f; done', 'if true; then touch x; fi', 'ls && rm x', 'ls; touch x', 'ls\nrm x', 'ls | tee f',
  'ls | xargs rm', 'env rm x', 'timeout 5 rm x', 'nice rm x', 'command rm x', 'rtk proxy rm x', '/opt/homebrew/bin/rtk proxy rm x', 'rtk test npm test', 'rtk err rm x',
  'LC_ALL=C rm x', '/bin/rm x', './grep x', 'bin/test', 'sudo ls', 'date -s 2020-01-01', 'date 010100002030', 'hostname box', 'rg --pre ./x foo',
  'docker rm x', 'docker run x', 'docker system prune', 'kubectl delete pod x', 'kubectl apply -f x', 'npm install left-pad', 'npm config set a b', 'npm run build',
  'gh pr merge 1', 'gh release create v1', 'gh api -X DELETE repos/o/r', 'gh api -XPOST repos/o/r', 'gh api repos/o/r -f a=b', 'gh api --method=PATCH repos/o/r', 'gh api graphql',
  'claude plugin install x', 'claude mcp add x', 'claude -p hi', 'curl -d a=b https://example.com', 'curl --data-raw=x u', 'curl -X POST u', 'curl -sXDELETE u', 'curl -o f u',
  'curl -sSLo f u', 'curl -O u', 'curl -T f u', 'curl --upload-file f u', 'curl -F a=@f u', 'curl --output f u', 'curl -D headers.txt u', 'curl -c jar u', "curl -w '%output{f}x' u", 'curl -w @format.txt u',
  'npm test', 'node -e 1', 'make', 'unknown-tool', '', '   ',
  'find . {-delete,}', 'find . -{delete,print}', "find . ''{-delete,}", 'find . $x{-delete,}', 'find . x{$(rm y),}', 'echo a{;rm x;}', '{ rm x; }', 'uniq a{1,2}',
  'find . -exec rm {} \\;', 'find . -exec rm {} +', 'find . -exec cat {} \\; -exec rm {} \\;', 'find . -exec cat {} \\; -delete', 'find . -exec sh -c "rm x" \\;',
  'find . -exec {} \\;', 'find . -exec \\;', 'find . -exec cat {}', 'find . -exec sort -o out {} \\;', 'find . -exec uniq {} +', 'find . -exec sort + -o x {} \\;',
  'find . -exec env rm {} +', 'find . -exec sed -i s/a/b/ {} +', 'find . -exec cat {} \\; > out',
];

test('a command that only reads is recognised, however it is quoted or wrapped', () => {
  assert.deepEqual(READS.filter((command) => !bash(command).readOnly), []);
});

test('a command that writes, or is unknown, is never taken for a read', () => {
  assert.deepEqual(NOT_READS.filter((command) => bash(command).readOnly), []);
});

test('with no run open, after the reminder a read goes through and a write is refused', () => {
  const after = (command) => run([claude('UserPromptSubmit'), bash('grep x a'), bash(command)]).outputs[2]?.why ?? null;
  for (const command of ['grep -n "a => b" f', 'rtk git log -1', 'sed -n 1,20p f']) assert.equal(after(command), null, command);
  for (const command of ['echo $(rm -rf lib)', 'find . -name "*.log" -delete', 'git branch -D main']) assert.match(after(command) ?? '', /^no_run_(work|change)$/, command);
});

test('an absolute-path rtk is recognised like a bare one: run commands, instruction reads and the wrapped word', () => {
  const kind = (command) => normalizePayload({ hook_event_name: 'PreToolUse', session_id: 's1', cwd: '/p', tool_name: 'Bash', tool_input: { command } });
  assert.equal(kind('/opt/homebrew/bin/rtk read /nonexistent-home/.agents/skills/orchestrate-core/SKILL.md').instruction, true);
  assert.equal(kind('/opt/homebrew/bin/rtk read /p/AGENTS.md /p/workflows/bug-fix.md').instruction, true);
  assert.equal(kind('/opt/homebrew/bin/rtk read /p/src/a.mjs').instruction, false);
  assert.deepEqual(parseRunCommand('/opt/homebrew/bin/rtk llm-orchestrator run close'), { action: 'close' });
  assert.deepEqual(parseRunCommand('/opt/homebrew/bin/rtk proxy llm-orchestrator run close'), parseRunCommand('llm-orchestrator run close'));
  assert.deepEqual(parseRunCommand('/opt/homebrew/bin/rtk node "/opt/pkg/bin/llm-orchestrator.mjs" run start --type FEATURE --shards 2').type, 'FEATURE');
});

test('a huge command is not judged by its start, and never throws', () => {
  for (const command of [`cat ${'a '.repeat(200000)}; rm -rf lib`, `echo ${'$('.repeat(50000)}`, `sed -n '${' '.repeat(19000)}w' f`, `echo ${'$(echo '.repeat(2000)}${')'.repeat(2000)}`]) {
    let event;
    assert.doesNotThrow(() => { event = bash(command); });
    assert.equal(event.readOnly, false, command.slice(0, 40));
  }
});

// ------------------------------------------------------------------ a CLI path held in a variable
test('a variable set earlier in the same command is read where the CLI is called', () => {
  const O = 'O=/x/bin/llm-orchestrator.mjs';
  const typed = (type, shards = '') => parseRunCommand(`llm-orchestrator run start --type ${type}${shards}`);
  const research = typed('RESEARCH', ' --shards 3');
  const bugFix = typed('BUG_FIX');
  for (const [command, expected] of [
    [`${O}; node $O run start --type RESEARCH --shards 3`, research],
    [`${O}; node "$O" run start --type RESEARCH --shards 3`, research],
    [`export ${O} && node \${O} run start --type RESEARCH --shards 3`, research],
    ['C="node /x/bin/llm-orchestrator.mjs"; $C run start --type BUG_FIX', bugFix],
    ['R=/x/llm-orchestrator\nO="$R/bin/llm-orchestrator.mjs"\nnode "$O" run start --type BUG_FIX', bugFix],
    ['O="/Users/a b/bin/llm-orchestrator.mjs"; node "$O" run start --type BUG_FIX', bugFix],
    [`${O}; T=BUG_FIX; node $O run start --type $T`, bugFix],
    [`${O}; node $O run close`, parseRunCommand('llm-orchestrator run close')],
  ]) {
    assert.ok(expected, command);
    assert.deepEqual(parseRunCommand(command), expected, command);
    assert.equal(bash(command).orchestratorCall, true, command);
  }
  for (const command of [
    `${O} node $O run start --type BUG_FIX`,                       // the shell expands before this assignment applies
    'node $O run start --type BUG_FIX; O=/x/bin/llm-orchestrator.mjs',
    'M="llm-orchestrator run close"; echo "$M"',
    `${O}; echo "node $O run close"`,
  ]) assert.equal(parseRunCommand(command), null, command);
  assert.doesNotThrow(() => parseRunCommand(`A=llm-orchestrator; ${'A=$A$A$A$A$A$A$A$A; '.repeat(40)}$A run close`));
});

test('routing steps run through a variable are counted, and the run it starts is registered', () => {
  const O = 'O=/x/bin/llm-orchestrator.mjs';
  assert.deepEqual(parseRoutingCalls(`${O}; node "$O" dispatch --area none --task-type RESEARCH --phase synthesis --role orchestrator`), { route: 1, decide: 1, spend: 1, advisor: 0, capture: 0 });
  assert.equal(parseRoutingCalls(`${O}; node $O strategy add --title t`).capture, 1);
  assert.equal(parseRoutingCalls(`${O}; node $O budget spend --task t`).spend, 1);
  // With no run open the hold refuses a line that names its program through a variable, so the run is not opened.
  const { session, outputs } = run([claude('UserPromptSubmit'), tool('Skill', { skill: 'orchestrate-core' }), bash(`${O}; node $O run start --type RESEARCH --shards 3`)]);
  assert.equal(outputs[2]?.why, 'no_run_work');
  assert.equal(session.run ?? null, null);
});

// ------------------------------------------------------------------ a session standing outside any project
const GATE_CLI = 'node "/x/bin/llm-orchestrator.mjs"';

/** A bare directory to stand in, two repositories beside it, a home and a state directory of its own. */
async function outsideWorld() {
  const base = await mkdtemp(join(tmpdir(), 'flow-gate-outside-'));
  const [cwd, repo, other, home, state] = ['cwd', 'repo', 'other', 'home', 'state'].map((name) => join(base, name));
  for (const directory of [cwd, join(repo, '.git'), join(repo, 'src'), join(other, '.git'), home]) await mkdir(directory, { recursive: true });
  await writeFile(join(repo, 'src', 'a.js'), 'a\n');
  const env = { LLM_ORCHESTRATOR_STATE: state };
  let at = T0;
  const send = (hook_event_name, extra = {}, { session = 's1', from = cwd } = {}) => handleHook({
    payload: { session_id: session, cwd: from, hook_event_name, ...extra }, project: from, env, home, cli: GATE_CLI, now: (at += 1000),
  });
  const use = (tool_name, tool_input, options) => send('PreToolUse', { tool_name, tool_input }, options);
  const shell = (command, options) => use('Bash', { command }, options);
  const remembered = () => readdir(join(state, 'gate-sessions')).catch(() => []);
  return { base, cwd, repo, other, home, state, env, send, use, shell, remembered };
}

const said = (output) => output?.hookSpecificOutput?.additionalContext ?? '';
const noticed = (output) => said(output).includes(entrypointNoticeFor(GATE_CLI));
const ledgerOf = (directory) => readdir(join(directory, '.orchestrator-run')).then(() => true, () => false);
const runOf = async (directory, session = 's1') => JSON.parse(await readFile(join(directory, '.orchestrator-run', 'sessions', `${session}.json`), 'utf8')).run;

test('outside a project, the first path into a repository steers the whole session there', async () => {
  const { cwd, repo, send, use, shell } = await outsideWorld();
  assert.equal(await send('SessionStart', { source: 'startup' }), null);
  assert.equal(await send('UserPromptSubmit', { prompt: 'fix the bug' }), null);
  const first = await use('Read', { file_path: join(repo, 'src', 'a.js') });
  assert.ok(noticed(first), said(first));
  assert.ok(!noticed(await use('Read', { file_path: join(repo, 'src', 'a.js') })), 'once');
  assert.ok(!noticed(await send('UserPromptSubmit', { prompt: 'go on' })), 'not again on the next prompt');
  await use('Skill', { skill: 'orchestrate-core' });
  assert.equal(await shell('llm-orchestrator run start --type BUG_FIX'), null);
  assert.equal((await runOf(repo)).task_type, 'BUG_FIX');
  const stopped = await send('Stop', { last_assistant_message: 'Next I will run the tests.' });
  assert.equal(stopped?.decision, 'block', 'a prompt-less, path-less event finds the same run');
  await shell('llm-orchestrator run close');
  assert.match(await readFile(join(repo, '.orchestrator-run', 'history.jsonl'), 'utf8'), /"task_type":"BUG_FIX"/);
  assert.deepEqual(await readdir(cwd), [], 'nothing is written into the directory the session stands in');
});

test('shell commands and patches point into a project too', async () => {
  const { cwd, repo, state, use, shell } = await outsideWorld();
  const calls = [
    () => shell(`cd ${repo} && ls`, { session: 'cd' }),
    () => shell(`cat "${join(repo, 'src', 'a.js')}"`, { session: 'git' }),
    () => shell(`grep -rn foo ${join(repo, 'src')}`, { session: 'rtk' }),
    () => shell('cd ../repo && ls', { session: 'relative-cd' }),
    () => use('Grep', { pattern: 'a', path: repo }, { session: 'grep' }),
    () => use('apply_patch', { command: `*** Begin Patch\n*** Add File: ${join(repo, 'src', 'new.js')}\n+x\n*** End Patch` }, { session: 'patch' }),
  ];
  for (const [index, call] of calls.entries()) {
    const output = await call();
    // The patch changes the repository with no run open: it is refused, with the reminder.
    // A `..` after a `cd` is outside the no-run hold (the shell's `cd` is logical): refused, and still steered.
    if (index === 3) assert.match(output?.hookSpecificOutput?.permissionDecisionReason ?? '', /no orchestrate-core run is open, and this shell line/);
    else if (index === 5) assert.match(output?.hookSpecificOutput?.permissionDecisionReason ?? '', /No orchestrate-core run is open/);
    else assert.ok(noticed(output), `call ${index}`);
  }
  const chosen = await Promise.all((await readdir(join(state, 'gate-sessions'))).map((name) => readFile(join(state, 'gate-sessions', name), 'utf8')));
  assert.deepEqual(chosen.map((entry) => JSON.parse(entry).project), calls.map(() => repo));
  assert.deepEqual(await readdir(cwd), []);
});

test('a run start as the first steered command is recorded in the repository, with the notice', async () => {
  const { cwd, repo, use, shell } = await outsideWorld();
  await use('Skill', { skill: 'orchestrate-core' });
  const output = await shell(`cd ${repo} && llm-orchestrator run start --type FEATURE`);
  assert.ok(noticed(output), said(output));
  assert.equal(output.hookSpecificOutput.permissionDecision, undefined, 'the skill loaded before any path still counts');
  assert.equal((await runOf(repo)).task_type, 'FEATURE');
  assert.deepEqual(await readdir(cwd), []);
});

test('the notice does not swallow a refusal carried by the same call', async () => {
  const { repo, shell } = await outsideWorld();
  const output = await shell(`cd ${repo} && llm-orchestrator run start --type FEATURE`);
  assert.equal(output.hookSpecificOutput.permissionDecision, 'deny');
  // OpenCode and Kilo throw the reason and drop everything else, so the notice travels in it.
  assert.ok(output.hookSpecificOutput.permissionDecisionReason.includes(entrypointNoticeFor(GATE_CLI)));
  assert.match(output.hookSpecificOutput.permissionDecisionReason, /Run not opened/);
});

test('outside a project, opted-out repositories, plain directories, home and tool folders stay silent', async () => {
  const { base, repo, home, use, shell, remembered } = await outsideWorld();
  await writeFile(join(repo, '.orchestrator-off'), '');
  for (const directory of [join(home, 'notes'), join(home, '.git'), join(home, '.claude', 'plugins', 'p', '.git'), join(base, 'plain')]) await mkdir(directory, { recursive: true });
  assert.equal(await use('Read', { file_path: join(repo, 'src', 'a.js') }), null, 'opted out');
  assert.equal(await shell(`cd ${repo} && ls`), null, 'opted out');
  assert.equal(await use('Read', { file_path: join(home, 'notes', 'x.md') }), null, 'under home, not a repository');
  assert.equal(await use('Read', { file_path: join(home, 'x.md') }), null, 'home itself, even as a repository');
  assert.equal(await use('Read', { file_path: join(home, '.claude', 'plugins', 'p', 'x.js') }), null, 'a tool folder under home');
  assert.equal(await use('Read', { file_path: join(root, 'lib', 'flow-gate.mjs') }), null, 'this package');
  assert.equal(await use('Read', { file_path: join(base, 'plain', 'x') }), null, 'not a project');
  assert.equal(await use('Read', { file_path: 'src/a.js' }), null, 'relative');
  assert.deepEqual(await remembered(), []);
  assert.equal(await ledgerOf(repo), false);
  assert.equal(await ledgerOf(join(base, 'plain')), false);
});

test('a session started in the home directory, or opted out by the environment, is never steered', async () => {
  const { repo, home, env, use, remembered } = await outsideWorld();
  const read = { file_path: join(repo, 'src', 'a.js') };
  assert.equal(await use('Read', read, { from: home }), null);
  env.LLM_ORCHESTRATOR_OFF = '1';
  // The session's first event under the environment opt-out says once that the gate is off; it steers nowhere.
  assert.match((await use('Read', read)).hookSpecificOutput.additionalContext, /^The orchestrate-core flow gate is off in this project: `LLM_ORCHESTRATOR_OFF`/);
  assert.equal(await use('Read', read), null);
  assert.deepEqual(await remembered(), []);
  assert.equal(await ledgerOf(repo), false);
});

test('reading the orchestration instructions does not pick the project', async () => {
  const { repo, other, use } = await outsideWorld();
  assert.equal(await use('Read', { file_path: join(other, 'skills', 'orchestrate-core', 'SKILL.md') }), null);
  assert.ok(noticed(await use('Read', { file_path: join(repo, 'src', 'a.js') })));
  assert.equal(await ledgerOf(other), false);
});

test('the first project wins for the session, also over a ledger left where the session stands', async () => {
  const { cwd, repo, other, use, shell } = await outsideWorld();
  await use('Skill', { skill: 'orchestrate-core' });
  await use('Read', { file_path: join(repo, 'src', 'a.js') });
  await use('Read', { file_path: join(other, 'x.js') });
  // `dispatch` and `budget` run from the bare directory can leave a ledger there.
  await mkdir(join(cwd, '.orchestrator-run'));
  await shell(`cd ${other} && llm-orchestrator run start --type FEATURE`);
  assert.equal((await runOf(repo)).task_type, 'FEATURE');
  assert.equal(await ledgerOf(other), false);
  assert.deepEqual(await readdir(join(cwd, '.orchestrator-run')), []);
});

test('SessionEnd closes the run in the repository and forgets the choice', async () => {
  const { repo, other, send, use, shell, remembered } = await outsideWorld();
  await use('Skill', { skill: 'orchestrate-core' });
  await use('Read', { file_path: join(repo, 'src', 'a.js') });
  await shell('llm-orchestrator run start --type FEATURE');
  assert.equal((await remembered()).length > 0, true);
  await send('SessionEnd');
  assert.deepEqual(await remembered(), []);
  assert.match(await readFile(join(repo, '.orchestrator-run', 'history.jsonl'), 'utf8'), /"closed_by":"session_end"/);
  assert.ok(noticed(await use('Read', { file_path: join(other, 'x.js') })), 'a new choice');
});

test('a repository that opts out mid-turn after it was chosen stays engaged (a tool call wrote it), and SessionEnd still forgets it', async () => {
  const { cwd, repo, send, use, shell, remembered } = await outsideWorld();
  await use('Read', { file_path: join(repo, 'src', 'a.js') });
  await writeFile(join(repo, '.orchestrator-off'), '');
  // No stop and no user prompt stand between the choice and the opt-out: it is a call's, said once, and the gate stays on.
  assert.match((await shell('llm-orchestrator run start --trivial "x"')).hookSpecificOutput.additionalContext, /The flow gate stays on in this project: .* so `\.orchestrator-off` .* does not count here/);
  assert.equal(await ledgerOf(repo), true);
  await send('SessionEnd');
  assert.deepEqual(await remembered(), []);
  assert.deepEqual(await readdir(cwd), []);
});

test('a session already in a project is not steered to another one', async () => {
  const { repo, other, use, remembered } = await outsideWorld();
  await use('Read', { file_path: join(other, 'x.js') }, { from: repo });
  assert.deepEqual(await remembered(), []);
  assert.equal(await ledgerOf(other), false);
  assert.equal(await ledgerOf(repo), true);
});

test('a state directory that cannot be written leaves the gate silent', async () => {
  const { base, repo, env, use } = await outsideWorld();
  await writeFile(join(base, 'file'), '');
  env.LLM_ORCHESTRATOR_STATE = join(base, 'file', 'state');
  assert.equal(await use('Read', { file_path: join(repo, 'src', 'a.js') }), null);
  assert.equal(await ledgerOf(repo), false);
});

test('a directory holding only CLAUDE.md is a project to be steered to', async () => {
  const { base, use } = await outsideWorld();
  const project = join(base, 'notes');
  await mkdir(project);
  await writeFile(join(project, 'CLAUDE.md'), '# notes\n');
  assert.ok(noticed(await use('Read', { file_path: join(project, 'a.txt') })));
  assert.equal(await ledgerOf(project), true);
});

test('two hooks on the first steered call give one notice and one run, in the repository', async () => {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const { cwd, repo, send } = await outsideWorld();
    const call = { tool_name: 'Bash', tool_use_id: 't1', tool_input: { command: `cd ${repo} && llm-orchestrator run start --trivial typo` } };
    const outputs = await Promise.all([0, 1].map(() => send('PreToolUse', call)));
    assert.equal(outputs.filter(noticed).length, 1);
    assert.equal((await runOf(repo)).trivial, true);
    assert.deepEqual(await readdir(cwd), []);
  }
});

test('a system or dependency checkout is never chosen', async () => {
  const { base, repo, home, use, remembered } = await outsideWorld();
  const checkouts = ['app/node_modules/dep', 'app/vendor/dep', 'App/SourcePackages/checkouts/dep', '.cargo/registry/src/dep', 'go/pkg/mod/dep', 'venv/lib/site-packages/dep']
    .map((path) => join(base, path)).concat(join(home, 'Library', 'Caches', 'dep'));
  for (const checkout of checkouts) {
    await mkdir(join(checkout, '.git'), { recursive: true });
    assert.equal(await use('Read', { file_path: join(checkout, 'a.js') }), null, checkout);
  }
  assert.deepEqual(await remembered(), []);
  assert.ok(noticed(await use('Read', { file_path: join(repo, 'src', 'a.js') })), 'a temp directory stays eligible');

  // The system prefixes are judged by path alone: a test must not write under them.
  for (const path of ['/opt/homebrew', '/opt/homebrew/etc', '/usr/local/Homebrew', '/Library/Developer/x', '/System/x', '/private/var/lib/x', '/var/lib/x']) {
    assert.equal(gate.dependencyCheckout(path, '/Users/u'), true, path);
  }
  for (const path of ['/testbed', '/tmp/x', '/private/tmp/x', '/var/folders/a/b', '/private/var/folders/a/b', '/Users/u/code/vendors', '/usrdata/x', '/opt/app']) {
    assert.equal(gate.dependencyCheckout(path, '/Users/u'), false, path);
  }
});

test('with no run open a project change is refused at once on Claude Code and Codex', () => {
  const first = (event) => run([claude('UserPromptSubmit'), event]).raw.at(-1);
  const heredoc = "cd /p && python - <<'EOF'\np = 'a.js'\ns = open(p).read()\nopen(p, 'w').write(s)\nEOF";
  const writes = [
    bash(heredoc),
    tool('Edit', { file_path: '/p/a.js' }),
    tool('Write', { file_path: 'a.js' }),
    bash('echo x > a.js'),
    bash('sed -i s/a/b/ a.js'),
    bash('echo x > a.js; llm-orchestrator run close'),
    tool('apply_patch', { command: '*** Begin Patch\n*** Update File: a.js\n*** End Patch' }, { harness: 'codex' }),
  ];
  for (const event of writes) {
    const output = first(event);
    assert.equal(output?.why, 'no_run_change', event.command ?? event.tool);
    const reason = gate.denialFor('cli', output.why, output);
    for (const needle of ['No orchestrate-core run is open', 'cli run start --type', 'orchestrate-core']) assert.ok(reason.includes(needle), `${needle}: ${reason}`);
  }
  const allowed = [
    tool('Write', { file_path: '/elsewhere/a.js' }),
    bash('ls'),
    tool('Edit', { file_path: '/p/a.js' }, { harness: 'opencode' }),
    tool('Edit', { file_path: '/p/a.js' }, { harness: 'kilo' }),
    { ...tool('Edit', { file_path: '/p/a.js' }), noEnforce: true },
  ];
  for (const event of allowed) assert.notEqual(first(event)?.kind, 'deny', event.command ?? event.tool);
  // Outside the project but not a temp or memory folder, or not a grammar line: the hold refuses it.
  // A run start joined to a change in one line: the hold does not wait for the start; open the run first.
  for (const command of ['llm-orchestrator run start --trivial "typo" && echo x > a.js', 'echo x > /elsewhere/a.js', `python3 -c "open('/elsewhere/a.js','w').write('x')"`, 'npm install']) assert.equal(first(bash(command))?.why, 'no_run_work', command);
});

test('a for loop with literal items pays for each dispatch; an open list counts once', () => {
  const call = 'llm-orchestrator dispatch --task-type FEATURE --phase implementation --role backend-fixer --area none';
  assert.equal(parseRoutingCalls(`for i in 1 2; do ${call}; done`).spend, 2);
  assert.equal(parseRoutingCalls(`for i in a b c\ndo\n  ${call}\ndone`).spend, 3);
  assert.equal(parseRoutingCalls(`for i in 1 2; do for j in x y; do ${call}; done; done`).spend, 4);
  // The count of a list that is only known when it runs cannot be read: it counts once.
  assert.equal(parseRoutingCalls(`for i in $(seq 1 3); do ${call}; done`).spend, 1);
  assert.equal(parseRoutingCalls(`for i in {1..3}; do ${call}; done`).spend, 1);
  assert.equal(parseRoutingCalls(`while read x; do ${call}; done`).spend, 1);
  assert.equal(parseRoutingCalls(`for i in 1 2; do ${call}; done; ${call}`).spend, 3);
  assert.equal(parseRoutingCalls(`for i in 1 2; do ${call} --dry-run; done`).spend, 0);
});

test('a loop body that can stop early, or run only in part, counts the call once: no credit for a literal list', () => {
  const call = 'llm-orchestrator dispatch --task-type FEATURE --phase implementation --role backend-fixer --area none';
  const spend = (command) => parseRoutingCalls(command).spend;
  for (const body of [
    `${call}; break`, `${call}; exit 0`, `${call}; return 1`, `${call}; continue`,
    `${call} && exit 0`, `[ -f x ] || true; ${call}`, `[ -f x ] && ${call}`, `[ -f x ] || ${call}`,
    `if test -f x; then ${call}; fi`, `case $i in 1) ${call};; esac`,
  ]) {
    assert.equal(spend(`for i in a b c; do ${body}; done`), 1, `one-line body: ${body}`);
    assert.equal(spend(`for i in a b c\ndo\n  ${body}\ndone`), 1, `multi-line body: ${body}`);
  }
  // An inner loop that can stop early makes the outer product unreadable too; a plain outer loop still counts.
  assert.equal(spend(`for i in a b; do for j in x y; do ${call}; break; done; done`), 1);
  assert.equal(spend(`for i in a b; do ${call}; for j in x y; do echo $j; done; done`), 2);
  // A chain outside the loop does not matter; a plain sequence still multiplies.
  assert.equal(spend(`cd /p && for i in a b c; do ${call}; done`), 3);
  assert.equal(spend(`for i in a b c; do ${call}; done && echo ok`), 3);
  assert.equal(spend(`for i in a b c; do echo $i; ${call}; echo done $i; done`), 3);
  // A quoted `&&` or `break` is data.
  assert.equal(spend(`for i in a b c; do echo "a && b; break"; ${call}; done`), 3);
});

test('the multiplier of a literal for list is capped at 10', () => {
  const call = 'llm-orchestrator dispatch --task-type FEATURE --phase implementation --role backend-fixer --area none';
  const items = (n) => Array.from({ length: n }, (_, i) => `i${i}`).join(' ');
  assert.equal(parseRoutingCalls(`for i in ${items(10)}; do ${call}; done`).spend, 10);
  assert.equal(parseRoutingCalls(`for i in ${items(40)}; do ${call}; done`).spend, 10);
  assert.equal(parseRoutingCalls(`for i in ${items(5)}; do for j in ${items(5)}; do ${call}; done; done`).spend, 10);
});

test('route rejects fix for FEATURE with a hint', () => {
  const route = fileURLToPath(new URL('../bin/route.mjs', import.meta.url));
  const bad = spawnSync(process.execPath, [route, '--task', 'FEATURE', '--phase', 'fix'], { encoding: 'utf8' });
  assert.notEqual(bad.status, 0);
  assert.match(bad.stderr, /Unknown phase fix for task type FEATURE/);
  assert.match(bad.stderr, /use --phase implementation \(or open a BUG_FIX run\)/);
  // A phase that exists in no flow gets no such hint.
  const other = spawnSync(process.execPath, [route, '--task', 'FEATURE', '--phase', 'nonsense'], { encoding: 'utf8' });
  assert.notEqual(other.status, 0);
  assert.doesNotMatch(other.stderr, /or open a BUG_FIX run/);
});

test('a C-style or positional for loop inside a literal loop keeps its own frame', () => {
  const call = 'llm-orchestrator dispatch --task-type FEATURE --phase implementation --role backend-fixer --area none';
  assert.equal(parseRoutingCalls(`for i in 1 2; do for ((j=0; j<3; j++)); do ${call}; done; ${call}; done`).spend, 2 + 2);
  assert.equal(parseRoutingCalls(`for i in 1 2; do for j; do :; done; ${call}; done`).spend, 2);
});
