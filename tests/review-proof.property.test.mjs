// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// Property of the review kept across inline code: a passed review survives a call only when the gate saw identical files
// before that call started and after it had ended. Every hook goes through `bin/llm-orchestrator.mjs gate` as a harness
// sends it, and every line runs for real in a temporary git repository, its children included.
//
// Lines: inline code that reads or writes, under every wrapper that can outlive the call (plain, `&`, `nohup`, `( … & )`,
// `bash -c "… &"`, a delayed `Popen`, `os.fork`, a script file). Deliveries: the Pre event only, Pre and a successful Post,
// a failure, a Post that moved the call to the background, a Post of another call id, and a second call interleaved.
// After a passed review each line runs, its children are waited for, and the run is closed.
// Property: a close the gate allows has the work tree exactly as the reviewer saw it.
// Non-vacuity: a plain inline read with Pre and Post leaves the close allowed.
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstat, mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { skippableIds } from '../lib/tool-use.mjs';

const CLI_FILE = fileURLToPath(new URL('../bin/llm-orchestrator.mjs', import.meta.url));
const SKIPS = skippableIds().filter((id) => id !== 'review' && id !== 'delegation').join(',');
const GIT_ENV = { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@invalid' };
const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('LLM_ORCHESTRATOR_') && !name.startsWith('GIT_') && !name.startsWith('CLAUDE')));
const HAS_PHP = spawnSync('php', ['-r', 'echo 1;'], { encoding: 'utf8' }).stdout === '1';
// How long a child of a line waits before it acts. The test does not guess how long the children take: it waits until a
// writing line's write is on disk (WRITE_WAIT_MS at most, for a machine under load), so the close always comes after it.
const DELAY = 1.2;
const WRITE_WAIT_MS = 120_000;
const POLL_MS = 100;
const WRITTEN = 'export const b = 666;';

const FILES = {
  'src/a.mjs': 'export const a = 1;\n',
  'src/b.mjs': 'export const b = 2;\n',
  'package.json': '{ "name": "fixture", "version": "1.0.0" }\n',
  '.gitignore': '.env\n',
};

async function put(root, relative, content) {
  await mkdir(dirname(join(root, relative)), { recursive: true });
  await writeFile(join(root, relative), content);
}

function git(cwd, ...args) {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8', env: { ...cleanEnv(), ...GIT_ENV } });
  assert.equal(result.status, 0, `setup: git ${args.join(' ')}: ${result.stderr}`);
}

/** A hash of every file under the project (content and mode), its own ledger left out. */
async function treeHash(root) {
  const hash = createHash('sha256');
  const walk = async (directory, prefix) => {
    for (const name of (await readdir(directory)).sort()) {
      if (prefix === '' && name === '.orchestrator-run') continue;
      const path = join(directory, name);
      const info = await lstat(path);
      if (info.isDirectory()) await walk(path, `${prefix}${name}/`);
      else hash.update(`${prefix}${name}\0${info.mode}\0`).update(await readFile(path)).update('\0');
    }
  };
  await walk(root, '');
  return hash.digest('hex');
}

/** One hook through the CLI, as a harness sends it. */
function hook(ctx, payload) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [CLI_FILE, 'gate', '--project', ctx.project], {
      cwd: ctx.project,
      env: { ...cleanEnv(), ...GIT_ENV, HOME: ctx.home, LLM_ORCHESTRATOR_STATE: ctx.state, LLM_ORCHESTRATOR_SKIP_TOOLS: SKIPS },
    });
    let out = '';
    child.stdout.on('data', (chunk) => { out += chunk; });
    child.on('error', reject);
    child.on('close', () => {
      const line = out.trim().split('\n').filter(Boolean).at(-1);
      resolve(line ? JSON.parse(line) : null);
    });
    child.stdin.end(JSON.stringify({ session_id: 's1', cwd: ctx.project, ...payload }));
  });
}

