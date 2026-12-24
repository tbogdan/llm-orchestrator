// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// A card is its id plus its scope: a project's card and a global one with the same title share an id. `--scope` of the strategy
// commands that take a card's id, and every record, group and printed command that names a card.
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { firstReceived, noteGate, noteSettled, pendingCards, readDeliveries, requireCard, undelivered } from '../lib/card-delivery.mjs';
import { handleHook } from '../lib/flow-gate.mjs';
import { decideLearning } from '../lib/learning.mjs';
import { LEDGER_DIRECTORY } from '../lib/project-root.mjs';
import { sessionKey, writeRequest } from '../lib/request-file.mjs';
import { sessionFileName } from '../lib/session-signals.mjs';
import { projectScope } from '../lib/strategy-store.mjs';
import { BODY, cardFixture, SEATS, signatureArgs } from './card-fixture.mjs';

const GLOBAL_BODY = `${BODY}- Read the lock table.\n`;

/** A project card and a global one with one id; `both` reads a field of each. */
async function twins(t) {
  const f = await cardFixture(t);
  const id = await f.seat('hypothesis');
  assert.equal(await f.seat('hypothesis', { scope: 'global', body: GLOBAL_BODY }), id, 'setup: the title and the class give the id');
  const both = async (read) => {
    const cards = await f.cards();
    return { project: read(cards.find((card) => card.scope === projectScope(f.project))), global: read(cards.find((card) => card.scope === 'global')) };
  };
  return { f, id, both };
}

/** What each command changes, as a field of the card, and that field before and after. */
const CHANGES = {
  extend: { args: ['--cue', 'A second cue.'], read: (card) => card.revision, from: 1, to: 2 },
  outcome: { args: ['--result', 'pass'], read: (card) => card.helpful, from: 0, to: 1 },
  retire: { args: [], read: (card) => card.status, from: 'provisional', to: 'retired' },
};

for (const [command, { args, read, from, to }] of Object.entries(CHANGES)) {
  for (const [flags, changed] of [[['--scope', 'global'], 'global'], [['--scope', 'project'], 'project'], [[], 'project']]) {
    test(`strategy ${command} ${flags.join(' ') || 'without --scope'} changes the ${changed} card alone`, async (t) => {
      const { f, id, both } = await twins(t);
      const result = f.strategy(command, '--id', id, ...args, ...flags);
      assert.equal(result.status, 0, result.stderr);
      assert.deepEqual(await both(read), { project: from, global: from, [changed]: to });
    });
  }
}

test('strategy show prints the card of the scope it is given', async (t) => {
  const { f, id } = await twins(t);
  const holdsGlobal = (...flags) => f.strategy('show', '--id', id, ...flags).stdout.includes('Read the lock table.');
  assert.deepEqual([holdsGlobal(), holdsGlobal('--scope', 'project'), holdsGlobal('--scope', 'global')], [false, false, true]);
});

test('strategy outcome --result none looks for the card in the scope it is given', async (t) => {
  const f = await cardFixture(t);
  const id = await f.seat('hypothesis');
  f.open();
  const result = f.strategy('outcome', '--id', id, '--result', 'none', '--scope', 'global');
  assert.equal(result.status, 1);
  assert.ok(result.stderr.includes(`no strategy with id ${id}`), result.stderr);
  assert.deepEqual(await f.outcomes(), []);
});

for (const command of ['show', 'extend', 'outcome', 'retire', 'consider']) {
  test(`strategy ${command} refuses a scope that does not exist`, async (t) => {
    const f = await cardFixture(t);
    const id = await f.store(SEATS.hypothesis);
    const before = await f.index();
    const named = command === 'consider' ? ['--task-type', 'FEATURE', '--phase', 'plan', '--card', id] : ['--id', id];
    const result = f.strategy(command, ...named, ...(CHANGES[command]?.args ?? []), '--scope', 'team');
    assert.equal(result.status, 1);
    assert.match(result.stderr, /scope must be project or global/);
    assert.equal(await f.index(), before);
  });
}

// --- one identity: the id and the scope ---

const SIDES = ['project', 'global'];
const SUBSETS = [[], ['project'], ['global'], SIDES];
const named = (sides) => sides.join(' and ') || 'neither';
const flagsOf = (side) => (side === 'global' ? ['--scope', 'global'] : []);
const COMMAND_FLAG = { project: '', global: ' --scope global' };

/** The cards of a fixture as `{ project, global }`, each `{ id, revision, scope }`. `apart`: two titles, so two ids. */
async function pair(t, { apart = false } = {}) {
  const f = await cardFixture(t);
  await f.seat('hypothesis');
  await f.seat('hypothesis', { scope: 'global', body: GLOBAL_BODY, ...(apart ? { title: 'Lock table' } : {}) });
  const cards = await f.cards();
  const card = (side) => cards.find(({ scope }) => (scope === 'global') === (side === 'global'));
  assert.equal(card('project').id === card('global').id, !apart, 'setup');
  f.open();
  return { f, card };
}

/**
 * What the delivery records say of each card, with the cards of `required` asked for and those of `delivered` received.
 * `older`: the requirement of the project's card has no scope, as 1.12.31 wrote it.
 */
