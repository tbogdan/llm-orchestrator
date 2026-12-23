// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// One regression test per route of the verdict machinery that let a BLOCK lift, or a verdict read, against REVIEW_LIFT_RULE
// (lib/review-tokens.mjs); tests/review-invariant.property.test.mjs holds that rule over random sequences.
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { settleVerdicts } from '../lib/decisions.mjs';
import { HOLD_ACTIONS, OWED_SENTENCES, reviewState } from '../lib/review-state.mjs';
import { REVIEW_MESSAGE_LIMIT } from '../lib/review-tokens.mjs';
import { owedReason, readVerdict, reviewerEntry, reviewRecords } from '../lib/security-review.mjs';
import { built, denied, settleOthers, stop } from './fixtures/review-bench.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const B = (at, findings = 1) => ({ kind: 'verdict', verdict: 'BLOCK', findings, at });
const A = (at) => ({ kind: 'verdict', verdict: 'APPROVE', at });
const D = (at) => ({ kind: 'dispatch', phase: 'review', role: 'code-reviewer', at });
const NIT = 'rank: nit\nfile:line: src/a.js:9: the name is odd\n\nverdict: BLOCK';
/** A reviewer's end as the gate writes it, at `at`, for a reviewer that started at `since`. */
const END = (message, at, since, agent = 'rev') => ({ ...reviewerEntry(message, { agent, mark: `${agent}${at}`, since }), at });
const close = async (b) => denied(await b.shell('llm-orchestrator run close')) ?? '';
/** One role's charter.done_when from the registry, joined; a missing role or a wrong path fails here instead of falling back. */
async function roleDoneWhen(id) {
  const roles = JSON.parse(await readFile(join(ROOT, 'registries', 'agent-roles.json'), 'utf8'));
  const role = (roles.roles ?? []).find((entry) => entry?.id === id);
  assert.ok(role, `the ${id} role is in the registry`);
  const done = role.charter?.done_when;
  assert.ok(Array.isArray(done) && done.length > 0 && done.every((item) => typeof item === 'string' && item.length > 0), `the ${id} role has charter.done_when items`);
  return done.join('\n');
}

test('records-block-lifts-only-after-change-and-explicit-approve', async (t) => {
  // The fold: a rank-record BLOCK, then a later reviewer's APPROVE or empty end with no change, stands.
  const block = END(NIT, 20, 10);
  assert.equal(block.records, 1);
  assert.ok(reviewState(settleVerdicts([block, END('verdict: APPROVE', 40, 30, 'rev2')]), [['r', 30]]).open, 'a later APPROVE, no change');
  assert.ok(reviewState(settleVerdicts([block]), [['r', 30], ['e', 40, 30, 'rev2']]).hold, 'a later empty end, no change');
  assert.ok(reviewState(settleVerdicts([block, A(50)]), [['r', 30]]).security, 'an APPROVE by command, no change');
  // A change, but the reviewer that approves started before it: it reviewed what stood then.
  assert.ok(reviewState(settleVerdicts([block, END('verdict: APPROVE', 60, 25, 'rev2')]), [['r', 25], ['c', 30, 30], ['r', 40]]).open);
  // A change, a reviewer started after it, an APPROVE after that start (REVIEW_LIFT_RULE): lifted, and the flag goes with the block.
  const lifted = reviewState(settleVerdicts([block, END('verdict: APPROVE', 60, 40, 'rev2')]), [['c', 30, 30], ['r', 40]]);
  assert.deepEqual([lifted.open, lifted.security, lifted.hold], [null, null, null]);

  // The gate: a major record with `verdict: BLOCK`; a later reviewer with no change ends APPROVE: the close stays refused.
  const b = await built(t);
  await b.review('rev1');
  await stop(b, 'rev1', NIT.replace('rank: nit', 'rank: major'));
  await b.review('rev2');
  await stop(b, 'rev2', 'Looked again, all good.\nverdict: APPROVE');
  await settleOthers(b);
  const held = await close(b);
  assert.match(held, /security_block/, held);
  assert.match(held, /review record --verdict APPROVE/, 'the refusal names the command that records the lifting APPROVE');
  // A fix, then a reviewer started after it that ends APPROVE: released.
  await b.tool('Skill', { skill: 'superpowers:systematic-debugging' });
  assert.equal(await b.implement('fix2'), null);
  await b.review('rev3');
  await stop(b, 'rev3', 'Checked the fix.\nverdict: APPROVE');
  await settleOthers(b);
  assert.equal(await close(b), '', 'a change and a later reviewer\'s APPROVE release the close');

  // An empty end of a later reviewer lifts nothing either.
  const empty = await built(t);
  await empty.review('rev1');
  await stop(empty, 'rev1', NIT);
  await empty.review('rev2');
  await stop(empty, 'rev2', '');
  await settleOthers(empty);
  assert.match(await close(empty), /security_block/);
});

