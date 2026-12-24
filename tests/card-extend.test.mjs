// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// A lesson extends the card that is there. `strategy extend --id ID` adds list items to When (`--cue`), Steps (`--action`),
// Traps (`--trap`) and Verify (`--check`); `strategy add` with a new title is refused beside a card close to it, unless
// `--distinct` is given. An extension is a new revision that keeps what the card has earned, and it settles the card that a
// consult owes the gate exactly as `strategy add` does.
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { access, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { readAdvisorEvents } from '../lib/advisor.mjs';
import { decide, denialFor, emptySession, normalizePayload } from '../lib/flow-gate.mjs';
import { projectScope, recordOutcome, retireStrategy, validateCard } from '../lib/strategy-store.mjs';
import { skippableIds } from '../lib/tool-use.mjs';
import { bin } from './dispatch-fixture.mjs';
import { BODY, cardFixture } from './card-fixture.mjs';

const accepted = (result) => assert.equal(result.status, 0, result.stderr);
const headings = (body) => body.split('\n').filter((line) => line.startsWith('## ')).map((line) => line.slice(3).trim());
/** The filled lines of one section. */
function section(body, name) {
  const lines = body.split('\n');
  const start = lines.indexOf(`## ${name}`);
  assert.notEqual(start, -1, `no section ${name}:\n${body}`);
  const end = lines.findIndex((line, index) => index > start && line.startsWith('## '));
  return lines.slice(start + 1, end === -1 ? undefined : end).filter((line) => line.trim());
}
/** The text of each list item of one section, without its marker. */
const items = (body, name) => section(body, name).map((line) => /^\s*(?:[-*]|\d+[.)])\s+(.*)$/.exec(line)?.[1] ?? null);

async function stored(t, extra) {
  const f = await cardFixture(t);
  const id = await f.seat('hypothesis', extra);
  return { f, id, extend: (...flags) => f.strategy('extend', '--id', id, ...flags) };
}
const outcomes = async (f, id, ...results) => {
  for (const result of results) await recordOutcome({ stateRoot: f.state, project: f.project, id, result });
};

// --- strategy extend: the text ---

for (const [flag, name] of [['--cue', 'When'], ['--action', 'Steps'], ['--check', 'Verify']]) {
  test(`strategy extend ${flag} adds one list item at the end of ${name}`, async (t) => {
    const { f, id, extend } = await stored(t);
    accepted(extend(flag, 'A new lesson for the next task.'));
    const { body } = await f.card(id);
    assert.deepEqual(items(body, name), [...items(BODY, name), 'A new lesson for the next task.']);
    for (const other of headings(BODY).filter((heading) => heading !== name)) assert.deepEqual(section(body, other), section(BODY, other), other);
  });
}

test('strategy extend --trap adds the missing Traps section, and the card stays valid', async (t) => {
  const { f, id, extend } = await stored(t);
  accepted(extend('--trap', 'A retry inside the lock.'));
  const { body } = await f.card(id);
  assert.deepEqual(items(body, 'Traps'), ['A retry inside the lock.']);
  assert.deepEqual(headings(body).toSorted(), ['Steps', 'Traps', 'Verify', 'When']);
  assert.deepEqual(validateCard(body), []);
});

test('strategy extend takes each flag more than once, in the order given', async (t) => {
  const { f, id, extend } = await stored(t);
  accepted(extend('--action', 'First new step.', '--trap', 'First trap.', '--action', 'Second new step.', '--trap', 'Second trap.'));
  const { body } = await f.card(id);
  assert.deepEqual(items(body, 'Steps').slice(-2), ['First new step.', 'Second new step.']);
  assert.deepEqual(items(body, 'Traps'), ['First trap.', 'Second trap.']);
});

test('strategy extend skips an item that is there and adds the new one', async (t) => {
  const { f, id, extend } = await stored(t);
  accepted(extend('--action', 'TAKE the  lock after the call returns.', '--action', 'Release it in the finally block.'));
  assert.deepEqual(items((await f.card(id)).body, 'Steps'), ['Take the lock after the call returns.', 'Release it in the finally block.']);
});

