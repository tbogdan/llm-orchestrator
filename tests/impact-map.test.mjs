// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// RED phase, 1.12.23 batch 2, part A: the definition of done as an impact map over the project's surfaces.
// Field evidence: an agent changed only the mobile app while desktop apps, the site and the stores were affected, and
// reported "done" while it knew more was left; review APPROVEs with findings pushed them to "the next run".
//
// What this file pins (the fixer may choose everything else):
//   A1 `.orchestrator/done.json` (optional, committed by the project) is described by schemas/done-definition.schema.json;
//      `doctor` reports a malformed file; a malformed file never blocks (it reads as no file).
//   A2 `llm-orchestrator impact set --surface <name> --verdict changed|unaffected|deferred [--reason ...] [--owner user|assistant]`,
//      `impact none --reason ...`, `impact show [--json]`. unaffected/deferred need --reason; deferred needs --owner.
//      deferred + assistant adds a blocking work item (task, source assistant, title `surface <name> deferred: <reason>`);
//      deferred + user adds an item handed off to the user (listed, never blocking, printed by the close).
//   A3 the gate refuses `run close` of a typed FEATURE/BUG_FIX/REFACTOR/DEPLOY run with no map and no `impact none`, or with a
//      done.json surface that has no verdict; the refusal names the commands and the unsettled surfaces. Light, trivial and
//      other types are never held. `tools skip impact` only after an answered question. `run start` prints the done
//      definition; `run close` prints the surface table.
//   A4 `review record --verdict APPROVE --findings N` (N > 0) says each finding goes on the work-item list and blocks the
//      close; `run close` is refused while the APPROVE findings outnumber the finding items added in the run.
// Everything goes through the real gate (`handleHook`) and the real CLI (tests/fixtures/dod-bench.mjs).
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { skippableIds } from '../lib/tool-use.mjs';
import { ageTodoItems, CLI, dodBench, refusal, ROOT } from './fixtures/dod-bench.mjs';
import { validate } from './schema-validator.mjs';

const SCHEMA_FILE = join(ROOT, 'schemas', 'done-definition.schema.json');
const DONE = {
  surfaces: [
    { name: 'desktop', done: 'rebuilt and published on the site', paths: ['apps/desktop/**'] },
    { name: 'mobile', done: 'build uploaded to TestFlight and Play internal', paths: ['apps/mobile/**'] },
    { name: 'site', done: 'deployed and the download page lists the new build', paths: ['site/**'] },
  ],
  money: { paths: ['server/payments/**', '**/webhook*'], e2e: 'checkout, renewal and refund through the provider sandbox' },
  notes: 'a change that touches several apps is done when every rebuild is published',
};
const CODE_TYPES = ['FEATURE', 'BUG_FIX', 'REFACTOR', 'DEPLOY'];

/** Inline the local `$ref`s of a schema so tests/schema-validator.mjs (no $ref support) checks the whole shape. */
function deref(node, rootSchema = node) {
  if (Array.isArray(node)) return node.map((entry) => deref(entry, rootSchema));
  if (!node || typeof node !== 'object') return node;
  if (typeof node.$ref === 'string' && node.$ref.startsWith('#/')) {
    const target = node.$ref.slice(2).split('/').reduce((value, key) => value?.[key], rootSchema);
    return deref({ ...target, ...Object.fromEntries(Object.entries(node).filter(([key]) => key !== '$ref')) }, rootSchema);
  }
  return Object.fromEntries(Object.entries(node).map(([key, value]) => [key, deref(value, rootSchema)]));
}
const loadSchema = () => {
  assert.ok(existsSync(SCHEMA_FILE), 'schemas/done-definition.schema.json does not exist');
  return deref(JSON.parse(readFileSync(SCHEMA_FILE, 'utf8')));
};

