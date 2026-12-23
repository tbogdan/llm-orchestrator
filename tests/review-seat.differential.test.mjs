// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// With no resolved writer, equalScoreDecision returns the same outcome, swap row, reason text and refused list as the
// router committed at the baseline commit d149247 (BASELINE in review-seat-fixtures.mjs), for the same inputs. Seeded no-writer cases vary the pair, complexity, phase, escalation,
// provider and harness, estimated rows, an inventory subset, the margin (0, 1, 3, off), write, review and critical seats,
// and costs on a grid that hits the exact 1% boundary and ties within 1% below the mapped cost.
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { isDeepStrictEqual } from 'node:util';

import { rankModels, admittedModels, equalScoreDecision, SAME_PRICE_SHARE, classify, reviewContext, seatEscalated, loadMatrix, loadTopModels } from '../lib/router.mjs';
import { isReviewerRole } from '../lib/roles.mjs';
import { readScoreMargin } from '../lib/vocabulary.mjs';
import { random, model, registry, headRouter, withCtx, EFFORTS, TIERS } from './review-seat-fixtures.mjs';

const PAIRS = ['W T2', 'S T1', 'S T2', 'S T3', 'X T2', 'X T3', 'X T4', 'F T3'];
const PHASES = ['implementation', 'fix', 'review', 'plan', 'explore', 'mechanical', null];
const MARGINS = [0, 1, 3, 'off', undefined];

function generate(next) {
  const pick = (list) => list[Math.floor(next() * list.length)];
  const base = pick([0.4, 0.78, 1.2]);
  // Costs around the base: the exact 1% edges, ties within 1% below it, and cheaper and dearer points.
  const grid = [base, base * (1 + SAME_PRICE_SHARE), base * (1 - SAME_PRICE_SHARE), base * 0.995, base * 0.999, base * 1.005, base * 1.0101, base * 0.5, base * 0.9, base * 1.5, base * 2.1];
  const count = 2 + Math.floor(next() * 5);
  const models = [];
  for (let index = 0; index < count; index += 1) {
    const measured = {};
    const estimated = {};
    for (const effort of EFFORTS) {
      const roll = next();
      if (roll < 0.4) continue;
      const point = [20 + Math.floor(next() * 12), pick(grid)];
      if (roll < 0.5) estimated[effort] = point; else measured[effort] = point;
    }
    if (Object.keys(measured).length === 0) measured.medium = [25, base];
    models.push(model({ key: `m-${String.fromCharCode(97 + index)}`, provider: next() < 0.5 ? 'anthropic' : 'openai', tier: pick(TIERS), measured, estimated }));
  }
  const topModels = registry(models);
  const inventory = next() < 0.3
    ? { models: models.filter(() => next() < 0.7).map((entry) => ({ id: entry.key, availability: 'exposed', ...(next() < 0.3 ? { efforts: EFFORTS.filter(() => next() < 0.6) } : {}) })) }
    : null;
  const review = next() < 0.4;
  return {
    topModels,
    pair: pick(PAIRS.filter((pair) => models.some((entry) => entry.tier === pair[0])).concat(PAIRS.slice(0, 1))),
    complexity: pick(['SIMPLE', 'MODERATE', 'COMPLEX', 'CRITICAL']),
    phase: pick(PHASES),
    escalated: next() < 0.2,
    provider: next() < 0.2 ? pick(['anthropic', 'openai']) : null,
    harness: next() < 0.2 ? pick(['claude', 'codex']) : null,
    inventory,
    margin: pick(MARGINS),
    area: next() < 0.2 ? pick(['payments', 'business-logic', null]) : null,
    seat: review ? 'review' : 'write',
    reviewSeat: review,
    independentReview: next() < 0.1,
  };
}

const view = (decision) => ({
  outcome: decision.outcome,
  swap: decision.swap ? `${decision.swap.row.model}:${decision.swap.row.effort}` : null,
  same_price: decision.swap?.same_price ?? null,
  saved_usd: decision.swap?.saved_usd ?? null,
  reason: decision.reason,
  refused: (decision.refused ?? []).map((row) => `${row.model}:${row.effort}`),
});

