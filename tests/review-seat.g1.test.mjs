// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// Review-seat group G1 pins: the W-tier refusal says what the rule says (a W model is barred in a strict-risk area for any
// non-critical seat, not only for writing seats); the one "within 1%" boundary rule; the review-independence none line on
// the paths that keep a seat without a judgment (the rule off, an unmeasured mapped seat) when the writer is the seat's model.
import './state-preload.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

import { atMostSame, equalScoreDecision, loadMatrix, sameCost, SAME_PRICE_SHARE } from '../lib/router.mjs';
import { model, registry } from './review-seat-fixtures.mjs';

const STRICT_AREA = Object.entries(loadMatrix().risk_floors).find(([, floor]) => floor?.independent_review === true)?.[0];
const NONE_LINE = 'review independence: none within the ceiling';

// A mapped X seat (40 @ $2.00) and a cheaper W model that clears it (41 @ $0.10).
const pool = registry([
  model({ key: 'mapped-x', tier: 'X', measured: { medium: [40, 2] } }),
  model({ key: 'cheap-w', tier: 'W', measured: { medium: [41, 0.1] } }),
]);
const mappedX = { model: 'mapped-x', effort: 'medium', score: 40, est_usd_per_task: 2, api_id: 'mapped-x' };

test('G1 t484/t492: a W model in a strict-risk area is barred for a non-critical, non-writing seat too (the area alone bars it)', () => {
  assert.ok(STRICT_AREA, 'the matrix has a strict-risk area');
  // An explore seat is bounded, not critical, and not a writing seat: the W row is barred by the area alone.
  const decision = equalScoreDecision(mappedX, { pair: 'X T2', topModels: pool, harness: 'claude', complexity: 'MODERATE', phase: 'explore', area: STRICT_AREA });
  assert.equal(decision.outcome, 'none', 'the W row is not taken in the strict area');
  // The note says what the rule does (policies/routing.md "W tier"): no W model takes a higher seat in the area, on any seat kind.
  assert.match(decision.reason, new RegExp(`a W-tier model takes no higher seat in a strict-risk area \\(${STRICT_AREA}\\)`), decision.reason);
  assert.doesNotMatch(decision.reason, /only on a writing seat/, decision.reason);
  // Control: outside the strict areas the same W row is taken on the same seat.
  assert.equal(equalScoreDecision(mappedX, { pair: 'X T2', topModels: pool, harness: 'claude', complexity: 'MODERATE', phase: 'explore' }).outcome, 'swap');
});

test('G1 t483: the one "within 1%" rule: atMostSame is the one-sided reading of sameCost on every boundary point', () => {
  for (const base of [0.4, 1.2, 2.1]) {
    for (const step of [-0.02, -0.01, -0.005, 0, 0.005, 0.01, 0.0101, 0.02]) {
      const x = base * (1 + step);
      assert.equal(atMostSame(x, base), x <= base || sameCost(x, base), `x=${x} base=${base}`);
      assert.equal(sameCost(x, base), Math.abs(x - base) <= base * SAME_PRICE_SHARE, `sameCost x=${x} base=${base}`);
    }
  }
});

test('G1 t485: the none line is said on the paths that keep the seat without a judgment, when the writer is the seat\'s model', () => {
  const ctx = { reviewSeat: true, writerKey: 'mapped-x', writerEffort: 'medium', writerMechanical: false, harness: 'claude' };
  const common = { pair: 'X T3', topModels: pool, harness: 'claude', complexity: 'MODERATE', phase: 'review', ctx };
  const off = equalScoreDecision(mappedX, { ...common, margin: 'off' });
  assert.equal(off.outcome, 'off');
  assert.equal(off.independence, 'none');
  assert.match(off.reason, new RegExp(NONE_LINE));
  const unmeasured = equalScoreDecision({ ...mappedX, score: null }, { ...common });
  assert.equal(unmeasured.outcome, 'unmeasured');
  assert.equal(unmeasured.independence, 'none');
  assert.match(unmeasured.reason, new RegExp(NONE_LINE));
  // Control: the same seat with another writer says nothing about the writer's model.
  const other = equalScoreDecision({ ...mappedX, score: null }, { ...common, ctx: { ...ctx, writerKey: 'cheap-w' } });
  assert.doesNotMatch(other.reason, /independence: none/);
});

test('G1 t483: the residual-limit line names the writer by the id its seat runs (the API id), not the registry key', () => {
  // gpt-6-2-sol is the registry key of a model whose id is gpt-6.2-sol: the seat is the writer's own model, so the line says so.
  const dir = mkdtempSync(join(tmpdir(), 'g1-residual-'));
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('LLM_ORCHESTRATOR_') && !name.startsWith('CLAUDE')));
  const result = spawnSync(process.execPath, [fileURLToPath(new URL('../bin/dispatch.mjs', import.meta.url)), '--task-type', 'FEATURE', '--phase', 'review',
    '--role', 'code-reviewer', '--area', 'none', '--complexity', 'CRITICAL', '--harness', 'codex', '--writer-model', 'gpt-6-2-sol', '--writer-effort', 'xhigh',
    '--dry-run', '--explain', '--project', dir], { encoding: 'utf8', cwd: dir, env: { ...env, LLM_ORCHESTRATOR_STATE: join(dir, 'state') } });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /residual limit: this review seat runs on the writer's own model \(gpt-6\.2-sol\)/);
  assert.doesNotMatch(result.stdout, /\(gpt-6-2-sol\)/);
});
