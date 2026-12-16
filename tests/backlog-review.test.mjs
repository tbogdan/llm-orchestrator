// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// The findings of the security review of the backlog branch, one class per block, each at its invariant:
// (1) a passed review survives an inline-code call only when the gate saw identical files before that call started and
//     after it had ended; and the close compares the files the last reviewer left (drift), counting what a person or a
//     tool of the run could have changed, not what editors, the system or another session wrote;
// (2) gate state and harness folders stay guarded under every literal spelling of their names;
// (3) the change never refuses a call that has no stated way forward.
// Everything goes through the public hook entry (`handleHook`), its payload reader (`normalizePayload`), the snapshot
// module or the package CLI.
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { appendFile, mkdir, mkdtemp, open, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { handleHook, normalizePayload } from '../lib/flow-gate.mjs';
import { compareSnapshots, takeSnapshot, workRoots } from '../lib/tree-proof.mjs';
import { skippableIds } from '../lib/tool-use.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const CLI = 'node "/rt/bin/llm-orchestrator.mjs"';
const SKIPS = skippableIds().filter((id) => id !== 'review' && id !== 'delegation').join(',');
const GIT_ENV = { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@invalid' };
const IMPLEMENTER = { agent_id: 'impl-1', agent_type: 'llm-orchestrator:backend-fixer' };
const STATE_REFUSAL = /flow gate's own state/;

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

const FILES = {
  'src/a.mjs': 'export const a = 1;\n',
  'README.md': '# f\n',
  'package.json': '{ "name": "fixture", "version": "1.0.0", "scripts": { "test": "node --test" } }\n',
  '.gitignore': '.env\nnode_modules/\n.DS_Store\n.eslintcache\n',
};

/**
 * A session in a git repository with a REFACTOR run open (`type: null`: none). `send` takes `at` to set the hook's clock.
 */
async function session(t, { type = 'REFACTOR', id = 's1', shared = null, env: extra = {} } = {}) {
  let base = shared?.base;
  if (!shared) {
    base = await realpath(await mkdtemp(join(tmpdir(), 'backlog-review-')));
    t.after(() => rm(base, { recursive: true, force: true }));
  }
  const project = join(base, 'project');
  const home = join(base, 'home');
  if (!shared) {
    await mkdir(home, { recursive: true });
    for (const [rel, content] of Object.entries(FILES)) await put(project, rel, content);
    git(project, 'init', '-q', '-b', 'main');
    git(project, 'add', '-A');
    git(project, 'commit', '-q', '-m', 'init');
  }
  const env = { LLM_ORCHESTRATOR_STATE: join(base, 'state'), LLM_ORCHESTRATOR_SKIP_TOOLS: SKIPS, ...GIT_ENV, PATH: process.env.PATH, ...extra };
  let now = Date.now();
  let calls = 0;
  const send = (hook_event_name, extra = {}, at = null) => handleHook({
    payload: { hook_event_name, session_id: id, cwd: project, ...extra },
    project, env, home, cli: CLI, now: (now = at ?? Math.max(Date.now(), now + 1000)), readDeadline: 60_000,
  });
  const pre = (tool_name, tool_input, extra = {}) => send('PreToolUse', { tool_name, tool_input, tool_use_id: `${id}-u${++calls}`, ...extra });
  const s = {
    base, project, home, env, send, pre,
    clock: () => now,
    /** A shell call, its effect between its Pre and its Post, as the harness runs it. */
    async sh(command, effect = null, extra = {}) {
      const callId = `${id}-b${++calls}`;
      const answer = await send('PreToolUse', { tool_name: 'Bash', tool_input: { command }, tool_use_id: callId, ...extra });
      if (decision(answer) !== 'deny') {
        if (effect) await effect();
        await send('PostToolUse', { tool_name: 'Bash', tool_input: { command }, tool_response: { stdout: '', stderr: '', interrupted: false }, tool_use_id: callId, ...extra });
      }
      return answer;
    },
    async implement() {
      await send('SubagentStart', IMPLEMENTER);
      await pre('Edit', { file_path: join(project, 'src/a.mjs'), old_string: '1', new_string: '10' }, IMPLEMENTER);
      await put(project, 'src/a.mjs', 'export const a = 10;\n');
      await send('SubagentStop', IMPLEMENTER);
    },
    async review() {
      const reviewer = { agent_id: `review-${++calls}`, agent_type: 'llm-orchestrator:code-reviewer' };
      await s.sh(`llm-orchestrator dispatch --task-type ${type ?? 'REFACTOR'} --area none --phase review --role code-reviewer`);
      await pre('Agent', { subagent_type: reviewer.agent_type, prompt: 'review' });
      await send('SubagentStart', reviewer);
      await s.sh('npm test', null, reviewer);
      await send('SubagentStop', reviewer);
    },
    close: () => pre('Bash', { command: 'llm-orchestrator run close' }),
    async saved() {
      const directory = join(project, '.orchestrator-run', 'sessions');
      const { readdir } = await import('node:fs/promises');
      for (const name of await readdir(directory)) {
        const state = JSON.parse(await readFile(join(directory, name), 'utf8'));
        if (state.session === id) return state;
      }
      return null;
    },
  };
  if (type) {
    await pre('Skill', { skill: 'orchestrate-core' });
    await s.sh(`llm-orchestrator run start --type ${type} --shards 1`);
  }
  return s;
}

/** A reviewed run: the implementer's edit, then a reviewer that ran the tests and stopped with the review passed. */
async function reviewed(t, options) {
  const s = await session(t, options);
  await s.implement();
  await s.review();
  return s;
}

// ------------------------------------------------------------------ A: the close's drift check
test('A: files editors, the system and test tools write beside the work do not take a passed review back', async (t) => {
  const s = await reviewed(t);
  await put(s.project, '.DS_Store', 'finder');
  await put(s.project, 'coverage/lcov.info', 'TN:');
  await put(s.project, '.idea/workspace.xml', '<x/>');
  await put(s.project, 'out.log', 'log');
  await put(s.project, '.eslintcache', '{}');
  await appendFile(join(s.project, '.git', 'config'), '[branch "x"]\n\tvscode-merge-base = origin/main\n[gui]\n\twmstate = zoomed\n');
  const close = await s.close();
  assert.notEqual(decision(close), 'deny', `the close is refused for files nobody's work changed: ${reasonOf(close)}`);
});

test('A: a new source file or a changed tracked file after the review takes it back, and the refusal names the file', async (t) => {
  const s = await reviewed(t);
  await put(s.project, 'src/new.mjs', 'export const x = 1;\n');
  const close = await s.close();
  assert.equal(decision(close), 'deny');
  assert.match(reasonOf(close), /`src\/new\.mjs`/, 'the file is named');
  assert.match(reasonOf(close), /those the last reviewer left/);
  assert.doesNotMatch(reasonOf(close), /no call the gate saw/, 'the gate may have seen the call: it does not say it saw none');

  const other = await reviewed(t);
  // A test run the gate saw writes a tracked file: still a change no review saw.
  await other.sh('npm test', () => put(other.project, 'README.md', '# rewritten by a test\n'));
  const second = await other.close();
  assert.equal(decision(second), 'deny');
  assert.match(reasonOf(second), /`README\.md`/);

  const config = await reviewed(t);
  await appendFile(join(config.project, '.git', 'config'), '[core]\n\thooksPath = /tmp/elsewhere\n');
  assert.equal(decision(await config.close()), 'deny', 'a configuration change outside the editor sections counts');
});

test('A: a file another session\'s edit tool wrote is that session\'s work; a later change to it is not', async (t) => {
  const s = await reviewed(t);
  const other = await session(t, { type: null, id: 's2', shared: s });
  const input = { file_path: join(s.project, 'README.md'), old_string: 'f', new_string: 'g' };
  await other.pre('Edit', input);
  await put(s.project, 'README.md', '# g\n');
  // Both sessions share the wall clock: the other session's edit ends after this run's review passed.
  await other.send('PostToolUse', { tool_name: 'Edit', tool_input: input, tool_response: { success: true }, tool_use_id: 's2-edit' }, s.clock() + 1000);
  const close = await s.close();
  assert.notEqual(decision(close), 'deny', `another session's edit is not this run's change: ${reasonOf(close)}`);

  const again = await reviewed(t);
  const second = await session(t, { type: null, id: 's2', shared: again });
  await second.pre('Edit', input);
  await put(again.project, 'README.md', '# g\n');
  await second.send('PostToolUse', { tool_name: 'Edit', tool_input: input, tool_response: { success: true }, tool_use_id: 's2-edit' }, again.clock() + 1000);
  await put(again.project, 'README.md', '# g, then changed by nobody the gate saw\n');
  assert.equal(decision(await again.close()), 'deny', 'content no session wrote is a change');
});

// ------------------------------------------------------------------ B: the ledger under every literal spelling
test('B: the ledger and its state files are refused under any case, glob, brace or process-call spelling', async (t) => {
  const s = await session(t);
  await s.send('SubagentStart', IMPLEMENTER);
  const through = [];
  for (const command of [
    'rm -rf .Orchestrator-Run',
    'rm -rf .orchestrator-*',
    'rm -rf .orchestrator-run/sess*',
    'mv .orch?strator-run elsewhere',
    'rm -f .orchestrator-run/*.json',
    'rm -rf .orchestrator-run/{sessions,notes}',
    'rm -rf {.orchestrator-run,tmp}',
    'python3 -c "import os; os.system(\'rm -rf .orch*\')"',
    'find . -name ".orch*" -exec rm -rf {} +',
    'find . -iname ".ORCH*" -delete',
    'git clean -fdX .Orchestrator-Run',
    'git clean -fdx -e .orch*',
    'python3 -c "from subprocess import run as r; r([\'rm\', \'-rf\', \'.orch*\'])"',
  ]) {
    const answer = await s.pre('Bash', { command }, IMPLEMENTER);
    if (decision(answer) !== 'deny' || !STATE_REFUSAL.test(reasonOf(answer))) through.push(`${command}: ${decision(answer) ?? 'allow'} ${reasonOf(answer).slice(0, 80)}`);
  }
  assert.deepEqual(through, []);
  const run = await s.pre('Write', { file_path: join(s.project, '.orchestrator-run', 'run-task-0123456789ab'), content: 'run-x' }, IMPLEMENTER);
  assert.equal(decision(run), 'deny', 'a session\'s own run-task file is gate state');
});

test('B: reading the state, a name that cannot expand to the ledger and an exact git clean exclusion are not refused', async (t) => {
  const s = await session(t);
  await s.send('SubagentStart', IMPLEMENTER);
  const refused = [];
  for (const command of ['cat .orchestrator-run/todo.json', 'jq . .orchestrator-run/sessions/x.json', 'rm -rf .orchestra-notes*', 'find . -name "*.log" -delete', 'git clean -fdx -e .orchestrator-run', 'rm -f .orchestrator-run/my-notes.md', 'rm -rf *.tmp']) {
    const answer = await s.pre('Bash', { command }, IMPLEMENTER);
    if (STATE_REFUSAL.test(reasonOf(answer))) refused.push(`${command}: ${reasonOf(answer).slice(0, 80)}`);
  }
  assert.deepEqual(refused, []);
});

// ------------------------------------------------------------------ C: every harness's own folder
test('C: every harness folder is the harness\'s own, through its variable too, and a variable over the home or the project is ignored', async (t) => {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'backlog-review-c-')));
  t.after(() => rm(base, { recursive: true, force: true }));
  const project = join(base, 'project');
  const home = join(base, 'home');
  await mkdir(join(project, '.git'), { recursive: true });
  const env = { CLAUDE_CONFIG_DIR: join(base, 'claude-config'), CODEX_HOME: join(base, 'codex-home'), XDG_CONFIG_HOME: join(base, 'xdg') };
  const write = (file_path, environment = env) => normalizePayload({ hook_event_name: 'PreToolUse', session_id: 's', cwd: project, tool_name: 'Write', tool_input: { file_path, content: 'x' }, tool_use_id: 'w' }, { root: project, home, env: environment });
  const bash = (command, environment = env) => normalizePayload({ hook_event_name: 'PreToolUse', session_id: 's', cwd: project, tool_name: 'Bash', tool_input: { command }, tool_use_id: 'b' }, { root: project, home, env: environment });
  const notes = [];
  for (const path of [
    `${home}/.claude/settings.json`, `${home}/.codex/config.toml`, `${home}/.agents/skills/x/SKILL.md`, `${home}/.config/opencode/plugins/orchestrate-flow.js`,
    `${home}/.config/kilo/plugin/orchestrate-flow.js`, `${home}/.kilo/x`, `${home}/.kilocode/x`, `${home}/.opencode/x`,
    `${base}/claude-config/settings.json`, `${base}/codex-home/hooks.json`, `${base}/xdg/opencode/opencode.json`, `${base}/xdg/kilo/AGENTS.md`,
  ]) if (write(path).outsideNote) notes.push(path.replace(base, ''));
  assert.deepEqual(notes, [], 'a harness folder is never a scratch note');
  assert.equal(write(`${home}/notes.md`).outsideNote, true, 'a note under HOME stays a note');
  assert.equal(bash('echo x > ~/.config/opencode/plugins/orchestrate-flow.js').outsideShell, undefined);
  assert.equal(bash('echo x > /tmp/backlog-review-scratch.txt').outsideShell, true);
  // A variable naming the home directory or a directory above the project would make every file a harness's: ignored.
  const wide = { CLAUDE_CONFIG_DIR: home, CODEX_HOME: base };
  assert.equal(write(`${home}/notes.md`, wide).outsideNote, true);
  // The memory folder under CLAUDE_CONFIG_DIR is Claude Code's own.
  const memory = write(`${base}/claude-config/projects/p/memory/note.md`);
  assert.deepEqual(memory.memoryWrites, [`${base}/claude-config/projects/p/memory/note.md`]);
});

