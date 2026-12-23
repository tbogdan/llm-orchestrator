// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// Round 4 of the cost fixes (no policy change on how often a model is chosen; only cost defects):
//   t209  the equal-score task fit judges a phase at the complexity it is seated at: a read-only or mechanical phase is
//         not raised by COMPLEX/CRITICAL, so its downward swap is judged as MODERATE work; judgment phases, review seats
//         and every floor are unchanged.
//   t208  `route --flow` prices a phase that seats both writing and read-only roles per role group, not every dispatch
//         at the writer's floor; the writer's floor is never lowered.
//   t213  a harness folder linked into the project never makes a copy there trusted.
//   t217  a one-dispatch mixed phase is priced at its dearest role group, so a writing role's cost is never left out.
//   t218  a project that is a harness folder keeps the install root holding the running gate's package unwritable.
//   t220  the task-fit refusal names the seated complexity when it differs from the declared one.
//   t221  the kept own root (t218) is write-only: a sibling copy under its wildcard shape is protected, never trusted.
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { admittedModels, classify, equalScoreDecision, estimateFlow, explain, loadMatrix, rankModels } from '../lib/router.mjs';
import { holdVerdict, installRootLists, parseHoldLine, vouchedWrite } from '../lib/hold-grammar.mjs';
import { bin, fixture } from './dispatch-fixture.mjs';
import { withCtx } from './review-seat-fixtures.mjs';

// -- a small synthetic Claude registry (the shape of models/top-models.json), so the figures do not move with the data --
const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
function model(key, tier, measured, caps = {}) {
  const points = Object.fromEntries(EFFORTS.map((effort) => [effort, { score: null, usd_per_task: null }]));
  for (const [effort, [score, usd]] of Object.entries(measured)) points[effort] = { score, usd_per_task: usd };
  return {
    key, display_name: key, provider: 'anthropic', ladder: 'claude', admission: 'incumbent', tier, eligible_tiers: [tier],
    api_ids: { codex: null, claude: key, opencode: null, kilo: null }, canonical_api_id: key, context_window: null, max_output_tokens: null,
    thinking: { control: 'effort', levels: EFFORTS, always_on: false },
    price: { input_usd_per_mtok: 1, output_usd_per_mtok: 5, cache_read_usd_per_mtok: null, cache_write_multiplier: null },
    long_context_surcharge: null, measured: points, indices: { thinking_cost_index: {}, marginal_thinking: {} },
    caps: { max_effort: 'max', share_max: null, ...caps }, notes: [], sources: [], observed_at: '2026-12-09', price_as_of: '2026-12-09', price_source: 'fixture',
  };
}
const HAIKU = 'claude-haiku-5-5';
const SONNET = 'claude-sonnet-5-5';
const REG = () => ({
  schema_version: 1,
  models: [
    model('claude-fable-5-2', 'F', { low: [54, 3.1], medium: [56, 3.8], high: [62, 9.08] }),
    model(HAIKU, 'W', { low: [19, 0.04], medium: [25, 0.09], high: [30, 0.16], xhigh: [35, 0.248] }),
    model('claude-opus-5-5', 'X', { low: [35, 0.98], medium: [48, 2.45], high: [52, 3.46], xhigh: [57, 6.05] }, { max_effort: 'xhigh' }),
    model(SONNET, 'S', { low: [26, 0.51], medium: [31, 0.78], high: [41, 1.64], xhigh: [50, 4.09] }),
  ],
});
const mappedRow = (pair, options = {}) => admittedModels(rankModels({ pair, topModels: REG(), harness: 'claude', ...options }))[0];
const decide = (pair, options = {}) => equalScoreDecision(mappedRow(pair, { reviewSeat: options.seat === 'review' }), withCtx({ pair, topModels: REG(), harness: 'claude', seat: 'write', ...options }));

