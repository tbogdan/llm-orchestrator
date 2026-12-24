// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
/**
 * Advisor, strategy cards and the frontier budget: the ledger arithmetic and
 * its locked spend, the card store's validation, matching, counters and locking,
 * and the one decision that ties them together.
 */
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdir, mkdtemp, readFile, readdir, realpath, stat, writeFile } from 'node:fs/promises';
import { readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  budgetStatus, checkDispatch, frontierFloorAreas, loadLearning, parseLedger, readDispatches, recordDispatch, repeatCount,
  signatureHash, spendDispatch,
} from '../lib/budget.mjs';
import { withFileLock } from '../lib/file-lock.mjs';
import {
  advisorBrief, advisorCommand, advisorPlan, AREAS, boundPacket, decideLearning, isDecisionPhase, LEARNING_FIELDS, PHASES,
  resolveComplexity, resolvePhase, TASK_TYPES,
} from '../lib/learning.mjs';
import { agentFiles } from '../adapters/agents.mjs';
import { planInstallation } from '../lib/installation.mjs';
import {
  addStrategy, lastExploration, listStrategies, matchStrategy, nextStatus, normalizeTags, projectScope, recordExploration,
  recordOutcome, retireStrategy, scoreCard, showStrategy, signatureKey, validateCard, validateSignature,
} from '../lib/strategy-store.mjs';
import { validate } from './schema-validator.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const CLI = join(root, 'bin', 'llm-orchestrator.mjs');
const config = loadLearning();
const T0 = Date.parse('2026-12-01T10:00:00Z');
const DAY = 24 * 60 * 60 * 1000;

const records = (...tiers) => tiers.map((entry) => (typeof entry === 'string' ? { tier: entry, kind: 'task' } : entry));
const repeat = (count, record) => Array.from({ length: count }, () => ({ ...record }));
const S = { tier: 'S', kind: 'task' };
const F = { tier: 'F', kind: 'task' };
const E = { tier: 'F', kind: 'exploration' };

const CARD = `## When
- A new endpoint mirrors an existing resource controller.

## Steps
1. When the resource has a policy class, reuse it; check the route list shows the middleware.
2. When pagination is needed, copy the cursor pattern from the sibling; check the response shape in a test.

## Traps
- Do not add a serializer; the sibling resource already has one.

## Verify
- The feature test for the endpoint passes.
`;

const temp = async (name) => realpath(await mkdtemp(join(tmpdir(), `llm-orchestrator-${name}-`)));
const schema = () => JSON.parse(readFileSync(root + 'schemas/learning.schema.json', 'utf8'));
const matrix = JSON.parse(readFileSync(root + 'registries/routing-matrix.json', 'utf8'));

// A clean environment for spawned CLIs: the session's own project must not leak in.
const cleanEnv = (extra = {}) => {
  const env = { ...process.env, ...extra };
  if (!('CLAUDE_PROJECT_DIR' in extra)) delete env.CLAUDE_PROJECT_DIR;
  return env;
};
const cli = (args, options = {}) => spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', env: cleanEnv(), ...options });
/** The same CLI, without blocking: what an orchestrator that dispatches in parallel does. */
const cliAsync = (args, options = {}) => new Promise((resolve) => {
  const child = spawn(process.execPath, [CLI, ...args], { env: cleanEnv(), ...options });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (chunk) => { stdout += chunk; });
  child.stderr.on('data', (chunk) => { stderr += chunk; });
  child.on('close', (status) => resolve({ status, stdout, stderr }));
  // A call that reads no input (`strategy outcome`) may exit before the empty input reaches it: the closed pipe is no error
  // of the call, and its exit status still says how it ended.
  child.stdin.on('error', () => {});
  child.stdin.end(options.input ?? '');
});

// ------------------------------------------------------------------ registry
test('learning.json validates against its schema, and the schema refuses a looser cap', () => {
  assert.deepEqual(validate(schema(), config), []);
  assert.equal(config.budget.frontier_share_max, 0.1);
  assert.equal(config.budget.exploration_share_max, 0.03);
  const mutated = (mutate) => {
    const copy = structuredClone(config);
    mutate(copy);
    return validate(schema(), copy);
  };
  assert.notDeepEqual(mutated((copy) => { copy.budget.frontier_share_max = 0.11; }), [], 'the frontier cap cannot be raised past 10%');
  assert.notDeepEqual(mutated((copy) => { copy.budget.exploration_share_max = 0.04; }), [], 'the exploration cap cannot be raised past 3%');
  assert.notDeepEqual(mutated((copy) => { copy.strategy.promote.helpful_per_harmful = 3; }), [], 'the removed promotion ratio is not accepted back');
  assert.notDeepEqual(mutated((copy) => { copy.strategy.min_tags = 1; }), [], 'a card always carries at least two tags');
  assert.notDeepEqual(mutated((copy) => { copy.strategy.promote.harmful_max = 1; }), [], 'promotion needs zero failures');
});

test('a ledger at the routing matrix\'s F target is full, and no ledger length lets optional F or exploration past its share', () => {
  // The matrix promises at most this share of F; a week filled to it must refuse one more.
  const target = matrix.target_distribution.F[1];
  const atTarget = [...repeat(100 - target, S), ...repeat(target, F)];
  assert.equal(checkDispatch(atTarget, F, config).allowed, false);
  // Spend greedily — every F and every exploration the check allows — at every ledger length.
  const ledger = [];
  for (let step = 0; step < 400; step += 1) {
    if (checkDispatch(ledger, E, config).allowed) ledger.push({ ...E });
    else if (checkDispatch(ledger, F, config).allowed) ledger.push({ ...F });
    else ledger.push({ ...S });
    // No line has a time, so every one is in the current week.
    const window = ledger;
    const total = Math.max(window.length, config.budget.frontier_min_denominator);
    const frontier = window.filter((record) => record.tier === 'F').length;
    const explored = window.filter((record) => record.kind === 'exploration').length;
    assert.ok(frontier / total <= 0.1 + 1e-9, `step ${step}: ${frontier} F in ${total}`);
    assert.ok(explored / Math.max(window.length, config.budget.exploration_min_denominator) <= 0.03 + 1e-9, `step ${step}: ${explored} explorations in ${window.length}`);
  }
  assert.ok(ledger.some((record) => record.kind === 'exploration') && ledger.filter((record) => record.tier === 'F').length > 20, 'the greedy run did spend');
});

test('every alias and listed phase points at a phase that exists', () => {
  for (const [alias, target] of Object.entries(config.advisor.phase_aliases)) assert.ok(PHASES.includes(target), `${alias} -> ${target}`);
  for (const phase of [...config.advisor.decision_phases, ...config.advisor.exploration_phases]) assert.ok(PHASES.includes(phase), phase);
  for (const [canonical, synonyms] of Object.entries(config.strategy.tag_synonyms)) {
    for (const synonym of synonyms) assert.ok(!(synonym in config.strategy.tag_synonyms), `${synonym} is both a synonym of ${canonical} and a canonical tag`);
  }
  assert.deepEqual(TASK_TYPES, Object.keys(matrix.task_flows));
  assert.deepEqual(AREAS, Object.keys(matrix.risk_floors));
});

// ------------------------------------------------------------------ lock
test('the file lock serialises writers and takes over a lock whose owner is gone', async () => {
  const directory = await temp('lock');
  const target = join(directory, 'counter');
  await writeFile(target, '0');
  await Promise.all(Array.from({ length: 25 }, () => withFileLock(target, async () => {
    const value = Number(await readFile(target, 'utf8'));
    await new Promise((done) => setTimeout(done, 1));
    await writeFile(target, String(value + 1));
  })));
  assert.equal(await readFile(target, 'utf8'), '25');

  // A lock left by a process that no longer exists must not block the next writer.
  const dead = spawnSync(process.execPath, ['-e', 'process.stdout.write(String(process.pid))'], { encoding: 'utf8' }).stdout;
  await mkdir(`${target}.lock`);
  await writeFile(join(`${target}.lock`, 'owner'), `${dead} abc\n`);
  assert.equal(await withFileLock(target, async () => 'ran', { waitMs: 2000 }), 'ran');
  await assert.rejects(stat(`${target}.lock`), 'the lock is released afterwards');

  // A lock held by a live process is respected until the wait runs out.
  await mkdir(`${target}.lock`);
  await writeFile(join(`${target}.lock`, 'owner'), `${process.pid} other\n`);
  await assert.rejects(withFileLock(target, async () => 'ran', { waitMs: 150 }), /locked by another process/);
});

// ------------------------------------------------------------------ budget
test('an empty ledger allows a frontier dispatch, and the cap holds in a short flow', () => {
  assert.equal(budgetStatus([], config).frontier.allowed, true);
  assert.equal(checkDispatch(records(F), F, config).allowed, true, 'two in the first twenty is 10%');
  const third = checkDispatch(records(F, F), F, config);
  assert.equal(third.allowed, false);
  assert.match(third.reason, /cap 10%/);
});

test('the frontier cap is 10% of the week\'s dispatches', () => {
  const nine = [...repeat(90, S), ...repeat(9, F)];
  assert.equal(checkDispatch(nine, F, config).allowed, true, '10 of 100 is at the cap');
  const ten = [...repeat(89, S), ...repeat(10, F)];
  assert.equal(checkDispatch(ten, F, config).allowed, false, '11 of 100 is over the cap');
});

test('only this week\'s dispatches count', () => {
  const old = [...repeat(30, { ...F, at: new Date(Date.now() - 8 * DAY).toISOString() }), ...repeat(100, S)];
  assert.equal(budgetStatus(old, config).frontier.count, 0);
  assert.equal(checkDispatch(old, F, config).allowed, true);
});

