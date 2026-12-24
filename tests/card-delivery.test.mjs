// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// An injected strategy card reaches the subagent it was dispatched for, and an unseen card gets no pass.
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { readDeliveries, requireCard } from '../lib/card-delivery.mjs';
import { handleHook } from '../lib/flow-gate.mjs';

const bin = (name) => fileURLToPath(new URL(`../bin/${name}`, import.meta.url));
const CARD = '## When\n- A cache lock is held.\n## Steps\n1. Take the lock.\n2. Release it.\n## Traps\n- Stale locks.\n## Verify\n- Run the test.\n';
const CLASS = ['--task-type', 'BUG_FIX', '--phase', 'hypothesis'];

async function bench({ env = {} } = {}) {
  const project = await mkdtemp(join(tmpdir(), 'card-'));
  const home = await mkdtemp(join(tmpdir(), 'card-home-'));
  const state = join(home, 'state');
  await mkdir(join(project, '.git'));
  await mkdir(join(project, '.orchestrator-run'));
  const cli = (name, args, input = '') => spawnSync(process.execPath, [bin(name), ...args, '--project', project], { encoding: 'utf8', input, env: { ...process.env, HOME: home, LLM_ORCHESTRATOR_STATE: state } });
  const added = cli('strategy.mjs', ['add', ...CLASS, '--tags', 'cache,locking', '--title', 'Locks', '--file', '-'], CARD);
  assert.equal(added.status, 0, added.stderr);
  const { id } = JSON.parse(added.stdout);
  let now = Date.now();
  let calls = 0;
  const send = (hook_event_name, extra = {}) => handleHook({ payload: { hook_event_name, session_id: 's1', cwd: project, tool_use_id: `t${++calls}`, prompt_id: `p${++calls}`, ...extra }, project, env, home, now: (now += 1000) });
  const tool = (tool_name, tool_input, extra) => send('PreToolUse', { tool_name, tool_input, ...extra });
  const shell = (command, extra) => tool('Bash', { command }, extra);
  const open = async (extra) => {
    await send('UserPromptSubmit', { ...extra });
    await tool('Skill', { skill: 'orchestrate-core' }, extra);
    await shell('llm-orchestrator run start --type BUG_FIX --shards 3', extra);
  };
  // The hook sees the command first, then the CLI runs it.
  const dispatch = async ({ role = 'llm-orchestrator:backend-fixer', extra } = {}) => {
    const args = [...CLASS, '--area', 'none', '--tags', 'cache,locking', ...(role ? ['--role', role] : [])];
    await shell(`llm-orchestrator dispatch ${args.join(' ')}`, extra);
    const result = cli('dispatch.mjs', args);
    assert.equal(result.status, 0, result.stderr);
    return result.stdout;
  };
  const agent = (prompt, role = 'llm-orchestrator:backend-fixer') => tool('Agent', { subagent_type: role, prompt });
  const outcome = async (result = 'pass') => {
    await shell(`llm-orchestrator strategy outcome --id ${id} --result ${result}`);
    return cli('strategy.mjs', ['outcome', '--id', id, '--result', result]);
  };
  const block = () => cli('strategy.mjs', ['show', '--id', id, '--block']).stdout;
  return { project, state, id, cli, send, tool, shell, open, dispatch, agent, outcome, block };
}
const denied = (output) => (output?.hookSpecificOutput?.permissionDecision === 'deny' ? output.hookSpecificOutput.permissionDecisionReason : null);

test('dispatch prints the block, and the subagent it paid for must carry it', async () => {
  const b = await bench();
  await b.open();
  const printed = await b.dispatch();
  const block = b.block();
  assert.ok(block.startsWith(`--- strategy card ${b.id} ---\n`), block);
  assert.ok(block.trimEnd().endsWith(`--- end strategy card ${b.id} ---`), block);
  assert.ok(block.includes(CARD.trim()), block);
  assert.ok(printed.includes(block.trimEnd()), printed);
  for (const prompt of ['fix it', `use card ${b.id}`, CARD]) {
    const reason = denied(await b.agent(prompt));
    assert.ok(reason?.includes(`strategy show --id ${b.id} --block`), `${prompt}: ${reason}`);
  }
  const refused = await b.outcome();
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /no subagent received it/);
  // Re-wrapped and indented is still the card.
  assert.equal(denied(await b.agent(`Fix it.\n  ${block.replaceAll('\n', '\n   ')}`)), null);
  const passed = await b.outcome();
  assert.equal(passed.status, 0, passed.stderr);
});

