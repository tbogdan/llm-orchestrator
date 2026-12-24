// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  adherenceSummary, decide, emptySession, handleHook, normalizePayload, parseRunCommand,
  entrypointNoticeFor, ENTRYPOINT_NOTICE, NUDGE, LOAD_NUDGE, nudgeFor, denialFor,
} from '../lib/flow-gate.mjs';
import { nativeCommands } from '../adapters/commands.mjs';
import { AGENTS_SENTENCE, bridgeContent, globalSentence } from '../lib/adapter-renderer.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const read = (path) => readFileSync(join(root, path), 'utf8');
const T0 = Date.parse('2026-12-02T10:00:00Z');

const claude = (event, extra = {}) => normalizePayload({ hook_event_name: event, session_id: 's1', cwd: '/p', ...extra });
const tool = (tool_name, tool_input, extra = {}) => claude('PreToolUse', { tool_name, tool_input, ...extra });
const bash = (command, extra) => tool('Bash', { command }, extra);
const edit = (file_path) => tool('Edit', { file_path, old_string: 'a', new_string: 'b' });
const look = (n) => Array.from({ length: n }, (_, index) => bash(`grep -rn word${index} src`));
const agent = (type = 'llm-orchestrator:explore') => tool('Agent', { subagent_type: type, prompt: 'x' });
const stop = (last_assistant_message, extra = {}) => claude('Stop', { last_assistant_message, ...extra });

const PROMPT = claude('UserPromptSubmit');
const SKILL = tool('Skill', { skill: 'orchestrate-core' });
const LIGHT = bash('llm-orchestrator run start --light --type BUG_FIX');
const TYPED = bash('llm-orchestrator run start --type BUG_FIX --shards 1');
// A typed run whose main thread may edit: in a code run it delegates (tests/enforced-flow.test.mjs).
const TYPED_CONFIG = bash('llm-orchestrator run start --type CONFIG --shards 1');
const CLOSE = bash('llm-orchestrator run close');
const CHECK = bash('npm test');

// A cold session (the skill was never loaded) and the real tool rules (nothing skipped):
// whatever a light run is excused from has to be excused by the gate, not by the fixture.
function play(events, { session = emptySession('s1'), ...flags } = {}) {
  const outputs = [];
  const history = [];
  let now = T0;
  for (const event of events) {
    const result = decide(session, { ...event, ...flags }, (now += 1000));
    session = result.session;
    outputs.push(result.output?.kind === 'entrypoint' ? null : result.output);
    history.push(...result.history);
  }
  return { session, outputs, history };
}
const label = (output) => (output ? (output.kind === 'deny' ? `deny:${output.why}` : output.kind) : null);

// ------------------------------------------------------------------ parse + CLI
test('run start --light needs a valid type, takes the loose spelling and no shard count', () => {
  assert.deepEqual(parseRunCommand('llm-orchestrator run start --light --type bug-fix'), { action: 'start', trivial: false, reason: null, type: 'BUG_FIX', shards: null, inline: null, light: true });
  assert.equal(parseRunCommand('node "/rt/bin/llm-orchestrator.mjs" run start --type Refactor --light').type, 'REFACTOR');
  assert.equal(parseRunCommand('llm-orchestrator run start --light --type CONFIG --shards 4').shards, null, 'a light run is one part');
  for (const bad of ['--light', '--light --type', '--light --type NOPE', '--light --trivial "typo" --type BUG_FIX', '--trivial --light --type BUG_FIX', '--type BUG_FIX --light --trivial typo']) {
    assert.equal(parseRunCommand(`llm-orchestrator run start ${bad}`), null, bad);
  }
  assert.equal('light' in parseRunCommand('llm-orchestrator run start --type FEATURE'), false);
});

test('the run command acknowledges a light start, refuses a bad one and documents it', async () => {
  // A start writes the run's task id into the project: a throwaway one, never this checkout.
  const env = { ...process.env, CLAUDE_PROJECT_DIR: await mkdtemp(join(tmpdir(), 'light-cli-')) };
  const cli = (...args) => spawnSync(process.execPath, [join(root, 'bin', 'llm-orchestrator.mjs'), 'run', ...args], { encoding: 'utf8', env });
  const ok = cli('start', '--light', '--type', 'bugfix');
  assert.equal(ok.status, 0, ok.stderr);
  assert.deepEqual(JSON.parse(ok.stdout), { run: 'start', type: 'BUG_FIX', trivial: false, shards: null, reason: null, inline: null, light: true });
  for (const args of [['start', '--light'], ['start', '--light', '--type', 'NOPE'], ['start', '--trivial', '--light', '--type', 'BUG_FIX'], ['start', '--light', '--type', 'BUG_FIX', '--trivial', 'x']]) {
    const refused = cli(...args);
    assert.equal(refused.status, 1, args.join(' '));
    assert.match(refused.stderr, /run start --light --type/, args.join(' '));
  }
  assert.match(cli('--help').stdout, /run start --light --type <TYPE>/);
});

// ------------------------------------------------------------------ what a light run is excused from
test('a light run opens without the skill and its history line records light and the type', () => {
  const { outputs, history, session } = play([PROMPT, LIGHT, CLOSE]);
  assert.deepEqual(outputs.map(label), [null, null, null]);
  assert.equal(session.run, null);
  assert.equal(history.length, 1);
  assert.equal(history[0].light, true);
  assert.equal(history[0].task_type, 'BUG_FIX');
  assert.equal(history[0].trivial, false);
  assert.deepEqual(history[0].closed_without, []);
  assert.equal(label(play([PROMPT, TYPED]).outputs[1]), 'deny:no_skill', 'a typed run still needs the skill');
  assert.equal('light' in play([PROMPT, SKILL, TYPED, CLOSE]).history[0], false);
});

test('a light run gets no tool reminders, no mandatory-tool refusals and no checks for memory or strategy at close', () => {
  const work = [...look(12), tool('WebSearch', { query: 'x' }), edit('/p/src/a.mjs'), edit('/p/ui/b.tsx'), bash('npm install left-pad'), CHECK, CLOSE];
  const light = play([PROMPT, LIGHT, ...work]);
  assert.deepEqual(light.outputs.map(label).filter(Boolean), []);
  assert.deepEqual(light.history[0].tool_nudges, []);
  assert.deepEqual(light.history[0].closed_without, []);
  const typed = play([PROMPT, SKILL, TYPED, ...work]).outputs.map(label).filter(Boolean);
  assert.ok(typed.includes('tool_use') && typed.some((entry) => entry.startsWith('deny:')), `the same work in a typed run is steered: ${typed}`);
});

