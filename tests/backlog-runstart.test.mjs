// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// The gate reads a call of this CLI in every spelling the shell really runs it by, through the public hook entry on a
// real repository:
// - `run start` through a package runner (`npx -y llm-orchestrator@<version>`, `npm exec llm-orchestrator --`) or a
//   `bash -c "<script>"` (a heredoc a shell reads, an `eval`) opens the run, as the CLI itself does; the same holds for `run close` and `dispatch`;
// - a spelling the CLI refuses (`--type=FEATURE`, `-t FEATURE`) opens no run in the gate either;
// - in a typed run that delegates, inline code on the main thread that removes, renames or copies a project file is
//   refused as a write is (and as `rm` is), while code that only starts a process stays a script run.
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { handleHook, normalizePayload } from '../lib/flow-gate.mjs';
import { skippableIds } from '../lib/tool-use.mjs';

const CLI = 'node "/rt/bin/llm-orchestrator.mjs"';
const BIN = fileURLToPath(new URL('../bin/llm-orchestrator.mjs', import.meta.url));
const GIT_ENV = { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@invalid' };
const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('LLM_ORCHESTRATOR_') && !name.startsWith('GIT_') && !name.startsWith('CLAUDE')));
const decision = (answer) => answer?.hookSpecificOutput?.permissionDecision ?? null;
const reasonOf = (answer) => answer?.hookSpecificOutput?.permissionDecisionReason ?? '';
function allowed(answer, what) {
  assert.notEqual(decision(answer), 'deny', `${what} must be allowed, but was refused: ${reasonOf(answer)}`);
  return answer;
}
function refused(answer, pattern, what) {
  assert.equal(decision(answer), 'deny', `${what} must be refused`);
  assert.match(reasonOf(answer), pattern, what);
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

/** A session on a fresh repository with the skill loaded and no run open. */
async function session(t) {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'backlog-runstart-')));
  t.after(() => rm(base, { recursive: true, force: true }));
  const project = join(base, 'project');
  const home = join(base, 'home');
  for (const directory of [project, home]) await mkdir(directory, { recursive: true });
  for (const [relative, content] of Object.entries({ 'src/a.mjs': 'export const a = 1;\n', 'src/b.mjs': 'export const b = 2;\n', 'package.json': '{ "name": "fixture" }\n' })) await put(project, relative, content);
  git(project, 'init', '-q', '-b', 'main');
  git(project, 'add', '-A');
  git(project, 'commit', '-q', '-m', 'initial');
  const skips = skippableIds().filter((id) => !['review', 'delegation'].includes(id)).join(',');
  const env = { LLM_ORCHESTRATOR_STATE: join(base, 'state'), LLM_ORCHESTRATOR_SKIP_TOOLS: skips, ...GIT_ENV, PATH: process.env.PATH };
  let now = Date.now();
  let calls = 0;
  const send = (hook_event_name, extra = {}) => handleHook({
    payload: { hook_event_name, session_id: 's1', cwd: project, ...extra },
    project, env, home, cli: CLI, now: (now = Math.max(Date.now(), now + 1000)), readDeadline: 60_000,
  });
  const pre = (tool_name, tool_input, extra = {}) => send('PreToolUse', { tool_name, tool_input, tool_use_id: `u${++calls}`, ...extra });
  const sh = async (command, extra = {}) => {
    const id = `b${++calls}`;
    const answer = await send('PreToolUse', { tool_name: 'Bash', tool_input: { command }, tool_use_id: id, ...extra });
    if (decision(answer) !== 'deny') await send('PostToolUse', { tool_name: 'Bash', tool_input: { command }, tool_response: { stdout: '', stderr: '', interrupted: false }, tool_use_id: id, ...extra });
    return answer;
  };
  const edit = () => pre('Edit', { file_path: join(project, 'src/a.mjs'), old_string: 'a', new_string: 'b' });
  allowed(await pre('Skill', { skill: 'orchestrate-core' }), 'loading the skill');
  return { project, pre, send, sh, edit };
}

const DELEGATE = /in a FEATURE run the main thread does not change project files[\s\S]*dispatch[\s\S]*subagent/;
const NO_RUN = /no orchestrate-core run/i;

