// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// The `explore` phase: every task type routes it for the read-only `explore` role and for no other, and its dispatch
// pays for an `explore` subagent start alone. Gate rows go through `handleHook` in real temporary projects.
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { approvedClosed } from '../lib/review-state.mjs';
import { handleHook } from '../lib/flow-gate.mjs';
import { requestPath } from '../lib/request-file.mjs';
import { classify, loadMatrix, maxPair, TASK_TYPES, COMPLEXITIES } from '../lib/router.mjs';
import { fixture } from './dispatch-fixture.mjs';

const matrix = loadMatrix();
const CHEAP = matrix.task_flows.RESEARCH.phases.find((entry) => entry.phase === 'source_collection').pair;
const ROLES = JSON.parse(readFileSync(new URL('../registries/agent-roles.json', import.meta.url), 'utf8')).roles.map((role) => role.id);

test('the reported call: a FEATURE `explore` dispatch of the explore role on payments is routed', async (t) => {
  const f = await fixture(t);
  const result = f.dispatch(['--task-type', 'FEATURE', '--phase', 'explore', '--role', 'explore', '--area', 'payments'], { json: true });
  assert.equal(result.status, 0, result.stderr);
  const { dispatch } = JSON.parse(result.stdout);
  assert.equal(`${dispatch.tier} ${dispatch.thinking_level}`, matrix.risk_floors.payments.non_writing);
});

test('the CLI refuses the `explore` phase to a writer, and says whom it is for', async (t) => {
  const f = await fixture(t);
  const result = f.dispatch(['--task-type', 'FEATURE', '--phase', 'explore', '--role', 'backend-fixer', '--area', 'none']);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Valid phases: plan, tdd, implementation, mechanical, review, re_review/);
  assert.match(result.stderr, /`explore` phase is for the `explore` role/);
});

// The read-only roles the `explore` phase seats (audit C11): explore, and the tracer and the telemetry collector.
const SCOUTS = ['explore', 'route-data-flow-tracer', 'production-telemetry-collector'];

test('invariant: every task type routes the explore phase read-only for its read-only roles, and refuses it to every other role', () => {
  assert.ok(SCOUTS.every((role) => ROLES.includes(role)));
  for (const task_type of TASK_TYPES) {
    for (const role of SCOUTS.flatMap((id) => [id, `llm-orchestrator:${id}`])) {
      for (const complexity of COMPLEXITIES) {
        const routed = classify({ task_type, phase: 'explore', role, complexity, step_up: 1, harness: 'claude' });
        assert.equal(routed.pair, maxPair(CHEAP, matrix.agent_defaults[role.split(':').pop()]), `${task_type} ${role} ${complexity}`);
        assert.equal(routed.review_seat, false);
      }
      for (const [area, floor] of Object.entries(matrix.risk_floors)) {
        assert.equal(classify({ task_type, phase: 'explore', role, area }).pair, maxPair(maxPair(CHEAP, matrix.agent_defaults[role.split(':').pop()]), floor.non_writing ?? floor.implementation), `${task_type} ${area}`);
      }
    }
    const others = ROLES.filter((role) => !SCOUTS.includes(role)).flatMap((role) => [role, `llm-orchestrator:${role}`]);
    for (const role of [...others, null, 'generalist', 'Explore-writer']) {
      assert.throws(() => classify({ task_type, phase: 'explore', role }),
        (error) => matrix.task_flows[task_type].phases.every((entry) => error.message.includes(entry.phase)) && /Valid phases: .*`explore` phase is for the `explore` role/.test(error.message),
        `${task_type} ${role}`);
    }
  }
});

// ------------------------------------------------------------------ the gate

/** A request the router reads MODERATE (a FEATURE owes its failing test), or COMPLEX (its plan too). */
const requestOf = (interfaces) => {
  const parts = ['Implement the following interfaces.'];
  for (let index = 0; index < interfaces; index += 1) parts.push(`### Interface ${index}\n\`\`\`python\ndef handler_${index}(value, strict=False):\n    ...\n\`\`\`\nIt raises ValueError when the value is invalid.`);
  let text = parts.join('\n\n');
  while (Buffer.byteLength(text) < 3000) text += '\nThe behaviour is described in prose here, with the surrounding context of the product.';
  return text;
};
const denied = (output) => (output?.hookSpecificOutput?.permissionDecision === 'deny' ? output.hookSpecificOutput.permissionDecisionReason : null);
const EXPLORE = 'llm-orchestrator dispatch --task-type FEATURE --phase explore --role explore --area none';
const UNROUTED = /cost-effective routing is enforced/;

async function rig(t, { interfaces = 2, harness = null, complexity = null } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'explore-'));
  const home = await mkdtemp(join(tmpdir(), 'explore-home-'));
  t.after(() => Promise.all([rm(root, { recursive: true, force: true }), rm(home, { recursive: true, force: true })]));
  await mkdir(join(root, '.git'));
  await mkdir(join(root, '.orchestrator-run'));
  let now = Date.now();
  let calls = 0;
  const env = { LLM_ORCHESTRATOR_STATE: join(home, 'state') };
  const send = (hook_event_name, more = {}) => handleHook({
    payload: { hook_event_name, session_id: 's1', cwd: root, tool_use_id: `t${++calls}`, prompt_id: `p${++calls}`, ...(harness ? { harness } : {}), ...more },
    project: root, env, home, now: (now += 1000),
  });
  const tool = (tool_name, tool_input) => send('PreToolUse', { tool_name, tool_input });
  const shell = (command) => tool('Bash', { command });
  const prompt = `Read ${requestPath(root, 's1')} first, then do the work.`;
  await send('UserPromptSubmit', { prompt: requestOf(interfaces) });
  await tool('Skill', { skill: 'orchestrate-core' });
  // S3: an undeclared FEATURE reads MODERATE whatever its size, so a COMPLEX run declares its level at start.
  assert.equal(denied(await shell(`llm-orchestrator run start --type FEATURE --shards 3${complexity ? ` --complexity ${complexity}` : ''}`)), null);
  const start = (role) => tool('Agent', { subagent_type: role.includes(':') || /^[A-Z]/.test(role) ? role : `llm-orchestrator:${role}`, prompt });
  return { shell, tool, start, prompt };
}

