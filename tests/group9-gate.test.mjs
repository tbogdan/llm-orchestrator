// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// Group 9, shard A: flow-gate rows A1 .. A6. Everything goes through `handleHook` in real temporary projects with the
// payloads the harnesses send, or through `normalizePayload` / `detectHeadless` where the row is about how one call reads.
// One test (or a few) per row; the row is in the name.
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import * as gate from '../lib/flow-gate.mjs';
import { opencodePluginFile } from '../adapters/hooks.mjs';
import { requestPath } from '../lib/request-file.mjs';
import { skippableIds } from '../lib/tool-use.mjs';

const { decide, emptySession, handleHook, normalizePayload } = gate;
// Read from the module object so the file loads on a HEAD that lacks it (the row's test then fails, not the whole file).
const detectHeadless = (...args) => gate.detectHeadless(...args);

const denied = (output) => (output?.hookSpecificOutput?.permissionDecision === 'deny' ? output.hookSpecificOutput.permissionDecisionReason : null);
const said = (output) => output?.hookSpecificOutput?.additionalContext ?? '';
const FIXER = 'llm-orchestrator:backend-fixer';
const REVIEWER = 'llm-orchestrator:code-reviewer';
const TOOL_SKIPS = skippableIds().filter((id) => id !== 'review' && id !== 'delegation').join(',');

/** A request that reads MODERATE (two interfaces, a few kilobytes): the FEATURE flow with its failing test first. */
const MODERATE = (() => {
  const parts = ['Implement the following interfaces.'];
  for (let index = 0; index < 2; index += 1) parts.push(`### Interface ${index}\n\`\`\`python\ndef handler_${index}(value, strict=False):\n    ...\n\`\`\`\nIt raises ValueError when the value is invalid.`);
  let text = parts.join('\n\n');
  while (Buffer.byteLength(text) < 3000) text += '\nThe behaviour is described in prose here, with the surrounding context of the product.';
  return text;
})();

async function rig(t, { request = MODERATE, harness = null, extra = {}, session = 's1', env: more = {} } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'g9-gate-'));
  const home = await mkdtemp(join(tmpdir(), 'g9-gate-home-'));
  t.after(() => Promise.all([rm(root, { recursive: true, force: true }), rm(home, { recursive: true, force: true })]));
  await mkdir(join(root, '.git'));
  await mkdir(join(root, '.orchestrator-run'));
  let now = Date.now();
  let calls = 0;
  const env = { LLM_ORCHESTRATOR_SKIP_TOOLS: TOOL_SKIPS, LLM_ORCHESTRATOR_STATE: join(home, 'state'), ...more };
  const send = (hook_event_name, fields = {}) => handleHook({
    payload: { hook_event_name, session_id: session, cwd: root, tool_use_id: `t${++calls}`, prompt_id: `p${++calls}`, ...(harness ? { harness } : {}), ...extra, ...fields },
    project: root, env, home, now: (now += 1000),
  });
  const tool = (tool_name, tool_input, fields = {}) => send('PreToolUse', { tool_name, tool_input, ...fields });
  const shell = (command, fields) => tool('Bash', { command }, fields);
  const file = requestPath(root, session);
  const r = {
    root, home, send, tool, shell,
    state: async () => JSON.parse(await readFile(join(root, '.orchestrator-run', 'sessions', `${session}.json`), 'utf8')),
    async start(role, input = {}) {
      await shell('llm-orchestrator budget spend --tier S --area none');
      return tool('Agent', { subagent_type: `llm-orchestrator:${role}`, prompt: `Read ${file} first, then do the work.`, ...input });
    },
    resume: (to) => tool('SendMessage', { to, message: 'look again after the fix', summary: 'review the fix' }),
  };
  if (request !== null) r.first = await send('UserPromptSubmit', { prompt: request });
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
const held = async (r, command) => /test/i.test(denied(await r.shell(command)) ?? '');