// ------------------------------------------------------------------------------------------------------------ t209
test('t209: a mechanical or read-only phase on a COMPLEX/CRITICAL task takes the cheaper downward swap (judged as MODERATE)', () => {
  for (const [phase, complexity] of [['mechanical', 'COMPLEX'], ['mechanical_steps', 'CRITICAL'], ['evidence', 'CRITICAL'], ['specialist_evidence', 'CRITICAL'], ['evidence_collection', 'COMPLEX'], ['reproduce', 'COMPLEX']]) {
    const decision = decide('S T2', { complexity, phase });
    assert.equal(decision.outcome, 'swap', `${phase} ${complexity}: ${decision.reason}`);
    assert.equal(decision.swap.row.model, HAIKU, phase);
    assert.equal(decision.swap.row.effort, 'high', phase);
    assert.equal(decision.swap.row.est_usd_per_task, 0.16, phase);
    assert.doesNotMatch(decision.reason, /task fit/, phase);
  }
});

test('t209: judgment and writing phases on COMPLEX/CRITICAL keep the fit refusal; a review seat on a mechanical phase is unchanged', () => {
  for (const [phase, complexity] of [['implementation', 'COMPLEX'], ['fix', 'CRITICAL'], ['synthesis', 'MODERATE'], ['plan', 'SIMPLE'], ['review', 'COMPLEX']]) {
    const decision = decide('S T2', { complexity, phase });
    assert.equal(decision.outcome, 'none', `${phase} ${complexity}`);
    assert.match(decision.reason, /task fit/, phase);
  }
  // A review seat never takes a downward swap, whatever the phase.
  const review = decide('S T3', { complexity: 'COMPLEX', phase: 'mechanical', seat: 'review' });
  assert.notEqual(review.swap?.row.model, HAIKU);
});

test('t209: classify still does not raise the phase, and the floors are untouched', () => {
  const seat = classify({ task_type: 'FEATURE', phase: 'mechanical', role: 'code-simplifier', complexity: 'COMPLEX', area: 'api-crud', harness: 'claude' });
  // A mechanical step under api-crud (implementation floor S T2) is a cheap-seat exemption (cheap_seat_exemptions): the
  // phase's own W T0-T1 pair stands. The floor still applies everywhere else.
  assert.equal(seat.pair, 'W T0-T1', 'the api-crud mechanical exemption keeps the phase pair');
  assert.equal(classify({ task_type: 'FEATURE', phase: 'mechanical', role: 'code-simplifier', complexity: 'COMPLEX', area: 'payments', harness: 'claude' }).pair, 'X T3');
});

test('t209: dispatch --dry-run seats the cheaper swap on a COMPLEX mechanical shard and a CRITICAL evidence collector', async (t) => {
  // The live registry has no cheaper Haiku point within 2 points of Sonnet 5.6 `medium` (49 @ $0.74), so the CLIs run from a
  // scratch copy of the package where Haiku 5.5 `high` scores 48 @ $0.50 (tests/cost-registry-fixture.mjs).
  const f = await fixture(t, { registry: { patch: { 'claude-haiku-5-5:high': { score: 48, usd_per_task: 0.5 } } } });
  // Each seat: the cheap-seat exemptions (cheap_seat_exemptions) keep the phase's own W T0-T1 pair for a mechanical step
  // and for the telemetry collector under api-crud; the tracer on the evidence phase has no exemption and keeps the S T2 bar.
  for (const [args, pattern] of [
    [['--task-type', 'FEATURE', '--phase', 'mechanical', '--role', 'code-simplifier', '--area', 'api-crud', '--complexity', 'COMPLEX'], `^dispatch: W T1 — ${HAIKU} \\(effort low\\)`],
    [['--task-type', 'INCIDENT', '--phase', 'specialist_evidence', '--role', 'route-data-flow-tracer', '--area', 'api-crud', '--complexity', 'CRITICAL'], `^dispatch: S T2 — ${HAIKU} \\(effort high\\)`],
    [['--task-type', 'INCIDENT', '--phase', 'evidence', '--role', 'production-telemetry-collector', '--area', 'api-crud', '--complexity', 'CRITICAL'], `^dispatch: W T1 — ${HAIKU} \\(effort low\\)`],
  ]) {
    const out = f.dispatch(args);
    assert.equal(out.status, 0, out.stderr);
    const head = out.stdout.split('\n').find((line) => line.startsWith('dispatch:'));
    assert.match(head, new RegExp(pattern), `${args.join(' ')}\n${head}`);
    assert.doesNotMatch(out.stdout, /task fit:/, args.join(' '));
  }
  // Control: the writing phase of the same COMPLEX task keeps the refusal.
  const impl = f.dispatch(['--task-type', 'FEATURE', '--phase', 'implementation', '--role', 'backend-fixer', '--area', 'api-crud', '--complexity', 'COMPLEX']);
  assert.equal(impl.status, 0, impl.stderr);
  assert.doesNotMatch(impl.stdout.split('\n').find((line) => line.startsWith('dispatch:')), new RegExp(HAIKU));
});

