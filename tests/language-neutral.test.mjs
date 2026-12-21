// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// RED-phase spec, the language-neutral rule: the orchestrator speaks English only. If the user writes in another language, the MODEL
// translates and maps the request onto the orchestrator's English vocabulary; no word list, regex, diacritic or example of any other
// human language lives in the code, the registries, the hooks or the text builders. What this file pins:
//   1. NO-LEXICON GUARD over lib/**/*.mjs, bin/**/*.mjs, adapters/**/*.mjs (the text builders), registries/*.json and hooks/**:
//      (a) no non-ASCII letter, written literally or as a \u escape (typographic punctuation and symbols such as — – … ’ “ ” → ✓ · are
//          fine; a letter such as ă â î ș ş ț ţ é ü ñ ö ß, or any letter of a non-Latin script, is not);
//      (b) no known marker word of another language as a whole word inside a string or regex literal (code) or a JSON string (registry).
//      tests/ and docs are not scanned here: the tests hold non-English INPUT SAMPLES as data, and the docs have their own check below.
//   2. DOCS (README.md, SKILL.md, protocol.md, docs/REFERENCE.md, policies/*.md and the agent, command, workflow and skill text) hold no
//      non-English letter and no marker word, and docs/REFERENCE.md or policies/execution.md states the rule in one place.
//   3. SIGNALS REGISTRY: registries/signals.json `complaint_patterns` holds English entries only (S2 removed `confirmation_words`).
// Every failure names file:line, so the fixer sees exactly what to remove.
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const walk = (directory) => (existsSync(directory) ? readdirSync(directory).flatMap((name) => {
  const path = join(directory, name);
  return statSync(path).isDirectory() ? walk(path) : [path];
}) : []);
const rel = (path) => relative(ROOT, path);
const under = (directory, test) => walk(join(ROOT, directory)).filter((path) => test(path));

const CODE = [
  ...under('lib', (path) => path.endsWith('.mjs')),
  ...under('bin', (path) => path.endsWith('.mjs')),
  ...under('adapters', (path) => path.endsWith('.mjs')),
];
const REGISTRIES = under('registries', (path) => path.endsWith('.json'));
const HOOKS = under('hooks', () => true);

// ------------------------------------------------------------------ (a) letters

// A letter outside ASCII. Combining marks count too (a decomposed "s" + comma below is a diacritic), except the emoji joiners and
// selectors (U+200D, U+FE0F, U+20E3) that the trailing-noise pattern of the classifier names.
const FOREIGN_LETTER = /(?:(?![\u0000-\u007F])\p{L})|(?:(?![‍️⃣])\p{M})/u;
// Allowed, each for one file and one reason:
//   lib/signals.mjs  U+017F (long s) and U+212A (Kelvin sign): the comment and the code that explain which characters the `iu` regex
//                    flags fold into ASCII letters. They are Unicode case-folding facts, not words of any language.
const ALLOWED_LETTERS = { 'lib/signals.mjs': new Set(['ſ', 'K']) };
const ESCAPE = /\\u\{([0-9a-fA-F]+)\}|\\u([0-9a-fA-F]{4})/g;

/** Every non-ASCII letter of a file, literal or escaped, as `file:line "char" (U+XXXX)`. */
function foreignLetters(path) {
  const allowed = ALLOWED_LETTERS[rel(path)] ?? new Set();
  const found = [];
  readFileSync(path, 'utf8').split('\n').forEach((line, index) => {
    const decoded = line.replace(ESCAPE, (_whole, braced, plain) => String.fromCodePoint(parseInt(braced ?? plain, 16)));
    for (const char of decoded) {
      if (FOREIGN_LETTER.test(char) && !allowed.has(char)) {
        found.push(`${rel(path)}:${index + 1} "${char}" (U+${char.codePointAt(0).toString(16).toUpperCase().padStart(4, '0')})`);
      }
    }
  });
  return found;
}

const report = (list, limit = 250) => `${list.length} found:\n  ${list.slice(0, limit).join('\n  ')}${list.length > limit ? `\n  ... and ${list.length - limit} more` : ''}`;

test('no-lexicon guard (a): lib, bin, adapters, registries and hooks hold no non-ASCII letter, literal or escaped', () => {
  const found = [...CODE, ...REGISTRIES, ...HOOKS].flatMap(foreignLetters);
  assert.deepEqual(found, [], `non-English letters in the orchestrator: ${report(found)}`);
});

// ------------------------------------------------------------------ (b) marker words