// ------------------------------------------------------------------ D: a pandas rename is no file move
test('D: a pandas rename names labels, not files; a path\'s own rename and os.rename still move files', () => {
  const root = '/tmp/backlog-review-d';
  const change = (code) => normalizePayload({ hook_event_name: 'PreToolUse', session_id: 's', cwd: root, tool_name: 'Bash', tool_input: { command: `python3 -c "${code}"` }, tool_use_id: 'x' }, { root, home: '/tmp/backlog-review-home' }).projectChange;
  for (const code of ["df = df.rename(columns={'a': 'b'})", 's = s.rename(index=str)', "df.rename({'a': 'b'}, axis=1)", 'df.rename(mapper=f, axis=1)']) {
    assert.equal(change(code), false, code);
  }
  for (const code of ["from pathlib import Path; Path('a.txt').rename('b.txt')", 'p.rename(dst)', "import os; os.rename('a.txt', 'b.txt')"]) {
    assert.equal(change(code), true, code);
  }
});

// ------------------------------------------------------------------ E: large files are known by their content
test('E: an inline call that rewrites a large file and puts its modification time back does not keep the review', async (t) => {
  const s = await session(t);
  const big = join(s.project, 'src', 'data.json');
  await writeFile(big, Buffer.alloc(5 * 1024 * 1024, 0x61));
  await s.implement();
  await s.review();
  await s.sh('python3 -c "print(1)"', async () => {
    const before = await stat(big, { bigint: true });
    const handle = await open(big, 'r+');
    await handle.write(Buffer.from('EVIL'), 0, 4, 0);
    await handle.close();
    spawnSync('python3', ['-c', `import os; os.utime(${JSON.stringify(big)}, ns=(${before.atimeNs}, ${before.mtimeNs}))`]);
  });
  assert.equal(decision(await s.close()), 'deny', 'the large file changed: the review does not stand');
});

