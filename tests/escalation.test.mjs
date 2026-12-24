// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// E1: consecutive review failures. When the reviewers of a run BLOCK twice in a row, the next fix round is not one more
// round of the same: the orchestrator re-analyses the strategy first (an advisor or a plan subagent), raises the fixers one
// tier (or one thinking level), and briefs the reviewer with explicit BLOCK criteria. At four in a row the user decides.
//
// Everything runs through the real CLI (`bin/llm-orchestrator.mjs`) and the real `handleHook`, in temp projects, with the
// payload shapes Claude Code sends (as in tests/group7-decisions.test.mjs and tests/loop-breaker.test.mjs).
//
// Interfaces these tests fix where the spec leaves them open (the implementer may choose the rest):
//   - The streak is the number of BLOCK verdicts of the open run (`.orchestrator-run/decisions.jsonl`: `review record
//     --verdict BLOCK`, or the reviewer's own lines) since the last APPROVE that counted (`reviewState`); a counted APPROVE,
//     a new run, or a `--reopen` of delivered work starts it at 0. An APPROVE that settles nothing keeps it.
//   - `dispatch` text output at streak >= 2 carries at least one line that starts `escalation:`; together those lines name
//     the streak (the number 2, with "streak" or "consecutive"), the step-up seat of this dispatch (e.g. `X T2`) and the
//     pre-review `checklist`. No `escalation:` line at streak 0 or 1.
//   - Implementer roles (backend-fixer, frontend-fixer, general, code-simplifier) on FEATURE / BUG_FIX / REFACTOR are routed
//     one tier above their streak-0 seat (S T2 -> X T2, W T1 -> S T1); an X seat (no higher tier but F) raises thinking one
//     level instead (X T3 -> X T4); never tier F. test-engineer keeps its tier and takes one thinking level more
//     (S T2 -> S T3). code-reviewer keeps exactly its streak-0 seat.
//   - Review briefs (`--phase review|re_review`) at streak >= 2 carry registries/learning.json review_streak.block_criteria
//     verbatim (REVIEW_ANY_FINDING_RULE, then "...; APPROVE only when the review found nothing;
//     no finding goes to a later round"), the words "all findings in one pass", and ask for the
//     invariant in one sentence. At streak 0 none of these is printed (every review brief still says any finding is a
//     BLOCK and asks for every finding in one pass, in its own words).
//   - The gate refuses an implementer start at streak >= 2 with a reason that contains `review_streak` and names the way out:
//     the advisor role, the plan role (`orchestrator`), and `strategy consider`. At the advisor levels (`advisor_at` in
//     registries/learning.json: 2, 4, 6) only an advisor that STARTED (SubagentStart) after the last BLOCK releases it; a plan
//     subagent alone does not. At the other levels (3, 5, ...) a plan subagent or an advisor that started after the last BLOCK
//     releases it. `tools skip review_streak` after an answered question releases any level until the next BLOCK.
//     A dispatch alone releases nothing. A test-engineer start is never held by it.
//   - At streak >= 4 the refusal also says to ask the user through the question tool: redesign, descope or continue.
//   - The closed run's history row carries `review_streak` (the largest streak of the run), and validates against
//     `schemas/flow-ledger.schema.json#/$defs/historyLine`.
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { handleHook } from '../lib/flow-gate.mjs';
import { requestPath } from '../lib/request-file.mjs';
import { REVIEW_ANY_FINDING_RULE } from '../lib/review-tokens.mjs';
import { skippableIds } from '../lib/tool-use.mjs';
import { fullTest } from './full-suite.mjs';
import { fixture, linesWith } from './dispatch-fixture.mjs';
import { validate } from './schema-validator.mjs';

