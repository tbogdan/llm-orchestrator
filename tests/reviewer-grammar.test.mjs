// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// INVARIANT: a reviewer's verdict reaches the gate only as fixed-token lines in its final message, parsed by one function
// (`readVerdict`, with `reviewRecords`) and read by one fold (`reviewState`), so a finding of any rank blocks, and a streak, a
// hold or a mark can be cleared only by the event that fixes it. The parser as a pure function, the fold, then the real
// hook and the real CLI.
import './state-preload.mjs';
import test from 'node:test';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { settleVerdicts } from '../lib/decisions.mjs';
import { HOLD_ACTIONS, paidEnds, REVIEW_LOG_KEPT, REVIEW_LOG_MAX, reviewState, trimLog } from '../lib/review-state.mjs';
import { blockingRecords, readVerdict, reviewRecords } from '../lib/security-review.mjs';
import { built, denied, settleOthers, stop } from './fixtures/review-bench.mjs';
import { validate } from './schema-validator.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const B = (at, findings = 1) => ({ kind: 'verdict', verdict: 'BLOCK', findings, at });
const A = (at) => ({ kind: 'verdict', verdict: 'APPROVE', at });
const D = (at, extra = {}) => ({ kind: 'dispatch', phase: 'review', role: 'code-reviewer', at, ...extra });
const RECORDS = (at, since, agent = 'rev') => ({ kind: 'verdict', verdict: 'BLOCK', by: 'reviewer', records: 1, agent, mark: `m${at}`, since, at });
const REVIEWER = (verdict, at, since, agent = 'rev', mark = `v${at}`) => ({ kind: 'verdict', verdict, by: 'reviewer', agent, mark, since, at });

const sessionFile = (b) => join(b.root, '.orchestrator-run', 'sessions', 's1.json');
const runOf = async (b) => JSON.parse(await readFile(sessionFile(b), 'utf8')).run;
const record = async (b, verdict, findings = null) => {
  const run = await b.command(['review', 'record', '--verdict', verdict, ...(findings === null ? [] : ['--findings', String(findings)])]);
  assert.equal(run.status, 0, run.stderr);
  return run.stdout;
};
const close = async (b) => denied(await b.shell('llm-orchestrator run close'));
/** The owed hold's action, as the gate's close prints it (lib/review-state.mjs). */
const OWED_ACTION = HOLD_ACTIONS.owed('llm-orchestrator');

