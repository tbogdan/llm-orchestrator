// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// Where a gate is narrower than it was: a release refused for a piped test run says why; and a waiver of the impact map or
// the end-to-end test follows a question that names it. Everything goes through `handleHook`.
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { handleHook } from '../lib/flow-gate.mjs';
import { skippableIds } from '../lib/tool-use.mjs';
import { dodBench, refusal } from './fixtures/dod-bench.mjs';
import { validate } from './schema-validator.mjs';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const CLI = 'node "/rt/bin/llm-orchestrator.mjs"';
const HOME = '/nonexistent-home';

const decision = (answer) => answer?.hookSpecificOutput?.permissionDecision ?? null;
const reasonOf = (answer) => answer?.hookSpecificOutput?.permissionDecisionReason ?? '';
function allowed(answer, what) {
  assert.notEqual(decision(answer), 'deny', `${what} must be allowed, but was refused: ${reasonOf(answer)}`);
  return answer;
}

/** One session in a temporary project. `type: null` leaves no run open. */
async function session(t, { type = 'REFACTOR' } = {}) {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'descope-gate-')));
  t.after(() => rm(base, { recursive: true, force: true }));
  const project = join(base, 'project');
  await mkdir(join(project, '.git'), { recursive: true });
  const cwd = project;
  const skips = skippableIds().filter((id) => !['review', 'delegation'].includes(id)).join(',');
  const env = { LLM_ORCHESTRATOR_STATE: join(base, 'state'), LLM_ORCHESTRATOR_SKIP_TOOLS: skips };
  let now = Date.now();
  let calls = 0;
  const send = (hook_event_name, extra = {}) => handleHook({
    payload: { hook_event_name, session_id: 's1', cwd, ...extra },
    project: cwd, env, home: HOME, cli: CLI, now: (now = Math.max(Date.now(), now + 1000)), readDeadline: 60_000,
  });
  const pre = (tool_name, tool_input, extra = {}) => send('PreToolUse', { tool_name, tool_input, tool_use_id: `u${++calls}`, ...extra });
  const bash = (command, extra) => pre('Bash', { command }, extra);
  /** A shell call that ran and exited 0. */
  const ran = async (command) => {
    const id = `b${++calls}`;
    const answer = allowed(await send('PreToolUse', { tool_name: 'Bash', tool_input: { command }, tool_use_id: id }), command);
    await send('PostToolUse', { tool_name: 'Bash', tool_input: { command }, tool_response: { stdout: '', stderr: '', interrupted: false }, tool_use_id: id });
    return answer;
  };
  const state = async () => JSON.parse(await readFile(join(project, '.orchestrator-run', 'sessions', 's1.json'), 'utf8'));
  if (type) {
    allowed(await pre('Skill', { skill: 'orchestrate-core' }), 'loading the skill');
    allowed(await bash(`llm-orchestrator run start --type ${type} --shards 1`), 'run start');
  }
  return { project, pre, bash, ran, state };
}

/** Inline the local `$ref`s so the shared validator (no $ref support) checks the whole shape. */
function deref(node, rootSchema = node) {
  if (Array.isArray(node)) return node.map((entry) => deref(entry, rootSchema));
  if (!node || typeof node !== 'object') return node;
  if (typeof node.$ref === 'string' && node.$ref.startsWith('#/')) {
    const target = node.$ref.slice(2).split('/').reduce((value, key) => value?.[key], rootSchema);
    return deref({ ...target, ...Object.fromEntries(Object.entries(node).filter(([key]) => key !== '$ref')) }, rootSchema);
  }
  return Object.fromEntries(Object.entries(node).map(([key, value]) => [key, deref(value, rootSchema)]));
}

/** The session and its open run validate against the flow-ledger schema (the run checked whole: it forbids unknown keys). */
async function validSession(saved, what) {
  const ledger = JSON.parse(await readFile(join(ROOT, 'schemas', 'flow-ledger.schema.json'), 'utf8'));
  assert.deepEqual(validate({ ...ledger.$defs.session, $defs: ledger.$defs }, saved), [], `${what}: the session validates`);
  assert.deepEqual(validate(deref({ ...ledger.$defs.run, $defs: ledger.$defs }), saved.run), [], `${what}: the run validates`);
}

// ------------------------------------------------------------------ DEPLOY: the test run's exit status
test('deploy: a test run that redirects its output to a log and passes releases the push', async (t) => {
  const s = await session(t, { type: 'DEPLOY' });
  await s.ran('npm test > out.log 2>&1');
  allowed(await s.bash('git push origin main'), 'the push');
});

