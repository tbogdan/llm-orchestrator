// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
/**
 * Mechanical coherence checks. Each test maps to one cross-reference class in
 * docs/COHERENCE.md, and fails when a name drifts between its source of truth
 * and any file that restates it.
 */
import './state-preload.mjs';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import test from 'node:test';

import { SHARD_ROUTING_FIELDS } from '../lib/dispatch-contract.mjs';
import { TASK_TYPES } from '../lib/router.mjs';

const execFileAsync = promisify(execFile);
const root = fileURLToPath(new URL('../', import.meta.url));
const read = (relative) => readFileSync(root + relative, 'utf8');
const json = (relative) => JSON.parse(read(relative));

const policyFiles = readdirSync(root + 'policies').filter((name) => name.endsWith('.md'));
const workflowFiles = readdirSync(root + 'workflows').filter((name) => name.endsWith('.md'));

// ---------------------------------------------------------------- class 1
test('coherence 1: dispatch-contract field names are identical everywhere they are named', () => {
  const protocolText = read('protocol.md');
  const dispatchText = read('policies/dispatch.md');
  const schema = json('schemas/capability-contract.schema.json');
  const contractSchema = schema.$defs.dispatchContract.properties;
  const reportSchema = schema.$defs.dispatchEvidenceReport.properties;

  const contractFields = [
    'required_mcps', 'required_skills', 'required_workflows', 'required_cli_tools',
    'available_tools', 'permission_profile', 'rtk_preflight', 'fallback_plan', 'inventory_revision',
  ];
  for (const field of contractFields) {
    assert.ok(protocolText.includes(field) || field === 'inventory_revision', `protocol.md is missing ${field}`);
    assert.ok(dispatchText.includes(`\`${field}\``), `policies/dispatch.md is missing \`${field}\``);
    assert.ok(field in contractSchema, `capability-contract.schema.json dispatchContract is missing ${field}`);
  }

  // Fields the contract adds beyond the pre-evaluation object.
  for (const field of ['degraded', 'restart_count', 'max_iterations', 'routing']) {
    assert.ok(dispatchText.includes(`\`${field}\``), `policies/dispatch.md is missing \`${field}\``);
  }
  assert.ok('routing' in contractSchema, 'schema dispatchContract is missing routing');

  // `used_mcps` is named in protocol.md and dispatch.md, so it must exist in the report schema.
  assert.ok(protocolText.includes('used_mcps'), 'protocol.md is missing used_mcps');
  assert.ok(dispatchText.includes('used_mcps'), 'policies/dispatch.md is missing used_mcps');
  assert.ok('used_mcps' in reportSchema, 'dispatchEvidenceReport is missing used_mcps');

  // Every pre-evaluation key is either a contract field or an explicitly documented flow field.
  const preEvaluation = protocolText.slice(protocolText.indexOf('```json'), protocolText.indexOf('```', protocolText.indexOf('```json') + 3));
  for (const field of ['required_workflows', 'required_cli_tools', 'permission_profile', 'rtk_preflight', 'fallback_plan', 'degraded', 'used_mcps', 'open_questions']) {
    assert.ok(preEvaluation.includes(`"${field}"`), `pre-evaluation JSON is missing "${field}"`);
  }
});

test('coherence 1b: the PlanShard routing block uses the same thirteen names everywhere', () => {
  assert.equal(SHARD_ROUTING_FIELDS.length, 13);
  const sources = {
    'policies/dispatch.md': read('policies/dispatch.md'),
    'policies/routing.md': read('policies/routing.md'),
    'protocol.md': read('protocol.md'),
    'SKILL.md': read('SKILL.md'),
    // Template literals escape their backticks; normalize so the same check applies.
    'adapters/commands.mjs': read('adapters/commands.mjs').replaceAll('\\`', '`'),
  };
  for (const field of SHARD_ROUTING_FIELDS) {
    for (const [name, text] of Object.entries(sources)) {
      assert.ok(text.includes(`\`${field}\``), `${name} does not name the routing field \`${field}\``);
    }
  }
  const routingDef = json('schemas/capability-contract.schema.json').$defs.shardRouting;
  assert.deepEqual([...routingDef.required].sort(), [...SHARD_ROUTING_FIELDS].sort());

  // policies/routing.md "Dispatch metadata" lists exactly these fields as its table rows.
  const routingText = sources['policies/routing.md'];
  const section = routingText.slice(routingText.indexOf('## Dispatch metadata'), routingText.indexOf('## Cost discipline'));
  const rows = [...section.matchAll(/^\| `([a-z_]+)` \|/gm)].map((match) => match[1]);
  assert.deepEqual(rows, SHARD_ROUTING_FIELDS, 'the Dispatch metadata table must list exactly the routing fields, in order');
});

