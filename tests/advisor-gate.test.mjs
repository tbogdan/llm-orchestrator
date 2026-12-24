// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// The advisor loop: a consult that happened owes a strategy card at close, the built-in Claude Code
// advisor is warned about, near-miss cards are listed, and a refused light FEATURE closes the light path.
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { decide, denialFor, emptySession, handleHook, LIGHT_FILE_LIMIT, normalizePayload } from '../lib/flow-gate.mjs';
import { skippableIds } from '../lib/tool-use.mjs';
import { flowPhases } from '../lib/vocabulary.mjs';
import { readDeliveries } from '../lib/card-delivery.mjs';
import { LEDGER_DIRECTORY } from '../lib/project-root.mjs';
import { addStrategy, matchStrategy, recordOutcome, relatedStrategy } from '../lib/strategy-store.mjs';

const bin = (name) => fileURLToPath(new URL(`../bin/${name}`, import.meta.url));
const T0 = Date.parse('2026-12-02T10:00:00Z');
const hook = (event, extra = {}) => normalizePayload({ hook_event_name: event, session_id: 's1', cwd: '/p', ...extra });
const tool = (tool_name, tool_input, extra = {}) => hook('PreToolUse', { tool_name, tool_input, ...extra });
const bash = (command, extra) => tool('Bash', { command }, extra);
const started = (agent_type, agent_id = 'a1', extra = {}) => hook('SubagentStart', { agent_id, ...(agent_type ? { agent_type } : {}), ...extra });
const call = (subagent_type, input = {}, extra = {}) => tool('Agent', { subagent_type, prompt: 'x', ...input }, extra);

const PROMPT = hook('UserPromptSubmit');
const SKILL = tool('Skill', { skill: 'orchestrate-core' });
const typed = (type = 'CONFIG') => bash(`llm-orchestrator run start --type ${type} --shards 1`);
const CLOSE = bash('llm-orchestrator run close');
// A dispatch the CLI accepts (CONFIG has no `plan` phase: the CLI refuses that one, and the gate credits nothing for it).
const DISPATCH = bash('llm-orchestrator dispatch --task-type CONFIG --area none --phase change --role advisor');
const ADD = bash('llm-orchestrator strategy add --task-type CONFIG --phase plan --tags a,b --title t --file c.md');
const RUN_ADVISOR = bash('llm-orchestrator strategy advisor --packet p.md --harness claude --model m --run');
const ADVISED = [DISPATCH, call('llm-orchestrator:advisor'), started('llm-orchestrator:advisor')];
const SKIP = bash('llm-orchestrator tools skip strategy --reason "no answer"');
const ANSWER = hook('PostToolUse', { tool_name: 'AskUserQuestion', tool_input: { questions: [{ question: 'q' }] }, tool_response: { answers: { q: 'yes' } } });

const SKIPS = new Set(skippableIds().filter((id) => !['review', 'delegation', 'strategy'].includes(id)));

function play(events, flags = {}) {
  let session = emptySession('s1');
  const outputs = [];
  const history = [];
  let now = T0;
  for (const event of events) {
    const result = decide(session, { ...event, skips: SKIPS, ...flags }, (now += 1000));
    session = result.session;
    outputs.push(result.output);
    history.push(...result.history);
  }
  return { session, outputs, history };
}
const label = (output) => (output ? (output.kind === 'deny' ? `deny:${output.why}` : output.kind) : null);
const last = (events, flags) => label(play(events, flags).outputs.at(-1));
const run = (...events) => [PROMPT, SKILL, typed(), ...events];
const REFUSED = 'deny:close_incomplete';

test('a consulted typed run is refused at every close until the card is added', () => {
  for (const type of ['CONFIG', 'INVESTIGATION', 'FEATURE']) {
    const { outputs, history } = play([PROMPT, SKILL, typed(type), ...ADVISED, CLOSE, CLOSE]);
    assert.deepEqual(outputs.slice(-2).map(label), [REFUSED, REFUSED], type);
    assert.deepEqual(history, [], type);
    const reason = denialFor('cli', 'close_incomplete', outputs.at(-1));
    // The card's command names the run's type and the phases of its flow (audit G1).
    const phases = `--phase <${flowPhases(type).map((entry) => entry.phase).join('|')}>`;
    for (const needle of [`cli strategy add --task-type ${type} ${phases}`, `cli strategy explored --task-type ${type} ${phases} --result same`, 'cli tools skip strategy', 'returned nothing']) assert.ok(reason.includes(needle), `${needle}: ${reason}`);
  }
  assert.equal(last(run(...ADVISED, ADD, CLOSE)), null);
  assert.equal(last(run(...ADVISED, bash('llm-orchestrator strategy add --task-type CONFIG --phase plan --tags a,b --title t --file c.md && llm-orchestrator run close'))), null);
  // A second consult after the card owes another.
  assert.equal(last(run(...ADVISED, ADD, started('advisor', 'a2'), CLOSE)), REFUSED);
});

