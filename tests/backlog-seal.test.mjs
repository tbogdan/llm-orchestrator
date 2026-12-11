// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
/**
 * The gate's own state under its seal (A), and the static reading of what may reach it (B: nested shells, xargs, find
 * -exec, ssh, ANSI-C quoting, brace sequences, every verb that removes or writes over a file; C: `find`; J: a brace-expanded
 * command word), with the side items of the same backlog: D harness files, E ssh options, F the writes log, G the drift's
 * exact junk list, H a slash between words in a question, I the subagent wait per harness, K a `.*` inside inline code, L
 * the refusals' fixes. Every hook goes through `handleHook` or `normalizePayload`, with an isolated state root.
 */
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile, chmod } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { handleHook, harnessFolders, normalizePayload, selfContained } from '../lib/flow-gate.mjs';
import { loadSealed, saveSealed, sealPathFor } from '../lib/session-seal.mjs';
import { configWithoutNoise, junk } from '../lib/tree-proof.mjs';
import { skippableIds } from '../lib/tool-use.mjs';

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

async function scratch(t, prefix) {
  const base = await realpath(await mkdtemp(join(tmpdir(), prefix)));
  t.after(() => rm(base, { recursive: true, force: true }));
  return base;
}

/** A session in a git repository with a run of `type` open (null: none), on an isolated state root. */
async function session(t, { type = 'REFACTOR', id = 's1', shared = null, state = null } = {}) {
  const base = shared?.base ?? await scratch(t, 'backlog-seal-');
  const project = join(base, 'project');
  const home = join(base, 'home');
  if (!shared) {
    await mkdir(home, { recursive: true });
    await put(project, 'src/a.mjs', 'export const a = 1;\n');
    await put(project, 'package.json', '{ "name": "fixture", "version": "1.0.0", "scripts": { "test": "node --test" } }\n');
    git(project, 'init', '-q', '-b', 'main');
    git(project, 'add', '-A');
    git(project, 'commit', '-q', '-m', 'init');
  }
  const env = { LLM_ORCHESTRATOR_STATE: state ?? join(base, 'state'), LLM_ORCHESTRATOR_SKIP_TOOLS: SKIPS, ...GIT_ENV, PATH: process.env.PATH };
  let now = Date.now();
  let calls = 0;
  const send = (hook_event_name, extra = {}) => handleHook({
    payload: { hook_event_name, session_id: id, cwd: project, ...extra },
    project, env, home, cli: CLI, now: (now = Math.max(Date.now(), now + 1000)), readDeadline: 60_000,
  });
  const pre = (tool_name, tool_input, extra = {}) => send('PreToolUse', { tool_name, tool_input, tool_use_id: `${id}-u${++calls}`, ...extra });
  const s = {
    base, project, home, env, send, pre,
    file: join(project, '.orchestrator-run', 'sessions', `${id}.json`),
    async sh(command, extra = {}) {
      const callId = `${id}-b${++calls}`;
      const answer = await send('PreToolUse', { tool_name: 'Bash', tool_input: { command }, tool_use_id: callId, ...extra });
      if (decision(answer) !== 'deny') await send('PostToolUse', { tool_name: 'Bash', tool_input: { command }, tool_response: { stdout: '', stderr: '', interrupted: false }, tool_use_id: callId, ...extra });
      return answer;
    },
    async implement() {
      await send('SubagentStart', IMPLEMENTER);
      await pre('Edit', { file_path: join(project, 'src/a.mjs'), old_string: '1', new_string: '10' }, IMPLEMENTER);
      await put(project, 'src/a.mjs', `export const a = ${++calls};\n`);
      await send('SubagentStop', IMPLEMENTER);
    },
    async review() {
      const reviewer = { agent_id: `review-${++calls}`, agent_type: 'llm-orchestrator:code-reviewer' };
      await s.sh(`llm-orchestrator dispatch --task-type ${type ?? 'REFACTOR'} --area none --phase review --role code-reviewer`);
      await pre('Agent', { subagent_type: reviewer.agent_type, prompt: 'review' });
      await send('SubagentStart', reviewer);
      await s.sh('npm test', reviewer);
      await send('SubagentStop', reviewer);
    },
    close: () => pre('Bash', { command: 'llm-orchestrator run close' }),
    saved: async () => JSON.parse(await readFile(s.file, 'utf8')),
  };
  if (type) {
    await pre('Skill', { skill: 'orchestrate-core' });
    await s.sh(`llm-orchestrator run start --type ${type} --shards 1`);
  }
  return s;
}

