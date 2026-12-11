// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// Inline code whose write target the gate cannot read from the line (a removal, a rename, a path in a variable) fails
// closed, through the public hook entry on a real repository:
// - a reviewer that runs such code has changed the project: its later check does not settle the review;
// - under a hold on the run's changes, the main thread's such code is held;
// - after a passed review, such code that removes a file is refused on the main thread (delegation, as a write is) and,
//   run by a subagent, leaves the review owed.
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, realpath, rm, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { handleHook } from '../lib/flow-gate.mjs';
import { skippableIds } from '../lib/tool-use.mjs';

const CLI = 'node "/rt/bin/llm-orchestrator.mjs"';
const GIT_ENV = { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@invalid' };
const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('LLM_ORCHESTRATOR_') && !name.startsWith('GIT_') && !name.startsWith('CLAUDE')));
const decision = (answer) => answer?.hookSpecificOutput?.permissionDecision ?? null;
const reasonOf = (answer) => answer?.hookSpecificOutput?.permissionDecisionReason ?? '';
function allowed(answer, what) {
  assert.notEqual(decision(answer), 'deny', `${what} must be allowed, but was refused: ${reasonOf(answer)}`);
  return answer;
}

async function put(root, relative, content) {
  await mkdir(dirname(join(root, relative)), { recursive: true });
  await writeFile(join(root, relative), content);
}

function git(cwd, ...args) {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8', env: { ...cleanEnv(), ...GIT_ENV } });
  assert.equal(result.status, 0, `setup: git ${args.join(' ')}: ${result.stderr}`);
}

async function session(t, { type = 'REFACTOR', due = [] } = {}) {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'backlog-unplaced-')));
  t.after(() => rm(base, { recursive: true, force: true }));
  const project = join(base, 'project');
  const home = join(base, 'home');
  for (const directory of [project, home]) await mkdir(directory, { recursive: true });
  for (const [relative, content] of Object.entries({ 'src/a.mjs': 'export const a = 1;\n', 'src/b.mjs': 'export const b = 2;\n', 'package.json': '{ "name": "fixture" }\n' })) await put(project, relative, content);
  git(project, 'init', '-q', '-b', 'main');
  git(project, 'add', '-A');
  git(project, 'commit', '-q', '-m', 'initial');
  const skips = skippableIds().filter((id) => !['review', 'delegation', ...due].includes(id)).join(',');
  const env = { LLM_ORCHESTRATOR_STATE: join(base, 'state'), LLM_ORCHESTRATOR_SKIP_TOOLS: skips, ...GIT_ENV, PATH: process.env.PATH };
  let now = Date.now();
  let calls = 0;
  const send = (hook_event_name, extra = {}) => handleHook({
    payload: { hook_event_name, session_id: 's1', cwd: project, ...extra },
    project, env, home, cli: CLI, now: (now = Math.max(Date.now(), now + 1000)), readDeadline: 60_000,
  });
  const pre = (tool_name, tool_input, extra = {}) => send('PreToolUse', { tool_name, tool_input, tool_use_id: `u${++calls}`, ...extra });
  const sh = async (command, effect = null, extra = {}) => {
    const id = `b${++calls}`;
    const answer = await send('PreToolUse', { tool_name: 'Bash', tool_input: { command }, tool_use_id: id, ...extra });
    if (decision(answer) !== 'deny') {
      if (effect) await effect();
      await send('PostToolUse', { tool_name: 'Bash', tool_input: { command }, tool_response: { stdout: '', stderr: '', interrupted: false }, tool_use_id: id, ...extra });
    }
    return answer;
  };
  const s = {
    project, pre, send, sh,
    async implement() {
      const agent = { agent_id: 'impl-1', agent_type: 'llm-orchestrator:backend-fixer' };
      allowed(await pre('Edit', { file_path: join(project, 'src/a.mjs'), old_string: 'a', new_string: 'b' }, agent), 'a subagent edit');
      await put(project, 'src/a.mjs', 'export const a = 10;\n');
    },
    async startReviewer() {
      const agent = { agent_id: 'review-1', agent_type: 'llm-orchestrator:code-reviewer' };
      allowed(await sh(`llm-orchestrator dispatch --task-type ${type} --area none --phase review --role code-reviewer`), 'dispatch');
      allowed(await pre('Agent', { subagent_type: agent.agent_type, prompt: 'x' }), 'the reviewer start');
      await send('SubagentStart', agent);
      return agent;
    },
    close: () => pre('Bash', { command: 'llm-orchestrator run close' }),
  };
  allowed(await pre('Skill', { skill: 'orchestrate-core' }), 'loading the skill');
  allowed(await sh(`llm-orchestrator run start --type ${type} --shards 1`), 'run start');
  return s;
}