test('a request alone is no consult; a frontier subagent counts once it started', () => {
  assert.equal(last(run(DISPATCH, call('llm-orchestrator:advisor'), CLOSE)), null);
  const frontier = call('llm-orchestrator:explore', { model: 'fable' });
  assert.equal(last(run(DISPATCH, frontier, CLOSE)), null);
  assert.equal(last(run(DISPATCH, frontier, started('llm-orchestrator:general'), CLOSE)), null);
  assert.equal(last(run(DISPATCH, frontier, started('llm-orchestrator:explore'), CLOSE)), REFUSED);
  assert.equal(last(run(DISPATCH, call('llm-orchestrator:explore'), started('llm-orchestrator:explore'), CLOSE)), null);
});

test('OpenCode and Kilo report a child by id alone: the call that named the advisor is matched', () => {
  const extra = { harness: 'opencode' };
  const events = [DISPATCH, tool('task', { subagent_type: 'llm-orchestrator-advisor', prompt: 'x' }, extra), started(null, 'c1', extra)];
  assert.equal(last(run(...events, CLOSE)), REFUSED);
});

test('replacing the run and compound commands are refused the same way', () => {
  assert.equal(last(run(...ADVISED, typed())), REFUSED);
  assert.equal(last(run(...ADVISED, bash('llm-orchestrator run start --trivial "x"'))), REFUSED);
  assert.equal(last(run(...ADVISED, bash('llm-orchestrator run close; llm-orchestrator run start --type CONFIG'))), REFUSED);
  assert.equal(last(run(bash('llm-orchestrator strategy advisor --packet p --harness claude --run && llm-orchestrator run close'))), REFUSED);
  assert.equal(last([PROMPT, SKILL, bash('llm-orchestrator run start --type CONFIG && llm-orchestrator strategy advisor --packet p --harness claude --run && llm-orchestrator run close')]), REFUSED);
});

test('strategy advisor --run counts only with a success record written after it was asked', () => {
  const events = run(RUN_ADVISOR, CLOSE);
  assert.equal(last(events), null, 'a failed consult asks for no card');
  assert.equal(last(events, { records: [{ kind: 'consult', at: T0 }] }), null, 'an older record is another consult');
  assert.equal(last(events, { records: [{ kind: 'consult', at: T0 + 4500 }] }), REFUSED);
  assert.equal(last(run(RUN_ADVISOR, ADD, CLOSE), { records: [{ kind: 'consult', at: T0 + 4500 }] }), null);
});

test('a strategy add the CLI rejected leaves the card owed', () => {
  const events = run(...ADVISED, ADD, CLOSE);
  const at = T0 + 7500;
  assert.equal(last(events, { records: [{ kind: 'card_failed', at }] }), REFUSED);
  assert.equal(last(events, { records: [{ kind: 'card_failed', at }, { kind: 'card', at: at + 1 }] }), null);
});

test('the waiver needs an answered question; NO_ENFORCE needs nothing', () => {
  assert.equal(last(run(...ADVISED, SKIP)), 'deny:skip_needs_user');
  const waived = play(run(...ADVISED, ANSWER, SKIP, CLOSE));
  assert.equal(waived.outputs.at(-1)?.kind === 'deny', false);
  assert.deepEqual(waived.history.at(-1).closed_without, ['strategy.capture']);
  // A stored skip silences nothing.
  assert.equal(last(run(...ADVISED, CLOSE), { skips: new Set([...SKIPS, 'strategy']) }), REFUSED);
  const off = play(run(...ADVISED, CLOSE), { noEnforce: true });
  assert.equal(off.history.length, 1);
  assert.deepEqual(off.history[0].closed_without, ['strategy.capture']);
  assert.ok(skippableIds().includes('strategy'));
});

