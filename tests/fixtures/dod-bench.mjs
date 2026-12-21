// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// Shared setup for the definition-of-done tests (tests/impact-map.test.mjs, tests/e2e-money.test.mjs,
// tests/leftovers-batch2.test.mjs): a temporary project with its own state root and home, driven through the real gate
// (`handleHook`) and the real CLI in one session (`s1`), the way tests/escalation.test.mjs and tests/todo-gate.test.mjs do.
// Not a test file.
//
// Every skippable check is waived through the environment EXCEPT the two this batch adds (`impact`, `e2e`): once they exist
// in GATE_CHECKS a blanket skip would hide them. (The environment skip only silences tool reminders today; the gate's own
// checks such as `review` still need a reviewer, so `review()` runs one after the last change.)
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { handleHook } from '../../lib/flow-gate.mjs';
import { skippableIds } from '../../lib/tool-use.mjs';

export const ROOT = fileURLToPath(new URL('../../', import.meta.url));
export const CLI = join(ROOT, 'bin', 'llm-orchestrator.mjs');
export const NEW_CHECKS = ['impact', 'e2e'];
export const SKIPS = skippableIds().filter((id) => !NEW_CHECKS.includes(id)).join(',');
/** A request that names no risk area (no money word, no auth, no deploy). */
export const NEUTRAL = 'add a CSV export of the monthly usage report to the admin page with a download button';
/** The question the e2e refusal suggests (spec B2), verbatim. */
export const E2E_QUESTION = 'This change touches money. Run an end-to-end test in a local sandbox that simulates production (payment provider test mode, webhooks, API calls)?';

/**
 * The work items of `project` as if added `ms` earlier (default: past the review-finding wait): a real fix round takes longer
 * than the minute `todo done`, `drop` and `handoff` wait for a review finding, which a test does not sit through.
 */
export async function ageTodoItems(project, ms = 2 * 60 * 1000) {
  const path = join(project, '.orchestrator-run', 'todo.json');
  const data = JSON.parse(await readFile(path, 'utf8'));
  for (const item of data.items) item.created_at = new Date(Date.parse(item.created_at) - ms).toISOString();
  await writeFile(path, `${JSON.stringify(data, null, 2)}\n`);
}

