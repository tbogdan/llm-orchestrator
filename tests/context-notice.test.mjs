// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// The main conversation's size, read from its transcript's end: advice at 200,000 tokens and at each further 200,000.
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { lastRequestTokens } from '../lib/context-size.mjs';
import { context, denied, gateBench } from './fixtures/gate-bench.mjs';

const row = (tokens, extra = {}) => `${JSON.stringify({ type: 'assistant', message: { usage: { input_tokens: 10, cache_read_input_tokens: tokens - 1010, cache_creation_input_tokens: 1000, output_tokens: 5 } }, ...extra })}\n`;

test('the last main request is what counts, a compaction after it and a subagent line do not', async (t) => {
  const s = await gateBench(t);
  const file = join(s.base, 'transcript.jsonl');
  const read = async (text) => { await writeFile(file, text); return lastRequestTokens(file); };
  assert.equal(await read(row(5000) + row(250_000) + '{"type":"user","message":{"content":"x"}}\n'), 250_000);
  assert.equal(await read(row(250_000) + row(9000, { isSidechain: true })), 250_000);
  assert.equal(await read(`${row(250_000)}{"type":"system","subtype":"compact_boundary"}\n`), null);
  assert.equal(await read(`${'x'.repeat(3_000_000)}\n${row(210_000)}`), 210_000);
  assert.equal(await read('not json\n'), null);
  assert.equal(await lastRequestTokens(join(s.base, 'absent')), null);
  assert.equal(await lastRequestTokens(undefined), null);
});

test('said once per run and again after a further 200,000, never to a subagent and never a refusal', async (t) => {
  const s = await gateBench(t);
  const transcript_path = join(s.base, 'transcript.jsonl');
  const read = (extra = {}) => s.tool('Read', { file_path: join(s.project, 'a.js') }, { transcript_path, ...extra });
  await s.prompt('look at the logs');
  await s.run('start --type INVESTIGATION --shards 1');
  await writeFile(transcript_path, row(200_000));
  assert.doesNotMatch(context(await read()), /tokens/);
  await writeFile(transcript_path, row(231_000));
  assert.doesNotMatch(context(await read({ agent_id: 'a1', agent_type: 'explore' })), /tokens/);
  const said = await read();
  assert.match(context(said), /231K tokens[\s\S]*memory[\s\S]*compact/);
  assert.equal(denied(said), null);
  assert.doesNotMatch(context(await read()), /tokens/);
  await writeFile(transcript_path, row(399_000));
  assert.doesNotMatch(context(await read()), /tokens/);
  await writeFile(transcript_path, row(431_000));
  assert.match(context(await read()), /431K tokens/);
  assert.doesNotMatch(context(await read()), /tokens/);
});
