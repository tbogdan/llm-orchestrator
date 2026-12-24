// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// Group 10, writer 2, the class-level step of the gate-message audit (G1..G9): every command the gate prints in a refusal
// or a nudge runs as printed. Each placeholder is filled only with a value the message itself lists (`<a|b>` alternatives,
// the `phase: roles` list of a dispatch, the areas, tools or types it names); the run's own type and harness stand in for
// `<TYPE>` and `<harness>` where the message names none, as the session knows them. The filled command then goes through
// the real CLI (`bin/llm-orchestrator.mjs`) in a temporary project, state root and home, on all four harnesses, and the
// parser must not reject it. A state answer (no run open, no such card) is not a rejection; a dispatch must succeed.
import './state-preload.mjs';
import { FULL } from './full-suite.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import * as gate from '../lib/flow-gate.mjs';
import { toolRequiredFor, toolUseNudgeFor, toolUseRules } from '../lib/tool-use.mjs';
import { AREAS, flowPhases, TASK_TYPES } from '../lib/vocabulary.mjs';

const run = promisify(execFile);
const BIN = fileURLToPath(new URL('../bin/llm-orchestrator.mjs', import.meta.url));
const CLI = `node "${BIN}"`;
const HARNESSES = ['claude', 'codex', 'opencode', 'kilo'];
// The runs a reviewer is owed in: the only ones told about a review.
const REVIEWED = ['FEATURE', 'BUG_FIX', 'REFACTOR'];
const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('LLM_ORCHESTRATOR_') && !name.startsWith('CLAUDE')));

