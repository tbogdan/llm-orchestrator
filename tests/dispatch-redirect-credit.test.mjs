// A `dispatch` with a shell redirection earns routing credit (RED-phase spec).
//
// Real session (plugin 1.12.22): the model ran `node <cli> dispatch ... 2>&1`, the gate kept the word `2>&1` in the
// argument list, `dispatchArgsRefusal` answered `Unknown option 2>&1`, `refusedDispatch` voided the call, and the next
// subagent start was refused with the generic "cost-effective routing is enforced" text. The shell removes redirections
// before the CLI sees them, so the gate must too. A word inside quotes is an argument, never a redirection.
//
// Rows R1..R9 are in the test names. Rows are driven through `parseRoutingCalls`, `parseRunCommand`,
// `parseDispatchFacts` and, end to end, `handleHook` in a real temporary project (the PreToolUse path that answers
// "unrouted"). Nothing here pins how the implementation keeps the refusal reason between two hook calls.
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { decide, emptySession, handleHook, joinedCommands, normalizePayload, parseDispatchFacts, parseRoutingCalls, parseRunCommand, routingDenialFor, shellCommands } from '../lib/flow-gate.mjs';
import { requestPath } from '../lib/request-file.mjs';
import { skippableIds } from '../lib/tool-use.mjs';
import { dispatchArgsRefusal } from '../lib/vocabulary.mjs';

const CLI = '/x/llm-orchestrator.mjs';
const DISPATCH = 'dispatch --task-type FEATURE --phase tdd --role test-engineer --area payments';
const ONE = { route: 1, decide: 1, spend: 1 };
const NONE = { route: 0, decide: 0, spend: 0 };
/** The counts the credit rests on (the other counters stay as they are). */
const credit = (command) => { const { route, decide, spend } = parseRoutingCalls(command); return { route, decide, spend }; };

// ---------------------------------------------------------------------------------------------------------------------
// R1: every redirection form leaves the credit as it is without it
// ---------------------------------------------------------------------------------------------------------------------

const REDIRECTIONS = ['2>&1', '2>/dev/null', '> /dev/null', '>/dev/null 2>&1', '&> out.log', '>> log', '< /dev/null', '1>&2', '2>&1 | head -3', '2>&1 | grep -E x', '2>&1 | tail -20'];

for (const redirection of REDIRECTIONS) {
  test(`R1: a dispatch followed by \`${redirection}\` is credited once, as without it`, () => {
    const command = `node ${CLI} ${DISPATCH} ${redirection}`;
    assert.deepEqual(credit(command), ONE);
    assert.deepEqual(parseRoutingCalls(command), parseRoutingCalls(`node ${CLI} ${DISPATCH}`), 'every counter, not only the three');
  });
}

for (const redirection of ['2>/dev/null', '2>&1', '> /dev/null', '< /dev/null', '>/dev/null 2>&1', '1>&2', '>> log']) {
  test(`R1: a \`${redirection}\` in the middle of the options leaves the options whole`, () => {
    const command = `node ${CLI} dispatch --task-type FEATURE ${redirection} --phase tdd --role test-engineer --area payments`;
    assert.deepEqual(credit(command), ONE);
    assert.deepEqual(parseRoutingCalls(command), parseRoutingCalls(`node ${CLI} ${DISPATCH}`));
  });
}

test('R1: a redirected dispatch behind `cd dir &&`, a VAR=cli; node $VAR, `rtk proxy node` and a quoted $VAR is credited', () => {
  const forms = [
    `cd /tmp/project && node ${CLI} ${DISPATCH} 2>&1`,
    `cd /tmp/project && node ${CLI} ${DISPATCH} 2>&1 | head -3`,
    `B=${CLI}; node $B ${DISPATCH} 2>&1`,
    `B=${CLI}; node "$B" ${DISPATCH} 2>/dev/null`,
    `rtk proxy node ${CLI} ${DISPATCH} 2>&1`,
    `rtk proxy node ${CLI} ${DISPATCH} >/dev/null 2>&1`,
  ];
  for (const command of forms) assert.deepEqual(credit(command), ONE, command);
});

// ---------------------------------------------------------------------------------------------------------------------
// R2: a literal-list loop
// ---------------------------------------------------------------------------------------------------------------------

test('R2: a `for` over a literal list with a redirected dispatch credits once per item', () => {
  const loop = (tail) => `for t in a b; do node ${CLI} ${DISPATCH}${tail}; done`;
  assert.deepEqual(credit(loop('')), { route: 2, decide: 2, spend: 2 }, 'control: the loop without a redirection');
  assert.deepEqual(credit(loop(' 2>&1 | head -1')), { route: 2, decide: 2, spend: 2 });
  assert.deepEqual(credit(loop(' 2>/dev/null')), { route: 2, decide: 2, spend: 2 });
  assert.deepEqual(credit(`for t in a b c; do\n  node ${CLI} ${DISPATCH} 2>&1 | head -1\ndone`), { route: 3, decide: 3, spend: 3 });
});

// ---------------------------------------------------------------------------------------------------------------------
// R3: budget spend and record are counted as they are today
// ---------------------------------------------------------------------------------------------------------------------

test('R3: `budget spend` and `budget record` with a redirection are counted as without it', () => {
  for (const sub of ['spend --tier S --kind task --area none', 'record --tier S --kind task --area none', 'spend --tier S --kind task']) {
    const plain = parseRoutingCalls(`node ${CLI} budget ${sub}`);
    for (const redirection of ['2>&1', '2>/dev/null', '> /dev/null', '>/dev/null 2>&1', '2>&1 | head -2']) {
      assert.deepEqual(parseRoutingCalls(`node ${CLI} budget ${sub} ${redirection}`), plain, `${sub} ${redirection}`);
    }
    assert.equal(plain.spend, 1, `control: ${sub} is one spend`);
  }
});

// ---------------------------------------------------------------------------------------------------------------------
// R4: the facts of a redirected dispatch
// ---------------------------------------------------------------------------------------------------------------------

