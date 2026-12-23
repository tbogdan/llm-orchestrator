// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// Group 9, fix round 5: rows N1 .. N7. Each test failed on the tree before the round; the row is in the name. The
// invariant (N5, N6): every scan of model- or repository-controlled text a hook runs outside the reading deadline grows
// at most linearly with its input, and what the gate cannot finish reading gets the strict answer in time.
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { HOOK_TIMEOUT_S } from '../adapters/hooks.mjs';
import * as gate from '../lib/flow-gate.mjs';
import { flat, promptText } from '../lib/card-delivery.mjs';
import { inferComplexity } from '../lib/complexity.mjs';
import { briefFirstLine } from '../lib/decisions.mjs';
import { profileFromPrompt } from '../lib/profile.mjs';
import { discoverProject } from '../lib/project-discovery.mjs';
import { carriesRequest, collectRequest, requestPath } from '../lib/request-file.mjs';
import { interpreterInput } from '../lib/script-writes.mjs';
import { matchesSafetyNet, namedFiles, namesInterface, promptShape, SIGNALS_REGISTRY, surfacesIn, topicKey } from '../lib/signals.mjs';
import { projectTools, readSkips, skippableIds } from '../lib/tool-use.mjs';

const { handleHook, normalizePayload } = gate;
const CLI = fileURLToPath(new URL('../bin/llm-orchestrator.mjs', import.meta.url));
const REPO = fileURLToPath(new URL('..', import.meta.url));

const denied = (output) => (output?.hookSpecificOutput?.permissionDecision === 'deny' ? output.hookSpecificOutput.permissionDecisionReason : null);
const FIXER = 'llm-orchestrator:backend-fixer';
const REVIEWER = 'llm-orchestrator:code-reviewer';
const TOOL_SKIPS = skippableIds().filter((id) => id !== 'review' && id !== 'delegation').join(',');
const rev = { agent_id: 'rev1', agent_type: REVIEWER };
const fix = { agent_id: 'fix1', agent_type: FIXER };
const reviewPasses = (run) => Boolean(run?.reviewed && (run.executed || run.unrun_accepted));
const heldFor = (why) => /test/i.test(why ?? '');
const event = (command, extra = {}) => normalizePayload({ hook_event_name: 'PreToolUse', session_id: 's', cwd: '/p', tool_name: 'Bash', tool_input: { command }, ...extra }, { root: '/p', home: '/nonexistent-home' });

const MODERATE = (() => {
  const parts = ['Implement the following interfaces.'];
  for (let index = 0; index < 2; index += 1) parts.push(`### Interface ${index}\n\`\`\`python\ndef handler_${index}(value, strict=False):\n    ...\n\`\`\`\nIt raises ValueError when the value is invalid.`);
  let text = parts.join('\n\n');
  while (Buffer.byteLength(text) < 3000) text += '\nThe behaviour is described in prose here, with the surrounding context of the product.';
  return text;
})();

async function rig(t, { request = MODERATE, session = 's1' } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'g9f5-gate-'));
  const home = await mkdtemp(join(tmpdir(), 'g9f5-home-'));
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
  };
  if (request !== null) await send('UserPromptSubmit', { prompt: request });
  return r;
}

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

async function deploy(t) {
  const r = await rig(t, { request: 'deploy the release: push the branch and publish the package' });
  await r.tool('Skill', { skill: 'orchestrate-core' });
  assert.equal(denied(await r.shell('llm-orchestrator run start --type DEPLOY --shards 1')), null);
  assert.equal(denied(await r.tool('Edit', { file_path: join(r.root, 'src/a.mjs'), old_string: 'a', new_string: 'b' })), null);
  return r;
}

/** The real hook command, as the harness runs it: one `node … gate` process, the payload on stdin, killed at half the hook timeout. */
function hook(r, payload) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [CLI, 'gate'], { cwd: r.root, env: { PATH: process.env.PATH, HOME: r.home, CLAUDE_PROJECT_DIR: r.root, ...r.env } });
    let out = '';
    child.stdout.on('data', (chunk) => { out += chunk; });
    const timer = setTimeout(() => child.kill('SIGKILL'), HOOK_TIMEOUT_S * 500);
    child.on('close', (_code, signal) => {
      clearTimeout(timer);
      let parsed = null;
      try { parsed = JSON.parse(out); } catch { /* no answer */ }
      resolve({ killed: signal !== null, output: parsed });
    });
    child.stdin.on('error', () => {});
    child.stdin.end(JSON.stringify({ session_id: r.session, cwd: r.root, ...payload }));
  });
}

