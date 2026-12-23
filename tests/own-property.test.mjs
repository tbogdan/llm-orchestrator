// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// RED-phase spec, work-item ownership redesign (advisor strategy card s-cfdf0faaa6, step 8): ONE model-based property test.
// The rule: an item blocks (the Stop work-items block, the `run close` refusal) only the session whose key it carries
// (`item.session === sessionKey(event.session)`); unkeyed items and other sessions' items are visible and never block.
// A seeded PRNG draws random sequences over two hooked sessions (s1, s2) in one temporary project: real prompts (two topics, so a
// rotation can happen), reads, writing subagent starts (own work), `todo add` keyed to the acting session (the prefixed command,
// seen by the hook first), keyed to a session that never runs (s3), and unkeyed (the CLI outside hooks), `todo done|drop|handoff`,
// `run start` typed / light / trivial (a start over an open run replaces it), rotation (`signal --prompt-kind new`), `run close`,
// turn ends (finished, a question to the user, LLM_ORCHESTRATOR_NO_CONTINUE=1). Each step goes through the real gate
// (`handleHook`) and, when the gate lets it through, the real library behind the CLI command.
// A tiny pure reference (`expected*` below) says what the rule demands; the run fails on the first step where the gate differs:
//   P1  a session is never blocked (Stop block or close refusal) by an item that does not carry its key, and nothing the gate says
//       claims an item is held over ("carries over", "still need it settled");
//   P2  every block is cleared by `todo done|drop|handoff` run from the blocked session (the gate never refuses those commands, and the
//       same Stop / close right after is not blocked); a task can always be cleared by done or drop;
//   P3  a session with own open items and own work is blocked at most MAX_STOP_CONTINUES times per prompt unless the open set changes,
//       and is blocked whenever the reference says it must be (the allowance is the only bound);
//   P4  the gate never throws.
// The lifecycle facts the rule does not decide (is a run open for the session, did this prompt do own work) are read from the
// gate's own session file before each turn end and close: the property is about WHICH items block, not about run lifecycle.
// SEQUENCES is a constant sized so the file stays well under 60 s on a laptop; OWN_PROPERTY_SEQUENCES overrides it, OWN_PROPERTY_SEED
// replays one seed with its step log.
import './state-preload.mjs';
import { FULL } from './full-suite.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { availableParallelism, tmpdir } from 'node:os';
import { join } from 'node:path';
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads';

import { closeRunTask, openRunTask } from '../lib/budget.mjs';
import { applyPromptKind, handleHook, MAX_STOP_CONTINUES } from '../lib/flow-gate.mjs';
import { sessionKey } from '../lib/request-file.mjs';
import { sessionFileName } from '../lib/session-signals.mjs';
import { addItem, doneItem, dropItem, handoffItem } from '../lib/todo.mjs';
import { skippableIds } from '../lib/tool-use.mjs';

const SEQUENCES = Number(process.env.OWN_PROPERTY_SEQUENCES) || (FULL ? 1000 : 150);
const ONLY_SEED = process.env.OWN_PROPERTY_SEED ? Number(process.env.OWN_PROPERTY_SEED) : null;
/** Steps per sequence, drawn in this range. */
const MIN_STEPS = 12;
const MAX_STEPS = 26;
/** Open or handed-off items kept at most, so every block names its whole set (the gate shows five titles). */
const MAX_WAITING = 5;
/** Sequences run side by side in one thread (each waits on files part of the time). */
const LANES = 4;
const T0 = Date.parse('2026-12-09T10:00:00Z');
const SKIPS = skippableIds().join(',');
const SESSIONS = ['s1', 's2'];
/** Two topics with no content word in common, so a prompt of the other one is a suspected new task (a rotation). */
const TOPICS = [
  ['fix the checkout total rounding in the cart', 'the cart rounding is still off for the checkout total'],
  ['rewrite the invoice renderer for the billing emails', 'the billing emails renderer should also show invoice numbers'],
];
const FINISHED = 'Done. All 300 tests pass.';
const QUESTION = 'Which do you prefer: option A keeps the old format, option B converts it?';
const WORK_ITEMS = /Work items are still open/;
const OPEN_ITEMS = /Open work items/;
const HELD_CLAIM = /carr(y|ies|ied) over|still need (it|them) settled/i;

