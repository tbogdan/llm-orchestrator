// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// RED-phase spec, review round 4 (the re-review of round 3, BLOCK). What this file pins:
//   F1  (BLOCKER) an item the session itself added (its `session` key) belongs to that session whatever run it was opened in: it
//       is not forgotten when the run it was opened in ends. Three ways a run ends without the item being settled:
//         (a) rotation        `signal --prompt-kind new` closes the typed run as `rotated`
//         (b) light run       the next real prompt closes it (`next_prompt`)
//         (c) trivial run     the gate closes it at its first turn end (`turn_end`)
//       Pinned for each: the session's Stop is still blocked while it has work of its own (bounded: MAX_STOP_CONTINUES per
//       prompt), and a typed run the session opens next is held by it at `run close` and at a replacing `run start`.
//       Also: the history row of a `rotated` close carries the run's todo counts; a prompt that closes a light run still gets
//       the intake nudge when items are open.
//   F2  (MAJOR) a user-owned decision beside a bare "Want me to fix it?" offer is `asks`, not `defers`: the offer is not the
//       whole of what the model is waiting on. (The controls, the descriptions of a defect that stay `defers`, are in
//       tests/review3.test.mjs B1 and tests/review2-defers.test.mjs; the false-`asks` direction is not pinned.)
//   F3  (MINOR) a `todo.next` counter file above the cap is an exhausted counter, not "no counter": `todo add` refuses with a
//       clear message instead of falling back to the list; `done` and `drop` still work.
// Existing tests this contradicts (not edited here): tests/review2-todo-scope.test.mjs, "F2b control: after the trivial run is gone,
// a typed run opens and closes without the old item holding it ..." (the item the trivial run's session added keeps holding the
// close of that session's next typed run). See the report for the others checked.
// Everything goes through the real gate (`handleHook`) and the real CLI in a temporary project with its own state and home.
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { handleHook, MAX_STOP_CONTINUES, turnEndSignal } from '../lib/flow-gate.mjs';
import { skippableIds } from '../lib/tool-use.mjs';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const CLI = join(ROOT, 'bin', 'llm-orchestrator.mjs');
const T0 = Date.parse('2026-12-09T10:00:00Z');
const SKIPS = skippableIds().join(',');

const FIRST = 'investigate why the nightly export of the invoices is slow on large accounts';
/** A real second request: more than a confirmation, about something else. */
const NEW_REQUEST = 'please also add a CSV download button to the invoices page for the finance team';
/** A request that shares no content word with ROTATE_FIRST: the gate suspects another topic (the model then says `new`). */
const ROTATE_FIRST = 'fix the checkout total rounding in the cart';
const ROTATE_OTHER = 'rewrite the invoice renderer for the billing emails';
const FINISHED = 'Done. All 300 tests pass.';
const WORK_ITEMS = /Work items are still open/;

const said = (answer) => answer?.hookSpecificOutput?.additionalContext ?? '';
const refusal = (answer) => (answer?.hookSpecificOutput?.permissionDecision === 'deny' ? answer.hookSpecificOutput.permissionDecisionReason : null);
const blocked = (answer) => answer?.decision === 'block';
const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('LLM_ORCHESTRATOR_') && !name.startsWith('CLAUDE') && name !== 'XDG_STATE_HOME'));

/**
 * A temporary project (as tests/review3.test.mjs): `send`/`prompt`/`shell`/`stop` go through `handleHook` (the clock moves 2 s per
 * call); `cli`, `todo` and `signal` are real commands of the same session; `change` is the own work of a prompt (a writing
 * subagent starts).
 */