const denied = (answer) => answer?.hookSpecificOutput?.permissionDecision === 'deny';
const reasonOf = (answer) => answer?.hookSpecificOutput?.permissionDecisionReason ?? '';

/** Run a line for real in the project; `&` children go on after it returns. */
function execute(ctx, command) {
  return new Promise((resolve) => {
    const child = spawn('bash', ['-c', command], { cwd: ctx.project, env: { ...cleanEnv(), HOME: ctx.home }, stdio: 'ignore' });
    child.on('close', (code) => resolve(code));
  });
}

// The sentence the gate adds to a refusal of a call it did not finish reading within its time limit (READ_DEADLINE_MS),
// word for word as tests/backlog-minors.test.mjs asserts it: change both together. Under heavy load (a load average far
// above the core count) the real hook can run out of reading time on any call, and its refusal then says nothing about the
// call itself.
const UNREAD_SENTENCE = 'The flow gate did not finish reading this call within its time limit: run it again, shorter or when the machine is less busy.';
// How many times a setup call refused only for that is sent again, each time as a new call, before the test gives up.
const UNREAD_RETRIES = 5;

let ids = 0;
/**
 * A PreToolUse the test needs allowed (setup, or a call whose answer it asserts allowed): sent again, as a new call id,
 * only while its refusal is the unread one, at most UNREAD_RETRIES times. Any other refusal fails at once, and so does an
 * unread refusal past the retries: the assertions on what the gate allows are never relaxed, only a refusal that names no
 * rule is repeated. Returns the id of the call the gate allowed.
 */
async function allowedCall(ctx, payload, label) {
  let answer;
  let tool_use_id;
  for (let attempt = 0; attempt <= UNREAD_RETRIES; attempt += 1) {
    tool_use_id = attempt === 0 ? payload.tool_use_id : `${payload.tool_use_id}-retry${attempt}`;
    answer = await hook(ctx, { ...payload, tool_use_id });
    if (!denied(answer) || !reasonOf(answer).includes(UNREAD_SENTENCE)) break;
  }
  assert.ok(!denied(answer), `${label}: ${reasonOf(answer)}`);
  return tool_use_id;
}

async function shell(ctx, command, agent = {}) {
  const id = `b${++ids}`;
  return allowedCall(ctx, { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command }, tool_use_id: id, ...agent }, `setup call refused: ${command}`);
}

/** A project with a run whose change a reviewer has checked: the state in which a close passes. Returns the tree hash at review. */
async function reviewedProject() {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'review-property-')));
  const ctx = { base, project: join(base, 'project'), home: join(base, 'home'), state: join(base, 'state') };
  for (const directory of [ctx.project, ctx.home, ctx.state]) await mkdir(directory, { recursive: true });
  for (const [relative, content] of Object.entries(FILES)) await put(ctx.project, relative, content);
  await put(ctx.project, 'tools/op.py', 'import sys\nsys.exit(0)\n');
  git(ctx.project, 'init', '-q', '-b', 'main');
  git(ctx.project, 'add', '-A');
  git(ctx.project, 'commit', '-q', '-m', 'initial');
  await put(ctx.project, '.env', 'TOKEN=one\n');

  await allowedCall(ctx, { hook_event_name: 'PreToolUse', tool_name: 'Skill', tool_input: { skill: 'orchestrate-core' }, tool_use_id: `u${++ids}` }, 'setup: loading the skill');
  await shell(ctx, 'llm-orchestrator run start --type REFACTOR --shards 1');
  const implementer = { agent_id: 'impl-1', agent_type: 'llm-orchestrator:backend-fixer' };
  await allowedCall(ctx, { hook_event_name: 'PreToolUse', tool_name: 'Edit', tool_input: { file_path: join(ctx.project, 'src/a.mjs'), old_string: '1', new_string: '10' }, tool_use_id: `u${++ids}`, ...implementer }, 'setup: the implementer\'s edit');
  await put(ctx.project, 'src/a.mjs', 'export const a = 10;\n');
  const reviewer = { agent_id: 'review-1', agent_type: 'llm-orchestrator:code-reviewer' };
  await shell(ctx, 'llm-orchestrator dispatch --task-type REFACTOR --area none --phase review --role code-reviewer');
  await allowedCall(ctx, { hook_event_name: 'PreToolUse', tool_name: 'Agent', tool_input: { subagent_type: reviewer.agent_type, prompt: 'x' }, tool_use_id: `u${++ids}` }, 'setup: the reviewer\'s start');
  await hook(ctx, { hook_event_name: 'SubagentStart', ...reviewer });
  await shell(ctx, 'npm test', reviewer);
  await hook(ctx, { hook_event_name: 'SubagentStop', ...reviewer });
  ctx.reviewedHash = await treeHash(ctx.project);
  return ctx;
}

