// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// The review hold as the fold reaches it from real event sequences (round 47): every sequence of the events below, to a depth,
// folded by `reviewState` over the entries `settleVerdicts` leaves, and the shapes the close renders from it. The golden rows
// (tests/review-hold-renders.mjs) and the matrix test (tests/review-hold-matrix.test.mjs) both read the shapes from here, so a
// pinned (shape, review state) pair is one the fold and the gate reach, and every reached pair is pinned; the review state is
// derived from the sequence (`reviewsOf`), as the gate's own marks derive it.
import { settleVerdicts } from '../lib/decisions.mjs';
import { closeShape } from '../lib/flow-gate.mjs';
import { holdKey, reviewState } from '../lib/review-state.mjs';

/** The events a scenario is made of, each stamped at its step's time. */
export const EVENTS = ['B', 'RB', 'S', 'K', 'A', 'RA', 'RAu', 'c', 'r', 'e'];

/**
 * The entries and the review log of a sequence of EVENTS, at t = 10, 20, ...: a command BLOCK (`B`), a reviewer's BLOCK with no
 * records (`RB`), a record BLOCK of the security seat (`S`) or of rank records (`K`), a command APPROVE (`A`), a reviewer's own
 * APPROVE from the last reviewer start (`RA`) or from a start unknown (`RAu`), a change (`c`), a reviewer start with its
 * reviewing dispatch (`r`), and a reviewer's end with its owed entry (`e`), from a start just before it (a reviewer resumed
 * or started after the logged first start: only a verdict recorded after it pays it).
 */
export function scenario(sequence) {
  const entries = [];
  const log = [];
  let start = null;
  let ends = 0;
  sequence.forEach((event, step) => {
    const t = (step + 1) * 10;
    const reviewer = (extra) => ({ kind: 'verdict', at: t, by: 'reviewer', agent: `v${t}`, mark: `m${t}`, since: start, ...extra });
    if (event === 'B') entries.push({ kind: 'verdict', verdict: 'BLOCK', at: t, findings: 2 });
    else if (event === 'RB') entries.push(reviewer({ verdict: 'BLOCK', line: 'verdict: BLOCK' }));
    else if (event === 'S') entries.push(reviewer({ verdict: 'BLOCK', records: 1, security: true, where: 'src/a.js:10', line: 'severity: HIGH' }));
    else if (event === 'K') entries.push(reviewer({ verdict: 'BLOCK', records: 2, security: false, ranks: ['minor', 'nit'], where: 'a.js:1', line: 'rank: minor' }));
    else if (event === 'A') entries.push({ kind: 'verdict', verdict: 'APPROVE', at: t });
    else if (event === 'RA') entries.push(reviewer({ verdict: 'APPROVE' }));
    else if (event === 'RAu') entries.push(reviewer({ verdict: 'APPROVE', since: null }));
    else if (event === 'c') log.push(['c', t, t]);
    else if (event === 'r') {
      entries.push({ kind: 'dispatch', phase: 'review', role: 'code-reviewer', at: t - 1 });
      log.push(['r', t]);
      start = t;
    } else if (event === 'e') {
      ends += 1;
      const agent = `a${ends}`;
      log.push(['e', t, t - 1, agent]);
      entries.push({ kind: 'owed', agent, reason: 'empty', at: t });
    }
  });
  return { entries: settleVerdicts(entries), log };
}

/** The standing of a sequence, as the gate reads it. */
export const standingOf = (sequence) => {
  const { entries, log } = scenario(sequence);
  return reviewState(entries, log);
};

/**
 * The shape of a standing the close renders, or null when nothing holds: the hold's key, whether a reviewer ended with no
 * verdict, the kind of the open block's records (`plain` with none, `none` with no block), and whether the hold's BLOCK is
 * the record block (`same`; false with no record block).
 */
export function shapeOf(standing) {
  const hold = standing?.hold;
  if (!hold) return null;
  const security = standing.security;
  const kind = !hold.block ? 'none' : !security ? 'plain' : security.security === true ? 'security' : 'rank';
  return `${holdKey(hold)} ended=${Number(hold.ended) > 0 ? 1 : 0} block=${kind} same=${Boolean(security && hold.block === security)}`;
}

