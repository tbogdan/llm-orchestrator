// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// One session driven through `handleHook` in a temp repository, with its own home and state root.
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { handleHook } from '../../lib/flow-gate.mjs';
import { requestPath } from '../../lib/request-file.mjs';

export const denied = (output) => (output?.hookSpecificOutput?.permissionDecision === 'deny' ? output.hookSpecificOutput.permissionDecisionReason : null);
export const context = (output) => output?.hookSpecificOutput?.additionalContext ?? '';

export async function gateBench(t, { id = 's1', git = true } = {}) {
  const base = await mkdtemp(join(tmpdir(), 'gate-bench-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const [project, home, state] = ['project', 'home', 'state'].map((name) => join(base, name));
  await mkdir(git ? join(project, '.git') : project, { recursive: true });
  await mkdir(home);
  const env = { LLM_ORCHESTRATOR_STATE: state };
  let now = Date.now();
  let calls = 0;
  const send = (hook_event_name, extra = {}, options = {}) => handleHook({
    payload: { hook_event_name, session_id: id, cwd: project, tool_use_id: `t${++calls}`, prompt_id: `p${calls}`, ...extra },
    project, env, home, now: (now += 1000), readDeadline: 60_000, ...options,
  });
  const tool = (tool_name, tool_input, extra, options) => send('PreToolUse', { tool_name, tool_input, ...extra }, options);
  const shell = (command, extra, options) => tool('Bash', { command }, extra, options);
  /** Loads the core and runs a `run` command; a refusal fails the test. */
  const run = async (args) => {
    await tool('Skill', { skill: 'orchestrate-core' });
    const refusal = denied(await shell(`llm-orchestrator run ${args}`));
    if (refusal) throw new Error(`run ${args}: ${refusal}`);
  };
  return {
    run,
    base, project, home, state, env, id, send, tool,
    shell,
    prompt: (prompt, extra) => send('UserPromptSubmit', { prompt, ...extra }),
    ledger: join(project, '.orchestrator-run'),
    sessionFile: join(project, '.orchestrator-run', 'sessions', `${id}.json`),
    requestFile: requestPath(project, id),
    request: () => readFile(requestPath(project, id), 'utf8').catch(() => null),
  };
}
