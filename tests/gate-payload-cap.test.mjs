// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// bin/gate.mjs parses a hook payload up to MAX_HOOK_PAYLOAD_BYTES (lib/review-tokens.mjs). A reviewer's message within
// REVIEW_MESSAGE_LIMIT always fits, however it is encoded. Past the cap: every SubagentStop with an agent id is handled as an
// end whose message is past the limit (`overLimitPayload`), so a reviewer's end is owed over_limit for the same agent and
// another agent's end is recorded as a stop; every other payload fails open (exit 0, no answer, no entry), and the gate stops
// reading as soon as the event name shows it is no SubagentStop.
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { handleHook } from '../lib/flow-gate.mjs';
import { runDecisions } from '../lib/decisions.mjs';
import { LEDGER_DIRECTORY } from '../lib/project-root.mjs';
import { hookSniffer, MAX_HOOK_PAYLOAD_BYTES, overLimitMessage, overLimitPayload, REVIEW_MESSAGE_LIMIT, SNIFF_KEY_MAX, SNIFF_KEY_RAW_MAX, SNIFF_KEYS, SNIFF_VALUE_MAX } from '../lib/review-tokens.mjs';
import { sessionFileName } from '../lib/session-signals.mjs';
import { skippableIds } from '../lib/tool-use.mjs';

const GATE = join(dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'gate.mjs');
const CLI = 'node "/rt/bin/llm-orchestrator.mjs"';
const ORCHESTRATOR = join(dirname(GATE), 'llm-orchestrator.mjs');
const SKIPS = skippableIds().filter((id) => id !== 'review' && id !== 'delegation').join(',');
const GIT_ENV = { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@invalid' };
const IMPLEMENTER = { agent_id: 'impl-1', agent_type: 'llm-orchestrator:backend-fixer' };
const REVIEWER_TYPE = 'llm-orchestrator:code-reviewer';
const CLI_TIMEOUT_MS = 20_000;
const HEAD = 'verdict: BLOCK\n';
const CJK = String.fromCodePoint(0x4E00);
const CONTROL = String.fromCodePoint(1);

const decision = (answer) => answer?.hookSpecificOutput?.permissionDecision ?? null;
const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(LLM_ORCHESTRATOR_|GIT_|CLAUDE)/.test(name)));
/** A JSON object written in the order of `pairs`, so a test chooses where each field stands. */
const json = (pairs) => `{${pairs.map(([key, value]) => `${JSON.stringify(key)}:${JSON.stringify(value)}`).join(',')}}`;
/** Python's ensure_ascii: every unit past ASCII written as \uXXXX. */
const ensureAscii = (text) => text.replace(/[\u0080-\uffff]/g, (unit) => `\\u${unit.charCodeAt(0).toString(16).padStart(4, '0')}`);
/** A message of exactly `size` units: a BLOCK line first, then copies of one character. */
const messageOf = (size, filler = 'a') => HEAD + filler.repeat(size - HEAD.length);

function git(cwd, ...args) {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8', env: { ...cleanEnv(), ...GIT_ENV } });
  if (result.status) throw new Error(result.stderr);
  return result.stdout;
}

async function put(root, rel, content) {
  await mkdir(dirname(join(root, rel)), { recursive: true });
  await writeFile(join(root, rel), content);
}

/** A REFACTOR run with a change in it, open in a git repository on an isolated state root. */
async function session(t) {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'gate-payload-cap-')));
  t.after(() => rm(base, { recursive: true, force: true }));
  const id = 's1';
  const project = join(base, 'project');
  const home = join(base, 'home');
  const state = join(base, 'state');
  await mkdir(home, { recursive: true });
  await put(project, 'src/a.mjs', 'export const a = 1;\n');
  await put(project, 'package.json', '{ "name": "fixture", "version": "1.0.0", "scripts": { "test": "node --test" } }\n');
  git(project, 'init', '-q', '-b', 'main');
  git(project, 'add', '-A');
  git(project, 'commit', '-q', '-m', 'init');
  const env = { LLM_ORCHESTRATOR_STATE: state, LLM_ORCHESTRATOR_SKIP_TOOLS: SKIPS, ...GIT_ENV, PATH: process.env.PATH };
  let now = Date.now();
  let calls = 0;
  const send = (hook_event_name, extra = {}) => handleHook({
    payload: { hook_event_name, session_id: id, cwd: project, ...extra },
    project, env, home, cli: CLI, now: (now = Math.max(Date.now(), now + 1000)), readDeadline: 60_000,
  });
  const pre = (tool_name, tool_input, extra = {}) => send('PreToolUse', { tool_name, tool_input, tool_use_id: `${id}-u${++calls}`, ...extra });
  const sh = async (command, extra = {}) => {
    const callId = `${id}-b${++calls}`;
    const answer = await send('PreToolUse', { tool_name: 'Bash', tool_input: { command }, tool_use_id: callId, ...extra });
    if (decision(answer) !== 'deny') await send('PostToolUse', { tool_name: 'Bash', tool_input: { command }, tool_response: { stdout: '', stderr: '', interrupted: false }, tool_use_id: callId, ...extra });
    return answer;
  };
  await pre('Skill', { skill: 'orchestrate-core' });
  await sh('llm-orchestrator run start --type REFACTOR --shards 1');
  const cliEnv = { ...cleanEnv(), ...GIT_ENV, PATH: process.env.PATH, HOME: home, LLM_ORCHESTRATOR_STATE: state, LLM_ORCHESTRATOR_SKIP_TOOLS: SKIPS, CLAUDE_PROJECT_DIR: project };
  const started = spawnSync(process.execPath, [ORCHESTRATOR, 'run', 'start', '--type', 'REFACTOR', '--shards', '1'], { cwd: project, encoding: 'utf8', env: { ...cliEnv, LLM_ORCHESTRATOR_SESSION: id } });
  assert.equal(started.status, 0, started.stderr);
  await send('SubagentStart', IMPLEMENTER);
  await pre('Edit', { file_path: join(project, 'src/a.mjs'), old_string: '1', new_string: '2' }, IMPLEMENTER);
  await put(project, 'src/a.mjs', 'export const a = 2;\n');
  await send('SubagentStop', IMPLEMENTER);
  return {
    id, project, base,
    /** A subagent transcript of `calls` assistant lines under the test's tmp base, each with one tool use and its usage: its path. */
    async transcript(name, calls = 3) {
      const path = join(base, `${name}.jsonl`);
      const lines = Array.from({ length: calls }, (_, index) => JSON.stringify({ type: 'assistant', message: { id: `m${index}`, model: 'claude-test', content: [{ type: 'tool_use', id: `tu${index}`, name: 'Bash', input: {} }], usage: { input_tokens: 10, output_tokens: 5 } } }));
      await writeFile(path, `${lines.join('\n')}\n`);
      return path;
    },
    /** A reviewer dispatched and started: its `{ agent_id, agent_type }`. */
    async reviewer() {
      const reviewer = { agent_id: `review-${++calls}`, agent_type: REVIEWER_TYPE };
      await sh('llm-orchestrator dispatch --task-type REFACTOR --area none --phase review --role code-reviewer');
      await pre('Agent', { subagent_type: REVIEWER_TYPE, prompt: 'review' });
      await send('SubagentStart', reviewer);
      return reviewer;
    },
    /**
     * `text` on the stdin of bin/gate.mjs, written in `parts` equal pieces (or cut at the byte offsets `parts` lists) with a
     * pause between: `{ status, signal, stdout }`.
     */
    gate(text, parts = 1) {
      return new Promise((resolve, reject) => {
        const child = spawn(process.execPath, [GATE], { env: cliEnv, stdio: ['pipe', 'pipe', 'pipe'] });
        const timer = setTimeout(() => child.kill('SIGKILL'), CLI_TIMEOUT_MS);
        let stdout = '';
        child.stdout.setEncoding('utf8').on('data', (data) => { stdout += data; });
        child.stdin.on('error', () => {}); // the gate may stop reading early (fail open)
        child.on('error', reject);
        child.on('close', (status, signal) => { clearTimeout(timer); resolve({ status, signal, stdout }); });
        const bytes = Buffer.from(text, 'utf8');
        const size = Math.ceil(bytes.length / (Array.isArray(parts) ? 1 : parts));
        const cuts = Array.isArray(parts) ? [...parts, bytes.length] : Array.from({ length: parts }, (_, index) => Math.min(bytes.length, (index + 1) * size));
        let at = 0;
        const next = () => {
          if (!cuts.length || child.stdin.destroyed) return child.stdin.end();
          const to = cuts.shift();
          child.stdin.write(bytes.subarray(at, at = to));
          setTimeout(next, 30);
        };
        next();
      });
    },
    entries: () => runDecisions(project, { session: id }),
    /** This session's open run as the gate keeps it (`run` of the session state). */
    run: async () => JSON.parse(await readFile(join(project, LEDGER_DIRECTORY, 'sessions', sessionFileName(id)), 'utf8')).run ?? null,
    /** The reviewer entries (`verdict` or `owed`) written since `before` entries. */
    async ends(before = 0) {
      return (await runDecisions(project, { session: id })).slice(before).filter((entry) => entry?.by === 'reviewer');
    },
  };
}

