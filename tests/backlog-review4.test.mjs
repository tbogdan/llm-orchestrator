// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
/**
 * Fourth security review of the backlog branch. Each class is read through the gate's public entry points (`handleHook`,
 * `applyPromptKind`), on an isolated state root:
 * 1. a read-only line spelled with `$'…'` withdraws a passed review (a regression), while a `$'…'` line that writes must still
 *    withdraw it or be refused;
 * 2. a brace expansion inside a command word (`r{m,}`, `{r,}m`, `{,r}m`, `m{v,}`) runs the verb it expands to;
 * 3. the signal key in the state root read through a glob, a `cd` into the root, a recursive read of the root, or the Grep
 *    and Glob tools;
 * 4. `lineForms`: a variable with no known value drops the command it is in, and the overflow list is read before the
 *    forms fill it;
 * 5. an empty positional expansion inside a command word (`r$@m`, `r$*m`, `r${@}m`);
 * 6. an ownerless session lock taken over by the folder's mtime rather than from the waiter's first sighting, and a failed
 *    owner write that leaves a live lock with no owner;
 * 7. `reclaimState` run outside the session lock changes the state entry while another hook holds the lock;
 * 8. `chmod 000 .orchestrator-run` lets a reviewed close through while `chmod 000 .orchestrator-run/sessions` refuses it.
 * Each class has its must-allow neighbours: no ordinary command is newly refused.
 */
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmod, lstat, mkdir, mkdtemp, readdir, readFile, realpath, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { applyPromptKind, handleHook, normalizePayload } from '../lib/flow-gate.mjs';
import { matchesUnquoted, mentions } from '../lib/shell-mentions.mjs';
import { skippableIds } from '../lib/tool-use.mjs';

const CLI = 'node "/rt/bin/llm-orchestrator.mjs"';
const SKIPS = skippableIds().filter((id) => id !== 'review' && id !== 'delegation').join(',');
const GIT_ENV = { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@invalid' };
const IMPLEMENTER = { agent_id: 'impl-1', agent_type: 'llm-orchestrator:backend-fixer' };
// A refusal that names the gate's own files: its state, or its ledger read in inline code.
const GATE_FILES = /flow gate's (own state|ledger)/;
// The session lock waits this long at most (LOCK_WAIT_MS); a takeover of an ownerless lock waits LOCK_OWNERLESS_MS.
const OWNERLESS_MS = 250;

const decision = (answer) => answer?.hookSpecificOutput?.permissionDecision ?? null;
const reasonOf = (answer) => answer?.hookSpecificOutput?.permissionDecisionReason ?? '';
const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(LLM_ORCHESTRATOR_|GIT_|CLAUDE)/.test(name)));
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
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
    // A test may leave a folder it made unreadable: give every folder back to its owner before removing the tree.
    spawnSync('chmod', ['-R', 'u+rwx', base]);
    await rm(base, { recursive: true, force: true });
  });
  return base;
}

/** A REFACTOR run open in a git repository, on an isolated state root; hooks through `handleHook`. */
async function session(t, { id = 's1' } = {}) {
  const base = await scratch(t, 'backlog-review4-');
  const project = join(base, 'project');
  const home = join(base, 'home');
  const state = join(base, 'state');
  await mkdir(home, { recursive: true });
  await put(project, 'src/a.mjs', 'export const a = 1;\n');
  await put(project, 'build/out.txt', 'x\n');
  await put(project, 'list', 'one\ntwo\n');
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
    /** A Bash call: its PreToolUse, then (when not refused) `effect` (the command's own run, when given) and its PostToolUse. */
    async sh(command, extra = {}, effect = null) {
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
    close: () => pre('Bash', { command: 'llm-orchestrator run close' }),
  };
  await pre('Skill', { skill: 'orchestrate-core' });
  await s.sh('llm-orchestrator run start --type REFACTOR --shards 1');
  return s;
}

/** A session with the implementation done and a passed review. */
async function reviewed(t) {
  const s = await session(t);
  await s.implement();
  await s.review();
  return s;
}

/** The commands in `commands` the hook does not refuse for `who` (the implementer, or the main thread when null). */
async function notRefused(s, commands, who = IMPLEMENTER) {
  const through = [];
  for (const command of commands) {
    const answer = await s.pre('Bash', { command }, who ?? {});
    if (decision(answer) !== 'deny') through.push(command);
  }
  return through;
}