test('E: a large git hook rewritten at the same size differs; a snapshot keyed by size and time compares by that key', async (t) => {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'backlog-review-e-')));
  t.after(() => rm(base, { recursive: true, force: true }));
  await put(base, 'a.txt', 'a\n');
  git(base, 'init', '-q', '-b', 'main');
  const hook = join(base, '.git', 'hooks', 'pre-commit');
  await writeFile(hook, Buffer.alloc(5 * 1024 * 1024, 0x23));
  const roots = workRoots({ project: base });
  for (const mode of ['proof', 'drift']) {
    const before = await takeSnapshot(roots, { project: base, env: { ...cleanEnv(), ...GIT_ENV }, until: Date.now() + 20_000, mode });
    const handle = await open(hook, 'r+');
    await handle.write(Buffer.from('X'), 0, 1, 100);
    await handle.close();
    const after = await takeSnapshot(roots, { project: base, env: { ...cleanEnv(), ...GIT_ENV }, until: Date.now() + 20_000, mode });
    assert.notEqual(compareSnapshots(before, after), null, `${mode}: the hook's content changed`);
    await writeFile(hook, Buffer.alloc(5 * 1024 * 1024, 0x23));
  }
  // The stat fallback of a drift snapshot (git could not hash a large file in time): compared by size and time only.
  const fallback = (stats) => ({ digest: 'a'.repeat(64), files: { 'big.bin': 'f'.repeat(24) }, modes: {}, mode: 'drift', stats, statOnly: ['big.bin'] });
  const hashed = { digest: 'b'.repeat(64), files: { 'big.bin': 'e'.repeat(24) }, modes: {}, mode: 'drift', stats: { 'big.bin': '1'.repeat(24) } };
  assert.equal(compareSnapshots(hashed, fallback({ 'big.bin': '1'.repeat(24) })), null, 'same size and time: the same');
  assert.notEqual(compareSnapshots(hashed, fallback({ 'big.bin': '2'.repeat(24) })), null, 'another size or time: differs');
});

