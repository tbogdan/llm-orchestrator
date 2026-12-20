// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// E2: asking for the advisor gets the advisor. A dispatch of the `advisor` role seats the frontier tier (the F model of the
// harness: claude-fable-5-2, family "fable", on Claude Code), whatever the phase pair or the complexity, under the 10%
// frontier cap of lib/budget.mjs; the gate then accepts the start on that model. Today the role takes the phase pair
// (S T3 sonnet for a FEATURE plan, X T3 opus at CRITICAL) and the start on "fable" is refused as a silent override.
//
// Everything runs through the real CLI and the real `handleHook`, on the Claude Code harness and the registry inventory the
// other dispatch tests use (tests/dispatch-fixture.mjs, tests/group7-decisions.test.mjs).
//
// Interfaces these tests fix where the spec leaves them open:
//   - `dispatch --role llm-orchestrator:advisor` JSON: `dispatch.tier === 'F'`, `dispatch.agent_model === 'fable'`,
//     `dispatch.model` a fable model; with `--score-margin off` too (the seat is the role's, not an equal-score swap).
//   - Its text output has a `next:` line that tells the model to pass: `model "fable"`.
//   - A dispatch whose learning answers `advisor` (a CRITICAL FEATURE plan) prints a `next:` consult line that names the
//     frontier model to pass ("fable" or claude-fable-5-2), not only a placeholder.
//   - With the frontier cap spent, the advisor dispatch seats tier X (opus) and the text output has a line containing
//     `degraded: advisor`; the dispatch still exits 0.
//   - The gate: after the advisor dispatch, an Agent start of the advisor on "fable" is not refused; one on a lower model
//     ("opus", "sonnet") is refused and the reason names "fable".
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { handleHook } from '../lib/flow-gate.mjs';
import { requestPath } from '../lib/request-file.mjs';
import { fixture, linesWith } from './dispatch-fixture.mjs';