test('a light run needs no strategy card, even after an advisor consult', () => {
  const { outputs, history } = play([PROMPT, LIGHT, bash('llm-orchestrator strategy advisor --run'), ...look(2), CLOSE]);
  assert.deepEqual(outputs.map(label).filter(Boolean), []);
  assert.deepEqual(history[0].closed_without, []);
});

// ------------------------------------------------------------------ the fresh check
test('a light run that edited files is sent back once at close when nothing ran after the last edit', () => {
  const { outputs, history, session } = play([PROMPT, LIGHT, CHECK, edit('/p/src/a.mjs'), CLOSE, CLOSE]);
  assert.deepEqual(outputs.slice(4).map(label), ['deny:light_unverified', null]);
  assert.equal(session.run, null);
  assert.deepEqual(history[0].closed_without, ['verification']);
});

test('a check run after the refusal closes cleanly', () => {
  const { outputs, history } = play([PROMPT, LIGHT, edit('/p/src/a.mjs'), CLOSE, CHECK, CLOSE]);
  assert.deepEqual(outputs.slice(3).map(label), ['deny:light_unverified', null, null]);
  assert.deepEqual(history[0].closed_without, []);
});

test('reading, orchestrator calls and further edits are not the fresh check', () => {
  const quiet = [
    bash('cat src/a.mjs'), bash('rtk git diff'), bash('cd /p && grep -rn x src'), bash('sed -n 1,20p src/a.mjs'), bash('cat src/a.mjs 2>&1 | head'),
    bash('rtk read src/a.mjs'), bash('llm-orchestrator tools status'), tool('Read', { file_path: '/p/src/a.mjs' }),
    tool('apply_patch', { command: '*** Begin Patch\n*** Update File: src/a.mjs\n*** End Patch' }),
  ];
  for (const event of quiet) {
    const { outputs } = play([PROMPT, LIGHT, edit('/p/src/a.mjs'), event, CLOSE]);
    assert.equal(label(outputs.at(-1)), 'deny:light_unverified', event.command ?? 'read');
  }
});

test('a test, a build or a script after the last edit is the fresh check, also in the command that closes', () => {
  for (const command of ['npm test', 'cd /p && rtk npm test 2>&1 | tail -5', 'node --check src/a.mjs', 'FOO=1 pytest -q']) {
    const { outputs, history } = play([PROMPT, LIGHT, edit('/p/src/a.mjs'), bash(command), CLOSE]);
    assert.equal(outputs.at(-1), null, command);
    assert.deepEqual(history[0].closed_without, [], command);
  }
  const compound = play([PROMPT, LIGHT, edit('/p/src/a.mjs'), bash('npm test && llm-orchestrator run close')]);
  assert.equal(compound.outputs.at(-1), null);
  assert.deepEqual(compound.history[0].closed_without, []);
  for (const command of ['cat src/a.mjs && llm-orchestrator run close', 'llm-orchestrator run close && npm test']) {
    assert.equal(label(play([PROMPT, LIGHT, edit('/p/src/a.mjs'), bash(command)]).outputs.at(-1)), 'deny:light_unverified', command);
  }
});

test('an absolute-path rtk (as the hook rewrites it) is read like a bare rtk: a read is not the owed check, its wrapped test is', () => {
  const read = play([PROMPT, LIGHT, edit('/p/src/a.mjs'), bash('/opt/homebrew/bin/rtk grep x a'), CLOSE]);
  assert.equal(label(read.outputs.at(-1)), 'deny:light_unverified', 'a grep is not a check');
  for (const command of ['/opt/homebrew/bin/rtk npm test', '/opt/homebrew/bin/rtk proxy npm test']) {
    const checked = play([PROMPT, LIGHT, edit('/p/src/a.mjs'), bash(command), CLOSE]);
    assert.equal(checked.outputs.at(-1), null, command);
  }
});

test('LLM_ORCHESTRATOR_NO_ENFORCE turns the close refusal into a reminder and still records it', () => {
  const { outputs, history } = play([PROMPT, LIGHT, edit('/p/src/a.mjs'), CLOSE], { noEnforce: true });
  assert.equal(label(outputs.at(-1)), 'light_unverified');
  assert.deepEqual(history[0].closed_without, ['verification']);
});

// ------------------------------------------------------------------ escalation
test('the edit of a fourth distinct file is refused, and every edit after it', () => {
  const { outputs, session } = play([PROMPT, LIGHT, edit('/p/src/a.mjs'), edit('/p/src/b.mjs'), edit('/p/src/a.mjs'), edit('/p/src/c.mjs'), edit('/p/src/d.mjs'), edit('/p/src/a.mjs'), bash('grep x'), CHECK]);
  assert.deepEqual(outputs.slice(2).map(label), [null, null, null, null, 'deny:light_grew', 'deny:light_edit', null, null]);
  assert.equal(outputs[6].grew, 'files');
  assert.match(denialFor(undefined, 'light_grew', outputs[6]), /orchestrate-core[\s\S]*run start --type <TYPE> --shards <n>/);
  assert.ok(session.run.edited_files.every((entry) => /^[0-9a-f]{12}$/.test(entry)), 'only hashes of paths');
  assert.ok(!JSON.stringify(session).includes('src/d.mjs'));
});

test('the twenty-first work call asks for a typed run', () => {
  const { outputs } = play([PROMPT, LIGHT, ...look(22)]);
  assert.deepEqual(outputs.slice(2, 22).map(label).filter(Boolean), []);
  assert.deepEqual(outputs.slice(22).map(label), ['escalate', null]);
  assert.equal(outputs[22].why, 'calls');
});

test('a subagent start in a light run is refused with the typed-run reminder, then edits are refused', () => {
  const { outputs } = play([PROMPT, LIGHT, agent(), edit('/p/src/a.mjs'), agent()]);
  assert.deepEqual(outputs.slice(2).map(label), ['deny:light_subagent', 'deny:light_edit', 'deny:light_subagent']);
  const soft = play([PROMPT, LIGHT, agent(), edit('/p/src/a.mjs')], { noEnforce: true });
  assert.deepEqual(soft.outputs.slice(2).map(label), ['escalate', null]);
});

test('an edit in a risk area is refused at once', () => {
  const risky = ['src/auth/index.mjs', 'app/AuthService.php', 'src/login.ts', 'lib/password_reset.rb', 'api/tokens.py', 'src/sessionStore.js', 'src/payments/charge.ts',
    'billing/invoice.go', 'src/stripeWebhook.ts', 'app/checkout/page.tsx', 'jobs/refund.rb', 'db/migrations/001_init.sql', 'database/migration.php', 'config/secrets.yml',
    'deploy.local.sh', 'infra/terraform/main.tf', 'infra/main.tf', 'k8s/app.yaml', 'src/OAuthClient.java'];
  for (const path of risky) {
    const { outputs } = play([PROMPT, LIGHT, edit(`/p/${path}`), edit(`/p/${path}`)]);
    assert.deepEqual(outputs.slice(2).map(label), ['deny:light_grew', 'deny:light_edit'], path);
    assert.equal(outputs[2].grew, 'risk', path);
  }
  const patched = play([PROMPT, LIGHT, tool('apply_patch', { command: '*** Begin Patch\n*** Update File: src/auth.mjs\n*** End Patch' })]);
  assert.equal(label(patched.outputs[2]), 'deny:light_grew');
});

