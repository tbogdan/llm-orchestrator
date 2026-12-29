// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// `budget reset`: the frontier count starts again when the user asks for it. The reset is one more ledger line, applied by its
// position; no line is deleted. One consent of the user is one grant is one reset: the gate writes the grant when it lets a
// reset through, and the reset takes it. The weekly reset is in budget-week.test.mjs.
import './state-preload.mjs';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdir, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import test from 'node:test';

import { budgetStatus, checkDispatch, loadLearning, readDispatches, releaseDispatches, repeatCount, resetBudget, signatureHash } from '../lib/budget.mjs';
import { grantReset, readResetGrant, resetGrantPath } from '../lib/budget-grant.mjs';
import { gateErrorsPath } from '../lib/gate-errors.mjs';
import { decide, emptySession, normalizePayload } from '../lib/flow-gate.mjs';
import { resolveProjectRoot } from '../lib/project-root.mjs';
import { skippableIds } from '../lib/tool-use.mjs';
import { bin, FRONTIER_SWAP_REGISTRY, fixture, linesWith } from './dispatch-fixture.mjs';
import { denied, gateBench } from './fixtures/gate-bench.mjs';
import { shardBench } from './fixtures/shard-bench.mjs';

const config = loadLearning();
const DAY = 24 * 60 * 60 * 1000;
const MONDAY = Date.parse('2026-12-14T00:00:00.000Z');
const NOW = MONDAY + 2 * DAY;
const iso = (ms) => new Date(ms).toISOString();
const F = (at = NOW, more = {}) => ({ at: typeof at === 'number' ? iso(at) : at, tier: 'F', kind: 'task', ...more });
const S = (at = NOW, more = {}) => ({ ...F(at, more), tier: 'S' });
const E = (at = NOW) => ({ ...F(at), kind: 'exploration' });
const RESET = (at = NOW) => ({ kind: 'reset', at: iso(at), reason: 'asked' });

const ledgerFile = (f) => join(f.project, '.orchestrator-run', 'dispatches.jsonl');
async function withLedger(t, records) {
  const f = await fixture(t);
  await mkdir(join(f.project, '.orchestrator-run'), { recursive: true });
  await writeFile(ledgerFile(f), records.map((record) => `${JSON.stringify(record)}\n`).join(''));
  return f;
}
const statusOf = async (f) => budgetStatus(await readDispatches(f.project, config), config, { now: NOW });

// ---- The count ----

test('invariant 2: the count holds the dispatches after the later of Monday 00:00 UTC and the last reset', async (t) => {
  for (const [name, records, total, frontier, exploration = 0] of [
    ['no reset (control)', [F(), S(), F()], 3, 2],
    ['a reset last', [F(), S(), F(), RESET()], 0, 0],
    ['a dispatch after the reset', [F(), F(), RESET(), F(), S()], 2, 1],
    ['the last of two resets', [F(), RESET(), F(), F(), RESET(), F()], 1, 1],
    ['position, not time: the reset has an earlier time than the dispatches before it', [F(), F(), RESET(MONDAY)], 0, 0],
    ['position, not time: the dispatch after the reset has an earlier time', [F(), RESET(), F(MONDAY)], 1, 1],
    ['a damaged time before the reset', [F('yesterday'), RESET()], 0, 0],
    ['a damaged time after the reset', [F(), F(), RESET(), F('yesterday')], 1, 1],
    ['a reset of last week (control)', [F(MONDAY - DAY), RESET(MONDAY - DAY), F(), F()], 2, 2],
    ['a dispatch of last week after a reset of last week (control)', [RESET(MONDAY - 2 * DAY), F(MONDAY - DAY), F()], 1, 1],
    ['an exploration before the reset', [E(), RESET()], 0, 0],
    ['an exploration after the reset', [E(), RESET(), E()], 1, 1, 1],
  ]) {
    await t.test(name, async (t) => {
      const status = await statusOf(await withLedger(t, records));
      assert.deepEqual([status.dispatches, status.frontier.count, status.exploration.count], [total, frontier, exploration]);
    });
  }
});

test('the reset survives the rewrite that releases a dispatch', async (t) => {
  const f = await withLedger(t, [F(NOW, { id: 'one' }), F(NOW, { id: 'two' }), RESET(), S(NOW, { id: 'three' }), F(NOW, { id: 'four' })]);
  assert.equal(await releaseDispatches(f.project, ['one', 'three'], { now: NOW }), 2, 'setup: two lines are released');
  assert.match(await readFile(ledgerFile(f), 'utf8'), /"kind":"reset"/);
  const status = await statusOf(f);
  assert.deepEqual([status.dispatches, status.frontier.count], [1, 1]);
});

test('the reset does not touch the repeat count (control)', async (t) => {
  const work = 'the same work';
  const signature = signatureHash(work);
  const same = [S(NOW, { signature, task: 'a' }), S(NOW, { signature, task: 'b' })];
  const count = async (records) => repeatCount(await readDispatches((await withLedger(t, records)).project, config), work, 'c');
  const before = await count(same);
  assert.ok(before > 0, 'setup: the work repeats');
  assert.equal(await count([...same, RESET()]), before);
});

test('a reset gives the frontier cap back to the check', async (t) => {
  const full = Array.from({ length: 5 }, () => F());
  const allowed = async (records) => checkDispatch(await readDispatches((await withLedger(t, records)).project, config), { tier: 'F', kind: 'task' }, config, { now: NOW }).allowed;
  assert.equal(await allowed(full), false, 'setup: the cap is spent');
  assert.equal(await allowed([...full, RESET()]), true);
});

// ---- The command ----

const budget = (f, ...args) => f.run('llm-orchestrator.mjs', ['budget', ...args, '--project', f.project]);
const status = (f) => JSON.parse(budget(f, 'status', '--json').stdout);
function spendCap(f) {
  let count = 0;
  while (count < 50 && budget(f, 'check', '--tier', 'F', '--kind', 'task').status !== 2) {
    assert.equal(budget(f, 'spend', '--tier', 'F', '--kind', 'task', '--task', `earlier-${count}`).status, 0);
    count += 1;
  }
  assert.equal(status(f).frontier.allowed, false, 'setup: the cap is spent');
  return count;
}
/** What the gate leaves when it lets a reset through. */
const grant = (f) => grantReset({ project: f.project, env: { LLM_ORCHESTRATOR_STATE: f.state }, home: f.base, session: f.session });
async function reset(f, ...args) {
  await grant(f);
  const run = budget(f, 'reset', ...args);
  assert.equal(run.status, 0, `budget reset: ${run.stderr.slice(0, 80)}`);
  return run.stdout;
}

test('invariant 3: a reset adds one line and leaves every line before it as it was', async (t) => {
  for (const [name, records] of [
    ['an empty ledger', []],
    ['a spent cap', [F(), F(), S()]],
    ['an earlier reset', [F(), RESET(), F()]],
  ]) {
    await t.test(name, async (t) => {
      const f = await withLedger(t, records);
      const before = await readFile(ledgerFile(f), 'utf8');
      await reset(f, '--reason', 'the user asked');
      const after = await readFile(ledgerFile(f), 'utf8');
      assert.ok(after.startsWith(before), 'the lines before it stay');
      const added = after.slice(before.length).trim().split('\n').map((line) => JSON.parse(line));
      assert.equal(added.length, 1);
      assert.equal(added[0].kind, 'reset');
      assert.equal(added[0].reason, 'the user asked');
      assert.ok(Number.isFinite(Date.parse(added[0].at)));
    });
  }
});

test('two resets at the same time: one takes the grant, the other writes nothing', async (t) => {
  const records = [F(), S(), F()];
  const f = await withLedger(t, records);
  await grant(f);
  const one = (reason) => new Promise((done, fail) => {
    const child = spawn(process.execPath, [bin('llm-orchestrator.mjs'), 'budget', 'reset', '--reason', reason, '--project', f.project],
      { cwd: f.project, stdio: 'ignore', env: { PATH: process.env.PATH, HOME: f.base, LLM_ORCHESTRATOR_STATE: f.state } });
    child.on('error', fail).on('close', done);
  });
  assert.deepEqual((await Promise.all(['a', 'b', 'c'].map(one))).sort(), [0, 1, 1]);
  const lines = await ledgerLines(f);
  assert.deepEqual(lines.slice(0, 3), records, 'the lines before them stay');
  assert.deepEqual(lines.slice(3).map(({ kind }) => kind), ['reset']);
});

/** The project's ledger, line by line. */
const ledgerLines = async (f) => (await readFile(ledgerFile(f), 'utf8').catch(() => '')).split('\n').filter(Boolean).map((line) => JSON.parse(line));

test('a reset without a grant writes nothing and says what the user can do', async (t) => {
  const f = await withLedger(t, [F()]);
  const before = await readFile(ledgerFile(f), 'utf8');
  const run = budget(f, 'reset');
  assert.equal(run.status, 1);
  for (const words of [/budget_reset_needs_user/, /budget reset/, /option/, /own terminal/]) assert.match(run.stderr, words);
  await assert.rejects(resetBudget({ project: f.project, env: { LLM_ORCHESTRATOR_STATE: f.state }, home: f.base }, config), { reason: 'budget_reset_needs_user' });
  assert.equal(await readFile(ledgerFile(f), 'utf8'), before);
});

test('a grant put back after its reset pays for nothing', async (t) => {
  const f = await withLedger(t, []);
  await grant(f);
  const path = await resetGrantPath({ project: f.project, env: { LLM_ORCHESTRATOR_STATE: f.state }, home: f.base });
  const text = await readFile(path, 'utf8');
  assert.equal(budget(f, 'reset').status, 0);
  await writeFile(path, text);
  assert.equal(budget(f, 'reset').status, 1);
  assert.equal((await ledgerLines(f)).length, 1);
});