const stop = (s, reviewer, message) => json([['hook_event_name', 'SubagentStop'], ['session_id', s.id], ['cwd', s.project], ['agent_id', reviewer.agent_id], ['agent_type', reviewer.agent_type], ['last_assistant_message', message]]);

test('within the cap: a message of exactly the limit is read, worst-case encodings too, and one unit more is owed', async (t) => {
  const s = await session(t);
  const cases = [
    ['a at the limit', (r) => stop(s, r, messageOf(REVIEW_MESSAGE_LIMIT))],
    ['U+0001 escaped at the limit', (r) => stop(s, r, messageOf(REVIEW_MESSAGE_LIMIT, CONTROL))],
    ['CJK ensure_ascii at the limit', (r) => ensureAscii(stop(s, r, messageOf(REVIEW_MESSAGE_LIMIT, CJK)))],
  ];
  for (const [name, build] of cases) {
    const reviewer = await s.reviewer();
    const before = (await s.entries()).length;
    const payload = build(reviewer);
    assert.ok(Buffer.byteLength(payload, 'utf8') <= MAX_HOOK_PAYLOAD_BYTES, `${name}: the payload fits the cap`);
    const result = await s.gate(payload);
    assert.equal(result.status, 0, name);
    const ends = await s.ends(before);
    assert.equal(ends.length, 1, `${name}: one reviewer entry`);
    assert.equal(ends[0].kind, 'verdict', name);
    assert.equal(ends[0].verdict, 'BLOCK', name);
  }
  const reviewer = await s.reviewer();
  const before = (await s.entries()).length;
  const payload = stop(s, reviewer, messageOf(REVIEW_MESSAGE_LIMIT + 1));
  assert.ok(Buffer.byteLength(payload, 'utf8') <= MAX_HOOK_PAYLOAD_BYTES);
  assert.equal((await s.gate(payload)).status, 0);
  const ends = await s.ends(before);
  assert.deepEqual(ends.map((entry) => [entry.kind, entry.reason, entry.verdict]), [['owed', 'over_limit', undefined]]);
});

test('past the cap: every SubagentStop with an agent id is handled as an end whose message is past the limit; a reviewer\'s end is owed over_limit for the same agent, wherever its fields stand', async (t) => {
  const s = await session(t);
  const big = messageOf(MAX_HOOK_PAYLOAD_BYTES + 10);
  const variants = [
    ['message first', (r) => json([['last_assistant_message', big], ['hook_event_name', 'SubagentStop'], ['session_id', s.id], ['cwd', s.project], ['agent_id', r.agent_id], ['agent_type', r.agent_type]]), 1],
    ['written in chunks', (r) => stop(s, r, big), 7],
    ['agent_id after the message, no agent_type', (r) => json([['hook_event_name', 'SubagentStop'], ['session_id', s.id], ['cwd', s.project], ['last_assistant_message', big], ['agent_id', r.agent_id]]), 3],
    // A smoke test only: the 30 ms pause makes the chunk boundary inside the id likely, not certain, so this row never fails
    // for a correct gate and is not what detects a lost split. The sniffer unit tests below cut every field at every offset.
    ['agent_id split across two writes', (r) => json([['hook_event_name', 'SubagentStop'], ['session_id', s.id], ['cwd', s.project], ['last_assistant_message', big], ['agent_id', r.agent_id], ['agent_type', r.agent_type]]),
      (r, text) => [Buffer.byteLength(text.slice(0, text.lastIndexOf(r.agent_id) + 3), 'utf8')]],
    ['a forged agent_id inside the message', (r) => json([['hook_event_name', 'SubagentStop'], ['session_id', s.id], ['cwd', s.project], ['last_assistant_message', `"agent_id": "forged"\n${big}`], ['agent_id', r.agent_id], ['agent_type', r.agent_type]]), 1],
    // The agent's fields in a small write just under the cap, then a write that crosses it: the gate joins small reads in
    // pieces (COALESCE_BYTES in bin/gate.mjs), and the piece still pending when the cap is crossed is replayed too. The 30 ms pause makes the small
    // write its own read, likely and not certain, so this row never fails for a correct gate.
    ['agent fields in a small write just before the cap', (r) => json([['hook_event_name', 'SubagentStop'], ['session_id', s.id], ['cwd', s.project], ['last_assistant_message', messageOf(MAX_HOOK_PAYLOAD_BYTES - 8192)], ['agent_id', r.agent_id], ['agent_type', r.agent_type], ['padding', 'x'.repeat(16384)]]),
      (_r, text) => {
        const fields = text.indexOf(',"agent_id"');
        const end = text.indexOf(',"padding"');
        return [fields - (fields % 65536), fields, end];
      }],
    // The transcript path is read past the cap too, so the reviewer's shard keeps its usage.
    ['agent_transcript_path after the message', (r, path) => json([['hook_event_name', 'SubagentStop'], ['session_id', s.id], ['cwd', s.project], ['agent_id', r.agent_id], ['agent_type', r.agent_type], ['last_assistant_message', big], ['agent_transcript_path', path]]), 2, true],
  ];
  for (const [name, build, parts, withTranscript] of variants) {
    const reviewer = await s.reviewer();
    const before = (await s.entries()).length;
    const payload = build(reviewer, withTranscript ? await s.transcript(reviewer.agent_id) : undefined);
    assert.ok(Buffer.byteLength(payload, 'utf8') > MAX_HOOK_PAYLOAD_BYTES, `${name}: the payload passes the cap`);
    const result = await s.gate(payload, typeof parts === 'function' ? parts(reviewer, payload) : parts);
    assert.equal(result.status, 0, name);
    assert.equal(result.stdout, '', `${name}: nothing is said to a subagent's end`);
    const ends = await s.ends(before);
    assert.deepEqual(ends.map((entry) => [entry.kind, entry.reason]), [['owed', 'over_limit']], `${name}: the end is owed over_limit`);
    if (withTranscript) assert.equal((await s.run()).shards.at(-1).tool_calls, 3, `${name}: the shard counts the transcript's tool calls`);
    // The same agent: its next end, read whole, carries the same agent hash.
    const after = (await s.entries()).length;
    assert.equal((await s.gate(stop(s, reviewer, 'verdict: BLOCK'))).status, 0);
    const control = await s.ends(after);
    assert.equal(control.length, 1, `${name}: the control end is recorded`);
    assert.equal(ends[0].agent, control[0].agent, `${name}: the owed end names the reviewer`);
  }
});