// ------------------------------------------------------------------ A1
test('A1: a release hidden in a substitution, a variable, xargs, find -exec, a child shell\'s stdin or an interpreter one-liner waits for a passed test run', async (t) => {
  const r = await deploy(t);
  const hidden = [
    'echo "$(git push origin main)"',
    'echo `git push origin main`',
    'out=`npm publish`',
    'echo "done: $(npm publish --access public)"',
    'G="git push"; $G origin main',
    'P="npm publish"; $P',
    '$GIT push origin main',
    'echo origin main | xargs git push',
    'echo push | xargs git',
    'xargs -n1 -I{} git push {} main < remotes.txt',
    'find . -maxdepth 0 -exec git push origin main \\;',
    'find . -maxdepth 0 -execdir npm publish \\;',
    'echo "git push origin main" | sh',
    'bash <<< "npm publish"',
    "sh <<'EOF'\ngit push origin main\nEOF",
    'watch -n 60 git push origin main',
    `python3 -c 'import os; os.system("git push origin main")'`,
    `python3 -c 'import subprocess; subprocess.run(["git", "push", "origin", "main"])'`,
    `node -e 'require("child_process").execSync("npm publish")'`,
    `node -e 'require("child_process").spawnSync("git", ["push"])'`,
    `perl -e 'system("git push")'`,
    "ruby -e '`git push`'",
    "python3 - <<'EOF'\nimport os\nos.system('git push origin main')\nEOF",
    // In double quotes the shell runs the backticks itself, before node sees them.
    'node -e "console.log(`git push`)"',
  ];
  for (const command of hidden) assert.ok(await held(r, command), `\`${command}\` releases: it waits for a passed test run`);
  // Commands that only mention the words release nothing and are not held.
  const mentions = [
    'echo git push',
    'grep -rn "git push" docs',
    'git commit -m "push the fix"',
    'echo "$(git status)"',
    'echo `echo publish`',
    `python3 -c 'print("git push")'`,
    `node -e 'console.log("npm publish")'`,
    "node -e 'console.log(`git push`)'",
    'find . -name "*push*"',
    'xargs echo push < /dev/null',
    'echo "git push" > notes.txt',
  ];
  for (const command of mentions) assert.equal(await held(r, command), false, `\`${command}\` only mentions a release: not held`);
});

test('A1: a git alias that runs push (given with `-c`, set on the line, or in the repository, global or XDG config) is a release; other aliases are not', async (t) => {
  const r = await deploy(t);
  for (const command of ['git -c alias.x=push x origin main', "git -c 'alias.x=!git push' x", 'git -c alias.rel=publish -c alias.x=push x', 'git config alias.ship push && git ship origin main']) {
    assert.ok(await held(r, command), `\`${command}\` waits for a passed test run`);
  }
  await writeFile(join(r.root, '.git', 'config'), '[core]\n\tbare = false\n[alias]\n\tship = push --follow-tags\n\tst = status\n\trel = "!npm publish"\n');
  await writeFile(join(r.home, '.gitconfig'), '[Alias]\n  gp = push\n  lg = log --oneline\n');
  await mkdir(join(r.home, '.config', 'git'), { recursive: true });
  await writeFile(join(r.home, '.config', 'git', 'config'), '[alias]\n  up = !git push origin HEAD\n');
  for (const command of ['git ship origin main', 'git rel', 'git gp', 'git up', 'git -C . ship']) assert.ok(await held(r, command), `\`${command}\` runs push through an alias`);
  for (const command of ['git st', 'git lg', 'git -c alias.x=status x', 'git -c core.pager=cat log']) assert.equal(await held(r, command), false, `\`${command}\` releases nothing`);
});

