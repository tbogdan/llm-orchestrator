// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// The outcome of a strategy card is recorded by itself: the dispatch record names the card it injected, and the end of the
// run gives that card the verdict of the first review after it. Everything runs through the real commands in a temp project.
//
// What must record: APPROVE (pass, for each card injected before it), BLOCK with a worst finding of major or above when the
// card is the only one injected before it (fail). What must stay silent: BLOCK below major or without a rank, two cards
// before a BLOCK, no verdict, a dispatch no agent started, a reviewing shard's card, a retired or missing card. What must
// never happen: a second count of one use, or a close that fails because of a card.
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { dropRequirements, noteGate, noteSettled, readDeliveries } from '../lib/card-delivery.mjs';
import { settleCards } from '../lib/card-outcome.mjs';
import { currentRun, noteDecision, noteStart } from '../lib/decisions.mjs';
import { sessionKey } from '../lib/request-file.mjs';
import { recordOutcome, retireStrategy } from '../lib/strategy-store.mjs';
import { BODY, cardFixture, firstLine, SEATS } from './card-fixture.mjs';

const NONE = { uses: 0, helpful: 0, harmful: 0 };
const PASS = { uses: 1, helpful: 1, harmful: 0 };
const FAIL = { uses: 1, helpful: 0, harmful: 1 };
const by = (card, result, who = 'review') => ({ card, result, by: who });
const sorted = (rows) => rows.toSorted((a, b) => a.card.localeCompare(b.card));

/** A run with the card of the hypothesis phase injected and its agent started. */
async function used(t) {
  const f = await cardFixture(t);
  const id = await f.seat('hypothesis');
  f.open();
  await f.send('hypothesis', id);
  return { f, id };
}

function closed(f, env) {
  const result = f.close(env);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(firstLine(result).run, 'close');
  return result;
}

// --- the dispatch record ---

test('the dispatch record names the card it injected', async (t) => {
  const f = await cardFixture(t);
  const id = await f.seat('hypothesis');
  f.open();
  assert.equal((await f.send('hypothesis', id)).row.card, id);
});

test('the dispatch record names no card when none was injected', async (t) => {
  const f = await cardFixture(t);
  await f.seat('hypothesis');
  f.open();
  assert.equal((await f.send('hypothesis', null, { tags: 'query,orm' })).row.card ?? null, null);
});

test('the dispatch record names a card chosen with strategy consider', async (t) => {
  const f = await cardFixture(t);
  const id = await f.store({ phase: 'fix', tags: 'webhook,queue', title: 'Chosen by hand' });
  f.open();
  const chosen = f.strategy('consider', '--task-type', 'FEATURE', '--phase', 'plan', '--card', id);
  assert.equal(chosen.status, 0, chosen.stderr);
  const brief = f.brief(['--task-type', 'FEATURE', '--phase', 'plan', '--area', 'none', '--tags', 'query,orm', '--role', 'orchestrator', '--complexity', 'CRITICAL']);
  assert.ok(brief.stdout.includes(`--- strategy card ${id} ---`), `setup: the chosen card is injected\n${brief.stdout}${brief.stderr}`);
  assert.equal((await f.rows('dispatch')).at(-1).card, id);
});

// --- what the close records ---

test('an APPROVE after the dispatch records a pass at the close', async (t) => {
  const { f, id } = await used(t);
  f.verdict('APPROVE');
  closed(f);
  assert.deepEqual(await f.outcomes(), [by(id, 'pass')]);
  assert.deepEqual(await f.counters(id), PASS);
});

for (const worst of ['major', 'blocker']) {
  test(`a BLOCK with a ${worst} finding records a fail for the only card before it`, async (t) => {
    const { f, id } = await used(t);
    f.verdict('BLOCK', worst);
    closed(f);
    assert.deepEqual(await f.outcomes(), [by(id, 'fail')]);
    assert.deepEqual(await f.counters(id), FAIL);
  });
}

