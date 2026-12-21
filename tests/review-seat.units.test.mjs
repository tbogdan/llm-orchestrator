// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// Units around the review seat: the one 1% boundary rule (sameCost, atMostSame) at the exact edge and one ulp either side;
// the writer's alias read through the harness's own alias table; the Claude settings reader taking every alias override
// key; and the flow pricing a reviewer-only phase on the seat `route --phase` gives.
import './state-preload.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { atMostSame, sameCost, SAME_PRICE_SHARE, resolveWriterKey, estimateFlow, loadTopModels, rankModels, admittedModels, equalScoreDecision } from '../lib/router.mjs';
import { model, registry, withCtx } from './review-seat-fixtures.mjs';
import { ALIAS_HARNESS, aliasNames, aliasTable, overrideKey } from '../lib/model-families.mjs';
import { readClaudeSettings } from '../bin/discover-models.mjs';
import { bin } from './dispatch-fixture.mjs';
import { buildShardRouting } from '../lib/dispatch-contract.mjs';

/** The next double above (`+1`) or below (`-1`) a positive finite x. */
function ulp(x, direction) {
  const view = new DataView(new ArrayBuffer(8));
  view.setFloat64(0, x);
  view.setBigUint64(0, view.getBigUint64(0) + BigInt(direction));
  return view.getFloat64(0);
}

test('one boundary rule: sameCost and atMostSame agree at the exact 1% edges and one ulp either side', () => {
  for (const base of [0.78, 0.1, 1.6361, 3.4647, 0.0713]) {
    const edge = base * SAME_PRICE_SHARE;
    // The largest price over the base that the rule still reads as the base's, found on the same `x - base` form.
    let upper = base + edge;
    while (upper - base > edge) upper = ulp(upper, -1);
    while (ulp(upper, 1) - base <= edge) upper = ulp(upper, 1);
    assert.equal(sameCost(upper, base), true, `${base}: the upper edge is the same price`);
    assert.equal(atMostSame(upper, base), true, `${base}: the upper edge is at most the same price`);
    assert.equal(sameCost(ulp(upper, 1), base), false, `${base}: one ulp above the edge is dearer`);
    assert.equal(atMostSame(ulp(upper, 1), base), false, `${base}: one ulp above the edge is dearer`);
    assert.equal(sameCost(ulp(upper, -1), base), true);
    // The lower edge: within 1% below is the same price; atMostSame holds for anything cheaper.
    let lower = base - edge;
    while (base - lower > edge) lower = ulp(lower, 1);
    while (base - ulp(lower, -1) <= edge) lower = ulp(lower, -1);
    assert.equal(sameCost(lower, base), true, `${base}: the lower edge is the same price`);
    assert.equal(sameCost(ulp(lower, -1), base), false, `${base}: one ulp below the lower edge is cheaper, not the same price`);
    for (const x of [ulp(lower, -1), lower, base, upper, ulp(upper, 1)]) {
      assert.equal(atMostSame(x, base), x <= base || sameCost(x, base), `${base} vs ${x}: one rule`);
    }
  }
});

// ---- F3: an alias resolves only through the harness's own alias table --------------------------------------------------

const someAlias = () => Object.entries(aliasTable({}, ALIAS_HARNESS)).find(([, id]) => typeof id === 'string' && id);

test('resolveWriterKey: an alias resolves only on the harness whose alias table holds it; a key and an api id on every harness', () => {
  const [alias, id] = someAlias();
  const key = resolveWriterKey(id, null, {}, null);
  assert.ok(key, 'fixture: the alias id is a registry model');
  for (const harness of ['codex', 'opencode', 'kilo']) {
    assert.equal(resolveWriterKey(alias, null, {}, harness), null, `${harness}: no alias table, no alias`);
    assert.equal(resolveWriterKey(key, null, {}, harness), key, `${harness}: a key resolves`);
    const entry = loadTopModels().models.find((model) => model.key === key);
    assert.equal(resolveWriterKey(`${entry.provider}/${key}`, null, {}, harness), key, `${harness}: an api id resolves`);
  }
  assert.equal(resolveWriterKey(alias, null, {}, ALIAS_HARNESS), key);
  // The harness is always named: none resolves no alias, a key and an id still resolve.
  assert.equal(resolveWriterKey(alias, null, {}, null), null, 'null: no alias');
  assert.equal(resolveWriterKey(alias, null, {}), null, 'undefined: no alias');
  assert.equal(resolveWriterKey(key, null, {}, null), key, 'null: a key resolves');
});