test('the record of a delivery names the session it happened in', async () => {
  const b = await bench();
  await b.open();
  await b.dispatch();
  assert.equal(denied(await b.agent(b.block())), null);
  assert.deepEqual((await readDeliveries(b.project)).filter((entry) => entry.kind === 'delivered').map(({ id, session }) => ({ id, session })), [{ id: b.id, session: 's1' }]);
});

const GLOBAL_CARD = CARD.replace('2. Release it.', '2. Read the lock table.');

/** A global card with the id of the project's card and other steps; `prefer` gives it the better record, so it is the one injected. */
async function twinBench() {
  const b = await bench();
  const added = b.cli('strategy.mjs', ['add', ...CLASS, '--tags', 'cache,locking', '--title', 'Locks', '--scope', 'global', '--file', '-'], GLOBAL_CARD);
  assert.equal(added.status, 0, added.stderr);
  assert.equal(JSON.parse(added.stdout).id, b.id, 'setup: the title and the class give the id');
  const prefer = () => assert.equal(b.cli('strategy.mjs', ['outcome', '--id', b.id, '--result', 'fail', '--scope', 'project']).status, 0);
  const blockOf = (scope) => b.cli('strategy.mjs', ['show', '--id', b.id, '--block', '--scope', scope]).stdout;
  return { ...b, prefer, blockOf };
}

test('a start is held to the global card dispatch injected, not to the project card of the same id', async () => {
  const b = await twinBench();
  b.prefer();
  await b.open();
  const printed = await b.dispatch();
  assert.ok(printed.includes(b.blockOf('global').trimEnd()), `setup: the global card is injected\n${printed}`);
  assert.equal(denied(await b.agent(b.blockOf('global'))), null);
});

test('the refusal over a global card names the command that prints that card', async () => {
  const b = await twinBench();
  b.prefer();
  await b.open();
  await b.dispatch();
  const reason = denied(await b.agent(b.blockOf('project')));
  assert.ok(reason?.includes(`strategy show --id ${b.id} --scope global --block`), String(reason));
});

test('the command dispatch prints for a global card shows the block it injected', async () => {
  const b = await twinBench();
  b.prefer();
  const printed = b.cli('dispatch.mjs', [...CLASS, '--area', 'none', '--tags', 'cache,locking', '--role', 'llm-orchestrator:backend-fixer', '--explain']).stdout;
  const shown = /strategy (show --id \S+(?: --scope \S+)? --block)/.exec(printed)?.[1];
  assert.ok(shown, printed);
  assert.equal(b.cli('strategy.mjs', shown.split(' ')).stdout, b.blockOf('global'));
});

test('strategy decide records the scope of the card it injects', async () => {
  const b = await twinBench();
  b.prefer();
  await b.open();
  assert.equal(b.cli('strategy.mjs', ['decide', ...CLASS, '--tags', 'cache,locking']).status, 0);
  assert.deepEqual((await readDeliveries(b.project)).filter((entry) => entry.kind === 'required').map(({ id, scope }) => ({ id, scope })), [{ id: b.id, scope: 'global' }]);
});

test('a delivered global card settles its own requirement, not that of the project card of the same id', async () => {
  const b = await twinBench();
  await b.open();
  assert.ok((await b.dispatch()).includes('Release it.'), 'setup: the project card is injected first');
  b.prefer();
  assert.ok((await b.dispatch()).includes('Read the lock table.'), 'setup: then the global one');
  assert.equal(denied(await b.agent(b.blockOf('global'))), null);
  const entries = await readDeliveries(b.project);
  const [, second] = entries.filter((entry) => entry.kind === 'required');
  assert.deepEqual(entries.filter((entry) => entry.kind === 'delivered').map(({ uid }) => uid), [second.uid]);
});

