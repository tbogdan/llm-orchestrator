// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// INVARIANT: the delta check lifts a BLOCK only on facts the gate has read: the files as they are now, one settled item for
// each finding the review named, and a worst rank that takes in every finding the message names.
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { LIFTED, reviewed } from './fixtures/reviewed-run.mjs';
import { DELTA_LIMIT, reviewState } from '../lib/review-state.mjs';
import { READER_SCAN, readVerdict, reviewerEntry } from '../lib/security-review.mjs';

const block = (...ranks) => ['```json', JSON.stringify({ verdict: 'BLOCK', findings: ranks.map((rank, index) => ({ rank, place: `src/a.js:${index + 1}`, problem: 'a wrong word', fix: 'correct it' })), checks: ['npm test: 4 pass'] }), '```'].join('\n');
const RECORDS = 'rank: nit\nfile:line: src/a.js:1 a wrong word\nverdict: BLOCK';
const LABELS = [(word) => `**${word}** - src/b.js:9 loses data`, (word) => `### ${word}: src/b.js:9 loses data`, (word) => `- ${word.toLowerCase()}: src/b.js:9 loses data`];

const UNREAD = /could not read the files again/;
const MISSING = (count) => new RegExp(`${count} still missing`);
const FULL = /Independent review/;
const owedFor = (why) => new RegExp(`${FULL.source}[\\s\\S]*The delta check does not lift it: [^.]*${why}[^.]*so a new review is owed`);

// The local reading (`readLocal`) is the only one that runs `git check-ignore`: these stop or fail that one and nothing else,
// so the comparison of the tracked files is read in full.
const onlyCheckIgnore = (does) => `case " $* " in *" check-ignore "*) ${does};; esac\nPATH='${process.env.PATH}'\nexport PATH\nexec git "$@"`;
const LATE = onlyCheckIgnore('exec /bin/sleep 60');
// What the stopped reading is waited for; the comparison before it takes a fraction of this.
const WAIT = { readDeadline: 5000 };
const FAILS = onlyCheckIgnore('exit 2');
const START = 'llm-orchestrator run start --type BUG_FIX --shards 1';
const lateClose = (b) => b.withGit(LATE, () => b.settle(1, WAIT));
const stranger = (...paths) => async (b) => { for (const path of paths) { await mkdir(dirname(join(b.project, path)), { recursive: true }); await writeFile(join(b.project, path), 'new'); } };

