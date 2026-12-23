// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// Signals the gate records. Whether a user prompt says "still broken" is a judgement about meaning, in any
// language, and the hook cannot spend inference on it. So the session model classifies: when a topic already had
// a fix round and a real user prompt arrives, the next writing subagent start is refused until the model runs
// `llm-orchestrator signal --prompt-kind new|followup|reopened [--topic <key>]` for that prompt. The gate never
// reads the prompt to decide that; a registry phrase list is only a safety net (`--reason` is then required to
// call such a prompt `followup` or `new`). Everything goes through `handleHook` and the real CLI.
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { handleHook } from '../lib/flow-gate.mjs';
import { requestPath } from '../lib/request-file.mjs';
import { skippableIds } from '../lib/tool-use.mjs';
import { validate } from './schema-validator.mjs';

const CLI_FILE = fileURLToPath(new URL('../bin/llm-orchestrator.mjs', import.meta.url));
const LEDGER_SCHEMA = JSON.parse(await readFile(fileURLToPath(new URL('../schemas/flow-ledger.schema.json', import.meta.url)), 'utf8'));
const T0 = Date.parse('2026-12-03T10:00:00Z');
const CLI = 'node "/rt/bin/llm-orchestrator.mjs"';
const HOME = '/nonexistent-home';
const TOOL_SKIPS = skippableIds().filter((id) => id !== 'review' && id !== 'delegation').join(',');
const FIRST = 'fix the checkout total rounding in the cart';
const WORDS = ['checkout', 'rounding', 'cart'];

const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('LLM_ORCHESTRATOR_')));
const decision = (answer) => answer?.hookSpecificOutput?.permissionDecision ?? null;
const reasonOf = (answer) => answer?.hookSpecificOutput?.permissionDecisionReason ?? '';
const allowed = (answer, what) => assert.notEqual(decision(answer), 'deny', `${what} must be allowed, but was refused: ${reasonOf(answer)}`);
function refused(answer, what, pattern) {
  assert.equal(decision(answer), 'deny', `${what} must be refused`);
  if (pattern) assert.match(reasonOf(answer), pattern, what);
}
const HELD = /signal --prompt-kind/;

/**
 * A BUG_FIX session on Claude Code with one fix round already done (the first writer started and edited).
 * `s.writer()` tries to start the next writer the way the model would: dispatch, then the start; it returns the start's answer.
 */