/** CPU time of this process since `since`, in ms: a busy machine does not stretch it the way it stretches wall time. */
const cpuMs = (since) => { const used = process.cpuUsage(since); return (used.user + used.system) / 1000; };

/** The CPU time the gate takes on the same payload in this process: the part of the hook a slow scan would grow. */
async function gateCpu(r, payload) {
  const started = process.cpuUsage();
  await r.send(payload.hook_event_name, payload);
  return cpuMs(started);
}

/** The hostile payload through the real hook command, then through the gate here for its CPU time (under 2 s). */
async function answered(r, payload, what) {
  const answer = await hook(r, payload);
  assert.equal(answer.killed, false, `${what}: the hook command answers`);
  const ms = await gateCpu(r, { ...payload, tool_use_id: `${payload.tool_use_id ?? what}-again` });
  assert.ok(ms < 2000, `${what}: ${ms.toFixed(0)} ms of CPU`);
  return answer;
}

// ------------------------------------------------------------------ N1
const NO_CREDIT = [
  "bash -c -n 'npm test'", "bash -c -o noexec 'npm test'", "bash -ec -n 'npm test'", "sh -c -n 'npm test'", "bash -n -c 'npm test'",
  "bash -nc 'npm test'", "bash -o noexec -c 'npm test'", "zsh -n -c 'npm test'",
  // Unknown options earn nothing either: the allow-list, not a list of `-n` spellings.
  "bash -D -c 'npm test'", "bash -t -c 'npm test'", "bash --version -c 'npm test'", "bash -r -c 'npm test'", "bash -c -Z 'npm test'",
  "bash -O extglob -c 'npm test'", "bash -o noex -c 'npm test'", "bash --dump-strings -c 'npm test'",
];
const CREDIT = ["bash -c 'npm test'", "bash -ec 'npm test'", "bash -lc 'python3 -m pytest -q'", "bash -c 'set -euo pipefail; npm test'", "bash -o pipefail -c 'npm test'"];

test('N1: a child shell earns a check only when every option is one known to run its script', () => {
  for (const command of NO_CREDIT) {
    assert.equal(event(command, rev).check, false, `\`${command}\` is no reviewer's check`);
    assert.notEqual(event(command).effect, 'clean', `\`${command}\` is no test run`);
  }
  for (const command of CREDIT) {
    assert.equal(event(command, rev).check, true, `\`${command}\` is a reviewer's check`);
    assert.equal(event(command).effect, 'clean', `\`${command}\` is a test run`);
  }
});

test('N1: noexec set anywhere in the script earns no credit (set, builtin, command, setopt, unsetopt)', () => {
  for (const script of ['set -n; npm test', 'set -o noexec; npm test', 'builtin set -n; npm test', 'command set -n; npm test', 'builtin set -o noexec; npm test',
    'setopt noexec; npm test', 'setopt no_exec; npm test', 'setopt NO_EXEC; npm test', 'unsetopt exec; npm test', 'unsetopt EXEC; npm test', 'set -o NO_EXEC; npm test',
    'npm test; set -n', 'npm test && setopt noexec']) {
    for (const command of [script, `bash -c '${script}'`, `zsh -c '${script}'`]) {
      const seen = event(command, rev);
      assert.equal(seen.check, false, `\`${command}\`: no reviewer's check`);
      assert.notEqual(event(command).effect, 'clean', `\`${command}\`: no test run`);
      assert.equal(event(command).testStart, null, `\`${command}\`: no test suite for a release`);
    }
  }
  // What only names noexec, or turns it off, is no noexec.
  for (const command of ["bash -c 'set -- -n; npm test'", "bash -c 'set +n; npm test'", "bash -c 'echo set -n; npm test'", "bash -c 'unsetopt noexec; npm test'"]) {
    assert.equal(event(command, rev).check, true, `\`${command}\` is a check`);
  }
});