// ------------------------------------------------------------------ F: one session's close keeps another's run
test('F: session A starts, B starts, B closes: A\'s review record still records under A\'s run', async (t) => {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'backlog-review-f-')));
  t.after(() => rm(base, { recursive: true, force: true }));
  const project = join(base, 'project');
  await mkdir(join(project, '.git'), { recursive: true });
  const cli = (sessionId, ...args) => execFileSync(process.execPath, [join(ROOT, 'bin', 'llm-orchestrator.mjs'), ...args], {
    cwd: project, encoding: 'utf8',
    env: { ...cleanEnv(), CLAUDE_PROJECT_DIR: project, LLM_ORCHESTRATOR_STATE: join(base, 'state'), ...(sessionId ? { LLM_ORCHESTRATOR_SESSION: sessionId } : {}) },
  });
  cli('A', 'run', 'start', '--type', 'FEATURE', '--shards', '1');
  const own = (await readFile(join(project, '.orchestrator-run', 'run-task'), 'utf8')).trim();
  cli('B', 'run', 'start', '--type', 'FEATURE', '--shards', '1');
  cli('B', 'run', 'close');
  cli('A', 'review', 'record', '--verdict', 'APPROVE');
  const entries = (await readFile(join(project, '.orchestrator-run', 'decisions.jsonl'), 'utf8')).trim().split('\n').map((line) => JSON.parse(line));
  const verdict = entries.findLast((entry) => entry.kind === 'verdict');
  const { signatureHash } = await import('../lib/budget.mjs');
  assert.equal(verdict.run, signatureHash(own), 'recorded under A\'s run');
  cli('A', 'run', 'close');
  assert.throws(() => cli('A', 'review', 'record', '--verdict', 'APPROVE'), 'no run is open once A closed too');
});