test('near misses and the directories above the project are not a risk area', () => {
  for (const path of ['docs/authors.md', 'src/tokenizer.js', 'src/author/index.js', 'src/obsession.js', 'src/deployable.css', 'README.md']) {
    assert.equal(play([PROMPT, LIGHT, edit(`/p/${path}`)]).outputs[2], null, path);
  }
  const home = '/srv/deploy/billing-app';
  const event = normalizePayload({ hook_event_name: 'PreToolUse', session_id: 's1', cwd: home, tool_name: 'Edit', tool_input: { file_path: `${home}/src/a.mjs` } });
  assert.equal(play([PROMPT, LIGHT, event]).outputs[2], null);
  // Reading a risk file is not editing it.
  assert.equal(play([PROMPT, LIGHT, tool('Read', { file_path: '/p/src/auth.mjs' })]).outputs[2], null);
});

test('an escalated light run cannot be declared light or trivial again; the typed run lifts it', () => {
  const over = [PROMPT, LIGHT, edit('/p/src/auth.mjs')];
  for (const again of [LIGHT, bash('llm-orchestrator run start --trivial "typo"'), bash('llm-orchestrator run close; llm-orchestrator run start --light --type BUG_FIX')]) {
    assert.equal(label(play([...over, again]).outputs.at(-1)), 'deny:light_escalated', again.command);
  }
  const closed = play([...over, CHECK, CLOSE, LIGHT]);
  assert.equal(label(closed.outputs.at(-1)), 'deny:light_escalated', 'closing does not reset it within the same prompt');
  assert.equal(closed.history[0].overreach, true);
  assert.equal(play([...over, CHECK, CLOSE, PROMPT, LIGHT]).outputs.at(-1), null, 'a new prompt starts clean');
  assert.equal(label(play([...over, TYPED]).outputs.at(-1)), 'deny:no_skill', 'the typed run needs the skill');
  const typed = play([...over, SKILL, TYPED_CONFIG, edit('/p/src/auth.mjs')]);
  assert.deepEqual(typed.outputs.slice(3).map(label).filter((entry) => entry?.startsWith('deny:')), []);
  assert.equal(typed.session.run.light, undefined);
  assert.equal(play([...over, SKILL, TYPED, CHECK, CLOSE, PROMPT, LIGHT]).outputs.at(-1), null, 'a typed run settles it');
});

// ------------------------------------------------------------------ turn end, resume, audit
test('a light run that worked and ends the turn without closing is told to close, once', () => {
  const events = [PROMPT, LIGHT, edit('/p/src/a.mjs'), stop('Done. All tests pass.'), claude('UserPromptSubmit'), stop('Done.')];
  assert.deepEqual(play(events).outputs.map(label), [null, null, null, 'close', null, null]);
  assert.equal(play([PROMPT, LIGHT, bash('grep x'), stop('Which option do you want?')]).outputs.at(-1)?.kind, 'ask_native', 'a question gets no close nudge');
  assert.equal(play([PROMPT, LIGHT, bash('grep x'), claude('Stop', { harness: 'opencode' })]).outputs.at(-1), null);
  assert.equal(play([PROMPT, LIGHT, bash('grep x'), claude('Stop', { harness: 'kilo' })]).outputs.at(-1), null);
  assert.equal(play([PROMPT, LIGHT, stop('Done.')]).outputs.at(-1), null, 'no work, nothing to close');
});

test('the audit does not count a light run as unplanned or below fan-out', () => {
  const { history } = play([PROMPT, bash('llm-orchestrator run start --light --type INVESTIGATION'), bash('curl -s https://example.com/health'), CLOSE]);
  const summary = adherenceSummary(history);
  assert.equal(summary.runs, 1);
  assert.equal(summary.runs_without_plan, 0);
  assert.equal(summary.below_fan_out, 0);
});

// ------------------------------------------------------------------ one command, two steps
test('run start and dispatch in one command both count, so the subagent that follows is routed', () => {
  for (const separator of ['; ', ' && ', '\n']) {
    const both = bash(`llm-orchestrator run start --type FEATURE --shards 1${separator}llm-orchestrator dispatch --task-type FEATURE --area none --phase build --role explore --tags a`);
    const { outputs, session } = play([PROMPT, SKILL, both, agent(), agent()]);
    assert.deepEqual(outputs.slice(3).map(label), [null, 'deny:unrouted'], JSON.stringify(separator));
    assert.equal(session.run.spend_calls, 1);
    assert.equal(session.run.decide_calls, 1);
    assert.equal(session.run.route_calls, 1);
  }
});

test('strategy add in the command that closes the run counts as the capture', () => {
  // A consult counts once it happened: the advisor subagent started.
  const consult = [PROMPT, SKILL, TYPED, claude('SubagentStart', { agent_id: 'adv', agent_type: 'llm-orchestrator:advisor' })];
  assert.equal(label(play([...consult, CLOSE]).outputs.at(-1)), 'deny:close_incomplete', 'control: no card, sent back');
  const together = play([...consult, bash('llm-orchestrator strategy add --task-type BUG_FIX --phase plan --tags a --title t --file c.md && llm-orchestrator run close')]);
  assert.notEqual(together.outputs.at(-1)?.kind, 'deny');
  assert.deepEqual(together.history[0].closed_without, []);
  assert.equal(together.history[0].captures, 1);
});

// ------------------------------------------------------------------ discovery texts
test('the first-prompt notice and the load-first texts offer the light path with the runnable CLI', () => {
  const cli = 'node "/rt/bin/llm-orchestrator.mjs"';
  const command = `${cli} run start --light --type`;
  assert.equal(entrypointNoticeFor(), ENTRYPOINT_NOTICE);
  for (const text of [entrypointNoticeFor(cli), nudgeFor(cli), nudgeFor(cli, { loadEntrypoint: true }), denialFor(cli, 'no_skill'), denialFor(cli, 'no_run_work')]) {
    assert.ok(text.includes(command), text);
  }
  for (const needle of ['single-part', 'auth', 'payments', 'migrations', 'production', 'BUG_FIX', `${cli} run close`, 'verify', 'larger']) {
    assert.ok(entrypointNoticeFor(cli).includes(needle), needle);
  }
  assert.ok(ENTRYPOINT_NOTICE.length < 800, `the notice stays short: ${ENTRYPOINT_NOTICE.length}`);
  // The load instruction and its "no skill load" are the whole difference: every other word is the plain nudge.
  assert.equal(LOAD_NUDGE.replace(', no skill load', '').replace(/load the orchestrate-core skill, .*?, then /, ''), NUDGE);
});

