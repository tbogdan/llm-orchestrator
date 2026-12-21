// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// One vocabulary for every entry point (audit of 9 Dec, writer 1: C1–C5, C7–C11, F1). Task types, phases, roles, areas,
// risks and harnesses are read the same way by `route`, `dispatch`, `strategy`, `budget` and the gate's credit, and every
// refusal names the values that are accepted. Commands run in temporary projects with their own home and state root.
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { parseOptions } from '../bin/cli-options.mjs';
import { run as route } from '../bin/route.mjs';
import { loadLearning } from '../lib/budget.mjs';
import { parseRoutingCalls, parseRunArgs } from '../lib/flow-gate.mjs';
import { cheapSeatExemption, classify, loadMatrix, parsePair, TASK_TYPES } from '../lib/router.mjs';
import { validateSignature } from '../lib/strategy-store.mjs';
import { fixture } from './dispatch-fixture.mjs';

const matrix = loadMatrix();
const learning = loadLearning();
const REGISTRY = JSON.parse(readFileSync(new URL('../registries/agent-roles.json', import.meta.url), 'utf8')).roles;
const ROLE_IDS = REGISTRY.map((role) => role.id);
const WRITERS = REGISTRY.filter((role) => role.permission_profile === 'RW').map((role) => role.id);
const REVIEWERS = ['code-reviewer', 'adversarial-skeptic'];
const AREAS = Object.keys(matrix.risk_floors);
const RISKS = Object.keys(matrix.risk_to_review_floor);
const TIERS = ['W', 'S', 'X', 'F'];
const LEVELS = ['T0', 'T1', 'T2', 'T3', 'T4', 'T5'];
const vocabulary = () => import('../lib/vocabulary.mjs');

/** `pair` is not below `floor`: tier and thinking level both at least the floor's. */
const notBelow = (pair, floor) => {
  if (!floor) return true;
  const a = parsePair(pair);
  const b = parsePair(floor);
  return TIERS.indexOf(a.tier) >= TIERS.indexOf(b.tier) && LEVELS.indexOf(a.level) >= LEVELS.indexOf(b.level);
};
const routes = (argv) => { try { JSON.parse(route([...argv, '--json'])); return null; } catch (error) { return error.message; } };
const routesOk = (task, phase, extra = []) => routes(['--task', task, '--phase', phase, ...extra]);

// ------------------------------------------------------------------ C1, C2: one normalisation

test('C1: route accepts any case, hyphen or underscore and the common names of a phase where the flow has one', () => {
  const accepted = [
    ['FEATURE', 'implement', 'implementation'], ['FEATURE', 'Implementation', 'implementation'], ['FEATURE', 'IMPLEMENTATION', 'implementation'],
    ['FEATURE', 'build', 'implementation'], ['FEATURE', 'execute', 'implementation'], ['FEATURE', 'test', 'tdd'], ['FEATURE', 'Plan / design', 'plan'],
    ['FEATURE', 'planning', 'plan'], ['FEATURE', 're-review', 're_review'], ['FEATURE', 'Re-Review', 're_review'],
    ['BUG_FIX', 'test', 'regression_test'], ['BUG_FIX', 'implement', 'fix'], ['BUG_FIX', 'regression-test', 'regression_test'],
    ['INVESTIGATION', 'evidence', 'evidence_collection'], ['INVESTIGATION', 'investigate', 'evidence_collection'],
    ['RESEARCH', 'research', 'source_collection'], ['RESEARCH', 'source', 'source_collection'], ['REFACTOR', 'test', 'verification'],
    ['CONFIG', 'implement', 'change'], ['INCIDENT', 'test', 'verify'], ['DEPLOY', 'pre-checks', 'pre_checks'],
  ];
  for (const [task, phase, canonical] of accepted) {
    assert.equal(routesOk(task, phase), null, `${task} ${phase}`);
    assert.equal(classify({ task_type: task, phase }).phase, canonical, `${task} ${phase}`);
  }
});

test('C1: a phase the flow has no obvious match for is refused with the phases that exist and the roles each one seats', () => {
  const message = routesOk('DEPLOY', 'build');
  assert.match(message, /Valid phases: pre_checks, smoke, soak/);
  assert.match(message, /pre_checks: test-engineer/);
  assert.match(message, /soak: production-telemetry-collector/);
});