const CLI = fileURLToPath(new URL('../bin/llm-orchestrator.mjs', import.meta.url));
const REPO = fileURLToPath(new URL('..', import.meta.url));
const ROLE = (name) => `llm-orchestrator:${name}`;
const denied = (output) => (output?.hookSpecificOutput?.permissionDecision === 'deny' ? output.hookSpecificOutput.permissionDecisionReason : null);
const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('LLM_ORCHESTRATOR_') && !name.startsWith('CLAUDE') && name !== 'XDG_STATE_HOME'));
const quote = (word) => (/[\s"']/.test(word) ? JSON.stringify(word) : word);

const STREAK = /review_streak/;
const BLOCK_CRITERIA = `${REVIEW_ANY_FINDING_RULE} (a violated stated invariant, data loss, security, a reproducible regression, or behaviour the change promised and does not deliver); APPROVE only when the review found nothing; no finding goes to a later round`;
const ONE_PASS = /all findings in one pass/i;
const QUESTION = 'Waive this check?';
const ASKED = { questions: [{ question: QUESTION, header: 'Waive', options: [{ label: 'Yes', description: 'waive' }, { label: 'No', description: 'keep' }], multiSelect: false }] };

/** A request that reads MODERATE: two interfaces, a few kilobytes (a SIMPLE one owes no failing test first). */
const MODERATE = (() => {
  const parts = ['Implement the following interfaces.'];
  for (let index = 0; index < 2; index += 1) parts.push(`### Interface ${index}\n\`\`\`python\ndef handler_${index}(value, strict=False):\n    ...\n\`\`\`\nIt raises ValueError when the value is invalid.`);
  let text = parts.join('\n\n');
  while (Buffer.byteLength(text) < 3000) text += '\nThe behaviour is described in prose here, with the surrounding context of the product.';
  return text;
})();
// What a fix brief names once the decision happened: it releases the fix-loop breaker without a plan subagent, so the
// only thing a refusal below can be is the review streak.
const CLASS_LEVEL = ' Class-level step: the callers of handler_0() and every sibling path that validates a value are a.js and b.js; one regression test at the invariant, which the reviewer runs.';

const TDD = ['--task-type', 'FEATURE', '--phase', 'tdd', '--role', ROLE('test-engineer'), '--area', 'none'];
const IMPLEMENT = ['--task-type', 'FEATURE', '--phase', 'implementation', '--role', ROLE('backend-fixer'), '--area', 'none'];
const REVIEW = ['--task-type', 'FEATURE', '--phase', 'review', '--role', ROLE('code-reviewer'), '--area', 'none'];
const PLAN = ['--task-type', 'FEATURE', '--phase', 'plan', '--role', ROLE('orchestrator'), '--area', 'none'];
const ADVISOR = ['--task-type', 'FEATURE', '--phase', 'plan', '--role', ROLE('advisor'), '--area', 'none'];

/**
 * A temp project with its own state root and home; the gate and the CLI in the same session (`s1`). `dispatch` and
 * `command` really run the CLI and send the same command line through the PreToolUse hook, as a session does.
 */
async function bench(t) {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'escalation-')));
  t.after(() => rm(base, { recursive: true, force: true }));
  const root = join(base, 'project');
  const home = join(base, 'home');
  const state = join(base, 'state');
  for (const directory of [join(root, '.git'), home, state]) await mkdir(directory, { recursive: true });
  // The gate's clock follows the wall clock: the CLI stamps its rows with the real time, and the order of a BLOCK row and a
  // subagent start is what the rule reads.
  let now = Date.now();
  // A call in the same millisecond as the one before waits for the next, so that the clock is never ahead of the one the CLI reads.
  const tick = () => { while (Date.now() <= now); return (now = Date.now()); };
  let calls = 0;
  let agents = 0;
  const env = { LLM_ORCHESTRATOR_STATE: state };
  const send = (hook_event_name, extra = {}) => handleHook({ payload: { hook_event_name, session_id: 's1', cwd: root, tool_use_id: `t${++calls}`, prompt_id: `p${++calls}`, ...extra }, project: root, env, home, now: tick() });
  const tool = (tool_name, tool_input, extra = {}) => send('PreToolUse', { tool_name, tool_input, ...extra });
  const shell = (command, extra) => tool('Bash', { command }, extra);
  const file = requestPath(root, 's1');
  const cli = (args) => spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', cwd: root, env: { ...cleanEnv(), HOME: home, LLM_ORCHESTRATOR_STATE: state, LLM_ORCHESTRATOR_SESSION: 's1', CLAUDE_PROJECT_DIR: root } });
  const printed = {};
  const b = { root, state, file, send, tool, shell, cli, printed };
  b.open = async () => {
    await send('UserPromptSubmit', { prompt: MODERATE });
    await tool('Skill', { skill: 'orchestrate-core' });
    await shell('llm-orchestrator run start --type FEATURE --shards 3');
    assert.equal(cli(['run', 'start', '--type', 'FEATURE', '--shards', '3']).status, 0);
  };
  /**
   * `dry`: the CLI side runs with --dry-run (it records neither a decisions row nor an `advisor_due`), the gate sees the
   * plain command. Used for the plan dispatch, whose COMPLEX decision would otherwise owe an advisor consult (an older,
   * separate hold) and make every refusal below the advisor's rather than the streak's.
   */
  b.dispatch = async (args, { dry = false } = {}) => {
    const run = cli(['dispatch', ...args, '--harness', 'claude', '--json', ...(dry ? ['--dry-run'] : []), '--project', root]);
    await shell(`llm-orchestrator dispatch ${args.map(quote).join(' ')}`);
    assert.equal(run.status, 0, `dispatch ${args.join(' ')}: ${run.stderr}`);
    const brief = JSON.parse(run.stdout);
    const role = args[args.indexOf('--role') + 1].replace(/^llm-orchestrator:/, '');
    if (dry) delete printed[role];
    else printed[role] = brief.dispatch.agent_model;
    return brief;
  };
  b.command = async (args) => {
    const run = cli(args);
    await shell(`llm-orchestrator ${args.map(quote).join(' ')}`);
    return run;
  };
  /** An Agent call for `role` on the model its last dispatch printed. */
  b.start = async (role, { prompt = `Read ${file} first, then do the work.` } = {}) => {
    await shell('llm-orchestrator budget spend --tier S --area none');
    return tool('Agent', { subagent_type: ROLE(role), description: `${role} shard`, prompt, ...(printed[role] ? { model: printed[role] } : {}) });
  };
  /** The subagent the harness started for that call. */
  b.started = async (role) => {
    const agent = { agent_id: `${role}-${(agents += 1)}`, agent_type: ROLE(role) };
    await send('SubagentStart', agent);
    return agent;
  };
  b.verdict = async (verdict) => {
    // A BLOCK carries its findings; an APPROVE found nothing (one with findings is refused).
    const run = await b.command(['review', 'record', '--verdict', verdict, ...(verdict === 'BLOCK' ? ['--findings', '2'] : [])]);
    assert.equal(run.status, 0, `review record --verdict ${verdict}: ${run.stderr}`);
  };
  /** The user answers a question: what a waiver needs first. */
  b.answer = async () => {
    await tool('AskUserQuestion', ASKED, { tool_use_id: 'q-1' });
    await send('PostToolUse', { tool_name: 'AskUserQuestion', tool_input: ASKED, tool_response: { ...ASKED, answers: { [QUESTION]: 'Yes' } }, tool_use_id: 'q-1' });
  };
  b.history = async () => {
    const text = await readFile(join(root, '.orchestrator-run', 'history.jsonl'), 'utf8').catch(() => '');
    return text.trim().split('\n').filter(Boolean).map((line) => JSON.parse(line));
  };
  return b;
}

