// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// Group 7, routing and dispatch rows (one test per row of the frozen acceptance matrix):
//   R7-1  the reviewer charter also appears for area auth (the enforcement areas are security and auth)
//   R7-2  the security area words cover their forms (sanitizing, encrypts, decrypting, rbac, cors, csp, cipher): area only
//   R7-3  a confirmation followed by a short reference ("Da, continua cu grupul 6") is a confirmation; a real instruction is not
//   R7-4  Django-style test_settings.py and settings_test.py are no test paths (a light run still refuses a risk word there)
//   R7-5  `dispatch --phase re_review` on security or auth routes one tier below the first review's, never below the floor
// Everything goes through the real `dispatch` command, the real flow gate and the real lib functions.
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { complexityFor } from '../lib/complexity.mjs';
import { handleHook } from '../lib/flow-gate.mjs';
import { areaOfPath, isRiskPath } from '../lib/risk-paths.mjs';
import { promptShape } from '../lib/signals.mjs';
import { fixture, linesWith } from './dispatch-fixture.mjs';

const REVIEW = ['--task-type', 'FEATURE', '--phase', 'review', '--role', 'llm-orchestrator:code-reviewer'];
const RE_REVIEW = ['--task-type', 'FEATURE', '--phase', 're_review', '--role', 'llm-orchestrator:code-reviewer'];
const WRITER = ['--task-type', 'FEATURE', '--phase', 'implementation', '--role', 'llm-orchestrator:backend-fixer'];
const CHARTER = [/regression/i, /known-gap/i];
const FIRST = 'fix the checkout total rounding in the cart';
const brief = (run) => JSON.parse(run.stdout);

// ------------------------------------------------------------------ R7-1
test('R7-1: a review dispatch on area auth prints the reviewer charter (block on regressions, new heuristic gaps are known-gap candidates), as it does on security', async (t) => {
  const f = await fixture(t);
  for (const phase of ['review', 're_review']) {
    for (const area of ['security', 'auth']) {
      const run = f.dispatch(['--task-type', 'FEATURE', '--phase', phase, '--role', 'llm-orchestrator:code-reviewer', '--area', area]);
      assert.equal(run.status, 0, run.stderr);
      const lines = linesWith(run.stdout, ...CHARTER);
      assert.equal(lines.length >= 1, true, `${phase} on area ${area} prints no charter line:\n${run.stdout}`);
      assert.match(lines[0], /block/i, `${phase} on area ${area}`);
    }
  }
});

test('R7-1: the charter stays absent on a first review in a non-enforcement area', async (t) => {
  const f = await fixture(t, { request: FIRST });
  for (const area of ['none', 'business-logic', 'payments']) {
    const run = f.dispatch([...REVIEW, '--area', area]);
    assert.equal(run.status, 0, run.stderr);
    assert.equal(linesWith(run.stdout, /known-gap/i).length, 0, `area ${area}:\n${run.stdout}`);
  }
});

// ------------------------------------------------------------------ R7-2
test('R7-2: the security words cover their forms and rbac, cors, csp, cipher: they give the security area', async (t) => {
  const forms = ['sanitizing', 'sanitized', 'encrypting', 'encrypts', 'encrypted', 'decrypting', 'rbac', 'cors', 'csp', 'cipher'];
  const missing = forms.filter((word) => areaOfPath(`lib/${word}.mjs`) !== 'security');
  assert.deepEqual(missing, [], `words that give no security area: ${missing.join(', ')}`);
  for (const path of ['src/RbacPolicy.ts', 'config/cors.js', 'src/middleware/csp-headers.ts', 'lib/Cipher.java', 'lib/sanitizing_input.py', 'app/EncryptsFields.rb']) {
    assert.equal(areaOfPath(path), 'security', path);
  }
  // Through dispatch: a writer on such a file, with the area left at none, routes at the security floor.
  const f = await fixture(t);
  const run = f.dispatch([...WRITER, '--area', 'none', '--files', 'src/rbac.ts'], { json: true });
  assert.equal(run.status, 0, run.stderr);
  assert.equal(brief(run).dispatch.routed_pair, 'X T3', 'the security implementation floor');
  assert.equal(brief(run).learning.signature, 'FEATURE/implementation/security');
});

