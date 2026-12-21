// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// RED phase, 1.12.23 batch 2, part C: the leftover gaps of earlier batches, one block per item.
//   C1 a hook event read past its deadline stays unread and fail-closed (the flaky enforced-flow tests are fixed in the test
//      harness, never by weakening this) [guard]; the clock-skew benches follow the wall clock (edited in their own files).
//   C2 `todo add --impact` is needed only while this session's own items are open; another session's item is settled only
//      with --other-session; docs say both, and that any
//      session settles any item.
//   C3 an opted-out project: `todo done|drop|handoff|assess` write nothing and exit 0 with one line; the work-items texts print
//      the `LLM_ORCHESTRATOR_SESSION=<id>` prefix on the finding command; a subagent's bare `todo add` is refused as unkeyed.
//   C4 schemas/flow-ledger.schema.json `$defs/run` declares the five keys the gate writes, and a run the gate produced validates.
//   C5 the `consider_first` refusal names `tools skip advisor`; the Serena hold names the skip for files its language server
//      does not cover.
//   C6 docs/REFERENCE.md "Behaviour changes in 1.12.23".
//   C7 (a) `route --flow` applies the per-dispatch raises (COMPLEX, risk floors); (d) a Codex dispatch prints API ids
//      [guard]; (e) the cost band brackets the current flow costs of every harness.
//      (b) and (c) have no test here: see the handoff (no reachable input in the shipped data).
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import * as gate from '../lib/flow-gate.mjs';
import { requestPath } from '../lib/request-file.mjs';
import { toolRequiredFor, toolUseRules } from '../lib/tool-use.mjs';
import { dodBench, refusal, ROOT, SKIPS } from './fixtures/dod-bench.mjs';
import { validate } from './schema-validator.mjs';

const read = (relative) => readFileSync(join(ROOT, relative), 'utf8');
const sentences = (text) => text.replace(/\n(?!\n)/g, ' ').split(/(?<=[.!?])\s+/);
const FINISHED = 'Done. All 300 tests pass.';

/** Inline the local `$ref`s of a schema (tests/schema-validator.mjs has no $ref support). */
function deref(node, rootSchema = node) {
  if (Array.isArray(node)) return node.map((entry) => deref(entry, rootSchema));
  if (!node || typeof node !== 'object') return node;
  if (typeof node.$ref === 'string' && node.$ref.startsWith('#/')) {
    const target = node.$ref.slice(2).split('/').reduce((value, key) => value?.[key], rootSchema);
    return deref({ ...target, ...Object.fromEntries(Object.entries(node).filter(([key]) => key !== '$ref')) }, rootSchema);
  }
  return Object.fromEntries(Object.entries(node).map(([key, value]) => [key, deref(value, rootSchema)]));
}

// ------------------------------------------------------------------ C1. a late reading stays fail-closed

test('C1 [guard]: a main-thread command read past its deadline (readDeadline 0) is refused, though the same command read in time is allowed', async (t) => {
  const b = await dodBench(t);
  await b.open();
  await b.change('src/report.mjs');
  const payload = { hook_event_name: 'PreToolUse', session_id: 's1', cwd: b.project, tool_name: 'Bash', tool_input: { command: 'ls' }, tool_use_id: 'late-1' };
  const env = { LLM_ORCHESTRATOR_STATE: b.state, LLM_ORCHESTRATOR_SKIP_TOOLS: SKIPS };
  const late = await gate.handleHook({ payload, project: b.project, env, home: b.home, now: Date.now() + 10_000, readDeadline: 0 });
  assert.ok(refusal(late), 'an unread main-thread command is refused (fail-closed)');
  const inTime = await gate.handleHook({ payload: { ...payload, tool_use_id: 'late-2' }, project: b.project, env, home: b.home, now: Date.now() + 20_000 });
  assert.equal(refusal(inTime), null, 'control: read in time, `ls` is allowed');
});

