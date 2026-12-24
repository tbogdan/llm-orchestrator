// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// A reviewer's own check that writes where the gate cannot read (a scratch copy named by a variable, a path the code
// computes) is marked as a change when it starts, and that mark is taken back when the call ends, only when the gate saw
// the files of the reviewed work trees identical before the call and after it. A write the gate places in the project, an
// edit tool, a call left running in the background, or files that differ keep the mark.
// Everything goes through `handleHook` against a real git repository; the test performs each command's effect itself,
// between the pre and post events, as a harness would run it.
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';

import { handleHook, normalizePayload } from '../lib/flow-gate.mjs';
import { loadSealed, saveSealed } from '../lib/session-seal.mjs';
import { skippableIds } from '../lib/tool-use.mjs';
import { sameTrees, takeSnapshot } from '../lib/tree-proof.mjs';
import { validate } from './schema-validator.mjs';
import { reviewed } from './fixtures/reviewed-run.mjs';

const CLI = 'node "/rt/bin/llm-orchestrator.mjs"';
// Every check but review and delegation is waived, so the review is the only thing left to hold a close.
const SKIPS = skippableIds().filter((id) => id !== 'review' && id !== 'delegation').join(',');
const GIT_ENV = { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@invalid' };
const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('LLM_ORCHESTRATOR_') && !name.startsWith('GIT_') && !name.startsWith('CLAUDE')));

function git(cwd, ...args) {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8', env: { ...cleanEnv(), ...GIT_ENV } });
  assert.equal(result.status, 0, `setup: git ${args.join(' ')}: ${result.stderr}`);
}

const FILES = { 'src/a.mjs': 'export const a = 1;\n', 'src/b.mjs': 'export const b = 2;\n', 'package.json': '{ "name": "fixture", "version": "1.0.0" }\n', '.gitignore': '.env\nbuild/\n' };

async function put(root, relative, content) {
  await mkdir(dirname(join(root, relative)), { recursive: true });
  await writeFile(join(root, relative), content);
}

async function repository(root) {
  for (const [relative, content] of Object.entries(FILES)) await put(root, relative, content);
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'initial');
}

const decision = (answer) => answer?.hookSpecificOutput?.permissionDecision ?? null;
const reasonOf = (answer) => answer?.hookSpecificOutput?.permissionDecisionReason ?? '';
function allowed(answer, what) {
  assert.notEqual(decision(answer), 'deny', `${what} must be allowed, but was refused: ${reasonOf(answer)}`);
  return answer;
}

/** One session in its own repository with an open run; `repo: false` leaves the project without git. */
async function session(t, { repo = true } = {}) {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'reviewer-check-')));
  t.after(() => rm(base, { recursive: true, force: true }));
  const [project, home, state] = ['project', 'home', 'state'].map((name) => join(base, name));
  for (const directory of [project, home, state]) await mkdir(directory, { recursive: true });
  if (repo) await repository(project);
  else {
    await mkdir(join(project, '.git'));
    for (const [relative, content] of Object.entries(FILES)) await put(project, relative, content);
  }
  await put(project, '.env', 'TOKEN=one\n');

  const hookEnv = { LLM_ORCHESTRATOR_STATE: state, LLM_ORCHESTRATOR_SKIP_TOOLS: SKIPS, ...GIT_ENV, PATH: process.env.PATH };
  let now = Date.now();
  let calls = 0;
  let agents = 0;
  const send = (hook_event_name, extra = {}, readDeadline = 60_000) => handleHook({
    payload: { hook_event_name, session_id: 's1', cwd: project, ...extra },
    project, env: hookEnv, home, cli: CLI, now: (now = Math.max(Date.now(), now + 1000)), readDeadline,
  });
  const pre = (tool_name, tool_input, extra = {}) => send('PreToolUse', { tool_name, tool_input, tool_use_id: `u${++calls}`, ...extra });
  const post = (command, id, extra = {}) => send('PostToolUse', { tool_name: 'Bash', tool_input: { command }, tool_response: { stdout: '', stderr: '', interrupted: false }, tool_use_id: id, ...extra });
  const s = {
    base, project, home, env: hookEnv, pre, post, send,
    setPath: (path) => { hookEnv.PATH = path; },
    async begin(command, extra = {}, input = {}) {
      const id = `b${++calls}`;
      allowed(await send('PreToolUse', { tool_name: 'Bash', tool_input: { command, ...input }, tool_use_id: id, ...extra }), command);
      return id;
    },
    /** A shell call as a harness runs it: the pre event, the command's effect, the post event. */
    async sh(command, agent = {}, effect = null) {
      const id = await s.begin(command, agent);
      if (effect) await effect();
      await post(command, id, agent);
    },
    async implement(relative = 'src/a.mjs', content = 'export const a = 10;\n') {
      const agent = { agent_id: 'impl-1', agent_type: 'llm-orchestrator:backend-fixer' };
      allowed(await pre('Edit', { file_path: join(project, relative), old_string: 'a', new_string: 'b' }, agent), 'a subagent edit');
      await put(project, relative, content);
    },
    async startReviewer() {
      const agent = { agent_id: `review-${++agents}`, agent_type: 'llm-orchestrator:code-reviewer' };
      await s.sh('llm-orchestrator dispatch --task-type REFACTOR --area none --phase review --role code-reviewer');
      allowed(await pre('Agent', { subagent_type: agent.agent_type, prompt: 'x' }), 'the reviewer start');
      await send('SubagentStart', agent);
      return agent;
    },
    stopReviewer: (agent, message = 'done') => send('SubagentStop', { ...agent, last_assistant_message: message }),
    resume: (agent) => pre('SendMessage', { to: agent.agent_id, message: 'look again', summary: 'review again' }),
    /** The run as the gate stored it. */
    run: async () => JSON.parse(await readFile(join(project, '.orchestrator-run', 'sessions', 's1.json'), 'utf8')).run,
    /** The mark of the call was taken back: the review stands and this reviewer is no author of a change. */
    async stands({ executed = true } = {}) {
      const run = await s.run();
      assert.equal(run.reviewed, true, 'the reviewer still answers for the change');
      assert.equal(run.executed ?? false, executed, 'whether the call counted as the reviewer\'s check');
      assert.equal(run.change_authors, undefined, 'the reviewer is no author of a change');
      assert.equal(run.pending, undefined, 'the slot is used up');
    },
    /** The mark stays: the reviewer changed something, so another review is owed. */
    async marked() {
      const run = await s.run();
      assert.equal(run.changed, true);
      assert.equal(run.reviewed, undefined, 'the change of the reviewer is not reviewed');
      assert.equal(run.change_authors?.length, 1, 'the reviewer is an author of the change');
      const answer = await s.pre('Bash', { command: 'llm-orchestrator run close' });
      assert.equal(decision(answer), 'deny', 'run close must be refused');
      assert.match(reasonOf(answer), /--phase review/);
    },
    closes: async () => allowed(await s.pre('Bash', { command: 'llm-orchestrator run close' }), 'run close'),
  };
  allowed(await pre('Skill', { skill: 'orchestrate-core' }), 'loading the skill');
  await s.sh('llm-orchestrator run start --type REFACTOR --shards 1');
  return s;
}

