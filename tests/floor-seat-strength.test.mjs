// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// What a risk floor and a SIMPLE lowering may do to the score of the seat that runs, over every area, phase, complexity
// and harness: a higher floor never gets a weaker seat than a lower one, and a lowering costs at most the registry bound.
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { classify, equalScoreDecision, admittedModels, loadMatrix, loadTopModels, parsePair, rankModels, reviewContext, seatDecision, seatEscalated } from '../lib/router.mjs';

const matrix = loadMatrix();
const registry = loadTopModels();
const HARNESSES = ['claude', 'codex', null];
const COMPLEXITIES = ['SIMPLE', 'MODERATE', 'COMPLEX', 'CRITICAL'];
const rankOf = (pair) => matrix.pairs.indexOf(pair);

/** The seat route decides for an input, with its classification. */
function decide(input) {
  const result = classify(input);
  const ctx = reviewContext({ classification: result, role: input.role ?? null, harness: input.harness, ledger: [] });
  const decided = seatDecision({
    pair: result.pair, independentReview: result.independent_review, rank: { harness: input.harness }, ctx,
    swap: { area: input.area ?? null, complexity: result.complexity, phase: result.phase, margin: 2, escalated: seatEscalated(result), advisor: result.advisor_seat === true },
  });
  return { result, decided, pick: decided.pick, review: ctx.reviewSeat };
}

/** Every flow phase with every role it seats and with none. */
function* phases() {
  for (const [task_type, flow] of Object.entries(matrix.task_flows)) {
    for (const entry of flow.phases) for (const role of [null, ...(entry.roles ?? [])]) yield { task_type, phase: entry.phase, role };
  }
}

// ---- the floor order, enumerated ------------------------------------------------------------------------------------
// The order: a higher floor never scores lower than the pair under it, unless its seat is another model and the lower
// seat is the writer's own. A candidate is no measure for a critical lane, which never takes one whatever it scores
// (policies/routing.md, "Candidates"): a lower seat on a candidate that is absent from the higher pool is not compared.
// Every area, phase with its roles, complexity, harness, writer and inventory is decided through
// seatDecision. Two things keep it fast, and neither drops a tuple:
//   - the task type and the role reach a seat only through the classification, so a decision is kept per classified input;
//   - a review seat is critical, so its phase reaches the decision only through the pair: with a writer named (only review
//     seats read the writer) the phase name is left out of that key;
//   - the decision reads an area only through its row of risk_floors, so two areas with the same row share a decision.
// The control test below checks all three against the joint call. The writer's effort and the complexity move the seat and stay.
const AREAS = [null, ...Object.keys(matrix.risk_floors)];
const byKey = new Map(registry.models.map((model) => [model.key, model]));
const live = registry.models.filter((model) => model.tier && model.lifecycle?.status !== 'deprecated');
/** Every (model, effort) with a measured score: the writers a review seat can be judged against. */
const writersOf = (keep) => live.filter(keep).flatMap((model) => Object.entries(model.measured ?? {}).filter(([, point]) => typeof point?.score === 'number').map(([effort]) => ({ model: model.key, effort })));
const ladderProviders = (harness) => new Set(matrix.pairs.flatMap((pair) => rankModels({ pair, harness }).map((row) => byKey.get(row.model).provider)));
const entry = JSON.parse(readFileSync(new URL('./fixtures/example-model-inventory.json', import.meta.url), 'utf8'));
const inventoryOf = (keep) => ({ ...entry, models: registry.models.filter(keep).map((model) => ({ ...entry.models[0], id: model.api_id ?? model.key, provider: model.provider, availability: 'exposed', efforts: undefined })) });
const everything = inventoryOf(() => true);
const oneProvider = byKey.get(rankModels({ pair: 'S T2', harness: 'codex' })[0].model).provider;
const onHarness = (harness) => { const providers = ladderProviders(harness); return writersOf((model) => providers.has(model.provider)); };
const SETUPS = [
  { name: 'claude', harness: 'claude', inventory: null, writers: onHarness('claude') },
  { name: 'codex', harness: 'codex', inventory: null, writers: onHarness('codex') },
  { name: 'no harness', harness: null, inventory: null, writers: [] },
  { name: 'opencode, every registry model exposed', harness: 'opencode', inventory: everything, writers: writersOf(() => true) },
  { name: 'kilo, every registry model exposed', harness: 'kilo', inventory: everything, writers: [] },
  { name: `opencode, only ${oneProvider} exposed`, harness: 'opencode', inventory: inventoryOf((model) => model.provider === oneProvider), writers: [] },
];