test('R4: parseDispatchFacts reports the phase and the area of a redirected dispatch', () => {
  const plain = parseDispatchFacts(`node ${CLI} ${DISPATCH}`);
  assert.deepEqual(plain, { phases: ['tdd'], areas: ['payments'] }, 'control');
  for (const redirection of ['2>&1', '2>/dev/null', '> /dev/null', '>/dev/null 2>&1', '2>&1 | head -3']) {
    assert.deepEqual(parseDispatchFacts(`node ${CLI} ${DISPATCH} ${redirection}`), plain, redirection);
  }
  assert.deepEqual(parseDispatchFacts(`node ${CLI} dispatch --task-type FEATURE 2>/dev/null --phase tdd --role test-engineer --area payments`), plain, 'in the middle');
});

// ---------------------------------------------------------------------------------------------------------------------
// R5: a quoted word that looks like a redirection is an argument
// ---------------------------------------------------------------------------------------------------------------------

test('R5: a quoted redirection-looking value stays the value of its option: the call is credited and the value is not stripped', () => {
  // A value taken away leaves its option with none (`Missing value for --tags`) and voids the call, so credit shows it.
  const values = ["'2>&1'", "'>'", "'>>'", "'<'", "'&>'", "'2>/dev/null'", '"a > b"', "'a 2>&1 b'"];
  for (const value of values) {
    for (const flag of ['--tags', '--area-reason', '--files']) {
      const last = `node ${CLI} ${DISPATCH} ${flag} ${value}`;
      assert.deepEqual(credit(last), ONE, `${flag} ${value} at the end`);
      const first = `node ${CLI} dispatch ${flag} ${value} --task-type FEATURE --phase tdd --role test-engineer --area payments`;
      assert.deepEqual(credit(first), ONE, `${flag} ${value} first`);
    }
  }
});

test('R5: a quoted value and a real redirection in one call: the value stays, the redirection goes', () => {
  for (const redirection of ['2>&1', '2>/dev/null', '2>&1 | head -3']) {
    const command = `node ${CLI} ${DISPATCH} --tags '2>&1' ${redirection}`;
    assert.deepEqual(credit(command), ONE, command);
  }
  const facts = parseDispatchFacts(`node ${CLI} dispatch --task-type FEATURE --phase tdd --role test-engineer --area-reason "a > b" --area none 2>&1`);
  assert.deepEqual(facts, { phases: ['tdd'], areas: ['none'] });
});

// ---------------------------------------------------------------------------------------------------------------------
// R6: a dispatch the CLI really refuses earns nothing, with or without a redirection
// ---------------------------------------------------------------------------------------------------------------------

const REFUSED = {
  'an unknown option': 'dispatch --task-type FEATURE --phase tdd --role test-engineer --area none --bogus x',
  'a missing --task-type': 'dispatch --phase tdd --role test-engineer --area none',
  'an unknown phase for the type': 'dispatch --task-type FEATURE --phase nonsense --role test-engineer --area none',
};

for (const [what, args] of Object.entries(REFUSED)) {
  test(`R6: ${what} earns no credit, with and without a redirection`, () => {
    for (const redirection of ['', ' 2>&1', ' 2>/dev/null', ' >/dev/null 2>&1', ' 2>&1 | head -3']) {
      const command = `node ${CLI} ${args}${redirection}`;
      assert.deepEqual(credit(command), NONE, command);
      assert.deepEqual(parseDispatchFacts(command).phases, undefined, `${command}: no phase is reported`);
    }
  });
}

test('R6: the refusal is the CLI\'s own reading, not an artefact of the redirection', () => {
  for (const args of Object.values(REFUSED)) assert.notEqual(dispatchArgsRefusal(args.split(' ').slice(1)), null, args);
  assert.equal(dispatchArgsRefusal(DISPATCH.split(' ').slice(1)), null);
});

// ---------------------------------------------------------------------------------------------------------------------
// R7: other calls are unaffected
// ---------------------------------------------------------------------------------------------------------------------

test('R7: `run start` with a redirection parses as without it', () => {
  const plain = parseRunCommand(`node ${CLI} run start --type FEATURE --shards 3`);
  assert.ok(plain, 'control: the plain command parses');
  for (const redirection of ['2>&1', '2>/dev/null', '> /dev/null', '2>&1 | head -3']) {
    assert.deepEqual(parseRunCommand(`node ${CLI} run start --type FEATURE --shards 3 ${redirection}`), plain, redirection);
  }
});

test('R7: `route` with a redirection parses as without it', () => {
  const plain = parseRoutingCalls(`node ${CLI} route --task FEATURE`);
  assert.equal(plain.route, 1, 'control');
  for (const redirection of ['2>&1', '2>/dev/null', '> /dev/null', '2>&1 | head -3']) {
    assert.deepEqual(parseRoutingCalls(`node ${CLI} route --task FEATURE ${redirection}`), plain, redirection);
  }
});

test('R7: the plain forms keep their credit', () => {
  assert.deepEqual(credit(`node ${CLI} ${DISPATCH}`), ONE);
  assert.deepEqual(credit(`node ${CLI} ${DISPATCH} | head -3`), ONE);
  assert.deepEqual(credit(`node ${CLI} strategy decide --task-type FEATURE --phase tdd --area none`), { route: 0, decide: 1, spend: 0 });
});

// ---------------------------------------------------------------------------------------------------------------------
// The gate: a typed FEATURE run in a real temporary project (the PreToolUse path)
// ---------------------------------------------------------------------------------------------------------------------

const denied = (output) => (output?.hookSpecificOutput?.permissionDecision === 'deny' ? output.hookSpecificOutput.permissionDecisionReason : null);
const SKIP = skippableIds().filter((id) => !['review', 'delegation', 'tdd', 'advisor', 'loop_breaker', 'strategy', 'surface'].includes(id)).join(',');
const SIMPLE = 'Add a slugify(text) function to src/slug.mjs: lowercase the text and join the words with dashes. Add a test for it.';