async function bench(t) {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'review4-')));
  t.after(() => rm(base, { recursive: true, force: true }));
  const project = join(base, 'project');
  const home = join(base, 'home');
  const state = join(base, 'state');
  for (const directory of [join(project, '.git'), home, state]) await mkdir(directory, { recursive: true });
  let at = T0;
  let agents = 0; // a subagent id is seen once: every `change` is a new one
  const hookEnv = { LLM_ORCHESTRATOR_STATE: state, LLM_ORCHESTRATOR_SKIP_TOOLS: SKIPS };
  const hook = (id) => (payload, env = {}) => handleHook({ payload: { session_id: id, cwd: project, ...payload }, project, env: { ...hookEnv, ...env }, home, now: (at += 2000) });
  const send = hook('s1');
  const cliEnv = (session = 's1') => ({ ...cleanEnv(), HOME: home, LLM_ORCHESTRATOR_STATE: state, ...(session ? { LLM_ORCHESTRATOR_SESSION: session } : {}), CLAUDE_PROJECT_DIR: project });
  const b = {
    project, home, state, send,
    prompt: (text) => send({ hook_event_name: 'UserPromptSubmit', prompt: text }),
    shell: (command) => send({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command } }),
    read: () => send({ hook_event_name: 'PreToolUse', tool_name: 'Read', tool_input: { file_path: join(project, 'notes.txt') } }),
    stop: (message = FINISHED) => send({ hook_event_name: 'Stop', last_assistant_message: message }),
    change: () => send({ hook_event_name: 'SubagentStart', agent_id: `a-change-${(agents += 1)}`, agent_type: 'llm-orchestrator:backend-fixer' }),
    cli: (args, session = 's1') => spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', cwd: project, env: cliEnv(session) }),
    todo: (args, session = 's1') => {
      const result = spawnSync(process.execPath, [CLI, 'todo', ...args], { encoding: 'utf8', cwd: project, env: cliEnv(session) });
      assert.equal(result.status, 0, `todo ${args.join(' ')}: ${result.stderr}`);
      return result;
    },
    signal: (kind) => b.cli(['signal', '--prompt-kind', kind]),
    file: join(project, '.orchestrator-run', 'todo.json'),
    history: async () => (await readFile(join(project, '.orchestrator-run', 'history.jsonl'), 'utf8').catch(() => '')).split('\n').filter(Boolean).map((line) => JSON.parse(line)),
  };
  b.finding = (title, session = 's1') => { b.todo(['add', '--kind', 'finding', '--source', 'discovery', '--title', title], session); return title; };
  /** The entrypoint loaded (the first prompt typed), no run yet. */
  b.start = async (text = FIRST) => {
    await b.prompt(text);
    await send({ hook_event_name: 'PreToolUse', tool_name: 'Skill', tool_input: { skill: 'orchestrate-core' } });
  };
  /** A run, seen by the hook and recorded by the command: `args` are the `run start` arguments. */
  b.run = async (args) => {
    await b.shell(`llm-orchestrator run start ${args.join(' ')}`);
    const started = b.cli(['run', 'start', ...args]);
    assert.equal(started.status, 0, started.stderr);
  };
  b.typed = (type = 'INVESTIGATION') => b.run(['--type', type, '--shards', '1']);
  /** Another session of the project, with its own session id and gate state. */
  b.second = (id = 's2') => {
    const other = hook(id);
    return {
      prompt: (text) => other({ hook_event_name: 'UserPromptSubmit', prompt: text }),
      change: () => other({ hook_event_name: 'SubagentStart', agent_id: `a-other-${(agents += 1)}`, agent_type: 'llm-orchestrator:backend-fixer' }),
      stop: (message = FINISHED) => other({ hook_event_name: 'Stop', last_assistant_message: message }),
    };
  };
  return b;
}

/** Stop three times in a row: the work-items block is allowed MAX_STOP_CONTINUES times per prompt, then the turn may end. */
async function threeStops(b) {
  assert.equal(MAX_STOP_CONTINUES, 2);
  return [await b.stop(), await b.stop(), await b.stop()];
}

// ------------------------------------------------------------------ F1: the end-of-run routes

/**
 * The three ways a run ends with the session's own item still open. `end(b)` leaves the run open, the item t1 ("the item of the
 * ended run") open and keyed to the session, and the session with work of its own in the prompt (the trivial run: no stop yet).
 * `close(b)` is what ends the run, and leaves the session in a prompt with work of its own and no run open.
 */