const FLOOR_ROW = new Map(AREAS.map((area) => [area, JSON.stringify(matrix.risk_floors[area] ?? null)]));
const classified = new Map();
const decided = new Map();
let decisions = 0;
function classifyOnce(setup, input) {
  const key = `${setup.name}|${input.task_type}|${input.phase}|${input.role}|${input.complexity}|${input.area}`;
  if (!classified.has(key)) {
    const result = classify({ ...input, harness: setup.harness, inventory: setup.inventory });
    // Whether a writer can reach the tuple at all: a review seat, or a review floor. Neither depends on the writer.
    const reviewed = Boolean(result.review_floor) || reviewContext({ classification: result, role: input.role, harness: setup.harness, ledger: [] }).reviewSeat;
    classified.set(key, { result, reviewed });
  }
  return classified.get(key);
}
/** One seat through seatDecision, kept per classified input. `probe` asks why a seat does not run here and is never kept. */
function seatOf(setup, { pair, result, ctx, area, phaseInKey = true, probe = null }) {
  const swap = { area, complexity: result.complexity, phase: result.phase, escalated: seatEscalated(result), advisor: result.advisor_seat === true, frontierRoom: true };
  const run = (extra = {}) => seatDecision({ pair, independentReview: result.independent_review, rank: { harness: setup.harness, inventory: setup.inventory }, ctx, swap: { ...swap, ...extra } });
  if (probe) return run({ probe });
  const key = [setup.name, pair, result.independent_review, ctx.reviewSeat, ctx.writerKey, ctx.writerEffort, ctx.writerMechanical, FLOOR_ROW.get(area), swap.complexity, phaseInKey ? swap.phase : null, swap.escalated, swap.advisor].join('|');
  if (!decided.has(key)) { decisions += 1; decided.set(key, run()); }
  return decided.get(key);
}
/** The seat of the pair and the seat of its review floor for one tuple. */
function seatsOf(setup, input, writer, { phaseInKey = writer === null } = {}) {
  const { result, reviewed } = classifyOnce(setup, input);
  if (writer && !reviewed) return [];
  const base = { classification: result, role: input.role, harness: setup.harness, writerName: writer?.model ?? null, writerEffort: writer?.effort ?? null, ledger: [] };
  const ctx = reviewContext(base);
  const floorCtx = result.review_floor ? reviewContext({ ...base, reviewFloor: true }) : null;
  const out = [];
  if (!result.advisor_seat && (writer === null || ctx.writerKey)) out.push({ kind: 'seat', pair: result.pair, ctx, result });
  if (floorCtx && (writer === null || floorCtx.writerKey)) out.push({ kind: 'review floor', pair: result.review_floor, ctx: floorCtx, result });
  return out.map((seat) => ({ ...seat, area: input.area, pick: seatOf(setup, { ...seat, area: input.area, phaseInKey: phaseInKey || !seat.ctx.reviewSeat }).pick })).filter((seat) => typeof seat.pick?.score === 'number');
}
const figures = (seat) => `${seat.pair} ${seat.pick.model} ${seat.pick.effort} ${seat.pick.score}`;

test('a higher floor never scores lower than the pair under it, unless its seat is another model and the lower seat is the writer\'s own', () => {
  const failing = new Map();
  let compared = 0;
  let exempt = 0;
  let candidates = 0;
  for (const setup of SETUPS) for (const writer of [null, ...setup.writers]) for (const phase of phases()) for (const complexity of COMPLEXITIES) {
    // One seat per kind, pair and pick: the areas that share all three compare alike.
    const distinct = new Map();
    for (const area of AREAS) for (const seat of seatsOf(setup, { ...phase, complexity, area }, writer)) {
      const id = `${seat.kind}|${seat.pair}|${seat.pick.model}|${seat.pick.effort}`;
      if (!distinct.has(id)) distinct.set(id, { ...seat, rank: rankOf(seat.pair) });
    }
    const seats = [...distinct.values()];
    for (const high of seats) for (const low of seats) {
      if (high.kind !== low.kind || high.rank <= low.rank) continue;
      compared += 1;
      if (high.pick.score >= low.pick.score) continue;
      const own = high.ctx.writerKey;
      if (own && high.pick.model !== own && low.pick.model === own) { exempt += 1; continue; }
      const key = `${setup.name}, writer ${writer ? `${writer.model} ${writer.effort}` : 'none'}, ${high.kind}: ${figures(high)} < ${figures(low)}`;
      if (failing.has(key)) continue;
      // Why the lower seat could not run on the higher pair: absent from its pool, or the predicate's word.
      const why = seatOf(setup, { ...high, probe: { model: low.pick.model, effort: low.pick.effort } }).decision.probe;
      if (why === 'absent' && byKey.get(low.pick.model).admission === 'candidate') { candidates += 1; continue; }
      failing.set(key, `${key}; the lower seat here: ${why}; e.g. ${phase.task_type}/${phase.phase}/${phase.role} ${complexity}, ${high.area} over ${low.area}`);
    }
  }
  assert.ok(compared > 10000 && decisions > 5000, `the grid compares floors (${compared} pairs, ${decisions} decisions)`);
  assert.ok(exempt > 0, 'control: the exemption is met (another model on the higher floor, the writer\'s own under it)');
  assert.ok(candidates > 0, 'control: a candidate under a critical lane is met and left out');
  assert.deepEqual([...failing.values()], []);
});

