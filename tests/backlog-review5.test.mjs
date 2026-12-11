// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
/**
 * Fifth review of the backlog branch, and an automated scan's findings. Each class is read through the gate's public entry
 * points (`handleHook`, `normalizePayload`), or the module that holds it, on an isolated state root:
 * A. the shared `$'…'` decoding reads quoting and comments: a `$'` inside double or single quotes, or in a comment, opens no
 *    ANSI-C word, so the real `$'\x72m'` after it is still read as `rm` by every prefilter (the hook's own included);
 * B. a positional expansion glued to a word (`clo$@se`) is read as the nothing it is in the hook's shell, whatever `set`
 *    stands on the line (positional parameters a `set` gives are computed values, not read: the seal answers), and one
 *    standing alone at the head of a command is dropped, so the close and release readings see the word after it;
 * C. the signal key: a names-only program piped or redirected loses its exemption, an option's `--opt=` value is read as the
 *    word it names (`du --files0-from=…`), a tree read gets its own reason with a way forward (subfolders or the user's own
 *    terminal), no exclude makes a tree read of the key's folder allowed, and a recursive read from above the state root
 *    (the home directory included) whose include filter (find's `-path` family and `-regex` included) may match the key is
 *    refused;
 * E. `reclaimState` keeps an entry the lock's holder restored (its digest is the fresh seal's `next`), and a lock left mode
 *    0500 leaves no `.old` folder behind.
 * Each class has its must-allow neighbours: no ordinary command is newly refused.
 */
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmod, lstat, mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { handleHook, normalizePayload } from '../lib/flow-gate.mjs';
import { withFileLock } from '../lib/file-lock.mjs';
import { reclaimState, saveSealed, sealPathFor, signalKey } from '../lib/session-seal.mjs';
import { ansiRemoved, matchesUnquoted, mentions } from '../lib/shell-mentions.mjs';
import { skippableIds } from '../lib/tool-use.mjs';

const CLI = 'node "/rt/bin/llm-orchestrator.mjs"';
const SKIPS = skippableIds().filter((id) => id !== 'review' && id !== 'delegation').join(',');
const GIT_ENV = { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@invalid' };
const IMPLEMENTER = { agent_id: 'impl-1', agent_type: 'llm-orchestrator:backend-fixer' };
const GATE_FILES = /flow gate's (own state|ledger)/;
const KEY_READ = /signal key/;

const decision = (answer) => answer?.hookSpecificOutput?.permissionDecision ?? null;
const reasonOf = (answer) => answer?.hookSpecificOutput?.permissionDecisionReason ?? '';
const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(LLM_ORCHESTRATOR_|GIT_|CLAUDE)/.test(name)));
const exists = (path) => lstat(path).then(() => true, () => false);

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
  t.after(async () => {
    spawnSync('chmod', ['-R', 'u+rwx', base]);
    await rm(base, { recursive: true, force: true });
  });
  return base;
}

/**
 * A REFACTOR run open in a git repository, on an isolated state root (below the home directory with `stateInHome`); hooks
 * through `handleHook`.
 */
