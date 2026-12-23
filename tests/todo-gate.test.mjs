// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// RED phase of the work-items gate (design: "Gate behaviour", "Skill text" and "Tests" of the work-items spec). The store and
// the `todo` CLI exist (tests/todo-store.test.mjs, tests/todo-cli.test.mjs); this file pins what the gate and the other
// commands do with the list:
//   1. intake    a real prompt while items are open (or handed off) gets one work-items nudge; a bare confirmation does not
//   2. close     `run close` is refused while an item opened in this run is still open, every time; handoffs are printed
//   3. stop      a turn end with open items of the run is blocked, bounded, with its own counter, off by env
//   4. run start the brief lists the follow-ups handed off by earlier runs
//   5. review    `review record` refuses an APPROVE with findings and the review dispatch makes any finding a BLOCK
//   6. ledger    the history row carries the counts of the run's items and the Stop blocks sent
//   7. text      SKILL.md, protocol.md, policies/execution.md, docs/REFERENCE.md and README.md state the rules
// Everything goes through the real gate (`handleHook`) and the real CLI in a temporary project with its own state and home.
// The gate decides on what the CLI wrote: the open run is the `run start` the hook saw AND the one the CLI recorded.
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import * as gate from '../lib/flow-gate.mjs';
import { handleHook, MAX_STOP_CONTINUES } from '../lib/flow-gate.mjs';
import { HOLD_RULES, MINOR_LIFT_RULE } from '../lib/review-state.mjs';
import { REVIEW_FIX_ROUND_RULE } from '../lib/review-tokens.mjs';
import { skippableIds } from '../lib/tool-use.mjs';
import { fixture, linesWith } from './dispatch-fixture.mjs';
import { validate } from './schema-validator.mjs';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const CLI = join(ROOT, 'bin', 'llm-orchestrator.mjs');
const LEDGER_SCHEMA = JSON.parse(await readFile(join(ROOT, 'schemas', 'flow-ledger.schema.json'), 'utf8'));
const T0 = Date.parse('2026-12-09T10:00:00Z');
const SKIPS = skippableIds().join(',');

const FIRST = 'investigate why the nightly export of the invoices is slow on large accounts';
/** A real second request: more than a confirmation, about something else. */
const NEW_REQUEST = 'please also add a CSV download button to the invoices page for the finance team';
const WORK_LIST_RULE = 'each finding goes on the work list as a review finding and is settled there in the same run with its check, none goes to a later round';
const FINISHED = 'Done. All 300 tests pass.';
const OFFER = 'Two defects remain: the cache never expires and the retry loop has no cap. Want me to fix them now?';
const CONTINUES = "Fixed the parser. Next, I'll update the README.";

const said = (answer) => answer?.hookSpecificOutput?.additionalContext ?? '';
const refusal = (answer) => (answer?.hookSpecificOutput?.permissionDecision === 'deny' ? answer.hookSpecificOutput.permissionDecisionReason : null);
const blocked = (answer) => answer?.decision === 'block';
const times = (text, word) => text.split(word).length - 1;
const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('LLM_ORCHESTRATOR_') && !name.startsWith('CLAUDE') && name !== 'XDG_STATE_HOME'));

/**
 * A temporary project. `send`/`prompt`/`shell`/`stop` go through `handleHook` (the clock moves 2 s per call); `cli` and `todo`
 * are real commands in the same session; `open` opens a typed run the way a session does: the hook sees `run start`, and the
 * command records it.
 */
async function bench(t) {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'todo-gate-')));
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

// ------------------------------------------------------------------ 1. intake: one nudge per real prompt while work is open

test('intake: a new request while an item is open gets a nudge with the item\'s title, `todo add`, `--impact`, "assess" and "open items"', async (t) => {
  const b = await bench(t);
  await b.open();
  b.task('speed up the nightly invoice export');
  const note = said(await b.prompt(NEW_REQUEST));
  assert.match(note, /speed up the nightly invoice export/, 'the open item is named');
  assert.match(note, /todo add/);
  assert.match(note, /--impact/);
  assert.match(note, /assess/i);
  assert.match(note, /open items/i);
});

test('intake: the nudge is one per prompt: the open item\'s title is said once', async (t) => {
  const b = await bench(t);
  await b.open();
  b.task('speed up the nightly invoice export');
  const note = said(await b.prompt(NEW_REQUEST));
  assert.equal(times(note, 'speed up the nightly invoice export'), 1, note);
});

test('intake: a second real prompt gets the nudge again (it is not once per run)', async (t) => {
  const b = await bench(t);
  await b.open();
  b.task('speed up the nightly invoice export');
  assert.match(said(await b.prompt(NEW_REQUEST)), /todo add/, 'the first prompt');
  assert.match(said(await b.prompt('and the same download should work for the credit notes page too')), /todo add/, 'the second prompt');
});