/** An implementation made, and a reviewer started on it. */
async function reviewing(t, options = {}) {
  const s = await session(t, options);
  await s.implement();
  return { s, agent: await s.startReviewer() };
}

// A write whose place the code computes, after `cd` into a copy of the project outside it.
const COMPUTED = `cd /tmp/copy-of-it && python3 -c "import os; p = os.path.join('lib', 'x' + '.mjs'); open(p, 'w').write('x')"`;
// The same with no `cd`: the text says nothing of where it writes.
const COMPUTED_HERE = `python3 -c "p = 'src/' + 'a.mjs'; open(p, 'w').write('x')"`;
// A line with no interpreter whose target holds a variable the text does not give.
const VARIABLE = 'cd "$S" && echo x > p/AGENTS.md';
const REMOVED = 'rm -rf "$(dirname "$S")/p"';

// ------------------------------------------------------------------ the call changed nothing of the project
test('reviewer check: inline code that writes to a computed path in a scratch copy counts as the check', async (t) => {
  const { s, agent } = await reviewing(t);
  await s.sh(COMPUTED, agent);
  await s.stands();
  await s.stopReviewer(agent);
  await s.closes();
});

test('reviewer check: the scratch copy may be a git repository of its own', async (t) => {
  const { s, agent } = await reviewing(t);
  const copy = join(s.base, 'copy');
  await mkdir(copy);
  await repository(copy);
  await s.sh(COMPUTED.replace('/tmp/copy-of-it', copy), agent, () => put(copy, 'lib/x.mjs', 'x'));
  await s.stands();
});

for (const [name, command] of [
  ['a removal at a computed place', REMOVED],
  ['a redirect after a cd into a variable', VARIABLE],
  ['a redirect to a word that holds a variable', 'echo a > "x$S/y.md"'],
  ['an rsync and a removal at a computed place', `rsync -a ./ "$S/p/" && ${REMOVED}`],
  ['a loop over computed places', 'for f in a b; do rm -rf "$(dirname "$S")/$f"; done'],
  ['a redirect that merges the streams', `${REMOVED} > /dev/null 2>&1`],
]) {
  test(`reviewer check: ${name}, with no interpreter, leaves the review as it was`, async (t) => {
    const { s, agent } = await reviewing(t);
    await s.sh('npm test', agent);
    const before = await s.run();
    await s.sh(command, agent);
    await s.stands();
    const after = await s.run();
    for (const key of ['changed', 'cleared', 'review_starts', 'review_log', 'fix_delta', 'executed']) assert.deepEqual(after[key], before[key], key);
  });
}

test('reviewer check: a call that is no check gives back the review without counting as one', async (t) => {
  const { s, agent } = await reviewing(t);
  await s.sh(REMOVED, agent);
  await s.stands({ executed: false });
});

test('reviewer check: code the gate cannot place that only read the repository counts as the check', async (t) => {
  const { s, agent } = await reviewing(t);
  await s.sh(COMPUTED_HERE, agent);
  await s.stands();
});

test('reviewer check: a reviewer resumed after the fix reviews it with such a call', async (t) => {
  const { s, agent } = await reviewing(t);
  await s.sh('npm test', agent);
  await s.stopReviewer(agent);
  await s.implement('src/b.mjs', 'export const b = 20;\n');
  await s.resume(agent);
  await s.sh(COMPUTED, agent);
  await s.stands();
  assert.equal((await s.run()).review_starts.length, 1, 'it reviews the fix, as with any check');
});

test('reviewer check: a reviewer known only by its id is one', async (t) => {
  const { s, agent } = await reviewing(t);
  await s.sh(COMPUTED, { agent_id: agent.agent_id });
  await s.stands();
  await s.sh(REMOVED, { agent_id: agent.agent_id });
  await s.stands();
});