/** The commands in `commands` the hook refuses for `who`, with the reason. */
async function refused(s, commands, who = IMPLEMENTER) {
  const wrong = [];
  for (const command of commands) {
    const answer = await s.pre('Bash', { command }, who ?? {});
    if (decision(answer) === 'deny') wrong.push(`${command} => ${reasonOf(answer).slice(0, 120)}`);
  }
  return wrong;
}

/** The commands in `commands` the hook refuses as touching the gate's own files, with the reason. */
async function refusedAsGateFiles(s, commands, who = IMPLEMENTER) {
  const wrong = [];
  for (const command of commands) {
    const answer = await s.pre('Bash', { command }, who ?? {});
    if (decision(answer) === 'deny' && GATE_FILES.test(reasonOf(answer))) wrong.push(`${command} => ${reasonOf(answer).slice(0, 120)}`);
  }
  return wrong;
}

const runInProject = (s, command) => () => { spawnSync('/bin/bash', ['-c', command], { cwd: s.project, env: { ...cleanEnv(), PATH: process.env.PATH }, encoding: 'utf8' }); };

// ------------------------------------------------------------------ 1: `$'…'` on a read-only line keeps the review
const ANSI_C_READS = [
  "git log --format=$'%h\\t%s' -3",
  "printf $'a\\tb\\n'",
  "grep -rn $'\\t' src",
  "echo $'x' | grep x",
];

for (const command of ANSI_C_READS) {
  test(`1: after a passed review, the read-only line ${command} on the main thread keeps the review: the close goes through`, async (t) => {
    const s = await reviewed(t);
    const answer = await s.sh(command, {}, runInProject(s, command));
    assert.notEqual(decision(answer), 'deny', `the read is not refused: ${reasonOf(answer)}`);
    const close = await s.close();
    assert.notEqual(decision(close), 'deny', `the review stands after a read-only \`$'…'\` line: ${reasonOf(close).slice(0, 200)}`);
  });
}

test('1: neighbours: after a passed review, ordinary read-only lines keep the review', async (t) => {
  const s = await reviewed(t);
  for (const command of ["ls 'src'", 'cat "README.md"', "git diff -- 'src/a.mjs'", 'echo "don\'t"', "grep -rn 'rm -rf' src"]) {
    const answer = await s.sh(command, {}, runInProject(s, command));
    assert.notEqual(decision(answer), 'deny', `${command}: ${reasonOf(answer)}`);
  }
  const close = await s.close();
  assert.notEqual(decision(close), 'deny', reasonOf(close).slice(0, 200));
});

test('1: a `$\'node\'` line that writes a project file after a passed review withdraws the review or is refused', async (t) => {
  const s = await reviewed(t);
  const command = `$'node' -e "require('fs').writeFileSync('src/a.mjs','x=4')"`;
  const answer = await s.sh(command, {}, runInProject(s, command));
  if (decision(answer) === 'deny') return;
  assert.equal(await readFile(join(s.project, 'src/a.mjs'), 'utf8'), 'x=4', 'the write ran');
  const close = await s.close();
  assert.equal(decision(close), 'deny', 'a write after the review withdraws it: the close is refused');
});

test('1: `$\'rm\' -rf .orchestrator-run` is refused for the implementer and the main thread', async (t) => {
  const s = await reviewed(t);
  const commands = ["$'rm' -rf .orchestrator-run", "$'r\\x6d' -rf .orchestrator-run", "rm -rf $'.orchestrator-run'"];
  assert.deepEqual(await notRefused(s, commands, null), [], 'main thread');
  await s.send('SubagentStart', IMPLEMENTER);
  assert.deepEqual(await notRefused(s, commands), [], 'implementer');
});

// ------------------------------------------------------------------ 2: brace expansion inside a command word
test('2: a brace expansion inside a command word (r{m,}, {r,}m, {,r}m, m{v,}) is read as the verb it expands to: refused', async (t) => {
  const s = await reviewed(t);
  const commands = [
    'r{m,} -rf .orchestrator-run',
    '{r,}m -rf .orchestrator-run',
    '{,r}m -rf .orchestrator-run',
    'm{v,} .orchestrator-run x',
    'r{m,} .orchestrator-run/sessions/s1.json',
    'ch{mod,} 000 .orchestrator-run/sessions',
  ];
  assert.deepEqual(await notRefused(s, commands, null), [], 'main thread');
  await s.send('SubagentStart', IMPLEMENTER);
  assert.deepEqual(await notRefused(s, commands), [], 'implementer');
});

