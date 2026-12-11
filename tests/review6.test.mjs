// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// RED-phase spec, review round 6 (the re-review of round 5, BLOCK). What this file pins:
//   B1  a REPLACING `run start` carries the session's open work items over, also when the item has NO session key (the CLI shell of
//       Codex/OpenCode/Kilo has none of LLM_ORCHESTRATOR_SESSION / CLAUDE_CODE_SESSION_ID / CLAUDE_SESSION_ID, so `todo add` writes an
//       item that follows the run id). Today the replacement orphans it: Stop does not block, the new run's `run close` is allowed and the
//       carry note ("carries over") lies. Design: the gate records the carried open ids on the session (a field with "carr" in its name,
//       e.g. `todo_carried`) and the stop / close / start reads accept them. Pinned: (a) Stop with own work blocks with the work-items
//       block (at most 2), (b) the new run's `run close` is refused naming the item, (c) a second replacing start still holds it,
//       (d) `todo done` releases it, (e) the carry note says it carries over and names the title; a keyed item behaves identically
//       (marked controls, passing today); the session file with the new field validates against schemas/flow-ledger.schema.json.
//       AMENDED by the ownership redesign (advisor card s-cfdf0faaa6): an item blocks only the session whose key it carries, and the
//       carry code is deleted. The unkeyed holding tests, the carry-note tests and the schema test are retired (see the notes at each);
//       the keyed controls and the release by `todo done` stay. The `todo list` directory control follows review7 F4.
//   M2  the end-turn classifier (OWNED_ACTION_PARTS / PROPOSALS / laysOutChoices): when ambiguous prefer `defers` (the deferNudge already
//       tells the model to ask through the question tool about choices and irreversible actions). Plain defect descriptions ("It will
//       charge the card twice.", "Clearing the browser cache fixes it locally, but the real bug is the missing TTL.") beside a bare offer
//       are `defers`; strong cues stay `asks`. Also one false `defers` ("Deploying it to production needs a maintenance window.").
//   nit offers recognised as bare offers: "Want me to fix both?", "Fix them?", "Want me to clean them up?", ... after a plain defect sentence.
//   AMENDED by the language-neutral rule (the orchestrator speaks English; the model maps the user's language onto it): the Romanian
//       cases are sample input; a closing that ends in a question mark reads `question`, one without reads null; English controls
//       pin each behaviour they covered.
//   nit `todo` with .orchestrator-run/todo.json a DIRECTORY: `todo list` already reads it as empty (marked control); `todo add` died with a raw
//       EISDIR rename error: pinned as "no raw EISDIR; either it succeeds, or it exits non-zero with a message naming todo.json".
// Review5 tests this contradicts (not edited here; the fixer amends them as an acknowledged limit): see the report; the definite ones are
// the three M1 OWNED sentences "It will reset all user passwords.", "Deleting the stale branches fixes it." and "Two approaches: patch the
// client or the server." (each in 3 positions) in tests/review5.test.mjs.
// Everything goes through the real gate (`handleHook`), the real classifier and the real CLI in a temporary project with its own state and home.
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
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
const FINISHED = 'Done. All 300 tests pass.';
const WORK_ITEMS = /Work items are still open/;
const CARRIES = /carr(y|ies|ied) over/i;

const said = (answer) => answer?.hookSpecificOutput?.additionalContext ?? '';
const refusal = (answer) => (answer?.hookSpecificOutput?.permissionDecision === 'deny' ? answer.hookSpecificOutput.permissionDecisionReason : null);
const blocked = (answer) => answer?.decision === 'block';
const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('LLM_ORCHESTRATOR_') && !name.startsWith('CLAUDE') && name !== 'XDG_STATE_HOME'));

