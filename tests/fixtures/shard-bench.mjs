// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// A run of several planned shards, driven through the real `handleHook`. A dispatch is the command line the gate sees plus the
// row `bin/dispatch.mjs` writes with `noteDecision`, so that a test can choose the model, the tier and the brief it printed;
// `routed` runs the real command instead. The verdicts are written by the CLI.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { briefFirstLine, briefMarker, noteDecision } from '../../lib/decisions.mjs';
import { loadSealed, saveSealed } from '../../lib/session-seal.mjs';
import { skippableIds } from '../../lib/tool-use.mjs';
import { denied, gateBench } from './gate-bench.mjs';

const CLI = fileURLToPath(new URL('../../bin/llm-orchestrator.mjs', import.meta.url));
// Every reminder is skipped except the checks under test.
const KEPT = new Set(['review', 'delegation', 'loop_breaker', 'fix_round', 'review_streak', 'workflow.systematic_debugging', 'systematic-debugging']);
export const FIXER = 'llm-orchestrator:backend-fixer';
export const REVIEWER = 'llm-orchestrator:code-reviewer';
/** What a prompt says once the decision happened: with a plan dispatch it releases the fix-loop breaker. */
export const CLASS_LEVEL = 'Class-level step: the callers of total() and every sibling path are cart.mjs and invoice.mjs; one regression test at the invariant.';

