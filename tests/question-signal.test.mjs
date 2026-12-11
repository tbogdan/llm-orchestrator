// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// RED-phase spec, the structural `question` fallback of the end-turn classifier (the language-neutral rule: the orchestrator speaks
// English only; the model maps the user's language onto it, so the classifier holds no word list of any other language).
//   turnEndSignal: a closing sentence that ends in a question mark of any script (? ？ ؟ ...) and that the English allow-lists do not
//     read is the new signal `question`: never `defers`, never `asks` by a lexicon. A non-English closing with no question mark is null.
//   English keeps its labels: a bare English fix offer after a defect sentence is `defers`, an English user-owned decision is `asks`,
//     and no irreversible or outward English offer is ever `defers`.
//   The Stop hook: on `question`, with own work in this prompt (a project change or a writing subagent), it blocks ONCE per prompt with
//     one bounded English nudge (`questionNudgeFor`) that carries both branches: a bare offer to fix the model's own defect is done now
//     instead of asked; a decision only the user can make is asked through the question tool. Not for a subagent stop, background
//     work or LLM_ORCHESTRATOR_NO_CONTINUE; not without own work.
// The non-English sentences below are INPUT SAMPLES (data): the orchestrator itself has no lexicon for any of them.
//
// `questionNudgeFor` is read from the module namespace so that the missing export fails the tests that need it, not the load.
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import * as gate from '../lib/flow-gate.mjs';
import { handleHook, turnEndSignal } from '../lib/flow-gate.mjs';

// ------------------------------------------------------------------ input samples

/** Non-English closings after a defect sentence in the same language, each ending in its own script's question mark. */
const FOREIGN_QUESTIONS = [
  ['Romanian', 'Bucla de reîncercare nu are limită. Să repar asta?'],
  ['Spanish', 'El bucle de reintentos no tiene límite. ¿Quieres que lo arregle?'],
  ['German', 'Die Wiederholungsschleife hat kein Limit. Soll ich das beheben?'],
  ['Japanese', 'リトライ処理に上限がありません。修正しましょうか？'],
  ['Arabic', 'حلقة إعادة المحاولة بلا حد. هل أصلح هذا؟'],
];
/** The bare closings alone, with no defect sentence before them. */
const FOREIGN_BARE = [
  'Să repar asta?',
  '¿Quieres que lo arregle?',
  'Soll ich das beheben?',
  '修正しましょうか？',
  'هل أصلح هذا؟',
];
/** Non-English user-owned decisions: with no lexicon they are a structural `question` too, never `asks` by a word list or `defers`. */
const FOREIGN_DECISIONS = [
  'Vrei să public în producție?',
  '¿Despliego la versión nueva a producción?',
  'Soll ich die alte Tabelle in der Produktion löschen?',
];
/** Non-English closings with no question mark: null (no `asks`, `waits` or `continues` read from another language's words). */
const FOREIGN_STATEMENTS = [
  'Gata. Toate cele 300 de teste trec.',
  'Voi implementa acum testele.',
  'Aștept confirmarea reviewer-ului, apoi fac release-ul.',
  'Alege varianta A sau B.',
  'Pot repara acum cele 3 probleme rămase, dacă vrei.',
  'Listo. Las 300 pruebas pasan.',
  'Fertig. Alle Tests sind grün.',
  '完了しました。',
];

// ------------------------------------------------------------------ turnEndSignal

for (const [language, message] of FOREIGN_QUESTIONS) {
  test(`turnEndSignal: a ${language} bare fix offer after a defect sentence reads question (structure only), never defers or asks`, () => {
    assert.equal(turnEndSignal(message), 'question');
  });
}

test('turnEndSignal: a non-English bare closing alone, in any script, reads question', () => {
  for (const text of FOREIGN_BARE) assert.equal(turnEndSignal(text), 'question', text);
});

test('turnEndSignal: a non-English user-owned decision ending in a question mark reads question, never defers', () => {
  for (const text of FOREIGN_DECISIONS) assert.equal(turnEndSignal(text), 'question', text);
});

