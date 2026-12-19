// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// The bench of the review-state tests: a temp project, the real CLI (`bin/llm-orchestrator.mjs`) and the real `handleHook` in
// one session, with the payload shapes Claude Code sends (the same bench tests/review-minors-fail.test.mjs builds).
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { handleHook } from '../../lib/flow-gate.mjs';
import { requestPath } from '../../lib/request-file.mjs';
import { runDecisions } from '../../lib/decisions.mjs';

export const CLI = fileURLToPath(new URL('../../bin/llm-orchestrator.mjs', import.meta.url));
export const ROLE = (name) => `llm-orchestrator:${name}`;
export const denied = (output) => (output?.hookSpecificOutput?.permissionDecision === 'deny' ? output.hookSpecificOutput.permissionDecisionReason : null);
const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('LLM_ORCHESTRATOR_') && !name.startsWith('CLAUDE') && name !== 'XDG_STATE_HOME'));
const quote = (word) => (/[\s"']/.test(word) ? JSON.stringify(word) : word);

/** A request that reads MODERATE (two interfaces, a few kilobytes), so the FEATURE flow holds its full order. */
export const MODERATE = (() => {
  const parts = ['Implement the following interfaces.'];
  for (let index = 0; index < 2; index += 1) parts.push(`### Interface ${index}\n\`\`\`python\ndef handler_${index}(value, strict=False):\n    ...\n\`\`\`\nIt raises ValueError when the value is invalid.`);
  let text = parts.join('\n\n');
  while (Buffer.byteLength(text) < 3000) text += '\nThe behaviour is described in prose here, with the surrounding context of the product.';
  return text;
})();

export const TDD = ['--task-type', 'FEATURE', '--phase', 'tdd', '--role', ROLE('test-engineer'), '--area', 'none'];
export const IMPLEMENT = ['--task-type', 'FEATURE', '--phase', 'implementation', '--role', ROLE('backend-fixer'), '--area', 'none'];
export const REVIEW = ['--task-type', 'FEATURE', '--phase', 'review', '--role', ROLE('code-reviewer'), '--area', 'none'];

/** A temp project, the gate and the CLI in one session (`s1`), with a clock that never runs ahead of the CLI's. */
export async function bench(t) {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'review-minors-')));
  t.after(() => rm(base, { recursive: true, force: true }));
  const root = join(base, 'project');
  const home = join(base, 'home');
  const state = join(base, 'state');
  for (const directory of [join(root, '.git'), home, state]) await mkdir(directory, { recursive: true });
  let now = Date.now();
  const tick = () => { while (Date.now() <= now); return (now = Math.max(Date.now(), now + 1)); };
  let calls = 0;
  const env = { LLM_ORCHESTRATOR_STATE: state };
  const send = (hook_event_name, extra = {}) => handleHook({ payload: { hook_event_name, session_id: 's1', cwd: root, tool_use_id: `t${++calls}`, prompt_id: `p${++calls}`, ...extra }, project: root, env, home, now: tick() });
  const tool = (tool_name, tool_input, extra = {}) => send('PreToolUse', { tool_name, tool_input, ...extra });
  const shell = (command, extra = {}) => tool('Bash', { command }, extra);
  const file = requestPath(root, 's1');
  const cli = (args) => {
    tick();
    return spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', cwd: root, env: { ...cleanEnv(), HOME: home, LLM_ORCHESTRATOR_STATE: state, LLM_ORCHESTRATOR_SESSION: 's1', CLAUDE_PROJECT_DIR: root } });
  };
  const printed = {};
  const agent = (id, role) => ({ agent_id: id, agent_type: ROLE(role) });
  const b = { root, send, tool, shell, cli, agent };
  b.open = async () => {
    await send('UserPromptSubmit', { prompt: MODERATE });
    await tool('Skill', { skill: 'orchestrate-core' });
    await shell('llm-orchestrator run start --type FEATURE --shards 3');
    assert.equal(cli(['run', 'start', '--type', 'FEATURE', '--shards', '3']).status, 0);
  };
  b.dispatch = async (args) => {
    const run = cli(['dispatch', ...args, '--harness', 'claude', '--json', '--project', root]);
    await shell(`llm-orchestrator dispatch ${args.map(quote).join(' ')}`);
    assert.equal(run.status, 0, run.stderr);
    const brief = JSON.parse(run.stdout);
    printed[args[args.indexOf('--role') + 1].replace(/^llm-orchestrator:/, '')] = brief.dispatch.agent_model;
    return brief;
  };
  /** The command, really run and seen by the gate. */
  b.command = async (args) => {
    const run = cli(args);
    await shell(`llm-orchestrator ${args.map(quote).join(' ')}`);
    return run;
  };
  b.start = async (role, name) => {
    await shell('llm-orchestrator budget spend --tier S --area none');
    return tool('Agent', { subagent_type: ROLE(role), description: `${role} shard`, name, prompt: `Read ${file} first, then do the work.`, model: printed[role] });
  };
  /** An implementer round: dispatched, started, and its change made. Returns the start's refusal, or null. */
  b.implement = async (id) => {
    await b.dispatch(IMPLEMENT);
    const refusal = denied(await b.start('backend-fixer', id));
    if (refusal) return refusal;
    await send('SubagentStart', agent(id, 'backend-fixer'));
    await tool('Edit', { file_path: join(root, 'src', 'a.js'), old_string: 'a', new_string: 'b' }, agent(id, 'backend-fixer'));
    return null;
  };
  /** A reviewer dispatched and started after the change, which runs a check. */
  b.review = async (id) => {
    const brief = await b.dispatch(REVIEW);
    assert.equal(denied(await b.start('code-reviewer', id)), null, 'the reviewer starts');
    await send('SubagentStart', agent(id, 'code-reviewer'));
    await shell('npm test', agent(id, 'code-reviewer'));
    return brief;
  };
  b.decisions = () => runDecisions(root, { session: 's1' });
  return b;
}

/** A FEATURE run whose failing test ran and whose first implementer (`fix1`) changed a file. */
export async function built(t) {
  const b = await bench(t);
  await b.open();
  await b.dispatch(TDD);
  assert.equal(denied(await b.start('test-engineer', 'tdd1')), null, 'the test-engineer starts');
  assert.equal(await b.implement('fix1'), null, 'the first implementer starts');
  return b;
}

/** Every other item a FEATURE close owes, settled: the impact map, the memory checkpoint, the verification skill and a test run. */
export async function settleOthers(b) {
  assert.equal(b.cli(['impact', 'none', '--reason', 'one surface']).status, 0);
  await b.shell('llm-orchestrator impact none --reason "one surface"');
  await b.tool('mcp__plugin_mempalace_mempalace__mempalace_add_drawer', { content: 'the run' });
  await b.tool('Skill', { skill: 'superpowers:verification-before-completion' });
  await b.shell('npm test');
}

/** A reviewer's end, with its final message. */
export const stop = (b, id, message, role = 'code-reviewer') => b.send('SubagentStop', { ...b.agent(id, role), last_assistant_message: message });
