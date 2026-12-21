// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// Theme G (t465): the orchestrator is language-neutral. A gate decision reads structure (a question tool call, a typed
// flag, a code the model emits, an exact constant the gate prints), never English words of the user's or the model's
// prose. This guard lists every English-word declaration in the prose-scope files (top-level regex, any() or regex-source
// constant whose source holds an English word run) in tests/fixtures/no-prose-regex.json, with a verdict and a reason.
// It fails on a new declaration, on a stale entry, and on a DECLINED entry without a spec. Editing a listed declaration
// keeps its name, so the verdict is a human review: a changed DECLINED reason or spec is caught in review, not here.
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, dirname } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const FILES = ['lib/flow-gate.mjs', 'lib/signals.mjs', 'lib/complexity.mjs', 'lib/risk-paths.mjs', 'lib/done-definition.mjs', 'lib/advisor.mjs'];
const DECLARATION = /^(?:export )?(?:const|let|function) ([A-Za-z_$][\w$]*)/;
// A regex literal, a RegExp constructor, an any(...) word alternation, or a string that is a regex source.
const REGEX_SHAPE = /(?:^|[\s(=,[])\/(?![/*\s])|new RegExp\(|\bRegExp\(|\bany\(|\(\?[:<=!]/;
const ENGLISH_RUN = /[A-Za-z]{4,}/;

/** The declarations of one file whose source holds a regex and an English word run (escapes and group names taken out). */
export function proseDeclarations(source) {
  const lines = source.split('\n');
  const found = new Map();
  lines.forEach((line, at) => {
    const match = DECLARATION.exec(line);
    if (!match || found.has(match[1])) return;
    let body = line.replace(DECLARATION, '');
    for (let next = at + 1; next < lines.length && next < at + 40 && /^\s/.test(lines[next]); next += 1) body += `\n${lines[next]}`;
    const stripped = body.replace(/\\p\{[A-Za-z]+\}/g, '').replace(/\\[A-Za-z]/g, '').replace(/\(\?<\w+>/g, '')
      .replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
    if (!REGEX_SHAPE.test(stripped) && !/['"`][^'"`\n]*\(\?/.test(stripped)) return;
    if (ENGLISH_RUN.test(stripped)) found.set(match[1], at + 1);
  });
  return found;
}

const fixture = JSON.parse(readFileSync(join(ROOT, 'tests/fixtures/no-prose-regex.json'), 'utf8'));

test('every English-word declaration in the prose-scope files is listed with a verdict and a reason', () => {
  const fresh = [];
  for (const file of FILES) {
    const listed = fixture.files[file] ?? {};
    for (const [name, line] of proseDeclarations(readFileSync(join(ROOT, file), 'utf8'))) {
      if (!listed[name]) fresh.push(`${file}:${line} ${name}`);
    }
  }
  assert.deepEqual(fresh, [], 'new English-word declarations: classify each as CODE, STRUCTURAL or DECLINED (with a spec) in tests/fixtures/no-prose-regex.json');
});

test('no listed declaration is stale, and every entry has a verdict, a reason and a known spec when declined', () => {
  const stale = [];
  const malformed = [];
  for (const file of Object.keys(fixture.files)) {
    assert.ok(FILES.includes(file), `${file} is not a prose-scope file`);
    const found = proseDeclarations(readFileSync(join(ROOT, file), 'utf8'));
    for (const [name, entry] of Object.entries(fixture.files[file])) {
      if (!found.has(name)) stale.push(`${file} ${name}`);
      if (!['CODE', 'STRUCTURAL', 'DECLINED'].includes(entry.verdict)) malformed.push(`${file} ${name}: verdict ${entry.verdict}`);
      if (typeof entry.reason !== 'string' || entry.reason.length === 0) malformed.push(`${file} ${name}: no reason`);
      if (entry.verdict === 'DECLINED' && !fixture.specs[entry.spec]) malformed.push(`${file} ${name}: declined without a known spec (${entry.spec})`);
      if (entry.reason === 'shell-grammar' && !fixture.reasons?.['shell-grammar']) malformed.push(`${file} ${name}: unknown reason key`);
    }
  }
  assert.deepEqual(stale, [], 'listed but no longer declared: remove the entry');
  assert.deepEqual(malformed, []);
});

test('the declined verdicts are the only English-prose classifiers left, each with its follow-up spec', () => {
  const declined = {};
  for (const [file, names] of Object.entries(fixture.files)) {
    for (const [name, entry] of Object.entries(names)) if (entry.verdict === 'DECLINED') declined[`${file}:${name}`] = entry.spec;
  }
  // Pinned on purpose: a new decline or a removed one is a decision to read, not a side effect of an edit.
  assert.equal(Object.keys(declined).length, 44);
  // S5 is resolved (no declined entry left): its spec is removed from the fixture.
  assert.deepEqual(Object.keys(fixture.specs).sort(), ['S1', 'S2', 'S3', 'S4', 'S6']);
});
