// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// Task 7: the fix-loop breaker and the acceptance check on the user's surface. Everything goes through `handleHook`
// and the real CLI. Interfaces these tests fix (see the report): the refusal text of the breaker says "fix-loop
// breaker", names `systematic-debugging` while it is not loaded and `dispatch --task-type BUG_FIX --phase hypothesis`
// while the decision phase is not dispatched; the refusal of `run close` for the surface says "surface" and names the
// surface the request named; `tools skip surface` is the waiver (an answered question first).
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { loadLearning } from '../lib/budget.mjs';
import { decideRouting, signalReasons } from '../lib/complexity.mjs';
import { handleHook, recordImplementation } from '../lib/flow-gate.mjs';
import { requestPath } from '../lib/request-file.mjs';
import { readSessionSignals } from '../lib/session-signals.mjs';
import { continuationStart, continuesClean, pendingFix, recordRound, sessionFailures, settledBy, steppedFor, topicId, topicKey } from '../lib/signals.mjs';
import { skippableIds } from '../lib/tool-use.mjs';
import { gateBench } from './fixtures/gate-bench.mjs';
import { LIFTED } from './fixtures/reviewed-run.mjs';

const CLI_FILE = fileURLToPath(new URL('../bin/llm-orchestrator.mjs', import.meta.url));
const T0 = Date.parse('2026-12-03T10:00:00Z');
const CLI = 'node "/rt/bin/llm-orchestrator.mjs"';
const HOME = '/nonexistent-home';
// Every reminder is skipped except the checks under test: the debugging skill, review, delegation and the two new ones.
const ENFORCED = new Set(['review', 'delegation', 'surface', 'loop_breaker', 'workflow.systematic_debugging', 'systematic-debugging']);
const TOOL_SKIPS = skippableIds().filter((id) => !ENFORCED.has(id)).join(',');
const FIRST = 'fix the checkout total rounding in the cart';
const SAFARI = 'the checkout total is wrong on Safari, fix the rounding in the cart';
const BREAKER = /fix-loop breaker/i;
const HYPOTHESIS = /dispatch --task-type BUG_FIX --phase hypothesis/;
const QUESTION = 'Waive this check?';
const ASKED = { questions: [{ question: QUESTION, header: 'Waive', options: [{ label: 'Yes', description: 'waive' }, { label: 'No', description: 'keep' }], multiSelect: false }] };

const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('LLM_ORCHESTRATOR_')));
const decision = (answer) => answer?.hookSpecificOutput?.permissionDecision ?? null;
const reasonOf = (answer) => answer?.hookSpecificOutput?.permissionDecisionReason ?? '';
const allowed = (answer, what) => assert.notEqual(decision(answer), 'deny', `${what} must be allowed, but was refused: ${reasonOf(answer)}`);
function refused(answer, what, pattern) {
  assert.equal(decision(answer), 'deny', `${what} must be refused`);
  if (pattern) assert.match(reasonOf(answer), pattern, what);
}