test('light and trivial runs owe no card', () => {
  assert.equal(last([PROMPT, bash('llm-orchestrator run start --light --type BUG_FIX'), RUN_ADVISOR, CLOSE], { records: [{ kind: 'consult', at: T0 + 3500 }] }), null);
});

test('strategy.mjs records a consult only when it answered, and each card add', async () => {
  const root = await mkdtemp(join(tmpdir(), 'advisor-'));
  const project = join(root, 'p');
  const path = join(root, 'path');
  await mkdir(join(project, '.git'), { recursive: true });
  await mkdir(path);
  await writeFile(join(project, 'packet.md'), 'decide x\n');
  const fake = async (body) => { await writeFile(join(path, 'claude'), `#!/bin/sh\ncat >/dev/null\n${body}\n`); await chmod(join(path, 'claude'), 0o755); };
  const strategy = (...args) => spawnSync(process.execPath, [bin('strategy.mjs'), ...args, '--project', project, '--state-root', join(root, 'state')], { encoding: 'utf8', input: '', env: { ...process.env, PATH: `${path}${delimiter}${process.env.PATH}` } });
  const consult = () => strategy('advisor', '--packet', join(project, 'packet.md'), '--harness', 'claude', '--model', 'm', '--tier', 'X', '--run');
  const kinds = async () => (await readFile(join(project, '.orchestrator-run', 'consults.jsonl'), 'utf8').catch(() => '')).split('\n').filter(Boolean).map((line) => JSON.parse(line).kind);
  await fake('exit 1');
  assert.notEqual(consult().status, 0);
  await fake('exit 0');
  assert.equal(consult().status, 0);
  assert.deepEqual(await kinds(), ['consult_failed', 'consult_failed'], 'a failed or empty answer is no consult: it is recorded as a failure, which lifts the hold on subagents that write');
  await fake('echo "## When"');
  assert.equal(consult().status, 0);
  assert.deepEqual(await kinds(), ['consult_failed', 'consult_failed', 'consult']);
  const add = (body) => { return writeFile(join(project, 'card.md'), body).then(() => strategy('add', '--task-type', 'CONFIG', '--phase', 'plan', '--tags', 'node,hooks', '--new-tags', '--title', 't', '--file', join(project, 'card.md'))); };
  assert.notEqual((await add('nothing\n')).status, 0);
  const good = await add('## When\n- cue\n## Steps\n- do\n## Traps\n- trap\n## Verify\n- check\n');
  assert.equal(good.status, 0, good.stderr);
  assert.deepEqual(await kinds(), ['consult_failed', 'consult_failed', 'consult', 'card_failed', 'card']);
});

test('the gate reads the consult record of the project', async () => {
  const project = await mkdtemp(join(tmpdir(), 'advisor-gate-'));
  await mkdir(join(project, '.git'));
  const home = await mkdtemp(join(tmpdir(), 'advisor-home-'));
  let now = T0;
  const send = (hook_event_name, extra) => handleHook({ payload: { hook_event_name, session_id: 's1', cwd: project, ...extra }, project, env: {}, home, now: (now += 1000) });
  const pre = (tool_name, tool_input) => send('PreToolUse', { tool_name, tool_input });
  const sh = (command) => pre('Bash', { command });
  await send('UserPromptSubmit', {});
  await pre('Skill', { skill: 'orchestrate-core' });
  await sh('llm-orchestrator run start --type CONFIG --shards 1');
  await sh('llm-orchestrator strategy advisor --packet p --harness claude --run');
  await writeFile(join(project, '.orchestrator-run', 'consults.jsonl'), `${JSON.stringify({ kind: 'consult', at: now + 1 })}\n`);
  const closed = await sh('llm-orchestrator run close');
  assert.equal(closed?.hookSpecificOutput?.permissionDecision, 'deny');
  assert.match(closed.hookSpecificOutput.permissionDecisionReason, /strategy add/);
});