/** `open`: the run start the rig sends (null: no run is opened). */
async function rig(t, { open = 'llm-orchestrator run start --type FEATURE --shards 2' } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'redirect-credit-'));
  const home = await mkdtemp(join(tmpdir(), 'redirect-credit-home-'));
  t.after(() => Promise.all([rm(root, { recursive: true, force: true }), rm(home, { recursive: true, force: true })]));
  await mkdir(join(root, '.git'));
  await mkdir(join(root, '.orchestrator-run'));
  let now = Date.now();
  let calls = 0;
  const env = { LLM_ORCHESTRATOR_SKIP_TOOLS: SKIP, LLM_ORCHESTRATOR_STATE: join(home, 'state') };
  const send = (hook_event_name, more = {}) => handleHook({
    payload: { hook_event_name, session_id: 's1', cwd: root, tool_use_id: `t${++calls}`, prompt_id: `p${++calls}`, ...more },
    project: root, env, home, now: (now += 1000),
  });
  // `who`: the caller's payload fields, e.g. a subagent's `agent_id` (the main thread sends none).
  const tool = (tool_name, tool_input, who = {}) => send('PreToolUse', { tool_name, tool_input, ...who });
  const shell = (command, who) => tool('Bash', { command }, who);
  const file = requestPath(root, 's1');
  await send('UserPromptSubmit', { prompt: SIMPLE });
  assert.equal(denied(await tool('Skill', { skill: 'orchestrate-core' })), null, 'the skill loads');
  if (open !== null) assert.equal(denied(await shell(open)), null, `the run opens: ${open}`);
  return {
    shell,
    /** The session's run as the gate saved it (undefined when none is open). */
    saved: async () => JSON.parse(await readFile(join(root, '.orchestrator-run', 'sessions', 's1.json'), 'utf8')).run,
    start: (role = 'test-engineer') => tool('Agent', { subagent_type: `llm-orchestrator:${role}`, model: 'sonnet', prompt: `Read ${file} first. Run one check per requirement.`, description: 'x' }),
  };
}

const ROUTED = /cost-effective routing is enforced/;

// ---------------------------------------------------------------------------------------------------------------------
// R8: end to end
// ---------------------------------------------------------------------------------------------------------------------

test('R8: control: a plain dispatch pays for the next subagent start', async (t) => {
  const r = await rig(t);
  assert.equal(denied(await r.shell(`node ${CLI} dispatch --task-type FEATURE --phase tdd --role test-engineer --area none`)), null);
  assert.equal(denied(await r.start()), null);
});

for (const tail of ['2>&1 | head -3', '2>&1', '2>/dev/null', '>/dev/null 2>&1']) {
  test(`R8: a dispatch followed by \`${tail}\` pays for the next subagent start (not refused as unrouted)`, async (t) => {
    const r = await rig(t);
    assert.equal(denied(await r.shell(`node ${CLI} dispatch --task-type FEATURE --phase tdd --role test-engineer --area none ${tail}`)), null, 'the shell call is allowed');
    const refusal = denied(await r.start());
    assert.equal(refusal, null, `the start is not denied: ${refusal}`);
  });
}

// ---------------------------------------------------------------------------------------------------------------------
// R9: the refusal names a dispatch the gate did not count
// ---------------------------------------------------------------------------------------------------------------------

const UNCOUNTED = {
  'an unknown option': ['dispatch --task-type FEATURE --phase tdd --role test-engineer --area none --bogus x', /Unknown option --bogus/],
  'a missing --task-type': ['dispatch --phase tdd --role test-engineer --area none', /dispatch needs --task-type and --phase/],
  'an unknown phase': ['dispatch --task-type FEATURE --phase nonsense --role test-engineer --area none', null],
};