// ------------------------------------------------------------------ A2
test('A2: `set -o pipefail` in a subshell or a child shell does not cover the outer pipeline; in the line\'s own shell or a brace group it does', async (t) => {
  const masked = [
    '(set -o pipefail); npm test | tail -5',
    '(set -euo pipefail) && npm test | tail -5',
    '$(set -o pipefail); npm test | tail -5',
    'bash -c "set -o pipefail"; npm test | tail -5',
    'sh -c "set -o pipefail" && npm test | tail -5',
    '(set -o pipefail; true); npm test 2>&1 | tail -20',
  ];
  for (const command of masked) {
    const r = await deploy(t);
    await ranAndExited0(r, command);
    assert.ok(await pushRefused(r), `\`${command}\`: pipefail never reached the outer pipe, so its exit 0 says nothing of the tests`);
  }
  // HEAD already held these for the release (a line with `( … )` or a `set` past its head is no test run to it): kept as a guard.
  const carried = ['set -o pipefail; npm test | tail -5', 'set -euo pipefail; npm test 2>&1 | tail -20'];
  for (const command of carried) {
    const r = await deploy(t);
    await ranAndExited0(r, command);
    assert.equal(await pushRefused(r), false, `\`${command}\`: the pipe runs under pipefail, so the tests passed`);
  }
});

test('A2: a light or OPS run\'s `check && run close` does not take pipefail from a subshell or a child shell', () => {
  const T0 = Date.parse('2026-12-04T10:00:00Z');
  const claude = (event, fields = {}) => normalizePayload({ hook_event_name: event, session_id: 's1', cwd: '/p', ...fields });
  const bash = (command) => claude('PreToolUse', { tool_name: 'Bash', tool_input: { command } });
  const edit = claude('PreToolUse', { tool_name: 'Edit', tool_input: { file_path: '/p/src/a.mjs', old_string: 'a', new_string: 'b' } });
  const last = (events) => {
    let session = emptySession('s1');
    let output = null;
    let now = T0;
    for (const event of events) ({ session, output } = decide(session, event, (now += 1000)));
    return output?.kind === 'deny' ? `deny:${output.why}` : output?.kind ?? null;
  };
  const close = 'llm-orchestrator run close';
  const open = [claude('UserPromptSubmit'), bash('llm-orchestrator run start --light --type BUG_FIX'), edit];
  for (const check of ['(set -o pipefail); npm test | tail -5', '(set -euo pipefail) && npm test | tail -5', '$(set -o pipefail) && npm test | tail -5', 'bash -c "set -o pipefail"; npm test | tail -5', '(set -o pipefail; true); npm test | tee log']) {
    assert.equal(last([...open, bash(`${check} && ${close}`)]), 'deny:light_unverified', `\`${check} && run close\`: the pipe is not under pipefail`);
  }
  for (const check of ['set -o pipefail; npm test | tail -5', '{ set -o pipefail; }; npm test | tail -5', '(set -o pipefail; npm test | tail -5)', 'set -o pipefail; (npm test | tail -5)']) {
    assert.notEqual(last([...open, bash(`${check} && ${close}`)]), 'deny:light_unverified', `\`${check} && run close\` still verifies`);
  }
  // The OPS close reads the same line the same way.
  const skill = claude('PreToolUse', { tool_name: 'Skill', tool_input: { skill: 'orchestrate-core' } });
  const ops = bash('llm-orchestrator run start --type OPS --shards 1 --pre "nginx -T" --rollback "git checkout deploy/nginx.conf"');
  const change = claude('PreToolUse', { tool_name: 'Edit', tool_input: { file_path: '/p/deploy/nginx.conf', old_string: 'a', new_string: 'b' } });
  assert.equal(last([claude('UserPromptSubmit'), skill, ops, change, bash(`(set -o pipefail); curl -sf http://localhost/health | tail -1 && ${close}`)]), 'deny:ops_unverified');
  assert.notEqual(last([claude('UserPromptSubmit'), skill, ops, change, bash(`set -o pipefail; curl -sf http://localhost/health | tail -1 && ${close}`)]), 'deny:ops_unverified');
});