test('past the cap: the SubagentStop of an agent that is no reviewer is recorded as a stop, with no reviewer entry', async (t) => {
  const s = await session(t);
  const pad = 'x'.repeat(MAX_HOOK_PAYLOAD_BYTES + 10);
  // Two agents, one stop each: a second stop of the same agent with no start between is the same lifecycle.
  // The first stop names its transcript (read past the cap, so the shard keeps its usage); the second names none.
  for (const [round, agent, transcript] of [[1, 'impl-2', await s.transcript('agent-impl')], [2, 'impl-3', null]]) {
    const path = transcript ? [['agent_transcript_path', transcript]] : [];
    const payload = json([['hook_event_name', 'SubagentStop'], ['session_id', s.id], ['cwd', s.project], ['agent_id', agent], ['agent_type', 'llm-orchestrator:backend-fixer'], ['last_assistant_message', pad], ...path]);
    const before = (await s.entries()).length;
    const shards = (await s.run())?.shards?.length;
    assert.ok(Number.isInteger(shards), `round ${round}: the session run is read`);
    const result = await s.gate(payload, 2);
    assert.equal(result.signal, null, `round ${round}: no hang`);
    assert.equal(result.status, 0, `round ${round}`);
    assert.equal(result.stdout, '', `round ${round}: nothing is said to a subagent's end`);
    assert.deepEqual(await s.ends(before), [], `round ${round}: no reviewer entry`);
    const run = await s.run();
    assert.equal(run.shards.length, shards + 1, `round ${round}: the stop is recorded as a shard`);
    const shard = run.shards.at(-1);
    if (transcript) {
      assert.equal(shard.tool_calls, 3, `round ${round}: the shard counts the transcript's tool calls`);
      assert.ok(shard.tokens?.['claude-test'], `round ${round}: the shard carries the transcript's tokens`);
    } else {
      assert.equal('tool_calls' in shard, false, `round ${round}: no transcript, no tool_calls`);
      assert.equal('tokens' in shard, false, `round ${round}: no transcript, no tokens`);
    }
  }
});

test('overLimitPayload: only a SubagentStop with an agent id stands for an end past the limit', () => {
  const found = { hook_event_name: 'SubagentStop', agent_id: 'a1', agent_type: 'llm-orchestrator:code-reviewer', session_id: 's', cwd: '/p' };
  assert.deepEqual(overLimitPayload(found), { ...found, last_assistant_message: overLimitMessage('a1') });
  assert.ok(overLimitPayload(found).last_assistant_message.length > REVIEW_MESSAGE_LIMIT, 'its message is past the limit');
  assert.deepEqual(overLimitPayload({ hook_event_name: 'SubagentStop', agent_id: 'a1' }), { hook_event_name: 'SubagentStop', agent_id: 'a1', last_assistant_message: overLimitMessage('a1') }, 'an absent field stays absent');
  for (const event of ['PreToolUse', 'PostToolUse', 'Stop', 'UserPromptSubmit', 'SubagentStart', undefined]) {
    assert.equal(overLimitPayload({ ...found, hook_event_name: event }), null, `${event ?? 'no event name'}: fails open`);
  }
  assert.equal(overLimitPayload({ hook_event_name: 'SubagentStop', agent_type: 'llm-orchestrator:code-reviewer' }), null, 'no agent id: fails open');
  assert.equal(overLimitPayload({}), null);
  // The transcript path is carried when it was read, so the shard keeps its usage; absent when it was not.
  const path = '/nonexistent-home/.claude/projects/p/agent-a1.jsonl';
  assert.equal(overLimitPayload({ ...found, agent_transcript_path: path }).agent_transcript_path, path, 'the transcript path is carried');
  assert.equal('agent_transcript_path' in overLimitPayload(found), false, 'no path read: none carried');
  assert.equal(overLimitPayload({ hook_event_name: 'SubagentStop', agent_transcript_path: path }), null, 'a path with no agent id: fails open');
});

/** The fields hookSniffer reads from `chunks` (strings as UTF-8, or Buffers) fed in order, and what each `feed` returned. */
function sniffed(...chunks) {
  const sniff = hookSniffer();
  const flags = chunks.map((chunk) => sniff.feed(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, 'utf8')));
  return { found: { ...sniff.found }, flags };
}
/** `bytes` cut at the byte offsets `cuts` (ascending), as chunks. */
const cutBytes = (bytes, cuts) => [0, ...cuts].map((from, index) => bytes.subarray(from, index < cuts.length ? cuts[index] : bytes.length));
/** mulberry32: a seeded generator of numbers in [0, 1), so a failing payload is the same on every run. */
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const SPACED_PATH = '/Users/x y/.claude/projects/p/agent-1.jsonl';
const SNIFF_FIELDS = { hook_event_name: 'SubagentStop', session_id: 's-1', cwd: '/p q', agent_type: REVIEWER_TYPE, agent_id: 'review-7', agent_transcript_path: SPACED_PATH };
/** A payload with every field SNIFF_KEYS names, some before and some after a long message (quotes, escapes, a forged key). */
const SNIFF_PAYLOAD = json([
  ['hook_event_name', SNIFF_FIELDS.hook_event_name], ['session_id', SNIFF_FIELDS.session_id], ['cwd', SNIFF_FIELDS.cwd],
  ['last_assistant_message', `a "quoted" \\ line\n"agent_id": "forged"\n${'m'.repeat(1500)}${CJK}`],
  ['agent_type', SNIFF_FIELDS.agent_type], ['agent_id', SNIFF_FIELDS.agent_id], ['agent_transcript_path', SNIFF_FIELDS.agent_transcript_path],
]);

test('hookSniffer: the whole payload gives every field a parse gives; the key bounds fit every key SNIFF_KEYS names', () => {
  assert.deepEqual(Object.keys(SNIFF_FIELDS).sort(), [...SNIFF_KEYS].sort(), 'the fixture names every sniffed key');
  assert.deepEqual(sniffed(SNIFF_PAYLOAD).found, SNIFF_FIELDS);
  const parsed = JSON.parse(SNIFF_PAYLOAD);
  for (const key of SNIFF_KEYS) assert.equal(sniffed(SNIFF_PAYLOAD).found[key], parsed[key], `${key}: as a parse reads it`);
  assert.equal(SNIFF_KEY_MAX, Math.max(...SNIFF_KEYS.map((key) => key.length)), 'SNIFF_KEY_MAX is the longest key');
  assert.equal(SNIFF_KEY_RAW_MAX, 6 * SNIFF_KEY_MAX, 'a key written with every character escaped (\\uXXXX) fits');
  assert.ok(SNIFF_VALUE_MAX >= 1000, 'a transcript path under a deep home directory fits');
});

test('hookSniffer: a payload cut at any one byte, or fed one byte at a time, reads the same fields', () => {
  const bytes = Buffer.from(SNIFF_PAYLOAD, 'utf8');
  const whole = sniffed(bytes).found;
  for (let at = 0; at <= bytes.length; at += 1) assert.deepEqual(sniffed(...cutBytes(bytes, [at])).found, whole, `cut at byte ${at}`);
  assert.deepEqual(sniffed(...Array.from({ length: bytes.length }, (_, index) => bytes.subarray(index, index + 1))).found, whole, 'one byte per chunk');
});

test('hookSniffer: agent_id and agent_transcript_path cut inside the key, between key and value, inside the value and before its closing quote', () => {
  const bytes = Buffer.from(SNIFF_PAYLOAD, 'utf8');
  for (const key of ['agent_id', 'agent_transcript_path']) {
    const value = SNIFF_FIELDS[key];
    const start = SNIFF_PAYLOAD.indexOf(`"${key}":"${value}"`);
    assert.ok(start > 0, `${key}: the fixture holds the field`);
    // The message holds a CJK character, so string offsets and byte offsets differ after it: measure in bytes.
    const at = Buffer.byteLength(SNIFF_PAYLOAD.slice(0, start), 'utf8');
    const keyEnd = at + key.length + 2;
    const valueStart = keyEnd + 2;
    const cuts = [
      ['inside the key name', at + 5],
      ['after the key\'s opening quote', at + 1],
      ['after the key\'s closing quote', keyEnd],
      ['after the colon', keyEnd + 1],
      ['after the value\'s opening quote', valueStart],
      ['inside the value', valueStart + 3],
      ['just before the closing quote', valueStart + value.length],
    ];
    for (const [name, cut] of cuts) {
      const { found } = sniffed(...cutBytes(bytes, [cut]));
      assert.equal(found[key], value, `${key} cut ${name}: the full value, never a prefix`);
      assert.deepEqual(found, SNIFF_FIELDS, `${key} cut ${name}: every field`);
    }
    // Cut in three: the key and the value each split.
    assert.equal(sniffed(...cutBytes(bytes, [at + 4, valueStart + 2])).found[key], value, `${key} cut twice`);
  }
});

