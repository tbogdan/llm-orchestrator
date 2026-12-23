// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
/**
 * A 200 KB line whose commands move ever deeper (`cd a && rm r $f; …`) is read within the reading deadline. Its cost was
 * once the placement of each path: every write in a new deep folder walked up to the root with a `realpathSync` per level
 * (seconds on one line), and every word was placed again with `path.resolve` on a path of a thousand characters. Both are
 * counted here, which no machine load changes, and the reading is timed with a margin a loaded machine keeps.
 */
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { syncBuiltinESMExports } from 'node:module';

// Counted before the gate is loaded: its named imports of `node:fs` and `node:path` read the patched functions.
const counts = { realpath: 0, resolve: 0 };
const realpathSync = fs.realpathSync;
const resolve = path.resolve;
fs.realpathSync = function counted(...args) { counts.realpath += 1; return realpathSync.apply(this, args); };
path.resolve = function counted(...args) { counts.resolve += 1; return resolve.apply(this, args); };
syncBuiltinESMExports();
const { normalizePayload, READ_DEADLINE_MS } = await import('../lib/flow-gate.mjs');

const long = (unit) => unit.repeat(Math.ceil(200000 / unit.length));
const LINES = {
  'cd and rm': long('cd a && rm r $f; read f < l; rm .x/$f; '),
  'cd and cat': long('cd a && cat *; '),
  'cd and brace and positional': long('cd a && r{m,} $f; read f < l; r$@m .x/$f; '),
};
const read = (command) => normalizePayload({ hook_event_name: 'PreToolUse', session_id: 's', cwd: '/tmp/llm-orchestrator-long-line/p', tool_name: 'Bash', tool_input: { command } }, {
  root: '/tmp/llm-orchestrator-long-line/p', home: '/tmp/llm-orchestrator-long-line/h', env: { LLM_ORCHESTRATOR_STATE: '/tmp/llm-orchestrator-long-line/h/.local/state/portable-orchestrator' },
});

for (const [name, command] of Object.entries(LINES)) {
  test(`a 200 KB line of deep moves (${name}) places each folder once`, () => {
    counts.realpath = 0;
    counts.resolve = 0;
    const event = read(command);
    assert.equal(event.kind, 'tool');
    // About 500 folders deep (the directory length cap) and a few words each: once per folder and word is a few thousand
    // calls; a walk per path, or a placement per command, is tens or hundreds of thousands.
    assert.ok(counts.realpath < 2000, `realpathSync called ${counts.realpath} times`);
    assert.ok(counts.resolve < 10000, `path.resolve called ${counts.resolve} times`);
  });

  test(`a 200 KB line of deep moves (${name}) reads within the reading deadline, with a margin for a loaded machine`, () => {
    // The best of three: one run slowed by another process does not decide.
    let best = Infinity;
    for (let run = 0; run < 3; run += 1) {
      // The deadline counts CPU time, so other processes' load does not decide.
      const started = process.cpuUsage();
      read(command);
      const { user, system } = process.cpuUsage(started);
      best = Math.min(best, (user + system) / 1000);
    }
    assert.ok(best < READ_DEADLINE_MS * 2, `${name}: ${Math.round(best)} ms`);
  });
}