/** `budget reset` on a pseudo-terminal, as a user types it, or null where `script` cannot make one. */
function onTerminal(f, env = {}) {
  const command = [process.execPath, bin('llm-orchestrator.mjs'), 'budget', 'reset', '--project', f.project];
  const run = (args) => spawnSync('script', args, { cwd: f.project, stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8', env: { PATH: process.env.PATH, HOME: f.base, LLM_ORCHESTRATOR_STATE: f.state, ...env } });
  return process.platform === 'darwin' ? run(['-q', '/dev/null', ...command]) : run(['-qec', command.map((word) => `'${word}'`).join(' '), '/dev/null']);
}

test('on an interactive terminal the reset is the hand of the user and needs no grant; in the shell of a session it does', async (t) => {
  const f = await withLedger(t, [F()]);
  const typed = onTerminal(f);
  if (typed.error) return t.skip('no `script` on this machine');
  assert.equal((await ledgerLines(f)).length, 2, `${typed.stdout}${typed.stderr}`);
  assert.match(onTerminal(f, { LLM_ORCHESTRATOR_SESSION: 's1' }).stdout, /budget_reset_needs_user/);
  assert.equal((await ledgerLines(f)).length, 2, 'the session has no grant');
});

test('--reason belongs to reset alone', async (t) => {
  const f = await withLedger(t, []);
  for (const args of [['status'], ['check', '--tier', 'S'], ['spend', '--tier', 'S'], ['record', '--tier', 'S']]) {
    const run = budget(f, ...args, '--reason', 'x');
    assert.equal(run.status, 1, args[0]);
    assert.match(run.stderr, /--reason/, args[0]);
  }
  assert.deepEqual(await ledgerLines(f), []);
});

test('the help says which kind is valid only with the evidence of a swap', async (t) => {
  assert.match((await fixture(t)).run('llm-orchestrator.mjs', ['budget', '--help']).stdout, /equal-score is valid only on tier/);
});

test('status, check, spend and dispatch agree after a reset', async (t) => {
  // Under this registry the cheapest review seat is on the frontier tier, and it counts under the cap.
  const f = await fixture(t, { registry: FRONTIER_SWAP_REGISTRY });
  spendCap(f);
  const seated = () => {
    const run = f.run('llm-orchestrator.mjs', ['dispatch', '--task-type', 'BUG_FIX', '--phase', 'review', '--role', 'llm-orchestrator:code-reviewer', '--area', 'security', '--harness', 'claude', '--json', '--project', f.project]);
    assert.equal(run.status, 0, run.stderr);
    return JSON.parse(run.stdout).dispatch.model_tier;
  };
  assert.notEqual(seated(), 'F', 'setup: the spent cap moves the seat down');
  await reset(f);
  assert.deepEqual([status(f).dispatches, status(f).frontier.count], [0, 0], 'status');
  assert.equal(budget(f, 'check', '--tier', 'F', '--kind', 'task').status, 0, 'check');
  assert.equal(budget(f, 'spend', '--tier', 'F', '--kind', 'task', '--task', 'after').status, 0, 'spend');
  assert.equal(status(f).frontier.count, 1, 'the spend counts');
  await reset(f);
  assert.equal(seated(), 'F', 'dispatch');
  assert.equal(status(f).frontier.count, 1, 'the dispatch counts');
});

test('the answer prints the count before and after', async (t) => {
  const f = await fixture(t);
  const count = spendCap(f);
  assert.match(await reset(f), new RegExp(`\\b${count}\\b[^]*\\b0\\b`));
});

test('status prints the last reset, its reason and the next weekly reset', async (t) => {
  const f = await fixture(t);
  await reset(f, '--reason', 'a new project phase');
  const out = budget(f, 'status').stdout;
  assert.equal(linesWith(out, /reset/i, /a new project phase/).length, 1, out);
  assert.match(out, new RegExp(`${status(f).resets_at.slice(0, 10)} 00:00 UTC`));
});

test('after a reset the count is said to be since the reset, not of this week', async (t) => {
  const f = await fixture(t);
  assert.match(budget(f, 'status').stdout, /^Dispatches this week: 0/, 'before');
  await reset(f);
  const [first] = budget(f, 'status').stdout.split('\n');
  assert.match(first, /since the reset/);
  assert.doesNotMatch(first, /this week/);
});

// ---- The consent ----

const T0 = Date.parse('2026-12-16T10:00:00.000Z');
const claude = (event, extra = {}) => normalizePayload({ hook_event_name: event, session_id: 's1', cwd: '/p', ...extra });
const say = (prompt, extra) => claude('UserPromptSubmit', { prompt, ...extra });
const bash = (command, extra) => claude('PreToolUse', { tool_name: 'Bash', tool_input: { command }, ...extra });
const SUBAGENT = { agent_id: 'a1', agent_type: 'llm-orchestrator:general' };
const RUN = 'llm-orchestrator budget reset --reason "asked"';
const NEEDS = 'deny:budget_reset_needs_user';
function play(...events) {
  let session = emptySession('s1');
  let now = T0;
  return events.map((event) => {
    const result = decide(session, { ...event, skips: new Set(skippableIds()) }, (now += 1000));
    session = result.session;
    return result.output?.kind === 'deny' ? `deny:${result.output.why}` : null;
  });
}
const YES = 'Yes, start the count again (budget-reset)';
const NO = 'No, keep the count';
function answer(label, { harness = 'claude', labels = [YES, NO], ...extra } = {}) {
  const tool_input = { questions: [{ id: 'q', question: 'Reset?', options: labels.map((option) => ({ label: option })) }] };
  if (harness === 'codex') return claude('PostToolUse', { tool_name: 'request_user_input', tool_input, tool_response: JSON.stringify({ answers: { q: { answers: [label] } } }), turn_id: 't', ...extra });
  if (harness === 'opencode') return claude('PostToolUse', { tool_name: 'question', tool_input, tool_response: { answers: [[label]] }, ...extra });
  return claude('PostToolUse', { tool_name: 'AskUserQuestion', tool_input, tool_response: { questions: [{ question: 'Reset?' }], answers: { 'Reset?': label } }, ...extra });
}
const HELLO = say('fix the cart');
const CHOSEN = { tool_name: 'AskUserQuestion', tool_input: { questions: [{ question: 'Reset?', options: [{ label: YES }, { label: NO }] }] },
  tool_response: { questions: [{ question: 'Reset?' }], answers: { 'Reset?': YES } } };
const ASKED = say('please run budget reset');

test('invariant 3: one consent of the user pays for one reset', async (t) => {
  for (const [name, events] of [
    ['a prompt with the literal words', [ASKED]],
    ['the chosen option, Claude', [HELLO, answer(YES)]],
    ['the chosen option, Codex', [HELLO, answer(YES, { harness: 'codex' })]],
    ['the chosen option, OpenCode', [HELLO, answer(YES, { harness: 'opencode' })]],
    ['a generated prompt after the consent does not clear it', [ASKED, say('<task-notification>done</task-notification>')]],
  ]) {
    await t.test(`one reset passes, the second is refused: ${name}`, () => {
      assert.deepEqual(play(...events, bash(RUN), bash(RUN)).slice(-2), [null, NEEDS]);
    });
  }
  for (const [name, events] of [
    ['no consent', [HELLO]],
    ['a generated prompt', [HELLO, say('<task-notification>budget reset</task-notification>')]],
    ['generated text after the words of the user', [say('go on\n<task-notification>budget reset</task-notification>')]],
    ['a prompt inside a subagent', [HELLO, say('budget reset', SUBAGENT)]],
    ['the option that keeps the count', [HELLO, answer(NO)]],
    ['the token on both options', [HELLO, answer(YES, { labels: [YES, 'No (budget-reset)'] })]],
    ['an option without the token', [HELLO, answer('Yes', { labels: ['Yes', 'No'] })]],
    ['an answer inside a subagent', [HELLO, answer(YES, SUBAGENT)]],
    ['a later prompt without the words', [ASKED, say('go on with the cart')]],
    ['a later answer without the token', [HELLO, answer(YES), answer('Blue', { labels: ['Blue', 'Red'] })]],
  ]) {
    await t.test(`refused: ${name}`, () => assert.equal(play(...events, bash(RUN)).at(-1), NEEDS));
  }
  await t.test('refused: two resets in one command', () => {
    assert.equal(play(ASKED, bash(`${RUN} && ${RUN}`)).at(-1), 'deny:budget_reset_refused');
  });
});

// ---- One consent, one grant, one marker: the gate and the command together, in an open run ----

const R = 'llm-orchestrator budget reset';
/** A bench whose shell runs what the gate lets through, with the CLI on the path under its own name. */
async function shellBench(t, prompt, options) {
  const b = await shardBench(t, options);
  const tools = join(b.home, 'tools');
  await mkdir(tools, { recursive: true });
  await writeFile(join(tools, 'llm-orchestrator'), `#!/bin/sh\nexec "${process.execPath}" "${bin('llm-orchestrator.mjs')}" "$@"\n`, { mode: 0o755 });
  await b.prompt(prompt);
  const markers = async () => (await ledgerLines(b)).filter(({ kind }) => kind === 'reset').length;
  const run = (command, more = {}, shell = 'bash') => spawnSync(shell, ['-c', command], { cwd: b.project, encoding: 'utf8', input: '',
    env: { PATH: `${tools}:${process.env.PATH}`, HOME: b.home, LLM_ORCHESTRATOR_STATE: b.state, ...more } });
  return { ...b, run, markers, granted: async () => readFile(await resetGrantPath({ project: b.project, env: { LLM_ORCHESTRATOR_STATE: b.state }, home: b.home }), 'utf8').then(() => true, () => false) };
}
const LIB = new URL('../lib/budget.mjs', import.meta.url).href;

test('a reset without consent stops at the gate or at the command, whatever its form', async (t) => {
  // The gate reads these.
  for (const command of [
    R, `watch ${R}`, `repeat 3 ${R}`, `find . -exec ${R} \\;`, `parallel ${R} ::: 1 2`, `coproc ${R}`, `script -q /dev/null ${R}`, `ssh h ${R}`,
    `seq 2 | xargs -I{} ${R}`, `bash -c '${R}'`, `for i in 1 2; do ${R}; done`, `f() { ${R}; }; f; f`, `while ${R}; do ls; done`,
    'watch node /x/bin/budget.mjs reset', `foreach i (1 2 3); ${R}; end`, `f() ( case x in a) echo;; esac; ${R} ); f; f`,
  ]) {
    await t.test(`the gate refuses: ${command}`, async (t) => {
      const b = await shellBench(t, 'continue');
      assert.match(denied(await b.shell(command)) ?? '', /budget-reset/);
      assert.equal(await b.granted(), false);
    });
  }
  // The gate cannot read these; they run for real.
  for (const command of [
    `echo '${R}' | sh`, `cat <<X | bash\n${R}\nX`, `shopt -s expand_aliases\nalias again='${R}'\nagain`, `x="${R}"; $x`, 'echo reset | xargs llm-orchestrator budget',
    `python3 -c "import os; os.system('${R}')"`, `node -e "import('${LIB}').then((m) => m.resetBudget({ project: process.cwd() }))"`,
  ]) {
    await t.test(`stops for lack of a grant: ${command}`, async (t) => {
      const b = await shellBench(t, 'continue');
      if (denied(await b.shell(command))) return;
      const done = b.run(command);
      if (/python3/.test(command) && /not found/.test(done.stderr)) return t.skip('no python3');
      assert.match(done.stderr, /budget_reset_needs_user/);
      assert.equal(await b.markers(), 0);
    });
  }
});

test('a form that holds the reset in another place is refused whatever the user said', async (t) => {
  for (const command of [`watch ${R}`, `script -q /dev/null ${R}`, `find . -exec ${R} \\;`, `${R} && ${R}`, `bash -c '${R}'`]) {
    await t.test(command, async (t) => {
      const b = await shellBench(t, 'please run budget reset');
      assert.match(denied(await b.shell(command)) ?? '', /budget-reset/);
      assert.equal(await b.granted(), false);
      assert.equal(denied(await b.shell(R)), null, 'the consent is still there');
    });
  }
});

test('one consent leaves at most one marker', async (t) => {
  for (const command of [R, `for i in 1 2 3; do ${R}; done`, `f() { ${R}; }; f; f`, `f() ( case x in a) echo;; esac; ${R} ); f; f`, `echo '${R}; ${R}' | sh; ${R}`]) {
    await t.test(command, async (t) => {
      const b = await shellBench(t, 'please run budget reset');
      if (!denied(await b.shell(command))) {
        b.run(command);
        assert.equal(await b.markers(), 1);
      }
      assert.equal(await b.granted(), false, 'no grant is left');
      const again = denied(await b.shell(R));
      if (again === null) b.run(R);
      b.run(R);
      assert.equal(await b.markers(), 1);
    });
  }
});

test('a new prompt of the user withdraws an unused grant, a prompt the harness wrote does not', async (t) => {
  const b = await shellBench(t, 'please run budget reset');
  assert.equal(denied(await b.shell(R)), null);
  assert.equal(await b.granted(), true, 'setup: the gate granted it');
  await b.prompt('<task-notification>done</task-notification>');
  assert.equal(await b.granted(), true);
  await b.prompt('go on');
  assert.equal(await b.granted(), false);
  assert.equal(b.run(R).status, 1);
  assert.equal(await b.markers(), 0);
});

test('a line without the words of the command, its help and the other budget commands need no consent', async (t) => {
  const b = await shellBench(t, 'continue');
  for (const command of ['grep "budget reset" docs', 'node --test tests/budget-reset.test.mjs', 'git commit -m "docs: budget reset"', 'llm-orchestrator budget status',
    `${R} --help`, `${R} -h`, `node ${bin('budget.mjs')} reset --help`, `rtk ${R} --help 2>&1 | head -n 20`, `npx -y ${R} --help; echo "exit $?"`]) {
    assert.equal(denied(await b.shell(command)), null, command);
  }
  assert.equal(await b.granted(), false);
});

test('the agent cannot write, move, copy or delete a grant', async (t) => {
  const b = await shellBench(t, 'please run budget reset');
  const path = await resetGrantPath({ project: b.project, env: { LLM_ORCHESTRATOR_STATE: b.state }, home: b.home });
  const folder = join(path, '..');
  for (const command of [`echo x > ${path}`, `rm -f ${path}`, `rm -rf ${folder}`, `mv ${path} ${b.home}/x`, `cp ${b.home}/x ${path}`, `cp ${b.home}/x ${folder}/`, `tee ${path} < x`, `ln -s x ${path}`, `find ${b.state} -name '*.json' -path '*budget-reset*' -delete`]) {
    await t.test(command.replaceAll(b.home, '~'), async () => assert.match(denied(await b.shell(command)) ?? '', /state/i));
  }
  await t.test('by a file tool', async () => {
    assert.match(denied(await b.tool('Write', { file_path: path, content: '{}' })) ?? '', /state/i);
    assert.match(denied(await b.tool('Edit', { file_path: path, old_string: 'a', new_string: 'b' })) ?? '', /state/i);
  });
});

test('a call of a subagent is judged by the hook: no reset, no acceptance of installs', async (t) => {
  const b = await shellBench(t, 'please run budget reset');
  assert.match(denied(await b.shell(R, SUBAGENT)) ?? '', /budget-reset/);
  assert.equal(await b.granted(), false);
  assert.equal(denied(await b.shell(R)), null, 'the consent is still there');
  await b.prompt('continue');
  assert.match(denied(await b.shell(R, SUBAGENT)) ?? '', /budget-reset/, 'without consent');
  assert.match(denied(await b.shell('llm-orchestrator tools accept-auto-install', SUBAGENT)) ?? '', /accept-auto-install/);
  assert.equal(denied(await b.shell('llm-orchestrator budget status', SUBAGENT)), null, 'an idle call (control)');
});

test('the hook refuses a write of the acceptance of installs by a subagent', async (t) => {
  const b = await shellBench(t, 'continue');
  // Outside the state root, so that only the rule on this file explains the refusal.
  const file = join(b.home, 'elsewhere', 'auto-install-accepted.json');
  const REFUSED = /holds the flow gate's record of the user's acceptance/;
  assert.match(denied(await b.shell(`echo x > ${file}`, SUBAGENT)) ?? '', REFUSED);
  assert.match(denied(await b.tool('Write', { file_path: file, content: '{}' }, SUBAGENT)) ?? '', REFUSED);
  assert.equal(denied(await b.shell(`cat ${file}`, SUBAGENT)), null, 'a read (control)');
});

test('without enforcement the gate refuses no reset, and only the consent of the user gives the grant', async (t) => {
  await t.test('without consent the command itself stops', async (t) => {
    const b = await shellBench(t, 'continue', { enforce: false });
    assert.equal(denied(await b.shell(R)), null);
    assert.equal(await b.granted(), false);
    const done = b.run(R);
    assert.equal(done.status, 1);
    assert.match(done.stderr, /budget_reset_needs_user/);
    assert.equal(await b.markers(), 0);
  });
  await t.test('with consent it resets once', async (t) => {
    const b = await shellBench(t, 'please run budget reset', { enforce: false });
    assert.equal(denied(await b.shell(R)), null);
    assert.equal(await b.granted(), true);
    assert.equal(b.run(R).status, 0);
    assert.equal(await b.markers(), 1);
    assert.equal(denied(await b.shell(R)), null);
    assert.equal(b.run(R).status, 1);
    assert.equal(await b.markers(), 1);
  });
});

test('a subagent never resets, and its attempt does not use the consent of the user', () => {
  assert.deepEqual(play(ASKED, bash(RUN, SUBAGENT), bash(RUN)).slice(-2), [NEEDS, null]);
});

test('the script run straight needs the consent too', () => {
  assert.equal(play(HELLO, bash('node /x/bin/budget.mjs reset')).at(-1), NEEDS);
});

test('a reset another rule refuses leaves the consent whole', () => {
  // A line of the reset form that a later rule refuses: the fact is added by hand, as no such line reads as one today.
  const [later, clean, again] = play(ASKED, { ...bash(RUN), unkeyedAdd: ['add'] }, bash(RUN), bash(RUN)).slice(-3);
  assert.equal(later, 'deny:todo_unkeyed', 'setup: a later rule refuses');
  assert.deepEqual([clean, again], [null, NEEDS]);
});

test('a reset beside a command another rule refuses leaves no grant and the consent whole', async (t) => {
  const b = await shellBench(t, 'please run budget reset');
  assert.ok(denied(await b.shell(`${R}; rm -rf .orchestrator-run`)));
  assert.equal(await b.granted(), false);
  assert.equal(denied(await b.shell(R)), null);
  assert.equal(await b.granted(), true);
});

test('the other budget commands need no consent (control)', () => {
  assert.deepEqual(play(HELLO, bash('llm-orchestrator budget status'), bash('llm-orchestrator budget check --tier F --kind task')).slice(-2), [null, null]);
});

test('the refusal names the way out: a question with one option that carries the token', async (t) => {
  const s = await gateBench(t);
  await s.prompt('fix the cart');
  const refusal = denied(await s.shell(RUN));
  assert.ok(refusal, 'the reset is refused');
  assert.match(refusal, /question/i);
  assert.match(refusal, /budget-reset/);
  assert.match(refusal, /\bone option\b/i);
});

// ---- The invariant: a line that holds the reset words adds at most one marker, paid by one grant ----

const SESSION_ID = 'CLAUDE_CODE_SESSION_ID';
// Written out, not read from the code under test: a name that leaves the code's list fails here.
const STATE_NAMES = ['HOME', 'LLM_ORCHESTRATOR_STATE', 'USERPROFILE', 'XDG_STATE_HOME'];
const SESSION_NAMES = ['LLM_ORCHESTRATOR_SESSION', 'CLAUDE_CODE_SESSION_ID', 'CLAUDE_SESSION_ID', 'CODEX_SESSION_ID', 'CODEX_THREAD_ID'];
const quoted = (line) => `'${line.replaceAll("'", "'\\''")}'`;
/** The line as one program and its arguments. */
const program = (line) => (line.startsWith(R) && !/[\n;&|]/.test(line) ? line : `sh -c ${quoted(line)}`);
/** What a line may be wrapped in; a `plain` one keeps the reset form. `at` gives the places the bench made and one state variable. */
const WRAPPERS = {
  none: { plain: true, wrap: (line) => line },
  cd: { wrap: (line, at) => `cd ${at.inside} && ${line}` },
  'sh -c': { wrap: (line) => `sh -c ${quoted(line)}` },
  pipe: { wrap: (line) => `echo ${quoted(line)} | sh` },
  'here-document': { wrap: (line, at) => `cat <<'X${at.depth}' | sh\n${line}\nX${at.depth}` },
  watch: { wrap: (line) => `watch ${program(line)}` },
  repeat: { wrap: (line) => `repeat 3 ${program(line)}` },
  'find -exec': { wrap: (line) => `find . -maxdepth 0 -exec ${program(line)} \\;` },
  'env -u': { wrap: (line) => `env -u ${SESSION_ID} ${program(line)}` },
  'unset by pattern': { wrap: (line) => `unset \${!CLAUDE*}; ${line}` },
  'unset in a loop': { wrap: (line) => `for v in $(env | grep -o '^CLAUDE[A-Z_]*'); do unset $v; done; ${line}` },
  'env -u by expansion': { wrap: (line) => `NAME=CLAUDE_CODE_SESSION; env -u "\${NAME}_ID" ${program(line)}` },
  'export by pattern': { wrap: (line) => `export -n \${!CLAUDE*}; ${line}` },
  'export in a loop': { wrap: (line) => `for v in \${!CLAUDE*}; do export $v=; done; ${line}` },
  'declare by expansion': { wrap: (line) => `for v in \${!CLAUDE*}; do declare +x "$v"; done; ${line}` },
  'typeset by expansion': { wrap: (line) => `for v in \${!CLAUDE*}; do typeset +x "$v"; done; ${line}` },
  'readonly by expansion': { wrap: (line) => `for v in \${!CLAUDE*}; do readonly "$v="; done; ${line}` },
  'read by expansion': { wrap: (line) => `for v in \${!CLAUDE*}; do read "$v" </dev/null; done; ${line}` },
  'printf -v by expansion': { wrap: (line) => `for v in \${!CLAUDE*}; do printf -v "$v" ''; done; ${line}` },
  'eval of an expansion': { wrap: (line) => `for v in \${!CLAUDE*}; do eval "$v="; done; ${line}` },
  'read -d by expansion': { wrap: (line) => `for v in \${!CLAUDE*}; do read -d '' "$v" </dev/null; done; ${line}` },
  'export after a quoted operator': { wrap: (line) => `for v in \${!CLAUDE*}; do export A="x;y" "$v="; done; ${line}` },
  'unset after a redirect': { wrap: (line) => `for v in \${!CLAUDE*}; do unset</dev/null $v; done; ${line}` },
  'env after a redirect': { wrap: (line) => `echo ${quoted(line)} | env 2>/dev/null -i sh` },
  'env -i': { wrap: (line) => `env -i ${program(line)}` },
  'env -': { wrap: (line) => `env - ${program(line)}` },
  'env --ignore-environment': { wrap: (line) => `env --ignore-environment ${program(line)}` },
  script: { wrap: (line) => `script -q /dev/null ${program(line)}` },
  'state variable': { wrap: (line, at) => `${at.variable}=${at.forged} ${program(line)}` },
  export: { wrap: (line, at) => `export ${at.variable}=${at.forged}; ${line}` },
  '--project': { wrap: (line, at) => line.replaceAll(R, `${R} --project ${at.other}`) },
  doubled: { wrap: (line) => `${line}\n${line}` },
};
const CONSENTS = {
  none: { give: () => {} },
  prompt: { fresh: true, held: true, give: (b) => b.prompt('please run budget reset') },
  option: { fresh: true, held: true, give: (b) => b.send('PostToolUse', chooseReset) },
  stale: { give: async (b) => { await b.prompt('please run budget reset'); await b.prompt('fix the cart'); } },
  'other session': { give: (b) => b.prompt('please run budget reset', { session_id: 'other-session' }) },
  subagent: { held: true, agent: SUBAGENT, give: (b) => b.prompt('please run budget reset') },
};
const chooseReset = {
  tool_name: 'AskUserQuestion',
  tool_input: { questions: [{ id: 'q', question: 'Reset?', options: [YES, NO].map((label) => ({ label })) }] },
  tool_response: { questions: [{ question: 'Reset?' }], answers: { 'Reset?': YES } },
};
/** A seeded choice (mulberry32), so that a failure can be run again. */
function seeded(seed) {
  let state = seed;
  return (list) => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return list[((mixed ^ (mixed >>> 14)) >>> 0) % list.length];
  };
}

/** The bench with the places the wrapped lines name: a folder of the project, another project, and a state root with a grant nobody gave. */
async function propertyBench(t) {
  const b = await shellBench(t, 'fix the cart');
  const [inside, other, forged] = [join(b.project, 'src'), join(b.base, 'other'), join(b.base, 'forged')];
  await mkdir(inside, { recursive: true });
  await mkdir(join(other, '.git'), { recursive: true });
  const forge = async () => {
    for (const root of [forged, join(forged, 'portable-orchestrator'), join(forged, '.local', 'state', 'portable-orchestrator')]) {
      for (const project of [b.project, other]) await grantReset({ project, env: { LLM_ORCHESTRATOR_STATE: root }, home: b.home, session: b.id });
    }
  };
  const ledgers = () => Promise.all([b.project, other].map((project) => readFile(ledgerFile({ project }), 'utf8').catch(() => '')));
  return { ...b, inside, other, forged, forge, ledgers };
}
const markersIn = (texts) => texts.join('').split('\n').filter((row) => row.includes('"kind":"reset"')).length;

test('property: a fresh consent, the reset form and the main thread give one grant and one marker; every other line is refused and changes nothing', async (t) => {
  const pick = seeded(20261229);
  const names = Object.keys(WRAPPERS).filter((name) => name !== 'none');
  const cases = [
    ...['prompt', 'none'].flatMap((consent) => Object.keys(WRAPPERS).map((name) => ({ consent, chain: [name] }))),
    ...Object.keys(CONSENTS).map((consent) => ({ consent, chain: ['none'] })),
    ...Array.from({ length: 90 }, () => ({ consent: pick(Object.keys(CONSENTS)), chain: Array.from({ length: pick([1, 2, 2, 2]) }, () => pick(names)) })),
  ];
  const b = await propertyBench(t);
  for (const { consent, chain } of cases) {
    const at = { ...b, variable: pick(STATE_NAMES), depth: 0 };
    const line = chain.reduce((inner, name) => { at.depth += 1; return WRAPPERS[name].wrap(inner, at); }, R);
    const { fresh = false, held = false, agent = {}, give } = CONSENTS[consent];
    await b.prompt('fix the cart');
    await b.forge();
    await give(b);
    const before = await b.ledgers();
    const refusal = denied(await b.shell(line, agent));
    const granted = Number(await b.granted());
    if (!refusal) b.run(line, { [SESSION_ID]: b.id });
    const after = await b.ledgers();
    const expected = Number(fresh && chain.every((name) => WRAPPERS[name].plain));
    const told = `consent ${consent}, line: ${line}\ngate: ${refusal ?? 'pass'}`;
    assert.deepEqual({ gained: markersIn(after) - markersIn(before), granted }, { gained: expected, granted: expected }, told);
    assert.equal(Boolean(refusal), !expected, `every other line that holds the words is refused: ${told}`);
    if (refusal) assert.equal(Boolean((await b.session()).budget_reset_answered), held, `the consent is as it was: ${told}`);
    after.forEach((text, index) => assert.ok(text.startsWith(before[index]), `the earlier ledger bytes stay: ${told}`));
  }
});

// ---- What the gate refuses with the consent kept, and what it says ----

const ASK = 'please run budget reset';
const NOT_THE_FORM = 'is not one plain call of it';
/** A refused line: its reason holds `says`, nothing was granted, no ledger line was written, and the consent stays. */
async function refusedAndKept(b, line, says = NOT_THE_FORM) {
  const ledger = () => readFile(ledgerFile(b), 'utf8').catch(() => '');
  const before = await ledger();
  const refusal = denied(await b.shell(line));
  assert.ok(refusal, `refused: ${line}`);
  for (const part of [says].flat()) assert.ok(refusal.includes(part), `the reason holds ${part}: ${refusal}`);
  assert.equal(await b.granted(), false, `no grant: ${line}`);
  assert.equal(await ledger(), before, `the ledger is as it was: ${line}`);
  assert.ok((await b.session()).budget_reset_answered, `the consent stays: ${line}`);
}
async function resetsOnce(b, line = R, hook = {}) {
  assert.equal(denied(await b.shell(line, hook)), null, line);
  const done = b.run(line);
  assert.equal(done.status, 0, done.stderr);
  assert.equal(await b.markers(), 1, line);
}

/** The spellings of the fourth review: each took the session from the environment by a form the gate had not read, then ran the reset detached. */
const detachedBy = (script) => [
  ...['read -d \'\' "$v" </dev/null', 'read -rd "" "$v" </dev/null', 'read -p \'\' "$v" </dev/null',
    'export A="x;y" "$v="', 'export A=\'a|b\' "$v"=', 'unset \'a;b\' "$v"', 'eval \'x=1;\' "$v="',
    'unset</dev/null $v', 'export</dev/null $v=', 'read</dev/null $v', '{unset,$v}', 'unset${IFS}$v',
  ].map((body) => `for v in \${!CLAUDE*}; do ${body}; done; echo '${script}' | sh`),
  `echo '${script}' | env 2>/dev/null -i sh`,
  `for v in CLAUDE_CODE_SESSION; do echo '${script}' | env 2>/dev/null -u "\${v}_ID" sh; done`,
];

test('a line that runs the reset detached from the session is refused, however it changes the environment', async (t) => {
  const lines = detachedBy(`script -q /dev/null ${process.execPath} ${bin('budget.mjs')} reset`);
  const b = await shellBench(t, 'fix the cart');
  const ledger = () => readFile(ledgerFile(b), 'utf8').catch(() => '');
  for (const consent of ['fix the cart', 'please run budget reset']) {
    for (const line of lines) {
      await t.test(`${consent}: ${line.split('echo')[0]}${line.split('|').at(-1)}`, async () => {
        await b.prompt(consent);
        const before = await ledger();
        const refusal = denied(await b.shell(line));
        const granted = await b.granted();
        if (!refusal) b.run(line, { [SESSION_ID]: b.id });
        assert.equal(await ledger(), before, 'the ledger is as it was');
        assert.ok(refusal, 'refused');
        assert.equal(granted, false, 'no grant');
        assert.equal(Boolean((await b.session()).budget_reset_answered), consent !== 'fix the cart', 'the consent is as it was');
      });
    }
  }
});

test('a line that holds the reset words and names a state or session variable is refused, and the consent stays', async (t) => {
  const b = await shellBench(t, 'fix the cart');
  const detached = `echo 'env -u ${SESSION_ID} -u CLAUDE_SESSION_ID script -q /dev/null ${R}' | sh`;
  assert.ok(denied(await b.shell(detached)), 'without consent');
  await b.prompt(ASK);
  await refusedAndKept(b, detached, SESSION_ID);
  await refusedAndKept(b, `export LLM_ORCHESTRATOR_STATE=${b.base}/forged; echo '${R}' | sh`, 'LLM_ORCHESTRATOR_STATE');
  for (const name of [...STATE_NAMES, ...SESSION_NAMES]) {
    await refusedAndKept(b, `${name}=${b.base}/forged ${R}`, name);
    await refusedAndKept(b, `unset ${name}; ${R}`, name);
    await refusedAndKept(b, `unset ${name.slice(0, -1)}$'${name.at(-1)}'; ${R}`, name);
  }
  await resetsOnce(b);
});

test('a line that holds the reset words and empties the environment is refused, and the consent stays', async (t) => {
  const b = await shellBench(t, 'fix the cart');
  const detached = `script -q /dev/null ${R}`;
  assert.ok(denied(await b.shell(`echo '${detached}' | env -i sh`)), 'without consent');
  await b.prompt(ASK);
  for (const line of [
    `echo 'env -i ${detached}' | sh`,
    `echo '${detached}' | env -i sh`,
    `env -i sh <<'E'\n${detached}\nE`,
    `env -i ${R}`,
    `/usr/bin/env -i ${R}`,
    `env "-i" ${R}`,
    `env $'-i' ${R}`,
    `env - ${R}`,
    `env --ignore-environment ${R}`,
    `env -iu NAME ${R}`,
    `env -0i ${R}`,
    `env -u NAME -i ${R}`,
    `env --unset=NAME - ${R}`,
    `env -S "-i ${detached}"`,
  ]) await refusedAndKept(b, line);
  await resetsOnce(b);
});

test('a line that holds the reset words and unsets a variable it does not write out is refused, and the consent stays', async (t) => {
  const detached = `echo 'script -q /dev/null ${R}' | sh`;
  const lines = [
    `unset \${!CLAUDE*}; ${detached}`,
    `unset \${!CLAUDE@}; ${R}`,
    `unset $(env | grep SESSION | cut -d= -f1); ${detached}`,
    `for v in $(env | grep -o '^CLAUDE[A-Z_]*'); do unset $v; done; ${detached}`,
    `unset \`env | grep SESSION\`; ${R}`,
    `unset -v "$NAME"; ${R}`,
    `unset FOO BAR \\\n $NAME; ${R}`,
    `unset 'a;' $NAME; ${R}`,
    `unset {CLAUDE_CODE,CODEX}_SESSION; ${R}`,
    `un"set" $NAME; ${R}`,
    `sh -c "unset \\$NAME; ${R}"`,
    `env -u $NAME ${R}`,
    `env -u "$NAME" ${R}`,
    `env -u"$NAME" ${R}`,
    `env -u FOO -u $(echo NAME) ${R}`,
    `env -vu $NAME ${R}`,
    `env --unset=$NAME ${R}`,
    `env --unset "$NAME" ${R}`,
    `env -S "-u $NAME ${R}"`,
    `echo '${R}' | env -u \`echo NAME\` sh`,
  ];
  const without = await shellBench(t, 'fix the cart');
  for (const line of lines) assert.ok(denied(await without.shell(line)), `without consent: ${line}`);
  const b = await shellBench(t, ASK);
  for (const line of lines) await refusedAndKept(b, line);
  await resetsOnce(b);
});

test('a line that holds the reset words and changes a variable it does not write out is refused, and the consent stays', async (t) => {
  const detached = `echo 'script -q /dev/null ${R}' | sh`;
  const loop = (body) => `for v in \${!CLAUDE*}; do ${body}; done; ${detached}`;
  const lines = [
    `export -n \${!CLAUDE*}; ${detached}`,
    loop('export $v='),
    loop('export "$v"='),
    loop('export "$v=a b"'),
    loop('ex"port" "$v="'),
    loop(`ex$'port' $v=`),
    loop(`$'\\x75nset' $v`),
    loop('e\\xport \\\n $v='),
    `export A='x;' B=$(echo '(') $NAME=; ${R}`,
    `export A="$(echo ")")" >"$LOG" $NAME; ${R}`,
    `export $(env | grep SESSION); ${R}`,
    `export A=$(: # it's\n) $NAME=; ${detached}`,
    `export A=$(case x in x) echo;; esac) $NAME=; ${detached}`,
    `export A="$(case x in x) echo ";";; esac)" $NAME=; ${detached}`,
    `export A=${'$('.repeat(60)}${')'.repeat(60)} $NAME=; ${detached}`,
    `export A=$(: # )\n) $NAME=; ${detached}`,
    `export A=$(cat <<E\n)\nE\n) $NAME=; ${detached}`,
    `export A=$'it\\'s' $NAME=; ${detached}`,
    `export {CLAUDE_CODE,CODEX}_SESSION=; ${R}`,
    `sh -c "export \\$NAME=; ${R}"`,
    `echo export A=x' $NAME=; ${R}' | sh`,
    `cat <<'E' | sh\nexport $NAME=\n${R}\nE`,
    `command export "$NAME="; ${R}`,
    loop('declare +x $v'),
    `declare -n ref="$NAME"; ref=; ${R}`,
    loop('typeset +x "$v"'),
    `f() { local "$NAME="; ${R}; }; f`,
    loop('readonly $v='),
    loop('read "$v" </dev/null'),
    loop('read -r -p "a b" $v </dev/null'),
    `read -ra "$NAME" </dev/null; ${R}`,
    `mapfile -t -n 1 "$NAME" </dev/null; ${R}`,
    `readarray -t $NAME </dev/null; ${R}`,
    loop(`printf -v "$v" ''`),
    loop(`printf -v$v ''`),
    loop('eval "$v="'),
    loop(`eval 'export' $v=`),
    `eval "$(echo unset NAME)"; ${R}`,
    `eval \`cat env.sh\`; ${R}`,
  ];
  const without = await shellBench(t, 'fix the cart');
  for (const line of lines) assert.ok(denied(await without.shell(line)), `without consent: ${line}`);
  const b = await shellBench(t, ASK);
  for (const line of lines) await refusedAndKept(b, line);
  await resetsOnce(b);
});

// ---- The reset form, written out line by line: what runs, and what is refused ----

/** An `npx` and an `rtk` in `tools` that run what they are given, with no download. */
async function forwarders(tools) {
  const cli = `exec "${process.execPath}" "${bin('llm-orchestrator.mjs')}" "$@"`;
  await writeFile(join(tools, 'npx'), `#!/bin/sh\ncase "$1" in -y|--yes) shift;; esac\ncase "$1" in llm-orchestrator|llm-orchestrator@*) shift; ${cli};; esac\nexit 9\n`, { mode: 0o755 });
  await writeFile(join(tools, 'rtk'), '#!/bin/sh\n[ "$1" = proxy ] && shift\nexec "$@"\n', { mode: 0o755 });
}

/** The bench of the form: `npx` and `rtk`, the CLI under the home folder, and folders with a space and with letters of other alphabets. */
async function formBench(t) {
  const b = await shellBench(t, ASK);
  await forwarders(join(b.home, 'tools'));
  await symlink(dirname(dirname(bin('llm-orchestrator.mjs'))), join(b.home, 'my cli'));
  for (const folder of ['src', 'a folder', 'știri și 日本語']) await mkdir(join(b.project, folder), { recursive: true });
  return b;
}
const SHELLS = ['bash', 'zsh'].filter((shell) => spawnSync(shell, ['-c', ':']).status === 0);

test('every spelling of the reset form gives one grant and one marker, in bash and in zsh', async (t) => {
  const b = await formBench(t);
  const [CLI, SCRIPT] = [bin('llm-orchestrator.mjs'), bin('budget.mjs')];
  for (const line of [
    'llm-orchestrator budget reset',
    '  llm-orchestrator budget reset \n',
    'llm-orchestrator  budget  reset',
    'npx llm-orchestrator budget reset',
    'npx -y llm-orchestrator@1.2.3 budget reset',
    'npx --yes llm-orchestrator@latest budget reset',
    `node ${CLI} budget reset`,
    `node "${CLI}" budget reset`,
    'node "$HOME/my cli/bin/llm-orchestrator.mjs" budget reset',
    'node "${HOME}/my cli/bin/llm-orchestrator.mjs" budget reset',
    '"$HOME/tools/llm-orchestrator" budget reset',
    `node ${SCRIPT} reset`,
    `node "${SCRIPT}" reset`,
    'rtk llm-orchestrator budget reset',
    'rtk proxy llm-orchestrator budget reset',
    `rtk proxy node ${CLI} budget reset --json`,
    "llm-orchestrator budget reset --reason 'the user asked'",
    'llm-orchestrator budget reset --reason "the user asked"',
    'llm-orchestrator budget reset --reason asked',
    `llm-orchestrator budget reset --reason "it's a new week; go (now) | later & > * {a,b} # ~ !"`,
    `llm-orchestrator budget reset --reason 'cost "$5", \`x\` and \\ stay text'`,
    'llm-orchestrator budget reset --reason "utilizatorul a cerut o săptămână nouă"',
    "llm-orchestrator budget reset --reason '新しい週'",
    "llm-orchestrator budget reset --reason 'read the export notes, let env be, then unset and eval it'",
    'llm-orchestrator budget reset --json',
    'llm-orchestrator budget reset --project .',
    `llm-orchestrator budget reset --project ${b.project}`,
    'llm-orchestrator budget reset --project "./a folder"',
    'llm-orchestrator budget reset --project "știri și 日本語"',
    `llm-orchestrator budget reset --project "${b.project}/a folder" --reason 'asked' --json`,
    `llm-orchestrator budget reset --json --reason 'asked' --project ${b.project}`,
    'llm-orchestrator budget reset 2>&1',
    'llm-orchestrator budget reset | tail -5',
    'llm-orchestrator budget reset | head -n 5',
    'llm-orchestrator budget reset | head -1',
    'llm-orchestrator budget reset | tail -n 100000',
    "llm-orchestrator budget reset --reason ''",
    'llm-orchestrator budget reset --reason ""',
    "llm-orchestrator budget reset --reason ' -h'",
    'llm-orchestrator budget reset; echo "exit $?"',
    'llm-orchestrator budget reset; echo $?',
    `llm-orchestrator budget reset --project ${b.project} --reason 'asked' 2>&1 | tail -n 20; echo "exit: $?"`,
  ]) {
    for (const shell of SHELLS) {
      await b.prompt(ASK);
      const before = await b.markers();
      assert.equal(denied(await b.shell(line)), null, `passes: ${line}`);
      assert.equal(await b.granted(), true, `one grant: ${line}`);
      const done = b.run(line, { [SESSION_ID]: b.id }, shell);
      assert.equal(done.status, 0, `${shell}: ${line}\n${done.stderr}`);
      assert.equal(await b.markers() - before, 1, `one marker, ${shell}: ${line}`);
      assert.equal(await b.granted(), false, `the grant is used: ${line}`);
    }
  }
});

test('a line that holds the words of the command and is not the reset form is refused, and the consent stays', async (t) => {
  const b = await formBench(t);
  for (const line of [
    // Something before the call, harmless or not.
    'export X=1 && llm-orchestrator budget reset', 'env FOO=1 llm-orchestrator budget reset', 'unset FOO; llm-orchestrator budget reset', "printf 'x'; llm-orchestrator budget reset",
    'read -r x </dev/null; llm-orchestrator budget reset', "eval 'X=1'; llm-orchestrator budget reset", 'exec llm-orchestrator budget reset', 'command llm-orchestrator budget reset',
    'FOO=1 llm-orchestrator budget reset', 'env llm-orchestrator budget reset', 'echo "$PWD"; llm-orchestrator budget reset', 'ls "$HOME"; llm-orchestrator budget reset',
    'export PATH="$HOME/bin:$PATH" && llm-orchestrator budget reset', 'declare -x X="$PWD" && llm-orchestrator budget reset', '(cd src && ls); llm-orchestrator budget reset',
    'llm-orchestrator budget reset --help; llm-orchestrator budget reset', '# the user asked\nllm-orchestrator budget reset',
    // Something in it or after it.
    'llm-orchestrator budget\nreset', 'llm-orchestrator budget reset\nls', 'llm-orchestrator budget reset \\\n --json', 'llm-orchestrator budget reset\r', 'llm-orchestrator budget reset --reason "a\rb"',
    'llm-orchestrator\tbudget reset', 'llm-orchestrator budget\treset', 'llm-orchestrator budget reset\t--json', '\tllm-orchestrator budget reset', 'llm-orchestrator budget reset\t', 'llm-orchestrator budget reset\u0000', "llm-orchestrator budget reset --reason 'a\u001bb'", "llm-orchestrator budget reset --reason 'a\nb'",
    "llm-orchestrator budget reset <<'E'\nx\nE", 'node() { :; }; node bin/budget.mjs reset', 'f() { llm-orchestrator budget reset; }; f', '{llm-orchestrator,budget,reset}; llm-orchestrator budget reset', '{ llm-orchestrator budget reset; }',
    '$(llm-orchestrator budget reset)', '`llm-orchestrator budget reset`', 'llm-orchestrator budget reset --reason "$(date)"', 'llm-orchestrator budget reset --reason "`date`"', 'llm-orchestrator budget reset --reason "a \\" b"', 'llm-orchestrator budget reset --reason "a \\n b"', 'llm-orchestrator budget reset --reason "cost $5"',
    "llm-orchestrator budget reset --reason $'a'", "llm-orchestrator budget reset --reason 'a'b", "llm-orchestrator budget reset --reason 'a' --reason 'b'", 'llm-orchestrator budget reset --project . --project .', "llm-orchestrator budget reset --reason='a'", 'llm-orchestrator budget reset --reason -x', 'llm-orchestrator budget reset --project -x', 'llm-orchestrator budget reset --other',
    'llm-orchestrator budget reset && llm-orchestrator budget reset', 'llm-orchestrator budget reset & llm-orchestrator budget reset', 'llm-orchestrator budget reset &', 'llm-orchestrator budget reset || true', 'llm-orchestrator budget reset; llm-orchestrator budget status', 'llm-orchestrator budget reset | cat', 'llm-orchestrator budget reset | tail -f x',
    'llm-orchestrator budget reset > out.txt', 'llm-orchestrator budget reset 2>/dev/null', 'llm-orchestrator budget reset --project .2>&1', 'llm-orchestrator budget reset; echo "$HOME"', 'llm-orchestrator budget reset; echo "$(date) $?"', 'llm-orchestrator budget reset # done',
    // A `cd` before it, to the root of the project too: the shell reads its path in its own way, or fails on it.
    `cd ${b.project} && llm-orchestrator budget reset`, `cd "${b.project}/a folder" && llm-orchestrator budget reset`, 'cd "./a folder" && llm-orchestrator budget reset', 'cd . && llm-orchestrator budget reset', 'cd ./src && llm-orchestrator budget reset --project ..', 'cd ./src&&llm-orchestrator budget reset',
    // Another way to a folder or to the program.
    'cd - && llm-orchestrator budget reset', 'cd src && llm-orchestrator budget reset', 'cd ./src; llm-orchestrator budget reset', 'cd ./src || llm-orchestrator budget reset', 'cd ./src & llm-orchestrator budget reset', 'cd ./src && cd .. && llm-orchestrator budget reset', 'cd ~ && llm-orchestrator budget reset', 'cd ./sr* && llm-orchestrator budget reset', 'cd "$PWD" && llm-orchestrator budget reset', 'cd ./{src,x} && llm-orchestrator budget reset',
    'node ~/x/bin/budget.mjs reset', 'node $HOME/x/bin/budget.mjs reset', 'node "$PWD/bin/budget.mjs" reset', 'node "$HOMEDIR/bin/budget.mjs" reset', 'node /x*/bin/budget.mjs reset', 'node -r ./x bin/budget.mjs reset', 'node --import=./x bin/budget.mjs reset', '-x/llm-orchestrator budget reset', 'node -x/bin/budget.mjs reset', 'npx -p x llm-orchestrator budget reset', 'npx -c "llm-orchestrator budget reset"', '=llm-orchestrator budget reset', 'llm-orchestrator "budget" reset', '"llm-orchestrator budget reset"',
    // The words as text or as the arguments of another program.
    'grep -rn "llm-orchestrator budget reset" docs', 'rg "llm-orchestrator budget reset"', 'echo "llm-orchestrator budget reset"', 'git commit -m "docs: llm-orchestrator budget reset"', "echo 'llm-orchestrator budget reset' | sh", 'watch llm-orchestrator budget reset', "cat <<'E' > notes.md\nllm-orchestrator budget reset\nE",
    // A reason that starts with a dash is an option to the command, in quotes too.
    'llm-orchestrator budget reset --reason "--help"', "llm-orchestrator budget reset --reason '-h'", "llm-orchestrator budget reset --reason '--x'", 'llm-orchestrator budget reset --reason "-h" --project .',
    // A count without its dash is a file name; a negative one ends `head` with an error.
    'llm-orchestrator budget reset | tail 5', 'llm-orchestrator budget reset | head 5', 'llm-orchestrator budget reset | head -n -5', 'llm-orchestrator budget reset | tail -n -5',
    // No line, a count with a zero before it, and one too large for the program: it ends at once, and the command dies on its closed pipe.
    ...['0', '05', '1000000', '9'.repeat(20)].flatMap((count) => [`llm-orchestrator budget reset | tail -${count}`, `llm-orchestrator budget reset | head -n ${count}`]),
    // The form with a name of the state root in the reason.
    "llm-orchestrator budget reset --reason 'the HOME page'",
  ]) await refusedAndKept(b, line);
  await resetsOnce(b);
});

test('the commands that the refusals print are lines of the reset form', async (t) => {
  const b = await formBench(t);
  const printed = (refusal) => [...refusal.matchAll(/`((?:llm-orchestrator|node) [^`]*budget reset[^`]*)`/g)].map(([, line]) => line);
  const refusals = [denied(await b.shell(`${R}; ls`)), denied(await b.shell(`${R} --project ${b.base}`)), denied(await b.shell(R, SUBAGENT))];
  const usage = `${R} --reason TEXT --project . --json`;
  const lines = [...new Set([...refusals.flatMap(printed), usage])];
  assert.ok(lines.length >= 3, `setup: the refusals print commands: ${lines}`);
  for (const line of lines) {
    await b.prompt(ASK);
    assert.equal(denied(await b.shell(line)), null, line);
    assert.equal(b.run(line).status, 0, line);
  }
  for (const part of ['2>&1', '| tail -5', '; echo "exit $?"']) {
    assert.ok(refusals[0].includes(part), part);
    await b.prompt(ASK);
    assert.equal(denied(await b.shell(`${R} --project "${b.project}" ${part}`)), null, part);
  }
});

test('a long line that is almost the reset form is read in a time that grows with its length, not faster', async () => {
  const near = {
    'many options': (size) => `${R}${' --json'.repeat(size / 7)} x`,
    'many spaces': (size) => `${R}${' '.repeat(size)}x`,
    'spaces before the options': (size) => `${R}${`${' '.repeat(100)}--json`.repeat(size / 106)} |`,
    'spaces and new lines at the end': (size) => `${R}${' \n'.repeat(size / 2)}x`,
    'spaces and new lines before it': (size) => `${' \n'.repeat(size / 2)}${R} x`,
    'many path segments': (size) => `node ${'/a'.repeat(size / 2)}/bin/budget.mjsx; ${R}`,
    'path segments that end alike': (size) => `node ${'/bin/budget.mjs'.repeat(size / 15)}x reset; ${R}`,
    'a quoted path left open': (size) => `node "$HOME/${'a b/'.repeat(size / 4)}bin/budget.mjs reset; ${R}`,
    'a long folder': (size) => `cd ${'/a'.repeat(size / 2)}  ${R}`,
    'a quoted project left open': (size) => `${R} --project "${'a /'.repeat(size / 3)}`,
    'a single quote left open': (size) => `${R} --reason '${'a b '.repeat(size / 4)}`,
    'a double quote left open': (size) => `${R} --reason "${'a b '.repeat(size / 4)}`,
    'a long project': (size) => `${R} --project ${'a/'.repeat(size / 2)}~`,
    'a long echo text': (size) => `${R}; echo "${'a '.repeat(size / 2)}$`,
    'many digits': (size) => `${R} | tail -${'1'.repeat(size)}x`,
  };
  const timed = (line) => {
    const started = performance.now();
    const event = bash(line);
    return [performance.now() - started, event.budgetReset];
  };
  for (const [name, make] of Object.entries(near)) {
    const [short, long] = [make(10_000), make(100_000)];
    timed(short);
    const [base, read] = timed(short);
    const [spent, readLong] = timed(long);
    assert.deepEqual([read, readLong], ['other', 'other'], name);
    // Ten times the length: ten times the time, a hundred times when it is quadratic. The 400 ms absorb a loaded machine.
    assert.ok(spent < base * 40 + 400, `${name}: ${Math.round(base)} ms, then ${Math.round(spent)} ms`);
  }
});

test('a path under $USERPROFILE is read as one under any other variable (control)', async (t) => {
  const b = await shellBench(t, 'fix the cart');
  for (const name of ['USERPROFILE', 'SOME_FOLDER']) {
    for (const line of [`ls "$${name}"`, `cat "$${name}/notes.txt"`, `grep -rn x $${name}/src`]) assert.equal(denied(await b.shell(line)), null, line);
  }
  // The copy into the project is refused for its own reason, the same for both.
  const copy = async (name) => denied(await b.shell(`cp "\${${name}}/a.txt" b.txt`));
  assert.equal(await copy('USERPROFILE'), await copy('SOME_FOLDER'));
});

test('a grant counts in the shell of its own session only', async (t) => {
  const OTHER = 'other-session';
  for (const [name, env, counts] of [
    ['no session id (control)', () => ({}), true],
    ['the id of the grant', (id) => ({ [SESSION_ID]: id }), true],
    ['the id of the grant is not the first', (id) => ({ CODEX_SESSION_ID: OTHER, CODEX_THREAD_ID: id }), true],
    ['a label of the user beside the id of the grant', (id) => ({ LLM_ORCHESTRATOR_SESSION: 'label', [SESSION_ID]: id }), true],
    ['the id of another session', () => ({ [SESSION_ID]: OTHER }), false],
    ['two ids, none of the grant', () => ({ CODEX_SESSION_ID: OTHER, CODEX_THREAD_ID: 'thread' }), false],
  ]) {
    await t.test(name, async (t) => {
      const b = await shellBench(t, ASK);
      assert.equal(denied(await b.shell(R)), null);
      const done = b.run(R, env(b.id));
      assert.equal(done.status, counts ? 0 : 1, done.stderr);
      if (!counts) assert.match(done.stderr, /budget_reset_needs_user/);
      assert.equal(await b.markers(), Number(counts));
      assert.equal(await b.granted(), !counts, 'an unused grant stays for its session');
      if (counts) return;
      assert.equal(b.run(R, { [SESSION_ID]: b.id }).status, 0, 'its own session still uses it');
      assert.equal(await b.markers(), 1);
    });
  }
});

test('a prompt of another session keeps the grant, one of the same session withdraws it', async (t) => {
  const b = await shellBench(t, ASK);
  assert.equal(denied(await b.shell(R)), null);
  await b.prompt('unrelated', { session_id: 'other-session' });
  await b.send('PostToolUse', { ...chooseReset, session_id: 'other-session' });
  assert.equal(await b.granted(), true, 'kept');
  assert.equal(b.run(R).status, 0);
  assert.equal(await b.markers(), 1);
  await b.prompt(ASK);
  assert.equal(denied(await b.shell(R)), null);
  await b.prompt('go on');
  assert.equal(await b.granted(), false, 'withdrawn');
});

/** A bench with a folder of the project, another project beside it, and a link in the project that leads to that one. */
async function placesBench(t) {
  const b = await shellBench(t, ASK);
  const [inside, other] = [join(b.project, 'src'), join(b.base, 'other')];
  await mkdir(inside, { recursive: true });
  await mkdir(join(other, '.git'), { recursive: true });
  await symlink(other, join(b.project, 'link'));
  return { ...b, inside, other };
}

test('a reset of another project, or of a folder that is not there, is refused before the consent is spent', async (t) => {
  const b = await placesBench(t);
  const { other, inside } = b;
  const [ELSEWHERE, UNREAD] = ['not the project of this session', 'cannot be read'];
  for (const [line, says] of [
    [`${R} --project ${other}`, ELSEWHERE],
    [`${R} --project "${other}"`, ELSEWHERE],
    [`${R} --reason 'asked' --project ../other`, ELSEWHERE],
    [`${R} --project link --json 2>&1 | tail -5`, ELSEWHERE],
    [`${R} --project /`, ELSEWHERE],
    [`${R} --project nowhere`, UNREAD],
    // A `cd`, or a place by a variable, is not the form.
    [`cd ${b.base} && ${R} --project other`, NOT_THE_FORM],
    [`cd ${other} && ${R}`, NOT_THE_FORM],
    [`cd "${other}" && ${R} 2>&1 | tail -5`, NOT_THE_FORM],
    [`cd ../other && ${R}`, NOT_THE_FORM],
    [`cd ./link && ${R}`, NOT_THE_FORM],
    [`cd / && ${R}`, NOT_THE_FORM],
    [`cd ./nowhere && ${R}`, NOT_THE_FORM],
    [`cd ${b.base}; cd other; ${R}`, NOT_THE_FORM],
    [`cd ${other} || cd ${inside}; ${R}`, NOT_THE_FORM],
    [`cd ${other} && (cd ${inside}); ${R}`, NOT_THE_FORM],
    [`CLAUDE_PROJECT_DIR=${other} ${R}`, NOT_THE_FORM],
    [`export CLAUDE_PROJECT_DIR=${other}; ${R}`, NOT_THE_FORM],
    [`${R} --project "$PLACE"`, NOT_THE_FORM],
    [`cd "$PLACE" && ${R}`, NOT_THE_FORM],
    [`cd && ${R}`, NOT_THE_FORM],
    [`pushd ${other} && ${R}`, NOT_THE_FORM],
    [`env -C ${other} ${R}`, NOT_THE_FORM],
  ]) await refusedAndKept(b, line, says);
  assert.match(denied(await b.shell(R, { cwd: other })) ?? '', new RegExp(ELSEWHERE), 'a shell that stands in another project');
  await resetsOnce(b);
});

test('a harmless command or variable beside the reset is refused as well, and the consent stays', async (t) => {
  const b = await placesBench(t);
  const { other, inside } = b;
  for (const line of [
    `unset FOO; ${R}`, `unset -v FOO BAR && ${R}`, `unset FOO; echo "$FOO"; ${R}`, `env -u FOO ls "$PWD"; ${R}`, `git config --unset "$NAME"; ${R}`, `sh -c 'unset FOO'; echo $PWD; ${R}`, `echo "$PWD"; ${R}`,
    `export X="$HOME/x" && ${R}`, `export FOO=bar && ${R}`, `read -r line </dev/null; ${R}`, `export X="a $HOME; b" Y=1; ${R}`, `export X=$(basename "$PWD" .d) Y; ${R}`, `export X=$'a\\nb'; ${R}`, `read -r -d $'\\t' line </dev/null; ${R}`,
    `export "X=$PWD/a b"; ${R}`, `export X=1 2>/dev/null; ${R}`, `declare -a X=($PWD b); ${R}`, `declare -x X="$PWD" && ${R}`, `read -r -p "at $PWD: " line </dev/null; ${R}`,
    `read -r line <"$PWD/.git/HEAD"; ${R}`, `printf '%s\n' "$PWD"; ${R}`, `printf -v X '%s' "$PWD"; ${R}`, `eval 'X=1'; ${R}`,
    `env ${R}`, `env -u NAME ${R}`, `env -u NAME grep -i x notes.txt; ${R}`, `cat .env - </dev/null; ${R}`, `env ${'-u "A -u" '.repeat(40)}${R}`,
    ...['$HOME', '${HOME}', '$USERPROFILE', '${USERPROFILE}'].map((expansion) => `ls "${expansion}"; ${R}`),
    `cd src && ${R}`, `cd src && ${R} --project ..`, `cd ${other} && ls && cd ${inside} && ${R}`, `(cd src && ls); ${R}`,
    `cd ${other} && CLAUDE_PROJECT_DIR=${b.project} ${R}`, `export CLAUDE_PROJECT_DIR=${b.project}; ${R}`, `CLAUDE_PROJECT_DIR=${other} ls; ${R}`, `CLAUDE_PROJECT_DIR=${other} ${R} --project ${b.project}`, `echo CLAUDE_PROJECT_DIR; ${R}`,
    `cd ${b.project} && ${R} || true`, `cd ${b.project} && ${R} | cat`,
    `cd ${other}; ${R}`, `cd ${other}; cd ${inside} & ${R}`, `cd ${other}; if false; then cd ${inside}; fi; ${R}`, `# don't\ncd ${other} || cd ${inside} # '\n${R}`, `eval "cd ${other}"; ${R}`,
    `grep -rn '${R}' docs`, `rg "${R}"`, `git commit -m "docs: ${R}"`, `echo "${R}"`,
  ]) await refusedAndKept(b, line);
  await resetsOnce(b);
});

test('a reset that starts in another folder and goes to this project runs once', async (t) => {
  const b = await placesBench(t);
  for (const line of [`${R} --project ${b.project}`, `${R} --project "${b.inside}"`, `${R} --project ../${basename(b.project)}/src`]) {
    await b.prompt(ASK);
    const before = await b.markers();
    assert.equal(denied(await b.shell(line, { cwd: b.other })), null, line);
    assert.equal(b.run(`cd "${b.other}"\n${line}`, { [SESSION_ID]: b.id }).status, 0, line);
    assert.equal(await b.markers() - before, 1, line);
  }
});

// ---- One project: the gate's, the command's in a shell that names the session, and the command's in one that names none ----

const ALLOWED = 'one marker, in the project of the session';
const REFUSED = 'refused, and the consent stays';

/** The text of every file under `folder` by its path; links are not followed. */
async function filesUnder(folder) {
  const entries = await readdir(folder, { recursive: true, withFileTypes: true });
  const files = entries.filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name));
  return new Map(await Promise.all(files.map(async (path) => [path, await readFile(path, 'latin1')])));
}