for (const file of ['tests/group7-decisions.test.mjs', 'tests/self-review-fixes.test.mjs']) {
  test(`C1: ${file} drives the gate clock with the wall clock (max(Date.now(), now + 1)), not a free-running now += 1000`, () => {
    const text = read(file);
    assert.doesNotMatch(text, /now \+= 1000/, 'the free-running clock drifts ahead of the CLI\'s real timestamps under load');
    assert.match(text, /Math\.max\(Date\.now\(\), now \+ 1\)/);
  });
}

// ------------------------------------------------------------------ C2. --impact and settling are per session

test('C2 [guard]: a user task needs --impact for this session\'s own open item, never for another session\'s', async (t) => {
  const b = await dodBench(t);
  const other = b.cli(['todo', 'add', '--kind', 'finding', '--source', 'discovery', '--title', 'found by the other session'], { LLM_ORCHESTRATOR_SESSION: 's2' });
  assert.equal(other.status, 0, other.stderr);
  const mine = b.cli(['todo', 'add', '--kind', 'task', '--source', 'user', '--title', 'my new request']);
  assert.equal(mine.status, 0, `no --impact for another session's item: ${mine.stderr}`);
  const next = b.cli(['todo', 'add', '--kind', 'task', '--source', 'user', '--title', 'one more request']);
  assert.notEqual(next.status, 0, 'refused without --impact while its own item is open');
  assert.match(next.stderr, /needs --impact/);
});

test('C2: docs/REFERENCE.md "Whose items" says --impact counts this session\'s own open items and that another session\'s item needs --other-session', () => {
  const text = read('docs/REFERENCE.md');
  const start = text.indexOf('**Whose items.**');
  assert.notEqual(start, -1, 'docs/REFERENCE.md has no "Whose items" paragraph');
  const paragraph = text.slice(start, text.indexOf('\n- **', start + 1) === -1 ? undefined : text.indexOf('\n- **', start + 1));
  assert.ok(sentences(paragraph).some((line) => /--impact/.test(line) && /(own|this session)/i.test(line)), `no sentence says --impact counts this session's own open items:\n${paragraph}`);
  assert.ok(sentences(paragraph).some((line) => /--other-session/.test(line) && /done/.test(line) && /drop/.test(line) && /handoff/.test(line)), `no sentence says settling another session's item needs --other-session:\n${paragraph}`);
  assert.doesNotMatch(paragraph, /any session can `todo done`/, 'the old rule is gone');
});

// ------------------------------------------------------------------ C3. opted-out settles, the finding command's prefix, a subagent's bare add

for (const [action, args] of [['done', ['--evidence', 'checked']], ['drop', ['--reason', 'not needed']], ['handoff', ['--owner', 'user', '--reason', 'the user approves the production change']], ['assess', ['--impact', 'none']]]) {
  test(`C3: in an opted-out project \`todo ${action} t1\` writes no .orchestrator-run/ and exits 0 with one line`, async (t) => {
    const b = await dodBench(t, { optOut: true });
    const result = b.cli(['todo', action, 't1', ...args, '--project', b.project]);
    assert.equal(result.status, 0, `exit 0 like \`todo add\`: ${result.stderr}`);
    assert.equal(result.stdout.trim().split('\n').length, 1, `one line: ${result.stdout}`);
    assert.match(result.stdout, /opted out/i);
    assert.equal(existsSync(join(b.project, '.orchestrator-run')), false, 'nothing is written in an opted-out project');
  });
}

test('C3 control: in an opted-out project `todo add` already writes nothing and exits 0', async (t) => {
  const b = await dodBench(t, { optOut: true });
  const result = b.cli(['todo', 'add', '--kind', 'task', '--title', 'x', '--project', b.project]);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(existsSync(join(b.project, '.orchestrator-run')), false);
});