const ROUTES = {
  trivial: {
    label: 'a trivial run the gate closed at its first turn end',
    async end(b) {
      await b.prompt(FIRST);
      await b.run(['--trivial', 'typo']);
      await b.change();
      b.finding('the item of the ended run');
    },
    async close(b) {
      assert.equal(blocked(await b.stop()), true, 'control: the trivial run\'s own turn end is blocked on the item (and closes the run)');
      await b.prompt(NEW_REQUEST);
      await b.change();
    },
  },
  light: {
    label: 'a light run the next real prompt closed',
    async end(b) {
      await b.prompt(ROTATE_FIRST);
      await b.run(['--light', '--type', 'BUG_FIX']);
      await b.read();
      await b.change();
      b.finding('the item of the ended run');
    },
    async close(b) {
      await b.prompt(NEW_REQUEST);
      await b.change();
    },
  },
  rotation: {
    label: 'a typed run rotated by `signal --prompt-kind new`',
    async end(b) {
      await b.start(ROTATE_FIRST);
      await b.typed('BUG_FIX');
      await b.read();
      b.finding('the item of the ended run');
    },
    async close(b) {
      await b.prompt(ROTATE_OTHER);
      const signalled = b.signal('new');
      assert.equal(signalled.status, 0, signalled.stderr);
      assert.match(signalled.stdout, /rotated/, 'the run was rotated (the premise of this test)');
      await b.change();
    },
  },
};

/** The typed run the session opens in the prompt after the ended run. */
async function openNext(b) {
  await b.send({ hook_event_name: 'PreToolUse', tool_name: 'Skill', tool_input: { skill: 'orchestrate-core' } });
  await b.typed('INVESTIGATION');
}

for (const [name, route] of Object.entries(ROUTES)) {
  test(`F1 ${name}: the session's own open item still blocks its turn end after ${route.label}: two blocks, then the turn may end`, async (t) => {
    const b = await bench(t);
    await route.end(b);
    // A trivial run closes at its first turn end, which is the first of the three stops of this prompt.
    if (name !== 'trivial') await route.close(b);
    const stops = await threeStops(b);
    assert.deepEqual(stops.map(blocked), [true, true, false],
      `the item was added by this session and is still open (blocks: ${stops.map((stop) => (blocked(stop) ? 'block' : 'allow')).join(', ')})`);
    assert.match(stops[0].reason, WORK_ITEMS);
    assert.match(stops[0].reason, /the item of the ended run/);
  });

  test(`F1 ${name}: a typed run the session opens next is held at \`run close\` by the item left by ${route.label}`, async (t) => {
    const b = await bench(t);
    await route.end(b);
    await route.close(b);
    await openNext(b);
    const closing = refusal(await b.shell('llm-orchestrator run close'));
    assert.ok(closing, 'the session\'s own item is still open: nothing stays unfinished');
    assert.match(closing, /the item of the ended run/);
  });

  // Review round 5 (B1): a replacing start is never refused over the session's items; `run close` still holds them. Ownership redesign
  // (advisor card s-cfdf0faaa6): the carry note is gone, so the start says nothing about carrying the item (tests/own1.test.mjs C6).
  test(`F1 ${name}: the same item does not refuse a replacing \`run start\` of that next typed run, which says nothing about carrying it, and it still holds the close`, async (t) => {
    const b = await bench(t);
    await route.end(b);
    await route.close(b);
    await openNext(b);
    const hook = await b.shell('llm-orchestrator run start --type INVESTIGATION --shards 1');
    assert.equal(refusal(hook), null, 'a replacing start is allowed while the session\'s own item is open');
    assert.doesNotMatch(said(hook), /carr(y|ies|ied) over/i);
    assert.equal(b.cli(['run', 'start', '--type', 'INVESTIGATION', '--shards', '1']).status, 0);
    assert.match(refusal(await b.shell('llm-orchestrator run close')) ?? '', /the item of the ended run/, 'the item still holds the new run\'s close');
  });

  test(`F1 ${name} control: another session's turn end is not blocked by the item (it is the first session's)`, async (t) => {
    const b = await bench(t);
    await route.end(b);
    await route.close(b);
    const s2 = b.second('s2');
    await s2.prompt(NEW_REQUEST);
    await s2.change();
    const answer = await s2.stop();
    assert.ok(!(blocked(answer) && WORK_ITEMS.test(answer.reason)), `s2 is blocked by s1's item: ${answer?.reason ?? ''}`);
  });

  test(`F1 ${name} control: once the item is done, the turn may end and the next typed run closes`, async (t) => {
    const b = await bench(t);
    await route.end(b);
    await route.close(b);
    b.todo(['done', 't1', '--evidence', 'checked']);
    const answer = await b.stop();
    assert.ok(!(blocked(answer) && WORK_ITEMS.test(answer.reason)), `a finished item blocks: ${answer?.reason ?? ''}`);
    await openNext(b);
    assert.equal(refusal(await b.shell('llm-orchestrator run close')), null, 'nothing is open any more');
  });
}