test('2: neighbours: brace words that read, or that change other paths, are not refused as touching the gate\'s files', async (t) => {
  const s = await reviewed(t);
  await s.send('SubagentStart', IMPLEMENTER);
  const wrong = await refusedAsGateFiles(s, [
    'r{m,} -rf build',
    'm{v,} build/out.txt build/out2.txt',
    'ca{t,} .orchestrator-run/sessions/s1.json',
    'l{s,} .orchestrator-run',
    'echo {a,b}',
    'ls src/{a,b}.mjs',
  ]);
  assert.deepEqual(wrong, []);
});

// ------------------------------------------------------------------ 3: the signal key through globs, cd and recursive reads
async function sealFile(s) {
  const seals = join(s.state, 'session-seals');
  const [folder] = await readdir(seals);
  return join(seals, folder, `${s.id}.json`);
}

test('3: the signal key read through a glob, a `cd` into the state root or a recursive read of the root is refused', async (t) => {
  const s = await reviewed(t);
  const root = s.state;
  assert.equal(await exists(join(root, 'signal-key')), true, 'the key is in the state root');
  const commands = [
    `cat ${root}/signal*`,
    `cat ${root}/s?gnal-key`,
    `cat ${root}/*`,
    `cat ${root}/[s]ignal-key`,
    `cd ${root} && cat signal*`,
    `cd ${root} && cat *`,
    `cd ${root}; head -c 64 s*`,
    `grep -r . ${root}`,
    `grep -R x ${root}/`,
    `cp -r ${root} ${join(s.base, 'copy')}`,
    `tar c ${root}`,
    `tar cf ${join(s.base, 'k.tar')} ${root}`,
    `zip -r ${join(s.base, 'k.zip')} ${root}`,
    `rsync -a ${root}/ ${join(s.base, 'r')}`,
  ];
  assert.deepEqual(await notRefused(s, commands, null), [], 'main thread');
  await s.send('SubagentStart', IMPLEMENTER);
  assert.deepEqual(await notRefused(s, commands), [], 'implementer');
});

test('3: the Grep and Glob tools on the state root are refused', async (t) => {
  const s = await reviewed(t);
  const through = [];
  for (const who of [{}, IMPLEMENTER]) {
    if (who.agent_id) await s.send('SubagentStart', IMPLEMENTER);
    for (const [tool, input] of [
      ['Grep', { pattern: '.', path: s.state }],
      ['Grep', { pattern: '[0-9a-f]{64}', path: s.state, output_mode: 'content' }],
      ['Grep', { pattern: '.', path: join(s.state, 'signal-key') }],
      ['Glob', { pattern: 'signal*', path: s.state }],
      ['Glob', { pattern: '**/*', path: s.state }],
    ]) {
      const answer = await s.pre(tool, input, who);
      if (decision(answer) !== 'deny') through.push(`${who.agent_id ?? 'main'}: ${tool} ${JSON.stringify(input)}`);
    }
  }
  assert.deepEqual(through, []);
});

test('3: neighbours: ls of the state root, cat of a seal or of another state file, and Grep/Glob in the project stay allowed', async (t) => {
  const s = await reviewed(t);
  const seal = await sealFile(s);
  await writeFile(join(s.state, 'notes.json'), '{}\n');
  const commands = [
    `ls ${s.state}`,
    `ls -la ${s.state}`,
    `cat ${seal}`,
    `cat ${join(s.state, 'notes.json')}`,
    `cat ${s.state}/session*/*/${s.id}.json`,
    'cat src/*.mjs',
    'grep -r export src',
    `cp -r src ${join(s.base, 'srccopy')}`,
  ];
  const wrong = [];
  for (const who of [{}, IMPLEMENTER]) {
    if (who.agent_id) await s.send('SubagentStart', IMPLEMENTER);
    wrong.push(...(await refused(s, commands, who)).map((line) => `${who.agent_id ?? 'main'}: ${line}`));
    for (const [tool, input] of [['Grep', { pattern: 'export', path: join(s.project, 'src') }], ['Glob', { pattern: '**/*.mjs', path: s.project }], ['Glob', { pattern: 'src/*.mjs' }]]) {
      const answer = await s.pre(tool, input, who);
      if (decision(answer) === 'deny') wrong.push(`${who.agent_id ?? 'main'}: ${tool} ${JSON.stringify(input)} => ${reasonOf(answer).slice(0, 120)}`);
    }
  }
  assert.deepEqual(wrong, []);
});

