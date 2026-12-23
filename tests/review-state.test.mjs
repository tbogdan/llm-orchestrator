// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// One function holds what stands of a run's reviews (`reviewState`, lib/review-state.mjs): a finding reaches done only through
// a fix followed by a later review. Two reviews in a row found readers of the verdict state that disagreed (the close, the fix
// round, the reopen rule, the CLI's text, the brief's text), each with its own idea of "settled". These tests pin the fold
// with one table read by every reader in one loop, then each finding end to end through the real CLI and the real gate.
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { handleHook } from '../lib/flow-gate.mjs';
import { settleVerdicts } from '../lib/decisions.mjs';
import { evidenceLines } from '../lib/dispatch-evidence.mjs';
import { CLI_COMMAND } from '../lib/harness.mjs';
import { approvedClosed, approveLine, HOLD, HOLD_ACTIONS, HOLD_CAUSES, HOLD_RULES, holdKey, holdSentences, largestReviewStreak, reviewState, reviewStreak } from '../lib/review-state.mjs';
import { REVIEW_FIX_ROUND_RULE, REVIEW_LIFT_RULE } from '../lib/review-tokens.mjs';
import { built, CLI, denied, IMPLEMENT, MODERATE, settleOthers, stop } from './fixtures/review-bench.mjs';
import { validate } from './schema-validator.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
/** The command name the gate's refusals print; `review record` prints CLI_COMMAND. */
const GATE_CLI = 'llm-orchestrator';
const B = (at, findings = 2) => ({ kind: 'verdict', verdict: 'BLOCK', findings, at });
const A = (at) => ({ kind: 'verdict', verdict: 'APPROVE', at });
const D = (at, phase = 'review', role = 'code-reviewer', extra = {}) => ({ kind: 'dispatch', phase, role, at, ...extra });
/** The gate's security record block of a reviewer that started at `since`, and the clear of a later one. */
const RECORDS = (at, since) => ({ kind: 'verdict', verdict: 'BLOCK', records: 1, agent: 'rev', mark: `m${at}`, since, at });
const c = (first, last = first) => ['c', first, last];
const r = (at) => ['r', at];
const e = (at, started, agent = 'rev') => ['e', at, started, agent];

/**
 * The fold table: the entries of a run, its review log (`[]`: a run that kept none; `null`: the CLI, which cannot read it),
 * and what stands. `held` is whether `run close` is held for the recorded verdicts.
 */
