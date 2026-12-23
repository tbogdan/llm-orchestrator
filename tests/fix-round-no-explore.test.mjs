// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// A fix round over delivered work is a mechanical correction of a known diff: it never gets an exploratory upgrade to the
// frontier tier ("explore"). A first round of a class that came back still can. Real `strategy decide` and `dispatch`,
// with the session state the gate writes for a topic whose review is done and whose fix is owed.
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';

import { fixture } from './dispatch-fixture.mjs';

const FIRST = 'fix the checkout total rounding in the cart';
const CLASS = ['--task-type', 'FEATURE', '--phase', 'implementation', '--area', 'api-crud'];
const SIGNATURE = 'FEATURE/implementation/api-crud';

/** The class has come back: an earlier task of it is in the ledger, so this one is eligible for an exploratory upgrade. */
async function returningClass(f) {
  const spent = f.run('budget.mjs', ['spend', '--tier', 'S', '--signature', SIGNATURE, '--task', 'task-1', '--project', f.project]);
  assert.equal(spent.status, 0, spent.stderr);
}
const decide = (f, extra = []) => JSON.parse(f.run('strategy.mjs', ['decide', ...CLASS, '--tags', 'rest,endpoint', '--complexity', 'SIMPLE', '--task', 'task-2', '--json', '--project', f.project, '--state-root', f.state, ...extra]).stdout);

test('F1: a first round of a class that came back is still explored (the guard)', async (t) => {
  const f = await fixture(t, { request: FIRST });
  await returningClass(f);
  const answer = decide(f);
  assert.equal(answer.seen_before, 1);
  assert.equal(answer.learning.action, 'explore');
});

test('F1: strategy decide never explores a fix round over delivered work (review done, fix owed)', async (t) => {
  const f = await fixture(t, { request: FIRST });
  await returningClass(f);
  assert.equal(decide(f).learning.action, 'explore', 'the same class and task explore before the review');
  await f.record(['implementation', 'review']);
  const answer = decide(f);
  assert.equal(answer.complexity.level, 'SIMPLE', 'the declared level stands: the pending fix alone does not raise it');
  assert.equal(answer.step_up, 1, 'the round is a fix round: the session state says a fix is owed');
  assert.notEqual(answer.learning.action, 'explore', answer.learning.reason);
  assert.equal(answer.learning.action, 'normal');
});

test('F1: dispatch of the fix round runs on the routed tier, not the frontier tier', async (t) => {
  const f = await fixture(t, { request: FIRST });
  await returningClass(f);
  const first = JSON.parse(f.dispatch([...CLASS, '--role', 'llm-orchestrator:backend-fixer', '--complexity', 'SIMPLE', '--task', 'task-2'], { json: true }).stdout);
  assert.equal(first.learning.action, 'explore', 'the guard: the first round is explored');
  // The exploration takes the cheapest undominated seat clearly above, which is not on the frontier tier here.
  assert.equal(first.dispatch.tier, 'X');
  await f.record(['implementation', 'review']);
  const round = JSON.parse(f.dispatch([...CLASS, '--role', 'llm-orchestrator:backend-fixer', '--complexity', 'SIMPLE', '--task', 'task-2'], { json: true }).stdout);
  assert.notEqual(round.learning.action, 'explore', round.learning.reason);
  assert.notEqual(round.dispatch.tier, 'F');
});
