// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
import './state-preload.mjs';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { adherenceSummary, decide, dispatchFollowupFor, dispatchNudgeFor, emptySession, handleHook, normalizePayload, parseRoutingCalls, routingDenialFor, routingNudgeFor } from '../lib/flow-gate.mjs';
import { addSkip, projectToolBrief, projectTools, readSkips, removeSkip, requiredToolUse, skippableIds, toolUseFacts, toolUseNudgeFor, toolUseRules } from '../lib/tool-use.mjs';

const run = promisify(execFile);
const CLI = fileURLToPath(new URL('../bin/llm-orchestrator.mjs', import.meta.url));
const json = (path) => JSON.parse(readFileSync(new URL(`../${path}`, import.meta.url), 'utf8'));

const T0 = Date.parse('2026-12-01T10:00:00Z');
const tool = (tool_name, tool_input = {}) => normalizePayload({ hook_event_name: 'PreToolUse', session_id: 's1', tool_name, tool_input });
const bash = (command) => tool('Bash', { command });
// These tests are about reminders on the main thread's own edits. Kilo is review-only; on Claude Code
// a code run refuses them (tests/enforced-flow.test.mjs).
const edit = (file_path) => normalizePayload({ hook_event_name: 'PreToolUse', session_id: 's1', harness: 'kilo', tool_name: 'Edit', tool_input: { file_path, old_string: 'a', new_string: 'b' } });
const start = (type = 'FEATURE') => bash(`llm-orchestrator run start --type ${type} --shards 1`);
const close = () => bash('llm-orchestrator run close');
const work = (n) => Array.from({ length: n }, (_, index) => bash(`make step-${index}`));

function play(events, skips) {
  let session = { ...emptySession('s1'), entrypoint_seen: true };
  const reminders = [];
  const denials = [];
  const history = [];
  let now = T0;
  for (const event of events) {
    const result = decide(session, { ...event, skips }, (now += 1000));
    session = result.session;
    if (result.output?.kind === 'tool_use') reminders.push(...(result.output.rules ?? [result.output.rule]));
    denials.push(result.output?.kind === 'deny' ? (result.output.rule ?? result.output.why) : null);
    history.push(...result.history);
  }
  return { session, reminders, denials, history };
}

test('every rule names a capability, a registered tool, a level and at least one trigger', () => {
  const capabilities = new Set(json('registries/capabilities.json').capabilities.map((entry) => entry.id));
  const tools = new Set(json('registries/preferred-tools.json').tools.map((entry) => entry.id));
  const rules = json('registries/tool-use.json').rules;
  assert.equal(new Set(rules.map((rule) => rule.id)).size, rules.length, 'one rule per capability');
  for (const rule of rules) {
    assert.ok(capabilities.has(rule.id), `${rule.id} is not a capability`);
    assert.ok(tools.has(rule.tool), `${rule.tool} is not in preferred-tools.json`);
    assert.ok(['mandatory', 'recommended'].includes(rule.level), rule.id);
    assert.ok(rule.triggers.length > 0 && rule.why && rule.use, rule.id);
    assert.doesNotThrow(() => new RegExp(rule.satisfied_by), rule.id);
  }
  assert.ok(skippableIds().includes('sequentialthinking'), 'a tool alias can be skipped too');
});

test('tool names satisfy their rule on every harness spelling, and a shell command never does', () => {
  const satisfied = (toolName, skill) => toolUseFacts({ toolName, skill }).satisfies;
  assert.deepEqual(satisfied('mcp__plugin_mempalace_mempalace__mempalace_search'), ['memory.recall']);
  assert.deepEqual(satisfied('mempalace_mempalace_add_drawer'), ['memory.checkpoint']);
  assert.deepEqual(satisfied('mcp__sequentialthinking__sequentialthinking'), ['reasoning.checkpoints']);
  assert.deepEqual(satisfied('mcp__sequential-thinking__sequentialthinking'), ['reasoning.checkpoints']);
  assert.deepEqual(satisfied('mcp__exa__web_search_exa'), ['research.retrieve']);
  assert.deepEqual(satisfied('mcp__context7__get-library-docs'), ['docs.current']);
  assert.deepEqual(satisfied('mcp__serena__find_symbol'), ['code.semantic_edit']);
  assert.deepEqual(satisfied('serena_find_referencing_symbols'), ['code.semantic_edit']);
  assert.deepEqual(satisfied('Skill', 'impeccable:impeccable'), ['ui.design_system']);
  assert.deepEqual(satisfied('Skill', 'copy-editing'), ['content.copywriting']);
  assert.deepEqual(satisfied('Skill', 'marketing-psychology'), ['content.copywriting']);
  assert.deepEqual(satisfied('mcp__hexagon__example'), [], '"exa" inside another word is not Exa');
  assert.deepEqual(toolUseFacts({ toolName: 'Bash', command: 'grep -r serena . && mempalace search x' }).satisfies, []);
});

test('memory recall is reminded once on a working run, and never when it was done — before or after the run opened', () => {
  const { reminders, history } = play([start(), ...work(4), close(), close()]);
  assert.equal(reminders.filter((rule) => rule === 'memory.recall').length, 1);
  assert.deepEqual(history[0].tool_nudges.slice(0, 1), ['memory.recall']);
  const recall = tool('mcp__mempalace__mempalace_search', { query: 'status' });
  assert.ok(!play([recall, start(), ...work(5)]).reminders.includes('memory.recall'), 'recall before the run counts for it');
  assert.ok(!play([start(), recall, ...work(5)]).reminders.includes('memory.recall'));
  assert.equal(play([recall]).session.worked_without_run, false, 'a memory search is not work that skipped the flow');
});

