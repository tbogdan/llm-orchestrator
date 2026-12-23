// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// Findings of the independent review of tasks 3 and 4: when the hold fires, which session `signal` answers,
// loop credit, tokens of subagents, and what the ledger and the session state may hold (keyed hashes, no prompt text).
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { handleHook, parseRoutingCalls } from '../lib/flow-gate.mjs';
import { requestPath } from '../lib/request-file.mjs';
import { priceTokens, usageWithSubagents } from '../lib/usage.mjs';
import { skippableIds } from '../lib/tool-use.mjs';

const CLI_FILE = fileURLToPath(new URL('../bin/llm-orchestrator.mjs', import.meta.url));
const T0 = Date.parse('2026-12-03T10:00:00Z');
const CLI = 'node "/rt/bin/llm-orchestrator.mjs"';
const TOOL_SKIPS = skippableIds().filter((id) => id !== 'review' && id !== 'delegation').join(',');
const FIRST = 'fix the checkout total rounding in the cart';
const RELATED = 'the checkout total rounding is still off in the cart';
const UNRELATED = 'rename the invoice footer logo';
const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('LLM_ORCHESTRATOR_')));
const decision = (answer) => answer?.hookSpecificOutput?.permissionDecision ?? null;
const reasonOf = (answer) => answer?.hookSpecificOutput?.permissionDecisionReason ?? '';
const HELD = /signal --prompt-kind/;