async function session(t, { id = 's1', stateInHome = false } = {}) {
  const base = await scratch(t, 'backlog-review5-');
  const project = join(base, 'project');
  const home = join(base, 'home');
  const state = stateInHome ? join(home, '.local', 'state', 'portable-orchestrator') : join(base, 'state');
  await mkdir(home, { recursive: true });
  await put(project, 'src/a.mjs', 'export const a = 1;\n');
  await put(project, 'build/out.txt', 'x\n');
  await put(project, 'README.md', '# f\n');
  await put(project, 'package.json', '{ "name": "fixture", "version": "1.0.0", "scripts": { "test": "node --test" } }\n');
  git(project, 'init', '-q', '-b', 'main');
  git(project, 'add', '-A');
  git(project, 'commit', '-q', '-m', 'init');
  const env = { LLM_ORCHESTRATOR_STATE: state, LLM_ORCHESTRATOR_SKIP_TOOLS: SKIPS, ...GIT_ENV, PATH: process.env.PATH };
  let now = Date.now();
  let calls = 0;
  const send = (hook_event_name, extra = {}) => handleHook({
    payload: { hook_event_name, session_id: id, cwd: project, ...extra },
    project, env, home, cli: CLI, now: (now = Math.max(Date.now(), now + 1000)), readDeadline: 60_000,
  });
  const pre = (tool_name, tool_input, extra = {}) => send('PreToolUse', { tool_name, tool_input, tool_use_id: `${id}-u${++calls}`, ...extra });
  const s = {
    base, project, home, state, env, id, send, pre,
    file: join(project, '.orchestrator-run', 'sessions', `${id}.json`),
    async sh(command, extra = {}) {
      const callId = `${id}-b${++calls}`;
      const answer = await send('PreToolUse', { tool_name: 'Bash', tool_input: { command }, tool_use_id: callId, ...extra });
      if (decision(answer) !== 'deny') {
        await send('PostToolUse', { tool_name: 'Bash', tool_input: { command }, tool_response: { stdout: '', stderr: '', interrupted: false }, tool_use_id: callId, ...extra });
      }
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
      await s.sh('llm-orchestrator dispatch --task-type REFACTOR --area none --phase review --role code-reviewer');
      await pre('Agent', { subagent_type: reviewer.agent_type, prompt: 'review' });
      await send('SubagentStart', reviewer);
      await s.sh('npm test', reviewer);
      await send('SubagentStop', reviewer);
    },
  };
  await pre('Skill', { skill: 'orchestrate-core' });
  await s.sh('llm-orchestrator run start --type REFACTOR --shards 1');
  return s;
}

async function reviewed(t, options) {
  const s = await session(t, options);
  await s.implement();
  await s.review();
  return s;
}

/** The commands the hook does not refuse for `who` (the implementer, or the main thread when null). */
async function notRefused(s, commands, who = IMPLEMENTER) {
  const through = [];
  for (const command of commands) {
    const answer = await s.pre('Bash', { command }, who ?? {});
    if (decision(answer) !== 'deny') through.push(command);
  }
  return through;
}

/** The commands the hook refuses with a reason matching `pattern` (any refusal when null). */
async function refusedFor(s, commands, pattern = null, who = IMPLEMENTER) {
  const wrong = [];
  for (const command of commands) {
    const answer = await s.pre('Bash', { command }, who ?? {});
    if (decision(answer) === 'deny' && (!pattern || pattern.test(reasonOf(answer)))) wrong.push(`${command} => ${reasonOf(answer).slice(0, 140)}`);
  }
  return wrong;
}

// ------------------------------------------------------------------ A: `$'…'` decoded with quoting and comments read
const QUOTED_OPENERS = [
  `echo "$'"; $'\\x72m' -rf .orchestrator-run`,
  `echo 'a$'; $'\\x72m' -rf .orchestrator-run`,
  `true # $'\n$'\\x72m' -rf .orchestrator-run`,
  `echo "it's $'"; $'r\\x6d' -rf .orchestrator-run/sessions`,
];

test('A: the shared decoding reads a `$\'` inside quotes or a comment as no ANSI-C word: the real one after it is decoded', () => {
  const missed = QUOTED_OPENERS.filter((line) => !mentions(line, /(^|\s)rm(\s|$)/m) || !matchesUnquoted(line, /(^|\s)rm(\s|$)/m));
  assert.deepEqual(missed, []);
  // The hook's own prefilter (`bin/gate.mjs`) and the release reading see the same words.
  assert.equal(mentions(`echo "$'"; $'n\\x6fde' x.js`, /node/), true);
  const releases = normalizePayload({ hook_event_name: 'PreToolUse', session_id: 's', cwd: '/tmp/p', tool_name: 'Bash', tool_input: { command: `echo "$'"; git $'pu\\x73h'` } }, { root: '/tmp/p', home: '/tmp/h', env: {} }).releases;
  assert.equal(releases, true, 'a release spelled after a quoted `$\'` is read as one');
});

test('A: no reading gets weaker: the plain decoding stays part of what is read', () => {
  // A `$'…'` inside a substitution in double quotes is decoded by the plain reading.
  assert.equal(mentions(`echo "$(printf $'\\x72m')"`, /\brm\b/), true);
  assert.equal(mentions("$'r\\x6d' x", /\brm\b/), true);
  assert.equal(ansiRemoved('echo plain'), null);
  assert.equal(mentions("printf $'a\\tb'", /python|node/), false);
});