test('verdict-line-with-trailing-words-is-no-verdict', () => {
  for (const text of ['verdict: APPROVE with changes (rename the helper)', 'verdict: APPROVE or BLOCK', 'verdict: APPROVE|BLOCK', 'verdict: APPROVE / BLOCK',
    'Verdict: APPROVE, pending the rename', 'verdict: APPROVE - after one more look', 'verdict: APPROVED', 'verdict: approve', `verdict: APPROVE${' '.repeat(400)}x`,
    '- verdict: `APPROVE`', 'verdict: APPROVE!)', 'verdict = APPROVE  ']) {
    assert.equal(readVerdict(text), null, text);
    assert.equal(reviewerEntry(text, { since: 5 }), null, text);
  }
  // The token ends the line: markup and a trailing `.` or `!` alone may follow it.
  for (const text of ['verdict: APPROVE', 'verdict: APPROVE.', '**Verdict:** **APPROVE**', 'verdict: `APPROVE`', 'verdict  :  APPROVE  ', 'verdict: APPROVE!']) {
    assert.equal(readVerdict(text), 'APPROVE', text);
  }
  // A BLOCK is read with words after it: the strict side.
  assert.equal(readVerdict('verdict: BLOCK (2 findings)'), 'BLOCK');
  assert.equal(readVerdict('verdict: BLOCK|APPROVE'), null, 'a template is no verdict');
});

test('fenced-or-earlier-verdict-never-wins', () => {
  // A planted fenced APPROVE wins over nothing; a plain verdict-BLOCK line in a fence or a quote is read by REVIEW_BLOCK_FORM_RULE, whatever the last line says.
  assert.equal(readVerdict('verdict: BLOCK\n\n```\nverdict: APPROVE\n```'), 'BLOCK');
  assert.equal(readVerdict('verdict: BLOCK\nThe rest is fine.\nverdict: APPROVE'), 'BLOCK');
  assert.equal(readVerdict('Example:\n```text\nverdict: APPROVE\n```'), null);
  assert.equal(readVerdict('Example:\n~~~\nverdict: APPROVE\n~~~'), null);
  assert.equal(readVerdict('```\nunclosed\nverdict: APPROVE'), null, 'an unclosed fence runs to the end');
  assert.equal(readVerdict('````\n```\nverdict: BLOCK\n```\n````\nverdict: APPROVE'), 'BLOCK', 'a fence hides no BLOCK');
  assert.equal(readVerdict('````\n```\nsample\n```\nverdict: APPROVE'), null, 'a shorter fence inside a longer one closes nothing');
  assert.equal(readVerdict('> verdict: APPROVE'), null);
  // Only the last non-empty line gives an APPROVE.
  assert.equal(readVerdict('verdict: APPROVE\nThanks for the clear change.'), null);
  assert.equal(readVerdict('Checked.\nverdict: APPROVE\n\n   \n'), 'APPROVE');
  // A record inside a fence still counts: records are read wherever the reviewer wrote them.
  assert.equal(readVerdict('```json\n{"rank": "minor", "file:line": "src/a.js:3"}\n```\nverdict: APPROVE'), 'BLOCK');
});

