// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
/**
 * A review with any finding, nits included, is a BLOCK whose findings the next round of this run fixes: nothing goes "to the
 * next run" and nothing waits on the todo list for a later round. The deviate line of a building dispatch after an APPROVE
 * (a review that found nothing) and the dispatch policy must say so.
 */
import './state-preload.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

import { evidenceLines } from '../lib/dispatch-evidence.mjs';

const OLD_WORDING = /nits?\)?\s+(?:after an APPROVE\s+)?go\s+to\s+the\s+next\s+run|go\s+to\s+the\s+next\s+run\s+as\s+follow-ups|the next run\.\s+After a BLOCK/i;

test('the deviate line after an APPROVE says the APPROVE found nothing and a defect seen since is fixed in this run with --reopen, not in the next run', () => {
  const lines = evidenceLines({ signature: 'impl|moderate', tier: 'T3', pair: 'model T3', thinking: 'medium', approved: true, building: true });
  const deviate = lines.at(-1);
  assert.match(deviate, /^to deviate: this run has an APPROVE \(a review that found nothing\)/);
  assert.match(deviate, /fixed in this run with --reopen/);
  assert.doesNotMatch(deviate, /nits go to the next run|todo list/);
});

test('policies/dispatch.md makes any finding, nits included, a BLOCK fixed in this run, never sent to the next run or a later round', () => {
  const policy = readFileSync(fileURLToPath(new URL('../policies/dispatch.md', import.meta.url)), 'utf8');
  assert.doesNotMatch(policy, OLD_WORDING);
  assert.doesNotMatch(policy, /nits after an APPROVE go on the todo list|minor findings \(nits\) go on the todo list/i);
  assert.match(policy, /\*\*Review findings\.\*\*[^\n]*a minor one or a nit included, is a BLOCK/);
  assert.match(policy, /No finding goes to a later round; every finding is settled in this run: when the delta check stands in for the new review, each goes on the work list/);
  assert.match(policy.slice(policy.indexOf('**The reviewer')), /APPROVE means the review found nothing/);
});

// Each settling command is told, word for word, why a review finding is not settled within the wait of its add.
test('a review finding settled within the wait is refused with the text of its command', async (t) => {
  const { mkdtempSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { addItem, doneItem, dropItem, handoffItem, REVIEW_DROP_WAIT_MS } = await import('../lib/todo.mjs');
  const project = mkdtempSync(join(tmpdir(), 'todo-wait-'));
  t.after(() => rmSync(project, { recursive: true, force: true }));
  const wait = `${REVIEW_DROP_WAIT_MS / 1000}s`;
  const texts = {
    done: `a finding is done once its fix and the check that proved it ran, not marked done as it is added (todo done of a review finding waits ${wait}; fix it, run the check, then mark it done)`,
    drop: `a finding is fixed or shown not to be a defect by a later check, not dropped as it is added (todo drop of a review finding waits ${wait}; fix it, or check it and drop it then)`,
    handoff: `a finding is fixed, or handed off to the user once a check showed only the user can act on it, not handed off as it is added (todo handoff of a review finding waits ${wait}; fix it, or check it and hand it off then)`,
  };
  const settle = {
    done: (id, now) => doneItem(project, id, { evidence: 'npm test exit 0', now }),
    drop: (id, now) => dropItem(project, id, { reason: 'no defect', now }),
    handoff: (id, now) => handoffItem(project, id, { reason: 'the user must act', owner: 'user', now }),
  };
  for (const [verb, text] of Object.entries(texts)) {
    const item = await addItem(project, { kind: 'finding', source: 'review', title: `a ${verb} finding` });
    const now = Date.parse(item.created_at) + 1000;
    await assert.rejects(settle[verb](item.id, now), (error) => {
      assert.equal(error.message, `${item.id} was added by a review 1s ago: ${text}`);
      return true;
    }, verb);
  }
});
