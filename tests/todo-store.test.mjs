// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// Work items store (lib/todo.mjs): one persistent list per project in `.orchestrator-run/todo.json`.
// RED phase of the work-items design: every test here fails until the module exists and keeps the rules below.
// The module is imported inside each test so one missing export fails one test, not the whole file.
//
// Contract these tests pin (all async; a refusal rejects with an Error whose message names the reason):
//   addItem(project, { kind, title, source?, severity?, impact?, direction? })  -> the new item
//   listItems(project, { all? })                -> open items first, then handoff items; `all` adds done and dropped
//   doneItem(project, id, { evidence })         -> the updated item
//   dropItem(project, id, { reason })           -> the updated item
//   handoffItem(project, id, { reason, owner })  -> the updated item (findings only; `owner` is `user`, the only hand-off)
//   assessItem(project, id, { impact, direction? }) -> the updated item
//   openItems(project, runId)                   -> items still `open` that were opened in that run
//   leftItems(items, { run, session })           -> what is left unfixed; every handed-off item, whatever run opened it
// `project` is the project root (the directory that holds `.orchestrator-run/`).
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const REPO = join(import.meta.dirname, '..');
const MODULE = join(REPO, 'lib', 'todo.mjs');
const LEDGER = '.orchestrator-run';
const ALLOWED_KEYS = new Set(['id', 'kind', 'source', 'title', 'severity', 'status', 'impact', 'direction', 'evidence', 'reason', 'owner', 'unlisted', 'run_opened', 'run_closed', 'session', 'note', 'created_at', 'updated_at']);

const text = (length, fill = 'x') => fill.repeat(length);
const fileOf = (project) => join(project, LEDGER, 'todo.json');
const byId = (items, id) => items.find((item) => item.id === id);
const refuses = (call, pattern) => assert.rejects(async () => call(), (error) => {
  assert.match(error.message, pattern);
  return true;
});

async function bench(t) {
  const project = await mkdtemp(join(tmpdir(), 'todo-store-'));
  t.after(() => rm(project, { recursive: true, force: true }));
  const todo = await import('../lib/todo.mjs');
  const open = async () => {
    const { openRunTask } = await import('../lib/budget.mjs');
    const { currentRun } = await import('../lib/decisions.mjs');
    await openRunTask(project);
    return currentRun(project);
  };
  /** A first user task plus further findings: the shape most tests start from. */
  const finding = (title = 'a finding', extra = {}) => todo.addItem(project, { kind: 'finding', source: 'discovery', title, ...extra });
  return { project, todo, open, finding };
}

/** Every object that looks like a stored item, wherever the file nests them. */
function itemObjects(value, found = []) {
  if (Array.isArray(value)) value.forEach((entry) => itemObjects(entry, found));
  else if (value && typeof value === 'object') {
    if (typeof value.id === 'string' && /^t\d+$/.test(value.id)) found.push(value);
    else Object.values(value).forEach((entry) => itemObjects(entry, found));
  }
  return found;
}

// ---- ids ------------------------------------------------------------------------------------------------------------

test('ids run t1, t2, t3 in the order items are added', async (t) => {
  const { todo, project } = await bench(t);
  const first = await todo.addItem(project, { kind: 'task', title: 'first' });
  const second = await todo.addItem(project, { kind: 'finding', source: 'discovery', title: 'second' });
  const third = await todo.addItem(project, { kind: 'finding', source: 'check', title: 'third' });
  assert.deepEqual([first.id, second.id, third.id], ['t1', 't2', 't3']);
});

test('the id of a done item is not given to the next item', async (t) => {
  const { todo, project, finding } = await bench(t);
  await finding('one');
  await finding('two');
  await todo.doneItem(project, 't1', { evidence: 'ran the check' });
  assert.equal((await finding('three')).id, 't3');
});

test('the id of the newest item is not reused after it is dropped', async (t) => {
  const { todo, project, finding } = await bench(t);
  await finding('one');
  await todo.dropItem(project, 't1', { reason: 'not needed' });
  assert.equal((await finding('two')).id, 't2');
});

// ---- the shape of an item -------------------------------------------------------------------------------------------

test('a new item carries kind, source, title, status open, no run and its timestamps', async (t) => {
  const { todo, project } = await bench(t);
  const item = await todo.addItem(project, { kind: 'finding', source: 'review', title: 'a nit in the parser' });
  assert.equal(item.kind, 'finding');
  assert.equal(item.source, 'review');
  assert.equal(item.title, 'a nit in the parser');
  assert.equal(item.status, 'open');
  assert.equal(item.run_opened, null);
  assert.ok(Number.isFinite(new Date(item.created_at).getTime()), 'created_at is a time');
  assert.ok(Number.isFinite(new Date(item.updated_at).getTime()), 'updated_at is a time');
  assert.deepEqual(byId(await todo.listItems(project), 't1'), item);
});

test('a new item records the run that was open when it was added', async (t) => {
  const { open, finding } = await bench(t);
  const run = await open();
  assert.ok(run, 'a run is open');
  assert.equal((await finding()).run_opened, run);
});

