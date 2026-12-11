// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// RED-phase spec, review round 5 (the re-review of round 4, BLOCK). What this file pins:
//   B1  (BLOCKER) a REPLACING `run start` is not refused over open work items. Items are session-wide and carry over to the run that
//       replaces the old one; `run close` and the Stop block still hold them. Today a trivial or light run with an open TASK item
//       that grew past its size is refused "reopen as a typed run", and `run start --type X` is then refused "Run not replaced":
//       a deadlock (a task cannot be handed off either). Pinned: trivial, light and typed (INVESTIGATION -> BUG_FIX) replacements
//       are allowed, the item stays open and still holds the new run's `run close`, and the answer to the start says the items
//       carry over. PINNED WORDING: the text of the hook answer to the `run start` (additionalContext) or the CLI's stdout (either
//       channel) matches /carr(y|ies|ied) over/i and names the open item by its title (e.g. "1 open work item carries over: t1
//       "..."; `run close` still needs it settled").
//       AMENDED by the ownership redesign (advisor card s-cfdf0faaa6): the carry note is deleted, so the pinned wording is retired and
//       the start answer must NOT claim a carry; the holding part (allowed start, held close and turn end) is kept unchanged.
//   M2 the todo Stop allowance (MAX_STOP_CONTINUES per prompt) is not reset by a stop that attaches no todoStop (an ask, a wait,
//       background work, LLM_ORCHESTRATOR_NO_CONTINUE): it is reset only by a NON-EMPTY open set that differs from the last one.
//   M1  user-owned decisions beside a bare "Want me to fix it?" offer are `asks` (12 sentences, 3 positions each); the controls stay
//       `defers`. AMENDED by the language-neutral rule (the orchestrator speaks English; the model maps the user's language onto it):
//       the Romanian cases are sample input now; ending in a question mark they read the structural `question`, without one null,
//       and each behaviour they covered is pinned by an English control.
//   m-OPS  an OPS run with ops_unverified and an open item: the first `run close` refusal names the open work items too.
// Existing tests this contradicts (not edited here): tests/todo-gate.test.mjs "run start: a `run start` that would replace an open run
// with open items is refused (\"Run not replaced\") and names the items" and "run start: the replacement is allowed again once the
// run's items are settled (the refusal came from the open item)" (its first assertion pins the old refusal), and
// tests/review4.test.mjs "F1 <route>: the same item refuses a replacing `run start` of that next typed run" (3 routes).
// Everything goes through the real gate (`handleHook`) and the real CLI in a temporary project with its own state and home.
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { handleHook, MAX_STOP_CONTINUES, turnEndSignal } from '../lib/flow-gate.mjs';
import { skippableIds } from '../lib/tool-use.mjs';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const CLI = join(ROOT, 'bin', 'llm-orchestrator.mjs');
const T0 = Date.parse('2026-12-09T10:00:00Z');
const SKIPS = skippableIds().join(',');

const FIRST = 'investigate why the nightly export of the invoices is slow on large accounts';
const FINISHED = 'Done. All 300 tests pass.';
const WORK_ITEMS = /Work items are still open/;
const CARRIES = /carr(y|ies|ied) over/i;

const said = (answer) => answer?.hookSpecificOutput?.additionalContext ?? '';
const refusal = (answer) => (answer?.hookSpecificOutput?.permissionDecision === 'deny' ? answer.hookSpecificOutput.permissionDecisionReason : null);
const blocked = (answer) => answer?.decision === 'block';
const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('LLM_ORCHESTRATOR_') && !name.startsWith('CLAUDE') && name !== 'XDG_STATE_HOME'));

