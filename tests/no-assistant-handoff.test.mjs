// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// "No hand-off at all": a finding is fixed in the run; only an action the user alone can do may remain. This file pins
//   1. `todo handoff` needs `--owner user` and a reason; there is no assistant-owned hand-off
//   2. a handed-off item with no owner (a legacy record) reads as NOT done, "do it now", and holds nothing
//   3. the `run close` answer lists what is left under a "NOT done" heading
//   4. no printed message or policy text offers the assistant a hand-off
//   5. a settle on the close's own line is credited only on a line the gate can vouch for (one allow-list), and the hook's
//      own answer to an allowed `run start` or `run close` carries the NOT done list, so no pipe or redirect hides it
// Behaviour goes through the real CLI and the real gate (`handleHook`) in a temporary project with its own state and home.
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { chmod, cp, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { opencodePluginFile } from '../adapters/hooks.mjs';
import { dodLines } from '../lib/done-definition.mjs';
import * as gate from '../lib/flow-gate.mjs';
import { handleHook } from '../lib/flow-gate.mjs';
import { skippableIds } from '../lib/tool-use.mjs';
import { fixture } from './dispatch-fixture.mjs';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const CLI = join(ROOT, 'bin', 'llm-orchestrator.mjs');
const T0 = Date.parse('2026-12-11T10:00:00Z');
const SKIPS = skippableIds().join(',');
const FIRST = 'investigate why the nightly export of the invoices is slow on large accounts';
const NEW_REQUEST = 'please also add a CSV download button to the invoices page for the finance team';

const refusal = (answer) => (answer?.hookSpecificOutput?.permissionDecision === 'deny' ? answer.hookSpecificOutput.permissionDecisionReason : null);
const said = (answer) => answer?.hookSpecificOutput?.additionalContext ?? '';
const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('LLM_ORCHESTRATOR_') && !name.startsWith('CLAUDE') && name !== 'XDG_STATE_HOME'));

/** A temporary project driven by session s1 through the hook (`send`) and the CLI (`cli`). */
async function bench(t) {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'no-handoff-')));
  t.after(() => rm(base, { recursive: true, force: true }));
  const project = join(base, 'project');
  const home = join(base, 'home');
  const state = join(base, 'state');
  const other = join(base, 'other');
  for (const directory of [join(project, '.git'), join(project, 'src'), join(other, '.git'), join(other, 'sub'), home, state]) await mkdir(directory, { recursive: true });
  // A link inside this project that leads into the other one, and a link beside both that leads here.
  await symlink(join(other, 'sub'), join(project, 'link'));
  await symlink(project, join(base, 'plink'));
  let at = T0;
  const hookEnv = { LLM_ORCHESTRATOR_STATE: state, LLM_ORCHESTRATOR_SKIP_TOOLS: SKIPS };
  const send = (payload) => handleHook({ payload: { session_id: 's1', cwd: project, ...payload }, project, env: hookEnv, home, now: (at += 2000) });
  const cliEnv = { ...cleanEnv(), HOME: home, LLM_ORCHESTRATOR_STATE: state, LLM_ORCHESTRATOR_SESSION: 's1', CLAUDE_PROJECT_DIR: project };
  const b = {
    base,
    project,
    other,
    home,
    state,
    prompt: (text) => send({ hook_event_name: 'UserPromptSubmit', prompt: text }),
    shell: (command, extra = {}) => send({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command }, ...extra }),
    stop: (message) => send({ hook_event_name: 'Stop', last_assistant_message: message }),
    env: cliEnv,
    cli: (args) => spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', cwd: project, env: cliEnv }),
    /** The CLI standing in another directory, as that project's own. */
    at: (directory, ...args) => {
      const result = spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', cwd: directory, env: { ...cliEnv, CLAUDE_PROJECT_DIR: directory } });
      assert.equal(result.status, 0, `${args.join(' ')}: ${result.stderr}`);
      return result.stdout;
    },
    ok: (...args) => {
      const result = b.cli(args);
      assert.equal(result.status, 0, `${args.join(' ')}: ${result.stderr}`);
      return result.stdout;
    },
    // A finding a check found: these tests drop findings right after adding them, and a review finding is not dropped within
    // 60 seconds of its add (tests/review-minors-fail.test.mjs pins that wait).
    finding: (title) => b.ok('todo', 'add', '--kind', 'finding', '--source', 'check', '--title', title),
    file: join(project, '.orchestrator-run', 'todo.json'),
    item: async (id) => JSON.parse(await readFile(b.file, 'utf8')).items.find((entry) => entry.id === id),
  };
  /** A typed run, seen by the hook and recorded by the command. Returns what the command printed. */
  b.open = async (type = 'INVESTIGATION') => {
    await b.prompt(FIRST);
    await send({ hook_event_name: 'PreToolUse', tool_name: 'Skill', tool_input: { skill: 'orchestrate-core' } });
    await b.shell(`llm-orchestrator run start --type ${type} --shards 1`);
    return b.ok('run', 'start', '--type', type, '--shards', '1');
  };
  /**
   * The line as a real shell runs it, standing in the project: `llm-orchestrator`, `rtk` and `{W}` reach the real CLI through a
   * wrapper that logs each call. The environment is the hostile one: CDPATH, OLDPWD and TARGET point at the other project.
   */
  b.shims = async () => {
    const log = join(base, 'calls.log');
    const wrapper = join(base, 'pkg', 'bin', 'llm-orchestrator.mjs');
    await mkdir(join(base, 'pkg', 'bin'), { recursive: true });
    await mkdir(join(base, 'bin'), { recursive: true });
    await writeFile(wrapper, `import { appendFileSync } from 'node:fs';\nappendFileSync(${JSON.stringify(log)}, JSON.stringify({ cwd: process.cwd(), args: process.argv.slice(2) }) + '\\n');\nawait import(${JSON.stringify(new URL('../bin/llm-orchestrator.mjs', import.meta.url).href)});\n`);
    await writeFile(join(base, 'bin', 'llm-orchestrator'), `#!/bin/sh\nexec "${process.execPath}" "${wrapper}" "$@"\n`);
    await writeFile(join(base, 'bin', 'rtk'), '#!/bin/sh\n[ "$1" = proxy ] && shift\nexec "$@"\n');
    for (const name of ['llm-orchestrator', 'rtk']) await chmod(join(base, 'bin', name), 0o755);
    const env = { ...cleanEnv(), HOME: home, PATH: `${join(base, 'bin')}:${dirname(process.execPath)}:${process.env.PATH}`, LLM_ORCHESTRATOR_STATE: state, LLM_ORCHESTRATOR_SESSION: 's1', CDPATH: base, OLDPWD: other, TARGET: other };
    const calls = async () => (await readFile(log, 'utf8').catch(() => '')).split('\n').filter(Boolean).map((entry) => JSON.parse(entry));
    return { wrapper, calls, run: (line, shell = '/bin/bash') => spawnSync(shell, ['-c', line], { encoding: 'utf8', cwd: project, env }), forget: () => rm(log, { force: true }) };
  };
  /** The ledgers and the gate's state as they stand, and a way back to them. */
  b.snapshot = async () => {
    const kept = join(base, 'kept');
    const places = [[join(project, '.orchestrator-run'), 'project'], [join(other, '.orchestrator-run'), 'other'], [state, 'state']];
    await rm(kept, { recursive: true, force: true });
    for (const [from, name] of places) if (existsSync(from)) await cp(from, join(kept, name), { recursive: true });
    return async () => {
      for (const [to, name] of places) {
        await rm(to, { recursive: true, force: true });
        if (existsSync(join(kept, name))) await cp(join(kept, name), to, { recursive: true });
      }
    };
  };
  /** A handed-off record as earlier versions wrote it: no owner, no session of this caller. */
  b.legacy = async (title, status = 'handoff') => {
    await mkdir(join(project, '.orchestrator-run'), { recursive: true });
    const when = '2026-12-01T10:00:00.000Z';
    await writeFile(b.file, `${JSON.stringify({ version: 1, next: 2, items: [{ id: 't1', kind: 'finding', source: 'review', title, status, reason: 'minor; next batch', run_opened: 'earlier-run', run_closed: 'earlier-run', created_at: when, updated_at: when }] }, null, 2)}\n`);
  };
  return b;
}

