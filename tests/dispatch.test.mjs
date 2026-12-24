import './state-preload.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';

import { buildDispatchContract, validateDispatchEvidence } from '../lib/dispatch-contract.mjs';

const capabilityPlan = {
  required: [
    { id: 'browser.interact', level: 'required', scope: 'phase', acceptance: ['rendered-ui-acceptance'], status: 'satisfied' },
    { id: 'shell.rtk', level: 'required', scope: 'phase', acceptance: ['command-exit-status'], status: 'satisfied' },
    { id: 'review.independent', level: 'required', scope: 'role', acceptance: ['independent-review'], status: 'satisfied' }
  ],
  optional: [{ id: 'browser.capture', level: 'optional', scope: 'phase', acceptance: [], status: 'missing' }],
  bindings: {
    'browser.interact': { capability: 'browser.interact', implementation: 'playwright', kind: 'mcp', source: 'project-callable', permission: 'read_only', evidence: ['schema'] },
    'shell.rtk': { capability: 'shell.rtk', implementation: 'rtk', kind: 'cli', source: 'project-callable', permission: 'read_only', evidence: ['--version'] },
    'review.independent': { capability: 'review.independent', implementation: 'independent-reviewer', kind: 'agent_role', source: 'project-binding', permission: 'read_only', evidence: ['assignment'] }
  },
  fallback_plan: [{ capability: 'browser.capture', implementation: 'manual-screenshot', reason: 'declined-installation' }],
  inventory_ref: 'inventory:fixture',
  available_tools: [
    { id: 'playwright', kind: 'mcp', capabilities: ['browser.interact'] },
    { id: 'rtk', kind: 'cli', capabilities: ['shell.rtk'] },
    { id: 'unrelated-provider', kind: 'mcp', capabilities: ['billing.provider_evidence'] }
  ]
};

const shard = {
  id: 'ui-verification',
  ownership: ['tests/ui'],
  acceptance: ['rendered-ui-acceptance', 'command-exit-status', 'independent-review'],
  parent_agent_id: 'parent-agent',
  child_agent_id: 'child-agent'
};

test('renders typed compatibility fields without classifying MCPs or roles as skills', () => {
  const contract = buildDispatchContract({
    capabilityPlan,
    shard,
    projectEvidence: [{ fact: 'web-ui', evidence: ['package.json'] }],
    inventoryRevision: 2
  });

  assert.equal(contract.inventory_revision, 2);
  assert.deepEqual(contract.required_mcps, ['playwright']);
  assert.deepEqual(contract.required_skills, []);
  assert.deepEqual(contract.required_workflows, []);
  assert.deepEqual(contract.required_cli_tools, ['rtk']);
  assert.equal(contract.bindings['review.independent'].kind, 'agent_role');
  assert.ok(contract.optional_capabilities.every(item => !contract.required_mcps.includes(item.id)));
  assert.deepEqual(contract.available_tools.map(item => item.id), ['playwright', 'rtk']);
});

test('narrows a child contract to the capabilities owned by its shard', () => {
  const contract = buildDispatchContract({
    capabilityPlan,
    shard: { ...shard, capability_ids: ['shell.rtk'] },
    projectEvidence: [],
    inventoryRevision: 2
  });

  assert.deepEqual(contract.required_capabilities.map(item => item.id), ['shell.rtk']);
  assert.deepEqual(contract.required_cli_tools, ['rtk']);
  assert.deepEqual(contract.required_mcps, []);
  assert.equal(contract.rtk_preflight.required, true);
});