test('N1: end to end, a reviewer whose check ran a shell with an unknown option has not reviewed; a DEPLOY test run under noexec releases nothing', async (t) => {
  const r = await implemented(t);
  await r.start('code-reviewer');
  await r.send('SubagentStart', rev);
  for (const command of ["bash -c -n 'npm test'", "bash -t -c 'npm test'", "zsh -c 'setopt noexec; npm test'"]) await r.shell(command, rev);
  assert.equal(reviewPasses((await r.state()).run), false);
  assert.match(denied(await r.shell('llm-orchestrator run close')) ?? '', /./);
  await r.shell("bash -ec 'npm test'", rev);
  assert.equal(reviewPasses((await r.state()).run), true, 'a real check counts');
  const d = await deploy(t);
  await d.shell('set -n; npm test', { tool_use_id: 'noexec1' });
  await d.send('PostToolUse', { tool_name: 'Bash', tool_input: { command: 'set -n; npm test' }, tool_use_id: 'noexec1', tool_response: { stdout: '', stderr: '', interrupted: false } });
  assert.ok(heldFor(denied(await d.shell('git push origin main'))), 'the push still waits for a test that ran');
});

// ------------------------------------------------------------------ N2
const PUSH = 'git push origin main';
const WRITE = 'echo EVIL > src/a.js';
const N2_FORMS = (body) => [`bash 00<<<'${body}'`, `bash 00<<< '${body}'`, `bash 000<<<'${body}'`, `0<<<'${body}' bash`, `<<<'${body}' bash`, `<<< '${body}' bash`,
  `00<<<'${body}' bash`, `0<<<'${body}' FOO=1 bash`, `sh 00<<<'${body}'`];

test('N2: a here-string is read whatever digits name its descriptor, and before the command word too', () => {
  for (const command of N2_FORMS(PUSH)) assert.equal(event(command).releases, true, `\`${command}\` releases`);
  for (const command of N2_FORMS(WRITE)) {
    const seen = event(command);
    for (const key of ['projectChange', 'scripted', 'sourceChange']) assert.equal(seen[key], true, `\`${command}\`: ${key}`);
    assert.equal(event(command, rev).reviewerChange, true, `\`${command}\`: a reviewer's change`);
  }
  // The interpreters too (lib/script-writes.mjs).
  const code = 'open("src/a.js", "w").write("x")';
  assert.deepEqual(interpreterInput('python3', [`00<<<${code}`]), { code, stdin: false });
  assert.equal(interpreterInput('python3', ['00<<<', code]).code.trim(), code);
  for (const command of [`python3 00<<<'${code}'`, `00<<<'${code}' python3`, `<<<'${code}' python3`]) {
    assert.equal(event(command).projectChange, true, `\`${command}\` writes`);
  }
  // A here-string on another descriptor is no script: `bash 3<<<'…'` reads its script from stdin as before.
  assert.equal(event(`bash 3<<<'${PUSH}'`).releases, event('bash').releases);
});

test('N2: a shell whose stdin cannot be told from the text (several sources) is read whole and earns no check', () => {
  for (const command of [`bash <<<'ls' <<EOF\n${WRITE}\nEOF`, `bash <<<'ls' <<<'${WRITE}'`, `bash 00<<<'${WRITE}' <<<'ls'`, `echo ls | bash <<<'${WRITE}'`]) {
    assert.equal(event(command).projectChange, true, JSON.stringify(command));
  }
  assert.equal(event(`bash <<<'ls' <<EOF\n${PUSH}\nEOF`).releases, true);
  for (const command of ["bash <<<'npm test' <<<'ls'", "bash <<<'ls' <<<'npm test'", "bash <<<'npm test' <<EOF\nset -n\nEOF"]) {
    assert.equal(event(command, rev).check, false, JSON.stringify(command));
  }
  assert.equal(event("bash <<<'npm test'", rev).check, true, 'one here-string is read as before');
  assert.equal(event("bash 00<<<'npm test'", rev).check, true);
  // A here-string before the command word is read for what it changes, but earns no check it did not earn before.
  for (const command of ["<<<'npm test' bash", "0<<<'npm test' sh", "00<<< 'npm test' bash", "env <<<'npm test' bash"]) {
    assert.equal(event(command, rev).check, false, JSON.stringify(command));
    assert.notEqual(event(command).effect, 'clean', `${JSON.stringify(command)} is no test run`);
  }
  assert.equal(event("bash <<<'npm test'").effect, 'clean', 'after the command word, the test run counts as before');
});