test('a severity is stored on the item', async (t) => {
  const { project, todo } = await bench(t);
  const item = await todo.addItem(project, { kind: 'finding', source: 'check', title: 'flaky check', severity: 'high' });
  assert.equal(item.severity, 'high');
});

test('every documented severity is accepted', async (t) => {
  const { project, todo } = await bench(t);
  for (const severity of ['high', 'medium', 'low']) {
    assert.equal((await todo.addItem(project, { kind: 'finding', source: 'check', title: severity, severity })).severity, severity);
  }
});

test('every documented source is accepted on a finding', async (t) => {
  const { project, todo } = await bench(t);
  for (const source of ['user', 'discovery', 'check', 'research', 'review', 'self']) {
    assert.equal((await todo.addItem(project, { kind: 'finding', source, title: source })).source, source);
  }
});

test('an unknown kind is refused and nothing is stored', async (t) => {
  const { project, todo } = await bench(t);
  await refuses(() => todo.addItem(project, { kind: 'epic', title: 'x' }), /kind/i);
  assert.deepEqual(await todo.listItems(project, { all: true }), []);
});

test('an unknown source is refused', async (t) => {
  const { project, todo } = await bench(t);
  await refuses(() => todo.addItem(project, { kind: 'finding', source: 'rumour', title: 'x' }), /source/i);
});

test('an unknown severity is refused', async (t) => {
  const { project, todo } = await bench(t);
  await refuses(() => todo.addItem(project, { kind: 'finding', source: 'check', title: 'x', severity: 'critical' }), /severity/i);
});

test('a title is required', async (t) => {
  const { project, todo } = await bench(t);
  await refuses(() => todo.addItem(project, { kind: 'task' }), /title/i);
});

test('an empty title is refused', async (t) => {
  const { project, todo } = await bench(t);
  await refuses(() => todo.addItem(project, { kind: 'task', title: '' }), /title/i);
});

test('a title of only blanks is refused', async (t) => {
  const { project, todo } = await bench(t);
  await refuses(() => todo.addItem(project, { kind: 'task', title: '   ' }), /title/i);
});

test('a title of 160 characters is accepted', async (t) => {
  const { project, todo } = await bench(t);
  assert.equal((await todo.addItem(project, { kind: 'task', title: text(160) })).title.length, 160);
});

test('a title of 161 characters is refused and nothing is stored', async (t) => {
  const { project, todo } = await bench(t);
  await refuses(() => todo.addItem(project, { kind: 'task', title: text(161) }), /title/i);
  assert.deepEqual(await todo.listItems(project, { all: true }), []);
});

test('fields that are not part of an item (a prompt, a body) are never stored', async (t) => {
  const { project, todo } = await bench(t);
  const item = await todo.addItem(project, { kind: 'finding', source: 'review', title: 'x', prompt: 'SECRET-PROMPT-TEXT', body: 'SECRET-FILE-CONTENT' }).catch(() => null);
  const stored = await readFile(fileOf(project), 'utf8').catch(() => '');
  assert.ok(!stored.includes('SECRET-'), 'the file holds none of it');
  assert.ok(!JSON.stringify(item).includes('SECRET-'), 'the returned item holds none of it');
});

test('a stored item holds only the documented fields', async (t) => {
  const { project, todo } = await bench(t);
  await todo.addItem(project, { kind: 'task', title: 'a', severity: 'low' });
  await todo.addItem(project, { kind: 'task', title: 'b', impact: 'conflicts', direction: 'new direction' });
  await todo.addItem(project, { kind: 'finding', source: 'review', title: 'c' });
  await todo.addItem(project, { kind: 'finding', source: 'review', title: 'd' });
  await todo.doneItem(project, 't1', { evidence: 'checked' });
  // A review finding is handed off or dropped after the 60-second wait (`REVIEW_DROP_WAIT_MS`): the call's clock is a minute on.
  await todo.handoffItem(project, 't3', { owner: 'user', reason: 'the user must rotate the signing key', now: Date.now() + 61000 });
  await todo.dropItem(project, 't4', { reason: 'not a defect', now: Date.now() + 61000 });
  const items = itemObjects(JSON.parse(await readFile(fileOf(project), 'utf8')));
  assert.equal(items.length, 4);
  for (const item of items) for (const key of Object.keys(item)) assert.ok(ALLOWED_KEYS.has(key), `${item.id} has an undocumented field ${key}`);
  assert.equal(items.find((item) => item.id === 't3').owner, 'user', 'a handoff says it is the user\'s');
  assert.equal(items.find((item) => item.id === 't4').unlisted, true, 'a dropped finding says no NOT done list has named it yet');
});

// ---- the impact rule for a user task ---------------------------------------------------------------------------------

test('the first item needs no impact, even a task from the user', async (t) => {
  const { project, todo } = await bench(t);
  assert.equal((await todo.addItem(project, { kind: 'task', source: 'user', title: 'first request' })).id, 't1');
});

