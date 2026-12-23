// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// The order a code run is held to: an advisor answer is followed by a consult before a subagent writes,
// a FEATURE gets its failing test before its implementer, and a later implementer over work already
// done waits for `systematic-debugging`. The charters say what a reproduction is built from.
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { noteAdvisorEvent, readAdvisorEvents } from '../lib/advisor.mjs';
import { handleHook } from '../lib/flow-gate.mjs';
import { requestPath, sessionKey, writeRequest } from '../lib/request-file.mjs';

const bin = (name) => fileURLToPath(new URL(`../bin/${name}`, import.meta.url));
const denied = (output) => (output?.hookSpecificOutput?.permissionDecision === 'deny' ? output.hookSpecificOutput.permissionDecisionReason : null);
const said = (output) => output?.hookSpecificOutput?.additionalContext ?? '';

/** A request that reads MODERATE: two interfaces, a few kilobytes. A SIMPLE one owes no failing test first. */
const MODERATE = (() => {
  const parts = ['Implement the following interfaces.'];
  for (let index = 0; index < 2; index += 1) parts.push(`### Interface ${index}\n\`\`\`python\ndef handler_${index}(value, strict=False):\n    ...\n\`\`\`\nIt raises ValueError when the value is invalid.`);
  let text = parts.join('\n\n');
  while (Buffer.byteLength(text) < 3000) text += '\nThe behaviour is described in prose here, with the surrounding context of the product.';
  return text;
})();

async function bench({ type = 'FEATURE', env = {}, before = null, text = MODERATE, payload = {}, declare = '' } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'flow-order-'));
  const home = await mkdtemp(join(tmpdir(), 'flow-order-home-'));
  await mkdir(join(root, '.git'));
  await mkdir(join(root, '.orchestrator-run'));
  let now = Date.now();
  let calls = 0;
  if (before) await noteAdvisorEvent(root, before, now - 60000, {});
  const send = (hook_event_name, extra = {}) => handleHook({ payload: { hook_event_name, session_id: 's1', cwd: root, tool_use_id: `t${++calls}`, prompt_id: `p${++calls}`, ...payload, ...extra }, project: root, env, home, now: (now += 1000) });
  const tool = (tool_name, tool_input) => send('PreToolUse', { tool_name, tool_input });
  const shell = (command) => tool('Bash', { command });
  const file = requestPath(root, 's1');
  await send('UserPromptSubmit', { prompt: text });
  await tool('Skill', { skill: 'orchestrate-core' });
  await shell(`llm-orchestrator run start --type ${type} --shards 3${declare}`);
  const start = async (role, extra = {}) => {
    await shell('llm-orchestrator budget spend --tier S --area none');
    return tool('Agent', { subagent_type: `llm-orchestrator:${role}`, prompt: `Read ${file} first, then do the work.`, ...extra });
  };
  const tddDispatch = () => shell('llm-orchestrator dispatch --task-type FEATURE --phase tdd --role llm-orchestrator:test-engineer --area none');
  const tdd = async () => { await tddDispatch(); return start('test-engineer'); };
  // Written as the CLI writes it: with the session it ran in, or with none (an older CLI).
  const record = (kind, session = null) => noteAdvisorEvent(root, kind, (now += 1000), session ? { LLM_ORCHESTRATOR_SESSION: session } : {});
  const child = (agent_id, role, tool_name, tool_input) => send('PreToolUse', { agent_id, agent_type: `llm-orchestrator:${role}`, tool_name, tool_input });
  const began = (agent_id, role) => send('SubagentStart', { agent_id, agent_type: `llm-orchestrator:${role}` });
  const answer = () => send('PostToolUse', { tool_name: 'AskUserQuestion', tool_input: {}, tool_response: { questions: [{ question: 'Skip?' }], answers: { 'Skip?': 'Yes' } } });
  return { root, home, shell, tool, start, tdd, tddDispatch, record, child, began, answer };
}

// 1. The advisor answer is followed.
test('after a routing call answered advisor, a subagent that writes waits for the consult', async () => {
  const b = await bench();
  await b.tddDispatch();
  assert.equal(denied(await b.start('test-engineer')), null, 'nothing is owed before the answer');
  await b.record('advisor_due');
  const reason = denied(await b.start('backend-fixer'));
  assert.match(reason, /answered advisor/);
  assert.match(reason, /strategy advisor --packet/);
  assert.match(reason, /tools skip advisor/);
  assert.ok(denied(await b.start('test-engineer')), 'the test-engineer writes too');
  assert.equal(denied(await b.start('explore')), null, 'a read-only role is not held');
  assert.equal(denied(await b.start('advisor')), null);
  await b.began('adv1', 'advisor');
  assert.equal(denied(await b.start('backend-fixer')), null, 'the advisor subagent started');
});

