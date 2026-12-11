// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// Role agents in a project install, and what a project install writes outside the project.
import './state-preload.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { lstat, mkdir, mkdtemp, readdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';
import test from 'node:test';

import { roleKind, roleName } from '../lib/flow-gate.mjs';

const cli = join(import.meta.dirname, '..', 'bin', 'llm-orchestrator.mjs');
const AGENTS = { claude: '.claude/agents', opencode: '.opencode/agent', kilo: '.kilo/agent', codex: '.agents/agents' };

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'install-agents-'));
  const [project, home] = ['project', 'home'].map((name) => join(root, name));
  await Promise.all([mkdir(project), mkdir(home)]);
  const env = { PATH: process.env.PATH, HOME: home };
  const call = (args) => spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8', env, cwd: root });
  const install = (harness, extra = [], target = project) => {
    const result = call(['install', '--project', target, '--harness', harness, ...extra, '--apply']);
    return { ...result, report: result.stdout ? JSON.parse(result.stdout) : null };
  };
  return { root, project, home, call, install };
}

const exists = (path) => lstat(path).then(() => true, () => false);

test('A8 a project install writes the role agents by default, for every harness with native agent files', async () => {
  for (const [harness, directory] of Object.entries(AGENTS).filter(([name]) => name !== 'codex')) {
    const fx = await fixture();
    const { status, stderr, report } = fx.install(harness);
    assert.equal(status, 0, stderr);
    assert.equal(report.withAgents, true, harness);
    assert.match(await readFile(join(fx.project, directory, 'code-reviewer.md'), 'utf8'), /^---\nname: code-reviewer\n/, harness);
  }
});

test('A8 --no-agents opts out, --with-agents is still accepted, and both together are refused', async () => {
  const fx = await fixture();
  const none = fx.install('kilo', ['--no-agents']);
  assert.equal(none.status, 0, none.stderr);
  assert.equal(none.report.withAgents, false);
  assert.equal(await exists(join(fx.project, '.kilo', 'agent')), false);
  const forced = fx.install('kilo', ['--with-agents']);
  assert.equal(forced.status, 0, forced.stderr);
  assert.equal(await exists(join(fx.project, '.kilo', 'agent', 'code-reviewer.md')), true);
  const both = fx.install('kilo', ['--with-agents', '--no-agents']);
  assert.equal(both.status, 1);
  assert.match(both.stderr, /--with-agents and --no-agents/);
  assert.match(fx.call(['install', '--help']).stdout, /--no-agents/);
});

test('A8 an agent of the user with the same name is kept and skipped; the harness still installs', async () => {
  const fx = await fixture();
  await mkdir(join(fx.project, '.claude', 'agents'), { recursive: true });
  await writeFile(join(fx.project, '.claude', 'agents', 'explore.md'), 'mine\n');
  const { status, stderr, report } = fx.install('claude');
  assert.equal(status, 0, stderr);
  assert.deepEqual(report.applied_harnesses, ['claude']);
  assert.deepEqual(report.conflicts, []);
  assert.ok(report.skipped.some((entry) => entry.target === '.claude/agents/explore.md'), JSON.stringify(report.skipped));
  assert.equal(await readFile(join(fx.project, '.claude', 'agents', 'explore.md'), 'utf8'), 'mine\n');
  assert.equal(await exists(join(fx.project, '.claude', 'agents', 'code-reviewer.md')), true);
  // Asked for explicitly, a foreign agent file is still a conflict, as before.
  const explicit = fx.install('claude', ['--with-agents']);
  assert.equal(explicit.status, 2);
  assert.ok(explicit.report.conflicts.includes('.claude/agents/explore.md'));
});

