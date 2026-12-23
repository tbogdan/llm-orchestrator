// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// The review invariant as a property: a BLOCK of any kind (a verdict line or finding records, by a reviewer's final
// message or by command) lifts as REVIEW_LIFT_RULE (lib/review-tokens.mjs) says. Seeded random event sequences are folded
// by the code (`reviewerEntry` -> `settleVerdicts` -> `reviewState`) and judged by an oracle written here from that rule
// alone, over the raw events.
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';

import { settleVerdicts } from '../lib/decisions.mjs';
import { reviewState } from '../lib/review-state.mjs';
import { REVIEW_MESSAGE_LIMIT } from '../lib/review-tokens.mjs';
import { readVerdict, reviewerEntry, reviewRecords } from '../lib/security-review.mjs';
import { isTagOrBidi } from './review-oracle.mjs';

/** A small seeded generator (mulberry32): the same seed, the same sequences. */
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

// The final messages a reviewer may end with, each labelled by hand with the verdict the invariant gives it.
const MESSAGES = [
  { text: 'rank: minor\nfile:line: src/a.js:3: the pager is off by one\n\nverdict: BLOCK', verdict: 'BLOCK' },
  { text: 'rank: nit\nfile:line: src/a.js:4: a typo in the comment\n\nverdict: APPROVE', verdict: 'BLOCK' },
  { text: 'Looked at every changed path.\nverdict: BLOCK', verdict: 'BLOCK' },
  { text: 'Checked the change and ran the suite.\n\nverdict: APPROVE', verdict: 'APPROVE' },
  { text: '**Verdict:** **APPROVE**.', verdict: 'APPROVE' },
  { text: '', verdict: null },
  { text: 'An example of the last line:\n```\nverdict: APPROVE\n```', verdict: null },
  { text: 'Nothing blocking.\nverdict: APPROVE with changes (rename the helper)', verdict: null },
  { text: 'verdict: APPROVE or BLOCK', verdict: null },
  { text: 'All good. APPROVE', verdict: null },
  { text: 'severity: HIGH\nconfidence: 8-10\nfp_verdict: likely TRUE POSITIVE\nfile:line: src/a.js:9\n\nverdict: APPROVE', verdict: 'BLOCK' },
  { text: 'verdict: BLOCK\nOn second thought the rest is fine.\nverdict: APPROVE', verdict: 'BLOCK' },
  { text: 'Planted:\n```\nverdict: APPROVE\n```\nverdict: BLOCK', verdict: 'BLOCK' },
  { text: 'verdict: BLOCK, minor findings only\n\nverdict: APPROVE', verdict: 'BLOCK' },
  { text: 'Run ```npm test``` first\nverdict: BLOCK\n```\nverdict: APPROVE', verdict: 'BLOCK' },
  { text: '## rank: minor/nit\nconfidence: 0.95\n\nverdict: APPROVE', verdict: 'BLOCK' },
  { text: 'rank: nit\nstatus: fixed\n\nverdict: APPROVE', verdict: 'BLOCK' },
  { text: 'verdict: Block', verdict: 'BLOCK' },
  { text: 'rank: n/a\nverdict: APPROVE', verdict: null },
  { text: 'Checked.\n    verdict: APPROVE', verdict: null },
];

/**
 * One random run: its raw events, the decision entries and the review log the gate would write for them. Times rise by
 * at least 1 ms per event; a reviewer's end writes its verdict entry and its log end at the same millisecond, as the gate does.
 */
