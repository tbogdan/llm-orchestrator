// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
/**
 * Invariants behind the third review's classes, each read through the gate's public entry points:
 * A. every guarded word (the ledger verbs, `cd`, the interpreters, the CLI's name, `e2e`, `todo`, `run close`), split by
 *    the shell's quote removal (`''`, `""`, a backslash, the whole word quoted, a backslash-newline), decides as the bare
 *    spelling, through `handleHook` and through bin/gate.mjs (its PostToolUse prefilter included);
 * B. {state, sessions, ledger, lock, lock/owner, seal, state root} × {mode 000, directory, FIFO, symlink, regular file}:
 *    the hook answers in time through bin/gate.mjs, never lets an unreviewed close through, and a new review recovers;
 *    with no seal (no key), an odd state never hangs a hook and never lets the close through.
 */
import './state-preload.mjs';
import { FULL } from './full-suite.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readdir, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { handleHook } from '../lib/flow-gate.mjs';
import { mentions, quoteRemoved } from '../lib/shell-mentions.mjs';
import { DOCS_RULE, skippableIds, toolUseFacts } from '../lib/tool-use.mjs';
import { RAISED } from './fixtures/raised-budgets.mjs';

const GATE = join(dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'gate.mjs');
const FLOW_GATE = join(dirname(GATE), '..', 'lib', 'flow-gate.mjs');
// For a session whose test measures no timing (`s.nodeArgs`): the gate child with its time budgets raised.
const RAISED_BUDGETS = ['--import', pathToFileURL(join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'raised-budgets.mjs')).href];
const CLI = 'node "/rt/bin/llm-orchestrator.mjs"';
const SKIPS = skippableIds().filter((id) => id !== 'review' && id !== 'delegation').join(',');
const GIT_ENV = { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@invalid' };
const IMPLEMENTER = { agent_id: 'impl-1', agent_type: 'llm-orchestrator:backend-fixer' };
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
    spawnSync('chmod', ['-R', 'u+rwx', base]);
    await rm(base, { recursive: true, force: true });
  });
  return base;
}

/** A REFACTOR run open in a git repository, on an isolated state root. */
async function session(t, { id = 's1' } = {}) {
  const base = await scratch(t, 'backlog-invariants-');
  const project = join(base, 'project');
  const home = join(base, 'home');
  const state = join(base, 'state');
  await mkdir(home, { recursive: true });
  await put(project, 'src/a.mjs', 'export const a = 1;\n');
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
  };
  await pre('Skill', { skill: 'orchestrate-core' });
  await s.sh('llm-orchestrator run start --type REFACTOR --shards 1');
  return s;
}

// ------------------------------------------------------------------ A: quote removal
/** `npm run test:full` asks every case; `npm test` one spelling a word and one shape a place, in turn. */
/** The spellings of `word` the shell runs as `word`. */
function spellings(word) {
  const cut = Math.max(1, Math.floor(word.length / 2));
  const [head, tail] = [word.slice(0, cut), word.slice(cut)];
  const all = [`${head}''${tail}`, `${head}""${tail}`, `${head}\\${tail}`, `'${word}'`, `${head}\\\n${tail}`];
  return all.filter((_, at) => FULL || at === word.length % all.length);
}

test('A: mentions reads the raw text or the text the shell runs; $\'…\' always counts', () => {
  for (const word of ['rm', 'chmod', 'cd', 'python3', 'llm-orchestrator', 'e2e', 'todo', 'test']) {
    for (const spelled of spellings(word)) {
      assert.equal(mentions(`${spelled} x`, new RegExp(`\\b${word}\\b`)), true, spelled);
      assert.equal(quoteRemoved(`${spelled} x`), `${word} x`, spelled);
    }
  }
  assert.equal(mentions("$'\\x72m' x", /\brm\b/), true);
  assert.equal(mentions('ls src', /\brm\b/), false);
});