const TABLE = [
  ['BLOCK', [B(10)], [], { open: true, delivered: false, pending: false, need: 'fix', why: 'block', streak: 1, round: true, held: true }],
  // An APPROVE that does not count keeps the streak (G2): only a counted APPROVE or a --reopen dispatch resets it.
  ['BLOCK, then APPROVE with no change', [B(10), A(20)], [], { open: true, delivered: false, need: 'fix', why: 'unchanged', streak: 1, round: true, held: true }],
  ['BLOCK, a change, then APPROVE with no reviewer', [B(10), A(30)], [c(20)], { open: true, delivered: false, need: 'review', why: 'unreviewed', streak: 1, held: true }],
  ['BLOCK, a change, a reviewer, then APPROVE', [B(10), A(40)], [c(20), r(30)], { open: false, delivered: true, need: null, why: null, streak: 0, round: false, held: false }],
  ['APPROVE only', [A(10)], [], { open: false, delivered: true, need: null, streak: 0, round: false, held: false }],
  ['APPROVE, then a --reopen dispatch', [A(10), D(20, 'fix', 'backend-fixer', { reopen: true })], [], { open: false, delivered: false, need: null, held: false }],
  ['APPROVE, then an explore dispatch that says --reopen', [A(10), D(20, 'explore', 'explore', { reopen: true })], [], { open: false, delivered: true, held: false }],
  ['two BLOCKs in a row', [B(10), B(20, 1)], [c(15)], { open: true, delivered: false, need: 'fix', why: 'block', streak: 2, largest: 2, held: true }],
  // A record block is the fold's block like any other (H1): it holds the close by the same hold.
  ['APPROVE, then a security record block over it', settleVerdicts([A(20), RECORDS(30, 15)]), [], { open: true, security: true, delivered: false, need: 'fix', streak: 1, round: true, held: true }],
  ['BLOCK, then APPROVE, then a security record of that review', settleVerdicts([B(10), A(20), RECORDS(30, 15)]), [], { open: true, security: true, delivered: false, need: 'fix', why: 'block', held: true }],
  // An older ledger's `records_clear` lifts nothing: with no change after the block, no APPROVE settles it.
  ['a security record block, an old clear, then APPROVE with no change', settleVerdicts([RECORDS(30, 15), { kind: 'records_clear', agent: 'rev2', since: 40, at: 50 }, A(60)]), [c(10), r(45)], { open: true, security: true, delivered: false, why: 'unchanged', held: true }],
  ['a security record block, a change, a reviewer, then APPROVE', settleVerdicts([RECORDS(30, 15), A(60)]), [c(40), r(45)], { open: false, security: false, delivered: true, held: false }],
  ['the same record block written twice counts once', settleVerdicts([RECORDS(30, 15), RECORDS(30, 15)]), [], { open: true, security: true, streak: 1, delivered: false }],
  // An old run with no marks: nothing shows a fix.
  ['old run, no log: BLOCK then APPROVE', [B(10), A(20)], [], { open: true, delivered: false, held: true }],
  // The CLI cannot read the log: an APPROVE after a BLOCK is undecided, never delivered.
  ['no log readable: BLOCK then APPROVE', [B(10), A(20)], null, { open: true, delivered: false, decided: false, pending: false }],
  ['no log readable: BLOCK', [B(10)], null, { open: true, delivered: false, need: 'fix', decided: true }],
  ['no log readable: APPROVE only', [A(10)], null, { open: false, delivered: true, decided: true }],
  // The fix must come after the BLOCK and the verdict after the new reviewer started.
  ['an APPROVE before the new reviewer started, then one after', [B(10), A(25), A(40)], [c(20), r(30)], { open: false, delivered: true, held: false }],
  ['an APPROVE before the new reviewer started', [B(10), A(25)], [c(20), r(30)], { open: true, delivered: false, need: 'verdict', why: 'unreviewed', held: true }],
  ['a reviewer started before the change', [B(10), A(40)], [r(15), c(20)], { open: true, delivered: false, need: 'review', why: 'unreviewed', held: true }],
  ['a change in the millisecond of the BLOCK is no fix', [B(10), A(40)], [c(10), r(30)], { open: true, delivered: false, why: 'unchanged', held: true }],
  ['an APPROVE in the millisecond of the reviewer start does not count', [B(10), A(30)], [c(20), r(30)], { open: true, delivered: false, why: 'unreviewed', held: true }],
  ['a stretch of changes that spans the BLOCK', [B(10), A(40)], [c(5, 20), r(30)], { open: false, delivered: true, held: false }],
  ['a BLOCK after a delivered APPROVE', [A(10), B(20)], [], { open: true, delivered: false, streak: 1, held: true }],
  ['a BLOCK with no findings is no fix round', [B(10, 0)], [], { open: true, round: false, held: true }],
  ['an APPROVE over an open BLOCK, then another BLOCK', [B(10), A(20), B(30)], [], { open: true, streak: 2, largest: 2, held: true }],
  ['a --reopen dispatch of delivered work starts the streak again', [B(10), B(20), A(40), D(50, 'implementation', 'backend-fixer', { reopen: true }), B(60)], [c(25), r(30)], { streak: 1, largest: 2 }],
  ['a --reopen dispatch over an open BLOCK keeps the streak', [B(10), B(20), D(30, 'implementation', 'backend-fixer', { reopen: true })], [], { streak: 2, largest: 2 }],
  // A reviewer's end owes one verdict recorded since it started (N1), in a run that dispatched a reviewing shard.
  ['a reviewer ended and nothing was recorded', [D(5)], [c(6), r(10), e(20, 10)], { open: false, delivered: false, pending: true, need: 'verdict', why: 'verdict', held: true }],
  ['a reviewer ended, no reviewing shard was dispatched', [D(5, 'implementation', 'backend-fixer')], [c(6), r(10), e(20, 10)], { pending: false, held: false }],
  ['a reviewer recorded its verdict before it ended', [D(5), A(15)], [c(6), r(10), e(20, 10)], { pending: false, delivered: true, held: false }],
  ['the main thread recorded the verdict after the end', [D(5), A(25)], [c(6), r(10), e(20, 10)], { pending: false, delivered: true, held: false }],
  ['a verdict recorded before the reviewer started is not its verdict', [A(8), D(9)], [c(6), r(10), e(20, 10)], { pending: true, delivered: false, need: 'verdict', held: true }],
  ['two reviewers ended, one verdict', [D(5), A(15)], [c(6), r(10), e(20, 10, 'rev1'), e(22, 11, 'rev2')], { pending: true, need: 'verdict', held: true }],
  ['a prose BLOCK, then a recorded APPROVE over an open BLOCK and no fix', [D(5), B(15), A(25)], [c(6), r(10), e(20, 10)], { open: true, pending: false, delivered: false, why: 'unchanged', held: true }],
  ['a security record is the verdict of the reviewer that ended with it', settleVerdicts([D(5), RECORDS(20, 10)]), [c(6), r(10), e(20, 10)], { pending: false, security: true }],
];

