// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// RED-phase spec, work-item ownership redesign (advisor strategy card s-cfdf0faaa6). The ONE rule this file pins:
//   An item blocks (the Stop work-items block, the `run close` refusal) ONLY the session whose key it carries:
//   `item.session === sessionKey(event.session)`. An unkeyed item and an item of another session are VISIBLE (intake nudge,
//   run-start brief, `todo list`) and NEVER block. `run_opened`, `todo_carried`, `todo_past` and `todo_run` take no part in any
//   blocking path; the carry code (TODO_CARRIED_KEPT, todoCarry, the carry note) is gone, so nothing ever says an item
//   "carries over" or "still needs settling".
//   On a hooked harness every item is keyed: a `todo add` Bash command run with no session key in its environment (none of
//   LLM_ORCHESTRATOR_SESSION, CLAUDE_CODE_SESSION_ID, CLAUDE_SESSION_ID) is refused by the gate's pre-tool hook, which prints the
//   prefixed command to rerun (`LLM_ORCHESTRATOR_SESSION=<id> llm-orchestrator todo add ...`). Outside hooks the CLI still accepts
//   an unkeyed item (visible only). Items are held per session whatever run opened them.
// Tests marked [control] pass on the tree this was written against (they pin behaviour the redesign keeps); every other test fails
// there for the reason its name gives. Everything goes through the real gate (`handleHook`) and the real CLI in a temporary project
// with its own state root and home.
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { access, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { handleHook } from '../lib/flow-gate.mjs';
import { sessionKey } from '../lib/request-file.mjs';
import { skippableIds } from '../lib/tool-use.mjs';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const CLI = join(ROOT, 'bin', 'llm-orchestrator.mjs');
const T0 = Date.parse('2026-12-09T10:00:00Z');
const SKIPS = skippableIds().join(',');

const FIRST = 'investigate why the nightly export of the invoices is slow on large accounts';
const NEW_REQUEST = 'please also add a CSV download button to the invoices page for the finance team';
const ROTATE_FIRST = 'fix the checkout total rounding in the cart';
const ROTATE_OTHER = 'rewrite the invoice renderer for the billing emails';
const SMALL = 'fix a typo in the readme file of the export tool please';
const FINISHED = 'Done. All 300 tests pass.';
const WORK_ITEMS = /Work items are still open/;
const OPEN_ITEMS = /Open work items/;
/** What the deleted carry note said: an item carried over to the new run, which still needed it settled. */
const HELD_CLAIM = /carr(y|ies|ied) over|still need (it|them) settled/i;

const said = (answer) => answer?.hookSpecificOutput?.additionalContext ?? answer?.systemMessage ?? '';
const refusal = (answer) => (answer?.hookSpecificOutput?.permissionDecision === 'deny' ? answer.hookSpecificOutput.permissionDecisionReason : null);
const blocked = (answer) => answer?.decision === 'block';
const todoBlocked = (answer) => blocked(answer) && WORK_ITEMS.test(answer.reason ?? '');
const everything = (answer) => JSON.stringify(answer ?? null);
const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('LLM_ORCHESTRATOR_') && !name.startsWith('CLAUDE') && name !== 'XDG_STATE_HOME'));
const describe = (answers) => answers.map((answer) => (blocked(answer) ? (WORK_ITEMS.test(answer.reason) ? 'todo' : `other: ${answer.reason?.slice(0, 50)}`) : 'allow')).join(', ');

/**
 * A temporary project with two sessions (s1, s2) as tests/review7.test.mjs: the clock moves 2 s per hook call. The hook env
 * carries no session key (as the harness's Bash environment on Codex, and the bench of the earlier rounds); `hookEnv` adds one.
 */