/** Every `todo add --kind finding` a text prints carries this session's prefix, like the unkeyed-add refusal does. */
const prefixed = (text, where) => {
  const uses = [...text.matchAll(/[^\s`]*llm-orchestrator(?:\.mjs)? todo add --kind finding/g)];
  assert.ok(uses.length >= 1, `${where} prints no finding command: ${text}`);
  for (const use of uses) {
    const before = text.slice(Math.max(0, use.index - 40), use.index);
    assert.ok(before.endsWith('LLM_ORCHESTRATOR_SESSION=s1 '), `${where}: the finding command is not prefixed with the session key: …${before}${use[0]}`);
  }
};

test('C3: the Stop block over open items prints the finding command with LLM_ORCHESTRATOR_SESSION=s1', async (t) => {
  const b = await dodBench(t);
  await b.open();
  b.todo('add', '--kind', 'finding', '--source', 'discovery', '--title', 'the cache never expires');
  const answer = await b.send('Stop', { last_assistant_message: FINISHED });
  assert.equal(answer?.decision, 'block', 'setup: the open item blocks the turn end');
  prefixed(answer.reason, 'the Stop block');
});

test('C3: the close refusal over open items prints the finding command with LLM_ORCHESTRATOR_SESSION=s1', async (t) => {
  const b = await dodBench(t);
  await b.open('INVESTIGATION', { text: 'investigate why the nightly export of the usage report is slow on large accounts', shards: 1 });
  b.todo('add', '--kind', 'finding', '--source', 'discovery', '--title', 'the cache never expires');
  const reason = await b.close();
  assert.match(reason ?? '', /the cache never expires/, 'setup: the open item holds the close');
  prefixed(reason, 'the close refusal');
});

test('C3: the intake nudge over open items prints the finding command with LLM_ORCHESTRATOR_SESSION=s1', async (t) => {
  const b = await dodBench(t);
  await b.open();
  b.todo('add', '--kind', 'finding', '--source', 'discovery', '--title', 'the cache never expires');
  const answer = await b.prompt('please also add a PDF download button to the credit notes page for the finance team');
  const note = answer?.hookSpecificOutput?.additionalContext ?? '';
  assert.match(note, /the cache never expires/, 'setup: the nudge names the open item');
  prefixed(note, 'the intake nudge');
});

test('C3: a subagent\'s bare `todo add` (no session key in its environment) is refused with the prefixed command, like the main thread\'s', async (t) => {
  const b = await dodBench(t);
  await b.open();
  const agent = { agent_id: 'impl-sub', agent_type: 'llm-orchestrator:backend-fixer' };
  await b.send('SubagentStart', agent);
  const reason = refusal(await b.shell('llm-orchestrator todo add --kind finding --source discovery --title "seen by a subagent"', agent));
  assert.match(reason ?? '', /LLM_ORCHESTRATOR_SESSION=s1 (\S*\/)?llm-orchestrator(\.mjs)? todo add/, `the subagent's bare add is not refused with the prefixed command: ${reason || 'allowed'}`);
});

// ------------------------------------------------------------------ C4. the run schema and the run the gate writes

const FIVE = ['tdd_started', 'debugging_loaded', 'implementer_starts', 'implemented', 'frontier_starts'];

test('C4: schemas/flow-ledger.schema.json $defs/run declares tdd_started, debugging_loaded, implementer_starts, implemented and frontier_starts', () => {
  const run = JSON.parse(read('schemas/flow-ledger.schema.json')).$defs.run;
  for (const key of FIVE) assert.ok(run.properties[key], `$defs/run does not declare ${key}`);
  assert.equal(run.properties.implementer_starts.type, 'integer');
  assert.equal(run.properties.frontier_starts.type, 'array');
});

test('C4: the run object the gate writes through a full flow (failing test first, debugging skill, implementer, change, review) validates against $defs/run with 0 errors', async (t) => {
  const b = await dodBench(t);
  await b.open();
  // S3: an undeclared FEATURE reads MODERATE, so the failing test comes first: the tdd dispatch, then the test-engineer's start.
  await b.shell('llm-orchestrator dispatch --task-type FEATURE --phase tdd --role llm-orchestrator:test-engineer --area none');
  await b.shell('llm-orchestrator budget spend --tier S --area none');
  assert.equal(refusal(await b.tool('Agent', { subagent_type: 'llm-orchestrator:test-engineer', description: 'failing test', prompt: `Read ${requestPath(b.project, 's1')} and write the failing test.` })), null, 'setup: the test-engineer starts');
  const tester = { agent_id: 'tdd-1', agent_type: 'llm-orchestrator:test-engineer' };
  await b.send('SubagentStart', tester);
  await b.send('SubagentStop', tester);
  await b.tool('Skill', { skill: 'superpowers:systematic-debugging' });
  // The implementer the way a session starts it: the dispatch, the budget line, the Agent call on the printed model, the start.
  const routed = await b.command(['dispatch', '--task-type', 'FEATURE', '--phase', 'implementation', '--role', 'llm-orchestrator:backend-fixer', '--area', 'none', '--harness', 'claude', '--json', '--project', b.project]);
  assert.equal(routed.status, 0, `setup: dispatch: ${routed.stderr}`);
  const model = JSON.parse(routed.stdout).dispatch.agent_model;
  await b.shell('llm-orchestrator budget spend --tier S --area none');
  const call = await b.tool('Agent', { subagent_type: 'llm-orchestrator:backend-fixer', description: 'implementer shard', prompt: `Read ${requestPath(b.project, 's1')} first, then do the work.`, ...(model ? { model } : {}) });
  assert.equal(refusal(call), null, `setup: the implementer start is allowed: ${refusal(call)}`);
  await b.change('src/report.mjs');
  await b.review();
  const { run } = await b.session();
  assert.ok(run, 'the session holds the open run');
  assert.ok((run.implementer_starts ?? 0) >= 1 && run.tdd_started === true, `setup: the flow reached the gate: ${JSON.stringify(Object.keys(run))}`);
  const schema = deref(JSON.parse(read('schemas/flow-ledger.schema.json')));
  assert.deepEqual(validate({ ...schema.$defs.run, $defs: schema.$defs }, run), []);
});

// ------------------------------------------------------------------ C5. the refusals name the skip paths

test('C5: the consider_first refusal names `tools skip advisor` as the user\'s waiver', () => {
  const text = gate.denialFor('llm-orchestrator', 'consider_first', { type: 'FEATURE', phase: 'plan' });
  assert.match(text, /strategy consider/, 'setup: the consider_first text');
  assert.match(text, /llm-orchestrator tools skip advisor/);
  assert.match(text, /question tool/i, 'the waiver is the user\'s, after a question');
});

test('C5: the Serena hold names the skip path for files its language server does not cover', () => {
  const rule = toolUseRules().find((entry) => entry.tool === 'serena');
  assert.ok(rule, 'a rule for serena exists');
  const text = toolRequiredFor('llm-orchestrator', rule.id);
  assert.match(text, /language server/i, 'it says the language server may not cover the edited files');
  assert.match(text, /(cover|support)/i);
  assert.match(text, /llm-orchestrator tools skip serena --reason "[^"]*(language server|cover)[^"]*"/i, `the skip command for that case: ${text}`);
});

// ------------------------------------------------------------------ C6. the release note

test('C6: docs/REFERENCE.md has a "Behaviour changes in 1.12.23" paragraph naming the question nudge, English only, work items, escalation, the impact map and the e2e question', () => {
  const text = read('docs/REFERENCE.md');
  const start = text.indexOf('Behaviour changes in 1.12.23');
  assert.notEqual(start, -1, 'no "Behaviour changes in 1.12.23" in docs/REFERENCE.md');
  const body = text.slice(start, start + 4000);
  for (const [what, pattern] of [['question nudge', /question mark/i], ['English only', /English/], ['work items', /work items?/i], ['escalation', /escalat/i], ['impact map', /impact map/i], ['e2e question', /e2e|end-to-end/i]]) assert.match(body, pattern, what);
});

// ------------------------------------------------------------------ C7. routing leftovers

const route = (args) => {
  const result = spawnSync(process.execPath, [join(ROOT, 'bin', 'route.mjs'), ...args, '--json'], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
};

test('C7a: `route --flow` for a COMPLEX FEATURE seats every deciding or writing phase at least on S T3, as dispatch does; the mechanical phase keeps W (hand-computed from the registry)', () => {
  // routing-matrix FEATURE flow: plan S T3, tdd S T2, implementation S T2, mechanical W T0-T1, review S T3, re_review S T1;
  // a COMPLEX dispatch raises each deciding or writing seat to at least S T3; the mechanical phase is not raised (tests/complexity-collection.test.mjs).
  const flow = route(['--task', 'FEATURE', '--complexity', 'COMPLEX', '--flow', '--harness', 'claude', '--score-margin', 'off']);
  assert.deepEqual(flow.phases.map((phase) => [phase.phase, phase.pair]), [
    ['plan', 'S T3'], ['tdd', 'S T3'], ['implementation', 'S T3'], ['mechanical', 'W T0-T1'], ['review', 'S T3'], ['re_review', 'S T3'],
  ]);
});

test('C7a: `route --flow --area payments` applies the payments risk floor (implementation X T3, review X T4), as dispatch does', () => {
  const flow = route(['--task', 'FEATURE', '--flow', '--area', 'payments', '--harness', 'claude', '--score-margin', 'off']);
  const pair = (name) => flow.phases.find((phase) => phase.phase === name)?.pair;
  assert.equal(pair('implementation'), 'X T3');
  assert.equal(pair('review'), 'X T4');
});

test('C7a control: a MODERATE FEATURE flow keeps the registry pairs', () => {
  const flow = route(['--task', 'FEATURE', '--complexity', 'MODERATE', '--flow', '--harness', 'claude', '--score-margin', 'off']);
  assert.deepEqual(flow.phases.map((phase) => phase.pair), ['S T3', 'S T2', 'S T2', 'W T0-T1', 'S T3', 'S T1']);
});

test('C7d [guard]: a Codex dispatch prints the API id, never a registry key whose API id differs', async (t) => {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'codex-ids-')));
  t.after(() => rm(base, { recursive: true, force: true }));
  await mkdir(join(base, '.git'));
  const models = JSON.parse(read('models/model-thinking-data.json')).models.filter((model) => model.api_id && model.api_id !== model.key);
  assert.ok(models.length > 0, 'setup: some registry keys differ from their API ids');
  const matrix = JSON.parse(read('registries/routing-matrix.json'));
  for (const phase of matrix.task_flows.FEATURE.phases) {
    for (const complexity of ['MODERATE', 'COMPLEX']) {
      const result = spawnSync(process.execPath, [join(ROOT, 'bin', 'dispatch.mjs'), '--task-type', 'FEATURE', '--phase', phase.phase, '--role', `llm-orchestrator:${phase.roles[0]}`, '--area', 'none', '--complexity', complexity, '--complexity-reason', 'a fixed level for this check', '--harness', 'codex', '--dry-run', '--project', base], { encoding: 'utf8', env: { PATH: process.env.PATH, HOME: base, LLM_ORCHESTRATOR_STATE: join(base, 'state') } });
      assert.equal(result.status, 0, result.stderr);
      for (const model of models) assert.doesNotMatch(result.stdout, new RegExp(`\\b${model.key}\\b`), `${phase.phase} ${complexity}: prints the registry key ${model.key}, not ${model.api_id}`);
    }
  }
});

test('C7e: the cost band brackets the current flow cost of every harness: no FEATURE, BUG_FIX or REFACTOR flow (MODERATE) on Codex or Claude is flagged too cheap or too expensive', () => {
  const flagged = [];
  for (const harness of ['codex', 'claude']) {
    for (const task of ['FEATURE', 'BUG_FIX', 'REFACTOR']) {
      const flow = route(['--task', task, '--complexity', 'MODERATE', '--flow', '--harness', harness]);
      assert.equal(flow.est_total_partial, false, `setup: ${harness} ${task} is fully measured`);
      const band = flow.warnings.filter((line) => /^mean \$/.test(line));
      if (band.length > 0) flagged.push(`${harness} ${task} $${flow.mean_usd_per_task}: ${band.join('; ')}`);
    }
  }
  assert.deepEqual(flagged, []);
});

test('C7e: registries/routing-matrix.json cost_discipline keeps its shape: floor < healthy band < ceiling', () => {
  const band = JSON.parse(read('registries/routing-matrix.json')).cost_discipline;
  const [low, high] = band.healthy_band_usd_per_task;
  assert.ok(band.too_cheap_below_usd_per_task <= low && low < high && high <= band.too_expensive_above_usd_per_task, JSON.stringify(band));
});