test('deploy: a piped test run does not release the push and the refusal says the pipe hides the exit status', async (t) => {
  const s = await session(t, { type: 'DEPLOY' });
  await s.ran('npm test | grep x');
  const saved = await s.state();
  assert.equal(saved.run.tests_hidden, true, 'the ledger keeps that the status was hidden');
  await validSession(saved, 'tests_hidden');
  const answer = await s.bash('git push origin main');
  assert.equal(decision(answer), 'deny', 'the push must be refused');
  assert.match(reasonOf(answer), /pipe[^.]*hides[^.]*exit status/i);
});

test('deploy: a refused push with no hidden test run gives the refusal as before', async (t) => {
  const s = await session(t, { type: 'DEPLOY' });
  const answer = await s.bash('git push origin main');
  assert.equal(decision(answer), 'deny');
  assert.doesNotMatch(reasonOf(answer), /hides/);
});

// ------------------------------------------------------------------ the impact and e2e waivers follow a question naming them
/** A reviewed FEATURE run whose close is held for the impact map. */
async function impactHold(t) {
  const b = await dodBench(t);
  await b.open('FEATURE');
  await b.change('src/report.mjs');
  await b.review();
  assert.match(await b.close() ?? '', /impact/i, 'setup: the close is held for the impact map');
  return b;
}

const skipImpact = ['tools', 'skip', 'impact', '--reason', 'the user said so'];
const skipE2e = ['tools', 'skip', 'e2e', '--reason', 'the user said so'];

test('impact: a skip after an answered question about something else does not release the impact hold', async (t) => {
  const b = await impactHold(t);
  await b.answer('Which colour should the download button be?');
  const skip = await b.command(skipImpact);
  assert.notEqual(refusal(skip.hook), null, 'the skip is refused');
  assert.match(await b.close() ?? '', /impact/i, 'the close is still held');
});

test('impact: a skip after an answered question naming the impact map releases the impact hold', async (t) => {
  const b = await impactHold(t);
  await b.answer('Waive the impact map for this run?');
  const saved = await b.session();
  assert.deepEqual(saved.run?.answered_about, ['impact'], 'the ledger keeps which check the answered question named');
  await validSession(saved, 'answered_about');
  const skip = await b.command(skipImpact);
  assert.equal(refusal(skip.hook), null, 'the skip is accepted');
  assert.doesNotMatch(await b.close() ?? '', /impact/i);
});

test('impact: a skip after an answered question that only uses the word impact does not release the impact hold', async (t) => {
  const b = await impactHold(t);
  await b.answer('What is the performance impact of this change on the dashboard?');
  const skip = await b.command(skipImpact);
  assert.notEqual(refusal(skip.hook), null, 'the skip is refused');
  assert.match(await b.close() ?? '', /impact/i, 'the close is still held');
});

test('impact: a skip after an answered question that quotes `tools skip impact` releases the impact hold', async (t) => {
  const b = await impactHold(t);
  await b.answer('May I run `tools skip impact` for this run?');
  const skip = await b.command(skipImpact);
  assert.equal(refusal(skip.hook), null, 'the skip is accepted');
});

test('e2e: a skip after an unrelated question is refused; after a question naming end-to-end or e2e it is accepted', async (t) => {
  for (const [question, accepted] of [
    ['Which colour should the download button be?', false],
    ['Skip the end-to-end test for this run?', true],
    ['Skip the e2e sandbox test?', true],
  ]) {
    const b = await impactHold(t);
    await b.answer(question);
    const skip = await b.command(skipE2e);
    assert.equal(refusal(skip.hook) === null, accepted, `${question}: ${refusal(skip.hook)}`);
  }
});

test('skip refusal: it names the literal words for each unnamed check, and a question in another language with them is accepted', async (t) => {
  const b = await impactHold(t);
  await b.answer('Which colour should the download button be?');
  const both = refusal(await b.shell('llm-orchestrator tools skip impact && llm-orchestrator tools skip e2e'));
  assert.ok(both, 'both skips are refused');
  for (const words of ['`impact map` (or `tools skip impact`)', '`e2e` (or `end-to-end`)', 'in any language', 'exactly as shown']) {
    assert.ok(both.includes(words), `the refusal holds ${words}: ${both}`);
  }
  const one = refusal((await b.command(skipImpact)).hook);
  assert.ok(one.includes('`impact map`') && !one.includes('`end-to-end`'), `only the unnamed check is listed: ${one}`);

  const other = await impactHold(t);
  await other.answer('Renunțăm la impact map și la testul e2e pentru această rulare?');
  assert.equal(refusal((await other.command(skipImpact)).hook), null, 'impact skip accepted');
  assert.equal(refusal((await other.command(skipE2e)).hook), null, 'e2e skip accepted');
});