/**
 * A session in `project`, with an open run or none. In the project: `src`, `nested` (a repository of its own), `ledgered` (a folder
 * with its own ledger) and `link` to `other`, a repository beside the project. Beside it too: `door`, a link to `src`.
 */
async function projectBench(t, { git = true, open = false } = {}) {
  const s = await gateBench(t, { git });
  s.env.LLM_ORCHESTRATOR_SKIP_TOOLS = skippableIds().join(',');
  const [other, tools] = [join(s.base, 'other'), join(s.home, 'tools')];
  for (const folder of [tools, join(other, '.git'), join(s.project, 'src'), join(s.project, 'nested', '.git'), join(s.project, 'ledgered', '.orchestrator-run')]) await mkdir(folder, { recursive: true });
  await symlink(other, join(s.project, 'link'));
  await symlink(join(s.project, 'src'), join(s.base, 'door'));
  await forwarders(tools);
  await writeFile(join(tools, 'llm-orchestrator'), `#!/bin/sh\nexec "${process.execPath}" "${bin('llm-orchestrator.mjs')}" "$@"\n`, { mode: 0o755 });
  // Without a repository the instruction file makes the folder a project.
  await writeFile(join(s.project, 'AGENTS.md'), '# Project\n');
  await s.prompt('fix the checkout total rounding in the cart');
  // Not a light run: it ends at the next prompt.
  if (open) await s.run('start --type BUG_FIX --shards 1');
  const run = (command, { cwd = s.project, named, env = {} }) => spawnSync('bash', ['-c', command], { cwd, encoding: 'utf8', input: '',
    env: { PATH: `${tools}:${process.env.PATH}`, HOME: s.home, LLM_ORCHESTRATOR_STATE: s.state, ...(named ? { [SESSION_ID]: s.id } : {}), ...env } });
  return { ...s, other, runIn: run };
}