test('a requirement without a scope is read as before: the project card first', async () => {
  const b = await twinBench();
  await b.open();
  await requireCard(b.project, { id: b.id, revision: 1, role: 'llm-orchestrator:backend-fixer', stateRoot: b.state });
  await b.shell('llm-orchestrator budget spend --tier S --area none');
  assert.ok(denied(await b.agent(b.blockOf('global')))?.includes(`strategy show --id ${b.id} --block`));
  assert.equal(denied(await b.agent(b.blockOf('project'))), null);
});

test('an unrelated subagent is not blocked, and fail is always accepted', async () => {
  const b = await bench();
  await b.open();
  await b.dispatch();
  await b.shell('llm-orchestrator budget spend --tier S --area none');
  assert.equal(denied(await b.agent('look around', 'llm-orchestrator:explore')), null);
  assert.equal((await b.outcome()).status, 1);
  assert.equal((await b.outcome('fail')).status, 0);
});

test('delivered once is cleared; strategy decide requires delivery too', async () => {
  const b = await bench();
  await b.open();
  await b.shell(`llm-orchestrator strategy decide ${CLASS.join(' ')} --tags cache,locking`);
  const decided = b.cli('strategy.mjs', ['decide', ...CLASS, '--tags', 'cache,locking']);
  assert.ok(decided.stdout.includes(`--- end strategy card ${b.id} ---`), decided.stdout);
  await b.dispatch();
  assert.ok(denied(await b.agent('x')));
  assert.equal(denied(await b.agent(b.block())), null);
  await b.shell('llm-orchestrator budget spend --tier S --area none');
  assert.equal(denied(await b.agent('next shard')), null);
});

test('a new prompt or run stops the start refusal; only a new run retires the outcome rule', async () => {
  for (const [drop, status] of [[(b) => b.send('UserPromptSubmit', { prompt: 'something else' }), 1], [(b) => b.shell('llm-orchestrator run start --type BUG_FIX --shards 2'), 0]]) {
    const b = await bench();
    await b.open();
    await b.dispatch();
    await drop(b);
    await b.shell('llm-orchestrator budget spend --tier S --area none');
    assert.equal(denied(await b.agent('x')), null);
    assert.equal((await b.outcome()).status, status);
  }
});

test('Codex spawn_agent, spawn_agents_on_csv and OpenCode task are held to the same block', async () => {
  const cases = [
    ['spawn_agent', (text) => ({ message: text }), { turn_id: 'u1' }],
    ['collaboration.spawn_agent', (text) => ({ items: [{ type: 'text', text }] }), { turn_id: 'u1' }],
    ['spawn_agents_on_csv', (text) => ({ instruction: text }), { turn_id: 'u1' }],
    ['task', (text) => ({ subagent_type: 'llm-orchestrator-backend-fixer', prompt: text }), { harness: 'opencode' }],
  ];
  for (const [name, input, extra] of cases) {
    const b = await bench();
    await b.open(extra);
    await b.dispatch({ extra });
    assert.ok(denied(await b.tool(name, input('fix it'), extra))?.includes('--block'), name);
    assert.equal(denied(await b.tool(name, input(b.block()), extra)), null, name);
  }
});

test('a prompt the gate cannot read is not blocked and settles the outcome rule', async () => {
  const b = await bench();
  await b.open({ turn_id: 'u1' });
  await b.dispatch({ extra: { turn_id: 'u1' } });
  assert.equal(denied(await b.tool('spawn_agent', { message: 'gAAAAAB'.repeat(40) }, { turn_id: 'u1' })), null);
  assert.equal((await b.outcome()).status, 0);
});

test('a retired or unreadable card blocks no subagent', async () => {
  for (const gone of [(b) => b.cli('strategy.mjs', ['retire', '--id', b.id]), (b) => rm(b.state, { recursive: true })]) {
    const b = await bench();
    await b.open();
    await b.dispatch();
    await gone(b);
    assert.equal(denied(await b.agent('x')), null);
  }
});