/** A typed run with one change and a reviewer check after it: every close check of this run is met but the impact map. */
async function changedRun(t, type = 'FEATURE', options = {}) {
  const b = await dodBench(t, options);
  const started = await b.open(type);
  await b.change('src/report.mjs');
  await b.review();
  return Object.assign(b, { started });
}
const ok = (result, what) => assert.equal(result.status, 0, `${what}: ${result.stderr}`);
/** A CLI refusal: non-zero, and stderr names `phrase`. */
const cliRefused = (result, phrase, what) => {
  assert.notEqual(result.status, 0, `${what}: expected a refusal, got exit 0: ${result.stdout}`);
  assert.doesNotMatch(`${result.stderr}${result.stdout}`, /Unknown subcommand|^Usage:/m, `${what}: the refusal is the command's own, not an unknown subcommand or a usage text`);
  assert.match(result.stderr, phrase, what);
};

// ------------------------------------------------------------------ A1. done.json and its schema

test('A1: schemas/done-definition.schema.json exists, has an $id naming this package and its own file, and accepts the documented example', () => {
  const schema = loadSchema();
  const raw = JSON.parse(readFileSync(SCHEMA_FILE, 'utf8'));
  assert.ok(raw.$id?.includes('llm-orchestrator') && raw.$id.endsWith('/schemas/done-definition.schema.json'), `$id: ${raw.$id}`);
  assert.deepEqual(validate(schema, DONE), []);
  assert.deepEqual(validate(schema, { surfaces: [{ name: 'api', done: 'deployed', paths: ['server/**'] }] }), [], 'surfaces alone (money and notes are optional)');
});

test('A1: the schema rejects a surface with no name, paths that are not a list, and surfaces that are not a list', () => {
  const schema = loadSchema();
  assert.notDeepEqual(validate(schema, { surfaces: [{ done: 'deployed', paths: ['server/**'] }] }), [], 'a surface with no name');
  assert.notDeepEqual(validate(schema, { surfaces: [{ name: 'api', done: 'deployed', paths: 'server/**' }] }), [], 'paths as a string');
  assert.notDeepEqual(validate(schema, { surfaces: { name: 'api' } }), [], 'surfaces as an object');
  assert.notDeepEqual(validate(schema, { surfaces: [], money: { paths: 'server/payments/**' } }), [], 'money.paths as a string');
});

for (const [kind, content] of [['not JSON', '{ "surfaces": [ '], ['against the schema', JSON.stringify({ surfaces: [{ done: 42, paths: 'apps/**' }] })]]) {
  test(`A1: doctor reports a done.json that is ${kind}, and its exit status is the one of a project without the file`, async (t) => {
    const bare = await dodBench(t);
    const broken = await dodBench(t, { done: content });
    const doctor = (b) => spawnSync(process.execPath, [CLI, 'doctor', '--project', b.project, '--harness', 'claude', '--home', b.home], { encoding: 'utf8', cwd: b.project, env: { PATH: process.env.PATH, HOME: b.home, LLM_ORCHESTRATOR_STATE: b.state } });
    const control = doctor(bare);
    const result = doctor(broken);
    assert.equal(result.status, control.status, 'a malformed done.json never fails doctor on its own');
    const text = `${result.stdout}\n${result.stderr}`;
    assert.match(text, /done\.json/, 'doctor names the file');
    assert.match(text, /done\.json[^\n]*(malformed|invalid|not valid|cannot be (read|parsed)|parse)|(malformed|invalid|not valid)[^\n]*done\.json/i, 'doctor says it is malformed');
    assert.doesNotMatch(`${control.stdout}\n${control.stderr}`, /done\.json[^\n]*(malformed|invalid)/i, 'control: no file, no report');
  });
}

test('A1: a malformed done.json never blocks: with `impact none` the close goes through as in a project without the file', async (t) => {
  const b = await changedRun(t, 'FEATURE', { done: '{ "surfaces": [ ' });
  ok(await b.command(['impact', 'none', '--reason', 'one surface: the admin page']), 'impact none');
  assert.equal(await b.close(), null);
});

// ------------------------------------------------------------------ A2. the impact command