/**
 * A FEATURE run with `rounds` fix rounds, each built, reviewed and BLOCKed: the failing test first, the debugging skill
 * once, and before every later round the plan dispatch (no plan subagent) and a brief that names the class-level step.
 * A round that starts at an advisor level (streak 2, 4, 6: round 3, 5, 7) is preceded by an advisor consult, which the
 * streak needs there. Every start in it is allowed: round 2 starts at streak 1.
 */
async function blocked(t, rounds) {
  const b = await bench(t);
  await b.open();
  await b.dispatch(TDD);
  assert.equal(denied(await b.start('test-engineer')), null, 'setup: the test-engineer starts');
  await b.started('test-engineer');
  await b.tool('Skill', { skill: 'superpowers:systematic-debugging' });
  for (let round = 1; round <= rounds; round += 1) {
    if (round > 2 && round % 2 === 1) await advise(b);
    else if (round > 1) {
      // Off the advisor levels a plan subagent started after the last BLOCK releases the streak (streak 3 needs it).
      await b.dispatch(PLAN, { dry: true });
      if (round > 2) {
        assert.equal(denied(await b.start('orchestrator')), null, `setup: the plan subagent of round ${round} starts`);
        await b.started('orchestrator');
      }
    }
    await b.dispatch(IMPLEMENT);
    const prompt = `Read ${b.file} first, then do the work.${round > 1 ? CLASS_LEVEL : ''}`;
    assert.equal(denied(await b.start('backend-fixer', { prompt })), null, `setup: the implementer of round ${round} starts (streak ${round - 1})`);
    const fixer = await b.started('backend-fixer');
    await b.tool('Edit', { file_path: join(b.root, 'src', 'a.js'), old_string: 'a', new_string: 'b' }, fixer);
    await b.dispatch(REVIEW);
    assert.equal(denied(await b.start('code-reviewer')), null, `setup: the reviewer of round ${round} starts`);
    const reviewer = await b.started('code-reviewer');
    await b.shell('npm test', reviewer);
    await b.verdict('BLOCK');
  }
  return b;
}

/** The next implementer round at the current streak: the plan dispatch, the implementer dispatch and the start. */
async function nextRound(b) {
  await b.dispatch(PLAN, { dry: true });
  await b.dispatch(IMPLEMENT);
  return b.start('backend-fixer', { prompt: `Read ${b.file} first, then do the work.${CLASS_LEVEL}` });
}

/** An advisor consult after the last BLOCK: the advisor dispatch, `strategy consider`, and the advisor's start. */
async function advise(b) {
  await b.dispatch(ADVISOR);
  await b.command(['strategy', 'consider', '--task-type', 'FEATURE', '--phase', 'plan', '--none', '--reason', 'no card covers a repeated review BLOCK on this feature', '--memory-checked']);
  assert.equal(denied(await b.start('advisor')), null, 'the advisor starts');
  await b.started('advisor');
}

// ------------------------------------------------------------------ (c) the gate
test('E1c: at two consecutive BLOCKs the next implementer start is refused with review_streak, naming the advisor, the plan role and strategy consider', async (t) => {
  const b = await blocked(t, 2);
  const reason = denied(await nextRound(b));
  assert.ok(reason, 'the implementer after two consecutive BLOCKs must be refused');
  assert.match(reason, STREAK, 'the refusal is the review_streak one');
  assert.match(reason, /advisor/, 'it names the advisor start');
  assert.match(reason, /orchestrator|\bPlan\b/, 'it names the plan role start');
  assert.match(reason, /strategy consider/, 'it names the strategy consider step');
});

test('E1c control: at one BLOCK the next implementer starts (streak 1 is no escalation)', async (t) => {
  // blocked(t, 1) then the round-2 start: what blocked(t, 2) asserts in its second round, said on its own.
  const b = await blocked(t, 1);
  assert.equal(denied(await nextRound(b)), null);
});