test('the hook speaks every light-run text with the runnable CLI', async () => {
  const project = await mkdtemp(join(tmpdir(), 'light-run-'));
  await mkdir(join(project, '.git'));
  const cli = 'node "/rt/bin/llm-orchestrator.mjs"';
  let at = T0;
  const send = (session, payload) => handleHook({ payload: { session_id: session, cwd: project, ...payload }, project, env: {}, home: '/nonexistent-home', cli, now: (at += 1000) });
  const pre = (session, tool_name, tool_input) => send(session, { hook_event_name: 'PreToolUse', tool_name, tool_input });
  const run = (session, args) => pre(session, 'Bash', { command: `${cli} run ${args}` });
  const reason = (answer) => answer?.hookSpecificOutput?.permissionDecisionReason;
  const context = (answer) => answer?.hookSpecificOutput?.additionalContext;

  assert.ok(context(await send('a', { hook_event_name: 'UserPromptSubmit' })).startsWith(entrypointNoticeFor(cli)));
  assert.equal(await run('a', 'start --light --type BUG_FIX'), null);
  assert.equal(await pre('a', 'Edit', { file_path: join(project, 'src/a.mjs') }), null);
  const unverified = reason(await run('a', 'close'));
  assert.match(unverified, /test or check/);
  assert.ok(unverified.includes(`${cli} run close`), unverified);
  const closing = await send('a', { hook_event_name: 'Stop', last_assistant_message: 'Done. All good.' });
  assert.equal(closing.decision, 'block');
  assert.ok(closing.reason.includes(`${cli} run close`));
  assert.doesNotMatch(closing.reason, /memory/i, 'a light run owes no memory checkpoint');
  const resumed = context(await send('a', { hook_event_name: 'SessionStart', source: 'compact' }));
  assert.match(resumed, /light/);
  assert.ok(resumed.includes(`${cli} run close`));
  assert.doesNotMatch(resumed, /load the skill/i);

  const risky = reason(await pre('a', 'Edit', { file_path: join(project, 'src/auth.mjs') }));
  assert.match(risky, /^Refused: /);
  assert.ok(risky.includes(`${cli} run start --type <TYPE> --shards <n>`), risky);
  const refusedEdit = reason(await pre('a', 'Edit', { file_path: join(project, 'src/auth.mjs') }));
  assert.match(refusedEdit, /^Edit refused/);
  assert.ok(refusedEdit.includes(`${cli} run start --type`));
  const again = reason(await run('a', 'start --light --type BUG_FIX'));
  assert.match(again, /^Run not opened/);
  assert.ok(again.includes(`${cli} run start --type`));

  assert.equal(await run('b', 'start --light --type BUG_FIX'), null);
  const subagent = reason(await pre('b', 'Agent', { subagent_type: 'llm-orchestrator:explore', prompt: 'x' }));
  assert.match(subagent, /^Subagent not started/);
  assert.match(subagent, /light run/);
  assert.ok(subagent.includes(`${cli} run start --type`));

  const history = (await readFile(join(project, '.orchestrator-run', 'history.jsonl'), 'utf8').catch(() => ''));
  assert.equal(history, '', 'nothing closed yet');
});

test('the risk area is judged from the repository root, even from a subdirectory session', async () => {
  const project = await mkdtemp(join(tmpdir(), 'light-run-'));
  await mkdir(join(project, '.git'));
  const cwd = join(project, 'services', 'payments');
  await mkdir(cwd, { recursive: true });
  const send = (payload) => handleHook({ payload: { session_id: 'r', cwd, ...payload }, project: cwd, env: {}, home: '/nonexistent-home' });
  await send({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'llm-orchestrator run start --light --type BUG_FIX' } });
  const answer = await send({ hook_event_name: 'PreToolUse', tool_name: 'Edit', tool_input: { file_path: join(cwd, 'index.js') } });
  assert.match(answer.hookSpecificOutput.permissionDecisionReason, /risk area/);
});

test('the task command, the skill, the protocol and the instruction sentences carry the same exception', () => {
  const commands = nativeCommands('commands');
  for (const { path, content } of commands) {
    assert.equal(read(path), content, path);
    assert.equal(content.includes('--light'), path === 'commands/task.md', path);
  }
  const task = read('commands/task.md');
  // The light run comes first: a small task never loads the skill.
  assert.ok(task.indexOf('--light') < task.indexOf('Load and follow the `orchestrate-core` skill'));
  for (const text of [task, read('SKILL.md'), read('protocol.md'), read('docs/REFERENCE.md'), AGENTS_SENTENCE, globalSentence('~/x/SKILL.md')]) {
    assert.match(text, /run start --light --type/);
  }
});

// ================================================================== review findings
const OVER_WRITE = (command) => play([PROMPT, LIGHT, bash(command)]);
const patch = (...lines) => tool('apply_patch', { command: ['*** Begin Patch', ...lines, '*** End Patch'].join('\n') });
const last = (events, flags) => label(play(events, flags).outputs.at(-1));
const unverifiedAfter = (...events) => last([PROMPT, LIGHT, edit('/p/src/a.mjs'), ...events, CLOSE]) === 'deny:light_unverified';

// 1 — re-declaring never resets a light run
test('1: a light run cannot be declared again to drop its pending check and counts', () => {
  const worked = [PROMPT, LIGHT, edit('/p/src/a.mjs')];
  assert.equal(last([...worked, LIGHT]), 'deny:light_not_first');
  assert.equal(last([...worked, bash('llm-orchestrator run close; llm-orchestrator run start --light --type BUG_FIX')]), 'deny:light_not_first');
  assert.equal(last([PROMPT, LIGHT, CHECK, CLOSE, LIGHT]), null, 'a cleanly closed one may be followed by another');
  assert.equal(last([...worked, bash('llm-orchestrator run start --trivial "typo"')]), 'deny:light_not_first');
  assert.equal(last([PROMPT, LIGHT, CHECK, CLOSE, PROMPT, LIGHT]), null, 'the next prompt may open one');
  assert.equal(last([PROMPT, LIGHT, LIGHT]), null, 'the same command retried before any work loses nothing');
  assert.equal(last([...worked, LIGHT], { noEnforce: true }), 'light_note');
});