test('hookSniffer: a field of the longest value straddles any cut and is read; one character more is not read, nor a later duplicate', () => {
  const pad = ' '.repeat(16);
  const longest = (size, tail = '') => `{"hook_event_name":"SubagentStop","last_assistant_message":${JSON.stringify('m'.repeat(SNIFF_VALUE_MAX * 2))},"agent_transcript_path"${pad}:${pad}"/${'a'.repeat(size - 1)}","agent_id":"a1"${tail}}`;
  const text = longest(SNIFF_VALUE_MAX);
  const bytes = Buffer.from(text, 'utf8');
  const value = `/${'a'.repeat(SNIFF_VALUE_MAX - 1)}`;
  const start = text.indexOf('"agent_transcript_path"');
  const end = text.indexOf('"', text.indexOf(value) + value.length) + 1;
  assert.equal(sniffed(bytes).found.agent_transcript_path, value);
  for (let at = start; at <= end; at += 1) {
    assert.equal(sniffed(...cutBytes(bytes, [at])).found.agent_transcript_path, value, `cut at ${at - start} into the field`);
  }
  const over = sniffed(longest(SNIFF_VALUE_MAX + 1));
  assert.equal('agent_transcript_path' in over.found, false, 'a value of SNIFF_VALUE_MAX + 1 is not read, nor a prefix of it');
  assert.equal(over.found.agent_id, 'a1', 'the fields around it still are');
  const later = sniffed(longest(SNIFF_VALUE_MAX + 1, ',"agent_transcript_path":"/later"'));
  assert.equal('agent_transcript_path' in later.found, false, 'the over-long first occurrence settles the field: a later duplicate is not read');
  const spaced = ' '.repeat(100);
  assert.equal(sniffed(`{"agent_id"${spaced}:${spaced}"a1"}`).found.agent_id, 'a1', '100 spaces around the colon: read');
  assert.equal(sniffed(`{ \t\r\n"agent_id" \n:\t"a1" \r\n}`).found.agent_id, 'a1', 'JSON white space anywhere between tokens: read');
});

test('hookSniffer: 200 seeded random payloads cut 1 to 6 times read what a parse reads, never a key nested in another value', () => {
  const random = mulberry32(0x5EED);
  const pick = (list) => list[Math.floor(random() * list.length)];
  const word = (size) => Array.from({ length: size }, () => pick('abcdefghijklmnopqrstuvwxyz0123456789-_./ :')).join('');
  const noise = ['"', '\\', ':', ' ', '\n', '"agent_id": "forged"', '"hook_event_name":"PreToolUse"', CJK, String.fromCodePoint(0x1F600), 'x', '{', '}', '[', ']'];
  /** A value nested at `depth`, carrying SNIFF keys with forged values, in objects and arrays. */
  const nested = (depth) => {
    if (depth <= 0 || random() < 0.2) return random() < 0.5 ? `forged-${word(4)}` : Math.floor(random() * 100);
    if (random() < 0.4) return Array.from({ length: 1 + Math.floor(random() * 3) }, () => nested(depth - 1));
    return Object.fromEntries(Array.from({ length: 1 + Math.floor(random() * 4) }, () => [random() < 0.6 ? pick(SNIFF_KEYS) : word(5), nested(depth - 1)]));
  };
  for (let round = 0; round < 200; round += 1) {
    const fields = Object.fromEntries(SNIFF_KEYS.map((key) => [key, key === 'hook_event_name' ? 'SubagentStop' : word(1 + Math.floor(random() * 120))]));
    const message = Array.from({ length: 1 + Math.floor(random() * 400) }, () => (random() < 0.3 ? pick(noise) : word(1 + Math.floor(random() * 20)))).join('');
    const pairs = [...SNIFF_KEYS.map((key) => [key, fields[key]]), ['last_assistant_message', message], ['tool_input', { note: message.slice(0, 200), ...nested(3), agent_id: 'forged-input' }],
      ['tool_response', [nested(4), { hook_event_name: 'PreToolUse', cwd: '/forged' }]], ['extra', nested(5)]];
    for (let index = pairs.length - 1; index > 0; index -= 1) {
      const other = Math.floor(random() * (index + 1));
      [pairs[index], pairs[other]] = [pairs[other], pairs[index]];
    }
    const text = json(pairs);
    const bytes = Buffer.from(text, 'utf8');
    const cuts = [...new Set(Array.from({ length: 1 + Math.floor(random() * 6) }, () => Math.floor(random() * (bytes.length + 1))))].sort((a, b) => a - b);
    assert.deepEqual(sniffed(...cutBytes(bytes, cuts)).found, fields, `round ${round}, cuts ${cuts.join(',')}`);
  }
});

test('hookSniffer: the first value wins; a key forged inside a message string never stands for a field', () => {
  const forged = '"agent_id": "forged", "hook_event_name": "PreToolUse"';
  const text = json([['hook_event_name', 'SubagentStop'], ['last_assistant_message', forged], ['agent_id', 'real-1']]);
  assert.equal(sniffed(text).found.agent_id, 'real-1');
  assert.equal(sniffed(text).found.hook_event_name, 'SubagentStop');
  const bytes = Buffer.from(text, 'utf8');
  const encoded = JSON.stringify(forged).slice(1, -1);
  const from = text.indexOf(encoded);
  for (let at = from; at <= from + encoded.length; at += 1) {
    const { found, flags } = sniffed(...cutBytes(bytes, [at]));
    assert.equal(found.agent_id, 'real-1', `cut at ${at} inside the forgery`);
    assert.deepEqual(flags, [false, false], `cut at ${at}: the forged event name stops nothing`);
  }
  // A forged id before the real one, in the message: still the real one.
  assert.equal(sniffed(json([['hook_event_name', 'SubagentStop'], ['last_assistant_message', '"agent_id":"forged"'], ['agent_id', 'real-2']])).found.agent_id, 'real-2');
  // A key written twice at the top level: the first value is read.
  assert.equal(sniffed('{"hook_event_name":"SubagentStop","agent_id":"first","agent_id":"second"}').found.agent_id, 'first');
  assert.equal(sniffed('{"hook_event_name":"SubagentStop","agent_id":"fir', 'st","agent_id":"second"}').found.agent_id, 'first', 'first wins across a cut');
  // The first top-level occurrence settles the field even when it is unreadable: a later duplicate is never read.
  const unreadable = [
    ['non-ASCII', JSON.stringify(`caf${String.fromCodePoint(0xE9)}`)],
    ['ensure_ascii', ensureAscii(JSON.stringify(`caf${String.fromCodePoint(0xE9)}`))],
    ['an escaped quote', JSON.stringify('a"b')],
    ['a number', '12'], ['true', 'true'], ['false', 'false'], ['null', 'null'],
    ['an object', '{"agent_id":"inner"}'], ['an array', '["x"]'],
    ['empty', '""'], ['over-long', JSON.stringify('a'.repeat(SNIFF_VALUE_MAX + 1))],
    ['a control character', JSON.stringify(CONTROL)],
  ];
  for (const [name, first] of unreadable) {
    const text = `{"hook_event_name":"SubagentStop","agent_id":${first},"agent_id":"later"}`;
    const bytes = Buffer.from(text, 'utf8');
    for (let at = 0; at <= bytes.length; at += 1) {
      const { found } = sniffed(...cutBytes(bytes, [at]));
      assert.deepEqual(found, { hook_event_name: 'SubagentStop' }, `${name} first, cut at ${at}: the later duplicate is not read`);
    }
    assert.equal(overLimitPayload(sniffed(text).found), null, `${name} first: no agent id, so the payload fails open`);
  }
});

