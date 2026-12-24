// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// An exploratory upgrade is a seat like any other: route decides it (`route --explore F`, the one seat decision), so the
// brief, the ledger line and the decisions row name the frontier model and its effort, and the gate holds the start to
// that model's family. When the frontier pair seats nothing (an inventory with no tier F model) or the exploration is
// not taken (its cap is spent), the dispatch runs on its base seat and records no exploration.
//
// Everything runs through the real CLI (no --dry-run) and the real `handleHook`, on Claude Code, in a temp project whose
// ledger holds 40 tier S FEATURE/implementation dispatches over 3 earlier tasks: the learning step answers `explore`.
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { loadLearning, recordDispatch } from '../lib/budget.mjs';
import { handleHook } from '../lib/flow-gate.mjs';
import { requestPath } from '../lib/request-file.mjs';

const CLI = fileURLToPath(new URL('../bin/llm-orchestrator.mjs', import.meta.url));
const ROLE = (name) => `llm-orchestrator:${name}`;
const denied = (output) => (output?.hookSpecificOutput?.permissionDecision === 'deny' ? output.hookSpecificOutput.permissionDecisionReason : null);
const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('LLM_ORCHESTRATOR_') && !name.startsWith('CLAUDE') && name !== 'XDG_STATE_HOME'));
const quote = (word) => (/[\s"']/.test(word) ? JSON.stringify(word) : word);

const IMPLEMENT = ['--task-type', 'FEATURE', '--phase', 'implementation', '--role', ROLE('backend-fixer'), '--area', 'none', '--complexity', 'MODERATE'];

const MODERATE = (() => {
  const parts = ['Implement the following interfaces.'];
  for (let index = 0; index < 2; index += 1) parts.push(`### Interface ${index}\n\`\`\`python\ndef handler_${index}(value, strict=False):\n    ...\n\`\`\`\nIt raises ValueError when the value is invalid.`);
  let text = parts.join('\n\n');
  while (Buffer.byteLength(text) < 3000) text += '\nThe behaviour is described in prose here, with the surrounding context of the product.';
  return text;
})();

/**
 * A FEATURE run on Claude Code with the gate and the CLI in one session, a run open, and the ledger seeded so that the
 * learning step answers `explore` for FEATURE/implementation. `explorations` earlier exploration lines spend that cap.
 */
async function seeded(t, { explorations = 0 } = {}) {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'explore-seat-')));
  t.after(() => rm(base, { recursive: true, force: true }));
  const root = join(base, 'project');
  const home = join(base, 'home');
  const state = join(base, 'state');
  for (const directory of [join(root, '.git'), home, state]) await mkdir(directory, { recursive: true });
  let now = Date.now();
  const tick = () => { while (Date.now() <= now); return (now = Date.now()); };
  let calls = 0;
  const send = (hook_event_name, extra = {}) => handleHook({ payload: { hook_event_name, session_id: 's1', cwd: root, tool_use_id: `t${++calls}`, prompt_id: `p${++calls}`, ...extra }, project: root, env: { LLM_ORCHESTRATOR_STATE: state }, home, now: tick() });
  const tool = (tool_name, tool_input, extra = {}) => send('PreToolUse', { tool_name, tool_input, ...extra });
  const shell = (command) => tool('Bash', { command });
  const env = { ...cleanEnv(), HOME: home, LLM_ORCHESTRATOR_STATE: state, LLM_ORCHESTRATOR_SESSION: 's1', CLAUDE_PROJECT_DIR: root };
  const cli = (args) => spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', cwd: root, env });
  // `dispatch` from a copy of the package (its own bin/), in this session.
  const dispatchFrom = (packageRoot, args) => spawnSync(process.execPath, [join(packageRoot, 'bin', 'dispatch.mjs'), ...args, ...(args.includes('--json') ? [] : ['--explain'])], { encoding: 'utf8', cwd: root, env });
  const command = async (args) => { const run = cli(args); await shell(`llm-orchestrator ${args.map(quote).join(' ')}`); return run; };
  // The gate credits a start for the `budget spend` it saw (the dispatch's own spend runs in the CLI, outside the hook).
  const credited = async (tool_input) => { await shell('llm-orchestrator budget spend --tier S --area none'); return tool('Agent', tool_input); };
  await send('UserPromptSubmit', { prompt: MODERATE });
  await tool('Skill', { skill: 'orchestrate-core' });
  await shell('llm-orchestrator run start --type FEATURE --shards 3');
  assert.equal(cli(['run', 'start', '--type', 'FEATURE', '--shards', '3']).status, 0);
  const probe = cli(['dispatch', ...IMPLEMENT, '--harness', 'claude', '--json', '--dry-run', '--project', root]);
  assert.equal(probe.status, 0, probe.stderr);
  const signature = JSON.parse(probe.stdout).learning.signature;
  const config = loadLearning();
  for (let index = 0; index < 40; index += 1) await recordDispatch({ project: root, tier: 'S', kind: 'task', signature, task: `old-${index % 3}` }, config);
  for (let index = 0; index < explorations; index += 1) await recordDispatch({ project: root, tier: 'F', kind: 'exploration', signature: 'other', task: `explored-${index}` }, config);
  const dispatch = async (extra = []) => {
    const run = await command(['dispatch', ...IMPLEMENT, '--harness', 'claude', ...extra, '--explain', '--project', root]);
    assert.equal(run.status, 0, run.stderr);
    return run.stdout;
  };
  const ledger = async () => (await readFile(join(root, '.orchestrator-run', 'dispatches.jsonl'), 'utf8')).trim().split('\n').map((line) => JSON.parse(line));
  const decisions = async () => {
    const directory = join(root, '.orchestrator-run');
    const rows = [];
    for (const name of await readdir(directory)) {
      if (!/^decisions.*\.jsonl$/.test(name)) continue;
      rows.push(...(await readFile(join(directory, name), 'utf8')).trim().split('\n').filter(Boolean).map((line) => JSON.parse(line)));
    }
    return rows.filter((row) => row.kind === 'dispatch');
  };
  const start = (model) => credited({ subagent_type: ROLE('backend-fixer'), description: 'implementation', prompt: `Implement it. Read ${requestPath(root, 's1')} first.`, ...(model ? { model } : {}) });
  return { root, base, dispatch, dispatchFrom, ledger, decisions, start, cli, command, credited };
}

