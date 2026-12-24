// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// Two invariants of the review after minor findings.
// 1. A change nobody reviewed, or whose content the gate cannot show to be what was reviewed plus a small counted fix,
//    never lifts a BLOCK: the counts of `localDrift` and `deltaCheck`, then the real gate.
// 2. The brief for the fix only exists only while the last recorded verdict of the round is a BLOCK whose worst finding is
//    minor or nit: every sequence of up to four events, against a second reading of the rule written here.
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { appendFile, mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { linesBetween, localDrift, LOCAL_LIMIT, published, readLocal } from '../lib/local-script.mjs';
import { DELTA_LIMIT, deltaCheck, fixOnlyReview } from '../lib/review-state.mjs';
import { FIXER, LIFTED, reviewed } from './fixtures/reviewed-run.mjs';

const KEY = 'k'.repeat(64);
const HASH = 'a'.repeat(12);
const OTHER = 'b'.repeat(12);

/** A repository of its own that ignores `local/`, `.env` and `tools/`, with `files` written into it. */
async function tree(t, files, manifest = { name: 'x', private: true }) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'local-script-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  execFileSync('git', ['-C', root, 'init', '-q']);
  await writeFile(join(root, '.gitignore'), 'local/\n.env\ntools/\n');
  if (manifest) await writeFile(join(root, 'package.json'), typeof manifest === 'string' ? manifest : JSON.stringify(manifest));
  const put = async (path, text) => {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), text);
  };
  for (const [path, text] of Object.entries(files)) await put(path, text);
  const until = () => Date.now() + 10_000;
  const read = (...paths) => readLocal({ roots: [root], paths: paths.map((path) => join(root, path)), key: KEY, env: process.env, until: until() });
  /** What the close says of a fix of `path` after the review left `local`. */
  const drift = (local, path, more = {}) => localDrift({ root, left: { roots: [root], ...(local ? { local } : {}) }, delta: { files: [HASH] }, wrote: { [HASH]: join(root, path) }, limit: DELTA_LIMIT.lines, key: KEY, env: process.env, until: until(), ...more });
  return { root, put, read, drift };
}
const rows = (count, word = 'row') => Array.from({ length: count }, (_, index) => `${word}-${index}\n`).join('');

// ------------------------------------------------------------------ 1. nothing unread or uncounted lifts

test('a local script counts the lines between the two readings, and the readings hold no text of it', async (t) => {
  const f = await tree(t, { 'local/run.sh': `token=abcdef\n${rows(30)}` });
  const seen = await f.read('local/run.sh');
  assert.doesNotMatch(JSON.stringify(seen), /abcdef|row-1/);
  assert.deepEqual(await f.drift(seen, 'local/run.sh'), { unknown: false, measured: { [HASH]: 0 }, floor: 0, strays: [] });
  await f.put('local/run.sh', `token=abcdeg\n${rows(30)}`);
  assert.deepEqual(await f.drift(seen, 'local/run.sh'), { unknown: false, measured: { [HASH]: 2 }, floor: 0, strays: [] });
});

test('what the review did not see, or the gate cannot read or count, is unknown', async (t) => {
  const f = await tree(t, { 'local/run.sh': rows(3), 'local/big.sh': rows(LOCAL_LIMIT.lines + 1) });
  const seen = await f.read('local/run.sh', 'local/big.sh');
  assert.equal(seen[join(f.root, 'local/big.sh')].lines, undefined, 'over the limit no lines are kept');
  await f.put('local/new.sh', 'one\n');
  await f.put('local/big.sh', rows(LOCAL_LIMIT.lines + 2));
  const cases = {
    'no reading at the review': [null, 'local/run.sh'],
    'a file the reviewer did not see': [seen, 'local/new.sh'],
    'a file over the limits': [seen, 'local/big.sh'],
    'no key': [seen, 'local/run.sh', { key: null }],
    'no time left': [seen, 'local/run.sh', { until: 0 }],
    'a file whose place the run did not keep': [seen, 'local/run.sh', { wrote: {} }],
    'a hash that names two places': [seen, 'local/run.sh', { wrote: { [HASH]: '' } }],
    'a file outside the trees of the review': [seen, 'local/run.sh', { wrote: { [HASH]: '/elsewhere/run.sh' } }],
  };
  for (const [label, args] of Object.entries(cases)) assert.equal((await f.drift(...args)).unknown, true, label);
  execFileSync('git', ['-C', f.root, 'add', '-f', 'local/run.sh']);
  assert.equal((await f.drift(seen, 'local/run.sh')).unknown, true, 'a file git follows now');
});

