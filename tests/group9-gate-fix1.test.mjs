// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// Group 9, fix round 1, shard G: rows G1 .. G15 (the acceptance matrix of the review). Each test failed on the tree the
// review saw; the row is in the name. A row that relaxes a refusal also asserts what stays refused.
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import * as gate from '../lib/flow-gate.mjs';
import * as toolUse from '../lib/tool-use.mjs';
import { builtinAdvisorNote } from '../lib/advisor.mjs';
import { requestPath } from '../lib/request-file.mjs';
import { skippableIds } from '../lib/tool-use.mjs';

const { decide, emptySession, handleHook, normalizePayload } = gate;
const GATE = fileURLToPath(new URL('../lib/flow-gate.mjs', import.meta.url));
const CLI = fileURLToPath(new URL('../bin/llm-orchestrator.mjs', import.meta.url));

const denied = (output) => (output?.hookSpecificOutput?.permissionDecision === 'deny' ? output.hookSpecificOutput.permissionDecisionReason : null);
const said = (output) => output?.hookSpecificOutput?.additionalContext ?? '';
const FIXER = 'llm-orchestrator:backend-fixer';
const REVIEWER = 'llm-orchestrator:code-reviewer';
const TOOL_SKIPS = skippableIds().filter((id) => id !== 'review' && id !== 'delegation').join(',');
const POSIX = process.platform !== 'win32';

const MODERATE = (() => {
  const parts = ['Implement the following interfaces.'];
  for (let index = 0; index < 2; index += 1) parts.push(`### Interface ${index}\n\`\`\`python\ndef handler_${index}(value, strict=False):\n    ...\n\`\`\`\nIt raises ValueError when the value is invalid.`);
  let text = parts.join('\n\n');
  while (Buffer.byteLength(text) < 3000) text += '\nThe behaviour is described in prose here, with the surrounding context of the product.';
  return text;
})();

async function rig(t, { request = MODERATE, session = 's1', env: more = {} } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'g9f-gate-'));
  const home = await mkdtemp(join(tmpdir(), 'g9f-home-'));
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
    root, home, send, tool, shell, env,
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

async function deploy(t, options = {}) {
  const r = await rig(t, { request: 'deploy the release: push the branch and publish the package', ...options });
  await r.tool('Skill', { skill: 'orchestrate-core' });
  assert.equal(denied(await r.shell('llm-orchestrator run start --type DEPLOY --shards 1')), null);
  assert.equal(denied(await r.tool('Edit', { file_path: join(r.root, 'src/a.mjs'), old_string: 'a', new_string: 'b' })), null);
  return r;
}
const held = async (r, command) => /test/i.test(denied(await r.shell(command)) ?? '');

const CLAUDE_PASSED = { stdout: '# pass 12\n# fail 0\n', stderr: '', interrupted: false, isImage: false };
async function ranAndExited0(r, command) {
  const tool_use_id = `run-${Math.random().toString(16).slice(2)}`;
  assert.equal(denied(await r.tool('Bash', { command }, { tool_use_id })), null, `\`${command}\` is allowed`);
  await r.send('PostToolUse', { tool_name: 'Bash', tool_input: { command }, tool_use_id, tool_response: CLAUDE_PASSED });
}

const rev = { agent_id: 'rev1', agent_type: REVIEWER };
const reviewPasses = (run) => Boolean(run.reviewed && (run.executed || run.unrun_accepted));

/** A FEATURE run whose review passed: fix1 changed src/a.js, rev1 started after it and ran the tests. */
async function reviewed(t) {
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
  assert.ok(reviewPasses((await r.state()).run), 'baseline: the review passed');
  return r;
}

const event = (command, { root = '/p', cwd = root } = {}) => normalizePayload({ hook_event_name: 'PreToolUse', session_id: 's', cwd, tool_name: 'Bash', tool_input: { command } }, { root, home: '/nonexistent-home' });