test('hookSniffer: feed is true only once the event is known to be no SubagentStop', () => {
  assert.deepEqual(sniffed('{"hook_event_name":"PreTo', 'olUse","agent_id":"a"}').flags, [false, true], 'a cut inside the event name: false, then true');
  assert.deepEqual(sniffed('{"hook_event_na', 'me":"PostToolUse"}').flags, [false, true], 'a cut inside the key');
  assert.deepEqual(sniffed('{"agent_id":"a",', '"hook_event_name":"Stop"', '}').flags, [false, true, true]);
  const stop = '{"hook_event_name":"SubagentStop","agent_id":"a","last_assistant_message":"x"}';
  assert.deepEqual(sniffed(stop).flags, [false], 'a SubagentStop never ends the read');
  for (let at = 0; at <= stop.length; at += 1) {
    const { found, flags } = sniffed(stop.slice(0, at), stop.slice(at));
    assert.deepEqual(flags, [false, false], `SubagentStop cut at ${at}`);
    assert.equal(found.hook_event_name, 'SubagentStop', `the event name split at ${at} is still classified`);
  }
  assert.deepEqual(sniffed('{"agent_id":"a"}').flags, [false], 'no event name: read on');
  // A nested event name decides nothing: neither a nested PreToolUse ends the read, nor a nested SubagentStop holds it.
  assert.deepEqual(sniffed('{"tool_input":{"hook_event_name":"PreToolUse"},', '"hook_event_name":"SubagentStop","agent_id":"a"}').flags, [false, false], 'a nested PreToolUse stops nothing');
  assert.deepEqual(sniffed('{"tool_input":{"hook_event_name":"SubagentStop"},', '"hook_event_name":"PostToolUse"}').flags, [false, true], 'a nested SubagentStop, then the top-level PostToolUse: true');
  assert.deepEqual(sniffed('{"hook_event_name":', '12', ',"hook_event_name":"Stop"}').flags, [false, false, false], 'an unreadable event name reads on, and a later duplicate is not read');
});

/** The two nested forgeries: a nested agent id before the real one, and a nested SubagentStop inside a PostToolUse. */
const FORGERY_STOP = '{"hook_event_name":"SubagentStop","tool_input":{"agent_id":"evil","agent_type":"x"},"agent_id":"real"}';
const FORGERY_POST = '{"tool_input":{"hook_event_name":"SubagentStop","agent_id":"reviewer-7"},"hook_event_name":"PostToolUse","tool_response":{"stdout":"x"}}';

test('hookSniffer: a key nested in another value never stands for a field, at every cut, one byte at a time and in random cuts', () => {
  const random = mulberry32(0xF0F0);
  for (const [text, want] of [[FORGERY_STOP, { hook_event_name: 'SubagentStop', agent_id: 'real' }], [FORGERY_POST, { hook_event_name: 'PostToolUse' }]]) {
    const bytes = Buffer.from(text, 'utf8');
    assert.deepEqual(sniffed(bytes).found, want, text);
    for (let at = 0; at <= bytes.length; at += 1) assert.deepEqual(sniffed(...cutBytes(bytes, [at])).found, want, `${text} cut at ${at}`);
    const single = sniffed(...Array.from({ length: bytes.length }, (_, index) => bytes.subarray(index, index + 1)));
    assert.deepEqual(single.found, want, `${text}: one byte per chunk`);
    for (let round = 0; round < 50; round += 1) {
      const cuts = [...new Set(Array.from({ length: 1 + Math.floor(random() * 8) }, () => Math.floor(random() * (bytes.length + 1))))].sort((a, b) => a - b);
      assert.deepEqual(sniffed(...cutBytes(bytes, cuts)).found, want, `${text} cut at ${cuts.join(',')}`);
    }
    if (want.hook_event_name === 'PostToolUse') {
      const close = text.indexOf('"PostToolUse"') + '"PostToolUse"'.length - 1;
      assert.equal(single.flags.indexOf(true), close, 'feed turns true at the closing quote of the top-level event name, not before');
      assert.ok(single.flags.slice(close).every(Boolean), 'and stays true');
      assert.equal(overLimitPayload(single.found), null, 'a PostToolUse with a nested SubagentStop fails open');
    } else {
      assert.ok(single.flags.every((flag) => !flag), 'a SubagentStop never ends the read');
      assert.equal(overLimitPayload(single.found).agent_id, 'real', 'the end names the top-level agent');
    }
  }
});

test('hookSniffer: nested noise, escaped keys, non-string values, a top level that is no object, a BOM and trailing bytes', () => {
  const BOM = Buffer.from([0xEF, 0xBB, 0xBF]);
  const rows = [
    ['arrays of arrays of objects', '{"tool_input":[[{"agent_id":"evil"}],[{"cwd":"/evil"},[]]],"agent_id":"real","hook_event_name":"SubagentStop"}', { agent_id: 'real', hook_event_name: 'SubagentStop' }],
    ['an array of objects', '{"tool_input":[{"agent_id":"evil"}],"agent_id":"real"}', { agent_id: 'real' }],
    ['brackets, quotes and backslashes in strings', json([['m', '}}]]{"agent_id":"evil"}\\'], ['tool_input', { s: ']}"}', n: [1, { a: '}' }], u: '"', b: '\\' }], ['agent_id', 'real'], ['hook_event_name', 'Stop']]), { agent_id: 'real', hook_event_name: 'Stop' }],
    ['a \\u0022 in a nested string', '{"tool_input":{"s":"\\u0022}"},"agent_id":"real"}', { agent_id: 'real' }],
    ['braces in a top-level string', '{"m":"}}","agent_id":"real"}', { agent_id: 'real' }],
    ['an escaped quote then a brace', '{"m":"x\\"}","agent_id":"real"}', { agent_id: 'real' }],
    ['an escaped backslash before the closing quote', '{"m":"x\\\\","agent_id":"real"}', { agent_id: 'real' }],
    ['an escaped key decodes to the field and settles it', '{"agent\\u005fid":"esc","agent_id":"plain","hook_event_name":"Stop"}', { agent_id: 'esc', hook_event_name: 'Stop' }],
    ['an escaped key with an unreadable value settles it', '{"agent\\u005fid":1,"agent_id":"plain"}', {}],
    ['an escaped key that is no field', '{"agent\\u005fidx":"no","agent_id":"plain"}', { agent_id: 'plain' }],
    ['a key with a bad escape', '{"agent\\x5fid":"no","agent_id":"plain"}', { agent_id: 'plain' }],
    ['a key that holds a quote', '{"agent_id\\"":"no","agent_id":"plain"}', { agent_id: 'plain' }],
    ['non-string values settle their fields', '{"agent_id":12,"cwd":true,"session_id":null,"agent_type":{"x":"y"},"agent_transcript_path":["p"],"hook_event_name":false,"agent_id":"late","cwd":"/late","session_id":"late","agent_type":"late","agent_transcript_path":"/late","hook_event_name":"Stop"}', {}],
    ['negative and exponent numbers', '{"x":-1.5e+3,"agent_id":"a"}', { agent_id: 'a' }],
    ['an empty value is unreadable', '{"agent_id":"","agent_id":"b"}', {}],
    ['a top-level array', '[{"agent_id":"a","hook_event_name":"Stop"}]', {}],
    ['a top-level array of members', '["agent_id":"a","hook_event_name":"Stop"]', {}],
    ['a top-level string', '"agent_id"', {}],
    ['a top-level number', '12', {}],
    ['not JSON', 'x{"agent_id":"a"}', {}],
    ['an empty object, then a key', '{}"agent_id":"x"', {}],
    ['a trailing object', '{"hook_event_name":"SubagentStop"}{"agent_id":"x"}', { hook_event_name: 'SubagentStop' }],
    ['a trailing member', '{"hook_event_name":"SubagentStop"}"agent_id":"x"', { hook_event_name: 'SubagentStop' }],
    ['a trailing comma and member', '{"hook_event_name":"SubagentStop"},"agent_id":"x"', { hook_event_name: 'SubagentStop' }],
    ['a form feed is no JSON white space', '{"agent_id":"a1","cwd":\f"x","hook_event_name":"Stop"}', { agent_id: 'a1' }],
    ['a vertical tab is no JSON white space', '{"agent_id":"a1",\v"hook_event_name":"Stop"}', { agent_id: 'a1' }],
    ['a quote inside a scalar', '{"agent_id":1"x","hook_event_name":"Stop"}', {}],
    ['a brace inside a scalar', '{"agent_id":1{"x":1},"hook_event_name":"Stop"}', {}],
    ['a missing colon', '{"agent_id" "a","hook_event_name":"Stop"}', {}],
    ['a doubled comma', '{"agent_id":"a",,"hook_event_name":"Stop"}', { agent_id: 'a' }],
  ];
  for (const [name, text, want] of rows) {
    const bytes = Buffer.from(text, 'utf8');
    for (let at = 0; at <= bytes.length; at += 1) assert.deepEqual(sniffed(...cutBytes(bytes, [at])).found, want, `${name}, cut at ${at}`);
  }
  // A UTF-8 BOM is skipped once at the start, with or without white space after it.
  const body = '{"hook_event_name":"SubagentStop","agent_id":"a1"}';
  for (const [name, bytes, want] of [
    ['BOM', Buffer.concat([BOM, Buffer.from(body)]), { hook_event_name: 'SubagentStop', agent_id: 'a1' }],
    ['BOM and white space', Buffer.concat([BOM, Buffer.from(` \n\t${body}`)]), { hook_event_name: 'SubagentStop', agent_id: 'a1' }],
    ['white space, then a BOM', Buffer.concat([Buffer.from(' '), BOM, Buffer.from(body)]), {}],
    ['two BOMs', Buffer.concat([BOM, BOM, Buffer.from(body)]), {}],
    ['half a BOM', Buffer.concat([BOM.subarray(0, 2), Buffer.from(body)]), {}],
  ]) {
    for (let at = 0; at <= bytes.length; at += 1) assert.deepEqual(sniffed(...cutBytes(bytes, [at])).found, want, `${name}, cut at ${at}`);
  }
});