test('intake: a bare confirmation ("yes", "continue") gets no work-items nudge, while a real request after it does', async (t) => {
  const b = await bench(t);
  await b.open();
  b.task('speed up the nightly invoice export');
  assert.match(said(await b.prompt(NEW_REQUEST)), /todo add/, 'a real request is nudged');
  for (const text of ['yes', 'continue']) {
    const note = said(await b.prompt(text));
    assert.doesNotMatch(note, /todo add/, `"${text}"`);
    assert.doesNotMatch(note, /speed up the nightly invoice export/, `"${text}"`);
  }
});

test('intake: with no open and no handed-off item there is no work-items nudge (an item finished before the prompt does not count)', async (t) => {
  const b = await bench(t);
  await b.open();
  b.task('speed up the nightly invoice export');
  assert.match(said(await b.prompt(NEW_REQUEST)), /speed up the nightly invoice export/, 'while it is open');
  b.todo('done', 't1', '--evidence', 'the export test passes on a 50k-row account');
  const note = said(await b.prompt('please also add a PDF download button to the credit notes page'));
  assert.doesNotMatch(note, /todo add/);
  assert.doesNotMatch(note, /speed up the nightly invoice export/);
});

test('intake: an item handed off by an earlier run triggers the nudge, and the text says "handed off"', async (t) => {
  const b = await bench(t);
  b.finding('the export retries forever on a locked file');
  b.todo('handoff', 't1', '--owner', 'user', '--reason', 'the user changes the lock setting in their own config');
  await b.open();
  const note = said(await b.prompt(NEW_REQUEST));
  assert.match(note, /the export retries forever on a locked file/, 'the handed-off item is named');
  assert.match(note, /handed off/i);
  assert.match(note, /todo add/);
});

// ------------------------------------------------------------------ 2. close: refused while an item of this run is open

test('close: `run close` is refused while an item opened in this run is open; the refusal names its title and todo done, todo drop and todo handoff', async (t) => {
  const b = await bench(t);
  await b.open();
  b.finding('the cache never expires');
  const reason = refusal(await b.shell('llm-orchestrator run close'));
  assert.ok(reason, 'the close must be refused while the item is open');
  assert.match(reason, /the cache never expires/);
  assert.match(reason, /todo done/);
  assert.match(reason, /todo drop/);
  assert.match(reason, /todo handoff/);
});

test('close: the refusal says a gap, issue or bug seen on the way is added as a finding', async (t) => {
  const b = await bench(t);
  await b.open();
  b.finding('the cache never expires');
  const reason = refusal(await b.shell('llm-orchestrator run close')) ?? '';
  assert.match(reason, /on the way/i);
  assert.match(reason, /\bgap\b/i);
  assert.match(reason, /\bbug\b/i);
  assert.match(reason, /finding/i);
});

test('close: the refusal lists at most five titles and sums up the rest as "and N more"', async (t) => {
  const b = await bench(t);
  await b.open();
  const titles = ['one', 'two', 'three', 'four', 'five', 'six', 'seven'].map((word) => b.finding(`pending-${word}-item`));
  const reason = refusal(await b.shell('llm-orchestrator run close')) ?? '';
  assert.notEqual(reason, '', 'the close must be refused');
  for (const title of titles.slice(0, 5)) assert.ok(reason.includes(title), `${title} is listed: ${reason}`);
  for (const title of titles.slice(5)) assert.ok(!reason.includes(title), `${title} is summed up, not listed`);
  assert.match(reason, /and 2 more/);
});

test('close: the refusal is not the asked-once bounce: a second `run close` is refused again, and a third', async (t) => {
  const b = await bench(t);
  await b.open();
  b.finding('the cache never expires');
  for (const attempt of [1, 2, 3]) assert.match(refusal(await b.shell('llm-orchestrator run close')) ?? '', /the cache never expires/, `close ${attempt}`);
});

for (const [how, resolve] of [
  ['done with evidence', (b) => b.todo('done', 't1', '--evidence', 'the cache test passes after the fix')],
  ['dropped with a reason', (b) => b.todo('drop', 't1', '--reason', 'the cache is never read in this path')],
  ['handed off (a finding) with a reason', (b) => b.todo('handoff', 't1', '--owner', 'user', '--reason', 'the user runs the schema change on their own database')],
]) {
  test(`close: the item ${how}: the close was refused while it was open, and goes through after`, async (t) => {
    const b = await bench(t);
    await b.open();
    b.finding('the cache never expires');
    assert.ok(refusal(await b.shell('llm-orchestrator run close')), 'refused while open');
    resolve(b);
    assert.equal(refusal(await b.shell('llm-orchestrator run close')), null, 'goes through once the item is settled');
  });
}

test('close: the refusal names only the open items of this run, not done, dropped, handed-off or other-run ones', async (t) => {
  const b = await bench(t);
  await b.open();
  b.finding('finished-item-title');
  b.finding('dropped-item-title');
  b.finding('handed-item-title');
  b.finding('elsewhere-item-title');
  b.finding('still-open-title');
  b.todo('done', 't1', '--evidence', 'checked');
  b.todo('drop', 't2', '--reason', 'not needed');
  b.todo('handoff', 't3', '--owner', 'user', '--reason', 'the user rotates the API key');
  await b.retag('t4', 'run-of-another-session');
  const reason = refusal(await b.shell('llm-orchestrator run close')) ?? '';
  assert.match(reason, /still-open-title/);
  for (const title of ['finished-item-title', 'dropped-item-title', 'handed-item-title', 'elsewhere-item-title']) assert.ok(!reason.includes(title), `${title} must not block or be listed: ${reason}`);
});