test('strategy extend adds a text given twice only once', async (t) => {
  const { f, id, extend } = await stored(t);
  accepted(extend('--trap', 'A retry inside the lock.', '--trap', 'a retry  inside the lock.'));
  assert.equal(items((await f.card(id)).body, 'Traps').length, 1);
});

test('strategy extend with nothing new writes nothing', async (t) => {
  const { f, id, extend } = await stored(t);
  const before = { index: await f.index(), files: await readdir(f.directory()) };
  const result = extend('--action', '\uFF34\uFF21\uFF2B\uFF25 the lock  after the call RETURNS.', '--check', ' Run the concurrency test twice. ');
  accepted(result);
  assert.ok(result.stdout.includes(id), result.stdout);
  assert.deepEqual({ index: await f.index(), files: await readdir(f.directory()) }, before);
});

test('a text of more than one line adds no section', async (t) => {
  const { f, id, extend } = await stored(t);
  accepted(extend('--cue', 'A plain cue.'));
  extend('--cue', 'A cue\n## Direction\nwith a heading in it');
  assert.deepEqual(headings((await f.card(id)).body), headings(BODY));
});

test('strategy extend over the size limit writes nothing and points at strategy add', async (t) => {
  const steps = Array.from({ length: 50 }, (_, index) => `${index + 1}. Step number ${index + 1}.`).join('\n');
  const { f, id, extend } = await stored(t, { body: `## When\n- A long card.\n\n## Steps\n${steps}\n\n## Verify\n- Run it.\n` });
  const before = await f.index();
  const result = extend(...['a', 'b', 'c', 'd', 'e'].flatMap((name) => ['--trap', `Trap ${name}.`]));
  assert.equal(result.status, 1);
  assert.match(result.stderr, /strategy add/);
  assert.equal(await f.index(), before);
  assert.equal((await f.card(id)).revision, 1);
});

/** A card whose Steps end with `closing`, extended by one step: the lines from `closing` to the end of the section. */
async function addedBelow(t, closing) {
  const { f, id, extend } = await stored(t, { body: BODY.replace('\n## Verify', `${closing}\n\n## Verify`) });
  accepted(extend('--action', 'Release it in the finally block.'));
  const { body } = await f.card(id);
  return body.slice(body.indexOf('call returns.\n') + 'call returns.\n'.length, body.indexOf('\n\n## Verify'));
}

for (const [what, closing] of [
  ['a closing paragraph', '\nBoth steps belong to one change.'],
  ['a closing paragraph right below the list', 'Both steps belong to one change.'],
  ['a slightly indented closing paragraph', '\n Both steps belong to one change.'],
  ['a code block', '\n```\nlock --release\n```'],
  ['a code block with a list in it', '\n```\n- lock\n```'],
]) {
  test(`an item added after ${what} starts below a blank line`, async (t) => {
    assert.equal(await addedBelow(t, closing), `${closing}\n\n2. Release it in the finally block.`);
  });
}

for (const [what, closing] of [
  ['a wrapped line of the last item', '   It is safe there.'],
  ['a second paragraph of the last item', '\n   It is safe there.'],
  ['a nested item', '   - It is safe there.'],
  ['a code block of the last item', '   ```\n   lock --release\n   ```'],
]) {
  test(`an item added after ${what} stays in the list`, async (t) => {
    assert.equal(await addedBelow(t, closing), `${closing}\n2. Release it in the finally block.`);
  });
}

test('strategy extend folds line breaks, control and format characters of a text to one space', async (t) => {
  const { f, id, extend } = await stored(t);
  accepted(extend('--trap', '\u200B- A\u0085retry\u001B\u0007 inside\u2028the\u202E \u2066lock.\uFEFF'));
  assert.deepEqual(section((await f.card(id)).body, 'Traps'), ['- A retry inside the lock.']);
});

test('strategy extend keeps the joiners some languages write inside words', async (t) => {
  const { f, id, extend } = await stored(t);
  const text = '\u0645\u06CC\u200C\u062E\u0648\u0627\u0647\u0645 \u0915\u094D\u200D\u0937';
  accepted(extend('--trap', text));
  assert.deepEqual(items((await f.card(id)).body, 'Traps'), [text]);
});