test('explore seat: a real exploratory dispatch seats the cheapest undominated seat that scores clearly higher, on every surface (header, start line, ledger, decisions)', async (t) => {
  const s = await seeded(t);
  const out = await s.dispatch();
  assert.match(out, /^learning: explore/m, `setup: the learning step explores:\n${out}`);
  const header = out.split('\n')[0];
  // The cheapest seat above the noise margin: not the top score, and not the frontier tier.
  assert.match(header, /^dispatch: X T2 — claude-opus-5-6 \(effort low\)/, header);
  assert.match(out, /start the subagent with model "opus"/, out);
  assert.doesNotMatch(out, /no seat is known for tier/, out);
  const line = (await s.ledger()).at(-1);
  assert.equal(line.kind, 'exploration');
  assert.equal(line.tier, 'X');
  assert.ok(line.model, `the ledger line names the model: ${JSON.stringify(line)}`);
  assert.ok(line.effort, `the ledger line names the effort: ${JSON.stringify(line)}`);
  const row = (await s.decisions()).at(-1);
  assert.equal(row.family, 'opus', JSON.stringify(row));
  assert.equal(row.exploration, true, JSON.stringify(row));
  assert.equal(row.tier, 'X');
  assert.ok(row.model && row.effort, JSON.stringify(row));
});

test('explore seat: the gate holds the start to the explored family: a start on sonnet or fable is refused, naming opus', async (t) => {
  const s = await seeded(t);
  // The FEATURE order first: the tdd dispatch and the test-engineer's start on the family it printed.
  const tdd = await s.command(['dispatch', '--task-type', 'FEATURE', '--phase', 'tdd', '--role', ROLE('test-engineer'), '--area', 'none', '--harness', 'claude', '--json', '--project', s.root]);
  assert.equal(tdd.status, 0, tdd.stderr);
  const family = JSON.parse(tdd.stdout).dispatch.agent_model;
  assert.equal(denied(await s.credited({ subagent_type: ROLE('test-engineer'), description: 'failing test', prompt: `Write the failing test. Read ${requestPath(s.root, 's1')} first.`, model: family })), null, 'setup: the test-engineer starts');
  const out = await s.dispatch();
  assert.match(out, /^learning: explore/m, out);
  for (const lower of ['sonnet', 'fable']) {
    const reason = denied(await s.start(lower));
    assert.ok(reason, `a start on "${lower}" must be refused`);
    assert.match(reason, /opus/, `the refusal names the printed family: ${reason}`);
  }
  assert.equal(denied(await s.start('opus')), null, 'the start on the printed family "opus" goes ahead');
});