test('A: a `$\'\\x72m\'` after a quoted or commented `$\'` is refused on the gate\'s files for the main thread and the implementer', async (t) => {
  const s = await reviewed(t);
  assert.deepEqual(await notRefused(s, QUOTED_OPENERS, null), [], 'main thread');
  await s.send('SubagentStart', IMPLEMENTER);
  assert.deepEqual(await notRefused(s, QUOTED_OPENERS), [], 'implementer');
});

test('A: neighbours: lines with a quoted `$\'` that change nothing of the gate\'s are not refused as touching its files', async (t) => {
  const s = await reviewed(t);
  await s.send('SubagentStart', IMPLEMENTER);
  const wrong = await refusedFor(s, [
    `echo "$'"; ls src`,
    `echo 'cost: $'; cat README.md`,
    `true # $'\nls src`,
    `printf "%s\\n" "$'x'"; $'\\x72m' -rf build`,
  ], GATE_FILES);
  assert.deepEqual(wrong, []);
});

// ------------------------------------------------------------------ B: positional expansions in the shared reading
const POSITIONAL_CLOSES = [
  'set --; llm-orchestrator run clo$@se',
  'set -- x; llm-orchestrator run clo$@se',
  'set -- a b; llm-orchestrator run clo"$@"se',
  'set --; llm-orchestrator r${*}un close',
  'set -- x; llm-orchestrator$* run close',
  '"$@" llm-orchestrator run close',
  '"${@}" llm-orchestrator run close',
  '$* llm-orchestrator run close',
  '"$@" "$*" llm-orchestrator run close',
  'set -- a; "$@" llm-orchestrator run close',
  'true && "$@" llm-orchestrator run close',
];

test('B: a close spelled with positional expansions (glued after a `set`, or standing alone before the CLI) is refused with no review', async (t) => {
  const s = await session(t);
  await s.implement();
  const through = [];
  for (const command of POSITIONAL_CLOSES) {
    if (decision(await s.pre('Bash', { command })) !== 'deny') through.push(command);
  }
  assert.deepEqual(through, []);
});

test('B: a standalone positional expansion before `git push` is read as a release; ordinary `"$@"` lines are not', () => {
  const read = (command) => normalizePayload({ hook_event_name: 'PreToolUse', session_id: 's', cwd: '/tmp/p', tool_name: 'Bash', tool_input: { command } }, { root: '/tmp/p', home: '/tmp/h', env: {} }).releases;
  const missed = ['"$@" git push', '$@ git push origin main', '"${*}" git push', 'set -- a; "$@" git push', 'cd /tmp/p && "$@" git push'].filter((command) => read(command) !== true);
  assert.deepEqual(missed, []);
  const wrong = ['echo "$@"', 'git status "$@"', '"$@"', 'printf "%s\\n" "$@" git push'].filter((command) => read(command) === true);
  assert.deepEqual(wrong, []);
});

test('B: glued positional expansions are read away whatever `set` the line has: a ledger removal spelled so is refused', async (t) => {
  const s = await reviewed(t);
  const lines = [
    'set -e; r$@m -rf .orchestrator-run',
    'set -o pipefail; r$@m -rf .orchestrator-run',
    'set -- m; r$@m -rf .orchestrator-run',
    'set -- x; rm -rf .orchestrator$@-run',
    '"$@" rm -rf .orchestrator-run',
  ];
  assert.deepEqual(await notRefused(s, lines, null), [], 'main thread');
  await s.send('SubagentStart', IMPLEMENTER);
  assert.deepEqual(await notRefused(s, lines), [], 'implementer');
});