test('requires concrete browser evidence rather than an unrun boolean flag', () => {
  const contract = buildDispatchContract({ capabilityPlan, shard, projectEvidence: [], inventoryRevision: 2 });
  const verdict = validateDispatchEvidence({
    contract,
    report: {
      used_capabilities: ['browser.interact', 'shell.rtk', 'review.independent'],
      used_mcps: ['playwright'],
      tool_calls: [{ tool: 'playwright', capability: 'browser.interact' }, { tool: 'rtk', capability: 'shell.rtk' }],
      loaded_skills: [],
      loaded_workflows: [],
      acceptance_evidence: [
        { id: 'command-exit-status', command: 'rtk node --test', exit_code: 0 },
        { id: 'independent-review', reviewer: 'reviewer-agent', type: 'independent-review', artifact: 'artifacts/review.json' }
      ],
      agent_role_invocations: [{ id: 'independent-reviewer', capability: 'review.independent', agent_id: 'reviewer-agent', artifact: 'artifacts/review.json' }],
      effective_permissions: { playwright: 'read_only', rtk: 'read_only', 'independent-reviewer': 'read_only' },
      substitutions: [{ capability: 'browser.capture', implementation: 'manual-screenshot' }],
      browser_check_ran: false
    },
    parentEvidence: { acceptance_evidence: [{ id: 'command-exit-status', command: 'rtk node --test', exit_code: 0 }, { id: 'independent-review', type: 'independent-review', artifact: 'artifacts/review.json' }] }
  });

  assert.equal(verdict.passed, false);
  assert.ok(verdict.unverified.includes('rendered-ui-acceptance'));
});

test('accepts evidence-bearing checks and rejects changed child permissions', () => {
  const contract = buildDispatchContract({ capabilityPlan, shard, projectEvidence: [], inventoryRevision: 2 });
  const verified = validateDispatchEvidence({
    contract,
    report: {
      used_capabilities: ['browser.interact', 'shell.rtk', 'review.independent'],
      used_mcps: ['playwright'],
      tool_calls: [{ tool: 'playwright', capability: 'browser.interact' }, { tool: 'rtk', capability: 'shell.rtk' }],
      loaded_skills: [],
      loaded_workflows: [],
      acceptance_evidence: [
        { id: 'rendered-ui-acceptance', screenshot: 'artifacts/ui.png', route: '/event', viewport: '390x844' },
        { id: 'command-exit-status', command: 'rtk node --test', exit_code: 0 },
        { id: 'independent-review', reviewer: 'reviewer-agent', type: 'independent-review', artifact: 'artifacts/review.json' }
      ],
      agent_role_invocations: [{ id: 'independent-reviewer', capability: 'review.independent', agent_id: 'reviewer-agent', artifact: 'artifacts/review.json' }],
      effective_permissions: { playwright: 'read_only', rtk: 'read_only', 'independent-reviewer': 'read_only' },
      substitutions: [{ capability: 'browser.capture', implementation: 'manual-screenshot' }]
    },
    parentEvidence: { acceptance_evidence: [
      { id: 'rendered-ui-acceptance', screenshot: 'artifacts/ui.png', route: '/event', viewport: '390x844' },
      { id: 'command-exit-status', command: 'rtk node --test', exit_code: 0 },
      { id: 'independent-review', type: 'independent-review', artifact: 'artifacts/review.json' }
    ] }
  });
  assert.deepEqual(verified, { passed: true, missing: [], unverified: [] });

  const changedPermission = validateDispatchEvidence({
    contract,
    report: {
      used_capabilities: ['browser.interact', 'shell.rtk', 'review.independent'],
      used_mcps: ['playwright'],
      tool_calls: [{ tool: 'playwright', capability: 'browser.interact' }, { tool: 'rtk', capability: 'shell.rtk' }],
      acceptance_evidence: [
        { id: 'rendered-ui-acceptance', screenshot: 'artifacts/ui.png' },
        { id: 'command-exit-status', command: 'rtk node --test', exit_code: 0 },
        { id: 'independent-review', reviewer: 'reviewer-agent', type: 'independent-review', artifact: 'artifacts/review.json' }
      ],
      agent_role_invocations: [{ id: 'independent-reviewer', capability: 'review.independent', agent_id: 'reviewer-agent', artifact: 'artifacts/review.json' }],
      effective_permissions: { playwright: 'denied', rtk: 'read_only', 'independent-reviewer': 'read_only' },
      substitutions: [{ capability: 'browser.capture', implementation: 'manual-screenshot' }]
    },
    parentEvidence: { acceptance_evidence: [
      { id: 'rendered-ui-acceptance', screenshot: 'artifacts/ui.png', route: '/event', viewport: '390x844' },
      { id: 'command-exit-status', command: 'rtk node --test', exit_code: 0 },
      { id: 'independent-review', type: 'independent-review', artifact: 'artifacts/review.json' }
    ] }
  });
  assert.ok(changedPermission.missing.includes('browser.interact:permission-changed'));
});