test('a task from the user added while another item is open needs an impact', async (t) => {
  const { project, todo, finding } = await bench(t);
  await finding();
  await refuses(() => todo.addItem(project, { kind: 'task', source: 'user', title: 'a new request' }), /impact/i);
  assert.equal((await todo.listItems(project, { all: true })).length, 1, 'the refused task was not stored');
});

test('an impact that is not none, extends or conflicts is refused', async (t) => {
  const { project, todo, finding } = await bench(t);
  await finding();
  await refuses(() => todo.addItem(project, { kind: 'task', source: 'user', title: 'x', impact: 'big' }), /impact/i);
});

test('impact conflicts without a direction is refused', async (t) => {
  const { project, todo, finding } = await bench(t);
  await finding();
  await refuses(() => todo.addItem(project, { kind: 'task', source: 'user', title: 'x', impact: 'conflicts' }), /direction/i);
  assert.equal((await todo.listItems(project, { all: true })).length, 1);
});

test('impact conflicts with a direction is recorded with both', async (t) => {
  const { project, todo, finding } = await bench(t);
  await finding();
  const item = await todo.addItem(project, { kind: 'task', source: 'user', title: 'x', impact: 'conflicts', direction: 'switch to the new store' });
  assert.equal(item.impact, 'conflicts');
  assert.equal(item.direction, 'switch to the new store');
});

test('a direction of 200 characters is accepted', async (t) => {
  const { project, todo, finding } = await bench(t);
  await finding();
  assert.equal((await todo.addItem(project, { kind: 'task', source: 'user', title: 'x', impact: 'conflicts', direction: text(200) })).direction.length, 200);
});

test('a direction of 201 characters is refused', async (t) => {
  const { project, todo, finding } = await bench(t);
  await finding();
  await refuses(() => todo.addItem(project, { kind: 'task', source: 'user', title: 'x', impact: 'conflicts', direction: text(201) }), /direction/i);
});

test('impact extends and impact none are recorded without a direction', async (t) => {
  const { project, todo, finding } = await bench(t);
  await finding();
  assert.equal((await todo.addItem(project, { kind: 'task', source: 'user', title: 'a', impact: 'extends' })).impact, 'extends');
  assert.equal((await todo.addItem(project, { kind: 'task', source: 'user', title: 'b', impact: 'none' })).impact, 'none');
});

test('a finding needs no impact while other items are open', async (t) => {
  const { finding } = await bench(t);
  await finding('one');
  assert.equal((await finding('two')).id, 't2');
});

test('a task that did not come from the user needs no impact while other items are open', async (t) => {
  const { project, todo, finding } = await bench(t);
  await finding();
  assert.equal((await todo.addItem(project, { kind: 'task', source: 'discovery', title: 'follow up on it' })).id, 't2');
});

test('a task from the user needs no impact once every other item is done', async (t) => {
  const { project, todo, finding } = await bench(t);
  await finding();
  await todo.doneItem(project, 't1', { evidence: 'checked' });
  assert.equal((await todo.addItem(project, { kind: 'task', source: 'user', title: 'next request' })).id, 't2');
});

// ---- done -----------------------------------------------------------------------------------------------------------

test('done without evidence is refused and the item stays open', async (t) => {
  const { project, todo, finding } = await bench(t);
  await finding();
  await refuses(() => todo.doneItem(project, 't1', {}), /evidence/i);
  assert.equal(byId(await todo.listItems(project), 't1').status, 'open');
});

test('done with blank evidence is refused', async (t) => {
  const { project, todo, finding } = await bench(t);
  await finding();
  await refuses(() => todo.doneItem(project, 't1', { evidence: '   ' }), /evidence/i);
});

test('done with evidence of 201 characters is refused', async (t) => {
  const { project, todo, finding } = await bench(t);
  await finding();
  await refuses(() => todo.doneItem(project, 't1', { evidence: text(201) }), /evidence/i);
});

test('done with evidence of 200 characters is accepted and stored', async (t) => {
  const { project, todo, finding } = await bench(t);
  await finding();
  await todo.doneItem(project, 't1', { evidence: text(200) });
  const item = byId(await todo.listItems(project, { all: true }), 't1');
  assert.equal(item.status, 'done');
  assert.equal(item.evidence.length, 200);
});

test('a done item records the run it was finished in', async (t) => {
  const { project, todo, open, finding } = await bench(t);
  const run = await open();
  await finding();
  await todo.doneItem(project, 't1', { evidence: 'ran the suite' });
  assert.equal(byId(await todo.listItems(project, { all: true }), 't1').run_closed, run);
});

test('a done item is no longer in the default list', async (t) => {
  const { project, todo, finding } = await bench(t);
  await finding();
  await todo.doneItem(project, 't1', { evidence: 'checked' });
  assert.equal(byId(await todo.listItems(project), 't1'), undefined);
});

// ---- drop -----------------------------------------------------------------------------------------------------------