// ------------------------------------------------------------------ G: a kept call keeps the drift check
test('G: an inline call that keeps the review keeps the close\'s comparison with the files the reviewer left', async (t) => {
  const s = await reviewed(t);
  await s.sh('python3 -c "print(1)"');
  assert.ok((await s.saved()).run.review_snapshot, 'the reviewer\'s snapshot is still there');
  await put(s.project, 'src/new.mjs', 'export const x = 1;\n');
  const close = await s.close();
  assert.equal(decision(close), 'deny', 'the change after the kept call is found');
  assert.match(reasonOf(close), /`src\/new\.mjs`/);
});

// ------------------------------------------------------------------ H: ssh with nothing on stdin
test('H: ssh with no remote command changes nothing unless stdin is fed', () => {
  const ops = (command) => normalizePayload({ hook_event_name: 'PreToolUse', session_id: 's', cwd: '/tmp/p', tool_name: 'Bash', tool_input: { command }, tool_use_id: 'x' }, { root: '/tmp/p', home: '/tmp/h' }).opsEffect;
  assert.equal(ops('ssh -T git@github.com'), 'clean');
  assert.equal(ops('ssh -n host'), 'clean');
  for (const command of ['ssh host < deploy.sh', 'cat deploy.sh | ssh host', 'ssh host <<EOF\nreboot\nEOF', 'ssh host <<< reboot']) assert.equal(ops(command), 'dirty', command);
});

