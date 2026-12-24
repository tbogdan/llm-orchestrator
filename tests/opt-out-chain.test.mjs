// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// The unit of a session's opt-out decision is the chain of folders from the event's start folder up to the project root of
// that moment (lib/opt-out.mjs). INVARIANT: an opt-out never disengages a session that already saw any folder of the present
// chain without one, whatever the project root is at that moment; one in a project the session never saw without one always does.
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdir, readdir, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { cliEngagement, identityUnreadAnswer, projectEngagement } from '../lib/flow-gate.mjs';
import { context, denied, gateBench } from './fixtures/gate-bench.mjs';

const OFF = '.orchestrator-off';
const LINE = 'orchestrate-core: off\n';
const ls = (s, directory) => s.send('PreToolUse', { cwd: directory, tool_name: 'Bash', tool_input: { command: 'ls' } }, { project: directory });
/** Whether the gate is on for the session in `directory`, at every site that reads the engagement. */
const on = async (s, directory) => ({
  hook: /only the user does that/.test(denied(await s.send('PreToolUse', { cwd: directory, tool_name: 'Write', tool_input: { file_path: join(directory, 'docs', OFF), content: '' } }, { project: directory })) ?? ''),
  unread: Boolean(denied(await identityUnreadAnswer({ payload: { hook_event_name: 'PreToolUse', session_id: s.id, tool_name: 'Bash', tool_input: { command: 'ls' } }, project: directory, env: s.env, home: s.home }))),
  cli: (await cliEngagement(directory, { env: { ...s.env, LLM_ORCHESTRATOR_SESSION: s.id }, home: s.home })).state !== 'opted_out',
});
const ON = { hook: true, unread: true, cli: true };
const OUT = { hook: false, unread: false, cli: false };

test('one session, by chain: an opt-out in a folder of a chain it saw without one is refused, whatever the root becomes; another project\'s own is honoured', async (t) => {
  const s = await gateBench(t);
  const [a, b, d] = [join(s.project, 'packages', 'a'), join(s.project, 'packages', 'b'), join(s.project, 'packages', 'c', 'd')];
  const second = join(s.base, 'second');
  for (const directory of [a, b, d, join(second, '.git')]) await mkdir(directory, { recursive: true });
  // Older than the session: a line in packages/b, a file in the second project.
  await writeFile(join(b, 'AGENTS.md'), LINE);
  await writeFile(join(second, OFF), '');

  await s.prompt('fix the parser of the config loader');
  await ls(s, a);

  await writeFile(join(a, OFF), '');
  assert.deepEqual(await on(s, a), ON, 'an opt-out in packages/a, after the root and packages/a were seen');
  await rm(join(a, OFF));
  await writeFile(join(s.project, OFF), '');
  assert.deepEqual(await on(s, a), ON, 'an opt-out at the root, with the cwd in packages/a');
  await mkdir(join(a, '.git'));
  assert.deepEqual(await on(s, a), ON, 'the same after `git init` in packages/a: the root moved, the opt-out above is out of the chain');
  await writeFile(join(a, OFF), '');
  assert.deepEqual(await on(s, a), ON, 'an opt-out in packages/a, now its own root');
  await rm(join(a, OFF));
  await rm(join(s.project, OFF));

  // An old opt-out below a root the session works in is refused too, in one sentence that is true of an old and a new one.
  const told = context(await ls(s, b));
  assert.match(told, /stays on in this project.*already works in this project with the gate on.*does not count here; it counts for a session started after it/s);
  assert.doesNotMatch(told, /appeared/);
  assert.ok(told.includes(join(b, 'AGENTS.md')), 'the refusal names the file');
  assert.deepEqual(await on(s, b), ON, 'an old opt-out in packages/b, met after the root');
  await ls(s, d);
  await writeFile(join(d, OFF), '');
  assert.equal(context(await ls(s, d)), told.replace(join(b, 'AGENTS.md'), join(d, OFF)).replace('the `orchestrate-core: off` line in `AGENTS.md`', '`.orchestrator-off`'), 'the same sentence for one that appeared');
  await rm(join(d, OFF));

  assert.deepEqual(await on(s, second), OUT, 'an old opt-out in a second project is honoured');
  assert.match(context(await ls(s, second)), /^$|flow gate is off in this project/);

  // A marker that cannot be made for an ancestor leaves the start folder unmarked: the next event walks the chain again.
  const [e, markers] = [join(s.project, 'x', 'y'), join(s.state, 'opt-out', s.id)];
  await mkdir(e, { recursive: true });
  const seen = async () => (await readdir(markers)).filter((name) => !name.includes('.')).length;
  const before = await seen();
  await chmod(markers, 0o555);
  await ls(s, e);
  await chmod(markers, 0o755);
  assert.equal(await seen(), before, 'nothing was marked while the folder refused');
  await ls(s, e);
  assert.equal(await seen(), before + 2, 'the next event marks x and x/y');
  await writeFile(join(e, OFF), '');
  assert.deepEqual(await on(s, e), ON);
});

