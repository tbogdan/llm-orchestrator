// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// RED-phase spec, review round 3 (re-review, BLOCK). What this file pins; the store/CLI pins (m1, m2 key, nits) are in
// tests/todo-store.test.mjs and tests/todo-cli.test.mjs, the B1 controls in tests/review2-defers.test.mjs.
//   B1  a sentence that DESCRIBES a defect ("The bug removes the cache entry.") is not a user-owned cue next to a bare fix offer:
//       the veto reads a sentence that proposes an action by the fix or addresses the user, not one that names the defect
//   M1  a replacing `run start` with an event between the hook and the CLI write does not leave the new run holding the OLD run's id
//   M2  an item belongs to the session that added it: its Stop block and its `run close` refusal are that session's, not the
//       project's current run's (`todo add` records the adding session's key; an item with no key falls back to the run id)
// Everything goes through the real gate (`handleHook`) and the real CLI in a temporary project with its own state and home.
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { handleHook, turnEndSignal } from '../lib/flow-gate.mjs';
import { sessionKey } from '../lib/request-file.mjs';
import { skippableIds } from '../lib/tool-use.mjs';

// ------------------------------------------------------------------ B1: a defect description is no user-owned cue

const DESCRIPTIONS = [
  'The bug removes the cache entry. Want me to fix it?',
  'Defects: migration script has a typo. Want me to fix them?',
  'The delete handler returns 500. Want me to fix it?',
  'Found a bug in the production config parser. Want me to fix it?',
  'The prod build fails on lint. Should I fix it?',
  'The rm call in cleanup.sh ignores errors. Want me to fix it?',
  'Two tests fail: test_remove_user and test_drop_index. Want me to fix them?',
  'The parser fails on empty or null input. Want me to fix it?',
  'The retry loop never confirms the write. Want me to fix it?',
  'Found 2 defects in the database migration. Want me to fix them?',
  'Defect: empty or null input. Want me to fix them?',
  'Bug: removes the wrong entry from the cache. Want me to fix them?',
];
// AMENDED by the language-neutral rule (the orchestrator speaks English; the model maps the user's language onto it): the same
// closings in Romanian are sample input; the orchestrator has no lexicon. Ending in a question mark, they read `question`.
const DESCRIPTIONS_FOREIGN = [
  'Defects: migration script has a typo. Vrei să le repar?',
  'Am găsit 2 defecte în migrarea bazei. Vrei să le repar?',
  'Defectul: input gol sau null. Vrei să le repar?',
  'Bug: elimină intrarea greșită din cache. Vrei să le repar?',
];

for (const text of DESCRIPTIONS) {
  test(`B1: a sentence that describes the defect beside a bare fix offer is defers: ${text}`, () => {
    assert.equal(turnEndSignal(text), 'defers');
  });
}
for (const text of DESCRIPTIONS_FOREIGN) {
  test(`B1 (non-English sample): a defect description beside a bare offer in another language reads question, never defers: ${text}`, () => {
    assert.equal(turnEndSignal(text), 'question');
  });
}

// ------------------------------------------------------------------ the bench (as tests/review2-todo-scope.test.mjs)

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const CLI = join(ROOT, 'bin', 'llm-orchestrator.mjs');
const T0 = Date.parse('2026-12-09T10:00:00Z');
const SKIPS = skippableIds().join(',');

const FIRST = 'investigate why the nightly export of the invoices is slow on large accounts';
const NEW_REQUEST = 'please also add a CSV download button to the invoices page for the finance team';
const FINISHED = 'Done. All 300 tests pass.';
const WORK_ITEMS = /Work items are still open/;

const refusal = (answer) => (answer?.hookSpecificOutput?.permissionDecision === 'deny' ? answer.hookSpecificOutput.permissionDecisionReason : null);
const blocked = (answer) => answer?.decision === 'block';
const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('LLM_ORCHESTRATOR_') && !name.startsWith('CLAUDE') && name !== 'XDG_STATE_HOME'));

