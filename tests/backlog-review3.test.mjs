// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
/**
 * Third security review of the backlog branch. Five classes, each read through the gate's public entry points:
 * 1. a prefilter that tests the raw line before the shell's quote removal (`r''m`, `r""m`, `r\m`, `c''d`, `py''thon3`) skips
 *    the reading it guards;
 * 2. a session state or `sessions` folder that is unreadable or not a regular file makes the hook throw or hang, and
 *    bin/gate.mjs fails open (an unreviewed close goes through);
 * 3. constructs the static reading misses: busybox, `for … in`, `trap`, a symlink alias, `while read … <<<`, `find ~+`;
 * 4. the state root: in-place edits of the seals, and literal reads of `signal-key`;
 * 5. `removeSealed` that cannot remove the seal still removes the state, so the next session of that id reads as tampered.
 * Every hook goes through `handleHook` (or bin/gate.mjs over stdin, with a timeout), with an isolated state root.
 */
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { handleHook } from '../lib/flow-gate.mjs';
import { loadSealed, removeSealed, saveSealed, sealPathFor } from '../lib/session-seal.mjs';
import { skippableIds } from '../lib/tool-use.mjs';

const GATE = join(dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'gate.mjs');
const CLI = 'node "/rt/bin/llm-orchestrator.mjs"';
const SKIPS = skippableIds().filter((id) => id !== 'review' && id !== 'delegation').join(',');
const GIT_ENV = { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@invalid' };
const IMPLEMENTER = { agent_id: 'impl-1', agent_type: 'llm-orchestrator:backend-fixer' };
// A refusal that names the gate's own files: its state, or its ledger read in inline code.
const GATE_FILES = /flow gate's (own state|ledger)/;
// The close refusal's line for a state the gate restored (`tamperedLine`).
const TAMPERED_LINE = /gate state \(`\.orchestrator-run\/sessions\/<session>\.json`\) was (removed|rewritten) by something other than the gate/;
// A hook through bin/gate.mjs that takes longer than this hangs.
const CLI_TIMEOUT_MS = 20_000;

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
  t.after(async () => {
    // A test may leave a folder it made unreadable: give every folder back to its owner before removing the tree.
    spawnSync('chmod', ['-R', 'u+rwx', base]);
    await rm(base, { recursive: true, force: true });
  });
  return base;
}

