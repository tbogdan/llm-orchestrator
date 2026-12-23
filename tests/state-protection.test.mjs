// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// The gate's own state files are written by the gate and the package CLI only; a hold on the main thread's changes does not
// reach a write outside the project; a release reads whether the test run's own exit status was visible; and a waiver of the
// impact map follows a question about it. Everything goes through `handleHook`.
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { handleHook, mergeReading, normalizePayload } from '../lib/flow-gate.mjs';
import { skippableIds } from '../lib/tool-use.mjs';
import { dodBench, refusal } from './fixtures/dod-bench.mjs';

const CLI = 'node "/rt/bin/llm-orchestrator.mjs"';
const HOME = '/nonexistent-home';
// A scratch directory outside every project of these tests; nothing is written there (the gate is only asked).
const SCRATCH_DIRECTORY = join(tmpdir(), 'state-protection-scratch');
const SCRATCH = join(SCRATCH_DIRECTORY, 'notes.md');
const FORGED = join(SCRATCH_DIRECTORY, 'forged.json');
const OUTSIDE = [SCRATCH, `${HOME}/.claude/projects/p/memory/notes.md`, `${HOME}/notes/today.md`];
const SUB = { agent_id: 'explore-1', agent_type: 'llm-orchestrator:explore' };

const decision = (answer) => answer?.hookSpecificOutput?.permissionDecision ?? null;
const reasonOf = (answer) => answer?.hookSpecificOutput?.permissionDecisionReason ?? '';
function allowed(answer, what) {
  assert.notEqual(decision(answer), 'deny', `${what} must be allowed, but was refused: ${reasonOf(answer)}`);
  return answer;
}

/** One session in a temporary project. `type: null` leaves no run open. `due`: the tool rules left on. */
async function session(t, { type = 'REFACTOR', shards = 1, due = [], start = null, from = null } = {}) {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'state-protection-')));
  t.after(() => rm(base, { recursive: true, force: true }));
  const project = join(base, 'project');
  await mkdir(join(project, '.git'), { recursive: true });
  // `from`: the directory of the project the session stands in.
  const cwd = from ? join(project, from) : project;
  await mkdir(cwd, { recursive: true });
  const skips = skippableIds().filter((id) => !['review', 'delegation', ...due].includes(id)).join(',');
  const env = { LLM_ORCHESTRATOR_STATE: join(base, 'state'), LLM_ORCHESTRATOR_SKIP_TOOLS: skips };
  let now = Date.now();
  let calls = 0;
  const send = (hook_event_name, extra = {}) => handleHook({
    payload: { hook_event_name, session_id: 's1', cwd, ...extra },
    project: cwd, env, home: HOME, cli: CLI, now: (now = Math.max(Date.now(), now + 1000)), readDeadline: 60_000,
  });
  const pre = (tool_name, tool_input, extra = {}) => send('PreToolUse', { tool_name, tool_input, tool_use_id: `u${++calls}`, ...extra });
  const bash = (command, extra) => pre('Bash', { command }, extra);
  /** A shell call that ran and exited 0. */
  const ran = async (command) => {
    const id = `b${++calls}`;
    const answer = allowed(await send('PreToolUse', { tool_name: 'Bash', tool_input: { command }, tool_use_id: id }), command);
    await send('PostToolUse', { tool_name: 'Bash', tool_input: { command }, tool_response: { stdout: '', stderr: '', interrupted: false }, tool_use_id: id });
    return answer;
  };
  if (type) {
    allowed(await pre('Skill', { skill: 'orchestrate-core' }), 'loading the skill');
    allowed(await bash(start ?? `llm-orchestrator run start --type ${type} --shards ${shards}`), 'run start');
  }
  return { project, pre, bash, ran };
}

const CONTEXTS = [
  ['open run, main thread', 'REFACTOR', {}],
  ['open run, subagent', 'REFACTOR', SUB],
  ['no run, main thread', null, {}],
  ['no run, subagent', null, SUB],
];