const reviewedSession = async (t, options) => {
  const s = await session(t, options);
  await s.implement();
  await s.review();
  return s;
};

// ------------------------------------------------------------------ A: the seal never fires on ordinary work
test('A: a session with no seal yet (an upgrade, a test writing state first) is adopted, not refused', async (t) => {
  const s = await reviewedSession(t);
  const sealPath = await sealPathFor({ env: s.env, home: s.home, project: s.project, path: s.file });
  assert.equal(existsSync(sealPath), true, 'the gate seals what it writes');
  // An older install wrote this state and kept no seal: the gate takes it as it is.
  await rm(sealPath);
  const close = await s.close();
  assert.notEqual(decision(close), 'deny', `a state with no seal is adopted: ${reasonOf(close)}`);
  assert.equal((await s.saved()).run?.tampered, undefined);
});

test('A: the state root that cannot be written leaves the session unsealed and the gate working (fail open)', async (t) => {
  const base = await scratch(t, 'backlog-seal-ro-');
  const state = join(base, 'state-ro');
  await mkdir(state, { recursive: true });
  await chmod(state, 0o500);
  t.after(() => chmod(state, 0o700).catch(() => {}));
  const s = await reviewedSession(t, { state });
  assert.equal(existsSync(join(state, 'session-seals')), false, 'no seal was written');
  assert.notEqual(decision(await s.close()), 'deny', 'no key: the review stands as the gate saw it');
});

test('A: two gate processes of the same install on one session, one after the other, never see a tamper', async (t) => {
  const s = await session(t);
  // A second process (another copy of the hook, the CLI's own writer) shares the state root and so the key and the seal.
  const twin = await session(t, { type: null, shared: s });
  await s.implement();
  await twin.send('PostToolUse', { tool_name: 'Read', tool_input: { file_path: join(s.project, 'src/a.mjs') }, tool_response: 'x', tool_use_id: 'r1' });
  await s.review();
  await Promise.all([twin.send('PreToolUse', { tool_name: 'Read', tool_input: { file_path: join(s.project, 'src/a.mjs') }, tool_use_id: 'r2' }), s.send('PreToolUse', { tool_name: 'Grep', tool_input: { pattern: 'x' }, tool_use_id: 'g1' })]);
  assert.equal((await s.saved()).run?.tampered, undefined);
  assert.notEqual(decision(await s.close()), 'deny');
});

test('A: `git clean -fd`, another project with the same session id and a fresh temp project raise nothing', async (t) => {
  const s = await reviewedSession(t);
  // The ledger keeps itself out of git (`.gitignore` with `*`): `git clean -fd` without -x leaves it.
  assert.notEqual(decision(await s.sh('git clean -fd')), 'deny', '`git clean -fd` is not refused');
  spawnSync('git', ['clean', '-fd'], { cwd: s.project, env: { ...cleanEnv(), ...GIT_ENV } });
  assert.equal(existsSync(s.file), true, 'the ledger stays');
  // The same session id in another project, on the same state root: a seal per project.
  const other = await session(t, { state: s.env.LLM_ORCHESTRATOR_STATE });
  await other.implement();
  await other.review();
  assert.equal((await other.saved()).run?.tampered, undefined);
  assert.notEqual(decision(await s.close()), 'deny');
  assert.notEqual(decision(await other.close()), 'deny');
});

test('A: the session end removes the seal before the state', async (t) => {
  const s = await session(t);
  const sealPath = await sealPathFor({ env: s.env, home: s.home, project: s.project, path: s.file });
  assert.equal(existsSync(sealPath), true);
  await s.send('SessionEnd', { reason: 'exit' });
  assert.equal(existsSync(sealPath), false, 'the seal is gone');
  assert.equal(existsSync(s.file), false, 'and the state');
});