test('one card dispatched twice before a BLOCK is still the only card, and fails once', async (t) => {
  const { f, id } = await used(t);
  await f.send('hypothesis', id);
  f.verdict('BLOCK', 'major');
  closed(f);
  assert.deepEqual(await f.counters(id), FAIL);
});

test('one card dispatched twice before an APPROVE passes once', async (t) => {
  const { f, id } = await used(t);
  await f.send('hypothesis', id);
  f.verdict('APPROVE');
  closed(f);
  assert.deepEqual(await f.counters(id), PASS);
});

test('an APPROVE records a pass for each card injected before it', async (t) => {
  const { f, id } = await used(t);
  const other = await f.seat('reproduce');
  await f.send('reproduce', other);
  f.verdict('APPROVE');
  closed(f);
  assert.deepEqual(sorted(await f.outcomes()), sorted([by(id, 'pass'), by(other, 'pass')]));
});

test('two cards before a BLOCK score nothing', async (t) => {
  const { f, id } = await used(t);
  const other = await f.seat('reproduce');
  await f.send('reproduce', other);
  f.verdict('BLOCK', 'major');
  closed(f);
  assert.deepEqual([await f.counters(id), await f.counters(other)], [NONE, NONE]);
});

test('each card takes the first verdict after its own dispatch', async (t) => {
  const { f, id } = await used(t);
  f.verdict('BLOCK', 'major');
  const other = await f.seat('reproduce');
  await f.send('reproduce', other);
  f.verdict('APPROVE');
  closed(f);
  assert.deepEqual(sorted(await f.outcomes()), sorted([by(id, 'fail'), by(other, 'pass')]));
});

test('a later APPROVE does not replace the first verdict', async (t) => {
  const { f, id } = await used(t);
  f.verdict('BLOCK', 'major');
  f.verdict('APPROVE');
  closed(f);
  assert.deepEqual(await f.counters(id), FAIL);
});

test('a reviewer BLOCK that sets aside a recorded APPROVE is the verdict that counts', async (t) => {
  const { f, id } = await used(t);
  const since = Date.now();
  f.verdict('APPROVE');
  await noteDecision(f.project, { kind: 'verdict', verdict: 'BLOCK', records: 1, findings: 1, worst: 'major', by: 'reviewer', agent: 'reviewer-1', mark: 'end-1', since }, { env: { LLM_ORCHESTRATOR_SESSION: f.session } });
  closed(f);
  assert.deepEqual(await f.counters(id), FAIL);
});

// --- what the close leaves alone ---

for (const worst of ['minor', 'nit', null]) {
  test(`a BLOCK ${worst ? `with a worst finding of ${worst}` : 'that names no rank'} scores nothing`, async (t) => {
    const { f, id } = await used(t);
    f.verdict('BLOCK', worst);
    closed(f);
    assert.deepEqual(await f.counters(id), NONE);
    assert.deepEqual(await f.outcomes(), []);
  });
}

test('a run without a verdict scores nothing', async (t) => {
  const { f, id } = await used(t);
  closed(f);
  assert.deepEqual(await f.counters(id), NONE);
});

test('a verdict given before the card was dispatched does not score it', async (t) => {
  const f = await cardFixture(t);
  const id = await f.seat('hypothesis');
  f.open();
  f.verdict('APPROVE');
  await f.send('hypothesis', id);
  closed(f);
  assert.deepEqual(await f.counters(id), NONE);
});

test('a card whose dispatch no agent started is not scored', async (t) => {
  const f = await cardFixture(t);
  const id = await f.seat('hypothesis');
  f.open();
  await f.send('hypothesis', id, { start: false });
  f.verdict('APPROVE');
  closed(f);
  assert.deepEqual(await f.counters(id), NONE);
});

test('a card no agent started does not stop a BLOCK from failing the card that was used', async (t) => {
  const { f, id } = await used(t);
  await f.send('reproduce', await f.seat('reproduce'), { start: false });
  f.verdict('BLOCK', 'major');
  closed(f);
  assert.deepEqual(await f.counters(id), FAIL);
});