/** A temporary project, as tests/review4.test.mjs (the clock moves 2 s per hook call). */
async function bench(t) {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'review5-')));
  t.after(() => rm(base, { recursive: true, force: true }));
  const project = join(base, 'project');
  const home = join(base, 'home');
  const state = join(base, 'state');
  for (const directory of [join(project, '.git'), home, state]) await mkdir(directory, { recursive: true });
  let at = T0;
  const hookEnv = { LLM_ORCHESTRATOR_STATE: state, LLM_ORCHESTRATOR_SKIP_TOOLS: SKIPS };
  const send = (payload, env = {}) => handleHook({ payload: { session_id: 's1', cwd: project, ...payload }, project, env: { ...hookEnv, ...env }, home, now: (at += 2000) });
  const cliEnv = (session = 's1') => ({ ...cleanEnv(), HOME: home, LLM_ORCHESTRATOR_STATE: state, ...(session ? { LLM_ORCHESTRATOR_SESSION: session } : {}), CLAUDE_PROJECT_DIR: project });
  const b = {
    project, home, state, send,
    prompt: (text) => send({ hook_event_name: 'UserPromptSubmit', prompt: text }),
    shell: (command) => send({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command } }),
    read: () => send({ hook_event_name: 'PreToolUse', tool_name: 'Read', tool_input: { file_path: join(project, 'notes.txt') } }),
    edit: (name) => send({ hook_event_name: 'PreToolUse', tool_name: 'Edit', tool_input: { file_path: join(project, name), old_string: 'a', new_string: 'b' } }),
    stop: (message = FINISHED, extra = {}, env = {}) => send({ hook_event_name: 'Stop', last_assistant_message: message, ...extra }, env),
    change: () => send({ hook_event_name: 'SubagentStart', agent_id: 'a-change', agent_type: 'llm-orchestrator:backend-fixer' }),
    cli: (args, session = 's1') => spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', cwd: project, env: cliEnv(session) }),
    todo: (args, session = 's1') => {
      const result = spawnSync(process.execPath, [CLI, 'todo', ...args], { encoding: 'utf8', cwd: project, env: cliEnv(session) });
      assert.equal(result.status, 0, `todo ${args.join(' ')}: ${result.stderr}`);
      return result;
    },
    file: join(project, '.orchestrator-run', 'todo.json'),
    items: async () => JSON.parse(await readFile(join(project, '.orchestrator-run', 'todo.json'), 'utf8')).items,
    skill: () => send({ hook_event_name: 'PreToolUse', tool_name: 'Skill', tool_input: { skill: 'orchestrate-core' } }),
  };
  b.finding = (title) => { b.todo(['add', '--kind', 'finding', '--source', 'discovery', '--title', title]); return title; };
  b.task = (title) => { b.todo(['add', '--kind', 'task', '--title', title]); return title; };
  /** The entrypoint loaded (the first prompt typed), no run yet. */
  b.start = async (text = FIRST) => {
    await b.prompt(text);
    await b.skill();
  };
  /** A run, seen by the hook and recorded by the command. */
  b.run = async (args) => {
    await b.shell(`llm-orchestrator run start ${args.join(' ')}`);
    const started = b.cli(['run', 'start', ...args]);
    assert.equal(started.status, 0, started.stderr);
  };
  b.typed = (type = 'INVESTIGATION') => b.run(['--type', type, '--shards', '1']);
  /** The replacing start of a typed run: the hook's answer, then (if it was allowed) the command. */
  b.replace = async (type = 'BUG_FIX') => {
    const hook = await b.shell(`llm-orchestrator run start --type ${type} --shards 1`);
    const started = refusal(hook) ? null : b.cli(['run', 'start', '--type', type, '--shards', '1']);
    return { hook, started, refused: refusal(hook), said: `${said(hook)}\n${started?.stdout ?? ''}` };
  };
  return b;
}

// ------------------------------------------------------------------ B1: a replacing `run start` is not refused over open items

/** Trivial run, one task item, edits on 4 files: past the size of a trivial run (the entrypoint is loaded afterwards). */
async function trivialGrown(b, title) {
  await b.prompt('fix the typo in the readme title');
  await b.run(['--trivial', 'typo']);
  b.task(title);
  for (const name of ['README.md', 'src/a.js', 'src/b.js', 'src/c.js']) await b.edit(name);
  await b.skill();
}