test('A8 uninstall removes the default agents and keeps files the package does not own', async () => {
  const fx = await fixture();
  await mkdir(join(fx.project, '.kilo', 'agent'), { recursive: true });
  await writeFile(join(fx.project, '.kilo', 'agent', 'mine.md'), 'mine\n');
  assert.equal(fx.install('kilo').status, 0);
  assert.equal(await exists(join(fx.project, '.kilo', 'agent', 'code-reviewer.md')), true, 'installed by default');
  await writeFile(join(fx.project, '.kilo', 'agent', 'advisor.md'), 'edited by me\n');
  // A re-install keeps the edit and still applies the harness.
  assert.equal(fx.install('kilo').status, 0);
  const removed = fx.call(['uninstall', '--project', fx.project, '--harness', 'kilo', '--apply']);
  assert.equal(removed.status, 0, removed.stderr);
  assert.deepEqual((await readdir(join(fx.project, '.kilo', 'agent'))).sort(), ['advisor.md', 'mine.md']);
});

test('A8 the init dry run plans the same files as install, agents included', async () => {
  const fx = await fixture();
  const { runInit } = await import('../lib/first-run.mjs');
  const report = await runInit({ project: fx.project, harnesses: ['kilo'], skillsRoot: join(fx.root, 'skills'), packageRoot: join(import.meta.dirname, '..'), stateRoot: join(fx.root, 'state') });
  assert.ok(report.install_plan.changes.some((change) => change.path === '.kilo/agent/code-reviewer.md'));
});

/** Every file and link under `home`, with the two package-owned trees collapsed to their root. */
async function written(home) {
  const found = new Set();
  const walk = async (dir) => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      const rel = relative(home, path).split(sep).join('/');
      if (entry.name === 'orchestrate-core' || entry.name === 'portable-orchestrator' || rel === '.codex/prompts') found.add(rel);
      else if (entry.isDirectory()) await walk(path);
      else found.add(rel);
    }
  };
  await walk(home);
  return [...found].sort();
}

test('A9 outside the project an install writes only the selected harness\'s locations and the state directory', async () => {
  const state = '.local/state/portable-orchestrator';
  for (const [harness, expected] of [
    ['claude', ['.claude/skills/orchestrate-core', state]],
    ['codex', ['.agents/skills/orchestrate-core', '.codex/prompts', state]],
    ['opencode', ['.config/opencode/skills/orchestrate-core', state]],
    ['kilo', ['.kilo/skills/orchestrate-core', state]],
    ['kilo,opencode', ['.agents/skills/orchestrate-core', state]],
  ]) {
    const fx = await fixture();
    assert.equal(fx.install(harness, ['--link-claude']).status, 0, harness);
    assert.deepEqual(await written(fx.home), expected.sort(), harness);
  }
});

test('A9 --link-claude links ~/.claude/skills only when --harness names Claude, not a harness an earlier install recorded', async () => {
  const fx = await fixture();
  const shared = join(fx.home, 'shared-skills');
  const link = join(fx.home, '.claude', 'skills', 'orchestrate-core');
  assert.equal(fx.install('claude,codex', ['--skills-root', shared]).status, 0);
  assert.equal(await exists(link), false);
  const later = fx.install('codex', ['--skills-root', shared, '--link-claude']);
  assert.equal(later.status, 0, later.stderr);
  assert.equal(await exists(link), false, 'claude was not selected by --harness');
  assert.equal(later.report.claudeSymlink, undefined);
  const selected = fx.install('claude code', ['--skills-root', shared, '--link-claude']);
  assert.equal(selected.status, 0, selected.stderr);
  assert.equal((await lstat(link)).isSymbolicLink(), true, 'an alias of Claude still links');
});

const readJson = async (path) => JSON.parse(await readFile(new URL(`../${path}`, import.meta.url), 'utf8'));
const listed = async (directory) => (await readdir(directory).catch(() => [])).sort();

/** Every role the gate can ask a subagent to be: the roles of every task flow, the registry's, and those its refusals name. */
async function demandedRoles() {
  const flows = Object.values((await readJson('registries/routing-matrix.json')).task_flows);
  const roles = new Set([...flows.flatMap((flow) => flow.phases.flatMap((phase) => phase.roles ?? [])), 'general', 'explore', 'advisor', 'test-engineer', 'code-reviewer', 'adversarial-skeptic']);
  return [...roles].sort();
}
const registryFiles = async () => (await readJson('registries/agent-roles.json')).roles.map((role) => `${role.id}.md`).sort();
// OpenCode and Kilo: the `general` role is written as `generalist.md`, a name no built-in has.
const harnessFiles = async (harness) => (await registryFiles()).map((file) => (['opencode', 'kilo'].includes(harness) && file === 'general.md' ? 'generalist.md' : file)).sort();
const BUILTIN = ['explore'];