// The frozen acceptance matrix. A row: the review's message, how the run goes from the fix to the close, and the refusal
// (null: the close lifts the BLOCK with no new review).
const four = block('minor', 'nit', 'nit', 'minor');
const ROWS = {
  'drift unread: no snapshot': { snapshot: false, refused: UNREAD },
  'drift unread: a snapshot past its deadline': { close: (b) => b.withGit('exec /bin/sleep 3', () => b.settle(1, { readDeadline: undefined })), refused: UNREAD },
  'drift unread: a comparison that failed': { close: (b) => b.withGit('exit 1', () => b.settle(1)), refused: UNREAD },
  // A local reading that ran out of time at the close adds no change to what the comparison read.
  'late local reading at the close': { close: lateClose, refused: UNREAD },
  'late local reading at the close, run again with a healthy git': {
    close: async (b) => { assert.match((await lateClose(b)).refused ?? 'the close went through', UNREAD); await b.items((item) => { item.status = 'done'; }); return b.close(); }, refused: null,
  },
  'late local reading at the close, and a file no call accounts for': { before: stranger('src/z.js'), close: lateClose, refused: owedFor('files the gate does not know') },
  'late local reading at the close, and a risk file': { before: stranger('src/auth/login.js'), close: lateClose, refused: owedFor('a file of a risk area') },
  'late local reading at the close, and more files than the limit': { before: stranger(...Array.from({ length: DELTA_LIMIT.files + 1 }, (_, index) => `src/z${index}.js`)), close: lateClose, refused: owedFor(`more than ${DELTA_LIMIT.files} files`) },
  'late local reading at the close, one of four settled': { message: four, close: lateClose, refused: MISSING(3) },
  'local reading at the close that fails in time': { close: (b) => b.withGit(FAILS, () => b.settle(1)), refused: owedFor('files the gate does not know') },
  "local reading lost at the reviewer's end": { review: (b, end) => b.withGit(LATE, () => end(WAIT)), refused: owedFor('files the gate does not know') },
  'four findings, no item': { message: four, close: (b) => b.settle(0), refused: MISSING(4) },
  'four findings, one settled': { message: four, close: (b) => b.settle(1), refused: MISSING(3) },
  'four findings, three settled': { message: four, close: (b) => b.settle(3), refused: MISSING(1) },
  'two reviewers of one round that named 1 and 3, one settled': { message: block('nit'), second: block('minor', 'nit', 'nit'), close: (b) => b.settle(1), refused: MISSING(2) },
  'an open item': { close: async (b) => { await b.findings(1); return b.close(); }, refused: /Settle the review findings/ },
  ...Object.fromEntries(['dropped', 'handoff'].map((status) => [`a ${status} item`, {
    close: async (b) => {
      await b.findings(1);
      await b.items((item) => Object.assign(item, { status, ...(status === 'handoff' ? { owner: 'user' } : {}) }));
      return b.close();
    },
    refused: FULL,
  }])),
  ...Object.fromEntries(['Major', 'Blocker'].flatMap((word) => LABELS.flatMap((label) => [
    [`${label(word)} above a block with a nit`, { message: `${label(word)}\n\n${block('nit')}`, refused: FULL }],
    [`${label(word)} beside plain records`, { message: `${label(word)}\n\n${RECORDS}`, refused: FULL }],
  ]))),
  'one minor finding, its item done': { refused: null },
  'the same after another session changed only its own files': {
    before: async (b) => {
      const file = join(b.project, 'src', 'other.js');
      await writeFile(file, 'other');
      await b.send('PostToolUse', { session_id: 's2', tool_name: 'Write', tool_input: { file_path: file, content: 'other' }, tool_use_id: 'other-write', tool_response: { type: 'create', filePath: file } });
    },
    refused: null,
  },
  'ordinary prose above a block, the word BLOCK included': { message: `I would BLOCK on this: the names are minor problems, no major one.\nThe rest reads well.\n\n${block('minor')}`, refused: null },
};

test('the frozen matrix: what the delta check lifts and what it holds, through the real gate', { concurrency: 4 }, async (t) => {
  await Promise.all(Object.entries(ROWS).map(([name, row]) => t.test(name, async (t) => {
    const b = await reviewed(t, { message: row.message ?? block('minor'), snapshot: row.snapshot ?? true, around: row.review });
    if (row.second) await b.reviewer('rev2', row.second);
    await b.edit('src/a.js');
    await row.before?.(b);
    await b.tests();
    const { refused, note } = await (row.close ?? ((bench) => bench.settle(1)))(b);
    if (row.refused === null) {
      assert.equal(refused, null);
      assert.match(note, LIFTED);
    } else assert.match(refused ?? 'the close went through', row.refused);
  })));
});

test('a run start over the run reads the files as the close does', async (t) => {
  const cases = {
    clean: { refused: null },
    'a file no call accounts for': { before: (b) => writeFile(join(b.project, 'src', 'z.js'), 'new'), refused: FULL },
    'files that cannot be read': { start: (b) => b.withGit('exit 1', () => b.close(START)), refused: UNREAD },
    'a late local reading': { start: (b) => b.withGit(LATE, () => b.close(START, WAIT)), refused: UNREAD },
  };
  for (const [name, { before, start = (b) => b.close(START), refused }] of Object.entries(cases)) {
    const b = await reviewed(t, { message: block('nit') });
    await b.edit('src/a.js');
    await before?.(b);
    await b.tests();
    await b.findings(1);
    await b.items((item) => { item.status = 'done'; });
    const answer = await start(b);
    if (refused === null) assert.equal(answer.refused, null, name);
    else assert.match(answer.refused ?? 'the start went through', refused, name);
  }
});

