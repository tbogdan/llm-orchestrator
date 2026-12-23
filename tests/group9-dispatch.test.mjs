// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// Group 9, dispatch rows. C1: on Claude Code without the plugin the roles are installed under bare names, so the brief
// `dispatch` prints names them bare, the way the gate's refusals do. S2: Codex, OpenCode and Kilo install bare names
// only. S1: a role routes the same whether or not it carries the `llm-orchestrator:` prefix.
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { buildDispatchContract, buildShardRouting } from '../lib/dispatch-contract.mjs';
import { classify, loadMatrix } from '../lib/router.mjs';

const DISPATCH = fileURLToPath(new URL('../bin/dispatch.mjs', import.meta.url));
const PREFIXED = /llm-orchestrator:[a-z]/;
const BUILD = ['--task-type', 'FEATURE', '--phase', 'implementation', '--role', 'llm-orchestrator:backend-fixer', '--area', 'none', '--complexity', 'COMPLEX'];
const PLAN = ['--task-type', 'FEATURE', '--phase', 'plan', '--role', 'llm-orchestrator:orchestrator', '--area', 'none', '--complexity', 'CRITICAL'];

/** A temp project and home; `agents` names where the role agents are written, `plugin` the settings that enable it. */
async function bench(t, { agents = null, plugin = null, configDir = false } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'g9-dispatch-'));
  const home = await mkdtemp(join(tmpdir(), 'g9-dispatch-home-'));
  t.after(() => Promise.all([rm(root, { recursive: true, force: true }), rm(home, { recursive: true, force: true })]));
  await mkdir(join(root, '.git'));
  await mkdir(join(root, '.orchestrator-run'));
  const userDir = configDir ? join(home, 'claude-config') : join(home, '.claude');
  const put = async (path, text) => {
    await mkdir(join(path, '..'), { recursive: true });
    await writeFile(path, text);
  };
  if (agents) await put(join(agents === 'user' ? userDir : join(root, '.claude'), 'agents', 'code-reviewer.md'), '---\nname: code-reviewer\n---\n');
  const enabled = (value) => JSON.stringify({ enabledPlugins: { 'llm-orchestrator@tbogdan': value } });
  if (plugin === 'user') await put(join(userDir, 'settings.json'), enabled(true));
  if (plugin === 'off-in-project') {
    await put(join(userDir, 'settings.json'), enabled(true));
    await put(join(root, '.claude', 'settings.json'), enabled(false));
  }
  const env = { ...process.env, HOME: home, USERPROFILE: home, LLM_ORCHESTRATOR_STATE: join(home, 'state'), LLM_ORCHESTRATOR_SESSION: 's1' };
  if (configDir) env.CLAUDE_CONFIG_DIR = userDir;
  else delete env.CLAUDE_CONFIG_DIR;
  const run = (args, harness = 'claude') => {
    const result = spawnSync(process.execPath, [DISPATCH, ...args, '--harness', harness, '--dry-run', '--explain', '--project', root], { encoding: 'utf8', env });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout;
  };
  return { run };
}

const bare = (b, harness = 'claude') => {
  const build = b.run(BUILD, harness);
  assert.match(build, /^dispatch: .*, role backend-fixer\b/m);
  assert.match(build, /--phase tdd --role test-engineer /);
  assert.doesNotMatch(build, PREFIXED);
  const plan = b.run(PLAN, harness);
  assert.match(plan, /^next: consult the advisor once.*start the advisor role with it/m);
  assert.doesNotMatch(plan, PREFIXED);
  const json = b.run([...BUILD, '--json'], harness);
  assert.equal(JSON.parse(json).dispatch.role, 'backend-fixer');
  assert.doesNotMatch(json, PREFIXED);
};

const namespaced = (b) => {
  const build = b.run(BUILD);
  assert.match(build, /^dispatch: .*, role llm-orchestrator:backend-fixer\b/m);
  assert.match(build, /--phase tdd --role llm-orchestrator:test-engineer /);
  assert.match(b.run(PLAN), /start the llm-orchestrator:advisor role with it/);
};

test('C1: Claude Code without the plugin, role agents in the project: the brief names bare roles', async (t) => {
  bare(await bench(t, { agents: 'project' }));
});

test('C1: Claude Code without the plugin, role agents in the user directory or CLAUDE_CONFIG_DIR: bare roles', async (t) => {
  bare(await bench(t, { agents: 'user' }));
  bare(await bench(t, { agents: 'user', configDir: true }));
});

test('C1: a project that turns the plugin off, with role agents on disk, gets bare roles', async (t) => {
  bare(await bench(t, { agents: 'project', plugin: 'off-in-project' }));
});

test('C1: with the plugin enabled, or no bare role agents on disk, the brief keeps the plugin names', async (t) => {
  namespaced(await bench(t, { agents: 'project', plugin: 'user' }));
  namespaced(await bench(t));
});

