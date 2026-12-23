// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// Group 8, shard B: flow-gate correctness (B1 .. B9). Everything goes through `handleHook` in real temporary projects with
// the payloads the harnesses send, or through `decide` with normalized payloads (the light run). One test per row; the row
// is in the name.
//
// Payload facts the rows rest on:
//   - Claude Code: PostToolUse of Bash fires only for a call that exited 0 (no exit code in it); one that exited non-zero
//     fires PostToolUseFailure (`error: 'Exit code N\n…'`). A shell line's exit status is that of its last command, so a
//     pipe into `tail`, a `|| true` or a `; echo ok` turns a failed test run into a PostToolUse.
//   - Codex: PostToolUse { session_id, turn_id, cwd, hook_event_name, model, permission_mode, tool_name, tool_input,
//     tool_response, tool_use_id } (codex-rs/hooks/src/schema.rs); there is no PostToolUseFailure, and `tool_response` is
//     the tool's result value: its exit code is in it, or in its text (`Exit code: N`, `Process exited with code N`).
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { decide, emptySession, handleHook, normalizePayload, roleName } from '../lib/flow-gate.mjs';
import { requestPath } from '../lib/request-file.mjs';
import { skippableIds } from '../lib/tool-use.mjs';

const denied = (output) => (output?.hookSpecificOutput?.permissionDecision === 'deny' ? output.hookSpecificOutput.permissionDecisionReason : null);
const said = (output) => output?.hookSpecificOutput?.additionalContext ?? '';
const FIXER = 'llm-orchestrator:backend-fixer';
const TOOL_SKIPS = skippableIds().filter((id) => id !== 'review' && id !== 'delegation').join(',');

/** A request that reads MODERATE (two interfaces, a few kilobytes): the FEATURE flow with its failing test first. */
const MODERATE = (() => {
  const parts = ['Implement the following interfaces.'];
  for (let index = 0; index < 2; index += 1) parts.push(`### Interface ${index}\n\`\`\`python\ndef handler_${index}(value, strict=False):\n    ...\n\`\`\`\nIt raises ValueError when the value is invalid.`);
  let text = parts.join('\n\n');
  while (Buffer.byteLength(text) < 3000) text += '\nThe behaviour is described in prose here, with the surrounding context of the product.';
  return text;
})();

async function rig(t, { request = MODERATE, harness = null, extra = {}, session = 's1', noCwd = false } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'g8-gate-'));
  const home = await mkdtemp(join(tmpdir(), 'g8-gate-home-'));
  t.after(() => Promise.all([rm(root, { recursive: true, force: true }), rm(home, { recursive: true, force: true })]));
  await mkdir(join(root, '.git'));
  await mkdir(join(root, '.orchestrator-run'));
  let now = Date.now();
  let calls = 0;
  const env = { LLM_ORCHESTRATOR_SKIP_TOOLS: TOOL_SKIPS, LLM_ORCHESTRATOR_STATE: join(home, 'state') };
  const send = (hook_event_name, more = {}) => handleHook({
    payload: { hook_event_name, session_id: session, ...(noCwd ? {} : { cwd: root }), tool_use_id: `t${++calls}`, prompt_id: `p${++calls}`, ...(harness ? { harness } : {}), ...extra, ...more },
    project: root, env, home, now: (now += 1000),
  });
  const tool = (tool_name, tool_input, more = {}) => send('PreToolUse', { tool_name, tool_input, ...more });
  const shell = (command, more) => tool('Bash', { command }, more);
  const file = requestPath(root, session);
  const r = {
    root, send, tool, shell,
    state: async () => JSON.parse(await readFile(join(root, '.orchestrator-run', 'sessions', `${session}.json`), 'utf8')),
    async start(role, input = {}) {
      await shell('llm-orchestrator budget spend --tier S --area none');
      return tool('Agent', { subagent_type: `llm-orchestrator:${role}`, prompt: `Read ${file} first, then do the work.`, ...input });
    },
    resume: (to) => tool('SendMessage', { to, message: 'one more case fails: fix it', summary: 'fix the failing case' }),
  };
  if (request !== null) await send('UserPromptSubmit', { prompt: request });
  return r;
}

