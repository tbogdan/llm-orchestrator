// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// One seat per dispatch, whatever its kind. Every real dispatch (task, review floor, equal-score swap, paid tier F pick,
// advisor with the cap open or spent, exploration, escalation at a review streak, re-review, fix, step-up) takes its seat
// only from route's seat decision for the pair it runs on, so:
//   - a dispatch that is not blocked names a model and an effort;
//   - the tier and thinking level it prints are the pair route decided (`routed_pair`);
//   - the ledger line, the decisions row and the brief name the same model and effort, and the same tier;
//   - an exploration is recorded as one on both the ledger line and the decisions row, or on neither.
// Everything runs through the real CLI (no --dry-run), in a temp project with a run open (tests/dispatch-fixture.mjs).
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { loadLearning, recordDispatch } from '../lib/budget.mjs';
import { FRONTIER_SWAP_REGISTRY, fixture } from './dispatch-fixture.mjs';

const ROLE = (name) => `llm-orchestrator:${name}`;

async function ledgerLines(project) {
  return (await readFile(join(project, '.orchestrator-run', 'dispatches.jsonl'), 'utf8')).trim().split('\n').map((line) => JSON.parse(line));
}
async function decisionRows(project) {
  const directory = join(project, '.orchestrator-run');
  const rows = [];
  for (const name of await readdir(directory)) {
    if (!/^decisions.*\.jsonl$/.test(name)) continue;
    rows.push(...(await readFile(join(directory, name), 'utf8')).trim().split('\n').filter(Boolean).map((line) => JSON.parse(line)));
  }
  return rows.filter((row) => row.kind === 'dispatch');
}

/** A real dispatch in `f`, as JSON. */
function dispatchJson(f, args, harness) {
  const run = f.run('llm-orchestrator.mjs', ['dispatch', ...args, '--harness', harness, '--json', '--project', f.project]);
  assert.equal(run.status, 0, run.stderr);
  return JSON.parse(run.stdout);
}

const FEATURE = (phase, role, area = 'none', extra = []) => ['--task-type', 'FEATURE', '--phase', phase, '--role', ROLE(role), '--area', area, '--complexity', 'MODERATE', ...extra];

/** The kinds, each with its own setup in a fresh project (`f`), the run type and the dispatch arguments. */
const KINDS = [
  // Under the auth floor the seat is X T3 (Opus 5.6 `medium`, 59 @ $1.62), and `low` (59 @ $1.44) is the cheaper seat at the same score.
  { name: 'task (equal-score swap)', type: 'FEATURE', args: FEATURE('implementation', 'backend-fixer', 'auth'), harnesses: ['claude'], expect: (b) => b.dispatch.equal_score?.applied === true },
  // The same seat on Codex, where no cheaper (model, effort) is within the margin: the mapped seat.
  { name: 'task (mapped seat)', type: 'FEATURE', args: FEATURE('implementation', 'backend-fixer'), harnesses: ['codex'] },
  { name: 'review floor', type: 'FEATURE', args: FEATURE('review', 'code-reviewer', 'auth'), expect: (b) => Boolean(b.dispatch.review_floor) },
  // The live registry has no swap onto tier F: the pick is seated on FRONTIER_SWAP_REGISTRY (Fable 5.2 `xhigh`, 62 @ $2.00).
  { name: 'paid tier F independence pick', type: 'FEATURE', args: FEATURE('review', 'code-reviewer', 'auth', ['--writer-model', 'claude-opus-5-6']), harnesses: ['claude'], registry: FRONTIER_SWAP_REGISTRY, expect: (b) => b.dispatch.equal_score?.seat?.frontier === 'paid' },
  { name: 're-review', type: 'FEATURE', args: FEATURE('re_review', 'code-reviewer') },
  { name: 'fix', type: 'BUG_FIX', args: ['--task-type', 'BUG_FIX', '--phase', 'fix', '--role', ROLE('backend-fixer'), '--area', 'none', '--complexity', 'MODERATE'] },
  { name: 'advisor, cap open', type: 'FEATURE', args: FEATURE('plan', 'advisor'), expect: (b) => b.dispatch.tier === 'F' && b.budget.kind === 'advisor' },
  {
    name: 'advisor, cap spent', type: 'FEATURE', args: FEATURE('plan', 'advisor'), expect: (b) => b.budget.kind === 'advisor' && b.budget.frontier?.allowed === false,
    setup: async (f) => {
      for (let index = 0; index < 2; index += 1) assert.equal(f.run('llm-orchestrator.mjs', ['budget', 'spend', '--tier', 'F', '--kind', 'task', '--task', `earlier-${index}`, '--project', f.project]).status, 0);
    },
  },
  {
    name: 'exploration', type: 'FEATURE', args: FEATURE('implementation', 'backend-fixer'), explores: true,
    setup: async (f, harness) => {
      const probe = f.run('llm-orchestrator.mjs', ['dispatch', ...FEATURE('implementation', 'backend-fixer'), '--harness', harness, '--json', '--dry-run', '--project', f.project]);
      const signature = JSON.parse(probe.stdout).learning.signature;
      const config = loadLearning();
      for (let index = 0; index < 40; index += 1) await recordDispatch({ project: f.project, tier: 'S', kind: 'task', signature, task: `old-${index % 3}` }, config);
    },
  },
  {
    name: 'escalation, review streak 2', type: 'FEATURE', args: FEATURE('implementation', 'backend-fixer'), expect: (b) => b.escalation?.streak === 2,
    setup: async (f) => { for (let index = 0; index < 2; index += 1) assert.equal(f.run('llm-orchestrator.mjs', ['review', 'record', '--verdict', 'BLOCK', '--findings', '2', '--project', f.project]).status, 0); },
  },
  {
    name: 'escalation, review streak 4', type: 'FEATURE', args: FEATURE('implementation', 'backend-fixer'), expect: (b) => b.escalation?.streak === 4,
    setup: async (f) => { for (let index = 0; index < 4; index += 1) assert.equal(f.run('llm-orchestrator.mjs', ['review', 'record', '--verdict', 'BLOCK', '--findings', '2', '--project', f.project]).status, 0); },
  },
  { name: 'step-up (a failed review on this topic)', type: 'FEATURE', args: FEATURE('implementation', 'backend-fixer'), rounds: ['implementation', 'review', 'implementation'], expect: (b) => b.dispatch.step_up === 1 },
  {
    name: 'inventory', type: 'FEATURE', args: FEATURE('implementation', 'backend-fixer'), harnesses: ['claude'],
    setup: async (f) => {
      await writeFile(join(f.base, 'inventory.json'), JSON.stringify({ harness: 'claude', models: [
        { id: 'claude-sonnet-5-5', availability: 'exposed' }, { id: 'claude-opus-5-5', availability: 'exposed' }, { id: 'claude-fable-5-2', availability: 'exposed' },
      ] }));
      return ['--inventory', join(f.base, 'inventory.json')];
    },
  },
];