test('gate: an `explore` dispatch pays for one explore start and for no other role', async (t) => {
  const r = await rig(t);
  await r.shell(EXPLORE);
  for (const role of ['backend-fixer', 'test-engineer', 'code-reviewer', 'general', 'route-data-flow-tracer', 'advisor']) {
    assert.match(denied(await r.start(role)) ?? '', UNROUTED, role);
  }
  assert.equal(denied(await r.start('explore')), null);
  assert.match(denied(await r.start('explore')) ?? '', UNROUTED, 'the one credit is spent');
});

test('gate: an `explore` dispatch of the tracer or the telemetry collector pays for a start of that role alone', async (t) => {
  const r = await rig(t);
  await r.shell('llm-orchestrator dispatch --task-type FEATURE --phase explore --role route-data-flow-tracer --area none');
  for (const role of ['backend-fixer', 'explore', 'production-telemetry-collector', 'code-reviewer']) {
    assert.match(denied(await r.start(role)) ?? '', UNROUTED, role);
  }
  assert.equal(denied(await r.start('route-data-flow-tracer')), null);
  assert.match(denied(await r.start('route-data-flow-tracer')) ?? '', UNROUTED, 'the one credit is spent');
  await r.shell('llm-orchestrator dispatch --task-type FEATURE --phase Explore --role Production-Telemetry-Collector --area none');
  assert.equal(denied(await r.start('production-telemetry-collector')), null);
});

test('gate: an `explore` dispatch the CLI refuses (a reviewer, a writer) pays for nothing', async (t) => {
  const r = await rig(t);
  await r.shell('llm-orchestrator dispatch --task-type FEATURE --phase explore --role code-reviewer --area none');
  await r.shell('llm-orchestrator dispatch --task-type FEATURE --phase explore --role backend-fixer --area none');
  for (const role of ['code-reviewer', 'backend-fixer', 'explore']) assert.match(denied(await r.start(role)) ?? '', UNROUTED, role);
});

test('gate: the built-in Explore agent is an explore start; a loop of explore dispatches pays one each', async (t) => {
  const r = await rig(t);
  await r.shell('for source in a b; do llm-orchestrator dispatch --task-type FEATURE --phase explore --role explore --area none --tags $source; done');
  assert.equal(denied(await r.start('Explore')), null);
  assert.equal(denied(await r.start('explore')), null);
  assert.ok(denied(await r.start('explore')));
});

test('gate: an explore start takes the explore credit first and leaves the other dispatch its own', async (t) => {
  const r = await rig(t);
  await r.shell('llm-orchestrator dispatch --task-type FEATURE --phase tdd --role test-engineer --area none');
  await r.shell(EXPLORE);
  assert.equal(denied(await r.start('explore')), null);
  assert.equal(denied(await r.start('test-engineer')), null);
});

test('gate: an explore dispatch with no --area pays for nothing', async (t) => {
  const r = await rig(t);
  await r.shell('llm-orchestrator dispatch --task-type FEATURE --phase explore --role explore');
  assert.ok(denied(await r.start('explore')));
});

test('gate: an explore dispatch is not the tdd phase, nor the decision phase of a COMPLEX run', async (t) => {
  const moderate = await rig(t);
  await moderate.shell(EXPLORE);
  await moderate.shell('llm-orchestrator budget spend --tier S --area none');
  assert.match(denied(await moderate.start('backend-fixer')) ?? '', /failing test first[\s\S]*not dispatched that phase/);

  const complex = await rig(t, { interfaces: 6, complexity: 'COMPLEX' });
  await complex.shell(EXPLORE);
  await complex.shell('llm-orchestrator budget spend --tier S --area none');
  assert.match(denied(await complex.start('backend-fixer')) ?? '', /its plan is decided before any subagent writes/);
});

test('gate: the phase the CLI reads (the last one) is what counts', async (t) => {
  const r = await rig(t);
  await r.shell('llm-orchestrator dispatch --task-type FEATURE --phase tdd --phase explore --role explore --area none');
  await r.shell('llm-orchestrator budget spend --tier S --area none');
  assert.match(denied(await r.start('backend-fixer')) ?? '', /not dispatched that phase/);
});

test('gate: on Codex an explore dispatch pays for the `explorer` child, never for a writing or unnamed one', async (t) => {
  const r = await rig(t, { harness: 'codex' });
  await r.shell(EXPLORE);
  const spawn = (agent_type) => r.tool('spawn_agent', { ...(agent_type ? { agent_type } : {}), message: r.prompt });
  for (const type of ['worker', 'default', null]) assert.match(denied(await spawn(type)) ?? '', UNROUTED, String(type));
  assert.equal(denied(await spawn('explorer')), null);
});

test('an explore dispatch does not reopen approved work', () => {
  const entries = [{ kind: 'verdict', verdict: 'APPROVE' }, { kind: 'dispatch', role: 'explore', phase: 'explore', reopen: true }];
  assert.equal(approvedClosed(entries), true);
  assert.equal(approvedClosed([...entries, { kind: 'dispatch', role: 'backend-fixer', phase: 'implementation', reopen: true }]), false);
});
