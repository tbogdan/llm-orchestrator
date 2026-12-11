// The evidence lines of a dispatch brief name the cost of the seat; a seat on an estimated point (a labelled
// cross-version bridge estimate, see tests/estimated-points-routing.test.mjs) must say so there too, as the brief's own
// `dispatch:` line does (`~$X ... (estimated, not measured)`). A measured seat's line is unchanged.
import './state-preload.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';

import { evidenceLines } from '../lib/dispatch-evidence.mjs';

const BASE = { signature: 'FEATURE|implementation|MODERATE', tier: 'S', pair: 'S T2', thinking: 'T2' };
const costLines = (lines) => lines.filter((line) => /per task/.test(line));

test('a measured seat with no tier below keeps its evidence line byte for byte', () => {
  const lines = evidenceLines({ ...BASE, cost: 0.5, belowTier: null });
  assert.deepEqual(costLines(lines), ['evidence: about $0.50 per task on S T2; no cheaper tier exists']);
});

test('a measured seat priced against the tier below keeps its evidence line byte for byte', () => {
  const lines = evidenceLines({ ...BASE, cost: 0.5, belowTier: 'W', belowCost: 0.1 });
  assert.deepEqual(costLines(lines), ['evidence: $0.50 per task on S T2 vs $0.10 on W T2, the tier below: $0.40 more']);
});

test('an estimated seat says so in its evidence line: ~$ and estimated', () => {
  const [line, ...rest] = costLines(evidenceLines({ ...BASE, cost: 0.5, belowTier: null, costEstimated: true }));
  assert.equal(rest.length, 0);
  assert.match(line, /about ~\$0\.50 per task \(estimated\)/);
  assert.match(line, /on S T2/);
});

test('an estimated seat compared with the tier below is marked in that line too', () => {
  const [line] = costLines(evidenceLines({ ...BASE, cost: 0.5, belowTier: 'W', belowCost: 0.1, costEstimated: true }));
  assert.match(line, /~\$0\.50/);
  assert.match(line, /estimated/);
  assert.doesNotMatch(line, /~\$0\.10/, 'the tier below stays a measured figure');
});

test('an estimated figure for the tier below is marked, the measured seat is not', () => {
  const [line] = costLines(evidenceLines({ ...BASE, cost: 0.5, belowTier: 'W', belowCost: 0.1, belowCostEstimated: true }));
  assert.match(line, /\$0\.50 per task on S T2 vs ~\$0\.10 \(estimated\) on W T2/);
});
