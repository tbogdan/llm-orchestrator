// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// The review seat as a property (strategy card s-d1137198f9). For every review decision with a resolved writer, the seat
// is the first row of the pool admitted at the over-writer bar when that pool has a row, else the first row of the pool
// admitted at the mapped seat's score (status `below_bar`), and the line `review independence: none within the ceiling` is
// printed exactly when the seat's model is the writer's model at the writer's effort or lower (both pools empty and the mapped seat another model's:
// status `unmet`, never the none line).
//
// Seeded random registries (2-6 models, tiers W/S/X/F, measured and estimated efforts with a score and a cost, provider,
// harness and inventory filters, escalation) are decided by the code (`equalScoreDecision`) and judged by an oracle
// written here from the rules alone:
//   - the over-writer bar: the writer's measured score + REVIEW_OVER_WRITER_POINTS on SIMPLE/MODERATE work with no
//     T4/T5 pair, never below the mapped seat's score on a T3 pair or in a strict-risk area; elsewhere (or with the
//     writer's score unknown) the bar is the mapped seat's score;
//   - a row is admitted at a bar when it is measured (estimates never take a review seat), passes the provider, harness and
//     inventory filters, is of another model than the writer's, scores at least the bar, costs at most
//     REVIEW_INDEPENDENCE_COST_FACTOR times the mapped seat's cost, and is never of a tier below the mapped one;
//   - the writer's own model is admitted only in a second pass, when no other model clears the bar, at a strictly higher effort
//     than the writer's own and at most REVIEW_SAME_MODEL_COST_FACTOR times the mapped seat's cost (status `effort`, not the none line);
//   - the order: cost band (at most the mapped cost within SAME_PRICE_SHARE first); in that band the price, a price within
//     SAME_PRICE_SHARE of the mapped one counting as the mapped one; above it the price again (the cheapest); a clearly higher score (above the margin) at up to clear_gain_price_share more than the first seat replaces it; then
//     another provider than the writer's; then the higher score; then the model key; then the effort;
//   - tier F (mapped below F): every F row, a free one included, needs room under the frontier cap (an equal-score swap onto
//     F counts against it); with room, a free F (cost at most the reference's within SAME_PRICE_SHARE, strictly higher score
//     than the reference, the reference being the first admitted non-F row or else the mapped seat) beats the reference;
//     else the reference; else the first paid F; else nothing at that bar. With the cap spent no F row is admitted.
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  rankModels, admittedModels, equalScoreDecision, estimateFlow, parsePair, loadMatrix,
  REVIEW_INDEPENDENCE_COST_FACTOR, REVIEW_SAME_MODEL_COST_FACTOR, REVIEW_OVER_WRITER_POINTS, REVIEW_INDEPENDENCE_NONE, SAME_PRICE_SHARE,
} from '../lib/router.mjs';
import { ALIAS_HARNESS, aliasTable } from '../lib/model-families.mjs';
import { withCtx } from './review-seat-fixtures.mjs';
import { random, model, registry, EFFORTS, TIERS } from './review-seat-fixtures.mjs';

const ALL_PAIRS = loadMatrix().pairs;
const CLEAR_GAIN_SHARE = loadMatrix().review_seat.clear_gain_price_share;
// The default equal-score margin, as the decision itself reports it.
const MARGIN = equalScoreDecision(null, {}).margin;
const PAIRS = ['W T2', 'S T1', 'S T2', 'S T3', 'X T2', 'X T3', 'X T4', 'F T3'];
const COMPLEXITIES = ['SIMPLE', 'MODERATE', 'COMPLEX'];
// The alias ids the committed table names: the writer named by alias resolves through them.
const ALIASES = Object.entries(aliasTable({}, ALIAS_HARNESS)).filter(([, id]) => typeof id === 'string' && id);
const HARNESS_PROVIDER = { claude: 'anthropic', codex: 'openai' };