test('an ignored file that no call of the fix names and that changed is a stray; a published one is never measured', async (t) => {
  const f = await tree(t, { 'local/run.sh': rows(3), 'local/side.sh': rows(3) });
  const seen = await f.read('local/run.sh', 'local/side.sh');
  await f.put('local/side.sh', rows(4));
  assert.deepEqual((await f.drift(seen, 'local/run.sh')).strays, ['local/side.sh']);
  const open = await tree(t, { 'tools/run.sh': rows(3) }, { name: 'x' });
  const left = await open.read('tools/run.sh');
  await open.put('tools/run.sh', rows(5));
  assert.deepEqual(await open.drift(left, 'tools/run.sh'), { unknown: false, measured: {}, floor: 2, strays: [] });
});

test('published is read on the safe side', async (t) => {
  const cases = [
    [null, false], ['{ not json', true], ['[]', true], [{}, true], [{ private: true }, false], [{ private: 'yes' }, true],
    [{ files: [] }, false], [{ files: ['src/'] }, false], [{ files: ['tools'] }, true], [{ files: ['./tools/'] }, true], [{ files: ['tools/run.sh'] }, true],
    [{ files: ['run.sh'] }, true], [{ files: ['.'] }, true], [{ files: ['*'] }, true], [{ files: ['src/*.js'] }, true], [{ files: ['../x'] }, true], [{ files: 'src' }, true],
    [{ private: true, files: ['tools'] }, true], [{ files: ['src'], bin: { x: './tools/run.sh' } }, true], [{ files: ['src'], main: 'tools/run.sh' }, true],
  ];
  for (const [manifest, expected] of cases) {
    const { root } = await tree(t, { 'tools/run.sh': 'x\n' }, manifest);
    assert.equal(published(root, 'tools/run.sh'), expected, JSON.stringify(manifest));
  }
});

test('linesBetween gives the shortest edit, and one more than the limit past it', () => {
  const all = [[]];
  for (let size = 0; size < 4; size += 1) for (const list of all.filter((entry) => entry.length === size)) for (const word of ['a', 'b']) all.push([...list, word]);
  const shortest = (a, b) => (!a.length || !b.length ? a.length + b.length : a[0] === b[0] ? shortest(a.slice(1), b.slice(1)) : 1 + Math.min(shortest(a.slice(1), b), shortest(a, b.slice(1))));
  for (const a of all) for (const b of all) for (const limit of [0, 2, 9]) assert.equal(linesBetween(a, b, limit), Math.min(shortest(a, b), limit + 1), `${a} ${b} ${limit}`);
});

test('deltaCheck: a count from content answers only its own file, and never another cause of unknown', () => {
  const state = { open: { at: 1, findings: 1 }, worst: 'minor', need: 'review', roundFrom: 0, named: 1 };
  const delta = { files: [HASH], lines: 0, first: 1, risk: false, unknown: true, measure: [HASH] };
  const clean = { count: 0, risk: false, unknown: false, measured: { [HASH]: 2 }, floor: 0 };
  const done = [{ id: 'f1', kind: 'finding', source: 'review', status: 'done' }];
  const why = (fix, drift) => deltaCheck(state, { fix_delta: { ...delta, ...fix }, tests_passed: true }, { findings: done, drift: { ...clean, ...drift } })?.why;
  // The one case that lifts; each other case differs from it in one fact.
  assert.equal(why({}, {}), null);
  assert.equal(why({ measure: undefined }, {}), 'unknown', 'unknown for another cause');
  assert.equal(why({ measure: [] }, {}), 'unknown');
  assert.equal(why({ files: [HASH, OTHER], measure: [HASH, OTHER] }, {}), 'unknown', 'one of two files counted');
  assert.equal(why({}, { measured: {} }), 'unknown');
  assert.equal(why({}, { unknown: true }), 'unknown');
  assert.equal(why({}, { measured: { [HASH]: DELTA_LIMIT.lines + 1 } }), 'lines');
  assert.equal(why({ unknown: false, lines: 1 }, { measured: {}, floor: DELTA_LIMIT.lines + 1 }), 'lines', 'changed by more than the calls showed');
  assert.equal(why({ unknown: false, lines: DELTA_LIMIT.lines, by_file: { [OTHER]: DELTA_LIMIT.lines } }, {}), 'lines', 'the lines of another file stay in the count');
  assert.equal(why({ risk: true }, {}), 'risk');
});