test('C1: only the role prefix changes; a bare role passed on such an install stays as it is', async (t) => {
  const b = await bench(t, { agents: 'project' });
  const out = b.run(['--task-type', 'FEATURE', '--phase', 'implementation', '--role', 'backend-fixer', '--area', 'none', '--complexity', 'COMPLEX']);
  assert.match(out, /^dispatch: .*, role backend-fixer\b/m);
  // The command name and its subcommands are not role names.
  // Printed with the runnable path of this package (audit G9).
  assert.match(out, /`node "[^"]+\/bin\/llm-orchestrator\.mjs" dispatch --task-type FEATURE --phase tdd/);
});

test('S2: Codex, OpenCode and Kilo install bare role names, so their briefs name bare roles', async (t) => {
  // A Claude Code plugin enabled on the same machine says nothing about the names another harness resolves.
  for (const options of [{}, { plugin: 'user' }]) {
    const b = await bench(t, options);
    for (const harness of ['codex', 'opencode', 'kilo']) bare(b, harness);
  }
});

const ROLES = JSON.parse(readFileSync(new URL('../registries/agent-roles.json', import.meta.url), 'utf8')).roles.map((role) => role.id);
/** A routing result with the prefix taken out of its reason lines, which quote the role as it was given. */
const unprefixed = (result) => JSON.parse(JSON.stringify(result).replaceAll('llm-orchestrator:', ''));

test('S1: every registry role routes the same with and without the llm-orchestrator: prefix', () => {
  const matrix = loadMatrix();
  assert.deepEqual(Object.keys(matrix.agent_defaults).filter((role) => !ROLES.includes(role)), []);
  const seats = [{}, ...Object.entries(matrix.task_flows).flatMap(([task_type, flow]) => flow.phases.map(({ phase }) => ({ task_type, phase })))];
  const variants = [{}, ...Object.keys(matrix.risk_floors).map((area) => ({ area })), { complexity: 'SIMPLE' }, { complexity: 'COMPLEX' }, { complexity: 'CRITICAL' },
    { harness: 'claude' }, { harness: 'codex' }, { risk: 'critical' }, { step_up: 1 }, { cheap_read_only: true }, { profile: 'economy' }, { profile: 'quality' },
    { profile: 'economy', cheap_read_only: true, area: 'security', harness: 'claude' }];
  for (const role of ROLES) {
    for (const seat of seats) {
      for (const variant of variants) {
        const input = { ...seat, ...variant };
        assert.deepEqual(unprefixed(classify({ ...input, role: `llm-orchestrator:${role}` })), unprefixed(classify({ ...input, role })), `${role} ${JSON.stringify(input)}`);
      }
    }
  }
});

test('S1: a prefixed role gets its registry default, for the router and for a shard that names no phase', () => {
  for (const [role, pair] of [['advisor', 'F T3'], ['explore', 'W T0-T1']]) {
    const result = classify({ role: `llm-orchestrator:${role}` });
    assert.equal(result.pair, pair);
    assert.ok(result.reason.includes(`agent default for llm-orchestrator:${role} → ${pair}`), result.reason.join('; '));
    assert.equal(buildShardRouting({ agent: `llm-orchestrator:${role}` }, { harness: 'claude' }).pair, pair);
  }
  // Only this package's prefix is dropped: another namespace's role of the same name is not this registry's.
  const other = classify({ role: 'caveman:explore' });
  assert.equal(other.pair, 'S T2');
  assert.ok(other.reason.some((line) => line.startsWith('role caveman:explore has no registry default')));
});

test('S1: the brief for a prefixed role does not say the role has no default', async (t) => {
  const out = (await bench(t)).run(['--task-type', 'INVESTIGATION', '--phase', 'synthesis', '--role', 'llm-orchestrator:advisor']);
  assert.match(out, /^why: .*agent default for llm-orchestrator:advisor → F T3/m);
  assert.doesNotMatch(out, /has no registry default/);
});

test('S1: a prefixed role gets the permission profile of its bare name in the dispatch contract; another namespace does not', () => {
  const profile = (role) => buildDispatchContract({ capabilityPlan: {}, role }).permission_profile;
  for (const role of ROLES) {
    const bare = profile(role);
    assert.ok(bare.profile_id, `${role} has a registry profile`);
    assert.deepEqual(profile(`llm-orchestrator:${role}`), bare, role);
  }
  assert.equal(profile('llm-orchestrator:explore').profile_id, 'RO');
  // Only this package's prefix is dropped: another namespace's role of the same name is not this registry's.
  assert.deepEqual(profile('caveman:explore'), {});
  assert.deepEqual(profile('llm-orchestrator:no-such-role'), {});
});
