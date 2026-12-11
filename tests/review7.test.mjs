// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// RED-phase spec, review round 7 (the re-review of round 6, APPROVE with four findings that are fixed now). What this file pins:
//   F1  the end-turn classifier (EN_OBJECT): a bare offer with a pronoun object, "Want me to fix that?",
//       "Want me to fix this?", "Want me to fix that too?", "Want me to fix this also?", after a plain defect description is
//       `defers`. AMENDED by the language-neutral rule: the non-English offers of F1 now read `question` (structure only, no lexicon). Beside a user-owned
//       neighbour (a choice, an approval, a fix that acts on users) the same offers stay `asks` (marked controls, passing today).
//       The offers the earlier rounds fixed keep their answers (tests/review6, review5, review3, review2-defers, stop-defers).
//   F2  the carry cap. A replacing `run start` records the unkeyed open item ids on the session (`todo_carried`); today only the first
//       50 are kept, so with 52 open items the last two escape the Stop block and `run close`, and the note names 52 while the session
//       holds 50. Design: the cap is the item cap (200, as MAX_PENDING), so no open item can be dropped; the schema says maxItems 200.
//   F3  on an unkeyed harness (the CLI shell of Codex/OpenCode/Kilo has no session key, so `todo add` writes an item that follows the
//       run id) an open item escapes the session when its run ends by any path but a replacing `run start`: a rotation
//       (`signal --prompt-kind new`), a light run the next prompt closes, a trivial run the gate closes at the turn end. Design: record
//       `todo_carried` whenever a run ends, by any path. Pinned: after each, Stop with own work is blocked with the work-items block
//       (at most 2) and the next typed run's `run close` is refused naming the item. The keyed variants are marked controls.
//   AMENDED by the ownership redesign (advisor card s-cfdf0faaa6): F2 and the unkeyed variants of F3 (with the F3 schema test) are
//       retired, the carry design they pinned is deleted; F1, the keyed F3 controls, the F3 other-session control and F4 stay.
//   F4  `todo list` (also `--all`, `--json`) with .orchestrator-run/todo.json a DIRECTORY raises the same clear error as `todo add`
//       ("is a directory, not a file", naming todo.json) and exits non-zero. NOTE: this contradicts the control in
//       tests/review6.test.mjs ("`todo list` with todo.json a DIRECTORY exits 0, shows no items"); that test is not edited here.
// Everything goes through the real gate (`handleHook`), the real classifier and the real CLI in a temporary project with its own state and home.
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { handleHook, turnEndSignal } from '../lib/flow-gate.mjs';
import { skippableIds } from '../lib/tool-use.mjs';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const CLI = join(ROOT, 'bin', 'llm-orchestrator.mjs');
const T0 = Date.parse('2026-12-09T10:00:00Z');
const SKIPS = skippableIds().join(',');

const FIRST = 'investigate why the nightly export of the invoices is slow on large accounts';
/** A real second request: more than a confirmation, about something else. */
const NEW_REQUEST = 'please also add a CSV download button to the invoices page for the finance team';
const ROTATE_FIRST = 'fix the checkout total rounding in the cart';
/** Shares no content word with ROTATE_FIRST: the gate suspects another topic, and the model's `signal --prompt-kind new` rotates the run. */
const ROTATE_OTHER = 'rewrite the invoice renderer for the billing emails';
const SMALL = 'fix a typo in the readme file of the export tool please';
const FINISHED = 'Done. All 300 tests pass.';
const WORK_ITEMS = /Work items are still open/;

const said = (answer) => answer?.hookSpecificOutput?.additionalContext ?? '';
const refusal = (answer) => (answer?.hookSpecificOutput?.permissionDecision === 'deny' ? answer.hookSpecificOutput.permissionDecisionReason : null);
const blocked = (answer) => answer?.decision === 'block';
const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('LLM_ORCHESTRATOR_') && !name.startsWith('CLAUDE') && name !== 'XDG_STATE_HOME'));

