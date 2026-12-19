// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// Round 47: the review hold over every (shape, review state) pair the fold and the gate reach from real event sequences
// (tests/review-hold-scenarios.mjs), rendered as the gate composes the close (`closeShape`, lib/flow-gate.mjs) with every other
// item a close lists. Each property is read with the exact constants of the table (lib/review-state.mjs): one owner of the next action and
// of the waiver per message, each rule once, the BLOCK stated once, and a reviewer that ended always said.
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';

import { securityBlockSentence } from '../lib/decisions.mjs';
import { denialFor } from '../lib/flow-gate.mjs';
import { HOLD, HOLD_ACTIONS, HOLD_CAUSES, HOLD_WAIVE, holdKey, holdSentences } from '../lib/review-state.mjs';
import { ONCE_RULES, textDamage } from './rendered-text.mjs';
import { goldenRows } from './review-hold-renders.mjs';
import { closeRender, reachedRows, reachedShapes, reviewsOf, scenario, standingOf } from './review-hold-scenarios.mjs';

/**
 * Every shape the fold reaches: `<key> ended=<0|1> block=<none|plain|security|rank> same=<bool>`. A shape the fold stops
 * reaching, or one it starts to reach, fails here until this list and the golden file say so. Each is pinned with the review
 * states a close over it can see (`reachedRows`), not with every review state.
 */
const EXPECTED = [
  'fix.block ended=0 block=plain same=false',
  'fix.block ended=0 block=rank same=false',
  'fix.block ended=0 block=rank same=true',
  'fix.block ended=0 block=security same=false',
  'fix.block ended=0 block=security same=true',
  'fix.block ended=1 block=plain same=false',
  'fix.block ended=1 block=rank same=false',
  'fix.block ended=1 block=rank same=true',
  'fix.block ended=1 block=security same=false',
  'fix.block ended=1 block=security same=true',
  'fix.unchanged ended=0 block=plain same=false',
  'fix.unchanged ended=0 block=rank same=false',
  'fix.unchanged ended=0 block=rank same=true',
  'fix.unchanged ended=0 block=security same=false',
  'fix.unchanged ended=0 block=security same=true',
  'fix.unchanged ended=1 block=plain same=false',
  'fix.unchanged ended=1 block=rank same=false',
  'fix.unchanged ended=1 block=rank same=true',
  'fix.unchanged ended=1 block=security same=false',
  'fix.unchanged ended=1 block=security same=true',
  'owed ended=1 block=none same=false',
  'review.block ended=0 block=plain same=false',
  'review.block ended=0 block=rank same=false',
  'review.block ended=0 block=rank same=true',
  'review.block ended=0 block=security same=false',
  'review.block ended=0 block=security same=true',
  'review.block ended=1 block=plain same=false',
  'review.block ended=1 block=rank same=false',
  'review.block ended=1 block=rank same=true',
  'review.block ended=1 block=security same=false',
  'review.block ended=1 block=security same=true',
  'review.unreviewed ended=0 block=plain same=false',
  'review.unreviewed ended=0 block=rank same=false',
  'review.unreviewed ended=0 block=rank same=true',
  'review.unreviewed ended=0 block=security same=false',
  'review.unreviewed ended=0 block=security same=true',
  'review.unreviewed ended=1 block=plain same=false',
  'review.unreviewed ended=1 block=rank same=false',
  'review.unreviewed ended=1 block=rank same=true',
  'review.unreviewed ended=1 block=security same=false',
  'review.unreviewed ended=1 block=security same=true',
  'verdict.block ended=0 block=plain same=false',
  'verdict.block ended=0 block=rank same=false',
  'verdict.block ended=0 block=rank same=true',
  'verdict.block ended=0 block=security same=false',
  'verdict.block ended=0 block=security same=true',
  'verdict.block ended=1 block=plain same=false',
  'verdict.block ended=1 block=rank same=false',
  'verdict.block ended=1 block=rank same=true',
  'verdict.block ended=1 block=security same=false',
  'verdict.block ended=1 block=security same=true',
  'verdict.stale ended=0 block=plain same=false',
  'verdict.stale ended=0 block=rank same=false',
  'verdict.stale ended=0 block=rank same=true',
  'verdict.stale ended=0 block=security same=false',
  'verdict.stale ended=0 block=security same=true',
  'verdict.stale ended=1 block=plain same=false',
  'verdict.stale ended=1 block=rank same=false',
  'verdict.stale ended=1 block=rank same=true',
  'verdict.stale ended=1 block=security same=false',
  'verdict.stale ended=1 block=security same=true',
  'verdict.unreviewed ended=0 block=plain same=false',
  'verdict.unreviewed ended=0 block=rank same=false',
  'verdict.unreviewed ended=0 block=rank same=true',
  'verdict.unreviewed ended=0 block=security same=false',
  'verdict.unreviewed ended=0 block=security same=true',
  'verdict.unreviewed ended=1 block=plain same=false',
  'verdict.unreviewed ended=1 block=rank same=false',
  'verdict.unreviewed ended=1 block=rank same=true',
  'verdict.unreviewed ended=1 block=security same=false',
  'verdict.unreviewed ended=1 block=security same=true',
];

