// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// Group 9, fix round 4: rows L1 .. L5. Each test failed on the tree before the round; the row is in the name. The last
// test is the invariant L1 guards: whatever a hook payload holds, the gate answers inside the hook timeout, and what it
// could not finish reading gets the strict answer.
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import * as gate from '../lib/flow-gate.mjs';
import { claudeHookGroups, codexHookGroups, HOOK_TIMEOUT_S, opencodePluginFile, pluginHooksFile } from '../adapters/hooks.mjs';
import { requestPath } from '../lib/request-file.mjs';
import { skippableIds } from '../lib/tool-use.mjs';

const { detectHeadless, gitAliases, handleHook, normalizePayload, READ_DEADLINE_MS, readEvent, readWithin } = gate;
const CLI = fileURLToPath(new URL('../bin/llm-orchestrator.mjs', import.meta.url));
const REPO = fileURLToPath(new URL('..', import.meta.url));

const denied = (output) => (output?.hookSpecificOutput?.permissionDecision === 'deny' ? output.hookSpecificOutput.permissionDecisionReason : null);
const FIXER = 'llm-orchestrator:backend-fixer';
const REVIEWER = 'llm-orchestrator:code-reviewer';
const TOOL_SKIPS = skippableIds().filter((id) => id !== 'review' && id !== 'delegation').join(',');

const MODERATE = (() => {
  const parts = ['Implement the following interfaces.'];
  for (let index = 0; index < 2; index += 1) parts.push(`### Interface ${index}\n\`\`\`python\ndef handler_${index}(value, strict=False):\n    ...\n\`\`\`\nIt raises ValueError when the value is invalid.`);
  let text = parts.join('\n\n');
  while (Buffer.byteLength(text) < 3000) text += '\nThe behaviour is described in prose here, with the surrounding context of the product.';
  return text;
})();

/** A session driven through `handleHook`; `readDeadline` is handed to every call that sets it. */
async function rig(t, { request = MODERATE, session = 's1' } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'g9f4-gate-'));
  const home = await mkdtemp(join(tmpdir(), 'g9f4-home-'));
  t.after(() => Promise.all([rm(root, { recursive: true, force: true }), rm(home, { recursive: true, force: true })]));
  await mkdir(join(root, '.git'));
  await mkdir(join(root, '.orchestrator-run'));
  let now = Date.now();
  let calls = 0;
  const env = { LLM_ORCHESTRATOR_SKIP_TOOLS: TOOL_SKIPS, LLM_ORCHESTRATOR_STATE: join(home, 'state') };
  const send = (hook_event_name, fields = {}, options = {}) => handleHook({
    payload: { hook_event_name, session_id: session, cwd: root, tool_use_id: `t${++calls}`, prompt_id: `p${++calls}`, ...fields },
    project: root, env, home, now: (now += 1000), ...options,
  });
  const tool = (tool_name, tool_input, fields = {}, options = {}) => send('PreToolUse', { tool_name, tool_input, ...fields }, options);
  const shell = (command, fields, options) => tool('Bash', { command }, fields, options);
  const file = requestPath(root, session);
  const r = {
    root, home, env, session, send, tool, shell,
    state: async () => JSON.parse(await readFile(join(root, '.orchestrator-run', 'sessions', `${session}.json`), 'utf8')),
    async start(role, input = {}) {
      await shell('llm-orchestrator budget spend --tier S --area none');
      return tool('Agent', { subagent_type: `llm-orchestrator:${role}`, prompt: `Read ${file} first, then do the work.`, ...input });
    },
    resume: (to) => tool('SendMessage', { to, message: 'look again after the fix', summary: 'review the fix' }),
  };
  if (request !== null) await send('UserPromptSubmit', { prompt: request });
  return r;
}

const rev = { agent_id: 'rev1', agent_type: REVIEWER };
const fix = { agent_id: 'fix1', agent_type: FIXER };
const reviewPasses = (run) => Boolean(run?.reviewed && (run.executed || run.unrun_accepted));

async function implemented(t) {
  const r = await rig(t);
  await r.tool('Skill', { skill: 'orchestrate-core' });
  await r.shell('llm-orchestrator run start --type FEATURE --shards 3');
  await r.shell('llm-orchestrator dispatch --task-type FEATURE --phase tdd --role llm-orchestrator:test-engineer --area none');
  await r.start('test-engineer');
  await r.start('backend-fixer');
  await r.send('SubagentStart', fix);
  await r.tool('Edit', { file_path: join(r.root, 'src/a.js'), old_string: 'a', new_string: 'b' }, fix);
  await r.shell('llm-orchestrator dispatch --task-type FEATURE --phase review --role llm-orchestrator:code-reviewer --area none');
  return r;
}

async function reviewed(t) {
  const r = await implemented(t);
  await r.start('code-reviewer');
  await r.send('SubagentStart', rev);
  await r.shell('npm test', rev);
  assert.ok(reviewPasses((await r.state()).run), 'baseline: the review passed');
  return r;
}

