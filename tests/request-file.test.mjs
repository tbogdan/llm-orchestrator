// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// The user's request reaches the subagents that write or review the change: the gate keeps it in
// .orchestrator-run/request.md and refuses such a subagent whose prompt does not point at it.
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readdir, readFile, stat, utimes } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { handleHook } from '../lib/flow-gate.mjs';
import { requestPath } from '../lib/request-file.mjs';

const bin = (name) => fileURLToPath(new URL(`../bin/${name}`, import.meta.url));
const REQUEST = 'Raise ValueError("Current trace is not from an MLflow experiment") when the trace has no experiment.';
const DRAWER = 'drawer_myproject_requests_0123456789abcdef01234567';
const FILE = (project, session = 's1') => requestPath(project, session);

async function bench({ type = 'BUG_FIX', env = {} } = {}) {
  const project = await mkdtemp(join(tmpdir(), 'request-'));
  const home = await mkdtemp(join(tmpdir(), 'request-home-'));
  await mkdir(join(project, '.git'));
  await mkdir(join(project, '.orchestrator-run'));
  const file = FILE(project);
  let now = Date.now();
  let calls = 0;
  const send = (hook_event_name, extra = {}) => handleHook({ payload: { hook_event_name, session_id: 's1', cwd: project, tool_use_id: `t${++calls}`, prompt_id: `p${++calls}`, ...extra }, project, env, home, now: (now += 1000) });
  const tool = (tool_name, tool_input, extra) => send('PreToolUse', { tool_name, tool_input, ...extra });
  const shell = (command, extra) => tool('Bash', { command }, extra);
  const prompt = (text, extra) => send('UserPromptSubmit', text === undefined ? { ...extra } : { prompt: text, ...extra });
  const open = async (text = REQUEST, extra) => {
    await prompt(text, extra);
    await tool('Skill', { skill: 'orchestrate-core' }, extra);
    await shell(`llm-orchestrator run start --type ${type} --shards 2`, extra);
  };
  const agent = async (text, role = 'llm-orchestrator:backend-fixer', input = {}, extra) => {
    await shell('llm-orchestrator budget spend --tier S --area none', extra);
    return tool('Agent', { subagent_type: role, prompt: text, ...input }, extra);
  };
  const text = (session) => readFile(session ? FILE(project, session) : file, 'utf8');
  return { project, home, file, send, prompt, open, agent, shell, text };
}
const denied = (output) => (output?.hookSpecificOutput?.permissionDecision === 'deny' ? output.hookSpecificOutput.permissionDecisionReason : null);
const exists = (path) => stat(path).then(() => true, () => false);

test('a typed run start writes the request; a later prompt appends; envelopes and promptless events add nothing', async () => {
  for (const type of ['FEATURE', 'BUG_FIX', 'REFACTOR']) {
    const b = await bench({ type });
    await b.open();
    assert.equal(await b.text(), REQUEST, type);
  }
  const b = await bench();
  await b.open();
  await b.prompt('Also handle the empty case.');
  await b.prompt('<task-notification>a subagent reported</task-notification>');
  await b.prompt();
  const written = await b.text();
  assert.ok(written.startsWith(REQUEST) && written.endsWith('Also handle the empty case.'), written);
  assert.ok(!written.includes('task-notification'), written);
});

test('other run types and runs with no prompt write no request file', async () => {
  const other = await bench({ type: 'INVESTIGATION' });
  await other.open();
  assert.equal(await exists(other.file), false);
  const bare = await bench();
  await bare.open('');
  assert.equal(await exists(bare.file), false);
});

test('every prompt since the last run closed is kept in order; a bare slash command is not', async () => {
  const b = await bench();
  await b.prompt(REQUEST);
  await b.prompt('/compact');
  await b.prompt('yes go ahead');
  await b.open('/task fix the trace check');
  assert.equal(await b.text(), [REQUEST, 'yes go ahead', '/task fix the trace check'].join('\n\n---\n\n'));
  await b.prompt('and keep the message');
  assert.ok((await b.text()).endsWith('\n\n---\n\nand keep the message'));
});

test('a request over the cap is cut and says so', async () => {
  const b = await bench();
  await b.open('x'.repeat(300 * 1024));
  const written = await b.text();
  assert.ok(written.length < 205 * 1024, written.length);
  assert.match(written, /truncated/);
});