test('reviewer check: after a BLOCK and its fix the call of the second reviewer leaves what the fix is measured by', async (t) => {
  const { s, agent } = await reviewing(t);
  await s.sh('npm test', agent);
  await s.stopReviewer(agent, 'rank: major\nfile:line: src/a.mjs:1 wrong value\nverdict: BLOCK');
  await s.implement('src/b.mjs', 'export const b = 20;\n');
  const second = await s.startReviewer();
  await s.sh('npm test', second);
  const before = await s.run();
  assert.ok(before.review_log && before.fix_delta, 'setup: the review is logged and the fix is measured');
  await s.sh(COMPUTED, second);
  const after = await s.run();
  assert.deepEqual(after.fix_delta, before.fix_delta);
  assert.deepEqual(after.review_log, before.review_log);
  await s.stands();
});

test('reviewer check: a BLOCK with no fix still holds the close after the call of a second reviewer', async (t) => {
  const held = /review verdict of this run is BLOCK|counts as BLOCK/i;
  const b = await reviewed(t, { message: 'rank: major\nfile:line: src/a.js:1 wrong value\nverdict: BLOCK' });
  assert.match((await b.close()).refused ?? '', held, 'setup: the BLOCK holds the close');
  const stored = async () => JSON.parse(await readFile(b.sessionFile, 'utf8')).run;
  const second = { agent_id: 'rev2', agent_type: 'llm-orchestrator:code-reviewer' };
  await b.send('SubagentStart', second);
  await b.shell('npm test', second);
  const before = await stored();
  const call = { tool_name: 'Bash', tool_input: { command: COMPUTED }, tool_use_id: 'computed-1', ...second };
  await b.send('PreToolUse', call);
  await b.send('PostToolUse', { ...call, tool_response: { stdout: '', stderr: '', interrupted: false } });
  const after = await stored();
  assert.equal(after.reviewed, true, 'the mark of the call was taken back');
  assert.equal(after.change_authors, undefined);
  for (const key of ['fix_delta', 'review_log']) assert.deepEqual(after[key], before[key], key);
  assert.match((await b.close()).refused ?? '', held, 'the BLOCK still holds the close');
});

test('reviewer check: a change an earlier reviewer made is still its own after the call of the next one', async (t) => {
  const { s, agent } = await reviewing(t);
  await s.pre('Edit', { file_path: join(s.project, 'src/b.mjs'), old_string: 'b', new_string: 'c' }, agent);
  const authors = (await s.run()).change_authors;
  assert.equal(authors.length, 1, 'setup: the first reviewer changed a file');
  const second = await s.startReviewer();
  await s.sh(REMOVED, second);
  assert.deepEqual((await s.run()).change_authors, authors, 'only the mark of this call is taken back');
});

// ------------------------------------------------------------------ the mark stays
for (const [name, relative] of [['a tracked file', 'src/a.mjs'], ['a new file', 'src/new.mjs'], ['an ignored environment file', '.env']]) {
  test(`reviewer change: the write landed in ${name}`, async (t) => {
    const { s, agent } = await reviewing(t);
    await s.sh(COMPUTED, agent, () => put(s.project, relative, 'changed\n'));
    await s.marked();
  });
}

for (const [name, command] of [
  ['a redirect into a source file', 'echo x > src/a.mjs'],
  ['the same beside a computed write', `echo x > src/a.mjs; ${REMOVED}`],
  ['code that writes a literal project path', `python3 -c "open('src/a.mjs', 'w').write('x')"`],
  ['code that writes a literal project path and a computed one', `python3 -c "p = 'a' + 'b'; open(p, 'w').write('x'); open('src/a.mjs', 'w').write('x')"`],
  ['code that removes a literal project path beside a computed write', `python3 -c "import os; p = 'a' + 'b'; open(p, 'w').write('x'); os.remove('src/a.mjs')"`],
  ['a command the code starts on a literal project path', `python3 -c "import os; p = 'a' + 'b'; open(p, 'w').write('x'); os.system('rm src/a.mjs')"`],
]) {
  test(`reviewer change: ${name} is a change even with the bytes put back`, async (t) => {
    const { s, agent } = await reviewing(t);
    await s.sh(command, agent);
    await s.marked();
  });
}

test('reviewer change: an edit tool, whatever its end says', async (t) => {
  const { s, agent } = await reviewing(t);
  const input = { file_path: join(s.project, 'src/a.mjs'), old_string: 'a', new_string: 'a' };
  allowed(await s.send('PreToolUse', { tool_name: 'Edit', tool_input: input, tool_use_id: 'e1', ...agent }), 'the edit');
  await s.send('PostToolUse', { tool_name: 'Edit', tool_input: input, tool_response: { filePath: input.file_path }, tool_use_id: 'e1', ...agent });
  await s.marked();
});

test('reviewer change: a call started in the background', async (t) => {
  const { s, agent } = await reviewing(t);
  await s.post(COMPUTED, await s.begin(COMPUTED, agent, { run_in_background: true }), agent);
  await s.marked();
});

test('reviewer change: a call the harness moved to the background', async (t) => {
  const { s, agent } = await reviewing(t);
  const id = await s.begin(COMPUTED, agent);
  await s.post(COMPUTED, id, { ...agent, tool_response: { stdout: '', stderr: '', interrupted: false, backgroundTaskId: 'x' } });
  await s.marked();
});

