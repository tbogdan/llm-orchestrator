// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// One test per cost surface of the invariant (see tests/cost-printer-guard.test.mjs): a figure printed or emitted as a cost,
// a derived saving, total or mean included, carries `estimated` (text) / `usd_estimated: true` (JSON, a derived figure its
// sibling `<key>_estimated: true`) iff at least one of the points it comes from is `usd_estimated`.
//
// The registries are scratch copies of the package with chosen points flagged (tests/cost-registry-fixture.mjs); the real
// CLIs run from a scratch cwd, every dispatch with --dry-run except the two budget cases, which dispatch inside a scratch
// project of their own (never the repository: a real dispatch writes the ledger).
//
// Tests marked GUARD are expected GREEN today: they lock behaviour a fix must keep.
import './state-preload.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

import { buildShardContracts } from '../lib/dispatch-contract.mjs';
import { FRONTIER_SWAP_REGISTRY } from './dispatch-fixture.mjs';
import { costFlagViolations, dispatchDry, inventoryFile, printedFigures, root, routeJson, routeText, runInProject, scratchProject, variantRegistry } from './cost-registry-fixture.mjs';

const CARRIED = { carried: 'all' };
const MEASURED = { carried: 'none' };
const only = (...points) => ({ carried: points });

// The equal-score swap seat under the current registry: BUG_FIX `fix` of the independent code-reviewer in the security area
// maps opus-5-5 xhigh (54 @ $7.36) and swaps to fable-5-2 medium (54 @ $4.68), saving $2.6875 (tests/equal-score-cap.test.mjs).
const SWAP_FIX = ['--task', 'BUG_FIX', '--phase', 'fix', '--role', 'llm-orchestrator:code-reviewer', '--area', 'security', '--harness', 'claude'];
const marked = (text) => printedFigures(text).map((entry) => entry.marked);
const lineOf = (lines, prefix) => lines.find((line) => line.trim().startsWith(prefix)) ?? assert.fail(`no line starting "${prefix}" in:\n${lines.join('\n')}`);
const money = /\$\d[\d.]*/;

// ---------------------------------------------------------------------------
// (a) route --cheapest-thinking: router.mjs 1326-1356 (cheapestThinkingFor), 2164-2166 (the three text lines)
//     Today's lines: `  <name> <effort> — $0.95/task, score 37, ... (incumbent)`, `  Baseline: <model> <effort> — $2.00/task, score 38`,
//     `  Score loss 1; saving $1.05/task`.
// ---------------------------------------------------------------------------

// The explore seat (S T3: claude-sonnet-5-6 high, 38 @ $2.0001). The registry has no seat whose baseline and cheaper
// point sit within 2 points of each other (the X T3 seat admits only medium), so the split is patched in: the medium point
// is given score 37, within 2 points of the baseline and cheaper, so it is the pick; the baseline stays the registry's 38.
const CHEAPEST = ['--task', 'BUG_FIX', '--phase', 'fix', '--role', 'explore', '--area', 'auth', '--harness', 'claude', '--cheapest-thinking'];
const SPLIT = { patch: { 'claude-sonnet-5-6:medium': { score: 53 } } };
const BASELINE_ONLY = { ...SPLIT, ...only('claude-sonnet-5-6:high') };
const PICK_ONLY = { ...SPLIT, ...only('claude-sonnet-5-6:medium') };

function cheapestLines(spec) {
  const lines = routeText(spec, CHEAPEST);
  const at = lines.findIndex((line) => line.startsWith('Cheapest thinking for'));
  assert.ok(at !== -1, `no cheapest-thinking block in:\n${lines.join('\n')}`);
  return { pick: lines[at + 1], baseline: lines[at + 2], saving: lines[at + 3] };
}

test('(a) cheapest-thinking on a carried registry: pick, baseline and saving lines each say estimated (router.mjs:2164-2166)', () => {
  const { pick, baseline, saving } = cheapestLines(CARRIED);
  assert.deepEqual(marked(pick), [true], `the pick line is not marked: ${pick}`);
  assert.deepEqual(marked(baseline), [true], `the baseline line is not marked: ${baseline}`);
  assert.deepEqual(marked(saving), [true], `the saving line (derived from two carried points) is not marked: ${saving}`);
});

test('(a) cheapest-thinking on a measured twin: none of the three lines says estimated', () => {
  const { pick, baseline, saving } = cheapestLines(MEASURED);
  for (const line of [pick, baseline, saving]) assert.ok(money.test(line) && !/estimated/.test(line), `a measured line is marked: ${line}`);
});

test('(a) cheapest-thinking with a carried baseline and a measured pick: pick unmarked, baseline and the derived saving marked (router.mjs:1354)', () => {
  const { pick, baseline, saving } = cheapestLines(BASELINE_ONLY);
  assert.match(pick, /Medium|medium/, `the pick is not the medium seat: ${pick}`);
  assert.deepEqual(marked(pick), [false], `the measured pick is marked: ${pick}`);
  assert.deepEqual(marked(baseline), [true], `the carried baseline is not marked: ${baseline}`);
  assert.deepEqual(marked(saving), [true], `a saving against a carried baseline is not marked: ${saving}`);
});

test('(a) cheapest-thinking with a carried pick and a measured baseline: pick and saving marked, baseline unmarked', () => {
  const { pick, baseline, saving } = cheapestLines(PICK_ONLY);
  assert.deepEqual(marked(pick), [true], `the carried pick is not marked: ${pick}`);
  assert.deepEqual(marked(baseline), [false], `the measured baseline is marked: ${baseline}`);
  assert.deepEqual(marked(saving), [true], `a saving to a carried pick is not marked: ${saving}`);
});

test('(a) cheapest-thinking --json: the pick and the baseline flag usd_estimated, the saving flags savings_usd_per_task_estimated (router.mjs:1337, :1352, :1354)', () => {
  const carried = routeJson(CARRIED, CHEAPEST).cheapest_thinking;
  assert.equal(carried.usd_estimated, true, 'the pick');
  assert.equal(carried.baseline.usd_estimated, true, 'the baseline');
  assert.equal(carried.savings_usd_per_task_estimated, true, 'the saving');
  const measured = routeJson(MEASURED, CHEAPEST).cheapest_thinking;
  for (const holder of [measured, measured.baseline]) assert.equal('usd_estimated' in holder, false, 'a measured figure has no usd_estimated key');
  assert.equal('savings_usd_per_task_estimated' in measured, false);
  const split = routeJson(BASELINE_ONLY, CHEAPEST).cheapest_thinking;
  assert.equal('usd_estimated' in split, false, 'the measured pick');
  assert.equal(split.baseline.usd_estimated, true, 'the carried baseline');
  assert.equal(split.savings_usd_per_task_estimated, true, 'a saving against a carried baseline');
});

// ---------------------------------------------------------------------------
// (b) route --json equal_score.swap (bin/route.mjs:215): the swap (fable medium) replaces the mapped seat (opus xhigh)
// ---------------------------------------------------------------------------

const SWAP = 'claude-opus-5-6:high';
const MAPPED = 'claude-opus-5-6:xhigh';