test('a writing or reviewing subagent must carry the request path or a drawer id', async () => {
  const b = await bench();
  await b.open();
  for (const role of ['llm-orchestrator:backend-fixer', 'llm-orchestrator:test-engineer', 'llm-orchestrator:code-reviewer', 'llm-orchestrator:adversarial-skeptic']) {
    const reason = denied(await b.agent('Implement the plan.', role));
    assert.ok(reason?.includes(b.file), `${role}: ${reason}`);
    assert.match(reason, /MemPalace/, role);
    assert.doesNotMatch(reason, /drawer_/, role);
    assert.match(reason, /read/i, role);
  }
  assert.equal(denied(await b.agent(`Read ${b.file} first, then implement the plan.`)), null);
  assert.equal(denied(await b.agent(`Read memory ${DRAWER} first.`, 'llm-orchestrator:code-reviewer')), null);
});

test('read-only roles, resumed tasks and a missing file are not checked; NO_ENFORCE waives', async () => {
  const b = await bench();
  await b.open();
  assert.equal(denied(await b.agent('look around', 'llm-orchestrator:explore')), null);
  assert.equal(denied(await b.agent('continue', 'llm-orchestrator:backend-fixer', { task_id: 'abc' })), null);
  const bare = await bench();
  await bare.open('');
  assert.equal(denied(await bare.agent('Implement the plan.')), null);
  const waived = await bench({ env: { LLM_ORCHESTRATOR_NO_ENFORCE: '1' } });
  await waived.open();
  assert.equal(denied(await waived.agent('Implement the plan.')), null);
});

test('an unrouted start learns about the request in the same refusal', async () => {
  const b = await bench();
  await b.open();
  const reason = denied(await b.send('PreToolUse', { tool_name: 'Agent', tool_input: { subagent_type: 'llm-orchestrator:backend-fixer', prompt: 'go' } }));
  assert.match(reason, /dispatch/);
  assert.ok(reason.includes(b.file), reason);
});

test('dispatch names the request file for writing and reviewing roles only', async () => {
  const b = await bench();
  await b.open();
  const run = (role, phase) => spawnSync(process.execPath, [bin('dispatch.mjs'), '--task-type', 'BUG_FIX', '--phase', phase, '--area', 'none', '--role', role, '--dry-run', '--explain', '--project', b.project], { encoding: 'utf8', env: { ...process.env, HOME: b.home, LLM_ORCHESTRATOR_SESSION: 's1' } });
  const writer = run('llm-orchestrator:backend-fixer', 'fix');
  assert.equal(writer.status, 0, writer.stderr);
  assert.match(writer.stdout, new RegExp(`next: .*${b.file.replaceAll('.', '\\.')}.*read it first`));
  assert.match(writer.stdout, /verbatim/);
  assert.doesNotMatch(run('llm-orchestrator:explore', 'hypothesis').stdout, /request\.md/);
});

test('the writing and reviewing charters say to read the request first', async () => {
  const registry = JSON.parse(await readFile(new URL('../registries/agent-roles.json', import.meta.url), 'utf8'));
  for (const id of ['backend-fixer', 'frontend-fixer', 'test-engineer', 'code-reviewer', 'adversarial-skeptic']) {
    const role = registry.roles.find((entry) => entry.id === id);
    assert.match(role.charter.principles[0], /request/i, id);
    assert.match(role.charter.principles[0], /exact/i, id);
    assert.match(await readFile(new URL(`../agents/${id}.md`, import.meta.url), 'utf8'), /request file/, id);
  }
});