async function bench(t, { optOut = false } = {}) {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'own1-')));
  t.after(() => rm(base, { recursive: true, force: true }));
  const project = join(base, 'project');
  const home = join(base, 'home');
  const state = join(base, 'state');
  for (const directory of [join(project, '.git'), home, state]) await mkdir(directory, { recursive: true });
  if (optOut) await writeFile(join(project, '.orchestrator-off'), '');
  let at = T0;
  const hookEnv = { LLM_ORCHESTRATOR_STATE: state, LLM_ORCHESTRATOR_SKIP_TOOLS: SKIPS };
  const send = (payload, { session = 's1', env = {} } = {}) => handleHook({
    payload: { ...(session === null ? {} : { session_id: session }), cwd: project, ...payload }, project, env: { ...hookEnv, ...env }, home, now: (at += 2000),
  });
  const cliEnv = (session = 's1') => ({ ...cleanEnv(), HOME: home, LLM_ORCHESTRATOR_STATE: state, ...(session ? { LLM_ORCHESTRATOR_SESSION: session } : {}), CLAUDE_PROJECT_DIR: project });
  const b = {
    project, home, state, send,
    file: join(project, '.orchestrator-run', 'todo.json'),
    ledger: join(project, '.orchestrator-run'),
    prompt: (text, session = 's1') => send({ hook_event_name: 'UserPromptSubmit', prompt: text }, { session }),
    shell: (command, session = 's1', extra = {}, env = {}) => send({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command }, ...extra }, { session, env }),
    read: (session = 's1') => send({ hook_event_name: 'PreToolUse', tool_name: 'Read', tool_input: { file_path: join(project, 'notes.txt') } }, { session }),
    stop: (session = 's1', message = FINISHED) => send({ hook_event_name: 'Stop', last_assistant_message: message }, { session }),
    change: (session = 's1') => send({ hook_event_name: 'SubagentStart', agent_id: `a-change-${session}`, agent_type: 'llm-orchestrator:backend-fixer' }, { session }),
    skill: (session = 's1') => send({ hook_event_name: 'PreToolUse', tool_name: 'Skill', tool_input: { skill: 'orchestrate-core' } }, { session }),
    sessionEnd: (session = 's1') => send({ hook_event_name: 'SessionEnd', reason: 'exit' }, { session }),
    sessionStart: (session = 's1', source = 'resume') => send({ hook_event_name: 'SessionStart', source }, { session }),
    cli: (args, session = 's1') => spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', cwd: project, env: cliEnv(session) }),
    items: async () => JSON.parse(await readFile(join(project, '.orchestrator-run', 'todo.json'), 'utf8')).items,
    sessionFile: async (session = 's1') => JSON.parse(await readFile(join(project, '.orchestrator-run', 'sessions', `${session}.json`), 'utf8')),
  };
  b.todo = (args, session = 's1') => {
    const result = b.cli(['todo', ...args], session);
    assert.equal(result.status, 0, `todo ${args.join(' ')}: ${result.stderr}`);
    return result;
  };
  /** An item added through the CLI: keyed with the session named (as the prefixed command does), unkeyed with null (the CLI outside hooks). */
  b.finding = (title, session = 's1') => { b.todo(['add', '--kind', 'finding', '--source', 'discovery', '--title', title], session); return title; };
  b.start = async (text = FIRST, session = 's1') => { await b.prompt(text, session); await b.skill(session); };
  /** A run, seen by the hook and recorded by the command. */
  b.run = async (args, session = 's1') => {
    const hook = await b.shell(`llm-orchestrator run start ${args.join(' ')}`, session);
    assert.equal(refusal(hook), null, `run start ${args.join(' ')} refused: ${refusal(hook)}`);
    const started = b.cli(['run', 'start', ...args], session);
    assert.equal(started.status, 0, started.stderr);
    return { hook, started };
  };
  b.typed = (type = 'INVESTIGATION', session = 's1') => b.run(['--type', type, '--shards', '1'], session);
  /** A replacing start: the hook's answer and, when the hook lets it through, the command's output. */
  b.replace = async (type = 'BUG_FIX', session = 's1') => {
    const hook = await b.shell(`llm-orchestrator run start --type ${type} --shards 1`, session);
    const started = refusal(hook) ? null : b.cli(['run', 'start', '--type', type, '--shards', '1'], session);
    return { hook, started, refused: refusal(hook), text: `${everything(hook)}\n${started?.stdout ?? ''}\n${started?.stderr ?? ''}` };
  };
  b.close = (session = 's1') => b.shell('llm-orchestrator run close', session);
  b.threeStops = async (session = 's1') => [await b.stop(session), await b.stop(session), await b.stop(session)];
  return b;
}

const exists = (path) => access(path).then(() => true, () => false);

// ------------------------------------------------------------------ A. an item keyed with the session blocks that session

test('A1 [control]: an own keyed item blocks the turn end with own work at most 2 times per prompt, naming it; `todo done` releases it', async (t) => {
  const b = await bench(t);
  await b.start();
  await b.typed();
  await b.read();
  b.finding('own-keyed-open-item');
  await b.change();
  const answers = await b.threeStops();
  assert.equal(answers.filter(todoBlocked).length, 2, `blocks by stop: ${describe(answers)}`);
  assert.match(answers.find(todoBlocked)?.reason ?? '', /own-keyed-open-item/);
  b.todo(['done', 't1', '--evidence', 'checked']);
  await b.change();
  assert.equal(todoBlocked(await b.stop()), false, 'a settled item still blocks the turn end');
});