async function enablePlugin(fx) {
  await mkdir(join(fx.project, '.claude'), { recursive: true });
  await writeFile(join(fx.project, '.claude', 'settings.json'), `${JSON.stringify({ enabledPlugins: { 'llm-orchestrator@tbogdan': true } }, null, 2)}\n`);
}

test('E4 the default install writes no explore file over the OpenCode and Kilo built-ins, and general as generalist; --with-agents writes every role', async () => {
  for (const harness of ['opencode', 'kilo']) {
    const fx = await fixture();
    const directory = join(fx.project, AGENTS[harness]);
    const first = fx.install(harness);
    assert.equal(first.status, 0, first.stderr);
    assert.deepEqual(await listed(directory), (await harnessFiles(harness)).filter((file) => file !== 'explore.md'), harness);
    assert.ok(first.report.skipped.some((entry) => entry.target === `${AGENTS[harness]}/explore.md` && /built-in/.test(entry.reason)), JSON.stringify(first.report.skipped));
    const forced = fx.install(harness, ['--with-agents']);
    assert.equal(forced.status, 0, forced.stderr);
    assert.deepEqual(await listed(directory), await harnessFiles(harness), harness);
    // A later default install keeps the ones asked for, and still owns them.
    const again = fx.install(harness);
    assert.equal(again.status, 0, again.stderr);
    assert.deepEqual(await listed(directory), await harnessFiles(harness), harness);
    assert.equal(fx.call(['uninstall', '--project', fx.project, '--harness', harness, '--apply']).status, 0);
    assert.deepEqual(await listed(directory), [], harness);
  }
});

test('E4 with the Claude plugin enabled for the project the default install writes no role agents; --with-agents still does', async () => {
  const fx = await fixture();
  await enablePlugin(fx);
  const first = fx.install('claude');
  assert.equal(first.status, 0, first.stderr);
  assert.deepEqual(await listed(join(fx.project, AGENTS.claude)), []);
  assert.ok(first.report.skipped.some((entry) => entry.target === AGENTS.claude && /plugin/.test(entry.reason)), JSON.stringify(first.report.skipped));
  const forced = fx.install('claude', ['--with-agents']);
  assert.equal(forced.status, 0, forced.stderr);
  assert.deepEqual(await listed(join(fx.project, AGENTS.claude)), await registryFiles());
  // The copies asked for stay; a later default install says the project now has the roles twice.
  const again = fx.install('claude');
  assert.equal(again.status, 0, again.stderr);
  assert.deepEqual(await listed(join(fx.project, AGENTS.claude)), await registryFiles());
  assert.ok(again.report.skipped.some((entry) => entry.target === AGENTS.claude && /kept and updated/.test(entry.reason)), JSON.stringify(again.report.skipped));
});

test('E4 the default install writes no agent files for Codex; --with-agents writes the generic copy as before', async () => {
  const fx = await fixture();
  const first = fx.install('codex');
  assert.equal(first.status, 0, first.stderr);
  assert.deepEqual(await listed(join(fx.project, AGENTS.codex)), []);
  assert.ok(first.report.skipped.some((entry) => entry.target === AGENTS.codex && /--with-agents/.test(entry.reason)), JSON.stringify(first.report.skipped));
  const forced = fx.install('codex', ['--with-agents']);
  assert.equal(forced.status, 0, forced.stderr);
  assert.deepEqual(await listed(join(fx.project, AGENTS.codex)), await registryFiles());
});