// ------------------------------------------------------------------------------------------------------------ t208
const flow = (type, complexity, options = {}) => estimateFlow(type, complexity, null, { harness: 'claude', topModels: REG(), ...options });
const phaseOf = (result, name) => result.phases.find((phase) => phase.phase === name);

test('t208: INCIDENT CRITICAL payments prices specialist_evidence per role group: the tracer at the non-writing floor, backend-fixer at X', () => {
  const result = flow('INCIDENT', 'CRITICAL', { area: 'payments' });
  const phase = phaseOf(result, 'specialist_evidence');
  assert.equal(phase.dispatches, 4);
  assert.equal(phase.pair, 'X T3', 'the phase pair stays the writer floor (no floor lowered)');
  assert.ok(Array.isArray(phase.role_groups), 'a mixed phase lists its role groups');
  // In spend order the roles take the dispatches in turn: tracer, backend-fixer, tracer, backend-fixer (consecutive
  // dispatches on one seat fold into one group; these alternate, so each is its own group).
  assert.deepEqual(phase.role_groups.map((group) => group.roles[0]), ['route-data-flow-tracer', 'backend-fixer', 'route-data-flow-tracer', 'backend-fixer']);
  const readers = phase.role_groups.filter((group) => group.writes === false);
  const writers = phase.role_groups.filter((group) => group.writes === true);
  const [reader, writer] = [readers[0], writers[0]];
  assert.equal(readers.reduce((sum, group) => sum + group.dispatches, 0), 2);
  assert.equal(writers.reduce((sum, group) => sum + group.dispatches, 0), 2);
  for (const group of readers) assert.deepEqual({ ...group }, { ...reader });
  for (const group of writers) assert.deepEqual({ ...group }, { ...writer });
  assert.deepEqual(reader.roles, ['route-data-flow-tracer']);
  assert.equal(reader.writes, false);
  assert.equal(reader.pair, 'S T3');
  assert.equal(reader.model, SONNET);
  assert.equal(reader.est_usd_per_task, 1.64);
  assert.deepEqual(writer.roles, ['backend-fixer']);
  assert.equal(writer.writes, true);
  assert.equal(writer.pair, 'X T3');
  // The per-group figures match what dispatch seats for each role.
  for (const group of phase.role_groups) {
    const seat = classify({ task_type: 'INCIDENT', phase: 'specialist_evidence', role: group.roles[0], complexity: 'CRITICAL', area: 'payments', harness: 'claude' });
    assert.equal(seat.pair, group.pair, group.roles[0]);
  }
  assert.equal(phase.est_usd_phase, Number((2 * reader.est_usd_per_task + 2 * writer.est_usd_per_task).toFixed(4)));
  // The histogram counts each group at its own tier: the evidence phase's tracer dispatches (S T3, two) and this phase's
  // (two); the telemetry collector's two dispatches are an exemption at W T0-T1.
  assert.equal(result.tier_histogram.S.dispatches, 2 + 2, 'two tracer dispatches of evidence and two of specialist_evidence');
  assert.equal(result.tier_histogram.W.dispatches, 2, 'the telemetry collector dispatches of evidence (exempt)');
  // The line says which roles were assumed for which dispatches.
  assert.match(explain(result), /route-data-flow-tracer ×1 .*S T3.*backend-fixer ×1 .*X T3.*route-data-flow-tracer ×1 .*S T3.*backend-fixer ×1 .*X T3/);
});

