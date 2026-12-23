// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// A turn the user interrupted sends no Stop: its prompts stay in the request, set apart from the newest one.
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { childEnv } from '../lib/flow-gate.mjs';
import { context, denied, gateBench } from './fixtures/gate-bench.mjs';
import { joinRequests, REQUEST_CAP } from '../lib/request-file.mjs';

const said = (type, text) => JSON.stringify({ type, message: { role: type, content: [{ type: 'text', text }] } });

test('the prompts of an interrupted turn are labelled as earlier, and the newest is named', async (t) => {
  const s = await gateBench(t);
  const transcript_path = join(s.base, 'transcript.jsonl');
  await s.prompt('fix the parser of the config loader', { transcript_path });
  await writeFile(transcript_path, [said('user', 'fix the parser of the config loader'), said('assistant', 'Reading.'), said('user', '[Request interrupted by user for tool use]')].join('\n'));
  await s.prompt('write the release notes instead', { transcript_path });
  await s.run('start --type BUG_FIX --shards 1');
  assert.match(await s.request(), /^\[Earlier: [^\]]+\]\n\nfix the parser of the config loader\n\n---\n\n\[Newest request\]\n\nwrite the release notes instead$/);
  await writeFile(transcript_path, said('user', 'write the release notes instead'));
  await s.prompt('and keep them short', { transcript_path });
  assert.match(await s.request(), /\[Newest request\]\n\nwrite the release notes instead\n\n---\n\nand keep them short$/);
  await s.run('close').catch(() => {});
});

test('a message sent while a turn runs is no interrupt, and the newest survives the cap', async (t) => {
  const s = await gateBench(t);
  const transcript_path = join(s.base, 'transcript.jsonl');
  await writeFile(transcript_path, said('user', 'fix the parser of the config loader'));
  await s.prompt('fix the parser of the config loader', { transcript_path });
  await s.prompt('and add a test', { transcript_path });
  await s.run('start --type BUG_FIX --shards 1');
  assert.equal(await s.request(), 'fix the parser of the config loader\n\n---\n\nand add a test');
  const long = joinRequests(['x'.repeat(REQUEST_CAP), 'the newest'], 1);
  assert.ok(long.length <= REQUEST_CAP && long.endsWith('the newest'));
});

test('a session the package starts hears no opt-out notice; a user session with the variable set does', async (t) => {
  const s = await gateBench(t);
  assert.equal(await s.send('SessionStart', { source: 'startup' }, { env: childEnv(s.env) }), null);
  assert.match(context(await s.send('SessionStart', { source: 'startup' }, { env: { ...s.env, LLM_ORCHESTRATOR_OFF: '1' } })), /LLM_ORCHESTRATOR_OFF/);
});

test('the package marker switches no check off: with it alone the gate is engaged and still refuses', async (t) => {
  const { LLM_ORCHESTRATOR_OFF: off, ...marked } = childEnv({});
  assert.equal(off, '1');
  assert.equal(Object.keys(marked).length, 1);
  const s = await gateBench(t);
  const answer = await s.send('PreToolUse', { tool_name: 'Write', tool_input: { file_path: join(s.project, '.orchestrator-off'), content: '' } }, { env: { ...s.env, ...marked } });
  assert.ok(denied(answer), JSON.stringify(answer));
});
