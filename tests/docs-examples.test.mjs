// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
import './state-preload.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { TASK_TYPES } from '../lib/router.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');

const EXAMPLES = ['bug-fix.md', 'feature.md', 'deploy.md'];
const ANONYMIZATION_LINE = 'Condensed from a real run; anonymized.';
// A run shows the stages it had: the release started no subagent, and nothing held the bug fix back.
const SUMMARY = 'What the orchestrator did';
const HEADINGS = {
  'bug-fix.md': [SUMMARY, 'Task', 'Run opened', 'Plan and shards', 'Dispatch output', 'Worker prompt', 'Worker result',
    'Review verdict and fix', 'Verification', 'Close', 'Totals'],
  'feature.md': [SUMMARY, 'Task', 'Run opened', 'Plan and shards', 'Dispatch output', 'Worker prompt', 'Worker result',
    'Safeguards', 'Review verdict and fix', 'Verification', 'Close', 'Totals'],
  'deploy.md': [SUMMARY, 'Task', 'Run opened', 'Plan and shards', 'Safeguards', 'Verification', 'Close', 'Totals'],
};

// An example shows what the orchestrator did and caught, not its error wrappers, its own defects or what was not recorded.
const NOT_SHOWN = [/hook error/i, /PreToolUse/, /what went wrong/i, /not captured/i, /known holes/i, /declared gaps/i,
  /orchestrator(?: version that ran:)? v?\d+\.\d+\.\d+/i, /Real run, anonymized/];

const HOME_PATH = /\/Users\/|\/home\//;
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/;
const IPV4 = /\b\d{1,3}(?:\.\d{1,3}){3}\b/;
const HTTP_URL = /https?:\/\//i;

const numberWord = { 8: 'eight', 9: 'nine', 10: 'ten', 11: 'eleven', 12: 'twelve' };

// The lines of a Markdown text, each with whether it is inside a code fence (a fence closes on its own kind, at least as long).
function markdownLines(text) {
  let fence = null;
  return text.split('\n').map((line) => {
    const marker = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
    if (fence === null) {
      if (marker) fence = marker;
      return { line, fenced: Boolean(marker), marker: Boolean(marker) };
    }
    const closes = marker && marker.startsWith(fence) && line.trim() === marker;
    if (closes) fence = null;
    return { line, fenced: true, marker: Boolean(closes) };
  });
}

const headingsOf = (text) => markdownLines(text)
  .filter(({ line, fenced }) => !fenced && line.startsWith('## '))
  .map(({ line }) => line.slice(3).trim());

function fencedBlocks(text) {
  const blocks = [];
  let block = null;
  for (const { line, fenced, marker } of markdownLines(text)) {
    if (marker) {
      if (block === null) block = [];
      else { blocks.push(block.join('\n')); block = null; }
    } else if (fenced) block.push(line);
  }
  return blocks;
}

function linesMatching(pattern) {
  const offenders = [];
  for (const file of EXAMPLES) {
    read(join('docs', 'examples', file))
      .split('\n')
      .forEach((line, i) => {
        if (pattern.test(line)) offenders.push(`docs/examples/${file}:${i + 1}: ${line.trim()}`);
      });
  }
  return offenders;
}

for (const file of EXAMPLES) {
  const rel = join('docs', 'examples', file);

  test(`docs/examples/${file} exists`, () => {
    assert.ok(read(rel).length > 0, `${rel} must not be empty`);
  });

  test(`docs/examples/${file} carries the anonymization line`, () => {
    const lines = read(rel).split('\n').map((line) => line.trim());
    assert.ok(
      lines.includes(ANONYMIZATION_LINE),
      `${rel} must contain the line exactly: ${ANONYMIZATION_LINE}`,
    );
  });

  test(`docs/examples/${file} has the required level-2 headings in order`, () => {
    assert.deepEqual(headingsOf(read(rel)), HEADINGS[file]);
  });
}

