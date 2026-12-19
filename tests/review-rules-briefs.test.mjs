// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// What a dispatch brief tells the model about the review rounds of an enforcement task: the reviewer's charter (block on
// regressions and the acceptance matrix; a new bypass goes to known gaps, except in security), the frozen acceptance matrix
// the failing tests are written from, and that a minor finding is a BLOCK. Everything goes through the real `dispatch`.
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';

import { fixture, linesWith } from './dispatch-fixture.mjs';

const REVIEW = ['--task-type', 'FEATURE', '--phase', 'review', '--role', 'llm-orchestrator:code-reviewer'];
const TDD = ['--task-type', 'FEATURE', '--phase', 'tdd', '--role', 'llm-orchestrator:test-engineer'];
const FIRST = 'fix the checkout total rounding in the cart';
const CHARTER = [/regression/i, /known-gap/i];

// ------------------------------------------------------------------ C
test('C1: a review dispatch on area security prints the charter: block on regressions, new heuristic gaps are known-gap candidates', async (t) => {
  const f = await fixture(t);
  const run = f.dispatch([...REVIEW, '--area', 'security']);
  assert.equal(run.status, 0, run.stderr);
  const lines = linesWith(run.stdout, ...CHARTER);
  assert.equal(lines.length >= 1, true, `no line names regressions and known-gap candidates:\n${run.stdout}`);
  assert.match(lines[0], /block/i);
  assert.match(lines[0], /security/i, 'a security escape still blocks');
});

test('C2: the same charter appears on any review dispatch after the topic had a failed review', async (t) => {
  // implementation, review, implementation: the review failed and a second round followed.
  const f = await fixture(t, { request: FIRST, rounds: ['implementation', 'review', 'implementation'] });
  for (const phase of ['review', 're_review']) {
    const run = f.dispatch(['--task-type', 'FEATURE', '--phase', phase, '--role', 'llm-orchestrator:code-reviewer', '--area', 'none']);
    assert.equal(run.status, 0, run.stderr);
    assert.equal(linesWith(run.stdout, ...CHARTER).length >= 1, true, `${phase} after a failed review:\n${run.stdout}`);
  }
});

test('C2: it is absent on a first review in a non-security area', async (t) => {
  const f = await fixture(t, { request: FIRST });
  for (const area of ['none', 'business-logic', 'api-crud']) {
    const run = f.dispatch([...REVIEW, '--area', area]);
    assert.equal(run.status, 0, run.stderr);
    assert.equal(linesWith(run.stdout, /known-gap/i).length, 0, `area ${area}:\n${run.stdout}`);
  }
});

// ------------------------------------------------------------------ D
test('D1: a tdd dispatch on area security or auth requires an acceptance matrix: must refuse, must allow, known gaps, one test per row', async (t) => {
  const f = await fixture(t);
  for (const area of ['security', 'auth']) {
    const run = f.dispatch([...TDD, '--area', area]);
    assert.equal(run.status, 0, run.stderr);
    const lines = linesWith(run.stdout, /acceptance matrix/i);
    assert.equal(lines.length >= 1, true, `area ${area} prints no acceptance matrix line:\n${run.stdout}`);
    for (const part of [/must refuse/i, /must allow/i, /known gaps?/i, /one test per row/i]) assert.match(lines[0], part, `area ${area}`);
  }
});

test('D1: the acceptance matrix line is absent for area none', async (t) => {
  const f = await fixture(t);
  const run = f.dispatch([...TDD, '--area', 'none']);
  assert.equal(run.status, 0, run.stderr);
  assert.equal(linesWith(run.stdout, /acceptance matrix/i).length, 0, run.stdout);
});

// ------------------------------------------------------------------ E
test('E1: a review dispatch says that a minor finding is a BLOCK fixed in the next round, never put on the todo list', async (t) => {
  const f = await fixture(t);
  const run = f.dispatch([...REVIEW, '--area', 'none']);
  assert.equal(run.status, 0, run.stderr);
  const lines = linesWith(run.stdout, /APPROVE/, /minor/i, /BLOCK/);
  assert.equal(lines.length >= 1, true, `no line says a minor finding is a BLOCK:\n${run.stdout}`);
  assert.equal(linesWith(run.stdout, /todo add --kind finding/).length, 0, `a line sends a finding to the todo list:\n${run.stdout}`);
});
