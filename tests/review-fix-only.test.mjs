// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// After a BLOCK whose worst finding is minor or nit, the next review looks at the fix, its callers and the tests, not at
// the whole change again. After a blocker or major, and on a first review, the brief and the seat stay the full review's.
// Real `run start`, `review record` and `dispatch --dry-run` in a temp project, and the real gate for the verdicts a
// reviewer's own final message records.
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { classifyPrompt } from '../lib/flow-gate.mjs';
import { fixOnlyReview } from '../lib/review-state.mjs';
import { recordRound, topicKey } from '../lib/signals.mjs';
import { fixture, KEY, linesWith } from './dispatch-fixture.mjs';
import { LIFTED, reviewed } from './fixtures/reviewed-run.mjs';

const ROLE = 'llm-orchestrator:code-reviewer';
/** The one line of the reviewer's brief that narrows the review. The words after it name the callers and the tests. */
const FIX_ONLY = /review brief: fix only/;
const REQUEST = 'fix the checkout total rounding in the cart';
const PHASES = ['review', 're_review'];
const TIERS = ['W', 'S', 'X', 'F'];

const reviewArgs = (type, phase, area) => ['--task-type', type, '--phase', phase, '--role', ROLE, '--area', area, '--score-margin', 'off'];

/** A temp project with an open run; `verdict` records a review verdict by the CLI. */
async function openRun(t, { type = 'FEATURE', blocks = [], request = null } = {}) {
  const f = await fixture(t, { request });
  const started = f.run('llm-orchestrator.mjs', ['run', 'start', '--type', type, '--shards', '2']);
  assert.equal(started.status, 0, `setup: run start: ${started.stderr}`);
  f.verdict = (verdict, worst = null) => {
    const found = worst ? ['--findings', '1', '--worst', worst] : [];
    const done = f.run('llm-orchestrator.mjs', ['review', 'record', '--verdict', verdict, ...found, '--project', f.project]);
    assert.equal(done.status, 0, `setup: ${verdict} ${worst ?? ''}: ${done.stderr}`);
  };
  for (const worst of blocks) f.verdict('BLOCK', worst);
  f.brief = (phase, area = 'none') => {
    const out = f.dispatch(reviewArgs(type, phase, area));
    assert.equal(out.status, 0, out.stderr);
    return out.stdout;
  };
  f.decision = (phase, area = 'none') => {
    const out = f.dispatch(reviewArgs(type, phase, area), { json: true });
    assert.equal(out.status, 0, out.stderr);
    return JSON.parse(out.stdout);
  };
  return f;
}

function assertFixOnly(text, label) {
  const lines = linesWith(text, FIX_ONLY);
  assert.equal(lines.length, 1, `${label}: one line "review brief: fix only" in the review brief:\n${text}`);
  assert.match(lines[0], /callers/, `${label}: the line names the callers of what the fix changed`);
  assert.match(lines[0], /tests/, `${label}: the line names the tests`);
}
const assertFull = (text, label) => assert.equal(linesWith(text, FIX_ONLY).length, 0, `${label}: the full review's brief:\n${text}`);

// ------------------------------------------------------------------ the narrowed brief

for (const worst of ['minor', 'nit']) {
  test(`after a BLOCK whose worst finding is ${worst}, the review brief says to look at the fix, its callers and the tests`, async (t) => {
    const f = await openRun(t, { blocks: [worst] });
    for (const phase of PHASES) assertFixOnly(f.brief(phase), phase);
  });
}

test('after a second minor-only BLOCK the review brief is still for the fix only', async (t) => {
  const f = await openRun(t, { blocks: ['minor', 'minor'] });
  for (const phase of PHASES) assertFixOnly(f.brief(phase), phase);
});

test('a risk-area review owed after a minor-only BLOCK is also briefed on the fix only', async (t) => {
  const f = await openRun(t, { blocks: ['minor'] });
  for (const phase of PHASES) assertFixOnly(f.brief(phase, 'security'), phase);
});

test("a minor-only BLOCK from the reviewer's own final message narrows the next review brief too", async (t) => {
  const b = await reviewed(t);
  await b.edit('src/auth/login.js');
  const out = b.cli('dispatch', ...reviewArgs('BUG_FIX', 'review', 'auth'), '--harness', 'claude', '--dry-run', '--explain', '--project', b.project);
  assert.equal(out.status, 0, out.stderr);
  assertFixOnly(out.stdout, 'review');
});

// ------------------------------------------------------------------ the seat of the narrowed review