test('t208: the writer floor is never lowered: one dispatch of a mixed phase is priced at its dearest role group (t217); a named --role prices every phase as that role', () => {
  // SIMPLE: one dispatch per phase. Which role takes it is not known, so the writer's (dearer) seat prices it.
  const simple = phaseOf(flow('INCIDENT', 'SIMPLE', { area: 'payments' }), 'specialist_evidence');
  assert.equal(simple.dispatches, 1);
  assert.equal(simple.role_groups.length, 1);
  assert.equal(simple.role_groups[0].roles[0], 'backend-fixer');
  assert.equal(simple.pair, 'X T3');
  // With a role named, the flow prices that role (as before).
  const named = phaseOf(flow('INCIDENT', 'CRITICAL', { area: 'payments', role: 'backend-fixer' }), 'specialist_evidence');
  assert.equal(named.pair, 'X T3');
  assert.equal(named.role_groups, undefined);
  // Phases whose roles all write, or all read, are priced as before.
  const result = flow('INCIDENT', 'CRITICAL', { area: 'payments' });
  for (const name of ['fix', 'synthesis', 'verify', 'review']) assert.equal(phaseOf(result, name).role_groups, undefined, name);
  // The evidence phase is mixed in another way: the telemetry collector is a cheap-seat exemption, the tracer is not.
  const evidence = phaseOf(result, 'evidence').role_groups;
  assert.equal(evidence.find((group) => group.roles[0] === 'production-telemetry-collector').pair, 'W T0-T1');
  assert.equal(evidence.find((group) => group.roles[0] === 'route-data-flow-tracer').pair, 'S T3');
  assert.equal(phaseOf(result, 'fix').pair, 'X T3');
  assert.equal(phaseOf(result, 'review').pair, 'X T4');
});

