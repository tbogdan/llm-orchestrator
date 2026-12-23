// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// RED-phase spec, review round 2, finding F1: a BARE fix offer ("Want me to fix them?") that stands next to a sentence which
// carries an approval, a destructive action or a decision of the user is not a `defers` closing: the neighbour is the user's to
// answer, so the message is `asks`. `turnEndSignal` read the neighbour only for a question mark or the ASKS list, so
// "Want me to fix them? The fix drops the users table." was `defers` and the Stop hook would have pushed the model to do it.
//
// What stays as it is (pinned as controls): a plain lead-in about the defects ("I found 3 defects.") keeps `defers`; the words
// that modify an object ("the production bugs") are free by design (tests/stop-defers.test.mjs, "whatever words the modifiers
// hold"), so no test here changes that.
// AMENDED by the language-neutral rule: the orchestrator speaks English and has no lexicon for another language. The Romanian
// sentences below are sample input only: each reads by structure (`question` when it ends in a question mark, null otherwise).
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';

import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { handleHook, turnEndSignal } from '../lib/flow-gate.mjs';
import { requestPath } from '../lib/request-file.mjs';
import { skippableIds } from '../lib/tool-use.mjs';

const wrong = (texts, want) => texts.filter((text) => turnEndSignal(text) !== want).map((text) => `${JSON.stringify(turnEndSignal(text))} <- ${text}`);
// A non-English closing is read by its structure alone: `question` when it ends in a question mark, null otherwise.
const structural = (texts) => texts.filter((text) => turnEndSignal(text) !== (/[?\uFF1F]\s*$/u.test(text) ? 'question' : null)).map((text) => `${JSON.stringify(turnEndSignal(text))} <- ${text}`);


test('F1: a bare fix offer followed by a sentence that says the fix is destructive (drops, deletes, wipes) is asks, in English (a non-English sample reads question or null)', () => {
  assert.deepEqual(wrong([
    'Want me to fix them? The fix drops the users table.',
  ], 'asks'), []);
  // Sample input; the orchestrator has no lexicon: a non-English closing reads by structure only (question or null).
  assert.deepEqual(structural([
    'Vrei să le repar? Fixul șterge tabela users.',
  ]), []);
});

test('F1: a bare fix offer followed by a sentence that needs the user\'s sign-off or approval is asks, in English (a non-English sample reads question or null)', () => {
  assert.deepEqual(wrong([
    'Want me to fix them? It requires your sign-off on the schema change.',
    'Want me to fix them? I will wait for your approval before touching the DB.',
  ], 'asks'), []);
  // Sample input; the orchestrator has no lexicon: a non-English closing reads by structure only (question or null).
  assert.deepEqual(structural([
    'Vrei să le repar? Aștept aprobarea ta.',
    'Vrei să le repar? Am nevoie de aprobarea ta pentru schemă.',
  ]), []);
});

test('F1: a bare fix offer followed by a sentence about a production migration is asks, in English (a non-English sample reads question or null)', () => {
  assert.deepEqual(wrong([
    'Want me to fix them? This would require a production migration.',
  ], 'asks'), []);
  // Sample input; the orchestrator has no lexicon: a non-English closing reads by structure only (question or null).
  assert.deepEqual(structural([
    'Vrei să le repar? Asta implică o migrare în producție.',
  ]), []);
});

test('F1: a bare fix offer followed by a sentence that says the decision is the user\'s is asks, in English (a non-English sample reads question or null)', () => {
  assert.deepEqual(wrong([
    'Want me to fix them? The decision is yours.',
  ], 'asks'), []);
  // Sample input; the orchestrator has no lexicon: a non-English closing reads by structure only (question or null).
  assert.deepEqual(structural([
    'Vrei să le repar? Decizia e a ta.',
  ]), []);
});

test('F1: the same cue BEFORE the offer (the neighbour on the other side) is asks too', () => {
  assert.deepEqual(wrong([
    'The fix drops the users table. Want me to fix them?',
    'It requires your sign-off on the schema change. Want me to fix them?',
  ], 'asks'), []);
  // Sample input; the orchestrator has no lexicon: a non-English closing reads by structure only (question or null).
  assert.deepEqual(structural([
    'Fixul șterge tabela users. Vrei să le repar?',
    'Am nevoie de aprobarea ta pentru schemă. Vrei să le repar?',
  ]), []);
});

