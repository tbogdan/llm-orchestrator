// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// The frontier cap resets every week: its window is the calendar week that starts Monday 00:00 UTC, one count for every
// tier F model, and a line with no readable past time counts in the current week.
import './state-preload.mjs';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { budgetStatus, checkDispatch, loadLearning, readDispatches, repeatCount, signatureHash, spendDispatch, windowOf } from '../lib/budget.mjs';
import { FRONTIER_SWAP_REGISTRY, fixture } from './dispatch-fixture.mjs';

const config = loadLearning();
const DAY = 24 * 60 * 60 * 1000;
const MONDAY = Date.parse('2026-12-14T00:00:00.000Z');
const SUNDAY_END = MONDAY - 1;
const NEXT_SUNDAY_END = MONDAY + 7 * DAY - 1;
const F = { tier: 'F', kind: 'task' };
const S = { tier: 'S', kind: 'task' };
const E = { tier: 'F', kind: 'exploration' };
const lines = (count, record, at) => Array.from({ length: count }, () => ({ ...record, ...(at === undefined ? {} : { at: typeof at === 'number' ? new Date(at).toISOString() : at }) }));

const project = async (t) => {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'budget-week-')));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
};

test('a cap spent on Sunday 23:59:59.999 UTC is free on Monday 00:00 UTC', async (t) => {
  const root = await project(t);
  const spend = (now) => spendDispatch({ project: root, ...F, now }, config);
  await spend(SUNDAY_END);
  await spend(SUNDAY_END);
  const refused = await spend(SUNDAY_END);
  assert.equal(refused.recorded, null);
  assert.match(refused.reason, /this week.*cap 10%.*2026-12-14 00:00 UTC/);
  const records = await readDispatches(root, config);
  assert.equal(checkDispatch(records, F, config, { now: MONDAY }).allowed, true);
  assert.equal(budgetStatus(records, config, { now: MONDAY }).frontier.count, 0);
  const monday = await spend(MONDAY);
  assert.equal(monday.recorded.at, '2026-12-14T00:00:00.000Z');
  assert.equal(monday.status.frontier.count, 1);
  assert.equal(monday.status.dispatches, 1);
  assert.equal(monday.status.window, 'week');
  assert.equal(monday.status.window_start, '2026-12-14T00:00:00.000Z');
  assert.equal(monday.status.resets_at, '2026-12-21T00:00:00.000Z');
});

test('Monday\'s lines still count the next Sunday, also with more than 100 later dispatches, by the real share', () => {
  const records = [...lines(17, F, MONDAY), ...lines(150, S, MONDAY + DAY)];
  const status = budgetStatus(records, config, { now: NEXT_SUNDAY_END });
  assert.equal(status.dispatches, 167);
  assert.equal(status.frontier.count, 17);
  assert.equal(status.frontier.share, 0.102);
  const check = checkDispatch(records, F, config, { now: NEXT_SUNDAY_END });
  assert.equal(check.allowed, false);
  assert.match(check.reason, /of 168 dispatches/);
  assert.equal(checkDispatch(records, F, config, { now: NEXT_SUNDAY_END + 1 }).allowed, true);
});

test('two tier F models of two providers share one count', () => {
  const registry = JSON.parse(readFileSync(new URL('../models/top-models.json', import.meta.url), 'utf8'));
  const frontier = registry.models.filter((model) => model.tier === 'F');
  const first = frontier[0];
  const second = frontier.find((model) => model.provider !== first.provider);
  assert.ok(second, 'the registry has tier F models of two providers');
  const records = [{ ...F, model: first.key }, { ...F, model: second.key }].map((record) => ({ ...record, at: new Date(MONDAY).toISOString() }));
  const check = checkDispatch(records, F, config, { now: MONDAY + DAY });
  assert.equal(check.status.frontier.count, 2);
  assert.equal(check.allowed, false);
});

test('a line with a missing, unparsable or future time counts in the current week', () => {
  const damaged = [undefined, null, '', 'yesterday', '1', 0, 1, {}, '2026-12-01', '2027-03-01T00:00:00.000Z'];
  const records = damaged.map((at) => (at === undefined ? { ...F } : { ...F, at }));
  assert.equal(windowOf(records, config, { now: MONDAY }).length, damaged.length);
  // A readable past time with an offset is read as the instant it names.
  assert.equal(windowOf([{ ...F, at: '2026-12-14T01:00:00+02:00' }], config, { now: MONDAY }).length, 0);
  assert.equal(windowOf([{ ...F, at: '2026-12-14T00:00:00Z' }], config, { now: MONDAY }).length, 1);
});

