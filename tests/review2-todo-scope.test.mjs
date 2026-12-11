// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// RED-phase spec, review round 2, work items: the Stop block must belong to the session's own work (F2), its allowance must not
// be refilled by a read-only call (F3), and three nits (N2, N3; N1 is in tests/todo-cli.test.mjs, F5 in tests/todo-store.test.mjs).
//   F2  the block scopes to the session that owns the run (or did own work in this prompt), not to the project-wide run id
//   F3  a Read, a Grep or a `todo list` does not restore the todo allowance; a project change, a changed list or a new prompt does
//   N2  `run close` lists the handoffs made in THIS run, also of an item that an earlier run opened
//   N3  a real prompt gets the work-items nudge when items are open, also with no typed run open
// Everything goes through the real gate (`handleHook`) and the real CLI in a temporary project with its own state and home.
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { handleHook, MAX_STOP_CONTINUES } from '../lib/flow-gate.mjs';
import { skippableIds } from '../lib/tool-use.mjs';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const CLI = join(ROOT, 'bin', 'llm-orchestrator.mjs');
const T0 = Date.parse('2026-12-09T10:00:00Z');
const SKIPS = skippableIds().join(',');

const FIRST = 'investigate why the nightly export of the invoices is slow on large accounts';
/** A real second request: more than a confirmation, about something else. */
const NEW_REQUEST = 'please also add a CSV download button to the invoices page for the finance team';
const FINISHED = 'Done. All 300 tests pass.';

const said = (answer) => answer?.hookSpecificOutput?.additionalContext ?? '';
const refusal = (answer) => (answer?.hookSpecificOutput?.permissionDecision === 'deny' ? answer.hookSpecificOutput.permissionDecisionReason : null);
const blocked = (answer) => answer?.decision === 'block';
const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('LLM_ORCHESTRATOR_') && !name.startsWith('CLAUDE') && name !== 'XDG_STATE_HOME'));

/**
 * A temporary project. `send`/`prompt`/`shell`/`stop` go through `handleHook` (the clock moves 2 s per call); `cli` and `todo`
 * are real commands in the same session; `open` opens a typed run the way a session does: the hook sees `run start`, and the
 * command records it.
 */
async function bench(t) {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'review2-todo-')));
  t.after(() => rm(base, { recursive: true, force: true }));
  const project = join(base, 'project');
  const home = join(base, 'home');
  const state = join(base, 'state');
  for (const directory of [join(project, '.git'), home, state]) await mkdir(directory, { recursive: true });
  let at = T0;
  const hookEnv = { LLM_ORCHESTRATOR_STATE: state, LLM_ORCHESTRATOR_SKIP_TOOLS: SKIPS };
  const send = (payload, env = {}) => handleHook({ payload: { session_id: 's1', cwd: project, ...payload }, project, env: { ...hookEnv, ...env }, home, now: (at += 2000) });
  const cliEnv = { ...cleanEnv(), HOME: home, LLM_ORCHESTRATOR_STATE: state, LLM_ORCHESTRATOR_SESSION: 's1', CLAUDE_PROJECT_DIR: project };
  const b = {
    project, home, state, send,
    prompt: (text) => send({ hook_event_name: 'UserPromptSubmit', ...(text === undefined ? {} : { prompt: text }) }),
    shell: (command) => send({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command } }),
    read: () => send({ hook_event_name: 'PreToolUse', tool_name: 'Read', tool_input: { file_path: join(project, 'notes.txt') } }),
    stop: (message, extra = {}, env = {}) => send({ hook_event_name: 'Stop', last_assistant_message: message, ...extra }, env),
    /** The model changes something of its own in this prompt: a writing subagent starts (the own work the defer block needs). */
    change: () => send({ hook_event_name: 'SubagentStart', agent_id: 'a-change', agent_type: 'llm-orchestrator:backend-fixer' }),
    cli: (args) => spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', cwd: project, env: cliEnv }),
    todo: (...args) => {
      const result = spawnSync(process.execPath, [CLI, 'todo', ...args], { encoding: 'utf8', cwd: project, env: cliEnv });
      assert.equal(result.status, 0, `todo ${args.join(' ')}: ${result.stderr}`);
      return result;
    },
    file: join(project, '.orchestrator-run', 'todo.json'),
  };
  /** The entrypoint loaded, no run yet. */
  b.start = async (text = FIRST) => {
    await b.prompt(text);
    await send({ hook_event_name: 'PreToolUse', tool_name: 'Skill', tool_input: { skill: 'orchestrate-core' } });
  };
  /** A typed run, seen by the hook and recorded by the command. */
  b.open = async (text = FIRST) => {
    await b.start(text);
    await b.shell('llm-orchestrator run start --type INVESTIGATION --shards 1');
    const started = b.cli(['run', 'start', '--type', 'INVESTIGATION', '--shards', '1']);
    assert.equal(started.status, 0, started.stderr);
  };
  /** A finding or a task added through the CLI (ids run t1, t2, ... in order); the title is returned for the caller's matches. */
  b.finding = (title, ...extra) => { b.todo('add', '--kind', 'finding', '--source', 'discovery', '--title', title, ...extra); return title; };
  b.task = (title) => { b.todo('add', '--kind', 'task', '--title', title); return title; };
  /** Move an item to another run (or to none): the way an item of an earlier run reads. */
  b.retag = async (id, run) => {
    const data = JSON.parse(await readFile(b.file, 'utf8'));
    const item = data.items.find((entry) => entry.id === id);
    item.run_opened = run;
    delete item.session; // an item of another run is one no session claims: it follows the run id
    await writeFile(b.file, `${JSON.stringify(data, null, 2)}\n`);
  };
  b.history = async () => (await readFile(join(project, '.orchestrator-run', 'history.jsonl'), 'utf8').catch(() => '')).split('\n').filter(Boolean).map((line) => JSON.parse(line));
  return b;
}