/** One random case: a registry, a pair, a writer (named by key, api id, alias, unresolvable, or absent) and the context. */
function generate(next) {
  const pick = (list) => list[Math.floor(next() * list.length)];
  const count = 2 + Math.floor(next() * 5);
  const keys = new Set();
  const models = [];
  for (let index = 0; index < count; index += 1) {
    // Some keys are alias ids, so the writer can be named by its alias.
    const key = ALIASES.length > 0 && next() < 0.35 ? pick(ALIASES)[1] : `m-${String.fromCharCode(97 + index)}`;
    if (keys.has(key)) continue;
    keys.add(key);
    const measured = {};
    const estimated = {};
    for (const effort of EFFORTS) {
      const roll = next();
      if (roll < 0.4) continue;
      // Costs on a coarse grid so equal and same-price (within 1%) costs happen often.
      const point = [10 + Math.floor(next() * 60), [0.3, 0.5, 0.78, 0.7878, 0.784, 0.79, 0.9, 1.2, 1.5, 1.56, 1.6, 2.4][Math.floor(next() * 12)]];
      if (roll < 0.5) estimated[effort] = point; else measured[effort] = point;
    }
    if (Object.keys(measured).length === 0) measured.medium = [30, 0.78];
    models.push(model({ key, provider: next() < 0.5 ? 'anthropic' : 'openai', tier: pick(TIERS), measured, estimated }));
  }
  const topModels = registry(models);
  const writer = pick(models);
  const alias = ALIASES.find(([, id]) => id === writer.key)?.[0] ?? null;
  const form = pick(['key', 'api', 'alias', 'unresolvable', 'absent']);
  const writerModel = form === 'key' ? writer.key : form === 'api' ? `${writer.provider}/${writer.key}` : form === 'alias' ? alias ?? writer.key
    : form === 'unresolvable' ? 'no-such-model-anywhere' : null;
  // An alias resolves only on the harness whose own alias table holds it: never with no harness, never on Codex.
  const harness = next() < 0.5 ? pick([ALIAS_HARNESS, ALIAS_HARNESS, 'codex']) : null;
  const aliasResolves = harness === ALIAS_HARNESS;
  const efforts = Object.entries(writer.measured).filter(([, point]) => typeof point.score === 'number').map(([effort]) => effort);
  const inventory = next() < 0.25
    ? { models: models.filter(() => next() < 0.75).map((entry) => ({ id: entry.key, availability: 'exposed', ...(next() < 0.3 ? { efforts: EFFORTS.filter(() => next() < 0.6) } : {}) })) }
    : null;
  return {
    topModels,
    // A pair of a tier some model holds, so most cases map a seat.
    pair: pick(PAIRS.filter((pair) => models.some((entry) => entry.tier === pair[0])).concat(PAIRS.slice(0, 1))),
    writerModel,
    writerKey: form === 'unresolvable' || form === 'absent' || (form === 'alias' && alias && !aliasResolves) ? null : writer.key,
    writerEffort: next() < 0.8 ? pick(efforts) : null,
    complexity: pick(COMPLEXITIES),
    area: next() < 0.25 ? 'payments' : null,
    frontierRoom: next() < 0.6,
    escalated: next() < 0.2,
    provider: next() < 0.15 ? pick(['anthropic', 'openai']) : null,
    harness,
    inventory,
  };
}

function decide(topModels, c, overrides = {}) {
  const mapped = admittedModels(rankModels({ pair: c.pair, topModels, reviewSeat: true, provider: c.provider, harness: c.harness, inventory: c.inventory }))[0] ?? null;
  if (!mapped || typeof mapped.score !== 'number' || typeof mapped.est_usd_per_task !== 'number') return null;
  const decision = equalScoreDecision(mapped, withCtx({
    pair: c.pair, topModels, seat: 'review', reviewSeat: true, complexity: c.complexity, area: c.area, phase: 'review',
    escalated: c.escalated, provider: c.provider, harness: c.harness, inventory: c.inventory,
    writerModel: c.writerModel, writerEffort: c.writerEffort, frontierRoom: c.frontierRoom, ...overrides,
  }));
  return { mapped, decision, final: decision.swap?.row ?? mapped };
}

// ---- the oracle, from the rules alone ----------------------------------------------------------------------------------

