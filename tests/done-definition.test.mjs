// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// The definition-of-done helpers (lib/done-definition.mjs) and the todo exception they rely on, through their public
// functions: the glob matcher, the money-path rule, what holds a close, the impact.json shape, and the deferral handoff.
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { changeRunRecord, dodHold, isMoneyPath, matchesGlob, readDoneDefinition, readRunRecord, SANDBOX_NOTE } from '../lib/done-definition.mjs';
import { addItem, ITEM_NOTE_MAX } from '../lib/todo.mjs';
import { validate } from './schema-validator.mjs';

const ROOT = fileURLToPath(new URL('../', import.meta.url));

async function project(t) {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'dod-unit-')));
  t.after(() => rm(base, { recursive: true, force: true }));
  await mkdir(join(base, '.git'));
  return base;
}

/** Inline the local `$ref`s so the shared validator (no $ref support) checks the whole shape. */
function deref(node, rootSchema = node) {
  if (Array.isArray(node)) return node.map((entry) => deref(entry, rootSchema));
  if (!node || typeof node !== 'object') return node;
  if (typeof node.$ref === 'string' && node.$ref.startsWith('#/')) {
    const target = node.$ref.slice(2).split('/').reduce((value, key) => value?.[key], rootSchema);
    return deref({ ...target, ...Object.fromEntries(Object.entries(node).filter(([key]) => key !== '$ref')) }, rootSchema);
  }
  return Object.fromEntries(Object.entries(node).map(([key, value]) => [key, deref(value, rootSchema)]));
}

test('globs: ** spans segments (none included), * and ? stay within one', () => {
  assert.ok(matchesGlob('apps/desktop/src/main.ts', 'apps/desktop/**'));
  assert.ok(matchesGlob('server/webhook.mjs', '**/webhook*'));
  assert.ok(matchesGlob('webhook-stripe.mjs', '**/webhook*'));
  assert.ok(!matchesGlob('apps/mobile/x.ts', 'apps/desktop/**'));
  assert.ok(!matchesGlob('src/a/b.ts', 'src/*.ts'));
  assert.ok(matchesGlob('src/b.ts', 'src/?.ts'));
});

test('money paths: a money word as a word of a segment (any case, camelCase split); never a substring of another word', () => {
  for (const path of ['src/Checkout/cart.ts', 'lib/Stripe/client.mjs', 'app/webhooks/handler.mjs', 'src/inAppPurchase.ts', 'tax/vat_rates.json', 'src/iap/receipt.ts']) assert.ok(isMoneyPath(path), path);
  for (const path of ['README.md', 'src/report/export.mjs', 'docs/guide.md', 'src/private/elevator.ts', 'src/industrial.ts', 'src/striplines.ts']) assert.ok(!isMoneyPath(path), path);
  assert.ok(isMoneyPath('src/ledger/entries.mjs', { money: { paths: ['src/ledger/**'] } }), 'money.paths of done.json');
});

test('dodHold: a run that changed nothing owes no impact map; light, trivial and other types owe nothing', () => {
  const dod = { definition: null, record: { surfaces: [], none: null, e2e: null }, findingItems: 0 };
  assert.equal(dodHold({ run: { task_type: 'BUG_FIX' }, dod }), null);
  assert.ok(dodHold({ run: { task_type: 'BUG_FIX', changed: true }, dod })?.impact);
  assert.equal(dodHold({ run: { task_type: 'BUG_FIX', changed: true, light: true }, dod }), null);
  assert.equal(dodHold({ run: { task_type: 'INVESTIGATION', changed: true }, dod }), null);
  assert.equal(dodHold({ run: { task_type: 'FEATURE', changed: true }, dod, waived: new Set(['impact']) }), null);
});