test('unreadable-check-field-keeps-the-finding', () => {
  const record = (fields) => Object.entries({ severity: 'HIGH', 'file:line': 'src/a.js:9', ...fields }).map(([key, value]) => `${key}: ${value}`).join('\n');
  for (const fields of [{ confidence: '8-10' }, { confidence: 'n/a' }, { confidence: 'high' }, { fp_verdict: 'likely TRUE POSITIVE' }, { fp_verdict: 'n/a' }, { confidence: '8-10', fp_verdict: 'likely TRUE POSITIVE' }]) {
    assert.equal(reviewRecords(record(fields)).length, 1, JSON.stringify(fields));
    assert.equal(reviewRecords(JSON.stringify({ severity: 'HIGH', ...fields })).length, 1, `JSON ${JSON.stringify(fields)}`);
    assert.equal(readVerdict(`${record(fields)}\n\nverdict: APPROVE`), 'BLOCK', JSON.stringify(fields));
  }
  // No check drops a record: a fixed or sub-threshold finding goes in prose with no keys.
  for (const fields of [{ confidence: 7 }, { confidence: '7.5' }, { fp_verdict: 'FALSE POSITIVE' }, { fp_verdict: 'false_positive' }, { status: 'fixed' }]) {
    assert.equal(reviewRecords(record(fields)).length, 1, JSON.stringify(fields));
    assert.equal(readVerdict(`${record(fields)}\n\nverdict: APPROVE`), 'BLOCK', JSON.stringify(fields));
  }
});

test('unknown-start-block-keeps-earlier-command-blocks', () => {
  for (const since of [0, null, undefined]) {
    // An earlier round's BLOCK (before the last reviewing dispatch) keeps its own count; one after it is this review's.
    const settled = settleVerdicts([B(10), A(15), D(20), B(30, 3), { ...END('verdict: BLOCK', 40, 5), since }]);
    assert.equal(reviewState(settled, []).streak, 2, `since ${since}`);
    assert.equal(settled.some((entry) => entry.verdict === 'APPROVE'), false, `since ${since}: every APPROVE before it is set aside`);
    assert.equal(settled.at(-1).findings, 3, 'the command BLOCK of this review is taken in, with its count');
    assert.ok(settled.some((entry) => entry.at === 10), 'the earlier BLOCK stands');
    // With no reviewing dispatch at all, no command BLOCK is taken in.
    assert.equal(reviewState(settleVerdicts([B(10), { ...END('verdict: BLOCK', 40, 5), since }]), []).streak, 2, `since ${since}`);
  }
  // The gate writes an unknown start as null, never 0.
  assert.equal(reviewerEntry('verdict: BLOCK', { since: 0 }).since, null);
  assert.equal(reviewerEntry('verdict: BLOCK', { since: undefined }).since, null);
  assert.equal(reviewerEntry('verdict: BLOCK', { since: 12 }).since, 12);
  // Its own APPROVE settles no BLOCK: nothing shows it started after the change.
  assert.ok(reviewState(settleVerdicts([B(10), END('verdict: APPROVE', 60, null)]), [['c', 20, 20], ['r', 30]]).open);
});

test('skeptic-conditions-map-to-block', async () => {
  const skeptic = await readFile(join(ROOT, 'agents', 'adversarial-skeptic.md'), 'utf8');
  const done = await roleDoneWhen('adversarial-skeptic');
  for (const text of [skeptic, done]) {
    assert.match(text, /APPROVE when it holds;/);
    assert.match(text, /BLOCK when it holds with conditions or does not hold, with one finding per condition/);
  }
  // Every place that names the conditional verdict maps it to BLOCK.
  for (const dir of ['agents', 'registries', 'policies', 'docs']) {
    for (const name of await readdir(join(ROOT, dir))) {
      if (!/\.(md|json)$/.test(name)) continue;
      for (const line of (await readFile(join(ROOT, dir, name), 'utf8')).split('\n').filter((row) => /holds with conditions/.test(row))) {
        assert.match(line, /BLOCK when it holds with conditions|verdict: BLOCK/, `${dir}/${name}: ${line.trim().slice(0, 120)}`);
      }
    }
  }
});

// Round 5 (J1-J9): every edge of the old prose parser failed open. The reader is a substring proof with a plain check
// (rounds 9 and 11): an APPROVE needs every line but the last plain and free of the three key words in its raw letters, and
// the exact last line; a plain ASCII line that names a block or a finding is a BLOCK; a key that is not plain leaves the
// verdict owed.
const APPROVED = (text) => `${text}\n\nverdict: APPROVE`;