function oracle(c, mapped, writerEffort = c.writerEffort) {
  const byKey = new Map(c.topModels.models.map((entry) => [entry.key, entry]));
  const parsed = parsePair(c.pair);
  const tierOf = (row) => byKey.get(row.model).tier;
  const writer = byKey.get(c.writerKey);
  const writerScore = writerEffort ? writer.measured[writerEffort]?.score ?? null : null;
  const overWriterApplies = typeof writerScore === 'number' && ['SIMPLE', 'MODERATE'].includes(c.complexity)
    && !['T4', 'T5'].includes(parsed.level);
  // A floor never lowers the bar: on a T3 pair and in a strict-risk area it is never below the mapped seat's score.
  const held = parsed.level === 'T3' || Boolean(c.area && loadMatrix().risk_floors[c.area]?.independent_review === true);
  let primary = mapped.score;
  if (overWriterApplies) primary = held ? Math.max(writerScore + REVIEW_OVER_WRITER_POINTS, mapped.score) : writerScore + REVIEW_OVER_WRITER_POINTS;
  const m = mapped.est_usd_per_task;
  const wanted = c.provider ?? HARNESS_PROVIDER[c.harness] ?? null;
  const listed = new Map((c.inventory?.models ?? []).map((entry) => [entry.id, entry]));
  const rows = [];
  for (const entry of c.topModels.models) {
    if (wanted && entry.provider !== wanted) continue;
    if (c.inventory && !listed.has(entry.key)) continue;
    for (const effort of EFFORTS) {
      const point = entry.measured[effort];
      // Estimated points never take a review seat; an inventory that lists efforts admits only those.
      if (typeof point?.score !== 'number' || typeof point?.usd_per_task !== 'number') continue;
      const efforts = listed.get(entry.key)?.efforts;
      if (Array.isArray(efforts) && efforts.length > 0 && !efforts.includes(effort)) continue;
      rows.push({ model: entry.key, effort, score: point.score, cost: point.usd_per_task, provider: entry.provider });
    }
  }
  const band = (row) => (row.cost - m <= m * SAME_PRICE_SHARE ? 0 : 1);
  const price = (row) => (Math.abs(row.cost - m) <= m * SAME_PRICE_SHARE ? m : row.cost);
  const apart = (row) => (row.provider !== writer.provider ? 0 : 1);
  const order = (a, b) => band(a) - band(b)
    || price(a) - price(b)
    || apart(a) - apart(b) || b.score - a.score || (a.model < b.model ? -1 : a.model > b.model ? 1 : 0)
    || EFFORTS.indexOf(a.effort) - EFFORTS.indexOf(b.effort);
  const isF = (row) => tierOf(row) === 'F' && parsed.tier !== 'F';
  /** The seat at one bar: a free F, else the first non-F row, else (with room) the first paid F, else null. */
  // The writer's own model at a strictly higher effort than the writer's (the second pass only; the effort known).
  const higher = (row) => row.model === c.writerKey && Boolean(writerEffort) && EFFORTS.indexOf(row.effort) > EFFORTS.indexOf(writerEffort);
  const settle = (bar, sameOk = false) => {
    const admitted = rows.filter((row) => (row.model !== c.writerKey || (sameOk && higher(row))) && row.score >= bar
      && row.cost <= m * (row.model === c.writerKey ? REVIEW_SAME_MODEL_COST_FACTOR : REVIEW_INDEPENDENCE_COST_FACTOR)
      && TIERS.indexOf(tierOf(row)) >= TIERS.indexOf(parsed.tier)).sort(order);
    const nonF = admitted.filter((row) => !isF(row));
    const reference = nonF[0] ?? { score: mapped.score, cost: m };
    const free = !c.frontierRoom ? [] : admitted.filter((row) => isF(row) && row.cost - reference.cost <= reference.cost * SAME_PRICE_SHARE && row.score > reference.score);
    // A row that another row of its own pool beats on cost without scoring lower is never seated.
    const byKey = new Map(c.topModels.models.map((entry) => [entry.key, entry]));
    const replaces = (successor, other) => { for (let at = byKey.get(successor); at?.supersedes; at = byKey.get(at.supersedes)) if (at.supersedes === other) return true; return false; };
    const kept = (rows) => rows.filter((row) => !rows.some((other) => other.estimated !== true && other.cost < row.cost && other.score >= row.score && !replaces(row.model, other.model)));
    const paid = admitted.filter((row) => isF(row));
    if (kept(free).length > 0) return { bar, final: kept(free)[0], frontier: 'free', pool: kept(free), reference, nonF };
    if (kept(nonF).length > 0) {
      // The cheapest seat is not kept for cents: a clearly higher score at up to the clear-gain share more takes its place.
      const [cheapest] = kept(nonF);
      const gains = kept(nonF).filter((row) => row.score - cheapest.score > MARGIN && row.cost <= cheapest.cost * (1 + CLEAR_GAIN_SHARE)).sort((a, b) => b.score - a.score || order(a, b));
      return { bar, final: gains[0] ?? cheapest, cheapest, clearGain: gains.length > 0, frontier: null, pool: kept(nonF), reference, nonF };
    }
    if (c.frontierRoom && kept(paid).length > 0) return { bar, final: kept(paid)[0], frontier: 'paid', pool: kept(paid), reference, nonF };
    return { bar, final: null, frontier: null, pool: [], reference, nonF };
  };
  const otherFirst = settle(primary);
  const first = otherFirst.final ? otherFirst : settle(primary, true);
  const fellBack = !first.final && primary > mapped.score;
  const atMapped = settle(mapped.score);
  const settled = fellBack ? (atMapped.final ? atMapped : settle(mapped.score, true)) : first;
  let status;
  if (!settled.final) status = mapped.model === c.writerKey ? 'none' : 'unmet';
  else if (settled.final.model === c.writerKey) status = 'effort';
  else if (fellBack) status = 'below_bar';
  else status = band(settled.final) === 0 ? 'met' : 'relaxed';
  const result = { ...settled, primary, status, order, firstPoolEmpty: !first.final, fellBack, gaveWay: false };
  return parsed.tier === 'F' ? floorStep(result) : result;

  /**
   * A review seat mapped to tier F is a review floor, which buys strength: a seat another row beats on cost without scoring
   * lower gives way to the best-scoring of those rows, on a lower tier too (never W), and the seat never scores below the
   * seat of the pair right under it. The writer's model and the cost ceiling stay barred.
   */
  function floorStep(before) {
    const sameOk = !before.final || before.final.model === c.writerKey;
    const allowed = rows.filter((row) => (row.model !== c.writerKey || (sameOk && higher(row))) && tierOf(row) !== 'W'
      && row.cost <= m * (row.model === c.writerKey ? REVIEW_SAME_MODEL_COST_FACTOR : REVIEW_INDEPENDENCE_COST_FACTOR));
    let seat = before.final ?? { model: mapped.model, effort: mapped.effort, score: mapped.score, cost: m };
    const stronger = allowed.filter((row) => row.cost < seat.cost && row.score >= seat.score).sort((a, b) => b.score - a.score || a.cost - b.cost || order(a, b))[0];
    seat = stronger ?? seat;
    const under = { ...c, pair: ALL_PAIRS[ALL_PAIRS.indexOf(c.pair) - 1] };
    const underMapped = decide(c.topModels, under)?.mapped;
    const underSeat = underMapped ? oracle(under, underMapped, writerEffort).final ?? underMapped : null;
    const raised = underSeat && underSeat.score > seat.score ? allowed.find((row) => same(row, underSeat)) : null;
    if (!stronger && !raised) return before;
    const final = raised ?? stronger;
    const reached = final.model === c.writerKey ? 'effort' : fellBack ? 'below_bar' : band(final) === 0 ? 'met' : 'relaxed';
    return { ...before, final, status: reached, gaveWay: true };
  }
}