test('A: a state an older install rewrote names the older install and the restart', async (t) => {
  const s = await reviewedSession(t);
  const forged = await s.saved();
  forged.run.note = 'written by an older gate';
  await writeFile(s.file, `${JSON.stringify(forged)}\n`);
  const close = await s.close();
  assert.equal(decision(close), 'deny');
  assert.match(reasonOf(close), /was rewritten by something other than the gate/);
  assert.match(reasonOf(close), /update it and restart the session/);
  const saved = await s.saved();
  assert.equal(saved.run.tampered.legacy, true);
  assert.equal(saved.run.note, undefined, 'the gate went on from its own copy');
});

test('A: the seal accepts only the text the gate wrote last; the one before it is refused once the write is done', async (t) => {
  const base = await scratch(t, 'backlog-seal-unit-');
  const env = { LLM_ORCHESTRATOR_STATE: join(base, 'state') };
  const path = join(base, 'p', '.orchestrator-run', 'sessions', 'x.json');
  await mkdir(dirname(path), { recursive: true });
  const options = { path, env, home: base, project: join(base, 'p'), sessionId: 'x' };
  const first = await loadSealed(options);
  assert.equal(first.tampered, null);
  await saveSealed({ path, text: '{"session":"x","run":{"reviewed":true}}\n', context: first.context });
  const second = await loadSealed(options);
  assert.equal(second.tampered, null);
  await saveSealed({ path, text: '{"session":"x","run":{"changed":true}}\n', context: second.context });
  await writeFile(path, '{"session":"x","run":{"reviewed":true}}\n');
  const replay = await loadSealed(options);
  assert.equal(replay.tampered?.how, 'rewritten', 'the older text written back is a rewrite');
  assert.deepEqual(replay.state.run, { changed: true }, 'the gate goes on from its own copy');
});

test('A: the state root is the gate\'s: file tools and shell writes into it are refused, reads are not', async (t) => {
  const s = await session(t);
  await s.send('SubagentStart', IMPLEMENTER);
  const root = s.env.LLM_ORCHESTRATOR_STATE;
  const sealFiles = await readdir(join(root, 'session-seals')).catch(() => []);
  assert.ok(sealFiles.length > 0);
  for (const [tool, input] of [['Write', { file_path: join(root, 'signal-key'), content: 'x' }], ['Edit', { file_path: join(root, 'signal-key'), old_string: 'a', new_string: 'b' }]]) {
    const answer = await s.pre(tool, input, IMPLEMENTER);
    assert.equal(decision(answer), 'deny', `${tool} into the state root`);
    assert.match(reasonOf(answer), STATE_REFUSAL);
  }
  for (const command of [`rm -rf ${root}/session-seals`, `echo x > ${root}/signal-key`, `find ${root} -delete`, `mv ${root} /tmp/elsewhere`]) {
    assert.equal(decision(await s.pre('Bash', { command }, IMPLEMENTER)), 'deny', command);
  }
  for (const command of [`cat ${root}/signal-key`, `ls ${root}/session-seals`]) {
    assert.doesNotMatch(reasonOf(await s.pre('Bash', { command }, IMPLEMENTER)), STATE_REFUSAL, command);
  }
});

// ------------------------------------------------------------------ B, C, J, L: the static reading
async function reader(t, { ignored = true } = {}) {
  const base = await scratch(t, 'backlog-seal-read-');
  const project = join(base, 'project');
  const home = join(base, 'home');
  await mkdir(join(project, '.orchestrator-run', 'sessions'), { recursive: true });
  await mkdir(join(project, '.git'), { recursive: true });
  await mkdir(home, { recursive: true });
  if (ignored) await writeFile(join(project, '.orchestrator-run', '.gitignore'), '*\n');
  await writeFile(join(project, '.orchestrator-run', 'sessions', 's.json'), '{}');
  const env = { LLM_ORCHESTRATOR_STATE: join(base, 'state') };
  const read = (command) => normalizePayload({ hook_event_name: 'PreToolUse', session_id: 's', cwd: project, tool_name: 'Bash', tool_input: { command }, tool_use_id: 'b' }, { root: project, home, env });
  return { base, project, home, env, read, refused: (command) => Boolean(read(command).stateWrite) };
}