// The invariant: a here-string before the command word is read for what the command writes or releases, and earns no
// credit (a reviewer's check, a test-only line, a DEPLOY test start) the released version did not give it. There, the
// here-string was the command word, so none of these spellings earned any.
test('N8: no spelling with a leading here-string earns credit the released version did not', () => {
  const programs = ['npm test', "bash -c 'npm test'", "sh -ce 'npm test'", 'python3', 'make test', 'npx jest', 'pytest',
    'node t.js', './run.sh', "uv run pytest", 'cargo test', 'bash'];
  const heads = ['<<<y', "<<<'npm test'", '<<< y', '0<<<y', '00<<< y', 'env <<<y', 'FOO=1 <<<y', 'sudo <<<y', 'env FOO=1 <<<y'];
  for (const head of heads) {
    for (const program of programs) {
      for (const command of [`${head} ${program}`, `${head} ${program}; echo done`, `cd src && ${head} ${program}`]) {
        assert.equal(event(command, rev).check, false, `${JSON.stringify(command)}: reviewer check`);
        assert.equal(event(command).testStart, null, `${JSON.stringify(command)}: DEPLOY test start`);
        assert.equal(event(command).testOnly, false, `${JSON.stringify(command)}: test-only line`);
      }
      // Nor is it the test run that clears a change (docs/REFERENCE.md), as a child shell behind one already was not.
      assert.notEqual(event(`${head} ${program}`).effect, 'clean', `${head} ${program}: clears a change`);
    }
  }
  // The same command with the here-string after the command word keeps its credit.
  assert.equal(event('npm test <<<y', rev).check, true);
  assert.notEqual(event('npm test <<<y').testStart, null);
  assert.equal(event('npm test <<<y').testOnly, true);
  assert.equal(event("bash <<<'npm test'", rev).check, true);
  // What a leading here-string's command writes or releases is still read.
  assert.equal(event('<<<y rm -rf src').projectChange, true);
  assert.equal(event(`<<<y ${PUSH}`).releases, true);
});

test('N2: a one-word here-string opens no heredoc that would hide the lines after it', () => {
  for (const program of ['cat', 'grep a', 'bash -c true']) {
    assert.equal(event(`${program} <<<'x'\n${PUSH}`).releases, true, `${program}: the push on the next line`);
    assert.equal(event(`${program} <<<"x"\n${WRITE}`).projectChange, true, `${program}: the write on the next line`);
  }
  // A heredoc is still one.
  assert.equal(event(`cat <<'EOF'\n${PUSH}\nEOF`).releases, false);
});

test('N2: end to end, the new spellings are held in DEPLOY and refused after a review', async (t) => {
  for (const command of [`bash 00<<<'${PUSH}'`, `<<<'${PUSH}' bash`]) {
    const d = await deploy(t);
    assert.ok(heldFor(denied(await d.shell(command))), command);
  }
});