test('a card the gate knows no agent received gets no pass', async (t) => {
  const f = await cardFixture(t);
  const id = await f.seat('hypothesis');
  f.open();
  await noteGate(f.project, sessionKey(f.session), Date.now());
  await f.send('hypothesis', id);
  const byHand = f.strategy('outcome', '--id', id, '--result', 'pass');
  assert.notEqual(byHand.status, 0, 'setup: the command refuses a pass for a card that was not delivered');
  f.verdict('APPROVE');
  closed(f);
  assert.deepEqual(await f.counters(id), NONE);
});

/** A run whose gate watches the deliveries: `deliver` marks that the last card required was received, in a session when one is named. */
async function watched(t) {
  const f = await cardFixture(t);
  f.open();
  await noteGate(f.project, sessionKey(f.session), Date.now());
  const deliver = async (session) => noteSettled(f.project, 'delivered', (await readDeliveries(f.project)).findLast((entry) => entry.kind === 'required'), Date.now(), session);
  return { f, deliver };
}

test('a card the gate knows no agent received gets no fail', async (t) => {
  const { f } = await watched(t);
  const id = await f.seat('hypothesis');
  await f.send('hypothesis', id);
  f.verdict('BLOCK', 'major');
  closed(f);
  assert.deepEqual(await f.counters(id), NONE);
  assert.deepEqual(await f.outcomes(), []);
});

test('a card no agent received does not stop a BLOCK from failing the card that was delivered', async (t) => {
  const { f, deliver } = await watched(t);
  const id = await f.seat('hypothesis');
  const other = await f.seat('reproduce');
  await f.send('hypothesis', id);
  await deliver();
  await f.send('reproduce', other);
  f.verdict('BLOCK', 'major');
  closed(f);
  assert.deepEqual([await f.counters(id), await f.counters(other)], [FAIL, NONE]);
});

// --- a card dispatched more than once in a run ---

for (const [verdict, worst, expected] of [['APPROVE', null, PASS], ['BLOCK', 'major', FAIL]]) {
  test(`a card a worker received is scored by ${verdict} when a later dispatch of it never started`, async (t) => {
    const { f, deliver } = await watched(t);
    const id = await f.seat('hypothesis');
    await f.send('hypothesis', id);
    await deliver();
    await f.send('hypothesis', id, { start: false });
    f.verdict(verdict, worst);
    closed(f);
    assert.deepEqual(await f.counters(id), expected);
  });
}

test('a card a worker received stays in play when a later dispatch of it never started', async (t) => {
  const { f, deliver } = await watched(t);
  const id = await f.seat('hypothesis');
  const other = await f.seat('reproduce');
  await f.send('hypothesis', id);
  await deliver();
  await f.send('reproduce', other);
  await deliver();
  await f.send('hypothesis', id, { start: false });
  f.verdict('BLOCK', 'major');
  closed(f);
  assert.deepEqual([await f.counters(id), await f.counters(other)], [NONE, NONE]);
});

test('a card counts from the first start that received it, not from an earlier one that did not', async (t) => {
  const { f, deliver } = await watched(t);
  const id = await f.seat('hypothesis');
  await f.send('hypothesis', id);
  f.verdict('BLOCK', 'major');
  await f.send('hypothesis', id);
  await deliver();
  f.verdict('APPROVE');
  closed(f);
  assert.deepEqual(await f.counters(id), PASS);
});

test('a delivery in another session does not count for a start of this one', async (t) => {
  const { f, deliver } = await watched(t);
  const id = await f.seat('hypothesis');
  await f.send('hypothesis', id);
  await deliver('another-session');
  f.verdict('APPROVE');
  closed(f);
  assert.deepEqual(await f.counters(id), NONE);
});

test('a delivery in the session of the start counts for it, after one in another session', async (t) => {
  const { f, deliver } = await watched(t);
  const id = await f.seat('hypothesis');
  await f.send('hypothesis', id);
  await deliver('another-session');
  await deliver(f.session);
  f.verdict('APPROVE');
  closed(f);
  assert.deepEqual(await f.counters(id), PASS);
});