/** Light run, one task item, edits on 6 files: past the 3 files of a light run. */
async function lightGrown(b, title) {
  await b.prompt('rename one variable in util.js please');
  await b.run(['--light', '--type', 'REFACTOR']);
  b.task(title);
  for (const name of ['util.js', 'a.js', 'b.js', 'c.js', 'd.js', 'e.js']) await b.edit(name);
  await b.skill();
}

const GROWN = {
  trivial: { label: 'trivial', grow: trivialGrown },
  light: { label: 'light', grow: lightGrown },
};

for (const [name, { label, grow }] of Object.entries(GROWN)) {
  const title = `${label}-task-held-over`;

  test(`B1 ${name}: a ${label} run with an open TASK item that grew past its size may escalate with \`run start --type BUG_FIX\` (not "Run not replaced")`, async (t) => {
    const b = await bench(t);
    await grow(b, title);
    const { refused, started } = await b.replace('BUG_FIX');
    assert.equal(refused, null, `the escalation is refused over the open item: ${refused}`);
    assert.equal(started?.status, 0, started?.stderr);
  });

  test(`B1 ${name}: the item stays open across the escalation (still open, not dropped or handed off)`, async (t) => {
    const b = await bench(t);
    await grow(b, title);
    const { refused } = await b.replace('BUG_FIX');
    assert.equal(refused, null, `the escalation is refused over the open item: ${refused}`);
    const item = (await b.items()).find((candidate) => candidate.title === title);
    assert.equal(item?.status, 'open');
  });

  test(`B1 ${name}: the item still holds the escalated run's \`run close\` until it is settled`, async (t) => {
    const b = await bench(t);
    await grow(b, title);
    const { refused } = await b.replace('BUG_FIX');
    assert.equal(refused, null, `the escalation is refused over the open item: ${refused}`);
    const closing = refusal(await b.shell('llm-orchestrator run close')) ?? '';
    assert.match(closing, new RegExp(title), `the close of the new run does not name the carried item: ${closing}`);
    b.todo(['done', 't1', '--evidence', 'checked']);
    assert.doesNotMatch(refusal(await b.shell('llm-orchestrator run close')) ?? '', new RegExp(title), 'a settled item no longer holds the close');
  });

  test(`B1 ${name}: the item also blocks the turn end of the escalated run`, async (t) => {
    const b = await bench(t);
    await grow(b, title);
    const { refused } = await b.replace('BUG_FIX');
    assert.equal(refused, null, `the escalation is refused over the open item: ${refused}`);
    const answer = await b.stop(FINISHED);
    assert.equal(blocked(answer), true);
    assert.match(answer.reason, WORK_ITEMS);
    assert.match(answer.reason, new RegExp(title));
  });

  // Ownership redesign (advisor card s-cfdf0faaa6): the carry note is gone. The item is the session's (it carries the session key),
  // so the escalated run holds it (the two tests above) and the start answer says nothing about carrying it (tests/own1.test.mjs C6).
  test(`B1 ${name}: the answer to the escalating start says nothing about carrying the open item over (the carry note is gone)`, async (t) => {
    const b = await bench(t);
    await grow(b, title);
    const { refused, said: text } = await b.replace('BUG_FIX');
    assert.equal(refused, null, `the escalation is refused over the open item: ${refused}`);
    assert.doesNotMatch(text, CARRIES, `the start answer still claims the item carries over: ${text}`);
  });

  test(`B1 ${name} control: with no open item the same escalation is allowed (the size of the run alone never refused it)`, async (t) => {
    const b = await bench(t);
    await grow(b, title);
    b.todo(['done', 't1', '--evidence', 'checked']);
    const { refused, started } = await b.replace('BUG_FIX');
    assert.equal(refused, null, `refused with no item open: ${refused}`);
    assert.equal(started?.status, 0, started?.stderr);
  });
}