test('route --writer-model <alias> refuses on a harness without an alias table and resolves on claude', () => {
  const [alias] = someAlias();
  const run = (harness) => spawnSync(process.execPath, [bin('route.mjs'), '--task', 'BUG_FIX', '--phase', 'review', '--harness', harness, '--writer-model', alias, '--json'], { encoding: 'utf8' });
  const codex = run('codex');
  assert.equal(codex.status, 1, codex.stdout);
  assert.match(codex.stderr, /Unknown writer model/);
  assert.equal(run('claude').status, 0);
});

// ---- F4: the Claude settings reader takes every alias's override key ----------------------------------------------------

test('readClaudeSettings reads ANTHROPIC_DEFAULT_<ALIAS>_MODEL for every alias name, and the fixed model keys', () => {
  const env = Object.fromEntries(aliasNames({}, ALIAS_HARNESS).map((alias, index) => [overrideKey(alias), `model-for-${index}`]));
  env.ANTHROPIC_MODEL = 'main-model';
  env.CLAUDE_CODE_SUBAGENT_MODEL = 'sub-model';
  const ids = readClaudeSettings(JSON.stringify({ env })).map((entry) => entry.id).filter(Boolean);
  for (const value of Object.values(env)) assert.ok(ids.includes(value), `${value} is read`);
});

// ---- F7: the flow prices a reviewer-only phase on the seat route gives --------------------------------------------------

test('estimateFlow prices a reviewer-only phase (re_review) on the seat route --phase gives for the reviewer role', () => {
  for (const provider of ['anthropic', 'openai']) for (const complexity of ['SIMPLE', 'MODERATE']) {
    const flow = estimateFlow('FEATURE', complexity, provider);
    const writer = flow.phases.find((phase) => phase.phase === 'implementation');
    const rereview = flow.phases.find((phase) => phase.phase === 're_review');
    const role = rereview.roles[0];
    const out = spawnSync(process.execPath, [bin('route.mjs'), '--task', 'FEATURE', '--phase', 're_review', '--role', role, '--complexity', complexity, '--provider', provider,
      '--writer-model', writer.model, '--writer-effort', writer.effort, '--json'], { encoding: 'utf8' });
    assert.equal(out.status, 0, out.stderr);
    const routed = JSON.parse(out.stdout).equal_score;
    const seat = routed.swap ?? routed.mapped;
    assert.equal(`${seat.model}:${seat.effort}`, `${rereview.model}:${rereview.effort}`, `${provider} ${complexity}: ${routed.reason} | flow: ${rereview.equal_score}`);
  }
});

// ---- F10: a writer is read on review seats only, and every review seat is critical, so an estimate never reaches the
// writer's cost rule (the branch that judged an estimated row above the mapped cost was dead and is gone) --------------------

test('a writer is read only on a review seat, where an estimated row is never admitted, cheaper or dearer', () => {
  const top = registry([
    model({ key: 'w-model', tier: 'S', measured: { medium: [31, 0.78] } }),
    model({ key: 'e-model', tier: 'S', measured: { low: [20, 0.2] }, estimated: { medium: [60, 0.5], high: [70, 1.2] } }),
  ]);
  const mapped = admittedModels(rankModels({ pair: 'S T2', topModels: top, reviewSeat: true })).find((row) => row.model === 'w-model');
  const review = equalScoreDecision(mapped, withCtx({ pair: 'S T2', topModels: top, seat: 'review', reviewSeat: true, complexity: 'MODERATE', phase: 'review', writerModel: 'w-model' }));
  assert.equal(review.swap, null, 'no estimated row takes the review seat');
  assert.equal(review.independence, 'none');
  const write = equalScoreDecision(mapped, withCtx({ pair: 'S T2', topModels: top, seat: 'write', complexity: 'MODERATE', phase: 'implementation', writerModel: 'w-model' }));
  assert.equal(write.independence, null, 'a write seat reads no writer');
});

// ---- t477, t478, t479 --------------------------------------------------------------------------------------------------

const capRegistry = () => registry([
  model({ key: 'cap-w', tier: 'W', measured: { low: [20, 0.2], medium: [24, 0.3] } }),
  model({ key: 'cap-s', tier: 'S', measured: { low: [26, 0.51], medium: [31, 0.78], high: [41, 1.64] } }),
  model({ key: 'cap-x', tier: 'X', measured: { low: [35, 3], medium: [40, 4], high: [48, 5] } }),
  model({ key: 'cap-f', tier: 'F', measured: { low: [50, 1.4], medium: [55, 2.0], high: [60, 3] } }),
]);