// --score-margin off keeps the mapped seats: with the swap both roles take the same clear-gain seat and price alike.
test('t208: route --flow prints the split and the lower total for INCIDENT CRITICAL payments', () => {
  const run = spawnSync(process.execPath, [bin('route.mjs'), '--task', 'INCIDENT', '--flow', '--complexity', 'CRITICAL', '--area', 'payments', '--harness', 'claude', '--score-margin', 'off', '--json'], { encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  const result = JSON.parse(run.stdout);
  const phase = phaseOf(result, 'specialist_evidence');
  assert.deepEqual(phase.role_groups?.map((group) => group.writes), [false, true, false, true], 'split in the CLI too, in spend order');
  const reader = phase.role_groups.find((group) => !group.writes);
  const writer = phase.role_groups.find((group) => group.writes);
  assert.ok(reader.est_usd_per_task < writer.est_usd_per_task, 'the read-only role is priced cheaper than the writer');
  assert.equal(writer.pair, 'X T3');
});

// ------------------------------------------------------------------------------------------------------------ t217
test('t217: a one-dispatch mixed phase is priced at its dearest role group, in the library and in route --flow; dispatch seats each role at its own floor', () => {
  const priced = (type, complexity, area, name, options = {}) => phaseOf(estimateFlow(type, complexity, null, { harness: 'claude', area, ...options }), name);
  for (const [type, complexity, area, name, writer, reader] of [
    ['INCIDENT', 'SIMPLE', 'payments', 'specialist_evidence', 'backend-fixer', 'route-data-flow-tracer'],
    ['REFACTOR', 'MODERATE', null, 'analysis', 'code-simplifier', 'orchestrator'],
    ['REFACTOR', 'CRITICAL', 'payments', 'analysis', 'code-simplifier', 'orchestrator'],
  ]) {
    const label = `${type} ${complexity} ${name}`;
    for (const options of [{ topModels: REG() }, {}]) {
      const phase = priced(type, complexity, area, name, options);
      assert.equal(phase.dispatches, 1, label);
      const each = [writer, reader].map((role) => priced(type, complexity, area, name, { ...options, role }).est_usd_phase);
      assert.equal(phase.est_usd_phase, Math.max(...each), `${label}: the dearest role group, not the first listed role`);
      assert.ok(phase.est_usd_phase >= each[0], `${label}: the writing role's cost is never left out`);
    }
    // route --flow prints the same figure as the library (the shipped registry).
    const run = spawnSync(process.execPath, [bin('route.mjs'), '--task', type, '--flow', '--complexity', complexity, ...(area ? ['--area', area] : []), '--harness', 'claude', '--json'], { encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr);
    const cli = phaseOf(JSON.parse(run.stdout), name);
    const lib = priced(type, complexity, area, name);
    assert.deepEqual({ usd: cli.est_usd_phase, pair: cli.pair, groups: cli.role_groups }, { usd: lib.est_usd_phase, pair: lib.pair, groups: lib.role_groups }, label);
  }
  // Dispatch is unchanged: each role of the phase keeps its own floor.
  const seat = (role) => classify({ task_type: 'INCIDENT', phase: 'specialist_evidence', role, complexity: 'SIMPLE', area: 'payments', harness: 'claude' }).pair;
  assert.equal(seat('route-data-flow-tracer'), 'S T3');
  assert.equal(seat('backend-fixer'), 'X T3');
});

// ------------------------------------------------------------------------------------------------------------ t220
test('t220: the task-fit refusal names the complexity the phase is seated at when it differs from the declared one', () => {
  // No shipped phase is both unraised (read-only or mechanical) and a judgment phase, so one is made for the test: the
  // matrix is read once and cached, and restored after.
  const matrix = loadMatrix();
  const before = matrix.read_only_phases;
  matrix.read_only_phases = [...before, 'synthesis'];
  try {
    const decision = decide('S T2', { complexity: 'CRITICAL', phase: 'synthesis' });
    assert.equal(decision.outcome, 'none', decision.reason);
    assert.match(decision.reason, /this shard is seated as MODERATE \(declared CRITICAL\), synthesis phase/);
  } finally {
    matrix.read_only_phases = before;
  }
  // When the two agree, the line names the one complexity, as before.
  const same = decide('S T2', { complexity: 'COMPLEX', phase: 'implementation' });
  assert.match(same.reason, /this shard is COMPLEX, implementation phase/);
  assert.doesNotMatch(same.reason, /declared/);
});

// ------------------------------------------------------------------------------------------------------------ t218
test('t218: a project that is a harness folder keeps the install root of the running gate unwritable; a copy at a dropped root is still never trusted', (t) => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'round4-own-root-')));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const home = join(base, 'home');
  const project = join(home, '.claude');
  const copy = (folder) => {
    mkdirSync(join(folder, 'bin'), { recursive: true });
    writeFileSync(join(folder, 'package.json'), JSON.stringify({ name: 'llm-orchestrator' }));
    writeFileSync(join(folder, 'bin', 'llm-orchestrator.mjs'), '');
    return join(folder, 'bin', 'llm-orchestrator.mjs');
  };
  const own = join(project, 'plugins', 'cache', 'mk', 'llm-orchestrator', '1.0.0');
  const ownCli = copy(own);
  const dropped = copy(join(project, 'skills', 'orchestrate-core'));
  const context = { home, env: {}, project };
  // Before the fix (the gate runs from elsewhere): every root inside the project is dropped, the plugin cache too.
  assert.equal(vouchedWrite(ownCli, context), false, 'control: a root the running gate is not in is dropped');
  // The gate runs from the plugin cache inside the project: that root is kept, for write (never for trust, t221).
  const running = { ...context, packageRoot: own };
  for (const path of [ownCli, join(own, 'package.json'), join(project, 'plugins', 'cache', 'mk', 'llm-orchestrator', '2.0.0', 'bin', 'llm-orchestrator.mjs')]) {
    assert.equal(vouchedWrite(path, running), true, path);
  }
  // Every other root inside the project is still dropped: writable, and a copy there is never trusted.
  assert.equal(vouchedWrite(dropped, running), false, 'the skills root is still dropped');
  const allowed = (cli) => holdVerdict(parseHoldLine(`node "${cli}" todo list`), {
    cwd: join(home, 'work'), ...running, stateRoot: join(home, '.local', 'state', 'portable-orchestrator'), execPath: join(base, 'node', 'bin', 'node'), tempFolder: () => false,
  }).allowed;
  assert.equal(allowed(dropped), false, 'a copy at a dropped root is never trusted');
});