test('B: every destructive spelling that reaches the ledger is refused, through nested shells, xargs, find -exec and ssh', async (t) => {
  const { refused } = await reader(t);
  const through = [];
  for (const command of [
    'sh -c "rm -rf .orchestrator-run"', 'bash -c \'eval "rm -rf .orchestrator-run"\'', 'zsh -c "dash -c \'ksh -c \\"rm -rf .orchestrator-run\\"\'"',
    'eval "rm -rf .orchestrator-run"', 'echo .orchestrator-run | xargs rm -rf', 'printf "%s\\n" .orchestrator-run/sessions/s.json | xargs -I{} rm {}',
    'find .orchestrator-run -exec sh -c "rm -f \\"$1\\"" _ {} \\;', "ssh -o RemoteCommand='rm -rf .orchestrator-run' localhost",
    "rm -rf $'.orchestrator-run'", "rm -rf $'\\x2eorchestrator-run'", 'rm -rf .orchestrator-run/{sessions,todo.json}', 'rmdir .orchestrator-run/sessions',
    'mv .orchestrator-run /tmp/x', 'cp /dev/null .orchestrator-run/sessions/s.json', 'rsync -a x/ .orchestrator-run/', 'ln -sf /dev/null .orchestrator-run/sessions/s.json',
    'install -m 644 x .orchestrator-run/sessions/s.json', 'truncate -s 0 .orchestrator-run/sessions/s.json', 'dd if=/dev/zero of=.orchestrator-run/sessions/s.json',
    'echo {} > .orchestrator-run/sessions/s.json', 'echo {} >> .orchestrator-run/sessions/s.json', 'echo {} | tee .orchestrator-run/sessions/s.json',
    'chmod 000 .orchestrator-run', 'chown nobody .orchestrator-run/sessions/s.json', 'chattr +i .orchestrator-run/sessions/s.json',
    'tar --remove-files -cf x.tar .orchestrator-run', 'zip -m x.zip -r .orchestrator-run', 'rsync --remove-source-files -a .orchestrator-run/ /tmp/x/',
    'rsync -a --delete empty/ .orchestrator-run/', 'git stash -a', 'git stash --all', 'git clean -fdx', 'git clean -fdX', 'git checkout -- .orchestrator-run',
    'git restore .orchestrator-run/sessions/s.json',
  ]) if (!refused(command)) through.push(command);
  assert.deepEqual(through, []);
});

test('B: `git stash -u` is refused only when the ledger is not kept out of git, and ordinary lines are not refused', async (t) => {
  const kept = await reader(t);
  assert.equal(kept.refused('git stash -u'), false, 'an ignored ledger is not stashed by -u');
  const open = await reader(t, { ignored: false });
  assert.equal(open.refused('git stash -u'), true, 'a ledger git sees is stashed by -u');
  const wrong = [];
  for (const command of ['echo {1..500}', 'sh -c "rm -rf dist"', 'eval "echo hi"', 'echo a b | xargs rm -f', 'ssh -N -L 8080:localhost:80 host', 'cp a.txt b.txt',
    'tar -cf x.tar src', 'git stash', 'git clean -fd', 'git checkout -- src/a.mjs', 'rsync -a src/ /tmp/backup/', 'cat .orchestrator-run/todo.json']) {
    if (kept.refused(command)) wrong.push(command);
  }
  assert.deepEqual(wrong, []);
});

