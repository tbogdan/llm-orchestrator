// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// Backlog minors: whose open items ask for --impact, the item cap per session, closing another session's item, the flow
// estimate taking the same terms as `route --phase`, and a blocked routing (not a throw) for an unknown risk-floor area.
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { buildShardRouting, buildShardContracts, SHARD_ROUTING_FIELDS } from '../lib/dispatch-contract.mjs';
import * as todo from '../lib/todo.mjs';

const { MAX_PENDING, MAX_PENDING_TOTAL } = todo;

const REPO = join(import.meta.dirname, '..');
const TODO = join(REPO, 'bin', 'todo.mjs');
const ROUTE = join(REPO, 'bin', 'route.mjs');

async function bench(t) {
  const root = await mkdtemp(join(tmpdir(), 'backlog-todo-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const [project, home] = ['project', 'home'].map((name) => join(root, name));
  await Promise.all([mkdir(join(project, '.git'), { recursive: true }), mkdir(home)]);
  const base = { PATH: process.env.PATH, HOME: home, LLM_ORCHESTRATOR_STATE: join(home, 'state') };
  const call = (session, ...args) => spawnSync(process.execPath, [TODO, ...args, '--project', project], {
    encoding: 'utf8', env: session ? { ...base, LLM_ORCHESTRATOR_SESSION: session } : base,
  });
  const ok = (session, ...args) => {
    const result = call(session, ...args);
    assert.equal(result.status, 0, `todo ${args.join(' ')}: ${result.stderr}`);
    return result;
  };
  const file = join(project, '.orchestrator-run', 'todo.json');
  const items = async () => JSON.parse(await readFile(file, 'utf8')).items;
  const add = (session, title, ...extra) => call(session, 'add', '--kind', 'finding', '--source', 'check', '--title', title, ...extra);
  const task = (session, title, ...extra) => call(session, 'add', '--kind', 'task', '--title', title, ...extra);
  /** Fill the list with open findings without spawning a process per item: `count` copies keyed like the item `from`. */
  const fill = async (from, count) => {
    const data = JSON.parse(await readFile(file, 'utf8'));
    const model = data.items.find((entry) => entry.id === from);
    for (let index = 0; index < count; index += 1) data.items.push({ ...model, id: `t${data.next + index}` });
    data.next += count;
    await writeFile(file, JSON.stringify(data));
  };
  return { call, ok, add, task, items, fill, file };
}

// ---- --impact asks only about this session's items -------------------------------------------------------------------

test('a task from the user needs no --impact when only another session has open items', async (t) => {
  const { add, task } = await bench(t);
  add('s1', 'seen by s1');
  const result = task('s2', 'the request of s2');
  assert.equal(result.status, 0, result.stderr);
});

test('a task from the user needs no --impact when only items with no session key are open and the caller has one', async (t) => {
  const { add, task } = await bench(t);
  add(null, 'unkeyed');
  const result = task('s2', 'the request of s2');
  assert.equal(result.status, 0, result.stderr);
});

test('a task from the user still needs --impact while its own session has an open item', async (t) => {
  const { add, task } = await bench(t);
  add('s1', 'seen by s1');
  const result = task('s1', 'the second request');
  assert.equal(result.status, 1);
  assert.match(result.stderr, /--impact/);
});

// ---- the cap -----------------------------------------------------------------------------------------------------------

test('the item cap is per session: a full list of one session does not stop another', async (t) => {
  const { add, ok, fill } = await bench(t);
  ok('s1', 'add', '--kind', 'finding', '--title', 'first');
  await fill('t1', MAX_PENDING - 1);
  const full = add('s1', 'one too many');
  assert.equal(full.status, 1);
  assert.match(full.stderr, new RegExp(`${MAX_PENDING}`));
  const other = add('s2', 'another session');
  assert.equal(other.status, 0, other.stderr);
});

test('a global ceiling holds across sessions', async (t) => {
  const { add, ok, fill } = await bench(t);
  assert.ok(MAX_PENDING_TOTAL > MAX_PENDING);
  ok('s1', 'add', '--kind', 'finding', '--title', 'first');
  await fill('t1', MAX_PENDING_TOTAL - 1);
  const result = add('s2', 'over the ceiling');
  assert.equal(result.status, 1);
  assert.match(result.stderr, new RegExp(`${MAX_PENDING_TOTAL}`));
});

// ---- another session's items -------------------------------------------------------------------------------------------

const ACTIONS = [['done', ['--evidence'], 'done'], ['drop', ['--reason'], 'dropped'], ['handoff', ['--owner', 'user', '--reason'], 'handoff']];

for (const [action, flag, status] of ACTIONS) {
  test(`${action} refuses another session's item and names --other-session`, async (t) => {
    const { add, call, items } = await bench(t);
    add('s1', 'owned by s1');
    const result = call('s2', action, 't1', ...flag, 'checked');
    assert.equal(result.status, 1, result.stdout);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /--other-session/);
    assert.equal(result.stderr.trim().split('\n').length, 1);
    assert.equal((await items())[0].status, 'open');
  });

  test(`${action} --other-session closes another session's item`, async (t) => {
    const { add, ok, items } = await bench(t);
    add('s1', 'owned by s1');
    ok('s2', action, 't1', ...flag, 'checked', '--other-session');
    assert.equal((await items())[0].status, status);
  });

  test(`${action}: an item with no session key stays closable, and the owner needs no flag`, async (t) => {
    const { add, ok, items } = await bench(t);
    add(null, 'unkeyed');
    add('s1', 'owned by s1');
    ok('s2', action, 't1', ...flag, 'checked');
    ok('s1', action, 't2', ...flag, 'checked');
    assert.deepEqual((await items()).map((item) => item.status), [status, status]);
  });

  test(`${action}: a command with no session key cannot be told apart from the owner and needs no flag`, async (t) => {
    const { add, ok, items } = await bench(t);
    add('s1', 'owned by s1');
    ok(null, action, 't1', ...flag, 'checked');
    assert.equal((await items())[0].status, status);
  });
}

test('todo --help names --other-session', () => {
  const result = spawnSync(process.execPath, [TODO, '--help'], { encoding: 'utf8' });
  assert.match(result.stdout, /--other-session/);
});

// ---- route --flow takes the terms route --phase takes ------------------------------------------------------------------

function route(...args) {
  const result = spawnSync(process.execPath, [ROUTE, ...args, '--json'], { encoding: 'utf8' });
  assert.ok([0, 2].includes(result.status), result.stderr);
  return JSON.parse(result.stdout);
}

/** The seat `route --phase` gives a phase: the equal-score swap, or the first admitted row. */
const phaseSeat = (single) => single.equal_score.swap ?? single.ranked_models.find((row) => !row.excluded_reason) ?? null;

const TERMS = [
  ['no terms', ['--harness', 'claude']],
  ['a step-up', ['--harness', 'claude', '--step-up']],
  ['a review streak', ['--harness', 'claude', '--role', 'backend-fixer', '--review-streak', '3']],
  ['a quality profile with an area', ['--harness', 'claude', '--profile', 'quality', '--area', 'auth']],
  ['an economy profile', ['--harness', 'codex', '--profile', 'economy', '--role', 'backend-fixer']],
  ['a cheap read-only role', ['--harness', 'claude', '--role', 'explore', '--cheap-read-only']],
  ['a reviewer role', ['--harness', 'claude', '--role', 'code-reviewer', '--complexity', 'COMPLEX']],
  ['a kind and a long context', ['--harness', 'claude', '--kind', 'standard_implementation', '--context-tokens', '500000']],
];

for (const task of ['BUG_FIX', 'FEATURE']) {
  for (const [name, terms] of TERMS) {
    test(`route --flow ${task} with ${name}: every phase equals route --phase`, () => {
      const flow = route('--task', task, '--flow', ...terms);
      // The flow seats a review phase on a model other than the writer's; a single dispatch is told who wrote.
      const writerAt = flow.phases.findIndex((phase) => ['implementation', 'fix', 'change', 'migration'].includes(phase.phase));
      const writer = writerAt >= 0 ? flow.phases[writerAt].model : null;
      const writerEffort = writerAt >= 0 ? flow.phases[writerAt].effort ?? null : null;
      for (const [index, phase] of flow.phases.entries()) {
        const single = route('--task', task, '--phase', phase.phase, ...terms, ...(phase.roles.every((role) => role === 'code-reviewer') && !terms.includes('--role') ? ['--role', 'code-reviewer'] : []), ...(writer && index > writerAt ? ['--writer-model', writer, ...(writerEffort ? ['--writer-effort', writerEffort] : [])] : []));
        const seat = phaseSeat(single);
        assert.equal(phase.pair, single.pair, `${phase.phase} pair`);
        assert.equal(phase.model, seat?.model ?? null, `${phase.phase} model`);
        assert.equal(phase.effort, seat?.effort ?? null, `${phase.phase} effort`);
      }
    });
  }
}

test('route --flow takes a step-up into the phases (it is not ignored)', () => {
  const plain = route('--task', 'FEATURE', '--flow', '--harness', 'claude');
  const stepped = route('--task', 'FEATURE', '--flow', '--harness', 'claude', '--step-up');
  assert.notDeepEqual(stepped.phases.map((phase) => phase.pair), plain.phases.map((phase) => phase.pair));
});

// ---- an unknown risk-floor area ----------------------------------------------------------------------------------------

test('buildShardRouting returns a blocked routing for an unknown risk-floor area', () => {
  const routing = buildShardRouting({ shard_id: 'p1', area: 'nope' }, { harness: 'claude' });
  assert.match(routing.blocked, /Unknown risk-floor area: nope/);
  for (const field of SHARD_ROUTING_FIELDS) assert.ok(field in routing, field);
  assert.equal(routing.model_requested, null);
  assert.equal(routing.model_effective, null);
  assert.equal(routing.effort_effective, null);
  assert.equal(routing.review_model_effective, null);
  assert.equal(routing.est_usd_per_task, null);
  assert.match(routing.selection_reason, /Unknown risk-floor area: nope/);
});

test('a flow with one unknown area keeps its other shards and lists the blocked one', () => {
  const routed = buildShardContracts({ task_type: 'FEATURE', plan_shards: [{ shard_id: 'bad', area: 'nope' }, { shard_id: 'good', area: 'auth' }] }, { harness: 'claude' });
  assert.deepEqual(routed.ledger.blocked_shards, ['bad']);
  assert.ok(routed.shards[1].routing.model_effective);
});
