// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// The title of a strategy card is one line wherever it is printed: `strategy add` folds line breaks, other whitespace and
// control and format characters to one space, and a title stored before that is folded when it is read. The card stays the
// same card: its title as it was given, as it is stored and as it is printed all lead to it.
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { rename } from 'node:fs/promises';
import { join } from 'node:path';

import { classKey } from '../lib/strategy-store.mjs';
import { BODY, cardFixture, signatureArgs } from './card-fixture.mjs';

const RAW = ' Lock\nscope\u2028of\u200B\u001B[2K the\u0085\u202Ecache ';
const FOLDED = 'Lock scope of [2K the cache';
const CARD = { phase: 'hypothesis', tags: 'cache,locking' };
const REWRITTEN = `${BODY}- Read the lock table.\n`;
const accepted = (result) => assert.equal(result.status, 0, result.stderr);

/** The id the package gave a title before titles were folded: the class, and the title with only its whitespace folded. */
const oldId = (title) => `s-${createHash('sha256')
  .update(`${classKey({ task_type: 'BUG_FIX', phase: CARD.phase, area: 'none' })}|${title.normalize('NFKC').toLowerCase().replace(/\s+/gu, ' ').trim()}`)
  .digest('hex').slice(0, 10)}`;

/** A card as an older package stored it: the raw title, and the id that title had. */
async function old(t, title = RAW) {
  const f = await cardFixture(t);
  const id = await f.store({ ...CARD, title: 'Lock scope' });
  const file = `${oldId(title)}.r1.md`;
  await rename(join(f.directory(), `${id}.r1.md`), join(f.directory(), file));
  await f.patch(id, { id: oldId(title), title, file });
  return { f, id: oldId(title) };
}

test('strategy add stores the title as one line', async (t) => {
  const f = await cardFixture(t);
  accepted(await f.add({ ...CARD, title: RAW }));
  assert.equal(JSON.parse(await f.index()).cards[0].title, FOLDED);
});

test('strategy add keeps the joiners some languages write inside words', async (t) => {
  const f = await cardFixture(t);
  const title = '\u0645\u06CC\u200C\u062E\u0648\u0627\u0647\u0645 \u0915\u094D\u200D\u0937';
  accepted(await f.add({ ...CARD, title }));
  assert.equal((await f.cards())[0].title, title);
});

test('a title with nothing to see is refused', async (t) => {
  const f = await cardFixture(t);
  for (const title of ['\u200B\u0007', '\u200D']) assert.equal((await f.add({ ...CARD, title })).status, 1, JSON.stringify(title));
  assert.deepEqual(await f.cards(), []);
});

test('the title as given and as stored lead to one card', async (t) => {
  const f = await cardFixture(t);
  const id = await f.store({ ...CARD, title: RAW });
  assert.equal(await f.store({ ...CARD, title: FOLDED, body: REWRITTEN }), id);
  assert.equal(await f.store({ ...CARD, title: RAW }), id);
  assert.equal((await f.cards()).length, 1);
});

for (const title of ['Lock scope', ' Lock\n scope\u2028of\u00A0the\tcache ', '\uFF2C\uFF4F\uFF43\uFF4B  SCOPE', 'Bloca\u021Bi ce\u0301 \u200Czona']) {
  test(`the id of a title without control or format characters is the one it always had: ${JSON.stringify(title)}`, async (t) => {
    const f = await cardFixture(t);
    assert.equal(await f.store({ ...CARD, title }), oldId(title));
  });
}

for (const [what, title] of [['as it was given', RAW], ['as it is printed', FOLDED]]) {
  test(`a card with an unfolded title takes a revision under its title ${what}`, async (t) => {
    const { f, id } = await old(t);
    const result = await f.add({ ...CARD, title, body: REWRITTEN });
    accepted(result);
    assert.deepEqual([JSON.parse(result.stdout).id, JSON.parse(result.stdout).revision], [id, 2]);
    assert.equal((await f.cards()).length, 1);
  });
}

test('an unfolded title is printed as one line everywhere', async (t) => {
  const { f, id } = await old(t);
  const near = { type: 'BUG_FIX', phase: 'fix', tags: 'cache,webhook' };
  const refused = await f.add({ ...CARD, phase: 'fix', title: 'Another title' });
  assert.equal(refused.status, 1);
  const outputs = {
    list: f.strategy('list'),
    'list --json': f.strategy('list', '--json'),
    show: f.strategy('show', '--id', id),
    'match --near': f.strategy('match', '--near', ...signatureArgs(near)),
    dispatch: f.brief([...signatureArgs({ ...near, area: 'none' }), '--role', 'backend-fixer']),
  };
  for (const result of Object.values(outputs)) accepted(result);
  for (const [what, text] of [...Object.entries(outputs).map(([key, { stdout }]) => [key, stdout]), ['add', refused.stderr]]) {
    const lines = text.split('\n').filter((line) => line.includes(id));
    assert.ok(lines.some((line) => line.includes(FOLDED)), `${what}: ${JSON.stringify(lines)}`);
  }
});