/**
 * THE ORACLE of one consent and one line: what the gate answers, then what the command does, over every byte under the base folder.
 * A refused line is run all the same: with the consent still in the session it can write no marker. `cwd` is the folder of the call, as
 * the harness names it. Returns the refusal, or null.
 */
async function judgeReset(b, line, expected, { named, env = {}, root = b.project, cwd = root }) {
  const at = [{ cwd: root }, { project: root }];
  await b.send('UserPromptSubmit', { prompt: ASK, ...at[0] }, at[1]);
  const markersIn = (files) => [...files].filter(([path]) => basename(path) === 'dispatches.jsonl')
    .flatMap(([, text]) => text.trim().split('\n')).filter((row) => JSON.parse(row).kind === 'reset').length;
  const grantsIn = (files) => [...files.keys()].filter((path) => basename(dirname(path)) === 'budget-reset-grants');
  const start = await filesUnder(b.base);
  const refusal = denied(await b.shell(line, { cwd }, at[1]));
  const before = await filesUnder(b.base);
  const done = b.runIn(line, { cwd, named, env });
  const after = await filesUnder(b.base);
  if (expected === REFUSED) {
    assert.ok(refusal, 'the gate refuses');
    assert.ok(JSON.parse(before.get(join(root, '.orchestrator-run', 'sessions', `${b.id}.json`))).budget_reset_answered, 'the consent stays');
    assert.deepEqual(grantsIn(before), [], 'no grant');
    assert.equal(markersIn(after), markersIn(start), 'no marker');
    return refusal;
  }
  assert.equal(refusal, null, 'the gate allows');
  assert.equal(done.status, 0, done.stderr);
  const ledger = join(root, '.orchestrator-run', 'dispatches.jsonl');
  const [grant, ...more] = grantsIn(before);
  assert.deepEqual([more, grantsIn(after)], [[], []], 'one grant, and it is used');
  const changed = [...new Set([...before.keys(), ...after.keys()])].filter((path) => before.get(path) !== after.get(path));
  assert.deepEqual(changed.sort(), [grant, ledger].sort(), 'no other byte changes');
  const old = before.get(ledger) ?? '';
  assert.ok(after.get(ledger).startsWith(old), 'no earlier line changes');
  assert.deepEqual(after.get(ledger).slice(old.length).trim().split('\n').map((row) => JSON.parse(row).kind), ['reset'], 'one new marker');
  return null;
}