test('a text of control and format characters alone is refused', async (t) => {
  const { f, id, extend } = await stored(t);
  assert.equal(extend('--trap', '\u200B\u0007\u202E').status, 1);
  assert.equal((await f.card(id)).revision, 1);
});

// --- strategy extend: the record ---

test('an extension is a new revision with the same id that keeps the counters', async (t) => {
  const { f, id, extend } = await stored(t);
  await outcomes(f, id, 'pass', 'pass', 'fail');
  accepted(extend('--cue', 'A second cue.'));
  const card = await f.card(id);
  assert.equal(card.revision, 2);
  assert.deepEqual(await f.counters(id), { uses: 3, helpful: 2, harmful: 1 });
  assert.equal((await f.cards()).length, 1);
});

test('an extended promoted card is provisional until its next pass promotes it again', async (t) => {
  const { f, id, extend } = await stored(t);
  await outcomes(f, id, 'pass', 'pass', 'pass');
  assert.equal((await f.card(id)).status, 'promoted', 'setup');
  accepted(extend('--cue', 'A second cue.'));
  assert.equal((await f.card(id)).status, 'provisional');
  await outcomes(f, id, 'pass');
  assert.equal((await f.card(id)).status, 'promoted');
});

test('an extension keeps the text and the record it replaces', async (t) => {
  const { f, id, extend } = await stored(t);
  await outcomes(f, id, 'pass');
  const before = await f.index();
  accepted(extend('--cue', 'A second cue.'));
  const [{ history }] = JSON.parse(await f.index()).cards;
  assert.deepEqual(history.map(({ revision, uses, helpful, harmful }) => ({ revision, uses, helpful, harmful })), [{ revision: 1, uses: 1, helpful: 1, harmful: 0 }]);
  assert.equal(await readFile(join(f.directory(), 'index.json.bak'), 'utf8'), before);
  assert.equal(await readFile(join(f.directory(), `${id}.r1.md`), 'utf8'), BODY);
  await access(join(f.directory(), `${id}.r2.md`));
});

test('a retired card is not extended', async (t) => {
  const { f, id, extend } = await stored(t);
  await retireStrategy({ stateRoot: f.state, project: f.project, id });
  const result = extend('--cue', 'A second cue.');
  assert.equal(result.status, 1);
  assert.ok(result.stderr.includes(id) && result.stderr.includes('retired'), result.stderr);
  const card = await f.card(id);
  assert.deepEqual([card.status, card.revision], ['retired', 1]);
});

test('strategy extend names an id that is not stored', async (t) => {
  const { f } = await stored(t);
  const result = f.strategy('extend', '--id', 's-0123456789', '--cue', 'A cue.');
  assert.equal(result.status, 1);
  assert.match(result.stderr, /s-0123456789/);
});

test('strategy extend without a text names the flags that carry one', async (t) => {
  const { extend } = await stored(t);
  const result = extend();
  assert.equal(result.status, 1);
  for (const flag of ['--cue', '--action', '--trap', '--check']) assert.ok(result.stderr.includes(flag), `${flag}: ${result.stderr}`);
});

test('extensions at the same time all land', async (t) => {
  const { f, id } = await stored(t);
  const traps = Array.from({ length: 6 }, (_, index) => `Trap number ${index + 1}.`);
  const env = { ...process.env, HOME: f.base, LLM_ORCHESTRATOR_STATE: f.state, LLM_ORCHESTRATOR_SESSION: f.session };
  await Promise.all(traps.map((trap) => new Promise((done, fail) => {
    const child = spawn(process.execPath, [bin('strategy.mjs'), 'extend', '--id', id, '--trap', trap, '--project', f.project], { cwd: f.project, env, stdio: 'ignore' });
    child.on('error', fail).on('close', done);
  })));
  const card = await f.card(id);
  assert.equal(card.revision, 1 + traps.length);
  assert.deepEqual(items(card.body, 'Traps').toSorted(), traps);
});