for (const type of ['FEATURE', 'BUG_FIX']) {
  test(`${type}: after two minor-only rounds the review seat is not above the first review's, with no step up and no advisor`, async (t) => {
    const first = await openRun(t, { type, request: REQUEST });
    const later = await openRun(t, { type, request: REQUEST });
    later.verdict('BLOCK', 'minor');
    later.verdict('BLOCK', 'minor');
    await later.record(['implementation', 'review', 'implementation', 'review']);
    const rank = ({ dispatch }) => TIERS.indexOf(dispatch.tier) * 10 + Number(dispatch.thinking_level.replace(/\D/g, ''));
    for (const area of ['none', 'security']) {
      const before = first.decision('review', area);
      for (const phase of PHASES) {
        const after = later.decision(phase, area);
        assert.ok(rank(after) <= rank(before), `${phase} ${area}: ${after.dispatch.tier} ${after.dispatch.thinking_level} is above the first review's ${before.dispatch.tier} ${before.dispatch.thinking_level}`);
        assert.equal(after.learning.action, 'normal', `${phase} ${area}: ${after.learning.reason}`);
        assert.equal(linesWith(later.brief(phase, area), /^escalation:/).length, 0, `${phase} ${area}: no escalation`);
      }
    }
  });
}

// ------------------------------------------------------------------ what stays

test('control: a first review is briefed on the whole change', async (t) => {
  const f = await openRun(t);
  for (const phase of PHASES) assertFull(f.brief(phase), phase);
});

for (const blocks of [['major'], ['blocker'], ['minor', 'major']]) {
  test(`control: after BLOCKs ${blocks.join(' then ')} the review brief is the full review's`, async (t) => {
    const f = await openRun(t, { blocks });
    for (const phase of PHASES) assertFull(f.brief(phase), phase);
  });
}

test('control: two verdicts of one round, a major and then a minor, keep the full brief', async (t) => {
  // Two reviewers answer one change and no fix comes between them: the round's worst finding is the major.
  const f = await openRun(t, { blocks: ['major', 'minor'] });
  for (const phase of PHASES) assertFull(f.brief(phase), phase);
});

test('control: an APPROVE recorded after a minor-only BLOCK ends the narrowed brief', async (t) => {
  const f = await openRun(t, { blocks: ['minor'] });
  f.verdict('APPROVE');
  for (const phase of PHASES) assertFull(f.brief(phase), phase);
});

test("control: the reviewer's own major keeps the full brief", async (t) => {
  const b = await reviewed(t, { message: 'rank: major\nfile:line: src/a.js:1 loses data\nverdict: BLOCK' });
  await b.edit('src/a.js');
  const out = b.cli('dispatch', ...reviewArgs('BUG_FIX', 'review', 'none'), '--harness', 'claude', '--dry-run', '--explain', '--project', b.project);
  assert.equal(out.status, 0, out.stderr);
  assertFull(out.stdout, 'review');
});

test('control: after a minor-only BLOCK the brief still says which findings BLOCK', async (t) => {
  const f = await openRun(t, { blocks: ['minor'] });
  assert.equal(linesWith(f.brief('review'), /block criteria:/).length, 1, 'a blocker or major found in the fix round is still a BLOCK');
});

test('control: a risk-area fix after a minor-only BLOCK still needs a new reviewer, then its APPROVE', async (t) => {
  const b = await reviewed(t);
  await b.edit('src/auth/login.js');
  await b.tests();
  const held = await b.settle();
  assert.match(held.refused ?? '', /Independent review/);
  assert.doesNotMatch(held.note ?? '', LIFTED);
  await b.reviewer('rev2', 'All is well.\nverdict: APPROVE');
  const closed = await b.close('llm-orchestrator todo done t1 --evidence "npm test" && llm-orchestrator run close');
  assert.equal(closed.refused, null, closed.refused ?? '');
});

// ------------------------------------------------------------------ a complaint after the review brings the full one back

const MINOR = 'rank: minor\nfile:line: src/a.js:1 a name\nverdict: BLOCK';
const REVIEW = ['dispatch', ...reviewArgs('BUG_FIX', 'review', 'none'), '--harness', 'claude', '--explain'];