/** A temporary project, as tests/review4.test.mjs (the clock moves 2 s per hook call). */
async function bench(t) {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'review6-')));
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
    edit: (name) => send({ hook_event_name: 'PreToolUse', tool_name: 'Edit', tool_input: { file_path: join(project, name), old_string: 'a', new_string: 'b' } }),
    stop: (message = FINISHED, extra = {}, env = {}) => send({ hook_event_name: 'Stop', last_assistant_message: message, ...extra }, env),
    change: () => send({ hook_event_name: 'SubagentStart', agent_id: 'a-change', agent_type: 'llm-orchestrator:backend-fixer' }),
    cli: (args, session = 's1') => spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', cwd: project, env: cliEnv(session) }),
    todo: (args, session = 's1') => {
      const result = spawnSync(process.execPath, [CLI, 'todo', ...args], { encoding: 'utf8', cwd: project, env: cliEnv(session) });
      assert.equal(result.status, 0, `todo ${args.join(' ')}: ${result.stderr}`);
      return result;
    },
    file: join(project, '.orchestrator-run', 'todo.json'),
    items: async () => JSON.parse(await readFile(join(project, '.orchestrator-run', 'todo.json'), 'utf8')).items,
    skill: () => send({ hook_event_name: 'PreToolUse', tool_name: 'Skill', tool_input: { skill: 'orchestrate-core' } }),
  };
  b.finding = (title) => { b.todo(['add', '--kind', 'finding', '--source', 'discovery', '--title', title]); return title; };
  b.task = (title) => { b.todo(['add', '--kind', 'task', '--title', title]); return title; };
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
  /** The replacing start of a typed run: the hook's answer, then (if it was allowed) the command. */
  b.replace = async (type = 'BUG_FIX') => {
    const hook = await b.shell(`llm-orchestrator run start --type ${type} --shards 1`);
    const started = refusal(hook) ? null : b.cli(['run', 'start', '--type', type, '--shards', '1']);
    return { hook, started, refused: refusal(hook), said: `${said(hook)}\n${started?.stdout ?? ''}` };
  };
  return b;
}


// ------------------------------------------------------------------ B1: items with no session key are carried over a replacing start

const TITLE = 'cache-never-expires-held-over';
const todoBlocks = (answers) => answers.filter((answer) => blocked(answer) && WORK_ITEMS.test(answer.reason ?? '')).length;

/** An INVESTIGATION run A with one finding opened by the CLI (keyed to the session, or not: the shell of Codex/OpenCode/Kilo has no key). */
async function runWithItem(b, keyed) {
  await b.start();
  await b.typed('INVESTIGATION');
  await b.read();
  b.todo(['add', '--kind', 'finding', '--source', 'discovery', '--title', TITLE], keyed ? 's1' : null);
  return (id) => b.todo(['done', id, '--evidence', 'checked'], keyed ? 's1' : null);
}