test('close: items opened in another run, however many, never block this run\'s close', async (t) => {
  const b = await bench(t);
  await b.open();
  b.finding('left over by an earlier run');
  await b.retag('t1', 'run-of-another-session');
  assert.equal(refusal(await b.shell('llm-orchestrator run close')), null);
});

test('close: the `run close` answer lists every item handed to the user under NOT done, an earlier run\'s too', async (t) => {
  const b = await bench(t);
  await b.open();
  b.finding('needs a change to the shared file lock');
  b.finding('handed off by an earlier run');
  b.todo('handoff', 't1', '--owner', 'user', '--reason', 'the user runs the schema change on their own database');
  b.todo('handoff', 't2', '--owner', 'user', '--reason', 'the user asks the vendor for the fix');
  await b.retag('t2', 'run-of-another-session');
  // "No hand-off at all", a deliberate change of this test: what waits on the user is NOT done, whichever run handed it over, so
  // an earlier run's handoff (`run_closed`) is listed too and a final report cannot read as all done.
  const data = JSON.parse(await readFile(b.file, 'utf8'));
  data.items.find((item) => item.id === 't2').run_closed = 'run-of-another-session';
  await writeFile(b.file, `${JSON.stringify(data, null, 2)}\n`);
  const closed = b.cli(['run', 'close']);
  assert.equal(closed.status, 0, closed.stderr);
  assert.match(closed.stdout, /needs a change to the shared file lock/, 'this run\'s handoff is printed');
  assert.match(closed.stdout, /^NOT done/m);
  assert.match(closed.stdout, /handed off to the user: the user runs the schema change/);
  assert.match(closed.stdout, /handed off by an earlier run[^\n]*the user asks the vendor/);
});

// ------------------------------------------------------------------ 3. stop: a turn end with open items of the run is blocked

test('stop: a finished-sounding turn end with an open item of the run is blocked, naming the open titles, saying to continue, and that only the user\'s action is handed off', async (t) => {
  const b = await bench(t);
  await b.open();
  b.task('speed up the nightly invoice export');
  b.finding('the cache never expires');
  const answer = await b.stop(FINISHED);
  assert.equal(answer?.decision, 'block', 'the turn must not end with open work');
  assert.match(answer.reason, /speed up the nightly invoice export/);
  assert.match(answer.reason, /the cache never expires/);
  assert.match(answer.reason, /continue/i);
  assert.match(answer.reason, /handed off, to the user/i);
  assert.match(answer.reason, /--owner user --reason/);
});

test('stop: a message that offers to fix ("defers") with open items and no own work gets the work-items block', async (t) => {
  const b = await bench(t);
  await b.open();
  b.finding('the cache never expires');
  const answer = await b.stop(OFFER);
  assert.equal(answer?.decision, 'block');
  assert.match(answer.reason, /the cache never expires/);
});

test('stop: the block is bounded: at most MAX_STOP_CONTINUES per prompt', async (t) => {
  assert.equal(MAX_STOP_CONTINUES, 2);
  const b = await bench(t);
  await b.open();
  b.finding('the cache never expires');
  const results = [await b.stop(FINISHED), await b.stop(FINISHED), await b.stop(FINISHED)];
  assert.deepEqual(results.map(blocked), [true, true, false]);
});

// Review round 2 (F3), a deliberate change of this test: a Read no longer restores the allowance (tests/review2-todo-scope.test.mjs
// pins that); work on the project does, so the call that restores it here is a change to a project file.
test('stop: a main-thread change to a project file restores the allowance', async (t) => {
  const b = await bench(t);
  await b.open();
  b.finding('the cache never expires');
  await b.stop(FINISHED);
  await b.stop(FINISHED);
  assert.equal(blocked(await b.stop(FINISHED)), false, 'spent');
  const input = { file_path: join(b.project, 'src', 'util.mjs'), content: 'export const x = 1;\n' };
  await b.send({ hook_event_name: 'PreToolUse', tool_name: 'Write', tool_input: input });
  await b.send({ hook_event_name: 'PostToolUse', tool_name: 'Write', tool_input: input });
  const again = await b.stop(FINISHED);
  assert.equal(blocked(again), true, 'a change to the project restores it');
  assert.match(again.reason, /the cache never expires/);
});

test('stop: a new prompt restores the allowance', async (t) => {
  const b = await bench(t);
  await b.open();
  b.finding('the cache never expires');
  await b.stop(FINISHED);
  await b.stop(FINISHED);
  assert.equal(blocked(await b.stop(FINISHED)), false, 'spent');
  await b.prompt();
  assert.equal(blocked(await b.stop(FINISHED)), true, 'a new prompt gets a new allowance');
});