test('a reminder that is followed is recorded, and the summary counts both', () => {
  const { history } = play([start(), ...work(3), tool('mcp__mempalace__mempalace_search'), close()]);
  assert.deepEqual(history[0].tool_nudges, ['memory.recall']);
  assert.deepEqual(history[0].tool_followed, ['memory.recall']);
  assert.deepEqual(history[0].tool_use, { 'memory.recall': 1 });
  const summary = adherenceSummary(history);
  assert.equal(summary.tool_reminders, 1);
  assert.equal(summary.tool_reminders_followed, 1);
  assert.deepEqual(summary.tool_use, { 'memory.recall': 1 });
});

test('observed facts make a tool due: a plain web search, a dependency, interface code, text for people', () => {
  const quiet = [tool('mcp__mempalace__mempalace_search'), tool('mcp__sequentialthinking__sequentialthinking')];
  const due = (event) => play([start(), ...quiet, event]).reminders;
  assert.deepEqual(due(tool('WebSearch', { query: 'node 24 release date' })), ['research.retrieve']);
  assert.deepEqual(due(bash('pnpm add zod')), ['docs.current']);
  assert.deepEqual(due(edit('/p/package.json')), ['docs.current']);
  assert.deepEqual(due(edit('/p/src/components/Button.tsx')), ['ui.design_system']);
  assert.deepEqual(due(edit('/p/README.md')), ['content.copywriting']);
  assert.deepEqual(due(edit('/p/src/server.ts')), ['workflow.tdd'], 'production code in a feature run: the failing test comes first');
  assert.deepEqual(due(edit('/p/tests/server.test.ts')), []);
  assert.deepEqual(play([start('REVIEW'), ...quiet, edit('/p/src/server.ts')]).reminders, [], 'a typed fact counts only for its task types');
  assert.deepEqual(due(edit('/p/src/components/Button.test.tsx')), [], 'a test file is not interface work');
  assert.deepEqual(due(bash('npm install -D vitest')), ['docs.current']);
  assert.deepEqual(due(bash('pnpm install')), [], 'installing what the lockfile already names is not a dependency change');
  assert.deepEqual(play([start(), ...quiet, tool('Skill', { skill: 'impeccable' }), edit('/p/src/App.vue')]).reminders, [], 'the skill was used first');
});

test('Serena is reminded after a streak of plain code searches, at once on a refactor, and its edits count as edits', () => {
  const quiet = [tool('mcp__mempalace__mempalace_search'), tool('mcp__sequentialthinking__sequentialthinking')];
  const greps = (n) => Array.from({ length: n }, (_, index) => tool('Grep', { pattern: `fn${index}`, path: '/p/src' }));
  assert.deepEqual(play([start(), ...quiet, ...greps(5)]).reminders, []);
  assert.deepEqual(play([start(), ...quiet, ...greps(6)]).reminders, ['code.semantic_edit']);
  assert.deepEqual(play([start(), ...quiet, ...greps(5), tool('mcp__serena__find_symbol'), ...greps(5)]).reminders, [], 'a symbol call ends the streak');
  assert.deepEqual(play([start(), ...quiet, tool('mcp__serena__read_memory'), ...greps(6)]).reminders, ['code.semantic_edit'], 'a Serena memory read is not a symbol lookup');
  assert.deepEqual(play([...greps(8), start(), ...quiet, ...greps(2)]).reminders, [], 'searches before the run opened do not count against it');
  assert.deepEqual(play([start(), ...quiet, ...Array.from({ length: 12 }, () => tool('Read', { file_path: '/p/docs/guide.md' }))]).reminders, [], 'prose is not a missed symbol lookup');
  assert.deepEqual(play([start('REFACTOR'), ...quiet, ...work(3)]).reminders, ['code.semantic_edit']);
  const rename = tool('mcp__serena__rename_symbol', { name_path: 'a', relative_path: 'src/a.ts', new_name: 'b' });
  assert.equal(rename.edits.length, 1);
  assert.equal(rename.support, false, 'a symbol edit is work');
  assert.equal(tool('mcp__serena__find_symbol', { name_path: 'a' }).support, true);
});

test('a run is sent back once at close for its verification and memory checkpoint, only when it did real work', () => {
  const recall = tool('mcp__mempalace__mempalace_search');
  const think = tool('mcp__sequentialthinking__sequentialthinking');
  const bounced = play([start(), recall, think, ...work(10), close(), close()]);
  assert.deepEqual(bounced.denials.slice(-2), ['close_incomplete', null], 'the first close is refused, the second goes through');
  assert.deepEqual(bounced.history[0].closed_without, ['verification.checks', 'memory.checkpoint']);
  assert.equal(adherenceSummary(bounced.history).runs_closed_incomplete, 1);
  const done = play([start(), recall, think, ...work(10), close(), tool('mcp__mempalace__mempalace_add_drawer'), tool('Skill', { skill: 'superpowers:verification-before-completion' }), close()]);
  assert.deepEqual(done.history[0].closed_without, [], 'done after the bounce: nothing missing');
  assert.deepEqual(play([start(), recall, think, ...work(4), close()]).denials.at(-1), null);
  assert.deepEqual(play([start('RESEARCH'), recall, think, tool('mcp__exa__web_search_exa'), ...work(7), close()]).denials.at(-1), null, 'research has no verification pass to run');
});