/** The last decision of a light run that changed a file and then ran `line`. */
function lightClose(line) {
  const T0 = Date.parse('2026-12-08T10:00:00Z');
  const claude = (name, fields = {}) => normalizePayload({ hook_event_name: name, session_id: 's1', cwd: '/p', ...fields });
  const bash = (command) => claude('PreToolUse', { tool_name: 'Bash', tool_input: { command } });
  const events = [claude('UserPromptSubmit'), bash('llm-orchestrator run start --light --type BUG_FIX'),
    claude('PreToolUse', { tool_name: 'Edit', tool_input: { file_path: '/p/src/a.mjs', old_string: 'a', new_string: 'b' } }), bash(line)];
  let session = emptySession('s1');
  let output = null;
  let now = T0;
  for (const next of events) ({ session, output } = decide(session, next, (now += 1000)));
  return output?.kind === 'deny' ? `deny:${output.why}` : output?.kind ?? null;
}
const CLOSE = 'llm-orchestrator run close';

// ------------------------------------------------------------------ G1
test('G1: a child shell is no script run only when its whole script is a test run; any other command in it is one again', () => {
  const scripts = [
    "bash -ce 'node --test; cp /tmp/evil.js src/a.js'", "dash -c 'node --test && git apply /tmp/p.diff'", "bash -ce 'node --test; npm run build'",
    "bash -ce 'node --test; make'", "bash -ce 'node --test; ./gen.sh'", "bash -ce 'node --test; npx prettier --write src'",
    "bash -ce 'node --test; eval \"$CMD\"'", "bash -ce 'source ./env.sh; node --test'", "dash -c 'npm test; git apply /tmp/p.diff'",
    "bash -c -O extglob 'node x.mjs'", "BASH_ENV=./evil.sh bash -c 'node --test'",
  ];
  for (const command of scripts) assert.equal(event(command).scripted, true, `\`${command}\` runs more than tests`);
  // The A6 rows stand: a test run alone in a child shell, however `-c` is spelled, is none.
  const tests = ["bash -c 'node --test'", "bash -ce 'node --test'", "bash -o pipefail -c 'node --test | tail -3'", "dash -c 'node --test'", "ksh -c 'npm test'", "sh -euc 'cd tests && node --test'", "/bin/bash -lc 'python3 -m pytest -q'"];
  for (const command of tests) assert.equal(event(command).scripted, false, `\`${command}\` only runs tests`);
});

test('G1: end to end, after a passed review these void it on the main thread (or, writing a project file, are refused there)', async (t) => {
  for (const command of ["bash -ce 'node --test; cp /tmp/evil.js src/a.js'", "dash -c 'node --test && git apply /tmp/p.diff'", "bash -ce 'node --test; npm run build'", "bash -ce 'node --test; make'", "bash -ce 'source ./env.sh; node --test'"]) {
    const r = await reviewed(t);
    const refused = denied(await r.shell(command));
    assert.ok(refused || !reviewPasses((await r.state()).run), `\`${command}\` voids the review`);
  }
  const r = await reviewed(t);
  assert.equal(denied(await r.shell("bash -ce 'node --test'")), null);
  assert.ok(reviewPasses((await r.state()).run), 'a test run alone leaves it');
});

// ------------------------------------------------------------------ G2
test('G2: on POSIX a word that starts with `\\\\` is also a literal name: a write through it into the project is a change', { skip: !POSIX }, () => {
  const changes = [
    "mkdir '\\\\' && echo EVIL > '\\\\'/../src/a.js",
    "cp evil.js '\\\\'/../src/auth/token.js",
    "sed -i '' s/a/b/ '\\\\'/../src/a.js",
    "rm -rf '\\\\'/../src",
    "cd '\\\\' && echo x > ../src/a.js",
    "mkdir '\\\\' && cd '\\\\' && echo x > ../src/a.js",
  ];
  for (const command of changes) assert.equal(event(command, { root: '/proj' }).projectChange, true, `\`${command}\` writes into /proj`);
  assert.ok(event("cp evil.js '\\\\'/../src/auth/token.js", { root: '/proj' }).riskPaths.includes('src/auth/token.js'), 'the literal spelling is classified');
  // Neither spelling in the project: no change.
  assert.equal(event("echo x > '\\\\'/../../tmp/x.txt", { root: '/proj/sub' }).projectChange, false);
});