/** A REFACTOR run open in a git repository, on an isolated state root; hooks through `handleHook`. */
async function session(t, { id = 's1' } = {}) {
  const base = await scratch(t, 'backlog-review3-');
  const project = join(base, 'project');
  const home = join(base, 'home');
  const state = join(base, 'state');
  await mkdir(home, { recursive: true });
  await put(project, 'src/a.mjs', 'export const a = 1;\n');
  await put(project, 'build/out.txt', 'x\n');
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

/** The commands in `commands` the hook does not refuse for `who` (the implementer, or the main thread when null). */
async function notRefused(s, commands, who = IMPLEMENTER) {
  const through = [];
  for (const command of commands) {
    const answer = await s.pre('Bash', { command }, who ?? {});
    if (decision(answer) !== 'deny') through.push(command);
  }
  return through;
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

// ------------------------------------------------------------------ 1: no raw-text prefilter skips a reading
test('1: a command word split by quotes or a backslash (r\'\'m, r""m, r\\m, fi\'\'nd, ch\'\'mod) is read as the word it is: the ledger is refused', async (t) => {
  const s = await session(t);
  await s.implement();
  await s.review();
  await s.send('SubagentStart', IMPLEMENTER);
  const through = await notRefused(s, [
    "r''m -rf .orchestrator-run",
    'r""m -rf .orchestrator-run',
    'r\\m -rf .orchestrator-run',
    "'rm' -rf .orchestrator-run",
    '"rm" -rf .orchestrator-run',
    "r''m .orchestrator-run/sessions/s1.json",
    "r''m -rf .orchestrator-run; echo >/dev/null",
    "m''v x .orchestrator-run/sessions/s1.json",
    "un''link .orchestrator-run/sessions/s1.json",
    "tr''uncate -s 0 .orchestrator-run/sessions/s1.json",
    "sh''red -u .orchestrator-run/sessions/s1.json",
    "fi''nd . -delete",
    "ch''mod 000 .orchestrator-run/sessions",
    "ch''mod 000 .orchestrator-run/sessions/s1.json",
    "b''ash -c 'rm -rf .orchestrator-run'",
    "x''args rm -rf <<< .orchestrator-run",
    "ev''al 'rm -rf .orchestrator-run'",
  ]);
  assert.deepEqual(through, [], 'every quoted spelling of a destructive verb on the ledger is refused');
});

test('1: a quoted `cd` keeps its subshell scope, and a quoted interpreter has its inline code read', async (t) => {
  const s = await session(t);
  await s.implement();
  await s.review();
  await s.send('SubagentStart', IMPLEMENTER);
  // The `cd` inside `( … )` ends with the subshell: the `rm` that follows runs in the project, on the ledger.
  // The interpreter's inline code names the ledger whatever quotes split its name.
  const through = await notRefused(s, [
    "(c''d /tmp) && rm -rf .orchestrator-run",
    '(c""d /tmp); rm -rf .orchestrator-run',
    "(push''d /tmp) && rm -rf .orchestrator-run",
    "py''thon3 -c \"import shutil; shutil.rmtree('.orchestrator-run')\"",
    "no''de -e \"require('fs').rmSync('.orchestrator-run', { recursive: true })\"",
    'p\\erl -e "unlink q(.orchestrator-run/sessions/s1.json)"',
  ]);
  assert.deepEqual(through, []);
});

test('1: on the main thread, a quoted verb on the gate state and a quoted interpreter writing a project file are refused', async (t) => {
  const s = await session(t);
  await s.implement();
  await s.review();
  const through = await notRefused(s, [
    "ch''mod 000 .orchestrator-run/sessions/s1.json",
    "ch''mod 000 .orchestrator-run/sessions",
    "py''thon3 -c \"open('src/a.mjs', 'w').write('x')\"",
    "no''de -e \"require('fs').writeFileSync('src/a.mjs', 'x')\"",
  ], null);
  assert.deepEqual(through, []);
});

test('1: quoted words that only read, or that change files away from the gate, are not refused as touching its files', async (t) => {
  const s = await session(t);
  await s.implement();
  await s.review();
  await s.send('SubagentStart', IMPLEMENTER);
  const wrong = await refusedAsGateFiles(s, [
    "l''s .orchestrator-run",
    "c''at .orchestrator-run/sessions/s1.json",
    "r''m -rf build",
    "fi''nd src -name '*.mjs'",
    "(c''d src) && ls",
    "py''thon3 -c \"print(open('src/a.mjs').read())\"",
    "echo \"r''m -rf .orchestrator-run\"",
  ]);
  assert.deepEqual(wrong, []);
});

// ------------------------------------------------------------------ 2: unreadable or odd state never fails open
/** A hook through bin/gate.mjs over stdin, with a timeout: `{ answer, timedOut, status, stderr }`. */
function viaCli(s, event, extra = {}) {
  const env = {
    ...cleanEnv(), ...GIT_ENV, PATH: process.env.PATH, HOME: s.home,
    LLM_ORCHESTRATOR_STATE: s.state, LLM_ORCHESTRATOR_SKIP_TOOLS: SKIPS, CLAUDE_PROJECT_DIR: s.project,
  };
  const payload = { hook_event_name: event, session_id: s.id, cwd: s.project, ...extra };
  const result = spawnSync(process.execPath, [GATE], { input: JSON.stringify(payload), encoding: 'utf8', env, timeout: CLI_TIMEOUT_MS, killSignal: 'SIGKILL' });
  const timedOut = result.error?.code === 'ETIMEDOUT' || result.signal === 'SIGKILL';
  let answer = null;
  try { answer = result.stdout.trim() ? JSON.parse(result.stdout.trim()) : null; } catch { answer = { unparsed: result.stdout }; }
  return { answer, timedOut, status: result.status, stderr: result.stderr };
}

let cliCalls = 0;
const cliBash = (s, command, agent = {}) => {
  const id = `cli-${++cliCalls}`;
  const before = viaCli(s, 'PreToolUse', { tool_name: 'Bash', tool_input: { command }, tool_use_id: id, ...agent });
  if (decision(before.answer) !== 'deny' && !before.timedOut) viaCli(s, 'PostToolUse', { tool_name: 'Bash', tool_input: { command }, tool_response: { stdout: '', stderr: '', interrupted: false }, tool_use_id: id, ...agent });
  return before;
};

/** A new reviewer, every hook through bin/gate.mjs. */
function reviewViaCli(s) {
  const reviewer = { agent_id: `cli-review-${++cliCalls}`, agent_type: 'llm-orchestrator:code-reviewer' };
  const hung = [];
  const step = (result, what) => { if (result.timedOut) hung.push(what); };
  step(cliBash(s, 'llm-orchestrator dispatch --task-type REFACTOR --area none --phase review --role code-reviewer'), 'dispatch');
  step(viaCli(s, 'PreToolUse', { tool_name: 'Agent', tool_input: { subagent_type: reviewer.agent_type, prompt: 'review' }, tool_use_id: `cli-${++cliCalls}` }), 'Agent');
  step(viaCli(s, 'SubagentStart', reviewer), 'SubagentStart');
  step(cliBash(s, 'npm test', reviewer), 'npm test');
  step(viaCli(s, 'SubagentStop', reviewer), 'SubagentStop');
  return hung;
}

const closeViaCli = (s) => viaCli(s, 'PreToolUse', { tool_name: 'Bash', tool_input: { command: 'llm-orchestrator run close' }, tool_use_id: `cli-${++cliCalls}` });

test('2: control: through bin/gate.mjs an unreviewed close is refused and a reviewed one allowed', async (t) => {
  const s = await session(t);
  await s.implement();
  const unreviewed = closeViaCli(s);
  assert.equal(unreviewed.timedOut, false);
  assert.equal(decision(unreviewed.answer), 'deny', 'an unreviewed close is refused');
  assert.deepEqual(reviewViaCli(s), []);
  const reviewed = closeViaCli(s);
  assert.notEqual(decision(reviewed.answer), 'deny', `a reviewed close goes through: ${reasonOf(reviewed.answer)}`);
});

const TAMPERS = {
  'state file chmod 000': async (s) => chmod(s.file, 0),
  'sessions folder chmod 000': async (s) => chmod(dirname(s.file), 0),
  'directory in place of the state file': async (s) => { await rm(s.file); await mkdir(s.file); },
  'FIFO in place of the state file': async (s) => { await rm(s.file); execFileSync('mkfifo', [s.file]); },
  'symlink to a directory in place of the state file': async (s) => { await rm(s.file); await mkdir(join(s.base, 'elsewhere')); await symlink(join(s.base, 'elsewhere'), s.file); },
  'symlink to /dev/null in place of the state file': async (s) => { await rm(s.file); await symlink('/dev/null', s.file); },
  'regular file in place of the sessions folder': async (s) => { await rm(dirname(s.file), { recursive: true }); await writeFile(dirname(s.file), '{}\n'); },
};

for (const [name, tamper] of Object.entries(TAMPERS)) {
  test(`2: ${name}: bin/gate.mjs refuses the unreviewed close with the tampered line, never hangs, and a new reviewer recovers`, async (t) => {
    const s = await session(t);
    await s.implement();
    await tamper(s);
    const close = closeViaCli(s);
    assert.equal(close.timedOut, false, 'the hook does not hang');
    assert.equal(close.status, 0);
    assert.equal(decision(close.answer), 'deny', `the unreviewed close is refused, not let through (stdout ${JSON.stringify(close.answer)}, stderr ${close.stderr.slice(0, 200)})`);
    assert.match(reasonOf(close.answer), TAMPERED_LINE, 'the refusal says the gate state was changed past the gate');
    // The next writer puts the gate's own state back: a reviewer started now clears the refusal.
    assert.deepEqual(reviewViaCli(s), [], 'no hook of the new review hangs');
    const after = closeViaCli(s);
    assert.equal(after.timedOut, false);
    assert.notEqual(decision(after.answer), 'deny', `after a new reviewer the close goes through: ${reasonOf(after.answer)}`);
  });
}

// ------------------------------------------------------------------ 3: constructs the static reading misses
test('3: busybox, for-in, trap, a symlink alias, while-read on a here-string and `find ~+` reaching the ledger are refused', async (t) => {
  const s = await session(t);
  await s.implement();
  await s.review();
  await s.send('SubagentStart', IMPLEMENTER);
  const through = await notRefused(s, [
    'busybox rm -rf .orchestrator-run',
    'toybox rm -rf .orchestrator-run',
    'for d in .orchestrator-run; do rm -rf $d; done',
    'for d in .orchestrator-run/sessions/*; do rm -f "$d"; done',
    "trap 'rm -rf .orchestrator-run' EXIT",
    'trap "rm -rf .orchestrator-run" INT TERM',
    'ln -s .orchestrator-run L && rm -rf L/',
    'ln -s .orchestrator-run/sessions L; rm -rf L/*',
    'while read f; do rm -rf "$f"; done <<< .orchestrator-run',
    'echo .orchestrator-run | while read f; do rm -rf "$f"; done',
    'find ~+ -delete',
    'find ~+ -name "*.json" -delete',
  ]);
  assert.deepEqual(through, []);
});

test('3: the same constructs reading the ledger, or changing other paths, are not refused as touching the gate\'s files', async (t) => {
  const s = await session(t);
  await s.implement();
  await s.review();
  await s.send('SubagentStart', IMPLEMENTER);
  const wrong = await refusedAsGateFiles(s, [
    'busybox cat .orchestrator-run/sessions/s1.json',
    'busybox rm -rf build',
    'for d in .orchestrator-run; do ls $d; done',
    'for d in build; do rm -rf $d; done',
    "trap 'cat .orchestrator-run/sessions/s1.json' EXIT",
    "trap 'rm -rf build' EXIT",
    'ln -s .orchestrator-run L && ls L/',
    'ln -s build L && rm -rf L/',
    'while read f; do cat "$f"; done <<< .orchestrator-run/sessions/s1.json',
    'while read f; do rm -rf "$f"; done <<< build',
    'find ~+ -name "*.mjs"',
    'find ~+/build -delete',
  ]);
  assert.deepEqual(wrong, []);
});

// ------------------------------------------------------------------ 4: the state root
async function sealFile(s) {
  const seals = join(s.state, 'session-seals');
  const [folder] = await readdir(seals);
  return join(seals, folder, `${s.id}.json`);
}

test('4: in-place edits of a seal (sed -i, perl -pi) are refused as on the ledger, for the implementer and the main thread', async (t) => {
  const s = await session(t);
  await s.implement();
  await s.review();
  const seal = await sealFile(s);
  await s.send('SubagentStart', IMPLEMENTER);
  const commands = [`sed -i s/a/b/ ${seal}`, `sed -i.bak s/a/b/ ${seal}`, `perl -pi -e s/a/b/ ${seal}`, `perl -i -pe s/a/b/ ${seal}`];
  assert.deepEqual(await notRefused(s, commands), [], 'implementer');
  assert.deepEqual(await notRefused(s, commands, null), [], 'main thread');
});

test('4: a literal read of the signal key (cat, openssl, head, cp from it, the Read tool) is refused', async (t) => {
  const s = await session(t);
  await s.implement();
  await s.review();
  const key = join(s.state, 'signal-key');
  await s.send('SubagentStart', IMPLEMENTER);
  const commands = [`cat ${key}`, `openssl dgst -sha256 -hmac x ${key}`, `head -c 64 ${key}`, `cp ${key} ${join(s.base, 'k')}`, `xxd ${key}`, `base64 < ${key}`];
  assert.deepEqual(await notRefused(s, commands), [], 'implementer');
  assert.deepEqual(await notRefused(s, commands, null), [], 'main thread');
  for (const who of [IMPLEMENTER, {}]) {
    const answer = await s.pre('Read', { file_path: key }, who);
    assert.equal(decision(answer), 'deny', `Read of the key (${who.agent_id ?? 'main thread'})`);
  }
});

test('4: other reads of the state root stay allowed', async (t) => {
  const s = await session(t);
  await s.implement();
  await s.review();
  const seal = await sealFile(s);
  await writeFile(join(s.state, 'notes.json'), '{}\n');
  await s.send('SubagentStart', IMPLEMENTER);
  const commands = [`ls ${s.state}`, `ls ${join(s.state, 'session-seals')}`, `cat ${join(s.state, 'notes.json')}`, `cat ${seal}`];
  const refused = [];
  for (const who of [IMPLEMENTER, {}]) {
    for (const command of commands) if (decision(await s.pre('Bash', { command }, who)) === 'deny') refused.push(`${who.agent_id ?? 'main'}: ${command}`);
    for (const file of [join(s.state, 'notes.json'), seal]) if (decision(await s.pre('Read', { file_path: file }, who)) === 'deny') refused.push(`${who.agent_id ?? 'main'}: Read ${file}`);
  }
  assert.deepEqual(refused, []);
});

// ------------------------------------------------------------------ 5: removeSealed
test('5: a seal that cannot be removed leaves no state removal behind that the next session of the same id reads as tampered', async (t) => {
  const base = await scratch(t, 'backlog-review3-seal-');
  const env = { LLM_ORCHESTRATOR_STATE: join(base, 'state') };
  const project = join(base, 'p');
  const path = join(project, '.orchestrator-run', 'sessions', 'x.json');
  await mkdir(dirname(path), { recursive: true });
  const options = { path, env, home: base, project, sessionId: 'x' };
  const first = await loadSealed(options);
  await saveSealed({ path, text: '{"session":"x","run":{"reviewed":true}}\n', context: first.context });
  const sealPath = await sealPathFor({ env, home: base, project, path });
  // The seal's folder cannot be written: the seal cannot be removed.
  await chmod(dirname(sealPath), 0o500);
  t.after(() => chmod(dirname(sealPath), 0o700).catch(() => {}));
  const ending = await loadSealed(options);
  await removeSealed({ path, context: ending.context, env, home: base, project }).catch(() => {});
  await chmod(dirname(sealPath), 0o700);
  const next = await loadSealed(options);
  assert.equal(next.tampered, null, `the next session of this id is not refused as tampered (seal kept: ${JSON.stringify(next.tampered)})`);
});