for (const [what, [args, reason]] of Object.entries(UNCOUNTED)) {
  for (const redirection of ['', ' 2>&1']) {
    test(`R9: after ${what}${redirection ? ' with `2>&1`' : ''} the unrouted refusal says the dispatch was not counted, and why`, async (t) => {
      const r = await rig(t);
      assert.equal(denied(await r.shell(`node ${CLI} ${args}${redirection}`)), null, 'the shell call itself is allowed');
      const text = denied(await r.start()) ?? '';
      assert.match(text, ROUTED, 'still the routing refusal');
      assert.match(text, /not counted/);
      // The reason is the CLI's own: read from the vocabulary, never the redirection word.
      const own = reason ?? new RegExp(dispatchArgsRefusal(args.split(' ').slice(1)).split('\n')[0].replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
      assert.match(text, own);
      assert.doesNotMatch(text, /Unknown option 2>&1/);
    });
  }
}

test('R9: with no refused dispatch the refusal text is today\'s text', async (t) => {
  const r = await rig(t);
  const text = denied(await r.start()) ?? '';
  assert.match(text, ROUTED);
  assert.doesNotMatch(text, /not counted/);
});

test('R9: a refusal is named only while the run\'s last routing call is the uncounted one', async (t) => {
  const r = await rig(t);
  await r.shell(`node ${CLI} dispatch --task-type FEATURE --phase tdd --role test-engineer --area none --bogus x`);
  await r.shell(`node ${CLI} dispatch --task-type FEATURE --phase tdd --role test-engineer --area none`);
  assert.equal(denied(await r.start()), null, 'the counted dispatch pays for its start');
  const later = denied(await r.start()) ?? '';
  assert.match(later, ROUTED, 'a second start has nothing paid for it');
  assert.doesNotMatch(later, /not counted/, 'the last routing call was a counted one');
});

// ---------------------------------------------------------------------------------------------------------------------
// R10: the same class in the other calls the gate reads (a redirection among the words of `run`, `strategy`, `budget`,
// `route`) and the tokenizer rule they all rest on (`shellCommands` with `drop`)
// ---------------------------------------------------------------------------------------------------------------------

test('R10: `run start` with a redirection among its options still opens the run', () => {
  const plain = parseRunCommand(`node ${CLI} run start --type FEATURE --shards 3`);
  assert.ok(plain);
  for (const command of [
    `node ${CLI} run start 2>&1 --type FEATURE --shards 3`,
    `node ${CLI} run start --type FEATURE 2>/dev/null --shards 3`,
    `node ${CLI} run start --type FEATURE --shards 3 >/dev/null 2>&1`,
    `node ${CLI} run start --type FEATURE --shards 3 < /dev/null`,
  ]) assert.deepEqual(parseRunCommand(command), plain, command);
  assert.deepEqual(parseRunCommand(`node ${CLI} run close 2>&1`), parseRunCommand(`node ${CLI} run close`));
});

test('R10: `strategy`, `budget` and `route` read the same with a redirection between their options', () => {
  const same = (plain, redirected) => assert.deepEqual(parseRoutingCalls(redirected), parseRoutingCalls(plain), redirected);
  same(`node ${CLI} strategy explored --task-type FEATURE --phase tdd --result same`, `node ${CLI} strategy explored --task-type FEATURE --phase tdd --result 2>&1 same`);
  same(`node ${CLI} strategy decide --task-type FEATURE --phase tdd --area none`, `node ${CLI} strategy decide --task-type FEATURE 2>/dev/null --phase tdd --area none`);
  same(`node ${CLI} strategy add --task-type FEATURE --phase tdd`, `node ${CLI} strategy add --task-type FEATURE --phase tdd 2>&1 | tail -1`);
  same(`node ${CLI} budget spend --tier S --kind task --area none`, `node ${CLI} budget spend --tier S --kind task --area 2>&1 none`);
  same(`node ${CLI} route --task FEATURE --complexity SIMPLE`, `node ${CLI} route --task FEATURE --complexity 2>&1 SIMPLE`);
  assert.equal(parseRoutingCalls(`node ${CLI} budget spend --tier S --kind task --area 2>&1 none`).unarea, undefined, 'the area is none, not `2>`');
  assert.deepEqual(parseDispatchFacts(`node ${CLI} route --task FEATURE --complexity 2>&1 SIMPLE`).complexity, 'SIMPLE');
});

test('R10: the tokenizer drops what the shell takes away and nothing else', () => {
  const words = (text) => shellCommands(text, { drop: true });
  const plain = [['node', 'cli', 'a', 'b']];
  for (const redirection of ['2>&1', '>&2', '>&-', '<&0', '2>/dev/null', '>/dev/null', '> /dev/null', '2> err', '2 > err'.replace('2 > err', '2>err'), '>> log', '>>log', '>| out', '< in', '<in', '0< in', '<> rw', '&>out', '&> out', '&>>out', '>& out', '<<< text', '<<<"two words"', '>"quoted target"', '> "quoted target"']) {
    assert.deepEqual(words(`node cli a ${redirection} b`), plain, `${redirection} in the middle`);
    assert.deepEqual(words(`node cli ${redirection} a b`), plain, `${redirection} first`);
    assert.deepEqual(words(`node cli a b ${redirection}`), plain, `${redirection} last`);
  }
  assert.deepEqual(words('node cli a b 2>&1 | head -3'), [['node', 'cli', 'a', 'b'], ['head', '-3']]);
  assert.deepEqual(words('node cli a b>out c'), [['node', 'cli', 'a', 'b', 'c']], 'glued to a word');
  assert.deepEqual(words('node cli a b &> out; node cli c'), [['node', 'cli', 'a', 'b'], ['node', 'cli', 'c']]);
  assert.deepEqual(words('node cli a 2>&1\nnode cli c'), [['node', 'cli', 'a'], ['node', 'cli', 'c']], 'a target never reaches the next line');
});

test('R10: a quoted or escaped word that looks like a redirection is an argument', () => {
  const words = (text) => shellCommands(text, { drop: true });
  for (const word of ["'2>&1'", '"2>&1"', "'>'", '">"', "'>>'", "'<'", "'&>'", "'a>b'", '"a > b"', '\\>', '2\\>x']) {
    const [[, , value]] = words(`node cli ${word}`);
    assert.ok(value !== undefined, word);
    assert.deepEqual(words(`node cli ${word} x`), [['node', 'cli', value, 'x']], word);
  }
  // A quoted digit is an argument, not a descriptor: the redirection is real and the `2` stays.
  assert.deepEqual(words("node cli '2'>out a"), [['node', 'cli', '2', 'a']]);
  assert.deepEqual(words('node cli "2">out a'), [['node', 'cli', '2', 'a']]);
  // Without `drop` the redirection is left in the words, as it was.
  assert.ok(shellCommands('node cli a >/dev/null b').flat().includes('>/dev/null'));
});

// What `tools skip <id>` waives is read from the command's words: a redirection before the id must not be taken for it.
test('R10: `tools skip` names its check with a redirection among the words', () => {
  const T0 = Date.parse('2026-12-02T10:00:00Z');
  const hook = (event, extra = {}) => normalizePayload({ hook_event_name: event, session_id: 's1', cwd: '/p', ...extra });
  const bash = (command) => hook('PreToolUse', { tool_name: 'Bash', tool_input: { command } });
  // A waiver needs the user's answer to a question in the run.
  const answer = hook('PostToolUse', { tool_name: 'AskUserQuestion', tool_input: { questions: [{ question: 'q' }] }, tool_response: { answers: { q: 'yes' } } });
  const waived = (skip) => {
    let session = emptySession('s1');
    let now = T0;
    const events = [hook('UserPromptSubmit'), hook('PreToolUse', { tool_name: 'Skill', tool_input: { skill: 'orchestrate-core' } }), bash('llm-orchestrator run start --type FEATURE --shards 2'), answer, bash(skip)];
    for (const event of events) session = decide(session, { ...event, skips: new Set(skippableIds()) }, (now += 1000)).session;
    return session.run?.waived ?? [];
  };
  assert.deepEqual(waived('llm-orchestrator tools skip tdd --reason "x"'), ['tdd'], 'control');
  for (const skip of ['llm-orchestrator tools skip tdd --reason "x" 2>&1', 'llm-orchestrator tools skip 2>&1 tdd --reason "x"', 'llm-orchestrator tools skip --reason "x" 2>/dev/null tdd', 'llm-orchestrator tools skip tdd --reason "x" >/dev/null 2>&1 | head -1']) {
    assert.deepEqual(waived(skip), ['tdd'], skip);
  }
});

// ---------------------------------------------------------------------------------------------------------------------
// R11: a dispatch chained with other commands in a Bash call the gate refuses never runs, so it is not credited: the
// dispatch output, the refusal of that Bash call and the next subagent refusal each say to run it alone
// ---------------------------------------------------------------------------------------------------------------------

const ALONE = /only command in its Bash call/;
const PLAIN = `node ${CLI} dispatch --task-type FEATURE --phase tdd --role test-engineer --area none`;
// Said only when the run's last `dispatch` sat on a refused line; the general sentence on chaining is another one.
const DROPPED = /Your last `dispatch` was not counted: it was chained with other commands in a Bash call that was refused, so it never ran/;
const CREDIT = /credit:|only command in its Bash call/;

test('R11: the dispatch output ends with one line saying to run it as the only command in its Bash call', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'chained-dispatch-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, '.git'));
  const bin = join(import.meta.dirname, '..', 'bin', 'llm-orchestrator.mjs');
  const env = { ...process.env, LLM_ORCHESTRATOR_STATE: join(root, 'state') };
  const base = ['dispatch', '--task-type', 'FEATURE', '--phase', 'tdd', '--role', 'test-engineer', '--area', 'none'];
  const run = (...more) => spawnSync(process.execPath, [bin, ...base, ...more], { cwd: root, env, encoding: 'utf8' });
  // A dry run and the JSON output are no dispatch the gate counts on the screen: neither carries the line.
  const dry = run('--dry-run');
  assert.equal(dry.status, 0, dry.stderr);
  assert.ok(dry.stdout.trim() !== '', 'control: the dry run prints its brief');
  assert.doesNotMatch(dry.stdout, CREDIT, dry.stdout);
  const json = run('--json');
  assert.equal(json.status, 0, json.stderr);
  assert.doesNotThrow(() => JSON.parse(json.stdout), 'the JSON output is JSON alone');
  assert.doesNotMatch(json.stdout, CREDIT);
  const result = run();
  assert.equal(result.status, 0, result.stderr);
  const last = result.stdout.trimEnd().split('\n').at(-1);
  assert.match(last, ALONE, last);
  assert.match(last, /chained/);
  assert.match(last, /^[\x20-\x7e]+$/, 'ASCII');
  assert.equal(result.stdout.split('credit:').length - 1, 1, 'said once');
});