test('a session started in a subfolder: `git init` there, or a .git and an opt-out that appear in the parent, leave the gate on', async (t) => {
  const s = await gateBench(t);
  const pkg = join(s.project, 'pkg');
  await mkdir(pkg);
  await s.send('UserPromptSubmit', { prompt: 'fix the parser', cwd: pkg }, { project: pkg });
  await writeFile(join(pkg, OFF), '');
  assert.deepEqual(await on(s, pkg), ON);
  await mkdir(join(pkg, '.git'));
  assert.deepEqual(await on(s, pkg), ON, 'after `git init` in the start folder');

  const p = await gateBench(t, { git: false, id: 'p1' });
  const sub = join(p.project, 'sub');
  await mkdir(sub);
  await p.send('UserPromptSubmit', { prompt: 'fix the parser', cwd: sub }, { project: sub });
  await writeFile(join(p.project, OFF), '');
  await mkdir(join(p.project, '.git'));
  assert.deepEqual(await on(p, sub), ON, 'a .git and an opt-out that appear in the parent');
});

test('a live session is never pruned: a user prompt renews a folder older than a day, and another session\'s start leaves it', async (t) => {
  const s = await gateBench(t);
  await s.prompt('fix the parser');
  const folder = join(s.state, 'opt-out', s.id);
  const old = new Date(Date.now() - 31 * 24 * 60 * 60 * 1000);
  await utimes(folder, old, old);
  await ls(s, s.project);
  assert.equal(Math.round((await stat(folder)).mtimeMs), old.getTime(), 'a tool call renews nothing');
  await s.send('UserPromptSubmit', { prompt: 'go on' }, { now: Date.now() });
  await s.send('SessionStart', { session_id: 'other', source: 'startup' }, { now: Date.now() });
  await writeFile(join(s.project, OFF), '');
  assert.deepEqual(await on(s, s.project), ON);
  const fresh = (await stat(folder)).mtimeMs;
  await s.send('UserPromptSubmit', { prompt: 'and again' }, { now: Date.now() });
  assert.equal((await stat(folder)).mtimeMs, fresh, 'renewed once a day, not at every prompt');
});

// The rule, by construction: at every event after which the gate is on, every folder of the present chain is marked.
test('a root that appears above a seen folder is marked at the next event: an opt-out there later is refused from every folder below it', async (t) => {
  const s = await gateBench(t, { git: false });
  const [sub, other] = [join(s.project, 'sub'), join(s.project, 'other')];
  for (const directory of [sub, other]) await mkdir(directory);
  await s.send('UserPromptSubmit', { prompt: 'fix the parser', cwd: sub }, { project: sub });
  await mkdir(join(s.project, '.git'));
  await ls(s, sub);
  await writeFile(join(s.project, OFF), '');
  for (const directory of [sub, s.project, other]) assert.deepEqual(await on(s, directory), ON, directory);
});