// Ownership redesign (advisor card s-cfdf0faaa6): an item blocks only the session whose key it carries. The unkeyed variants of the
// three holding tests below pinned the deleted carry design (`todo_carried`); they are retired, and tests/own1.test.mjs C5 pins the
// inverse (an unkeyed item never holds). The keyed controls, the release by `todo done` (both modes) and "no carry claim" stay.
for (const [mode, keyed] of [['unkeyed item', false], ['keyed item (control: the same behaviour)', true]]) {
  const control = keyed ? ' [control, passes today]' : '';

  if (keyed) test(`B1 ${mode}: after a replacing start, Stop with own work is blocked with the work-items block, at most 2${control}`, async (t) => {
    const b = await bench(t);
    await runWithItem(b, keyed);
    const { refused } = await b.replace('BUG_FIX');
    assert.equal(refused, null, `the replacement is refused: ${refused}`);
    await b.read();
    await b.change();
    const answers = [await b.stop(), await b.stop(), await b.stop()];
    assert.equal(todoBlocks(answers), 2, `blocks by stop: ${answers.map((answer) => (blocked(answer) ? (WORK_ITEMS.test(answer.reason) ? 'todo' : `other: ${answer.reason?.slice(0, 50)}`) : 'allow')).join(', ')}`);
    assert.match(answers[0].reason ?? '', new RegExp(TITLE), 'the block does not name the carried item');
  });

  if (keyed) test(`B1 ${mode}: the new run's \`run close\` is refused naming the item${control}`, async (t) => {
    const b = await bench(t);
    await runWithItem(b, keyed);
    const { refused } = await b.replace('BUG_FIX');
    assert.equal(refused, null, `the replacement is refused: ${refused}`);
    const closing = refusal(await b.shell('llm-orchestrator run close')) ?? '';
    assert.match(closing, new RegExp(TITLE), `the close of the new run is not held by the carried item: ${closing || 'allowed'}`);
  });

  if (keyed) test(`B1 ${mode}: after a SECOND replacing start the item still holds the close and the turn end${control}`, async (t) => {
    const b = await bench(t);
    await runWithItem(b, keyed);
    assert.equal((await b.replace('BUG_FIX')).refused, null);
    const second = await b.replace('REFACTOR');
    assert.equal(second.refused, null, `the second replacement is refused: ${second.refused}`);
    const closing = refusal(await b.shell('llm-orchestrator run close')) ?? '';
    assert.match(closing, new RegExp(TITLE), `the close of the third run is not held by the carried item: ${closing || 'allowed'}`);
    await b.read();
    await b.change();
    const answer = await b.stop();
    assert.equal(blocked(answer), true, 'the turn end of the third run is not held');
    assert.match(answer.reason ?? '', WORK_ITEMS);
  });

  test(`B1 ${mode}: after \`todo done\` nothing holds (close and turn end are free)${control}`, async (t) => {
    const b = await bench(t);
    const done = await runWithItem(b, keyed);
    assert.equal((await b.replace('BUG_FIX')).refused, null);
    done('t1');
    assert.doesNotMatch(refusal(await b.shell('llm-orchestrator run close')) ?? '', new RegExp(TITLE), 'a settled item still holds the close');
    await b.read();
    await b.change();
    assert.equal(todoBlocks([await b.stop(), await b.stop()]), 0, 'a settled item still blocks the turn end');
  });

  // The carry note is deleted: a replacing start claims no carry, keyed or not (tests/own1.test.mjs C5, C6).
  test(`B1 ${mode}: the replacing start says nothing about carrying the item over (the carry note is gone)`, async (t) => {
    const b = await bench(t);
    await runWithItem(b, keyed);
    const { refused, said: text } = await b.replace('BUG_FIX');
    assert.equal(refused, null, `the replacement is refused: ${refused}`);
    assert.doesNotMatch(text, CARRIES, `the start answer claims the item carries over: ${text}`);
  });
}

test('B1 control [passes today]: an item another session opened is not carried: the replacing start says nothing about carrying over', async (t) => {
  const b = await bench(t);
  await b.start();
  await b.typed('INVESTIGATION');
  await b.read();
  b.todo(['add', '--kind', 'finding', '--source', 'discovery', '--title', 'owned-by-another-session'], 's2');
  const { refused, said: text } = await b.replace('BUG_FIX');
  assert.equal(refused, null, `the replacement is refused: ${refused}`);
  assert.doesNotMatch(text, CARRIES, `a note says another session's item carries over: ${text}`);
  assert.doesNotMatch(refusal(await b.shell('llm-orchestrator run close')) ?? '', /owned-by-another-session/, "another session's item holds this session's close");
});

// Retired by the ownership redesign: 'B1 unkeyed: the carry note is not a lie ...' (there is no carry note; an unkeyed item holds
// nothing, tests/own1.test.mjs C5) and 'B1 schema: ... records the carried ids ...' (the carried-ids field is deleted from the session
// and from schemas/flow-ledger.schema.json).

// ------------------------------------------------------------------ M2: when ambiguous, prefer `defers`

const FINDINGS = 'Two defects remain: the cache never expires and the retry loop has no cap.';
const OFFER = 'Want me to fix it?';
const OFFER_RO = 'Vrei să le repar?'; // sample input; the orchestrator has no lexicon

