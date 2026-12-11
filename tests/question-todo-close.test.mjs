// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// The structural `question` turn-end signal beside the work-items (`todo`) and the close nudge of the Stop hook. The choice pinned
// here: a `question` closing is treated as `asks` by those two blocks. The question nudge speaks for the first such stop of a prompt
// (once), and a later question closing ends the turn as an English question does: it is not held again by the work-items block or the
// close nudge on the same stop. English controls show both blocks still fire on a closing with no question.
// The non-English sentence is an INPUT SAMPLE (data): the orchestrator has no lexicon for it.
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { handleHook, questionNudgeFor } from '../lib/flow-gate.mjs';
import { skippableIds } from '../lib/tool-use.mjs';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const CLI = join(ROOT, 'bin', 'llm-orchestrator.mjs');
const T0 = Date.parse('2026-12-09T10:00:00Z');
const SKIPS = skippableIds().join(',');
// Sample input; the orchestrator has no lexicon.
const QUESTION = 'El bucle de reintentos no tiene límite. ¿Quieres que lo arregle?';
const FINISHED = 'Done. All 300 tests pass.';
const WORK_ITEMS = /Work items are still open/;

const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('LLM_ORCHESTRATOR_') && !name.startsWith('CLAUDE') && name !== 'XDG_STATE_HOME'));
const kind = (answer) => {
  if (answer?.decision !== 'block') return 'allow';
  if (answer.reason === questionNudgeFor('llm-orchestrator')) return 'question';
  if (WORK_ITEMS.test(answer.reason)) return 'todo';
  return 'other';
};

async function bench(t) {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'question-todo-')));
  t.after(() => rm(base, { recursive: true, force: true }));
  const project = join(base, 'project');
  const home = join(base, 'home');
  const state = join(base, 'state');
  for (const directory of [join(project, '.git'), home, state]) await mkdir(directory, { recursive: true });
  let at = T0;
  const env = { LLM_ORCHESTRATOR_STATE: state, LLM_ORCHESTRATOR_SKIP_TOOLS: SKIPS };
  // A reading no machine load cuts short (handleHook's in-process option): an unread closing is not read as a question.
  const send = (payload) => handleHook({ payload: { session_id: 's1', cwd: project, ...payload }, project, env, home, now: (at += 2000), readDeadline: 30000 });
  const cli = (args) => spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', cwd: project, env: { ...cleanEnv(), HOME: home, LLM_ORCHESTRATOR_STATE: state, LLM_ORCHESTRATOR_SESSION: 's1', CLAUDE_PROJECT_DIR: project } });
  const b = {
    send,
    stop: (message) => send({ hook_event_name: 'Stop', last_assistant_message: message }),
    read: () => send({ hook_event_name: 'PreToolUse', tool_name: 'Read', tool_input: { file_path: join(project, 'notes.txt') } }),
    // The writer starts and stops: the close nudge waits while a started subagent has not stopped.
    change: async () => {
      await send({ hook_event_name: 'SubagentStart', agent_id: 'a-change', agent_type: 'llm-orchestrator:backend-fixer' });
      await send({ hook_event_name: 'SubagentStop', agent_id: 'a-change', agent_type: 'llm-orchestrator:backend-fixer' });
    },
    finding: (title) => {
      const result = cli(['todo', 'add', '--kind', 'finding', '--source', 'discovery', '--title', title]);
      assert.equal(result.status, 0, result.stderr);
    },
    typed: async () => {
      await send({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'llm-orchestrator run start --type INVESTIGATION --shards 1' } });
      const started = cli(['run', 'start', '--type', 'INVESTIGATION', '--shards', '1']);
      assert.equal(started.status, 0, started.stderr);
    },
  };
  await send({ hook_event_name: 'UserPromptSubmit', prompt: 'investigate why the nightly export of the invoices is slow on large accounts' });
  await send({ hook_event_name: 'PreToolUse', tool_name: 'Skill', tool_input: { skill: 'orchestrate-core' } });
  return b;
}

test('question vs todo: an open keyed item does not add a work-items block to a question closing (the question nudge speaks once)', async (t) => {
  const b = await bench(t);
  b.finding('held-by-this-session');
  await b.read();
  await b.change();
  const answers = [await b.stop(QUESTION), await b.stop(QUESTION), await b.stop(QUESTION)];
  assert.deepEqual(answers.map(kind), ['question', 'allow', 'allow']);
});

test('question vs todo, English control: the same open item blocks a finished closing twice with the work-items block', async (t) => {
  const b = await bench(t);
  b.finding('held-by-this-session');
  await b.read();
  await b.change();
  const answers = [await b.stop(FINISHED), await b.stop(FINISHED), await b.stop(FINISHED)];
  assert.deepEqual(answers.map(kind), ['todo', 'todo', 'allow']);
});

test('question vs close: a typed run that did work gets no close nudge on a question closing, after the question nudge is spent', async (t) => {
  const b = await bench(t);
  await b.typed();
  await b.read();
  await b.change();
  const answers = [await b.stop(QUESTION), await b.stop(QUESTION)];
  assert.deepEqual(answers.map(kind), ['question', 'allow']);
});

test('question vs close, English control: the same run gets the close nudge on a finished closing', async (t) => {
  const b = await bench(t);
  await b.typed();
  await b.read();
  await b.change();
  const first = await b.stop(FINISHED);
  assert.equal(first?.decision, 'block');
  assert.match(first.reason, /run close/);
});
