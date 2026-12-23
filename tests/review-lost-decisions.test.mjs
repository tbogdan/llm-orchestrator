// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// A reviewer's end that the sealed review log holds and no readable entry pays holds the close, whatever happened to the
// run's decisions file (or to the run-task file that ties its entries to the run), and `review record` is the way out.
import './state-preload.mjs';
import assert from 'node:assert/strict';
import { appendFile, chmod, mkdir, readFile, readdir, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';

import { settleVerdicts } from '../lib/decisions.mjs';
import { blockReadOf, deltaCheck, reviewState } from '../lib/review-state.mjs';
import { gateBench } from './fixtures/gate-bench.mjs';
import { reviewed } from './fixtures/reviewed-run.mjs';
import { validate } from './schema-validator.mjs';

const block = (verdict, ...ranks) => ['```json', JSON.stringify({
  verdict, findings: ranks.map((rank, index) => ({ rank, place: `src/a.js:${index + 1}`, problem: 'a wrong word', fix: 'correct it' })), checks: ['npm test: 4 pass'],
}), '```'].join('\n');
const SAID = { BLOCK: block('BLOCK', 'blocker'), APPROVE: block('APPROVE') };
const file = (b) => join(b.ledger, 'decisions.jsonl');

const HARMS = {
  removed: (b) => rm(file(b), { force: true }),
  emptied: (b) => writeFile(file(b), ''),
  'mode 000': async (b) => { await appendFile(file(b), ''); await chmod(file(b), 0o000); },
  'a directory': async (b) => { await rm(file(b), { force: true }); await mkdir(file(b)); },
  'a link': async (b) => { await rename(file(b), join(b.base, 'elsewhere')); await symlink(join(b.base, 'elsewhere'), file(b)); },
  'its verdict line cut': async (b) => {
    const text = await readFile(file(b), 'utf8');
    await writeFile(file(b), text.split('\n').map((line) => (line.includes('"by":"reviewer"') ? line.slice(0, -3) : line)).join('\n'));
  },
  'the run-task files removed': async (b) => {
    for (const name of (await readdir(b.ledger)).filter((entry) => entry.startsWith('run-task'))) await rm(join(b.ledger, name));
  },
};
// The file is still there behind these: the command makes it readable again, so the reviewer's own verdict stands again.
const KEEPS_ENTRIES = new Set(['mode 000', 'the run-task files removed']);

async function run(t, said, dispatched) {
  const b = await reviewed(t, { message: null });
  if (dispatched) assert.equal(b.cli('dispatch', '--task-type', 'BUG_FIX', '--phase', 'review', '--role', 'code-reviewer', '--area', 'none').status, 0);
  await b.reviewer('rev1', said);
  return b;
}

for (const [harm, damage] of Object.entries(HARMS)) {
  for (const verdict of ['BLOCK', 'APPROVE']) {
    for (const dispatched of [false, true]) {
      const name = `decisions file: ${harm}, a reviewer's ${verdict}, ${dispatched ? 'with' : 'no'} review dispatch`;
      test(`${name}: the close is held, and review record APPROVE is the way out`, async (t) => {
        const b = await run(t, SAID[verdict], dispatched);
        await damage(b);
        const held = await b.close();
        // The gate puts the run-task file back, so the entries are read again: an APPROVE stands.
        if (harm === 'the run-task files removed' && verdict === 'APPROVE') return assert.equal(held.refused, null);
        assert.match(held.refused ?? 'the close passed', /review record/);
        const recorded = b.cli('review', 'record', '--verdict', 'APPROVE');
        assert.equal(recorded.status, 0, recorded.stderr);
        const after = await b.close();
        if (verdict === 'BLOCK' && KEEPS_ENTRIES.has(harm)) assert.match(after.refused ?? 'the close passed', /The APPROVE after the last BLOCK does not count/);
        else assert.equal(after.refused, null);
      });
    }
  }
  test(`decisions file: ${harm}: review record BLOCK gives the normal fix hold, and the fix and a new review close`, async (t) => {
    const b = await run(t, SAID.BLOCK, false);
    await damage(b);
    assert.notEqual((await b.close()).refused, null);
    const recorded = b.record('--findings', '1');
    assert.equal(recorded.status, 0, recorded.stderr);
    assert.match((await b.close()).refused ?? 'the close passed', /The last review verdict of this run is BLOCK|counts as BLOCK/);
    await b.edit('src/a.js');
    await b.reviewer('rev2', SAID.APPROVE);
    assert.equal((await b.close()).refused, null);
  });
}

test('an APPROVE recorded by command before the reviewer ended does not pay its lost BLOCK', async (t) => {
  const b = await reviewed(t, { message: null });
  const agent = { agent_id: 'rev1', agent_type: 'llm-orchestrator:code-reviewer' };
  await b.send('SubagentStart', agent);
  await b.shell('npm test', agent);
  assert.equal(b.cli('review', 'record', '--verdict', 'APPROVE').status, 0);
  await b.send('SubagentStop', { ...agent, last_assistant_message: SAID.BLOCK });
  await HARMS['its verdict line cut'](b);
  assert.match((await b.close()).refused ?? 'the close passed', /review record/);
});

test('a decisions file that cannot be written when the reviewer ends still holds its verdict', async (t) => {
  for (const harm of ['a directory', 'mode 000', 'the run-task files removed']) {
    const b = await reviewed(t, { message: null });
    const agent = { agent_id: 'rev1', agent_type: 'llm-orchestrator:code-reviewer' };
    await b.send('SubagentStart', agent);
    await b.shell('npm test', agent);
    await HARMS[harm](b);
    await b.send('SubagentStop', { ...agent, last_assistant_message: SAID.BLOCK });
    assert.notEqual((await b.close()).refused, null, harm);
  }
});

test('the damaged file stays in the ledger under another name; a link is moved, never written through', async (t) => {
  for (const harm of ['a directory', 'a link']) {
    const b = await run(t, SAID.BLOCK, false);
    await HARMS[harm](b);
    const elsewhere = harm === 'a link' ? await readFile(join(b.base, 'elsewhere'), 'utf8') : null;
    const recorded = b.cli('review', 'record', '--verdict', 'APPROVE');
    assert.equal(recorded.status, 0, recorded.stderr);
    assert.match(recorded.stderr, /decisions\.jsonl\.unreadable-/);
    assert.equal((await readdir(b.ledger)).filter((name) => name.startsWith('decisions.jsonl.unreadable-')).length, 1);
    if (elsewhere !== null) assert.equal(await readFile(join(b.base, 'elsewhere'), 'utf8'), elsewhere);
  }
});

test('unchanged: a run with no reviewer, a verdict on record, a silent reviewer on record', async (t) => {
  const none = await reviewed(t, { message: null });
  const before = (await none.close()).refused;
  await HARMS.removed(none);
  assert.equal((await none.close()).refused === null, before === null);
  assert.equal((await (await run(t, SAID.APPROVE, false)).close()).refused, null);
  // A reviewer that ran a check and gave no verdict, with no review dispatched: its owed entry is on record.
  assert.equal((await (await run(t, '', false)).close()).refused, null);
});

test('the fold: only an end that says what was recorded, with no such entry, is lost', () => {
  const end = (...said) => [['c', 1, 1], ['r', 5], ['e', 20, 5, 'rev1', ...said]];
  const entry = (fields) => [{ at: 20, agent: 'rev1', ...fields }];
  assert.equal(reviewState([], end()).pending, false, 'a log of an older version says nothing');
  assert.equal(reviewState([], end('BLOCK')).pending, true);
  assert.equal(reviewState([], end('owed')).pending, true);
  assert.equal(reviewState(entry({ kind: 'owed' }), end('owed')).pending, false);
  assert.equal(reviewState(entry({ kind: 'owed' }), end('BLOCK')).pending, true);
  assert.equal(reviewState(entry({ kind: 'verdict', verdict: 'APPROVE', by: 'reviewer', since: 5 }), end('APPROVE')).pending, false);
  // One verdict pays the earliest end: the later end, whose own entry is on record, is not lost.
  const two = [['c', 1, 1], ['r', 5], ['e', 20, 5, 'rev1', 'owed'], ['e', 30, 6, 'rev2', 'APPROVE']];
  assert.equal(reviewState([...entry({ kind: 'owed' }), { kind: 'verdict', verdict: 'APPROVE', by: 'reviewer', agent: 'rev2', at: 30, since: 6 }], two).pending, false);
});

test('the session schema takes the state this version writes and the review log an older version wrote; both fold the same with every entry on record', async (t) => {
  const { $defs } = JSON.parse(await readFile(new URL('../schemas/flow-ledger.schema.json', import.meta.url), 'utf8'));
  const b = await run(t, SAID.BLOCK, false);
  const session = JSON.parse(await readFile(b.sessionFile, 'utf8'));
  assert.deepEqual(validate({ ...$defs.session, $defs }, session), []);
  const log = session.run.review_log;
  const older = log.map((mark) => mark.slice(0, 4));
  assert.equal(log.some((mark) => mark.length === 5), true, JSON.stringify(log));
  assert.deepEqual(validate({ ...$defs.run.properties.review_log, $defs }, older), []);
  const entries = (await readFile(file(b), 'utf8')).split('\n').filter(Boolean).map((line) => JSON.parse(line));
  assert.deepEqual(reviewState(entries, older), reviewState(entries, log));
  assert.equal(reviewState(entries, older).open?.verdict, 'BLOCK');
});

// ---- a BLOCK recorded by command, with no reviewer's end at the gate -------------------------------------------------------
// Codex can deliver no SubagentStop: the only sealed trace of `review record --verdict BLOCK` is what the gate read of the
// decisions, at the latest at the end of the call that ran it (`run.block_read`).

const REVIEWER = { agent_id: 'rev1', agent_type: 'llm-orchestrator:code-reviewer' };
const RECORD = 'llm-orchestrator review record --verdict BLOCK --findings 1';
const HARNESSES = { Codex: { harness: 'codex', turn_id: 'turn-1' }, Claude: {} };
const RECORDERS = { 'the main thread': {}, 'the reviewer subagent': REVIEWER };
const LOST = /can no longer be read in its decisions file/;

/** The same harms, with the command's verdict line cut (no entry here is a reviewer's own). */
const RECORD_HARMS = {
  ...HARMS,
  'its verdict line cut': async (b) => {
    const text = await readFile(file(b), 'utf8');
    await writeFile(file(b), text.split('\n').map((line) => (line.includes('"kind":"verdict"') ? line.slice(0, -3) : line)).join('\n'));
  },
};

/** The end of a shell call, as the harness sends it after the command ran. */
const ended = (b, command, extra = {}, event = 'PostToolUse') => b.send(event, { tool_name: 'Bash', tool_input: { command }, tool_use_id: 'record-1', tool_response: { stdout: '', stderr: '', interrupted: false }, ...extra });

/** A shell call through both hooks and, between them, the real CLI. */
async function called(b, args, extra = {}, command = `llm-orchestrator ${args.join(' ')}`) {
  await b.shell(command, extra);
  const result = b.cli(...args);
  await ended(b, command, extra);
  return result;
}

const recordArgs = (verdict, ...rest) => ['review', 'record', '--verdict', verdict, ...rest];

/** A run whose reviewer started and ran a check, and whose BLOCK was recorded by command; its end never reaches the gate. */
async function recorded(t, { harness = {}, by = {}, rest = ['--findings', '1'] } = {}) {
  const b = await reviewed(t, { message: null });
  await b.send('SubagentStart', { ...REVIEWER, ...harness });
  await b.shell('npm test', { ...REVIEWER, ...harness });
  const result = await called(b, recordArgs('BLOCK', ...rest), { ...by, ...harness });
  return { b, result };
}
const closeOn = async (b, harness = {}) => {
  const refused = async () => (await b.shell('llm-orchestrator run close', harness))?.hookSpecificOutput?.permissionDecisionReason ?? null;
  const first = await refused();
  return first && !/review/i.test(first) ? refused() : first;
};
const sealedRun = async (b) => JSON.parse(await readFile(b.sessionFile, 'utf8')).run;

for (const [name, harness] of Object.entries(HARNESSES)) {
  for (const [who, by] of Object.entries(RECORDERS)) {
    for (const [harm, damage] of Object.entries(RECORD_HARMS)) {
      test(`${name}, a BLOCK recorded by ${who}, ${harm}: the close is held, and a recorded verdict is the way out`, async (t) => {
        for (const verdict of ['APPROVE', 'BLOCK']) {
          const { b, result } = await recorded(t, { harness, by });
          assert.equal(result.status, 0, result.stderr);
          await damage(b);
          const held = await closeOn(b, harness);
          assert.match(held ?? 'the close passed', /review record/);
          // The gate puts the run-task file back, so there the BLOCK itself is read again.
          if (harm !== 'the run-task files removed') assert.match(held, LOST);
          const again = await called(b, recordArgs(verdict, ...(verdict === 'BLOCK' ? ['--findings', '1'] : [])), harness);
          assert.equal(again.status, 0, again.stderr);
          const after = await closeOn(b, harness);
          if (verdict === 'BLOCK') {
            assert.match(after ?? 'the close passed', /The last review verdict of this run is BLOCK/);
            assert.doesNotMatch(after, LOST);
          } else if (KEEPS_ENTRIES.has(harm)) assert.match(after ?? 'the close passed', /The APPROVE after the last BLOCK does not count/);
          else assert.equal(after, null);
        }
      });
    }
  }
}

test('the record is read at its call\'s end whatever the line also ran, through a wrapper, and when the harness reports a failure', async (t) => {
  const lines = [[`${RECORD} && npm test`], [`${RECORD} && node scripts/x.mjs`], [`bash -c "${RECORD}"`], [`rtk ${RECORD}`], [`${RECORD} && false`, 'PostToolUseFailure']];
  for (const [command, event] of lines) {
    for (const by of Object.values(RECORDERS)) {
      const b = await reviewed(t, { message: null });
      await b.send('SubagentStart', REVIEWER);
      await b.shell('npm test', REVIEWER);
      assert.equal(b.record('--findings', '1').status, 0);
      await ended(b, command, by, event);
      await HARMS.removed(b);
      assert.match(await closeOn(b) ?? 'the close passed', LOST, command);
    }
  }
});

test('a record that wrote nothing leaves no field: a failed one, one with no run, a dry one, the help, another command', async (t) => {
  const b = await reviewed(t, { message: null });
  const none = async (label) => assert.equal(Object.hasOwn(await sealedRun(b), 'block_read'), false, label);
  assert.notEqual((await called(b, recordArgs('BLOCK', '--findings', 'many'))).status, 0);
  await none('a findings count that is no number');
  await called(b, recordArgs('BLOCK', '--findings', '1', '--help'));
  await none('the help');
  await ended(b, `${RECORD} --dry-run`);
  await none('a call that recorded nothing');
  await ended(b, `echo "${RECORD}"`);
  await none('a quoted command');
  const tasks = (await readdir(b.ledger)).filter((entry) => entry.startsWith('run-task'));
  for (const name of tasks) await rename(join(b.ledger, name), join(b.base, name));
  await called(b, recordArgs('BLOCK', '--findings', '1'));
  await none('no run');
});

test('a BLOCK lifted by a change, a new reviewer and an APPROVE leaves no hold when the file is lost after it', async (t) => {
  for (const harness of Object.values(HARNESSES)) {
    const { b } = await recorded(t, { harness });
    assert.match((await sealedRun(b)).block_read?.block ?? 'no field', /^\d+:BLOCK:1$/);
    await b.edit('src/a.js');
    await b.send('SubagentStart', { ...REVIEWER, agent_id: 'rev2', ...harness });
    await b.shell('npm test', { ...REVIEWER, agent_id: 'rev2', ...harness });
    assert.equal((await called(b, recordArgs('APPROVE'), harness)).status, 0);
    assert.equal(Object.hasOwn(await sealedRun(b), 'block_read'), false);
    await HARMS.removed(b);
    assert.equal(await closeOn(b, harness), null);
  }
});

test('an APPROVE that does not count does not stand in for the BLOCK whose line is cut later', async (t) => {
  const { b } = await recorded(t);
  await called(b, recordArgs('APPROVE'));
  const text = await readFile(file(b), 'utf8');
  await writeFile(file(b), text.split('\n').filter((line) => !line.includes('"verdict":"BLOCK"')).join('\n'));
  assert.match(await closeOn(b) ?? 'the close passed', LOST);
  await called(b, recordArgs('APPROVE'));
  assert.equal(await closeOn(b), null);
});

test('after the loss the run is not replaced: a prompt on another topic, its classification as new, a run start over it', async (t) => {
  for (const harness of Object.values(HARNESSES)) {
    const { b } = await recorded(t, { harness });
    const opened = (await sealedRun(b)).opened_at;
    await HARMS.removed(b);
    await b.prompt('write a poem about winter mountains and snow');
    assert.equal((await sealedRun(b)).rotation_suspect ?? false, false, 'the rotation is not offered');
    b.cli('signal', '--prompt-kind', 'new');
    assert.equal((await sealedRun(b)).opened_at, opened);
    const start = await b.shell('llm-orchestrator run start --type REFACTOR --shards 1', harness);
    assert.match(start?.hookSpecificOutput?.permissionDecisionReason ?? 'the start passed', LOST);
    assert.equal((await sealedRun(b)).opened_at, opened);
  }
});

test('an older minor BLOCK beside a lost newer one is not lifted by the delta check', async (t) => {
  const b = await reviewed(t);
  await b.edit('src/a.js');
  await b.tests();
  assert.equal((await called(b, recordArgs('BLOCK', '--findings', '1'))).status, 0);
  const text = await readFile(file(b), 'utf8');
  await writeFile(file(b), text.split('\n').filter((line) => !line.includes('"kind":"verdict"') || line.includes('"by":"reviewer"')).join('\n'));
  const held = await b.settle(1);
  assert.match(held.refused ?? 'the close passed', LOST);
  assert.match(held.refused, /review record/);
});

test('the fold and the delta check: a lost BLOCK is owed, an older BLOCK stays, a later verdict pays it', () => {
  const verdict = (at, fields) => ({ kind: 'verdict', at, ...fields });
  const old = verdict(10, { verdict: 'BLOCK', findings: 1, worst: 'minor' });
  const seen = (...keys) => ({ blockRead: { block: '20:BLOCK:1', keys: ['20:BLOCK:1', ...keys], skipped: 0 } });
  const lost = reviewState([], [], seen());
  assert.deepEqual([lost.pending, lost.need, lost.why, lost.delivered, lost.hold.lost, lost.hold.ended], [true, 'verdict', 'verdict', false, true, 0]);
  assert.equal(reviewState([verdict(5, { verdict: 'APPROVE' })], [], seen('5:APPROVE:1')).delivered, false);
  assert.equal(reviewState([verdict(30, { verdict: 'APPROVE' })], [], seen()).pending, false);
  assert.equal(reviewState([verdict(5, { verdict: 'APPROVE' })], [], seen()).pending, false, 'recorded after the reading, whatever its time says');
  assert.equal(reviewState([verdict(30, { verdict: 'APPROVE' })], [], seen('30:APPROVE:1')).pending, true, 'read beside the BLOCK, so it pays nothing');
  const state = reviewState([old], [['r', 5], ['c', 15, 15]], { blockRead: { block: '20:BLOCK:1', keys: ['10:BLOCK:1', '20:BLOCK:1'], skipped: 0 } });
  assert.equal(state.open, old);
  const run = { fix_delta: { first: 15, files: ['a'], lines: 1 }, tests_passed: true };
  const read = { findings: [{ id: 't1', status: 'done' }], drift: { count: 0 } };
  assert.equal(deltaCheck(reviewState([old], [['r', 5], ['c', 15, 15]]), run, read).why, null);
  assert.deepEqual(deltaCheck(state, run, read), { why: 'lost', full: false });
  for (const none of [undefined, null, [], ['x', 'y'], [20, 20], 7, {}, { block: 7 }]) assert.deepEqual(reviewState([old], [], { blockRead: none }), reviewState([old], []));
});

test('a state changed or removed past the gate comes back with the field; a state without it validates and folds the same', async (t) => {
  const { $defs } = JSON.parse(await readFile(new URL('../schemas/flow-ledger.schema.json', import.meta.url), 'utf8'));
  for (const harm of [(b) => rm(b.sessionFile), async (b) => {
    const session = JSON.parse(await readFile(b.sessionFile, 'utf8'));
    delete session.run.block_read;
    await writeFile(b.sessionFile, `${JSON.stringify(session)}\n`);
  }]) {
    const { b } = await recorded(t);
    const session = JSON.parse(await readFile(b.sessionFile, 'utf8'));
    assert.deepEqual(session.run.block_read, { block: session.run.block_read.block, keys: [session.run.block_read.block], skipped: 0 });
    assert.equal(typeof session.run.run_task, 'string', 'the run-task id is kept with it');
    assert.deepEqual(validate({ ...$defs.session, $defs }, session), []);
    const { block_read: kept, ...older } = session.run;
    assert.deepEqual(validate({ ...$defs.session, $defs }, { ...session, run: older }), []);
    await harm(b);
    await HARMS.removed(b);
    assert.match(await closeOn(b) ?? 'the close passed', LOST);
    assert.deepEqual((await sealedRun(b)).block_read, kept);
  }
});

test('a light run and an opted-out project: the record\'s end writes nothing and nothing is held', async (t) => {
  const light = await gateBench(t);
  await light.send('UserPromptSubmit', { prompt: 'rename one label' });
  await light.send('PreToolUse', { tool_name: 'Bash', tool_input: { command: 'llm-orchestrator run start --light --type BUG_FIX' } });
  const before = await readFile(light.sessionFile, 'utf8');
  assert.equal(JSON.parse(before).run?.light, true);
  await mkdir(light.ledger, { recursive: true });
  await ended(light, RECORD);
  assert.equal(await readFile(light.sessionFile, 'utf8'), before);
  // The opt-out is there at the session's first event: a later one does not count for the session.
  const off = await gateBench(t);
  await writeFile(join(off.project, '.orchestrator-off'), '');
  await off.send('UserPromptSubmit', { prompt: 'fix the parser' });
  await off.send('PreToolUse', { tool_name: 'Bash', tool_input: { command: 'llm-orchestrator run start --type BUG_FIX --shards 1' } });
  await ended(off, RECORD);
  assert.equal(await closeOn(off), null);
  assert.equal(JSON.parse(await readFile(off.sessionFile, 'utf8').catch(() => 'null'))?.run ?? null, null);
});

// ---- the hold is by the entry read, never by its time: the clock may go back -----------------------------------------------

const cutVerdicts = async (b, test = () => true) => {
  const lines = (await readFile(file(b), 'utf8')).split('\n').filter(Boolean);
  await writeFile(file(b), `${lines.filter((line) => JSON.parse(line).kind !== 'verdict' || !test(JSON.parse(line))).join('\n')}\n`);
};
/** Dates the last recorded verdict one hour ahead, as the clock going back leaves it, and lets the gate read it. */
async function clockBack(b, harness) {
  const lines = (await readFile(file(b), 'utf8')).trim().split('\n');
  const last = JSON.parse(lines.pop());
  await writeFile(file(b), `${[...lines, JSON.stringify({ ...last, at: last.at + 3_600_000 })].join('\n')}\n`);
  assert.notEqual(await closeOn(b, harness), null);
}

for (const [name, harness] of Object.entries(HARNESSES)) {
  test(`${name}, the clock goes back and the BLOCK is lost: BLOCK recorded again, a fix, a new reviewer and its approval close`, async (t) => {
    const { b } = await recorded(t, { harness });
    await clockBack(b, harness);
    await cutVerdicts(b);
    assert.match(await closeOn(b, harness) ?? 'the close passed', LOST);
    await called(b, recordArgs('BLOCK', '--findings', '1'), harness);
    assert.doesNotMatch(await closeOn(b, harness) ?? '', LOST);
    await b.edit('src/a.js');
    await b.send('SubagentStart', { ...REVIEWER, agent_id: 'rev2', ...harness });
    await b.shell('npm test', { ...REVIEWER, agent_id: 'rev2', ...harness });
    await called(b, recordArgs('APPROVE'), harness);
    assert.equal(await closeOn(b, harness), null);
  });

  test(`${name}, the clock goes back and the BLOCK is lost: an approval recorded by command closes`, async (t) => {
    const { b } = await recorded(t, { harness });
    await clockBack(b, harness);
    await cutVerdicts(b);
    assert.match(await closeOn(b, harness) ?? 'the close passed', LOST);
    await called(b, recordArgs('APPROVE'), harness);
    assert.equal(await closeOn(b, harness), null);
  });
}

test('an approval the reviewer\'s BLOCK had set aside does not lift it when only the BLOCK\'s line is cut', () => {
  const verdicts = [{ kind: 'verdict', at: 12, verdict: 'APPROVE' }, { kind: 'verdict', at: 20, verdict: 'BLOCK', by: 'reviewer', agent: 'a', since: 10 }];
  const blockRead = blockReadOf(reviewState(settleVerdicts(verdicts), [], { verdicts }), verdicts, null);
  const left = verdicts.slice(0, 1);
  assert.equal(reviewState(settleVerdicts(left), [], { blockRead, verdicts: left }).hold?.lost, true);
});

test('past its bound the field holds: every line cut, a verdict lifts only from the place after the entries it counted', () => {
  const verdicts = [1, 2, 3, 4].map((at) => ({ kind: 'verdict', at, verdict: 'BLOCK', findings: 1 }));
  const blockRead = blockReadOf(reviewState(verdicts, []), verdicts, null, 2);
  assert.deepEqual(blockRead, { block: '4:BLOCK:1', keys: ['3:BLOCK:1', '4:BLOCK:1'], skipped: 2 });
  const added = [5, 6, 7].map((at) => ({ kind: 'verdict', at, verdict: 'APPROVE' }));
  assert.deepEqual([0, 1, 2, 3].map((n) => Boolean(reviewState(added.slice(0, n), [], { blockRead }).hold?.lost)), [true, true, true, false]);
});

test('property: lost says that the BLOCK read is absent and the last verdict present was read; where two entries cannot be told apart it holds', () => {
  let seed = 20261223;
  const random = (n) => {
    seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff;
    return (seed >>> 8) % n;
  };
  const kept = 2;
  const name = ({ entry }) => `${entry.at}:${entry.verdict}`;
  const tally = { exact: 0, lost: 0, held: 0, lifted: 0 };
  for (let round = 0; round < 3000; round += 1) {
    const all = []; // every entry ever appended, in file order, with its true id (its place here)
    let field = null;
    let oracle = null; // { block, read }: the true ids, as of the last reading the gate took
    const present = () => all.filter((item) => item.present);
    const append = (verdict) => all.push({ id: all.length, present: true, entry: { kind: 'verdict', at: random(4), verdict, ...(verdict === 'BLOCK' ? { findings: 1 } : {}) } });
    const check = () => {
      const items = present();
      const entries = items.map((item) => item.entry);
      const state = reviewState(entries, [], { blockRead: field });
      const lost = Boolean(state.hold?.lost);
      const truth = Boolean(oracle) && !all[oracle.block].present && (items.length === 0 || oracle.read.has(items.at(-1).id));
      const gone = all.filter((item) => !item.present);
      const twins = gone.some((item) => all.some((other) => other !== item && name(other) === name(item)));
      const past = (field?.skipped ?? 0) > 0 && gone.length > 0;
      const history = JSON.stringify({ round, all, field, oracle: oracle && { ...oracle, read: [...oracle.read] } });
      // Another BLOCK of the same time in the file stands in for the one that is gone: the fold reads it as the same BLOCK.
      if (truth && !entries.some((entry) => entry.verdict === 'BLOCK' && entry.at === all[oracle.block].entry.at)) assert.equal(lost, true, `never lifted: ${history}`);
      if (!twins && !past) {
        assert.equal(lost, truth, history);
        tally.exact += 1;
        if (truth) tally.lost += 1;
      } else if (lost && !truth) tally.held += 1;
      return { state, entries, lost, twins, past };
    };
    const read = () => {
      const { state, entries, lost } = check();
      field = blockReadOf(state, entries, field, kept);
      if (lost) return;
      const block = present().findLast((item) => item.entry.verdict === 'BLOCK');
      oracle = field ? { block: block.id, read: new Set(present().map((item) => item.id)) } : null;
    };
    for (let step = 0; step < 10; step += 1) {
      const action = random(6);
      if (action < 2) append(random(2) ? 'BLOCK' : 'APPROVE');
      else if (action < 4) read();
      else if (action === 4) for (const item of all) item.present &&= random(2) === 0;
      else for (const item of all) item.present ||= random(2) === 0;
      check();
    }
    append(random(2) ? 'BLOCK' : 'APPROVE');
    const { lost, twins, past } = check();
    if (!twins && !past) {
      assert.equal(lost, false, 'one verdict appended lifts below the bound');
      tally.lifted += 1;
    }
  }
  assert.ok(tally.exact > 5000 && tally.lost > 200 && tally.held > 50 && tally.lifted > 300, JSON.stringify(tally));
});
