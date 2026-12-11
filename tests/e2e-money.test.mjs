// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// RED phase, 1.12.23 batch 2, part B: after a change that touches money, ask the user whether to run an end-to-end test in
// a local sandbox that simulates production, and hold the close until the answer is recorded.
// Field evidence: a payments feature (trial, Stripe, Apple, Google) went live with no end-to-end test; the agent never asked.
//
// What this file pins (the fixer may choose everything else):
//   B1 a typed FEATURE/BUG_FIX/REFACTOR/DEPLOY run is a money run when a dispatch named `--area payments`, or a changed file
//      matches done.json `money.paths`, or a changed path has a segment with one of the built-in words (payment, billing,
//      checkout, invoice, subscription, webhook, stripe, paypal, iap, purchase, trial, vat; any case). A README or an
//      unrelated path is not.
//   B2 its `run close` is refused until the question tool was answered and `llm-orchestrator e2e --answer yes|no` recorded it.
//      The refusal suggests the question (verbatim, E2E_QUESTION) and the exact command. `e2e` before an answered question is
//      refused by the gate. `yes` adds a blocking work item `end-to-end sandbox test of the money path` carrying the B3
//      minimum; `no` is recorded and printed by the close as "e2e declined by the user". `tools skip e2e` is the user's waiver.
//   B3 the sandbox minimum (key phrases): provider test mode, a local webhook listener, an invalid signature refused, a
//      duplicate delivery, a second trial refused, teardown, each layer labelled REAL or SIMULATED.
//   B4 a dispatch with `--area payments` prints a `next:` line pointing to `llm-orchestrator e2e`; the test-engineer and
//      provider-webhook-specialist briefs for it carry the minimum, and so does agents/provider-webhook-specialist.md.
// The map of part A is settled (`impact none`) before each close below, so the only hold left is the e2e one; its own
// status is not asserted here (tests/impact-map.test.mjs pins it).
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { skippableIds } from '../lib/tool-use.mjs';
import { fixture, linesWith } from './dispatch-fixture.mjs';
import { dodBench, E2E_QUESTION, refusal, ROOT } from './fixtures/dod-bench.mjs';

const E2E = /llm-orchestrator e2e --answer/;
const MINIMUM = [/test mode/i, /webhook listener/i, /invalid signature/i, /duplicate[^.]{0,40}deliver/i, /second trial/i, /teardown/i, /\bREAL\b/, /\bSIMULATED\b/];
const ITEM_TITLE = 'end-to-end sandbox test of the money path';
const ROLE = (name) => `llm-orchestrator:${name}`;
const hasMinimum = (text, where) => { for (const phrase of MINIMUM) assert.match(text, phrase, `${where} carries the sandbox minimum: ${phrase}`); };

/** A typed run whose implementer changed `paths`, reviewed after the last change, with the impact map settled. */
async function moneyRun(t, { paths = ['server/billing/invoice.mjs'], type = 'FEATURE', done, dispatchArea = null } = {}) {
  const b = await dodBench(t, { done });
  await b.open(type);
  if (dispatchArea) {
    const routed = await b.command(['dispatch', '--task-type', type, '--phase', 'implementation', '--role', ROLE('backend-fixer'), '--area', dispatchArea, '--harness', 'claude', '--project', b.project]);
    assert.equal(routed.status, 0, `setup: dispatch --area ${dispatchArea}: ${routed.stderr}`);
  }
  for (const path of paths) await b.change(path);
  await b.review();
  await b.command(['impact', 'none', '--reason', 'one surface: the server']);
  return b;
}
const e2eHeld = (reason, what) => {
  assert.ok(reason, `${what}: the close must be refused until the e2e answer is recorded`);
  assert.match(reason, E2E, `${what}: the refusal names the e2e command`);
};
const notAsked = (reason, what) => assert.doesNotMatch(reason ?? '', /llm-orchestrator e2e|end-to-end/i, `${what}: a non-money run is never asked about e2e: ${reason}`);

// ------------------------------------------------------------------ B1. what makes a money run

