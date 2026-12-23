// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// The seat that runs: a SIMPLE writer is lowered whatever the read-only flag says, no seat costs more than another
// available one that scores as high, an exploration goes to the cheapest seat clearly above the current one or nowhere, and a clearly better score
// wins at nearly the same price. Seats are compared by their figures, never by name.
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';

import { DEFAULT_SCORE_MARGIN } from '../lib/vocabulary.mjs';
import { classify, equalScoreDecision, loadMatrix, loadTopModels, rankModels, admittedModels, seatDecision } from '../lib/router.mjs';

const registry = loadTopModels();
const HARNESS_PROVIDER = { claude: 'anthropic', codex: 'openai' };

/** Every seat the harness can start without an inventory. */
function available(harness) {
  const seats = [];
  for (const model of registry.models) {
    if (model.provider !== HARNESS_PROVIDER[harness] || model.lifecycle?.status === 'deprecated' || model.caps?.requires_explicit_flag) continue;
    const efforts = Object.keys(model.measured ?? {});
    const cap = efforts.indexOf(model.caps?.max_effort);
    for (const effort of cap === -1 ? efforts : efforts.slice(0, cap + 1)) {
      const point = model.measured[effort];
      if (typeof point?.score === 'number' && typeof point?.usd_per_task === 'number' && point.usd_estimated !== true) seats.push({ model: model.key, tier: model.tier, effort, score: point.score, usd: point.usd_per_task });
    }
  }
  return seats;
}
const dominator = (harness, row) => available(harness).find((seat) => seat.usd < row.est_usd_per_task && seat.score >= row.score);

/** The seat route decides for a classification, as route.mjs asks for it. */
function decide(input) {
  const result = classify(input);
  const decided = seatDecision({
    pair: result.pair, reviewFloor: result.review_floor ?? null, independentReview: result.independent_review,
    rank: { harness: input.harness },
    swap: { area: input.area ?? null, complexity: result.complexity, phase: result.phase, margin: 2, explored: result.explored === true,
      exploreSeat: result.explore_seat ?? null, advisor: result.advisor_seat === true },
  });
  return { result, decided, pick: decided.pick };
}

const IMPLEMENT = { task_type: 'FEATURE', phase: 'implementation', role: 'backend-fixer', harness: 'claude' };

test('a SIMPLE implementation is lowered the same with and without the cheap read-only flag', () => {
  for (const harness of ['claude', 'codex']) {
    for (const complexity of ['SIMPLE', 'MODERATE']) {
      const plain = classify({ ...IMPLEMENT, harness, complexity });
      const flagged = classify({ ...IMPLEMENT, harness, complexity, cheap_read_only: true });
      assert.equal(flagged.pair, plain.pair, `${harness} ${complexity}`);
    }
  }
  assert.notEqual(classify({ ...IMPLEMENT, complexity: 'SIMPLE', cheap_read_only: true }).pair, classify({ ...IMPLEMENT, complexity: 'MODERATE' }).pair);
});

test('no dispatched seat costs more than an available seat that scores as high; only the advisor keeps its own', () => {
  const matrix = loadMatrix();
  const inputs = [];
  for (const [task_type, flow] of Object.entries(matrix.task_flows)) {
    for (const phase of flow.phases) for (const role of phase.roles ?? []) for (const complexity of ['SIMPLE', 'MODERATE', 'COMPLEX', 'CRITICAL']) inputs.push({ task_type, phase: phase.phase, role, complexity });
  }
  for (const kind of Object.keys(matrix.default_routing)) inputs.push({ kind });
  inputs.push({ kind: 'frontier', risk: 'critical' }, { area: 'cross-system-redesign', task_type: 'FEATURE', phase: 'implementation', role: 'backend-fixer' });
  const dominated = [];
  for (const harness of ['claude', 'codex']) {
    for (const input of inputs) {
      let got;
      try { got = decide({ ...input, harness }); } catch { continue; }
      const { pick, result } = got;
      if (!pick || result.advisor_seat) continue;
      // A review floor and an implementation floor below the frontier tier are policy: only the frontier tier gives way.
      const tier = registry.models.find((model) => model.key === pick.model).tier;
      const other = dominator(harness, pick);
      if (other && (other.tier === tier || tier === 'F')) dominated.push(`${harness} ${JSON.stringify(input)}: ${pick.model} ${pick.effort} by ${other.model} ${other.effort}`);
    }
  }
  assert.deepEqual(dominated, []);
});