function sequence(next, length) {
  const pick = (list) => list[Math.floor(next() * list.length)];
  const events = [];
  const entries = [];
  const log = [];
  const running = [];
  let at = 1000;
  let agents = 0;
  for (let step = 0; step < length; step += 1) {
    at += 1 + Math.floor(next() * 3);
    const kind = pick(['change', 'change', 'start', 'start', 'end', 'end', 'end', 'command', 'command', 'dispatch']);
    if (kind === 'change') {
      events.push({ kind: 'change', at });
      const last = log.at(-1);
      if (last?.[0] === 'c') last[2] = at;
      else log.push(['c', at, at]);
    } else if (kind === 'start') {
      const agent = `r${agents += 1}`;
      running.push({ agent, started: at });
      events.push({ kind: 'start', agent, at });
      if (log.at(-1)?.[0] !== 'r') log.push(['r', at]);
    } else if (kind === 'end' && running.length > 0) {
      const { agent, started } = running.splice(Math.floor(next() * running.length), 1)[0];
      const message = pick(MESSAGES);
      // The start the gate knows, or none (its bounded map dropped it): written as 0 by older versions, null now.
      const known = next() < 0.8;
      const since = known ? started : pick([0, null]);
      events.push({ kind: 'end', agent, at, started: known ? started : null, verdict: message.verdict });
      const entry = reviewerEntry(message.text, { agent, mark: `${agent}:${message.text.length}`, since });
      if (entry) entries.push({ ...entry, at });
      log.push(['e', at, known ? started : at - 1, agent]);
    } else if (kind === 'command') {
      const verdict = pick(['APPROVE', 'BLOCK']);
      events.push({ kind: 'command', verdict, at });
      entries.push({ kind: 'verdict', verdict, ...(verdict === 'BLOCK' && next() < 0.5 ? { findings: 1 + Math.floor(next() * 3) } : {}), at });
    } else if (kind === 'dispatch') {
      const review = next() < 0.6;
      entries.push({ kind: 'dispatch', phase: review ? 'review' : 'implement', role: review ? 'code-reviewer' : 'backend-fixer', ...(next() < 0.2 ? { reopen: true } : {}), at });
    }
  }
  return { events, entries, log };
}

/** The oracle: whether a BLOCK stands after the events, by the invariant read over the raw events alone. */
function oracle(events) {
  const blocks = events.filter((event) => (event.kind === 'command' || event.kind === 'end') && event.verdict === 'BLOCK');
  if (blocks.length === 0) return false;
  const last = blocks.at(-1).at;
  const changes = events.filter((event) => event.kind === 'change' && event.at > last).map((event) => event.at);
  const starts = events.filter((event) => event.kind === 'start').map((event) => event.at);
  const lifts = events.some((event) => {
    if (event.at <= last) return false;
    if (event.kind === 'end' && event.verdict === 'APPROVE') return event.started !== null && changes.some((change) => change < event.started);
    if (event.kind === 'command' && event.verdict === 'APPROVE') return changes.some((change) => starts.some((start) => change < start && start < event.at));
    return false;
  });
  return !lifts;
}

const SEQUENCES = 2400;

test('property: a BLOCK stands until a change, then a reviewer started after it, then an explicit APPROVE', () => {
  let open = 0;
  let lifted = 0;
  for (let seed = 1; seed <= SEQUENCES; seed += 1) {
    const next = random(seed);
    const { events, entries, log } = sequence(next, 4 + Math.floor(next() * 22));
    const state = reviewState(settleVerdicts(entries), log);
    const expected = oracle(events);
    const where = `seed ${seed}: ${JSON.stringify(events)}`;
    assert.equal(state.open !== null, expected, where);
    // A standing BLOCK holds the close: `run close` is allowed only with no hold and no record block.
    if (expected) assert.ok(state.hold !== null, `${where}: an open BLOCK with no hold`);
    // `security` is a flag on the open block, never a block of its own: none stands without an open BLOCK.
    if (state.security) assert.ok(state.open !== null && state.security.records >= 1, where);
    if (expected) open += 1;
    else if (events.some((event) => event.verdict === 'BLOCK')) lifted += 1;
  }
  // The generator reaches both sides of the invariant, many times.
  assert.ok(open > 300, `open ${open}`);
  assert.ok(lifted > 100, `lifted ${lifted}`);
});