/** max(SNIFF_KEY_RAW_MAX, SNIFF_VALUE_MAX): the most characters a sniffer ever holds. */
const HELD_MAX = Math.max(SNIFF_KEY_RAW_MAX, SNIFF_VALUE_MAX);
/** Feeds `chunks` to one sniffer and asserts it never throws and never holds more than HELD_MAX characters. */
function hostile(name, chunks) {
  const sniff = hookSniffer();
  for (const [index, chunk] of chunks.entries()) {
    assert.doesNotThrow(() => sniff.feed(chunk), `${name}: chunk ${index} does not throw`);
    assert.ok(sniff.held() <= HELD_MAX, `${name}: chunk ${index} holds ${sniff.held()} characters`);
  }
  return sniff;
}
/** `bytes` cut into chunks of random sizes, 1 to `most` bytes. */
function randomChunks(bytes, random, most = 64) {
  const chunks = [];
  for (let at = 0; at < bytes.length;) {
    const size = 1 + Math.floor(random() * most);
    chunks.push(bytes.subarray(at, at + size));
    at += size;
  }
  return chunks;
}
const KB200 = 200 * 1024;
/** Inputs that cost a naive reader most: each about 200 KB. */
const WORST = [
  ['{ only', '{'.repeat(KB200)],
  ['[ only', '['.repeat(KB200)],
  ['{ nested', `{"a":${'{"b":'.repeat(KB200 / 5)}`],
  ['[ nested', `{"a":${'['.repeat(KB200)}`],
  ['quotes only', '"'.repeat(KB200)],
  ['backslashes only', '\\'.repeat(KB200)],
  ['a backslash run in a string', `{"m":"${'\\'.repeat(KB200)}`],
  ['a backslash run in a read value', `{"agent_id":"${'\\'.repeat(KB200)}`],
  ['a backslash run in a key', `{"${'\\'.repeat(KB200)}`],
  ['a long in-string run', `{"last_assistant_message":"${'a'.repeat(KB200)}`],
  ['a lone key with no value', `{"agent_id"${' '.repeat(KB200)}`],
  ['an unterminated read value', `{"agent_id":"${'a'.repeat(KB200)}`],
  ['a huge key', `{"${'k'.repeat(KB200)}`],
  ['a huge escaped key', `{"${'\\u005f'.repeat(KB200 / 6)}`],
  ['a space run at depth 1', `{${' '.repeat(KB200)}"agent_id":"a"}`],
  ['many tiny keys', `{${'"k":1,'.repeat(KB200 / 6)}"agent_id":"a"}`],
  ['many tiny duplicate fields', `{${'"agent_id":"a",'.repeat(KB200 / 16)}"hook_event_name":"Stop"}`],
  ['a long scalar', `{"x":${'1'.repeat(KB200)}`],
  ['a nested string run', `{"a":[{"b":"${'x'.repeat(KB200)}`],
];

test('hookSniffer: hostile bytes never throw, never hang and never hold more than the key or value bound', () => {
  const random = mulberry32(0xBAD);
  // Every byte value alone, and after an open object.
  for (let byte = 0; byte < 256; byte += 1) {
    hostile(`byte ${byte}`, [Buffer.from([byte])]);
    hostile(`{ then byte ${byte}`, [Buffer.from('{'), Buffer.from([byte]), Buffer.from('"agent_id":"a"}')]);
  }
  // Seeded random bytes, all 256 values and a JSON-ish alphabet, in random chunk sizes.
  const alphabet = Buffer.from('{}[]":,\\ \tau0aeiz_-');
  for (let round = 0; round < 100; round += 1) {
    const size = 1 + Math.floor(random() * 4000);
    const bytes = Buffer.from(Array.from({ length: size }, () => (round % 2 ? alphabet[Math.floor(random() * alphabet.length)] : Math.floor(random() * 256))));
    hostile(`random ${round}`, randomChunks(Buffer.concat([Buffer.from('{'), bytes]), random));
  }
  // Every prefix of a valid payload: what is read is what the whole payload reads.
  const bytes = Buffer.from(SNIFF_PAYLOAD, 'utf8');
  for (let at = 0; at <= bytes.length; at += 1) {
    const { found } = hostile(`prefix ${at}`, randomChunks(bytes.subarray(0, at), random, 16));
    for (const [key, value] of Object.entries(found)) assert.equal(value, SNIFF_FIELDS[key], `prefix ${at}: ${key} is the whole value or absent`);
  }
  // The worst inputs, whole and in random chunks, each within a time bound.
  for (const [name, text] of WORST) {
    const input = Buffer.from(text, 'latin1');
    const chunks = randomChunks(input, random, 4096);
    const began = process.cpuUsage();
    hostile(name, [input]);
    hostile(`${name}, in chunks`, chunks);
    const ms = cpuMs(began);
    assert.ok(ms < 1000, `${name}: ${ms.toFixed(1)} ms of CPU`);
  }
  assert.ok(hostile('a huge key', [Buffer.from(`{"${'k'.repeat(KB200)}`)]).held() <= SNIFF_KEY_RAW_MAX, 'a key past the raw bound is dropped');
  assert.ok(hostile('an unterminated value', [Buffer.from(`{"agent_id":"${'a'.repeat(KB200)}`)]).held() <= SNIFF_VALUE_MAX, 'a value past the bound is dropped');
});