test('lower tiers are never refused, and an unknown tier or kind is invalid rather than refused', () => {
  const spent = repeat(20, F);
  assert.equal(checkDispatch(spent, { tier: 'X', kind: 'task' }, config).allowed, true);
  for (const dispatch of [{ tier: 'Z', kind: 'task' }, { tier: 'F', kind: 'whatever' }, { tier: 'S', kind: 'advisor' }]) {
    const result = checkDispatch([], dispatch, config);
    assert.equal(result.allowed, false);
    assert.equal(result.invalid, true, JSON.stringify(dispatch));
  }
});

test('a risk-floor dispatch needs an area whose floor is tier F; then it always runs and is counted', () => {
  const spent = repeat(20, F);
  assert.deepEqual(frontierFloorAreas().sort(), ['cross-system-redesign', 'major-architecture']);
  for (const area of ['major-architecture', 'cross-system-redesign']) {
    const review = checkDispatch(spent, { tier: 'F', kind: 'review-floor', area }, config);
    assert.equal(review.allowed, true, area);
    assert.match(review.reason, /counted but never refused/);
  }
  assert.equal(budgetStatus([...spent, { tier: 'F', kind: 'review-floor' }], config).frontier.count, 21);
  // No area, an unknown area and an area whose floor is below F are not a free pass.
  for (const area of [undefined, 'nope', 'auth', 'api-crud']) {
    const refused = checkDispatch(spent, { tier: 'F', kind: 'review-floor', area }, config);
    assert.equal(refused.allowed, false, String(area));
    assert.equal(refused.invalid, true);
  }
  assert.match(checkDispatch([], { tier: 'F', kind: 'review-floor' }, config).reason, /--area/);
  assert.match(checkDispatch([], { tier: 'F', kind: 'review-floor', area: 'auth' }, config).reason, /major-architecture/);
});

test('exploration is capped at 3%, needs unused frontier headroom and a gap', () => {
  assert.equal(checkDispatch(repeat(40, S), E, config).allowed, true);
  const recent = [...repeat(60, S), E, ...repeat(5, S)];
  assert.match(checkDispatch(recent, E, config).reason, /minimum gap/);
  const capped = [...repeat(20, S), E, ...repeat(20, S)];
  assert.match(checkDispatch(capped, E, config).reason, /exploration cap/);
  const busy = [...repeat(92, S), ...repeat(8, F)];
  assert.match(checkDispatch(busy, E, config).reason, /no headroom is unused/);
  const full = [...repeat(90, S), ...repeat(10, F)];
  assert.match(checkDispatch(full, E, config).reason, /frontier cap is spent/);
});

test('an exploration below the frontier tier passes the same share, headroom and gap rules', () => {
  const onX = { tier: 'X', kind: 'exploration' };
  assert.equal(checkDispatch(repeat(40, S), onX, config).allowed, true);
  assert.equal(checkDispatch(repeat(20, F), onX, config).allowed, false, 'a spent cap is not a way around the 3% gate');
  assert.match(checkDispatch([...repeat(60, S), onX, ...repeat(5, S)], onX, config).reason, /minimum gap/);
  assert.match(checkDispatch([...repeat(20, S), onX, ...repeat(20, S)], onX, config).reason, /exploration cap/);
});

test('exploration stays inside the frontier cap: it is counted as frontier', () => {
  const status = budgetStatus([...repeat(50, S), E], config);
  assert.equal(status.frontier.count, 1);
  assert.equal(status.exploration.count, 1);
});

test('the ledger stores tier, kind and hashes — never the signature or the task id', async () => {
  const project = await temp('budget');
  await recordDispatch({ project, tier: 'F', kind: 'task', signature: 'FEATURE/plan/api-crud', now: T0 }, config);
  await recordDispatch({ project, tier: 'S', kind: 'task', signature: 'FEATURE/plan/api-crud', task: 'TASK-secret-name', now: T0 + 1 }, config);
  await recordDispatch({ project, tier: 'F', kind: 'review-floor', area: 'major-architecture', now: T0 + 2 }, config);
  const text = await readFile(join(project, '.orchestrator-run', 'dispatches.jsonl'), 'utf8');
  assert.ok(!text.includes('api-crud') && !text.includes('TASK-secret-name'));
  const lines = text.trimEnd().split('\n').map((line) => JSON.parse(line));
  assert.deepEqual(Object.keys(lines[0]).sort(), ['at', 'kind', 'signature', 'tier']);
  assert.equal(lines[0].signature, signatureHash('FEATURE/plan/api-crud'));
  assert.equal(lines[1].task, signatureHash('TASK-secret-name'));
  assert.equal(lines[2].area, 'major-architecture', 'an area key is not sensitive and is stored as it is');
  assert.equal(await readFile(join(project, '.orchestrator-run', '.gitignore'), 'utf8'), '*\n');
  await assert.rejects(recordDispatch({ project, tier: 'Q' }, config));
  await assert.rejects(recordDispatch({ project, tier: 'F', kind: 'review-floor', area: 'auth' }, config));
  assert.equal((await readDispatches(project, config)).length, 3, 'a rejected dispatch appends nothing');
});

test('repeats count earlier tasks of the class, not dispatches', () => {
  const hash = signatureHash('FEATURE/implementation/api-crud');
  const of = (task) => ({ tier: 'S', kind: 'task', signature: hash, ...(task ? { task: signatureHash(task) } : {}) });
  const ledger = [of('t1'), of('t1'), of('t1'), of('t2'), { tier: 'S', kind: 'task', signature: signatureHash('other') }];
  assert.equal(repeatCount(ledger, 'FEATURE/implementation/api-crud', 't1'), 1, 'sibling shards of the current task are not a repeat');
  assert.equal(repeatCount(ledger, 'FEATURE/implementation/api-crud', 't3'), 2, 'two earlier tasks');
  assert.equal(repeatCount([of('t1'), of('t1')], 'FEATURE/implementation/api-crud', 't1'), 0);
  assert.equal(repeatCount([of(null), of(null)], 'FEATURE/implementation/api-crud', 't1'), 2, 'records without a task id each count as one');
  assert.equal(repeatCount(ledger, null, 't1'), 0);
});

test('a torn ledger line costs only itself: the record written after it is still read', async () => {
  const good = '{"at":"2026-12-01T10:00:00.000Z","tier":"F","kind":"advisor","signature":null}';
  // A record appended straight after a torn one, on the same line.
  assert.deepEqual(parseLedger(`{"tier":"S","kind":"task"}\n{"tier":"F","ki${good}\n`).map((record) => record.tier), ['S', 'F']);
  assert.deepEqual(parseLedger('not json\n\n{"tier":"W","kind":"task"}\n{"tier":"Q"}\n').map((record) => record.tier), ['W']);

  const project = await temp('torn');
  await recordDispatch({ project, tier: 'S', now: T0 }, config);
  const ledger = join(project, '.orchestrator-run', 'dispatches.jsonl');
  await writeFile(ledger, '{"tier":"F","ki', { flag: 'a' });
  await recordDispatch({ project, tier: 'F', kind: 'task', now: T0 + 1 }, config);
  const text = await readFile(ledger, 'utf8');
  assert.ok(text.endsWith('\n'));
  assert.equal(text.split('\n')[1], '{"tier":"F","ki', 'the writer starts its record on a new line');
  assert.deepEqual((await readDispatches(project, config)).map((record) => record.tier), ['S', 'F']);
});

test('spend checks and appends in one step, and appends nothing when it refuses', async () => {
  const project = await temp('spend');
  const first = await spendDispatch({ project, tier: 'F', kind: 'task', signature: 'FEATURE/plan/api-crud', task: 't1', now: T0 }, config);
  assert.equal(first.allowed, true);
  assert.equal(first.over_cap, false);
  assert.equal(first.recorded.tier, 'F');
  await spendDispatch({ project, tier: 'F', kind: 'task', now: T0 + 1 }, config);
  const third = await spendDispatch({ project, tier: 'F', kind: 'task', now: T0 + 2 }, config);
  assert.equal(third.allowed, false);
  assert.equal(third.recorded, null);
  assert.match(third.reason, /cap 10%/);
  assert.equal((await readDispatches(project, config)).length, 2);
  // A dispatch that already happened is still written down, and marked.
  const forced = await spendDispatch({ project, tier: 'F', kind: 'task', force: true, now: T0 + 3 }, config);
  assert.equal(forced.over_cap, true);
  assert.equal(forced.recorded.tier, 'F');
  assert.equal((await readDispatches(project, config)).length, 3);
  await assert.rejects(spendDispatch({ project, tier: 'F', kind: 'review-floor' }, config), /--area/);
});

// ------------------------------------------------------------------ budget CLI
test('CLI: twelve parallel spends on an empty ledger record exactly the two the cap allows', async () => {
  const project = await temp('race');
  const results = await Promise.all(Array.from({ length: 12 }, () => cliAsync(['budget', 'spend', '--tier', 'F', '--kind', 'task', '--project', project])));
  assert.deepEqual(results.map((result) => result.status).sort(), [0, 0, ...Array(10).fill(2)], results.map((result) => result.stderr).join(''));
  const refused = results.find((result) => result.status === 2);
  assert.equal(JSON.parse(refused.stdout).allowed, false);
  assert.match(refused.stderr, /cap 10%/);
  const stored = await readDispatches(project, config);
  assert.equal(stored.length, 2);
  assert.equal(budgetStatus(stored, config).frontier.count, 2);
});