test('explore seat: an inventory with no seat above explores nothing: the base seat runs and no exploration is recorded', async (t) => {
  const s = await seeded(t);
  const inventory = join(s.base, 'inventory.json');
  await writeFile(inventory, JSON.stringify({ harness: 'claude', models: [
    { id: 'claude-sonnet-5-5', availability: 'exposed' }, { id: 'claude-haiku-5-5', availability: 'exposed' },
  ] }));
  const out = await s.dispatch(['--inventory', inventory]);
  const header = out.split('\n')[0];
  assert.match(header, /^dispatch: S T2 — \S+/, header);
  assert.doesNotMatch(header, /no seat/, header);
  assert.doesNotMatch(out, /start the subagent with model "fable"/, out);
  assert.match(out, /note: exploration not taken: .*no undominated seat scores clearly above/, `a note says why nothing was explored:\n${out}`);
  const line = (await s.ledger()).at(-1);
  assert.notEqual(line.kind, 'exploration', JSON.stringify(line));
  assert.notEqual(line.tier, 'F', JSON.stringify(line));
  assert.ok(line.model && line.effort, JSON.stringify(line));
  const row = (await s.decisions()).at(-1);
  assert.notEqual(row.exploration, true, JSON.stringify(row));
  assert.equal(row.tier, 'S');
  assert.ok(row.family && row.model && row.effort, JSON.stringify(row));
});

test('explore seat: with the exploration cap spent the dispatch runs on its base seat and records no exploration', async (t) => {
  const s = await seeded(t, { explorations: 3 });
  const out = await s.dispatch();
  const header = out.split('\n')[0];
  assert.match(header, /^dispatch: S T2 — \S+ \(effort \w+\)/, header);
  assert.doesNotMatch(out, /^learning: explore/m, out);
  const line = (await s.ledger()).at(-1);
  assert.notEqual(line.kind, 'exploration', JSON.stringify(line));
  assert.notEqual(line.tier, 'F', JSON.stringify(line));
  assert.ok(line.model && line.effort, JSON.stringify(line));
  const row = (await s.decisions()).at(-1);
  assert.notEqual(row.exploration, true, JSON.stringify(row));
  assert.equal(row.tier, 'S');
  assert.ok(row.family && row.model && row.effort, JSON.stringify(row));
});

const PACKAGE = fileURLToPath(new URL('..', import.meta.url));
const EXPLORATION_REFUSED = 'the exploration cap is spent';
// The package entries a copy links (the version control and run state directories are left out).
const SKIPPED = new Set(['bin', '.git', 'node_modules', ['.orchestrator', 'run'].join('-')]);

/**
 * A copy of the package whose `bin/budget.mjs` refuses every `spend --kind exploration` (exit 2, as the real budget does
 * when another dispatch took the last exploration slot between `strategy decide` and the spend), the real one otherwise.
 */
function refusingExplorations(base) {
  const copy = join(base, 'package');
  mkdirSync(join(copy, 'bin'), { recursive: true });
  for (const entry of readdirSync(PACKAGE)) if (!SKIPPED.has(entry)) symlinkSync(join(PACKAGE, entry), join(copy, entry));
  for (const file of readdirSync(join(PACKAGE, 'bin'))) copyFileSync(join(PACKAGE, 'bin', file), join(copy, 'bin', file));
  writeFileSync(join(copy, 'bin', 'budget.mjs'), `import { spawnSync } from 'node:child_process';
const args = process.argv.slice(2);
if (args[0] === 'spend' && args[args.indexOf('--kind') + 1] === 'exploration') {
  process.stdout.write(JSON.stringify({ allowed: false, recorded: null, reason: ${JSON.stringify(EXPLORATION_REFUSED)} }));
  process.exit(2);
}
const real = spawnSync(process.execPath, [${JSON.stringify(join(PACKAGE, 'bin', 'budget.mjs'))}, ...args], { encoding: 'utf8', env: process.env });
process.stdout.write(real.stdout ?? '');
process.stderr.write(real.stderr ?? '');
process.exit(real.status ?? 1);
`);
  return copy;
}