test('a card of the global scope is extended where it is', async (t) => {
  const { f, id, extend } = await stored(t, { scope: 'global' });
  accepted(extend('--cue', 'A second cue.'));
  const [card] = await f.cards();
  assert.deepEqual([card.id, card.scope, card.revision], [id, 'global', 2]);
});

// --- strategy add beside a near card ---

const NEW = { phase: 'fix', tags: 'cache,locking', title: 'Another title' };

/** The add was refused for the near card: the message holds its id and both ways on, and nothing is stored. */
async function refusedFor(f, id, result) {
  assert.equal(result.status, 1, result.stdout);
  for (const part of [id, 'strategy extend', '--distinct']) assert.ok(result.stderr.includes(part), `${part}: ${result.stderr}`);
  assert.equal((await f.cards()).length, 1);
}

test('strategy add is refused beside a card of the same type that shares two tags', async (t) => {
  const { f, id } = await stored(t);
  await refusedFor(f, id, await f.add(NEW));
});

test('strategy add is refused beside a card of another type in the same named area that shares two tags', async (t) => {
  const { f, id } = await stored(t, { area: 'api-crud' });
  await refusedFor(f, id, await f.add({ ...NEW, type: 'FEATURE', phase: 'plan', area: 'api-crud' }));
});

test('strategy add --distinct stores a separate card beside a near one', async (t) => {
  const { f, id } = await stored(t);
  const result = await f.add(NEW, '--distinct');
  accepted(result);
  const added = JSON.parse(result.stdout);
  assert.equal(added.created, true);
  assert.deepEqual((await f.cards()).map((card) => card.id).toSorted(), [id, added.id].toSorted());
});

test('strategy add with the same title stays a revision of the card', async (t) => {
  const { f, id } = await stored(t);
  const result = await f.add({ phase: 'hypothesis', tags: 'cache,locking', title: 'lock  SCOPE', body: `${BODY}- Read the lock table.\n` });
  accepted(result);
  const card = JSON.parse(result.stdout);
  assert.deepEqual([card.id, card.revision, card.created], [id, 2, false]);
});

for (const [what, signature] of [
  ['shares one tag', { ...NEW, tags: 'cache,webhook' }],
  ['is of another type with no named area', { ...NEW, type: 'FEATURE', phase: 'plan' }],
]) {
  test(`strategy add stores a card that ${what}`, async (t) => {
    const { f } = await stored(t);
    accepted(await f.add(signature));
    assert.equal((await f.cards()).length, 2);
  });
}

test('a retired near card does not stop strategy add', async (t) => {
  const { f, id } = await stored(t);
  await retireStrategy({ stateRoot: f.state, project: f.project, id });
  accepted(await f.add(NEW));
});

/** Two cards on the same ground, the second stored with --distinct. */
async function pair(t, extra = {}) {
  const { f, id: first } = await stored(t);
  const result = await f.add({ ...NEW, ...extra }, '--distinct');
  accepted(result);
  return { f, first, id: JSON.parse(result.stdout).id };
}

for (const state of ['active', 'retired']) {
  test(`a revision of ${state === 'active' ? 'an active' : 'a retired'} card is stored beside another card on the same ground`, async (t) => {
    const { f, id } = await pair(t);
    if (state === 'retired') await retireStrategy({ stateRoot: f.state, project: f.project, id });
    const result = await f.add({ ...NEW, body: `${BODY}- Read the lock table.\n` });
    accepted(result);
    const card = JSON.parse(result.stdout);
    assert.deepEqual([card.id, card.revision, card.status], [id, 2, 'provisional']);
    assert.equal((await f.cards()).length, 2);
  });
}