test('rejects a child self-review and summary-only review evidence', () => {
  const contract = buildDispatchContract({ capabilityPlan, shard, projectEvidence: [], inventoryRevision: 2 });
  const verdict = validateDispatchEvidence({
    contract,
    report: {
      used_capabilities: ['browser.interact', 'shell.rtk', 'review.independent'],
      used_mcps: ['playwright'],
      tool_calls: [{ tool: 'playwright', capability: 'browser.interact' }, { tool: 'rtk', capability: 'shell.rtk' }],
      acceptance_evidence: [
        { id: 'rendered-ui-acceptance', screenshot: 'artifacts/ui.png', route: '/event', viewport: '390x844' },
        { id: 'command-exit-status', command: 'rtk node --test', exit_code: 0 },
        { id: 'independent-review', reviewer: 'child-agent', summary: 'looks good' }
      ],
      effective_permissions: { playwright: 'read_only', rtk: 'read_only', 'independent-reviewer': 'read_only' },
      substitutions: [{ capability: 'browser.capture', implementation: 'manual-screenshot' }]
    },
    parentEvidence: { acceptance_evidence: [{ id: 'rendered-ui-acceptance', screenshot: 'artifacts/ui.png', route: '/event', viewport: '390x844' }, { id: 'command-exit-status', command: 'rtk node --test', exit_code: 0 }, { id: 'independent-review', type: 'independent-review', artifact: 'artifacts/review.json' }] }
  });

  assert.ok(verdict.missing.includes('review.independent:not-used'));
  assert.ok(verdict.unverified.includes('independent-review'));
});

test('requires parent-observed evidence before a final pass', () => {
  const contract = buildDispatchContract({ capabilityPlan, shard, projectEvidence: [], inventoryRevision: 2 });
  const verdict = validateDispatchEvidence({
    contract,
    report: {
      used_capabilities: ['browser.interact', 'shell.rtk', 'review.independent'],
      used_mcps: ['playwright'],
      tool_calls: [{ tool: 'playwright', capability: 'browser.interact' }, { tool: 'rtk', capability: 'shell.rtk' }],
      acceptance_evidence: [
        { id: 'rendered-ui-acceptance', screenshot: 'artifacts/ui.png', route: '/event', viewport: '390x844' },
        { id: 'command-exit-status', command: 'rtk node --test', exit_code: 0 },
        { id: 'independent-review', reviewer: 'reviewer-agent', type: 'independent-review', artifact: 'artifacts/review.json' }
      ],
      agent_role_invocations: [{ id: 'independent-reviewer', capability: 'review.independent', agent_id: 'reviewer-agent', artifact: 'artifacts/review.json' }],
      effective_permissions: { playwright: 'read_only', rtk: 'read_only', 'independent-reviewer': 'read_only' },
      substitutions: [{ capability: 'browser.capture', implementation: 'manual-screenshot' }]
    }
  });

  assert.equal(verdict.passed, false);
  assert.ok(verdict.missing.includes('parent-evidence-not-observed'));
});

