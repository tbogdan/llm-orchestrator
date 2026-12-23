// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// Cache write tokens are recorded (with the 5 minute and 1 hour split when the transcript gives it) and priced at list
// price from the registry.
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { loadTopModels } from '../lib/router.mjs';
import { CACHE_WRITE_MULTIPLIERS, priceTokens, usageFromTranscript } from '../lib/usage.mjs';

const registry = loadTopModels();
const priced = registry.models.find((entry) => Number.isFinite(entry.price?.cache_write_multiplier_1h) && Number.isFinite(entry.price?.cache_read_usd_per_mtok));
const ID = priced.api_ids.claude ?? priced.api_ids.codex;

const line = (id, usage) => JSON.stringify({ type: 'assistant', message: { id, role: 'assistant', model: ID, usage } });
async function transcript(lines) {
  const path = join(await mkdtemp(join(tmpdir(), 'usage-write-')), 's.jsonl');
  await writeFile(path, `${lines.join('\n')}\n`);
  return path;
}

test('cache write tokens are recorded with their 5 minute and 1 hour split and priced', async () => {
  const path = await transcript([
    line('m1', { input_tokens: 1000, output_tokens: 500, cache_read_input_tokens: 2000, cache_creation_input_tokens: 700, cache_creation: { ephemeral_5m_input_tokens: 300, ephemeral_1h_input_tokens: 400 } }),
    line('m2', { input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: 100 }),
  ]);
  const got = (await usageFromTranscript(path))[ID];
  assert.equal(got.cache_write, 800);
  assert.equal(got.cache_write_5m, 300);
  assert.equal(got.cache_write_1h, 400);
  const price = priced.price;
  // The 100 tokens with no split are written at the 5 minute rate.
  const expected = (1000 * price.input_usd_per_mtok + 500 * price.output_usd_per_mtok + 2000 * price.cache_read_usd_per_mtok
    + price.input_usd_per_mtok * (400 * price.cache_write_multiplier + 400 * price.cache_write_multiplier_1h)) / 1e6;
  assert.ok(Math.abs(got.usd_list_price - expected) < 1e-9, `${got.usd_list_price} != ${expected}`);
});

test('a registry with no write price takes 1.25 and 2 times input; a count with no cache writes reads as before', () => {
  assert.deepEqual(CACHE_WRITE_MULTIPLIERS, { '5m': 1.25, '1h': 2 });
  const models = { models: [{ key: 'm', api_ids: {}, price: { input_usd_per_mtok: 2, output_usd_per_mtok: 10, cache_read_usd_per_mtok: 0.2, cache_write_multiplier: null } }] };
  assert.equal(priceTokens('m', { input: 0, output: 0, cache_read: 0, cache_write: 2e6, cache_write_5m: 1e6, cache_write_1h: 1e6 }, models), 2 * 1.25 + 2 * 2);
  // An old ledger line has no cache write field.
  assert.equal(priceTokens('m', { input: 1e6, output: 0, cache_read: 0 }, models), 2);
  assert.equal(priceTokens('m-20260101', { input: 1e6, output: 0, cache_read: 0 }, models), 2, 'a dated id is its model');
  assert.equal(priceTokens('unknown', { input: 1 }, models), null);
});

test('a model the registry does not price carries no figure', async () => {
  const path = await transcript([JSON.stringify({ type: 'assistant', message: { id: 'x', model: 'no-such-model', usage: { input_tokens: 5, output_tokens: 6, cache_read_input_tokens: 7 } } })]);
  assert.deepEqual(await usageFromTranscript(path), { 'no-such-model': { input: 5, output: 6, cache_read: 7, requests: 1, first_request_context: 12 } });
});

test('a run records its requests, those with one tool call and the size of the first request; the report shows them', async () => {
  const tool = (id) => ({ type: 'tool_use', id, name: 'Read', input: {} });
  const request = (id, at, usage, content) => JSON.stringify({ type: 'assistant', timestamp: at, message: { id, role: 'assistant', model: ID, usage, content } });
  const small = { input_tokens: 10, output_tokens: 1, cache_read_input_tokens: 90, cache_creation_input_tokens: 0 };
  const path = await transcript([
    request('before', '2026-12-03T09:00:00Z', { input_tokens: 5, output_tokens: 1, cache_creation_input_tokens: 995 }, [tool('t0')]),
    // One request written as two lines, one tool call each: two calls, not one.
    request('two', '2026-12-03T10:00:00Z', small, [tool('a')]),
    request('two', '2026-12-03T10:00:00Z', small, [tool('b')]),
    request('one', '2026-12-03T10:01:00Z', small, [{ type: 'text', text: 'x' }]),
    request('one', '2026-12-03T10:01:00Z', small, [tool('c')]),
  ]);
  const got = await usageFromTranscript(path, { since: Date.parse('2026-12-03T09:30:00Z') });
  assert.equal(got[ID].requests, 2);
  assert.equal(got[ID].single_tool_requests, 1);
  assert.equal(got[ID].first_request_context, 1000, 'the starting prefix is the transcript\'s first request, before the run too');
  const { renderReport } = await import('../bin/report.mjs');
  const text = renderReport([{ task_id: 't1', task_type: 'BUG_FIX', tokens: got }]);
  assert.match(text, /BUG_FIX {2}t1 {2}requests 2 {2}average context per request 100 {2}requests with a single tool call 1 {2}first request 1000/);
  assert.match(text, /at list price <?\$/);
  assert.doesNotMatch(renderReport([{ task_id: 't0', tokens: { [ID]: { input: 1, output: 1, cache_read: 1 } } }]), /Context per run|at list price/);
});

test('a missing cache read price takes a tenth of input', () => {
  const models = { models: [{ key: 'm', api_ids: {}, price: { input_usd_per_mtok: 2, output_usd_per_mtok: 10 } }] };
  assert.equal(priceTokens('m', { input: 0, output: 0, cache_read: 1e6 }, models), 0.2);
});
