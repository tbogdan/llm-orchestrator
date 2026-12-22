// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// t458 (m4): the writer-ledger path of `dispatch --phase review` had no integration test. The run's dispatch ledger holds the
// writer's dispatch (a writing phase); the dry-run review seat must be a different model, and the brief must say so.
import './state-preload.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';

import { noteDecision } from '../lib/decisions.mjs';
import { fixture } from './dispatch-fixture.mjs';

const WRITER = 'claude-sonnet-5-6';

test('t458: a review seat reads the writer from the run ledger, is a different model, and the brief names the independence', async (t) => {
  const f = await fixture(t, { request: 'review the feature' });
  const started = f.run('llm-orchestrator.mjs', ['run', 'start', '--type', 'FEATURE', '--shards', '1', '--project', f.project]);
  assert.equal(started.status, 0, started.stderr + started.stdout);
  // The writer's dispatch, as the real dispatch records it in the open run (no real dispatch runs here).
  assert.equal(await noteDecision(f.project, { kind: 'dispatch', phase: 'implementation', task_type: 'FEATURE', model: WRITER, effort: 'medium', tier: 'S' },
    { env: { LLM_ORCHESTRATOR_SESSION: f.session } }), true);

  const result = f.dispatch(['--task-type', 'FEATURE', '--phase', 'review', '--role', 'code-reviewer', '--area', 'none', '--complexity', 'MODERATE'], { json: true });
  assert.equal(result.status, 0, result.stderr);
  const brief = JSON.parse(result.stdout);
  // The reviewer is never the writer's model at the writer's effort or lower: another model, or the writer's model at a
  // strictly higher thinking level (status `effort`).
  const sameModel = brief.dispatch.model === WRITER;
  if (sameModel) assert.notEqual(brief.dispatch.effort, 'medium', 'the writer\'s model reviews only at a higher effort than the writer\'s');
  const why = brief.dispatch.why.join('\n');
  if (sameModel) {
    assert.match(why, new RegExp(`review independence rests on a higher thinking level of the same model: ${WRITER} ${brief.dispatch.effort} against the writer's ${WRITER} medium`), why);
  } else {
    assert.equal(brief.dispatch.independent_review, false, 'the seat is an equal-score independence pick, not a floor');
    assert.match(why, new RegExp(`review independence: ${brief.dispatch.model} ${brief.dispatch.effort} is not the writer's model ${WRITER}`), why);
    assert.match(why, /equal-score: claude-opus-5-6 low .* replaces/, 'the swap is named with its cost');
  }
});
