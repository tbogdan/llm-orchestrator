// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// Task 8: run lifecycle. A user prompt on another topic closes the open run as `rotated`; confirmations never do; a run
// that owes a review is not rotated; a run open longer than the registry's hours gets one note; a BUG_FIX run whose new
// request adds an interface is asked to re-type once. Everything goes through `handleHook`. Interfaces these tests fix
// (see the report): every note and the rotation notice arrive as `additionalContext` of the UserPromptSubmit answer.
//   rotation notice: says "rotated" and names `run start`; owes-review note: names `run close` and "review";
//   long-run note: says "hours" and names `run close`; re-type note: names FEATURE and "interface".
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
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
const HOUR = 3600 * 1000;
const CLI = 'node "/rt/bin/llm-orchestrator.mjs"';
const HOME = '/nonexistent-home';
const TOOL_SKIPS = skippableIds().filter((id) => id !== 'review' && id !== 'delegation').join(',');
const FIRST = 'fix the checkout total rounding in the cart';
const OTHER = 'rewrite the invoice renderer for the billing emails';

const decision = (answer) => answer?.hookSpecificOutput?.permissionDecision ?? null;
const reasonOf = (answer) => answer?.hookSpecificOutput?.permissionDecisionReason ?? '';
const allowed = (answer, what) => assert.notEqual(decision(answer), 'deny', `${what} must be allowed, but was refused: ${reasonOf(answer)}`);
const said = (answer) => answer?.hookSpecificOutput?.additionalContext ?? '';

/** A BUG_FIX session on Claude Code: the request typed, the run open, one fix round started. */
async function session(t, { edited = false } = {}) {
  const base = await mkdtemp(join(tmpdir(), 'run-lifecycle-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const project = join(base, 'project');
  await mkdir(join(project, '.git'), { recursive: true });
  const hookEnv = { LLM_ORCHESTRATOR_SKIP_TOOLS: TOOL_SKIPS, LLM_ORCHESTRATOR_STATE: join(base, 'state') };
  let now = T0;
  const send = (hook_event_name, extra = {}) => handleHook({
    payload: { hook_event_name, session_id: 's1', cwd: project, ...extra }, project, env: hookEnv, home: HOME, cli: CLI, now: (now += 1000),
  });
  const pre = (tool_name, tool_input, extra = {}) => send('PreToolUse', { tool_name, tool_input, ...extra });
  const bash = (command, extra) => pre('Bash', { command }, extra);
  const implementer = { agent_id: 'impl-1', agent_type: 'llm-orchestrator:backend-fixer' };
  const s = {
    project, bash, send,
    prompt: (text) => send('UserPromptSubmit', { prompt: text }),
    advance: (ms) => { now += ms; },
    /** The session model's classification of the last prompt, through the real CLI. */
    signal: (kind) => spawnSync(process.execPath, [CLI_FILE, 'signal', '--prompt-kind', kind, '--project', project],
      { encoding: 'utf8', env: { ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('LLM_ORCHESTRATOR_'))), LLM_ORCHESTRATOR_STATE: join(base, 'state'), LLM_ORCHESTRATOR_SESSION: 's1' }, cwd: project }),
    /** The open run of the session, or null. */
    async run() {
      const saved = JSON.parse(await readFile(join(project, '.orchestrator-run', 'sessions', 's1.json'), 'utf8'));
      return saved.run ?? null;
    },
    async history() {
      const text = await readFile(join(project, '.orchestrator-run', 'history.jsonl'), 'utf8').catch(() => '');
      return text.trim().split('\n').filter(Boolean).map((line) => JSON.parse(line));
    },
    async review() {
      const agent = { agent_id: 'review-1', agent_type: 'llm-orchestrator:code-reviewer' };
      allowed(await bash('llm-orchestrator dispatch --task-type BUG_FIX --area none --phase review --role code-reviewer'), 'the review dispatch');
      allowed(await pre('Agent', { subagent_type: agent.agent_type, prompt: `review it. The user's request is in ${requestPath(project, 's1')}` }), 'the reviewer start');
      await send('SubagentStart', agent);
      allowed(await bash('npm test', agent), 'the reviewer check');
    },
    close: () => bash('llm-orchestrator run close'),
  };
  await s.prompt(FIRST);
  allowed(await pre('Skill', { skill: 'orchestrate-core' }), 'loading the skill');
  allowed(await bash('llm-orchestrator run start --type BUG_FIX --shards 1'), 'run start');
  allowed(await bash('llm-orchestrator dispatch --task-type BUG_FIX --area none --phase fix --role backend-fixer'), 'the dispatch');
  allowed(await pre('Agent', { subagent_type: implementer.agent_type, prompt: `fix it. The user's request is in ${requestPath(project, 's1')}` }), 'the writer');
  await send('SubagentStart', implementer);
  if (edited) allowed(await pre('Edit', { file_path: join(project, 'src', 'cart.mjs'), old_string: 'a', new_string: 'b' }, implementer), 'the writer\'s edit');
  return s;
}