async function session(t, { rounds = 1 } = {}) {
  const base = await mkdtemp(join(tmpdir(), 'signals-gate-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const project = join(base, 'project');
  const state = join(base, 'state');
  await mkdir(join(project, '.git'), { recursive: true });
  const hookEnv = { LLM_ORCHESTRATOR_SKIP_TOOLS: TOOL_SKIPS, LLM_ORCHESTRATOR_STATE: state };
  let now = T0;
  let agents = 0;
  const send = (hook_event_name, extra = {}) => handleHook({
    // A long reading deadline: these tests judge the signals, not the unread path (a loaded machine refuses unread calls).
    payload: { hook_event_name, session_id: 's1', cwd: project, ...extra }, project, env: hookEnv, home: HOME, cli: CLI, now: (now += 1000), readDeadline: 60_000,
  });
  const pre = (tool_name, tool_input, extra = {}) => send('PreToolUse', { tool_name, tool_input, ...extra });
  const bash = (command, extra) => pre('Bash', { command }, extra);
  const brief = `fix it. The user's request is in ${requestPath(project, 's1')}`;
  const s = {
    project, state, send, pre, bash,
    prompt: (text) => send('UserPromptSubmit', { prompt: text }),
    /** The next writer: the dispatch, then the start of a subagent that would change the code. */
    async writer() {
      // Setup: a round on delivered work (a review, a reopened topic) is decided first, as the fix-loop breaker asks: the hypothesis phase.
      allowed(await bash('llm-orchestrator dispatch --task-type BUG_FIX --area none --phase hypothesis --role backend-fixer'), 'the decision-phase dispatch');
      allowed(await bash('llm-orchestrator dispatch --task-type BUG_FIX --area none --phase fix --role backend-fixer'), 'the dispatch');
      // The decision phase dispatched is a command; the brief names the class-level step that the fix-loop breaker waits for.
      const decided = `${brief} Class-level step: every caller and sibling path of the rounding is listed (cart.mjs, invoice.mjs); one regression test at the invariant.`;
      const answer = await pre('Agent', { subagent_type: 'llm-orchestrator:backend-fixer', prompt: decided });
      if (decision(answer) !== 'deny') await send('SubagentStart', { agent_id: `impl-${(agents += 1)}`, agent_type: 'llm-orchestrator:backend-fixer' });
      return answer;
    },
    async review() {
      const agent = { agent_id: `review-${(agents += 1)}`, agent_type: 'llm-orchestrator:code-reviewer' };
      allowed(await bash('llm-orchestrator dispatch --task-type BUG_FIX --area none --phase review --role code-reviewer'), 'the review dispatch');
      allowed(await pre('Agent', { subagent_type: agent.agent_type, prompt: brief }), 'the reviewer start');
      await send('SubagentStart', agent);
      allowed(await bash('npm test', agent), 'the reviewer check');
    },
    debug: async () => allowed(await pre('Skill', { skill: 'superpowers:systematic-debugging' }), 'the debugging skill'),
    close: () => bash('llm-orchestrator run close'),
    /** The real CLI, in this session. */
    cli: (args) => spawnSync(process.execPath, [CLI_FILE, ...args, '--project', project],
      { encoding: 'utf8', env: { ...cleanEnv(), LLM_ORCHESTRATOR_STATE: state, LLM_ORCHESTRATOR_SESSION: 's1' }, cwd: project }),
    signal: (kind, ...more) => s.cli(['signal', '--prompt-kind', kind, ...more]),
    async history() {
      const text = await readFile(join(project, '.orchestrator-run', 'history.jsonl'), 'utf8').catch(() => '');
      return text.trim().split('\n').filter(Boolean).map((line) => JSON.parse(line));
    },
  };
  await s.prompt(FIRST);
  allowed(await pre('Skill', { skill: 'orchestrate-core' }), 'loading the skill');
  allowed(await bash('llm-orchestrator run start --type BUG_FIX --shards 1'), 'run start');
  for (let i = 0; i < rounds; i += 1) {
    // Setup: the previous round is delivered (a reviewer started on it) before the next one begins.
    if (i > 0) { await s.review(); await s.debug(); }
    allowed(await s.writer(), `fix round ${i + 1}`);
  }
  // A second writer over the first one's work is a fix round: the main thread loads the skill for it, once.
  await s.debug();
  return s;
}

// ------------------------------------------------------------------ a new prompt after a fix round is classified by the model
test('a new prompt after a fix round holds the next writer until signal --prompt-kind is recorded', async (t) => {
  const s = await session(t);
  await s.prompt('the discount is wrong as well');
  const held = await s.writer();
  refused(held, 'the writer after a new prompt', HELD);
  assert.match(reasonOf(held), /new\|followup\|reopened/, 'it names the three answers');
  const done = s.signal('followup');
  assert.equal(done.status, 0, done.stderr);
  allowed(await s.writer(), 'the writer after the classification');
});

test('the classification is for the prompt it answers: the next real prompt needs its own', async (t) => {
  const s = await session(t);
  await s.prompt('and the tax line too');
  assert.equal(s.signal('followup').status, 0);
  allowed(await s.writer(), 'after the first classification');
  await s.prompt('and the shipping line too');
  refused(await s.writer(), 'after a second prompt', HELD);
  assert.equal(s.signal('new').status, 0);
  allowed(await s.writer(), 'after the second classification');
});

test('the hook lets the signal command through', async (t) => {
  const s = await session(t);
  await s.prompt('and the tax line too');
  allowed(await s.bash('llm-orchestrator signal --prompt-kind followup'), 'the signal command');
});

test('a prompt before any fix round holds nothing, even one that says "still broken"', async (t) => {
  const s = await session(t, { rounds: 0 });
  await s.prompt('still broken, wtf');
  // No fix round has happened on a topic yet: the first writer is not held by a classification.
  allowed(await s.writer(), 'the first writer');
});

test('a message the harness generates is not a user prompt and holds nothing', async (t) => {
  const s = await session(t);
  await s.prompt('<task-notification>\n<task-id>a1</task-id>\n<status>completed</status>\n</task-notification>');
  allowed(await s.writer(), 'the writer after a harness message');
});

test('"da" or "continua" after a fix round still needs a classification, and a followup releases it', async (t) => {
  for (const word of ['da', 'continua']) {
    const s = await session(t);
    await s.prompt(word);
    refused(await s.writer(), `the writer after "${word}"`, HELD);
    const done = s.signal('followup');
    assert.equal(done.status, 0, done.stderr);
    allowed(await s.writer(), `the writer after "${word}" was classified followup`);
    await s.review();
    const [row] = await (async () => { assert.equal(decision(await s.close()), null); return s.history(); })();
    assert.ok(!(row.complaints > 0), `"${word}" does not reopen the topic`);
  }
});

// ------------------------------------------------------------------ the model's classification counts, in any language
test('signal --prompt-kind reopened marks the topic reopened in any language', async (t) => {
  // The gate does not judge the words: only the model's classification counts.
  for (const prompt of ['Ça ne marche toujours pas, le total est encore faux', 'Das Ergebnis ist immer noch falsch, bitte prüfen', 'Sigue fallando el total del carrito']) {
    const s = await session(t);
    await s.prompt(prompt);
    refused(await s.writer(), prompt, HELD);
    const done = s.signal('reopened');
    assert.equal(done.status, 0, done.stderr);
    allowed(await s.writer(), `the writer after "${prompt}" was classified reopened`);
    await s.review();
    allowed(await s.close(), 'close');
    const [row] = await s.history();
    assert.equal(row.complaints, 1, `${prompt}: the topic is reopened`);
    assert.ok(row.rounds >= 2, 'both fix rounds are counted');
  }
});

test('the same words classified followup do not reopen: the model decides, not the text', async (t) => {
  const s = await session(t);
  await s.prompt('Das Ergebnis ist immer noch falsch, bitte prüfen');
  assert.equal(s.signal('followup').status, 0);
  allowed(await s.writer(), 'the writer');
  await s.review();
  allowed(await s.close(), 'close');
  const [row] = await s.history();
  assert.ok(!(row.complaints > 0), 'a followup is not a complaint');
});

test('reopened with a prompt that matches no phrase needs no reason', async (t) => {
  const s = await session(t);
  await s.prompt('Ça ne marche toujours pas');
  const done = s.signal('reopened');
  assert.equal(done.status, 0, done.stderr);
});

test('signal --topic names the topic and an unknown topic is an error', async (t) => {
  const s = await session(t);
  await s.prompt('and the tax line too');
  const answer = await s.writer();
  refused(answer, 'the held writer', HELD);
  const key = /topic ([0-9a-f]{12})\b/.exec(reasonOf(answer))?.[1];
  assert.ok(key, `the refusal names the pending topic key: ${reasonOf(answer)}`);
  const unknown = s.signal('reopened', '--topic', '000000000000');
  assert.notEqual(unknown.status, 0, 'an unknown topic is refused');
  assert.match(unknown.stderr, /topic/i);
  const known = s.signal('reopened', '--topic', key);
  assert.equal(known.status, 0, known.stderr);
  allowed(await s.writer(), 'the writer after the classification');
});

// ------------------------------------------------------------------ the phrase list is a safety net, not the detector
test('followup with a matching safety-net phrase needs --reason', async (t) => {
  // English phrases only: the orchestrator has no complaint words of another language (the model maps the user's language).
  for (const [prompt, kind] of [['still broken, wtf', 'followup'], ['still not working', 'new'], ['it is not fixed', 'followup']]) {
    const s = await session(t);
    await s.prompt(prompt);
    refused(await s.writer(), prompt, HELD);
    const bare = s.signal(kind);
    assert.notEqual(bare.status, 0, `"${prompt}" as ${kind} without a reason`);
    assert.match(bare.stderr, /--reason/);
    refused(await s.writer(), `"${prompt}" is still unclassified`, HELD);
    const reasoned = s.signal(kind, '--reason', 'the user asks for the export as well, not that the fix failed');
    assert.equal(reasoned.status, 0, reasoned.stderr);
    allowed(await s.writer(), `the writer after "${prompt}" was classified ${kind} with a reason`);
  }
});

test('reopened with a matching safety-net phrase needs no reason', async (t) => {
  const s = await session(t);
  await s.prompt('still broken, wtf');
  const done = s.signal('reopened');
  assert.equal(done.status, 0, done.stderr);
  allowed(await s.writer(), 'the writer');
});

test('a short confirmation classified followup needs no reason', async (t) => {
  const s = await session(t);
  await s.prompt('da, continua');
  assert.equal(s.signal('followup').status, 0);
});

test('an empty --reason does not satisfy the safety net', async (t) => {
  const s = await session(t);
  await s.prompt('still broken');
  const done = s.signal('followup', '--reason', '  ');
  assert.notEqual(done.status, 0);
  assert.match(done.stderr, /--reason/);
});

test('signal rejects an unknown kind and a missing kind, naming the three answers', async (t) => {
  const s = await session(t);
  await s.prompt('and the tax line too');
  for (const args of [['signal', '--prompt-kind', 'complaint'], ['signal']]) {
    const bad = s.cli(args);
    assert.notEqual(bad.status, 0, args.join(' '));
    assert.match(bad.stderr, /new\|followup\|reopened/);
  }
});

// ------------------------------------------------------------------ nothing before a fix round
test('a complaint with no prior fix round is ignored', async (t) => {
  const s = await session(t, { rounds: 0 });
  await s.prompt('this is still broken');
  await s.signal('reopened');
  allowed(await s.writer(), 'the first writer');
  await s.review();
  allowed(await s.close(), 'close');
  const [row] = await s.history();
  assert.ok(!(row.complaints > 0), 'a topic with no fix round before the prompt is not reopened');
});

// ------------------------------------------------------------------ run close: hashed fields, no prompt text
test('run close writes rounds and hashed topic, no prompt text', async (t) => {
  const s = await session(t);
  await s.prompt('and the tax line too');
  assert.equal(s.signal('followup').status, 0);
  allowed(await s.writer(), 'the second round');
  await s.review();
  allowed(await s.close(), 'close');
  const [row] = await s.history();
  assert.equal(row.rounds, 2);
  assert.ok(row.topic.stems.length > 0);
  for (const hash of [...row.topic.stems, ...row.topic.files]) assert.match(hash, /^[0-9a-f]{12}$/);
  const line = JSON.stringify(row);
  for (const word of [...WORDS, 'discount', 'tax line']) assert.ok(!line.includes(word), `the row must not hold "${word}"`);
  assert.deepEqual(validate({ ...LEDGER_SCHEMA.$defs.historyLine, $defs: LEDGER_SCHEMA.$defs }, row), []);
});

test('the session state with signals still validates against the ledger schema', async (t) => {
  const s = await session(t);
  await s.prompt('and the tax line too');
  assert.equal(s.signal('reopened').status, 0);
  const saved = JSON.parse(await readFile(join(s.project, '.orchestrator-run', 'sessions', 's1.json'), 'utf8'));
  assert.deepEqual(validate({ ...LEDGER_SCHEMA.$defs.session, $defs: LEDGER_SCHEMA.$defs }, saved), []);
  assert.ok(!JSON.stringify(saved.signals ?? {}).includes('tax'), 'no prompt text in the signals state');
});

// ------------------------------------------------------------------ report
test('report prints rounds per topic and tokens per model', async (t) => {
  const base = await mkdtemp(join(tmpdir(), 'signals-report-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const project = join(base, 'project');
  await mkdir(join(project, '.orchestrator-run'), { recursive: true });
  await mkdir(join(project, '.git'), { recursive: true });
  const row = (topic, rounds, tokens, complaints = 0) => ({
    session: 's', task_id: null, task_type: 'BUG_FIX', trivial: false, reason: null, opened_at: '2026-12-03T09:00:00Z', closed_at: '2026-12-03T09:30:00Z',
    duration_s: 1800, rounds, complaints, review_failed: false, topic, tokens,
  });
  const hashes = (n) => ({ stems: [`${n}`.repeat(12)], files: [`${n}${n}${n}${n}${n}${n}aaaaaa`.slice(0, 12)] });
  await writeFile(join(project, '.orchestrator-run', 'history.jsonl'), `${[
    row(hashes(1), 3, { 'claude-opus-4-7': { input: 1200, output: 340, cache_read: 56000 } }, 1),
    row(hashes(2), 1, { 'claude-sonnet-5-5': { input: 700, output: 90, cache_read: 8000 } }),
  ].map((line) => JSON.stringify(line)).join('\n')}\n`);
  const run = spawnSync(process.execPath, [CLI_FILE, 'report', '--project', project], { encoding: 'utf8', env: { ...cleanEnv(), LLM_ORCHESTRATOR_STATE: join(base, 'state') }, cwd: project });
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /rounds[^\n]*\b3\b|\b3\b[^\n]*rounds/i, 'rounds of the first topic');
  assert.match(run.stdout, /\b111111111111\b/, 'the topic is named by its hash');
  for (const text of ['claude-opus-4-7', '1200', '340', '56000', 'claude-sonnet-5-5', '700', '90', '8000']) assert.ok(run.stdout.includes(text), `report shows ${text}`);
});

test('report on a project with no history exits 0 and says so', async (t) => {
  const base = await mkdtemp(join(tmpdir(), 'signals-report-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  await mkdir(join(base, '.git'), { recursive: true });
  const run = spawnSync(process.execPath, [CLI_FILE, 'report', '--project', base], { encoding: 'utf8', env: cleanEnv(), cwd: base });
  assert.equal(run.status, 0, run.stderr);
  assert.doesNotMatch(run.stderr, /at .*\.mjs:\d+/, 'no stack trace');
});