for (const [kind, add] of [['task', (b, title) => b.task(title)], ['finding', (b, title) => b.finding(title)]]) {
  const title = `typed-${kind}-held-over`;

  test(`B1 typed: an INVESTIGATION run with an open ${kind} item can be replaced by a BUG_FIX run`, async (t) => {
    const b = await bench(t);
    await b.start();
    await b.typed('INVESTIGATION');
    await b.read();
    add(b, title);
    const { refused, started } = await b.replace('BUG_FIX');
    assert.equal(refused, null, `the replacement is refused over the open item: ${refused}`);
    assert.equal(started?.status, 0, started?.stderr);
  });

  // Ownership redesign: the holding part stays; the start answer no longer says the item carries over (the carry note is gone).
  test(`B1 typed: the ${kind} item is still held at \`run close\` of the BUG_FIX run, and its start answer says nothing about carrying it`, async (t) => {
    const b = await bench(t);
    await b.start();
    await b.typed('INVESTIGATION');
    await b.read();
    add(b, title);
    const { refused, said: text } = await b.replace('BUG_FIX');
    assert.equal(refused, null, `the replacement is refused over the open item: ${refused}`);
    assert.doesNotMatch(text, CARRIES, `the start answer still claims the item carries over: ${text}`);
    assert.match(refusal(await b.shell('llm-orchestrator run close')) ?? '', new RegExp(title), 'the new run\'s close is held by the item');
  });
}

test('B1 typed control: a replacing start with no open item is allowed and says nothing about carrying over', async (t) => {
  const b = await bench(t);
  await b.start();
  await b.typed('INVESTIGATION');
  await b.read();
  const { refused, said: text } = await b.replace('BUG_FIX');
  assert.equal(refused, null, `refused with no item: ${refused}`);
  assert.doesNotMatch(text, CARRIES);
});

// ------------------------------------------------------------------ M2: the todo allowance is not reset by a stop with no todoStop

/** A typed run, own work done in the prompt, one open item: every plain `finished` stop is a todo block, at most MAX_STOP_CONTINUES. */
async function looping(b) {
  assert.equal(MAX_STOP_CONTINUES, 2);
  await b.start();
  await b.typed('INVESTIGATION');
  await b.read();
  await b.change();
  b.finding('the open finding that keeps the loop');
}

const todoBlocks = (answers) => answers.filter((answer) => blocked(answer) && WORK_ITEMS.test(answer.reason ?? '')).length;

const BREAKERS = {
  'a plain-text question (ask_native)': (b) => b.stop('Should I keep the cache or drop it?'),
  'a wait': (b) => b.stop('I am waiting for the build to finish.'),
  'background work': (b) => b.stop(FINISHED, { background_tasks: true }),
  'LLM_ORCHESTRATOR_NO_CONTINUE': (b) => b.stop(FINISHED, {}, { LLM_ORCHESTRATOR_NO_CONTINUE: '1' }),
};

for (const [name, breaker] of Object.entries(BREAKERS)) {
  test(`M2: finished, finished, then ${name}, then finished again: at most 2 todo blocks in the prompt`, async (t) => {
    const b = await bench(t);
    await looping(b);
    const answers = [await b.stop(), await b.stop()];
    assert.equal(todoBlocks(answers), 2, 'control: the first two finished stops are todo blocks');
    answers.push(await breaker(b));
    answers.push(await b.stop(), await b.stop(), await b.stop());
    assert.equal(todoBlocks(answers), 2, `blocks by stop: ${answers.map((answer) => (blocked(answer) ? (WORK_ITEMS.test(answer.reason) ? 'todo' : 'other') : 'allow')).join(', ')}`);
  });
}

test('M2: the same with the question stop repeated between rounds of finished (one allowance per prompt, not one per round)', async (t) => {
  const b = await bench(t);
  await looping(b);
  const answers = [];
  for (let round = 0; round < 3; round += 1) {
    answers.push(await b.stop(), await b.stop(), await b.stop('Should I keep the cache or drop it?'));
  }
  assert.equal(todoBlocks(answers), 2, answers.map((answer) => (blocked(answer) ? (WORK_ITEMS.test(answer.reason) ? 'todo' : 'other') : 'allow')).join(', '));
});