for (const kind of KINDS) {
  for (const harness of kind.harnesses ?? ['claude', 'codex']) {
    test(`seat grid: ${kind.name} on ${harness}: one seat on the brief, the ledger line and the decisions row`, async (t) => {
      const f = await fixture(t, { request: 'Implement the handler and its tests.', rounds: kind.rounds ?? [], registry: kind.registry ?? null });
      assert.equal(f.run('llm-orchestrator.mjs', ['run', 'start', '--type', kind.type, '--shards', '3']).status, 0);
      const extra = (await kind.setup?.(f, harness)) ?? [];
      const brief = dispatchJson(f, [...kind.args, ...extra], harness);
      const d = brief.dispatch;
      const said = JSON.stringify(d);
      if (kind.expect) assert.ok(kind.expect(brief), `setup: the dispatch is of the kind under test: ${JSON.stringify({ dispatch: brief.dispatch, budget: brief.budget, escalation: brief.escalation })}`);
      if (kind.explores) assert.equal(brief.learning.action, 'explore', `setup: the learning step explores: ${JSON.stringify(brief.learning)}`);
      assert.equal(d.blocked ?? null, null, `not blocked: ${said}`);
      assert.ok(d.model, `a seat that is not blocked names a model: ${said}`);
      assert.ok(d.effort, `a seat that is not blocked names an effort: ${said}`);
      assert.equal(`${d.tier} ${d.thinking_level}`, d.routed_pair, `the printed pair is the pair route decided: ${said}`);
      const line = (await ledgerLines(f.project)).at(-1);
      assert.equal(line.model, d.model, `ledger model: ${JSON.stringify(line)} vs ${said}`);
      assert.equal(line.effort, d.effort, `ledger effort: ${JSON.stringify(line)} vs ${said}`);
      const row = (await decisionRows(f.project)).at(-1);
      assert.equal(row.model, d.model, `decisions model: ${JSON.stringify(row)}`);
      assert.equal(row.effort, d.effort, `decisions effort: ${JSON.stringify(row)}`);
      assert.equal(row.tier, d.tier, `decisions tier: ${JSON.stringify(row)}`);
      if (harness === 'claude') {
        assert.ok(row.family, `a Claude Code seat has a family: ${JSON.stringify(row)}`);
        assert.equal(row.family, d.agent_model);
      }
      assert.equal(row.exploration === true, line.kind === 'exploration', `exploration on both or neither: ${JSON.stringify(row)} / ${JSON.stringify(line)}`);
      if (kind.explores) {
        assert.equal(line.kind, 'exploration');
        // The cheapest undominated seat clearly above: on a tier an exploration may take (learning.json advisor.tiers).
        assert.ok(['F', 'X'].includes(d.tier), said);
      }
    });
  }
}