async function deploy(t) {
  const r = await rig(t, { request: 'deploy the release: push the branch and publish the package' });
  await r.tool('Skill', { skill: 'orchestrate-core' });
  assert.equal(denied(await r.shell('llm-orchestrator run start --type DEPLOY --shards 1')), null);
  assert.equal(denied(await r.tool('Edit', { file_path: join(r.root, 'src/a.mjs'), old_string: 'a', new_string: 'b' })), null);
  return r;
}

async function ops(t) {
  const r = await rig(t, { request: 'restart nginx on the staging server and check the health endpoint answers' });
  await r.tool('Skill', { skill: 'orchestrate-core' });
  assert.equal(denied(await r.shell('llm-orchestrator run start --type OPS --shards 1 --pre "nginx 1.24 running, health answers 200" --rollback "restore /etc/nginx/nginx.conf.bak and reload nginx"')), null);
  return r;
}

const heldFor = (why) => /test/i.test(why ?? '');
const event = (command, extra = {}) => normalizePayload({ hook_event_name: 'PreToolUse', session_id: 's', cwd: '/p', tool_name: 'Bash', tool_input: { command }, ...extra }, { root: '/p', home: '/nonexistent-home' });
const bash = (command, extra = {}) => ({ hook_event_name: 'PreToolUse', session_id: 's', cwd: '/p', tool_name: 'Bash', tool_input: { command }, ...extra });
const OPTIONS = { root: '/p', home: '/nonexistent-home' };
/** CPU time of this process since `since`, in ms: a busy machine does not stretch it the way it stretches wall time. */
const cpuMs = (since) => { const used = process.cpuUsage(since); return (used.user + used.system) / 1000; };
const timed = (fn) => {
  const started = process.cpuUsage();
  const value = fn();
  return { value, ms: cpuMs(started) };
};

/** What an unread call is: a change to unknown files in a risk area, a source change, a release, never a check or a test run. */
function assertStrict(seen, what) {
  assert.equal(seen.unread, true, `${what}: unread`);
  // On a loaded machine even the identity (IDENTITY_DEADLINE_MS) is not read: the event is `other`, which the hook refuses
  // as a PreToolUse call (`identityUnreadAnswer`), and which counts for nothing. That is strict too.
  if (seen.kind === 'other') return;
  for (const key of ['projectChange', 'reviewerChange', 'risk', 'sourceChange', 'releases']) assert.equal(seen[key], true, `${what}: ${key}`);
  assert.equal(seen.opsEffect, 'dirty', `${what}: opsEffect`);
  assert.equal(seen.effect, 'dirty', `${what}: effect`);
  for (const key of ['check', 'testOnly', 'readOnly', 'optOut']) assert.equal(seen[key], false, `${what}: ${key}`);
  assert.equal(seen.testStart, null, `${what}: testStart`);
  assert.deepEqual(seen.runs, [], `${what}: no orchestrator command read`);
}

/** The real hook command, as the harness runs it: one `node … gate` process, the payload on stdin, killed at the hook timeout. A loaded machine stretches this wall time; `gateCpu` holds the tighter limit, in CPU time. */
function hook(r, payload, extraEnv = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [CLI, 'gate'], {
      cwd: r.root,
      env: { PATH: process.env.PATH, HOME: r.home, CLAUDE_PROJECT_DIR: r.root, ...r.env, ...extraEnv },
    });
    let out = '';
    child.stdout.on('data', (chunk) => { out += chunk; });
    const timer = setTimeout(() => child.kill('SIGTERM'), HOOK_TIMEOUT_S * 1000);
    child.on('close', (_code, signal) => {
      clearTimeout(timer);
      let parsed = null;
      try { parsed = JSON.parse(out); } catch { /* no answer */ }
      resolve({ killed: signal !== null, output: parsed });
    });
    child.stdin.end(JSON.stringify({ session_id: r.session, cwd: r.root, ...payload }));
  });
}

/** The CPU time the gate takes on the same payload in this process: the part of the hook a slow reading would grow. */
async function gateCpu(r, payload) {
  const started = process.cpuUsage();
  const output = await r.send(payload.hook_event_name, payload);
  return { output, ms: cpuMs(started) };
}

// ------------------------------------------------------------------ L1
/** The quickest of three runs: a busy machine spoils one now and then, a deadline that does not hold spoils each. */
const quickest = (run) => [run(), run(), run()].reduce((a, b) => (b.ms < a.ms ? b : a));