export const refusal = (answer) => (answer?.hookSpecificOutput?.permissionDecision === 'deny' ? answer.hookSpecificOutput.permissionDecisionReason : null);
export const said = (answer) => answer?.hookSpecificOutput?.additionalContext ?? '';
const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('LLM_ORCHESTRATOR_') && !name.startsWith('CLAUDE') && name !== 'XDG_STATE_HOME'));
const quote = (word) => (/[\s"'<>|&;()]/.test(word) ? JSON.stringify(word) : word);

/**
 * `done`: the content of `.orchestrator/done.json` (an object is written as JSON, a string as is; undefined writes none).
 * `request`: the user's prompt. `optOut`: writes `.orchestrator-off`.
 */
export async function dodBench(t, { request = NEUTRAL, done, optOut = false } = {}) {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'dod-')));
  t.after(() => rm(base, { recursive: true, force: true }));
  const project = join(base, 'project');
  const home = join(base, 'home');
  const state = join(base, 'state');
  for (const directory of [join(project, '.git'), home, state]) await mkdir(directory, { recursive: true });
  if (done !== undefined) {
    await mkdir(join(project, '.orchestrator'), { recursive: true });
    await writeFile(join(project, '.orchestrator', 'done.json'), typeof done === 'string' ? done : `${JSON.stringify(done, null, 2)}\n`);
  }
  if (optOut) await writeFile(join(project, '.orchestrator-off'), '');
  // The gate's clock follows the wall clock (the CLI stamps its rows with the real time), always moving forward.
  let now = Date.now();
  const tick = () => (now = Math.max(Date.now(), now + 1));
  let calls = 0;
  let agents = 0;
  // The hook's own environment: what the harness was started with. `b.hookEnv(extra)` stands for a harness restarted with more set.
  const hookEnv = { LLM_ORCHESTRATOR_STATE: state, LLM_ORCHESTRATOR_SKIP_TOOLS: SKIPS };
  const send = (hook_event_name, extra = {}) => handleHook({ payload: { hook_event_name, session_id: 's1', cwd: project, tool_use_id: `u${++calls}`, ...extra }, project, env: { ...hookEnv }, home, now: tick() });
  const tool = (tool_name, tool_input, extra = {}) => send('PreToolUse', { tool_name, tool_input, ...extra });
  const shell = (command, extra = {}) => tool('Bash', { command }, extra);
  const cliEnv = { ...cleanEnv(), HOME: home, LLM_ORCHESTRATOR_STATE: state, LLM_ORCHESTRATOR_SESSION: 's1', CLAUDE_PROJECT_DIR: project };
  const cli = (args, env = {}) => spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', cwd: project, env: { ...cliEnv, ...env } });
  const b = { base, project, home, state, send, tool, shell, cli };
  b.hookEnv = (extra) => Object.assign(hookEnv, extra);
  /** A command the way a session runs it: the hook sees the command line, then the CLI runs it. Returns the CLI result and the hook answer. */
  b.command = async (args) => {
    const hook = await shell(`llm-orchestrator ${args.map(quote).join(' ')}`);
    const result = cli(args);
    return Object.assign(result, { hook });
  };
  b.prompt = (text) => send('UserPromptSubmit', { prompt: text });
  /** A typed run, seen by the hook and recorded by the command; returns the `run start` CLI result (its stdout is the brief). */
  // S3: a FEATURE reads MODERATE until its level is declared; `complexity` declares it at start (`run start --complexity`).
  b.open = async (type = 'FEATURE', { text = request, shards = 2, complexity = null } = {}) => {
    await b.prompt(text);
    await tool('Skill', { skill: 'orchestrate-core' });
    const level = complexity ? ['--complexity', complexity] : [];
    await shell(`llm-orchestrator run start --type ${type} --shards ${shards}${complexity ? ` --complexity ${complexity}` : ''}`);
    const started = cli(['run', 'start', '--type', type, '--shards', String(shards), ...level]);
    assert.equal(started.status, 0, `run start: ${started.stderr}`);
    return started;
  };
  /** A light or trivial run (no entrypoint load needed). */
  b.openSmall = async (args, text = 'fix a typo in the readme of the export tool please') => {
    await b.prompt(text);
    await shell(`llm-orchestrator run start ${args.join(' ')}`);
    const started = cli(['run', 'start', ...args]);
    assert.equal(started.status, 0, `run start ${args.join(' ')}: ${started.stderr}`);
    return started;
  };
  /** An implementer subagent changes `relative` (a project path): start, edit, stop. */
  b.change = async (relative = 'src/report.mjs', role = 'backend-fixer') => {
    const agent = { agent_id: `impl-${(agents += 1)}`, agent_type: `llm-orchestrator:${role}` };
    await send('SubagentStart', agent);
    const input = { file_path: join(project, ...relative.split('/')), old_string: 'a', new_string: 'b' };
    const pre = await tool('Edit', input, agent);
    assert.equal(refusal(pre), null, `setup: the implementer's edit of ${relative} is allowed: ${refusal(pre)}`);
    await send('PostToolUse', { tool_name: 'Edit', tool_input: input, tool_response: { filePath: input.file_path }, ...agent });
    await send('SubagentStop', agent);
    return agent;
  };
  /** A reviewer started after the last change runs a check: what the review check of a typed run needs before close. */
  b.review = async () => {
    const agent = { agent_id: `rev-${(agents += 1)}`, agent_type: 'llm-orchestrator:code-reviewer' };
    await send('SubagentStart', agent);
    await shell('npm test', agent);
    await send('PostToolUse', { tool_name: 'Bash', tool_input: { command: 'npm test' }, tool_response: { stdout: 'ok', stderr: '', interrupted: false }, ...agent });
    await send('SubagentStop', agent);
    return agent;
  };
  /** The hook's answer to `run close`: the refusal text, or null when allowed. */
  b.close = async () => refusal(await shell('llm-orchestrator run close'));
  /** The user answers a question through the question tool. */
  b.answer = async (question = 'Waive this check?', choice = 'Yes') => {
    const asked = { questions: [{ question, header: 'Decide', options: [{ label: 'Yes', description: 'yes' }, { label: 'No', description: 'no' }], multiSelect: false }] };
    const id = `q-${(calls += 1)}`;
    await tool('AskUserQuestion', asked, { tool_use_id: id });
    await send('PostToolUse', { tool_name: 'AskUserQuestion', tool_input: asked, tool_response: { ...asked, answers: { [question]: choice } }, tool_use_id: id });
  };
  b.todo = (...args) => {
    const result = cli(['todo', ...args]);
    assert.equal(result.status, 0, `todo ${args.join(' ')}: ${result.stderr}`);
    return result;
  };
  b.items = () => {
    const result = cli(['todo', 'list', '--all', '--json']);
    assert.equal(result.status, 0, `todo list: ${result.stderr}`);
    return JSON.parse(result.stdout);
  };
  b.ledgerFile = (name) => join(project, '.orchestrator-run', name);
  b.session = async () => JSON.parse(await readFile(join(project, '.orchestrator-run', 'sessions', 's1.json'), 'utf8'));
  b.write = async (relative, content) => {
    await mkdir(dirname(join(project, relative)), { recursive: true });
    await writeFile(join(project, relative), content);
  };
  return b;
}