/** The run of `reviewed` whose change is a counted round of its topic: a started writer, then a dispatched reviewer. */
async function counted(t, { complainFirst = false } = {}) {
  const b = await reviewed(t, { message: null });
  b.answer = (...more) => {
    const out = b.cli('signal', '--prompt-kind', ...more);
    assert.equal(out.status, 0, `setup: signal ${more.join(' ')}: ${out.stderr}`);
  };
  b.state = async () => JSON.parse(await readFile(b.sessionFile, 'utf8'));
  b.writer = async () => {
    await b.tool('Skill', { skill: 'superpowers:systematic-debugging' });
    await b.shell('llm-orchestrator dispatch --task-type BUG_FIX --area none --phase build --role backend-fixer');
    const call = await b.tool('Agent', { subagent_type: 'llm-orchestrator:backend-fixer', prompt: `Change the file. The user's request is in ${b.requestFile}` });
    assert.equal(call?.hookSpecificOutput?.permissionDecision === 'deny' ? call.hookSpecificOutput.permissionDecisionReason : null, null, 'setup: the writer');
  };
  b.sendReview = () => {
    const out = b.cli(...REVIEW, '--project', b.project);
    assert.equal(out.status, 0, `setup: the review dispatch: ${out.stderr}`);
  };
  b.look = (...more) => {
    const out = b.cli(...REVIEW, '--dry-run', ...more, '--project', b.project);
    assert.equal(out.status, 0, out.stderr);
    return out.stdout;
  };
  await b.writer();
  assert.equal((await b.state()).signals.topics[0].rounds, 1, 'setup: the change is a round of the topic');
  if (complainFirst) b.answer('reopened');
  b.sendReview();
  await b.reviewer('rev1', MINOR);
  return b;
}

test('a complaint after a minor-only BLOCK brings the full brief and the signals back, and the writer that answers it changes nothing', async (t) => {
  const b = await counted(t);
  assertFixOnly(b.look(), 'before the complaint');
  b.answer('reopened');
  assertFull(b.look(), 'after the complaint');
  assert.match(b.look('--json'), /the user reopened this topic/, 'the signals are read');
  await b.writer();
  const [entry] = (await b.state()).signals.topics;
  assert.equal(entry.answered_complaints, entry.complaints, 'setup: the writer answered the complaint');
  assertFull(b.look(), 'after the writer that answers the complaint');
  // The full review that follows covers the complaint: its own small findings narrow the next one again.
  b.sendReview();
  await b.reviewer('rev2', MINOR);
  assertFixOnly(b.look(), 'after the full review');
});

test('a complaint the first review already covered costs no second full review', async (t) => {
  const b = await counted(t, { complainFirst: true });
  assertFixOnly(b.look(), 'the complaint came before the review');
});

test('a complaint between the dispatch of a review and the start of its reviewer is not covered by it', async (t) => {
  const b = await counted(t);
  b.sendReview();
  b.answer('reopened');
  await b.reviewer('rev2', MINOR);
  assertFull(b.look(), 'the brief was written before the complaint');
});

test('a complaint on a run whose change was no counted round brings the full brief back too', async (t) => {
  const b = await reviewed(t);
  const look = () => b.cli(...REVIEW, '--dry-run', '--project', b.project).stdout;
  assertFixOnly(look(), 'before the complaint');
  const said = b.cli('signal', '--prompt-kind', 'reopened');
  assert.equal(said.status, 0, said.stderr);
  assertFull(look(), 'after the complaint');
});

test('--reopen on the review dispatch asks for the full review', async (t) => {
  const f = await openRun(t, { blocks: ['minor'] });
  const out = f.dispatch([...reviewArgs('FEATURE', 'review', 'none'), '--reopen', 'the total is still wrong']);
  assert.equal(out.status, 0, out.stderr);
  assertFull(out.stdout, '--reopen');
});

const OTHER = 'write the release notes of the mobile client';
const hashed = (text) => topicKey({ requestText: text, files: [] }, { key: KEY });

/** A run with a minor-only BLOCK and the session state beside it, as `change` leaves that state. */
async function besideState(t, change) {
  const f = await openRun(t, { blocks: ['minor'], request: REQUEST });
  await f.record(['implementation', 'review']);
  const path = join(f.project, '.orchestrator-run', 'sessions', `${f.session}.json`);
  const { signals } = JSON.parse(await readFile(path, 'utf8'));
  const later = Date.now() + 1000;
  await writeFile(path, JSON.stringify({ signals: change(signals, later) }));
  return f;
}

const STATES = {
  'a complaint on the topic, its time kept': [true, (signals, now) => recordRound(signals, hashed(REQUEST), 'complaint', { now })],
  'a complaint of a state from before its time was kept': [true, (signals) => ({ ...signals, topics: [{ ...signals.topics[0], complaints: 1 }] })],
  'a complaint on a topic of other work': [false, (signals, now) => ({ ...recordRound(signals, hashed(OTHER), 'complaint', { now }), complaints: 1 })],
  'a complaint of an older state that no topic holds': [true, (signals) => ({ ...signals, complaints: 1 })],
  'a complaint that no topic holds, its time kept': [true, (signals, now) => ({ ...signals, complaints: 1, unplaced_complaint_at: now })],
  'a prompt that waits for its kind and reads as a complaint': [true, (signals, now) => ({ ...signals, pending: { topic: signals.topics[0].id, at: now, safety_net: true } })],
  'a prompt that waits for its kind and reads as none': [false, (signals, now) => ({ ...signals, pending: { topic: signals.topics[0].id, at: now, safety_net: false } })],
};
for (const [label, [full, change]] of Object.entries(STATES)) {
  test(`${label}: ${full ? 'the full review' : 'the fix only'}`, async (t) => {
    const f = await besideState(t, change);
    (full ? assertFull : assertFixOnly)(f.brief('review'), label);
  });
}