test('control: the keys of the enumeration drop no tuple (main seat and floor decided apart, the phase of a review seat, the area by its floor row)', () => {
  const [claude] = SETUPS;
  const writer = claude.writers.find((candidate) => byKey.get(candidate.model).tier === 'X');
  const differing = [];
  for (const named of [null, writer]) for (const phase of phases()) for (const complexity of COMPLEXITIES) for (const area of AREAS) {
    const input = { ...phase, complexity, area };
    const { result } = classifyOnce(claude, input);
    const base = { classification: result, role: input.role, harness: claude.harness, writerName: named?.model ?? null, writerEffort: named?.effort ?? null, ledger: [] };
    const ctx = reviewContext(base);
    const floorCtx = result.review_floor ? reviewContext({ ...base, reviewFloor: true }) : null;
    if (named && !ctx.writerKey && !floorCtx?.writerKey) continue;
    // The joint call, as route and dispatch make it, with the phase named.
    const joint = seatDecision({ pair: result.pair, reviewFloor: result.review_floor ?? null, independentReview: result.independent_review, rank: { harness: claude.harness, inventory: null }, ctx, floorCtx,
      swap: { area, complexity: result.complexity, phase: result.phase, escalated: seatEscalated(result), advisor: result.advisor_seat === true, frontierRoom: true } });
    const label = (row) => (row ? `${row.model} ${row.effort}` : null);
    for (const seat of seatsOf(claude, input, named)) {
      const want = seat.kind === 'seat' ? joint.pick : joint.review.pick;
      if (label(want) !== label(seat.pick)) differing.push(`${phase.task_type}/${phase.phase}/${phase.role} ${complexity} ${area} ${seat.kind}: ${label(want)} != ${label(seat.pick)}`);
    }
  }
  assert.deepEqual(differing.slice(0, 5), []);
});

test('on a tier F review floor another model stays first: the writer\'s own model is not taken from the pair under it', () => {
  const [claude] = SETUPS;
  const frontierFloors = Object.keys(matrix.risk_floors).filter((area) => matrix.risk_floors[area].review?.startsWith('F '));
  assert.ok(frontierFloors.length > 0);
  let other = 0;
  for (const writer of claude.writers) for (const area of frontierFloors) {
    const [seat] = seatsOf(claude, { task_type: 'FEATURE', phase: 'review', role: null, complexity: 'MODERATE', area }, writer);
    assert.equal(parsePair(seat.pair).tier, 'F');
    const decision = seatOf(claude, seat).decision;
    if (seat.pick.model !== writer.model) { other += 1; continue; }
    // The writer's own model only when no other model is admitted, and then never as an independent review.
    assert.ok(['none', 'effort'].includes(decision.independence), `${writer.model} ${writer.effort} ${area}: ${decision.independence}`);
  }
  assert.ok(other > 0);
});

test('the floor order is stated in the same words in the router, the routing policy and the reference', () => {
  const order = 'a higher floor never scores lower than the pair under it, unless its seat is another model and the lower seat is the writer\'s own';
  for (const file of ['lib/router.mjs', 'policies/routing.md', 'docs/REFERENCE.md']) {
    const flat = readFileSync(new URL(`../${file}`, import.meta.url), 'utf8').split('\n').map((line) => line.trim().replace(/^(\*|\/\/)\s?/, '')).join(' ').toLowerCase();
    assert.ok(flat.includes(order), file);
  }
});

