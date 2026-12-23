// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// Round 46: the review hold is a table of whole sentences keyed by the hold state (lib/review-state.mjs), and every message
// that renders it is frozen here by exact match against tests/fixtures/review-hold.golden.txt. To change the wording, change
// the table, run `UPDATE_REVIEW_HOLD_GOLDEN=1 node --test tests/review-hold-text.test.mjs` (refused when CI is set), and
// read the diff of the golden file. No pattern check stands in for the golden: the checks below are properties of the table.
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { securityBlockSentence } from '../lib/decisions.mjs';
import {
  APPROVE_OVER_RECORDS, approveLine, BLOCK_RECORDED, HOLD, HOLD_ACTIONS, HOLD_CAUSES, HOLD_NOTHING_DELIVERED, HOLD_RERUN, HOLD_RULES, HOLD_TAIL, HOLD_WAIVE, holdKey,
  OWED_NO_REASON, OWED_SENTENCES, recordText, reviewState,
} from '../lib/review-state.mjs';
import { MAX_HOOK_PAYLOAD_BYTES_TEXT, REVIEW_ANY_RANK_RULE, REVIEW_FIX_ROUND_RULE, REVIEW_LIFT_RULE, REVIEW_MESSAGE_LIMIT_TEXT, REVIEW_SECURITY_SEVERITY_RULE } from '../lib/review-tokens.mjs';
import { OWED_REASONS } from '../lib/security-review.mjs';
import { ONCE_RULES, textDamage } from './rendered-text.mjs';
import { FINDING_STATES, goldenRows, goldenText, goldenWriteAllowed, HOLD_STATES, LOST_CASE, OWED_CASE, rowKey, STATE_CASES } from './review-hold-renders.mjs';

const GOLDEN = fileURLToPath(new URL('./fixtures/review-hold.golden.txt', import.meta.url));
const ROOT = fileURLToPath(new URL('..', import.meta.url));
/** Whether a golden row's close has a review due, which owns the next action and the waiver (the row's own ids). */
const reviewDue = (id) => id.includes(' review=due') || id.includes(' review=unexecuted');

