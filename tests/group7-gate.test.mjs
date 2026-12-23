// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// Group 7, the gate rows (G7-1 .. G7-10): subagent aliases and resumes, the close check on one line, the version notice,
// the DEPLOY push gate, the request file's proposal, and a Bash line past the analysis limit. Everything goes through
// `handleHook` in real temporary projects, with the payloads the harnesses send. One test per row; the row is in the name.
//
// Payload facts the rows rest on (Claude Code hooks reference, code.claude.com/docs/en/hooks):
//   - PostToolUse of Bash: { hook_event_name, tool_name, tool_input, tool_response: { stdout, stderr, interrupted, isImage },
//     tool_use_id, ... }. It carries no exit code: only a call that succeeded fires it.
//   - PostToolUseFailure of Bash (a command that exited non-zero): { hook_event_name: 'PostToolUseFailure', tool_name,
//     tool_input, tool_use_id, error: 'Exit code 1\n<output>', is_interrupt: false, duration_ms }.
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

import { applyPromptKind, handleHook, normalizePayload } from '../lib/flow-gate.mjs';
import { requestPath } from '../lib/request-file.mjs';
import { skippableIds } from '../lib/tool-use.mjs';

const denied = (output) => (output?.hookSpecificOutput?.permissionDecision === 'deny' ? output.hookSpecificOutput.permissionDecisionReason : null);
const said = (output) => output?.hookSpecificOutput?.additionalContext ?? '';
const hashOf = (value) => createHash('sha256').update(value).digest('hex').slice(0, 12);
const FIXER = 'llm-orchestrator:backend-fixer';

/** A request that reads MODERATE: two interfaces, a few kilobytes. A SIMPLE one owes no failing test first. */
const MODERATE = (() => {
  const parts = ['Implement the following interfaces.'];
  for (let index = 0; index < 2; index += 1) parts.push(`### Interface ${index}\n\`\`\`python\ndef handler_${index}(value, strict=False):\n    ...\n\`\`\`\nIt raises ValueError when the value is invalid.`);
  let text = parts.join('\n\n');
  while (Buffer.byteLength(text) < 3000) text += '\nThe behaviour is described in prose here, with the surrounding context of the product.';
  return text;
})();

// Every reminder is skipped except the two checks a typed code run owes (review and delegation).
const TOOL_SKIPS = skippableIds().filter((id) => id !== 'review' && id !== 'delegation').join(',');

/**
 * One session in its own real project and home. `request: null` sends no prompt. `extra` joins every payload
 * (Codex: `turn_id`); `harness` names the harness the way the plugin does; `noCwd` leaves `cwd` out of every payload, as
 * OpenCode and Kilo do.
 */
async function rig(t, { request = MODERATE, harness = null, extra = {}, session = 's1', skips = TOOL_SKIPS, noCwd = false } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'g7-gate-'));
  const home = await mkdtemp(join(tmpdir(), 'g7-gate-home-'));
  t.after(() => Promise.all([rm(root, { recursive: true, force: true }), rm(home, { recursive: true, force: true })]));
  await mkdir(join(root, '.git'));
  await mkdir(join(root, '.orchestrator-run'));
  let now = Date.now();
  let calls = 0;
  const env = { LLM_ORCHESTRATOR_SKIP_TOOLS: skips, LLM_ORCHESTRATOR_STATE: join(home, 'state') };
  const send = (hook_event_name, more = {}) => handleHook({
    payload: { hook_event_name, session_id: session, ...(noCwd ? {} : { cwd: root }), tool_use_id: `t${++calls}`, prompt_id: `p${++calls}`, ...(harness ? { harness } : {}), ...extra, ...more },
    project: root, env, home, now: (now += 1000),
  });
  const tool = (tool_name, tool_input, more = {}) => send('PreToolUse', { tool_name, tool_input, ...more });
  const shell = (command, more) => tool('Bash', { command }, more);
  const file = requestPath(root, session);
  const r = {
    root, home, send, tool, shell, file,
    state: async () => JSON.parse(await readFile(join(root, '.orchestrator-run', 'sessions', `${session}.json`), 'utf8')),
    /** A routed Agent call of a role, as the main thread makes it. */
    async start(role, input = {}) {
      await shell('llm-orchestrator budget spend --tier S --area none');
      return tool('Agent', { subagent_type: `llm-orchestrator:${role}`, prompt: `Read ${file} first, then do the work.`, ...input });
    },
    resume: (to) => tool('SendMessage', { to, message: 'one more case fails: fix it', summary: 'fix the failing case' }),
  };
  if (request !== null) await send('UserPromptSubmit', { prompt: request });
  return r;
}