test('an unread drift names the way out, and a new review lifts the BLOCK', async (t) => {
  const b = await reviewed(t, { message: block('minor'), snapshot: false });
  await b.edit('src/a.js');
  await b.tests();
  const { refused } = await b.settle();
  assert.match(refused, /run close` again when the machine is less busy/);
  assert.match(refused, /start a new reviewer on the change/);
  assert.doesNotMatch(refused, FULL);
  await b.reviewer('rev2', ['```json', '{"verdict":"APPROVE","findings":[],"checks":["npm test: 4 pass"]}', '```'].join('\n'));
  await b.items((item) => { item.status = 'done'; });
  assert.equal((await b.close()).refused, null);
});

test('a done item with no readable time does not count for a finding of this round', async (t) => {
  const b = await reviewed(t, { message: block('minor') });
  await b.edit('src/a.js');
  await b.tests();
  await b.findings(1);
  await b.items((item) => Object.assign(item, { status: 'done', created_at: 'unknown' }));
  assert.match((await b.close()).refused ?? 'the close went through', MISSING(1));
});

test('the round named the largest count of its BLOCKs, never their sum, and a new round starts its own', () => {
  const entry = (at, counts) => ({ kind: 'verdict', verdict: 'BLOCK', worst: 'minor', at, ...counts });
  const named = (entries, log = []) => reviewState(entries, log).named;
  assert.equal(named([]), null);
  assert.equal(named([entry(10, {})]), 1);
  assert.equal(named([entry(10, { records: 3, by: 'reviewer' }), entry(20, { findings: 2 })]), 3);
  assert.equal(named([entry(10, { records: 1, by: 'reviewer' }), entry(20, { findings: 4 })]), 4);
  assert.equal(named([entry(10, { findings: 4 }), entry(40, { findings: 2 })], [['c', 20, 20], ['r', 30]]), 2);
  assert.equal(named([entry(10, { findings: 4 }), entry(40, { findings: 2 })], [['c', 20, 20]]), 4, 'no reviewer started on the change');
});

test('a label or a record beside a BLOCK counts in the worst rank, and a key that cannot be ranked counts as a major', () => {
  const beside = (head) => reviewerEntry(`${head}\n\n${block('nit')}`, { since: 1 }).worst ?? null;
  for (const [head, want] of [
    ['**Minor** - x', 'minor'], ['HIGH: x', 'blocker'], ['1. [x] medium: x', 'major'], ['| 3 | major | x |', 'major'], ['> blocker: x', 'blocker'],
    ['rank: minor', 'minor'], ['- minor: rank: blocker', 'blocker'], ['rank: ?', null], ['| Severity | Place |', null], ['rank = blocker', null],
    ['The verdict is BLOCK.', 'nit'], ['This would BLOCK a release; a major refactor is not needed.', 'nit'],
  ]) assert.equal(beside(head), want, head);
  // The verdict value on the line after its key: only the block decides, and it reads the same lines.
  assert.equal(reviewerEntry(`- major: x\n\n${block('nit').replace('"verdict":', '"verdict":\n')}`, { since: 1 }).worst, 'major');
});

test('the ranks beside a BLOCK are read in linear time', () => {
  const cost = (text) => { READER_SCAN.chars = 0; assert.equal(readVerdict(text), 'BLOCK'); return READER_SCAN.chars; };
  const room = 160_000 - block('nit').length - 2;
  for (const piece of ['- major: x\n', '| ', '**', '> ', ' ', 'rank ', 'rank: nit ', '- [ ] ', 'BLOCK ', '\t"']) {
    const at = (size) => `${piece.repeat(Math.floor(size / piece.length))}\n${block('nit')}`;
    assert.ok(cost(at(room)) <= 2.2 * cost(at(room / 2)), JSON.stringify(piece));
    const started = process.cpuUsage();
    readVerdict(at(room));
    const { user } = process.cpuUsage(started);
    assert.ok(user < 2_000_000, `${JSON.stringify(piece)}: ${user} us`);
  }
});