test('(b) equal_score.swap: saved_usd, derived from the swap and the mapped seat, is flagged when either is carried (route.mjs:215)', () => {
  for (const [name, spec, swapFlag, mappedFlag] of [['both carried', CARRIED, true, true], ['swap carried', only(SWAP), true, false], ['mapped carried', only(MAPPED), false, true]]) {
    const { swap, mapped } = routeJson(spec, SWAP_FIX).equal_score;
    assert.ok(swap && mapped, `${name}: the case has no swap`);
    assert.equal(swap.usd_estimated === true, swapFlag, `${name}: swap.usd_estimated`);
    assert.equal(mapped.usd_estimated === true, mappedFlag, `${name}: mapped.usd_estimated`);
    assert.equal(swap.saved_usd_estimated, true, `${name}: swap.saved_usd (derived) has no saved_usd_estimated: true`);
  }
  const { swap } = routeJson(MEASURED, SWAP_FIX).equal_score;
  assert.equal('usd_estimated' in swap, false);
  assert.equal('saved_usd_estimated' in swap, false, 'a saving of two measured points has no flag');
});

test('(b) the equal-score reason line: the saving carries estimated exactly when the swap or the mapped seat is carried', () => {
  const saves = (spec) => routeText(spec, SWAP_FIX).find((line) => line.startsWith('equal-score:')) ?? assert.fail('no equal-score line');
  for (const spec of [CARRIED, only(SWAP), only(MAPPED)]) {
    assert.match(saves(spec), /saves ~\$\d[\d.]*\/task estimated/, `the saving is not marked: ${saves(spec)}`);
  }
  assert.doesNotMatch(saves(MEASURED), /estimated/, 'a measured swap is marked');
});

// ---------------------------------------------------------------------------
// (c) route --flow, a mixed phase whose NON-head group is carried
//     INCIDENT MODERATE area auth: specialist_evidence seats the tracer on sonnet high (the non-head group) and the
//     backend-fixer on opus medium (the head: the dearest group). Only the tracer's point is carried.
// ---------------------------------------------------------------------------

const MIXED_FLOW = ['--task', 'INCIDENT', '--flow', '--complexity', 'MODERATE', '--area', 'auth', '--harness', 'claude'];
const NON_HEAD = only('claude-sonnet-5-6:high');

const phaseOf = (flow, name) => flow.phases.find((phase) => phase.phase === name) ?? assert.fail(`no phase ${name}`);

test('(c) a mixed phase with a carried non-head group: the phase is flagged, its text line says estimated (router.mjs:1970, :2011, :2178)', () => {
  const flow = routeJson(NON_HEAD, MIXED_FLOW);
  const phase = phaseOf(flow, 'specialist_evidence');
  assert.equal(phase.role_groups.length, 2, 'the phase is not mixed');
  const [head, other] = [phase.role_groups.find((group) => group.model === 'claude-opus-5-6'),phase.role_groups.find((group) => group.model === 'claude-sonnet-5-6')];
  assert.ok(head && other, `unexpected groups: ${JSON.stringify(phase.role_groups)}`);
  assert.notEqual(head.usd_estimated, true, 'the head group is measured in this registry');
  assert.equal(other.usd_estimated, true, 'the non-head group is carried');
  // The phase cost sums both groups: one carried source flags it.
  assert.ok(phase.usd_estimated === true || phase.est_usd_phase_estimated === true, `the phase cost (est_usd_phase ${phase.est_usd_phase}) sums a carried group but carries no flag (usd_estimated ${phase.usd_estimated})`);
  const line = lineOf(routeText(NON_HEAD, MIXED_FLOW), 'specialist_evidence —');
  assert.equal(printedFigures(line)[0]?.marked, true, `the phase cost is not marked estimated: ${line}`);
});

test('(c) GUARD: the role line of a mixed phase marks the carried group and only it', () => {
  const lines = routeText(NON_HEAD, MIXED_FLOW);
  const at = lines.findIndex((line) => line.trim().startsWith('specialist_evidence —'));
  const roles = lines[at + 1];
  assert.match(roles, /roles:/);
  const [tracer, fixer] = [roles.split('; ').find((part) => part.includes('route-data-flow-tracer')), roles.split('; ').find((part) => part.includes('backend-fixer'))];
  assert.deepEqual(marked(tracer), [true], `the carried group is not marked: ${tracer}`);
  assert.deepEqual(marked(fixer), [false], `the measured group is marked: ${fixer}`);
});

test('(c) the flow total and mean include the carried costs and carry the flag, in JSON and in the Dispatches line (router.mjs:2090-2103, :2184)', () => {
  const flow = routeJson(NON_HEAD, MIXED_FLOW);
  const sum = flow.phases.reduce((total, phase) => total + (phase.est_usd_phase ?? 0), 0);
  assert.equal(flow.est_total_usd, Number(sum.toFixed(4)), 'GUARD: a carried cost stays in the total');
  assert.equal(flow.est_total_usd_estimated, true, 'est_total_usd sums a carried cost');
  assert.equal(flow.mean_usd_per_task_estimated, true, 'mean_usd_per_task averages a carried cost');
  const line = lineOf(routeText(NON_HEAD, MIXED_FLOW), 'Dispatches:');
  const total = line.slice(line.indexOf('total'), line.indexOf('mean'));
  const mean = line.slice(line.indexOf('mean'), line.indexOf('(healthy'));
  assert.deepEqual(marked(total), [true], `the total is not marked: ${line}`);
  assert.deepEqual(marked(mean), [true], `the mean is not marked: ${line}`);
});

test('(c) the flow of a measured twin flags its total (an assumed fan-out) and nothing else in the total and mean', () => {
  const flow = routeJson(MEASURED, MIXED_FLOW);
  assert.equal(flow.est_total_usd_estimated, true, 'a flow total is always flagged: the fan-out is assumed');
  assert.equal(flow.total_estimated, true);
  assert.equal(typeof flow.total_estimated_reason, 'string');
  assert.equal('mean_usd_per_task_estimated' in flow, false, 'the mean of measured costs is not flagged');
  for (const phase of flow.phases) assert.equal('usd_estimated' in phase, false, `${phase.phase}: usd_estimated is present on a measured phase (router.mjs:2011 writes false)`);
  const line = lineOf(routeText(MEASURED, MIXED_FLOW), 'Dispatches:');
  assert.deepEqual(marked(line), [true, false], line);
});

test('(c) the cost-band warning names its mean as estimated when the mean averages a carried cost (router.mjs:2097-2098)', () => {
  // REFACTOR SIMPLE with no area on a carried registry whose every $/task is tripled: the mean is above the $1.42 ceiling, so the warning prints the mean.
  // (A risk-floor flow is not used: every dispatch a floor forces is left out of the ceiling check, tests/flow-floor-warning.test.mjs.)
  const patch = {};
  for (const model of variantRegistry({}).models) {
    for (const [effort, point] of Object.entries(model.measured ?? {})) if (typeof point.usd_per_task === 'number') patch[`${model.key}:${effort}`] = { usd_per_task: Math.round(point.usd_per_task * 3 * 10000) / 10000 };
  }
  const lines = routeText({ ...CARRIED, patch }, ['--task', 'REFACTOR', '--flow', '--complexity', 'SIMPLE', '--harness', 'claude']);
  const warning = lines.find((line) => /warning: mean ~?\$/.test(line));
  assert.ok(warning, `no mean warning in the case:\n${lines.join('\n')}`);
  assert.equal(printedFigures(warning)[0]?.marked, true, `the warned mean is not marked: ${warning}`);
});