// Invariant (1.12.31): at the advisor levels (streak 2, 4, 6) a plan subagent alone does not release the streak; an advisor
// that started after the last BLOCK does. A user waiver releases it at every level (below).
for (const level of [2, 4, 6]) {
  (level === 2 ? test : fullTest)(`E1c: at streak ${level} a plan subagent that started after the last BLOCK does not release it; an advisor does`, async (t) => {
    const b = await blocked(t, level);
    assert.match(denied(await nextRound(b)) ?? '', STREAK, `baseline: held at streak ${level}`);
    await b.dispatch(PLAN, { dry: true });
    assert.equal(denied(await b.start('orchestrator')), null, 'the plan subagent starts (it is not an implementer)');
    await b.started('orchestrator');
    await b.dispatch(IMPLEMENT);
    const held = denied(await b.start('backend-fixer', { prompt: `Read ${b.file} first.${CLASS_LEVEL}` }));
    assert.match(held ?? '', STREAK, 'the plan subagent alone releases nothing at this level');
    assert.match(held ?? '', /advisor/, 'the refusal names the advisor');
    assert.match(held ?? '', /a plan subagent alone does not release/, 'the refusal says a plan subagent alone does not release');
    await advise(b);
    await b.dispatch(IMPLEMENT);
    assert.equal(denied(await b.start('backend-fixer', { prompt: `Read ${b.file} first.${CLASS_LEVEL}` })), null, 'the implementer after the advisor');
  });
}

fullTest('E1c control: at streak 3 (not an advisor level) a plan subagent that started after the last BLOCK releases it', async (t) => {
  const b = await blocked(t, 3);
  assert.match(denied(await nextRound(b)) ?? '', STREAK, 'baseline: held at streak 3');
  await b.dispatch(PLAN, { dry: true });
  assert.equal(denied(await b.start('orchestrator')), null, 'the plan subagent starts');
  await b.started('orchestrator');
  await b.dispatch(IMPLEMENT);
  assert.equal(denied(await b.start('backend-fixer', { prompt: `Read ${b.file} first.${CLASS_LEVEL}` })), null, 'the implementer after the plan subagent');
});

fullTest('E1c: at streak 6 the user waiver releases the hold, after an answered question', async (t) => {
  const b = await blocked(t, 6);
  assert.match(denied(await nextRound(b)) ?? '', STREAK, 'baseline: held at streak 6');
  await b.answer();
  assert.equal(denied(await b.shell('llm-orchestrator tools skip review_streak --reason "the user wants one more round as is"')), null, 'the waiver after the answer');
  const skip = b.cli(['tools', 'skip', 'review_streak', '--reason', 'the user wants one more round as is', '--project', b.root]);
  assert.equal(skip.status, 0, `the waiver is recorded: ${skip.stderr}`);
  await b.dispatch(IMPLEMENT);
  assert.equal(denied(await b.start('backend-fixer', { prompt: `Read ${b.file} first.${CLASS_LEVEL}` })), null, 'the implementer after the waiver');
});

fullTest('E1c: an advisor subagent that started after the last BLOCK releases it', async (t) => {
  const b = await blocked(t, 2);
  assert.match(denied(await nextRound(b)) ?? '', STREAK, 'baseline: held at streak 2');
  await b.dispatch(ADVISOR);
  // E3: the advisor start waits for the memory/strategy-card decision; "continue the advisor call" is recorded here.
  await b.command(['strategy', 'consider', '--task-type', 'FEATURE', '--phase', 'plan', '--none', '--reason', 'no card covers a repeated review BLOCK on this feature', '--memory-checked']);
  assert.equal(denied(await b.start('advisor')), null, 'the advisor starts');
  await b.started('advisor');
  await b.dispatch(IMPLEMENT);
  assert.equal(denied(await b.start('backend-fixer', { prompt: `Read ${b.file} first.${CLASS_LEVEL}` })), null, 'the implementer after the advisor');
});

test('E1c: a dispatch alone releases nothing (an advisor or plan dispatch with no subagent start)', async (t) => {
  const b = await blocked(t, 2);
  await b.dispatch(ADVISOR, { dry: true });
  await b.dispatch(PLAN, { dry: true });
  await b.dispatch(IMPLEMENT);
  const reason = denied(await b.start('backend-fixer', { prompt: `Read ${b.file} first.${CLASS_LEVEL}` }));
  assert.ok(reason, 'two dispatches and no start: still held');
  assert.match(reason, STREAK);
});

test('E1c: a plan subagent that started before the last BLOCK does not release it', async (t) => {
  const b = await blocked(t, 1);
  await b.dispatch(PLAN, { dry: true });
  assert.equal(denied(await b.start('orchestrator')), null, 'setup: a plan subagent in round 2');
  await b.started('orchestrator');
  await b.dispatch(IMPLEMENT);
  assert.equal(denied(await b.start('backend-fixer', { prompt: `Read ${b.file} first.${CLASS_LEVEL}` })), null, 'setup: round 2 at streak 1');
  const fixer = await b.started('backend-fixer');
  await b.tool('Edit', { file_path: join(b.root, 'src', 'a.js'), old_string: 'b', new_string: 'c' }, fixer);
  await b.dispatch(REVIEW);
  await b.start('code-reviewer');
  await b.shell('npm test', await b.started('code-reviewer'));
  await b.verdict('BLOCK');
  assert.match(denied(await nextRound(b)) ?? '', STREAK, 'the plan subagent was before the second BLOCK');
});