// ---------------------------------------------------------------- class 2
test('coherence 2: drawer and flow-flag names are identical across policies, protocol and prompts', () => {
  const stateText = read('policies/state.md');
  const drawers = ['task:', 'flow:', 'gate:', 'evidence:', 'hypothesis:', 'ownership:', 'regression:', 'review:', 'runbook:', 'verification:', 'cleanup:', 'permission_recovery:'];
  for (const drawer of drawers) {
    assert.ok(stateText.includes(`\`${drawer}`), `policies/state.md does not define the \`${drawer}\` drawer`);
  }

  const flags = ['permission_recovery_pending', 'permission_blocked', 'subagent_stream_recovery_pending', 'subagent_resume_unavailable', 'cleanup_state', 'open_questions'];
  for (const flag of flags) {
    assert.ok(stateText.includes(`\`${flag}\``), `policies/state.md does not list the \`${flag}\` flow flag`);
  }

  // Every use elsewhere must be one of the documented names, not a variant.
  const users = {
    'policies/dispatch.md': read('policies/dispatch.md'),
    'policies/cleanup.md': read('policies/cleanup.md'),
    'protocol.md': read('protocol.md'),
    'adapters/commands.mjs': read('adapters/commands.mjs'),
  };
  const known = new Set([...drawers.map((d) => d.slice(0, -1)), ...flags]);
  for (const [name, text] of Object.entries(users)) {
    for (const match of text.matchAll(/`([a-z_]+):\{task_id\}/g)) {
      assert.ok(known.has(match[1]), `${name} uses undocumented drawer \`${match[1]}:\``);
    }
  }
  assert.ok(users['policies/dispatch.md'].includes('permission_recovery:{task_id}:{phase}:{role}'));
  assert.ok(users['policies/cleanup.md'].includes('cleanup_state'));
});

// ---------------------------------------------------------------- class 3
const MANDATORY_EIGHT = [
  { id: 'orchestration.bootstrap', tool: 'using-superpowers' },
  { id: 'memory.recall', tool: 'mempalace' },
  { id: 'memory.checkpoint', tool: 'mempalace' },
  { id: 'reasoning.checkpoints', tool: 'sequential' },
  { id: 'communication.concise', tool: 'caveman' },
  { id: 'shell.rtk', tool: 'rtk' },
  { id: 'docs.current', tool: 'context7' },
  { id: 'research.retrieve', tool: 'exa' },
];