/** Every sequence of EVENTS of length 1..depth, shortest first, in EVENTS order. */
export function* sequences(depth) {
  let level = [[]];
  for (let n = 1; n <= depth; n += 1) {
    const next = [];
    for (const head of level) for (const event of EVENTS) next.push([...head, event]);
    yield* next;
    level = next;
  }
}

/** A seeded generator (mulberry32), so the random sample is the same on every run. */
export function seeded(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** The depth of the exhaustive walk (depth 5 misses shapes a sixth event reaches), and the seeded sample past it. */
export const DEPTH = 6;
export const SAMPLE = { seed: 47, count: 20000, depth: 8 };

/**
 * The reached shapes: shape -> the first sequence that reaches it (exhaustive to `depth`, shortest first), then the seeded
 * sample, which may reach a shape the walk did not (it then fails the shape-set test until the list names it).
 */
let walked = null;
export function reachedShapes({ depth = DEPTH, sample = SAMPLE } = {}) {
  const standard = depth === DEPTH && sample === SAMPLE;
  if (standard && walked) return new Map(walked);
  const reached = new Map();
  const add = (sequence) => {
    const shape = shapeOf(standingOf(sequence));
    if (shape && !reached.has(shape)) reached.set(shape, sequence);
  };
  for (const sequence of sequences(depth)) add(sequence);
  const random = seeded(sample.seed);
  for (let n = 0; n < sample.count; n += 1) {
    const length = 1 + Math.floor(random() * sample.depth);
    add(Array.from({ length }, () => EVENTS[Math.floor(random() * EVENTS.length)]));
  }
  if (standard) walked = new Map(reached);
  return reached;
}

/**
 * The review states a close over `sequence` can see, as the gate derives them (lib/flow-gate.mjs: `markChanged` sets
 * `changed` and takes back `reviewed`, `markReviewed` sets `reviewed`, `owesReview` asks for `changed` with no review passed,
 * or the closing command's own change, `unexecuted` a reviewer started and no check executed): with no change logged, none, or
 * due by the closing command's own change; with a change after the last reviewer start, due; with a reviewer start after the
 * last change, none (it executed a check), unexecuted (it ran none), or due by the closing command's own change.
 */
export function reviewsOf(sequence) {
  const c = sequence.lastIndexOf('c');
  const r = sequence.lastIndexOf('r');
  if (c === -1) return ['none', 'due'];
  if (r < c) return ['due'];
  return ['none', 'unexecuted', 'due'];
}

/**
 * The reached (shape, review state) pairs: `<shape> review=<R>` -> the first sequence that reaches it, by the same walk and
 * sample as `reachedShapes`.
 */
let walkedRows = null;
export function reachedRows({ depth = DEPTH, sample = SAMPLE } = {}) {
  const standard = depth === DEPTH && sample === SAMPLE;
  if (standard && walkedRows) return new Map(walkedRows);
  const reached = new Map();
  const add = (sequence) => {
    const shape = shapeOf(standingOf(sequence));
    if (!shape) return;
    for (const R of reviewsOf(sequence)) if (!reached.has(`${shape} review=${R}`)) reached.set(`${shape} review=${R}`, sequence);
  };
  for (const sequence of sequences(depth)) add(sequence);
  const random = seeded(sample.seed);
  for (let n = 0; n < sample.count; n += 1) {
    const length = 1 + Math.floor(random() * sample.depth);
    add(Array.from({ length }, () => EVENTS[Math.floor(random() * EVENTS.length)]));
  }
  if (standard) walkedRows = new Map(reached);
  return reached;
}

/** The review due at close, as the gate passes it: none, due, or due with a reviewer that ran no check. */
export const REVIEWS = { none: null, due: { review: 'BUG_FIX', unexecuted: false }, unexecuted: { review: 'BUG_FIX', unexecuted: true } };

/** The refusal of a close over `standing` with the review `R` (a REVIEWS key) and `extra` detail, as the gate composes it. */
export function closeRender(standing, R, extra = {}) {
  const due = REVIEWS[R];
  const { why, detail } = closeShape(standing, { review: due?.review ?? null, surfaces: extra.surfaces ?? [] });
  return why ? { why, detail: { ...extra, ...(due ? { unexecuted: due.unexecuted } : {}), ...detail } } : null;
}