// The first line of a parser's rejection: a usage text, an unknown value or option, a missing or required value.
const REJECTED = /^(Usage|Unknown|Missing value|.*\bneeds --|.*\bis required\b|.*\bnot a number\b|Invalid)/i;
// A mention of a subcommand, not a command to run: `dispatch` and `report` named alone, or a command with its middle elided.
const MENTION = (args) => (args.length === 1 && ['dispatch', 'report'].includes(args[0])) || args.includes('...') || args.includes('…');
// Free text a placeholder asks for: any words do.
const FREE = /^(reason|why|title|what state|what failed|the user's reason|frontier model id|snapshot|n|a,b|id|level)$/;

/** Every refusal `denialFor` gives, read from its source so that a new one is covered without editing this test. */
async function refusalKinds() {
  const source = await readFile(fileURLToPath(new URL('../lib/flow-gate.mjs', import.meta.url)), 'utf8');
  const body = source.slice(source.indexOf('function refusalFor('), source.indexOf('    default:', source.indexOf('function refusalFor(')));
  return [...body.matchAll(/case '([a-z_]+)':/g)].map((match) => match[1]);
}

/** Every refusal and nudge of a run of `type` on `harness`, with the details each one reads. */
async function messages(type, harness) {
  const flow = flowPhases(type);
  const decision = { type, phase: flow[0].phase, role: flow[0].roles?.[0] ?? 'orchestrator', level: 'COMPLEX', source: 'request', signals: 'interfaces' };
  const base = {
    harness, claudePlugin: true, type, taskType: type, review: REVIEWED.includes(type) ? type : null, cards: [{ id: 'c1' }, { id: 'c1', scope: 'global' }], decision, tdd: { dispatched: false, started: false }, topic: 't1', session: 's1',
    needsSkill: true, surfaces: ['safari'], role: 'backend-fixer', printed: 'sonnet', shards: 2, rule: toolUseRules()[0].id, missing: toolUseRules().map((rule) => rule.id),
    grew: 'files', request: '/p/.orchestrator-run/request-x.md', capture: true, cleared: 'Write', delegates: true,
  };
  const variants = [{}, { unexecuted: true }, { spent: true }, { first: { family: 'sonnet', tier: 'S' } }, { passed: 'opus' }, { noLight: true }, { load: true },
    { starting: true }, { owed: true }, { resumed: true }, { resumed: true, ambiguous: true }, { needsSkill: false }, { capture: false, review: null }];
  const list = [];
  // `delegate` is said only in the runs that delegate their change.
  const kinds = (await refusalKinds()).filter((why) => why !== 'delegate' || REVIEWED.includes(type));
  for (const why of [...kinds, 'no_run', 'unrouted']) for (const variant of variants) list.push([`denial ${why}`, gate.denialFor(CLI, why, { ...base, ...variant })]);
  list.push(
    ['nudge', gate.nudgeFor(CLI)], ['nudge load', gate.nudgeFor(CLI, { loadEntrypoint: true })], ['entrypoint', gate.entrypointNoticeFor(CLI)],
    ['resume', gate.resumeNoticeFor(CLI, { taskType: type, planned: 2 })], ['resume light', gate.resumeNoticeFor(CLI, { light: true, taskType: type })],
    ['dispatch nudge', gate.dispatchNudgeFor(CLI, 2, type, false, harness)], ['dispatch nudge delegating', gate.dispatchNudgeFor(CLI, 2, type, true, harness)],
    ['dispatch follow-up', gate.dispatchFollowupFor(CLI, 2, type, harness)], ['routing nudge', gate.routingNudgeFor(CLI, type, harness)],
    ['routing refusal', gate.routingDenialFor(CLI, { taskType: type, harness })], ['routing refusal no run', gate.routingDenialFor(CLI, { noRun: true })],
    ['close', gate.closeNudgeFor(CLI)], ['close light', gate.closeNudgeFor(CLI, { light: true })], ['close short', gate.closeNudgeFor(CLI, { short: true })],
    ['headless', gate.headlessNoteFor(CLI, [{ id: 'serena' }])], ['short flow', gate.shortFlowNoteFor(CLI)], ['continue', gate.continueNudgeFor(CLI)],
    ['overreach', gate.overreachNudgeFor(CLI)], ['overreach work', gate.overreachWorkNudgeFor(CLI)], ['overreach live', gate.overreachLiveNudgeFor(CLI)],
    ...(REVIEWED.includes(type) ? [['review due', gate.reviewDueFor(CLI, type)], ['review due unexecuted', gate.reviewDueFor(CLI, type, true)]] : []),
    ['unreviewed stop', gate.unreviewedStopFor(CLI, false)], ['unreviewed stop unexecuted', gate.unreviewedStopFor(CLI, true)],
    ['resumed reviewer', gate.resumedReviewerFor(CLI, { taskType: type })], ['resumed reviewer unknown', gate.resumedReviewerFor(CLI, { known: false, taskType: type })],
    ['ask', gate.askNativelyFor()], ['advisor released', gate.advisorReleasedFor(CLI)],
    ...['files', 'complexity', 'area', 'risk'].map((why) => [`short flow ended ${why}`, gate.shortFlowEndedFor(CLI, why)]),
    ...['files', 'calls', 'subagent', 'risk'].map((why) => [`light escalation ${why}`, gate.lightEscalationFor(CLI, why)]),
    ...['new_topic', 'owes_review', 'long_run', 'retype'].map((kind) => [`lifecycle ${kind}`, gate.lifecycleNoteFor(CLI, { kind, type, hours: 30 })]),
    ...toolUseRules().flatMap((rule) => [[`tool required ${rule.id}`, toolRequiredFor(CLI, rule.id)], [`tool nudge ${rule.id}`, toolUseNudgeFor(CLI, rule.id)],
      [`tool nudge headless ${rule.id}`, toolUseNudgeFor(CLI, rule.id, undefined, { headless: true })]]),
  );
  return list.filter(([, text]) => typeof text === 'string' && text);
}

/** The commands a message prints: each code span that runs this package, with the environment words in front of it. */
function printed(text) {
  const spans = [...text.matchAll(/`((?:[A-Z_]+=\S+ )*)node "([^"]+)"((?: [^`]*)?)`/g)].filter((match) => match[2] === BIN);
  return spans.map((match) => ({ env: match[1].trim(), words: (match[3].match(/(?:"[^"]*"|'[^']*'|<[^>]*>|[^\s"'<])+/g) ?? []).map((word) => word.replace(/^(["'])(.*)\1$/, '$2')) }));
}

/** The `phase: roles` pairs a message lists for a dispatch, or none. */
const seatsOf = (text) => {
  const list = /\(phase: roles — ([^)]*)\)/.exec(text)?.[1];
  return list ? list.split('; ').flatMap((entry) => {
    const [phase, roles] = entry.split(': ');
    return roles ? roles.split(', ').map((role) => [phase, role]) : [];
  }) : [];
};

/** Every way to fill one printed command from what its message lists; throws on a placeholder it lists nothing for. */
function fillings(command, text, { type, harness }) {
  const listed = (values) => values.filter((value) => new RegExp(`(?<![\\w-])${value}(?![\\w-])`).test(text.replace(/`[^`]*`/g, ' ')));
  const pairs = seatsOf(text);
  const choices = command.words.map((word) => {
    if (!/<[^>]+>|\|/.test(word)) return [word];
    const holder = /<([^>]+)>/.exec(word);
    const inner = holder ? holder[1] : word;
    const fill = (value) => (holder ? word.replace(holder[0], value) : value);
    if (inner.includes('|')) {
      const options = inner.split('|').filter((option) => option && option !== '…').flatMap((option) => (option === 'area' ? listed(AREAS) : option === 'claude-code' ? [] : [option]));
      if (options.length === 0) throw new Error(`nothing listed for ${word}`);
      return options.map(fill);
    }
    if (inner === 'phase' || inner === 'role') {
      if (pairs.length === 0) throw new Error(`no phases listed for ${word}`);
      return pairs.map(([phase, role]) => fill(inner === 'phase' ? phase : role));
    }
    if (inner === 'TYPE') return [fill(listed(TASK_TYPES).includes(type) || listed(TASK_TYPES).length === 0 ? type : listed(TASK_TYPES)[0])];
    if (inner === 'harness') return [fill(harness)];
    if (inner === 'area') {
      const areas = listed(AREAS);
      if (areas.length === 0) throw new Error(`no areas listed for ${word}`);
      return [fill(areas[0])];
    }
    if (inner === 'tool') {
      const tools = listed(['serena', 'mempalace', 'context7', 'sequential-thinking', 'exa']);
      if (tools.length === 0) throw new Error(`no tool listed for ${word}`);
      return [fill(tools[0])];
    }
    if (/\.md$/i.test(inner)) return [fill('card.md')];
    if (FREE.test(inner) || /\s/.test(inner)) return [fill(inner === 'n' ? '1' : inner === 'a,b' ? 'a,b' : inner === 'id' ? 'c1' : inner === 'level' ? 'MODERATE' : 'free text')];
    throw new Error(`unknown placeholder ${word}`);
  });
  // The phase and the role of a dispatch go together: one filling per listed pair, the other choices cycled beside it.
  const count = Math.max(...choices.map((options) => options.length));
  return Array.from({ length: count }, (_, index) => command.words.map((_word, at) => {
    const options = choices[at];
    return options[Math.min(index, options.length - 1)];
  }));
}

