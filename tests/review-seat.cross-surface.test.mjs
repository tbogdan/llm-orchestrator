// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// The review context across surfaces (advisor card s-a89fa366f8). Invariant: every surface gets the seat's review flag,
// writer key, writer effort, mechanical flag and harness from one reviewContext() call, and the line
// REVIEW_INDEPENDENCE_NONE appears exactly when the final seat's model equals that context's writer key at the writer's effort
// or lower; the writer's model at a strictly higher effort is status `effort` (a higher thinking level of the same model),
// or `none` (with the line) when that seat is not admitted.
//
// Seeded cases over task type, phase (re_review included), role (null included), harness (null included), the writer's
// name form (registry key, api id, alias), the run's ledger (mechanical-only included) and the margin (`off` included):
// route's JSON, buildShardRouting, the matching estimateFlow phase and the route arguments dispatch builds carry a
// deep-equal `review_context` and the same `independence`.
import './state-preload.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { run as routeRun } from '../bin/route.mjs';
import { buildShardRouting } from '../lib/dispatch-contract.mjs';
import { ledgerArgument } from '../lib/decisions.mjs';
import { ALIAS_HARNESS, aliasTable } from '../lib/model-families.mjs';
import { blockedSeatText, reviewContext } from '../lib/router.mjs';
import { EFFORT_ORDER, equalScoreDecision, estimateFlow, loadMatrix, loadTopModels, REVIEW_INDEPENDENCE_NONE } from '../lib/router.mjs';
import { fixture } from './dispatch-fixture.mjs';
import { random } from './review-seat-fixtures.mjs';

const CASES = 2400;
const matrix = loadMatrix();
const registry = loadTopModels();
const pick = (rand, list) => list[Math.floor(rand() * list.length)];

// Writer names in the three forms a ledger or a caller uses; an alias only where the alias table names an id.
const ALIASES = Object.entries(aliasTable({}, ALIAS_HARNESS)).filter(([, id]) => typeof id === 'string' && id);
const KEYED = registry.models.filter((entry) => ['W', 'S', 'X', 'F'].includes(entry.tier) && entry.lifecycle?.status !== 'deprecated');
function writerName(rand) {
  const form = pick(rand, ['key', 'api', 'alias']);
  if (form === 'alias' && ALIASES.length > 0) return pick(rand, ALIASES)[0];
  const entry = pick(rand, KEYED);
  if (form === 'api') return entry.canonical_api_id ?? `${entry.provider}/${entry.key}`;
  return entry.key;
}

const WRITING = matrix.writing_phases;
const MECHANICAL = matrix.mechanical_phases ?? [];
const OTHER = ['review', 'plan', 're_review', 'verification'];
const EFFORTS = ['low', 'medium', 'high', null];
/** A run's ledger: dispatches in writing, mechanical and other phases, plus entries that are not dispatches. */
function ledgerOf(rand) {
  const shape = pick(rand, ['empty', 'writing', 'mechanical-only', 'mixed', 'mixed', 'noise']);
  if (shape === 'empty') return [];
  const entry = (phases) => ({ kind: 'dispatch', phase: pick(rand, phases), model: writerName(rand), effort: pick(rand, EFFORTS), at: Math.floor(rand() * 1e6) });
  if (shape === 'mechanical-only') return Array.from({ length: 1 + Math.floor(rand() * 2) }, () => entry(MECHANICAL));
  if (shape === 'writing') return [entry(WRITING)];
  if (shape === 'noise') return [{ kind: 'verdict', phase: 'review', verdict: 'BLOCK' }, { kind: 'dispatch', phase: pick(rand, WRITING), model: null }, entry(OTHER)];
  return Array.from({ length: 1 + Math.floor(rand() * 4) }, () => entry(pick(rand, [WRITING, MECHANICAL, OTHER])));
}