test('a reviewer finding of any rank blocks: a rank record, or a verdict line, is a BLOCK the main thread cannot set aside with an APPROVE; a reviewer that writes neither leaves the close held', async (t) => {
  // The parser: one record per finding, any rank, at a field position; the last unquoted verdict line.
  for (const rank of ['blocker', 'major', 'minor', 'nit', 'NIT']) {
    assert.deepEqual(reviewRecords(`rank: ${rank}\nfile:line: src/a.js:3: the pager is off by one\n\nverdict: BLOCK`), [{ where: 'src/a.js:3', rank: rank.toLowerCase() }], rank);
  }
  assert.deepEqual(reviewRecords('severity: minor, confidence: 9, file:line: src/a.js:3, fp_verdict: TRUE POSITIVE'), [{ where: 'src/a.js:3', rank: 'minor' }], 'a rank token under the severity key is a rank record');
  assert.deepEqual(reviewRecords('severity: LOW, file:line: src/a.js:3'), [{ where: 'src/a.js:3', rank: 'minor', security: true }], 'LOW names a minor finding');
  for (const text of ['rank: blocker|major|minor|nit', '> rank: major\n> file:line: src/a.js:1', 'A minor finding: the name is odd.']) {
    assert.deepEqual(reviewRecords(text), [], text);
  }
  // No field drops a record (the J5 door): a fixed or sub-threshold finding goes in prose with no keys.
  for (const text of ['rank: minor\nstatus: fixed', 'rank: major, confidence: 5', 'rank: major, fp_verdict: FALSE POSITIVE']) {
    assert.equal(reviewRecords(text).length, 1, text);
  }
  // The fail-closed reader reads what the parse leaves out: a template, a quote.
  assert.equal(readVerdict('rank: blocker|major|minor|nit\nverdict: APPROVE'), 'BLOCK');
  assert.equal(readVerdict('> rank: major\n> file:line: src/a.js:1\nverdict: APPROVE'), 'BLOCK');
  assert.equal(readVerdict('A minor finding: the name is odd.\nverdict: APPROVE'), 'APPROVE', 'prose with no key is no finding');
  assert.equal(blockingRecords, reviewRecords, 'one parser');
  assert.equal(readVerdict('Looked at it.\nverdict: BLOCK'), 'BLOCK');
  assert.equal(readVerdict('**Verdict:** APPROVE\n\nverdict: BLOCK, 2 findings.'), 'BLOCK', 'the last one counts');
  assert.equal(readVerdict('verdict: BLOCK\nend with a last line verdict: APPROVE|BLOCK'), 'BLOCK', 'a template is no verdict');
  const start = process.cpuUsage();
  for (const text of [`verdict:${' '.repeat(190000)}`, 'verdict: '.repeat(20000), `${'*'.repeat(100000)}verdict`, '\n'.repeat(200000), `rank: ${'minor, '.repeat(25000)}`]) {
    readVerdict(text);
    reviewRecords(text);
  }
  assert.ok(process.cpuUsage(start).user / 1000 < 3000, 'a hostile message is read in bounded time');
  for (const text of ['verdict: APPROVE|BLOCK', '> verdict: APPROVE', 'Verdict: approve with changes', 'I found nothing, so my verdict: APPROVE', '', null]) assert.equal(readVerdict(text), null, String(text));

  // The gate: a rank record of a minor finding, and an APPROVE the main thread recorded over it.
  const minor = await built(t);
  await minor.review('rev1');
  await stop(minor, 'rev1', 'rank: minor\nfile:line: src/a.js:3: off-by-one\n\nrank: nit\nfile:line: src/a.js:9: naming\n\nverdict: BLOCK');
  await record(minor, 'APPROVE', 0);
  await settleOthers(minor);
  const held = await close(minor) ?? '';
  assert.match(held, /security_block/, 'a minor finding blocks as a record block');
  assert.match(held, /`records=2 ranks="minor,nit" where="src\/a\.js:3" first_line="[^"]*"`/, held);
  assert.doesNotMatch(held, /security verdict rule|of any severity with confidence/, 'a rank record is no security finding');
  assert.equal(reviewState(await minor.decisions(), (await runOf(minor)).review_log).open?.records, 2);

  // A verdict line alone, written in the reviewer's final message: the APPROVE recorded while it worked is set aside.
  const line = await built(t);
  await line.review('rev1');
  await record(line, 'APPROVE');
  await stop(line, 'rev1', 'Verdict: BLOCK. Findings:\n- minor src/a.js:3 off-by-one');
  await settleOthers(line);
  assert.match(await close(line) ?? '', /review_block/, 'the reviewer\'s BLOCK stands over the main thread\'s APPROVE');
  // Fixed and reviewed again: the next reviewer's own APPROVE releases it.
  await line.tool('Skill', { skill: 'superpowers:systematic-debugging' });
  assert.equal(await line.implement('fix2'), null);
  await line.review('rev2');
  await stop(line, 'rev2', 'Checked the fix.\nverdict: APPROVE');
  await settleOthers(line);
  assert.equal(await close(line), null, 'a fix and a later reviewer\'s APPROVE release the close');

  // Records with an APPROVE line are a BLOCK.
  const both = await built(t);
  await both.review('rev1');
  await stop(both, 'rev1', 'rank: nit\nfile:line: src/a.js:9\n\nverdict: APPROVE');
  await settleOthers(both);
  assert.match(await close(both) ?? '', /security_block/);

  // Neither a record nor a verdict line: nothing is written, the reviewer's end owes a verdict and the close is held.
  const silent = await built(t);
  await silent.review('rev1');
  await stop(silent, 'rev1', 'I looked at the change and it seems fine to me.');
  await settleOthers(silent);
  assert.ok((await close(silent) ?? '').includes(OWED_ACTION));
  // Only the reason it is owed is written (`kind: 'owed'`), no verdict.
  assert.deepEqual((await silent.decisions()).filter((entry) => entry.by === 'reviewer').map((entry) => [entry.kind, entry.reason]), [['owed', 'last_line']]);
});