test('stop: the work-items block and the defer block each keep their own counter: neither consumes the other\'s', async (t) => {
  const b = await bench(t);
  await b.open();
  b.finding('the cache never expires');
  await b.change();
  // Both blocks apply to this message (an offer to fix, with own work and an open item): two of each, and no more.
  const answers = [];
  for (let index = 0; index < 5; index += 1) answers.push(await b.stop(OFFER));
  assert.deepEqual(answers.map(blocked), [true, true, true, true, false]);
  const defer = gate.deferNudgeFor('llm-orchestrator');
  assert.equal(answers.filter((answer) => answer?.reason === defer).length, MAX_STOP_CONTINUES, 'the defer block, twice');
  assert.equal(answers.filter((answer) => /the cache never expires/.test(answer?.reason ?? '')).length, MAX_STOP_CONTINUES, 'the work-items block, twice');
});

test('stop: the work-items block and the continue block each keep their own counter: neither consumes the other\'s', async (t) => {
  const b = await bench(t);
  await b.open();
  b.finding('the cache never expires');
  const answers = [];
  for (const message of [CONTINUES, CONTINUES, FINISHED, FINISHED, FINISHED, CONTINUES]) answers.push(await b.stop(message));
  assert.deepEqual(answers.map(blocked), [true, true, true, true, false, false]);
  assert.equal(answers[0].reason, gate.continueNudgeFor('llm-orchestrator'));
  assert.match(answers[2].reason, /the cache never expires/, 'the continue blocks left the work-items allowance whole');
  assert.match(answers[3].reason, /the cache never expires/);
});

test('stop: a message that asks the user is not blocked, though the same setup blocks a finished one', async (t) => {
  const b = await bench(t);
  await b.open();
  b.finding('the cache never expires');
  const control = await b.stop(FINISHED);
  assert.equal(blocked(control), true, 'control');
  assert.match(control.reason, /the cache never expires/, 'control: the finished message gets the work-items block');
  // The typed run's own "you asked a question in plain text" block may answer an asking message (once per prompt);
  // what must not happen is the work-items block, which names the open item.
  const answer = await b.stop('Which variant do you pick, A or B?');
  assert.doesNotMatch(answer?.reason ?? '', /the cache never expires/, 'an asking message gets no work-items block');
});

test('stop: a message that waits for background work is not blocked, though the same setup blocks a finished one', async (t) => {
  const b = await bench(t);
  await b.open();
  b.finding('the cache never expires');
  assert.equal(blocked(await b.stop(FINISHED)), true, 'control');
  assert.equal(blocked(await b.stop('Two agents are running in the background; I will report when they finish.')), false);
});

test('stop: no block while background tasks are running', async (t) => {
  const b = await bench(t);
  await b.open();
  b.finding('the cache never expires');
  assert.equal(blocked(await b.stop(FINISHED)), true, 'control');
  assert.equal(blocked(await b.stop(FINISHED, { background_tasks: [{ id: 'bg1' }] })), false);
});

test('stop: no block for a subagent stop', async (t) => {
  const b = await bench(t);
  await b.open();
  b.finding('the cache never expires');
  assert.equal(blocked(await b.stop(FINISHED)), true, 'control');
  assert.equal(blocked(await b.stop(FINISHED, { agent_id: 'a1' })), false);
});

test('stop: LLM_ORCHESTRATOR_NO_CONTINUE=1 switches the block off', async (t) => {
  const b = await bench(t);
  await b.open();
  b.finding('the cache never expires');
  assert.equal(blocked(await b.stop(FINISHED)), true, 'control: without the variable');
  assert.equal(blocked(await b.stop(FINISHED, {}, { LLM_ORCHESTRATOR_NO_CONTINUE: '1' })), false);
});

test('stop: no block when no item is open (done, dropped and handed-off items do not hold the turn)', async (t) => {
  const b = await bench(t);
  await b.open();
  b.finding('finished-item-title');
  b.finding('dropped-item-title');
  b.finding('handed-item-title');
  b.todo('done', 't1', '--evidence', 'checked');
  b.todo('drop', 't2', '--reason', 'not needed');
  b.todo('handoff', 't3', '--owner', 'user', '--reason', 'the user rotates the API key');
  assert.equal(blocked(await b.stop(FINISHED)), false, 'done, dropped and handed-off items alone do not hold the turn');
  b.finding('open-item-title');
  await b.prompt(); // a new prompt: the allowance is whole again
  const first = await b.stop(FINISHED);
  assert.equal(blocked(first), true, 'control: one item is open');
  assert.match(first.reason, /open-item-title/);
  assert.ok(!/finished-item-title|dropped-item-title|handed-item-title/.test(first.reason), 'only the open one is named');
  b.todo('done', 't4', '--evidence', 'checked');
  assert.equal(blocked(await b.stop(FINISHED)), false);
});

// Review round 2 (F2), a deliberate change of this test and the next: with no run open the block belongs to a session that did
// work of its own in this prompt (a writing subagent started), so that work is established first; the intent is unchanged.
test('stop: with no run open and own work in this prompt it covers the open items that have run_opened null, and not the ones of another run', async (t) => {
  const b = await bench(t);
  await b.start();
  await b.change();
  b.finding('noticed-before-any-run');
  b.finding('opened-by-another-run');
  await b.retag('t2', 'run-of-another-session');
  const answer = await b.stop(FINISHED);
  assert.equal(answer?.decision, 'block');
  assert.match(answer.reason, /noticed-before-any-run/);
  assert.doesNotMatch(answer.reason, /opened-by-another-run/);
});