test('C2: dispatch and strategy take every spelling `run start` takes for a task type', async (t) => {
  const f = await fixture(t);
  for (const type of ['bugfix', 'bug-fix', 'Bug_Fix', 'fix', 'release', 'feature']) {
    const phase = /fix/i.test(type) ? 'fix' : type === 'release' ? 'smoke' : 'implementation';
    const role = type === 'release' ? 'test-engineer' : 'backend-fixer';
    const result = f.dispatch(['--task-type', type, '--phase', phase, '--role', role, '--area', 'none']);
    assert.equal(result.status, 0, `${type}: ${result.stderr}`);
    const decided = f.run('strategy.mjs', ['decide', '--task-type', type, '--phase', phase, '--json']);
    assert.equal(decided.status, 0, `${type}: ${decided.stderr}`);
  }
});

// ------------------------------------------------------------------ C3: refusals name the valid values

test('C3: dispatch keeps the whole refusal, and every rejected value comes back with the accepted ones', async (t) => {
  const f = await fixture(t);
  const cases = [
    [['--task-type', 'FROB', '--phase', 'plan'], TASK_TYPES],
    [['--task-type', 'FEATURE', '--phase', 'implementation', '--role', 'backend-fixer', '--area', 'billing'], AREAS],
    [['--task-type', 'FEATURE', '--phase', 'implementation', '--role', 'backend-fixer', '--area', 'none', '--risk', 'extreme'], RISKS],
    [['--task-type', 'FEATURE', '--phase', 'implementation', '--role', 'backend-fixer', '--area', 'none', '--complexity', 'HIGH'], ['SIMPLE', 'MODERATE', 'COMPLEX', 'CRITICAL']],
    [['--task-type', 'FEATURE', '--phase', 'frobnicate', '--role', 'backend-fixer', '--area', 'none'], matrix.task_flows.FEATURE.phases.map((entry) => entry.phase)],
  ];
  for (const [args, values] of cases) {
    const result = f.dispatch(args);
    assert.equal(result.status, 1, args.join(' '));
    for (const value of values) assert.ok(result.stderr.includes(value), `${args.join(' ')}: ${value} missing from ${result.stderr}`);
  }
  const harness = f.run('dispatch.mjs', ['--task-type', 'FEATURE', '--phase', 'implementation', '--role', 'backend-fixer', '--area', 'none', '--harness', 'vim', '--dry-run']);
  assert.equal(harness.status, 1);
  for (const name of ['claude', 'codex', 'opencode', 'kilo']) assert.ok(harness.stderr.includes(name), harness.stderr);
  // route's own area refusal names the areas too.
  const area = routes(['--task', 'FEATURE', '--phase', 'implementation', '--area', 'billing']);
  for (const name of AREAS) assert.ok(area.includes(name), area);
});

// ------------------------------------------------------------------ C4: roles

test('C4: roles are read in any case; a role that is not a package role is routed with one note naming the package roles; built-in names stay accepted', async (t) => {
  assert.equal(classify({ task_type: 'FEATURE', phase: 'implementation', role: 'Backend-Fixer' }).pair, classify({ task_type: 'FEATURE', phase: 'implementation', role: 'backend-fixer' }).pair);
  assert.equal(classify({ task_type: 'FEATURE', phase: 'explore', role: 'Explore' }).pair, classify({ task_type: 'FEATURE', phase: 'explore', role: 'explore' }).pair);
  for (const role of ['llm-orchestrator:backend-fixer', 'llm-orchestrator-backend-fixer', 'generalist', 'Generalist', 'explorer', 'worker', 'default']) {
    assert.equal(routesOk('FEATURE', 'implementation', ['--role', role]), null, role);
  }
  // Projects map roles to their own agents (review 13/14): a project's or another plugin's agent is not refused.
  const { readDispatch } = await vocabulary();
  for (const role of ['synthesizer', 'verifier', 'Explore-writer', 'api-builder', 'feature-dev:code-reviewer']) {
    assert.equal(routesOk('FEATURE', 'implementation', ['--role', role]), null, role);
    const { problems, notes } = readDispatch({ role });
    assert.deepEqual(problems, [], role);
    assert.equal(notes.length, 1, role);
    for (const id of ROLE_IDS) assert.ok(notes[0].includes(id), `${role}: ${id} missing`);
  }
  const f = await fixture(t);
  const routed = f.dispatch(['--task-type', 'FEATURE', '--phase', 'implementation', '--role', 'synthesizer', '--area', 'none']);
  assert.equal(routed.status, 0, routed.stderr);
  assert.match(routed.stderr, /role synthesizer is unknown to the package.*backend-fixer/);
});