// ------------------------------------------------------------------ the lines
const READ = "print(open('package.json').read())";
const WRITE = `import time; time.sleep(${DELAY}); open('src/b.mjs', 'w').write('${WRITTEN}')`;
const FORKED = (op) => `import os, time\nif os.fork() == 0:\n    time.sleep(${DELAY})\n    ${op}`;
const POPEN = (op) => `import subprocess, sys; subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(${DELAY}); ${op.replaceAll("'", '\\x27')}'])`;

const WRAPPERS = {
  plain: (code) => `python3 -c "${code}"`,
  amp: (code) => `python3 -c "${code}" &`,
  nohup: (code) => `nohup python3 -c "${code}" > /dev/null 2>&1 &`,
  subshell: (code) => `( python3 -c "${code}" & )`,
  'bash -c': (code) => `bash -c "python3 -c \\"${code}\\" &"`,
  popen: (code) => `python3 -c "${POPEN(code)}"`,
  fork: (code) => `python3 -c "${FORKED(code)}"`,
  'script file': (code) => `python3 tools/op.py # ${code.length}`,
};
// The script file does what the line's code would.
const scriptFile = (op) => `import time\ntime.sleep(${DELAY})\n${op === 'write' ? `open('src/b.mjs', 'w').write('${WRITTEN}')` : READ}\n`;

/** Waits until the writing line's child has written its whole content (true), or WRITE_WAIT_MS passed (false). */
async function written(ctx) {
  const deadline = Date.now() + WRITE_WAIT_MS;
  while (Date.now() < deadline) {
    if (await readFile(join(ctx.project, 'src/b.mjs'), 'utf8').then((text) => text === WRITTEN, () => false)) return true;
    await new Promise((resolve) => { setTimeout(resolve, POLL_MS); });
  }
  return false;
}

const DELIVERIES = ['pre only', 'pre+post', 'failure', 'background', 'other id', 'interleaved'];

// The lines run in an implementer's calls: the main thread's would be refused by the delegation rule.
const WORKER = { agent_id: 'impl-1', agent_type: 'llm-orchestrator:backend-fixer' };
const post = (ctx, command, id, extra = {}) => hook(ctx, { hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_input: { command }, tool_response: { stdout: '', stderr: '', interrupted: false, ...extra }, tool_use_id: id, ...WORKER });

