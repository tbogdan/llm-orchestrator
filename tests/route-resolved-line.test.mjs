// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// The text output of `route` prints a `Resolved:` line: the seat the dispatch runs. It must name the seat model the JSON
// output seats (`seat`), and when the ladder model of the pair is not exposed by the runtime inventory the line says so.
import './state-preload.mjs';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after } from 'node:test';

const root = new URL('../', import.meta.url);
const CLI = new URL('bin/route.mjs', root).pathname;
const SEAT_ARGS = ['--task', 'INCIDENT', '--phase', 'implementation', '--role', 'advisor', '--harness', 'codex'];
const LADDER_MODEL = 'gpt-6-3-astra';
const LADDER_API_ID = 'gpt-6.3-astra';
const NOT_EXPOSED = 'ladder not exposed';

const inventory = JSON.parse(readFileSync(new URL('tests/fixtures/example-model-inventory.json', root), 'utf8'));
const dir = mkdtempSync(join(tmpdir(), 'route-resolved-'));
after(() => rmSync(dir, { recursive: true, force: true }));

/** The inventory file with the given ids dropped (the runtime does not expose them). */
function inventoryWithout(label, ids) {
  const file = join(dir, `inventory-${label}.json`);
  const copy = { ...inventory, models: inventory.models.filter((model) => !ids.includes(model.id)) };
  writeFileSync(file, JSON.stringify(copy, null, 2));
  return file;
}

/** The real CLI, spawned: its text output, or its JSON output parsed. */
const runText = (file) => execFileSync(process.execPath, [CLI, ...SEAT_ARGS, '--inventory', file], { encoding: 'utf8' });
const runJson = (file) => JSON.parse(execFileSync(process.execPath, [CLI, ...SEAT_ARGS, '--inventory', file, '--json'], { encoding: 'utf8' }));

const resolvedLine = (text) => {
  const line = text.split('\n').find((row) => row.startsWith('Resolved:'));
  assert.ok(line, `the text output has a Resolved: line:\n${text}`);
  return line;
};

const exposedFile = inventoryWithout('exposed', []);
const notExposedFile = inventoryWithout('ladder-not-exposed', [LADDER_API_ID]);

test('the Resolved line names the seat model and effort that the JSON output seats when the ladder model is not exposed', () => {
  const seat = runJson(notExposedFile).seat;
  assert.ok(seat, 'the JSON output seats a model');
  const match = /^Resolved: (\S+) (\S+)/.exec(resolvedLine(runText(notExposedFile)));
  assert.ok(match, 'the Resolved line names a model and an effort');
  assert.equal(match[1], seat.model, 'Resolved model is the JSON seat model');
  assert.equal(match[2], seat.effort, 'Resolved effort is the JSON seat effort');
});

test('the Resolved line says "ladder not exposed" when the ladder model of the pair is not in the inventory', () => {
  assert.ok(resolvedLine(runText(notExposedFile)).includes(NOT_EXPOSED), `the line carries "${NOT_EXPOSED}"`);
});

test('the Resolved line names the ladder model without the "ladder not exposed" token when the inventory exposes it', () => {
  const line = resolvedLine(runText(exposedFile));
  assert.equal(runJson(exposedFile).seat.model, LADDER_MODEL, 'control: the JSON seat is the ladder model');
  assert.ok(line.startsWith(`Resolved: ${LADDER_API_ID} high`), `line is "${line}"`);
  assert.equal(line.includes(NOT_EXPOSED), false, 'no "ladder not exposed" when the ladder model is exposed');
});

// One seat-derived model on every printer: the text Resolved line, route --json `seat`, the dispatch brief and the flow estimate row.
const runDispatch = (file) => JSON.parse(execFileSync(process.execPath, [new URL('bin/dispatch.mjs', root).pathname, '--task-type', 'INCIDENT', '--phase', 'implementation', '--role', 'advisor', '--harness', 'codex', '--inventory', file, '--dry-run', '--json'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })).dispatch;

for (const [label, file] of [['ladder not exposed', notExposedFile], ['ladder exposed', exposedFile]]) {
  test(`the dispatch brief names the model and effort route --json seats (${label})`, () => {
    const seat = runJson(file).seat;
    const brief = runDispatch(file);
    assert.equal(brief.model, seat.api_id, 'brief model is the JSON seat api_id');
    assert.equal(brief.effort, seat.effort, 'brief effort is the JSON seat effort');
    assert.ok(brief.why.some((line) => line.includes(seat.api_id)), 'the why: lines name the seat model');
  });

  test(`the text Resolved line and the dispatch brief name the same model (${label})`, () => {
    const seat = runJson(file).seat;
    const resolved = /^Resolved: (\S+)/.exec(resolvedLine(runText(file)))[1];
    assert.ok([seat.model, seat.api_id].includes(resolved), `Resolved model ${resolved} is the seat`);
    assert.equal(runDispatch(file).model, seat.api_id);
  });
}

test('the flow estimate row of a phase seats the model route --json seats for that phase', () => {
  const args = ['--task', 'INCIDENT', '--harness', 'codex', '--inventory', notExposedFile];
  const seat = JSON.parse(execFileSync(process.execPath, [CLI, ...args, '--phase', 'evidence', '--role', 'route-data-flow-tracer', '--json'], { encoding: 'utf8' })).seat;
  const flow = JSON.parse(execFileSync(process.execPath, [CLI, ...args, '--flow', '--json'], { encoding: 'utf8' }));
  const row = flow.phases.find((phase) => phase.phase === 'evidence');
  assert.equal(row.model, seat.model);
  assert.equal(row.effort, seat.effort);
});