test('a complaint that lands on no topic, or on a guessed one that is not the open run\'s, leaves its time with the session', () => {
  const fixed = (text) => recordRound({}, hashed(text), 'implementation', { now: 1 });
  const answer = (signals, more = {}) => classifyPrompt({ session: 's', run: { task_type: 'BUG_FIX', topic: hashed(REQUEST) }, signals }, { kind: 'reopened', ...more }, 50).session.signals;
  const other = fixed(OTHER);
  assert.equal(answer({}).unplaced_complaint_at, 50, 'no topic at all');
  assert.equal(answer({ ...other, pending: { topic: 'c'.repeat(12), at: 40, safety_net: false, ledger: true } }).unplaced_complaint_at, 50, "another session's work");
  assert.equal(answer(other).unplaced_complaint_at, 50, 'the latest topic is only a guess');
  assert.equal(answer(other, { topic: other.topics[0].id }).unplaced_complaint_at, undefined, 'the model named the topic');
  const own = answer(fixed(REQUEST));
  assert.equal(own.unplaced_complaint_at, undefined, "the open run's own topic");
  assert.equal(own.topics[0].complained_at, 50);
});

test("a complaint kept only in the row of another session's closed run brings the full review back; a row without one does not", async (t) => {
  for (const [complaints, check] of [[1, assertFull], [0, assertFixOnly]]) {
    const f = await besideState(t, (signals) => signals);
    const now = Date.now();
    const row = { task_id: 't-other', opened_at: new Date(now - 5000).toISOString(), closed_at: new Date(now).toISOString(), session: 'b'.repeat(12), topic: hashed(REQUEST), rounds: 1, complaints };
    await writeFile(join(f.project, '.orchestrator-run', 'history.jsonl'), `${JSON.stringify(row)}\n`);
    check(f.brief('review'), `${complaints} complaints`);
  }
});

test('a session state that cannot be read asks for the full review', async (t) => {
  const f = await besideState(t, (signals) => signals);
  await writeFile(join(f.project, '.orchestrator-run', 'sessions', `${f.session}.json`), '{"signals": ');
  assertFull(f.brief('review'), 'a broken state');
});

test('the fix only is reviewed when every complaint is strictly before the review it relies on, by a known time', () => {
  const review = { kind: 'dispatch', phase: 'review', role: 'code-reviewer', at: 100 };
  const block = { kind: 'verdict', verdict: 'BLOCK', by: 'reviewer', worst: 'minor', since: 200, at: 300 };
  const unknown = { ...block, by: undefined, since: undefined };
  const run = (complaints, entries = [review, block], more = {}) => fixOnlyReview(entries, { phase: 'review', role: 'code-reviewer', complaints, ...more });
  assert.equal(run([]), true);
  assert.equal(run([99]), true, 'before the review');
  for (const at of [100, 150, 250, 400, null, undefined, Number.NaN]) assert.equal(run([at]), false, `a complaint at ${at}`);
  assert.equal(run([99, 400]), false, 'one later complaint is enough');
  assert.equal(run([199], [block]), true, "with no dispatch the reviewer's own start counts");
  assert.equal(run([200], [block]), false);
  assert.equal(run([1], [unknown]), false, 'a review whose start is not known covers no complaint');
  assert.equal(run([], [unknown]), true, 'and with no complaint it needs none');
  const other = { ...review, role: 'db-concurrency-specialist', at: 160 };
  assert.equal(run([150], [review, other, block]), false, 'this role last read the change before the complaint');
  const reopened = { kind: 'dispatch', phase: 'build', role: 'backend-fixer', reopen: true };
  assert.equal(run([], [review, block, { ...reopened, at: 400 }]), false, 'work reopened after the review');
  assert.equal(run([], [review, block, reopened]), false, 'work reopened at a time not known');
  assert.equal(run([], [{ ...reopened, at: 50 }, review, block]), true, 'work reopened before the review');
  assert.equal(run([], undefined, { reopen: true }), false, 'the dispatch itself says --reopen');
});