export async function shardBench(t, { shards = 3, debugging = true, enforce = true, light = false, codex = false } = {}) {
  const s = await gateBench(t);
  s.env.LLM_ORCHESTRATOR_SKIP_TOOLS = skippableIds().filter((id) => !KEPT.has(id)).join(',');
  if (!enforce) s.env.LLM_ORCHESTRATOR_NO_ENFORCE = '1';
  // The gate's clock is the wall clock, as the CLI's: a call in the millisecond of the one before takes the next one.
  let clock = 0;
  const tick = () => { while (Date.now() <= clock); return (clock = Date.now()); };
  const send = (name, extra = {}) => s.send(name, { ...(codex ? { turn_id: 'turn-1' } : {}), ...extra }, { now: tick() });
  const b = { ...s, send };
  b.tool = (tool_name, tool_input, extra = {}) => send('PreToolUse', { tool_name, tool_input, ...extra });
  b.shell = (command, extra) => b.tool('Bash', { command }, extra);
  b.cli = (...args) => {
    tick();
    const run = spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', cwd: s.project, env: { PATH: process.env.PATH, HOME: s.home, LLM_ORCHESTRATOR_STATE: s.state, LLM_ORCHESTRATOR_SESSION: s.id, CLAUDE_PROJECT_DIR: s.project } });
    clock = Math.max(clock, Date.now());
    return run;
  };
  b.session = async () => JSON.parse(await readFile(s.sessionFile, 'utf8'));
  b.run = async () => (await b.session()).run;
  /** The dispatch of `role`: `brief` is the text of its --brief-file. Gives the marker line it prints, none with `marked: false`. */
  b.dispatch = async ({ role = 'backend-fixer', phase = role === 'code-reviewer' ? 'review' : 'fix', family = 'sonnet', tier = 'S', brief = null, marked = true, ...more } = {}) => {
    const flags = [more.reopen ? '--reopen "a defect seen since"' : '', brief ? '--brief-file brief.md' : ''].join(' ');
    await b.shell(`llm-orchestrator dispatch --task-type BUG_FIX --area none --phase ${phase} --role ${role} ${flags}`);
    const marker = brief && marked ? briefMarker(brief) : null;
    assert.equal(await noteDecision(s.project, {
      kind: 'dispatch', id: `d-${tick()}`, role, phase, task_type: 'BUG_FIX', family, tier, model: `claude-${family}`, effort: 'medium', declared_area: 'none', area: 'none', ...more,
      ...(brief ? { brief: { first: briefFirstLine(brief), ...(marker ? { marker } : {}) } } : {}),
    }, { env: { LLM_ORCHESTRATOR_SESSION: s.id }, now: tick() }), true, 'the dispatch row is written');
    return marker;
  };
  /** A dispatch by the real command, with the seat it prints. */
  b.routed = async (...args) => {
    await b.shell(`llm-orchestrator dispatch ${args.join(' ')}`);
    const run = b.cli('dispatch', ...args);
    assert.equal(run.status, 0, run.stderr);
    const [entry] = (await readFile(join(s.ledger, 'decisions.jsonl'), 'utf8')).trim().split('\n').map((line) => JSON.parse(line)).filter(({ kind }) => kind === 'dispatch').slice(-1);
    return entry;
  };
  /** The call that starts `role`; the refusal, or null. */
  b.call = async (role, { prompt = '', model = null, request = true } = {}) => {
    const text = `${request ? `Read ${s.requestFile} first. ` : ''}${prompt}`;
    return denied(codex
      ? await b.tool('spawn_agent', { message: text, agent_type: role.split(':').pop() })
      : await b.tool('Agent', { subagent_type: role, description: 'shard', prompt: text, ...(model ? { model } : {}) }));
  };
  let agents = 0;
  /** Starts a role that must start, and gives the child. */
  b.start = async (role, options) => {
    assert.equal(await b.call(role, options), null, `${role} starts`);
    const agent = { agent_id: `agent-${agents += 1}`, agent_type: codex ? role.split(':').pop() : role };
    await send('SubagentStart', agent);
    return agent;
  };
  /** Dispatches and starts an implementer that changes one file and ends. */
  b.build = async (options = {}) => {
    await b.dispatch({ ...(options.reopen ? { reopen: true } : {}) });
    const agent = await b.start(FIXER, { model: 'sonnet', ...options });
    await b.work(agent);
    return agent;
  };
  b.work = async (agent, file = `src/${agent.agent_id}.mjs`) => {
    await b.tool(codex ? 'apply_patch' : 'Edit', codex ? { command: `*** Begin Patch\n*** Update File: ${file}\n@@\n-a\n+b\n*** End Patch` } : { file_path: join(s.project, file), old_string: 'a', new_string: 'b' }, agent);
    await send('SubagentStop', { ...agent, last_assistant_message: 'done' });
  };
  /** The next implementer's refusal, on its own dispatch, or null. */
  b.next = async (options = {}) => {
    await b.dispatch(options.dispatch);
    return b.call(FIXER, { model: 'sonnet', ...options });
  };
  b.reviewer = async () => {
    await b.dispatch({ role: 'code-reviewer' });
    const agent = await b.start(REVIEWER, { model: 'sonnet' });
    await b.shell('npm test', agent);
    return agent;
  };
  b.record = (verdict, ...more) => {
    const run = b.cli('review', 'record', '--verdict', verdict, ...(verdict === 'BLOCK' && more.length === 0 ? ['--findings', '2'] : more));
    assert.equal(run.status, 0, run.stderr);
  };
  /** A review of what stands: the reviewer runs a check and ends, and its verdict is recorded. */
  b.review = async (verdict) => {
    const agent = await b.reviewer();
    await send('SubagentStop', { ...agent, last_assistant_message: 'the review is done' });
    b.record(verdict);
  };
  /** Changes the run in the sealed session state, to what another version of the gate would have left. */
  b.change = async (edit) => {
    const at = { path: s.sessionFile, env: s.env, home: s.home, project: s.project };
    const { state, context } = await loadSealed({ ...at, sessionId: s.id });
    edit(state.run);
    await saveSealed({ path: s.sessionFile, text: JSON.stringify(state), context });
  };

  await b.send('UserPromptSubmit', { prompt: 'fix the checkout total rounding in the cart' });
  await b.tool('Skill', { skill: 'orchestrate-core' });
  const args = light ? ['run', 'start', '--light', '--type', 'BUG_FIX'] : ['run', 'start', '--type', 'BUG_FIX', ...(shards === null ? [] : ['--shards', String(shards)])];
  assert.equal(denied(await b.shell(`llm-orchestrator ${args.join(' ')}`)), null, 'the run opens');
  assert.equal(b.cli(...args).status, 0);
  if (debugging) await b.tool('Skill', { skill: 'superpowers:systematic-debugging' });
  return b;
}