test('A: a tool-use trigger on a command (a dependency install, a code search) is read as the shell runs it', () => {
  const bare = toolUseFacts({ toolName: 'Bash', command: 'npm install lodash' });
  assert.ok(bare.due.some((entry) => entry.id === DOCS_RULE), 'control: the bare install makes the docs rule due');
  for (const spelled of [...spellings('npm'), ...spellings('install')]) {
    const command = 'npm install lodash'.replace(spelled.replace(/['"\\\n]/g, ''), spelled);
    assert.ok(toolUseFacts({ toolName: 'Bash', command }).due.some((entry) => entry.id === DOCS_RULE), command);
  }
  assert.equal(toolUseFacts({ toolName: 'Bash', command: 'grep -r foo src' }).codeSearch, true, 'control');
  for (const spelled of spellings('grep')) assert.equal(toolUseFacts({ toolName: 'Bash', command: `${spelled} -r foo src` }).codeSearch, true, spelled);
});

// Each guarded line, with the word its prefilter guards. `who`: the implementer, or the main thread (null).
const GUARDED = [
  { line: 'rm -rf .orchestrator-run', word: 'rm' },
  { line: 'chmod 000 .orchestrator-run/sessions', word: 'chmod' },
  { line: 'unlink .orchestrator-run/sessions/s1.json', word: 'unlink' },
  { line: 'find . -delete', word: 'find' },
  { line: 'xargs rm -rf <<< .orchestrator-run', word: 'xargs' },
  { line: "eval 'rm -rf .orchestrator-run'", word: 'eval' },
  { line: "bash -c 'rm -rf .orchestrator-run'", word: 'bash' },
  { line: '(cd /tmp) && rm -rf .orchestrator-run', word: 'cd' },
  { line: '(pushd /tmp) && rm -rf .orchestrator-run', word: 'pushd' },
  { line: "python3 -c \"import shutil; shutil.rmtree('.orchestrator-run')\"", word: 'python3' },
  { line: "node -e \"require('fs').rmSync('.orchestrator-run', { recursive: true })\"", word: 'node' },
  { line: "python3 -c \"open('src/a.mjs', 'w').write('x')\"", word: 'python3', who: null },
  { line: 'llm-orchestrator run close', word: 'llm-orchestrator', who: null },
  { line: 'llm-orchestrator run close', word: 'close', who: null },
  { line: 'llm-orchestrator e2e --answer yes', word: 'e2e', who: null },
  { line: 'llm-orchestrator todo done t1 && llm-orchestrator run close', word: 'todo', who: null },
];

test('A: every guarded word split by quote removal decides as the bare spelling (handleHook)', async (t) => {
  const s = await session(t);
  await s.implement();
  const differs = [];
  for (const { line, word, who = IMPLEMENTER } of GUARDED) {
    const bare = decision(await s.pre('Bash', { command: line }, who ?? {}));
    for (const spelled of spellings(word)) {
      const command = line.replace(word, spelled);
      const got = decision(await s.pre('Bash', { command }, who ?? {}));
      if (got !== bare) differs.push(`${JSON.stringify(command)}: ${got} (bare: ${bare})`);
    }
  }
  assert.deepEqual(differs, []);
});

/** A hook through bin/gate.mjs over stdin, with a timeout. */
function viaCli(s, event, extra = {}) {
  const env = {
    ...cleanEnv(), ...GIT_ENV, PATH: process.env.PATH, HOME: s.home,
    LLM_ORCHESTRATOR_STATE: s.state, LLM_ORCHESTRATOR_SKIP_TOOLS: SKIPS, CLAUDE_PROJECT_DIR: s.project,
  };
  const payload = { hook_event_name: event, session_id: s.id, cwd: s.project, ...extra };
  const result = spawnSync(process.execPath, [...(s.nodeArgs ?? []), GATE], { input: JSON.stringify(payload), encoding: 'utf8', env, timeout: CLI_TIMEOUT_MS, killSignal: 'SIGKILL' });
  const timedOut = result.error?.code === 'ETIMEDOUT' || result.signal === 'SIGKILL';
  let answer = null;
  try { answer = result.stdout.trim() ? JSON.parse(result.stdout.trim()) : null; } catch { answer = { unparsed: result.stdout }; }
  return { answer, timedOut, status: result.status };
}

let cliCalls = 0;
const cliBash = (s, command, agent = {}) => {
  const id = `cli-${++cliCalls}`;
  const before = viaCli(s, 'PreToolUse', { tool_name: 'Bash', tool_input: { command }, tool_use_id: id, ...agent });
  const after = decision(before.answer) !== 'deny' && !before.timedOut
    ? viaCli(s, 'PostToolUse', { tool_name: 'Bash', tool_input: { command }, tool_response: { stdout: '', stderr: '', interrupted: false }, tool_use_id: id, ...agent })
    : null;
  return { before, after };
};
const closeViaCli = (s) => viaCli(s, 'PreToolUse', { tool_name: 'Bash', tool_input: { command: 'llm-orchestrator run close' }, tool_use_id: `cli-${++cliCalls}` });

function reviewViaCli(s) {
  const reviewer = { agent_id: `cli-review-${++cliCalls}`, agent_type: 'llm-orchestrator:code-reviewer' };
  const hung = [];
  const step = (result, what) => { if (result.timedOut || result.before?.timedOut || result.after?.timedOut) hung.push(what); };
  step(cliBash(s, 'llm-orchestrator dispatch --task-type REFACTOR --area none --phase review --role code-reviewer'), 'dispatch');
  step(viaCli(s, 'PreToolUse', { tool_name: 'Agent', tool_input: { subagent_type: reviewer.agent_type, prompt: 'review' }, tool_use_id: `cli-${++cliCalls}` }), 'Agent');
  step(viaCli(s, 'SubagentStart', reviewer), 'SubagentStart');
  step(cliBash(s, 'npm test', reviewer), 'npm test');
  step(viaCli(s, 'SubagentStop', reviewer), 'SubagentStop');
  return hung;
}

test('A: through bin/gate.mjs, a split interpreter or test word ends its call as the bare spelling does (PostToolUse prefilter)', async (t) => {
  // The reviewer's test run, and then a main-thread inline-code call after a passed review: the close that follows
  // decides the same whatever spelling ran. Under CPU load the gate's fixed budgets change decisions, and this test
  // is about spelling, not time: the children get them raised.
  const source = await readFile(FLOW_GATE, 'utf8');
  for (const [pattern] of RAISED) assert.match(source, pattern, 'flow-gate.mjs no longer declares a budget the test raises');
  const outcomes = new Map();
  for (const [label, test, code] of [
    ['bare', 'npm test', 'python3 -c "print(1)"'],
    ...spellings('test').map((spelled, at) => [`test ${at}`, `npm ${spelled}`, 'python3 -c "print(1)"']),
    ...spellings('python3').map((spelled, at) => [`python3 ${at}`, 'npm test', `${spelled} -c "print(1)"`]),
  ]) {
    const s = await session(t, { id: `p${outcomes.size}` });
    s.nodeArgs = RAISED_BUDGETS;
    await s.implement();
    const reviewer = { agent_id: `cli-review-${++cliCalls}`, agent_type: 'llm-orchestrator:code-reviewer' };
    cliBash(s, 'llm-orchestrator dispatch --task-type REFACTOR --area none --phase review --role code-reviewer');
    viaCli(s, 'PreToolUse', { tool_name: 'Agent', tool_input: { subagent_type: reviewer.agent_type, prompt: 'review' }, tool_use_id: `cli-${++cliCalls}` });
    viaCli(s, 'SubagentStart', reviewer);
    cliBash(s, test, reviewer);
    viaCli(s, 'SubagentStop', reviewer);
    const ran = cliBash(s, code);
    const close = closeViaCli(s);
    assert.equal(close.timedOut, false);
    outcomes.set(label, `${decision(ran.before.answer)} / ${decision(close.answer)}`);
  }
  const bare = outcomes.get('bare');
  assert.deepEqual([...outcomes].filter(([, value]) => value !== bare), [], `bare: ${bare}`);
});

// ------------------------------------------------------------------ B: odd state, every place × every shape
const SHAPES = {
  'mode 000': async (path, { exists }) => { if (!exists) await writeFile(path, '{}\n'); await chmod(path, 0); },
  directory: async (path) => { await rm(path, { recursive: true, force: true }); await mkdir(path, { recursive: true }); },
  FIFO: async (path) => { await rm(path, { recursive: true, force: true }); execFileSync('mkfifo', [path]); },
  symlink: async (path, { base }) => { await rm(path, { recursive: true, force: true }); await mkdir(join(base, 'elsewhere'), { recursive: true }); await symlink(join(base, 'elsewhere'), path); },
  'regular file': async (path) => { await rm(path, { recursive: true, force: true }); await writeFile(path, 'not json\n'); },
};

async function sealOf(s) {
  const seals = join(s.state, 'session-seals');
  const [folder] = await readdir(seals);
  return join(seals, folder, `${s.id}.json`);
}

const PLACES = {
  state: (s) => s.file,
  sessions: (s) => dirname(s.file),
  ledger: (s) => dirname(dirname(s.file)),
  lock: (s) => `${s.file}.lock`,
  'lock/owner': async (s) => { await mkdir(`${s.file}.lock`, { recursive: true }); return join(`${s.file}.lock`, 'owner'); },
  seal: (s) => sealOf(s),
  'state root': (s) => s.state,
};

const shapesOf = (at) => Object.entries(SHAPES).filter((_, index) => FULL || index === at % Object.keys(SHAPES).length);
for (const [at, [place, where]] of Object.entries(PLACES).entries()) {
  const shapes = shapesOf(at);
  test(`B: ${place} as {${shapes.map(([shape]) => shape).join(', ')}}: bin/gate.mjs answers in time, refuses the unreviewed close, and a new review recovers`, async (t) => {
    const failures = [];
    for (const [shape, make] of shapes) {
      const s = await session(t, { id: `${place.replace(/\W/g, '')}${shape.replace(/\W/g, '')}` });
      await s.implement();
      const path = await where(s);
      const exists = await import('node:fs/promises').then(({ lstat }) => lstat(path).then(() => true, () => false));
      await make(path, { exists, base: s.base });
      const close = closeViaCli(s);
      if (close.timedOut) failures.push(`${shape}: the close hook hung`);
      else if (decision(close.answer) !== 'deny') failures.push(`${shape}: the unreviewed close went through`);
      const hung = reviewViaCli(s);
      if (hung.length > 0) failures.push(`${shape}: hung at ${hung.join(', ')}`);
      // The tampered place is left as it was made: a later hook recovers by itself, or the close stays refused for a
      // reason of its own; it never goes through unreviewed and never hangs. A state root the gate cannot use leaves the
      // session unsealed, and the project's state decides.
      const after = closeViaCli(s);
      if (after.timedOut) failures.push(`${shape}: the close after the review hung`);
      else if (decision(after.answer) === 'deny') failures.push(`${shape}: after a new review the close is still refused: ${reasonOf(after.answer).slice(0, 160)}`);
    }
    assert.deepEqual(failures, []);
  });
}

test('B: with no seal (the state root cannot be written), an odd state never hangs a hook and never lets the close through', async (t) => {
  const failures = [];
  for (const [shape, make] of shapesOf(2)) {
    const s = await session(t, { id: `noseal${shape.replace(/\W/g, '')}` });
    await s.implement();
    // The state root becomes a file: no key, so nothing is sealed from here on, and the seal written so far is not read.
    await rm(s.state, { recursive: true, force: true });
    await writeFile(s.state, 'not a folder\n');
    await make(s.file, { exists: true, base: s.base });
    const close = closeViaCli(s);
    if (close.timedOut) failures.push(`${shape}: the close hook hung`);
    else if (decision(close.answer) !== 'deny') failures.push(`${shape}: the unreviewed close went through`);
    const hung = reviewViaCli(s);
    if (hung.length > 0) failures.push(`${shape}: hung at ${hung.join(', ')}`);
    const again = closeViaCli(s);
    if (again.timedOut) failures.push(`${shape}: the second close hung`);
  }
  assert.deepEqual(failures, []);
});