async function deliveryAnswers(t, { required, delivered, older, apart }) {
  const { f, card } = await pair(t, { apart });
  const at = Date.now() - 1000;
  await noteGate(f.project, 's1', at);
  for (const side of required) {
    const { scope, ...rest } = card(side);
    await requireCard(f.project, { ...rest, ...(older && side === 'project' ? {} : { scope }), stateRoot: f.state }, at);
  }
  const asked = (await readDeliveries(f.project)).filter(({ kind }) => kind === 'required');
  for (const side of delivered) {
    const uid = asked[required.indexOf(side)]?.uid ?? `no-${side}`;
    await noteSettled(f.project, 'delivered', { uid, id: card(side).id }, at + 200);
  }
  const pending = await pendingCards(f.project, 's1');
  const answers = {};
  for (const side of SIDES) {
    const { id, scope } = card(side);
    answers[side] = {
      undelivered: await undelivered(f.project, { id, scope }),
      pending: pending.some((entry) => entry.id === id && entry.scope === scope),
      received: await firstReceived(f.project, { id, scope }, [{ started: at + 100 }]) !== null,
    };
  }
  return answers;
}

for (const older of [false, true]) {
  test(`a card is its id plus its scope: every state of required and delivered${older ? ', with a requirement that names no scope' : ''}`, async (t) => {
    for (const required of SUBSETS) {
      for (const delivered of SUBSETS) {
        const state = `required: ${named(required)}; delivered: ${named(delivered)}`;
        const open = (side) => required.includes(side) && !delivered.includes(side);
        const expected = Object.fromEntries(SIDES.map((side) => [side, { undelivered: open(side), pending: open(side), received: !open(side) }]));
        assert.deepEqual(await deliveryAnswers(t, { required, delivered, older, apart: true }), expected, `two ids; ${state}`);
        assert.deepEqual(await deliveryAnswers(t, { required, delivered, older, apart: false }), expected, `one id; ${state}`);
      }
    }
  });
}

test('a requirement that names no scope is of the global card when the project has none, and of no card when none is stored', async (t) => {
  const f = await cardFixture(t);
  const id = await f.seat('hypothesis', { scope: 'global' });
  f.open();
  await noteGate(f.project, 's1', Date.now());
  await requireCard(f.project, { id, stateRoot: f.state });
  await requireCard(f.project, { id: 's-0000000000', stateRoot: f.state });
  assert.deepEqual((await pendingCards(f.project, 's1')).map((card) => [card.id, card.scope]), [[id, 'global']]);
  assert.equal(await undelivered(f.project, { id, scope: 'global' }), true);
  for (const scope of ['global', projectScope(f.project)]) assert.equal(await undelivered(f.project, { id: 's-0000000000', scope }), false);
});

/** Both cards dispatched and started by the real commands under a watching gate, and those of `delivered` received. */
async function bothUsed(t, delivered) {
  const f = await cardFixture(t);
  f.open();
  await noteGate(f.project, sessionKey(f.session), Date.now());
  // The project's card goes first at an equal score, so the global one is dispatched before it is there.
  const id = await f.seat('hypothesis', { scope: 'global', body: GLOBAL_BODY });
  await f.send('hypothesis', id);
  assert.equal(await f.seat('hypothesis'), id, 'setup: one id');
  await f.send('hypothesis', id);
  const required = (await readDeliveries(f.project)).filter(({ kind }) => kind === 'required');
  assert.deepEqual(required.map(({ scope }) => scope), ['global', projectScope(f.project)], 'setup: both are required');
  for (const side of delivered) await noteSettled(f.project, 'delivered', required[side === 'global' ? 0 : 1], Date.now());
  const counts = async (field) => {
    const cards = await f.cards();
    return Object.fromEntries(cards.map((card) => [card.scope === 'global' ? 'global' : 'project', card[field]]));
  };
  const outcomes = async () => (await f.rows('card_outcome'))
    .map(({ card, scope, result }) => [card, scope === 'global' ? 'global' : scope === projectScope(f.project) ? 'project' : scope, result]).sort();
  return { f, id, counts, outcomes };
}

const countsOf = (sides) => ({ project: Number(sides.includes('project')), global: Number(sides.includes('global')) });
const NOTE = { project: '', global: ' (global)' };

for (const delivered of SUBSETS) {
  for (const [verdict, worst, field, result, scored] of [
    ['APPROVE', null, 'helpful', 'pass', delivered],
    ['BLOCK', 'major', 'harmful', 'fail', delivered.length === 1 ? delivered : []],
  ]) {
    test(`a card is its id plus its scope: ${verdict} with ${named(delivered)} delivered scores ${named(scored)}`, async (t) => {
      const { f, id, counts, outcomes } = await bothUsed(t, delivered);
      f.verdict(verdict, worst);
      const close = f.close();
      assert.equal(close.status, 0, close.stderr);
      assert.deepEqual(await counts(field), countsOf(scored));
      assert.deepEqual(await counts('uses'), countsOf(scored));
      assert.deepEqual(await outcomes(), scored.map((side) => [id, side, result]).sort());
      for (const side of SIDES) assert.equal(close.stdout.includes(`strategy card ${id}${NOTE[side]}: ${result} recorded`), scored.includes(side), `${side}: ${close.stdout}`);
    });
  }

  test(`a card is its id plus its scope: strategy outcome --result pass with ${named(delivered)} delivered`, async (t) => {
    const { f, id, counts, outcomes } = await bothUsed(t, delivered);
    for (const side of SIDES) {
      const result = f.strategy('outcome', '--id', id, '--scope', side, '--result', 'pass');
      assert.equal(result.status, delivered.includes(side) ? 0 : 1, `${side}: ${result.stderr}`);
      if (!delivered.includes(side)) assert.ok(result.stderr.includes(`strategy show --id ${id}${COMMAND_FLAG[side]} --block`), result.stderr);
    }
    assert.deepEqual(await counts('helpful'), countsOf(delivered));
    assert.deepEqual(await outcomes(), delivered.map((side) => [id, side, 'pass']).sort());
  });
}