test('CLI: record is spend that still writes a dispatch already made, and says it is over the cap', async () => {
  const project = await temp('record');
  for (let index = 0; index < 2; index += 1) {
    const ok = cli(['budget', 'record', '--tier', 'F', '--kind', 'task', '--project', project]);
    assert.equal(ok.status, 0, ok.stderr);
    assert.equal(JSON.parse(ok.stdout).over_cap, false);
    assert.equal(ok.stderr, '');
  }
  const over = cli(['budget', 'record', '--tier', 'F', '--kind', 'task', '--project', project]);
  assert.equal(over.status, 0);
  assert.equal(JSON.parse(over.stdout).over_cap, true);
  assert.match(over.stderr, /warning: .*over the frontier cap/);
  assert.equal((await readDispatches(project, config)).length, 3, 'nothing is silently lost');
  const check = cli(['budget', 'check', '--tier', 'F', '--kind', 'task', '--project', project]);
  assert.equal(check.status, 2);
  assert.equal(JSON.parse(check.stdout).allowed, false);
  assert.equal((await readDispatches(project, config)).length, 3, 'check is read-only');
  assert.match(cli(['budget', 'status', '--project', project]).stdout, /Frontier: 3/);
});

test('CLI: the ledger belongs to the repository root, from any directory inside it', async () => {
  const project = await temp('root');
  await mkdir(join(project, '.git'));
  await mkdir(join(project, 'sub', 'deeper'), { recursive: true });
  for (let index = 0; index < 2; index += 1) assert.equal(cli(['budget', 'spend', '--tier', 'F', '--kind', 'task'], { cwd: project }).status, 0);
  const fromSub = cli(['budget', 'check', '--tier', 'F', '--kind', 'task'], { cwd: join(project, 'sub', 'deeper') });
  assert.equal(fromSub.status, 2, 'the subdirectory sees the same spent cap');
  assert.equal(cli(['budget', 'spend', '--tier', 'S', '--project', join(project, 'sub')]).status, 0);
  assert.equal((await readDispatches(project, config)).length, 3);
  await assert.rejects(stat(join(project, 'sub', '.orchestrator-run')), 'no second ledger appears in the subdirectory');

  // The strategy scope follows the same root.
  const stateRoot = await temp('root-state');
  const added = cli(['strategy', 'add', '--task-type', 'FEATURE', '--phase', 'plan', '--area', 'api-crud', '--tags', 'rest,endpoint', '--title', 'Root card', '--file', '-', '--state-root', stateRoot], { cwd: join(project, 'sub'), input: CARD });
  assert.equal(added.status, 0, added.stderr);
  assert.equal(JSON.parse(added.stdout).scope, projectScope(project));
});

test('CLI: review-floor is not a free pass, and a tier-F implementation floor is not refused at the cap', async () => {
  const project = await temp('floor');
  for (let index = 0; index < 2; index += 1) cli(['budget', 'spend', '--tier', 'F', '--kind', 'task', '--project', project]);
  const noArea = cli(['budget', 'spend', '--tier', 'F', '--kind', 'review-floor', '--project', project]);
  assert.equal(noArea.status, 1);
  assert.match(noArea.stderr, /--area/);
  const lowFloor = cli(['budget', 'spend', '--tier', 'F', '--kind', 'review-floor', '--area', 'auth', '--project', project]);
  assert.equal(lowFloor.status, 1);
  assert.match(lowFloor.stderr, /cross-system-redesign/);
  assert.equal(cli(['budget', 'check', '--tier', 'F', '--kind', 'review-floor', '--project', project]).status, 1);
  assert.equal((await readDispatches(project, config)).length, 2);
  const floor = cli(['budget', 'spend', '--tier', 'F', '--kind', 'review-floor', '--area', 'cross-system-redesign', '--project', project]);
  assert.equal(floor.status, 0, floor.stderr);
  assert.equal(JSON.parse(floor.stdout).recorded.area, 'cross-system-redesign');
  assert.equal(cli(['budget', 'check', '--tier', 'F', '--kind', 'review-floor', '--area', 'major-architecture', '--project', project]).status, 0);
  // With the cap spent, an exploration on the tier below is refused too; an invalid tier is a usage error.
  assert.equal(cli(['budget', 'check', '--tier', 'X', '--kind', 'exploration', '--project', project]).status, 2);
  assert.equal(cli(['budget', 'spend', '--tier', 'Q', '--project', project]).status, 1);
});

// ------------------------------------------------------------------ cards
test('a well-formed card validates; the size, shape and leak rules reject the rest', () => {
  assert.deepEqual(validateCard(CARD, config), []);
  assert.deepEqual(validateCard('', config), ['the card body is empty']);
  assert.ok(validateCard(CARD.replace('## Verify', '## Check'), config).some((error) => /missing section "## Verify"/.test(error)));
  assert.ok(validateCard(CARD.replace(/^1\. .*\n2\. .*\n/m, 'Just do it well.\n'), config).some((error) => /"## Steps" has no list item/.test(error)));
  const long = `${CARD}${'- another line\n'.repeat(config.strategy.max_lines)}`;
  assert.ok(validateCard(long, config).some((error) => /maximum 60/.test(error)));
  const code = `${CARD}\n\`\`\`js\n${'x();\n'.repeat(config.strategy.max_code_lines + 1)}\`\`\`\n`;
  assert.ok(validateCard(code, config).some((error) => /finished output/.test(error)));
});

test('headings at level 2 or 3, the documented aliases and a prose Verify are accepted', () => {
  const variant = CARD
    .replace('## When', '## When to use')
    .replace('## Steps', '### Steps')
    .replace('## Verify\n- The feature test for the endpoint passes.', '## Verification\nRun the feature test for the endpoint and see it pass.');
  assert.deepEqual(validateCard(variant, config), []);
  assert.deepEqual(validateCard(CARD.replace('## Verify', '### Verify:'), config), []);
  // Still refused: a level-4 heading is not a section, an empty Verify proves nothing, prose is not a step.
  assert.ok(validateCard(CARD.replace('## Steps', '#### Steps'), config).some((error) => /missing section "## Steps"/.test(error)));
  assert.ok(validateCard(CARD.replace('- The feature test for the endpoint passes.\n', ''), config).some((error) => /"## Verify" is empty/.test(error)));
  assert.ok(validateCard(CARD.replace('- A new endpoint mirrors an existing resource controller.', 'Sometimes.'), config).some((error) => /"## When" has no list item/.test(error)));
});

test('the leak scan refuses secrets, connection strings, home paths and email addresses', () => {
  // Built by concatenation so no scanner reads this file as carrying live credentials.
  const leaks = {
    'api_key = "abcd1234efgh5678"': /credential assignment/,
    ['Use sk-' + 'abcdefghijklmnopqrstuvwx to call it']: /API key/,
    ['Stripe key sk_' + 'live_' + '4eC39HqLyjWDarjtT1zdp7dc']: /API key/,
    ['Authorization: Bearer ' + 'abcdefghij0123456789ABCDEF']: /bearer token/,
    ['aws_secret_access_key = ' + 'wJalrXUtnFEMIK7MDENGbPxRfiCYEXAMPLEKEY']: /credential assignment/,
    ['DATABASE_URL is postgres://app:' + 'hunter2pw@db.internal:5432/app']: /credentials in a URL/,
    ['github_pat_' + '11ABCDEFG0abcdefghijkl_mnopqrstuvwxyz0123456789']: /GitHub token/,
    ['ghp_' + 'abcdefghijklmnopqrstuvwxyz0123456789']: /GitHub token/,
    ['AIza' + 'SyA1234567890abcdefghijklmnopqrstuvw']: /Google API key/,
    ['AKIA' + 'IOSFODNN7EXAMPLE']: /AWS access key/,
    'Open C:\\Users\\someone\\project\\app.js': /home path/,
    'Open ~/project/app.js': /home path/,
    'Open /Users/someone/project/app.js': /home path/,
    'The checkout lives in /Users/someone': /home path/,
    'Logs are under /home/deploy': /home path/,
    'Ask owner@example.com': /email address/,
    'Ask owner@example.com: they know the schema': /email address/,
    ['password: ' + 'correcthorsebattery']: /credential assignment/,
    ['Authorization: Token ' + 'abcdefghijklmnop']: /bearer token/,
    '-----BEGIN RSA PRIVATE KEY-----': /private key/,
  };
  for (const [leak, label] of Object.entries(leaks)) {
    const errors = validateCard(`${CARD}- ${leak}\n`, config);
    assert.ok(errors.some((error) => label.test(error) && /remove it/.test(error)), `${leak} -> ${JSON.stringify(errors)}`);
  }
});

test('the leak scan lets ordinary card text through', () => {
  const harmless = [
    'Clone git@github.com:org/repo.git and run the suite',
    'CI checks out into /home/runner/work/ on the hosted runner',
    'See the card pk-auto-increment-to-uuid-backfill for the key change',
    'Send the header as Authorization: Bearer <token>',
    'Read the token from the environment: token = process.env.API_TOKEN',
    'The service listens on https://example.test:8443/health',
    'Paths under /usr/local/share are fine, and so is ~ on its own',
    'Basic internationalization is enough; Bearer authentication is handled upstream',
  ];
  for (const line of harmless) assert.deepEqual(validateCard(`${CARD}- ${line}\n`, config), [], line);
});

const SIGNATURE = { task_type: 'FEATURE', phase: 'plan', area: 'api-crud', tags: 'rest,endpoint' };