async function fixture(t) {
  const base = await mkdtemp(join(tmpdir(), 'signals-review-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const project = join(base, 'project');
  const state = join(base, 'state');
  await mkdir(join(project, '.git'), { recursive: true });
  const hookEnv = { LLM_ORCHESTRATOR_SKIP_TOOLS: TOOL_SKIPS, LLM_ORCHESTRATOR_STATE: state };
  let now = T0;
  let agents = 0;
  const cli = (args, env = {}) => spawnSync(process.execPath, [CLI_FILE, ...args, '--project', project], { encoding: 'utf8', env: { ...cleanEnv(), LLM_ORCHESTRATOR_STATE: state, ...env }, cwd: project });
  const open = (id) => {
    const send = (hook_event_name, extra = {}) => handleHook({ payload: { hook_event_name, session_id: id, cwd: project, ...extra }, project, env: hookEnv, home: '/nonexistent-home', cli: CLI, now: (now += 1000) });
    const pre = (tool_name, tool_input, extra = {}) => send('PreToolUse', { tool_name, tool_input, ...extra });
    const bash = (command, extra) => pre('Bash', { command }, extra);
    const s = {
      id, send, pre, bash,
      prompt: (text) => send('UserPromptSubmit', { prompt: text }),
      start: async () => { await bash('llm-orchestrator run start --type BUG_FIX --shards 1'); },
      async writer() {
        await bash('llm-orchestrator dispatch --task-type BUG_FIX --area none --phase fix --role backend-fixer');
        const answer = await pre('Agent', { subagent_type: 'llm-orchestrator:backend-fixer', prompt: `fix it. The user's request is in ${requestPath(project, id)}` });
        if (decision(answer) !== 'deny') await send('SubagentStart', { agent_id: `impl-${id}-${(agents += 1)}`, agent_type: 'llm-orchestrator:backend-fixer' });
        return answer;
      },
      async review() {
        const agent = { agent_id: `review-${id}-${(agents += 1)}`, agent_type: 'llm-orchestrator:code-reviewer' };
        await bash('llm-orchestrator dispatch --task-type BUG_FIX --area none --phase review --role code-reviewer');
        await pre('Agent', { subagent_type: agent.agent_type, prompt: `review it. The user's request is in ${requestPath(project, id)}` });
        await send('SubagentStart', agent);
        await bash('npm test', agent);
      },
      debug: () => pre('Skill', { skill: 'superpowers:systematic-debugging' }),
      close: (extra) => bash('llm-orchestrator run close', extra),
      signal: (kind, ...more) => cli(['signal', '--prompt-kind', kind, ...more], { LLM_ORCHESTRATOR_SESSION: id }),
    };
    return s;
  };
  /** A session with one fix round done on FIRST. */
  const worked = async (id, request = FIRST) => {
    const s = open(id);
    await s.prompt(request);
    await s.pre('Skill', { skill: 'orchestrate-core' });
    await s.start();
    assert.notEqual(decision(await s.writer()), 'deny');
    await s.debug();
    return s;
  };
  const history = async () => (await readFile(join(project, '.orchestrator-run', 'history.jsonl'), 'utf8').catch(() => '')).trim().split('\n').filter(Boolean).map((line) => JSON.parse(line));
  return { project, state, base, open, worked, cli, history };
}

/** A delivered topic: the fix round, a review, the close. Then a new run is open for the next request. */
async function delivered(t) {
  const f = await fixture(t);
  const s = await f.worked('s1');
  await s.review();
  assert.equal(decision(await s.close()), null);
  // The turn ends, as every harness reports it: what comes next is another request.
  await s.send('Stop');
  return { f, s };
}

// ------------------------------------------------------------------ M1: the hold is for work already delivered
test('a prompt that does not touch a delivered topic holds nothing', async (t) => {
  const { s } = await delivered(t);
  await s.prompt(UNRELATED);
  await s.start();
  assert.notEqual(decision(await s.writer()), 'deny', 'an unrelated request is not a continuation');
});

test('a prompt that shares the stems of a delivered topic holds the next writer, and new releases the topic for good', async (t) => {
  const { s } = await delivered(t);
  await s.prompt(RELATED);
  await s.start();
  const held = await s.writer();
  assert.equal(decision(held), 'deny');
  assert.match(reasonOf(held), HELD);
  assert.equal(s.signal('new').status, 0);
  assert.notEqual(decision(await s.writer()), 'deny');
  // The topic was classified new: a later prompt on the same words no longer holds.
  await s.prompt(RELATED);
  assert.notEqual(decision(await s.writer()), 'deny', 'a topic classified new stops holding');
});

test('the hold names the exact command, with the session it answers', async (t) => {
  const f = await fixture(t);
  const s = await f.worked('s1');
  await s.prompt('and the tax line too');
  const held = await s.writer();
  assert.match(reasonOf(held), /LLM_ORCHESTRATOR_SESSION=s1 node "\/rt\/bin\/llm-orchestrator\.mjs" signal --prompt-kind new\|followup\|reopened/);
});

// ------------------------------------------------------------------ M2 and M3: which session `signal` answers
test('with no session named and two sessions waiting, signal refuses and lists them', async (t) => {
  const f = await fixture(t);
  const a = await f.worked('s1');
  const b = await f.worked('s2');
  await a.prompt('and the tax line too');
  await b.prompt('and the tax line too');
  const bare = f.cli(['signal', '--prompt-kind', 'followup']);
  assert.notEqual(bare.status, 0);
  assert.match(bare.stderr, /s1/);
  assert.match(bare.stderr, /s2/);
  assert.match(bare.stderr, /LLM_ORCHESTRATOR_SESSION=/);
  assert.equal(f.cli(['signal', '--prompt-kind', 'followup'], { LLM_ORCHESTRATOR_SESSION: 's2' }).status, 0);
});

test('a named session with no state file falls back to the one session waiting and says which id it tried', async (t) => {
  const f = await fixture(t);
  const a = await f.worked('s1');
  await a.prompt('and the tax line too');
  const done = f.cli(['signal', '--prompt-kind', 'followup'], { LLM_ORCHESTRATOR_SESSION: 'not-the-hook-id' });
  assert.equal(done.status, 0, done.stderr);
  assert.match(done.stdout + done.stderr, /not-the-hook-id/);
  assert.notEqual(decision(await a.writer()), 'deny', 'the waiting session was released');
  const b = await f.worked('s2');
  await a.prompt('and the shipping line too');
  await b.prompt('and the shipping line too');
  const lost = f.cli(['signal', '--prompt-kind', 'followup'], { LLM_ORCHESTRATOR_SESSION: 'not-the-hook-id' });
  assert.notEqual(lost.status, 0, 'two sessions waiting: refused');
  assert.match(lost.stderr, /s1[\s\S]*s2|s2[\s\S]*s1/);
});

// ------------------------------------------------------------------ M4: loop credit
test('a command that can end the shell early makes every loop count once', () => {
  const call = 'llm-orchestrator dispatch --task-type FEATURE --phase implementation --role backend-fixer --area none';
  for (const guard of ['set -e', 'set -eu', 'set -o errexit', 'trap "exit 1" ERR', 'kill $$', 'exec true', 'exit 3']) {
    assert.equal(parseRoutingCalls(`${guard}; for i in a b c; do ${call}; done`).spend, 1, guard);
    assert.equal(parseRoutingCalls(`for i in a b c; do ${call}; done; ${guard}`).spend, 1, `${guard} after`);
  }
  assert.equal(parseRoutingCalls(`set -o pipefail; for i in a b c; do ${call}; done`).spend, 3, 'pipefail ends nothing');
});

test('`|| true` and `|| :` right after the call do not make the loop conditional', () => {
  const call = 'llm-orchestrator dispatch --task-type FEATURE --phase implementation --role backend-fixer --area none';
  assert.equal(parseRoutingCalls(`for i in a b c; do ${call} || true; done`).spend, 3);
  assert.equal(parseRoutingCalls(`for i in a b c; do ${call} || :; done`).spend, 3);
  assert.equal(parseRoutingCalls(`for i in a b c; do ${call} || exit 1; done`).spend, 1);
  assert.equal(parseRoutingCalls(`for i in a b c; do ${call} && echo ok; done`).spend, 1);
});

test('the loop bonus is capped at 10 for the whole command, not per loop or per call', () => {
  const call = 'llm-orchestrator dispatch --task-type FEATURE --phase implementation --role backend-fixer --area none';
  const items = Array.from({ length: 30 }, (_, i) => `i${i}`).join(' ');
  const two = parseRoutingCalls(`for i in ${items}; do ${call}; ${call}; done`).spend;
  assert.ok(two <= 2 + 10, `two calls in one loop: ${two}`);
  const loops = parseRoutingCalls(`for i in ${items}; do ${call}; done; for j in ${items}; do ${call}; done`).spend;
  assert.ok(loops <= 2 + 10, `two loops: ${loops}`);
});

// ------------------------------------------------------------------ M5: tokens of subagents, on the row of the closed run
/** The counts with the list price the record carries for a model the registry prices. */
/** A model's token counts without the request statistics (tests/usage-cache-write.test.mjs holds those). */
const bare = ({ requests, single_tool_requests, first_request_context, ...counts }) => counts;
const bareAll = (tokens) => Object.fromEntries(Object.entries(tokens).map(([model, counts]) => [model, bare(counts)]));
const priced = (model, counts) => ({ ...counts, usd_list_price: Number(priceTokens(model, counts).toFixed(6)) });
const line = (id, model, input, output, cache, at = '2026-12-03T10:05:00Z') => ({
  type: 'assistant', uuid: `u-${id}`, timestamp: at, message: { id, role: 'assistant', model, usage: { input_tokens: input, output_tokens: output, cache_read_input_tokens: cache } },
});

async function transcriptWithSubagents(base) {
  const directory = join(base, 'transcripts');
  await mkdir(join(directory, 'sess', 'subagents'), { recursive: true });
  const write = (path, lines) => writeFile(path, `${lines.map((entry) => JSON.stringify(entry)).join('\n')}\n`);
  await write(join(directory, 'sess.jsonl'), [line('m1', 'claude-opus-4-7', 100, 10, 1000), line('old', 'claude-opus-4-7', 5000, 5000, 5000, '2026-12-03T09:00:00Z')]);
  await write(join(directory, 'sess', 'subagents', 'agent-a.jsonl'), [line('s1', 'claude-sonnet-5-5', 30, 3, 300), line('s0', 'claude-sonnet-5-5', 9000, 9000, 9000, '2026-12-03T08:00:00Z')]);
  await write(join(directory, 'sess', 'subagents', 'agent-b.jsonl'), [line('s2', 'claude-sonnet-5-5', 20, 2, 200)]);
  return join(directory, 'sess.jsonl');
}

test('usageWithSubagents reads the subagent transcripts beside the main one, with the same since filter', async (t) => {
  const base = await mkdtemp(join(tmpdir(), 'usage-sub-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const path = await transcriptWithSubagents(base);
  const got = await usageWithSubagents(path, { since: Date.parse('2026-12-03T10:00:00Z') });
  assert.deepEqual(bareAll(got.subagents), { 'claude-sonnet-5-5': priced('claude-sonnet-5-5', { input: 50, output: 5, cache_read: 500 }) });
  assert.deepEqual(bare(got.tokens['claude-opus-4-7']), { input: 100, output: 10, cache_read: 1000 });
  assert.deepEqual(bare(got.tokens['claude-sonnet-5-5']), priced('claude-sonnet-5-5', { input: 50, output: 5, cache_read: 500 }), 'tokens are main plus subagents');
  assert.equal(await usageWithSubagents(join(base, 'missing.jsonl')), null);
});

test('run close puts tokens and tokens_subagents on the row of the run it closes', async (t) => {
  const f = await fixture(t);
  const s = await f.worked('s1');
  await s.review();
  const transcript_path = await transcriptWithSubagents(f.base);
  assert.equal(decision(await s.close({ transcript_path })), null);
  const rows = await f.history();
  const row = rows.at(-1);
  assert.ok(row.task_id, 'the row of the typed run');
  assert.deepEqual(bare(row.tokens['claude-sonnet-5-5']), priced('claude-sonnet-5-5', { input: 50, output: 5, cache_read: 500 }));
  assert.deepEqual(bareAll(row.tokens_subagents), { 'claude-sonnet-5-5': priced('claude-sonnet-5-5', { input: 50, output: 5, cache_read: 500 }) });
});

// ------------------------------------------------------------------ M6: keyed hashes, no prompt text at rest, a report without hashes
test('topic hashes are keyed with a per-install secret, and prompt text is only in 0600 files', async (t) => {
  const f = await fixture(t);
  const s = await f.worked('s1');
  await s.review();
  assert.equal(decision(await s.close()), null);
  const [row] = await f.history();
  const plain = (word) => createHash('sha256').update(word).digest('hex').slice(0, 12);
  for (const word of ['checkout', 'total', 'rounding', 'cart']) assert.ok(!row.topic.stems.includes(plain(word)), `${word} is not a plain sha256 stem`);
  assert.ok(row.topic.stems.length > 0);
  const key = join(f.state, 'signal-key');
  assert.equal((await stat(key)).mode & 0o777, 0o600);
  const secret = (await readFile(key, 'utf8')).trim();
  assert.ok(secret.length >= 32);
  assert.ok(!JSON.stringify(row).includes(secret), 'the secret is never in the ledger');
  // Mid-run, with a prompt waiting, the session state holds no readable request.
  // Setup: another session's work on the same request would make this a second round on the topic (the fix-loop breaker), so it works on another request.
  const open = await f.worked('s2', UNRELATED);
  await open.prompt('and the discount on the shipping line too');
  const saved = await readFile(join(f.project, '.orchestrator-run', 'sessions', 's2.json'), 'utf8');
  for (const word of ['checkout', 'discount', 'shipping']) assert.ok(!saved.includes(word), `the session state must not hold "${word}"`);
});

test('report prints the topic id and counts, never the stem or file hashes', async (t) => {
  const f = await fixture(t);
  await mkdir(join(f.project, '.orchestrator-run'), { recursive: true });
  const row = { session: 's', task_id: 't', task_type: 'BUG_FIX', trivial: false, reason: null, opened_at: '2026-12-03T09:00:00Z', closed_at: '2026-12-03T09:30:00Z', duration_s: 1, rounds: 2, complaints: 1, review_failed: false, topic: { stems: ['aaaaaaaaaaaa', 'bbbbbbbbbbbb'], files: ['cccccccccccc'] } };
  await writeFile(join(f.project, '.orchestrator-run', 'history.jsonl'), `${JSON.stringify(row)}\n`);
  const run = f.cli(['report']);
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /rounds 2/);
  assert.ok(!run.stdout.includes('bbbbbbbbbbbb') && !run.stdout.includes('cccccccccccc'), 'no further hashes');
  assert.doesNotMatch(run.stdout, /\bstems\b|\bfiles\b/);
});