test('dodHold: an e2e answer recorded before the last money change does not count; one after it does', () => {
  const record = (at) => ({ surfaces: [], none: { reason: 'one', at: 1 }, e2e: { answer: 'no', at } });
  const run = { task_type: 'FEATURE', changed: true, money_changed_at: 1000 };
  assert.deepEqual(dodHold({ run, dod: { record: record(999), findingItems: 0 } })?.e2e, { stale: true });
  assert.equal(dodHold({ run, dod: { record: record(1000), findingItems: 0 } }), null);
  assert.ok(dodHold({ run: { task_type: 'DEPLOY' }, dod: { record: record(1), findingItems: 0 }, decisions: [{ kind: 'dispatch', area: 'store-billing' }] }) === null, 'a money dispatch with an answer is settled');
  assert.ok(dodHold({ run: { task_type: 'DEPLOY' }, dod: { record: { surfaces: [], none: null, e2e: null }, findingItems: 0 }, decisions: [{ kind: 'dispatch', area: 'payments' }] })?.e2e);
});

test('dodHold: the APPROVE findings minus the finding items of the run', () => {
  const decisions = [{ kind: 'verdict', verdict: 'APPROVE', findings: 2 }, { kind: 'verdict', verdict: 'BLOCK', findings: 5 }];
  const dod = (items) => ({ record: { surfaces: [], none: { reason: 'x', at: 1 }, e2e: null }, findingItems: items });
  assert.equal(dodHold({ run: { task_type: 'REFACTOR', changed: true }, dod: dod(0), decisions })?.findings, 2);
  assert.equal(dodHold({ run: { task_type: 'REFACTOR', changed: true }, dod: dod(2), decisions }), null);
});

test('impact.json: what the CLI helpers write validates against $defs.impactFile of the flow-ledger schema', async (t) => {
  const root = await project(t);
  const context = { run: 'abcdef012345', session: '0123456789ab', now: 1_700_000_000_000 };
  await changeRunRecord(root, context, (record) => {
    record.surfaces.push({ name: 'desktop', verdict: 'deferred', reason: 'after the mobile one', owner: 'assistant', item: 't1', at: context.now });
    record.e2e = { answer: 'yes', note: 'the owner wants it', item: 't2', at: context.now };
  });
  await changeRunRecord(root, { ...context, session: null }, (record) => { record.none = { reason: 'one surface', at: context.now }; });
  const ledger = JSON.parse(await readFile(join(ROOT, 'schemas', 'flow-ledger.schema.json'), 'utf8'));
  const file = JSON.parse(await readFile(join(root, '.orchestrator-run', 'impact.json'), 'utf8'));
  assert.deepEqual(validate(deref({ ...ledger.$defs.impactFile, $defs: ledger.$defs }), file), []);
  assert.equal((await readRunRecord(root, context)).surfaces[0].name, 'desktop', 'the session reads its own record');
  assert.equal((await readRunRecord(root, { run: context.run, session: 'ffffffffffff' })).none.reason, 'one surface', 'another session falls back to the unkeyed one');
});

test('done.json: absent, valid, and malformed (never thrown)', async (t) => {
  const root = await project(t);
  assert.equal((await readDoneDefinition(root)).state, 'absent');
  await mkdir(join(root, '.orchestrator'));
  await writeFile(join(root, '.orchestrator', 'done.json'), JSON.stringify({ surfaces: [{ name: 'api', done: 'deployed', paths: ['server/**'] }] }));
  assert.equal((await readDoneDefinition(root)).state, 'valid');
  await writeFile(join(root, '.orchestrator', 'done.json'), '[1,2]');
  assert.equal((await readDoneDefinition(root)).state, 'malformed');
});

test('todo: only a declared deferral is added handed off; a task still cannot be; the note is bounded', async (t) => {
  const root = await project(t);
  await assert.rejects(addItem(root, { kind: 'task', source: 'assistant', title: 'x', handoffReason: 'later' }), /deferral/);
  const handed = await addItem(root, { kind: 'task', source: 'assistant', title: 'surface stores deferred: owner account', deferral: true, handoffReason: 'owner-only' });
  assert.equal(handed.status, 'handoff');
  assert.equal(handed.reason, 'owner-only');
  const noted = await addItem(root, { kind: 'task', source: 'user', title: 'e2e', note: SANDBOX_NOTE, impact: 'extends' });
  assert.equal(noted.note, SANDBOX_NOTE);
  assert.ok(SANDBOX_NOTE.length <= ITEM_NOTE_MAX);
  await assert.rejects(addItem(root, { kind: 'task', source: 'user', title: 'long', note: 'x'.repeat(ITEM_NOTE_MAX + 1), impact: 'none' }), /--note/);
});