for (const [settled, scored] of [['global', 'project'], ['project', 'global']]) {
  for (const result of ['none', 'pass', 'fail']) {
    test(`strategy outcome --result ${result} for the ${settled} card leaves the ${scored} card to the review`, async (t) => {
      const { f, id, counts, outcomes } = await bothUsed(t, SIDES);
      const byHand = f.strategy('outcome', '--id', id, '--scope', settled, '--result', result);
      assert.equal(byHand.status, 0, byHand.stderr);
      f.verdict('APPROVE');
      assert.equal(f.close().status, 0);
      assert.deepEqual(await counts('helpful'), { [settled]: Number(result === 'pass'), [scored]: 1 });
      assert.deepEqual(await outcomes(), [[id, settled, result], [id, scored, 'pass']].sort());
    });
  }
}

// --- strategy add: a revision is a card of the scope it writes to ---

const seatOf = (title) => ({ phase: SEATS.hypothesis.phase, tags: SEATS.hypothesis.tags, title });

for (const side of SIDES) {
  const other = SIDES.find((name) => name !== side);
  test(`strategy add in the ${side} scope is no revision of a ${other} card with the title`, async (t) => {
    const f = await cardFixture(t);
    const own = await f.store({ ...SEATS.hypothesis, scope: side });
    await f.store({ ...SEATS.hypothesis, title: 'Other title', scope: other });
    const refused = await f.add(seatOf('Other title'), ...flagsOf(side));
    assert.equal(refused.status, 1, refused.stdout);
    assert.ok(refused.stderr.includes(`strategy extend --id ${own}${COMMAND_FLAG[side]} --cue`), refused.stderr);
    assert.equal((await f.cards()).length, 2);
    const revised = await f.add({ ...seatOf('Other title'), body: GLOBAL_BODY }, ...flagsOf(other));
    assert.equal(revised.status, 0, revised.stderr);
    assert.deepEqual((await f.cards()).map((card) => [card.scope === 'global' ? 'global' : 'project', card.title, card.revision]).sort(), [[side, 'Lock scope', 1], [other, 'Other title', 2]].sort());
  });

  test(`strategy add stores a ${side} card beside the ${other} card with its title`, async (t) => {
    const f = await cardFixture(t);
    const id = await f.store({ ...SEATS.hypothesis, scope: other });
    const added = await f.add({ ...seatOf('Lock scope'), body: GLOBAL_BODY }, ...flagsOf(side));
    assert.equal(added.status, 0, added.stderr);
    assert.deepEqual((await f.cards()).map((card) => [card.id, card.revision]), [[id, 1], [id, 1]]);
  });
}

// --- printed commands and strategy consider ---

for (const side of SIDES) {
  test(`dispatch names the scope of a ${side} card in the commands it prints`, async (t) => {
    const f = await cardFixture(t);
    const id = await f.seat('hypothesis', { scope: side });
    f.open();
    const { text } = await f.send('hypothesis', id);
    assert.ok(text.includes(`strategy outcome --id ${id}${COMMAND_FLAG[side]} --result none`), text);
  });

  test(`a dispatch without a card names the scope of a near ${side} card`, async (t) => {
    const f = await cardFixture(t);
    const id = await f.seat('hypothesis', { scope: side });
    f.open();
    const { text } = await f.send('reproduce', null, { tags: 'cache,config' });
    assert.ok(text.includes(`${id}${COMMAND_FLAG[side]} "Lock scope"`), text);
    const near = f.strategy('match', '--near', ...['--task-type', 'FEATURE', '--phase', 'plan', '--tags', 'cache']);
    assert.ok(near.stdout.includes(`near: ${id}${COMMAND_FLAG[side]}  `), near.stdout);
  });
}

for (const [flags, chosen] of [[['--scope', 'global'], 'global'], [['--scope', 'project'], 'project'], [[], 'project']]) {
  test(`strategy consider ${flags.join(' ') || 'without --scope'} has the ${chosen} card injected`, async (t) => {
    const { f, id } = await twins(t);
    f.open();
    const considered = f.strategy('consider', '--task-type', 'FEATURE', '--phase', 'plan', '--card', id, ...flags, '--memory-checked');
    assert.equal(considered.status, 0, considered.stderr);
    assert.equal(considered.stdout.includes(`use card ${id} (global)`), chosen === 'global', considered.stdout);
    const brief = f.brief(['--task-type', 'FEATURE', '--phase', 'plan', '--role', 'orchestrator', '--area', 'none', '--complexity', 'CRITICAL']);
    assert.ok(brief.stdout.includes(`--- strategy card ${id} ---`), brief.stdout + brief.stderr);
    assert.equal(brief.stdout.includes('Read the lock table.'), chosen === 'global');
  });
}

test('strategy consider looks for the card in the scope it is given', async (t) => {
  const f = await cardFixture(t);
  const id = await f.seat('hypothesis');
  f.open();
  const result = f.strategy('consider', '--task-type', 'FEATURE', '--phase', 'plan', '--card', id, '--scope', 'global', '--memory-checked');
  assert.equal(result.status, 1);
  assert.ok(result.stderr.includes(`no strategy card with id ${id}`), result.stderr);
  assert.deepEqual(await f.rows('consider'), []);
});