test('R11: a dispatch chained with a refused change is not credited, and both refusals say to run it alone', async (t) => {
  const r = await rig(t);
  const line = denied(await r.shell(`${PLAIN} && echo hi > src/slug.mjs`)) ?? '';
  assert.match(line, /^Change refused/, 'control: the line is refused for its change');
  assert.match(line, /dispatch/);
  assert.match(line, ALONE, line);
  const text = denied(await r.start()) ?? '';
  assert.match(text, ROUTED);
  assert.match(text, DROPPED, text);
  assert.match(text, ALONE);
  // Run alone, it pays for the start; the cause is not named again after that.
  assert.equal(denied(await r.shell(PLAIN)), null);
  assert.equal(denied(await r.start()), null);
  const later = denied(await r.start()) ?? '';
  assert.doesNotMatch(later, /chained with other commands in a Bash call that was refused/);
});

test('R11: a refused line with no dispatch on it says nothing of one', async (t) => {
  const r = await rig(t);
  const line = denied(await r.shell('echo hi > src/slug.mjs')) ?? '';
  assert.match(line, /^Change refused/);
  assert.doesNotMatch(line, ALONE);
  // No dispatch was dropped: the next refusal names no such cause.
  const next = denied(await r.start()) ?? '';
  assert.match(next, ROUTED);
  assert.doesNotMatch(next, DROPPED, next);
});

test('R11: the routing refusal says a dispatch chained with other commands is not credited when its call is refused', async (t) => {
  const r = await rig(t);
  const text = denied(await r.start()) ?? '';
  assert.match(text, ROUTED);
  assert.match(text, /chained with other commands/);
  assert.match(text, ALONE);
  // The general sentence, with no dispatch dropped: not the one naming the run's last dispatch.
  assert.doesNotMatch(text, DROPPED, text);
});

test('R11: after two refused starts, a chained refused line makes the next refusal full and names the cause', async (t) => {
  const r = await rig(t);
  const FULL = /^Subagent not started: cost-effective routing is enforced\. /;
  assert.match(denied(await r.start()) ?? '', FULL, 'the first refusal is full');
  const short = denied(await r.start()) ?? '';
  assert.match(short, /2 starts refused since the last counted dispatch/, short);
  assert.ok(short.length < 400, 'the second is short');
  assert.match(denied(await r.shell(`${PLAIN} && echo hi > src/slug.mjs`)) ?? '', /^Change refused/, 'control: the line is refused');
  const text = denied(await r.start()) ?? '';
  assert.match(text, FULL, text);
  assert.match(text, DROPPED, text);
  assert.doesNotMatch(text, /starts refused since the last counted dispatch/);
  const after = denied(await r.start()) ?? '';
  assert.ok(after.length < 400, `short again: the cause is said once (${after})`);
  assert.doesNotMatch(after, DROPPED);
});

// ---------------------------------------------------------------------------------------------------------------------
// R12: the refusal names only the run's last dispatch: one dropped on a refused line or one the CLI refused, never both
// ---------------------------------------------------------------------------------------------------------------------

const BOGUS = `${PLAIN} --bogus x`;
const CHAINED = `${PLAIN} && echo hi > src/slug.mjs`;
const CLI_REFUSED = /the CLI refuses it/;
const notCounted = (text) => text.split('Your last `dispatch` was not counted').length - 1;