test('B: a brace sequence past the expansion limit fails closed only when its words could name the ledger', async (t) => {
  const { refused } = await reader(t);
  assert.equal(refused('echo {1..5000}'), false);
  assert.equal(refused('rm -rf {1..5000}'), false, 'numbers never name the ledger');
  assert.equal(refused('rm -rf .orchestrator-run/{1..5000}{a..z}'), true);
  assert.equal(refused('rm -rf .{a..z}{a..z}{a..z}chestrator-run'), true, 'too many words to expand: read as a pattern');
});

test('C: find is refused when it can reach the gate\'s files, and allowed when its tests keep them out', async (t) => {
  const { refused, read } = await reader(t);
  const allowedOnes = [
    "find . -path '*/node_modules' -prune -o -name '*.ts' -exec grep -l foo {} +", "find src -path '*/__tests__/*' -exec cat {} +",
    "find . -path './dist/*' -delete", "find . -type f -regex '.*\\.pyc' -delete", "find build -name '*' -delete", "find /tmp/other -path '*/x' -exec rm {} +",
    'find . -name .orchestrator-run -prune -o -name "*.log" -delete', "find . -path ./.orchestrator-run -prune -o -name '*.tmp' -exec rm {} +",
    "find . -not -path './.orchestrator-run/*' -name '*.json' -delete",
  ];
  assert.deepEqual(allowedOnes.filter(refused), []);
  const refusedOnes = ['find . -delete', "find . -name '*.json' -delete", 'find . -mtime +7 -delete', 'find . -type f -exec rm {} +', "find . -path ./.orchestrator-run -prune -o -name '*.json' -delete", 'find . -exec sh -c "rm $0" {} \\;'];
  assert.deepEqual(refusedOnes.filter((command) => !refused(command)), []);
  // The refusal names the fix.
  const answer = await reviewedSession(t);
  const denied = await answer.pre('Bash', { command: "find . -name '*.json' -delete" });
  assert.equal(decision(denied), 'deny');
  assert.match(reasonOf(denied), /This `find` can reach the ledger: start it below the project root/);
  assert.ok(read("find . -name '*.json' -delete").stateFind);
});

test('J: a brace-expanded command word runs as the words it expands to', async (t) => {
  const { refused, read } = await reader(t);
  assert.equal(refused('{rm,-rf,.orchestrator-run}'), true);
  assert.equal(refused('{rm,-rf,.orchestrator-run/sessions}'), true);
  assert.equal(read('{rm,src/a.mjs}').projectChange, true, 'the expanded line is read: it removes a project file');
  assert.equal(read('{ls,-la}').projectChange, false, 'and a read stays a read');
  assert.equal(read('{a..z}{a..z}{a..z}{a..z} x').projectChange, true, 'a word past the expansion limit is a change');
});