/** A DEPLOY run with one change made: its release waits for a test run that passed after it. */
async function deploy(t, options = {}) {
  const r = await rig(t, { request: 'deploy the release: push the branch and publish the package', ...options });
  await r.tool('Skill', { skill: 'orchestrate-core' });
  assert.equal(denied(await r.shell('llm-orchestrator run start --type DEPLOY --shards 1')), null, 'the DEPLOY run opens');
  assert.equal(denied(await r.tool('Edit', { file_path: join(r.root, 'src/a.mjs'), old_string: 'a', new_string: 'b' })), null, 'the change');
  return r;
}

const CLAUDE_PASSED = { stdout: '# pass 12\n# fail 0\n', stderr: '', interrupted: false, isImage: false };

/** A shell line, then what Claude Code reports of it when it exited 0 (PostToolUse, no exit code). */
async function ranAndExited0(r, command, response = CLAUDE_PASSED) {
  const tool_use_id = `run-${Math.random().toString(16).slice(2)}`;
  const input = { command };
  assert.equal(denied(await r.tool('Bash', input, { tool_use_id })), null, `\`${command}\` is allowed`);
  await r.send('PostToolUse', { tool_name: 'Bash', tool_input: input, tool_use_id, tool_response: response });
}

const pushRefused = async (r) => /test/i.test(denied(await r.shell('git push origin main')) ?? '');

// ------------------------------------------------------------------ B1
test('B1: a test line whose exit status is masked (pipe, `||`, `;`) is no passed test run for the DEPLOY release', async (t) => {
  for (const command of ['npm test | tail -5', 'npm test || true', 'npm test; echo ok', 'npm test | tee log', 'npm test 2>&1 | tail -20', '! npm test', 'npm test & wait']) {
    const r = await deploy(t);
    await ranAndExited0(r, command);
    assert.ok(await pushRefused(r), `\`${command}\` exited 0 whatever the tests did: the push still waits`);
  }
  for (const command of ['npm test', 'set -o pipefail; npm test | tail -5', 'set -euo pipefail; npm test 2>&1 | tail -20', 'npm test && echo done', 'cd . && npm test', 'npm test;']) {
    const r = await deploy(t);
    await ranAndExited0(r, command);
    assert.equal(await pushRefused(r), false, `\`${command}\` exits 0 only when the tests passed: the push goes ahead`);
  }
});

// The light run's close is the other "check passed" decision: `check && run close`.
const T0 = Date.parse('2026-12-04T10:00:00Z');
const claude = (event, extra = {}) => normalizePayload({ hook_event_name: event, session_id: 's1', cwd: '/p', ...extra });
const bash = (command) => claude('PreToolUse', { tool_name: 'Bash', tool_input: { command } });
const edit = (file_path) => claude('PreToolUse', { tool_name: 'Edit', tool_input: { file_path, old_string: 'a', new_string: 'b' } });
const PROMPT = claude('UserPromptSubmit');
const LIGHT = bash('llm-orchestrator run start --light --type BUG_FIX');
const SKILL = claude('PreToolUse', { tool_name: 'Skill', tool_input: { skill: 'orchestrate-core' } });
const OPS = bash('llm-orchestrator run start --type OPS --shards 1 --pre "nginx -T" --rollback "git checkout deploy/nginx.conf"');
function last(events) {
  let session = emptySession('s1');
  let output = null;
  let now = T0;
  for (const event of events) ({ session, output } = decide(session, event, (now += 1000)));
  return output?.kind === 'deny' ? `deny:${output.why}` : output?.kind ?? null;
}

