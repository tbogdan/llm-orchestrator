import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { validate } from './schema-validator.mjs';
import { classify, rankModels, admittedModels, cheapestThinkingFor, estimateFlow, explain, loadMatrix, loadTopModels, parsePair, maxPair, normalizeModelId, resolveInventoryModel, registryProviders, inventoryLadder, ladderSeat } from '../lib/router.mjs';
import { deriveSeats } from '../lib/seats.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const readJson = (path) => JSON.parse(readFileSync(root + path, 'utf8'));

// ---------------------------------------------------------------------------
// Schemas
// ---------------------------------------------------------------------------
test('routing-matrix.json validates against its schema', () => {
  const errors = validate(readJson('schemas/routing-matrix.schema.json'), readJson('registries/routing-matrix.json'));
  assert.deepEqual(errors, []);
});

test('top-models.json validates against its schema', () => {
  const errors = validate(readJson('schemas/top-models.schema.json'), readJson('models/top-models.json'));
  assert.deepEqual(errors, []);
});

test('both registries carry the attribution marker as the first key', () => {
  for (const path of ['registries/routing-matrix.json', 'models/top-models.json', 'schemas/routing-matrix.schema.json', 'schemas/top-models.schema.json']) {
    assert.equal(Object.keys(readJson(path))[0], '_attribution', path);
  }
});

test('the registry is exactly 37 models: 19 incumbents (10 seated, 9 frozen deprecated fallbacks) and 18 measured candidates', () => {
  // AA v5.1 refresh (2026-12-20). 19 incumbents: the seat-holders (Luna, Terra, Sol 6.2, Astra 6.3, Haiku 5.5, Sonnet 5.6, Opus 5.6, the Sonnet 5.5 and Opus 5.5 they supersede,
  // Fable 5.2 and the GPT-6 Luna / GPT-6.1 Terra successors they hold) plus the deprecated models they succeeded, which Artificial Analysis no
  // longer scores: they keep a frozen v5.0.2 reading (`measured_version`, `lifecycle.status: deprecated`) as fallback seats and for harness-id
  // resolution. GPT-5.6 Sol, Sonnet 5 and Fable 5 left the registry (not_listed): v5.1 scores them nowhere and they never had a v5.0.2 reading.
  // Grok 4.7 and the three Gemini 4 models were `tier: null` incumbents before this refresh; they are candidates placed by tier_bands now,
  // so the registry holds no unrated model.
  const top = loadTopModels();
  assert.equal(top.models.length, 37);
  assert.equal(top.models.filter((model) => model.admission === 'incumbent').length, 19);
  assert.equal(top.models.filter((model) => model.lifecycle?.status === 'deprecated').length, 9);
  assert.deepEqual(top.models.filter((model) => model.tier === null).map((model) => model.key), [], 'every model has a tier_bands or ladder tier');
  // Every model carries a measured score at some effort (a deprecated one: its frozen, version-stamped reading).
  const unmeasured = top.models.filter((model) => !Object.values(model.measured).some((point) => typeof point.score === 'number')).map((model) => model.key);
  assert.deepEqual(unmeasured, []);
  for (const model of top.models.filter((entry) => entry.lifecycle?.status === 'deprecated')) {
    assert.equal(model.measured_version, 'v5.0.2', `${model.key} says which version its frozen reading is`);
    assert.match(model.measurement_note, /fallback/i, `${model.key} is labelled a fallback`);
  }
  assert.equal(top.measurement_source.version, 'v5.1.0', 'every live measured value is on one benchmark version');
  assert.equal(top.measurement_source.current_version, undefined, 'the registry is on the current version: no second version is named');
  assert.equal(top.measurement_source.staleness_note, undefined);
  assert.equal(top.models.filter((model) => model.admission === 'candidate').length, 18);
  assert.deepEqual(
    top.models.filter((model) => model.admission === 'candidate').map((model) => model.key).sort(),
    ['amazon-ergo', 'deepseek-v4-1-flash', 'gemini-4-carbon', 'gemini-4-hydrogen', 'gemini-4-neon', 'gemini-helium', 'glm-5-3-flash', 'glm-5-4', 'grok-4-7', 'kimi-k3-1-pro', 'mimo-v2-6-pro', 'minimax-m4', 'mistral-5-flash', 'mistral-5-nano', 'muse-ember', 'muse-wonder', 'qwen4-max', 'tencent-hy4'],
  );
  for (const model of top.models) {
    assert.ok(['codex', 'claude', 'open', 'third-party', null].includes(model.ladder), `${model.key} has an unknown ladder`);
    assert.equal(typeof model.observed_at, 'string', `${model.key} has no observed_at`);
    assert.ok(model.indices?.thinking_cost_index, `${model.key} has no thinking_cost_index`);
  }
  // Step 5 (legacy shape) is the one candidate left outside `models`: the two 5.6 Claude candidates of the 21 Dec refresh were promoted on 22 Dec.
  // The five unscored 21 Dec models sit in `watchlist` (no score, so they cannot sit in `candidates`).
  assert.deepEqual(top.candidates.map((candidate) => candidate.key), ['step-5'], 'Step 5 stays an unpromoted candidate; the two 5.6 Claude models are incumbents in `models`');
  assert.equal(top.candidates[0].key, 'step-5');
  assert.deepEqual(top.watchlist.map((entry) => entry.key), ['gemini-4-argon', 'mistral-large-4', 'mistral-medium-3-5', 'devstral-2', 'qwen4-35b-a3b']);
});

test('a watchlist entry has no measured score and is never ranked, with or without --include-candidates', () => {
  // A watchlist entry has no measured score; it is not routable until Artificial Analysis publishes one.
  const watchlist = new Set(loadTopModels().watchlist.map((entry) => entry.key));
  assert.equal(watchlist.size, 5);
  for (const pair of loadMatrix().pairs) {
    for (const row of rankModels({ pair, includeCandidates: true })) {
      assert.ok(!watchlist.has(row.model), `${row.model} is ranked for ${pair}`);
    }
  }
  const cli = spawnSync(process.execPath, [CLI, '--task', 'FEATURE', '--phase', 'implementation', '--area', 'api-crud', '--include-candidates', '--json'], { encoding: 'utf8', cwd: root });
  assert.equal(cli.status, 0, cli.stderr);
  for (const key of watchlist) assert.ok(!cli.stdout.includes(`"${key}"`), `${key} appears in the routed ranking`);
});

test('candidate tiers come from the documented score bands, never from a display name', () => {
  const top = loadTopModels();
  const bands = top.tier_bands.bands;
  assert.equal(top.tier_bands.applies_to, 'candidate');
  for (const model of top.models.filter((entry) => entry.admission === 'candidate')) {
    const scores = Object.values(model.measured).map((point) => point.score).filter((score) => score !== null);
    const best = Math.max(...scores);
    const band = bands[model.tier];
    assert.ok(band, `${model.key} has no band for tier ${model.tier}`);
    if (band.min !== null) assert.ok(best >= band.min, `${model.key} best ${best} below the ${model.tier} band`);
    if (band.max !== null) assert.ok(best <= band.max, `${model.key} best ${best} above the ${model.tier} band`);
    assert.deepEqual(model.eligible_tiers, [model.tier]);
  }
});

test('thinking_cost_index is 100 × $/task ÷ the fixed $0.50 baseline and marginal steps are ratios of measured points', () => {
  // The baseline is a fixed reference cost. On AA v4.3.2 it was GPT-5.6 Sol `medium`; v5.0.2 publishes no point for
  // that model, so no model is pinned to 100 and the index is checked against the formula alone.
  const top = loadTopModels();
  assert.equal(readJson('models/model-thinking-data.json').index_baselines.benchmark_cost_usd, 0.5);
  assert.ok(top.models.some((model) => Object.values(model.indices.thinking_cost_index).some((index) => typeof index === 'number')), 'the formula check below is not vacuous');
  for (const model of top.models) {
    for (const [effort, index] of Object.entries(model.indices.thinking_cost_index)) {
      const cost = model.measured[effort].usd_per_task;
      if (cost === null) { assert.equal(index, null, `${model.key}/${effort} invented an index`); continue; }
      assert.equal(index, Number(((100 * cost) / 0.5).toFixed(2)), `${model.key}/${effort} index drifted`);
    }
    for (const [step, value] of Object.entries(model.indices.marginal_thinking)) {
      const [from, to] = step.split('->');
      assert.equal(value.delta_score, model.measured[to].score - model.measured[from].score, `${model.key} ${step} delta drifted`);
      assert.equal(value.cost_multiplier, Number((model.measured[to].usd_per_task / model.measured[from].usd_per_task).toFixed(2)), `${model.key} ${step} multiplier drifted`);
    }
  }
});

test('every pair used by the matrix has a resolution row and every measured point is copied, not invented', () => {
  const matrix = loadMatrix();
  const pairs = new Set([
    ...Object.values(matrix.default_routing),
    ...Object.values(matrix.agent_defaults),
    ...Object.values(matrix.risk_to_review_floor),
    ...Object.values(matrix.risk_floors).flatMap((row) => [row.implementation, row.review]).filter(Boolean),
    ...Object.values(matrix.task_flows).flatMap((flow) => flow.phases.map((phase) => phase.pair)),
  ]);
  for (const pair of pairs) assert.ok(matrix.pairs.includes(pair), `no resolution row for ${pair}`);

  const source = readJson('models/model-thinking-data.json');
  const byKey = new Map(source.models.map((model) => [model.key, new Map(model.measurements.map(([effort, score, cost]) => [effort, { score, cost }]))]));
  let covered = 0;
  for (const model of loadTopModels().models) {
    const measurements = byKey.get(model.key);
    assert.ok(measurements, `${model.key} is not in model-thinking-data.json`);
    assert.deepEqual(Object.keys(model.measured), [...measurements.keys()], `${model.key} does not carry the dataset's effort labels verbatim`);
    // An effort the API supports but the benchmark has not measured must be
    // declared in `unmeasured_levels`, never silently added to `levels`.
    const unmeasured = model.thinking.unmeasured_levels ?? [];
    for (const effort of unmeasured) assert.ok(!measurements.has(effort), `${model.key}/${effort} is measured but listed as unmeasured`);
    assert.deepEqual(
      model.thinking.levels.filter((effort) => !unmeasured.includes(effort)),
      [...measurements.keys()],
      `${model.key} declares thinking levels the dataset did not measure`,
    );
    for (const [effort, point] of Object.entries(model.measured)) {
      const origin = measurements.get(effort);
      assert.ok(origin, `${model.key}/${effort} has no measured origin`);
      assert.equal(point.score, origin.score, `${model.key}/${effort} score drifted from the dataset`);
      assert.equal(point.usd_per_task, origin.cost, `${model.key}/${effort} cost drifted from the dataset`);
    }
    covered += 1;
  }
  assert.equal(covered, 37, 'byte-equality must cover all 37 registry models');
});

test('agent-roles default tiers are full pairs and agree with the routing matrix', () => {
  const matrix = loadMatrix();
  for (const role of readJson('registries/agent-roles.json').roles) {
    assert.match(role.default_tier, /^[WSXF] T[0-5](-T[0-5])?$/, `${role.id} default_tier is not a pair`);
    assert.equal(role.default_tier, matrix.agent_defaults[role.id], `${role.id} disagrees with routing-matrix agent_defaults`);
    assert.ok(matrix.pairs.includes(role.default_tier), `${role.id} default_tier has no resolution row`);
    if (role.review_floor) assert.ok(matrix.pairs.includes(role.review_floor), `${role.id} review_floor has no resolution row`);
  }
});

// ---------------------------------------------------------------------------
// classify()
// ---------------------------------------------------------------------------
test('a mechanical task routes to W T0-T1: Haiku 5.5 low with Haiku 4.5 (thinking off) behind it, Luna low', () => {
  const result = classify({ task_type: 'FEATURE', phase: 'mechanical', complexity: 'SIMPLE' });
  assert.equal(result.pair, 'W T0-T1');
  assert.equal(result.tier, 'W');
  assert.equal(result.fan_out_min, 1);

  const claude = rankModels({ pair: result.pair, provider: 'anthropic' });
  assert.equal(claude.length, 2);
  assert.equal(claude[0].model, 'claude-haiku-5-5');
  assert.equal(claude[0].effort, 'low');
  assert.equal(claude[1].model, 'claude-4-5-haiku', 'Haiku 4.5 stays directly behind as the fallback');
  assert.equal(claude[1].effort, null, 'Haiku 4.5 has no effort parameter — thinking is off at T0/T1');

  const codex = rankModels({ pair: result.pair, provider: 'openai' });
  assert.equal(codex[0].model, 'gpt-6-luna');
  assert.equal(codex[0].effort, 'low');
});

test('a refund-eligibility change implements at X T3 and reviews at X T4 with an independent reviewer', () => {
  const result = classify({ task_type: 'BUG_FIX', phase: 'fix', area: 'refund', risk: 'critical', complexity: 'SIMPLE' });
  assert.equal(result.pair, 'X T3');
  assert.equal(result.review_floor, 'X T4');
  assert.equal(result.independent_review, true);
  assert.match(explain(result), /independent reviewer required/);
});