test('a `strategy advisor --run` that answered settles the hold; one that failed releases it with a note', async () => {
  const ok = await bench();
  await ok.tdd();
  await ok.record('advisor_due');
  assert.ok(denied(await ok.start('backend-fixer')));
  await ok.record('consult');
  assert.equal(denied(await ok.start('backend-fixer')), null);

  const failed = await bench();
  await failed.tdd();
  await failed.record('advisor_due');
  await failed.record('consult_failed');
  const output = await failed.start('backend-fixer');
  assert.equal(denied(output), null, 'a failed consult never deadlocks the run');
  assert.match(said(output), /advisor consult failed/i);
  assert.doesNotMatch(said(await failed.start('backend-fixer')), /advisor consult failed/i, 'said once');
});

test('the advisor hold is waived only by the user, is not owed for an answer older than the run, and is off with NO_ENFORCE', async () => {
  const b = await bench();
  await b.tdd();
  await b.record('advisor_due');
  assert.match(denied(await b.shell('llm-orchestrator tools skip advisor --reason "no budget"')), /only the user/);
  await b.tool('AskUserQuestion', { questions: [] });
  await b.answer();
  assert.equal(denied(await b.shell('llm-orchestrator tools skip advisor --reason "the user said so"')), null);
  assert.equal(denied(await b.start('backend-fixer')), null);

  const old = await bench({ before: 'advisor_due' });
  await old.tdd();
  assert.equal(denied(await old.start('backend-fixer')), null);

  const off = await bench({ env: { LLM_ORCHESTRATOR_NO_ENFORCE: '1' } });
  await off.record('advisor_due');
  assert.equal(denied(await off.start('backend-fixer')), null);
});

const BIG = (() => {
  const parts = ['Implement the following interfaces.'];
  for (let index = 0; index < 6; index += 1) parts.push(`### Interface ${index}\n\`\`\`python\ndef handler_${index}(value, strict=False):\n    ...\n\`\`\`\nIt raises ValueError when the value is invalid.`);
  let text = parts.join('\n\n');
  while (Buffer.byteLength(text) < 21 * 1024) text += '\nThe behaviour is described in prose here, with the surrounding context of the product.';
  return text;
})();

async function cliProject() {
  const root = await mkdtemp(join(tmpdir(), 'flow-order-cli-'));
  const home = await mkdtemp(join(tmpdir(), 'flow-order-cli-home-'));
  await mkdir(join(root, '.git'));
  await mkdir(join(root, '.orchestrator-run'));
  await writeRequest(root, 's1', [BIG]);
  const run = (name, args, env = {}) => spawnSync(process.execPath, [bin(name), ...args, ...(name === 'dispatch.mjs' ? ['--explain'] : []), '--project', root], { encoding: 'utf8', env: { ...process.env, HOME: home, LLM_ORCHESTRATOR_SESSION: 's1', ...env } });
  return { root, home, run };
}
const kinds = async (root) => (await readAdvisorEvents(root)).map((entry) => entry.kind);

test('dispatch and strategy decide record an advisor answer where the gate reads it; a dry run records nothing', async () => {
  const p = await cliProject();
  const args = ['--task-type', 'FEATURE', '--phase', 'plan', '--role', 'llm-orchestrator:orchestrator', '--area', 'none'];
  const dry = p.run('dispatch.mjs', [...args, '--dry-run']);
  assert.match(dry.stdout, /^learning: advisor/m, dry.stdout + dry.stderr);
  assert.deepEqual(await kinds(p.root), []);
  const real = p.run('dispatch.mjs', args);
  assert.match(real.stdout, /^learning: advisor/m, real.stdout + real.stderr);
  assert.match(real.stdout, /^next: consult the advisor once.*subagent that writes.*refused until/m);
  assert.deepEqual(await kinds(p.root), ['advisor_due']);

  const q = await cliProject();
  const decided = q.run('strategy.mjs', ['decide', '--task-type', 'FEATURE', '--phase', 'plan']);
  assert.match(decided.stdout, /^advisor: /m, decided.stdout + decided.stderr);
  assert.deepEqual(await kinds(q.root), ['advisor_due']);
});