/** A FEATURE run past its failing test: the next builder may start. */
async function feature(t, options) {
  const r = await rig(t, options);
  await r.tool('Skill', { skill: 'orchestrate-core' });
  await r.shell('llm-orchestrator run start --type FEATURE --shards 3');
  await r.shell('llm-orchestrator dispatch --task-type FEATURE --phase tdd --role llm-orchestrator:test-engineer --area none');
  assert.equal(denied(await r.start('test-engineer')), null, 'the test-engineer starts');
  return r;
}

/** The implementer `id` changes a project file; a routed reviewer then starts; the plan phase is dispatched for what follows. */
async function review(r, { reviewer = {}, startedWith = {} } = {}) {
  await r.tool('Edit', { file_path: join(r.root, 'src/a.js'), old_string: 'a', new_string: 'b' }, { agent_id: 'fix1', agent_type: FIXER });
  await r.shell('llm-orchestrator dispatch --task-type FEATURE --phase review --role llm-orchestrator:code-reviewer --area none');
  assert.equal(denied(await r.start('code-reviewer', reviewer)), null, 'the reviewer starts');
  await r.send('SubagentStart', { agent_id: 'rev1', agent_type: 'llm-orchestrator:code-reviewer', ...startedWith });
  await r.shell('llm-orchestrator dispatch --task-type FEATURE --phase plan --role llm-orchestrator:orchestrator --area none');
}

const waitingTotal = (run) => Object.values(run.implementer_waiting ?? {}).reduce((sum, count) => sum + (Number.isInteger(count) ? count : 0), 0);

// ------------------------------------------------------------------ G7-1
test('G7-1: a resumed implementer\'s repeat SubagentStart, after the seen window, never binds a name that waits for another agent', async (t) => {
  const r = await feature(t);
  assert.equal(denied(await r.start('backend-fixer', { name: 'fixer-a' })), null);
  await r.send('SubagentStart', { agent_id: 'fixA', agent_type: FIXER });
  assert.equal(denied(await r.start('backend-fixer', { name: 'fixer-b' })), null, 'a second named call is in flight');
  // fixA's first start has left the gate's window of 64 seen events, so its repeat start is not dropped as a duplicate.
  for (let index = 0; index < 70; index += 1) await r.tool('Read', { file_path: join(r.root, 'src/a.js') });
  await r.send('SubagentStart', { agent_id: 'fixA', agent_type: FIXER });
  await r.send('SubagentStart', { agent_type: FIXER, agent_id: 'fixB' });
  const agents = (await r.state()).run.implementer_agents;
  assert.equal(agents[hashOf('fixer-b')]?.id, hashOf('fixB'), 'the name fixer-b belongs to fixB, the agent that started for its call');
  assert.notEqual(agents[hashOf('fixer-b')]?.id, hashOf('fixA'), 'fixA, which had started long before, was not given the name');
});

// ------------------------------------------------------------------ G7-2
test('G7-2: implementer_waiting is reset when a reviewer starts, so a call that never started does not leave a count behind', async (t) => {
  const r = await feature(t);
  // Two calls of the role, one of them (named) never starts a subagent: its count stays waiting.
  assert.equal(denied(await r.start('backend-fixer', { name: 'ghost' })), null);
  assert.equal(denied(await r.start('backend-fixer')), null);
  await r.send('SubagentStart', { agent_id: 'fix1', agent_type: FIXER });
  assert.equal(waitingTotal((await r.state()).run), 1, 'a call is still waiting for a start before the review');
  await r.tool('Edit', { file_path: join(r.root, 'src/a.js'), old_string: 'a', new_string: 'b' }, { agent_id: 'fix1', agent_type: FIXER });
  await r.shell('llm-orchestrator dispatch --task-type FEATURE --phase review --role llm-orchestrator:code-reviewer --area none');
  assert.equal(denied(await r.start('code-reviewer')), null);
  await r.send('SubagentStart', { agent_id: 'rev1', agent_type: 'llm-orchestrator:code-reviewer' });
  assert.equal(waitingTotal((await r.state()).run), 0, 'the reviewer\'s start leaves no implementer call waiting');
  // A run that closes drops its state with it: a new run starts with nothing waiting (this part holds before the change too).
});