test('(c) dispatch-contract flowLedger (:482): a plan whose one shard is carried keeps it in the total and flags the total, the mean and the shard', () => {
  const flow = { task_type: 'BUG_FIX', complexity: 'MODERATE', harness: 'claude', shards: [
    { id: 'fix', task_type: 'BUG_FIX', phase: 'fix', role: 'backend-fixer' },
    { id: 'review', task_type: 'BUG_FIX', phase: 'review', role: 'code-reviewer', depends_on: ['fix'] },
  ] };
  const probe = JSON.parse(JSON.stringify(buildShardContracts(flow, { harness: 'claude', topModels: variantRegistry(CARRIED) })));
  const [fix, review] = probe.shards.map((entry) => entry.routing);
  // Carry only the fix shard's seat.
  const carriedPoint = `${String(fix.model_effective)}:${fix.effort_effective}`;
  const reviewPoint = `${String(review.model_effective)}:${review.effort_effective}`;
  assert.notEqual(carriedPoint, reviewPoint, 'the two shards share a point: the case cannot split them');
  const plan = JSON.parse(JSON.stringify(buildShardContracts(flow, { harness: 'claude', topModels: variantRegistry(only(carriedPoint)) })));
  const [one, two] = plan.shards.map((entry) => entry.routing);
  assert.equal(one.usd_estimated, true, 'the carried shard routing has no usd_estimated: true (dispatch-contract.mjs:391)');
  assert.equal('usd_estimated' in two, false, 'the measured shard routing carries a flag');
  assert.equal(plan.ledger.est_total_usd, Number((one.est_usd_per_task + two.est_usd_per_task).toFixed(4)), 'a carried cost stays in the ledger total');
  assert.equal(plan.ledger.est_total_usd_estimated, true, 'the ledger total sums a carried shard (dispatch-contract.mjs:482)');
  assert.equal(plan.ledger.mean_usd_per_task_estimated, true, 'the ledger mean averages a carried shard');
  const clean = JSON.parse(JSON.stringify(buildShardContracts(flow, { harness: 'claude', topModels: variantRegistry(MEASURED) })));
  assert.equal(clean.ledger.est_total_usd_estimated, true, 'a plan total is always flagged: it rests on an assumed fan-out');
  assert.equal(clean.ledger.total_estimated, true);
  assert.equal('mean_usd_per_task_estimated' in clean.ledger, false, 'the mean of measured costs is not flagged');
});

// ---------------------------------------------------------------------------
// (d) the ranked heading and its legend (router.mjs:2139-2145)
//     Today: `Ranked eligible models (cheapest measured $/task first):`; the legend prints only for a bridge-estimated row.
// ---------------------------------------------------------------------------

const rankedHeadings = (lines) => lines.filter((line) => line.startsWith('Ranked eligible models'));

test('(d) the ranked heading does not claim measured over a carried row, and the legend prints when only usd_estimated rows exist', () => {
  for (const spec of [CARRIED, only(MAPPED)]) {
    const lines = routeText(spec, SWAP_FIX);
    const headings = rankedHeadings(lines);
    assert.ok(headings.length > 0, 'no ranked heading');
    for (const heading of headings) assert.doesNotMatch(heading, /measured/, `the heading says measured over a carried row: ${heading}`);
    assert.ok(lines.some((line) => /^\s*~ estimated:/.test(line)), `the legend does not print for rows with only a carried $/task:\n${lines.filter((line) => line.includes('$')).join('\n')}`);
  }
});

test('(d) GUARD: on a measured twin the heading keeps its wording and no legend prints', () => {
  const lines = routeText(MEASURED, SWAP_FIX);
  for (const heading of rankedHeadings(lines)) assert.match(heading, /cheapest measured \$\/task first/);
  assert.ok(!lines.some((line) => /^\s*~ estimated:/.test(line)), 'a legend prints with no estimated row');
});

// ---------------------------------------------------------------------------
// (e) budget status `saved $`: bin/budget.mjs:75, lib/budget.mjs:332, bin/dispatch.mjs:397-398
// ---------------------------------------------------------------------------

function spend(spec, project, extra) {
  const result = runInProject(spec, project, 'bin/budget.mjs', ['spend', '--tier', 'F', '--kind', 'equal-score', '--signature', 'cost-surfaces', '--swapped-from', 'claude-opus-5-6:xhigh', ...extra]);
  assert.equal(result.status, 0, `budget spend ${extra.join(' ')} exited ${result.status}: ${result.stderr}${result.stdout}`);
}
const status = (project, json = false) => {
  const result = runInProject(MEASURED, project, 'bin/budget.mjs', ['status', ...(json ? ['--json'] : [])]);
  assert.equal(result.status, 0, result.stderr);
  return json ? JSON.parse(result.stdout) : result.stdout.split('\n').find((line) => line.startsWith('Equal-score:'));
};

test('(e) budget status: a swap recorded as estimated prints `saved ~$X estimated` and flags saved_usd_estimated (bin/budget.mjs:75, lib/budget.mjs:332)', () => {
  const project = scratchProject();
  spend(MEASURED, project, ['--saves', '0.4104', '--saves-estimated']);
  assert.match(status(project), /saved ~\$0\.41 estimated/, status(project));
  assert.equal(status(project, true).equal_score.saved_usd_estimated, true);
});

test('(e) budget status: old ledger records with no flag count as measured and are not labelled', () => {
  const project = scratchProject();
  spend(MEASURED, project, ['--saves', '0.4104']);
  assert.doesNotMatch(status(project), /estimated/, 'a record with no flag is labelled');
  assert.equal('saved_usd_estimated' in status(project, true).equal_score, false);
});

test('(e) budget status: the total is flagged when any swap of the window is estimated, and keeps both figures in the sum', () => {
  const project = scratchProject();
  spend(MEASURED, project, ['--saves', '0.5']);
  spend(MEASURED, project, ['--saves', '0.25', '--saves-estimated']);
  assert.match(status(project), /saved ~\$0\.75 estimated/, status(project));
  const json = status(project, true).equal_score;
  assert.equal(json.saved_usd, 0.75);
  assert.equal(json.saved_usd_estimated, true);
});

test('(e) a dispatch whose swap is seated on a carried point records an estimated saving that budget status labels (bin/dispatch.mjs:397-398)', () => {
  // The live registry has no swap onto tier F (the only swaps the budget records), so every variant also patches Fable 5.2 `xhigh`
  // to 62 @ $2.00 (FRONTIER_SWAP_REGISTRY): it replaces the mapped Opus 5.6 `xhigh` and saves $1.48.
  const swapOnF = (spec) => ({ ...spec, patch: FRONTIER_SWAP_REGISTRY.patch });
  for (const [name, spec, labelled] of [['both carried', swapOnF(CARRIED), true], ['only the mapped seat carried', swapOnF(only(MAPPED)), true], ['measured twin', swapOnF(MEASURED), false]]) {
    const project = scratchProject();
    const dispatched = runInProject(spec, project, 'bin/dispatch.mjs', ['--task-type', 'BUG_FIX', '--phase', 'fix', '--role', 'llm-orchestrator:code-reviewer', '--area', 'security', '--complexity', 'MODERATE', '--harness', 'claude']);
    assert.equal(dispatched.status, 0, `${name}: dispatch exited ${dispatched.status}: ${dispatched.stderr}`);
    assert.match(status(project) ?? '', /1 equal-score swap/, `${name}: the dispatch recorded no swap`);
    if (labelled) assert.match(status(project), /saved ~\$\d[\d.]* estimated/, `${name}: ${status(project)}`);
    else assert.doesNotMatch(status(project), /estimated/, `${name}: ${status(project)}`);
  }
});

