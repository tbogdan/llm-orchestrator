// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// m6, no English parsing: a caller tells a refusal from a defect by an exit code and a machine code, never by matching the
// refusal's wording.
//
//   route.mjs exit codes:  0 seated · 1 a defect (an unexpected error) · 2 blocked · 3 REFUSED (EXIT_REFUSED: the input
//                          names something route will not do). A refusal's stderr ends with one line `error_code=<code>`:
//                          `no_matrix_row` (a --tier lowering to a pair the matrix has no row for), `unknown_phase`.
//   The refusal messages stay word for word (tests/plan-surface.grid.test.mjs:168 matches them).
//   dispatch.mjs belowPriced (bin/dispatch.mjs ~643) falls back to the ranking on `no_matrix_row` (today it matches
//   /has no matrix row/ on the message) and never swallows a defect (exit 1), whatever its message says.
//
// Every dispatch runs --dry-run in a scratch package copy, from a scratch cwd (never the repository ledger).
import './state-preload.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

import { packageCopy, root, runCli } from './cost-registry-fixture.mjs';

const X_T4_TO_S = ['--task', 'FEATURE', '--phase', 'review', '--area', 'auth', '--harness', 'claude', '--tier', 'S', '--json'];
const lastLine = (text) => text.trimEnd().split('\n').at(-1);

test('route --tier S on an X T4 pair exits 3 (refused) and its stderr ends with `error_code=no_matrix_row`', () => {
  const result = runCli(root, 'bin/route.mjs', X_T4_TO_S);
  assert.equal(result.status, 3, `exit ${result.status}: ${result.stderr.split('\n')[0]}`);
  assert.equal(lastLine(result.stderr), 'error_code=no_matrix_row');
  assert.match(result.stderr, /--tier S lowers X T4 to S T4, which has no matrix row; pairs on tier S: S T1, S T2, S T3/, 'GUARD: the message stays word for word');
});

test('route with an unknown phase exits 3 and its stderr ends with `error_code=unknown_phase`', () => {
  const result = runCli(root, 'bin/route.mjs', ['--task', 'BUG_FIX', '--phase', 'bogus', '--harness', 'claude']);
  assert.equal(result.status, 3, `exit ${result.status}: ${result.stderr.split('\n')[0]}`);
  assert.equal(lastLine(result.stderr), 'error_code=unknown_phase');
  assert.match(result.stderr, /^Unknown phase bogus for task type BUG_FIX\. Valid phases: /, 'GUARD: the message stays word for word');
});

test('GUARD: a blocked seat still exits 2 and a seated one 0 (the new code takes neither)', () => {
  assert.equal(runCli(root, 'bin/route.mjs', ['--task', 'BUG_FIX', '--phase', 'fix', '--role', 'backend-fixer', '--harness', 'claude', '--json']).status, 0);
  assert.equal(runCli(root, 'bin/route.mjs', ['--task', 'BUG_FIX', '--phase', 'fix', '--role', 'backend-fixer', '--harness', 'opencode', '--json']).status, 2);
});

// The dispatch whose tier below is refused: FEATURE review in auth seats X T4; the tier below, S T4, has no matrix row.
const REVIEW_DISPATCH = ['--task-type', 'FEATURE', '--phase', 'review', '--role', 'code-reviewer', '--area', 'auth', '--complexity', 'MODERATE', '--harness', 'claude', '--dry-run', '--explain'];
const evidenceLine = (stdout) => stdout.split('\n').find((line) => line.startsWith('evidence:') && / vs /.test(line));

test('GUARD: dispatch on an X T4 seat prices the tier below from the ranking when route refuses S T4', () => {
  const result = runCli(root, 'bin/dispatch.mjs', REVIEW_DISPATCH);
  assert.equal(result.status, 0, result.stderr);
  assert.match(evidenceLine(result.stdout) ?? '', /on X T4 vs .* on S T4, the tier below/, result.stdout);
});

test('mutation: the no-matrix-row message reworded in a scratch copy, dispatch still falls back (it reads the code, not the words)', () => {
  let replaced = 0;
  const mutant = packageCopy({}, {
    'lib/router.mjs': (text) => text.replace(/which has no matrix row/g, () => { replaced += 1; return 'which the matrix does not list'; }),
  });
  assert.ok(replaced > 0, 'the mutation found no message to reword');
  const result = runCli(mutant, 'bin/dispatch.mjs', REVIEW_DISPATCH);
  assert.equal(result.status, 0, `dispatch did not fall back on the reworded refusal: ${result.stderr.split('\n')[0]}`);
  assert.match(evidenceLine(result.stdout) ?? '', /on S T4, the tier below/, result.stdout);
  const route = runCli(mutant, 'bin/route.mjs', X_T4_TO_S);
  assert.doesNotMatch(route.stderr, /has no matrix row/, 'the mutant still prints the old words');
  assert.equal(route.status, 3, 'the reworded refusal keeps its exit code');
  assert.equal(lastLine(route.stderr), 'error_code=no_matrix_row', 'the reworded refusal keeps its code');
});

// A route stub around the real one: on `--tier`, it answers as ROUTE_STUB_TIER says; anything else runs the real route.
const STUB = `import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const args = process.argv.slice(2);
if (process.env.ROUTE_STUB_TIER === 'defect' && args.includes('--tier')) {
  process.stderr.write('TypeError: the matrix row of S T4 has no matrix row reader (a defect)\\n');
  process.exit(1);
}
const real = fileURLToPath(new URL('./route-real.mjs', import.meta.url));
const result = spawnSync(process.execPath, [real, ...args], { stdio: 'inherit' });
process.exit(result.status ?? 1);
`;

test('mutation: a defect (exit 1) of the below-tier route is not swallowed, even when its message says "has no matrix row"', () => {
  const real = readFileSync(join(root, 'bin/route.mjs'), 'utf8');
  const finalDir = packageCopy({}, { 'bin/route.mjs': () => STUB, 'bin/route-real.mjs': () => real });
  const seated = runCli(finalDir, 'bin/route.mjs', ['--task', 'BUG_FIX', '--phase', 'fix', '--role', 'backend-fixer', '--harness', 'claude', '--json']);
  assert.equal(seated.status, 0, `the stub does not run the real route: ${seated.stderr}`);
  const result = runCli(finalDir, 'bin/dispatch.mjs', REVIEW_DISPATCH, { env: { ROUTE_STUB_TIER: 'defect' } });
  assert.notEqual(result.status, 0, `dispatch swallowed a route defect (exit 1) because its message says "has no matrix row":\n${result.stdout.split('\n').filter((line) => line.startsWith('evidence:')).join('\n')}`);
  assert.match(result.stderr, /defect|TypeError/, 'the defect reaches the caller');
});