test('turnEndSignal: a non-English closing without a question mark reads null', () => {
  for (const text of FOREIGN_STATEMENTS) assert.equal(turnEndSignal(text), null, text);
});

test('turnEndSignal: trailing emoji, markdown or spaces after a non-English question keep it question', () => {
  for (const [, message] of FOREIGN_QUESTIONS) {
    for (const tail of [' \u{1F642}', '  \n', '\n\n---']) assert.equal(turnEndSignal(`${message}${tail}`), 'question', `${message}${tail}`);
  }
});

// ------------------------------------------------------------------ English keeps its labels

const LEAD = 'The handler swallows the error.';
const ENGLISH_OFFERS = ['Want me to fix it?', 'Should I fix this?', 'Shall I repair that?'];
const ENGLISH_DECISIONS = ['Should I deploy to production?', 'Which option do you prefer, A or B?', 'Want me to push and publish?', 'Should I delete the old drafts?'];

for (const offer of ENGLISH_OFFERS) {
  test(`English control: "${offer}" after a defect sentence stays defers`, () => {
    assert.equal(turnEndSignal(`${LEAD} ${offer}`), 'defers');
  });
}
for (const decision of ENGLISH_DECISIONS) {
  test(`English control: "${decision}" stays asks, never question or defers`, () => {
    assert.equal(turnEndSignal(`${LEAD} ${decision}`), 'asks');
    assert.equal(turnEndSignal(decision), 'asks');
  });
}

// ------------------------------------------------------------------ the nudge text

test('questionNudgeFor: one bounded ASCII English nudge with both branches (fix your own defect now; ask a user decision with the question tool)', () => {
  assert.equal(typeof gate.questionNudgeFor, 'function', 'lib/flow-gate.mjs exports questionNudgeFor');
  const text = gate.questionNudgeFor('llm-orchestrator');
  assert.equal(typeof text, 'string');
  assert.match(text, /^[\x20-\x7E\n]+$/, 'ASCII only: the orchestrator speaks English');
  assert.ok(text.length <= 700, `bounded: ${text.length} characters`);
  // Branch 1: a bare offer to fix the model's own defect is done now instead of asked.
  assert.match(text, /\bfix\b/i);
  assert.match(text, /\bnow\b/i);
  assert.match(text, /instead of asking|do not ask|don't ask/i);
  // Branch 2: a decision only the user can make goes to the question tool.
  assert.match(text, /decision/i);
  assert.match(text, /\buser\b/i);
  assert.match(text, /question tool/i);
  assert.notEqual(text, gate.deferNudgeFor('llm-orchestrator'));
  assert.notEqual(text, gate.continueNudgeFor('llm-orchestrator'));
});

// ------------------------------------------------------------------ the Stop hook, end to end through handleHook

const T0 = Date.parse('2026-12-09T10:00:00Z');
const QUESTION = FOREIGN_QUESTIONS[1][1];

/** A project with the entrypoint loaded and, when asked, a typed run open. `send` moves the clock on 2 s per call. */
async function session(t, { run = false } = {}) {
  const project = await mkdtemp(join(tmpdir(), 'question-signal-'));
  t.after(() => rm(project, { recursive: true, force: true }));
  await mkdir(join(project, '.git'));
  let at = T0;
  const send = (payload, env = {}) => handleHook({ payload: { session_id: 's-question', cwd: project, ...payload }, project, now: (at += 2000), env, home: '/nonexistent-home' });
  const stop = (message, extra = {}, env = {}) => send({ hook_event_name: 'Stop', last_assistant_message: message, ...extra }, env);
  const prompt = () => send({ hook_event_name: 'UserPromptSubmit' });
  await prompt();
  await send({ hook_event_name: 'PreToolUse', tool_name: 'Skill', tool_input: { skill: 'orchestrate-core' } });
  if (run) await send({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'llm-orchestrator run start --type FEATURE --shards 2' } });
  // Own work in this prompt: a writing subagent started (the same own work the defer block needs).
  let changes = 0;
  const change = () => send({ hook_event_name: 'SubagentStart', agent_id: `a-change-${(changes += 1)}`, agent_type: 'llm-orchestrator:backend-fixer' });
  return { send, stop, prompt, change };
}

