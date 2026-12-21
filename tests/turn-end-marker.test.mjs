// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// Step 1 of the S1 migration (tests/fixtures/no-prose-regex.json, specs.S1): the end-turn classifier also reads a model-emitted
// structural marker, `[[llm-orchestrator:turn-end <kind>]]`, kind one of defers | continues | waits (registries/signals.json
// turn_end_markers, the one place the kinds are listed). Rules pinned here:
//   - the marker is read beside the English path and takes precedence when present;
//   - with no marker the English classifier decides exactly as before (tests/fixtures/turn-end-golden.json, row for row);
//   - a malformed, unknown, quoted or code-fenced marker is ignored (the English path decides);
//   - a question tool called in the turn is `asks` (the user was asked), whatever the closing says;
//   - a closing question mark with no tool call and no marker still reads `question` and still gets the one nudge;
//   - the agreement of marker and English label is measured on the run (`turn_end`), for the step-2 deletion of the regexes.
// Namespace import: an export that does not exist yet fails the tests that need it, not the load.
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import * as gate from '../lib/flow-gate.mjs';

const { rows } = JSON.parse(readFileSync(new URL('./fixtures/closing-corpus.json', import.meta.url), 'utf8'));
const { labels: golden } = JSON.parse(readFileSync(new URL('./fixtures/turn-end-golden.json', import.meta.url), 'utf8'));
const marker = (kind) => `[[llm-orchestrator:turn-end ${kind}]]`;
const read = (text) => gate.turnEndSignal(text);

// ------------------------------------------------------------------ each marker kind is read

const KINDS = [
  ['defers', 'Parser pass done; the retry loop and the cache path are unchanged.\n\n'],
  ['continues', 'Group 3 is green. Next I will run the wider check.\n'],
  ['waits', 'The reviewer runs in the background.\n'],
];
for (const [kind, body] of KINDS) {
  test(`the marker kind ${kind} is read as ${kind}`, () => {
    assert.equal(read(`${body}${marker(kind)}`), kind);
    assert.equal(gate.turnEndMarker(`${body}${marker(kind)}`), kind);
  });
}

test('a marker alone, with no English sentence before it, is read', () => {
  assert.equal(read(marker('waits')), 'waits');
});

// ------------------------------------------------------------------ the marker beats a contradictory English sentence

test('a marker beats an English question that reads as an offer: "Want me to fix them?" with waits reads waits', () => {
  assert.equal(read(`Two defects in my change: the retry loop has no limit and the cache misses the reset path. Want me to fix them?\n${marker('waits')}`), 'waits');
});

test('a marker beats an English question that reads as a question: "Should I deploy it now?" with continues reads continues', () => {
  assert.equal(read(`Checks are green.\nShould I deploy it now?\n${marker('continues')}`), 'continues');
});

test('a marker of defers beats an English neutral closing', () => {
  assert.equal(read(`Everything is fixed and verified.\n${marker('defers')}`), 'defers');
});

test('the last valid marker in the closing wins', () => {
  assert.equal(read(`Waiting for the run.\n${marker('waits')}\nNo, I continue.\n${marker('continues')}`), 'continues');
});

// ------------------------------------------------------------------ no marker: the English classifier, unchanged

test('no marker: every closing-corpus row reads what it read before the marker existed (golden labels, row for row)', () => {
  assert.equal(golden.length, rows.length, 'the golden fixture must cover every corpus row');
  rows.forEach((row, index) => {
    assert.equal(gate.turnEndMarker(row.text), null, `row ${index} carries no marker`);
    assert.equal(read(row.text), golden[index], `row ${index} (${row.lang}): ${JSON.stringify(row.text.slice(-90))}`);
  });
});

test('no marker: the English closings of the corpus still read their label', () => {
  const english = rows.filter((row) => row.lang === 'en' && !row.known_miss && (row.label === 'defers' || row.label === 'asks'));
  const hits = english.filter((row) => read(row.text) === row.label).length;
  assert.ok(hits / english.length >= 0.9, `English offers and decisions read as labelled: ${hits}/${english.length}`);
});

// ------------------------------------------------------------------ malformed or unknown markers are ignored

const MALFORMED = [
  ['an unknown kind', marker('finished')],
  ['an upper-case kind', '[[llm-orchestrator:turn-end DEFERS]]'],
  ['a doubled space', '[[llm-orchestrator:turn-end  defers]]'],
  ['an unclosed marker', '[[llm-orchestrator:turn-end defers]'],
  ['a marker with no kind', '[[llm-orchestrator:turn-end ]]'],
  ['a marker in backticks', `\`${marker('waits')}\``],
  ['a marker in a code fence', `\`\`\`\n${marker('waits')}\n\`\`\``],
];
for (const [label, token] of MALFORMED) {
  test(`a malformed marker (${label}) is ignored: the English path decides`, () => {
    assert.equal(gate.turnEndMarker(`Done.\n${token}`), null);
    assert.equal(read(`Done.\n${token}`), read('Done.'));
    assert.equal(read(`Want me to fix them?\n${token}`), read('Want me to fix them?'), 'the English offer still reads as before');
  });
}

