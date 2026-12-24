// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// The security verdict rule in code: a severity record of any level in a reviewer's final message makes that review a
// BLOCK, whatever verdict it gives and whatever confidence, fp_verdict or status it carries. The parser as a pure function, then the real hook and the real CLI.
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { handleHook } from '../lib/flow-gate.mjs';
import { runDecisions, settleVerdicts } from '../lib/decisions.mjs';
import { APPROVE_OVER_RECORDS, approvedClosed, HOLD_ACTIONS, HOLD_CAUSES, HOLD_NOTHING_DELIVERED, reviewState, reviewStreak } from '../lib/review-state.mjs';
import { blockingRecords, owedReason, readVerdict, reviewerEntry, SECURITY_VERDICT_RULE, securityReviewLines } from '../lib/security-review.mjs';
import { REVIEW_LIFT_RULE, REVIEW_MESSAGE_LIMIT, REVIEW_SECURITY_SEVERITY_RULE } from '../lib/review-tokens.mjs';
import { textDamage } from './rendered-text.mjs';

const REPO = fileURLToPath(new URL('..', import.meta.url));
const CLI = join(REPO, 'bin', 'llm-orchestrator.mjs');
const RECORD = { severity: 'HIGH', confidence: 9, 'file:line': 'src/a.js:10', scenario: 'POST {"id": 1} runs a shell', fp_verdict: 'TRUE POSITIVE' };
const json = (change = {}) => JSON.stringify({ ...RECORD, ...change });
/** The places of the records that count: the parser also names each one's rank, compared where it matters. */
const places = (text) => blockingRecords(text).map(({ where }) => ({ where }));

test('a blocking record is read in JSON, JSON-like and key: value forms', () => {
  const forms = {
    json: json(),
    fenced: `Review done.\n\n\`\`\`json\n${JSON.stringify([{ severity: 'LOW', confidence: 3 }, RECORD], null, 2)}\n\`\`\`\nVerdict: APPROVE`,
    nested: JSON.stringify({ verdict: 'APPROVE', findings: [RECORD] }),
    'JSON-like': '{severity: HIGH, confidence: 9, file:line: src/a.js:10, scenario: "input {x} reaches sh", fp_verdict: TRUE POSITIVE}',
    'JSON-like list': '{findings: [{severity: LOW, confidence: 5}, {severity: "high", confidence: "8", file:line: `src/a.js:10`, fp_verdict: "true positive"}]}',
    lines: '1. severity: HIGH\n   confidence: 8/10\n   file:line: src/a.js:10\n   scenario: a POST with {id} runs a shell\n   fp_verdict: TRUE POSITIVE (fp-check)\n\nAPPROVE',
    bold: '- **Severity**: HIGH\n- **Confidence:** 10\n- **file:line**: `src/a.js:10`\n- **fp_verdict**: `TRUE_POSITIVE`',
    'one line': 'severity: HIGH | confidence: 9 | file:line: src/a.js:10 | fp_verdict: TRUE POSITIVE',
  };
  // Every severity record counts: the LOW ones beside it (confidence 3 and 5) too.
  const both = ['fenced', 'JSON-like list'];
  for (const [name, text] of Object.entries(forms)) {
    assert.deepEqual(places(text), both.includes(name) ? [{ where: null }, { where: 'src/a.js:10' }] : [{ where: 'src/a.js:10' }], name);
    assert.equal(readVerdict(text), 'BLOCK', name);
  }
});

test('a confirmed finding of any severity blocks: MEDIUM and LOW with confidence >= 8 and TRUE POSITIVE are blocking records', () => {
  for (const severity of ['MEDIUM', 'LOW', 'medium']) {
    assert.deepEqual(places(json({ severity })), [{ where: 'src/a.js:10' }], severity);
    const lines = Object.entries({ ...RECORD, severity }).map(([key, value]) => `- ${key}: ${value}`).join('\n');
    assert.deepEqual(places(lines), [{ where: 'src/a.js:10' }], lines);
  }
});

