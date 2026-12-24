// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// The `--decline-upgrade` advice of a brief: it is printed only when the dispatch has a lower tier to decline to (a step-up
// that routes lower, or an exploration), the same fact the note and the ledger record read. An advisor seat has none.
import './state-preload.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

import { fixture } from './dispatch-fixture.mjs';

const FIRST = 'fix the checkout total rounding in the cart';
const FAILED_REVIEW = ['implementation', 'review', 'implementation'];
const ROLE = (name) => `llm-orchestrator:${name}`;
const ADVISOR = ['--task-type', 'FEATURE', '--phase', 'plan', '--role', ROLE('advisor'), '--area', 'none'];
const FIX = ['--task-type', 'BUG_FIX', '--phase', 'fix', '--role', ROLE('backend-fixer'), '--area', 'none'];

/** The dispatch ledger's lines that record a declined upgrade. */
async function declinedLines(project) {
  const text = await readFile(join(project, '.orchestrator-run', 'dispatches.jsonl'), 'utf8').catch(() => '');
  return text.split('\n').filter((line) => /"declined"/.test(line));
}

/** The brief's `to deviate:` lines. */
const deviateLines = (text) => String(text).split('\n').filter((line) => /^to deviate:/.test(line) || /^evidence: .*to deviate:/.test(line));
const DECLINE_ADVICE = /--decline-upgrade "<reason>"/;

test('advisor seat with a step-up prints no --decline-upgrade advice, and the deviate line that follows it', async (t) => {
  const f = await fixture(t, { request: FIRST, rounds: FAILED_REVIEW });
  const run = f.dispatch(ADVISOR);
  assert.equal(run.status, 0, run.stderr);
  assert.doesNotMatch(run.stdout, DECLINE_ADVICE, `advisor brief advises a decline it cannot record:\n${run.stdout}`);
  assert.equal(deviateLines(run.stdout).length, 1, `one deviate line:\n${run.stdout}`);
});

test('advisor seat with a step-up and --decline-upgrade: nothing is recorded and the note says there was no upgrade to decline', async (t) => {
  const f = await fixture(t, { request: FIRST, rounds: FAILED_REVIEW });
  const run = f.run('llm-orchestrator.mjs', ['dispatch', ...ADVISOR, '--harness', 'claude', '--decline-upgrade', 'the advisor does not need a smaller model', '--project', f.project]);
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /no upgrade to decline/, run.stdout);
  assert.doesNotMatch(run.stdout, /upgrade declined/, run.stdout);
  assert.equal((await declinedLines(f.project)).length, 0, 'no decline is recorded');
});

test('implementer with a real step-up still prints the --decline-upgrade advice', async (t) => {
  const f = await fixture(t, { request: FIRST, rounds: FAILED_REVIEW });
  const run = f.dispatch(FIX);
  assert.equal(run.status, 0, run.stderr);
  assert.match(deviateLines(run.stdout).join('\n'), DECLINE_ADVICE, `no decline advice on a step-up:\n${run.stdout}`);
});

test('implementer with a real step-up and --decline-upgrade records the decline on its ledger line', async (t) => {
  const f = await fixture(t, { request: FIRST, rounds: FAILED_REVIEW });
  const run = f.run('llm-orchestrator.mjs', ['dispatch', ...FIX, '--harness', 'claude', '--decline-upgrade', 'one wrong constant, no bigger model needed', '--score-margin', 'off', '--project', f.project, '--json']);
  assert.equal(run.status, 0, run.stderr);
  assert.equal((await declinedLines(f.project)).length, 1, `the decline is on the ledger:\n${run.stdout}`);
});

test('exploration prints the --decline-upgrade advice', async (t) => {
  const f = await fixture(t);
  const klass = ['--task-type', 'FEATURE', '--phase', 'implementation', '--role', ROLE('backend-fixer'), '--area', 'api-crud', '--tags', 'rest,endpoint', '--complexity', 'SIMPLE'];
  const earlier = f.run('llm-orchestrator.mjs', ['budget', 'spend', '--tier', 'S', '--signature', 'FEATURE/implementation/api-crud', '--task', 'task-1', '--project', f.project]);
  assert.equal(earlier.status, 0, earlier.stderr);
  const json = f.dispatch([...klass, '--task', 'task-2'], { json: true });
  assert.equal(JSON.parse(json.stdout).learning.action, 'explore', 'baseline: the second task is explored');
  const run = f.dispatch([...klass, '--task', 'task-2']);
  assert.match(deviateLines(run.stdout).join('\n'), DECLINE_ADVICE, `no decline advice on an exploration:\n${run.stdout}`);
});

test('exploration with --decline-upgrade records the decline', async (t) => {
  const f = await fixture(t);
  const klass = ['--task-type', 'FEATURE', '--phase', 'implementation', '--role', ROLE('backend-fixer'), '--area', 'api-crud', '--tags', 'rest,endpoint', '--complexity', 'SIMPLE'];
  const earlier = f.run('llm-orchestrator.mjs', ['budget', 'spend', '--tier', 'S', '--signature', 'FEATURE/implementation/api-crud', '--task', 'task-1', '--project', f.project]);
  assert.equal(earlier.status, 0, earlier.stderr);
  const run = f.run('llm-orchestrator.mjs', ['dispatch', ...klass, '--harness', 'claude', '--task', 'task-2', '--decline-upgrade', 'the routed seat is enough for this change', '--project', f.project, '--json']);
  assert.equal(run.status, 0, run.stderr);
  assert.match(JSON.parse(run.stdout).learning.reason, /--decline-upgrade: the routed seat is enough/);
  assert.equal((await declinedLines(f.project)).length, 1, 'the decline is on the ledger');
});