test('R12a: a dispatch dropped on a refused line after one the CLI refused names the drop alone', async (t) => {
  const r = await rig(t);
  assert.equal(denied(await r.shell(BOGUS)), null, 'control: the CLI-refused call itself is allowed');
  assert.match(denied(await r.shell(CHAINED)) ?? '', /^Change refused/, 'control: the chained line is refused');
  const text = denied(await r.start()) ?? '';
  assert.match(text, ROUTED);
  assert.match(text, DROPPED, text);
  assert.doesNotMatch(text, CLI_REFUSED, text);
  assert.doesNotMatch(text, /Unknown option --bogus/, text);
  assert.equal(notCounted(text), 1, text);
});

test('R12h: after a drop, the same CLI refusal as before it is a new cause: the next refusal is full and names it', async (t) => {
  const r = await rig(t);
  const FULL = /^Subagent not started: cost-effective routing is enforced\. /;
  assert.equal(denied(await r.shell(BOGUS)), null);
  assert.match(denied(await r.start()) ?? '', FULL, 'the first refusal is full');
  assert.ok((denied(await r.start()) ?? '').length < 400, 'control: the second is short');
  assert.match(denied(await r.shell(CHAINED)) ?? '', /^Change refused/);
  assert.match(denied(await r.start()) ?? '', DROPPED, 'the drop is named once');
  assert.equal(denied(await r.shell(BOGUS)), null);
  const text = denied(await r.start()) ?? '';
  assert.match(text, FULL, text);
  assert.match(text, /Unknown option --bogus/, text);
  assert.doesNotMatch(text, DROPPED, text);
});

test('R12b: a dispatch the CLI refused after one dropped on a refused line names the CLI refusal alone', async (t) => {
  const r = await rig(t);
  assert.match(denied(await r.shell(CHAINED)) ?? '', /^Change refused/, 'control: the chained line is refused');
  assert.equal(denied(await r.shell(BOGUS)), null);
  const text = denied(await r.start()) ?? '';
  assert.match(text, ROUTED);
  assert.match(text, /Unknown option --bogus/, text);
  assert.match(text, CLI_REFUSED, text);
  assert.doesNotMatch(text, DROPPED, text);
  assert.equal(notCounted(text), 1, text);
});

test('R12c: a counted dispatch clears both causes, after a CLI refusal and a drop', async (t) => {
  const r = await rig(t);
  assert.equal(denied(await r.shell(BOGUS)), null);
  assert.match(denied(await r.shell(CHAINED)) ?? '', /^Change refused/);
  assert.equal(denied(await r.shell(PLAIN)), null);
  assert.equal(denied(await r.start()), null, 'the counted dispatch pays for its start');
  const later = denied(await r.start()) ?? '';
  assert.match(later, ROUTED);
  assert.equal(notCounted(later), 0, later);
  assert.doesNotMatch(later, CLI_REFUSED);
});

test('R12d: a refused line with a lone dispatch on it is no chained drop', async (t) => {
  const r = await rig(t);
  const command = `${PLAIN} > src/slug.mjs`;
  assert.equal(joinedCommands(command).commands.length, 1, 'control: one command on the line');
  const line = denied(await r.shell(command));
  assert.notEqual(line, null, 'control: the line is refused');
  assert.match(line ?? '', /^Change refused/);
  const text = denied(await r.start()) ?? '';
  assert.match(text, ROUTED);
  assert.doesNotMatch(text, DROPPED, text);
});

test('R12e: the renderer never says both causes, even from a state that holds both', () => {
  const text = routingDenialFor('llm-orchestrator', { taskType: 'FEATURE', refusal: 'Unknown option --bogus', dropped: true });
  assert.equal(notCounted(text), 1, text);
  assert.match(text, DROPPED);
  assert.doesNotMatch(text, CLI_REFUSED, text);
});

test('R12f: a CLI-refused dispatch dropped on a refused line replaces an older CLI refusal', async (t) => {
  const r = await rig(t);
  assert.equal(denied(await r.shell(`node ${CLI} dispatch --phase tdd --role test-engineer --area none`)), null);
  assert.match(denied(await r.shell(`${BOGUS} && echo hi > src/slug.mjs`)) ?? '', /^Change refused/, 'control: the chained line is refused');
  const text = denied(await r.start()) ?? '';
  assert.match(text, ROUTED);
  assert.match(text, DROPPED, text);
  assert.doesNotMatch(text, /dispatch needs --task-type and --phase/, text);
  assert.doesNotMatch(text, CLI_REFUSED, text);
  assert.equal(notCounted(text), 1, text);
});

test('R12g: a dry run chained on a refused line is no dispatch: the older CLI refusal stays the named cause', async (t) => {
  const r = await rig(t);
  assert.equal(denied(await r.shell(BOGUS)), null);
  assert.match(denied(await r.shell(`${PLAIN} --dry-run && echo hi > src/slug.mjs`)) ?? '', /^Change refused/, 'control: the chained line is refused');
  const text = denied(await r.start()) ?? '';
  assert.match(text, /Unknown option --bogus/, text);
  assert.doesNotMatch(text, DROPPED, text);
  assert.equal(notCounted(text), 1, text);
});

// ---------------------------------------------------------------------------------------------------------------------
// R13: every guard on the drop (`noteDropped`), on the notes a refused chained line carries (`CHAINED_CLOSE_NOTE`,
// `CHAINED_DISPATCH_NOTE`) and on the clearing rule (`noteRefusal`): a dispatch the CLI accepts, credited or not, takes
// `refused_dispatch` away; any dispatch that ran, accepted or refused by the CLI, takes `dropped_dispatch` away; a dry
// run or a usage-only call touches neither
// ---------------------------------------------------------------------------------------------------------------------

