// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// t437: a close refused for the strategy card AND open work items says in its tail that the items must be done too, not only
// the card: the tail names every item the close still misses. A card alone keeps its old tail.
import './state-preload.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';

import { denialFor } from '../lib/flow-gate.mjs';

const items = [{ id: 't901', title: 'Fix the parser', status: 'open' }, { id: 't902', title: 'Add the test', status: 'open' }];

test('t437: card and open items together: the tail names the work items as well as the card', () => {
  const text = denialFor('cli', 'close_incomplete', { missing: [], capture: true, review: null, todo: items, todoSession: 's1', replacing: false, type: 'BUG_FIX' });
  const tail = text.trimEnd().split('\n').at(-1);
  assert.match(tail, /the card is added or the user waived it, and every open work item is done, dropped or handed off to the user/, tail);
  assert.match(text, /Open work items \(2\): /);
});

test('t437: the card alone keeps its tail (no work-item clause)', () => {
  const text = denialFor('cli', 'close_incomplete', { missing: [], capture: true, review: null, todo: [], replacing: false, type: 'BUG_FIX' });
  const tail = text.trimEnd().split('\n').at(-1);
  assert.match(tail, /is refused until the card is added or the user waived it\./, tail);
  assert.ok(!/work item/.test(tail), tail);
});
