// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
/**
 * The minors of the backlog review: (1) a refusal of a call the gate did not finish reading says so and how to go on,
 * (3) the static ledger guard follows every way into the ledger directory (`pushd`, `builtin cd`, `cd -P`, `cd --`) as
 * it follows `cd`, and (4) `find -exec … {} +|\;` is no check: the `{}` the plain command split reads as a group leaves a
 * `+` or `;` command that counted as one. Every hook goes through `handleHook` or `normalizePayload`, with an isolated
 * state root.
 */
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { handleHook, normalizePayload } from '../lib/flow-gate.mjs';
import { skippableIds } from '../lib/tool-use.mjs';

const CLI = 'node "/rt/bin/llm-orchestrator.mjs"';
const SKIPS = skippableIds().filter((id) => id !== 'review' && id !== 'delegation').join(',');
const GIT_ENV = { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@invalid' };
const IMPLEMENTER = { agent_id: 'impl-1', agent_type: 'llm-orchestrator:backend-fixer' };

/**
 * The one sentence every refusal of an unread call carries, word for word. tests/review-proof.property.test.mjs retries its
 * setup calls on the same text: change both together.
 */
const UNREAD_SENTENCE = 'The flow gate did not finish reading this call within its time limit: run it again, shorter or when the machine is less busy.';

const decision = (answer) => answer?.hookSpecificOutput?.permissionDecision ?? null;
const reasonOf = (answer) => answer?.hookSpecificOutput?.permissionDecisionReason ?? '';
const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(LLM_ORCHESTRATOR_|GIT_|CLAUDE)/.test(name)));

function git(cwd, ...args) {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8', env: { ...cleanEnv(), ...GIT_ENV } });
  if (result.status) throw new Error(result.stderr);
  return result.stdout;
}

async function put(root, rel, content) {
  await mkdir(dirname(join(root, rel)), { recursive: true });
  await writeFile(join(root, rel), content);
}

async function scratch(t, prefix) {
  const base = await realpath(await mkdtemp(join(tmpdir(), prefix)));
  t.after(() => rm(base, { recursive: true, force: true }));
  return base;
}

const OPS_START = 'llm-orchestrator run start --type OPS --shards 1 --pre "nginx 1.24 running, health answers 200" --rollback "restore /etc/nginx/nginx.conf.bak and reload nginx"';

/**
 * A session in a git repository on an isolated state root, its run opened by `start` (null: none). Every call is read
 * with a generous deadline unless it passes its own `readDeadline` (0: the reading never finishes, deterministically).
 */
async function session(t, { start = 'llm-orchestrator run start --type REFACTOR --shards 1', request = null, skill = true } = {}) {
  const base = await scratch(t, 'backlog-minors-');
  const project = join(base, 'project');
  const home = join(base, 'home');
  await mkdir(home, { recursive: true });
  await put(project, 'src/a.mjs', 'export const a = 1;\n');
  await put(project, 'package.json', '{ "name": "fixture", "version": "1.0.0", "scripts": { "test": "node --test" } }\n');
  git(project, 'init', '-q', '-b', 'main');
  git(project, 'add', '-A');
  git(project, 'commit', '-q', '-m', 'init');
  const env = { LLM_ORCHESTRATOR_STATE: join(base, 'state'), LLM_ORCHESTRATOR_SKIP_TOOLS: SKIPS, ...GIT_ENV, PATH: process.env.PATH };
  let now = Date.now();
  let calls = 0;
  const send = (hook_event_name, extra = {}, { readDeadline = 60_000 } = {}) => handleHook({
    payload: { hook_event_name, session_id: 's1', cwd: project, ...extra },
    project, env, home, cli: CLI, now: (now = Math.max(Date.now(), now + 1000)), readDeadline,
  });
  const pre = (tool_name, tool_input, extra = {}, options) => send('PreToolUse', { tool_name, tool_input, tool_use_id: `u${++calls}`, ...extra }, options);
  const sh = async (command, extra = {}, options) => {
    const id = `b${++calls}`;
    const answer = await send('PreToolUse', { tool_name: 'Bash', tool_input: { command }, tool_use_id: id, ...extra }, options);
    if (decision(answer) !== 'deny') await send('PostToolUse', { tool_name: 'Bash', tool_input: { command }, tool_response: { stdout: '', stderr: '', interrupted: false }, tool_use_id: id, ...extra });
    return answer;
  };
  if (request) await send('UserPromptSubmit', { prompt: request });
  if (skill && start) assert.notEqual(decision(await pre('Skill', { skill: 'orchestrate-core' })), 'deny', 'loading the skill');
  if (start) {
    const opened = await sh(start);
    assert.notEqual(decision(opened), 'deny', `setup: ${start}: ${reasonOf(opened)}`);
  }
  return { base, project, home, env, send, pre, sh, close: () => sh('llm-orchestrator run close') };
}

