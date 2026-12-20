// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// v5.1 refresh (2026-12-20), two ranking rules the registry shape needs:
//   1. a deprecated model is a fallback: it ranks behind every current model on a non-critical seat, and on a critical seat
//      behind every measured current model (an unmeasured current model never takes the seat while a measured fallback exists);
//   2. a point whose $/task is carried from the v5.0.2 effort curve (`usd_estimated`) is never a dominating config: it is a
//      labelled estimate of the cost, not a published figure.
import './state-preload.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';

import { loadTopModels, rankModels } from '../lib/router.mjs';

const clone = (mutate) => { const top = structuredClone(loadTopModels()); mutate(top); return top; };
const admitted = (rows) => rows.filter((row) => !row.excluded_reason);

test('a deprecated model ranks behind every current model, whatever its estimated cost', () => {
  const deprecated = new Set(loadTopModels().models.filter((model) => model.lifecycle?.status === 'deprecated').map((model) => model.key));
  assert.ok(deprecated.size > 0, 'setup: the registry holds deprecated fallbacks');
  for (const pair of ['W T2', 'S T2', 'S T3', 'X T3', 'F T3']) {
    for (const provider of ['openai', 'anthropic']) {
      const rows = admitted(rankModels({ pair, provider }));
      const firstDeprecated = rows.findIndex((row) => deprecated.has(row.model));
      if (firstDeprecated === -1) continue;
      assert.ok(rows.slice(firstDeprecated).every((row) => deprecated.has(row.model)), `${provider} ${pair}: a current model ranks behind a fallback`);
    }
  }
  // The stale estimated GPT-6 Sol `low` ($0.1865) is cheaper than GPT-6.1 Terra `medium` ($0.1897) and must not take S T2.
  assert.equal(admitted(rankModels({ pair: 'S T2', provider: 'openai' }))[0].model, 'gpt-6-1-terra');
});

test('an inventory that exposes only a deprecated model still seats it', () => {
  const inventory = { models: [{ id: 'gpt-6-sol', efforts: ['high'], availability: 'exposed' }] };
  assert.equal(admitted(rankModels({ pair: 'X T3', provider: 'openai', inventory }))[0].model, 'gpt-6-sol');
});

test('on a critical seat a measured deprecated fallback outranks an unmeasured current successor', () => {
  const topModels = clone((top) => {
    const astra = top.models.find((model) => model.key === 'gpt-6-3-astra');
    astra.measured = {};
    astra.thinking.unmeasured_levels = [...astra.thinking.levels];
    astra.indices = { thinking_cost_index: {}, marginal_thinking: {} };
  });
  assert.equal(admitted(rankModels({ pair: 'F T3', provider: 'openai', reviewSeat: true, topModels }))[0].model, 'gpt-6-2-astra');
  assert.equal(admitted(rankModels({ pair: 'F T3', provider: 'openai', topModels }))[0].model, 'gpt-6-3-astra', 'off a critical seat the successor still leads');
});

test('a carried $/task (usd_estimated) never dominates another row; a published one does', () => {
  const dominatedBy = (flag) => {
    const topModels = clone((top) => {
      const rival = top.models.find((model) => model.key === 'gpt-6-1-terra');
      rival.measured.high = { score: 60, usd_per_task: 0.0001, ...(flag ? { usd_estimated: true, usd_method: 'test' } : {}) };
    });
    return admitted(rankModels({ pair: 'W T2', provider: 'openai', topModels })).find((row) => row.model === 'gpt-6-luna' && row.effort === 'medium')?.dominated;
  };
  assert.equal(dominatedBy(false), true, 'a published point that is cheaper and scores at least as much dominates');
  assert.equal(dominatedBy(true), false, 'a carried $/task is not a dominating config');
});