// ------------------------------------------------------------------ G7-3
test('G7-3: once two implementers of one type have started, a SendMessage by that type is no round for a guessed agent', async (t) => {
  const r = await feature(t);
  assert.equal(denied(await r.start('backend-fixer')), null);
  assert.equal(denied(await r.start('backend-fixer')), null);
  await r.send('SubagentStart', { agent_id: 'fix1', agent_type: FIXER });
  await r.send('SubagentStart', { agent_id: 'fix2', agent_type: FIXER });
  await review(r);
  const before = (await r.state()).run;
  // Resuming by id still names its agent: a fix round, held for the debugging skill.
  assert.match(denied(await r.resume('fix2')) ?? '', /systematic-debugging/, 'a resume by id is still a fix round');
  // Group 8 B6: while a fix round is owed, the ambiguous type is no way around it: held like a resume by id, with the note
  // (tests/group8-gate.test.mjs). Neither agent is guessed: no agent's own mark moves.
  const ambiguous = denied(await r.resume(FIXER));
  assert.match(ambiguous ?? '', /systematic-debugging/, `a fix round is owed, so the ambiguous resume is held as one: ${ambiguous}`);
  assert.match(ambiguous ?? '', /more than one implementer/, 'with the note that the type names two agents');
  const after = (await r.state()).run;
  assert.equal(after.implementer_starts, before.implementer_starts, 'a held resume counts nothing yet');
  assert.equal(after.rounds, before.rounds, 'and no round is recorded');
  for (const id of Object.keys(before.implementer_marks ?? {})) assert.equal(after.implementer_marks?.[id], before.implementer_marks[id], 'and no agent\'s mark moves');
});

// ------------------------------------------------------------------ G7-4
test('G7-4: a SendMessage to a reviewer by the name it was started with gets the resumed-reviewer note', async (t) => {
  const named = [
    ['the Agent call gave the name', { reviewer: { name: 'rev-a' }, startedWith: {} }, 'rev-a'],
    ['the Agent call gave the name (with a [ref] suffix)', { reviewer: { name: 'rev-a' }, startedWith: {} }, 'rev-a [abc]'],
    ['the SubagentStart carried the name', { reviewer: {}, startedWith: { name: 'rev-b' } }, 'rev-b'],
  ];
  for (const [how, options, to] of named) {
    const r = await feature(t);
    assert.equal(denied(await r.start('backend-fixer')), null);
    await r.send('SubagentStart', { agent_id: 'fix1', agent_type: FIXER });
    await review(r, options);
    const before = (await r.state()).run.implementer_starts;
    const output = await r.resume(to);
    assert.equal(denied(output), null, `${how}: the message is allowed`);
    assert.match(said(output), /resum/i, `${how}: "${to}" is read as the reviewer`);
    assert.match(said(output), /not count/i, how);
    assert.match(said(output), /new reviewer/i, how);
    assert.equal((await r.state()).run.implementer_starts, before, `${how}: a reviewer is no implementer round`);
  }
});

// ------------------------------------------------------------------ G7-5
// Codex's `send_input` (the tool that resumes a spawned agent: { id, message }) is read like SendMessage. The gate already
// sees Codex's `spawn_agent` through the same PreToolUse hook (tests/enforced-flow.test.mjs, "Codex: ..."), so this is not a skip.
// Codex's children are built-in types (`default`), which the gate does not track as implementers: only the resumed reviewer is observable.
test('G7-5: Codex send_input to a reviewer child is a SendMessage: the resumed-reviewer note', async (t) => {
  for (const tool of ['send_input', 'collaboration.send_input']) {
    const r = await rig(t, { request: null, harness: 'codex', extra: { turn_id: 'turn-1' } });
    const child = (agent_id, agent_type = 'default') => ({ agent_id, agent_type });
    const ok = (output, what) => assert.equal(denied(output), null, `${what}: ${denied(output)}`);
    await r.tool('Skill', { skill: 'orchestrate-core' });
    ok(await r.shell('llm-orchestrator run start --type FEATURE --shards 1'), 'run start');
    ok(await r.shell('llm-orchestrator dispatch --task-type FEATURE --area none --phase tdd --role test-engineer'), 'tdd dispatch');
    ok(await r.tool('spawn_agent', { message: 'x', agent_type: 'test-engineer' }), 'the test-engineer start');
    await r.send('SubagentStart', child('test', 'test-engineer'));
    ok(await r.shell('llm-orchestrator dispatch --task-type FEATURE --area none --phase implementation --role backend-fixer'), 'implementation dispatch');
    ok(await r.tool('spawn_agent', { message: 'x' }), 'the implementer start');
    await r.send('SubagentStart', child('impl'));
    ok(await r.tool('apply_patch', { command: '*** Begin Patch\n*** Update File: src/a.mjs\n*** End Patch' }, child('impl')), 'the child\'s patch');
    ok(await r.shell('llm-orchestrator dispatch --task-type FEATURE --area none --phase review --role code-reviewer'), 'review dispatch');
    ok(await r.tool('spawn_agent', { message: 'x' }), 'the reviewer start');
    await r.send('SubagentStart', child('review'));
    ok(await r.shell('python3 scripts/check.py', child('review')), 'the reviewer\'s check');
    const output = await r.tool(tool, { id: 'review', message: 'look again at the second case' });
    assert.equal(denied(output), null, `${tool} is allowed`);
    assert.match(said(output), /resum/i, `${tool}: the reviewer is resumed`);
    assert.match(said(output), /not count/i, `${tool}: it is no review`);
    assert.doesNotMatch(said(output), /SendMessage|Agent tool|Agent call/, `${tool}: no tool that Codex has not`);
  }
});

