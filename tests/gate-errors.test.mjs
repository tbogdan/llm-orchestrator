// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// A gate that fails is never silent: the failure is logged without the call's text, told once, and a held lock denies.
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { cp, mkdir, readFile, stat, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { countGateErrors, gateErrorsPath, recordGateError } from '../lib/gate-errors.mjs';
import { context, denied, gateBench } from './fixtures/gate-bench.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const rows = async (s) => (await readFile(gateErrorsPath(s.env, s.home), 'utf8').catch(() => '')).split('\n').filter(Boolean).map((line) => JSON.parse(line));
const hold = async (s) => {
  await mkdir(`${s.sessionFile}.lock`, { recursive: true });
  await writeFile(join(`${s.sessionFile}.lock`, 'owner'), `${process.pid} other\n`);
};

test('a held lock denies an edit and a shell line with a retry, lets a read go on, and is logged', async (t) => {
  const s = await gateBench(t);
  await s.prompt('hello');
  await hold(s);
  const answers = await Promise.all([
    s.tool('Edit', { file_path: join(s.project, 'secret-name.js'), old_string: 'a', new_string: 'b' }),
    s.shell('echo secret-text > a.js'),
    s.tool('Read', { file_path: join(s.project, 'a.js') }),
  ]);
  assert.match(denied(answers[0]) ?? '', /again/);
  assert.match(denied(answers[1]) ?? '', /again/);
  assert.equal(answers[2], null);
  const logged = await rows(s);
  assert.deepEqual(logged.map((row) => row.tool).sort(), ['Bash', 'Edit', 'Read']);
  assert.ok(logged.every((row) => row.event === 'PreToolUse' && row.message && Date.parse(row.time)));
  assert.doesNotMatch(JSON.stringify(logged), /secret/);
});

test('a gate that cannot be loaded lets the call through, logs it and tells the model once', async (t) => {
  const s = await gateBench(t);
  const copy = join(s.base, 'package');
  for (const name of ['bin', 'lib']) await cp(join(ROOT, name), join(copy, name), { recursive: true });
  await writeFile(join(copy, 'package.json'), '{"type":"module"}');
  await writeFile(join(copy, 'lib', 'flow-gate.mjs'), 'throw new TypeError("broken gate");\n');
  const run = (payload) => spawnSync(process.execPath, [join(copy, 'bin', 'gate.mjs')], {
    input: JSON.stringify({ session_id: 's1', cwd: s.project, ...payload }), encoding: 'utf8', env: { PATH: process.env.PATH, HOME: s.home, ...s.env },
  });
  const edit = { hook_event_name: 'PreToolUse', tool_name: 'Edit', tool_input: { file_path: 'secret.js' } };
  const first = run(edit);
  assert.equal(first.status, 0);
  assert.match(context(JSON.parse(first.stdout)), /TypeError/);
  assert.equal(denied(JSON.parse(first.stdout)), null);
  assert.equal(run(edit).stdout, '');
  const stop = run({ hook_event_name: 'Stop', session_id: 's2' });
  assert.equal(stop.stdout, '', 'an event that carries no context stays quiet');
  const logged = await rows(s);
  assert.equal(logged.length, 3);
  assert.equal(logged[0].error, 'TypeError');
  assert.doesNotMatch(JSON.stringify(logged), /secret/);
});

test('the log is bounded, takes no text from a parse error, and never throws', async (t) => {
  const s = await gateBench(t);
  let parse;
  try { JSON.parse('secret prompt'); } catch (error) { parse = error; }
  for (let index = 0; index < 1500; index += 1) recordGateError({ error: parse, event: 'PreToolUse', tool: 'Bash', session: 's1', env: s.env, home: s.home });
  assert.ok((await stat(gateErrorsPath(s.env, s.home))).size <= 64 * 1024 + 1024);
  assert.doesNotMatch(await readFile(gateErrorsPath(s.env, s.home), 'utf8'), /secret/);
  const odd = { LLM_ORCHESTRATOR_STATE: join(s.base, 'odd') };
  await mkdir(odd.LLM_ORCHESTRATOR_STATE);
  await symlink(join(s.base, 'elsewhere'), gateErrorsPath(odd, s.home));
  recordGateError({ error: null, env: odd, home: s.home });
  execFileSync('mkfifo', [join(s.base, 'fifo')]);
  recordGateError({ error: 'text', env: { LLM_ORCHESTRATOR_STATE: join(s.base, 'fifo') }, home: s.home });
  assert.equal(countGateErrors({ env: odd, home: s.home }), 0);
});

test('failures of the last 7 days are counted once at the session start, and by doctor', async (t) => {
  const s = await gateBench(t);
  assert.doesNotMatch(context(await s.send('SessionStart', { source: 'startup' })), /7 days/);
  const now = Date.now();
  for (const days of [1, 2, 9]) recordGateError({ error: new Error('x'), event: 'Stop', env: s.env, home: s.home, now: now - days * 24 * 3600 * 1000 });
  assert.equal(countGateErrors({ env: s.env, home: s.home, now }), 2);
  assert.match(context(await s.send('SessionStart', { session_id: 's2', source: 'startup' })), /2 .*7 days/);
  assert.doesNotMatch(context(await s.send('SessionStart', { session_id: 's2', source: 'resume' })), /7 days/);
  const doctor = spawnSync(process.execPath, [join(ROOT, 'bin', 'doctor.mjs'), '--project', s.project, '--harness', 'claude'], { encoding: 'utf8', env: { PATH: process.env.PATH, HOME: s.home, ...s.env } });
  const flow = JSON.parse(doctor.stdout).flow;
  assert.equal(flow.gate_errors_7d, 2);
  assert.ok(flow.notes.some((note) => /7 days/.test(note)));
});