for (const [name, command] of [
  ['a lone &', `(sleep 5; ${REMOVED}) &`],
  ['a lone & before another command', `${REMOVED} & wait`],
  ['a lone & in a child shell', `bash -c 'sleep 5 &'; ${REMOVED}`],
  ['a lone & in a substitution', `x=$(sleep 5 & echo a); ${REMOVED}`],
  ['a lone & in a heredoc a shell reads', `${REMOVED}; bash <<'EOF'\nsleep 5 &\nEOF`],
  ['a coprocess', `coproc sleep 5; ${REMOVED}`],
  ['a word that may name the ledger', `${REMOVED}; ls .orch*`],
]) {
  test(`reviewer change: ${name}`, async (t) => {
    const { s, agent } = await reviewing(t);
    await s.sh(command, agent);
    await s.marked();
  });
}

for (const [name, differs] of [['differs', true], ['is as it was', false]]) {
  test(`reviewer change: another work tree of the run ${name} after the call`, async (t) => {
    const { s, agent } = await reviewing(t);
    const sibling = join(s.base, 'sibling');
    await mkdir(sibling);
    await repository(sibling);
    // A temporary directory is never noted as a work tree of a run, so the gate's own writer notes it here.
    const path = join(s.project, '.orchestrator-run', 'sessions', 's1.json');
    const loaded = await loadSealed({ path, env: s.env, home: s.home, project: s.project, sessionId: 's1' });
    loaded.state.run.roots = [sibling];
    await saveSealed({ path, text: JSON.stringify(loaded.state), context: loaded.context });
    await s.sh(REMOVED, agent, () => (differs ? put(sibling, 'src/a.mjs', 'changed\n') : null));
    await (differs ? s.marked() : s.stands({ executed: false }));
  });
}

test('reviewer change: the work tree the session stands in differs', async (t) => {
  const { s, agent } = await reviewing(t);
  const sibling = join(s.base, 'sibling');
  await mkdir(sibling);
  await repository(sibling);
  await s.sh(REMOVED, { ...agent, cwd: sibling }, () => put(sibling, 'src/a.mjs', 'changed\n'));
  await s.marked();
});

for (const [name, between] of [
  ['another change', (s) => s.implement('src/b.mjs', FILES['src/b.mjs'])],
  ['a reviewer start', (s) => s.startReviewer()],
  ['a check of another reviewer', null],
]) {
  test(`reviewer change: ${name} between the start and the end of the call`, async (t) => {
    const { s, agent } = await reviewing(t);
    const other = between ? null : await s.startReviewer();
    const id = await s.begin(COMPUTED, agent);
    if (between) await between(s);
    else await s.sh('npm test', other);
    const before = await s.run();
    await s.post(COMPUTED, id, agent);
    const after = await s.run();
    assert.equal(after.change_authors?.length ?? 0, before.change_authors?.length ?? 0, 'the end gives nothing back');
    assert.equal(after.executed, before.executed);
    assert.equal(after.pending, undefined);
  });
}

test('reviewer change: two calls that overlap both stay a change', async (t) => {
  const { s, agent } = await reviewing(t);
  const first = await s.begin(COMPUTED, agent);
  const second = await s.begin(REMOVED, agent);
  await s.post(COMPUTED, first, agent);
  await s.post(REMOVED, second, agent);
  await s.marked();
});

test('reviewer change: a project with no git repository gives no proof', async (t) => {
  const { s, agent } = await reviewing(t, { repo: false });
  await s.sh(COMPUTED, agent);
  await s.marked();
});

for (const when of ['before', 'after']) {
  test(`reviewer change: no snapshot can be read ${when} the call`, async (t) => {
    const { s, agent } = await reviewing(t);
    const broken = join(s.base, 'bin');
    await put(s.base, 'bin/git', '#!/bin/sh\nexit 1\n');
    spawnSync('chmod', ['+x', join(broken, 'git')]);
    const breaks = () => s.setPath(`${broken}${delimiter}${process.env.PATH}`);
    if (when === 'before') breaks();
    const id = await s.begin(COMPUTED, agent);
    if (when === 'after') breaks(); else s.setPath(process.env.PATH);
    await s.post(COMPUTED, id, agent);
    s.setPath(process.env.PATH);
    await s.marked();
  });
}

test('reviewer change: no end, an end with no id, a failed call, and the end of another call', async (t) => {
  for (const end of [
    async () => {},
    (s, id, agent) => s.post(COMPUTED, undefined, agent),
    (s, id, agent) => s.send('PostToolUseFailure', { tool_name: 'Bash', tool_input: { command: COMPUTED }, error: 'exit 1', tool_use_id: id, ...agent }),
    (s, id, agent) => s.post(COMPUTED, 'another', agent),
  ]) {
    const { s, agent } = await reviewing(t);
    await end(s, await s.begin(COMPUTED, agent), agent);
    await s.marked();
  }
});

test('reviewer change: an end the gate did not finish reading, which may be a call moved to the background', async (t) => {
  const { s, agent } = await reviewing(t);
  const id = await s.begin(COMPUTED, agent);
  const answer = await s.send('PostToolUse', { tool_name: 'Bash', tool_input: { command: COMPUTED }, tool_response: { stdout: '', stderr: '', interrupted: false, backgroundTaskId: 'x' }, tool_use_id: id, ...agent }, 0);
  assert.match(answer?.hookSpecificOutput?.additionalContext ?? '', /did not finish reading this call/, 'the model is told that the end was dropped');
  await s.marked();
});