test('each session has its own request file, and a start must carry its own', async () => {
  const b = await bench();
  await b.open(REQUEST, { session_id: 's1' });
  await b.open('Session two asks for something else.', { session_id: 's2' });
  assert.notEqual(FILE(b.project, 's1'), FILE(b.project, 's2'));
  assert.match(FILE(b.project, 's2'), /request-[0-9a-f]{12}\.md$/);
  assert.equal(await b.text('s1'), REQUEST);
  assert.equal(await b.text('s2'), 'Session two asks for something else.');
  const reason = denied(await b.agent(`Read ${FILE(b.project, 's1')} first.`, 'llm-orchestrator:backend-fixer', {}, { session_id: 's2' }));
  assert.ok(reason?.includes(FILE(b.project, 's2')), reason);
  assert.equal(denied(await b.agent(`Read ${FILE(b.project, 's2')} first.`, 'llm-orchestrator:backend-fixer', {}, { session_id: 's2' })), null);
  // dispatch cannot see the session: the exact file when the environment names it, else none: another session's is never named.
  await utimes(FILE(b.project, 's1'), new Date(Date.now() - 60000), new Date(Date.now() - 60000));
  const run = (env) => spawnSync(process.execPath, [bin('dispatch.mjs'), '--task-type', 'BUG_FIX', '--phase', 'fix', '--area', 'none', '--role', 'llm-orchestrator:backend-fixer', '--dry-run', '--explain', '--project', b.project], { encoding: 'utf8', env: { ...process.env, HOME: b.home, LLM_ORCHESTRATOR_SESSION: '', CLAUDE_CODE_SESSION_ID: '', CLAUDE_SESSION_ID: '', ...env } });
  const unnamed = run({});
  assert.ok(!/request-[0-9a-f]{12}/.test(unnamed.stdout) && /no request file of this session/.test(unnamed.stdout), unnamed.stdout);
  assert.ok(run({ CLAUDE_SESSION_ID: 's1' }).stdout.includes(FILE(b.project, 's1')));
  assert.ok(run({ CLAUDE_CODE_SESSION_ID: 's1' }).stdout.includes(FILE(b.project, 's1')));
});

test('only a drawer id of the full shape counts, and the texts show no sample id', async () => {
  const b = await bench();
  await b.open();
  for (const prompt of ['see drawer_abc', 'see drawer_notes_0123456789abcdef', 'drawer_wing_room_zzzz']) assert.ok(denied(await b.agent(prompt)), prompt);
  assert.equal(denied(await b.agent('see drawer_wing_requests_deadbeef01')), null);
  assert.doesNotMatch(denied(await b.agent('x')), /drawer_/);
  const registry = await readFile(new URL('../registries/agent-roles.json', import.meta.url), 'utf8');
  assert.doesNotMatch(registry, /drawer_/);
  const step = spawnSync(process.execPath, [bin('dispatch.mjs'), '--task-type', 'BUG_FIX', '--phase', 'fix', '--area', 'none', '--role', 'llm-orchestrator:backend-fixer', '--dry-run', '--explain', '--project', b.project], { encoding: 'utf8', env: { ...process.env, HOME: b.home, LLM_ORCHESTRATOR_SESSION: 's1' } }).stdout;
  assert.match(step, /no credentials/);
  assert.doesNotMatch(step, /drawer_/);
});

test('the request file is private, and goes when the run closes or the session ends', async () => {
  const b = await bench({ env: { LLM_ORCHESTRATOR_NO_ENFORCE: '1' } });
  await b.open();
  assert.equal((await stat(b.file)).mode & 0o777, 0o600);
  await b.shell('llm-orchestrator run close');
  assert.equal(await exists(b.file), false);
  await b.open();
  assert.equal(await exists(b.file), true);
  await b.send('SessionEnd');
  assert.equal(await exists(b.file), false);
  const registry = JSON.parse(await readFile(new URL('../registries/agent-roles.json', import.meta.url), 'utf8'));
  assert.match(JSON.stringify(registry.roles.find((role) => role.id === 'code-reviewer').charter), /credentials/);
});

// Harbor starts `claude -p "<task>"` from `/`: the prompt arrives before the session is steered into the project.
async function outsideBench({ type = 'FEATURE', codex = false } = {}) {
  const base = await mkdtemp(join(tmpdir(), 'request-outside-'));
  const [cwd, project, home, state] = ['cwd', 'proj', 'home', 'state'].map((name) => join(base, name));
  for (const directory of [cwd, join(project, '.git'), home]) await mkdir(directory, { recursive: true });
  const env = { LLM_ORCHESTRATOR_STATE: state };
  let now = Date.now();
  let calls = 0;
  const send = (hook_event_name, extra = {}) => handleHook({
    payload: { hook_event_name, session_id: 'o1', cwd, ...(codex ? { turn_id: `u${++calls}` } : { tool_use_id: `t${++calls}`, prompt_id: `p${++calls}` }), ...extra }, project: cwd, env, home, now: (now += 1000),
  });
  const shell = (command) => send('PreToolUse', { tool_name: 'Bash', tool_input: { command } });
  const held = () => readdir(join(state, 'gate-sessions')).then((names) => names.filter((name) => name.endsWith('.requests')), () => []);
  const agent = async (text, role = 'llm-orchestrator:backend-fixer') => {
    await shell('llm-orchestrator budget spend --tier S --area none');
    return send('PreToolUse', { tool_name: 'Agent', tool_input: { subagent_type: role, prompt: text } });
  };
  const start = async (prompt = REQUEST) => {
    await send('SessionStart', { source: 'startup' });
    await send('UserPromptSubmit', { prompt });
    await send('PreToolUse', { tool_name: 'Skill', tool_input: { skill: 'orchestrate-core' } });
    return shell(`cd ${project} && llm-orchestrator run start --type ${type} --shards 2`);
  };
  return { cwd, project, state, send, shell, held, agent, start, file: FILE(project, 'o1') };
}