test('a strategy add refused while parsing its arguments still records card_failed', async () => {
  const project = await mkdtemp(join(tmpdir(), 'advisor-parse-'));
  await mkdir(join(project, '.git'));
  const home = await mkdtemp(join(tmpdir(), 'advisor-home-'));
  const send = (hook_event_name, extra) => handleHook({ payload: { hook_event_name, session_id: 's1', cwd: project, ...extra }, project, env: {}, home, now: Date.now() });
  const pre = (tool_name, tool_input) => send('PreToolUse', { tool_name, tool_input });
  const sh = (command) => pre('Bash', { command });
  const ledger = join(project, '.orchestrator-run', 'consults.jsonl');
  const kinds = async () => (await readFile(ledger, 'utf8')).split('\n').filter(Boolean).map((line) => JSON.parse(line).kind);
  const cli = (args, env = {}) => spawnSync(process.execPath, [bin('strategy.mjs'), ...args], { cwd: home, encoding: 'utf8', env: { ...process.env, HOME: home, CLAUDE_PROJECT_DIR: '', ...env } });
  await send('UserPromptSubmit', {});
  await pre('Skill', { skill: 'orchestrate-core' });
  await sh('llm-orchestrator run start --type CONFIG --shards 1');
  await sh('llm-orchestrator strategy advisor --packet p --harness claude --run');
  await writeFile(ledger, `${JSON.stringify({ kind: 'consult', at: Date.now() })}\n`);
  await sh('llm-orchestrator strategy add --tag a,b');
  const added = cli(['add', '--tag', 'a,b', '--project', project]);
  assert.match(added.stderr, /Unknown option --tag/);
  assert.equal(added.status, 1);
  assert.deepEqual(await kinds(), ['consult', 'card_failed']);
  const closed = await sh('llm-orchestrator run close');
  assert.equal(closed?.hookSpecificOutput?.permissionDecision, 'deny');
  assert.match(closed.hookSpecificOutput.permissionDecisionReason, /strategy add/);
  // A missing value, with the project from the environment.
  assert.equal(cli(['add', '--title'], { CLAUDE_PROJECT_DIR: project }).status, 1);
  assert.notEqual(cli(['list', '--tag'], { CLAUDE_PROJECT_DIR: project }).status, 0);
  assert.deepEqual(await kinds(), ['consult', 'card_failed', 'card_failed']);
});

test('asking strategy add for help is no capture', () => {
  for (const flag of ['--help', '-h']) {
    const help = bash(`llm-orchestrator strategy add ${flag}`);
    assert.equal(last(run(...ADVISED, help, CLOSE)), REFUSED, flag);
  }
});

test('the built-in advisor is warned about once, only when configured and not disabled', async () => {
  const project = await mkdtemp(join(tmpdir(), 'builtin-'));
  await mkdir(join(project, '.git'));
  const home = await mkdtemp(join(tmpdir(), 'builtin-home-'));
  await mkdir(join(home, '.claude'));
  const settings = (value) => writeFile(join(home, '.claude', 'settings.json'), JSON.stringify(value));
  let count = 0;
  const start = async (env = {}, extra = {}) => (await handleHook({ payload: { hook_event_name: 'SessionStart', session_id: `s${count += 1}`, cwd: project, ...extra }, project, env, home }))?.hookSpecificOutput?.additionalContext ?? '';
  await settings({});
  assert.doesNotMatch(await start(), /CLAUDE_CODE_DISABLE_ADVISOR_TOOL/);
  await settings({ advisorModel: 'opus' });
  const said = await start();
  for (const needle of ['"env": { "CLAUDE_CODE_DISABLE_ADVISOR_TOOL": "1" }', '~/.claude/settings.json', 'not counted, budgeted or captured']) assert.ok(said.includes(needle), said);
  assert.doesNotMatch(await start({ CLAUDE_CODE_DISABLE_ADVISOR_TOOL: '1' }), /DISABLE_ADVISOR/);
  assert.doesNotMatch(await start({}, { harness: 'codex' }), /DISABLE_ADVISOR/);

  const env = { ...process.env, HOME: home };
  delete env.CLAUDE_CODE_DISABLE_ADVISOR_TOOL;
  delete env.CLAUDE_CONFIG_DIR;
  const doctor = (extra = {}) => JSON.parse(spawnSync(process.execPath, [bin('doctor.mjs'), '--project', project, '--harness', 'claude', '--home', home], { encoding: 'utf8', env: { ...env, ...extra } }).stdout).flow.notes.join('\n');
  assert.match(doctor(), /CLAUDE_CODE_DISABLE_ADVISOR_TOOL/);
  assert.doesNotMatch(doctor({ CLAUDE_CODE_DISABLE_ADVISOR_TOOL: '1' }), /DISABLE_ADVISOR/);
  assert.equal(await readFile(join(home, '.claude', 'settings.json'), 'utf8'), JSON.stringify({ advisorModel: 'opus' }), 'nothing is written');
});