test('drop without a reason is refused and the item stays open', async (t) => {
  const { project, todo, finding } = await bench(t);
  await finding();
  await refuses(() => todo.dropItem(project, 't1', {}), /reason/i);
  assert.equal(byId(await todo.listItems(project), 't1').status, 'open');
});

test('drop with a reason of 201 characters is refused', async (t) => {
  const { project, todo, finding } = await bench(t);
  await finding();
  await refuses(() => todo.dropItem(project, 't1', { reason: text(201) }), /reason/i);
});

test('a dropped item keeps its reason and is no longer in the default list', async (t) => {
  const { project, todo, finding } = await bench(t);
  await finding();
  await todo.dropItem(project, 't1', { reason: 'the code path no longer exists' });
  assert.equal(byId(await todo.listItems(project), 't1'), undefined);
  const item = byId(await todo.listItems(project, { all: true }), 't1');
  assert.equal(item.status, 'dropped');
  assert.equal(item.reason, 'the code path no longer exists');
});

// ---- handoff --------------------------------------------------------------------------------------------------------

test('handoff without a reason is refused and the finding stays open', async (t) => {
  const { project, todo, finding } = await bench(t);
  await finding();
  await refuses(() => todo.handoffItem(project, 't1', { owner: 'user' }), /reason/i);
  assert.equal(byId(await todo.listItems(project), 't1').status, 'open');
});

test('a task cannot be handed off, whatever reason is given', async (t) => {
  const { project, todo } = await bench(t);
  await todo.addItem(project, { kind: 'task', title: 'a task' });
  await refuses(() => todo.handoffItem(project, 't1', { owner: 'user', reason: 'the user must sign the vendor contract' }), /a task cannot be handed off/);
  assert.equal(byId(await todo.listItems(project), 't1').status, 'open');
});

test('a handed-off finding keeps status handoff and its reason', async (t) => {
  const { project, todo, finding } = await bench(t);
  await finding();
  await todo.handoffItem(project, 't1', { owner: 'user', reason: 'the user must approve the production migration' });
  const item = byId(await todo.listItems(project), 't1');
  assert.equal(item.status, 'handoff');
  assert.equal(item.reason, 'the user must approve the production migration');
});

test('leftItems lists the handed-off findings and no open or done one', async (t) => {
  const { project, todo, finding } = await bench(t);
  await finding('one');
  await finding('two');
  await finding('three');
  await todo.handoffItem(project, 't2', { owner: 'user', reason: 'the user must rotate the signing key' });
  await todo.doneItem(project, 't3', { evidence: 'checked' });
  assert.deepEqual(todo.leftItems(await todo.listItems(project, { all: true })).map((item) => item.id), ['t2']);
});

test('a finding handed off in one run is still listed by leftItems in the next run', async (t) => {
  const { project, todo, open, finding } = await bench(t);
  await open();
  await finding();
  await todo.handoffItem(project, 't1', { owner: 'user', reason: 'the user must rotate the signing key' });
  await open();
  assert.deepEqual(todo.leftItems(await todo.listItems(project, { all: true })).map((item) => item.id), ['t1']);
});

// ---- an item that is not open ---------------------------------------------------------------------------------------

// Each row: how the item got to its status, then the change that must be refused. The refusal names the status.
const TERMINAL = [
  ['done', (todo, project) => todo.doneItem(project, 't1', { evidence: 'checked' })],
  ['dropped', (todo, project) => todo.dropItem(project, 't1', { reason: 'not needed' })],
];
const AGAIN = [
  ['done', (todo, project) => todo.doneItem(project, 't1', { evidence: 'checked again' })],
  ['dropped', (todo, project) => todo.dropItem(project, 't1', { reason: 'still not needed' })],
  ['handed off', (todo, project) => todo.handoffItem(project, 't1', { owner: 'user', reason: 'the user must rotate the signing key' })],
];
for (const [status, reach] of TERMINAL) {
  for (const [change, attempt] of AGAIN) {
    test(`a ${status} item cannot be ${change} again, and the refusal says ${status}`, async (t) => {
      const { project, todo, finding } = await bench(t);
      await finding();
      await reach(todo, project);
      await refuses(() => attempt(todo, project), new RegExp(status, 'i'));
      assert.equal(byId(await todo.listItems(project, { all: true }), 't1').status, status);
    });
  }
}

test('an unknown id is refused and the refusal names it', async (t) => {
  const { project, todo, finding } = await bench(t);
  await finding();
  await refuses(() => todo.doneItem(project, 't9', { evidence: 'checked' }), /t9/);
});

// A finding handed to the user can still be finished, dropped, or handed to the user again.
test('a handed-off finding can still be finished', async (t) => {
  const { project, todo, finding } = await bench(t);
  await finding();
  await todo.handoffItem(project, 't1', { owner: 'user', reason: 'the user must rotate the signing key' });
  await todo.doneItem(project, 't1', { evidence: 'fixed and the suite passes' });
  assert.equal(byId(await todo.listItems(project, { all: true }), 't1').status, 'done');
});