test('the advice strategy extend gives at the size limit works beside another card on the same ground', async (t) => {
  const long = BODY.replace('\n## Verify', `${Array.from({ length: 48 }, (_, index) => `${index + 2}. Step number ${index + 2}.\n`).join('')}\n## Verify`);
  const { f, id } = await pair(t, { body: long });
  const refused = f.strategy('extend', '--id', id, ...['a', 'b', 'c', 'd', 'e', 'f'].flatMap((name) => ['--trap', `Trap ${name}.`]));
  assert.equal(refused.status, 1);
  const [, title] = /with strategy add and the same title \("(.*)"\)/.exec(refused.stderr) ?? [];
  assert.equal(title, NEW.title, refused.stderr);
  const result = await f.add({ ...NEW, title, body: `${BODY}- Read the lock table.\n` });
  accepted(result);
  assert.deepEqual([JSON.parse(result.stdout).id, JSON.parse(result.stdout).revision], [id, 2]);
});

const OPEN_FENCE = `${BODY}\n\`\`\`\nnpm test\n`;
const LONG = BODY.replace('\n## Verify', `${Array.from({ length: 48 }, (_, index) => `${index + 2}. Step number ${index + 2}.\n`).join('')}\n## Verify`);
/** What makes `strategy extend` answer "write the card again", by case: the stored body, and a step after it. */
const REWRITES = {
  'a retired card': { retire: true },
  'a card with an open code fence': { body: OPEN_FENCE },
  'a card at the size limit': { body: LONG, traps: ['a', 'b', 'c', 'd', 'e', 'f'] },
};

for (const [name, { body = BODY, retire = false, traps = ['a'] }] of Object.entries(REWRITES)) {
  for (const scope of ['global', undefined]) {
    test(`the advice for ${name} changes the ${scope ?? 'project'} card it speaks of`, async (t) => {
      const f = await cardFixture(t);
      const id = await f.store({ ...NEW, scope });
      const at = { stateRoot: f.state, project: f.project, id };
      const directory = scope ?? projectScope(f.project);
      // Written past the checks of today, as an older version may have left it.
      await writeFile(join(f.directory(directory), `${id}.r1.md`), body);
      if (retire) await retireStrategy(at);
      const refused = f.strategy('extend', '--id', id, ...traps.flatMap((trap) => ['--trap', `Trap ${trap}.`]));
      assert.equal(refused.status, 1);
      const [, flags] = /with strategy add( --scope global)? and the same title/.exec(refused.stderr) ?? assert.fail(refused.stderr);
      assert.equal(flags?.trim(), scope ? '--scope global' : undefined, refused.stderr);
      const result = await f.add({ ...NEW, body: `${BODY}- Read the lock table.\n` }, ...(flags?.trim().split(' ') ?? []));
      accepted(result);
      const card = JSON.parse(result.stdout);
      assert.deepEqual([card.id, card.revision, card.scope], [id, 2, directory]);
      assert.equal((await f.cards()).length, 1);
    });
  }
}

test('the advice to extend a covering global card changes that card, not a project card with the same title', async (t) => {
  const f = await cardFixture(t);
  const id = await f.store({ ...NEW, scope: 'global' });
  assert.equal(await f.store({ ...NEW, tags: 'logging,config' }), id, 'setup: the title and the class give the id');
  const refused = await f.add({ ...NEW, title: 'A third title' });
  assert.equal(refused.status, 1);
  const [, advice] = /strategy (extend --id \S+(?: --scope global)?) /.exec(refused.stderr) ?? assert.fail(refused.stderr);
  accepted(f.strategy(...advice.split(' '), '--cue', 'A second cue.'));
  const revisions = Object.fromEntries((await f.cards()).map((card) => [card.scope, card.revision]));
  assert.deepEqual(revisions, { global: 2, [projectScope(f.project)]: 1 });
});

test('the advice to extend a covering project card names no scope', async (t) => {
  const { f } = await stored(t);
  const refused = await f.add(NEW);
  assert.equal(refused.status, 1);
  assert.ok(refused.stderr.includes('strategy extend --id ') && !refused.stderr.includes('--scope'), refused.stderr);
});

// --- the events the gate reads ---

// The events are written only where a run left a ledger (lib/advisor.mjs).
const kinds = async (f) => (await readAdvisorEvents(f.project)).map((event) => event.kind);