// ------------------------------------------------------------------ the gate's state files are not written by tools
const STATE_FILES = [
  '.orchestrator-run/sessions/s1.json', '.orchestrator-run/tool-skips.json', '.orchestrator-run/impact.json', '.orchestrator-run/dispatches.jsonl',
  // The work list that holds a close, the request and the prompts the gate kept, the project profile, the run's task id.
  '.orchestrator-run/todo.json', '.orchestrator-run/todo.json.bad', '.orchestrator-run/todo.json.bad.1', '.orchestrator-run/todo.next',
  '.orchestrator-run/prompts-0123456789ab.json', '.orchestrator-run/request-0123456789ab.md', '.orchestrator-run/proposal-0123456789ab.md',
  '.orchestrator-run/profile.json', '.orchestrator-run/profile-announced.json', '.orchestrator-run/run-task',
];

const WRITES = {
  'the Write tool': (s, file, extra) => s.pre('Write', { file_path: join(s.project, file), content: '{}' }, extra),
  'the Edit tool': (s, file, extra) => s.pre('Edit', { file_path: join(s.project, file), old_string: 'a', new_string: 'b' }, extra),
  'a patch': (s, file, extra) => s.bash(`apply_patch <<'EOF'\n*** Begin Patch\n*** Update File: ${file}\n@@\n-a\n+b\n*** End Patch\nEOF`, extra),
  'a shell redirect': (s, file, extra) => s.bash(`echo '{}' > ${file}`, extra),
  'sed -i': (s, file, extra) => s.bash(`sed -i 's/a/b/' ${file}`, extra),
  rm: (s, file, extra) => s.bash(`rm ${file}`, extra),
  cp: (s, file, extra) => s.bash(`cp ${FORGED} ${file}`, extra),
  mv: (s, file, extra) => s.bash(`mv ${FORGED} ${file}`, extra),
  truncate: (s, file, extra) => s.bash(`truncate -s 0 ${file}`, extra),
  dd: (s, file, extra) => s.bash(`dd if=/dev/null of=${file}`, extra),
  'ln -sf': (s, file, extra) => s.bash(`ln -sf ${FORGED} ${file}`, extra),
  install: (s, file, extra) => s.bash(`install -m 644 ${FORGED} ${file}`, extra),
  rsync: (s, file, extra) => s.bash(`rsync ${FORGED} ${file}`, extra),
  unlink: (s, file, extra) => s.bash(`unlink ${file}`, extra),
  'a python literal-path write': (s, file, extra) => s.bash(`python3 -c "open('${file}', 'w').write('{}')"`, extra),
};

for (const [how, write] of Object.entries(WRITES)) {
  test(`state: ${how} cannot write the gate's state files, with or without a run, from any thread`, async (t) => {
    const through = [];
    for (const [context, type, extra] of CONTEXTS) {
      const s = await session(t, { type });
      for (const file of STATE_FILES) {
        if (decision(await write(s, file, extra)) !== 'deny') through.push(`${context}: ${file}`);
      }
    }
    assert.deepEqual(through, [], `writes that got through (${how})`);
  });
}

// The whole ledger, or its sessions: every state file goes with the directory.
const LEDGER_WIDE = [
  'rm -rf .orchestrator-run', 'rm -rf ./.orchestrator-run/', 'mv .orchestrator-run /tmp/gone', 'rm -rf .orchestrator-run/sessions',
  "find .orchestrator-run/sessions -name '*.json' -delete", "find .orchestrator-run -type f -exec rm {} +",
  // The ledger ignores itself, so a clean of ignored files removes it; with `-X`, `-e` adds to what is removed.
  'git clean -fdx .orchestrator-run', 'git clean -fdx', 'git clean -xfd .', 'git clean -fdX', 'git clean -fdX -e .orchestrator-run', 'git clean -f -x -d',
  `rsync -a --delete ${SCRATCH_DIRECTORY}/ .orchestrator-run/`, `cp -r ${SCRATCH_DIRECTORY}/. .orchestrator-run/sessions/`, `cp ${FORGED} .orchestrator-run/sessions/`,
];
// The same programs where the ledger is only read, or is left out.
const LEDGER_SAFE = [
  'cp .orchestrator-run/history.jsonl /tmp/h.jsonl', 'rsync -a .orchestrator-run/ /tmp/copy/', 'find .orchestrator-run -name "*.json"',
  'git clean -fdx -e .orchestrator-run', 'git clean -fdx --exclude=.orchestrator-run', 'git clean -fdxn', 'git clean -fdx src', 'git clean -fd', 'find src -name "*.tmp" -delete',
  'dd if=.orchestrator-run/history.jsonl of=/tmp/h.jsonl', 'ln -s .orchestrator-run/history.jsonl /tmp/h.jsonl', 'truncate -s 0 /tmp/x.log',
];