// The advice holds for what the dispatch finally runs on: an exploration the budget refuses at spend time runs on its
// routed seat and prints no advice to decline an upgrade it does not take.
const EXPLORE_CLASS = ['--task-type', 'FEATURE', '--phase', 'implementation', '--role', ROLE('backend-fixer'), '--area', 'api-crud', '--tags', 'rest,endpoint', '--complexity', 'SIMPLE'];
const PACKAGE = fileURLToPath(new URL('..', import.meta.url));
const SKIPPED = new Set(['bin', '.git', 'node_modules', ['.orchestrator', 'run'].join('-')]);

/** A copy of the package whose `bin/<file>` answers with `body` when `when` (an expression over `args`) holds, and runs the real one otherwise. */
function copyWith(base, file, when, body) {
  const copy = join(base, 'package');
  mkdirSync(join(copy, 'bin'), { recursive: true });
  for (const entry of readdirSync(PACKAGE)) if (!SKIPPED.has(entry)) symlinkSync(join(PACKAGE, entry), join(copy, entry));
  for (const name of readdirSync(join(PACKAGE, 'bin'))) copyFileSync(join(PACKAGE, 'bin', name), join(copy, 'bin', name));
  writeFileSync(join(copy, 'bin', file), `import { spawnSync } from 'node:child_process';
const args = process.argv.slice(2);
if (${when}) {
  ${body}
}
const real = spawnSync(process.execPath, [${JSON.stringify(join(PACKAGE, 'bin', file))}, ...args], { encoding: 'utf8', env: process.env });
process.stdout.write(real.stdout ?? '');
process.stderr.write(real.stderr ?? '');
process.exit(real.status ?? 1);
`);
  return copy;
}

/** A dispatch of the second task of an explored class, run from the package copy `copy`. */
function dispatchFrom(f, copy, extra) {
  const env = { ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('LLM_ORCHESTRATOR_') && !name.startsWith('CLAUDE'))), HOME: f.base, LLM_ORCHESTRATOR_STATE: f.state, LLM_ORCHESTRATOR_SESSION: f.session };
  const args = [...EXPLORE_CLASS, '--task', 'task-2', '--harness', 'claude', ...extra, '--project', f.project];
  return spawnSync(process.execPath, [join(copy, 'bin', 'dispatch.mjs'), ...args], { encoding: 'utf8', cwd: f.project, env });
}

/** A fixture whose next dispatch of the class proposes an exploration. */
async function explored(t) {
  const f = await fixture(t);
  const earlier = f.run('llm-orchestrator.mjs', ['budget', 'spend', '--tier', 'S', '--signature', 'FEATURE/implementation/api-crud', '--task', 'task-1', '--project', f.project]);
  assert.equal(earlier.status, 0, earlier.stderr);
  const json = f.dispatch([...EXPLORE_CLASS, '--task', 'task-2'], { json: true });
  assert.equal(JSON.parse(json.stdout).learning.action, 'explore', `setup: the exploration is proposed: ${json.stdout}`);
  return f;
}

test('an exploration the budget refuses at spend time prints no --decline-upgrade advice', async (t) => {
  const f = await explored(t);
  const copy = copyWith(f.base, 'budget.mjs', "args[0] === 'spend' && args[args.indexOf('--kind') + 1] === 'exploration'",
    "process.stdout.write(JSON.stringify({ allowed: false, recorded: null, reason: 'the exploration cap is spent' })); process.exit(2);");
  const run = dispatchFrom(f, copy, ['--explain']);
  assert.match(run.stdout, /exploration not taken: the frontier budget refused it/, run.stdout);
  assert.doesNotMatch(deviateLines(run.stdout).join('\n'), DECLINE_ADVICE, `advice for an exploration that is not taken:\n${run.stdout}`);
});

test('an exploration route finds no seat for, with --decline-upgrade: not taken for route\'s cause, never said to be declined', async (t) => {
  const f = await explored(t);
  const copy = copyWith(f.base, 'route.mjs', "args.includes('--explore')", "process.stdout.write(JSON.stringify({ blocked: 'no seat scores clearly above' })); process.exit(0);");
  const run = dispatchFrom(f, copy, ['--decline-upgrade', 'the routed seat is enough', '--json']);
  assert.equal(run.status, 0, run.stderr);
  const { learning } = JSON.parse(run.stdout);
  assert.equal(learning.action, 'normal');
  assert.match(learning.reason, /the exploration was not taken: route seats no exploration for this dispatch \(no seat scores clearly above\)/);
  assert.doesNotMatch(learning.reason, /declined|--decline-upgrade/);
  assert.match(run.stdout, /no upgrade to decline/);
  assert.equal((await declinedLines(f.project)).length, 0, 'no decline is recorded');
});