test('B1: a dispatch with --area payments makes the run a money run (a neutral file changed)', async (t) => {
  const b = await moneyRun(t, { paths: ['src/report.mjs'], dispatchArea: 'payments' });
  e2eHeld(await b.close(), '--area payments');
});

for (const path of ['server/billing/invoice.mjs', 'src/Checkout/cart.ts', 'app/webhooks/handler.mjs', 'lib/Stripe/client.mjs']) {
  test(`B1: a changed path with a built-in money word (${path}) makes the run a money run`, async (t) => {
    const b = await moneyRun(t, { paths: [path] });
    e2eHeld(await b.close(), path);
  });
}

test('B1: a changed file that matches done.json money.paths makes the run a money run; without the file the same change does not', async (t) => {
  const withFile = await moneyRun(t, { paths: ['src/ledger/entries.mjs'], done: { surfaces: [], money: { paths: ['src/ledger/**'], e2e: 'post a ledger entry through the API' } } });
  e2eHeld(await withFile.close(), 'money.paths');
  const without = await moneyRun(t, { paths: ['src/ledger/entries.mjs'] });
  notAsked(await without.close(), 'the same path with no done.json');
});

for (const path of ['README.md', 'src/report/export.mjs', 'docs/guide.md']) {
  test(`B1 control: a change to ${path} alone is not a money run`, async (t) => {
    const b = await moneyRun(t, { paths: [path] });
    notAsked(await b.close(), path);
  });
}

test('B1 control: an INVESTIGATION run that reads payment code is never asked', async (t) => {
  const b = await dodBench(t);
  await b.open('INVESTIGATION', { text: 'investigate why the nightly billing export is slow on large accounts', shards: 1 });
  notAsked(await b.close(), 'INVESTIGATION');
});

// ------------------------------------------------------------------ B2. the question, the answer and the close

test('B2: the refusal suggests the question verbatim with yes/no, names the question tool, the exact command and the sandbox minimum', async (t) => {
  const b = await moneyRun(t);
  const reason = await b.close();
  e2eHeld(reason, 'money run');
  assert.ok(reason.includes(E2E_QUESTION), `the suggested question, verbatim:\n${reason}`);
  assert.match(reason, /question tool/i);
  assert.match(reason, /\byes\b[^.]*\bno\b/i, 'the options yes / no');
  assert.match(reason, /llm-orchestrator e2e --answer (yes\|no|<yes\|no>|yes)/);
  hasMinimum(reason, 'the refusal');
});

test('B2: the refusal is not asked-once: a second close is refused again', async (t) => {
  const b = await moneyRun(t);
  e2eHeld(await b.close(), 'first');
  e2eHeld(await b.close(), 'second');
});

test('B2: `e2e --answer yes` before an answered question is refused by the gate, naming the question tool and the command', async (t) => {
  const b = await moneyRun(t);
  const reason = refusal(await b.shell('llm-orchestrator e2e --answer yes'));
  assert.ok(reason, 'the answer must come from the user: refused before any question');
  assert.match(reason, /question tool/i);
  assert.match(reason, E2E);
});

test('B2: after an answered question, `e2e --answer yes` adds a blocking task carrying the sandbox minimum; the close goes through once it is done', async (t) => {
  const b = await moneyRun(t);
  e2eHeld(await b.close(), 'baseline');
  await b.answer(E2E_QUESTION, 'Yes');
  // With the session key in front, as the gate asks of every command that adds a work item (a shell with no key, Codex's, is refused).
  const hook = await b.shell('LLM_ORCHESTRATOR_SESSION=s1 llm-orchestrator e2e --answer yes');
  const recorded = Object.assign(b.cli(['e2e', '--answer', 'yes']), { hook });
  assert.equal(refusal(recorded.hook), null, 'the gate allows the answer after the question');
  assert.equal(recorded.status, 0, recorded.stderr);
  const item = b.items().find((entry) => entry.title === ITEM_TITLE);
  assert.ok(item, `no work item "${ITEM_TITLE}": ${JSON.stringify(b.items())}`);
  assert.equal(item.kind, 'task');
  assert.equal(item.source, 'user');
  assert.equal(item.status, 'open');
  hasMinimum(JSON.stringify(item), 'the work item');
  const held = await b.close();
  assert.ok((held ?? '').includes(ITEM_TITLE), `the open e2e item holds the close: ${held}`);
  b.todo('done', item.id, '--evidence', 'sandbox run: 9 paths passed, REAL provider test mode, SIMULATED store notifications');
  assert.equal(await b.close(), null);
});