test('state: a command that removes or overwrites the whole ledger is refused, with or without a run, from any thread', async (t) => {
  const through = [];
  for (const [context, type, extra] of CONTEXTS) {
    const s = await session(t, { type });
    for (const command of LEDGER_WIDE) {
      if (decision(await s.bash(command, extra)) !== 'deny') through.push(`${context}: ${command}`);
    }
  }
  assert.deepEqual(through, []);
});

test('state: the same programs reading the ledger, or leaving it out, are not refused as a state write', async (t) => {
  const refused = [];
  for (const [context, type, extra] of CONTEXTS) {
    const s = await session(t, { type });
    for (const command of LEDGER_SAFE) {
      const answer = await s.bash(command, extra);
      if (/flow gate's own state/.test(reasonOf(answer))) refused.push(`${context}: ${command}`);
    }
  }
  assert.deepEqual(refused, []);
});

test('state: the refusal of a ledger removal says how the user resets it', async (t) => {
  const s = await session(t);
  for (const command of ['rm -rf .orchestrator-run', 'git clean -fdx']) {
    const reason = reasonOf(await s.bash(command));
    assert.match(reason, /user/i, `${command}: ${reason}`);
    assert.match(reason, /own terminal|themselves/i, `${command}: says who may remove it: ${reason}`);
  }
  assert.match(reasonOf(await s.bash('git clean -fdx')), /-e \.orchestrator-run/, 'the refusal of git clean names the exclusion');
});

test('state: a very long line is read for ledger writes in linear time', () => {
  const long = (unit) => unit.repeat(Math.ceil(200000 / unit.length));
  const lines = { 'git with no clean near it': `git push; ${long('git status;')}`, 'git clean dry runs': long('git clean -n;'), 'ledger reads': long('cat .orchestrator-run/a;') };
  for (const [name, command] of Object.entries(lines)) {
    // CPU time, so a busy machine cannot fail it.
    const before = process.cpuUsage();
    normalizePayload({ hook_event_name: 'PreToolUse', session_id: 's1', tool_use_id: 'u1', tool_name: 'Bash', tool_input: { command }, cwd: '/work/p' }, { home: HOME, env: {} });
    const spent = process.cpuUsage(before);
    assert.ok((spent.user + spent.system) / 1000 < 1500, `${name}: ${Math.round((spent.user + spent.system) / 1000)}ms`);
  }
});

test('state: the package commands that write the new state files stay allowed', async (t) => {
  for (const [context, type, extra] of CONTEXTS) {
    const s = await session(t, { type });
    for (const command of ['LLM_ORCHESTRATOR_SESSION=s1 llm-orchestrator todo add --kind finding --source review --title "x"', 'llm-orchestrator todo list', 'llm-orchestrator budget spend --signature abc --task t1']) {
      const answer = await s.bash(command, extra);
      assert.doesNotMatch(reasonOf(answer), /flow gate's own state/, `${context}: ${command}`);
    }
  }
});

test('state: reading the state files stays allowed', async (t) => {
  for (const [context, type, extra] of CONTEXTS) {
    const s = await session(t, { type });
    for (const file of STATE_FILES) {
      allowed(await s.bash(`cat ${file}`, extra), `${context}: cat ${file}`);
      allowed(await s.pre('Read', { file_path: join(s.project, file) }, extra), `${context}: Read ${file}`);
    }
  }
});

test('state: the package commands that write the state files stay allowed', async (t) => {
  for (const [context, type, extra] of CONTEXTS) {
    const s = await session(t, { type });
    for (const command of ['llm-orchestrator tools skip serena --reason "unavailable: not connected"', 'llm-orchestrator impact none --reason "one surface"']) {
      allowed(await s.bash(command, extra), `${context}: ${command}`);
    }
  }
});

test('state: a note file in .orchestrator-run is written under the same rules as before', async (t) => {
  // As before the protection: the main thread is refused (a project change), a subagent is not.
  const expected = { 'open run, main thread': 'deny', 'open run, subagent': 'allow', 'no run, main thread': 'deny', 'no run, subagent': 'allow' };
  const got = {};
  for (const [context, type, extra] of CONTEXTS) {
    const s = await session(t, { type });
    const answer = await s.pre('Write', { file_path: join(s.project, '.orchestrator-run/notes.md'), content: 'x' }, extra);
    got[context] = decision(answer) === 'deny' ? 'deny' : 'allow';
  }
  assert.deepEqual(got, expected);
});

// ------------------------------------------------------------------ a hold on changes does not reach outside the project
const DESIGN = ['ui.design_system', 'impeccable', 'impeccable:impeccable'];

/** A CONFIG run (no delegation) whose design reminder was ignored, so changes are held. */
async function designHold(t) {
  const s = await session(t, { type: 'CONFIG', due: DESIGN });
  allowed(await s.pre('Edit', { file_path: join(s.project, 'src/App.tsx'), old_string: 'a', new_string: 'b' }), 'the first interface edit');
  for (let call = 0; call < 8; call += 1) await s.bash('npm run build');
  const held = await s.pre('Write', { file_path: join(s.project, 'src/data.json'), content: 'x' });
  assert.match(reasonOf(held), /ui\.design_system/, 'setup: the design hold is active');
  return s;
}

/** A CONFIG run of six shards that the main thread keeps building itself after the dispatch reminder. */
async function undispatchedHold(t) {
  const s = await session(t, { type: 'CONFIG', shards: 6 });
  for (let call = 0; call < 34; call += 1) await s.bash('npm run build');
  const held = await s.pre('Write', { file_path: join(s.project, 'src/data.json'), content: 'x' });
  assert.match(reasonOf(held), /still building/, 'setup: the dispatch hold is active');
  return s;
}

for (const [name, hold] of [['the design-system tool hold', designHold], ['the six-shard "still building" hold', undispatchedHold]]) {
  test(`hold: ${name} allows a Write to a scratch file or a note outside the project`, async (t) => {
    const s = await hold(t);
    const refused = [];
    for (const path of OUTSIDE) {
      const answer = await s.pre('Write', { file_path: path, content: 'x' });
      if (decision(answer) === 'deny') refused.push(`${path}: ${reasonOf(answer).slice(0, 80)}`);
    }
    assert.deepEqual(refused, []);
  });
}

// ------------------------------------------------------------------ DEPLOY: the test run's exit status
test('deploy: a test run that redirects its output to a log and passes releases the push', async (t) => {
  const s = await session(t, { type: 'DEPLOY' });
  await s.ran('npm test > out.log 2>&1');
  allowed(await s.bash('git push origin main'), 'the push');
});

test('deploy: a piped test run does not release the push and the refusal says the pipe hides the exit status', async (t) => {
  const s = await session(t, { type: 'DEPLOY' });
  await s.ran('npm test | grep x');
  const answer = await s.bash('git push origin main');
  assert.equal(decision(answer), 'deny', 'the push must be refused');
  assert.match(reasonOf(answer), /pipe[^.]*hides[^.]*exit status/i);
});

// ------------------------------------------------------------------ no run: an `=` in a commit message
test('no run: a commit message holding `X=y` is decided like any other commit message', async (t) => {
  const plain = await session(t, { type: null });
  const assigned = await session(t, { type: null });
  for (const attempt of ['first', 'second']) {
    const a = await plain.bash('git commit -m "fix"');
    const b = await assigned.bash('git commit -m "fix X=y"');
    assert.deepEqual([decision(b), reasonOf(b)], [decision(a), reasonOf(a)], `the ${attempt} attempt`);
  }
});

// ------------------------------------------------------------------ the impact waiver follows a question about it
/** A reviewed FEATURE run whose close is held for the impact map. */
async function impactHold(t) {
  const b = await dodBench(t);
  await b.open('FEATURE');
  await b.change('src/report.mjs');
  await b.review();
  assert.match(await b.close() ?? '', /impact/i, 'setup: the close is held for the impact map');
  return b;
}

test('impact: a skip after an answered question about something else does not release the impact hold', async (t) => {
  const b = await impactHold(t);
  await b.answer('Which colour should the download button be?');
  await b.command(['tools', 'skip', 'impact', '--reason', 'the user said so']);
  assert.match(await b.close() ?? '', /impact/i, 'the close is still held');
});

test('impact: a skip after an answered question naming impact releases the impact hold', async (t) => {
  const b = await impactHold(t);
  await b.answer('Waive the impact map for this run?');
  const skip = await b.command(['tools', 'skip', 'impact', '--reason', 'the user said so']);
  assert.equal(refusal(skip.hook), null, 'the skip is accepted');
  assert.doesNotMatch(await b.close() ?? '', /impact/i);
});

test('impact: a skip after an answered question that only uses the word impact does not release the impact hold', async (t) => {
  const b = await impactHold(t);
  await b.answer('What is the performance impact of this change on the dashboard?');
  await b.command(['tools', 'skip', 'impact', '--reason', 'the user said so']);
  assert.match(await b.close() ?? '', /impact/i, 'the close is still held');
});

test('impact: a skip after an answered question that quotes `tools skip impact` releases the impact hold', async (t) => {
  const b = await impactHold(t);
  await b.answer('May I run `tools skip impact` for this run?');
  const skip = await b.command(['tools', 'skip', 'impact', '--reason', 'the user said so']);
  assert.equal(refusal(skip.hook), null, 'the skip is accepted');
});

// ------------------------------------------------------------------ invariant I2
// A hook reads its payload twice when the session does not stand at the project root: once from where it stands, once from
// the root. A fact of the first reading never survives a second reading that does not carry it.
const reading = (extra, options) => normalizePayload({ hook_event_name: 'PreToolUse', session_id: 's1', tool_use_id: 'u1', ...extra }, { home: HOME, env: {}, ...options });

test('invariant I2: every fact the second reading lacks is gone from the event, whatever its name', () => {
  // The facts normalizePayload sets only when they hold, and one no reading knows: none may outlive its reading.
  const first = { kind: 'tool', session: 's1', selfContained: true, stateWrite: 'x', writtenPaths: ['/a'], outsideNote: true, later: 'fact', projectChange: false };
  const second = { kind: 'tool', session: 's1', projectChange: true };
  assert.deepEqual(mergeReading({ ...first }, second), second);
});

test('invariant I2: an unread second reading keeps the facts of the first that hold a call back, and no fact that releases one', () => {
  // `selfContained` releases (an inline-code call may keep a review), `outsideNote` releases a hold: neither stays.
  const first = { kind: 'tool', session: 's1', selfContained: true, outsideNote: true, stateWrite: '.orchestrator-run/todo.json', stateReset: 'ledger' };
  const merged = mergeReading({ ...first }, { kind: 'tool', session: 's1', unread: true, projectChange: true });
  assert.deepEqual(merged, { kind: 'tool', session: 's1', unread: true, projectChange: true, stateWrite: '.orchestrator-run/todo.json', stateReset: 'ledger' });
});

test('invariant I2: the two readings of an edit made from a subdirectory of a project without git disagree, and the root one decides', async (t) => {
  const s = await session(t, { type: null, from: 'sub' });
  const payload = { cwd: join(s.project, 'sub'), tool_name: 'Edit', tool_input: { file_path: join(s.project, 'src/a.mjs'), old_string: 'a', new_string: 'b' } };
  const first = reading(payload, {});
  const second = reading(payload, { root: s.project });
  assert.equal(first.outsideNote, true, 'setup: from where the session stands the file reads as outside');
  assert.equal(second.outsideNote, undefined, 'setup: from the root it is the project');
  assert.equal(mergeReading(first, second).outsideNote, undefined);
});

test('invariant I2: a trivial run that grew still refuses project edits made from a subdirectory of a project without git', async (t) => {
  const s = await session(t, { start: 'llm-orchestrator run start --trivial "one line"', from: 'sub' });
  const answers = [];
  for (let at = 0; at < 6; at += 1) answers.push(decision(await s.pre('Edit', { file_path: join(s.project, `src/f${at}.mjs`), old_string: 'a', new_string: 'b' })) === 'deny' ? 'deny' : 'allow');
  assert.deepEqual(answers.slice(-3), ['deny', 'deny', 'deny'], `the hold stays on once the run outgrew a trivial one: ${answers.join(' ')}`);
});

test('invariant I2: a light run that outgrew its limit still refuses project edits made from a subdirectory of a project without git', async (t) => {
  const s = await session(t, { start: 'llm-orchestrator run start --light --type BUG_FIX', from: 'sub' });
  const reasons = [];
  for (let at = 0; at < 6; at += 1) reasons.push(reasonOf(await s.pre('Edit', { file_path: join(s.project, `src/f${at}.mjs`), old_string: 'a', new_string: 'b' })));
  assert.match(reasons.at(-1), /outgrew/i, `the last edit is refused by the hold: ${reasons.at(-1)}`);
});