test('B1: a light run\'s `check && run close` with the check\'s status masked by a pipe is no verified close', () => {
  const close = 'llm-orchestrator run close';
  for (const check of ['npm test | tail -5', 'npm test | tee log']) {
    assert.equal(last([PROMPT, LIGHT, edit('/p/src/a.mjs'), bash(`${check} && ${close}`)]), 'deny:light_unverified', `\`${check} && run close\``);
  }
  for (const check of ['npm test', 'set -o pipefail; npm test | tail -5', 'npm test && echo ok']) {
    assert.notEqual(last([PROMPT, LIGHT, edit('/p/src/a.mjs'), bash(`${check} && ${close}`)]), 'deny:light_unverified', `\`${check} && run close\` still verifies`);
  }
});

// ------------------------------------------------------------------ B2
test('B2: a Codex PostToolUse with no exit status is no passed test run; every shape that carries one is read; the run still closes', async (t) => {
  const codex = { harness: 'codex', extra: { turn_id: 'turn-1' } };
  const shapes = [
    ['exit_code field', { exit_code: 0, stdout: '# pass 3\n', stderr: '' }, true],
    ['exitCode field', { exitCode: 0, output: '# pass 3\n' }, true],
    ['metadata.exit_code', { output: '# pass 3\n', metadata: { exit_code: 0, duration_seconds: 1.2 } }, true],
    ['text with Exit code: 0', 'Exit code: 0\nWall time: 1.2 seconds\nOutput:\n# pass 3\n', true],
    ['text with Process exited with code 0', { output: 'Chunk ID: 1\nWall time: 1.2 seconds\nProcess exited with code 0\nOutput:\n# pass 3\n' }, true],
    ['text with Exit code: 1', 'Exit code: 1\nWall time: 1.2 seconds\nOutput:\n# fail 1\n', false],
    ['metadata.exit_code 1', { output: '# fail 1\n', metadata: { exit_code: 1 } }, false],
    ['no status: plain text', '# pass 3\n# fail 0\n', false],
    ['no status: an object without a code', { stdout: '# pass 3\n', stderr: '' }, false],
    ['no status: no response', undefined, false],
  ];
  for (const [shape, response, passes] of shapes) {
    const r = await deploy(t, codex);
    const tool_use_id = `codex-${Math.random().toString(16).slice(2)}`;
    const input = { command: 'npm test' };
    assert.equal(denied(await r.tool('Bash', input, { tool_use_id })), null, `${shape}: the test command is allowed`);
    await r.send('PostToolUse', { tool_name: 'Bash', tool_input: input, tool_use_id, ...(response === undefined ? {} : { tool_response: response }) });
    assert.equal(await pushRefused(r), !passes, `${shape}: ${passes ? 'a passed test run' : 'no passed test run'}`);
    assert.equal(denied(await r.shell('llm-orchestrator run close')), null, `${shape}: the Codex DEPLOY run still closes`);
  }
});

test('B2: Claude Code\'s PostToolUse (no exit code, fired only for a call that exited 0) still counts as passed', async (t) => {
  const r = await deploy(t);
  await ranAndExited0(r, 'npm test');
  assert.equal(await pushRefused(r), false);
});

// ------------------------------------------------------------------ B3
test('B3: a release spelled with quotes or a backslash inside the word is still a release (decided on parsed words)', async (t) => {
  const r = await deploy(t);
  for (const command of ["git pu''sh origin main", 'git "pu"sh origin main', 'npm pub\\lish', "npm 'publish'", 'git p\\ush']) {
    assert.match(denied(await r.shell(command)) ?? '', /test/i, `\`${command}\` waits for a passed test run`);
  }
  assert.equal(denied(await r.shell('git status')), null, 'a line that releases nothing is not held');
  // Padding past the analysis limit does not hide a release: HEAD read such a line to the script limit, and so does this.
  const pad = 'x'.repeat(21000);
  for (const command of [`git push origin main # ${pad}`, `git push origin main; echo '${pad}'`, `npm publish && true # ${pad}`, `echo '${pad}'; git push origin main`]) {
    // CPU time, not wall time: a loaded machine does not grow it.
    const started = process.cpuUsage();
    assert.match(denied(await r.shell(command)) ?? '', /test/i, `a ${command.length}-character release waits for a passed test run`);
    const used = process.cpuUsage(started);
    assert.ok((used.user + used.system) / 1000 < 3000, 'and is decided inside the 3 s hook timeout, by its CPU time');
  }
  assert.equal(denied(await r.shell(`echo '${pad}'`)), null, 'a long line that releases nothing is not held for a test run');
});