test('the gate holds a fix when another ignored file changed in no call, and lifts it when that file is as the review left it', async (t) => {
  for (const moved of [true, false]) {
    const b = await reviewed(t, { message: null });
    await writeFile(join(b.project, 'package.json'), '{"name":"x","files":["src/"]}\n');
    await appendFile(join(b.project, '.git/info/exclude'), '\ntools/\n');
    for (const name of ['a', 'b']) {
      const file = join(b.project, `tools/${name}.sh`);
      await b.tool('Write', { file_path: file, content: 'echo one\n' }, FIXER);
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, 'echo one\n');
    }
    await b.reviewer('rev1', 'rank: minor\nfile:line: tools/a.sh:1 a name\nverdict: BLOCK');
    await b.edit('tools/a.sh', 'echo two\n', 'echo one\n');
    if (moved) await writeFile(join(b.project, 'tools/b.sh'), 'echo three\n');
    await b.tests();
    const { refused, note } = await b.settle();
    if (moved) assert.match(refused ?? '', /Independent review/, 'nobody saw the change of b.sh');
    else {
      assert.equal(refused, null);
      assert.match(note ?? '', LIFTED);
    }
  }
});

// ------------------------------------------------------------------ 2. the narrow brief

const REVIEWER = 'code-reviewer';
const EVENTS = {
  approve: { kind: 'verdict', verdict: 'APPROVE' },
  major: { kind: 'verdict', verdict: 'BLOCK', findings: 1, worst: 'major' },
  minor: { kind: 'verdict', verdict: 'BLOCK', findings: 1, worst: 'minor' },
  unranked: { kind: 'verdict', verdict: 'BLOCK', findings: 1 },
  writer: { kind: 'dispatch', phase: 'implementation', role: 'backend-fixer' },
  review: { kind: 'dispatch', phase: 'review', role: REVIEWER },
};
const entriesOf = (names) => names.map((name, index) => ({ ...EVENTS[name], at: 1000 + index }));

/** The rule read back from the end: minor BLOCKs up to an APPROVE or to a writer that a review dispatch follows. */
function narrow(names) {
  const last = names.findLastIndex((name) => !['writer', 'review'].includes(name));
  if (names[last] !== 'minor') return false;
  let between = [];
  for (const name of names.slice(0, last).reverse()) {
    if (name === 'writer' || name === 'review') between.unshift(name);
    else {
      const writer = between.indexOf('writer');
      if (name !== 'approve' && writer !== -1 && between.lastIndexOf('review') > writer) return true;
      if (name === 'major' || name === 'unranked') return false;
      if (name === 'minor') between = [];
    }
  }
  return true;
}

test('the narrow brief exists only while the last verdict of the round is a BLOCK of minor or nit findings', () => {
  let sequences = [[]];
  let narrowed = 0;
  for (let size = 0; size <= 4; size += 1) {
    for (const names of sequences) {
      const expected = narrow(names);
      narrowed += Number(expected);
      for (const phase of ['review', 're_review']) assert.equal(fixOnlyReview(entriesOf(names), { phase, role: REVIEWER }), expected, `${phase}: ${names.join(' ')}`);
      assert.equal(fixOnlyReview(entriesOf(names), { phase: 'implementation', role: 'backend-fixer' }), false, names.join(' '));
    }
    sequences = sequences.flatMap((names) => Object.keys(EVENTS).map((name) => [...names, name]));
  }
  assert.ok(narrowed > 100, `the grid reaches both answers (${narrowed})`);
});

test('a verdict still owed, another phase, and a role that has not reviewed the change keep the full brief', () => {
  const minor = entriesOf(['review', 'minor']);
  const ask = (entries, more = {}) => fixOnlyReview(entries, { phase: 'review', role: REVIEWER, ...more });
  assert.equal(ask(minor), true);
  assert.equal(ask([...minor, { kind: 'owed', at: 2000 }]), false);
  assert.equal(ask(minor, { phase: 'challenge' }), false);
  assert.equal(ask(minor, { role: 'db-concurrency-specialist' }), false);
});