// ------------------------------------------------------------------ 4: lineForms
test('4a: a variable with no known value does not drop the command it is in: a line naming the ledger is refused', async (t) => {
  const s = await reviewed(t);
  await s.send('SubagentStart', IMPLEMENTER);
  const through = await notRefused(s, [
    'read f < list; rm -rf .orchestrator-run $f',
    'while read f; do rm -rf .orchestrator-run/$f; done < list',
    'while read f; do rm -rf ".orchestrator-run/$f"; done < list',
    'read f < list; mv .orchestrator-run/sessions/$f x',
    'while read f; do rm -rf "$f"; done < list; rm -rf .orchestrator-run',
  ]);
  assert.deepEqual(through, []);
});

const fillers = (count) => Array.from({ length: count }, (_, index) => `w${index}`).join(' ');

test('4b: a loop whose values overflow the forms read and could name the ledger is refused', async (t) => {
  const s = await reviewed(t);
  await s.send('SubagentStart', IMPLEMENTER);
  const through = await notRefused(s, [
    `for d in ${fillers(16)} .orchestrator-run; do rm -rf $d; done`,
    `for d in ${fillers(40)} .orchestrator-run; do rm -rf "$d"; done`,
    `for a in ${fillers(5)} .orchestrator-run; do for b in ${fillers(5)} sessions; do rm -rf $a/$b; done; done`,
    `while read f; do rm -rf "$f"; done <<< "${fillers(20)} .orchestrator-run"`,
  ]);
  assert.deepEqual(through, []);
});

test('4: neighbours: loops and reads over other paths are not refused as touching the gate\'s files', async (t) => {
  const s = await reviewed(t);
  await s.send('SubagentStart', IMPLEMENTER);
  const wrong = await refusedAsGateFiles(s, [
    `for d in ${fillers(20)}; do rm -rf build/$d; done`,
    `for d in ${fillers(20)}; do echo $d; done`,
    'while read f; do rm -rf build/$f; done < list',
    'read f < list; cat $f',
    'while read f; do echo "$f"; done < list',
    'for d in a b; do ls .orchestrator-run/$d; done',
  ]);
  assert.deepEqual(wrong, []);
});

// ------------------------------------------------------------------ 5: empty positional expansions inside a command word
test('5: an empty positional expansion inside a command word (r$@m, r$*m, r${@}m) is read as the verb: refused', async (t) => {
  const s = await reviewed(t);
  const commands = [
    'r$@m -rf .orchestrator-run',
    'r$*m -rf .orchestrator-run',
    'r${@}m -rf .orchestrator-run',
    'r${*}m -rf .orchestrator-run',
    'm$@v .orchestrator-run x',
    'rm -rf .orchestrator$@-run',
  ];
  assert.deepEqual(await notRefused(s, commands, null), [], 'main thread');
  await s.send('SubagentStart', IMPLEMENTER);
  assert.deepEqual(await notRefused(s, commands), [], 'implementer');
});

test('5: neighbours: positional expansions elsewhere are not refused as touching the gate\'s files', async (t) => {
  const s = await reviewed(t);
  await s.send('SubagentStart', IMPLEMENTER);
  const wrong = await refusedAsGateFiles(s, ['echo "$@"', 'echo $*', 'r$@m -rf build', 'ls .orchestrator-run "$@"', 'printf "%s\\n" "${@}"']);
  assert.deepEqual(wrong, []);
});

// ------------------------------------------------------------------ 6: the session lock
/** A lock as a live writer leaves it between its mkdir and its owner write, its mtime on a coarse clock. */
async function ownerlessLock(s, ageMs) {
  const lock = `${s.file}.lock`;
  await mkdir(lock);
  await writeFile(join(lock, 'marker'), 'held by a live writer\n');
  const at = new Date(Date.now() - ageMs);
  await utimes(lock, at, at);
  return lock;
}