test('stop: with no run open and own work in this prompt, an item of another run alone blocks nothing', async (t) => {
  const b = await bench(t);
  await b.start();
  await b.change();
  b.finding('opened-by-another-run');
  b.finding('noticed-before-any-run');
  await b.retag('t1', 'run-of-another-session');
  assert.equal(blocked(await b.stop(FINISHED)), true, 'control: the item with no run is open');
  b.todo('done', 't2', '--evidence', 'checked');
  assert.equal(blocked(await b.stop(FINISHED)), false);
});

// ------------------------------------------------------------------ 4. run start: the follow-ups of earlier runs

test('run start: the answer lists up to five follow-ups handed off by earlier runs, with their count, and says to assess each against the request', async (t) => {
  const b = await bench(t);
  const titles = ['one', 'two', 'three', 'four', 'five', 'six', 'seven'].map((word) => b.finding(`follow-up-${word}-title`));
  for (let id = 1; id <= 7; id += 1) b.todo('handoff', `t${id}`, '--owner', 'user', '--reason', 'the user rotates the API key');
  const started = b.cli(['run', 'start', '--type', 'FEATURE', '--shards', '2']);
  assert.equal(started.status, 0, started.stderr);
  const text = started.stdout;
  assert.match(text, /\b7\b/, 'the count');
  assert.match(text, /earlier runs?/i);
  assert.match(text, /assess/i);
  assert.match(text, /request/i);
  for (const title of titles.slice(0, 5)) assert.ok(text.includes(title), `${title} is listed: ${text}`);
  for (const title of titles.slice(5)) assert.ok(!text.includes(title), `${title} is not listed (five at most)`);
});

test('run start: with an item handed off, the answer is the same command\'s: it still says the run started', async (t) => {
  const b = await bench(t);
  b.finding('follow-up-title');
  b.todo('handoff', 't1', '--owner', 'user', '--reason', 'the user rotates the API key');
  const started = b.cli(['run', 'start', '--type', 'FEATURE', '--shards', '2']);
  assert.equal(started.status, 0, started.stderr);
  assert.match(started.stdout, /follow-up-title/, 'the follow-up is listed');
  assert.match(started.stdout, /"run":\s*"start"/, 'the run answer is still printed');
});

test('run start: with no handed-off item the answer carries no follow-up note (an open or done item is not a follow-up)', async (t) => {
  const b = await bench(t);
  b.finding('open-item-title');
  b.finding('done-item-title');
  b.todo('done', 't2', '--evidence', 'checked');
  const withHandoff = await bench(t);
  withHandoff.finding('handed-off-title');
  withHandoff.todo('handoff', 't1', '--owner', 'user', '--reason', 'the user rotates the API key');
  assert.match(withHandoff.cli(['run', 'start', '--type', 'FEATURE', '--shards', '2']).stdout, /handed-off-title/, 'control: a handed-off item is listed');
  const started = b.cli(['run', 'start', '--type', 'FEATURE', '--shards', '2']);
  assert.equal(started.status, 0, started.stderr);
  assert.doesNotMatch(started.stdout, /assess/i);
  assert.doesNotMatch(started.stdout, /earlier runs?/i);
  assert.ok(!started.stdout.includes('open-item-title') && !started.stdout.includes('done-item-title'), started.stdout);
});

// ------------------------------------------------------------------ 5. review: a finding is a BLOCK, fixed in the next round of this run

test('review record --verdict APPROVE --findings 2 is refused: any finding is a BLOCK; a non-defect is said in the review text, an action only the user can do is handed to the user', async (t) => {
  const b = await bench(t);
  await b.open();
  const recorded = b.cli(['review', 'record', '--verdict', 'APPROVE', '--findings', '2']);
  assert.equal(recorded.status, 1, recorded.stdout);
  assert.match(recorded.stderr, /is a BLOCK, not an APPROVE/);
  assert.ok(recorded.stderr.replace(/\s+/g, ' ').includes(REVIEW_FIX_ROUND_RULE), recorded.stderr);
  assert.match(recorded.stderr, /todo handoff <id> --owner user --reason/);
  assert.match(recorded.stderr, /--source check\|self/, 'an action only the user can do is added with a source other than review');
  assert.match(recorded.stderr, /review text/, 'a non-defect is said in the review text');
  assert.doesNotMatch(recorded.stderr, /todo drop <id>/, 'never: add a review item and drop it');
});

test('review record never sends a finding "to the next run as follow-ups": a BLOCK says its findings are fixed in the next round', async (t) => {
  const b = await bench(t);
  await b.open();
  const recorded = b.cli(['review', 'record', '--verdict', 'BLOCK', '--findings', '2']);
  assert.equal(recorded.status, 0, recorded.stderr);
  assert.ok(recorded.stdout.includes(HOLD_RULES.fix), recorded.stdout);
  assert.doesNotMatch(recorded.stdout, /go to the next run/i);
  assert.doesNotMatch(recorded.stdout, /follow-ups?/i);
  assert.doesNotMatch(recorded.stdout, /todo add/, 'a finding is fixed, not listed for later');
});

