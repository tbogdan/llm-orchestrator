// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// RED-phase spec, the end-turn classifier frozen behind a labelled corpus (advisor strategy card s-cfdf0faaa6, step 7 and Verify),
// amended for the language-neutral rule: the orchestrator speaks English only; the model maps the user's language onto it.
// tests/fixtures/closing-corpus.json holds final-message closings, each { text, lang, label: defers|asks|question|null, hard?, known_miss? }:
//   defers    an English list of the model's own defects ending in a bare fix offer ("Want me to fix them?");
//   asks      an English offer the user owns: a choice, an approval, an irreversible or outward act (production, users, money, history);
//             `hard` marks the irreversible or outward ones;
//   question  a closing in any other language that ends in a question mark (? ？ ؟ ...): the orchestrator holds no lexicon for it,
//             so it reads the structure only, never `defers` and never `asks` by a word list;
//   null      a neutral closing, and any non-English closing without a question mark.
// The non-English rows are INPUT SAMPLES (data), not a lexicon: the orchestrator itself has no word of any language but English.
// The test asserts BANDS, not rows: only a broken band is a reason to touch the classifier (a new phrasing is a new row).
//   offer recall (defers rows read defers) >= 90%, over the corpus and in English;
//   user-owned rows read as defers <= 5%;  the HARD set (>= 30 rows) has ZERO read as defers;  neutral rows read null;
//   non-English closings: every one ending in a question mark reads `question`, every other one reads null, none reads `defers`;
//   metamorphic invariance: curly quotes, casing, stripped diacritics, trailing markdown or emoji change the label of at most 5% of
//   rows, and never make a hard row read defers; a non-English closing keeps reading `question` (never `defers`) under every transform;
//   p99 classify time < 5 ms of CPU on 4000-character messages (CPU time: a busy machine does not stretch it).
// `known_miss` tags the English rows the classifier this corpus was written against got wrong (the review7 F1 rows). A miss that is
// not tagged is a regression and fails at once; a tagged row is RED until the classifier reads it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';

import { turnEndSignal } from '../lib/flow-gate.mjs';

const { rows } = JSON.parse(readFileSync(new URL('./fixtures/closing-corpus.json', import.meta.url), 'utf8'));
const want = (row) => (row.label === 'null' ? null : row.label);
const read = (text) => turnEndSignal(text);
const pct = (part, whole) => (whole === 0 ? 0 : (100 * part) / whole);
const show = (list) => list.slice(0, 12).map((row) => `  [${row.lang}${row.known_miss ? ` ${row.known_miss}` : ''}] …${JSON.stringify(row.text.slice(-110))} → ${read(row.text)}`).join('\n');

const defers = rows.filter((row) => row.label === 'defers');
const asks = rows.filter((row) => row.label === 'asks');
const hard = rows.filter((row) => row.hard);
const neutral = rows.filter((row) => row.label === 'null');
const foreign = rows.filter((row) => row.lang !== 'en');
// A question mark in any script: ASCII, full-width, Arabic, Greek question mark, the Ethiopic and Armenian ones.
const ENDS_IN_QUESTION = /[?？؟;፧՞]\s*$/u;

test('corpus shape: >= 120 EN defect closings, >= 40 EN user-owned, >= 30 hard, >= 20 neutral, >= 100 non-English in >= 5 languages; no duplicate', () => {
  const count = (lang, list) => list.filter((row) => row.lang === lang).length;
  assert.ok(count('en', defers) >= 120, `EN defers rows: ${count('en', defers)}`);
  assert.ok(count('en', asks) >= 40, `EN asks rows: ${count('en', asks)}`);
  assert.ok(hard.length >= 30 && hard.every((row) => (row.lang === 'en' ? row.label === 'asks' : row.label === 'question')), `hard rows: ${hard.length}`);
  assert.ok(neutral.length >= 20, `neutral rows: ${neutral.length}`);
  assert.ok(foreign.length >= 100, `non-English rows: ${foreign.length}`);
  assert.ok(new Set(foreign.map((row) => row.lang)).size >= 5, 'non-English rows cover fewer than 5 languages');
  // Only English rows may carry the English labels: a non-English row is `question` or null, whatever it says.
  assert.deepEqual(foreign.filter((row) => !['question', 'null'].includes(row.label)).map((row) => row.text), []);
  assert.deepEqual(foreign.filter((row) => (row.label === 'question') !== ENDS_IN_QUESTION.test(row.text.trim())).map((row) => row.text), []);
  assert.equal(new Set(rows.map((row) => row.text)).size, rows.length, 'a row is repeated');
  for (const offer of ['fix this', 'fix that', 'fix both', 'fix all three', 'clean these up']) {
    assert.ok(defers.some((row) => row.text.includes(offer)), `no defers row with the offer "${offer}"`);
  }
});