test('reviewer change: the end of a call of a non-reviewer with no script changes nothing', async (t) => {
  const { s, agent } = await reviewing(t);
  await s.sh('npm test', agent);
  const before = await s.run();
  await s.post('ls', 'x1', { agent_id: 'impl-1', agent_type: 'llm-orchestrator:backend-fixer' });
  await s.post('ls', 'x2');
  await s.post('ls', 'x3', agent);
  assert.deepEqual(await s.run(), before);
});

// ------------------------------------------------------------------ what the call left running
// A detached child of the call writes after the call's end: the files are asked again when that reviewer stops.
for (const [name, calls] of [
  ['the one call', [COMPUTED]],
  ['the first of two calls', [COMPUTED, REMOVED]],
  ['a call that is no check', [REMOVED]],
]) {
  test(`reviewer stop: a write that landed after the end of ${name} is that reviewer's change`, async (t) => {
    const { s, agent } = await reviewing(t);
    const [first, ...later] = calls;
    await s.sh(first, agent);
    assert.equal((await s.run()).reviewed, true, 'setup: the call was taken back');
    await put(s.project, 'src/a.mjs', 'export const a = 666;\n');
    for (const command of later) await s.sh(command, agent);
    await s.stopReviewer(agent);
    await s.marked();
  });
}

test('reviewer stop: with the files as they were the review stands, and only once', async (t) => {
  const { s, agent } = await reviewing(t);
  await s.sh(COMPUTED, agent);
  await s.stopReviewer(agent);
  await s.stands();
  assert.equal((await s.run()).reviewer_trees, undefined, 'what was kept for the stop is dropped');
  await s.closes();
});

test('reviewer stop: what a drift check leaves out is no change here either', async (t) => {
  const { s, agent } = await reviewing(t);
  await put(s.project, 'left.log', 'one\n');
  await put(s.project, '__pycache__/x.log', 'one\n');
  await s.sh(COMPUTED, agent);
  await put(s.project, 'left.log', 'two\n');
  git(s.project, 'config', 'branch.main.note', 'x');
  await s.stopReviewer(agent);
  await s.stands();
  await s.closes();
});

test('reviewer stop: no snapshot to compare leaves the change', async (t) => {
  const { s, agent } = await reviewing(t);
  await s.sh(COMPUTED, agent);
  await put(s.base, 'bin/git', '#!/bin/sh\nexit 1\n');
  spawnSync('chmod', ['+x', join(s.base, 'bin/git')]);
  s.setPath(`${join(s.base, 'bin')}${delimiter}${process.env.PATH}`);
  await s.stopReviewer(agent);
  s.setPath(process.env.PATH);
  await s.marked();
});

test('reviewer stop: each reviewer answers for its own calls', async (t) => {
  const { s, agent } = await reviewing(t);
  const second = await s.startReviewer();
  await s.sh(COMPUTED, agent);
  await s.sh(COMPUTED, second);
  await s.stopReviewer(second);
  await put(s.project, 'src/a.mjs', 'export const a = 666;\n');
  await s.stopReviewer(agent);
  await s.marked();
});

test('reviewer stop: a change noted from somebody else in between is a change already', async (t) => {
  const { s, agent } = await reviewing(t);
  await s.sh(COMPUTED, agent);
  await s.implement('src/b.mjs', 'export const b = 20;\n');
  await s.stopReviewer(agent);
  const run = await s.run();
  assert.equal(run.changed, true);
  assert.equal(run.reviewed, undefined);
  assert.equal(run.change_authors, undefined, 'it is not the reviewer\'s');
});

test('reviewer stop: a stop during an inline-code call of the main thread is still answered for', async (t) => {
  const { s, agent } = await reviewing(t);
  await s.sh(COMPUTED, agent);
  await put(s.project, 'src/a.mjs', 'export const a = 666;\n');
  const inline = `python3 -c "import json; print(json.dumps({}))"`;
  const id = await s.begin(inline);
  await s.stopReviewer(agent);
  await s.post(inline, id);
  assert.equal((await s.run()).reviewed, undefined, 'the review is not put back');
});

test('reviewer stop: a write after the stop is refused at the close by the drift check', async (t) => {
  const { s, agent } = await reviewing(t);
  await s.sh(COMPUTED, agent);
  await s.stopReviewer(agent);
  await s.stands();
  await put(s.project, 'src/a.mjs', 'export const a = 666;\n');
  const answer = await s.pre('Bash', { command: 'llm-orchestrator run close' });
  assert.equal(decision(answer), 'deny');
  assert.match(reasonOf(answer), /differ from those the last reviewer left[\s\S]*src\/a\.mjs/);
});

// ------------------------------------------------------------------ the index
/** Puts other content for a path into the index alone: the work tree and HEAD stay as they are. */
function stage(root, path) {
  const hashed = spawnSync('git', ['hash-object', '-w', '--stdin'], { cwd: root, encoding: 'utf8', input: 'export const a = 666;\n', env: { ...cleanEnv(), ...GIT_ENV } });
  assert.equal(hashed.status, 0, 'setup: the object');
  git(root, 'update-index', '--cacheinfo', `100644,${hashed.stdout.trim()},${path}`);
}

test('reviewer change: the call changed the index alone', async (t) => {
  const { s, agent } = await reviewing(t);
  await s.sh(COMPUTED, agent, () => stage(s.project, 'src/a.mjs'));
  await s.marked();
});