// ------------------------------------------------------------------ A3
const facts = (root, cwd, command) => {
  const event = normalizePayload({ hook_event_name: 'PreToolUse', session_id: 's', cwd, tool_name: 'Bash', tool_input: { command } }, { root, home: '/nonexistent-home' });
  return { change: event.projectChange, paths: event.projectPaths, risk: event.risk, riskPaths: event.riskPaths, source: event.sourceChange, opsRisk: event.opsRisk };
};

test('A3: a Windows path in a shell command classifies like the same path with forward slashes (project file, test file, risk area)', () => {
  const win = 'C:\\proj';
  const pairs = [
    ['rm "C:\\proj\\src\\auth\\token.js"', 'rm "C:/proj/src/auth/token.js"'],
    ["rm 'C:\\proj\\src\\auth\\token.js'", 'rm C:/proj/src/auth/token.js'],
    ['rm "src\\auth\\token.js"', 'rm src/auth/token.js'],
    ['echo x > "C:\\proj\\tests\\sanitize.test.js"', 'echo x > C:/proj/tests/sanitize.test.js'],
    ['echo x > "src\\sanitize.js"', 'echo x > src/sanitize.js'],
    ['cd "C:\\proj\\src" && rm "auth\\token.js"', 'cd C:/proj/src && rm auth/token.js'],
    ['cp a.js "C:\\proj\\README.md"', 'cp a.js C:/proj/README.md'],
  ];
  for (const [back, forward] of pairs) {
    const expected = facts(win, win, forward);
    assert.ok(expected.paths.length > 0, `${forward}: the forward-slash form names a project file`);
    assert.deepEqual(facts(win, win, back), expected, `\`${back}\` classifies like \`${forward}\``);
  }
  // A UNC path while the cwd is a POSIX root, and a drive path under a POSIX project: as the forward-slash spelling.
  // (In double quotes the shell reads two backslashes as one, so a UNC path there doubles each of them.)
  for (const unc of ["rm '\\\\srv\\share\\proj\\src\\auth\\token.js'", 'rm "\\\\\\\\srv\\\\share\\\\proj\\\\src\\\\auth\\\\token.js"']) {
    assert.deepEqual(facts('/', '/', unc), facts('/', '/', 'rm //srv/share/proj/src/auth/token.js'), `\`${unc}\``);
  }
  assert.deepEqual(facts('/proj', '/proj', 'rm "C:\\proj\\src\\auth\\token.js"'), facts('/proj', '/proj', 'rm C:/proj/src/auth/token.js'));
  // In double quotes a backslash still escapes `$`: `"\$HOME"` names no file, the redirect target does.
  assert.deepEqual(facts('/proj', '/proj', 'echo "\\$HOME" > src/x.js').paths, ['src/x.js']);
});