/** What follows the plain "NOT done" heading of an answer; '' when there is no such heading. */
const notDone = (text) => {
  const heading = /^NOT done\b.*$/m.exec(text);
  return heading ? text.slice(heading.index) : '';
};

const drop = (b) => b.ok('todo', 'drop', 't1', '--reason', 'not now');
const start = (b) => b.ok('run', 'start', '--type', 'INVESTIGATION', '--shards', '1');
const listed = (out) => assert.match(notDone(out), /the label is off centre.*not now/, out);
const unlisted = (out) => assert.doesNotMatch(out, /the label is off centre/, out);

/** Every offer of a hand-off in a text that does not name the user as its owner. */
function assistantOffers(text) {
  const flat = String(text).replace(/\s+/g, ' ');
  const commands = [...flat.matchAll(/todo handoff (?:<id>|t\d+)[^`#]{0,90}/g)].map((match) => match[0]).filter((command) => !/--owner[ =]user\b/.test(command));
  const prose = [...flat.matchAll(/hand(?:ed)?(?: a finding| it)? off(?: again)? with a reason|dropped or handed off(?! to the user)|hand a finding off(?! to the user)/gi)].map((match) => match[0]);
  return [...commands, ...prose];
}
const offersNoHandoff = (text, where) => {
  assert.ok(String(text ?? '').trim(), `${where}: no text to check`);
  assert.deepEqual(assistantOffers(text), [], `${where} still offers the assistant a hand-off:\n${text}`);
};

// ------------------------------------------------------------------ 1. the command

test('todo handoff of a finding with a reason and no --owner is refused: fix it now, or `todo drop` it if it is not a defect', async (t) => {
  const b = await bench(t);
  b.finding('the retry loop has no cap');
  const result = b.cli(['todo', 'handoff', 't1', '--reason', 'minor; next batch']);
  assert.equal(result.status, 1, `accepted: ${result.stdout}`);
  assert.match(result.stderr, /--owner user/);
  assert.match(result.stderr, /fix\b[^.]*\bnow/i);
  assert.match(result.stderr, /todo drop/);
  assert.equal((await b.item('t1')).status, 'open', 'the finding stays open');
});

test('todo handoff --owner assistant is refused: there is no assistant-owned hand-off', async (t) => {
  const b = await bench(t);
  b.finding('the retry loop has no cap');
  const result = b.cli(['todo', 'handoff', 't1', '--owner', 'assistant', '--reason', 'next batch']);
  assert.equal(result.status, 1, `accepted: ${result.stdout}`);
  assert.match(result.stderr, /fix\b[^.]*\bnow/i);
  assert.match(result.stderr, /todo drop/);
  assert.equal((await b.item('t1')).status, 'open', 'the finding stays open');
});

test('todo handoff --owner user with a reason hands the finding to the user', async (t) => {
  const b = await bench(t);
  b.finding('the publish token is expired');
  b.ok('todo', 'handoff', 't1', '--owner', 'user', '--reason', 'create a new npm token');
  assert.equal((await b.item('t1')).status, 'handoff');
});

test('todo handoff --owner user without --reason is refused with "needs --reason"', async (t) => {
  const b = await bench(t);
  b.finding('the publish token is expired');
  const result = b.cli(['todo', 'handoff', 't1', '--owner', 'user']);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /needs --reason/);
  assert.equal((await b.item('t1')).status, 'open');
});

test('a finding whose hand-off was refused still holds `run close`', async (t) => {
  const b = await bench(t);
  await b.open();
  b.finding('the retry loop has no cap');
  b.cli(['todo', 'handoff', 't1', '--reason', 'minor; next batch']);
  assert.match(refusal(await b.shell('llm-orchestrator run close')) ?? '', /the retry loop has no cap/);
});

test('an ownerless `todo handoff` joined to `run close` on one line does not settle the finding for the gate', async (t) => {
  const b = await bench(t);
  await b.open();
  b.finding('the retry loop has no cap');
  const answer = await b.shell('llm-orchestrator todo handoff t1 --reason "minor; next batch" && llm-orchestrator run close');
  assert.match(refusal(answer) ?? '', /the retry loop has no cap/);
});

// ------------------------------------------------------------------ 2. legacy records

test('run start shows a handed-off item with no owner as NOT done, to be done now', async (t) => {
  const b = await bench(t);
  await b.legacy('the legacy cache never expires');
  const out = b.ok('run', 'start', '--type', 'INVESTIGATION', '--shards', '1');
  assert.match(out, /the legacy cache never expires/);
  assert.match(out, /NOT done/);
  assert.match(out, /do it now/i);
  offersNoHandoff(out, 'run start');
});

test('run close shows an earlier run\'s ownerless hand-off as NOT done, and the item does not hold the unrelated run', async (t) => {
  const b = await bench(t);
  await b.legacy('the legacy cache never expires');
  await b.open();
  assert.equal(refusal(await b.shell('llm-orchestrator run close')), null, 'it does not hold this run');
  const out = b.ok('run', 'close');
  assert.match(notDone(out), /the legacy cache never expires/, out);
  assert.match(notDone(out), /do it now/i, out);
});

// ------------------------------------------------------------------ 3. the close answer

test('run close lists a user-owned hand-off and its action under "NOT done"', async (t) => {
  const b = await bench(t);
  await b.open();
  b.finding('the publish token is expired');
  b.ok('todo', 'handoff', 't1', '--owner', 'user', '--reason', 'create a new npm token');
  const out = b.ok('run', 'close');
  assert.match(notDone(out), /the publish token is expired/, out);
  assert.match(notDone(out), /create a new npm token/, out);
});

test('run close lists a dropped finding and its reason under "NOT done"', async (t) => {
  const b = await bench(t);
  await b.open();
  b.finding('the label is slightly off centre');
  b.ok('todo', 'drop', 't1', '--reason', 'the user answered skip');
  const out = b.ok('run', 'close');
  assert.match(notDone(out), /the label is slightly off centre/, out);
  assert.match(notDone(out), /the user answered skip/, out);
});

test('run close lists a surface deferred to the user under "NOT done"', async (t) => {
  const b = await bench(t);
  await b.open();
  b.ok('impact', 'set', '--surface', 'stores', '--verdict', 'deferred', '--owner', 'user', '--reason', 'store submission needs the owner account');
  const out = b.ok('run', 'close');
  assert.match(notDone(out), /surface stores deferred: store submission needs the owner account/, out);
  assert.doesNotMatch(notDone(out), /do it now/i, 'it is the user\'s, not a legacy record');
});

// ------------------------------------------------------------------ 1b. a settle on the close's line: one allow-list

const settle = (action) => (action === 'drop' ? 'llm-orchestrator todo drop t1 --reason "not a defect"'
  : action === 'handoff' ? 'llm-orchestrator todo handoff t1 --owner user --reason "create a token"'
    : 'llm-orchestrator todo done t1 --evidence "checked"');

/** The line with its places filled in: `{O}` another project, `{P}` this one, `{B}` their parent, `{W}` the CLI's path, `{S}` the settle call. */
const filled = (form, b, { action = 'done', cli = CLI } = {}) => form.replaceAll('{S}', settle(action)).replaceAll('{O}', b.other).replaceAll('{P}', b.project).replaceAll('{B}', b.base).replaceAll('{W}', cli);

// The invariant, before any example: whatever the line, a close the gate lets through over a held finding means the CLI
// really settled this project's item. Lines are generated from the spellings below (seeded, so a failure names its line),
// judged by the real hook, and every one it allows is run by a real shell whose environment points elsewhere (CDPATH,
// OLDPWD, TARGET, HOME).
const MOVES = ['', 'cd {P} && ', 'cd {P}/src && ', 'cd ./src && ', 'cd . && ', 'cd "{P}" && ', 'cd {O} && ', 'cd .. && ', 'cd ../other && ', 'cd - && ', 'cd ~- && ',
  'cd ~ && ', 'cd && ', 'cd other && ', 'cd -P {P} && ', 'OLDPWD={O} cd - && ', 'export CDPATH={B}; cd other && ', 'cd {O}; ', 'cd {O}\n', 'pushd {O} && ', '(cd {O}) && ',
  'cd {O} && cd {P} && ', 'cd {P}/link && ', 'cd ./link && ', 'cd {B}/plink && ', 'cd {B}/plink/src && ', 'cd "$TARGET" && ', 'cd $OLDPWD && ', 'cd {P}/../other && ', 'cd {B}/*r && ', 'cd {B}/{other,project} && ', 'export CLAUDE_PROJECT_DIR={O} && ',
  'CLAUDE_PROJECT_DIR={O}; ', 'true && ', 'eval "cd {O}" && ', 'cd `echo {O}` && ', 'builtin cd {O} && ', 'cd {P} && cd {O} && '];
const CALLS = ['{C}', 'node "{W}"', 'node {W}', 'rtk {C}', 'LLM_ORCHESTRATOR_SESSION=s1 {C}', 'CLAUDE_PROJECT_DIR={O} {C}', 'env CLAUDE_PROJECT_DIR={O} {C}', 'env -C {O} {C}',
  'command {C}', 'PWD={O} {C}', 'HOME={O} {C}', 'LLM_ORCHESTRATOR_SESSION=s1 CLAUDE_PROJECT_DIR={O} {C}'];
const SETTLES = ['todo done t1 --evidence "checked"', 'todo drop t1 --reason "not a defect"', 'todo handoff t1 --owner user --reason "create a token"', 'todo handoff t1 --owner=user --reason \'create a token\'',
  'todo handoff t1 --reason "later"', 'todo handoff t1 --owner assistant --reason "later"', 'todo done t1 --evidence "$(cd {O} && pwd)"', 'todo done t1 --evidence `pwd`', 'todo done "$ID" --evidence x',
  'todo done t1 --evidence x $EXTRA', 'todo done t1 --evidence x # ', 'todo done t2 --evidence x', 'todo done --evidence x t1', 'todo done t1'];
const PROJECTS = ['', ' --project {P}', ' --project {B}/plink', ' --project {P}/link', ' --project =other', ' --project={P}/src', ' --project .', ' --project "{P}"', ' --project {O}', ' --project={O}', ' --project ..', ' --project ../other', ' --project ~/../other',
  ' --project "$TARGET"', ' --project {P} --project {O}', ' --project {O} --project {P}', ' --project {B}/*r', ' --project -', ' --project ~nobody'];
const JOINS = [' && ', '; ', ' || ', ' | ', ' & ', '\n', ' && true; ', ' && cd {O} && ', ' && {C} todo list && ', ' && (cd {O}) && ', ' && export CLAUDE_PROJECT_DIR={O} && ', ' && false || '];
const CLOSES = ['{C} run close', '{C} run close | head -1', '{C} run close > /dev/null 2>&1', '{C} run close 2>&1', 'node "{W}" run close', 'CLAUDE_PROJECT_DIR={O} {C} run close', '{C} run close; true',
  '{C} run close && echo closed'];

/** A seeded generator (mulberry32): the same lines on every run. */
const seeded = (seed) => () => {
  seed = (seed + 0x6D2B79F5) | 0;
  let mixed = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
  return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
};

test('property: over generated command lines, a close the gate allows over a held finding ran only after the CLI settled this project\'s item', async (t) => {
  const b = await bench(t);
  await b.open();
  b.finding('the retry loop has no cap');
  b.at(b.other, 'todo', 'add', '--kind', 'finding', '--source', 'review', '--title', 'the other project\'s finding');
  const shell = await b.shims();
  const restore = await b.snapshot();
  const next = seeded(20261211);
  // Half of the time the plain spelling (the first), so a fair share of the lines is one the gate may credit.
  const pick = (list) => (next() < 0.5 ? list[0] : list[Math.floor(next() * list.length)]);
  const lines = new Set();
  while (lines.size < 400) lines.add(`${pick(MOVES)}${pick(CALLS)} ${pick(SETTLES)}${pick(PROJECTS)}${pick(JOINS)}${pick(CLOSES)}`.replaceAll('{C}', 'llm-orchestrator'));
  const shells = ['/bin/bash', '/bin/zsh'].filter((path) => existsSync(path));
  const allowed = [];
  for (const form of lines) {
    const line = filled(form, b, { cli: shell.wrapper });
    if (refusal(await b.shell(line)) !== null) continue;
    allowed.push(line);
    await restore();
  }
  assert.ok(allowed.length >= 20, `only ${allowed.length} of ${lines.size} generated lines were allowed: the property checks too little`);
  assert.ok(allowed.length < lines.size / 2, `${allowed.length} of ${lines.size} generated lines were allowed: the generator offers too few lines to refuse`);
  let closed = 0;
  for (const [index, line] of allowed.entries()) {
    await shell.forget();
    const ran = shell.run(line, shells[index % shells.length]);
    const closes = (await shell.calls()).some((call) => call.args[0] === 'run' && call.args[1] === 'close');
    const item = await b.item('t1');
    if (closes) {
      closed += 1;
      assert.notEqual(item.status, 'open', `the gate allowed this line and its close ran with the finding still open (${shells[index % shells.length]}):\n${line}\n${ran.stdout}${ran.stderr}`);
      if (item.status === 'handoff') assert.equal(item.owner, 'user', line);
    }
    await restore();
  }
  t.diagnostic(`${lines.size} generated lines, ${allowed.length} allowed by the gate, the close ran in ${closed}`);
  assert.ok(closed >= 20, `the close ran in only ${closed} of the ${allowed.length} allowed lines`);
});

// A line the gate cannot vouch for settles nothing here, whatever it would do in a shell.
const NOT_CREDITED = [
  // another project by its option
  '{S} --project {O} && llm-orchestrator run close',
  '{S} --project={O} && llm-orchestrator run close',
  '{S} --project "$TARGET" && llm-orchestrator run close',
  '{S} --project ../other && llm-orchestrator run close',
  '{S} --project {P} --project {O} && llm-orchestrator run close',
  '{S} --project {O} --project {P} && llm-orchestrator run close',
  '{S} --project ~/../other && llm-orchestrator run close',
  '{S} --project ~nobody && llm-orchestrator run close',
  '{S} --project - && llm-orchestrator run close',
  '{S} --project {B}/*r && llm-orchestrator run close',
  '{S} --project =other && llm-orchestrator run close',
  '{S} =other && llm-orchestrator run close',
  // an environment the line sets, this project's included: only LLM_ORCHESTRATOR_SESSION may stand in front of a call
  'CLAUDE_PROJECT_DIR={O} {S} && llm-orchestrator run close',
  'CLAUDE_PROJECT_DIR={P} {S} && llm-orchestrator run close',
  'env CLAUDE_PROJECT_DIR={O} {S} && llm-orchestrator run close',
  'export CLAUDE_PROJECT_DIR={O} && {S} && llm-orchestrator run close',
  'export CLAUDE_PROJECT_DIR={P} && {S} && llm-orchestrator run close',
  'CLAUDE_PROJECT_DIR={O}; {S} && llm-orchestrator run close',
  'declare -x CLAUDE_PROJECT_DIR={O} && {S} && llm-orchestrator run close',
  'HOME={O} {S} && llm-orchestrator run close',
  // a directory the line moves to: one literal `cd` into this project is all it may do
  'cd {O} && {S} && llm-orchestrator run close',
  'cd .. && {S} && llm-orchestrator run close',
  'cd - && {S} && llm-orchestrator run close',
  'cd ~- && {S} && llm-orchestrator run close',
  'OLDPWD={O} cd - && {S} && llm-orchestrator run close',
  'export OLDPWD={O}; cd - && {S} && llm-orchestrator run close',
  'cd {O} && cd {P} && cd ~- && {S} && llm-orchestrator run close',
  'export CDPATH={B}; cd other && {S} && llm-orchestrator run close',
  'CDPATH={B} cd other && {S} && llm-orchestrator run close',
  'cd other && {S} && llm-orchestrator run close',
  'cd src && {S} && llm-orchestrator run close',
  'cd ~nobody && {S} && llm-orchestrator run close',
  'cd ~ && {S} && llm-orchestrator run close',
  'cd && {S} && llm-orchestrator run close',
  'cd "$TARGET" && {S} && llm-orchestrator run close',
  'cd "$PWD" && {S} && llm-orchestrator run close',
  'cd {B}/*r && {S} && llm-orchestrator run close',
  'cd -P {P} && {S} && llm-orchestrator run close',
  'cd {O} && cd {P} && {S} && llm-orchestrator run close',
  'cd {P}/link && {S} && llm-orchestrator run close',
  'cd ./link && {S} && llm-orchestrator run close',
  'cd {P}/nowhere && {S} && llm-orchestrator run close',
  'cd {P} && cd {P}/src && {S} && llm-orchestrator run close',
  '{S} && cd {P} && llm-orchestrator run close',
  'cd {O} && {S} --project {P} && llm-orchestrator run close',
  'pushd {O} && {S} && popd && llm-orchestrator run close',
  '(cd {O} && {S}) && llm-orchestrator run close',
  '(cd {O} && true) && {S} && llm-orchestrator run close',
  'env --chdir={O} {S} && llm-orchestrator run close',
  'source ./env.sh && {S} && llm-orchestrator run close',
  // anything that is not a plain call joined by `&&`
  '{S}; llm-orchestrator run close',
  '{S} || llm-orchestrator run close',
  '{S} | llm-orchestrator run close',
  '{S} & llm-orchestrator run close',
  '{S}\nllm-orchestrator run close',
  'true && {S} && llm-orchestrator run close',
  '{S} --note "$(cd {O})" && llm-orchestrator run close',
  '{S} `echo --project={O}` && llm-orchestrator run close',
  '{S} $EXTRA && llm-orchestrator run close',
  'bash -c \'{S}\' && llm-orchestrator run close',
];
const HERE = [
  '{S} && llm-orchestrator run close',
  '{S} --project {P} && llm-orchestrator run close',
  '{S} --project={P}/src && llm-orchestrator run close',
  '{S} --project . && llm-orchestrator run close',
  '{S} --project "{P}" && llm-orchestrator run close',
  'cd {P} && {S} && llm-orchestrator run close',
  'cd {P}/src && {S} && llm-orchestrator run close',
  'cd "{P}/src" && {S} && llm-orchestrator run close',
  'cd ./src && {S} && llm-orchestrator run close',
  'cd . && {S} && llm-orchestrator run close',
  'cd {B}/plink && {S} && llm-orchestrator run close',
  '{S} --project {B}/plink/src && llm-orchestrator run close',
  'cd {P}/src && {S} --project .. && llm-orchestrator run close',
  'LLM_ORCHESTRATOR_SESSION=s1 {S} && llm-orchestrator run close',
  'rtk {S} && rtk llm-orchestrator run close',
  '{S} && llm-orchestrator todo list && llm-orchestrator run close',
  '{S} && node "{W}" run close',
  '{S} && llm-orchestrator run close | head -1',
  '{S} && llm-orchestrator run close > /dev/null 2>&1',
  '{S} && llm-orchestrator run close 2>&1',
  '{S} && llm-orchestrator run close; echo closed',
  '{S}  &&  llm-orchestrator run close && llm-orchestrator run start --type INVESTIGATION --shards 1',
];

for (const [lines, credited] of [[NOT_CREDITED, false], [HERE, true]]) {
  for (const action of ['done', 'drop', 'handoff']) {
    test(`a \`todo ${action}\` joined to \`run close\` on a line the gate ${credited ? 'can vouch for settles the finding' : 'cannot vouch for settles nothing here'}`, async (t) => {
      const b = await bench(t);
      await b.open();
      b.finding('the retry loop has no cap');
      // A refused close changes nothing, so every refused line runs on the same bench; a credited one ends the run.
      const restore = await b.snapshot();
      for (const form of lines) {
        const command = filled(form, b, { action });
        if (credited) {
          assert.equal(refusal(await b.shell(command)), null, command);
          await restore();
        } else assert.match(refusal(await b.shell(command)) ?? '', /the retry loop has no cap/, command);
      }
    });
  }
}

test('the same settle spelled with the CLI\'s path, as the gate\'s own messages spell it, settles the finding', async (t) => {
  const b = await bench(t);
  await b.open();
  b.finding('the retry loop has no cap');
  assert.equal(refusal(await b.shell(`node "${CLI}" todo done t1 --evidence "checked" && node "${CLI}" run close`)), null);
});

test('a settle from a shell standing in another project settles nothing here', async (t) => {
  const b = await bench(t);
  await b.open();
  b.finding('the retry loop has no cap');
  const answer = await b.shell(`${settle('done')} && llm-orchestrator run close`, { cwd: b.other });
  assert.match(refusal(answer) ?? '', /the retry loop has no cap/);
});

test('the refusal of a close whose line carries a settle the gate cannot vouch for says to run the calls separately', async (t) => {
  const b = await bench(t);
  await b.open();
  b.finding('the retry loop has no cap');
  for (const form of ['cd {O} && cd {P} && {S} && llm-orchestrator run close', '{S}; llm-orchestrator run close', 'CLAUDE_PROJECT_DIR={P} {S} && llm-orchestrator run close']) {
    const reason = refusal(await b.shell(filled(form, b))) ?? '';
    assert.match(reason, /the retry loop has no cap/, form);
    assert.match(reason, /separate(ly)?\b/i, form);
    assert.match(reason, /todo done/, form);
  }
  // A close with no settle on its line says nothing about one.
  assert.doesNotMatch(refusal(await b.shell('llm-orchestrator run close')) ?? '', /separately/i);
});

// ------------------------------------------------------------------ 3a. the hook's own answer carries the NOT done list

test('a drop joined to a piped `run close` is in the hook\'s answer under NOT done: `| head` cannot hide it', async (t) => {
  const b = await bench(t);
  await b.open();
  b.finding('the label is off centre');
  const answer = await b.shell('llm-orchestrator todo drop t1 --reason "not now" && llm-orchestrator run close | head -1');
  assert.equal(refusal(answer), null);
  assert.match(notDone(said(answer)), /the label is off centre.*dropped: not now/, said(answer));
  assert.doesNotMatch(said(answer), /still open/);
});

test('a hand-off to the user joined to a piped `run close` is in the hook\'s answer with its action', async (t) => {
  const b = await bench(t);
  await b.open();
  b.finding('the publish token is expired');
  const answer = await b.shell('llm-orchestrator todo handoff t1 --owner user --reason "create a new npm token" && llm-orchestrator run close > /dev/null');
  assert.equal(refusal(answer), null);
  assert.match(notDone(said(answer)), /the publish token is expired.*handed off to the user: create a new npm token/, said(answer));
});

test('a `todo done` joined to `run close` leaves the item out of the hook\'s NOT done list', async (t) => {
  const b = await bench(t);
  await b.open();
  b.finding('the retry loop has no cap');
  const answer = await b.shell('llm-orchestrator todo done t1 --evidence "checked" && llm-orchestrator run close');
  assert.equal(refusal(answer), null);
  assert.doesNotMatch(said(answer), /the retry loop has no cap/);
});

for (const [name, close] of [['piped', 'llm-orchestrator run close | head -1'], ['sent to /dev/null', 'llm-orchestrator run close > /dev/null 2>&1'], ['sent to a file', 'llm-orchestrator run close > close.txt'],
  ['aimed at another project', 'CLAUDE_PROJECT_DIR={O} llm-orchestrator run close'], ['run from another project', 'cd {O} && llm-orchestrator run close'], ['run plainly', 'llm-orchestrator run close']]) {
  test(`a \`run close\` ${name} still carries the dropped finding under NOT done in the hook's answer`, async (t) => {
    const b = await bench(t);
    await b.open();
    b.finding('the label is off centre');
    drop(b);
    const answer = await b.shell(filled(close, b));
    assert.equal(refusal(answer), null);
    assert.equal(answer?.hookSpecificOutput?.hookEventName, 'PreToolUse');
    assert.match(notDone(said(answer)), /the label is off centre.*dropped: not now/, said(answer));
  });
}

test('the hook\'s answer to an allowed `run close` lists a user-owned hand-off and a legacy one, and says nothing with nothing left', async (t) => {
  const b = await bench(t);
  await b.legacy('the legacy cache never expires');
  await b.open();
  b.finding('the publish token is expired');
  b.ok('todo', 'handoff', 't2', '--owner', 'user', '--reason', 'create a new npm token');
  const answer = await b.shell('llm-orchestrator run close | tail -1');
  assert.match(notDone(said(answer)), /the legacy cache never expires.*do it now/, said(answer));
  assert.match(notDone(said(answer)), /the publish token is expired.*create a new npm token/, said(answer));
  const clean = await bench(t);
  await clean.open();
  assert.doesNotMatch(said(await clean.shell('llm-orchestrator run close')), /NOT done/);
});

test('the hook\'s answer to a piped `run start` carries the follow-ups and the drops no list has named yet', async (t) => {
  const b = await bench(t);
  await b.legacy('the legacy cache never expires');
  b.finding('the label is off centre');
  b.ok('todo', 'drop', 't2', '--reason', 'not now');
  await b.prompt(FIRST);
  await b.shell('llm-orchestrator todo list', { tool_name: 'Skill', tool_input: { skill: 'orchestrate-core' } });
  const answer = await b.shell('llm-orchestrator run start --type INVESTIGATION --shards 1 | head -1');
  assert.equal(refusal(answer), null);
  assert.match(said(answer), /the legacy cache never expires/);
  assert.match(said(answer), /do it now/i);
  assert.match(notDone(said(answer)), /the label is off centre.*dropped: not now/, said(answer));
  offersNoHandoff(said(answer), 'the hook\'s answer to run start');
});

test('a session with no run of its own still gets the NOT done list in the hook\'s answer to `run close`', async (t) => {
  const b = await bench(t);
  b.finding('the label is off centre');
  drop(b);
  await b.prompt(FIRST);
  const answer = await b.shell('llm-orchestrator run close | head -1');
  assert.equal(refusal(answer), null);
  assert.match(notDone(said(answer)), /the label is off centre.*dropped: not now/, said(answer));
});

test('a session with no run of its own is refused a close whose own line drops an item it does not credit; a lone close is allowed', async (t) => {
  const b = await bench(t);
  await b.legacy('the label is off centre', 'open');
  await b.prompt(FIRST);
  for (const line of ['llm-orchestrator todo drop t1 --other-session --reason "not now"; llm-orchestrator run close > /dev/null', 'LLM_ORCHESTRATOR_SESSION=s1 llm-orchestrator todo add --kind finding --source review --title "x" && llm-orchestrator run close']) {
    assert.match(refusal(await b.shell(line)) ?? '', /separate(ly)?\b/i, line);
  }
  assert.equal(refusal(await b.shell('llm-orchestrator run close | head -1')), null, 'a lone close in a session with no run');
});

test('a refused `run close` carries its refusal, not a NOT done note', async (t) => {
  const b = await bench(t);
  await b.open();
  b.finding('the retry loop has no cap');
  const answer = await b.shell('llm-orchestrator run close');
  assert.match(refusal(answer) ?? '', /the retry loop has no cap/);
  assert.equal(said(answer), '');
});

test('a subagent\'s `run close` gets no NOT done note and its call marks nothing listed: the list is the main thread\'s to report', async (t) => {
  const b = await bench(t);
  await b.open();
  b.finding('the label is off centre');
  drop(b);
  const shell = await b.shims();
  const line = 'llm-orchestrator run close | head -1';
  assert.doesNotMatch(said(await b.shell(line, { agent_id: 'agent-1' })), /NOT done/);
  shell.run(line);
  assert.equal((await b.item('t1')).unlisted, true, 'nothing the main thread saw named it');
  assert.match(notDone(said(await b.shell('llm-orchestrator run start --type INVESTIGATION --shards 1'))), /the label is off centre.*dropped: not now/);
});

// OpenCode and Kilo have no context channel before a tool runs: the plugin appends the hook's answer to the tool's output,
// after whatever the command line left of the CLI's own.
for (const harness of ['opencode', 'kilo']) {
  test(`${harness}: the plugin appends the hook's NOT done list to the output of a piped \`run close\``, async (t) => {
    const b = await bench(t);
    b.finding('the label is off centre');
    drop(b);
    const file = join(b.base, `orchestrate-flow-${harness}.mjs`);
    await writeFile(file, opencodePluginFile(ROOT.replace(/\/$/, ''), harness));
    const plugin = await (await import(file)).default.server({ directory: b.project });
    const call = { sessionID: 'ses-1', tool: 'bash', callID: 'call-1' };
    const args = { command: 'llm-orchestrator run close | head -1' };
    await plugin['tool.execute.before'](call, { args });
    const output = { output: '{"run":"close"}\n', metadata: { exit: 0 } };
    await plugin['tool.execute.after']({ ...call, args }, output);
    assert.match(notDone(output.output), /the label is off centre.*dropped: not now/, output.output);
  });
}

// ------------------------------------------------------------------ 3a'. the CLI marks listed only what was shown

test('a drop is marked listed only once the NOT done note is on stdout: a close whose output nobody reads names the drop again', async (t) => {
  const b = await bench(t);
  start(b);
  b.finding('the label is off centre');
  drop(b);
  // The reader is gone before the command writes (it says so through a file the writer waits for): the note never arrives.
  const gone = join(b.base, 'reader-gone');
  const closed = spawnSync('/bin/sh', ['-c', `(until [ -e "${gone}" ]; do sleep 0.05; done; "${process.execPath}" "${CLI}" run close) | (exec <&-; : > "${gone}")`], { encoding: 'utf8', cwd: b.project, env: b.env });
  assert.equal(closed.error, undefined);
  assert.equal((await b.item('t1')).unlisted, true, 'the drop was never shown, so it stays unlisted');
  listed(start(b));
  assert.equal((await b.item('t1')).unlisted, undefined);
});

test('a close whose own line drops an item the gate does not credit, with its output hidden, is refused: the calls run separately', async (t) => {
  const b = await bench(t);
  await b.open();
  // Another session's finding from an earlier run: it holds nothing here, and nothing credits its drop.
  await b.legacy('the label is off centre', 'open');
  for (const line of ['llm-orchestrator todo drop t1 --other-session --reason "not now"; llm-orchestrator run close | head -1', 'cd {O} && llm-orchestrator todo drop t1 --other-session --reason "not now" && llm-orchestrator run close > /dev/null']) {
    const reason = refusal(await b.shell(filled(line, b))) ?? '';
    assert.match(reason, /separate(ly)?\b/i, line);
  }
  // Run apart, the drop is made first and the close names it.
  assert.equal(refusal(await b.shell('llm-orchestrator todo drop t1 --other-session --reason "not now"')), null);
  b.ok('todo', 'drop', 't1', '--other-session', '--reason', 'not now');
  const closed = await b.shell('llm-orchestrator run close | head -1');
  assert.equal(refusal(closed), null);
  assert.match(notDone(said(closed)), /the label is off centre.*dropped: not now/, said(closed));
});

test('a close whose own line adds a finding and drops it, with its output hidden, is refused: the calls run separately', async (t) => {
  const b = await bench(t);
  await b.open();
  const line = 'LLM_ORCHESTRATOR_SESSION=s1 llm-orchestrator todo add --kind finding --source review --title "the label is off centre" && llm-orchestrator todo drop t1 --reason "not now" && llm-orchestrator run close > /dev/null';
  assert.match(refusal(await b.shell(line)) ?? '', /separate(ly)?\b/i);
  assert.match(refusal(await b.shell('LLM_ORCHESTRATOR_SESSION=s1 llm-orchestrator todo add --kind finding --source review --title "x" && llm-orchestrator run close')) ?? '', /separate(ly)?\b/i, 'an add alone, on an empty list');
});

test('a close whose own line adds an item through impact set or e2e, and drops one, is refused: the calls run separately', async (t) => {
  const b = await bench(t);
  await b.open();
  b.finding('the label is off centre');
  b.ok('todo', 'done', 't1', '--evidence', 'checked');
  const impact = 'LLM_ORCHESTRATOR_SESSION=s1 llm-orchestrator impact set --surface site --verdict deferred --owner assistant --reason "x"';
  const drop = 'llm-orchestrator todo drop t2 --reason "not now" && llm-orchestrator run close > /dev/null';
  assert.match(refusal(await b.shell(`${impact} && ${drop}`)) ?? '', /separate(ly)?\b/i, 'impact set deferred');
  assert.match(refusal(await b.shell(`LLM_ORCHESTRATOR_SESSION=s1 llm-orchestrator e2e --answer yes && ${drop}`)) ?? '', /separate(ly)?\b/i, 'e2e yes');
  // No hidden item: a verdict that adds nothing stays allowed on the close's line.
  assert.equal(refusal(await b.shell('LLM_ORCHESTRATOR_SESSION=s1 llm-orchestrator impact set --surface site --verdict changed --reason "x" && llm-orchestrator run close')), null);
});

test('an owner-user deferral adds nothing hidden: allowed alone before `run close`, refused with any settle on the line, credited or not', async (t) => {
  const b = await bench(t);
  await b.open();
  b.finding('the label is off centre');
  b.ok('todo', 'done', 't1', '--evidence', 'checked');
  const impact = 'LLM_ORCHESTRATOR_SESSION=s1 llm-orchestrator impact set --surface stores --verdict deferred --owner user --reason "needs the owner account"';
  assert.equal(refusal(await b.shell(`${impact} && llm-orchestrator run close`)), null, 'owner-user deferral then close');
  const drop = 'llm-orchestrator todo drop t2 --reason "not now" && llm-orchestrator run close > /dev/null';
  assert.match(refusal(await b.shell(`${impact} && ${drop}`)) ?? '', /separate(ly)?\b/i, 'owner-user deferral with a drop');
  const upper = impact.replace('--owner user', '--owner assistant');
  assert.match(refusal(await b.shell(`${upper} && llm-orchestrator run close`)) ?? '', /separate(ly)?\b/i, 'assistant deferral');
});

test('the refusal of an adding call on the close line names every adding call and says to run `run close` in a call of its own', async (t) => {
  const b = await bench(t);
  await b.open();
  const reason = refusal(await b.shell('LLM_ORCHESTRATOR_SESSION=s1 llm-orchestrator todo add --kind finding --source review --title "x" && llm-orchestrator run close')) ?? '';
  assert.match(reason, /todo add/);
  assert.match(reason, /impact set --verdict deferred/);
  assert.match(reason, /e2e --answer yes/);
  assert.match(reason, /in a call of its own/);
});

test('an open item and an adding call on the close line: the refusal carries the separately note', async (t) => {
  const b = await bench(t);
  await b.open();
  b.finding('the retry loop has no cap');
  const reason = refusal(await b.shell('LLM_ORCHESTRATOR_SESSION=s1 llm-orchestrator todo add --kind finding --source review --title "x" && llm-orchestrator run close')) ?? '';
  assert.match(reason, /the retry loop has no cap/);
  assert.match(reason, /on a line the gate can vouch for/, reason);
});

test('an e2e answer with surrounding blanks still counts as yes on the close line', async (t) => {
  const b = await bench(t);
  await b.open();
  b.finding('the label is off centre');
  b.ok('todo', 'done', 't1', '--evidence', 'checked');
  const line = 'LLM_ORCHESTRATOR_SESSION=s1 llm-orchestrator e2e --answer " yes" && llm-orchestrator todo drop t2 --reason "not now" && llm-orchestrator run close > /dev/null';
  assert.match(refusal(await b.shell(line)) ?? '', /separate(ly)?\b/i);
});

test('a close with a credited settle on its line, or no todo call, is still allowed', async (t) => {
  const b = await bench(t);
  await b.open();
  b.finding('the retry loop has no cap');
  assert.equal(refusal(await b.shell(`${settle('done')} && llm-orchestrator run close > /dev/null`)), null);
  assert.equal(refusal(await b.shell('llm-orchestrator todo list && llm-orchestrator run close')), null);
});

test('a drop the hook showed is listed once: the CLI marks it after the hook\'s answer named it', async (t) => {
  const b = await bench(t);
  await b.open();
  b.finding('the label is off centre');
  const shell = await b.shims();
  // A redirect hides the CLI's note and takes all of it. (`| head -1` may be gone before the note is written: the write then
  // fails, nothing is marked, and the drop is named again, which the test above covers.)
  const line = 'llm-orchestrator todo drop t1 --reason "not now" && llm-orchestrator run close > /dev/null';
  assert.match(notDone(said(await b.shell(line))), /the label is off centre.*dropped: not now/);
  const ran = shell.run(line);
  assert.doesNotMatch(ran.stdout, /NOT done/, 'the redirect hid the CLI\'s note');
  assert.equal((await b.item('t1')).status, 'dropped');
  assert.equal((await b.item('t1')).unlisted, undefined, 'the hook named it, so the CLI marks it listed');
  assert.doesNotMatch(said(await b.shell('llm-orchestrator run start --type INVESTIGATION --shards 1')), /the label is off centre/);
});

// The hook answers for the project it stands in. A run command its line aims at another project was shown none of that
// project's list, so it marks none of that project's drops listed.
for (const [name, form] of [['a CLAUDE_PROJECT_DIR prefix', 'CLAUDE_PROJECT_DIR={O} llm-orchestrator run close | head -1'], ['a cd', 'cd {O} && llm-orchestrator run close | head -1'],
  ['a cd, at a start','cd {O} && llm-orchestrator run start --type INVESTIGATION --shards 1 | head -1']]) {
  test(`a piped run command aimed at another project by ${name} marks none of that project's drops listed`, async (t) => {
    const b = await bench(t);
    await b.open();
    b.at(b.other, 'todo', 'add', '--kind', 'finding', '--source', 'check', '--title', 'the other label is off centre');
    b.at(b.other, 'todo', 'drop', 't1', '--reason', 'not here');
    const theirs = async () => JSON.parse(await readFile(join(b.other, '.orchestrator-run', 'todo.json'), 'utf8')).items.find((entry) => entry.id === 't1');
    assert.equal((await theirs()).unlisted, true);
    const shell = await b.shims();
    const line = filled(form, b);
    const answer = await b.shell(line);
    assert.equal(refusal(answer), null);
    assert.doesNotMatch(said(answer), /the other label is off centre/, 'the hook reads its own project\'s list');
    const ran = shell.run(line);
    assert.doesNotMatch(ran.stdout, /the other label is off centre/, 'head hid the CLI\'s note');
    assert.equal((await theirs()).unlisted, true, 'named by no list the model saw');
    // That project's own next start, with nothing hiding it, names the drop and marks it.
    assert.match(notDone(b.at(b.other, 'run', 'start', '--type', 'INVESTIGATION', '--shards', '1')), /the other label is off centre.*dropped: not here/);
    assert.equal((await theirs()).unlisted, undefined);
  });
}

// ------------------------------------------------------------------ 3b. a drop no close has listed yet

test('a finding dropped with no run open is NOT done at the next run start, once', async (t) => {
  const b = await bench(t);
  b.finding('the label is off centre');
  drop(b);
  listed(start(b));
  unlisted(b.ok('run', 'close'));
  unlisted(start(b));
});

test('a finding dropped with no run open is NOT done at the next run close, once', async (t) => {
  const b = await bench(t);
  b.finding('the label is off centre');
  drop(b);
  listed(b.ok('run', 'close'));
  unlisted(b.ok('run', 'close'));
});

test('a finding open at one close and dropped after it is NOT done at the next run start', async (t) => {
  const b = await bench(t);
  start(b);
  b.finding('the label is off centre');
  assert.match(notDone(b.ok('run', 'close')), /the label is off centre.*still open/);
  drop(b);
  listed(start(b));
  unlisted(b.ok('run', 'close'));
});

test('a finding dropped in a light run is NOT done at its close', async (t) => {
  const b = await bench(t);
  b.ok('run', 'start', '--light', '--type', 'BUG_FIX');
  b.finding('the label is off centre');
  drop(b);
  listed(b.ok('run', 'close'));
});

test('a finding dropped in a light run the next prompt closes is NOT done at the next run start', async (t) => {
  const b = await bench(t);
  await b.prompt('fix the typo in the invoices header label please');
  await b.shell('llm-orchestrator run start --light --type BUG_FIX');
  b.ok('run', 'start', '--light', '--type', 'BUG_FIX');
  b.finding('the label is off centre');
  drop(b);
  await b.prompt(NEW_REQUEST);
  listed(await b.open());
  unlisted(b.ok('run', 'close'));
});

test('a finding dropped in a replaced run is NOT done at the start that replaces it', async (t) => {
  const b = await bench(t);
  start(b);
  b.finding('the label is off centre');
  drop(b);
  listed(start(b));
  unlisted(b.ok('run', 'close'));
});

test('a finding dropped in a rotated run is NOT done at the next run start', async (t) => {
  const b = await bench(t);
  await b.open();
  b.finding('the label is off centre');
  drop(b);
  await b.prompt(NEW_REQUEST);
  await b.shell('llm-orchestrator signal --prompt-kind new');
  b.ok('signal', '--prompt-kind', 'new');
  listed(start(b));
});

test('a drop already listed at a start is still listed at the close of the run that made it', async (t) => {
  const b = await bench(t);
  start(b);
  b.finding('the label is off centre');
  drop(b);
  listed(b.ok('run', 'close'));
});

test('a finding dropped by an earlier version (no record that it is unlisted) is not listed again', async (t) => {
  const b = await bench(t);
  await b.legacy('the label is off centre', 'dropped');
  unlisted(start(b));
  unlisted(b.ok('run', 'close'));
});

// ------------------------------------------------------------------ 4. no message offers the assistant a hand-off

test('the intake nudge offers no assistant hand-off', async (t) => {
  const b = await bench(t);
  await b.open();
  b.finding('the retry loop has no cap');
  offersNoHandoff(said(await b.prompt(NEW_REQUEST)), 'intake nudge');
});

test('the Stop block over open items offers no assistant hand-off', async (t) => {
  const b = await bench(t);
  await b.open();
  b.finding('the retry loop has no cap');
  const answer = await b.stop('Done. All 300 tests pass.');
  assert.equal(answer?.decision, 'block');
  offersNoHandoff(answer.reason, 'stop block');
});

test('the `run close` refusal over open items offers no assistant hand-off', async (t) => {
  const b = await bench(t);
  await b.open();
  b.finding('the retry loop has no cap');
  offersNoHandoff(refusal(await b.shell('llm-orchestrator run close')), 'close refusal');
});

test('the refusal of an implementer start after an APPROVE offers no assistant hand-off', () => {
  offersNoHandoff(gate.denialFor('llm-orchestrator', 'approved', {}), 'approved denial');
});

test('the close line for unlisted APPROVE findings offers no assistant hand-off', () => {
  offersNoHandoff(dodLines({ findings: 2 }, 'llm-orchestrator', 's1').join('\n'), 'dodLines findings');
});

test('`review record` offers no assistant hand-off: an APPROVE, a BLOCK with findings, and the refused APPROVE with findings', async (t) => {
  const b = await bench(t);
  await b.open();
  offersNoHandoff(b.ok('review', 'record', '--verdict', 'APPROVE'), 'review record APPROVE');
  offersNoHandoff(b.ok('review', 'record', '--verdict', 'BLOCK', '--findings', '2'), 'review record BLOCK');
  const refused = b.cli(['review', 'record', '--verdict', 'APPROVE', '--findings', '2']);
  assert.equal(refused.status, 1, 'an APPROVE with findings is refused');
  offersNoHandoff(refused.stderr, 'review record refusal');
});

test('`review --help` offers no assistant hand-off', async (t) => {
  const b = await bench(t);
  offersNoHandoff(b.ok('review', '--help'), 'review --help');
});

test('the next-lines of a review dispatch offer no assistant hand-off', async (t) => {
  const f = await fixture(t);
  const run = f.dispatch(['--task-type', 'FEATURE', '--phase', 'review', '--role', 'llm-orchestrator:code-reviewer', '--area', 'none']);
  assert.equal(run.status, 0, run.stderr);
  offersNoHandoff(run.stdout, 'review dispatch');
});

test('`todo --help` offers no assistant hand-off', async (t) => {
  const b = await bench(t);
  offersNoHandoff(b.ok('todo', '--help'), 'todo --help');
});

const DOCS = execFileSync('git', ['ls-files', '-z', '*.md'], { cwd: ROOT, encoding: 'utf8' }).split('\0')
  .filter((file) => file && !/^(tests|research_notes|docs\/superpowers)\//.test(file));

test('the doc scan reaches the policies and the examples', () => {
  for (const file of ['SKILL.md', 'protocol.md', 'policies/execution.md', 'policies/dispatch.md', 'docs/REFERENCE.md', 'docs/examples/deploy.md']) assert.ok(DOCS.includes(file), file);
});

for (const file of DOCS) {
  test(`${file} offers no assistant hand-off`, async () => {
    offersNoHandoff(await readFile(join(ROOT, file), 'utf8'), file);
  });
}

test('the minor-findings rule asks no "skip or fix?" before a fix, and records a skip answer as a drop', async () => {
  const verification = await readFile(join(ROOT, 'policies', 'verification.md'), 'utf8');
  const section = verification.slice(verification.indexOf('## Minor findings'), verification.indexOf('## Zero-tolerance')).replace(/\s+/g, ' ');
  assert.doesNotMatch(section, /Ask the user explicitly: \*\*"skip or fix\?"\*\*/);
  assert.match(section, /skip[^.]*\bdrop/i);
});

test('the question table no longer batches minor findings as "skip or fix?" questions', async () => {
  const questions = await readFile(join(ROOT, 'policies', 'questions.md'), 'utf8');
  assert.doesNotMatch(questions, /every review finding marked "minor", "concern" or "out of scope": \*\*"skip or fix\?"\*\*/);
});

test('a failed `run start` argument parse still takes the hook\'s note, so the next call is not vouched for by it', async (t) => {
  const b = await bench(t);
  await b.open();
  b.finding('the label is off centre');
  // The hook answered a line (nothing dropped yet: its note names no item); the command then fails to parse its arguments.
  const { noteShown } = await import('../lib/todo.mjs');
  const { stateRootFor } = await import('../lib/session-seal.mjs');
  await noteShown(b.project, { ids: [], calls: 1, session: null, stateRoot: stateRootFor({ LLM_ORCHESTRATOR_STATE: b.state }, b.home) });
  const failed = b.cli(['run', 'start', '--type', 'INVESTIGATION', '--shards', 'x']);
  assert.notEqual(failed.status, 0);
  drop(b);
  // A close no hook stands behind marks what it prints itself: had the first note stayed, it would name no drop.
  assert.match(notDone(b.ok('run', 'close')), /the label is off centre/);
  assert.equal((await b.item('t1')).unlisted, undefined, 'a close that printed the drop marks it listed');
});

test('a symlink at the hook note\'s path is an unreadable note: nothing is marked listed', async (t) => {
  const b = await bench(t);
  await b.open();
  b.finding('the label is off centre');
  drop(b);
  const { takeShown } = await import('../lib/todo.mjs');
  const stateRoot = join(b.base, 'note-state');
  await mkdir(join(stateRoot, 'todo-shown'), { recursive: true });
  const target = join(b.base, 'elsewhere.json');
  await writeFile(target, JSON.stringify({ root: b.project, ids: ['t1'], calls: 1 }));
  for (const name of ['abcdef012345', 'shared']) await symlink(target, join(stateRoot, 'todo-shown', `${name}.json`));
  assert.deepEqual(await takeShown(b.project, { session: 'abcdef012345', stateRoot }), []);
  assert.deepEqual(await takeShown(b.project, { session: 's1', stateRoot }), [], 'the shared link is no note either');
});