test('E1c: the user waives it with tools skip review_streak, after an answered question', async (t) => {
  assert.ok(skippableIds().includes('review_streak'), `"review_streak" is a skippable check: ${skippableIds().join(', ')}`);
  const b = await blocked(t, 2);
  assert.match(denied(await nextRound(b)) ?? '', STREAK, 'baseline: held at streak 2');
  assert.match(denied(await b.shell('llm-orchestrator tools skip review_streak --reason "no"')) ?? '', /question/i, 'the waiver before any question');
  await b.answer();
  assert.equal(denied(await b.shell('llm-orchestrator tools skip review_streak --reason "the user wants one more round as is"')), null, 'the waiver after the answer');
  const skip = b.cli(['tools', 'skip', 'review_streak', '--reason', 'the user wants one more round as is', '--project', b.root]);
  assert.equal(skip.status, 0, skip.stderr);
  await b.dispatch(IMPLEMENT);
  assert.equal(denied(await b.start('backend-fixer', { prompt: `Read ${b.file} first.${CLASS_LEVEL}` })), null, 'the implementer after the waiver');
});

test('E1c control: a test-engineer start at streak 2 is not held by the review streak', async (t) => {
  const b = await blocked(t, 2);
  await b.dispatch(TDD);
  const reason = denied(await b.start('test-engineer'));
  assert.doesNotMatch(reason ?? '', STREAK, `a test-engineer is not refused for the streak: ${reason}`);
});

fullTest('E1c control: an APPROVE that counts after two BLOCKs resets the streak, so a --reopen implementer is not held by it; one that does not count keeps it', async (t) => {
  // Counted: the advisor releases the round, the fix is made, a new reviewer starts after it, then the APPROVE.
  const b = await blocked(t, 2);
  await advise(b);
  await b.dispatch(IMPLEMENT);
  assert.equal(denied(await b.start('backend-fixer', { prompt: `Read ${b.file} first.${CLASS_LEVEL}` })), null, 'setup: the fix round starts');
  const fixer = await b.started('backend-fixer');
  await b.tool('Edit', { file_path: join(b.root, 'src', 'a.js'), old_string: 'b', new_string: 'c' }, fixer);
  await b.dispatch(REVIEW);
  assert.equal(denied(await b.start('code-reviewer')), null, 'setup: a reviewer after the fix');
  await b.shell('npm test', await b.started('code-reviewer'));
  await b.verdict('APPROVE');
  await b.dispatch(PLAN, { dry: true });
  await b.dispatch([...IMPLEMENT, '--reopen', 'the reviewer found the empty value case after approving']);
  const reason = denied(await b.start('backend-fixer', { prompt: `Read ${b.file} first.${CLASS_LEVEL}` }));
  assert.doesNotMatch(reason ?? '', STREAK, `the streak is 0 after an APPROVE that counted: ${reason}`);

  // Not counted (no fix after the last BLOCK): the APPROVE clears no streak, and --reopen reopens nothing.
  const u = await blocked(t, 2);
  await u.verdict('APPROVE');
  await u.dispatch(PLAN, { dry: true });
  await u.dispatch([...IMPLEMENT, '--reopen', 'one more case']);
  assert.match(denied(await u.start('backend-fixer', { prompt: `Read ${u.file} first.${CLASS_LEVEL}` })) ?? '', STREAK, 'held at streak 2');
});

// ------------------------------------------------------------------ (d) streak 4: the user decides
test('E1d: at four consecutive BLOCKs the refusal says to ask the user through the question tool: redesign, descope or continue', async (t) => {
  const b = await blocked(t, 2);
  await b.verdict('BLOCK');
  await b.verdict('BLOCK');
  const reason = denied(await nextRound(b));
  assert.ok(reason, 'held at streak 4');
  assert.match(reason, STREAK);
  assert.match(reason, /question tool/i, 'the decision goes to the user');
  for (const option of [/redesign/i, /descope/i, /continue/i]) assert.match(reason, option, `it names the option ${option}`);
});

test('E1d control: at streak 2 the refusal does not hand the decision to the user yet', async (t) => {
  const b = await blocked(t, 2);
  const reason = denied(await nextRound(b)) ?? '';
  assert.match(reason, STREAK, 'baseline: held at streak 2');
  assert.doesNotMatch(reason, /descope/i, 'redesign / descope / continue is for streak 4');
});