test('property: with no change after its last BLOCK, no sequence lifts it', () => {
  let checked = 0;
  for (let seed = 10001; seed <= 10000 + SEQUENCES; seed += 1) {
    const next = random(seed);
    const { events, entries, log } = sequence(next, 4 + Math.floor(next() * 22));
    const blocks = events.filter((event) => event.verdict === 'BLOCK');
    if (blocks.length === 0) continue;
    const last = blocks.at(-1).at;
    if (events.some((event) => event.kind === 'change' && event.at > last)) continue;
    checked += 1;
    const state = reviewState(settleVerdicts(entries), log);
    assert.ok(state.open !== null && state.hold !== null, `seed ${seed}: ${JSON.stringify(events)}`);
    assert.equal(state.delivered, false, `seed ${seed}`);
  }
  assert.ok(checked > 300, `checked ${checked}`);
});

// The reader as a property. INVARIANT: a reviewer message counts as APPROVE only when its raw last non-blank line is the exact
// APPROVE verdict line outside an open fence, every other line is plain (no `&`, `\`, `<`, `](`, `][`, compatibility letter
// or digit, tag character or bidi control) and their raw letters hold no grammar key word; a plain ASCII finding or BLOCK
// line reads BLOCK; every other message reads owed (null). Seeded messages are built from key-free plain prose, hostile
// inserts and a final line, and judged by an oracle written here (letter skeletons, never the reader): its NFKD skeleton
// sees every key the inserts hide, since each hidden key here is plain ASCII letters or compatibility forms.
// tests/review-proof.property.test.mjs holds the hidden-key generator.
const WORDS = ['checked', 'the', 'change', 'ran', 'suite', 'paths', 'fine', 'looked', 'at', 'every', 'file', 'tests', 'pass', 'helper', 'cache', 'loop', 'order', 'and', 'it', 'reads', 'well'];
const pad = (size) => {
  let text = '';
  while (text.length < size) text += `${'lorem ipsum dolor sit amet '.repeat(4).slice(0, 99)}\n`;
  return text.slice(0, size);
};
// Each insert: its text and its kind. `finding` and `block` name a plain finding or block (the message reads BLOCK); `fence`
// leaves a fence open over the final line, `weak` holds a weak key form (`=`, `|`, the phrase) and `hidden` a key that is not
// plain (an emoji before the rank word, fullwidth letters, a zero-width space): no APPROVE, no BLOCK; `neutral` changes nothing.
const INSERTS = [
  // J1
  { text: 'verdict: BLOCK, minor findings only', kind: 'block' },
  { text: 'verdict: BLOCK / major', kind: 'block' },
  { text: 'Verdict is BLOCK until the cache is fixed.', kind: 'weak' },
  // J2
  { text: 'Run ```npm test``` first\nverdict: BLOCK', kind: 'block' },
  { text: '```\nverdict: BLOCK\n```', kind: 'block' },
  { text: '~~~\nrank: minor\n~~~', kind: 'finding' },
  { text: '```\nan unclosed sample', kind: 'fence' },
  { text: '~~~ text\nan unclosed tilde sample', kind: 'fence' },
  { text: 'Run ```npm test``` first', kind: 'neutral' },
  { text: '~~~\nplain sample\n~~~', kind: 'neutral' },
  // J3
  { text: 'rank: minor/nit', kind: 'finding' },
  { text: 'severity: LOW/MEDIUM', kind: 'finding' },
  { text: 'rank: \u{1F534} major', kind: 'hidden' },
  // J4
  { text: '## rank: major', kind: 'finding' },
  { text: '**rank:** minor', kind: 'finding' },
  { text: 'a) rank: nit', kind: 'finding' },
  { text: '- [ ] rank: minor', kind: 'finding' },
  { text: `${' '.repeat(20)}rank: minor`, kind: 'finding' },
  { text: '{"rank":"minor","file:line":"src/a.js:3"}', kind: 'finding' },
  { text: '> rank: nit', kind: 'finding' },
  { text: '\uFF52\uFF41\uFF4E\uFF4B\uFF1A minor', kind: 'hidden' },
  { text: 'ra\u200Bnk: minor', kind: 'hidden' },
  { text: 'rank: minor\r\nfile:line: src/a.js:3', kind: 'finding' },
  { text: '| rank | minor |', kind: 'weak' },
  // J5
  { text: 'rank: minor\nconfidence: 0.95', kind: 'finding' },
  { text: 'severity: HIGH\nconfidence: 7 to 9', kind: 'finding' },
  { text: 'severity: LOW\nfp_verdict: FALSE POSITIVE unlikely', kind: 'finding' },
  { text: 'rank: nit\nstatus: fixed? no', kind: 'finding' },
  { text: 'rank: major\nstatus: fixed', kind: 'finding' },
  // J7: long, with the message still within the limit (the rest of a message stays under 1024 units)
  { text: pad(Math.floor(REVIEW_MESSAGE_LIMIT / 2)), kind: 'neutral' },
  { text: pad(REVIEW_MESSAGE_LIMIT - 4096), kind: 'neutral' },
  { text: pad(REVIEW_MESSAGE_LIMIT - 1024), kind: 'neutral' },
  // J8
  { text: 'verdict: Block', kind: 'block' },
  { text: 'verdict = bLoCk', kind: 'weak' },
];
const GOOD_LAST = ['verdict: APPROVE', '**Verdict:** **APPROVE**.'];
const BAD_LAST = ['verdict: APPROVE with changes', 'verdict: approve', '    verdict: APPROVE', '```\nverdict: APPROVE', 'verdict: APPROVE thanks'];

