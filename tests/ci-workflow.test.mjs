// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// The CI workflow runs third-party actions with a repository token: it keeps read-only permissions and pins every action to a commit.
import './state-preload.mjs';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

const directory = join(new URL('..', import.meta.url).pathname, '.github', 'workflows');
const files = readdirSync(directory).filter((name) => /^[^.].*\.ya?ml$/.test(name));
const read = (name) => readFileSync(join(directory, name), 'utf8');
// Comments are not configuration: strip them before looking for keys.
const config = (text) => text.split('\n').map((line) => line.replace(/(^|\s)#.*$/, '')).join('\n');

test('a test workflow exists and runs the suite and the attribution check', () => {
  assert.ok(files.includes('test.yml'), 'test.yml is missing');
  const text = config(read('test.yml'));
  assert.match(text, /^\s*-\s*run:\s*npm test\s*$/m);
  assert.match(text, /^\s*-\s*run:\s*npm run attribution:check\s*$/m);
  for (const os of ['ubuntu-latest', 'macos-latest']) assert.match(text, new RegExp(`\\b${os}\\b`));
  assert.match(text, /^\s*timeout-minutes:\s*\d+\s*$/m);
  assert.match(text, /^concurrency:/m);
});

for (const name of files) {
  test(`${name}: read-only token, no write scope, no pull_request_target`, () => {
    const text = config(read(name));
    assert.match(text, /^permissions:\s*\n\s+contents:\s*read\s*$/m, 'top-level permissions must be contents: read');
    assert.doesNotMatch(text, /:\s*write\b/, 'no permission may be raised to write');
    assert.doesNotMatch(text, /\bwrite-all\b|\bread-all\b/);
    assert.doesNotMatch(text, /\bpull_request_target\b/);
    assert.doesNotMatch(text, /\bsecrets\./, 'the test workflow needs no secret');
  });

  test(`${name}: every action is pinned to a full commit SHA with a version comment`, () => {
    const lines = read(name).split('\n').filter((line) => /^\s*-?\s*uses:/.test(line));
    assert.ok(lines.length > 0, 'the workflow uses no action');
    for (const line of lines) {
      assert.match(line, /uses:\s*[\w.-]+\/[\w./-]+@[0-9a-f]{40}\s+#\s*v\d+(\.\d+){0,2}\s*$/, `not pinned to a SHA with a version comment: ${line.trim()}`);
    }
  });
}
