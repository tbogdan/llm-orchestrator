// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// The `security` area is read off the paths a change touches: gates, guards, sanitizers, permissions, ACLs, sandboxes,
// CSRF/XSS, crypto and HMAC are security code. A dispatch that names a smaller area for such files routes at the security
// floor unless `--area-reason` says why. Everything goes through the real `dispatch` command.
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';

import { areaOfPath, areaOfPaths, isRiskPath } from '../lib/risk-paths.mjs';
import { fixture, linesWith } from './dispatch-fixture.mjs';

const WRITER = ['--task-type', 'FEATURE', '--phase', 'implementation', '--role', 'llm-orchestrator:backend-fixer'];
const brief = (run) => JSON.parse(run.stdout);

// ------------------------------------------------------------------ A1
test('A1: whole words of a code path that mark security code give the security area; the unambiguous ones are risk paths', () => {
  const words = ['gate', 'gates', 'guard', 'guards', 'sanitize', 'sanitizer', 'sanitization', 'sanitise', 'sanitiser', 'permission', 'permissions',
    'acl', 'sandbox', 'csrf', 'xss', 'crypto', 'encrypt', 'encryption', 'encrypted', 'decrypt', 'decryption', 'hmac'];
  for (const word of words) {
    assert.equal(areaOfPath(`lib/${word}.mjs`), 'security', `lib/${word}.mjs`);
  }
  for (const path of ['lib/flow-gate.mjs', 'lib/sanitizer.js', 'app/permissions.py', 'src/HmacSigner.ts', 'src/AclRules.java', 'infra/sandbox/run.sh']) {
    assert.equal(areaOfPath(path), 'security', path);
  }
  for (const path of ['lib/sanitizer.js', 'src/HmacSigner.ts', 'src/AclRules.java']) assert.equal(isRiskPath(path), true, path);
  assert.equal(areaOfPaths(['lib/flow-gate.mjs', 'lib/x.mjs']), 'security');
});

test('A1: auth wins over security, and a word that only contains a security word is not one', () => {
  assert.equal(areaOfPath('src/auth-guard.ts'), 'auth');
  assert.equal(areaOfPath('src/AuthGuard.ts'), 'auth');
  for (const path of ['aggregate.js', 'navigate.ts', 'lib/gateway.mjs', 'lib/guardian.mjs', 'lib/permissive.ts', 'src/ui/Button.tsx']) {
    assert.equal(areaOfPath(path), null, path);
    assert.equal(isRiskPath(path), false, path);
  }
});

test('A1: a document about a guard is not security code', () => {
  assert.equal(areaOfPath('docs/guard-notes.md'), null);
  assert.equal(areaOfPath('guard-notes.md'), null);
  assert.equal(isRiskPath('docs/guard-notes.md'), false);
  assert.equal(isRiskPath('docs/flow-gate.md'), false);
});

// ------------------------------------------------------------------ A2
test('A2: --files in a security path lifts a smaller declared area: the writer routes at X T3 and the brief names the files', async (t) => {
  const f = await fixture(t);
  const run = f.dispatch([...WRITER, '--area', 'business-logic', '--files', 'lib/flow-gate.mjs,lib/x.mjs'], { json: true });
  assert.equal(run.status, 0, run.stderr);
  const { dispatch, learning } = brief(run);
  assert.equal(dispatch.routed_pair, 'X T3', 'the security implementation floor, not the business-logic one (S T3)');
  assert.equal(dispatch.tier, 'X');
  assert.equal(learning.signature, 'FEATURE/implementation/security');
  const text = f.dispatch([...WRITER, '--area', 'business-logic', '--files', 'lib/flow-gate.mjs,lib/x.mjs']).stdout;
  assert.equal(linesWith(text, /security/, /lib\/flow-gate\.mjs/).length >= 1, true, `a line names the area and the file:\n${text}`);
});

test('A2: with --area-reason the declared area stands, however the files read', async (t) => {
  const f = await fixture(t);
  const run = f.dispatch([...WRITER, '--area', 'business-logic', '--area-reason', 'the gate here is a turnstile counter, no access decision', '--files', 'lib/flow-gate.mjs,lib/x.mjs'], { json: true });
  assert.equal(run.status, 0, run.stderr);
  const { dispatch, learning } = brief(run);
  assert.equal(dispatch.routed_pair, 'S T3');
  assert.equal(learning.signature, 'FEATURE/implementation/business-logic');
});

