// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// The default answer of `dispatch` is short and says what to pass the Agent tool; the reasoning is behind --explain and
// the reviewer's brief lines are in a file.
import './state-preload.mjs';
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { MINOR_LIFT_RULE } from '../lib/review-state.mjs';
import { REVIEW_FIX_ROUND_RULE } from '../lib/review-tokens.mjs';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { noteDecision } from '../lib/decisions.mjs';
import { DISPATCH_ALONE_LINE } from '../lib/flow-gate.mjs';
import { LEDGER_DIRECTORY } from '../lib/project-root.mjs';
import { writeRequest } from '../lib/request-file.mjs';
import { addStrategy } from '../lib/strategy-store.mjs';
import { dispatchArgsRefusal } from '../lib/vocabulary.mjs';
import { BODY } from './card-fixture.mjs';
import { fixture } from './dispatch-fixture.mjs';

const bin = fileURLToPath(new URL('../bin/dispatch.mjs', import.meta.url));

// PATH folders of our own, so no answer depends on whether this machine has semgrep.
const NODE_DIR = mkdtempSync(join(tmpdir(), 'dispatch-output-node-'));
symlinkSync(process.execPath, join(NODE_DIR, 'node'));
const SEMGREP_DIR = mkdtempSync(join(tmpdir(), 'dispatch-output-semgrep-'));
writeFileSync(join(SEMGREP_DIR, 'semgrep'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
const WITH_SEMGREP = [SEMGREP_DIR, NODE_DIR].join(delimiter);
after(() => { for (const dir of [NODE_DIR, SEMGREP_DIR]) rmSync(dir, { recursive: true, force: true }); });

async function project() {
  const root = await mkdtemp(join(tmpdir(), 'dispatch-output-'));
  const home = await mkdtemp(join(tmpdir(), 'dispatch-output-home-'));
  await mkdir(join(root, '.git'));
  await writeRequest(root, 's1', ['Fix the total of the cart when a line is removed.']);
  return (args, PATH = NODE_DIR) => {
    const run = spawnSync(process.execPath, [bin, ...args, '--harness', 'claude', '--project', root], {
      encoding: 'utf8', env: { PATH, HOME: home, LLM_ORCHESTRATOR_SESSION: 's1' },
    });
    assert.equal(run.status, 0, run.stderr);
    return run.stdout;
  };
}

const IMPLEMENT = ['--task-type', 'BUG_FIX', '--phase', 'fix', '--role', 'llm-orchestrator:backend-fixer', '--area', 'none'];
const REVIEW = ['--task-type', 'BUG_FIX', '--phase', 'review', '--role', 'llm-orchestrator:code-reviewer', '--area', 'security'];
const RULE = /read by symbol or line range, cap test output, search project memory for the area before reading code, and put independent reads and searches in one message or one shell line/;

test('the default answer is at most 1,000 bytes and names the model and the effort to pass the Agent tool', async () => {
  const dispatch = await project();
  const payments = ['--task-type', 'FEATURE', '--phase', 'implementation', '--role', 'llm-orchestrator:backend-fixer', '--area', 'payments'];
  const reviewDry = [...REVIEW, '--dry-run'];
  for (const [args, PATH] of [[IMPLEMENT], [REVIEW], [REVIEW, WITH_SEMGREP], [reviewDry], [reviewDry, WITH_SEMGREP], [payments]]) {
    const out = dispatch(args, PATH);
    // The offer shows which PATH the answer was made with.
    if (args.includes('review')) assert.equal(/tools install [^`]*semgrep/.test(out), PATH !== WITH_SEMGREP, out);
    assert.ok(Buffer.byteLength(out) <= 1000, `${Buffer.byteLength(out)} bytes:\n${out}`);
    assert.match(out, /^dispatch: \S+ \S+ — \S+ \(effort (low|medium|high|xhigh|max)\)/);
    assert.match(out, /^budget: /m);
    const [, header] = out.match(/\(effort (\w+)\)/);
    assert.match(out, new RegExp(`^next: start the subagent with model "[a-z]+" and effort "${header}" \\(Agent tool \`model\` and \`effort\` parameters\\)$`, 'm'));
    assert.match(out, /request-[0-9a-f]+\.md/);
    assert.doesNotMatch(out, /thinking/);
    assert.doesNotMatch(out, /^(learning|profile|seen): /m);
  }
});

test('--explain keeps the full reasoning, --json is complete, and the gate takes the flag', async () => {
  const dispatch = await project();
  const out = dispatch([...IMPLEMENT, '--dry-run', '--explain']);
  for (const line of [/^complexity /m, /^why: /m, /^profile: /m, /^learning: /m, /^budget: /m, /to deviate: /]) assert.match(out, line);
  assert.match(out, RULE);
  const json = JSON.parse(dispatch([...IMPLEMENT, '--dry-run', '--json']));
  assert.ok(json.next.some((step) => RULE.test(step)));
  assert.ok(json.dispatch.agent_effort && json.dispatch.why.length > 0 && json.evidence.length > 0);
  assert.equal(dispatchArgsRefusal([...IMPLEMENT, '--explain']), null);
});

test('an implementer brief carries the reading rule inline; a reviewer brief is stored with every rule', async () => {
  const dispatch = await project();
  assert.match(dispatch(IMPLEMENT), RULE);
  const out = dispatch(REVIEW);
  const [, request, brief] = out.match(/^next: start its prompt with: read `([^`]+request-[0-9a-f]+\.md)` \(the request: quote its exact strings\), then `([^`]+)` beside it, and follow it$/m) ?? [];
  assert.ok(brief, out);
  const path = resolve(dirname(request), brief);
  const stored = await readFile(path, 'utf8');
  assert.match(stored, RULE);
  assert.match(stored, /review record rule: /);
  assert.match(stored, /review verdict: APPROVE only when the review found nothing/);
  // One rule: every finding in one pass and fixed; only a blocker or major brings a new full review.
  assert.ok(stored.includes(`Fix round rule: ${REVIEW_FIX_ROUND_RULE}. ${MINOR_LIFT_RULE}`), stored);
  assert.doesNotMatch(stored, /not a block|known-gap/);
  assert.match(out, /review record --verdict APPROVE\|BLOCK --findings <n> --worst blocker\|major\|minor\|nit/);
});

// ---------------------------------------------------------------- every step that is kept, on every harness
/**
 * How the default answer words each step of `--json` (`next` and `escalation.lines`): [the step, its line in the answer].
 * `null`: --explain only, by design. `optional`: advice, which an answer over the limit may leave out for a `more` line.
 * Every other row is a kept step: a later command refuses, or the work goes wrong, when it is missed.
 * A step that is in no row and not in the stored brief fails the test, so a new step cannot be dropped unseen.
 */
const WORDING = [
  { step: /^BLOCKED: /, line: /^next: BLOCKED: .*(models discover|--inventory)/m },
  { step: /^residual limit: /, line: /^next: residual limit: .*writer's own model.*say so$/m },
  { step: /^start the subagent with model /, line: /^next: start the subagent with model "\w+" and effort "\w+" \(Agent tool `model` and `effort` parameters\)$/m },
  { step: /^pass the model and the thinking level /, line: /^next: pass model and effort to the subagent$/m },
  { step: /^order: the failing test first/, line: /^next: order: refused until a tdd dispatch and its test-engineer ran/m },
  { step: /^consult the advisor once before dispatching/, line: /^next: consult the advisor once first/m },
  { step: /^before the consult, look at what is already known/, line: /^next: before the consult: search memory, `strategy match .* then `strategy consider /m },
  { step: /^then record the decision: /, line: /^next: before the consult: .* then `strategy consider /m },
  { step: /The main thread offers it to the user.*tools install trailofbits-security/, line: /^next: declared gap: .*ask the user.*tools install .*trailofbits-security/m },
  { step: /The main thread offers it to the user.*tools install semgrep/, line: /^next: declared gap: .*ask the user.*tools install .*semgrep/m },
  { step: /^money run /, line: /^next: money run: before `run close`, ask the user .*e2e --answer yes\|no`$/m },
  { step: /^record the verdict once the review answers/, line: /^next: record the verdict: `review record --verdict /m },
  { step: /request-[0-9a-f]+\.md/, line: /^next: .*`\/[^`]*request-[0-9a-f]+\.md`/m },
  { step: /start is refused \(review_streak\) until/, line: /^escalation: no implementer start until an advisor/m },
  { step: /the user decides/, line: /^escalation: the user decides now.*question tool/m },
  { step: /^review streak \d|seat steps up /, line: /^escalation: review streak \d/m, optional: true },
  { step: /^pre-review checklist/, line: /^escalation: before the next reviewer/m, optional: true },
  { step: /^brief this subagent with every BLOCK finding/, line: /^escalation: brief it with every BLOCK finding/m, optional: true },
  { step: /^after the answer, extend the strategy card/, line: /^next: after the answer: `strategy extend`/m },
  { step: /^in the subagent's brief: /, line: /^next: in the subagent's brief: /m, optional: true },
  { step: /^the reviewer keeps its seat/, line: null },
  { step: /^order: this failing test comes before the implementation/, line: null },
  // A script after the review makes the close refuse, so the step that ends the review says it.
  { step: /^review scripts|script.*after the review/i, line: /^next: record the verdict: .*a script after it needs a new reviewer$/m },
];
/** The lines of a real dispatch that are no steps: each has a default wording and may be left out for a `more` line. */
const REASONING = [/^complexity /m, /^why: /m, /^budget: /m, /^credit: /m];
/** Said once, by the first dispatch after the change (a dry run counts), so no later command prints it: a kept line. */
const PROFILE_CHANGED = 'profile changed: economy -> balanced';
/** Combinations whose kept lines alone are over the limit: none. */
const OVER_LIMIT = new Set([]);

const EXAMPLE = JSON.parse(readFileSync(new URL('./fixtures/example-model-inventory.json', import.meta.url), 'utf8'));
const FEATURE_ROLE = {
  'security review': ['--phase', 'review', '--role', 'llm-orchestrator:code-reviewer', '--area', 'security'],
  'security implementation': ['--phase', 'implementation', '--role', 'llm-orchestrator:backend-fixer', '--area', 'security'],
  // Not in the matrix, but with steps of their own: the advisor first, the money run.
  'critical plan': ['--phase', 'plan', '--role', 'llm-orchestrator:orchestrator', '--area', 'security', '--complexity', 'CRITICAL'],
  'critical payments implementation': ['--phase', 'implementation', '--role', 'llm-orchestrator:backend-fixer', '--area', 'payments', '--complexity', 'CRITICAL'],
  'critical payments test': ['--phase', 'tdd', '--role', 'llm-orchestrator:test-engineer', '--area', 'payments', '--complexity', 'CRITICAL'],
  'payments review': ['--phase', 'review', '--role', 'llm-orchestrator:code-reviewer', '--area', 'payments'],
};
const MATRIX_ROLES = ['security review', 'security implementation'];
/** The usual length of a long project path. */
const USUAL_PATH = 100;

/**
 * One combination: what `--json` lists, and the default answer of the same dispatch, with the brief file it stored.
 * `profile`: the profile changed just before it. `dry`: a dry run. `card`: a strategy card fits. `unwritable`: a plain file
 * stands where the folder of the stored files goes. `explain`: the full text in place of the default answer.
 */
async function combination(t, { harness, role, tools, streak, seat, length = USUAL_PATH, profile = false, dry = false, card = false, unwritable = false, explain = false }) {
  const f = await fixture(t);
  const project = join(f.project, 'p'.repeat(length - f.project.length - 1));
  assert.equal(project.length, length);
  await mkdir(join(project, '.git'), { recursive: true });
  await writeRequest(project, f.session, ['Refuse an empty password in lib/login.mjs, and add a test for it.']);
  if (tools === 'present') {
    for (const name of ['differential-review', 'fp-check']) {
      await mkdir(join(f.base, '.claude', 'skills', name), { recursive: true });
      await writeFile(join(f.base, '.claude', 'skills', name, 'SKILL.md'), `---\nname: ${name}\n---\n`);
    }
  }
  const env = { HOME: f.base, LLM_ORCHESTRATOR_STATE: f.state, LLM_ORCHESTRATOR_SESSION: f.session, PATH: tools === 'present' ? WITH_SEMGREP : NODE_DIR };
  const run = async (script, args) => (await promisify(execFile)(process.execPath, [fileURLToPath(new URL(`../bin/${script}`, import.meta.url)), ...args], { cwd: project, env, encoding: 'utf8' })).stdout;
  if (streak > 0) {
    await run('llm-orchestrator.mjs', ['run', 'start', '--type', 'FEATURE', '--shards', '2']);
    for (let n = 0; n < streak; n += 1) assert.ok(await noteDecision(project, { kind: 'verdict', verdict: 'BLOCK', findings: 1, worst: 'major' }, { env, now: Date.now() - 10000 + n }));
  }
  // Claude and Codex have models of their own; the other harnesses only with an inventory that names some.
  const own = ['claude', 'codex'].includes(harness);
  const inventory = [];
  if (own === (seat === 'blocked')) {
    const path = join(f.base, 'inventory.json');
    await writeFile(path, JSON.stringify(seat === 'open' ? { ...EXAMPLE, harness } : { harness, models: [{ id: 'unknown-model', availability: 'exposed' }] }));
    inventory.push('--inventory', path);
  }
  const args = ['--project', project, '--task-type', 'FEATURE', ...FEATURE_ROLE[role], '--harness', harness, ...inventory];
  if (card) {
    const [, phase, , , , area] = FEATURE_ROLE[role];
    await addStrategy({ stateRoot: f.state, project, title: 'Lock scope', body: BODY, signature: { task_type: 'FEATURE', phase, area, tags: ['cache', 'locking'] } });
    args.push('--tags', 'cache,locking');
  }
  const brief = async () => JSON.parse(await run('dispatch.mjs', [...args, '--dry-run', '--json']));
  // A review by the writer's own model, where the seat has one: the answer then says the residual limit.
  if (/ review$/.test(role) && seat === 'open') args.push('--writer-model', (await brief()).dispatch.model, '--writer-effort', 'max');
  const json = await brief();
  assert.equal(json.dispatch.blocked !== null, seat === 'blocked', `setup: the seat is ${seat}: ${json.dispatch.blocked}`);
  assert.equal(json.escalation?.streak ?? 0, streak, 'setup: the review streak');
  // The profile in effect stays the default one, so the seat is the one `--json` listed.
  const ledger = join(project, LEDGER_DIRECTORY);
  if (profile) await writeFile(join(ledger, 'profile.json'), JSON.stringify({ profile: 'balanced', source: 'cli', previous: 'economy', at: new Date().toISOString() }));
  if (unwritable) {
    await rm(join(ledger, 'briefs'), { recursive: true, force: true });
    await writeFile(join(ledger, 'briefs'), '');
  }
  const out = await run('dispatch.mjs', [...args, ...(dry ? ['--dry-run'] : []), ...(explain ? ['--explain'] : [])]);
  if (dry) {
    const rerun = /--dry-run --explain/.test(out) ? await run('dispatch.mjs', [...args, '--dry-run', '--explain']) : '';
    return { json, out, more: rerun, stored: rerun };
  }
  const [, request] = out.match(/`(\/[^`]*request-[0-9a-f]+\.md)`/) ?? [];
  const [, name] = out.match(/^next: start its prompt with: read (?:`[^`]+` \([^)]*\), then )?`([^`]+)`/m) ?? [];
  const stored = name ? resolve(dirname(request ?? name), name) : null;
  // Where the answer sends its reader for what it left out.
  const [, all, place] = out.match(/^more: read `([^`]+-all\.txt)` beside the (request|brief)$/m) ?? [];
  const more = all ? await readFile(resolve(dirname(place === 'request' ? request : stored), all), 'utf8') : '';
  return { json, out, more, stored: stored ? await readFile(stored, 'utf8') : '', base: f.base };
}

/** What is wrong with an answer: a step it lost, a line it left out with no place to read it, a step no row covers, or its size. */
function defects({ json, out, more, stored }, { name, length = USUAL_PATH, profile = false, dry = false }, seen) {
  const found = [];
  const readable = (line, there) => { if (!there) found.push(`left out, and the answer names no place to read it: ${String(line).slice(0, 120)}`); };
  for (const step of [...json.next, ...(json.escalation?.lines ?? [])]) {
    const row = WORDING.find((entry) => entry.step.test(step));
    if (row) seen.add(row);
    if (row?.line === null) continue;
    if (!row && !stored.includes(step)) found.push(`no row covers the step, and the stored brief does not have it: ${step}`);
    else if (row && !row.line.test(out)) {
      if (row.optional) readable(step, more.includes(step) || stored.includes(step.replace(/^in the subagent's brief: /, '')));
      else found.push(`lost: ${step.slice(0, 120)}`);
    }
  }
  // A dry run takes no credit, so it has no line about it.
  for (const line of REASONING) if (!line.test(out) && !(dry && line.test('credit: '))) readable(line, line.test(more));
  if (profile && !out.split('\n').includes(PROFILE_CHANGED)) found.push(`lost: ${PROFILE_CHANGED}`);
  // Without --dry-run the command it names would record a second dispatch.
  for (const line of out.split('\n')) if (/(?<!--dry-run )--explain/.test(line)) found.push(`names --explain without --dry-run: ${line}`);
  const price = /^dispatch: .*, about /m;
  if (json.dispatch.est_usd_per_task && !price.test(out)) readable('the price of the seat', price.test(more));
  const roleShown = /^dispatch: .*, role /m;
  if (!roleShown.test(out)) readable('the role', roleShown.test(more));
  const size = Buffer.byteLength(out);
  // A path longer than usual may put the answer over the limit, once every line that may be left out is.
  const spare = [...WORDING.filter((row) => row.optional).map((row) => row.line), ...REASONING].some((line) => line.test(out));
  if (size > 1000 && !OVER_LIMIT.has(name) && (length <= USUAL_PATH || spare)) found.push(`${size} bytes`);
  return found;
}

const seen = new Set();
/** Every case, four at a time: what is wrong with each answer, and the size of the largest. */
async function check(t, cases) {
  const failed = [];
  let largest = { size: 0 };
  const queue = [...cases];
  const worker = async () => {
    for (let item = queue.shift(); item; item = queue.shift()) {
      const name = `${item.harness}, ${item.role}, tools ${item.tools}, streak ${item.streak}, seat ${item.seat}${item.length ? `, path ${item.length}` : ''}${item.profile ? ', profile changed' : ''}${item.dry ? ', dry run' : ''}`;
      const result = await combination(t, item);
      const size = Buffer.byteLength(result.out);
      if (size > largest.size) largest = { size, name };
      const found = defects(result, { ...item, name }, seen);
      if (found.length > 0) failed.push(`${name}:\n  ${found.join('\n  ')}\n${result.out}`);
    }
  };
  await Promise.all(Array.from({ length: 4 }, worker));
  t.diagnostic(`largest answer: ${largest.size} bytes (${largest.name})`);
  assert.equal(failed.length, 0, `${failed.length} of ${cases.length} combinations\n${failed.join('\n')}`);
}
const each = (lists) => lists.reduce((cases, [key, values]) => cases.flatMap((item) => values.map((value) => ({ ...item, [key]: value }))), [{}]);

for (const harness of ['claude', 'codex', 'opencode', 'kilo']) {
  test(`${harness}: every step that is kept is in the default answer, in 1,000 bytes, for each role, set of tools, review streak and seat`, (t) => check(t,
    each([['harness', [harness]], ['role', MATRIX_ROLES], ['tools', ['present', 'missing']], ['streak', [0, 4]], ['seat', ['open', 'blocked']]])));
}

test('the same for the roles with steps of their own: the advisor first, the money run', (t) => check(t,
  each([['harness', ['claude', 'opencode', 'kilo']], ['role', Object.keys(FEATURE_ROLE).filter((role) => !MATRIX_ROLES.includes(role))], ['tools', ['present']], ['streak', [4]], ['seat', ['open', 'blocked']]])));

test('the same for a project path of 220 characters, where every answer leaves lines out', (t) => check(t,
  each([['harness', ['claude', 'opencode']], ['role', Object.keys(FEATURE_ROLE)], ['tools', ['missing']], ['streak', [0, 4]], ['seat', ['open']], ['length', [220]]])));

test('the same right after a profile change, which is said once: a real dispatch and a dry run', (t) => check(t,
  each([['harness', ['claude', 'opencode', 'kilo']], ['role', Object.keys(FEATURE_ROLE)], ['tools', ['missing']], ['streak', [4]], ['seat', ['open', 'blocked']], ['profile', [true]], ['dry', [false, true]]])));

test('a dispatch that cannot store its files prints the full text, and names no place to read more', async (t) => {
  const common = { harness: 'claude', tools: 'missing', profile: true };
  const cases = [
    { ...common, role: 'security review', streak: 0, seat: 'open' },
    { ...common, role: 'critical payments implementation', streak: 4, seat: 'open' },
    { ...common, role: 'security implementation', streak: 0, seat: 'blocked', card: true },
  ];
  // The same dispatch in a project of its own, with --explain: its text is the full one.
  const same = ({ out, base }) => out.replaceAll(base, '<base>').replace(/\bs-[0-9a-z-]+/g, '<card>');
  const failed = [];
  for (const item of cases) {
    const [answer, full] = await Promise.all([combination(t, { ...item, unwritable: true }), combination(t, { ...item, explain: true })]);
    const lines = answer.out.split('\n');
    const missing = [
      ...[...answer.json.next.map((step) => `next: ${step}`), ...(answer.json.escalation?.lines ?? []).map((line) => `escalation: ${line}`), DISPATCH_ALONE_LINE, PROFILE_CHANGED].filter((line) => !lines.includes(line)),
      ...same(full).split('\n').filter((line) => !same(answer).split('\n').includes(line)),
      ...(/^budget: recorded as .*%\)$/m.test(answer.out) ? [] : ['the budget line']),
      ...(item.seat === 'blocked' && !/^next: BLOCKED: .*its format: /m.test(answer.out) ? ['the BLOCKED step'] : []),
      ...(item.card && !(answer.json.card_block && BODY.trim().split('\n').every((line) => lines.includes(line))) ? ['the card block'] : []),
    ];
    if (missing.length > 0) failed.push(`${item.role}: missing\n  ${missing.map((line) => line.slice(0, 160)).join('\n  ')}\n${answer.out}`);
    else if (/^more: |could not be stored/m.test(answer.out)) failed.push(`${item.role}: it names another place\n${answer.out}`);
    else assert.equal(same(answer), same(full), 'one text, whichever way it is asked for');
  }
  assert.equal(failed.length, 0, failed.join('\n'));
});

test('the combinations above reach the steps they are there for', () => {
  const unseen = WORDING.filter((row) => !seen.has(row)).map((row) => String(row.step));
  assert.deepEqual(unseen, []);
});
