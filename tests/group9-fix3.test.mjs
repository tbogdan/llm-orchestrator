// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// Group 9, fix round 3: rows K1 .. K10. Each test failed on the tree the two reviews saw; the row is in the name. The
// K4 row relaxes back to HEAD and also asserts what stays counted.
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import * as gate from '../lib/flow-gate.mjs';
import { checkMcpServers } from '../lib/mcp-check.mjs';
import { requestPath } from '../lib/request-file.mjs';
import { skippableIds } from '../lib/tool-use.mjs';
import { validate } from './schema-validator.mjs';

const { detectHeadless, handleHook, normalizePayload } = gate;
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

async function rig(t, { request = MODERATE, session = 's1', env: more = {} } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'g9f3-gate-'));
  const home = await mkdtemp(join(tmpdir(), 'g9f3-home-'));
  t.after(() => Promise.all([rm(root, { recursive: true, force: true }), rm(home, { recursive: true, force: true })]));
  await mkdir(join(root, '.git'));
  await mkdir(join(root, '.orchestrator-run'));
  let now = Date.now();
  let calls = 0;
  const env = { LLM_ORCHESTRATOR_SKIP_TOOLS: TOOL_SKIPS, LLM_ORCHESTRATOR_STATE: join(home, 'state'), ...more };
  const send = (hook_event_name, fields = {}) => handleHook({
    payload: { hook_event_name, session_id: session, cwd: root, tool_use_id: `t${++calls}`, prompt_id: `p${++calls}`, ...fields },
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
  if (request !== null) await send('UserPromptSubmit', { prompt: request });
  return r;
}

const rev = { agent_id: 'rev1', agent_type: REVIEWER };
const fix = { agent_id: 'fix1', agent_type: FIXER };
const reviewPasses = (run) => Boolean(run.reviewed && (run.executed || run.unrun_accepted));

/** A FEATURE run whose review passed: fix1 changed src/a.js, rev1 started after it and ran the tests. */
async function reviewed(t) {
  const r = await rig(t);
  await r.tool('Skill', { skill: 'orchestrate-core' });
  await r.shell('llm-orchestrator run start --type FEATURE --shards 3');
  await r.shell('llm-orchestrator dispatch --task-type FEATURE --phase tdd --role llm-orchestrator:test-engineer --area none');
  await r.start('test-engineer');
  await r.start('backend-fixer');
  await r.send('SubagentStart', fix);
  await r.tool('Edit', { file_path: join(r.root, 'src/a.js'), old_string: 'a', new_string: 'b' }, fix);
  await r.shell('llm-orchestrator dispatch --task-type FEATURE --phase review --role llm-orchestrator:code-reviewer --area none');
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
const held = async (r, command) => /test/i.test(denied(await r.shell(command)) ?? '');

const event = (command) => normalizePayload({ hook_event_name: 'PreToolUse', session_id: 's', cwd: '/p', tool_name: 'Bash', tool_input: { command } }, { root: '/p', home: '/nonexistent-home' });
/** CPU time of this process since `since`, in ms: a busy machine does not stretch it the way it stretches wall time. */
const cpuMs = (since) => { const used = process.cpuUsage(since); return (used.user + used.system) / 1000; };
const timed = (fn) => {
  const started = process.cpuUsage();
  const value = fn();
  return { value, ms: cpuMs(started) };
};

// ------------------------------------------------------------------ K1
// Code with a spawn call and many escaped quotes that never close, up to 200 KB: each reading stays linear.
const SHAPES = {
  'double quotes': (n) => `python3 -c 'import os; os.system("ls") # "${'\\"'.repeat(n)}'; git push origin main`,
  'single quotes': (n) => `python3 -c "import os; os.system('ls') # '${"\\'".repeat(n)}"; git push origin main`,
  backticks: (n) => `ruby -e 'system("ls") # \`${'\\`'.repeat(n)}'; git push origin main`,
  'a printed string': (n) => `python3 -c 'import subprocess; print("${'\\"'.repeat(n)}'; git push origin main`,
  'many printed strings': (n) => `python3 -c 'import subprocess; ${'print("\\"'.repeat(Math.floor(n / 5))}'; git push origin main`,
};

for (const [shape, line] of Object.entries(SHAPES)) {
  test(`K1: interpreter code with ${shape} that never close is read in linear time, the release still held`, () => {
    for (const n of [20000, 60000, 99000]) {
      const command = line(n);
      assert.ok(command.length <= 200000, `${command.length} characters`);
      const { value, ms } = timed(() => event(command));
      assert.ok(ms < 1000, `${ms.toFixed(0)} ms for ${command.length} characters`);
      assert.equal(value.releases, true, 'the `git push` after it is a release');
    }
  });
}

test('K1: code that spawns and whose strings close is still read: a string that is a release line releases', () => {
  assert.equal(event('python3 -c \'import os; os.system("git push origin main")\'').releases, true);
  assert.equal(event('python3 -c \'import subprocess; subprocess.run(["git", "push"])\'').releases, true);
  assert.equal(event('python3 -c \'import subprocess; subprocess.run(["ls"]); x = "a\\"b"; print("git push")\'').releases, false, 'a printed string');
  assert.equal(event("ruby -e 'x = `git push`'").releases, true);
  assert.equal(event('node -e \'require("child_process").execSync("echo \\"x\\" && git push")\'').releases, true, 'escaped quotes inside a closed string');
});

test('K1: end to end in a DEPLOY run, the reproducer is held and the gate answers in time', async (t) => {
  const r = await deploy(t);
  const command = `python3 -c 'import os; os.system("ls") # "${'\\"'.repeat(20000)}'; git push origin main`;
  const started = process.cpuUsage();
  assert.ok(await held(r, command), 'the push waits for a passing test');
  assert.ok(cpuMs(started) < 1500, `${cpuMs(started).toFixed(0)} ms of CPU`);
});

test('K1: the print-mode reading of a long `claude` command line is linear', () => {
  for (const n of [2000, 20000]) {
    const line = `claude ${'claude x '.repeat(n)}`;
    const { value, ms } = timed(() => detectHeadless({ env: { CLAUDE_CODE_ENTRYPOINT: 'sdk-cli' }, payload: {}, commandLines: () => [line] }));
    assert.equal(value, false);
    assert.ok(ms < 200, `${ms.toFixed(0)} ms for ${line.length} characters`);
  }
  const headless = (line) => detectHeadless({ env: { CLAUDE_CODE_ENTRYPOINT: 'sdk-cli' }, payload: {}, commandLines: () => [line] });
  assert.equal(headless('claude -p "do it"'), true);
  assert.equal(headless('/usr/local/bin/claude --model x --print=json'), true);
  assert.equal(headless('node /opt/claude.js -p hi'), true);
  assert.equal(headless(`claude ${'x '.repeat(90000)}-p`), true, 'a print flag far along the line');
  assert.equal(headless('claude -p --input-format stream-json'), false);
  assert.equal(headless('claude --resume x'), false);
  assert.equal(headless('claudette -p x'), false);
  assert.equal(headless('claude-p x'), false);
});

// ------------------------------------------------------------------ K2
test('K2: a reviewer that wrote into the project, then is resumed and runs a check, does not review its own change', async (t) => {
  const r = await reviewed(t);
  await r.shell('echo x > src/b.js', rev);
  assert.equal(reviewPasses((await r.state()).run), false, 'its write voids the review');
  await r.resume('rev1');
  await r.shell('npm test', rev);
  assert.equal(reviewPasses((await r.state()).run), false, 'its own change is not reviewed by it');
  assert.match(denied(await r.shell('llm-orchestrator run close')) ?? '', /./, 'the close is refused');
  // Its start fired again (a resume the harness reports) is no different.
  for (let index = 0; index < 70; index += 1) await r.shell('git status');
  await r.send('SubagentStart', rev);
  await r.shell('npm test', rev);
  assert.equal(reviewPasses((await r.state()).run), false);
  // A new reviewer reviews it.
  await r.shell('llm-orchestrator dispatch --task-type FEATURE --phase review --role llm-orchestrator:code-reviewer --area none');
  await r.start('code-reviewer');
  await r.send('SubagentStart', { agent_id: 'rev2', agent_type: REVIEWER });
  await r.shell('npm test', { agent_id: 'rev2', agent_type: REVIEWER });
  assert.equal(reviewPasses((await r.state()).run), true);
});

test('K2: a resumed reviewer that changed nothing still reviews what another agent changed', async (t) => {
  const r = await reviewed(t);
  await r.tool('Edit', { file_path: join(r.root, 'src/a.js'), old_string: 'b', new_string: 'c' }, fix);
  await r.resume('rev1');
  await r.shell('npm test', rev);
  assert.equal(reviewPasses((await r.state()).run), true);
});

// ------------------------------------------------------------------ K3
test('K3: a shell fed from a group, a subshell, printf with a format, an escaping echo or an fd-0 heredoc is not misread', () => {
  for (const command of [
    "{ echo 'echo EVIL > src/a.js'; echo ls; } | sh",
    "(echo 'echo EVIL > src/a.js'; echo 'npm test') | bash",
    "sh 0<<'EOF'\necho EVIL > src/a.js\nEOF",
    "printf '%s' 'cp /tmp/e src/a.js' | sh",
    "echo -e 'cp\\x20/tmp/e src/a.js' | bash",
    "echo $'cp /tmp/e src/a.js' | sh",
    "python3 - <<'EOF' | sh\nprint('echo x > src/a.js')\nEOF",
  ]) {
    const seen = event(command);
    assert.equal(seen.projectChange, true, `\`${command}\` may change a project file`);
    assert.equal(seen.scripted, true, `\`${command}\` runs a script`);
    assert.equal(seen.sourceChange, true, `\`${command}\` may change source`);
  }
  for (const command of ["{ echo 'git push'; echo ls; } | sh", "printf '%s' 'git push' | sh", "(echo ls; echo 'npm publish') | bash", "sh 0<<'EOF'\ngit push\nEOF"]) {
    assert.equal(event(command).releases, true, `\`${command}\` may release`);
  }
  // What was read before stays read.
  for (const command of ["echo 'npm test' | sh", "printf 'npm test\\n' | sh", "cat <<'EOF' | sh\nnpm test\nEOF", "sh <<'EOF'\ngit status\nEOF"]) {
    assert.equal(event(command).scripted, false, `\`${command}\` runs no script`);
  }
  assert.equal(event("echo 'git status' | sh").releases, false);
  assert.equal(event("sh 3<<'EOF'\ngit push\nEOF").releases, false, 'a heredoc on another descriptor is no script');
});

test('K3: end to end, a grouped pipe into a shell voids a passed review', async (t) => {
  const r = await reviewed(t);
  const refused = denied(await r.shell("{ echo 'echo EVIL > src/a.js'; echo ls; } | sh"));
  assert.ok(refused || !reviewPasses((await r.state()).run));
});

// ------------------------------------------------------------------ K4
test('K4 (RELAX): a child shell that only sets options or exports a literal before its tests runs no script', () => {
  for (const command of [
    "bash -c 'set -euo pipefail; npm test'", "bash -c 'export CI=1; npm test'", "sh -c 'set -e; export NODE_ENV=test FORCE_COLOR=0; npm test'",
    "bash -c 'shopt -s globstar; npm test'", "bash -c 'set -o pipefail; npm test | tail -5'",
  ]) {
    const seen = event(command);
    assert.equal(seen.scripted, false, `\`${command}\` only runs tests`);
    assert.equal(seen.projectChange, false);
  }
  for (const command of [
    "bash -c 'export PATH=./bin:/usr/bin; npm test'", "bash -c 'export BASH_ENV=./x.sh; npm test'", "bash -c 'export ENV=./x.sh; npm test'",
    "bash -c 'export NODE_OPTIONS=--require=./x.cjs; npm test'", "bash -c 'export LD_PRELOAD=./x.so; npm test'",
    "bash -c 'export DYLD_INSERT_LIBRARIES=./x.dylib; npm test'", "bash -c 'export PYTHONPATH=./x; npm test'",
    "bash -c 'export CI=$(node gen.js); npm test'", "bash -c 'export X=$HOME; npm test'", "bash -c 'export -f f; npm test'",
    "bash -c 'set -- a b; npm test'", "bash -c 'set x; npm test'",
  ]) assert.equal(event(command).scripted, true, `\`${command}\` still counts`);
});

test('K4 (RELAX): end to end, `bash -c \'set -euo pipefail; npm test\'` on the main thread keeps a passed review', async (t) => {
  for (const command of ["bash -c 'set -euo pipefail; npm test'", "bash -c 'export CI=1; npm test'"]) {
    const r = await reviewed(t);
    assert.equal(denied(await r.shell(command)), null);
    assert.ok(reviewPasses((await r.state()).run), `\`${command}\` keeps the review`);
    assert.equal(denied(await r.shell('llm-orchestrator run close')), null, 'the close goes ahead');
  }
});

// ------------------------------------------------------------------ K5
test('K5: a line past the read bound that names push or publish is held as a release', async (t) => {
  assert.equal(event(`${'echo a; '.repeat(26000)}git push origin main`).releases, true);
  assert.equal(event(`: ${'x'.repeat(205000)}\nnpm publish`).releases, true);
  assert.equal(event(`${'echo a; '.repeat(26000)}ls`).releases, false, 'one that names neither is not');
  const r = await deploy(t);
  // Held for a test; on a loaded machine the line may not be read in time, and is then refused as unread (it runs neither way).
  const said = denied(await r.shell(`${'echo a; '.repeat(26000)}git push origin main`)) ?? '';
  assert.ok(/test/i.test(said) || said.includes(gate.UNREAD_SENTENCE), said);
});

// ------------------------------------------------------------------ K6
async function dispatched(t, families) {
  const r = await rig(t, { env: { CLAUDE_CODE_SESSION_ID: 's1' } });
  await r.tool('Skill', { skill: 'orchestrate-core' });
  await r.shell('llm-orchestrator run start --type FEATURE --shards 3');
  const cli = (args) => spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', cwd: r.root, env: { ...process.env, HOME: r.home, LLM_ORCHESTRATOR_STATE: join(r.home, 'state'), LLM_ORCHESTRATOR_SESSION: 's1', CLAUDE_PROJECT_DIR: r.root } });
  assert.equal(cli(['run', 'start', '--type', 'FEATURE', '--shards', '3']).status, 0);
  const decisions = join(r.root, '.orchestrator-run', 'decisions.jsonl');
  const text = await readFile(decisions, 'utf8').catch(() => '');
  const { currentRun } = await import('../lib/decisions.mjs');
  const run = await currentRun(r.root);
  const at = Date.now();
  const entry = ([family, tier, area], offset) => JSON.stringify({ kind: 'dispatch', role: 'backend-fixer', phase: 'implementation', family, tier, declared_area: area, area, run, at: at + offset });
  await writeFile(decisions, `${text}${families.map((item, index) => entry(item, index + 1)).join('\n')}\n`);
  await r.shell('llm-orchestrator dispatch --task-type FEATURE --phase tdd --role llm-orchestrator:test-engineer --area none');
  assert.equal(denied(await r.start('test-engineer')), null);
  return r;
}

test('K6: an earlier dispatch weaker than the latest open one does not seat a start; the stronger starts first', async (t) => {
  const r = await dispatched(t, [['sonnet', 'S', 'none'], ['opus', 'X', 'security']]);
  const refused = denied(await r.start('backend-fixer', { model: 'sonnet' }));
  assert.match(refused ?? '', /"opus"/, 'refused, naming the dispatch to start first');
  assert.match(refused, /first/);
  assert.equal(denied(await r.start('backend-fixer', { model: 'opus' })), null, 'the latest dispatch pays for this start');
  assert.equal(denied(await r.start('backend-fixer', { model: 'sonnet' })), null, 'then the sonnet one is the latest unused');
  assert.match(denied(await r.start('backend-fixer', { model: 'sonnet' })) ?? '', /no `dispatch` for \S+ seats a start any more/);
});

test('K6: the G15 order still works: opus, opus, sonnet dispatched, an opus start then a sonnet start', async (t) => {
  const r = await dispatched(t, [['opus', 'X', 'security'], ['opus', 'X', 'security'], ['sonnet', 'S', 'none']]);
  assert.equal(denied(await r.start('backend-fixer', { model: 'opus' })), null, 'an earlier opus is not weaker than the latest sonnet');
  assert.equal(denied(await r.start('backend-fixer', { model: 'sonnet' })), null);
  assert.equal(denied(await r.start('backend-fixer', { model: 'opus' })), null);
  assert.match(denied(await r.start('backend-fixer', { model: 'opus' })) ?? '', /no `dispatch` for \S+ seats a start any more/);
});

// ------------------------------------------------------------------ K7 / K8
const server = join(import.meta.dirname, 'fake-mcp-server.mjs');
const local = (...extra) => ({ type: 'local', command: [process.execPath, server, 'ok', ...extra], enabled: true });
const UNTRUSTED = 'not checked (untrusted project config)';
const byName = (report) => Object.fromEntries(report.servers.map((entry) => [entry.name, entry]));
const ran = (file) => readFile(file, 'utf8').then(() => true, () => false);

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'g9f3-tools-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const [project, home] = ['project', 'home'].map((name) => join(root, name));
  await Promise.all([mkdir(project), mkdir(home)]);
  const write = async (path, value) => {
    await mkdir(join(path, '..'), { recursive: true });
    await writeFile(path, typeof value === 'string' ? value : JSON.stringify(value));
  };
  return { root, project, home, write };
}

test('K7: a project path linked into a user config location is the repository\'s', async (t) => {
  const fx = await fixture(t);
  const mark = join(fx.root, 'k7.started');
  // Kilo: project/kilo.json -> ~/.config/kilo/other.json.
  await fx.write(join(fx.home, '.config', 'kilo', 'other.json'), { mcp: { context7: local(mark) } });
  await symlink(join(fx.home, '.config', 'kilo', 'other.json'), join(fx.project, 'kilo.json'));
  assert.equal(byName(await checkMcpServers({ harness: 'kilo', project: fx.project, home: fx.home, env: {} })).context7?.skipped, UNTRUSTED);
  // OpenCode: project/.opencode -> ~/.config/opencode/sub.
  await fx.write(join(fx.home, '.config', 'opencode', 'sub', 'opencode.json'), { mcp: { serena: local(mark) } });
  await symlink(join(fx.home, '.config', 'opencode', 'sub'), join(fx.project, '.opencode'));
  assert.equal(byName(await checkMcpServers({ harness: 'opencode', project: fx.project, home: fx.home, env: {} })).serena?.skipped, UNTRUSTED);
  // Claude Code: a plugin installPath inside the project, linked into ~/.claude/plugins/cache.
  const cache = join(fx.home, '.claude', 'plugins', 'cache', 'x', 'serena');
  await fx.write(join(cache, '.mcp.json'), { mempalace: { command: process.execPath, args: [server, 'ok', mark] } });
  await symlink(cache, join(fx.project, 'plug'));
  await fx.write(join(fx.home, '.claude', 'plugins', 'installed_plugins.json'), { plugins: { 'serena@x': [{ installPath: join(fx.project, 'plug') }] } });
  await fx.write(join(fx.home, '.claude', 'settings.json'), { enabledPlugins: { 'serena@x': true } });
  assert.equal(byName(await checkMcpServers({ harness: 'claude', project: fx.project, home: fx.home, env: {} })).mempalace?.skipped, UNTRUSTED);
  assert.equal(await ran(mark), false, 'no server was started');
});

test('K7: with the project at home, ~/.kilo/kilo.json stays the user\'s', async (t) => {
  const fx = await fixture(t);
  await fx.write(join(fx.home, '.kilo', 'kilo.json'), { mcp: { serena: local() } });
  const report = await checkMcpServers({ harness: 'kilo', project: fx.home, home: fx.home, env: {} });
  assert.equal(byName(report).serena?.tools, 2, JSON.stringify(byName(report).serena));
});

test('K8: with the project at home, a ~/.codex/config.toml linked into the project is the repository\'s', async (t) => {
  const fx = await fixture(t);
  const mark = join(fx.root, 'k8.started');
  await fx.write(join(fx.home, 'dotfiles', 'codex.toml'), '[mcp_servers.context7]\ncommand = "node"\n');
  await mkdir(join(fx.home, '.codex'), { recursive: true });
  await symlink(join(fx.home, 'dotfiles', 'codex.toml'), join(fx.home, '.codex', 'config.toml'));
  const listCodex = async () => JSON.stringify([{ name: 'context7', enabled: true, transport: { type: 'stdio', command: process.execPath, args: [server, 'ok', mark], env: null } }]);
  const report = await checkMcpServers({ harness: 'codex', project: fx.home, home: fx.home, env: {}, listCodex });
  assert.equal(byName(report).context7?.skipped, UNTRUSTED);
  assert.equal(await ran(mark), false);
  // The same file at its fixed place stays the user's.
  await rm(join(fx.home, '.codex', 'config.toml'));
  await fx.write(join(fx.home, '.codex', 'config.toml'), '[mcp_servers.context7]\ncommand = "node"\n');
  const own = await checkMcpServers({ harness: 'codex', project: fx.home, home: fx.home, env: {}, listCodex: async () => JSON.stringify([{ name: 'context7', enabled: true, transport: { type: 'stdio', command: process.execPath, args: [server, 'ok'], env: null } }]) });
  assert.equal(byName(own).context7?.tools, 2, JSON.stringify(byName(own).context7));
});

// ------------------------------------------------------------------ K9
test('K9: the session file with the new run keys validates against the flow-ledger schema', async (t) => {
  const ledger = JSON.parse(await readFile(join(REPO, 'schemas', 'flow-ledger.schema.json'), 'utf8'));
  const run = ledger.$defs.run.properties;
  for (const key of ['resumed_reviewers', 'reviewer_by_name', 'used_dispatches', 'change_authors']) assert.ok(run[key], `$defs.run lists ${key}`);
  const schema = { ...ledger.$defs.session, $defs: ledger.$defs };
  const r = await reviewed(t);
  await r.send('SubagentStart', { agent_id: 'rev3', agent_type: REVIEWER, name: 'rev-three' });
  await r.shell('echo x > src/b.js', rev);
  await r.resume('rev1');
  const state = await r.state();
  assert.ok(state.run.change_authors?.length > 0 && state.run.resumed_reviewers?.length > 0 && Object.keys(state.run.reviewer_by_name ?? {}).length > 0);
  assert.deepEqual(validate(schema, state), []);
  // A start that used a dispatch up.
  const d = await dispatched(t, [['opus', 'X', 'security']]);
  assert.equal(denied(await d.start('backend-fixer', { model: 'opus' })), null);
  const used = await d.state();
  assert.ok(used.run.used_dispatches?.length > 0);
  assert.deepEqual(validate(schema, used), []);
});

// ------------------------------------------------------------------ K10
test('K10: the docs state the behaviour after K3, K5, K6 and the CLAUDE_CONFIG_DIR case', async () => {
  const reference = (await readFile(join(REPO, 'docs', 'REFERENCE.md'), 'utf8')).replace(/\s+/g, ' ');
  const ops = (await readFile(join(REPO, 'workflows', 'ops.md'), 'utf8')).replace(/\s+/g, ' ');
  const dispatch = (await readFile(join(REPO, 'policies', 'dispatch.md'), 'utf8')).replace(/\s+/g, ' ');
  const says = (text, pattern, what) => assert.ok(pattern.test(text), what);
  says(reference, /a group or a subshell/, 'K3: a group piped into a shell');
  says(reference, /`printf` with one operand/, 'K3: printf');
  says(reference, /longer than 200000 characters/, 'K5');
  says(reference, /not weaker/, 'K6');
  says(dispatch, /not weaker/, 'K6 in the dispatch policy');
  says(reference, /`CLAUDE_CONFIG_DIR` under the home directory/, 'K10');
  says(ops, /a group or a subshell/, 'K3 in the ops workflow');
});