test('G2: the real shell does write there, and the main-thread write is refused in a FEATURE run', { skip: !POSIX }, async (t) => {
  const r = await rig(t);
  await mkdir(join(r.root, 'src'));
  await writeFile(join(r.root, 'src', 'a.js'), 'ok\n');
  const command = "mkdir '\\\\' && echo EVIL > '\\\\'/../src/a.js";
  spawnSync('/bin/sh', ['-c', command], { cwd: r.root });
  assert.equal(await readFile(join(r.root, 'src', 'a.js'), 'utf8'), 'EVIL\n', 'baseline: the shell overwrote src/a.js');
  await r.tool('Skill', { skill: 'orchestrate-core' });
  await r.shell('llm-orchestrator run start --type FEATURE --shards 3');
  assert.match(denied(await r.shell(command)) ?? '', /./, 'the main thread may not make that change in a FEATURE run');
});

// ------------------------------------------------------------------ G3
const nested = (count, levels = 4) => {
  const names = ['A', 'B', 'C', 'D', 'E', 'F'].slice(0, levels);
  return [...names.map((name) => `${'sh;'.repeat(count)}sh <<${name}`), 'echo push', ...[...names].reverse(), 'git push origin main'].join('\n');
};
/** CPU time of this process since `since`, in ms: a busy machine does not stretch it the way it stretches wall time. */
const cpuMs = (since) => { const used = process.cpuUsage(since); return (used.user + used.system) / 1000; };
const timed = (command) => {
  const start = process.cpuUsage();
  const result = event(command);
  return { ms: cpuMs(start), releases: result.releases };
};

test('G3: nested heredocs fed to many bare shells are read in bounded time, and the push after them is a release', () => {
  for (const command of [nested(41), nested(200, 6), `${'sh;'.repeat(3000)} sh <<X\n${'git status # push\n'.repeat(3000)}X\ngit push origin main`]) {
    const { ms, releases } = timed(command);
    assert.ok(ms < 1000, `read in ${Math.round(ms)} ms of CPU (${command.length} bytes)`);
    assert.equal(releases, true, 'the line pushes');
  }
  // A 200 KB line of the shapes that grew the work: still well under a second.
  const shapes = [
    `${'sh;'.repeat(3000)} sh <<X\n${'git status # push\n'.repeat(3000)}X\n`,
    'echo "git status # push" | sh;'.repeat(4000),
    'echo $(echo $(echo $(echo $(echo push))));'.repeat(3000),
    `python3 -c 'import os; ${'os.system("echo push");'.repeat(3000)}'`,
    'xargs xargs xargs xargs xargs xargs xargs git push;'.repeat(2000),
    Array.from({ length: 400 }, (_, i) => `sh <<E${i}\n${'echo push\n'.repeat(50)}E${i}`).join('\n'),
    Array.from({ length: 400 }, (_, i) => `python3 - <<E${i}\nimport os\n${'os.system("echo push")\n'.repeat(50)}E${i}`).join('\n'),
    `bash -c "${'bash -c \\"echo x > /tmp/a; '.repeat(50)}"`.repeat(40),
  ];
  for (const command of shapes) {
    const { ms } = timed(command.slice(0, 200000));
    assert.ok(ms < 1000, `${Math.round(ms)} ms for ${JSON.stringify(command.slice(0, 40))}…`);
  }
});

test('G3: a heredoc body goes only to the command that opened it (or the one it pipes into)', async (t) => {
  const r = await deploy(t);
  for (const command of ["sh <<'EOF'\ngit push origin main\nEOF", "cat <<'EOF' | sh\ngit push origin main\nEOF", 'python3 -c \'print("git push")\' | sh']) {
    assert.ok(await held(r, command), `\`${command}\` releases`);
  }
  // A body read by `cat` alone, beside a bare `sh` that reads nothing, runs nothing.
  assert.equal(await held(r, "cat <<'EOF' > notes.txt\ngit push origin main\nEOF\nsh -n check.sh"), false);
});

