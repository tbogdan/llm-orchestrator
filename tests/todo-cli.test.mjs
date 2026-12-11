// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// `llm-orchestrator todo add|list|done|drop|handoff|assess` (bin/todo.mjs, forwarded by bin/llm-orchestrator.mjs).
// RED phase of the work-items design: each test spawns the real CLI against a temporary project, so each fails until
// the command exists and keeps the rules below. A refusal is a non-zero exit, nothing on stdout, and one line on stderr.
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readdir, readFile, rm, stat, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);
const REPO = join(import.meta.dirname, '..');
const UMBRELLA = join(REPO, 'bin', 'llm-orchestrator.mjs');
const DIRECT = join(REPO, 'bin', 'todo.mjs');
const LEDGER = '.orchestrator-run';
const ALLOWED_KEYS = new Set(['id', 'kind', 'source', 'title', 'severity', 'status', 'impact', 'direction', 'evidence', 'reason', 'run_opened', 'run_closed', 'session', 'note', 'created_at', 'updated_at']);

const text = (length, fill = 'x') => fill.repeat(length);

async function bench(t) {
  const root = await mkdtemp(join(tmpdir(), 'todo-cli-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const [project, home] = ['project', 'home'].map((name) => join(root, name));
  await Promise.all([mkdir(join(project, '.git'), { recursive: true }), mkdir(home)]);
  const env = { PATH: process.env.PATH, HOME: home, LLM_ORCHESTRATOR_STATE: join(home, 'state') };
  const call = (...args) => spawnSync(process.execPath, [UMBRELLA, 'todo', ...args, '--project', project], { encoding: 'utf8', env });
  const ok = (...args) => {
    const result = call(...args);
    assert.equal(result.status, 0, `todo ${args.join(' ')}: ${result.stderr}`);
    return result;
  };
  const items = (...extra) => JSON.parse(ok('list', '--json', ...extra).stdout);
  const item = (id, ...extra) => items('--all', ...extra).find((entry) => entry.id === id);
  /** A refusal: non-zero, nothing printed to stdout, one line on stderr that holds `phrase`. */
  const refused = (result, phrase) => {
    assert.notEqual(result.status, 0, `expected a refusal, got exit 0: ${result.stdout}`);
    assert.equal(result.stdout, '', 'a refusal prints nothing on stdout');
    assert.match(result.stderr, phrase);
    assert.equal(result.stderr.trim().split('\n').length, 1, `one line on stderr: ${result.stderr}`);
  };
  const addFinding = (title, ...extra) => ok('add', '--kind', 'finding', '--source', 'discovery', '--title', title, ...extra);
  const lines = (result) => result.stdout.split('\n').filter(Boolean);
  return { root, project, home, env, call, ok, items, item, refused, addFinding, lines };
}

// ---- reached through the umbrella command and listed in its help ----------------------------------------------------

test('llm-orchestrator --help lists the todo subcommand with a description', () => {
  const result = spawnSync(process.execPath, [UMBRELLA, '--help'], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /^\s+todo\s+\S/m, 'a line of the subcommand list starts with todo');
  assert.match(result.stdout.split('\n')[0], /\btodo\b/, 'the usage line names it');
});

test('llm-orchestrator todo --help prints the usage of every action and exits 0', () => {
  const result = spawnSync(process.execPath, [UMBRELLA, 'todo', '--help'], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  for (const action of ['add', 'list', 'done', 'drop', 'handoff', 'assess']) assert.match(result.stdout, new RegExp(`todo ${action}\\b`), `usage names ${action}`);
});

test('the umbrella command forwards todo to bin/todo.mjs: an item added through one is listed by the other', async (t) => {
  const { project, env, ok, lines } = await bench(t);
  const added = spawnSync(process.execPath, [DIRECT, 'add', '--kind', 'task', '--title', 'added directly', '--project', project], { encoding: 'utf8', env });
  assert.equal(added.status, 0, added.stderr);
  assert.match(lines(ok('list')).join('\n'), /added directly/);
});

test('an unknown todo action is refused', async (t) => {
  const { call, refused } = await bench(t);
  refused(call('frobnicate'), /frobnicate/);
});

// ---- add ------------------------------------------------------------------------------------------------------------

test('todo add --kind task --title prints the id t1 and exits 0', async (t) => {
  const { ok } = await bench(t);
  const result = ok('add', '--kind', 'task', '--title', 'write the parser');
  assert.match(result.stdout, /\bt1\b/);
});

test('a second todo add prints the id t2', async (t) => {
  const { ok } = await bench(t);
  ok('add', '--kind', 'task', '--title', 'first');
  assert.match(ok('add', '--kind', 'finding', '--source', 'check', '--title', 'second').stdout, /\bt2\b/);
});

test('todo add without --title is refused and the message names --title', async (t) => {
  const { call, refused } = await bench(t);
  refused(call('add', '--kind', 'task'), /--title/);
});

test('todo add without --kind is refused and the message names --kind', async (t) => {
  const { call, refused } = await bench(t);
  refused(call('add', '--title', 'x'), /--kind/);
});

test('todo add with --title and no value is refused and names --title', async (t) => {
  const { call, refused } = await bench(t);
  refused(call('add', '--kind', 'task', '--title'), /--title/);
});

test('todo add with an option it does not know is refused and names the option', async (t) => {
  const { call, refused } = await bench(t);
  refused(call('add', '--kind', 'task', '--title', 'x', '--bogus', '1'), /--bogus/);
});

test('todo add with an unknown --kind is refused and names --kind', async (t) => {
  const { call, refused } = await bench(t);
  refused(call('add', '--kind', 'epic', '--title', 'x'), /--kind/);
});

test('todo add with an unknown --source is refused and names --source', async (t) => {
  const { call, refused } = await bench(t);
  refused(call('add', '--kind', 'finding', '--source', 'rumour', '--title', 'x'), /--source/);
});

test('todo add with an unknown --severity is refused and names --severity', async (t) => {
  const { call, refused } = await bench(t);
  refused(call('add', '--kind', 'finding', '--source', 'check', '--severity', 'critical', '--title', 'x'), /--severity/);
});

test('todo add with an empty --title is refused and names --title', async (t) => {
  const { call, refused } = await bench(t);
  refused(call('add', '--kind', 'task', '--title', ''), /--title/);
});

test('todo add with a --title of 161 characters is refused and names --title', async (t) => {
  const { call, refused } = await bench(t);
  refused(call('add', '--kind', 'task', '--title', text(161)), /--title/);
});

test('todo add with a --title of 160 characters is accepted', async (t) => {
  const { ok } = await bench(t);
  assert.match(ok('add', '--kind', 'task', '--title', text(160)).stdout, /\bt1\b/);
});

test('a refused todo add stores nothing', async (t) => {
  const { call, items, refused } = await bench(t);
  refused(call('add', '--kind', 'epic', '--title', 'x'), /--kind/);
  assert.deepEqual(items('--all'), []);
});

// ---- the impact rule ------------------------------------------------------------------------------------------------

test('the first todo add from the user needs no --impact', async (t) => {
  const { ok } = await bench(t);
  assert.match(ok('add', '--kind', 'task', '--source', 'user', '--title', 'first request').stdout, /\bt1\b/);
});

test('a task from the user added while another item is open is refused with "needs --impact"', async (t) => {
  const { call, addFinding, refused } = await bench(t);
  addFinding('an open finding');
  refused(call('add', '--kind', 'task', '--source', 'user', '--title', 'a new request'), /needs --impact/);
});

test('a task refused for a missing --impact is not stored', async (t) => {
  const { call, addFinding, items, refused } = await bench(t);
  addFinding('an open finding');
  refused(call('add', '--kind', 'task', '--source', 'user', '--title', 'a new request'), /needs --impact/);
  assert.deepEqual(items('--all').map((entry) => entry.title), ['an open finding']);
});

test('--impact conflicts without --direction is refused with "needs --direction"', async (t) => {
  const { call, addFinding, refused } = await bench(t);
  addFinding('an open finding');
  refused(call('add', '--kind', 'task', '--source', 'user', '--title', 'x', '--impact', 'conflicts'), /needs --direction/);
});

test('--impact conflicts with a --direction is accepted and both are recorded', async (t) => {
  const { ok, addFinding, item } = await bench(t);
  addFinding('an open finding');
  ok('add', '--kind', 'task', '--source', 'user', '--title', 'x', '--impact', 'conflicts', '--direction', 'switch to the new store');
  assert.equal(item('t2').impact, 'conflicts');
  assert.equal(item('t2').direction, 'switch to the new store');
});

test('a --direction of 201 characters is refused and names --direction', async (t) => {
  const { call, addFinding, refused } = await bench(t);
  addFinding('an open finding');
  refused(call('add', '--kind', 'task', '--source', 'user', '--title', 'x', '--impact', 'conflicts', '--direction', text(201)), /--direction/);
});

test('an --impact that is not none, extends or conflicts is refused and names --impact', async (t) => {
  const { call, addFinding, refused } = await bench(t);
  addFinding('an open finding');
  refused(call('add', '--kind', 'task', '--source', 'user', '--title', 'x', '--impact', 'big'), /--impact/);
});

test('--impact extends is accepted without a --direction', async (t) => {
  const { ok, addFinding, item } = await bench(t);
  addFinding('an open finding');
  ok('add', '--kind', 'task', '--source', 'user', '--title', 'x', '--impact', 'extends');
  assert.equal(item('t2').impact, 'extends');
});

test('a finding added while other items are open needs no --impact', async (t) => {
  const { addFinding } = await bench(t);
  addFinding('one');
  assert.match(addFinding('two').stdout, /\bt2\b/);
});

test('a task from discovery added while other items are open needs no --impact', async (t) => {
  const { ok, addFinding } = await bench(t);
  addFinding('one');
  assert.match(ok('add', '--kind', 'task', '--source', 'discovery', '--title', 'follow it up').stdout, /\bt2\b/);
});

// ---- list -----------------------------------------------------------------------------------------------------------

test('todo list on a project with no items exits 0 and lists no item', async (t) => {
  const { ok } = await bench(t);
  assert.doesNotMatch(ok('list').stdout, /\bt\d+\b/);
});

test('todo list prints the id, kind, source, status and title of an open item on one line', async (t) => {
  const { ok, lines } = await bench(t);
  ok('add', '--kind', 'finding', '--source', 'review', '--title', 'rename the helper');
  const line = lines(ok('list')).find((entry) => /\bt1\b/.test(entry));
  assert.ok(line, 'a line names t1');
  for (const part of ['finding', 'review', 'open', 'rename the helper']) assert.ok(line.includes(part), `the line holds ${part}: ${line}`);
});

test('todo list prints open items before handed-off ones', async (t) => {
  const { ok, addFinding, lines } = await bench(t);
  addFinding('alpha item');
  addFinding('beta item');
  ok('handoff', 't1', '--owner', 'user', '--reason', 'the user must approve the production migration');
  addFinding('gamma item');
  const order = lines(ok('list')).filter((entry) => /\bt\d\b/.test(entry)).map((entry) => entry.match(/\bt\d\b/)[0]);
  assert.deepEqual(order, ['t2', 't3', 't1']);
});

test('todo list shows a handed-off item with the status handoff', async (t) => {
  const { ok, addFinding, lines } = await bench(t);
  addFinding('alpha item');
  ok('handoff', 't1', '--owner', 'user', '--reason', 'the user must approve the production migration');
  assert.match(lines(ok('list')).find((entry) => /\bt1\b/.test(entry)) ?? '', /handoff/);
});

test('todo list leaves out done and dropped items', async (t) => {
  const { ok, addFinding } = await bench(t);
  addFinding('alpha item');
  addFinding('beta item');
  addFinding('gamma item');
  ok('done', 't1', '--evidence', 'ran the suite');
  ok('drop', 't2', '--reason', 'not needed');
  const out = ok('list').stdout;
  assert.doesNotMatch(out, /alpha item|beta item/);
  assert.match(out, /gamma item/);
});

test('todo list --all includes done and dropped items with their status', async (t) => {
  const { ok, addFinding, lines } = await bench(t);
  addFinding('alpha item');
  addFinding('beta item');
  ok('done', 't1', '--evidence', 'ran the suite');
  ok('drop', 't2', '--reason', 'not needed');
  const all = lines(ok('list', '--all'));
  assert.match(all.find((entry) => /\bt1\b/.test(entry)) ?? '', /done/);
  assert.match(all.find((entry) => /\bt2\b/.test(entry)) ?? '', /dropped/);
});

test('todo list --json prints an empty array when there are no items', async (t) => {
  const { ok } = await bench(t);
  assert.deepEqual(JSON.parse(ok('list', '--json').stdout), []);
});

test('todo list --json prints an array of items with the same fields', async (t) => {
  const { ok, items } = await bench(t);
  ok('add', '--kind', 'finding', '--source', 'review', '--severity', 'medium', '--title', 'rename the helper');
  const [entry, ...rest] = items();
  assert.equal(rest.length, 0);
  assert.equal(entry.id, 't1');
  assert.equal(entry.kind, 'finding');
  assert.equal(entry.source, 'review');
  assert.equal(entry.severity, 'medium');
  assert.equal(entry.status, 'open');
  assert.equal(entry.title, 'rename the helper');
  assert.equal(entry.run_opened, null);
  assert.ok(Number.isFinite(new Date(entry.created_at).getTime()));
  assert.ok(Number.isFinite(new Date(entry.updated_at).getTime()));
});

test('todo list --json without --all leaves out done items and with --all keeps them', async (t) => {
  const { ok, addFinding, items } = await bench(t);
  addFinding('alpha item');
  addFinding('beta item');
  ok('done', 't1', '--evidence', 'ran the suite');
  assert.deepEqual(items().map((entry) => entry.id), ['t2']);
  assert.deepEqual(items('--all').map((entry) => entry.id).sort(), ['t1', 't2']);
});

test('todo list --json prints no field outside the documented ones', async (t) => {
  const { ok, addFinding, items } = await bench(t);
  addFinding('alpha item', '--severity', 'low');
  ok('add', '--kind', 'task', '--source', 'user', '--title', 'beta item', '--impact', 'conflicts', '--direction', 'a new direction');
  ok('done', 't1', '--evidence', 'ran the suite');
  for (const entry of items('--all')) for (const key of Object.keys(entry)) assert.ok(ALLOWED_KEYS.has(key), `${entry.id} prints an undocumented field ${key}`);
});

// ---- done -----------------------------------------------------------------------------------------------------------

test('todo done without --evidence is refused with "needs --evidence" and the item stays open', async (t) => {
  const { call, addFinding, item, refused } = await bench(t);
  addFinding('alpha item');
  refused(call('done', 't1'), /needs --evidence/);
  assert.equal(item('t1').status, 'open');
});

test('todo done with an --evidence of 201 characters is refused and names --evidence', async (t) => {
  const { call, addFinding, refused } = await bench(t);
  addFinding('alpha item');
  refused(call('done', 't1', '--evidence', text(201)), /--evidence/);
});

test('todo done t1 --evidence exits 0 and a following todo list no longer shows t1', async (t) => {
  const { ok, addFinding } = await bench(t);
  addFinding('alpha item');
  addFinding('beta item');
  ok('done', 't1', '--evidence', 'ran the suite: 12 passed');
  const out = ok('list').stdout;
  assert.doesNotMatch(out, /\bt1\b/);
  assert.match(out, /\bt2\b/);
});

test('a done item keeps its evidence and status in todo list --all --json', async (t) => {
  const { ok, addFinding, item } = await bench(t);
  addFinding('alpha item');
  ok('done', 't1', '--evidence', 'ran the suite: 12 passed');
  assert.equal(item('t1').status, 'done');
  assert.equal(item('t1').evidence, 'ran the suite: 12 passed');
});

test('todo done of an unknown id is refused and names the id', async (t) => {
  const { call, refused } = await bench(t);
  refused(call('done', 't9', '--evidence', 'checked'), /t9/);
});

test('todo done without an id is refused', async (t) => {
  const { call, refused } = await bench(t);
  refused(call('done', '--evidence', 'checked'), /\bid\b|\bt\d+\b/i);
});

test('todo done on an item that is already done is refused and says it is done', async (t) => {
  const { ok, call, addFinding, refused } = await bench(t);
  addFinding('alpha item');
  ok('done', 't1', '--evidence', 'checked');
  refused(call('done', 't1', '--evidence', 'checked again'), /done/);
});

// ---- drop -----------------------------------------------------------------------------------------------------------

test('todo drop without --reason is refused with "needs --reason" and the item stays open', async (t) => {
  const { call, addFinding, item, refused } = await bench(t);
  addFinding('alpha item');
  refused(call('drop', 't1'), /needs --reason/);
  assert.equal(item('t1').status, 'open');
});

test('todo drop t1 --reason exits 0, hides t1 from todo list and keeps the reason', async (t) => {
  const { ok, addFinding, item } = await bench(t);
  addFinding('alpha item');
  ok('drop', 't1', '--reason', 'the code path no longer exists');
  assert.doesNotMatch(ok('list').stdout, /\bt1\b/);
  assert.equal(item('t1').status, 'dropped');
  assert.equal(item('t1').reason, 'the code path no longer exists');
});

test('todo drop on an item that is already dropped is refused and says it is dropped', async (t) => {
  const { ok, call, addFinding, refused } = await bench(t);
  addFinding('alpha item');
  ok('drop', 't1', '--reason', 'not needed');
  refused(call('drop', 't1', '--reason', 'still not needed'), /dropped/);
});

// ---- handoff --------------------------------------------------------------------------------------------------------

test('todo handoff without --reason is refused with "needs --reason" and the finding stays open', async (t) => {
  const { call, addFinding, item, refused } = await bench(t);
  addFinding('alpha item');
  refused(call('handoff', 't1', '--owner', 'user'), /needs --reason/);
  assert.equal(item('t1').status, 'open');
});

test('todo handoff of a task is refused with "a task cannot be handed off" and the task stays open', async (t) => {
  const { ok, call, item, refused } = await bench(t);
  ok('add', '--kind', 'task', '--title', 'a task');
  refused(call('handoff', 't1', '--owner', 'user', '--reason', 'the user must sign the vendor contract'), /a task cannot be handed off/);
  assert.equal(item('t1').status, 'open');
});

test('todo handoff of a finding exits 0 and the item is listed with the status handoff and its reason', async (t) => {
  const { ok, addFinding, item } = await bench(t);
  addFinding('alpha item');
  ok('handoff', 't1', '--owner', 'user', '--reason', 'the user must approve the production migration');
  assert.equal(item('t1').status, 'handoff');
  assert.equal(item('t1').reason, 'the user must approve the production migration');
  assert.match(ok('list').stdout, /\bt1\b/);
});

test('todo handoff on a done item is refused and says it is done', async (t) => {
  const { ok, call, addFinding, refused } = await bench(t);
  addFinding('alpha item');
  ok('done', 't1', '--evidence', 'checked');
  refused(call('handoff', 't1', '--owner', 'user', '--reason', 'the user must rotate the signing key'), /done/);
});

// ---- assess ---------------------------------------------------------------------------------------------------------

test('todo assess records an impact and a direction on an item', async (t) => {
  const { ok, addFinding, item } = await bench(t);
  addFinding('alpha item');
  ok('assess', 't1', '--impact', 'conflicts', '--direction', 'move the work to the new module');
  assert.equal(item('t1').impact, 'conflicts');
  assert.equal(item('t1').direction, 'move the work to the new module');
});

test('todo assess revises an impact recorded earlier', async (t) => {
  const { ok, addFinding, item } = await bench(t);
  addFinding('alpha item');
  ok('assess', 't1', '--impact', 'conflicts', '--direction', 'old direction');
  ok('assess', 't1', '--impact', 'extends');
  assert.equal(item('t1').impact, 'extends');
});

test('todo assess without --impact is refused with "needs --impact"', async (t) => {
  const { call, addFinding, refused } = await bench(t);
  addFinding('alpha item');
  refused(call('assess', 't1'), /needs --impact/);
});

test('todo assess --impact conflicts without --direction is refused with "needs --direction"', async (t) => {
  const { call, addFinding, refused } = await bench(t);
  addFinding('alpha item');
  refused(call('assess', 't1', '--impact', 'conflicts'), /needs --direction/);
});

test('todo assess of an unknown id is refused and names the id', async (t) => {
  const { call, refused } = await bench(t);
  refused(call('assess', 't7', '--impact', 'none'), /t7/);
});

// ---- what is stored -------------------------------------------------------------------------------------------------

test('the items live in .orchestrator-run/todo.json of the project and survive between invocations', async (t) => {
  const { project, ok, addFinding } = await bench(t);
  addFinding('alpha item');
  const stored = JSON.parse(await readFile(join(project, LEDGER, 'todo.json'), 'utf8'));
  assert.match(JSON.stringify(stored), /alpha item/);
  assert.match(ok('list').stdout, /alpha item/);
});

test('todo.json is readable by its owner only', async (t) => {
  const { project, addFinding } = await bench(t);
  addFinding('alpha item');
  const { mode } = await stat(join(project, LEDGER, 'todo.json'));
  assert.equal(mode & 0o077, 0, `mode is ${(mode & 0o777).toString(8)}`);
});

test('todo.json holds only the documented fields of each item', async (t) => {
  const { project, ok, addFinding } = await bench(t);
  addFinding('alpha item', '--severity', 'high');
  ok('add', '--kind', 'task', '--source', 'user', '--title', 'beta item', '--impact', 'conflicts', '--direction', 'a new direction');
  ok('done', 't1', '--evidence', 'ran the suite');
  const found = [];
  const walk = (value) => {
    if (Array.isArray(value)) value.forEach(walk);
    else if (value && typeof value === 'object') {
      if (typeof value.id === 'string' && /^t\d+$/.test(value.id)) found.push(value);
      else Object.values(value).forEach(walk);
    }
  };
  walk(JSON.parse(await readFile(join(project, LEDGER, 'todo.json'), 'utf8')));
  assert.equal(found.length, 2);
  for (const entry of found) for (const key of Object.keys(entry)) assert.ok(ALLOWED_KEYS.has(key), `${entry.id} stores an undocumented field ${key}`);
});

test('a todo command in a project whose ledger directory is a symlink fails and writes nothing where the link points', async (t) => {
  const { root, project, call } = await bench(t);
  const elsewhere = join(root, 'elsewhere');
  await mkdir(elsewhere);
  await symlink(elsewhere, join(project, LEDGER));
  const result = call('add', '--kind', 'task', '--title', 'x');
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /refusing to write through/, 'the refusal is the ledger link guard, not an unknown command');
  assert.deepEqual(await readdir(elsewhere), []);
});

test('parallel todo add commands each get their own id and none is lost', async (t) => {
  const { project, env, items } = await bench(t);
  const adds = Array.from({ length: 8 }, (_, index) => run(process.execPath, [UMBRELLA, 'todo', 'add', '--kind', 'finding', '--source', 'check', '--title', `parallel ${index}`, '--project', project], { env }));
  const results = await Promise.all(adds);
  const ids = results.map(({ stdout }) => stdout.match(/\bt\d+\b/)?.[0]);
  assert.equal(new Set(ids).size, 8, `ids: ${ids.join(' ')}`);
  assert.equal(items().length, 8);
});

// ---- review round 2, N1: a title that starts with `--` is given in the equals form ----------------------------------------
// `--title --foo` stays refused ("Missing value": the next token is taken for a flag); `--title=--foo` is how such a title is
// written, and the equals form works for every value flag.

test('N1: `--title=--foo` adds an item titled "--foo"', async (t) => {
  const { ok, item } = await bench(t);
  ok('add', '--kind', 'finding', '--source', 'discovery', '--title=--foo');
  assert.equal(item('t1')?.title, '--foo');
});

test('N1: the equals form works for the other value flags too (`--kind=task --title=plain`)', async (t) => {
  const { ok, item } = await bench(t);
  ok('add', '--kind=task', '--title=plain');
  assert.equal(item('t1')?.kind, 'task');
  assert.equal(item('t1')?.title, 'plain');
});

test('N1 control: `--title --foo` (separate words) is still refused rather than read as a title', async (t) => {
  const { call, refused } = await bench(t);
  refused(call('add', '--kind', 'finding', '--title', '--foo'), /missing value|--title/i);
});

// ---- review round 3 ---------------------------------------------------------------------------------------------------------
// m2: `todo add` records the session that added the item (a short opaque key, never content), so the gate can tell the sessions
//     of one project apart. A command with no session in its environment records none.
// nits: help is printed only when it is the first word; a counter file that cannot be written does not stop done/drop.
import { sessionKey } from '../lib/request-file.mjs';

const SESSION_KEYS = new Set([...ALLOWED_KEYS, 'session']);

test('m2: `todo add` with LLM_ORCHESTRATOR_SESSION set records the session key on the item, and `todo list --json` shows it', async (t) => {
  const { project, env, items } = await bench(t);
  const added = spawnSync(process.execPath, [UMBRELLA, 'todo', 'add', '--kind', 'finding', '--source', 'check', '--title', 'seen by session s1', '--project', project], { encoding: 'utf8', env: { ...env, LLM_ORCHESTRATOR_SESSION: 's1' } });
  assert.equal(added.status, 0, added.stderr);
  const [entry] = items();
  assert.equal(entry.session, sessionKey('s1'), 'the key is the short hash the ledger uses for a session, not the id');
  assert.match(entry.session, /^[0-9a-f]{12}$/);
  for (const key of Object.keys(entry)) assert.ok(SESSION_KEYS.has(key), `undocumented field ${key}`);
});

test('m2: two sessions adding to one project each record their own key', async (t) => {
  const { project, env, items } = await bench(t);
  for (const [session, title] of [['s1', 'first'], ['s2', 'second']]) {
    const result = spawnSync(process.execPath, [UMBRELLA, 'todo', 'add', '--kind', 'finding', '--source', 'check', '--title', title, '--project', project], { encoding: 'utf8', env: { ...env, LLM_ORCHESTRATOR_SESSION: session } });
    assert.equal(result.status, 0, result.stderr);
  }
  assert.deepEqual(items().map((entry) => entry.session), [sessionKey('s1'), sessionKey('s2')]);
});

test('m2: the key is the only thing added: the title appears in todo.json only, and done keeps the key', async (t) => {
  const { project, env, ok, item } = await bench(t);
  spawnSync(process.execPath, [UMBRELLA, 'todo', 'add', '--kind', 'finding', '--source', 'check', '--title', 'ZEBRA-TITLE-4711', '--project', project], { encoding: 'utf8', env: { ...env, LLM_ORCHESTRATOR_SESSION: 's1' } });
  ok('done', 't1', '--evidence', 'checked');
  assert.equal(item('t1')?.session, sessionKey('s1'), 'a change of status keeps the key');
  const walk = async (directory) => (await readdir(directory, { withFileTypes: true })).flatMap((entry) => (entry.isDirectory() ? [] : [join(directory, entry.name)]));
  for (const file of await walk(join(project, LEDGER))) {
    if (file.endsWith('todo.json')) continue;
    assert.ok(!(await readFile(file, 'utf8').catch(() => '')).includes('ZEBRA-TITLE-4711'), `${file} holds a title`);
  }
});

test('m2 control: with no session in the environment the item carries no session key (the gate falls back to the run id)', async (t) => {
  const { addFinding, items } = await bench(t);
  addFinding('added with no session');
  assert.equal('session' in items()[0], false);
});

test('nit: `todo done t1 --evidence -h` finishes t1 with the evidence "-h": it prints no usage and does not exit 0 without acting', async (t) => {
  const { addFinding, call, item } = await bench(t);
  addFinding('something to finish');
  const result = call('done', 't1', '--evidence', '-h');
  assert.doesNotMatch(result.stdout, /^Usage:/m, 'the usage is not printed for a value that reads -h');
  assert.equal(result.status, 0, result.stderr);
  assert.equal(item('t1')?.status, 'done');
  assert.equal(item('t1')?.evidence, '-h');
});

test('nit: `todo add --kind finding --title -h` adds an item titled "-h"; with the kind left out it is refused, never the usage with exit 0', async (t) => {
  const { call, refused, item } = await bench(t);
  const added = call('add', '--kind', 'finding', '--title', '-h');
  assert.doesNotMatch(added.stdout, /^Usage:/m);
  assert.equal(added.status, 0, added.stderr);
  assert.equal(item('t1')?.title, '-h');
  refused(call('add', '--title', '-h'), /kind/i);
});

test('nit control: `todo --help` (help as the first word) still prints the usage and exits 0', () => {
  const result = spawnSync(process.execPath, [UMBRELLA, 'todo', '--help'], { encoding: 'utf8' });
  assert.equal(result.status, 0);
  assert.match(result.stdout, /^Usage:/m);
});

test('nit: when todo.next is a directory, `todo done` and `todo drop` still succeed (the counter is only written when an id is given)', async (t) => {
  const { project, addFinding, ok, item } = await bench(t);
  addFinding('to finish');
  addFinding('to drop');
  await rm(join(project, LEDGER, 'todo.next'), { force: true });
  await mkdir(join(project, LEDGER, 'todo.next'));
  ok('done', 't1', '--evidence', 'checked');
  ok('drop', 't2', '--reason', 'not needed');
  assert.equal(item('t1')?.status, 'done');
  assert.equal(item('t2')?.status, 'dropped');
});