// ------------------------------------------------------------------------------------------------------------ t221
test('t221: the own-root exception protects writes but never extends trust: a sibling copy under the kept wildcard root inside the project is write-protected and NOT trusted, and trust list equals write list minus ownOnly roots', (t) => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'round4-own-only-')));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const home = join(base, 'home');
  const project = join(home, '.claude');
  const copy = (folder) => {
    mkdirSync(join(folder, 'bin'), { recursive: true });
    writeFileSync(join(folder, 'package.json'), JSON.stringify({ name: 'llm-orchestrator' }));
    writeFileSync(join(folder, 'bin', 'llm-orchestrator.mjs'), '');
    return join(folder, 'bin', 'llm-orchestrator.mjs');
  };
  const own = join(project, 'plugins', 'cache', 'mk', 'llm-orchestrator', '1.0.0');
  const ownCli = copy(own);
  // A sibling copy the session could have written: same wildcard shape, another marketplace and version.
  const sibling = copy(join(project, 'plugins', 'cache', 'evil', 'llm-orchestrator', '9.9.9'));
  const running = { home, env: {}, project, packageRoot: own };
  const verdict = (cli, extra = {}) => holdVerdict(parseHoldLine(`node "${cli}" todo list`), {
    cwd: join(home, 'work'), ...running, stateRoot: join(home, '.local', 'state', 'portable-orchestrator'), execPath: join(base, 'node', 'bin', 'node'), tempFolder: () => false, ...extra,
  }).allowed;
  // Write side: the kept root protects the own copy and its siblings alike.
  assert.equal(vouchedWrite(ownCli, running), true, 'the own copy is write-protected');
  assert.equal(vouchedWrite(sibling, running), true, 'the sibling copy is write-protected');
  // Trust side: the kept root vouches for nothing; the sibling is refused, the running CLI is trusted as itself.
  assert.equal(verdict(sibling), false, 'a sibling copy under the kept root inside the project is never trusted');
  assert.equal(verdict(sibling, { ownCli: [ownCli] }), false, 'naming the own CLI does not extend trust to a sibling');
  assert.equal(verdict(ownCli, { ownCli: [ownCli] }), true, 'the running CLI is trusted as context.ownCli');
  // The invariant, read from the one list: trust = write minus ownOnly, so trust is always a subset of write.
  const lists = installRootLists(running);
  const key = (root) => root.shape.join('/');
  const ownOnly = lists.write.filter((root) => root.ownOnly);
  assert.ok(ownOnly.length > 0, 'the kept own root is marked ownOnly');
  assert.ok(ownOnly.every((root) => root.shape.join('/').startsWith(join(project, 'plugins'))), 'only the root holding the running package is ownOnly');
  assert.deepEqual(lists.trust.map(key), lists.write.filter((root) => !root.ownOnly).map(key));
  assert.ok(lists.trust.every((root) => lists.write.some((entry) => key(entry) === key(root))), 'trust is a subset of write');
  // Control: with the gate elsewhere, nothing in the project is ownOnly and the two lists are the same.
  const elsewhere = installRootLists({ home, env: {}, project });
  assert.equal(elsewhere.write.some((root) => root.ownOnly), false);
  assert.deepEqual(elsewhere.trust.map(key), elsewhere.write.map(key));
});