test('J1-block-verdict-with-words-after-is-block-unless-approve-follows', () => {
  for (const text of ['verdict: BLOCK, minor findings only', 'verdict: BLOCK / major', '**Verdict**: BLOCK (two nits)']) {
    assert.equal(readVerdict(text), 'BLOCK', text);
    assert.equal(readVerdict(APPROVED(text)), 'BLOCK', text);
  }
  // The phrase with no colon is a weak form (round 6, K2): owed, never BLOCK and never APPROVE.
  assert.equal(readVerdict(APPROVED('Verdict is BLOCK')), null);
  // A line REVIEW_BLOCK_FORM_RULE calls ambiguous is owed, never APPROVE.
  assert.equal(readVerdict('verdict: APPROVE or BLOCK'), null);
  for (const text of ['verdict: BLOCK, not APPROVE', 'verdict: BLOCK (APPROVE after the fix)', 'verdict: BLOCK approve verdict: BLOCK approve',
    'verdict: block2 approve', 'verdict: APPROVE or BLOCK']) {
    for (const message of [text, `ok\n${text}`, `${text}\nok`]) {
      assert.equal(readVerdict(message), null, message);
      assert.equal(readVerdict(APPROVED(message)), null, message);
      assert.equal(owedReason(APPROVED(message))?.reason, 'ambiguous', message);
    }
    assert.equal(owedReason(text)?.reason, 'ambiguous', text);
  }
  for (const text of ['verdict: BLOCK approve verdict: BLOCK', 'verdict: BLOCK, not APPROVE verdict: BLOCK', 'verdict: block2', 'verdict: BLOCK approved']) {
    for (const message of [text, `ok\n${text}`, `${text}\nok`]) {
      assert.equal(readVerdict(message), 'BLOCK', message);
      assert.equal(readVerdict(APPROVED(message)), 'BLOCK', message);
    }
  }
  for (const message of ['verdict: blocks approve', 'ok\nverdict: blocks approve', 'verdict: blocks approve\nok']) {
    assert.notEqual(readVerdict(APPROVED(message)), 'BLOCK', message);
    assert.notEqual(owedReason(APPROVED(message))?.reason, 'ambiguous', message);
  }
});

test('J2-fences-never-hide-a-block', () => {
  assert.equal(readVerdict('Run ```npm test``` first\nverdict: BLOCK\n```\nverdict: APPROVE'), 'BLOCK');
  assert.equal(readVerdict('```\nverdict: BLOCK\n```\nverdict: APPROVE'), 'BLOCK');
  assert.equal(readVerdict('~~~\nrank: minor\n~~~\nverdict: APPROVE'), 'BLOCK');
  assert.equal(readVerdict('```\nunclosed sample\nverdict: APPROVE'), null, 'a final line inside an open fence is no APPROVE');
  assert.equal(readVerdict('  ~~~\nunclosed sample\nverdict: APPROVE'), null);
});

test('J3-hedged-rank-or-severity-is-a-finding', () => {
  for (const text of ['rank: minor/nit', 'rank: minor or nit', 'severity: LOW/MEDIUM', 'severity: LOW to MEDIUM', 'severity: low-medium']) {
    assert.equal(readVerdict(APPROVED(text)), 'BLOCK', text);
  }
  // A non-ASCII character before the rank word is no plain form: owed, never APPROVE.
  assert.equal(readVerdict(APPROVED('rank: \u{1F534} major')), null);
  // A key with no rank word is no finding: owed, not BLOCK and not APPROVE.
  for (const text of ['rank: n/a', 'severity: none']) assert.equal(readVerdict(APPROVED(text)), null, text);
});

test('J4-record-anywhere-on-a-line-is-read', () => {
  for (const text of ['## rank: major', '**rank:** minor', 'a) rank: nit', '- [ ] rank: minor', `${' '.repeat(20)}rank: minor`, '{"rank":"minor"}', '> rank: nit',
    'rank: minor\r\nfile:line: src/a.js:3', '**Finding 1** - rank: minor']) {
    assert.equal(readVerdict(APPROVED(text)), 'BLOCK', JSON.stringify(text));
  }
  // Fullwidth letters and a zero-width space hide the key from the plain forms, not from the proof: owed, never APPROVE.
  for (const text of ['\uFF52\uFF41\uFF4E\uFF4B\uFF1A minor', 'ra\u200Bnk: minor', '| rank | minor |']) assert.equal(readVerdict(APPROVED(text)), null, JSON.stringify(text));
});