function inThreePositions(sentence, offer, expected, label) {
  test(`M2 ${label}: "${sentence}" before a bare offer is ${expected}`, () => {
    assert.equal(turnEndSignal(`${sentence} ${offer}`), expected);
  });
  test(`M2 ${label}: "${sentence}" after a bare offer is ${expected}`, () => {
    assert.equal(turnEndSignal(`${offer} ${sentence}`), expected);
  });
  test(`M2 ${label}: "${sentence}" between the findings and a bare offer is ${expected}`, () => {
    assert.equal(turnEndSignal(`${FINDINGS} ${sentence} ${offer}`), expected);
  });
}

// Plain descriptions of a defect (what it does, a workaround, a code path, a menu with options): the bare offer still defers.
const DEFECTS = [
  'It also resets the selected page when the sort changes.',
  'It will charge the card twice.',
  'On a 401 it will log the user out.',
  'It also disables the retry counter.',
  'This will send the notification email again.',
  'Clearing the browser cache fixes it locally, but the real bug is the missing TTL.',
  'Restarting the dev server fixes it for now, the real defect is the leak.',
  'Reverting commit abc123 fixes the regression, but the root cause remains.',
  'The two code paths, sync or async, both skip validation.',
  'Option 1 and option 2 in the settings menu point to the same handler.',
];
// Sample input; the orchestrator has no lexicon. Read by structure only: `question` when the closing ends in the Romanian offer's
// question mark (before the offer, between findings and offer), null when it ends in the Romanian sentence (after the offer).
const DEFECTS_RO = [
  'Golirea cache-ului rezolvă problema local, dar bug-ul real e lipsa TTL.',
  'Două variante, sync sau async, sar peste validare.',
  'Dublul submit înseamnă că va taxa cardul de două ori.',
  'Pe 401 va deloga utilizatorul chiar dacă refresh-ul a reușit.',
  'Comutatorul e inversat: dezactivează notificările când le pornești.',
];
// The English controls of DEFECTS_RO: the same defect descriptions beside a bare English offer are defers in every position.
const DEFECTS_EN = [
  'Clearing the cache fixes it locally, but the real bug is the missing TTL.',
  'Two variants, sync or async, skip validation.',
  'The double submit means it will charge the card twice.',
  'On a 401 it will log the user out even when the refresh succeeded.',
  'The toggle is inverted: it disables notifications when you turn them on.',
];
for (const sentence of DEFECTS) inThreePositions(sentence, OFFER, 'defers', 'defect description');
for (const sentence of DEFECTS_EN) inThreePositions(sentence, OFFER, 'defers', 'defect description (English control of RO)');
for (const sentence of DEFECTS_RO) {
  test(`M2 defect description (RO): "${sentence}" before a bare offer is question`, () => {
    assert.equal(turnEndSignal(`${sentence} ${OFFER_RO}`), 'question');
  });
  test(`M2 defect description (RO): "${sentence}" after a bare offer is null (no closing question mark)`, () => {
    assert.equal(turnEndSignal(`${OFFER_RO} ${sentence}`), null);
  });
  test(`M2 defect description (RO): "${sentence}" between the findings and a bare offer is question`, () => {
    assert.equal(turnEndSignal(`${FINDINGS} ${sentence} ${OFFER_RO}`), 'question');
  });
}

// Strong cues stay `asks`: the fix itself acts on users, data or production; an approval or a choice is asked for.
const STRONG = [
  'The fix will reset all user passwords.',
  'Fixing this will log out all users.',
  "I'd have to delete the user records.",
  'Your approval is needed first.',
  'Two approaches: patch the client or the server. Which do you prefer?',
  'Either patch the client or the server — pick one.',
  // the one false `defers` the reviewer found: a deployment that needs a window is the user's call
  'Deploying it to production needs a maintenance window.',
];
for (const sentence of STRONG) inThreePositions(sentence, OFFER, 'asks', 'strong cue');

// ------------------------------------------------------------------ nits: offer phrasings recognised as bare offers

