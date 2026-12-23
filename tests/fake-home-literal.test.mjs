// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// A test's fake home must not sit under /home. On macOS /home is an automount: each path lookup under it takes about
// 14 ms instead of 0.004 ms, which made one test take 139 s. Fake homes use /nonexistent-home instead.
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const TESTS = fileURLToPath(new URL('.', import.meta.url));
const SELF = 'fake-home-literal.test.mjs';
// A path under /home, or the bare folder. Written in pieces so this file does not match itself.
const UNDER_HOME = new RegExp(`${'/'}${'home'}(?:/[A-Za-z0-9_.-]|['"\`]|$)`);

// Files allowed to name a /home path, each with the reason. The entries must still match, or they are stale.
const ALLOWED = new Map([
  ['learning.test.mjs', 'the leak scan must flag a real Linux home path (/home/deploy) and let card text naming /home/runner/work/ through: both are the rule under test, not a fake home'],
]);

async function testFiles() {
  return (await readdir(TESTS)).filter((name) => name.endsWith('.mjs') && name !== SELF).sort();
}

test('no test file uses a path under /home as its fake home', async () => {
  const offenders = [];
  for (const name of await testFiles()) {
    if (ALLOWED.has(name)) continue;
    const lines = (await readFile(join(TESTS, name), 'utf8')).split('\n');
    lines.forEach((line, index) => {
      if (UNDER_HOME.test(line)) offenders.push(`${name}:${index + 1}`);
    });
  }
  assert.deepEqual(offenders, [], 'use /nonexistent-home for a fake home');
});

test('every allowed /home path in the test folder still exists and is justified', async () => {
  const stale = [];
  for (const [name, reason] of ALLOWED) {
    assert.ok(reason.length > 20, `${name} needs a reason`);
    const text = await readFile(join(TESTS, name), 'utf8');
    if (!UNDER_HOME.test(text)) stale.push(name);
  }
  assert.deepEqual(stale, [], 'remove the allowlist entry when the file names no /home path');
});