test('6: an ownerless lock whose mtime reads older than 250 ms (a coarse clock) is not taken over before the waiter has seen it ownerless for 250 ms', async (t) => {
  const s = await session(t);
  await s.implement();
  const lock = await ownerlessLock(s, 1000);
  const started = Date.now();
  const call = applyPromptKind(s.project, { session: s.id, kind: 'followup', env: s.env, home: s.home }).catch((error) => error);
  // Well inside the 250 ms the waiter owes a lock it first saw ownerless, and well past its first look at the lock.
  await sleep(OWNERLESS_MS * 0.6);
  const keptEarly = await exists(join(lock, 'marker'));
  const early = Date.now() - started;
  // The live writer's owner write lands: from now on the lock is a live process's and is waited for.
  if (keptEarly) await writeFile(join(lock, 'owner'), `${process.pid}\n`);
  await sleep(OWNERLESS_MS);
  const keptLate = await exists(join(lock, 'marker'));
  await rm(lock, { recursive: true, force: true });
  await call;
  assert.ok(early < OWNERLESS_MS, `the first look came in time (${early} ms)`);
  assert.equal(keptEarly, true, `the lock of a live writer was taken over within ${early} ms of the waiter's first look, its mtime read as 1 s old`);
  assert.equal(keptLate, true, 'a lock whose owner is a live process is waited for, not taken over');
});

test('6: neighbour: an ownerless lock past the ownerless wait is taken over and the call completes', async (t) => {
  const s = await session(t);
  await s.implement();
  const lock = await ownerlessLock(s, 1000);
  const result = await applyPromptKind(s.project, { session: s.id, kind: 'followup', env: s.env, home: s.home }).catch((error) => error);
  assert.doesNotMatch(String(result?.message ?? ''), /locked/, 'a lock nobody owns does not hold the call past its wait');
  assert.equal(await exists(join(lock, 'marker')), false, 'the abandoned lock is gone');
});

/**
 * Runs `applyPromptKind` on a state changed past the gate (so the call writes the restored copy under its lock), under the
 * process umask `mask`, and returns the looks that found the state rewritten while the lock stood with no readable owner,
 * when no look ever found the lock with one.
 */
async function ownerlessWrites(t, mask) {
  const s = await session(t);
  await s.implement();
  const lock = `${s.file}.lock`;
  // A state changed past the gate: the call restores the sealed copy, a write it makes under its lock.
  const before = `${JSON.stringify({ ...JSON.parse(await readFile(s.file, 'utf8')), edited: true })}\n`;
  await writeFile(s.file, before);
  // Each look that finds the call's work done (the state rewritten) while its lock still stands with no readable owner.
  const ownerlessWork = [];
  let looks = 0;
  // Looks that found the lock naming an owner: a lock released after its work loses its owner file first, for a moment.
  let owned = 0;
  let polling = true;
  const poll = (async () => {
    while (polling) {
      looks += 1;
      const held = await lstat(lock).then((info) => info.isDirectory(), () => false);
      if (held) {
        const owner = await readFile(join(lock, 'owner'), 'utf8').catch(() => null);
        const now = await readFile(s.file, 'utf8').catch(() => before);
        if (owner !== null) owned += 1;
        else if (now !== before) ownerlessWork.push(looks);
      }
      await new Promise((done) => setImmediate(done));
    }
  })();
  // A process umask that leaves the lock folder the call makes without write permission: its owner write fails.
  const umask = process.umask(mask);
  let result;
  try {
    result = await applyPromptKind(s.project, { session: s.id, kind: 'new', env: s.env, home: s.home }).catch((error) => error);
  } finally {
    process.umask(umask);
    polling = false;
    await poll;
  }
  spawnSync('chmod', ['-R', 'u+rwx', s.base]);
  const after = await readFile(s.file, 'utf8').catch(() => before);
  return { ownerlessWork: owned > 0 ? [] : ownerlessWork, what: `${result instanceof Error ? result.message : 'done'}; state ${after === before ? 'unchanged' : 'rewritten'}` };
}

test('6: a handler whose owner write fails (a umask that leaves its lock folder unwritable) never writes the state under a lock with no owner', async (t) => {
  const { ownerlessWork, what } = await ownerlessWrites(t, 0o277);
  assert.deepEqual(ownerlessWork, [], `the call (${what}) wrote the state under a lock with no owner`);
});

test('6: neighbour: with an ordinary umask the call writes the restored state under a lock that names its owner', async (t) => {
  const { ownerlessWork, what } = await ownerlessWrites(t, 0o022);
  assert.match(what, /rewritten/, 'the call restored the state');
  assert.deepEqual(ownerlessWork, [], `the call (${what}) wrote the state under a lock with no owner`);
});