// ------------------------------------------------------------------ B4
test('B4: a test run started before a change and finished after it does not verify that change', async (t) => {
  const r = await deploy(t);
  const tool_use_id = 'race-1';
  const input = { command: 'npm test' };
  assert.equal(denied(await r.tool('Bash', input, { tool_use_id })), null);
  assert.equal(denied(await r.tool('Edit', { file_path: join(r.root, 'src/b.mjs'), old_string: 'a', new_string: 'b' }, { agent_id: 'sub1', agent_type: FIXER })), null, 'a change lands while the tests run');
  await r.send('PostToolUse', { tool_name: 'Bash', tool_input: input, tool_use_id, tool_response: CLAUDE_PASSED });
  assert.ok(await pushRefused(r), 'the change landed between the start and the end of the test run: the push still waits');
  // A test run with nothing landing during it clears the release.
  await ranAndExited0(r, 'npm test');
  assert.equal(await pushRefused(r), false, 'a test run with no change during it clears the release');
});

test('B4: a test suite a subagent runs clears the release like the main thread\'s, and a change during it voids it the same way', async (t) => {
  const sub = { agent_id: 'checker1', agent_type: FIXER };
  const run = async (r, id, between = null) => {
    const input = { command: 'npm test' };
    assert.equal(denied(await r.tool('Bash', input, { tool_use_id: id, ...sub })), null, 'the subagent\'s test run is allowed');
    if (between) await between();
    await r.send('PostToolUse', { tool_name: 'Bash', tool_input: input, tool_use_id: id, tool_response: CLAUDE_PASSED, ...sub });
  };
  // A subagent's passed test run, nothing landing during it: the release goes ahead (as HEAD had it).
  const clean = await deploy(t);
  await run(clean, 'sub-pass');
  assert.equal(await pushRefused(clean), false, 'a subagent\'s passed test suite clears the release');
  // A change by the main thread or by a subagent between its start and its end: the push still waits.
  for (const [who, extra] of [['main thread', {}], ['subagent', { agent_id: 'fix9', agent_type: FIXER }]]) {
    const r = await deploy(t);
    await run(r, `sub-race-${who}`, () => r.tool('Edit', { file_path: join(r.root, 'src/c.mjs'), old_string: 'a', new_string: 'b' }, extra));
    assert.ok(await pushRefused(r), `a change by the ${who} during the subagent's test run voids it`);
  }
});

// ------------------------------------------------------------------ B5
// The one relaxation of the group: HEAD refused the `if … then run close` form. The probes show the forms whose close runs
// whatever the check did stay refused, as with `&&`.
test('B5: `if check; then run close; fi` closes a light run like `check && run close`; `||`, `if !`, an else branch and `;` stay refused', () => {
  const close = 'llm-orchestrator run close';
  for (const command of [`if npm test; then ${close}; fi`, `if npm test\nthen ${close}\nfi`, `if npm test && npm run lint; then ${close}; fi`]) {
    assert.equal(last([PROMPT, LIGHT, edit('/p/src/a.mjs'), bash(command)]), null, `\`${command}\` closes the light run verified`);
  }
  for (const command of [
    `npm test || ${close}`,
    `if ! npm test; then ${close}; fi`,
    `if npm test; then echo ok; else ${close}; fi`,
    `npm test; ${close}`,
    `if npm test | tail -1; then ${close}; fi`,
    `if npm test; then echo ok; fi; ${close}`,
    `if npm test || true; then ${close}; fi`,
  ]) {
    assert.equal(last([PROMPT, LIGHT, edit('/p/src/a.mjs'), bash(command)]), 'deny:light_unverified', `\`${command}\` stays refused`);
  }
});