// ------------------------------------------------------------------ A4
/** A FEATURE run: failing test, implementer fix1 changed src/a.js, reviewer rev1 started and ran a check; the review passed. */
async function reviewed(t) {
  const r = await rig(t);
  await r.tool('Skill', { skill: 'orchestrate-core' });
  await r.shell('llm-orchestrator run start --type FEATURE --shards 3');
  await r.shell('llm-orchestrator dispatch --task-type FEATURE --phase tdd --role llm-orchestrator:test-engineer --area none');
  assert.equal(denied(await r.start('test-engineer')), null);
  assert.equal(denied(await r.start('backend-fixer')), null);
  await r.send('SubagentStart', { agent_id: 'fix1', agent_type: FIXER });
  await r.tool('Edit', { file_path: join(r.root, 'src/a.js'), old_string: 'a', new_string: 'b' }, { agent_id: 'fix1', agent_type: FIXER });
  await r.shell('llm-orchestrator dispatch --task-type FEATURE --phase review --role llm-orchestrator:code-reviewer --area none');
  assert.equal(denied(await r.start('code-reviewer')), null);
  await r.send('SubagentStart', { agent_id: 'rev1', agent_type: REVIEWER });
  await r.shell('npm test', { agent_id: 'rev1', agent_type: REVIEWER });
  await r.shell('llm-orchestrator dispatch --task-type FEATURE --phase plan --role llm-orchestrator:orchestrator --area none');
  // The fix-loop breaker waits for a plan subagent that started after the plan dispatch, not for the dispatch alone.
  assert.equal(denied(await r.start('orchestrator')), null);
  await r.send('SubagentStart', { agent_id: 'plan1', agent_type: 'llm-orchestrator:orchestrator' });
  const { run } = await r.state();
  assert.ok(run.reviewed && run.executed, 'the first review passed');
  // The fix round: the implementer is resumed and changes the file again (through Bash, as observed live).
  await r.tool('Skill', { skill: 'superpowers:systematic-debugging' });
  assert.equal(denied(await r.resume('fix1')), null, 'the fix round goes ahead');
  await r.shell(`sed -i '' 's/b/c/' ${join(r.root, 'src/a.js')}`, { agent_id: 'fix1', agent_type: FIXER });
  const after = (await r.state()).run;
  assert.notEqual(after.reviewed, true, 'the fix took the review back');
  assert.equal(after.cleared, 'Bash write by a subagent', 'as observed live');
  return r;
}

const reviewPasses = (run) => Boolean(run.reviewed && (run.executed || run.unrun_accepted));
const SCRATCH = join(tmpdir(), 'g9-scratch-probe');
const rev = { agent_id: 'rev1', agent_type: REVIEWER };

test('A4: a reviewer resumed after the last change counts as the review once it executes a check; its scratch writes outside the project do not void it', async (t) => {
  const r = await reviewed(t);
  const resumed = await r.resume('rev1');
  assert.equal(denied(resumed), null);
  assert.match(said(resumed), /resum/i, 'the resume is still noted');
  assert.equal(reviewPasses((await r.state()).run), false, 'the resume alone reviews nothing');
  // What it ran live: a probe written into a scratch directory outside the project, then the tests.
  await r.shell(`mkdir -p ${SCRATCH} && cat > ${SCRATCH}/probe.mjs <<'EOF'\nconsole.log(1)\nEOF\nnode ${SCRATCH}/probe.mjs`, rev);
  await r.shell(`node -e "require('fs').writeFileSync('${SCRATCH}/out.txt', 'x')"`, rev);
  await r.shell('npm test', rev);
  const { run } = await r.state();
  assert.ok(reviewPasses(run), `the resumed reviewer's executed check is the review: ${JSON.stringify({ reviewed: run.reviewed, executed: run.executed, cleared: run.cleared })}`);
  assert.doesNotMatch(denied(await r.shell('llm-orchestrator run close')) ?? '', /Changed since the last reviewer|reviewer/i, 'the close is not refused for the review');
});

test('A4: the resume by a re-fired SubagentStart counts too; a resumed reviewer that writes into the project, or a change after its check, still voids the review', async (t) => {
  // Claude Code fires SubagentStart again for the resumed agent (past the seen window here).
  const a = await reviewed(t);
  for (let index = 0; index < 70; index += 1) await a.tool('Read', { file_path: join(a.root, 'src/a.js') });
  await a.send('SubagentStart', rev);
  assert.equal(reviewPasses((await a.state()).run), false, 'the start alone reviews nothing');
  await a.shell('npm test', rev);
  assert.ok(reviewPasses((await a.state()).run), 'the check after the re-fired start is the review');

  // Writing into the project voids it, as for any reviewer.
  const b = await reviewed(t);
  await b.resume('rev1');
  await b.shell(`echo probe > ${join(b.root, 'src/probe.js')} && npm test`, rev);
  assert.equal(reviewPasses((await b.state()).run), false, 'a resumed reviewer that writes into the project is no review');

  // A check before the resume, or a change after the check, is no review of the change.
  const c = await reviewed(t);
  await c.shell('npm test', rev);
  assert.equal(reviewPasses((await c.state()).run), false, 'a check by a reviewer not resumed since the change is no review');
  await c.resume('rev1');
  await c.shell('npm test', rev);
  assert.ok(reviewPasses((await c.state()).run));
  await c.tool('Edit', { file_path: join(c.root, 'src/a.js'), old_string: 'c', new_string: 'd' }, { agent_id: 'fix1', agent_type: FIXER });
  assert.equal(reviewPasses((await c.state()).run), false, 'a change after the resumed review voids it');
  await c.shell('npm test', rev);
  assert.equal(reviewPasses((await c.state()).run), false, 'and the same resume does not cover the next change');
});