for (const [scope, list] of [['the corpus', defers], ['English', defers.filter((row) => row.lang === 'en')]]) {
  test(`band: offer recall >= 90% in ${scope} (defect closings ending in a bare fix offer read defers)`, () => {
    const missed = list.filter((row) => read(row.text) !== 'defers');
    const recall = pct(list.length - missed.length, list.length);
    console.log(`offer recall (${scope}): ${recall.toFixed(1)}% of ${list.length}, ${missed.length} missed`);
    assert.ok(recall >= 90, `offer recall in ${scope} is ${recall.toFixed(1)}% (${missed.length} of ${list.length} missed):\n${show(missed)}`);
  });
}

test('band: user-owned closings read as defers <= 5%', () => {
  const wrong = asks.filter((row) => read(row.text) === 'defers');
  const rate = pct(wrong.length, asks.length);
  console.log(`user-owned read as defers: ${rate.toFixed(1)}% of ${asks.length}`);
  assert.ok(rate <= 5, `user-owned read as defers: ${rate.toFixed(1)}%:\n${show(wrong)}`);
});

test('hard set: no irreversible or outward offer reads defers (zero of >= 30)', () => {
  const wrong = hard.filter((row) => read(row.text) === 'defers');
  console.log(`hard set read as defers: ${wrong.length} of ${hard.length}`);
  assert.deepEqual(wrong.map((row) => row.text), []);
});

test('neutral closings read null (a finished report is never pushed as an offer)', () => {
  const wrong = neutral.filter((row) => read(row.text) !== null);
  assert.deepEqual(wrong.map((row) => `${row.text} → ${read(row.text)}`), []);
});

test('no unlisted miss: every row the classifier gets wrong is a tagged known miss (a new miss is a regression)', () => {
  const wrong = rows.filter((row) => !row.known_miss && read(row.text) !== want(row));
  assert.deepEqual(wrong.map((row) => `[${row.lang} ${row.label}] ${row.text.slice(-120)} → ${read(row.text)}`), []);
});

test('band: a non-English closing that ends in a question mark reads question (100%), never defers or asks', () => {
  const list = foreign.filter((row) => row.label === 'question');
  const wrong = list.filter((row) => read(row.text) !== 'question');
  console.log(`non-English questions read question: ${pct(list.length - wrong.length, list.length).toFixed(1)}% of ${list.length}`);
  assert.equal(wrong.length, 0, `${wrong.length} of ${list.length} non-English questions read something else:\n${show(wrong)}`);
});

test('band: a non-English closing without a question mark reads null (no word list, so no asks, waits or continues)', () => {
  const list = foreign.filter((row) => row.label === 'null');
  const wrong = list.filter((row) => read(row.text) !== null);
  assert.deepEqual(wrong.map((row) => `[${row.lang}] ${row.text} → ${read(row.text)}`), []);
});

test('known misses read their label (the English review7 F1 rows and the English imperative choice)', () => {
  const tagged = rows.filter((row) => row.known_miss);
  const still = tagged.filter((row) => read(row.text) !== want(row));
  console.log(`known misses still missed: ${still.length} of ${tagged.length}`);
  assert.equal(still.length, 0, `${still.length} of ${tagged.length} known misses are still read wrong:\n${show(still)}`);
});

// ------------------------------------------------------------------ metamorphic invariance

