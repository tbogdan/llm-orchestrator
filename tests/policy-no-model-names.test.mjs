// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// Model names live only in models/top-models.json: the prose an agent reads names tiers, roles and registry keys.
// agents/advisor.md is generated from the registry, so agents/ is not scanned.
import './state-preload.mjs';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const read = (path) => readFileSync(`${root}/${path}`, 'utf8');
const markdown = (directory) => readdirSync(`${root}/${directory}`).filter((name) => name.endsWith('.md')).map((name) => `${directory}/${name}`);
const FILES = ['SKILL.md', 'protocol.md', ...markdown('policies'), ...markdown('workflows')];

const registry = JSON.parse(read('models/top-models.json'));
const models = [...registry.models, ...(registry.candidates ?? []), ...(registry.watchlist ?? [])];
// A vendor-prefixed display name is also written without its first word ("<Vendor> <Family> <n>" as "<Family> <n>").
const short = (model) => (model.display_name?.toLowerCase().startsWith(`${model.provider === 'anthropic' ? 'claude' : model.provider} `) ? model.display_name.slice(model.display_name.indexOf(' ') + 1) : null);
// Keys match in any case. Display names match as written: one is also an ordinary phrase in lower case.
const KEYS = models.map((model) => model.key);
const DISPLAY = [...new Set(models.flatMap((model) => [model.display_name, short(model)]).filter(Boolean))];

const alphanumeric = (char) => char !== undefined && char.toLowerCase() >= 'a' && char.toLowerCase() <= 'z' || (char >= '0' && char <= '9');

/** Whether `name` stands in `line` as a whole word: not inside a longer word, id or version. */
function names(line, name) {
  for (let at = line.indexOf(name); at !== -1; at = line.indexOf(name, at + 1)) {
    const before = line[at - 1];
    const after = line[at + name.length];
    const longer = alphanumeric(after) || ((after === '-' || after === '.') && alphanumeric(line[at + name.length + 1]));
    if (!alphanumeric(before) && before !== '-' && !longer) return true;
  }
  return false;
}

test('the finder matches a whole model name only', () => {
  assert.ok(KEYS.length >= registry.models.length && DISPLAY.length > registry.models.length, 'the registry gives the names to look for');
  const name = registry.models[0].key;
  assert.ok(names(`use ${name} here.`, name));
  assert.ok(names(`(\`${name}\`)`, name));
  assert.ok(!names(`x${name}`, name));
  assert.ok(!names(`${name}-mini`, name));
  assert.ok(!names(`${name}.1`, name));
});

test('no model key or display name from the registry appears in SKILL.md, protocol.md, policies or workflows', () => {
  const found = FILES.flatMap((file) => read(file).split('\n').flatMap((line, index) => {
    const lower = line.toLowerCase();
    const hits = [...KEYS.filter((name) => names(lower, name)), ...DISPLAY.filter((name) => names(line, name))];
    return hits.map((name) => `${file}:${index + 1}: ${name}`);
  }));
  assert.deepEqual(found, [], 'model names live only in models/top-models.json: use the tier, the family role or a registry key');
});