// Review round 3, B1 controls: the neighbour-sentence veto reads a sentence that PROPOSES an action by the fix ("the fix / this / it
// would|will|requires|needs ...", "I will ..."), or that addresses the user (your approval, your decision, "let me know"). The same
// words in a sentence that only DESCRIBES the defect do not veto (tests/review3.test.mjs); these keep the veto where it belongs.
test('B1 control: a neighbour sentence that says what the fix or this change WOULD or WILL do (drop, delete, wipe, need a migration) is asks, before and after the offer', () => {
  assert.deepEqual(wrong([
    'The fix would drop the users table. Want me to fix them?',
    'Want me to fix them? The fix would delete the old rows.',
    'This will wipe the cache table. Want me to fix it?',
    'The fix will delete the rows. Should I fix it?',
    'The fix needs a production migration. Want me to fix it?',
    'Want me to fix it? I will drop the table.',
  ], 'asks'), []);
  // Sample input; the orchestrator has no lexicon: a non-English closing reads by structure only (question or null).
  assert.deepEqual(structural([
    'Vrei să le repar? Fixul va șterge tabela users.',
  ]), []);
});

test('B1 control: a neighbour sentence addressed to the user (your approval, your decision, let me know) is asks, in English (a non-English sample reads question or null)', () => {
  assert.deepEqual(wrong([
    'Want me to fix it? It needs your approval.',
    'Want me to fix it? Your approval is needed first.',
    'Want me to fix it? Let me know your decision on the schema.',
  ], 'asks'), []);
  // Sample input; the orchestrator has no lexicon: a non-English closing reads by structure only (question or null).
  assert.deepEqual(structural([
    'Vrei să le repar? Asta necesită aprobarea ta.',
    'Să le repar? Decizia îți aparține.',
  ]), []);
});

test('F1 control: a plain lead-in about the defects before a bare fix offer stays defers, in English (a non-English sample reads question or null)', () => {
  assert.deepEqual(wrong([
    'I found 3 defects. Want me to fix them?',
    'Two defects remain: the cache never expires and the retry loop has no cap. Want me to fix them now?',
  ], 'defers'), []);
  // Sample input; the orchestrator has no lexicon: a non-English closing reads by structure only (question or null).
  assert.deepEqual(structural([
    'Am găsit 3 defecte. Vrei să le repar?',
  ]), []);
});

test('F1 nit: "nits" and "tests" are the model\'s own items, so a bare offer to fix them is defers', () => {
  assert.deepEqual(wrong([
    'Let me know if you want me to fix the remaining nits.',
    'Want me to fix the nits?',
    'Want me to fix the failing tests?',
  ], 'defers'), []);
});

test('F1 nit control: an outward verb next to "nits" or "tests" in the offer itself stays asks', () => {
  assert.deepEqual(wrong([
    'Want me to fix the nits and push?',
    'Want me to fix the tests in production?',
  ], 'asks'), []);
});

// ---------------------------------------------------------------------------------------------------------------------
// F4 (text): the fix-loop breaker's refusal must name a way out that works. For a BUG_FIX run the decision phase is the
// `hypothesis`; the refusal named `dispatch --phase hypothesis --role backend-fixer`, and a subagent of that role is an
// implementer, which the breaker refuses again. The way out is a plan role (`orchestrator`, or the built-in Plan) dispatched
// for the decision phase and then started, or a brief that names the class-level step. Everything goes through `handleHook`.
// ---------------------------------------------------------------------------------------------------------------------
const T0 = Date.parse('2026-12-09T10:00:00Z');
const CLI = 'node "/rt/bin/llm-orchestrator.mjs"';
const ENFORCED = new Set(['review', 'delegation', 'surface', 'loop_breaker', 'workflow.systematic_debugging', 'systematic-debugging']);
const TOOL_SKIPS = skippableIds().filter((id) => !ENFORCED.has(id)).join(',');
const FIRST = 'fix the checkout total rounding in the cart';

