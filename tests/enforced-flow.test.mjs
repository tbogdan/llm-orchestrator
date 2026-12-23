// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// Enforced flow: in a typed FEATURE, BUG_FIX or REFACTOR run the main thread delegates its
// changes, `run close` waits for a reviewer started after the last change, and only the user
// can waive either. Everything goes through `handleHook`, the way a harness hook calls the gate.
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { nativeCommands } from '../adapters/commands.mjs';
import { applyPromptKind, handleHook, shellCommands } from '../lib/flow-gate.mjs';
import { skippableIds } from '../lib/tool-use.mjs';
import { validate } from './schema-validator.mjs';

const CLI_FILE = fileURLToPath(new URL('../bin/llm-orchestrator.mjs', import.meta.url));
const T0 = Date.parse('2026-12-02T10:00:00Z');
// The runnable spelling the hook is given; refusals must hand it back.
const CLI = 'node "/rt/bin/llm-orchestrator.mjs"';
// What each harness's question tool is called with, and what its post-tool event carries once the user answered.
const QUESTION = 'Waive this check?';
const claudeInput = { questions: [{ question: QUESTION, header: 'Waive', options: [{ label: 'Yes', description: 'waive' }, { label: 'No', description: 'keep' }], multiSelect: false }] };
const plainInput = { questions: [{ question: QUESTION, header: 'Waive', options: [{ label: 'Yes', description: 'waive' }] }] };
const ASKED = {
  AskUserQuestion: [claudeInput, { ...claudeInput, answers: { [QUESTION]: 'Yes' } }],
  request_user_input: [{ questions: [{ id: 'waive', header: 'Waive', question: QUESTION }] }, JSON.stringify({ answers: { waive: { answers: ['Yes'] } } })],
  question: [plainInput, { answers: [['Yes']] }],
};
// A home that is not the temp project and not a temp directory: writes there are outside the project.
const HOME = '/nonexistent-home';
const SCRATCHPAD = '/private/tmp/claude-501/x/scratchpad';

const REVIEWED = { FEATURE: 'implementation', BUG_FIX: 'fix', REFACTOR: 'mechanical_steps' };
const OTHER_TYPES = ['CONFIG', 'INCIDENT', 'INVESTIGATION', 'DEPLOY', 'REVIEW', 'RESEARCH'];

// Every tool reminder is skipped, so delegation and review are the only things left to enforce.
const TOOL_SKIPS = skippableIds().filter((id) => id !== 'review' && id !== 'delegation').join(',');

/** The outer environment without anything that would change what the gate or the CLI decides. */
const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('LLM_ORCHESTRATOR_')));