test('a mandatory tool still unused after its reminder holds changes back until it is used or skipped', () => {
  const { denials } = play([start(), ...work(3), ...work(3), bash('make x'), tool('Read', { file_path: '/p/a.js' })]);
  assert.equal(denials[7], 'memory.recall', 'three work calls after the reminder, a change is refused');
  assert.equal(denials[8], null, 'reading is never refused');
  const recall = tool('mcp__mempalace__mempalace_search');
  assert.deepEqual(play([start(), ...work(6), recall, bash('make x')]).denials.slice(-2), [null, null], 'used: changes resume');
  assert.ok(!play([start(), ...work(9)], new Set(['mempalace'])).denials.includes('memory.recall'), 'skipped (declined or unavailable): never refused');
  assert.match(toolUseNudgeFor('node /x/cli.mjs', 'memory.recall'), /After 3 more work calls without it, changes are refused.*tools skip mempalace --reason "unavailable: <what failed>"/s);
  const child = { ...tool('mcp__mempalace__mempalace_search'), isSubagent: true };
  assert.ok(!play([start(), child, ...work(9)]).reminders.includes('memory.recall'), 'a subagent that used the tool used it for the run');
});

test('after a frontier answer every close is refused until it is distilled into a strategy card', () => {
  const recall = tool('mcp__mempalace__mempalace_search');
  const advisor = tool('Agent', { subagent_type: 'llm-orchestrator:advisor', model: 'fable', prompt: 'decide' });
  const routed = bash('llm-orchestrator dispatch --task-type FEATURE --area none --phase plan --role advisor');
  const started = normalizePayload({ hook_event_name: 'SubagentStart', session_id: 's1', agent_id: 'adv', agent_type: 'llm-orchestrator:advisor' });
  const { denials, history, session } = play([start(), recall, routed, advisor, started, close(), close()], new Set(['verification-before-completion', 'mempalace']));
  assert.deepEqual(denials.slice(-2), ['close_incomplete', 'close_incomplete']);
  assert.deepEqual(history, []);
  assert.equal(session.run.frontier_uses, 1);
  const kept = play([start(), recall, routed, advisor, started, bash('llm-orchestrator strategy add --task-type FEATURE --phase plan --tags a,b --title t --file c.md'), close()], new Set(['verification-before-completion', 'mempalace']));
  assert.deepEqual([kept.denials.at(-1), kept.history[0].captures], [null, 1]);
});

test('a skipped tool gets no reminder and is recorded as skipped; trivial runs and subagents get none', () => {
  const skipped = play([start(), ...work(9), close()], new Set(['mempalace', 'sequential-thinking', 'verification-before-completion']));
  assert.deepEqual(skipped.reminders, []);
  assert.deepEqual(skipped.history[0].tool_nudges, []);
  assert.ok(skipped.history[0].tool_skipped.includes('memory.recall'));
  assert.deepEqual(play([start(), ...work(4)], new Set(['memory.recall'])).reminders, [], 'a capability id skips its one rule');
  assert.deepEqual(play([bash('llm-orchestrator run start --trivial "typo"'), ...work(6)]).reminders, []);
  const child = { ...bash('make'), isSubagent: true };
  assert.deepEqual(play([start(), child, child, child, child]).reminders, []);
});

test('the reminder names the tool, the install, the skip command and the degraded line', () => {
  const text = toolUseNudgeFor('node /x/llm-orchestrator.mjs', 'code.semantic_edit');
  assert.match(text, /^Serena is mandatory here \(`code\.semantic_edit`\)/);
  assert.match(text, /https:\/\/github\.com\/oraios\/serena.*node \/x\/llm-orchestrator\.mjs tools install serena --harness <claude\|codex\|opencode\|kilo> --yes/s);
  assert.match(text, /node \/x\/llm-orchestrator\.mjs tools skip serena --reason/);
  assert.match(text, /degraded: serena/);
  assert.match(toolUseNudgeFor(undefined, 'memory.recall'), /^MemPalace is mandatory here/);
  for (const rule of toolUseRules()) assert.ok(toolUseNudgeFor(undefined, rule.id).length < 1400, `${rule.id}: a reminder must stay short`);
});

async function project(files = {}) {
  const root = await mkdtemp(join(tmpdir(), 'tool-use-'));
  await mkdir(join(root, '.git'));
  for (const [path, content] of Object.entries(files)) await writeFile(join(root, path), content);
  return root;
}

test('skips come from the environment, an instruction line, the project file and the user file', async () => {
  const root = await project({ 'AGENTS.md': '# App\n\norchestrate-core: skip serena, exa-search\n\n```\norchestrate-core: skip mempalace\n```\n' });
  const stateRoot = await mkdtemp(join(tmpdir(), 'tool-use-state-'));
  await addSkip({ project: root, tool: 'Copywriting', reason: 'house style guide instead', stateRoot });
  await addSkip({ project: root, tool: 'context7', global: true, stateRoot });
  const skips = await readSkips(root, { env: { LLM_ORCHESTRATOR_SKIP_TOOLS: 'impeccable' }, stateRoot });
  assert.deepEqual(skips.map((entry) => `${entry.tool}:${entry.source}`).sort(),
    ['context7:global', 'copywriting:project', 'exa-search:AGENTS.md', 'impeccable:LLM_ORCHESTRATOR_SKIP_TOOLS', 'serena:AGENTS.md']);
  assert.equal(skips.find((entry) => entry.tool === 'copywriting').reason, 'house style guide instead');
  assert.deepEqual(await removeSkip({ project: root, tool: 'copywriting', stateRoot }).then((result) => result.removed), true);
  assert.equal((await removeSkip({ project: root, tool: 'copywriting', stateRoot })).removed, false);
  await assert.rejects(addSkip({ project: root, tool: 'not-a-tool', stateRoot }), /Unknown tool/);
});