test('dispatch lists a card of another phase as related, without injecting it', async () => {
  const root = await mkdtemp(join(tmpdir(), 'related-'));
  const project = join(root, 'p');
  await mkdir(join(project, '.git'), { recursive: true });
  await writeFile(join(root, 'card.md'), '## When\n- cue\n## Steps\n- do\n## Traps\n- trap\n## Verify\n- check\n');
  const env = { ...process.env, LLM_ORCHESTRATOR_STATE: join(root, 'state'), HOME: root };
  const cli = (name, args) => spawnSync(process.execPath, [bin(name), ...args, '--project', project], { encoding: 'utf8', env });
  const added = cli('strategy.mjs', ['add', '--task-type', 'CONFIG', '--phase', 'review', '--area', 'api-crud', '--tags', 'node,hooks', '--new-tags', '--title', 'Hook wiring', '--file', join(root, 'card.md')]);
  const { id, scope } = JSON.parse(added.stdout);
  const decided = (...args) => JSON.parse(cli('strategy.mjs', ['decide', '--task-type', 'CONFIG', '--phase', 'change', ...args, '--json']).stdout);
  const near = decided('--area', 'api-crud', '--tags', 'node,hooks');
  assert.deepEqual([near.related, near.strategy], [{ id, scope, title: 'Hook wiring' }, null]);
  assert.equal(decided('--area', 'api-crud', '--tags', 'node,css').related, null);
  assert.equal(decided('--tags', 'node,hooks').related, null);
  const brief = cli('dispatch.mjs', ['--task-type', 'CONFIG', '--phase', 'change', '--area', 'api-crud', '--tags', 'node,hooks', '--role', 'backend-fixer', '--harness', 'claude', '--dry-run', '--explain']);
  assert.match(brief.stdout, new RegExp(`related: ${id} "Hook wiring"`), brief.stderr);
  assert.doesNotMatch(brief.stdout, /- cue/);
});

const light = (type, extra) => bash(`llm-orchestrator run start --light --type ${type}`, extra);

test('after a refused light FEATURE every light start waits for the next user prompt', () => {
  for (const extra of [{}, { harness: 'codex' }]) {
    for (const type of ['REFACTOR', 'BUG_FIX', 'CONFIG']) {
      assert.equal(last([PROMPT, light('FEATURE', extra), light(type, extra)]), 'deny:light_feature', type);
    }
  }
  assert.equal(last([PROMPT, bash('llm-orchestrator run start --light --type feature || llm-orchestrator run start --light --type REFACTOR')]), 'deny:light_feature');
  const generated = hook('UserPromptSubmit', { prompt: '<task-notification>done</task-notification>' });
  assert.equal(last([PROMPT, light('FEATURE'), generated, light('REFACTOR')]), 'deny:light_feature');
  assert.equal(last([PROMPT, light('FEATURE'), PROMPT, light('REFACTOR')]), null);
  assert.equal(last([PROMPT, light('FEATURE'), SKILL, typed('REFACTOR')]), null);
  assert.equal(last([PROMPT, light('FEATURE', { harness: 'opencode' }), light('REFACTOR', { harness: 'opencode' })]), null);
  assert.ok(denialFor('cli', 'light_feature').includes('cli run start --type <TYPE>'));
});

test('a light BUG_FIX or REFACTOR run that grows past its limits already requires a typed run', () => {
  const edit = (index) => tool('Edit', { file_path: `/p/src/f${index}.mjs`, old_string: 'a', new_string: 'b' });
  for (const type of ['BUG_FIX', 'REFACTOR']) {
    const grown = Array.from({ length: LIGHT_FILE_LIMIT + 1 }, (_, index) => edit(index));
    assert.equal(last([PROMPT, light(type), ...grown]), 'deny:light_grew', type);
    assert.equal(last([PROMPT, light(type), ...grown, CLOSE, bash('npm test'), edit(0)]), 'deny:light_edit', type);
    assert.equal(last([PROMPT, light(type), ...grown, CLOSE, light(type)]), 'deny:light_escalated', type);
  }
});