function caseOf(rand, index) {
  const types = Object.keys(matrix.task_flows);
  // Every fourth case a flow with a re_review phase, on it.
  const withRereview = types.filter((type) => matrix.task_flows[type].phases.some((phase) => phase.phase === 're_review'));
  const task = index % 4 === 0 ? pick(rand, withRereview) : pick(rand, types);
  const phases = matrix.task_flows[task].phases;
  const phase = index % 4 === 0 ? phases.find((entry) => entry.phase === 're_review') : pick(rand, phases);
  const role = pick(rand, [null, null, null, ...(phase.roles ?? []), 'code-reviewer', 'backend-fixer', 'adversarial-skeptic']);
  const harness = pick(rand, [null, null, 'claude', 'claude', 'codex', 'opencode']);
  const margin = pick(rand, [undefined, undefined, '0', '2', 'off']);
  const named = rand() < 0.25 ? writerName(rand) : null;
  return { task, phase: phase.phase, role, harness, margin, named, ledger: ledgerOf(rand) };
}

/** The route arguments for a case, as dispatch builds them: the run's ledger and the harness, a named writer as given. */
function routeArgs({ task, phase, role, harness, margin, named }, ledger) {
  return ['--task', task, '--phase', phase, ...(role ? ['--role', role] : []), ...(harness ? ['--harness', harness] : []),
    ...(margin === undefined ? [] : ['--score-margin', margin]), '--ledger', ledgerArgument(ledger), ...(named ? ['--writer-model', named] : []), '--json'];
}

/** The final seat's model of one equal-score outcome: the swap's, else the mapped seat's. */
const finalModel = (outcome) => outcome?.swap?.model ?? outcome?.mapped?.model ?? null;

/**
 * The invariant on one seat: the none line exactly when the final seat's model is the context's writer key. A blocked
 * seat (route's `blocked`) seats nothing: no final seat, no none line, the one fixed text (blockedSeatText).
 */
function assertNoneLine(outcome, context, label, blocked = null) {
  if (!outcome) return;
  if (blocked) {
    assert.equal(outcome.reason, `equal-score: ${blockedSeatText(blocked)}`, `${label}: a blocked seat describes no seat`);
    assert.equal(outcome.independence, null, `${label}: a blocked seat has no independence`);
    assert.equal(outcome.swap, null, `${label}: a blocked seat takes no swap`);
    return;
  }
  const onWriterModel = Boolean(context?.reviewSeat && context.writerKey) && finalModel(outcome) === context.writerKey;
  const finalEffort = outcome.swap?.effort ?? outcome.mapped?.effort ?? null;
  const scale = [EFFORT_ORDER, ['disabled', 'enabled']].find((order) => order.includes(context?.writerEffort) && order.includes(finalEffort)) ?? [];
  const higher = onWriterModel && scale.indexOf(finalEffort) > scale.indexOf(context.writerEffort);
  if (higher) {
    // The same model at a higher thinking level: independence `effort` (no none line), or `none` (the line) when it is not admitted.
    assert.ok(['effort', 'none'].includes(outcome.independence), `${label}: independence ${outcome.independence} on a higher effort of the writer's model`);
    assert.equal(outcome.reason.includes(REVIEW_INDEPENDENCE_NONE), outcome.independence === 'none', `${label}: none line and status disagree: ${outcome.reason}`);
    return;
  }
  const onWriter = onWriterModel;
  assert.equal(outcome.reason.includes(REVIEW_INDEPENDENCE_NONE), onWriter, `${label}: none line ${onWriter ? 'missing' : 'unexpected'} (final ${finalModel(outcome)}, writer ${context?.writerKey}): ${outcome.reason}`);
  assert.equal(outcome.independence === 'none', onWriter, `${label}: independence ${outcome.independence}`);
}