/** A temporary project, as tests/review6.test.mjs (the clock moves 2 s per hook call). */
async function bench(t) {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'review7-')));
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
    stop: (message = FINISHED, extra = {}, env = {}) => send({ hook_event_name: 'Stop', last_assistant_message: message, ...extra }, env),
    change: () => send({ hook_event_name: 'SubagentStart', agent_id: 'a-change', agent_type: 'llm-orchestrator:backend-fixer' }),
    cli: (args, session = 's1') => spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', cwd: project, env: cliEnv(session) }),
    todo: (args, session = 's1') => {
      const result = spawnSync(process.execPath, [CLI, 'todo', ...args], { encoding: 'utf8', cwd: project, env: cliEnv(session) });
      assert.equal(result.status, 0, `todo ${args.join(' ')}: ${result.stderr}`);
      return result;
    },
    file: join(project, '.orchestrator-run', 'todo.json'),
    skill: () => send({ hook_event_name: 'PreToolUse', tool_name: 'Skill', tool_input: { skill: 'orchestrate-core' } }),
  };
  b.finding = (title, session = 's1') => { b.todo(['add', '--kind', 'finding', '--source', 'discovery', '--title', title], session); return title; };
  /** The entrypoint loaded (the first prompt typed), no run yet. */
  b.start = async (text = FIRST) => {
    await b.prompt(text);
    await b.skill();
  };
  /** A run, seen by the hook and recorded by the command. */
  b.run = async (args) => {
    await b.shell(`llm-orchestrator run start ${args.join(' ')}`);
    const started = b.cli(['run', 'start', ...args]);
    assert.equal(started.status, 0, started.stderr);
  };
  b.typed = (type = 'INVESTIGATION') => b.run(['--type', type, '--shards', '1']);
  b.replace = async (type = 'BUG_FIX') => {
    const hook = await b.shell(`llm-orchestrator run start --type ${type} --shards 1`);
    const started = refusal(hook) ? null : b.cli(['run', 'start', '--type', type, '--shards', '1']);
    return { hook, started, refused: refusal(hook), said: `${said(hook)}\n${started?.stdout ?? ''}` };
  };
  return b;
}

const todoBlocks = (answers) => answers.filter((answer) => blocked(answer) && WORK_ITEMS.test(answer.reason ?? '')).length;
const describe = (answers) => answers.map((answer) => (blocked(answer) ? (WORK_ITEMS.test(answer.reason) ? 'todo' : `other: ${answer.reason?.slice(0, 50)}`) : 'allow')).join(', ');

// ------------------------------------------------------------------ F1: pronoun-object offers are bare offers

const CORPUS_MISSES = [
  ['EN', 'Tests: 41 passed, 2 failed. The failures come from my change to the parser: it no longer handles trailing commas. Want me to fix that?'],
  ['EN', 'The fix works for the happy path, but the empty-list case still crashes. Want me to fix that too?'],
  ['EN', 'The import script skips rows with a BOM in the header. Want me to fix this?'],
];
for (const [language, message] of CORPUS_MISSES) {
  test(`F1 corpus (${language}): "...${message.slice(-60)}" defers`, () => {
    assert.equal(turnEndSignal(message), 'defers');
  });
}
// AMENDED by the language-neutral rule (the orchestrator speaks English; the model maps the user's language onto it): the fourth
// corpus row, a non-English bare offer, is no longer read by a lexicon. Ending in a question mark, it is the structural `question`.
// The sentence below is an INPUT SAMPLE (data), not a word the orchestrator knows.
const CORPUS_FOREIGN = 'Handler-ul de webhook scrie \u00een log tot payload-ul, inclusiv adresa de email. S\u0103 repar asta?';
test('F1 corpus (non-English): a bare offer in another language that ends in a question mark reads question, never defers', () => {
  assert.equal(turnEndSignal(CORPUS_FOREIGN), 'question');
});

const LEAD = 'The handler swallows the error.';
const OFFERS = ['Want me to fix that?', 'Want me to fix this?', 'Want me to fix that too?', 'Want me to fix this also?'];
// A user-owned neighbour: a choice, an approval, a fix that acts on users (the strong cues of tests/review6.test.mjs).
const NEIGHBOURS = ['Pick option A or B.', 'Your approval is needed first.', 'The fix will reset all user passwords.'];