async function sandbox(t) {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'printed-')));
  t.after(() => rm(base, { recursive: true, force: true }));
  const project = join(base, 'project');
  await mkdir(join(project, '.git'), { recursive: true });
  await writeFile(join(project, 'card.md'), '## When\nx\n## Steps\nx\n## Traps\nx\n## Verify\nx\n');
  await writeFile(join(project, 'PACKET.md'), 'decision packet\n');
  return { base, project };
}

test('invariant: every command a refusal or nudge prints runs through the CLI as printed, its placeholders filled from the message, on all four harnesses', async (t) => {
  const { base, project } = await sandbox(t);
  const jobs = new Map();
  const problems = [];
  for (const harness of HARNESSES) {
    for (const type of TASK_TYPES) {
      for (const [label, text] of await messages(type, harness)) {
        for (const command of printed(text)) {
          if (MENTION(command.words)) continue;
          let filled;
          try {
            filled = fillings(command, text, { type, harness });
          } catch (error) {
            problems.push(`${harness} ${type} ${label}: ${error.message} in \`${command.words.join(' ')}\``);
            continue;
          }
          for (let args of filled) {
            // What would act outside the sandbox is run in its asking form: no install, no model call.
            if (args[0] === 'tools' && args[1] === 'install') args = args.filter((word) => word !== '--yes');
            if (args[0] === 'strategy' && args[1] === 'advisor') args = args.filter((word) => word !== '--run');
            if (args[0] === 'dispatch') args = [...args, '--dry-run', ...(args.includes('--harness') ? [] : ['--harness', harness])];
            const env = Object.fromEntries(command.env.split(/\s+/).filter(Boolean).map((pair) => pair.split('=')));
            const key = JSON.stringify([args, env]);
            if (!jobs.has(key)) jobs.set(key, { args, env, where: `${harness} ${type} ${label}` });
          }
        }
      }
    }
  }
  assert.deepEqual([...new Set(problems)], [], 'every placeholder is filled from what its message lists');
  assert.ok(jobs.size > 50, `${jobs.size} commands`);
  // Every message is checked for its placeholders above; `npm test` runs one command in three.
  const queue = [...jobs.values()].filter((_, index) => FULL || index % 3 === 0);
  const results = [];
  const worker = async () => {
    for (let job = queue.shift(); job; job = queue.shift()) {
      const env = { ...cleanEnv(), HOME: base, LLM_ORCHESTRATOR_STATE: join(base, 'state'), LLM_ORCHESTRATOR_SESSION: 's1', ...job.env };
      const out = await run(process.execPath, [BIN, ...job.args], { cwd: project, env, encoding: 'utf8' }).then((result) => ({ code: 0, ...result }), (error) => ({ code: error.code, stdout: error.stdout, stderr: error.stderr }));
      results.push({ ...job, ...out });
    }
  };
  await Promise.all(Array.from({ length: 8 }, worker));
  const rejected = results.filter((result) => REJECTED.test(String(result.stderr ?? '').trim()) || (result.args[0] === 'dispatch' && result.code !== 0))
    .map((result) => `${result.where}: \`${result.args.join(' ')}\` → ${String(result.stderr).trim().split('\n')[0].slice(0, 200)}`);
  assert.deepEqual(rejected, []);
});