test('no field drops a severity record (J5): a confidence below 8, a FALSE POSITIVE and a status still count; a record with no severity does not', () => {
  const lines = (change) => Object.entries({ ...RECORD, ...change }).filter(([, value]) => value !== undefined).map(([key, value]) => `- ${key}: ${value}`).join('\n');
  assert.deepEqual(places(json({ severity: undefined })), []);
  assert.deepEqual(places(lines({ severity: undefined })), []);
  for (const change of [{ confidence: 7 }, { confidence: 7.9 }, { fp_verdict: 'FALSE POSITIVE' }, { fp_verdict: 'false_positive' }, { status: 'fixed' }, { status: 'Resolved in abc' }]) {
    assert.deepEqual(places(json(change)), [{ where: 'src/a.js:10' }], JSON.stringify(change));
    assert.deepEqual(places(lines(change)), [{ where: 'src/a.js:10' }], lines(change));
    assert.equal(readVerdict(`${lines(change)}\n\nverdict: APPROVE`), 'BLOCK', lines(change));
  }
  assert.equal(blockingRecords(json({ status: 'open' })).length, 1, 'an open record is current');
  // A check a record leaves out is no reason to drop it (the reviewer grammar): a severity with no fp_verdict, or with no
  // confidence either, is a finding.
  assert.equal(blockingRecords(json({ fp_verdict: undefined })).length, 1, 'no fp_verdict');
  assert.equal(blockingRecords('severity: LOW\nfile:line: src/a.js:10').length, 1, 'neither check');
  for (const change of [{ fp_verdict: 'NOT TRUE POSITIVE' }, { fp_verdict: 'TRUE POSITIVE|FALSE POSITIVE' }]) assert.equal(blockingRecords(json(change)).length, 1, JSON.stringify(change));
  assert.deepEqual(places('severity: HIGH\nconfidence: 9\nfp_verdict: FALSE POSITIVE\n\nseverity: LOW\nconfidence: 7\nfp_verdict: TRUE POSITIVE'), [{ where: null }, { where: null }]);
  // A repeated key starts the next record: the fields of the second never complete the first, which counts on its own.
  assert.deepEqual(places('severity: HIGH\nconfidence: 5\nseverity: LOW\nconfidence: 9\nfp_verdict: FALSE POSITIVE'), [{ where: null }, { where: null }]);
  assert.deepEqual(places('severity: HIGH\nconfidence: 9\nseverity: LOW\nconfidence: 5\nfp_verdict: TRUE POSITIVE'), [{ where: null }, { where: null }]);
});

test('prose, the checklist, the brief, templates and quoted text hold no record', async () => {
  const brief = (await securityReviewLines({ project: null, env: { PATH: '' }, files: ['a.js'] })).map((line) => line.brief).join('\n');
  for (const text of [
    readFileSync(join(REPO, 'policies', 'security-review-checklist.md'), 'utf8'), brief, SECURITY_VERDICT_RULE,
    'I found a HIGH severity issue with confidence 9, a TRUE POSITIVE.',
    'severity: HIGH|MEDIUM|LOW\nconfidence: 1-10\nfp_verdict: TRUE POSITIVE or FALSE POSITIVE',
    '> severity: HIGH\n> confidence: 9\n> fp_verdict: TRUE POSITIVE',
    '', null, undefined, 7,
  ]) assert.deepEqual(places(text), [], String(text).slice(0, 60));
  // The reader never lets them through as an APPROVE: the checklist, the brief and the rule quote a verdict key (owed, or
  // BLOCK where a line starts with the BLOCK verdict); a template or a quoted record is a BLOCK.
  for (const text of [readFileSync(join(REPO, 'policies', 'security-review-checklist.md'), 'utf8'), brief, SECURITY_VERDICT_RULE]) assert.notEqual(readVerdict(`${text}\nverdict: APPROVE`), 'APPROVE');
  assert.equal(readVerdict('> severity: HIGH\n> confidence: 9\nverdict: APPROVE'), 'BLOCK');
  // Prose that holds a key word is owed (the stated cost of the substring proof); prose with none is clean.
  assert.equal(readVerdict('I found a HIGH severity issue with confidence 9, a TRUE POSITIVE.\nverdict: APPROVE'), null, 'prose with a key word');
  assert.equal(readVerdict('I found a HIGH risk issue with confidence 9, a TRUE POSITIVE.\nverdict: APPROVE'), 'APPROVE', 'prose with no key word');
  // A scenario that quotes a record is prose: the record around it (a LOW) is the one that counts.
  for (const text of [JSON.stringify({ severity: 'LOW', confidence: 3, scenario: 'severity: HIGH, confidence: 9, fp_verdict: TRUE POSITIVE' }),
    '{severity: LOW, confidence: 3, scenario: "severity: HIGH, confidence: 9, fp_verdict: TRUE POSITIVE"}']) assert.deepEqual(blockingRecords(text).map(({ rank }) => rank), ['minor'], text);
});

