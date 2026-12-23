// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// The tripwire before an approving json block is accepted (lib/security-review.mjs, `findingOutside`; its forms are listed
// in docs/REFERENCE.md, The json block). INVARIANT: with an approving block appended, no message approves that did not
// approve before and that the tripwire holds on, and the clean messages approve. Nothing else is searched: a prose finding
// beside an approving block reads as an approval, and that is pinned here too.
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { built, denied, REVIEW, settleOthers, stop } from './fixtures/review-bench.mjs';
import { BLOCK_CLAUSES, owedEntry, owedReason, readVerdict, REVIEW_RECORD_RULE, reviewerEntry, SECURITY_VERDICT_RULE } from '../lib/security-review.mjs';
import { owedText } from '../lib/review-state.mjs';
import { RANKS, SEVERITY_RANK, VERDICT_TOKENS } from '../lib/review-tokens.mjs';

const FENCE = '```';
const blockOf = (value, info = 'json') => `${FENCE}${info}\n${typeof value === 'string' ? value : JSON.stringify(value)}\n${FENCE}`;
const APPROVE = { verdict: 'APPROVE', findings: [], checks: ['npm test: 12 passed, 0 failed'] };
const OK = blockOf(APPROVE);
const BLOCKS = [OK, blockOf(JSON.stringify(APPROVE, null, 2)), OK.replaceAll(FENCE, '~~~')];
const WORDS = [...RANKS, ...Object.keys(SEVERITY_RANK)];