test('reviewState: one fold table, read by every reader of verdict state in one loop', () => {
  for (const [name, entries, log, want] of TABLE) {
    const state = reviewState(entries, log);
    const got = { ...state, open: Boolean(state.open), security: Boolean(state.security), held: Boolean(state.hold) };
    for (const [key, value] of Object.entries(want)) assert.equal(got[key], value, `${name}: ${key}`);
    // Every reader gives the fold's answer: the reopen rule, the streak (never smaller without the log: an APPROVE after a
    // BLOCK is undecided there and keeps it), the close's hold, the CLI's line after an APPROVE and the building brief's line.
    assert.equal(approvedClosed(entries, log), state.delivered, `${name}: approvedClosed`);
    assert.ok(reviewStreak(entries) >= state.streak, `${name}: reviewStreak`);
    assert.ok(largestReviewStreak(entries) >= state.largest, `${name}: largestReviewStreak`);
    assert.ok(reviewState(entries, null).streak >= state.streak, `${name}: the streak without the log is never smaller`);
    assert.equal(Boolean(state.hold), Boolean(state.open && !state.security) || Boolean(state.open && state.why) || state.pending, `${name}: the close holds on an open recorded BLOCK or a pending verdict`);
    assert.equal(/The work is delivered/.test(approveLine(state, 'cli')), state.delivered, `${name}: the CLI says delivered only when delivered`);
    assert.equal(state.need === null || Object.hasOwn(HOLD_ACTIONS, HOLD[holdKey(state.hold)]?.action), true, `${name}: a need has its row's action`);
    const brief = evidenceLines({ signature: 's', tier: 'S', pair: 'S medium', thinking: 'medium', building: true, approved: state.delivered, approveHeld: Boolean(state.open && state.approve) }).at(-1);
    assert.equal(/a review that found nothing/.test(brief), state.delivered, `${name}: the brief says APPROVE stands only when delivered: ${brief}`);
    if (state.delivered) assert.equal(state.hold, null, `${name}: delivered work is not held`);
    if (log === null) assert.equal(state.pending, false, `${name}: nothing is pending without the log`);
  }
});