// ------------------------------------------------------------------ (e) the counter in the history
test('E1e: the closed run records review_streak (its largest streak) and the row validates against the flow-ledger schema', async (t) => {
  const ledger = JSON.parse(await readFile(join(REPO, 'schemas', 'flow-ledger.schema.json'), 'utf8'));
  const property = ledger.$defs.historyLine.properties.review_streak;
  assert.ok(property, 'historyLine declares review_streak');
  assert.equal(property.type, 'integer');
  const b = await blocked(t, 2);
  // The only path from a BLOCK to done is a fix, then a new review: the advisor releases the streak, the implementer
  // changes the code, a reviewer started after that change runs a check, and its APPROVE is recorded after it started.
  await advise(b);
  // The advisor's answer is written up as a card: the close owes one for a consulted advisor.
  const card = join(b.root, 'advisor-card.md');
  await writeFile(card, '## When\n- Two consecutive reviews BLOCK on the same predicate.\n\n## Steps\n- Re-analyse the predicate in one place.\n\n## Traps\n- A plan subagent alone is not a re-analysis.\n\n## Verify\n- The next review passes.\n');
  assert.equal((await b.command(['strategy', 'add', '--task-type', 'FEATURE', '--phase', 'plan', '--tags', 'review-loop,escalation', '--new-tags', '--title', 'Re-analyse a repeated review BLOCK before the next fix', '--file', card])).status, 0, 'strategy add');
  await b.dispatch(IMPLEMENT);
  assert.equal(denied(await b.start('backend-fixer', { prompt: `Read ${b.file} first.${CLASS_LEVEL}` })), null, 'the fix round starts');
  const fixer = await b.started('backend-fixer');
  await b.tool('Edit', { file_path: join(b.root, 'src', 'a.js'), old_string: 'b', new_string: 'c' }, fixer);
  await b.dispatch(REVIEW);
  assert.equal(denied(await b.start('code-reviewer')), null, 'the new reviewer starts');
  await b.shell('npm test', await b.started('code-reviewer'));
  await b.verdict('APPROVE');
  // The longer run is owed the verification skill before its close too.
  await b.tool('Skill', { skill: 'superpowers:verification-before-completion' });
  // The definition of done (1.12.23): the change's impact map. The APPROVE found nothing, so no finding is owed on the list.
  for (const args of [['impact', 'none', '--reason', 'one surface']]) {
    assert.equal((await b.command(args)).status, 0, args.join(' '));
  }
  assert.equal(denied(await b.shell('llm-orchestrator run close')), null, 'the run closes');
  const rows = await b.history();
  assert.equal(rows.length, 1, `one closed run: ${JSON.stringify(rows)}`);
  assert.equal(rows[0].review_streak, 2, `the largest streak of the run was 2: ${JSON.stringify(rows[0])}`);
  assert.deepEqual(validate({ ...ledger.$defs.historyLine, $defs: ledger.$defs }, rows[0]), []);
});

// ------------------------------------------------------------------ (a) the dispatch: step-ups and the escalation line
/** A temp project with an open FEATURE run and the given verdicts recorded through the CLI. */
async function verdicts(t, list, { type = 'FEATURE' } = {}) {
  const f = await fixture(t);
  const cli = (args) => f.run('llm-orchestrator.mjs', [...args, '--project', f.project]);
  assert.equal(f.run('llm-orchestrator.mjs', ['run', 'start', '--type', type, '--shards', '2']).status, 0, 'setup: run start');
  for (const verdict of list) assert.equal(cli(['review', 'record', '--verdict', verdict]).status, 0, `setup: ${verdict}`);
  f.cli = cli;
  f.brief = (args) => {
    const run = f.dispatch([...args, '--score-margin', 'off'], { json: true });
    assert.equal(run.status, 0, run.stderr);
    return JSON.parse(run.stdout).dispatch;
  };
  f.text = (args) => {
    const run = f.dispatch([...args, '--score-margin', 'off']);
    assert.equal(run.status, 0, run.stderr);
    return run.stdout;
  };
  return f;
}
const escalation = (text) => linesWith(text, /^escalation:/);
const seat = (d) => `${d.tier} ${d.thinking_level}`;

test('E1a: at streak 2 a FEATURE backend-fixer is routed one tier up (S T2 -> X T2), and the brief says escalation with the streak, the seat and the checklist', async (t) => {
  const before = await verdicts(t, []);
  assert.equal(seat(before.brief(IMPLEMENT)), 'S T2', 'baseline: S T2 at streak 0');
  const f = await verdicts(t, ['BLOCK', 'BLOCK']);
  const d = f.brief(IMPLEMENT);
  assert.equal(seat(d), 'X T2', 'one tier up, the same thinking');
  assert.equal(d.agent_model, 'opus');
  const lines = escalation(f.text(IMPLEMENT));
  assert.ok(lines.length >= 1, 'an escalation: line');
  const said = lines.join('\n');
  assert.match(said, /\b2\b/, 'it names the streak');
  assert.match(said, /streak|consecutive/i);
  assert.match(said, /X T2/, 'it names the step-up seat');
  assert.match(said, /checklist/i, 'it names the pre-review checklist');
});

test('E1a control: at streak 1 nothing steps up and no escalation line is printed', async (t) => {
  const f = await verdicts(t, ['BLOCK']);
  assert.equal(seat(f.brief(IMPLEMENT)), 'S T2');
  assert.deepEqual(escalation(f.text(IMPLEMENT)), []);
});

