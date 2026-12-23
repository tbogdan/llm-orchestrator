// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// OpenCode and Kilo: the plugin tells the gate how every shell call ended, so harmless inline code after a passed review
// keeps it, as on Claude Code. The generated plugin runs the real gate; the reviewed run is set up through `handleHook`.
// The real gate gives a snapshot up after SNAPSHOT_BY_MS of wall time, and the call then counts as a change: a scenario in
// which a plugin call took longer says nothing, and is run again.
import './state-preload.mjs';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdir, mkdtemp, realpath, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';

import {opencodePluginFile} from '../adapters/hooks.mjs';
import {handleHook, SNAPSHOT_BY_MS} from '../lib/flow-gate.mjs';
import {skippableIds} from '../lib/tool-use.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url)).replace(/\/$/, '');
const CLI = 'node "/rt/bin/llm-orchestrator.mjs"';
const ATTEMPTS = 5;
const ENV = {...process.env};
const INLINE = 'node -e "console.log(require(\'node:fs\').readFileSync(\'src/a.mjs\', \'utf8\'))"';

/** The variables a scenario sets, as they were before the first one. */
function restoreEnv(names) {
  for (const name of names) {
    if (ENV[name] === undefined) delete process.env[name];
    else process.env[name] = ENV[name];
  }
}

async function reviewedRun(t, harness) {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'plugin-inline-')));
  t.after(() => rm(base, {recursive: true, force: true}));
  const [project, home, state] = ['project', 'home', 'state'].map((name) => join(base, name));
  for (const directory of [join(project, 'src'), home, state]) await mkdir(directory, {recursive: true});
  await writeFile(join(project, 'src', 'a.mjs'), 'export const a = 1;\n');
  const gitEnv = {GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@invalid'};
  for (const args of [['init', '-q'], ['add', '.'], ['commit', '-q', '-m', 'one']]) assert.equal(spawnSync('git', args, {cwd: project, env: {...process.env, ...gitEnv}}).status, 0);

  // Loaded before HOME moves: the plugin fixes its CLI path when it is imported.
  const file = join(base, `plugin-${harness}.mjs`);
  await writeFile(file, opencodePluginFile(ROOT, harness));
  const plugin = await (await import(file)).default.server({directory: project});

  const env = {LLM_ORCHESTRATOR_STATE: state, LLM_ORCHESTRATOR_SKIP_TOOLS: skippableIds().filter((id) => id !== 'review' && id !== 'delegation').join(','), ...gitEnv};
  Object.assign(process.env, env, {HOME: home});
  const restore = () => restoreEnv([...Object.keys(env), 'HOME']);
  t.after(restore);

  let now = Date.now();
  let calls = 0;
  const send = (hook_event_name, extra = {}) => handleHook({payload: {hook_event_name, session_id: 's1', cwd: project, ...extra}, project, env: {...env, PATH: process.env.PATH}, home, cli: CLI, now: (now = Math.max(Date.now(), now + 1000)), readDeadline: 60_000});
  const pre = async (tool_name, tool_input, extra = {}) => {
    const answer = await send('PreToolUse', {tool_name, tool_input, tool_use_id: `u${++calls}`, ...extra});
    assert.notEqual(answer?.hookSpecificOutput?.permissionDecision, 'deny', JSON.stringify(answer));
    return `u${calls}`;
  };
  const shell = async (command, extra = {}) => {
    const id = await pre('Bash', {command}, extra);
    await send('PostToolUse', {tool_name: 'Bash', tool_input: {command}, tool_response: {stdout: '', stderr: '', interrupted: false}, tool_use_id: id, ...extra});
  };
  await pre('Skill', {skill: 'orchestrate-core'});
  await shell('llm-orchestrator run start --type REFACTOR --shards 1');
  await pre('Edit', {file_path: join(project, 'src', 'a.mjs'), old_string: 'a', new_string: 'b'}, {agent_id: 'impl-1', agent_type: 'llm-orchestrator:backend-fixer'});
  await writeFile(join(project, 'src', 'a.mjs'), 'export const a = 10;\n');
  const reviewer = {agent_id: 'review-1', agent_type: 'llm-orchestrator:code-reviewer'};
  await shell('llm-orchestrator dispatch --task-type REFACTOR --area none --phase review --role code-reviewer');
  await pre('Agent', {subagent_type: reviewer.agent_type, prompt: 'x'});
  await send('SubagentStart', reviewer);
  await shell('npm test', reviewer);
  await send('SubagentStop', reviewer);

  // How long each plugin call took, the start of the gate's process included.
  const took = [];
  const timed = async (name, ...args) => {
    const from = performance.now();
    try {
      await plugin[name](...args);
    } finally {
      took.push(performance.now() - from);
    }
  };
  const run = async (command, exit, effect = null) => {
    const input = {sessionID: 's1', tool: 'bash', callID: `c${++calls}`};
    await timed('tool.execute.before', input, {args: {command}});
    if (effect) await effect();
    await timed('tool.execute.after', {...input, args: {command}}, {output: '', metadata: {exit}});
  };
  const close = async () => (await send('PreToolUse', {tool_name: 'Bash', tool_input: {command: 'llm-orchestrator run close'}, tool_use_id: `u${++calls}`}))?.hookSpecificOutput ?? {};
  return {project, run, close, took, restore};
}

/**
 * `scenario` on a reviewed run, judged only when every plugin call of it stayed inside the gate's limit; else once more in a
 * new folder, up to ATTEMPTS times. What it asserts inside the limit fails at once; with no such attempt the test is skipped.
 */
async function insideTheLimit(t, harness, scenario) {
  const slowest = [];
  while (slowest.length < ATTEMPTS) {
    const s = await reviewedRun(t, harness);
    const failure = await scenario(s).then(() => null, (error) => error);
    s.restore();
    const longest = Math.max(...s.took);
    if (longest <= SNAPSHOT_BY_MS) {
      if (failure) throw failure;
      return;
    }
    slowest.push(Math.round(longest));
  }
  t.skip(`the load of this machine: a plugin call took longer than the ${SNAPSHOT_BY_MS} ms the gate gives a snapshot in each of ${ATTEMPTS} attempts (${slowest.join(', ')} ms)`);
}

for (const harness of ['opencode', 'kilo']) {
  test(`${harness}: a harmless node -e keeps the passed review`, (t) => insideTheLimit(t, harness, async (s) => {
    await s.run(INLINE, 0);
    const answer = await s.close();
    assert.notEqual(answer.permissionDecision, 'deny', answer.permissionDecisionReason);
    assert.match(answer.additionalContext ?? '', /unchanged/i);
  }));
}

test('opencode: an inline call that changed a file, or failed, still owes a review', async (t) => {
  const changed = await reviewedRun(t, 'opencode');
  await changed.run(INLINE, 0, () => writeFile(join(changed.project, 'src', 'a.mjs'), 'export const a = 11;\n'));
  assert.equal((await changed.close()).permissionDecision, 'deny');
  const failed = await reviewedRun(t, 'opencode');
  await failed.run(INLINE, 1);
  assert.equal((await failed.close()).permissionDecision, 'deny');
});