test('no resolved writer: the decision is the baseline\'s (outcome, swap row, same_price, saved_usd, reason, refused)', async () => {
  const head = await headRouter();
  const base = Number(process.env.REVIEW_SEAT_SEED ?? 20261220);
  let judged = 0;
  let compared = 0;
  let moved = 0;
  for (let index = 0; index < 9000 && judged < 3000; index += 1) {
    const seed = base + index;
    const c = generate(random(seed));
    const rankOptions = { pair: c.pair, topModels: c.topModels, provider: c.provider, harness: c.harness, inventory: c.inventory, reviewSeat: c.reviewSeat, independentReview: c.independentReview };
    let mapped;
    try { mapped = admittedModels(rankModels(rankOptions))[0] ?? null; } catch { continue; }
    if (!mapped) continue;
    const options = { pair: c.pair, topModels: c.topModels, provider: c.provider, harness: c.harness, inventory: c.inventory, complexity: c.complexity, phase: c.phase, escalated: c.escalated, margin: c.margin, area: c.area, seat: c.seat, reviewSeat: c.reviewSeat, independentReview: c.independentReview };
    // A writer named but not resolvable is no writer: the same decision.
    for (const extra of [{}, { writerModel: 'no-such-model-anywhere', writerEffort: 'high' }]) {
      const now = view(equalScoreDecision(mapped, withCtx({ ...options, ...extra })));
      const then = view(head.equalScoreDecision(mapped, options));
      // The two intended changes since the baseline (20 Dec): a bridged point's cost counts as estimated (owner decision), so its
      // `$X` figure, and a saving derived from it, print `~$X ... estimated`; and a positive figure below the registry
      // precision prints `<$0.0001` where the baseline printed `$0.00` (lib/cost-figure.mjs renderCost). Every other word is the baseline's.
      // The third intended change (t484, 20 Dec): the W-tier refusal says what the rule does, on every seat kind (no W model takes a
      // higher seat in a strict-risk area), where the baseline said "replaces a higher seat only on a writing seat"; the baseline
      // sentence is restored here for that one sentence, and every other word stays the baseline's.
      const unmark = (reason) => (typeof reason === 'string'
        ? pluralNeutral(reason).replace(/~(<?\$[\d.]+(?:\/task)?) estimated/g, (_, figure) => figure)
          .replace(/<\$0\.0001\//g, () => '$0.00/')
          .replace(/a W-tier model takes no higher seat in a strict-risk area \(([^)]*)\)/g, (_, area) => `a W-tier model replaces a higher seat only on a writing seat outside the strict-risk areas (${area})`)
        : reason);
      const label = `seed ${seed}: ${JSON.stringify({ ...c, topModels: undefined, extra })}`;
      const [said, before] = [{ ...now, reason: unmark(now.reason) }, { ...then, reason: unmark(then.reason) }];
      compared += 1;
      if (!isDeepStrictEqual(said, before) && c.reviewSeat && c.pair.startsWith('F ')) {
        // The third rule (tests/floor-seat-strength.test.mjs): a review floor on tier F takes the stronger seat, which may cost more.
        const [seat, old] = [seatOf(mapped, now.swap, c.topModels), seatOf(mapped, then.swap, c.topModels)];
        assert.ok(seat.score >= old.score, `${label}: the seat scores ${seat.score}, the baseline's ${old.score}`);
        assert.match(now.reason, /so it is never chosen|a higher floor never gets a weaker seat/, label);
      } else if (!isDeepStrictEqual(said, before) && newRuleReaches(mapped, then.swap, c.topModels, c.margin ?? 2)) {
        moved += 1;
        assertNoWorse(seatOf(mapped, now.swap, c.topModels), seatOf(mapped, then.swap, c.topModels), label);
      } else assert.deepEqual(said, before, label);
      // ... and that change is complete: every figure of a bridged seat (`estimated score S, $X/task`) is marked.
      for (const match of String(now.reason ?? '').matchAll(/estimated score [^,]+, (~?<?\$[\d.]+\/task)( estimated)?/g)) {
        assert.ok(match[2] && match[1].startsWith('~'), `seed ${seed}: the bridged figure ${match[1]} is not marked: ${now.reason}`);
      }
    }
    judged += 1;
  }
  assert.ok(judged >= 3000, `only ${judged} cases mapped a seat`);
  // The exception stays an exception: the two rules move about 1.5% of the cases, and some case shows them.
  assert.ok(moved > 0 && moved <= compared * MOVED_SHARE, `${moved} of ${compared} decisions differ from the baseline by the two new rules`);
});