test('strategy extend records a card for the gate', async (t) => {
  const { f, extend } = await stored(t);
  f.open();
  accepted(extend('--cue', 'A second cue.'));
  assert.deepEqual(await kinds(f), ['card']);
});

test('a refused strategy extend records that no card was stored', async (t) => {
  const { f } = await stored(t);
  f.open();
  assert.equal(f.strategy('extend', '--id', 's-0123456789', '--cue', 'A cue.').status, 1);
  assert.deepEqual(await kinds(f), ['card_failed']);
});

test('a strategy extend refused for its arguments records that no card was stored', async (t) => {
  const { f, extend } = await stored(t);
  f.open();
  assert.equal(extend('--no-such-flag').status, 1);
  assert.deepEqual(await kinds(f), ['card_failed']);
});

test('a strategy add refused for a near card records that no card was stored', async (t) => {
  const { f } = await stored(t);
  f.open();
  assert.equal((await f.add(NEW)).status, 1);
  assert.deepEqual(await kinds(f), ['card_failed']);
});

// --- the gate's card debt after a consult ---

const T0 = Date.parse('2026-12-02T10:00:00Z');
const hook = (event, extra = {}) => normalizePayload({ hook_event_name: event, session_id: 's1', cwd: '/p', ...extra });
const bash = (command) => hook('PreToolUse', { tool_name: 'Bash', tool_input: { command } });
const started = (id) => hook('SubagentStart', { agent_id: id, agent_type: 'llm-orchestrator:advisor' });
const CLOSE = bash('llm-orchestrator run close');
const EXTEND = bash('llm-orchestrator strategy extend --id s-0123456789 --trap t');
// A CONFIG run whose advisor was consulted: it owes a card.
const CONSULTED = [
  hook('UserPromptSubmit'),
  hook('PreToolUse', { tool_name: 'Skill', tool_input: { skill: 'orchestrate-core' } }),
  bash('llm-orchestrator run start --type CONFIG --shards 1'),
  bash('llm-orchestrator dispatch --task-type CONFIG --area none --phase change --role advisor'),
  hook('PreToolUse', { tool_name: 'Agent', tool_input: { subagent_type: 'llm-orchestrator:advisor', prompt: 'x' } }),
  started('a1'),
];
// The other steps a close can ask for are waived, so only the card is left.
const SKIPS = new Set(skippableIds().filter((id) => !['review', 'delegation', 'strategy'].includes(id)));

/** The gate's answers to a consulted run followed by these events, one second apart. */
function answers(events, flags = {}) {
  let session = emptySession('s1');
  let now = T0;
  return [...CONSULTED, ...events].map((event) => {
    const result = decide(session, { ...event, skips: SKIPS, ...flags }, (now += 1000));
    session = result.session;
    return result.output;
  });
}
const why = (output) => (output?.kind === 'deny' ? output.why : null);
/** A moment between the event at `index` after the consult and the one that follows it. */
const after = (index) => T0 + (CONSULTED.length + index + 1) * 1000 + 500;

test('a consulted run closes after strategy add', () => {
  assert.equal(why(answers([bash('llm-orchestrator strategy add --task-type CONFIG --phase change --tags a,b --title t --file c.md'), CLOSE]).at(-1)), null);
});

test('a consulted run closes after strategy extend', () => {
  assert.equal(why(answers([CLOSE]).at(-1)), 'close_incomplete', 'setup: the card is owed');
  assert.equal(why(answers([EXTEND, CLOSE]).at(-1)), null);
});

test('strategy extend and run close in one command are taken as strategy add is', () => {
  assert.equal(why(answers([bash('llm-orchestrator strategy extend --id s-0123456789 --trap t && llm-orchestrator run close')]).at(-1)), null);
});

test('a rejected strategy extend leaves the card owed, and a later one settles it', () => {
  const failed = { kind: 'card_failed', at: after(0) };
  assert.equal(why(answers([EXTEND, CLOSE]).at(-1)), null, 'control: without the rejection the run closes');
  assert.equal(why(answers([EXTEND, CLOSE], { records: [failed] }).at(-1)), 'close_incomplete');
  assert.equal(why(answers([EXTEND, CLOSE], { records: [failed, { kind: 'card', at: failed.at + 1 }] }).at(-1)), null);
});