test('F1 rotation: the history row of the `rotated` close carries the run\'s todo counts, as every other close does', async (t) => {
  const b = await bench(t);
  await ROUTES.rotation.end(b);
  b.finding('a second item of the run');
  b.todo(['done', 't2', '--evidence', 'checked']);
  await ROUTES.rotation.close(b);
  const rows = (await b.history()).filter((row) => row.closed_by === 'rotated');
  assert.equal(rows.length, 1, 'one rotated row');
  assert.equal(rows[0].todo_open, 1, 'the item left open');
  assert.equal(rows[0].todo_done, 1, 'the item finished');
});

test('F1 rotation control: the `rotated` row of a run with no items has no todo counts', async (t) => {
  const b = await bench(t);
  await b.start(ROTATE_FIRST);
  await b.typed('BUG_FIX');
  await b.read();
  await ROUTES.rotation.close(b);
  const rows = (await b.history()).filter((row) => row.closed_by === 'rotated');
  assert.equal(rows.length, 1);
  for (const field of ['todo_open', 'todo_done', 'todo_dropped', 'todo_handoff']) assert.equal(field in rows[0], false, field);
});

test('F1 light: the prompt that closes a light run still gets the work-items nudge when an item is open (the item\'s title and `todo add`)', async (t) => {
  const b = await bench(t);
  await ROUTES.light.end(b);
  const note = said(await b.prompt(NEW_REQUEST));
  assert.match(note, /the item of the ended run/);
  assert.match(note, /todo add/);
});

test('F1 light control: the same prompt with no item open gets no nudge', async (t) => {
  const b = await bench(t);
  await b.prompt(ROTATE_FIRST);
  await b.run(['--light', '--type', 'BUG_FIX']);
  await b.read();
  assert.doesNotMatch(said(await b.prompt(NEW_REQUEST)), /todo add/);
});

test('F1 rotation control: the prompt that rotated the run was nudged about the item (the typed run was still open at that prompt)', async (t) => {
  const b = await bench(t);
  await ROUTES.rotation.end(b);
  const note = said(await b.prompt(ROTATE_OTHER));
  assert.match(note, /the item of the ended run/);
});

// ------------------------------------------------------------------ F2: a user-owned decision beside a bare offer is `asks`

const OWNED = [
  'Pick option A or B.',
  'Choose between rollback and patch.',
  'I\'d have to delete the user records.',
  'We\'d need to run the migration on production.',
  'Fixing this deletes the audit log.',
  'Fixing it deploys to production.',
  'The only fix is to wipe the staging database.',
  'The fix rewrites git history.',
  'Deploying would wipe prod.',
  // The English form of the former Romanian row (the orchestrator speaks English; the model maps the user's language onto it).
  'I should remove the column from production.',
];
// Sample input; the orchestrator has no lexicon. Beside a non-English offer the closing reads by structure only.
const OWNED_RO = ['Ar trebui să elimin coloana din producție.'];

for (const sentence of OWNED) {
  test(`F2: "${sentence}" before a bare offer is asks`, () => {
    assert.equal(turnEndSignal(`${sentence} Want me to fix it?`), 'asks');
  });
  test(`F2: "${sentence}" after a bare offer is asks`, () => {
    assert.equal(turnEndSignal(`Want me to fix it? ${sentence}`), 'asks');
  });
  test(`F2: "${sentence}" between the findings and a bare offer is asks`, () => {
    assert.equal(turnEndSignal(`Two defects remain: the cache never expires and the retry loop has no cap. ${sentence} Want me to fix it?`), 'asks');
  });
}