test('reviewState: the fix round is the first implementer after the open BLOCK with findings', () => {
  assert.equal(reviewState([B(10)], []).round, true);
  assert.equal(reviewState([B(10)], [], { implementerAt: 5 }).round, true, 'an implementer before the BLOCK is the one it reviewed');
  assert.equal(reviewState([B(10)], [], { implementerAt: 15 }).round, false, 'an implementer after the BLOCK took the round');
  assert.equal(reviewState([B(10)], [], { implementerAt: 5, implementerFor: '10:BLOCK:1' }).round, false, 'started on that BLOCK, whatever its clock said');
  assert.equal(reviewState([B(10)], [], { implementerAt: 15, implementerFor: null }).round, true, 'started with no BLOCK open');
  assert.equal(reviewState([B(10), B(12)], [], { implementerAt: 15, implementerFor: '10:BLOCK:1' }).round, true, 'started on an earlier BLOCK');
  assert.equal(reviewState([B(10), A(20)], [], { implementerAt: 5 }).round, true, 'an APPROVE that does not count leaves the round (N3)');
  assert.equal(reviewState([B(10), A(40)], [c(20), r(30)], { implementerAt: 5 }).round, false, 'a settled BLOCK owes no round');
});

const sessionFile = (b) => join(b.root, '.orchestrator-run', 'sessions', 's1.json');
const logOf = async (b) => JSON.parse(await readFile(sessionFile(b), 'utf8')).run?.review_log ?? [];
const record = async (b, verdict, findings = null) => {
  const run = await b.command(['review', 'record', '--verdict', verdict, ...(findings === null ? [] : ['--findings', String(findings)])]);
  assert.equal(run.status, 0, run.stderr);
  return run.stdout;
};
const close = async (b) => denied(await b.shell('llm-orchestrator run close'));

test('N1: a reviewer that ends with its verdict only in prose holds run close until a verdict is recorded; an APPROVE over the recorded BLOCK with no fix releases nothing', async (t) => {
  const b = await built(t);
  await b.review('rev1');
  // Prose only: no grammar key (rank, severity or verdict with a colon) and no exact last APPROVE line, so the gate reads no
  // verdict. (`Verdict: BLOCK.` in the prose would be read: a BLOCK, tests/review-verdict-holes.test.mjs J1.)
  await stop(b, 'rev1', 'Two findings, both minor; I would not ship this. BLOCK.');
  await settleOthers(b);
  assert.deepEqual((await logOf(b)).map((mark) => mark[0]), ['c', 'r', 'e'], 'the reviewer\'s end is in the review log');
  for (const attempt of [1, 2]) {
    const refusal = await close(b) ?? '';
    assert.match(refusal, /review_block/, `close ${attempt} is held:\n${refusal}`);
    assert.ok(refusal.includes(HOLD_ACTIONS.owed(GATE_CLI)), refusal);
    assert.match(refusal, /tools skip review/, refusal);
  }
  // The verdict the review gave is recorded: the BLOCK now holds, and an APPROVE with no fix does not lift it.
  await record(b, 'BLOCK', 2);
  const held = await close(b) ?? '';
  assert.ok(held.includes(HOLD_CAUSES.block) && held.includes('`findings=2'), held);
  assert.doesNotMatch(await record(b, 'APPROVE'), /The work is delivered/);
  assert.ok((await close(b) ?? '').includes(HOLD_CAUSES.unchanged));
  // A second hook of the same end (a plugin and a CLI install) adds no second debt.
  await stop(b, 'rev1', 'Two findings, both minor; I would not ship this. BLOCK.');
  assert.equal((await logOf(b)).filter((mark) => mark[0] === 'e').length, 1);
});

