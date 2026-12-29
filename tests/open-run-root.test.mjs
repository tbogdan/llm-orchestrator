// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// INVARIANT (lib/project-root.mjs): from the hook that lets `run start` through up to the last `run start` or `run close` command
// of the line that closes the run, every root lookup of the session from the sealed folder or below it returns the nearest folder for which this
// install holds a valid seal of the session with that run. No file of the project decides it.
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fsp, { chmod, lstat, mkdir, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import { cliEngagement } from '../lib/flow-gate.mjs';
import { projectRoot, resolveProjectRoot } from '../lib/project-root.mjs';
import { sessionKey } from '../lib/request-file.mjs';
import { loadSealed, saveSealed, sealPathFor } from '../lib/session-seal.mjs';
import { noteShown, takeShown } from '../lib/todo.mjs';
import { skippableIds } from '../lib/tool-use.mjs';
import { context, denied, gateBench } from './fixtures/gate-bench.mjs';

const CLI = fileURLToPath(new URL('../bin/llm-orchestrator.mjs', import.meta.url));
/** A bench whose runs close with nothing owed: what holds a close is not the subject here. */
async function bench(t, options) {
  const s = await gateBench(t, options);
  s.env.LLM_ORCHESTRATOR_SKIP_TOOLS = skippableIds().join(',');
  return s;
}
const at = (s, directory, session_id = s.id) => (tool_name, tool_input) => s.send('PreToolUse', { cwd: directory, session_id, tool_name, tool_input }, { project: directory });
/** A run command as the hook sees it, with the start folder `directory`. */
async function run(s, directory, args, id = s.id) {
  const call = at(s, directory, id);
  await call('Skill', { skill: 'orchestrate-core' });
  assert.equal(denied(await call('Bash', { command: `llm-orchestrator run ${args}` })), null, `run ${args}`);
}
/** Whether the end of a turn that goes on is held: only an open run holds it. */
const held = async (s, directory, id = s.id) => {
  await at(s, directory, id)('Bash', { command: 'ls' });
  return (await s.send('Stop', { cwd: directory, session_id: id, last_assistant_message: 'Next I will edit the loader.' }, { project: directory }))?.decision === 'block';
};
const stateOf = (directory, id) => join(directory, '.orchestrator-run', 'sessions', `${id}.json`);
/** Whether the copy inside the session's seal for `directory` holds a run, read here from the state root and nowhere else. */
const openIn = async (s, directory, id = s.id) => {
  const seal = await sealPathFor({ env: s.env, home: s.home, project: directory, path: stateOf(directory, id) });
  return readFile(seal, 'utf8').then((text) => Boolean(JSON.parse(JSON.parse(text).copy).run), () => false);
};
/** A state written by hand: no seal stands for it. */
async function forge(directory, id, text = '{"run":{"trivial":true}}') {
  await mkdir(dirname(stateOf(directory, id)), { recursive: true });
  await writeFile(stateOf(directory, id), text);
}
/** Whether a write of the main thread in `directory` is held: only an open run that needs shards holds it. */
const writeHeld = async (s, directory) => Boolean(denied(await at(s, directory)('Write', { file_path: join(directory, 'w.mjs'), content: 'export const w = 1;\n' })));
const envOf = (s, id = s.id) => ({ ...s.env, LLM_ORCHESTRATOR_SESSION: id });
/** What the command line takes as the root, by both of its ways in. */
async function cliRoot(s, directory, id = s.id) {
  const [engaged, plain] = [(await cliEngagement(directory, { env: envOf(s, id), home: s.home })).root, await resolveProjectRoot(directory, { env: envOf(s, id), home: s.home })];
  assert.equal(engaged, plain, 'one answer for every command');
  return plain;
}
/** The nearest `.git` or the start folder's own ledger, for no session at all. */
const nearest = (s, directory) => resolveProjectRoot(directory, { env: {}, home: s.home, session: null });
/** The command itself, started in `directory` with the session in its environment. */
function cli(s, directory, args, id = s.id) {
  const { CLAUDE_PROJECT_DIR, ...rest } = process.env;
  const result = spawnSync(process.execPath, [CLI, ...args], { cwd: directory, encoding: 'utf8', env: { ...rest, ...envOf(s, id), HOME: s.home } });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout;
}
const runTask = (directory, id) => readFile(join(directory, '.orchestrator-run', `run-task-${sessionKey(id)}`), 'utf8').then(() => true, () => false);

test('random sequences, fixed seed: the gate and the command line use the nearest folder with the session\'s sealed run, else the nearest .git', async (t) => {
  let seed = 9;
  const random = (n) => { seed = (seed + 0x6D2B79F5) | 0; let x = Math.imul(seed ^ (seed >>> 15), 1 | seed); x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x; return ((x ^ (x >>> 14)) >>> 0) % n; };
  const pick = (list) => list[random(list.length)];
  const reached = { kept: 0, closedFromBelow: 0, forged: 0, linked: 0, removed: 0, nested: 0 };
  for (let round = 0; round < 6; round += 1) {
    const s = await bench(t, { id: `r${round}` });
    const dirs = ['', 'a', 'a/b', 'c', 'c/d'].map((name) => join(s.project, name));
    for (const directory of dirs) await mkdir(directory, { recursive: true });
    const name = (directory) => relative(s.project, directory) || '/';
    const [open, odd, owing, refused] = [new Set(), new Map(), new Set(), new Set()];
    const trail = [];
    const sealedAt = (directory) => [...dirs].reverse().find((folder) => open.has(folder) && (directory === folder || directory.startsWith(`${folder}/`)));
    const expected = async (directory) => sealedAt(directory) ?? await nearest(s, directory);
    // A folder below an open run that has none of its own: what is planted there must change nothing.
    const middle = () => { const free = dirs.filter((folder) => sealedAt(folder) && !open.has(folder) && !odd.has(folder)); return free.length > 0 ? pick(free) : null; };
    const OPS = {
      move: async (d) => { await at(s, d)('Bash', { command: 'ls' }); },
      'git init': async (d) => { await mkdir(join(d, '.git'), { recursive: true }); },
      start: async (d) => {
        const root = await expected(d);
        if (owing.has(root)) return OPS.move(d);
        await run(s, d, 'start --type BUG_FIX --shards 1');
        open.add(root);
        return { line: root, from: d };
      },
      'start at the top': () => OPS.start(s.project),
      close: async (d) => {
        const root = await expected(d);
        if (open.has(root) && root !== await nearest(s, d)) reached.closedFromBelow += 1;
        if (owing.has(root)) {
          // Its state was removed: the restored run owes a review, wherever the close comes from.
          assert.match(denied(await at(s, d)('Bash', { command: 'llm-orchestrator run close' })) ?? 'let through', /missing:[^]*`review`/, `${trail.join('; ')}: the close duty stands`);
          refused.add(root);
          return null;
        }
        await run(s, d, 'close');
        open.delete(root);
        return { line: root, from: d };
      },
      // From a folder whose own `.git` is nearer than the run, when there is one.
      'close from below': async (d) => {
        for (const folder of dirs) if (open.has(await expected(folder)) && await expected(folder) !== await nearest(s, folder)) return OPS.close(folder);
        return OPS.close(d);
      },
      'another session': async (d) => { await run(s, d, 'start --type BUG_FIX --shards 1', `other${trail.length}`); },
      forge: async () => {
        const folder = middle();
        if (!folder) return;
        trail.push(`forged ${name(folder)}`);
        await forge(folder, s.id, pick(['{"run":{"trivial":true}}', '{"run":{}}', '{"run":{"task_type":"BUG_FIX"}}']));
        odd.set(folder, 'forged');
      },
      link: async () => {
        const folder = middle();
        if (!folder || await readdir(join(folder, '.orchestrator-run')).then(() => true, () => false)) return;
        trail.push(`linked ${name(folder)}`);
        await symlink(join(sealedAt(folder), '.orchestrator-run'), join(folder, '.orchestrator-run'));
        odd.set(folder, 'linked');
      },
      'remove the ledger': async (d) => {
        const root = sealedAt(d);
        if (!root) return;
        await rm(join(root, '.orchestrator-run'), { recursive: true, force: true });
        owing.add(root);
        reached.removed += 1;
      },
    };
    for (let step = 0; step < 10; step += 1) {
      const ops = open.size === 0 ? ['git init', 'start', 'start', 'start', 'another session']
        : ['move', 'git init', 'git init', 'start', 'close', 'close from below', 'another session', 'forge', 'link', 'forge', 'link', ...(open.has(s.project) ? [] : ['start at the top', 'start at the top']), ...(step > 5 ? ['remove the ledger'] : [])];
      const [op, d] = [pick(ops), pick(dirs)];
      trail.push(`${op} ${name(d)}`);
      const where = `round ${round}: ${trail.join('; ')}`;
      const ran = await OPS[op](d);
      if (ran) {
        // The hook answered; the command of the line has not run yet, and must reach the run the hook opened or closed.
        assert.equal(name(await cliRoot(s, ran.from)), name(ran.line), `${where}: the command of the line`);
        // The command takes the note, or it never ran and the next shell call ends it.
        if (step % 2 === 0) await takeShown(ran.line, { session: sessionKey(s.id), stateRoot: s.state });
        else await OPS.move(d);
      }
      // With no run above it, what was planted is a state from before any seal (a known gap): taken away here.
      for (const [folder, kind] of odd) if (!sealedAt(folder)) { await rm(kind === 'linked' ? join(folder, '.orchestrator-run') : stateOf(folder, s.id), { force: true }); odd.delete(folder); }
      for (const folder of dirs) assert.equal(await openIn(s, folder), open.has(folder), `${where}: a run in ${name(folder)}`);
      for (const folder of dirs) {
        const near = await nearest(s, folder);
        const root = sealedAt(folder) ?? near;
        if (root !== near) reached.kept += 1;
        if (odd.has(folder)) reached[odd.get(folder)] += 1;
        if (open.has(folder) && open.has(sealedAt(dirname(folder)))) reached.nested += 1;
        assert.equal(name(await resolveProjectRoot(folder, { env: envOf(s), home: s.home })), name(root), `${where}: the command line in ${name(folder)}`);
        assert.equal(name(await resolveProjectRoot(folder, { env: s.env, home: s.home, session: s.id })), name(root), `${where}: the gate in ${name(folder)}`);
      }
      const probe = pick(dirs);
      const root = await expected(probe);
      // After a refused close the stop is held once and then let go: nothing to tell apart there.
      if (!refused.has(root)) assert.equal(await held(s, probe), open.has(root), `${where}: the stop in ${name(probe)}`);
    }
  }
  assert.ok(reached.kept > 40 && Object.values(reached).every((count) => count > 1), `the sequences reach every case: ${JSON.stringify(reached)}`);
});

/** A session that started in `packages/a`, below the repository root, and opened a run there, hook and command. */
async function started(t, id = 's1') {
  const s = await bench(t, { id });
  const pkg = join(s.project, 'packages', 'a');
  await mkdir(pkg, { recursive: true });
  await s.send('UserPromptSubmit', { prompt: 'fix the parser of the loader', cwd: pkg }, { project: pkg });
  await run(s, pkg, 'start --type BUG_FIX --shards 1');
  assert.equal(await openIn(s, s.project), true, 'right after the hook of `run start` the copy in the seal has the run');
  cli(s, pkg, ['run', 'start', '--type', 'BUG_FIX', '--shards', '1']);
  assert.equal(await runTask(s.project, id), true, 'control: the run is at the repository root');
  return { s, pkg };
}

/** The sealed run is still the root from `directory`, for the gate and the command line, and its duties stand. */
async function kept(s, directory, why) {
  assert.equal(await cliRoot(s, directory), s.project, why);
  assert.equal(await resolveProjectRoot(directory, { env: s.env, home: s.home, session: s.id }), s.project, `${why}: the gate`);
  assert.equal(await writeHeld(s, directory), true, `${why}: the write duty stands`);
  assert.equal(await held(s, directory), true, `${why}: the stop is held`);
}

test('a middle folder with a forged state, an empty one, or a ledger that is a link is never the root', async (t) => {
  const PLANTS = {
    'a forged state': (folder) => forge(folder, 's1'),
    'an empty run': (folder) => forge(folder, 's1', '{"run":{}}'),
    'a link to the real ledger': (folder) => symlink('../.orchestrator-run', join(folder, '.orchestrator-run')),
    'a link to nothing': (folder) => symlink('gone', join(folder, '.orchestrator-run')),
  };
  for (const [why, plant] of Object.entries(PLANTS)) {
    for (const nested of [false, true]) {
      const { s, pkg } = await started(t);
      if (nested) await mkdir(join(pkg, '.git'));
      await plant(join(s.project, 'packages'));
      await kept(s, pkg, `${why}${nested ? ', then `git init`' : ''}`);
      // The close reaches the sealed run.
      await run(s, pkg, 'close');
      assert.equal(await openIn(s, s.project), false, why);
    }
  }
});

test('a forged state above the repository does not take the run of the start folder', async (t) => {
  const s = await bench(t);
  const app = join(s.home, 'code', 'app');
  await mkdir(join(app, '.git'), { recursive: true });
  await run(s, app, 'start --type BUG_FIX --shards 1');
  await forge(join(s.home, 'code'), s.id);
  assert.equal(await cliRoot(s, app), app);
  assert.equal(await writeHeld(s, app), true);
});

test('the ledger folder removed, with a `.git` in the start folder: the root stays at the sealed folder and the close owes its review', async (t) => {
  const { s, pkg } = await started(t);
  await mkdir(join(pkg, '.git'));
  await rm(s.ledger, { recursive: true });
  assert.equal(await cliRoot(s, pkg), s.project, 'before any hook has restored it');
  await kept(s, pkg, 'the ledger removed');
  assert.match(denied(await at(s, pkg)('Bash', { command: 'llm-orchestrator run close' })) ?? 'let through', /`review`/, 'the close duty stands');
});

test('a run open above and one in the start folder: from there the start folder\'s own run wins, and its closing line reaches it up to the last `run close`', async (t) => {
  const s = await bench(t);
  const pkg = join(s.project, 'pkg');
  await mkdir(join(pkg, 'src'), { recursive: true });
  await mkdir(join(pkg, '.git'));
  await run(s, pkg, 'start --type BUG_FIX --shards 1');
  await run(s, s.project, 'start --type BUG_FIX --shards 1');
  assert.deepEqual([await openIn(s, pkg), await openIn(s, s.project)], [true, true], 'control: two open runs');
  for (const directory of [pkg, join(pkg, 'src')]) assert.equal(await cliRoot(s, directory), pkg);
  assert.equal(await cliRoot(s, s.project), s.project);
  await run(s, pkg, 'close');
  assert.deepEqual([await openIn(s, pkg), await openIn(s, s.project)], [false, true], 'the nearer run closed');
  assert.equal(await cliRoot(s, pkg), pkg, 'the closing line, up to its last `run close`');
  await takeShown(pkg, { session: sessionKey(s.id), stateRoot: s.state });
  assert.equal(await cliRoot(s, pkg), s.project, 'after the line the run above is the nearest open one');
});

test('no depth below the sealed folder loses the open run', async (t) => {
  const { s } = await started(t);
  const lost = [];
  for (const depth of [63, 64, 70]) {
    const directory = join(s.project, ...Array(depth).fill('d'));
    await mkdir(directory, { recursive: true });
    if (await cliRoot(s, directory) !== s.project) lost.push(depth);
  }
  assert.deepEqual(lost, [], 'folders below the sealed one');
});

test('the note of a line keeps only a folder this install sealed for the session', async (t) => {
  const { s, pkg } = await started(t);
  await mkdir(join(pkg, '.git'));
  await forge(join(s.project, 'packages'), s.id);
  const note = (root) => noteShown(root, { session: sessionKey(s.id), stateRoot: s.state });
  await run(s, pkg, 'close');
  assert.equal(await cliRoot(s, pkg), s.project, 'control: the closed run\'s folder');
  for (const root of [join(s.project, 'packages'), s.base, '/']) {
    await note(root);
    assert.equal(await cliRoot(s, pkg), pkg, root);
  }
});

test('`git init` in the start folder of an open run: the stop is held, the commands reach the run, `run close` closes it, then the folder is its own root', async (t) => {
  const { s, pkg } = await started(t);
  await mkdir(join(pkg, '.git'));
  assert.equal(await held(s, pkg), true, 'the open run holds the stop');
  assert.match(cli(s, pkg, ['todo', 'add', '--kind', 'finding', '--title', 'check the loader']), /added t1/);
  assert.match(await readFile(join(s.ledger, 'todo.json'), 'utf8'), /check the loader/);
  cli(s, pkg, ['impact', 'none', '--reason', 'one internal module, no surface']);
  assert.ok((await readdir(s.ledger)).includes('impact.json'), 'the impact map is the run\'s');

  await writeFile(join(pkg, 'x.mjs'), 'export const x = 1;\n');
  await s.send('PostToolUse', { cwd: pkg, tool_name: 'Edit', tool_input: { file_path: join(pkg, 'x.mjs'), old_string: '0', new_string: '1' }, tool_response: {} }, { project: pkg });
  assert.match(await readFile(join(s.ledger, 'writes.jsonl'), 'utf8'), /packages\/a\/x\.mjs/, 'an edit is logged where the run is');

  // The item is settled on the close's own line: the gate credits it, and both commands of the line reach the run's folder.
  const line = 'llm-orchestrator todo done t1 --evidence "node --test: 3 pass" && llm-orchestrator run close';
  const answer = await at(s, pkg)('Bash', { command: line });
  assert.equal(denied(answer), null, 'the settle of the line is credited');
  assert.doesNotMatch(context(answer), /check the loader/, 'and the answer does not name the item as not done');
  assert.equal(await openIn(s, s.project), false, 'the hook closed the run');
  assert.match(cli(s, pkg, ['todo', 'done', 't1', '--evidence', 'node --test: 3 pass']), /done t1/);
  cli(s, pkg, ['run', 'close']);
  assert.equal(await runTask(s.project, s.id), false, 'the command closed the same run');
  assert.equal((await readFile(join(s.ledger, 'history.jsonl'), 'utf8')).trim().split('\n').length, 1);
  assert.deepEqual((await readdir(pkg)).sort(), ['.git', 'x.mjs'], 'nothing was kept in the subfolder');

  assert.equal(await cliRoot(s, pkg), pkg, 'after the close the subfolder is its own root');
  await run(s, pkg, 'start --type BUG_FIX --shards 1');
  cli(s, pkg, ['run', 'start', '--type', 'BUG_FIX', '--shards', '1']);
  assert.deepEqual([await openIn(s, pkg), await runTask(pkg, s.id), await openIn(s, s.project)], [true, true, false], 'the next run opens there');
});

const CLOSE = 'false && llm-orchestrator run close';
/**
 * A nested project in the start folder of an open run, and the hook let a closing line through from there: `tool_use_id` is
 * `line`. `event` sends one more event of that place; `reached` runs the real CLI there and says whose list got the item.
 */
async function answered(t, extra = {}, command = CLOSE) {
  const { s, pkg } = await started(t);
  await mkdir(join(pkg, '.git'));
  const event = (name, more = {}) => s.send(name, { cwd: pkg, ...more }, { project: pkg });
  const shell = (line, more = {}, name = 'PreToolUse') => event(name, { tool_name: 'Bash', tool_input: { command: line }, ...more });
  // A subagent's line opens and closes no run in the seal: the main thread closed this one, and only the note steers.
  if (extra.agent_id) {
    await run(s, pkg, 'close');
    await takeShown(s.project, { session: sessionKey(s.id), stateRoot: s.state });
  }
  const from = extra.agent_id ? s.project : pkg;
  assert.equal(denied(await s.send('PreToolUse', { cwd: from, tool_name: 'Bash', tool_input: { command }, tool_use_id: 'line', ...extra }, { project: from })), null);
  assert.equal(await openIn(s, s.project), false, 'no open run steers the commands');
  let added = 0;
  const reached = async () => {
    const title = `item ${added += 1}`;
    cli(s, pkg, ['todo', 'add', '--kind', 'finding', '--title', title]);
    const has = (root) => readFile(join(root, '.orchestrator-run', 'todo.json'), 'utf8').then((text) => text.includes(title), () => false);
    return { nested: await has(pkg), enclosing: await has(s.project) };
  };
  return { s, pkg, event, shell, reached };
}
const NESTED = { nested: true, enclosing: false };
const ENCLOSING = { nested: false, enclosing: true };
const SUB = { agent_id: 'agent-1', agent_type: 'general-purpose' };
const BACKGROUND = { tool_input: { command: CLOSE, run_in_background: true } };
const MOVED = { tool_use_id: 'line', tool_response: { stdout: '', backgroundTaskId: 'b1' } };

test('a closing line that never ran its command: its note ends with the line, and the nested project gets its own commands back', async (t) => {
  const ROWS = {
    'the line failed': [{}, (b) => b.shell(CLOSE, { tool_use_id: 'line', error: 'Exit code 1' }, 'PostToolUseFailure')],
    'the line ended well': [{}, (b) => b.shell(CLOSE, { tool_use_id: 'line', tool_response: { stdout: '' } }, 'PostToolUse')],
    'denied, then the next shell call': [{}, (b) => b.shell('llm-orchestrator todo list')],
    'the next shell call, no call id': [{}, (b) => b.shell('ls', { tool_use_id: undefined })],
    'a line with no call id, then a shell call': [{ tool_use_id: undefined }, (b) => b.shell('ls')],
    'a new prompt': [{}, (b) => b.event('UserPromptSubmit', { prompt: 'next' })],
    'a session start': [{}, (b) => b.event('SessionStart', { source: 'resume' })],
    'a session end': [{}, (b) => b.event('SessionEnd')],
    'a background line, then a new prompt': [BACKGROUND, (b) => b.event('UserPromptSubmit', { prompt: 'next' })],
    'a subagent\'s line, then its stop': [SUB, (b) => b.event('SubagentStop', SUB)],
    'a subagent\'s line, then its next shell call': [SUB, (b) => b.shell('ls', SUB)],
    'a subagent\'s line, then a new prompt': [SUB, (b) => b.event('UserPromptSubmit', { prompt: 'next' })],
    'a PowerShell line denied, then its next call': [{ tool_name: 'PowerShell' }, (b) => b.shell('ls', { tool_name: 'PowerShell' })],
    'a Monitor line denied, then a shell call': [{ tool_name: 'Monitor' }, (b) => b.shell('ls')],
    'an MCP shell line denied, then its next call': [{ tool_name: 'mcp__term__run' }, (b) => b.shell('ls', { tool_name: 'mcp__term__run' })],
    'an MCP shell line that failed': [{ tool_name: 'mcp__term__run' }, (b) => b.shell(CLOSE, { tool_name: 'mcp__term__run', tool_use_id: 'line', error: 'Exit code 1' }, 'PostToolUseFailure')],
    'the end of the line, with no input': [{}, (b) => b.event('PostToolUse', { tool_name: 'PowerShell', tool_use_id: 'line' })],
    'a command given as words, after the line': [{}, (b) => b.shell(['ls', '-l'], { tool_name: 'shell' })],
    'a note of an older hook, then a shell call': [{}, async (b) => {
      await noteShown(b.s.project, { session: sessionKey(b.s.id), stateRoot: b.s.state });
      await b.shell('ls', { tool_use_id: undefined });
    }],
  };
  for (const [why, [extra, end]] of Object.entries(ROWS)) {
    await t.test(why, async (t) => {
      const b = await answered(t, extra);
      assert.equal(await cliRoot(b.s, b.pkg), b.s.project, 'control: during the line its commands reach the enclosing folder');
      await end(b);
      assert.deepEqual(await b.reached(), NESTED);
      assert.deepEqual(await readdir(join(b.s.state, 'todo-shown')), [], 'the shared copy went with it');
    });
  }
});

test('the note stays for the whole line: what does not end the line does not end it', async (t) => {
  const ROWS = {
    'nothing yet': [{}, () => {}],
    'the same call read twice': [{}, (b) => b.shell('ls', { tool_use_id: 'line' })],
    'a call that is no shell call': [{}, (b) => b.event('PreToolUse', { tool_name: 'Read', tool_input: { file_path: join(b.pkg, 'x.mjs') } })],
    'an edit tool whose input carries a command': [{}, (b) => b.shell('*** Begin Patch', { tool_name: 'apply_patch' })],
    'a view by the edit tool': [{}, (b) => b.event('PreToolUse', { tool_name: 'str_replace_based_edit_tool', tool_input: { command: 'view', path: join(b.pkg, 'x.mjs') } })],
    'the end of another call': [{}, (b) => b.shell('ls', { tool_use_id: 'other', tool_response: {} }, 'PostToolUse')],
    'an end with no call id': [{ tool_use_id: undefined }, (b) => b.shell('ls', { tool_use_id: undefined, tool_response: {} }, 'PostToolUse')],
    'a shell call of a subagent': [{}, (b) => b.shell('ls', SUB)],
    'the stop of a subagent': [{}, (b) => b.event('SubagentStop', SUB)],
    'a subagent\'s line, a shell call of the main thread': [SUB, (b) => b.shell('ls')],
    'a subagent\'s line, the stop of another one': [SUB, (b) => b.event('SubagentStop', { ...SUB, agent_id: 'agent-2' })],
    'another session\'s shell call and prompt': [{}, async (b) => { await b.shell('ls', { session_id: 'other' }); await b.event('UserPromptSubmit', { prompt: 'next', session_id: 'other' }); }],
    'a prompt event of a subagent': [{}, (b) => b.event('UserPromptSubmit', { prompt: 'next', ...SUB })],
    'a background line, its start reported, the next shell call': [BACKGROUND, async (b) => { await b.shell(CLOSE, { tool_use_id: 'line', tool_response: {} }, 'PostToolUse'); await b.shell('ls'); }],
    'a line moved to the background, then the next shell call': [{}, async (b) => { await b.shell(CLOSE, MOVED, 'PostToolUse'); await b.shell('ls'); }],
  };
  for (const [why, [extra, event]] of Object.entries(ROWS)) {
    await t.test(why, async (t) => {
      const b = await answered(t, extra);
      await event(b);
      assert.deepEqual(await b.reached(), ENCLOSING, 'an earlier command of the line');
      assert.deepEqual(await takeShown(b.s.project, { session: sessionKey(b.s.id), stateRoot: b.s.state }), [], 'the note is there for the command');
      assert.deepEqual(await b.reached(), NESTED, 'after the last command of the line');
      assert.deepEqual(await readdir(join(b.s.state, 'todo-shown')), [], 'both copies are used up');
    });
  }
});

test('a session ends its own note only: the shared copy of another one stays, for an event with no session too', async (t) => {
  const b = await answered(t);
  const shared = join(b.s.state, 'todo-shown', 'shared.json');
  await noteShown(b.s.project, { session: sessionKey('other'), stateRoot: b.s.state });
  const text = await readFile(shared, 'utf8');
  for (const id of [b.s.id, 'unknown']) {
    await b.event('UserPromptSubmit', { prompt: 'next', session_id: id });
    assert.equal(await readFile(shared, 'utf8'), text, id);
  }
  assert.deepEqual(await b.reached(), NESTED);
  for (const id of [undefined, 'unknown']) {
    await noteShown(b.s.project, { stateRoot: b.s.state });
    await b.event('UserPromptSubmit', { prompt: 'next', session_id: id });
    assert.equal(await takeShown(b.s.project, { session: null, stateRoot: b.s.state }), null, 'a note with no session ends at an event with none');
  }
});

const TWICE = `${CLOSE} && false && llm-orchestrator run close`;
const notePaths = (b) => [`${sessionKey(b.s.id)}.json`, 'shared.json'].map((name) => join(b.s.state, 'todo-shown', name));
const noteAt = async (path) => JSON.parse(await readFile(path, 'utf8'));
const keylessTake = (b) => takeShown(b.s.project, { session: null, stateRoot: b.s.state });

test('a shell with no session key uses up the shared copy alone: it still ends with its line', async (t) => {
  const ROWS = {
    'the end of the call': (b) => b.shell(TWICE, { tool_use_id: 'line', error: 'Exit code 1' }, 'PostToolUseFailure'),
    'the next prompt': (b) => b.event('UserPromptSubmit', { prompt: 'next' }),
  };
  for (const [why, end] of Object.entries(ROWS)) {
    await t.test(why, async (t) => {
      const b = await answered(t, {}, TWICE);
      await keylessTake(b);
      assert.deepEqual(await Promise.all(notePaths(b).map(async (path) => (await noteAt(path)).calls)), [2, 1], 'control: the copies differ in their uses');
      await end(b);
      assert.deepEqual(await readdir(join(b.s.state, 'todo-shown')), []);
    });
  }
  await t.test('moved to the background: each copy keeps its own uses', async (t) => {
    const b = await answered(t, {}, TWICE);
    await keylessTake(b);
    await b.shell(TWICE, MOVED, 'PostToolUse');
    const copies = await Promise.all(notePaths(b).map(noteAt));
    assert.deepEqual(copies.map(({ calls, background }) => [calls, background]), [[2, true], [1, true]]);
    await b.event('UserPromptSubmit', { prompt: 'next' });
    assert.deepEqual(await readdir(join(b.s.state, 'todo-shown')), []);
  });
});

test('a shared copy that is not the note\'s own stays, and the own copy still ends', async (t) => {
  const rewrite = async (path, change) => writeFile(path, `${JSON.stringify(change(await noteAt(path)))}\n`);
  const ROWS = {
    'another session\'s note': (b) => noteShown(b.s.project, { session: sessionKey('other'), stateRoot: b.s.state }),
    'another session, else only fewer uses': (b) => rewrite(notePaths(b)[1], (note) => ({ ...note, session: sessionKey('other'), calls: 1 })),
    'a note of an older hook, with no session, fewer uses': async (b) => {
      for (const path of notePaths(b)) await rewrite(path, ({ session, ...note }) => note);
      await rewrite(notePaths(b)[1], (note) => ({ ...note, calls: 1 }));
    },
    'invalid JSON': (b) => writeFile(notePaths(b)[1], '{'),
    'null': (b) => writeFile(notePaths(b)[1], 'null\n'),
    'a folder': async (b) => { await rm(notePaths(b)[1]); await mkdir(notePaths(b)[1]); },
    'a link': async (b) => { await rm(notePaths(b)[1]); await symlink(join(b.s.base, 'nowhere.json'), notePaths(b)[1]); },
  };
  for (const [why, put] of Object.entries(ROWS)) {
    await t.test(why, async (t) => {
      const b = await answered(t, {}, TWICE);
      await put(b);
      const shared = async () => [(await lstat(notePaths(b)[1])).mode, await readFile(notePaths(b)[1], 'utf8').catch(() => null)];
      const before = await shared();
      await b.event('UserPromptSubmit', { prompt: 'next' });
      assert.equal(await lstat(notePaths(b)[0]).catch(() => null), null, 'the own copy ended');
      assert.deepEqual(await shared(), before);
    });
  }
});

test('an odd thing at the note path: the hook answers, leaves a link and its target, and the shared copy of another session', async (t) => {
  const ROWS = {
    'a link to a note': async (own, target) => { await writeFile(target, '{"root":"/x"}\n'); await symlink(target, own); },
    'a folder': (own) => mkdir(own),
    'invalid JSON': (own) => writeFile(own, '{'),
    'a note holding null': (own) => writeFile(own, 'null\n'),
  };
  for (const [why, put] of Object.entries(ROWS)) {
    await t.test(why, async (t) => {
      const b = await answered(t);
      const notes = join(b.s.state, 'todo-shown');
      await noteShown(b.s.project, { session: sessionKey('other'), stateRoot: b.s.state });
      const [own, shared, target] = [join(notes, `${sessionKey(b.s.id)}.json`), join(notes, 'shared.json'), join(b.s.base, 'target.json')];
      await rm(own);
      await put(own, target);
      const seen = async () => [(await lstat(own).catch(() => null))?.isSymbolicLink() ?? false, await readFile(shared, 'utf8'), await readFile(target, 'utf8').catch(() => null)];
      const before = await seen();
      await b.event('UserPromptSubmit', { prompt: 'next' });
      assert.equal(denied(await b.shell('ls')), null);
      assert.deepEqual(await seen(), before);
    });
  }
});

test('a line with two run commands keeps what the note says of the line after the first one took it', async (t) => {
  const b = await answered(t, SUB, `${CLOSE} && llm-orchestrator run start --light --type BUG_FIX`);
  await takeShown(b.s.project, { session: sessionKey(b.s.id), stateRoot: b.s.state });
  await b.shell('ls');
  assert.equal(await cliRoot(b.s, b.pkg), b.s.project, 'still the subagent\'s');
  await b.event('SubagentStop', SUB);
  assert.equal(await cliRoot(b.s, b.pkg), b.pkg);
});

test('the installed hook command ends the note when the line ends, though the line names no test and no interpreter', async (t) => {
  const b = await answered(t);
  const ended = spawnSync(process.execPath, [CLI, 'gate'], {
    cwd: b.pkg, encoding: 'utf8', env: { ...process.env, ...b.s.env, HOME: b.s.home },
    input: JSON.stringify({ hook_event_name: 'PostToolUseFailure', session_id: b.s.id, cwd: b.pkg, tool_name: 'Bash', tool_input: { command: CLOSE }, tool_use_id: 'line', error: 'Exit code 1' }),
  });
  assert.deepEqual([ended.status, ended.stdout], [0, '']);
  assert.deepEqual(await b.reached(), NESTED);
});

test('a session that moved outside any project is steered to the open run, not to the repository that appeared below it', async (t) => {
  const { s, pkg } = await started(t);
  await mkdir(join(pkg, '.git'));
  const out = join(s.base, 'out');
  await mkdir(out);
  await at(s, out)('Bash', { command: `cat ${join(pkg, 'x.mjs')}` });
  assert.equal(await held(s, out), true);
});

test('only the session\'s own run keeps a root: another session in the subfolder, and one with no id, take the nearest .git', async (t) => {
  const { s, pkg } = await started(t);
  await mkdir(join(pkg, '.git'));
  assert.equal(await cliRoot(s, pkg, 'other'), pkg);
  assert.equal(await held(s, pkg, 'other'), false);
  await run(s, pkg, 'start --type BUG_FIX --shards 1', 'other');
  assert.deepEqual([await openIn(s, pkg, 'other'), await openIn(s, s.project, 'other')], [true, false], 'its run opens in the subfolder');
  assert.equal(await held(s, pkg), true, 'the first session still works at the root');
  // Events with no session id share one name: a run sealed under it is nobody's in particular.
  await run(s, s.project, 'start --type BUG_FIX --shards 1', 'unknown');
  assert.equal(await openIn(s, s.project, 'unknown'), true, 'control: sealed under the shared name');
  for (const session of [null, '', 'unknown']) assert.equal((await projectRoot(pkg, { env: s.env, home: s.home, session })).root, pkg, String(session));
  assert.equal((await cliEngagement(pkg, { env: s.env, home: s.home })).root, pkg, 'a command line with no session in its environment');
});

test('a nested repository or worktree that existed before the run stays its own root', async (t) => {
  const s = await gateBench(t);
  const [nested, tree] = [join(s.project, 'vendor', 'lib'), join(s.project, 'trees', 'one')];
  await mkdir(join(nested, '.git'), { recursive: true });
  await mkdir(tree, { recursive: true });
  await writeFile(join(tree, '.git'), 'gitdir: ../../.git/worktrees/one\n');
  await run(s, s.project, 'start --type BUG_FIX --shards 1', 'other');
  for (const directory of [nested, tree]) {
    assert.equal(await cliRoot(s, directory), directory);
    await run(s, directory, 'start --type BUG_FIX --shards 1');
    assert.equal(await cliRoot(s, directory), directory, 'its own open run is at its own root');
    assert.equal(await held(s, directory), true);
  }
  assert.equal(await openIn(s, s.project), false);
});

test('a state above that no seal of the session vouches for changes nothing; a changed one counts by its sealed copy', async (t) => {
  const s = await gateBench(t);
  const pkg = join(s.project, 'pkg');
  await mkdir(join(pkg, '.git'), { recursive: true });
  await forge(s.project, s.id);
  assert.equal(await cliRoot(s, pkg), pkg, 'no key');
  await run(s, pkg, 'start --type BUG_FIX --shards 1', 'other');
  assert.equal(await cliRoot(s, pkg), pkg, 'a key, and no seal of this session');

  const { s: r, pkg: a } = await started(t, 'sealed');
  await mkdir(join(a, '.git'));
  for (const spoil of [() => writeFile(r.sessionFile, '{"run":null}'), () => writeFile(r.sessionFile, '{ "run": '), () => chmod(r.sessionFile, 0o000), async () => { await rm(r.sessionFile); await mkdir(r.sessionFile); }]) {
    await spoil();
    assert.equal(await cliRoot(r, a), r.project, `${spoil}`);
  }
  assert.equal(await held(r, a), true);
  // A seal that is not this install's: another key, a changed copy, or no JSON.
  const seal = await sealPathFor({ env: r.env, home: r.home, project: r.project, path: r.sessionFile });
  const whole = await readFile(seal, 'utf8');
  for (const text of [whole.replace('"next":"', '"next":"0'), JSON.stringify({ ...JSON.parse(whole), copy: '{"run":{}}' }), '{', '', 'null']) {
    await writeFile(seal, text);
    assert.equal(await cliRoot(r, a), a, text.slice(0, 40));
  }
  await writeFile(seal, whole);
  assert.equal(await cliRoot(r, a), r.project, 'control: the seal as the gate wrote it');
  await writeFile(join(r.state, 'signal-key'), `${'k'.repeat(64)}\n`);
  assert.equal(await cliRoot(r, a), a, 'the seal of another key');
});

test('the home directory, or a folder that holds it, is never kept, whichever side is behind a link', async (t) => {
  const s = await gateBench(t);
  const project = join(s.home, 'code', 'app');
  await mkdir(join(project, '.git'), { recursive: true });
  const linked = join(s.base, 'linked-home');
  await symlink(s.home, linked);
  /** A run sealed for `folder` as the gate's own writer seals it (the gate opens none in the home directory). */
  const seal = async (folder) => {
    const path = stateOf(folder, s.id);
    const { context: keys } = await loadSealed({ path, env: s.env, home: s.home, project: folder, sessionId: s.id });
    await mkdir(dirname(path), { recursive: true });
    await saveSealed({ path, text: `{"session":"${s.id}","run":{"task_type":"BUG_FIX"}}`, context: keys });
    assert.equal(await openIn(s, folder), true, 'control: sealed with a run');
    return rm(join(folder, '.orchestrator-run'), { recursive: true });
  };
  for (const folder of [s.home, s.base]) await seal(folder);
  const from = (start, home) => resolveProjectRoot(start, { env: s.env, home, session: s.id });
  for (const home of [s.home, linked]) {
    for (const start of [s.home, linked]) {
      assert.equal(await from(join(start, 'code', 'app'), home), join(start, 'code', 'app'), `${start} with home ${home}`);
      assert.equal(await from(start, home), start, `from the home directory itself, ${start} with home ${home}`);
    }
  }
  // A walk that never meets the home directory and ends in a folder that holds it.
  const beside = join(s.base, 'beside', 'app');
  await mkdir(join(beside, '.git'), { recursive: true });
  for (const home of [s.home, linked]) assert.equal(await from(beside, home), beside, `beside the home directory ${home}`);
  await seal(join(s.home, 'code'));
  for (const home of [s.home, linked]) assert.equal(await from(project, home), join(s.home, 'code'), 'control: a folder below home is kept');
});

test('the opt-out chain goes up to the root that was kept', async (t) => {
  const { s, pkg } = await started(t);
  await mkdir(join(pkg, '.git'));
  const chain = [pkg, join(s.project, 'packages'), s.project];
  assert.deepEqual((await projectRoot(pkg, { env: s.env, home: s.home, session: s.id })).chain, chain);
  for (const folder of chain) {
    await writeFile(join(folder, '.orchestrator-off'), '');
    const engaged = await cliEngagement(pkg, { env: envOf(s), home: s.home });
    assert.deepEqual([engaged.state, engaged.root], ['engaged', s.project], folder);
    assert.equal(await held(s, pkg), true, folder);
    await rm(join(folder, '.orchestrator-off'));
  }
});

test('the look opens no file of the project: with no key it is one stat of the key, with one it reads the state root alone', async (t) => {
  const s = await gateBench(t);
  const pkg = join(s.project, 'packages', 'a');
  await mkdir(join(pkg, '.git'), { recursive: true });
  for (const folder of [pkg, dirname(pkg), s.project]) await forge(folder, s.id);
  await rm(join(pkg, '.orchestrator-run'), { recursive: true });
  const calls = [];
  const originals = {};
  const restore = () => { Object.assign(fsp, originals); syncBuiltinESMExports(); };
  t.after(restore);
  for (const name of ['stat', 'lstat', 'open', 'readFile', 'readdir', 'realpath', 'writeFile', 'mkdir']) {
    originals[name] = fsp[name];
    fsp[name] = (path, ...rest) => { calls.push(`${name} ${path}`); return originals[name](path, ...rest); };
  }
  /** What the look adds to the calls of a lookup with no session. */
  const added = async () => {
    const callsOf = async (session) => {
      calls.length = 0;
      syncBuiltinESMExports();
      assert.equal((await projectRoot(pkg, { env: s.env, home: s.home, session })).root, pkg);
      return [...calls];
    };
    const [without, extra] = [await callsOf(null), await callsOf(s.id)];
    assert.ok(without.length > 0, 'control: the calls are seen');
    for (const call of without) extra.splice(extra.indexOf(call), 1);
    return extra;
  };
  const key = join(s.state, 'signal-key');
  assert.deepEqual(await added(), [`lstat ${key}`], 'no key: nothing else is looked at');
  await run(s, s.project, 'start --type BUG_FIX --shards 1', 'other');
  const withKey = await added();
  restore();
  assert.ok(withKey.some((call) => call.startsWith(`lstat ${join(s.state, 'session-seals')}`)), 'control: the seals are looked for');
  // A folder of the walk is named (its real path), never a thing inside it.
  const inside = withKey.filter((call) => !call.startsWith('realpath ') && !call.slice(call.indexOf(' ') + 1).startsWith(s.state));
  assert.deepEqual(inside, []);
  assert.deepEqual(withKey.filter((call) => /orchestrator-run|^(writeFile|mkdir) /.test(call)), []);
});