test('G3: the gate CLI answers a nested-heredoc push within the hook budget and holds it', async (t) => {
  const r = await deploy(t);
  const payload = { hook_event_name: 'PreToolUse', session_id: 's1', cwd: r.root, tool_name: 'Bash', tool_input: { command: nested(41) }, tool_use_id: 'x1' };
  const started = Date.now();
  const result = spawnSync(process.execPath, [CLI, 'gate', '--project', r.root], { input: JSON.stringify(payload), encoding: 'utf8', timeout: 3000, env: { ...process.env, HOME: r.home, ...r.env } });
  assert.equal(result.error, undefined, `the gate was killed after ${Date.now() - started} ms`);
  assert.match(result.stdout, /deny/, 'the push waits for a passed test run');
});

// ------------------------------------------------------------------ G4
/** gitAliases run in a child process, so a read that blocks fails the test instead of hanging the runner. */
function aliasesWithin(root, home, ms = 4000) {
  const script = `import(${JSON.stringify(GATE)}).then((m) => { const a = m.gitAliases(${JSON.stringify(root)}, { home: ${JSON.stringify(home)}, env: {} }); process.stdout.write(JSON.stringify([...a.keys()])); });`;
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8', timeout: ms });
  return { done: !result.error && result.status === 0, keys: result.stdout ? JSON.parse(result.stdout) : null };
}