test('N1: a recorded APPROVE for a review that ended in prose releases the close; a light or reviewless run is never held for a verdict', async (t) => {
  const b = await built(t);
  await b.review('rev1');
  await stop(b, 'rev1', 'Nothing found. Verdict: APPROVE.');
  await settleOthers(b);
  assert.ok((await close(b) ?? '').includes(HOLD_ACTIONS.owed(GATE_CLI)));
  assert.match(await record(b, 'APPROVE'), /The work is delivered/);
  assert.equal(await close(b), null, 'the recorded verdict releases the close');

  // The user's waiver still lifts the hold.
  const w = await built(t);
  await w.review('rev1');
  await stop(w, 'rev1', 'I would block this.');
  await settleOthers(w);
  assert.ok((await close(w) ?? '').includes(HOLD_ACTIONS.owed(GATE_CLI)));
  await w.tool('AskUserQuestion', { questions: [] });
  await w.send('PostToolUse', { tool_name: 'AskUserQuestion', tool_input: {}, tool_response: { questions: [{ question: 'Skip?' }], answers: { 'Skip?': 'Yes' } } });
  await w.shell('llm-orchestrator tools skip review --reason "the user waived it"');
  const waived = await close(w) ?? '';
  assert.ok(!/review_block/.test(waived) && !waived.includes(HOLD_ACTIONS.owed(GATE_CLI)), waived);
});

test('N2: review record says delivered only when the work is delivered', async (t) => {
  const b = await built(t);
  await b.review('rev1');
  assert.ok((await record(b, 'BLOCK', 1)).includes(HOLD_RULES.fix));
  const premature = await record(b, 'APPROVE');
  assert.doesNotMatch(premature, /The work is delivered/, premature);
  assert.ok(premature.includes(approveLine({ delivered: false }, CLI_COMMAND)), premature);
  const ok = await built(t);
  await ok.review('rev1');
  assert.ok((await record(ok, 'APPROVE')).includes(approveLine({ delivered: true }, CLI_COMMAND)));
});

test('N3: after a BLOCK and an APPROVE with no change, the fix round starts with the skill load only: no --reopen, no fix-loop breaker', async (t) => {
  const b = await built(t);
  await b.review('rev1');
  await record(b, 'BLOCK', 2);
  await stop(b, 'rev1', 'Verdict: BLOCK, 2 findings.');
  await record(b, 'APPROVE');
  const owed = await b.implement('fix2') ?? '';
  assert.match(owed, /first round after a review that BLOCKed with findings/, owed);
  assert.doesNotMatch(owed, /--reopen "<reason>"|loop_breaker|recorded an APPROVE/, owed);
  await b.tool('Skill', { skill: 'superpowers:systematic-debugging' });
  assert.equal(await b.implement('fix2'), null, 'the skill load releases the fix round');
  // What the gate keeps for the fold (the end marks, when the last implementer started) is in the session's schema.
  const saved = JSON.parse(await readFile(sessionFile(b), 'utf8')).run;
  assert.ok(Number.isInteger(saved.implementer_at) && saved.review_log.some((mark) => mark[0] === 'e'), JSON.stringify(saved.review_log));
  const ledger = JSON.parse(await readFile(join(ROOT, 'schemas', 'flow-ledger.schema.json'), 'utf8'));
  const properties = ledger.$defs.run.properties;
  assert.deepEqual(validate({ type: 'object', properties: { review_log: properties.review_log, implementer_at: properties.implementer_at }, $defs: ledger.$defs }, { review_log: saved.review_log, implementer_at: saved.implementer_at }), []);
  assert.ok(properties.implementer_at && !properties.implementer_after_verdict);
  // The round was taken: a third implementer over the same BLOCK is no longer its fix round.
  await b.review('rev2');
  await record(b, 'APPROVE');
  await stop(b, 'rev2', 'Verdict: APPROVE');
  await settleOthers(b);
  assert.equal(await close(b), null, 'fix, a new reviewer, its APPROVE: the close goes through');
});

