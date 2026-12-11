// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// A request file that holds only a short confirmation ("yes, continue", "ok go", "yes") says nothing about the task, so it
// is no evidence of simplicity: the complexity is the MODERATE default, and the brief tells the model to write the agreed
// scope into its own brief. A short request that names a path or code still reads as before. The confirmation words are English
// only: the orchestrator has no word list of another language, the model maps the user's language onto them.
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';

import { complexityFor } from '../lib/complexity.mjs';
import { fixture, linesWith } from './dispatch-fixture.mjs';

const WRITER = ['--task-type', 'FEATURE', '--phase', 'implementation', '--role', 'llm-orchestrator:backend-fixer', '--area', 'none'];
const CONFIRMATIONS = ['yes, continue', 'ok go', 'yes'];

test('G1: a request file holding only a short confirmation does not infer SIMPLE: it is no evidence, so MODERATE is the default', async (t) => {
  for (const text of CONFIRMATIONS) {
    const f = await fixture(t, { request: text });
    const read = await complexityFor({ project: f.project, env: { LLM_ORCHESTRATOR_SESSION: f.session } });
    assert.equal(read.complexity, 'MODERATE', `"${text}"`);
    assert.equal(read.source, 'default', `"${text}" is no evidence`);
  }
});

test('G1: a declared SIMPLE over a confirmation-only request stands, there being nothing to override it', async (t) => {
  const f = await fixture(t, { request: 'yes, continue' });
  const read = await complexityFor({ declared: 'simple', project: f.project, env: { LLM_ORCHESTRATOR_SESSION: f.session } });
  assert.deepEqual([read.complexity, read.source], ['SIMPLE', 'declared']);
});

test('G1: dispatch prints MODERATE and says the request holds only a confirmation: the agreed scope, quoted from the conversation, belongs in the brief', async (t) => {
  for (const text of CONFIRMATIONS) {
    const f = await fixture(t, { request: text });
    const run = f.dispatch(WRITER);
    assert.equal(run.status, 0, run.stderr);
    assert.match(run.stdout, /^complexity MODERATE \(default/m, `"${text}":\n${run.stdout}`);
    const lines = linesWith(run.stdout, /confirmation/i, /brief/i, /conversation/i);
    assert.equal(lines.length >= 1, true, `"${text}": no line says the request holds only a confirmation:\n${run.stdout}`);
    assert.match(lines[0], /scope/i);
  }
});

test('G2: a short request that names a path or code reads as before: SIMPLE, and no confirmation line', async (t) => {
  for (const text of ['fix typo in src/a.js line 3', 'rename `parseDate` in lib/date.mjs']) {
    const f = await fixture(t, { request: text });
    const read = await complexityFor({ project: f.project, env: { LLM_ORCHESTRATOR_SESSION: f.session } });
    assert.deepEqual([read.complexity, read.source], ['SIMPLE', 'inferred'], `"${text}"`);
    const run = f.dispatch(WRITER);
    assert.equal(run.status, 0, run.stderr);
    assert.match(run.stdout, /^complexity SIMPLE \(inferred/m, run.stdout);
    assert.equal(linesWith(run.stdout, /only a confirmation/i).length, 0, run.stdout);
  }
});

test('G2: a short request with a verb and an object but no path still reads as SIMPLE (it is not a confirmation)', async (t) => {
  const f = await fixture(t, { request: 'Rename the helper and keep its behaviour.' });
  const read = await complexityFor({ project: f.project, env: { LLM_ORCHESTRATOR_SESSION: f.session } });
  assert.deepEqual([read.complexity, read.source], ['SIMPLE', 'inferred']);
});

// ------------------------------------------------------------------ review round 1, item 2
// The gate reads the request file too: a confirmation there is no SIMPLE, so a FEATURE run owes its failing test first,
// as dispatch says.
import { mkdir, mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { handleHook } from '../lib/flow-gate.mjs';
import { requestPath } from '../lib/request-file.mjs';

test('G3: in a FEATURE run whose request is only "yes, continue", a builder before the failing test is refused with tdd_first', async () => {
  const root = await mkdtemp(join(tmpdir(), 'g3-'));
  const home = await mkdtemp(join(tmpdir(), 'g3-home-'));
  await mkdir(join(root, '.git'));
  await mkdir(join(root, '.orchestrator-run'));
  let now = Date.now();
  let calls = 0;
  const send = (hook_event_name, extra = {}) => handleHook({ payload: { hook_event_name, session_id: 's1', cwd: root, tool_use_id: `t${++calls}`, ...extra }, project: root, env: {}, home, now: (now += 1000) });
  const tool = (tool_name, tool_input) => send('PreToolUse', { tool_name, tool_input });
  await send('UserPromptSubmit', { prompt: 'yes, continue' });
  await tool('Skill', { skill: 'orchestrate-core' });
  await tool('Bash', { command: 'llm-orchestrator run start --type FEATURE --shards 3' });
  await tool('Bash', { command: 'llm-orchestrator budget spend --tier S --area none' });
  const output = await tool('Agent', { subagent_type: 'llm-orchestrator:backend-fixer', prompt: `Read ${requestPath(root, 's1')} first, then do the work.` });
  const reason = output?.hookSpecificOutput?.permissionDecision === 'deny' ? output.hookSpecificOutput.permissionDecisionReason : '';
  assert.match(reason, /test-engineer writes the failing test first/, `the builder must wait for the failing test: ${JSON.stringify(output)}`);
});