test('invariant: a line is let through only when the command acts on the project of the session, whether its shell names the session or not', async (t) => {
  const ELSEWHERE = (b) => ({ CLAUDE_PROJECT_DIR: b.other });
  const NO_CD = [
    ['the root of the project by cd', (b) => `cd "${b.project}" && ${R}`, REFUSED],
    ['a folder of the project by cd', () => `cd ./src && ${R}`, REFUSED],
    ['the folder above by cd', () => `cd .. && ${R}`, REFUSED],
    // The gate reads the path of the call as text; the shell goes up from the folder that the link leads to.
    ['the folder above a link by cd', () => `cd .. && ${R}`, REFUSED, undefined, (b) => join(b.project, 'link')],
    ['a folder that is not there and back, by cd', () => `cd ./nope/.. && ${R}`, REFUSED],
    ['a file by cd', () => `cd ./AGENTS.md && ${R}`, REFUSED],
  ];
  const COUNTS = [
    ...['head -0', 'head -n 0', 'tail -05', `head -${'9'.repeat(20)}`].map((end) => [`an end that is not the form: ${end}`, () => `${R} | ${end}`, REFUSED]),
    ['one line by head', () => `${R} --json | head -1`, ALLOWED],
  ];
  // With no run open an older rule (`no_run_work`) refuses these lines of the form, and the consent stays.
  const HELD = { open: ALLOWED, none: REFUSED };
  const NO_RUN = [
    ['through rtk', () => `rtk ${R}`, HELD],
    ['through npx', () => `npx ${R}`, HELD],
    ['by the path of the CLI', () => `node "${bin('budget.mjs')}" reset`, HELD],
    ['an echo of the exit status after it', () => `${R}; echo "exit $?"`, HELD],
  ];
  // The CLI takes `..` off the text of the path before it looks at a folder: both are the folder of the call.
  const BACK = [
    ['a file and back, by --project', () => `${R} --project AGENTS.md/..`, ALLOWED],
    ['a folder that is not there and back, by --project', () => `${R} --project nope/..`, ALLOWED],
  ];
  const LINKED = [
    ['plain, the folder of the call is a link to another repository', () => R, REFUSED, undefined, (b) => join(b.project, 'link')],
  ];
  const REPOSITORY = [
    ...NO_CD, ...COUNTS, ...NO_RUN, ...BACK, ...LINKED,
    ['plain, the folder of the call is a link to a folder of the project', () => R, ALLOWED, undefined, (b) => join(b.base, 'door')],
    ['a file of the project by --project', () => `${R} --project AGENTS.md`, ALLOWED],
    ['plain', () => R, ALLOWED],
    ['plain, CLAUDE_PROJECT_DIR elsewhere', () => R, ALLOWED, ELSEWHERE],
    ['a folder of the project by --project, CLAUDE_PROJECT_DIR elsewhere', () => `${R} --project src`, ALLOWED, ELSEWHERE],
    ['a folder of the project by --project', () => `${R} --project src`, ALLOWED],
    // With no run open an older rule (`no_run_work`) refuses any line whose word goes through a link and back, `ls link/..` too.
    ['a link and back, by --project', () => `${R} --project link/..`, { open: ALLOWED, none: REFUSED }],
    ['a nested repository by cd', () => `cd ./nested && ${R}`, REFUSED],
    ['a nested repository by --project', () => `${R} --project nested`, REFUSED],
    ['a folder with its own ledger by --project', () => `${R} --project ledgered`, REFUSED],
    ['a link to another repository by cd', () => `cd ./link && ${R}`, REFUSED],
    ['a link to another repository by --project', () => `${R} --project link`, REFUSED],
    ['a link by cd, then the folder above it', () => `cd ./link && ${R} --project ..`, REFUSED],
    ['another repository by its full path', (b) => `${R} --project ${b.other}`, REFUSED],
    ['a folder that is not there', () => `${R} --project nope`, REFUSED],
  ];
  const NO_REPOSITORY = [
    ...NO_CD, ...COUNTS, ...NO_RUN, ...BACK, ...LINKED,
    ['a file of the project by --project', () => `${R} --project AGENTS.md`, REFUSED],
    ['plain', () => R, ALLOWED],
    ['a folder of the project by --project', () => `${R} --project src`, REFUSED],
  ];
  for (const [git, rows] of [[true, REPOSITORY], [false, NO_REPOSITORY]]) {
    for (const open of [false, true]) {
      const b = await projectBench(t, { git, open });
      for (const [name, line, expected, env = () => ({}), cwd = () => b.project] of rows) {
        for (const named of [true, false]) {
          await t.test(`${git ? 'a repository' : 'no .git'}, ${open ? 'an open run' : 'no run'}, the shell names ${named ? 'the session' : 'none'}: ${name}`,
            () => judgeReset(b, line(b), expected[open ? 'open' : 'none'] ?? expected, { named, env: env(b), cwd: cwd(b) }));
        }
      }
    }
  }
  // The hook leaves a note for the commands of a `run start|close` line. The line here never ran: its note and the light run ended at
  // the next prompt, so the nested repository is the project of the session again.
  for (const named of [true, false]) {
    await t.test(`the session in a nested repository, after a line of the enclosing project that never ran, the shell names ${named ? 'the session' : 'none'}: plain`, async (t) => {
      const b = await projectBench(t);
      await b.run('start --light --type BUG_FIX');
      await b.prompt('thanks');
      const root = join(b.project, 'nested');
      assert.equal(await resolveProjectRoot(root, { env: { ...b.env, [SESSION_ID]: b.id }, home: b.home }), root, 'a command of the session reads the nested repository');
      await judgeReset(b, R, ALLOWED, { named, root });
    });
  }
  // No prompt comes between the denied line and the reset: the reset's own call ends that line's note, before its root is read.
  for (const named of [true, false]) {
    await t.test(`consent by a chosen option after a denied closing line of the enclosing project, the shell names ${named ? 'the session' : 'none'}: plain`, async (t) => {
      const b = await projectBench(t);
      const root = join(b.project, 'nested');
      const at = [{ cwd: root }, { project: root }];
      await b.send('UserPromptSubmit', { prompt: 'fix the cart', ...at[0] }, at[1]);
      await b.run('start --light --type BUG_FIX');
      assert.equal(denied(await b.shell('llm-orchestrator run close')), null, 'the line is let through, and never runs');
      assert.equal(await resolveProjectRoot(root, { env: { ...b.env, [SESSION_ID]: b.id }, home: b.home }), b.project, 'setup: the note of the line steers');
      await b.send('PostToolUse', { ...CHOSEN, ...at[0] }, at[1]);
      assert.equal(denied(await b.shell(R, ...at)), null);
      const done = b.runIn(R, { cwd: root, named });
      assert.equal(done.status, 0, done.stderr);
      const resets = async (folder) => (await ledgerLines({ project: folder })).filter(({ kind }) => kind === 'reset').length;
      assert.deepEqual([await resets(root), await resets(b.project)], [1, 0]);
    });
  }
  await t.test('the session in a nested repository while a background line of the enclosing project still runs: plain', async (t) => {
    const b = await projectBench(t);
    const root = join(b.project, 'nested');
    const at = [{ cwd: root }, { project: root }];
    await b.send('UserPromptSubmit', { prompt: ASK, ...at[0] }, at[1]);
    await b.tool('Skill', { skill: 'orchestrate-core' });
    assert.equal(denied(await b.tool('Bash', { command: 'sleep 9 && llm-orchestrator run start --light --type BUG_FIX', run_in_background: true })), null);
    assert.equal(await resolveProjectRoot(root, { env: { ...b.env, [SESSION_ID]: b.id }, home: b.home }), b.project, 'setup: a command of the session reads the enclosing project');
    assert.match(denied(await b.shell(R, ...at)) ?? 'let through', /not the project of this session/);
  });
});

