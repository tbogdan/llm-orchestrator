// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// An equal-score swap onto the frontier tier that is cheaper than the mapped seat is the economical variant the algorithm
// picked: it is recorded under its own ledger kind (`equal-score`), never refused by the frontier cap, and left out of the
// frontier count the cap and the exploration headroom read. It stays a dispatch of the window total. The kind is no free
// pass: it is valid only on the frontier tier and only with the evidence of the swap (`--swapped-from`, `--saves`).
//
// Everything runs through the real CLI in a temp project (never this repository's ledger). The swap itself comes from the
// real registry: BUG_FIX `fix` of `backend-fixer` in the `security` area maps opus high and swaps to fable low. The first
// test fixes that precondition, so a registry change that removes the swap fails there and not in a confusing place.
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { fixture } from './dispatch-fixture.mjs';

const FIX = ['--task-type', 'BUG_FIX', '--phase', 'fix', '--role', 'llm-orchestrator:backend-fixer', '--area', 'security'];
const EVIDENCE = ['--swapped-from', 'claude-opus-5-5:high', '--saves', '0.3675'];

const cli = (f, args) => f.run('llm-orchestrator.mjs', args);
const budget = (f, args) => cli(f, ['budget', ...args, '--project', f.project]);
const status = (f) => JSON.parse(budget(f, ['status', '--json']).stdout);
const ledger = async (f) => (await readFile(join(f.project, '.orchestrator-run', 'dispatches.jsonl'), 'utf8')).split('\n').filter(Boolean).map((line) => JSON.parse(line));
const dispatch = (f, extra = [], { dry = true } = {}) => {
  const run = cli(f, ['dispatch', ...FIX, '--harness', 'claude', '--json', ...(dry ? ['--dry-run'] : []), ...extra, '--project', f.project]);
  assert.equal(run.status, 0, run.stderr);
  return JSON.parse(run.stdout);
};
/** Spend frontier `task` dispatches until the cap refuses one more (the way every other test fills it). */
function spendCap(f) {
  for (let index = 0; index < 30; index += 1) {
    if (budget(f, ['check', '--tier', 'F', '--kind', 'task']).status === 2) return index;
    const spent = budget(f, ['spend', '--tier', 'F', '--kind', 'task', '--task', `earlier-${index}`]);
    assert.equal(spent.status, 0, spent.stderr);
  }
  assert.fail('setup: the frontier cap never ran out');
}

test('precondition: the security BUG_FIX fix seat swaps opus high for fable low, which is cheaper and on tier F', async (t) => {
  const f = await fixture(t);
  const d = dispatch(f).dispatch;
  assert.equal(d.equal_score.applied, true, 'the registry no longer swaps this seat; pick another seat for these tests');
  assert.equal(d.equal_score.seat.tier, 'F');
  assert.notEqual(d.tier, 'F', 'the routed pair is below the frontier tier');
  assert.ok(d.equal_score.seat.saved_usd > 0);
  assert.match(d.model, /fable/);
});

test('with the frontier cap spent the swap is kept, recorded as kind equal-score with its evidence, and not counted', async (t) => {
  const f = await fixture(t);
  spendCap(f);
  const before = status(f);
  assert.equal(before.frontier.allowed, false, 'setup: the cap is spent');
  const out = dispatch(f, [], { dry: false });
  assert.match(out.dispatch.model, /fable/, 'the swapped seat is kept, not dropped');
  assert.equal(out.budget.recorded, true);
  assert.equal(out.budget.kind, 'equal-score');
  assert.equal(out.dispatch.equal_score.applied, true);
  assert.ok(!out.notes.some((note) => /frontier budget/.test(note)), `no refusal note: ${out.notes}`);
  assert.ok(!out.dispatch.why.some((line) => /dropped|would be refused/.test(line)), `no drop line: ${out.dispatch.why}`);
  const lines = await ledger(f);
  const line = lines.at(-1);
  assert.equal(line.kind, 'equal-score');
  assert.equal(line.tier, 'F');
  assert.match(line.model, /fable/);
  assert.deepEqual(line.swapped_from, { model: out.dispatch.equal_score.mapped.api_id, effort: out.dispatch.equal_score.mapped.effort });
  assert.equal(line.saves_usd, out.dispatch.equal_score.seat.saved_usd);
  const after = status(f);
  assert.equal(after.frontier.count, before.frontier.count, 'the swap is outside the frontier count');
  assert.equal(after.dispatches, before.dispatches + 1, 'but it is a dispatch of the window total');
  assert.equal(after.equal_score.count, 1);
  assert.equal(after.equal_score.saved_usd, out.dispatch.equal_score.seat.saved_usd);
  assert.equal(after.tiers.F, before.tiers.F + 1, 'the tier row still says where it ran');
});

