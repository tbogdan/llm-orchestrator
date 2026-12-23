// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
/**
 * Decision notes: `sequentialthinking` stays available, installable and recommended for an important decision, and nothing
 * ever requires it. What goes in is a finished note (decision, options, evidence, open), never written-out reasoning. A plain
 * note is an equal alternative. A provider safeguard declined sessions over the older wording, so the shipped text is read here.
 */
import './state-preload.mjs';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { renderAdapter } from '../lib/adapter-renderer.mjs';
import { resolveCapabilities } from '../lib/capability-resolver.mjs';
import { buildDispatchContract, validateDispatchEvidence } from '../lib/dispatch-contract.mjs';
import { checkMandatoryTools, checkRecommendedTools, runInit } from '../lib/first-run.mjs';
import { decide, emptySession, normalizePayload } from '../lib/flow-gate.mjs';
import { missingTools, missingToolsBrief } from '../lib/tool-install.mjs';
import { dueToolUse, emptyToolUse, missingAtClose, requiredToolUse, skippableIds, toolUseNudgeFor, toolUseRules } from '../lib/tool-use.mjs';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const read = (path) => readFileSync(join(ROOT, path), 'utf8');
const json = (path) => JSON.parse(read(path));
const RULE = 'reasoning.checkpoints';
const NAMES_TOOL = /sequential.?thinking|reasoning\.checkpoints/i;

// ------------------------------------------------------------------ the text the package ships