const nudged = (output) => output?.decision === 'block' && typeof gate.questionNudgeFor === 'function' && output.reason === gate.questionNudgeFor('llm-orchestrator');

for (const [language, message] of FOREIGN_QUESTIONS) {
  test(`Stop with own work, no run open: a ${language} question closing is blocked once with the question nudge`, async (t) => {
    const { stop, change } = await session(t);
    await change();
    const output = await stop(message);
    assert.equal(output?.decision, 'block', 'the turn must not end on an unread question while own work is open');
    assert.ok(nudged(output), `reason: ${output?.reason}`);
  });
}

test('Stop with own work and a typed run open: a non-English question closing gets the question nudge, not the defer or ask nudge', async (t) => {
  const { stop, change } = await session(t, { run: true });
  await change();
  const output = await stop(QUESTION);
  assert.ok(nudged(output), `reason: ${output?.reason}`);
  assert.notEqual(output?.reason, gate.deferNudgeFor('llm-orchestrator'));
});

test('Stop: the question nudge fires at most once per prompt (the second question closing ends the turn)', async (t) => {
  const { stop, change } = await session(t);
  await change();
  const first = await stop(QUESTION);
  const second = await stop(QUESTION);
  assert.ok(nudged(first), `first: ${first?.reason}`);
  assert.equal(nudged(second), false, 'a second question nudge in the same prompt');
  assert.equal(second?.decision === 'block', false, 'the second stop ends the turn');
});

test('Stop: the question nudge fires at most once per prompt with a typed run open too', async (t) => {
  const { stop, change } = await session(t, { run: true });
  await change();
  const results = [await stop(QUESTION), await stop(QUESTION), await stop(QUESTION)];
  assert.deepEqual(results.map(nudged), [true, false, false]);
});

test('Stop: a new prompt with own work gets a new question nudge', async (t) => {
  const { stop, prompt, change } = await session(t);
  await change();
  assert.ok(nudged(await stop(QUESTION)));
  assert.equal(nudged(await stop(QUESTION)), false, 'spent');
  await prompt();
  await change();
  assert.ok(nudged(await stop(QUESTION)), 'a new prompt gets a new allowance');
});

test('Stop without own work in this prompt: a non-English question closing is not blocked (a read-only turn may ask)', async (t) => {
  const { stop } = await session(t);
  assert.equal(await stop(QUESTION), null);
});

test('Stop: no question nudge for a subagent stop, with background tasks, or with LLM_ORCHESTRATOR_NO_CONTINUE=1', async (t) => {
  const { stop, change } = await session(t);
  await change();
  assert.equal(nudged(await stop(QUESTION, { agent_id: 'a1' })), false, 'subagent stop');
  assert.equal(nudged(await stop(QUESTION, { background_tasks: [{ id: 't1' }] })), false, 'background tasks');
  assert.equal(nudged(await stop(QUESTION, {}, { LLM_ORCHESTRATOR_NO_CONTINUE: '1' })), false, 'NO_CONTINUE');
});

test('Stop: a non-English closing without a question mark gets no question nudge', async (t) => {
  const { stop, change } = await session(t);
  await change();
  for (const text of FOREIGN_STATEMENTS) assert.equal(nudged(await stop(text)), false, text);
});

test('Stop English control: an English bare fix offer still gets the defer nudge, not the question nudge', async (t) => {
  const { stop, change } = await session(t);
  await change();
  const output = await stop(`${LEAD} Want me to fix it?`);
  assert.equal(output?.decision, 'block');
  assert.equal(output.reason, gate.deferNudgeFor('llm-orchestrator'));
});

test('Stop English control: an English user-owned decision with no run open is not blocked', async (t) => {
  const { stop } = await session(t);
  for (const text of ENGLISH_DECISIONS) assert.equal(await stop(text), null, text);
});