test('settleVerdicts: a reviewer BLOCK sets aside the APPROVE recorded since it started and absorbs its own BLOCK by command; a reviewer APPROVE sets aside nothing', () => {
  const settled = settleVerdicts([B(5), A(12), REVIEWER('BLOCK', 20, 10)]);
  assert.deepEqual(settled.map((entry) => `${entry.verdict}${entry.by ? '*' : ''}`), ['BLOCK', 'BLOCK*']);
  const own = settleVerdicts([{ ...B(12), findings: 3 }, REVIEWER('BLOCK', 20, 10)]);
  assert.equal(own.length, 1, 'one review, one BLOCK');
  assert.equal(own[0].findings, 3, 'findings: the larger of the count recorded and the records');
  assert.equal(reviewState(own, []).streak, 1);
  assert.equal(settleVerdicts([B(12), REVIEWER('APPROVE', 20, 10)]).length, 2, 'a command BLOCK stands beside a reviewer APPROVE');
  assert.equal(settleVerdicts([REVIEWER('BLOCK', 20, 10, 'rev', 'same'), REVIEWER('BLOCK', 21, 10, 'rev', 'same')]).length, 1, 'two hooks of one end count once');
  assert.equal(settleVerdicts([REVIEWER('BLOCK', 20, 10, 'rev', 'same'), REVIEWER('BLOCK', 90000, 50000, 'rev', 'same')]).length, 2, 'the same words at a later end of a resumed reviewer count again');
  // The main thread records the BLOCK it read in the reviewer's answer: the same review, one BLOCK with its count; a BLOCK
  // after the next reviewing dispatch is a new review.
  // It is written again at its own time (`echo`): the block stands from there, so a change before it fixes nothing of it.
  const after = settleVerdicts([REVIEWER('BLOCK', 20, 10), { ...B(25), findings: 2 }]);
  assert.equal(after.length, 2);
  assert.deepEqual([after[1].echo, after[1].at, after[1].findings], [true, 25, 2]);
  assert.equal(reviewState(after, []).streak, 1);
  assert.equal(reviewState(after, []).open, after[1]);
  assert.ok(reviewState(settleVerdicts([REVIEWER('BLOCK', 20, 10), { ...B(25), findings: 2 }, A(40)]), [['c', 22, 22], ['r', 30]]).open, 'a change before the command BLOCK is no fix of it');
  assert.equal(reviewState(settleVerdicts([REVIEWER('BLOCK', 20, 10), D(30), B(40)]), []).streak, 2);
  // A reviewer BLOCK without records names no count: the next implementer is still its fix round.
  assert.equal(reviewState([REVIEWER('BLOCK', 20, 10)], []).round, true);
});

test('G2: an APPROVE that does not count keeps the review streak; only a counted APPROVE or a --reopen of delivered work resets it', async (t) => {
  assert.equal(reviewState([B(10), B(20), A(30)], [['c', 15, 15]]).streak, 2, 'an APPROVE over the open BLOCK with no fix');
  assert.equal(reviewState([B(10), B(20), A(30)], null).streak, 2, 'no log: undecided, kept');
  assert.equal(reviewState([B(10), B(20), A(40)], [['c', 25, 25], ['r', 30]]).streak, 0, 'a fix and a later reviewer');
  assert.equal(reviewState(settleVerdicts([RECORDS(10, 5), RECORDS(20, 15, 'rev2'), A(30)]), []).streak, 2, 'security records twice, then an APPROVE');
  const reopen = (at, phase = 'fix') => D(at, { phase, role: phase === 'explore' ? 'explore' : 'backend-fixer', reopen: true });
  assert.equal(reviewState([B(10), B(20), A(40), reopen(50), B(60)], [['c', 25, 25], ['r', 30]]).streak, 1, 'a --reopen of delivered work starts again');
  assert.equal(reviewState([B(10), B(20), reopen(30)], []).streak, 2, 'a --reopen over an open BLOCK reopens nothing: no dodge');
  assert.equal(reviewState([B(10), B(20), A(30), reopen(40)], [['c', 15, 15]]).streak, 2, 'nor over an APPROVE that did not count');
  assert.equal(reviewState([B(10), B(20), A(30), reopen(40)], null).streak, 0, 'the CLI takes it as the reopen of delivered work');
  assert.equal(reviewState([B(10), B(20), A(30), reopen(40, 'explore')], null).streak, 2, 'an explore dispatch reopens nothing');

  // The gate: BLOCK, fix, BLOCK, then an APPROVE with no fix: the next implementer waits for the re-analysis.
  const b = await built(t);
  await b.review('rev1');
  await record(b, 'BLOCK', 2);
  await stop(b, 'rev1', 'verdict: BLOCK');
  await b.tool('Skill', { skill: 'superpowers:systematic-debugging' });
  assert.equal(await b.implement('fix2'), null);
  await b.review('rev2');
  await record(b, 'BLOCK', 1);
  await stop(b, 'rev2', 'verdict: BLOCK');
  await record(b, 'APPROVE');
  assert.equal(reviewState(await b.decisions(), (await runOf(b)).review_log).streak, 2);
  assert.match(await b.implement('fix3') ?? '', /review_streak|streak/i, 'the APPROVE that does not count clears no streak');
});