test('the advisor keeps the frontier seat it is mapped to, dominated or not', () => {
  const got = decide({ task_type: 'FEATURE', phase: 'plan', role: 'advisor', harness: 'claude' });
  assert.equal(got.result.advisor_seat, true);
  assert.equal(got.decided.decision.swap, null);
  assert.equal(registry.models.find((model) => model.key === got.pick.model).tier, 'F');
});

test('an exploration seats the cheapest undominated seat that scores above the current one by more than the margin, and is refused when there is none', () => {
  for (const harness of ['claude', 'codex']) {
    for (const complexity of ['SIMPLE', 'MODERATE']) {
      const input = { ...IMPLEMENT, harness, complexity };
      const current = decide(input).pick;
      const { pick, result } = decide({ ...input, explore_tier: 'F' });
      assert.ok(pick.score - current.score > DEFAULT_SCORE_MARGIN, `${harness} ${complexity}: ${pick.score} is not clearly above ${current.score}`);
      assert.equal(dominator(harness, pick), undefined, `${harness}: ${pick.model} ${pick.effort}`);
      assert.equal(registry.models.find((model) => model.key === pick.model).tier, result.tier, 'the tier printed is the seat tier');
      const cheaper = available(harness).filter((seat) => ['X', 'F'].includes(seat.tier) && seat.score - current.score > DEFAULT_SCORE_MARGIN && seat.usd < pick.est_usd_per_task);
      assert.deepEqual(cheaper, [], `${harness} ${complexity}: ${pick.model} ${pick.effort} is not the cheapest clear gain`);
    }
  }
  const top = { revision: 3, models: [{ id: 'm', canonical_id: registry.models.find((model) => model.key === decide(IMPLEMENT).pick.model).key, availability: 'available' }] };
  assert.throws(() => classify({ ...IMPLEMENT, inventory: top, explore_tier: 'F' }), /no undominated seat scores clearly above/);
});

/** A copy of the registry with one anthropic pair of seats: the mapped S seat and a dearer X one. */
function pairRegistry(dearer) {
  const copy = structuredClone(registry);
  const base = copy.models.find((model) => model.provider === 'anthropic' && model.tier === 'S' && !model.lifecycle);
  const above = copy.models.find((model) => model.provider === 'anthropic' && model.tier === 'X' && !model.lifecycle);
  for (const model of [base, above]) { model.estimated = {}; delete model.supersedes; delete model.ladder; }
  base.measured = { high: { score: 54, usd_per_task: 1 } };
  above.measured = { low: dearer };
  copy.models = [base, above];
  return copy;
}
const sameRule = (dearer) => {
  const topModels = pairRegistry(dearer);
  const mapped = admittedModels(rankModels({ pair: 'S T3', harness: 'claude', topModels }))[0];
  return equalScoreDecision(mapped, { pair: 'S T3', harness: 'claude', topModels, complexity: 'MODERATE', phase: 'implementation' }).swap;
};

test('a clearly better score wins within the price tolerance, not beyond it and not inside the noise band', () => {
  const share = loadMatrix().review_seat.clear_gain_price_share;
  assert.equal(share, 0.05);
  const taken = sameRule({ score: 59, usd_per_task: 1.014 });
  assert.equal(taken?.row.score, 59);
  assert.equal(taken.same_price, true);
  assert.equal(taken.saved_usd, 0);
  assert.equal(sameRule({ score: 59, usd_per_task: 1.06 }), null, 'beyond the tolerance');
  assert.equal(sameRule({ score: 56, usd_per_task: 1.014 }), null, 'a gain inside the noise band');
  assert.equal(sameRule({ score: 55, usd_per_task: 1.005 })?.row.score, 55, 'the narrow same-price rule still takes any higher score');
});
