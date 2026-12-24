// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// The tags of a strategy card come from one shared list, and a dispatch that injects no card shows the near ones.
//
// Known tags: the vocabulary (`strategy.tag_synonyms` in registries/learning.json) and the tags of the cards the project can
// match. `strategy add` needs `min_tags` known tags, or `--new-tags`. The near cards of a dispatch are only named: at most two,
// each shares a tag, none for a phase that judges the work independently, and none is owed to the agent.
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';

import { readAdvisorEvents } from '../lib/advisor.mjs';
import { loadLearning } from '../lib/budget.mjs';
import { readDeliveries } from '../lib/card-delivery.mjs';
import { addStrategy, normalizeTags, projectScope, retireStrategy } from '../lib/strategy-store.mjs';
import { BODY, cardFixture, signatureArgs } from './card-fixture.mjs';

const { tag_synonyms: VOCABULARY } = loadLearning().strategy;
const GENERAL = ['review', 'gate', 'hook', 'cli', 'parser', 'release', 'git', 'wording', 'cost', 'model-routing'];
const words = (text) => new Set(text.match(/[a-z0-9]+(?:-[a-z0-9]+)*/g) ?? []);
const accepted = (result) => assert.equal(result.status, 0, result.stderr);

/** The add was refused for its tags: the flag that lets a new one in is named, and nothing is stored. */
async function refusedForTags(f, result) {
  assert.equal(result.status, 1, result.stdout);
  assert.match(result.stderr, /--new-tags\b/);
  assert.deepEqual(await f.cards(), []);
}

// --- the vocabulary ---

test('the general terms are in the vocabulary, and no two of them stand for the same tag', () => {
  const known = new Set([...Object.keys(VOCABULARY), ...Object.values(VOCABULARY).flat()]);
  assert.deepEqual(GENERAL.filter((tag) => !known.has(tag)), []);
  assert.equal(normalizeTags(GENERAL).length, GENERAL.length, 'no two of them stand for the same tag');
  assert.deepEqual(normalizeTags(['release']), ['deploy'], 'release stays a synonym of deploy, so the cards stored under it still match');
});

test('each synonym stands for one tag, and no synonym is a tag itself', () => {
  const synonyms = Object.values(VOCABULARY).flat();
  assert.deepEqual(synonyms.filter((name, index) => synonyms.indexOf(name) !== index), []);
  assert.deepEqual(synonyms.filter((name) => Object.hasOwn(VOCABULARY, name)), []);
});

// --- strategy add ---

test('strategy add refuses a card whose tags are all unknown', async (t) => {
  const f = await cardFixture(t);
  await refusedForTags(f, await f.add({ phase: 'fix', tags: 'zeppelin,quokka', title: 'Unknown' }));
});

test('strategy add refuses a card with fewer known tags than the minimum', async (t) => {
  const f = await cardFixture(t);
  await refusedForTags(f, await f.add({ phase: 'fix', tags: 'cache,quokka', title: 'One known' }));
});

test('the refusal lists the closest known tags and not the whole vocabulary', async (t) => {
  const f = await cardFixture(t);
  const result = await f.add({ phase: 'fix', tags: 'paginatoin,validatoin', title: 'Misspelled' });
  assert.equal(result.status, 1, result.stdout);
  const named = words(result.stderr);
  assert.ok(named.has('pagination') && named.has('validation'), result.stderr);
  const listed = Object.keys(VOCABULARY).filter((tag) => named.has(tag));
  assert.ok(listed.length < Object.keys(VOCABULARY).length / 2, `short: ${listed.join(',')}`);
});

test('a refused strategy add is recorded as a card that was not stored', async (t) => {
  const f = await cardFixture(t);
  f.open();
  assert.equal((await f.add({ phase: 'fix', tags: 'zeppelin,quokka', title: 'Unknown' })).status, 1);
  assert.deepEqual((await readAdvisorEvents(f.project)).map((event) => event.kind), ['card_failed']);
});

test('strategy add --new-tags stores a card with unknown tags', async (t) => {
  const f = await cardFixture(t);
  accepted(await f.add({ phase: 'fix', tags: 'zeppelin,quokka', title: 'New domain' }, '--new-tags'));
  assert.deepEqual((await f.cards()).map((card) => card.signature.tags.toSorted()), [['quokka', 'zeppelin']]);
});

test('strategy add --new-tags still needs the minimum number of tags', async (t) => {
  const f = await cardFixture(t);
  const result = await f.add({ phase: 'fix', tags: 'zeppelin', title: 'One tag' }, '--new-tags');
  assert.equal(result.status, 1);
  assert.match(result.stderr, /at least 2 tags/);
});

test('strategy add takes one unknown tag beside enough known ones', async (t) => {
  const f = await cardFixture(t);
  accepted(await f.add({ phase: 'fix', tags: 'cache,locking,quokka', title: 'Two known' }));
});

test('a synonym counts as a known tag', async (t) => {
  const f = await cardFixture(t);
  const [first, second] = Object.values(VOCABULARY).filter((synonyms) => synonyms.length > 0).map((synonyms) => synonyms[0]);
  accepted(await f.add({ phase: 'fix', tags: `${first},${second}`, title: 'Synonyms' }));
});

