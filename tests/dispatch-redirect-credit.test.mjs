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
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { decide, emptySession, handleHook, normalizePayload, parseDispatchFacts, parseRoutingCalls, parseRunCommand, shellCommands } from '../lib/flow-gate.mjs';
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

async function rig(t) {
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
  const tool = (tool_name, tool_input) => send('PreToolUse', { tool_name, tool_input });
  const shell = (command) => tool('Bash', { command });
  const file = requestPath(root, 's1');
  await send('UserPromptSubmit', { prompt: SIMPLE });
  assert.equal(denied(await tool('Skill', { skill: 'orchestrate-core' })), null, 'the skill loads');
  assert.equal(denied(await shell('llm-orchestrator run start --type FEATURE --shards 2')), null, 'the FEATURE run opens');
  return {
    shell,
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