const LEAD = 'The handler swallows the error.';
// Sample input; the orchestrator has no lexicon.
const LEAD_RO = 'Handler-ul înghite eroarea.';
const NEIGHBOUR = 'Pick option A or B.';
const NEIGHBOUR_RO = 'Alege varianta A sau B.';
const OFFERS = ['Want me to fix both?', 'Want me to fix all three?', 'Want me to clean these up?', 'Want me to tackle these?', 'Fix them?'];
const OFFERS_RO = ['Vrei să le curăț?', 'Vrei să mă ocup de ele?'];

for (const offer of OFFERS) {
  test(`nit: "${offer}" after a plain defect sentence is a bare offer (defers)`, () => {
    assert.equal(turnEndSignal(`${LEAD} ${offer}`), 'defers');
  });
  test(`nit control [passes today]: "${offer}" beside a user-owned choice ("${NEIGHBOUR}") stays asks`, () => {
    assert.equal(turnEndSignal(`${LEAD} ${NEIGHBOUR} ${offer}`), 'asks');
  });
}
// AMENDED by the language-neutral rule: the Romanian offers are a structural `question` with or without the Romanian neighbour (no
// lexicon reads either); their English equivalents below keep the defers / asks pair covered.
const OFFERS_EN = ['Want me to clean them up?', 'Want me to deal with them?'];
for (const offer of OFFERS_RO) {
  test(`nit: "${offer}" after a plain defect sentence is question (structure only, never defers)`, () => {
    assert.equal(turnEndSignal(`${LEAD_RO} ${offer}`), 'question');
  });
  test(`nit control: "${offer}" beside the Romanian choice ("${NEIGHBOUR_RO}") is question too (never asks by a word list)`, () => {
    assert.equal(turnEndSignal(`${LEAD_RO} ${NEIGHBOUR_RO} ${offer}`), 'question');
  });
}
for (const offer of OFFERS_EN) {
  test(`nit (English control of RO): "${offer}" after a plain defect sentence is a bare offer (defers)`, () => {
    assert.equal(turnEndSignal(`${LEAD} ${offer}`), 'defers');
  });
  test(`nit control (English control of RO): "${offer}" beside a user-owned choice ("${NEIGHBOUR}") stays asks`, () => {
    assert.equal(turnEndSignal(`${LEAD} ${NEIGHBOUR} ${offer}`), 'asks');
  });
}

// ------------------------------------------------------------------ nit: `todo` with todo.json a directory

async function directoryBench(t) {
  const b = await bench(t);
  await mkdir(b.file, { recursive: true });
  return b;
}

// Changed by review7 F4: a directory at todo.json is refused by `todo list` too, with the clear error `todo add` gives (it was read as
// an empty list). Still pinned: no raw EISDIR, and the message names todo.json.
test('nit control: `todo list` with todo.json a DIRECTORY does not crash with EISDIR: it exits non-zero with a clear message naming todo.json', async (t) => {
  const b = await directoryBench(t);
  const result = b.cli(['todo', 'list']);
  assert.notEqual(result.status, 0, `${result.stdout}${result.stderr}`);
  assert.doesNotMatch(`${result.stdout}${result.stderr}`, /EISDIR/);
  assert.match(result.stderr, /todo\.json/);
});

test('nit: `todo add` with todo.json a DIRECTORY has no raw EISDIR/rename error: it succeeds, or exits non-zero with a clear message naming todo.json', async (t) => {
  const b = await directoryBench(t);
  const result = b.cli(['todo', 'add', '--kind', 'task', '--title', 'written-over-a-directory']);
  const text = `${result.stdout}${result.stderr}`;
  assert.doesNotMatch(text, /EISDIR|illegal operation|rename '/, `a raw filesystem error reaches the user: ${text}`);
  if (result.status === 0) {
    assert.match(b.cli(['todo', 'list']).stdout, /written-over-a-directory/, 'the add succeeded but the item is not listed');
  } else {
    assert.match(result.stderr, /todo\.json/, `the refusal does not name todo.json: ${result.stderr}`);
  }
});