test('a light run that sounds finished at Stop is still asked to close', () => {
  const stop = hook('Stop', { last_assistant_message: 'All done.' });
  const output = play([PROMPT, light('REFACTOR'), bash('npm test'), stop]).outputs.at(-1);
  assert.deepEqual([output.kind, output.light], ['close', true]);
});

const EXPLORE = [bash('llm-orchestrator dispatch --task-type CONFIG --area none --phase change'), call('llm-orchestrator:explore', { model: 'fable' }), started('llm-orchestrator:explore', 'e1')];
const explored = (result) => bash(`llm-orchestrator strategy explored --task-type CONFIG --phase plan --area api-crud --result ${result}`);

test('explored same settles an exploratory consult, never an advisor consult', () => {
  assert.equal(last(run(...EXPLORE, explored('same'), CLOSE)), null);
  assert.equal(last(run(...EXPLORE, bash('llm-orchestrator strategy explored --task-type CONFIG --phase plan --result same && llm-orchestrator run close'))), null);
  assert.equal(last(run(...EXPLORE, explored('different'), CLOSE)), REFUSED);
  assert.equal(last(run(...ADVISED, explored('same'), CLOSE)), REFUSED);
  assert.equal(last(run(...ADVISED, ...EXPLORE, explored('same'), CLOSE)), REFUSED);
  assert.equal(last(run(...ADVISED, bash('llm-orchestrator strategy explored --task-type CONFIG --phase plan --result same && llm-orchestrator run close'))), REFUSED);
  assert.equal(last(run(RUN_ADVISOR, explored('same'), CLOSE), { records: [{ kind: 'consult', at: T0 + 4500 }] }), REFUSED);
  // A second consult after the settled one owes again.
  assert.equal(last(run(...EXPLORE, explored('same'), started('advisor', 'a2'), CLOSE)), REFUSED);
});

test('an explored command the CLI rejected leaves the card owed', () => {
  const events = run(...EXPLORE, explored('same'), CLOSE);
  const at = T0 + 7500;
  assert.equal(last(events, { records: [{ kind: 'explored_failed', at }] }), REFUSED);
  assert.equal(last(events, { records: [{ kind: 'explored_failed', at }, { kind: 'explored', at: at + 1 }] }), null);
});

test('the gate reads what strategy explored recorded in the project', async () => {
  const project = await mkdtemp(join(tmpdir(), 'advisor-explored-'));
  await mkdir(join(project, '.git'));
  const home = await mkdtemp(join(tmpdir(), 'advisor-home-'));
  const send = (hook_event_name, extra) => handleHook({ payload: { hook_event_name, session_id: 's1', cwd: project, ...extra }, project, env: {}, home, now: Date.now() });
  const pre = (tool_name, tool_input) => send('PreToolUse', { tool_name, tool_input });
  const sh = (command) => pre('Bash', { command });
  const ledger = join(project, '.orchestrator-run', 'consults.jsonl');
  const kinds = async () => (await readFile(ledger, 'utf8').catch(() => '')).split('\n').filter(Boolean).map((line) => JSON.parse(line).kind);
  const cli = (...args) => spawnSync(process.execPath, [bin('strategy.mjs'), 'explored', ...args, '--project', project, '--state-root', join(home, 'state')], { cwd: home, encoding: 'utf8', env: { ...process.env, HOME: home } });
  const command = 'llm-orchestrator strategy explored --task-type FEATURE --phase implementation --area api-crud --result same';
  await send('UserPromptSubmit', {});
  await pre('Skill', { skill: 'orchestrate-core' });
  await sh('llm-orchestrator run start --type CONFIG --shards 1');
  await sh('llm-orchestrator dispatch --task-type CONFIG --area none --phase change');
  await pre('Agent', { subagent_type: 'llm-orchestrator:explore', model: 'fable', prompt: 'x' });
  await send('SubagentStart', { agent_id: 'e1', agent_type: 'llm-orchestrator:explore' });
  await sh(command);
  assert.notEqual(cli('--result', 'same').status, 0);
  assert.deepEqual(await kinds(), ['explored_failed']);
  assert.equal((await sh('llm-orchestrator run close'))?.hookSpecificOutput?.permissionDecision, 'deny');
  await sh(command);
  const ok = cli('--task-type', 'FEATURE', '--phase', 'implementation', '--area', 'api-crud', '--result', 'same');
  assert.equal(ok.status, 0, ok.stderr);
  assert.deepEqual(await kinds(), ['explored_failed', 'explored']);
  assert.notEqual((await sh('llm-orchestrator run close'))?.hookSpecificOutput?.permissionDecision, 'deny');
});