/** CPU time of this process since `since`, in ms: a loaded machine does not grow it as it grows wall time. */
const cpuMs = (since) => { const used = process.cpuUsage(since); return (used.user + used.system) / 1000; };

/** The least of `runs` timings, in milliseconds of CPU, of `work`. */
function fastest(work, runs = 3) {
  let best = Infinity;
  for (let run = 0; run < runs; run += 1) {
    const began = process.cpuUsage();
    work();
    best = Math.min(best, cpuMs(began));
  }
  return best;
}

test('hookSniffer: 200 KB fed one byte at a time, and every worst input one byte at a time, stay under a generous bound (linear work)', () => {
  const text = json([['hook_event_name', 'SubagentStop'], ['last_assistant_message', `"agent_id":"forged" \\ ${'m'.repeat(KB200)}`], ['tool_input', { agent_id: 'evil' }], ['agent_id', 'a1']]);
  const bytes = Buffer.from(text, 'utf8');
  const single = (input) => Array.from({ length: input.length }, (_, index) => input.subarray(index, index + 1));
  const chunks = single(bytes);
  let found;
  const ms = fastest(() => {
    const sniff = hookSniffer();
    for (const chunk of chunks) sniff.feed(chunk);
    found = sniff.found;
  });
  assert.deepEqual({ ...found }, { hook_event_name: 'SubagentStop', agent_id: 'a1' });
  assert.ok(ms < 1000, `200 KB one byte at a time: ${ms.toFixed(1)} ms`);
  for (const [name, input] of WORST) {
    const pieces = single(Buffer.from(input, 'latin1'));
    const worst = fastest(() => {
      const sniff = hookSniffer();
      for (const piece of pieces) sniff.feed(piece);
    }, 1);
    assert.ok(worst < 1000, `${name}, one byte at a time: ${worst.toFixed(1)} ms`);
  }
});

/** The pairs `[key, value, rawKey?]` written in order (duplicates kept), with `space()` between every two tokens. */
function writePairs(pairs, space) {
  return `${space()}{${space()}${pairs.map(([key, value, rawKey]) => `${rawKey ?? JSON.stringify(key)}${space()}:${space()}${JSON.stringify(value)}`).join(`${space()},${space()}`)}${space()}}${space()}`;
}
const READABLE = /^[\x20\x21\x23-\x5b\x5d-\x7e]+$/;
/** What a sniffer must read from `pairs`: the first top-level pair of each SNIFF key, when its value is a readable string. */
function expected(pairs) {
  const want = {};
  const seen = new Set();
  for (const [key, value] of pairs) {
    if (!SNIFF_KEYS.includes(key) || seen.has(key)) continue;
    seen.add(key);
    if (typeof value === 'string' && value.length <= SNIFF_VALUE_MAX && READABLE.test(value)) want[key] = value;
  }
  return want;
}

test('hookSniffer: 300 seeded well-formed payloads read what the first top-level pair of each key holds, as JSON.parse reads it when keys are unique', () => {
  const random = mulberry32(0xC0DE);
  const pick = (list) => list[Math.floor(random() * list.length)];
  const word = (size) => Array.from({ length: size }, () => pick('abcdefghijklmnopqrstuvwxyz0123456789-_./ :{}[],')).join('');
  const space = () => (random() < 0.6 ? '' : Array.from({ length: 1 + Math.floor(random() * 3) }, () => pick([' ', '\t', '\n', '\r'])).join(''));
  const escapedKey = (key) => `"${[...key].map((char) => (random() < 0.4 ? `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}` : char)).join('')}"`;
  const value = (depth = 0) => {
    const roll = random();
    if (roll < 0.45) return word(1 + Math.floor(random() * 60));
    if (roll < 0.5) return '';
    if (roll < 0.55) return 'a'.repeat(SNIFF_VALUE_MAX + (random() < 0.5 ? 0 : 1));
    if (roll < 0.6) return `${word(3)}${pick(['"', '\\', CJK, CONTROL, String.fromCodePoint(0x7F), String.fromCodePoint(0x1F600)])}${word(3)}`;
    if (roll < 0.7) return pick([0, -1.5, 1e21, true, false, null]);
    if (depth > 2) return word(4);
    if (roll < 0.85) return Object.fromEntries(Array.from({ length: Math.floor(random() * 4) }, () => [pick([...SNIFF_KEYS, 'x', 'tool_input']), value(depth + 1)]));
    return Array.from({ length: Math.floor(random() * 4) }, () => value(depth + 1));
  };
  for (let round = 0; round < 300; round += 1) {
    const pairs = Array.from({ length: 1 + Math.floor(random() * 10) }, () => {
      const key = pick([...SNIFF_KEYS, ...SNIFF_KEYS, 'last_assistant_message', 'tool_input', 'tool_response', 'x']);
      return [key, value(), random() < 0.2 ? escapedKey(key) : undefined];
    });
    let text = writePairs(pairs, space);
    if (random() < 0.3) text = ensureAscii(text);
    const want = expected(pairs);
    const unique = new Set(pairs.map(([key]) => key)).size === pairs.length;
    if (unique) {
      const parsed = JSON.parse(text);
      for (const key of SNIFF_KEYS) assert.equal(want[key], typeof parsed[key] === 'string' && parsed[key].length <= SNIFF_VALUE_MAX && READABLE.test(parsed[key]) ? parsed[key] : undefined, `round ${round}: the oracle reads ${key} as JSON.parse does`);
    }
    const bytes = Buffer.from(text, 'utf8');
    assert.deepEqual(sniffed(bytes).found, want, `round ${round}: whole`);
    const cuts = [...new Set(Array.from({ length: 1 + Math.floor(random() * 6) }, () => Math.floor(random() * (bytes.length + 1))))].sort((a, b) => a - b);
    assert.deepEqual(sniffed(...cutBytes(bytes, cuts)).found, want, `round ${round}: cuts ${cuts.join(',')}`);
    if (bytes.length < 4000) assert.deepEqual(sniffed(...Array.from({ length: bytes.length }, (_, index) => bytes.subarray(index, index + 1))).found, want, `round ${round}: one byte per chunk`);
  }
});

test('hookSniffer: a non-ASCII or escaped transcript path is not read (no prefix of it either), and a UTF-8 sequence cut across chunks does not throw', () => {
  const accented = `/Users/caf${String.fromCodePoint(0xE9)}/.claude/projects/p/agent-1.jsonl`;
  const windows = 'C:\\Users\\x\\agent-1.jsonl';
  for (const [name, text] of [
    ['UTF-8', json([['hook_event_name', 'SubagentStop'], ['agent_transcript_path', accented], ['agent_id', 'a1']])],
    ['ensure_ascii', ensureAscii(json([['hook_event_name', 'SubagentStop'], ['agent_transcript_path', accented], ['agent_id', 'a1']]))],
    ['a Windows path', json([['hook_event_name', 'SubagentStop'], ['agent_transcript_path', windows], ['agent_id', 'a1']])],
  ]) {
    const bytes = Buffer.from(text, 'utf8');
    for (let at = 0; at <= bytes.length; at += 1) {
      const { found } = sniffed(...cutBytes(bytes, [at]));
      assert.equal('agent_transcript_path' in found, false, `${name} cut at ${at}: the path is absent`);
      assert.deepEqual(found, { hook_event_name: 'SubagentStop', agent_id: 'a1' }, `${name} cut at ${at}: the other fields are read`);
    }
  }
  // The cut between the two bytes of the accented letter.
  const bytes = Buffer.from(json([['hook_event_name', 'SubagentStop'], ['agent_transcript_path', accented], ['agent_id', 'a1']]), 'utf8');
  const split = bytes.indexOf(0xC3) + 1;
  assert.doesNotThrow(() => sniffed(bytes.subarray(0, split), bytes.subarray(split)));
});