test('a rewritten card is a new revision: provisional again, counters restarted, old totals and text kept', async () => {
  const stateRoot = await temp('state');
  const project = await temp('project');
  const first = await addStrategy({ stateRoot, project, signature: SIGNATURE, title: 'Endpoint beside a resource', body: CARD, now: T0 }, config);
  assert.equal(first.status, 'provisional');
  assert.equal(first.created, true);
  for (let index = 0; index < 3; index += 1) await recordOutcome({ stateRoot, project, id: first.id, result: 'pass', now: T0 + 1 + index }, config);
  assert.equal((await showStrategy({ stateRoot, project, id: first.id })).status, 'promoted');

  const same = await addStrategy({ stateRoot, project, signature: SIGNATURE, title: 'Endpoint beside a resource', body: CARD, now: T0 + 5 }, config);
  assert.equal(same.revision, 1, 'the same text is not a new revision');
  assert.equal(same.status, 'promoted');

  const second = await addStrategy({ stateRoot, project, signature: { ...SIGNATURE, tags: 'pagination,rest' }, title: '  endpoint beside   a RESOURCE ', body: `${CARD}- Also check the cursor.\n`, now: T0 + 10 }, config);
  assert.equal(second.id, first.id);
  assert.equal(second.revision, 2);
  assert.equal(second.status, 'provisional', 'promotion was earned by the old text');
  assert.deepEqual([second.uses, second.helpful, second.harmful], [0, 0, 0]);
  assert.deepEqual(second.history, [{ revision: 1, status: 'promoted', uses: 3, helpful: 3, harmful: 0, ended_at: new Date(T0 + 10).toISOString() }]);
  assert.deepEqual(second.signature.tags, ['endpoint', 'pagination', 'rest']);
  const files = await readdir(join(stateRoot, 'strategies', first.scope));
  assert.ok(files.includes(`${first.id}.r1.md`) && files.includes(`${first.id}.r2.md`));
  assert.equal((await listStrategies({ stateRoot, project }, config)).length, 1);
});

test('titles in any script get their own id, and punctuation is part of a title', async () => {
  const stateRoot = await temp('state');
  const project = await temp('project');
  const add = (title) => addStrategy({ stateRoot, project, signature: SIGNATURE, title, body: CARD, now: T0 }, config);
  const ids = [];
  for (const title of ['日本語', '中文', 'C++ build', 'C# build', '!!!', '???']) ids.push((await add(title)).id);
  assert.equal(new Set(ids).size, ids.length, ids.join(' '));
  assert.equal((await add('Ｃ++   BUILD')).id, ids[2], 'width, case and spacing do not make a new card');
  for (const id of ids) assert.match(id, /^s-[0-9a-f]{10}$/);
});

test('an invalid card, an unknown class or too few tags is not stored', async () => {
  const stateRoot = await temp('state');
  const project = await temp('project');
  const add = (overrides, body = CARD) => addStrategy({ stateRoot, project, signature: { ...SIGNATURE, ...overrides }, title: 'x', body }, config);
  await assert.rejects(add({}, 'no sections'), /was not stored/);
  await assert.rejects(add({ tags: 'rest' }), /at least 2 tags/);
  await assert.rejects(add({ tags: '' }), /at least 2 tags/);
  await assert.rejects(add({ tags: 'paging,pagination' }), /at least 2 tags/, 'two spellings of one tag are one tag');
  await assert.rejects(add({ tags: 'rest,endpoint,cache,queue,form,docker' }), /at most 5 tags/);
  await assert.rejects(add({ task_type: 'FEAT' }), /Unknown task type: FEAT\. Task types: .*FEATURE/);
  await assert.rejects(add({ area: 'api' }), /Unknown risk-floor area: api\. Areas: .*api-crud/);
  await assert.rejects(add({ phase: 'brainstorm' }), /Unknown phase brainstorm .*Valid phases: plan/);
  assert.deepEqual(await listStrategies({ stateRoot, project }, config), []);
});

test('only the project and global scopes exist, and an index cannot point outside its directory', async () => {
  const stateRoot = await temp('state');
  const project = await temp('project');
  for (const scope of ['../../../x', 'team', '..', 'global/../../y']) {
    await assert.rejects(addStrategy({ stateRoot, project, scope, signature: SIGNATURE, title: 'x', body: CARD }, config), /scope must be project or global/, scope);
  }
  assert.deepEqual(await readdir(stateRoot), [], 'nothing was written for a refused scope');
  assert.equal((await addStrategy({ stateRoot, project, scope: 'project', signature: SIGNATURE, title: 'x', body: CARD }, config)).scope, projectScope(project));

  const card = await addStrategy({ stateRoot, scope: 'global', signature: SIGNATURE, title: 'Global', body: CARD, now: T0 }, config);
  await writeFile(join(stateRoot, 'SECRET.txt'), 'top secret');
  const indexFile = join(stateRoot, 'strategies', 'global', 'index.json');
  const index = JSON.parse(await readFile(indexFile, 'utf8'));
  for (const file of ['../../SECRET.txt', join(stateRoot, 'SECRET.txt'), 'index.json', `${card.id}.r1.md/../../../SECRET.txt`]) {
    index.cards[0].file = file;
    await writeFile(indexFile, JSON.stringify(index));
    await assert.rejects(showStrategy({ stateRoot, project, id: card.id }), /index\.json/, file);
    await assert.rejects(matchStrategy({ stateRoot, project, signature: SIGNATURE, now: T0 }, config), /index\.json/, file);
  }
});

// ------------------------------------------------------------------ store under concurrency
test('a corrupt index stops every command instead of being overwritten as empty', async () => {
  const stateRoot = await temp('state');
  const project = await temp('project');
  const card = await addStrategy({ stateRoot, project, signature: SIGNATURE, title: 'One', body: CARD, now: T0 }, config);
  await addStrategy({ stateRoot, project, signature: SIGNATURE, title: 'Two', body: CARD, now: T0 }, config);
  const directory = join(stateRoot, 'strategies', card.scope);
  const backup = JSON.parse(await readFile(join(directory, 'index.json.bak'), 'utf8'));
  assert.deepEqual(backup.cards.map((entry) => entry.title), ['One'], 'the backup is the last good index before the write');

  const torn = (await readFile(join(directory, 'index.json'), 'utf8')).slice(0, 80);
  await writeFile(join(directory, 'index.json'), torn);
  const common = ['--project', project, '--state-root', stateRoot];
  const attempts = [
    cli(['strategy', 'add', '--task-type', 'FEATURE', '--phase', 'plan', '--area', 'api-crud', '--tags', 'rest,endpoint', '--title', 'Three', '--file', '-', ...common], { input: CARD }),
    cli(['strategy', 'outcome', '--id', card.id, '--result', 'pass', ...common]),
    cli(['strategy', 'list', ...common]),
    cli(['strategy', 'decide', '--task-type', 'FEATURE', '--phase', 'plan', '--area', 'api-crud', '--tags', 'rest,endpoint', ...common]),
  ];
  for (const attempt of attempts) {
    assert.equal(attempt.status, 1);
    assert.ok(attempt.stderr.includes(join(directory, 'index.json')), attempt.stderr);
    assert.match(attempt.stderr, /index\.json\.bak/);
  }
  assert.equal(await readFile(join(directory, 'index.json'), 'utf8'), torn, 'the corrupt file is left for a person to look at');
  assert.deepEqual(JSON.parse(await readFile(join(directory, 'index.json.bak'), 'utf8')), backup);
});

test('CLI: twenty parallel adds keep twenty cards, and thirty parallel outcomes are all counted', async () => {
  const stateRoot = await temp('state');
  const project = await temp('project');
  const common = ['--project', project, '--state-root', stateRoot];
  const adds = await Promise.all(Array.from({ length: 20 }, (_, index) => cliAsync(
    ['strategy', 'add', '--task-type', 'FEATURE', '--phase', 'plan', '--area', 'api-crud', '--tags', 'rest,endpoint', '--title', `Card ${index}`, '--distinct', '--file', '-', ...common],
    { input: CARD },
  )));
  assert.deepEqual(adds.filter((result) => result.status !== 0).map((result) => result.stderr), []);
  const cards = await listStrategies({ stateRoot, project }, config);
  assert.equal(cards.length, 20);
  assert.equal(new Set(cards.map((card) => card.id)).size, 20);
  for (const card of cards) assert.ok((await showStrategy({ stateRoot, project, id: card.id })).body.includes('## Steps'));

  const { id } = cards[0];
  const outcomes = await Promise.all(Array.from({ length: 30 }, (_, index) => cliAsync(['strategy', 'outcome', '--id', id, '--result', index % 3 === 0 ? 'fail' : 'pass', ...common])));
  assert.deepEqual(outcomes.filter((result) => result.status !== 0).map((result) => result.stderr), []);
  const after = await showStrategy({ stateRoot, project, id });
  assert.deepEqual([after.uses, after.helpful, after.harmful], [30, 20, 10]);
  assert.equal((await listStrategies({ stateRoot, project }, config)).length, 20);
});

// ------------------------------------------------------------------ matching
test('tags are normalised through the vocabulary, on a card and on a task alike', () => {
  assert.deepEqual(normalizeTags('paging, REST-API ,rest'), ['pagination', 'rest']);
  assert.deepEqual(normalizeTags(['Paginate', 'restful', 'a11y', 'My Custom Tag']), ['accessibility', 'my-custom-tag', 'pagination', 'rest']);
  assert.equal(signatureKey({ task_type: 'feature', phase: 'Plan / design', area: 'api-crud', tags: 'paging,rest-api' }), 'FEATURE/plan/api-crud#pagination,rest');
});