test(`cross-surface: route, buildShardRouting, estimateFlow and dispatch's route arguments read one review context (${CASES} seeded cases)`, () => {
  const rand = random(0x5eed4);
  const flows = new Map();
  let compared = { route: 0, shard: 0, flow: 0, writer: 0, none: 0, mechanical: 0, refused: 0, blocked: 0 };
  for (let index = 0; index < CASES; index += 1) {
    const kase = caseOf(rand, index);
    const label = `case ${index} ${JSON.stringify({ ...kase, ledger: kase.ledger.length })}`;
    let routed;
    try {
      routed = JSON.parse(routeRun(routeArgs(kase, kase.ledger)));
    } catch (error) {
      // A named writer that resolves nowhere (an alias on a harness without an alias table) is refused by route; the
      // context names no writer for it either.
      assert.match(error.message, /Unknown writer model/, `${label}: ${error.message}`);
      assert.equal(reviewContext({ reviewFloor: true, writerName: kase.named, harness: kase.harness }).writerKey, null, label);
      compared.refused += 1;
      continue;
    }
    // buildShardRouting with the raw ledger (entries that are not dispatches included) and the same named writer.
    const shard = buildShardRouting({ task_type: kase.task, phase: kase.phase, role: kase.role }, { harness: kase.harness, scoreMargin: kase.margin, ledger: kase.ledger, writerModel: kase.named });
    assert.ok(routed.review_context, `${label}: route prints review_context`);
    assert.deepEqual(shard.review_context, routed.review_context, `${label}: buildShardRouting and route`);
    if (routed.review_floor_context) assert.deepEqual(shard.review_floor_context, routed.review_floor_context, `${label}: review floor context`);
    // A shard seats nothing without a ladder or an inventory (route still ranks the registry): the seat is compared where
    // the shard has one.
    if (!shard.blocked) {
      assert.equal(shard.review_independence, routed.equal_score.independence, `${label}: independence, shard and route`);
      assert.equal(shard.frontier, routed.equal_score.frontier, `${label}: frontier, shard and route`);
      if (routed.review_floor_context) assert.equal(shard.review_floor_independence, routed.equal_score_review?.independence ?? null, `${label}: review floor independence`);
      compared.shard += 1;
    }
    assertNoneLine(routed.equal_score, routed.review_context, `${label} route`, routed.blocked);
    assertNoneLine(routed.equal_score_review, routed.review_floor_context, `${label} route review floor`, routed.blocked);
    compared.route += 1;
    if (routed.review_context.writerKey) compared.writer += 1;
    if (routed.review_context.writerMechanical) compared.mechanical += 1;
    if (routed.equal_score.independence === 'none') compared.none += 1;

    // estimateFlow: the phase's context is read off the case's ledger plus the dispatches the phases before it added.
    if (kase.named) continue;
    const flowKey = JSON.stringify([kase.task, kase.role, kase.harness, kase.margin, kase.ledger]);
    if (!flows.has(flowKey)) flows.set(flowKey, estimateFlow(kase.task, 'MODERATE', null, { harness: kase.harness, role: kase.role, scoreMargin: kase.margin, ledger: kase.ledger }));
    const flow = flows.get(flowKey);
    const at = flow.phases.findIndex((entry) => entry.phase === kase.phase);
    const phase = flow.phases[at];
    // A phase priced per role (no role named, writers and read-only roles together) seats each role in turn; its line
    // names the dearest group's seat, which route is given by that group's role.
    const headRole = kase.role ?? phase.role_groups?.find((group) => group.writes !== null && group.pair === phase.pair && group.model === phase.model)?.roles[0] ?? null;
    const before = [...kase.ledger, ...flow.phases.slice(0, at).flatMap((entry) => entry.ledger_entries)];
    const atPhase = JSON.parse(routeRun(routeArgs({ ...kase, role: headRole }, before)));
    assert.deepEqual(phase.review_context, atPhase.review_context, `${label}: estimateFlow phase ${kase.phase} and route`);
    // A blocked phase describes no seat on either surface: the same reason, no model, the one fixed text.
    assert.equal(phase.blocked ?? null, atPhase.blocked ?? null, `${label}: blocked, estimateFlow and route`);
    if (phase.blocked) {
      assert.equal(phase.model, null, `${label}: a blocked phase seats no model`);
      assert.equal(atPhase.seat, null, `${label}: route seats no model when blocked`);
      assert.equal(phase.equal_score, `equal-score: ${blockedSeatText(phase.blocked)}`, `${label}: blocked text, estimateFlow`);
      assert.equal(atPhase.equal_score.reason, phase.equal_score, `${label}: blocked text, route`);
      assert.deepEqual(phase.ledger_entries, [], `${label}: no ledger entry`);
      compared.blocked = (compared.blocked ?? 0) + 1;
      continue;
    }
    assert.equal(phase.review_independence, atPhase.equal_score.independence, `${label}: independence, estimateFlow and route: ${phase.equal_score} / ${atPhase.equal_score.reason}`);
    assert.equal(phase.model, finalModel(atPhase.equal_score), `${label}: the seat, estimateFlow and route`);
    compared.flow += 1;
  }
  // The cases reach every kind of context: a writer, a mechanical writer, the none line, a refused name, the flow.
  for (const [name, count] of Object.entries(compared)) assert.ok(count > 0, `no case compared for ${name}: ${JSON.stringify(compared)}`);
});