test('E1a control: only an APPROVE that counts resets the streak; without the review log an APPROVE after a BLOCK keeps it, and a --reopen dispatch resets it', async (t) => {
  // The CLI cannot read the gate's review log: an APPROVE after a BLOCK is undecided, so the streak stands (lib/review-state.mjs).
  const approved = await verdicts(t, ['BLOCK', 'BLOCK', 'APPROVE']);
  assert.equal(seat(approved.brief(IMPLEMENT)), 'X T2', 'an APPROVE that may not count keeps streak 2');
  assert.equal(approved.cli(['dispatch', ...IMPLEMENT, '--reopen', 'one more case after the approve', '--harness', 'claude']).status, 0, 'a recorded --reopen dispatch');
  assert.equal(seat(approved.brief(IMPLEMENT)), 'S T2', 'the recorded --reopen dispatch starts the streak at 0');
  assert.deepEqual(escalation(approved.text(IMPLEMENT)), []);
  const again = await verdicts(t, ['APPROVE', 'BLOCK']);
  assert.equal(seat(again.brief(IMPLEMENT)), 'S T2', 'one BLOCK after an APPROVE that counted is streak 1');
  assert.deepEqual(escalation(again.text(IMPLEMENT)), []);
});

test('E1a control: a new run starts at streak 0', async (t) => {
  const f = await verdicts(t, ['BLOCK', 'BLOCK']);
  assert.equal(f.run('llm-orchestrator.mjs', ['run', 'close']).status, 0, 'setup: the run closes');
  assert.equal(f.run('llm-orchestrator.mjs', ['run', 'start', '--type', 'FEATURE', '--shards', '2']).status, 0, 'setup: a new run');
  assert.equal(seat(f.brief(IMPLEMENT)), 'S T2');
  assert.deepEqual(escalation(f.text(IMPLEMENT)), []);
});

test('E1a: every implementer role on FEATURE, BUG_FIX and REFACTOR is raised one tier at streak 2', async (t) => {
  const cases = [
    { type: 'FEATURE', args: ['--task-type', 'FEATURE', '--phase', 'implementation', '--role', ROLE('frontend-fixer'), '--area', 'none'], from: 'S T2', to: 'X T2' },
    { type: 'FEATURE', args: ['--task-type', 'FEATURE', '--phase', 'implementation', '--role', ROLE('general'), '--area', 'none'], from: 'S T2', to: 'X T2' },
    { type: 'BUG_FIX', args: ['--task-type', 'BUG_FIX', '--phase', 'fix', '--role', ROLE('backend-fixer'), '--area', 'none'], from: 'S T2', to: 'X T2' },
    { type: 'REFACTOR', args: ['--task-type', 'REFACTOR', '--phase', 'implementation', '--role', ROLE('code-simplifier'), '--area', 'none'], from: 'W T1', to: 'S T1' },
  ];
  for (const { type, args, from, to } of cases) {
    const before = await verdicts(t, [], { type });
    assert.equal(seat(before.brief(args)), from, `baseline ${args.join(' ')}`);
    const f = await verdicts(t, ['BLOCK', 'BLOCK'], { type });
    assert.equal(seat(f.brief(args)), to, `${args.join(' ')} at streak 2`);
    assert.ok(escalation(f.text(args)).length >= 1, `an escalation: line for ${args.join(' ')}`);
  }
});

test('E1a: an implementer already on X raises thinking one level instead, and is never raised to tier F', async (t) => {
  const critical = [...IMPLEMENT, '--complexity', 'CRITICAL'];
  const before = await verdicts(t, []);
  assert.equal(seat(before.brief(critical)), 'X T3', 'baseline: a CRITICAL implementation is X T3');
  const f = await verdicts(t, ['BLOCK', 'BLOCK']);
  const d = f.brief(critical);
  assert.notEqual(d.tier, 'F', 'the escalation never seats the fixer on the frontier tier');
  assert.equal(seat(d), 'X T4', 'no higher tier below F: one thinking level more');
  assert.equal(d.agent_model, 'opus');
});

test('E1a: a test-engineer keeps its tier and takes one thinking level more at streak 2', async (t) => {
  const before = await verdicts(t, []);
  assert.equal(seat(before.brief(TDD)), 'S T2', 'baseline');
  const f = await verdicts(t, ['BLOCK', 'BLOCK']);
  assert.equal(seat(f.brief(TDD)), 'S T3');
  assert.ok(escalation(f.text(TDD)).length >= 1, 'an escalation: line');
});

test('E1a control: the reviewer seat is neither raised nor lowered by the streak', async (t) => {
  const before = await verdicts(t, []);
  const base = before.brief(REVIEW);
  const f = await verdicts(t, ['BLOCK', 'BLOCK']);
  assert.equal(seat(f.brief(REVIEW)), seat(base), 'the same seat as at streak 0');
  // Pinned so the control above cannot pass by both sides moving: the streak-0 review seat of this class.
  assert.equal(seat(base), 'S T3');
});