test('a `strategy advisor --run` that cannot run records the failure, with no model too; only a missing packet records nothing', async () => {
  const p = await cliProject();
  const packet = join(p.root, 'PACKET.md');
  await writeFile(packet, 'Decision: which of two designs.\n');
  const usage = p.run('strategy.mjs', ['advisor', '--run', '--harness', 'claude']);
  assert.notEqual(usage.status, 0);
  assert.deepEqual(await kinds(p.root), []);
  // No model: the consult cannot run, and saying so releases the hold instead of leaving the run to wait.
  const modelless = p.run('strategy.mjs', ['advisor', '--packet', packet, '--harness', 'claude', '--run']);
  assert.notEqual(modelless.status, 0);
  assert.match(modelless.stderr, /needs --model[\s\S]*released/);
  assert.deepEqual(await kinds(p.root), ['consult_failed']);
  // No such program on the PATH: the consult cannot start.
  const failed = p.run('strategy.mjs', ['advisor', '--packet', packet, '--harness', 'claude', '--model', 'claude-opus-4-7', '--run'], { PATH: join(p.root, 'no-bin') });
  assert.notEqual(failed.status, 0, failed.stdout);
  assert.match(failed.stderr, /hold .*released|released/i, failed.stderr);
  assert.deepEqual(await kinds(p.root), ['consult_failed', 'consult_failed']);
  assert.ok((await readAdvisorEvents(p.root)).every((entry) => entry.session === sessionKey('s1')), 'each record names the session it ran in');
});

test('the advisor refusal leads with the advisor role and gives the CLI form with its model', async () => {
  const b = await bench();
  await b.tdd();
  await b.record('advisor_due');
  const reason = denied(await b.start('backend-fixer'));
  assert.ok(reason.indexOf('llm-orchestrator:advisor') !== -1 && reason.indexOf('llm-orchestrator:advisor') < reason.indexOf('strategy advisor --packet'), reason);
  assert.match(reason, /strategy advisor --packet PACKET\.md --harness <harness> --model <[^>]*frontier[^>]*> --run/);
});

test('an advisor record of another session neither holds nor settles this one; one without a session counts for all', async () => {
  const other = await bench();
  await other.tdd();
  await other.record('advisor_due', 'another-session');
  assert.equal(denied(await other.start('backend-fixer')), null, 'another session was told to consult');
  const mine = await bench();
  await mine.tdd();
  await mine.record('advisor_due', 's1');
  assert.ok(denied(await mine.start('backend-fixer')));
  await mine.record('consult', 'another-session');
  await mine.record('consult_failed', 'another-session');
  assert.ok(denied(await mine.start('backend-fixer')), "another session's consult is not this run's");
  await mine.record('consult', 's1');
  assert.equal(denied(await mine.start('backend-fixer')), null);
  const p = await cliProject();
  p.run('dispatch.mjs', ['--task-type', 'FEATURE', '--phase', 'plan', '--role', 'llm-orchestrator:orchestrator', '--area', 'none']);
  assert.deepEqual((await readAdvisorEvents(p.root)).map(({ kind, session }) => [kind, session]), [['advisor_due', sessionKey('s1')]]);
});

test('a generic writer is held like `general`: a Codex worker or default child, not an explorer', async () => {
  const codex = { harness: 'codex', turn_id: 'turn-1' };
  for (const agent_type of ['worker', 'default', undefined]) {
    const b = await bench({ payload: codex });
    await b.shell('llm-orchestrator budget spend --tier S --area none');
    assert.match(denied(await b.tool('spawn_agent', { message: 'build it', ...(agent_type ? { agent_type } : {}) })), /--phase tdd/, String(agent_type));
  }
  const b = await bench({ payload: codex });
  await b.shell('llm-orchestrator budget spend --tier S --area none');
  assert.equal(denied(await b.tool('spawn_agent', { message: 'look around', agent_type: 'explorer' })), null);
  // A built-in child of a review dispatch is the reviewer, not a writer.
  await b.shell('llm-orchestrator dispatch --task-type FEATURE --phase review --role code-reviewer --area none');
  assert.equal(denied(await b.tool('spawn_agent', { message: 'review it' })), null);
});