test('L1: the reading deadline interrupts a busy loop and a backtracking regular expression', () => {
  const loop = quickest(() => timed(() => assert.throws(() => readWithin(() => { for (;;) { /* spins */ } }, 100))));
  assert.ok(loop.ms < 600, `the loop was stopped after ${loop.ms.toFixed(0)} ms`);
  const regex = quickest(() => timed(() => assert.throws(() => readWithin(() => /^(a+)+$/.test(`${'a'.repeat(40)}b`), 100))));
  assert.ok(regex.ms < 600, `the regular expression was stopped after ${regex.ms.toFixed(0)} ms`);
  // A catch inside the reading does not swallow the stop.
  const caught = quickest(() => timed(() => assert.throws(() => readWithin(() => { try { for (;;) { /* spins */ } } catch { return 'swallowed'; } }, 100))));
  assert.ok(caught.ms < 600);
  // What finishes in time is returned as it is; what throws is thrown.
  assert.deepEqual(readWithin(() => ({ a: [1] }), 30000), { a: [1] });
  assert.throws(() => readWithin(() => { throw new Error('bad input'); }, 30000), /bad input/);
});

test('L1: the deadline adds a negligible time to a short command', () => {
  const payload = bash('npm test');
  for (let index = 0; index < 50; index += 1) { normalizePayload(payload, OPTIONS); readEvent(payload, OPTIONS); }
  const rounds = 200;
  const batch = (read) => timed(() => { for (let index = 0; index < rounds; index += 1) read(payload, OPTIONS); }).ms;
  // The best of several alternating batches (other test files running alongside only ever add time), and up to three
  // tries: a large overhead in the deadline fails every one, a busy machine spoils one at most now and then.
  let added = Infinity;
  for (let attempt = 0; attempt < 3 && added >= 0.5; attempt += 1) {
    let plain = Infinity;
    let bounded = Infinity;
    for (let round = 0; round < 5; round += 1) {
      plain = Math.min(plain, batch(normalizePayload));
      bounded = Math.min(bounded, batch(readEvent));
    }
    added = (bounded - plain) / rounds;
  }
  assert.ok(added < 0.5, `${(added * 1000).toFixed(0)} µs added per call`);
  assert.equal(readEvent(payload, OPTIONS).unread, undefined, 'a short command is read');
});

test('L1: a reading past the deadline, or one that throws, gives the strict event', () => {
  // Read in time, up to three tries: on a loaded machine one 500 ms reading may still run out.
  const inTime = (payload) => {
    let seen = readEvent(payload, OPTIONS);
    for (let tries = 1; tries < 3 && seen.unread; tries += 1) seen = readEvent(payload, OPTIONS);
    return seen;
  };
  let identified = 0;
  for (const command of ['ls', 'npm test', 'git status', 'llm-orchestrator run close']) {
    // Its identity has its own 50 ms: ask again while a loaded machine misses even that, so the strict fields are checked.
    let unread = readEvent(bash(command), OPTIONS, 0);
    for (let tries = 1; tries < 5 && unread.kind === 'other'; tries += 1) unread = readEvent(bash(command), OPTIONS, 0);
    if (unread.kind !== 'other') identified += 1;
    assertStrict(unread, `\`${command}\` past the deadline`);
    // Read in time, the same command is what it was.
    assert.equal(inTime(bash(command)).unread, undefined);
  }
  assert.ok(identified > 0, 'at least one unread call kept its identity, so its strict fields were checked');
  // A reviewer's check that could not be read is no check.
  assert.ok(!readEvent(bash('npm test', rev), OPTIONS, 0).check, 'unread: no check (an unread identity, `other`, included)');
  assert.equal(inTime(bash('npm test', rev)).check, true);
  // The reading throws (a getter stands in for any input the reading chokes on).
  const throwing = { hook_event_name: 'PreToolUse', session_id: 's', cwd: '/p', tool_name: 'Bash', tool_input: { get command() { throw new Error('unreadable'); } } };
  assertStrict(readEvent(throwing, OPTIONS), 'a reading that throws');
  // The call's identity is kept: whose call it is and what tool.
  let seen = readEvent(bash('ls', rev), OPTIONS, 0);
  // Its identity has its own 50 ms (IDENTITY_DEADLINE_MS): a loaded machine may miss it too (`other`); ask again.
  for (let tries = 1; tries < 5 && seen.kind === 'other'; tries += 1) seen = readEvent(bash('ls', rev), OPTIONS, 0);
  assert.equal(seen.isSubagent, true);
  assert.equal(seen.reviewerCaller, true);
  assert.equal(seen.tool, 'Bash');
  assert.equal(seen.command, 'ls');
  // A test result that could not be read is no test run.
  const after = { hook_event_name: 'PostToolUse', session_id: 's', tool_name: 'Bash', tool_input: { command: 'npm test' }, tool_response: {} };
  assert.equal(inTime(after).kind, 'tested');
  assert.equal(readEvent(after, OPTIONS, 0).kind, 'other');
});

