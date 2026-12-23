// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// A work list that is there and cannot be read holds the turn end and `run close`, and `todo repair` lifts the hold.
import './state-preload.mjs';
import assert from 'node:assert/strict';
import { chmod, lstat, mkdir, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';

import { denied } from './fixtures/gate-bench.mjs';
import { reviewed } from './fixtures/reviewed-run.mjs';

const REPAIR = 'llm-orchestrator todo repair';
const asRoot = process.getuid?.() === 0;
const approved = (t) => reviewed(t, { message: 'verdict: APPROVE' });
const stop = (b) => b.send('Stop', { last_assistant_message: 'Done. The parser reads the file.' });
const list = (b) => join(b.ledger, 'todo.json');
const aside = async (b) => (await readdir(b.ledger)).filter((name) => name.startsWith('todo.json.unreadable-'));

/** Each way the file can be there and not be read: what makes it so, and the words the message uses. */
const BROKEN = {
  'a directory': [async (b) => { await rm(list(b), { force: true }); await mkdir(list(b)); }, /todo\.json is a directory/],
  'a link': [async (b) => {
    await rm(list(b), { force: true });
    await writeFile(join(b.base, 'elsewhere.json'), 'precious bytes');
    await symlink(join(b.base, 'elsewhere.json'), list(b));
  }, /todo\.json is a link/],
  'not parsable': [(b) => writeFile(list(b), '{"items": [{"id": "t1"'), /todo\.json is not a valid list/],
  'an empty file': [(b) => writeFile(list(b), ''), /todo\.json is not a valid list/],
};

for (const [name, [breaks, words]] of Object.entries(BROKEN)) {
  test(`a work list that is ${name} holds the close and the turn end until it is repaired`, async (t) => {
    const b = await approved(t);
    await breaks(b);
    const { refused } = await b.close();
    assert.match(refused ?? '', words);
    assert.ok(refused.includes(REPAIR), refused);
    assert.ok((await b.close()).refused, 'a second close does not pass it');
    const ended = await stop(b);
    assert.equal(ended?.decision, 'block');
    assert.match(ended.reason, words);
    assert.ok(ended.reason.includes(REPAIR));

    assert.equal(denied(await b.shell(REPAIR)), null, 'the gate lets the repair run');
    const repaired = b.cli('todo', 'repair');
    assert.equal(repaired.status, 0, repaired.stderr);
    const [kept] = await aside(b);
    assert.ok(repaired.stdout.includes(kept), 'the answer names the kept file');
    await assert.rejects(lstat(list(b)), { code: 'ENOENT' });
    assert.equal((await b.close()).refused, null);
  });
}

test('the repair of a link leaves what it points to as it was', async (t) => {
  const b = await approved(t);
  await BROKEN['a link'][0](b);
  assert.equal(b.cli('todo', 'repair').status, 0);
  assert.equal(await readFile(join(b.base, 'elsewhere.json'), 'utf8'), 'precious bytes');
  assert.ok((await lstat(join(b.ledger, (await aside(b))[0]))).isSymbolicLink());
});

test('a closed list holds, no command replaces it, and the repair gives its items back', { skip: asRoot }, async (t) => {
  const b = await approved(t);
  assert.equal(b.cli('todo', 'add', '--kind', 'task', '--title', 'keep the old format').status, 0);
  await chmod(list(b), 0o000);
  assert.match((await b.close()).refused ?? '', /todo\.json cannot be opened/);
  assert.equal((await stop(b))?.decision, 'block');
  const added = b.cli('todo', 'add', '--kind', 'finding', '--source', 'check', '--title', 'another');
  assert.notEqual(added.status, 0);
  assert.ok(added.stderr.includes(REPAIR), added.stderr);
  const repaired = b.cli('todo', 'repair');
  assert.equal(repaired.status, 0, repaired.stderr);
  assert.deepEqual(await aside(b), []);
  assert.match(b.cli('todo', 'list').stdout, /keep the old format/);
  assert.match((await b.close()).refused ?? '', /keep the old format/, 'the open item holds the close again');
});

test('a missing list is no items: nothing holds, and there is nothing to repair', async (t) => {
  const b = await approved(t);
  await rm(list(b), { force: true });
  assert.notEqual((await stop(b))?.reason?.includes('todo repair'), true);
  assert.match(b.cli('todo', 'repair').stdout, /nothing to repair/);
  await assert.rejects(lstat(list(b)), { code: 'ENOENT' });
  assert.equal((await b.close()).refused, null);
});