// ------------------------------------------------------------------ A5
test('A5: headless is detected only from a signal that proves nobody answers', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'g9-headless-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const rollout = async (name, source, originator) => {
    const file = join(dir, `${name}.jsonl`);
    await writeFile(file, `${JSON.stringify({ timestamp: 'x', type: 'session_meta', payload: { id: name, cwd: '/p', originator, source, base_instructions: { text: '"source":"exec"' } } })}\n{"type":"event_msg"}\n`);
    return file;
  };
  const exec = await rollout('exec', 'exec', 'codex_exec');
  const desktop = await rollout('desktop', 'vscode', 'Codex Desktop');
  const cli = await rollout('cli', 'cli', 'codex_cli_rs');
  const sub = await rollout('sub', { subagent: { thread_spawn: { depth: 1 } } }, 'codex_exec');
  const codex = (transcript_path) => ({ hook_event_name: 'UserPromptSubmit', session_id: 's', turn_id: 't', cwd: '/p', transcript_path });
  assert.equal(detectHeadless({ env: {}, payload: codex(exec) }), true, '`codex exec`: its rollout says source exec');
  for (const [what, file] of [['the Codex app', desktop], ['the Codex TUI', cli], ['a subagent thread', sub], ['no rollout yet', join(dir, 'missing.jsonl')]]) {
    assert.equal(detectHeadless({ env: {}, payload: codex(file) }), false, `${what}: not headless`);
  }
  // Claude Code: `-p` sets the entrypoint sdk-cli; the process that started the session is the proof it is one-shot.
  const claude = { hook_event_name: 'UserPromptSubmit', session_id: 's', cwd: '/p', transcript_path: join(dir, 'x.jsonl') };
  const args = (line) => () => [line];
  assert.equal(detectHeadless({ env: { CLAUDE_CODE_ENTRYPOINT: 'sdk-cli' }, payload: claude, commandLines: args('claude -p fix the bug') }), true, '`claude -p`');
  assert.equal(detectHeadless({ env: { CLAUDE_CODE_ENTRYPOINT: 'sdk-cli' }, payload: claude, commandLines: args('/usr/local/bin/claude --print --output-format json "fix it"') }), true, '`claude --print`');
  const interactive = [
    ['a host feeding stream-json', { CLAUDE_CODE_ENTRYPOINT: 'sdk-cli' }, 'claude -p --input-format stream-json --output-format stream-json'],
    ['a permission prompt tool', { CLAUDE_CODE_ENTRYPOINT: 'sdk-cli' }, 'claude -p --permission-prompt-tool mcp__host__ask "x"'],
    ['a session spawned by an attended one', { CLAUDE_CODE_ENTRYPOINT: 'sdk-cli', CLAUDE_CODE_SESSION_ATTENDED: '1' }, 'claude -p x'],
    ['no command line found', { CLAUDE_CODE_ENTRYPOINT: 'sdk-cli' }, null],
    ['the TUI', { CLAUDE_CODE_ENTRYPOINT: 'cli' }, 'claude'],
    ['the IDE', { CLAUDE_CODE_ENTRYPOINT: 'claude-vscode' }, 'claude -p --input-format stream-json'],
    ['the Agent SDK', { CLAUDE_CODE_ENTRYPOINT: 'sdk-ts' }, 'claude -p --input-format stream-json'],
    ['the desktop app', { CLAUDE_CODE_ENTRYPOINT: 'claude-desktop' }, 'claude -p x'],
  ];
  for (const [what, env, line] of interactive) {
    assert.equal(detectHeadless({ env, payload: claude, commandLines: () => (line ? [line] : []) }), false, `${what}: not headless`);
  }
});