test('the week runs over a year boundary', () => {
  const now = Date.parse('2027-01-01T12:00:00Z');
  const records = [...lines(1, F, '2026-12-27T23:59:59.999Z'), ...lines(1, F, '2026-12-28T00:00:00.000Z'), ...lines(1, F, '2026-12-31T23:59:59.999Z')];
  const status = budgetStatus(records, config, { now });
  assert.equal(status.frontier.count, 2);
  assert.equal(status.window_start, '2026-12-28T00:00:00.000Z');
  assert.equal(status.resets_at, '2027-01-04T00:00:00.000Z');
});

test('the exploration gap is read across the week start, and repeats across every week', () => {
  const signature = 'FEATURE/plan/api-crud';
  const before = [...lines(1, { ...E, signature: signatureHash(signature) }, SUNDAY_END)];
  const at = (records) => checkDispatch(records, E, config, { now: MONDAY + DAY });
  const refused = at(before);
  assert.equal(refused.allowed, false);
  assert.match(refused.reason, /0 dispatches ago \(minimum gap/);
  assert.equal(refused.status.exploration.count, 0);
  const spaced = at([...before, ...lines(config.budget.exploration_min_gap, S, MONDAY)]);
  assert.equal(spaced.allowed, true, spaced.reason);
  assert.equal(spaced.status.exploration.since_last, config.budget.exploration_min_gap);
  assert.equal(repeatCount(before, signature), 1, 'strategy learning reads the whole ledger');
});

test('an unknown window value fails loudly, never as "no cap"', () => {
  for (const window of [undefined, 100, 'month', 'rolling']) {
    const broken = { ...config, budget: { ...config.budget, window } };
    assert.throws(() => budgetStatus([], broken), /budget\.window/, String(window));
  }
});

test('budget check, spend, status, dry run and route give one answer when the only frontier work is last week\'s', async (t) => {
  const f = await fixture(t, { registry: FRONTIER_SWAP_REGISTRY });
  await mkdir(join(f.project, '.orchestrator-run'), { recursive: true });
  const old = lines(30, F, Date.now() - 7 * DAY);
  await writeFile(join(f.project, '.orchestrator-run', 'dispatches.jsonl'), old.map((record) => `${JSON.stringify(record)}\n`).join(''));
  const cli = (args) => f.run('llm-orchestrator.mjs', args);
  const budget = (args) => cli(['budget', ...args, '--project', f.project]);

  const status = JSON.parse(budget(['status', '--json']).stdout);
  assert.equal(status.dispatches, 0);
  assert.equal(status.frontier.count, 0);
  assert.equal(status.window, 'week');
  assert.match(budget(['status']).stdout, /this week.*resets \d{4}-\d{2}-\d{2} 00:00 UTC/);
  assert.equal(budget(['check', '--tier', 'F', '--kind', 'task']).status, 0);

  const seat = ['--task', 'BUG_FIX', '--phase', 'fix', '--role', 'code-reviewer', '--area', 'security', '--harness', 'claude'];
  const routed = f.run('route.mjs', [...seat, '--frontier', `${status.frontier.count}/${status.dispatches}`, '--json']);
  const swap = JSON.parse(routed.stdout).equal_score.swap;
  assert.equal(swap?.tier, 'F', 'setup: with room under the cap route takes the swap onto tier F');
  const dispatch = (extra) => cli(['dispatch', '--task-type', 'BUG_FIX', ...seat.slice(2, -2), '--harness', 'claude', '--json', ...extra, '--project', f.project]);
  const dry = JSON.parse(dispatch(['--dry-run']).stdout);
  assert.equal(dry.dispatch.equal_score?.seat?.tier, 'F');
  const real = JSON.parse(dispatch([]).stdout);
  assert.equal(real.budget.kind, 'equal-score');
  assert.equal(real.dispatch.model, dry.dispatch.model);
  assert.equal(budget(['spend', '--tier', 'F', '--kind', 'task']).status, 0);
  const written = (await readFile(join(f.project, '.orchestrator-run', 'dispatches.jsonl'), 'utf8')).split('\n').filter(Boolean);
  assert.equal(written.length, old.length + 2);
});