// Each is a way the shell really runs `llm-orchestrator run start --type FEATURE --shards 1`.
const STARTS = {
  'the bare name': 'llm-orchestrator run start --type FEATURE --shards 1',
  'npx -y with a version': 'npx -y llm-orchestrator@1.12.24 run start --type FEATURE --shards 1',
  'npx --yes with the latest tag': 'npx --yes llm-orchestrator@latest run start --type FEATURE --shards 1',
  'npx --package': 'npx -y --package=llm-orchestrator@1.12.24 llm-orchestrator run start --type FEATURE --shards 1',
  'npx -p (the value a word of its own)': 'npx -p llm-orchestrator@1.12.24 llm-orchestrator run start --type FEATURE --shards 1',
  'npm exec with --': 'npm exec llm-orchestrator -- run start --type FEATURE --shards 1',
  'npm exec -- with a version': 'npm exec --yes -- llm-orchestrator@1.12.24 run start --type FEATURE --shards 1',
  'npm x': 'npm x -- llm-orchestrator run start --type FEATURE --shards 1',
  'pnpm dlx': 'pnpm dlx llm-orchestrator@1.12.24 run start --type FEATURE --shards 1',
  'pnpm exec': 'pnpm exec llm-orchestrator run start --type FEATURE --shards 1',
  'pnpx': 'pnpx llm-orchestrator@1.12.24 run start --type FEATURE --shards 1',
  'npx -c with a script': 'npx -c "llm-orchestrator run start --type FEATURE --shards 1"',
  'npm exec with words either side of --': 'npm exec llm-orchestrator run -- start --type FEATURE --shards 1',
  'bunx': 'bunx llm-orchestrator@1.12.24 run start --type FEATURE --shards 1',
  'bash -c': 'bash -c "llm-orchestrator run start --type FEATURE --shards 1"',
  'sh -c with a single-quoted script': "sh -c 'llm-orchestrator run start --type FEATURE --shards 1'",
  'bash -lc': 'bash -lc "llm-orchestrator run start --type FEATURE --shards 1"',
  'bash -c around npx with a version': 'bash -c "npx -y llm-orchestrator@1.12.24 run start --type FEATURE --shards 1"',
  'bash -c after a cd': 'bash -c "cd . && llm-orchestrator run start --type FEATURE --shards 1"',
  'a heredoc a shell reads': "bash <<'EOF'\nllm-orchestrator run start --type FEATURE --shards 1\nEOF",
  'eval': 'eval "llm-orchestrator run start --type FEATURE --shards 1"',
  'a variable that holds the runner': 'O="npx -y llm-orchestrator@1.12.24"; $O run start --type FEATURE --shards 1',
  'timeout': 'timeout 60 llm-orchestrator run start --type FEATURE --shards 1',
  'timeout with options around npx': 'timeout -k 5 60 npx -y llm-orchestrator@1.12.24 run start --type FEATURE --shards 1',
  'nice -n': 'nice -n 5 llm-orchestrator run start --type FEATURE --shards 1',
  'nohup': 'nohup llm-orchestrator run start --type FEATURE --shards 1',
  'timeout around bash -c': 'timeout 60 bash -c "llm-orchestrator run start --type FEATURE --shards 1"',
  'a lower-case type': 'llm-orchestrator run start --type feature --shards 1',
};

// With no run open a shell line runs only inside the hold's grammar (round 5): the CLI called directly opens the run, and
// a start behind a runner, a shell, `eval`, a variable or `timeout` is refused there, though the gate still reads it as a start.
const DIRECT = new Set(['the bare name', 'a lower-case type']);
const HOLD = /no orchestrate-core run is open, and this shell line is not one of the shapes/;

for (const [name, command] of Object.entries(STARTS)) {
  if (DIRECT.has(name)) {
    test(`run start through ${name} opens the FEATURE run`, async (t) => {
      const s = await session(t);
      refused(await s.edit(), NO_RUN, 'setup: an edit with no run');
      allowed(await s.sh(command), command);
      refused(await s.edit(), DELEGATE, `after \`${command}\` the run is open, so a main-thread edit is the delegation refusal`);
    });
    continue;
  }
  test(`run start through ${name} is read as a start, and with no run open is refused by the hold grammar`, async (t) => {
    const s = await session(t);
    assert.equal(normalizePayload({ hook_event_name: 'PreToolUse', session_id: 's1', cwd: s.project, tool_name: 'Bash', tool_input: { command } }).run?.action, 'start', command);
    refused(await s.sh(command), HOLD, command);
    refused(await s.edit(), NO_RUN, `after a refused \`${command}\` there is no run`);
  });
}