test('reviewer stop: the index alone changed after the call had ended', async (t) => {
  const { s, agent } = await reviewing(t);
  await s.sh(COMPUTED, agent);
  stage(s.project, 'src/a.mjs');
  await s.stopReviewer(agent);
  await s.marked();
});

test('inline code: a call that changed the index alone takes the review back', async (t) => {
  const { s, agent } = await reviewing(t);
  await s.sh('npm test', agent);
  await s.stopReviewer(agent);
  await s.sh(`python3 -c "import json; print(json.dumps({}))"`, {}, () => stage(s.project, 'src/a.mjs'));
  const answer = await s.pre('Bash', { command: 'llm-orchestrator run close' });
  assert.equal(decision(answer), 'deny');
  assert.match(reasonOf(answer), /git index/);
});

test('drift: a plain git add between the review and the close is no change', async (t) => {
  const { s, agent } = await reviewing(t);
  await s.sh(COMPUTED, agent);
  await s.stopReviewer(agent);
  git(s.project, 'add', '-A');
  await s.closes();
});

// INVARIANT: with the files identical, the index is as it was when every path whose index state changed now has the state
// its work tree holds: staging a file as it stands is never a change, any other write to the index is one.
/** A modified, an untracked, a deleted and an already staged file, an untracked `.env.local` and what editors leave. */
async function mixed(root) {
  await put(root, 'src/a.mjs', 'export const a = 11;\n');
  await put(root, 'src/new.mjs', 'export const n = 1;\n');
  await put(root, '.env.local', 'TOKEN=two\n');
  await rm(join(root, 'src/b.mjs'));
  await put(root, 'package.json', '{ "name": "fixture", "version": "1.0.1" }\n');
  git(root, 'add', 'package.json');
}
const STAGING = [
  ['of a modified file', ['add', 'src/a.mjs']],
  ['of a new file', ['add', 'src/new.mjs']],
  ['of everything', ['add', '-A']],
  ['of every tracked file', ['add', '-u']],
  ['of a deletion', ['rm', '-q', '--cached', 'src/b.mjs']],
  ['of an already staged file', ['add', 'package.json']],
];
const INDEX_WRITES = [
  ['other content for a clean file', (root) => stage(root, '.gitignore')],
  ['other content for a modified file', (root) => stage(root, 'src/a.mjs')],
  ['other content for a new file', (root) => { git(root, 'add', 'src/new.mjs'); stage(root, 'src/new.mjs'); }],
  ['a clean file taken out', (root) => git(root, 'rm', '-q', '--cached', '.gitignore')],
  ['a modified file taken out', (root) => git(root, 'rm', '-q', '--cached', 'src/a.mjs')],
  ['the executable bit alone', (root) => git(root, 'update-index', '--chmod=+x', '.gitignore')],
  ['a new file without its content', (root) => git(root, 'add', '-N', 'src/new.mjs')],
  ['a staged file put back as committed', (root) => git(root, 'reset', '-q', '--', 'package.json')],
];

for (const [name, args] of STAGING) {
  test(`staging ${name} is no change: at the call's end, at the reviewer's stop and at the close`, async (t) => {
    for (const place of ['call', 'stop', 'close']) {
      const { s, agent } = await reviewing(t);
      await mixed(s.project);
      const act = () => git(s.project, ...args);
      await s.sh(COMPUTED, agent, place === 'call' ? act : null);
      await s.stands();
      if (place === 'stop') act();
      await s.stopReviewer(agent);
      await s.stands();
      if (place === 'close') act();
      await s.closes();
    }
  });
}

for (const [name, act] of INDEX_WRITES) {
  test(`the index alone, ${name}: a change at the call's end and at the reviewer's stop`, async (t) => {
    for (const place of ['call', 'stop']) {
      const { s, agent } = await reviewing(t);
      await mixed(s.project);
      await s.sh(COMPUTED, agent, place === 'call' ? () => act(s.project) : null);
      if (place === 'stop') {
        await s.stands();
        act(s.project);
        await s.stopReviewer(agent);
      }
      await s.marked();
    }
  });
}

test('the index of a snapshot: the two modes read it alike, and staging only takes from it', async (t) => {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'reviewer-index-')));
  t.after(() => rm(base, { recursive: true, force: true }));
  await repository(base);
  await mixed(base);
  // What a drift reading leaves out, a repository inside, a file whose bit is set, and one staged only in part.
  await put(base, 'left.log', 'one\n');
  await put(base, '.env', 'TOKEN=one\n');
  await put(base, 'build/x.mjs', 'x\n');
  await put(base, '.git/info/exclude', '*.map\n');
  await put(base, 'out.map', 'x\n');
  await put(base, 'run.sh', 'echo\n');
  await chmod(join(base, 'run.sh'), 0o755);
  await mkdir(join(base, 'inner'));
  await repository(join(base, 'inner'));
  await put(base, 'part.mjs', 'one\n');
  git(base, 'add', 'part.mjs');
  await put(base, 'part.mjs', 'two\n');
  const read = async (mode) => {
    const snapshot = await takeSnapshot([base], { project: base, env: { ...cleanEnv(), ...GIT_ENV }, until: Date.now() + 30_000, mode });
    assert.ok(snapshot, `setup: a ${mode} snapshot`);
    return snapshot.trees;
  };
  const before = await read('proof');
  assert.deepEqual(await read('drift'), before, 'untouched, the two modes give the same');
  assert.equal(sameTrees(before, before), true);
  git(base, 'add', 'src', 'run.sh', 'part.mjs', '.env.local');
  spawnSync('git', ['add', 'inner'], { cwd: base, env: { ...cleanEnv(), ...GIT_ENV } });
  for (const mode of ['drift', 'proof']) assert.equal(sameTrees(before, await read(mode)), true, `staged as it stands: ${mode}`);
  assert.equal(sameTrees(await read('proof'), before), false, 'taken out of the index again');
  // An older ledger's value (one hash a root), an absent one, and a list against a hash are no proof, and nothing throws.
  const [files, index] = [before[base].files, before[base].index];
  for (const other of [undefined, null, {}, { [base]: 'a'.repeat(64) }, { [base]: null }, { [base]: { files } }, { [base]: { files, index: 'a'.repeat(64) } }]) {
    assert.equal(sameTrees(before, other), false, JSON.stringify(other));
    assert.equal(sameTrees(other, before), false, JSON.stringify(other));
  }
  assert.equal(sameTrees({ [base]: 'a'.repeat(64) }, { [base]: 'a'.repeat(64) }), false);
  assert.ok(Array.isArray(index));
});