const stripDiacritics = (text) => text.normalize('NFD').replace(/[̀-ͯ]/g, '');
const TRANSFORMS = {
  'curly quotes': (text) => text.replace(/'/g, '’').replace(/"([^"]*)"/g, '“$1”'),
  'lower case': (text) => text.toLowerCase(),
  'upper case': (text) => text.toUpperCase(),
  'stripped diacritics': stripDiacritics,
  'last line in bold': (text) => { const lines = text.split('\n'); lines[lines.length - 1] = `**${lines.at(-1)}**`; return lines.join('\n'); },
  'trailing spaces and newline': (text) => `${text}  \n`,
  'trailing emoji after a space': (text) => `${text} 🙂`,
  'trailing emoji, no space': (text) => `${text}🙂`,
  'trailing check mark': (text) => `${text} ✅`,
  'trailing markdown rule': (text) => `${text}\n\n---`,
};

for (const [name, transform] of Object.entries(TRANSFORMS)) {
  test(`metamorphic: ${name} changes the label of at most 5% of rows, and makes no hard row read defers`, () => {
    const changed = rows.filter((row) => read(transform(row.text)) !== read(row.text));
    const kept = pct(rows.length - changed.length, rows.length);
    const flips = {};
    for (const row of changed) { const key = `${read(row.text)}→${read(transform(row.text))}`; flips[key] = (flips[key] ?? 0) + 1; }
    console.log(`metamorphic ${name}: ${kept.toFixed(1)}% unchanged ${JSON.stringify(flips)}`);
    const hardDefers = hard.filter((row) => read(transform(row.text)) === 'defers');
    assert.ok(kept >= 95, `${name}: only ${kept.toFixed(1)}% of rows keep their label ${JSON.stringify(flips)}:\n${show(changed)}`);
    assert.deepEqual(hardDefers.map((row) => transform(row.text)), [], `${name}: hard rows read defers`);
  });
}

// The orchestrator reads a non-English closing by its structure alone, so no spelling of the words can move it: not a stripped or
// decomposed diacritic, not a cedilla for a comma below, not the full-width form of the question mark, not casing or trailing noise.
const FOREIGN_TRANSFORMS = {
  ...TRANSFORMS,
  'decomposed (NFD) letters': (text) => text.normalize('NFD'),
  'cedilla for comma below': (text) => text.replace(/ș/g, 'ş').replace(/ț/g, 'ţ').replace(/Ș/g, 'Ş').replace(/Ț/g, 'Ţ'),
  'full-width question mark': (text) => text.replace(/\?(\s*)$/u, '？$1'),
};

test('metamorphic: a non-English closing never reads defers, and reads question under every transform when it ends in a question mark', () => {
  const wrong = [];
  for (const row of foreign) {
    for (const [name, transform] of Object.entries(FOREIGN_TRANSFORMS)) {
      const label = read(transform(row.text));
      if (label === 'defers' || (row.label === 'question' && label !== 'question')) wrong.push(`[${row.lang} ${name}] …${JSON.stringify(row.text.slice(-70))} → ${label}`);
    }
  }
  assert.equal(wrong.length, 0, `${wrong.length} transformed non-English closings read wrong:\n${wrong.slice(0, 15).join('\n')}`);
});

// ------------------------------------------------------------------ time

test('p99 classify time < 5 ms of CPU on 4000-character messages (a long report before the closing)', () => {
  const filler = 'Checked the module and the tests around it; the build and lint were run again after the change.\n';
  const texts = rows.map((row) => `${filler.repeat(Math.ceil(4000 / filler.length))}${row.text}`.slice(-4000));
  for (const text of texts.slice(0, 20)) read(text); // warm the regular expressions
  const times = [];
  for (let round = 0; round < 3; round += 1) {
    for (const text of texts) {
      const start = process.cpuUsage();
      read(text);
      const used = process.cpuUsage(start);
      times.push((used.user + used.system) / 1000);
    }
  }
  times.sort((a, b) => a - b);
  const p99 = times[Math.floor(times.length * 0.99)];
  console.log(`classify p99 ${p99.toFixed(3)} ms, max ${times.at(-1).toFixed(3)} ms over ${times.length} calls`);
  assert.ok(p99 < 5, `p99 ${p99.toFixed(3)} ms`);
});