// Two rules changed after the baseline and have their own tests (tests/seat-choice.test.mjs): a clear gain at nearly the
// same price is taken, and a row another row beats on cost without scoring lower is never seated. A decision may differ from
// the baseline only where one of them reaches it, and then the seat scores at least as high and costs at most the tolerance more.
const MOVED_SHARE = 0.03;
const LIVE_MOVES = ['claude-sonnet-5-6 high -> claude-opus-5-6:low'];
const CLEAR_GAIN_SHARE = loadMatrix().review_seat.clear_gain_price_share;
const pointsIn = (top) => top.models.flatMap((entry) => Object.values(entry.measured ?? {})).filter((point) => typeof point?.score === 'number' && typeof point?.usd_per_task === 'number');
/** The score and cost of the seat a decision gives: its swap (`model:effort`), else the mapped seat. */
const seatOf = (mapped, swap, top) => {
  const [key, effort] = (swap ?? '').split(':');
  const entry = swap ? top.models.find((model) => model.key === key) : null;
  const point = [entry?.measured?.[effort], entry?.estimated?.[effort]].find((found) => typeof found?.score === 'number');
  return point ? { score: point.score, usd: point.usd_per_task } : { score: mapped.score, usd: mapped.est_usd_per_task };
};
function newRuleReaches(mapped, swap, top, margin) {
  if (!mapped) return false;
  const old = seatOf(mapped, swap, top);
  const at = mapped.est_usd_per_task;
  return pointsIn(top).some((point) => (typeof margin === 'number' && point.usd_per_task > at && point.usd_per_task <= at * (1 + CLEAR_GAIN_SHARE) && point.score - mapped.score > margin)
    || (point.usd_per_task < old.usd && point.score >= old.score));
}
function assertNoWorse(now, old, label) {
  assert.ok(now.score >= old.score, `${label}: the seat scores ${now.score}, the baseline's ${old.score}`);
  assert.ok(now.usd <= old.usd * (1 + CLEAR_GAIN_SHARE), `${label}: the seat costs ${now.usd}, the baseline's ${old.usd}`);
}

// Router level, with no writer: every flow phase, with no role, each phase role, a reviewer and a writer role, on no
// harness, claude and codex, with the default margin and off. The one intended change is the review-seat rule
// (lib/roles.mjs reviewSeatOf): a seat the baseline ranked as a write seat (no review gate or floor) that the rule now names a
// review seat (a reviewer role, or a phase that seats reviewers only) ranks as a review seat. Exactly that predicate is
// excluded from the comparison with the baseline, and inside it the ranking is the review-seat ranking. Elsewhere the ranking and
// the reason are the baseline's; a seat with no writer says nothing about independence anywhere.
// The registry holds deprecated fallbacks since the v5.1 refresh (frozen older readings). the baseline's router has no notion of them,
// and the current one ranks a deprecated model behind every current model (tests/deprecated-and-carried-cost.test.mjs), so this
// comparison runs on the registry without them: the one rule that differs is covered by its own test, and nothing else may.
// The same holds for the succession tolerance on the cache-read price (tests/successor-same-family.test.mjs): Sonnet 5.6 lists a
// cache read of $0.20 against $0.10 for Sonnet 5.5 and still succeeds it on the per-task cost, a rule the baseline router lacks;
// on this comparison's copy the cache-read price of Sonnet 5.6 is set to its predecessor's, so the baseline's strict rule holds too.
const LIVE = (() => {
  const top = structuredClone(loadTopModels());
  top.models = top.models.filter((entry) => entry.lifecycle?.status !== 'deprecated');
  top.models.find((entry) => entry.key === 'claude-sonnet-5-6').price.cache_read_usd_per_mtok = top.models.find((entry) => entry.key === 'claude-sonnet-5-5').price.cache_read_usd_per_mtok;
  return top;
})();

// The one additive difference to the baseline: a point whose $/task is carried (`usd_estimated`) is marked on its row (and on the
// cost_multiplier of its marginal step, `cost_multiplier_estimated`) and `~$X/task estimated` in the reason
// (tests/estimated-cost-swap.test.mjs). The comparison reads both sides without that marker.
// The second intended difference to the baseline (`measuredConfigs`, lib/router.mjs): a point whose $/task is carried never dominates
// another row, where the baseline let it. A row the baseline marks `dominated` and the head does not is accepted only when no
// measured point dominates it and a carried point does; the baseline's flag is then read as the head's.
const dominatedBy = (row, points) => points.some((point) => point.usd < row.est_usd_per_task && point.score >= row.score);
const pointsOf = (top, carried) => top.models.filter((entry) => !(typeof entry.measurement_note === 'string' && /fallback/i.test(entry.measurement_note)))
  .flatMap((entry) => Object.values(entry.measured ?? {}).filter((point) => typeof point?.score === 'number' && typeof point?.usd_per_task === 'number' && (point.usd_estimated === true) === carried)
    .map((point) => ({ score: point.score, usd: point.usd_per_task })));
const reconcileDomination = (now, then, top) => now.map((row, at) => {
  const other = then[at];
  if (!other || row.dominated === other.dominated || row.dominated !== false || other.dominated !== true) return row;
  const allowed = typeof row.est_usd_per_task === 'number' && typeof row.score === 'number' && !dominatedBy(row, pointsOf(top, false)) && dominatedBy(row, pointsOf(top, true));
  return allowed ? { ...row, dominated: true } : row;
});

const withoutStepMark = (step) => { if (!step) return step; const { cost_multiplier_estimated, ...rest } = step; return rest; };
const withoutCostMark = (rows) => rows.map(({ usd_estimated, ...row }) => ('marginal_thinking' in row ? { ...row, marginal_thinking: withoutStepMark(row.marginal_thinking) } : row));
const withoutCostText = (text) => text.replace(/~(<?\$[0-9.]+\/task) estimated\b/g, '$1');