test('matching is exact on task type, phase and area, and needs enough shared tags', () => {
  const card = { signature: { task_type: 'FEATURE', phase: 'plan', area: 'api-crud', tags: ['rest', 'endpoint'] } };
  const score = (query) => scoreCard(card, { task_type: 'FEATURE', phase: 'plan', area: 'api-crud', tags: ['rest', 'endpoint'], ...query }, config);
  assert.equal(score({}), 3, 'same phase, same area, same tags');
  assert.equal(score({ tags: ['rest', 'endpoint', 'pagination'] }), 2 + 2 / 3);
  assert.equal(score({ phase: 'Plan / design', tags: 'rest-api,endpoints' }), 3, 'a phase label and tag synonyms reach the same card');
  assert.equal(score({ task_type: 'BUG_FIX' }), null);
  assert.equal(score({ phase: 'review' }), null);
  assert.equal(score({ area: 'auth' }), null);
  assert.equal(score({ tags: ['billing', 'webhook', 'retry', 'rest'] }), null, 'one shared tag in five is not a match');
  assert.equal(score({ tags: [] }), null, 'a task without tags matches nothing');
  assert.equal(score({ tags: ['graphql', 'subscriptions', 'websocket'] }), null);
});

test('no tagless and no wildcard-only match: the reproduced wrong injections stay out', () => {
  const tagless = { signature: { task_type: 'FEATURE', phase: '*', area: 'api-crud', tags: [] } };
  assert.equal(scoreCard(tagless, { task_type: 'FEATURE', phase: 'plan', area: 'api-crud', tags: 'graphql,subscriptions,websocket' }, config), null);
  assert.equal(scoreCard(tagless, { task_type: 'FEATURE', phase: 'plan', area: 'api-crud' }, config), null);
  const broad = { signature: { task_type: 'FEATURE', phase: '*', area: '*', tags: ['api', 'endpoint'] } };
  assert.equal(scoreCard(broad, { task_type: 'FEATURE', phase: 'plan', area: 'payments', tags: 'api,stripe' }, config), null, 'one shared tag is not enough for a card that names no area');
  assert.equal(scoreCard(broad, { task_type: 'FEATURE', phase: 'plan', area: 'payments', tags: 'api,endpoint' }, config), 2, 'two shared tags are');
});

test('a signature outside the task types, areas or phases is reported with the accepted values', () => {
  assert.deepEqual(validateSignature({ task_type: 'feature', phase: 'Plan / design', area: 'api-crud', tags: 'a,b' }), []);
  assert.deepEqual(validateSignature({ task_type: 'FEATURE', phase: '*' }), []);
  assert.match(validateSignature({ task_type: 'FEAT', phase: 'plan' })[0], /Unknown task type: FEAT\. Task types: INCIDENT, FEATURE/);
  assert.match(validateSignature({ task_type: 'FEATURE', phase: 'plan', area: 'payments-webhook' })[0], /Unknown risk-floor area: payments-webhook\. Areas: .*payments/);
  assert.match(validateSignature({ task_type: 'FEATURE', phase: 'vibes' })[0], /Unknown phase vibes for task type FEATURE\. Valid phases: plan, tdd/);
});

test('match returns one card or none: project before global, retired and stale cards never', async () => {
  const stateRoot = await temp('state');
  const project = await temp('project');
  assert.equal(await matchStrategy({ stateRoot, project, signature: SIGNATURE, now: T0 }, config), null);
  const global = await addStrategy({ stateRoot, scope: 'global', signature: SIGNATURE, title: 'Global card', body: CARD, now: T0 }, config);
  const local = await addStrategy({ stateRoot, project, signature: SIGNATURE, title: 'Project card', body: CARD, now: T0 }, config);
  const match = await matchStrategy({ stateRoot, project, signature: SIGNATURE, now: T0 }, config);
  assert.equal(match.id, local.id);
  assert.equal(match.considered, 2);
  assert.ok(match.body.includes('## Steps'));
  await retireStrategy({ stateRoot, project, id: local.id, now: T0 });
  assert.equal((await matchStrategy({ stateRoot, project, signature: SIGNATURE, now: T0 }, config)).id, global.id);
  const later = T0 + (config.strategy.stale_days + 1) * DAY;
  assert.equal(await matchStrategy({ stateRoot, project, signature: SIGNATURE, now: later }, config), null, 'an unused card goes stale');
});

test('a card revised recently is not stale because its last use is old', async () => {
  const stateRoot = await temp('state');
  const project = await temp('project');
  const card = await addStrategy({ stateRoot, project, signature: SIGNATURE, title: 'Card', body: CARD, now: T0 }, config);
  await recordOutcome({ stateRoot, project, id: card.id, result: 'pass', now: T0 + 1 }, config);
  const later = T0 + 200 * DAY;
  assert.equal(await matchStrategy({ stateRoot, project, signature: SIGNATURE, now: later }, config), null, 'used 200 days ago and never revised');
  await addStrategy({ stateRoot, project, signature: SIGNATURE, title: 'Card', body: `${CARD}- Revised.\n`, now: later }, config);
  const match = await matchStrategy({ stateRoot, project, signature: SIGNATURE, now: later + DAY }, config);
  assert.equal(match?.id, card.id);
  assert.equal(match.revision, 2);
  assert.equal((await listStrategies({ stateRoot, project, now: later + DAY }, config))[0].stale, false);
});

// ------------------------------------------------------------------ counters
test('status follows the counters: promoted only with zero failures, retired on failures', () => {
  assert.equal(nextStatus({ helpful: 2, harmful: 0 }, config), 'provisional');
  assert.equal(nextStatus({ helpful: 3, harmful: 0 }, config), 'promoted');
  assert.equal(nextStatus({ helpful: 9, harmful: 1 }, config), 'provisional', 'one failure in this revision blocks promotion, whatever the passes');
  assert.equal(nextStatus({ helpful: 3, harmful: 2 }, config), 'provisional');
  assert.equal(nextStatus({ helpful: 1, harmful: 2 }, config), 'retired');
  assert.equal(nextStatus({ helpful: 2, harmful: 2 }, config), 'retired', 'two failures not outnumbered by passes');
  assert.equal(nextStatus({ helpful: 0, harmful: 1 }, config), 'provisional', 'one failure alone does not retire');
});

test('outcomes move a card through its life and a retired card stays retired', async () => {
  const stateRoot = await temp('state');
  const project = await temp('project');
  const card = await addStrategy({ stateRoot, project, signature: SIGNATURE, title: 'Card', body: CARD, now: T0 }, config);
  let state;
  for (let index = 0; index < 3; index += 1) state = await recordOutcome({ stateRoot, project, id: card.id, result: 'pass', now: T0 + index }, config);
  assert.equal(state.status, 'promoted');
  assert.equal(state.uses, 3);
  state = await recordOutcome({ stateRoot, project, id: card.id, result: 'fail', now: T0 + 10 }, config);
  assert.equal(state.status, 'provisional', 'a promoted card is demoted by its first failure');
  assert.equal(state.previous_status, 'promoted');
  for (let index = 0; index < 2; index += 1) state = await recordOutcome({ stateRoot, project, id: card.id, result: 'fail', now: T0 + 11 + index }, config);
  assert.equal(state.status, 'retired');
  state = await recordOutcome({ stateRoot, project, id: card.id, result: 'pass', now: T0 + 20 }, config);
  assert.equal(state.status, 'retired');
  await assert.rejects(recordOutcome({ stateRoot, project, id: card.id, result: 'maybe' }, config));
  await assert.rejects(recordOutcome({ stateRoot, project, id: 's-missing', result: 'pass' }, config));
});

// ------------------------------------------------------------------ phases
test('every phase label in the workflows and every phase in the routing matrix is accepted', () => {
  const labels = [];
  for (const file of readdirSync(root + 'workflows').filter((name) => name.endsWith('.md'))) {
    const text = readFileSync(`${root}workflows/${file}`, 'utf8');
    const table = text.slice(text.indexOf('## Roles and routing by phase')).split('\n## ')[0];
    for (const row of table.split('\n').filter((line) => line.startsWith('|')).slice(2)) labels.push([file, row.split('|')[1].trim()]);
  }
  assert.ok(labels.length >= 40, 'the workflow tables were found');
  for (const [file, label] of labels) assert.ok(PHASES.includes(resolvePhase(label)), `${file}: ${label}`);
  for (const [type, flow] of Object.entries(matrix.task_flows)) {
    for (const { phase } of flow.phases) assert.equal(resolvePhase(phase), phase, `${type}: ${phase}`);
  }
});

test('the decision phase of each task type is recognised under the names the flows use', () => {
  const decisions = {
    INCIDENT: ['synthesis', 'Hypothesis / synthesis'],
    FEATURE: ['plan', 'Plan / design', 'planning', 'PLAN', ' design '],
    BUG_FIX: ['hypothesis', 'Hypothesis (logic)', 'Hypothesis (money, concurrency, security)'],
    REFACTOR: ['analysis', 'Analysis + incremental plan'],
    INVESTIGATION: ['synthesis', 'Evidence synthesis', 'evidence_synthesis'],
    DEPLOY: ['plan', 'release plan'],
    CONFIG: ['Plan', 'change design'],
    RESEARCH: ['synthesis', 'Synthesis + corroboration'],
  };
  for (const [type, names] of Object.entries(decisions)) {
    for (const name of names) assert.equal(isDecisionPhase(name), true, `${type}: ${name}`);
  }
  for (const name of ['implementation', 'Standard fix', 'review', 'Default review', 'Challenge', 're_review', 'mechanical', 'verify', 'Smoke', 'Soak / telemetry interpretation', 'tdd', 'evidence_collection']) {
    assert.equal(isDecisionPhase(name), false, name);
  }
  assert.throws(() => resolvePhase('vibes'), /phase must be one of .*synthesis.*plan/);
  assert.throws(() => resolvePhase(''), /phase must be one of/);
  assert.equal(resolveComplexity('complex'), 'COMPLEX');
  assert.throws(() => resolveComplexity('HARD'), /complexity must be one of SIMPLE, MODERATE, COMPLEX, CRITICAL/);
});