test('R7-2: a word that only contains one of them is none, a document is none, and rbac, cors, csp, cipher are area only (no risk refusal)', () => {
  for (const path of ['lib/corsair.mjs', 'lib/cspan.mjs', 'lib/ciphertextless.mjs', 'docs/sanitizing-notes.md', 'src/ui/Button.tsx']) {
    assert.equal(areaOfPath(path), null, path);
  }
  for (const word of ['rbac', 'cors', 'csp', 'cipher']) {
    assert.equal(areaOfPath(`lib/${word}.mjs`), 'security', `lib/${word}.mjs gives the area`);
    assert.equal(isRiskPath(`lib/${word}.mjs`), false, `lib/${word}.mjs is area only, no risk path`);
  }
});

// ------------------------------------------------------------------ R7-3
test('R7-3: a confirmation followed by a short reference is a confirmation; a real instruction is not', () => {
  // English only: the orchestrator has no confirmation words of another language; the model maps the user's language.
  const confirmations = ['yes, continue with group 6', 'ok, go ahead with the plan', 'yes do it', 'yes continue', 'yes'];
  const instructions = ['yes, and also add X to Y', 'yes, add retry logic to the fetcher', 'ok, now rename parseDate in lib/date.mjs'];
  const wrong = [
    ...confirmations.filter((text) => promptShape(text).confirmation !== true).map((text) => `"${text}" must be a confirmation`),
    ...instructions.filter((text) => promptShape(text).confirmation !== false).map((text) => `"${text}" must not be a confirmation`),
  ];
  assert.deepEqual(wrong, []);
  // Sample input; the orchestrator has no lexicon: a confirmation in another language is not read as one by the gate.
  for (const text of ['Da, continuă cu grupul 6', 'Da continua']) assert.equal(promptShape(text).confirmation, false, text);
});

test('R7-3: a request file holding such a reference gets the confirmation treatment (MODERATE by default), a real instruction does not', async (t) => {
  for (const text of ['yes, continue with group 6', 'ok, go ahead with the plan', 'yes do it']) {
    const f = await fixture(t, { request: text });
    const read = await complexityFor({ project: f.project, env: { LLM_ORCHESTRATOR_SESSION: f.session } });
    assert.deepEqual([read.complexity, read.source], ['MODERATE', 'default'], `"${text}" is no evidence of complexity`);
  }
  const f = await fixture(t, { request: 'yes, and also add X to Y' });
  const read = await complexityFor({ project: f.project, env: { LLM_ORCHESTRATOR_SESSION: f.session } });
  assert.notEqual(read.source, 'default', 'an instruction is evidence, so it is not read as a bare confirmation');
});

// ------------------------------------------------------------------ R7-4
// A light run refuses a path with a security risk word; a test path is spared the words the security area added (csrf,
// hmac, ...). `test_settings.py` and `settings_test.py` are Django settings modules that run in production-like setups:
// they are no test, so the risk word in their path refuses them as in any other source file.
async function lightRun() {
  const root = await mkdtemp(join(tmpdir(), 'r74-'));
  const home = await mkdtemp(join(tmpdir(), 'r74-home-'));
  await mkdir(join(root, '.git'));
  await mkdir(join(root, '.orchestrator-run'));
  let now = Date.now();
  let calls = 0;
  const send = (hook_event_name, extra = {}) => handleHook({ payload: { hook_event_name, session_id: 's1', cwd: root, tool_use_id: `t${++calls}`, ...extra }, project: root, env: {}, home, now: (now += 1000) });
  const tool = (tool_name, tool_input) => send('PreToolUse', { tool_name, tool_input });
  await send('UserPromptSubmit', { prompt: 'fix the typo in the helper text' });
  await tool('Skill', { skill: 'orchestrate-core' });
  await tool('Bash', { command: 'llm-orchestrator run start --light --type BUG_FIX' });
  const edit = (path) => tool('Edit', { file_path: join(root, path), old_string: 'a', new_string: 'b' });
  return { root, home, edit };
}
const denial = (output) => (output?.hookSpecificOutput?.permissionDecision === 'deny' ? output.hookSpecificOutput.permissionDecisionReason : null);