test('risk raises the review floor without inflating the implementation tier', () => {
  const cheap = classify({ task_type: 'FEATURE', phase: 'implementation', risk: 'critical', complexity: 'SIMPLE' });
  assert.equal(cheap.pair, 'S T2', 'route by risk, not by LOC: risk buys review, not a bigger implementer');
  assert.equal(cheap.review_floor, 'X T4');
  assert.equal(cheap.independent_review, true);
});

test('a risk floor only ever moves a pair upward', () => {
  const result = classify({ task_type: 'FEATURE', phase: 'implementation', area: 'ui-cosmetic' });
  assert.equal(result.pair, 'S T2', 'the ui-cosmetic W floor never downgrades an S phase');
  assert.equal(maxPair('S T2', 'W T0-T1'), 'S T2');
  assert.equal(maxPair('S T2', 'X T4'), 'X T4');
});

test('a 250K working set on Claude forces a mechanical task off the W tier', () => {
  const result = classify({ task_type: 'FEATURE', phase: 'mechanical', context_tokens: 250000, harness: 'claude' });
  assert.equal(result.tier, 'S');
  assert.equal(result.pair, 'S T1');
  assert.equal(result.flags.context_escalation, true);
  assert.match(result.reason.join('\n'), /exceeds the W working-set cap/);
});

test('a 300K request on Codex raises the long-context cost bump flag', () => {
  const result = classify({ task_type: 'FEATURE', phase: 'implementation', context_tokens: 300000, harness: 'codex' });
  assert.equal(result.long_context_cost_bump, true);
  assert.match(explain(result), /long-context cost bump/);
  const under = classify({ task_type: 'FEATURE', phase: 'implementation', context_tokens: 100000, harness: 'codex' });
  assert.equal(under.long_context_cost_bump, false);
});

test('classify rejects unknown task types, phases, risks, complexities and areas', () => {
  assert.throws(() => classify({ task_type: 'NOPE', phase: 'plan' }), /Unknown task type/);
  assert.throws(() => classify({ task_type: 'FEATURE', phase: 'nope' }), /Unknown phase/);
  assert.throws(() => classify({ task_type: 'FEATURE', phase: 'plan', risk: 'nope' }), /Unknown risk/);
  assert.throws(() => classify({ task_type: 'FEATURE', phase: 'plan', complexity: 'nope' }), /Unknown complexity/);
  assert.throws(() => classify({ task_type: 'FEATURE', phase: 'plan', area: 'nope' }), /Unknown risk-floor area/);
});

// ---------------------------------------------------------------------------
// rankModels()
// ---------------------------------------------------------------------------
test('Terra and Sol are never ranked above `high` at any pair', () => {
  const matrix = loadMatrix();
  for (const pair of matrix.pairs) {
    for (const entry of rankModels({ pair, provider: 'openai' })) {
      if (!['gpt-5-6-terra', 'gpt-6-1-terra', 'gpt-5-6-sol', 'gpt-6-sol', 'gpt-6-1-sol', 'gpt-6-2-sol'].includes(entry.model)) continue;
      assert.ok(['low', 'medium', 'high'].includes(entry.effort), `${entry.model} ranked at ${entry.effort} for ${pair}`);
    }
  }
  const x4 = rankModels({ pair: 'X T4', provider: 'openai' });
  assert.equal(x4[0].model, 'gpt-6-2-sol', 'X T4 seats GPT-6.2 Sol: measured on AA v5.0.2 at `high` 55 @ $0.5636');
  assert.equal(x4[0].effort, 'high');
  assert.match(x4[0].cap_notes.join(' '), /independent second reviewer/);
});

test('Fable 5.1 is excluded from every ranking unless explicitly requested', () => {
  const matrix = loadMatrix();
  for (const pair of matrix.pairs) {
    const ranked = rankModels({ pair, provider: 'anthropic' });
    assert.ok(!ranked.some((entry) => entry.model === 'claude-fable-5-1'), `Fable 5.1 leaked into ${pair}`);
  }
  const allowed = rankModels({ pair: 'F T4', provider: 'anthropic', explicitCapped: 'claude-fable-5-1' });
  const fable51 = allowed.find((entry) => entry.model === 'claude-fable-5-1');
  assert.ok(fable51);
  assert.match(fable51.cap_notes.join(' '), /≤2% of dispatches/);
});

test('unrated models never take a tier seat and dominated configs are labelled', () => {
  const matrix = loadMatrix();
  for (const pair of matrix.pairs) {
    // Grok 4.7 was an unrated incumbent before the v5.1 refresh; it is a W-band candidate now and is never admitted by default.
    assert.ok(!rankModels({ pair }).some((entry) => entry.model === 'grok-4-7' && !entry.excluded_reason), `a candidate was admitted into ${pair} without --include-candidates`);
  }
  const haiku = rankModels({ pair: 'W T2', provider: 'anthropic' }).find((entry) => entry.model === 'claude-4-5-haiku');
  assert.ok(haiku, 'Haiku 4.5 stays ranked as the Claude W fallback');
  assert.equal(haiku.dominated, true, 'every measured Haiku point is beaten by a cheaper, higher-scoring Luna config');
  // AA v5.1: Luna `medium` (16 @ ~$0.075, a carried cost) is on the efficient frontier of the published points; Luna `xhigh`
  // (21 @ ~$0.1849) is not — Muse Ember `max` (37 @ $0.0882) is cheaper and stronger.
  const luna = rankModels({ pair: 'W T2', provider: 'openai' })[0];
  assert.equal(luna.model, 'gpt-6-luna');
  assert.equal(luna.dominated, false);
  assert.equal(rankModels({ pair: 'W T3', provider: 'openai' })[0].dominated, true, 'the W T3 seat is a dominated config on v5.1, and is labelled');
});

test('ranking is cheapest-measured-first and carries prices for unmeasured configs', () => {
  const ranked = rankModels({ pair: 'F T3' });
  // A deprecated model is a fallback and ranks behind every current one (its points are a frozen older reading), so the
  // cost order holds inside the current group and inside the deprecated group.
  const deprecated = new Set(loadTopModels().models.filter((model) => model.lifecycle?.status === 'deprecated').map((model) => model.key));
  for (const group of [ranked.filter((entry) => !deprecated.has(entry.model) && !entry.excluded_reason), ranked.filter((entry) => deprecated.has(entry.model))]) {
    const measured = group.filter((entry) => entry.est_usd_per_task !== null);
    for (let index = 1; index < measured.length; index += 1) {
      assert.ok(measured[index].est_usd_per_task >= measured[index - 1].est_usd_per_task);
    }
  }
  const lastCurrent = ranked.map((entry) => !deprecated.has(entry.model) && !entry.excluded_reason).lastIndexOf(true);
  const firstDeprecated = ranked.findIndex((entry) => deprecated.has(entry.model));
  assert.ok(firstDeprecated > lastCurrent, 'every deprecated fallback ranks behind every admitted current model');
  // Muse Wonder `high` is scored (36) but its cost is unpublished and has no bridge: null, never interpolated.
  const wonder = rankModels({ pair: 'S T2', includeCandidates: true }).find((entry) => entry.model === 'muse-wonder');
  assert.equal(wonder.est_usd_per_task, null, 'Muse Wonder `high` has no published or carried $/task — null');
  assert.equal(wonder.price_in, 4);
  assert.equal(wonder.price_out, 20);
});

test('a runtime inventory filters out models that are not exposed or lack the effort', () => {
  const inventory = {
    schema_version: 1,
    harness: 'codex',
    models: [
      { id: 'gpt-5.6-luna', provider: 'openai', efforts: ['low', 'medium'], availability: 'exposed' },
      { id: 'gpt-5.6-terra', provider: 'openai', efforts: ['low', 'medium', 'high'], availability: 'configured' },
      { id: 'gpt-6.1-sol', provider: 'openai', efforts: ['medium', 'high'], availability: 'verified' },
    ],
  };
  assert.equal(rankModels({ pair: 'W T0-T1', provider: 'openai', inventory }).length, 1);
  assert.equal(rankModels({ pair: 'S T3', provider: 'openai', inventory }).length, 0, 'configured is not exposed');
  assert.equal(rankModels({ pair: 'W T3', provider: 'openai', inventory }).length, 0, 'xhigh is not in the exposed effort list');
  assert.equal(rankModels({ pair: 'X T3', provider: 'openai', inventory })[0].model, 'gpt-6-1-sol', 'a deprecated fallback ranks when the inventory exposes it');
  assert.equal(rankModels({ pair: 'F T3', provider: 'openai', inventory }).length, 0, 'Astra is absent from this inventory');
});

// ---------------------------------------------------------------------------
// Candidate admission
// ---------------------------------------------------------------------------
test('candidates are held out of every default ranking and admitted only when asked for', () => {
  const matrix = loadMatrix();
  const candidateKeys = new Set(loadTopModels().models.filter((model) => model.admission === 'candidate').map((model) => model.key));
  for (const pair of matrix.pairs) {
    for (const row of admittedModels(rankModels({ pair }))) {
      assert.ok(!candidateKeys.has(row.model), `${row.model} was admitted for ${pair} without --include-candidates`);
    }
  }

  const held = rankModels({ pair: 'S T2' }).filter((row) => candidateKeys.has(row.model));
  assert.ok(held.length > 0, 'candidates should still be reported, with a reason');
  for (const row of held) assert.match(row.excluded_reason, /--include-candidates/);

  const included = admittedModels(rankModels({ pair: 'S T2', includeCandidates: true }));
  assert.ok(included.some((row) => row.model === 'glm-5-4'), 'GLM 5.4 is an S-band candidate (best v5.1 score 37)');
  assert.equal(included.find((row) => row.model === 'glm-5-4').admission, 'candidate');
  assert.equal(included.find((row) => row.model === 'glm-5-4').effort, 'high');
  assert.equal(included.find((row) => row.model === 'glm-5-4').thinking_cost_index, null, 'GLM 5.4 `high` has no published score on v5.1: no index');
  assert.ok(!included.some((row) => row.model === 'glm-5-3-flash'), 'GLM 5.3 Flash is a W-band candidate on v5.1 (best score 26)');
});

test('a candidate is never admitted to a T4 pair, an independent-review seat or a review row', () => {
  const candidateKeys = new Set(loadTopModels().models.filter((model) => model.admission === 'candidate').map((model) => model.key));
  for (const pair of ['X T4', 'F T4', 'F T5']) {
    const ranked = rankModels({ pair, includeCandidates: true, explicitCapped: 'claude-fable-5-1' });
    for (const row of ranked.filter((entry) => candidateKeys.has(entry.model))) {
      assert.equal(row.excluded_reason, 'candidate: not admitted for critical review', `${row.model} leaked into ${pair}`);
    }
    for (const row of admittedModels(ranked)) assert.ok(!candidateKeys.has(row.model));
  }

  const review = rankModels({ pair: 'S T2', includeCandidates: true, reviewSeat: true });
  for (const row of review.filter((entry) => candidateKeys.has(entry.model))) {
    assert.equal(row.excluded_reason, 'candidate: not admitted for critical review');
  }
  const independent = rankModels({ pair: 'S T2', includeCandidates: true, independentReview: true });
  for (const row of independent.filter((entry) => candidateKeys.has(entry.model))) {
    assert.equal(row.excluded_reason, 'candidate: not admitted for critical review');
  }
  assert.match(explain(review), /Candidates \(not admitted by default\)/);
});

test('an exposed candidate in the runtime inventory is admitted on a noncritical lane but never on a critical seat', () => {
  // AA v5.0.2 bands: GLM 5.4 is an S candidate, MiMo-V2.6-Pro a W candidate; no candidate reaches the X band.
  const inventory = {
    schema_version: 1,
    harness: 'opencode',
    models: [
      { id: 'glm-5-4', provider: 'z.ai', efforts: ['low', 'high', 'max'], availability: 'exposed' },
      { id: 'mimo-v2.6-pro', provider: 'xiaomi', efforts: ['default'], availability: 'verified' },
      { id: 'gpt-5.6-terra', provider: 'openai', efforts: ['low', 'medium', 'high'], availability: 'verified' },
      { id: 'gpt-5.6-sol', provider: 'openai', efforts: ['medium', 'high'], availability: 'verified' },
    ],
  };
  const s2 = admittedModels(rankModels({ pair: 'S T2', inventory }));
  assert.ok(s2.some((row) => row.model === 'glm-5-4'), 'exposure admits a candidate on a noncritical lane without the flag');

  const w2 = admittedModels(rankModels({ pair: 'W T2', inventory }));
  assert.ok(w2.some((row) => row.model === 'mimo-v2-6-pro'));

  const review = rankModels({ pair: 'S T2', inventory, reviewSeat: true });
  assert.ok(!admittedModels(review).some((row) => row.model === 'glm-5-4'), 'exposure never buys a critical-review seat');
  assert.equal(review.find((row) => row.model === 'glm-5-4').excluded_reason, 'candidate: not admitted for critical review');
  const candidateKeys = new Set(loadTopModels().models.filter((model) => model.admission === 'candidate').map((model) => model.key));
  assert.ok(!admittedModels(rankModels({ pair: 'X T4', inventory })).some((row) => candidateKeys.has(row.model)));
});