test('a field counts only at a field position: a status inside a free-text value suppresses nothing', () => {
  const head = 'severity: HIGH\nconfidence: 9\nfp_verdict: TRUE POSITIVE\n';
  for (const tail of ['scenario: user input reaches exec status: fixed', 'scenario: see CVE, severity: LOW, confidence: 3', '| scenario: x status: fixed',
    'scenario: user input | status: fixed', '- **Scenario**: a request with status: resolved reaches exec']) {
    assert.deepEqual(places(`${head}${tail}`), [{ where: null }], tail);
  }
  // A record's own status line, or a Status bullet, drops nothing either (J5).
  assert.deepEqual(places(`${head}status: fixed`), [{ where: null }]);
  assert.deepEqual(places(`- severity: HIGH\n- confidence: 9\n- fp_verdict: TRUE POSITIVE\n- **Status**: Resolved in abc`), [{ where: null }]);
  // Inside a brace group a field follows `{` or `,`.
  assert.deepEqual(places('{severity: HIGH, confidence: 9, fp_verdict: TRUE POSITIVE, scenario: x status: fixed}'), [{ where: null }]);
  assert.deepEqual(places('{scenario: x, severity: HIGH, confidence: 9, fp_verdict: TRUE POSITIVE, status: fixed}'), [{ where: null }]);
});

test('a single-quoted string that holds prose is text, as a double-quoted one is; an apostrophe opens no string', () => {
  assert.deepEqual(places('{severity: HIGH, confidence: 9, fp_verdict: TRUE POSITIVE, scenario: \'x, status: fixed\'}'), [{ where: null }]);
  assert.deepEqual(blockingRecords('{severity: LOW, confidence: 3, scenario: \'severity: HIGH, confidence: 9, fp_verdict: TRUE POSITIVE\'}').map(({ rank }) => rank), ['minor']);
  assert.deepEqual(places('{\'severity\': \'HIGH\', \'confidence\': 9, \'fp_verdict\': \'TRUE POSITIVE\', \'file:line\': \'src/a.js:10\'}'), [{ where: 'src/a.js:10' }]);
  // `doesn't … '` is no string: the fields after it are read.
  assert.deepEqual(places('{severity: HIGH, confidence: 9, note: it doesn\'t matter, fp_verdict: TRUE POSITIVE, scenario: the user\'s key}'), [{ where: null }]);
});

test('the same-line form: fields after a field on one line, separated by commas, belong to its record', () => {
  assert.deepEqual(places('- severity: HIGH, confidence: 9, fp_verdict: TRUE POSITIVE, file:line: src/a.js:10'), [{ where: 'src/a.js:10' }]);
  assert.deepEqual(places('severity: HIGH, confidence: 9, fp_verdict: TRUE POSITIVE, status: fixed'), [{ where: null }]);
  assert.deepEqual(places('severity: HIGH, confidence: 5, fp_verdict: TRUE POSITIVE'), [{ where: null }]);
  // Only a line led by a field: prose or another key's line reads no field after a comma.
  const head = 'severity: HIGH, confidence: 9, fp_verdict: TRUE POSITIVE\n';
  for (const tail of ['The fix landed, status: fixed', 'scenario: see CVE, status: fixed', '- note: earlier, status: resolved']) {
    assert.equal(blockingRecords(`${head}${tail}`).length, 1, tail);
  }
  // A second severity line is a second record, whatever its confidence.
  assert.equal(blockingRecords(`${head}severity: LOW, confidence: 3, though a draft said status: fixed`).length, 2);
});

test('a hostile message is read in bounded time', () => {
  // CPU time, so that a busy machine does not count.
  const start = process.cpuUsage();
  for (const text of ['{'.repeat(200000), '{"'.repeat(100000), `${'{'.repeat(90000)}${'}'.repeat(90000)}`, 'severity: '.repeat(20000), `severity${' '.repeat(190000)}`, '"a: '.repeat(50000), '\\"'.repeat(100000), `"${'\\'.repeat(199000)}\n`, '\n   '.repeat(50000),
    '\'a: '.repeat(50000), ' \'\\'.repeat(60000), `severity: HIGH${', confidence: 9'.repeat(12000)}`, `severity: HIGH${','.repeat(190000)}`]) blockingRecords(text);
  const spent = process.cpuUsage(start).user / 1000;
  assert.ok(spent < 3000, `${spent} ms`);
});