/** Another session of the same project (its own session id, its own gate state), reaching the same todo.json. */
function otherSession(b, id = 's2') {
  let at = T0 + 3_600_000;
  const send = (payload) => handleHook({ payload: { session_id: id, cwd: b.project, ...payload }, project: b.project, env: { LLM_ORCHESTRATOR_STATE: b.state, LLM_ORCHESTRATOR_SKIP_TOOLS: SKIPS }, home: b.home, now: (at += 2000) });
  return {
    prompt: (text) => send({ hook_event_name: 'UserPromptSubmit', prompt: text }),
    stop: (message) => send({ hook_event_name: 'Stop', last_assistant_message: message }),
  };
}

/** The model changes a project file on the main thread: an Edit/Write pair (the answer to the call is returned: a refused write changes nothing). */
async function writeProjectFile(b, name = 'src/util.mjs') {
  const input = { file_path: join(b.project, name), content: 'export const x = 1;\n' };
  const answer = await b.send({ hook_event_name: 'PreToolUse', tool_name: 'Write', tool_input: input });
  await b.send({ hook_event_name: 'PostToolUse', tool_name: 'Write', tool_input: input });
  return answer;
}

const PLAIN_QUESTION = 'what does the export function of the nightly job return?';
const PLAIN_ANSWER = 'It returns a stream of CSV rows.';

// ------------------------------------------------------------------ F2: the Stop block belongs to the session that owns the work

test('F2a: an item a session added with no run open does not block ANOTHER session of the project that only answers a question', async (t) => {
  const b = await bench(t);
  await b.start();
  b.finding('left over from the first session');
  const second = otherSession(b);
  await second.prompt(PLAIN_QUESTION);
  const answer = await second.stop(PLAIN_ANSWER);
  assert.equal(blocked(answer), false, `the second session did none of that work: ${answer?.reason ?? ''}`);
});

test('F2a: an item of the first session\'s open typed run does not block another session that owns no run and did no work', async (t) => {
  const b = await bench(t);
  await b.open();
  b.finding('the cache never expires');
  assert.equal(blocked(await b.stop(FINISHED)), true, 'control: the session that owns the run is blocked');
  const second = otherSession(b);
  await second.prompt(PLAIN_QUESTION);
  const answer = await second.stop(PLAIN_ANSWER);
  assert.equal(blocked(answer), false, `the second session owns no run: ${answer?.reason ?? ''}`);
});

test('F2a control: the session that owns the open run still gets the block for its open item, and the other session\'s plain answer in between does not spend its allowance', async (t) => {
  const b = await bench(t);
  await b.open();
  b.finding('the cache never expires');
  const second = otherSession(b);
  await second.prompt(PLAIN_QUESTION);
  await second.stop(PLAIN_ANSWER);
  const own = await b.stop(FINISHED);
  assert.equal(blocked(own), true);
  assert.match(own.reason, /the cache never expires/);
});

// ------------------------------------------------------------------ F2b: a trivial run closed by the gate leaves no blocking item behind

test('F2b: an item opened in a trivial run that the gate closed at the turn end does not block the next prompt\'s read-only answer', async (t) => {
  const b = await bench(t);
  await b.start();
  await b.shell('llm-orchestrator run start --trivial "one line"');
  const started = b.cli(['run', 'start', '--trivial', 'one line']);
  assert.equal(started.status, 0, started.stderr);
  b.finding('a gap seen while fixing the one line');
  assert.equal(blocked(await b.stop(FINISHED)), true, 'control: the turn of the trivial run itself is blocked on its open item');
  await b.prompt(PLAIN_QUESTION);
  const answer = await b.stop(PLAIN_ANSWER);
  assert.equal(blocked(answer), false, `the trivial run is closed and this prompt did no work: ${answer?.reason ?? ''}`);
});