test('a card two starts of a run did not receive scores nothing', async (t) => {
  const { f } = await watched(t);
  const id = await f.seat('hypothesis');
  await f.send('hypothesis', id);
  await f.send('hypothesis', id);
  f.verdict('APPROVE');
  closed(f);
  assert.deepEqual(await f.counters(id), NONE);
});

test('strategy outcome takes a pass for a card a worker received, when a later dispatch of it never started', async (t) => {
  const { f, deliver } = await watched(t);
  const id = await f.seat('hypothesis');
  await f.send('hypothesis', id);
  await deliver();
  await f.send('hypothesis', id, { start: false });
  const result = f.strategy('outcome', '--id', id, '--result', 'pass');
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(await f.counters(id), PASS);
});

test('strategy outcome refuses a pass for a new text no worker received, whatever the earlier text reached', async (t) => {
  const { f, deliver } = await watched(t);
  const id = await f.seat('hypothesis');
  await f.send('hypothesis', id);
  await deliver();
  const replaced = await f.add({ ...SEATS.hypothesis, body: `${BODY}- Read the lock table.\n` });
  assert.equal(replaced.status, 0, replaced.stderr);
  await f.send('hypothesis', id, { start: false });
  const result = f.strategy('outcome', '--id', id, '--result', 'pass');
  assert.notEqual(result.status, 0);
  assert.deepEqual(await f.counters(id), NONE);
});

test('strategy outcome takes a pass for a card a worker received before it was extended', async (t) => {
  const { f, deliver } = await watched(t);
  const id = await f.seat('hypothesis');
  await f.send('hypothesis', id);
  await deliver();
  assert.equal(f.strategy('extend', '--id', id, '--cue', 'A second cue.').status, 0);
  await f.send('hypothesis', id, { start: false });
  const result = f.strategy('outcome', '--id', id, '--result', 'pass');
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(await f.counters(id), PASS);
});

test('strategy outcome refuses a pass for a card only an earlier run delivered', async (t) => {
  const { f, deliver } = await watched(t);
  const id = await f.seat('hypothesis');
  await f.send('hypothesis', id);
  await deliver();
  await dropRequirements(f.project, sessionKey(f.session), 'run', Date.now());
  await f.send('hypothesis', id, { start: false });
  const result = f.strategy('outcome', '--id', id, '--result', 'pass');
  assert.notEqual(result.status, 0);
  assert.deepEqual(await f.counters(id), NONE);
});

// --- a review that was under way before the card was in play ---

/** A reviewer's own verdict as the gate records it, with the time its reviewer started. */
const reviewed = (f, verdict, since, worst = null) => noteDecision(f.project, {
  kind: 'verdict', verdict, ...(verdict === 'BLOCK' ? { records: 1, findings: 1, worst } : {}), by: 'reviewer', agent: `reviewer-${since}`, mark: `end-${since}`, since,
}, { session: sessionKey(f.session) });
const startedAt = async (f) => (await f.rows('start')).at(-1).at;

for (const [verdict, worst] of [['APPROVE', null], ['BLOCK', 'major']]) {
  test(`${verdict} of a review that began before the card's worker started does not score the card`, async (t) => {
    const { f, id } = await used(t);
    await reviewed(f, verdict, await startedAt(f) - 1, worst);
    closed(f);
    assert.deepEqual(await f.counters(id), NONE);
  });
}

test("the next review that began after the card's worker started scores the card", async (t) => {
  const { f, id } = await used(t);
  const start = await startedAt(f);
  await reviewed(f, 'APPROVE', start - 1);
  await reviewed(f, 'BLOCK', start + 1, 'blocker');
  closed(f);
  assert.deepEqual(await f.outcomes(), [by(id, 'fail')]);
});