test('1: every way a light run ends records the check it still owes', () => {
  const worked = [PROMPT, LIGHT, edit('/p/src/a.mjs')];
  for (const [ending, closedBy] of [[[PROMPT], 'next_prompt'], [[claude('SessionEnd')], 'session_end'], [[SKILL, TYPED], 'succession']]) {
    const { history } = play([...worked, ...ending]);
    assert.deepEqual([history[0].closed_by, history[0].closed_without], [closedBy, ['verification']], closedBy);
  }
  assert.deepEqual(play([...worked, CHECK, PROMPT]).history[0].closed_without, []);
});

// 2 — light is never a way out of another run
test('2: a light run is refused over, or right after, any other run of the prompt', () => {
  assert.equal(last([PROMPT, SKILL, TYPED, LIGHT]), 'deny:light_not_first');
  assert.equal(last([PROMPT, SKILL, TYPED, CLOSE, LIGHT]), 'deny:light_not_first');
  assert.equal(last([PROMPT, SKILL, TYPED, PROMPT, LIGHT]), 'deny:light_not_first', 'still open from an earlier prompt');
  assert.equal(last([PROMPT, SKILL, TYPED, PROMPT, CLOSE, LIGHT]), 'deny:light_not_first', 'closed in this prompt');
  assert.equal(last([PROMPT, SKILL, TYPED, CLOSE, PROMPT, LIGHT]), null);
  const refused = [PROMPT, bash('llm-orchestrator run start --trivial "typo"'), edit('/p/src/a.mjs'), edit('/p/src/b.mjs'), edit('/p/src/c.mjs')];
  assert.equal(last(refused), 'deny:trivial_edit');
  assert.equal(last([...refused, LIGHT]), 'deny:light_not_first');
  assert.equal(last([...refused, bash('llm-orchestrator run close; llm-orchestrator run start --light --type BUG_FIX')]), 'deny:light_not_first');
  const { outputs } = play([PROMPT, SKILL, TYPED, CLOSE, bash('make x')]);
  const nudge = outputs.at(-1);
  assert.doesNotMatch(nudge.additionalContext ?? denialFor(undefined, nudge.why, nudge), /--light/, 'the nudge does not offer what would be refused');
});

// A cleanly closed light run is one finished part: the next part may be light too
test('a light run closed verified allows the check after it and another light run', () => {
  // The reminder was already sent in this prompt, so what follows the close would be refused.
  const done = [PROMPT, bash('grep x'), LIGHT, edit('/p/src/a.mjs'), CHECK, CLOSE];
  for (const check of [CHECK, bash('pytest -q'), bash('cd /p && rtk npm test'), bash('npm test 2>&1 | tail -20'), bash('python3 -m pytest > test.log'), bash('npx tsc --noEmit && git status')]) assert.equal(last([...done, check]), null, check.command);
  assert.equal(last([...done, CHECK, LIGHT]), null);
  assert.equal(last([...done, LIGHT, edit('/p/src/b.mjs'), CHECK, CLOSE, LIGHT]), null);
  // A change still needs a run, and the refusal offers the light one.
  const changed = play([...done, edit('/p/src/b.mjs')]).outputs.at(-1);
  assert.equal(label(changed), 'deny:no_run_work');
  assert.match(denialFor(undefined, changed.why, changed), /run start --light/);
  for (const command of ['python3 gen.py', 'npm test > src/a.mjs; echo x > src/b.mjs', 'make deploy', 'make test deploy', 'git push origin test',
    'npm test; touch src/new.mjs', 'npm test; ls src | xargs sed -i s/a/b/', 'pytest; source ./x.sh', 'npm test && git commit -am x', 'npm test $(./gen.sh)',
    'npx prettier --write src', 'npx eslint --fix src', 'npx jest -u', 'npx tsc', './gen.sh test',
    'npm run test:update', 'npm run test:fix', 'yarn test:update-snapshots', 'tsc --noEmit false --outDir lib', 'npx tsc --noEmit=false',
    'go test -coverprofile=lib/a.go ./...', 'go test -cpuprofile lib/a.go', 'go test --memprofile=lib/a.go']) {
    assert.match(last([...done, bash(command)]) ?? '', /^deny:no_run_(work|change)$/, command);
  }
  assert.deepEqual(play([...done, CHECK, PROMPT]).history.length, 1, 'a check after the close is not a skipped flow');
});

test('a light run closed unverified or escalated still blocks the next one', () => {
  const unverified = [PROMPT, bash('grep x'), LIGHT, edit('/p/src/a.mjs'), CLOSE, CLOSE];
  assert.equal(last([...unverified, LIGHT]), 'deny:light_not_first');
  assert.equal(last([...unverified, CHECK]), 'deny:no_run_work');
  const escalated = [PROMPT, LIGHT, edit('/p/src/auth.mjs'), CHECK, CLOSE];
  assert.equal(last([...escalated, LIGHT]), 'deny:light_escalated');
  assert.equal(last([PROMPT, SKILL, TYPED, CLOSE, LIGHT]), 'deny:light_not_first');
});

test('light runs of one prompt share the file limit', () => {
  const part = (...names) => [LIGHT, ...names.map((name) => edit(`/p/src/${name}.mjs`)), CHECK, CLOSE];
  assert.equal(last([PROMPT, ...part('a', 'b'), LIGHT, edit('/p/src/a.mjs'), edit('/p/src/c.mjs')]), null);
  assert.equal(last([PROMPT, ...part('a', 'b', 'c'), LIGHT, edit('/p/src/d.mjs')]), 'deny:light_grew');
  assert.equal(last([PROMPT, ...part('a'), ...part('b'), ...part('c'), LIGHT, edit('/p/src/d.mjs')]), 'deny:light_grew');
  assert.equal(last([PROMPT, ...part('a', 'b', 'c'), bash('llm-orchestrator run start --light --type BUG_FIX && echo x > src/d.mjs')]), 'deny:light_grew');
  assert.equal(last([PROMPT, ...part('a', 'b', 'c'), PROMPT, LIGHT, edit('/p/src/d.mjs')]), null, 'a new prompt starts clean');
  assert.equal(last([PROMPT, ...part('a'), LIGHT, LIGHT]), null, 'the second light start retried before any work');
});

test('the light scope says a public interface or a second behaviour is not single-part', () => {
  for (const [name, text] of [['notice', ENTRYPOINT_NOTICE], ['task', read('commands/task.md')], ['skill', read('SKILL.md').split('## Light run')[1].split('\n## ')[0]]]) {
    assert.match(text, /public interface/, name);
    assert.match(text, /(one|a second|more than one) behaviou?r/, name);
  }
});

