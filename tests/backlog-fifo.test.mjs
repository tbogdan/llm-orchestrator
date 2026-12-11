// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
/**
 * A FIFO where the gate or a package command reads a file never makes it wait: every ledger file, and a transcript the
 * harness names. A read that opens a FIFO blocks until a writer comes, so the hook would hang until the harness kills it
 * (and the call goes through). Hooks go through bin/gate.mjs and commands through bin/llm-orchestrator.mjs, each with a
 * timeout; the transcript readers are called directly too.
 */
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { handleHook } from '../lib/flow-gate.mjs';
import { sessionKey, proposalFromTranscript } from '../lib/request-file.mjs';
import { subagentStats, usageFromTranscript, usageWithSubagents } from '../lib/usage.mjs';
import { skippableIds } from '../lib/tool-use.mjs';

const BIN = join(dirname(fileURLToPath(import.meta.url)), '..', 'bin');
const GATE = join(BIN, 'gate.mjs');
const CLI_MAIN = join(BIN, 'llm-orchestrator.mjs');
const CLI = 'node "/rt/bin/llm-orchestrator.mjs"';
const SKIPS = skippableIds().filter((id) => id !== 'review' && id !== 'delegation').join(',');
const GIT_ENV = { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@invalid' };
const IMPLEMENTER = { agent_id: 'impl-1', agent_type: 'llm-orchestrator:backend-fixer' };
// Longer than any hook takes; shorter than a hang.
const TIMEOUT_MS = 10_000;

const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(LLM_ORCHESTRATOR_|GIT_|CLAUDE)/.test(name)));

async function scratch(t, prefix) {
  const base = await realpath(await mkdtemp(join(tmpdir(), prefix)));
  t.after(async () => {
    spawnSync('chmod', ['-R', 'u+rwx', base]);
    await rm(base, { recursive: true, force: true });
  });
  return base;
}

const fifo = (path) => execFileSync('mkfifo', [path]);

test('a transcript that is a FIFO is read as none, at once', async (t) => {
  const base = await scratch(t, 'backlog-fifo-t-');
  const path = join(base, 'transcript.jsonl');
  fifo(path);
  const started = Date.now();
  const results = await Promise.race([
    Promise.all([subagentStats(path, { budgetMs: 200 }), usageFromTranscript(path, { budgetMs: 200 }), usageWithSubagents(path, { budgetMs: 200 }), proposalFromTranscript(path)]),
    new Promise((resolve) => setTimeout(() => resolve('hung'), 3000).unref()),
  ]);
  assert.notEqual(results, 'hung', 'no transcript reader waits on a FIFO');
  assert.deepEqual(results, [null, null, null, null]);
  assert.ok(Date.now() - started < 3000);
});

/** A REFACTOR run with a change, in a git repository, on an isolated state root. */
async function session(t) {
  const base = await scratch(t, 'backlog-fifo-');
  const project = join(base, 'project');
  const home = join(base, 'home');
  const state = join(base, 'state');
  await mkdir(join(project, 'src'), { recursive: true });
  await mkdir(home, { recursive: true });
  await writeFile(join(project, 'src', 'a.mjs'), 'export const a = 1;\n');
  await writeFile(join(project, 'package.json'), '{ "name": "fixture", "version": "1.0.0", "scripts": { "test": "node --test" } }\n');
  for (const args of [['init', '-q', '-b', 'main'], ['add', '-A'], ['commit', '-q', '-m', 'init']]) spawnSync('git', args, { cwd: project, env: { ...cleanEnv(), ...GIT_ENV } });
  const env = { LLM_ORCHESTRATOR_STATE: state, LLM_ORCHESTRATOR_SKIP_TOOLS: SKIPS, ...GIT_ENV, PATH: process.env.PATH };
  let calls = 0;
  const send = (hook_event_name, extra = {}) => handleHook({ payload: { hook_event_name, session_id: 's1', cwd: project, ...extra }, project, env, home, cli: CLI, readDeadline: 60_000 });
  await send('UserPromptSubmit', { prompt: 'refactor the module a' });
  await send('PreToolUse', { tool_name: 'Skill', tool_input: { skill: 'orchestrate-core' }, tool_use_id: `u${++calls}` });
  await send('PreToolUse', { tool_name: 'Bash', tool_input: { command: 'llm-orchestrator run start --type REFACTOR --shards 1' }, tool_use_id: `u${++calls}` });
  await send('SubagentStart', IMPLEMENTER);
  await send('PreToolUse', { tool_name: 'Edit', tool_input: { file_path: join(project, 'src/a.mjs'), old_string: '1', new_string: '2' }, tool_use_id: `u${++calls}`, ...IMPLEMENTER });
  await send('SubagentStop', IMPLEMENTER);
  return { base, project, home, state };
}