// The CLI is called in-process: `addItem` reads the session key from process.env, so no key may leak in from the shell that runs the
// tests, and keyed adds of concurrent sequences take turns on it.
for (const name of ['LLM_ORCHESTRATOR_SESSION', 'CLAUDE_CODE_SESSION_ID', 'CLAUDE_SESSION_ID']) delete process.env[name];
let envTurn = Promise.resolve();
function withSessionEnv(session, work) {
  const run = envTurn.then(async () => {
    if (session) process.env.LLM_ORCHESTRATOR_SESSION = session; else delete process.env.LLM_ORCHESTRATOR_SESSION;
    try { return await work(); } finally { delete process.env.LLM_ORCHESTRATOR_SESSION; }
  });
  envTurn = run.catch(() => {});
  return run;
}

/** mulberry32: a small seeded PRNG, the same numbers for the same seed on every platform. */
function prng(seed) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return { next, int: (n) => Math.floor(next() * n), pick: (list) => list[Math.floor(next() * list.length)], chance: (p) => next() < p };
}

const refusal = (answer) => (answer?.hookSpecificOutput?.permissionDecision === 'deny' ? answer.hookSpecificOutput.permissionDecisionReason : null);
const blockReason = (answer) => (answer?.decision === 'block' ? String(answer.reason ?? '') : null);
const namedIds = (text) => [...String(text).matchAll(/\b(t\d+) "/g)].map((match) => match[1]);

// ------------------------------------------------------------------ the reference: what the one rule demands

/** The items that block `session`: open, carrying its key. In the order they were added (the order the gate lists them). */
const ownOpen = (model, session) => model.items.filter((item) => item.status === 'open' && item.key === sessionKey(session)).map((item) => item.id);

/** Turn end of `session`: does the rule demand the work-items block, and with which set? Mutates nothing. */
function expectedStop(model, session, { eligible }) {
  const set = ownOpen(model, session);
  const own = model.allowance[session];
  const key = set.join(',');
  // The allowance comes back when the open set differs from the set of the last block (MAX_STOP_CONTINUES per prompt otherwise).
  const count = eligible && set.length > 0 && own.set !== undefined && own.set !== key ? 0 : own.count;
  return { block: eligible && set.length > 0 && count < MAX_STOP_CONTINUES, set, key, count };
}

/** `run close` of `session`: refused for its own open items, and only for them, while it has a run. */
const expectedClose = (model, session, { hasRun }) => ({ refuse: hasRun && ownOpen(model, session).length > 0, set: ownOpen(model, session) });

// ------------------------------------------------------------------ one sequence

async function sequence(seed, { log = null } = {}) {
  const rand = prng(seed);
  const base = await realpath(await mkdtemp(join(tmpdir(), 'own-prop-')));
  const project = join(base, 'project');
  const home = join(base, 'home');
  const state = join(base, 'state');
  for (const directory of [join(project, '.git'), home, state]) await mkdir(directory, { recursive: true });
  let at = T0;
  const model = {
    items: [],
    allowance: Object.fromEntries(SESSIONS.map((session) => [session, { count: 0, set: undefined }])),
    loaded: new Set(),
    topic: Object.fromEntries(SESSIONS.map((session) => [session, 0])),
  };
  const steps = [];
  const stats = { blocks: 0, refusals: 0, rotations: 0, starts: 0, settled: 0, unkeyed: 0, foreign: 0 };
  const fail = (property, detail) => {
    const error = new Error(`${property} (seed ${seed}, step ${steps.length}): ${detail}\n  steps: ${steps.slice(-14).join(' | ')}`);
    error.property = property;
    throw error;
  };
  const hook = async (session, payload, env = {}) => {
    try {
      const answer = await handleHook({
        payload: { session_id: session, cwd: project, ...payload }, project,
        env: { LLM_ORCHESTRATOR_STATE: state, LLM_ORCHESTRATOR_SKIP_TOOLS: SKIPS, ...env }, home, now: (at += 2000),
      });
      const text = JSON.stringify(answer ?? null);
      if (HELD_CLAIM.test(text)) fail('P1', `the gate claims an item is held over: ${text.slice(0, 240)}`);
      return answer;
    } catch (error) {
      if (error.property) throw error;
      return fail('P4', `handleHook threw on ${payload.hook_event_name}: ${error.stack?.split('\n').slice(0, 3).join(' ')}`);
    }
  };
  const shell = (session, command) => hook(session, { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command } });
  const sessionState = async (session) => JSON.parse(await readFile(join(project, '.orchestrator-run', 'sessions', sessionFileName(session)), 'utf8').catch(() => 'null')) ?? {};
  const waiting = () => model.items.filter((item) => item.status === 'open' || item.status === 'handoff');
  const step = (text) => { steps.push(text); log?.(text); };

  /**
   * `todo done|drop|handoff` of one item, from `session`: the gate must let it through (P2), then the CLI's library settles it.
   * Another session's item is refused without `--other-session` and left as it was; with the flag it is settled.
   */
  const settle = async (session, id, how) => {
    const item = model.items.find((entry) => entry.id === id);
    const action = how ?? (item.kind === 'task' ? rand.pick(['done', 'drop']) : rand.pick(['done', 'drop', 'handoff']));
    const foreign = item.key !== null && item.key !== sessionKey(session);
    const flag = `${action === 'done' ? `--evidence "checked"` : `--reason "not needed"`}${foreign ? ' --other-session' : ''}`;
    const answer = await shell(session, `llm-orchestrator todo ${action} ${id} ${flag}`);
    if (refusal(answer)) fail('P2', `\`todo ${action} ${id}\` from ${session} is refused: ${refusal(answer).slice(0, 200)}`);
    const apply = (otherSession) => {
      if (action === 'done') return doneItem(project, id, { evidence: 'checked', otherSession });
      if (action === 'drop') return dropItem(project, id, { reason: 'not needed', otherSession });
      return handoffItem(project, id, { owner: 'user', reason: 'the user approves the production change', otherSession });
    };
    await withSessionEnv(session, async () => {
      if (foreign) {
        const without = await apply(false).then(() => null, (error) => error.message);
        if (!/belongs to another session/.test(without ?? '')) fail('P2', `${session} ${action} ${id} of another session without --other-session: ${without ?? 'settled'}`);
        stats.refused_foreign = (stats.refused_foreign ?? 0) + 1;
      }
      await apply(foreign);
    });
    item.status = { done: 'done', drop: 'dropped', handoff: 'handoff' }[action];
    stats.settled += 1;
    step(`${session} ${action} ${id}`);
  };

  /** Check a block's named set against the rule; returns the ids named. */
  const checkNamed = (session, text, what) => {
    const named = namedIds(text);
    const foreign = named.filter((id) => !ownOpen(model, session).includes(id));
    if (foreign.length > 0) {
      const describe = foreign.map((id) => { const item = model.items.find((entry) => entry.id === id); return `${id} ${item?.title} (key ${item?.key ?? 'none'}, ${item?.status})`; });
      fail('P1', `${session} ${what} by items that do not carry its key: ${describe.join('; ')}`);
    }
    return named;
  };

  const ops = {
    prompt: async (session, { flip = rand.chance(0.3) } = {}) => {
      // Mostly the session's current topic; sometimes the other one (a suspected new task).
      if (flip) model.topic[session] = 1 - model.topic[session];
      const text = rand.pick(TOPICS[model.topic[session]]);
      const before = await sessionState(session);
      const answer = await hook(session, { hook_event_name: 'UserPromptSubmit', prompt: text });
      Object.assign(model.allowance[session], { count: 0, set: undefined });
      step(`${session} prompt[${model.topic[session]}]`);
      // Visible: every waiting item (open or handed off, any key) is listed in the intake nudge of a real request, unless the
      // session's own trivial run is open (it closes at the turn end; the gate does not nudge it).
      const said = answer?.hookSpecificOutput?.additionalContext ?? '';
      if (!before.run?.trivial && /work items are waiting/.test(said)) {
        for (const item of waiting()) if (!said.includes(`${item.id} "${item.title}"`)) fail('P1-visible', `the intake nudge of ${session} hides ${item.id} ${item.title}`);
      } else if (!before.run?.trivial && waiting().length > 0) fail('P1-visible', `${session}'s real request gets no intake nudge while ${waiting().length} items wait`);
      if (!model.loaded.has(session)) {
        model.loaded.add(session);
        await hook(session, { hook_event_name: 'PreToolUse', tool_name: 'Skill', tool_input: { skill: 'orchestrate-core' } });
      }
    },
    read: async (session) => {
      await hook(session, { hook_event_name: 'PreToolUse', tool_name: 'Read', tool_input: { file_path: join(project, 'notes.txt') } });
      step(`${session} read`);
    },
    work: async (session) => {
      await hook(session, { hook_event_name: 'SubagentStart', agent_id: `a-${session}-${steps.length}`, agent_type: 'llm-orchestrator:backend-fixer' });
      model.allowance[session].count = 0;
      step(`${session} work`);
    },
    add: async (session) => {
      if (waiting().length >= MAX_WAITING) return ops.read(session);
      const roll = rand.next();
      const owner = roll < 0.5 ? session : roll < 0.7 ? 's3' : null;
      const kind = rand.chance(0.3) ? 'task' : 'finding';
      const title = `${owner ? `k-${owner}` : 'u'}-${model.items.length + 1}`;
      const args = `--kind ${kind} --title "${title}"${kind === 'task' ? ' --impact none' : ''}`;
      // A keyed add of the acting session is the prefixed command, seen by the gate; the others are the CLI outside hooks.
      if (owner === session) {
        const answer = await shell(session, `LLM_ORCHESTRATOR_SESSION=${session} llm-orchestrator todo add ${args}`);
        if (refusal(answer)) fail('P2', `the prefixed \`todo add\` of ${session} is refused: ${refusal(answer).slice(0, 200)}`);
      }
      const item = await withSessionEnv(owner, () => addItem(project, { kind, title, impact: kind === 'task' ? 'none' : undefined }));
      model.items.push({ id: item.id, kind, title, status: 'open', key: owner ? sessionKey(owner) : null });
      if (!owner) stats.unkeyed += 1; else if (owner !== session) stats.foreign += 1;
      if ((item.session ?? null) !== (owner ? sessionKey(owner) : null)) fail('P2', `the item ${item.id} stores key ${item.session} for owner ${owner}`);
      step(`${owner ?? 'cli'} add ${item.id} ${title} (${kind})`);
    },
    settleOne: async (session) => {
      const list = waiting();
      if (list.length === 0) return ops.read(session);
      await settle(session, rand.pick(list).id);
    },
    start: async (session) => {
      const args = rand.pick([['--type', 'INVESTIGATION', '--shards', '1'], ['--type', 'CONFIG', '--shards', '1'], ['--light', '--type', 'BUG_FIX'], ['--trivial', '"typo"']]);
      const answer = await shell(session, `llm-orchestrator run start ${args.join(' ')}`);
      if (!refusal(answer)) { await openRunTask(project); stats.starts += 1; }
      step(`${session} start ${args.join(' ')}${refusal(answer) ? ' (refused)' : ''}`);
    },
    rotate: async (session) => {
      // A request on the other topic while the session's run is open, then the model's answer that it is a new task.
      if ((await sessionState(session)).run) await ops.prompt(session, { flip: true });
      const answer = await shell(session, 'llm-orchestrator signal --prompt-kind new');
      let rotated = false;
      if (!refusal(answer)) rotated = Boolean((await applyPromptKind(project, { session, kind: 'new', now: (at += 2000), env: { LLM_ORCHESTRATOR_STATE: state }, home }).catch(() => ({}))).rotated);
      if (rotated) stats.rotations += 1;
      step(`${session} signal new${rotated ? ' (rotated)' : ''}`);
    },
    close: async (session) => {
      const facts = await sessionState(session);
      const expected = expectedClose(model, session, { hasRun: Boolean(facts.run) });
      const answer = await shell(session, 'llm-orchestrator run close');
      const reason = refusal(answer) ?? '';
      step(`${session} close${reason ? ` (refused${OPEN_ITEMS.test(reason) ? ': items' : ''})` : ''}`);
      if (OPEN_ITEMS.test(reason)) {
        stats.refusals += 1;
        checkNamed(session, reason.slice(reason.search(OPEN_ITEMS)), 'has its close refused');
        if (!expected.refuse) fail('P1', `${session}'s close is refused for items while the rule holds none against it`);
        // P2: the blocked session settles every item named, and the same close is then not refused for items.
        if (rand.chance(0.6)) {
          for (const id of namedIds(reason.slice(reason.search(OPEN_ITEMS)))) await settle(session, id);
          const again = refusal(await shell(session, 'llm-orchestrator run close')) ?? '';
          step(`${session} close again${again ? ' (refused)' : ''}`);
          if (OPEN_ITEMS.test(again)) fail('P2', `${session}'s close is still refused for items after it settled them: ${again.slice(0, 200)}`);
          if (!again) await closeRunTask(project);
        }
        return;
      }
      if (expected.refuse && !reason) fail('P3', `${session}'s close goes through while its own items ${expected.set.join(', ')} are open`);
      if (!reason) await closeRunTask(project);
    },
    stop: async (session) => {
      const asks = rand.chance(0.15);
      const quiet = !asks && rand.chance(0.1);
      const facts = await sessionState(session);
      const eligible = !asks && !quiet && Boolean(facts.run || facts.prompt_work);
      const expected = expectedStop(model, session, { eligible });
      const answer = await hook(session, { hook_event_name: 'Stop', last_assistant_message: asks ? QUESTION : FINISHED }, quiet ? { LLM_ORCHESTRATOR_NO_CONTINUE: '1' } : {});
      const reason = blockReason(answer);
      const todo = reason !== null && WORK_ITEMS.test(reason);
      step(`${session} stop${asks ? ' (asks)' : quiet ? ' (no-continue)' : ''} → ${todo ? `todo[${namedIds(reason).join(',')}]` : reason !== null ? 'other block' : 'allow'} (ref ${expected.block ? `todo[${expected.key}]` : 'allow'})`);
      const own = model.allowance[session];
      if (eligible && expected.set.length > 0) own.count = expected.count;
      if (todo) {
        const named = checkNamed(session, reason, 'is blocked at the turn end');
        if (!expected.block) fail('P3', `${session} is blocked ${own.count + 1} times in a prompt by the same set ${named.join(',')} (max ${MAX_STOP_CONTINUES}), or blocked when not eligible`);
        if (named.join(',') !== expected.key) fail('P1', `${session} is blocked by ${named.join(',')}; its own open items are ${expected.key}`);
        own.count += 1;
        own.set = expected.key;
        stats.blocks += 1;
        // P2: settle everything named from the blocked session; the next turn end is not blocked for items.
        if (rand.chance(0.6)) {
          for (const id of named) await settle(session, id);
          const again = blockReason(await hook(session, { hook_event_name: 'Stop', last_assistant_message: FINISHED }));
          step(`${session} stop again → ${again !== null && WORK_ITEMS.test(again) ? 'todo' : 'no todo'}`);
          if (again !== null && WORK_ITEMS.test(again)) fail('P2', `${session} is still blocked after it settled ${named.join(',')}: ${again.slice(0, 160)}`);
        }
      } else if (expected.block && reason === null) {
        fail('P3', `${session} is not blocked although its own items ${expected.key} are open, it is eligible (run ${Boolean(facts.run)}, own work ${Boolean(facts.prompt_work)}) and the allowance is ${expected.count}/${MAX_STOP_CONTINUES}`);
      }
    },
  };
  const WEIGHTS = [['prompt', 3], ['read', 2], ['work', 3], ['add', 5], ['settleOne', 2], ['start', 3], ['rotate', 2], ['close', 3], ['stop', 6]];
  const total = WEIGHTS.reduce((sum, [, weight]) => sum + weight, 0);
  const draw = () => {
    let roll = rand.next() * total;
    for (const [name, weight] of WEIGHTS) { roll -= weight; if (roll < 0) return name; }
    return 'stop';
  };
  try {
    // Every session starts with a real request: the gate knows a session from its first prompt.
    for (const session of SESSIONS) await ops.prompt(session);
    const length = MIN_STEPS + rand.int(MAX_STEPS - MIN_STEPS + 1);
    for (let index = 0; index < length; index += 1) await ops[draw()](rand.pick(SESSIONS));
    // Each sequence ends with both sessions doing own work and ending the turn: the case the rule is for.
    for (const session of SESSIONS) { await ops.work(session); await ops.stop(session); }
  } finally {
    await rm(base, { recursive: true, force: true });
  }
  return { steps: steps.length, stats };
}

/** Run `seeds` in this thread, a few at a time (the gate waits on files); stop early after three failures. */
async function runSeeds(seeds, { log = null } = {}) {
  const failures = [];
  const totals = { sequences: 0, steps: 0 };
  const queue = [...seeds];
  const lane = async () => {
    for (let seed = queue.shift(); seed !== undefined && failures.length < 3; seed = queue.shift()) {
      try {
        const { steps, stats } = await sequence(seed, { log });
        totals.sequences += 1;
        totals.steps += steps;
        for (const [name, value] of Object.entries(stats)) totals[name] = (totals[name] ?? 0) + value;
      } catch (error) {
        failures.push({ property: error.property ?? 'P4', message: error.message });
      }
    }
  };
  await Promise.all(Array.from({ length: log ? 1 : LANES }, lane));
  return { failures, totals };
}

if (!isMainThread) {
  // A worker thread: its share of the seeds, reported back to the test.
  parentPort.postMessage(await runSeeds(workerData.seeds));
} else {
  test(`work-item ownership: ${ONLY_SEED === null ? SEQUENCES : 1} random sequences over two sessions keep P1 (no foreign/unkeyed block), P2 (no deadlock), P3 (bounded, complete), P4 (no throw)`, async () => {
    const started = Date.now();
    let results;
    if (ONLY_SEED !== null) results = [await runSeeds([ONLY_SEED], { log: (line) => console.log(line) })];
    else {
      // The sequences are CPU-bound in the gate: one worker thread per core (each has its own process.env), seeds dealt round-robin.
      const threads = Math.max(1, Math.min(8, availableParallelism() - 1));
      const seeds = Array.from({ length: SEQUENCES }, (_, index) => 1000 + index);
      results = await Promise.all(Array.from({ length: threads }, (_, thread) => new Promise((resolve, reject) => {
        const worker = new Worker(new URL(import.meta.url), { workerData: { seeds: seeds.filter((_, index) => index % threads === thread) } });
        worker.once('message', resolve);
        worker.once('error', reject);
      })));
    }
    const failures = results.flatMap((result) => result.failures);
    const totals = {};
    for (const result of results) for (const [name, value] of Object.entries(result.totals)) totals[name] = (totals[name] ?? 0) + value;
    const seconds = ((Date.now() - started) / 1000).toFixed(1);
    console.log(`own-property: ${JSON.stringify(totals)}, ${seconds} s, ${failures.length} failing`);
    if (failures.length > 0) {
      assert.fail(`${failures.length} failing sequence(s) [${failures.map((failure) => failure.property).join(', ')}]; replay one with OWN_PROPERTY_SEED=<seed>:\n${failures.map((failure) => failure.message).join('\n\n')}`);
    }
    assert.ok(totals.blocks > 0 && totals.refusals > 0 && totals.rotations > 0 && totals.settled > 0, `the sequences never reach a block, a refusal, a rotation or a settle: ${JSON.stringify(totals)}`);
  });
}