/** A stored card with tags outside the vocabulary, as one of an older version has them. */
async function legacy(f, scope) {
  const id = await f.store({ type: 'FEATURE', phase: 'plan', tags: 'cache,locking', title: 'Old card', scope });
  await f.patch(id, { signature: { task_type: 'FEATURE', phase: 'plan', area: '*', tags: ['quokka', 'zeppelin'] } }, scope);
  return id;
}

for (const scope of ['project', 'global']) {
  test(`the tags of a stored ${scope} card are known`, async (t) => {
    const f = await cardFixture(t);
    await legacy(f, scope === 'global' ? 'global' : undefined);
    accepted(await f.add({ phase: 'fix', tags: 'zeppelin,quokka', title: 'Same domain' }));
  });
}

test("the tags of another project's card are not known", async (t) => {
  const f = await cardFixture(t);
  const other = join(f.base, 'other');
  await mkdir(join(other, '.git'), { recursive: true });
  await addStrategy({ stateRoot: f.state, project: other, title: 'Elsewhere', body: BODY, signature: { task_type: 'FEATURE', phase: 'plan', area: 'none', tags: ['cache', 'locking'] } });
  const scope = projectScope(other);
  const { id } = JSON.parse(await f.index(scope)).cards[0];
  await f.patch(id, { signature: { task_type: 'FEATURE', phase: 'plan', area: '*', tags: ['quokka', 'zeppelin'] } }, scope);
  await refusedForTags(f, await f.add({ phase: 'fix', tags: 'zeppelin,quokka', title: 'Not here' }));
});

test('the tags of a retired card are not known', async (t) => {
  const f = await cardFixture(t);
  await retireStrategy({ stateRoot: f.state, project: f.project, id: await legacy(f) });
  const result = await f.add({ phase: 'fix', tags: 'zeppelin,quokka', title: 'After it' });
  assert.equal(result.status, 1, result.stdout);
  assert.match(result.stderr, /--new-tags\b/);
});

// --- the near cards of a dispatch ---

const NEAR = { type: 'FEATURE', phase: 'plan', tags: 'cache,webhook', title: 'Near by one tag' };
/** What a real dispatch prints of the stored cards: the lines that hold one of their ids. */
async function shown(f, { type = 'BUG_FIX', phase = 'fix', role = 'backend-fixer', area = 'none', tags = 'cache,query' } = {}) {
  const result = f.brief([...signatureArgs({ type, phase, area, tags }), '--role', role]);
  accepted(result);
  const ids = (await f.cards()).map((card) => card.id);
  return result.stdout.split('\n').filter((line) => ids.some((id) => line.includes(id)));
}

test('a dispatch with no card names a near card in one line, with its title and how to read it', async (t) => {
  const f = await cardFixture(t);
  const id = await f.store(NEAR);
  f.open();
  const lines = await shown(f);
  assert.equal(lines.length, 1);
  for (const part of [id, NEAR.title, 'strategy show']) assert.ok(lines[0].includes(part), `${part}: ${lines[0]}`);
});

test('a dispatch names at most two near cards', async (t) => {
  const f = await cardFixture(t);
  const ids = [];
  for (const [index, tags] of ['cache,webhook', 'cache,queue', 'query,upload'].entries()) ids.push(await f.store({ ...NEAR, tags, title: `Near ${index}` }));
  f.open();
  const text = (await shown(f)).join('\n');
  assert.equal(ids.filter((id) => text.includes(id)).length, 2, text);
});

test('a card that shares only the area is not named', async (t) => {
  const f = await cardFixture(t);
  await f.store({ ...NEAR, area: 'api-crud', tags: 'webhook,queue', title: 'Same area only' });
  const id = await f.store({ ...NEAR, area: 'api-crud' });
  f.open();
  const lines = await shown(f, { area: 'api-crud' });
  assert.equal(lines.length, 1);
  assert.ok(lines[0].includes(id) && !lines[0].includes('Same area only'), lines[0]);
});

test('a dispatch without tags names no near card', async (t) => {
  const f = await cardFixture(t);
  await f.store({ ...NEAR, area: 'api-crud' });
  f.open();
  assert.deepEqual(await shown(f, { tags: null, area: 'api-crud' }), []);
});

for (const [type, phase, role] of [['BUG_FIX', 'review', 'code-reviewer'], ['REFACTOR', 'verification', 'test-engineer']]) {
  test(`a dispatch of ${type}/${phase} names no near card, because that phase judges independently`, async (t) => {
    const f = await cardFixture(t);
    await f.store(NEAR);
    f.open();
    assert.deepEqual(await shown(f, { type, phase, role }), []);
  });
}

test('a dispatch that injects a card names no near card beside it', async (t) => {
  const f = await cardFixture(t);
  const id = await f.seat('hypothesis');
  const near = await f.store(NEAR);
  f.open();
  const { text } = await f.send('hypothesis', id);
  assert.ok(!text.includes(near), text);
});

test('a near card is neither owed to the agent nor recorded as the card of the dispatch', async (t) => {
  const f = await cardFixture(t);
  await f.store(NEAR);
  f.open();
  await shown(f);
  assert.deepEqual((await readDeliveries(f.project)).filter((entry) => entry.kind === 'required'), []);
  assert.equal((await f.rows('dispatch')).at(-1).card ?? null, null);
});