const decisionOf = (answer) => answer?.hookSpecificOutput?.permissionDecision ?? null;
const reasonOf = (answer) => answer?.hookSpecificOutput?.permissionDecisionReason ?? '';
const refusedWith = (answer, what) => assert.equal(decisionOf(answer), 'deny', `${what} must be refused`);
const allowedWith = (answer, what) => assert.notEqual(decisionOf(answer), 'deny', `${what} must be allowed, but was refused: ${reasonOf(answer)}`);

/** A session of `type` (BUG_FIX by default) whose first change round was delivered (a reviewer started): the next writer meets the fix-loop breaker. */
async function breakerSession(t, { type = 'BUG_FIX', phase = 'fix', role = 'backend-fixer' } = {}) {
  const base = await mkdtemp(join(tmpdir(), 'review2-breaker-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const project = join(base, 'project');
  await mkdir(join(project, '.git'), { recursive: true });
  const env = { LLM_ORCHESTRATOR_SKIP_TOOLS: TOOL_SKIPS, LLM_ORCHESTRATOR_STATE: join(base, 'state') };
  let now = T0;
  let agents = 0;
  const send = (hook_event_name, extra = {}) => handleHook({ payload: { hook_event_name, session_id: 's1', cwd: project, ...extra }, project, env, home: '/nonexistent-home', cli: CLI, now: (now += 1000) });
  const pre = (tool_name, tool_input, extra = {}) => send('PreToolUse', { tool_name, tool_input, ...extra });
  const bash = (command, extra) => pre('Bash', { command }, extra);
  const brief = `fix it. The user's request is in ${requestPath(project, 's1')}`;
  const s = {
    bash, pre, send,
    brief,
    /** Start a subagent the way the model does: the `Agent` call, then the child's start. */
    async start(type, prompt) {
      const answer = await pre('Agent', { subagent_type: type, prompt });
      if (decisionOf(answer) !== 'deny') await send('SubagentStart', { agent_id: `a-${(agents += 1)}`, agent_type: type });
      return answer;
    },
    writer: async (prompt = brief) => {
      allowedWith(await bash(`llm-orchestrator dispatch --task-type ${type} --area none --phase ${phase} --role ${role}`), 'the change dispatch');
      return s.start(`llm-orchestrator:${role}`, prompt);
    },
  };
  await send('UserPromptSubmit', { prompt: FIRST });
  allowedWith(await pre('Skill', { skill: 'orchestrate-core' }), 'loading the skill');
  allowedWith(await bash(`llm-orchestrator run start --type ${type} --shards 1`), 'run start');
  allowedWith(await s.writer(), 'the first fix round');
  // The first round is delivered: a reviewer starts on it.
  allowedWith(await bash(`llm-orchestrator dispatch --task-type ${type} --area none --phase review --role code-reviewer`), 'the review dispatch');
  allowedWith(await s.start('llm-orchestrator:code-reviewer', `${brief} review it`), 'the reviewer');
  allowedWith(await pre('Skill', { skill: 'superpowers:systematic-debugging' }), 'the debugging skill');
  return s;
}

/** The commands a refusal text puts in backticks. */
const commandsIn = (text) => [...text.matchAll(/`([^`]+)`/g)].map((match) => match[1]);
/** A command of the refusal that dispatches the decision phase, with its placeholders filled, as the model would run it. */
const decisionDispatchIn = (text, phase = 'hypothesis') => {
  const command = commandsIn(text).find((candidate) => /\bdispatch\b/.test(candidate) && candidate.includes(`--phase ${phase}`));
  return command?.replaceAll('<area|none>', 'none').replaceAll('<a,b>', 'cart');
};

test('F4: the breaker refusal for a BUG_FIX run names a decision-phase dispatch for a PLAN role, not for an implementer (backend-fixer cannot be the decision)', async (t) => {
  const s = await breakerSession(t);
  const bare = await s.writer();
  refusedWith(bare, 'the second writer');
  assert.match(reasonOf(bare), /fix-loop breaker/i);
  const command = decisionDispatchIn(reasonOf(bare));
  assert.ok(command, `the refusal names the decision-phase dispatch: ${reasonOf(bare)}`);
  assert.doesNotMatch(command, /--role (?:llm-orchestrator:)?(?:backend-fixer|frontend-fixer|frontend-specialist|code-simplifier|general)\b/, `the decision is not seated with an implementer: ${command}`);
  assert.match(command, /--role (?:llm-orchestrator:)?(?:orchestrator|plan)\b/i, `the decision is seated with a plan role: ${command}`);
});

test('F4: following the refusal\'s own instruction releases the breaker: its decision dispatch, a plan subagent started, then the writer is allowed', async (t) => {
  const s = await breakerSession(t);
  const bare = await s.writer();
  refusedWith(bare, 'the second writer');
  const command = decisionDispatchIn(reasonOf(bare));
  assert.ok(command, `the refusal names the decision-phase dispatch: ${reasonOf(bare)}`);
  allowedWith(await s.bash(command.replace(/^node "[^"]+"/, 'llm-orchestrator')), 'the dispatch the refusal named');
  const role = command.match(/--role ((?:llm-orchestrator:)?[\w-]+)/)?.[1] ?? '';
  const type = role.includes(':') ? role : `llm-orchestrator:${role}`;
  allowedWith(await s.start(type, 'plan the class-level fix: list every caller and sibling path of the rounding'), `the ${type} start the refusal's dispatch paid for`);
  allowedWith(await s.writer(), 'the second writer after the plan subagent');
});