// 3 — a patch is data, never a command
test('3: the text of a patch opens, closes, routes and loads nothing', () => {
  const sly = patch('*** Update File: src/auth.mjs', '@@', ' llm-orchestrator run close', ' llm-orchestrator dispatch --task-type BUG_FIX --area none', ' cat orchestrate-core/SKILL.md', ' curl https://x');
  assert.deepEqual([sly.run, sly.orchestratorCall, sly.loadsEntrypoint, sly.live, sly.readOnly, sly.instruction, sly.command], [null, false, false, false, false, false, null]);
  assert.deepEqual(sly.routing, { route: 0, decide: 0, spend: 0, advisor: 0, capture: 0 });
  const { outputs, session } = play([PROMPT, LIGHT, sly]);
  assert.equal(label(outputs.at(-1)), 'deny:light_grew', 'a patch that mentions the CLI still counts and escalates');
  assert.ok(session.run);
  assert.equal(play([PROMPT, LIGHT, patch('*** Update File: src/a.mjs', ' llm-orchestrator run close')]).session.run.light, true);
  assert.equal(tool('Write', { file_path: '/x/orchestrate-core/SKILL.md', content: 'x' }).loadsEntrypoint, false);
});

// 4 — the first risk edit is refused, and the refusal outlives the run
test('4: after an escalation nothing more is edited in that prompt until a typed run opens', () => {
  const over = [PROMPT, LIGHT, edit('/p/src/auth.mjs'), CHECK, CLOSE];
  for (const after of [edit('/p/src/a.mjs'), bash('echo x > src/a.mjs'), tool('mcp__filesystem__write_file', { path: '/p/src/a.mjs', content: 'x' })]) {
    assert.equal(last([...over, after]), 'deny:light_edit', after.command ?? 'tool');
  }
  assert.doesNotMatch(String(last([...over, tool('Read', { file_path: '/p/src/a.mjs' })])), /^deny/, 'reading stays allowed');
  assert.doesNotMatch(play([...over, bash('grep x')]).outputs.at(-1).additionalContext, /--light/);
  for (const why of ['no_run_work', 'no_skill']) assert.doesNotMatch(denialFor(undefined, why, { noLight: true }), /--light/, why);
  assert.doesNotMatch(String(last([...over, SKILL, TYPED_CONFIG, edit('/p/src/auth.mjs')])), /^deny/, 'the typed run edits it');
});

test('4: a new prompt starts clean after an escalation', () => {
  for (const over of [[PROMPT, LIGHT, edit('/p/src/auth.mjs'), CHECK, CLOSE], [PROMPT, LIGHT, edit('/p/src/auth.mjs')]]) {
    for (const next of [edit('/p/README.md'), bash('echo x >> README.md'), bash('llm-orchestrator run start --trivial "typo"'), LIGHT]) {
      // A change before any run is refused as on any prompt; the escalation itself no longer holds.
      const want = next.run ? /^(?!deny)/ : /^deny:no_run_change$/;
      assert.match(String(last([...over, PROMPT, next])), want, next.command ?? 'edit');
    }
    assert.match(play([...over, PROMPT, bash('grep x')]).outputs.at(-1).additionalContext, /--light/, 'and light is offered again');
  }
});

// 5 — shell and MCP writes are edits
test('5: removing build and cache directories edits nothing', () => {
  for (const command of ['rm -rf node_modules dist coverage .cache', 'rm -rf build out .next target __pycache__ .pytest_cache tmp', 'rm -fr packages/web/dist/ ./node_modules', 'rm -r dist/*', 'rm --recursive apps/auth/build']) {
    const { outputs } = play([PROMPT, LIGHT, edit('/p/src/a.mjs'), CHECK, bash(command), CLOSE]);
    assert.deepEqual(outputs.slice(4).map(label), [null, null], command);
    assert.equal(play([PROMPT, LIGHT, bash(command)]).session.run.edited_files.length, 0, command);
  }
  for (const command of ['rm -rf src/auth', 'rm -rf src lib bin scripts', 'rm -rf dist src/auth']) {
    assert.equal(last([PROMPT, LIGHT, bash(command)]), 'deny:light_grew', command);
  }
  assert.equal(play([PROMPT, LIGHT, bash('rm -f scripts/build')]).session.run.edited_files.length, 1, 'a file of that name is still a file');
});

test('5: a very long command is read only so far, and never throws', () => {
  let event;
  assert.doesNotThrow(() => { event = bash(`rm -f ${'a/b '.repeat(200000)}`); });
  assert.ok(event.writes.length <= 5000);
  assert.equal(last([PROMPT, LIGHT, bash(`sed -i s/a/b/ src/auth.mjs && echo ${'x'.repeat(60000)}`)]), 'deny:light_grew', 'the start of it is still read');
  const patched = `apply_patch <<'EOF'\n*** Begin Patch\n*** Update File: src/a.mjs\n${'+x\n'.repeat(20000)}*** Update File: src/auth.mjs\n*** End Patch\nEOF`;
  assert.equal(last([PROMPT, LIGHT, bash(patched)]), 'deny:light_grew', 'every file header of a long patch counts');
});

test('5: ordinary test output, logs and temp files are neither edits nor a risk', () => {
  for (const command of ['npm test 2>&1 | tee test.log', 'npm test > /tmp/out.txt 2>&1', 'npm test | tee deploy.log', 'npm test && rm -rf /tmp/x', 'npm test > results.txt', 'npm test &> out.log', 'cd /tmp/scratch && npm test && rm -rf auth', 'npm test 2>/dev/null']) {
    const { outputs, session } = play([PROMPT, LIGHT, edit('/p/src/a.mjs'), bash(command)]);
    assert.equal(outputs.at(-1), null, command);
    assert.equal(session.run.edited_files.length, 1, command);
    assert.equal(session.run.unverified, false, command);
  }
  for (const command of ['grep ">" src/auth.mjs', "node -e 'const f = (a) => a'", 'echo "a > auth.js"', 'ls src/auth 2>&1']) {
    assert.equal(OVER_WRITE(command).outputs.at(-1), null, command);
  }
});

test('5: a shell command that writes files is an edit', () => {
  const writes = ["sed -i 's/a/b/' FILE", "sed -i '' -e 's/a/b/' FILE", "perl -pi -e 's/a/b/' FILE", 'echo x > FILE', 'echo x >> FILE', "cat > FILE <<'EOF'\nconst f = (a) => a;\nEOF", 'printf x | tee FILE', 'mv old.js FILE', 'cp old.js FILE', 'rm -f FILE'];
  for (const template of writes) {
    const plain = template.replace('FILE', 'src/a.mjs');
    const { session } = play([PROMPT, LIGHT, bash(plain)]);
    assert.equal(session.run.unverified, true, plain);
    assert.ok(session.run.edited_files.length >= 1, plain);
    assert.equal(last([PROMPT, LIGHT, bash(template.replace('FILE', 'src/auth.mjs'))]), 'deny:light_grew', template);
  }
  assert.equal(last([PROMPT, LIGHT, bash('cd src && echo x > auth.mjs')]), 'deny:light_grew');
  assert.equal(last([PROMPT, LIGHT, bash("apply_patch <<'EOF'\n*** Begin Patch\n*** Update File: src/auth.mjs\n*** End Patch\nEOF")]), 'deny:light_grew');
  assert.equal(last([PROMPT, LIGHT, ...['a', 'b', 'c', 'd'].map((name) => bash(`echo x > src/${name}.mjs`))]), 'deny:light_grew');
});