// ------------------------------------------------------------------ A3
test('A3: --area none with a security file gives security', async (t) => {
  const f = await fixture(t);
  const run = f.dispatch([...WRITER, '--area', 'none', '--files', 'lib/flow-gate.mjs'], { json: true });
  assert.equal(run.status, 0, run.stderr);
  const { dispatch, learning } = brief(run);
  assert.equal(dispatch.routed_pair, 'X T3');
  assert.equal(learning.signature, 'FEATURE/implementation/security');
});

test('A3: without --files nothing changes: a declared area and --area none are taken as named', async (t) => {
  const f = await fixture(t);
  const none = brief(f.dispatch([...WRITER, '--area', 'none'], { json: true }));
  assert.equal(none.dispatch.routed_pair, 'S T2');
  assert.notEqual(none.learning.signature, 'FEATURE/implementation/security');
  const named = brief(f.dispatch([...WRITER, '--area', 'business-logic'], { json: true }));
  assert.equal(named.dispatch.routed_pair, 'S T3');
  assert.equal(named.learning.signature, 'FEATURE/implementation/business-logic');
});

test('A3: --files that imply no area change nothing', async (t) => {
  const f = await fixture(t);
  const run = f.dispatch([...WRITER, '--area', 'none', '--files', 'lib/x.mjs,src/ui/Button.tsx,docs/guard-notes.md'], { json: true });
  assert.equal(run.status, 0, run.stderr);
  assert.equal(brief(run).dispatch.routed_pair, 'S T2');
});

// ------------------------------------------------------------------ review round 1, item 1
// The security words give the area; only the unambiguous ones are risk words. A gate, a sandbox, crypto or a permission
// is as often a feature flag, a demo, a price feed or an Android helper: the light and OPS fast paths stay open for them,
// as they were before the security area existed. A test file never closes them.
import { mkdir as mkdirR1, mkdtemp as mkdtempR1, readFile as readFileR1 } from 'node:fs/promises';
import { tmpdir as tmpdirR1 } from 'node:os';
import { join as joinR1 } from 'node:path';
import { handleHook } from '../lib/flow-gate.mjs';
import { decideRouting } from '../lib/complexity.mjs';

const AMBIGUOUS = ['tests/guard.test.js', 'sandbox/demo.js', 'k8s/sandbox/values.yaml', 'config/permissions.yml', 'src/featureGate.ts',
  'lib/feature-gates.ts', 'src/crypto/prices.ts', 'android/app/src/main/java/PermissionHelper.kt', 'examples/sandbox/app.tsx'];

test('R1: the ambiguous security words give the area but are no risk path; the unambiguous ones are both', () => {
  for (const path of AMBIGUOUS.filter((entry) => !entry.startsWith('tests/') && !entry.startsWith('k8s/'))) {
    assert.equal(areaOfPath(path), 'security', path);
    assert.equal(isRiskPath(path), false, `${path} is no risk path`);
  }
  for (const word of ['sanitize', 'sanitizer', 'sanitization', 'sanitise', 'sanitiser', 'csrf', 'xss', 'hmac', 'acl', 'acls', 'encrypt', 'encryption', 'encrypted', 'decrypt', 'decryption']) {
    assert.equal(isRiskPath(`lib/${word}.mjs`), true, `lib/${word}.mjs`);
  }
});

async function gateRun(prompt) {
  const root = await mkdtempR1(joinR1(tmpdirR1(), 'r1-'));
  const home = await mkdtempR1(joinR1(tmpdirR1(), 'r1-home-'));
  await mkdirR1(joinR1(root, '.git'));
  await mkdirR1(joinR1(root, '.orchestrator-run'));
  let now = Date.now();
  let calls = 0;
  const send = (hook_event_name, extra = {}) => handleHook({ payload: { hook_event_name, session_id: 's1', cwd: root, tool_use_id: `t${++calls}`, ...extra }, project: root, env: {}, home, now: (now += 1000) });
  const tool = (tool_name, tool_input, extra = {}) => send('PreToolUse', { tool_name, tool_input, ...extra });
  const edit = (path, extra = {}) => tool('Edit', { file_path: joinR1(root, path), old_string: 'a', new_string: 'b' }, extra);
  const state = async () => JSON.parse(await readFileR1(joinR1(root, '.orchestrator-run', 'sessions', 's1.json'), 'utf8'));
  await send('UserPromptSubmit', { prompt });
  await tool('Skill', { skill: 'orchestrate-core' });
  return { root, tool, edit, state, shell: (command) => tool('Bash', { command }) };
}
const deniedR1 = (output) => (output?.hookSpecificOutput?.permissionDecision === 'deny' ? output.hookSpecificOutput.permissionDecisionReason : null);