/**
 * What a dispatch whose exploration was not taken says, on every surface: a normal base-tier task, with no exploratory
 * upgrade and no strategy card to write. `declined`: the cause is --decline-upgrade (its reason says "declined", and
 * no "not taken" note is printed); else a refusal (route, or the budget at spend time) with its note.
 */
async function assertNotExplored(s, text, json, label, { declined = false, harness = 'claude' } = {}) {
  const said = declined ? 'declined' : 'not taken';
  assert.match(text, /^dispatch: S T2 — \S+ \(effort \w+\)/m, `${label}: the base seat:\n${text}`);
  assert.match(text, new RegExp(`^learning: normal — the exploration was ${said}: `, 'm'), `${label}: the learning line:\n${text}`);
  assert.doesNotMatch(text, /one exploratory upgrade|start the subagent with model "fable"|extend the strategy card that covers it|^evidence: explore now:/m, `${label}:\n${text}`);
  assert.match(text, /^budget: recorded as task;/m, `${label}: the budget line:\n${text}`);
  if (declined) assert.doesNotMatch(text, /^note: exploration not taken: /m, `${label}: no refusal note:\n${text}`);
  else assert.match(text, /^note: exploration not taken: /m, `${label}: the note:\n${text}`);
  // The cause is said once: no generic frontier-refusal note beside the exploration's own.
  assert.doesNotMatch(text, /^note: frontier budget refused tier F/m, `${label}:\n${text}`);
  assert.equal(json.learning.action, 'normal', `${label}: --json learning.action`);
  assert.match(json.learning.reason, new RegExp(`^the exploration was ${said}: `), `${label}: --json learning.reason`);
  assert.equal(json.learning.budget_kind ?? null, null, `${label}: --json learning.budget_kind`);
  assert.equal(json.learning.capture, false, `${label}: --json learning.capture`);
  assert.equal(json.dispatch.tier, 'S');
  assert.equal(`${json.dispatch.tier} ${json.dispatch.thinking_level}`, json.dispatch.routed_pair);
  // The text and the JSON dispatch each wrote one ledger line and one decisions row.
  for (const line of (await s.ledger()).slice(-2)) {
    assert.equal(line.kind, 'task', `${label}: ledger kind: ${JSON.stringify(line)}`);
    assert.notEqual(line.tier, 'F', `${label}: ledger tier: ${JSON.stringify(line)}`);
    assert.ok(line.model && line.effort, `${label}: ledger seat: ${JSON.stringify(line)}`);
  }
  for (const row of (await s.decisions()).slice(-2)) {
    assert.notEqual(row.exploration, true, `${label}: decisions row: ${JSON.stringify(row)}`);
    assert.equal(row.tier, 'S');
    assert.ok(row.model && row.effort, JSON.stringify(row));
    if (harness === 'claude') assert.ok(row.family, JSON.stringify(row));
  }
}

for (const harness of ['claude', 'codex']) {
  test(`explore seat: a declined exploration (--decline-upgrade) on ${harness} runs as a normal base-tier task on every surface`, async (t) => {
    const s = await seeded(t);
    const args = [...IMPLEMENT, '--harness', harness, '--decline-upgrade', 'the routed seat is enough for this change', '--project', s.root];
    const probe = s.dispatchFrom(PACKAGE, [...IMPLEMENT, '--harness', harness, '--json', '--dry-run', '--project', s.root]);
    assert.equal(JSON.parse(probe.stdout).learning.action, 'explore', 'setup: the learning step explores');
    const text = s.dispatchFrom(PACKAGE, args);
    assert.equal(text.status, 0, text.stderr);
    const json = s.dispatchFrom(PACKAGE, [...args, '--json']);
    assert.equal(json.status, 0, json.stderr);
    await assertNotExplored(s, text.stdout, JSON.parse(json.stdout), `declined on ${harness}`, { declined: true, harness });
    // The exploration goes to the cheapest seat clearly above: tier X on both ladders.
    assert.match(text.stdout, /upgrade declined: tier S, not X/, text.stdout);
    assert.match(JSON.parse(json.stdout).learning.reason, /--decline-upgrade: the routed seat is enough/);
  });
}