// What the CLI itself refuses opens no run in the gate either: the two read the arguments with one parser.
const NOT_STARTS = {
  '--type=FEATURE': ['run', 'start', '--type=FEATURE', '--shards', '1'],
  '-t FEATURE': ['run', 'start', '-t', 'FEATURE', '--shards', '1'],
};

for (const [name, args] of Object.entries(NOT_STARTS)) {
  test(`run start with ${name} is refused by the CLI, and opens no run in the gate`, async (t) => {
    const s = await session(t);
    const cli = spawnSync(process.execPath, [BIN, ...args], { cwd: s.project, encoding: 'utf8', env: { ...cleanEnv(), ...GIT_ENV, HOME: dirname(s.project) } });
    assert.equal(cli.status, 2, `the CLI refuses ${name}: ${cli.stdout}`);
    assert.match(cli.stderr, /Usage: llm-orchestrator run start --type </);
    await s.sh(`llm-orchestrator ${args.join(' ')}`);
    refused(await s.edit(), NO_RUN, `after a start the CLI refused (${name}) there is no run`);
  });
}

test('the CLI accepts `--type FEATURE` and a lower-case type, the forms the gate reads', async (t) => {
  const s = await session(t);
  await writeFile(join(s.project, '.orchestrator-off'), '');
  for (const type of ['FEATURE', 'feature']) {
    const cli = spawnSync(process.execPath, [BIN, 'run', 'start', '--type', type], { cwd: s.project, encoding: 'utf8', env: { ...cleanEnv(), ...GIT_ENV, HOME: dirname(s.project) } });
    assert.equal(cli.status, 0, cli.stderr);
    assert.equal(JSON.parse(cli.stdout.split('\n')[0]).type, 'FEATURE');
  }
});

// A mention of the CLI is not a call of it.
const MENTIONS = {
  'an echo': 'echo "llm-orchestrator run start --type FEATURE --shards 1"',
  'a bash -c echo': 'bash -c "echo llm-orchestrator run start --type FEATURE --shards 1"',
  'another package of a like name': 'npx -y llm-orchestrator-extra@1.0.0 run start --type FEATURE --shards 1',
  'a scoped package of the same last name': 'npx -y @scope/llm-orchestrator run start --type FEATURE --shards 1',
  'a heredoc that is only printed': "cat <<'EOF'\nllm-orchestrator run start --type FEATURE --shards 1\nEOF",
  'a package installed, not run': 'npm install llm-orchestrator -- run start --type FEATURE --shards 1',
  'npm exec with no --, which keeps the options for itself': 'npm exec llm-orchestrator run start --type FEATURE --shards 1',
  'npx with -- after the package, which the program receives': 'npx llm-orchestrator -- run start --type FEATURE --shards 1',
  'a shell that is given a script file': 'bash script.sh -c "llm-orchestrator run start --type FEATURE --shards 1"',
};

for (const [name, command] of Object.entries(MENTIONS)) {
  test(`${name} that names a run start opens no run`, async (t) => {
    const s = await session(t);
    await s.sh(command);
    refused(await s.edit(), NO_RUN, `\`${command}\` is no call of the CLI`);
  });
}

const CLOSES = {
  'npx with a version': 'npx -y llm-orchestrator@1.12.24 run close',
  'npm exec': 'npm exec llm-orchestrator -- run close',
  'bash -c': 'bash -c "llm-orchestrator run close"',
};

for (const [name, command] of Object.entries(CLOSES)) {
  test(`run close through ${name} closes the run`, async (t) => {
    const s = await session(t);
    allowed(await s.sh('llm-orchestrator run start --type INVESTIGATION --shards 1'), 'run start');
    allowed(await s.sh(command), command);
    refused(await s.edit(), NO_RUN, `after \`${command}\` the run is closed`);
  });
}

const DISPATCH_ARGS = 'dispatch --task-type FEATURE --area none --phase review --role code-reviewer';
const DISPATCHES = {
  'the bare name': `llm-orchestrator ${DISPATCH_ARGS}`,
  'npx with a version': `npx -y llm-orchestrator@1.12.24 ${DISPATCH_ARGS}`,
  'npm exec': `npm exec llm-orchestrator -- ${DISPATCH_ARGS}`,
  'bash -c': `bash -c "llm-orchestrator ${DISPATCH_ARGS}"`,
};

