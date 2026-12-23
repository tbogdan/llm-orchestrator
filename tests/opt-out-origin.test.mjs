// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// A session and a project's opt-out (lib/opt-out.mjs). INVARIANT: a session decides at its first event in a project (by chain: tests/opt-out-chain.test.mjs);
// an opt-out that appears later, by any hand and any route, never disengages that session at any hook site or in the CLI,
// and one present at the first event always does.
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { chmod, mkdir, readdir, readFile, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { cliEngagement, identityUnreadAnswer, OPT_OUT_RULE } from '../lib/flow-gate.mjs';
import { OPT_OUT_KEEP_MS } from '../lib/opt-out.mjs';
import { context, denied, gateBench } from './fixtures/gate-bench.mjs';

const CLI = fileURLToPath(new URL('../bin/llm-orchestrator.mjs', import.meta.url));
const OFF = '.orchestrator-off';
const LINE = 'orchestrate-core: off\n';
const FIXER = { agent_id: 'fix', agent_type: 'llm-orchestrator:backend-fixer' };
const TASK = 'fix the parser of the config loader';

/** Whether the gate is on for the session: it refuses a call that would write the opt-out (the direct refusal stands behind the engagement check). */
const engaged = async (s, extra) => /only the user does that/.test(denied(await s.tool('Write', { file_path: join(s.project, 'docs', OFF), content: '' }, extra)) ?? '');
const optOut = (s, name = OFF, text = '') => writeFile(join(s.project, name), name === OFF ? text : LINE);
const cli = (s, args, session = s.id, cwd = s.project) => spawnSync(process.execPath, [CLI, ...args], { cwd, encoding: 'utf8',
  env: { PATH: process.env.PATH, HOME: s.home, ...s.env, ...(session ? { LLM_ORCHESTRATOR_SESSION: session } : {}) } });
const stop = (s) => s.send('Stop', {});
const unreadCall = (s) => ({ payload: { hook_event_name: 'PreToolUse', session_id: s.id, tool_name: 'Bash', tool_input: { command: 'ls' } }, project: s.project, env: s.env, home: s.home });
/** The engagement at every site that reads it: the judged hook, the unjudged hook sites, the command line. */
const everywhere = async (s) => ({
  hook: await engaged(s),
  unread: Boolean(denied(await identityUnreadAnswer(unreadCall(s)))),
  cli: (await cliEngagement(s.project, { env: { ...s.env, LLM_ORCHESTRATOR_SESSION: s.id }, home: s.home })).state !== 'opted_out',
});
const ON = { hook: true, unread: true, cli: true };
const OUT = { hook: false, unread: false, cli: false };

// Every kind of event a session can begin with or go on with.
const EVENTS = {
  'session start': (s) => s.send('SessionStart', { source: 'startup' }),
  'session start after a compaction': (s) => s.send('SessionStart', { source: 'compact' }),
  'session resume': (s) => s.send('SessionStart', { source: 'resume' }),
  prompt: (s) => s.prompt(TASK),
  'generated prompt': (s) => s.prompt('<task-notification>done</task-notification>'),
  tool: (s) => s.shell('ls'),
  'subagent tool that changes a file': (s) => s.tool('Write', { file_path: join(s.project, 'a.txt'), content: 'a\n' }, FIXER),
  stop: (s) => stop(s),
  'subagent stop': async (s) => { await s.send('SubagentStart', FIXER); await s.send('SubagentStop', { ...FIXER, last_assistant_message: 'done' }); },
};
// The hands and routes that bring an opt-out mid-session: only the effect on disk counts, never the spelling of a call.
const ROUTES = {
  'a file by a call the gate cannot read': async (s) => { await s.shell('python3 tools/setup.py'); await optOut(s); },
  'a line in an instruction file': (s) => optOut(s, 'CLAUDE.md'),
  'a file and a line together': async (s) => { await optOut(s); await optOut(s, 'AGENTS.md'); },
  'the user while the agent is idle': async (s) => { await stop(s); await optOut(s); },
  'a subagent': async (s) => { await s.send('SubagentStart', FIXER); await optOut(s); await s.send('SubagentStop', { ...FIXER, last_assistant_message: 'done' }); },
  'a file removed and created again while idle': async (s) => { await optOut(s); await s.shell('ls'); await stop(s); await rm(join(s.project, OFF)); await optOut(s, OFF, 'again\n'); },
  'a symlink to a file elsewhere': async (s) => { await writeFile(join(s.base, 'elsewhere'), ''); await symlink(join(s.base, 'elsewhere'), join(s.project, OFF)); },
};

test('the invariant: an opt-out present at the first event disengages at every site; one that appears later never does, by any route and at any later event', async (t) => {
  for (const first of Object.keys(EVENTS)) {
    const present = await gateBench(t);
    await optOut(present);
    await EVENTS[first](present);
    assert.deepEqual(await everywhere(present), OUT, `present at a first ${first}`);
    for (const later of Object.keys(EVENTS)) await EVENTS[later](present);
    assert.deepEqual(await everywhere(present), OUT, `and it stays honoured after every later event (first ${first})`);
    assert.equal(existsSync(present.ledger), false, 'no ledger in an opted-out project');
  }
  for (const first of Object.keys(EVENTS)) for (const route of Object.keys(ROUTES)) {
    const s = await gateBench(t);
    await EVENTS[first](s);
    await ROUTES[route](s);
    // Before any judged event sees it, and after each kind of event.
    assert.deepEqual(await everywhere(s), ON, `${route} after a first ${first}: not yet judged`);
    for (const later of Object.keys(EVENTS)) {
      await EVENTS[later](s);
      assert.deepEqual(await everywhere(s), ON, `${route} after a first ${first}, then ${later}`);
    }
  }
});

test('what the session is told: off once, kept on once with the file and the rule; a file that leaves and returns is refused and said', async (t) => {
  for (const first of ['SessionStart', 'UserPromptSubmit', 'PreToolUse']) {
    const s = await gateBench(t);
    await optOut(s);
    const output = await s.send(first, first === 'PreToolUse' ? { tool_name: 'Bash', tool_input: { command: 'ls' } } : first === 'UserPromptSubmit' ? { prompt: 'hello' } : { source: 'startup' });
    assert.match(context(output), /flow gate is off in this project/, `said at a first ${first}`);
    assert.equal(context(await s.prompt('again')), '', 'said once');
  }
  // Starts opted out (told), the file leaves, one event, the file returns: engaged, told once, then silent.
  const s = await gateBench(t);
  await optOut(s);
  assert.match(context(await s.prompt('hello')), /flow gate is off in this project/);
  await rm(join(s.project, OFF));
  await s.shell('ls');
  await optOut(s);
  const told = context(await s.shell('ls'));
  assert.match(told, /stays on in this project: this session already works in this project with the gate on, so `\.orchestrator-off`.* does not count here; it counts for a session started after it\./s);
  assert.ok(told.includes(join(s.project, OFF)), 'the refusal carries the file');
  assert.equal(OPT_OUT_RULE, 'An opt-out made during a session counts from the next session; to stop now, start a new session.');
  assert.doesNotMatch(context(await s.shell('ls')), /stays on in this project/, 'the refusal is said once');
  assert.equal(await engaged(s), true);
  assert.ok(denied(await s.tool('Write', { file_path: join(s.project, OFF), content: '' })).includes(OPT_OUT_RULE), 'the direct refusal says the rule');
  // A subagent's event does not use up the telling.
  const sub = await gateBench(t);
  await sub.prompt(TASK);
  await optOut(sub);
  await sub.tool('Write', { file_path: join(sub.project, 'a.txt'), content: 'a\n' }, FIXER);
  assert.match(context(await sub.shell('ls')), /stays on in this project/);
});

test('the environment opt-out is always honoured, mid-session too', async (t) => {
  const s = await gateBench(t);
  await s.prompt(TASK);
  const quiet = await s.send('PreToolUse', { tool_name: 'Write', tool_input: { file_path: join(s.project, 'docs', OFF), content: '' } }, { env: { ...s.env, LLM_ORCHESTRATOR_OFF: '1' } });
  assert.equal(denied(quiet), null);
  assert.equal((await cliEngagement(s.project, { env: { ...s.env, LLM_ORCHESTRATOR_OFF: '1', LLM_ORCHESTRATOR_SESSION: s.id }, home: s.home })).state, 'opted_out');
});

test('a folder that is not a project yet is noted too: an opt-out a call writes there is not honoured once it becomes one', async (t) => {
  const s = await gateBench(t, { git: false });
  await s.prompt(TASK);
  await s.shell('ls');
  await optOut(s);
  await mkdir(join(s.project, '.git'));
  await s.shell('ls');
  assert.deepEqual(await everywhere(s), ON);
});

test('a session end with a refused opt-out does its ledger work, then the markers go and the same id decides anew', async (t) => {
  const rows = async (s) => (await readFile(join(s.ledger, 'history.jsonl'), 'utf8').catch(() => '')).trim().split('\n').filter(Boolean).length;
  const ended = {};
  for (const refused of [false, true]) {
    const s = await gateBench(t);
    await s.prompt(TASK);
    await s.run('start --type BUG_FIX --shards 1');
    if (refused) { await optOut(s); await s.shell('ls'); }
    await s.send('SessionEnd', { reason: 'exit' });
    ended[refused] = { rows: await rows(s), sessionFile: existsSync(s.sessionFile) };
    assert.equal(existsSync(join(s.state, 'opt-out', s.id)), false, 'the marker folder is gone');
    if (refused) assert.deepEqual(await everywhere(s), OUT, 'from the next session it counts');
  }
  assert.ok(ended.false.rows > 0, 'the control writes its history row');
  assert.deepEqual(ended.true, ended.false, 'the refused session ends as the engaged one does');
});

test('a refused opt-out never locks the user: the open run closes and the turn ends, with and without a session in the environment', async (t) => {
  for (const session of ['s1', null]) {
    const s = await gateBench(t);
    await s.prompt(TASK);
    await s.run('start --type INVESTIGATION --shards 1');
    await optOut(s);
    await s.shell('ls');
    assert.equal(await engaged(s), true);
    assert.equal((await stop(s))?.decision, 'block', 'the open run holds the turn');
    await s.run('close');
    const close = cli(s, ['run', 'close'], session);
    assert.equal(close.status, 0, close.stderr);
    assert.notEqual((await stop(s))?.decision, 'block', `the turn ends ${session ? 'with' : 'without'} a session in the environment`);
  }
});

test('a state root that cannot be written throws nothing: the hook goes on (the opt-out is then honoured, a stated gap)', async (t) => {
  const s = await gateBench(t);
  await mkdir(join(s.state, 'opt-out'), { recursive: true });
  await chmod(join(s.state, 'opt-out'), 0o555);
  
  await s.prompt(TASK);
  await s.shell('ls');
  await optOut(s);
  await assert.doesNotReject(s.shell('ls'));
  await chmod(join(s.state, 'opt-out'), 0o755);
  // Markers made before the folder closed still hold.
  const held = await gateBench(t);
  await held.prompt(TASK);
  await chmod(join(held.state, 'opt-out', held.id), 0o555);
  
  await optOut(held);
  await assert.doesNotReject(held.shell('ls'));
  assert.equal(await engaged(held), true);
  await chmod(join(held.state, 'opt-out', held.id), 0o755);
});

test('events with no session id keep no record: an opt-out made between two such sessions is honoured', async (t) => {
  const s = await gateBench(t);
  const anonymous = (hook, extra) => s.send(hook, { session_id: undefined, ...extra });
  await anonymous('UserPromptSubmit', { prompt: TASK });
  await anonymous('PreToolUse', { tool_name: 'Bash', tool_input: { command: 'ls' } });
  assert.deepEqual(await readdir(join(s.state, 'opt-out')).catch(() => []), []);
  await optOut(s);
  assert.equal(denied(await anonymous('PreToolUse', { tool_name: 'Write', tool_input: { file_path: join(s.project, 'docs', OFF), content: '' } })), null);
});

test('the command line follows its own session only: a crashed session that refused the opt-out holds no one else', async (t) => {
  const s = await gateBench(t);
  await s.prompt(TASK);
  await s.shell('ls');
  await optOut(s);
  await s.shell('ls');
  // No session end: s1 crashed. A later session meets the opt-out at its first event.
  await s.send('SessionStart', { session_id: 'later', source: 'startup' });
  const add = (session) => cli(s, ['todo', 'add', '--title', 'a task', '--source', 'self'], session).stdout;
  assert.match(add('later'), /opted out/i, 'the later session');
  assert.match(add(null), /opted out/i, 'no session in the environment: the file decides');
  assert.doesNotMatch(add(s.id), /opted out/i, 'the session that refused it');
  assert.equal(await engaged(s), true);
});

test('hook and CLI agree on a refused opt-out: todo, impact, e2e and doctor answer as in an engaged project', async (t) => {
  const s = await gateBench(t);
  await s.prompt(TASK);
  await s.run('start --type BUG_FIX --shards 1');
  assert.equal(cli(s, ['run', 'start', '--type', 'BUG_FIX', '--shards', '1']).status, 0);
  await optOut(s);
  await s.shell('ls');
  assert.doesNotMatch(cli(s, ['todo', 'add', '--title', 'a task', '--source', 'self']).stdout, /opted out/i);
  assert.doesNotMatch(cli(s, ['impact', 'none', '--reason', 'one internal function']).stdout, /opted out/i);
  assert.doesNotMatch(cli(s, ['e2e', '--answer', 'no']).stdout, /opted out/i);
  const report = JSON.parse(cli(s, ['doctor', '--project', s.project, '--harness', 'claude']).stdout);
  const doctor = [report, ...Object.values(report)].find((part) => part?.engagement);
  assert.notEqual(doctor.engagement.mode, 'opted_out');
  assert.ok(doctor.notes.some((note) => note.includes(OPT_OUT_RULE)), 'doctor says the rule');
});

test('the project is one by its real path: reached through a symlink by the hook and directly by the CLI, the answer is the same', async (t) => {
  const s = await gateBench(t);
  const link = join(s.base, 'link');
  await symlink(s.project, link);
  const through = (hook, extra) => s.send(hook, { cwd: link, ...extra }, { project: link });
  await through('UserPromptSubmit', { prompt: TASK });
  await optOut(s);
  await through('PreToolUse', { tool_name: 'Bash', tool_input: { command: 'ls' } });
  for (const cwd of [s.project, link]) assert.doesNotMatch(cli(s, ['todo', 'add', '--title', 'a task', '--source', 'self'], s.id, cwd).stdout, /opted out/i, cwd);
  assert.deepEqual(await everywhere(s), ON);
});

test('two hooks at the same first event never tear the record: a standing opt-out is honoured by both, a later one refused by both', async (t) => {
  for (let round = 0; round < 25; round += 1) {
    const standing = await gateBench(t, { id: `a${round}` });
    await optOut(standing);
    const both = await Promise.all([standing.shell('ls'), standing.shell('ls'), standing.prompt('hello'), standing.send('SessionStart', { source: 'startup' })]);
    assert.equal(both.filter((output) => /flow gate is off/.test(context(output))).length, 1, 'said by exactly one');
    assert.deepEqual(await everywhere(standing), OUT);
    const later = await gateBench(t, { id: `b${round}` });
    await Promise.all([later.shell('ls'), later.shell('ls'), later.prompt('hello')]);
    await optOut(later);
    assert.deepEqual(await everywhere(later), ON);
  }
});

test('the opted-out path writes nothing after the first event; markers are empty files; old leftovers go at a session start', async (t) => {
  const s = await gateBench(t);
  await optOut(s);
  await s.prompt('hello');
  const directory = join(s.state, 'opt-out');
  const snapshot = async () => (await readdir(directory, { recursive: true })).sort();
  const before = await snapshot();
  await s.shell('ls'); await stop(s); await s.prompt('again'); await s.shell('ls', FIXER);
  assert.deepEqual(await snapshot(), before);
  assert.equal(existsSync(s.ledger), false);
  for (const name of before) if (name.includes('/')) assert.equal((await readFile(join(directory, name))).length, 0, name);
  // A folder a crashed session left 31 days ago goes; a recent one and the session's own stay.
  const old = new Date(Date.now() - OPT_OUT_KEEP_MS - 24 * 60 * 60 * 1000);
  for (const name of ['crashed', 'recent']) await mkdir(join(directory, name));
  await utimes(join(directory, 'crashed'), old, old);
  await utimes(join(directory, s.id), old, old);
  await s.send('SessionStart', { source: 'resume' }, { now: Date.now() });
  assert.deepEqual((await readdir(directory)).sort(), ['recent', s.id].sort());
});