// ------------------------------------------------------------------ G7-6
// The check on the line that closes: `npm test && run close` counts (as it does in a light run and an OPS run), the same
// line joined by `;` or `||` does not (the close runs whether or not the check passed).
const OPS_START = 'llm-orchestrator run start --type OPS --shards 1 --pre "nginx 1.24 running, health answers 200" --rollback "restore nginx.conf.bak and reload"';
const closeLines = (check) => [[`${check} && llm-orchestrator run close`, true], [`${check} ; llm-orchestrator run close`, false], [`${check} || llm-orchestrator run close`, false]];

test('G7-6: a test runner joined by && before `run close` is the verification; joined by ; or || it is not (OPS and light runs)', async (t) => {
  const kinds = [
    ['OPS', 'restart nginx on the staging server and check the health endpoint', OPS_START, 'deploy/nginx.conf', 'curl -sf http://localhost/health', /check|command|verif/i],
    ['light', 'fix the bug in the parser', 'llm-orchestrator run start --light --type BUG_FIX', 'src/a.mjs', 'npm test', /nothing ran after/i],
  ];
  for (const [kind, request, start, changed, check, reason] of kinds) {
    for (const [line, counts] of closeLines(check)) {
      const r = await rig(t, { request });
      await r.tool('Skill', { skill: 'orchestrate-core' });
      assert.equal(denied(await r.shell(start)), null, `${kind}: the run opens`);
      assert.equal(denied(await r.tool('Edit', { file_path: join(r.root, changed), old_string: 'a', new_string: 'b' })), null, `${kind}: the change`);
      const output = await r.shell(line);
      if (counts) assert.equal(denied(output), null, `${kind}: \`${line}\` carries its own check: ${denied(output)}`);
      else assert.match(denied(output) ?? '', reason, `${kind}: \`${line}\` runs the close whether or not the check passed, so it must be refused`);
    }
  }
});

// ------------------------------------------------------------------ G7-7
// The gate's own version is the package's (`package.json` next to `lib/`); the installed plugin's is what Claude Code
// records in `<home>/.claude/plugins/installed_plugins.json` (key `llm-orchestrator@<marketplace>`, entries with `version` and
// `installPath`) and in the cache directory `<home>/.claude/plugins/cache/<marketplace>/llm-orchestrator/<version>/`.
// The test writes both into a temporary home and never reads the real one.
const RUNNING = JSON.parse(await readFile(fileURLToPath(new URL('../package.json', import.meta.url)), 'utf8')).version;
const [MAJOR, MINOR, PATCH] = RUNNING.split('.').map(Number);
// A patch number whose digits compare lower as text than the running one's, so a string comparison would miss it.
const NEWER = `${MAJOR}.${MINOR}.${PATCH + 100}`;