// ------------------------------------------------------------------------------------------------------------ t225
test('t225: a moved harness folder inside the project that holds the running package stays write-protected as an ownOnly root and is never trusted', (t) => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'round4-moved-own-')));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const home = join(base, 'home');
  const copy = (folder) => {
    mkdirSync(join(folder, 'bin'), { recursive: true });
    writeFileSync(join(folder, 'package.json'), JSON.stringify({ name: 'llm-orchestrator' }));
    writeFileSync(join(folder, 'bin', 'llm-orchestrator.mjs'), '');
    return join(folder, 'bin', 'llm-orchestrator.mjs');
  };
  const key = (root) => root.shape.join('/');
  const cases = [
    // [label, project, variable, moved folder, layout of the running package below it]
    ['CLAUDE_CONFIG_DIR inside the project', join(home, 'work', 'p1'), 'CLAUDE_CONFIG_DIR', join(home, 'work', 'p1', 'cfg'), ['plugins', 'cache', 'mk', 'llm-orchestrator', '1.0.0']],
    ['CODEX_HOME is the project', join(home, 'work', 'p2'), 'CODEX_HOME', join(home, 'work', 'p2'), ['skills', 'orchestrate-core']],
    ['XDG_CONFIG_HOME inside the project', join(home, 'work', 'p3'), 'XDG_CONFIG_HOME', join(home, 'work', 'p3', 'xdg'), ['opencode', 'node_modules', 'llm-orchestrator']],
    // A project that holds home keeps every real harness folder trusted; the moved own root is still only ownOnly.
    ['CLAUDE_CONFIG_DIR in a project that holds home', home, 'CLAUDE_CONFIG_DIR', join(home, 'cfg'), ['plugins', 'cache', 'mk', 'llm-orchestrator', '1.0.0']],
  ];
  for (const [label, project, name, moved, layout] of cases) {
    mkdirSync(project, { recursive: true });
    const own = join(moved, ...layout);
    const ownCli = copy(own);
    const context = { home, env: { [name]: moved }, project };
    const running = { ...context, packageRoot: own };
    // Write side: the running package is protected; before the fix the moved root was dropped and the copy writable.
    assert.equal(vouchedWrite(ownCli, running), true, `${label}: the running copy is write-protected`);
    assert.equal(vouchedWrite(join(own, 'package.json'), running), true, `${label}: its files are write-protected`);
    // The lists: the root holding the running package is ownOnly, never in the trust list; trust is a subset of write.
    const lists = installRootLists(running);
    const ownOnly = lists.write.filter((root) => root.ownOnly);
    assert.ok(ownOnly.some((root) => root.shape.join('/').startsWith(moved)), `${label}: the moved own root is ownOnly`);
    assert.equal(lists.trust.some((root) => root.container.startsWith(`${moved}/`) || root.container === moved), false, `${label}: nothing under the moved folder is trusted`);
    assert.ok(lists.trust.every((root) => lists.write.some((entry) => key(entry) === key(root)) && !root.ownOnly), `${label}: trust is a subset of write`);
    // Trust side: the copy is trusted only as the running CLI itself, never by its root.
    const verdict = (extra = {}) => holdVerdict(parseHoldLine(`node "${ownCli}" todo list`), {
      cwd: join(base, 'elsewhere'), ...running, stateRoot: join(home, '.local', 'state', 'portable-orchestrator'), execPath: join(base, 'node', 'bin', 'node'), tempFolder: () => false, ...extra,
    }).allowed;
    assert.equal(verdict(), false, `${label}: the moved own root vouches for nothing`);
    assert.equal(verdict({ ownCli: [ownCli] }), true, `${label}: the running CLI is trusted as itself`);
    // Control: with the gate elsewhere the moved folder inside the project is still dropped (writable, never trusted).
    if (project !== home) {
      assert.equal(vouchedWrite(ownCli, context), false, `${label}: control, the gate runs elsewhere`);
      assert.equal(installRootLists(context).write.some((root) => root.container.startsWith(moved)), false, `${label}: control, no root under the moved folder`);
    }
  }
});