test('an unknown kind with no English sentence reads null, never a fallback kind', () => {
  assert.equal(read(`Done.\n${marker('finished')}`), null);
});

// ------------------------------------------------------------------ a closing question with no tool call and no marker still nudges

test('a closing question mark with no marker reads question (the one nudge stays)', () => {
  assert.equal(read('El bucle de reintentos no tiene límite. ¿Quieres que lo arregle?'), 'question');
  assert.equal(read('Bucla de reîncercare nu are limită. Să repar asta?'), 'question');
});

// ------------------------------------------------------------------ the agreement reading, for the step-2 measurement

test('turnEndReading: a marker that agrees with the English label is counted as agreed', () => {
  const reading = gate.turnEndReading(`Want me to fix them?\n${marker('defers')}`);
  assert.equal(reading.marker, 'defers');
  assert.equal(reading.english, read('Want me to fix them?'));
  assert.equal(reading.signal, 'defers');
});

test('turnEndReading: a marker that disagrees with the English label is counted as disagreed', () => {
  const reading = gate.turnEndReading(`Checks are green.\n${marker('waits')}`);
  assert.equal(reading.marker, 'waits');
  assert.equal(reading.english, null);
  assert.equal(reading.signal, 'waits');
});

test('adherenceSummary sums the turn-end measurement of the run lines', () => {
  const summary = gate.adherenceSummary([
    { task_type: 'FEATURE', turn_end: { stops: 4, marked: 3, agreed: 2, disagreed: 1 } },
    { task_type: 'BUG_FIX', turn_end: { stops: 2, marked: 0, agreed: 0, disagreed: 0 } },
    { task_type: 'BUG_FIX' },
  ]);
  assert.equal(summary.turn_end_stops, 6);
  assert.equal(summary.turn_end_marked, 3);
  assert.equal(summary.turn_end_agreed, 2);
  assert.equal(summary.turn_end_disagreed, 1);
});

// ------------------------------------------------------------------ the Stop hook, end to end through handleHook

const T0 = Date.parse('2026-12-21T10:00:00Z');
const QUESTION = 'El bucle de reintentos no tiene límite. ¿Quieres que lo arregle?';
const OFFER = 'Found two defects in my own change: the retry loop has no limit and the cache misses the reset path. Want me to fix them?';

/** A project with the entrypoint loaded and own work in the prompt. `send` moves the clock on 2 s per call. */
async function session(t) {
  const project = await mkdtemp(join(tmpdir(), 'turn-end-marker-'));
  t.after(() => rm(project, { recursive: true, force: true }));
  await mkdir(join(project, '.git'));
  let at = T0;
  const send = (payload, env = {}) => gate.handleHook({ payload: { session_id: 's-turn-end', cwd: project, ...payload }, project, now: (at += 2000), env, home: '/nonexistent-home' });
  const stop = (message) => send({ hook_event_name: 'Stop', last_assistant_message: message });
  await send({ hook_event_name: 'UserPromptSubmit' });
  await send({ hook_event_name: 'PreToolUse', tool_name: 'Skill', tool_input: { skill: 'orchestrate-core' } });
  await send({ hook_event_name: 'SubagentStart', agent_id: 'a-change-1', agent_type: 'llm-orchestrator:backend-fixer' });
  const asks = () => send({ hook_event_name: 'PreToolUse', tool_name: 'AskUserQuestion', tool_input: { questions: [{ question: 'Which parser do you want?', header: 'Parser', options: [{ label: 'A' }, { label: 'B' }] }] } });
  return { send, stop, asks };
}

const reason = (output) => output?.reason ?? '';

test('Stop: a question tool called in the turn makes the closing an ask: no defer nudge for an offer', async (t) => {
  const { stop, asks } = await session(t);
  await asks();
  const output = await stop(OFFER);
  assert.notEqual(reason(output), gate.deferNudgeFor('llm-orchestrator'), `reason: ${reason(output)}`);
});

test('Stop: the same offer with no question tool in the turn is still a defers closing (control)', async (t) => {
  const { stop } = await session(t);
  const output = await stop(OFFER);
  assert.equal(reason(output), gate.deferNudgeFor('llm-orchestrator'), `reason: ${reason(output)}`);
});

test('Stop: a closing question mark with no tool call and no marker still gets the question nudge', async (t) => {
  const { stop } = await session(t);
  const output = await stop(QUESTION);
  assert.equal(output?.decision, 'block');
  assert.equal(reason(output), gate.questionNudgeFor('llm-orchestrator'));
});

test('Stop: the marker is read by the hook (a waits marker ends the turn without a nudge)', async (t) => {
  const { stop } = await session(t);
  const output = await stop(`Reviewer is running in the background.\n${marker('waits')}`);
  assert.notEqual(output?.decision, 'block', `reason: ${reason(output)}`);
});

test('the nudge texts tell the model to end with the marker line', () => {
  for (const text of [gate.deferNudgeFor('llm-orchestrator'), gate.continueNudgeFor('llm-orchestrator'), gate.questionNudgeFor('llm-orchestrator')]) {
    assert.ok(text.includes('[[llm-orchestrator:turn-end '), text.slice(0, 80));
  }
});
