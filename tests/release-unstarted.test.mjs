// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// `releaseUnstarted` frees a budget line only when every later line, any of which could be its start, was read.
import './state-preload.mjs';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { ledgerPath, openRunTask } from '../lib/budget.mjs';
import { currentRun, releaseUnstarted } from '../lib/decisions.mjs';
import { LEDGER_DIRECTORY } from '../lib/project-root.mjs';

const SESSION = 'release-test';

/** What is released in a project with a run open, a budget line for each dispatch, and the decision lines `lines(row)` gives. */
async function released(t, ids, lines) {
  const root = await mkdtemp(join(tmpdir(), 'release-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await openRunTask(root, { session: SESSION });
  const run = await currentRun(root, { session: SESSION });
  const row = (entry) => JSON.stringify({ ...entry, run, at: Date.now() });
  const budget = ledgerPath(root);
  await writeFile(join(root, LEDGER_DIRECTORY, 'decisions.jsonl'), lines(row).map((line) => `${line}\n`).join(''));
  await writeFile(budget, ids.map((id) => `${JSON.stringify({ at: new Date().toISOString(), id, tier: 'T3' })}\n`).join(''));
  const count = await releaseUnstarted(root, { session: SESSION });
  const out = (await readFile(budget, 'utf8')).trim().split('\n').map((line) => JSON.parse(line)).filter((line) => line.released).map((line) => line.id);
  assert.equal(count, out.length);
  return out;
}

const sent = (id) => ({ kind: 'dispatch', id });
const start = (id) => ({ kind: 'start', dispatch: id });

test('a dispatch no start used is released, a started one is not', async (t) => {
  assert.deepEqual(await released(t, ['d1', 'd2'], (row) => [row(sent('d1')), row(sent('d2')), row(start('d2'))]), ['d1']);
});

for (const [name, damage] of [
  ['cut', (line) => line.slice(0, 20)],
  ['cut and joined to the next line', (line, row) => `${line.slice(0, 20)}${row({ kind: 'verdict', verdict: 'APPROVE' })}`],
  ['overwritten with zero bytes', (line) => '\0'.repeat(line.length)],
  ['valid JSON but no entry', () => '12'],
]) {
  test(`a start line that is ${name} releases nothing`, async (t) => {
    assert.deepEqual(await released(t, ['d1', 'd2'], (row) => [row(sent('d1')), row(sent('d2')), damage(row(start('d1')), row)]), []);
  });
}

test('a damaged line before a dispatch cannot be its start and keeps nothing', async (t) => {
  assert.deepEqual(await released(t, ['d1', 'd2'], (row) => [row(sent('d1')), '{"kind":"sta', row(sent('d2'))]), ['d2']);
});
