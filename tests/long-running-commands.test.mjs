// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// Policy contract for long-running commands (A1, A2): the section exists in policies/execution.md and the
// entrypoint and protocol point to it. The text is the contract the agents read, so it is checked as written.
import './state-preload.mjs';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const root = new URL('..', import.meta.url);
const read = (path) => readFile(new URL(path, root), 'utf8');

// The body of the "## Long-running commands" section: from its heading to the next level-2 heading.
async function longRunningSection() {
  const text = await read('policies/execution.md');
  const match = /^## Long-running commands\b[^\n]*\n([\s\S]*?)(?=^## |(?![\s\S]))/m.exec(text);
  return match ? match[1] : '';
}

test('A1: policies/execution.md has a "Long-running commands" section', async () => {
  assert.match(await read('policies/execution.md'), /^## Long-running commands\b/m, 'a level-2 heading "Long-running commands" must exist');
});

test('A1: the section says to launch in the background so the agent is notified on finish, with a log and polling where there is no notification', async () => {
  const body = await longRunningSection();
  assert.match(body, /background/i, 'a background launch');
  assert.match(body, /notif/i, 'the agent is notified on finish');
  assert.match(body, /log/i, 'a log file for the fallback');
  assert.match(body, /poll/i, 'polling where the harness has no notification');
});

test('A1: the section says to estimate the duration before the wait', async () => {
  assert.match(await longRunningSection(), /estimat/i);
});

test('A1: the section gives the schedule: every 5 minutes for the first 15 minutes, then every 30 minutes for a one-hour run', async () => {
  const body = await longRunningSection();
  assert.match(body, /5 minutes?|5 min/i, 'the 5-minute checks at the start');
  assert.match(body, /15 minutes?|15 min/i, 'the first 15 minutes');
  assert.match(body, /30 minutes?|30 min/i, 'the 30-minute checks after that');
  assert.match(body, /hour/i, 'the one-hour example');
});

test('A1: the section says to re-estimate at each check and set the next check time', async () => {
  const body = await longRunningSection();
  assert.match(body, /re-?estimat/i, 'the estimate is revised at each check');
  assert.match(body, /next (check|status)/i, 'the next check is chosen at each check');
});

test('A1: the section says a healthy run, or one with only non-blocking warnings, is left to finish', async () => {
  const body = await longRunningSection();
  assert.match(body, /warning/i, 'warnings are named');
  assert.match(body, /non-blocking|not blocking|without blocking/i, 'warnings that do not block');
  assert.match(body, /finish|complete|run to the end|keep running/i, 'the run is left to finish');
});

test('A1: the section says a blocking error is fixed and the command restarted or adjusted', async () => {
  const body = await longRunningSection();
  assert.match(body, /blocking/i, 'a blocking error');
  assert.match(body, /restart|re-?run|adjust/i, 'restart or adjust the command');
});

test('A1: the section says repeated consecutive failures split the run into smaller steps checked one by one', async () => {
  const body = await longRunningSection();
  assert.match(body, /consecutive|repeated/i, 'consecutive failures');
  assert.match(body, /smaller steps|smaller|split/i, 'smaller steps');
});

test('A1: the section says to consult an advisor on consecutive failures of long or stepped runs', async () => {
  const body = await longRunningSection();
  assert.match(body, /advisor/i, 'an advisor is named');
  assert.match(body, /consecutive|repeated/i, 'the advisor is for consecutive failures');
});

test('A2: SKILL.md points to the Long-running commands section', async () => {
  assert.match(await read('SKILL.md'), /execution\.md#long-running-commands/i);
});

test('A2: protocol.md points to the Long-running commands section', async () => {
  assert.match(await read('protocol.md'), /execution\.md#long-running-commands/i);
});