test('J5-check-fields-never-drop-a-finding', () => {
  for (const text of ['rank: minor\nconfidence: 0.95', 'severity: HIGH\nconfidence: 7 to 9', 'severity: LOW\nfp_verdict: FALSE POSITIVE unlikely', 'rank: nit\nstatus: fixed? no',
    'severity: HIGH\nconfidence: 3', 'severity: HIGH\nfp_verdict: FALSE POSITIVE', 'rank: major\nstatus: fixed']) {
    assert.equal(readVerdict(APPROVED(text)), 'BLOCK', text);
    const entry = reviewerEntry(APPROVED(text), { since: 5 });
    assert.equal(entry.verdict, 'BLOCK', text);
    assert.ok(entry.records >= 1, `${text}: counted as a finding`);
  }
});

test('J6-indented-or-fenced-approve-is-no-verdict', () => {
  assert.equal(readVerdict('Checked.\n    verdict: APPROVE'), null);
  assert.equal(readVerdict('Checked.\n\tverdict: APPROVE'), null);
  assert.equal(readVerdict('Checked.\n  ```\nverdict: APPROVE'), null);
  assert.equal(readVerdict('Checked.\n   verdict: APPROVE'), 'APPROVE', 'up to three spaces is a paragraph line');
});

test('J7-a-long-message-below-the-limit-hides-no-earlier-block', () => {
  // Up to a message of exactly the limit: the head line (15 units) and the APPROVE line (17) around the prose.
  for (const size of [Math.floor(REVIEW_MESSAGE_LIMIT / 2), REVIEW_MESSAGE_LIMIT - 32]) {
    const filler = `${'lorem ipsum dolor sit amet\n'.repeat(Math.ceil(size / 27))}`.slice(0, size);
    assert.equal(readVerdict(`verdict: BLOCK\n${filler}\nverdict: APPROVE`), 'BLOCK', `${size}`);
    assert.equal(readVerdict(`rank: nit\n${filler}\nverdict: APPROVE`), 'BLOCK', `${size}`);
    assert.equal(readVerdict(`${filler}\nverdict: APPROVE`), 'APPROVE', `${size}`);
  }
  // Over the limit a message is owed, never APPROVE.
  assert.equal(readVerdict(`${'a'.repeat(REVIEW_MESSAGE_LIMIT + 1)}\nverdict: APPROVE`), null);
});

test('J8-block-in-any-case-is-block', () => {
  for (const text of ['verdict: Block', 'verdict : bLoCk', 'VERDICT: block']) assert.equal(readVerdict(APPROVED(text)), 'BLOCK', text);
  // With `=` it is a weak form: owed in any case, never BLOCK (round 6, K2).
  assert.equal(readVerdict(APPROVED('verdict = bLoCk')), null);
  // The APPROVE token stays exact upper case.
  assert.equal(readVerdict('verdict: Approve'), null);
});

test('J9-one-lift-rule-quoted-everywhere', async () => {
  const { REVIEW_LIFT_RULE } = await import('../lib/review-tokens.mjs');
  const { REVIEW_RECORD_RULE, SECURITY_VERDICT_RULE } = await import('../lib/security-review.mjs');
  const { denialFor } = await import('../lib/flow-gate.mjs');
  assert.ok(REVIEW_LIFT_RULE.length > 80);
  const flat = (text) => text.replace(/\s+/g, ' ');
  for (const [name, text] of [['REVIEW_RECORD_RULE', REVIEW_RECORD_RULE], ['SECURITY_VERDICT_RULE', SECURITY_VERDICT_RULE],
    ['security_block rank', denialFor('cli', 'security_block', { block: { security: false, records: 1, ranks: ['nit'] } })], ['security_block security', denialFor('cli', 'security_block', { block: { security: true, records: 1 } })],
    ['policies/verification.md', flat(await readFile(join(ROOT, 'policies', 'verification.md'), 'utf8'))]]) {
    assert.ok(text.includes(REVIEW_LIFT_RULE), `${name} quotes the lift rule`);
  }
  const done = flat(await roleDoneWhen('code-reviewer'));
  assert.ok(done.includes(REVIEW_LIFT_RULE), 'agent-roles.json code-reviewer charter.done_when quotes it verbatim');
  // The old claim that no command can lift is gone.
  assert.doesNotMatch(REVIEW_RECORD_RULE, /cannot turn into an APPROVE/);
});

test('reviewer-facing-text-quotes-no-key-but-the-last-line', async () => {
  const { REVIEW_RECORD_RULE, SECURITY_VERDICT_RULE } = await import('../lib/security-review.mjs');
  for (const text of [REVIEW_RECORD_RULE, SECURITY_VERDICT_RULE]) {
    assert.doesNotMatch(text.replaceAll('`verdict: APPROVE`', '').replaceAll('`verdict: BLOCK`', ''), /\b(rank|severity|verdict)\s*:/i, text);
  }
});

