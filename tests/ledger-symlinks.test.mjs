// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// Security: a write under `.orchestrator-run/` that targets a fixed name must never follow a symlink planted there (a
// checked-out repository can ship one): the link may be replaced or the write refused, but the file it points at
// outside the ledger stays exactly as it was.
import test from 'node:test';
import assert from 'node:assert/strict';
import { lstat, mkdir, mkdtemp, readdir, readFile, readlink, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { noteAdvisorEvent } from '../lib/advisor.mjs';
import { openRunTask } from '../lib/budget.mjs';
import { noteGate } from '../lib/card-delivery.mjs';
import { handleHook } from '../lib/flow-gate.mjs';
import { announceProfileChange, writeProfile } from '../lib/profile.mjs';
import { requestPath, writeRequest } from '../lib/request-file.mjs';
import { projectSkipPath, addSkip } from '../lib/tool-use.mjs';

const SECRET = 'outside the ledger: must never change\n';

/** A project with a ledger directory and an outside file; `plant(name)` makes `.orchestrator-run/<name>` a symlink to that file. */
async function setup(t) {
  const base = await mkdtemp(join(tmpdir(), 'ledger-symlinks-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const project = join(base, 'project');
  const ledger = join(project, '.orchestrator-run');
  await mkdir(join(project, '.git'), { recursive: true });
  await mkdir(ledger, { recursive: true });
  const outside = join(base, 'outside.txt');
  await writeFile(outside, SECRET);
  const plant = async (path) => { await mkdir(join(path, '..'), { recursive: true }); await symlink(outside, path); };
  const untouched = async (what) => assert.equal(await readFile(outside, 'utf8'), SECRET, `${what}: the file behind the symlink changed`);
  return { base, project, ledger, outside, plant, untouched };
}

test('profile-announced.json that is a symlink is not written through', async (t) => {
  const { project, ledger, plant, untouched } = await setup(t);
  await plant(join(ledger, 'profile-announced.json'));
  const told = await announceProfileChange(project, { name: 'economy', previous: 'balanced', at: '2026-12-03T10:00:00Z' });
  await untouched('profile-announced.json');
  assert.equal(told, 'profile changed: balanced -> economy', 'the announcement is still made');
});

test('profile.json that is a symlink is not written through', async (t) => {
  const { project, ledger, plant, untouched } = await setup(t);
  await plant(join(ledger, 'profile.json'));
  await writeProfile({ project, name: 'economy', source: 'test' });
  await untouched('profile.json');
  assert.ok(!(await lstat(join(ledger, 'profile.json'))).isSymbolicLink(), 'the link was replaced by a regular file');
});

test('the request file that is a symlink is not written through', async (t) => {
  const { project, plant, untouched } = await setup(t);
  await plant(requestPath(project, 's1'));
  await writeRequest(project, 's1', ['fix the cart']);
  await untouched('the request file');
});

test('run-task, the advisor events and the card deliveries that are symlinks are not written through', async (t) => {
  const { project, ledger, plant, untouched } = await setup(t);
  for (const name of ['run-task', 'consults.jsonl', 'deliveries.jsonl']) await plant(join(ledger, name));
  await openRunTask(project).catch(() => {});
  await untouched('run-task');
  await noteAdvisorEvent(project, 'consult');
  await untouched('consults.jsonl');
  await noteGate(project, 's1', Date.now());
  await untouched('deliveries.jsonl');
});

test('the skip file and a planted temporary name for it are not written through', async (t) => {
  const { project, ledger, plant, untouched } = await setup(t);
  await plant(projectSkipPath(project));
  await addSkip({ project, tool: 'review', reason: 'test' });
  await untouched('tool-skips.json');
  // The temporary name the write used to take was `<file>.<pid>.tmp`: planted, it must not be followed either.
  await rm(projectSkipPath(project), { force: true });
  await plant(`${projectSkipPath(project)}.${process.pid}.tmp`);
  await addSkip({ project, tool: 'tdd', reason: 'test' });
  await untouched('the temporary name');
  assert.ok((await readFile(projectSkipPath(project), 'utf8')).includes('tdd'), 'the skip was stored');
  void ledger;
});

test('the prompts file and the history that are symlinks are not written through, and the hook still answers', async (t) => {
  const { project, ledger, plant, untouched } = await setup(t);
  const env = { LLM_ORCHESTRATOR_STATE: join(ledger, '..', '..', 'state') };
  const send = (hook_event_name, extra = {}) => handleHook({
    payload: { hook_event_name, session_id: 's1', cwd: project, ...extra }, project, env, home: '/home/u', cli: 'llm-orchestrator', now: Date.now(),
  });
  await plant(join(ledger, 'history.jsonl'));
  // Whatever name the prompts file takes, a link at any `prompts-*.json` is covered by planting at the real one.
  const { sessionKey } = await import('../lib/request-file.mjs');
  await plant(join(ledger, `prompts-${sessionKey('s1')}.json`));
  await send('UserPromptSubmit', { prompt: 'fix the checkout total rounding in the cart' });
  await untouched('prompts file');
  await send('PreToolUse', { tool_name: 'Bash', tool_input: { command: 'llm-orchestrator run start --trivial "one line"' } });
  await send('Stop', {});
  await send('UserPromptSubmit', { prompt: 'rewrite the invoice renderer for the billing emails' });
  await untouched('history.jsonl');
  assert.equal(await readlink(join(ledger, 'history.jsonl')).then(() => 'link', () => 'gone'), 'link', 'a link that cannot be written is left alone, not followed');
});

test('a ledger directory that is itself a symlink is not followed: nothing lands outside the project', async (t) => {
  const { base, project, ledger } = await setup(t);
  await rm(ledger, { recursive: true, force: true });
  const away = join(base, 'away');
  await mkdir(away);
  await symlink('../away', ledger);
  const quiet = (work) => Promise.resolve().then(work).catch(() => {});
  await quiet(() => writeRequest(project, 's1', ['fix the cart']));
  await quiet(() => announceProfileChange(project, { name: 'economy', previous: 'balanced', at: '2026-12-03T10:00:00Z' }));
  await quiet(() => writeProfile({ project, name: 'economy', source: 'test' }));
  await quiet(() => addSkip({ project, tool: 'review', reason: 'test' }));
  await quiet(() => noteAdvisorEvent(project, 'consult'));
  await quiet(() => noteGate(project, 's1', Date.now()));
  await quiet(() => openRunTask(project));
  const env = { LLM_ORCHESTRATOR_STATE: join(base, 'state') };
  const send = (hook_event_name, extra = {}) => handleHook({
    payload: { hook_event_name, session_id: 's1', cwd: project, ...extra }, project, env, home: '/home/u', cli: 'llm-orchestrator', now: Date.now(),
  });
  assert.equal(await send('UserPromptSubmit', { prompt: 'fix the checkout total rounding in the cart' }), null, 'the hook keeps going and does nothing');
  await send('PreToolUse', { tool_name: 'Bash', tool_input: { command: 'llm-orchestrator run start --trivial "one line"' } });
  assert.deepEqual(await readdir(away), [], 'nothing was written through the linked ledger directory');
});