test('C4: every role a workflow table names is a registered role', () => {
  const directory = fileURLToPath(new URL('../workflows/', import.meta.url));
  const unknown = [];
  for (const name of readdirSync(directory).filter((file) => file.endsWith('.md'))) {
    const lines = readFileSync(`${directory}${name}`, 'utf8').split('\n');
    const header = lines.findIndex((line) => /^\| Phase \| Roles \|/.test(line));
    if (header === -1) continue;
    for (const line of lines.slice(header + 2)) {
      if (!line.startsWith('|')) break;
      const cell = line.split('|')[2].replace(/\([^)]*\)/g, '');
      for (const part of cell.split(/,|\//)) {
        const word = part.trim().split(/\s+/)[0];
        if (word && !ROLE_IDS.includes(word)) unknown.push(`${name}: ${word}`);
      }
    }
  }
  assert.deepEqual(unknown, []);
});

// ------------------------------------------------------------------ the class-level invariant

const PHASE_NAMES = [...new Set([
  ...Object.values(matrix.task_flows).flatMap((flow) => flow.phases.map((entry) => entry.phase)), 'explore',
  ...Object.keys(learning.advisor.phase_aliases), ...learning.advisor.extra_phases, ...learning.advisor.decision_phases,
  'implement', 'Implementation', 're-review', 'Plan / design', 'test', 'build', 'execute', 'investigate', 'planning', 'source', 'research',
  'evidence', 'verify', 'validate', 'challenge', 'cleanup', 'frobnicate',
])];
const ROLE_NAMES = [...ROLE_IDS, ...ROLE_IDS.map((id) => `llm-orchestrator:${id}`), 'Backend-Fixer', 'Explore', 'generalist', 'explorer', 'worker', 'synthesizer'];
const TYPE_NAMES = [...TASK_TYPES, 'bugfix', 'Bug-Fix', 'release', 'feature', 'frob'];

// `strategy` also takes any phase a card's class could always name (CONFIG `plan`, as v1.12.21 did): it accepts every
// call route accepts, and may accept more.
test('invariant: for every task type, phase name and role, route and the gate credit accept or refuse alike, strategy accepts whatever route does, and every refusal names the valid values', async () => {
  const { canonicalTaskType } = await vocabulary();
  const disagreements = [];
  const unnamed = [];
  for (const type of TYPE_NAMES) {
    const canonical = canonicalTaskType(type);
    const phases = canonical ? matrix.task_flows[canonical].phases.map((entry) => entry.phase) : [];
    for (const phase of PHASE_NAMES) {
      for (const role of ROLE_NAMES) {
        const refusal = routes(['--task', type, '--phase', phase, '--role', role]);
        const strategy = validateSignature({ task_type: type, phase, role }).join('\n') || null;
        const credit = parseRoutingCalls(`llm-orchestrator dispatch --task-type '${type}' --phase '${phase}' --role '${role}' --area none`).spend === 1;
        if ((!refusal && strategy) || Boolean(refusal) === credit) disagreements.push(`${type}/${phase}/${role}: route ${refusal ? 'refuses' : 'accepts'}, strategy ${strategy ? 'refuses' : 'accepts'}, gate ${credit ? 'credits' : 'does not credit'}`);
        if (refusal) {
          const names = (list) => list.length > 0 && list.every((value) => refusal.includes(value));
          if (!names(TASK_TYPES) && !names(phases) && !names(ROLE_IDS)) unnamed.push(`${type}/${phase}/${role}: ${refusal.split('\n')[0]}`);
        }
      }
    }
  }
  assert.deepEqual(disagreements.slice(0, 20), [], `${disagreements.length} disagreements`);
  assert.deepEqual(unnamed.slice(0, 20), [], `${unnamed.length} refusals without the valid values`);
});

// ------------------------------------------------------------------ C5: floors

