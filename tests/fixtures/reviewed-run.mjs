// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// A BUG_FIX run with one reviewed change, driven through the real `handleHook` and the real CLI in a temp repository.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmod, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { context, denied, gateBench } from './gate-bench.mjs';

const CLI = fileURLToPath(new URL('../../bin/llm-orchestrator.mjs', import.meta.url));
export const FIXER = Object.freeze({ agent_id: 'fix', agent_type: 'llm-orchestrator:backend-fixer' });
export const LIFTED = /lifted by a delta check/;

/** The run after its reviewer ran a check (`check`) and ended with `message`; `snapshot: false`: that end could not read the files; `around(b, end)` runs it its own way. */
export async function reviewed(t, { message = 'rank: minor\nfile:line: src/a.js:1 a name\nverdict: BLOCK', check = true, snapshot = true, around = null } = {}) {
  const s = await gateBench(t, { git: false });
  const git = (...args) => execFileSync('git', ['-C', s.project, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { stdio: 'ignore' });
  git('init', '-q');
  await writeFile(join(s.project, '.gitignore'), '.orchestrator-run/\n');
  let clock = Date.now();
  const send = (hook_event_name, extra = {}, options = {}) => {
    while (Date.now() <= clock);
    clock = Date.now();
    return s.send(hook_event_name, extra, { now: clock, ...options });
  };
  const b = { ...s, send };
  b.tool = (tool_name, tool_input, extra, options) => send('PreToolUse', { tool_name, tool_input, ...extra }, options);
  b.shell = (command, extra, options) => b.tool('Bash', { command }, extra, options);
  b.cli = (...args) => {
    while (Date.now() <= clock);
    const run = spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', cwd: s.project, env: { PATH: process.env.PATH, HOME: s.home, ...s.env, LLM_ORCHESTRATOR_SESSION: s.id, CLAUDE_PROJECT_DIR: s.project } });
    clock = Date.now();
    return run;
  };
  b.edit = async (path, text = 'one', before = 'zero') => {
    assert.equal(denied(await b.tool('Edit', { file_path: join(s.project, path), old_string: before, new_string: text }, FIXER)), null, path);
    await mkdir(dirname(join(s.project, path)), { recursive: true });
    await writeFile(join(s.project, path), text);
  };
  b.script = (command) => b.shell(command, FIXER);
  b.tests = async (passed = true, command = 'npm test', end = true) => {
    const call = { tool_name: 'Bash', tool_input: { command }, tool_use_id: `test-${clock}` };
    assert.equal(denied(await send('PreToolUse', call)), null);
    const finish = () => send(passed ? 'PostToolUse' : 'PostToolUseFailure', { ...call, tool_response: { stdout: '', stderr: '', interrupted: false } });
    return end ? finish() : finish;
  };
  b.reviewer = async (id, said, { runs = true, options = {} } = {}) => {
    const agent = { agent_id: id, agent_type: 'llm-orchestrator:code-reviewer' };
    await send('SubagentStart', agent);
    if (runs) await b.shell('npm test', agent);
    await send('SubagentStop', { ...agent, last_assistant_message: said }, options);
  };
  b.record = (...args) => b.cli('review', 'record', '--verdict', 'BLOCK', ...args);
  /** The close as the gate answers it: refused (its reason) or not (its note). The first refusal for tools the run owes is passed. */
  b.close = async (command = 'llm-orchestrator run close', options = {}) => {
    let output = await b.shell(command, {}, options);
    if (denied(output) && !/review/i.test(denied(output))) output = await b.shell(command, {}, options);
    return { refused: denied(output), note: context(output) };
  };

  const todo = join(s.ledger, 'todo.json');
  /** Adds `count` review findings to the work list and gives the ids of those still open. */
  b.findings = async (count = 1) => {
    for (let index = 0; index < count; index += 1) {
      const added = b.cli('todo', 'add', '--kind', 'finding', '--source', 'review', '--title', `finding ${index + 1}`);
      assert.equal(added.status, 0, added.stderr);
    }
    const { items } = JSON.parse(await readFile(todo, 'utf8'));
    return items.filter((item) => item.kind === 'finding' && item.source === 'review' && item.status === 'open').map((item) => item.id);
  };
  /** Changes each stored item of the temp project's list (the CLI settles a review finding only 60 seconds after its add). */
  b.items = async (change) => {
    const list = JSON.parse(await readFile(todo, 'utf8'));
    list.items.forEach(change);
    await writeFile(todo, JSON.stringify(list));
  };
  /** Adds `count` findings, then settles them as done and closes, on one line. */
  b.settle = async (count = 1, options = {}) => {
    const ids = count > 0 ? await b.findings(count) : [];
    return b.close([...ids.map((id) => `llm-orchestrator todo done ${id} --evidence "npm test"`), 'llm-orchestrator run close'].join(' && '), options);
  };
  /** Runs `work` while the repository has no git directory. */
  b.withoutGit = async (work) => {
    await rename(join(s.project, '.git'), join(s.base, 'git-away'));
    try { return await work(); } finally { await rename(join(s.base, 'git-away'), join(s.project, '.git')); }
  };
  /** Runs `work` with a `git` on the hook's PATH that runs `script` instead. */
  b.withGit = async (script, work) => {
    const bin = join(s.base, 'bin');
    await mkdir(bin, { recursive: true });
    await writeFile(join(bin, 'git'), `#!/bin/sh\n${script}\n`);
    await chmod(join(bin, 'git'), 0o755);
    s.env.PATH = `${bin}:${process.env.PATH}`;
    try { return await work(); } finally { delete s.env.PATH; }
  };

  await b.prompt('fix the parser of the config loader');
  await b.tool('Skill', { skill: 'orchestrate-core' });
  await b.shell('llm-orchestrator run start --type BUG_FIX --shards 1');
  const started = b.cli('run', 'start', '--type', 'BUG_FIX', '--shards', '1');
  assert.equal(started.status, 0, started.stderr);
  await b.edit('src/a.js', 'zero', 'none');
  assert.equal(b.cli('impact', 'none', '--reason', 'one internal function').status, 0);
  await b.shell('llm-orchestrator impact none --reason "one internal function"');
  const review = (options) => b.reviewer('rev1', message, { runs: check, options });
  if (message !== null) await (around ? around(b, review) : snapshot ? review() : b.withoutGit(review));
  return b;
}