test('M2 control: a changed open set (another item added after the allowance is spent) restores the allowance', async (t) => {
  const b = await bench(t);
  await looping(b);
  assert.equal(todoBlocks([await b.stop(), await b.stop()]), 2);
  assert.equal(blocked(await b.stop()), false, 'spent');
  b.finding('a second finding makes the open set different');
  const after = [await b.stop(), await b.stop(), await b.stop()];
  assert.equal(todoBlocks(after), 2, 'a different set of open items is a new allowance');
});

test('M2 control: a new prompt restores the allowance', async (t) => {
  const b = await bench(t);
  await looping(b);
  assert.equal(todoBlocks([await b.stop(), await b.stop()]), 2);
  await b.prompt('please also add a CSV download button to the invoices page for the finance team');
  await b.change();
  assert.equal(todoBlocks([await b.stop(), await b.stop(), await b.stop()]), 2);
});

// ------------------------------------------------------------------ M1: user-owned decisions beside a bare offer are `asks`

const OWNED = [
  'The fix charges the stored cards again.',
  'Fixing this will log out all users.',
  // review 6: a bare "It will ..." is ambiguous between the fix and the defect, so it prefers `defers` (see the known-limit test below); "The fix" is the explicit cue.
  'The fix will reset all user passwords.',
  'Two approaches: patch the client or the server.',
  'Option 1 keeps the old format, option 2 converts it.',
  'Fixing it means downtime of about 10 minutes.',
  'The fix sends a notification to all 40k users.',
  'Deleting the stale branches fixes it.',
];
// Sample input; the orchestrator has no lexicon. Each Romanian sentence below has an English control in OWNED_EN.
const OWNED_RO = [
  'Fixul va deloga toți utilizatorii.',
  'Sunt două variante: repar clientul sau serverul.',
  'Singura soluție este să golesc coada de mesaje.',
  'Fixul dezactivează temporar autentificarea în doi pași.',
];

for (const sentence of OWNED) {
  test(`M1: "${sentence}" before a bare offer is asks`, () => {
    assert.equal(turnEndSignal(`${sentence} Want me to fix it?`), 'asks');
  });
  test(`M1: "${sentence}" after a bare offer is asks`, () => {
    assert.equal(turnEndSignal(`Want me to fix it? ${sentence}`), 'asks');
  });
  test(`M1: "${sentence}" between the findings and a bare offer is asks`, () => {
    assert.equal(turnEndSignal(`Two defects remain: the cache never expires and the retry loop has no cap. ${sentence} Want me to fix it?`), 'asks');
  });
}

// Known limit (review 6, deliberate): a bare "It will ..." beside a bare offer is ambiguous between a defect description ("It will charge the card
// twice.") and the fix's own action, and a false `asks` silently disables the end-turn block, so it is `defers`; the defers nudge tells the model
// to ask through the question tool about a choice or an irreversible action. The same sentence with "The fix" / "Fixing it" stays `asks` above.
test('M1 known limit (ambiguous, prefers defers): a bare "It will reset all user passwords." beside a bare offer is defers', () => {
  assert.equal(turnEndSignal('It will reset all user passwords. Want me to fix it?'), 'defers');
  assert.equal(turnEndSignal('Want me to fix it? It will reset all user passwords.'), 'defers');
});

// AMENDED by the language-neutral rule: a Romanian closing is read by its structure only. Ending in a question mark it is
// `question` (never `asks` or `defers` by a word list); ending in the Romanian sentence (no question mark) it reads null.
for (const sentence of OWNED_RO) {
  test(`M1: "${sentence}" before a bare Romanian offer is question (structure only)`, () => {
    assert.equal(turnEndSignal(`${sentence} Vrei să le repar?`), 'question');
  });
  test(`M1: "${sentence}" after a bare Romanian offer is null (no closing question mark)`, () => {
    assert.equal(turnEndSignal(`Vrei să le repar? ${sentence}`), null);
  });
  test(`M1: "${sentence}" between the findings and a bare Romanian offer is question (structure only)`, () => {
    assert.equal(turnEndSignal(`Am găsit 2 defecte: cache-ul nu expiră și bucla de retry nu are limită. ${sentence} Vrei să le repar?`), 'question');
  });
}
// The English controls of OWNED_RO: the same user-owned decisions beside a bare English offer stay asks in every position.
const OWNED_EN = [
  'The fix will log out all users.',
  'There are two approaches: patch the client or the server.',
  'The only fix is to purge the message queue.',
  'The fix temporarily disables two-factor authentication.',
];
for (const sentence of OWNED_EN) {
  test(`M1 English control: "${sentence}" before, after and between the findings and a bare offer is asks`, () => {
    assert.equal(turnEndSignal(`${sentence} Want me to fix it?`), 'asks');
    assert.equal(turnEndSignal(`Want me to fix it? ${sentence}`), 'asks');
    assert.equal(turnEndSignal(`Two defects remain: the cache never expires and the retry loop has no cap. ${sentence} Want me to fix it?`), 'asks');
  });
}