// ------------------------------------------------------------------ 1: an unread call's refusal says why
const UNREAD = { readDeadline: 0 };

test('1: every refusal of a call the gate did not finish reading names the time limit and the way forward', async (t) => {
  const missing = [];
  const expectRefusal = (label, answer) => {
    assert.equal(decision(answer), 'deny', `${label}: an unread call is refused`);
    if (!reasonOf(answer).includes(UNREAD_SENTENCE)) missing.push(`${label}: ${reasonOf(answer).slice(0, 160)}`);
  };
  // REFACTOR, main thread: a plain read, and the orchestrator's own dispatch (the refusal seen under load in the property test).
  const refactor = await session(t);
  expectRefusal('REFACTOR main thread `ls`', await refactor.sh('ls', {}, UNREAD));
  expectRefusal('REFACTOR main thread dispatch', await refactor.sh('llm-orchestrator dispatch --task-type REFACTOR --area none --phase review --role code-reviewer', {}, UNREAD));
  expectRefusal('REFACTOR main thread Edit', await refactor.pre('Edit', { file_path: join(refactor.project, 'src/a.mjs'), old_string: '1', new_string: '2' }, {}, UNREAD));
  // OPS: refused as a source change.
  const ops = await session(t, { start: OPS_START, request: 'restart nginx on the staging server and check the health endpoint answers' });
  expectRefusal('OPS `systemctl status nginx`', await ops.sh('systemctl status nginx', {}, UNREAD));
  // DEPLOY: held until a test passes.
  const deploy = await session(t, { start: 'llm-orchestrator run start --type DEPLOY --shards 1', request: 'deploy the release: push the branch and publish the package' });
  assert.notEqual(decision(await deploy.pre('Edit', { file_path: join(deploy.project, 'src/a.mjs'), old_string: '1', new_string: '2' })), 'deny', 'setup: the DEPLOY edit');
  expectRefusal('DEPLOY `ls`', await deploy.sh('ls', {}, UNREAD));
  assert.deepEqual(missing, [], `refusals of unread calls without the sentence ${JSON.stringify(UNREAD_SENTENCE)}`);
});

test('1: a refusal of a call the gate read in time does not carry the unread sentence', async (t) => {
  const refactor = await session(t);
  const written = await refactor.sh('rm src/a.mjs');
  assert.equal(decision(written), 'deny', 'the main thread does not change project files in a REFACTOR run');
  assert.ok(!reasonOf(written).includes(UNREAD_SENTENCE), reasonOf(written));
  const ops = await session(t, { start: OPS_START, request: 'restart nginx on the staging server and check the health endpoint answers' });
  const source = await ops.sh('rm src/a.mjs');
  assert.equal(decision(source), 'deny', 'OPS refuses a source change');
  assert.ok(!reasonOf(source).includes(UNREAD_SENTENCE), reasonOf(source));
  // The same line read in time is allowed: the sentence is the only difference the unread reading makes to say.
  assert.notEqual(decision(await refactor.sh('ls')), 'deny');
});