test('coherence 3: the 8 mandatory core tools are the same eight, in the same order, in six places', () => {
  const profile = json('registries/core-profile.json').requirements
    .filter((entry) => entry.level === 'mandatory' && typeof entry.order === 'number' && entry.order <= 8)
    .sort((a, b) => a.order - b.order);
  assert.deepEqual(profile.map((entry) => entry.id), MANDATORY_EIGHT.map((entry) => entry.id), 'core-profile.json orders 1-8 drifted');

  const firstRun = read('lib/first-run.mjs');
  const checked = [...firstRun.matchAll(/\{ id: '([a-z.]+)', tool: '([^']+)'/g)].map((match) => ({ id: match[1], tool: match[2] }));
  assert.deepEqual(checked.slice(0, 8).map((entry) => entry.id), MANDATORY_EIGHT.map((entry) => entry.id), 'lib/first-run.mjs checkMandatoryTools drifted');

  const ordered = (text, label) => {
    let cursor = -1;
    for (const entry of MANDATORY_EIGHT) {
      const next = text.indexOf(entry.tool, cursor + 1);
      assert.ok(next > cursor, `${label} does not mention ${entry.tool} after the previous mandatory tool`);
      cursor = next;
    }
  };
  ordered(read('SKILL.md').slice(read('SKILL.md').indexOf('## Mandatory core tools')), 'SKILL.md');
  ordered(read('policies/capabilities.md').slice(read('policies/capabilities.md').indexOf('## Mandatory on every task')), 'policies/capabilities.md');
  ordered(read('adapters/commands.mjs').slice(read('adapters/commands.mjs').indexOf('MANDATORY_CHECKLIST')), 'adapters/commands.mjs');
  ordered(read('docs/REFERENCE.md').slice(read('docs/REFERENCE.md').indexOf('### The 8 mandatory core tools')), 'docs/REFERENCE.md');

  // SKILL.md and capabilities.md name the capability ids too.
  for (const entry of MANDATORY_EIGHT) {
    assert.ok(read('SKILL.md').includes(`\`${entry.id}\``), `SKILL.md is missing the capability id ${entry.id}`);
    assert.ok(read('policies/capabilities.md').includes(`\`${entry.id}\``), `policies/capabilities.md is missing the capability id ${entry.id}`);
  }
});

test('coherence 3b: user.native_question is a registered, mandatory, documented capability', () => {
  assert.ok(json('registries/capabilities.json').capabilities.some((entry) => entry.id === 'user.native_question'));
  const requirement = json('registries/core-profile.json').requirements.find((entry) => entry.id === 'user.native_question');
  assert.equal(requirement?.level, 'mandatory');
  assert.deepEqual(Object.keys(requirement.harness_mechanisms).sort(), ['claude', 'codex', 'kilo', 'opencode']);
  assert.ok(existsSync(root + 'policies/questions.md'));
});

// ---------------------------------------------------------------- class 4
test('coherence 4: the ten task types are identical across protocol, registries, workflows and the CLI', async () => {
  const mapping = json('registries/task-mappings.json').task_types;
  assert.deepEqual(mapping.map((entry) => entry.type).sort(), [...TASK_TYPES].sort());

  const protocolText = read('protocol.md');
  const matrix = json('registries/routing-matrix.json');
  for (const entry of mapping) {
    assert.ok(protocolText.includes(`**${entry.type}**`), `protocol.md classification table is missing ${entry.type}`);
    assert.ok(matrix.task_flows[entry.type], `routing-matrix.json task_flows is missing ${entry.type}`);
    assert.ok(workflowFiles.includes(entry.workflow.replace('workflows/', '')), `${entry.workflow} does not exist`);
  }
  assert.ok(mapping.some((entry) => entry.type === 'RESEARCH'), 'RESEARCH must be present everywhere');

  const { stdout } = await execFileAsync(process.execPath, [root + 'bin/route.mjs', '--list']);
  for (const entry of mapping) assert.ok(stdout.includes(`  ${entry.type}:`), `route.mjs --list is missing ${entry.type}`);

  // Every lowercase id used by task-mappings rules is one of the declared ids.
  const ids = new Set(mapping.map((entry) => entry.id));
  const extraIds = new Set(['documentation', 'harness', 'skill', 'bug', 'deployment']);
  for (const rule of json('registries/task-mappings.json').mappings) {
    for (const value of rule.when?.any_task_types ?? []) {
      assert.ok(ids.has(value) || extraIds.has(value), `task-mappings rule ${rule.id} uses unknown task id ${value}`);
    }
  }
});

// ---------------------------------------------------------------- class 5
test('coherence 5: agent role ids are identical across registries, routing prose and the renderer', () => {
  const roles = json('registries/agent-roles.json').roles.map((role) => role.id);
  const ids = new Set(roles);
  const matrix = json('registries/routing-matrix.json');

  assert.deepEqual(Object.keys(matrix.agent_defaults).sort(), [...roles].sort(), 'routing-matrix agent_defaults and agent-roles roles drifted');
  for (const flow of Object.values(matrix.task_flows)) {
    for (const phase of flow.phases) {
      for (const role of phase.roles ?? []) assert.ok(ids.has(role), `routing-matrix task_flows names unknown role ${role}`);
    }
  }
  for (const role of Object.keys(matrix.agent_default_notes ?? {})) assert.ok(ids.has(role), `agent_default_notes names unknown role ${role}`);

  const routingText = read('policies/routing.md');
  const agentSection = routingText.slice(routingText.indexOf('## Agent defaults'), routingText.indexOf('## Flow matrix'));
  for (const role of ['explore', 'route-data-flow-tracer', 'production-telemetry-collector', 'test-engineer', 'code-simplifier', 'backend-fixer', 'frontend-fixer', 'code-reviewer', 'general', 'db-migration-author', 'adversarial-skeptic', 'frontend-specialist', 'db-concurrency-specialist', 'provider-webhook-specialist', 'orchestrator', 'advisor']) {
    assert.ok(ids.has(role), `policies/routing.md Agent defaults names unknown role ${role}`);
    assert.ok(agentSection.includes(role), `policies/routing.md Agent defaults is missing ${role}`);
  }

  // Class 5 used to check only routing-matrix.json and the "Agent defaults"
  // section, so `planner`, `code-architect` and `code-explorer` sat in the
  // workflow and protocol role tables without ever being defined as roles. A
  // name in a Roles column is a name something will be asked to dispatch, so
  // every one of them has to resolve — either to a core role, or to a tool the
  // preferred-tools registry defines as a harness-provided agent.
  const externalAgents = new Set(
    json('registries/preferred-tools.json').tools
      .filter((tool) => tool.kind === 'agent_role')
      .map((tool) => tool.id),
  );
  // A Roles cell may also use a generic function word ("builders", "verifier").
  // Each one must resolve through registries/agent-roles.json#role_aliases to
  // real roles, so a shard's `agent` field is always fillable from the tables.
  const aliases = json('registries/agent-roles.json').role_aliases ?? {};
  for (const [alias, entry] of Object.entries(aliases)) {
    for (const role of entry.roles) {
      assert.ok(ids.has(role), `role_aliases.${alias} resolves to unknown role ${role}`);
    }
  }
  const aliasNames = new Set(Object.keys(aliases));
  const NOT_A_ROLE = new Set(['none', 'n/a', 'any']);
  const roleTableSources = [
    ...readdirSync(new URL('../workflows/', import.meta.url)).map((file) => `workflows/${file}`),
    'protocol.md',
  ];
  for (const source of roleTableSources) {
    const lines = read(source).split('\n');
    for (let index = 0; index < lines.length; index += 1) {
      const header = lines[index];
      if (!header.trim().startsWith('|')) continue;
      const columns = header.split('|').map((cell) => cell.trim().toLowerCase());
      const roleColumn = columns.findIndex((cell) => cell === 'roles' || cell === 'core agent roles');
      if (roleColumn === -1) continue;
      for (let row = index + 2; row < lines.length && lines[row].trim().startsWith('|'); row += 1) {
        const cell = lines[row].split('|')[roleColumn];
        if (cell === undefined) continue;
        const text = cell.trim();
        if (!text || NOT_A_ROLE.has(text.toLowerCase())) continue;
        // "DB/runtime specialist" is one name that happens to contain a slash.
        const cellNames = text.split(/,|→|->/).flatMap((part) => (
          /specialist/i.test(part) ? [part] : part.split('/')
        ));
        for (const rawName of cellNames) {
          const name = rawName.replace(/`/g, '').replace(/\(.*?\)/g, '').trim();
          if (!name || NOT_A_ROLE.has(name.toLowerCase())) continue;
          if (!/^[a-z][a-z0-9 ×-]*$/i.test(name)) continue;
          // "evidence collectors ×N" / "research collectors" reduce to their head word.
          const head = name
            .replace(/\s*×\s*n$/i, '')
            .replace(/^(evidence|research)\s+/, '')
            .replace(/\s+under\s+.*$/i, '')   // "verifier under explicit authorization"
            .trim()
            .toLowerCase();
          assert.ok(
            ids.has(head) || externalAgents.has(head) || aliasNames.has(head),
            `${source}: the Roles column names "${head}", which is not a role in registries/agent-roles.json, an agent_role in registries/preferred-tools.json, or a documented role_aliases entry`,
          );
        }
      }
    }
  }

  // Deprecated spellings must not reappear anywhere in the core.
  const deprecated = [/(?<![-\w])telemetry-collector/, /vue-capacitor-frontend-specialist/];
  const scanned = ['SKILL.md', 'protocol.md', ...policyFiles.map((f) => `policies/${f}`), ...workflowFiles.map((f) => `workflows/${f}`), 'registries/agent-roles.json', 'registries/routing-matrix.json', 'registries/task-mappings.json', 'registries/preferred-tools.json', 'adapters/agents.mjs'];
  for (const relative of scanned) {
    for (const pattern of deprecated) assert.doesNotMatch(read(relative), pattern, `${relative} uses a deprecated role spelling`);
  }
});

// ---------------------------------------------------------------- class 6
test('coherence 6: risk-floor areas are one prose row per registry key, same names', () => {
  const floors = json('registries/routing-matrix.json').risk_floors;
  const routingText = read('policies/routing.md');
  const section = routingText.slice(routingText.indexOf('## Risk floors'), routingText.indexOf('## Agent defaults'));
  const rows = [...section.matchAll(/^\| `([a-z0-9-]+)` \|/gm)].map((match) => match[1]);
  assert.deepEqual(rows, Object.keys(floors), 'the Risk floors table must have one row per registry key, in registry order');
  for (const [area, floor] of Object.entries(floors)) {
    const row = section.split('\n').find((line) => line.startsWith(`| \`${area}\` |`));
    const cells = row.split('|').map((cell) => cell.trim());
    assert.equal(cells[2], floor.implementation.replace('-', '–'), `${area} implementation floor drifted`);
    assert.equal(cells[3], floor.review === null ? '—' : floor.review, `${area} review floor drifted`);
    assert.equal(cells[4], floor.independent_review ? 'yes' : 'no', `${area} independent-review flag drifted`);
  }
});

// ---------------------------------------------------------------- class 7
const GATE_LABELS = [
  '**G0** Plan Approved',
  '**G1** Evidence / Requirements Complete',
  '**G2** Hypothesis / Design Valid',
  '**G3** Test RED',
  '**G4** Build GREEN',
  '**G5** Review PASS',
  '**G6** Verification Complete',
];

test('coherence 7: gate labels G0-G6 are worded identically in protocol, verification and every workflow', () => {
  const protocolText = read('protocol.md');
  for (const label of GATE_LABELS) assert.ok(protocolText.includes(label), `protocol.md is missing the gate label "${label}"`);

  const verificationText = read('policies/verification.md');
  for (const label of GATE_LABELS.slice(3)) assert.ok(verificationText.includes(label), `policies/verification.md is missing "${label}"`);

  for (const file of workflowFiles) {
    const text = read(`workflows/${file}`);
    for (const label of GATE_LABELS) assert.ok(text.includes(label), `workflows/${file} is missing the gate label "${label}"`);
  }
});

// ---------------------------------------------------------------- class 9
test('coherence 9: every CLI flag in README exists in a usage string, and vice versa', async () => {
  // The README and the reference it links to document the CLI together.
  const readme = `${read('README.md')}\n${read('docs/REFERENCE.md')}`;
  const cliOptions = read('bin/cli-options.mjs');
  const routeUsage = read('bin/route.mjs');
  const attribution = read('bin/attribution-check.mjs');
  const unified = read('bin/llm-orchestrator.mjs');
  const modelsDiscover = read('bin/discover-models.mjs');
  const modelsReport = read('bin/model-thinking-report.mjs');
  const runUsage = read('bin/run.mjs');
  const gateUsage = read('bin/gate.mjs');
  const doctorUsage = read('bin/doctor.mjs').match(/return 'Usage: doctor[^']*'/)[0];
  const learningUsage = `${read('bin/budget.mjs')}\n${read('bin/strategy.mjs')}\n${read('bin/tools.mjs')}\n${read('bin/dispatch.mjs')}\n${read('bin/todo.mjs')}`;
  const usageText = `${learningUsage}\n${cliOptions}\n${routeUsage}\n${attribution}\n${unified}\n${modelsDiscover}\n${modelsReport}\n${runUsage}\n${gateUsage}\n${doctorUsage}`;

  const readmeFlags = new Set([...readme.matchAll(/(?<![\w-])--[a-z][a-z0-9-]+/g)].map((match) => match[0]));
  const ignored = new Set(['--test', '--pure', '--no-data']);
  for (const flag of readmeFlags) {
    if (ignored.has(flag)) continue;
    assert.ok(usageText.includes(flag), `README documents ${flag} but no CLI accepts it`);
  }

  const usageFlags = new Set();
  const modelsHelp = unified.slice(unified.indexOf('const MODELS_HELP'), unified.indexOf('async function forward'));
  for (const source of [cliOptions.slice(cliOptions.indexOf('export function usage')), routeUsage.slice(routeUsage.indexOf('const USAGE'), routeUsage.indexOf('const VALUED')), modelsHelp]) {
    for (const match of source.matchAll(/(?<![\w-])--[a-z][a-z0-9-]+/g)) usageFlags.add(match[0]);
  }
  const undocumented = ['--help'];
  for (const flag of usageFlags) {
    if (undocumented.includes(flag)) continue;
    assert.ok(readme.includes(flag), `CLI accepts ${flag} but the README never documents it`);
  }

  const { stdout } = await execFileAsync(process.execPath, [root + 'bin/llm-orchestrator.mjs', '--help']);
  for (const subcommand of ['install', 'uninstall', 'doctor', 'render', 'route', 'models', 'run', 'budget', 'strategy', 'gate', 'check', 'init']) {
    assert.ok(stdout.includes(subcommand), `--help does not list ${subcommand}`);
  }
});

// ---------------------------------------------------------------- class 10
test('coherence 10: SKILL.md references every policy file and every referenced policy exists', () => {
  const skill = read('SKILL.md');
  const referenced = new Set([...skill.matchAll(/\(policies\/([a-z-]+\.md)\)/g)].map((match) => match[1]));
  assert.deepEqual([...referenced].sort(), [...policyFiles].sort(), 'SKILL.md policy references and policies/ drifted');

  const table = skill.slice(skill.indexOf('## Which policy to read, when'));
  for (const file of policyFiles) {
    assert.ok(table.includes(`policies/${file}`), `SKILL.md "Which policy to read, when" has no row for ${file}`);
    assert.ok(existsSync(root + `policies/${file}`));
  }
});

// `dispatch --phase` takes registry names only, so each workflow table has to show them.
test('every workflow table names the phases `dispatch --phase` accepts', () => {
  const flows = json('registries/routing-matrix.json').task_flows;
  for (const entry of json('registries/task-mappings.json').task_types) {
    const table = read(entry.workflow).split('## Roles and routing by phase')[1].split('\n## ')[0];
    const [header, , ...rows] = table.split('\n').filter((line) => line.startsWith('|')).map((line) => line.split('|').slice(1, -1).map((cell) => cell.trim()));
    assert.equal(header.at(-1), '`dispatch --phase`', entry.workflow);
    for (const row of rows) assert.match(row.at(-1), /^(`[a-z_]+`(, `[a-z_]+`)*|—)$/, `${entry.workflow}: ${row[0]}`);
    const named = new Set(rows.flatMap((row) => [...row.at(-1).matchAll(/`([a-z_]+)`/g)].map((match) => match[1])));
    assert.deepEqual([...named].sort(), flows[entry.type].phases.map(({ phase }) => phase).sort(), entry.workflow);
  }
});

test('coherence 11: the review streak names real roles and task types, and its thresholds agree across registries', () => {
  const roles = new Set(json('registries/agent-roles.json').roles.map((role) => role.id));
  const matrix = json('registries/routing-matrix.json').review_streak;
  const learning = json('registries/learning.json').review_streak;
  for (const role of matrix.implementer_roles) assert.ok(roles.has(role), `review_streak.implementer_roles names ${role}, which is not a role`);
  for (const type of matrix.task_types) assert.ok(json('registries/routing-matrix.json').task_flows[type], `review_streak.task_types names ${type}, which has no flow`);
  assert.deepEqual(Object.keys(matrix.steps).sort(), ['escalate_at', 'user_decides_at'], 'the steps are keyed by the learning.json thresholds');
  assert.ok(learning.escalate_at < learning.user_decides_at, 'the user decides after the escalation, not before');
  assert.ok(!matrix.implementer_roles.includes('test-engineer') && !matrix.implementer_roles.includes('code-reviewer'), 'the test-engineer and the reviewer are not implementers');
});

test('coherence 12: every gate check `tools skip` waives is listed wherever the gate checks are (schema, tools usage, REFERENCE, the skip refusal)', async () => {
  const { GATE_CHECKS } = await import('../lib/tool-use.mjs');
  const { denialFor } = await import('../lib/flow-gate.mjs');
  const ledger = json('schemas/flow-ledger.schema.json');
  const runWaived = ledger.$defs.run.properties.waived.items.enum;
  const codeRun = ledger.$defs.session.properties.code_run.properties.waived.items.enum;
  const reference = /For a gate check \(([^)]*)\)/.exec(read('docs/REFERENCE.md').replace(/\n\s*/g, ' '))?.[1] ?? '';
  const tools = read('bin/tools.mjs');
  const refusal = denialFor('llm-orchestrator', 'skip_needs_user');
  for (const id of GATE_CHECKS) {
    assert.ok(runWaived.includes(id), `$defs.run.waived lacks ${id}`);
    assert.ok(codeRun.includes(id), `$defs.session.code_run.waived lacks ${id}`);
    assert.ok(reference.includes(`\`${id}\``), `docs/REFERENCE.md's gate-check list lacks \`${id}\``);
    assert.ok(tools.includes(`"${id}"`), `bin/tools.mjs usage lacks "${id}"`);
    assert.ok(refusal.includes(`\`${id}\``), `the skip_needs_user refusal lacks \`${id}\``);
  }
});

test('coherence 13: the money areas of the definition of done are risk-floor areas of the routing matrix', async () => {
  const { MONEY_AREAS } = await import('../lib/done-definition.mjs');
  const floors = json('registries/routing-matrix.json').risk_floors;
  for (const area of MONEY_AREAS) assert.ok(floors[area], `MONEY_AREAS names ${area}, which is no risk_floors area`);
  assert.ok(MONEY_AREAS.includes('payments'));
});

test('every money area of MONEY_AREAS has a word of the money table, or a documented reason why not', async () => {
  const { MONEY_AREAS, MONEY_WORD_TABLE } = await import('../lib/done-definition.mjs');
  // An area whose words are deliberately not in the path table: the area -> the reason. Empty today.
  const NO_WORD = {};
  for (const area of MONEY_AREAS) {
    const words = area.toLowerCase().split('-');
    const row = MONEY_WORD_TABLE.find((entry) => words.some((word) => entry.forms.includes(word)));
    assert.ok(row || typeof NO_WORD[area] === 'string', `money area ${area}: no table row carries one of its words (${words.join(', ')}) and no reason is documented`);
  }
  assert.ok(MONEY_WORD_TABLE.some((entry) => entry.word === 'entitlement'), 'the entitlement area and the entitlement word agree');
});