test('5: only a test or lint runner may redirect its report; any other redirect is an edit', () => {
  for (const command of ['node gen.js > src/auth.mjs', 'curl -s https://example.com/x > .env', 'envsubst < t.tpl > config/secrets.yml']) {
    assert.equal(last([PROMPT, LIGHT, bash(command)]), 'deny:light_grew', command);
  }
  assert.equal(unverifiedAfter(bash('node gen.js > src/a.mjs')), true);
  for (const command of ['npm test > results.txt', 'node --test > report.xml', 'npx eslint src > lint.json', 'curl -sf localhost:3000/health > /dev/null']) {
    assert.equal(unverifiedAfter(bash(command)), false, command);
  }
});

test('5: the order inside one command decides whether a check is still owed', () => {
  assert.equal(unverifiedAfter(bash("sed -i 's/a/b/' src/a.mjs && npm test")), false);
  assert.equal(unverifiedAfter(bash("npm test && sed -i 's/a/b/' src/a.mjs")), true);
  assert.equal(last([PROMPT, LIGHT, bash("sed -i 's/a/b/' src/a.mjs && llm-orchestrator run close")]), 'deny:light_unverified');
  const typed = play([PROMPT, SKILL, bash('llm-orchestrator run start --type CONFIG'), bash('echo x > src/auth.mjs')]);
  assert.equal(typed.outputs.at(-1), null, 'typed runs are as before');
  const trivial = play([PROMPT, bash('llm-orchestrator run start --trivial "typo"'), bash("sed -i s/a/b/ a.js"), bash("sed -i s/a/b/ b.js")]);
  assert.deepEqual(trivial.session.run.edited_files, [], 'and so are trivial runs');
});

test('5: MCP write tools are edits', () => {
  const calls = [
    ['mcp__filesystem__write_file', (file) => ({ path: `/p/${file}`, content: 'x' })],
    ['mcp__filesystem__edit_file', (file) => ({ path: `/p/${file}`, edits: [] })],
    ['mcp__filesystem__append_file', (file) => ({ path: `/p/${file}`, content: 'x' })],
    ['mcp__filesystem__move_file', (file) => ({ source: '/p/old.js', destination: `/p/${file}` })],
    ['mcp__filesystem__copy_file', (file) => ({ source: '/p/old.js', destination: `/p/${file}` })],
    ['filesystem_write_file', (file) => ({ path: `/p/${file}`, content: 'x' })],
    ['mcp__serena__replace_content', (file) => ({ relative_path: file, needle: 'a', repl: 'b', mode: 'literal' })],
    ['mcp__serena__insert_after_symbol', (file) => ({ relative_path: file, name_path: 'f', body: 'x' })],
  ];
  for (const [name, input] of calls) {
    assert.equal(last([PROMPT, LIGHT, tool(name, input('src/auth.mjs'))]), 'deny:light_grew', name);
    assert.equal(last([PROMPT, LIGHT, tool(name, input('src/a.mjs')), CLOSE]), 'deny:light_unverified', name);
  }
  assert.equal(last([PROMPT, LIGHT, tool('mcp__filesystem__read_text_file', { path: '/p/src/auth.mjs' })]), null);
});

test('5: a close called through a variable is still the close, not the check', () => {
  assert.equal(last([PROMPT, LIGHT, edit('/p/src/a.mjs'), bash('O=/x/bin/llm-orchestrator.mjs; node $O run close')]), 'deny:light_unverified');
});

// 6 — what counts as the check
test('6: reading, version control and trivial commands are not the check', () => {
  for (const command of ['date', 'test -f src/a.mjs', '[ -f src/a.mjs ]', 'git commit -m x', 'git add -A', 'git -C . diff', 'git push', 'LC_ALL=C grep x src/a.mjs', 'for f in a b; do cat $f; done', 'if true; then cat a; fi', 'npm --version', 'command -v node', 'touch x', 'mkdir -p x', 'echo done', 'gh pr view 1', 'rtk git status', 'env', 'rtk ls', 'pwd && date']) {
    assert.equal(unverifiedAfter(bash(command)), true, command);
  }
  for (const command of ['rtk test npm test', 'LC_ALL=C npm test', 'for f in a b; do node --check $f; done', 'if npm test; then echo ok; fi', 'timeout 60 pytest', 'rtk proxy npm test', './run-tests.sh', 'npx vitest run', 'git status && npm test', 'curl -sf localhost:3000/health']) {
    assert.equal(unverifiedAfter(bash(command)), false, command);
  }
});

// 7 — risk paths
test('7: environment files, sign-in, JWT, production config and release workflows are risk areas', () => {
  for (const path of ['.env', '.env.production', 'config/environments/production.rb', 'config/credentials.yml', 'src/signin.ts', 'app/sign_in.rb', 'src/authenticator.ts', 'src/OAuth2Client.ts', 'src/jwt.ts', 'infra/prod.tfvars', '.github/workflows/release.yml']) {
    assert.equal(last([PROMPT, LIGHT, edit(`/p/${path}`)]), 'deny:light_grew', path);
  }
  for (const path of ['styles/tokens.css', 'docs/session.md', 'docs/deploy.md', 'src/auth.scss', 'docs/secrets.txt', 'src/signing-key-notes.md', 'src/signing.js', 'src/authors.js', 'src/tokenizer.js', '.github/ISSUE_TEMPLATE/bug.yml', 'src/environment.js']) {
    assert.equal(last([PROMPT, LIGHT, edit(`/p/${path}`)]), null, path);
  }
});