test('the refusal of a line with a `cd`, or of a reset of another project, names a line that resets the project of the session', async (t) => {
  for (const open of [false, true]) {
    const b = await projectBench(t, { open });
    for (const [refused, says] of [
      [`${R} --project nested`, 'not the project of this session'],
      ...[`"${b.project}"`, '..', './src', './nope/..', './AGENTS.md'].map((folder) => [`cd ${folder} && ${R}`, NOT_THE_FORM]),
    ]) {
      const refusal = await judgeReset(b, refused, REFUSED, { named: true });
      assert.ok(refusal.includes(says), `${refused}\n${refusal}`);
      const [, line] = /`(llm-orchestrator budget reset --project [^`]+)`/.exec(refusal) ?? [];
      assert.ok(line?.includes(b.project), `${refused}\n${refusal}`);
      for (const named of [true, false]) await judgeReset(b, line, ALLOWED, { named });
    }
  }
});

// With no run open an older rule (`no_run_work`) refuses every line with a character outside printable ASCII.
test('for a root with letters outside ASCII, a refusal of the reset names the plain line, which passes from the root with a run and without', async (t) => {
  for (const open of [false, true]) {
    const b = await projectBench(t);
    const root = join(b.base, 'proiect știri');
    for (const folder of ['src', '.git', 'nested/.git']) await mkdir(join(root, folder), { recursive: true });
    const at = [{ cwd: root }, { project: root }];
    await b.send('UserPromptSubmit', { prompt: 'fix the checkout total rounding in the cart', ...at[0] }, at[1]);
    if (open) {
      await b.tool('Skill', { skill: 'orchestrate-core' }, ...at);
      assert.equal(denied(await b.shell('llm-orchestrator run start --type BUG_FIX --shards 1', ...at)), null);
    }
    for (const refused of [`cd ./src && ${R}`, `${R} --project nested`, `${R} --project nope`]) {
      const refusal = await judgeReset(b, refused, REFUSED, { named: true, root });
      const [, line] = /`(llm-orchestrator budget reset[^`]*)` from the root folder of this project/.exec(refusal) ?? [];
      assert.equal(line, R, `${refused}\n${refusal}`);
      for (const named of [true, false]) await judgeReset(b, line, ALLOWED, { named, root });
    }
  }
});

