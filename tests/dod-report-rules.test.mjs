// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// RED phase, 1.12.23 batch 2, A5 and the documents: the definition of done as the skill states it, and the new check ids
// and commands wherever their kind is listed.
//   - SKILL.md has a "Definition of done" checklist; SKILL.md, protocol.md and policies/execution.md state the final-report
//     rules: the surface table, owner-only items listed apart from assistant-owned ones not done, no completion words
//     (done, complete, live, ready) while assistant-owned work is open, the tool route tried before a step goes to the owner,
//     and scope narrowing on cross-surface work only as a declared `deferred` verdict.
//   - `impact` and `e2e` are listed wherever the skippable gate checks are: GATE_CHECKS (skippableIds), the `tools` usage,
//     docs/REFERENCE.md's gate-check list, and the flow-ledger schema's `waived` enum.
//   - the new commands (`impact set|none|show`, `e2e --answer`) are documented one per line in docs/REFERENCE.md, dispatched
//     by the entry point and listed in its help; the money rules (sandbox minimum, enable-in-production) are documented.
// Each test reads the real files or runs the real CLI; nothing is mocked.
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { skippableIds } from '../lib/tool-use.mjs';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const CLI = join(ROOT, 'bin', 'llm-orchestrator.mjs');
const read = (relative) => readFileSync(join(ROOT, relative), 'utf8');
const NEW_CHECKS = ['impact', 'e2e'];
const RULE_FILES = ['SKILL.md', 'protocol.md', 'policies/execution.md'];

/** The text of the section whose heading names `title`, up to the next heading of the same or a higher level; null when none. */
function section(text, title) {
  const lines = text.split('\n');
  const start = lines.findIndex((line) => new RegExp(`^#{2,4}\\s+(?:.*\\s)?${title}\\b`, 'i').test(line));
  if (start === -1) return null;
  const level = lines[start].match(/^#+/)[0].length;
  const end = lines.findIndex((line, index) => index > start && /^#+\s/.test(line) && line.match(/^#+/)[0].length <= level);
  return lines.slice(start, end === -1 ? undefined : end).join('\n');
}
/** The sentences of a text (a period, question or exclamation mark followed by white space ends one). */
const sentences = (text) => text.replace(/\n(?!\n)/g, ' ').split(/(?<=[.!?])\s+/);

// ------------------------------------------------------------------ A5. the definition of done in the skill text

for (const file of ['SKILL.md', 'policies/execution.md']) {
  test(`${file}: a "Definition of done" section exists`, () => {
    assert.ok(section(read(file), 'Definition of done'), `${file} has no "Definition of done" section`);
  });
}

test('SKILL.md: the Definition of done checklist names the impact map, every finding fixed in the run, the completion-words rule, the money question and the surface table', () => {
  const body = section(read('SKILL.md'), 'Definition of done') ?? '';
  assert.notEqual(body, '', 'SKILL.md has no "Definition of done" section');
  assert.match(body, /impact map|llm-orchestrator impact/i, 'the impact map is settled');
  assert.match(body, /Every finding fixed in this run/, 'every finding is fixed in this run');
  assert.match(body, /review record --verdict BLOCK --findings N/, 'a review with findings is a BLOCK');
  assert.match(body, /No defect left for later/, 'no defect is left for a later batch');
  assert.match(body, /completion words?/i, 'the completion-words rule');
  assert.match(body, /money|payments?/i, 'money');
  assert.match(body, /e2e|end-to-end/i, 'the e2e question');
  assert.match(body, /surface table/i, 'the report has the surface table');
});

for (const file of RULE_FILES) {
  test(`${file}: the final report lists the surface table, owner-only items, and assistant-owned items not done, separately`, () => {
    const text = read(file);
    assert.match(text, /surface table/i, `${file}: "surface table"`);
    assert.match(text, /owner-only/i, `${file}: "owner-only"`);
    assert.match(text, /assistant-owned/i, `${file}: "assistant-owned"`);
    assert.ok(sentences(text).some((line) => /owner-only/i.test(line) && /assistant-owned/i.test(line) && /separate|apart|its own list|two lists/i.test(line)), `${file}: one sentence keeps the two lists apart`);
  });

  test(`${file}: no completion word (done, complete, live, ready) while an assistant-owned item is open`, () => {
    const rule = sentences(read(file)).find((line) => /assistant-owned/i.test(line) && /\bdone\b/i.test(line) && /\bcomplete\b/i.test(line) && /\blive\b/i.test(line) && /\bready\b/i.test(line));
    assert.ok(rule, `${file}: no sentence names the four completion words together with assistant-owned work`);
    assert.match(rule, /never|not|no\b/i, `${file}: the sentence forbids them: ${rule}`);
  });

  test(`${file}: before a step goes to the owner, the agent shows it tried the available tool route (MCP, CLI, browser)`, () => {
    const rule = sentences(read(file)).find((line) => /owner/i.test(line) && /\bMCP\b/.test(line) && /\bCLI\b/.test(line) && /browser/i.test(line));
    assert.ok(rule, `${file}: no sentence says to try the MCP, CLI or browser route before handing a step to the owner`);
    assert.match(rule, /tr(y|ied|ies)/i, rule);
  });

  test(`${file}: narrowing the scope of cross-surface work is a declared \`deferred\` verdict the owner sees, never a silent default`, () => {
    const rule = sentences(read(file)).find((line) => /deferred/.test(line) && /(scope|narrow|only asked)/i.test(line));
    assert.ok(rule, `${file}: no sentence ties scope narrowing to a deferred verdict`);
    assert.match(rule, /declared|declare/i, rule);
    assert.match(rule, /silent/i, rule);
  });
}

// ------------------------------------------------------------------ the new check ids, everywhere the skippable checks are listed

test('`impact` and `e2e` are skippable gate checks (lib/tool-use.mjs GATE_CHECKS, read through skippableIds)', () => {
  for (const id of NEW_CHECKS) assert.ok(skippableIds().includes(id), `${id} is not skippable: ${skippableIds().join(', ')}`);
});

test('`llm-orchestrator tools --help` names "impact" and "e2e" with the other gate checks', () => {
  const help = spawnSync(process.execPath, [CLI, 'tools', '--help'], { encoding: 'utf8' });
  assert.equal(help.status, 0, help.stderr);
  for (const id of NEW_CHECKS) assert.match(help.stdout, new RegExp(`"${id}"`), `tools usage names "${id}"`);
});

test('docs/REFERENCE.md lists `impact` and `e2e` in its list of gate checks `tools skip` waives', () => {
  const text = read('docs/REFERENCE.md');
  const list = /For a gate check \(([^)]*)\)/.exec(text.replace(/\n\s*/g, ' '));
  assert.ok(list, 'docs/REFERENCE.md has no "For a gate check (...)" list');
  for (const id of NEW_CHECKS) assert.ok(list[1].includes(`\`${id}\``), `the gate-check list names \`${id}\`: ${list[1]}`);
});

test('schemas/flow-ledger.schema.json: the run\'s `waived` enum accepts `impact` and `e2e`', () => {
  const schema = JSON.parse(read('schemas/flow-ledger.schema.json'));
  const waived = schema.$defs.run.properties.waived.items.enum;
  for (const id of NEW_CHECKS) assert.ok(waived.includes(id), `$defs.run.waived lacks ${id}: ${waived.join(', ')}`);
});

// ------------------------------------------------------------------ the new commands: dispatched, listed, documented one per line

test('the entry point dispatches `impact` and `e2e` and lists both in its help', () => {
  const source = read('bin/llm-orchestrator.mjs');
  for (const name of ['impact', 'e2e']) assert.match(source, new RegExp(`case '${name}':`), `bin/llm-orchestrator.mjs has no case '${name}'`);
  const help = spawnSync(process.execPath, [CLI, '--help'], { encoding: 'utf8' });
  for (const name of ['impact', 'e2e']) assert.match(help.stdout, new RegExp(`^\\s+${name}\\s+\\S`, 'm'), `the help lists ${name}`);
});

test('docs/REFERENCE.md documents `impact set`, `impact none`, `impact show` and `e2e --answer`, each as a one-line command with placeholders', () => {
  const spans = [...read('docs/REFERENCE.md').matchAll(/`([^`\n]+)`/g)].map((match) => match[1]);
  for (const [name, pattern] of [
    ['impact set', /^llm-orchestrator impact set --surface <[^>]+> --verdict <?changed\|unaffected\|deferred>?/],
    ['impact none', /^llm-orchestrator impact none --reason /],
    ['impact show', /^llm-orchestrator impact show\b/],
    ['e2e', /^llm-orchestrator e2e --answer <?yes\|no>?/],
  ]) assert.ok(spans.some((span) => pattern.test(span)), `docs/REFERENCE.md has no one-line \`${name}\` command matching ${pattern}`);
});