test('a card that started after the deciding review began does not stop it from failing the earlier card', async (t) => {
  const { f, id } = await used(t);
  const since = await startedAt(f);
  const other = await f.seat('reproduce');
  await f.send('reproduce', other);
  assert.ok(await startedAt(f) > since, 'setup: the second worker started later');
  await reviewed(f, 'BLOCK', since, 'major');
  closed(f);
  assert.deepEqual([await f.counters(id), await f.counters(other)], [FAIL, NONE]);
});

// --- a card whose text changed while the run was open ---

const REWRITTEN = `${BODY}- Read the lock table.\n`;
const LOCK_SCOPE = { phase: 'hypothesis', tags: 'cache,locking', title: 'Lock scope' };
const done = (result) => assert.equal(result.status, 0, result.stderr);

test('the dispatch record keeps the revision and the scope of the card', async (t) => {
  const { f } = await used(t);
  const { revision, scope } = (await f.rows('dispatch')).at(-1);
  assert.deepEqual({ revision, scope }, { revision: 1, scope: (await f.cards())[0].scope });
});

for (const [verdict, worst] of [['APPROVE', null], ['BLOCK', 'major']]) {
  test(`${verdict} over the old text of a card is not counted on the text strategy add put in its place`, async (t) => {
    const { f, id } = await used(t);
    done(await f.add({ ...LOCK_SCOPE, body: REWRITTEN }));
    f.verdict(verdict, worst);
    closed(f);
    assert.equal((await f.card(id)).revision, 2, 'setup');
    assert.deepEqual(await f.counters(id), NONE);
    assert.deepEqual(await f.outcomes(), []);
  });
}

test('a text replaced and then extended still takes no result of the old text', async (t) => {
  const { f, id } = await used(t);
  done(await f.add({ ...LOCK_SCOPE, body: REWRITTEN }));
  done(f.strategy('extend', '--id', id, '--trap', 'A retry inside the lock.'));
  f.verdict('APPROVE');
  closed(f);
  assert.deepEqual(await f.counters(id), NONE);
});

test('a card dispatched with its new text takes the result of the run', async (t) => {
  const f = await cardFixture(t);
  const id = await f.seat('hypothesis');
  done(await f.add({ ...LOCK_SCOPE, body: REWRITTEN }));
  f.open();
  await f.send('hypothesis', id);
  f.verdict('APPROVE');
  closed(f);
  assert.deepEqual(await f.counters(id), PASS);
});

test('a card extended while the run was open takes its result', async (t) => {
  const { f, id } = await used(t);
  done(f.strategy('extend', '--id', id, '--trap', 'A retry inside the lock.'));
  f.verdict('APPROVE');
  closed(f);
  assert.deepEqual(await f.counters(id), PASS);
});

test('the same text stored again leaves the result of the run to the card', async (t) => {
  const { f, id } = await used(t);
  done(await f.add(LOCK_SCOPE));
  f.verdict('APPROVE');
  closed(f);
  assert.deepEqual(await f.counters(id), PASS);
});

test('a dispatch record without a revision is counted as before', async (t) => {
  const f = await cardFixture(t);
  const id = await f.seat('hypothesis');
  f.open();
  const session = sessionKey(f.session);
  await noteDecision(f.project, { kind: 'dispatch', id: 'd-old', role: 'backend-fixer', phase: 'hypothesis', card: id, state: f.state }, { session });
  await noteStart(f.project, 'd-old', { session });
  done(await f.add({ ...LOCK_SCOPE, body: REWRITTEN }));
  f.verdict('APPROVE');
  closed(f);
  assert.deepEqual(await f.counters(id), PASS);
});

test('a project card stored under the title of the global card in use takes none of its result', async (t) => {
  const f = await cardFixture(t);
  const id = await f.seat('hypothesis', { scope: 'global' });
  f.open();
  await f.send('hypothesis', id);
  assert.equal(await f.seat('hypothesis', { body: REWRITTEN }), id, 'setup: one id in both scopes');
  f.verdict('APPROVE');
  closed(f);
  const helpful = (await f.cards()).map((card) => [card.scope === 'global', card.helpful]);
  assert.deepEqual(helpful.toSorted(), [[false, 0], [true, 1]]);
});