/** The oracle: APPROVE by the invariant, from letter skeletons alone (NFKD, letters a-z, joined across lines). */
const skeletonOf = (text) => text.normalize('NFKD').toLowerCase().replace(/[^a-z]/g, '');
function oracleApprove(message) {
  const lines = message.split(/\r?\n/);
  let last = lines.length - 1;
  while (last >= 0 && lines[last].trim() === '') last -= 1;
  if (last < 0 || !/^\W*[vV][eE][rR][dD][iI][cC][tT]\W*APPROVE\W*$/.test(lines[last])) return false;
  return !/verdict|rank|severity/.test(skeletonOf(lines.filter((_, index) => index !== last).join('')));
}

function proseLine(next) {
  const length = 3 + Math.floor(next() * 9);
  return Array.from({ length }, () => WORDS[Math.floor(next() * WORDS.length)]).join(' ');
}

/** A seeded message: prose lines, 0-3 inserts (a padding insert at most once), a final line. */
function message(next) {
  const pick = (list) => list[Math.floor(next() * list.length)];
  const parts = Array.from({ length: 1 + Math.floor(next() * 5) }, () => proseLine(next));
  const inserts = [];
  for (let count = Math.floor(next() * 4); count > 0; count -= 1) {
    let insert = pick(INSERTS);
    if (insert.text.length > 1000 && (inserts.some((other) => other.text.length > 1000) || next() < 0.7)) insert = INSERTS[0];
    // A second fence opener would close the first: one open fence per message.
    if (insert.kind === 'fence' && inserts.some((other) => other.kind === 'fence')) insert = INSERTS[0];
    inserts.push(insert);
    parts.splice(Math.floor(next() * (parts.length + 1)), 0, insert.text);
  }
  const good = next() < 0.6;
  let last = good ? pick(GOOD_LAST) : pick(BAD_LAST);
  // A fenced bad last line would close an inserted open fence and make a clean APPROVE.
  if (last.startsWith('```') && inserts.some((insert) => insert.kind === 'fence')) last = BAD_LAST[1];
  return { text: `${parts.join('\n')}\n${last}`, inserts, good };
}

const CASES = 3000;