test('t477: buildShardRouting returns the decision\'s frontier (paid with room, none with the cap spent), as route does', () => {
  const topModels = capRegistry();
  const shard = { id: 'r', task_type: 'BUG_FIX', phase: 'review', role: 'code-reviewer', writer_model: 'cap-s', writer_effort: 'high' };
  const room = buildShardRouting(shard, { harness: null, provider: 'anthropic', topModels, frontierRoom: true });
  const spent = buildShardRouting(shard, { harness: null, provider: 'anthropic', topModels, frontierRoom: false });
  assert.equal(room.frontier, 'paid', room.selection_reason);
  assert.equal(room.review_independence, 'relaxed');
  assert.equal(spent.frontier, null);
  assert.equal(room.review_context.writerKey, 'cap-s');
});

test('t478: estimateFlow counts a tier F review pick, a paid one and an equal-score swap onto F, against the frontier cap when the run\'s count is passed', () => {
  const topModels = capRegistry();
  const flow = (frontier) => estimateFlow('BUG_FIX', 'MODERATE', 'anthropic', { topModels, role: 'code-reviewer', writerModel: 'cap-s', writerEffort: 'medium', ...(frontier ? { frontier } : {}) });
  const picks = (result, kinds) => result.phases.filter((phase) => kinds.includes(phase.review_frontier)).reduce((sum, phase) => sum + phase.dispatches, 0);
  const paid = (result) => picks(result, ['paid']);
  // Every tier F pick uses the cap (a free F is an equal-score swap onto F, which counts too); only the advisor is outside it.
  const counted = (result) => picks(result, ['paid', 'free']);
  const open = flow({ count: 0, total: 0 });
  assert.ok(paid(open) > 0, 'fixture: the flow makes a paid F pick');
  assert.ok(picks(open, ['free']) > 0, 'fixture: the flow makes an equal-score swap onto F (a free F)');
  assert.deepEqual(open.frontier, { count: counted(open), total: open.dispatches }, 'every paid pick and every swap onto F is counted, every dispatch is in the window');
  // A cap that one more frontier dispatch would break: no F pick of either kind, the same flow otherwise.
  const full = flow({ count: 2, total: 0 });
  assert.equal(counted(full), 0);
  assert.equal(full.frontier.count, 2);
  // Without the count, frontierRoom stands for the whole flow, as before.
  assert.equal(flow(null).frontier, null);
  assert.equal(paid(flow(null)), paid(open));
});

test('t479: LLM_ORCHESTRATOR_MODEL_MAP replaces the committed map for its non-alias data; the aliases merge name by name; off reads none', async () => {
  const { readModelMap } = await import('../lib/model-aliases.mjs');
  const { modelMap } = await import('../lib/model-families.mjs');
  const committed = JSON.parse(readFileSync(new URL('../models/harness-models.json', import.meta.url), 'utf8'));
  const [alias, id] = someAlias();
  const file = join(mkdtempSync(join(tmpdir(), 'map-')), 'map.json');
  const named = { codex: { observed_at: '2030-01-01' }, claude: { aliases: { extra: 'some-id' } } };
  writeFileSync(file, JSON.stringify(named));
  const env = { LLM_ORCHESTRATOR_MODEL_MAP: file };
  // The named file is the map: nothing of the committed one is read for listing dates, versions or model lists.
  assert.deepEqual(await readModelMap(env), named);
  assert.deepEqual(modelMap(env), named);
  // The aliases are the documented exception: the committed ones, the named file's merged over them.
  assert.equal(aliasTable(env, ALIAS_HARNESS)[alias], id);
  assert.equal(aliasTable(env, ALIAS_HARNESS).extra, 'some-id');
  // A copy: changing it changes no later read.
  const map = await readModelMap(env);
  map.codex.observed_at = 'changed';
  assert.equal((await readModelMap(env)).codex.observed_at, '2030-01-01');
  // Unset: the committed map. Off or empty, or a file that cannot be read: nothing.
  assert.deepEqual(await readModelMap({}), committed);
  for (const value of ['off', '']) assert.deepEqual(await readModelMap({ LLM_ORCHESTRATOR_MODEL_MAP: value }), {});
  assert.deepEqual(await readModelMap({ LLM_ORCHESTRATOR_MODEL_MAP: join(tmpdir(), 'no-such-map-file.json') }), {});
});