// S3: a FEATURE's level is declared (run start or dispatch --complexity), never read from the words of a short request.
test('a SIMPLE feature owes no failing test first: declared on a dispatch, or declared at run start', async () => {
  const declared = await bench();
  await declared.shell('llm-orchestrator dispatch --task-type FEATURE --phase implementation --role llm-orchestrator:backend-fixer --area none --complexity SIMPLE --complexity-reason "a one-line change"');
  assert.equal(denied(await declared.start('backend-fixer')), null);
  const short = await bench({ text: 'Add a --quiet flag to the export command.', declare: ' --complexity SIMPLE' });
  assert.equal(denied(await short.start('backend-fixer')), null);
  const undeclared = await bench({ text: 'Add a --quiet flag to the export command.' });
  assert.match(denied(await undeclared.start('backend-fixer')), /--phase tdd/, 'an undeclared FEATURE reads MODERATE, whatever its words');
  const raised = await bench({ text: 'Add a --quiet flag to the export command.' });
  await raised.shell('llm-orchestrator route --task FEATURE --phase implementation --complexity MODERATE');
  assert.match(denied(await raised.start('backend-fixer')), /--phase tdd/, 'a declared complexity wins over the reading');
});

test('the fix-round skill is waived by the user only: `tools skip workflow.systematic_debugging` after an answered question', async () => {
  const b = await bench({ type: 'BUG_FIX' });
  await b.start('backend-fixer');
  await b.child('fix1', 'backend-fixer', 'Edit', { file_path: join(b.root, 'src/a.js'), old_string: 'a', new_string: 'b' });
  assert.match(denied(await b.start('backend-fixer')), /tools skip workflow\.systematic_debugging/);
  await b.shell('llm-orchestrator tools skip workflow.systematic_debugging --reason "not installed"');
  assert.ok(denied(await b.start('backend-fixer')), 'a skip nobody answered for waives nothing');
  await b.tool('AskUserQuestion', { questions: [] });
  await b.answer();
  await b.shell('llm-orchestrator tools skip workflow.systematic_debugging --reason "the user declined it"');
  assert.equal(denied(await b.start('backend-fixer')), null);
});