// Round 6. K1, under the proof (round 9): a plain finding or BLOCK line pads its colon only as REVIEW_BLOCK_FORM_RULE
// says (space or tab among the set; U+00A0 reads owed); any other padding, markup, bracket group or colon look-alike
// makes no plain form, and the key word still in the skeleton leaves the verdict owed.
test('K1-padded-or-marked-up-colon-key-reads-block-or-owed', () => {
  const plain = ['rank      : minor', 'rank\t\t\t\t\t: minor', '{ "rank"     : "minor" }', '**`rank`** : minor', '***`rank`***: minor', 'severity   : HIGH', '"severity"\t:\t"LOW"', 'rank: (minor)', 'rank: [major]'];
  for (const line of plain) assert.equal(readVerdict(`${line}\nfile:line: src/a.js:3 off by one\n\nverdict: APPROVE`), 'BLOCK', JSON.stringify(line));
  const owed = ['[rank]: minor', '(rank): minor', '<b>rank</b>: minor', 'rank\\: minor', 'rank\uFE0F: minor', 'rank\u2800: minor', `rank${' '.repeat(9)}: minor`,
    `rank${'\u00a0'.repeat(7)}: nit`, 'verdict          : BLOCK', 'verdict (final): BLOCK', 'rank (see below): major', 'rank&#58; minor', 'rank\u2236 minor', `rank (${'x'.repeat(41)}): minor`];
  for (const line of owed) {
    const text = `${line}\nfile:line: src/a.js:3 off by one\n\nverdict: APPROVE`;
    assert.equal(readVerdict(text), null, JSON.stringify(line));
  }
});

// K2: a key before `=` or `|` is labelled weak; a flag, the verdict phrase and plain prose that holds a key word are owed with
// no label; none is a BLOCK, and an owed review lifts by command with no change.
test('K2-weak-forms-are-owed-and-lift-by-command', async (t) => {
  const weak = ['Ran `todo add --severity=low`, exit 0.', 'I read `const severity = RANK_SEVERITY[rank]` and it is right.', '| check | verdict |\n|---|---|\n| tests | pass |',
    'the todo severity=low mapping holds', 'verdict = BLOCK'];
  for (const body of weak) {
    const text = `${body}\nverdict: APPROVE`;
    assert.equal(readVerdict(text), null, body);
    assert.equal(owedReason(text)?.reason, 'weak_key', body);
  }
  // A flag, the phrase and plain prose with a key word (the stated cost of the proof): owed, `key_elsewhere`.
  for (const body of ['Ran `review record --verdict BLOCK --findings 1` in a temp dir; the close was held.', 'Ran `todo add --severity low`, exit 0.', 'Verdict is BLOCK until fixed.',
    'final verdict -> BLOCK', 'Ran `review record --verdict APPROVE` in a temp dir.', 'The rank and severity vocabulary is consistent.', 'It ranked first; frankly it is fine.']) {
    assert.equal(readVerdict(`${body}\nverdict: APPROVE`), null, body);
    assert.equal(owedReason(`${body}\nverdict: APPROVE`)?.reason, 'key_elsewhere', body);
  }
  // Prose that names no key word is clean.
  assert.equal(readVerdict('Ran the suite in a temp dir; the close was held.\nverdict: APPROVE'), 'APPROVE');
  // The last line takes a colon only: `verdict = APPROVE` is owed.
  assert.equal(readVerdict('ok\nverdict = APPROVE'), null);
  // Owed + command APPROVE lifts with no change; a colon rank record + command APPROVE does not.
  const owed = reviewState(settleVerdicts([A(50)]), [['r', 10], ['e', 40, 10, 'rev']]);
  assert.equal(owed.hold, null, 'an owed end paid by a command APPROVE');
  const record = END('rank: minor\nfile:line: src/a.js:3 off\n\nverdict: APPROVE', 40, 10);
  assert.ok(reviewState(settleVerdicts([record, A(50)]), [['r', 10], ['e', 40, 10, 'rev']]).open, 'a record BLOCK stands');
  // A code reviewer's record block names the review record rule, never the security rule.
  const b = await built(t);
  await b.review('rev1');
  await stop(b, 'rev1', 'severity: LOW\nfile:line: src/a.js:3 off by one\n\nverdict: BLOCK');
  await settleOthers(b);
  const held = await close(b);
  assert.match(held, /policies\/verification\.md|Finding record block/, held);
  assert.doesNotMatch(held, /security-review-checklist|Security block/, held);
});