// ---------------------------------------------------------------------------
// cheapestThinkingFor()
// ---------------------------------------------------------------------------
test('cheapestThinkingFor buys the cheapest thinking within the score budget', () => {
  const w = cheapestThinkingFor('W T3');
  assert.equal(w.model, 'gpt-6-luna');
  // Baseline is the W T3 resolution row, GPT-6 Luna `xhigh` (21 on AA v5.1, $0.1849 carried from the v5.0.2 curve). Its `high`
  // (19 @ $0.1295 carried) is exactly 2 points down — inside the default budget.
  assert.equal(w.baseline.effort, 'xhigh');
  assert.equal(w.effort, 'high', 'Luna `high` is 2 points below the W T3 baseline — inside the default 2-point budget');
  assert.equal(w.max_score_loss, 2);
  assert.equal(w.score_loss, 2);
  assert.equal(w.thinking_cost_index, 25.9);

  const loose = cheapestThinkingFor('W T3', { maxScoreLoss: 5 });
  assert.equal(loose.effort, 'medium', 'a 5-point budget reaches the cheaper Luna `medium` (16 @ $0.075 carried)');
  assert.ok(loose.est_usd_per_task < w.est_usd_per_task);

  const incumbentOnly = cheapestThinkingFor('S T3');
  assert.equal(incumbentOnly.model, 'claude-sonnet-5-6', 'Claude Sonnet 5.6 holds the Claude S seat at `high` (54 @ $1.42 measured); no incumbent scores within the budget of it for less');
  assert.equal(incumbentOnly.effort, 'high');
  assert.equal(incumbentOnly.admission, 'incumbent');

  // A candidate may displace the incumbent only when it is no more expensive and scores within the budget.
  // On the live registry no S candidate scores within 2 points of Sonnet 5.6 `high` (54 @ $1.42), so the incumbent stays; a registry that
  // gives one S candidate (GLM 5.4 `high`) a score of 53 at $0.30 per task shows the displacement.
  assert.equal(cheapestThinkingFor('S T3', { includeCandidates: true }).model, 'claude-sonnet-5-6', 'no live S candidate displaces the incumbent');
  const cheapCandidate = cloneTop((top) => { top.models.find((model) => model.key === 'glm-5-4').measured.high = { score: 53, usd_per_task: 0.3 }; });
  const withCandidates = cheapestThinkingFor('S T3', { includeCandidates: true, topModels: cheapCandidate });
  assert.equal(withCandidates.model, 'glm-5-4');
  assert.equal(withCandidates.admission, 'candidate');
  for (const pair of loadMatrix().pairs) {
    const plain = cheapestThinkingFor(pair);
    const opened = cheapestThinkingFor(pair, { includeCandidates: true });
    if (!plain || !opened || opened.admission !== 'candidate') continue;
    assert.ok(opened.est_usd_per_task <= plain.est_usd_per_task, `${pair}: a candidate displaced the incumbent at a higher cost`);
  }
  assert.match(explain(withCandidates), /Cheapest thinking for S T3/);

  assert.equal(cheapestThinkingFor('X T4', { includeCandidates: true }).admission, 'incumbent', 'no candidate at a T4 seat, cheap or not');
});

// ---------------------------------------------------------------------------
// estimateFlow()
// ---------------------------------------------------------------------------
test('a COMPLEX FEATURE flow fans out to at least 3 and always ends on a review phase', () => {
  const flow = estimateFlow('FEATURE', 'COMPLEX', 'openai');
  assert.equal(flow.fan_out_min, 3);
  const parallel = flow.phases.filter((phase) => phase.parallelizable);
  assert.ok(parallel.length > 0);
  for (const phase of parallel) assert.ok(phase.dispatches >= 3);
  const review = flow.phases.filter((phase) => phase.phase.includes('review'));
  assert.ok(review.length >= 1, 'no review phase in the FEATURE flow');
  assert.ok(flow.est_total_usd > 0);
  assert.ok(Array.isArray(flow.warnings));
  assert.match(explain(flow), /Tier histogram/);
});

test('every task flow phase resolves and the histogram is reported against the target band', () => {
  const matrix = loadMatrix();
  for (const type of Object.keys(matrix.task_flows)) {
    const flow = estimateFlow(type, 'MODERATE', 'openai');
    assert.equal(flow.phases.length, matrix.task_flows[type].phases.length);
    for (const tier of ['W', 'S', 'X', 'F']) {
      assert.deepEqual(flow.tier_histogram[tier].target_pct, matrix.target_distribution[tier]);
    }
  }
});

test('parsePair understands the W T0-T1 range key', () => {
  assert.deepEqual(parsePair('W T0-T1'), { tier: 'W', level: 'T1', low_level: 'T0', key: 'W T0-T1' });
  assert.throws(() => parsePair('Z T9'), /Not a tier\/thinking pair/);
});

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------
const CLI = `${root}bin/route.mjs`;