test('A2 [control]: an own keyed item refuses the own `run close`, naming it; `todo done` releases the close', async (t) => {
  const b = await bench(t);
  await b.start();
  await b.typed();
  await b.read();
  b.finding('own-keyed-holds-close');
  const closing = refusal(await b.close()) ?? '';
  assert.match(closing, /own-keyed-holds-close/, `the close is not held by the own item: ${closing || 'allowed'}`);
  b.todo(['done', 't1', '--evidence', 'checked']);
  assert.doesNotMatch(refusal(await b.close()) ?? '', OPEN_ITEMS, 'a settled item still holds the close');
});

test('A3 [control]: an own keyed item added while no run is open blocks the own turn end with own work', async (t) => {
  const b = await bench(t);
  await b.prompt(FIRST);
  await b.read();
  b.finding('own-keyed-no-run');
  await b.change();
  const answers = await b.threeStops();
  assert.equal(answers.filter(todoBlocked).length, 2, `blocks by stop: ${describe(answers)}`);
});

/** Each way a run ends while an own keyed item is open; the item stays the session's after every one of them. */
const ENDINGS = {
  'a rotation (`signal --prompt-kind new`)': async (b) => {
    await b.start(ROTATE_FIRST);
    await b.typed('BUG_FIX');
    await b.read();
    b.finding('own-item-across-ending');
    await b.prompt(ROTATE_OTHER);
    const signalled = b.cli(['signal', '--prompt-kind', 'new']);
    assert.match(`${signalled.stdout}${signalled.stderr}`, /rotated/i, 'the run was not rotated (the premise of this test)');
  },
  'a replacing `run start`': async (b) => {
    await b.start();
    await b.typed('INVESTIGATION');
    await b.read();
    b.finding('own-item-across-ending');
    const replaced = await b.replace('CONFIG');
    assert.equal(replaced.refused, null, `the replacement is refused: ${replaced.refused}`);
    // The replacement is the next run here: close it so the next typed run below opens fresh.
    await b.read();
  },
  'a light run the next prompt closes': async (b) => {
    await b.prompt(SMALL);
    await b.run(['--light', '--type', 'BUG_FIX']);
    b.finding('own-item-across-ending');
    await b.prompt(NEW_REQUEST);
  },
  'a trivial run the gate closes at the turn end': async (b) => {
    await b.prompt(SMALL);
    await b.run(['--trivial', 'typo']);
    b.finding('own-item-across-ending');
    await b.stop();
    await b.prompt(NEW_REQUEST);
  },
  'a session resumed with the same id (SessionEnd, then SessionStart source resume)': async (b) => {
    await b.start();
    await b.typed('INVESTIGATION');
    await b.read();
    b.finding('own-item-across-ending');
    await b.sessionEnd();
    await b.sessionStart('s1', 'resume');
    await b.prompt(NEW_REQUEST);
  },
};

for (const [label, end] of Object.entries(ENDINGS)) {
  test(`A4 [control]: after ${label}, the own keyed item blocks the turn end with own work (at most 2)`, async (t) => {
    const b = await bench(t);
    await end(b);
    await b.read();
    await b.change();
    const answers = await b.threeStops();
    assert.equal(answers.filter(todoBlocked).length, 2, `blocks by stop: ${describe(answers)}`);
    assert.match(answers.find(todoBlocked)?.reason ?? '', /own-item-across-ending/);
  });

  test(`A5 [control]: after ${label}, the own keyed item refuses the next typed run's \`run close\`, and \`todo done\` releases it`, async (t) => {
    const b = await bench(t);
    await end(b);
    await b.skill();
    // After a replacing start the replacement is the open run: its close is the one held.
    if (!label.startsWith('a replacing')) await b.typed('INVESTIGATION');
    await b.read();
    const closing = refusal(await b.close()) ?? '';
    assert.match(closing, /own-item-across-ending/, `the close is not held by the own item: ${closing || 'allowed'}`);
    b.todo(['done', 't1', '--evidence', 'checked']);
    assert.doesNotMatch(refusal(await b.close()) ?? '', /own-item-across-ending/, 'a settled item still holds the close');
  });
}

// ------------------------------------------------------------------ B. an item of another session is visible and never blocks