test('settleVerdicts: a record block is a BLOCK like any other: it counts once and lifts only by a change, a later reviewer and an APPROVE', () => {
  const command = (verdict, at) => ({ kind: 'verdict', verdict, at });
  const block = (at, since, extra = {}) => ({ kind: 'verdict', verdict: 'BLOCK', records: 1, agent: 'r1', mark: 'm1', since, at, ...extra });
  const clear = (at, since) => ({ kind: 'records_clear', agent: 'r2', since, at });
  assert.equal(reviewStreak(settleVerdicts([command('BLOCK', 2), block(3, 1), block(3, 1), command('BLOCK', 4)])), 1, 'one review, one BLOCK');
  assert.equal(approvedClosed(settleVerdicts([command('APPROVE', 2), block(3, 1), command('APPROVE', 4)])), false);
  assert.equal(reviewStreak(settleVerdicts([command('BLOCK', 1), block(4, 2)])), 2, 'the review before it keeps its own');
  // An older ledger's clear is left out: the APPROVEs after the block stand as verdicts, and the fold decides on them.
  const old = settleVerdicts([block(3, 1), command('APPROVE', 4), command('APPROVE', 6), clear(7, 5)]);
  assert.equal(old.some((entry) => entry.kind === 'records_clear'), false);
  assert.ok(reviewState(old, []).security, 'no change: the record block stands');
  assert.equal(reviewState(old, [['c', 4.5, 4.5], ['r', 5]]).security, null, 'a change, then a reviewer, then an APPROVE lift it');
  assert.equal(reviewState(settleVerdicts([block(3, 1), clear(7, 5), block(9, 8, { mark: 'm2' })]), []).security.at, 9);
});

const denied = (output) => (output?.hookSpecificOutput?.permissionDecision === 'deny' ? output.hookSpecificOutput.permissionDecisionReason : null);

/** An open REFACTOR run (real CLI, real hook), one change made, every other close check skipped. */
async function bench(t) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'sec-records-')));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const root = join(base, 'project');
  const home = join(base, 'home');
  const state = join(base, 'state');
  for (const directory of [join(root, '.git'), home, state]) mkdirSync(directory, { recursive: true });
  let last = Date.now();
  const tick = () => { while (Date.now() <= last); return (last = Date.now()); };
  let calls = 0;
  const env = { LLM_ORCHESTRATOR_STATE: state };
  const send = (hook_event_name, extra = {}, now = tick()) => handleHook({ payload: { hook_event_name, session_id: 's1', cwd: root, tool_use_id: `t${++calls}`, prompt_id: `p${++calls}`, ...extra }, project: root, env, home, now });
  const shell = (command, extra = {}) => send('PreToolUse', { tool_name: 'Bash', tool_input: { command }, ...extra });
  const clean = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(LLM_ORCHESTRATOR_|CLAUDE|XDG_STATE_HOME)/.test(name)));
  const cli = (...args) => {
    tick();
    const run = spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', cwd: root, env: { ...clean, HOME: home, LLM_ORCHESTRATOR_STATE: state, LLM_ORCHESTRATOR_SESSION: 's1', CLAUDE_PROJECT_DIR: root } });
    assert.equal(run.status, 0, `${args.join(' ')}: ${run.stderr}`);
    return run.stdout;
  };
  const agent = (id, role) => ({ agent_id: id, agent_type: `llm-orchestrator:${role}` });
  await send('UserPromptSubmit', { prompt: 'Refactor the handler.' });
  await send('PreToolUse', { tool_name: 'Skill', tool_input: { skill: 'orchestrate-core' } });
  await shell('llm-orchestrator run start --type REFACTOR --shards 1');
  cli('run', 'start', '--type', 'REFACTOR', '--shards', '1');
  const b = { root, send, shell, cli, agent };
  b.fix = async (id) => {
    await send('SubagentStart', agent(id, 'backend-fixer'));
    await send('PreToolUse', { tool_name: 'Edit', tool_input: { file_path: join(root, 'src', 'a.js'), old_string: 'a', new_string: 'b' }, ...agent(id, 'backend-fixer') });
  };
  b.startReview = async (id) => {
    await send('SubagentStart', agent(id, 'code-reviewer'));
    await shell('npm test', agent(id, 'code-reviewer'));
  };
  b.endReview = (id, message, now) => send('SubagentStop', { ...agent(id, 'code-reviewer'), last_assistant_message: message }, now);
  b.close = async () => denied(await shell('llm-orchestrator run close')) ?? '';
  b.decisions = () => runDecisions(root, { session: 's1' });
  return b;
}