test('the hook sends the reminder with the runnable command, and honours a stored skip', async () => {
  const send = async (root, env) => {
    const call = (command) => handleHook({ payload: { hook_event_name: 'PreToolUse', session_id: 'h', tool_name: 'Bash', tool_input: { command } }, project: root, cli: 'node /x/cli.mjs', env, home: '/nonexistent-home' });
    await handleHook({ payload: { hook_event_name: 'PreToolUse', session_id: 'h', tool_name: 'Skill', tool_input: { skill: 'orchestrate-core' } }, project: root, env, home: '/nonexistent-home' });
    await call('llm-orchestrator run start --type FEATURE --shards 1');
    const outputs = [];
    for (let index = 0; index < 4; index += 1) outputs.push(await call(`make step-${index}`));
    return outputs.map((output) => output?.hookSpecificOutput?.additionalContext ?? null);
  };
  const stateRoot = await mkdtemp(join(tmpdir(), 'tool-use-state-'));
  const env = { LLM_ORCHESTRATOR_STATE: stateRoot };
  const reminded = await send(await project(), env);
  assert.equal(reminded.filter(Boolean).length, 1);
  assert.match(reminded[2], /MemPalace is mandatory here.*node \/x\/cli\.mjs tools skip mempalace/s);
  const declined = await project();
  await addSkip({ project: declined, tool: 'mempalace', stateRoot });
  assert.deepEqual(await send(declined, env), [null, null, null, null]);
});

test('the tools command lists the rules, stores a skip and removes it', async () => {
  const root = await project();
  const env = { ...process.env, LLM_ORCHESTRATOR_STATE: await mkdtemp(join(tmpdir(), 'tool-use-state-')), LLM_ORCHESTRATOR_SKIP_TOOLS: '' };
  const cli = (...args) => run('node', [CLI, 'tools', ...args, '--project', root], { env });
  const skipped = JSON.parse((await cli('skip', 'serena', '--reason', 'small repo')).stdout);
  assert.deepEqual([skipped.skipped, skipped.scope, skipped.declare], ['serena', 'project', 'degraded: serena']);
  assert.equal(JSON.parse(await readFile(join(root, '.orchestrator-run', 'tool-skips.json'), 'utf8')).skips[0].reason, 'small repo');
  const status = JSON.parse((await cli('status', '--json')).stdout);
  assert.equal(status.rules.find((rule) => rule.tool === 'serena').skipped, true);
  assert.equal(status.rules.find((rule) => rule.tool === 'context7').skipped, false);
  assert.equal(JSON.parse((await cli('unskip', 'serena')).stdout).removed, true);
  await assert.rejects(cli('skip', 'nope'), /Unknown tool/);
});