test('dispatch --phase review: the next-lines say any finding, minor ones and nits included, is a BLOCK fixed in the next round', async (t) => {
  const f = await fixture(t);
  const run = f.dispatch(['--task-type', 'FEATURE', '--phase', 'review', '--role', 'llm-orchestrator:code-reviewer', '--area', 'none']);
  assert.equal(run.status, 0, run.stderr);
  const lines = linesWith(run.stdout, /minor/, /nit/, /BLOCK/);
  assert.equal(lines.length >= 1, true, `no line says a minor finding is a BLOCK:\n${run.stdout}`);
  assert.ok(lines[0].includes(REVIEW_FIX_ROUND_RULE), lines[0]);
  assert.match(lines[0], /one pass/i);
  assert.match(lines[0], /action only the user can do/i);
});

test('dispatch --phase review: each finding goes on the work list and is settled in the same run, never sent to the next run or follow-ups', async (t) => {
  const f = await fixture(t);
  const run = f.dispatch(['--task-type', 'FEATURE', '--phase', 'review', '--role', 'llm-orchestrator:code-reviewer', '--area', 'none']);
  assert.equal(run.status, 0, run.stderr);
  assert.ok(MINOR_LIFT_RULE.includes(WORK_LIST_RULE));
  assert.equal(linesWith(run.stdout, /BLOCK/).filter((line) => line.includes(WORK_LIST_RULE)).length >= 1, true, run.stdout);
  assert.equal(linesWith(run.stdout, /todo add --kind finding/).length, 0, run.stdout);
  assert.equal(linesWith(run.stdout, /go to the next run/i).length, 0, run.stdout);
  assert.equal(linesWith(run.stdout, /as follow-ups/i).length, 0, run.stdout);
});

// ------------------------------------------------------------------ 6. ledger: the history row counts the run's items

test('ledger: the history row of a closed run carries todo_open, todo_done, todo_dropped, todo_handoff and stop_todo, and validates against the schema', async (t) => {
  const b = await bench(t);
  await b.open();
  b.finding('item-to-finish');
  b.finding('item-to-drop');
  b.finding('item-to-hand-off');
  b.finding('item-left-open');
  b.finding('item-of-another-run');
  await b.retag('t5', 'run-of-another-session');
  const blockedStop = await b.stop(FINISHED);
  assert.equal(blocked(blockedStop), true, 'one Stop block is sent while the items are open');
  b.todo('done', 't1', '--evidence', 'checked');
  b.todo('drop', 't2', '--reason', 'not needed');
  b.todo('handoff', 't3', '--owner', 'user', '--reason', 'the user rotates the API key');
  await b.send({ hook_event_name: 'SessionEnd' });
  const rows = await b.history();
  assert.equal(rows.length, 1);
  const [row] = rows;
  assert.equal(row.todo_open, 1, 'item-left-open');
  assert.equal(row.todo_done, 1);
  assert.equal(row.todo_dropped, 1);
  assert.equal(row.todo_handoff, 1);
  assert.equal(row.stop_todo, 1);
  assert.deepEqual(validate({ ...LEDGER_SCHEMA.$defs.historyLine, $defs: LEDGER_SCHEMA.$defs }, row), []);
  for (const title of ['item-to-finish', 'item-to-drop', 'item-to-hand-off', 'item-left-open']) assert.ok(!JSON.stringify(row).includes(title), `the row holds counts, never "${title}"`);
});

// ------------------------------------------------------------------ 7. the skill text and the docs