for (const [name, command] of Object.entries(DISPATCHES)) {
  test(`dispatch through ${name} pays for the subagent start`, async (t) => {
    const s = await session(t);
    allowed(await s.sh(STARTS['the bare name']), 'run start');
    const start = () => s.pre('Agent', { subagent_type: 'llm-orchestrator:code-reviewer', prompt: 'x' });
    assert.equal(decision(await start()), 'deny', 'setup: a subagent start with no dispatch is refused');
    allowed(await s.sh(command), command);
    allowed(await start(), `the subagent start after \`${command}\``);
  });
}

// In a typed run that delegates, the main thread's inline code that changes a project file is refused whatever the change is.
const MAIN_THREAD_CHANGES = {
  'python3 open(literal, "w")': `python3 -c "open('src/b.mjs','w').write('x')"`,
  'python3 os.remove(literal)': `python3 -c "import os; os.remove('src/b.mjs')"`,
  'python3 os.remove(variable)': `python3 -c "import os; p = 'src/b.mjs'; os.remove(p)"`,
  'python3 os.rename': `python3 -c "import os; os.rename('src/b.mjs', 'src/c.mjs')"`,
  'python3 shutil.copy': `python3 -c "import shutil; shutil.copy('src/a.mjs', 'src/b.mjs')"`,
  'node unlinkSync': `node -e "require('fs').unlinkSync('src/b.mjs')"`,
  'node renameSync': `node -e "require('fs').renameSync('src/b.mjs', 'src/c.mjs')"`,
  'shell rm': 'rm src/b.mjs',
  'shell mv': 'mv src/b.mjs src/c.mjs',
  'git rm': 'git rm src/b.mjs',
  'git mv': 'git mv src/b.mjs src/c.mjs',
  'truncate': 'truncate -s 0 src/b.mjs',
  'unlink': 'unlink src/b.mjs',
  'ln -sf over a file': 'ln -sf a.mjs src/b.mjs',
  'find -delete': 'find src -name b.mjs -delete',
};

for (const [name, command] of Object.entries(MAIN_THREAD_CHANGES)) {
  test(`typed run: ${name} on the main thread is refused by delegation, and the refusal names the way forward`, async (t) => {
    const s = await session(t);
    allowed(await s.sh(STARTS['the bare name']), 'run start');
    const answer = refused(await s.sh(command), DELEGATE, command);
    assert.match(reasonOf(answer), /dispatch/, 'the refusal says how the change is made: dispatch it to a subagent');
  });
}

test('typed run: the same removal by the dispatched subagent is allowed, so the refusal is no deadlock', async (t) => {
  const s = await session(t);
  allowed(await s.sh(STARTS['the bare name']), 'run start');
  const agent = { agent_id: 'impl-1', agent_type: 'llm-orchestrator:backend-fixer' };
  for (const command of [MAIN_THREAD_CHANGES['python3 os.remove(literal)'], MAIN_THREAD_CHANGES['python3 os.rename'], MAIN_THREAD_CHANGES['shell rm']]) {
    allowed(await s.sh(command, agent), `a subagent's \`${command}\``);
  }
});

test('typed run: in a REFACTOR run the refusal of an inline removal names the dispatch that makes it', async (t) => {
  const s = await session(t);
  allowed(await s.sh('llm-orchestrator run start --type REFACTOR --shards 1'), 'run start');
  for (const command of [MAIN_THREAD_CHANGES['python3 os.remove(literal)'], MAIN_THREAD_CHANGES['python3 os.rename'], MAIN_THREAD_CHANGES['shell rm']]) {
    refused(await s.sh(command), /in a REFACTOR run the main thread does not change project files[\s\S]*dispatch --task-type REFACTOR[\s\S]*subagent/, command);
  }
});

// Invariant I3: code that only starts a process is a script run, not a change of the main thread's.
const SCRIPT_RUNS = {
  'python3 os.system': `python3 -c "import os; os.system('npm test')"`,
  'python3 subprocess.run': `python3 -c "import subprocess; subprocess.run(['npm', 'test'])"`,
  'node execSync': `node -e "require('child_process').execSync('npm test')"`,
  'git rm --cached (the index alone)': 'git rm --cached src/b.mjs',
  'find with no -delete': 'find src -name b.mjs',
  'python3 that only reads': `python3 -c "print(open('src/b.mjs').read())"`,
};

for (const [name, command] of Object.entries(SCRIPT_RUNS)) {
  test(`typed run: ${name} on the main thread stays allowed`, async (t) => {
    const s = await session(t);
    allowed(await s.sh(STARTS['the bare name']), 'run start');
    allowed(await s.sh(command), command);
  });
}