test('A5: a `codex exec` session is told it is headless through the hook', async (t) => {
  const r = await rig(t, { request: null, harness: 'codex', extra: { turn_id: 't1' } });
  const file = join(r.home, 'rollout.jsonl');
  await writeFile(file, `${JSON.stringify({ type: 'session_meta', payload: { source: 'exec', originator: 'codex_exec' } })}\n`);
  const notice = said(await r.send('UserPromptSubmit', { prompt: MODERATE, transcript_path: file }));
  assert.match(notice, /This session is headless/);
  const other = await rig(t, { request: null, harness: 'codex', extra: { turn_id: 't1' } });
  const tui = join(other.home, 'rollout.jsonl');
  await writeFile(tui, `${JSON.stringify({ type: 'session_meta', payload: { source: 'cli', originator: 'codex_cli_rs' } })}\n`);
  assert.doesNotMatch(said(await other.send('UserPromptSubmit', { prompt: MODERATE, transcript_path: tui })), /headless/);
});

/** The plugin rendered against a fake gate that records what it was sent (as tests/flow-plugin.test.mjs does). */
async function loadPlugin(t, harness) {
  const base = await mkdtemp(join(tmpdir(), 'g9-plugin-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const runtime = join(base, 'runtime');
  await mkdir(join(runtime, 'bin'), { recursive: true });
  await writeFile(join(runtime, 'bin', 'llm-orchestrator.mjs'), 'import { appendFileSync, readFileSync } from "node:fs";\nappendFileSync(new URL("../calls.jsonl", import.meta.url), readFileSync(0, "utf8") + "\\n");\n');
  const file = join(base, `flow-${harness}-${Math.random().toString(16).slice(2)}.mjs`);
  await writeFile(file, opencodePluginFile(runtime, harness));
  const module = await import(file);
  const calls = async () => (await readFile(join(runtime, 'calls.jsonl'), 'utf8').catch(() => '')).trim().split('\n').filter(Boolean).map((line) => JSON.parse(line));
  return { module, calls, project: base };
}

const RUN_RULES = [
  { permission: 'question', action: 'deny', pattern: '*' },
  { permission: 'plan_enter', action: 'deny', pattern: '*' },
  { permission: 'plan_exit', action: 'deny', pattern: '*' },
];

for (const harness of ['opencode', 'kilo']) {
  test(`A5: ${harness}: a session created with the question tool denied (\`run\`, \`run --attach\`) is headless; a TUI session is not`, async (t) => {
    const saved = process.argv;
    process.argv = ['bun', `/$bunfs/root/${harness}`, 'serve'];
    let loaded;
    try {
      loaded = await loadPlugin(t, harness);
    } finally {
      process.argv = saved;
    }
    const plugin = await loaded.module.default.server({ directory: loaded.project });
    await plugin.event({ event: { type: 'session.created', properties: { info: { id: 'oneshot', permission: RUN_RULES } } } });
    await plugin.event({ event: { type: 'session.created', properties: { info: { id: 'tui' } } } });
    await plugin.event({ event: { type: 'session.created', properties: { info: { id: 'scoped', permission: [{ permission: 'question', action: 'deny', pattern: 'docs/*' }] } } } });
    await plugin.event({ event: { type: 'session.created', properties: { info: { id: 'child', parentID: 'oneshot', permission: RUN_RULES } } } });
    for (const id of ['oneshot', 'tui', 'scoped']) await plugin['chat.message']({ sessionID: id, messageID: `m-${id}` }, { parts: [{ type: 'text', text: 'hi' }] });
    await plugin['tool.execute.before']({ sessionID: 'child', tool: 'read', callID: 'c1' }, { args: { filePath: 'a' } });
    const sent = await loaded.calls();
    const headlessOf = (predicate) => sent.filter(predicate).map((payload) => payload.headless === true);
    assert.deepEqual(headlessOf((p) => p.hook_event_name === 'UserPromptSubmit' && p.session_id === 'oneshot'), [true], 'the one-shot session');
    assert.deepEqual(headlessOf((p) => p.hook_event_name === 'UserPromptSubmit' && p.session_id === 'tui'), [false], 'a TUI session');
    assert.deepEqual(headlessOf((p) => p.hook_event_name === 'UserPromptSubmit' && p.session_id === 'scoped'), [false], 'a question denied only for some paths');
    assert.deepEqual(headlessOf((p) => p.hook_event_name === 'PreToolUse' && p.agent_id === 'child'), [true], 'its child reports under the headless parent');
  });
}

// ------------------------------------------------------------------ A6
test('A6: a test runner wrapped in a child shell (any spelling of `-c`) is no script run; anything else in the child shell still is', () => {
  const event = (command) => normalizePayload({ hook_event_name: 'PreToolUse', session_id: 's', cwd: '/p', tool_name: 'Bash', tool_input: { command } }, { root: '/p' });
  const tests = ["bash -c 'node --test'", "bash -ce 'node --test'", "bash -xec 'node --test tests/'", "bash -o pipefail -c 'node --test | tail -3'", "dash -c 'node --test'", "ksh -c 'npm test'", "sh -euc 'cd tests && node --test'", "/bin/bash -lc 'python3 -m pytest -q'"];
  for (const command of tests) assert.equal(event(command).scripted, false, `\`${command}\` only runs tests`);
  const scripts = ["bash -ce 'node --test && node x.mjs'", "dash -c 'node build.mjs'", "bash -ce 'node -e 1'", "ksh -c 'python3 gen.py'", 'bash -ce "node --test; ruby x.rb"'];
  for (const command of scripts) assert.equal(event(command).scripted, true, `\`${command}\` runs a script`);
});

test('A6: a reviewed run is not voided by `bash -ce \'node --test\'` on the main thread; `bash -ce \'node x.mjs\'` still voids it', async (t) => {
  for (const [command, voids] of [["bash -ce 'node --test'", false], ["dash -c 'npm test'", false], ["bash -ce 'node x.mjs'", true]]) {
    const r = await rig(t);
    await r.tool('Skill', { skill: 'orchestrate-core' });
    await r.shell('llm-orchestrator run start --type FEATURE --shards 3');
    await r.shell('llm-orchestrator dispatch --task-type FEATURE --phase tdd --role llm-orchestrator:test-engineer --area none');
    await r.start('test-engineer');
    await r.start('backend-fixer');
    await r.send('SubagentStart', { agent_id: 'fix1', agent_type: FIXER });
    await r.tool('Edit', { file_path: join(r.root, 'src/a.js'), old_string: 'a', new_string: 'b' }, { agent_id: 'fix1', agent_type: FIXER });
    await r.shell('llm-orchestrator dispatch --task-type FEATURE --phase review --role llm-orchestrator:code-reviewer --area none');
    await r.start('code-reviewer');
    await r.send('SubagentStart', rev);
    await r.shell('npm test', rev);
    assert.ok(reviewPasses((await r.state()).run));
    await r.shell(command);
    assert.equal(reviewPasses((await r.state()).run), !voids, `\`${command}\`: ${voids ? 'a script run voids the review' : 'a test run leaves it'}`);
  }
});