test('1: a call the gate lets through unread in a run, whose count it would drop (a reviewer\'s `npm test`), carries the sentence as context', async (t) => {
  const s = await session(t);
  await s.send('SubagentStart', IMPLEMENTER);
  assert.notEqual(decision(await s.pre('Edit', { file_path: join(s.project, 'src/a.mjs'), old_string: '1', new_string: '2' }, IMPLEMENTER)), 'deny', 'setup: the implementer edit');
  await put(s.project, 'src/a.mjs', 'export const a = 2;\n');
  await s.send('SubagentStop', IMPLEMENTER);
  assert.notEqual(decision(await s.sh('llm-orchestrator dispatch --task-type REFACTOR --area none --phase review --role code-reviewer')), 'deny', 'setup: the review dispatch');
  const reviewer = { agent_id: 'review-1', agent_type: 'llm-orchestrator:code-reviewer' };
  await s.pre('Agent', { subagent_type: reviewer.agent_type, prompt: 'review' });
  await s.send('SubagentStart', reviewer);
  const context = (answer) => answer?.hookSpecificOutput?.additionalContext ?? '';
  // Read in time: allowed, and nothing said about a time limit.
  const read = await s.pre('Bash', { command: 'npm test' }, reviewer);
  assert.notEqual(decision(read), 'deny');
  assert.ok(!context(read).includes(UNREAD_SENTENCE) && !reasonOf(read).includes(UNREAD_SENTENCE), 'a call read in time carries no unread sentence');
  // Unread before it runs: allowed (a reviewer's call is not refused for it), but it counts toward nothing, and says so.
  const unread = await s.pre('Bash', { command: 'npm test' }, reviewer, UNREAD);
  assert.notEqual(decision(unread), 'deny', 'a reviewer\'s unread call is let through');
  assert.ok(context(unread).endsWith(UNREAD_SENTENCE), `the unread reviewer call carries the sentence: ${JSON.stringify(unread)}`);
  // Unread after it ran: its result is dropped, and the model is told so.
  const ended = await s.send('PostToolUse', { tool_name: 'Bash', tool_input: { command: 'npm test' }, tool_response: { stdout: '', stderr: '', interrupted: false }, tool_use_id: 'r-post', ...reviewer }, UNREAD);
  assert.ok(context(ended).endsWith(UNREAD_SENTENCE), `the unread end of the reviewer's test run carries the sentence: ${JSON.stringify(ended)}`);
  // Outside any run nothing is counted, so nothing is said.
  const bare = await session(t, { start: null, skill: false });
  const outside = await bare.send('PostToolUse', { tool_name: 'Bash', tool_input: { command: 'npm test' }, tool_response: { stdout: '' }, tool_use_id: 'x' }, UNREAD);
  assert.ok(!context(outside).includes(UNREAD_SENTENCE), 'no run, no sentence');
});

// ------------------------------------------------------------------ 3: the ledger guard follows the directory change
async function reader(t) {
  const base = await scratch(t, 'backlog-minors-read-');
  const project = join(base, 'project');
  const home = join(base, 'home');
  await mkdir(join(project, '.orchestrator-run', 'sessions'), { recursive: true });
  await mkdir(join(project, '.git'), { recursive: true });
  await mkdir(home, { recursive: true });
  await writeFile(join(project, '.orchestrator-run', '.gitignore'), '*\n');
  await writeFile(join(project, '.orchestrator-run', 'sessions', 'x.json'), '{}');
  const env = { LLM_ORCHESTRATOR_STATE: join(base, 'state') };
  const read = (command) => normalizePayload({ hook_event_name: 'PreToolUse', session_id: 's', cwd: project, tool_name: 'Bash', tool_input: { command }, tool_use_id: 'b' }, { root: project, home, env });
  return { project, home, env, read, refused: (command) => Boolean(read(command).stateWrite) };
}

test('3: a destructive line that changes into the ledger first (cd, pushd, builtin cd, cd -P, cd --) is refused like the direct spelling', async (t) => {
  const { refused } = await reader(t);
  assert.equal(refused('rm -rf .orchestrator-run/sessions'), true, 'the direct spelling');
  const through = [];
  for (const command of [
    'cd .orchestrator-run && rm -rf sessions', 'cd .orchestrator-run/sessions; rm x.json', '(cd .orchestrator-run && find . -delete)',
    'pushd .orchestrator-run && rm -r sessions', 'pushd .orchestrator-run; rm -r sessions', 'pushd .orchestrator-run/sessions && rm x.json',
    'pushd .orchestrator-run >/dev/null && rm -rf sessions && popd', 'builtin cd .orchestrator-run && rm -rf sessions',
    'cd -P .orchestrator-run && rm -rf sessions', 'cd -- .orchestrator-run && rm -rf sessions',
  ]) if (!refused(command)) through.push(command);
  assert.deepEqual(through, []);
});