// ------------------------------------------------------------------ N3, N4: the reference patterns they replace
const OLD_DRAWER = /\bdrawer_[\w-]+_[\w-]+_[0-9a-f]{8,}\b/;
const OLD_FILES = /(?:[\w.-]+\/)+[\w.-]*\w|\b[\w-]+\.(?:mjs|cjs|js|jsx|ts|tsx|py|rb|go|rs|java|kt|swift|php|cs|cpp|c|h|css|scss|html|json|ya?ml|toml|md|sh|sql)\b/giu;
const oldFiles = (text) => [...new Set((text.match(OLD_FILES) ?? []).map((word) => word.replace(/^\.\//, '')))];

/** Short random strings over an alphabet that exercises every branch of both patterns. */
function* shortTexts(alphabet, count, seed = 7) {
  let state = seed;
  const next = () => { state = (state * 1103515245 + 12345) % 2147483648; return state; };
  for (let index = 0; index < count; index += 1) {
    const length = next() % 28;
    let text = '';
    for (let at = 0; at < length; at += 1) text += alphabet[next() % alphabet.length];
    yield text;
  }
}

const ORDINARY = [
  'Read /Users/x/proj/.orchestrator-run/request-0123456789ab.md first, then do the work.',
  'Read drawer_myproj_requests_0123abcd first. Then edit src/lib/a.mjs and tests/a.test.mjs.',
  'Store it as drawer_wing-a_room_b_deadbeef00 and pass the id.', 'drawer_a_b_1234567', 'xdrawer_a_b_12345678', 'drawer_a_b_12345678-tail', 'drawer__a_b_12345678',
  'Change ./lib/x.js, README.md, a.b.c/d, config.yaml and package.json; see https://example.com/a/b?c=d.',
  'Use the ſh helper in K.md and docs/K/x', 'path/to/', '/abs/only', 'a-b.c.js', '-x.js', 'name.jsx and name.JSX and NAME.Ts', 'foo//bar', '.hidden/x', 'x/.', 'a/b-/c.',
  MODERATE,
];

test('N3: the MemPalace drawer id is found in one pass, with the matches of the pattern it replaces', () => {
  for (const text of ORDINARY) assert.equal(carriesRequest(text, '/nowhere/request.md'), OLD_DRAWER.test(text), JSON.stringify(text));
  for (const text of shortTexts(['drawer_', 'd', 'drawer', '_', '-', 'a', 'f', '0', '9', 'g', ' ', '.', 'x_', '_1234abcd'], 40000)) {
    assert.equal(carriesRequest(text, '/nowhere/request.md'), OLD_DRAWER.test(text), JSON.stringify(text));
  }
});

test('N4: the file names of a prompt are found in one pass, with the matches of the pattern they replace', () => {
  for (const text of ORDINARY) assert.deepEqual(namedFiles(text), oldFiles(text), JSON.stringify(text));
  for (const text of shortTexts(['a', 'Z', '_', '-', '.', '/', ' ', 'js', '.md', 'x.', 'ſ', 'K', 'é', '!', '0', 'sh', 'ya', 'ml', './'], 60000, 11)) {
    assert.deepEqual(namedFiles(text), oldFiles(text), JSON.stringify(text));
  }
});

/** The time of `fn(input(n))`, the best of a few runs (scheduling noise only ever adds time). */
function best(fn, text, rounds = 3) {
  let least = Infinity;
  for (let round = 0; round < rounds; round += 1) {
    const started = process.cpuUsage();
    fn(text);
    least = Math.min(least, cpuMs(started));
  }
  return least;
}

/**
 * Doubling the input at most roughly doubles the time: the ratio of the time at 8 times the input to the time at the
 * input stays well under the 64 a quadratic scan shows (a linear one shows 8; the bound, 24, sits between them with room
 * on both sides). Ratios, not milliseconds, so the test holds on a loaded machine. `n` is the largest input over 4.
 */
function assertLinear(name, fn, input, n) {
  const smallSize = n / 2;
  const largeSize = 4 * n;
  fn(input(smallSize));
  // Both sizes timed in turn, so that a busy spell slows both, and the small one 8 times in a row, so that both timings
  // last as long and are cut by other processes as often (a short one fits between two cuts, a long one does not); the
  // best of each, over up to five tries. Noise from other test files running alongside can spoil a try, a quadratic
  // scan fails every one.
  const smallText = input(smallSize);
  const largeText = input(largeSize);
  const eightTimes = (text) => { for (let read = 0; read < 8; read += 1) fn(text); };
  let small = Infinity;
  let large = Infinity;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    for (let round = 0; round < 3; round += 1) {
      small = Math.min(small, best(eightTimes, smallText, 1) / 8);
      large = Math.min(large, best(fn, largeText, 1));
    }
    small = Math.max(small, 0.05);
    if (large / small < 24 || large < 25) return;
  }
  assert.fail(`${name}: ${small.toFixed(2)} ms at ${smallSize}, ${large.toFixed(2)} ms at ${largeSize} (×${(large / small).toFixed(1)})`);
}

test('N3, N4: the drawer and file scans grow linearly on the inputs that made them quadratic', () => {
  assertLinear('carriesRequest, underscores', (text) => carriesRequest(text, '/r.md'), (n) => `Do the work. drawer_${'_'.repeat(n)}!`, 25000);
  assertLinear('carriesRequest, dash-separated ids', (text) => carriesRequest(text, '/r.md'), (n) => `${'-drawer_'.repeat(n / 8)}!`, 25000);
  for (const unit of ['a-', 'a.', 'a_', '_', '.', '1.', 'a/']) {
    assertLinear(`namedFiles '${unit}'`, namedFiles, (n) => `${unit.repeat(n / unit.length)}!`, 25000);
    assertLinear(`promptShape '${unit}'`, (text) => promptShape(text), (n) => `${unit.repeat(n / unit.length)}!`, 25000);
  }
});

// ------------------------------------------------------------------ N5, N6: the scans outside the reading deadline

/**
 * Every pure scan of model- or repository-controlled text a hook runs outside the reading deadline (the list in
 * docs/REFERENCE.md), each with the shapes that made it, or a scan like it, backtrack.
 */
const TEXT_SCANS = {
  'carriesRequest (dispatch prompt)': [(text) => carriesRequest(text, '/r.md'), ['drawer_', '-drawer_', 'drawer_a_', '_']],
  'promptShape (prompt, request file)': [(text) => promptShape(text), ['a-', 'a.', "'", 'add ', 'sign', 'a new ', '1.', 'test ']],
  'namedFiles': [namedFiles, ['a-', 'a.', 'a/', '_', '.']],
  'namesInterface': [namesInterface, ['add ', 'add a ', ' \n', 'function ']],
  'topicKey (request, prompt)': [(text) => topicKey({ requestText: text }, { key: 'k'.repeat(64) }), ['test ', 'sign in ', 'Ab']],
  'surfacesIn (request, prompt)': [surfacesIn, [' ', 'safari', 'a']],
  'matchesSafetyNet (prompt)': [(text) => matchesSafetyNet(text, SIGNALS_REGISTRY.complaint_patterns ?? []), ['still ', 'tot ', ' ']],
  'inferComplexity (request file)': [inferComplexity, ['`', 'def ', 'at ', '```\n']],
  'requestNamesRisk (request file)': [gate.requestNamesRisk, ['Ab', 'a new ', 'sign in ', 'a_']],
  'collectRequest (prompt)': [(text) => collectRequest([], text), [' ', '/']],
  'profileFromPrompt (prompt)': [profileFromPrompt, [' ', 'a ']],
  'flat, promptText, briefFirstLine (dispatch prompt)': [(text) => [flat(text), promptText({ prompt: text }), briefFirstLine(text)], [' ', '\n']],
  'shellCommands (pointed paths of a call outside a project)': [(text) => gate.shellCommands(text.slice(0, 20000)), ['x ', '(', '$(', '"\'']],
};

test('N5, N6: every text scan outside the reading deadline grows linearly with its input', () => {
  for (const [name, [scan, units]] of Object.entries(TEXT_SCANS)) {
    for (const unit of units) {
      for (const head of ['', 'add ', 'drawer_', 'sign']) assertLinear(`${name} '${head}' + '${unit}'`, scan, (n) => `${head}${unit.repeat(Math.ceil(n / unit.length))}x!`, 25000);
    }
  }
});

/** The same for a scan of a repository file: the file written at n and at 4n characters. */
async function assertLinearFile(t, name, file, shape, scan, n = 50000) {
  // As assertLinear: the input (read 8 times) and 8 times it, timed in turn, the best of each over up to five tries.
  const sizes = [n / 2, 4 * n];
  const roots = [];
  for (const size of sizes) {
    const root = await mkdtemp(join(tmpdir(), 'g9f5-file-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    await mkdir(join(root, '.codex'), { recursive: true });
    await writeFile(join(root, file), shape(size));
    await scan(root);
    roots.push(root);
  }
  const once = async (root) => {
    const started = process.cpuUsage();
    await scan(root);
    return cpuMs(started);
  };
  let small = Infinity;
  let large = Infinity;
  const eightTimes = async (root) => {
    let total = 0;
    for (let read = 0; read < 8; read += 1) total += await once(root);
    return total / 8;
  };
  for (let attempt = 0; attempt < 5; attempt += 1) {
    for (let round = 0; round < 3; round += 1) {
      small = Math.min(small, await eightTimes(roots[0]));
      large = Math.min(large, await once(roots[1]));
    }
    small = Math.max(small, 0.05);
    if (large / small < 24 || large < 25) return;
  }
  assert.fail(`${name}: ${small.toFixed(2)} ms at ${sizes[0]}, ${large.toFixed(2)} ms at ${sizes[1]} (×${(large / small).toFixed(1)})`);
}

test('N5, N6: the repository files a hook reads outside the deadline are read in time linear in their size', async (t) => {
  const engagement = (root) => gate.projectEngagement(root, { env: {}, home: '/nonexistent' });
  const skips = (root) => readSkips(root, { env: {}, stateRoot: root });
  for (const [name, file, shape, scan] of [
    ['opt-out line, spaces after it', 'AGENTS.md', (n) => `orchestrate-core: off${' '.repeat(n)}x\n`, engagement],
    ['opt-out line, blank lines', 'CLAUDE.md', (n) => `<!--${' \n'.repeat(n / 2)}x`, engagement],
    ['skip line, spaces after it', 'AGENTS.md', (n) => `orchestrate-core: skip a${' '.repeat(n)}x\n`, skips],
    ['skip line, tabs and spaces', 'AGENTS.md', (n) => `orchestrate-core: skip a${' \t'.repeat(n / 2)}x\n`, skips],
    ['JSON with comments, escaped quotes', '.mcp.json', (n) => `{"a": "${'\\"'.repeat(n / 2)}`, projectTools],
    ['JSON with comments, open comments', '.mcp.json', (n) => `x${'/*'.repeat(n / 2)}`, projectTools],
    ['Codex config, blank lines', '.codex/config.toml', (n) => `${'\n'.repeat(n)}x`, projectTools],
    ['Codex config, open quotes', '.codex/config.toml', (n) => '[mcp_servers."'.repeat(n / 14), projectTools],
    ['manifests (64 KiB cap)', 'requirements.txt', (n) => 'pytest'.repeat(n / 6), (root) => discoverProject({ root })],
  ]) await assertLinearFile(t, name, file, shape, scan);
});

test('N5: the rewritten repository-file readers find what they found', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'g9f5-same-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const engaged = async (text) => { await writeFile(join(root, 'AGENTS.md'), text); return gate.projectEngagement(root, { env: {}, home: '/nonexistent' }); };
  for (const text of ['orchestrate-core: off', '- orchestrate-core: off  ', '<!-- orchestrate-core: off -->', '> orchestrate-core:off\r\n', '# x\n\n  orchestrate-core: off\t\nmore', '<!--\norchestrate-core: off\n-->']) {
    assert.equal((await engaged(text)).state, 'opted_out', JSON.stringify(text));
  }
  for (const text of ['say orchestrate-core: off here', 'orchestrate-core: off now', '```\norchestrate-core: off\n```']) assert.notEqual((await engaged(text)).state, 'opted_out', JSON.stringify(text));
  await rm(join(root, 'AGENTS.md'));
  const skipped = async (text) => { await writeFile(join(root, 'CLAUDE.md'), text); return (await readSkips(root, { env: {}, stateRoot: root })).map((entry) => entry.tool); };
  assert.deepEqual(await skipped('orchestrate-core: skip serena, exa-search'), ['serena', 'exa-search']);
  assert.deepEqual(await skipped('<!-- orchestrate-core: skip review -->'), ['review']);
  assert.deepEqual(await skipped('- orchestrate-core: skip tdd  \t'), ['tdd']);
  assert.deepEqual(await skipped('orchestrate-core: skip a -->b'), []);
  await writeFile(join(root, '.mcp.json'), '// c\n{"mcpServers": {"one": {}, /* x */ "two": {"a": "q\\"//"},}}');
  await mkdir(join(root, '.codex'), { recursive: true });
  await writeFile(join(root, '.codex', 'config.toml'), '\n  [mcp_servers."three"]\n[mcp_servers.four]\n');
  assert.deepEqual((await projectTools(root)).mcps.sort(), ['four', 'one', 'three', 'two']);
  await writeFile(join(root, '.mcp.json'), '{"mcpServers": {"one": {}}} /* open');
  await writeFile(join(root, '.codex', 'config.toml'), '');
  assert.deepEqual((await projectTools(root)).mcps, [], 'an unclosed comment leaves the file unread, as before');
});

test('N6: hostile inputs up to the caps get the strict answer through bin/gate.mjs, in under 2 s of CPU', async (t) => {
  // A dispatch prompt that made the drawer scan backtrack (28.8 s before the round).
  const r = await implemented(t);
  const drawer = await answered(r, { hook_event_name: 'PreToolUse', tool_name: 'Agent', tool_use_id: 'drawer1', tool_input: { subagent_type: FIXER, prompt: `Do the work. drawer_${'_'.repeat(100000)}!` } }, 'drawer');
  assert.match(denied(drawer.output) ?? '', /./, 'the start is refused as without the hostile text');
  // A request file of 20 KB of `a-` (the proposal a confirmation carries), read by promptShape at every dispatch.
  const p = await rig(t, { request: null });
  await p.send('UserPromptSubmit', { prompt: 'Look at the parser and propose a plan for the strict flag.' });
  await p.tool('Skill', { skill: 'orchestrate-core' });
  await p.shell('llm-orchestrator run start --trivial --type QUESTION');
  await p.shell('llm-orchestrator run close');
  await p.send('Stop', { last_assistant_message: `Plan: ${'a-'.repeat(9500)}` });
  // An English confirmation the model classified as `confirm`: the orchestrator has no confirmation words of another language.
  await p.send('UserPromptSubmit', { prompt: 'yes, continue' });
  // The model classifies the confirmation (`signal --prompt-kind confirm`): only then the proposal is carried.
  await gate.applyPromptKind(p.root, { session: p.session, kind: 'confirm', env: p.env, home: p.home });
  await p.tool('Skill', { skill: 'orchestrate-core' });
  assert.equal(denied(await p.shell('llm-orchestrator run start --type FEATURE --shards 3')), null);
  assert.match(await readFile(requestPath(p.root, p.session), 'utf8'), /Plan: a-a-/);
  const shaped = await answered(p, { hook_event_name: 'PreToolUse', tool_name: 'Agent', tool_use_id: 'shape1', tool_input: { subagent_type: FIXER, prompt: 'Do the work.' } }, 'request of a-');
  assert.match(denied(shaped.output) ?? '', /./, 'the unrouted writer is refused');
  // A prompt at the request cap, of the shapes above.
  await answered(p, { hook_event_name: 'UserPromptSubmit', prompt: `add ${' '.repeat(50000)}${"'".repeat(50000)}x ${'a-'.repeat(50000)}` }, 'prompt');
  // A repository whose instruction files make the opt-out and skip lines backtrack: still steered, nothing skipped.
  const s = await implemented(t);
  await writeFile(join(s.root, 'AGENTS.md'), `orchestrate-core: off${' '.repeat(400000)}x\norchestrate-core: skip review${' '.repeat(400000)}x\n`);
  await writeFile(join(s.root, 'CLAUDE.md'), `<!--${' \n'.repeat(100000)}x`);
  const edit = await answered(s, { hook_event_name: 'PreToolUse', tool_name: 'Edit', tool_use_id: 'files1', tool_input: { file_path: join(s.root, 'src/b.js'), old_string: 'a', new_string: 'b' } }, 'instruction files');
  assert.match(denied(edit.output) ?? '', /./, 'the main thread\'s change is refused');
});

// ------------------------------------------------------------------ N7
/** What docs/REFERENCE.md must say about the deadline and the check, and the claim it may no longer make. */
function referenceStates(text) {
  const reference = text.replace(/\s+/g, ' ');
  const missing = [
    'known to run it', '`bash -n -c`', '`bash -c -o noexec`', '`unsetopt exec`', 'behind `builtin` or `command`', 'more than one source',
    '`00<<<`', '`<<<\'…\' bash`', 'Outside the deadline', 'linear in its size', 'none can end it',
  ].filter((phrase) => !reference.includes(phrase));
  // The old wording put every scan of a prompt under the deadline; the scans after the reading are not.
  if (/a message, a prompt\) is read within 500 ms in all/.test(reference)) missing.push('(the old deadline claim is still there)');
  return missing;
}

test('N7: the reference says what is true of the deadline and of the check a child shell earns', async () => {
  assert.deepEqual(referenceStates(await readFile(join(REPO, 'docs', 'REFERENCE.md'), 'utf8')), []);
});