// ---------------------------------------------------------------------------
// (f) dispatch --dry-run, the below-tier evidence line: GUARD (locks nit 4e)
//     `evidence: $A per task (estimated) on S T2 vs $B (estimated) on W T2, the tier below: $D more`
//     Chosen seat: sonnet 5.6 medium (S T2, routed, no swap). Below seat: haiku medium (W T2).
// ---------------------------------------------------------------------------

const CHOSEN = 'claude-sonnet-5-6:medium';
const BELOW = 'claude-haiku-5-5:medium';
const FIX = ['--task-type', 'BUG_FIX', '--phase', 'fix', '--role', 'backend-fixer', '--complexity', 'MODERATE', '--harness', 'claude'];

function evidenceSegments(spec) {
  const line = dispatchDry(spec, FIX).find((entry) => / vs /.test(entry) && entry.startsWith('evidence:')) ?? assert.fail('no below-tier evidence line');
  const [chosen, below] = line.split(' vs ');
  const [belowFigure, delta] = [below.split(', the tier below')[0], below.split('the tier below:')[1] ?? ''];
  return { line, chosen, belowFigure, delta };
}

test('(f) GUARD: the below-tier evidence line marks each side by its own point: chosen carried + below measured, and the reverse', () => {
  for (const [name, spec, chosenFlag, belowFlag] of [['chosen carried, below measured', only(CHOSEN), true, false], ['chosen measured, below carried', only(BELOW), false, true], ['both carried', CARRIED, true, true], ['both measured', MEASURED, false, false]]) {
    const { line, chosen, belowFigure } = evidenceSegments(spec);
    assert.equal(/estimated/.test(chosen), chosenFlag, `${name}: the chosen segment is ${chosenFlag ? 'unmarked' : 'marked'}: ${line}`);
    assert.equal(/estimated/.test(belowFigure), belowFlag, `${name}: the below segment is ${belowFlag ? 'unmarked' : 'marked'}: ${line}`);
  }
});

test('(f) the delta of the below-tier line (`$D more`/`less`) says estimated when either side is carried, and not when both are measured', () => {
  for (const [name, spec, flagged] of [['chosen carried', only(CHOSEN), true], ['below carried', only(BELOW), true], ['both carried', CARRIED, true], ['both measured', MEASURED, false]]) {
    const { line, delta } = evidenceSegments(spec);
    assert.equal(/estimated/.test(delta), flagged, `${name}: the delta "${delta}" is ${flagged ? 'unmarked' : 'marked'}: ${line}`);
  }
});

// ---------------------------------------------------------------------------
// (g) docs: a carried cost is KEPT by --cheapest-thinking and marked `estimated`
// ---------------------------------------------------------------------------

const read = (path) => readFileSync(join(root, path), 'utf8');
const paragraphs = (text) => text.split(/\n\s*\n/);

test('(g) policies/routing.md does not claim --cheapest-thinking ignores estimated points (lines ~516, 669, 686, 736)', () => {
  const text = read('policies/routing.md');
  assert.doesNotMatch(text, /`--cheapest-thinking`\s+ignores/, 'policies/routing.md:669 still says --cheapest-thinking ignores estimated points');
  const block = paragraphs(text).find((paragraph) => /An estimate never dominates a measured point/.test(paragraph)) ?? assert.fail('the estimated-points paragraph moved');
  assert.match(block, /`--cheapest-thinking`[^.]*\b(keeps|includes|counts)\b[^.]*(carried|usd_estimated)/i, 'the paragraph must say --cheapest-thinking keeps carried-cost (usd_estimated) points');
  assert.match(block, /`--cheapest-thinking`[\s\S]*marks? (them|it|the figure)[^.]*`estimated`|`estimated`[^.]*`--cheapest-thinking`/i, 'the paragraph must say --cheapest-thinking marks them `estimated`');
});

test('(g) every paragraph of policies/routing.md that quotes a `~$` figure beside --cheapest-thinking says estimated (lines ~516, 736)', () => {
  for (const paragraph of paragraphs(read('policies/routing.md')).filter((entry) => entry.includes('--cheapest-thinking') && /~\$\d/.test(entry))) {
    assert.match(paragraph, /\bestimated\b/, `no "estimated" beside the figure: ${paragraph.slice(0, 160)}`);
  }
});

test('(g) docs/REFERENCE.md says the --cheapest-thinking score is measured and a carried $/task is marked estimated (line ~1473)', () => {
  const line = read('docs/REFERENCE.md').split('\n').find((entry) => entry.startsWith('- `--cheapest-thinking`')) ?? assert.fail('the --cheapest-thinking bullet moved');
  assert.match(line, /measured score|score is measured/, line);
  assert.match(line, /carried[^.]*`?estimated`?|`?estimated`?[^.]*carried/i, `the bullet does not say a carried $/task is marked estimated: ${line}`);
});

// ---------------------------------------------------------------------------
// (h) a BRIDGED point (owner decision 20 Dec: a bridged point's cost counts as estimated EVERYWHERE)
//     The registry keeps the `estimated` (bridge) map of the named (model, effort) points only, and their measured score is
//     null, so the router's pointOf seats the bridge: score AND $/task are estimated. Every other point is measured
//     (carried: 'none'), so the only flag a surface may carry is the bridged seat's.
//     B1: GPT-5.6 Terra and GPT-5.6 Luna bridged, an inventory exposing only those two: the seat IS the bridged point.
//     B2: GPT-5.6 Terra bridged, an inventory exposing it and GPT-6 Luna: the mapped seat is bridged (Terra medium, 25 @
//         $0.3496) and the equal-score swap is measured (GPT-6 Luna max, 24 @ $0.27): saved_usd is derived from a bridge.
//     Today: rank text marks the row (`~$0.35/task estimated`, router.mjs:2150 rowEstimated), but costFields (router.mjs
//     seatRow, :998) emits no usd_estimated for the bridge point, seatFigures (router.mjs:1501-1504) prints the figure
//     unmarked, the swap's saving (router.mjs:1799 costFlag) and the phase's `replaces ... ($X/task)` (router.mjs:2198) too.
// ---------------------------------------------------------------------------