const count = (text, part) => text.split(part).length - 1;
const shapeOfHold = (standing) => holdKey(standing.hold);
const DISPATCH = 'cli dispatch --task-type BUG_FIX --phase review --role code-reviewer';
const SKIP_REVIEW = 'cli tools skip review';
/** What a record block's sentence says that states the BLOCK: said once with CAUSE_BLOCK in a message. */
const COUNTS_AS_BLOCK = 'counts as BLOCK whatever';
const HOLD_LINE = '(`review_block`)';
const RECORD_LINE = '(`security_block`)';
/** How each close tail that does not state the hold itself opens (t431), and the words that name a hold item in one. */
const TAIL_OPENS = { review: '`run close` is refused until a reviewer', capture: '`run close` is refused until the card is added or the user waived it', todo: '`run close` is refused until every open work item is done, dropped or handed off to the user' };
const LIFT_PARTS = ['item above lifts', 'items above lift'];
const ITEMS = [{ id: 't1', title: 'item 1', status: 'open', session: 's1' }];
/** The other items a close lists, each on or off. */
const EXTRAS = { missing: { missing: ['verification'] }, todo: { todo: ITEMS, todoSession: 's1' }, dod: { dod: { findings: 1 } }, surfaces: { surfaces: ['web'] }, capture: { capture: true, type: 'BUG_FIX' } };
const extrasOf = (mask) => Object.values(EXTRAS).filter((_, at) => mask & (1 << at)).reduce((all, extra) => ({ ...all, ...extra }), {});

test('the fold reaches exactly the expected hold shapes, and no shape is reached only by the sample', () => {
  const reached = reachedShapes();
  assert.deepEqual([...reached.keys()].sort(), [...EXPECTED].sort());
  // The exhaustive walk alone reaches every shape: the seeded sample past it adds none.
  const walk = reachedShapes({ sample: { seed: 1, count: 0, depth: 0 } });
  assert.deepEqual([...walk.keys()].sort(), [...EXPECTED].sort());
  // The golden file pins no shape the fold does not reach, and pins every shape it reaches.
  const pinned = new Set(goldenRows().map(([id]) => id).filter((id) => id.startsWith('hold.')).map((id) => id.slice('hold.'.length).split(' ').slice(0, 4).join(' ')));
  assert.deepEqual([...pinned].sort(), [...EXPECTED].sort());
});

// t429: a review state a close over the shape cannot see is not pinned.
test('the golden file pins exactly the reached (shape, review state) pairs: a review.* hold only with a review due', () => {
  const rows = reachedRows();
  const pinned = goldenRows().map(([id]) => id).filter((id) => /^hold\.\S+ ended=\d block=\S+ same=\S+ review=\S+$/.test(id)).map((id) => id.slice('hold.'.length));
  assert.deepEqual(pinned.sort(), [...rows.keys()].sort());
  // need=review is a change after the BLOCK that no reviewer started after: the gate has the review due.
  assert.deepEqual([...rows.keys()].filter((pair) => pair.startsWith('review.') && !pair.endsWith(' review=due')), []);
  assert.equal(rows.size, EXPECTED.length * 3 - 40);
  // The walk alone reaches every pair.
  assert.deepEqual([...reachedRows({ sample: { seed: 1, count: 0, depth: 0 } }).keys()].sort(), [...rows.keys()].sort());
  assert.ok(rows.has('fix.block ended=0 block=plain same=false review=due'), 'a fix hold with a review due is reached');
});