test('N4: the review log survives a restored session state, so a fixed run is released by a new reviewer and its verdict', async (t) => {
  const b = await built(t);
  await b.review('rev1');
  await record(b, 'BLOCK', 1);
  await stop(b, 'rev1', 'Verdict: BLOCK, 1 finding.');
  await b.tool('Skill', { skill: 'superpowers:systematic-debugging' });
  assert.equal(await b.implement('fix2'), null);
  const before = await logOf(b);
  // The state file is rewritten past the gate: it restores its sealed copy and withdraws the review proof.
  const state = JSON.parse(await readFile(sessionFile(b), 'utf8'));
  await writeFile(sessionFile(b), JSON.stringify({ ...state, run: { ...state.run, reviewed: true, changed: false, review_log: [] } }));
  await b.tool('Read', { file_path: join(b.root, 'src', 'a.js') });
  const restored = JSON.parse(await readFile(sessionFile(b), 'utf8')).run;
  assert.ok(restored.tampered, 'the gate saw the rewrite');
  assert.deepEqual(restored.review_log, before, 'the marks are kept');
  await b.review('rev2');
  await record(b, 'APPROVE');
  await stop(b, 'rev2', 'Verdict: APPROVE');
  await settleOthers(b);
  assert.equal(await close(b), null, 'a new reviewer and its verdict release the fixed run');
});

test('N5: the building brief agrees with the close: it never asks for a change the run already has, and never says delivered over an open BLOCK', async (t) => {
  // Fixed and re-reviewed: the close accepts the APPROVE.
  const fixed = await built(t);
  await fixed.review('rev1');
  await record(fixed, 'BLOCK', 1);
  await stop(fixed, 'rev1', 'Verdict: BLOCK, 1 finding.');
  await fixed.tool('Skill', { skill: 'superpowers:systematic-debugging' });
  assert.equal(await fixed.implement('fix2'), null);
  await fixed.review('rev2');
  await record(fixed, 'APPROVE');
  await stop(fixed, 'rev2', 'Verdict: APPROVE');
  const after = (await fixed.dispatch(IMPLEMENT)).evidence.join('\n');
  assert.doesNotMatch(after, /the close also needs a change/, after);
  assert.match(after, /`run close` says whether it counts/, after);
  await settleOthers(fixed);
  assert.equal(await close(fixed), null, 'the close accepts what the brief left to it');

  // Not fixed: the close rejects the APPROVE, and the brief says the same words, never delivered.
  const held = await built(t);
  await held.review('rev1');
  await record(held, 'BLOCK', 1);
  await stop(held, 'rev1', 'Verdict: BLOCK, 1 finding.');
  await record(held, 'APPROVE');
  const text = (await held.dispatch(IMPLEMENT)).evidence.join('\n');
  assert.doesNotMatch(text, /a review that found nothing|delivered|the close also needs a change/, text);
  assert.match(text, /`run close` says whether it counts/, text);
  assert.doesNotMatch(text, /…/, 'the line is not cut');
});

test('N6: todo usage says a review finding is not dropped, handed off or marked done within 60 seconds', () => {
  const usage = spawnSync(process.execPath, [CLI, 'todo', '--help'], { encoding: 'utf8' }).stdout;
  assert.match(usage, /not dropped, handed off or marked done within 60 seconds of its\s+add/, usage);
});

