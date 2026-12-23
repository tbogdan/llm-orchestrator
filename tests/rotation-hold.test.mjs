// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// `signal --prompt-kind new` closes a run as rotated only when the recorded verdicts would let `run close` through.
import './state-preload.mjs';
import assert from 'node:assert/strict';
import { readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';

import { context } from './fixtures/gate-bench.mjs';
import { reviewed } from './fixtures/reviewed-run.mjs';

const OTHER = 'write a haiku about autumn leaves falling on quiet water tonight';
const BLOCKED = 'rank: major\nfile:line: src/a.js:1 a wrong value\nverdict: BLOCK';
const runOf = async (b) => JSON.parse(await readFile(b.sessionFile, 'utf8')).run ?? null;
const answerNew = (b) => {
  const answer = b.cli('signal', '--prompt-kind', 'new');
  assert.equal(answer.status, 0, answer.stderr);
  return JSON.parse(answer.stdout);
};

test('a run whose BLOCK stands is not rotated away by a new task', async (t) => {
  const b = await reviewed(t, { message: BLOCKED });
  assert.ok((await b.close()).refused, 'run close is refused');
  const note = context(await b.prompt(OTHER));
  assert.match(note, /stays open/);
  assert.doesNotMatch(note, /it closes this run/, 'the note does not offer the rotation');
  const answer = answerNew(b);
  assert.equal(answer.rotated, undefined);
  assert.equal((await runOf(b))?.task_type, 'BUG_FIX');
  assert.ok((await b.close()).refused, 'run close is still refused');
});

test('a BLOCK recorded after the prompt still stops the rotation, and the answer says so', async (t) => {
  const b = await reviewed(t, { message: 'verdict: APPROVE' });
  await b.prompt(OTHER);
  assert.equal(b.record('--findings', '1').status, 0);
  const answer = answerNew(b);
  assert.equal(answer.rotated, undefined);
  assert.match(answer.kept, /BUG_FIX run stays open/);
  assert.equal((await runOf(b))?.task_type, 'BUG_FIX');
});

test('a BLOCK whose decisions file is gone still stops the rotation', async (t) => {
  const b = await reviewed(t, { message: BLOCKED });
  await rm(join(b.ledger, 'decisions.jsonl'));
  await b.prompt(OTHER);
  assert.equal(answerNew(b).rotated, undefined);
  assert.equal((await runOf(b))?.task_type, 'BUG_FIX');
});

test('an approved run is rotated as before', async (t) => {
  const b = await reviewed(t, { message: 'verdict: APPROVE' });
  assert.match(context(await b.prompt(OTHER)), /it closes this run/);
  const answer = answerNew(b);
  assert.match(answer.rotated, /BUG_FIX/);
  assert.equal(answer.kept, undefined);
  assert.equal(await runOf(b), null);
});