const SUB = { agent_id: 'impl-1', agent_type: 'llm-orchestrator:backend-fixer' };
// A write to the gate's own state is refused for every caller, a subagent and a session with no run or a trivial one
// included, so it makes a refused chained line where a change to `src/` would not be refused.
const STATE = '.orchestrator-run/sessions/s1.json';
const OWN_STATE = /flow gate's own state/;
const GATED = `${PLAIN} && echo hi > ${STATE}`;
const DISPATCH_NOTE = /Nothing on this line ran, the `dispatch` on it included/;
const CLOSE_NOTE = /Nothing on this line ran: the whole command was refused, the commands chained with `run close` included/;
const count = (text, re) => text.split(re).length - 1;
// The CLI by its bare name: with no run open, the line that opens one passes only in that plain form.
const BARE_BOGUS = 'llm-orchestrator dispatch --task-type FEATURE --phase tdd --role test-engineer --area none --bogus x';

for (const tail of [' && echo ok', ' | head -3']) {
  test(`R13 (deny guard): an allowed \`dispatch${tail}\` line is no drop`, async (t) => {
    const r = await rig(t);
    assert.equal(denied(await r.shell(`${PLAIN}${tail}`)), null, 'control: the line is allowed');
    assert.equal((await r.saved()).dropped_dispatch, undefined);
    assert.equal(denied(await r.start()), null, 'its credit pays for the start');
    const text = denied(await r.start()) ?? '';
    assert.match(text, ROUTED);
    assert.doesNotMatch(text, DROPPED, text);
  });
}

test('R13 (deny guard): a CLI-refused dispatch chained on an allowed line stays a CLI refusal, not a drop', async (t) => {
  const r = await rig(t);
  assert.equal(denied(await r.shell(`${BOGUS} && echo ok`)), null, 'control: the line is allowed');
  const run = await r.saved();
  assert.equal(run.dropped_dispatch, undefined);
  assert.match(run.refused_dispatch ?? '', /Unknown option --bogus/);
  const text = denied(await r.start()) ?? '';
  assert.match(text, /Unknown option --bogus/, text);
  assert.match(text, CLI_REFUSED, text);
  assert.doesNotMatch(text, DROPPED, text);
});

test('R13 (subagent guards): a subagent refused on a chained dispatch line leaves no drop and gets no dispatch note', async (t) => {
  const r = await rig(t);
  assert.equal(denied(await r.shell(BOGUS)), null, 'the main thread\'s last dispatch: one the CLI refused');
  const before = await r.saved();
  assert.match(before.refused_dispatch ?? '', /Unknown option --bogus/, 'control');
  const line = denied(await r.shell(GATED, SUB)) ?? '';
  assert.match(line, OWN_STATE, 'control: the line is refused for the subagent');
  assert.doesNotMatch(line, DISPATCH_NOTE, line);
  const after = await r.saved();
  assert.equal(after.dropped_dispatch, undefined);
  assert.equal(after.refused_dispatch, before.refused_dispatch, 'the main thread\'s CLI refusal stays its last dispatch');
  assert.equal(after.unrouted_attempt, before.unrouted_attempt);
  // The same line from the main thread drops its dispatch and says so.
  const main = denied(await r.shell(GATED)) ?? '';
  assert.match(main, OWN_STATE);
  assert.equal(count(main, DISPATCH_NOTE), 1, main);
  assert.equal((await r.saved()).dropped_dispatch, true);
});

test('R13 (run guard): a refused chained dispatch line with no run open says the note and leaves no drop', async (t) => {
  const r = await rig(t, { open: null });
  const line = denied(await r.shell(GATED)) ?? '';
  assert.match(line, OWN_STATE, 'control: the line is refused with no run open');
  // The note rests on the line alone: nothing on it ran, whatever the run state.
  assert.equal(count(line, DISPATCH_NOTE), 1, line);
  assert.equal((await r.saved()) ?? null, null, 'control: no run is open');
  assert.equal(denied(await r.shell('llm-orchestrator run start --type FEATURE --shards 2')), null, 'a run opens');
  const text = denied(await r.start()) ?? '';
  assert.match(text, ROUTED);
  assert.doesNotMatch(text, DROPPED, text);
});

test('R13 (trivial guard): a refused chained dispatch line in a trivial run leaves no drop', async (t) => {
  const r = await rig(t, { open: 'llm-orchestrator run start --trivial "typo"' });
  const before = await r.saved();
  assert.equal(before.trivial, true, 'control: a trivial run');
  assert.match(denied(await r.shell(GATED)) ?? '', OWN_STATE, 'control: the line is refused');
  const run = await r.saved();
  assert.equal(run.dropped_dispatch, undefined);
  assert.equal(run.unrouted_attempt, before.unrouted_attempt);
});

test('R13 (close precedence): a refused line chaining `run close` with a dispatch says the close note once and no dispatch note', async (t) => {
  const r = await rig(t);
  for (const command of [`${PLAIN} && llm-orchestrator run close && echo hi > ${STATE}`, `llm-orchestrator run close; ${PLAIN} && echo hi > ${STATE}`]) {
    const line = denied(await r.shell(command)) ?? '';
    assert.match(line, OWN_STATE, `control: refused: ${command}`);
    assert.equal(count(line, CLOSE_NOTE), 1, `${command}: ${line}`);
    assert.equal(count(line, DISPATCH_NOTE), 0, `${command}: ${line}`);
  }
});

test('R13 (close note): only a refused line that chains other commands with `run close` carries the close note', async (t) => {
  const r = await rig(t);
  for (const command of [`llm-orchestrator run close && echo hi > ${STATE}`, `echo hi > ${STATE}; llm-orchestrator run close`, `llm-orchestrator run close | tee ${STATE}`]) {
    const line = denied(await r.shell(command)) ?? '';
    assert.match(line, OWN_STATE, `control: refused: ${command}`);
    assert.equal(count(line, CLOSE_NOTE), 1, `${command}: ${line}`);
    assert.equal(count(line, DISPATCH_NOTE), 0, `${command}: ${line}`);
  }
  const alone = `llm-orchestrator run close > ${STATE}`;
  assert.equal(joinedCommands(alone).commands.length, 1, 'control: one command on the line');
  const line = denied(await r.shell(alone)) ?? '';
  assert.match(line, OWN_STATE, 'control: a lone `run close` line is refused');
  assert.doesNotMatch(line, CLOSE_NOTE, line);
  const other = denied(await r.shell(`echo a && echo hi > ${STATE}`)) ?? '';
  assert.match(other, OWN_STATE, 'control: a refused chained line with no `run close`');
  assert.doesNotMatch(other, CLOSE_NOTE, other);
});