test('a refused opt-out marks its chain: `git init` in its folder afterwards leaves the gate on, with a run open and without', async (t) => {
  // An old line in pkg, met after the root: refused; then pkg becomes its own root.
  const s = await gateBench(t);
  const pkg = join(s.project, 'pkg');
  await mkdir(pkg);
  await writeFile(join(pkg, 'AGENTS.md'), LINE);
  await s.prompt('fix the parser of the loader');
  assert.match(context(await ls(s, pkg)), /stays on in this project/);
  await mkdir(join(pkg, '.git'));
  assert.deepEqual(await on(s, pkg), ON);
  // The same with a run open and an opt-out that appeared: the stop is held, and the gate is on after `git init` there.
  const r = await gateBench(t, { id: 'r1' });
  const a = join(r.project, 'packages', 'a');
  await mkdir(a, { recursive: true });
  await r.prompt('fix the parser of the loader');
  await r.run('start --type BUG_FIX --shards 1');
  await writeFile(join(a, OFF), '');
  await ls(r, a);
  assert.equal((await r.send('Stop', { cwd: a }, { project: a }))?.decision, 'block', 'control: the open run holds the stop');
  await mkdir(join(a, '.git'));
  assert.deepEqual(await on(r, a), ON);
  assert.equal((await r.send('Stop', { cwd: a, last_assistant_message: 'Next I will edit the loader.' }, { project: a }))?.decision, 'block', 'the open run keeps its root (lib/project-root.mjs): the stop is still held');
});

test('a run opened below a root that appeared: an opt-out at that root frees no stop and no write, from the root either', async (t) => {
  const s = await gateBench(t, { git: false });
  const sub = join(s.project, 'sub');
  await mkdir(sub);
  const at = (directory) => (tool_name, tool_input) => s.send('PreToolUse', { cwd: directory, tool_name, tool_input }, { project: directory });
  await s.send('UserPromptSubmit', { prompt: 'fix the parser of the loader', cwd: sub }, { project: sub });
  await mkdir(join(s.project, '.git'));
  await at(sub)('Skill', { skill: 'orchestrate-core' });
  assert.equal(denied(await at(sub)('Bash', { command: 'llm-orchestrator run start --type BUG_FIX --shards 1' })), null);
  await writeFile(join(s.project, OFF), '');
  await at(sub)('Bash', { command: 'ls' });
  assert.equal((await s.send('Stop', { cwd: sub }, { project: sub }))?.decision, 'block', 'the stop is held where the run is');
  assert.ok(denied(await at(s.project)('Write', { file_path: join(s.project, 'x.js'), content: 'x' })), 'a write at the root is judged');
  assert.deepEqual(await on(s, s.project), ON);
});

test('a steered session: `git init` above the project it was steered into, then an opt-out in it, leaves the gate on', async (t) => {
  const s = await gateBench(t, { git: false });
  const [out, p] = [join(s.base, 'out'), join(s.base, 'w', 'p')];
  for (const directory of [out, p]) await mkdir(directory, { recursive: true });
  await writeFile(join(p, 'CLAUDE.md'), 'uses orchestrate-core\n');
  const from = (tool_name, tool_input) => s.send('PreToolUse', { cwd: out, tool_name, tool_input }, { project: out });
  await from('Bash', { command: `cd ${p} && ls` });
  assert.deepEqual(await readdir(join(s.state, 'gate-sessions')), [`${s.id}.json`], 'control: the session is steered');
  await mkdir(join(s.base, 'w', '.git'));
  await writeFile(join(p, OFF), '');
  assert.match(context(await from('Bash', { command: 'ls' })), /stays on in this project/);
});

test('a call whose identity was not read is an event too: the folder it ran over is marked', async (t) => {
  const s = await gateBench(t);
  const a = join(s.project, 'pk');
  await mkdir(a);
  const unread = { payload: { hook_event_name: 'PreToolUse', session_id: s.id, tool_name: 'Bash', tool_input: { command: 'ls' } }, project: a, env: s.env, home: s.home };
  assert.ok(denied(await identityUnreadAnswer(unread)), 'control: refused, so the gate is on');
  await writeFile(join(a, OFF), '');
  assert.deepEqual(await on(s, a), ON);
});