// The oracle, in plain string steps and no expression shared with the reader: what a line above the block names.
const isWordChar = (char) => char !== undefined && /[A-Za-z0-9]/.test(char);
// ASCII letters only, as the reader folds them: a compatibility letter (the Kelvin sign) is no letter of a key.
const lower = (text) => text.replace(/[A-Z]/g, (char) => char.toLowerCase());
function wordAt(line, word, exact = false) {
  const hay = exact ? line : lower(line);
  const hits = [];
  for (let at = hay.indexOf(word); at >= 0; at = hay.indexOf(word, at + 1)) if (!isWordChar(line[at - 1])) hits.push(at + word.length);
  return hits;
}
const namesBlock = (line) => wordAt(line, VERDICT_TOKENS[1], true).some((end) => !isWordChar(line[end]));
function namesKey(line) {
  return ['rank', 'severity'].some((key) => wordAt(line, key).some((end) => {
    let at = end;
    while (at - end < 6 && ' \t*_`"\''.includes(line[at] ?? '\n')) at += 1;
    return [':', '=', '|'].includes(line[at]);
  }));
}
function labels(cell) {
  let rest = cell.replace(/^[ \t>]+/, '');
  const marker = /^(?:[-*+]|\d{1,9}[.)])[ \t]+/.exec(rest);
  if (marker) rest = rest.slice(marker[0].length);
  rest = rest.replace(/^[ \t*_`~[("'#]+/, '');
  const word = WORDS.find((entry) => lower(rest).startsWith(entry));
  if (!word) return false;
  const after = rest.slice(word.length);
  const bare = after.replace(/^[ \t]+/, '');
  return bare === '' || [':', ']', ')', '*', '_', '`', '~'].includes(bare[0]) || /^[ \t]+[-\u2013\u2014][ \t]/.test(after);
}
const tripped = (message) => message.split(/\r\n|\r|\n/).some((line) => namesBlock(line) || namesKey(line) || line.split('|').some(labels));

/** Every string literal of a source file that holds no template expression, evaluated. */
function literalsOf(source) {
  const found = [];
  for (let at = 0; at < source.length; at += 1) {
    const quote = source[at];
    if (source.startsWith('//', at)) { at = source.indexOf('\n', at); if (at < 0) break; continue; }
    if (quote !== '\'' && quote !== '"' && quote !== '`') continue;
    let end = at + 1;
    while (end < source.length && source[end] !== quote && (quote === '`' || source[end] !== '\n')) end += source[end] === '\\' ? 2 : 1;
    if (source[end] !== quote) continue;
    const literal = source.slice(at, end + 1);
    at = end;
    if (quote === '`' && literal.includes('${')) continue;
    try { found.push(new Function(`return ${literal}`)()); } catch { /* no literal */ }
  }
  return found.filter((text) => typeof text === 'string' && text.length > 0 && text.length < 4000);
}
const READER_TESTS = ['review-verdict-holes', 'reviewer-grammar', 'security-records', 'review-proof.property', 'review-invariant.property', 'review-reader-contract', 'review-minor-delta', 'review-minor-rules', 'security-review-gate', 'review-verdict-block'];
// Each word of the block, in each place a reviewer writes a finding without the record form.
const GENERATED = (() => {
  const out = [];
  const wraps = [(text) => text, (text) => `- ${text}`, (text) => `1. ${text}`, (text) => `> ${text}`, (text) => `## ${text}`, (text) => `| ${text} | src/a.js:1 |`, (text) => `| 1 | ${text} |`, (text) => `  * ${text}`];
  for (const word of [...WORDS, ...WORDS.map((entry) => entry.toUpperCase()), ...WORDS.map((entry) => entry[0].toUpperCase() + entry.slice(1))]) {
    for (const form of [`${word}: src/a.js:1 a torn read`, `[${word}] src/a.js:1 a torn read`, `**${word}** src/a.js:1 a torn read`, `${word} - src/a.js:1 a torn read`, `${word} \u2014 a torn read`, `(${word}) a torn read`, word, `\`${word}\``]) {
      for (const wrap of wraps) out.push(`Review.\n${wrap(form)}\nsrc/a.js:1`);
    }
  }
  for (const key of ['rank', 'Rank', 'severity', 'SEVERITY', '**rank**', '"rank"']) for (const separator of [':', ' :', '=', ' = ', ' |', '|']) {
    for (const wrap of wraps) out.push(`Review.\n${wrap(`${key}${separator} see the list`)}`, `${wrap(`${key}${separator}blocker`)}\nsrc/a.js:1`);
  }
  for (const line of ['The outcome is BLOCK.', 'BLOCK', '## Verdict\n\nBLOCK', 'I say BLOCK, not approve.', 'Result: **BLOCK**', '(BLOCK)', 'verdict:\nBLOCK']) for (const wrap of wraps) out.push(wrap(line));
  return out;
})();

test('the invariant: with an approving block appended, a message that reads BLOCK or ambiguous reads the same, and one the tripwire holds on stays owed', () => {
  const harvested = READER_TESTS.flatMap((name) => literalsOf(readFileSync(fileURLToPath(new URL(`./${name}.test.mjs`, import.meta.url)), 'utf8')));
  const corpus = [...new Set([...harvested, ...GENERATED])].filter((message) => readVerdict(message) !== 'APPROVE');
  const counts = { block: 0, ambiguous: 0, tripped: 0, approved: 0 };
  for (const message of corpus) {
    const before = readVerdict(message);
    const reason = owedReason(message)?.reason ?? null;
    for (const block of BLOCKS) for (const joined of [`${message}\n${block}`, `${message}\n\n${block}\n`, `${message}\r\n${block.replaceAll('\n', '\r\n')}`]) {
      const label = JSON.stringify(joined.slice(0, 160));
      const after = readVerdict(joined);
      if (before === 'BLOCK') { counts.block += 1; assert.equal(after, 'BLOCK', label); continue; }
      if (reason === 'ambiguous') { counts.ambiguous += 1; assert.equal(owedReason(joined)?.reason, 'ambiguous', label); continue; }
      if (tripped(message)) { counts.tripped += 1; assert.equal(after, null, `owed before, held by the tripwire: ${label}`); continue; }
      // An approval here is the block's own answer; whatever else the reader holds on stays owed, never a BLOCK.
      assert.notEqual(after, 'BLOCK', label);
      if (after === 'APPROVE') counts.approved += 1;
    }
  }
  assert.ok(counts.block >= 1000 && counts.ambiguous >= 100 && counts.tripped >= 3000 && counts.approved >= 1000, JSON.stringify(counts));
  // Every generated message names a finding or a BLOCK in the block's words: none approves.
  for (const message of GENERATED) for (const block of BLOCKS) assert.notEqual(readVerdict(`${message}\n\n${block}`), 'APPROVE', JSON.stringify(message));
});

test('the forms the review found: a level table, a key with =, the outcome in prose, a tagged line, a bracketed rank, each owed with its line', () => {
  for (const [prose, n, line] of [
    ['| level | place |\n|---|---|\n| blocker | src/a.js:1 an injection |', 3, '| blocker | src/a.js:1 an injection |'],
    ['| severity | place |\n|---|---|\n| x | src/a.js:1 |', 1, '| severity | place |'],
    ['rank = blocker\nsrc/a.js:1 an injection', 1, 'rank = blocker'],
    ['## Verdict\n\nBLOCK\n\nsrc/a.js:1 an injection', 3, 'BLOCK'],
    ['My verdict is BLOCK.', 1, 'My verdict is BLOCK.'],
    ['<finding rank="major">src/a.js:1</finding>', 1, '<finding rank="major">src/a.js:1</finding>'],
    ['Findings:\n- [MAJOR] lib/x.mjs:3: a torn read', 2, '- [MAJOR] lib/x.mjs:3: a torn read'],
    ['nit: rename the helper', 1, 'nit: rename the helper'],
    ['- [ ] blocker: a torn read', 1, '- [ ] blocker: a torn read'],
    ['1. [x] Minor: a name', 1, '1. [x] Minor: a name'],
    ['Two lines.\nnit: one\nminor: two', 2, 'nit: one'],
    ['{"rank":\n"major","place":"a:1"}', 1, '{"rank":'],
  ]) {
    const message = `${prose}\n\n${OK}`;
    assert.equal(readVerdict(message), null, prose);
    assert.deepEqual(owedReason(message), { reason: 'block', n, line, class: 'finding_outside' }, prose);
    // Read twice: an expression that kept its place between calls would skip the second.
    assert.deepEqual(owedReason(message), owedReason(message));
    assert.equal(reviewerEntry(message), null);
    assert.deepEqual({ ...owedEntry(message, { agent: 'a' }) }.class, 'finding_outside');
  }
  assert.equal(BLOCK_CLAUSES.at(-1), 'finding_outside');
  assert.match(owedText({ reason: 'block', class: 'finding_outside' }), /finding_outside.*the line in the data/);
  for (const rule of [REVIEW_RECORD_RULE, SECURITY_VERDICT_RULE]) assert.match(rule, /With APPROVE, write above the block no BLOCK in capitals, no rank or severity key before a colon, = or \|, and no rank or severity word as a label/);
});

test('a checkbox after one space, two, five or a tab from its list marker: the rank word behind it is a label', () => {
  for (const gap of [' ', '  ', '     ', '\t', ' \t ']) {
    for (const prose of [`-${gap}[ ] blocker: a torn read`, `1.${gap}[X] minor - a name`, `> *${gap}[x] **Major**: a name`, `| 2)${gap}[ ] nit | a name |`]) {
      const message = `${prose}\n\n${OK}`;
      assert.equal(readVerdict(message), null, JSON.stringify(prose));
      assert.equal(owedReason(message).class, 'finding_outside', JSON.stringify(prose));
    }
    // A checked item that names no rank as a label is prose.
    for (const prose of [`-${gap}[x] the blocker from the last round is fixed`, `-${gap}[x] low coupling`]) assert.equal(readVerdict(`${prose}\n\n${OK}`), 'APPROVE', JSON.stringify(prose));
  }
});

test('the clean messages approve, and so does a rank word that is no label', () => {
  for (const prose of ['Tom & Jerry both pass; a && b holds.', '## Verdict\nAll requirements hold.', 'No finding of any severity was found.', 'The ranking code is right <ok>.',
    'High-level view: the loader is sound.', 'Low risk.', 'Minor wording aside, nothing to fix.', 'The medium is the message.', 'Nothing blocks the close; it is not blocked.', '- low coupling, high cohesion',
    '| check | result |\n|---|---|\n| npm test | 12 passed |', 'The blocker from the last round is fixed.']) {
    for (const block of BLOCKS) {
      const message = `${prose}\n\n${block}`;
      assert.equal(readVerdict(message), 'APPROVE', JSON.stringify(message));
      assert.equal(reviewerEntry(message).via, 'block');
    }
  }
});

test('where the tripwire stops: a prose finding beside an approving block reads as an approval, and the reference says so', () => {
  // The last three are label forms the reader does not know: no synonym is added for them (policies/verification.md).
  for (const prose of ['I found a serious defect in src/a.js:1: the read is torn.', 'Level: P1. Priority high for src/a.js:1.', 'One finding of the highest level remains open.',
    'Blocker 1: src/a.js:1 a torn read', 'Blocker (src/a.js:1): a torn read', '**Severity** - High: src/a.js:1']) {
    assert.equal(readVerdict(`${prose}\n\n${OK}`), 'APPROVE', prose);
  }
  const reference = readFileSync(fileURLToPath(new URL('../docs/REFERENCE.md', import.meta.url)), 'utf8').replace(/\s+/g, ' ');
  assert.ok(reference.includes('a prose finding beside an approving block reads as an approval'));
  assert.ok(reference.includes('finding_outside'));
});

test('a check that reports no check does not count; an escaped backslash before a u does; the info word json in any case', () => {
  const withChecks = (checks, info) => `Fine.\n\n${blockOf({ ...APPROVE, checks }, info)}`;
  for (const check of ['none', 'None', ' n/a ', 'N/A', 'TODO', 'todo', 'not run', 'Not run', 'No checks were run', 'NO CHECKS WERE RUN']) {
    assert.deepEqual(owedReason(withChecks([check])), { reason: 'block', class: 'checks' }, check);
    assert.deepEqual(owedReason(withChecks(['npm test: 3 passed', check])), { reason: 'block', class: 'checks' }, `beside a real one: ${check}`);
  }
  // Exact match only: a check that holds one of the words is a check.
  for (const check of ['npm test: none failed', 'grep TODO src: not run on vendor', 'todo list: 0 open']) assert.equal(readVerdict(withChecks([check])), 'APPROVE', check);
  for (const check of ['dir C:\\users\\u1: ok', "grep '\\u200b' src: none", 'echo \\\\\\\\u: ok']) {
    assert.ok(JSON.stringify(check).includes('\\\\u'));
    assert.equal(readVerdict(withChecks([check])), 'APPROVE', check);
  }
  for (const raw of ['{"verdict":"APPROVE","findings":[],"checks":["npm test: ok \\u0041"]}', '{"verdict":"APPROVE","findings":[],"checks":["npm test: ok \\\\\\u0041"]}', '{"verdict":"APPROVE","\\u0066indings":[],"findings":[],"checks":["npm test: ok"]}']) {
    assert.deepEqual(owedReason(`Fine.\n\n${blockOf(raw)}`), { reason: 'block', class: 'escape' }, raw);
  }
  for (const info of ['json', 'JSON', 'Json']) assert.equal(readVerdict(withChecks(['npm test: ok'], info)), 'APPROVE', info);
  for (const info of ['json5', 'js', 'JSON verdict']) assert.notEqual(readVerdict(withChecks(['npm test: ok'], info)), 'APPROVE', info);
});

test('at a reviewer\'s end in the gate: a weak finding beside an approving block holds the close, on the code seat and the security seat; a clean one closes', async (t) => {
  const close = async (b) => denied(await b.shell('llm-orchestrator run close')) ?? '';
  const HELD = /no verdict was recorded/;
  for (const area of ['none', 'security']) {
    const ended = async (said) => {
      const b = await built(t);
      await b.dispatch(REVIEW.map((word) => (word === 'none' ? area : word)));
      assert.equal(denied(await b.start('code-reviewer', 'rev1')), null, 'the reviewer starts');
      await b.send('SubagentStart', b.agent('rev1', 'code-reviewer'));
      await b.shell('npm test', b.agent('rev1', 'code-reviewer'));
      await stop(b, 'rev1', said);
      await settleOthers(b);
      return close(b);
    };
    for (const prose of ['| level | place |\n|---|---|\n| blocker | src/a.js:1 an injection |', 'The outcome is BLOCK.', '- [HIGH] src/a.js:1: an injection']) {
      const held = await ended(`${prose}\n\n${OK}`);
      assert.match(held, HELD, `${area}: ${prose}`);
      assert.match(held, /owed=block .*class=finding_outside/, `the hold names the class and quotes the line: ${held}`);
    }
    assert.doesNotMatch(await ended(`No finding of any severity was found.\n\n${OK}`), HELD, area);
  }
});

test('the tripwire reads a long line in linear time: 160,000 spaces, tabs, stars or brackets before or after a list marker', () => {
  const cpuMs = (since) => { const used = process.cpuUsage(since); return (used.user + used.system) / 1000; };
  const N = 160_000;
  for (const [name, line] of Object.entries({
    spaces: ' '.repeat(N), tabs: '\t'.repeat(N), stars: '*'.repeat(N), brackets: '['.repeat(N), quotes: '>'.repeat(N), 'quotes and spaces': '> '.repeat(N / 2),
    'a list marker and spaces': `- ${' '.repeat(N)}`, 'a checkbox and spaces': `- [ ] ${' '.repeat(N)}`,
    'spaces up to a checkbox': `-${' '.repeat(N)}[ ] `, 'tabs up to a checkbox': `1.${'\t'.repeat(N)}[x] `, 'a run on each side of a checkbox': `-${' '.repeat(N / 2)}[ ]${' '.repeat(N / 2)}`,
    'spaces and stars': ' *'.repeat(N / 2),
    'a rank word and spaces': `minor${' '.repeat(N)}x`, 'cells of spaces': `${' '.repeat(400)}|`.repeat(N / 401), 'a key and spaces': `rank${' '.repeat(N)}x`,
  })) {
    for (const tail of ['x', '']) {
      const message = `${line}${tail}\nfine\n\n${OK}`;
      assert.ok(message.length <= 163_840, name);
      const started = process.cpuUsage();
      readVerdict(message);
      owedReason(message);
      const ms = cpuMs(started);
      assert.ok(ms < 500, `${name}${tail ? ', then a letter' : ''}: ${ms.toFixed(0)} ms of CPU`);
    }
  }
  // The forms are read as before.
  for (const prose of ['   >  - [x]   **minor**: a name', '\t* `nit` - a name', '> 2) (blocker) a torn read']) assert.equal(readVerdict(`${prose}\n\n${OK}`), null, prose);
});