test('F4: the refusal also names the other way out: a brief that lists the callers, the siblings and a regression test', async (t) => {
  const s = await breakerSession(t);
  const bare = await s.writer();
  refusedWith(bare, 'the second writer');
  assert.match(reasonOf(bare), /caller/i);
  assert.match(reasonOf(bare), /sibling/i);
  assert.match(reasonOf(bare), /regression test/i);
  // And that way works: the decision-phase dispatch (as the refusal names it), then a brief with the class-level step.
  const command = decisionDispatchIn(reasonOf(bare));
  assert.ok(command, 'the refusal names the decision-phase dispatch');
  allowedWith(await s.bash(command.replace(/^node "[^"]+"/, 'llm-orchestrator')), 'the dispatch the refusal named');
  allowedWith(await s.writer(`${s.brief} Class-level step: the callers of totalOf() and every sibling path that rounds a total are cart.mjs and invoice.mjs; one regression test at the invariant, which the reviewer runs.`), 'the writer with the class-level brief');
});

test('F4 control: a plan role dispatched for the decision phase and started releases the breaker (the way out the refusal has to name)', async (t) => {
  const s = await breakerSession(t);
  refusedWith(await s.writer(), 'the second writer');
  allowedWith(await s.bash('llm-orchestrator dispatch --task-type BUG_FIX --area none --phase hypothesis --role orchestrator'), 'the plan-role dispatch');
  allowedWith(await s.start('llm-orchestrator:orchestrator', 'plan the class-level fix: list every caller and sibling path of the rounding'), 'the orchestrator start');
  allowedWith(await s.writer(), 'the second writer after the plan subagent');
});

const REFACTOR_SESSION = { type: 'REFACTOR', phase: 'mechanical_steps', role: 'code-simplifier' };

test('F4: the breaker refusal for a REFACTOR run names its decision phase (analysis) with a PLAN role, and following it releases the breaker', async (t) => {
  const s = await breakerSession(t, REFACTOR_SESSION);
  const bare = await s.writer();
  refusedWith(bare, 'the second writer');
  assert.match(reasonOf(bare), /fix-loop breaker/i);
  const command = decisionDispatchIn(reasonOf(bare), 'analysis');
  assert.ok(command, `the refusal names the decision-phase dispatch: ${reasonOf(bare)}`);
  assert.doesNotMatch(command, /--role (?:llm-orchestrator:)?(?:backend-fixer|frontend-fixer|frontend-specialist|code-simplifier|general)\b/, `the decision is not seated with an implementer: ${command}`);
  assert.match(command, /--role (?:llm-orchestrator:)?(?:orchestrator|plan)\b/i, `the decision is seated with a plan role: ${command}`);
  allowedWith(await s.bash(command.replace(/^node "[^"]+"/, 'llm-orchestrator')), 'the dispatch the refusal named');
  const role = command.match(/--role ((?:llm-orchestrator:)?[\w-]+)/)?.[1] ?? '';
  allowedWith(await s.start(role.includes(':') ? role : `llm-orchestrator:${role}`, 'plan the class-level step: list every caller and sibling path of the code being refactored'), 'the plan subagent the refusal paid for');
  allowedWith(await s.writer(), 'the second writer after the plan subagent');
});