test('R7-4: test_settings.py and settings_test.py are no test paths: a light run refuses a risk word there, and still spares a real test file', async (t) => {
  const refused = ['src/csrf/test_settings.py', 'src/hmac/settings_test.py', 'app/sanitize/test_settings.py', 'app/encrypt/settings_test.py'];
  const spared = ['src/csrf/test_csrf.py', 'src/csrf/csrf_test.py', 'src/hmac/signer_test.py', 'src/sanitize.test.js'];
  const wrong = [];
  for (const path of [...refused, ...spared]) {
    const g = await lightRun();
    t.after(() => Promise.all([rm(g.root, { recursive: true, force: true }), rm(g.home, { recursive: true, force: true })]));
    const reason = denial(await g.edit(path));
    if (refused.includes(path) && !/risk area/.test(reason ?? '')) wrong.push(`${path} must be refused as a risk area, got ${JSON.stringify(reason)}`);
    if (spared.includes(path) && reason !== null) wrong.push(`${path} is a real test file and must be allowed, got ${JSON.stringify(reason)}`);
  }
  assert.deepEqual(wrong, []);
});

// ------------------------------------------------------------------ R7-5
test('R7-5: re_review on security or auth routes one tier below the first review (X T4 to X T3), never below the implementation floor, and says why', async (t) => {
  const f = await fixture(t, { request: FIRST });
  for (const area of ['security', 'auth']) {
    const first = brief(f.dispatch([...REVIEW, '--area', area], { json: true }));
    assert.equal(first.dispatch.routed_pair, 'X T4', `the first review on ${area} keeps the review floor`);
    const run = f.dispatch([...RE_REVIEW, '--area', area], { json: true });
    assert.equal(run.status, 0, run.stderr);
    const { dispatch } = brief(run);
    assert.equal(dispatch.routed_pair, 'X T3', `re_review on ${area}: one tier below the first review, and X T3 is the ${area} implementation floor`);
    assert.equal(dispatch.thinking_level, 'T3');
    assert.equal(dispatch.tier, 'X', 'never below the area implementation floor (X T3)');
    assert.equal(dispatch.independent_review, true, 'a lower tier does not make the reviewer any less independent');
    const why = dispatch.why.filter((line) => /re[_ -]?review/i.test(line) && /(first review|one tier)/i.test(line));
    assert.equal(why.length >= 1, true, `the why list says the re-review routes below the first review:\n${dispatch.why.join('\n')}`);
    const text = f.dispatch([...RE_REVIEW, '--area', area]).stdout;
    assert.equal(linesWith(text, /^why:/, /re[_ -]?review/i, /(first review|one tier)/i).length >= 1, true, `the printed brief says why:\n${text}`);
  }
});

test('R7-5: re_review in another area, and a first review on security, keep their routing', async (t) => {
  const f = await fixture(t, { request: FIRST });
  const pair = (phase, area) => brief(f.dispatch(['--task-type', 'FEATURE', '--phase', phase, '--role', 'llm-orchestrator:code-reviewer', '--area', area], { json: true })).dispatch.routed_pair;
  assert.equal(pair('review', 'security'), 'X T4');
  assert.equal(pair('re_review', 'business-logic'), 'X T3');
  assert.equal(pair('re_review', 'payments'), 'X T4', 'the step-down is for security and auth only');
});

// ------------------------------------------------------------------ R7-5 (review findings)
// The step down is the phase's own seat: a stated risk is the user's or the model's word that more depends on this work,
// and `risk_to_review_floor.critical` (X T4) is a floor of its own. A re-review on security or auth that carries
// `--risk critical` keeps X T4; the same re-review with no risk steps down to X T3 (the row above).
test('R7-5: re_review on security or auth with --risk critical stays X T4: the risk floor is not stepped down', async (t) => {
  const f = await fixture(t, { request: FIRST });
  for (const area of ['security', 'auth']) {
    const run = f.dispatch([...RE_REVIEW, '--area', area, '--risk', 'critical'], { json: true });
    assert.equal(run.status, 0, run.stderr);
    const { dispatch } = brief(run);
    assert.equal(dispatch.routed_pair, 'X T4', `re_review on ${area} with --risk critical keeps the critical review floor:\n${dispatch.why.join('\n')}`);
    assert.equal(dispatch.thinking_level, 'T4', area);
    assert.equal(dispatch.independent_review, true, area);
  }
});

test('R7-5: re_review on security or auth without --risk still steps down to X T3 (the step-down is only for a floor the area set)', async (t) => {
  const f = await fixture(t, { request: FIRST });
  for (const area of ['security', 'auth']) {
    const run = f.dispatch([...RE_REVIEW, '--area', area], { json: true });
    assert.equal(run.status, 0, run.stderr);
    assert.equal(brief(run).dispatch.routed_pair, 'X T3', `re_review on ${area} with no risk`);
  }
});