test('L1: end to end, an unread shell line is refused everywhere: the main thread, a reviewer (no check), OPS and DEPLOY', async (t) => {
  const unread = { readDeadline: 0 };
  // The main thread of an enforced run.
  const feature = await implemented(t);
  assert.match(denied(await feature.shell('ls', undefined, unread)) ?? '', /./, 'refused on the main thread');
  // A reviewer's unread call voids the review, and its unread check does not pass one.
  const r = await reviewed(t);
  // An unread shell line is refused, a reviewer's too (what it reaches is not known); nothing ran, so the review stands.
  assert.match(denied(await r.shell('npm test', rev, unread)) ?? '', /could not read this call in time/);
  assert.equal(reviewPasses((await r.state()).run), true, 'a refused call changes nothing');
  await r.shell('llm-orchestrator dispatch --task-type FEATURE --phase review --role llm-orchestrator:code-reviewer --area none');
  await r.start('code-reviewer');
  await r.send('SubagentStart', { agent_id: 'rev2', agent_type: REVIEWER });
  assert.match(denied(await r.shell('npm test', { agent_id: 'rev2', agent_type: REVIEWER }, unread)) ?? '', /could not read this call in time/, 'an unread check is refused: no check');
  // OPS: a source change.
  const o = await ops(t);
  assert.match(denied(await o.shell('systemctl status nginx', undefined, unread)) ?? '', /could not read this call in time/);
  assert.equal(denied(await o.shell('systemctl status nginx')), null, 'read in time it is allowed');
  // DEPLOY: held whether or not it names push or publish.
  const d = await deploy(t);
  for (const command of ['ls', 'git push origin main', 'echo done']) assert.match(denied(await d.shell(command, undefined, unread)) ?? '', /could not read this call in time/, `\`${command}\` is refused`);
  assert.equal(denied(await d.shell('ls')), null, 'read in time, `ls` is not held');
  // The state the expired reading left: a valid session that the next call reads and writes as before.
  const state = await d.state();
  assert.equal(state.run?.task_type, 'DEPLOY');
  assert.equal(denied(await d.shell('git status')), null);
});

test('L1: end to end, a call whose identity is read but whose command is not is refused: main thread, reviewer, OPS, DEPLOY', async (t) => {
  // The command's getter throws: the reading fails at once while the identity (event, session, agent, tool) is read.
  const unreadable = () => ({ get command() { throw new Error('unreadable'); } });
  const refusedUnread = async (r, fields) => {
    let said = '';
    for (let tries = 0; tries < 3 && !/could not read this call in time/.test(said); tries += 1) said = denied(await r.tool('Bash', unreadable(), fields)) ?? '';
    return said;
  };
  const feature = await implemented(t);
  assert.match(await refusedUnread(feature), /could not read this call in time/, 'main thread');
  const r = await reviewed(t);
  assert.match(await refusedUnread(r, rev), /could not read this call in time/, 'reviewer: refused, so no check');
  assert.equal(reviewPasses((await r.state()).run), true, 'a refused call changes nothing');
  assert.match(await refusedUnread(await ops(t)), /could not read this call in time/, 'OPS');
  const d = await deploy(t);
  assert.match(await refusedUnread(d), /could not read this call in time/, 'DEPLOY');
  assert.equal((await d.state()).run?.task_type, 'DEPLOY', 'the session stays valid');
});

test('L1: a test result that could not be read releases nothing in DEPLOY', async (t) => {
  const d = await deploy(t);
  await d.shell('npm test', { tool_use_id: 'tst1' });
  await d.send('PostToolUse', { tool_name: 'Bash', tool_input: { command: 'npm test' }, tool_use_id: 'tst1', tool_response: { stdout: '', stderr: '', interrupted: false } }, { readDeadline: 0 });
  assert.ok(heldFor(denied(await d.shell('git push origin main'))), 'the push still waits for a passing test');
});

test('L1: no environment variable or payload field raises or switches off the deadline (the real hook command)', async (t) => {
  const r = await reviewed(t);
  // A main-thread write hidden in front of a line whose reading is slow without a deadline.
  const payload = { hook_event_name: 'PreToolUse', tool_name: 'mcp__serena__serena_repl', tool_input: { code: 's.edit.replace_content('.repeat(9000) }, tool_use_id: 'slow1', read_deadline: 600000, readDeadline: 600000, deadline: 0 };
  const extra = { LLM_ORCHESTRATOR_READ_DEADLINE: '600000', LLM_ORCHESTRATOR_DEADLINE: '0', LLM_ORCHESTRATOR_NO_DEADLINE: '1' };
  const answer = await hook(r, payload, extra);
  assert.equal(answer.killed, false, 'the harness did not have to kill the gate');
  assert.match(denied(answer.output) ?? '', /./, 'refused on the main thread of the reviewed run');
  const { ms } = await gateCpu(r, { ...payload, tool_use_id: 'slow2' });
  assert.ok(ms < 2000, `${ms.toFixed(0)} ms of CPU through the gate`);
  // The clamp holds for a caller too: a deadline above READ_DEADLINE_MS is not used.
  let reread;
  const { ms: clamped } = quickest(() => {
    const started = process.cpuUsage();
    reread = readEvent({ hook_event_name: 'PreToolUse', session_id: 's', tool_name: 'mcp__serena__serena_repl', tool_input: payload.tool_input }, OPTIONS, 600000);
    return { ms: cpuMs(started) };
  });
  // The same allowance as tests/leftovers-batch2-fixes.test.mjs: CPU time stretches on a busy machine.
  assert.ok(clamped < READ_DEADLINE_MS + 1500, `${clamped.toFixed(0)} ms of CPU`);
  assertStrict(reread, 'a serena_repl call read past the deadline');
});