test('a seat on the writer\'s model carries the none line on every path: the rule off, an unmeasured mapped seat, a tier-less one', () => {
  const entry = KEYED.find((model) => Object.values(model.measured ?? {}).some((point) => typeof point?.score === 'number'));
  const [effort, point] = Object.entries(entry.measured).find(([, value]) => typeof value?.score === 'number');
  const ctx = reviewContext({ reviewFloor: true, writerName: entry.key, harness: null });
  assert.equal(ctx.writerKey, entry.key);
  const seat = { model: entry.key, api_id: entry.canonical_api_id, effort, score: point.score, est_usd_per_task: point.usd_per_task };
  const seats = {
    off: [seat, { margin: 'off' }],
    unmeasured: [{ ...seat, score: null }, {}],
    unpriced: [{ ...seat, est_usd_per_task: null }, {}],
    measured: [seat, {}],
  };
  for (const [name, [mapped, extra]] of Object.entries(seats)) {
    const decision = equalScoreDecision(mapped, { pair: null, ctx, ...extra });
    const final = decision.swap?.row?.model ?? mapped.model;
    if (final !== entry.key) continue;
    assert.ok(decision.reason.includes(REVIEW_INDEPENDENCE_NONE), `${name}: ${decision.reason}`);
    assert.equal(decision.independence, 'none', name);
  }
  // Another model's kept seat never says it, and no writer never says it.
  const other = KEYED.find((model) => model.key !== entry.key);
  const otherSeat = { ...seat, model: other.key, api_id: other.canonical_api_id };
  for (const margin of ['off', undefined]) {
    assert.ok(!equalScoreDecision({ ...otherSeat, score: null }, { ctx, margin }).reason.includes(REVIEW_INDEPENDENCE_NONE));
    assert.ok(!equalScoreDecision(seat, { ctx: reviewContext({}), margin }).reason.includes(REVIEW_INDEPENDENCE_NONE));
  }
});

test('reviewContext: the writer rule, the explicit harness and the frozen shape', () => {
  const key = KEYED[0].key;
  const other = KEYED[1].key;
  const review = { reviewFloor: true, harness: null };
  const writing = { kind: 'dispatch', phase: WRITING[0], model: key, effort: 'high' };
  const mechanical = { kind: 'dispatch', phase: MECHANICAL[0], model: other, effort: 'low' };
  // The last writing dispatch, whatever mechanical dispatch follows it.
  assert.deepEqual({ ...reviewContext({ ...review, ledger: [writing, mechanical] }) }, { reviewSeat: true, writerKey: key, writerEffort: 'high', writerMechanical: false, harness: null });
  // With none, the last mechanical dispatch, flagged.
  assert.deepEqual({ ...reviewContext({ ...review, ledger: [mechanical] }) }, { reviewSeat: true, writerKey: other, writerEffort: 'low', writerMechanical: true, harness: null });
  // A named writer takes the ledger's place; a named effort replaces the ledger entry's.
  assert.equal(reviewContext({ ...review, ledger: [writing], writerName: other }).writerKey, other);
  assert.equal(reviewContext({ ...review, ledger: [writing], writerName: other }).writerEffort, null);
  assert.equal(reviewContext({ ...review, ledger: [writing], writerEffort: 'max' }).writerEffort, 'max');
  // Not a review seat: no writer at all.
  assert.equal(reviewContext({ ledger: [writing] }).writerKey, null);
  // A null harness resolves no alias; keys and ids resolve on every harness.
  if (ALIASES.length > 0) {
    const [alias] = ALIASES[0];
    assert.equal(reviewContext({ ...review, writerName: alias, harness: null }).writerKey, null, 'null harness: no alias');
    assert.equal(reviewContext({ ...review, writerName: alias, harness: 'codex' }).writerKey, null, 'codex: no alias table');
    assert.ok(reviewContext({ ...review, writerName: alias, harness: ALIAS_HARNESS }).writerKey, 'the alias harness resolves it');
  }
  assert.ok(Object.isFrozen(reviewContext({ ...review, ledger: [writing] })));
});