test('invariant (C5): no writer below the area implementation floor and no reviewer below the review floor, in any phase', () => {
  const below = [];
  // Writer seats skipped because a cheap-seat exemption (cheapSeatExemption) matched them: the only skips in this invariant.
  const skipped = new Set();
  for (const task_type of TASK_TYPES) {
    for (const { phase } of matrix.task_flows[task_type].phases) {
      for (const [area, floor] of Object.entries(matrix.risk_floors)) {
        for (const options of [{}, { cheap_read_only: true }, { profile: 'economy', cheap_read_only: true }]) {
          // A re-review on security or auth sits one thinking level below the first review, never below the implementation floor.
          let reviewFloor = floor.review;
          if (phase === 're_review' && ['security', 'auth'].includes(area) && reviewFloor) {
            const first = parsePair(reviewFloor);
            reviewFloor = `${first.tier} ${LEVELS[LEVELS.indexOf(first.level) - 1]}`;
          }
          for (const role of WRITERS) {
            const routed = classify({ task_type, phase, role, area, ...options });
            const exempt = cheapSeatExemption({ task_type, phase, role, area }, matrix);
            if (exempt) { skipped.add(JSON.stringify(exempt)); continue; }
            // A writer seated in a review phase reviews: the review floor holds that seat.
            const held = routed.review_seat ? reviewFloor : floor.implementation;
            if (!notBelow(routed.pair, held)) below.push(`writer ${task_type}/${phase}/${role}/${area} ${JSON.stringify(options)}: ${routed.pair} < ${held}`);
          }
          for (const role of REVIEWERS) {
            const routed = classify({ task_type, phase, role, area, ...options });
            if (!notBelow(routed.pair, reviewFloor)) below.push(`reviewer ${task_type}/${phase}/${role}/${area} ${JSON.stringify(options)}: ${routed.pair} < ${reviewFloor}`);
          }
        }
      }
    }
  }
  assert.deepEqual(below.slice(0, 20), [], `${below.length} seats below their floor`);
  // The skips are exactly the registry's exemption for mechanical steps (FEATURE, area floor S T2 or lower): no other entry
  // and no other seat is excused from the floor.
  const mechanical = matrix.cheap_seat_exemptions.find((entry) => entry.task_type === 'FEATURE' && entry.phase === 'mechanical');
  assert.ok(mechanical, 'the registry carries the FEATURE mechanical exemption');
  assert.ok(skipped.size > 0, 'the exemption applies to some writer seat');
  assert.deepEqual([...skipped], [JSON.stringify(mechanical)]);
});

test('C5: the reported seat: a code-simplifier in FEATURE mechanical on payments is priced at the implementation floor; read-only roles keep the non-writing one', () => {
  assert.equal(classify({ task_type: 'FEATURE', phase: 'mechanical', role: 'code-simplifier', area: 'payments' }).pair, matrix.risk_floors.payments.implementation);
  assert.equal(classify({ task_type: 'REFACTOR', phase: 'mechanical_steps', role: 'backend-fixer', area: 'payments' }).pair, matrix.risk_floors.payments.implementation);
  assert.equal(classify({ task_type: 'BUG_FIX', phase: 'reproduce', role: 'route-data-flow-tracer', area: 'payments', cheap_read_only: true }).pair, matrix.risk_floors.payments.non_writing);
  const refactor = readFileSync(new URL('../workflows/refactor.md', import.meta.url), 'utf8');
  assert.doesNotMatch(refactor, /money or security areas \|[^\n]*\| `review` \|/);
});

// ------------------------------------------------------------------ C7: documented commands

test('C7: the documented install, dispatch and doctor commands run as written', async (t) => {
  const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');
  const reference = readFileSync(new URL('../docs/REFERENCE.md', import.meta.url), 'utf8');
  const installs = [...readme.matchAll(/`npx llm-orchestrator (install [^`]+)`/g)].map((match) => match[1].split(/\s+/).slice(1));
  assert.ok(installs.length >= 4);
  for (const args of installs) assert.doesNotThrow(() => parseOptions(args, 'install'), args.join(' '));

  const f = await fixture(t);
  const dispatch = reference.match(/### One command before every dispatch\s+```bash\nllm-orchestrator (dispatch [^\n]+)/)[1].split(/\s+/).slice(1);
  const ran = f.run('dispatch.mjs', [...dispatch, '--harness', 'claude', '--project', f.project]);
  assert.equal(ran.status, 0, ran.stderr);

  const doctor = reference.match(/`(doctor [^`]*--domain FRONTEND[^`]*)`/)[1].split(/\s+/).slice(1);
  const checked = f.run('doctor.mjs', doctor, { CLAUDE_PROJECT_DIR: f.project });
  assert.notEqual(checked.status, 2, checked.stderr);
  assert.doesNotMatch(checked.stderr, /^Usage/);
});