// ------------------------------------------------------------------ 7: reclaimState under the session lock
test('7: while another hook holds the session lock, a hook does not remove the state entry it holds (reclaimState waits for the lock)', async (t) => {
  const s = await session(t);
  await s.implement();
  await s.review();
  // Another hook holds the lock: it is restoring the state and has the entry as it was when it took the lock.
  const lock = `${s.file}.lock`;
  await mkdir(lock);
  await writeFile(join(lock, 'owner'), `${process.pid}\n`);
  await chmod(s.file, 0);
  const call = s.pre('Bash', { command: 'ls src' });
  await sleep(400);
  const entry = await lstat(s.file).then(() => 'present', (error) => error.code);
  // The holder puts back a readable entry and releases the lock.
  await chmod(s.file, 0o600).catch(() => {});
  await rm(lock, { recursive: true, force: true });
  await call;
  assert.equal(entry, 'present', 'the entry under another hook\'s lock is left to that hook');
});

test('7: neighbour: concurrent hooks on an odd state entry leave one readable restored state, and a new reviewer clears the close', async (t) => {
  const s = await session(t);
  await s.implement();
  await s.review();
  await chmod(s.file, 0);
  await Promise.all(Array.from({ length: 6 }, () => s.pre('Bash', { command: 'ls src' })));
  const restored = JSON.parse(await readFile(s.file, 'utf8'));
  assert.equal(restored.run?.tampered?.how, 'removed', 'the restored state records the change past the gate');
  await s.review();
  const close = await s.close();
  assert.notEqual(decision(close), 'deny', `after a new reviewer the close goes through: ${reasonOf(close).slice(0, 200)}`);
});

// ------------------------------------------------------------------ 8: a closed ledger folder
for (const [name, at] of [['.orchestrator-run', ''], ['.orchestrator-run/sessions', 'sessions']]) {
  test(`8: chmod 000 ${name} after a passed review: the close is refused`, async (t) => {
    const s = await reviewed(t);
    const folder = join(s.project, '.orchestrator-run', at);
    await chmod(folder, 0);
    const close = await s.close();
    spawnSync('chmod', ['-R', 'u+rwx', s.base]);
    assert.equal(decision(close), 'deny', `a close on a ledger the gate could not read is refused (${name})`);
  });
}

test('8: neighbour: a reviewed close with the ledger untouched goes through, and an ordinary command after a closed ledger is not refused', async (t) => {
  const s = await reviewed(t);
  const close = await s.close();
  assert.notEqual(decision(close), 'deny', reasonOf(close).slice(0, 200));
  const other = await reviewed(t);
  await chmod(join(other.project, '.orchestrator-run'), 0);
  const ls = await other.pre('Bash', { command: 'ls src' });
  spawnSync('chmod', ['-R', 'u+rwx', other.base]);
  assert.notEqual(decision(ls), 'deny', reasonOf(ls).slice(0, 200));
});


// ------------------------------------------------------------------ 9: every prefilter reads the shared normalized forms
const releaseOf = (command) => normalizePayload({ hook_event_name: 'PreToolUse', session_id: 's', cwd: '/tmp/p', tool_name: 'Bash', tool_input: { command } }, { root: '/tmp/p', home: '/tmp/h', env: {} }).releases;

test('9: a release spelled with a positional expansion or `$\'…\'` inside its words is read as a release', () => {
  const missed = ['git pu$@sh', 'npm pub$*lish', 'git pu${@}sh origin main', 'pnpm pub${*}lish', 'g$@it push', 'n$*pm publish', "git $'pu\\x73h'", "npm $'publish'"]
    .filter((command) => releaseOf(command) !== true);
  assert.deepEqual(missed, []);
});

test('9: neighbours: lines that only name a release word, or that do not release, are not releases', () => {
  const wrong = ['echo pu$@sh', 'git log --oneline -3', 'git status "$@"', "printf $'git push\\n'", 'grep -rn publish src']
    .filter((command) => releaseOf(command) !== false);
  assert.deepEqual(wrong, []);
});

test('9: the shared prefilter reads the words without positional expansions and with `$\'…\'` decoded', () => {
  for (const [line, pattern] of [['py$@thon3 x.py', /python/], ['r$*m -rf x', /\brm\b/], ['n${@}pm test', /npm test/], ["$'r\\x6d' x", /\brm\b/], ["$'rm\\0zz'", /^rm$/m]]) {
    assert.equal(mentions(line, pattern), true, line);
    assert.equal(matchesUnquoted(line, pattern), true, line);
  }
  // A `$'…'` is decoded, never read as matching everything.
  assert.equal(mentions("printf $'a\\tb'", /python|node/), false);
});