test("a reviewing shard's card is not scored", async (t) => {
  const f = await cardFixture(t);
  const id = await f.seat('review');
  f.open();
  await f.send('review', id);
  f.verdict('APPROVE');
  closed(f);
  assert.deepEqual(await f.counters(id), NONE);
});

test("a reviewing shard's card does not stop a BLOCK from failing the writer's card", async (t) => {
  const { f, id } = await used(t);
  const reviewers = await f.seat('review');
  await f.send('review', reviewers);
  f.verdict('BLOCK', 'major');
  closed(f);
  assert.deepEqual([await f.counters(id), await f.counters(reviewers)], [FAIL, NONE]);
});

test("another session's verdict does not score this session's card", async (t) => {
  const { f, id } = await used(t);
  // The second session has its own run in the same project and records its verdict there.
  const env = { LLM_ORCHESTRATOR_SESSION: 's2' };
  for (const [name, args] of [['run.mjs', ['start', '--type', 'BUG_FIX', '--shards', '3']], ['review.mjs', ['record', '--verdict', 'APPROVE']]]) {
    const result = f.run(name, args, env);
    assert.equal(result.status, 0, `setup: ${name}: ${result.stderr}`);
  }
  assert.deepEqual((await f.rows('verdict')).map((row) => row.session), [sessionKey('s2')], 'setup: the only verdict is of the other session');
  closed(f);
  assert.deepEqual(await f.counters(id), NONE);
});

test('a card retired during the run is left alone and the other card is still recorded', async (t) => {
  const { f, id } = await used(t);
  const other = await f.seat('reproduce');
  await f.send('reproduce', other);
  await retireStrategy({ stateRoot: f.state, project: f.project, id });
  f.verdict('APPROVE');
  closed(f);
  assert.deepEqual([await f.counters(id), await f.counters(other)], [NONE, PASS]);
});

test('a card that is gone from the store does not stop the other card from being recorded', async (t) => {
  const { f, id } = await used(t);
  const other = await f.seat('reproduce');
  await f.send('reproduce', other);
  const index = JSON.parse(await f.index());
  await writeFile(join(f.directory(), 'index.json'), JSON.stringify({ ...index, cards: index.cards.filter((card) => card.id !== id) }));
  f.verdict('APPROVE');
  closed(f);
  assert.deepEqual(await f.counters(other), PASS);
});

// --- where and when it settles ---

test('a store that cannot be read never blocks the close', async (t) => {
  const { f } = await used(t);
  f.verdict('APPROVE');
  await writeFile(join(f.directory(), 'index.json'), '{ cut off');
  closed(f);
  assert.equal(await currentRun(f.project, { session: sessionKey(f.session) }), null);
});

test('a store that cannot be read never blocks a run start over an open run', async (t) => {
  const { f } = await used(t);
  f.verdict('APPROVE');
  await writeFile(join(f.directory(), 'index.json'), '{ cut off');
  assert.equal(firstLine(f.open()).run, 'start');
});

test('a run start over an open run records the outcome of the run it replaces', async (t) => {
  const { f, id } = await used(t);
  f.verdict('APPROVE');
  f.open();
  assert.deepEqual(await f.counters(id), PASS);
});

test('the next run does not count the use of the last one again', async (t) => {
  const { f, id } = await used(t);
  f.verdict('APPROVE');
  closed(f);
  f.open();
  f.verdict('APPROVE');
  closed(f);
  assert.deepEqual(await f.counters(id), PASS);
});

test('a card used in two runs is recorded once for each', async (t) => {
  const { f, id } = await used(t);
  f.verdict('APPROVE');
  closed(f);
  f.open();
  await f.send('hypothesis', id);
  f.verdict('BLOCK', 'major');
  closed(f);
  assert.deepEqual(await f.counters(id), { uses: 2, helpful: 1, harmful: 1 });
});

