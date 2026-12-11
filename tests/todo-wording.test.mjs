// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
/**
 * Work items exist: after a review APPROVE, nits go on the todo list (`todo add --kind finding ...`), not "to the
 * next run". The deviate line of a building dispatch and the dispatch policy must say so.
 */
import './state-preload.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

import { evidenceLines } from '../lib/dispatch-evidence.mjs';

const OLD_WORDING = /nits?\)?\s+(?:after an APPROVE\s+)?go\s+to\s+the\s+next\s+run|go\s+to\s+the\s+next\s+run\s+as\s+follow-ups|the next run\.\s+After a BLOCK/i;

test('the deviate line after an APPROVE sends nits to the todo list, not to the next run', () => {
  const lines = evidenceLines({ signature: 'impl|moderate', tier: 'T3', pair: 'model T3', thinking: 'medium', approved: true, building: true });
  const deviate = lines.at(-1);
  assert.match(deviate, /^to deviate: this run has an APPROVE/);
  assert.doesNotMatch(deviate, /nits go to the next run/);
  assert.match(deviate, /todo list/i);
});

test('policies/dispatch.md sends nits after an APPROVE to the todo list, not to the next run', () => {
  const policy = readFileSync(fileURLToPath(new URL('../policies/dispatch.md', import.meta.url)), 'utf8');
  assert.doesNotMatch(policy, OLD_WORDING);
  // "todo list" already appears in an unrelated table row: it must be tied to the nits after an APPROVE.
  assert.match(policy, /nits[^\n]*todo list|todo list[^\n]*nits/i);
  assert.match(policy.slice(policy.indexOf('**The reviewer')), /nits[\s\S]{0,120}todo list/i);
});