test('E4 the init dry run leaves out the same files as install', async () => {
  const fx = await fixture();
  await enablePlugin(fx);
  const { runInit } = await import('../lib/first-run.mjs');
  const plan = async (harness) => (await runInit({ project: fx.project, harnesses: [harness], home: fx.home, skillsRoot: join(fx.root, 'skills'), packageRoot: join(import.meta.dirname, '..'), stateRoot: join(fx.root, 'state') })).install_plan.changes.map((change) => change.path);
  assert.equal((await plan('claude')).some((path) => path.startsWith(`${AGENTS.claude}/`)), false);
  assert.equal((await plan('codex')).some((path) => path.startsWith(`${AGENTS.codex}/`)), false);
  assert.equal((await plan('opencode')).includes('.opencode/agent/general.md'), false);
});

test('E4 claude: every role the gate asks for is installed in the project', async () => {
  const fx = await fixture();
  assert.equal(fx.install('claude').status, 0);
  for (const role of await demandedRoles()) {
    assert.match(await readFile(join(fx.project, AGENTS.claude, `${role}.md`), 'utf8'), new RegExp(`^---\\nname: ${role}\\n`), role);
    assert.equal(roleKind(role), 'role', role);
    assert.equal(roleKind(roleName(role, 'claude')), 'role', role);
  }
});

test('E4 claude with the plugin: every role the gate asks for is provided by the plugin under the name it asks for', async () => {
  for (const role of await demandedRoles()) {
    assert.equal(roleName(role, 'claude'), `llm-orchestrator:${role}`);
    assert.match(await readFile(new URL(`../agents/${role}.md`, import.meta.url), 'utf8'), new RegExp(`^---\\nname: ${role}\\n`), role);
  }
  assert.equal((await readJson('.claude-plugin/plugin.json')).name, 'llm-orchestrator');
});

for (const harness of ['opencode', 'kilo']) {
  test(`E4 ${harness}: every role the gate asks for is installed or built in`, async () => {
    const fx = await fixture();
    assert.equal(fx.install(harness).status, 0);
    const installed = (await listed(join(fx.project, AGENTS[harness]))).map((file) => file.slice(0, -3));
    for (const role of await demandedRoles()) {
      assert.equal(roleName(role, harness), role === 'general' ? 'generalist' : role, 'asked for by its bare name (general as generalist)');
      assert.ok(installed.includes(roleName(role, harness)) || BUILTIN.includes(role), `${role} is neither installed nor built in`);
    }
    assert.deepEqual((await demandedRoles()).filter((role) => !installed.includes(roleName(role, harness))), BUILTIN);
  });
}

test('E4 codex: roles travel in the prompt of a built-in agent type, which the gate accepts without any agent file', async () => {
  const { handleHook } = await import('../lib/flow-gate.mjs');
  const fx = await fixture();
  assert.equal(fx.install('codex').status, 0);
  await mkdir(join(fx.project, '.git'));
  let calls = 0;
  const send = (hook_event_name, more = {}) => handleHook({
    payload: { hook_event_name, session_id: 'e4', turn_id: 'turn', cwd: fx.project, harness: 'codex', tool_use_id: `t${++calls}`, ...more },
    project: fx.project, env: { LLM_ORCHESTRATOR_STATE: join(fx.home, 'state') }, home: fx.home, now: Date.now() + calls,
  });
  const tool = (tool_name, tool_input) => send('PreToolUse', { tool_name, tool_input });
  await send('UserPromptSubmit', { prompt: 'where is the parser defined?' });
  await tool('Bash', { command: 'cat .agents/skills/orchestrate/SKILL.md' });
  await tool('Bash', { command: 'llm-orchestrator run start --type INVESTIGATION --shards 1' });
  for (const agent_type of ['explorer', 'default', 'worker']) {
    const output = await tool('spawn_agent', { agent_type, message: 'You are the explore role: find the parser.' });
    const reason = output?.hookSpecificOutput?.permissionDecisionReason ?? '';
    assert.doesNotMatch(reason, /not a generic agent/, `${agent_type}: ${reason}`);
  }
  for (const role of await demandedRoles()) assert.equal(roleName(role, 'codex'), role);
});