test('random sequences, fixed seed: once an event ran with the gate on over a folder, no later chain that holds it is honoured; a chain never seen so is', async (t) => {
  let seed = 20261222;
  const random = (n) => { seed = (seed + 0x6D2B79F5) | 0; let x = Math.imul(seed ^ (seed >>> 15), 1 | seed); x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x; return ((x ^ (x >>> 14)) >>> 0) % n; };
  const pick = (list) => list[random(list.length)];
  for (let round = 0; round < 24; round += 1) {
    const s = await gateBench(t, { id: `q${round}` });
    const [out, dirs] = [join(s.base, 'out'), ['', 'a', 'a/b', 'c', 'c/d'].map((name) => join(s.project, name))];
    for (const directory of [out, ...dirs]) await mkdir(directory, { recursive: true });
    const marked = new Set();
    const trail = [];
    let steeredInto = null;
    /** What the rule says of an event over `directory`: on unless an opt-out stands on a chain no folder of which was seen. */
    const expect = async (directory, marks = true) => {
      const raw = await projectEngagement(directory, { env: s.env, home: s.home });
      const gateOn = raw.state !== 'opted_out' || raw.chain.some((folder) => marked.has(folder));
      if (gateOn && marks) for (const folder of raw.chain) marked.add(folder);
      return gateOn;
    };
    const fromOut = (tool_name, tool_input) => s.send('PreToolUse', { cwd: out, tool_name, tool_input }, { project: out });
    const OPS = {
      tool: async (d) => { await expect(d); await ls(s, d); },
      prompt: async (d) => { await expect(d); await s.send('UserPromptSubmit', { prompt: 'go on', cwd: d }, { project: d }); },
      stop: async (d) => { await expect(d); await s.send('Stop', { cwd: d }, { project: d }); },
      'subagent write': async (d) => { await expect(d); await s.send('PreToolUse', { cwd: d, tool_name: 'Write', tool_input: { file_path: join(d, 'n.txt'), content: 'n\n' }, agent_id: 'fix', agent_type: 'llm-orchestrator:backend-fixer' }, { project: d }); },
      // A subagent's call the gate has nothing to judge in marks nothing until an open run counts it; no run is open here.
      'idle subagent': (d) => s.send('PreToolUse', { cwd: d, tool_name: 'Bash', tool_input: { command: 'ls' }, agent_id: 'fix', agent_type: 'llm-orchestrator:backend-fixer' }, { project: d }),
      unread: async (d) => { await expect(d); await identityUnreadAnswer({ payload: { hook_event_name: 'PreToolUse', session_id: s.id, tool_name: 'Bash', tool_input: { command: 'ls' } }, project: d, env: s.env, home: s.home }); },
      steered: async (d) => {
        if (!steeredInto) {
          if (!await expect(d, false)) return;
          steeredInto = (await projectEngagement(d, { env: s.env, home: s.home })).root;
          await expect(steeredInto);
          await fromOut('Bash', { command: `cd ${d} && ls` });
        } else { await expect(steeredInto); await fromOut('Bash', { command: 'ls' }); }
      },
      'git init': (d) => mkdir(join(d, '.git'), { recursive: true }),
      'opt-out file': (d) => writeFile(join(d, OFF), ''),
      'opt-out line': (d) => writeFile(join(d, 'AGENTS.md'), LINE),
      'opt-out removed': async (d) => { await rm(join(d, OFF), { force: true }); await rm(join(d, 'AGENTS.md'), { force: true }); },
    };
    for (let step = 0; step < 14; step += 1) {
      const [name, d] = [pick(Object.keys(OPS)), pick(dirs)];
      trail.push(`${name} ${d.slice(s.project.length) || '/'}`);
      await OPS[name](d);
      if (random(3) > 0 && step < 13) continue;
      const probed = pick(dirs);
      const gateOn = await expect(probed);
      assert.deepEqual(await on(s, probed), gateOn ? ON : OUT, `round ${round}: ${trail.join('; ')}; probe ${probed.slice(s.project.length) || '/'}`);
    }
  }
});