test('init reports Serena as mandatory on a project with code, and the copywriting pack as recommended', async () => {
  const { checkConditionalMandatoryTools, checkRecommendedTools, formatInitReport } = await import('../lib/first-run.mjs');
  const root = await project();
  const serena = (await checkConditionalMandatoryTools(root, { profile: { languages: ['typescript'], domains: [] } })).find((entry) => entry.tool === 'serena');
  assert.equal(serena.applies, true);
  assert.match(serena.install_hint, /serena-agent/);
  assert.equal((await checkConditionalMandatoryTools(root, { profile: { languages: [], domains: [] } })).find((entry) => entry.tool === 'serena').applies, false, 'no source code, no Serena gap');
  const copy = (await checkRecommendedTools(root)).find((entry) => entry.tool === 'copywriting');
  const text = formatInitReport({ project: '/p', detected_harnesses: [], proposed_harnesses: [], skills_root: '/s', mandatory_tools: [], conditional_mandatory_tools: [{ ...serena, present: false }], recommended_tools: [{ ...copy, present: false }], bindings_present: true, next_commands: [] });
  assert.match(text, /Mandatory by domain.*\n  \[MISSING\] code\.semantic_edit \(serena\)/);
  assert.match(text, /Recommended \(never blocking.*\n  \[not installed\] content\.copywriting \(copywriting\)/);
  const persuasion = (await checkRecommendedTools(root)).find((entry) => entry.tool === 'marketing-psychology');
  assert.equal(persuasion.applies, true);
  assert.match(persuasion.install_hint, /marketingskills/);
  const { findTool, installPlanFor } = await import('../lib/tool-install.mjs');
  assert.deepEqual(installPlanFor(findTool('marketing-psychology'), 'claude').commands, ['npx -y skills@1.11.0 add coreyhaines31/marketingskills#90606af73c0848bc7d86e011a2e305c83961e0b3 --skill copywriting copy-editing marketing-psychology product-marketing -g -a claude-code -y'], 'installs only the skills the orchestrator uses, so the session skill list stays small');
});

// ------------------------------------------------------------------ routed dispatches
const agent = (subagent_type = 'llm-orchestrator:backend-fixer') => tool('Agent', { subagent_type, prompt: 'do the shard' });
const dispatchStep = (extra = '') => bash(`llm-orchestrator dispatch --task-type FEATURE --area none --phase implementation --role backend-fixer${extra}`);
// The failing test a FEATURE run owes before its implementer: the tdd dispatch and its test-engineer.
const tddSteps = () => [bash('llm-orchestrator dispatch --task-type FEATURE --area none --phase tdd --role test-engineer'), agent('llm-orchestrator:test-engineer')];

function playAll(events, extra = {}) {
  let session = { ...emptySession('s1'), entrypoint_seen: true };
  const outputs = [];
  const history = [];
  let now = T0;
  for (const event of events) {
    const result = decide(session, { ...event, ...extra }, (now += 1000));
    session = result.session;
    outputs.push(result.output?.kind ?? null);
    history.push(...result.history);
  }
  return { session, outputs, history };
}

test('routing steps are read at command position: dispatch is all three, a dry run records nothing', () => {
  assert.deepEqual(parseRoutingCalls('llm-orchestrator dispatch --task-type FEATURE --area none --phase plan'), { route: 1, decide: 1, spend: 1, advisor: 0, capture: 0 });
  assert.deepEqual(parseRoutingCalls('node /x/llm-orchestrator.mjs dispatch --task-type FEATURE --phase plan --dry-run'), { route: 1, decide: 1, spend: 0, advisor: 0, capture: 0 });
  assert.deepEqual(parseRoutingCalls('llm-orchestrator route --task FEATURE && llm-orchestrator strategy decide --task-type FEATURE --phase plan; llm-orchestrator budget spend --area none --tier S'), { route: 1, decide: 1, spend: 1, advisor: 0, capture: 0 });
  assert.deepEqual(parseRoutingCalls('echo "llm-orchestrator budget spend --tier F"'), { route: 0, decide: 0, spend: 0, advisor: 0, capture: 0 });
});

test('a subagent start nothing routed is denied — with no run, on a trivial run, and without a dispatch', () => {
  const denied = playAll([start(), agent(), ...tddSteps(), dispatchStep(), agent(), agent(), close()]);
  assert.deepEqual(denied.outputs.slice(1, 7), ['deny', null, null, null, null, 'deny'], 'one dispatch pays for one subagent');
  assert.equal(denied.history[0].denied_dispatches, 2);
  assert.equal(denied.history[0].dispatch_calls, 2, 'a denied start is not a dispatch: the test-engineer and one implementer started');
  assert.deepEqual(playAll([agent()]).outputs, ['deny'], 'no run: nothing planned the shard');
  assert.equal(playAll([agent()]).session.worked_without_run, false);
  assert.deepEqual(playAll([bash('llm-orchestrator run start --trivial "typo"'), agent()]).outputs.at(-1), 'deny', 'a trivial run does not fan out');
  assert.deepEqual(playAll([start(), dispatchStep(' --dry-run'), agent()]).outputs.at(-1), 'deny', 'a dry run pays for nothing');
  assert.deepEqual(playAll([start(), bash('llm-orchestrator budget spend --tier S --area none'), tool('spawn_agent', { agent_type: 'worker' })]).outputs.at(-1), null, 'budget spend pays too, on Codex as well');
  const child = { ...agent(), isSubagent: true };
  assert.deepEqual(playAll([start(), child]).outputs.at(-1), null, 'a subagent starting its own helper is not the orchestrator dispatching');
  // With no run there is no type to list phases for: the run first, then this refusal names the dispatch (audit G1).
  assert.match(routingDenialFor('node /x/cli.mjs', { noRun: true }), /node \/x\/cli\.mjs run start --type <TYPE>.*start it again/s);
  assert.match(routingDenialFor('node /x/cli.mjs', { taskType: 'FEATURE' }), /node \/x\/cli\.mjs dispatch --task-type FEATURE --phase <phase>.*implementation: backend-fixer/s);
  assert.equal(adherenceSummary(denied.history).denied_dispatches, 2);
});

test('the hook denies an unrouted subagent start in the format Claude Code and Codex read', async () => {
  const root = await project();
  const env = { LLM_ORCHESTRATOR_STATE: await mkdtemp(join(tmpdir(), 'tool-use-state-')) };
  const send = (tool_name, tool_input, extraEnv = {}) => handleHook({ payload: { hook_event_name: 'PreToolUse', session_id: 'd', tool_use_id: `t${Math.random()}`, tool_name, tool_input }, project: root, cli: 'node /x/cli.mjs', env: { ...env, ...extraEnv }, home: '/nonexistent-home' });
  const out = await send('Agent', { subagent_type: 'general-purpose', prompt: 'x' });
  assert.equal(out.hookSpecificOutput.hookEventName, 'PreToolUse');
  assert.equal(out.hookSpecificOutput.permissionDecision, 'deny');
  assert.match(out.hookSpecificOutput.permissionDecisionReason, /cost-effective routing is enforced.*node \/x\/cli\.mjs run start/s);
  await send('Skill', { skill: 'orchestrate-core' });
  await send('Bash', { command: 'llm-orchestrator run start --type FEATURE --shards 2' });
  await send('Bash', { command: 'llm-orchestrator dispatch --task-type FEATURE --area none --phase tdd --role test-engineer' });
  assert.equal((await send('Agent', { subagent_type: 'llm-orchestrator:test-engineer', prompt: 'x' }))?.hookSpecificOutput?.permissionDecision, undefined);
  await send('Bash', { command: 'llm-orchestrator dispatch --task-type FEATURE --area none --phase implementation --role backend-fixer' });
  assert.equal((await send('Agent', { subagent_type: 'llm-orchestrator:backend-fixer', model: 'sonnet', prompt: 'x' }))?.hookSpecificOutput?.permissionDecision, undefined);
  const relaxed = await send('Agent', { subagent_type: 'general-purpose', prompt: 'y' }, { LLM_ORCHESTRATOR_NO_ENFORCE: '1' });
  assert.match(relaxed.hookSpecificOutput.additionalContext, /This dispatch was not routed/, 'LLM_ORCHESTRATOR_NO_ENFORCE turns the denial back into a reminder');
});

test('with enforcement off, a dispatch nothing routed is reminded once per run and counted; a routed one passes silently', () => {
  const playAll_ = (events) => playAll(events, { noEnforce: true });
  const unrouted = playAll_([start(), agent(), agent(), close()]);
  assert.deepEqual(unrouted.outputs.slice(1, 3), ['routing', null]);
  assert.equal(unrouted.history[0].dispatch_calls, 2);
  assert.equal(unrouted.history[0].unrouted_dispatches, 2);
  const routed = playAll_([start(), dispatchStep(), agent(), dispatchStep(), dispatchStep(), agent(), agent(), close()]);
  assert.ok(!routed.outputs.includes('routing'));
  assert.deepEqual([routed.history[0].dispatch_calls, routed.history[0].unrouted_dispatches, routed.history[0].spend_calls, routed.history[0].decide_calls], [3, 0, 3, 3]);
  assert.deepEqual(playAll_([start(), dispatchStep(' --dry-run'), agent()]).outputs.at(-1), 'routing', 'a dry run pays for nothing');
  const summary = adherenceSummary([...unrouted.history, ...routed.history]);
  assert.deepEqual([summary.dispatch_calls, summary.unrouted_dispatches, summary.runs_dispatching_without_decide], [5, 2, 1]);
  assert.match(routingNudgeFor('node /x/cli.mjs'), /node \/x\/cli\.mjs dispatch --task-type/);
});

test('dispatch answers in one brief: the routed model, the learning decision and the recorded budget', async () => {
  const root = await project();
  const env = { ...process.env, LLM_ORCHESTRATOR_STATE: await mkdtemp(join(tmpdir(), 'tool-use-state-')) };
  const cli = (...args) => run('node', [CLI, 'dispatch', ...args, '--harness', 'claude', '--project', root, '--json'], { env });
  const brief = JSON.parse((await cli('--task-type', 'FEATURE', '--phase', 'implementation', '--role', 'backend-fixer', '--area', 'none', '--tags', 'api,validation')).stdout);
  assert.deepEqual([brief.dispatch.tier, brief.dispatch.thinking_level, brief.dispatch.role], ['S', 'T2', 'backend-fixer']);
  assert.ok(brief.dispatch.model, 'the brief names the model to pass in the dispatch');
  assert.equal(brief.learning.action, 'normal');
  assert.equal(brief.budget.recorded, true);
  const ledger = (await readFile(join(root, '.orchestrator-run', 'dispatches.jsonl'), 'utf8')).trim().split('\n');
  assert.equal(ledger.length, 1);
  const dry = JSON.parse((await cli('--task-type', 'FEATURE', '--phase', 'plan', '--complexity', 'CRITICAL', '--area', 'payments', '--dry-run')).stdout);
  assert.equal(dry.learning.action, 'advisor');
  assert.equal(dry.budget.recorded, false);
  assert.ok(dry.next.some((step) => /strategy advisor/.test(step)));
  assert.equal((await readFile(join(root, '.orchestrator-run', 'dispatches.jsonl'), 'utf8')).trim().split('\n').length, 1, 'a dry run writes nothing');
  await assert.rejects(run('node', [CLI, 'dispatch', '--phase', 'plan'], { env }), /needs --task-type and --phase/);
});

test('a reopened run keeps what it used and was told; memory recall holds for the session', () => {
  const recall = tool('mcp__mempalace__mempalace_search');
  const reopened = play([start(), ...work(3), bash('llm-orchestrator run start --type FEATURE --shards 1 --inline "stateful: one file"'), ...work(4)]);
  assert.equal(reopened.reminders.filter((rule) => rule === 'memory.recall').length, 1, 'reopening a run does not repeat a reminder');
  const prompt = normalizePayload({ hook_event_name: 'UserPromptSubmit', session_id: 's1', prompt_id: 'p2' });
  assert.ok(!play([start(), recall, close(), prompt, start(), ...work(5)]).reminders.includes('memory.recall'));
  assert.deepEqual(toolUseFacts({ toolName: 'Read', path: '/nonexistent-home/.agents/skills/systematic-debugging/SKILL.md' }).satisfies, ['workflow.systematic_debugging'], 'a harness without a Skill tool reads the skill file');
  assert.deepEqual(play([start('BUG_FIX'), recall, ...work(2)]).reminders, ['workflow.systematic_debugging']);
});

test('the first prompt of a session is told the tools the project declares — names only', async () => {
  const root = await project({
    '.mcp.json': JSON.stringify({ mcpServers: { 'acme-billing': { command: 'npx', args: ['acme'], env: { ACME_TOKEN: 'secret-value' } }, 'bad name\n<x>': {} } }),
    'opencode.jsonc': '{\n  // local servers\n  "mcp": { "inventory-db": { "type": "local" }, },\n}\n',
  });
  await mkdir(join(root, '.codex'), { recursive: true });
  await writeFile(join(root, '.codex', 'config.toml'), '[mcp_servers."shipping-api"]\ncommand = "x"\n');
  await mkdir(join(root, '.claude', 'skills', 'release-checklist'), { recursive: true });
  await mkdir(join(root, '.agents', 'skills', 'orchestrate'), { recursive: true });
  assert.deepEqual(await projectTools(root), { mcps: ['acme-billing', 'inventory-db', 'shipping-api'], skills: ['release-checklist'] });
  const brief = await projectToolBrief(root);
  assert.match(brief, /MCP servers `acme-billing`, `inventory-db`, `shipping-api`; skills `release-checklist`/);
  assert.ok(!brief.includes('secret-value') && !brief.includes('npx'));
  assert.equal(await projectToolBrief(await project()), null);
  const first = await handleHook({ payload: { hook_event_name: 'UserPromptSubmit', session_id: 'b', prompt_id: 'p1' }, project: root, env: {}, home: '/nonexistent-home' });
  assert.match(first.hookSpecificOutput.additionalContext, /orchestrate-core skill is mandatory[\s\S]*This project declares its own tools/);
  const second = await handleHook({ payload: { hook_event_name: 'UserPromptSubmit', session_id: 'b', prompt_id: 'p2' }, project: root, env: {}, home: '/nonexistent-home' });
  assert.equal(second, null, 'once per session');
});

test('a multi-shard run whose main thread keeps building after the dispatch reminder gets its edits refused', () => {
  const all = new Set(skippableIds());
  const builds = (n) => Array.from({ length: n }, (_, index) => edit(`/p/src/f${index}.ts`));
  const { denials } = play([bash('llm-orchestrator run start --type FEATURE --shards 2'), ...builds(10)], all);
  const first = denials.indexOf('undispatched');
  assert.ok(first > 4, `refused only after the reminder and its grace (at ${first})`);
  const inline = play([bash('llm-orchestrator run start --type REFACTOR --shards 1 --inline "stateful: one browser session"'), ...builds(10)], all);
  assert.ok(!inline.denials.includes('undispatched'), 'one declared stateful shard is built inline');
  const dispatched = play([bash('llm-orchestrator run start --type FEATURE --shards 2'), normalizePayload({ hook_event_name: 'SubagentStart', session_id: 's1', agent_id: 'a1', agent_type: 'llm-orchestrator:backend-fixer' }), ...builds(10)], all);
  assert.ok(!dispatched.denials.includes('undispatched'));
});

test('a Codex subagent start is recognised with or without its namespace', () => {
  for (const name of ['spawn_agent', 'collaboration.spawn_agent', 'Task', 'Agent']) {
    assert.equal(playAll([tool(name, { message: 'read a.txt' })]).outputs[0], 'deny', name);
  }
});

test('OpenCode and Kilo skill tools name the skill as name or id, and only a skill tool does', () => {
  const payload = (tool_name, tool_input) => normalizePayload({ hook_event_name: 'PreToolUse', session_id: 's1', tool_name, tool_input });
  const satisfied = (event) => event.use.satisfies;
  assert.deepEqual(satisfied(payload('skill', { name: 'systematic-debugging' })), ['workflow.systematic_debugging'], 'V1 passes {name}');
  assert.deepEqual(satisfied(payload('skill', { id: 'systematic-debugging' })), ['workflow.systematic_debugging'], 'V2 passes {id}');
  assert.deepEqual(satisfied(payload('Skill', { skill: 'systematic-debugging' })), ['workflow.systematic_debugging'], 'Claude passes {skill}');
  assert.deepEqual(satisfied(payload('Skill', { name: 'copy-editing' })), ['content.copywriting'], 'case-insensitive tool name');
  assert.deepEqual(satisfied(payload('bash', { name: 'systematic-debugging' })), [], 'another tool\'s name argument is not a skill');
  assert.deepEqual(satisfied(payload('skill', { name: 42, id: {} })), [], 'strings only');
  assert.deepEqual(toolUseFacts({ toolName: 'skill', input: { name: 'systematic-debugging' } }).satisfies, ['workflow.systematic_debugging'], 'toolUseFacts reads the input itself');
  assert.deepEqual(toolUseFacts({ toolName: 'read', input: { name: 'systematic-debugging' } }).satisfies, []);
});

test('a search run on another machine is not a code search: ssh, docker exec and kubectl exec read logs, not this project', async () => {
  const { toolUseFacts } = await import('../lib/tool-use.mjs');
  const code = (command) => toolUseFacts({ toolName: 'Bash', command }).codeSearch;
  assert.equal(code('grep -rn handleHook lib/'), true);
  assert.equal(code("ssh root@host 'grep -E \"Exception\" logs/run.log | head'"), false);
  assert.equal(code('rtk ssh host grep -c error /var/log/app.log'), false);
  assert.equal(code('docker exec web grep -i timeout /app/log.txt'), false);
  assert.equal(code('docker compose exec api rg panic'), false);
  assert.equal(code('kubectl exec -it pod -- grep ERROR /var/log/x'), false);
});

test('a search through an rtk path or `rtk proxy` is judged like the bare command', () => {
  const searches = (command) => bash(command).use.codeSearch;
  for (const rtk of ['', 'rtk ', 'rtk proxy ', '/opt/homebrew/bin/rtk ', '/opt/homebrew/bin/rtk proxy ']) {
    for (const remote of ['ssh prod "grep ERROR /var/log/app.log"', 'docker exec web grep x /log', 'docker compose exec web rg x', 'kubectl exec p -- grep x /log']) {
      assert.equal(searches(`${rtk}${remote}`), false, `${rtk}${remote}`);
    }
    for (const local of ['grep -rn foo src', 'rg foo']) assert.equal(searches(`${rtk}${local}`), true, `${rtk}${local}`);
  }
});

// ------------------------------------------------------------------ task-aware reminders (Task 10)
/**
 * The real hook, in a real temporary project: a prompt, the skill, a `run start`, the memory and checkpoint tools the
 * run is reminded about first, then `calls`. Returns what the hook said on each call, the open run and the project.
 */
async function hookRun(start, calls) {
  const root = await project();
  const env = { LLM_ORCHESTRATOR_STATE: await mkdtemp(join(tmpdir(), 'tool-use-state-')) };
  const send = (tool_name, tool_input) => handleHook({ payload: { hook_event_name: 'PreToolUse', session_id: 'n', tool_use_id: `t${Math.random()}`, tool_name, tool_input }, project: root, cli: 'node /x/cli.mjs', env, home: '/nonexistent-home' });
  await handleHook({ payload: { hook_event_name: 'UserPromptSubmit', session_id: 'n', prompt: 'look at what the staging server runs and report' }, project: root, env, home: '/nonexistent-home' });
  await send('Skill', { skill: 'orchestrate-core' });
  await send('Bash', { command: start });
  await send('mcp__mempalace__mempalace_search', { query: 'status' });
  await send('mcp__sequentialthinking__sequentialthinking', { thought: 'plan' });
  const said = [];
  for (const [name, input] of calls) said.push((await send(name, input))?.hookSpecificOutput?.additionalContext ?? '');
  const saved = JSON.parse(await readFile(join(root, '.orchestrator-run', 'sessions', 'n.json'), 'utf8'));
  return { said, run: saved.run, root };
}
const searches = (n) => Array.from({ length: n }, (_, index) => ['Grep', { pattern: `fn${index}`, path: '/p/src' }]);
const OPS_START = 'llm-orchestrator run start --type OPS --shards 1 --pre "nginx 1.24 running" --rollback "restore the backup config and reload"';
// Dependency work on a server, the facts that make Context7 due in a code run.
const dependency = [['Bash', { command: 'npm install -g pm2' }], ['Bash', { command: 'pnpm add zod' }]];

test('no Serena or Context7 nudge in OPS or RESEARCH runs with no code files touched', async () => {
  for (const [type, start] of [['RESEARCH', 'llm-orchestrator run start --type RESEARCH --shards 1'], ['OPS', OPS_START]]) {
    const { said, run } = await hookRun(start, [...searches(8), ...dependency, ...searches(2)]);
    assert.equal(run?.task_type, type, `the ${type} run is open`);
    assert.deepEqual(said.filter((text) => text.includes('code.semantic_edit')), [], `${type}: no Serena reminder after a streak of searches`);
    assert.deepEqual(said.filter((text) => text.includes('docs.current')), [], `${type}: no Context7 reminder for a dependency command`);
  }
  // The rules that do fit stay: research still asks for retrieval with Exa.
  const research = await hookRun('llm-orchestrator run start --type RESEARCH --shards 1', [['Bash', { command: 'make a' }], ['Bash', { command: 'make b' }], ['Bash', { command: 'make c' }]]);
  assert.ok(research.said.some((text) => text.includes('research.retrieve')), 'a RESEARCH run is still reminded to retrieve with Exa');
});

test('a FEATURE run still gets the Serena and Context7 nudges', async () => {
  const serena = await hookRun('llm-orchestrator run start --type FEATURE --shards 1', searches(8));
  assert.ok(serena.said.some((text) => text.includes('code.semantic_edit')), 'Serena after a streak of code searches');
  const context = await hookRun('llm-orchestrator run start --type FEATURE --shards 1', dependency);
  assert.ok(context.said.some((text) => text.includes('docs.current')), 'Context7 for a dependency command');
});

test('no code-tracing role suggested for RESEARCH dispatch nudges', async () => {
  const TRACER = /route-data-flow-tracer/;
  // The first reminder (three shards, none dispatched) and the firmer one after it.
  assert.doesNotMatch(dispatchNudgeFor('node /x/cli.mjs', 3, 'RESEARCH', true), TRACER);
  assert.doesNotMatch(dispatchFollowupFor('node /x/cli.mjs', 3, 'RESEARCH'), TRACER);
  // Through the hook: whatever the run is told while the main thread keeps gathering sources itself.
  const calls = Array.from({ length: 12 }, (_, index) => ['Bash', { command: `make step-${index}` }]);
  const research = await hookRun('llm-orchestrator run start --type RESEARCH --shards 3', calls);
  const told = research.said.filter((text) => /planned 3 shards|dispatch reminder was not acted on/.test(text));
  assert.ok(told.length > 0, 'the run was told to dispatch its shards');
  for (const text of told) assert.doesNotMatch(text, TRACER, 'a market-research run is not sent to a role that traces code and data paths');
  // The evidence flows that read code and telemetry keep it.
  for (const type of ['INVESTIGATION', 'INCIDENT']) {
    assert.match(dispatchNudgeFor('node /x/cli.mjs', 3, type, true), TRACER, type);
    const { said } = await hookRun(`llm-orchestrator run start --type ${type} --shards 3`, calls);
    assert.ok(said.some((text) => /planned 3 shards/.test(text) && TRACER.test(text)), `${type}: the dispatch reminder still names it`);
  }
});

test('requiredToolUse never requires a rule the run\'s type is not in', () => {
  const state = { used: {}, nudged: ['docs.current'], nudged_at: { 'docs.current': 0 } };
  const rules = toolUseRules().filter((rule) => rule.id === 'docs.current');
  assert.equal(requiredToolUse(state, { workCalls: 10, taskType: 'FEATURE' }, rules), 'docs.current');
  for (const taskType of ['OPS', 'RESEARCH']) assert.equal(requiredToolUse(state, { workCalls: 10, taskType }, rules), null, `${taskType} is not held by docs.current`);
});