test('a second consult after strategy extend owes another card', () => {
  assert.equal(why(answers([EXTEND, CLOSE]).at(-1)), null, 'control: the first consult is settled');
  assert.equal(why(answers([EXTEND, started('a2'), CLOSE]).at(-1)), 'close_incomplete');
});

test('strategy extend --help settles nothing', () => {
  assert.equal(why(answers([bash('llm-orchestrator strategy extend --help'), CLOSE]).at(-1)), 'close_incomplete');
});

test('the refusal of the close names strategy extend beside strategy add', () => {
  const reason = denialFor('cli', 'close_incomplete', answers([CLOSE]).at(-1));
  for (const part of ['cli strategy extend', 'cli strategy add']) assert.ok(reason.includes(part), `${part}: ${reason}`);
});

test('a dispatch that asks for a card names strategy extend', async (t) => {
  const f = await cardFixture(t);
  const result = f.dispatch(['--task-type', 'FEATURE', '--phase', 'plan', '--area', 'none', '--role', 'orchestrator', '--complexity', 'CRITICAL']);
  accepted(result);
  assert.ok(result.stdout.includes('strategy add'), `setup: this dispatch asks for a card\n${result.stdout}`);
  assert.ok(result.stdout.includes('strategy extend'), result.stdout);
});

// --- a global store that cannot be read ---

const BROKEN = {
  'is not valid JSON': (path) => writeFile(path, '{"cards": ['),
  'cannot be opened as a file': (path) => mkdir(path),
};
for (const [state, spoil] of Object.entries(BROKEN)) {
  test(`a global index that ${state} stops no add or extend of a project card, and is named once`, async (t) => {
    const { f, id, extend } = await stored(t);
    await mkdir(f.directory('global'), { recursive: true });
    const path = join(f.directory('global'), 'index.json');
    await spoil(path);
    const named = (result) => result.stderr.split('\n').filter((line) => line.startsWith('note: ') && line.includes(path)).length;

    const extended = extend('--trap', 'The lock outlives the call.');
    accepted(extended);
    assert.equal(named(extended), 1, extended.stderr);
    const added = await f.add({ phase: 'fix', tags: 'docker,ci', title: 'Image build' });
    accepted(added);
    assert.equal(named(added), 1, added.stderr);

    // The checks still run on what can be read.
    const near = await f.add({ phase: 'hypothesis', tags: 'cache,locking', title: 'Lock order' });
    assert.equal(near.status, 1, near.stdout);
    assert.ok(near.stderr.includes(id), near.stderr);

    // What is asked of the global store itself fails, and so does a card that may be in it.
    const global = await f.add({ phase: 'fix', tags: 'logging,config', title: 'Log setup' }, '--scope', 'global');
    assert.equal(global.status, 1, global.stdout);
    const unknown = f.strategy('extend', '--id', 's-0123456789', '--trap', 'x');
    assert.equal(unknown.status, 1, unknown.stdout);
    if (state === 'is not valid JSON') for (const result of [global, unknown]) assert.ok(result.stderr.includes(path), result.stderr);
  });
}

// --- adds at the same moment ---

test('of several near cards added at the same moment one is stored', async (t) => {
  const f = await cardFixture(t);
  const file = join(f.base, 'parallel.md');
  await writeFile(file, BODY);
  const env = { ...process.env, HOME: f.base, LLM_ORCHESTRATOR_STATE: f.state };
  const codes = await Promise.all(Array.from({ length: 6 }, (_, at) => new Promise((done) => {
    spawn(process.execPath, [bin('strategy.mjs'), 'add', '--task-type', 'BUG_FIX', '--phase', 'fix', '--tags', 'cache,locking', '--title', `Lock ${at}`, '--file', file, '--project', f.project], { env, cwd: f.project, stdio: 'ignore' })
      .on('close', done);
  })));
  assert.deepEqual(codes.toSorted(), [0, 1, 1, 1, 1, 1]);
  assert.equal((await f.cards()).length, 1);
});
