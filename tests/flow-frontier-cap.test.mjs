// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// The frontier cap (registries/learning.json budget) limits the dispatches on tier F to frontier_share_max of the window,
// by the one rule frontierRoomFor. An equal-score swap onto tier F is a paid frontier dispatch and counts against that cap,
// so a flow of N dispatches shows at most the swaps the rule admits dispatch by dispatch; the rest keep the seat they map to.
// The advisor is uncapped and is never a swap.
// estimateFlow runs with no run state here (no `frontier` option, no ledger): the flow's own dispatches are the window.
// Each test names the flow it prices; the precondition fixes that the flow really has swaps to cap.
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';

import { estimateFlow, frontierRoomFor, loadTopModels } from '../lib/router.mjs';
import { variantRegistry } from './cost-registry-fixture.mjs';
import { FRONTIER_SWAP_REGISTRY } from './dispatch-fixture.mjs';

// The live registry has no swap onto tier F since Opus 5.6 undercuts every Fable 5.2 point; the flows below are priced on the
// registry of FRONTIER_SWAP_REGISTRY, where Fable 5.2 `xhigh` is 62 @ $2.00 and replaces Opus 5.6 `xhigh` (62 @ $3.48).
const topModels = variantRegistry(FRONTIER_SWAP_REGISTRY);

const FRONTIER_MODELS = new Set(loadTopModels().models.filter((entry) => entry.tier === 'F').map((entry) => entry.key));
/** Phases whose seat is an equal-score swap onto a tier F model (the picked model, not the mapped pair). */
const swappedPhases = (flow) => flow.phases.filter((phase) => phase.swapped_from && FRONTIER_MODELS.has(phase.model));
/** Paid tier F swaps of the flow: one per swapped dispatch. */
const paidSwaps = (flow) => swappedPhases(flow).reduce((count, phase) => count + phase.dispatches, 0);
/**
 * The most paid swaps a flow of its size may show under the cap: the one rule (frontierRoomFor) applied to each dispatch in
 * turn, the window being the dispatches before it, each one a swap if the cap has room for it.
 */
const allowedSwaps = (flow) => {
  let count = 0;
  for (let total = 0; total < flow.dispatches; total += 1) if (frontierRoomFor(count, total)) count += 1;
  return count;
};

const FEATURE_COMPLEX_PAYMENTS = { area: 'payments', harness: 'claude', topModels };
const BUG_FIX_SECURITY = { role: 'llm-orchestrator:code-reviewer', area: 'security', harness: 'claude', topModels };

test('precondition: the FEATURE COMPLEX payments flow has equal-score swaps onto tier F to cap', () => {
  const flow = estimateFlow('FEATURE', 'COMPLEX', null, FEATURE_COMPLEX_PAYMENTS);
  assert.ok(paidSwaps(flow) > 0, 'the registry no longer swaps any seat of this flow onto tier F; pick another flow for these tests');
});

test('a FEATURE COMPLEX payments flow shows at most the swaps the cap admits (frontierRoomFor) paid Fable swaps', () => {
  const flow = estimateFlow('FEATURE', 'COMPLEX', null, FEATURE_COMPLEX_PAYMENTS);
  assert.equal(flow.dispatches, 12, 'setup: the flow size the cap arithmetic assumes');
  assert.ok(
    paidSwaps(flow) <= allowedSwaps(flow),
    `paid Fable swaps ${paidSwaps(flow)} > allowed ${allowedSwaps(flow)} for ${flow.dispatches} dispatches (phases: ${swappedPhases(flow).map((phase) => phase.phase).join(', ')})`,
  );
});

test('a BUG_FIX security flow shows at most the swaps the cap admits (frontierRoomFor) paid Fable swaps', () => {
  const flow = estimateFlow('BUG_FIX', 'MODERATE', null, BUG_FIX_SECURITY);
  assert.equal(flow.dispatches, 6, 'setup: the flow size the cap arithmetic assumes');
  assert.ok(
    paidSwaps(flow) <= allowedSwaps(flow),
    `paid Fable swaps ${paidSwaps(flow)} > allowed ${allowedSwaps(flow)} for ${flow.dispatches} dispatches (phases: ${swappedPhases(flow).map((phase) => phase.phase).join(', ')})`,
  );
});