test('B5: an OPS run closes with `if check; then run close; fi` too, and not with `if !`', () => {
  const change = bash('cp /tmp/nginx.conf deploy/nginx.conf');
  assert.equal(last([PROMPT, SKILL, OPS, change, bash('if curl -sf http://localhost/health; then llm-orchestrator run close; fi')]), null);
  assert.equal(last([PROMPT, SKILL, OPS, change, bash('if ! curl -sf http://localhost/health; then llm-orchestrator run close; fi')]), 'deny:ops_unverified');
});

// ------------------------------------------------------------------ B6
async function twoFixers(t) {
  const r = await rig(t);
  await r.tool('Skill', { skill: 'orchestrate-core' });
  await r.shell('llm-orchestrator run start --type FEATURE --shards 3');
  await r.shell('llm-orchestrator dispatch --task-type FEATURE --phase tdd --role llm-orchestrator:test-engineer --area none');
  assert.equal(denied(await r.start('test-engineer')), null);
  assert.equal(denied(await r.start('backend-fixer')), null);
  assert.equal(denied(await r.start('backend-fixer')), null);
  await r.send('SubagentStart', { agent_id: 'fix1', agent_type: FIXER });
  await r.send('SubagentStart', { agent_id: 'fix2', agent_type: FIXER });
  await r.tool('Edit', { file_path: join(r.root, 'src/a.js'), old_string: 'a', new_string: 'b' }, { agent_id: 'fix1', agent_type: FIXER });
  await r.shell('llm-orchestrator dispatch --task-type FEATURE --phase review --role llm-orchestrator:code-reviewer --area none');
  assert.equal(denied(await r.start('code-reviewer')), null);
  await r.send('SubagentStart', { agent_id: 'rev1', agent_type: 'llm-orchestrator:code-reviewer' });
  await r.shell('llm-orchestrator dispatch --task-type FEATURE --phase plan --role llm-orchestrator:orchestrator --area none');
  // The fix-loop breaker waits for a plan subagent that started after the plan dispatch, not for the dispatch alone.
  assert.equal(denied(await r.start('orchestrator')), null);
  await r.send('SubagentStart', { agent_id: 'plan1', agent_type: 'llm-orchestrator:orchestrator' });
  return r;
}

test('B6: a SendMessage by a type two implementers share, while a fix round is owed, is held and counted like a resume by id, with the note', async (t) => {
  const r = await twoFixers(t);
  // Held for the debugging skill, as a resume by id is: the ambiguous target is no way around the fix round.
  const held = denied(await r.resume(FIXER));
  assert.match(held ?? '', /systematic-debugging/, `the ambiguous resume is a fix round: ${held}`);
  assert.match(held ?? '', /more than one implementer/, 'and the refusal carries the ambiguous-target note');
  await r.tool('Skill', { skill: 'superpowers:systematic-debugging' });
  const before = (await r.state()).run;
  const output = await r.resume(FIXER);
  assert.equal(denied(output), null, 'once the skill is loaded the resume goes ahead');
  assert.match(said(output), /more than one implementer/, 'with the note');
  const after = (await r.state()).run;
  assert.equal(after.implementer_starts, before.implementer_starts + 1, 'and it counts as a round');
  // The same message again, with no feedback since: mid-work, no second round.
  await r.resume(FIXER);
  assert.equal((await r.state()).run.implementer_starts, after.implementer_starts, 'a repeat with no feedback between is no new round');
});

