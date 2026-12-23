// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// The review hold as every message renders it, one row per state and message, for the golden file
// (tests/fixtures/review-hold.golden.txt) and the tests that read it: tests/review-hold-text.test.mjs (exact match, the table's
// properties) and tests/review-rendered-text.test.mjs (the rendered-text guard over every row).
import { denialFor } from '../lib/flow-gate.mjs';
import { approveLine, recordText, reviewState } from '../lib/review-state.mjs';
import { MAX_HOOK_PAYLOAD_BYTES_TEXT, REVIEW_MESSAGE_LIMIT_TEXT } from '../lib/review-tokens.mjs';
import { OWED_REASONS } from '../lib/security-review.mjs';
import { closeRender, reachedRows, reachedShapes, REVIEWS, standingOf } from './review-hold-scenarios.mjs';

/**
 * The hold states `reviewState` can reach with a BLOCK open, as [need, why, approve]: the need is 'fix' until a change is
 * logged after the BLOCK, so (fix, unreviewed) cannot happen, and a stale APPROVE follows a reviewer start, so its need is
 * 'verdict' (tests/review-rendered-text.test.mjs pins this list to the fold).
 */
export const FINDING_STATES = [['fix', 'block', false], ['fix', 'unchanged', true], ['review', 'block', false], ['review', 'unreviewed', true], ['verdict', 'block', false], ['verdict', 'unreviewed', true], ['verdict', 'stale', true]];

const verdict = (v, at, findings) => ({ kind: 'verdict', verdict: v, at, ...(findings === undefined ? {} : { findings }) });
export const reviewerDispatch = { kind: 'dispatch', phase: 'review', role: 'code-reviewer', at: 1 };
/** [entries, log] that reach each row of FINDING_STATES, in its order, then the owed state (two reviewers ended, no verdict). */
export const STATE_CASES = [
  [[verdict('BLOCK', 10, 2)], []],
  [[verdict('BLOCK', 10, 2), verdict('APPROVE', 20)], []],
  [[verdict('BLOCK', 10, 2)], [['c', 15, 15]]],
  [[verdict('BLOCK', 10, 2), verdict('APPROVE', 20)], [['c', 15, 15]]],
  [[verdict('BLOCK', 10, 2)], [['c', 15, 15], ['r', 17]]],
  [[verdict('BLOCK', 10, 2), verdict('APPROVE', 16)], [['c', 15, 15], ['r', 17]]],
  // A reviewer's own APPROVE after the reviewer start, from a reviewer whose start the gate did not see.
  [[verdict('BLOCK', 10, 2), { ...verdict('APPROVE', 20), by: 'reviewer', since: null }], [['c', 15, 15], ['r', 17]]],
];
export const OWED_CASE = [[reviewerDispatch], [['e', 20, 18, 'a1'], ['e', 30, 25, 'a2']]];
/** A recorded BLOCK the gate read (`run.block_read`) that is gone from the decisions, with no reviewer's end. */
const READ = { blockRead: { block: '10:BLOCK:1', keys: ['10:BLOCK:1'], skipped: 0 } };
export const LOST_CASE = [[], [], READ];
/** The same beside an older BLOCK that stands, and beside a reviewer that ended with no verdict. */
const LOST_BESIDE = { block: [[verdict('BLOCK', 5, 2)], [], { blockRead: { ...READ.blockRead, keys: ['5:BLOCK:1', '10:BLOCK:1'] } }], ended: [OWED_CASE[0], OWED_CASE[1].slice(0, 1), READ] };

/** Every reachable hold key: one per row of FINDING_STATES, then `owed` and `lost`. */
export const HOLD_STATES = [...FINDING_STATES.map(([need, why]) => `${need}.${why}`), 'owed', 'lost'];

export const findingHold = (need, why, approve, findings, line) => ({ why, need, approve: approve ? { kind: 'verdict', verdict: 'APPROVE' } : null, block: { findings, ...(line ? { line } : {}) }, ended: 0, owed: null });
export const owedHold = (ended, owed) => ({ why: 'verdict', need: 'verdict', approve: null, block: null, ended, owed });
const SECURITY = { security: true, records: 1, where: 'src/a.js:10', line: 'x' };
const RANK = { security: false, records: 2, ranks: ['minor', 'nit'], where: 'a.js:1', line: 'y' };
const ITEMS = [{ id: 't1', title: 'item 1', status: 'open', session: 's1' }];
const OWED_CLASS = { encoded: 'bidi', block: 'not_last' };
const OWED_OF = (reason) => (reason === null ? null : (reason === 'block' ? { reason, class: OWED_CLASS.block } : { reason, n: 3, line: 'L', ...(OWED_CLASS[reason] ? { class: OWED_CLASS[reason] } : {}) }));

/** The standing a reached shape's first sequence folds to, with `hold` changed by `change` (a fact the data line carries). */
const standingWith = (shapes, shape, change = (hold) => hold) => {
  const standing = standingOf(shapes.get(shape));
  return { ...standing, hold: change(standing.hold) };
};

/**
 * Every golden row: [id, text]. The `hold.<shape> review=<R>` rows are generated from the (shape, review state) pairs the
 * fold and the gate reach (tests/review-hold-scenarios.mjs `reachedRows`), never written by hand: one close per reached pair
 * (review none, due, or due with a reviewer that ran no check), as the gate composes it (`closeShape`), each rendered from its
 * shape's first sequence so its data line stays the same. The rest vary one fact of a reached shape
 * (the count, the owed reason, the done definition, a work item, a replacing start), then the holds of a recorded BLOCK that is
 * lost (`lost <key>`, and `delta lost`: no sequence of the walk loses one), then the CLI's lines.
 */