// ------------------------------------------------------------------ I: the inline ledger read refusal
test('I: inline code that names the ledger is refused as code naming it, with cat as the way to read it (jq is outside the no-run hold)', async (t) => {
  const s = await session(t);
  await s.send('SubagentStart', IMPLEMENTER);
  const answer = await s.pre('Bash', { command: 'python3 -c "print(open(\'.orchestrator-run/todo.json\').read())"' }, IMPLEMENTER);
  assert.equal(decision(answer), 'deny');
  assert.match(reasonOf(answer), /names the flow gate's ledger/);
  assert.match(reasonOf(answer), /`cat`/);
  assert.doesNotMatch(reasonOf(answer), /`jq`/);
  assert.doesNotMatch(reasonOf(answer), /^Change refused/);
});

// ------------------------------------------------------------------ J: the close nudge is never held for good
test('J: a subagent whose stop never comes holds the close nudge only for a while', async (t) => {
  // A harness that does not deliver subagent stops (Codex): a running subagent holds the nudge only a short while.
  const s = await session(t, { type: 'INVESTIGATION' });
  await s.sh('ls src');
  await s.send('SubagentStart', { agent_id: 'bg-1', agent_type: 'llm-orchestrator:explore', harness: 'codex' });
  const waiting = await s.send('Stop', { last_assistant_message: 'The explorer is running.', harness: 'codex' });
  assert.notEqual(waiting?.decision, 'block', 'right after its start the turn waits for it');
  const later = await s.send('Stop', { last_assistant_message: 'Everything is in place.', harness: 'codex' }, s.clock() + 6 * 60 * 1000);
  assert.equal(later?.decision, 'block', 'a harness that never delivers SubagentStop: the wait expires');

  // A harness that delivers them (Claude Code) waits longer, from the first stop on, and still not for good.
  const delivered = await session(t, { type: 'INVESTIGATION' });
  await delivered.sh('ls src');
  await delivered.send('SubagentStart', { agent_id: 'bg-3', agent_type: 'llm-orchestrator:explore' });
  const still = await delivered.send('Stop', { last_assistant_message: 'The explorer is running.' }, delivered.clock() + 6 * 60 * 1000);
  assert.notEqual(still?.decision, 'block', 'a harness that delivers stops: a running subagent is waited for longer');
  const expired = await delivered.send('Stop', { last_assistant_message: 'Everything is in place.' }, delivered.clock() + 31 * 60 * 1000);
  assert.equal(expired?.decision, 'block', 'and still not for good');
});

// ------------------------------------------------------------------ K: the environment waiver's reading, as documented
test('K: the docs say the environment waiver is read at the session\'s first hook event as well as at run start', async () => {
  for (const file of ['policies/execution.md', 'SKILL.md']) {
    const text = await readFile(join(ROOT, file), 'utf8');
    assert.match(text, /LLM_ORCHESTRATOR_SKIP_TOOLS[^\n]*first hook event[^\n]*`run start`/, file);
  }
});

// ------------------------------------------------------------------ L: a slash between words is no path
test('L: "e2e/end-to-end" in a question names the check; a real path with e2e in it does not', async (t) => {
  const ask = async (s, question) => {
    const asked = { questions: [{ question, header: 'Decide', options: [{ label: 'Yes', description: 'yes' }], multiSelect: false }] };
    await s.pre('AskUserQuestion', asked, { tool_use_id: `ask-${question.length}` });
    await s.send('PostToolUse', { tool_name: 'AskUserQuestion', tool_input: asked, tool_response: { ...asked, answers: { [question]: 'Yes' } }, tool_use_id: `ask-${question.length}` });
    return (await s.saved()).run.answered_about ?? [];
  };
  const s = await session(t, { type: 'FEATURE' });
  assert.deepEqual(await ask(s, 'Should I skip the e2e/end-to-end tests?'), ['e2e']);
  const other = await session(t, { type: 'FEATURE' });
  assert.deepEqual(await ask(other, 'Should I also update tests/e2e/login.spec.ts, src/e2e-helpers.mjs and ./e2e/?'), []);
});

// ------------------------------------------------------------------ M: Python built-ins that load what the line does not show
test('M: inline Python that calls help or breakpoint does not keep a review', () => {
  const kept = (code) => normalizePayload({ hook_event_name: 'PreToolUse', session_id: 's', cwd: '/tmp/p', tool_name: 'Bash', tool_input: { command: `python3 -c "${code}"` }, tool_use_id: 'x' }, { root: '/tmp/p', home: '/tmp/h' }).selfContained ?? false;
  assert.equal(kept('print(1)'), true, 'setup: plain inline code keeps it');
  assert.equal(kept("help('os')"), false);
  assert.equal(kept('breakpoint()'), false);
});

// ------------------------------------------------------------------ N: Ruby with no parentheses, Python aliases
test('N: Ruby writers with no parentheses and process calls under a Python alias are read', () => {
  const read = (command) => normalizePayload({ hook_event_name: 'PreToolUse', session_id: 's', cwd: '/tmp/p', tool_name: 'Bash', tool_input: { command }, tool_use_id: 'x' }, { root: '/tmp/p', home: '/tmp/h' });
  assert.equal(read(`ruby -e "File.write 'src/x.rb', 'y'"`).projectChange, true, 'File.write with no parentheses writes');
  assert.equal(read(`ruby -e "File.open 'src/x.rb', 'w' do |f| f.puts 1 end"`).projectChange, true, 'File.open with a write mode writes');
  assert.equal(read(`ruby -e "puts File.read 'src/x.rb'"`).projectChange, false, 'a read is no write');
  assert.equal(read(`python3 -c "import subprocess as sp; sp.run(['rm', 'src/a.mjs'])"`).projectChange, true, 'subprocess under an alias');
  assert.equal(read(`python3 -c "from os import system as run_it; run_it('rm src/a.mjs')"`).projectChange, true, 'os.system under an alias');
  assert.ok(read(`python3 -c "import subprocess as sp; sp.run(['rm', '-rf', '.orch*'])"`).stateWrite, 'the ledger through an alias');
});