test('a floor-raised frontier pair is never seated below the pair under it, also when that seat costs more', () => {
  // The frontier model is cheap and weak here, so nothing dominates it: only the comparison with the pair under it helps.
  const copy = structuredClone(registry);
  const frontier = copy.models.find((model) => model.provider === 'anthropic' && model.tier === 'F' && !model.lifecycle);
  frontier.estimated = {};
  for (const effort of Object.keys(frontier.measured)) frontier.measured[effort] = { score: 50, usd_per_task: 1 };
  const area = 'cross-system-redesign';
  const seat = (pair) => {
    const mapped = admittedModels(rankModels({ pair, harness: 'claude', topModels: copy }))[0];
    const decision = equalScoreDecision(mapped, { pair, harness: 'claude', topModels: copy, area, complexity: 'MODERATE', phase: 'implementation' });
    return { row: decision.swap?.row ?? mapped, reason: decision.reason };
  };
  const [high, low] = [seat('F T3'), seat('X T4')];
  assert.ok(high.row.score >= low.row.score, `${high.row.model} ${high.row.effort} ${high.row.score} < ${low.row.score}`);
  assert.match(high.reason, /scores below the seat of X T4/);
});

test('a seat on another tier than its pair carries a one-line reason, and the short dispatch answer prints it', (t) => {
  const project = mkdtempSync(join(tmpdir(), 'floor-seat-'));
  t.after(() => rmSync(project, { recursive: true, force: true }));
  const { result, decided, pick } = decide({ task_type: 'FEATURE', phase: 'implementation', role: 'backend-fixer', area: 'cross-system-redesign', harness: 'claude' });
  assert.equal(result.pair, 'F T3');
  assert.notEqual(registry.models.find((model) => model.key === pick.model).tier, 'F', 'control: the seat is on a lower tier');
  const note = decided.decision.swap.tier_note;
  assert.ok(note.startsWith('tier X for F T3: '), note);
  const cli = new URL('../bin/dispatch.mjs', import.meta.url).pathname;
  const out = execFileSync(process.execPath, [cli, '--task-type', 'FEATURE', '--phase', 'implementation', '--role', 'backend-fixer', '--area', 'cross-system-redesign', '--harness', 'claude', '--dry-run', '--project', project], { cwd: project, encoding: 'utf8', env: { ...process.env, HOME: project } });
  assert.match(out, /^why: tier X for F T3: /m);
});

test('no SIMPLE lowering drops the score of the seat by more than the registry bound', () => {
  const bound = matrix.simple_lowering.max_score_drop;
  assert.equal(bound, 10);
  const dropped = [];
  let lowered = 0;
  for (const harness of HARNESSES) for (const entry of phases()) for (const area of [null, ...Object.keys(matrix.risk_floors)]) {
    const simple = decide({ ...entry, area, harness, complexity: 'SIMPLE' });
    const moderate = decide({ ...entry, area, harness, complexity: 'MODERATE' });
    if (rankOf(simple.result.pair) >= rankOf(moderate.result.pair)) continue;
    lowered += 1;
    if (moderate.pick.score - simple.pick.score > bound) dropped.push(`${harness} ${entry.task_type}/${entry.phase} ${area}: ${moderate.result.pair} ${moderate.pick.score} -> ${simple.result.pair} ${simple.pick.score}`);
  }
  assert.ok(lowered > 0, 'the lowering still happens where it is cheap in score');
  assert.deepEqual([...new Set(dropped)], []);
});

test('the Resolved line of an exploration names the explored seat, effort included', () => {
  const cli = new URL('../bin/route.mjs', import.meta.url).pathname;
  for (const harness of ['claude', 'codex']) {
    const args = [cli, '--task', 'FEATURE', '--phase', 'implementation', '--role', 'backend-fixer', '--harness', harness, '--explore', 'F'];
    const { seat } = JSON.parse(execFileSync(process.execPath, [...args, '--json'], { encoding: 'utf8' }));
    const line = execFileSync(process.execPath, args, { encoding: 'utf8' }).split('\n').find((row) => row.startsWith('Resolved:'));
    const [, model, effort] = /^Resolved: (\S+) (\S+)/.exec(line);
    assert.ok([seat.model, seat.api_id].includes(model), line);
    assert.equal(effort, seat.effort, `${harness}: ${line}`);
  }
});