// ------------------------------------------------------------------ decision
const open = budgetStatus([], config);
const spent = budgetStatus(repeat(20, F), config);
const card = { id: 's-1', status: 'provisional', helpful: 1, harmful: 0 };

test('a matched card is injected and no frontier call is spent', () => {
  const decision = decideLearning({ phase: 'plan', complexity: 'CRITICAL', novel: true, match: card, budget: open }, config);
  assert.equal(decision.action, 'inject');
  assert.equal(decision.strategy_id, 's-1');
  assert.equal(decision.budget_kind, null);
  assert.equal(decision.capture, false);
  assert.deepEqual(Object.keys(decision).sort(), [...LEARNING_FIELDS].sort());
});

test('a hard or novel decision with no card goes to the advisor under every real phase name', () => {
  for (const phase of ['plan', 'Plan / design', 'Hypothesis / synthesis', 'Evidence synthesis', 'Analysis + incremental plan', 'hypothesis']) {
    for (const input of [{ complexity: 'COMPLEX' }, { complexity: 'CRITICAL' }, { complexity: 'MODERATE', novel: true }]) {
      const decision = decideLearning({ phase, ...input, budget: open }, config);
      assert.equal(decision.action, 'advisor', `${phase} ${JSON.stringify(input)}`);
      assert.equal(decision.budget_kind, 'advisor');
      assert.equal(decision.capture, true);
    }
  }
});

test('a critical or novel decision does not reuse a card with more failures than passes', () => {
  const failing = { id: 's-2', status: 'provisional', helpful: 0, harmful: 1 };
  for (const input of [{ complexity: 'CRITICAL' }, { complexity: 'MODERATE', novel: true }]) {
    const decision = decideLearning({ phase: 'plan', ...input, match: failing, budget: open }, config);
    assert.equal(decision.action, 'advisor', JSON.stringify(input));
    assert.equal(decision.strategy_id, 's-2', 'the advisor is shown the card it is asked to better');
  }
  assert.equal(decideLearning({ phase: 'plan', complexity: 'COMPLEX', match: failing, budget: open }, config).action, 'inject', 'an ordinary decision still tries the card');
  assert.equal(decideLearning({ phase: 'plan', complexity: 'CRITICAL', match: { ...failing, helpful: 1 }, budget: open }, config).action, 'inject', 'an even record is not a bad one');
  const capped = decideLearning({ phase: 'plan', complexity: 'CRITICAL', match: failing, budget: spent }, config);
  assert.equal(capped.action, 'inject', 'with the cap spent, the card is still better than nothing');
  assert.match(capped.reason, /cap 10%/);
});

test('without a trigger, a non-decision phase or an ordinary complexity runs as routed', () => {
  for (const phase of ['implementation', 'review', 'Standard fix', 'mechanical']) {
    assert.equal(decideLearning({ phase, complexity: 'CRITICAL', novel: true, budget: open }, config).action, 'normal', phase);
  }
  assert.equal(decideLearning({ phase: 'plan', complexity: 'MODERATE', budget: open }, config).action, 'normal');
  assert.equal(decideLearning({ phase: 'plan', complexity: 'SIMPLE', budget: open }, config).action, 'normal');
  assert.throws(() => decideLearning({ phase: 'vibes', budget: open }, config), /phase must be one of/);
  assert.throws(() => decideLearning({ phase: 'plan', complexity: 'HARD', budget: open }, config), /complexity must be one of/);
});

test('a failed verifier goes to the advisor only for a hard task or after the ladder was tried', () => {
  const failed = { phase: 'implementation', verifierFailed: true, match: card, budget: open };
  const first = decideLearning({ ...failed, complexity: 'MODERATE' }, config);
  assert.equal(first.action, 'normal');
  assert.match(first.reason, /escalate one step on the ladder first/);
  assert.equal(first.strategy_id, null, 'the card that just failed is not injected again');
  assert.equal(decideLearning({ ...failed, complexity: 'SIMPLE' }, config).action, 'normal');
  assert.equal(decideLearning({ ...failed, complexity: 'MODERATE', escalated: true }, config).action, 'advisor');
  assert.equal(decideLearning({ ...failed, complexity: 'COMPLEX' }, config).action, 'advisor');
  assert.equal(decideLearning({ ...failed, complexity: 'CRITICAL' }, config).action, 'advisor');
  assert.equal(decideLearning({ ...failed, complexity: 'CRITICAL', budget: spent }, config).action, 'normal');
});

test('a spent cap or spent consults keeps the task on the routed tier, with the reason', () => {
  const capped = decideLearning({ phase: 'plan', complexity: 'COMPLEX', budget: spent }, config);
  assert.equal(capped.action, 'normal');
  assert.match(capped.reason, /cap 10%/);
  const used = decideLearning({ phase: 'plan', complexity: 'COMPLEX', budget: open, consults: config.advisor.max_consults_per_task }, config);
  assert.equal(used.action, 'normal');
  assert.match(used.reason, /advisor consults/);
  assert.equal(decideLearning({ phase: 'plan', complexity: 'COMPLEX', budget: open, consults: config.advisor.max_consults_per_task - 1 }, config).action, 'advisor');
});

test('exploration is for a small task of a class that came back, in a phase that can change direction', () => {
  const small = { phase: 'implementation', complexity: 'SIMPLE', budget: open, now: T0 };
  assert.equal(decideLearning({ ...small, seenBefore: 0 }, config).action, 'normal', 'a first sighting is not explored');
  const explore = decideLearning({ ...small, seenBefore: 2 }, config);
  assert.equal(explore.action, 'explore');
  assert.equal(explore.budget_kind, 'exploration');
  assert.equal(decideLearning({ ...small, seenBefore: 2, budget: spent }, config).action, 'normal');
  assert.equal(decideLearning({ ...small, seenBefore: 2, complexity: 'COMPLEX' }, config).action, 'normal');
  for (const phase of ['review', 're_review', 'mechanical', 'Mechanical steps', 'verify', 'verification', 'tdd', 'regression_test', 'adversarial_review', 'smoke']) {
    assert.equal(decideLearning({ ...small, phase, seenBefore: 5 }, config).action, 'normal', `${phase} is not explored`);
  }
  for (const phase of ['Standard fix', 'plan', 'Evidence synthesis', 'Standard config change']) {
    assert.equal(decideLearning({ ...small, phase, complexity: 'MODERATE', seenBefore: 1 }, config).action, 'explore', phase);
  }
});

test('a class whose last exploration found the same direction is left alone until that result is stale', () => {
  const small = { phase: 'implementation', complexity: 'SIMPLE', budget: open, seenBefore: 3, now: T0 };
  const at = (days) => new Date(T0 - days * DAY).toISOString();
  const recent = decideLearning({ ...small, explored: { result: 'same', at: at(5) } }, config);
  assert.equal(recent.action, 'normal');
  assert.match(recent.reason, /same direction/);
  assert.equal(decideLearning({ ...small, explored: { result: 'same', at: at(config.strategy.stale_days - 1) } }, config).action, 'normal');
  assert.equal(decideLearning({ ...small, explored: { result: 'same', at: at(config.strategy.stale_days + 1) } }, config).action, 'explore');
  assert.equal(decideLearning({ ...small, explored: { result: 'different', at: at(5) } }, config).action, 'explore', 'a different direction that left no card may be tried again');
});

test('an advisor packet is bounded', () => {
  const packet = boundPacket(Array.from({ length: 80 }, (_, index) => `line ${index}`).join('\n'), config);
  assert.equal(packet.lines, config.advisor.packet_max_lines);
  assert.equal(packet.truncated, true);
});

test('exploration results are kept per class in the project scope', async () => {
  const stateRoot = await temp('state');
  const project = await temp('project');
  const signature = { task_type: 'FEATURE', phase: 'Standard implementation', area: 'api-crud', tags: 'rest,endpoint' };
  assert.equal(await lastExploration({ stateRoot, project, signature }), null);
  const stored = await recordExploration({ stateRoot, project, signature, result: 'same', now: T0 }, config);
  assert.equal(stored.class, 'FEATURE/implementation/api-crud');
  assert.deepEqual(await lastExploration({ stateRoot, project, signature: { ...signature, tags: 'other' } }), { result: 'same', at: new Date(T0).toISOString() });
  assert.equal(await lastExploration({ stateRoot, project, signature: { ...signature, area: 'auth' } }), null);
  await assert.rejects(recordExploration({ stateRoot, project, signature, result: 'maybe' }, config), /same or different/);
  // The card index and the exploration map share one file and do not overwrite each other.
  await addStrategy({ stateRoot, project, signature: SIGNATURE, title: 'Card', body: CARD, now: T0 }, config);
  await recordExploration({ stateRoot, project, signature, result: 'different', now: T0 + 1 }, config);
  assert.equal((await listStrategies({ stateRoot, project }, config)).length, 1);
  assert.equal((await lastExploration({ stateRoot, project, signature })).result, 'different');
});