/** The printed plan of a consult about a stored card: `--run` is never given, so no model is called. */
async function advisorBrief(f, id, ...flags) {
  const packet = join(f.project, 'packet.md');
  await writeFile(packet, 'Which lock order fits?\n');
  return f.strategy('advisor', '--packet', packet, '--harness', 'claude', '--existing', id, ...flags);
}

for (const [flags, given] of [[['--scope', 'global'], 'global'], [['--scope', 'project'], 'project'], [[], 'project']]) {
  test(`a card is its id plus its scope: strategy advisor --existing ${flags.join(' ') || 'without --scope'} gives the ${given} card to the advisor`, async (t) => {
    const { f, id } = await twins(t);
    const result = await advisorBrief(f, id, ...flags);
    assert.equal(result.status, 0, result.stderr);
    assert.ok(result.stdout.includes('## Steps'), 'the brief holds a card');
    assert.equal(result.stdout.includes('Read the lock table.'), given === 'global');
  });
}

test('a card is its id plus its scope: strategy advisor --existing looks for the card in the scope it is given', async (t) => {
  const f = await cardFixture(t);
  const id = await f.seat('hypothesis');
  const absent = await advisorBrief(f, id, '--scope', 'global');
  assert.deepEqual([absent.status, absent.stderr.includes(`no strategy with id ${id}`)], [1, true], absent.stderr);
  const unknown = await advisorBrief(f, id, '--scope', 'team');
  assert.equal(unknown.status, 1);
  assert.match(unknown.stderr, /scope must be project or global/);
});

// --- every command that prints a card names its scope ---

const TASK = signatureArgs({ ...SEATS.hypothesis, area: 'none' });
/** A task of another phase with the card's tags: the card is near it and related to it, and not injected. */
const OTHER_PHASE = signatureArgs({ ...SEATS.hypothesis, phase: 'reproduce', area: 'none' });
const PLAN = ['--task-type', 'FEATURE', '--phase', 'plan'];
const PLAN_BRIEF = [...PLAN, '--role', 'orchestrator', '--area', 'none', '--complexity', 'CRITICAL'];
const WRITER = ['--role', SEATS.hypothesis.role];

/**
 * What prints a card. `run(f, id, flags)` is the command (`flags`: the `--scope` of the card, for a command on an id);
 * `text(id, side)` what its text holds; `json(value)` the card in its JSON. `asJson`: the command prints JSON as it is;
 * `learns`: its learning block names the card.
 */
const PRINTERS = {
  match: { run: (f) => f.strategy('match', ...TASK), text: (id, side) => `\n${id}${COMMAND_FLAG[side]}  provisional`, json: ({ match }) => match },
  'match --near, the match': { run: (f) => f.strategy('match', '--near', ...TASK), text: (id, side) => `match: ${id}${COMMAND_FLAG[side]}  provisional`, json: ({ match }) => match },
  'match --near, a near card': { run: (f) => f.strategy('match', '--near', ...OTHER_PHASE), text: (id, side) => `near: ${id}${COMMAND_FLAG[side]}  `, json: ({ near }) => near[0] },
  list: { run: (f) => f.strategy('list'), text: (id, side) => `${id}${COMMAND_FLAG[side]}  provisional`, json: ({ cards }) => cards[0] },
  show: { run: (f, id, flags) => f.strategy('show', '--id', id, ...flags), text: (id, side) => `${id}${COMMAND_FLAG[side]}  provisional` },
  'decide, the injected card': { learns: true, run: (f) => f.strategy('decide', ...TASK), text: (id, side) => `inject: strategy ${id}${NOTE[side]} (provisional`, json: ({ strategy }) => strategy },
  'decide, the related card': { run: (f) => f.strategy('decide', ...OTHER_PHASE), text: (id, side) => `related: ${id}${COMMAND_FLAG[side]} "Lock scope"`, json: ({ related }) => related },
  'dispatch, the injected card': { learns: true, run: (f) => f.brief([...TASK, ...WRITER, '--explain']), text: (id, side) => `strategy ${id}${NOTE[side]} (provisional`, json: ({ strategy }) => strategy },
  'dispatch, the related card': { run: (f) => f.brief([...OTHER_PHASE, '--role', 'test-engineer', '--explain']), text: (id, side) => `related: ${id}${COMMAND_FLAG[side]} "Lock scope"`, json: ({ related }) => related },
  'dispatch, a near card': { run: (f) => f.brief([...OTHER_PHASE, '--role', 'test-engineer']), text: (id, side) => `${id}${COMMAND_FLAG[side]} "Lock scope"`, json: ({ near }) => near[0] },
  'dispatch, the considered card': {
    learns: true, before: (f, id, flags) => f.strategy('consider', ...PLAN, '--card', id, ...flags, '--memory-checked'),
    run: (f) => f.brief([...PLAN_BRIEF, '--explain']), text: (id, side) => `chose card ${id}${NOTE[side]} for FEATURE/plan`, json: ({ strategy }) => strategy,
  },
  consider: { run: (f, id, flags) => f.strategy('consider', ...PLAN, '--card', id, ...flags, '--memory-checked'), text: (id, side) => `use card ${id}${NOTE[side]} for` },
  extend: { asJson: true, run: (f, id, flags) => f.strategy('extend', '--id', id, '--cue', 'A second cue.', ...flags) },
  'outcome none': { asJson: true, run: (f, id, flags) => f.strategy('outcome', '--id', id, '--result', 'none', ...flags) },
  'outcome fail': { asJson: true, run: (f, id, flags) => f.strategy('outcome', '--id', id, '--result', 'fail', ...flags) },
  'outcome fail, a second time': {
    asJson: true, before: (f, id, flags) => f.strategy('outcome', '--id', id, '--result', 'fail', ...flags),
    run: (f, id, flags) => f.strategy('outcome', '--id', id, '--result', 'fail', ...flags),
  },
  retire: { asJson: true, run: (f, id, flags) => f.strategy('retire', '--id', id, ...flags) },
};