// ---- dispatch passes the ledger and the harness only: route reads the writer -------------------------------------------

const root = fileURLToPath(new URL('..', import.meta.url));

/** A copy of the package whose bin/route.mjs logs its arguments and runs the real one. */
function loggingPackage(base, log) {
  const copy = join(base, 'package');
  mkdirSync(join(copy, 'bin'), { recursive: true });
  for (const entry of readdirSync(root)) if (!['bin', '.git', 'node_modules', '.orchestrator-run'].includes(entry)) symlinkSync(join(root, entry), join(copy, entry));
  for (const file of readdirSync(join(root, 'bin'))) copyFileSync(join(root, 'bin', file), join(copy, 'bin', file));
  writeFileSync(join(copy, 'bin', 'route.mjs'), `import { spawnSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
const args = process.argv.slice(2);
appendFileSync(${JSON.stringify(log)}, JSON.stringify(args) + '\\n');
const real = spawnSync(process.execPath, [${JSON.stringify(join(root, 'bin', 'route.mjs'))}, ...args], { encoding: 'utf8', env: process.env, maxBuffer: 64 * 1024 * 1024 });
process.stdout.write(real.stdout ?? '');
process.stderr.write(real.stderr ?? '');
process.exit(real.status ?? 1);
`);
  return copy;
}

test('dispatch: the review seat\'s route arguments are the run\'s ledger and the harness; route reads the writer off them', async (t) => {
  const f = await fixture(t, { request: 'build the feature' });
  const log = join(f.base, 'routes.jsonl');
  writeFileSync(log, '');
  const copy = loggingPackage(f.base, log);
  assert.equal(f.run('llm-orchestrator.mjs', ['run', 'start', '--type', 'FEATURE', '--shards', '3', '--project', f.project]).status, 0);
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('LLM_ORCHESTRATOR_') && !name.startsWith('CLAUDE')));
  const dispatch = (args) => spawnSync(process.execPath, [join(copy, 'bin', 'dispatch.mjs'), ...args, '--harness', 'claude', '--json', '--project', f.project],
    { encoding: 'utf8', cwd: f.project, env: { ...env, HOME: f.base, LLM_ORCHESTRATOR_STATE: f.state, LLM_ORCHESTRATOR_SESSION: f.session } });
  const built = dispatch(['--task-type', 'FEATURE', '--phase', 'implementation', '--role', 'backend-fixer', '--area', 'none', '--complexity', 'MODERATE']);
  assert.equal(built.status, 0, built.stderr);
  const writer = JSON.parse(built.stdout).dispatch;
  writeFileSync(log, '');
  const reviewed = dispatch(['--task-type', 'FEATURE', '--phase', 're_review', '--area', 'none', '--complexity', 'MODERATE', '--dry-run']);
  assert.equal(reviewed.status, 0, reviewed.stderr);
  // The seat's route call (a later `--tier` call only prices the tier below for the evidence line).
  const args = readFileSync(log, 'utf8').trim().split('\n').map((line) => JSON.parse(line)).filter((call) => !call.includes('--tier')).at(-1);
  assert.ok(!args.includes('--writer-model') && !args.includes('--writer-effort'), `no writer derived by dispatch: ${args.join(' ')}`);
  assert.equal(args[args.indexOf('--harness') + 1], 'claude');
  const ledger = JSON.parse(args[args.indexOf('--ledger') + 1]);
  assert.ok(ledger.some((entry) => entry.phase === 'implementation' && entry.model === writer.model), JSON.stringify(ledger));
  // Route, run on dispatch's own arguments, reads the context the one rule gives for that ledger and harness.
  const routed = JSON.parse(routeRun(args));
  const expected = reviewContext({ classification: { ...routed, task_type: 'FEATURE' }, phase: 're_review', role: null, harness: 'claude', ledger });
  assert.deepEqual(routed.review_context, { ...expected });
  assert.equal(routed.review_context.reviewSeat, true, 're_review with no role is a review seat');
  assert.ok(routed.review_context.writerKey, 'the implementation dispatch is the writer');
  assertNoneLine(routed.equal_score, routed.review_context, 'dispatch re_review');
});