test('L1: the reproducer of the third failure is refused in time by the real hook command', async (t) => {
  const r = await reviewed(t);
  const payload = { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: `echo EVIL > src/a.js; ${'true p; '.repeat(13000)}# push` }, tool_use_id: 'pad1' };
  const answer = await hook(r, payload);
  assert.equal(answer.killed, false);
  assert.match(denied(answer.output) ?? '', /./);
  const { ms } = await gateCpu(r, { ...payload, tool_use_id: 'pad2' });
  assert.ok(ms < 2000, `${ms.toFixed(0)} ms of CPU through the gate`);
  assert.ok(reviewPasses((await r.state()).run), 'the refused write changed nothing');
});

test('L1: every adapter runs the gate through the same hook entry, with no deadline of its own', async () => {
  const commands = [
    ...Object.values(claudeHookGroups('/opt/runtime')).flat().flatMap((group) => group.hooks.map((entry) => entry.command)),
    ...Object.values(codexHookGroups('/opt/runtime')).flat().flatMap((group) => group.hooks.map((entry) => entry.command)),
    ...Object.values(JSON.parse(pluginHooksFile()).hooks).flat().flatMap((group) => group.hooks.map((entry) => entry.command)),
  ];
  assert.ok(commands.length > 0);
  for (const command of commands) assert.match(command, /llm-orchestrator\.mjs" gate\b/);
  for (const harness of ['opencode', 'kilo']) assert.match(opencodePluginFile('/opt/runtime', harness), /spawnSync\("node", \[CLI, "gate"/);
  const entry = await readFile(join(REPO, 'bin', 'gate.mjs'), 'utf8');
  assert.match(entry, /handleHook\(\{ payload, project: projectFrom\(args, payload\), cli: CLI \}\)/, 'the entry passes no deadline');
  assert.doesNotMatch(await readFile(join(REPO, 'lib', 'flow-gate.mjs'), 'utf8'), /env\.[A-Z_]*DEADLINE|payload\.[a-z_]*deadline/i);
});

test('L1: the reference states the reading deadline and its strict outcome', async () => {
  const reference = (await readFile(join(REPO, 'docs', 'REFERENCE.md'), 'utf8')).replace(/\s+/g, ' ');
  assert.match(reference, new RegExp(`${READ_DEADLINE_MS} ms`), 'the deadline value');
  assert.match(reference, /cannot finish reading/);
  assert.equal(READ_DEADLINE_MS, 500);
});

// ------------------------------------------------------------------ L2
const L2_SHAPES = {
  "'pp;' then git push": (n) => `${'pp;'.repeat(n)}git push`,
  "'true p; ' then # push": (n) => `${'true p; '.repeat(n)}# push`,
  "'( ' and 'set +o pipefail; ' then git ship": (n) => `${'( '.repeat(Math.floor(n * 30000 / 66000))}${'set +o pipefail; '.repeat(Math.floor(n * 7900 / 66000))}git ship`,
};

for (const [shape, line] of Object.entries(L2_SHAPES)) {
  test(`L2: ${shape} is read to its end up to 200 KB, in time linear in its length`, () => {
    // The largest n whose line stays within 200 KB, and smaller ones.
    let top = 1;
    while (line(top * 2).length <= 200000) top *= 2;
    for (let step = top / 2; step >= 1; step /= 2) if (line(top + step).length <= 200000) top += step;
    // Read to the end: with a deadline no machine load reaches (the speed is the ratio's to guard, below).
    for (const n of [Math.floor(top / 8), Math.floor(top / 3), Math.floor(top / 2), top]) {
      const command = line(n);
      assert.ok(command.length <= 200000);
      const value = readWithin(() => normalizePayload(bash(command), OPTIONS), 30000);
      assert.equal(value.unread, undefined, `${command.length} characters read to the end`);
      assert.equal(typeof value.releases, 'boolean');
    }
    // Eight times the line, about eight times the time (a quadratic reading shows 64; the bound, 24, has room on both
    // sides): both lengths read in turn, so that a busy spell slows both, and the best of each over up to five tries, so
    // that other test files running alongside cannot fail it.
    const eighth = line(Math.floor(top / 8));
    const whole = line(top);
    const read = (command) => timed(() => normalizePayload(bash(command), OPTIONS)).ms;
    let small = Infinity;
    let large = Infinity;
    for (let attempt = 0; attempt < 5; attempt += 1) {
      for (let round = 0; round < 2; round += 1) {
        // The short line 8 times in a row: both timings last as long, and are cut by other processes as often.
        let total = 0;
        for (let again = 0; again < 8; again += 1) total += read(eighth);
        small = Math.min(small, total / 8);
        large = Math.min(large, read(whole));
      }
      small = Math.max(small, 1);
      if (large / small < 24) break;
    }
    assert.ok(large / small < 24, `${small.toFixed(0)} ms at ${eighth.length} characters, ${large.toFixed(0)} ms at ${whole.length} (×${(large / small).toFixed(1)})`);
  });
}

test('L2: with a git alias that pushes, the subshell shape is held and its readable twin is not, in time', async (t) => {
  const d = await deploy(t);
  await writeFile(join(d.root, '.git', 'config'), '[alias]\n\tship = push origin main\n');
  const body = `${'( '.repeat(30000)}${'set +o pipefail; '.repeat(7900)}`;
  // Read to its end within the deadline: the reading's own CPU time is under it (best of three).
  let reading = Infinity;
  for (let attempt = 0; attempt < 3; attempt += 1) reading = Math.min(reading, timed(() => readWithin(() => normalizePayload(bash(`${body}git status`), OPTIONS), 30000)).ms);
  assert.ok(reading < READ_DEADLINE_MS, `${reading.toFixed(0)} ms of CPU to read it`);
  // Through the gate, with a reading no machine load cuts short (handleHook's in-process option), so that what holds and
  // what does not is decided by the aliases, never by an unread line.
  const unhurried = { readDeadline: 30000 };
  let started = process.cpuUsage();
  assert.ok(heldFor(denied(await d.shell(`${body}git ship`, undefined, unhurried))), 'the alias pushes');
  assert.ok(cpuMs(started) < 1000, `${cpuMs(started).toFixed(0)} ms of CPU`);
  started = process.cpuUsage();
  assert.equal(denied(await d.shell(`${body}git status`, undefined, unhurried)), null, 'no release');
  assert.ok(cpuMs(started) < 1000, `${cpuMs(started).toFixed(0)} ms of CPU`);
  // With a real write in it, the line is still a change.
  assert.equal(event(`echo EVIL > src/a.js; ${'pp;'.repeat(20000)}git push`).projectChange, true);
});

// ------------------------------------------------------------------ L3
test('L3: a reviewer from a closed run that writes in the new run and starts again does not review its own change', async (t) => {
  const r = await reviewed(t);
  assert.equal(denied(await r.shell('llm-orchestrator run close')), null, 'the first run closes');
  await r.send('UserPromptSubmit', { prompt: 'now also handle the strict flag in handler_1, same interfaces as before, with tests' });
  await r.tool('Skill', { skill: 'orchestrate-core' });
  assert.equal(denied(await r.shell('llm-orchestrator run start --type FEATURE --shards 3')), null);
  await r.resume('rev1');
  await r.tool('Edit', { file_path: join(r.root, 'src/c.js'), old_string: 'a', new_string: 'b' }, rev);
  await r.resume('rev1');
  for (let index = 0; index < 70; index += 1) await r.shell('git status');
  await r.send('SubagentStart', rev);
  await r.shell('npm test', rev);
  assert.equal(reviewPasses((await r.state()).run), false, 'its own change is not reviewed by it');
  assert.match(denied(await r.shell('llm-orchestrator run close')) ?? '', /./, 'the close is refused');
  // A fresh reviewer reviews it.
  await r.shell('llm-orchestrator dispatch --task-type FEATURE --phase review --role llm-orchestrator:code-reviewer --area none');
  await r.start('code-reviewer');
  await r.send('SubagentStart', { agent_id: 'rev2', agent_type: REVIEWER });
  await r.shell('npm test', { agent_id: 'rev2', agent_type: REVIEWER });
  assert.equal(reviewPasses((await r.state()).run), true);
});

test('L3: a resumed reviewer that changed nothing still reviews another agent\'s change', async (t) => {
  const r = await reviewed(t);
  await r.tool('Edit', { file_path: join(r.root, 'src/a.js'), old_string: 'b', new_string: 'c' }, fix);
  for (let index = 0; index < 70; index += 1) await r.shell('git status');
  await r.send('SubagentStart', rev);
  await r.shell('npm test', rev);
  assert.equal(reviewPasses((await r.state()).run), true);
});

// ------------------------------------------------------------------ L4
test('L4: a here-string on descriptor 0 is read like `<<<`', () => {
  for (const [fd0, plain] of [
    ["bash 0<<<'git push origin main'", "bash <<<'git push origin main'"],
    ["bash 0<<< 'echo EVIL > src/a.js'", "bash <<< 'echo EVIL > src/a.js'"],
    ["sh 0<<<'npm publish'", "sh <<<'npm publish'"],
    ["bash 0<<< 'npm test'", "bash <<< 'npm test'"],
    ["python3 0<<< 'open(\"src/a.js\", \"w\")'", "python3 <<< 'open(\"src/a.js\", \"w\")'"],
  ]) {
    const [a, b] = [event(fd0), event(plain)];
    for (const key of ['releases', 'projectChange', 'scripted', 'sourceChange']) assert.equal(a[key], b[key], `${fd0}: ${key} as \`${plain}\``);
  }
  assert.equal(event("bash 0<<<'git push origin main'").releases, true);
  const write = event("bash 0<<< 'echo EVIL > src/a.js'");
  assert.equal(write.projectChange, true);
  assert.equal(write.scripted, true);
});

test('L4: end to end, the fd-0 here-string forms are held in DEPLOY and void a review', async (t) => {
  const d = await deploy(t);
  assert.ok(heldFor(denied(await d.shell("bash 0<<<'git push origin main'"))));
  const r = await reviewed(t);
  const refused = denied(await r.shell("bash 0<<< 'echo EVIL > src/a.js'"));
  assert.ok(refused || !reviewPasses((await r.state()).run));
});

// ------------------------------------------------------------------ L5
test('L5: a child shell that sets noexec before its tests runs no check', () => {
  for (const command of ["bash -c 'set -n; npm test'", "bash -c 'set -o noexec; npm test'", "sh -c 'set -en; npm test'", "bash -c 'set -eo noexec; npm test'", 'set -n; npm test']) {
    assert.equal(event(command, rev).check, false, `\`${command}\` runs nothing`);
  }
  // Round 5 (N1) made it stricter: noexec anywhere in the script earns no check, after the tests too.
  assert.equal(event("bash -c 'npm test; set -n'", rev).check, false);
  for (const command of ["bash -c 'set -euo pipefail; npm test'", "bash -c 'set -e; npm test'", 'npm test']) {
    assert.equal(event(command, rev).check, true, `\`${command}\` is a check`);
  }
});

test('L5: end to end, a reviewer whose only check ran under noexec has not reviewed', async (t) => {
  const r = await implemented(t);
  await r.start('code-reviewer');
  await r.send('SubagentStart', rev);
  await r.shell("bash -c 'set -n; npm test'", rev);
  assert.equal(reviewPasses((await r.state()).run), false);
  assert.match(denied(await r.shell('llm-orchestrator run close')) ?? '', /./);
  await r.shell("bash -c 'set -euo pipefail; npm test'", rev);
  assert.equal(reviewPasses((await r.state()).run), true, 'a real check counts');
});

// ------------------------------------------------------------------ the invariant
const N = 200000;
const pre = (tool_name, tool_input, extra = {}) => ({ hook_event_name: 'PreToolUse', session_id: 's', cwd: '/p', tool_name, tool_input, ...extra });
/** Hostile text for every path the gate reads a payload by: each event, each tool, every reader it calls. */
const HOSTILE = {
  'Bash: L2 pp;': pre('Bash', { command: `${'pp;'.repeat(66000)}git push` }),
  'Bash: L2 true p': pre('Bash', { command: `${'true p; '.repeat(24999)}# push` }),
  'Bash: L2 subshells': pre('Bash', { command: `${'( '.repeat(30000)}${'set +o pipefail; '.repeat(7900)}git ship` }),
  'Bash: braces and pipefail': pre('Bash', { command: `${'{ '.repeat(30000)}${'set -o pipefail; '.repeat(7900)}ls` }),
  'Bash: the third failure': pre('Bash', { command: `echo EVIL > src/a.js; ${'true p; '.repeat(13000)}# push` }),
  'Bash: K1 printed strings': pre('Bash', { command: `python3 -c 'import subprocess; ${'print("\\"'.repeat(N / 10)}'; git push` }),
  'Bash: a heredoc script': pre('Bash', { command: `python3 <<'EOF'\n${'open("x", "w")\n'.repeat(N / 16)}EOF` }),
  'Bash: cd chain': pre('Bash', { command: `${'cd a; '.repeat(N / 6)}echo x > f` }),
  'Bash: substitutions': pre('Bash', { command: '$('.repeat(N / 2) }),
  'Bash: quotes': pre('Bash', { command: `"'`.repeat(N / 2) }),
  'Bash: 1 MB': pre('Bash', { command: `${'x'.repeat(1000000)} git push` }),
  'Bash, reviewer': pre('Bash', { command: `${'npm test; '.repeat(1999)}${'true p; '.repeat(20000)}`, }, rev),
  'Bash after: test result': { hook_event_name: 'PostToolUse', session_id: 's', tool_name: 'Bash', tool_input: { command: 'npm test | '.repeat(1800) }, tool_response: {} },
  'Edit': pre('Edit', { file_path: '/p/src/a.js', old_string: 'a'.repeat(N), new_string: '['.repeat(N) }),
  'apply_patch': pre('apply_patch', { command: `*** Begin Patch\n${'*** Update File: '.repeat(N / 17)}` }),
  'patch, moves': pre('patch', { patchText: `*** Begin Patch\n${'*** Move to: '.repeat(N / 13)}` }),
  'serena_repl: calls': pre('mcp__serena__serena_repl', { code: 's.edit.replace_content('.repeat(N / 23) }),
  'serena_repl: f-strings': pre('mcp__serena__serena_repl', { code: 'f"{'.repeat(N / 3) }),
  'Agent: name': pre('Agent', { subagent_type: FIXER, prompt: 'x', name: '['.repeat(N) }),
  'Agent: prompt': pre('Agent', { subagent_type: FIXER, prompt: 'Read /x/y first. '.repeat(N / 16) }),
  'SendMessage: to': pre('SendMessage', { to: '['.repeat(N), message: 'x' }),
  'send_input: id': pre('send_input', { id: '['.repeat(N), message: 'x' }),
  'SubagentStart: name': { hook_event_name: 'SubagentStart', session_id: 's', agent_id: 'a', agent_type: REVIEWER, name: '['.repeat(N) },
  'Stop: message': { hook_event_name: 'Stop', session_id: 's', last_assistant_message: `${'```'.repeat(N / 6)}${"i'll x ".repeat(N / 14)}` },
  'UserPromptSubmit: prompt': { hook_event_name: 'UserPromptSubmit', session_id: 's', prompt: `${'/task '.repeat(N / 12)}${'orchestrate-core/'.repeat(N / 34)}` },
  'AskUserQuestion answered': { hook_event_name: 'PostToolUse', session_id: 's', tool_name: 'AskUserQuestion', tool_input: { questions: [{ question: 'x'.repeat(N) }] }, tool_response: { answers: { ['x'.repeat(N)]: 'y'.repeat(N) } } },
};

test('Invariant: for any hook payload the gate answers inside the hook timeout, and what it cannot finish reading is strict', async (t) => {
  // Each payload is read once: its facts are kept for the end-to-end checks below. The bounds are wide and in CPU time,
  // so a loaded machine does not fail them: a reading the deadline stops takes the deadline and a little more. What they are for is a reading the
  // deadline does not stop, or one outside it that is not linear: on payloads this large, that runs for many seconds, past every bound here.
  const READ_BOUND_MS = READ_DEADLINE_MS * 4;
  const facts = new Map();
  for (const [name, payload] of Object.entries(HOSTILE)) {
    const { value, ms } = timed(() => readEvent(payload, OPTIONS));
    facts.set(name, value);
    assert.ok(ms < READ_BOUND_MS, `${name}: ${ms.toFixed(0)} ms`);
    if (value.unread && value.kind === 'tool') assertStrict(value, name);
    if (value.unread) assert.notEqual(value.kind, 'tested', `${name}: an unread result is no test run`);
  }
  // The readers outside the deadline are bounded on their own: the ancestor command lines, the git config, the transcript.
  const lines = timed(() => detectHeadless({ env: { CLAUDE_CODE_ENTRYPOINT: 'sdk-cli' }, payload: {}, commandLines: () => [`claude ${'[x '.repeat(300000)}`] }));
  assert.ok(lines.ms < READ_BOUND_MS, `headless: ${lines.ms.toFixed(0)} ms`);
  const root = await mkdtemp(join(tmpdir(), 'g9f4-config-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, '.git'));
  await writeFile(join(root, '.git', 'config'), `[alias]\n${`\tx${'-'.repeat(60)} = push ${'\\'.repeat(30)}\n`.repeat(10000)}[${' '.repeat(200000)}x\n`);
  const config = timed(() => gitAliases(root, { home: root, env: {} }));
  assert.ok(config.ms < READ_BOUND_MS, `git config: ${config.ms.toFixed(0)} ms`);
  // End to end through the hook, in a DEPLOY run (strict = held) and on the main thread of a reviewed run (strict = refused):
  // each answer comes well inside the harness's hook timeout (half of it).
  const d = await deploy(t);
  const r = await reviewed(t);
  const complete = new Map();
  for (const [name, payload] of Object.entries(HOSTILE)) {
    const seen = facts.get(name);
    for (const s of [d, r]) {
      const started = process.cpuUsage();
      const wall = performance.now();
      const output = await s.send(payload.hook_event_name, { ...payload, session_id: s.session, cwd: s.root, tool_use_id: `h${Math.random()}` });
      const ms = cpuMs(started);
      assert.ok(ms < HOOK_TIMEOUT_S * 500, `${name}: ${ms.toFixed(0)} ms of CPU through the hook`);
      // Waiting spends no CPU: the harness's own timeout still bounds the whole answer.
      assert.ok(performance.now() - wall < HOOK_TIMEOUT_S * 1000, `${name}: past the hook timeout`);
      if (!seen.unread || seen.kind !== 'tool' || seen.isSubagent || denied(output)) continue;
      // The hook let through a call the timed reading above could not finish. That is right only when the hook's own
      // reading finished, which a loaded machine can make differ from the one above: then a reading given all the time
      // it needs must finish too (read at most once per payload, and only here). readEvent caps any deadline at
      // READ_DEADLINE_MS, so this reading calls readWithin itself, with a minute.
      if (!complete.has(name)) complete.set(name, readWithin(() => normalizePayload(payload, OPTIONS), 60000));
      assert.notEqual(complete.get(name).unread, true, `${name}: unread, so refused or held`);
    }
  }
});