const compactOf = (f) => ({ ...f, brief: (args) => f.brief(args.filter((arg) => arg !== '--explain')) });
/** The fixture with the commands of a printer in their JSON form. */
const asJsonOf = (f) => ({ ...f, strategy: (...args) => f.strategy(...args, '--json'), brief: (args) => compactOf(f).brief([...args, '--json']) });

for (const [name, { before, run, text, json, asJson }] of Object.entries(PRINTERS)) {
  for (const side of SIDES) {
    test(`a card is its id plus its scope: ${name} names a ${side} card`, async (t) => {
      const f = await cardFixture(t);
      const id = await f.seat('hypothesis', { scope: side });
      const wanted = { id, scope: side === 'global' ? 'global' : projectScope(f.project) };
      const identity = (card) => card && { id: card.id, scope: card.scope };
      f.open();
      if (before) assert.equal(before(f, id, flagsOf(side)).status, 0, 'setup');
      const printed = run(f, id, flagsOf(side));
      assert.equal(printed.status, 0, printed.stderr);
      if (side === 'project') for (const word of ['--scope global', '(global)']) assert.ok(!printed.stdout.includes(word), `${word}: ${printed.stdout}`);
      if (asJson) return assert.deepEqual(identity(JSON.parse(printed.stdout)), wanted);
      assert.ok(`\n${printed.stdout}`.includes(text(id, side)), printed.stdout);
      if (!json) return undefined;
      const value = run(asJsonOf(f), id, flagsOf(side));
      assert.equal(value.status, 0, value.stderr);
      return assert.deepEqual(identity(json(JSON.parse(value.stdout))), wanted);
    });
  }
}

