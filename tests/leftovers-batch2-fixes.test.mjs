// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// 1.12.23 batch 2, C1, C3, C7b, C7e: the parts of the leftover gaps tests/leftovers-batch2.test.mjs does not pin.
//   C1  handleHook honours its own programmatic `readDeadline` (a trusted in-process caller: a test harness on a loaded
//       machine); a deadline in the environment or the payload is never read, and `readEvent` still clamps any caller.
//   C3  `impact set --owner assistant` and `e2e --answer yes` add work items too: with no session key they are refused like a
//       bare `todo add`, with the same command prefixed by the session key.
//   C7b a frontier refusal never keeps an equal-score swap onto the tier the cap refused.
//   C7e the cost band is the ladder's own: Codex seats are priced on another scale than Claude's.
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';

import * as gate from '../lib/flow-gate.mjs';
import { frontierRefusalSeat } from '../lib/dispatch-contract.mjs';
import { costBand, costSummary, loadMatrix } from '../lib/router.mjs';
import { dodBench, E2E_QUESTION, refusal, SKIPS } from './fixtures/dod-bench.mjs';

// ------------------------------------------------------------------ C1. the programmatic reading deadline

/**
 * An implementer's Serena edit whose reading takes about two seconds on an idle machine (the repeated call is read in
 * quadratic time): read in full, the gate records the semantic edit it is; unread, it records the strict `full: risk`.
 */
async function slowEdit(t, { readDeadline, payloadExtra = {}, envExtra = {} } = {}) {
  const b = await dodBench(t);
  // S3: declared SIMPLE, so the short flow is the state the unread call ends (an undeclared FEATURE reads MODERATE).
  await b.open('FEATURE', { complexity: 'SIMPLE' });
  const agent = { agent_id: 'impl-slow', agent_type: 'llm-orchestrator:backend-fixer' };
  await b.send('SubagentStart', agent);
  const env = { LLM_ORCHESTRATOR_STATE: b.state, LLM_ORCHESTRATOR_SKIP_TOOLS: SKIPS, ...envExtra };
  const payload = {
    hook_event_name: 'PreToolUse', session_id: 's1', cwd: b.project, ...agent, tool_name: 'mcp__serena__serena_repl', tool_use_id: 'slow-1',
    tool_input: { code: `s.edit.replace_content("src/a.mjs", 'a', 'b'); ${'s.edit.replace_content('.repeat(3500)}` }, ...payloadExtra,
  };
  const options = readDeadline === undefined ? {} : { readDeadline };
  const pre = await gate.handleHook({ payload, project: b.project, env, home: b.home, now: Date.now() + 1000, ...options });
  assert.equal(refusal(pre), null, 'setup: the implementer\'s edit is allowed either way');
  await gate.handleHook({ payload: { ...payload, hook_event_name: 'PostToolUse', tool_response: {} }, project: b.project, env, home: b.home, now: Date.now() + 2000, ...options });
  return (await b.session()).run;
}

test('C1: handleHook honours its programmatic readDeadline above READ_DEADLINE_MS: a slow call is read in full', async (t) => {
  const run = await slowEdit(t, { readDeadline: 120_000 });
  assert.equal(run.tool_use?.used?.['code.semantic_edit'], 1, `read in full, the Serena edit is recorded as one: ${JSON.stringify(run.tool_use)}`);
  assert.notEqual(run.full, 'risk', 'a call read in full is not taken as the unread, strict one');
});

test('C1: with no option, and with a deadline in the environment or the payload, the same call is read as unread (fail-closed)', async (t) => {
  for (const extra of [{}, { payloadExtra: { readDeadline: 600_000, read_deadline: 600_000 }, envExtra: { LLM_ORCHESTRATOR_READ_DEADLINE: '600000' } }]) {
    const run = await slowEdit(t, extra);
    assert.equal(run.full, 'risk', `past READ_DEADLINE_MS the call is unread and strict (${JSON.stringify(Object.keys(extra))})`);
    assert.equal(run.tool_use?.used?.['code.semantic_edit'], undefined, 'nothing of the unread call counts as a tool use');
  }
});

test('C1: readEvent still clamps a caller\'s deadline to READ_DEADLINE_MS', () => {
  const payload = { hook_event_name: 'PreToolUse', session_id: 's', tool_name: 'mcp__serena__serena_repl', tool_input: { code: 's.edit.replace_content('.repeat(3500) } };
  const started = performance.now();
  const event = gate.readEvent(payload, { root: '/p', home: '/home/u' }, 600_000);
  assert.equal(event.unread, true, 'read past the clamp: unread');
  assert.ok(performance.now() - started < gate.READ_DEADLINE_MS + 1500, 'the reading stopped near the clamp, not at the caller\'s deadline');
});

// ------------------------------------------------------------------ C3. every add that writes a work item is keyed