/** A BUG_FIX session on Claude Code with the request typed, the run open and the first fix round done (no skill, no decision phase: round 1 needs neither). */
async function session(t, { request = FIRST } = {}) {
  const base = await mkdtemp(join(tmpdir(), 'loop-breaker-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const project = join(base, 'project');
  const state = join(base, 'state');
  await mkdir(join(project, '.git'), { recursive: true });
  const hookEnv = { LLM_ORCHESTRATOR_SKIP_TOOLS: TOOL_SKIPS, LLM_ORCHESTRATOR_STATE: state };
  let now = T0;
  let agents = 0;
  const send = (hook_event_name, extra = {}) => handleHook({
    payload: { hook_event_name, session_id: 's1', cwd: project, ...extra }, project, env: hookEnv, home: HOME, cli: CLI, now: (now += 1000),
  });
  const pre = (tool_name, tool_input, extra = {}) => send('PreToolUse', { tool_name, tool_input, ...extra });
  const bash = (command, extra) => pre('Bash', { command }, extra);
  const brief = `fix it. The user's request is in ${requestPath(project, 's1')}`;
  // What a brief names once the decision happened: the callers, the siblings and a regression test. A decision-phase
  // dispatch alone does not release the breaker; the brief that follows it must carry this (or a plan subagent must have started).
  const classLevel = ' Class-level step: the callers of totalOf() and every sibling path that rounds a total are cart.mjs and invoice.mjs; one regression test at the invariant, which the reviewer runs.';
  const s = {
    project, state, send, pre, bash, implementer: null, decided: false,
    prompt: (text) => send('UserPromptSubmit', { prompt: text }),
    async writer() {
      allowed(await bash('llm-orchestrator dispatch --task-type BUG_FIX --area none --phase fix --role backend-fixer'), 'the dispatch');
      const answer = await pre('Agent', { subagent_type: 'llm-orchestrator:backend-fixer', prompt: s.decided ? `${brief}${classLevel}` : brief });
      if (decision(answer) !== 'deny') {
        s.implementer = { agent_id: `impl-${(agents += 1)}`, agent_type: 'llm-orchestrator:backend-fixer' };
        await send('SubagentStart', s.implementer);
      }
      return answer;
    },
    /** The writer changes a project file: the run now owes a review. */
    edit: async () => allowed(await pre('Edit', { file_path: join(project, 'src', 'cart.mjs'), old_string: 'a', new_string: 'b' }, s.implementer), 'the writer\'s edit'),
    debug: async () => allowed(await pre('Skill', { skill: 'superpowers:systematic-debugging' }), 'the debugging skill'),
    /** The decision phase of a BUG_FIX run: the hypothesis. */
    decide: async () => {
      allowed(await bash('llm-orchestrator dispatch --task-type BUG_FIX --area none --phase hypothesis --role backend-fixer'), 'the decision-phase dispatch');
      s.decided = true;
    },
    /** A reviewer that runs `commands` and calls `tools` (name, input); `extra` is added to its brief. */
    async review({ extra = '', commands = ['npm test'], tools = [] } = {}) {
      const agent = { agent_id: `review-${(agents += 1)}`, agent_type: 'llm-orchestrator:code-reviewer' };
      allowed(await bash('llm-orchestrator dispatch --task-type BUG_FIX --area none --phase review --role code-reviewer'), 'the review dispatch');
      allowed(await pre('Agent', { subagent_type: agent.agent_type, prompt: `${brief} ${extra}` }), 'the reviewer start');
      await send('SubagentStart', agent);
      for (const command of commands) allowed(await bash(command, agent), `the reviewer's ${command}`);
      for (const [name, input] of tools) allowed(await pre(name, input, agent), `the reviewer's ${name}`);
      return agent;
    },
    close: () => bash('llm-orchestrator run close'),
    /** The user answers a question: the one thing that lets a check be waived. */
    async answer() {
      allowed(await pre('AskUserQuestion', ASKED, { tool_use_id: 'q-1' }), 'the question');
      assert.equal(await send('PostToolUse', { tool_name: 'AskUserQuestion', tool_input: ASKED, tool_response: { ...ASKED, answers: { [QUESTION]: 'Yes' } }, tool_use_id: 'q-1' }), null);
    },
    cli: (args) => spawnSync(process.execPath, [CLI_FILE, ...args, '--project', project],
      { encoding: 'utf8', env: { ...cleanEnv(), LLM_ORCHESTRATOR_STATE: state, LLM_ORCHESTRATOR_SESSION: 's1' }, cwd: project }),
    signal: (kind, ...more) => s.cli(['signal', '--prompt-kind', kind, ...more]),
    async history() {
      const text = await readFile(join(project, '.orchestrator-run', 'history.jsonl'), 'utf8').catch(() => '');
      return text.trim().split('\n').filter(Boolean).map((line) => JSON.parse(line));
    },
  };
  await s.prompt(request);
  allowed(await pre('Skill', { skill: 'orchestrate-core' }), 'loading the skill');
  allowed(await bash('llm-orchestrator run start --type BUG_FIX --shards 1'), 'run start');
  allowed(await s.writer(), 'the first fix round, which needs neither the skill nor a decision phase');
  return s;
}

// ------------------------------------------------------------------ the fix-loop breaker
test('at the second implementation round on a topic the writer is refused until systematic-debugging is loaded and the decision phase dispatched', async (t) => {
  const s = await session(t);
  // Setup: the first round is delivered (a reviewer started on it) before the second begins; parallel writers of one round never trigger the breaker.
  await s.review();
  const bare = await s.writer();
  refused(bare, 'the second writer with neither step', BREAKER);
  assert.match(reasonOf(bare), /systematic-debugging/, 'it names the skill');
  assert.match(reasonOf(bare), HYPOTHESIS, 'it names the decision-phase dispatch');

  await s.debug();
  const skillOnly = await s.writer();
  refused(skillOnly, 'the second writer with the skill but no decision phase', BREAKER);
  assert.match(reasonOf(skillOnly), HYPOTHESIS);

  await s.decide();
  allowed(await s.writer(), 'the second writer with both steps');
});

test('the breaker refusal says which words are read, and where: in the prompt of the start or the message that resumes', async (t) => {
  const s = await session(t);
  await s.review();
  await s.debug();
  await s.decide();
  const start = (prompt) => s.pre('Agent', { subagent_type: 'llm-orchestrator:backend-fixer', prompt: `The user's request is in ${requestPath(s.project, 's1')}. ${prompt}` });
  // The same step in other words, or in a file the prompt names, is not read; so the refusal has to say what is.
  await mkdir(join(s.project, 'notes'), { recursive: true });
  await writeFile(join(s.project, 'notes', 'brief.md'), 'every caller, every sibling path and one regression test\n');
  for (const prompt of ['Fix every place that uses totalOf() and add one test at the invariant.', `Do what ${join(s.project, 'notes', 'brief.md')} says.`]) {
    const answer = await start(prompt);
    refused(answer, prompt, BREAKER);
    const clause = reasonOf(answer).split(/(?<=\.) /).find((sentence) => /words/.test(sentence)) ?? '';
    for (const word of ['caller', 'sibling', 'regression test']) assert.ok(clause.includes(`"${word}"`), `the refusal names the word "${word}": ${clause}`);
    assert.match(clause, /prompt/, 'and where it is read');
    assert.match(clause, /not in a file/, 'and where it is not');
  }
  allowed(await start('Every caller, every sibling path, and one regression test at the invariant.'), 'the three words in the prompt');
});

test('the decision phase alone does not release the breaker: the skill is needed too', async (t) => {
  const s = await session(t);
  await s.review(); // setup: the first round is delivered before the second begins
  await s.decide();
  const answer = await s.writer();
  refused(answer, 'the second writer with the decision phase but no skill', BREAKER);
  assert.match(reasonOf(answer), /systematic-debugging/);
  await s.debug();
  allowed(await s.writer(), 'the second writer with both steps');
});

test('headless: loading the skill and dispatching the decision phase releases it, no question needed', async (t) => {
  const s = await session(t);
  await s.review(); // setup: the first round is delivered before the second begins
  refused(await s.writer(), 'the second writer', BREAKER);
  // No question tool is called anywhere in this session: the two steps are all the gate asks for.
  await s.debug();
  await s.decide();
  allowed(await s.writer(), 'the second writer');
  await s.edit();
  await s.review();
  allowed(await s.close(), 'close');
  const [row] = await s.history();
  assert.equal(row.rounds, 2, 'both rounds are counted');
});

test('after the topic is reopened the next writer is held at the breaker', async (t) => {
  const s = await session(t);
  await s.prompt('Ça ne marche toujours pas, le total est encore faux');
  assert.equal(s.signal('reopened').status, 0);
  await s.debug();
  refused(await s.writer(), 'the writer after reopened, skill loaded', BREAKER);
  await s.decide();
  allowed(await s.writer(), 'the writer after reopened, with both steps');
});

test('rounds of an earlier run on the same topic count towards the breaker', async (t) => {
  const s = await session(t);
  await s.review();
  allowed(await s.close(), 'closing the first run');
  await s.prompt('the checkout total rounding in the cart is off by a cent again');
  assert.equal(s.signal('followup').status, 0);
  allowed(await s.bash('llm-orchestrator run start --type BUG_FIX --shards 1'), 'the second run');
  await s.debug();
  refused(await s.writer(), 'the first writer of the second run is the second round on the topic', BREAKER);
  await s.decide();
  allowed(await s.writer(), 'with both steps');
});

// ------------------------------------------------------------------ the surface check
/** The first fix round, a change by it, and a review that ran `npm test` and the extra calls. */
async function reviewed(t, { request = SAFARI, ...review } = {}) {
  const s = await session(t, { request });
  await s.edit();
  const agent = await s.review(review);
  return { s, agent };
}

test('a request naming Safari makes run close refuse unless a reviewer call ran webkit or safari', async (t) => {
  const { s } = await reviewed(t);
  const closed = await s.close();
  refused(closed, 'close with a review that ran only npm test', /surface/i);
  assert.match(reasonOf(closed), /safari/i, 'it names the surface');
});

test('a reviewer command that names the surface lets the run close', async (t) => {
  for (const command of ['npx playwright test --project=webkit', 'open -a Safari http://localhost:3000/cart && sleep 2']) {
    const { s } = await reviewed(t, { commands: ['npm test', command] });
    allowed(await s.close(), `close after the reviewer ran "${command}"`);
  }
});

test('a reviewer browser-tool call whose input names the surface counts', async (t) => {
  const { s } = await reviewed(t, { tools: [['mcp__plugin_playwright_playwright__browser_navigate', { url: 'http://localhost:3000/cart', browser: 'webkit' }]] });
  allowed(await s.close(), 'close after a webkit browser call by the reviewer');
});

test('a brief that only mentions Safari does not count', async (t) => {
  const { s } = await reviewed(t, { extra: 'The user reported the bug on Safari (webkit); check the Safari behaviour too.' });
  refused(await s.close(), 'close with a brief that names Safari and a review that ran npm test', /surface/i);
});

test('only reviewer calls count: the writer and the main thread naming the surface do not', async (t) => {
  const { s } = await reviewed(t);
  allowed(await s.bash('open -a Safari http://localhost:3000/cart', s.implementer), 'the writer opens Safari');
  allowed(await s.bash('npx playwright test --project=webkit'), 'the main thread runs webkit');
  refused(await s.close(), 'close: none of those is a reviewer call', /surface/i);
});

test('a request that names no surface is not asked for one', async (t) => {
  const { s } = await reviewed(t, { request: FIRST });
  allowed(await s.close(), 'close');
});

test('a complaint that names a surface asks for a check on it', async (t) => {
  const s = await session(t);
  await s.prompt('still wrong in Firefox, the total shows 10.00 instead of 9.99');
  assert.equal(s.signal('reopened').status, 0);
  await s.debug();
  await s.decide();
  allowed(await s.writer(), 'the second round');
  await s.edit();
  await s.review();
  const closed = await s.close();
  refused(closed, 'close with a review that ran only npm test', /surface/i);
  assert.match(reasonOf(closed), /firefox/i);
  await s.review({ commands: ['npx playwright test --browser firefox'] });
  allowed(await s.close(), 'close after a firefox check');
});

test('an answered question plus tools skip surface waives it', async (t) => {
  assert.ok(skippableIds().includes('surface'), `"surface" is a skippable check: ${skippableIds().join(', ')}`);
  const { s } = await reviewed(t);
  refused(await s.close(), 'close without a surface check', /surface/i);
  refused(await s.bash('llm-orchestrator tools skip surface --reason "no safari here"'), 'the waiver before any question', /question/i);
  await s.answer();
  allowed(await s.bash('llm-orchestrator tools skip surface --reason "the user cannot test on Safari"'), 'the waiver after the answer');
  const skip = s.cli(['tools', 'skip', 'surface', '--reason', 'the user cannot test on Safari']);
  assert.equal(skip.status, 0, skip.stderr);
  allowed(await s.close(), 'close after the waiver');
});

test('the surface waiver does not waive the review', async (t) => {
  const s = await session(t, { request: SAFARI });
  await s.edit();
  await s.answer();
  allowed(await s.bash('llm-orchestrator tools skip surface --reason "the user cannot test on Safari"'), 'the waiver');
  assert.equal(s.cli(['tools', 'skip', 'surface', '--reason', 'the user cannot test on Safari']).status, 0);
  refused(await s.close(), 'close with no reviewer at all', /review/i);
});

// ------------------------------------------------------------------ added with the implementation: what the spec fixes beyond the tests above
test('writers of one round with no review between them never trigger the breaker', async (t) => {
  const s = await session(t);
  allowed(await s.writer(), 'a second writer of the same round');
  allowed(await s.writer(), 'a third writer of the same round');
});

test('the second close after a refusal for the surface goes through and records it; the surface waiver records nothing', async (t) => {
  const { s } = await reviewed(t);
  refused(await s.close(), 'the first close', /surface/i);
  allowed(await s.close(), 'the second close');
  const [row] = await s.history();
  assert.ok(row.closed_without.includes('surface'), JSON.stringify(row.closed_without));
  const waived = await reviewed(t);
  refused(await waived.s.close(), 'the first close', /surface/i);
  await waived.s.answer();
  allowed(await waived.s.bash('llm-orchestrator tools skip surface --reason "the user cannot test on Safari"'), 'the waiver');
  allowed(await waived.s.close(), 'the close after the waiver');
  const [again] = await waived.s.history();
  assert.ok(!again.closed_without.includes('surface'), 'a waived surface is not recorded as missing');
});

test('the loop-breaker waiver needs an answered question first', async (t) => {
  assert.ok(skippableIds().includes('loop_breaker'));
  const s = await session(t);
  await s.review();
  refused(await s.writer(), 'the second writer', BREAKER);
  refused(await s.bash('llm-orchestrator tools skip loop_breaker --reason "no"'), 'the waiver before any question', /question/i);
  await s.answer();
  allowed(await s.bash('llm-orchestrator tools skip loop_breaker --reason "the user said so"'), 'the waiver');
  await s.debug(); // the waiver releases the breaker only; the skill for a fix round over delivered work is the older rule's
  allowed(await s.writer(), 'the second writer after the waiver');
});

test('a reviewer command that only echoes the surface is no check, and one that runs something beyond it is', async (t) => {
  const echoed = await reviewed(t, { commands: ['npm test', 'echo Safari', 'printf "webkit\\n"', 'cat notes-safari.txt'] });
  refused(await echoed.s.close(), 'close after echo/printf/cat only', /surface/i);
  const ran = await reviewed(t, { commands: ['npm test', 'echo safari && npx playwright test --project=webkit'] });
  allowed(await ran.s.close(), 'close after a command that runs the browser');
});

test('a URL in the request is not a surface', async (t) => {
  const { s } = await reviewed(t, { request: 'the cart at http://localhost:3000/cart shows the wrong checkout total rounding' });
  allowed(await s.close(), 'close');
});

test('a ledger-only match is not decided by words: a fresh session is asked to classify, and `new` releases it without the skill or the plan', async (t) => {
  const old = await session(t);
  await old.edit();
  await old.review();
  allowed(await old.close(), 'closing the old session\'s run');
  const { project, state } = old;
  const send = (hook_event_name, extra = {}) => handleHook({
    payload: { hook_event_name, session_id: 's2', cwd: project, ...extra }, project, env: { LLM_ORCHESTRATOR_SKIP_TOOLS: TOOL_SKIPS, LLM_ORCHESTRATOR_STATE: state }, home: HOME, cli: CLI, now: T0 + 3600 * 1000 + Math.floor(Math.random() * 1000),
  });
  const bash = (command) => send('PreToolUse', { tool_name: 'Bash', tool_input: { command } });
  await send('UserPromptSubmit', { prompt: 'add a cart total export to csv' });
  allowed(await send('PreToolUse', { tool_name: 'Skill', tool_input: { skill: 'orchestrate-core' } }), 'the skill');
  allowed(await bash('llm-orchestrator run start --type BUG_FIX --shards 1'), 'run start');
  allowed(await bash('llm-orchestrator dispatch --task-type BUG_FIX --area none --phase fix --role backend-fixer'), 'the dispatch');
  const start = { tool_name: 'Agent', tool_input: { subagent_type: 'llm-orchestrator:backend-fixer', prompt: `fix it. The user's request is in ${requestPath(project, 's2')}` } };
  const held = await send('PreToolUse', start);
  refused(held, 'the first writer of a fresh session whose words match an old session\'s topic', /signal --prompt-kind new\|followup\|reopened/);
  assert.doesNotMatch(reasonOf(held), BREAKER, 'it is a classification, not the breaker');
  const done = spawnSync(process.execPath, [CLI_FILE, 'signal', '--prompt-kind', 'new', '--project', project],
    { encoding: 'utf8', env: { ...cleanEnv(), LLM_ORCHESTRATOR_STATE: state, LLM_ORCHESTRATOR_SESSION: 's2' }, cwd: project });
  assert.equal(done.status, 0, done.stderr);
  allowed(await send('PreToolUse', start), 'the writer after `new`, with no skill and no plan');
});

test('the note that a prompt shares no topic words with the run is said once per run', async (t) => {
  const s = await session(t);
  const first = await s.prompt('rewrite the invoice renderer for the billing emails');
  assert.match(first?.hookSpecificOutput?.additionalContext ?? '', /signal --prompt-kind new/);
  const second = await s.prompt('rewrite the receipt formatter for the shipping labels');
  assert.doesNotMatch(second?.hookSpecificOutput?.additionalContext ?? '', /signal --prompt-kind new/, 'said once');
});

// ------------------------------------------------------------------ a ledger-only match, answered `followup` or `reopened`
/**
 * The first writer of a fresh session (s2) whose request words match a run another session (s1) closed: only the
 * ledger knows the topic, so the start is held for the model's classification. Returns the pieces to answer it.
 */
async function ledgerOnlyHeld(t, request = 'add a cart total export to csv') {
  const old = await session(t);
  await old.edit();
  await old.review();
  allowed(await old.close(), 'closing the old session\'s run');
  const { project, state } = old;
  let at = T0 + 3600 * 1000;
  const send = (hook_event_name, extra = {}) => handleHook({
    payload: { hook_event_name, session_id: 's2', cwd: project, ...extra }, project, env: { LLM_ORCHESTRATOR_SKIP_TOOLS: TOOL_SKIPS, LLM_ORCHESTRATOR_STATE: state }, home: HOME, cli: CLI, now: (at += 1000),
  });
  const bash = (command, extra) => send('PreToolUse', { tool_name: 'Bash', tool_input: { command }, ...extra });
  const brief = `fix it. The user's request is in ${requestPath(project, 's2')}`;
  const reviewer = { agent_id: 'review-s2', agent_type: 'llm-orchestrator:code-reviewer' };
  const implementer = { agent_id: 'impl-s2', agent_type: 'llm-orchestrator:backend-fixer' };
  const s2 = {
    project, send, bash, implementer, decided: false,
    // After the decision-phase dispatch the brief names the class-level step, as the fix-loop breaker asks.
    start: () => send('PreToolUse', { tool_name: 'Agent', tool_input: { subagent_type: implementer.agent_type, prompt: s2.decided ? `${brief} Class-level step: every caller and sibling path of the rounding is listed (cart.mjs, invoice.mjs); one regression test at the invariant.` : brief } }),
    debug: async () => allowed(await send('PreToolUse', { tool_name: 'Skill', tool_input: { skill: 'superpowers:systematic-debugging' } }), 'the debugging skill'),
    decide: async () => {
      allowed(await bash('llm-orchestrator dispatch --task-type BUG_FIX --area none --phase hypothesis --role backend-fixer'), 'the decision-phase dispatch');
      s2.decided = true;
    },
    signal: (kind) => spawnSync(process.execPath, [CLI_FILE, 'signal', '--prompt-kind', kind, '--project', project],
      { encoding: 'utf8', env: { ...cleanEnv(), LLM_ORCHESTRATOR_STATE: state, LLM_ORCHESTRATOR_SESSION: 's2' }, cwd: project }),
    async history() {
      const text = await readFile(join(project, '.orchestrator-run', 'history.jsonl'), 'utf8').catch(() => '');
      return text.trim().split('\n').filter(Boolean).map((line) => JSON.parse(line));
    },
    /** The round the held writer started: a change, a reviewer that ran a check, and the close. */
    async finish() {
      allowed(await send('PreToolUse', { tool_name: 'Edit', tool_input: { file_path: join(project, 'src', 'cart.mjs'), old_string: 'a', new_string: 'b' }, ...implementer }), 'the writer\'s edit');
      allowed(await bash('llm-orchestrator dispatch --task-type BUG_FIX --area none --phase review --role code-reviewer'), 'the review dispatch');
      allowed(await send('PreToolUse', { tool_name: 'Agent', tool_input: { subagent_type: reviewer.agent_type, prompt: brief } }), 'the reviewer start');
      await send('SubagentStart', reviewer);
      allowed(await bash('npm test', reviewer), 'the reviewer check');
      return bash('llm-orchestrator run close');
    },
  };
  await send('UserPromptSubmit', { prompt: request });
  allowed(await send('PreToolUse', { tool_name: 'Skill', tool_input: { skill: 'orchestrate-core' } }), 'the skill');
  allowed(await bash('llm-orchestrator run start --type BUG_FIX --shards 1'), 'run start');
  allowed(await bash('llm-orchestrator dispatch --task-type BUG_FIX --area none --phase fix --role backend-fixer'), 'the dispatch');
  refused(await s2.start(), 'the first writer of the fresh session', /signal --prompt-kind new\|followup\|reopened/);
  return s2;
}

test('a ledger-only match answered `followup` makes the fix-loop breaker apply: the writer needs the debugging skill and the decision phase', async (t) => {
  const s2 = await ledgerOnlyHeld(t);
  const done = s2.signal('followup');
  assert.equal(done.status, 0, done.stderr);
  const answer = JSON.parse(done.stdout);
  assert.equal(answer.signal, 'followup');
  assert.match(answer.topic ?? '', /^[0-9a-f]{12}$/, 'the answer names the topic it attached to');
  assert.equal(answer.ignored, undefined, 'a topic the ledger holds is not "no fix round yet"');
  const held = await s2.start();
  refused(held, 'the writer after `followup`: the earlier rounds are the ledger\'s', BREAKER);
  assert.doesNotMatch(reasonOf(held), /signal --prompt-kind/, 'it is the breaker now, not another classification');
  assert.match(reasonOf(held), /systematic-debugging/);
  assert.match(reasonOf(held), HYPOTHESIS);
  await s2.debug();
  await s2.decide();
  allowed(await s2.start(), 'the writer with both steps');
  await s2.send('SubagentStart', s2.implementer);
  allowed(await s2.finish(), 'the close');
  const rows = await s2.history();
  assert.ok(!(rows[1].complaints > 0), 'a followup is not a complaint');
});

test('a ledger-only match answered `reopened` applies the breaker the same way and records the complaint on the run it closes', async (t) => {
  const s2 = await ledgerOnlyHeld(t);
  const done = s2.signal('reopened');
  assert.equal(done.status, 0, done.stderr);
  const answer = JSON.parse(done.stdout);
  assert.equal(answer.signal, 'reopened');
  assert.equal(answer.ignored, undefined, 'the ledger has the earlier fix round: there is something to reopen');
  refused(await s2.start(), 'the writer after `reopened`', BREAKER);
  await s2.debug();
  await s2.decide();
  allowed(await s2.start(), 'the writer with both steps');
  await s2.send('SubagentStart', s2.implementer);
  allowed(await s2.finish(), 'the close');
  const rows = await s2.history();
  assert.equal(rows.length, 2, 'the old run and this one');
  assert.ok(rows[1].complaints >= 1, `the user said the earlier fix failed: ${JSON.stringify(rows[1].complaints)}`);
});

// ------------------------------------------------------------------ a later run on work an earlier run closed approved
const APPROVED = 'All is well.\nverdict: APPROVE';
const MAJOR = 'rank: major\nfile:line: src/cart.mjs:1 wrong total\nverdict: BLOCK';
const HELD_AS_ROUND = 'the first writer of the next run is another round on delivered work';
const WRITE_PHASE = { FEATURE: 'implementation', BUG_FIX: 'fix' };

/**
 * One session whose runs are opened and closed for the gate and by the real CLI, on a rising clock, so a reviewer's
 * verdict is recorded in the run's decisions as it is in use. No test loads the debugging skill or dispatches a plan.
 */
async function sessionOfRuns(t) {
  const s = await gateBench(t, { git: false });
  // A real repository: the delta check compares the files with those the reviewer left.
  assert.equal(spawnSync('git', ['-C', s.project, 'init', '-q']).status, 0);
  await writeFile(join(s.project, '.gitignore'), '.orchestrator-run/\n');
  s.env.LLM_ORCHESTRATOR_SKIP_TOOLS = TOOL_SKIPS;
  let clock = Date.now();
  let agents = 0;
  const cliEnv = { ...cleanEnv(), HOME: s.home, LLM_ORCHESTRATOR_STATE: s.state, LLM_ORCHESTRATOR_SESSION: s.id, CLAUDE_PROJECT_DIR: s.project };
  // Every step has a later time than the one before it.
  const after = async (work) => {
    if (Date.now() <= clock) await new Promise((resolve) => { setTimeout(resolve, clock - Date.now() + 1); });
    const done = await work();
    clock = Date.now();
    return done;
  };
  const send = (name, extra = {}) => after(() => s.send(name, extra, { now: Date.now() }));
  const pre = (tool_name, tool_input, extra) => send('PreToolUse', { tool_name, tool_input, ...extra });
  const bash = (command, extra) => pre('Bash', { command }, extra);
  const brief = `do it. The user's request is in ${requestPath(s.project, s.id)}`;
  const b = {
    ...s, send, pre, bash, type: 'FEATURE', writer: null,
    cli: (...args) => after(() => {
      const run = spawnSync(process.execPath, [CLI_FILE, ...args], { encoding: 'utf8', cwd: s.project, env: cliEnv });
      assert.equal(run.status, 0, `${args.join(' ')}: ${run.stderr}`);
      return run;
    }),
    prompt: (text) => send('UserPromptSubmit', { prompt: text }),
    async open(type) {
      b.type = type;
      allowed(await bash(`llm-orchestrator run start --type ${type} --shards 1`), `run start --type ${type}`);
      await b.cli('run', 'start', '--type', type, '--shards', '1');
      if (type !== 'FEATURE') return;
      // The failing test comes before the builder; its writer is no implementer.
      allowed(await bash('llm-orchestrator dispatch --task-type FEATURE --area none --phase tdd --role test-engineer'), 'the test dispatch');
      allowed(await pre('Agent', { subagent_type: 'llm-orchestrator:test-engineer', prompt: brief }), 'the test writer');
    },
    async start(more = '') {
      allowed(await bash(`llm-orchestrator dispatch --task-type ${b.type} --area none --phase ${WRITE_PHASE[b.type]} --role backend-fixer`), 'the dispatch');
      const answer = await pre('Agent', { subagent_type: 'llm-orchestrator:backend-fixer', prompt: `${brief}${more}` });
      if (decision(answer) !== 'deny') {
        b.writer = { agent_id: `impl-${(agents += 1)}`, agent_type: 'llm-orchestrator:backend-fixer' };
        await send('SubagentStart', b.writer);
      }
      return answer;
    },
    async edit(text = 'one') {
      allowed(await pre('Edit', { file_path: join(s.project, 'src', 'cart.mjs'), old_string: 'zero', new_string: text }, b.writer), 'the edit');
      await mkdir(join(s.project, 'src'), { recursive: true });
      await writeFile(join(s.project, 'src', 'cart.mjs'), text);
      await b.cli('impact', 'none', '--reason', 'one internal function');
      allowed(await bash('llm-orchestrator impact none --reason "one internal function"'), 'the impact');
    },
    async review(message = APPROVED) {
      allowed(await bash(`llm-orchestrator dispatch --task-type ${b.type} --area none --phase review --role code-reviewer`), 'the review dispatch');
      const agent = { agent_id: `review-${(agents += 1)}`, agent_type: 'llm-orchestrator:code-reviewer' };
      allowed(await pre('Agent', { subagent_type: agent.agent_type, prompt: brief }), 'the reviewer start');
      await send('SubagentStart', agent);
      allowed(await bash('npm test', agent), 'the reviewer\'s check');
      await send('SubagentStop', { ...agent, last_assistant_message: message });
    },
    close: () => bash('llm-orchestrator run close'),
    /** The user answers a question, then the check `id` is waived. */
    async waive(id) {
      allowed(await pre('AskUserQuestion', ASKED, { tool_use_id: 'q-1' }), 'the question');
      await send('PostToolUse', { tool_name: 'AskUserQuestion', tool_input: ASKED, tool_response: { ...ASKED, answers: { [QUESTION]: 'Yes' } }, tool_use_id: 'q-1' });
      allowed(await bash(`llm-orchestrator tools skip ${id} --reason "the user said so"`), `the waiver of ${id}`);
    },
    stateOf: async () => JSON.parse(await readFile(s.sessionFile, 'utf8')),
    /** What `dispatch` reads of the session for its tier. */
    signals: () => readSessionSignals({ project: s.project, env: { LLM_ORCHESTRATOR_SESSION: s.id }, stateRoot: s.state }).then(({ signals }) => signals),
  };
  await b.prompt('add a cart total column to the csv export');
  allowed(await pre('Skill', { skill: 'orchestrate-core' }), 'loading the skill');
  return b;
}

/** A first FEATURE run with one change, still open; its review ended with `message` (null: no reviewer started). */
async function firstRun(t, { message = APPROVED } = {}) {
  const b = await sessionOfRuns(t);
  await b.open('FEATURE');
  allowed(await b.start(), 'the first writer of the first run');
  await b.edit();
  if (message !== null) await b.review(message);
  return b;
}

/** The next run on the same words, its prompt classified as more of the same work, opened and with no implementer yet. */
async function nextRun(b, type = 'FEATURE') {
  await b.prompt('add a cart total column to the csv export, with a header row');
  await b.cli('signal', '--prompt-kind', 'followup');
  await b.open(type);
}

test('a FEATURE run on work an earlier run closed approved: its first writer is no fix round, for every reader of that start', async (t) => {
  const b = await firstRun(t);
  allowed(await b.close(), 'the close of the approved run');
  await nextRun(b);
  const before = await b.signals();
  assert.equal(before.pending_fix, false, 'the approved review waits for no fix');
  assert.ok(!(before.failures > before.stepped_for), `no step-up is owed: ${JSON.stringify(before)}`);
  allowed(await b.start(), 'the first writer, with neither the debugging skill nor a plan');
  const { run, signals } = await b.stateOf();
  assert.ok(!run.review_failed, 'the start follows no failed review');
  assert.deepEqual(signals.topics.map((entry) => entry.reviewed_after ?? 0), [0], 'nor is it counted as a failure of the topic');
  assert.deepEqual(signals.topics.filter((entry) => 'closed_clean' in entry), [], 'the fact is used up');
  const later = await b.signals();
  assert.equal(later.pending_fix, false);
  assert.ok(!(later.failures > later.stepped_for), `no step-up is owed after the start either: ${JSON.stringify(later)}`);
});

test('a message that resumes a writer before the run counted a start gets the same answer as a start', async (t) => {
  const b = await firstRun(t);
  allowed(await b.close(), 'the close of the approved run');
  await nextRun(b);
  // A writer the gate saw start without its Agent call: known to the run, and no start counted yet.
  await b.send('SubagentStart', { agent_id: 'impl-9', agent_type: 'llm-orchestrator:backend-fixer' });
  // A reviewer started since: without feedback after its start the message is mid-work, and no round.
  await b.send('SubagentStart', { agent_id: 'review-9', agent_type: 'llm-orchestrator:code-reviewer' });
  allowed(await b.pre('SendMessage', { to: 'impl-9', message: 'add the header row' }), 'the resume');
  const { run, signals } = await b.stateOf();
  assert.equal(run.implementer_starts, 1, 'the resume is the first writer of the run');
  assert.ok(!run.review_failed);
  assert.equal(signals.topics[0].reviewed_after ?? 0, 0);
});

test('a BLOCK inside the later FEATURE run still waits for its fix', async (t) => {
  const b = await firstRun(t);
  allowed(await b.close(), 'the close of the approved run');
  await nextRun(b);
  allowed(await b.start(), 'the first writer');
  await b.edit('two');
  await b.review(MAJOR);
  assert.equal((await b.signals()).pending_fix, true);
});

test('a BUG_FIX run on work an earlier run closed approved is a round, as before', async (t) => {
  const b = await firstRun(t);
  allowed(await b.close(), 'the close of the approved run');
  await nextRun(b, 'BUG_FIX');
  assert.equal((await b.signals()).pending_fix, true);
  refused(await b.start(), HELD_AS_ROUND, BREAKER);
});

test('a `reopened` signal after the approved close holds the next FEATURE run', async (t) => {
  const b = await firstRun(t);
  allowed(await b.close(), 'the close of the approved run');
  await b.prompt('the cart total column in the csv export is still wrong');
  await b.cli('signal', '--prompt-kind', 'reopened');
  await b.open('FEATURE');
  assert.equal((await b.signals()).pending_fix, true);
  refused(await b.start(), HELD_AS_ROUND, BREAKER);
});

test('an approved run replaced by the next one had no close of its own and leaves no fact: the next FEATURE run is held', async (t) => {
  const b = await firstRun(t);
  await nextRun(b);
  assert.deepEqual((await b.stateOf()).signals.topics.filter((entry) => 'closed_clean' in entry), []);
  refused(await b.start(), HELD_AS_ROUND, BREAKER);
});

test('the end of the session closes an approved run without the fact, and takes the session\'s topics with it', async (t) => {
  const b = await firstRun(t);
  await b.send('SessionEnd', { reason: 'other' });
  await assert.rejects(b.stateOf(), { code: 'ENOENT' }, 'no session state is left to carry a fact');
  const rows = await readFile(join(b.ledger, 'history.jsonl'), 'utf8');
  assert.match(rows, /"closed_by":"session_end"/);
  assert.ok(!rows.includes('closed_clean'), 'nor does the ledger row carry one');
});

test('a run closed with one of the checks waived leaves no fact', async (t) => {
  // A waived debugging skill is kept in the run as `fix_round`.
  for (const id of ['review', 'loop_breaker', 'systematic-debugging', 'review_streak']) {
    const b = await firstRun(t);
    await b.waive(id);
    allowed(await b.close(), `the close with ${id} waived`);
    await nextRun(b);
    refused(await b.start(), `${id} was waived: ${HELD_AS_ROUND}`, BREAKER);
  }
});

test('a close that passes with enforcement off, over an open BLOCK or with no review, leaves no fact', async (t) => {
  for (const message of [MAJOR, null]) {
    const b = await firstRun(t, { message });
    b.env.LLM_ORCHESTRATOR_NO_ENFORCE = '1';
    await b.close();
    delete b.env.LLM_ORCHESTRATOR_NO_ENFORCE;
    assert.equal((await b.stateOf()).run, null, 'the run is closed');
    await nextRun(b);
    refused(await b.start(), `closed over ${message === null ? 'no review' : 'a BLOCK'}: ${HELD_AS_ROUND}`, BREAKER);
  }
});

test('a minor BLOCK lifted by a delta check is no approval: the next FEATURE run is held', async (t) => {
  const b = await firstRun(t, { message: 'rank: minor\nfile:line: src/cart.mjs:1 a name\nverdict: BLOCK' });
  await b.edit('two');
  const check = { tool_name: 'Bash', tool_input: { command: 'npm test' }, tool_use_id: 'tests-1' };
  await b.send('PreToolUse', check);
  await b.send('PostToolUse', { ...check, tool_response: { stdout: '', stderr: '', interrupted: false } });
  await b.cli('todo', 'add', '--kind', 'finding', '--source', 'review', '--title', 'a name');
  const { items } = JSON.parse(await readFile(join(b.ledger, 'todo.json'), 'utf8'));
  const closed = await b.bash(`llm-orchestrator todo done ${items.find((item) => item.kind === 'finding').id} --evidence "npm test" && llm-orchestrator run close`);
  allowed(closed, 'the close');
  assert.match(closed?.hookSpecificOutput?.additionalContext ?? '', LIFTED);
  await nextRun(b);
  refused(await b.start(), HELD_AS_ROUND, BREAKER);
});

test('the fact is used once: a second later FEATURE run is held when the one before it closed without an APPROVE', async (t) => {
  const b = await firstRun(t);
  allowed(await b.close(), 'the close of the approved run');
  await nextRun(b);
  allowed(await b.start(), 'the first writer of the second run');
  await b.edit('two');
  await b.waive('review');
  allowed(await b.close(), 'the close of the second run, its review waived');
  await nextRun(b);
  refused(await b.start(), HELD_AS_ROUND, BREAKER);
});

test('an entry without the fact, or with a complaint after it, counts as before', async (t) => {
  const b = await firstRun(t);
  allowed(await b.close(), 'the close of the approved run');
  const [entry] = (await b.stateOf()).signals.topics;
  assert.equal(entry.closed_clean, true, 'the approved close is recorded');
  const { closed_clean: _, ...older } = entry;
  assert.equal(continuesClean(entry, true), true);
  assert.equal(continuesClean(entry, false), false, 'a start of another type, or a later one of the run');
  assert.equal(continuesClean(older, true), false, 'an entry an older version wrote');
  assert.equal(continuesClean({ ...entry, closed_clean: 'true' }, true), false, 'a value that is no boolean');
  assert.equal(continuesClean({ ...entry, complaints: 2, answered_complaints: 1 }, true), false, 'a complaint after the close');
});

test('one start answers for every entry of its topic: none keeps the fact or an approved review that waits for a fix', () => {
  const key = 'k'.repeat(64);
  const topic = topicKey({ requestText: 'add a cart total column', files: [] }, { key });
  const approved = { topic, rounds: 1, reviewed: true, reviewed_after: 0, complaints: 0, answered_complaints: 0, closed_clean: true };
  const session = () => ({ run: { task_type: 'FEATURE', topic }, signals: { topics: [{ ...approved, id: 'a'.repeat(12) }, { ...approved, id: 'b'.repeat(12) }] } });
  const free = session();
  recordImplementation(free, { hashKey: key }, T0, { continuation: true });
  assert.deepEqual(free.signals.topics.map(({ reviewed, reviewed_after, closed_clean }) => ({ reviewed, reviewed_after, closed_clean })),
    Array(2).fill({ reviewed: false, reviewed_after: 0, closed_clean: undefined }));
  assert.equal(pendingFix(free.signals, topic), false);
  assert.ok(!free.run.review_failed);
  const held = session();
  recordImplementation(held, { hashKey: key }, T0);
  assert.equal(held.run.review_failed, true, 'a start that continues nothing follows a review, as before');
  assert.deepEqual(held.signals.topics.map((entry) => [entry.reviewed_after, 'closed_clean' in entry]), [[1, false], [0, false]]);
});

test('the types a run may continue approved work with come from the registry; a missing or broken list names none', () => {
  const learning = (value) => ({ complexity_inference: { gate: { continuation_types: value } } });
  const run = { task_type: 'FEATURE' };
  assert.deepEqual(loadLearning().complexity_inference.gate.continuation_types, ['FEATURE'], 'the shipped list');
  assert.equal(continuationStart(run, learning(['FEATURE'])), true);
  for (const broken of [undefined, null, 'FEATURE', { FEATURE: true }, [], ['BUG_FIX']]) {
    assert.equal(continuationStart(run, learning(broken)), false, JSON.stringify(broken));
  }
  for (const registry of [undefined, null, {}]) assert.equal(continuationStart(run, registry), false);
  assert.equal(continuationStart({ ...run, implementer_starts: 1 }, learning(['FEATURE'])), false, 'only the first writer of the run');
  assert.equal(continuationStart(null, learning(['FEATURE'])), false);
});

// ------------------------------------------------------------------ what a clean close settled asks for no dearer level
const reasonsOf = async (b) => signalReasons(await b.signals());
const ROUNDS = (count) => `${count} fix rounds on this topic`;
const AGAIN = 'the user reopened this topic';
const FAILED = 'a review failed and another round followed';
const CLASS_LEVEL = ' Class-level step: the callers of totalOf() and every sibling path that adds a column are cart.mjs and invoice.mjs; one regression test at the invariant, which the reviewer runs.';

/** One more run of the session with a change, reviewed and closed approved. */
async function cleanRun(b, text) {
  await nextRun(b);
  allowed(await b.start(), 'the first writer');
  await b.edit(text);
  await b.review();
  allowed(await b.close(), 'the close');
}

/** The user reports the topic again and the next run is of `type`; both steps of the breaker are taken, so its writer may start. */
async function complaintRun(b, type) {
  await b.prompt('the cart total column in the csv export is still wrong');
  await b.cli('signal', '--prompt-kind', 'reopened');
  await b.open(type);
  allowed(await b.pre('Skill', { skill: 'superpowers:systematic-debugging' }), 'the debugging skill');
  allowed(await b.bash(`llm-orchestrator dispatch --task-type ${type} --area none --phase ${type === 'FEATURE' ? 'plan' : 'hypothesis'} --role backend-fixer`), 'the decision phase');
}

test('rounds, a failed review and a complaint that a clean close settled do not raise the level of a later FEATURE run', async (t) => {
  const b = await firstRun(t);
  allowed(await b.close(), 'the close of the approved run');
  await cleanRun(b, 'two');
  await nextRun(b);
  let seen = await b.signals();
  assert.equal(seen.rounds, 2, 'the full number stays for every other reader');
  assert.deepEqual(signalReasons(seen), [], 'two approved, closed runs');
  assert.equal(decideRouting({ inferred: 'SIMPLE', signals: seen }).complexity, 'SIMPLE');
  const { stdout } = await b.cli('dispatch', '--task-type', 'FEATURE', '--area', 'none', '--phase', 'implementation', '--role', 'backend-fixer');
  assert.match(stdout, /^dispatch: S /m, 'the brief of the real CLI');
  assert.doesNotMatch(stdout, /fix rounds on this topic/);
  allowed(await b.start(), 'the first writer');
  assert.deepEqual(await reasonsOf(b), [], 'one round since the close');
  await b.edit('three');
  await b.review();
  allowed(await b.close(), 'the close of the third run');

  await complaintRun(b, 'BUG_FIX');
  allowed(await b.start(CLASS_LEVEL), 'the writer that answers the complaint');
  assert.deepEqual(await reasonsOf(b), [ROUNDS(4), AGAIN, FAILED], 'a BUG_FIX run sees every number');
  await b.edit('four');
  await b.review();
  allowed(await b.close(), 'the close of the BUG_FIX run');
  await nextRun(b);
  seen = await b.signals();
  assert.deepEqual([seen.rounds, seen.reopened, seen.review_failed], [4, true, true]);
  assert.deepEqual(signalReasons(seen), [], 'the complaint and its fix were approved and closed');

  // What comes after the close counts as before.
  allowed(await b.start(), 'the first writer of the last run');
  await b.edit('five');
  await b.review(MAJOR);
  allowed(await b.pre('Skill', { skill: 'superpowers:systematic-debugging' }), 'the debugging skill');
  allowed(await b.start(CLASS_LEVEL), 'the fix after the BLOCK');
  assert.deepEqual(await reasonsOf(b), [ROUNDS(2), FAILED]);
});

test('a complaint after the clean close brings every number back, also once a writer answered it', async (t) => {
  const b = await firstRun(t);
  allowed(await b.close(), 'the close of the approved run');
  await cleanRun(b, 'two');
  await complaintRun(b, 'FEATURE');
  assert.deepEqual(await reasonsOf(b), [ROUNDS(2), AGAIN]);
  allowed(await b.start(CLASS_LEVEL), 'the writer that answers it');
  const after = await reasonsOf(b);
  assert.ok(after.includes(ROUNDS(3)) && after.includes(AGAIN), JSON.stringify(after));
});

test('only a listed type and a state that says how much was settled leave numbers out', async (t) => {
  const b = await firstRun(t);
  allowed(await b.close(), 'the close of the approved run');
  await cleanRun(b, 'two');
  await nextRun(b, 'BUG_FIX');
  assert.deepEqual(await reasonsOf(b), [ROUNDS(2)], 'a BUG_FIX run');
  const state = await b.stateOf();
  state.run.task_type = 'FEATURE';
  const [entry] = state.signals.topics;
  const read = async (change = {}, signals = {}) => {
    await writeFile(b.sessionFile, JSON.stringify({ ...state, signals: { ...state.signals, ...signals, topics: [{ ...entry, ...change }] } }));
    return reasonsOf(b);
  };
  assert.deepEqual(await read(), [], 'the same state in a FEATURE run');
  for (const settled of [undefined, null, true, {}, { ...entry.settled, rounds: '2' }, { ...entry.settled, at: undefined }]) {
    assert.deepEqual(await read({ settled }), [ROUNDS(2)], `stored: ${JSON.stringify(settled)}`);
  }
  assert.deepEqual(await read({}, { unplaced_complaint_at: entry.settled.at }), [ROUNDS(2)], 'a complaint no topic holds, at the close or later');
  assert.deepEqual(await read({}, { unplaced_complaint_at: entry.settled.at - 1 }), [], 'one the close came after');
  assert.deepEqual(await read({}, { pending: { topic: entry.id, at: entry.settled.at + 1, safety_net: true } }), [ROUNDS(2)], 'a prompt that reads as a complaint and has no kind yet');
});

test('a close without an approval settles nothing and keeps what an earlier one settled; the history row says which close was clean', async (t) => {
  const b = await firstRun(t);
  allowed(await b.close(), 'the close of the approved run');
  const { settled } = (await b.stateOf()).signals.topics[0];
  assert.deepEqual({ ...settled, at: 0 }, { rounds: 1, reviewed_after: 0, complaints: 0, at: 0 });
  await nextRun(b);
  allowed(await b.start(), 'the first writer');
  await b.edit('two');
  await b.waive('review');
  allowed(await b.close(), 'the close with the review waived');
  assert.deepEqual((await b.stateOf()).signals.topics[0].settled, settled);
  const rows = (await readFile(join(b.ledger, 'history.jsonl'), 'utf8')).trim().split('\n').map((line) => JSON.parse(line));
  assert.deepEqual(rows.map((row) => row.settled), [true, undefined]);
});

test('a complaint made after the review and before the close is not settled by it', async (t) => {
  const b = await firstRun(t);
  await b.prompt('the cart total column in the csv export is still wrong');
  await b.cli('signal', '--prompt-kind', 'reopened');
  allowed(await b.close(), 'the close');
  const [topic] = (await b.stateOf()).signals.topics;
  assert.deepEqual([topic.complaints, topic.settled], [1, undefined], 'the topic');
  assert.equal(JSON.parse((await readFile(join(b.ledger, 'history.jsonl'), 'utf8')).trim()).settled, undefined, 'the row');

  const entry = { rounds: 2, reviewed_after: 1, complaints: 1, answered_complaints: 1, last_at: T0 };
  assert.deepEqual(settledBy(entry, {}, T0 + 5), { rounds: 2, reviewed_after: 1, complaints: 1, at: T0 + 5 });
  assert.equal(settledBy({ ...entry, complaints: 2 }, {}, T0 + 5), null, 'one no writer answered');
  assert.equal(settledBy(entry, { unplaced_complaint_at: T0 }, T0 + 5), null, 'one no topic holds, at the review or later');
  assert.ok(settledBy(entry, { unplaced_complaint_at: T0 - 1 }, T0 + 5), 'one the review came after');
});

test('a failure a writer answered owes no step-up again after work on another topic, and a first one there is not hidden', () => {
  const key = 'k'.repeat(64);
  const [cart, footer] = ['add a cart total column', 'rewrite invoice footer layout'].map((requestText) => topicKey({ requestText, files: [] }, { key }));
  const session = { run: { task_type: 'BUG_FIX' }, signals: {} };
  const round = (topic) => { session.run.topic = topic; recordImplementation(session, { hashKey: key }, T0); };
  const owed = (topic) => sessionFailures(session.signals, topic) > steppedFor(session.signals, topic);
  const complain = (topic) => { session.signals = recordRound(session.signals, topic, 'complaint', { now: T0 }); };
  round(cart);
  complain(cart);
  assert.equal(owed(cart), true);
  round(cart);
  assert.equal(owed(cart), false, 'answered');
  round(footer);
  assert.equal(owed(cart), false, 'still answered after work on another topic');
  round(cart);
  complain(footer);
  assert.equal(owed(footer), true, 'the answered failure of the other topic does not answer this one');
  const reviewed = { ...session.signals, topics: session.signals.topics.map((entry) => (entry.id === topicId(footer) ? { ...entry, stepped: undefined } : entry)), stepped_for: 9 };
  assert.equal(steppedFor(reviewed, footer), 0, 'a topic no writer worked on does not take the number of another one');
  const older = { topics: [{ id: 'a'.repeat(12), topic: cart, rounds: 1, complaints: 3 }], stepped_for: 3 };
  assert.equal(steppedFor(older, cart), 3, 'the state of an older version: the number of the session');
  assert.equal(steppedFor({}, cart), 0);
});