test('docs/REFERENCE.md documents done.json (surfaces, money.paths) and the findings rule after an APPROVE', () => {
  const text = read('docs/REFERENCE.md');
  assert.match(text, /\.orchestrator\/done\.json/);
  assert.match(text, /money\.paths/);
  assert.match(text, /done-definition\.schema\.json/);
  assert.ok(sentences(text).some((line) => /APPROVE/.test(line) && /todo add --kind finding/.test(line) && /close/i.test(line)), 'one sentence: findings of an APPROVE go on the list and hold the close');
});

for (const file of ['policies/dispatch.md', 'docs/REFERENCE.md']) {
  test(`${file}: the sandbox minimum of a money run (test mode, webhook listener, invalid signature, duplicate delivery, second trial, teardown, REAL/SIMULATED)`, () => {
    const text = read(file);
    for (const phrase of [/test mode/i, /webhook listener/i, /invalid signature/i, /duplicate[^.]{0,40}deliver/i, /second trial/i, /teardown/i, /\bREAL\b/, /\bSIMULATED\b/]) assert.match(text, phrase, `${file}: ${phrase}`);
    assert.match(text, /never[^.]*live keys|live keys[^.]*never/i, `${file}: never live keys`);
  });
}

test('the enable-in-production rule is documented: `enable <x> in production` is a work item that waits for the e2e item', () => {
  const text = `${read('policies/dispatch.md')}\n${read('docs/REFERENCE.md')}`;
  assert.ok(sentences(text).some((line) => /enable [^.]*in production/i.test(line) && /e2e|end-to-end/i.test(line)), 'no sentence ties enabling in production to the e2e item');
});

test('README.md names the definition of done (impact map, e2e question) in at most three lines', () => {
  const lines = read('README.md').split('\n').filter((line) => /definition of done|impact map/i.test(line));
  assert.ok(lines.length >= 1, 'README.md never mentions the definition of done or the impact map');
  assert.ok(lines.length <= 3, `README.md repeats it on ${lines.length} lines`);
});

test('policies/dispatch.md refuses an APPROVE with findings, and an older APPROVE\'s findings still go on the list and hold the close; never to the next run', () => {
  const text = read('policies/dispatch.md');
  assert.doesNotMatch(text, /next run/i);
  assert.match(text, /--verdict APPROVE --findings N`? with N > 0\s+is refused/);
  assert.ok(sentences(text).some((line) => /APPROVE/.test(line) && /todo add --kind finding/.test(line) && /(block|hold)s?[^.]*close/i.test(line)), 'no sentence says the APPROVE findings hold the close');
});
