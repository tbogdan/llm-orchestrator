// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// The paid tier F review seat and the frontier cap filling between dispatch's read of it and the spend: the budget refuses
// the paid pick, so dispatch drops it, routes the seat again with `--frontier-spent`, and the ledger and the brief carry
// the second route's seat. The race is made deterministic with a package copy whose `bin/budget.mjs` refuses every
// normal-task tier F spend (the real one otherwise) and whose `bin/route.mjs` logs its arguments.
import './state-preload.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { fixture } from './dispatch-fixture.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const REFUSAL = 'frontier share this week would reach 11% of 100 dispatches (cap 10%); it resets 2026-12-28 00:00 UTC';

/** A copy of the package: every entry linked, `bin/` real files, with budget and route wrapped. */
function stubPackage(base, log) {
  const copy = join(base, 'package');
  mkdirSync(join(copy, 'bin'), { recursive: true });
  for (const entry of readdirSync(root)) if (!['bin', '.git', 'node_modules', '.orchestrator-run'].includes(entry)) symlinkSync(join(root, entry), join(copy, entry));
  for (const file of readdirSync(join(root, 'bin'))) copyFileSync(join(root, 'bin', file), join(copy, 'bin', file));
  const wrap = (script, body) => writeFileSync(join(copy, 'bin', script), `import { spawnSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
const args = process.argv.slice(2);
appendFileSync(${JSON.stringify(log)}, JSON.stringify([${JSON.stringify(script)}, ...args]) + '\\n');
const at = (flag) => args[args.indexOf(flag) + 1];
${body}
const real = spawnSync(process.execPath, [${JSON.stringify(join(root, 'bin', script))}, ...args], { encoding: 'utf8', env: process.env, maxBuffer: 64 * 1024 * 1024 });
process.stdout.write(real.stdout ?? '');
process.stderr.write(real.stderr ?? '');
process.exit(real.status ?? 1);
`);
  wrap('budget.mjs', `if (args[0] === 'spend' && at('--tier') === 'F' && at('--kind') === 'task') {
  process.stdout.write(JSON.stringify({ allowed: false, over_cap: true, recorded: null, reason: ${JSON.stringify(REFUSAL)} }));
  process.exit(2);
}`);
  wrap('route.mjs', '');
  return copy;
}

test('a paid F review seat refused at spend time is routed again with --frontier-spent; the ledger and the brief say the new seat', async (t) => {
  const f = await fixture(t, { request: 'review the feature' });
  const log = join(f.base, 'calls.jsonl');
  writeFileSync(log, '');
  const copy = stubPackage(f.base, log);
  const started = f.run('llm-orchestrator.mjs', ['run', 'start', '--type', 'FEATURE', '--shards', '3']);
  assert.equal(started.status, 0, started.stderr + started.stdout);
  // A writer whose bar no non-F model clears within 2x the mapped seat: the review seat is a paid tier F pick.
  const args = ['--task-type', 'FEATURE', '--phase', 'review', '--role', 'code-reviewer', '--area', 'none', '--complexity', 'MODERATE',
    '--writer-model', 'claude-opus-5-5', '--writer-effort', 'medium', '--harness', 'claude', '--json', '--project', f.project];
  const probe = JSON.parse(spawnSync(process.execPath, [join(root, 'bin', 'route.mjs'), '--task', 'FEATURE', '--phase', 'review', '--role', 'code-reviewer', '--area', 'none', '--complexity', 'MODERATE', '--writer-model', 'claude-opus-5-5', '--writer-effort', 'medium', '--harness', 'claude', '--json'], { encoding: 'utf8' }).stdout);
  if (probe.equal_score.frontier !== 'paid') return t.skip(`the registry gives no paid F seat for this writer (${probe.equal_score.reason})`);

  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('LLM_ORCHESTRATOR_') && !name.startsWith('CLAUDE')));
  const result = spawnSync(process.execPath, [join(copy, 'bin', 'dispatch.mjs'), ...args], { encoding: 'utf8', cwd: f.project, env: { ...env, HOME: f.base, LLM_ORCHESTRATOR_STATE: f.state, LLM_ORCHESTRATOR_SESSION: f.session } });
  assert.equal(result.status, 0, result.stderr);
  const calls = readFileSync(log, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
  const routes = calls.filter(([script]) => script === 'route.mjs');
  const spends = calls.filter(([script, verb]) => script === 'budget.mjs' && verb === 'spend');
  const flag = (call, name) => call[call.indexOf(name) + 1];
  // The first route has room, the paid pick is refused, the second route says the cap is spent.
  assert.ok(!routes[0].includes('--frontier-spent'), 'the first route read the cap as open');
  // The route right before the last spend is the re-route: it says the cap is spent (later route calls only price evidence).
  const lastSpend = calls.findLastIndex(([script, verb]) => script === 'budget.mjs' && verb === 'spend');
  assert.ok(calls.slice(0, lastSpend).findLast(([script]) => script === 'route.mjs').includes('--frontier-spent'), 'routed again with the cap spent');
  assert.equal(flag(spends[0], '--tier'), 'F');
  assert.equal(flag(spends[0], '--kind'), 'task', 'the paid pick is a normal-task F seat, counted');
  const last = spends.at(-1);
  assert.notEqual(flag(last, '--tier'), 'F', 'the seat that runs is not the refused paid F');
  // The ledger line is the second route's seat, written once.
  const ledger = readFileSync(join(f.project, '.orchestrator-run', 'dispatches.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line));
  const line = ledger.at(-1);
  assert.equal(line.kind, 'task');
  assert.notEqual(line.tier, 'F');
  assert.ok(!String(line.model).includes(probe.equal_score.swap.model), `the ledger seat ${line.model} is not the refused F seat`);
  // The brief says the paid pick was dropped and why the seat is what it is.
  const brief = JSON.parse(result.stdout);
  const why = brief.dispatch.why.join('\n');
  assert.match(why, /the paid tier F independence pick .* is dropped, the frontier budget refused it; routed again with the cap spent/, why);
  assert.match(why, /review independence/, why);
  assert.notEqual(brief.dispatch.model, probe.equal_score.swap.api_id ?? probe.equal_score.swap.model);
});