test('A2: `llm-orchestrator --help` lists impact, and `impact --help` names set, none and show', () => {
  const help = spawnSync(process.execPath, [CLI, '--help'], { encoding: 'utf8' });
  assert.match(help.stdout, /^\s+impact\s+\S/m, 'a line of the subcommand list starts with impact');
  const own = spawnSync(process.execPath, [CLI, 'impact', '--help'], { encoding: 'utf8' });
  assert.equal(own.status, 0, own.stderr);
  for (const action of ['impact set', 'impact none', 'impact show']) assert.ok(own.stdout.includes(action), `usage names ${action}`);
  for (const word of ['--surface', '--verdict', 'changed', 'unaffected', 'deferred', '--owner', '--reason']) assert.ok(own.stdout.includes(word), `usage names ${word}`);
});

test('A2: `impact set --verdict unaffected` without --reason is refused and names --reason', async (t) => {
  const b = await dodBench(t);
  await b.open();
  cliRefused(b.cli(['impact', 'set', '--surface', 'mobile', '--verdict', 'unaffected']), /--reason/, 'unaffected with no reason');
});

test('A2: `impact set --verdict deferred` without --owner is refused and names --owner; without --reason it names --reason', async (t) => {
  const b = await dodBench(t);
  await b.open();
  cliRefused(b.cli(['impact', 'set', '--surface', 'mobile', '--verdict', 'deferred', '--reason', 'the store review is the owner\'s']), /--owner/, 'deferred with no owner');
  cliRefused(b.cli(['impact', 'set', '--surface', 'mobile', '--verdict', 'deferred', '--owner', 'user']), /--reason/, 'deferred with no reason');
});

test('A2: an unknown --verdict or --owner is refused and named; `impact none` without --reason is refused', async (t) => {
  const b = await dodBench(t);
  await b.open();
  cliRefused(b.cli(['impact', 'set', '--surface', 'mobile', '--verdict', 'maybe']), /--verdict/, 'unknown verdict');
  cliRefused(b.cli(['impact', 'set', '--surface', 'mobile', '--verdict', 'deferred', '--reason', 'later', '--owner', 'robot']), /--owner/, 'unknown owner');
  cliRefused(b.cli(['impact', 'none']), /--reason/, 'none with no reason');
});

test('A2: `impact set --verdict changed` needs no reason, and `impact show --json` lists the surface with its verdict', async (t) => {
  const b = await dodBench(t);
  await b.open();
  ok(b.cli(['impact', 'set', '--surface', 'desktop', '--verdict', 'changed']), 'impact set changed');
  ok(b.cli(['impact', 'set', '--surface', 'mobile', '--verdict', 'unaffected', '--reason', 'no mobile code in this change']), 'impact set unaffected');
  const shown = b.cli(['impact', 'show', '--json']);
  ok(shown, 'impact show --json');
  const text = JSON.stringify(JSON.parse(shown.stdout));
  for (const word of ['desktop', 'changed', 'mobile', 'unaffected', 'no mobile code in this change']) assert.ok(text.includes(word), `impact show holds ${word}: ${text}`);
});

test('A2: deferred with --owner assistant adds an open task (source assistant) titled `surface <name> deferred: <reason>`', async (t) => {
  const b = await dodBench(t);
  await b.open();
  ok(b.cli(['impact', 'set', '--surface', 'mobile', '--verdict', 'deferred', '--owner', 'assistant', '--reason', 'rebuild after the desktop one']), 'deferred assistant');
  const item = b.items().find((entry) => entry.title === 'surface mobile deferred: rebuild after the desktop one');
  assert.ok(item, `no item titled "surface mobile deferred: rebuild after the desktop one": ${JSON.stringify(b.items())}`);
  assert.equal(item.kind, 'task');
  assert.equal(item.source, 'assistant');
  assert.equal(item.status, 'open');
});