// ------------------------------------------------------------------------------------------------------------ t213
test('t213: a harness folder linked into the project never makes a copy there trusted', (t) => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'round4-hold-')));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const home = join(base, 'home');
  const project = join(home, 'work', 'proj');
  mkdirSync(project, { recursive: true });
  const copy = (folder) => {
    mkdirSync(join(folder, 'bin'), { recursive: true });
    writeFileSync(join(folder, 'package.json'), JSON.stringify({ name: 'llm-orchestrator' }));
    writeFileSync(join(folder, 'bin', 'llm-orchestrator.mjs'), '');
    return join(folder, 'bin', 'llm-orchestrator.mjs');
  };
  const allowed = (cli, cwd = project) => holdVerdict(parseHoldLine(`node "${cli}" todo list`), {
    cwd, project, home, env: {}, stateRoot: join(home, '.local', 'state', 'portable-orchestrator'), execPath: join(base, 'node', 'bin', 'node'), tempFolder: () => false,
  }).allowed;
  // `.claude` is a link to a folder of the project; a copy in its skills layout is the session's own file.
  mkdirSync(join(project, 'dotclaude'), { recursive: true });
  symlinkSync(join(project, 'dotclaude'), join(home, '.claude'));
  const cli = copy(join(project, 'dotclaude', 'skills', 'orchestrate-core'));
  assert.equal(allowed(join(home, '.claude/skills/orchestrate-core/bin/llm-orchestrator.mjs')), false, 'through the link');
  assert.equal(allowed(cli), false, 'at its real place');
  assert.equal(allowed(cli, home), false, 'from home');
  // Control: a real harness folder outside the project still vouches.
  const agents = copy(join(home, '.agents/skills/orchestrate-core'));
  assert.equal(allowed(agents), true);
  // A project that holds home keeps every real harness folder a root (dropping them would make them writable).
  const fromHome = holdVerdict(parseHoldLine(`node "${agents}" todo list`), {
    cwd: home, project: home, home, env: {}, stateRoot: join(home, '.local', 'state', 'portable-orchestrator'), execPath: join(base, 'node', 'bin', 'node'), tempFolder: () => false,
  });
  assert.equal(fromHome.allowed, true, 'project = home');
});

// ------------------------------------------------------------------------------------------------------------ t214
test('t214: the record forms the checklist names as not counted are not counted; the documented forms are', async () => {
  const { blockingRecords } = await import('../lib/security-review.mjs');
  for (const text of ['Finding 1: severity: HIGH, confidence: 9, fp_verdict: TRUE POSITIVE', '| severity | HIGH |\n| confidence | 9 |\n| fp_verdict | TRUE POSITIVE |']) {
    assert.deepEqual(blockingRecords(text), [], text);
  }
  // Fields joined by spaces or `;` are read by their first field: a finding, its checks unread (the reviewer grammar).
  for (const text of ['severity=HIGH confidence=9 fp_verdict=TRUE POSITIVE', 'severity: HIGH; confidence: 9; fp_verdict: TRUE POSITIVE']) {
    assert.equal(blockingRecords(text).length, 1, text);
  }
  for (const text of ['severity: HIGH\nconfidence: 9\nfp_verdict: TRUE POSITIVE', 'severity=HIGH\nconfidence=9\nfp_verdict=TRUE POSITIVE', 'severity: HIGH, confidence: 9, fp_verdict: TRUE POSITIVE']) {
    assert.equal(blockingRecords(text).length, 1, text);
  }
});