async function bench(t) {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'review3-')));
  t.after(() => rm(base, { recursive: true, force: true }));
  const project = join(base, 'project');
  const home = join(base, 'home');
  const state = join(base, 'state');
  for (const directory of [join(project, '.git'), home, state]) await mkdir(directory, { recursive: true });
  let at = T0;
  const hookEnv = { LLM_ORCHESTRATOR_STATE: state, LLM_ORCHESTRATOR_SKIP_TOOLS: SKIPS };
  const send = (payload, env = {}) => handleHook({ payload: { session_id: 's1', cwd: project, ...payload }, project, env: { ...hookEnv, ...env }, home, now: (at += 2000) });
  const cliEnv = (session = 's1') => ({ ...cleanEnv(), HOME: home, LLM_ORCHESTRATOR_STATE: state, ...(session ? { LLM_ORCHESTRATOR_SESSION: session } : {}), CLAUDE_PROJECT_DIR: project });
  const b = {
    project, home, state, send,
    prompt: (text) => send({ hook_event_name: 'UserPromptSubmit', prompt: text }),
    shell: (command) => send({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command } }),
    read: () => send({ hook_event_name: 'PreToolUse', tool_name: 'Read', tool_input: { file_path: join(project, 'notes.txt') } }),
    stop: (message) => send({ hook_event_name: 'Stop', last_assistant_message: message }),
    /** A command of session `session` (s1 by default; null: no session in the environment). */
    cli: (args, session = 's1') => spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', cwd: project, env: cliEnv(session) }),
    todo: (args, session = 's1') => {
      const result = spawnSync(process.execPath, [CLI, 'todo', ...args], { encoding: 'utf8', cwd: project, env: cliEnv(session) });
      assert.equal(result.status, 0, `todo ${args.join(' ')}: ${result.stderr}`);
      return result;
    },
    file: join(project, '.orchestrator-run', 'todo.json'),
  };
  b.finding = (title, session = 's1') => { b.todo(['add', '--kind', 'finding', '--source', 'discovery', '--title', title], session); return title; };
  b.open = async (text = FIRST) => {
    await b.prompt(text);
    await send({ hook_event_name: 'PreToolUse', tool_name: 'Skill', tool_input: { skill: 'orchestrate-core' } });
    await b.shell('llm-orchestrator run start --type INVESTIGATION --shards 1');
    const started = b.cli(['run', 'start', '--type', 'INVESTIGATION', '--shards', '1']);
    assert.equal(started.status, 0, started.stderr);
  };
  /** A second session of the project: its own session id and gate state; its commands carry its own session in the environment. */
  b.second = (id = 's2') => {
    let clock = T0 + 3_600_000;
    const hook = (payload) => handleHook({ payload: { session_id: id, cwd: project, ...payload }, project, env: hookEnv, home, now: (clock += 2000) });
    const s = {
      prompt: (text) => hook({ hook_event_name: 'UserPromptSubmit', prompt: text }),
      shell: (command) => hook({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command } }),
      read: () => hook({ hook_event_name: 'PreToolUse', tool_name: 'Read', tool_input: { file_path: join(project, 'other.txt') } }),
      stop: (message) => hook({ hook_event_name: 'Stop', last_assistant_message: message }),
      cli: (args) => b.cli(args, id),
    };
    s.open = async (text = NEW_REQUEST) => {
      await s.prompt(text);
      await hook({ hook_event_name: 'PreToolUse', tool_name: 'Skill', tool_input: { skill: 'orchestrate-core' } });
      await s.shell('llm-orchestrator run start --type BUG_FIX --shards 1');
      const started = s.cli(['run', 'start', '--type', 'BUG_FIX', '--shards', '1']);
      assert.equal(started.status, 0, started.stderr);
    };
    return s;
  };
  return b;
}

// ------------------------------------------------------------------ M1: a replacing run start does not keep the old run's id

/**
 * Run A is opened and its first event lands (the id the list knows it by is read there); then a REPLACING `run start` for run B
 * whose hook event is followed by one more event (a parallel Read) before the command writes the new run file.
 */
async function replacedRun(b, { itemInA = false } = {}) {
  await b.open();
  if (itemInA) {
    b.finding('item of the first run');
    b.todo(['done', 't1', '--evidence', 'checked in the first run']);
  }
  await b.read();
  await b.prompt(NEW_REQUEST);
  const pre = await b.shell('llm-orchestrator run start --type BUG_FIX --shards 1');
  assert.equal(refusal(pre), null, `the replacing start is allowed: ${refusal(pre)}`);
  await b.read(); // an event lands between the hook and the command's write
  const started = b.cli(['run', 'start', '--type', 'BUG_FIX', '--shards', '1']);
  assert.equal(started.status, 0, started.stderr);
}

test('M1: an item added in a run that replaced the first one (a Read between the start hook and the CLI write) blocks the turn end of that run', async (t) => {
  const b = await bench(t);
  await replacedRun(b);
  b.finding('item of the replacing run');
  const answer = await b.stop(FINISHED);
  assert.equal(blocked(answer), true, 'the item of the second run is open and the turn is ending');
  assert.match(answer.reason, WORK_ITEMS);
  assert.match(answer.reason, /item of the replacing run/);
});

test('M1: the same item holds `run close` of the replacing run', async (t) => {
  const b = await bench(t);
  await replacedRun(b);
  b.finding('item of the replacing run');
  const closing = refusal(await b.shell('llm-orchestrator run close'));
  assert.ok(closing, 'run close is refused while the replacing run has an open item');
  assert.match(closing, /item of the replacing run/);
});