test('A2: the same command with no session key is refused by the hook as unkeyed (todo_unkeyed), and nothing is recorded', async (t) => {
  const b = await changedRun(t);
  const bare = await b.shell('llm-orchestrator impact set --surface mobile --verdict deferred --owner assistant --reason "rebuild after the desktop one"');
  const reason = refusal(bare);
  assert.match(reason ?? '', /no session key/, `refused as unkeyed: ${reason ?? 'allowed'}`);
  assert.match(reason, /LLM_ORCHESTRATOR_SESSION=s1 (\S*\/)?llm-orchestrator(\.mjs)? impact set --surface mobile --verdict deferred --owner assistant/, 'the refusal gives the keyed command');
  assert.equal(bare?.hookSpecificOutput?.permissionDecision, 'deny');
  assert.equal(b.items().find((entry) => entry.title.startsWith('surface mobile deferred')), undefined, 'a refused command adds no item');
});

test('A2: the assistant-owned deferral holds `run close` (refusal names it) until the item is done', async (t) => {
  const b = await changedRun(t);
  // An assistant-owned deferral adds a work item, so the hook wants it keyed with the session; the CLI runs with that key too.
  const keyed = 'LLM_ORCHESTRATOR_SESSION=s1 llm-orchestrator impact set --surface mobile --verdict deferred --owner assistant --reason "rebuild after the desktop one"';
  assert.equal(refusal(await b.shell(keyed)), null, 'the keyed command is allowed by the hook');
  ok(b.cli(['impact', 'set', '--surface', 'mobile', '--verdict', 'deferred', '--owner', 'assistant', '--reason', 'rebuild after the desktop one']), 'deferred assistant');
  const held = await b.close();
  assert.match(held ?? '', /surface mobile deferred: rebuild after the desktop one/, `the close must be held by the assistant's deferral: ${held}`);
  const id = b.items().find((entry) => entry.title.startsWith('surface mobile deferred'))?.id;
  b.todo('done', id, '--evidence', 'mobile rebuilt and uploaded to TestFlight');
  assert.equal(await b.close(), null, 'goes through once the deferred surface is done');
});

test('A2: deferred with --owner user adds an item handed off to the user: listed by `todo list`, never holding the close, printed by `run close`', async (t) => {
  const b = await changedRun(t);
  ok(await b.command(['impact', 'set', '--surface', 'stores', '--verdict', 'deferred', '--owner', 'user', '--reason', 'store submission needs the owner account']), 'deferred user');
  const item = b.items().find((entry) => entry.title === 'surface stores deferred: store submission needs the owner account');
  assert.ok(item, `no item for the user's deferral: ${JSON.stringify(b.items())}`);
  assert.equal(item.status, 'handoff', 'handed off to the user');
  assert.match(b.todo('list').stdout, /surface stores deferred/);
  assert.equal(await b.close(), null, 'an owner-only item never holds the close');
  const closed = b.cli(['run', 'close']);
  ok(closed, 'run close');
  assert.match(closed.stdout, /surface stores deferred: store submission needs the owner account/, 'the close prints the owner-only item');
});

// ------------------------------------------------------------------ A3. the close gate

for (const type of CODE_TYPES) {
  test(`A3: a ${type} run with no impact map is refused its close; the refusal names \`impact set --surface\` and \`impact none\`, every time`, async (t) => {
    const b = await changedRun(t, type);
    for (const attempt of [1, 2]) {
      const reason = await b.close();
      assert.ok(reason, `${type} close ${attempt} must be refused with no impact map`);
      assert.match(reason, /impact/i);
      assert.match(reason, /llm-orchestrator impact set --surface/);
      assert.match(reason, /llm-orchestrator impact none/);
    }
  });
}

test('A3: `impact none --reason` settles a project without done.json: the refused close goes through', async (t) => {
  const b = await changedRun(t);
  assert.match((await b.close()) ?? '', /impact/i, 'baseline: refused with no map');
  ok(await b.command(['impact', 'none', '--reason', 'one surface: the admin page']), 'impact none');
  assert.equal(await b.close(), null);
});

test('A3: without done.json any recorded verdict is a map: one `impact set ... changed` lets the close through', async (t) => {
  const b = await changedRun(t);
  ok(await b.command(['impact', 'set', '--surface', 'admin', '--verdict', 'changed']), 'impact set');
  assert.equal(await b.close(), null);
});

