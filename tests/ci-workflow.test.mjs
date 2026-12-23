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
  // The suite runs as npm run test:full (every case) with its output kept in a file: the pipe to tee is the only thing that may follow it.
  assert.match(text, /^\s*run:\s*npm run test:full 2>&1 \| tee \S+\s*$/m);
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

// The suite's steps, read as text: the run lines of the test workflow in order, comments kept out of the way.
const runLines = (text) => [...text.matchAll(/^\s*-?\s*run:\s*(.+?)\s*$/gm)].map((match) => match[1].replace(/\s+#\s.*$/, '').trim());

test('the test job installs what the package needs before it runs the suite, with no npm ci (there is no lockfile)', () => {
  // The package has no dependencies: then there is no install step. With dependencies, npm install runs before the suite.
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  const dependencies = ['dependencies', 'devDependencies', 'optionalDependencies'].reduce((count, key) => count + Object.keys(pkg[key] ?? {}).length, 0);
  const runs = runLines(read('test.yml'));
  const install = runs.findIndex((line) => /^npm (install|i|ci)\b/.test(line));
  const suite = runs.findIndex((line) => /^npm run test:full\b/.test(line));
  assert.equal(runs.includes('npm ci'), false, 'npm ci needs a lockfile, and the repo has none');
  assert.notEqual(suite, -1, `no step runs npm run test:full (run steps: ${runs.join(' | ')})`);
  if (dependencies === 0) {
    assert.equal(install, -1, `the package has no dependencies, so no install step: ${runs[install]}`);
  } else {
    assert.equal(runs[install], 'npm install --no-audit --no-fund', 'with dependencies the job runs npm install');
    assert.ok(install < suite, 'npm install must run before the suite');
  }
});

test('the test job fails when the TAP summary reports a failure: a step checks that the # fail line is 0', () => {
  // The raw text, not config(): the summary line is a string the shell matches, and config() would strip its #.
  const text = read('test.yml');
  assert.match(text, /#\s*fail\s+0/, 'no step checks the TAP summary line "# fail 0" (the suite can exit 0 with failures)');
});

test('the test workflow runs on push and on pull_request', () => {
  const text = config(read('test.yml'));
  assert.match(text, /^on:\s*\n(?:\s+.*\n)*?\s+push:/m);
  assert.match(text, /^on:\s*\n(?:\s+.*\n)*?\s+pull_request:/m);
});