/** A global card with a project twin of other text, and the global one ahead: the project's has a failure or lies in another class. */
for (const [name, line, run] of [
  ['match', /^(s-\S+)( --scope global)?  provisional/m, (f) => f.strategy('match', ...TASK)],
  ['match --near', /^match: (s-\S+)( --scope global)?  provisional/m, (f) => f.strategy('match', '--near', ...TASK)],
  ['list', /^(s-\S+)( --scope global)?  provisional.* 0-  /m, (f) => f.strategy('list')],
  ['the related line of decide', /^related: (s-\S+)( --scope global)? "/m, (f) => f.strategy('decide', ...OTHER_PHASE)],
  ['the related line of dispatch', /^related: (s-\S+)( --scope global)? "/m, (f) => f.brief([...OTHER_PHASE, '--role', 'test-engineer', '--explain'])],
]) {
  test(`a card is its id plus its scope: what ${name} prints for a global card shows that card, beside a project twin`, async (t) => {
    const { f, id } = await twins(t);
    // The project's card is passed over: a failure puts it behind the global one, and a related card is never a stale one.
    await f.patch(id, name.startsWith('the related') ? { created_at: '2020-01-01T00:00:00.000Z', updated_at: '2020-01-01T00:00:00.000Z', last_used_at: null } : { harmful: 1 });
    const printed = run(f);
    const [, shown, flag] = line.exec(printed.stdout) ?? [];
    assert.equal(shown, id, printed.stdout + printed.stderr);
    const card = f.strategy('show', '--id', shown, ...(flag ?? '').split(' ').filter(Boolean));
    assert.ok(card.stdout.includes('Read the lock table.'), `${flag}: ${card.stdout}`);
  });
}

test('a card is its id plus its scope: dispatch names a near global card beside the related project card of the same id', async (t) => {
  const { f, id } = await twins(t);
  const { stdout } = f.brief([...OTHER_PHASE, '--role', 'test-engineer', '--explain']);
  assert.ok(stdout.includes(`related: ${id} "Lock scope"`), stdout);
  assert.ok(stdout.includes(`near cards, not injected: ${id} --scope global "Lock scope";`), stdout);
});

// --- a refusal names the scope too ---

for (const [command, ...rest] of [['show'], ['extend', '--cue', 'A cue.'], ['outcome', '--result', 'pass'], ['outcome', '--result', 'fail'], ['retire'], ['advisor'], ['consider']]) {
  test(`a card is its id plus its scope: strategy ${[command, ...rest].join(' ')} says where it looked for a card that is not there`, async (t) => {
    const f = await cardFixture(t);
    f.open();
    const id = 's-0000000000';
    const look = (...flags) => (command === 'advisor' ? advisorBrief(f, id, ...flags)
      : f.strategy(command, ...(command === 'consider' ? [...PLAN, '--card', id] : ['--id', id]), ...rest, ...flags));
    const error = `no strategy ${command === 'consider' ? 'card ' : ''}with id ${id}`;
    for (const [flags, where] of [[['--scope', 'global'], ' in the global scope'], [['--scope', 'project'], " in the project's scope"], [[], '']]) {
      const { status, stderr } = await look(...flags);
      assert.equal(status, 1);
      assert.ok(stderr.startsWith(`${error}${where}`) && /^(:|$)/m.test(stderr.slice(`${error}${where}`.length)), stderr);
    }
  });
}

for (const side of SIDES) {
  test(`a card is its id plus its scope: the refusals over a ${side} card name it`, async (t) => {
    const f = await cardFixture(t);
    const id = await f.seat('hypothesis', { scope: side });
    const { revision, scope } = (await f.cards())[0];
    f.open();
    await noteGate(f.project, 's1', Date.now() - 1000);
    await requireCard(f.project, { id, revision, scope, stateRoot: f.state });
    const pass = f.strategy('outcome', '--id', id, '--result', 'pass');
    assert.ok(pass.stderr.includes(`a delivery of strategy card ${id}${NOTE[side]} was required`), pass.stderr);
    const beside = await f.add(seatOf('Other title'));
    assert.ok(beside.stderr.includes(`strategy card ${id}${NOTE[side]} "Lock scope"`), beside.stderr);
    await f.patch(id, { status: 'retired' }, scope);
    const retired = f.strategy('extend', '--id', id, '--cue', 'A cue.');
    assert.ok(retired.stderr.includes(`strategy card ${id}${NOTE[side]} is retired`), retired.stderr);
    await f.patch(id, { status: 'provisional' }, scope);
    await writeFile(join(f.directory(scope), `${id}.r1.md`), `${BODY}\n\`\`\`\nopen\n`);
    const fence = f.strategy('extend', '--id', id, '--cue', 'A cue.');
    assert.ok(fence.stderr.includes(`strategy card ${id}${NOTE[side]} has a code fence`), fence.stderr);
  });

  test(`a card is its id plus its scope: the learning step names a doubtful ${side} card`, () => {
    const match = { id: 's-1', scope: side === 'global' ? 'global' : 'project-1a2b', status: 'provisional', helpful: 0, harmful: 1 };
    const { action, reason } = decideLearning({ phase: 'plan', complexity: 'CRITICAL', match, budget: { frontier: { allowed: true }, exploration: { allowed: false } } });
    assert.equal(action, 'advisor');
    assert.ok(reason.includes(`only stored strategy s-1${NOTE[side]} has 1 failure`), reason);
  });
}

/** A session under the flow gate with an open run: `dispatch` injects a card, `refusal` is the gate's answer to a start without it. */
async function gatedSession(f) {
  let now = Date.now();
  let calls = 0;
  const send = (hook_event_name, extra = {}) => handleHook({
    payload: { hook_event_name, session_id: f.session, cwd: f.project, tool_use_id: `t${calls += 1}`, prompt_id: `p${calls}`, ...extra }, project: f.project, env: {}, home: f.base, now: (now += 1000),
  });
  const tool = (tool_name, tool_input) => send('PreToolUse', { tool_name, tool_input });
  const dispatch = async () => {
    const args = [...TASK, ...WRITER];
    await tool('Bash', { command: `llm-orchestrator dispatch ${args.join(' ')}` });
    const result = f.brief(args);
    assert.equal(result.status, 0, result.stderr);
  };
  await send('UserPromptSubmit');
  await tool('Skill', { skill: 'orchestrate-core' });
  await tool('Bash', { command: 'llm-orchestrator run start --type BUG_FIX --shards 3' });
  const refusal = async () => (await tool('Agent', { subagent_type: 'llm-orchestrator:backend-fixer', prompt: 'fix it' }))?.hookSpecificOutput?.permissionDecisionReason;
  return { dispatch, refusal };
}

test('a card is its id plus its scope: the refused start names each of two cards with one id', async (t) => {
  const { f, id } = await twins(t);
  const { dispatch, refusal } = await gatedSession(f);
  await dispatch();
  await f.patch(id, { harmful: 1 });
  await dispatch();
  const reason = await refusal();
  assert.ok(reason?.includes(`for strategy card ${id}, ${id} (global), and this call's prompt`), String(reason));
});

// --- a retired card is not chosen, and not injected ---

const consider = (f, id, ...flags) => f.strategy('consider', ...PLAN, '--card', id, ...flags, '--memory-checked');

for (const side of SIDES) {
  test(`a card is its id plus its scope: strategy consider refuses a retired ${side} card and records nothing`, async (t) => {
    const f = await cardFixture(t);
    const id = await f.seat('hypothesis', { scope: side });
    f.open();
    assert.equal(consider(f, id).status, 0);
    const before = await f.rows('consider');
    assert.equal(f.strategy('retire', '--id', id).status, 0);
    for (const flags of [[], flagsOf(side)]) {
      const { status, stderr } = consider(f, id, ...flags);
      assert.equal(status, 1);
      assert.ok(stderr.startsWith(`strategy card ${id}${NOTE[side]} is retired: nothing was recorded.`), stderr);
      assert.ok(stderr.includes(`strategy consider ${PLAN.join(' ')} --none --reason "<why>" --memory-checked`), stderr);
      assert.ok(stderr.includes('strategy match --near '), stderr);
      assert.ok(!stderr.includes('--scope global'), stderr);
    }
    assert.deepEqual(await f.rows('consider'), before, 'the earlier decision stands');
  });
}

test('a card is its id plus its scope: strategy consider on a retired project card names the live global twin, and that command works', async (t) => {
  const { f, id } = await twins(t);
  f.open();
  assert.equal(f.strategy('retire', '--id', id).status, 0);
  const refused = consider(f, id);
  assert.equal(refused.status, 1);
  assert.ok(refused.stderr.startsWith(`strategy card ${id} is retired: nothing was recorded.`), refused.stderr);
  assert.deepEqual(await f.rows('consider'), []);
  const command = /strategy (consider [^`]*--scope global --memory-checked)`/.exec(refused.stderr)?.[1];
  assert.ok(command, refused.stderr);
  assert.equal(f.strategy(...command.split(' ')).status, 0);
  assert.deepEqual((await f.rows('consider')).map(({ card, scope }) => ({ card, scope })), [{ card: id, scope: 'global' }]);
  // With both retired, or the project's scope named, there is no such way out.
  assert.ok(!consider(f, id, '--scope', 'project').stderr.includes('--scope global'));
  assert.equal(f.strategy('retire', '--id', id, '--scope', 'global').status, 0);
  assert.ok(!consider(f, id).stderr.includes('--scope global'));
});

for (const side of SIDES) {
  for (const [state, why, lose] of [
    ['retired', 'is retired', (f, id) => f.patch(id, { status: 'retired' }, side === 'global' ? 'global' : undefined)],
    ['gone', 'is not stored', (f, id) => f.patch(id, { id: 's-0000000000', file: 's-0000000000.r1.md' }, side === 'global' ? 'global' : undefined)],
  ]) {
    test(`a card is its id plus its scope: a considered ${side} card that is ${state} by the dispatch is not injected`, async (t) => {
      const f = await cardFixture(t);
      const id = await f.seat('hypothesis', { scope: side });
      f.open();
      assert.equal(consider(f, id).status, 0);
      await lose(f, id);
      const brief = f.brief(PLAN_BRIEF);
      assert.equal(brief.status, 0, brief.stderr);
      assert.ok(!brief.stdout.includes('--- strategy card '), brief.stdout);
      const note = `considered card ${id}${NOTE[side]} ${why}, not injected`;
      assert.ok(brief.stdout.split('\n').includes(`note: ${note}`), brief.stdout);
      const value = JSON.parse(f.brief([...PLAN_BRIEF, '--json']).stdout);
      assert.deepEqual([value.learning.action, value.strategy, value.card_block, value.notes.filter((line) => line === note).length], ['advisor', null, null, 1]);
    });
  }
}

// --- the invariant, over everything a command prints or writes ---

/** Each place that names the card `id` in `text`, a line of JSON or plain text, as `{ scope, place, path }`: `scope` is 'bare' without one, `path` the keys that lead to it in JSON. */
function namesIn(text, id) {
  const inText = (value, path = []) => value.split('\n').flatMap((line) => {
    if (line === `--- strategy card ${id} ---` || line === `--- end strategy card ${id} ---`) return [];
    return line.split(id).slice(1).map((rest) => ({ scope: /^( \(global\)| --scope global(?![\w-]))/.test(rest) ? 'global' : 'bare', place: line.slice(0, 400), path }));
  });
  const isCard = (value) => value === id || (typeof value === 'string' && value.startsWith(`${id}.r`) && value.endsWith('.md')); // the id, or the name of the card's file
  const inValue = (value, path = []) => {
    if (typeof value === 'string') return inText(value, path);
    if (Array.isArray(value)) return value.flatMap((held, index) => inValue(held, [...path, index]));
    if (value === null || typeof value !== 'object') return [];
    return Object.entries(value).flatMap(([key, held]) => {
      const at = [...path, key];
      const keyed = inText(key, at);
      if (!isCard(held)) return [...keyed, ...inValue(held, at)];
      if (value.uid && !value.scope) return keyed; // the settling of a requirement, which holds the scope under the same uid
      return [...keyed, { scope: value.strategy_scope ?? value.scope ?? 'bare', place: `${key} of ${JSON.stringify(value).slice(0, 400)}`, path: at }];
    });
  };
  const parsed = (value) => { try { return JSON.parse(value); } catch { return undefined; } };
  const whole = parsed(text);
  if (whole !== undefined) return inValue(whole);
  return text.split('\n').flatMap((line) => { const value = parsed(line); return value === undefined ? inText(line) : inValue(value); });
}

/** Every file of the project's ledger directory, by path. */
async function ledgerFiles(f) {
  const root = join(f.project, LEDGER_DIRECTORY);
  const files = (await readdir(root, { recursive: true, withFileTypes: true }).catch(() => [])).filter((entry) => entry.isFile());
  return new Map(await Promise.all(files.map(async (entry) => {
    const path = join(entry.parentPath, entry.name);
    return [path, await readFile(path, 'utf8')];
  })));
}

const PASSED_OVER = { project: { status: 'retired' } };
const FAILED = { project: { harmful: 2 }, global: { harmful: 1 } };
const DOUBTFUL = [...TASK, '--complexity', 'CRITICAL'];
const consults = ({ learning }) => assert.equal(learning.action, 'advisor', 'setup: the card is doubtful');
const NEAR_CARDS = { line: /^near cards, not injected: /, list: 'near' };
/** `cards`: what is changed in each card first; `status`: the exit code; `json`: checks the setup on the JSON form; `twin`: the list that holds the project's card too, as its line in text and its key in JSON. */
const WALKED = {
  ...PRINTERS,
  list: { ...PRINTERS.list, twin: { line: /^s-/, list: 'cards' } },
  'decide over a doubtful card': { learns: true, cards: FAILED, run: (f) => f.strategy('decide', ...DOUBTFUL), json: consults },
  'dispatch over a doubtful card': { learns: true, cards: FAILED, twin: NEAR_CARDS, run: (f) => f.brief([...DOUBTFUL, ...WRITER, '--explain']), json: consults },
  'dispatch of the advisor over a doubtful card': { learns: true, cards: FAILED, twin: NEAR_CARDS, run: (f) => f.brief([...DOUBTFUL, '--role', 'advisor', '--explain']), json: ({ learning }) => assert.equal(learning.action, 'normal') },
  'run close': {
    before: async (f, id) => { await f.send('hypothesis', id); f.verdict('APPROVE'); return { status: 0 }; },
    run: (f) => f.close(),
  },
  'outcome pass, refused': {
    status: 1, before: async (f, id) => { await noteGate(f.project, 's1', Date.now()); await f.send('hypothesis', id, { start: false }); return { status: 0 }; },
    run: (f, id, flags) => f.strategy('outcome', '--id', id, '--result', 'pass', ...flags),
  },
  'add, refused over a card': { status: 1, cards: PASSED_OVER, run: (f, id, flags) => f.add(seatOf('Other title'), ...flags) },
  'consider of a retired card': { status: 1, cards: { global: { status: 'retired' } }, run: (f, id, flags) => consider(f, id, ...flags) },
  'extend of a retired card': { status: 1, cards: { global: { status: 'retired' } }, run: (f, id, flags) => f.strategy('extend', '--id', id, '--cue', 'A cue.', ...flags) },
  'a start refused by the gate': {
    run: async (f) => {
      const { dispatch, refusal } = await gatedSession(f);
      await dispatch();
      return { status: 0, stdout: await refusal() ?? '', stderr: '' };
    },
  },
};

for (const [name, { before, run, json, status = 0, cards, twin, learns = false }] of Object.entries(WALKED)) {
  test(`a card is its id plus its scope: every place ${name} prints or records the global card, beside its project twin`, async (t) => {
    const { f, id } = await twins(t);
    // The global card is the one meant: the twin is worse, or retired where a card is only listed as near or related.
    const changes = cards ?? (/near card|related card/.test(name) ? PASSED_OVER : { project: { harmful: 1 } });
    if (changes.project) await f.patch(id, changes.project);
    if (changes.global) await f.patch(id, changes.global, 'global');
    f.open();
    const flags = flagsOf('global');
    if (before) assert.equal((await before(f, id, flags)).status, 0, 'setup');
    for (const [form, commands] of [['text', f], ...(json ? [['short text', compactOf(f)], ['JSON', asJsonOf(f)]] : [])]) {
      const earlier = await ledgerFiles(f);
      const printed = await run(commands, id, flags);
      assert.equal(printed.status, status, printed.stderr);
      if (form === 'JSON') {
        const value = JSON.parse(printed.stdout);
        json(value);
        assert.deepEqual([value.learning?.strategy_id ?? null, value.learning?.strategy_scope ?? null], learns ? [id, 'global'] : [null, null], 'the learning block names the global card, or none');
      }
      const written = [...await ledgerFiles(f)].map(([path, text]) => {
        const old = earlier.get(path) ?? '';
        return [path, text.startsWith(old) ? text.slice(old.length) : text];
      });
      const places = [['stdout', printed.stdout], ['stderr', printed.stderr], ...written].flatMap(([where, text]) => namesIn(text, id).map((place) => ({ where, ...place })));
      // The short brief may leave a card that is not injected to its file and to the longer forms.
      if (form !== 'short text') assert.ok(places.some(({ where }) => where.startsWith('std')) || printed.stdout.includes(`--- strategy card ${id} ---`), `${form}: the card is named\n${printed.stdout}`);
      // Only a list holds the twin as well, once: in text as the plain id, which means the project's card; in JSON as one entry under its own scope.
      const own = !twin ? [] : places.filter(({ where, scope, place, path }) => (form === 'JSON'
        ? where === 'stdout' && path[0] === twin.list && scope === projectScope(f.project)
        : path.length === 0 && twin.line.test(place) && scope === 'bare'));
      assert.ok(new Set(own.map(({ path }, index) => (form === 'JSON' ? path[1] : index))).size <= 1, `${form}: the twin is listed once`);
      assert.deepEqual(places.filter((place) => place.scope !== 'global' && !own.includes(place)), [], `${form}: every place has the global scope beside the id`);
    }
    assert.ok(f.strategy('show', '--id', id, '--scope', 'global').stdout.includes('Read the lock table.'), 'the pair opens the global card');
  });
}

test('a card is its id plus its scope: the short flow, which takes no card, names neither in its learning block', async (t) => {
  const f = await cardFixture(t);
  const id = await f.store({ type: 'FEATURE', phase: 'plan', tags: 'cache,locking', title: 'Lock scope', scope: 'global' });
  const learning = () => JSON.parse(f.brief([...PLAN_BRIEF, '--tags', 'cache,locking', '--json']).stdout).learning;
  assert.deepEqual([learning().strategy_id, learning().strategy_scope], [id, 'global'], 'setup: the full flow injects the card');
  await writeRequest(f.project, f.session, ['Add a small helper.']);
  await mkdir(join(f.project, LEDGER_DIRECTORY, 'sessions'), { recursive: true });
  await writeFile(join(f.project, LEDGER_DIRECTORY, 'sessions', sessionFileName(f.session)), JSON.stringify({ session: f.session, run: { task_type: 'FEATURE', inferred: 'SIMPLE', opened_at: '2026-12-04T10:00:00Z' } }));
  const short = learning();
  assert.equal(short.action, 'normal');
  assert.deepEqual(['strategy_id', 'strategy_scope', 'strategy_status'].filter((field) => field in short), []);
});