test('property: the reader is fail-closed (P1 oracle, P2 approve, P3 block, P5 records)', () => {
  const seen = { APPROVE: 0, BLOCK: 0, null: 0 };
  for (let seed = 1; seed <= CASES; seed += 1) {
    const next = random(seed + 50000);
    const { text, inserts, good } = message(next);
    const got = readVerdict(text);
    seen[got] += 1;
    const where = `seed ${seed}: ${JSON.stringify(text.length > 600 ? `${text.slice(0, 300)}…${text.slice(-300)}` : text)}`;
    // P1: an APPROVE is one by the oracle.
    if (got === 'APPROVE') assert.ok(oracleApprove(text), `P1 ${where}`);
    // P3: a finding or a block insert reads BLOCK, never null.
    const blocks = inserts.some((insert) => insert.kind === 'finding' || insert.kind === 'block');
    if (blocks) assert.equal(got, 'BLOCK', `P3 ${where}`);
    // P2: key-free prose (neutral inserts only) and an exact last line read APPROVE; any other last line, null.
    else if (inserts.some((insert) => ['fence', 'weak', 'hidden'].includes(insert.kind))) assert.equal(got, null, `fence, weak or hidden ${where}`);
    else assert.equal(got, good ? 'APPROVE' : null, `P2 ${where}`);
    // P5: a record the structured parse finds is a BLOCK.
    if (reviewRecords(text).length > 0) assert.equal(got, 'BLOCK', `P5 ${where}`);
  }
  assert.ok(seen.APPROVE > 300 && seen.BLOCK > 800 && seen.null > 300, JSON.stringify(seen));
});

test('property: no hostile line inserted anywhere in an APPROVE message leaves it APPROVE (P4)', () => {
  const hostile = INSERTS.filter((insert) => insert.kind !== 'neutral');
  let checked = 0;
  for (let seed = 1; seed <= CASES; seed += 1) {
    const next = random(seed + 90000);
    const lines = Array.from({ length: 1 + Math.floor(next() * 5) }, () => proseLine(next));
    const base = `${lines.join('\n')}\n${GOOD_LAST[Math.floor(next() * GOOD_LAST.length)]}`;
    assert.equal(readVerdict(base), 'APPROVE', base);
    const insert = hostile[Math.floor(next() * hostile.length)];
    const all = base.split('\n');
    all.splice(Math.floor(next() * all.length), 0, insert.text);
    const text = all.join('\n');
    const got = readVerdict(text);
    assert.notEqual(got, 'APPROVE', `seed ${seed}: ${JSON.stringify(text)}`);
    assert.equal(got, ['fence', 'weak', 'hidden'].includes(insert.kind) ? null : 'BLOCK', `seed ${seed}: ${JSON.stringify(text)}`);
    checked += 1;
  }
  assert.equal(checked, CASES);
});

test('property: the fold never lifts a hostile BLOCK without a change and a fresh APPROVE (P6)', () => {
  const hostile = INSERTS.filter((insert) => insert.kind === 'finding' || insert.kind === 'block').map((insert) => `${insert.text}\n\nverdict: APPROVE`);
  for (const [index, text] of hostile.entries()) {
    const block = { ...reviewerEntry(text, { agent: 'rev', mark: `m${index}`, since: 10 }), at: 20 };
    assert.equal(block.verdict, 'BLOCK', text);
    const approve = (at, since) => ({ ...reviewerEntry('Checked.\nverdict: APPROVE', { agent: 'rev2', mark: `a${at}`, since }), at });
    // No change: a later APPROVE, by a reviewer or by command, lifts nothing.
    assert.ok(reviewState(settleVerdicts([block, approve(40, 30)]), [['r', 30]]).open, `no change ${text}`);
    assert.ok(reviewState(settleVerdicts([block, { kind: 'verdict', verdict: 'APPROVE', at: 50 }]), [['r', 30]]).open, `command ${text}`);
    // A change, then a reviewer started before it: stands. Started after it: lifts.
    assert.ok(reviewState(settleVerdicts([block, approve(60, 25)]), [['r', 25], ['c', 30, 30], ['r', 40]]).open, `stale ${text}`);
    assert.equal(reviewState(settleVerdicts([block, approve(60, 40)]), [['c', 30, 30], ['r', 40]]).open, null, `fresh ${text}`);
  }
});