function shippedFiles() {
  const files = [];
  const walk = (path) => {
    if (statSync(join(ROOT, path)).isDirectory()) for (const name of readdirSync(join(ROOT, path))) walk(`${path}/${name}`);
    else files.push(path);
  };
  for (const entry of json('package.json').files) walk(entry);
  return files.map((path) => ({ path, text: read(path) }));
}
const SHIPPED = shippedFiles();
/** `path:line: text` of each line `match` accepts. */
const linesWhere = (match) => SHIPPED.flatMap(({ path, text }) => {
  let heading = '';
  return text.split('\n').flatMap((line, index) => {
    if (/^#{1,6} /.test(line)) heading = line;
    return match(line, { path, heading }) ? [`${path}:${index + 1}: ${line.trim().slice(0, 160)}`] : [];
  });
});

test('shipped text: a strategy card is written, a short project note; no form of "distil" is left', () => {
  assert.ok(SHIPPED.length > 100, 'the package files are read');
  assert.deepEqual(linesWhere((line) => /distil/i.test(line)), []);
});

test('shipped text: no table, list or sentence marks the decision-note tool mandatory or required', () => {
  const negated = /\b(?:never|not|nothing|no)\b[^.|]{0,40}\b(?:mandatory|required)\b/gi;
  assert.deepEqual(linesWhere((line, { path, heading }) => {
    if (!/\.(?:md|mjs)$/.test(path) || !NAMES_TOOL.test(line)) return false;
    if (/\b(?:mandatory|required|core tools)\b/i.test(line.replace(negated, ''))) return true;
    // A row or an item of a list whose heading says mandatory.
    return /^\s*(?:\||\d+\.\s|-\s)/.test(line) && /mandatory/i.test(heading) && !/not mandatory|recommended/i.test(heading);
  }), []);
  assert.deepEqual(SHIPPED.filter(({ text }) => [...text.matchAll(/required_mcps"?\s*:\s*\[([^\]]*)\]/g)].some(([, list]) => NAMES_TOOL.test(list))).map(({ path }) => path), [], 'required_mcps');
  assert.doesNotMatch(read('adapters/commands.mjs').match(/MANDATORY_CHECKLIST = `([\s\S]*?)`;/)?.[1] ?? assert.fail('the checklist is there'), /^\d+\..*sequentialthinking/m);
});

test('shipped registries: the rule is recommended, the capability optional with a plain note as an equal alternative', () => {
  assert.equal(json('registries/tool-use.json').rules.find((rule) => rule.id === RULE).level, 'recommended');
  const core = json('registries/core-profile.json').requirements.find((entry) => entry.id === RULE);
  assert.equal(core.level, 'optional');
  assert.deepEqual(core.allowed_alternatives, ['native-decision-checkpoints']);
  assert.equal(core.manual_fallback, true);
  assert.ok(core.order === undefined, 'no place among the numbered core tools');
});

test('shipped text: no start probe calls the tool, and nothing asks a model to write out its reasoning', () => {
  assert.deepEqual(linesWhere((line) => /one\s+sequential.?thinking\s+thought/i.test(line)), []);
  const policy = read('policies/dispatch.md');
  assert.doesNotMatch(policy.match(/Required startup MCPs[\s\S]*?\n\n/)?.[0] ?? assert.fail('the startup paragraph is there'), NAMES_TOOL);
  assert.deepEqual(linesWhere((line) => /step-by-step (?:reasoning|thinking|thoughts?)|(?:train|chain) of thought|(?:write|record|note|show|give|output)(?: out| down)? (?:your|its|their|all) (?:\w+ )?(?:reasoning|thoughts|thinking)|think(?:ing)? out loud/i.test(line)), []);
});

test('shipped text: every example `thought` is a finished note with its decision, options, evidence and what is open', () => {
  const examples = SHIPPED.flatMap(({ path, text }) => [...text.matchAll(/"thought"\s*:\s*"((?:[^"\\]|\\.)*)"/g)].map(([, thought]) => ({ path, thought })));
  assert.ok(examples.length > 0, 'the call contract keeps an example');
  for (const { path, thought } of examples) {
    for (const part of ['Decision:', 'Options:', 'Evidence:', 'Open:']) assert.ok(thought.includes(part), `${path}: the example has no "${part}" part: ${thought}`);
    assert.ok(thought.split(/\s+/).length <= 120, `${path}: at most about 120 words`);
  }
});

test('policies/dispatch.md: decision notes, and what to do when a safeguard stops a start', () => {
  const policy = read('policies/dispatch.md');
  const section = (title) => policy.split(new RegExp(`^## ${title}$`, 'm'))[1]?.split(/^## /m)[0].replace(/\s+/g, ' ') ?? assert.fail(`no section "${title}"`);
  const notes = section('Decision notes');
  assert.match(notes, /costly to reverse/);
  assert.match(notes, /plain note/);
  assert.match(notes, /`sequentialthinking_sequentialthinking`/, 'the permission key stays');
  assert.match(notes, /integers >= 1/, 'the schema limits stay');
  const stopped = section('A start stopped by a safeguard');
  assert.match(stopped, /[Dd]o not send the same prompt again/);
  assert.match(stopped, /reasoning_extraction/);
  assert.match(stopped, /never reword the request to get past it/i);
  assert.match(stopped, /tell the user/i);
  assert.match(`${read('SKILL.md')}\n${read('protocol.md')}`, /a start stopped by a safeguard/i, 'the entrypoint points to it');
});

test('the self-review reads the ledger, the report and the shard reports', () => {
  for (const path of ['SKILL.md', 'protocol.md', 'policies/execution.md']) {
    assert.match(read(path).replace(/\s+/g, ' '), /the run ledger, `llm-orchestrator report` and the shard reports/, path);
  }
});

// ------------------------------------------------------------------ the rule

const due = (state, facts) => dueToolUse(state, { taskType: 'FEATURE', ...facts });
/** Every other rule is out of the way, as if already used. */
const only = () => ({ ...emptyToolUse(), used: Object.fromEntries(toolUseRules().filter((rule) => rule.id !== RULE).map((rule) => [rule.id, 1])) });

test('rule: a COMPLEX or CRITICAL run is reminded once, at eight work calls, and nothing is ever held for it', () => {
  for (const complexity of ['COMPLEX', 'CRITICAL']) {
    const state = only();
    assert.equal(due(state, { complexity, workCalls: 7 }), null, complexity);
    assert.equal(due(state, { complexity, workCalls: 8 }), RULE, complexity);
    for (let workCalls = 9; workCalls < 60; workCalls += 1) {
      assert.equal(due(state, { complexity, workCalls }), null, 'said once');
      assert.equal(requiredToolUse(state, { taskType: 'FEATURE', workCalls }), null, 'never a hold');
    }
    assert.deepEqual(missingAtClose(state, { taskType: 'FEATURE', workCalls: 60 }), [], 'never a close check');
  }
});

test('rule: SIMPLE and MODERATE runs, a run whose complexity is not known, other task types and a used tool get no reminder', () => {
  for (const complexity of ['TRIVIAL', 'SIMPLE', 'MODERATE', null, undefined, '']) assert.equal(due(only(), { complexity, workCalls: 20 }), null, String(complexity));
  assert.equal(due(only(), { workCalls: 20 }), null, 'an absent fact is not due');
  for (const taskType of ['DEPLOY', 'CONFIG', 'OPS']) assert.equal(due(only(), { taskType, complexity: 'COMPLEX', workCalls: 20 }), null, taskType);
  assert.equal(due({ ...only(), used: { ...only().used, [RULE]: 1 } }, { complexity: 'COMPLEX', workCalls: 20 }), null, 'used once');
  assert.equal(due(only(), { complexity: 'COMPLEX', workCalls: 20, headless: true }), null, 'headless: nothing');
  assert.equal(due(only(), { complexity: 'COMPLEX', workCalls: 20, skips: new Set(['sequentialthinking']) }), null, 'skipped');
});

test('rule: the complexity filter belongs to the rules that name it; every other rule is due as before', () => {
  const fresh = () => emptyToolUse();
  assert.equal(dueToolUse(fresh(), { taskType: 'FEATURE', workCalls: 3 }), 'memory.recall');
  assert.deepEqual(toolUseRules().filter((rule) => rule.triggers.some((trigger) => trigger.complexities)).map((rule) => rule.id), [RULE]);
});

test('rule: the reminder offers a note or a plain line, and names no install, no hold and no degraded mode', () => {
  const text = toolUseNudgeFor('node /x/cli.mjs', RULE);
  for (const part of [/decision/, /options/, /evidence/, /open/, /work list/, /sequentialthinking/]) assert.match(text, part);
  assert.doesNotMatch(text, /degraded|install|refused|mandatory|required|tools skip|ask the user/i);
  assert.ok(!toolUseNudgeFor('node /x/cli.mjs', RULE, undefined, { headless: true }), 'headless: nothing');
  // The other tools keep their text.
  for (const rule of toolUseRules().filter((entry) => entry.id !== RULE)) {
    assert.match(toolUseNudgeFor('node /x/cli.mjs', rule.id), /If it is not installed: tell the user[\s\S]*`degraded: /, rule.id);
    assert.match(toolUseNudgeFor('node /x/cli.mjs', rule.id, undefined, { headless: true }), /carry `degraded: /, rule.id);
  }
});

// ------------------------------------------------------------------ the gate

const tool = (tool_name, tool_input = {}) => normalizePayload({ hook_event_name: 'PreToolUse', session_id: 's1', tool_name, tool_input });
const bash = (command) => tool('Bash', { command });
function play(events) {
  const skips = new Set(skippableIds().filter((id) => id !== RULE && !/sequential/.test(id)));
  let session = { ...emptySession('s1'), entrypoint_seen: true };
  const seen = { reminders: [], denials: [], closed: 0 };
  let now = Date.parse('2026-12-01T10:00:00Z');
  for (const event of events) {
    const result = decide(session, { ...event, skips }, (now += 1000));
    session = result.session;
    if (result.output?.kind === 'tool_use') seen.reminders.push(...(result.output.rules ?? [result.output.rule]));
    if (result.output?.kind === 'deny') seen.denials.push(JSON.stringify(result.output));
    seen.closed += result.history.length;
  }
  return seen;
}
const runOf = (complexity, calls = 20) => [
  bash(`llm-orchestrator run start --type INVESTIGATION --shards 1${complexity ? ` --complexity ${complexity}` : ''}`),
  ...Array.from({ length: calls }, (_, index) => bash(`make step-${index}`)),
  bash('llm-orchestrator run close'),
];

test('gate: a MODERATE run of twenty work calls closes without the tool, with no reminder and no hold', () => {
  for (const complexity of ['MODERATE', null]) assert.deepEqual(play(runOf(complexity)), { reminders: [], denials: [], closed: 1 }, String(complexity));
});

test('gate: a COMPLEX run is reminded once, never held for the tool, and closes without it', () => {
  const seen = play(runOf('COMPLEX', 40));
  assert.deepEqual(seen, { reminders: [RULE], denials: [], closed: 1 });
});

// ------------------------------------------------------------------ resolver and dispatch

const PROFILE = { facts: {}, languages: ['javascript'], frameworks: [], domains: [], commands: {} };
const entry = (id, kind, extra = {}) => ({ id, kind, capabilities: [RULE], status: 'callable', permission: 'read_only', scope: 'core', evidence: ['test'], limitations: [], ...extra });
/** The bundled registries with only the decision-note requirement in the core profile, so nothing else decides the result. */
const registryWith = (change = {}) => {
  const core = json('registries/core-profile.json');
  return { coreProfile: { ...core, requirements: core.requirements.filter((item) => item.id === RULE).map((item) => ({ ...item, ...change })) }, mappings: { mappings: [] } };
};
const plan = ({ entries = [], decisions = [], change, profile = PROFILE } = {}) => resolveCapabilities({
  profile, task: { type: 'FEATURE', nontrivial: true }, phase: 'planning', role: 'planner', inventory: { revision: 1, entries }, decisions, registry: registryWith(change),
});

test('resolver: with the tool missing, unknown, denied or declined nothing is blocked, degraded or left to report', () => {
  const declined = [{ capability: RULE, installation: 'declined' }];
  const cases = {
    missing: plan(),
    unknown: plan({ entries: [entry('sequential-thinking', 'mcp', { status: 'unknown', permission: 'unknown' })] }),
    denied: plan({ entries: [entry('sequential-thinking', 'mcp', { permission: 'denied' })] }),
    declined: plan({ decisions: declined }),
    'declined, native note': plan({ decisions: declined, entries: [entry('native-decision-checkpoints', 'native_tool')] }),
  };
  for (const [name, result] of Object.entries(cases)) {
    assert.equal(result.degraded, false, name);
    assert.deepEqual([result.gaps, result.warnings, result.unverified_acceptance, result.fallback_plan], [[], [], [], []], name);
    assert.ok(result.recommendations.every((item) => item.blocks === false), name);
    assert.ok(result.optional.some((item) => item.id === RULE), name);
    const contract = buildDispatchContract({ capabilityPlan: result, shard: { id: 'a', ownership: [], acceptance: [] }, projectEvidence: [], inventoryRevision: 1 });
    assert.deepEqual([contract.required_mcps, contract.degraded, contract.fallback_plan], [[], [], []], name);
    assert.deepEqual(validateDispatchEvidence({ contract, report: {}, parentEvidence: {} }).missing, [], name);
  }
  assert.ok(cases.missing.recommendations.some((item) => item.implementation === 'sequential-thinking' && item.installable), 'still offered, and installable');
  assert.deepEqual(cases.declined.recommendations, [], 'a declined tool is not offered again');
  assert.equal(cases.declined.bindings[RULE].implementation, 'manual-decision-checkpoints', 'a plain note stands in');
});

test('resolver: a project that makes the capability mandatory or required gets what it asked for', () => {
  const mandatory = plan({ change: { level: 'mandatory' } });
  assert.deepEqual(mandatory.gaps.map((gap) => [gap.capability, gap.status]), [[RULE, 'blocked_pending_user']]);
  assert.ok(mandatory.recommendations.some((item) => item.implementation === 'sequential-thinking' && item.blocks));
  assert.equal(plan({ change: { level: 'mandatory' }, decisions: [{ capability: RULE, installation: 'declined' }] }).degraded, true);
  for (const configured of [RULE, { id: RULE, acceptance: ['decision-evidence-checkpoint'] }]) {
    const required = plan({ profile: { ...PROFILE, required_capabilities: [configured] } });
    assert.ok(required.required.some((item) => item.id === RULE));
    assert.equal(required.degraded, true);
    assert.ok(required.recommendations.some((item) => item.implementation === 'sequential-thinking' && item.blocks), 'the tool to install is still named');
  }
});

// ------------------------------------------------------------------ install listing and adapters

test('first run and install listing: the tool is offered as recommended, never as a missing mandatory tool', async () => {
  const at = { home: await mkdtemp(join(tmpdir(), 'notes-home-')), env: {} };
  const project = await mkdtemp(join(tmpdir(), 'notes-project-'));
  assert.ok(!(await checkMandatoryTools(project, at)).some((row) => row.id === RULE));
  const row = (await checkRecommendedTools(project, at)).find((item) => item.id === RULE);
  assert.deepEqual([row.tool, row.applies, row.present], ['sequential-thinking', true, false]);
  assert.match(row.install_hint, /server-sequential-thinking@1\.0\.0/);
  for (const harness of ['claude', 'codex', 'opencode', 'kilo']) {
    const listed = (await missingTools(project, { harness, ...at })).filter((item) => item.id === 'sequential-thinking');
    assert.deepEqual(listed.map((item) => item.level), ['recommended'], harness);
  }
  const report = await runInit({ project, harnesses: ['claude'], skillsRoot: join(at.home, 'skills'), packageRoot: ROOT, stateRoot: join(at.home, 'state'), ...at });
  assert.ok(!report.missing_mandatory_tools.some((item) => item.id === RULE));
  assert.ok(report.recommended_tools.some((item) => item.id === RULE));
});

test('a declined or skipped decision-note tool is never called degraded; another tool still is', async () => {
  const at = { home: await mkdtemp(join(tmpdir(), 'notes-home-')), env: {} };
  const project = await mkdtemp(join(tmpdir(), 'notes-project-'));
  const missing = await missingTools(project, { harness: 'claude', ...at });
  const note = missing.filter((tool) => tool.id === 'sequential-thinking');
  const alone = missingToolsBrief(note, 'cli', 'claude');
  assert.match(alone, /tools skip <tool>/);
  assert.doesNotMatch(alone, /degraded/);
  assert.match(missingToolsBrief(missing, 'cli', 'claude'), /declared degraded mode \(not for sequential-thinking: a plain note does the same\)/);
  assert.match(missingToolsBrief(missing.filter((tool) => tool.id === 'context7'), 'cli', 'claude'), /work in declared degraded mode\.$/);
  const skip = (tool) => JSON.parse(execFileSync(process.execPath, [join(ROOT, 'bin/llm-orchestrator.mjs'), 'tools', 'skip', tool, '--project', project],
    { encoding: 'utf8', env: { ...process.env, LLM_ORCHESTRATOR_STATE: join(at.home, 'state') } }));
  for (const name of ['sequential-thinking', RULE]) assert.equal('declare' in skip(name), false, name);
  assert.equal(skip('serena').declare, 'degraded: serena');
});

test('rendered adapters of the four harnesses: the tool is not on the mandatory checklist and a missing one is no gap', () => {
  for (const harness of ['claude', 'codex', 'opencode', 'kilo']) {
    const { files } = renderAdapter({ harness, capabilities: [], installMode: 'external', existingFiles: {} });
    for (const { path, content } of files) {
      assert.doesNotMatch(content, /^\d+\..*(?:sequential.?thinking|reasoning\.checkpoints)/im, `${harness} ${path}`);
      assert.doesNotMatch(content, /distil/i, `${harness} ${path}`);
      if (/sequential.?thinking/i.test(content) && /agents?\//.test(path)) assert.match(content, /`sequential-thinking`: optional[^\n]*no gap/, `${harness} ${path}`);
    }
  }
});