// The plural hedges (t441): the baseline wrote `point(s)`, `file(s)`, and the sweep writes the count's own plural. Both sides
// drop the hedge and fold these nouns to their singular, so only a plural-only difference is passed; every other word is compared.
const PLURAL_NOUNS = /\b(point|phase|swap|model|shard|value|task|time|failure|pass|day|upgrade|file|interface|bridge model)s\b/g;
const pluralNeutral = (text) => String(text ?? '').replace(/\((?:es|s)\)/g, '').replace(PLURAL_NOUNS, '$1');

test('router level, no writer: ranking and reason are the baseline\'s outside the review-seat predicate; inside it the ranking is the review-seat ranking', async () => {
  const head = await headRouter();
  const matrix = loadMatrix();
  let compared = 0;
  let inPredicate = 0;
  const movedLive = new Set();
  for (const [task, flow] of Object.entries(matrix.task_flows)) {
    for (const entry of flow.phases) {
      for (const role of [...new Set([null, ...(entry.roles ?? []), 'code-reviewer', 'backend-fixer'])]) {
        for (const harness of [null, 'claude', 'codex']) {
          for (const margin of [undefined, readScoreMargin('off').value]) {
            const input = { task_type: task, phase: entry.phase, role, complexity: 'MODERATE', harness };
            let then;
            try { then = head.classify(input); } catch { continue; }
            const now = classify(input);
            // A pair another change of this tree moved is not this comparison's subject.
            if (now.pair !== then.pair) continue;
            const ctx = reviewContext({ classification: now, phase: entry.phase, role, harness });
            const rank = { pair: now.pair, provider: null, harness, inventory: null, independentReview: now.independent_review, topModels: LIVE };
            const ranked = rankModels({ ...rank, reviewSeat: ctx.reviewSeat });
            const swap = { provider: null, harness, inventory: null, area: null, complexity: 'MODERATE', phase: now.phase, margin, escalated: seatEscalated(now), pair: now.pair, independentReview: now.independent_review };
            const mapped = admittedModels(ranked)[0] ?? null;
            const decision = equalScoreDecision(mapped, { ...swap, ctx });
            const { reason } = decision;
            const label = `${task} ${entry.phase} role ${role} harness ${harness} margin ${margin}`;
            assert.doesNotMatch(reason, /independence/, `${label}: no writer, nothing about independence`);
            // The baseline ranked on classify's review_seat and decided the swap on review_seat or a reviewer role.
            const headRankSeat = then.review_seat === true;
            const headSwapSeat = headRankSeat || isReviewerRole(role);
            const predicate = ctx.reviewSeat && !headRankSeat;
            if (predicate) {
              inPredicate += 1;
              const headSeat = head.rankModels({ ...rank, reviewSeat: true });
              assert.deepEqual(withoutCostMark(reconcileDomination(ranked, headSeat, LIVE)), headSeat, `${label}: the review-seat ranking`);
            } else {
              assert.equal(ctx.reviewSeat, headRankSeat, label);
              const headBase = head.rankModels({ ...rank, reviewSeat: headRankSeat });
              assert.deepEqual(withoutCostMark(reconcileDomination(ranked, headBase, LIVE)), headBase, `${label}: baseline ranking`);
            }
            if (ctx.reviewSeat === headSwapSeat) {
              const headRanked = head.rankModels({ ...rank, reviewSeat: headRankSeat });
              const headDecision = head.equalScoreDecision(head.admittedModels(headRanked)[0] ?? null, { ...swap, reviewSeat: headSwapSeat, seat: headSwapSeat ? 'review' : 'write' });
              const [said, before] = [pluralNeutral(withoutCostText(reason)), pluralNeutral(headDecision.reason)];
              const oldSwap = view(headDecision).swap;
              if (!predicate && said !== before && newRuleReaches(mapped, oldSwap, LIVE, margin === undefined ? 2 : margin)) {
                movedLive.add(`${mapped.model} ${mapped.effort} -> ${view(decision).swap}`);
                assertNoWorse(seatOf(mapped, view(decision).swap, LIVE), seatOf(mapped, oldSwap, LIVE), label);
              } else if (!predicate) assert.equal(said, before, `${label}: baseline reason`);
            } else {
              assert.ok(predicate, `${label}: a swap-seat change outside the predicate`);
            }
            compared += 1;
          }
        }
      }
    }
  }
  assert.ok(compared > 500, `compared ${compared}`);
  assert.ok(inPredicate > 0, 'the predicate holds somewhere');
  // Every seat the two new rules move on the shipped registry, by name: another one is looked at before it is added.
  assert.deepEqual([...movedLive].sort(), LIVE_MOVES);
});