// ------------------------------------------------------------------ CLI
test('CLI: strategy decide injects a stored card and prints the signature and tags to record', async () => {
  const project = await temp('cli');
  const stateRoot = await temp('cli-state');
  const file = join(project, 'card.md');
  await writeFile(file, CARD);
  const scope = ['--project', project, '--state-root', stateRoot];
  const common = ['--task-type', 'FEATURE', '--phase', 'plan', '--area', 'api-crud', '--tags', 'rest,endpoint', ...scope];
  const added = cli(['strategy', 'add', ...common, '--title', 'Endpoint', '--file', file]);
  assert.equal(added.status, 0, added.stderr);
  const { id } = JSON.parse(added.stdout);
  // The same class under the flow's label and synonym tags.
  const asked = ['--task-type', 'feature', '--phase', 'Plan / design', '--area', 'api-crud', '--tags', 'rest-api,endpoints', ...scope];
  const decided = JSON.parse(cli(['strategy', 'decide', ...asked, '--complexity', 'complex', '--json']).stdout);
  assert.equal(decided.learning.action, 'inject');
  assert.equal(decided.strategy.id, id);
  assert.equal(decided.signature, 'FEATURE/plan/api-crud');
  assert.deepEqual(decided.tags, ['endpoint', 'rest']);
  const text = cli(['strategy', 'decide', ...asked]).stdout;
  assert.match(text, /^inject: /);
  assert.match(text, /^signature: FEATURE\/plan\/api-crud$/m);
  assert.match(text, /^tags: endpoint,rest$/m);
  const matched = cli(['strategy', 'match', ...asked]).stdout;
  assert.match(matched, /^tags: endpoint,rest$/m);
  const tagless = JSON.parse(cli(['strategy', 'decide', '--task-type', 'FEATURE', '--phase', 'plan', '--area', 'api-crud', ...scope, '--json']).stdout);
  assert.equal(tagless.strategy, null);
  assert.match(tagless.note, /no tags/);

  assert.equal(JSON.parse(cli(['strategy', 'outcome', '--id', id, '--result', 'pass', ...scope]).stdout).helpful, 1);
  assert.equal(cli(['strategy', 'outcome', '--id', id, '--result', 'nope', ...scope]).status, 1);
  assert.match(cli(['strategy', 'list', ...scope]).stdout, /provisional/);
});

test('CLI: unknown task types, areas, phases, complexities, consults and scopes are usage errors that list what is accepted', async () => {
  const project = await temp('cli-usage');
  const stateRoot = await temp('cli-usage-state');
  const scope = ['--project', project, '--state-root', stateRoot];
  const decide = (overrides) => {
    const options = { '--task-type': 'FEATURE', '--phase': 'plan', '--area': 'api-crud', '--tags': 'rest,endpoint', ...overrides };
    return cli(['strategy', 'decide', ...Object.entries(options).flat(), ...scope]);
  };
  const cases = [
    [{ '--task-type': 'FEAT' }, /Unknown task type: FEAT\. Task types: INCIDENT, FEATURE, BUG_FIX/],
    [{ '--area': 'api' }, /Unknown risk-floor area: api\. Areas: .*api-crud/],
    [{ '--area': 'payments-webhook' }, /Unknown risk-floor area: payments-webhook\. Areas: .*payments/],
    // `decide` reads the phase as route does: the FEATURE flow's phases, with the roles each seats.
    [{ '--phase': 'brainstorm' }, /Unknown phase brainstorm for task type FEATURE\. Valid phases: plan, tdd, implementation/],
    [{ '--complexity': 'HARD' }, /complexity must be one of SIMPLE, MODERATE, COMPLEX, CRITICAL/],
    [{ '--consults': 'two' }, /--consults must be a non-negative integer/],
    [{ '--consults': '-1' }, /--consults must be a non-negative integer/],
    [{ '--consults': '1.5' }, /--consults must be a non-negative integer/],
  ];
  for (const [overrides, message] of cases) {
    const result = decide(overrides);
    assert.equal(result.status, 1, JSON.stringify(overrides));
    assert.match(result.stderr, message);
  }
  assert.equal(decide({ '--complexity': 'critical', '--consults': '0' }).status, 0);
  const add = (extra) => cli(['strategy', 'add', '--task-type', 'FEATURE', '--phase', 'plan', '--area', 'api-crud', '--tags', 'rest,endpoint', '--title', 'T', '--file', '-', ...scope, ...extra], { input: CARD });
  for (const bad of ['../../../x', 'team']) {
    const refused = add(['--scope', bad]);
    assert.equal(refused.status, 1);
    assert.match(refused.stderr, /scope must be project or global/);
  }
  assert.deepEqual(await readdir(stateRoot), []);
  assert.equal(add(['--scope', 'global']).status, 0);
  assert.equal(cli(['strategy', 'add', '--task-type', 'FEATURE', '--phase', 'plan', '--tags', 'rest', '--title', 'T', '--file', '-', ...scope], { input: CARD }).status, 1, 'one tag is not enough');
});

test('CLI: decide counts earlier tasks, respects a recorded same-direction result, and explores only the right phases', async () => {
  const project = await temp('cli-explore');
  const stateRoot = await temp('cli-explore-state');
  const scope = ['--project', project, '--state-root', stateRoot];
  const klass = ['--task-type', 'FEATURE', '--phase', 'implementation', '--area', 'api-crud'];
  const decide = (extra = []) => JSON.parse(cli(['strategy', 'decide', ...klass, '--tags', 'rest,endpoint', '--complexity', 'SIMPLE', '--json', ...scope, ...extra]).stdout);
  const spend = (task) => cli(['budget', 'spend', '--tier', 'S', '--signature', 'FEATURE/implementation/api-crud', '--task', task, '--project', project]);

  assert.equal(decide(['--task', 'task-1']).learning.action, 'normal');
  assert.equal(spend('task-1').status, 0);
  const sibling = decide(['--task', 'task-1']);
  assert.equal(sibling.seen_before, 0, 'the first shard of the same task is not an earlier task');
  assert.equal(sibling.learning.action, 'normal');
  const next = decide(['--task', 'task-2']);
  assert.equal(next.seen_before, 1);
  assert.equal(next.learning.action, 'explore');
  assert.equal(JSON.parse(cli(['strategy', 'decide', ...klass.map((part) => (part === 'implementation' ? 'review' : part)), '--tags', 'rest,endpoint', '--complexity', 'SIMPLE', '--json', '--task', 'task-2', ...scope]).stdout).learning.action, 'normal');

  const explored = cli(['strategy', 'explored', ...klass, '--result', 'same', ...scope]);
  assert.equal(explored.status, 0, explored.stderr);
  assert.equal(JSON.parse(explored.stdout).class, 'FEATURE/implementation/api-crud');
  const after = decide(['--task', 'task-3']);
  assert.equal(after.learning.action, 'normal');
  assert.match(after.learning.reason, /same direction/);
  assert.equal(cli(['strategy', 'explored', ...klass, '--result', 'unsure', ...scope]).status, 1);
});

test('CLI: strategy add reads the card from stdin with --file -', async () => {
  const project = await temp('cli-stdin');
  const stateRoot = await temp('cli-stdin-state');
  const scope = ['--project', project, '--state-root', stateRoot];
  const added = cli(['strategy', 'add', '--task-type', 'BUG_FIX', '--phase', 'Hypothesis (logic)', '--tags', 'cache,locking', '--title', 'From stdin', '--file', '-', ...scope], { input: CARD });
  assert.equal(added.status, 0, added.stderr);
  const result = JSON.parse(added.stdout);
  assert.equal(result.signature, 'BUG_FIX/hypothesis/*#cache,locking');
  assert.deepEqual(result.tags, ['cache', 'locking']);
  assert.equal(cli(['strategy', 'show', '--id', result.id, ...scope]).stdout.split('\n\n').slice(1).join('\n\n'), CARD);
  const empty = cli(['strategy', 'add', '--task-type', 'BUG_FIX', '--phase', 'hypothesis', '--tags', 'cache,locking', '--title', 'Empty', '--file', '-', ...scope], { input: '' });
  assert.equal(empty.status, 1);
  assert.match(empty.stderr, /card body is empty/);
});

// ------------------------------------------------------------------ advisor on every harness
const PACKET = 'Decision: cache layer or query fix?\nEvidence: api/list.js:40 N+1 observed.\nOptions: A cache; B eager load.\nConstraints: no schema change.';

test('the advisor brief is self-contained text: charter, answer shape, card format and the bounded packet', () => {
  const brief = advisorBrief({ packet: PACKET }, config);
  assert.match(brief.text, /^You are the advisor/);
  for (const part of ['RECOMMENDATION:', 'REVERSE IF:', 'CARD:', '## When', '## Steps', '## Verify', 'Never edit files', 'Decision: cache layer or query fix?']) {
    assert.ok(brief.text.includes(part), part);
  }
  assert.ok(!brief.text.includes('DIRECTION:'), 'direction is asked only against an existing strategy');
  const against = advisorBrief({ packet: PACKET, existingCard: CARD }, config);
  assert.ok(against.text.includes('DIRECTION: <same | different>') && against.text.includes('Existing strategy for this kind of task'));
  const long = advisorBrief({ packet: Array.from({ length: 90 }, (_, index) => `line ${index}`).join('\n') }, config);
  assert.equal(long.truncated, true);
  assert.ok(!long.text.includes('line 60'));
});

test('every supported harness has a way to consult a larger model, down to a declared degraded mode', () => {
  for (const harness of ['claude', 'codex', 'opencode', 'kilo']) {
    const plan = advisorPlan({ harness, model: 'vendor/big-model' }, config);
    const ids = plan.modes.map((mode) => mode.id);
    assert.ok(ids.includes('subagent') && ids.includes('cli'), `${harness} needs a subagent and a CLI mode`);
    assert.equal(ids.at(-1), 'same-model');
    assert.equal(plan.modes.at(-1).degraded, true);
    const cliMode = plan.modes.find((mode) => mode.id === 'cli');
    assert.ok(cliMode.argv.includes('vendor/big-model') && !cliMode.argv.some((part) => part.includes('{model}')));
  }
  assert.equal(advisorPlan({ harness: 'claude' }, config).modes[0].id, 'subagent', 'the built-in advisor is not counted or budgeted, so it is not offered');
  assert.equal(advisorPlan({ harness: 'nope' }, config).modes.length, 0);
});