test('N7: on Codex a dispatch to a reviewer role earns the review start credit on any phase, a writer role on a reviewing phase none; the reference says so', async (t) => {
  const codex = async () => {
    const base = await realpath(await mkdtemp(join(tmpdir(), 'review-credit-')));
    t.after(() => rm(base, { recursive: true, force: true }));
    const root = join(base, 'project');
    const home = join(base, 'home');
    for (const directory of [join(root, '.git'), home]) await mkdir(directory, { recursive: true });
    let now = Date.now();
    let calls = 0;
    const send = (hook_event_name, extra = {}) => handleHook({ payload: { hook_event_name, session_id: 's1', cwd: root, tool_use_id: `t${++calls}`, prompt_id: `p${++calls}`, harness: 'codex', turn_id: 'turn-1', ...extra }, project: root, env: {}, home, now: (now += 1000) });
    const shell = (command) => send('PreToolUse', { tool_name: 'Bash', tool_input: { command } });
    await send('UserPromptSubmit', { prompt: MODERATE });
    await send('PreToolUse', { tool_name: 'Skill', tool_input: { skill: 'orchestrate-core' } });
    await shell('llm-orchestrator run start --type FEATURE --shards 3');
    return { shell, spawn: () => send('PreToolUse', { tool_name: 'spawn_agent', tool_input: { message: 'do it' } }), starts: async () => JSON.parse(await readFile(join(root, '.orchestrator-run', 'sessions', 's1.json'), 'utf8')).run?.starts ?? [] };
  };
  for (const [phase, role, credit] of [['implementation', 'code-reviewer', true], ['tdd', 'adversarial-skeptic', true], ['review', 'code-reviewer', true], ['review', 'backend-fixer', false], ['implementation', 'backend-fixer', false]]) {
    const bench = await codex();
    await bench.shell(`llm-orchestrator dispatch --task-type FEATURE --phase ${phase} --role ${role} --area none`);
    await bench.spawn();
    assert.equal((await bench.starts()).at(-1) ?? false, credit, `${phase} / ${role}`);
  }
  const reference = await readFile(join(ROOT, 'docs', 'REFERENCE.md'), 'utf8');
  assert.match(reference, /On Codex[^\n]*reviewer role[^\n]*any phase[^\n]*review (start )?credit/i);
});

test('parity guard: no module outside review-state.mjs and decisions.mjs reads verdict entries to decide what stands', async () => {
  const offenders = [];
  for (const directory of ['lib', 'bin', 'adapters']) {
    const names = await readdir(join(ROOT, directory)).catch(() => []);
    for (const name of names.filter((entry) => entry.endsWith('.mjs'))) {
      if (directory === 'lib' && ['review-state.mjs', 'decisions.mjs'].includes(name)) continue;
      const text = await readFile(join(ROOT, directory, name), 'utf8');
      text.split('\n').forEach((line, index) => {
        // A verdict entry picked out of the decisions, a verdict compared, or one of the readers this fold replaced.
        // `approveFindings` counts the findings an older version let an APPROVE carry, for the work-item count: it decides nothing.
        if (directory === 'lib' && name === 'done-definition.mjs' && /Number\.isSafeInteger\(entry\.findings\)/.test(line)) return;
        if (/kind\s*[!=]==\s*'verdict'|\.verdict\s*[!=]==\s*'(APPROVE|BLOCK)'|\b(unfixedBlock|findingBlock|noteImplementerVerdict|implementer_after_verdict|lastBlockAt)\b/.test(line)) offenders.push(`${directory}/${name}:${index + 1}: ${line.trim().slice(0, 120)}`);
      });
    }
  }
  assert.deepEqual(offenders, []);
  // And decisions.mjs holds the entries only: the rules are in review-state.mjs.
  const decisions = await readFile(join(ROOT, 'lib', 'decisions.mjs'), 'utf8');
  assert.doesNotMatch(decisions, /export function (unfixedBlock|findingBlock|approvedClosed|reviewStreak|largestReviewStreak)\b/);
});

// t395: after a BLOCK the APPROVE line quotes the lift rule whole (it also sets aside an APPROVE recorded by command inside a
// blocking reviewer's span), and the fix need's row quotes REVIEW_FIX_ROUND_RULE (round 46: the need line is the row's action).
test('t395: the APPROVE line after a BLOCK quotes the lift rule, and the fix need quotes the fix-round rule', () => {
  const line = approveLine({ delivered: false }, 'cli');
  assert.ok(line.includes(REVIEW_LIFT_RULE), line);
  assert.doesNotMatch(line, /It counts when/, line);
  assert.ok(holdSentences({ need: 'fix', why: 'block' }, 'cli').includes(HOLD_ACTIONS.fix('cli')));
  assert.deepEqual(HOLD['fix.block'].rules, ['fix', 'lift']);
  assert.ok(HOLD_RULES.fix.includes(REVIEW_FIX_ROUND_RULE));
  assert.ok(holdSentences({ need: 'fix', why: 'block' }, 'cli').includes(HOLD_RULES.fix));
});