test('G3: one agent id has many lifecycles: each start and stop is its own event, a second delivery of one stop is the same event', async (t) => {
  const b = await built(t);
  await b.review('rev1');
  await stop(b, 'rev1', 'verdict: APPROVE');
  await b.tool('Edit', { file_path: join(b.root, 'src', 'a.js'), old_string: 'b', new_string: 'c' });
  // The same reviewer started again (a resume), checks, and ends with nothing the gate can read.
  await b.send('SubagentStart', b.agent('rev1', 'code-reviewer'));
  await b.shell('npm test', b.agent('rev1', 'code-reviewer'));
  await stop(b, 'rev1', 'Looked again.');
  let run = await runOf(b);
  const ends = run.review_log.filter((mark) => mark[0] === 'e');
  assert.equal(ends.length, 2, JSON.stringify(run.review_log));
  assert.notEqual(ends[0][2], ends[1][2], 'each end with its own start');
  await settleOthers(b);
  assert.ok((await close(b) ?? '').includes(OWED_ACTION), 'the second end owes its verdict');
  // A second delivery of the same stop (two installs): one end, one shard row.
  const shards = run.shards.length;
  await stop(b, 'rev1', 'Looked again.');
  run = await runOf(b);
  assert.equal(run.review_log.filter((mark) => mark[0] === 'e').length, 2);
  assert.equal(run.shards.length, shards);
  // Resumed by SendMessage: its next end is another lifecycle too.
  await b.tool('SendMessage', { to: 'rev1', message: 'check it again' });
  await b.shell('npm test', b.agent('rev1', 'code-reviewer'));
  await stop(b, 'rev1', 'Looked again.');
  run = await runOf(b);
  assert.equal(run.review_log.filter((mark) => mark[0] === 'e').length, 3, JSON.stringify(run.review_log));
  const ledger = JSON.parse(await readFile(join(ROOT, 'schemas', 'flow-ledger.schema.json'), 'utf8'));
  const saved = JSON.parse(await readFile(sessionFile(b), 'utf8'));
  assert.ok(saved.agent_stops && Object.values(saved.agent_stops).includes(3), JSON.stringify(saved.agent_stops));
  assert.deepEqual(validate(ledger.$defs.session.properties.agent_stops, saved.agent_stops), []);
});

test('G4: a review log mark is a tuple the schema checks position by position', async () => {
  const ledger = JSON.parse(await readFile(join(ROOT, 'schemas', 'flow-ledger.schema.json'), 'utf8'));
  const schema = ledger.$defs.run.properties.review_log;
  assert.deepEqual(validate(schema, [['c', 1, 2], ['r', 3], ['e', 4, 3, 'abc'], ['e', 5, 4, null]]), []);
  for (const bad of [[['x', 1]], [['c', 'a']], [['c', 1, 2, 3, 4]], [['e', 1, 'later', null]]]) assert.notDeepEqual(validate(schema, bad), [], JSON.stringify(bad));
  // The validator reads `prefixItems`, and refuses the old array form of `items` it would otherwise skip.
  assert.notDeepEqual(validate({ type: 'array', prefixItems: [{ enum: ['c'] }], items: false }, ['c', 1]), []);
  assert.throws(() => validate({ type: 'array', items: [{ enum: ['c'] }] }, ['x']), /unsupported tuple items/);
});

test('G5: the review log never evicts a reviewer end that still owes its verdict', () => {
  // 64 ends, each paid by a verdict recorded while its reviewer worked, but the last.
  const ends = Array.from({ length: 64 }, (_, index) => ['e', 100 + index * 10, 95 + index * 10, `r${index}`]);
  const entries = [D(1), ...ends.slice(0, -1).map(([, , started]) => A(started + 1))];
  assert.equal(reviewState(entries, ends).hold?.ended, 1, 'the last end is unpaid');
  const paid = paidEnds(entries, ends);
  assert.equal(paid.size, 63);
  assert.ok(!paid.has(63));
  const later = [['c', 900, 900], ['r', 910], ['e', 920, 915, 'late']];
  assert.equal(reviewState(entries, [...ends, ...later]).hold?.ended, 2);
  const trimmed = trimLog([...ends, ...later], paid);
  assert.equal(trimmed.length, REVIEW_LOG_KEPT);
  assert.ok(trimmed.some((mark) => mark[3] === 'r63'), 'the unpaid end survives');
  assert.equal(reviewState(entries, trimmed).hold?.ended, 2, 'and still holds');
  // 70 changes and reviewer starts with one unpaid end: the end is kept.
  const marks = [['e', 5, 4, 'r'], ...Array.from({ length: 70 }, (_, index) => (index % 2 ? ['r', 10 + index] : ['c', 10 + index, 10 + index]))];
  const kept = trimLog(marks, new Set());
  assert.equal(kept.length, REVIEW_LOG_KEPT);
  assert.deepEqual(kept[0], ['e', 5, 4, 'r']);
  // With no verdicts known every end counts unpaid: past the bound they are kept up to REVIEW_LOG_MAX, then the two oldest coalesce.
  const many = Array.from({ length: REVIEW_LOG_MAX + 1 }, (_, index) => ['e', 10 + index, 5 + index, `r${index}`]);
  const coalesced = trimLog(many);
  assert.equal(coalesced.length, REVIEW_LOG_MAX);
  assert.deepEqual(coalesced[0], ['e', 11, 5, 'r1']);
  // Known gap (docs/REFERENCE.md): a paid end evicted frees its verdict, which then pays a later end that overlaps it.
  const overlap = [['e', 20, 10, 'a'], ['e', 30, 12, 'b']];
  assert.equal(reviewState([D(1), A(15)], overlap).hold?.ended, 1);
  assert.equal(reviewState([D(1), A(15)], overlap.slice(1)).hold, null, 'the known gap, pinned');
});