// ------------------------------------------------------------------ (b) the review brief at streak >= 2
test('E1b: at streak 2 a review brief carries the BLOCK criteria, all findings in one pass, and asks for the invariant sentence', async (t) => {
  const f = await verdicts(t, ['BLOCK', 'BLOCK']);
  for (const phase of ['review', 're_review']) {
    const text = f.text(['--task-type', 'FEATURE', '--phase', phase, '--role', ROLE('code-reviewer'), '--area', 'none']);
    assert.ok(text.includes(BLOCK_CRITERIA), `${phase}: the BLOCK criteria, verbatim:\n${text}`);
    assert.match(text, ONE_PASS, `${phase}: all findings in one pass`);
    assert.equal(linesWith(text, /invariant/i, /sentence/i).length >= 1, true, `${phase}: a line asks for the invariant in one sentence`);
  }
});

test('E1b control: at streak 0 the review brief stays as it is (no BLOCK criteria, no one-pass line)', async (t) => {
  const f = await verdicts(t, []);
  for (const phase of ['review', 're_review']) {
    const text = f.text(['--task-type', 'FEATURE', '--phase', phase, '--role', ROLE('code-reviewer'), '--area', 'none']);
    assert.equal(text.includes(BLOCK_CRITERIA), false, `${phase}: no BLOCK criteria at streak 0`);
    assert.doesNotMatch(text, ONE_PASS, phase);
    assert.deepEqual(escalation(text), [], phase);
  }
});

// ------------------------------------------------------------------ the release and the round name the BLOCK they answer
// Invariant: a waiver, a re-analysis and a fix round belong to the BLOCK that stood when they were given, whatever the clock
// says: one that goes back (or was ahead) neither keeps the hold for good nor carries a release over to a later BLOCK.

const HOUR = 3_600_000;
/** Moves the last recorded verdict by `by` ms, as a clock that is wrong leaves it. */
async function redate(b, by) {
  const path = join(b.root, '.orchestrator-run', 'decisions.jsonl');
  const lines = (await readFile(path, 'utf8')).trim().split('\n');
  const at = lines.findLastIndex((line) => JSON.parse(line).kind === 'verdict');
  const entry = JSON.parse(lines[at]);
  lines[at] = JSON.stringify({ ...entry, at: entry.at + by });
  await writeFile(path, `${lines.join('\n')}\n`);
}
const SKIP = 'llm-orchestrator tools skip review_streak --reason "the user wants one more round as is"';
const builds = async (b, prompt = CLASS_LEVEL) => {
  await b.dispatch(IMPLEMENT);
  return denied(await b.start('backend-fixer', { prompt: `Read ${b.file} first.${prompt}` }));
};

test('a BLOCK dated ahead of the clock: the advisor started after it releases the streak', async (t) => {
  const b = await blocked(t, 2);
  await redate(b, HOUR);
  assert.match(await builds(b) ?? '', STREAK);
  await advise(b);
  assert.equal(await builds(b), null);
});

test('a BLOCK dated ahead of the clock: the waiver after an answered question releases the streak, until the next BLOCK', async (t) => {
  const b = await blocked(t, 2);
  await redate(b, HOUR);
  await b.answer();
  assert.equal(denied(await b.shell(SKIP)), null);
  assert.doesNotMatch(await builds(b) ?? '', STREAK);
  await b.verdict('BLOCK');
  await redate(b, -HOUR);
  assert.match(await builds(b) ?? '', STREAK, 'the next BLOCK, dated before the waiver, ends it');
});

test('an advisor started before a BLOCK that is dated before that start releases nothing', async (t) => {
  const b = await blocked(t, 1);
  await advise(b);
  await b.verdict('BLOCK');
  await b.dispatch(REVIEW);
  assert.equal(denied(await b.start('code-reviewer')), null);
  await b.started('code-reviewer');
  await b.verdict('BLOCK');
  await redate(b, -HOUR);
  assert.match(await builds(b) ?? '', STREAK);
});

test('the state keeps which BLOCK a re-analysis and a fix round answer, in the form of its schema', async (t) => {
  const b = await blocked(t, 2);
  await advise(b);
  const path = join(b.root, '.orchestrator-run', 'sessions', 's1.json');
  const kept = JSON.parse(await readFile(path, 'utf8')).run;
  assert.equal(kept.advisor_started_for.length, 2);
  assert.deepEqual(kept.replanned_for, kept.advisor_started_for);
  assert.match(kept.implementer_for, /^\d+:BLOCK:1$/, 'round 2 fixed the first BLOCK');
  const { $defs } = JSON.parse(await readFile(new URL('../schemas/flow-ledger.schema.json', import.meta.url), 'utf8'));
  assert.deepEqual(validate($defs.run, kept), []);
});

test('a BLOCK dated ahead of the clock: its fix round is taken once', async (t) => {
  const b = await blocked(t, 1);
  await redate(b, HOUR);
  assert.equal(await builds(b, ''), null, 'the first round after the BLOCK');
  await b.dispatch(REVIEW);
  assert.equal(denied(await b.start('code-reviewer')), null);
  await b.started('code-reviewer');
  assert.match(await builds(b, '') ?? 'the start passed', /loop_breaker/);
});