const EFFORTS = ['low', 'medium', 'high', 'xhigh'];
const B1 = { carried: 'none', bridged: [...EFFORTS.map((effort) => `gpt-5-6-terra:${effort}`), ...EFFORTS.map((effort) => `gpt-5-6-luna:${effort}`)] };
const B2 = { carried: 'none', bridged: EFFORTS.map((effort) => `gpt-5-6-terra:${effort}`) };
const I1 = inventoryFile('codex', ['gpt-5.6-terra', 'gpt-5.6-luna']);
const I2 = inventoryFile('codex', ['gpt-5.6-terra', 'gpt-6-luna']);
const CODEX_FIX = ['--task', 'BUG_FIX', '--phase', 'fix', '--role', 'backend-fixer', '--complexity', 'MODERATE', '--harness', 'codex'];
const B1_FIX = [...CODEX_FIX, '--inventory', I1];
const B2_FIX = [...CODEX_FIX, '--inventory', I2];
const bridgeOf = (key, effort) => variantRegistry(B1).models.find((model) => model.key === key).estimated[effort];
const TERRA_MEDIUM = bridgeOf('gpt-5-6-terra', 'medium');
const isBridged = (spec, model, effort) => spec.bridged.includes(`${model}:${effort}`);

test('(h) GUARD: the B1 seat and the B2 mapped seat ARE the bridged Terra medium (the fixture case holds)', () => {
  const one = routeJson(B1, B1_FIX);
  assert.deepEqual([one.seat.model, one.seat.effort, one.seat.est_usd_per_task], ['gpt-5-6-terra', 'medium', TERRA_MEDIUM.usd_per_task]);
  assert.equal(one.equal_score.mapped.estimated, true, 'the mapped row is the bridge (row.estimated)');
  const two = routeJson(B2, B2_FIX);
  assert.deepEqual([two.equal_score.mapped.model, two.equal_score.mapped.effort], ['gpt-5-6-terra', 'medium']);
  assert.deepEqual([two.equal_score.swap.model, two.equal_score.swap.effort], ['gpt-6-luna', 'max'], 'the swap is a measured point');
});

test('(h) rank: the bridged JSON row carries usd_estimated: true (router.mjs seatRow costFields), and only it', () => {
  const json = routeJson(B1, B1_FIX);
  const row = json.ranked_models.find((entry) => entry.model === 'gpt-5-6-terra' && entry.effort === 'medium') ?? assert.fail('no bridged row');
  assert.equal(row.usd_estimated, true, `the bridged ranked row has no usd_estimated: true: ${JSON.stringify({ est: row.est_usd_per_task, usd_estimated: row.usd_estimated, estimated: row.estimated })}`);
  for (const other of json.ranked_models.filter((entry) => typeof entry.est_usd_per_task === 'number' && !isBridged(B1, entry.model, entry.effort))) {
    assert.equal('usd_estimated' in other, false, `${other.model} ${other.effort}: a measured row is flagged`);
  }
});

test('(h) GUARD: rank text prints the bridged row as `~$X/task estimated`', () => {
  const line = routeText(B1, B1_FIX).find((entry) => entry.trim().startsWith('GPT-5.6 Terra medium —')) ?? assert.fail('no bridged rank line');
  assert.ok(line.includes(`~$${TERRA_MEDIUM.usd_per_task.toFixed(2)}/task estimated`), line);
});

test('(h) seatFigures: the reason line marks a bridged figure `~$X/task estimated` right after it (router.mjs:1501-1504)', () => {
  const kept = routeText(B1, B1_FIX).find((entry) => entry.startsWith('equal-score:')) ?? assert.fail('no equal-score line');
  assert.ok(kept.includes(`estimated score ${TERRA_MEDIUM.score}, ~$${TERRA_MEDIUM.usd_per_task}/task estimated;`), `the bridged seat's figure is not marked in: ${kept}`);
  const swapped = routeText(B2, B2_FIX).find((entry) => entry.startsWith('equal-score:')) ?? assert.fail('no equal-score line');
  assert.ok(swapped.includes(`replaces gpt-5.6-terra medium (estimated score ${TERRA_MEDIUM.score}, ~$${TERRA_MEDIUM.usd_per_task}/task estimated;`), `the bridged mapped figure is not marked in: ${swapped}`);
  assert.match(swapped, /^equal-score: gpt-6-luna max \(score 24, \$0\.27\/task\) replaces/, 'GUARD: the measured swap stays unmarked');
});

test('(h) route --json: the bridged seat, equal_score.mapped and a saving derived from a bridged mapped seat are flagged', () => {
  const one = routeJson(B1, B1_FIX);
  assert.equal(one.seat.usd_estimated, true, `seat: ${JSON.stringify(one.seat)}`);
  assert.equal(one.equal_score.mapped.usd_estimated, true, 'equal_score.mapped');
  const two = routeJson(B2, B2_FIX);
  assert.equal(two.equal_score.mapped.usd_estimated, true, 'B2 equal_score.mapped');
  assert.equal('usd_estimated' in two.equal_score.swap, false, 'the measured swap seat carries no flag');
  assert.ok(two.equal_score.swap.saved_usd > 0, 'GUARD: the swap saves');
  assert.equal(two.equal_score.swap.saved_usd_estimated, true, `swap.saved_usd ${two.equal_score.swap.saved_usd} is derived from the bridged mapped seat but has no saved_usd_estimated`);
  assert.equal('usd_estimated' in two.seat, false, 'the seat is the measured swap');
  const text = routeText(B2, B2_FIX).find((entry) => entry.startsWith('equal-score:'));
  assert.match(text, /saves ~\$\d[\d.]*\/task estimated/, `the saving against a bridged seat is not marked: ${text}`);
});

test('(h) route --json and dispatch --dry-run --json carry the bridged seat identically: figure and flag (layer 2, bridged mode)', () => {
  const route = routeJson(B1, B1_FIX);
  const dispatched = dispatchDry(B1, ['--task-type', 'BUG_FIX', '--phase', 'fix', '--role', 'backend-fixer', '--complexity', 'MODERATE', '--harness', 'codex', '--inventory', I1], { json: true });
  assert.equal(dispatched.dispatch.est_usd_per_task, route.seat.est_usd_per_task, 'GUARD: one figure');
  assert.equal(dispatched.dispatch.effort, route.seat.effort, 'GUARD: one effort');
  assert.equal(dispatched.dispatch.usd_estimated, true, `dispatch.usd_estimated (dispatch.estimated is ${dispatched.dispatch.estimated})`);
  assert.equal(dispatched.dispatch.usd_estimated, route.seat.usd_estimated, 'route and dispatch disagree on the flag');
  for (const [name, json] of [['route', route], ['dispatch', dispatched], ['route B2', routeJson(B2, B2_FIX)]]) {
    const violations = costFlagViolations(json, { bridged: name === 'route B2' ? B2.bridged : B1.bridged });
    assert.deepEqual(violations, [], `${name}: ${violations.length} figure(s) off the bridged rule`);
  }
});

