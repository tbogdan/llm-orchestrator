// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// A3: the flow hook adds a "Long command:" hint the first time a run launches a shell call in the background.
// Driven through decide() the way tests/flow-gate.test.mjs drives it. The hint never refuses anything.
import './state-preload.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';

import { decide, emptySession, normalizePayload } from '../lib/flow-gate.mjs';
import { skippableIds } from '../lib/tool-use.mjs';

const T0 = Date.parse('2026-09-23T10:00:00Z');
const claude = (event, extra = {}) => normalizePayload({ hook_event_name: event, session_id: 's1', cwd: '/p', ...extra });
const bash = (command, extra = {}) => claude('PreToolUse', { tool_name: 'Bash', tool_input: { command }, ...extra });
const background = (command) => claude('PreToolUse', { tool_name: 'Bash', tool_input: { command, run_in_background: true } });
const foreground = (command) => claude('PreToolUse', { tool_name: 'Bash', tool_input: { command, run_in_background: false } });
const ALL_SKIPPED = new Set(skippableIds());

// Every output the hook produced for each event, in order, with its hint text (hookSpecificOutput or flat).
function drive(events) {
  let session = { ...emptySession('s1'), entrypoint_seen: true };
  let now = T0;
  return events.map((event) => {
    const result = decide(session, { skips: ALL_SKIPPED, ...event }, (now += 1000));
    session = result.session;
    return result.output ?? null;
  });
}
const textOf = (output) => output?.additionalContext ?? output?.hookSpecificOutput?.additionalContext ?? '';
const hintsOf = (outputs) => outputs.map(textOf).filter((text) => text.startsWith('Long command:'));

const OPEN = bash('llm-orchestrator run start --type FEATURE --shards 2');

test('A3: the first background shell call of a run gets one "Long command:" hint naming the estimate, the status check and the policy section', () => {
  const outputs = drive([claude('UserPromptSubmit'), OPEN, background('npm run build')]);
  const hints = hintsOf(outputs);
  assert.equal(hints.length, 1, 'one hint on the first background call');
  assert.match(hints[0], /estimat/i, 'names the estimate');
  assert.match(hints[0], /status/i, 'names the periodic status check');
  assert.match(hints[0], /Long-running commands|execution\.md/, 'names the policy section');
});

test('A3: the hint is given once per run, not on every later background call', () => {
  const outputs = drive([claude('UserPromptSubmit'), OPEN, background('npm run build'), background('npm run e2e'), background('npm test -- --watch=false')]);
  assert.equal(hintsOf(outputs).length, 1, 'only the first background call carries it');
});

test('A3: a foreground shell call never gets the hint, even inside a run', () => {
  const outputs = drive([claude('UserPromptSubmit'), OPEN, foreground('npm run build'), bash('npm test')]);
  assert.equal(hintsOf(outputs).length, 0);
});

test('A3: a foreground call before a background call does not use up the one hint', () => {
  const outputs = drive([claude('UserPromptSubmit'), OPEN, foreground('npm run lint'), background('npm run build')]);
  assert.equal(hintsOf(outputs).length, 1);
});

test('A3: the hint never refuses the background call', () => {
  const outputs = drive([claude('UserPromptSubmit'), OPEN, background('npm run build')]);
  assert.ok(outputs.every((output) => output?.kind !== 'deny'), 'no deny in the stream');
  assert.equal(outputs.at(-1)?.hookSpecificOutput?.permissionDecision ?? null, null, 'no permission decision on the background call');
});