test('the headless advisor command carries the brief on stdin or as one argument, never through a shell', () => {
  const claudeCommand = advisorCommand({ harness: 'claude', model: 'big', brief: 'BRIEF; rm -rf /' }, config);
  assert.equal(claudeCommand.command, 'claude');
  assert.equal(claudeCommand.input, 'BRIEF; rm -rf /');
  assert.ok(!claudeCommand.args.includes('BRIEF; rm -rf /'));
  const codexCommand = advisorCommand({ harness: 'codex', model: 'big', brief: 'BRIEF; rm -rf /' }, config);
  assert.equal(codexCommand.input, null);
  assert.equal(codexCommand.args.at(-1), 'BRIEF; rm -rf /', 'one argv element, not a shell string');
  assert.ok(codexCommand.args.includes('read-only'));
  assert.throws(() => advisorCommand({ harness: 'codex', brief: 'x' }, config), /needs --model/);
});

test('an advisor may run one tier below the frontier where no frontier model exists; only the frontier is capped', () => {
  const full = repeat(20, F);
  assert.equal(checkDispatch(full, { tier: 'X', kind: 'advisor' }, config).allowed, true);
  assert.equal(checkDispatch([], { tier: 'S', kind: 'advisor' }, config).allowed, false);
  assert.equal(budgetStatus([...repeat(30, S), { tier: 'X', kind: 'advisor' }], config).frontier.count, 0);
});

test('OpenCode and Kilo pin the advisor model in its agent file; no other role and Claude pins the advisor alias alone', async () => {
  for (const harness of ['opencode', 'kilo']) {
    const files = agentFiles('agent', harness, undefined, { advisorModel: 'vendor/big-model' });
    const pinned = files.filter(({ content }) => /^model: /m.test(content.split('---')[1]));
    assert.deepEqual(pinned.map(({ path }) => path), ['agent/advisor.md']);
    assert.match(pinned[0].content, /^model: vendor\/big-model$/m);
  }
  // Claude Code takes the frontier alias whatever provider/model an OpenCode install was given.
  const claude = agentFiles('agents', 'claude', undefined, { advisorModel: 'x' }).filter(({ content }) => /^model: /m.test(content.split('---')[1]));
  assert.deepEqual(claude.map(({ path }) => path), ['agents/advisor.md']);
  assert.match(claude[0].content, /^model: fable$/m);
  const project = await temp('advisor-install');
  const stateRoot = await temp('advisor-install-state');
  const skillsRoot = await temp('advisor-install-skills');
  const plan = await planInstallation({ project, harnesses: ['opencode'], packageRoot: root, stateRoot, skillsRoot, withAgents: true, advisorModel: 'vendor/big-model' });
  const advisor = plan.files.find(({ path }) => path.endsWith('/advisor.md'));
  assert.match(advisor.content, /^model: vendor\/big-model$/m);
});

test('the advisor charter alone says which card sections must be lists, as `strategy add` requires', () => {
  const advisor = agentFiles('agents', 'claude').find(({ path }) => path.endsWith('advisor.md'));
  assert.match(advisor.content, /When and Steps are bullet or numbered lists/);
});

test('CLI: strategy advisor prints the plan and the brief, and refuses to run without a model before it spends', async () => {
  const project = await temp('advisor-cli');
  const packet = join(project, 'packet.md');
  await writeFile(packet, PACKET);
  const shown = cli(['strategy', 'advisor', '--packet', packet, '--harness', 'codex', '--model', 'big', '--project', project]);
  assert.equal(shown.status, 0, shown.stderr);
  assert.match(shown.stdout, /1\. subagent: `spawn_agent`/);
  assert.match(shown.stdout, /codex exec -m big/);
  assert.match(shown.stdout, /--- brief ---/);
  const refused = cli(['strategy', 'advisor', '--packet', packet, '--harness', 'codex', '--run', '--project', project]);
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /needs --model/);
  assert.deepEqual(await readDispatches(project, config), [], 'printing a brief or a usage error spends nothing');
});

// A stand-in for the harness CLI: no real model is ever called from a test.
async function stubHarness(name, script) {
  const directory = await temp('stub-bin');
  const log = join(directory, 'calls.log');
  await writeFile(join(directory, name), `#!/bin/sh\ncat > /dev/null\necho "$@" >> "${log}"\n${script}\n`);
  await chmod(join(directory, name), 0o755);
  const calls = async () => (await readFile(log, 'utf8').catch(() => '')).split('\n').filter(Boolean).length;
  return { env: cleanEnv({ PATH: `${directory}${delimiter}${process.env.PATH}` }), calls };
}

test('CLI: advisor --run spends from the budget first; the advisor is never refused by the cap, an exploration is (exit 2)', { skip: process.platform === 'win32' }, async () => {
  const project = await temp('advisor-run');
  const packet = join(project, 'packet.md');
  await writeFile(packet, PACKET);
  const stub = await stubHarness('claude', 'echo "RECOMMENDATION: eager load"');
  const run = (extra = []) => cli(['strategy', 'advisor', '--packet', packet, '--harness', 'claude', '--model', 'big', '--run', '--project', project, ...extra], { env: stub.env });

  const first = run(['--task-type', 'FEATURE', '--phase', 'plan', '--area', 'api-crud', '--task', 'task-1']);
  assert.equal(first.status, 0, first.stderr);
  assert.match(first.stdout, /RECOMMENDATION: eager load/);
  let ledger = await readDispatches(project, config);
  assert.deepEqual(ledger.map(({ tier, kind }) => [tier, kind]), [['F', 'advisor']]);
  assert.equal(ledger[0].signature, signatureHash('FEATURE/plan/api-crud'));
  assert.equal(ledger[0].task, signatureHash('task-1'));

  assert.equal(run().status, 0);
  // The advisor is outside the cap: two normal-task frontier dispatches spend it, and the advisor still runs.
  await recordDispatch({ project, tier: 'F', kind: 'task' }, config);
  await recordDispatch({ project, tier: 'F', kind: 'task' }, config);
  assert.equal(budgetStatus(await readDispatches(project, config), config).frontier.allowed, false, 'the cap is spent by normal tasks');
  const third = run();
  assert.equal(third.status, 0, 'the advisor is never refused by the cap');
  assert.equal(await stub.calls(), 3);

  // An exploration is recorded as one, and is refused while the cap is spent.
  const onX = run(['--tier', 'X']);
  assert.equal(onX.status, 0, onX.stderr);
  ledger = await readDispatches(project, config);
  assert.deepEqual([ledger.at(-1).tier, ledger.at(-1).kind], ['X', 'advisor']);
  assert.equal(run(['--tier', 'X', '--exploration']).status, 2, 'an exploration is refused while the frontier cap is spent');
  assert.equal(run(['--tier', 'S']).status, 1);
});

test('CLI: advisor --run records an exploration as one, and keeps the spend when the harness CLI fails', { skip: process.platform === 'win32' }, async () => {
  const project = await temp('advisor-fail');
  const packet = join(project, 'packet.md');
  await writeFile(packet, PACKET);
  for (let index = 0; index < 40; index += 1) await recordDispatch({ project, tier: 'S' }, config);
  const good = await stubHarness('claude', 'echo "DIRECTION: same"');
  const explored = cli(['strategy', 'advisor', '--packet', packet, '--harness', 'claude', '--model', 'big', '--run', '--exploration', '--project', project], { env: good.env });
  assert.equal(explored.status, 0, explored.stderr);
  assert.equal((await readDispatches(project, config)).at(-1).kind, 'exploration');

  const bad = await stubHarness('claude', 'echo "model overloaded" >&2\nexit 3');
  const failed = cli(['strategy', 'advisor', '--packet', packet, '--harness', 'claude', '--model', 'big', '--run', '--project', project], { env: bad.env });
  assert.equal(failed.status, 1);
  assert.match(failed.stderr, /claude exited 3: model overloaded/);
  assert.match(failed.stderr, /the dispatch stays recorded/);
  assert.equal(await bad.calls(), 1);
  const ledger = await readDispatches(project, config);
  assert.equal(ledger.length, 42);
  assert.deepEqual([ledger.at(-1).tier, ledger.at(-1).kind], ['F', 'advisor']);
});

test('CLI: the headless advisor child runs with the flow hooks switched off', { skip: process.platform === 'win32' }, async () => {
  const project = await temp('advisor-env');
  const packet = join(project, 'packet.md');
  await writeFile(packet, PACKET);
  const stub = await stubHarness('claude', 'echo "HOOKS_OFF=$LLM_ORCHESTRATOR_OFF"');
  const result = cli(['strategy', 'advisor', '--packet', packet, '--harness', 'claude', '--model', 'big', '--run', '--project', project], { env: stub.env });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /HOOKS_OFF=1/, 'a consult must not be steered into opening a run of its own');
});

test('Claude advisor agent pins model fable', () => {
  const claude = agentFiles('agents', 'claude');
  const advisor = claude.find((file) => file.path === 'agents/advisor.md').content;
  assert.match(advisor, /^model: fable$/m);
  assert.equal(claude.filter((file) => /^model: /m.test(file.content)).length, 1, 'only the advisor is pinned');
  assert.equal(readFileSync(new URL('../agents/advisor.md', import.meta.url), 'utf8'), advisor, 'agents/advisor.md is regenerated');
  // OpenCode and Kilo keep taking the model the install gives them, and none without one.
  assert.doesNotMatch(agentFiles('agents', 'opencode').find((file) => file.path === 'agents/advisor.md').content, /^model: /m);
  assert.match(agentFiles('agents', 'kilo', undefined, { advisorModel: 'p/m' }).find((file) => file.path === 'agents/advisor.md').content, /^model: p\/m$/m);
});