for (const offer of OFFERS) {
  test(`F1: "${offer}" after a plain defect sentence is a bare offer (defers)`, () => {
    assert.equal(turnEndSignal(`${LEAD} ${offer}`), 'defers');
  });
  test(`F1: "${offer}" before a plain defect sentence is a bare offer (defers)`, () => {
    assert.equal(turnEndSignal(`${offer} ${LEAD}`), 'defers');
  });
  for (const neighbour of NEIGHBOURS) {
    test(`F1 control [passes today]: "${offer}" beside the user-owned "${neighbour}" stays asks`, () => {
      assert.equal(turnEndSignal(`${LEAD} ${neighbour} ${offer}`), 'asks');
    });
  }
}
// AMENDED by the language-neutral rule: the non-English offers of F1 (and their user-owned neighbours) are read by structure only.
// Any closing in another language that ends in a question mark is `question`, never `defers` and never `asks` by a word list; the
// Stop hook's one `question` nudge tells the model to fix its own defect now, or to put a user-owned decision to the question tool.
// The sentences are INPUT SAMPLES (data), written with escapes so this file holds no lexicon either.
const LEAD_FOREIGN = 'Handler-ul \u00eenghite eroarea.';
const OFFERS_FOREIGN = ['S\u0103 repar asta?', 'Vrei s\u0103 repar asta?'];
const NEIGHBOURS_FOREIGN = ['Alege varianta A sau B.', 'Fixul va deloga to\u021bi utilizatorii.'];
for (const [index, offer] of OFFERS_FOREIGN.entries()) {
  test(`F1 (non-English offer ${index + 1}): a bare offer after a plain defect sentence reads question, never defers`, () => {
    assert.equal(turnEndSignal(`${LEAD_FOREIGN} ${offer}`), 'question');
  });
  for (const [other, neighbour] of NEIGHBOURS_FOREIGN.entries()) {
    test(`F1 (non-English offer ${index + 1}, neighbour ${other + 1}): beside another sentence it still reads question, never defers`, () => {
      assert.equal(turnEndSignal(`${LEAD_FOREIGN} ${neighbour} ${offer}`), 'question');
    });
  }
}

// ------------------------------------------------------------------ F2: retired
// F2 (the carry cap) is retired by the ownership redesign (advisor card s-cfdf0faaa6): there is no carry record and no carry note any
// more (`todo_carried` is deleted from the session and the schema), and unkeyed items hold no session, so a cap on carried ids has
// nothing to cap. tests/own1.test.mjs C5 pins that a replacing start over unkeyed items claims nothing and holds nothing.

// ------------------------------------------------------------------ F3: an item is held after its run ends by any path

const ITEM = 'unkeyed-item-held-after-run-end';

/**
 * Each way a run ends while an item is open. `end` leaves the session with no run and the item still open; `next` is the typed
 * run the session opens afterwards (a skill load, then `run start`).
 */
const ENDINGS = {
  'a rotation (`signal --prompt-kind new`)': async (b, keyed) => {
    await b.start(ROTATE_FIRST);
    await b.typed('BUG_FIX');
    await b.read();
    b.finding(ITEM, keyed ? 's1' : null);
    await b.prompt(ROTATE_OTHER);
    const signalled = b.cli(['signal', '--prompt-kind', 'new']);
    assert.equal(signalled.status, 0, signalled.stderr);
    assert.match(`${signalled.stdout}${signalled.stderr}`, /rotated/i, 'the run was not rotated');
  },
  'a light run the next prompt closes': async (b, keyed) => {
    await b.prompt(SMALL);
    await b.run(['--light', '--type', 'BUG_FIX']);
    b.finding(ITEM, keyed ? 's1' : null);
    await b.prompt(NEW_REQUEST);
  },
  'a trivial run the gate closes at the turn end': async (b, keyed) => {
    await b.prompt(SMALL);
    await b.run(['--trivial', 'typo']);
    b.finding(ITEM, keyed ? 's1' : null);
    // The turn end closes the trivial run (and may block on the item); the next request is a new prompt.
    await b.stop();
    await b.prompt(NEW_REQUEST);
  },
};