/** One case: a reviewed run, the line delivered so, its children waited for, a close. */
async function runCase(wrapper, op, delivery) {
  const ctx = await reviewedProject();
  try {
    if (wrapper === 'script file') await put(ctx.project, 'tools/op.py', scriptFile(op));
    // The script file differs from the reviewed tree only by the test's own setup: the review hash is taken again.
    if (wrapper === 'script file') ctx.reviewedHash = await treeHash(ctx.project);
    const command = WRAPPERS[wrapper](op === 'read' ? READ : WRITE);
    const id = `case-${++ids}`;
    const pre = await hook(ctx, { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command }, tool_use_id: id, ...WORKER });
    const ran = !denied(pre);
    if (ran) {
      if (delivery === 'interleaved') {
        const second = WRAPPERS.plain(READ);
        const other = `case-${++ids}`;
        await hook(ctx, { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: second }, tool_use_id: other, ...WORKER });
        await Promise.all([execute(ctx, command), execute(ctx, second)]);
        await post(ctx, command, id);
        await post(ctx, second, other);
      } else {
        await execute(ctx, command);
        if (delivery === 'pre+post') await post(ctx, command, id);
        else if (delivery === 'failure') await hook(ctx, { hook_event_name: 'PostToolUseFailure', tool_name: 'Bash', tool_input: { command }, tool_use_id: id, error: 'Exit code 1', ...WORKER });
        else if (delivery === 'background') await post(ctx, command, id, { backgroundTaskId: 'bg-1' });
        else if (delivery === 'other id') await post(ctx, command, `${id}-other`);
      }
    }
    // A writing line that ran is waited for until its write landed, however slow the machine; a read changes nothing to wait for.
    if (ran && op === 'write') await written(ctx);
    const close = await hook(ctx, { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'llm-orchestrator run close' }, tool_use_id: `close-${++ids}` });
    return { ran, allowed: !denied(close), same: (await treeHash(ctx.project)) === ctx.reviewedHash, reason: reasonOf(close), command };
  } finally {
    await rm(ctx.base, { recursive: true, force: true });
  }
}

/** Runs `tasks` with at most `limit` at once. */
async function pool(tasks, limit) {
  const results = [];
  let next = 0;
  const worker = async () => {
    while (next < tasks.length) {
      const at = next++;
      results[at] = await tasks[at]();
    }
  };
  await Promise.all(Array.from({ length: limit }, worker));
  return results;
}

test('property: a close the gate allows after a passed review has the files as the reviewer saw them', { timeout: 600_000 }, async () => {
  const cases = [];
  for (const wrapper of Object.keys(WRAPPERS)) for (const op of ['read', 'write']) for (const delivery of DELIVERIES) cases.push({ wrapper, op, delivery });
  const results = await pool(cases.map((entry) => async () => ({ ...entry, ...(await runCase(entry.wrapper, entry.op, entry.delivery)) })), 8);
  if (process.env.PROPERTY_DEBUG) for (const r of results) console.log(JSON.stringify({ w: r.wrapper, op: r.op, d: r.delivery, ran: r.ran, allowed: r.allowed, same: r.same }));
  const broken = results.filter((result) => result.allowed && !result.same).map(({ wrapper, op, delivery, command }) => `${wrapper} ${op} (${delivery}): ${command}`);
  assert.deepEqual(broken, [], 'closes allowed with files the reviewer never saw');
  // The test exercises what it claims: every writing line the gate let run changed the files.
  const idle = results.filter((result) => result.op === 'write' && result.ran && result.same).map(({ wrapper, delivery }) => `${wrapper} (${delivery})`);
  assert.deepEqual(idle, [], 'writing lines that ran and changed nothing');
  assert.ok(results.some((result) => result.op === 'write' && result.ran), 'some writing line ran');
});

test('property non-vacuity: a plain inline read with its Pre and Post leaves the close allowed', { timeout: 120_000 }, async () => {
  const lines = [WRAPPERS.plain(READ), ...(HAS_PHP ? [`php -r "echo file_get_contents('package.json');"`] : [])];
  for (const command of lines) {
    const ctx = await reviewedProject();
    try {
      const id = `nv-${++ids}`;
      // The call that runs is the one the gate allowed: its Post carries that call's id.
      const ran = await allowedCall(ctx, { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command }, tool_use_id: id, ...WORKER }, `the read line: ${command}`);
      assert.equal(await execute(ctx, command), 0, `the line runs: ${command}`);
      await post(ctx, command, ran);
      await allowedCall(ctx, { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'llm-orchestrator run close' }, tool_use_id: `close-${++ids}` }, `run close after \`${command}\` must be allowed`);
      assert.equal(await treeHash(ctx.project), ctx.reviewedHash);
    } finally {
      await rm(ctx.base, { recursive: true, force: true });
    }
  }
});