test('swaps never use up the cap: many of them leave the frontier count, the cap and the exploration headroom as they were', async (t) => {
  const f = await fixture(t);
  const empty = status(f);
  for (let index = 0; index < 6; index += 1) {
    const spent = budget(f, ['spend', '--tier', 'F', '--kind', 'equal-score', ...EVIDENCE, '--task', `swap-${index}`]);
    assert.equal(spent.status, 0, spent.stderr);
  }
  const after = status(f);
  assert.equal(after.dispatches, 6);
  assert.equal(after.frontier.count, 0);
  assert.equal(after.frontier.allowed, true, after.frontier.reason ?? '');
  assert.equal(after.equal_score.count, 6);
  // The same ledger with the lines counted as frontier work would have no headroom left: the control.
  const control = await fixture(t);
  for (let index = 0; index < 6; index += 1) budget(control, ['spend', '--tier', 'F', '--kind', 'task', '--task', `c-${index}`]);
  assert.equal(status(control).frontier.allowed, false, 'control: six frontier tasks do spend the cap');
  assert.equal(status(control).exploration.allowed, false, 'control: and take the exploration headroom away');
  assert.equal(after.exploration.allowed, empty.exploration.allowed, `exploration headroom is as it was: ${after.exploration.reason}`);
  assert.equal(after.exploration.allowed, true);
});

test('old ledger lines (kind task, tier F) keep counting against the cap', async (t) => {
  const f = await fixture(t);
  budget(f, ['spend', '--tier', 'F', '--kind', 'task', '--task', 'old']);
  assert.equal(status(f).frontier.count, 1);
});

test('the real dispatch, its dry run and route.mjs seat the same model whatever the cap state', async (t) => {
  const f = await fixture(t);
  const seats = [];
  const seat = (out) => `${out.dispatch.model} ${out.dispatch.effort}`;
  const route = () => {
    const run = f.run('route.mjs', ['--task', 'BUG_FIX', '--phase', 'fix', '--role', 'backend-fixer', '--area', 'security', '--harness', 'claude', '--json']);
    assert.equal(run.status, 0, run.stderr);
    const swap = JSON.parse(run.stdout).equal_score.swap;
    return `${swap.api_id} ${swap.effort}`;
  };
  seats.push(['open dry', seat(dispatch(f))], ['open route', route()]);
  spendCap(f);
  seats.push(['spent dry', seat(dispatch(f))], ['spent route', route()], ['spent real', seat(dispatch(f, [], { dry: false }))]);
  for (const [name, value] of seats) assert.equal(value, seats[0][1], `${name}: ${value} is not ${seats[0][1]}`);
  const dry = dispatch(f);
  assert.ok(!dry.dispatch.why.some((line) => /would be refused|dropped/.test(line)), 'a dry run no longer says the swap would be refused');
});

test('open cap: the real dispatch writes the same swap line and does not count it as frontier work', async (t) => {
  const f = await fixture(t);
  const out = dispatch(f, [], { dry: false });
  assert.equal(out.budget.kind, 'equal-score');
  assert.equal(out.budget.frontier.count, 0, JSON.stringify(out.budget));
  assert.equal(status(f).frontier.count, 0);
});

test('a genuine tier F route is still counted and refused by the cap (the swap rule does not touch it)', async (t) => {
  const f = await fixture(t);
  spendCap(f);
  const refused = budget(f, ['spend', '--tier', 'F', '--kind', 'task']);
  assert.equal(refused.status, 2);
  const advisor = budget(f, ['spend', '--tier', 'F', '--kind', 'advisor']);
  assert.equal(advisor.status, 0, 'the advisor is outside the cap: it is never refused by it, and not counted');
  const exploration = budget(f, ['spend', '--tier', 'F', '--kind', 'exploration']);
  assert.equal(exploration.status, 2, 'an exploratory upgrade is still refused when the cap is spent');
});