test('(h) the same bridged seat reads the same on every surface: rank row, seatFigures text and JSON', () => {
  const json = routeJson(B1, B1_FIX);
  const lines = routeText(B1, B1_FIX);
  const row = json.ranked_models.find((entry) => entry.model === 'gpt-5-6-terra' && entry.effort === 'medium');
  const usd = TERRA_MEDIUM.usd_per_task;
  // One figure everywhere (the rank table prints it at two decimals).
  for (const [name, value] of [['ranked row', row.est_usd_per_task], ['seat', json.seat.est_usd_per_task], ['mapped', json.equal_score.mapped.est_usd_per_task]]) assert.equal(value, usd, name);
  const rank = printedFigures(lines.find((entry) => entry.trim().startsWith('GPT-5.6 Terra medium —')))[0];
  const reason = printedFigures(lines.find((entry) => entry.startsWith('equal-score:')))[0];
  assert.equal(rank.figure, `~$${usd.toFixed(2)}/task`);
  assert.equal(reason.figure.replace(/^~/, ''), `$${usd}/task`);
  // One flag everywhere.
  assert.deepEqual([row.usd_estimated === true, json.seat.usd_estimated === true, json.equal_score.mapped.usd_estimated === true, rank.marked, reason.marked], [true, true, true, true, true]);
});

test('(h) a flow on bridged seats: every bridged phase and group is flagged in JSON, its `replaces` figure is marked, the total keeps out the bridges', () => {
  const args = ['--task', 'BUG_FIX', '--flow', '--complexity', 'MODERATE', '--harness', 'codex', '--inventory', I2];
  const flow = routeJson(B2, args);
  const violations = costFlagViolations(flow, { bridged: B2.bridged });
  assert.deepEqual(violations, [], `${violations.length} figure(s) off the bridged rule`);
  for (const phase of flow.phases.filter((entry) => isBridged(B2, entry.model, entry.effort))) {
    assert.equal(phase.estimated, true, `GUARD: ${phase.phase} is an estimated phase`);
    assert.ok(phase.usd_estimated === true || phase.est_usd_phase_estimated === true, `${phase.phase}: the bridged phase cost ${phase.est_usd_phase} has no flag`);
  }
  // A phase whose swap replaced a bridged seat prints the replaced figure; it is a bridge, so it is marked.
  const lines = routeText(B2, args);
  const swappedPhases = lines.filter((line) => /equal-score: replaces gpt-5-6-terra/.test(line));
  assert.ok(swappedPhases.length > 0, 'no phase replaced the bridged seat');
  for (const line of swappedPhases) {
    const replaced = line.slice(line.indexOf('equal-score: replaces'));
    assert.deepEqual(printedFigures(replaced).map((entry) => entry.marked), [true], `the replaced bridged figure is not marked: ${line.trim()}`);
  }
  // GUARD: totals still read the raw flags: a bridged phase stays out of the total.
  const counted = flow.phases.filter((phase) => phase.estimated !== true).reduce((sum, phase) => sum + phase.est_usd_phase, 0);
  assert.equal(flow.est_total_usd, Number(counted.toFixed(4)));
});

// Picks and the grid are unchanged by the flag: the seat of every case, as today. Captured 20 Dec on the fixture above;
// a change here is a routing change, not a cost-label change.
const GOLDEN_PICKS = [
  [B1, I1, ['--task', 'BUG_FIX', '--phase', 'fix', '--role', 'backend-fixer', '--complexity', 'SIMPLE'], ['gpt-5-6-terra', 'low']],
  [B1, I1, ['--task', 'BUG_FIX', '--phase', 'fix', '--role', 'backend-fixer', '--complexity', 'MODERATE'], ['gpt-5-6-terra', 'medium']],
  [B1, I1, ['--task', 'INVESTIGATION', '--phase', 'explore', '--role', 'explore', '--complexity', 'SIMPLE'], ['gpt-5-6-luna', 'low']],
  [B1, I1, ['--task', 'BUG_FIX', '--phase', 'review', '--role', 'code-reviewer', '--complexity', 'MODERATE'], ['gpt-5-6-terra', 'medium']],
  [B1, I1, ['--task', 'BUG_FIX', '--flow', '--complexity', 'MODERATE'], [['reproduce', 'gpt-5-6-luna', 'low'], ['hypothesis', 'gpt-5-6-terra', 'high'], ['fix', 'gpt-5-6-terra', 'medium'], ['regression_test', 'gpt-5-6-terra', 'medium'], ['review', 'gpt-5-6-terra', 'medium']]],
  [B1, I1, ['--task', 'FEATURE', '--flow', '--complexity', 'MODERATE'], [['plan', 'gpt-5-6-terra', 'high'], ['tdd', 'gpt-5-6-terra', 'medium'], ['implementation', 'gpt-5-6-terra', 'medium'], ['mechanical', 'gpt-5-6-luna', 'low'], ['review', 'gpt-5-6-terra', 'high'], ['re_review', 'gpt-5-6-terra', 'low']]],
  [B2, I2, ['--task', 'BUG_FIX', '--phase', 'fix', '--role', 'backend-fixer', '--complexity', 'MODERATE'], ['gpt-6-luna', 'max']],
  [B2, I2, ['--task', 'BUG_FIX', '--flow', '--complexity', 'MODERATE'], [['reproduce', 'gpt-6-luna', 'low'], ['hypothesis', 'gpt-5-6-terra', 'high'], ['fix', 'gpt-6-luna', 'max'], ['regression_test', 'gpt-6-luna', 'max'], ['review', 'gpt-5-6-terra', 'medium']]],
  [B2, I2, ['--task', 'FEATURE', '--flow', '--complexity', 'MODERATE'], [['plan', 'gpt-5-6-terra', 'high'], ['tdd', 'gpt-6-luna', 'max'], ['implementation', 'gpt-6-luna', 'max'], ['mechanical', 'gpt-6-luna', 'low'], ['review', 'gpt-5-6-terra', 'high'], ['re_review', 'gpt-5-6-terra', 'low']]],
];
const picksOf = (json) => (json.phases ? json.phases.map((phase) => [phase.phase, phase.model, phase.effort]) : [json.seat?.model ?? null, json.seat?.effort ?? null]);

test('(h) GUARD: picks and the grid are unchanged on a bridged run (model and effort of every seat)', () => {
  for (const [spec, inventory, args, want] of GOLDEN_PICKS) {
    assert.deepEqual(picksOf(routeJson(spec, [...args, '--harness', 'codex', '--inventory', inventory])), want, args.join(' '));
  }
});

test('(h) GUARD: a bridge the router never seats changes no pick against the plain registry (claude, Opus 5 bridged)', () => {
  const bridgedOpus = { carried: 'none', bridged: EFFORTS.map((effort) => `claude-opus-5:${effort}`) };
  for (const args of [['--task', 'BUG_FIX', '--flow', '--complexity', 'MODERATE'], ['--task', 'FEATURE', '--flow', '--complexity', 'COMPLEX', '--area', 'payments'], ['--task', 'BUG_FIX', '--phase', 'review', '--role', 'code-reviewer', '--complexity', 'MODERATE']]) {
    const full = [...args, '--harness', 'claude'];
    assert.deepEqual(picksOf(routeJson(bridgedOpus, full)), picksOf(routeJson(MEASURED, full)), args.join(' '));
  }
});

// ---------------------------------------------------------------------------
// (i) `~` on the flow lines: the phase line and the role-group line print `~` before a figure exactly when it is marked
//     (renderCost tilde: true). Today the `~` follows the bridge flag only (router.mjs:2198 `prefix: phase.estimated`,
//     :2201 `prefix: group.estimated`), so a carried figure prints `$0.49 estimated` with no `~`.
// ---------------------------------------------------------------------------