// 8 — relative paths and moves
test('8: a relative path is judged where the session stands, and a patch move counts its target', () => {
  const at = (cwd, tool_name, tool_input) => normalizePayload({ hook_event_name: 'PreToolUse', session_id: 's1', cwd, tool_name, tool_input }, { root: '/p' });
  assert.equal(last([PROMPT, LIGHT, at('/p/auth', 'Edit', { file_path: 'index.js' })]), 'deny:light_grew');
  assert.equal(last([PROMPT, LIGHT, at('/p/auth', 'Bash', { command: 'echo x > index.js' })]), 'deny:light_grew');
  const same = play([PROMPT, LIGHT, at('/p/src', 'Edit', { file_path: 'a.js' }), at('/p/src', 'Edit', { file_path: '/p/src/a.js' }), at('/p', 'Bash', { command: 'echo x >> src/a.js' })]);
  assert.equal(same.session.run.edited_files.length, 1, 'one file, however it is spelled');
  assert.equal(last([PROMPT, LIGHT, patch('*** Update File: src/a.mjs', '*** Move to: src/auth.mjs')]), 'deny:light_grew');
});

// 9 — types and commands that are never light
test('9: deploy and incident work has no light run', () => {
  for (const type of ['DEPLOY', 'deploy', 'INCIDENT', 'FEATURE', 'feature']) {
    assert.equal(parseRunCommand(`llm-orchestrator run start --light --type ${type}`), null, type);
    const refused = spawnSync(process.execPath, [join(root, 'bin', 'llm-orchestrator.mjs'), 'run', 'start', '--light', '--type', type], { encoding: 'utf8' });
    assert.equal(refused.status, 1, type);
    assert.match(refused.stderr, /DEPLOY, INCIDENT or FEATURE/);
  }
});

test('9: infrastructure and migration commands are refused in a light run', () => {
  for (const command of ['kubectl apply -f x.yaml', 'kubectl -n web delete pod x', 'terraform apply -auto-approve', 'helm upgrade web ./chart', 'npx prisma migrate deploy', 'rails db:migrate', 'python manage.py migrate', 'alembic upgrade head', 'npm run migrate', './deploy.sh', 'bash scripts/deploy.sh', 'wrangler deploy', 'cd infra && terraform destroy']) {
    assert.equal(last([PROMPT, LIGHT, bash(command)]), 'deny:light_grew', command);
  }
  for (const command of ['terraform plan', 'kubectl get pods', 'kubectl apply --dry-run=client -f x.yaml', 'grep -r deploy src', 'npm test -- auth', 'node --check src/deploy.mjs', 'cat db/migrations/1.sql', 'bash -n deploy.sh', 'npx vitest run auth', 'git log --grep deploy', 'npm test -- migrations', 'shellcheck deploy.sh']) {
    assert.equal(last([PROMPT, LIGHT, bash(command)]), null, command);
  }
  assert.equal(last([PROMPT, LIGHT, bash('terraform apply')], { noEnforce: true }), 'escalate');
});

test('9: running a test or spec file is not a deploy or a migration', () => {
  for (const command of ['node scripts/deploy.test.js', 'node scripts/migrate.spec.mjs', './deploy.test.sh', 'ts-node db/migration.spec.ts']) {
    assert.equal(last([PROMPT, LIGHT, bash(command)]), null, command);
  }
  for (const command of ['node scripts/deploy.js', 'node scripts/migrate.mjs']) {
    assert.equal(last([PROMPT, LIGHT, bash(command)]), 'deny:light_grew', command);
  }
});

// 10 — an escalated run does not linger
test('10: an escalated light run ends with its prompt, and the refusal says how to go on', () => {
  const { session, history } = play([PROMPT, LIGHT, edit('/p/src/auth.mjs'), PROMPT]);
  assert.equal(session.run, null);
  assert.deepEqual([history[0].closed_by, history[0].overreach], ['next_prompt', true]);
  assert.match(denialFor(undefined, 'light_escalated'), /load the orchestrate-core skill[\s\S]*run start --type <TYPE> --shards <n>/);
});

// 11 — a subagent that appears without a dispatch tool call
test('11: a SubagentStart alone escalates a light run', () => {
  assert.equal(last([PROMPT, LIGHT, claude('SubagentStart', { agent_id: 'a1', agent_type: 'Explore' }), edit('/p/src/a.mjs')]), 'deny:light_edit');
});

// 12, 13 — texts
test('12: no text still says every task takes the full flow', () => {
  assert.match(read('SKILL.md'), /## Sequence \(in this order, every task but a light run\)/);
  assert.match(read('SKILL.md'), /a typed `run start`\s+needs the skill loaded/);
  assert.match(read('SKILL.md'), /every task but a light run \|/);
  assert.match(read('policies/capabilities.md'), /## Mandatory on every task[^\n]*\n\n[^\n]*light run/);
  assert.match(bridgeContent, /run start --light --type/);
});

test('13: the copywriting install command installs the four skills, not the pack', () => {
  const registry = JSON.parse(read('registries/preferred-tools.json'));
  const installs = registry.tools.filter((entry) => /marketingskills/.test(entry.install ?? ''));
  assert.ok(installs.length >= 4);
  for (const entry of installs) assert.match(entry.install, /^`npx -y skills@[\d.]+ add coreyhaines31\/marketingskills#[0-9a-f]{40} --skill [a-z -]+`/, entry.id);
  assert.doesNotMatch(read('docs/REFERENCE.md'), /MIT; the whole pack, for the harnesses/);
});

test('the hook speaks the new refusals with the runnable CLI', async () => {
  const project = await mkdtemp(join(tmpdir(), 'light-run-'));
  await mkdir(join(project, '.git'));
  const cli = 'node "/rt/bin/llm-orchestrator.mjs"';
  let at = T0;
  const send = (payload, env = {}) => handleHook({ payload: { session_id: 'n', cwd: project, ...payload }, project, env, home: '/nonexistent-home', cli, now: (at += 1000) });
  const pre = (tool_name, tool_input, env) => send({ hook_event_name: 'PreToolUse', tool_name, tool_input }, env);
  const start = { command: `${cli} run start --light --type BUG_FIX` };
  await pre('Bash', start);
  await pre('Edit', { file_path: join(project, 'a.js') });
  const again = (await pre('Bash', start)).hookSpecificOutput.permissionDecisionReason;
  assert.match(again, /^Run not opened/);
  assert.ok(again.includes(`${cli} run start --type`), again);
  const soft = await pre('Bash', start, { LLM_ORCHESTRATOR_NO_ENFORCE: '1' });
  assert.ok(soft.hookSpecificOutput.additionalContext.includes(`${cli} run start --type`));
});

test('a refused light FEATURE, DEPLOY or INCIDENT says why and what to open', () => {
  for (const type of ['FEATURE', 'deploy', 'Incident']) {
    const refused = spawnSync(process.execPath, [join(root, 'bin', 'llm-orchestrator.mjs'), 'run', 'start', '--light', '--type', type], { encoding: 'utf8' });
    assert.equal(refused.status, 1, type);
    assert.match(refused.stderr, new RegExp(`has no light run.*run start --type ${type.toUpperCase()} --shards <n>`), type);
  }
});