test('the review refusal and the review brief say a script run needs a new reviewer', () => {
  const note = /script run after the review requires a new reviewer.*node --test.*npm test/;
  assert.match(denialFor('cli', 'close_incomplete', { missing: [], review: 'FEATURE' }), note);
  const brief = (phase, role = 'code-reviewer') => spawnSync(process.execPath, [bin('dispatch.mjs'), '--task-type', 'FEATURE', '--phase', phase, '--role', role, '--harness', 'claude', '--dry-run', '--explain'], { encoding: 'utf8' });
  const review = brief('review');
  assert.equal(review.status, 0, review.stderr);
  assert.match(review.stdout, note);
  // A reviewing shard (`reviewingShard`) is any reviewing phase or a reviewer role on any phase: a plan shard of the
  // orchestrator reviews nothing, a code-reviewer on the plan phase does.
  const plan = brief('plan', 'orchestrator');
  assert.equal(plan.status, 0, plan.stderr);
  assert.doesNotMatch(plan.stdout, note);
  assert.match(brief('plan').stdout, note);
});

test('a rejected add keeps the advisor marker, and an incomplete explored settles nothing', () => {
  const settle = bash('llm-orchestrator strategy explored --task-type CONFIG --phase plan --result same && llm-orchestrator run close');
  const at = T0 + 7500;
  assert.equal(last(run(...ADVISED, ADD, settle), { records: [{ kind: 'card_failed', at }] }), REFUSED);
  assert.equal(last(run(...ADVISED, ADD, explored('same'), CLOSE), { records: [{ kind: 'card_failed', at }] }), REFUSED);
  for (const flags of ['--phase plan --result same', '--task-type CONFIG --result same', '--task-type CONFIG --phase plan same']) {
    assert.equal(last(run(...EXPLORE, bash(`llm-orchestrator strategy explored ${flags} && llm-orchestrator run close`))), REFUSED, flags);
  }
});

test('explored same settles an exploratory debt that a rejected add had set aside', () => {
  const events = run(...EXPLORE, ADD, explored('same'), CLOSE);
  const failed = { kind: 'card_failed', at: T0 + 7500 };
  assert.equal(last(events, { records: [failed] }), null);
  assert.equal(last(events, { records: [failed, { kind: 'explored', at: T0 + 8500 }] }), null);
  assert.equal(last(events, { records: [failed, { kind: 'explored_failed', at: T0 + 8500 }] }), REFUSED);
  assert.equal(last(run(...EXPLORE, ADD, explored('different'), CLOSE), { records: [failed] }), REFUSED);
});

const CARD = '## When\n- cue\n## Steps\n- do\n## Traps\n- trap\n## Verify\n- check\n';
const FEEDS = [
  ['FEATURE', 'plan', ['tdd', 'implementation', 'mechanical'], ['review', 're_review']],
  ['BUG_FIX', 'hypothesis', ['fix', 'regression_test'], ['reproduce', 'review']],
  ['REFACTOR', 'analysis', ['mechanical_steps'], ['verification', 'review']],
  ['INCIDENT', 'synthesis', ['fix'], ['evidence', 'verify', 'review']],
];