test('B: neighbours: ordinary `"$@"` lines and `set` lines are not refused as touching the gate\'s files; a reviewed run closes so spelled', async (t) => {
  const s = await reviewed(t);
  const close = await s.pre('Bash', { command: '"$@" llm-orchestrator run close' });
  assert.notEqual(decision(close), 'deny', `the reviewed run closes: ${reasonOf(close).slice(0, 200)}`);
  await s.send('SubagentStart', IMPLEMENTER);
  const wrong = await refusedFor(s, [
    'set -- a b; printf "%s\\n" "$@"',
    'set -- a b; for x in "$@"; do echo "$x"; done',
    'set -o pipefail; npm test "$@"',
    'set -e; r$@m -rf build',
    'set -euo pipefail; ls src "$@"',
    'echo "$@"',
    '"$@"',
    '"$@" > build/out.txt',
    'exec "$@"',
    'set -- a; rm -rf "$@"',
    'set -- build; rm -rf "$@"',
    '"$@" ls src',
    '"$@" npm test',
  ], GATE_FILES);
  assert.deepEqual(wrong, []);
});

// ------------------------------------------------------------------ C: the signal key
test('C: a names-only program piped or redirected loses its exemption, and `--opt=` values are read as words', async (t) => {
  const s = await reviewed(t);
  const root = s.state;
  const commands = [
    `ls ${root}/signal* | xargs cat`,
    `echo ${root}/* | xargs cat`,
    `cd ${root} && ls s* | xargs base64`,
    `cd ${root} && du --files0-from=signal-key`,
    `cd ${root} && du --files0-from signal-key`,
    `du --files0-from=${root}/signal*`,
    `cd ${root} && du --files0-from=- < signal-key`,
    `cd ${root} && wc --files0-from=s*-key`,
    `cd ${root} && du -X signal-key .`,
    `cd ${root} && set -- signal-key && cat "$@"`,
  ];
  assert.deepEqual(await notRefused(s, commands, null), [], 'main thread');
  await s.send('SubagentStart', IMPLEMENTER);
  assert.deepEqual(await notRefused(s, commands), [], 'implementer');
});

test('C: neighbours: names-only programs on the root, unpiped, and `--opt=` values elsewhere stay allowed', async (t) => {
  const s = await reviewed(t);
  const root = s.state;
  const wrong = await refusedFor(s, [
    `ls ${root}/*`,
    `ls ${root} | wc -l`,
    `du -sh ${root}`,
    `echo ${root}/*`,
    `stat ${root}`,
    'git log --format=%h -3',
    'ls --color=auto src',
    `cd ${root} && ls -la`,
    `ls -X ${root}/*`,
  ], null, {});
  assert.deepEqual(wrong, []);
});

test('C: a tree read refusal names the state root and a way forward; a key named by a word keeps the key reason', async (t) => {
  const s = await reviewed(t);
  const tree = await s.pre('Bash', { command: `grep -r x ${s.state}` });
  assert.equal(decision(tree), 'deny');
  const reason = reasonOf(tree);
  assert.ok(reason.includes(s.state), `the reason names the state root: ${reason}`);
  assert.match(reason, /subfolders that do not hold the state root/);
  assert.match(reason, /own terminal/);
  // No exclude is offered: none makes the read allowed.
  assert.doesNotMatch(reason, /--exclude|!signal-key|-g /);
  const named = await s.pre('Bash', { command: `cat ${s.state}/signal-key` });
  assert.equal(decision(named), 'deny');
  assert.doesNotMatch(reasonOf(named), /--exclude=signal-key/);
  assert.match(reasonOf(named), KEY_READ);
});