function flowCostLines(spec, args) {
  const lines = routeText(spec, args);
  const phases = lines.filter((line) => /^ {2}\S+ — [WSXF] /.test(line));
  const roles = lines.filter((line) => /^ {6}roles: .*\$\d/.test(line));
  return { lines, phases, roles };
}
/** The roles line printed under the named phase: found by the phase's own header, not by its position among the roles lines. */
function specialistRoleLine(lines, phase = 'specialist_evidence') {
  const header = lines.findIndex((line) => line.startsWith(`  ${phase} — `));
  assert.notEqual(header, -1, `no ${phase} phase line`);
  const roles = lines.slice(header + 1).find((line) => line.startsWith('      roles: '));
  assert.ok(roles && printedFigures(roles).length > 0, `the ${phase} phase has no priced roles line`);
  return roles;
}
const FLOW_CASES = [
  ['BUG_FIX claude', ['--task', 'BUG_FIX', '--flow', '--complexity', 'MODERATE', '--harness', 'claude']],
  ['INCIDENT auth (mixed phase)', MIXED_FLOW],
];

test('(i) a carried flow: every marked figure of a phase line and a role-group line has `~` before its `$`', () => {
  for (const [name, args] of FLOW_CASES) {
    const { phases, roles } = flowCostLines(CARRIED, args);
    assert.ok(phases.length > 0 && (name.startsWith('INCIDENT') ? roles.length > 0 : true), `${name}: no phase or role line`);
    const bare = [...phases, ...roles].flatMap((line) => printedFigures(line).filter((entry) => entry.marked && !entry.figure.startsWith('~')).map((entry) => `${entry.figure} in: ${line.trim().slice(0, 140)}`));
    assert.deepEqual(bare, [], `${name}: a marked figure without ~`);
  }
});

test('(i) a mixed flow with a carried non-head group: `~` on the carried group only; the measured twin has no `~` on any phase or role line', () => {
  const { lines } = flowCostLines(NON_HEAD, MIXED_FLOW);
  const groups = specialistRoleLine(lines).split('; ');
  const tracer = printedFigures(groups.find((part) => part.includes('route-data-flow-tracer')))[0];
  const fixer = printedFigures(groups.find((part) => part.includes('backend-fixer')))[0];
  assert.ok(tracer.marked && tracer.figure.startsWith('~'), `the carried group: ${tracer.figure}`);
  assert.ok(!fixer.marked && !fixer.figure.startsWith('~'), `the measured group: ${fixer.figure}`);
  for (const [name, args] of FLOW_CASES) {
    const { phases, roles: measuredRoles } = flowCostLines(MEASURED, args);
    for (const line of [...phases, ...measuredRoles]) assert.doesNotMatch(line, /~\$/, `${name}: a measured line has ~: ${line.trim()}`);
  }
});

// ---------------------------------------------------------------------------
// (j) writer-only equal-score text (n8): a review seat that must leave the writer's model takes a DEARER seat
//     (saved_usd < 0): the reason says `costs ~$X/task estimated more` on a carried registry, `costs $X/task more` on its
//     measured twin, and JSON flags saved_usd_estimated exactly on the carried one. GUARD (green today, router.mjs:1800).
// ---------------------------------------------------------------------------

const WRITER_REVIEW = ['--task', 'BUG_FIX', '--phase', 'review', '--role', 'code-reviewer', '--complexity', 'MODERATE', '--harness', 'claude', '--writer-model', 'claude-sonnet-5-6', '--writer-effort', 'medium'];

test('(j) GUARD: a writer-only review swap that costs more says `costs ~$X/task estimated more` iff a seat is carried', () => {
  const carried = routeJson(CARRIED, WRITER_REVIEW).equal_score.swap;
  assert.ok(carried && carried.saved_usd < 0, `the case does not cost more: ${JSON.stringify(carried)}`);
  assert.equal(carried.saved_usd_estimated, true);
  const measured = routeJson(MEASURED, WRITER_REVIEW).equal_score.swap;
  assert.ok(measured.saved_usd < 0);
  assert.equal('saved_usd_estimated' in measured, false);
  const reason = (spec) => routeText(spec, WRITER_REVIEW).find((line) => line.startsWith('equal-score:')) ?? assert.fail('no equal-score line');
  assert.match(reason(CARRIED), /costs ~\$[\d.]+\/task estimated more/, reason(CARRIED));
  assert.match(reason(MEASURED), /costs \$[\d.]+\/task more/, reason(MEASURED));
  assert.doesNotMatch(reason(MEASURED), /estimated/, reason(MEASURED));
});

// ---------------------------------------------------------------------------
// (k) m5: the flow total counts priced and estimated dispatches apart, and its label stops reading `estimated total $X
//     estimated`. New fields on the flow estimate (router.mjs:2065) and on the plan ledger (dispatch-contract.mjs:523):
//     priced_dispatches (dispatches whose cost is in the total), estimated_dispatches (of those, the ones whose cost is
//     carried or bridged), and measured_dispatches === priced_dispatches - estimated_dispatches.
//     Text (router.mjs:2206): `Dispatches: N; projected total $T estimated (partial: P of N dispatches priced, E of them
//     estimated); mean ...`; the warning `cost band not evaluated: N-P of N dispatches have no measured $/task` is kept.
//     Case: every priced point carried, GPT-5.6 Terra bridged (out of the total), GPT-6 Luna seated on the rest.
// ---------------------------------------------------------------------------

const PARTIAL = { carried: 'all', bridged: B2.bridged };
const PARTIAL_FLOW = ['--task', 'BUG_FIX', '--flow', '--complexity', 'MODERATE', '--harness', 'codex', '--inventory', I2];

test('(k) the flow estimate counts priced and estimated dispatches: estimated > 0, measured = priced - estimated', () => {
  const flow = routeJson(PARTIAL, PARTIAL_FLOW);
  const pricedByPhase = flow.phases.filter((phase) => phase.estimated !== true && typeof phase.est_usd_phase === 'number').reduce((sum, phase) => sum + phase.dispatches, 0);
  assert.equal(flow.est_total_partial, true, 'GUARD: the bridged phases leave the total partial');
  assert.equal(flow.priced_dispatches, pricedByPhase, `priced_dispatches (${flow.priced_dispatches}) is not the count of dispatches in the total`);
  assert.ok(flow.estimated_dispatches > 0, `estimated_dispatches is ${flow.estimated_dispatches}: every priced point is carried`);
  assert.equal(flow.estimated_dispatches, pricedByPhase, 'every priced dispatch sits on a carried point');
  assert.equal(flow.measured_dispatches, flow.priced_dispatches - flow.estimated_dispatches);
  assert.ok(flow.warnings.includes(`cost band not evaluated: ${flow.dispatches - flow.priced_dispatches} of ${flow.dispatches} dispatches have no measured $/task`), `GUARD: the band warning keeps its wording: ${flow.warnings.join(' | ')}`);
});

test('(k) the partial Dispatches line: `projected total ~$T estimated (partial: P of N dispatches priced, E of them estimated)`', () => {
  const flow = routeJson(PARTIAL, PARTIAL_FLOW);
  const line = lineOf(routeText(PARTIAL, PARTIAL_FLOW), 'Dispatches:');
  const match = /projected total ~\$[\d.]+ estimated \(assumed fan-out\) \(partial: (\d+) of (\d+) dispatches priced, (\d+) of them estimated\)/.exec(line);
  assert.ok(match, `the partial line: ${line}`);
  assert.deepEqual(match.slice(1).map(Number), [flow.priced_dispatches, flow.dispatches, flow.estimated_dispatches]);
});