async function pluginHome(t, version) {
  const home = await mkdtemp(join(tmpdir(), 'g7-version-home-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const plugins = join(home, '.claude', 'plugins');
  const installPath = join(plugins, 'cache', 'tbogdan', 'llm-orchestrator', version);
  await mkdir(installPath, { recursive: true });
  await writeFile(join(installPath, 'package.json'), JSON.stringify({ name: 'llm-orchestrator', version }));
  await writeFile(join(plugins, 'installed_plugins.json'), JSON.stringify({
    version: 2,
    plugins: { 'llm-orchestrator@tbogdan': [{ scope: 'user', installPath, version, installedAt: '2026-09-22T23:01:10.033Z', lastUpdated: '2026-12-03T19:24:44.131Z' }] },
  }));
  return home;
}

test('G7-7: a hook running an older version than the installed plugin tells the user once per session to restart', async (t) => {
  const project = await mkdtemp(join(tmpdir(), 'g7-version-'));
  t.after(() => rm(project, { recursive: true, force: true }));
  await mkdir(join(project, '.git'));
  let now = Date.now();
  const env = { LLM_ORCHESTRATOR_STATE: join(project, 'state') };
  const hook = (home, session, hook_event_name, extra = {}) => handleHook({ payload: { hook_event_name, session_id: session, cwd: project, ...extra }, project, env, home, now: (now += 1000) });
  const newer = await pluginHome(t, NEWER);
  // Opens with SessionStart: said there, and not again on the prompts that follow.
  const start = await hook(newer, 'a', 'SessionStart', { source: 'startup' });
  assert.match(said(start), /restart/i, `SessionStart (running ${RUNNING}, installed ${NEWER}): ${JSON.stringify(start)}`);
  assert.match(said(start), new RegExp(NEWER.replaceAll('.', '\\.')), 'it names the installed version');
  for (const prompt of ['first', 'second']) assert.doesNotMatch(said(await hook(newer, 'a', 'UserPromptSubmit', { prompt })), /restart/i, `the "${prompt}" prompt after it`);
  assert.doesNotMatch(said(await hook(newer, 'a', 'SessionStart', { source: 'compact' })), /restart/i, 'a later SessionStart of the same session');
  // A session with no SessionStart is told on its first prompt, once.
  assert.match(said(await hook(newer, 'b', 'UserPromptSubmit', { prompt: 'first' })), /restart/i, 'the first prompt');
  assert.doesNotMatch(said(await hook(newer, 'b', 'UserPromptSubmit', { prompt: 'second' })), /restart/i, 'the second prompt');
  // The same or an older installed version says nothing.
  for (const version of [RUNNING, '0.0.1']) {
    const home = await pluginHome(t, version);
    assert.doesNotMatch(said(await hook(home, `c-${version}`, 'SessionStart', { source: 'startup' })), /restart/i, `installed ${version}: SessionStart`);
    assert.doesNotMatch(said(await hook(home, `c-${version}`, 'UserPromptSubmit', { prompt: 'first' })), /restart/i, `installed ${version}: first prompt`);
  }
});

// ------------------------------------------------------------------ G7-8
// A DEPLOY run may push or publish only once a test command ran after its last change and passed. The harness reports a
// failed Bash call as a PostToolUseFailure event (`error` starting `Exit code N`); a successful one as PostToolUse.
test('G7-8: in a DEPLOY run `git push` and `npm publish` wait for a test run after the last change that passed', async (t) => {
  const r = await rig(t, { request: 'deploy the release: push the branch and publish the package' });
  await r.tool('Skill', { skill: 'orchestrate-core' });
  assert.equal(denied(await r.shell('llm-orchestrator run start --type DEPLOY --shards 1')), null, 'the DEPLOY run opens');
  const releases = ['git push origin main', 'npm publish'];
  const refusedAll = async (what) => {
    for (const command of releases) assert.match(denied(await r.shell(command)) ?? '', /test/i, `${what}: \`${command}\` must be refused, naming the test`);
  };
  const change = async () => assert.equal(denied(await r.tool('Edit', { file_path: join(r.root, 'src/a.mjs'), old_string: 'a', new_string: 'b' })), null, 'the change');
  /** A test command and what the harness reports of it. */
  const test_ = async (outcome) => {
    const tool_use_id = `test-${Math.random().toString(16).slice(2)}`;
    const input = { command: 'npm test', description: 'Run the test suite' };
    assert.equal(denied(await r.tool('Bash', input, { tool_use_id })), null, 'the test command is allowed');
    if (outcome === 'passed') {
      await r.send('PostToolUse', { tool_name: 'Bash', tool_input: input, tool_use_id, tool_response: { stdout: '# pass 1134\n# fail 0\n', stderr: '', interrupted: false, isImage: false }, duration_ms: 4187 });
    } else {
      await r.send('PostToolUseFailure', { tool_name: 'Bash', tool_input: input, tool_use_id, error: 'Exit code 1\n# pass 1133\n# fail 1\n', is_interrupt: false, duration_ms: 4187 });
    }
  };
  await change();
  await refusedAll('no test ran since the change');
  await test_('failed');
  await refusedAll('the test after the change failed');
  await test_('passed');
  for (const command of releases) assert.equal(denied(await r.shell(command)), null, `the test passed after the last change: \`${command}\` goes ahead`);
  await change();
  await refusedAll('a change came after the passing test');
});

// ------------------------------------------------------------------ G7-9
// The assistant's last proposal is read from the transcript the harness names (`transcript_path`, a JSONL of `user` and
// `assistant` lines whose `message.content` is a string or a list of blocks); the Stop event carries the same text.
const PROPOSAL = 'Propun urmatorul plan: 1) extrag logica de retry din src/http.mjs intr-un modul separat, 2) adaug backoff exponential cu jitter, 3) acopar cazurile 429 si 503 cu teste. Continui cu acest plan?';

async function proposalSession(t, prompt, kind = null) {
  const r = await rig(t, { request: null });
  const transcript = join(r.root, 'transcript.jsonl');
  const lines = [
    { type: 'user', message: { role: 'user', content: 'cum rezolvam retry-urile din clientul http?' } },
    { type: 'assistant', message: { id: 'm1', role: 'assistant', model: 'claude-opus-4-7', content: [{ type: 'tool_use', id: 'tu1', name: 'Read', input: { file_path: 'src/http.mjs' } }], usage: { input_tokens: 10, output_tokens: 5 } } },
    { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu1', content: 'export const get = () => {};' }] } },
    { type: 'assistant', message: { id: 'm2', role: 'assistant', model: 'claude-opus-4-7', content: [{ type: 'text', text: PROPOSAL }], usage: { input_tokens: 10, output_tokens: 80 } } },
  ];
  await writeFile(transcript, `${lines.map((line) => JSON.stringify(line)).join('\n')}\n`);
  const more = { transcript_path: transcript };
  await r.send('Stop', { ...more, last_assistant_message: PROPOSAL });
  await r.send('UserPromptSubmit', { ...more, prompt });
  // The model says what the prompt is (`signal --prompt-kind`): a confirmation carries the proposal, no kind carries nothing.
  if (kind) await applyPromptKind(r.root, { session: 's1', kind, env: { LLM_ORCHESTRATOR_STATE: join(r.home, 'state') }, home: r.home });
  await r.tool('Skill', { skill: 'orchestrate-core' }, more);
  assert.equal(denied(await r.shell('llm-orchestrator run start --type FEATURE --shards 2', more)), null, 'the run opens');
  return { ...r, request: () => readFile(r.file, 'utf8') };
}

test('G7-9: a run whose prompts are only a confirmation keeps the last assistant proposal in the request file, before the confirmation', async (t) => {
  // The confirmation is English: the orchestrator has no confirmation words of another language (the model maps them). The
  // proposal stays a sample input in another language; the orchestrator has no lexicon.
  const r = await proposalSession(t, 'Yes, continue', 'confirm');
  const text = await r.request();
  assert.ok(text.includes(PROPOSAL), `the request file holds the proposal:\n${text}`);
  assert.ok(text.includes('Yes, continue'), 'and the confirmation');
  assert.ok(text.indexOf(PROPOSAL) < text.indexOf('Yes, continue'), 'the proposal comes first');
});

test('S2: the same words with no kind are new work: the request file does not carry the proposal', async (t) => {
  const r = await proposalSession(t, 'Yes, continue');
  const text = await r.request();
  assert.equal(text.includes(PROPOSAL), false, `a bare confirmation with no kind carries nothing:\n${text}`);
});

test('G7-9: a request that is not a confirmation is written as it was, without the proposal', async (t) => {
  const prompt = 'Adauga backoff exponential cu jitter in src/http.mjs si acopera cazurile 429 si 503 cu teste.';
  const r = await proposalSession(t, prompt);
  assert.equal((await r.request()).trim(), prompt);
});

// ------------------------------------------------------------------ G7-10
// A line longer than the analysis limit (20000 characters) is not read to its end: in an enforced code run it is a change.
test('G7-10: a Bash line past the analysis limit is a project change in a code run: refused on the main thread, and it takes a passed review back', async (t) => {
  const lines = {
    'a long echo (20500 characters)': `echo "${'x'.repeat(20500)}"`,
    'a long write past the whole-line limit (250000 characters)': `echo "${'x'.repeat(250000)}" > src/a.mjs`,
  };
  for (const [what, command] of Object.entries(lines)) {
    const main = await feature(t);
    const answer = await main.shell(command);
    assert.match(denied(answer) ?? '', /--phase implementation\b/, `${what}: the main thread may not change the project, and the line is read as a change`);

    // An implementer's long line after a review leaves that review stale: the run cannot close on it.
    const r = await feature(t);
    assert.equal(denied(await r.start('backend-fixer')), null);
    await r.send('SubagentStart', { agent_id: 'fix1', agent_type: FIXER });
    await review(r);
    assert.equal((await r.state()).run.reviewed, true, 'the work was reviewed');
    assert.equal(denied(await r.shell(command, { agent_id: 'fix1', agent_type: FIXER })), null, `${what}: a subagent may run it`);
    assert.notEqual((await r.state()).run.reviewed, true, `${what}: the review of the work before it no longer stands`);
  }
});

// ------------------------------------------------------------------ G7-11
// A file outside the project root (a scratch script under the temp directory, a file of another repository) is not the
// project's code: editing it is no production-code edit for `workflow.tdd`, and no main-thread change for delegation.
// The gate once answered an edit of a harness script in the session's scratchpad with the `workflow.tdd` reminder.
const TDD_KEPT = skippableIds().filter((id) => !['review', 'delegation', 'workflow.tdd', 'superpowers-workflows', 'superpowers', 'using-superpowers'].includes(id)).join(',');
const TDD_SAID = /workflow\.tdd|production code/;

test('G7-11: a file outside the project root is never production code: no workflow.tdd reminder and no delegation refusal', async (t) => {
  const scratch = await mkdtemp(join(tmpdir(), 'g7-scratchpad-'));
  const repo = await mkdtemp(join(tmpdir(), 'g7-other-repo-'));
  t.after(() => Promise.all([rm(scratch, { recursive: true, force: true }), rm(repo, { recursive: true, force: true })]));
  await mkdir(join(repo, '.git'));
  // The session scratchpad's own spelling too (never created: the gate only reads the path).
  const SCRATCHPAD = '/private/tmp/claude-501/g7-session/scratchpad/harness.py';
  for (const outside of [join(scratch, 'harness.py'), SCRATCHPAD, join(repo, 'src', 'tool.mjs')]) {
    const r = await feature(t, { skips: TDD_KEPT });
    const calls = [
      ['a main-thread Edit', () => r.tool('Edit', { file_path: outside, old_string: 'a', new_string: 'b' })],
      ['a main-thread Write', () => r.tool('Write', { file_path: outside, content: 'print(1)\n' })],
      ['a main-thread shell write', () => r.shell(`printf 'x' > ${outside}`)],
    ];
    for (const [what, call] of calls) {
      const output = await call();
      assert.equal(denied(output), null, `${what} of ${outside} is no change to the project: ${denied(output)}`);
      assert.doesNotMatch(said(output), TDD_SAID, `${what} of ${outside} is no production code`);
    }
    // The same run still holds the project's own code to it: a main-thread edit inside is refused, to be delegated.
    assert.match(denied(await r.tool('Edit', { file_path: join(r.root, 'src', 'parser.py'), old_string: 'a', new_string: 'b' })) ?? '', /--phase implementation\b/, 'an edit inside the project is the project\'s');
  }
  // What the call means for the tool rules: an edit inside the project makes `workflow.tdd` due, the same edit outside does not.
  const project = await mkdtemp(join(tmpdir(), 'g7-project-'));
  t.after(() => rm(project, { recursive: true, force: true }));
  const due = (file_path) => normalizePayload({ hook_event_name: 'PreToolUse', session_id: 's', cwd: project, tool_name: 'Edit', tool_input: { file_path, old_string: 'a', new_string: 'b' } }, { root: project })
    .use.due.map((entry) => entry.id);
  assert.ok(due(join(project, 'src', 'parser.py')).includes('workflow.tdd'), 'inside the project: production code');
  assert.ok(due('src/parser.py').includes('workflow.tdd'), 'a path relative to the session: inside');
  for (const outside of [join(scratch, 'harness.py'), SCRATCHPAD, join(repo, 'src', 'tool.mjs')]) assert.ok(!due(outside).includes('workflow.tdd'), `${outside}: no production code`);
});

// ------------------------------------------------------------------ G7-11 (review findings)
// OpenCode and Kilo send no `cwd` in a hook payload, and name the edited file `filePath` (relative to the project).
// With no `cwd` to resolve it from, a relative edit was dropped from the tool rules: no `workflow.tdd` reminder on the first
// edit and no refusal when it was not followed. Without a `cwd` the project root is where a relative path stands.
test('G7-11: a relative edit with no cwd in the payload (OpenCode, Kilo) is the project\'s production code: workflow.tdd is due', () => {
  const project = '/g7-no-cwd/project';
  const due = (tool_name, tool_input) => normalizePayload({ hook_event_name: 'PreToolUse', session_id: 's', tool_name, tool_input }, { root: project })
    .use.due.map((entry) => entry.id);
  assert.ok(due('edit', { filePath: 'src/parser.py', oldString: 'a', newString: 'b' }).includes('workflow.tdd'), 'OpenCode edit, filePath');
  assert.ok(due('Edit', { file_path: 'src/parser.py', old_string: 'a', new_string: 'b' }).includes('workflow.tdd'), 'file_path');
  assert.ok(due('write', { filePath: 'lib/parser.py', content: 'x = 1\n' }).includes('workflow.tdd'), 'OpenCode write');
  assert.ok(!due('edit', { filePath: '/opt/elsewhere/parser.py', oldString: 'a', newString: 'b' }).includes('workflow.tdd'), 'a file outside the project stays no production code');
});

test('G7-11: OpenCode and Kilo main-thread relative edits with no cwd get the workflow.tdd reminder on the first edit and are refused when it is ignored', async (t) => {
  for (const harness of ['opencode', 'kilo']) {
    const r = await rig(t, { skips: TDD_KEPT, harness, noCwd: true });
    await r.tool('Skill', { skill: 'orchestrate-core' });
    assert.equal(denied(await r.shell('llm-orchestrator run start --type FEATURE --shards 1')), null, `${harness}: the run opens`);
    const answers = [];
    for (let index = 0; index < 8; index += 1) answers.push(await r.tool('edit', { filePath: 'src/parser.py', oldString: 'a', newString: 'b' }));
    assert.match(said(answers[0]), /workflow\.tdd/, `${harness}: the first relative edit is answered with the workflow.tdd reminder`);
    const refused = answers.map(denied).filter(Boolean);
    assert.ok(refused.length >= 1, `${harness}: the reminder was ignored for eight edits and none was refused`);
    assert.match(refused[0], /workflow\.tdd/, `${harness}: the refusal names the reminder`);
    assert.match(refused[0], /reminder was not followed/, `${harness}: and says it was not followed`);
  }
});

// ------------------------------------------------------------------ G7-7 (review findings)
// The restart notice is about Claude Code's plugin cache (`<home>/.claude/plugins/installed_plugins.json`). Another harness
// reading that file would tell a Codex, OpenCode or Kilo user to restart for a version of a plugin they did not run.
test('G7-7: the restart notice is said for the claude harness only; Codex, OpenCode and Kilo sessions with the same installed_plugins.json hear nothing', async (t) => {
  const project = await mkdtemp(join(tmpdir(), 'g7-version-harness-'));
  t.after(() => rm(project, { recursive: true, force: true }));
  await mkdir(join(project, '.git'));
  let now = Date.now();
  const env = { LLM_ORCHESTRATOR_STATE: join(project, 'state') };
  const hook = (home, session, hook_event_name, harness, extra = {}) => handleHook({ payload: { hook_event_name, session_id: session, cwd: project, harness, ...extra }, project, env, home, now: (now += 1000) });
  const newer = await pluginHome(t, NEWER);
  assert.match(said(await hook(newer, 'claude-s', 'SessionStart', 'claude', { source: 'startup' })), /restart/i, 'claude: the notice is said');
  for (const harness of ['codex', 'opencode', 'kilo']) {
    assert.doesNotMatch(said(await hook(newer, `${harness}-s`, 'SessionStart', harness, { source: 'startup' })), /restart/i, `${harness}: SessionStart`);
    assert.doesNotMatch(said(await hook(newer, `${harness}-s`, 'UserPromptSubmit', harness, { prompt: 'first' })), /restart/i, `${harness}: the first prompt`);
    assert.doesNotMatch(said(await hook(newer, `${harness}-t`, 'UserPromptSubmit', harness, { prompt: 'first' })), /restart/i, `${harness}: the first prompt of a session with no SessionStart`);
  }
});