test('B1 [control]: an item s2 added during s1\'s run blocks neither s1\'s turn end nor s1\'s `run close`', async (t) => {
  const b = await bench(t);
  await b.start();
  await b.typed();
  await b.read();
  b.finding('owned-by-s2', 's2');
  await b.change();
  const answers = await b.threeStops();
  assert.equal(answers.filter(todoBlocked).length, 0, `s1 is blocked by s2's item: ${describe(answers)}`);
  assert.doesNotMatch(refusal(await b.close()) ?? '', OPEN_ITEMS, 's1\'s close is held by s2\'s item');
});

test('B2 [control]: an item of s2 is visible in s1\'s intake nudge for a real request', async (t) => {
  const b = await bench(t);
  await b.start();
  await b.typed();
  await b.read();
  b.finding('visible-s2-item', 's2');
  const nudge = said(await b.prompt(NEW_REQUEST));
  assert.match(nudge, /visible-s2-item/, `the intake nudge does not show s2's item: ${nudge.slice(0, 300)}`);
});

test('B3 [control]: the same item blocks s2, whose key it carries, when s2 did own work', async (t) => {
  const b = await bench(t);
  await b.start();
  await b.typed();
  b.finding('owned-by-s2', 's2');
  await b.prompt(NEW_REQUEST, 's2');
  await b.read('s2');
  await b.change('s2');
  const answers = await b.threeStops('s2');
  assert.equal(answers.filter(todoBlocked).length, 2, `s2 blocks by stop: ${describe(answers)}`);
});

test('B4: a hook payload with no session id carries no key, so no item blocks it (not even one keyed to s2, opened in its run)', async (t) => {
  // Today an event with no session falls back to the run id: an item the CLI stamped with this run blocks, whoever added it.
  const b = await bench(t);
  await b.prompt(FIRST, null);
  await b.skill(null);
  await b.run(['--type', 'INVESTIGATION', '--shards', '1'], null);
  await b.read(null);
  b.finding('keyed-to-s2-in-unknown-run', 's2');
  b.finding('unkeyed-in-unknown-run', null);
  await b.change(null);
  const answers = await b.threeStops(null);
  assert.equal(answers.filter(todoBlocked).length, 0, `a session with no key is blocked: ${describe(answers)}`);
  assert.doesNotMatch(refusal(await b.close(null)) ?? '', OPEN_ITEMS, 'a session with no key has its close held');
});

// ------------------------------------------------------------------ C. an unkeyed item is visible and never blocks, never "held"

test('C1: an unkeyed item opened in s1\'s typed run never blocks s1\'s turn end (0 of 3 stops with own work)', async (t) => {
  const b = await bench(t);
  await b.start();
  await b.typed();
  await b.read();
  b.finding('unkeyed-in-own-run', null);
  await b.change();
  const answers = await b.threeStops();
  assert.equal(answers.filter(todoBlocked).length, 0, `an unkeyed item blocks: ${describe(answers)}`);
});

test('C2: an unkeyed item opened in s1\'s typed run does not hold s1\'s `run close`', async (t) => {
  const b = await bench(t);
  await b.start();
  await b.typed();
  await b.read();
  b.finding('unkeyed-holds-nothing', null);
  const closing = refusal(await b.close()) ?? '';
  assert.doesNotMatch(closing, /unkeyed-holds-nothing|Open work items/, `the close is held by an unkeyed item: ${closing}`);
});

test('C3: an unkeyed item added while no run is open blocks neither s1 nor s2 (each with own work)', async (t) => {
  const b = await bench(t);
  await b.prompt(FIRST);
  await b.prompt(NEW_REQUEST, 's2');
  b.finding('unkeyed-no-run', null);
  await b.change();
  await b.change('s2');
  const s1 = await b.threeStops();
  const s2 = await b.threeStops('s2');
  assert.equal(s1.filter(todoBlocked).length, 0, `s1 is blocked by an unkeyed item: ${describe(s1)}`);
  assert.equal(s2.filter(todoBlocked).length, 0, `s2 is blocked by an unkeyed item: ${describe(s2)}`);
});

test('C4 [control]: an unkeyed item is visible in the intake nudge of a real request and in `todo list`', async (t) => {
  const b = await bench(t);
  await b.start();
  await b.typed();
  await b.read();
  b.finding('visible-unkeyed-item', null);
  const nudge = said(await b.prompt(NEW_REQUEST));
  assert.match(nudge, /visible-unkeyed-item/, `the intake nudge does not show the unkeyed item: ${nudge.slice(0, 300)}`);
  for (const session of ['s1', 's2', null]) assert.match(b.todo(['list'], session).stdout, /visible-unkeyed-item/, `todo list (${session}) hides the item`);
});