test('(k) no flow line reads `estimated total $X estimated`; the label is `projected total` on carried and measured flows', () => {
  for (const spec of [CARRIED, MEASURED, NON_HEAD]) {
    for (const args of [['--task', 'BUG_FIX', '--flow', '--complexity', 'MODERATE', '--harness', 'claude'], MIXED_FLOW, ['--task', 'FEATURE', '--flow', '--complexity', 'COMPLEX', '--area', 'payments', '--harness', 'claude']]) {
      const lines = routeText(spec, args);
      for (const line of lines) assert.doesNotMatch(line, /estimated total ~?\$[\d.]+ estimated/, line);
      assert.match(lineOf(lines, 'Dispatches:'), /; projected total ~?\$[\d.]+/, lineOf(lines, 'Dispatches:'));
    }
  }
  // A flow total is always marked (an assumed fan-out); the rest of a measured line is not.
  const measuredLine = lineOf(routeText(MEASURED, MIXED_FLOW), 'Dispatches:');
  assert.match(measuredLine, /projected total ~\$[\d.]+ estimated \(assumed fan-out\);/, 'a flow total is marked on a measured run');
  assert.doesNotMatch(measuredLine.replace(/projected total ~\$[\d.]+ estimated \(assumed fan-out\)/, ''), /estimated/, 'a measured mean is not marked');
});

test('(k) the plan ledger and its flow estimate carry priced_dispatches and estimated_dispatches (dispatch-contract.mjs:523)', () => {
  const inventory = { revision: 1, models: [{ id: 'gpt-5.6-terra', provider: 'openai', availability: 'exposed', source: 'test' }, { id: 'gpt-6-luna', provider: 'openai', availability: 'exposed', source: 'test' }] };
  const flow = { task_type: 'BUG_FIX', complexity: 'MODERATE', harness: 'codex', shards: [
    { id: 'fix', task_type: 'BUG_FIX', phase: 'fix', role: 'backend-fixer' },
    { id: 'mechanical', task_type: 'BUG_FIX', phase: 'reproduce', role: 'route-data-flow-tracer' },
    { id: 'review', task_type: 'BUG_FIX', phase: 'review', role: 'code-reviewer', depends_on: ['fix'] },
  ] };
  const plan = JSON.parse(JSON.stringify(buildShardContracts(flow, { harness: 'codex', inventory, topModels: variantRegistry(PARTIAL) })));
  for (const [name, ledger] of [['ledger', plan.ledger], ['ledger.flow_estimate', plan.ledger.flow_estimate]]) {
    assert.equal(typeof ledger.priced_dispatches, 'number', `${name}.priced_dispatches`);
    assert.equal(typeof ledger.estimated_dispatches, 'number', `${name}.estimated_dispatches`);
    assert.ok(ledger.estimated_dispatches > 0, `${name}: carried shards are priced, so some are estimated`);
    assert.equal(ledger.measured_dispatches, ledger.priced_dispatches - ledger.estimated_dispatches, name);
  }
});

// ---------------------------------------------------------------------------
// (l) `models report --available` (bin/model-thinking-report.mjs buildAvailableReport, :100): an effort whose $/task the
//     thinking data marks `cost_estimated` prints `~$` and a `~` before its benchmark cost index, as the published matrix
//     does (:169); a measured effort prints neither. Today the available report prints every cost bare.
// ---------------------------------------------------------------------------

test('(l) models report --available marks a cost_estimated effort `~$` with a `~` index, and a measured effort with neither', async () => {
  const { buildAvailableReport } = await import('../bin/model-thinking-report.mjs');
  const data = JSON.parse(read('models/model-thinking-data.json'));
  const known = new Set(['openai', 'anthropic', 'xai', 'x.ai', 'xiaomi']);
  const listed = data.models.filter((model) => model.api_id && known.has(String(model.provider).toLowerCase()));
  const inventory = { schema_version: 1, harness: 'claude', observed_at: new Date().toISOString(), source: 'test', status: 'available', limitations: [],
    models: listed.map((model) => ({ id: model.api_id, provider: model.provider, efforts: model.measurements.map(([effort]) => effort), availability: 'exposed', source: 'test' })) };
  const report = buildAvailableReport(data, inventory).split('\n');
  let estimatedRows = 0;
  let measuredRows = 0;
  for (const model of listed) {
    for (const [effort, , cost] of model.measurements) {
      if (cost === null) continue;
      const row = report.find((line) => line.startsWith(`| ${model.display_name} | \`${model.api_id}\` | ${effort} |`)) ?? assert.fail(`no row for ${model.api_id} ${effort}`);
      const [, , , , , usdCell, indexCell] = row.split('|').map((cell) => cell.trim());
      if ((model.cost_estimated ?? []).includes(effort)) {
        estimatedRows += 1;
        assert.ok(usdCell.startsWith('~$'), `${model.api_id} ${effort}: an estimated $/task prints bare: ${row}`);
        assert.ok(indexCell.startsWith('~'), `${model.api_id} ${effort}: the index of an estimated cost prints bare: ${row}`);
      } else {
        measuredRows += 1;
        assert.ok(!usdCell.startsWith('~') && !indexCell.startsWith('~'), `${model.api_id} ${effort}: a measured cost is marked: ${row}`);
      }
    }
  }
  assert.ok(estimatedRows > 0 && measuredRows > 0, `the case needs both kinds: ${estimatedRows} estimated, ${measuredRows} measured`);
});

test('(h) plan (buildShardContracts): a shard routed onto a bridged point carries usd_estimated: true; a measured one none (dispatch-contract.mjs:391)', () => {
  const inventory = { revision: 1, models: [{ id: 'gpt-5.6-terra', provider: 'openai', availability: 'exposed', source: 'test' }, { id: 'gpt-6-luna', provider: 'openai', availability: 'exposed', source: 'test' }] };
  const flow = { task_type: 'BUG_FIX', complexity: 'MODERATE', harness: 'codex', shards: [
    { id: 'fix', task_type: 'BUG_FIX', phase: 'fix', role: 'backend-fixer' },
    { id: 'review', task_type: 'BUG_FIX', phase: 'review', role: 'code-reviewer', depends_on: ['fix'] },
  ] };
  const plan = JSON.parse(JSON.stringify(buildShardContracts(flow, { harness: 'codex', inventory, topModels: variantRegistry(B2) })));
  const [fix, review] = plan.shards.map((entry) => entry.routing);
  assert.deepEqual([review.model_effective, review.effort_effective], ['gpt-5.6-terra', 'medium'], 'GUARD: the review shard sits on the bridge');
  assert.equal(review.usd_estimated, true, `the bridged shard routing has no usd_estimated: true: ${JSON.stringify({ est: review.est_usd_per_task, usd_estimated: review.usd_estimated, estimated: review.estimated })}`);
  assert.equal('usd_estimated' in fix, false, `the measured shard (${fix.model_effective} ${fix.effort_effective}) is flagged`);
});