// ------------------------------------------------------------------ rotation
test('a prompt on another topic only asks for the classification; `signal --prompt-kind new` closes the run as rotated and asks for a new start', async (t) => {
  const s = await session(t);
  const answer = await s.prompt(OTHER);
  assert.match(said(answer), /signal --prompt-kind new/, 'the model is asked to classify it');
  assert.doesNotMatch(said(answer), /rotated/i, 'the words alone close nothing');
  assert.notEqual(await s.run(), null, 'the run is still open');
  assert.deepEqual(await s.history(), []);
  const done = s.signal('new');
  assert.equal(done.status, 0, done.stderr);
  assert.match(done.stdout, /rotated/i, 'the answer says the run was rotated');
  assert.match(done.stdout, /run start/, 'and asks for a new run');
  assert.equal(await s.run(), null, 'no run is open any more');
  const rows = await s.history();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].closed_by, 'rotated');
  assert.equal(rows[0].task_type, 'BUG_FIX');
  assert.deepEqual(validate({ ...LEDGER_SCHEMA.$defs.historyLine, $defs: LEDGER_SCHEMA.$defs }, rows[0]), []);
  for (const word of ['invoice', 'renderer', 'billing', 'checkout']) assert.ok(!JSON.stringify(rows[0]).includes(word), `the row must not hold "${word}"`);
  allowed(await s.bash('llm-orchestrator run start --type FEATURE --shards 1'), 'the new run');
});

test('followup and reopened never rotate, and a complaint in another language is not rotated without the classification', async (t) => {
  for (const [text, kind] of [[OTHER, 'followup'], [OTHER, 'reopened'], /* sample input; the orchestrator has no lexicon */ ['Das Ergebnis ist immer noch falsch, bitte prüfen', 'reopened']]) {
    const s = await session(t);
    const answer = await s.prompt(text);
    assert.doesNotMatch(said(answer), /rotated/i, text);
    assert.notEqual(await s.run(), null, `"${text}" alone keeps the run open`);
    assert.equal(s.signal(kind).status, 0);
    assert.notEqual(await s.run(), null, `${kind} keeps the run open`);
    assert.deepEqual(await s.history(), [], `${kind} writes no row`);
  }
});

test('a longer message that adds to the same topic does not rotate', async (t) => {
  const s = await session(t);
  const answer = await s.prompt('the checkout total rounding in the cart is also off by a cent');
  assert.doesNotMatch(said(answer), /rotated/i);
  assert.doesNotMatch(said(answer), /FEATURE/, 'no interface is added, so no re-type either');
  assert.notEqual(await s.run(), null, 'the run is still open');
  assert.deepEqual(await s.history(), []);
});

// The confirmations are English: the orchestrator has no confirmation words of another language (the model maps them).
test('"yes" / "continue" and other confirmations of four words or fewer never rotate', async (t) => {
  for (const text of ['yes', 'continue', 'yes, continue', 'ok do the same', 'ship it to staging']) {
    const s = await session(t);
    const answer = await s.prompt(text);
    assert.doesNotMatch(said(answer), /rotated/i, `"${text}"`);
    assert.notEqual(await s.run(), null, `"${text}" keeps the run open`);
    assert.deepEqual(await s.history(), [], `"${text}" writes no row`);
  }
});

test('"yes, and do X" is a new request when X is a new topic, and so is a short message naming a new file', async (t) => {
  for (const text of ['yes, and do invoice renderer billing emails', 'yes, fix src/billing/invoice.mjs']) {
    const s = await session(t);
    const answer = await s.prompt(text);
    assert.match(said(answer), /signal --prompt-kind new/, `"${text}"`);
    assert.equal(s.signal('new').status, 0);
    assert.equal((await s.history())[0]?.closed_by, 'rotated', `"${text}"`);
  }
});

// ------------------------------------------------------------------ a run that owes a review
test('a run that owes a review is not rotated; one note asks to close it first', async (t) => {
  const s = await session(t, { edited: true });
  const first = await s.prompt(OTHER);
  assert.doesNotMatch(said(first), /rotated/i, 'the run is not rotated');
  assert.doesNotMatch(said(first), /signal --prompt-kind new/, 'a run that owes a review is not offered a rotation');
  assert.match(said(first), /run close/, 'the note asks to close the run first');
  assert.match(said(first), /review/i, 'and says the review is owed');
  assert.notEqual(await s.run(), null, 'the run stays open');
  assert.deepEqual(await s.history(), [], 'nothing is written');
  const second = await s.prompt('rewrite the invoice renderer for the billing emails now');
  assert.doesNotMatch(said(second), /run close/, 'the note is said once');
  assert.notEqual(await s.run(), null, 'the run still stays open');
});

// ------------------------------------------------------------------ long-run note
test('a run open longer than 8 hours gets one note', async (t) => {
  const s = await session(t);
  s.advance(HOUR);
  assert.doesNotMatch(said(await s.prompt('yes')), /hours/i, 'an hour in, nothing');
  s.advance(9 * HOUR);
  const note = said(await s.prompt('continue'));
  assert.match(note, /hours/i, 'the note says how long it has been open');
  assert.match(note, /run close/, 'and says what to do');
  assert.doesNotMatch(said(await s.prompt('ok')), /hours/i, 'once only');
  assert.notEqual(await s.run(), null, 'a note does not close the run');
});

// ------------------------------------------------------------------ re-type
test('a BUG_FIX run whose new request adds an interface is asked to re-type once', async (t) => {
  const s = await session(t);
  const first = await s.prompt('checkout total rounding cart: function exportCart(items) must also exist');
  assert.match(said(first), /FEATURE/, 'it names the type to use');
  assert.match(said(first), /interface/i, 'and why');
  assert.doesNotMatch(said(first), /rotated/i, 'it is the same topic, so no rotation');
  assert.notEqual(await s.run(), null);
  const again = await s.prompt('checkout total rounding cart: class CartExporter { } as well');
  assert.doesNotMatch(said(again), /FEATURE/, 'asked once');
});