const same = (a, b) => a && b && a.model === b.model && a.effort === b.effort;
const independenceText = (reason) => /review independence/.test(reason);

function check(c, seed) {
  const result = decide(c.topModels, c);
  if (!result) return 0;
  const { mapped, decision, final } = result;
  const where = `seed ${seed}: ${JSON.stringify({ pair: c.pair, writer: c.writerModel, writerEffort: c.writerEffort, complexity: c.complexity, area: c.area, frontierRoom: c.frontierRoom, escalated: c.escalated, provider: c.provider, harness: c.harness, inventory: Boolean(c.inventory), mapped: `${mapped.model}:${mapped.effort}`, final: `${final.model}:${final.effort}`, reason: decision.reason })}`;
  if (!c.writerKey) {
    // P1 (no resolved writer): no independence text at all.
    assert.ok(!independenceText(decision.reason), `P1 ${where}`);
    assert.equal(decision.independence ?? null, null, `P1 ${where}`);
    return 1;
  }
  const expected = oracle(c, mapped);
  const writerModel = final.model === c.writerKey;
  // P1: the none line exactly when the final seat's model is the writer's and it is not a higher thinking level of it.
  assert.equal(decision.reason.includes(REVIEW_INDEPENDENCE_NONE), expected.status === 'none', `P1 ${where}`);
  assert.equal(writerModel, expected.status === 'none' || expected.status === 'effort', `P1 writer ${where}`);
  // The oracle's seat and status are the code's (the mapped seat when the oracle admits none at either bar).
  const want = expected.final ?? { model: mapped.model, effort: mapped.effort };
  assert.ok(same(final, want), `oracle wants ${want.model}:${want.effort}; ${where}`);
  assert.equal(decision.independence, expected.status, `status ${where}`);
  assert.equal(decision.independence_bar, expected.bar, `applied bar ${where}`);
  // P2: the writer's model is final only when no row of another model is admitted at either bar.
  // (the writer's own model is final in the second pass, at a higher effort: status `effort`, or the mapped seat when none).
  if (writerModel && expected.status === 'none') assert.equal(expected.final, null, `P2 ${where}`);
  if (writerModel && expected.status === 'effort') assert.equal(expected.final.model, c.writerKey, `P2 effort ${where}`);
  // P3: a seat other than the mapped one clears the applied bar and the ceiling, is measured and no tier down.
  if (!same(final, mapped)) {
    assert.ok(final.score >= expected.bar, `P3 bar ${expected.bar} ${where}`);
    assert.ok(final.est_usd_per_task <= mapped.est_usd_per_task * (writerModel ? REVIEW_SAME_MODEL_COST_FACTOR : REVIEW_INDEPENDENCE_COST_FACTOR), `P3 ceiling ${where}`);
    assert.notEqual(final.estimated, true, `P3 measured ${where}`);
    const tiers = new Map(c.topModels.models.map((entry) => [entry.key, entry.tier]));
    if (expected.gaveWay) assert.ok(final.score >= mapped.score && tiers.get(final.model) !== 'W', `P3 a seat that gave way is as strong ${where}`);
    else assert.ok(TIERS.indexOf(tiers.get(final.model)) >= TIERS.indexOf(parsePair(c.pair).tier), `P3 tier ${where}`);
  }
  // P4: no row of the settled pool precedes the final one in the order.
  // A clear gain is the one seat that may follow others: then the pool's first row is the cheapest it was measured against.
  if (expected.final && !expected.gaveWay && expected.clearGain) {
    assert.ok(!expected.pool.some((row) => expected.order(row, expected.cheapest) < 0), `P4 cheapest ${where}`);
    assert.ok(expected.final.score - expected.cheapest.score > MARGIN && expected.final.cost <= expected.cheapest.cost * (1 + CLEAR_GAIN_SHARE), `P4 clear gain ${where}`);
  } else if (expected.final && !expected.gaveWay) assert.ok(!expected.pool.some((row) => !same(row, final) && expected.order(row, expected.final) < 0), `P4 ${where}`);
  // P5: a paid F needs room and no admitted non-F row; a free F is at most the reference's cost (1%) and scores higher.
  assert.equal(decision.frontier ?? null, expected.frontier, `P5 frontier kind ${where}`);
  if (decision.frontier === 'paid') {
    assert.ok(c.frontierRoom, `P5 room ${where}`);
    assert.equal(expected.nonF.length, 0, `P5 no non-F ${where}`);
  }
  if (decision.frontier === 'free') {
    assert.ok(final.est_usd_per_task - expected.reference.cost <= expected.reference.cost * SAME_PRICE_SHARE, `P5 free cost ${where}`);
    assert.ok(final.score > expected.reference.score, `P5 free score ${where}`);
  }
  // P6: with the cap spent the decision never takes an F (a free one included), and is the room=true decision when that is no F.
  const withRoom = decide(c.topModels, c, { frontierRoom: true });
  const spent = decide(c.topModels, c, { frontierRoom: false });
  assert.equal(spent.decision.frontier ?? null, null, `P6 ${where}`);
  if ((withRoom.decision.frontier ?? null) === null) assert.ok(same(withRoom.final, spent.final), `P6 equal ${where}`);
  // P7: the key, an api id and the alias of the writer give one decision.
  const provider = c.topModels.models.find((entry) => entry.key === c.writerKey).provider;
  const names = [c.writerKey, `${provider}/${c.writerKey}`, ...(c.harness !== ALIAS_HARNESS ? [] : ALIASES.filter(([, id]) => id === c.writerKey).map(([name]) => name))];
  const outcomes = new Set(names.map((name) => {
    const other = decide(c.topModels, c, { writerModel: name });
    return JSON.stringify([other.final.model, other.final.effort, other.decision.independence, other.decision.reason]);
  }));
  assert.equal(outcomes.size, 1, `P7 ${[...outcomes].join(' | ')} ${where}`);
  // P8: knowing the writer's effort never seats the writer's model where not knowing it seated another model.
  const noEffort = decide(c.topModels, c, { writerEffort: null });
  if (noEffort.final.model !== c.writerKey) assert.ok(final.model !== c.writerKey || decision.independence === 'effort', `P8 ${where}`);
  // P9: below_bar exactly when the pool at the over-writer bar is empty and the pool at the mapped seat's score is not.
  assert.equal(decision.independence === 'below_bar', expected.firstPoolEmpty && expected.primary > mapped.score && expected.final !== null && expected.final.model !== c.writerKey, `P9 ${where}`);
  return 1;
}