function run(s, file, args, input = null) {
  const env = { ...cleanEnv(), ...GIT_ENV, PATH: process.env.PATH, HOME: s.home, LLM_ORCHESTRATOR_STATE: s.state, LLM_ORCHESTRATOR_SKIP_TOOLS: SKIPS, CLAUDE_PROJECT_DIR: s.project, LLM_ORCHESTRATOR_SESSION: 's1' };
  const result = spawnSync(process.execPath, [file, ...args], { cwd: s.project, input: input ?? '', encoding: 'utf8', env, timeout: TIMEOUT_MS, killSignal: 'SIGKILL' });
  return result.error?.code === 'ETIMEDOUT' || result.signal === 'SIGKILL';
}

const key = sessionKey('s1');
const LEDGER_FILES = [
  'history.jsonl', 'decisions.jsonl', 'writes.jsonl', 'consults.jsonl', 'deliveries.jsonl', 'dispatches.jsonl', 'tool-skips.json',
  'impact.json', 'profile.json', 'profile-announced.json', 'todo.json', 'todo.next', 'run-task', `run-task-${key}`,
  `prompts-${key}.json`, `request-${key}.md`, `proposal-${key}.md`,
];

test('a FIFO in place of any ledger file never makes a hook or a package command wait', async (t) => {
  const hung = [];
  for (const name of LEDGER_FILES) {
    const s = await session(t);
    const path = join(s.project, '.orchestrator-run', name);
    await rm(path, { force: true });
    fifo(path);
    const transcript = join(s.base, 'transcript.jsonl');
    await writeFile(transcript, '');
    const hooks = [
      ['prompt', { hook_event_name: 'UserPromptSubmit', prompt: 'go on', transcript_path: transcript }],
      ['Bash', { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'ls src' }, tool_use_id: 'b1' }],
      ['dispatch', { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'llm-orchestrator dispatch --task-type REFACTOR --area none --phase review --role code-reviewer' }, tool_use_id: 'b2' }],
      ['close', { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'llm-orchestrator run close' }, tool_use_id: 'b3' }],
      ['Stop', { hook_event_name: 'Stop', transcript_path: transcript }],
    ];
    for (const [label, payload] of hooks) {
      if (run(s, GATE, [], JSON.stringify({ session_id: 's1', cwd: s.project, ...payload }))) hung.push(`${name}: hook ${label}`);
    }
    for (const args of [['todo', 'list'], ['dispatch', '--task-type', 'REFACTOR', '--area', 'none', '--phase', 'review', '--role', 'code-reviewer'], ['report']]) {
      if (run(s, CLI_MAIN, args)) hung.push(`${name}: ${args.slice(0, 2).join(' ')}`);
    }
  }
  assert.deepEqual(hung, []);
});

test('a FIFO as a transcript the harness names never makes a hook wait', async (t) => {
  const s = await session(t);
  const transcript = join(s.base, 'fifo.jsonl');
  fifo(transcript);
  const hung = [];
  for (const [label, payload] of [
    ['SubagentStop', { hook_event_name: 'SubagentStop', ...IMPLEMENTER, agent_transcript_path: transcript }],
    ['Stop', { hook_event_name: 'Stop', transcript_path: transcript }],
    ['prompt', { hook_event_name: 'UserPromptSubmit', prompt: 'yes, go on', transcript_path: transcript }],
    ['close', { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'llm-orchestrator run close' }, tool_use_id: 'c1', transcript_path: transcript }],
  ]) if (run(s, GATE, [], JSON.stringify({ session_id: 's1', cwd: s.project, ...payload }))) hung.push(label);
  assert.deepEqual(hung, []);
});