test('A3: with done.json, a listed surface with no verdict holds the close; the refusal names it and the command for it', async (t) => {
  const b = await changedRun(t, 'FEATURE', { done: DONE });
  ok(await b.command(['impact', 'set', '--surface', 'desktop', '--verdict', 'changed']), 'desktop');
  ok(await b.command(['impact', 'set', '--surface', 'mobile', '--verdict', 'unaffected', '--reason', 'no mobile code in this change']), 'mobile');
  const reason = await b.close();
  assert.ok(reason, 'the site surface has no verdict: the close must be refused');
  assert.match(reason, /\bsite\b/, 'the unsettled surface is named');
  assert.match(reason, /impact set --surface/, 'the command to settle it is named');
  ok(await b.command(['impact', 'set', '--surface', 'site', '--verdict', 'deferred', '--owner', 'user', '--reason', 'the owner publishes the site']), 'site');
  assert.equal(await b.close(), null, 'every listed surface has a verdict');
});

for (const [kind, args] of [['light', ['--light', '--type', 'BUG_FIX']], ['trivial', ['--trivial', 'typo']]]) {
  test(`A3: a ${kind} run is never held for the impact map, even with done.json`, async (t) => {
    const b = await dodBench(t, { done: DONE });
    await b.openSmall(args);
    const reason = await b.close();
    assert.doesNotMatch(reason ?? '', /impact/i, `a ${kind} run is not held for the map: ${reason}`);
    assert.equal(reason, null);
  });
}

test('A3: an INVESTIGATION run is never held for the impact map', async (t) => {
  const b = await dodBench(t, { done: DONE });
  await b.open('INVESTIGATION', { text: 'investigate why the nightly export of the usage report is slow on large accounts', shards: 1 });
  assert.doesNotMatch((await b.close()) ?? '', /impact/i);
});

test('A3: `impact` is a skippable gate check; `tools skip impact` is refused before an answered question and waives the map after one', async (t) => {
  assert.ok(skippableIds().includes('impact'), `"impact" is not a skippable check: ${skippableIds().join(', ')}`);
  const b = await changedRun(t);
  assert.match((await b.close()) ?? '', /impact/i, 'baseline: held');
  assert.match(String((await b.shell('llm-orchestrator tools skip impact --reason "no"').then((answer) => answer?.hookSpecificOutput?.permissionDecisionReason)) ?? ''), /question/i, 'the waiver before any question is refused');
  await b.answer('Close this run without an impact map?');
  const waiver = await b.command(['tools', 'skip', 'impact', '--reason', 'the user said the change has one surface']);
  assert.equal(waiver.hook?.hookSpecificOutput?.permissionDecision === 'deny' ? waiver.hook.hookSpecificOutput.permissionDecisionReason : null, null, 'the waiver after the answer is allowed');
  ok(waiver, 'tools skip impact');
  assert.equal(await b.close(), null, 'waived for this run');
});

test('A3: the `run start` brief prints the done definition from done.json (every surface and what done means for it)', async (t) => {
  const b = await dodBench(t, { done: DONE });
  const started = await b.open();
  for (const surface of DONE.surfaces) {
    assert.ok(started.stdout.includes(surface.name), `the brief names ${surface.name}: ${started.stdout}`);
    assert.ok(started.stdout.includes(surface.done), `the brief says what done is for ${surface.name}`);
  }
});