test('C5: a replacing `run start` over an unkeyed open item claims nothing is held: no carry note, no `todo_carried`, and no block after it', async (t) => {
  const b = await bench(t);
  await b.start();
  await b.typed('INVESTIGATION');
  await b.read();
  b.finding('unkeyed-before-replace', null);
  const replaced = await b.replace('CONFIG');
  assert.equal(replaced.refused, null, `the replacement is refused: ${replaced.refused}`);
  assert.doesNotMatch(replaced.text, HELD_CLAIM, `the replacing start claims the unkeyed item is held: ${replaced.text.slice(0, 400)}`);
  await b.read();
  assert.equal((await b.sessionFile()).todo_carried, undefined, 'the session records carried item ids');
  await b.change();
  const answers = await b.threeStops();
  assert.equal(answers.filter(todoBlocked).length, 0, `the unkeyed item blocks after the replacement: ${describe(answers)}`);
  for (const answer of answers) assert.doesNotMatch(everything(answer), HELD_CLAIM);
  assert.doesNotMatch(everything(await b.close()), HELD_CLAIM, 'the close claims the unkeyed item is held');
});

test('C6: a replacing `run start` over an own keyed open item prints no carry note (the note is gone) and the item still holds the new run\'s close', async (t) => {
  const b = await bench(t);
  await b.start();
  await b.typed('INVESTIGATION');
  await b.read();
  b.finding('own-keyed-before-replace');
  const replaced = await b.replace('CONFIG');
  assert.equal(replaced.refused, null, `the replacement is refused: ${replaced.refused}`);
  assert.doesNotMatch(replaced.text, HELD_CLAIM, `the replacing start still prints the carry note: ${replaced.text.slice(0, 400)}`);
  await b.read();
  assert.match(refusal(await b.close()) ?? '', /own-keyed-before-replace/, 'the own keyed item does not hold the new run\'s close');
});

const UNKEYED_ENDINGS = {
  'a rotation': async (b) => {
    await b.start(ROTATE_FIRST);
    await b.typed('BUG_FIX');
    await b.read();
    b.finding('unkeyed-across-ending', null);
    await b.prompt(ROTATE_OTHER);
    const signalled = b.cli(['signal', '--prompt-kind', 'new']);
    assert.match(`${signalled.stdout}${signalled.stderr}`, /rotated/i, 'the run was not rotated (the premise of this test)');
  },
  'a light run the next prompt closes': async (b) => {
    await b.prompt(SMALL);
    await b.run(['--light', '--type', 'BUG_FIX']);
    b.finding('unkeyed-across-ending', null);
    await b.prompt(NEW_REQUEST);
  },
  'a trivial run the gate closes at the turn end': async (b) => {
    await b.prompt(SMALL);
    await b.run(['--trivial', 'typo']);
    b.finding('unkeyed-across-ending', null);
    await b.stop();
    await b.prompt(NEW_REQUEST);
  },
};
for (const [label, end] of Object.entries(UNKEYED_ENDINGS)) {
  test(`C7 [control]: after ${label}, an unkeyed item blocks neither the turn end nor the next typed run's close, and nothing claims it is held`, async (t) => {
    const b = await bench(t);
    await end(b);
    await b.skill();
    const { hook, started } = await b.typed('INVESTIGATION');
    assert.doesNotMatch(`${everything(hook)}${started.stdout}`, HELD_CLAIM);
    await b.read();
    await b.change();
    const answers = await b.threeStops();
    assert.equal(answers.filter(todoBlocked).length, 0, `an unkeyed item blocks: ${describe(answers)}`);
    assert.doesNotMatch(refusal(await b.close()) ?? '', /unkeyed-across-ending/, 'the close is held by an unkeyed item');
  });
}

test('C8 [control]: findings handed off by s2 and by the CLI outside hooks are listed in s1\'s `run start` brief (visible, whoever handed them off)', async (t) => {
  const b = await bench(t);
  b.finding('handed-off-by-s2', 's2');
  b.finding('handed-off-unkeyed', null);
  b.todo(['handoff', 't1', '--owner', 'user', '--reason', 'the user approves the production change'], 's2');
  b.todo(['handoff', 't2', '--owner', 'user', '--reason', 'the user approves the production change'], null);
  await b.start();
  const { started } = await b.typed();
  assert.match(started.stdout, /handed-off-by-s2/);
  assert.match(started.stdout, /handed-off-unkeyed/);
});