test('accepts an evidence-bearing manual fallback without treating it as a tool call', () => {
  const manualPlan = {
    required: [{ id: 'reasoning.checkpoints', level: 'required', scope: 'phase', acceptance: ['decision-evidence-checkpoint'], status: 'satisfied' }],
    optional: [],
    bindings: {
      'reasoning.checkpoints': { capability: 'reasoning.checkpoints', implementation: 'manual-decision-checkpoints', kind: 'manual', source: 'declined-manual-fallback', permission: 'read_only', evidence: [] }
    },
    fallback_plan: [{ capability: 'reasoning.checkpoints', implementation: 'manual-decision-checkpoints', reason: 'declined-installation' }]
  };
  const contract = buildDispatchContract({ capabilityPlan: manualPlan, shard: { id: 'plan', ownership: [], acceptance: ['decision-evidence-checkpoint'] }, projectEvidence: [], inventoryRevision: 2 });
  const report = {
    used_capabilities: ['reasoning.checkpoints'],
    acceptance_evidence: [{ id: 'decision-evidence-checkpoint', artifact: 'artifacts/decision.md' }],
    effective_permissions: { 'manual-decision-checkpoints': 'read_only' },
    substitutions: [{ capability: 'reasoning.checkpoints', implementation: 'manual-decision-checkpoints' }]
  };

  assert.deepEqual(validateDispatchEvidence({ contract, report, parentEvidence: { acceptance_evidence: [{ id: 'decision-evidence-checkpoint', artifact: 'artifacts/decision.md' }] } }), { passed: true, missing: [], unverified: [] });
});

test('rejects empty and unknown explicit child capability selections', () => {
  assert.throws(() => buildDispatchContract({ capabilityPlan, shard: { ...shard, capability_ids: [] }, projectEvidence: [], inventoryRevision: 2 }), /cannot be empty/);
  assert.throws(() => buildDispatchContract({ capabilityPlan, shard: { ...shard, capability_ids: ['unknown.capability'] }, projectEvidence: [], inventoryRevision: 2 }), /not in the capability plan/);
});

test('narrowed shards retain inherited core fallback evidence obligations', () => {
  const core = {id: 'reasoning.checkpoints', level: 'required', scope: 'core', acceptance: [], status: 'degraded'};
  const fallback = {capability: core.id, implementation: 'manual', reason: 'declined-installation'};
  const contract = buildDispatchContract({capabilityPlan: {...capabilityPlan, required: [...capabilityPlan.required, core], fallback_plan: [fallback]}, shard: {...shard, capability_ids: ['browser.interact']}});
  assert.ok(contract.required_capabilities.some(item => item.id === core.id));
  assert.deepEqual(contract.fallback_plan, [fallback]);
});