/** One session in its own repository. `open: null` leaves the run unopened. */
async function session(t, { open = 'FEATURE', start = null, env = {}, harness } = {}) {
  const base = await mkdtemp(join(tmpdir(), 'enforced-flow-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const project = join(base, 'project');
  const state = join(base, 'state');
  await mkdir(join(project, '.git'), { recursive: true });
  const hookEnv = { LLM_ORCHESTRATOR_SKIP_TOOLS: TOOL_SKIPS, LLM_ORCHESTRATOR_STATE: state, ...env };
  let now = T0;
  let agents = 0;
  let questions = 0;

  const send = (hook_event_name, extra = {}) => handleHook({
    payload: { hook_event_name, session_id: 's1', cwd: project, ...(harness ? { harness } : {}), ...extra },
    project, env: hookEnv, home: HOME, cli: CLI, now: (now += 1000),
    // A generous reading deadline for this harness only: on a loaded machine (load average 20-48) the production deadline
    // expired and a memory or config write was read as unread (fail-closed, correct in production), which made two tests
    // here flaky. No environment variable or payload field can raise it (tests/group9-fix4.test.mjs L1); only this
    // programmatic option does, and only once handleHook stops clamping it to READ_DEADLINE_MS (1.12.23 C1).
    readDeadline: 60_000,
  });
  const pre = (tool_name, tool_input, extra = {}) => send('PreToolUse', { tool_name, tool_input, ...extra });
  // OpenCode and Kilo name their tools in lower case.
  const lower = harness === 'opencode' || harness === 'kilo';
  const bash = (command, extra) => pre(lower ? 'bash' : 'Bash', { command }, extra);
  const edit = (path, extra) => (lower
    ? pre('edit', { filePath: path, oldString: 'a', newString: 'b' }, extra)
    : pre('Edit', { file_path: path, old_string: 'a', new_string: 'b' }, extra));
  // OpenCode and Kilo report a child session by its id alone: no `agent_type`, at its start or on its calls
  // (adapters/hooks.mjs `created` and `owner`).
  const implementer = lower ? { agent_id: 'impl-1' } : { agent_id: 'impl-1', agent_type: 'llm-orchestrator:backend-fixer' };
  const reviewerAgent = () => ({ agent_id: `review-${(agents += 1)}`, agent_type: 'llm-orchestrator:code-reviewer' });
  const inside = join(project, 'src', 'a.mjs');

  const api = {
    project, state, inside, send, pre, bash, edit, implementer, hookEnv, home: HOME,
    close: () => bash('llm-orchestrator run close'),
    /** A change the delegation rule has nothing to say about: a subagent's edit. */
    async implement() {
      allowed(await edit(inside, implementer), 'a subagent edit');
    },
    /** A routed reviewer subagent, as a harness reports it. Returns the fields its own calls carry. */
    async review(type = open ?? 'FEATURE') {
      const agent = reviewerAgent();
      allowed(await bash(`llm-orchestrator dispatch --task-type ${type} --area none --phase review --role code-reviewer`), 'dispatch');
      allowed(await pre(lower ? 'task' : 'Agent', { subagent_type: agent.agent_type, prompt: 'x' }), 'the reviewer start');
      const reported = lower ? { agent_id: agent.agent_id } : agent;
      await send('SubagentStart', reported);
      // The review counts once the reviewer has executed a check.
      allowed(await bash('npm test', reported), 'the reviewer check');
      return reported;
    },
    stop: (last_assistant_message) => send('Stop', { last_assistant_message }),
    /** What the real `tools skip` does once the gate has let the command through. */
    runSkip(id) {
      return spawnSync(process.execPath, [CLI_FILE, 'tools', 'skip', id, '--reason', 'the user said so', '--project', project],
        { encoding: 'utf8', env: { ...cleanEnv(), LLM_ORCHESTRATOR_STATE: state }, cwd: project });
    },
    /** The question tool call as the gate sees it before it runs: nothing answered yet. */
    async question(tool = 'AskUserQuestion', extra = {}) {
      const id = `q-${(questions += 1)}`;
      allowed(await pre(tool, ASKED[tool]?.[0] ?? { questions: [] }, { tool_use_id: id, ...extra }), 'the question');
      return id;
    },
    /** The post-tool event of a question tool, with whatever it returned. */
    async reply(tool, tool_response, extra = {}) {
      assert.equal(await send('PostToolUse', { tool_name: tool, tool_input: ASKED[tool]?.[0] ?? {}, tool_response, ...extra }), null, 'the gate says nothing after a tool');
    },
    /** A question the user answered. */
    async ask(tool = 'AskUserQuestion', extra = {}) {
      const tool_use_id = await api.question(tool, extra);
      await api.reply(tool, ASKED[tool]?.[1] ?? { answers: [['Yes']] }, { tool_use_id, ...extra });
    },
  };

  if (open !== null || start !== null) {
    allowed(await pre(lower ? 'skill' : 'Skill', lower ? { name: 'orchestrate-core' } : { skill: 'orchestrate-core' }), 'loading the skill');
    allowed(await bash(start ?? `llm-orchestrator run start --type ${open} --shards 1`), 'run start');
  }
  return api;
}

const decision = (answer) => answer?.hookSpecificOutput?.permissionDecision ?? null;
const reasonOf = (answer) => answer?.hookSpecificOutput?.permissionDecisionReason ?? '';

function allowed(answer, what) {
  assert.notEqual(decision(answer), 'deny', `${what} must be allowed, but was refused: ${reasonOf(answer)}`);
}

function refused(answer, what, pattern) {
  assert.equal(decision(answer), 'deny', `${what} must be refused`);
  if (pattern) assert.match(reasonOf(answer), pattern, what);
}

const delegationRefused = (answer, what, phase = 'implementation') => refused(answer, what, new RegExp(`--phase ${phase}\\b`));
const closeRefused = (answer, what) => refused(answer, what, /--phase review/);

/**
 * The failing test a FEATURE run owes before its implementer: the tdd dispatch and a test-engineer start.
 * `child` — where the harness reports a child by id alone, its start, so the next call is bound to its own child.
 */
const tddFirst = async (s, { tool = 'Agent', child = null } = {}) => {
  allowed(await s.bash('llm-orchestrator dispatch --task-type FEATURE --area none --phase tdd --role test-engineer'), 'the tdd dispatch');
  allowed(await s.pre(tool, { subagent_type: 'llm-orchestrator:test-engineer', prompt: 'x' }), 'the test-engineer start');
  if (child) await s.send('SubagentStart', { agent_id: child });
};

// ------------------------------------------------------------------ delegation: refused on the main thread
test('delegation: the main thread cannot change a project file with an edit tool in a typed code run', async (t) => {
  for (const type of Object.keys(REVIEWED)) {
    const s = await session(t, { open: type });
    const file = s.inside;
    for (const [name, input] of [
      ['Edit', { file_path: file, old_string: 'a', new_string: 'b' }],
      ['Write', { file_path: file, content: 'x' }],
      ['MultiEdit', { file_path: file, edits: [] }],
      ['NotebookEdit', { notebook_path: join(s.project, 'n.ipynb'), new_source: 'x' }],
      ['mcp__filesystem__write_file', { path: file, content: 'x' }],
      ['mcp__serena__replace_symbol_body', { name_path: 'a', relative_path: 'src/a.mjs', body: 'x' }],
      ['mcp__serena__rename_symbol', { name_path: 'a', relative_path: 'src/a.mjs', new_name: 'b' }],
    ]) {
      delegationRefused(await s.pre(name, input), `${type}: ${name}`, REVIEWED[type]);
    }
  }
});

for (const [type, phase] of Object.entries(REVIEWED)) {
  test(`delegation: the refusal in a ${type} run says to dispatch phase ${phase} and use the printed model`, async (t) => {
    const s = await session(t, { open: type });
    const answer = await s.edit(s.inside);
    refused(answer, 'the main-thread edit');
    const reason = reasonOf(answer);
    assert.ok(reason.includes(`${CLI} dispatch`), reason);
    assert.ok(reason.includes(`--task-type ${type}`), reason);
    assert.match(reason, new RegExp(`--phase ${phase}\\b`));
    assert.match(reason, /\bmodel\b/i);
  });
}

test('delegation: the phases the refusal names are accepted by dispatch', async (t) => {
  const s = await session(t, { open: null });
  for (const [type, phase] of Object.entries(REVIEWED)) {
    const run = spawnSync(process.execPath, [CLI_FILE, 'dispatch', '--task-type', type, '--phase', phase, '--harness', 'claude', '--dry-run', '--project', s.project],
      { encoding: 'utf8', env: { ...cleanEnv(), LLM_ORCHESTRATOR_STATE: s.state }, cwd: s.project });
    assert.equal(run.status, 0, `${type}/${phase}: ${run.stderr}`);
  }
});

test('delegation: shell commands that write project files are refused on the main thread', async (t) => {
  const s = await session(t);
  for (const command of [
    'echo x > src/a.mjs',
    'echo x >> src/a.mjs',
    `echo x > ${s.inside}`,
    `cd ${s.project}/src && echo x > a.mjs`,
    "cat > src/a.mjs <<'EOF'\nx\nEOF",
    'echo x | tee src/a.mjs',
    "sed -i 's/a/b/' src/a.mjs",
    "perl -pi -e 's/a/b/' src/a.mjs",
    'cp /private/tmp/x src/a.mjs',
    'mv src/a.mjs src/b.mjs',
    'rm src/a.mjs',
    "apply_patch <<'EOF'\n*** Begin Patch\n*** Update File: src/a.mjs\n*** End Patch\nEOF",
    'rtk proxy tee src/a.mjs',
    'npm test && echo x > src/a.mjs',
  ]) {
    delegationRefused(await s.bash(command), command);
  }
});

test('delegation: a write in the command that opens the run is refused', async (t) => {
  const s = await session(t, { open: null });
  allowed(await s.pre('Skill', { skill: 'orchestrate-core' }), 'loading the skill');
  delegationRefused(await s.bash('llm-orchestrator run start --type FEATURE --shards 1 && echo x > src/a.mjs'), 'run start && write');
});

const SCRIPT_WRITES = {
  "open(…,'w') in a heredoc": "python - <<'EOF'\nopen('src/a.py','w').write('x')\nEOF",
  'open(…,"a") in python -c': 'python3 -c \'open("src/a.py","a").write("x")\'',
  'write_text in a heredoc': "python3 - <<'PY'\nfrom pathlib import Path\nPath('src/a.py').write_text('x')\nPY",
  'write_bytes in python -c': 'python3 -c "from pathlib import Path; Path(\'src/a.py\').write_bytes(b\'x\')"',
  'writeFileSync in node -e': 'node -e "require(\'fs\').writeFileSync(\'src/a.mjs\', \'x\')"',
  'appendFileSync in a node heredoc': "node <<'EOF'\nrequire('fs').appendFileSync('src/a.mjs', 'x')\nEOF",
  'an interpreter named by path': "/opt/env/bin/python - <<'EOF'\nopen('src/a.py', 'w').write('x')\nEOF",
  'an interpreter behind rtk': "rtk proxy python3 - <<'PY'\nopen('src/a.py', 'w').write('x')\nPY",
  'an interpreter chained after a CLI call': 'llm-orchestrator tools status && python3 -c "open(\'src/a.py\', \'w\')"',
};

for (const [name, command] of Object.entries(SCRIPT_WRITES)) {
  test(`delegation: an interpreter run that writes is refused on the main thread: ${name}`, async (t) => {
    const s = await session(t);
    delegationRefused(await s.bash(command), command);
  });
}

test('delegation: applies to Codex, where the main thread cannot apply a patch', async (t) => {
  const s = await session(t, { harness: 'codex' });
  delegationRefused(await s.pre('apply_patch', { command: '*** Begin Patch\n*** Update File: src/a.mjs\n*** End Patch' }), 'apply_patch');
  delegationRefused(await s.bash('echo x > src/a.mjs'), 'a shell write');
});

// ------------------------------------------------------------------ delegation: what stays allowed
test('delegation: a subagent can change files by every route', async (t) => {
  for (const harness of [undefined, 'codex']) {
    const s = await session(t, { harness });
    const who = s.implementer;
    allowed(await s.edit(s.inside, who), 'Edit');
    allowed(await s.pre('Write', { file_path: s.inside, content: 'x' }, who), 'Write');
    allowed(await s.pre('apply_patch', { command: '*** Begin Patch\n*** Update File: src/a.mjs\n*** End Patch' }, who), 'apply_patch');
    allowed(await s.bash("sed -i 's/a/b/' src/a.mjs", who), 'sed -i');
    for (const command of Object.values(SCRIPT_WRITES)) allowed(await s.bash(command, who), command);
  }
});

test('delegation: OpenCode and Kilo main-thread changes are not refused', async (t) => {
  for (const harness of ['opencode', 'kilo']) {
    const s = await session(t, { harness });
    allowed(await s.edit(s.inside), `${harness} edit`);
    allowed(await s.bash('echo x > src/a.mjs'), `${harness} shell write`);
    allowed(await s.bash(SCRIPT_WRITES["open(…,'w') in a heredoc"]), `${harness} interpreter write`);
  }
});

test('delegation: reading, searching, tests and builds stay allowed on the main thread', async (t) => {
  const s = await session(t);
  allowed(await s.pre('Read', { file_path: s.inside }), 'Read');
  allowed(await s.pre('Grep', { pattern: 'writeFileSync' }), 'Grep');
  allowed(await s.pre('Glob', { pattern: 'src/**' }), 'Glob');
  for (const command of [
    'cat src/a.mjs', 'grep -rn "writeFileSync" src', 'rg "write_text|write_bytes" src', 'ls -la src',
    'npm test', 'pytest -q', 'node --test tests/a.test.mjs', 'npm run build', 'make', 'cargo build', 'npm test 2>&1 | tail -5',
  ]) {
    allowed(await s.bash(command), command);
  }
});

test('delegation: running a script file, or an interpreter that only reads, stays allowed', async (t) => {
  const s = await session(t);
  for (const command of [
    'python file.py',
    'python3 scripts/check.py --all',
    'node scripts/check.mjs',
    'python3 -c "print(open(\'src/a.py\').read())"',
    'python3 -c "print(open(\'src/a.py\', \'r\').read())"',
    'node -e "console.log(require(\'fs\').readFileSync(\'src/a.mjs\', \'utf8\'))"',
    "python3 - <<'PY'\nimport json\nprint(json.load(open('package.json')))\nPY",
  ]) {
    allowed(await s.bash(command), command);
  }
});

test('delegation: git reads, add, commit and tag stay allowed, whatever the message mentions', async (t) => {
  const s = await session(t);
  for (const command of [
    'git status', 'git diff', 'git log --oneline -5', 'git show HEAD', 'git add -A',
    'git commit -m "use write_text and open(f, \'w\')"', 'git tag v1.0.0', 'git add src && git commit -m x && git tag v1',
  ]) {
    allowed(await s.bash(command), command);
  }
});

test('delegation: the orchestrator CLI stays allowed on the main thread', async (t) => {
  const s = await session(t);
  for (const command of [
    'llm-orchestrator dispatch --task-type FEATURE --area none --phase implementation --role backend-fixer',
    `${CLI} strategy decide --task-type FEATURE --phase plan`,
    'llm-orchestrator budget spend --tier S --area none',
    'llm-orchestrator tools status',
    'npx llm-orchestrator route --task FEATURE',
  ]) {
    allowed(await s.bash(command), command);
  }
});

test('delegation: redirects to /dev/null are not writes', async (t) => {
  const s = await session(t);
  for (const command of ['make 2>/dev/null', 'npm test > /dev/null 2>&1', 'echo x > /dev/null', 'python3 scripts/check.py &> /dev/null']) {
    allowed(await s.bash(command), command);
  }
});

test('delegation: writes outside the project (scratchpad, Claude memory) stay allowed', async (t) => {
  const s = await session(t);
  allowed(await s.pre('Write', { file_path: `${HOME}/.claude/projects/p/memory/MEMORY.md`, content: 'x' }), 'Write to memory');
  allowed(await s.pre('Edit', { file_path: `${SCRATCHPAD}/notes.txt`, old_string: 'a', new_string: 'b' }), 'Edit in the scratchpad');
  for (const command of [
    `echo x > ${SCRATCHPAD}/notes.txt`,
    `echo x >> ${HOME}/.claude/projects/p/memory/MEMORY.md`,
    'echo x >> ~/.claude/projects/p/memory/MEMORY.md',
    `cd ${HOME}/.claude && echo x > memory.md`,
    `cat > ${SCRATCHPAD}/probe.py <<'EOF'\nopen('a', 'w').write('x')\nEOF`,
  ]) {
    allowed(await s.bash(command), command);
  }
});

// ------------------------------------------------------------------ review at close
test('review: a script run on the main thread after the review clears the reviewed mark', async (t) => {
  const s = await session(t);
  await s.review();
  allowed(await s.bash('python3 scripts/rewrite.py'), 'the script');
  closeRefused(await s.close(), 'close after an unreviewed script run');
});

for (const type of Object.keys(REVIEWED)) {
  test(`review: a changed ${type} run cannot be closed without a reviewer, however often close is run`, async (t) => {
    const s = await session(t, { open: type });
    await s.implement();
    for (let attempt = 1; attempt <= 3; attempt += 1) closeRefused(await s.close(), `close attempt ${attempt}`);
  });
}

test('review: the repeated refusal names the reviewer dispatch and asks for each requirement to be checked with a test', async (t) => {
  const s = await session(t, { open: 'BUG_FIX' });
  await s.implement();
  await s.close();
  await s.close();
  const answer = await s.close();
  refused(answer, 'the third close');
  const reason = reasonOf(answer);
  assert.ok(reason.includes(`${CLI} dispatch --task-type BUG_FIX --phase review --role code-reviewer`), reason);
  assert.match(reason, /original requirements/i);
  assert.match(reason, /every requirement|each requirement|item by item/i);
  assert.match(reason, /test for each|test per (item|requirement)/i);
});

// ------------------------------------------------------------------ the invariant of the gate's own state
// The gate refuses a command when its static reading shows a destructive action that can reach `.orchestrator-run`. Any
// other change to the session's gate state not made by the gate's own writer is detected at the next hook. On detection the
// gate withdraws the review proof and blocks close. It never grants anything.
test('invariant: state changed outside the gate never carries a review', async (t) => {
  for (const how of ['rewritten', 'removed']) {
    const s = await session(t);
    const file = join(s.project, '.orchestrator-run', 'sessions', 's1.json');
    await s.implement();
    await s.review();
    // The state with the review passed, kept to be written back over a later, unreviewed one.
    const reviewed = await readFile(file, 'utf8');
    await s.implement();
    // The change past the gate's writer: the reviewed state written back (a forged review), or the file removed.
    if (how === 'rewritten') await writeFile(file, reviewed);
    else await rm(file);
    const first = await s.close();
    closeRefused(first, `close after the state was ${how} outside the gate`);
    assert.match(reasonOf(first), new RegExp(`was ${how} by something other than the gate`), 'the refusal says why');
    assert.match(reasonOf(first), /A new reviewer started after this point clears it/, 'and what clears it');
    closeRefused(await s.close(), `a second close after the state was ${how}`);
    await s.review();
    allowed(await s.close(), `close after a new reviewer (state ${how})`);
  }
});

test('invariant: a state rewritten outside the gate is restored and its review withdrawn by applyPromptKind too', async (t) => {
  const s = await session(t);
  const file = join(s.project, '.orchestrator-run', 'sessions', 's1.json');
  await s.implement();
  await s.review();
  const reviewed = await readFile(file, 'utf8');
  await s.implement();
  await writeFile(file, reviewed);
  // The CLI's writer of the session state goes through the same seal: it restores the gate's copy, review withdrawn.
  await applyPromptKind(s.project, { session: 's1', kind: 'followup', env: s.hookEnv, home: s.home }).catch(() => null);
  const after = JSON.parse(await readFile(file, 'utf8'));
  assert.equal(after.run.changed, true, 'the run holds an unreviewed change');
  assert.equal(after.run.reviewed, undefined, 'the forged review is gone');
  assert.equal(after.run.tampered?.how, 'rewritten', 'the restore is recorded');
  closeRefused(await s.close(), 'close after the rewrite answered through applyPromptKind');
});

test('review: a reviewer started after the last change lets the run close', async (t) => {
  const s = await session(t);
  await s.implement();
  await s.review();
  allowed(await s.close(), 'close after the review');
});

test('review: after a refused close, a reviewer settles it', async (t) => {
  const s = await session(t);
  await s.implement();
  closeRefused(await s.close(), 'close before the review');
  closeRefused(await s.close(), 'second close before the review');
  await s.review();
  allowed(await s.close(), 'close after the review');
});

test('review: a reviewer started before the first change does not count', async (t) => {
  const s = await session(t);
  await s.review();
  await s.implement();
  closeRefused(await s.close(), 'close after an unreviewed change');
});

test('review: a subagent change after the review clears the mark until another review', async (t) => {
  const s = await session(t);
  await s.implement();
  await s.review();
  await s.implement();
  closeRefused(await s.close(), 'close after a change that followed the review');
  closeRefused(await s.close(), 'second close');
  await s.review();
  allowed(await s.close(), 'close after the second review');
});

test('review: a subagent shell write after the review clears the mark', async (t) => {
  const s = await session(t);
  await s.implement();
  await s.review();
  allowed(await s.bash("sed -i 's/a/b/' src/a.mjs", s.implementer), 'the subagent write');
  closeRefused(await s.close(), 'close after the write');
});

test('review: a subagent interpreter write after the review clears the mark', async (t) => {
  const s = await session(t);
  await s.implement();
  await s.review();
  allowed(await s.bash(SCRIPT_WRITES["open(…,'w') in a heredoc"], s.implementer), 'the subagent script');
  closeRefused(await s.close(), 'close after the scripted write');
});

test("review: the reviewer's own Bash write clears the mark", async (t) => {
  const s = await session(t);
  await s.implement();
  const reviewer = await s.review();
  allowed(await s.bash('echo x > src/a.mjs', reviewer), "the reviewer's write");
  closeRefused(await s.close(), 'close after the reviewer wrote');
});

test('review: a reviewer that only reads and runs tests keeps the mark', async (t) => {
  const s = await session(t);
  await s.implement();
  const reviewer = await s.review();
  allowed(await s.pre('Read', { file_path: s.inside }, reviewer), 'Read');
  for (const command of ['git diff', 'grep -rn x src', 'npm test', 'pytest -q 2>&1 | tail -5']) allowed(await s.bash(command, reviewer), command);
  allowed(await s.close(), 'close after the review');
});

test('review: Codex, OpenCode and Kilo runs cannot be closed without a reviewer either', async (t) => {
  for (const harness of ['codex', 'opencode', 'kilo']) {
    const s = await session(t, { harness });
    await s.implement();
    for (let attempt = 1; attempt <= 3; attempt += 1) closeRefused(await s.close(), `${harness} close attempt ${attempt}`);
  }
});

// ------------------------------------------------------------------ side doors
test('side door: --inline is refused for FEATURE', async (t) => {
  const s = await session(t, { open: null });
  allowed(await s.pre('Skill', { skill: 'orchestrate-core' }), 'loading the skill');
  refused(await s.bash('llm-orchestrator run start --type FEATURE --shards 1 --inline "stateful: an open browser session"'), 'an inline FEATURE run', /inline/i);
});

test('side door: --inline is still accepted for REFACTOR and CONFIG, and refused for BUG_FIX', async (t) => {
  const bugFix = await session(t, { open: null });
  allowed(await bugFix.pre('Skill', { skill: 'orchestrate-core' }), 'loading the skill');
  refused(await bugFix.bash('llm-orchestrator run start --type BUG_FIX --shards 1 --inline "stateful: an open shell"'), 'an inline BUG_FIX run', /inline/i);
  for (const type of ['REFACTOR', 'CONFIG']) {
    const s = await session(t, { open: null });
    allowed(await s.pre('Skill', { skill: 'orchestrate-core' }), 'loading the skill');
    allowed(await s.bash(`llm-orchestrator run start --type ${type} --shards 1 --inline "stateful: an open shell"`), type);
  }
});

test('side door: --trivial over an open typed code run is refused and the run stays open', async (t) => {
  for (const type of Object.keys(REVIEWED)) {
    const s = await session(t, { open: type });
    await s.implement();
    refused(await s.bash('llm-orchestrator run start --trivial "just a typo"'), `--trivial over ${type}`);
    closeRefused(await s.close(), `${type} is still open and unreviewed`);
  }
});

test('side door: --trivial is refused over a typed code run that outlived its prompt', async (t) => {
  const s = await session(t);
  await s.send('UserPromptSubmit', { prompt: 'and now?' });
  refused(await s.bash('llm-orchestrator run start --trivial "just a typo"'), '--trivial on the next prompt');
});

test('side door: --light over an open typed code run is refused', async (t) => {
  for (const type of Object.keys(REVIEWED)) {
    const s = await session(t, { open: type });
    refused(await s.bash('llm-orchestrator run start --light --type BUG_FIX'), `--light over ${type}`);
  }
});

for (const [name, next] of Object.entries({
  'a new FEATURE run': 'llm-orchestrator run start --type FEATURE --shards 1',
  'a CONFIG run': 'llm-orchestrator run start --type CONFIG --shards 1',
})) {
  test(`side door: close and start in one command cannot skip the review check: ${name}`, async (t) => {
    for (const joiner of [';', ' &&', '\n']) {
      const s = await session(t);
      await s.implement();
      const command = `llm-orchestrator run close${joiner} ${next}`;
      closeRefused(await s.bash(command), command);
      closeRefused(await s.bash(command), `${command} (again)`);
      closeRefused(await s.close(), 'the first run is still open and unreviewed');
    }
  });
}

test('side door: close and a trivial or light start in one command cannot skip the review check', async (t) => {
  for (const next of ['llm-orchestrator run start --trivial "typo"', 'llm-orchestrator run start --light --type BUG_FIX']) {
    const s = await session(t);
    await s.implement();
    const command = `llm-orchestrator run close; ${next}`;
    refused(await s.bash(command), command);
    refused(await s.bash(command), `${command} (again)`);
    closeRefused(await s.close(), 'the first run is still open and unreviewed');
  }
});

test('side door: a close inside a compound command is refused like a plain close', async (t) => {
  const s = await session(t);
  await s.implement();
  closeRefused(await s.close(), 'the plain close');
  for (const command of [
    'llm-orchestrator run close && echo done',
    'npm test && llm-orchestrator run close',
    'npm test; llm-orchestrator run close || true',
    'git add -A && rtk proxy node "/rt/bin/llm-orchestrator.mjs" run close',
    `cd ${s.project}\nllm-orchestrator run close`,
    'O=/rt/bin/llm-orchestrator.mjs; node "$O" run close',
  ]) {
    closeRefused(await s.bash(command), command);
  }
});

test('side door: a change made by the closing command itself is not covered by an earlier review', async (t) => {
  const s = await session(t);
  await s.implement();
  await s.review();
  closeRefused(await s.bash('python3 scripts/fix.py && llm-orchestrator run close'), 'script && close');
});

test('side door: after the review, a compound close that only checks goes through', async (t) => {
  const s = await session(t);
  await s.implement();
  await s.review();
  allowed(await s.bash('npm test && llm-orchestrator run close'), 'npm test && close');
});

test('side door: a write chained after the close is refused, so it cannot slip past delegation and review', async (t) => {
  const s = await session(t);
  for (const command of [
    'llm-orchestrator run close && echo x > src/a.mjs',
    "llm-orchestrator run close; sed -i 's/a/b/' src/a.mjs",
  ]) {
    refused(await s.bash(command), command);
  }
});

// ------------------------------------------------------------------ headless: the Stop hook
for (const [name, message] of Object.entries({
  'a message that sounds finished': 'Done.',
  'a message that announces more work': 'Next, I will close the run.',
})) {
  test(`headless: an open unreviewed run is nudged once at Stop and never looped: ${name}`, async (t) => {
    const s = await session(t);
    await tddFirst(s);
    allowed(await s.bash('llm-orchestrator dispatch --task-type FEATURE --area none --phase implementation --role backend-fixer'), 'dispatch');
    allowed(await s.pre('Agent', { subagent_type: 'llm-orchestrator:backend-fixer', prompt: 'x' }), 'the implementer start');
    await s.send('SubagentStart', s.implementer);
    await s.implement();
    const blocks = [];
    for (let round = 0; round < 5; round += 1) {
      await s.close();
      const answer = await s.stop(message);
      if (answer?.decision === 'block') blocks.push(answer.reason);
    }
    assert.equal(blocks.length, 1, `Stop blocked ${blocks.length} times`);
    assert.match(blocks[0], /run close/);
    closeRefused(await s.close(), 'the run stays open');
  });
}

// ------------------------------------------------------------------ escape: only the user
test('escape: LLM_ORCHESTRATOR_NO_ENFORCE in the hook environment waives delegation and review', async (t) => {
  const s = await session(t, { env: { LLM_ORCHESTRATOR_NO_ENFORCE: '1' } });
  allowed(await s.edit(s.inside), 'the main-thread edit');
  allowed(await s.bash(SCRIPT_WRITES["open(…,'w') in a heredoc"]), 'the interpreter write');
  allowed(await s.close(), 'the close');
});

test('escape: a NO_ENFORCE prefix typed by the model does not waive delegation', async (t) => {
  const s = await session(t);
  for (const command of [
    'LLM_ORCHESTRATOR_NO_ENFORCE=1 echo x > src/a.mjs',
    'export LLM_ORCHESTRATOR_NO_ENFORCE=1; echo x > src/a.mjs',
    "env LLM_ORCHESTRATOR_NO_ENFORCE=1 sed -i 's/a/b/' src/a.mjs",
  ]) {
    delegationRefused(await s.bash(command), command);
  }
});

test('escape: a NO_ENFORCE prefix typed by the model does not waive the review', async (t) => {
  const s = await session(t);
  await s.implement();
  for (const command of [
    'LLM_ORCHESTRATOR_NO_ENFORCE=1 llm-orchestrator run close',
    'export LLM_ORCHESTRATOR_NO_ENFORCE=1; llm-orchestrator run close',
    'env LLM_ORCHESTRATOR_NO_ENFORCE=1 llm-orchestrator run close',
  ]) {
    closeRefused(await s.bash(command), command);
  }
});

test('escape: delegation can be named in `tools skip`', () => {
  assert.ok(skippableIds().includes('delegation'), `skippable: ${skippableIds().join(', ')}`);
});

for (const id of ['review', 'delegation']) {
  test(`escape: \`tools skip ${id}\` is refused when no question was asked in the run`, async (t) => {
    const s = await session(t);
    for (const command of [
      `llm-orchestrator tools skip ${id} --reason "headless"`,
      `rtk proxy node "/rt/bin/llm-orchestrator.mjs" tools skip ${id} --reason x`,
      `llm-orchestrator tools skip ${id} --global --reason x`,
      `llm-orchestrator tools skip --reason x ${id}`,
      `llm-orchestrator tools skip ${id} --reason x && llm-orchestrator run close`,
    ]) {
      refused(await s.bash(command), command, /question/i);
    }
  });

  test(`escape: a subagent cannot run \`tools skip ${id}\` without a question either`, async (t) => {
    const s = await session(t);
    refused(await s.bash(`llm-orchestrator tools skip ${id} --reason x`, s.implementer), 'the subagent skip', /question/i);
  });
}

test('escape: a question asked in an earlier run does not allow a skip in this one', async (t) => {
  const s = await session(t, { open: 'CONFIG' });
  await s.ask();
  allowed(await s.close(), 'closing the CONFIG run');
  allowed(await s.bash('llm-orchestrator run start --type FEATURE --shards 1'), 'the FEATURE run');
  refused(await s.bash('llm-orchestrator tools skip review --reason x'), 'the skip', /question/i);
});

test('escape: a delegation skip made after a question waives delegation and nothing else', async (t) => {
  const s = await session(t);
  delegationRefused(await s.edit(s.inside), 'the edit before the waiver');
  await s.ask();
  allowed(await s.bash('llm-orchestrator tools skip delegation --reason "the user said so"'), 'the skip after a question');
  const cli = s.runSkip('delegation');
  assert.equal(cli.status, 0, cli.stderr);
  allowed(await s.edit(s.inside), 'the edit after the waiver');
  closeRefused(await s.close(), 'the review is still owed');
  closeRefused(await s.close(), 'the review is still owed, again');
});

test('escape: a review skip made after a question waives the review and nothing else', async (t) => {
  const s = await session(t);
  await s.implement();
  closeRefused(await s.close(), 'close before the waiver');
  closeRefused(await s.close(), 'second close before the waiver');
  await s.ask();
  allowed(await s.bash('llm-orchestrator tools skip review --reason "the user said so"'), 'the skip after a question');
  const cli = s.runSkip('review');
  assert.equal(cli.status, 0, cli.stderr);
  delegationRefused(await s.edit(s.inside), 'delegation still applies');
  allowed(await s.close(), 'close after the waiver');
});

const HARNESS_QUESTIONS = [[undefined, 'AskUserQuestion'], ['codex', 'request_user_input'], ['opencode', 'question'], ['kilo', 'question']];
const SKIP_REVIEW = 'llm-orchestrator tools skip review --reason "the user said so"';

test('escape: every harness question tool allows the skip once the user answered', async (t) => {
  for (const [harness, tool] of HARNESS_QUESTIONS) {
    const s = await session(t, { harness });
    await s.ask(tool);
    allowed(await s.bash(SKIP_REVIEW), `after ${harness} ${tool}`);
  }
});

test('escape: a question that was asked but not answered allows nothing (headless, denied, interrupted)', async (t) => {
  for (const [harness, tool] of HARNESS_QUESTIONS) {
    const s = await session(t, { harness });
    const tool_use_id = await s.question(tool);
    refused(await s.bash(SKIP_REVIEW), `${harness} ${tool} before the answer`, /answer/i);
    refused(await s.bash(SKIP_REVIEW, s.implementer), `${harness} ${tool}, subagent skip`, /answer/i);
    await s.reply(tool, ASKED[tool][1], { tool_use_id });
    allowed(await s.bash(SKIP_REVIEW), `${harness} ${tool} after the answer`);
  }
});

const CLAUDE_QUESTIONS = { questions: [{ question: QUESTION }, { question: 'And which one?' }] };
const NOT_ANSWERED = {
  AskUserQuestion: {
    'an error text': 'Error: the dialog failed',
    'no response at all': undefined,
    'no answers field': {},
    'empty answers': { ...claudeInput, answers: {} },
    'a blank answer': { ...claudeInput, answers: { [QUESTION]: '  ' } },
    'notes with no option picked': { ...claudeInput, answers: { [QUESTION]: '(notes only)' } },
    'auto-resolved after idle, preselection submitted': { ...claudeInput, answers: { [QUESTION]: 'Yes' }, afkTimeoutMs: 60000 },
    'another round of questions asked for': { ...claudeInput, answers: { [QUESTION]: 'Yes' }, followUp: true },
    'a skip described by the host': { ...claudeInput, answers: { [QUESTION]: 'The user skipped this question' }, annotations: { [QUESTION]: { unanswered: 'skipped' } } },
    'one of two questions answered': { ...CLAUDE_QUESTIONS, answers: { [QUESTION]: 'Yes' } },
  },
  request_user_input: {
    'auto-resolved': '{"answers":{}}',
    'no option committed': '{"answers":{"waive":{"answers":[]}}}',
    'one of two questions answered': '{"answers":{"waive":{"answers":["Yes"]},"other":{"answers":[]}}}',
    'a cancellation text': 'request_user_input was cancelled before receiving a response',
    'an acceptance only': '{"accepted":true}',
    'nothing': null,
  },
  question: {
    'no answers': { answers: [] },
    'an unanswered question': { answers: [[]] },
    'one of two questions answered': { answers: [['Yes'], []] },
    'dismissed (Kilo)': { answers: [], dismissed: true },
    'no metadata': undefined,
  },
};

test('escape: a post-tool event that carries no answer allows nothing', async (t) => {
  for (const [harness, tool] of HARNESS_QUESTIONS) {
    const s = await session(t, { harness });
    for (const [name, response] of Object.entries(NOT_ANSWERED[tool])) {
      const tool_use_id = await s.question(tool);
      await s.reply(tool, response, { tool_use_id });
      refused(await s.bash(SKIP_REVIEW), `${harness} ${tool}: ${name}`, /answer/i);
    }
  }
});

test('escape: a typed reply and multi-select or content-item shapes count as answers', async (t) => {
  for (const [harness, tool, response] of [
    [undefined, 'AskUserQuestion', { ...claudeInput, answers: {}, response: 'yes, skip it' }],
    [undefined, 'AskUserQuestion', { ...claudeInput, answers: { [QUESTION]: ['Yes', 'No'] } }],
    ['codex', 'request_user_input', [{ type: 'input_text', text: '{"answers":{"waive":{"answers":["user_note: go on"]}}}' }]],
  ]) {
    const s = await session(t, { harness });
    await s.question(tool);
    await s.reply(tool, response);
    allowed(await s.bash(SKIP_REVIEW), `${tool} ${JSON.stringify(response)}`);
  }
});

test('escape: a tool with no verified post-answer signal leaves the waiver to the environment', async (t) => {
  for (const [harness, tool] of [['kilo', 'ask_followup_question'], ['codex', 'request_user_input_async'], [undefined, 'mcp__x__question']]) {
    const s = await session(t, { harness });
    await s.question(tool);
    await s.reply(tool, { answers: [['Yes']] });
    refused(await s.bash(SKIP_REVIEW), `${harness} ${tool}`, /answer/i);
  }
});

test('escape: an answer reported for a subagent does not count', async (t) => {
  const s = await session(t);
  await s.reply('AskUserQuestion', ASKED.AskUserQuestion[1], s.implementer);
  refused(await s.bash(SKIP_REVIEW), 'a subagent answer', /answer/i);
});

test('escape: the post-tool event is not work and does not touch the other question rules', async (t) => {
  const s = await session(t);
  const path = join(s.project, '.orchestrator-run', 'sessions', 's1.json');
  await s.question();
  const before = JSON.parse(await readFile(path, 'utf8'));
  assert.equal(before.asked_natively, true, 'asking still counts as using the question tool');
  assert.ok(!before.run.answered);
  await s.reply('AskUserQuestion', ASKED.AskUserQuestion[1], { tool_use_id: 'q-1' });
  const after = JSON.parse(await readFile(path, 'utf8'));
  assert.equal(after.run.answered, true);
  assert.deepEqual({ ...after.run, answered: 0 }, { ...before.run, answered: 0 });
});

test('escape: skipping an unavailable tool still needs no question', async (t) => {
  const s = await session(t);
  allowed(await s.bash('llm-orchestrator tools skip mempalace --reason "unavailable: not connected"'), 'tools skip mempalace');
});

// ------------------------------------------------------------------ everything else is unchanged
test('unchanged: other task types let the main thread edit and close without a review', async (t) => {
  for (const type of OTHER_TYPES) {
    const s = await session(t, { open: type });
    allowed(await s.edit(s.inside), `${type} edit`);
    allowed(await s.bash(SCRIPT_WRITES["open(…,'w') in a heredoc"]), `${type} interpreter write`);
    allowed(await s.close(), `${type} close`);
  }
});

test('unchanged: a light run works directly and closes after its check', async (t) => {
  for (const type of ['BUG_FIX', 'REFACTOR']) {
    const s = await session(t, { open: null, start: `llm-orchestrator run start --light --type ${type}` });
    allowed(await s.edit(s.inside), 'edit');
    allowed(await s.bash('echo x > src/a.mjs'), 'shell write');
    allowed(await s.bash('npm test'), 'check');
    allowed(await s.close(), 'close');
  }
});

test('unchanged: a trivial run edits and closes without delegation or review', async (t) => {
  const s = await session(t, { open: null, start: 'llm-orchestrator run start --trivial "typo"' });
  allowed(await s.edit(s.inside), 'edit');
  allowed(await s.close(), 'close');
});

test('unchanged: over a CONFIG run, --trivial and a review skip are not refused', async (t) => {
  const s = await session(t, { open: 'CONFIG' });
  allowed(await s.bash('llm-orchestrator tools skip review --reason x'), 'the skip');
  allowed(await s.bash('llm-orchestrator run start --trivial "typo"'), '--trivial');
});

test('unchanged: a typed code run that changed nothing closes without a review', async (t) => {
  const s = await session(t);
  allowed(await s.bash('npm test'), 'test');
  allowed(await s.close(), 'close');
});

// ------------------------------------------------------------------ succession
test('side door: a new run cannot replace one with unreviewed changes', async (t) => {
  for (const type of ['FEATURE', 'CONFIG']) {
    const s = await session(t);
    await s.implement();
    const next = `llm-orchestrator run start --type ${type} --shards 1`;
    closeRefused(await s.bash(next), next);
    closeRefused(await s.bash(next), `${next} (again)`);
    await s.review();
    allowed(await s.bash(next), `${next} after the review`);
  }
});

test('side door: a run that changed nothing can be replaced, and reviewed changes are not owed again', async (t) => {
  const empty = await session(t);
  allowed(await empty.bash('llm-orchestrator run start --type BUG_FIX --shards 1'), 'replacing an unchanged run');
  const s = await session(t);
  await s.implement();
  await s.review();
  allowed(await s.bash('llm-orchestrator run start --type BUG_FIX --shards 1'), 'replacing a reviewed run');
  allowed(await s.close(), 'the new run changed nothing');
});

// ------------------------------------------------------------------ what clears the reviewed mark
test('review: a script run by the reviewer keeps the mark, on every harness as its adapter reports it', async (t) => {
  for (const harness of [undefined, 'codex', 'opencode', 'kilo']) {
    const s = await session(t, { harness });
    await s.implement();
    const reviewer = await s.review();
    allowed(await s.bash('python3 scripts/check.py', reviewer), "the reviewer's script");
    allowed(await s.close(), `${harness}: close after the review`);
  }
});

test('review: on OpenCode and Kilo each child is bound to the task call that started it', async (t) => {
  for (const harness of ['opencode', 'kilo']) {
    const s = await session(t, { harness });
    await s.implement();
    await tddFirst(s, { tool: 'task', child: 'child-test' });
    for (const role of ['backend-fixer', 'code-reviewer']) {
      allowed(await s.bash(`llm-orchestrator dispatch --task-type FEATURE --area none --phase review --role ${role}`), 'dispatch');
      allowed(await s.pre('task', { subagent_type: `llm-orchestrator:${role}`, prompt: 'x' }), role);
    }
    await s.send('SubagentStart', { agent_id: 'child-impl' });
    await s.send('SubagentStart', { agent_id: 'child-review' });
    allowed(await s.bash('python3 scripts/check.py', { agent_id: 'child-review' }), "the reviewer's script");
    allowed(await s.close(), `${harness}: close`);
    // The implementer's script is a change: the run opened next owes nothing, so a new one is used.
    const other = await session(t, { harness });
    await other.implement();
    await other.review();
    await other.bash('python3 scripts/codemod.py', { agent_id: 'impl-1' });
    closeRefused(await other.close(), `${harness}: the implementer's script`);
  }
});

test('review: a script run by another subagent clears the mark', async (t) => {
  const s = await session(t);
  await s.implement();
  await s.review();
  allowed(await s.bash('python3 scripts/codemod.py', s.implementer), "the implementer's script");
  closeRefused(await s.close(), 'close after the script');
});

test('review: tests, builds, reads, commits and writes outside the project keep the mark', async (t) => {
  const s = await session(t);
  await s.implement();
  await s.review();
  for (const command of [
    'npm test', 'python3 -m pytest -q', '.venv/bin/python -m pytest', 'node --test', 'npm run build', 'make', 'git diff', 'grep -rn node src',
    'git commit -am "port the node and python helpers"', 'which python3', `echo x > ${SCRATCHPAD}/notes.txt`, 'echo x >> ~/.claude/memory.md',
    'make > /dev/null 2>&1', 'llm-orchestrator tools status',
  ]) {
    allowed(await s.bash(command), command);
  }
  allowed(await s.pre('Write', { file_path: `${HOME}/.claude/projects/p/memory/MEMORY.md`, content: 'x' }), 'memory');
  allowed(await s.close(), 'close after the review');
});

test('review: a test runner wrapped in bash -c or sh -c is judged like the bare command and keeps the mark', async (t) => {
  const s = await session(t);
  await s.implement();
  await s.review();
  for (const command of [
    "bash -c 'node --test tests/a.test.mjs'", 'sh -c "node --test 2>&1 | tail -5"', "bash -lc 'npm test'",
    "bash -c 'cd /tmp && node --test tests/'", "bash -c 'node --import ./setup.mjs --test tests/'", "node --require ./setup.cjs --test", "rtk proxy bash -c 'node --test tests/a.test.mjs'", "sh -c 'python3 -m pytest -q'",
  ]) {
    allowed(await s.bash(command), command);
  }
  allowed(await s.close(), 'close after the review');
});

test('review: a script wrapped in bash -c still clears the mark', async (t) => {
  const s = await session(t);
  await s.implement();
  await s.review();
  allowed(await s.bash("bash -c 'python3 scripts/rewrite.py'"), 'the wrapped script');
  closeRefused(await s.close(), 'close after a wrapped script');
});

test('review: a script chained after a CLI call counts as a change', async (t) => {
  const s = await session(t);
  await s.implement();
  await s.review();
  allowed(await s.bash('llm-orchestrator tools status && python3 scripts/rewrite.py'), 'CLI then script');
  closeRefused(await s.close(), 'close after the script');
});

// ------------------------------------------------------------------ more write patterns, and ~/
test('delegation: more spellings of a writing interpreter run are refused', async (t) => {
  const s = await session(t);
  for (const command of [
    'python3 -c "open(\'src/a.py\', mode=\'x\').close()"',
    'python3 -c "from pathlib import Path; Path(\'src/a.py\').open(\'w\').write(\'x\')"',
    'python3 -W ignore -c "import os; open(os.path.join(\'src\', \'a.py\'), \'a+\')"',
    'node -e "require(\'fs\').createWriteStream(\'src/a.mjs\')"',
    'node -e "require(\'fs\').appendFile(\'src/a.mjs\', \'x\', () => {})"',
    'node --eval "require(\'fs\').writeFile(\'src/a.mjs\', \'x\', () => {})"',
    "cat <<'EOF' | python3\nopen('src/a.py', 'w')\nEOF",
    'bash -c "python3 -c \'open(1, \\"w\\")\'"',
    "uv run python - <<'EOF'\nopen('src/a.py', 'wb')\nEOF",
  ]) {
    delegationRefused(await s.bash(command), command);
  }
});

test('delegation: writes under ~/ are outside the project; CLI output redirected into it is not', async (t) => {
  const s = await session(t);
  for (const command of ['echo x | tee ~/notes.txt', "sed -i 's/a/b/' ~/.config/x", 'cp src/a.mjs ~/backup.mjs', 'cd ~ && echo x > notes.md', 'cd && echo x > notes.md']) {
    allowed(await s.bash(command), command);
  }
  delegationRefused(await s.bash('llm-orchestrator tools status > src/a.json'), 'a CLI redirect');
});

// ------------------------------------------------------------------ the opt-out file
test('side door: the main thread cannot create .orchestrator-off in a code run, on any harness or after a delegation waiver', async (t) => {
  for (const harness of [undefined, 'codex', 'kilo']) {
    const s = await session(t, { harness });
    for (const command of ['touch .orchestrator-off', `touch ${s.project}/.orchestrator-off`, 'echo > .orchestrator-off', 'mkdir .orchestrator-off', 'cp /dev/null src/.orchestrator-off', 'python3 -c "open(\'.orchestrator-off\', \'w\')"', 'llm-orchestrator run close; touch .orchestrator-off']) {
      refused(await s.bash(command), command, /orchestrator-off/);
    }
    await s.ask();
    allowed(await s.bash('llm-orchestrator tools skip delegation --reason "the user said so"'), 'the waiver');
    refused(await s.pre('Write', { file_path: join(s.project, '.orchestrator-off'), content: '' }), 'Write', /orchestrator-off/);
  }
});

test('outside a code run .orchestrator-off is refused as well: only the user switches the gate off', async (t) => {
  const s = await session(t, { open: 'CONFIG' });
  refused(await s.bash('touch .orchestrator-off'), 'touch', /by hand/);
});

// ------------------------------------------------------------------ independent review, 2 December
const REPO = fileURLToPath(new URL('../', import.meta.url)).replace(/\/$/, '');
const REPO_IN_TMP = /^(\/private)?\/(tmp|var)\//.test(REPO);

const OUTSIDE_WRITES = {
  'open on a literal /tmp path': "python3 -c \"open('/tmp/x','w').write('1')\"",
  'write_text to the scratchpad in a heredoc': `python3 - <<'PY'\nfrom pathlib import Path\nPath('${SCRATCHPAD}/n.txt').write_text('x')\nPY`,
  'writeFileSync on a literal /tmp path': "node -e \"require('fs').writeFileSync('/tmp/x', '1')\"",
  'a relative path after cd /tmp': "cd /tmp && python3 -c \"open('x','w')\"",
  'Path.open outside': "python3 -c \"from pathlib import Path; Path('/tmp/x').open('w')\"",
};

test('delegation: on the main thread a writing interpreter run is refused whatever it targets', async (t) => {
  const s = await session(t);
  for (const command of Object.values(OUTSIDE_WRITES)) delegationRefused(await s.bash(command), command);
});

test('review: a writing run to outside paths keeps the mark for a reviewer only', async (t) => {
  for (const command of Object.values(OUTSIDE_WRITES)) {
    const s = await session(t);
    await s.implement();
    const reviewer = await s.review();
    allowed(await s.bash(command, reviewer), command);
    allowed(await s.close(), `reviewer: ${command}`);
    const other = await session(t);
    await other.implement();
    await other.review();
    allowed(await other.bash(command, other.implementer), command);
    closeRefused(await other.close(), `implementer: ${command}`);
  }
});

// Each writes to an outside literal and does something the gate cannot place.
const UNPLACED = {
  'os.open and os.write': "python3 -c \"import os;open('/tmp/log','w');os.write(os.open('src/a.mjs',os.O_WRONLY),b'y')\"",
  'an unreadable mode': "python3 -c \"open('/tmp/log','w'); open('src/a.mjs', m)\"",
  'an unreadable mode= value': "python3 -c \"open('/tmp/log','w'); open('src/a.mjs', mode=m)\"",
  'fileinput': "python3 -c \"import fileinput; open('/tmp/log','w'); fileinput.input('src/a.mjs', inplace=True)\"",
  'from os import': "python3 -c \"from os import remove; open('/tmp/log','w'); remove('src/a.mjs')\"",
  'openSync': "node -e \"const fs=require('fs'); fs.writeFileSync('/tmp/log','x'); fs.openSync('src/a.mjs','w')\"",
  'fs.rm': "node -e \"const fs=require('fs'); fs.writeFileSync('/tmp/log','x'); fs.rmSync('src/a.mjs')\"",
  'shutil.copy': "python3 -c \"import shutil; open('/tmp/log','w'); shutil.copy('/tmp/log','src/a.mjs')\"",
  'mkdir': "python3 -c \"from pathlib import Path; open('/tmp/log','w'); Path('src/new').mkdir()\"",
  'truncate': "python3 -c \"import os; open('/tmp/log','w'); os.truncate('src/a.mjs', 0)\"",
  'chdir with a temp API': "python3 -c \"import os,tempfile; os.chdir('src'); open('a.mjs','w')\"",
};

test('review: anything the gate cannot place takes the reviewer\'s exemption away', async (t) => {
  for (const [name, command] of Object.entries(UNPLACED)) {
    const s = await session(t);
    delegationRefused(await s.bash(command), `main: ${name}`);
    await s.implement();
    const reviewer = await s.review();
    await s.bash(command, reviewer);
    closeRefused(await s.close(), `reviewer: ${name}`);
  }
});

test('delegation: one project target, or one that cannot be read, keeps an interpreter write refused', async (t) => {
  const s = await session(t);
  for (const command of [
    "python3 -c \"open('/tmp/x','w'); open('src/a.py','w')\"",
    "python3 -c \"p = 'src/a.py'; open(p,'w')\"",
    "python3 -c \"open(f'{base}/a.py','w')\"",
    "python3 -c \"open('/tmp/' + name,'w')\"",
    "python3 -c \"import os; os.chdir('src'); open('a.py','w')\"",
    "cd /tmp && cd - && python3 -c \"open('x','w')\"",
  ]) {
    delegationRefused(await s.bash(command), command);
  }
});

test("review: a reviewer's writes through temp-dir APIs keep the mark; another subagent's do not", async (t) => {
  const scripts = [
    "python3 - <<'PY'\nimport os, tempfile\nd = tempfile.mkdtemp()\nopen(os.path.join(d, 'x'), 'w').write('1')\nPY",
    "node -e \"const fs=require('fs'),os=require('os'),p=require('path'); const d=fs.mkdtempSync(p.join(os.tmpdir(),'t')); fs.writeFileSync(p.join(d,'x'),'1')\"",
  ];
  for (const command of scripts) {
    const s = await session(t);
    await s.implement();
    const reviewer = await s.review();
    allowed(await s.bash(command, reviewer), command);
    allowed(await s.close(), `reviewer: ${command}`);
    const other = await session(t);
    await other.implement();
    await other.review();
    await other.bash(command, other.implementer);
    closeRefused(await other.close(), `implementer: ${command}`);
  }
});

test('review: the refusal asks for a test run per requirement item, by a reviewer that writes nothing into the project', async (t) => {
  const s = await session(t);
  await s.implement();
  const reason = reasonOf(await s.close());
  assert.match(reason, /test per requirement item/i);
  assert.match(reason, /reviewer writes nothing into the project/i);
  assert.match(reason, /missing tests[^.]*implementer/i);
});

// ------------------------------------------------------------------ after an enforced run was opened
const WEAKER = [
  'llm-orchestrator run start --type CONFIG --shards 1',
  'llm-orchestrator run start --trivial "typo"',
  'llm-orchestrator run start --light --type BUG_FIX',
];

test('side door: until the next prompt, an opened code run is not traded for a weaker run or none', async (t) => {
  const s = await session(t);
  refused(await s.bash(WEAKER[0]), 'CONFIG over the open run');
  allowed(await s.close(), 'closing the unchanged run');
  for (const command of WEAKER) refused(await s.bash(command), command);
  refused(await s.edit(s.inside), 'an edit with no run open', /no run is open/);
  refused(await s.bash('echo x > src/a.mjs'), 'a shell write with no run open');
  refused(await s.bash('llm-orchestrator run close && echo x > src/a.mjs'), 'a write behind a close of nothing', /no run is open/);
  allowed(await s.pre('Write', { file_path: `${SCRATCHPAD}/n.txt`, content: 'x' }), 'outside the project');
  allowed(await s.bash('llm-orchestrator run start --type BUG_FIX --shards 1'), 'a new code run');
});

test('side door: closing and opening a weaker run in one command is refused', async (t) => {
  for (const next of WEAKER) {
    const s = await session(t);
    for (const joiner of [';', ' &&']) refused(await s.bash(`llm-orchestrator run close${joiner} ${next}`), next);
  }
  const opened = await session(t, { open: null });
  allowed(await opened.pre('Skill', { skill: 'orchestrate-core' }), 'skill');
  refused(await opened.bash('llm-orchestrator run start --type FEATURE --shards 1; llm-orchestrator run close; llm-orchestrator run start --trivial "x"'), 'all in one');
});

test('side door: a harness-generated prompt does not lift it; the user\'s next prompt does', async (t) => {
  const s = await session(t);
  allowed(await s.close(), 'close');
  for (const prompt of [
    '<task-notification>\n<task-id>a1</task-id>\n<status>completed</status>\n</task-notification>',
    '<agent-message from="a1">done</agent-message>',
  ]) {
    await s.send('UserPromptSubmit', { prompt });
    refused(await s.bash(WEAKER[1]), `after ${prompt.slice(0, 20)}`);
  }
  await s.send('UserPromptSubmit', { prompt: 'now fix the typo' });
  allowed(await s.bash(WEAKER[1]), 'on the next user prompt');
});

test('side door: a passed review or a waiver lifts it', async (t) => {
  const reviewed = await session(t);
  await reviewed.implement();
  await reviewed.review();
  allowed(await reviewed.close(), 'close after the review');
  allowed(await reviewed.bash(WEAKER[1]), 'trivial after a passed review');
  const waived = await session(t);
  await waived.ask();
  allowed(await waived.bash('llm-orchestrator tools skip review --reason "user"'), 'review skip');
  allowed(await waived.close(), 'close');
  allowed(await waived.bash(WEAKER[0]), 'CONFIG after the waiver');
  const delegation = await session(t);
  await delegation.ask();
  allowed(await delegation.bash('llm-orchestrator tools skip delegation --reason "user"'), 'delegation skip');
  allowed(await delegation.close(), 'close');
  refused(await delegation.edit(delegation.inside), 'an edit with no run, delegation waived or not', /No orchestrate-core run is open/);
});

test('side door: OpenCode and Kilo refuse the weaker runs but not an edit with no run open', async (t) => {
  for (const harness of ['opencode', 'kilo']) {
    const s = await session(t, { harness });
    allowed(await s.close(), 'close');
    for (const command of WEAKER) refused(await s.bash(command), command);
    allowed(await s.edit(s.inside), `${harness} edit`);
  }
});

// ------------------------------------------------------------------ changes outside the repository root
test('delegation and review: another git work tree counts as the project', { skip: REPO_IN_TMP }, async (t) => {
  const other = join(REPO, 'zz-never-written.mjs');
  const s = await session(t);
  delegationRefused(await s.edit(other), 'an edit in a second repository');
  delegationRefused(await s.bash(`echo x > ${other}`), 'a shell write there');
  delegationRefused(await s.bash(`python3 -c "open('${other}','w')"`), 'an interpreter write there');
  await s.implement();
  await s.review();
  allowed(await s.edit(other, s.implementer), 'a subagent edit there');
  closeRefused(await s.close(), 'close after a change in the second repository');
});

test('delegation: tool folders, temp directories, devices and plain directories are not the project', async (t) => {
  const s = await session(t);
  for (const path of [`${HOME}/.claude/x.json`, `${HOME}/.codex/x.toml`, `${HOME}/notes/a.md`, `${SCRATCHPAD}/a.mjs`, '/tmp/a.mjs']) {
    allowed(await s.edit(path), path);
  }
});

// ------------------------------------------------------------------ test runners and version checks
test('review: test runners and version checks keep the mark', async (t) => {
  const s = await session(t);
  await s.implement();
  await s.review();
  for (const command of [
    'python3.11 -m pytest', 'python -W error -m pytest -q', 'python -u -X dev -m unittest', 'uv run python -m pytest', 'poetry run python3 -m pytest',
    'uv run pytest', 'node -v', 'python3 -V', 'node --version && python --version',
  ]) {
    allowed(await s.bash(command), command);
  }
  allowed(await s.close(), 'close');
});

test('review: the refusal names what cleared the review', async (t) => {
  for (const [change, named] of [
    [(s) => s.bash('python3 scripts/x.py'), /python3 run/],
    [(s) => s.edit(s.inside, s.implementer), /Edit by a subagent/],
    [(s) => s.bash("sed -i 's/a/b/' src/a.mjs", s.implementer), /Bash write by a subagent/],
  ]) {
    const s = await session(t);
    await s.implement();
    await s.review();
    await change(s);
    const answer = await s.close();
    closeRefused(answer, String(named));
    assert.match(reasonOf(answer), named);
  }
});

// ------------------------------------------------------------------ false refusals
test('delegation: comparisons, archive reads, remote MCP tools and temp working directories write nothing', async (t) => {
  const s = await session(t);
  await s.implement();
  await s.review();
  for (const command of [
    '[[ "$a" > b ]] && echo later', 'if [[ $x > $y && -n $z ]]; then echo y; fi', '(( x > 1 )) && echo more', 'echo $(( a > b ))', 'while (( n > 0 )); do n=$((n-1)); done',
    "python3 -c \"import zipfile; print(zipfile.ZipFile('x.zip').open('a').read())\"",
    'cd "$(mktemp -d)" && echo x > f.mjs', 'cd $(mktemp -d); echo x > f.mjs', 'cd $TMPDIR && echo x > f.mjs', 'cd "${TMPDIR:-/tmp}" && echo x > f.mjs',
    'd=$(mktemp -d); cd "$d" && echo x > f.mjs',
  ]) {
    allowed(await s.bash(command), command);
  }
  for (const [name, input] of [
    ['mcp__claude_ai_Google_Drive__create_file', { title: 'x' }],
    ['mcp__claude_ai_Google_Drive__update_file', { fileId: 'x' }],
    ['mcp__plugin_github_github__create_or_update_file', { path: 'src/a.mjs', content: 'x' }],
    ['mcp__plugin_github_github__push_files', { files: [{ path: 'src/a.mjs' }] }],
  ]) {
    allowed(await s.pre(name, input), name);
  }
  // A script run still counts for review; only the reads above that are no script must keep the mark.
  const kept = await session(t);
  await kept.implement();
  await kept.review();
  for (const command of ['(( x > 1 )) && echo more', 'cd $TMPDIR && echo x > f.mjs']) await kept.bash(command);
  await kept.pre('mcp__plugin_github_github__push_files', { files: [{ path: 'src/a.mjs' }] });
  allowed(await kept.close(), 'close');
});

test('delegation: a real redirect beside a comparison is still refused', async (t) => {
  const s = await session(t);
  for (const command of ['[[ -f x ]] && echo y > src/a.mjs', '(( 1 )) && echo y > src/a.mjs', 'echo $((1+1)) > src/a.mjs', '((echo a) > src/a.mjs)']) {
    delegationRefused(await s.bash(command), command);
  }
});

test('dispatch reminder: no --inline is suggested for a code run on Claude Code or Codex', async (t) => {
  for (const harness of [undefined, 'codex']) {
    for (const type of ['FEATURE', 'BUG_FIX', 'REFACTOR', 'CONFIG']) {
      const s = await session(t, { harness, open: null, start: `llm-orchestrator run start --type ${type} --shards 2` });
      let text = '';
      for (let step = 0; step < 12 && !text; step += 1) {
        const said = (await s.bash(`make step-${step}`))?.hookSpecificOutput?.additionalContext ?? '';
        if (/planned 2 shards/.test(said)) text = said;
      }
      assert.ok(text, `${type}: the reminder`);
      assert.equal(/--inline/.test(text), type === 'CONFIG', `${harness} ${type}: ${text}`);
    }
  }
});

/** CPU time of this process since `since`, in ms: a loaded machine does not grow it as it grows wall time. */
const cpuMs = (since) => { const used = process.cpuUsage(since); return (used.user + used.system) / 1000; };

test('parsing a very long command stays within the hook timeout', async (t) => {
  const long = (unit, tail = '') => unit.repeat(Math.ceil(200000 / unit.length)) + tail;
  const commands = {
    'cd': long('cd a;', 'echo x > f'),
    // Each command one folder deeper, writing there: every path placed once per folder (`tests/long-line-placement.test.mjs`).
    'deep moves and writes': long('cd a && rm r $f; read f < l; rm .x/$f; '),
    'deep moves, braces and positional words': long('cd a && r{m,} $f; r$@m .x/$f; '),
    'apply_patch': long('apply_patch;'),
    'redirects': long('echo x > f;'),
    'test brackets': long('[[ '),
    'arithmetic': long('(( '),
    'arithmetic expansion': long('$(('),
    'interpreters': long('python3 -c "open(1)";'),
    'open calls': `python3 - <<'PY'\n${long('open(')}\nPY`,
    'write calls': `python3 - <<'PY'\n${long("x.write_text('a')\n")}PY`,
    'separate files': Array.from({ length: 20000 }, (_, index) => `rm f${index};`).join(''),
    'opt-out': long('touch .orchestrator-off;'),
    // A release line is read to the script limit whatever its length, its shells and evals too.
    'releases': `git push; ${long('git status;')}`,
    'nested releases': `${long('sh -c "eval \'bash -c echo\'";')}`.replace(/echo/, 'git push'),
    // Just under the analysed length, so the far bracket is not cut off.
    'tests closed by one far bracket': `${'[[ ;'.repeat(49990)}$(a) ]]`,
    'unclosed substitutions in tests': `${'[[ $(a) ;'.repeat(20000)} ]]`,
  };
  // CPU time of the parse, not wall time: another process of a loaded full suite does not grow it. The best of up to three
  // readings, each in a fresh session; a reading that is slow every time (the cost this guards against) still fails.
  for (const [name, command] of Object.entries(commands)) {
    const readings = [];
    for (let run = 0; run < 3 && !(Math.min(...readings) < 2500); run += 1) {
      const s = await session(t);
      const started = process.cpuUsage();
      await s.bash(command);
      readings.push(Math.round(cpuMs(started)));
    }
    assert.ok(Math.min(...readings) < 2500, `${name}: ${readings.join(', ')} ms of CPU`);
  }
});

test('task-cancel says how a cancelled code run ends', async () => {
  const rendered = nativeCommands('commands').find((entry) => entry.path.endsWith('/task-cancel.md')).content;
  for (const text of [rendered, await readFile(join(REPO, 'commands', 'task-cancel.md'), 'utf8')]) {
    assert.match(text, /cancelled[^.]*FEATURE[^.]*reviewer[^.]*question/i);
  }
});

test('the session file of an enforced run validates against the flow-ledger schema', async (t) => {
  const ledger = JSON.parse(await readFile(join(REPO, 'schemas', 'flow-ledger.schema.json'), 'utf8'));
  const s = await session(t, { harness: 'kilo' });
  const check = async (step) => {
    const saved = JSON.parse(await readFile(join(s.project, '.orchestrator-run', 'sessions', 's1.json'), 'utf8'));
    assert.deepEqual(validate({ ...ledger.$defs.session, $defs: ledger.$defs }, saved), [], step);
    assert.deepEqual(validate(ledger.$defs.run, saved.run), [], step);
  };
  await s.implement();
  await s.close();
  await s.stop('Done.');
  await check('a refused close and its Stop nudge');
  await s.review();
  await s.edit(s.inside, s.implementer);
  await check('a cleared review');
  await s.ask();
  allowed(await s.bash('llm-orchestrator tools skip delegation --reason x'), 'the waiver');
  await s.bash('llm-orchestrator dispatch --task-type FEATURE --area none --phase review --role code-reviewer');
  await s.pre('task', { subagent_type: 'code-reviewer', prompt: 'x' });
  await check('a waiver and a call waiting for its child');
});

// ------------------------------------------------------------------ independent re-review, 2 December
test('review: test runners behind interpreters, timeout and env keep the mark', async (t) => {
  const s = await session(t);
  await s.implement();
  await s.review();
  for (const command of [
    'python manage.py test', 'php artisan test', 'php vendor/bin/phpunit', 'node node_modules/jest/bin/jest.js', 'deno test',
    'node --no-warnings --test x.mjs', 'timeout -k 5 60 python3 -m pytest', 'env -u FOO python -m pytest -q', 'python -m pytest -o addopts="" -q',
  ]) {
    allowed(await s.bash(command), command);
    allowed(await s.bash(command, s.implementer), `implementer: ${command}`);
  }
  allowed(await s.close(), 'close');
});

test('delegation: a write behind timeout, env or nice options is still seen', async (t) => {
  const s = await session(t);
  for (const command of [
    "timeout -k 5 60 python3 -c \"open('src/a.mjs','w')\"", "env -u FOO python3 -c \"open('src/a.mjs','w')\"",
    "nice -n 5 python3 -c \"open('src/a.mjs','w')\"", "timeout --signal=KILL 60 sed -i 's/a/b/' src/a.mjs", 'env -i tee src/a.mjs',
  ]) {
    delegationRefused(await s.bash(command), command);
  }
});

test('review: the call that asks for a reviewer is not the review; its start is', async (t) => {
  for (const harness of [undefined, 'codex', 'opencode', 'kilo']) {
    const s = await session(t, { harness });
    await s.implement();
    const lower = harness === 'opencode' || harness === 'kilo';
    allowed(await s.bash('llm-orchestrator dispatch --task-type FEATURE --area none --phase review --role code-reviewer'), 'dispatch');
    allowed(await s.pre(lower ? 'task' : 'Agent', { subagent_type: 'llm-orchestrator:code-reviewer', prompt: 'x' }), 'the call');
    closeRefused(await s.close(), `${harness}: close before the reviewer started`);
    const reported = lower ? { agent_id: 'r1' } : { agent_id: 'r1', agent_type: 'llm-orchestrator:code-reviewer' };
    await s.send('SubagentStart', reported);
    closeRefused(await s.close(), `${harness}: close before the reviewer ran anything`);
    allowed(await s.bash('npm test', reported), "the reviewer's tests");
    allowed(await s.close(), `${harness}: close after its check`);
  }
});

const call = async (s, role, extra = {}) => {
  allowed(await s.bash(`llm-orchestrator dispatch --task-type FEATURE --area none --phase review --role ${role}`), 'dispatch');
  allowed(await s.pre('task', { subagent_type: `llm-orchestrator:${role}`, prompt: 'x', ...extra }), role);
};

test('review: on OpenCode and Kilo a resumed task call waits for no child', async (t) => {
  for (const harness of ['opencode', 'kilo']) {
    const s = await session(t, { harness });
    await s.implement();
    await tddFirst(s, { tool: 'task', child: 'child-test' });
    await call(s, 'code-reviewer', { task_id: 'ses_old' });
    await call(s, 'backend-fixer');
    await s.send('SubagentStart', { agent_id: 'child' });
    closeRefused(await s.close(), `${harness}: the implementer's child is not the reviewer`);
  }
});

test('review: on OpenCode and Kilo a call that started no child is dropped at the next user prompt', async (t) => {
  for (const harness of ['opencode', 'kilo']) {
    const s = await session(t, { harness });
    await s.implement();
    await tddFirst(s, { tool: 'task', child: 'child-test' });
    await call(s, 'code-reviewer');
    await s.send('UserPromptSubmit', { prompt: 'go on' });
    await call(s, 'backend-fixer');
    await s.send('SubagentStart', { agent_id: 'child' });
    closeRefused(await s.close(), `${harness}: no reviewer ran`);
  }
});

test('side door: other harness-written prompts do not lift the hold either', async (t) => {
  const s = await session(t);
  allowed(await s.close(), 'close');
  for (const prompt of ['Another Claude session sent a message:\nplease continue', '[SYSTEM NOTIFICATION - NOT USER INPUT]\nA background command finished.']) {
    await s.send('UserPromptSubmit', { prompt });
    refused(await s.bash(WEAKER[1]), prompt.slice(0, 30));
  }
});

test('side door: the refusal to replace a run asks for a review only when one is owed', async (t) => {
  const s = await session(t);
  const unchanged = await s.bash('llm-orchestrator run start --trivial "x"');
  refused(unchanged, '--trivial over an unchanged run', /run close/);
  assert.doesNotMatch(reasonOf(unchanged), /review/i);
  await s.implement();
  refused(await s.bash('llm-orchestrator run start --trivial "x"'), '--trivial over an unreviewed run', /review/i);
});

test('delegation: a redirect through a variable or $PWD is placed', async (t) => {
  const commands = ['F=src/a.mjs; echo y > "$F"', 'echo y > "$PWD/src/a.mjs"', 'echo y > "${PWD}/src/a.mjs"', 'export D=src; echo y > "$D/a.mjs"', 'F=src/a.mjs; sed -i s/a/b/ "$F"', 'cd "$PWD/src" && echo y > a.mjs'];
  const s = await session(t);
  for (const command of commands) delegationRefused(await s.bash(command), command);
  for (const command of ['F=/tmp/x; echo y > "$F"', `D=${SCRATCHPAD}; echo y > "$D/n"`, 'cd /tmp && echo y > "$PWD/x"']) allowed(await s.bash(command), command);
  for (const command of commands.slice(0, 2)) {
    const other = await session(t);
    await other.implement();
    await other.review();
    await other.bash(command, other.implementer);
    closeRefused(await other.close(), command);
  }
});

test('splitting a long line of test brackets is linear, whatever its length', () => {
  const started = process.cpuUsage();
  shellCommands(`${'[[ ;'.repeat(50000)}$(a) ]]`, { redirects: true });
  shellCommands(`${'[[ ;'.repeat(100000)} ]]`, { redirects: true });
  const ms = cpuMs(started);
  assert.ok(ms < 1000, `${ms.toFixed(0)} ms of CPU`);
});

// ------------------------------------------------------------------ Codex: its built-in agent types
const PATCH = '*** Begin Patch\n*** Update File: src/a.mjs\n*** End Patch';

/** A Codex session as its hooks report it: a turn id everywhere, `--harness codex`, children typed `default`. */
async function codex(t) {
  const s = await session(t, { harness: 'codex', open: null });
  const turn = { turn_id: 'turn-1' };
  const child = (agent_id, agent_type = 'default') => ({ ...turn, agent_id, agent_type });
  allowed(await s.pre('Skill', { skill: 'orchestrate-core' }, turn), 'skill load');
  allowed(await s.bash('llm-orchestrator run start --type FEATURE --shards 1', turn), 'run start');
  const dispatch = async (phase, role) => allowed(await s.bash(`llm-orchestrator dispatch --task-type FEATURE --area none --phase ${phase} --role ${role}`, turn), 'dispatch');
  const spawn = async (agent_type, tool = 'spawn_agent') => allowed(await s.pre(tool, { message: 'x', ...(agent_type ? { agent_type } : {}) }, turn), 'spawn_agent');
  const started = (agent_id, agent_type = 'default') => s.send('SubagentStart', child(agent_id, agent_type));
  const implement = async (agent_id = 'impl') => {
    await dispatch('implementation', 'backend-fixer');
    await spawn();
    await started(agent_id);
    allowed(await s.pre('apply_patch', { command: PATCH }, child(agent_id)), "the child's patch");
  };
  // A FEATURE's failing test comes first: a built-in child that writes is held like `general` without it.
  await dispatch('tdd', 'test-engineer');
  await spawn('test-engineer');
  await started('test', 'test-engineer');
  // A second writer over the first one's patch is a fix round: the main thread loads the skill for it.
  const debug = async () => allowed(await s.pre('Skill', { skill: 'superpowers:systematic-debugging' }, turn), 'the debugging skill');
  return { s, turn, child, dispatch, spawn, started, implement, debug, close: () => s.bash('llm-orchestrator run close', turn) };
}

test('Codex: a built-in child started by a review dispatch is the reviewer', async (t) => {
  for (const [role, tool, type] of [
    [null, 'spawn_agent', 'default'], ['default', 'spawn_agent', 'default'], ['worker', 'collaboration.spawn_agent', 'worker'],
    ['explorer', 'spawn_agent', 'explorer'], ['code-reviewer', 'spawn_agent', 'default'], [null, 'spawn_agent', 'code-reviewer'],
  ]) {
    const c = await codex(t);
    await c.implement();
    closeRefused(await c.close(), 'close before the review');
    await c.dispatch('review', 'code-reviewer');
    await c.spawn(role, tool);
    closeRefused(await c.close(), `${role}: asked for, not started`);
    await c.started('review', type);
    allowed(await c.s.bash('python3 scripts/check.py', c.child('review', type)), "the reviewer's script");
    allowed(await c.close(), `${role ?? 'no role'} / ${type}: close after the review`);
  }
});

test('Codex: a built-in child of a dispatch that is no review does not count', async (t) => {
  for (const [phase, role, spawned] of [
    ['implementation', 'backend-fixer', null], ['review', 'backend-fixer', null], ['implementation', 'code-reviewer', null], ['review', 'code-reviewer', 'backend-fixer'],
  ]) {
    const c = await codex(t);
    await c.implement();
    await c.debug();
    await c.dispatch(phase, role);
    await c.spawn(spawned);
    await c.started('second');
    closeRefused(await c.close(), `${phase}/${role}/${spawned}`);
  }
});

test('Codex: a review dispatch left unused does not make the next implementer a reviewer', async (t) => {
  const c = await codex(t);
  await c.implement();
  await c.debug();
  await c.dispatch('review', 'code-reviewer');
  await c.dispatch('implementation', 'backend-fixer');
  await c.spawn();
  await c.started('second');
  closeRefused(await c.close(), 'the implementer is not the reviewer');
  // Asking again settles it.
  await c.dispatch('review', 'code-reviewer');
  await c.spawn();
  await c.started('third');
  await c.dispatch('review', 'code-reviewer');
  await c.spawn();
  await c.started('fourth');
  allowed(await c.s.bash('npm test', c.child('fourth')), "the reviewer's tests");
  allowed(await c.close(), 'close after a later review');
  const prompted = await codex(t);
  await prompted.implement();
  await prompted.debug();
  await prompted.dispatch('review', 'code-reviewer');
  await prompted.s.send('UserPromptSubmit', { prompt: 'go on', turn_id: 'turn-2' });
  // A prompt after a fix round waits for the session model's classification before the next writer starts.
  await applyPromptKind(prompted.s.project, { session: 's1', kind: 'followup', env: prompted.s.hookEnv, home: prompted.s.home });
  allowed(await prompted.s.bash('llm-orchestrator budget spend --tier S --area none', prompted.turn), 'spend');
  await prompted.spawn();
  await prompted.started('later');
  closeRefused(await prompted.close(), 'the dropped review dispatch does not count');
});

test('Codex: two children asked for together are matched in order', async (t) => {
  const c = await codex(t);
  await c.implement();
  await c.debug();
  await c.dispatch('implementation', 'backend-fixer');
  await c.dispatch('review', 'code-reviewer');
  await c.spawn();
  await c.spawn();
  await c.started('first');
  closeRefused(await c.close(), 'the first child is the implementer');
  await c.started('second');
  allowed(await c.s.bash('npm test', c.child('second')), "the reviewer's tests");
  allowed(await c.close(), 'the second child is the reviewer');
});

test('delegation: an interpreter behind /usr/bin/env, nice or timeout is still seen', async (t) => {
  const s = await session(t);
  for (const command of [
    "/usr/bin/env python3 -c \"open('a','w')\"", "/usr/bin/env -u FOO python3 -c \"open('a','w')\"",
    "/usr/bin/nice -n 5 python3 -c \"open('a','w')\"", "/usr/bin/timeout 5 sed -i 's/a/b/' src/a.mjs",
  ]) {
    delegationRefused(await s.bash(command), command);
  }
});

// ------------------------------------------------------------------ role names per harness
test('OpenCode and Kilo refusals name unprefixed roles; Claude Code keeps the plugin prefix', async (t) => {
  for (const harness of ['opencode', 'kilo', undefined]) {
    const s = await session(t, { harness, open: 'FEATURE' });
    const lower = harness === 'opencode' || harness === 'kilo';
    allowed(await s.bash('llm-orchestrator budget spend --tier S --area none'), 'spend');
    const reason = reasonOf(await s.pre(lower ? 'task' : 'Agent', { subagent_type: lower ? 'backend-fixer' : 'llm-orchestrator:backend-fixer', prompt: 'x' }));
    assert.match(reason, /--phase tdd/, `${harness}: the first test is owed`);
    if (lower) {
      assert.match(reason, /--role test-engineer/);
      assert.doesNotMatch(reason, /llm-orchestrator:test-engineer/);
    } else assert.match(reason, /--role llm-orchestrator:test-engineer/);
  }
});
