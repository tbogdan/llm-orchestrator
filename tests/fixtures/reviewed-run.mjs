// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// A BUG_FIX run with one reviewed change, driven through the real CLI and the real `handleHook` in a temp repository.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { context, denied, gateBench } from './gate-bench.mjs';

const CLI = fileURLToPath(new URL('../../bin/llm-orchestrator.mjs', import.meta.url));
export const FIXER = Object.freeze({ agent_id: 'fix', agent_type: 'llm-orchestrator:backend-fixer' });

/** A BUG_FIX run with one reviewed change: the reviewer ran a check and ended with `message`. */
export async function reviewed(t, { message = 'rank: minor\nfile:line: src/a.js:1 a name\nverdict: BLOCK', check = true } = {}) {
  const s = await gateBench(t, { git: false });
  const git = (...args) => execFileSync('git', ['-C', s.project, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { stdio: 'ignore' });
  git('init', '-q');
  await writeFile(join(s.project, '.gitignore'), '.orchestrator-run/\n');
  let clock = Date.now();
  const send = (hook_event_name, extra = {}) => {
    while (Date.now() <= clock);
    clock = Date.now();
    return s.send(hook_event_name, extra, { now: clock });
  };
  const b = { ...s, send };
  b.tool = (tool_name, tool_input, extra) => send('PreToolUse', { tool_name, tool_input, ...extra });
  b.shell = (command, extra) => b.tool('Bash', { command }, extra);
  b.cli = (...args) => {
    while (Date.now() <= clock);
    const run = spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', cwd: s.project, env: { PATH: process.env.PATH, HOME: s.home, ...s.env, LLM_ORCHESTRATOR_SESSION: s.id, CLAUDE_PROJECT_DIR: s.project } });
    clock = Date.now();
    return run;
  };
  const fixer = { agent_id: 'fix', agent_type: 'llm-orchestrator:backend-fixer' };
  b.edit = async (path, text = 'one', before = 'zero') => {
    assert.equal(denied(await b.tool('Edit', { file_path: join(s.project, path), old_string: before, new_string: text }, fixer)), null, path);
    await mkdir(dirname(join(s.project, path)), { recursive: true });
    await writeFile(join(s.project, path), text);
  };
  b.script = (command) => b.shell(command, fixer);
  b.tests = async (passed = true, command = 'npm test', end = true) => {
    const call = { tool_name: 'Bash', tool_input: { command }, tool_use_id: `test-${clock}` };
    assert.equal(denied(await send('PreToolUse', call)), null);
    const finish = () => send(passed ? 'PostToolUse' : 'PostToolUseFailure', { ...call, tool_response: { stdout: '', stderr: '', interrupted: false } });
    return end ? finish() : finish;
  };
  b.reviewer = async (id, said, { runs = true } = {}) => {
    const agent = { agent_id: id, agent_type: 'llm-orchestrator:code-reviewer' };
    await send('SubagentStart', agent);
    if (runs) await b.shell('npm test', agent);
    await send('SubagentStop', { ...agent, last_assistant_message: said });
  };
  b.record = (...args) => b.cli('review', 'record', '--verdict', 'BLOCK', ...args);
  /** The close as the gate answers it: refused (its reason) or not (its note). The first refusal for tools the run owes is passed. */
  b.close = async (command = 'llm-orchestrator run close') => {
    let output = await b.shell(command);
    if (denied(output) && !/review/i.test(denied(output))) output = await b.shell(command);
    return { refused: denied(output), note: context(output) };
  };
  await b.prompt('fix the parser of the config loader');
  await b.tool('Skill', { skill: 'orchestrate-core' });
  await b.shell('llm-orchestrator run start --type BUG_FIX --shards 1');
  const started = b.cli('run', 'start', '--type', 'BUG_FIX', '--shards', '1');
  assert.equal(started.status, 0, started.stderr);
  await b.edit('src/a.js', 'zero', 'none');
  assert.equal(b.cli('impact', 'none', '--reason', 'one internal function').status, 0);
  await b.shell('llm-orchestrator impact none --reason "one internal function"');
  if (message !== null) await b.reviewer('rev1', message, { runs: check });
  return b;
}