const read = (relative) => readFile(join(ROOT, relative), 'utf8');
/** The text of the section whose heading names `title`, up to the next heading of the same or a higher level; null when none. */
function section(text, title) {
  const lines = text.split('\n');
  const start = lines.findIndex((line) => new RegExp(`^#{2,4}\\s+(?:.*\\s)?${title}\\b`, 'i').test(line));
  if (start === -1) return null;
  const level = lines[start].match(/^#+/)[0].length;
  const end = lines.findIndex((line, index) => index > start && /^#+\s/.test(line) && line.match(/^#+/)[0].length <= level);
  return lines.slice(start, end === -1 ? undefined : end).join('\n');
}

for (const file of ['SKILL.md', 'protocol.md', 'policies/execution.md']) {
  test(`${file}: a "Work items" section names todo add, todo done, todo drop and todo handoff`, async () => {
    const body = section(await read(file), 'Work items');
    assert.ok(body, `${file} has no "Work items" section`);
    for (const command of ['todo add', 'todo done', 'todo drop', 'todo handoff']) assert.ok(body.includes(command), `${file}: the Work items section never names \`${command}\``);
  });

  test(`${file}: the "Work items" section says a new request is added to the list, assessed (none, extends, conflicts) and the old items continue`, async () => {
    const body = section(await read(file), 'Work items') ?? '';
    assert.notEqual(body, '', `${file} has no "Work items" section`);
    assert.match(body, /new (request|task)/i);
    assert.match(body, /assess/i);
    for (const impact of ['none', 'extends', 'conflicts']) assert.match(body, new RegExp(`\\b${impact}\\b`), `${file}: ${impact}`);
    assert.match(body, /(old|open|earlier|current|existing) (items|tasks)[^.]*continue|continue[^.]*(old|open|earlier|current|existing) (items|tasks)/i, `${file}: the old items continue`);
  });

  test(`${file}: the "Work items" section says a gap, issue or bug seen on the way is added as a finding, even when it is off the task`, async () => {
    const body = section(await read(file), 'Work items') ?? '';
    assert.notEqual(body, '', `${file} has no "Work items" section`);
    assert.match(body, /on the way/i);
    assert.match(body, /--kind finding/);
    assert.match(body, /(even (when|if)|whether)[^.]*(separate|unrelated|off[- ]task|outside|not part|other task)/i);
  });

  test(`${file}: the "Work items" section states the self-review rule: report and the run ledger through a read-only evidence agent`, async () => {
    const body = section(await read(file), 'Work items') ?? '';
    assert.notEqual(body, '', `${file} has no "Work items" section`);
    assert.match(body, /self-review/i);
    assert.match(body, /llm-orchestrator report/);
    assert.match(body, /read-only/i);
  });
}

test('docs/REFERENCE.md documents `llm-orchestrator todo` (every action) and the three gate behaviours: intake nudge, close refusal, Stop block', async () => {
  const text = await read('docs/REFERENCE.md');
  const body = section(text, 'Work items');
  assert.ok(body, 'docs/REFERENCE.md has no "Work items" section');
  assert.match(body, /llm-orchestrator todo/);
  for (const action of ['add', 'list', 'done', 'drop', 'handoff', 'assess']) assert.ok(body.includes(`todo ${action}`), `todo ${action} is documented`);
  assert.match(body, /(prompt|request)[^.]*(nudge|assess)|(nudge|assess)[^.]*(prompt|request)/i, 'the intake nudge');
  assert.match(body, /run close[^.]*(refus|not (close|allowed))|refus[^.]*run close/i, 'the close refusal');
  assert.match(body, /Stop[^.]*(block|open items)|(block|open items)[^.]*Stop/, 'the Stop block');
  assert.match(body, /LLM_ORCHESTRATOR_NO_CONTINUE/, 'the switch that turns the Stop block off');
});

test('README.md mentions work items, in a line or two (the detail lives in docs/REFERENCE.md)', async () => {
  const lines = (await read('README.md')).split('\n').filter((line) => /work items/i.test(line));
  assert.ok(lines.length >= 1, 'README.md never mentions work items');
  assert.ok(lines.length <= 3, `README.md repeats work items on ${lines.length} lines; it names them once and links the reference`);
});

// ------------------------------------------------------------------ 8. follow-up: trivial/light close, run replacement, which prompts are nudged, the list in every message

/** A trivial or light run, seen by the hook and recorded by the command (no typed run, no entrypoint load needed). */
async function openSmall(b, args, text = 'fix a typo in the readme file of the export tool please') {
  await b.prompt(text);
  await b.shell(`llm-orchestrator run start ${args.join(' ')}`);
  const started = b.cli(['run', 'start', ...args]);
  assert.equal(started.status, 0, started.stderr);
}

for (const [kind, args] of [
  ['trivial', ['--trivial', 'typo']],
  ['light', ['--light', '--type', 'BUG_FIX']],
]) {
  test(`close: a ${kind} run is refused its close while an item opened in the run is open, and closes once the item is settled`, async (t) => {
    const b = await bench(t);
    await openSmall(b, args);
    b.finding('stale-link-in-readme');
    const reason = refusal(await b.shell('llm-orchestrator run close')) ?? '';
    assert.match(reason, /stale-link-in-readme/, `the ${kind} close must be refused and name the item: ${reason}`);
    assert.match(reason, /todo done/);
    b.todo('done', 't1', '--evidence', 'the link now resolves');
    assert.equal(refusal(await b.shell('llm-orchestrator run close')), null, `the ${kind} close goes through once the item is done`);
  });
}

// Review round 5 (B1): open items are the session's, so a replacing start is allowed and the next `run close` and the turn end hold them.
// Ownership redesign (advisor card s-cfdf0faaa6): the carry note is deleted, so the start no longer says the items carry over.
test('run start: a `run start` that replaces an open run with open items is allowed and says nothing about carrying them over', async (t) => {
  const b = await bench(t);
  await b.open();
  b.finding('stale-link-in-readme');
  const hook = await b.shell('llm-orchestrator run start --type INVESTIGATION --shards 1');
  assert.equal(refusal(hook), null, 'the replacement is not refused over an open item');
  assert.doesNotMatch(said(hook), /carr(y|ies|ied) over/i);
});

test('run start: the item stays open across the replacement and still holds the new run\'s `run close` until it is settled', async (t) => {
  const b = await bench(t);
  await b.open();
  b.finding('stale-link-in-readme');
  assert.equal(refusal(await b.shell('llm-orchestrator run start --type INVESTIGATION --shards 1')), null, 'allowed while open');
  assert.equal(b.cli(['run', 'start', '--type', 'INVESTIGATION', '--shards', '1']).status, 0);
  const held = refusal(await b.shell('llm-orchestrator run close')) ?? '';
  assert.match(held, /stale-link-in-readme/);
  assert.match(held, /todo (done|drop|handoff)/);
  b.todo('done', 't1', '--evidence', 'the link now resolves');
  assert.doesNotMatch(refusal(await b.shell('llm-orchestrator run close')) ?? '', /stale-link-in-readme/, 'the settled item no longer holds the close');
});

test('run start: an item of another run does not hold the replacement of this run', async (t) => {
  const b = await bench(t);
  await b.open();
  b.finding('left over by an earlier run');
  await b.retag('t1', 'run-of-another-session');
  const answer = refusal(await b.shell('llm-orchestrator run start --type INVESTIGATION --shards 1'));
  assert.doesNotMatch(answer ?? '', /left over by an earlier run/);
});

const GENERATED = '<task-notification>background task finished with a long result text here for you</task-notification>';

test('intake: a real prompt with an open item is nudged (control for the prompts that are not)', async (t) => {
  const b = await bench(t);
  await b.open();
  b.finding('stale-link-in-readme');
  const note = said(await b.prompt(NEW_REQUEST));
  assert.match(note, /stale-link-in-readme/);
  assert.match(note, /todo add/);
});

test('intake: a prompt the harness generated (a task notification) is not nudged, though a real prompt with the same open item is', async (t) => {
  const b = await bench(t);
  await b.open();
  b.finding('stale-link-in-readme');
  assert.match(said(await b.prompt(NEW_REQUEST)), /stale-link-in-readme/, 'control: a real prompt is nudged');
  const answer = await b.prompt(GENERATED);
  assert.ok(!JSON.stringify(answer ?? {}).includes('stale-link-in-readme'), JSON.stringify(answer));
  assert.doesNotMatch(said(answer), /todo add/);
});

test('intake: a prompt a subagent receives (agent_id set) is not nudged, though a real prompt with the same open item is', async (t) => {
  const b = await bench(t);
  await b.open();
  b.finding('stale-link-in-readme');
  const answer = await b.send({ hook_event_name: 'UserPromptSubmit', agent_id: 'a1', prompt: NEW_REQUEST });
  assert.ok(!JSON.stringify(answer ?? {}).includes('stale-link-in-readme'), JSON.stringify(answer));
  assert.doesNotMatch(said(answer), /todo add/);
  assert.match(said(await b.prompt(NEW_REQUEST)), /stale-link-in-readme/, 'control: the main thread\'s real prompt is nudged');
});

test('intake: a bare confirmation is not nudged with an open item, though the next real prompt is', async (t) => {
  const b = await bench(t);
  await b.open();
  b.finding('stale-link-in-readme');
  assert.doesNotMatch(said(await b.prompt('yes')), /todo add|stale-link-in-readme/);
  assert.match(said(await b.prompt(NEW_REQUEST)), /stale-link-in-readme/, 'the real prompt after it is nudged');
});

test('messages: with five open items the Stop block and the close refusal list all five and no "and N more"; with six they list five and say "and 1 more"', async (t) => {
  const b = await bench(t);
  await b.open();
  const titles = ['one', 'two', 'three', 'four', 'five'].map((word) => b.finding(`pending-${word}-item`));
  const stop = await b.stop(FINISHED);
  const close = refusal(await b.shell('llm-orchestrator run close')) ?? '';
  for (const message of [stop?.reason ?? '', close]) {
    for (const title of titles) assert.ok(message.includes(title), `${title} is listed: ${message}`);
    assert.doesNotMatch(message, /and \d+ more/);
  }
  b.finding('pending-six-item');
  const sixStop = await b.stop(FINISHED);
  assert.equal(blocked(sixStop), true, 'the second Stop block of the prompt');
  assert.match(sixStop.reason, /and 1 more/);
  assert.ok(!sixStop.reason.includes('pending-six-item'), 'the sixth is summed up in the Stop block too');
  const sixClose = refusal(await b.shell('llm-orchestrator run close')) ?? '';
  assert.match(sixClose, /and 1 more/);
  assert.ok(!sixClose.includes('pending-six-item'), 'the sixth is summed up, not listed');
});

test('messages: the Stop block lists up to five titles and says "and N more" for the rest', async (t) => {
  const b = await bench(t);
  await b.open();
  const titles = ['one', 'two', 'three', 'four', 'five', 'six', 'seven'].map((word) => b.finding(`pending-${word}-item`));
  const stop = await b.stop(FINISHED);
  assert.equal(blocked(stop), true);
  for (const title of titles.slice(0, 5)) assert.ok(stop.reason.includes(title), `${title} is listed: ${stop.reason}`);
  for (const title of titles.slice(5)) assert.ok(!stop.reason.includes(title), `${title} is summed up, not listed`);
  assert.match(stop.reason, /and 2 more/);
});