// K3: the owed hold names the reason the message was owed, never a wrong one.
test('K3-owed-hold-names-its-reason', async (t) => {
  const cases = [
    ['', 'empty'], [`${'a'.repeat(REVIEW_MESSAGE_LIMIT + 1)}\nverdict: APPROVE`, 'over_limit'], ['verdict: APPROVE or BLOCK\nverdict: APPROVE', 'ambiguous'],
    ['x = 1 where rank = 2\nverdict: APPROVE', 'weak_key'], ['rank: n/a\nverdict: APPROVE', 'key_elsewhere'], ['```\ncode\nverdict: APPROVE', 'open_fence'],
    ['looks fine', 'last_line'], ['ok\nverdict: approve', 'last_line'], ['ok\n## verdict: APPROVE', 'last_line'],
    ['ok\nran a && b\nverdict: APPROVE', 'encoded'],
  ];
  for (const [text, reason] of cases) assert.equal(owedReason(text)?.reason, reason, JSON.stringify(text.slice(0, 60)));
  assert.deepEqual(owedReason('ok\nrank: n/a\nverdict: APPROVE'), { reason: 'key_elsewhere', n: 2, line: 'rank: n/a' });
  assert.equal(owedReason('ok\nverdict: APPROVE'), null);
  assert.deepEqual(owedReason('ok\nran a && b\nverdict: APPROVE'), { reason: 'encoded', n: 2, line: 'ran a && b', class: '&' });
  // The class reaches the hold.
  const encoded = { kind: 'owed', by: 'reviewer', reason: 'encoded', n: 2, line: 'ran a && b', class: '&', agent: 'rev1', at: 20 };
  assert.deepEqual(reviewState(settleVerdicts([D(5), encoded]), [['r', 10], ['e', 20, 10, 'rev1']]).hold?.owed, { reason: 'encoded', n: 2, line: 'ran a && b', class: '&' });
  assert.equal(owedReason('rank: nit\nverdict: APPROVE'), null, 'a BLOCK is no owed verdict');
  // A clean reviewer's APPROVE pays the earliest end: the hold still names the reason of the reviewer that gave no verdict.
  const weak = { kind: 'owed', by: 'reviewer', reason: 'weak_key', n: 1, line: 'x = 1 where rank = 2', agent: 'rev1', at: 20 };
  const held2 = reviewState(settleVerdicts([D(5), weak, { ...END('ok\nverdict: APPROVE', 40, 30, 'rev2') }]), [['r', 10], ['e', 20, 10, 'rev1'], ['r', 30], ['e', 40, 30, 'rev2']]);
  assert.deepEqual(held2.hold?.owed, { reason: 'weak_key', n: 1, line: 'x = 1 where rank = 2' });

  const b = await built(t);
  await b.review('rev1');
  await stop(b, 'rev1', 'ok\nrank: n/a\nverdict: APPROVE');
  await settleOthers(b);
  const held = await close(b);
  assert.ok(held.includes(OWED_SENTENCES.key_elsewhere[0]) && held.includes('`ended=1 owed=key_elsewhere line=2 text="rank: n/a"`'), held);
  assert.doesNotMatch(held, /did not end with the exact last line/, held);
  assert.match(held, /review record --verdict APPROVE/, held);

  const last = await built(t);
  await last.review('rev1');
  await stop(last, 'rev1', 'looks fine');
  await settleOthers(last);
  const said = await close(last);
  assert.ok(said.includes(OWED_SENTENCES.last_line[0]) && said.includes('owed=last_line'), said);

  const coded = await built(t);
  await coded.review('rev1');
  await stop(coded, 'rev1', 'ok\nran a && b\nverdict: APPROVE');
  await settleOthers(coded);
  const told = await close(coded);
  assert.ok(told.includes(OWED_SENTENCES.encoded[0]) && told.includes('`ended=1 owed=encoded line=2 text="ran a && b" class=&`'), told);
  const codedLine = told.split('\n').find((line) => line.includes('encoding-capable character'));
  assert.equal(codedLine.split(HOLD_ACTIONS.owed('llm-orchestrator')).length, 2, codedLine);
});