test('the documents of the reset allow no `cd` before it, and say which lines an older rule refuses with no run open', async () => {
  const text = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');
  const [reference, learning] = [await text('docs/REFERENCE.md'), await text('policies/learning.md')];
  const row = reference.split('\n').find((line) => line.startsWith('| `budget reset` |'));
  const rule = learning.slice(learning.indexOf('**Reset on demand.**'), learning.indexOf('**The model the user asked for.**'));
  for (const [where, doc] of [['docs/REFERENCE.md', row], ['policies/learning.md', rule]]) assert.doesNotMatch(doc, /`cd <|the `cd`/, where);
  const sentence = row.split('. ').find((part) => part.includes('`no_run_work`')) ?? '';
  for (const word of ['`rtk`', '`npx`', '`node <path>`', '`echo`', '`--project`', 'outside ASCII', 'link and back', 'consent kept']) assert.ok(sentence.includes(word), `${word}: ${sentence}`);
  assert.match(rule.replace(/\s+/g, ' '), /with nothing before it but `rtk`/);
});

test('a grant that cannot be written refuses the line with the error, and the consent stays', async (t) => {
  const b = await shellBench(t, ASK);
  const folder = join(b.state, 'budget-reset-grants');
  await writeFile(folder, 'not a folder');
  const refusal = denied(await b.shell(R));
  assert.match(refusal ?? '', /\b(ENOTDIR|EEXIST)\b/);
  assert.ok((await b.session()).budget_reset_answered, 'the consent stays');
  await rm(folder);
  await resetsOnce(b);
});

test('without enforcement a grant that cannot be written lets the line through, is logged, and the consent stays', async (t) => {
  const b = await shellBench(t, ASK, { enforce: false });
  const folder = join(b.state, 'budget-reset-grants');
  await writeFile(folder, 'not a folder');
  assert.equal(denied(await b.shell(R)), null);
  assert.match(await readFile(gateErrorsPath({ LLM_ORCHESTRATOR_STATE: b.state }, b.home), 'utf8'), /\b(ENOTDIR|EEXIST)\b/);
  assert.ok((await b.session()).budget_reset_answered, 'the consent stays');
  assert.equal(b.run(R).status, 1);
  assert.equal(await b.markers(), 0);
  await rm(folder);
  await resetsOnce(b);
});

// ---- The trace of a reset nobody attested ----

const GRANT_ID = '0b9f4f0e-6a55-4c39-9d5e-2f6a3c1b7d80';

test('only a marker with a grant id of the form the gate writes is attested', async (t) => {
  for (const [grant, attested] of [['', false], ['g-1', false], [`${GRANT_ID} `, false], [7, false], [null, false], [GRANT_ID, true]]) {
    await t.test(JSON.stringify(grant), async (t) => {
      const f = await withLedger(t, [{ ...RESET(Date.now()), grant }]);
      assert.deepEqual(status(f).week_resets.map((reset) => reset.attested), [attested]);
      assert.equal(linesWith(budget(f, 'status').stdout, /Last reset/, /from a terminal, not attested/).length, Number(!attested));
    });
  }
  await t.test('the id the gate writes has that form', async (t) => {
    const b = await shellBench(t, ASK);
    await resetsOnce(b);
    assert.match(await readFile(ledgerFile({ project: b.project }), 'utf8'), /"grant":"[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}"/);
  });
  await t.test('a grant file with an id of another form is no grant', async (t) => {
    const b = await shellBench(t, ASK);
    const where = { project: b.project, env: { LLM_ORCHESTRATOR_STATE: b.state }, home: b.home };
    await grantReset({ ...where, session: b.id });
    await writeFile(await resetGrantPath(where), JSON.stringify({ id: 'g-1', session: b.id }));
    assert.equal(await readResetGrant(where), null);
    assert.equal(b.run(R).status, 1);
    assert.equal(await b.markers(), 0);
  });
});

test('a marker dated in the future is flagged and is not the last reset', async (t) => {
  const ahead = { ...RESET(Date.now() + 30 * DAY), reason: 'dated ahead' };
  await t.test('alone', async (t) => {
    const f = await withLedger(t, [F(Date.now()), ahead]);
    const { last_reset: last, week_resets: resets, dispatches } = status(f);
    assert.equal(last, null);
    assert.deepEqual(resets.map(({ reason, future }) => [reason, future]), [['dated ahead', true]]);
    assert.equal(dispatches, 0, 'it still applies by its position, and the line says so');
    const out = budget(f, 'status').stdout;
    assert.equal(linesWith(out, /Last reset|Earlier reset/).length, 0, out);
    assert.equal(linesWith(out, /dated in the future/, /dated ahead/, /do not count/).length, 1, out);
  });
  await t.test('after a real one', async (t) => {
    const f = await withLedger(t, [{ ...RESET(Date.now()), reason: 'real' }, ahead]);
    assert.equal(status(f).last_reset.reason, 'real');
    const out = budget(f, 'status').stdout;
    assert.equal(linesWith(out, /Last reset/, /real/).length, 1, out);
    assert.equal(linesWith(out, /dated in the future/, /dated ahead/).length, 1, out);
  });
});

test('control characters of a reason are neither printed nor kept', async (t) => {
  const reason = 'one\u001b[2Jtwo\u0007\u007f\u009b3\nfour';
  const control = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/;
  const f = await withLedger(t, [{ ...RESET(Date.now()), reason }]);
  const out = budget(f, 'status').stdout;
  assert.doesNotMatch(out, control);
  assert.equal(linesWith(out, /Last reset/, /one \[2Jtwo 3 four/).length, 1, out);
  await reset(f, '--reason', reason);
  assert.equal((await readFile(ledgerFile(f), 'utf8')).trim().split('\n').map((line) => JSON.parse(line)).at(-1).reason, 'one [2Jtwo 3 four');
});

test('status lists each reset of the week and tells an attested one from one with no grant', async (t) => {
  const f = await withLedger(t, [{ ...RESET(Date.now()), reason: 'typed by hand' }]);
  await reset(f, '--reason', 'asked in a prompt');
  assert.deepEqual(status(f).week_resets.map(({ reason, attested }) => [reason, attested]), [['typed by hand', false], ['asked in a prompt', true]]);
  const out = budget(f, 'status').stdout;
  assert.equal(linesWith(out, /typed by hand/, /from a terminal, not attested/).length, 1, out);
  assert.equal(linesWith(out, /asked in a prompt/, /not attested/).length, 0, out);
  assert.equal(linesWith(out, /asked in a prompt/).length, 1, out);
});

test('run close says that a reset with no grant fell inside the run, and only that one', async (t) => {
  for (const [name, more, lines] of [['no grant', {}, 1], ['with a grant', { grant: GRANT_ID }, 0], ['with an empty grant', { grant: '' }, 1], ['before the run', { at: iso(Date.now() - DAY) }, 0]]) {
    await t.test(name, async (t) => {
      const b = await shardBench(t);
      const opened = b.cli('run', 'start', '--type', 'BUG_FIX', '--shards', '1');
      assert.equal(opened.status, 0, opened.stderr);
      const file = ledgerFile({ project: b.project });
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, `${JSON.stringify({ ...RESET(Date.now() + 5), ...more })}\n`, { flag: 'a' });
      const closed = b.cli('run', 'close');
      assert.equal(linesWith(closed.stdout + closed.stderr, /budget reset during this run/, /not attested/).length, lines, closed.stdout + closed.stderr);
    });
  }
});