test('A3: the `run close` output prints the surface table: each surface with its verdict and reason', async (t) => {
  const b = await changedRun(t, 'FEATURE', { done: DONE });
  ok(await b.command(['impact', 'set', '--surface', 'desktop', '--verdict', 'changed']), 'desktop');
  ok(await b.command(['impact', 'set', '--surface', 'mobile', '--verdict', 'unaffected', '--reason', 'no mobile code in this change']), 'mobile');
  ok(await b.command(['impact', 'set', '--surface', 'site', '--verdict', 'deferred', '--owner', 'user', '--reason', 'the owner publishes the site']), 'site');
  assert.equal(await b.close(), null, 'setup: settled');
  const closed = b.cli(['run', 'close']);
  ok(closed, 'run close');
  const rows = closed.stdout.split('\n');
  for (const [surface, verdict, reason] of [['desktop', 'changed', null], ['mobile', 'unaffected', 'no mobile code in this change'], ['site', 'deferred', 'the owner publishes the site']]) {
    const row = rows.find((line) => line.includes(surface) && line.includes(verdict));
    assert.ok(row, `no line of the close output holds ${surface} and ${verdict}:\n${closed.stdout}`);
    if (reason) assert.ok(row.includes(reason), `the ${surface} line carries its reason: ${row}`);
  }
});

// ------------------------------------------------------------------ A4. findings after an APPROVE go on the list and hold the close

test('A4: `review record --verdict APPROVE --findings 2` is refused: any finding is a BLOCK fixed in the next round; never "next run"', async (t) => {
  const b = await dodBench(t);
  await b.open();
  const recorded = b.cli(['review', 'record', '--verdict', 'APPROVE', '--findings', '2']);
  assert.equal(recorded.status, 1, `an APPROVE with findings is refused: ${recorded.stdout}`);
  assert.doesNotMatch(recorded.stderr, /next run/i);
  assert.match(recorded.stderr, /--verdict BLOCK --findings N/);
  assert.doesNotMatch(recorded.stderr, /todo drop <id>/, 'a non-defect is never added as a review item to be dropped');
  assert.match(recorded.stderr, /review text/, 'a non-defect is said in the review text and left out of the count');
  assert.match(recorded.stderr, /--owner user/, 'the only handoff names the user as its owner');
});

/** An APPROVE with findings as an older version recorded it: the CLI refuses one now, a ledger may still hold it. */
function legacyApproveFindings(b, findings) {
  const path = join(b.project, '.orchestrator-run', 'decisions.jsonl');
  const entries = readFileSync(path, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line));
  const last = entries.findLast((entry) => entry.kind === 'verdict' && entry.verdict === 'APPROVE');
  assert.ok(last, 'an APPROVE was recorded');
  last.findings = findings;
  writeFileSync(path, `${entries.map((entry) => JSON.stringify(entry)).join('\n')}\n`);
}

test('A4: an older APPROVE with findings still holds `run close` while its findings outnumber the finding items added in the run, naming `todo add --kind finding`', async (t) => {
  const b = await changedRun(t);
  // The map is settled first so the only thing left to hold the close is the findings (its own status is pinned by A2/A3).
  await b.command(['impact', 'none', '--reason', 'one surface: the admin page']);
  ok(await b.command(['review', 'record', '--verdict', 'APPROVE']), 'review record');
  legacyApproveFindings(b, 2);
  const first = await b.close();
  assert.ok(first, 'two findings recorded, none on the list: the close must be refused');
  assert.match(first, /todo add --kind finding/);
  assert.match(first, /\b2\b/, 'the refusal says how many are missing');
  b.todo('add', '--kind', 'finding', '--source', 'review', '--title', 'rename the export helper');
  await ageTodoItems(b.project);
  b.todo('done', 't1', '--evidence', 'renamed; the suite passes');
  const second = await b.close();
  assert.match(second ?? '', /todo add --kind finding/, `one of two findings on the list: still refused: ${second}`);
  b.todo('add', '--kind', 'finding', '--source', 'review', '--title', 'the CSV header lacks the unit');
  await ageTodoItems(b.project);
  b.todo('done', 't2', '--evidence', 'header carries the unit; the suite passes');
  assert.equal(await b.close(), null, 'both findings are on the list and settled');
});

test('A4 control: an APPROVE with no findings does not hold the close', async (t) => {
  const b = await changedRun(t);
  ok(await b.command(['impact', 'none', '--reason', 'one surface: the admin page']), 'impact none');
  ok(await b.command(['review', 'record', '--verdict', 'APPROVE', '--findings', '0']), 'review record');
  assert.equal(await b.close(), null);
});