test('B2: after an answered question, `e2e --answer no` lets the close through, and the close prints "e2e declined by the user"', async (t) => {
  const b = await moneyRun(t);
  await b.answer(E2E_QUESTION, 'No');
  const recorded = await b.command(['e2e', '--answer', 'no', '--note', 'the owner tests it on staging']);
  assert.equal(refusal(recorded.hook), null);
  assert.equal(recorded.status, 0, recorded.stderr);
  assert.equal(await b.close(), null);
  const closed = b.cli(['run', 'close']);
  assert.equal(closed.status, 0, closed.stderr);
  assert.match(closed.stdout, /e2e declined by the user/);
});

test('B2: `e2e` with an answer that is not yes or no is refused and names --answer', async (t) => {
  const b = await moneyRun(t);
  await b.answer(E2E_QUESTION, 'Yes');
  const result = b.cli(['e2e', '--answer', 'maybe']);
  assert.notEqual(result.status, 0);
  assert.doesNotMatch(`${result.stderr}${result.stdout}`, /Unknown subcommand/, 'the refusal is the e2e command\'s own');
  assert.match(result.stderr, /--answer/);
});

test('B2: `e2e` is a skippable gate check; `tools skip e2e` is refused before an answered question and waives the hold after one', async (t) => {
  assert.ok(skippableIds().includes('e2e'), `"e2e" is not a skippable check: ${skippableIds().join(', ')}`);
  const b = await moneyRun(t);
  e2eHeld(await b.close(), 'baseline');
  assert.match(refusal(await b.shell('llm-orchestrator tools skip e2e --reason "no"')) ?? '', /question/i, 'the waiver before any question');
  await b.answer('Close without the end-to-end question?', 'Yes');
  const waiver = await b.command(['tools', 'skip', 'e2e', '--reason', 'the user waived the e2e question for this run']);
  assert.equal(refusal(waiver.hook), null, 'the waiver after the answer');
  assert.equal(waiver.status, 0, waiver.stderr);
  assert.equal(await b.close(), null);
});

// ------------------------------------------------------------------ B4. the dispatch and the briefs

test('B4: a dispatch with --area payments prints a next: line pointing to `llm-orchestrator e2e`', async (t) => {
  const f = await fixture(t);
  const run = f.dispatch(['--task-type', 'FEATURE', '--phase', 'implementation', '--role', ROLE('backend-fixer'), '--area', 'payments']);
  assert.equal(run.status, 0, run.stderr);
  assert.ok(linesWith(run.stdout, /^next:/, /llm-orchestrator e2e/).length >= 1, `no next: line names llm-orchestrator e2e:\n${run.stdout}`);
});

test('B4 control: a dispatch with --area none prints no e2e line', async (t) => {
  const f = await fixture(t);
  const run = f.dispatch(['--task-type', 'FEATURE', '--phase', 'implementation', '--role', ROLE('backend-fixer'), '--area', 'none']);
  assert.equal(run.status, 0, run.stderr);
  assert.deepEqual(linesWith(run.stdout, /llm-orchestrator e2e/), []);
});

for (const [role, phase] of [['test-engineer', 'tdd'], ['provider-webhook-specialist', 'implementation']]) {
  test(`B4: the ${role} brief of a --area payments dispatch carries the sandbox minimum`, async (t) => {
    const f = await fixture(t);
    const run = f.dispatch(['--task-type', 'FEATURE', '--phase', phase, '--role', ROLE(role), '--area', 'payments']);
    assert.equal(run.status, 0, run.stderr);
    hasMinimum(run.stdout, `the ${role} brief`);
  });
}

test('B4: agents/provider-webhook-specialist.md carries the sandbox minimum', () => {
  hasMinimum(readFileSync(join(ROOT, 'agents', 'provider-webhook-specialist.md'), 'utf8'), 'agents/provider-webhook-specialist.md');
});