const CLI = fileURLToPath(new URL('../bin/llm-orchestrator.mjs', import.meta.url));
const ROLE = (name) => `llm-orchestrator:${name}`;
const denied = (output) => (output?.hookSpecificOutput?.permissionDecision === 'deny' ? output.hookSpecificOutput.permissionDecisionReason : null);
const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('LLM_ORCHESTRATOR_') && !name.startsWith('CLAUDE') && name !== 'XDG_STATE_HOME'));
const quote = (word) => (/[\s"']/.test(word) ? JSON.stringify(word) : word);

const ADVISOR = ['--task-type', 'FEATURE', '--phase', 'plan', '--role', ROLE('advisor'), '--area', 'none'];
const PLAN = ['--task-type', 'FEATURE', '--phase', 'plan', '--role', ROLE('orchestrator'), '--area', 'none'];
const REVIEW = ['--task-type', 'FEATURE', '--phase', 'review', '--role', ROLE('code-reviewer'), '--area', 'none'];

const MODERATE = (() => {
  const parts = ['Implement the following interfaces.'];
  for (let index = 0; index < 2; index += 1) parts.push(`### Interface ${index}\n\`\`\`python\ndef handler_${index}(value, strict=False):\n    ...\n\`\`\`\nIt raises ValueError when the value is invalid.`);
  let text = parts.join('\n\n');
  while (Buffer.byteLength(text) < 3000) text += '\nThe behaviour is described in prose here, with the surrounding context of the product.';
  return text;
})();

function brief(f, args, { dry = true } = {}) {
  const run = f.run('llm-orchestrator.mjs', ['dispatch', ...args, '--harness', 'claude', '--json', ...(dry ? ['--dry-run'] : []), '--project', f.project]);
  assert.equal(run.status, 0, run.stderr);
  return JSON.parse(run.stdout);
}
function text(f, args, { dry = true } = {}) {
  const run = f.run('llm-orchestrator.mjs', ['dispatch', ...args, '--harness', 'claude', ...(dry ? ['--dry-run'] : []), '--project', f.project]);
  assert.equal(run.status, 0, run.stderr);
  return run.stdout;
}

// ------------------------------------------------------------------ the seat
test('E2: an advisor dispatch on a FEATURE plan seats the frontier tier, model fable, and its next: line says to pass "fable"', async (t) => {
  const f = await fixture(t);
  for (const extra of [[], ['--score-margin', 'off']]) {
    const d = brief(f, [...ADVISOR, ...extra]).dispatch;
    assert.equal(d.tier, 'F', `the advisor role is the frontier seat (${extra.join(' ') || 'default margin'}): ${d.tier} ${d.thinking_level} ${d.model}`);
    assert.equal(d.agent_model, 'fable');
    assert.match(String(d.model), /fable/);
  }
  const out = text(f, [...ADVISOR, '--score-margin', 'off']);
  assert.equal(linesWith(out, /^next:/, /model "fable"/).length, 1, `a next: line names the model to pass:\n${out}`);
});

test('E2: the advisor seat is the frontier at CRITICAL too (today X T3 opus), with no equal-score swap behind it', async (t) => {
  const f = await fixture(t);
  const d = brief(f, [...ADVISOR, '--complexity', 'CRITICAL', '--score-margin', 'off']).dispatch;
  assert.equal(d.tier, 'F', `${d.tier} ${d.thinking_level} ${d.model}`);
  assert.equal(d.agent_model, 'fable');
});

test('E2: a dispatch whose learning answers advisor names the frontier model to pass in its consult line', async (t) => {
  const f = await fixture(t);
  const critical = [...PLAN, '--complexity', 'CRITICAL'];
  assert.equal(brief(f, critical).learning.action, 'advisor', 'baseline: a CRITICAL FEATURE plan with no card consults the advisor');
  const consult = linesWith(text(f, critical), /^next:/, /advisor/, /consult/i);
  assert.equal(consult.length >= 1, true, 'the consult line');
  assert.match(consult.join('\n'), /"fable"|claude-fable-5-2/, `it names the frontier model to pass:\n${consult.join('\n')}`);
});

test('E2 control: the other roles keep their seats (orchestrator plan S T3, code-reviewer S T3 on sonnet)', async (t) => {
  const f = await fixture(t);
  for (const args of [PLAN, REVIEW]) {
    const d = brief(f, [...args, '--score-margin', 'off']).dispatch;
    assert.equal(`${d.tier} ${d.thinking_level}`, 'S T3', args.join(' '));
    assert.equal(d.agent_model, 'sonnet', args.join(' '));
  }
});

// ------------------------------------------------------------------ the frontier cap
test('E2: with the frontier cap spent by normal tasks the advisor still takes the frontier seat (it is outside the cap), with no degraded line', async (t) => {
  const f = await fixture(t);
  // Two frontier dispatches of a window of 20: a third would be 15% of the 10% cap.
  for (let index = 0; index < 2; index += 1) {
    const spent = f.run('llm-orchestrator.mjs', ['budget', 'spend', '--tier', 'F', '--kind', 'task', '--task', `earlier-${index}`, '--project', f.project]);
    assert.equal(spent.status, 0, `setup: frontier dispatch ${index + 1}: ${spent.stderr}`);
  }
  const check = f.run('llm-orchestrator.mjs', ['budget', 'check', '--tier', 'F', '--kind', 'task', '--project', f.project]);
  assert.equal(check.status, 2, `setup: the cap is spent: ${check.stdout}`);
  const d = brief(f, ADVISOR, { dry: false }).dispatch;
  assert.equal(d.tier, 'F', `the advisor keeps the frontier seat: ${d.tier} ${d.model}`);
  assert.equal(d.agent_model, 'fable');
  const out = text(f, ADVISOR, { dry: false });
  assert.equal(linesWith(out, /degraded: advisor/).length, 0, `no degraded line:\n${out}`);
});

test('E2: within the cap the advisor dispatch (not a dry run) is recorded on the frontier tier', async (t) => {
  const f = await fixture(t);
  const d = brief(f, ADVISOR, { dry: false });
  assert.equal(d.dispatch.tier, 'F');
  assert.equal(d.budget.recorded, true);
  assert.equal(d.budget.frontier?.count, 0, `the advisor is not counted against the cap: ${JSON.stringify(d.budget)}`);
  assert.equal(d.budget.frontier?.advisor_count, 1);
});

// ------------------------------------------------------------------ the gate
/** A FEATURE run on Claude Code: the gate and the CLI in one session, an advisor dispatched (really run and seen). */
async function advised(t) {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'advisor-seat-')));
  t.after(() => rm(base, { recursive: true, force: true }));
  const root = join(base, 'project');
  const home = join(base, 'home');
  const state = join(base, 'state');
  for (const directory of [join(root, '.git'), home, state]) await mkdir(directory, { recursive: true });
  let now = Date.now();
  // A call in the same millisecond as the one before waits for the next, so that the clock is never ahead of the one the CLI reads.
  const tick = () => { while (Date.now() <= now); return (now = Date.now()); };
  let calls = 0;
  const send = (hook_event_name, extra = {}) => handleHook({ payload: { hook_event_name, session_id: 's1', cwd: root, tool_use_id: `t${++calls}`, prompt_id: `p${++calls}`, ...extra }, project: root, env: { LLM_ORCHESTRATOR_STATE: state }, home, now: tick() });
  const tool = (tool_name, tool_input, extra = {}) => send('PreToolUse', { tool_name, tool_input, ...extra });
  const shell = (command) => tool('Bash', { command });
  const cli = (args) => spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', cwd: root, env: { ...cleanEnv(), HOME: home, LLM_ORCHESTRATOR_STATE: state, LLM_ORCHESTRATOR_SESSION: 's1', CLAUDE_PROJECT_DIR: root } });
  const command = async (args) => { const run = cli(args); await shell(`llm-orchestrator ${args.map(quote).join(' ')}`); return run; };
  await send('UserPromptSubmit', { prompt: MODERATE });
  await tool('Skill', { skill: 'orchestrate-core' });
  await shell('llm-orchestrator run start --type FEATURE --shards 3');
  assert.equal(cli(['run', 'start', '--type', 'FEATURE', '--shards', '3']).status, 0);
  const dispatched = await command(['dispatch', ...ADVISOR, '--harness', 'claude', '--json', '--project', root]);
  assert.equal(dispatched.status, 0, dispatched.stderr);
  // E3: the advisor start waits for the memory/strategy-card decision; "continue the advisor call" is recorded first, so
  // only the seat is under test here.
  await command(['strategy', 'consider', '--task-type', 'FEATURE', '--phase', 'plan', '--none', '--reason', 'no card or memory note covers this plan', '--memory-checked', '--project', root]);
  const start = async (model) => {
    await shell('llm-orchestrator budget spend --tier F --kind advisor --area none');
    return tool('Agent', { subagent_type: ROLE('advisor'), description: 'advisor consult', prompt: `Decision packet. Read ${requestPath(root, 's1')} first.`, ...(model ? { model } : {}) });
  };
  return { brief: JSON.parse(dispatched.stdout), start };
}

test('E2: the gate accepts the advisor start on the frontier model the dispatch printed', async (t) => {
  const { brief: printed, start } = await advised(t);
  assert.equal(printed.dispatch.agent_model, 'fable', `the dispatch printed ${printed.dispatch.agent_model}`);
  const reason = denied(await start('fable'));
  assert.equal(reason, null, `the advisor on "fable" is the routed seat, not a silent override: ${reason}`);
});

test('E2: an advisor start on a lower model than the brief printed is still refused, naming fable', async (t) => {
  const { start } = await advised(t);
  for (const lower of ['opus', 'sonnet']) {
    const reason = denied(await start(lower));
    assert.ok(reason, `the advisor on "${lower}" must be refused`);
    assert.match(reason, /fable/, `the refusal names the printed model: ${reason}`);
  }
});
