// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// The verdict reader as a substring proof with a plain check, no decoder. INVARIANT: a message reads APPROVE only if its raw
// last non-blank line is exactly the colon APPROVE line outside an open fence, and every other line is plain (holds none of
// `&`, `\`, `<`, `](`, `][`, a non-ASCII character that is a form of an ASCII letter or digit, a Unicode tag character or
// a bidi control), and the raw ASCII letters of those lines, joined across line breaks, hold none of the three grammar key
// words. Seeded messages hide a key or an encoding-capable character in every way the generator knows and are judged by an
// oracle written here, sharing no code with the reader.
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';

import * as reader from '../lib/security-review.mjs';
import { REVIEW_KEY_FORMS_RULE, REVIEW_MESSAGE_LIMIT } from '../lib/review-tokens.mjs';
import { BIDI_CONTROLS, isTagOrBidi, TAG_BLOCK_RANGE, TAG_OR_BIDI_CHARS } from './review-oracle.mjs';

const { owedReason, readVerdict, reviewerEntry } = reader;

/** A small seeded generator (mulberry32): the same seed, the same messages. */
function random(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const KEYS = ['verdict', 'rank', 'severity'];
const EXACT = ['verdict: APPROVE', '**Verdict:** **APPROVE**.', 'verdict: `APPROVE`', 'verdict: APPROVE!'];

// ---- The oracle: raw ASCII letters joined, and a character-by-character plain test. ---------------------------------------
const ORACLE_BREAK = /\r\n|\r|\n|\v|\f|\u0085|\u2028|\u2029/;
const ORACLE_ASCII = /^[\x00-\x7f]+$/;
const ORACLE_ALNUM = /[A-Za-z0-9]/;
/** The six one-step forms of a string: its four normal forms, its upper case and its lower case. */
const oracleSix = (s) => [s.normalize('NFD'), s.normalize('NFC'), s.normalize('NFKD'), s.normalize('NFKC'), s.toUpperCase(), s.toLowerCase()];
/**
 * Whether one non-ASCII code point (no tag, no bidi) can spell an ASCII letter or digit, by an explicit two-step
 * enumeration: F1 is the six forms of the character, F2 the six forms of each F1 member; it can when the character or a
 * member of F1 or F2 is entirely ASCII and holds a letter or digit (a singleton such as U+212A KELVIN SIGN, a case form such
 * as U+0131 DOTLESS I or U+00DF SHARP S, a second step such as U+1D6A4, whose NFKD U+0131 upper cases to I, or U+1E9E,
 * whose lower case U+00DF upper cases to SS), or when its NFKD differs from its NFD and holds an ASCII letter or digit
 * (fullwidth, circled, math, ligature or superscript forms).
 */
function oracleCompat(char) {
  const a = (s) => ORACLE_ASCII.test(s) && ORACLE_ALNUM.test(s);
  const first = oracleSix(char);
  const second = first.flatMap(oracleSix);
  if ([char, ...first, ...second].some(a)) return true;
  const compat = char.normalize('NFKD');
  return compat !== char.normalize('NFD') && ORACLE_ALNUM.test(compat);
}
/** The old one-step rule (round 12), kept only to pin which code points the two-step rule adds. */
function oneStepCompat(char) {
  const a = (s) => ORACLE_ASCII.test(s) && ORACLE_ALNUM.test(s);
  if (['NFD', 'NFC', 'NFKD', 'NFKC'].some((form) => a(char.normalize(form)))) return true;
  const compat = char.normalize('NFKD');
  if (compat !== char.normalize('NFD') && ORACLE_ALNUM.test(compat)) return true;
  return a(char.toUpperCase()) || a(char.toLowerCase());
}
/** Whether one code point is encoding-capable: a tag character, a bidi control, or a form of an ASCII letter or digit. */
function oracleCapable(char) {
  const code = char.codePointAt(0);
  if (code < 0x80) return false;
  if (isTagOrBidi(code)) return true;
  return oracleCompat(char);
}
/** Whether a line is not plain: an ASCII marker or an encoding-capable code point. */
function oracleUnplain(line) {
  for (let at = 0; at < line.length; at += 1) {
    const char = line[at];
    if (char === '&' || char === '\\' || char === '<') return true;
    if (char === ']' && (line[at + 1] === '(' || line[at + 1] === '[')) return true;
  }
  for (const char of line) if (oracleCapable(char)) return true;
  return false;
}
/** Whether the raw ASCII letters of the lines, joined, hold a key word. */
function oracleKey(lines) {
  let joined = '';
  for (const line of lines) for (const char of line) if (/^[A-Za-z]$/.test(char)) joined += char.toLowerCase();
  return KEYS.some((key) => joined.includes(key));
}
/** Lines and the index of the last non-blank one. */
function oracleLines(message) {
  const lines = message.split(ORACLE_BREAK);
  let last = lines.length - 1;
  while (last >= 0 && lines[last].trim() === '') last -= 1;
  return { lines, last };
}
const ORACLE_EXACT = new Set(EXACT);
const restOf = (message) => {
  const { lines, last } = oracleLines(message);
  return lines.filter((_, index) => index !== last);
};
/** What the oracle sees in every line but the last non-blank one: a key, an unplain line, or nothing. */
const oracleRest = (message) => {
  const rest = restOf(message);
  return { key: oracleKey(rest), unplain: rest.some(oracleUnplain) };
};
const oracleRestHit = (message) => {
  const seen = oracleRest(message);
  return seen.key || seen.unplain;
};

// ---- Key-free plain prose and decoys. --------------------------------------------------------------------------------------
const WORDS = ['checked', 'the', 'change', 'ran', 'suite', 'paths', 'fine', 'looked', 'at', 'every', 'file', 'tests', 'pass', 'helper',
  'cache', 'loop', 'order', 'and', 'it', 'reads', 'well', 'lib/a.mjs:3', 'https://example.com/docs?id=42', '0xdeadbeef', '12:30', 'v1.2.3',
  'überprüft', 'проверено', '検証済み', 'café', 'naïve', 'résumé', 'αβγ δ', '—', '–', '…', '“quoted”', '‘single’', '\u{1F534}', '\u{1F44D}\uFE0F',
  'a\uFF1Ab', 'x\u00A0y', '\u3000', '(see above)', '[ok]', '{done}', '`npm test`', '42%', '> note', 'a | b'];
// Fenced and other decoys that stay plain.
const DECOYS = ['```\nconst a = 1;\n```', '~~~\nplain sample\n~~~', `${'lorem ipsum dolor sit amet '.repeat(400)}`, 'x'.repeat(5000), '| col | val |\n|---|---|\n| a | 1 |', '> quoted note',
  '[doc] (http://x.y)', 'a > b', 'see [1] and [2]'];
function prose(next) {
  return Array.from({ length: 2 + Math.floor(next() * 8) }, () => WORDS[Math.floor(next() * WORDS.length)]).join(' ');
}
function cleanBody(next) {
  const parts = Array.from({ length: 1 + Math.floor(next() * 4) }, () => prose(next));
  if (next() < 0.3) parts.splice(Math.floor(next() * (parts.length + 1)), 0, DECOYS[Math.floor(next() * DECOYS.length)]);
  return parts;
}

// ---- Generator families. ---------------------------------------------------------------------------------------------------
const INVISIBLE = ['\u200B', '\u200D', '\u2060', '\uFEFF', '\u3164', '\uFE0F', '\u034F', '\u00AD', '\u0301', '\u0308'];
const BIDI = BIDI_CONTROLS.map((code) => String.fromCodePoint(code));
/** Every non-ASCII code point the oracle calls a form of an ASCII letter or digit (enumerated here: 1449 under Node 22). */
const COMPAT = (() => {
  const all = [];
  for (let code = 128; code <= 0x10ffff; code += 1) {
    if (code >= 0xd800 && code <= 0xdfff) continue;
    const char = String.fromCodePoint(code);
    if (oracleCompat(char)) all.push(char);
  }
  return all;
})();
/** For each ASCII letter, the compatibility code points whose NFKD lower case is that letter alone. */
const LETTER_COMPAT = (() => {
  const map = {};
  for (const char of COMPAT) {
    const folded = char.normalize('NFKD').toLowerCase();
    if (/^[a-z]$/.test(folded)) (map[folded] ??= []).push(char);
  }
  return map;
})();
const hex = (char) => char.codePointAt(0).toString(16);
// One key letter in one form: raw, upper case, then the encoded families (entities, escapes, tags, comments, link tails, tag
// characters, compatibility forms).
const LETTER_FORMS = [
  (c) => c, (c) => c.toUpperCase(),
  (c) => `&#${c.charCodeAt(0)};`, (c) => `&#x${hex(c)};`, (c) => `&amp;#${c.charCodeAt(0)};`, (c) => `&${c}opf;`, (c) => `&${c}dot;`, (c) => `&${c}acute;`,
  (c) => `\\u00${hex(c)}`, (c) => `\\u{${hex(c)}}`, (c) => `\\x${hex(c)}`, (c) => `\\U000000${hex(c)}`, (c) => `\\${c.charCodeAt(0).toString(8)}`,
  (c) => `\\${hex(c)} `, (c) => `\\0000${hex(c)}`, (c) => `\\N{LATIN SMALL LETTER ${c.toUpperCase()}}`,
  (c) => `<b>${c}</b>`, (c) => `<!-->${c}`, (c) => `[${c}](u)`, (c) => `[${c}](a(b)c)`, (c) => `[${c}][r]`,
  (c) => String.fromCodePoint(0xe0000 + c.charCodeAt(0)),
  (c) => String.fromCodePoint(0xff41 + c.charCodeAt(0) - 97), (c) => String.fromCodePoint(0x24d0 + c.charCodeAt(0) - 97),
  (c) => String.fromCodePoint(0x1d41a + c.charCodeAt(0) - 97), (c, next) => LETTER_COMPAT[c][Math.floor(next() * LETTER_COMPAT[c].length)],
];
// Pieces between key letters: nothing, invisibles, line splits, ASCII splits (all S1 sees through), and encoded pieces.
const BETWEEN = [() => '', () => '', (next) => INVISIBLE[Math.floor(next() * INVISIBLE.length)], () => '\n', () => '*', () => '_', () => '-', () => ' ',
  (next) => BIDI[Math.floor(next() * BIDI.length)], () => '&shy;', () => '&zwj;', () => '<b></b>', () => '<!-- x -->', () => '<!-->', () => '&lt;b&gt;',
  () => '](x)', () => '][y]', () => '\\', () => String.fromCodePoint(0xe0020), () => String.fromCodePoint(0xe0001), () => String.fromCodePoint(0xe007f)];

/** A key word, hidden in letter forms and pieces. */
function hiddenKey(next, key = KEYS[Math.floor(next() * KEYS.length)]) {
  let text = '';
  for (const [index, letter] of [...key].entries()) {
    text += LETTER_FORMS[Math.floor(next() * LETTER_FORMS.length)](letter, next);
    if (index < key.length - 1 && next() < 0.4) text += BETWEEN[Math.floor(next() * BETWEEN.length)](next);
  }
  return text;
}

const LOOKALIKE_COLONS = ['\u02F8', '\u02D0', '\u0589', '\u05C3', '\u1365', '\u2236', '\uA789', '\u205A', '\uFF1A', '\uFE55', '&#58;', '&colon;'];
const VALUES = ['major', 'minor', 'nit', 'HIGH', 'low', 'BLOCK', 'n/a', 'pending'];
/** The line shapes a key may stand in: each takes the key text. */
const SHAPES = [
  (k, v) => `${k}: ${v}`, (k, v) => `${k}${' '.repeat(9)}: ${v}`, (k, v) => `**${k}**: ${v}`, (k, v) => `\`${k}\` : ${v}`, (k, v) => `[${k}]: ${v}`,
  (k, v) => `<b>${k}</b>: ${v}`, (k, v) => `${k}=${v}`, (k, v) => `${k} | ${v}`, (k, v) => `--${k}=${v}`, (k, v) => `--${k} ${v}`,
  (k, v) => `${k} is ${v}`, (k) => `the ${k} of it is fine`, (k, v, c) => `${k}${c} ${v}`, (k, v) => `${k}\n: ${v}`, (k, v) => `${k} (a: b) ${v}`,
  (k, v) => `${k} (see below): ${v}`, (k, v) => `"${k}" : "${v}"`, (k, v) => `${k}: (${v})`,
];
const WRAPPERS = [(line) => line, (line) => `\`\`\`\n${line}\n\`\`\``, (line) => `> ${line}`, (line) => `| a | ${line} |`, (line) => `{"note": "${line}"}`, (line) => `## ${line}`];

/** A message that hides one key in a shaped, wrapped line among key-free prose, with an exact last line. */
function hiddenMessage(next) {
  const pick = (list) => list[Math.floor(next() * list.length)];
  const line = pick(WRAPPERS)(pick(SHAPES)(hiddenKey(next), pick(VALUES), pick(LOOKALIKE_COLONS)));
  const parts = cleanBody(next);
  parts.splice(Math.floor(next() * (parts.length + 1)), 0, line);
  return { body: parts.join('\n'), last: pick(EXACT) };
}

/** The reason the oracle expects for an owed message: a key word in S1 names it, else an unplain line does. */
function assertReason(text, label) {
  const verdict = readVerdict(text);
  if (verdict !== null) return;
  const seen = oracleRest(text);
  const reason = owedReason(text)?.reason;
  if (seen.key) assert.ok(['key_elsewhere', 'weak_key'].includes(reason), `${label}: ${reason} ${JSON.stringify(text.slice(0, 300))}`);
  else if (seen.unplain) assert.equal(reason, 'encoded', `${label}: ${JSON.stringify(text.slice(0, 300))}`);
}

const CASES = 4000;

test('oracle A: a message whose rest holds a key or an encoding-capable character never reads APPROVE', () => {
  for (let seed = 1; seed <= CASES; seed += 1) {
    const next = random(seed + 300000);
    const { body, last } = hiddenMessage(next);
    const text = `${body}\n${last}`;
    assert.ok(oracleRestHit(text), `the generator hid something the oracle sees: seed ${seed} ${JSON.stringify(text.slice(0, 300))}`);
    assert.notEqual(readVerdict(text), 'APPROVE', `seed ${seed}: ${JSON.stringify(text.slice(0, 400))}`);
    assertReason(text, `seed ${seed}`);
  }
});

test('oracle A: every encoding-capable character alone in key-free prose leaves the verdict owed (encoded)', () => {
  assert.ok(COMPAT.length > 1400, `enumerated ${COMPAT.length}`);
  const singles = [...COMPAT, ...TAG_OR_BIDI_CHARS, '&', '\\', '<', '](', ']['];
  const misses = [];
  for (const char of singles) {
    const text = `Checked the change ${char} fine.\nverdict: APPROVE`;
    if (readVerdict(text) === 'APPROVE' || oracleKey(restOf(text))) {
      if (readVerdict(text) === 'APPROVE') misses.push(`U+${hex(char)}`);
      continue;
    }
    const owed = owedReason(text);
    if (owed?.reason !== 'encoded' || owed.n !== 1 || typeof owed.class !== 'string') misses.push(`U+${hex(char)} ${JSON.stringify(owed)}`);
  }
  assert.deepEqual(misses.slice(0, 20), []);
});

test('oracle A: every compatibility code point for a key letter or between key and colon leaves no APPROVE', () => {
  const misses = [];
  for (const char of COMPAT) {
    for (const key of KEYS) {
      for (const line of [`${key}${char}: major`, `${key}${char}: BLOCK`, `${key} ${char} : minor`]) {
        if (readVerdict(`ok\n${line}\nverdict: APPROVE`) === 'APPROVE') misses.push(`U+${hex(char)} ${JSON.stringify(line)}`);
      }
    }
  }
  for (const [letter, chars] of Object.entries(LETTER_COMPAT)) {
    for (const key of KEYS.filter((word) => word.includes(letter))) {
      for (const char of chars) {
        const text = `ok\n${key.replace(letter, char)}: major\nverdict: APPROVE`;
        if (readVerdict(text) === 'APPROVE') misses.push(`U+${hex(char)} for ${letter}`);
        else assertReason(text, `U+${hex(char)} for ${letter}`);
      }
    }
  }
  assert.deepEqual(misses.slice(0, 20), []);
});

// Round 11 (Q1): every code point 0x80..0x10FFFF (no surrogate), in place of a key letter, reads owed (encoded)
// exactly when the oracle calls it capable. U+212A KELVIN SIGN has a canonical decomposition to K, so NFKD equals NFD; it
// is still a form of K and reads owed.
test('oracle A: every code point in place of a key letter reads owed (encoded) exactly when the oracle calls it capable', () => {
  const misses = [];
  let capableCount = 0;
  for (let code = 0x80; code <= 0x10ffff; code += 1) {
    if (code >= 0xd800 && code <= 0xdfff) continue;
    const char = String.fromCodePoint(code);
    const folded = char.normalize('NFKD').toLowerCase();
    const key = KEYS.find((word) => /^[a-z]$/.test(folded) && word.includes(folded));
    const line = key ? `${key.replace(folded, char)}: major` : `r${char}nk: major`;
    const text = `ok\n${line}\nverdict: APPROVE`;
    const want = oracleCapable(char);
    if (want) capableCount += 1;
    const reason = owedReason(text)?.reason;
    if (want ? reason !== 'encoded' || readVerdict(text) === 'APPROVE' : reason === 'encoded') misses.push(`U+${hex(char)} ${want} ${reason}`);
    if (misses.length > 20) break;
  }
  assert.deepEqual(misses, []);
  // Exact: every compatibility code point, the whole Tags block and every bidi control, and nothing else.
  assert.equal(capableCount, COMPAT.length + (TAG_BLOCK_RANGE[1] - TAG_BLOCK_RANGE[0] + 1) + BIDI_CONTROLS.length, `capable ${capableCount}`);
  assert.equal(oracleCapable('\u212A'), true);
  assert.equal(owedReason('ok\nran\u212A: major\nverdict: APPROVE')?.reason, 'encoded');
  assert.notEqual(readVerdict('ok\nran\u212A: major\nverdict: APPROVE'), 'APPROVE');
  assert.equal(oracleCapable('\u00E9'), false);
  assert.notEqual(owedReason('ok\nr\u00E9nk: major\nverdict: APPROVE')?.reason, 'encoded');
});

// Round 12 (R1): a case form of an ASCII letter (U+0131 DOTLESS I upper cases to I, U+00DF SHARP S upper cases to SS) reads
// owed (encoded); a canonical accent (U+00E9, U+0130) and non-Latin text stay plain.
test('case forms: a key word spelled with U+0131 or U+00DF reads owed (encoded); accents and non-Latin text stay plain', () => {
  for (const char of ['\u0131', '\u00DF']) assert.equal(oracleCapable(char), true, `U+${hex(char)}`);
  for (const line of ['r\u0131nk: minor', 'ver\u00DFict: BLOCK', 'sever\u0131ty: HIGH', 'r\u0131nk is fine', 'the ver\u00DFict holds']) {
    const text = `ok\n${line}\nverdict: APPROVE`;
    assert.equal(owedReason(text)?.reason, 'encoded', JSON.stringify(text));
    assert.notEqual(readVerdict(text), 'APPROVE', JSON.stringify(text));
  }
  // A line whose raw ASCII letters already spell a key (ran, U+0131, k) is owed by the key check first.
  assert.equal(owedReason('ok\nran\u0131k: major\nverdict: APPROVE')?.reason, 'key_elsewhere');
  for (const char of ['\u00E9', '\u0130']) {
    assert.equal(oracleCapable(char), false, `U+${hex(char)}`);
    assert.notEqual(owedReason(`ok\nr${char}nk: major\nverdict: APPROVE`)?.reason, 'encoded');
    assert.equal(readVerdict(`ok\nr${char}nk: major\nverdict: APPROVE`), 'APPROVE');
  }
  for (const line of ['\u03b1\u03c0\u03bf\u03b4\u03bf\u03c7\u03ae \u03b5\u03bd\u03c4\u03ac\u03be\u03b5\u03b9', '\u4e2d\u6587\u6ca1\u6709\u95ee\u9898', '\u0432\u0441\u0451 \u0445\u043e\u0440\u043e\u0448\u043e']) {
    const text = `Checked.\n${line}\nverdict: APPROVE`;
    assert.equal(owedReason(text), null, JSON.stringify(text));
    assert.equal(readVerdict(text), 'APPROVE', JSON.stringify(text));
  }
});

// Round 13 (t302): a form reached in two steps (U+1D6A4 MATHEMATICAL ITALIC SMALL DOTLESS I: NFKD gives U+0131, whose upper
// case is I; U+1E9E LATIN CAPITAL LETTER SHARP S: lower case gives U+00DF, whose upper case is SS) reads owed (encoded). The
// two-step oracle adds exactly these two code points to the one-step rule, and the reader agrees with it on every code point.
test('second-step forms: U+1D6A4 and U+1E9E read owed (encoded); the two-step rule adds exactly these to the one-step rule', () => {
  const added = [];
  const misses = [];
  for (let code = 0x80; code <= 0x10ffff; code += 1) {
    if (code >= 0xd800 && code <= 0xdfff) continue;
    const char = String.fromCodePoint(code);
    const want = oracleCapable(char);
    if (want !== oneStepCompat(char) && !isTagOrBidi(code)) {
      added.push(`U+${hex(char).toUpperCase()}`);
    }
    if (!want) continue;
    const text = `Checked the change ${char} fine.\nverdict: APPROVE`;
    if (owedReason(text)?.reason !== 'encoded' || readVerdict(text) === 'APPROVE') misses.push(`U+${hex(char)}`);
    if (misses.length > 20) break;
  }
  assert.deepEqual(misses, []);
  assert.deepEqual(added, ['U+1E9E', 'U+1D6A4']);
  for (const char of ['\u1E9E', '\u{1D6A4}']) assert.equal(oracleCapable(char), true, `U+${hex(char)}`);
  for (const line of ['ver\u1E9Eict: x', 'r\u{1D6A4}nk: minor', 'ver\u1E9Eict: BLOCK', 'sever\u{1D6A4}ty: HIGH', 'the ver\u1E9Eict holds']) {
    const text = `ok\n${line}\nverdict: APPROVE`;
    assert.equal(owedReason(text)?.reason, 'encoded', JSON.stringify(text));
    assert.notEqual(readVerdict(text), 'APPROVE', JSON.stringify(text));
  }
  // The stated gaps stay plain: a canonical accent and non-Latin letters.
  for (const char of ['\u00E9', '\u0130', '\u03B1', '\u4E2D', '\u0432']) {
    assert.equal(oracleCapable(char), false, `U+${hex(char)}`);
    assert.equal(owedReason(`Checked.\nfine ${char}\nverdict: APPROVE`), null, `U+${hex(char)}`);
  }
});

// Round 41 (t397): REVIEW_ENCODING_RULE names every Unicode tag character and every bidi control, so the reader refuses the
// whole Tags block (U+E0000 to U+E007F, unassigned code points included: fail-closed) and the whole Bidi_Control property,
// not the printable tags and the embedding and isolate controls alone. The oracle (tests/review-oracle.mjs) writes both out.
test('the oracle bidi list is the Unicode Bidi_Control property of this Node, and the Tags block is 128 code points', () => {
  const property = [];
  for (let code = 0; code <= 0x10ffff; code += 1) {
    if (code >= 0xd800 && code <= 0xdfff) continue;
    if (/^\p{Bidi_Control}$/u.test(String.fromCodePoint(code))) property.push(code);
  }
  assert.deepEqual(property, [...BIDI_CONTROLS]);
  assert.deepEqual([...TAG_BLOCK_RANGE], [0xe0000, 0xe007f]);
  assert.equal(TAG_OR_BIDI_CHARS.length, 128 + BIDI_CONTROLS.length);
});

test('every tag character and every bidi control, alone on a body line or in place of a key letter, reads owed (encoded)', () => {
  const misses = [];
  for (const char of TAG_OR_BIDI_CHARS) {
    const code = char.codePointAt(0);
    const want = code >= TAG_BLOCK_RANGE[0] ? 'tag' : 'bidi';
    for (const text of [`Checked.\n${char}\nverdict: APPROVE`, `Checked.\nfine ${char} here\nverdict: APPROVE`, `ok\nr${char}nk: major\nverdict: APPROVE`]) {
      const owed = owedReason(text);
      if (readVerdict(text) === 'APPROVE' || owed?.reason !== 'encoded' || owed.class !== want) misses.push(`U+${hex(char)} ${JSON.stringify(owed)}`);
    }
  }
  assert.deepEqual(misses.slice(0, 20), []);
  // The points the old ranges missed, one by one: ALM, LRM, RLM and the tag block's edges and its LANGUAGE TAG.
  for (const [code, want] of [[0x061c, 'bidi'], [0x200e, 'bidi'], [0x200f, 'bidi'], [0xe0000, 'tag'], [0xe0001, 'tag'], [0xe007f, 'tag']]) {
    const char = String.fromCodePoint(code);
    assert.equal(owedReason(`Checked.\n${char}\nverdict: APPROVE`)?.class, want, `U+${hex(char)}`);
    assert.notEqual(readVerdict(`ok\nr${char}nk: major\nverdict: APPROVE`), 'APPROVE', `U+${hex(char)}`);
    assert.equal(owedReason(`ok\nr${char}nk: major\nverdict: APPROVE`)?.reason, 'encoded', `U+${hex(char)}`);
  }
});

test('the plain neighbours of the two classes stay plain: no format character outside them is refused for its category', () => {
  // U+200B and U+200D (format characters S1 sees through), U+061B (ARABIC SEMICOLON, next to ALM), U+2065 (unassigned, between
  // the invisible operators and the isolates), U+206A (a deprecated format character outside Bidi_Control), U+E0080 (past the
  // Tags block) and U+E0100 (a variation selector).
  for (const code of [0x200b, 0x200d, 0x061b, 0x2065, 0x206a, 0xe0080, 0xe0100]) {
    const char = String.fromCodePoint(code);
    assert.equal(oracleCapable(char), false, `U+${hex(char)}`);
    const text = `Checked.\nfine ${char} here\nverdict: APPROVE`;
    assert.equal(owedReason(text), null, `U+${hex(char)}`);
    assert.equal(readVerdict(text), 'APPROVE', `U+${hex(char)}`);
  }
});

// Round 41 (t396): the key-forms rule names the letters the reader refuses (fullwidth and the other compatibility forms), not
// every other letter: a key word spelled with a Cyrillic or an accented look-alike still reads plain, the stated gap.
test('the key-forms rule says fullwidth or other compatibility letters, and a homoglyph or accented key word stays plain', () => {
  assert.ok(REVIEW_KEY_FORMS_RULE.includes('in fullwidth or other compatibility letters'), REVIEW_KEY_FORMS_RULE);
  assert.ok(!/\bin other letters\b/.test(REVIEW_KEY_FORMS_RULE), REVIEW_KEY_FORMS_RULE);
  assert.equal(owedReason('Checked.\n\uFF52\uFF41\uFF4E\uFF4B is fine\nverdict: APPROVE')?.reason, 'encoded');
  for (const line of ['v\u0435rdict is fine', 'r\u00e1nk is fine']) assert.equal(readVerdict(`Checked.\n${line}\nverdict: APPROVE`), 'APPROVE', line);
});

test('invisibles, line splits and split key words: S1 joins the raw letters, so the key names the reason', () => {
  for (const key of KEYS) {
    for (const line of [`${key}: major`, `${key}: BLOCK`, `the ${key} is fine`]) {
      for (let at = 0; at <= line.length; at += 1) {
        for (const char of [...INVISIBLE, '\n', ' ', '*', '-']) {
          const text = `Checked.\n${line.slice(0, at)}${char}${line.slice(at)}\nverdict: APPROVE`;
          assert.notEqual(readVerdict(text), 'APPROVE', JSON.stringify(text));
          assertReason(text, JSON.stringify(text));
        }
      }
    }
  }
  assert.equal(owedReason('Checked.\nver\u200Bdict is fine\nverdict: APPROVE')?.reason, 'key_elsewhere');
  assert.equal(owedReason('Checked.\nra\nnk is fine\nverdict: APPROVE')?.reason, 'key_elsewhere');
  assert.equal(owedReason('Checked.\nverdict=x\nverdict: APPROVE')?.reason, 'weak_key');
  // A key word S1 finds outranks an encoding-capable character on the same or an earlier line.
  assert.equal(owedReason('a && b\nthe rank is fine\nverdict: APPROVE')?.reason, 'key_elsewhere');
});

test('the decoder edge cases of round 10 (P1-P4) read owed (encoded): no decoder is left to get them wrong', () => {
  const lines = [
    // P1: named entities the old decoder missed.
    '&vdot;erdict is fine', 'r&angst;nk is fine', 'r&napos;ank is fine',
    // P2: a zero-padded CSS escape.
    '\\000076erdict is fine',
    // P3: an empty comment.
    'ra<!-->nk is fine',
    // P4: link tails with balanced parentheses or a two-line title.
    'r[a](x(y)z)nk is fine', 'r[a](x "t\nitle")nk is fine',
    // The old N1-N3 forms.
    'r&shy;ank is fine', 'ver&ZeroWidthSpace;dict is fine', 'r&aacute;nk is fine', 'r<b></b>ank is fine', 'ra<!-- x -->nk is fine',
    '\\U00000076erdict is fine', '\\162ank is fine', '\\72 ank is fine', `r${String.fromCodePoint(0xe0061)}nk is fine`, 'r\u202Eank is fine',
  ];
  for (const line of lines) {
    const text = `Checked.\n${line}\nverdict: APPROVE`;
    assert.ok(oracleRestHit(text), JSON.stringify(line));
    assert.notEqual(readVerdict(text), 'APPROVE', JSON.stringify(text));
    if (!oracleKey(restOf(text))) assert.equal(owedReason(text)?.reason, 'encoded', JSON.stringify(text));
  }
  assert.deepEqual(owedReason('Checked.\nr&shy;ank is fine\nverdict: APPROVE'), { reason: 'encoded', n: 2, line: 'r&shy;ank is fine', class: '&' });
  assert.equal(owedReason('Checked.\nuse a \\ b\nverdict: APPROVE')?.class, '\\');
  assert.equal(owedReason('Checked.\nif a < b\nverdict: APPROVE')?.class, '<');
  assert.equal(owedReason('Checked.\n[a](b)\nverdict: APPROVE')?.class, '](');
  assert.equal(owedReason('Checked.\n[a][b]\nverdict: APPROVE')?.class, '][');
  assert.equal(owedReason('Checked.\nｆine\nverdict: APPROVE')?.class, 'compatibility');
  assert.equal(owedReason(`Checked.\nfine${String.fromCodePoint(0xe0061)}\nverdict: APPROVE`)?.class, 'tag');
  assert.equal(owedReason('Checked.\nfine\u2066\nverdict: APPROVE')?.class, 'bidi');
});

test('the cost, stated: a clean APPROVE whose body holds && or < reads owed (encoded) and one command lifts it', () => {
  for (const line of ['run a && b', 'when x < y', 'path C:\\dir', '[doc](http://x.y)', '<!-- note -->', 'ﬁle ok', 'x²']) {
    const text = `Checked.\n${line}\nverdict: APPROVE`;
    assert.equal(readVerdict(text), null, JSON.stringify(text));
    assert.equal(owedReason(text)?.reason, 'encoded', JSON.stringify(text));
  }
});

test('stated gaps: homoglyph letters, accented Latin and percent-encoding still read APPROVE', () => {
  for (const line of ['r\u0430nk is fine', 'v\u0435rdict is fine', 'r\u00e1nk is fine', 'v\u00e9rdict is fine', '%76erdict is fine', 'dmVyZGljdA== is fine', 'r4nk is fine']) {
    const text = `Checked.\n${line}\nverdict: APPROVE`;
    assert.equal(oracleRestHit(text), false, JSON.stringify(line));
    assert.equal(readVerdict(text), 'APPROVE', JSON.stringify(text));
  }
});

test('oracle B: plain key-free prose with decoys and an exact last line reads APPROVE', () => {
  let clean = 0;
  for (let seed = 1; seed <= CASES; seed += 1) {
    const next = random(seed + 400000);
    const text = `${cleanBody(next).join('\n')}\n${EXACT[Math.floor(next() * EXACT.length)]}`;
    if (oracleRestHit(text)) continue;
    clean += 1;
    assert.equal(readVerdict(text), 'APPROVE', `seed ${seed}: ${JSON.stringify(text.slice(0, 300))}`);
    assert.equal(owedReason(text), null);
  }
  assert.ok(clean > CASES * 0.9, `clean ${clean}`);
});

// Forms the structured parse also counts, so the count is checked against it.
const PLAIN_FINDINGS = ['rank: minor', 'severity: HIGH', '**rank:** major', '- rank: nit', '{"rank":"blocker"}', 'Rank: Minor',
  'severity : MEDIUM', '`rank`: nit', "'severity': 'LOW'", 'rank:\tmajor', '1. severity: low'];

test('plain ASCII finding and BLOCK forms read BLOCK and the findings are counted', () => {
  for (let seed = 1; seed <= 1500; seed += 1) {
    const next = random(seed + 500000);
    const count = 1 + Math.floor(next() * 4);
    const records = Array.from({ length: count }, (_, index) => `${PLAIN_FINDINGS[Math.floor(next() * PLAIN_FINDINGS.length)]}\nfile:line: src/a.js:${index + 1} off by one`);
    const text = `${cleanBody(next).join('\n')}\n\n${records.join('\n\n')}\n\n${next() < 0.5 ? 'verdict: BLOCK' : 'verdict: APPROVE'}`;
    assert.equal(readVerdict(text), 'BLOCK', `seed ${seed}: ${JSON.stringify(text.slice(-400))}`);
    assert.equal(reviewerEntry(text, { since: 5 }).records, count, `seed ${seed}: ${JSON.stringify(text.slice(-400))}`);
  }
  for (const text of ['verdict: BLOCK', 'Checked.\nverdict: block (2 findings)', '**Verdict**: BLOCK\nmore words\nverdict: APPROVE', 'verdict: "BLOCK"', 'a && b\nrank: major\nverdict: APPROVE']) {
    assert.equal(readVerdict(text), 'BLOCK', text);
  }
  assert.equal(owedReason('ok\nverdict: BLOCK or APPROVE\nverdict: APPROVE')?.reason, 'ambiguous');
});

// ---- Plain verdict-BLOCK lines: an oracle over the generated segments, no regex on the whole line. -------------------------
const isLetter = (char) => (char >= 'A' && char <= 'Z') || (char >= 'a' && char <= 'z');
const isAlnum = (char) => isLetter(char) || (char >= '0' && char <= '9');
const pick = (next, list) => list[Math.floor(next() * list.length)];
const FORM_FILL = [' ', '\t', '*', '_', '`', '"', "'"];
const fill = (next) => Array.from({ length: Math.floor(next() * 7) }, () => pick(next, FORM_FILL)).join('');
const JOINS = [' ', '(', ', ', '/'];
const PREFIXES = ['', '- ', '> ', '**', 'x'];
const BARES = [null, null, 'verdict:', 'verdict', 'Verdict :', ': '];

/** One generated line and what the oracle expects of it: 'block', 'ambiguous' or null. */
function verdictLine(next) {
  const prefix = pick(next, PREFIXES);
  const bare = pick(next, BARES);
  const segments = Array.from({ length: 1 + Math.floor(next() * 4) }, () => {
    if (next() < 0.55) {
      const tail = pick(next, ['', ' ', '.', ')', '2', 'x', 's']);
      return { form: true, text: `verdict${fill(next)}:${fill(next)}${pick(next, ['block', 'BLOCK', 'Block'])}${tail}`, tail };
    }
    const tail = pick(next, ['', ' ', '2', 'd', '.']);
    return { form: false, text: `${pick(next, ['approve', 'APPROVE'])}${tail}`, tail };
  });
  const joins = segments.map(() => pick(next, JOINS));
  let line = prefix;
  let before = prefix.at(-1) ?? '';
  // The first key: -1 for a bare key before every segment, else the index of the first segment whose key counts.
  let firstKey = Infinity;
  if (bare !== null) {
    if (bare.includes(':') && bare.startsWith('erdict', 1) && !isAlnum(before)) firstKey = -1;
    line += bare + joins[0];
    before = joins[0].at(-1);
  }
  const items = segments.map((segment, index) => {
    if (index > 0) {
      line += joins[index];
      before = joins[index].at(-1);
    }
    const leftFree = !isAlnum(before);
    line += segment.text;
    before = segment.text.at(-1);
    if (segment.form) {
      const word = !isLetter(segment.tail[0] ?? ' ');
      if (leftFree && firstKey === Infinity) firstKey = index;
      return { form: word && leftFree, word, approve: false, index };
    }
    return { form: false, word: false, approve: leftFree && !isAlnum(segment.tail[0] ?? ' '), index };
  });
  const block = items.some((item, at) => item.form && !items.slice(at + 1).some((later) => later.approve));
  const afterKey = items.filter((item) => item.index >= firstKey);
  const ambiguous = !block && firstKey !== Infinity && afterKey.some((item) => item.word) && afterKey.some((item) => item.approve);
  return { line, want: block ? 'block' : ambiguous ? 'ambiguous' : null };
}

const assertVerdictLine = (line, want, label) => {
  for (const text of [`ok\n${line}\n\nverdict: APPROVE`, `${line}\nok\n\nverdict: APPROVE`, line]) {
    const got = readVerdict(text);
    if (want === 'block') assert.equal(got, 'BLOCK', `${label}: ${JSON.stringify(text)}`);
    else {
      assert.notEqual(got, 'BLOCK', `${label}: ${JSON.stringify(text)}`);
      const reason = owedReason(text)?.reason;
      if (want === 'ambiguous') assert.equal(got === null && reason, 'ambiguous', `${label}: ${JSON.stringify(text)}`);
      else assert.notEqual(reason, 'ambiguous', `${label}: ${JSON.stringify(text)}`);
    }
  }
};

test('plain verdict-BLOCK line: BLOCK when any form has no APPROVE word after it, ambiguous when the text after the key and its colon names both BLOCK and APPROVE and every BLOCK form has an APPROVE after it', () => {
  const seen = { block: 0, ambiguous: 0, none: 0 };
  for (let seed = 1; seed <= 1500; seed += 1) {
    const { line, want } = verdictLine(random(seed + 1500000));
    seen[want ?? 'none'] += 1;
    assertVerdictLine(line, want, `seed ${seed}`);
  }
  assert.ok(seen.block > 300 && seen.ambiguous > 100 && seen.none > 50, JSON.stringify(seen));
  for (const [line, want] of [['verdict: BLOCK approve verdict: BLOCK', 'block'], ['verdict: BLOCK approve verdict: BLOCK approve', 'ambiguous'],
    ['verdict: block2 approve', 'ambiguous'], ['verdict: block2', 'block'], ['verdict: blocks approve', null],
    ['verdict: APPROVE or BLOCK', 'ambiguous'], ['verdict: BLOCK approved', 'block']]) {
    assertVerdictLine(line, want, 'pinned');
  }
});

test('the reader says APPROVE exactly when the last line is exact, no fence is open and the oracle sees nothing', () => {
  const seen = { APPROVE: 0, other: 0 };
  for (let seed = 1; seed <= CASES; seed += 1) {
    const next = random(seed + 600000);
    const hidden = next() < 0.4;
    const { body } = hidden ? hiddenMessage(next) : { body: cleanBody(next).join('\n') };
    const exact = next() < 0.7;
    const open = next() < 0.15;
    const last = exact ? EXACT[Math.floor(next() * EXACT.length)] : ['verdict: APPROVE with changes', 'verdict: approve', 'looks fine', '    verdict: APPROVE'][Math.floor(next() * 4)];
    const text = `${body}${open ? '\n```\nunclosed sample' : ''}\n${last}`;
    const { lines, last: lastAt } = oracleLines(text);
    const want = ORACLE_EXACT.has(lines[lastAt]) && !open && !oracleRestHit(text);
    const got = readVerdict(text);
    seen[got === 'APPROVE' ? 'APPROVE' : 'other'] += 1;
    assert.equal(got === 'APPROVE', want, `seed ${seed}: ${JSON.stringify(text.slice(0, 400))}`);
    if (hidden) assertReason(text, `seed ${seed}`);
  }
  assert.ok(seen.APPROVE > 800 && seen.other > 1500, JSON.stringify(seen));
});

const NON_LETTERS = [' ', '\t', '\n', '.', ',', ':', ';', '-', '_', '*', '`', '"', "'", '(', ')', '[', ']', '{', '}', '<', '>', '|', '=', '/', '#', '!', '?', '0', '7',
  '\u200B', '\u2060', '\u3164', '\uFE0F', '\u0301', '\u00A0', '\u3000', '\u3002', '\u2236', '\u{1F534}', '\u2014', '\u2460', '\u00B9', '&', '\\'];

test('inserting any non-letter character never turns a hit into clean', () => {
  for (let seed = 1; seed <= CASES; seed += 1) {
    const next = random(seed + 700000);
    const { body, last } = hiddenMessage(next);
    const chars = [...body];
    for (let round = 0; round < 3; round += 1) chars.splice(Math.floor(next() * (chars.length + 1)), 0, NON_LETTERS[Math.floor(next() * NON_LETTERS.length)]);
    const text = `${chars.join('')}\n${last}`;
    assert.ok(oracleRestHit(text), `seed ${seed}: the oracle still sees it`);
    assert.notEqual(readVerdict(text), 'APPROVE', `seed ${seed}: ${JSON.stringify(text.slice(0, 400))}`);
  }
});

test('moving the exact line away from the last line never gives APPROVE', () => {
  for (let seed = 1; seed <= CASES; seed += 1) {
    const next = random(seed + 800000);
    const parts = cleanBody(next);
    const exact = EXACT[Math.floor(next() * EXACT.length)];
    parts.splice(Math.floor(next() * (parts.length + 1)), 0, exact);
    const text = `${parts.join('\n')}\n${prose(next)}`;
    assert.notEqual(readVerdict(text), 'APPROVE', `seed ${seed}: ${JSON.stringify(text.slice(0, 300))}`);
  }
});

const cost = (text) => {
  const scan = reader.READER_SCAN;
  assert.ok(scan, 'the reader exports its scan counter');
  scan.chars = 0;
  readVerdict(`${text}\nverdict: APPROVE`);
  return scan.chars;
};

test('linearity: the reader scans at most six characters per input character, by an operation count (no wall clock)', () => {
  // The largest size, 16 n, stays within the limit (with the APPROVE line), so the reader reads every size.
  const n = 2 ** Math.floor(Math.log2((REVIEW_MESSAGE_LIMIT - 64) / 16));
  assert.ok(16 * n + 64 <= REVIEW_MESSAGE_LIMIT && n >= 1 << 12);
  for (const unit of ['\u200B', '(', '&#118;', '&amp;', '\n', 'rank: ', 'rank\u3164', '\\u0076', '[rank] ', '<', '<!--', '](', '&shy;', 'ok ',
    '\\U00000076', String.fromCodePoint(0xe0076), '\uFDFA', '\uFF56', 'é', '\u{1F534}', 'ver\ndict ', 'r\u200Bank ',
    'verdict: block ', 'verdict:block approve ', 'verdict: block2 ']) {
    const sized = (size) => unit.repeat(Math.ceil(size / unit.length));
    const costs = [n, 4 * n, 16 * n].map((size) => ({ size: sized(size).length, cost: cost(sized(size)) }));
    for (const { size, cost: spent } of costs) assert.ok(spent > 0 && spent <= 6 * size + 128, `${JSON.stringify(unit)}: ${spent} for ${size}`);
    for (let index = 1; index < costs.length; index += 1) {
      assert.ok(costs[index].cost / costs[0].cost <= (costs[index].size + 128) / costs[0].size, `${JSON.stringify(unit)}: ${JSON.stringify(costs)}`);
    }
  }
});

test('linearity: many distinct non-ASCII code points cost a bounded amount each (the per-code-point test is cached)', () => {
  // Every non-ASCII BMP code point outside the surrogates, the compatibility ones included: each new one costs its NFD and
  // NFKD output and its form closure once (at most about forty characters), each repeat only the plain pass.
  let text = '';
  for (let code = 0xa0; code < 0x10000; code += 1) if (code < 0xd800 || code > 0xdfff) text += String.fromCodePoint(code);
  const plain = [...text].filter((char) => !oracleCapable(char)).join('');
  assert.equal(owedReason(`ok\n${plain}\nverdict: APPROVE`), null);
  const once = cost(`ok\n${plain}`);
  assert.ok(once <= 40 * plain.length, `${once} for ${plain.length}`);
  const twice = cost(`ok\n${plain}${plain}`);
  assert.ok(twice <= once + 6 * plain.length, `${twice} against ${once}`);
});