test('a decision-phase card is matched in the execution phases it feeds, and nowhere else', async () => {
  const stateRoot = await mkdtemp(join(tmpdir(), 'feeds-'));
  const project = join(stateRoot, 'p');
  const at = { stateRoot, project };
  const add = (task_type, phase, extra = {}) => addStrategy({ ...at, signature: { task_type, phase, area: 'api-crud', tags: 'node,hooks', ...extra }, title: `${task_type} ${phase}`, body: CARD });
  const find = (task_type, phase, extra = {}) => matchStrategy({ ...at, signature: { task_type, phase, area: 'api-crud', tags: 'node,hooks', ...extra } });
  for (const [type, from, fed, never] of FEEDS) {
    const { id } = await add(type, from);
    for (const phase of fed) {
      const match = await find(type, phase);
      assert.deepEqual([match?.id, match?.from_phase], [id, from], `${type} ${phase}`);
      assert.equal(await relatedStrategy({ ...at, signature: { task_type: type, phase, area: 'api-crud', tags: 'node,hooks' }, exclude: id }), null);
    }
    for (const phase of never) assert.equal(await find(type, phase), null, `${type} ${phase}`);
    assert.equal((await find(type, from)).from_phase, undefined);
  }
  assert.equal(await find('FEATURE', 'tdd', { tags: 'node,css' }), null, 'one shared tag');
  assert.equal(await find('FEATURE', 'tdd', { area: 'payments' }), null, 'another area');
  assert.equal(await find('FEATURE', 'tdd', { area: undefined }), null, 'no area named');

  const exact = await add('FEATURE', 'tdd', { tags: 'node,css' });
  assert.equal((await find('FEATURE', 'tdd', { tags: 'node,hooks,css' })).id, exact.id, 'the exact phase wins');
  const { id } = await find('BUG_FIX', 'fix');
  await recordOutcome({ ...at, id, result: 'fail' });
  await recordOutcome({ ...at, id, result: 'fail' });
  assert.equal(await find('BUG_FIX', 'fix'), null, 'a retired card');
});

test('decide and dispatch inject a decision-phase card, say where it comes from and require its delivery', async () => {
  const root = await mkdtemp(join(tmpdir(), 'fed-'));
  const project = join(root, 'p');
  await mkdir(join(project, '.git'), { recursive: true });
  await mkdir(join(project, LEDGER_DIRECTORY), { recursive: true });
  const stateRoot = join(root, 'state');
  const { id } = await addStrategy({ stateRoot, project, signature: { task_type: 'FEATURE', phase: 'plan', area: 'api-crud', tags: 'node,hooks' }, title: 'The decision', body: CARD });
  const env = { ...process.env, LLM_ORCHESTRATOR_STATE: stateRoot, HOME: root };
  const cli = (name, args) => spawnSync(process.execPath, [bin(name), ...args, '--task-type', 'FEATURE', '--area', 'api-crud', '--tags', 'node,hooks', '--project', project], { encoding: 'utf8', env });
  const decided = JSON.parse(cli('strategy.mjs', ['decide', '--phase', 'implementation', '--complexity', 'CRITICAL', '--novel', '--json']).stdout);
  assert.deepEqual([decided.learning.action, decided.strategy?.id, decided.related], ['inject', id, null]);
  assert.match(decided.learning.reason, /from the plan phase/);
  assert.deepEqual((await readDeliveries(project)).map((entry) => [entry.kind, entry.id]), [['required', id]]);
  const brief = cli('dispatch.mjs', ['--phase', 'tdd', '--role', 'test-engineer', '--harness', 'claude', '--dry-run', '--explain']);
  assert.match(brief.stdout, /from the plan phase/, brief.stderr);
  assert.match(brief.stdout, new RegExp(`--- strategy card ${id} ---`));
  assert.doesNotMatch(brief.stdout, /related:/);
  const review = cli('dispatch.mjs', ['--phase', 'review', '--role', 'code-reviewer', '--harness', 'claude', '--dry-run', '--explain']);
  assert.match(review.stdout, new RegExp(`related: ${id} `), review.stderr);
  assert.doesNotMatch(review.stdout, /- cue/);
});

test('a frontier reviewer demanded by a review floor is no consult and owes no card', () => {
  const routed = bash('llm-orchestrator dispatch --task-type FEATURE --phase review --role code-reviewer --area major-architecture');
  for (const role of ['llm-orchestrator:code-reviewer', 'llm-orchestrator:adversarial-skeptic']) {
    const review = [routed, call(role, { model: 'fable' })];
    assert.equal(last(run(...review, started(role), CLOSE)), null, role);
    assert.equal(last(run(...review, started(null), CLOSE)), null, `${role}, start reported without a type`);
  }
  // Codex may name the role only on the routed record.
  const unnamed = { ...call(undefined, { model: 'gpt-6-astra' }), codex: true, namesRole: false };
  assert.equal(last(run(routed, unnamed, started(null), CLOSE)), null, 'codex, role from the routed record');
  // It pays no debt either.
  assert.equal(last(run(...ADVISED, routed, call('llm-orchestrator:code-reviewer', { model: 'fable' }), started('llm-orchestrator:code-reviewer', 'r1'), CLOSE)), REFUSED);
});