test('F2b: the same holds for a light run the gate closed at the next prompt', async (t) => {
  const b = await bench(t);
  await b.start();
  await b.shell('llm-orchestrator run start --light --type BUG_FIX');
  const started = b.cli(['run', 'start', '--light', '--type', 'BUG_FIX']);
  assert.equal(started.status, 0, started.stderr);
  b.finding('a gap seen while making the small change');
  await b.prompt(PLAIN_QUESTION);
  const answer = await b.stop(PLAIN_ANSWER);
  assert.equal(blocked(answer), false, `the light run is closed and this prompt did no work: ${answer?.reason ?? ''}`);
});

test('F2b control (review round 4): after the trivial run is gone, the session\'s own open item still holds the next typed run\'s close until it is done, and it is not lost from the list', async (t) => {
  const b = await bench(t);
  await b.start();
  await b.shell('llm-orchestrator run start --trivial "one line"');
  assert.equal(b.cli(['run', 'start', '--trivial', 'one line']).status, 0);
  b.finding('a gap seen while fixing the one line');
  await b.stop(FINISHED);
  await b.prompt(NEW_REQUEST);
  await b.shell('llm-orchestrator run start --type INVESTIGATION --shards 1');
  assert.equal(b.cli(['run', 'start', '--type', 'INVESTIGATION', '--shards', '1']).status, 0);
  // Rewritten by review round 4: an item belongs to the session that added it, whatever run it was opened in ("nothing stays unfinished").
  const closing = refusal(await b.shell('llm-orchestrator run close'));
  assert.ok(closing, 'the session\'s own item of the closed trivial run holds this run\'s close');
  assert.match(closing, /a gap seen while fixing the one line/);
  assert.match(b.todo('list').stdout, /a gap seen while fixing the one line/, 'still on the list: it is not silently dropped');
  b.todo('done', 't1', '--evidence', 'checked');
  assert.equal(refusal(await b.shell('llm-orchestrator run close')), null, 'the item is done: the run closes');
  assert.match(b.todo('list', '--all').stdout, /a gap seen while fixing the one line/, 'a finished item stays on the list');
});

// ------------------------------------------------------------------ F2c: a todo block needs the session's own run or own work

test('F2c: a session with no run open and no own work in this prompt is not blocked by an item that has no run, whoever added it', async (t) => {
  const b = await bench(t);
  await b.start();
  b.finding('noticed with no run open');
  // The same session, a new prompt that is only a question: no run, and nothing changed in this prompt.
  await b.prompt(PLAIN_QUESTION);
  const answer = await b.stop(PLAIN_ANSWER);
  assert.equal(blocked(answer), false, `no run and no own work: ${answer?.reason ?? ''}`);
});

// ------------------------------------------------------------------ F3: a read-only call does not refill the allowance

test('F3: after the allowance is spent, a Read does not restore it: Stop, Stop, Stop (allowed), Read, Stop is not blocked', async (t) => {
  assert.equal(MAX_STOP_CONTINUES, 2);
  const b = await bench(t);
  await b.open();
  b.finding('the cache never expires');
  assert.deepEqual([await b.stop(FINISHED), await b.stop(FINISHED), await b.stop(FINISHED)].map(blocked), [true, true, false]);
  await b.read();
  const again = await b.stop(FINISHED);
  assert.equal(blocked(again), false, `a Read is no work on the item: ${again?.reason ?? ''}`);
});

test('F3: the loop [stop, read, stop, read, ...] gives at most MAX_STOP_CONTINUES blocks in a prompt', async (t) => {
  const b = await bench(t);
  await b.open();
  b.finding('the cache never expires');
  let blocks = 0;
  for (let index = 0; index < 8; index += 1) {
    if (blocked(await b.stop(FINISHED))) blocks += 1;
    await b.read();
  }
  assert.ok(blocks <= MAX_STOP_CONTINUES, `blocked ${blocks} times in one prompt; at most ${MAX_STOP_CONTINUES}`);
});

test('F3: a `todo list` through the shell is a read too: it does not restore the allowance', async (t) => {
  const b = await bench(t);
  await b.open();
  b.finding('the cache never expires');
  await b.stop(FINISHED);
  await b.stop(FINISHED);
  assert.equal(blocked(await b.stop(FINISHED)), false, 'control: spent');
  await b.shell('llm-orchestrator todo list');
  assert.equal(blocked(await b.stop(FINISHED)), false);
});

