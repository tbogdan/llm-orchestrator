// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// A strategy card holds for the next task of its class, so it names no line of a file (`name.ext:123`): the reference is
// stale after the next edit. The rule is for text that is written, with `strategy add` and `strategy extend`; a card stored
// before the rule stays listed, readable and injected.
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { validateCard } from '../lib/strategy-store.mjs';
import { BODY, cardFixture } from './card-fixture.mjs';

const withStep = (text) => BODY.replace('\n## Verify', `2. ${text}\n\n## Verify`);

for (const [what, text] of [
  ['a file name and a line', 'Change store.mjs:123 first.'],
  ['a path and a line', 'Change lib/store/index.ts:7 first.'],
  ['a line and a column', 'Change src/app.py:12:5 first.'],
  ['a range of lines', 'Change store.mjs:120-134 first.'],
  ['a reference in backticks', 'Change `lib/store.mjs:123` first.'],
  ['a reference in brackets', 'Change the lock (store.mjs:123).'],
  ['a file with two dots in its name', 'Change tests/store.test.mjs:88 first.'],
  ['a file name that ends with a bracket', 'Change app/[slug].tsx:12 first.'],
  ['a file name of brackets alone', 'Change `[slug].tsx:12` first.'],
  ['a folder in parentheses', 'Change (group)/page.tsx:4 first.'],
  ['a file name that ends with a parenthesis', 'Change app/page(old).tsx:4 first.'],
  ['a file name in another script', 'Change src/fi\u0219\u0103.ts:4 first.'],
  ['a dotfile', 'Change .env:3 first.'],
  ['a dotfile in a folder', 'Change config/.env:3 first.'],
  ['a dotfile with a long name', 'Change .gitignore:5 first.'],
  ['a dotfile with a hyphen', 'Change .env-local:5 first.'],
  ['a dotfile in backticks', 'Change `.env:3` first.'],
  ['a dotfile in a file address', 'Change file:///srv/app/.env:3 first.'],
  ['a dotfile in bold', 'Change **.env-local:5** first.'],
  ['a dotfile in square brackets', 'Change [.env-local:5] first.'],
  ['a dotfile in emphasis', 'Change _.env-local:5_ first.'],
  ['a dotfile in braces', 'Change {.env-local:5} first.'],
  ['a dotfile in a table', 'Change |.env-local:5| first.'],
  ['a reference in a code fence', 'Run this.\n\n```\nsed -n 1p lib/store.mjs:123\n```'],
]) {
  test(`a card with ${what} is not valid`, () => {
    assert.equal(validateCard(withStep(text)).length, 1);
  });
}

for (const [what, text] of [
  ['a file name without a line', 'Look for the lock in store.mjs or lib/store.mjs.'],
  ['a local address with a port', 'Open http://localhost:3000/health first.'],
  ['a host name with a port in a URL', 'Open https://api.example.com:8443/status first.'],
  ['a numeric address with a port in a URL', 'Open http://127.0.0.1:8080 first.'],
  ['a local address without a scheme', 'Open localhost:3000 first.'],
  ['a numeric address without a scheme', 'Open 127.0.0.1:8080 first.'],
  ['a numeric IPv6 address', 'Open [::1]:3000 or http://[::1]:3000 first.'],
  ['a time alone', 'Run it at 12:30.'],
  ['an ellipsis before a number', 'Wait...then:3 tries.'],
  ['a time', 'Run the job at 10:30 or at 23:59:59.'],
  ['a ratio', 'Keep the 16:9 frame and a contrast of 4.5:1.'],
  ['a file name before a colon', 'Set the key in config.json: 3 retries at most.'],
]) {
  test(`a card with ${what} is valid`, () => {
    assert.deepEqual(validateCard(withStep(text)), []);
  });
}

test('a very long line is checked in well under a second', () => {
  const units = ['a', 'a.', 'a-', 'a.b', '.a', '.a-', '].a', ' .a', 'a:', '://', 'a://', 'file://', '- ', '*.', '_.a-', '[.', '{.a:', '|.a', 'token', 'a@', 'a.b@', '# ', '~/', '/home/'];
  for (const unit of units) {
    const body = withStep(unit.repeat(Math.ceil(100_000 / unit.length)));
    const started = performance.now();
    assert.notDeepEqual(validateCard(body), []);
    const took = performance.now() - started;
    assert.ok(took < 500, `${JSON.stringify(unit)}: ${Math.round(took)} ms`);
  }
});

for (const [what, line] of [
  ['a line of credential names', 'api_key'.repeat(800)],
  ['a heading with a long gap in it', `more\n## Other${' '.repeat(5000)}x`],
]) {
  test(`${what} within the size of a card is checked in well under a second`, () => {
    const started = performance.now();
    assert.deepEqual(validateCard(withStep(line)), []);
    const took = performance.now() - started;
    assert.ok(took < 500, `${Math.round(took)} ms`);
  });
}

test('strategy add refuses a card that names a line of a file, and stores nothing', async (t) => {
  const f = await cardFixture(t);
  const result = await f.add({ phase: 'fix', tags: 'cache,locking', title: 'Too exact', body: withStep('Change lib/store.mjs:123 first.') });
  assert.equal(result.status, 1, result.stdout);
  assert.deepEqual(await f.cards(), []);
});

test('strategy extend refuses a text that names a line of a file, and writes nothing', async (t) => {
  const f = await cardFixture(t);
  const id = await f.seat('hypothesis');
  const clean = f.strategy('extend', '--id', id, '--trap', 'A retry inside the lock.');
  assert.equal(clean.status, 0, clean.stderr);
  const before = await f.index();
  assert.equal(f.strategy('extend', '--id', id, '--trap', 'The retry in lib/store.mjs:123.').status, 1);
  assert.equal(await f.index(), before);
});

/** A card stored before the rule: its text names a line of a file. */
async function old(t) {
  const f = await cardFixture(t);
  const id = await f.seat('hypothesis');
  await writeFile(join(f.directory(), `${id}.r1.md`), withStep('Change lib/store.mjs:123 first.'));
  return { f, id };
}

test('a stored card that names a line of a file is still listed and shown', async (t) => {
  const { f, id } = await old(t);
  assert.ok(f.strategy('list').stdout.includes(id));
  const shown = f.strategy('show', '--id', id);
  assert.equal(shown.status, 0, shown.stderr);
  assert.ok(shown.stdout.includes('lib/store.mjs:123'), shown.stdout);
});

test('a stored card that names a line of a file is still injected', async (t) => {
  const { f, id } = await old(t);
  f.open();
  const { text } = await f.send('hypothesis', id);
  assert.ok(text.includes('lib/store.mjs:123'), text);
});

test('a stored card that names a line of a file still takes an outcome', async (t) => {
  const { f, id } = await old(t);
  const result = f.strategy('outcome', '--id', id, '--result', 'pass');
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(await f.counters(id), { uses: 1, helpful: 1, harmful: 0 });
});