test('the close finds the card in the state root the dispatch used', async (t) => {
  const { f, id } = await used(t);
  f.verdict('APPROVE');
  closed(f, { LLM_ORCHESTRATOR_STATE: join(f.base, 'other-state') });
  assert.deepEqual(await f.counters(id), PASS);
});

test('a card of the global scope is recorded too', async (t) => {
  const f = await cardFixture(t);
  const id = await f.seat('hypothesis', { scope: 'global' });
  f.open();
  await f.send('hypothesis', id);
  f.verdict('APPROVE');
  closed(f);
  assert.deepEqual(await f.counters(id), PASS);
});

// --- one outcome for a card in a run, kept with the card itself ---

const outcomeIn = (f, id, run, result = 'pass') => recordOutcome({ stateRoot: f.state, project: f.project, id, result, run });
const runOf = (f) => currentRun(f.project, { session: sessionKey(f.session) });

test('an outcome stored with the card but missing from the run record is not counted again at the close', async (t) => {
  const { f, id } = await used(t);
  f.verdict('APPROVE');
  await outcomeIn(f, id, await runOf(f));
  assert.deepEqual(await f.outcomes(), [], 'setup: the run record is missing');
  closed(f);
  assert.deepEqual(await f.counters(id), PASS);
});

test('the close leaves the key of its run with the card it counted', async (t) => {
  const { f, id } = await used(t);
  f.verdict('APPROVE');
  const run = await runOf(f);
  closed(f);
  assert.deepEqual((await f.card(id)).counted_runs, [run]);
});

test('an outcome given by hand while the run closes is counted once', async (t) => {
  const { f, id } = await used(t);
  f.verdict('APPROVE');
  const run = await runOf(f);
  await Promise.all([outcomeIn(f, id, run), settleCards(f.project, { session: sessionKey(f.session) }), outcomeIn(f, id, run)]);
  assert.deepEqual(await f.counters(id), PASS);
});

test('a second strategy outcome in the same run counts nothing and says so', async (t) => {
  const { f, id } = await used(t);
  assert.equal(f.strategy('outcome', '--id', id, '--result', 'pass').status, 0);
  const second = f.strategy('outcome', '--id', id, '--result', 'fail');
  assert.equal(second.status, 0, second.stderr);
  assert.equal(JSON.parse(second.stdout).counted, false);
  assert.deepEqual(await f.counters(id), PASS);
  assert.deepEqual(await f.outcomes(), [by(id, 'pass', 'command')]);
});

test('outcomes of different runs, and of no run, are each counted', async (t) => {
  const f = await cardFixture(t);
  const id = await f.seat('hypothesis');
  for (const run of ['a', 'b', null, null]) await outcomeIn(f, id, run);
  assert.equal((await f.counters(id)).uses, 4);
});

test('a card rewritten in the run that scored it is not scored again there', async (t) => {
  const f = await cardFixture(t);
  const id = await f.seat('hypothesis');
  await outcomeIn(f, id, 'a');
  assert.equal(await f.seat('hypothesis', { body: `${BODY}- And once more.\n` }), id);
  await outcomeIn(f, id, 'a');
  assert.deepEqual(await f.counters(id), NONE);
});

test('a card keeps only the last runs that scored it', async (t) => {
  const f = await cardFixture(t);
  const id = await f.seat('hypothesis');
  for (let run = 0; run < 30; run += 1) await outcomeIn(f, id, `run-${run}`);
  const { counted_runs: kept, uses } = await f.card(id);
  assert.equal(uses, 30);
  assert.ok(kept.length <= 10, `${kept.length} kept`);
  assert.equal(kept.at(-1), 'run-29');
});

// --- the outcome command ---

for (const [result, counters] of [['pass', PASS], ['fail', FAIL]]) {
  test(`strategy outcome --result ${result} is kept in the run and not counted again at the close`, async (t) => {
    const { f, id } = await used(t);
    const recorded = f.strategy('outcome', '--id', id, '--result', result);
    assert.equal(recorded.status, 0, recorded.stderr);
    f.verdict('APPROVE');
    closed(f);
    assert.deepEqual(await f.counters(id), counters);
    assert.deepEqual(await f.outcomes(), [by(id, result, 'command')]);
  });
}