test('a prompt received outside any project reaches the request file once the session is steered', async () => {
  const b = await outsideBench();
  await b.send('SessionStart', { source: 'startup' });
  await b.send('UserPromptSubmit', { prompt: REQUEST });
  const [name] = await b.held();
  assert.ok(name, 'the prompt is kept while no project is known');
  assert.equal((await stat(join(b.state, 'gate-sessions', name))).mode & 0o777, 0o600);
  assert.deepEqual(await readdir(b.cwd), [], 'nothing is written where the session stands');
  await b.send('PreToolUse', { tool_name: 'Skill', tool_input: { skill: 'orchestrate-core' } });
  await b.shell(`cd ${b.project} && llm-orchestrator run start --type FEATURE --shards 2`);
  assert.equal(await readFile(b.file, 'utf8'), REQUEST);
  assert.deepEqual(await b.held(), [], 'carried over, not kept twice');
  // A FEATURE's failing test comes first: the tdd dispatch and its test-engineer.
  await b.shell(`cd ${b.project} && llm-orchestrator dispatch --task-type FEATURE --phase tdd --role llm-orchestrator:test-engineer --area none`);
  assert.equal(denied(await b.agent(`Read ${b.file} first, then write the failing test.`, 'llm-orchestrator:test-engineer')), null);
  const reason = denied(await b.agent('Implement the plan.'));
  assert.ok(reason?.includes(b.file), reason);
  assert.equal(denied(await b.agent(`Read ${b.file} first, then implement the plan.`)), null);
  await b.send('UserPromptSubmit', { prompt: 'Also handle the empty case.' });
  assert.equal(await readFile(b.file, 'utf8'), `${REQUEST}\n\n---\n\nAlso handle the empty case.`);
});

test('a prompt held outside a project follows the same rules as one inside: order, cap, generated and slash prompts', async () => {
  const b = await outsideBench();
  await b.send('UserPromptSubmit', { prompt: REQUEST });
  await b.send('UserPromptSubmit', { prompt: '/compact' });
  await b.send('UserPromptSubmit', { prompt: '<task-notification>a subagent reported</task-notification>' });
  await b.send('UserPromptSubmit', { prompt: 'yes go ahead' });
  await b.send('PreToolUse', { tool_name: 'Skill', tool_input: { skill: 'orchestrate-core' } });
  await b.shell(`cd ${b.project} && llm-orchestrator run start --type FEATURE --shards 2`);
  assert.equal(await readFile(b.file, 'utf8'), [REQUEST, 'yes go ahead'].join('\n\n---\n\n'));
  const big = await outsideBench();
  await big.start('x'.repeat(300 * 1024));
  const written = await readFile(big.file, 'utf8');
  assert.ok(written.length < 205 * 1024 && /truncated/.test(written), written.length);
});

test('a prompt held outside a project goes with the session, and a session that is never steered leaves nothing', async () => {
  const b = await outsideBench();
  await b.send('UserPromptSubmit', { prompt: REQUEST });
  assert.equal((await b.held()).length, 1);
  await b.send('SessionEnd');
  assert.deepEqual(await b.held(), []);
  const steered = await outsideBench();
  await steered.start();
  assert.equal(await exists(steered.file), true);
  await steered.shell('llm-orchestrator run close');
  assert.equal(await exists(steered.file), false);
  assert.deepEqual(await steered.held(), []);
});

test('a Codex-style prompt received outside a project is carried into the steered project too', async () => {
  const b = await outsideBench({ codex: true });
  await b.start();
  assert.equal(await readFile(b.file, 'utf8'), REQUEST);
  assert.ok(denied(await b.agent('Implement the plan.'))?.includes(b.file));
});
