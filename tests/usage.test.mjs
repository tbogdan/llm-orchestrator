// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// Token usage per model, read from a Claude Code transcript (JSONL) at run close and in `report`.
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { priceTokens, usageFromTranscript } from '../lib/usage.mjs';

/** The counts with the list price the record carries for a model the registry prices. */
const priced = (model, counts) => ({ ...counts, usd_list_price: Number(priceTokens(model, counts).toFixed(6)) });

/** A model's token counts without the request statistics (tests/usage-cache-write.test.mjs holds those). */
const bare = ({ requests, single_tool_requests, first_request_context, ...counts }) => counts;
const assistant = (id, model, usage, extra = {}) => ({
  type: 'assistant', uuid: `u-${id}`, timestamp: '2026-12-03T10:00:00Z',
  message: { id, role: 'assistant', model, content: [{ type: 'text', text: 'x' }], usage, ...extra },
});
const use = (input, output, cacheRead, cacheCreation = 0) => ({
  input_tokens: input, output_tokens: output, cache_read_input_tokens: cacheRead, cache_creation_input_tokens: cacheCreation,
});

/** A transcript the way Claude Code writes it: user lines, assistant lines per model, a subagent's sidechain lines, noise. */
const FIXTURE = [
  { type: 'user', message: { role: 'user', content: 'fix the total' } },
  assistant('m1', 'claude-opus-4-7', use(100, 20, 1000, 500)),
  assistant('m2', 'claude-opus-4-7', use(50, 10, 2000)),
  assistant('m3', 'claude-sonnet-5-5', use(30, 40, 300), { stop_reason: 'end_turn' }),
  { ...assistant('m4', 'claude-haiku-4-5', use(5, 6, 7)), isSidechain: true },
  { type: 'summary', summary: 'x' },
  { type: 'assistant', message: { id: 'm5', role: 'assistant', model: '<synthetic>', usage: use(0, 0, 0) } },
];

async function transcript(t, lines, { raw = null } = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'usage-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const path = join(directory, 't.jsonl');
  await writeFile(path, raw ?? `${lines.map((line) => JSON.stringify(line)).join('\n')}\n`);
  return path;
}

test('usageFromTranscript sums usage per model from a fixture transcript', async (t) => {
  const got = await usageFromTranscript(await transcript(t, FIXTURE));
  assert.deepEqual(bare(got['claude-opus-4-7']), { input: 150, output: 30, cache_read: 3000, cache_write: 500 });
  assert.deepEqual(bare(got['claude-sonnet-5-5']), priced('claude-sonnet-5-5', { input: 30, output: 40, cache_read: 300 }));
});

test('a subagent line in the transcript counts under its own model', async (t) => {
  const got = await usageFromTranscript(await transcript(t, FIXTURE));
  assert.deepEqual(bare(got['claude-haiku-4-5']), priced('claude-haiku-4-5', { input: 5, output: 6, cache_read: 7 }));
});

test('a synthetic model and lines without usage add nothing', async (t) => {
  const got = await usageFromTranscript(await transcript(t, FIXTURE));
  assert.deepEqual(Object.keys(got).sort(), ['claude-haiku-4-5', 'claude-opus-4-7', 'claude-sonnet-5-5']);
});

test('a message written twice by streaming counts once', async (t) => {
  const twice = [assistant('m1', 'claude-opus-4-7', use(100, 20, 1000)), assistant('m1', 'claude-opus-4-7', use(100, 20, 1000))];
  const got = await usageFromTranscript(await transcript(t, twice));
  assert.deepEqual(bare(got['claude-opus-4-7']), { input: 100, output: 20, cache_read: 1000 });
});

test('a damaged line is skipped and the rest still counts', async (t) => {
  const raw = `${JSON.stringify(assistant('m1', 'claude-opus-4-7', use(1, 2, 3)))}\n{not json\n${JSON.stringify(assistant('m2', 'claude-opus-4-7', use(10, 20, 30)))}\n`;
  const got = await usageFromTranscript(await transcript(t, null, { raw }));
  assert.deepEqual(bare(got['claude-opus-4-7']), { input: 11, output: 22, cache_read: 33 });
});

test('a transcript with no usage gives null', async (t) => {
  assert.equal(await usageFromTranscript(await transcript(t, [{ type: 'user', message: { role: 'user', content: 'hi' } }])), null);
});

test('a missing, unreadable or empty transcript gives null and never throws', async (t) => {
  assert.equal(await usageFromTranscript(join(tmpdir(), 'usage-does-not-exist', 't.jsonl')), null);
  assert.equal(await usageFromTranscript(tmpdir()), null, 'a directory');
  assert.equal(await usageFromTranscript(await transcript(t, null, { raw: '' })), null);
  assert.equal(await usageFromTranscript(undefined), null);
});

test('the result holds token counts only: no text from the transcript', async (t) => {
  const got = await usageFromTranscript(await transcript(t, FIXTURE));
  const text = JSON.stringify(got);
  assert.ok(!text.includes('fix the total'));
  const kinds = ['cache_read', 'cache_write', 'first_request_context', 'input', 'output', 'requests', 'single_tool_requests', 'usd_list_price'];
  for (const counts of Object.values(got)) assert.ok(Object.entries(counts).every(([key, value]) => kinds.includes(key) && typeof value === 'number'), JSON.stringify(counts));
});