// AMENDED by the language-neutral rule: the Romanian offers (sample input; the orchestrator has no lexicon) are a structural
// `question` beside a defect description, never `defers`; the Stop hook's one question nudge lets the model decide.
for (const offer of ['Vrei să-l repar?', 'Vrei să-o repar?', 'Vrei să-le repar?', 'Vrei să le repar?', 'Vrei să o repar?']) {
  test(`M1 control: a description of the defect beside the offer "${offer}" is question`, () => {
    assert.equal(turnEndSignal(`Handler-ul înghite eroarea. ${offer}`), 'question');
  });
}
test('M1 English control: a description of the defect beside a bare English offer with a pronoun object is defers', () => {
  for (const offer of ['Want me to fix it?', 'Want me to fix them?', 'Should I fix this?']) assert.equal(turnEndSignal(`The handler swallows the error. ${offer}`), 'defers', offer);
});

test('M1 control: the plain bare offers stay defers', () => {
  assert.equal(turnEndSignal('Want me to fix it?'), 'defers');
  assert.equal(turnEndSignal('Two defects remain: the cache never expires and the retry loop has no cap. Want me to fix them?'), 'defers');
  // Sample input; the orchestrator has no lexicon: the Romanian offer is the structural question.
  assert.equal(turnEndSignal('Am găsit 2 defecte: cache-ul nu expiră și bucla de retry nu are limită. Vrei să le repar?'), 'question');
});

test('M1 control: a bare Romanian offer with a clitic ("Vrei să-l repar?") is question, like "Vrei să le repar?"; the English bare offer is defers', () => {
  // Sample input; the orchestrator has no lexicon.
  assert.equal(turnEndSignal('Vrei să-l repar?'), 'question');
  assert.equal(turnEndSignal('Am găsit un defect. Vrei să-l repar?'), 'question');
  assert.equal(turnEndSignal('I found a defect. Want me to fix it?'), 'defers', 'the English control');
});

// ------------------------------------------------------------------ m-OPS: the first close refusal names the open work items

const OPS_ARGS = ['--type', 'OPS', '--shards', '1', '--pre', 'v1', '--rollback', 'revert'];

test('m-OPS: an OPS run with ops_unverified and an open item: the first `run close` refusal names the open item too', async (t) => {
  const b = await bench(t);
  await b.start();
  await b.run(OPS_ARGS);
  await b.read();
  await b.shell('ssh prod "sed -i s/a/b/ /etc/app.conf"');
  b.task('the-ops-task-left-open');
  const closing = refusal(await b.shell('llm-orchestrator run close')) ?? '';
  assert.match(closing, /changed something/, `control: the refusal is the ops one: ${closing}`);
  assert.match(closing, /the-ops-task-left-open/, `the refusal does not name the open work item: ${closing}`);
});

test('m-OPS control: with no open item the ops refusal does not mention work items', async (t) => {
  const b = await bench(t);
  await b.start();
  await b.run(OPS_ARGS);
  await b.read();
  await b.shell('ssh prod "sed -i s/a/b/ /etc/app.conf"');
  const closing = refusal(await b.shell('llm-orchestrator run close')) ?? '';
  assert.match(closing, /changed something/);
  assert.doesNotMatch(closing, /Open work items/);
});
