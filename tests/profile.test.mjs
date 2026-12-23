// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// The cost profile (adaptive orchestration, Task 6): economy | balanced | quality, per project with a global
// fallback. Precedence everywhere: risk floor > failed-round step-up (one tier, once) > profile. So an economy
// profile saves on read-only and mechanical work and never lowers money, auth or migration work, and a failed
// round still steps up. A phrase in the user's prompt changes only the project profile, and the next dispatch
// brief says so. The pure functions come from `lib/profile.mjs`; the rest goes through the real CLI and the hook.
//
// Interfaces these tests fix where the plan leaves them open:
//   - the project profile file is `.orchestrator-run/profile.json` = `{ "profile": <name>, "source": <text> }`, the
//     global one `<state root>/profile.json` with the same shape; a prompt phrase writes source 'prompt';
//   - `readProfile` may be sync or async (the tests await it); an unknown name in the only file present reads as 'balanced';
//   - `applyProfile(pair, role, area, profile, matrix)`: `pair` is 'S T2'-style, `area` 'none' or an area name, `matrix`
//     is the parsed registries/routing-matrix.json (which gains a `profiles` block); it returns a pair string;
//   - economy: a read-only role goes to the W tier, the test-engineer (E2E running) is capped at S, a pair never goes
//     below its risk floor; quality: a writing role's thinking level goes up one notch (S T2 to S T3), nothing else moves;
//   - the JSON brief carries `profile: { name, source }`; the text brief prints `profile: <name> (<source words>)`,
//     and for a change made by a prompt the line says `prompt`.
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { handleHook } from '../lib/flow-gate.mjs';
import { writeRequest } from '../lib/request-file.mjs';
import { recordRound, topicKey } from '../lib/signals.mjs';

const BIN = fileURLToPath(new URL('../bin/dispatch.mjs', import.meta.url));
const MATRIX = JSON.parse(await readFile(fileURLToPath(new URL('../registries/routing-matrix.json', import.meta.url)), 'utf8'));
// A missing module is a failure of each test that needs it, not one load error for the file.
const lib = await import('../lib/profile.mjs').catch(() => ({}));
const need = (name) => {
  assert.equal(typeof lib[name], 'function', `lib/profile.mjs exports ${name}`);
  return lib[name];
};
const KEY = 'a1b2c3d4'.repeat(8);
const FIRST = 'fix the checkout total rounding in the cart';
const NOW = Date.parse('2026-12-03T10:00:00Z');
const CLI = 'node "/rt/bin/llm-orchestrator.mjs"';

const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('LLM_ORCHESTRATOR_') && !name.startsWith('CLAUDE')));
const tierOf = (pair) => pair.split(' ')[0];
const RANK = { W: 0, S: 1, X: 2, F: 3 };