test('R1: a light run edits an ambiguous security path, or any test file, and stays light (as before the security area)', async () => {
  for (const path of ['tests/guard.test.js', 'sandbox/demo.js', 'src/featureGate.ts', 'lib/feature-gates.ts', 'src/crypto/prices.ts',
    'android/app/src/main/java/PermissionHelper.kt', 'examples/sandbox/app.tsx', 'tests/sanitizer.test.js', 'tests/csrf.test.mjs']) {
    const g = await gateRun('fix the typo in the helper text');
    await g.shell('llm-orchestrator run start --light --type BUG_FIX');
    assert.equal(deniedR1(await g.edit(path)), null, `light edit ${path}`);
    assert.equal(deniedR1(await g.edit('src/other.js')), null, `light edit after ${path}`);
  }
});

test('R1: a light run that edits an unambiguous security path is still refused', async () => {
  const g = await gateRun('fix the typo in the helper text');
  await g.shell('llm-orchestrator run start --light --type BUG_FIX');
  assert.match(deniedR1(await g.edit('src/utils/sanitizeHtml.ts')) ?? '', /risk area/);
});

test('R1: an OPS run edits an ambiguous security path or a test file (as before), and not an unambiguous one', async () => {
  for (const path of ['k8s/sandbox/values.yaml', 'config/permissions.yml', 'deploy/feature-gates.yaml', 'tests/fixtures/csrf.yaml']) {
    const g = await gateRun('bump the replica count in the cluster config');
    await g.shell('llm-orchestrator run start --type OPS --shards 1 --pre "replicas 2" --rollback "set replicas back to 2"');
    assert.equal(deniedR1(await g.edit(path)), null, `OPS edit ${path}`);
  }
  const g = await gateRun('bump the replica count in the cluster config');
  await g.shell('llm-orchestrator run start --type OPS --shards 1 --pre "replicas 2" --rollback "set replicas back to 2"');
  assert.notEqual(deniedR1(await g.edit('config/acl.yaml')), null, 'an ACL file is not an OPS run\'s');
});

test('R1: the security area is still inferred from --files and from the files a writer touched in the session', async (t) => {
  const f = await fixture(t);
  const run = f.dispatch([...WRITER, '--area', 'none', '--files', 'src/featureGate.ts'], { json: true });
  assert.equal(run.status, 0, run.stderr);
  assert.equal(brief(run).learning.signature, 'FEATURE/implementation/security');
  const g = await gateRun('Implement the feature gate for the beta flag and route it through the checks.');
  await g.shell('llm-orchestrator run start --type BUG_FIX --shards 1');
  await g.edit('lib/flow-gate.mjs', { agent_id: 'impl-1', agent_type: 'llm-orchestrator:backend-fixer' });
  const risk = (await g.state()).signals?.risk_files ?? [];
  assert.deepEqual(risk, ['lib/flow-gate.mjs'], 'a security-area file is a risk file of the session');
  assert.equal(decideRouting({ area: 'none', riskFiles: risk }).area, 'security');
});

// ------------------------------------------------------------------ review round 1, item 5
test('R5: --area-reason keeps --area none against the files the session touched, too', () => {
  assert.equal(decideRouting({ area: 'none', riskFiles: ['lib/flow-gate.mjs'] }).area, 'security', 'without a reason the files decide');
  assert.equal(decideRouting({ area: 'none', riskFiles: ['lib/flow-gate.mjs'], areaReason: 'the edits there were a comment typo' }).area, 'none');
  assert.equal(decideRouting({ area: 'none', riskFiles: ['src/auth/session.ts'], areaReason: '  ' }).area, 'auth', 'a blank reason is none');
});