export function goldenRows(cli = 'cli') {
  const rows = [];
  const shapes = reachedShapes();
  const render = (standing, R, extra = {}) => {
    const shape = closeRender(standing, R, extra);
    return denialFor(cli, shape.why, shape.detail);
  };
  const reached = reachedRows();
  for (const shape of [...shapes.keys()].sort()) {
    for (const R of Object.keys(REVIEWS)) if (reached.has(`${shape} review=${R}`)) rows.push([`hold.${shape} review=${R}`, render(standingWith(shapes, shape), R)]);
  }
  const plain = 'fix.block ended=0 block=plain same=false';
  rows.push([`hold.${plain} dod`, render(standingWith(shapes, plain), 'none', { dod: { findings: 2 } })]);
  rows.push([`hold.${plain} todo`, render(standingWith(shapes, plain), 'none', { todo: ITEMS, todoSession: 's1' })]);
  rows.push([`hold.${plain} capture`, render(standingWith(shapes, plain), 'none', { capture: true, type: 'BUG_FIX' })]);
  for (const findings of [undefined, 0]) {
    rows.push([`hold.${plain} findings=${findings ?? 'unknown'}`, render(standingWith(shapes, plain, (hold) => ({ ...hold, block: { ...hold.block, findings } })), 'none')]);
  }
  const owed = 'owed ended=1 block=none same=false';
  for (const reason of [...OWED_REASONS, 'unknown']) {
    rows.push([`hold.${owed} two ended, reason ${reason}`, render(standingWith(shapes, owed, (hold) => ({ ...hold, ended: 2, owed: OWED_OF(reason) })), 'none')]);
  }
  for (const shape of ['verdict.block ended=1 block=plain same=false', 'verdict.block ended=1 block=security same=true']) {
    rows.push([`hold.${shape} encoded`, render(standingWith(shapes, shape, (hold) => ({ ...hold, owed: OWED_OF('encoded') })), 'none')]);
  }
  for (const kind of ['security', 'rank']) {
    const shape = `fix.block ended=0 block=${kind} same=true`;
    rows.push([`hold.${shape} replacing`, render(standingWith(shapes, shape), 'none', { replacing: true })]);
  }
  for (const R of ['none', 'due']) rows.push([`lost lost review=${R}`, render(reviewState(...LOST_CASE), R)]);
  rows.push(['lost fix.block with an older BLOCK', render(reviewState(...LOST_BESIDE.block), 'none')]);
  rows.push(['lost owed with a reviewer that ended', render(reviewState(...LOST_BESIDE.ended), 'none')]);
  const older = reviewState(...LOST_BESIDE.block);
  rows.push(['delta lost fix.block', render({ ...older, hold: { ...older.hold, worst: 'minor', delta: { why: 'lost', full: false } } }, 'none')]);
  for (const delivered of [true, false]) rows.push([`approveLine delivered=${delivered}`, approveLine({ delivered }, cli)]);
  for (const findings of [null, 0, 2]) rows.push([`review record BLOCK findings=${findings}`, recordText('BLOCK', findings, { security: null }, cli)]);
  rows.push(['review record BLOCK security', recordText('BLOCK', null, { security: SECURITY }, cli)]);
  for (const delivered of [true, false]) rows.push([`review record APPROVE delivered=${delivered}`, recordText('APPROVE', null, { delivered, security: null }, cli)]);
  rows.push(['review record APPROVE rank', recordText('APPROVE', null, { delivered: false, security: RANK }, cli)]);
  rows.push(['review record APPROVE security', recordText('APPROVE', null, { delivered: false, security: SECURITY }, cli)]);
  rows.push(['approved', denialFor(cli, 'approved', {})]);
  return rows;
}

/**
 * The golden file's text for `rows`: `### <id>`, the exact text, a blank line. The reader's limits stand as their constants'
 * names: their figures are pinned where they are owned (lib/review-tokens.mjs), and no file but that one types them.
 */
export const goldenText = (rows) => rows.map(([id, text]) => `### ${id}\n${[['REVIEW_MESSAGE_LIMIT_TEXT', REVIEW_MESSAGE_LIMIT_TEXT], ['MAX_HOOK_PAYLOAD_BYTES_TEXT', MAX_HOOK_PAYLOAD_BYTES_TEXT]]
  .reduce((out, [name, value]) => out.split(value).join(`<${name}>`), text)}\n`).join('\n');

/** The hold key each `hold.<key>` or `lost <key>` row stands for, or null for the other rows. */
export const rowKey = (id) => (/^(?:hold\.|lost )(\S+)/.exec(id)?.[1] ?? null);

/**
 * Whether the golden file may be rewritten: only with UPDATE_REVIEW_HOLD_GOLDEN=1, and never under CI (a run there that
 * asks for it fails instead of writing).
 */
export function goldenWriteAllowed(env) {
  if (env.UPDATE_REVIEW_HOLD_GOLDEN !== '1') return false;
  if (env.CI) throw new Error('UPDATE_REVIEW_HOLD_GOLDEN is refused when CI is set: regenerate the golden file locally');
  return true;
}