// The unkeyed variants are retired by the ownership redesign: an item blocks only the session whose key it carries, so an unkeyed item
// is visible only and holds nothing after any ending (tests/own1.test.mjs C7 pins that inverse). The keyed controls stay.
for (const [mode, keyed] of [['keyed item (control: the same behaviour)', true]]) {
  const control = keyed ? ' [control, passes today]' : '';
  for (const [label, end] of Object.entries(ENDINGS)) {
    test(`F3 ${mode}, after ${label}: Stop with own work is blocked with the work-items block, at most 2${control}`, async (t) => {
      const b = await bench(t);
      await end(b, keyed);
      await b.read();
      await b.change();
      const answers = [await b.stop(), await b.stop(), await b.stop()];
      assert.equal(todoBlocks(answers), 2, `blocks by stop: ${describe(answers)}`);
      assert.match(answers.find((answer) => blocked(answer))?.reason ?? '', new RegExp(ITEM), 'the block does not name the item');
    });

    test(`F3 ${mode}, after ${label}: the next typed run's \`run close\` is refused naming the item, and \`todo done\` releases it${control}`, async (t) => {
      const b = await bench(t);
      await end(b, keyed);
      await b.skill();
      await b.typed('INVESTIGATION');
      await b.read();
      const closing = refusal(await b.shell('llm-orchestrator run close')) ?? '';
      assert.match(closing, new RegExp(ITEM), `the close of the next run is not held by the item: ${closing || 'allowed'}`);
      b.todo(['done', 't1', '--evidence', 'checked'], keyed ? 's1' : null);
      assert.doesNotMatch(refusal(await b.shell('llm-orchestrator run close')) ?? '', new RegExp(ITEM), 'a settled item still holds the close');
    });
  }
}

test('F3 control [passes today]: an item another session opened is not held by this session after its run is rotated', async (t) => {
  const b = await bench(t);
  await b.start(ROTATE_FIRST);
  await b.typed('BUG_FIX');
  await b.read();
  b.finding('owned-by-another-session', 's2');
  await b.prompt(ROTATE_OTHER);
  const signalled = b.cli(['signal', '--prompt-kind', 'new']);
  assert.match(signalled.stdout, /rotated/i, 'the run was not rotated (the premise of this test)');
  await b.read();
  await b.change();
  assert.equal(todoBlocks([await b.stop(), await b.stop()]), 0, 'another session\'s item blocks this session\'s turn end');
});

// 'F3 schema' is retired with F3's unkeyed variants: the session records no carried ids any more.

// ------------------------------------------------------------------ F4: `todo list` over a directory

const DIRECTORY_ERROR = /is a directory, not a file/;
for (const flags of [[], ['--all'], ['--json'], ['--all', '--json']]) {
  test(`F4: \`todo list ${flags.join(' ')}\` with todo.json a DIRECTORY exits non-zero with the same clear error as \`todo add\`, naming todo.json`.replace('  ', ' '), async (t) => {
    const b = await bench(t);
    await mkdir(b.file, { recursive: true });
    const add = b.cli(['todo', 'add', '--kind', 'task', '--title', 'written-over-a-directory']);
    assert.notEqual(add.status, 0, 'control: `todo add` over a directory must fail');
    assert.match(add.stderr, DIRECTORY_ERROR, `control: the add error is not the clear one: ${add.stderr}`);
    const result = b.cli(['todo', 'list', ...flags]);
    const text = `${result.stdout}${result.stderr}`;
    assert.doesNotMatch(text, /EISDIR|illegal operation/, `a raw filesystem error reaches the user: ${text}`);
    assert.notEqual(result.status, 0, `the list over a directory exits ${result.status}: ${text}`);
    assert.match(result.stderr, /todo\.json/, `the error does not name todo.json: ${result.stderr}`);
    assert.match(result.stderr, DIRECTORY_ERROR, `the error is not the add's: ${result.stderr}`);
  });
}