test('CLI prints parseable JSON for a classified dispatch', () => {
  const run = spawnSync(process.execPath, [CLI, '--task', 'BUG_FIX', '--phase', 'fix', '--area', 'refund', '--risk', 'critical', '--harness', 'codex', '--json'], { encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  const payload = JSON.parse(run.stdout);
  assert.equal(payload.pair, 'X T3');
  assert.equal(payload.review_floor, 'X T4');
  assert.equal(payload.independent_review, true);
  // A dispatch that needs an independent reviewer is a critical seat: the measured model keeps it.
  assert.equal(payload.ranked_models[0].model, 'gpt-6-2-sol');
  const fallback = payload.ranked_models.findIndex((row) => row.model === 'gpt-6-sol');
  assert.ok(fallback > payload.ranked_models.findIndex((row) => row.model === 'gpt-6-2-sol'), 'every current model ranks ahead of the deprecated GPT-6 Sol fallback');
});

test('CLI --flow estimates a whole flow and --list enumerates the vocabulary', () => {
  const flow = spawnSync(process.execPath, [CLI, '--task', 'FEATURE', '--flow', '--complexity', 'COMPLEX', '--provider', 'openai', '--json'], { encoding: 'utf8' });
  assert.equal(flow.status, 0, flow.stderr);
  assert.equal(JSON.parse(flow.stdout).fan_out_min, 3);

  const text = spawnSync(process.execPath, [CLI, '--task', 'INCIDENT', '--flow'], { encoding: 'utf8' });
  assert.equal(text.status, 0, text.stderr);
  assert.match(text.stdout, /Phases:/);

  const list = spawnSync(process.execPath, [CLI, '--list'], { encoding: 'utf8' });
  assert.equal(list.status, 0, list.stderr);
  assert.match(list.stdout, /Risk-floor areas:/);
});

test('CLI --list prints all 37 models with tier, admission and thinking levels', () => {
  const list = spawnSync(process.execPath, [CLI, '--list'], { encoding: 'utf8' });
  assert.equal(list.status, 0, list.stderr);
  assert.match(list.stdout, /Models \(37\) — key \| tier \| admission \| thinking levels:/);
  assert.match(list.stdout, /^Providers: .*google.*meta.*xai/m);
  const rows = list.stdout.split('\n').filter((line) => /^ {2}[a-z0-9-]+ \| (W|S|X|F|—) \| (incumbent|candidate) \| /.test(line));
  assert.equal(rows.length, 37);
  assert.equal(rows.filter((line) => line.includes('| candidate |')).length, 18);
  assert.ok(rows.some((line) => line.startsWith('  glm-5-3-flash | W | candidate | low, high, max')));
  assert.ok(rows.some((line) => line.startsWith('  glm-5-4 | S | candidate | low, high, max')));
});

test('CLI --include-candidates and --cheapest-thinking change the ranking, never the review seat', () => {
  const base = ['--task', 'FEATURE', '--phase', 'implementation', '--json'];
  const plain = JSON.parse(spawnSync(process.execPath, [CLI, ...base], { encoding: 'utf8' }).stdout);
  assert.ok(plain.ranked_models.filter((row) => !row.excluded_reason).every((row) => row.admission === 'incumbent'));

  const included = spawnSync(process.execPath, [CLI, ...base, '--include-candidates', '--cheapest-thinking'], { encoding: 'utf8' });
  assert.equal(included.status, 0, included.stderr);
  const payload = JSON.parse(included.stdout);
  assert.ok(payload.ranked_models.some((row) => row.admission === 'candidate' && !row.excluded_reason));
  assert.ok(payload.cheapest_thinking);
  assert.equal(payload.cheapest_thinking.max_score_loss, 2);

  const loose = JSON.parse(spawnSync(process.execPath, [CLI, ...base, '--include-candidates', '--cheapest-thinking', '--max-score-loss', '6'], { encoding: 'utf8' }).stdout);
  assert.equal(loose.cheapest_thinking.max_score_loss, 6);

  const critical = JSON.parse(spawnSync(process.execPath, [CLI, '--task', 'BUG_FIX', '--phase', 'fix', '--area', 'refund', '--risk', 'critical', '--include-candidates', '--json'], { encoding: 'utf8' }).stdout);
  assert.equal(critical.review_floor, 'X T4');
  for (const row of critical.ranked_review_models.filter((entry) => entry.admission === 'candidate')) {
    assert.equal(row.excluded_reason, 'candidate: not admitted for critical review');
  }
  assert.ok(critical.ranked_review_models.filter((row) => !row.excluded_reason).every((row) => row.admission === 'incumbent'));
});

test('CLI exits 1 with usage on bad arguments', () => {
  for (const argv of [[], ['--task', 'NOPE', '--phase', 'fix'], ['--task', 'FEATURE'], ['--nonsense'], ['--task']]) {
    const run = spawnSync(process.execPath, [CLI, ...argv], { encoding: 'utf8' });
    assert.equal(run.status, 1, `expected exit 1 for ${JSON.stringify(argv)}`);
    assert.match(run.stderr, /Usage: route\.mjs/);
  }
});

/** The registry's own estimated $/task of a (model, effort), read from models/top-models.json; null when it has none. */
const estimatedUsd = (key, effort) => readJson('models/top-models.json').models.find((model) => model.key === key)?.estimated?.[effort]?.usd_per_task ?? null;
/** A row seated on an estimated point: flagged, and its figure is the registry's estimate, not a measured one. */
function assertEstimatedRow(row, message) {
  const figure = estimatedUsd(row.model, row.effort);
  assert.notEqual(figure, null, `${message}: the registry has an estimated ${row.model} ${row.effort} point`);
  assert.equal(row.estimated, true, message);
  assert.equal(row.est_usd_per_task, figure, `${message}: the figure is the registry's estimate`);
}

test('Claude Opus 5.6 succeeds Opus 5.5, which succeeds Opus 5: the newest of the family first, each older one directly behind it as the fallback', () => {
  // X T3 on Claude, AA v5.1. Opus 5.5 `medium` is 45 @ $2.91 (the X T3 seat, registries/routing-matrix.json), a published measurement since the 20 Dec comparison-page reading; `high` is 48 @ $4.17 (AA v5.1 raised Claude costs; Opus 5.5 was 52 @ $3.4647 on v5.0.2).
  // Opus 5 is deprecated and frozen on its one v5.0.2 point (`max`), so its `high` is a labelled cross-version estimate,
  // never a measured figure; succession names Opus 5.5 and keeps Opus 5 behind it.
  const rows = admittedModels(rankModels({ pair: 'X T3', provider: 'anthropic' }));
  assert.equal(rows[0].model, 'claude-opus-5-6');
  assert.equal(rows[0].effort, 'medium');
  assert.equal(rows[0].est_usd_per_task, 1.62, 'Opus 5.6 `medium` is 59 @ $1.62 per task, a published measurement');
  assert.ok(rows[0].cap_notes.some((note) => note.includes('succeeds claude-opus-5-5')));
  assert.equal(rows[1].model, 'claude-opus-5-5', 'Opus 5.5 stays directly behind Opus 5.6 as the fallback');
  assert.equal(rows[1].effort, 'medium');
  assert.equal(rows[1].est_usd_per_task, 2.91);
  assert.ok(rows[1].cap_notes.some((note) => note.includes('succeeds claude-opus-5')));
  assert.equal(rows[2].model, 'claude-opus-5', 'Opus 5 must stay behind Opus 5.5 as the last fallback');
  assertEstimatedRow(rows[2], 'Opus 5 `high` is unmeasured (frozen v5.0.2 reading): its figure is the registry estimate, labelled, never a measured one');

  // A harness that exposes neither Opus 5.6 nor Opus 5.5 falls back to Opus 5.
  const inventory = { models: [{ id: 'claude-opus-5', efforts: ['high', 'xhigh'], availability: 'exposed' }] };
  const fallback = admittedModels(rankModels({ pair: 'X T3', provider: 'anthropic', inventory }));
  assert.equal(fallback[0].model, 'claude-opus-5');
  assertEstimatedRow(fallback[0], 'the Opus 5 fallback seat is an estimated point');
});

test('GPT-6.2 Sol holds the Codex X seat, measured; GPT-6.1 Sol, GPT-6 Sol, GPT-5.6 Sol and Luna keep their places behind it', () => {
  const x = admittedModels(rankModels({ pair: 'X T3', provider: 'openai' }));
  assert.equal(x[0].model, 'gpt-6-2-sol');
  assert.equal(x[0].est_usd_per_task, 0.5296, 'AA v5.1: GPT-6.2 Sol `high` is 51 @ ~$0.5296 (cost estimated from the gpt-6-1-sol v5.0.2 effort/max shape × the $1.14 max; the v5.0.2 own reading was 55 @ $0.5636)');
  assert.ok(x[0].cap_notes.some((note) => note.includes('succeeds gpt-6-1-sol')));
  assert.equal(x[1].model, 'gpt-6-1-sol', 'GPT-6.1 Sol stays directly behind as the measured fallback');
  assert.equal(x[1].est_usd_per_task, 0.591);
  assert.ok(x.some((row) => row.model === 'gpt-6-sol'), 'GPT-6 Sol stays routable');
  assert.equal(x.at(-1).model, 'gpt-6-sol', 'GPT-6 Sol carries only an estimated point on its frozen reading: it ranks behind every other X model (GPT-5.6 Sol left the registry in the v5.1 refresh)');
  assertEstimatedRow(x.at(-1), 'GPT-6 Sol carries only an estimated point');
  assert.ok(x.slice(0, 2).every((row) => row.estimated !== true), 'GPT-6.2 Sol and GPT-6.1 Sol are measured rows');
  assert.ok(!admittedModels(rankModels({ pair: 'S T2', provider: 'openai' })).some((row) => row.model === 'gpt-6-2-sol'), 'GPT-6.2 Sol holds no S tier seat in the ranking');
  const w = admittedModels(rankModels({ pair: 'W T2', provider: 'openai' }));
  assert.equal(w[0].model, 'gpt-6-luna');
  const inventory = { models: [{ id: 'gpt-6-sol', efforts: ['high'], availability: 'exposed' }] };
  assert.equal(admittedModels(rankModels({ pair: 'X T3', provider: 'openai', inventory }))[0].model, 'gpt-6-sol', 'an inventory without GPT-6.2 Sol falls back');
});

test('GPT-6.1 Terra holds the Codex S seat; GPT-6 Sol and GPT-5.6 Terra are the S fallbacks', () => {
  // AA v5.1 measures GPT-6.1 Terra at every effort (costs carried from the v5.0.2 curve; scores are the v5.1 numbers). GPT-6 Sol (one point, `max`) and GPT-5.6 Terra (one point,
  // `max`) have no measured S config, so they rank behind it on a labelled estimated point.
  const expected = { 'S T1': ['low', 0.0801, 25], 'S T2': ['medium', 0.1897, 34], 'S T3': ['high', 0.2914, 38] };
  for (const [pair, [effort, usd, score]] of Object.entries(expected)) {
    const rows = admittedModels(rankModels({ pair, provider: 'openai' }));
    assert.equal(rows[0].model, 'gpt-6-1-terra', pair);
    assert.equal(rows[0].effort, effort, pair);
    assert.equal(rows[0].est_usd_per_task, usd, pair);
    assert.equal(rows[0].score, score, pair);
    for (const key of ['gpt-6-sol', 'gpt-5-6-terra']) {
      const fallback = rows.find((row) => row.model === key);
      assert.ok(fallback, `${pair}: ${key} stays routable as an S fallback`);
      assertEstimatedRow(fallback, `${pair}: ${key} has no measured S config on v5.0.2`);
    }
  }
  // On S, GPT-6 Sol still runs one notch below the generic mapping.
  assert.equal(admittedModels(rankModels({ pair: 'S T3', provider: 'openai' })).find((row) => row.model === 'gpt-6-sol').effort, 'medium');
  const inventory = { models: [{ id: 'gpt-5.6-terra', efforts: ['low', 'medium', 'high'], availability: 'exposed' }] };
  assert.equal(admittedModels(rankModels({ pair: 'S T2', provider: 'openai', inventory }))[0].model, 'gpt-5-6-terra');
  // The X seat is untouched: X T3 runs at `high`.
  assert.equal(admittedModels(rankModels({ pair: 'X T3', provider: 'openai' }))[0].effort, 'high');
});

// ---------------------------------------------------------------------------
// Inventory adaptation: id normalisation, effective ids, providers, efforts, unrated
// ---------------------------------------------------------------------------
const cloneTop = (mutate) => { const top = structuredClone(loadTopModels()); mutate(top); return top; };
const synthetic = (overrides = {}) => ({
  key: 'synth-x', display_name: 'Synth X', provider: 'google', ladder: 'third-party', admission: 'incumbent',
  tier: 'X', eligible_tiers: ['X'], api_ids: { codex: null, claude: null, opencode: null, kilo: null },
  canonical_api_id: 'synth-x', context_window: null, max_output_tokens: null,
  thinking: { control: 'reasoning_effort', levels: ['low', 'medium', 'high', 'xhigh', 'max'], always_on: false },
  price: { input_usd_per_mtok: 1, output_usd_per_mtok: 2 }, long_context_surcharge: null, measured: {},
  indices: { thinking_cost_index: {}, marginal_thinking: {} }, caps: { max_effort: 'max', share_max: null },
  notes: [], sources: ['test'], observed_at: '2026-12-01', ...overrides,
});
const exposed = (id, extra = {}) => ({ id, provider: 'test', availability: 'exposed', source: 'test', ...extra });

// v5.1 refresh: claude-sonnet-5 and muse-spark-1-3 left the registry (no v5.1 reading), so the same id shapes are
// exercised on claude-sonnet-5-5 and kimi-k3-1-pro.
test('inventory ids normalise to exactly one registry model: prefixes, regions, versions, free tiers, dots', () => {
  const expected = {
    'openai/gpt-6-sol': 'gpt-6-sol',
    'anthropic/claude-sonnet-5-5': 'claude-sonnet-5-5',
    'us.anthropic.claude-sonnet-5-5-v1:0': 'claude-sonnet-5-5',
    'claude-sonnet-5-5@20260101': 'claude-sonnet-5-5',
    'claude-haiku-4-5-20251001': 'claude-4-5-haiku',
    'opencode/kimi-k3.1-pro-contributor-free': 'kimi-k3-1-pro',
    'kilo/anthropic/claude-opus-5-5': 'claude-opus-5-5',
    'openrouter/anthropic/claude-opus-5-5': 'claude-opus-5-5',
    'openrouter/openai/gpt-6-luna:free': 'gpt-6-luna',
    'glm-5.3-flash-free': 'glm-5-3-flash',
    'kimi-k3.1-pro': 'kimi-k3-1-pro',
    'kimi-k3-1-pro': 'kimi-k3-1-pro',
    'GPT-5.6-Luna': 'gpt-5-6-luna',
    'claude-opus-5-5[1m]': 'claude-opus-5-5',
  };
  for (const [id, key] of Object.entries(expected)) {
    assert.equal(resolveInventoryModel(id).model?.key, key, `${id} should resolve to ${key}`);
  }
  assert.equal(resolveInventoryModel('openrouter/openai/gpt-6-luna:free').variant, 'free');
  assert.equal(resolveInventoryModel('openai/gpt-6-sol').variant, null);
  assert.equal(normalizeModelId('us.anthropic.claude-sonnet-5-5-v1:0'), 'claude-sonnet-5-5');
});

test('an id that does not normalise to exactly one registry model stays unmatched — never a substring match', () => {
  for (const id of ['opus', 'sonnet', 'claude-sonnet', 'gpt-6', 'sol', 'gpt-6-sol-mini', 'my-gpt-6-sol', 'kilo/kilo-auto/free',
    'claude-sonnet-5-5-v2:0', 'openai/claude-sonnet-5-5', 'us.openai.claude-sonnet-5-5-v1:0', 'claude-sonnet-5-5-latest', 'gpt-5.5', '', null, 42]) {
    assert.equal(resolveInventoryModel(id).model, null, `${JSON.stringify(id)} must stay unmatched`);
  }
  const aliased = cloneTop((top) => { top.models.find((model) => model.key === 'claude-sonnet-5-5').aliases = ['house-sonnet']; });
  assert.equal(resolveInventoryModel('gateway/house-sonnet', aliased).model.key, 'claude-sonnet-5-5', 'an explicit alias resolves');
  assert.equal(resolveInventoryModel('house-sonnet').model, null, 'the alias index is keyed on the registry passed in, not a module cache');
  const ambiguous = cloneTop((top) => { for (const key of ['claude-sonnet-5-5', 'claude-opus-5']) top.models.find((model) => model.key === key).aliases = ['house-model']; });
  assert.equal(resolveInventoryModel('house-model', ambiguous).model, null, 'an alias two models claim matches neither');
});

test('a row matched through the inventory carries the inventory id as its dispatchable api_id', () => {
  const inventory = { models: [exposed('openrouter/anthropic/claude-opus-5-5', { efforts: ['medium', 'high', 'xhigh'] })] };
  const row = admittedModels(rankModels({ pair: 'X T3', inventory }))[0];
  assert.equal(row.model, 'claude-opus-5-5');
  assert.equal(row.api_id, 'openrouter/anthropic/claude-opus-5-5');
  assert.equal(row.registry_api_id, 'claude-opus-5-5');
  assert.equal(admittedModels(rankModels({ pair: 'X T3', provider: 'anthropic' }))[0].api_id, 'claude-opus-5-6', 'without an inventory the registry id stands');

  // Two inventory ids for one model: stronger availability wins, and a free variant never stands in for the paid id.
  const both = { models: [exposed('openrouter/openai/gpt-6-sol:free'), exposed('openai/gpt-6-sol')] };
  assert.equal(admittedModels(rankModels({ pair: 'X T3', inventory: both }))[0].api_id, 'openai/gpt-6-sol');
  const verifiedFree = { models: [exposed('openai/gpt-6-sol'), exposed('openrouter/openai/gpt-6-sol:free', { availability: 'verified' })] };
  assert.equal(admittedModels(rankModels({ pair: 'X T3', inventory: verifiedFree }))[0].api_id, 'openai/gpt-6-sol', 'a free variant does not outrank the paid id');
  const onlyFree = admittedModels(rankModels({ pair: 'X T3', inventory: { models: [exposed('openrouter/openai/gpt-6-sol:free')] } }))[0];
  assert.equal(onlyFree.api_id, 'openrouter/openai/gpt-6-sol:free');
  assert.match(onlyFree.cap_notes.join(' '), /free variant/);
});

test('any registry provider is a valid filter, and the CLI documents the list from the registry', () => {
  const providers = registryProviders();
  for (const provider of ['openai', 'anthropic', 'google', 'xai', 'meta', 'moonshot']) assert.ok(providers.includes(provider), `${provider} missing`);
  // Gemini Helium (F) and Gemini 4 Carbon/Neon/Hydrogen (F/F/X) are the Google candidates on AA v5.1; Grok 4.7 is the W-band xAI candidate.
  const google = rankModels({ pair: 'F T3', provider: 'google', includeCandidates: true });
  assert.ok(google.length > 0 && google.every((row) => row.provider === 'google'));
  assert.deepEqual(rankModels({ pair: 'W T2', provider: 'x.ai', includeCandidates: true }).map((row) => row.model), rankModels({ pair: 'W T2', provider: 'xai', includeCandidates: true }).map((row) => row.model));
  assert.ok(rankModels({ pair: 'W T2', provider: 'XAI', includeCandidates: true }).length > 0);

  const ok = spawnSync(process.execPath, [CLI, '--task', 'FEATURE', '--phase', 'implementation', '--area', 'payments', '--risk', 'critical', '--provider', 'google', '--include-candidates', '--json'], { encoding: 'utf8' });
  // The call is on an X seat (Google has no W or S row on AA v5.1: its candidates are F and X).
  // A provider with no hard-coded ladder and no inventory: the seat is blocked (exit 2, the one reason in `blocked`), and
  // the ranking still lists that provider's registry rows only.
  assert.equal(ok.status, 2, ok.stderr);
  assert.equal(JSON.parse(ok.stdout).blocked, 'no ladder for this harness: pass --inventory (see models discover)');
  // Nothing is seated: the equal-score decision describes no kept seat, in the one fixed text (blockedSeatText).
  assert.equal(JSON.parse(ok.stdout).equal_score.reason, 'equal-score: none - registry, not seated (no ladder for this harness: pass --inventory (see models discover))');
  assert.equal(JSON.parse(ok.stdout).equal_score.outcome, 'none');
  assert.equal(JSON.parse(ok.stdout).equal_score.swap, null);
  const googleRows = JSON.parse(ok.stdout).ranked_models;
  assert.ok(googleRows.length > 0 && googleRows.every((row) => row.provider === 'google'));
  const bad = spawnSync(process.execPath, [CLI, '--task', 'FEATURE', '--phase', 'implementation', '--provider', 'nope'], { encoding: 'utf8' });
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /Unknown provider: nope/);
  for (const provider of providers) assert.ok(bad.stderr.includes(provider), `usage does not list ${provider}`);
});

test('effort is resolved per model from its own registry efforts, up to `ultra`, and never down to `none`', () => {
  // A non-Codex reasoning_effort model does not inherit the Codex `high` ceiling at T4.
  const top = cloneTop((registry) => { registry.models.push(synthetic(), synthetic({ key: 'synth-edge', canonical_api_id: 'synth-edge', thinking: { control: 'reasoning_effort', levels: ['none', 'ultra'], always_on: false }, caps: { max_effort: 'ultra', share_max: null } })); });
  const t4 = rankModels({ pair: 'X T4', provider: 'google', topModels: top });
  assert.equal(t4.find((row) => row.model === 'synth-x').effort, 'xhigh');
  // `none` sits below `low` and `ultra` above `max`: a medium request never resolves down to `none`.
  const edge = rankModels({ pair: 'X T2', provider: 'google', topModels: top }).find((row) => row.model === 'synth-edge');
  assert.equal(edge.effort, 'ultra');
  // The Codex ladder keeps its own mapping.
  assert.equal(rankModels({ pair: 'X T4', provider: 'openai' }).find((row) => row.model === 'gpt-6-sol').effort, 'high');
});

test('an inventory that lists no efforts for a model keeps it, labelled; a listed set still excludes', () => {
  const unknown = { models: [exposed('openai/gpt-6-luna'), exposed('gpt-5.6-terra', { efforts: [] })] };
  const luna = rankModels({ pair: 'W T3', provider: 'openai', inventory: unknown });
  assert.equal(luna[0].model, 'gpt-6-luna');
  assert.equal(luna[0].effort, 'xhigh', 'W T3 on Luna is `xhigh`, as its resolution row says');
  assert.match(luna[0].cap_notes.join(' '), /efforts not listed by the inventory/);
  assert.equal(admittedModels(rankModels({ pair: 'S T2', provider: 'openai', inventory: unknown }))[0].model, 'gpt-5-6-terra');
  const listed = { models: [exposed('openai/gpt-6-luna', { efforts: ['low', 'medium'] })] };
  assert.equal(admittedModels(rankModels({ pair: 'W T3', provider: 'openai', inventory: listed })).length, 0, 'a listed effort set is evidence; `xhigh` is not in it');
});

test('an inventory model that matches no registry entry is reported as unrated and never seated', () => {
  const inventory = { models: [exposed('mystery-9', { efforts: ['high'] }), exposed('opus'), exposed('openai/gpt-6-sol')] };
  for (const pair of ['S T2', 'X T3', 'X T4', 'F T5']) {
    const ranked = rankModels({ pair, inventory, includeCandidates: true });
    const unrated = ranked.filter((row) => row.admission === 'unrated');
    assert.deepEqual(unrated.map((row) => row.api_id).sort(), ['mystery-9', 'opus'], pair);
    for (const row of unrated) {
      assert.equal(row.excluded_reason, 'unrated: not in the model registry');
      assert.equal(row.model, null);
    }
    assert.ok(admittedModels(ranked).every((row) => row.admission !== 'unrated'), `${pair}: an unrated model was seated`);
  }
  const onlyUnknown = rankModels({ pair: 'X T4', inventory: { models: [exposed('mystery-9')] }, reviewSeat: true });
  assert.equal(admittedModels(onlyUnknown).length, 0);
  const text = explain(rankModels({ pair: 'S T2', inventory }));
  assert.match(text, /Unrated \(in the inventory, not in the model registry — never seated\):/);
  assert.match(text, /mystery-9/);
  assert.doesNotMatch(text.split('Unrated')[0], /mystery-9/);
});

test('succession compares list price: input/output must be at or below; a higher cache read is judged by the per-task cost within the successor_preference band', () => {
  const pair = (successorPrice, predecessorPrice, successorMeasured = {}) => cloneTop((registry) => {
    registry.models.push(
      synthetic({ key: 'synth-old', canonical_api_id: 'synth-old', price: predecessorPrice, measured: { high: { score: 40, usd_per_task: 1 } } }),
      synthetic({ key: 'synth-new', canonical_api_id: 'synth-new', price: successorPrice, supersedes: 'synth-old', measured: successorMeasured }),
    );
  });
  const order = (top) => admittedModels(rankModels({ pair: 'X T3', provider: 'google', topModels: top })).map((row) => row.model);
  const old = { input_usd_per_mtok: 2, output_usd_per_mtok: 10, cache_read_usd_per_mtok: 0.2 };

  assert.deepEqual(order(pair({ input_usd_per_mtok: 2, output_usd_per_mtok: 10, cache_read_usd_per_mtok: 0.1 }, old)), ['synth-new', 'synth-old']);
  const dearCache = { input_usd_per_mtok: 2, output_usd_per_mtok: 10, cache_read_usd_per_mtok: 0.5 };
  assert.deepEqual(order(pair(dearCache, old)), ['synth-new', 'synth-old'], 'a published cache-read price above the predecessor no longer blocks succession');
  assert.deepEqual(order(pair(dearCache, old, { high: { score: 40, usd_per_task: 1.2 } })), ['synth-new', 'synth-old'], 'a per-task cost inside the band keeps the successor ahead');
  assert.deepEqual(order(pair(dearCache, old, { high: { score: 40, usd_per_task: 1.5 } })), ['synth-old', 'synth-new'], 'a higher cache-read price with a per-task cost over the band stays behind the predecessor');
  assert.deepEqual(order(pair({ input_usd_per_mtok: 3, output_usd_per_mtok: 10 }, old)), ['synth-old', 'synth-new'], 'a higher input price blocks succession');
  assert.deepEqual(order(pair({ input_usd_per_mtok: null, output_usd_per_mtok: 10 }, old)), ['synth-old', 'synth-new'], 'a missing list price is not evidence');

  const noCache = pair({ input_usd_per_mtok: 1, output_usd_per_mtok: 5 }, old);
  assert.deepEqual(order(noCache), ['synth-new', 'synth-old']);
  const row = rankModels({ pair: 'X T3', provider: 'google', topModels: noCache })[0];
  assert.match(row.cap_notes.join(' '), /cache-read price unpublished/);
  assert.equal(row.est_usd_per_task, null, 'nothing is estimated for the successor');
});

test('with no inventory, every derived seat is what the router seats: model and effort, the critical seat, and no seat where the matrix gives none', () => {
  const matrix = loadMatrix();
  const apiId = (id) => resolveInventoryModel(id).model?.key;
  let compared = 0;
  for (const [ladder, provider] of [['claude', 'anthropic'], ['codex', 'openai']]) {
    for (const pair of matrix.pairs) {
      const seat = ladderSeat(pair, ladder);
      const admitted = admittedModels(rankModels({ pair, provider }));
      if (seat === null) {
        assert.equal(admitted.length, 0, `${ladder} ${pair}: the derived seat is null (escalate) but the router seats ${admitted[0]?.api_id}`);
        compared += 1;
        continue;
      }
      const first = admitted[0];
      assert.equal(first?.api_id, seat.model, `${ladder} ${pair}: the derived seat is ${seat.model} but the router seats ${first?.api_id}`);
      assert.equal(first.effort, seat.effort, `${ladder} ${pair}: the derived seat is ${seat.model} \`${seat.effort}\` but the router runs it at \`${first.effort}\``);
      if (seat.independent_second_reviewer) {
        assert.equal(seat.independent_second_reviewer.model, seat.model, `${ladder} ${pair}: the second reviewer is the seat's own model in a separate agent`);
        assert.equal(seat.independent_second_reviewer.effort, first.effort);
      }
      // The seat a review, an independent reviewer or an independent-review dispatch gets.
      for (const options of [{ reviewSeat: true }, { independentReview: true }]) {
        const critical = admittedModels(rankModels({ pair, provider, ...options }))[0];
        const expected = seat;
        assert.equal(critical.model, apiId(expected.model), `${ladder} ${pair} ${JSON.stringify(options)}: expected ${expected.model}, router seats ${critical.model}`);
        assert.equal(critical.effort, expected.effort, `${ladder} ${pair} ${JSON.stringify(options)}: effort`);
      }
      if (seat.alternative) {
        const alternative = admitted.find((entry) => entry.model === apiId(seat.alternative.model));
        assert.ok(alternative, `${ladder} ${pair}: the alternative ${seat.alternative.model} is not listed`);
        assert.equal(alternative.effort, seat.alternative.effort);
        assert.ok(alternative.cap_notes.some((note) => note.startsWith(seat.alternative.reason)), `${ladder} ${pair}: the alternative does not carry its reason`);
      }
      compared += 1;
    }
  }
  assert.equal(compared, 2 * matrix.pairs.length, 'no row is skipped');
  // A null row escalates in classify(), too. No shipped default reaches W T3, so route one there.
  matrix.default_routing.deep_mechanical = 'W T3';
  try {
    const escalated = classify({ kind: 'deep_mechanical', harness: 'claude' });
    assert.equal(escalated.pair, 'S T3');
    assert.match(escalated.reason.join('\n'), /W T3 has no seat on the claude ladder \(No headroom at the Claude W tier — escalate to S\.\) → S T3/);
    assert.equal(classify({ kind: 'deep_mechanical', harness: 'codex' }).pair, 'W T3');
    assert.equal(classify({ kind: 'deep_mechanical' }).pair, 'W T3', 'no ladder named: nothing to escalate on');
  } finally {
    delete matrix.default_routing.deep_mechanical;
  }
  // Every seat of the derived table names a registry model.
  for (const [owner, tiers] of Object.entries(deriveSeats(loadTopModels(), matrix).seats)) {
    for (const [tier, slot] of Object.entries(tiers)) for (const key of [slot.incumbent, ...slot.fallbacks, ...slot.candidates].filter(Boolean)) assert.ok([...loadTopModels().models, ...loadTopModels().candidates].some((model) => model.key === key), `${owner} ${tier} seats an unknown model ${key}`);
  }
});

test('the registry dates its benchmark snapshot the way the dataset does', () => {
  assert.equal(loadTopModels().observed_at, readJson('models/model-thinking-data.json').observed_at);
});

test('every registry model carries dated price provenance', () => {
  for (const model of loadTopModels().models) {
    assert.match(model.price_as_of ?? '', /^\d{4}-\d{2}-\d{2}$/, `${model.key} has no price_as_of`);
    assert.match(model.price_source ?? '', /^https:\/\//, `${model.key} has no price_source URL`);
  }
});

test('inventoryLadder derives one seat per pair from the exposed models, and leaves an empty tier empty', () => {
  const inventory = { models: [exposed('openrouter/openai/gpt-6-luna'), exposed('opencode/glm-5.4-free'), exposed('kilo/anthropic/claude-opus-5-5')] };
  const ladder = inventoryLadder({ harness: 'kilo', inventory });
  assert.deepEqual(Object.keys(ladder), loadMatrix().pairs);
  assert.equal(ladder['W T2'].api_id, 'openrouter/openai/gpt-6-luna');
  assert.equal(ladder['W T2'].model, 'gpt-6-luna');
  assert.equal(ladder['S T2'].key, 'glm-5-4');
  assert.equal(ladder['S T2'].admission, 'candidate');
  assert.equal(ladder['X T4'].api_id, 'kilo/anthropic/claude-opus-5-5');
  assert.equal(ladder['X T4'].effort, 'xhigh');
  for (const pair of ['F T3', 'F T4', 'F T5']) assert.equal(ladder[pair], null, `${pair}: nothing exposed at F, so no seat — never a quieter tier`);
  // Gemini 4 Neon is an F-band candidate on AA v5.1 (59): exposed, it would seat F T3 (it was a tierless model before the refresh).
  const withNeon = inventoryLadder({ harness: 'kilo', inventory: { models: [...inventory.models, exposed('google/gemini-4-neon')] } });
  assert.equal(withNeon['F T3'].key, 'gemini-4-neon');
  assert.equal(withNeon['F T3'].admission, 'candidate');
  // A registry model without a tier is reported, never seated (no model is tierless in the v5.1 registry: a copy supplies one).
  const tierless = cloneTop((top) => { const neonModel = top.models.find((model) => model.key === 'gemini-4-neon'); neonModel.tier = null; neonModel.eligible_tiers = []; });
  const neon = rankModels({ pair: 'S T2', inventory: { models: [...inventory.models, exposed('google/gemini-4-neon')] }, topModels: tierless }).find((row) => row.api_id === 'google/gemini-4-neon');
  assert.equal(neon.admission, 'unrated');
  assert.equal(neon.excluded_reason, 'unrated: in the model registry without a tier seat');
  assert.equal(neon.model, 'gemini-4-neon');
});

test('the schemas stay strict about the shapes they opened', () => {
  const topSchema = readJson('schemas/top-models.schema.json');
  const mutateTop = (mutate) => validate(topSchema, cloneTop((top) => mutate(top.models[0], top)));
  assert.deepEqual(mutateTop((model) => { model.aliases = ['house-luna']; model.api_ids.gateway = 'gw/luna'; }), []);
  assert.ok(mutateTop((model) => { model.aliases = 'house-luna'; }).some((error) => /aliases: expected array/.test(error)));
  assert.ok(mutateTop((model) => { model.aliases = ['']; }).some((error) => /minLength/.test(error)));
  assert.ok(mutateTop((model) => { model.api_ids.gateway = 7; }).some((error) => /api_ids\.gateway: expected string\|null/.test(error)));
  assert.ok(mutateTop((model) => { delete model.price_as_of; }).some((error) => /missing required key price_as_of/.test(error)));
  assert.ok(mutateTop((model) => { model.price_as_of = 'last week'; }).some((error) => /does not match pattern/.test(error)));
  assert.ok(mutateTop((model) => { model.price_source = 'pricing page'; }).some((error) => /does not match pattern/.test(error)));
  assert.ok(mutateTop((model) => { model.lifecycle = { status: 'sunset' }; }).some((error) => /not in enum/.test(error)));
  assert.ok(mutateTop((model) => { model.provider = 'Open AI'; }).some((error) => /does not match pattern/.test(error)));
  assert.ok(mutateTop((model) => { model.nickname = 'x'; }).some((error) => /unexpected key nickname/.test(error)));

  const matrixSchema = readJson('schemas/routing-matrix.schema.json');
  const mutateMatrix = (mutate) => { const matrix = structuredClone(loadMatrix()); mutate(matrix); return validate(matrixSchema, matrix); };
  assert.deepEqual(mutateMatrix((matrix) => { matrix.ladders.gemini = { effort_column: 'claude_effort', provider: 'google' }; }), [], 'another provider ladder fits');
  assert.ok(mutateMatrix((matrix) => { matrix.ladders.gemini = 'google'; }).some((error) => /expected object/.test(error)));
  assert.ok(mutateMatrix((matrix) => { matrix.ladders.gemini = { effort_column: 4, provider: 'google' }; }).some((error) => /expected string/.test(error)));
  assert.ok(mutateMatrix((matrix) => { matrix.inventory_ladder.never = []; }).some((error) => /minItems/.test(error)));
  assert.ok(mutateMatrix((matrix) => { matrix.pair_policy['W T3'].no_seat.gemini = 4; }).some((error) => /expected string/.test(error)));
  // A ladder entry and a pair policy are closed shapes; neither names a model.
  assert.ok(mutateMatrix((matrix) => { delete matrix.ladders.codex.provider; }).some((error) => /ladders\.codex: missing required key provider/.test(error)));
  assert.ok(mutateMatrix((matrix) => { matrix.ladders.codex.fallback = 'x'; }).some((error) => /unexpected key fallback/.test(error)));
  assert.ok(mutateMatrix((matrix) => { matrix.pair_policy['W T3'].alternate_effort = 'max'; }).some((error) => /expected object/.test(error)));
  assert.ok(mutateMatrix((matrix) => { matrix.pair_policy['F T5'].critical_seat = { effort: 'max' }; }).some((error) => /unexpected key critical_seat/.test(error)));
});

test('every id the registry records normalises to a form exactly one model claims', () => {
  const claims = new Map();
  for (const model of loadTopModels().models) {
    const ids = [model.key, ...Object.values(model.api_ids), model.canonical_api_id, ...(model.aliases ?? [])].filter(Boolean);
    for (const id of ids) {
      const canonical = normalizeModelId(id);
      assert.ok(canonical, `${model.key}: ${id} is not a normalisable id`);
      assert.equal(claims.get(canonical) ?? model.key, model.key, `${id} collides: ${claims.get(canonical)} and ${model.key} would both become unmatchable`);
      claims.set(canonical, model.key);
      assert.equal(resolveInventoryModel(id).model?.key, model.key, `${id} does not resolve back to ${model.key}`);
    }
  }
});

test('a configured-only inventory blocks the shard and says why', async () => {
  const { buildShardRouting } = await import('../lib/dispatch-contract.mjs');
  const inventory = { models: [{ id: 'gpt-6-sol', provider: 'openai', efforts: [], availability: 'configured', source: '~/.codex/config.toml' }] };
  const routed = buildShardRouting({ task_type: 'FEATURE', phase: 'implementation' }, { harness: 'codex', inventory });
  assert.equal(routed.blocked, 'no eligible model');
  assert.match(routed.selection_reason, /1 inventory model is configured only/);
  const row = rankModels({ pair: 'S T2', provider: 'openai', inventory }).find((entry) => entry.model === 'gpt-6-sol');
  assert.equal(row, undefined, 'configured is not exposed: the model is not ranked');
});

// ---------------------------------------------------------------------------
// Audit fixes: unmeasured successors, variants, review seats, flow totals, ladders
// ---------------------------------------------------------------------------
const cli = (...argv) => spawnSync(process.execPath, [CLI, ...argv], { encoding: 'utf8' });
const scratchInventory = (inventory) => {
  const dir = mkdtempSync(join(tmpdir(), 'router-inventory-'));
  const path = join(dir, 'inventory.json');
  writeFileSync(path, JSON.stringify(inventory));
  return { path, dir };
};

test('an unmeasured successor never takes a review, independent-review or T4/T5 seat while a measured model is available', () => {
  const unmeasured = new Set(loadTopModels().models.filter((model) => !Object.values(model.measured).some((point) => typeof point?.score === 'number')).map((model) => model.key));
  for (const provider of ['anthropic', 'openai']) {
    for (const pair of loadMatrix().pairs) {
      for (const seat of [{ reviewSeat: true }, { independentReview: true }, ...(/T[45]$/.test(pair) ? [{}] : [])]) {
        const rows = admittedModels(rankModels({ pair, provider, ...seat }));
        if (rows.length === 0) continue;
        assert.ok(!unmeasured.has(rows[0].model), `${provider} ${pair} ${JSON.stringify(seat)} seats the unmeasured ${rows[0].model}`);
      }
    }
  }
  // The audit's repro: the critical review model and its second reviewer are measured again.
  const run = cli('--task', 'FEATURE', '--phase', 'review', '--risk', 'critical', '--area', 'payments', '--harness', 'codex', '--json');
  assert.equal(run.status, 0, run.stderr);
  const payload = JSON.parse(run.stdout);
  assert.equal(payload.review_floor, 'X T4');
  // AA v5.1 measures GPT-6.2 Sol (`high` 51): it is the measured seat-holder. No registry model is unmeasured since the refresh
  // (GPT-5.6 Sol, the old unmeasured example, left the registry), so the alternative check below runs on the frozen GPT-6 Sol fallback.
  assert.equal(payload.ranked_review_models[0].model, 'gpt-6-2-sol');
  assert.equal(payload.ranked_review_models[0].effort, 'high');
  assert.equal(payload.ranked_review_models[0].score, 51);
  assert.equal(payload.ranked_models[0].model, 'gpt-6-2-sol', 'the review phase itself is a review seat');
  const alternative = payload.ranked_review_models.find((row) => row.model === 'gpt-6-sol');
  assert.equal(alternative.excluded_reason, null, 'the deprecated fallback stays listed as the alternative, behind every current model');
  assert.ok(payload.ranked_review_models.indexOf(alternative) > 0);
  assert.ok(alternative.cap_notes.some((note) => note.startsWith('deprecated by its provider')));
  assert.equal(ladderSeat('X T4', 'codex').model, 'gpt-6.2-sol');
  assert.equal(ladderSeat('X T4', 'codex').independent_second_reviewer.model, 'gpt-6.2-sol');
});

test('the F seats: measured successors hold every seat; an unmeasured successor holds only the non-critical F T3 seat, and says so', () => {
  const seat = (pair, provider, options = {}) => admittedModels(rankModels({ pair, provider, ...options }))[0];
  // AA v5.1 measures Fable 5.2 and GPT-6.3 Astra at every effort, so they hold the critical seats too (GPT-6.3 Astra replaced GPT-6.2 Astra, now a deprecated fallback).
  const table = [
    ['F T3', 'anthropic', {}, 'claude-fable-5-2', 'high'],
    ['F T3', 'openai', {}, 'gpt-6-3-astra', 'high'],
    ['F T3', 'anthropic', { reviewSeat: true }, 'claude-fable-5-2', 'high'],
    ['F T3', 'openai', { reviewSeat: true }, 'gpt-6-3-astra', 'high'],
    ['F T3', 'anthropic', { independentReview: true }, 'claude-fable-5-2', 'high'],
    ['F T3', 'openai', { independentReview: true }, 'gpt-6-3-astra', 'high'],
    ['F T4', 'anthropic', {}, 'claude-fable-5-2', 'xhigh'],
    ['F T4', 'openai', {}, 'gpt-6-3-astra', 'xhigh'],
    ['X T4', 'anthropic', {}, 'claude-opus-5-6', 'xhigh'],
    ['X T4', 'openai', {}, 'gpt-6-2-sol', 'high'],
  ];
  for (const [pair, provider, options, model, effort] of table) {
    const row = seat(pair, provider, options);
    assert.equal(row.model, model, `${pair} ${provider} ${JSON.stringify(options)}`);
    assert.equal(row.effort, effort, `${pair} ${provider} ${JSON.stringify(options)}`);
  }
  // No v5.1 successor is unmeasured, so the rule is checked on a registry copy in which GPT-6.3 Astra has no point.
  const topModels = cloneTop((top) => {
    const astra = top.models.find((model) => model.key === 'gpt-6-3-astra');
    astra.measured = {};
    astra.thinking.unmeasured_levels = [...astra.thinking.levels];
    astra.indices = { thinking_cost_index: {}, marginal_thinking: {} };
  });
  const plain = seat('F T3', 'openai', { topModels });
  assert.equal(plain.model, 'gpt-6-3-astra');
  assert.match(plain.cap_notes.join(' '), /unmeasured successor: seated on this non-critical seat only/);
  for (const [pair, options, effort] of [['F T3', { reviewSeat: true }, 'high'], ['F T3', { independentReview: true }, 'high'], ['F T4', {}, 'xhigh']]) {
    const row = seat(pair, 'openai', { ...options, topModels });
    assert.equal(row.model, 'gpt-6-2-astra', `${pair} ${JSON.stringify(options)}: the measured predecessor (a frozen deprecated reading) keeps the critical seat`);
    assert.equal(row.effort, effort);
  }
  // The advisor role's pair is the non-critical F T3 seat.
  assert.equal(classify({ role: 'advisor' }).pair, 'F T3');
  // Only an unmeasured model in the inventory: it is the only option and is labelled, not hidden.
  const only = admittedModels(rankModels({ pair: 'X T4', provider: 'openai', inventory: { models: [exposed('gpt-6-sol', { efforts: ['high'] })] } }))[0];
  assert.equal(only.model, 'gpt-6-sol');
  assert.match(only.cap_notes.join(' '), /unmeasured: no measured model is available for this critical seat/);
});

test('a free or gateway variant is routable on a noncritical lane and never on a review, independent-review or T4/T5 seat', () => {
  const free = { models: [exposed('openrouter/openai/gpt-6-sol:free', { efforts: ['low', 'medium', 'high'] })] };
  assert.equal(admittedModels(rankModels({ pair: 'X T3', inventory: free }))[0].api_id, 'openrouter/openai/gpt-6-sol:free');
  for (const options of [{ pair: 'X T4' }, { pair: 'X T3', reviewSeat: true }, { pair: 'X T3', independentReview: true }]) {
    const ranked = rankModels({ ...options, inventory: free });
    assert.equal(admittedModels(ranked).length, 0, JSON.stringify(options));
    assert.equal(ranked.find((row) => row.model === 'gpt-6-sol').excluded_reason, 'free variant: not admitted for critical review');
  }
  assert.equal(cheapestThinkingFor('X T3', { inventory: free, reviewSeat: true }), null);

  for (const id of ['ollama/kimi-k3-1-pro', 'us.claude-opus-5', 'my-proxy/gpt-6-sol']) {
    assert.equal(resolveInventoryModel(id).variant, 'gateway', id);
  }
  for (const id of ['openai/gpt-6-sol', 'openrouter/anthropic/claude-opus-5-5', 'kilo/anthropic/claude-opus-5-5', 'us.anthropic.claude-sonnet-5-5-v1:0', 'gpt-6-sol']) {
    assert.equal(resolveInventoryModel(id).variant, null, id);
  }
  const gateway = { models: [exposed('us.claude-opus-5', { efforts: ['high', 'xhigh'] })] };
  const lane = admittedModels(rankModels({ pair: 'X T3', inventory: gateway }))[0];
  assert.equal(lane.api_id, 'us.claude-opus-5');
  assert.match(lane.cap_notes.join(' '), /gateway variant/);
  const held = rankModels({ pair: 'X T4', inventory: gateway });
  assert.equal(admittedModels(held).length, 0);
  assert.equal(held[0].excluded_reason, 'gateway variant: not admitted for critical review');
  assert.equal(admittedModels(rankModels({ pair: 'X T4', inventory: { models: [exposed('openrouter/anthropic/claude-opus-5-5')] } }))[0].model, 'claude-opus-5-5', 'a gateway path that names the provider stays eligible');
});

test('only a valid calendar date is stripped from a model id', () => {
  assert.equal(normalizeModelId('claude-haiku-4-5-20251001'), 'claude-haiku-4-5');
  assert.equal(normalizeModelId('claude-sonnet-5@20260101'), 'claude-sonnet-5');
  for (const id of ['claude-fable-5-12345678', 'claude-fable-5-20261301', 'claude-fable-5-20260132', 'claude-fable-5-19991231', 'claude-fable-5@12345678']) {
    assert.equal(resolveInventoryModel(id).model, null, `${id} must not resolve to Fable 5`);
  }
});

test('a review or challenge phase is a review seat in a flow estimate and in a shard routing', async () => {
  const { buildShardRouting } = await import('../lib/dispatch-contract.mjs');
  const inventory = { revision: 5, models: [exposed('x-ai/grok-4.7', { efforts: ['low', 'medium', 'high'] })] };
  assert.equal(admittedModels(rankModels({ pair: 'W T3', inventory }))[0].model, 'grok-4-7', 'the candidate is exposed and routable off a review seat (W band on AA v5.1; Gemini 3.8 Flash left the registry)');
  const flow = estimateFlow('REVIEW', 'MODERATE', null, { harness: 'opencode', inventory });
  for (const phase of flow.phases) {
    assert.equal(phase.model, null, `${phase.phase} seats a candidate`);
    assert.equal(phase.blocked, 'no eligible model');
  }
  for (const [task_type, phase] of [['REVIEW', 'review'], ['REVIEW', 'adversarial_review'], ['INCIDENT', 'review'], ['RESEARCH', 'corroboration']]) {
    const routed = buildShardRouting({ task_type, phase }, { harness: 'opencode', inventory });
    assert.equal(routed.model_effective, null, `${task_type}/${phase} seats a candidate`);
    assert.equal(routed.blocked, 'no eligible model');
  }
  assert.equal(classify({ task_type: 'REVIEW', phase: 'adversarial_review' }).review_seat, true);
  assert.equal(classify({ task_type: 'FEATURE', phase: 'implementation' }).review_seat, false);
});

test('a flow total is the measured sum, the mean divides by measured dispatches, and the band is not judged on a partial total', () => {
  // AA v5.1 measures every current model, so the estimated-phase case now comes from a deprecated fallback that keeps only
  // labelled cross-version estimates: an inventory that exposes GPT-5.6 Terra and GPT-6 Luna seats Terra on estimated
  // points (plan, review, re_review) and GPT-6 Luna on measured ones (`low` is a carried $0.0091). An estimated phase keeps
  // its figure, labelled, and is left out of the total, the measured count and the mean. (Before the refresh this used
  // Sonnet 5 on the Claude ladder; Sonnet 5 left the registry.)
  const inventory = { revision: 9, models: [exposed('gpt-5.6-terra'), exposed('gpt-6-luna')] };
  const claude = estimateFlow('FEATURE', 'MODERATE', null, { harness: 'codex', inventory });
  assert.equal(claude.dispatches, 9);
  const review = claude.phases.find((phase) => phase.phase === 'review');
  assert.equal(review.model, 'gpt-5-6-terra');
  assert.equal(review.estimated, true, 'a phase seated on an estimated point says so');
  assert.equal(review.est_usd_per_task, estimatedUsd(review.model, review.effort), 'an estimated seat keeps the registry estimate as its figure');
  const mechanical = claude.phases.find((phase) => phase.phase === 'mechanical');
  assert.equal(mechanical.model, 'gpt-6-luna');
  assert.notEqual(mechanical.estimated, true, 'a measured phase is not flagged estimated');
  assert.equal(mechanical.est_usd_per_task, 0.0091);
  const measuredPhases = claude.phases.filter((phase) => phase.estimated !== true);
  assert.ok(claude.phases.some((phase) => phase.estimated === true) && measuredPhases.length > 0);
  const measuredDispatches = measuredPhases.reduce((sum, phase) => sum + phase.dispatches, 0);
  const measuredSum = Number(measuredPhases.reduce((sum, phase) => sum + phase.est_usd_phase, 0).toFixed(4));
  assert.equal(claude.est_total_usd, measuredSum, 'the total is the sum of the measured phases only');
  assert.equal(claude.est_total_usd, 1.0982);
  assert.equal(claude.est_total_partial, true);
  // The field meaning changed (m5, 20 Dec): the dispatches in the total are `priced_dispatches`; of those,
  // `estimated_dispatches` sit on a carried $/task and `measured_dispatches` (priced - estimated) on a measured one. The
  // mean still divides by the priced count.
  assert.equal(claude.priced_dispatches, measuredDispatches);
  assert.equal(claude.priced_dispatches, 6);
  assert.equal(claude.estimated_dispatches, 2, 'two of the priced dispatches sit on a carried $/task');
  assert.equal(claude.measured_dispatches, claude.priced_dispatches - claude.estimated_dispatches);
  assert.equal(claude.mean_usd_per_task, Number((measuredSum / measuredDispatches).toFixed(4)), 'the mean divides by the priced dispatches, not by the three bridged ones');
  assert.deepEqual(claude.warnings.filter((warning) => /cost band|mean ~?\$/.test(warning)), ['cost band not evaluated: 3 of 9 dispatches have no measured $/task']);
  // The total sums a carried $/task (the mechanical phase's), so it is marked `estimated` (lib/cost-figure.mjs).
  assert.equal(claude.est_total_usd_estimated, true);
  // The label is `projected total` (never `estimated total $X estimated`); the partial note counts priced and estimated.
  assert.match(explain(claude), /projected total ~\$1\.10 estimated \(assumed fan-out\) \(partial: 6 of 9 dispatches priced, 2 of them estimated\)/);
  const measured = estimateFlow('FEATURE', 'MODERATE', null, { harness: 'claude' });
  assert.equal(measured.est_total_partial, false, 'with no inventory every Claude seat-holder is measured on AA v5.1');
  // A flow total rests on an assumed fan-out: it is flagged estimated with a reason even when every priced dispatch is measured.
  assert.equal(measured.est_total_usd_estimated, true);
  assert.equal(measured.total_estimated, true);
  assert.equal(measured.total_estimated_reason, 'assumed fan-out');
  assert.match(explain(measured), /projected total ~\$[\d.]+ estimated \(assumed fan-out\)/);

  for (const type of Object.keys(loadMatrix().task_flows)) {
    const flow = estimateFlow(type, 'MODERATE', null, { harness: 'claude' });
    assert.equal(flow.est_total_partial, flow.priced_dispatches < flow.dispatches, type);
    assert.equal(flow.measured_dispatches, flow.priced_dispatches - flow.estimated_dispatches, type);
    if (flow.est_total_partial) assert.ok(flow.warnings.some((warning) => /^cost band not evaluated: \d+ of \d+ dispatches have no measured \$\/task$/.test(warning)), type);
    assert.ok(!flow.est_total_partial || !flow.warnings.some((warning) => /^mean \$/.test(warning)), `${type}: a partial total was compared against the band`);
  }

  const codex = estimateFlow('FEATURE', 'MODERATE', null, { harness: 'codex' });
  assert.equal(codex.est_total_partial, false);
  // Every dispatch is priced (in the total); on AA v5.1 their $/task points are carried, so they count as estimated.
  assert.equal(codex.priced_dispatches, codex.dispatches);
  assert.equal(codex.measured_dispatches, codex.priced_dispatches - codex.estimated_dispatches);
  assert.equal(codex.mean_usd_per_task, Number((codex.est_total_usd / codex.dispatches).toFixed(4)));
  // Compared against the Codex band (1.12.23 C7e): a MODERATE FEATURE flow sits inside it, an all-mechanical DEPLOY flow below it.
  assert.deepEqual(codex.healthy_band_usd_per_task, loadMatrix().cost_discipline.by_ladder.codex.healthy_band_usd_per_task);
  assert.ok(!codex.warnings.some((warning) => /^(mean \$|cost band not evaluated)/.test(warning)), codex.warnings.join('; '));
  const deploy = estimateFlow('DEPLOY', 'MODERATE', null, { harness: 'codex' });
  assert.equal(deploy.est_total_partial, false);
  assert.ok(deploy.warnings.some((warning) => /^mean ~?\$.* is below \$0\.07/.test(warning)), `a fully measured flow is still compared against the band: ${deploy.warnings.join('; ')}`);
});

test('--flow on a harness with no ladder and no inventory is blocked per phase and exits 2; an inventory with nothing eligible says so', () => {
  const NO_LADDER = 'no ladder for this harness: pass --inventory (see models discover)';
  const json = cli('--task', 'FEATURE', '--flow', '--harness', 'opencode', '--json');
  assert.equal(json.status, 2, json.stderr);
  const flow = JSON.parse(json.stdout);
  for (const phase of flow.phases) {
    assert.equal(phase.blocked, NO_LADDER);
    assert.equal(phase.model, null);
  }
  assert.equal(flow.est_total_usd, null);
  const text = cli('--task', 'FEATURE', '--flow', '--harness', 'kilo');
  assert.equal(text.status, 2);
  assert.ok(text.stdout.includes(`blocked: ${NO_LADDER}`));
  assert.doesNotMatch(text.stdout, /gpt-/);

  const { path, dir } = scratchInventory({ models: [exposed('mystery-9'), exposed('google/gemini-4-neon')] });
  try {
    const unrated = cli('--task', 'FEATURE', '--flow', '--harness', 'opencode', '--inventory', path, '--json');
    assert.equal(unrated.status, 2);
    for (const phase of JSON.parse(unrated.stdout).phases) assert.equal(phase.blocked, 'no eligible model');
    assert.match(cli('--task', 'FEATURE', '--flow', '--harness', 'opencode', '--inventory', path).stdout, /blocked: no eligible model/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }

  // --provider selects a ladder explicitly, and a named first-party harness keeps its own.
  for (const argv of [['--harness', 'opencode', '--provider', 'openai'], ['--harness', 'kilo', '--provider', 'anthropic'], ['--harness', 'codex'], []]) {
    const run = cli('--task', 'FEATURE', '--flow', ...argv, '--json');
    assert.equal(run.status, 0, `${argv.join(' ')}: ${run.stderr}`);
    assert.ok(JSON.parse(run.stdout).phases.every((phase) => phase.blocked === null && phase.model));
  }
});

test('the worker context rule reads the seated W model: its window in the reason, its own repricing threshold for the flag', () => {
  const haiku = loadTopModels().models.find((model) => model.key === 'claude-haiku-5-5');
  const over = classify({ task_type: 'FEATURE', phase: 'mechanical', context_tokens: 250000, harness: 'claude' });
  assert.equal(over.pair, 'S T1');
  assert.doesNotMatch(over.reason.join('\n'), /200000-token/);
  assert.ok(over.reason.join('\n').includes(`claude-haiku-5-5 has a ${haiku.context_window}-token window`));
  const priced = classify({ task_type: 'FEATURE', phase: 'mechanical', context_tokens: 120000, harness: 'claude' });
  assert.equal(priced.pair, 'W T0-T1', 'under the working-set cap the dispatch stays on W');
  assert.equal(priced.long_context_cost_bump, true, 'Haiku 5.5 reprices above a 100K prompt');
  assert.ok(priced.reason.join('\n').includes(`${haiku.long_context_surcharge.threshold_input_tokens}-token`));
  assert.equal(classify({ task_type: 'FEATURE', phase: 'mechanical', context_tokens: 90000, harness: 'claude' }).long_context_cost_bump, false);
  assert.equal(classify({ task_type: 'FEATURE', phase: 'implementation', context_tokens: 300000, harness: 'claude' }).long_context_cost_bump, false, 'Sonnet 5.5 publishes no long-context band');
  assert.equal(classify({ task_type: 'FEATURE', phase: 'mechanical', context_tokens: 250000, harness: 'codex' }).pair, 'W T0-T1');
  assert.equal(classify({ task_type: 'FEATURE', phase: 'mechanical', context_tokens: 280000, harness: 'codex' }).long_context_cost_bump, true);
});

test('a pair the matrix gives no seat on a ladder escalates to S instead of seating that ladder', () => {
  assert.equal(ladderSeat('W T3', 'claude'), null);
  assert.ok(loadMatrix().pair_policy['W T3'].no_seat.claude);
  assert.equal(admittedModels(rankModels({ pair: 'W T3', provider: 'anthropic' })).length, 0);
  assert.equal(admittedModels(rankModels({ pair: 'W T3', harness: 'claude' })).length, 0);
  assert.equal(inventoryLadder({ inventory: { models: [exposed('claude-haiku-5-5')] } })['W T3'], null);
  assert.equal(admittedModels(rankModels({ pair: 'W T2', provider: 'anthropic' }))[0].model, 'claude-haiku-5-5');
});

test('effort `none` is reachable on a real registry model at the T0 end of W T0-T1', () => {
  const luna = loadTopModels().models.find((model) => model.key === 'gpt-6-luna');
  assert.ok(luna.thinking.levels.includes('none'));
  const onlyNone = { models: [exposed('gpt-6-luna', { efforts: ['none'] })] };
  const row = admittedModels(rankModels({ pair: 'W T0-T1', provider: 'openai', inventory: onlyNone }))[0];
  assert.equal(row.model, 'gpt-6-luna');
  assert.equal(row.effort, 'none');
  assert.equal(row.est_usd_per_task, 0.1268, 'AA v5.1: `none` is its own point (carried $/task from the v5.0.2 curve, $0.1268), nothing borrowed from `low` ($0.0091)');
  assert.match(row.cap_notes.join(' '), /T0 expressed as `none`/);
  assert.equal(admittedModels(rankModels({ pair: 'W T2', provider: 'openai', inventory: onlyNone })).length, 0, '`none` never stands in for a thinking level above T0');
  assert.equal(admittedModels(rankModels({ pair: 'W T0-T1', provider: 'openai', inventory: { models: [exposed('gpt-6-luna', { efforts: ['none', 'low'] })] } }))[0].effort, 'low', '`low` stays the default');
  const sol = { models: [exposed('gpt-6-sol', { efforts: ['none'] })] };
  assert.equal(admittedModels(rankModels({ pair: 'S T1', provider: 'openai', inventory: sol })).length, 0, 'a model whose registry efforts lack `none` is not seated at it');
});

test('the example inventory seats current incumbents, not only fallbacks', () => {
  const inventory = readJson('tests/fixtures/example-model-inventory.json');
  const ladder = inventoryLadder({ harness: inventory.harness, inventory });
  const matrix = loadMatrix();
  for (const pair of matrix.pairs) {
    const seat = ladderSeat(pair, 'codex');
    assert.equal(ladder[pair]?.model, seat.model, `${pair}: the example inventory does not expose the ${seat.model} seat`);
  }
});

test('the published helpers keep their contracts: ladderFor, pairKey, cheapestFor and the route module', async () => {
  const { ladderFor, pairKey, cheapestFor, default: router } = await import('../lib/router.mjs');
  assert.equal(ladderFor({ harness: 'claude' }), 'claude');
  assert.equal(ladderFor({ harness: 'opencode', provider: 'openai' }), 'codex', '--provider selects a ladder explicitly');
  assert.equal(ladderFor({ harness: 'kilo' }), null);
  assert.equal(ladderFor({ provider: 'google' }), null);
  assert.equal(pairKey('W', 'T0'), 'W T0-T1');
  assert.equal(pairKey('S', 'T4'), 'X T4');
  assert.throws(() => pairKey('Z', 'T1'), /No resolution row/);
  assert.equal(cheapestFor('X T4', { provider: 'openai' }).model, 'gpt-6-2-sol');
  assert.equal(cheapestFor('W T3', { provider: 'anthropic' }), null);
  assert.equal(router.classify, classify);
  assert.equal(router.cheapestFor, cheapestFor);

  const route = await import('../bin/route.mjs');
  assert.equal(route.parseArgs(['--task', 'FEATURE', '--flow', '--provider', 'X.AI']).provider, 'xai');
  assert.match(route.run(['--task', 'FEATURE', '--flow', '--harness', 'kilo']), /blocked: no ladder for this harness/);
});

test('a wrong phase name says which phases exist', () => {
  // `source` and `evidence` name RESEARCH's source_collection now (lib/vocabulary.mjs); these name no RESEARCH phase.
  for (const guess of ['analysis', 'tdd', 'migration']) {
    assert.throws(() => classify({ task_type: 'RESEARCH', phase: guess }), new RegExp(`Unknown phase ${guess} for task type RESEARCH\\. Valid phases: source_collection, synthesis, corroboration`), guess);
  }
  assert.ok(classify({ task_type: 'RESEARCH', phase: 'source_collection' }).pair);
  for (const name of ['source', 'evidence', 'Research']) assert.equal(classify({ task_type: 'RESEARCH', phase: name }).phase, 'source_collection', name);
});

// ---------------------------------------------------------------------------
// A review seat takes the review floor
// ---------------------------------------------------------------------------
const atLeast = (pair, floor) => {
  const a = parsePair(pair);
  const b = parsePair(floor);
  return 'WSXF'.indexOf(a.tier) >= 'WSXF'.indexOf(b.tier) && Number(a.level.slice(1)) >= Number(b.level.slice(1));
};
const REVIEW_PHASES = Object.entries(loadMatrix().task_flows).flatMap(([task_type, flow]) => flow.phases
  .filter((entry) => ['risk_floor_review', 'independent_review', 'independent_challenge', 'fixes_landed'].includes(entry.gate))
  .map((entry) => ({ task_type, phase: entry.phase, role: entry.roles[0] })));

test('no review phase or reviewer role is seated below the area or risk review floor', () => {
  const matrix = loadMatrix();
  assert.ok(REVIEW_PHASES.some((entry) => entry.phase === 're_review'));
  for (const [area, row] of Object.entries(matrix.risk_floors)) {
    for (const entry of REVIEW_PHASES) {
      for (const harness of ['claude', 'codex']) {
        const result = classify({ ...entry, area, harness });
        const label = `${area} ${entry.task_type}/${entry.phase} ${harness}: ${result.pair}`;
        // Group 7 R7-5: a re-review on security or auth sits one level below the review floor, never below the
        // implementation floor (X T4 to X T3); every other review seat keeps the full review floor.
        const stepsDown = entry.phase === 're_review' && ['security', 'auth'].includes(area);
        const seatFloor = stepsDown ? `${parsePair(row.review).tier} T${Number(parsePair(row.review).level.slice(1)) - 1}` : row.review;
        if (stepsDown) assert.ok(atLeast(result.pair, row.implementation), `${label} is below the ${row.implementation} implementation floor`);
        if (row.review) assert.ok(atLeast(result.pair, seatFloor), `${label} is below ${seatFloor}`);
        assert.doesNotMatch(result.reason.join('\n'), /risk floor \S+ implementation/, `${label}: the implementation floor seats no review`);
        if (row.review) assert.ok(atLeast(classify({ task_type: entry.task_type, phase: entry.phase, area, harness }).pair, seatFloor), `${label}: no role named`);
      }
    }
    if (row.review) assert.ok(atLeast(classify({ role: 'adversarial-skeptic', area }).pair, row.review), `${area}: a reviewer role with no phase`);
  }
  for (const [risk, floor] of Object.entries(matrix.risk_to_review_floor)) {
    for (const entry of REVIEW_PHASES) assert.ok(atLeast(classify({ ...entry, risk }).pair, floor), `--risk ${risk} ${entry.task_type}/${entry.phase}`);
  }
});

test('review seats: the floor decides the model, a re-review stays cheap until a floor raises it', () => {
  const seat = (input) => { const result = classify({ task_type: 'FEATURE', harness: 'claude', ...input }); return [result.pair, result.resolution.model]; };
  assert.deepEqual(seat({ phase: 'review', area: 'auth' }), ['X T4', 'claude-opus-5-6']);
  assert.deepEqual(seat({ phase: 'review', area: 'business-logic' }), ['X T3', 'claude-opus-5-6']);
  assert.deepEqual(seat({ phase: 'review', area: 'major-architecture' }), ['F T3', 'claude-fable-5-2']);
  assert.deepEqual(seat({ phase: 're_review' }), ['S T1', 'claude-sonnet-5-6']);
  assert.deepEqual(seat({ phase: 're_review', area: 'payments' }), ['X T4', 'claude-opus-5-6']);
  assert.equal(classify({ task_type: 'FEATURE', phase: 're_review', area: 'text' }).pair, 'S T2');
});

test('auth, security, payments and schema migrations implement on X T3', () => {
  for (const area of ['auth', 'security', 'payments', 'schema-migration']) {
    const result = classify({ task_type: 'FEATURE', phase: 'implementation', area, harness: 'claude' });
    assert.deepEqual([result.pair, result.review_floor, result.resolution.model, result.resolution.effort], ['X T3', 'X T4', 'claude-opus-5-6', 'medium'], area);
  }
  for (const [area, pair] of [['business-logic', 'S T3'], ['realtime', 'S T3'], ['api-crud', 'S T2']]) {
    assert.equal(classify({ task_type: 'FEATURE', phase: 'implementation', area }).pair, pair, area);
  }
});

test('dispatch keeps a frontier review floor past the cap, as kind review-floor', () => {
  const project = mkdtempSync(join(tmpdir(), 'review-floor-'));
  try {
    const dispatch = () => {
      const run = spawnSync(process.execPath, [root + 'bin/dispatch.mjs', '--task-type', 'FEATURE', '--phase', 'review', '--role', 'code-reviewer', '--area', 'major-architecture', '--harness', 'codex', '--project', project, '--json'], { cwd: project, encoding: 'utf8', env: { ...process.env, HOME: project } });
      assert.equal(run.status, 0, run.stderr);
      return JSON.parse(run.stdout);
    };
    // On Codex the frontier model is the strongest seat, so the floor stays on it. The 10% cap holds two frontier dispatches in a window of twenty; the third is past it.
    dispatch();
    dispatch();
    const brief = dispatch();
    assert.deepEqual([brief.dispatch.tier, loadTopModels().models.find((entry) => Object.values(entry.api_ids ?? {}).concat(entry.key).includes(brief.dispatch.model))?.tier, brief.budget.kind], ['F', 'F', 'review-floor']);
  } finally {
    rmSync(project, { recursive: true, force: true });
  }
});

test('under auth, security, payments and schema-migration only the phases that write the change take X T3', () => {
  // With no role named, a phase writes when it is a writing phase or seats a role that writes (a test, a mechanical
  // step, a verification): whoever writes takes the implementation floor (audit C5).
  const writing = ['implementation', 'fix', 'change', 'migration'];
  const writers = readJson('registries/agent-roles.json').roles.filter((role) => role.permission_profile === 'RW').map((role) => role.id);
  // Read-only is a property of the seated roles, never of a phase name: a phase that seats a role that writes writes.
  const writes = (entry) => writing.includes(entry.phase) || (entry.roles ?? []).some((role) => writers.includes(role));
  const reviews = REVIEW_PHASES.map((entry) => `${entry.task_type}/${entry.phase}`);
  for (const area of ['auth', 'security', 'payments', 'schema-migration']) {
    for (const [task_type, flow] of Object.entries(loadMatrix().task_flows)) {
      for (const entry of flow.phases.filter((row) => !reviews.includes(`${task_type}/${row.phase}`))) {
        const expected = maxPair(entry.pair, writes(entry) ? 'X T3' : 'S T3');
        assert.equal(classify({ task_type, phase: entry.phase, area }).pair, expected, `${area} ${task_type}/${entry.phase}`);
      }
    }
    assert.equal(classify({ area }).pair, 'X T3', `${area}: no phase named`);
  }
  // Areas that were X before keep their floor on every non-review phase.
  assert.equal(classify({ task_type: 'FEATURE', phase: 'tdd', area: 'refund' }).pair, 'X T3');
});

test('a role that cannot write takes the non-writing floor, in a writing phase and with no phase', () => {
  const roles = readJson('registries/agent-roles.json').roles;
  const reviewer = (id) => /review|adversarial-skeptic/.test(id);
  const readOnly = roles.filter((role) => role.permission_profile !== 'RW' && !reviewer(role.id)).map((role) => role.id);
  assert.ok(['explore', 'route-data-flow-tracer', 'production-telemetry-collector'].every((id) => readOnly.includes(id)));
  const writers = roles.filter((role) => role.permission_profile === 'RW').map((role) => role.id);
  const own = (id) => loadMatrix().agent_defaults[id];
  for (const area of ['auth', 'security', 'payments', 'schema-migration']) {
    for (const role of readOnly) {
      for (const id of [role, `llm-orchestrator:${role}`]) {
        const base = classify({ role: id }).pair;
        assert.equal(classify({ role: id, area }).pair, maxPair(base, 'S T3'), `${area} ${id}: no phase`);
        // E2: the advisor keeps its frontier seat whatever the phase pair (tests/advisor-seat.test.mjs); every other read-only role takes the phase pair.
        const phased = role === 'advisor' ? own('advisor') : 'S T2';
        assert.equal(classify({ task_type: 'BUG_FIX', phase: 'fix', role: id, area }).pair, maxPair(phased, 'S T3'), `${area} ${id}: fix`);
      }
    }
    for (const role of writers) {
      assert.equal(classify({ role, area }).pair, maxPair(own(role), 'X T3'), `${area} ${role}: a writer with no phase`);
      assert.equal(classify({ task_type: 'BUG_FIX', phase: 'fix', role, area }).pair, 'X T3', `${area} ${role}: fix`);
    }
    assert.equal(classify({ role: 'code-reviewer', area }).pair, 'X T4', `${area}: reviewers are unchanged`);
  }
  assert.equal(classify({ task_type: 'BUG_FIX', phase: 'fix', role: 'explore', area: 'refund' }).pair, 'X T3', 'a row without non_writing is unchanged');
});

test('read-only is a property of the seated roles, never of the phase name (no --role)', () => {
  // A collection phase that seats a role that writes (backend-fixer, test-engineer) takes the area's implementation floor.
  for (const area of ['payments', 'auth']) {
    for (const [task_type, phase] of [['INCIDENT', 'specialist_evidence'], ['DEPLOY', 'pre_checks'], ['DEPLOY', 'smoke']]) {
      const { pair } = classify({ task_type, phase, area });
      assert.equal(pair, maxPair(pair, 'X T3'), `${area} ${task_type}/${phase}: ${pair}`);
      assert.equal(pair, 'X T3', `${area} ${task_type}/${phase}`);
    }
    // Every seated role read-only: the lower, non-writing seat stays.
    for (const [task_type, phase] of [['INCIDENT', 'evidence'], ['BUG_FIX', 'reproduce'], ['INVESTIGATION', 'evidence_collection'], ['DEPLOY', 'soak'], ['OPS', 'pre_check']]) {
      assert.equal(classify({ task_type, phase, area }).pair, 'S T3', `${area} ${task_type}/${phase}`);
    }
  }
  // With --role, the role decides, as before.
  assert.equal(classify({ task_type: 'INCIDENT', phase: 'specialist_evidence', role: 'route-data-flow-tracer', area: 'payments' }).pair, 'S T3');
  assert.equal(classify({ task_type: 'DEPLOY', phase: 'smoke', role: 'test-engineer', area: 'payments' }).pair, 'X T3');
});