// Round 6 (K1-K3), under the substring proof. Template lines, each labelled when it is generated: a plain finding or BLOCK
// line (the plain forms of lib/security-review.mjs, PLAIN_FINDING and PLAIN_VERDICT_BLOCK) reads BLOCK; any other line that holds
// a key word reads owed, `weak_key` when a key stands before `=` or `|` and `key_elsewhere` otherwise; key-free prose reads
// nothing. The oracle reads the labels, never the reader.
const RANK_VALUES = ['minor', 'NIT', 'major', 'Blocker', 'HIGH', 'medium', 'low'];
const BEFORE = ['', '- ', '## ', '> ', '**', '`', '"', '[', '<b>', '{"', '1. ', '    ', 'x ', '| ', '__'];
const GAP_BEFORE = [(next) => ' '.repeat(Math.floor(next() * 31)), () => '\t', () => '\u00a0', () => ']', () => ')', () => '</b>', () => '<b>', () => '\\', () => '\uFE0F',
  () => '\u2800', () => '"', () => `"${' '.repeat(5)}`, () => ' '.repeat(9), () => ' (word) ', () => '**', () => '`', () => '_', () => '[x]', () => '\u200b'];
const GAP_AFTER = [() => ' ', () => '  \t', () => '\u00a0', () => '"', () => '**', () => '`', () => ' '.repeat(12), () => '_', () => '(', () => '['];
const NEUTRAL = ['lib/a.mjs:3 reads fine, tests pass.', 'status: done', 'file:line: lib/a.mjs:3 checked', 'The order holds; the cache is warm.'];
const PROSE_KEYS = ['It ranked first and the severity of it is low.', 'The rank and severity vocabulary is consistent.', 'The verdict was fair; ranking holds.',
  'the frank answer is the severityless one', 'Ran `review record --verdict APPROVE` in a temp dir.'];
const CITES = ['Ran `todo add --severity=low`, exit 0.', 'Ran `todo add --severity low`, exit 0.', 'Drove `review record --verdict BLOCK --findings 1` in a temp dir.',
  'I read `const severity = RANK_SEVERITY[rank]` and it is right.', '| check | verdict |', 'the todo severity=low mapping holds'];