test('review seat: the seat is the first admitted row at the over-writer bar, else at the mapped bar; the none line says the writer kept it', () => {
  const base = Number(process.env.REVIEW_SEAT_SEED ?? 20261219);
  let judged = 0;
  for (let index = 0; index < 8000 && judged < 2500; index += 1) {
    const seed = base + index;
    judged += check(generate(random(seed)), seed);
  }
  assert.ok(judged >= 2000, `only ${judged} cases had a mapped seat`);
});

// ---- the F2 witness: a Sonnet-high writer (41, bar 44), an Opus low (35) under 2x, the mapped seat on the writer's model ----

test('F2 witness: no row clears writer + 3, another model clears the mapped bar: below_bar, never the none line; beyond 2x: none', () => {
  const writer = model({ key: 'w-sonnet', tier: 'S', measured: { medium: [31, 0.78], high: [41, 1.64] } });
  const other = (usd) => model({ key: 'x-opus', tier: 'X', measured: { low: [35, usd] } });
  const run = (usd) => {
    const topModels = registry([writer, other(usd)]);
    const mapped = admittedModels(rankModels({ pair: 'S T2', topModels, reviewSeat: true }))[0];
    assert.equal(`${mapped.model}:${mapped.effort}:${mapped.score}`, 'w-sonnet:medium:31', 'fixture: the mapped seat is the writer\'s own model at 31');
    const decision = equalScoreDecision(mapped, withCtx({ pair: 'S T2', topModels, seat: 'review', reviewSeat: true, complexity: 'MODERATE', phase: 'review', writerModel: 'w-sonnet', writerEffort: 'high' }));
    return { decision, final: decision.swap?.row ?? mapped };
  };
  const below = run(0.98);
  assert.equal(`${below.final.model}:${below.final.effort}`, 'x-opus:low');
  assert.equal(below.decision.independence, 'below_bar');
  assert.equal(below.decision.independence_bar, 31, 'the applied bar is the mapped seat\'s score');
  assert.ok(!below.decision.reason.includes(REVIEW_INDEPENDENCE_NONE), below.decision.reason);
  const beyond = run(1.6);
  assert.equal(beyond.final.model, 'w-sonnet');
  assert.equal(beyond.decision.independence, 'none');
  assert.ok(beyond.decision.reason.includes(REVIEW_INDEPENDENCE_NONE), beyond.decision.reason);
});

test('the real registry: on every review seat of every flow the none line is said exactly when the writer kept the seat', () => {
  const matrix = loadMatrix();
  for (const type of ['BUG_FIX', 'FEATURE', 'REFACTOR']) for (const complexity of COMPLEXITIES) for (const provider of ['anthropic', 'openai', null]) {
    for (const room of [true, false]) {
      const flow = estimateFlow(type, complexity, provider, { frontierRoom: room });
      let writer = null;
      for (const phase of flow.phases) {
        if (phase.review_independence) {
          assert.equal((phase.equal_score ?? '').includes(REVIEW_INDEPENDENCE_NONE), phase.review_independence === 'none', `${type} ${complexity} ${provider} ${phase.phase}: ${phase.equal_score}`);
          // The writer's model is the seat only as `none` (the writer's effort or lower) or `effort` (a higher thinking level of it).
          assert.equal(['none', 'effort'].includes(phase.review_independence), phase.model === writer, `${type} ${complexity} ${provider} ${phase.phase}: writer ${writer}, seat ${phase.model}`);
        }
        if (matrix.writing_phases.includes(phase.phase) || (!writer && (matrix.mechanical_phases ?? []).includes(phase.phase))) writer = phase.model;
      }
    }
  }
});