// ------------------------------------------------------------------ D. `todo add` with no session key is refused on a hooked harness

const ADD = 'llm-orchestrator todo add --kind finding --source discovery --title "unkeyed add"';

test('D1: on Claude Code a bare `todo add` (no session key in the environment) is refused with the prefixed command to rerun, and nothing is written', async (t) => {
  const b = await bench(t);
  await b.start();
  await b.typed();
  const reason = refusal(await b.shell(ADD)) ?? '';
  assert.match(reason, /LLM_ORCHESTRATOR_SESSION=s1 (\S*\/)?llm-orchestrator(\.mjs)? todo add/, `the bare add is not refused with the prefixed command: ${reason || 'allowed'}`);
  assert.equal(await exists(b.file), false, 'the refused add wrote the list');
});

test('D2: on Codex (a hook payload with turn_id) a bare `todo add` is refused with the prefixed command naming the Codex session id', async (t) => {
  const b = await bench(t);
  const codex = 'codex-thread-7';
  await b.prompt(FIRST, codex);
  const reason = refusal(await b.shell(ADD, codex, { harness: 'codex', turn_id: 'u1' })) ?? '';
  assert.match(reason, new RegExp(`LLM_ORCHESTRATOR_SESSION=${codex} (\\S*/)?llm-orchestrator(\\.mjs)? todo add`), `the Codex add is not refused with the prefixed command: ${reason || 'allowed'}`);
  assert.equal(await exists(b.file), false, 'the refused add wrote the list');
});

test('D3: the refusal also covers `npx llm-orchestrator todo add` and a bare add with no run open', async (t) => {
  const b = await bench(t);
  await b.prompt(FIRST);
  const reason = refusal(await b.shell('npx llm-orchestrator todo add --kind task --title "unkeyed task" --impact none')) ?? '';
  assert.match(reason, /LLM_ORCHESTRATOR_SESSION=s1 .*todo add/, `the npx form is not refused: ${reason || 'allowed'}`);
});

test('D4 [control]: the prefixed `todo add` goes through the hook, and the item it writes carries the session key', async (t) => {
  const b = await bench(t);
  await b.start();
  await b.typed();
  assert.equal(refusal(await b.shell(`LLM_ORCHESTRATOR_SESSION=s1 ${ADD}`)), null, 'the prefixed add is refused');
  b.todo(['add', '--kind', 'finding', '--title', 'prefixed add'], 's1');
  const [item] = await b.items();
  assert.equal(item.session, sessionKey('s1'));
});

test('D5 [control]: a bare `todo add` with a session key in the environment the command inherits (CLAUDE_CODE_SESSION_ID) is not refused', async (t) => {
  const b = await bench(t);
  await b.prompt(FIRST);
  assert.equal(refusal(await b.shell(ADD, 's1', {}, { CLAUDE_CODE_SESSION_ID: 's1' })), null);
});

test('D6 [control]: `todo done|drop|handoff|list|assess` need no key: none is refused bare, so a blocked session can always clear its block', async (t) => {
  const b = await bench(t);
  await b.start();
  await b.typed();
  for (const command of ['todo done t1 --evidence "checked"', 'todo drop t1 --reason "not needed"', 'todo handoff t1 --owner user --reason "the user approves the production change"', 'todo list', 'todo assess t1 --impact none']) {
    assert.equal(refusal(await b.shell(`llm-orchestrator ${command}`)), null, `\`${command}\` is refused`);
  }
});

test('D7 [control]: in an opted-out project the hook says nothing to a bare `todo add`', async (t) => {
  const b = await bench(t, { optOut: true });
  // The session's first event says once that the gate is off (lib/opt-out.mjs); after it the hook says nothing.
  assert.match((await b.prompt(FIRST))?.hookSpecificOutput?.additionalContext ?? '', /flow gate is off in this project/);
  assert.equal(await b.shell(ADD), null, 'the opted-out project is gated');
  assert.equal(await exists(b.ledger), false, 'the hook made a ledger in an opted-out project');
});

test('D8: in an opted-out project `todo add` writes no `.orchestrator-run/` (advisor audit item 8)', async (t) => {
  const b = await bench(t, { optOut: true });
  const result = b.cli(['todo', 'add', '--kind', 'finding', '--title', 'in an opted-out project']);
  assert.equal(await exists(b.ledger), false, `todo add made a ledger in an opted-out project (exit ${result.status}: ${result.stdout}${result.stderr})`);
});