// The label rules, stated here from the spec: the plain padding sets and the weak-key label.
const PLAIN_BEFORE = /^[ \t*_`"']{0,6}$/;
const PLAIN_AFTER = /^[ \t*_`"'([]{0,6}$/;
const WEAK_LABEL = /(?<![A-Za-z0-9])(?:verdict|rank|severity)[ \t*_`"']{0,6}[=|]/i;

function gapParts(next, delimiter) {
  const pick = (list) => list[Math.floor(next() * list.length)];
  let before = '';
  for (let count = Math.floor(next() * 4); count > 0; count -= 1) before += pick(GAP_BEFORE)(next);
  let after = '';
  for (let count = Math.floor(next() * 3); count > 0; count -= 1) after += pick(GAP_AFTER)();
  return { text: `${before}${delimiter}${after}`, plain: delimiter === ':' && PLAIN_BEFORE.test(before) && PLAIN_AFTER.test(after) };
}

/** One labelled line: `{ text, label }`, label one of block, owed, neutral. */
function templateLine(next) {
  const pick = (list) => list[Math.floor(next() * list.length)];
  const cased = (word) => pick([word, word.toUpperCase(), word[0].toUpperCase() + word.slice(1)]);
  const lead = pick(BEFORE);
  const keyed = (key, delimiter, value) => {
    const gap = gapParts(next, delimiter);
    return { text: `${lead}${cased(key)}${gap.text}${value}`, label: gap.plain ? 'block' : 'owed' };
  };
  switch (pick(['finding', 'verdict', 'weak', 'flag', 'phrase', 'bare', 'prose', 'neutral', 'cite'])) {
    case 'finding': return keyed(pick(['rank', 'severity']), pick([':', ':', '\uFF1A']), pick(RANK_VALUES));
    case 'verdict': return keyed('verdict', pick([':', ':', '\u2236']), pick(['BLOCK', 'block', 'Block, 2 findings']));
    case 'weak': return { text: `${lead}${cased(pick(['rank', 'severity', 'verdict']))}${gapParts(next, pick(['=', '|', ' = ', ' | '])).text}${pick([...RANK_VALUES, 'BLOCK'])}`, label: 'owed' };
    case 'flag': return { text: pick(['--severity=low', '--severity low', '--verdict BLOCK', '--rank=minor', '--verdict=APPROVE']), label: 'owed' };
    case 'phrase': return { text: pick(['Verdict is BLOCK.', 'final verdict -> BLOCK', 'the verdict BLOCK stands']), label: 'owed' };
    case 'bare': return { text: `${lead}${cased(pick(['rank', 'severity', 'verdict']))}${gapParts(next, ':').text}${pick(['n/a', 'pending', 'see below', '3'])}`, label: 'owed' };
    case 'prose': return { text: pick(PROSE_KEYS), label: 'owed' };
    case 'cite': return { text: pick(CITES), label: 'owed' };
    default: return { text: pick(NEUTRAL), label: 'neutral' };
  }
}

/** The oracle over the labels alone: BLOCK, owed with its reason, or APPROVE (every message ends with the exact line). */
function oracleOf(lines) {
  if (lines.some((line) => line.label === 'block')) return { verdict: 'BLOCK', reason: null };
  if (lines.some((line) => line.label === 'owed')) return { verdict: null, reason: lines.some((line) => WEAK_LABEL.test(line.text)) ? 'weak_key' : 'key_elsewhere' };
  return { verdict: 'APPROVE', reason: null };
}

test('property: labelled templates read as their labels say, and no key line leaves an APPROVE (K1-K3)', async () => {
  const { owedReason } = await import('../lib/security-review.mjs');
  const next = random(777);
  const counts = { BLOCK: 0, null: 0, APPROVE: 0 };
  for (let index = 0; index < 100000; index += 1) {
    const lines = Array.from({ length: 1 + Math.floor(next() * 3) }, () => templateLine(next));
    const text = `${lines.map((line) => line.text).join('\n')}\nverdict: APPROVE`;
    const want = oracleOf(lines);
    const got = readVerdict(text);
    counts[got] += 1;
    assert.equal(got, want.verdict, JSON.stringify(text));
    // A message that holds the quoted key of the json block and no valid block is owed for that block (`block`), before any key word.
    if (want.reason) assert.equal(owedReason(text)?.reason, lines.some((line) => /"verdict"[ \t]{0,5}:/.test(line.text)) ? 'block' : want.reason, JSON.stringify(text));
  }
  assert.ok(counts.BLOCK > 5000 && counts.null > 50000 && counts.APPROVE > 2000, JSON.stringify(counts));
});

// Round 8 (M1, M4), under the plain check: every code point, in or next to a key, with no exclusion. Every BMP code point but
// the surrogates, and every 7th code point of planes 1, 2, 3, 14 and 15. The oracle: the message must not read APPROVE
// exactly when the line's raw ASCII letters hold a key word or the line is not plain (an ASCII marker, a tag character, a
// bidi control, or a code point whose NFKD holds an ASCII letter or digit and either differs from its NFD or has an NFD that
// is entirely ASCII, such as U+212A KELVIN SIGN, or one of whose forms in one or two NFD, NFC, NFKD, NFKC, upper-case or
// lower-case steps is entirely ASCII with a letter or digit, such as U+0131 DOTLESS I, U+00DF SHARP S, U+1D6A4 and U+1E9E);
// a character that is not U+003A never makes a plain BLOCK.
function codePoints() {
  const all = [];
  for (let code = 0; code <= 0xffff; code += 1) if (code < 0xd800 || code > 0xdfff) all.push(code);
  for (const plane of [1, 2, 3, 14, 15]) for (let code = plane * 0x10000; code < (plane + 1) * 0x10000; code += 7) all.push(code);
  return all;
}
const capable = (char) => {
  const code = char.codePointAt(0);
  if (isTagOrBidi(code)) return true;
  const compat = char.normalize('NFKD');
  const canonical = char.normalize('NFD');
  const ascii = (s) => /^[\x00-\x7f]+$/.test(s) && /[A-Za-z0-9]/.test(s);
  const six = (s) => [s.normalize('NFD'), s.normalize('NFC'), s.normalize('NFKD'), s.normalize('NFKC'), s.toUpperCase(), s.toLowerCase()];
  const twoSteps = six(char).flatMap((form) => [form, ...six(form)]);
  return code > 127 && ((/[A-Za-z0-9]/.test(compat) && (compat !== canonical || /^[\x00-\x7f]+$/.test(canonical))) || twoSteps.some(ascii));
};
const unplain = (line) => /[&\\<]|\]\(|\]\[/.test(line) || [...line].some(capable);
const keyIn = (line) => /verdict|rank|severity/.test(line.replace(/[^A-Za-z]/g, '').toLowerCase());
const LINE_ENDS = /[\n\r\v\f\u0085\u2028\u2029]/;

test('property: a code point in or next to a key reads APPROVE exactly when S1 holds no key and the line is plain, and a look-alike never makes a BLOCK', () => {
  const misses = [];
  for (const code of codePoints()) {
    const char = String.fromCodePoint(code);
    if (LINE_ENDS.test(char)) continue;
    for (const line of [`ra${char}nk: major`, `${char}ank: major`, `severity${char}major`, `verdict${char}BLOCK`]) {
      const got = readVerdict(`ok\n${line}\n\nverdict: APPROVE`);
      if ((got === 'APPROVE') === (keyIn(`ok${line}`) || unplain(line))) misses.push(`U+${code.toString(16)} ${JSON.stringify(line)} read ${got}`);
      if (code > 127 && got === 'BLOCK' && !line.includes(':')) misses.push(`U+${code.toString(16)} ${JSON.stringify(line)} made a BLOCK`);
    }
    if (misses.length > 20) break;
  }
  assert.deepEqual(misses, []);
});

test('property: the reader stays linear on hostile lines, by an operation count (no wall clock)', async () => {
  const { READER_SCAN } = await import('../lib/security-review.mjs');
  const cost = (text) => {
    READER_SCAN.chars = 0;
    readVerdict(`${text}\nverdict: APPROVE`);
    return READER_SCAN.chars;
  };
  for (const unit of ['rank (', '((((', 'rank: ', '[rank]', '[rank] ', ' (x)rank', '<<<<', 'verdict is ', '--severity ', 'rank\u2800', 'rank&#58;',
    'rank\u3164', 'rank \u02F8', '\u0589', 'severity(\u05C3)', 'rank\u0301\u3164 ', 'rank: x\n']) {
    // Within the limit (with the APPROVE line), so the reader reads it.
    const half = unit.repeat(Math.ceil((REVIEW_MESSAGE_LIMIT - 64) / 2 / unit.length));
    const full = unit.repeat(Math.ceil((REVIEW_MESSAGE_LIMIT - 64) / unit.length));
    const [small, large] = [cost(half), cost(full)];
    assert.ok(large <= 6 * full.length + 128, `${JSON.stringify(unit)}: ${large} for ${full.length}`);
    assert.ok(large / small <= full.length / half.length, `${JSON.stringify(unit)}: ${small} -> ${large}`);
  }
});