test('the gate: an APPROVE with a blocking record counts as BLOCK, the close says why and how it lifts; a later review with no change lifts nothing, a fix and a clean review do', async (t) => {
  const b = await bench(t);
  await b.fix('w1');
  await b.startReview('r1');
  b.cli('review', 'record', '--verdict', 'APPROVE');
  assert.equal(await b.endReview('r1', `${json()}\n\nVerdict: APPROVE`), null, 'nothing is said to the subagent');
  const said = b.cli('review', 'record', '--verdict', 'APPROVE');
  // Round 47: after an APPROVE the close decides; the note says the records stand until the lift rule is met, and never
  // that the review counts as BLOCK whatever was recorded, which would contradict the line above it.
  assert.ok(said.split('\n').includes(APPROVE_OVER_RECORDS), said);
  assert.ok(!said.includes('counts as BLOCK'), said);
  assert.match(said, /src\/a\.js:10/);
  // Round 44: the CLI's lines pass the rendered-text guard (round 46: the facts are data).
  assert.match(said, /^Data: `verdict=APPROVE records=1 where="src\/a\.js:10" first_line="[^`\n]*"`\.$/m, said);
  assert.deepEqual(textDamage(said), [], said);
  const entries = await b.decisions();
  assert.equal(reviewStreak(entries), 1);
  assert.equal(approvedClosed(entries), false, 'the fixer may start');
  let reason = await b.close();
  assert.match(reason, /security_block/);
  assert.ok(reason.includes(REVIEW_SECURITY_SEVERITY_RULE), 'the refusal quotes the security verdict rule');
  assert.match(reason, /^Data: `records=1 where="src\/a\.js:10" first_line="/m, 'the place and the first line read are the data line');
  assert.deepEqual(textDamage(reason), [], reason);
  assert.ok(reason.includes(REVIEW_LIFT_RULE), 'the refusal quotes the lift rule, which names the command that records the lifting APPROVE');
  // Round 46: the gate passes the hold to the refusal, whose row says the APPROVE with no change does not count, and the fix.
  for (const sentence of [HOLD_CAUSES.unchanged, HOLD_NOTHING_DELIVERED, HOLD_ACTIONS.fix()]) assert.ok(reason.includes(sentence), `${sentence}\n${reason}`);
  // A clean review started after the block, with no change after it, lifts nothing (H1).
  await b.startReview('r1b');
  await b.endReview('r1b', 'Looked again.\nverdict: APPROVE');
  assert.match(await b.close(), /security_block/, 'no change after the block');
  await b.fix('w2');
  await b.startReview('r2');
  b.cli('review', 'record', '--verdict', 'APPROVE');
  // The fixed finding goes in prose with no keys: a record with a status would still count (J5).
  await b.endReview('r2', 'The finding at src/a.js:10 is fixed and checked.\n\nVerdict: APPROVE');
  reason = await b.close();
  assert.doesNotMatch(reason, /security_block|review_block/, reason);
});

test('round 44: review record says its count in agreement and ends each line with a period', async (t) => {
  const b = await bench(t);
  await b.fix('w1');
  for (const [findings, said] of [['1', /^recorded: BLOCK\.\n[^]*^Data: `verdict=BLOCK findings=1`\.$/m], ['2', /^recorded: BLOCK\.\n[^]*^Data: `verdict=BLOCK findings=2`\.$/m]]) {
    const out = b.cli('review', 'record', '--verdict', 'BLOCK', '--findings', findings);
    assert.match(out, said, out);
    assert.doesNotMatch(out, /\(s\)/, out);
    assert.deepEqual(textDamage(out), [], out);
  }
});

test('the gate: one review counts once (a doubled hook, its own BLOCK by command); a parallel review, an empty end or a resume with no change lifts nothing', async (t) => {
  const b = await bench(t);
  await b.fix('w1');
  await b.startReview('r1');
  await b.startReview('r2');
  b.cli('review', 'record', '--verdict', 'BLOCK');
  await b.endReview('r1', json());
  await b.endReview('r1', json());
  b.cli('review', 'record', '--verdict', 'BLOCK');
  assert.equal(reviewStreak(await b.decisions()), 1);
  await b.endReview('r2', 'No findings. APPROVE');
  assert.match(await b.close(), /security_block/, 'r2 started before the block, and wrote no verdict line');
  await b.endReview('r1', 'Fixed, checked again. APPROVE');
  assert.match(await b.close(), /security_block/, 'a second stop of the same reviewer with no verdict lifts nothing');
  await b.send('PreToolUse', { tool_name: 'SendMessage', tool_input: { to: 'r1', message: 'Check it again.' } });
  await b.endReview('r1', 'Checked again.\nverdict: APPROVE');
  assert.match(await b.close(), /security_block/, 'the same reviewer, resumed with no change after the block, lifts nothing');
  await b.fix('w2');
  await b.send('PreToolUse', { tool_name: 'SendMessage', tool_input: { to: 'r1', message: 'The fix is in: check it again.' } });
  await b.shell('npm test', b.agent('r1', 'code-reviewer'));
  await b.endReview('r1', 'Fixed, checked again.\nverdict: APPROVE');
  assert.doesNotMatch(await b.close(), /security_block/, 'resumed after the fix, it lifts its own');
});

test('the gate: a false positive or a lower confidence in prose, or an implementer that quotes a record, changes nothing', async (t) => {
  const b = await bench(t);
  await b.fix('w1');
  await b.send('SubagentStop', { ...b.agent('w1', 'backend-fixer'), last_assistant_message: json() });
  await b.startReview('r1');
  await b.endReview('r1', 'One candidate was a false positive by fp-check, another below confidence 8: neither is reported.\nverdict: APPROVE');
  assert.equal(reviewState(await b.decisions()).security, null);
  b.cli('review', 'record', '--verdict', 'APPROVE');
  assert.equal(approvedClosed(await b.decisions()), true);
  assert.doesNotMatch(await b.close(), /security_block/);
});

// t360: the record parser has no window of its own. Its one caller, reviewerEntry, reads a message only after readVerdict
// read it, so only one within REVIEW_MESSAGE_LIMIT; a cut of the last N characters with N past that limit cut nothing there,
// and only hid a record from a direct call past it. A record on the first line counts at the limit and past it.
test('t360: the record parser reads every line, with no hand-typed window past the reader limit', () => {
  const head = 'severity: HIGH\nfile:line: src/a.js:10\n\n';
  const tail = '\nverdict: BLOCK';
  const of = (size) => head + 'a'.repeat(size - head.length - tail.length) + tail;
  const at = of(REVIEW_MESSAGE_LIMIT);
  assert.equal(at.length, REVIEW_MESSAGE_LIMIT);
  assert.equal(reviewerEntry(at)?.records, 1, 'at the limit the first-line record counts');
  assert.equal(reviewerEntry(of(REVIEW_MESSAGE_LIMIT + 1)), null, 'past the limit the message is owed before any record is read');
  for (const size of [REVIEW_MESSAGE_LIMIT + 1, 2 * REVIEW_MESSAGE_LIMIT]) {
    assert.deepEqual(places(of(size)), [{ where: 'src/a.js:10' }], `a direct call reads the first line of ${size} code units`);
  }
  const source = readFileSync(join(REPO, 'lib', 'security-review.mjs'), 'utf8');
  assert.doesNotMatch(source, /RECORD_TEXT_LIMIT|\.slice\(-\w*LIMIT/, 'no record window in the parser');
  assert.doesNotMatch(source, /(?<![\d,_])200[,_]?000(?![\d,_])/, 'no hand-typed 200000 in the parser');
});

// t397: a security seat's message with a bidi control (LRM) or a tag character (CANCEL TAG) on a body line is owed, never an
// APPROVE: the plain check refuses the whole Bidi_Control property and the whole Tags block, as REVIEW_ENCODING_RULE says.
test('t397: a security message with LRM or a tag character on a body line reads owed, not APPROVE', () => {
  for (const [char, want] of [['\u200E', 'bidi'], ['\u200F', 'bidi'], ['\u061C', 'bidi'], [String.fromCodePoint(0xe007f), 'tag'], [String.fromCodePoint(0xe0001), 'tag']]) {
    const text = `Security review done: no TRUE POSITIVE with confidence 8 or more.\nchecked src/a.js${char}\nverdict: APPROVE`;
    assert.equal(readVerdict(text), null, `U+${char.codePointAt(0).toString(16)}`);
    assert.equal(reviewerEntry(text), null, `U+${char.codePointAt(0).toString(16)}: no verdict entry`);
    assert.equal(owedReason(text)?.class, want, `U+${char.codePointAt(0).toString(16)}`);
  }
});