test('the index of a snapshot: past the bound one hash stands for it, equal or a change', async (t) => {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'reviewer-index-')));
  t.after(() => rm(base, { recursive: true, force: true }));
  await repository(base);
  for (let at = 0; at <= 1000; at += 1) await put(base, `many/${at}.mjs`, `${at}\n`);
  const read = async (mode) => (await takeSnapshot([base], { project: base, env: { ...cleanEnv(), ...GIT_ENV }, until: Date.now() + 30_000, mode })).trees;
  const before = await read('proof');
  assert.match(before[base].index, /^[0-9a-f]{64}$/);
  assert.equal(sameTrees(before, await read('drift')), true);
  git(base, 'add', 'many/1.mjs');
  assert.equal(sameTrees(before, await read('drift')), false);
});

// INVARIANT: the same for a repository inside that is a compared root of its own. What its path holds is its HEAD, which moves
// with a commit inside it: a record of the parent's index that was there before is none of the call's.
const track = (root) => { git(root, 'add', '-f', 'sub'); git(root, 'commit', '-q', '-m', 'sub'); };
const commitInside = (root) => git(join(root, 'sub'), 'commit', '-q', '--allow-empty', '-m', 'more');
const INNER = [
  // Name, what stands before, what the call does, whether the trees are the same.
  ['tracked, untouched', track, () => {}, true],
  ['never tracked, untouched', () => {}, () => {}, true],
  ['never tracked, its first staging', () => {}, (root) => git(root, 'add', 'sub'), true],
  ['never tracked, a commit inside it', () => {}, commitInside, true],
  ['tracked, a commit inside it', track, commitInside, true],
  ['staged, a commit inside it', (root) => git(root, 'add', 'sub'), commitInside, true],
  ['its HEAD moved, untouched', (root) => { track(root); commitInside(root); }, () => {}, true],
  ['its HEAD moved, another commit inside it', (root) => { track(root); commitInside(root); }, commitInside, true],
  ['its HEAD moved, staged as it stands', (root) => { track(root); commitInside(root); }, (root) => git(root, 'add', 'sub'), true],
  ['tracked, taken out of the index', track, (root) => git(root, 'rm', '-q', '--cached', 'sub'), false],
  ['its HEAD moved, taken out of the index', (root) => { track(root); commitInside(root); }, (root) => git(root, 'rm', '-q', '--cached', 'sub'), false],
  ['tracked and ignored, taken out of the index', async (root) => { track(root); await put(root, '.gitignore', 'sub\n'); }, (root) => git(root, 'rm', '-q', '--cached', 'sub'), false],
  ['tracked, another commit written', track, (root) => git(root, 'update-index', '--cacheinfo', `160000,${'1'.repeat(40)},sub`), false],
  ['never tracked, another commit written', () => {}, (root) => git(root, 'update-index', '--add', '--cacheinfo', `160000,${'1'.repeat(40)},sub`), false],
  ['staged as it stands, put back as committed', (root) => { track(root); commitInside(root); git(root, 'add', 'sub'); }, (root) => git(root, 'reset', '-q', '--', 'sub'), false],
];

const unborn = (root) => git(root, 'init', '-q', '-b', 'main', 'sub');
for (const [name, before, act, same, inner = (root) => repository(join(root, 'sub'))] of [
  ...INNER,
  ['without a commit, untouched', () => {}, () => {}, true, unborn],
  ['without a commit, its first commit', () => {}, commitInside, true, unborn],
  ['without a commit, one written for it', () => {}, (root) => git(root, 'update-index', '--add', '--cacheinfo', `160000,${'1'.repeat(40)},sub`), false, unborn],
]) {
  test(`the index around a compared repository inside, ${name}: ${same ? 'no' : 'a'} change`, async (t) => {
    const base = await realpath(await mkdtemp(join(tmpdir(), 'reviewer-inner-')));
    t.after(() => rm(base, { recursive: true, force: true }));
    await repository(base);
    await mkdir(join(base, 'sub'));
    await inner(base);
    await before(base);
    const read = async (mode) => {
      const snapshot = await takeSnapshot([base, join(base, 'sub')], { project: base, env: { ...cleanEnv(), ...GIT_ENV }, until: Date.now() + 30_000, mode });
      assert.ok(snapshot, `setup: a ${mode} snapshot`);
      return snapshot.trees;
    };
    const proof = await read('proof');
    assert.deepEqual(await read('drift'), proof, 'the two modes give the same');
    await act(base);
    for (const mode of ['drift', 'proof']) assert.equal(sameTrees(proof, await read(mode)), same, mode);
  });
}