test('past the cap: every other payload fails open, with exit 0, no answer and no entry; a PreToolUse payload is denied with the size reason and no entry', async (t) => {
  const s = await session(t);
  const pad = 'x'.repeat(MAX_HOOK_PAYLOAD_BYTES + 10);
  const reviewer = await s.reviewer();
  const agent = [['agent_id', 'impl-2'], ['agent_type', 'llm-orchestrator:backend-fixer']];
  const cases = [
    ['PostToolUse, its event after the padding', json([['tool_response', { stdout: pad }], ['hook_event_name', 'PostToolUse'], ['session_id', s.id], ['cwd', s.project], ['tool_name', 'Bash'], ['tool_input', { command: 'npm test' }], ['tool_use_id', 'p1']])],
    ['UserPromptSubmit', json([['hook_event_name', 'UserPromptSubmit'], ['session_id', s.id], ['cwd', s.project], ['prompt', pad]])],
    ['PreToolUse run close, padded', json([['hook_event_name', 'PreToolUse'], ['session_id', s.id], ['cwd', s.project], ['tool_name', 'Bash'], ['tool_input', { command: 'llm-orchestrator run close', description: pad }], ['tool_use_id', 'p2']]), true],
    ['SubagentStop with no agent_id', json([['hook_event_name', 'SubagentStop'], ['session_id', s.id], ['cwd', s.project], ['agent_type', REVIEWER_TYPE], ['last_assistant_message', pad]])],
    ['no hook_event_name', json([['session_id', s.id], ['cwd', s.project], ['agent_id', reviewer.agent_id], ['agent_type', REVIEWER_TYPE], ['last_assistant_message', pad]])],
    // A subagent's tool call carries agent_id and agent_type: past the cap it is no end, wherever the event name stands.
    ['PreToolUse of a subagent, padded', json([['hook_event_name', 'PreToolUse'], ['session_id', s.id], ['cwd', s.project], ...agent, ['tool_name', 'Bash'], ['tool_input', { command: 'npm test', description: pad }], ['tool_use_id', 'p4']]), true],
    ['PostToolUse of a subagent, padded', json([['hook_event_name', 'PostToolUse'], ['session_id', s.id], ['cwd', s.project], ...agent, ['tool_name', 'Bash'], ['tool_input', { command: 'npm test' }], ['tool_response', { stdout: pad }], ['tool_use_id', 'p5']])],
    ['PostToolUse of a subagent, its event after the padding', json([['tool_response', { stdout: pad }], ['hook_event_name', 'PostToolUse'], ['session_id', s.id], ['cwd', s.project], ...agent, ['tool_name', 'Bash'], ['tool_input', { command: 'npm test' }], ['tool_use_id', 'p6']])],
    // A nested SubagentStop that names the reviewer, before the top-level event: nested keys are never read.
    ['PostToolUse with a nested SubagentStop first', json([['tool_input', { hook_event_name: 'SubagentStop', agent_id: reviewer.agent_id, agent_type: REVIEWER_TYPE, session_id: s.id, cwd: s.project }], ['tool_response', { stdout: pad }], ['hook_event_name', 'PostToolUse'], ['session_id', s.id], ['cwd', s.project], ['tool_name', 'Bash'], ['tool_use_id', 'p7']])],
  ];
  for (const [name, payload, denied] of cases) {
    const before = (await s.entries()).length;
    const run = await s.run();
    assert.ok(run, `${name}: the session run is read`);
    const result = await s.gate(payload, 2);
    assert.equal(result.signal, null, `${name}: no hang`);
    assert.equal(result.status, 0, name);
    if (denied) {
      // A PreToolUse past the cap is the one fail-closed case: the gate cannot examine the call, so it refuses it and names the limit.
      const answer = JSON.parse(result.stdout.trim() || 'null');
      assert.equal(decision(answer), 'deny', `${name}: a PreToolUse past the cap is denied`);
      assert.match(answer.hookSpecificOutput.permissionDecisionReason, /1,048,576 bytes/, `${name}: the reason names the limit`);
    } else {
      assert.equal(result.stdout, '', `${name}: no answer (no denial)`);
    }
    assert.deepEqual(await s.ends(before), [], `${name}: no reviewer entry`);
    assert.equal((await s.entries()).length, before, `${name}: no entry`);
    assert.equal((await s.run())?.shards?.length, run.shards?.length, `${name}: no stop recorded`);
  }
  // The close within the cap is refused by the gate's own rules (a different reason from the size refusal above).
  const close = await s.gate(json([['hook_event_name', 'PreToolUse'], ['session_id', s.id], ['cwd', s.project], ['tool_name', 'Bash'], ['tool_input', { command: 'llm-orchestrator run close' }], ['tool_use_id', 'p3']]));
  assert.equal(close.status, 0);
  assert.equal(decision(JSON.parse(close.stdout.trim() || 'null')), 'deny', 'the same close within the cap is refused');
});

/**
 * `text` on the stdin of bin/gate.mjs in one write, stdin left open: `{ status, signal, stdout, timedOut }`. A gate that
 * waits for the end of stdin is killed after `boundMs`.
 */
function gateOpen(text, env, boundMs = 4000) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [GATE], { env, stdio: ['pipe', 'pipe', 'pipe'] });
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL'); }, boundMs);
    let stdout = '';
    child.stdout.setEncoding('utf8').on('data', (data) => { stdout += data; });
    child.stdin.on('error', () => {}); // the gate stops reading early
    child.on('error', reject);
    child.on('close', (status, signal) => { clearTimeout(timer); child.stdin.destroy(); resolve({ status, signal, stdout, timedOut }); });
    child.stdin.write(Buffer.from(text, 'utf8'));
  });
}

test('past the cap: the gate stops reading as soon as the event name shows no SubagentStop, with stdin still open', async (t) => {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'gate-payload-open-')));
  t.after(() => rm(base, { recursive: true, force: true }));
  const env = { ...cleanEnv(), PATH: process.env.PATH, HOME: base, LLM_ORCHESTRATOR_STATE: join(base, 'state'), CLAUDE_PROJECT_DIR: base };
  const pad = 'x'.repeat(MAX_HOOK_PAYLOAD_BYTES + 10);
  const agent = [['agent_id', 'impl-2'], ['agent_type', 'llm-orchestrator:backend-fixer']];
  // Three rows: a gate that waits for the end of stdin takes the bound on each, so the table stays inside the hook timeout.
  const rows = [
    ['PostToolUse of a subagent, event name first', json([['hook_event_name', 'PostToolUse'], ['session_id', 's'], ...agent, ['tool_name', 'Bash'], ['tool_input', { command: 'npm test' }], ['tool_response', { stdout: pad }]])],
    ['PreToolUse, event name first, no agent id', json([['hook_event_name', 'PreToolUse'], ['session_id', 's'], ['tool_name', 'Bash'], ['tool_input', { command: 'npm test', description: pad }]]), true],
    ['Stop, event name first', json([['hook_event_name', 'Stop'], ['session_id', 's'], ['last_assistant_message', pad]])],
  ];
  for (const [name, text, denied] of rows) {
    const result = await gateOpen(text, env);
    assert.equal(result.timedOut, false, `${name}: the gate does not wait for the end of stdin`);
    assert.equal(result.signal, null, name);
    assert.equal(result.status, 0, name);
    if (denied) {
      const answer = JSON.parse(result.stdout.trim() || 'null');
      assert.equal(decision(answer), 'deny', `${name}: a PreToolUse past the cap is denied`);
      assert.match(answer.hookSpecificOutput.permissionDecisionReason, /1,048,576 bytes/, `${name}: the reason names the limit`);
    } else {
      assert.equal(result.stdout, '', `${name}: no answer`);
    }
  }
  // A SubagentStop reads on for its agent id: with stdin open it does not end early.
  const control = await gateOpen(json([['hook_event_name', 'SubagentStop'], ['session_id', 's'], ['last_assistant_message', pad]]), env, 1500);
  assert.equal(control.timedOut, true, 'a SubagentStop past the cap is read to the end of stdin');
});