test('R13 (no dispatch): a refused chained line with no dispatch on it says nothing of one and leaves no drop', async (t) => {
  const r = await rig(t);
  const line = denied(await r.shell(`echo a && echo hi > ${STATE}`)) ?? '';
  assert.match(line, OWN_STATE, 'control: the line is refused');
  assert.doesNotMatch(line, DISPATCH_NOTE, line);
  assert.doesNotMatch(line, CLOSE_NOTE, line);
  assert.equal((await r.saved()).dropped_dispatch, undefined);
  assert.doesNotMatch(denied(await r.start()) ?? '', DROPPED);
});

test('R13 (no dispatch): a dry run or a usage-only call chained on a refused line gets no note and leaves no drop', async (t) => {
  const r = await rig(t);
  for (const call of [`${PLAIN} --dry-run`, `node ${CLI} dispatch --help`]) {
    const line = denied(await r.shell(`${call} && echo hi > ${STATE}`)) ?? '';
    assert.match(line, OWN_STATE, `control: refused: ${call}`);
    assert.doesNotMatch(line, DISPATCH_NOTE, `${call}: ${line}`);
    assert.equal((await r.saved()).dropped_dispatch, undefined, call);
  }
});

test('R13 (clearing rule): a dispatch the CLI accepts with no credit (no --area in FEATURE) takes the drop away', async (t) => {
  const r = await rig(t);
  assert.match(denied(await r.shell(GATED)) ?? '', OWN_STATE, 'control: the chained line is refused');
  assert.equal((await r.saved()).dropped_dispatch, true, 'control: the dispatch was dropped');
  assert.equal(denied(await r.shell(`node ${CLI} dispatch --task-type FEATURE --phase tdd --role test-engineer`)), null);
  const run = await r.saved();
  assert.equal(run.dropped_dispatch, undefined, 'it ran: it is the run\'s last dispatch now');
  assert.equal(run.refused_dispatch, undefined);
  const text = denied(await r.start()) ?? '';
  assert.notEqual(text, '', 'control: a FEATURE run owes --area, so the dispatch paid for nothing');
  assert.doesNotMatch(text, DROPPED, text);
});

test('R13 (clearing rule): a dispatch the CLI accepts with no credit also takes an older CLI refusal away', async (t) => {
  const r = await rig(t);
  assert.equal(denied(await r.shell(BOGUS)), null);
  assert.match((await r.saved()).refused_dispatch ?? '', /Unknown option --bogus/, 'control');
  assert.equal(denied(await r.shell(`node ${CLI} dispatch --task-type FEATURE --phase tdd --role test-engineer`)), null);
  assert.equal((await r.saved()).refused_dispatch, undefined);
  assert.doesNotMatch(denied(await r.start()) ?? '', /Unknown option --bogus/);
});

test('R13 (clearing rule): a dry run or a usage-only call after a drop leaves the drop named', async (t) => {
  const r = await rig(t);
  assert.match(denied(await r.shell(GATED)) ?? '', OWN_STATE, 'control: the chained line is refused');
  for (const call of [`${PLAIN} --dry-run`, `node ${CLI} dispatch --help`]) {
    assert.equal(denied(await r.shell(call)), null, `control: allowed: ${call}`);
    assert.equal((await r.saved()).dropped_dispatch, true, call);
  }
  assert.match(denied(await r.start()) ?? '', DROPPED);
});

test('R13 (clearing rule): a dry run or a usage-only call after a CLI refusal leaves the refusal named', async (t) => {
  const r = await rig(t);
  assert.equal(denied(await r.shell(BOGUS)), null);
  for (const call of [`${PLAIN} --dry-run`, `node ${CLI} dispatch --help`]) {
    assert.equal(denied(await r.shell(call)), null, `control: allowed: ${call}`);
    assert.match((await r.saved()).refused_dispatch ?? '', /Unknown option --bogus/, call);
  }
});

test('R13 (clearing rule): a subagent\'s dispatch, accepted or refused by the CLI, leaves the main thread\'s last dispatch as it was', async (t) => {
  const r = await rig(t);
  assert.equal(denied(await r.shell(BOGUS)), null);
  const before = await r.saved();
  for (const call of [PLAIN, `node ${CLI} dispatch --phase tdd --role test-engineer --area none`]) {
    await r.shell(call, SUB);
    const run = await r.saved();
    assert.equal(run.refused_dispatch, before.refused_dispatch, call);
    assert.equal(run.unrouted_attempt, before.unrouted_attempt, call);
  }
  assert.match(denied(await r.shell(GATED)) ?? '', OWN_STATE);
  await r.shell(PLAIN, SUB);
  assert.equal((await r.saved()).dropped_dispatch, true, 'a subagent\'s dispatch takes no drop away');
});

test('R13 (clearing rule): a trivial run keeps no dispatch refusal, from its opening line or after', async (t) => {
  const r = await rig(t, { open: null });
  assert.equal(denied(await r.shell(`llm-orchestrator run start --trivial "typo" && ${BARE_BOGUS}`)), null, 'control: allowed');
  const run = await r.saved();
  assert.equal(run?.trivial, true, 'control: a trivial run');
  assert.equal(run.refused_dispatch, undefined);
  await r.shell(BOGUS);
  assert.equal((await r.saved()).refused_dispatch, undefined);
});

test('R13 (clearing rule): a typed run opened on the same line as a CLI-refused dispatch keeps the refusal', async (t) => {
  const r = await rig(t, { open: null });
  assert.equal(denied(await r.shell(`llm-orchestrator run start --type FEATURE --shards 2 && ${BARE_BOGUS}`)), null, 'control: allowed');
  assert.match((await r.saved())?.refused_dispatch ?? '', /Unknown option --bogus/);
});