test('a handed-off finding can still be dropped with a reason', async (t) => {
  const { project, todo, finding } = await bench(t);
  await finding();
  await todo.handoffItem(project, 't1', { owner: 'user', reason: 'the user must rotate the signing key' });
  await todo.dropItem(project, 't1', { reason: 'obsolete after the refactor' });
  assert.equal(byId(await todo.listItems(project, { all: true }), 't1').status, 'dropped');
});

test('a handed-off finding can be handed off again with a new reason', async (t) => {
  const { project, todo, finding } = await bench(t);
  await finding();
  await todo.handoffItem(project, 't1', { owner: 'user', reason: 'the user must renew the certificate' });
  await todo.handoffItem(project, 't1', { owner: 'user', reason: 'the user must rotate the signing key' });
  const item = byId(await todo.listItems(project), 't1');
  assert.equal(item.status, 'handoff');
  assert.equal(item.reason, 'the user must rotate the signing key');
});

// ---- assess ---------------------------------------------------------------------------------------------------------

test('assess records the impact and the direction of an item', async (t) => {
  const { project, todo, finding } = await bench(t);
  await finding();
  await todo.assessItem(project, 't1', { impact: 'conflicts', direction: 'move the work to the new module' });
  const item = byId(await todo.listItems(project), 't1');
  assert.equal(item.impact, 'conflicts');
  assert.equal(item.direction, 'move the work to the new module');
});

test('assess revises an impact recorded earlier', async (t) => {
  const { project, todo, finding } = await bench(t);
  await finding();
  await todo.assessItem(project, 't1', { impact: 'conflicts', direction: 'old direction' });
  await todo.assessItem(project, 't1', { impact: 'extends' });
  assert.equal(byId(await todo.listItems(project), 't1').impact, 'extends');
});

test('assess with impact conflicts and no direction is refused', async (t) => {
  const { project, todo, finding } = await bench(t);
  await finding();
  await refuses(() => todo.assessItem(project, 't1', { impact: 'conflicts' }), /direction/i);
  assert.equal(byId(await todo.listItems(project), 't1').impact, undefined);
});

test('assess with an impact that is not none, extends or conflicts is refused', async (t) => {
  const { project, todo, finding } = await bench(t);
  await finding();
  await refuses(() => todo.assessItem(project, 't1', { impact: 'huge' }), /impact/i);
});

test('assess of an unknown id is refused and the refusal names it', async (t) => {
  const { project, todo } = await bench(t);
  await refuses(() => todo.assessItem(project, 't4', { impact: 'none' }), /t4/);
});

// ---- the lists ------------------------------------------------------------------------------------------------------

test('the default list holds open and handoff items, open ones first', async (t) => {
  const { project, todo, finding } = await bench(t);
  await finding('one');
  await finding('two');
  await finding('three');
  await finding('four');
  await todo.handoffItem(project, 't1', { owner: 'user', reason: 'the user must rotate the signing key' });
  await todo.doneItem(project, 't3', { evidence: 'checked' });
  await todo.dropItem(project, 't4', { reason: 'not needed' });
  const items = await todo.listItems(project);
  assert.deepEqual(items.map((item) => `${item.id}:${item.status}`), ['t2:open', 't1:handoff']);
});

test('the list with all also holds done and dropped items', async (t) => {
  const { project, todo, finding } = await bench(t);
  for (const title of ['one', 'two', 'three', 'four']) await finding(title);
  await todo.handoffItem(project, 't1', { owner: 'user', reason: 'the user must rotate the signing key' });
  await todo.doneItem(project, 't3', { evidence: 'checked' });
  await todo.dropItem(project, 't4', { reason: 'not needed' });
  const statuses = Object.fromEntries((await todo.listItems(project, { all: true })).map((item) => [item.id, item.status]));
  assert.deepEqual(statuses, { t1: 'handoff', t2: 'open', t3: 'done', t4: 'dropped' });
});

test('the list of a project with no items is empty and creates nothing', async (t) => {
  const { project, todo } = await bench(t);
  assert.deepEqual(await todo.listItems(project), []);
  assert.deepEqual(await todo.listItems(project, { all: true }), []);
  await assert.rejects(stat(fileOf(project)), { code: 'ENOENT' });
});

// ---- open items of a run --------------------------------------------------------------------------------------------

test('openItems returns the open items opened in that run and none opened in another', async (t) => {
  const { project, todo, open, finding } = await bench(t);
  const first = await open();
  await finding('from the first run');
  const second = await open();
  assert.notEqual(first, second);
  await finding('from the second run');
  assert.deepEqual((await todo.openItems(project, first)).map((item) => item.id), ['t1']);
  assert.deepEqual((await todo.openItems(project, second)).map((item) => item.id), ['t2']);
});

test('openItems leaves out done, dropped and handed-off items of the run', async (t) => {
  const { project, todo, open, finding } = await bench(t);
  const run = await open();
  for (const title of ['one', 'two', 'three', 'four']) await finding(title);
  await todo.doneItem(project, 't1', { evidence: 'checked' });
  await todo.dropItem(project, 't2', { reason: 'not needed' });
  await todo.handoffItem(project, 't3', { owner: 'user', reason: 'the user must rotate the signing key' });
  assert.deepEqual((await todo.openItems(project, run)).map((item) => item.id), ['t4']);
});