// Command output quoted in an example may itself hold "## " lines (`git status --short --branch`).
test('headings are read outside code fences only', () => {
  const text = ['## Task', '```', '## main...origin/main', '```', '````', '```', '## inside', '````', '## Close'].join('\n');
  assert.deepEqual(headingsOf(text), ['Task', 'Close']);
});

// The README walks through the bug-fix example: every block it quotes is that example's block, to the byte.
test('README.md quotes docs/examples/bug-fix.md verbatim', () => {
  const readme = read('README.md');
  const section = readme.slice(readme.indexOf('## Watch one task go through'), readme.indexOf('## Quick start'));
  const quoted = fencedBlocks(section);
  assert.ok(quoted.length >= 5, 'the README section quotes the example');
  const source = fencedBlocks(read(join('docs', 'examples', 'bug-fix.md')));
  assert.deepEqual(quoted.filter((block) => !source.includes(block)), []);
});

// Output quoted without its first lines says so.
test('docs/examples/deploy.md quotes git status output with its blank line, headings unindented', () => {
  const blocks = fencedBlocks(read(join('docs', 'examples', 'deploy.md'))).filter((block) => block.includes('...⟨remote branch⟩'));
  assert.equal(blocks.length, 2);
  for (const block of blocks) assert.match(block, /^(?:⟨[^⟩]*omitted⟩\n)?## ⟨branch⟩\.\.\.⟨remote branch⟩\n\n/);
});

// Every place an example is published from this repository: the three files and the README walk-through.
test('no example shows error wrappers, defect lists or a version label', () => {
  const readme = read('README.md');
  const surfaces = [...EXAMPLES.map((file) => [`docs/examples/${file}`, read(join('docs', 'examples', file))]),
    ['README.md', readme.slice(readme.indexOf('## Watch one task go through'), readme.indexOf('## Quick start'))]];
  const found = surfaces.flatMap(([name, text]) => NOT_SHOWN.filter((pattern) => pattern.test(text)).map((pattern) => `${name}: ${pattern}`));
  assert.deepEqual(found, []);
});

test('README.md labels its walk-through as condensed from a real run', () => {
  assert.ok(read('README.md').includes(ANONYMIZATION_LINE));
});

test('docs/examples contain no home directory path', () => {
  assert.deepEqual(linesMatching(HOME_PATH), []);
});

test('docs/examples contain no email address', () => {
  assert.deepEqual(linesMatching(EMAIL), []);
});

test('docs/examples contain no IPv4 address', () => {
  assert.deepEqual(linesMatching(IPV4), []);
});

test('docs/examples contain no http(s) URL', () => {
  assert.deepEqual(linesMatching(HTTP_URL), []);
});

test('README.md links all three docs/examples files', () => {
  const readme = read('README.md');
  for (const file of EXAMPLES) {
    const link = new RegExp(`\\]\\((?:\\./)?docs/examples/${file.replace('.', '\\.')}\\)`);
    assert.match(readme, link, `README.md must link docs/examples/${file}`);
  }
});

test('README.md states the task-type count that TASK_TYPES holds', () => {
  const word = numberWord[TASK_TYPES.length];
  assert.ok(word, `no number word configured for ${TASK_TYPES.length} task types`);
  assert.match(read('README.md'), new RegExp(`\\b${word} task types\\b`));
});

test('README.md does not say "nine task types"', () => {
  assert.doesNotMatch(read('README.md'), /nine task types/i);
});

test('docs/REFERENCE.md does not say "nine task types"', () => {
  assert.doesNotMatch(read(join('docs', 'REFERENCE.md')), /nine task types/i);
});

test('policies/learning.md does not say "nine task types"', () => {
  assert.doesNotMatch(read(join('policies', 'learning.md')), /nine task types/i);
});

test('no example surface mentions the release trial or the unseated model, and every legend covers shortened values', () => {
  const surfaces = [...EXAMPLES.map((file) => `docs/examples/${file}`), 'README.md'];
  for (const name of surfaces) {
    const text = read(name);
    assert.doesNotMatch(text, /trial of the released build|is not seated for a review/i, name);
    assert.match(text, /with private or shortened values written as ⟨\.\.\.⟩/, name);
  }
});