test('a blocked dispatch (kilo, no inventory) describes no seat: no kept model, no cost, the registry is not seated', async () => {
  const { execFileSync } = await import('node:child_process');
  const { mkdtempSync } = await import('node:fs');
  const { join } = await import('node:path');
  const { tmpdir } = await import('node:os');
  const project = mkdtempSync(join(tmpdir(), 'dispatch-not-seated-'));
  const output = execFileSync(process.execPath, [new URL('../bin/dispatch.mjs', import.meta.url).pathname,
    '--task-type', 'FEATURE', '--phase', 'implementation', '--harness', 'kilo', '--dry-run', '--explain', '--project', project],
  { encoding: 'utf8', env: { ...process.env, LLM_ORCHESTRATOR_NO_ENFORCE: '1' } });
  assert.match(output, /registry, not seated/);
  assert.doesNotMatch(output, /kept gpt-|\$\d+(\.\d+)? per task on/);
  assert.match(output.split('\n')[0], /^dispatch: S T2 — no seat \(no ladder for this harness: pass --inventory \(see models discover\)\); write the session's model list to <snapshot> .*run `.*models discover --harness kilo --input/);
  assert.match(output, /^evidence: cost not shown, the seat is registry, not seated$/m);
  assert.match(output, /equal-score: none - registry, not seated \(no ladder for this harness/);
});

test('t536: a review-floor block on a harness with a ladder names the review floor, not a model list', async () => {
  const { dispatchHeader } = await import('../lib/dispatch-evidence.mjs');
  const { BLOCKED_NO_REVIEW_MODEL } = await import('../lib/router.mjs');
  const d = { tier: 'S', thinking_level: 'T2', model: null, effort: null, role: 'code-reviewer', est_usd_per_task: null, estimated: false };
  // The ladder exists: nothing is missing from exposure, so no `models discover` step is offered for the review floor.
  const text = dispatchHeader(d, { blocked: BLOCKED_NO_REVIEW_MODEL, harness: 'claude', cli: 'llm-orchestrator' });
  assert.equal(text, 'dispatch: S T2 — no seat (no eligible review model), role code-reviewer');
  assert.doesNotMatch(text, /models discover|list this harness/);
  // t779: nor by the BLOCKED step. The harness's own ladder was read in full, so only another harness or the user can help.
  const { blockedStep } = await import('../lib/dispatch-evidence.mjs');
  const { full, brief } = blockedStep(BLOCKED_NO_REVIEW_MODEL, { harness: 'claude' });
  assert.ok(full.startsWith('BLOCKED: no eligible review model; '), full);
  for (const step of [full, brief]) {
    assert.match(step, /^BLOCKED: .*review floor.*never lowered.*another harness.*user/);
    assert.doesNotMatch(step, /models discover|--inventory/);
  }
});

test('dispatchHeader: a blocked seat says "no seat (<reason>)" and names models discover without an inventory; a seat that is not blocked and names no model throws', async () => {
  const { dispatchHeader } = await import('../lib/dispatch-evidence.mjs');
  const d = { tier: 'F', thinking_level: 'T3', model: null, effort: null, role: 'backend-fixer', est_usd_per_task: null, estimated: false };
  // Not blocked with no model is a defect (route's seat decision seats a model exactly when nothing blocks): never a header.
  assert.throws(() => dispatchHeader(d, { harness: 'claude', cli: 'llm-orchestrator' }), /is not blocked and names no model/);
  assert.throws(() => dispatchHeader(d, { harness: 'claude', inventory: true }), /is not blocked and names no model/);
  const blocked = dispatchHeader(d, { blocked: 'no eligible model', harness: 'kilo', cli: 'llm-orchestrator' });
  assert.equal(blocked, 'dispatch: F T3 — no seat (no eligible model); write the session\'s model list to <snapshot> (its format: `llm-orchestrator models discover --help`), run `llm-orchestrator models discover --harness kilo --input <snapshot> --output <new>` (<new>: a file that does not exist yet), then pass --inventory <new>, role backend-fixer');
  assert.equal(dispatchHeader(d, { blocked: 'no eligible model', harness: 'kilo', inventory: true }), 'dispatch: F T3 — no seat (no eligible model), role backend-fixer');
  assert.doesNotMatch(blocked, /per task|seated/);
  const seated = dispatchHeader({ ...d, tier: 'S', thinking_level: 'T2', model: 'claude-sonnet-5-5', effort: 'medium', est_usd_per_task: 0.78 }, { harness: 'claude' });
  // A seated header names no discover hint, whatever the inventory.
  assert.doesNotMatch(seated, /models discover|no model list/);
  assert.equal(seated, 'dispatch: S T2 — claude-sonnet-5-5 (effort medium), role backend-fixer, about $0.78 per task');
});

// t780: the advice of a blocked seat, followed to the letter, opens the seat; the lists that prove nothing are not advised.
test('t780: the command a blocked seat advises gives an inventory that dispatch seats, and a --config or --native list does not', async (t) => {
  const { spawnSync } = await import('node:child_process');
  const { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } = await import('node:fs');
  const { dirname, join } = await import('node:path');
  const { tmpdir } = await import('node:os');
  const { loadTopModels } = await import('../lib/router.mjs');
  const bin = (name) => new URL(`../bin/${name}.mjs`, import.meta.url).pathname;
  const base = mkdtempSync(join(tmpdir(), 'dispatch-advice-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const project = join(base, 'project');
  mkdirSync(project);
  const run = (name, args, env = {}) => {
    const ran = spawnSync(process.execPath, [bin(name), ...args], { encoding: 'utf8', env: { ...process.env, LLM_ORCHESTRATOR_NO_ENFORCE: '1', ...env } });
    assert.equal(ran.status, 0, ran.stderr);
    return ran.stdout;
  };
  // The snapshot format the full text points at: the example of `models discover --help`.
  const example = run('discover-models', ['--help']).split('\n').find((line) => line.trim().startsWith('{"schema_version"'));
  assert.ok(example, 'the help shows a snapshot');
  const own = loadTopModels().models.filter((entry) => entry.provider === 'anthropic').map((entry) => entry.api_ids?.claude ?? entry.key);
  const feature = ['--task-type', 'FEATURE', '--phase', 'implementation'];
  const cases = [
    { harness: 'opencode', args: feature, ids: ['anthropic/claude-sonnet-5-5'] },
    { harness: 'kilo', args: feature, ids: ['anthropic/claude-sonnet-5-5'] },
    { harness: 'opencode', args: feature, ids: ['anthropic/claude-sonnet-5-5'], first: ['unrated-runtime-model'] },
    { harness: 'claude', args: ['--task-type', 'OPS', '--phase', 'pre_check', '--area', 'auth'], ids: own, first: ['claude-sonnet-5-5'] },
  ];
  let made = 0;
  const snapshotOf = (harness, ids) => {
    const shape = JSON.parse(example.replaceAll('<harness>', harness));
    const path = join(base, `snapshot-${made += 1}.json`);
    writeFileSync(path, JSON.stringify({ ...shape, models: ids.map((id) => ({ ...shape.models[0], id, provider: 'anthropic' })) }));
    return path;
  };
  for (const { harness, args, ids, first } of cases) {
    const dispatched = (inventory, ...more) => run('dispatch', [...args, '--harness', harness, '--dry-run', '--project', project, ...(inventory ? ['--inventory', inventory] : []), ...more]);
    const start = first ? snapshotOf(harness, first) : null;
    for (const more of [[], ['--explain']]) {
      const where = `${harness} ${start ? 'refresh' : 'no inventory'} ${more.join('') || 'default'}`;
      const answer = dispatched(start, ...more);
      const advice = answer.split('\n').filter((line) => /models discover --/.test(line));
      assert.ok(advice.some((line) => line.startsWith('next: BLOCKED: ')), `${where}: ${answer}`);
      for (const line of advice) {
        assert.doesNotMatch(line, /--config|--native/, where);
        const output = join(base, `inventory-${made += 1}.json`);
        const command = [...line.matchAll(/models discover (--harness [^`]*)`/g)].at(-1)?.[1];
        assert.ok(command, `${where}: ${line}`);
        const words = command.split(' ').map((word) => ({ '<snapshot>': snapshotOf(harness, ids), '<new>': output })[word] ?? word);
        run('discover-models', words);
        assert.ok(existsSync(output), where);
        assert.match(dispatched(output).split('\n')[0], /^dispatch: \S+ \S+ — (?!no seat)\S+ /, `${where}: the seat is open`);
      }
    }
  }
  // The same model from the configuration, or from the public list of OpenCode: the seat stays blocked.
  const home = join(base, 'home');
  const config = join(home, '.config', 'kilo', 'kilo.json');
  mkdirSync(dirname(config), { recursive: true });
  writeFileSync(config, JSON.stringify({ model: 'anthropic/claude-sonnet-5-5' }));
  const tools = join(base, 'bin');
  mkdirSync(tools);
  writeFileSync(join(tools, 'opencode'), '#!/bin/sh\nif [ "$2" = "--help" ]; then exit 0; fi\nprintf "anthropic/claude-sonnet-5-5\\n"\n');
  chmodSync(join(tools, 'opencode'), 0o700);
  for (const [harness, args, env] of [['kilo', ['--config', '--home', home], {}], ['opencode', ['--native'], { PATH: tools }]]) {
    const output = join(base, `${harness}-proves-nothing.json`);
    run('discover-models', ['--harness', harness, ...args, '--output', output], env);
    assert.match(run('dispatch', [...feature, '--harness', harness, '--dry-run', '--project', project, '--inventory', output]), /^dispatch: \S+ \S+ — no seat \(no eligible model\)/, harness);
  }
});