test('G6: every export of review-state.mjs has a reader outside it', async () => {
  const source = await readFile(join(ROOT, 'lib', 'review-state.mjs'), 'utf8');
  const exported = [...source.matchAll(/^export (?:const|function|async function) (\w+)/gm)].map((match) => match[1]);
  const texts = [];
  for (const directory of ['lib', 'bin', 'tests', 'adapters']) {
    for (const name of (await readdir(join(ROOT, directory)).catch(() => [])).filter((entry) => entry.endsWith('.mjs') && entry !== 'review-state.mjs')) {
      texts.push(await readFile(join(ROOT, directory, name), 'utf8'));
    }
  }
  const unused = exported.filter((name) => !texts.some((text) => new RegExp(`\\b${name}\\b`).test(text)));
  assert.deepEqual(unused, []);
});

test('sweep: bounded state that still counts is never evicted toward a release', async (t) => {
  // A reviewer whose start left the bounded start map (50 agents): its BLOCK sets aside every APPROVE by command contrary to it,
  // and its end is paid only by a verdict recorded from its end on.
  const b = await built(t);
  await b.review('rev1');
  for (let index = 0; index < 50; index += 1) await b.send('SubagentStart', b.agent(`x${index}`, 'explore'));
  const hash = createHash('sha256').update('rev1').digest('hex').slice(0, 12);
  assert.ok((await runOf(b)).reviewer_ids.includes(hash), 'the hash the gate keys agents by');
  assert.ok(!Object.hasOwn((await runOf(b)).agent_started ?? {}, hash), 'its start left the bounded map');
  await record(b, 'APPROVE');
  await stop(b, 'rev1', 'verdict: BLOCK');
  await settleOthers(b);
  assert.match(await close(b) ?? '', /review_block/, 'the reviewer\'s BLOCK stands');
  assert.deepEqual((await b.decisions()).filter((entry) => entry.kind === 'verdict').map((entry) => entry.verdict), ['BLOCK'], 'the APPROVE by command is set aside');
  const ends = (await runOf(b)).review_log.filter((mark) => mark[0] === 'e');
  assert.equal(ends.at(-1)[2], ends.at(-1)[1] - 1, 'an unknown start is taken as just before the end');

  // A used dispatch that leaves the bounded list leaves its time as the floor: it never pays for a second start.
  const { useDispatch } = await import('../lib/flow-gate.mjs');
  const run = { used_dispatches: Array.from({ length: 200 }, (_, index) => `${1000 + index}:implementation:sonnet:S:1`) };
  useDispatch(run, '5000:review:opus:X:1');
  assert.equal(run.used_dispatches.length, 200);
  assert.equal(run.used_floor, 1000);

  // A stop with no agent id (no harness sends one: Claude Code and Codex carry `agent_id`) has no key and is not deduped:
  // each delivery is an end that owes a verdict, the strict side.
  const k = await built(t);
  await k.review('rev1');
  await k.send('SubagentStop', { agent_type: 'llm-orchestrator:code-reviewer', last_assistant_message: 'done' });
  await k.send('SubagentStop', { agent_type: 'llm-orchestrator:code-reviewer', last_assistant_message: 'done' });
  assert.equal((await runOf(k)).review_log.filter((mark) => mark[0] === 'e').length, 2);
  await record(k, 'APPROVE');
  await settleOthers(k);
  assert.ok((await close(k) ?? '').includes(OWED_ACTION), 'one verdict pays one of the two ends');
});