for (const sentence of OWNED_RO) {
  test(`F2 (non-English sample): "${sentence}" before a bare offer in another language reads question (it ends in a question mark)`, () => {
    assert.equal(turnEndSignal(`${sentence} Vrei să le repar?`), 'question');
  });
  test(`F2 (non-English sample): "${sentence}" after a bare offer in another language reads null (no question mark at the end)`, () => {
    assert.equal(turnEndSignal(`Vrei să le repar? ${sentence}`), null);
  });
}

test('F2 control: a bare offer with nothing beside it that is the user\'s stays defers', () => {
  assert.equal(turnEndSignal('Two defects remain: the cache never expires and the retry loop has no cap. Want me to fix them?'), 'defers');
  // Sample input; the orchestrator has no lexicon: the same closing in Romanian reads question, never defers.
  assert.equal(turnEndSignal('Am găsit 2 defecte: cache-ul nu expiră și bucla de retry nu are limită. Vrei să le repar?'), 'question');
});

// ------------------------------------------------------------------ F3: a counter above the cap is exhausted, not absent

const LEDGER = '.orchestrator-run';

async function counterBench(t, counter) {
  const project = await realpath(await mkdtemp(join(tmpdir(), 'review4-counter-')));
  t.after(() => rm(project, { recursive: true, force: true }));
  await mkdir(join(project, '.git'), { recursive: true });
  const todo = await import('../lib/todo.mjs');
  const first = await todo.addItem(project, { kind: 'finding', source: 'discovery', title: 'the first item' });
  assert.equal(first.id, 't1');
  await todo.addItem(project, { kind: 'finding', source: 'discovery', title: 'the second item' });
  await writeFile(join(project, LEDGER, 'todo.next'), `${counter}\n`);
  return { project, todo, first };
}

for (const counter of ['1000000001', '99999999999']) {
  test(`F3: with a counter file of ${counter} (above the cap) \`todo add\` refuses with a message that names the counter, and no id is given`, async (t) => {
    const { project, todo } = await counterBench(t, counter);
    await assert.rejects(
      () => todo.addItem(project, { kind: 'finding', source: 'discovery', title: 'one too many' }),
      (error) => { assert.match(error.message, /counter/i); return true; },
    );
    const ids = (await todo.listItems(project, { all: true })).map((item) => item.id);
    assert.deepEqual(ids, ['t1', 't2'], 'nothing was added under a number that falls back to the list');
  });

  test(`F3: the same through the CLI: \`todo add\` exits non-zero and says why (counter ${counter})`, async (t) => {
    const { project } = await counterBench(t, counter);
    const added = spawnSync(process.execPath, [CLI, 'todo', 'add', '--kind', 'finding', '--title', 'one too many'], { encoding: 'utf8', cwd: project, env: { ...cleanEnv(), HOME: project, CLAUDE_PROJECT_DIR: project } });
    assert.notEqual(added.status, 0, added.stdout);
    assert.match(`${added.stderr}${added.stdout}`, /counter/i);
  });

  test(`F3 control: \`done\` and \`drop\` still work with a counter of ${counter}`, async (t) => {
    const { project, todo } = await counterBench(t, counter);
    const done = await todo.doneItem(project, 't1', { evidence: 'checked' });
    assert.equal(done.status, 'done');
    const dropped = await todo.dropItem(project, 't2', { reason: 'not needed' });
    assert.equal(dropped.status, 'dropped');
  });
}

test('F3 control: a counter file of 999999999 (at the cap) still gives its last id, then refuses', async (t) => {
  const { project, todo } = await counterBench(t, '999999999');
  const last = await todo.addItem(project, { kind: 'finding', source: 'discovery', title: 'the last id' });
  assert.equal(last.id, 't999999999');
  await assert.rejects(() => todo.addItem(project, { kind: 'finding', source: 'discovery', title: 'past the last id' }), /counter/i);
});
