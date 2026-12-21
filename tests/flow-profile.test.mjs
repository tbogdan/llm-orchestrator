// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// A flow estimate prices each phase with the role the phase seats when no `--role` is given (its first seated role), so the
// cost profile applies as it does in a real dispatch of that role: `route --flow --profile quality` shows a higher total
// than balanced, and economy never shows more. Floors still beat the profile, and a phase that names a read-only role keeps
// its pair by design. The default (balanced, or no profile) stays exactly as it was: no flow total or example changes.
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';

import { estimateFlow, loadMatrix } from '../lib/router.mjs';

const { task_flows: FLOWS, fan_out_minimum: LEVELS } = loadMatrix();
const pairsOf = (flow) => Object.fromEntries(flow.phases.map((phase) => [phase.phase, `${phase.model ?? ''} ${phase.tier}${phase.thinking_level}`]));
const flowAt = (task, complexity, area, profile) => estimateFlow(task, complexity, null, { harness: 'claude', ...(area ? { area } : {}), ...(profile ? { profile } : {}) });

test('precondition: FEATURE COMPLEX with no area seats a writing role, so the profile has something to shape', () => {
  const flow = FLOWS.FEATURE.phases.find((phase) => phase.phase === 'implementation');
  assert.ok(flow.roles.some((role) => /backend-fixer|frontend-fixer|frontend-specialist/.test(role)), 'the registry no longer seats a writer here');
});

test('quality shows a higher total than balanced on FEATURE COMPLEX with no area', () => {
  const balanced = flowAt('FEATURE', 'COMPLEX', null, 'balanced');
  const quality = flowAt('FEATURE', 'COMPLEX', null, 'quality');
  assert.ok(quality.est_total_usd > balanced.est_total_usd, `quality ${quality.est_total_usd} is not above balanced ${balanced.est_total_usd}`);
});

test('economy never shows a higher total than balanced, on the same flows', () => {
  for (const [task, complexity, area] of [['FEATURE', 'COMPLEX', null], ['FEATURE', 'MODERATE', null], ['BUG_FIX', 'MODERATE', 'security'], ['BUG_FIX', 'MODERATE', null]]) {
    const balanced = flowAt(task, complexity, area, 'balanced');
    const economy = flowAt(task, complexity, area, 'economy');
    assert.ok(economy.est_total_usd <= balanced.est_total_usd, `${task} ${complexity} ${area ?? 'no area'}: economy ${economy.est_total_usd} > balanced ${balanced.est_total_usd}`);
  }
});

test('a phase that names a read-only role keeps its pair under every profile', () => {
  const balanced = pairsOf(flowAt('BUG_FIX', 'MODERATE', null, 'balanced'));
  for (const profile of ['economy', 'quality']) {
    assert.equal(pairsOf(flowAt('BUG_FIX', 'MODERATE', null, profile)).reproduce, balanced.reproduce, `${profile}: reproduce (route-data-flow-tracer, read-only) moved`);
  }
});

test('a floor beats the profile: the security fix seat keeps its floor under economy', () => {
  const balanced = pairsOf(flowAt('BUG_FIX', 'MODERATE', 'security', 'balanced'));
  const economy = pairsOf(flowAt('BUG_FIX', 'MODERATE', 'security', 'economy'));
  assert.equal(economy.fix, balanced.fix, 'a writing seat under a risk floor is not lowered by economy');
});

test('balanced, and the absence of a profile, price every flow and complexity exactly as before', () => {
  for (const task of Object.keys(FLOWS)) {
    for (const complexity of Object.keys(LEVELS)) {
      const none = JSON.stringify(estimateFlow(task, complexity, null, { harness: 'claude' }));
      const balanced = JSON.stringify(estimateFlow(task, complexity, null, { harness: 'claude', profile: 'balanced' }));
      assert.equal(balanced, none, `${task} ${complexity}: balanced differs from the default profile`);
    }
  }
});
