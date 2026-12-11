// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// The documented flows and the light-run risk list have to agree with what routing-matrix.json can dispatch.
import './state-preload.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');
const json = (rel) => JSON.parse(read(rel));
const matrix = json('registries/routing-matrix.json');
const mappings = json('registries/task-mappings.json').task_types;

/** The steps protocol.md's classification table names for a task type (`Plan → Change → …`). */
function protocolSteps(type) {
  const row = read('protocol.md').split('\n').find((line) => line.startsWith(`| **${type}** |`));
  assert.ok(row, `protocol.md has no classification row for ${type}`);
  return row.split('|')[3].split('→').map((step) => step.trim().toLowerCase());
}

/** The rows of a workflow's "Roles and routing by phase" table, header and rule left out. */
function phaseRows(type) {
  const { workflow } = mappings.find((entry) => entry.type === type);
  const table = read(workflow).split('## Roles and routing by phase')[1].split('\n## ')[0];
  return table.split('\n').filter((line) => line.startsWith('|')).slice(2)
    .map((line) => line.split('|').slice(1, -1).map((cell) => cell.trim()));
}

// A step the flow names is either a phase `dispatch` accepts, or its table row says the main thread does it undispatched.
const UNDISPATCHED = [['DEPLOY', 'deploy'], ['CONFIG', 'plan'], ['CONFIG', 'validate'], ['RESEARCH', 'document']];

for (const [type, step] of UNDISPATCHED) {
  test(`${type}: the "${step}" step is a dispatch phase, or its workflow table says the main thread does it`, () => {
    assert.ok(protocolSteps(type).includes(step), `protocol.md no longer lists "${step}" for ${type}`);
    if (matrix.task_flows[type].phases.some((entry) => entry.phase === step)) return;
    const row = phaseRows(type).find((cells) => cells[0].toLowerCase().includes(step));
    assert.ok(row, `${type}: "${step}" is no task_flows phase and the workflow table has no row for it`);
    assert.match(row.at(-1), /^—/, `${type}: the "${step}" row has no task_flows phase, so its dispatch cell starts with —`);
    assert.match(row.join(' | '), /main thread/i,
      `${type}: "${step}" is no task_flows phase and its row does not say the main thread does it: ${row.join(' | ')}`);
  });
}

test('every name the light-run text lists as a risk area is a risk_floors area', () => {
  const lists = ['protocol.md', 'SKILL.md'].flatMap((file) => [...read(file).matchAll(/no\s+risk\s+area\s*\(([^)]*)\)/g)]
    .map((match) => ({ file, names: match[1].split(',').map((name) => name.replaceAll('`', '').trim()) })));
  assert.ok(lists.length > 0, 'neither protocol.md nor SKILL.md lists the light-run risk areas');
  for (const { file, names } of lists) {
    const unknown = names.filter((name) => !Object.hasOwn(matrix.risk_floors, name));
    assert.deepEqual(unknown, [], `${file}: listed as light-run risk areas but not risk_floors keys`);
  }
});

// The same exception is worded in the gate's text, the rendered instruction files and the task command.
test('every light-run text that lists risk areas lists security', () => {
  const files = ['lib/flow-gate.mjs', 'lib/adapter-renderer.mjs', 'adapters/commands.mjs', 'commands/task.md'];
  for (const file of files) {
    const lists = [...read(file).matchAll(/a few files, no risk area[^)]*\)|single-part task with no risk area \([^)]*\)/g)].map((match) => match[0]);
    assert.ok(lists.length > 0, `${file} has no light-run risk list`);
    for (const list of lists) assert.match(list, /\bsecurity\b/, `${file}: ${list}`);
  }
});
