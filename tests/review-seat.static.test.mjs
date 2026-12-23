// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// Static guards for the review context: every alias helper call names its harness; no import cycle between the router,
// the review context and the writer-model reader; route's usage synopsis lists every flag it parses; the retired
// "W-tier model never takes a review seat" phrase is gone.
import './state-preload.mjs';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const read = (path) => readFileSync(join(root, path), 'utf8');
const sources = ['lib', 'bin', 'adapters'].flatMap((directory) => readdirSync(join(root, directory)).filter((name) => name.endsWith('.mjs')).map((name) => `${directory}/${name}`));

/** The top-level arguments of each call of `name(` in a source text, with the line; definitions are skipped. */
function calls(text, name) {
  const found = [];
  const pattern = new RegExp(`(?<![\\w.$])${name}\\(`, 'g');
  for (const match of text.matchAll(pattern)) {
    const before = text.slice(Math.max(0, match.index - 40), match.index);
    if (/(function\s+|const\s+|let\s+)$/.test(before) || /=\s*$/.test(before) && /export const\s+$/.test(before)) continue;
    if (/function\s*$/.test(before)) continue;
    let depth = 0;
    let index = match.index + match[0].length;
    let args = 0;
    let any = false;
    for (; index < text.length; index += 1) {
      const char = text[index];
      if ('([{'.includes(char)) depth += 1;
      else if (')]}'.includes(char)) { if (depth === 0) break; depth -= 1; } else if (char === ',' && depth === 0) args += 1;
      else if (!/\s/.test(char)) any = true;
    }
    found.push({ line: text.slice(0, match.index).split('\n').length, args: any ? args + 1 : 0 });
  }
  return found;
}

// The argument count that names the harness: the alias helpers of lib/model-families.mjs and lib/writer-model.mjs.
const HARNESS_ARG = { aliasTable: 2, aliasNames: 2, aliasPattern: 2, familyOf: 3, familiesByTier: 2, topFamily: 2, bottomFamily: 2, lowerFamily: 4, familyTier: 3, aliasTarget: 3, isFrontierName: 3 };

test('every alias helper call names its harness (no default harness anywhere)', () => {
  const misses = [];
  for (const file of sources) {
    const text = read(file);
    for (const [name, needed] of Object.entries(HARNESS_ARG)) {
      for (const call of calls(text, name)) if (call.args < needed) misses.push(`${file}:${call.line} ${name} with ${call.args} argument(s)`);
    }
  }
  assert.deepEqual(misses, []);
  const families = read('lib/model-families.mjs');
  assert.doesNotMatch(families, /harness\s*=\s*ALIAS_HARNESS/, 'no default harness parameter');
});

test('no import cycle between lib/router.mjs, lib/review-context.mjs and lib/writer-model.mjs', () => {
  const imports = (file) => [...read(file).matchAll(/from '\.\/([^']+)'/g)].map((match) => `lib/${match[1]}`);
  const graph = new Map(readdirSync(join(root, 'lib')).filter((name) => name.endsWith('.mjs')).map((name) => [`lib/${name}`, imports(`lib/${name}`)]));
  const reaches = (from, to, seen = new Set()) => (graph.get(from) ?? []).some((next) => next === to || (!seen.has(next) && (seen.add(next), reaches(next, to, seen))));
  for (const file of ['lib/router.mjs', 'lib/review-context.mjs', 'lib/writer-model.mjs']) assert.ok(!reaches(file, file), `${file} imports itself through a cycle`);
});

test('route: the usage synopsis lists exactly the flags parseArgs reads', () => {
  const text = read('bin/route.mjs');
  const parse = text.slice(text.indexOf('export function parseArgs'), text.indexOf('\n}\n', text.indexOf('export function parseArgs')));
  const valued = /const VALUED = new Set\(\[([^\]]+)\]\)/.exec(text)[1];
  const parsed = new Set([...`${parse}\n${valued}`.matchAll(/'(--[a-z0-9-]+)'/g)].map((match) => match[1]));
  const usage = text.slice(text.indexOf('const USAGE = `'), text.indexOf('`;', text.indexOf('const USAGE = `')));
  const synopsis = usage.slice(0, usage.indexOf('\n\n'));
  const listed = new Set([...synopsis.matchAll(/\[?(--[a-z0-9-]+)/g)].map((match) => match[1]));
  assert.deepEqual([...parsed].filter((flag) => !listed.has(flag)).sort(), [], 'parsed but not in the synopsis');
  assert.deepEqual([...listed].filter((flag) => !parsed.has(flag)).sort(), [], 'in the synopsis but not parsed');
  // The exploration's seat is route's: dispatch passes --explore, so route parses it and its synopsis names it.
  for (const flag of ['--explore', '--tier']) assert.ok(parsed.has(flag) && listed.has(flag), flag);
});

test('the retired phrase "W-tier model never takes a review seat" is gone; the rule reads "a review seat never moves a tier down"', () => {
  for (const file of ['policies/routing.md', 'bin/route.mjs', 'bin/dispatch.mjs', 'docs/REFERENCE.md', 'SKILL.md', 'protocol.md']) {
    assert.doesNotMatch(read(file).replace(/\s+/g, ' '), /W-tier model never takes (a review seat|it)/, file);
  }
  // The two CLI helps share the sentence as one constant of the router.
  for (const file of ['policies/routing.md', 'lib/router.mjs']) assert.match(read(file).replace(/\s+/g, ' '), /a review seat never moves a tier down/, file);
  for (const file of ['bin/route.mjs', 'bin/dispatch.mjs']) assert.match(read(file), /\$\{REVIEW_TIER_RULE\}/, file);
});