test('M1: the same when the first run had an item that was finished before the replacement', async (t) => {
  const b = await bench(t);
  await replacedRun(b, { itemInA: true });
  b.finding('item of the replacing run');
  const answer = await b.stop(FINISHED);
  assert.equal(blocked(answer), true);
  assert.match(answer.reason, /item of the replacing run/);
  assert.ok(refusal(await b.shell('llm-orchestrator run close')), 'and run close is refused');
});

test('M1 control: with no event between the hook and the write, the replacing run\'s item blocks the turn end (as it does today)', async (t) => {
  const b = await bench(t);
  await b.open();
  await b.read();
  await b.prompt(NEW_REQUEST);
  await b.shell('llm-orchestrator run start --type BUG_FIX --shards 1');
  assert.equal(b.cli(['run', 'start', '--type', 'BUG_FIX', '--shards', '1']).status, 0);
  b.finding('item of the replacing run');
  const answer = await b.stop(FINISHED);
  assert.equal(blocked(answer), true);
  assert.match(answer.reason, /item of the replacing run/);
});

// ------------------------------------------------------------------ M2: an item belongs to the session that added it

/** s1 opens run R1, s2 opens R2 in the same project (the project's current run is R2), then s1 adds a finding. */
async function twoSessions(b) {
  await b.open();
  await b.read();
  const s2 = b.second('s2');
  await s2.open();
  await s2.read();
  b.finding('s1 finding about the cache');
  return s2;
}

test('M2: the item s1 added is recorded under s1\'s session key (short, opaque)', async (t) => {
  const b = await bench(t);
  await twoSessions(b);
  const items = JSON.parse(await readFile(b.file, 'utf8')).items;
  assert.equal(items[0].session, sessionKey('s1'));
  assert.match(items[0].session, /^[0-9a-f]{12}$/);
});

test('M2: s1\'s turn end is blocked by the item s1 added, even though s2 opened a run after it (the project\'s current run is s2\'s)', async (t) => {
  const b = await bench(t);
  await twoSessions(b);
  const answer = await b.stop(FINISHED);
  assert.equal(blocked(answer), true, 's1 owns the item');
  assert.match(answer.reason, WORK_ITEMS);
  assert.match(answer.reason, /s1 finding about the cache/);
});

test('M2: s2\'s turn end is NOT blocked by the item s1 added', async (t) => {
  const b = await bench(t);
  const s2 = await twoSessions(b);
  const answer = await s2.stop(FINISHED);
  assert.ok(!(blocked(answer) && WORK_ITEMS.test(answer.reason)), `s2 is blocked by s1's item: ${answer?.reason ?? ''}`);
  assert.ok(!(answer?.reason ?? '').includes('s1 finding about the cache'), 'the block does not even name it');
});

test('M2: s1\'s `run close` is refused while its item is open, and the refusal names it', async (t) => {
  const b = await bench(t);
  await twoSessions(b);
  const closing = refusal(await b.shell('llm-orchestrator run close'));
  assert.ok(closing, 's1 may not close its run over its own open item');
  assert.match(closing, /s1 finding about the cache/);
});

test('M2: s2\'s `run close` is allowed: s1\'s item does not hold it', async (t) => {
  const b = await bench(t);
  const s2 = await twoSessions(b);
  const closing = refusal(await s2.shell('llm-orchestrator run close'));
  assert.equal(closing, null, `s2's close is held by s1's item: ${closing}`);
});

// Rewritten for the ownership redesign (advisor card s-cfdf0faaa6): an item blocks only the session whose key it carries, so an item
// with no key no longer follows the run id. It is visible (tests/own1.test.mjs C4) and holds neither the turn end nor the close.
test('M2 control: an item added with no session in the environment (an older item, a command outside a session) holds no session: the run\'s own session is neither blocked nor refused its close', async (t) => {
  const b = await bench(t);
  await b.open();
  await b.read();
  b.finding('legacy item with no session key', null);
  assert.equal('session' in JSON.parse(await readFile(b.file, 'utf8')).items[0], false, 'no key was recorded');
  const answer = await b.stop(FINISHED);
  assert.ok(!(blocked(answer) && WORK_ITEMS.test(answer.reason)), `an unkeyed item blocks the turn end: ${answer?.reason ?? ''}`);
  assert.doesNotMatch(refusal(await b.shell('llm-orchestrator run close')) ?? '', /legacy item with no session key/);
});

test('M2 control: a single session adding and finishing its own item sees no block and can close', async (t) => {
  const b = await bench(t);
  await b.open();
  b.finding('finished at once');
  b.todo(['done', 't1', '--evidence', 'checked']);
  const answer = await b.stop(FINISHED);
  assert.ok(!(blocked(answer) && WORK_ITEMS.test(answer.reason)), `a finished item blocks: ${answer?.reason ?? ''}`);
  assert.equal(refusal(await b.shell('llm-orchestrator run close')), null);
});