// ------------------------------------------------------------------ re-review, item 1
// Only a test-source file is exempt from the light and OPS risk refusals: a test name (a root test/, tests/, __tests__/
// or spec/ directory, or `.test.`, `.spec.`, `_test.`, `_spec.` in the file name), and no risk file, `.env`, migration,
// CI or infrastructure. A real risk file with "test" in its path stays refused, as it was at HEAD.
const RR1_LIGHT = [
  // Narrow re-review: a HEAD-era risk word refuses a test file too, exactly as at HEAD (these two were allowed before).
  ['tests/auth.test.js', 'deny'],
  ['src/payments/stripe_test.go', 'deny'],
  ['src/tests/auth.js', 'deny'],
  ['.github/workflows/ci-test.yml', 'deny'],
  ['.env.test.local', 'deny'],
  ['config/test/.env', 'deny'],
  ['db/migrations/2024_add_test.sql', 'deny'],
  ['infra/prod-test.tfvars', 'deny'],
];
// OPS refuses project source code before risk: a file with a code extension is refused as source (as at HEAD), and a
// risk file that is no code (a workflow, a `.env`) as a risk file, "test" in its path or not.
const RR1_OPS = [
  ['tests/auth.test.js', /source code/],
  ['src/payments/stripe_test.go', /source code/],
  ['src/tests/auth.js', /source code/],
  ['db/migrations/2024_add_test.sql', /source code/],
  ['infra/prod-test.tfvars', /source code/],
  ['.github/workflows/ci-test.yml', /risk area/],
  ['.env.test.local', /risk area/],
  ['config/test/.env', /risk area/],
];

test('RR1: a light run edits a test-source file in a risk area, and not a risk file that only has "test" in its path', async () => {
  for (const [path, expected] of RR1_LIGHT) {
    const g = await gateRun('fix the typo in the helper text');
    await g.shell('llm-orchestrator run start --light --type BUG_FIX');
    const reason = deniedR1(await g.edit(path));
    if (expected === 'allow') assert.equal(reason, null, `light edit ${path}`);
    else assert.match(reason ?? '', /risk area/, `light edit ${path} must be refused`);
  }
});

test('RR1: an OPS run refuses every one of them: code as source, a risk file that has "test" in its path as a risk file', async () => {
  for (const [path, expected] of RR1_OPS) {
    const g = await gateRun('bump the replica count in the cluster config');
    await g.shell('llm-orchestrator run start --type OPS --shards 1 --pre "replicas 2" --rollback "set replicas back to 2"');
    assert.match(deniedR1(await g.edit(path)) ?? '', expected, `OPS edit ${path}`);
  }
});

// ------------------------------------------------------------------ narrow re-review, item 1
// A path is in a risk area exactly as at HEAD when a HEAD-era risk word, stem or risk file matches it, test file or not.
// Only the words this change added (sanitize, csrf, xss, hmac, acl, encrypt...) spare a test path: a test name, or a
// root test directory. Nothing HEAD refused is allowed.
const HEAD_REFUSED = ['tests/fixtures/credentials.json', 'tests/secrets.yml', 'tests/fixtures/stripe_keys.yml', 'spec/fixtures/oauth_token.json',
  'spec/openapi/auth.yaml', 'TESTS/auth.yaml', './tests/auth.yaml', 'tests/Dockerfile.auth'];

test('NR1: a light run refuses every path HEAD refused, under a root test directory too', async () => {
  for (const path of HEAD_REFUSED) {
    const g = await gateRun('fix the typo in the helper text');
    await g.shell('llm-orchestrator run start --light --type BUG_FIX');
    assert.match(deniedR1(await g.edit(path)) ?? '', /risk area/, `light edit ${path} must be refused`);
  }
});

test('NR1: an OPS run refuses every path HEAD refused, under a root test directory too', async () => {
  for (const path of HEAD_REFUSED) {
    const g = await gateRun('bump the replica count in the cluster config');
    await g.shell('llm-orchestrator run start --type OPS --shards 1 --pre "replicas 2" --rollback "set replicas back to 2"');
    assert.notEqual(deniedR1(await g.edit(path)), null, `OPS edit ${path} must be refused`);
  }
});

test('NR1: a new security word spares a test path in a light run, not a source path', async () => {
  for (const path of ['tests/csrf.test.mjs', 'tests/fixtures/csrf.yaml']) {
    const g = await gateRun('fix the typo in the helper text');
    await g.shell('llm-orchestrator run start --light --type BUG_FIX');
    assert.equal(deniedR1(await g.edit(path)), null, `light edit ${path}`);
  }
  const g = await gateRun('fix the typo in the helper text');
  await g.shell('llm-orchestrator run start --light --type BUG_FIX');
  assert.match(deniedR1(await g.edit('src/sanitize.js')) ?? '', /risk area/, 'src/sanitize.js is refused');
});