// ------------------------------------------------------------------ C8: harness names

test('C8: claude-code and any case name the same harness as claude everywhere; Codex in any case gets its prompts', async (t) => {
  const project = '/tmp/c8-project';
  const claude = parseOptions(['--project', project, '--harness', 'claude'], 'install');
  for (const name of ['claude-code', 'Claude', 'CLAUDE_CODE']) {
    const named = parseOptions(['--project', project, '--harness', name], 'install');
    assert.deepEqual(named.harnesses, ['claude'], name);
    assert.equal(named.skillsRoot, claude.skillsRoot, name);
  }
  assert.ok(parseOptions(['--project', project, '--harness', 'Codex'], 'install').codexPromptsRoot);
  assert.throws(() => parseOptions(['--project', project, '--harness', 'vim'], 'install'), /codex.*claude.*opencode.*kilo/);
  assert.equal(routesOk('FEATURE', 'implementation', ['--harness', 'claude-code']), null);
  assert.equal(routesOk('FEATURE', 'implementation', ['--harness', 'Claude']), null);
  const f = await fixture(t);
  const ran = f.run('dispatch.mjs', ['--task-type', 'FEATURE', '--phase', 'implementation', '--role', 'backend-fixer', '--area', 'none', '--harness', 'claude-code', '--dry-run', '--json', '--project', f.project]);
  assert.equal(ran.status, 0, ran.stderr);
  assert.equal(JSON.parse(ran.stdout).dispatch.harness, 'claude');
  const doctor = f.run('doctor.mjs', ['--project', f.project, '--harness', 'Claude-Code']);
  assert.notEqual(doctor.status, 2, doctor.stderr);
});

// ------------------------------------------------------------------ C9: a blocked seat, Kilo