for (const [what, command, expected] of [
  ['impact set --owner assistant', 'llm-orchestrator impact set --surface desktop --verdict deferred --owner assistant --reason "rebuilt next week"', /LLM_ORCHESTRATOR_SESSION=s1 (\S*\/)?llm-orchestrator(\.mjs)? impact set --surface desktop --verdict deferred --owner assistant/],
  ['impact set --owner=assistant', 'llm-orchestrator impact set --surface desktop --verdict deferred --owner=assistant --reason later', /LLM_ORCHESTRATOR_SESSION=s1 (\S*\/)?llm-orchestrator(\.mjs)? impact set/],
  ['e2e --answer yes', 'llm-orchestrator e2e --answer yes --note "the user agreed"', /LLM_ORCHESTRATOR_SESSION=s1 (\S*\/)?llm-orchestrator(\.mjs)? e2e --answer yes/],
]) {
  test(`C3: an unkeyed \`${what}\` adds a work item that would hold no session, so it is refused with the prefixed command`, async (t) => {
    const b = await dodBench(t);
    await b.open();
    // The user answered the end-to-end question (an e2e answer before that is refused for the missing answer first,
    // tests/e2e-money.test.mjs B2): the question as the gate prints it, so the unkeyed refusal is what remains.
    await b.answer(E2E_QUESTION, 'Yes');
    const reason = refusal(await b.shell(command));
    assert.match(reason ?? '', /no session key/, `refused as unkeyed: ${reason ?? 'allowed'}`);
    assert.match(reason, expected);
    const agent = { agent_id: 'impl-sub', agent_type: 'llm-orchestrator:backend-fixer' };
    await b.send('SubagentStart', agent);
    assert.match(refusal(await b.shell(command, agent)) ?? '', expected, 'a subagent\'s call is refused the same way');
  });
}

for (const [what, command] of [
  ['keyed impact set', 'LLM_ORCHESTRATOR_SESSION=s1 llm-orchestrator impact set --surface desktop --verdict deferred --owner assistant --reason later'],
  ['impact set --owner user', 'llm-orchestrator impact set --surface desktop --verdict deferred --owner user --reason "the owner publishes it"'],
  ['impact set changed', 'llm-orchestrator impact set --surface desktop --verdict changed'],
  ['e2e --answer no', 'llm-orchestrator e2e --answer no'],
  ['todo done', 'llm-orchestrator todo done t1 --evidence checked'],
]) {
  test(`C3 control: \`${what}\` is not refused as unkeyed`, async (t) => {
    const b = await dodBench(t);
    await b.open();
    await b.answer();
    assert.doesNotMatch(refusal(await b.shell(command)) ?? '', /no session key/);
  });
}

// ------------------------------------------------------------------ C7b. the frontier refusal drops the swap it refused

test('C7b: a refused frontier seat falls one tier down and drops an equal-score swap onto the frontier tier', () => {
  const swap = { model: 'frontier-b', tier: 'F', effort: 'low' };
  assert.deepEqual(frontierRefusalSeat({ tier: 'F', routedTier: 'F', swap }), { tier: 'X', swap: null, dropped: true });
});

// A swap onto the frontier tier from a pair routed below it is no longer refused or dropped: it is ledger kind
// `equal-score`, which the cap never refuses (tests/equal-score-cap.test.mjs). The refusal seat has no case for it.

test('C7b: a refused exploratory upgrade returns to the routed tier; no swap, nothing dropped', () => {
  assert.deepEqual(frontierRefusalSeat({ tier: 'F', routedTier: 'S', swap: null, exploring: true }), { tier: 'S', swap: null, dropped: false });
});

test('C7b control: a swap on the tier the dispatch falls back to is kept', () => {
  const swap = { model: 'strong-b', tier: 'X' };
  assert.deepEqual(frontierRefusalSeat({ tier: 'F', routedTier: 'F', swap }), { tier: 'X', swap, dropped: false });
});

// ------------------------------------------------------------------ C7e. the ladder's own cost band

test('C7e: Codex has its own band, derived from the default by the Claude-to-Codex flow cost ratio; Claude keeps the default', () => {
  const discipline = loadMatrix().cost_discipline;
  const codex = costBand({ harness: 'codex' });
  assert.deepEqual(codex.healthy_band_usd_per_task, discipline.by_ladder.codex.healthy_band_usd_per_task);
  assert.deepEqual(costBand({ harness: 'claude' }).healthy_band_usd_per_task, discipline.healthy_band_usd_per_task);
  assert.deepEqual(costBand({ provider: 'openai' }).healthy_band_usd_per_task, codex.healthy_band_usd_per_task, 'the provider picks the ladder too');
  assert.deepEqual(costBand({ harness: 'opencode' }).healthy_band_usd_per_task, discipline.healthy_band_usd_per_task, 'no ladder: the default');
  const [low, high] = codex.healthy_band_usd_per_task;
  assert.ok(codex.too_cheap_below_usd_per_task <= low && low < high && high <= codex.too_expensive_above_usd_per_task, JSON.stringify(codex));
  // The derivation the registry states: each bound is the default's divided by 6.3 (AA v5.1: the mean Claude-to-Codex cost ratio of the MODERATE code flows; 4.3 on v5.0.2), within a cent of rounding.
  for (const [mine, base] of [[codex.too_cheap_below_usd_per_task, discipline.too_cheap_below_usd_per_task], [low, discipline.healthy_band_usd_per_task[0]], [high, discipline.healthy_band_usd_per_task[1]], [codex.too_expensive_above_usd_per_task, discipline.too_expensive_above_usd_per_task]]) {
    assert.ok(Math.abs(mine - base / 6.3) <= 0.01, `${mine} is not ${base} / 6.3`);
  }
});

test('C7e: the same mean reads differently per ladder: $0.12 is healthy on Codex and too cheap on Claude; $0.35 too expensive on Codex', () => {
  const verdict = (mean, harness) => costSummary({ total: mean * 6, measured: 6, dispatches: 6, harness }).warnings;
  assert.deepEqual(verdict(0.12, 'codex'), []);
  assert.match(verdict(0.12, 'claude').join(' '), /below \$0\.46/);
  assert.match(verdict(0.35, 'codex').join(' '), /above \$0\.30/);
  assert.deepEqual(verdict(0.5, 'claude'), []);
});