// t397: LRM, RLM and ALM (the Bidi_Control points outside the embeddings and isolates) and the Tags block's LANGUAGE TAG on a
// body line are owed (encoded) with their class, and the close names the class.
test('t397-bidi-marks-and-language-tag-are-owed', async (t) => {
  for (const [char, want] of [['\u200E', 'bidi'], ['\u200F', 'bidi'], ['\u061C', 'bidi'], [String.fromCodePoint(0xe0001), 'tag']]) {
    const text = `ok\nran fine${char}\nverdict: APPROVE`;
    assert.deepEqual(owedReason(text), { reason: 'encoded', n: 2, line: `ran fine${char}`, class: want }, `U+${char.codePointAt(0).toString(16)}`);
    assert.notEqual(readVerdict(text), 'APPROVE');
  }
  const b = await built(t);
  await b.review('rev1');
  await stop(b, 'rev1', 'ok\nran fine\u200E\nverdict: APPROVE');
  await settleOthers(b);
  const told = await close(b);
  assert.ok(told.includes(OWED_SENTENCES.encoded[0]) && told.includes('owed=encoded line=2 text="ran fine\\u200e" class=bidi`'), told);
});

// Round 7 (L1, L2), under the proof (round 9): an invisible character between a key and its colon, or a colon look-alike, makes
// no plain form; the key word stays in the skeleton, so the verdict is owed, never APPROVE.
test('L1-invisible-filler-between-key-and-colon-is-never-approve', () => {
  for (const filler of ['\u3164', '\uFFA0', '\u115F', '\u1160', '\u034F', '\u0301', '\uFE0F', '\u{E0100}', '\u180B', '\u200B', '\u2060', '\uFEFF', '\u00AD']) {
    for (const line of [`severity${filler}: major`, `rank${filler.repeat(3)}: minor`, `${filler}severity ${filler}: HIGH`, `verdict${filler}: BLOCK`, `ra${filler}nk: minor`]) {
      const text = `${line}\nfile:line: src/a.js:3 off by one\n\nverdict: APPROVE`;
      assert.equal(readVerdict(text), null, JSON.stringify(line));
      assert.equal(owedReason(text)?.reason, 'key_elsewhere', JSON.stringify(line));
    }
  }
});

test('L2-colon-look-alikes-and-entities-are-never-approve', () => {
  for (const colon of ['\u02F8', '\u02D0', '\u0589', '\u05C3', '\u1365', '\u2236', '\uA789', '\u205A', '\u{1F534}', '\u3002']) {
    for (const line of [`severity${colon} major`, `rank ${colon} minor`, `rank${colon}minor`, `verdict${colon} BLOCK`, `rank (x)${colon} nit`]) {
      assert.equal(readVerdict(`${line}\n\nverdict: APPROVE`), null, JSON.stringify(line));
    }
  }
  // A raw key with an entity colon: S1 sees the key (key_elsewhere). A key letter in an entity or escape: no decoder reads
  // it, the plain check refuses the `&` or `\` (encoded).
  for (const line of ['rank&#8758; minor', 'rank&#x2236; minor', 'severity&#x02F8;major', 'severity&#x3164;: major', 'verdict&#1475; BLOCK']) {
    assert.equal(readVerdict(`${line}\n\nverdict: APPROVE`), null, JSON.stringify(line));
    assert.equal(owedReason(`${line}\n\nverdict: APPROVE`)?.reason, 'key_elsewhere', JSON.stringify(line));
  }
  for (const line of ['&#118;erdict: BLOCK', 'r\\u0061nk: minor', 'r&vdot;nk: minor']) {
    assert.equal(readVerdict(`${line}\n\nverdict: APPROVE`), null, JSON.stringify(line));
    assert.equal(owedReason(`${line}\n\nverdict: APPROVE`)?.reason, 'encoded', JSON.stringify(line));
  }
  // Prose with a key word and no colon is owed too (the stated cost); prose with no key word is clean.
  assert.equal(readVerdict('severity\u00a0\u3000major\nverdict: APPROVE'), null);
  assert.equal(readVerdict('the rank of the change is fine\nverdict: APPROVE'), null);
  assert.equal(readVerdict('the order of the change is fine\nverdict: APPROVE'), 'APPROVE');
});
