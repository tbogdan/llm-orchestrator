// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// A review whose worst finding is minor or nit is closed by a delta check; a blocker or a major still takes a new review.
// Real CLI records and the real `handleHook`, in a temp repository. Each guard has a test that fails when it is removed.
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { context, denied, gateBench } from './fixtures/gate-bench.mjs';
import { runDecisions } from '../lib/decisions.mjs';
import { deltaCheck, reviewState } from '../lib/review-state.mjs';
import { readVerdict, reviewerEntry } from '../lib/security-review.mjs';
import { listItems } from '../lib/todo.mjs';

const CLI = fileURLToPath(new URL('../bin/llm-orchestrator.mjs', import.meta.url));
const LIFTED = /lifted by a delta check/;

/** A BUG_FIX run with one reviewed change: the reviewer ran a check and ended with `message`. */
async function reviewed(t, { message = 'rank: minor\nfile:line: src/a.js:1 a name\nverdict: BLOCK', check = true } = {}) {
  const s = await gateBench(t, { git: false });
  const git = (...args) => execFileSync('git', ['-C', s.project, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { stdio: 'ignore' });
  git('init', '-q');
  await writeFile(join(s.project, '.gitignore'), '.orchestrator-run/\n');
  let clock = Date.now();
  const send = (hook_event_name, extra = {}) => {
    while (Date.now() <= clock);
    clock = Date.now();
    return s.send(hook_event_name, extra, { now: clock });
  };
  const b = { ...s, send };
  b.tool = (tool_name, tool_input, extra) => send('PreToolUse', { tool_name, tool_input, ...extra });
  b.shell = (command, extra) => b.tool('Bash', { command }, extra);
  b.cli = (...args) => {
    while (Date.now() <= clock);
    const run = spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', cwd: s.project, env: { PATH: process.env.PATH, HOME: s.home, ...s.env, LLM_ORCHESTRATOR_SESSION: s.id, CLAUDE_PROJECT_DIR: s.project } });
    clock = Date.now();
    return run;
  };
  const fixer = { agent_id: 'fix', agent_type: 'llm-orchestrator:backend-fixer' };
  b.edit = async (path, text = 'one', before = 'zero') => {
    assert.equal(denied(await b.tool('Edit', { file_path: join(s.project, path), old_string: before, new_string: text }, fixer)), null, path);
    await mkdir(dirname(join(s.project, path)), { recursive: true });
    await writeFile(join(s.project, path), text);
  };
  b.script = (command) => b.shell(command, fixer);
  b.tests = async (passed = true, command = 'npm test', end = true) => {
    const call = { tool_name: 'Bash', tool_input: { command }, tool_use_id: `test-${clock}` };
    assert.equal(denied(await send('PreToolUse', call)), null);
    const finish = () => send(passed ? 'PostToolUse' : 'PostToolUseFailure', { ...call, tool_response: { stdout: '', stderr: '', interrupted: false } });
    return end ? finish() : finish;
  };
  b.reviewer = async (id, said, { runs = true } = {}) => {
    const agent = { agent_id: id, agent_type: 'llm-orchestrator:code-reviewer' };
    await send('SubagentStart', agent);
    if (runs) await b.shell('npm test', agent);
    await send('SubagentStop', { ...agent, last_assistant_message: said });
  };
  b.record = (...args) => b.cli('review', 'record', '--verdict', 'BLOCK', ...args);
  /** The close as the gate answers it: refused (its reason) or not (its note). The first refusal for tools the run owes is passed. */
  b.close = async (command = 'llm-orchestrator run close') => {
    let output = await b.shell(command);
    if (denied(output) && !/review/i.test(denied(output))) output = await b.shell(command);
    return { refused: denied(output), note: context(output) };
  };
  await b.prompt('fix the parser of the config loader');
  await b.tool('Skill', { skill: 'orchestrate-core' });
  await b.shell('llm-orchestrator run start --type BUG_FIX --shards 1');
  const started = b.cli('run', 'start', '--type', 'BUG_FIX', '--shards', '1');
  assert.equal(started.status, 0, started.stderr);
  await b.edit('src/a.js', 'zero', 'none');
  assert.equal(b.cli('impact', 'none', '--reason', 'one internal function').status, 0);
  await b.shell('llm-orchestrator impact none --reason "one internal function"');
  if (message !== null) await b.reviewer('rev1', message, { runs: check });
  return b;
}

test('a minor review lifts at the close after a fix and a passed test run, and the run records it', async (t) => {
  const b = await reviewed(t);
  await b.edit('src/a.js');
  await b.tests();
  const { refused, note } = await b.close();
  assert.equal(refused, null);
  assert.match(note, LIFTED);
  const lift = (await runDecisions(b.project, { session: b.id })).find((entry) => entry.kind === 'lift');
  assert.equal(lift?.by, 'delta_check');
  assert.equal(lift.worst, 'minor');
});

test('a major review, a record with no --worst and a review with no readable rank still take a new full review', async (t) => {
  for (const message of ['rank: major\nverdict: BLOCK', 'The loop never ends.\nverdict: BLOCK', 'rank: minor\nrank: unclear\nverdict: BLOCK']) {
    const b = await reviewed(t, { message });
    await b.edit('src/a.js');
    await b.tests();
    assert.match((await b.close()).refused ?? '', /Independent review/, message);
    await b.reviewer('rev2', 'All is well.\nverdict: APPROVE');
    assert.doesNotMatch((await b.close()).refused ?? '', /review/i, message);
  }
  const b = await reviewed(t, { message: null });
  await b.reviewer('rev1', '');
  assert.equal(b.record('--findings', '1').status, 0);
  await b.edit('src/a.js');
  await b.tests();
  assert.match((await b.close()).refused ?? '', /Independent review/);
});

test('with no change after it, with no passed test, or with one that failed or began before the last change, a minor BLOCK holds and asks for no reviewer', async (t) => {
  const b = await reviewed(t);
  const held = async (reason) => {
    const { refused } = await b.close();
    assert.match(refused ?? '', reason);
    assert.doesNotMatch(refused, /Independent review|new reviewer on/);
  };
  await b.tests();
  await held(/No change was recorded after it/);
  await b.edit('src/a.js');
  await held(/no test run passed/);
  await b.tests(false);
  await held(/no test run passed/);
  const finish = await b.tests(true, 'npm test', false);
  await b.edit('src/a.js', 'two', 'one');
  await finish();
  await held(/no test run passed/);
  await b.tests();
  assert.equal((await b.close()).refused, null);
});

test('an open finding of the round holds, a dropped one owes a full review, a done one lifts', async (t) => {
  const b = await reviewed(t);
  assert.equal(b.cli('todo', 'add', '--kind', 'finding', '--source', 'review', '--title', 'a name').status, 0);
  await b.edit('src/a.js');
  await b.tests();
  const { refused } = await b.close();
  assert.match(refused ?? '', /Settle the review findings/);
  assert.doesNotMatch(refused, /Independent review/);
  const items = await listItems(b.project, { all: true });
  const state = { open: {}, worst: 'minor', need: 'review', roundFrom: 1 };
  const run = { tests_passed: true, fix_delta: { first: 2, files: ['a'], lines: 1 } };
  const outcome = (status) => deltaCheck(state, run, { findings: items.map((item) => ({ ...item, status })) });
  assert.deepEqual([outcome('done').why, outcome('dropped'), outcome('handoff').full], [null, { why: 'undone', full: true }, true]);
  assert.equal((await b.close(`llm-orchestrator todo done ${items[0].id} --evidence "npm test" && llm-orchestrator run close`)).refused, null, 'settled on the line of the close');

});

test('a fix in a risk area, in too many files, of too many lines or by a script owes a full review', async (t) => {
  const cases = {
    risk: (b) => b.edit('src/auth/login.js'),
    files: async (b) => { for (const name of ['b', 'c', 'd', 'e']) await b.edit(`src/${name}.js`); },
    lines: (b) => b.edit('src/a.js', Array.from({ length: 81 }, (_, index) => `line ${index}`).join('\n')),
    script: (b) => b.script('python3 rewrite.py'),
    unseen: async (b) => { await b.edit('src/a.js'); await writeFile(join(b.project, 'src', 'z.js'), 'new'); },
  };
  for (const [name, fix] of Object.entries(cases)) {
    const b = await reviewed(t);
    await fix(b);
    await b.tests();
    const { refused } = await b.close();
    assert.match(refused ?? '', /Independent review/, name);
    assert.match(refused, /delta check does not lift it/, name);
  }
});

test('a run no reviewer checked is not closed by a recorded minor BLOCK', async (t) => {
  const none = await reviewed(t, { message: null });
  assert.equal(none.record('--findings', '1', '--worst', 'nit').status, 0);
  await none.edit('src/a.js');
  await none.tests();
  assert.match((await none.close()).refused ?? '', /Independent review/);
  const idle = await reviewed(t, { check: false });
  await idle.edit('src/a.js');
  await idle.tests();
  assert.match((await idle.close()).refused ?? '', /Independent review/);
});

test('the more severe record of a round counts, in either order', async (t) => {
  const later = await reviewed(t);
  assert.equal(later.record('--worst', 'major').status, 0);
  assert.equal(later.record('--worst', 'nit').status, 0);
  await later.edit('src/a.js');
  await later.tests();
  assert.match((await later.close()).refused ?? '', /Independent review/);

  const earlier = await reviewed(t, { message: null });
  const agent = { agent_id: 'rev1', agent_type: 'llm-orchestrator:code-reviewer' };
  await earlier.send('SubagentStart', agent);
  await earlier.shell('npm test', agent);
  assert.equal(earlier.record('--worst', 'blocker').status, 0);
  await earlier.send('SubagentStop', { ...agent, last_assistant_message: 'rank: nit\nverdict: BLOCK' });
  await earlier.edit('src/a.js');
  await earlier.tests();
  assert.match((await earlier.close()).refused ?? '', /Independent review/);
});

test('review record refuses an unknown --worst, and one on an APPROVE, with exit 2', async (t) => {
  const b = await reviewed(t);
  assert.equal(b.record('--worst', 'small').status, 2);
  assert.equal(b.cli('review', 'record', '--verdict', 'APPROVE', '--worst', 'nit').status, 2);
  const minor = b.record('--findings', '1', '--worst', 'minor');
  assert.equal(minor.status, 0, minor.stderr);
  assert.match(minor.stdout, /needs no new review/);
  assert.match(b.record('--findings', '1').stdout, /a new reviewer reviews again/, 'with no --worst it is a major');
});

test('the severity of a message is the worst of its records; one that cannot be read, or stands in code or a quote, gives none', () => {
  const worst = (...lines) => reviewerEntry([...lines, 'verdict: BLOCK'].join('\n'), { since: 1 }).worst ?? null;
  assert.equal(worst('rank: nit', 'x', '- **rank**: minor'), 'minor');
  assert.equal(worst('rank: nit', 'severity: HIGH'), 'blocker');
  for (const lines of [['a minor thing'], ['rank: minor', 'rank: ?'], ['rank: minor', 'rank = blocker'], ['rank: minor', 'r a n k : blocker'], ['> rank: minor'], ['```', 'rank: minor', '```'], ['worst: minor'], ['rank: minor, severity: ?'], ['> rank: blocker', 'rank: minor']]) {
    assert.equal(worst(...lines), null, lines.join(' / '));
    assert.equal(readVerdict([...lines, 'verdict: BLOCK'].join('\n')), 'BLOCK');
  }
});

test('the delta check needs the review of this round, with every reviewer\'s verdict recorded', () => {
  const state = { open: {}, worst: 'nit', need: 'review', roundFrom: 5 };
  const run = { tests_passed: true, fix_delta: { first: 9, files: ['a'], lines: 1 } };
  assert.equal(deltaCheck(state, run, { findings: [] }).why, null);
  assert.deepEqual(deltaCheck({ ...state, roundFrom: 10 }, run, { findings: [] }), { why: 'review', full: true }, 'a change the round\'s reviewer saw, checked by no review');
  assert.deepEqual(deltaCheck({ ...state, need: 'fix' }, run, { findings: [] }), { why: 'change', full: false }, 'a change made before the BLOCK was recorded is no fix of it');
  assert.deepEqual(deltaCheck({ ...state, pending: true }, run, { findings: [] }), { why: 'verdict', full: false });
  assert.deepEqual(deltaCheck(state, run, {}), { why: 'findings', full: false }, 'a work list that could not be read');
});

test('the streak counts blocker and major BLOCKs only, and a new round after a major one may be minor', () => {
  const block = (at, worst) => ({ kind: 'verdict', verdict: 'BLOCK', at, ...(worst ? { worst } : {}) });
  assert.equal(reviewState([block(10, 'minor'), block(20, 'nit')], []).streak, 0);
  assert.deepEqual((({ streak, blockAt }) => [streak, blockAt])(reviewState([block(10), block(20, 'major'), block(30, 'minor')], [])), [2, 20]);
  assert.equal(reviewState([block(10), block(40, 'minor')], [['c', 20, 20], ['r', 30]]).worst, 'minor');
  assert.equal(reviewState([block(10), block(40, 'minor')], [['c', 20, 20]]).worst, 'major');
  const early = { ...block(40, 'minor'), by: 'reviewer', since: 15 };
  assert.equal(reviewState([block(10), early], [['c', 20, 20], ['r', 30]]).worst, 'major', 'a reviewer that started before the change');
});
