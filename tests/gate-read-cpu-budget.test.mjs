// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// The reading budget is work (CPU time), so a machine busy with something else does not turn a call into an unread one.
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';

import { readWithin } from '../lib/flow-gate.mjs';

const cell = new Int32Array(new SharedArrayBuffer(4));
/** Wall-clock time with no work in it: what a reading sees while other processes hold the CPU. */
const starved = (ms) => Atomics.wait(cell, 0, 0, ms);

test('a reading that waits for the CPU past its budget is still read', () => {
  assert.equal(readWithin(() => { starved(400); return 'read'; }, 100), 'read');
});

test('a reading that works past its budget is stopped near it, and one that never gets the CPU is stopped by the clock', () => {
  let from = performance.now();
  assert.throws(() => readWithin(() => { for (;;) { /* spins */ } }, 100), /timed out/);
  assert.ok(performance.now() - from < 3500, 'inside the wall-clock backstop');
  from = performance.now();
  assert.throws(() => readWithin(() => starved(60_000), 100), /timed out/);
  assert.ok(performance.now() - from < 5000, 'inside the hook timeout');
});