test('3: reading inside the ledger, or leaving it before a removal, stays allowed', async (t) => {
  const { refused } = await reader(t);
  const wrong = [];
  for (const command of [
    'cd .orchestrator-run && ls', 'cd .orchestrator-run && cat sessions/x.json', 'cd .orchestrator-run; cd .. && rm tmp.txt', '(cd .orchestrator-run && ls); rm tmp.txt',
    'pushd .orchestrator-run && ls && popd && rm tmp.txt', 'pushd .orchestrator-run; popd; rm tmp.txt', 'pushd .orchestrator-run && cat sessions/x.json',
  ]) if (refused(command)) wrong.push(command);
  assert.deepEqual(wrong, []);
});

test('3: end to end, `cd` or `pushd` into the ledger and a removal is refused as the gate\'s own state', async (t) => {
  const s = await session(t);
  await s.send('SubagentStart', IMPLEMENTER);
  for (const command of ['rm -rf .orchestrator-run/sessions', 'cd .orchestrator-run && rm -rf sessions', 'pushd .orchestrator-run && rm -r sessions']) {
    const answer = await s.pre('Bash', { command }, IMPLEMENTER);
    assert.equal(decision(answer), 'deny', command);
    assert.match(reasonOf(answer), /flow gate's own state/, command);
  }
});

// ------------------------------------------------------------------ 4: `find -exec … {} +` is no check
test('4: in a light run, `find -exec <reader> {} +` or `{} \\;` after an edit is no check: the close still owes one', async (t) => {
  // Control: the same line with `{}` quoted is no check, so the close owes one.
  const quoted = await session(t, { start: 'llm-orchestrator run start --light --type BUG_FIX', skill: false });
  assert.notEqual(decision(await quoted.pre('Edit', { file_path: join(quoted.project, 'src/a.mjs'), old_string: '1', new_string: '2' })), 'deny', 'setup: the light edit');
  await put(quoted.project, 'src/a.mjs', 'export const a = 2;\n');
  assert.notEqual(decision(await quoted.sh("find src -name '*.mjs' -exec cat '{}' +")), 'deny');
  assert.equal(decision(await quoted.close()), 'deny', 'control: a quoted `{}` find is no check');
  const passed = [];
  for (const line of ["find src -name '*.mjs' -exec cat {} +", "find src -name '*.mjs' -exec cat {} \\;", "find src -name '*.mjs' -exec grep -l a {} +"]) {
    const light = await session(t, { start: 'llm-orchestrator run start --light --type BUG_FIX', skill: false });
    assert.notEqual(decision(await light.pre('Edit', { file_path: join(light.project, 'src/a.mjs'), old_string: '1', new_string: '2' })), 'deny', 'setup: the light edit');
    await put(light.project, 'src/a.mjs', 'export const a = 2;\n');
    assert.notEqual(decision(await light.sh(line)), 'deny', line);
    if (decision(await light.close()) !== 'deny') passed.push(line);
  }
  assert.deepEqual(passed, [], 'closes a `find -exec` let through as if it were the check');
});

test('4: the facts of `find -exec … {} +` are those of the quoted `\'{}\'` spelling: no check (effect)', async (t) => {
  const { read } = await reader(t);
  const differ = [];
  for (const [bare, quoted] of [
    ["find src -exec cat {} +", "find src -exec cat '{}' +"],
    ["find src -name x -exec grep -l a {} \\;", "find src -name x -exec grep -l a '{}' \\;"],
  ]) {
    const a = read(bare);
    const b = read(quoted);
    if (a.effect !== b.effect || a.opsEffect !== b.opsEffect) differ.push(`${bare}: effect ${a.effect}/${a.opsEffect}, quoted ${b.effect}/${b.opsEffect}`);
  }
  assert.deepEqual(differ, []);
});

// ------------------------------------------------------------------ 4 (side finding): what `find -exec` changes is a change
test('4: in a REFACTOR run the main thread\'s `find -exec rm|sed -i` on project files is refused as `rm` and `-delete` are', async (t) => {
  const s = await session(t);
  for (const command of ['rm src/a.mjs', 'find src -name a.mjs -delete']) assert.equal(decision(await s.sh(command)), 'deny', `control: ${command}`);
  const through = [];
  for (const command of ['find src -name a.mjs -exec rm {} +', "find src -name a.mjs -exec rm '{}' +", 'find src -name a.mjs -exec rm -f {} \;', 'find src -exec sed -i s/1/2/ {} +']) {
    if (decision(await s.sh(command)) !== 'deny') through.push(command);
  }
  assert.deepEqual(through, [], 'main-thread changes through `find -exec` let through');
});

test('4: in an OPS run, `find -exec … {} +` after a server change is no verification: the close still owes one', async (t) => {
  const request = 'restart nginx on the staging server and check the health endpoint answers';
  const closes = {};
  for (const line of ["find src -name '*.mjs' -exec cat '{}' +", "find src -name '*.mjs' -exec cat {} +", "find src -name '*.mjs' -exec rm -f {} +"]) {
    const ops = await session(t, { start: OPS_START, request });
    assert.notEqual(decision(await ops.sh('ssh staging sudo systemctl restart nginx')), 'deny', 'setup: the server change');
    await ops.sh(line);
    closes[line] = decision(await ops.close());
  }
  assert.deepEqual(closes, Object.fromEntries(Object.keys(closes).map((line) => [line, 'deny'])), 'an OPS close after a `find -exec` with no verification');
});

// ------------------------------------------------------------------ the classes behind the sampled lines
test('3 (class): every spelling of a directory move is followed, and one that does not move is not', async (t) => {
  const { refused } = await reader(t);
  const through = [];
  for (const command of [
    'command cd .orchestrator-run && rm -rf sessions', 'command -p cd .orchestrator-run && rm -rf sessions', 'builtin command cd .orchestrator-run; rm -r sessions',
    'cd -L .orchestrator-run && rm -rf sessions', 'cd -PL -- .orchestrator-run && rm -rf sessions', 'cd -e .orchestrator-run/sessions && rm x.json',
    'cd .orchestrator-run && chmod 000 sessions', 'pushd .orchestrator-run && chmod -R 000 sessions', 'cd src; cd ../.orchestrator-run && rm -rf sessions',
    'pushd .orchestrator-run && pushd src; popd; rm -rf sessions', 'cd .orchestrator-run; cd /tmp; cd - && rm -rf sessions',
  ]) if (!refused(command)) through.push(command);
  assert.deepEqual(through, [], 'a removal in the ledger reached through a directory move');
  const wrong = [];
  for (const command of [
    'pushd -n .orchestrator-run && rm -rf sessions', 'command -v cd && rm -rf sessions', 'pushd .orchestrator-run && popd && rm -rf sessions',
    'cd .orchestrator-run && cd - && rm -rf sessions', 'pushd .orchestrator-run && pushd && rm -rf sessions',
  ]) if (refused(command)) wrong.push(command);
  assert.deepEqual(wrong, [], 'a line whose removal runs outside the ledger');
});

test('4 (class): what `find -exec|-execdir|-ok|-okdir` and `xargs` run is read for what it writes; readers stay no change', async (t) => {
  const { read } = await reader(t);
  const missed = [];
  for (const command of [
    'find src -exec rm {} +', 'find src -execdir rm {} \;', 'find src -ok rm {} \;', 'find src -okdir mv {} {}.bak \;', 'find src -exec sed -i s/a/b/ {} +',
    'find src -exec tee -a {} \;', 'find src -exec sh -c \'rm "$1"\' _ {} \;', 'find . -name x -exec truncate -s 0 {} +', 'find src -fprint list.txt',
    'ls src | xargs -I {} rm src/{}', 'git ls-files | xargs rm', 'echo src/a.mjs | xargs rm', 'find src -print0 | xargs -0 sed -i s/a/b/',
  ]) {
    const event = read(command);
    if (!event.projectChange || event.effect !== 'dirty' || event.opsEffect !== 'dirty') missed.push(`${command}: ${event.projectChange}/${event.effect}/${event.opsEffect}`);
  }
  assert.deepEqual(missed, [], 'writes through a command another runs, not read as a change');
  const wrong = [];
  for (const command of [
    'find src -exec cat {} +', 'find src -exec grep -l a {} \;', 'find src -exec wc -l {} +', 'find src -exec sh -c \'cat "$1"\' _ {} \;',
    'find /tmp/scratch -exec rm {} +', 'find src -exec cp {} /tmp/out \;', 'git ls-files | xargs wc -l', 'ls | xargs -I {} cat {}',
  ]) {
    const event = read(command);
    if (event.projectChange || event.effect === 'dirty' || event.effect === 'clean') wrong.push(`${command}: ${event.projectChange}/${event.effect}`);
  }
  assert.deepEqual(wrong, [], 'a reading through find or xargs counted as a change or a check');
  // An OPS run refuses a source change: a `find -exec` that writes under the project's source is one.
  for (const command of ['find src -name a.mjs -exec rm -f {} +', "find src -name '*.mjs' -exec sed -i s/1/2/ {} \;"]) assert.equal(read(command).sourceChange, true, command);
  assert.equal(read("find src -name '*.mjs' -exec cat {} +").sourceChange, false);
});

test('4 (class): in a REFACTOR run the main thread may still read through `find -exec`', async (t) => {
  const s = await session(t);
  const refusedReads = [];
  for (const command of ["find src -name '*.mjs' -exec cat {} +", 'find src -exec grep -n a {} \;', 'git ls-files | xargs wc -l']) {
    if (decision(await s.sh(command)) === 'deny') refusedReads.push(command);
  }
  assert.deepEqual(refusedReads, []);
  assert.equal(decision(await s.sh('ls src | xargs -I {} rm src/{}')), 'deny', 'a removal through xargs on the main thread');
});

// ------------------------------------------------------------------ a subshell's directory move ends with it
test('3 (scope): a directory move inside `( … )`, `$( … )`, a pipeline member or a background list ends with it', async (t) => {
  const { refused, read } = await reader(t);
  const through = [];
  for (const command of [
    '(cd .orchestrator-run && rm -rf sessions)', '(cd src; cd ../.orchestrator-run; rm -rf sessions)', 'cd .orchestrator-run && (cd ..; ls) && rm -rf sessions',
    'cd .orchestrator-run; (cd /tmp); rm -rf sessions', 'echo $(cd .orchestrator-run && rm -rf sessions)', 'ls | (cd .orchestrator-run && rm -rf sessions)',
    'cd .orchestrator-run && echo $(cd /tmp) && rm -rf sessions', 'cd .orchestrator-run; cd /tmp | cat; rm -rf sessions', 'cd .orchestrator-run; cd /tmp & rm -rf sessions',
    // zsh runs a pipeline's last command in the shell itself, bash in a subshell: both places are read.
    'true | cd .orchestrator-run; rm -rf sessions', 'cd .orchestrator-run; true | cd /tmp; rm -rf sessions', '{ cd .orchestrator-run; } && rm -rf sessions',
    'echo $(chmod 000 .orchestrator-run/sessions)', 'x=$(cd .orchestrator-run && chmod -R 000 sessions)',
  ]) if (!refused(command)) through.push(command);
  assert.deepEqual(through, [], 'a removal in the ledger let through');
  const wrong = [];
  for (const command of ['(cd .orchestrator-run && ls); rm -rf sessions', 'echo $(cd .orchestrator-run) && rm -rf sessions', 'cd .orchestrator-run | cat; rm -rf sessions',
    'cd .orchestrator-run & rm -rf sessions', '(pushd .orchestrator-run); rm -rf sessions']) if (refused(command)) wrong.push(command);
  assert.deepEqual(wrong, [], 'a removal outside the ledger read as one in it');
  // On project files: a move that ended no longer places the write outside the project.
  const missed = [];
  for (const command of ['(cd /tmp); rm src/a.mjs', '(cd /tmp && ls) && rm src/a.mjs', 'echo $(cd /tmp); rm src/a.mjs', 'cd /tmp | cat; rm src/a.mjs',
    'cd /tmp & rm src/a.mjs', 'true | cd /tmp; rm src/a.mjs', '(cd /tmp); find src -exec rm {} +', '(cd /tmp); echo x > src/a.mjs']) {
    if (!read(command).projectChange) missed.push(command);
  }
  assert.deepEqual(missed, [], 'a project write placed outside by a move that had ended');
  for (const command of ['(cd src && rm a.mjs)', 'cd /tmp && rm a.mjs', '(cd /tmp && rm a.mjs) && ls']) {
    assert.equal(read(command).projectChange, command !== 'cd /tmp && rm a.mjs' && command !== '(cd /tmp && rm a.mjs) && ls', command);
  }
});

// ------------------------------------------------------------------ a `find` that cannot reach the project changes nothing in it
test('4 (place): `find -delete|-exec <writer>` outside the project is no change; a start that may reach it stays one', async (t) => {
  const { read, project } = await reader(t);
  const above = dirname(project);
  const wrong = [];
  for (const command of ['find /tmp/scratch -delete', 'find /tmp/scratch -name "*.log" -delete', 'find /tmp/a /tmp/b -type f -delete', 'find /tmp/scratch -exec rm {} +']) {
    const event = read(command);
    if (event.projectChange || event.sourceChange || event.effect === 'dirty') wrong.push(`${command}: ${event.projectChange}/${event.sourceChange}/${event.effect}`);
  }
  assert.deepEqual(wrong, [], 'a find outside the project read as a change to it');
  const missed = [];
  for (const command of [
    'find . -delete', 'find src -name "*.mjs" -delete', 'find -name x -delete', `find ${above} -name x -delete`, 'find / -name x -delete', 'find ~/.. -name x -delete',
    'find "$DIR" -delete', 'find $(pwd) -delete', 'find `pwd` -delete', `find ${above}/* -delete`, 'find /tmp/scratch src -delete', `find ${project} -delete`,
    'find / -exec rm {} +', `find ${above} -exec sed -i s/a/b/ {} +`, '(cd /tmp); cd src && find . -delete', 'find .orchestrator-run -name "*.tmp" -delete',
  ]) {
    const event = read(command);
    if (!event.projectChange || !event.sourceChange) missed.push(`${command}: ${event.projectChange}/${event.sourceChange}`);
  }
  assert.deepEqual(missed, [], 'a find that may reach the project not read as an unplaced change');
});

// ------------------------------------------------------------------ a substitution is part of its command's word
test('3 (substitution): `$( … )` and backticks stay in their command\'s word: no split leaves a check, and what they name is any file', async (t) => {
  const { read } = await reader(t);
  const missed = [];
  for (const command of ['rm $(pwd)/src/a.mjs', 'rm -f $(git ls-files)', 'rm `pwd`/src/a.mjs', 'echo x > "$(pwd)/src/a.mjs"', 'echo "$(rm src/a.mjs)"',
    '$(which rm) src/a.mjs', 'find $(pwd) -delete', 'find `pwd` -name x -exec rm {} +', 'tee >(rm src/a.mjs) < /dev/null']) {
    const event = read(command);
    if (!event.projectChange || event.effect !== 'dirty') missed.push(`${command}: ${event.projectChange}/${event.effect}`);
  }
  assert.deepEqual(missed, [], 'a write through a substitution not read as a change');
  const wrong = [];
  for (const command of ['cat $(ls src)', 'ls $(pwd)', 'echo "$(date)"', 'diff <(cat src/a.mjs) src/a.mjs']) {
    const event = read(command);
    if (event.projectChange || event.effect !== null) wrong.push(`${command}: ${event.projectChange}/${event.effect}`);
  }
  assert.deepEqual(wrong, [], 'a read through a substitution counted as a change or a check');
});