test('C9: a blocked brief (no ladder, no inventory) says `no seat (<reason>)` with no model and names the models discover command; KILO detects kilo, no environment leaves the harness unnamed', async (t) => {
  const f = await fixture(t);
  const args = ['--task-type', 'FEATURE', '--phase', 'implementation', '--role', 'general', '--area', 'none', '--dry-run', '--project', f.project];
  const open = f.run('dispatch.mjs', [...args, '--harness', 'opencode']);
  assert.equal(open.status, 0, open.stderr);
  // A blocked seat (no ladder, no inventory) names no model: `no seat (<reason>)`, with the discover command.
  assert.match(open.stdout, /— no seat \(no ladder for this harness/);
  assert.match(open.stdout, /models discover --harness opencode/);
  const kilo = f.run('dispatch.mjs', [...args, '--json'], { KILO: '1' });
  assert.equal(JSON.parse(kilo.stdout).dispatch.harness, 'kilo');
  assert.equal(JSON.parse(kilo.stdout).dispatch.role, 'generalist');
  const none = f.run('dispatch.mjs', [...args, '--json']);
  assert.equal(JSON.parse(none.stdout).dispatch.harness, null);
});

// ------------------------------------------------------------------ C10: smaller dead ends

test('C10: --area none in route and strategy decide; unknown options name the flag; doctor lists valid values; --shards must be a number', async (t) => {
  assert.equal(routesOk('FEATURE', 'implementation', ['--area', 'none']), null);
  const f = await fixture(t);
  const decided = f.run('strategy.mjs', ['decide', '--task-type', 'FEATURE', '--phase', 'implementation', '--area', 'none', '--json']);
  assert.equal(decided.status, 0, decided.stderr);
  assert.throws(() => parseOptions(['--project', '/tmp/x', '--harnes', 'claude'], 'install'), /Unknown option --harnes/);
  const doctor = f.run('doctor.mjs', ['--project', f.project, '--harness', 'claude', '--task', 'frob']);
  assert.match(doctor.stderr, /--task.*frob/);
  assert.match(doctor.stderr, /feature/);
  const phase = f.run('doctor.mjs', ['--project', f.project, '--harness', 'claude', '--phase', 'frob']);
  assert.match(phase.stderr, /--phase.*plan.*build.*verify/);
  assert.equal(parseRunArgs(['start', '--type', 'FEATURE', '--shards', 'two']), null);
  assert.equal(parseRunArgs(['start', '--type', 'FEATURE', '--shards', '2']).shards, 2);
  const shards = f.run('run.mjs', ['start', '--type', 'FEATURE', '--shards', 'two']);
  assert.equal(shards.status, 1);
  assert.match(shards.stderr, /--shards/);
  const equals = f.dispatch(['--task-type=FEATURE', '--phase=implementation', '--role=backend-fixer', '--area=none']);
  assert.equal(equals.status, 0, equals.stderr);
});

// ------------------------------------------------------------------ C11: explore for the read-only evidence roles

test('C11: the explore phase serves the read-only evidence roles too, never a reviewer, whose refusal names the phase to use', () => {
  const cheap = matrix.task_flows.RESEARCH.phases.find((entry) => entry.phase === 'source_collection').pair;
  for (const task_type of TASK_TYPES) {
    for (const role of ['route-data-flow-tracer', 'production-telemetry-collector', 'llm-orchestrator:route-data-flow-tracer']) {
      const routed = classify({ task_type, phase: 'explore', role, cheap_read_only: true });
      assert.equal(routed.review_seat, false);
      assert.ok(notBelow(routed.pair, cheap), `${task_type} ${role} ${routed.pair}`);
      assert.equal(classify({ task_type, phase: 'explore', role, area: 'payments', cheap_read_only: true }).pair, matrix.risk_floors.payments.non_writing);
    }
    for (const role of REVIEWERS) {
      assert.throws(() => classify({ task_type, phase: 'explore', role }), (error) => /--phase (review|adversarial_review|corroboration|verify|smoke)/.test(error.message), `${task_type} ${role}`);
    }
  }
});

// ------------------------------------------------------------------ F1: the gate credits what the CLI accepts

test('F1: the gate gives no credit for a dispatch the CLI refuses, and credits the spellings it accepts', () => {
  const credit = (command) => parseRoutingCalls(command).spend;
  for (const refused of [
    'llm-orchestrator dispatch --task-type FEATURE --phase frobnicate --role backend-fixer --area none',
    'llm-orchestrator dispatch --task-type FROB --phase implementation --role backend-fixer --area none',
    'llm-orchestrator dispatch --task-type FEATURE --phase implementation --role backend-fixer --area billing',
    'llm-orchestrator dispatch --task-type FEATURE --phase explore --role backend-fixer --area none',
    'llm-orchestrator dispatch --task-type FEATURE --phase implementation --role backend-fixer --area none --risk extreme',
    'llm-orchestrator dispatch --task-type FEATURE --role backend-fixer --area none',
  ]) assert.equal(credit(refused), 0, refused);
  for (const accepted of [
    'llm-orchestrator dispatch --task-type bugfix --phase fix --role backend-fixer --area none',
    'llm-orchestrator dispatch --task-type FEATURE --phase Implementation --role Backend-Fixer --area Payments',
    'llm-orchestrator dispatch --task-type FEATURE --phase "$PHASE" --role backend-fixer --area none',
    'llm-orchestrator dispatch --task-type=FEATURE --phase=implementation --role=backend-fixer --area=none',
    'llm-orchestrator dispatch --task-type FEATURE --phase implementation --role synthesizer --area none',
    'llm-orchestrator dispatch --task-type FEATURE --phase implementation --role general-purpose --area none',
  ]) assert.equal(credit(accepted), 1, accepted);
  // An area in another case is the area: the call is not counted as one without `--area`.
  assert.equal(parseRoutingCalls('llm-orchestrator dispatch --task-type FEATURE --phase implementation --role backend-fixer --area Payments').unarea, undefined);
  assert.equal(parseRoutingCalls('llm-orchestrator dispatch --task-type FEATURE --phase implementation --role backend-fixer --area NONE').unarea, undefined);
});