test('every render of the review hold equals the golden file, exactly', () => {
  const rows = goldenRows();
  const text = goldenText(rows);
  if (goldenWriteAllowed(process.env)) writeFileSync(GOLDEN, text);
  const golden = readFileSync(GOLDEN, 'utf8');
  if (text !== golden) {
    // Name the first row that differs: each row of the file is its `### <id>` block.
    const blocks = (body) => body.split(/^(?=### )/m);
    const have = blocks(text);
    const want = blocks(golden);
    const at = have.findIndex((block, index) => block !== want[index]);
    const id = (block) => (block ?? '').slice(4, (block ?? '').indexOf('\n'));
    assert.fail(`the review hold text differs from tests/fixtures/review-hold.golden.txt at row "${id(have[at] ?? want[at])}" (rendered) / "${id(want[at])}" (golden)`);
  }
});

test('the golden file is rewritten only with UPDATE_REVIEW_HOLD_GOLDEN=1, and never under CI', () => {
  assert.equal(goldenWriteAllowed({}), false);
  assert.equal(goldenWriteAllowed({ UPDATE_REVIEW_HOLD_GOLDEN: '0' }), false);
  assert.equal(goldenWriteAllowed({ UPDATE_REVIEW_HOLD_GOLDEN: '1' }), true);
  assert.throws(() => goldenWriteAllowed({ UPDATE_REVIEW_HOLD_GOLDEN: '1', CI: 'true' }), /CI/);
  assert.equal(goldenWriteAllowed({ CI: 'true' }), false);
});

test('the table has one row per hold state the fold reaches, and the golden file renders each', () => {
  assert.deepEqual(Object.keys(HOLD).sort(), [...HOLD_STATES].sort(), 'one row per reachable state, and no other');
  assert.deepEqual(STATE_CASES.map(([entries, log]) => holdKey(reviewState(entries, log).hold)), FINDING_STATES.map(([need, why]) => `${need}.${why}`));
  assert.equal(holdKey(reviewState(...OWED_CASE).hold), 'owed');
  assert.equal(holdKey(reviewState(...LOST_CASE).hold), 'lost');
  const rendered = new Set(goldenRows().map(([id]) => rowKey(id)).filter(Boolean));
  assert.deepEqual([...rendered].sort(), [...HOLD_STATES].sort(), 'the golden file has a hold line for every row');
});

test('each row names one action, its rules once and in order, and the owed row no rule', () => {
  const rows = goldenRows();
  for (const [key, row] of Object.entries(HOLD)) {
    assert.ok(Object.hasOwn(HOLD_ACTIONS, row.action), `${key}: one action`);
    assert.ok(Object.hasOwn(HOLD_CAUSES, row.cause), `${key}: one cause`);
    for (const rule of row.rules) assert.ok(Object.hasOwn(HOLD_RULES, rule), `${key}: ${rule}`);
    assert.equal(new Set(row.rules).size, row.rules.length, `${key}: each rule once`);
    // The rendered hold line holds its own action once and no other action; with a review due, that line owns the action,
    // unless the row is a fix: no reviewer lifts a BLOCK no change followed, so the close then names no reviewer to start.
    for (const [id, text] of rows.filter(([id]) => rowKey(id) === key)) {
      for (const [action, render] of Object.entries(HOLD_ACTIONS)) {
        assert.equal(text.split(render('cli')).length - 1, action === row.action && (!reviewDue(id) || row.action === 'fix') ? 1 : 0, `${id}: action ${action}`);
      }
      if (row.action === 'fix' && reviewDue(id)) assert.ok(!text.includes('dispatch --task-type'), `${id}: no reviewer dispatch before the fix`);
    }
  }
  assert.deepEqual(HOLD.owed.rules, [], 'the owed row quotes no rule: no BLOCK is open');
  for (const [id, text] of rows.filter(([id]) => rowKey(id) === 'owed')) {
    assert.ok(!text.includes(REVIEW_FIX_ROUND_RULE) && !text.includes(REVIEW_LIFT_RULE), id);
  }
  // Every rule constant at most once in every message.
  for (const [id, text] of rows) {
    for (const [name, rule] of Object.entries(ONCE_RULES)) assert.ok(text.split(rule).length - 1 <= 1, `${id}: ${name} once`);
  }
  assert.deepEqual(Object.keys(OWED_SENTENCES), OWED_REASONS, 'one owed reason sentence per OWED_REASONS entry, in its order');
});

test('the table says no count: every digit outside a code span is in a quoted limit', () => {
  const templates = [...Object.values(HOLD_CAUSES), HOLD_NOTHING_DELIVERED, ...Object.values(HOLD_ACTIONS).map((render) => render('cli')),
    ...Object.values(HOLD_RULES), HOLD_RERUN, HOLD_WAIVE('cli'), HOLD_TAIL, ...Object.values(OWED_SENTENCES).flat(), OWED_NO_REASON,
    approveLine({ delivered: true }, 'cli'), approveLine({ delivered: false }, 'cli'), ...BLOCK_RECORDED, APPROVE_OVER_RECORDS,
    securityBlockSentence({ security: true }), securityBlockSentence({ security: false })];
  for (const text of templates) {
    const bare = [REVIEW_MESSAGE_LIMIT_TEXT, MAX_HOOK_PAYLOAD_BYTES_TEXT].reduce((out, limit) => out.split(limit).join(''), text).replace(/`[^`]*`/g, '');
    assert.doesNotMatch(bare, /\d/, text);
  }
});

test('every golden row passes the rendered-text guard', () => {
  const offenders = goldenRows().flatMap(([id, text]) => textDamage(text).map((hit) => `${id}: ${hit}`));
  assert.deepEqual(offenders, []);
});

// t424: the block sentence names the file that states the rule it quotes; that file holds the rule verbatim.
test('each rule the block sentence quotes stands verbatim in the file it cites', () => {
  for (const [block, path, rule] of [[{ security: true }, 'policies/security-review-checklist.md', REVIEW_SECURITY_SEVERITY_RULE],
    [{ security: false }, 'policies/verification.md', REVIEW_ANY_RANK_RULE]]) {
    const sentence = securityBlockSentence(block);
    // The cite is the parenthesis before the rule's colon: read by position, the rule's own text after it.
    const quote = `: ${rule}.`;
    const at = sentence.indexOf(quote);
    assert.ok(at > 0, sentence);
    const open = sentence.lastIndexOf('(', at);
    const cited = sentence.slice(open + 1, sentence.lastIndexOf(')', at));
    assert.equal(cited, path, sentence);
    assert.ok(readFileSync(`${ROOT}${cited}`, 'utf8').includes(rule), `${cited} holds the rule it is cited for`);
  }
});

// t430: the delivered refusal says what stands now; a lifting APPROVE had a BLOCK open before it.
test('the approved refusal says no BLOCK is open now, not that none was open before the APPROVE', () => {
  const [, text] = goldenRows().find(([id]) => id === 'approved');
  assert.ok(text.includes('with no BLOCK open now'), text);
  assert.ok(!text.includes('open before it'), text);
});

// t425: after an APPROVE the CLI says the close decides; the record note says how, and never that the review counts as BLOCK.
test('the APPROVE record over a record block says the close decides by the lift rule, and no BLOCK whatever was recorded', () => {
  for (const security of [{ security: true, records: 1 }, { security: false, records: 2, ranks: ['nit'] }]) {
    const said = recordText('APPROVE', null, { delivered: false, security }, 'cli');
    assert.equal(said.split(APPROVE_OVER_RECORDS).length - 1, 1, said);
    assert.ok(!said.includes('counts as BLOCK whatever'), said);
    assert.ok(said.indexOf(REVIEW_LIFT_RULE) < said.indexOf(APPROVE_OVER_RECORDS), 'the lift rule stands above the note that names it');
    assert.ok(recordText('BLOCK', null, { security }, 'cli').includes(`Note: ${securityBlockSentence(security)}`), 'a BLOCK keeps the note');
  }
});