// ---- persistence ----------------------------------------------------------------------------------------------------

test('the first add creates the ledger directory and writes todo.json there as JSON', async (t) => {
  const { project, todo } = await bench(t);
  await assert.rejects(stat(join(project, LEDGER)), { code: 'ENOENT' });
  await todo.addItem(project, { kind: 'task', title: 'first' });
  const written = await readFile(fileOf(project), 'utf8');
  assert.doesNotThrow(() => JSON.parse(written));
});

test('todo.json is readable by its owner only', async (t) => {
  const { project, todo } = await bench(t);
  await todo.addItem(project, { kind: 'task', title: 'first' });
  const { mode } = await stat(fileOf(project));
  assert.equal(mode & 0o077, 0, `mode is ${(mode & 0o777).toString(8)}`);
});

test('writes leave no temporary file in the ledger directory', async (t) => {
  const { project, todo, finding } = await bench(t);
  await finding('one');
  await finding('two');
  await todo.doneItem(project, 't1', { evidence: 'checked' });
  const names = await readdir(join(project, LEDGER));
  assert.deepEqual(names.filter((name) => /\.tmp$/.test(name) || (name.startsWith('.todo.json') && name !== '.todo.json')), []);
});

test('a second process sees the items the first one wrote', async (t) => {
  const { project, finding } = await bench(t);
  await finding('written by the first process');
  const code = `import { listItems } from ${JSON.stringify(pathToFileURL(MODULE).href)}; process.stdout.write(JSON.stringify(await listItems(process.env.TODO_PROJECT)));`;
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8', env: { PATH: process.env.PATH, TODO_PROJECT: project } });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout).map((item) => item.title), ['written by the first process']);
});

test('a second process continues the id sequence of the first', async (t) => {
  const { project, finding } = await bench(t);
  await finding('one');
  const code = `import { addItem } from ${JSON.stringify(pathToFileURL(MODULE).href)}; process.stdout.write((await addItem(process.env.TODO_PROJECT, { kind: 'finding', source: 'check', title: 'two' })).id);`;
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8', env: { PATH: process.env.PATH, TODO_PROJECT: project } });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, 't2');
});

// ---- a file that is not usable --------------------------------------------------------------------------------------
// Chosen behaviour: a corrupt todo.json reads as an empty list, a read never touches it, and the next write keeps the
// bytes it replaces in `.orchestrator-run/todo.json.bad` before starting a new list at t1.

async function corrupt(project, content) {
  await mkdir(join(project, LEDGER), { recursive: true });
  await writeFile(fileOf(project), content);
}

test('a todo.json that is not JSON reads as an empty list', async (t) => {
  const { project, todo } = await bench(t);
  await corrupt(project, 'not json {');
  assert.deepEqual(await todo.listItems(project, { all: true }), []);
});

test('reading a todo.json that is not JSON leaves the file as it was', async (t) => {
  const { project, todo } = await bench(t);
  await corrupt(project, 'not json {');
  await todo.listItems(project);
  assert.equal(await readFile(fileOf(project), 'utf8'), 'not json {');
});

test('the next add over a todo.json that is not JSON keeps the old bytes in todo.json.bad', async (t) => {
  const { project, todo } = await bench(t);
  await corrupt(project, 'not json {');
  const item = await todo.addItem(project, { kind: 'task', title: 'fresh start' });
  assert.equal(item.id, 't1');
  assert.equal(await readFile(`${fileOf(project)}.bad`, 'utf8'), 'not json {');
  assert.deepEqual((await todo.listItems(project)).map((entry) => entry.title), ['fresh start']);
});

test('a todo.json that is JSON of the wrong shape reads as an empty list', async (t) => {
  const { project, todo } = await bench(t);
  await corrupt(project, '"just a string"');
  assert.deepEqual(await todo.listItems(project, { all: true }), []);
});

test('the next add over a todo.json of the wrong shape keeps the old bytes in todo.json.bad', async (t) => {
  const { project, todo } = await bench(t);
  await corrupt(project, '42');
  await todo.addItem(project, { kind: 'task', title: 'fresh start' });
  assert.equal(await readFile(`${fileOf(project)}.bad`, 'utf8'), '42');
});

// ---- no write through a link, none outside the ledger ---------------------------------------------------------------

test('a todo.json that is a symlink is never written through', async (t) => {
  const { project, todo } = await bench(t);
  const outside = join(project, 'outside.txt');
  await writeFile(outside, 'precious bytes');
  await mkdir(join(project, LEDGER), { recursive: true });
  await symlink(outside, fileOf(project));
  await todo.addItem(project, { kind: 'task', title: 'x' }).catch(() => {});
  assert.equal(await readFile(outside, 'utf8'), 'precious bytes');
});