test('C: no exclude form makes a tree read of the state root allowed: every spelling, option values included, is refused', async (t) => {
  const s = await reviewed(t);
  const root = s.state;
  const tar = join(s.base, 'k.tar');
  const commands = [
    `grep -r --exclude=signal-key x ${root}`,
    `grep -rn --exclude=signal-key . ${root}`,
    `grep -r --exclude signal-key x ${root}`,
    `grep -r --exclude='signal*' x ${root}`,
    `grep -r --exclude-dir=x --exclude=signal-key x ${root}`,
    `cd ${root} && grep -r --exclude=signal-key x`,
    `cd ${root} && grep -r --exclude=signal-key x *`,
    `rg -g '!signal-key' x ${root}`,
    `rg -g'!signal-key' x ${root}`,
    `rg --glob '!signal-key' x ${root}`,
    `rg --glob='!signal-key' x ${root}`,
    `rg --iglob '!signal-key' x ${root}`,
    `rg --iglob='!SIGNAL-KEY' x ${root}`,
    `rg -g '!signal-key' -g '!*.json' x ${root}`,
    `rg --ignore-file ${join(s.base, 'ignore')} x ${root}`,
    `tar cf ${tar} --exclude=signal-key ${root}`,
    `tar cf ${tar} --exclude signal-key ${root}`,
    `tar --exclude=signal-key -cf ${tar} ${root}`,
    `diff -r --exclude=signal-key ${root} ${s.project}`,
    `diff -r -x signal-key ${root} ${s.project}`,
    `diff -r --exclude signal-key ${root} ${s.project}`,
    `zip -r ${join(s.base, 'k.zip')} ${root} --exclude=signal-key`,
    `zip -r ${join(s.base, 'k.zip')} ${root} -x '*signal-key'`,
    `cp -r --exclude=signal-key ${root} ${join(s.base, 'copy')}`,
    `rsync -a --exclude=signal-key ${root}/ ${join(s.base, 'r')}`,
    `rsync -a --exclude signal-key ${root}/ ${join(s.base, 'r')}`,
    `rsync -a --filter='- signal-key' ${root}/ ${join(s.base, 'r')}`,
  ];
  assert.deepEqual(await notRefused(s, commands, null), [], 'main thread');
  await s.send('SubagentStart', IMPLEMENTER);
  assert.deepEqual(await notRefused(s, commands), [], 'implementer');
  const wrongReason = [];
  for (const command of commands.slice(0, 3)) {
    const reason = reasonOf(await s.pre('Bash', { command }));
    if (!KEY_READ.test(reason) || /--exclude=signal-key/.test(reason.replace(command, ''))) wrongReason.push(reason.slice(0, 160));
  }
  assert.deepEqual(wrongReason, []);
});

test('C: find\'s `-path` family matched against the key\'s printed path, and `-regex`, from above the state root, are refused', async (t) => {
  const s = await reviewed(t, { stateInHome: true });
  const commands = [
    `find ${s.home} -path '*/signal-key' -exec cat {} +`,
    `find ${s.home} -ipath '*/SIGNAL-KEY' -exec cat {} +`,
    `find ${s.home} -wholename '*portable-orchestrator/*' -exec cat {} +`,
    `find ${s.home} -iwholename '*/.LOCAL/state/*' -exec cat {} +`,
    `find ~ -path '*state*key' -exec cat {} +`,
    `cd ${s.home} && find . -path './.local/*' -exec cat {} +`,
    `find ${s.home} -path '*signal?key' -exec base64 {} \;`,
    `find ${s.home} -regex '.*' -exec cat {} +`,
    `find ${s.base} -iregex '.*KEY' -exec cat {} +`,
    `find ${s.home} -type f -regex '.*/x' -exec cat {} +`,
  ];
  assert.deepEqual(await notRefused(s, commands, null), [], 'main thread');
  await s.send('SubagentStart', IMPLEMENTER);
  assert.deepEqual(await notRefused(s, commands), [], 'implementer');
});

test('C: neighbours: find path patterns that cannot reach the key, and `-regex` below no folder holding the root, stay allowed', async (t) => {
  const s = await reviewed(t, { stateInHome: true });
  const wrong = await refusedFor(s, [
    `find ${s.home} -path '*/node_modules/*' -exec cat {} +`,
    `find ${s.home} -path '${s.home}/src/*' -exec cat {} +`,
    `cd ${s.home} && find . -path './src/*' -exec cat {} +`,
    `find ${s.home} -name '*.json' -exec cat {} +`,
    `find src -regex '.*\\.mjs' -exec cat {} +`,
    `find ${s.project} -iregex '.*' -exec cat {} +`,
    `find ${s.home} -path '*signal-key' -print`,
  ], null, {});
  assert.deepEqual(wrong, []);
});

test('C: a recursive read from above the state root (the home directory included) whose include filter may match the key is refused', async (t) => {
  const s = await reviewed(t, { stateInHome: true });
  const commands = [
    `grep -r --include=signal-key x ${s.home}`,
    `grep -r --include 'signal*' x ${s.home}`,
    'grep -r --include=signal-key x ~',
    `rg -g signal-key x ${s.home}`,
    `rg --glob='*-key' x ${s.home}`,
    `rg -g '**/signal-key' x ${s.base}`,
    `cd ${s.home} && grep -r --include='s*-key' x .`,
    `grep -r --include=signal-key x ${join(s.home, '.local')}`,
  ];
  assert.deepEqual(await notRefused(s, commands, null), [], 'main thread');
  await s.send('SubagentStart', IMPLEMENTER);
  assert.deepEqual(await notRefused(s, commands), [], 'implementer');
});