test('NO_ENFORCE starts the subagent, and the unseen card still gets no pass', async () => {
  const b = await bench({ env: { LLM_ORCHESTRATOR_NO_ENFORCE: '1' } });
  await b.open();
  await b.dispatch();
  assert.equal(denied(await b.agent('x')), null);
  assert.equal((await b.outcome()).status, 1);
});

test('without a gate, or on a dry run, outcome behaves as before', async () => {
  const b = await bench();
  const args = [...CLASS, '--area', 'none', '--tags', 'cache,locking'];
  assert.equal(b.cli('dispatch.mjs', args).status, 0);
  assert.equal(b.cli('strategy.mjs', ['outcome', '--id', b.id, '--result', 'pass']).status, 0);
  await b.open();
  await writeFile(join(b.project, '.orchestrator-run', 'deliveries.jsonl'), '');
  await b.shell(`llm-orchestrator dispatch ${args.join(' ')} --dry-run`);
  assert.equal(b.cli('dispatch.mjs', [...args, '--dry-run']).status, 0);
  assert.equal(b.cli('strategy.mjs', ['outcome', '--id', b.id, '--result', 'pass']).status, 0);
});

/** Moves every record into the past, as if it was written that long ago. */
async function age(b, hours) {
  const path = join(b.project, '.orchestrator-run', 'deliveries.jsonl');
  const lines = (await readFile(path, 'utf8')).trim().split('\n').map((line) => JSON.parse(line));
  await writeFile(path, lines.map((entry) => `${JSON.stringify({ ...entry, at: entry.at - hours * 3600000 })}\n`).join(''));
}

test('a block delivered after a new prompt still counts', async () => {
  const b = await bench();
  await b.open();
  await b.dispatch();
  await b.send('UserPromptSubmit', { prompt: 'carry on' });
  assert.equal(denied(await b.agent(b.block())), null);
  const passed = await b.outcome();
  assert.equal(passed.status, 0, passed.stderr);
});

test('a requirement of earlier work does not refuse a later outcome', async () => {
  // Another session opens a run.
  const other = await bench();
  await other.open();
  await other.dispatch();
  await other.open({ session_id: 's2' });
  assert.equal((await other.outcome()).status, 0);
  // A newer requirement no gate saw.
  const newer = await bench();
  await newer.open();
  await newer.dispatch();
  await age(newer, 2);
  assert.equal(newer.cli('dispatch.mjs', [...CLASS, '--area', 'none', '--tags', 'cache,locking']).status, 0);
  assert.equal((await newer.outcome()).status, 0);
  // Hours later.
  const old = await bench();
  await old.open();
  await old.dispatch();
  await age(old, 5);
  assert.equal((await old.outcome()).status, 0);
});

test('a resumed task is never refused, and the block it carries is delivered', async () => {
  const b = await bench();
  const extra = { harness: 'opencode' };
  const resume = (prompt) => b.tool('task', { task_id: 'c1', subagent_type: 'llm-orchestrator-backend-fixer', prompt }, extra);
  await b.open(extra);
  await b.dispatch({ extra });
  assert.equal(denied(await resume('go on')), null);
  assert.equal((await b.outcome()).status, 1);
  await b.shell('llm-orchestrator budget spend --tier S --area none', extra);
  assert.equal(denied(await resume(b.block())), null);
  assert.equal((await b.outcome()).status, 0);
});

test('a requirement without a role refuses no start, and still needs a delivery', async () => {
  const b = await bench();
  await b.open();
  await b.shell(`llm-orchestrator strategy decide ${CLASS.join(' ')} --tags cache,locking`);
  assert.equal(b.cli('strategy.mjs', ['decide', ...CLASS, '--tags', 'cache,locking']).status, 0);
  await b.shell('llm-orchestrator budget spend --tier S --area none');
  assert.equal(denied(await b.agent('unrelated work')), null);
  assert.equal((await b.outcome()).status, 1);
  await b.shell('llm-orchestrator budget spend --tier S --area none');
  assert.equal(denied(await b.agent(b.block())), null);
  assert.equal((await b.outcome()).status, 0);
});