async function fixture(t, { profile = null, globalProfile = null, signals = {} } = {}) {
  const base = await mkdtemp(join(tmpdir(), 'profile-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const project = join(base, 'project');
  const state = join(base, 'state');
  await mkdir(join(project, '.git'), { recursive: true });
  await mkdir(join(project, '.orchestrator-run', 'sessions'), { recursive: true });
  await mkdir(state, { recursive: true });
  await writeFile(join(state, 'signal-key'), `${KEY}\n`, { mode: 0o600 });
  await writeRequest(project, 's1', [FIRST]);
  await writeFile(join(project, '.orchestrator-run', 'sessions', 's1.json'), JSON.stringify({ signals }));
  if (profile) await writeFile(join(project, '.orchestrator-run', 'profile.json'), JSON.stringify({ profile, source: 'test' }));
  if (globalProfile) await writeFile(join(state, 'profile.json'), JSON.stringify({ profile: globalProfile, source: 'test' }));
  return { project, state, home: base };
}

function dispatch(f, args, { json = true } = {}) {
  const run = spawnSync(process.execPath, [BIN, '--task-type', 'BUG_FIX', ...args, '--dry-run', ...(json ? ['--json'] : ['--explain']), '--harness', 'claude', '--project', f.project],
    { encoding: 'utf8', env: { ...cleanEnv(), HOME: f.home, LLM_ORCHESTRATOR_STATE: f.state, LLM_ORCHESTRATOR_SESSION: 's1' } });
  assert.equal(run.status, 0, `dispatch exited ${run.status}: ${run.stderr}`);
  return json ? JSON.parse(run.stdout) : run.stdout;
}
const fix = (area = 'none') => ['--phase', 'fix', '--role', 'backend-fixer', '--area', area];
const failedReview = () => {
  const topic = topicKey({ requestText: FIRST, files: [] }, { key: KEY });
  let at = NOW;
  return ['implementation', 'review', 'implementation'].reduce((state, kind) => recordRound(state, topic, kind, { now: (at += 1000) }), {});
};

// ------------------------------------------------------------------ the five tests the plan lists
test('economy routes explore and E2E-running roles to W/S', () => {
  const apply = need('applyProfile');
  assert.equal(tierOf(apply('S T3', 'explore', 'none', 'economy', MATRIX)), 'W');
  assert.equal(tierOf(apply('S T3', 'route-data-flow-tracer', 'none', 'economy', MATRIX)), 'W');
  const e2e = apply('X T3', 'test-engineer', 'none', 'economy', MATRIX);
  assert.ok(['W', 'S'].includes(tierOf(e2e)), `the test-engineer is capped at S under economy, got ${e2e}`);
  // The same inputs under balanced are left as routed.
  assert.equal(apply('S T3', 'explore', 'none', 'balanced', MATRIX), 'S T3');
  assert.equal(apply('X T3', 'test-engineer', 'none', 'balanced', MATRIX), 'X T3');
});

test('economy never lowers a risk floor (payments implementation stays X T3)', async (t) => {
  const apply = need('applyProfile');
  for (const area of ['payments', 'auth', 'schema-migration']) {
    assert.equal(apply('X T3', 'backend-fixer', area, 'economy', MATRIX), 'X T3', `${area} implementation`);
    assert.equal(apply('X T4', 'code-reviewer', area, 'economy', MATRIX), 'X T4', `${area} review`);
    // Even a read-only role keeps the non-writing floor of the area.
    assert.equal(apply('S T3', 'explore', area, 'economy', MATRIX), 'S T3', `${area} read-only work`);
  }
  const f = await fixture(t, { profile: 'economy' });
  for (const area of ['payments', 'auth', 'schema-migration']) {
    assert.equal(dispatch(f, fix(area)).dispatch.routed_pair, 'X T3', `dispatch, ${area}`);
  }
});

test('economy still steps up once after a failed review', async (t) => {
  const f = await fixture(t, { profile: 'economy', signals: failedReview() });
  const brief = dispatch(f, fix());
  assert.equal(brief.dispatch.tier, 'X', 'the failed round steps up one tier even in economy');
  // Never beyond one step: the frontier tier is not reached by a profile or by the step-up on a non-risk fix.
  assert.notEqual(brief.dispatch.tier, 'F');
});

test('a failed review on a payments fix under economy is never below the risk floor', async (t) => {
  const f = await fixture(t, { profile: 'economy', signals: failedReview() });
  const pair = dispatch(f, fix('payments')).dispatch.routed_pair;
  assert.ok(RANK[tierOf(pair)] >= RANK.X, `risk floor first: got ${pair}`);
});

test('a prompt phrase adds a note and changes nothing; `profile set` changes it and the next brief echoes the change once', async (t) => {
  const f = await fixture(t, {});
  const send = (prompt) => handleHook({
    payload: { hook_event_name: 'UserPromptSubmit', session_id: 's1', cwd: f.project, prompt },
    project: f.project, env: { LLM_ORCHESTRATOR_STATE: f.state }, home: '/nonexistent-home', cli: CLI, now: NOW,
  });
  const profilePath = join(f.project, '.orchestrator-run', 'profile.json');
  const plain = await send('fix the checkout total rounding in the cart');
  assert.doesNotMatch(plain?.hookSpecificOutput?.additionalContext ?? '', /profile set/, 'an ordinary prompt gets no note');

  // Sample input; the orchestrator has no lexicon: a non-English phrase adds no note (the model maps the user's language).
  const foreign = await send('da, dar mergi pe economie de acum');
  assert.doesNotMatch(foreign?.hookSpecificOutput?.additionalContext ?? '', /profile set/, 'no profile phrase of another language');
  const phrased = await send('yes, but switch to economy from now on');
  assert.match(phrased?.hookSpecificOutput?.additionalContext ?? '', /profile set economy/, 'the phrase adds a note that names the command');
  assert.equal(await readFile(profilePath, 'utf8').catch(() => null), null, 'a phrase changes no profile file');
  assert.equal(await readFile(join(f.state, 'profile.json'), 'utf8').catch(() => null), null, 'nor the global one');
  assert.equal(dispatch(f, fix()).profile?.name, 'balanced', 'the next brief still runs balanced');

  // The model decided the user meant it: the one command that changes the profile.
  const set = spawnSync(process.execPath, [fileURLToPath(new URL('../bin/llm-orchestrator.mjs', import.meta.url)), 'profile', 'set', 'economy', '--project', f.project],
    { encoding: 'utf8', env: { ...cleanEnv(), HOME: f.base ?? f.home, LLM_ORCHESTRATOR_STATE: f.state } });
  assert.equal(set.status, 0, set.stderr);
  const saved = JSON.parse(await readFile(profilePath, 'utf8'));
  assert.equal(saved.profile, 'economy');
  assert.equal(saved.source, 'cli');
  assert.equal(await readFile(join(f.state, 'profile.json'), 'utf8').catch(() => null), null, 'only the project profile changes');

  const first = dispatch(f, fix(), { json: false });
  assert.match(first, /^profile changed: balanced -> economy$/m, 'the first brief after the change says so');
  assert.match(first, /^profile: economy\b.*cli/m);
  const second = dispatch(f, fix(), { json: false });
  assert.doesNotMatch(second, /profile changed/, 'once');
  assert.match(second, /^profile: economy\b/m, 'but the profile line stays');
  assert.deepEqual({ name: dispatch(f, fix()).profile?.name, source: dispatch(f, fix()).profile?.source }, { name: 'economy', source: 'cli' });

  // Another project of the same user is untouched.
  const other = await fixture(t, {});
  assert.equal(dispatch(other, fix()).profile?.name, 'balanced');
});

test('quality raises implementation one level', async (t) => {
  const apply = need('applyProfile');
  assert.equal(apply('S T2', 'backend-fixer', 'none', 'quality', MATRIX), 'S T3');
  assert.equal(apply('S T2', 'frontend-fixer', 'none', 'quality', MATRIX), 'S T3');
  // Only implementation moves: read-only work and reviews are routed as they were.
  assert.equal(apply('W T0-T1', 'explore', 'none', 'quality', MATRIX), 'W T0-T1');
  assert.equal(apply('S T2', 'code-reviewer', 'none', 'quality', MATRIX), 'S T2');
  const f = await fixture(t, { profile: 'quality' });
  assert.equal(dispatch(f, fix()).dispatch.routed_pair, 'S T3');
});

// ------------------------------------------------------------------ the pure functions around it
test('profileFromPrompt recognises the user\'s phrases, in any case, and nothing else', () => {
  const read = need('profileFromPrompt');
  for (const text of ['economy', 'Economy, please', 'switch to economy', 'make it cheaper']) assert.equal(read(text), 'economy', text);
  for (const text of ['quality first please', 'Quality first']) assert.equal(read(text), 'quality', text);
  for (const text of ['fix the checkout total rounding in the cart', 'yes, continue', '', null, undefined]) assert.equal(read(text), null, String(text));
  // Sample input; the orchestrator has no lexicon: the phrases are English only, the model maps the user's language.
  for (const text of ['pe economie', 'Pe Economie, te rog', 'economie', 'calitate', 'da, continua']) assert.equal(read(text), null, text);
});

test('readProfile prefers the project file, then the global file, then balanced', async (t) => {
  const read = need('readProfile');
  const none = await fixture(t, {});
  assert.equal(await read(none.project, none.state), 'balanced');
  const global = await fixture(t, { globalProfile: 'economy' });
  assert.equal(await read(global.project, global.state), 'economy');
  const both = await fixture(t, { profile: 'quality', globalProfile: 'economy' });
  assert.equal(await read(both.project, both.state), 'quality', 'the project profile wins');
  const broken = await fixture(t, { profile: 'cheapest' });
  assert.equal(await read(broken.project, broken.state), 'balanced', 'an unknown name is not a profile');
});