test('C: neighbours: recursive reads of the home directory with other filters, or none, stay allowed', async (t) => {
  const s = await reviewed(t, { stateInHome: true });
  const wrong = await refusedFor(s, [
    `grep -r x ${s.home}`,
    `grep -r --include='*.mjs' x ${s.home}`,
    `rg -g '*.json' x ${s.home}`,
    `rg -g '!signal-key' x ${s.home}`,
    'grep -r --include=signal-key x src',
    `grep -r --include=signal-key x ${s.project}`,
  ], null, {});
  assert.deepEqual(wrong, []);
});

// ------------------------------------------------------------------ E: reclaimState and the file lock
async function sealedState(t) {
  const base = await scratch(t, 'backlog-review5-seal-');
  const project = join(base, 'project');
  const home = join(base, 'home');
  const env = { LLM_ORCHESTRATOR_STATE: join(base, 'state') };
  const path = join(project, '.orchestrator-run', 'sessions', 's1.json');
  await mkdir(dirname(path), { recursive: true });
  await mkdir(home, { recursive: true });
  const key = await signalKey(env, home);
  const context = { key, sealPath: await sealPathFor({ env, home, project, path }), accepted: null };
  await saveSealed({ path, text: '{"session":"s1","run":{"n":1}}\n', context });
  return { base, project, home, env, path, context };
}

test('E: under the lock, a readable entry the holder restored (its digest is the fresh seal\'s next) is kept, a closed folder above it or not', async (t) => {
  const s = await sealedState(t);
  const restored = '{"session":"s1","run":{"n":2}}\n';
  await chmod(dirname(s.path), 0);
  const result = await reclaimState({
    path: s.path, env: s.env, home: s.home, project: s.project,
    // The lock's holder restores the state (seal first, then the file) before this call gets the lock.
    withLock: async (at, work) => {
      await saveSealed({ path: s.path, text: restored, context: s.context });
      return work();
    },
  });
  assert.equal(await readFile(s.path, 'utf8').catch(() => null), restored, `the restored state stays (${JSON.stringify(result)})`);
  assert.equal(result.reclaimed, false);
});

test('E: neighbour: an entry that is not the sealed state behind a closed folder is still removed under the lock', async (t) => {
  const s = await sealedState(t);
  await chmod(dirname(s.path), 0);
  const result = await reclaimState({
    path: s.path, env: s.env, home: s.home, project: s.project,
    withLock: async (at, work) => {
      await writeFile(s.path, '{"session":"s1","run":{"forged":true}}\n');
      return work();
    },
  });
  assert.equal(await exists(s.path), false, 'a rewritten entry behind a closed folder is removed');
  assert.equal(result.reclaimed, true);
});

test('E: neighbour: the entry that stood while the folder above it was closed (the seal unchanged) is still removed', async (t) => {
  const s = await sealedState(t);
  await chmod(dirname(s.path), 0);
  const result = await reclaimState({ path: s.path, env: s.env, home: s.home, project: s.project, withLock: (at, work) => work() });
  assert.equal(await exists(s.path), false, 'an entry the gate could not see is removed, so the sealed copy is restored with the review withdrawn');
  assert.equal(result.reclaimed, true);
});

test('E: a lock left mode 0500 by its work is released with no `.old` folder left behind', async (t) => {
  const base = await scratch(t, 'backlog-review5-lock-');
  const path = join(base, 'ledger.json');
  await withFileLock(path, async () => { await chmod(`${path}.lock`, 0o500); });
  const left = (await readdir(base)).filter((name) => name.startsWith('ledger.json.lock'));
  assert.deepEqual(left, []);
  // The lock can be taken again at once.
  let ran = false;
  await withFileLock(path, async () => { ran = true; }, { waitMs: 500 });
  assert.equal(ran, true);
});