// ------------------------------------------------------------------ B7
// Backslashes are separators for a path with a drive letter or a UNC prefix, and for every path when the gate runs on Windows
// or the session's cwd (or the project root) is a Windows path; on POSIX otherwise a backslash is a character of the name.
test('B7: a tool input path with backslash separators from a Windows session classifies like the forward-slash path (project file, test file, risk area)', () => {
  const at = (file_path) => {
    const root = file_path.includes('\\') ? 'C:\\p' : '/p';
    return normalizePayload({ hook_event_name: 'PreToolUse', session_id: 's', cwd: root, tool_name: 'Edit', tool_input: { file_path, old_string: 'a', new_string: 'b' } }, { root });
  };
  // Edits and writes are hashes of the absolute path, which differs between C:\\p and /p: whether each edit is a test file is compared.
  const facts = (event) => ({
    edits: event.edits.map((entry) => entry.test), writes: event.writes?.length, risk: event.risk, sourceChange: event.sourceChange, projectPaths: event.projectPaths,
    riskPaths: event.riskPaths, projectChange: event.projectChange, due: event.use?.due.map((entry) => entry.id),
  });
  for (const [windows, posix] of [
    ['src\\auth\\session.mjs', 'src/auth/session.mjs'],
    ['tests\\parser.test.mjs', 'tests/parser.test.mjs'],
    ['db\\migrations\\001_init.sql', 'db/migrations/001_init.sql'],
    ['src\\parser.py', 'src/parser.py'],
    ['C:\\p\\src\\parser.py', '/p/src/parser.py'],
  ]) {
    assert.deepEqual(facts(at(windows)), facts(at(posix)), `\`${windows}\` is \`${posix}\``);
  }
  // A path the shell writes, the same.
  const shell = (command, root) => normalizePayload({ hook_event_name: 'PreToolUse', session_id: 's', cwd: root, tool_name: 'Write', tool_input: { file_path: command, content: 'x' } }, { root });
  assert.equal(shell('src\\auth\\token.mjs', 'C:\\p').risk, shell('src/auth/token.mjs', '/p').risk);
});

test('B7: on POSIX, under a POSIX cwd, a backslash in a path is part of the name: `/proj/x\\..\\..\\elsewhere.js` is inside the project', { skip: process.platform === 'win32' }, () => {
  const at = (file_path) => normalizePayload({ hook_event_name: 'PreToolUse', session_id: 's', cwd: '/proj', tool_name: 'Edit', tool_input: { file_path, old_string: 'a', new_string: 'b' } }, { root: '/proj' });
  for (const file_path of ['/proj/x\\..\\..\\elsewhere.js', 'x\\..\\..\\elsewhere.js']) {
    const event = at(file_path);
    assert.equal(event.projectChange, true, `\`${file_path}\` is a file of /proj`);
    assert.equal(event.sourceChange, true, `\`${file_path}\` is a source change in /proj`);
  }
  // A drive path still reads its backslashes as separators on POSIX.
  assert.equal(at('C:\\other\\a.js').projectChange, true, 'a path on a drive the gate cannot place still counts as a change');
});

// ------------------------------------------------------------------ B9
test('B9: OpenCode and Kilo refusals name roles bare, as those harnesses know them; Claude Code (and no harness) namespaced', async (t) => {
  for (const harness of ['opencode', 'kilo']) {
    const r = await rig(t, { harness, noCwd: true });
    await r.tool('Skill', { skill: 'orchestrate-core' });
    assert.equal(denied(await r.shell('llm-orchestrator run start --type FEATURE --shards 2')), null, `${harness}: the run opens`);
    const refusal = denied(await r.tool('task', { subagent_type: 'general', description: 'do it', prompt: 'do it' })) ?? '';
    assert.match(refusal, /backend-fixer/, `${harness}: the refusal names roles: ${refusal}`);
    assert.doesNotMatch(refusal, /llm-orchestrator:(backend-fixer|explore|general|<role>)/, `${harness}: no plugin namespace on a role`);
  }
  assert.equal(roleName('backend-fixer', 'opencode'), 'backend-fixer');
  assert.equal(roleName('backend-fixer', 'kilo'), 'backend-fixer');
  assert.equal(roleName('backend-fixer', 'codex'), 'backend-fixer');
  assert.equal(roleName('backend-fixer', 'claude'), 'llm-orchestrator:backend-fixer');
  assert.equal(roleName('backend-fixer', ''), 'llm-orchestrator:backend-fixer', 'no harness named is Claude Code, the default of the hooks');
});