test('strategy outcome --result none settles the card for the run and moves no counter', async (t) => {
  const { f, id } = await used(t);
  const recorded = f.strategy('outcome', '--id', id, '--result', 'none');
  assert.equal(recorded.status, 0, recorded.stderr);
  f.verdict('BLOCK', 'major');
  closed(f);
  assert.deepEqual(await f.counters(id), NONE);
  assert.deepEqual(await f.outcomes(), [by(id, 'none', 'command')]);
});

test('strategy outcome --result none for an unknown card is refused', async (t) => {
  const f = await cardFixture(t);
  f.open();
  const result = f.strategy('outcome', '--id', 's-0123456789', '--result', 'none');
  assert.equal(result.status, 1);
  assert.match(result.stderr, /s-0123456789/);
  assert.deepEqual(await f.outcomes(), []);
});

test('strategy outcome refuses a result it does not know', async (t) => {
  const f = await cardFixture(t);
  const id = await f.seat('hypothesis');
  assert.equal(f.strategy('outcome', '--id', id, '--result', 'maybe').status, 1);
  assert.deepEqual(await f.counters(id), NONE);
});

test('strategy outcome with no open run moves the counters and writes no run record', async (t) => {
  const f = await cardFixture(t);
  const id = await f.seat('hypothesis');
  const result = f.strategy('outcome', '--id', id, '--result', 'pass');
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(await f.counters(id), PASS);
  assert.deepEqual(await f.outcomes(), []);
});

// --- what the texts say ---

test('the close prints one line with the card and its result, and no correction that is too late', async (t) => {
  const { f, id } = await used(t);
  f.verdict('APPROVE');
  const { stdout } = closed(f);
  const lines = stdout.split('\n').filter((line) => line.includes(id));
  assert.equal(lines.length, 1, stdout);
  assert.match(lines[0], /\bpass\b/);
  assert.ok(!stdout.includes('--result none'), stdout);
});

test('the close names no card when it recorded none', async (t) => {
  const { f, id } = await used(t);
  assert.ok(!closed(f).stdout.includes(id));
});

test('the brief of a dispatch with a card asks only for the outcome none', async (t) => {
  const f = await cardFixture(t);
  const id = await f.seat('hypothesis');
  f.open();
  const { text } = await f.send('hypothesis', id);
  const lines = text.split('\n').filter((line) => line.includes('strategy outcome'));
  assert.equal(lines.length, 1, text);
  assert.match(lines[0], /--result none\b/);
});

test('strategy list sums the cards, the cards with an outcome, the passes and the failures', async (t) => {
  const f = await cardFixture(t);
  const ids = [];
  for (const name of ['hypothesis', 'reproduce', 'review']) ids.push(await f.seat(name));
  ids.push(await f.store({ phase: 'fix', tags: 'query,orm', title: 'Never used' }));
  const results = [['pass', 'pass', 'pass', 'pass'], ['pass', 'pass', 'fail'], ['fail'], []];
  for (const [index, list] of results.entries()) for (const result of list) await recordOutcome({ stateRoot: f.state, project: f.project, id: ids[index], result });
  const listed = f.strategy('list');
  assert.equal(listed.status, 0, listed.stderr);
  const lines = listed.stdout.trim().split('\n');
  for (const id of ids) assert.equal(lines.filter((line) => line.includes(id)).length, 1, id);
  const summary = lines.filter((line) => !ids.some((id) => line.includes(id)));
  assert.equal(summary.length, 1, listed.stdout);
  assert.deepEqual(summary[0].match(/\d+/g)?.map(Number), [4, 3, 6, 2]);
});

test('strategy list --json keeps the list of cards', async (t) => {
  const f = await cardFixture(t);
  const id = await f.seat('hypothesis');
  assert.deepEqual(JSON.parse(f.strategy('list', '--json').stdout).cards.map((card) => card.id), [id]);
});