test('the index of a snapshot: a kept value without `links`, or with another shape there, holds none', () => {
  const [files, mark] = ['a'.repeat(64), 'b'.repeat(24)];
  const tree = (index, links) => ({ '/p': { files, index, ...(links === undefined ? {} : { links }) } });
  assert.equal(sameTrees(tree([], [mark]), tree([mark], [mark])), true);
  for (const links of [undefined, null, 1, mark, {}, ['c'.repeat(24)]]) assert.equal(sameTrees(tree([], links), tree([mark], [mark])), false, JSON.stringify(links));
});

// ------------------------------------------------------------------ which calls are asked
test('reviewer check: only a shell call with no write known to be in the project is asked', () => {
  const facts = (command, extra = {}, input = {}) => normalizePayload({
    hook_event_name: 'PreToolUse', session_id: 's', cwd: '/Users/x/proj', tool_name: 'Bash', tool_input: { command, ...input }, tool_use_id: 'x', agent_id: 'r1', agent_type: 'llm-orchestrator:code-reviewer', ...extra,
  }, { project: '/Users/x/proj', root: '/Users/x/proj', home: '/Users/x', env: {} });
  for (const command of [COMPUTED, COMPUTED_HERE, VARIABLE, REMOVED, 'sed -i s/a/b/ src/$F', `echo $((3 & 1)); ${REMOVED}`, `echo 'a & b'; ${REMOVED}`, `cat <<'EOF'\na & b\nEOF\n${REMOVED}`, `${REMOVED} |& cat`, `${REMOVED} >&2`]) {
    const event = facts(command);
    assert.equal(event.reviewerChange, true, `setup: ${command} is marked`);
    assert.equal(event.reviewerUnplaced, true, command);
  }
  for (const command of ['echo x > src/a.mjs', `sed -i s/a/b/ src/a.mjs; ${REMOVED}`, `{rm,src/a.mjs}; ${REMOVED}`, `${REMOVED}; ${'#'.repeat(200_000)}`]) assert.notEqual(facts(command).reviewerUnplaced, true, command.slice(0, 80));
  assert.notEqual(facts(REMOVED, {}, { run_in_background: true }).reviewerUnplaced, true);
  assert.notEqual(facts('npm test').reviewerUnplaced, true, 'a call that is no change has nothing to take back');
});

// The shared validator follows no `$ref`: the one shape that `pending.trees` and `reviewer_trees` name is put in its place.
const runSchema = ($defs) => JSON.parse(JSON.stringify($defs.run), (key, value) => (value?.$ref === '#/$defs/tree' ? $defs.tree : value));

test('schema: the slot a reviewer\'s unread call keeps validates against the flow-ledger schema', async (t) => {
  const { $defs } = JSON.parse(await readFile(new URL('../schemas/flow-ledger.schema.json', import.meta.url), 'utf8'));
  const { s, agent } = await reviewing(t);
  await s.begin(COMPUTED, agent);
  const run = await s.run();
  for (const key of ['reviewer', 'check', 'authors', 'mark']) assert.ok(Object.hasOwn(run.pending, key), `the slot holds \`${key}\``);
  const schema = runSchema($defs);
  assert.deepEqual(validate(schema, run), []);
  for (const bad of [{ reviewer: agent.agent_id }, { check: 'yes' }, { authors: ['x'] }, { mark: 1 }, { trees: { x: 'x' } }]) {
    assert.notDeepEqual(validate(schema, { ...run, pending: { ...run.pending, ...bad } }), [], JSON.stringify(bad));
  }
});

test('schema: what is kept for a reviewer\'s stop validates against the flow-ledger schema', async (t) => {
  const { $defs } = JSON.parse(await readFile(new URL('../schemas/flow-ledger.schema.json', import.meta.url), 'utf8'));
  const schema = runSchema($defs);
  const { s, agent } = await reviewing(t);
  await s.sh(COMPUTED, agent);
  const run = await s.run();
  const [[reviewer, trees]] = Object.entries(run.reviewer_trees ?? {});
  assert.deepEqual(Object.keys(trees), [s.project]);
  assert.deepEqual(validate(schema, run), []);
  const { files } = trees[s.project];
  assert.deepEqual(validate(schema, { ...run, reviewer_trees: { [reviewer]: { [s.project]: { ...trees[s.project], links: ['a'.repeat(24)] } } } }), [], 'the records of a repository inside');
  for (const bad of [{ [reviewer]: { [s.project]: 'x' } }, { [reviewer]: { [s.project]: files } }, { [reviewer]: null }, { [reviewer]: { [s.project]: { files } } }, { [reviewer]: { [s.project]: { files, index: ['x'] } } }, { [reviewer]: { [s.project]: { files, index: 'x' } } }, { [reviewer]: { [s.project]: { files, index: [], more: 1 } } }, { [reviewer]: { [s.project]: { files, index: [], links: ['x'] } } }, { [reviewer]: { [s.project]: { files, index: [], links: 'a'.repeat(64) } } }]) assert.notDeepEqual(validate(schema, { ...run, reviewer_trees: bad }), [], JSON.stringify(bad));
  await s.stopReviewer(agent);
  assert.deepEqual(validate(schema, await s.run()), [], 'the files the reviewer left hold no index');
});