// ------------------------------------------------------------------ the kind is no free pass
const abuse = [
  ['a tier below the frontier', ['--tier', 'X', '--kind', 'equal-score', ...EVIDENCE], /tier F|frontier tier/],
  ['tier W', ['--tier', 'W', '--kind', 'equal-score', ...EVIDENCE], /tier F|frontier tier/],
  ['no evidence at all', ['--tier', 'F', '--kind', 'equal-score'], /--swapped-from/],
  ['no saving', ['--tier', 'F', '--kind', 'equal-score', '--swapped-from', 'claude-opus-5-5:high'], /--saves/],
  ['no replaced seat', ['--tier', 'F', '--kind', 'equal-score', '--saves', '0.3'], /--swapped-from/],
  ['a zero saving', ['--tier', 'F', '--kind', 'equal-score', '--swapped-from', 'claude-opus-5-5:high', '--saves', '0'], /--saves/],
  ['a negative saving', ['--tier', 'F', '--kind', 'equal-score', '--swapped-from', 'claude-opus-5-5:high', '--saves', '-1'], /--saves/],
  ['a saving that is no number', ['--tier', 'F', '--kind', 'equal-score', '--swapped-from', 'claude-opus-5-5:high', '--saves', 'a-lot'], /--saves/],
  ['a replaced seat that is the seat itself', ['--tier', 'F', '--kind', 'equal-score', '--swapped-from', 'claude-fable-5-2:low', '--saves', '0.3', '--model', 'claude-fable-5-2', '--effort', 'low'], /names the seat this dispatch runs on/],
  ['evidence on a kind that is not equal-score', ['--tier', 'F', '--kind', 'task', ...EVIDENCE], /equal-score/],
];
for (const action of ['spend', 'record', 'check']) {
  for (const [what, args, message] of abuse) {
    test(`budget ${action} refuses the equal-score kind with ${what}`, async (t) => {
      const f = await fixture(t);
      const run = budget(f, [action, ...args]);
      assert.equal(run.status, 1, `${run.stdout}${run.stderr}`);
      assert.match(run.stderr, message);
      assert.deepEqual(status(f).dispatches, 0, 'nothing was written');
    });
  }
}

test('a valid equal-score line is accepted by spend, record and check on tier F, and keeps its evidence on the line', async (t) => {
  const f = await fixture(t);
  assert.equal(budget(f, ['check', '--tier', 'F', '--kind', 'equal-score', ...EVIDENCE]).status, 0);
  assert.equal(budget(f, ['spend', '--tier', 'F', '--kind', 'equal-score', ...EVIDENCE]).status, 0);
  assert.equal(budget(f, ['record', '--tier', 'F', '--kind', 'equal-score', ...EVIDENCE]).status, 0);
  const [first, second] = await ledger(f);
  for (const line of [first, second]) {
    assert.equal(line.kind, 'equal-score');
    assert.deepEqual(line.swapped_from, { model: 'claude-opus-5-5', effort: 'high' });
    assert.equal(line.saves_usd, 0.3675);
  }
});

test('budget status shows the swaps apart from the frontier count', async (t) => {
  const f = await fixture(t);
  budget(f, ['spend', '--tier', 'F', '--kind', 'equal-score', ...EVIDENCE]);
  const text = budget(f, ['status']).stdout;
  assert.match(text, /Frontier: 0 /);
  assert.match(text, /Equal-score: 1 .*not counted/i);
  assert.match(text, /\$0\.37/);
});

// ------------------------------------------------------------------ a downward swap from a frontier seat
// The real registry routes no frontier seat that swaps below it, so this is checked on synthetic seats: the ledger is
// charged on the tier of the seat that runs, so a pair routed on F that swaps to a lower tier never spends the F cap.
test('a pair routed on F whose equal-score swap is a lower tier is charged on the swap\'s own tier, not the F cap', async () => {
  const { chargedTier, frontierRefusalSeat } = await import('../lib/dispatch-contract.mjs');
  assert.equal(typeof chargedTier, 'function', 'lib/dispatch-contract.mjs exports chargedTier({ tier, swap })');
  assert.equal(chargedTier({ tier: 'F', swap: { tier: 'X', model: 'claude-opus-5-5', effort: 'high' } }), 'X');
  assert.equal(chargedTier({ tier: 'F', swap: { tier: 'S' } }), 'S');
  assert.equal(chargedTier({ tier: 'F', swap: { tier: 'F' } }), 'F', 'a same-tier swap on F is still frontier work');
  assert.equal(chargedTier({ tier: 'F', swap: null }), 'F', 'no swap: the routed tier');
  assert.equal(chargedTier({ tier: 'X', swap: { tier: 'F' } }), 'F', 'a swap up onto F is charged on F (as kind equal-score)');
  // After a refusal the kept swap sits on the fallback tier, so the charge follows it.
  const seated = frontierRefusalSeat({ tier: 'F', routedTier: 'F', swap: { tier: 'X' } });
  assert.equal(chargedTier({ tier: seated.tier, swap: seated.swap }), 'X');
  const source = await readFile(new URL('../bin/dispatch.mjs', import.meta.url), 'utf8');
  assert.match(source, /spendArgs\(chargedTier\(\{ tier, swap \}\), kind\)/, 'dispatch charges the first spend through chargedTier');
  assert.doesNotMatch(source, /spendArgs\(frontierSwap \? FRONTIER : tier, kind\)/, 'the routed tier is no longer charged for a swapped seat');
});