// t429: the review states a close can see, by the gate's marks: the closing command's own change makes a review due anywhere.
test('the review states follow the last change and the last reviewer start', () => {
  assert.deepEqual(reviewsOf(['B']), ['none', 'due'], 'no change logged: only the closing command\'s own change is due');
  assert.deepEqual(reviewsOf(['r', 'B']), ['none', 'due'], 'a reviewer start with no change: nothing changed to review');
  assert.deepEqual(reviewsOf(['r', 'c', 'B']), ['due'], 'a change after the last reviewer start');
  assert.deepEqual(reviewsOf(['c', 'r', 'B']), ['none', 'unexecuted', 'due'], 'a reviewer start after the last change');
});

// t427: a change before the BLOCK leaves the fix due with a review due; a new reviewer's APPROVE does not lift it.
test('a fix hold with a review due names the implementer, not a reviewer, and a new reviewer does not lift it', () => {
  const first = standingOf(['r', 'c', 'RB']);
  assert.equal(shapeOfHold(first), 'fix.block');
  const close = closeRender(first, 'due');
  const text = denialFor('cli', close.why, close.detail);
  assert.equal(count(text, HOLD_ACTIONS.fix('cli')), 1, text);
  assert.equal(count(text, DISPATCH), 0, text);
  assert.equal(count(text, SKIP_REVIEW), 1, text);
  assert.equal(count(text, HOLD_WAIVE('cli')), 0, text);
  const after = standingOf(['r', 'c', 'RB', 'r', 'RA']);
  assert.equal(shapeOfHold(after), 'fix.unchanged', 'the new reviewer\'s APPROVE does not count: no change followed the BLOCK');
  // The scenario is a real log: the change stands before the BLOCK.
  assert.deepEqual(scenario(['r', 'c', 'RB']).log.map(([kind]) => kind), ['r', 'c']);
});

// t429: the review row's action, which no enforced close renders (a review due always stands with it), read directly.
test('a review hold read with no review due names a new reviewer as its one action', () => {
  for (const why of ['block', 'unreviewed']) {
    const said = holdSentences({ need: 'review', why, block: { findings: 2 }, approve: why === 'block' ? null : { verdict: 'APPROVE' }, ended: 0, owed: null }, 'cli');
    assert.equal(said.filter((sentence) => sentence === HOLD_ACTIONS.review('cli')).length, 1, said.join(' '));
    assert.equal(said.at(-1), HOLD_WAIVE('cli'));
    const due = holdSentences({ need: 'review', why, block: { findings: 2 }, approve: null, ended: 0, owed: null }, 'cli', { reviewDue: true });
    assert.ok(!due.includes(HOLD_ACTIONS.review('cli')) && !due.includes(HOLD_WAIVE('cli')), due.join(' '));
  }
});

// t431: with no hold line listed, no tail names a hold item.
test('a close with no hold line names no hold item in its tail', () => {
  for (let mask = 0; mask < 1 << Object.keys(EXTRAS).length; mask += 1) {
    for (const review of [null, 'BUG_FIX']) {
      const detail = { ...extrasOf(mask), ...(review ? { review } : {}) };
      const text = denialFor('cli', 'close_incomplete', detail);
      for (const part of LIFT_PARTS) assert.ok(!text.includes(part), `extras=${mask} review=${review}: ${text}`);
    }
  }
});