test('explore seat: an exploration the budget refuses at spend time runs as a normal base-tier task on every surface, as one route refuses', async (t) => {
  const s = await seeded(t);
  const copy = refusingExplorations(s.base);
  const args = [...IMPLEMENT, '--harness', 'claude', '--project', s.root];
  const text = s.dispatchFrom(copy, args);
  assert.equal(text.status, 0, text.stderr);
  const json = s.dispatchFrom(copy, [...args, '--json']);
  assert.equal(json.status, 0, json.stderr);
  await assertNotExplored(s, text.stdout, JSON.parse(json.stdout), 'refused at spend time');
  // The cause is in the exploration's own note, once.
  assert.match(text.stdout, /^note: exploration not taken: the frontier budget refused it \(the exploration cap is spent\); it runs on its routed seat, tier S/m, text.stdout);
});

test('explore seat: an exploration route refuses (no seat above in the inventory) says the same on every surface', async (t) => {
  const s = await seeded(t);
  const inventory = join(s.base, 'inventory.json');
  await writeFile(inventory, JSON.stringify({ harness: 'claude', models: [
    { id: 'claude-sonnet-5-5', availability: 'exposed' }, { id: 'claude-haiku-5-5', availability: 'exposed' },
  ] }));
  const args = [...IMPLEMENT, '--harness', 'claude', '--inventory', inventory, '--project', s.root];
  const text = s.dispatchFrom(PACKAGE, args);
  assert.equal(text.status, 0, text.stderr);
  const json = s.dispatchFrom(PACKAGE, [...args, '--json']);
  assert.equal(json.status, 0, json.stderr);
  await assertNotExplored(s, text.stdout, JSON.parse(json.stdout), 'refused by route');
});

test('route --explore: every refusal names its reason; the frontier cap state does not refuse it', () => {
  const route = (args) => spawnSync(process.execPath, [join(PACKAGE, 'bin', 'route.mjs'), ...args], { encoding: 'utf8' });
  const base = ['--task', 'FEATURE', '--phase', 'implementation', '--role', 'backend-fixer', '--harness', 'claude'];
  const refused = [
    [[...base, '--explore', 'F', '--tier', 'S'], /--explore and --tier are not taken together/],
    [['--task', 'FEATURE', '--flow', '--explore', 'F', '--harness', 'claude'], /--explore routes one dispatch: it is not taken with --flow/],
    [[...base, '--explore', 'X'], /--explore X: an exploration is named with the frontier tier F, the highest it may take/],
    [[...base, '--explore', 'Q'], /Unknown tier: Q/],
    [['--task', 'FEATURE', '--phase', 'plan', '--role', 'advisor', '--harness', 'claude', '--explore', 'F'], /--explore: the advisor is the frontier consult itself/],
    [['--task', 'FEATURE', '--phase', 'review', '--role', 'code-reviewer', '--harness', 'claude', '--explore', 'F'], /--explore: a review seat is never an exploration/],
    [['--task', 'FEATURE', '--phase', 'implementation', '--role', 'code-reviewer', '--harness', 'claude', '--explore', 'F'], /--explore: a review seat is never an exploration/],
    [['--task', 'FEATURE', '--phase', 'tdd', '--role', 'test-engineer', '--harness', 'claude', '--explore', 'F'], /--explore: phase tdd is not an exploration phase/],
    [['--task', 'FEATURE', '--phase', 'no-such-phase', '--harness', 'claude', '--explore', 'F'], /Unknown phase/],
    [[...base, '--explore'], /Missing value for --explore/],
    [[...base, '--explore', '--json'], /Missing value for --explore/],
  ];
  for (const [args, message] of refused) {
    const run = route(args);
    // An unknown phase is a RouteRefusal (exit 3, `error_code=unknown_phase` last, tests/route-refusal-codes.test.mjs): the
    // exit status of that one case changed meaning (refused, not a bad argument); every other refusal here stays exit 1.
    assert.equal(run.status, args.includes('no-such-phase') ? 3 : 1, `${args.join(' ')}: refused`);
    assert.match(run.stderr, message, `${args.join(' ')}: ${run.stderr.split('\n')[0]}`);
  }
  for (const spent of [['--frontier-spent'], ['--frontier', '9/20']]) {
    const run = route([...base, '--explore', 'F', ...spent, '--json']);
    assert.equal(run.status, 0, run.stderr);
    const routed = JSON.parse(run.stdout);
    assert.equal(routed.pair, 'X T2');
    assert.equal(routed.explored, true);
    assert.ok(routed.seat?.model, JSON.stringify(routed.seat));
  }
});