test('F3: a change to a project file restores the allowance (the model worked on it)', async (t) => {
  const b = await bench(t);
  await b.open();
  b.finding('the cache never expires');
  await b.stop(FINISHED);
  await b.stop(FINISHED);
  assert.equal(blocked(await b.stop(FINISHED)), false, 'control: spent');
  const written = await writeProjectFile(b);
  assert.equal(refusal(written), null, `the write itself is allowed: ${refusal(written)}`);
  const again = await b.stop(FINISHED);
  assert.equal(blocked(again), true, 'work on the project restores it');
  assert.match(again.reason, /the cache never expires/);
});

test('F3: a changed list (a new open item) restores the allowance even with no tool call in between', async (t) => {
  const b = await bench(t);
  await b.open();
  b.finding('the cache never expires');
  await b.stop(FINISHED);
  await b.stop(FINISHED);
  assert.equal(blocked(await b.stop(FINISHED)), false, 'control: spent');
  b.finding('the retry loop has no cap');
  const again = await b.stop(FINISHED);
  assert.equal(blocked(again), true, 'a changed list is news');
  assert.match(again.reason, /the retry loop has no cap/);
});

test('F3 control: a new prompt restores the allowance (as it does today)', async (t) => {
  const b = await bench(t);
  await b.open();
  b.finding('the cache never expires');
  await b.stop(FINISHED);
  await b.stop(FINISHED);
  assert.equal(blocked(await b.stop(FINISHED)), false, 'spent');
  await b.prompt(NEW_REQUEST);
  assert.equal(blocked(await b.stop(FINISHED)), true, 'a new prompt gets a new allowance');
});

// ------------------------------------------------------------------ N2: the close answer lists the handoffs made in this run

test('N2: `run close` lists a follow-up an EARLIER run opened that this run handed off (open in the list, handed off now)', async (t) => {
  const b = await bench(t);
  await b.open();
  b.finding('opened by an earlier run, still open');
  await b.retag('t1', 'run-of-another-session');
  b.todo('handoff', 't1', '--owner', 'user', '--reason', 'the user asks the vendor for the fix, handed off again here');
  const closed = b.cli(['run', 'close']);
  assert.equal(closed.status, 0, closed.stderr);
  assert.match(closed.stdout, /opened by an earlier run, still open/, 'the handoff made in this run is reported');
  assert.match(closed.stdout, /handed off/i);
});

test('N2: `run close` lists a follow-up that an earlier run had handed off and this run handed off AGAIN with a new reason', async (t) => {
  const b = await bench(t);
  b.finding('handed off before and again now');
  b.todo('handoff', 't1', '--owner', 'user', '--reason', 'the user creates a new npm token');
  await b.open();
  b.todo('handoff', 't1', '--owner', 'user', '--reason', 'the user creates a new npm token and adds it to their config');
  const closed = b.cli(['run', 'close']);
  assert.equal(closed.status, 0, closed.stderr);
  assert.match(closed.stdout, /handed off before and again now/);
});

test('N2 control: a follow-up an earlier run handed to the user and this run did not touch is still listed as NOT done', async (t) => {
  const b = await bench(t);
  b.finding('left alone by this run');
  b.todo('handoff', 't1', '--owner', 'user', '--reason', 'the user publishes the package');
  await b.open();
  const closed = b.cli(['run', 'close']);
  assert.equal(closed.status, 0, closed.stderr);
  // "No hand-off at all", a deliberate change of this test: what waits on the user is listed at every close until it is done.
  assert.match(closed.stdout, /^NOT done[^\n]*\n- t1 "left alone by this run": handed off to the user: the user publishes the package$/m);
});

// ------------------------------------------------------------------ N3: the intake nudge does not need a typed run

test('N3: a real prompt with an open item and NO typed run open still gets the work-items nudge, naming the item and `todo add`', async (t) => {
  const b = await bench(t);
  await b.start();
  b.finding('the export retries forever on a locked file');
  const note = said(await b.prompt(NEW_REQUEST));
  assert.match(note, /the export retries forever on a locked file/);
  assert.match(note, /todo add/);
});

test('N3: with no typed run open an item handed off earlier also triggers the nudge', async (t) => {
  const b = await bench(t);
  await b.start();
  b.finding('the export retries forever on a locked file');
  b.todo('handoff', 't1', '--owner', 'user', '--reason', 'the user changes the lock setting in their own config');
  const note = said(await b.prompt(NEW_REQUEST));
  assert.match(note, /the export retries forever on a locked file/);
  assert.match(note, /handed off/i);
});

test('N3 control: with no typed run open a bare confirmation gets no nudge, and neither does a prompt when no item is open', async (t) => {
  const b = await bench(t);
  await b.start();
  assert.doesNotMatch(said(await b.prompt(NEW_REQUEST)), /todo add/, 'no item is open');
  b.finding('the export retries forever on a locked file');
  for (const text of ['yes', 'continue']) assert.doesNotMatch(said(await b.prompt(text)), /todo add/, text);
});
