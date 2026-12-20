// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// t434: a subagent that writes or reviews a code run is told to read its own session's request file. When this session has
// none, dispatch names no other session's file: another session's notes are not the user's request for this task.
import './state-preload.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';

import { fixture } from './dispatch-fixture.mjs';
import { requestPath, writeRequest } from '../lib/request-file.mjs';

const ARGS = ['--task-type', 'FEATURE', '--phase', 'implementation', '--role', 'backend-fixer', '--area', 'none'];

test('t434: a dispatch names this session\'s own request file', async (t) => {
  const f = await fixture(t, { request: 'build the feature A', session: 's1' });
  const result = f.dispatch(ARGS, { json: true });
  assert.equal(result.status, 0, result.stderr);
  const next = JSON.parse(result.stdout).next.join('\n');
  assert.ok(next.includes(requestPath(f.project, 's1')), next);
});

test('t434: with no request file of this session, another session\'s file is not named', async (t) => {
  const f = await fixture(t, { request: null, session: 'mine' });
  await writeRequest(f.project, 'other-session', ['unrelated notes from another task']);
  const result = f.dispatch(ARGS, { json: true });
  assert.equal(result.status, 0, result.stderr);
  const next = JSON.parse(result.stdout).next.join('\n');
  assert.ok(!next.includes(requestPath(f.project, 'other-session')), `another session's file is named: ${next}`);
  assert.ok(!next.includes('unrelated notes'), next);
  assert.match(next, /no request file of this session is here/);
});