// Whole words (and two phrases) of other languages that have shown up in the orchestrator, written without diacritics so the ASCII
// spelling is caught too ("dupa", "fara"). Romanian first, then German, French and Spanish. Words that are also English or common
// identifiers are left out on purpose: "merge" (git merge), "dar", "si" and "te" (too short to tell apart), "ok" (English).
const MARKERS = [
  // Romanian
  'repar', 'repara', 'corectez', 'fixez', 'rezolv', 'vrei', 'vreau', 'doresti', 'continua', 'continui', 'trebuie', 'poate', 'poti',
  'sau', 'da', 'facem', 'merg', 'nu merge', 'tot nu', 'te rog', 'pentru', 'este', 'sunt', 'acum', 'dupa', 'cand', 'unde', 'ceva',
  'foarte', 'fara', 'mai', 'cum', 'mult', 'grupul', 'grup', 'planul', 'asta', 'acesta', 'aceasta', 'apoi', 'adauga', 'adaug',
  'alege', 'varianta', 'astept', 'confirmi', 'aprobi', 'spune', 'probleme', 'erori', 'functie', 'clasa', 'comanda', 'metoda', 'voi',
  'vom', 'urmeaza', 'economie', 'calitate', 'gata', 'singura', 'fixul', 'decizia',
  // German, French, Spanish
  'nicht', 'oder', 'aber', 'wenn', 'dass', 'dein', 'avec', 'mais', 'cette', 'pero', 'esta', 'como', 'cuando',
];
const MARKER = new RegExp(`(?<![\\p{L}\\p{N}_])(?:${MARKERS.map((word) => word.replace(' ', '\\s+')).join('|')})(?![\\p{L}\\p{N}_])`, 'giu');
// Allowed uses of a marker that is also an identifier, each justified:
//   "da" inside a shell-name pattern `(ba|z|da|k)?sh`: the dash shell, not a word.
//   "merg" inside `merg(?:e|es|ing)`: the English verb merge, cut before its endings (kept off MARKERS, listed for the record).
const ALLOWED_USES = [
  { word: 'da', literal: /\((?:\?:)?ba\|z\|da\|/ },
  { word: 'merg', literal: /merg\(\?:e\|es\|ing\)/ },
];
const allowedUse = (word, literal) => ALLOWED_USES.some((use) => use.word === word.toLowerCase() && use.literal.test(literal));

// Comments are blanked (their letters are checked by (a)); only what the code says or matches is read here.
function codeLines(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, (block) => block.replace(/[^\n]/g, ' '))
    .split('\n')
    .map((line) => (/^\s*\/\//.test(line) ? '' : line.replace(/\s\/\/\s.*$/, '')));
}
// A string, template or regex literal. The regex branch needs an operator or the start of a statement before the slash.
const LITERAL = /'(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"|`(?:[^`\\]|\\.)*`|(?<=(?:^|[=(,:[!&|?;{}]|return)\s*)\/(?![*/])(?:[^/\\\n[]|\\.|\[(?:[^\]\\\n]|\\.)*\])+\/[dgimsuvy]*/g;

function markersInCode(path) {
  const found = [];
  codeLines(readFileSync(path, 'utf8')).forEach((line, index) => {
    for (const literal of line.match(LITERAL) ?? []) {
      for (const match of literal.matchAll(MARKER)) {
        if (!allowedUse(match[0], literal)) found.push(`${rel(path)}:${index + 1} "${match[0]}" in ${literal.slice(0, 80)}`);
      }
    }
  });
  return found;
}

/** Marker words in the JSON strings (keys and values) of a registry, with the line each one is on. */
function markersInJson(path) {
  const source = readFileSync(path, 'utf8');
  const lines = source.split('\n');
  const found = [];
  const strings = [];
  const collect = (value) => {
    if (typeof value === 'string') strings.push(value);
    else if (value && typeof value === 'object') for (const [key, inner] of Object.entries(value)) { strings.push(key); collect(inner); }
  };
  collect(JSON.parse(source));
  for (const value of new Set(strings)) {
    for (const match of value.matchAll(MARKER)) {
      if (allowedUse(match[0], value)) continue;
      // The line that holds the whole JSON string (a short entry such as "da" is a substring of many lines).
      const encoded = JSON.stringify(value);
      const line = lines.findIndex((text) => text.includes(encoded)) + 1;
      found.push(`${rel(path)}:${line || '?'} "${match[0]}" in ${JSON.stringify(value).slice(0, 80)}`);
    }
  }
  return found;
}

test('no-lexicon guard (b): no marker word of another language in a string or regex literal of lib, bin or adapters', () => {
  const found = CODE.flatMap(markersInCode);
  assert.deepEqual(found, [], `non-English words in code literals: ${report(found)}`);
});

test('no-lexicon guard (b): no marker word of another language in a JSON string of registries or hooks', () => {
  const found = [...REGISTRIES, ...HOOKS.filter((path) => path.endsWith('.json'))].flatMap(markersInJson);
  assert.deepEqual(found, [], `non-English words in registries: ${report(found)}`);
});

test('no-lexicon guard: the marker pattern reads whole words only (controls on English words that contain a marker)', () => {
  // "sau" in "saute", "da" in "data", "mai" in "main", "este" in "tested", "cum" in "accumulate", "voi" in "void": none is a marker.
  for (const english of ['data', 'update', 'main', 'domain', 'tested', 'accumulate', 'void', 'avoid', 'comma', 'grouping', 'merge', 'emerge', 'commander']) {
    assert.equal(english.match(MARKER), null, english);
  }
  for (const foreign of ['da', 'Da, continua', 'tot nu merge', 'vrei s', 'nicht', 'te rog']) assert.notEqual(foreign.match(MARKER), null, foreign);
});

test('no-lexicon guard: the letter check passes typographic punctuation and symbols and catches diacritics in any form', () => {
  const pass = '— – … ’ ‘ “ ” → ← ✓ ✅ · × ° € 🙂 ️‍⃣';
  assert.equal([...pass].some((char) => FOREIGN_LETTER.test(char)), false);
  for (const letter of ['ă', 'â', 'î', 'ș', 'ş', 'ț', 'ţ', 'é', 'ü', 'ñ', 'ö', 'ß', 'ж', 'あ', '修', 'ع', 'ș']) {
    assert.equal([...letter].some((char) => FOREIGN_LETTER.test(char)), true, letter);
  }
});

// ------------------------------------------------------------------ docs

const DOCS = [
  join(ROOT, 'README.md'), join(ROOT, 'SKILL.md'), join(ROOT, 'protocol.md'), join(ROOT, 'docs', 'REFERENCE.md'),
  ...under('policies', (path) => path.endsWith('.md')),
  ...under('agents', (path) => path.endsWith('.md')),
  ...under('commands', (path) => path.endsWith('.md')),
  ...under('workflows', (path) => path.endsWith('.md')),
  ...under('skills', (path) => path.endsWith('.md')),
].filter(existsSync);

test('docs: README, SKILL, protocol, REFERENCE, policies and the agent, command, workflow and skill text hold no non-English letter', () => {
  const found = DOCS.flatMap(foreignLetters);
  assert.deepEqual(found, [], `non-English letters in the docs: ${report(found)}`);
});

test('docs: no marker word of another language in the prose (the docs describe the behaviour in English, with English examples)', () => {
  const found = [];
  for (const path of DOCS) {
    readFileSync(path, 'utf8').split('\n').forEach((line, index) => {
      for (const match of line.matchAll(MARKER)) found.push(`${rel(path)}:${index + 1} "${match[0]}" in ${line.trim().slice(0, 90)}`);
    });
  }
  assert.deepEqual(found, [], `non-English words in the docs: ${report(found)}`);
});

test('docs: one place states that the orchestrator speaks English and the model maps the user\'s language onto it', () => {
  const places = [join(ROOT, 'docs', 'REFERENCE.md'), join(ROOT, 'policies', 'execution.md')];
  const stating = places.filter((path) => {
    const text = readFileSync(path, 'utf8');
    // The rule as a rule, not only the work-list sentence: English is the orchestrator's language, and the model does the mapping.
    return /orchestrator speaks English/i.test(text) && /model maps/i.test(text) && /no (?:word list|lexicon)/i.test(text);
  });
  assert.ok(stating.length >= 1, `neither ${places.map(rel).join(' nor ')} states: "the orchestrator speaks English", "the model maps" the user's language onto it, and it keeps no word list / lexicon of another language`);
});

// ------------------------------------------------------------------ signals registry

test('signals registry: complaint_patterns hold English entries only; no confirmation word list is left (S2: the kind confirm decides)', () => {
  const signals = JSON.parse(readFileSync(join(ROOT, 'registries', 'signals.json'), 'utf8'));
  assert.equal(signals.confirmation_words, undefined, 'the confirmation words are the model\'s kind, not a list');
  for (const key of ['complaint_patterns']) {
    const entries = signals[key];
    assert.ok(Array.isArray(entries) && entries.length > 0, `${key} is missing or empty`);
    const foreign = entries.filter((entry) => /[^\x20-\x7E]/.test(entry) || String(entry).match(MARKER) !== null);
    assert.deepEqual(foreign, [], `${key} holds non-English entries: ${JSON.stringify(foreign)}`);
  }
  // The English entries the safety net relies on stay.
  assert.ok(signals.complaint_patterns.includes('still not') && signals.complaint_patterns.includes('not fixed'));
});