test('a ledger directory that is a symlink is refused and the directory it points to stays empty', async (t) => {
  const { project, todo } = await bench(t);
  const elsewhere = join(project, 'elsewhere');
  await mkdir(elsewhere);
  await symlink(elsewhere, join(project, LEDGER));
  await assert.rejects(todo.addItem(project, { kind: 'task', title: 'x' }), { code: 'ELEDGERLINK' });
  assert.deepEqual(await readdir(elsewhere), []);
});

test('a todo.json that is a symlink to a directory outside the ledger writes nothing there', async (t) => {
  const { project, todo } = await bench(t);
  const elsewhere = join(project, 'elsewhere');
  await mkdir(elsewhere);
  await mkdir(join(project, LEDGER), { recursive: true });
  await symlink(elsewhere, fileOf(project));
  await todo.addItem(project, { kind: 'task', title: 'x' }).catch(() => {});
  assert.deepEqual(await readdir(elsewhere), []);
});

// ---- size caps ------------------------------------------------------------------------------------------------------

async function fill(todo, project, count) {
  for (let index = 1; index <= count; index += 1) await todo.addItem(project, { kind: 'finding', source: 'discovery', title: `item ${index}` });
}

test('the 201st open item is refused with a message that says to finish or drop items', async (t) => {
  const { project, todo } = await bench(t);
  await fill(todo, project, 200);
  await refuses(() => todo.addItem(project, { kind: 'finding', source: 'discovery', title: 'one too many' }), /finish or drop/i);
  assert.equal((await todo.listItems(project, { all: true })).length, 200);
});

test('finishing an item makes room again, and the new item does not reuse an id', async (t) => {
  const { project, todo } = await bench(t);
  await fill(todo, project, 200);
  await todo.doneItem(project, 't1', { evidence: 'checked' });
  assert.equal((await todo.addItem(project, { kind: 'finding', source: 'discovery', title: 'room again' })).id, 't201');
});

// ---- review round 2, F5: ids are never reused, also across a corrupt file; a second corruption keeps the first bytes ----
// Design-neutral: the garbage is APPENDED to a valid file, so the ids stay readable in the bytes that go to todo.json.bad
// (a scan of them, or a counter kept beside the list, both satisfy these tests).

/** Append bytes that make the file invalid JSON while keeping what it held. */
async function spoil(project, tail = '\n{{ torn write') {
  const path = fileOf(project);
  await writeFile(path, `${await readFile(path, 'utf8')}${tail}`);
}

const badFiles = async (project) => (await readdir(join(project, LEDGER))).filter((name) => name.startsWith('todo.json.bad'));

test('F5: after a corrupt todo.json the next item continues the numbering (t4 after t1..t3), it does not restart at t1', async (t) => {
  const { project, finding } = await bench(t);
  await finding('one');
  await finding('two');
  await finding('three');
  await spoil(project);
  const next = await finding('after the corruption');
  assert.equal(next.id, 't4', 'an id that was used once is never reused');
});

test('F5: the numbering also continues after items were done and then the file was corrupted', async (t) => {
  const { project, todo, finding } = await bench(t);
  await finding('one');
  await finding('two');
  await todo.doneItem(project, 't2', { evidence: 'checked' });
  await spoil(project);
  assert.equal((await finding('after the corruption')).id, 't3');
});

test('F5: a second corruption does not overwrite the bytes kept from the first: both stay in the ledger', async (t) => {
  const { project, finding } = await bench(t);
  await finding('one');
  await spoil(project, '\nFIRST-DAMAGE');
  await finding('after the first');
  await spoil(project, '\nSECOND-DAMAGE');
  await finding('after the second');
  const kept = await Promise.all((await badFiles(project)).map((name) => readFile(join(project, LEDGER, name), 'utf8')));
  assert.ok(kept.some((bytes) => bytes.includes('FIRST-DAMAGE')), 'the first damaged file is still there');
  assert.ok(kept.some((bytes) => bytes.includes('SECOND-DAMAGE')), 'the second damaged file is kept too');
});

test('F5: the numbering continues past two corruptions in a row (t1, then t2 and t3, none reused)', async (t) => {
  const { project, finding } = await bench(t);
  assert.equal((await finding('one')).id, 't1');
  await spoil(project);
  assert.equal((await finding('after the first')).id, 't2');
  await spoil(project);
  assert.equal((await finding('after the second')).id, 't3');
});

test('F5 control: a kept .bad file is never read back as items (the list holds only what was added since)', async (t) => {
  const { project, todo, finding } = await bench(t);
  await finding('before the damage');
  await spoil(project);
  await finding('after the damage');
  assert.deepEqual((await todo.listItems(project)).map((item) => item.title), ['after the damage']);
});