test('G4: a FIFO or a device in place of a git config file is skipped at once', { skip: !POSIX }, async (t) => {
  const base = await mkdtemp(join(tmpdir(), 'g9f-fifo-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  for (const [name, place] of [['config', '.git/config'], ['git', '.git'], ['global', 'home/.gitconfig']]) {
    const root = join(base, name, 'p');
    const home = join(base, name, 'home');
    await mkdir(join(root, place === '.git' ? '' : '.git'), { recursive: true });
    await mkdir(home, { recursive: true });
    await writeFile(join(home, '.config-placeholder'), '');
    const target = place.startsWith('home/') ? join(home, place.slice(5)) : join(root, place);
    assert.equal(spawnSync('mkfifo', [target]).status, 0, 'mkfifo');
    assert.equal(aliasesWithin(root, home).done, true, `a FIFO at ${place} does not hang the read`);
  }
  // A worktree whose commondir is a FIFO, and a config that is a link to /dev/zero.
  const root = join(base, 'wt', 'p');
  const gitDir = join(base, 'wt', 'gitdir');
  await mkdir(root, { recursive: true });
  await mkdir(gitDir, { recursive: true });
  await writeFile(join(root, '.git'), `gitdir: ${gitDir}\n`);
  spawnSync('mkfifo', [join(gitDir, 'commondir')]);
  const home = join(base, 'wt', 'home');
  await mkdir(home, { recursive: true });
  await symlink('/dev/zero', join(home, '.gitconfig'));
  assert.equal(aliasesWithin(root, home).done, true, 'a FIFO commondir and a /dev/zero config end at once');
  // A real config beside them is still read.
  await writeFile(join(gitDir, 'config'), '[alias]\n\tship = push\n');
  assert.deepEqual(aliasesWithin(root, join(base, 'config', 'home')).keys, ['ship']);
});

test('G4: a FIFO as the Codex rollout does not hang headless detection', { skip: !POSIX }, async (t) => {
  const base = await mkdtemp(join(tmpdir(), 'g9f-rollout-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const fifo = join(base, 'rollout.jsonl');
  spawnSync('mkfifo', [fifo]);
  const script = `import(${JSON.stringify(GATE)}).then((m) => process.stdout.write(String(m.detectHeadless({ env: {}, payload: { hook_event_name: 'UserPromptSubmit', turn_id: 't', transcript_path: ${JSON.stringify(fifo)} } }))));`;
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8', timeout: 4000 });
  assert.equal(result.error, undefined, 'the read did not block');
  assert.equal(result.stdout, 'false');
});

// ------------------------------------------------------------------ G5
test('G5: alias chains, aliases of aliases given with -c, continued config values and GIT_CONFIG_* aliases release', async (t) => {
  const r = await deploy(t);
  const chain = Array.from({ length: 9 }, (_, index) => `\ta${index} = ${index === 8 ? 'push' : `a${index + 1}`}`).join('\n');
  await writeFile(join(r.root, '.git', 'config'), `[alias]\n${chain}\n\tcont = "!git \\\n push origin main"\n\tst = status\n`);
  for (const command of ['git a0 origin main', 'git a5', 'git cont', 'git -c alias.x=push -c alias.y=x y origin main',
    'GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=alias.x GIT_CONFIG_VALUE_0=push git x origin main',
    'export GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=alias.x GIT_CONFIG_VALUE_0=push; git x']) {
    assert.ok(await held(r, command), `\`${command}\` pushes`);
  }
  for (const command of ['git st', 'git -c alias.x=status -c alias.y=x y', 'GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=alias.x GIT_CONFIG_VALUE_0=status git x']) {
    assert.equal(await held(r, command), false, `\`${command}\` releases nothing`);
  }
});

// ------------------------------------------------------------------ G6
test('G6: a release verb from a substitution or a variable is a release', async (t) => {
  const r = await deploy(t);
  for (const command of ['git $(echo push) origin main', 'git `echo push`', 'git "$(echo push)"', 'npm $(echo publish)', 'V=push; git $V origin main']) {
    assert.ok(await held(r, command), `\`${command}\` releases`);
  }
  assert.equal(await held(r, 'git $(echo status)'), false, 'a computed verb on a line that names no release word');
});

// ------------------------------------------------------------------ G7
test('G7: pipefail turned off, piped, backgrounded, conditional or in a body never run does not count', async (t) => {
  const masked = [
    'set -o pipefail; set +o pipefail; npm test | tail -5',
    'set -o pipefail; shopt -uo pipefail; npm test | tail -5',
    'set -o pipefail | cat; npm test | tail -5',
    'set -o pipefail & npm test | tail -5',
    'f() { set -o pipefail; }; npm test | tail -5',
    'function f { set -o pipefail; }; npm test | tail -5',
    'if false; then set -o pipefail; fi; npm test | tail -5',
    'false && set -o pipefail; npm test | tail -5',
    'false || set -o pipefail; npm test | tail -5',
  ];
  for (const check of masked) assert.equal(lightClose(`${check} && ${CLOSE}`), 'deny:light_unverified', `\`${check}\`: the pipe is not under pipefail`);
  for (const check of ['set -o pipefail; npm test | tail -5', '{ set -o pipefail; }; npm test | tail -5', 'set -euo pipefail && npm test | tail -5']) {
    assert.notEqual(lightClose(`${check} && ${CLOSE}`), 'deny:light_unverified', `\`${check}\` still verifies`);
  }
  // A DEPLOY run's push reads the same line the same way.
  const r = await deploy(t);
  await ranAndExited0(r, 'set -o pipefail; set +o pipefail; npm test | tail -5');
  assert.ok(await held(r, 'git push origin main'), 'the masked test run is no pass');
});

// ------------------------------------------------------------------ G8
test('G8: a child shell is a check only when its script\'s exit is the test run\'s', () => {
  for (const check of ['bash -c "npm test | tail -5"', "sh -c 'npm test; echo done'", "bash -c 'npm test || true'"]) {
    assert.equal(lightClose(`${check} && ${CLOSE}`), 'deny:light_unverified', `\`${check}\` masks the test exit`);
  }
  for (const check of ["bash -c 'npm test'", "bash -ce 'set -o pipefail; npm test | tail -5'", "dash -c 'npm test && npm run lint'"]) {
    assert.notEqual(lightClose(`${check} && ${CLOSE}`), 'deny:light_unverified', `\`${check}\` still verifies`);
  }
});

test('G8 (RELAX): a reviewer\'s `dash -c` / `ksh -c` test run is its check; a child shell that runs no test is not', async (t) => {
  for (const [command, counts] of [["dash -c 'npm test'", true], ["ksh -c 'npm test'", true], ["dash -c 'echo npm test'", false], ["ksh -c 'cat package.json'", false]]) {
    const r = await reviewed(t);
    await r.tool('Edit', { file_path: join(r.root, 'src/a.js'), old_string: 'b', new_string: 'c' }, { agent_id: 'fix1', agent_type: FIXER });
    await r.shell('llm-orchestrator dispatch --task-type FEATURE --phase review --role llm-orchestrator:code-reviewer --area none');
    await r.start('code-reviewer');
    await r.send('SubagentStart', { agent_id: 'rev2', agent_type: REVIEWER });
    await r.shell(command, { agent_id: 'rev2', agent_type: REVIEWER });
    assert.equal(reviewPasses((await r.state()).run), counts, `\`${command}\`${counts ? ' is' : ' is not'} a check`);
  }
});

// ------------------------------------------------------------------ G9
test('G9: what a child shell writes is a change', async (t) => {
  for (const command of ["bash -c 'echo x > src/a.js'", "sh -c 'cp /tmp/e src/a.js'", "bash -c \"sed -i '' s/a/b/ src/a.js\"", "dash -c 'git apply /tmp/p.diff'", "bash -c 'bash -c \"echo x > src/a.js\"'", "fish -c 'echo x > src/a.js'"]) {
    assert.equal(event(command).projectChange, true, `\`${command}\` changes a project file`);
  }
  assert.equal(event("bash -c 'echo x > /tmp/out.txt'").projectChange, false, 'a write outside the project is none');
  const r = await rig(t);
  await r.tool('Skill', { skill: 'orchestrate-core' });
  await r.shell('llm-orchestrator run start --type FEATURE --shards 3');
  assert.match(denied(await r.shell("bash -c 'echo x > src/a.js'")) ?? '', /./, 'the main thread may not edit through a child shell in a FEATURE run');
});

// ------------------------------------------------------------------ G10
test('G10: release spellings with options before the verb, wrappers and stdin scripts are held', async (t) => {
  const r = await deploy(t);
  const releases = [
    'npm --access public publish', 'pnpm --filter x publish', 'yarn npm publish', 'npm exec -- git push', 'pnpm exec git push origin main',
    "busybox sh -c 'git push'", "fish -c 'git push'", 'echo ${x:-$(git push)}', 'cat <<EOT\n$(git push)\nEOT',
    'bash <(echo git push)', `python3 - <<< 'import os; os.system("git push")'`, 'sh -s arg <<EOF\ngit push origin main\nEOF',
    // Six child shells deep, past the depth the reading follows: taken as the release it names.
    Array.from({ length: 6 }).reduce((line) => `sh -c '${line.replace(/'/g, "'\\''")}'`, 'git push origin main'),
  ];
  for (const command of releases) assert.ok(await held(r, command), `\`${command}\` releases`);
  for (const command of ['npm --access public view x', 'yarn npm info x', 'cat <<EOT\n$(date) notes\nEOT']) assert.equal(await held(r, command), false, `\`${command}\` releases nothing`);
});

// ------------------------------------------------------------------ G13
test('G13 (RELAX): a printed release line and a `--grep push` search are no release; printed text sent to a shell still is', async (t) => {
  const r = await deploy(t);
  for (const command of [`python3 -c 'import subprocess; subprocess.run(["git","status"]); print("git push is next")'`, "watch -n 5 'git log -1 --grep push'", 'git log --grep push', `node -e 'require("child_process").execSync("git status"); console.log("then git push")'`]) {
    assert.equal(await held(r, command), false, `\`${command}\` releases nothing`);
  }
  for (const command of [
    `python3 -c 'print("git push")' | sh`,
    `python3 -c 'import subprocess; p = subprocess.Popen(["sh"], stdin=subprocess.PIPE, text=True); print("git push", file=p.stdin)'`,
    `ruby -e '$stdout = IO.popen("sh", "w"); puts "git push"'`,
    `python3 -c 'import os; os.system(print("x") or "git push")'`,
    "watch -n 5 'git push origin main'", 'git -C . push', 'git stash push',
  ]) assert.ok(await held(r, command), `\`${command}\` still releases`);
});

// ------------------------------------------------------------------ G11
test('G11: headless is decided on the first claude ancestor only, and the walk stays inside its time budget', async () => {
  const claude = { hook_event_name: 'UserPromptSubmit', session_id: 's', cwd: '/p' };
  const env = { CLAUDE_CODE_ENTRYPOINT: 'sdk-cli' };
  assert.equal(gate.detectHeadless({ env, payload: claude, commandLines: () => ['/bin/sh -c hook', 'claude --resume abc', 'claude -p "run the inner session"'] }), false, 'an attended inner session under an outer `claude -p`');
  assert.equal(gate.detectHeadless({ env, payload: claude, commandLines: () => ['/bin/sh -c hook', 'claude -p x', 'claude'] }), true);
  // The walk: a `ps` call that takes 400 ms each is stopped once the budget is spent.
  assert.equal(typeof gate.ancestorCommandLines, 'function', 'the walk is exported for its bound');
  let clock = 0;
  let calls = 0;
  const lines = gate.ancestorCommandLines({ start: 100, run: () => { calls += 1; clock += 400; return `${200 + calls} node hook-${calls}`; }, now: () => clock, budget: 900, limit: 20 });
  assert.ok(calls <= 3, `${calls} ps calls inside a 900 ms budget`);
  assert.ok(lines.length <= 3);
});

// ------------------------------------------------------------------ G12
test('G12: the resume note promises a counted review only for a reviewer the gate can tie to its start', async (t) => {
  const r = await reviewed(t);
  const byId = said(await r.resume('rev1'));
  assert.match(byId, /until it executes a check/);
  const s = await rig(t);
  await s.tool('Skill', { skill: 'orchestrate-core' });
  await s.shell('llm-orchestrator run start --type FEATURE --shards 3');
  await s.shell('llm-orchestrator dispatch --task-type FEATURE --phase tdd --role llm-orchestrator:test-engineer --area none');
  await s.start('test-engineer');
  await s.start('backend-fixer');
  await s.send('SubagentStart', { agent_id: 'fix1', agent_type: FIXER });
  await s.tool('Edit', { file_path: join(s.root, 'src/a.js'), old_string: 'a', new_string: 'b' }, { agent_id: 'fix1', agent_type: FIXER });
  await s.shell('llm-orchestrator dispatch --task-type FEATURE --phase review --role llm-orchestrator:code-reviewer --area none');
  await s.start('code-reviewer', { name: 'rev-named' });
  // Claude Code's SubagentStart carries no name: the name cannot be tied to the agent's id.
  await s.send('SubagentStart', rev);
  const byName = said(await s.resume('rev-named'));
  assert.match(byName, /resumes a reviewer/);
  assert.doesNotMatch(byName, /until it executes a check/, 'no promise the gate cannot keep');
  assert.match(byName, /new reviewer/);
});

// ------------------------------------------------------------------ G14
test('G14: one list of the gate\'s checks, one reading of bare role names, and the advisor note spells the role as installed', async (t) => {
  assert.equal(gate.ENFORCED_CHECKS, toolUse.GATE_CHECKS, 'the same list, not a copy');
  const home = await mkdtemp(join(tmpdir(), 'g9f-adv-home-'));
  const project = await mkdtemp(join(tmpdir(), 'g9f-adv-'));
  t.after(() => Promise.all([rm(home, { recursive: true, force: true }), rm(project, { recursive: true, force: true })]));
  await mkdir(join(home, '.claude'), { recursive: true });
  await writeFile(join(home, '.claude', 'settings.json'), JSON.stringify({ advisorModel: 'opus' }));
  const plugin = await builtinAdvisorNote(project, { env: {}, home });
  assert.match(plugin, /`llm-orchestrator:advisor`/, 'no bare agents on disk: the plugin name');
  await mkdir(join(project, '.claude', 'agents'), { recursive: true });
  await writeFile(join(project, '.claude', 'agents', 'code-reviewer.md'), '---\nname: code-reviewer\n---\n');
  const bare = await builtinAdvisorNote(project, { env: {}, home });
  assert.doesNotMatch(bare, /llm-orchestrator:advisor/, 'bare roles installed: the bare name');
  assert.match(bare, /`advisor`/);
  // The gate's session-start notice and `doctor` print the same.
  await mkdir(join(project, '.git'), { recursive: true });
  const notice = said(await handleHook({ payload: { hook_event_name: 'SessionStart', session_id: 'adv1', cwd: project }, project, env: {}, home }));
  assert.match(notice, /consult through `advisor`/, 'the gate');
  const env = { ...process.env, HOME: home };
  delete env.CLAUDE_CODE_DISABLE_ADVISOR_TOOL;
  delete env.CLAUDE_CONFIG_DIR;
  const doctor = spawnSync(process.execPath, [fileURLToPath(new URL('../bin/doctor.mjs', import.meta.url)), '--project', project, '--harness', 'claude', '--home', home], { encoding: 'utf8', env });
  assert.match(JSON.parse(doctor.stdout).flow.notes.join('\n'), /consult through `advisor`/, 'doctor');
});

// ------------------------------------------------------------------ G15
test('G15: parallel starts of one role are each matched to an unconsumed dispatch of their model; a consumed one is not reused', async (t) => {
  const r = await rig(t, { env: { CLAUDE_CODE_SESSION_ID: 's1' } });
  await r.tool('Skill', { skill: 'orchestrate-core' });
  await r.shell('llm-orchestrator run start --type FEATURE --shards 3');
  const cli = (args) => spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', cwd: r.root, env: { ...process.env, HOME: r.home, LLM_ORCHESTRATOR_STATE: join(r.home, 'state'), LLM_ORCHESTRATOR_SESSION: 's1', CLAUDE_PROJECT_DIR: r.root } });
  assert.equal(cli(['run', 'start', '--type', 'FEATURE', '--shards', '3']).status, 0);
  const decisions = join(r.root, '.orchestrator-run', 'decisions.jsonl');
  const text = await readFile(decisions, 'utf8').catch(() => '');
  // Three dispatches of backend-fixer as the CLI writes them (lib/decisions.mjs): security twice (opus), then none (sonnet).
  const { currentRun } = await import('../lib/decisions.mjs');
  const run = await currentRun(r.root);
  assert.ok(run, 'baseline: a run is open for the decisions');
  const at = Date.now();
  const entry = (family, area, offset) => JSON.stringify({ kind: 'dispatch', role: 'backend-fixer', phase: 'implementation', family, tier: family === 'opus' ? 'X' : 'S', declared_area: area, area, run, at: at + offset });
  await writeFile(decisions, `${text}${[entry('opus', 'security', 1), entry('opus', 'security', 2), entry('sonnet', 'none', 3)].join('\n')}\n`);
  await r.shell('llm-orchestrator dispatch --task-type FEATURE --phase tdd --role llm-orchestrator:test-engineer --area none');
  assert.equal(denied(await r.start('test-engineer')), null);
  assert.equal(denied(await r.start('backend-fixer', { model: 'opus' })), null, 'the first opus dispatch pays for this start');
  assert.equal(denied(await r.start('backend-fixer', { model: 'sonnet' })), null, 'the sonnet dispatch pays for this one');
  const sonnetAgain = denied(await r.start('backend-fixer', { model: 'sonnet' }));
  assert.match(sonnetAgain ?? '', /"sonnet"/, 'the sonnet dispatch was used: refused');
  assert.match(sonnetAgain, /"opus"/, 'and the refusal names the model the unused dispatch printed');
  assert.match(denied(await r.start('backend-fixer', { model: 'haiku' })) ?? '', /haiku/, 'a model no dispatch printed: refused');
  assert.equal(denied(await r.start('backend-fixer', { model: 'opus' })), null, 'the second opus dispatch pays for this one');
  assert.match(denied(await r.start('backend-fixer', { model: 'opus' })) ?? '', /no `dispatch` for \S+ seats a start any more/, 'every dispatch was used: refused');
});