// Each removes or replaces src/b.mjs through a call whose target is not a literal the gate reads as a write.
const UNPLACED = {
  'python3 os.remove(variable)': `python3 -c "import os; p = 'src/b.mjs'; os.remove(p)"`,
  'python3 os.remove(literal)': `python3 -c "import os; os.remove('src/b.mjs')"`,
  'python3 os.rename': `python3 -c "import os; os.rename('src/b.mjs', 'src/c.mjs')"`,
  'python3 shutil.copy': `python3 -c "import shutil; shutil.copy('src/a.mjs', 'src/b.mjs')"`,
  'node unlinkSync(variable)': `node -e "const p = 'src/b.mjs'; require('fs').unlinkSync(p)"`,
};

for (const [name, command] of Object.entries(UNPLACED)) {
  test(`reviewer: ${name} is a change of the reviewer's, so its later check does not settle the review`, async (t) => {
    const s = await session(t);
    await s.implement();
    const reviewer = await s.startReviewer();
    allowed(await s.sh(command, () => unlink(join(s.project, 'src/b.mjs')), reviewer), command);
    allowed(await s.sh('npm test', null, reviewer), 'the reviewer check');
    await s.send('SubagentStop', reviewer);
    const answer = await s.close();
    assert.equal(decision(answer), 'deny', 'run close must be refused: the reviewer removed a file and nobody reviewed that');
  });
}

test('after a passed review, code that removes a file through a variable is refused on the main thread, and leaves the review owed when a subagent runs it', async (t) => {
  const s = await session(t);
  await s.implement();
  const reviewer = await s.startReviewer();
  allowed(await s.sh('npm test', null, reviewer), 'the reviewer check');
  await s.send('SubagentStop', reviewer);
  // The main thread changes no project file in a typed run, by a removal as by a write: the refusal names the dispatch.
  const held = await s.sh(UNPLACED['python3 os.remove(variable)']);
  assert.equal(decision(held), 'deny', 'the main-thread removal is refused by delegation');
  assert.match(reasonOf(held), /in a REFACTOR run the main thread does not change project files[\s\S]*dispatch --task-type REFACTOR/);
  const implementer = { agent_id: 'impl-2', agent_type: 'llm-orchestrator:backend-fixer' };
  allowed(await s.sh(UNPLACED['python3 os.remove(variable)'], () => unlink(join(s.project, 'src/b.mjs')), implementer), 'the subagent script run');
  const answer = await s.close();
  assert.equal(decision(answer), 'deny');
  assert.match(reasonOf(answer), /--phase review/);
});

test('hold: under a design-tool hold, code that removes or writes through a variable is held', async (t) => {
  const s = await session(t, { type: 'CONFIG', due: ['ui.design_system', 'impeccable', 'impeccable:impeccable'] });
  allowed(await s.pre('Edit', { file_path: join(s.project, 'src/App.tsx'), old_string: 'a', new_string: 'b' }), 'the first interface edit');
  for (let call = 0; call < 8; call += 1) await s.sh('npm run build');
  assert.match(reasonOf(await s.pre('Write', { file_path: join(s.project, 'src/data.json'), content: 'x' })), /ui\.design_system/, 'setup: the hold is active');
  for (const command of [UNPLACED['python3 os.remove(variable)'], `python3 -c "p = 'src/b.mjs'; open(p, 'w').write('x')"`]) {
    assert.equal(decision(await s.sh(command)), 'deny', `${command} must be held`);
  }
});