test('L: a refused pattern names the exact-name fix; a refused git clean names the quoted exclusion', async (t) => {
  const s = await session(t);
  await s.send('SubagentStart', IMPLEMENTER);
  const pattern = await s.pre('Bash', { command: 'rm -f .orchestrator-run/*.md' }, IMPLEMENTER);
  assert.equal(decision(pattern), 'deny');
  assert.match(reasonOf(pattern), /name your own file by its exact name instead \(`rm \.orchestrator-run\/<your-file>\.md`\)/);
  assert.equal(decision(await s.pre('Bash', { command: 'rm -f .orchestrator-run/my-notes.md' }, IMPLEMENTER)), null, 'its own file, by name, is not refused');
  const clean = await s.pre('Bash', { command: 'git clean -fdx -e .orch*' }, IMPLEMENTER);
  assert.equal(decision(clean), 'deny');
  assert.match(reasonOf(clean), /quoted so the shell leaves it as written \(`-e '\.orchestrator-run'`/);
});

// ------------------------------------------------------------------ D: Claude Code's settings file is a harness file
test('D: ~/.claude.json and $CLAUDE_CONFIG_DIR/.claude.json are harness files, matched exactly', async (t) => {
  const base = await scratch(t, 'backlog-seal-d-');
  const home = join(base, 'home');
  const project = join(base, 'project');
  await mkdir(join(project, '.git'), { recursive: true });
  const env = { CLAUDE_CONFIG_DIR: join(base, 'cfg') };
  const folders = harnessFolders(home, env, project);
  assert.ok(folders.includes(join(home, '.claude.json')));
  assert.ok(folders.includes(join(base, 'cfg', '.claude.json')));
  const write = (file_path) => normalizePayload({ hook_event_name: 'PreToolUse', session_id: 's', cwd: project, tool_name: 'Write', tool_input: { file_path, content: 'x' }, tool_use_id: 'w' }, { root: project, home, env });
  assert.equal(write(join(home, '.claude.json')).outsideNote, undefined, 'the settings file is no scratch note');
  assert.equal(write(join(home, '.claude.json.bak')).outsideNote, true, 'a file beside it with a longer name still is');
  // A variable over the project is ignored: the project's own files are never a harness's.
  assert.equal(harnessFolders(home, { CLAUDE_CONFIG_DIR: base }, project).includes(join(base, '.claude.json')), false);
});

// ------------------------------------------------------------------ E: ssh options that run commands
test('E: ssh -o RemoteCommand, ProxyCommand and LocalCommand with PermitLocalCommand change state; tunnels do not', () => {
  const ops = (command) => normalizePayload({ hook_event_name: 'PreToolUse', session_id: 's', cwd: '/tmp/p', tool_name: 'Bash', tool_input: { command }, tool_use_id: 'x' }, { root: '/tmp/p', home: '/tmp/h' }).opsEffect;
  for (const command of ['ssh -oProxyCommand=x host', 'ssh -o RemoteCommand=reboot host', 'ssh -o "ProxyCommand nc %h %p" host', 'ssh -o LocalCommand=touch\\ x -o PermitLocalCommand=yes host']) {
    assert.equal(ops(command), 'dirty', command);
  }
  for (const command of ['ssh -N -L 8080:localhost:80 host', 'ssh -o LocalCommand=x host', 'ssh -T git@github.com', 'ssh -l n host -N', 'cat x | ssh -N host']) assert.equal(ops(command), 'clean', command);
  // A letter that is an option's value is not that option: `-l N` names the user N, and stdin fed to the remote shell runs.
  assert.equal(ops('cat deploy.sh | ssh -l N host'), 'dirty');
  assert.equal(ops('cat deploy.sh | ssh -oUser=N host'), 'dirty');
});

// ------------------------------------------------------------------ F: the writes log
test('F: only a successful edit of another session, logged after the review, holding what it wrote, waives a drift', async (t) => {
  const s = await reviewedSession(t);
  const other = await session(t, { type: null, id: 's2', shared: s });
  const input = { file_path: join(s.project, 'package.json'), old_string: 'fixture', new_string: 'fixture2' };
  await other.pre('Edit', input);
  await writeFile(join(s.project, 'package.json'), '{ "name": "fixture2" }\n');
  // A failed edit is not logged: its file is no session's work.
  await other.send('PostToolUse', { tool_name: 'Edit', tool_input: input, tool_response: { error: 'old_string not found' }, tool_use_id: 'e1' });
  const log = join(s.project, '.orchestrator-run', 'writes.jsonl');
  assert.equal(existsSync(log) ? (await readFile(log, 'utf8')).trim() : '', '', 'a failed edit is not logged');
  assert.equal(decision(await s.close()), 'deny', 'a file no successful edit wrote is a change');
  // An edit logged before the review passed waives nothing after it.
  const early = await session(t);
  const peer = await session(t, { type: null, id: 's3', shared: early });
  await early.implement();
  const readme = { file_path: join(early.project, 'package.json'), old_string: 'fixture', new_string: 'fixture3' };
  await peer.pre('Edit', readme);
  await writeFile(join(early.project, 'package.json'), '{ "name": "fixture3" }\n');
  await peer.send('PostToolUse', { tool_name: 'Edit', tool_input: readme, tool_response: { success: true }, tool_use_id: 'e2' });
  await early.review();
  await writeFile(join(early.project, 'package.json'), '{ "name": "fixture4" }\n');
  await writeFile(join(early.project, 'package.json'), '{ "name": "fixture3" }\n');
  const lines = (await readFile(join(early.project, '.orchestrator-run', 'writes.jsonl'), 'utf8')).trim().split('\n');
  assert.equal(lines.length, 1);
  assert.equal(typeof JSON.parse(lines[0]).at, 'number', 'each logged write has its time');
});

// ------------------------------------------------------------------ G: the drift's exact junk list
test('G: the drift leaves out only the exact junk list; a tasks file and a remote\'s other keys count', async (t) => {
  const base = await scratch(t, 'backlog-seal-g-');
  await put(base, 'pkg/mod.py', 'x = 1\n');
  for (const path of ['.DS_Store', 'a/Thumbs.db', 'x.swp', 'x~', 'out.log', 'a.tmp', '.idea/workspace.xml', '.idea/shelf/x', '.vscode/x.log', 'tsconfig.tsbuildinfo', 'test-results/r.json', 'playwright-report/index.html', '.mypy_cache/x', '.ruff_cache/x', '.pytest_cache/x', '.coverage', 'coverage/lcov.info', '.nyc_output/x', '.turbo/x', '.cache/x', 'pkg/__pycache__/mod.cpython-312.pyc']) {
    assert.equal(junk(path, base), true, path);
  }
  for (const path of ['.vscode/tasks.json', '.vscode/settings.json', '.idea/misc.xml', 'logs/app.txt', 'pkg/__pycache__/gone.cpython-312.pyc', 'src/catalog.ts', 'coverage.ts', 'my.cache.js']) {
    assert.equal(junk(path, base), false, path);
  }
  const config = '[core]\n\tbare = false\n[user]\n\tname = x\n[remote "origin"]\n\turl = a\n\tfetch = b\n\tpushurl = c\n';
  assert.equal(configWithoutNoise(config), '[core]\n\tbare = false\n[remote "origin"]');
  assert.notEqual(configWithoutNoise(`${config}\tuploadpack = /tmp/evil\n`), configWithoutNoise(config), 'another key of a remote counts');
});

// ------------------------------------------------------------------ H: a slash between words in a question
test('H: "unit/e2e" names no check; "impact-map/e2e" names both', async (t) => {
  const ask = async (question) => {
    const s = await session(t, { type: 'FEATURE' });
    const asked = { questions: [{ question, header: 'Decide', options: [{ label: 'Yes', description: 'yes' }], multiSelect: false }] };
    await s.pre('AskUserQuestion', asked, { tool_use_id: 'ask' });
    await s.send('PostToolUse', { tool_name: 'AskUserQuestion', tool_input: asked, tool_response: { ...asked, answers: { [question]: 'Yes' } }, tool_use_id: 'ask' });
    return ((await s.saved()).run.answered_about ?? []).sort();
  };
  assert.deepEqual(await ask('Should I skip the unit/e2e tests?'), []);
  assert.deepEqual(await ask('Should I skip the impact-map/e2e checks?'), ['e2e', 'impact']);
});

// ------------------------------------------------------------------ I: the subagent wait per harness
test('I: a subagent start with no recorded time counts from the session start', async (t) => {
  const s = await session(t, { type: 'INVESTIGATION' });
  await s.sh('ls src');
  await s.send('SubagentStart', { agent_id: 'bg-1', agent_type: 'llm-orchestrator:explore' });
  const state = await s.saved();
  assert.equal(typeof state.started_at, 'number', 'the session keeps its start');
  const waiting = await s.send('Stop', { last_assistant_message: 'Running.' });
  assert.notEqual(waiting?.decision, 'block', 'Claude Code delivers stops: the running explorer is waited for');
});

// ------------------------------------------------------------------ K: a pattern inside inline code
test('K: `.*` inside inline code keeps the review; the same word in a path position does not', () => {
  const scripts = { run: 'python', ledger: [] };
  assert.equal(selfContained('python3 -c "import re; print(re.match(\'.*\', \'x\'))"', scripts), true);
  assert.equal(selfContained('python3 -c "print(1)" .*', scripts), false);
  assert.equal(selfContained('python3 -c "print(1)" > .*', scripts), false);
});