test('every reached (shape, review state) pair, under every mix of other items, has one owner of the action and the waiver', () => {
  const offenders = [];
  let renders = 0;
  for (const [pair, sequence] of reachedRows()) {
    const [shape, R] = pair.split(' review=');
    const standing = standingOf(sequence);
    const row = HOLD[holdKey(standing.hold)];
    for (let mask = 0; mask < 1 << Object.keys(EXTRAS).length; mask += 1) {
      const close = closeRender(standing, R, extrasOf(mask));
      const text = denialFor('cli', close.why, close.detail);
      renders += 1;
      const fail = (why) => offenders.push(`${shape} review=${R} extras=${mask}: ${why}`);
      const holdActions = Object.values(HOLD_ACTIONS).reduce((n, render) => n + count(text, render('cli')), 0);
      // A fix hold keeps its action beside a review due: no reviewer lifts a BLOCK no change followed.
      const fixFirst = R !== 'none' && row.action === 'fix';
      if (holdActions !== (R === 'none' || fixFirst ? 1 : 0)) fail(`${holdActions} hold actions`);
      if (count(text, DISPATCH) !== (R !== 'none' && !fixFirst ? 1 : 0)) fail(`${count(text, DISPATCH)} reviewer dispatches`);
      if (count(text, SKIP_REVIEW) !== 1) fail('the review waiver not said exactly once');
      if (count(text, HOLD_WAIVE('cli')) !== (R === 'none' ? 1 : 0)) fail('the hold waiver beside the review due\'s');
      for (const [name, rule] of Object.entries(ONCE_RULES)) if (count(text, rule) > 1) fail(`${name} said twice`);
      // t428: the record sentence states the hold's BLOCK only when it is that BLOCK; a later plain BLOCK keeps its cause.
      const same = Boolean(standing.security && standing.hold.block === standing.security);
      if (count(text, HOLD_CAUSES.block) !== (row.cause === 'block' && !same ? 1 : 0)) fail('the hold\'s BLOCK cause not said exactly when no record sentence states that BLOCK');
      if (count(text, COUNTS_AS_BLOCK) !== (standing.security ? 1 : 0)) fail('the record block not said once');
      if (Number(standing.hold.ended) > 0) {
        if (count(text, HOLD_CAUSES.owed) !== 1) fail('the reviewer that ended not said once');
        if (!text.includes(`ended=${standing.hold.ended}`)) fail('no ended= in the data');
        if (standing.hold.owed?.reason && !text.includes(`owed=${standing.hold.owed.reason}`)) fail('no owed= reason in the data');
      }
      // The hold has a line of its own unless it is the record block's, which its security line says.
      const own = !(standing.security && standing.hold.block === standing.security && !standing.hold.ended);
      if (count(text, HOLD_LINE) !== (own ? 1 : 0)) fail(own ? 'the hold has no line of its own' : 'the record block\'s hold said on a second line');
      const cause = HOLD_CAUSES[row.cause];
      const said = text.includes(cause) || (row.cause === 'block' && same && text.includes(securityBlockSentence(standing.security)));
      if (!said) fail('the hold\'s cause is not said');
      // t431: a tail that does not state the hold itself (review, card, work items) names the hold lines listed above it,
      // once and in the tail; the hold's own tail, the done definition's and the record block's refusal never do.
      const kind = close.why !== 'close_incomplete' ? 'none' : close.detail.review ? 'review' : close.detail.capture ? 'capture' : close.detail.todo ? 'todo' : 'other';
      const tail = text.split('\n').at(-1);
      if (TAIL_OPENS[kind] && !tail.startsWith(TAIL_OPENS[kind])) fail(`the ${kind} close has another tail`);
      const items = [text.includes(HOLD_LINE) && '`review_block`', text.includes(RECORD_LINE) && '`security_block`'].filter(Boolean);
      const lift = items.length === 0 ? '' : items.length === 1 ? `the ${items[0]} item above lifts` : `the ${items[0]} and ${items[1]} items above lift`;
      const named = Boolean(TAIL_OPENS[kind] && lift);
      if (named && (count(text, lift) !== 1 || !tail.includes(lift))) fail(`the tail does not name ${items.join(' and ')} once`);
      if (!named) for (const part of LIFT_PARTS) if (text.includes(part)) fail(`a ${kind} close with ${items.length} hold lines names a hold item in its tail`);
      for (const hit of textDamage(text)) fail(hit);
    }
  }
  assert.equal(renders, reachedRows().size * 32, `${renders} renders`);
  assert.deepEqual(offenders, []);
});