// 2. The failing test comes first in a FEATURE.
test('a FEATURE run refuses its implementer until the tdd phase was dispatched and a test-engineer started', async () => {
  for (const role of ['backend-fixer', 'frontend-fixer', 'frontend-specialist', 'general']) {
    const b = await bench();
    const reason = denied(await b.start(role));
    assert.match(reason, /dispatch --task-type FEATURE --phase tdd --role llm-orchestrator:test-engineer /, role);
    assert.match(reason, /tools skip tdd/, role);
    await b.tddDispatch();
    assert.match(denied(await b.start(role)), /start `?llm-orchestrator:test-engineer/, `${role}: the dispatch alone is not the test`);
    assert.equal(denied(await b.start('test-engineer')), null, role);
    assert.equal(denied(await b.start(role)), null, role);
  }
});

test('the tdd order binds no other run type, no read-only or review role, is waived only by the user and is off with NO_ENFORCE', async () => {
  assert.equal(denied(await (await bench({ type: 'BUG_FIX' })).start('backend-fixer')), null);
  const b = await bench();
  assert.equal(denied(await b.start('explore')), null);
  assert.equal(denied(await b.start('code-reviewer')), null);
  assert.match(denied(await b.shell('llm-orchestrator tools skip tdd --reason "nothing testable"')), /only the user/);
  await b.tool('AskUserQuestion', { questions: [] });
  await b.answer();
  assert.equal(denied(await b.shell('llm-orchestrator tools skip tdd --reason "the user said nothing is testable"')), null);
  assert.equal(denied(await b.start('backend-fixer')), null);
  assert.equal(denied(await (await bench({ env: { LLM_ORCHESTRATOR_NO_ENFORCE: '1' } })).start('backend-fixer')), null);
});

// 3. A fix round.
test('an implementer started over work already done waits for systematic-debugging loaded by the main thread', async () => {
  for (const type of ['FEATURE', 'BUG_FIX']) {
    const b = await bench({ type });
    if (type === 'FEATURE') await b.tdd();
    assert.equal(denied(await b.start('backend-fixer')), null, type);
    assert.equal(denied(await b.start('backend-fixer')), null, `${type}: a parallel shard, nothing done yet`);
    await b.began('fix1', 'backend-fixer');
    await b.child('fix1', 'backend-fixer', 'Edit', { file_path: join(b.root, 'src/a.js'), old_string: 'a', new_string: 'b' });
    assert.equal(denied(await b.start('test-engineer')), null, `${type}: a test-engineer is not a fix round`);
    const reason = denied(await b.start('backend-fixer'));
    assert.match(reason, /systematic-debugging/, type);
    assert.match(reason, /reproduction/, type);
    assert.match(reason, /hand-built/, type);
    await b.child('fix1', 'backend-fixer', 'Skill', { skill: 'superpowers:systematic-debugging' });
    assert.ok(denied(await b.start('backend-fixer')), `${type}: a subagent's own load does not state the reproduction`);
    await b.tool('Skill', { skill: 'superpowers:systematic-debugging' });
    assert.equal(denied(await b.start('backend-fixer')), null, type);
    assert.equal(denied(await b.start('backend-fixer')), null, `${type}: once per run`);
  }
  const off = await bench({ type: 'BUG_FIX', env: { LLM_ORCHESTRATOR_NO_ENFORCE: '1' } });
  await off.start('backend-fixer');
  await off.child('fix1', 'backend-fixer', 'Edit', { file_path: join(off.root, 'src/a.js'), old_string: 'a', new_string: 'b' });
  assert.equal(denied(await off.start('backend-fixer')), null);
});

// 4. The charters.
test('the charters say to reproduce with real objects before replacing what an earlier step produced', async () => {
  const registry = JSON.parse(await readFile(new URL('../registries/agent-roles.json', import.meta.url), 'utf8'));
  for (const id of ['backend-fixer', 'frontend-fixer', 'frontend-specialist', 'general', 'test-engineer', 'code-reviewer', 'adversarial-skeptic', 'orchestrator']) {
    const role = registry.roles.find((entry) => entry.id === id);
    const text = role.charter.principles.join('\n');
    assert.match(text, /earlier step produced/, id);
    assert.match(text, /real objects built the way the library builds them/, id);
    assert.match(text, /hand-built .* proves nothing about the code/, id);
    assert.ok(role.charter.principles.length <= 5, id);
    assert.match(await readFile(new URL(`../agents/${id}.md`, import.meta.url), 'utf8'), /hand-built/, id);
  }
});

// 5. The brief says the order.
test('the dispatch brief of a FEATURE implementation names the tdd dispatch that comes first', async () => {
  const p = await cliProject();
  const run = p.run('dispatch.mjs', ['--task-type', 'FEATURE', '--phase', 'implementation', '--role', 'llm-orchestrator:backend-fixer', '--area', 'none', '--dry-run']);
  assert.match(run.stdout, /^next: .*failing test first.*--phase tdd --role llm-orchestrator:test-engineer/m, run.stdout + run.stderr);
  const fix = p.run('dispatch.mjs', ['--task-type', 'BUG_FIX', '--phase', 'fix', '--role', 'llm-orchestrator:backend-fixer', '--area', 'none', '--dry-run']);
  assert.doesNotMatch(fix.stdout, /--phase tdd/);
});

// 5. The consult runs on the frontier model.
test('advisor_owed message tells model "fable" (or "opus" when the alias map says fable runs nothing)', async () => {
  const b = await bench();
  await b.tddDispatch();
  await b.record('advisor_due');
  // No alias map: the alias itself is passed, and the harness resolves it.
  assert.match(denied(await b.start('backend-fixer')), /pass `model: "fable"`/);
  assert.doesNotMatch(denied(await b.start('backend-fixer')), /model: "opus"/);

  // A probed map in which fable runs nothing: the next frontier alias.
  const state = await mkdtemp(join(tmpdir(), 'flow-order-state-'));
  const bin = await mkdtemp(join(tmpdir(), 'flow-order-bin-'));
  await writeFile(join(bin, 'claude'), `#!${process.execPath}\nconsole.log('2.1.310 (Claude Code)');\n`, { mode: 0o755 });
  await writeFile(join(state, 'claude-model-aliases.json'), JSON.stringify({ entries: [{ cliVersion: '2.1.310', probedAt: new Date().toISOString(), provider: { bedrock: false, vertex: false, foundry: false, baseUrlHost: null }, aliases: { haiku: 'claude-haiku-5-5', sonnet: 'claude-sonnet-5-5', opus: 'claude-opus-5-5', fable: null } }] }));
  const env = { LLM_ORCHESTRATOR_STATE: state, PATH: `${bin}:${process.env.PATH}` };
  const c = await bench({ env });
  await c.tddDispatch();
  await c.record('advisor_due');
  assert.match(denied(await c.start('backend-fixer')), /pass `model: "opus"`/);
});