// ---- review round 3, m1/m2: the id counter and the list's `next` are bounded the same way ----------------------------------
// The counter file reads only 1 to 9 digits, but the id 999999999 is followed by the number 1000000000, which the counter then
// writes as a 10-digit line that reads back as 0: after a lost or damaged list the numbering restarts and ids are reused. And a
// `next` in the list that is not a safe integer (1e21 prints as "1e+21", 9007199254740993 is rounded) gives ids that are not
// t<digits> (the item is dropped on the next read) or the same id twice.
// The tests accept either repair (a clamp of the number, or a refusal with a clear message at the cap) and pin what must hold
// in both: an add that returns an item is on the list under an id of the form t<digits>, ids are never given twice, and once
// the numbering has reached a number, a later add never goes below it.

const idNumber = (id) => Number(id.slice(1));

/** One add: the item, or the message of the refusal. */
async function attempt(todo, project, title) {
  try {
    return { item: await todo.addItem(project, { kind: 'finding', source: 'discovery', title }) };
  } catch (error) {
    assert.ok(String(error.message).trim().length > 0, 'a refusal says why');
    return { refusal: error.message };
  }
}

/** Every add that went through is listed under the id it was given, and that id reads as t<digits>. */
async function assertListed(todo, project, results) {
  const listed = new Set((await todo.listItems(project, { all: true })).map((entry) => entry.id));
  for (const { item } of results) {
    if (!item) continue;
    assert.match(item.id, /^t\d+$/, `the id ${item.id} is of the form t<digits>`);
    assert.ok(listed.has(item.id), `${item.id} was added and is not on the list (listed: ${[...listed].join(', ')})`);
  }
}

test('m1: a counter at 999999999 does not write a line that reads back as 0: after the list is damaged no id goes below those given', async (t) => {
  const { project, todo } = await bench(t);
  await mkdir(join(project, LEDGER), { recursive: true });
  await writeFile(join(project, LEDGER, 'todo.next'), '999999999\n');
  const given = [];
  for (const title of ['at the cap', 'past the cap']) {
    const result = await attempt(todo, project, title);
    await assertListed(todo, project, [result]);
    if (result.item) given.push(result.item.id);
  }
  assert.ok(given.length >= 1, 'the id 999999999 itself is still a valid next number');
  assert.equal(new Set(given).size, given.length, `ids are not given twice: ${given.join(', ')}`);
  await spoil(project);
  const after = await attempt(todo, project, 'after the damage');
  if (after.item) {
    assert.ok(!given.includes(after.item.id), `${after.item.id} was given before`);
    assert.ok(idNumber(after.item.id) > Math.max(...given.map(idNumber)), `${after.item.id} goes below the ids given before (${given.join(', ')})`);
  }
});

test('m1: a `next` of 2000000000 in the list (10 digits) leaves a counter that still reads: after the list is damaged no id goes below those given', async (t) => {
  const { project, todo } = await bench(t);
  await mkdir(join(project, LEDGER), { recursive: true });
  await writeFile(fileOf(project), `${JSON.stringify({ version: 1, next: 2000000000, items: [] })}\n`);
  const first = await attempt(todo, project, 'first');
  await assertListed(todo, project, [first]);
  const given = first.item ? [first.item.id] : [];
  await spoil(project);
  const after = await attempt(todo, project, 'after the damage');
  if (after.item && given.length > 0) {
    assert.ok(!given.includes(after.item.id), `${after.item.id} was given before`);
    assert.ok(idNumber(after.item.id) > Math.max(...given.map(idNumber)), `${after.item.id} goes below the ids given before (${given.join(', ')})`);
  }
});

test('m1: a `next` of 1e21 in the list does not give an id that is not t<digits> (the item would be dropped on the next read)', async (t) => {
  const { project, todo } = await bench(t);
  await mkdir(join(project, LEDGER), { recursive: true });
  await writeFile(fileOf(project), '{"version":1,"next":1e+21,"items":[]}\n');
  const results = [await attempt(todo, project, 'first after the huge next'), await attempt(todo, project, 'second after the huge next')];
  await assertListed(todo, project, results);
  const ids = results.flatMap(({ item }) => (item ? [item.id] : []));
  assert.equal(new Set(ids).size, ids.length, `ids are not given twice: ${ids.join(', ')}`);
});

test('m1: a `next` that is not a safe integer (9007199254740993) does not give the same id to two items', async (t) => {
  const { project, todo } = await bench(t);
  await mkdir(join(project, LEDGER), { recursive: true });
  await writeFile(fileOf(project), '{"version":1,"next":9007199254740993,"items":[]}\n');
  const results = [await attempt(todo, project, 'first'), await attempt(todo, project, 'second'), await attempt(todo, project, 'third')];
  await assertListed(todo, project, results);
  const ids = results.flatMap(({ item }) => (item ? [item.id] : []));
  assert.equal(new Set(ids).size, ids.length, `ids are not given twice: ${ids.join(', ')}`);
});

test('m1 control: ordinary numbering is unchanged (t1, t2, t3) and survives a damaged list', async (t) => {
  const { project, finding } = await bench(t);
  assert.deepEqual([(await finding('one')).id, (await finding('two')).id], ['t1', 't2']);
  await spoil(project);
  assert.equal((await finding('three')).id, 't3');
});
