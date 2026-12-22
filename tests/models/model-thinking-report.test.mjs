import '../state-preload.mjs';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {buildAvailableReport, buildReport, calculateIndices, usd} from '../../bin/model-thinking-report.mjs';

const root = path.resolve(import.meta.dirname, '../..');
const data = JSON.parse(readFileSync(path.join(root, 'models/model-thinking-data.json'), 'utf8'));

test('uses the fixed $0.50 per task and $4/$20 basket as the index baselines', () => {
  const row = calculateIndices({cost_usd: 0.5, input_usd_per_mtok: 4, output_usd_per_mtok: 20});
  assert.deepEqual(row, {benchmark_cost_index: 100, token_basket_index: 100});
});

test('keeps missing benchmark measurements missing', () => {
  const row = calculateIndices({cost_usd: null, input_usd_per_mtok: 1, output_usd_per_mtok: 5});
  assert.equal(row.benchmark_cost_index, null);
  assert.equal(row.token_basket_index, 25);
  assert.match(buildReport(data), /claude-4-5-haiku \| Claude Haiku 4.5 \| disabled \| — \| —/);
});

test('labels equal displayed scores without claiming they are identical', () => {
  const report = buildReport(data);
  assert.match(report, /gpt-6-2-astra \| GPT-6.2 Astra \| max \| 62 \| \$3.9979 \| 800 \| 200 \| \+\$1.4768 \(1.59×\); no measured gain at displayed precision/);
});

test('report generation is deterministic and check accepts the checked-in output', () => {
  assert.equal(buildReport(data), buildReport(data));
  execFileSync(process.execPath, ['bin/model-thinking-report.mjs', '--check'], {cwd: root, stdio: 'pipe'});
});

test('availability filtering requires exact provider, ID, and explicitly exposed effort', () => {
  const inventory = {
    schema_version: 1, harness: 'Codex', observed_at: new Date().toISOString(), source: 'test', status: 'available', limitations: [],
    models: [
      {id: 'gpt-6-luna', provider: 'openai', efforts: ['medium'], availability: 'exposed', source: 'test'},
      {id: 'gpt-6.2-sol', provider: 'anthropic', efforts: ['high'], availability: 'verified', source: 'test'},
      {id: 'gpt-5.5', provider: 'openai', efforts: ['high'], availability: 'exposed', source: 'test'},
      {id: 'gpt-6-astra', provider: 'openai', efforts: ['opaque'], availability: 'exposed', source: 'test'},
      {id: 'claude-opus-5', provider: 'anthropic', efforts: ['high'], availability: 'configured', source: 'test'},
      {id: 'mystery-1', provider: 'google', efforts: ['default'], availability: 'exposed', source: 'test'}
    ]
  };
  const report = buildAvailableReport(data, inventory, new Date());
  // Changed 20 Dec: a $/task the data marks cost_estimated (Luna `medium` is) prints `~$X estimated` and a `~` index, as the matrix does.
  assert.match(report, /GPT-6 Luna \| `gpt-6-luna` \| medium \| 16 \| ~\$0\.075 estimated \| ~15 \|/);
  assert.doesNotMatch(report, /GPT-6\.2 Sol \| `gpt-6\.2-sol`/, 'a provider mismatch never matches');
  assert.match(report, /gpt-5.5 \| openai \| high \| no AA v5.1.0 dataset row/);
  assert.match(report, /gpt-6-astra \| opaque \| no AA v5.1.0 measurement for explicitly exposed effort/);
  assert.match(report, /claude-opus-5 \| configured only/);
  assert.match(report, /mystery-1 \| google \| default \| no AA v5.1.0 dataset row/);
});

test('available output is stdout-only and never overwrites the universal report', () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'model-thinking-'));
  const inventoryPath = path.join(directory, 'inventory.json');
  const before = readFileSync(path.join(root, 'models/model-thinking-matrix.md'), 'utf8');
  writeFileSync(inventoryPath, JSON.stringify({schema_version: 1, harness: 'Codex', observed_at: new Date().toISOString(), source: 'test', status: 'available', limitations: [], models: []}));
  try {
    const stdout = execFileSync(process.execPath, ['bin/model-thinking-report.mjs', '--available', inventoryPath], {cwd: root, encoding: 'utf8'});
    assert.match(stdout, /Availability comparison/);
    assert.equal(readFileSync(path.join(root, 'models/model-thinking-matrix.md'), 'utf8'), before);
  } finally {
    rmSync(directory, {recursive: true, force: true});
  }
});

test('rejects non-normalized inventory status and blocks unknown or unavailable snapshots', () => {
  const base = {schema_version: 1, harness: 'Codex', observed_at: new Date().toISOString(), source: 'test', limitations: [], models: [{id: 'gpt-5.6-luna', provider: 'openai', efforts: ['low'], availability: 'exposed', source: 'test'}]};
  assert.throws(() => buildAvailableReport(data, {...base, status: 'ok'}), /Invalid availability inventory schema/);
  assert.throws(() => buildAvailableReport(data, {...base, status: 'available', observed_at: null}), /observed_at must be an ISO timestamp/);
  for (const status of ['unknown', 'unavailable']) {
    const report = buildAvailableReport(data, {...base, status});
    assert.doesNotMatch(report, /\| GPT-5.6 Luna \|/);
    assert.match(report, new RegExp(`snapshot status ${status}`));
  }
  const unavailableModel = buildAvailableReport(data, {...base, status: 'available', models: [{...base.models[0], availability: 'unavailable'}]});
  assert.doesNotMatch(unavailableModel, /\| GPT-5.6 Luna \|/);
});

test('accepts the checked-in Codex availability inventory', () => {
  // The CLI refuses inventories older than 24h, so running it on a checked-in
  // snapshot made this test fail every day after the snapshot was taken. Judge
  // the file at the moment it was observed instead of against the wall clock.
  const inventory = JSON.parse(readFileSync(path.join(root, 'tests', 'fixtures', 'example-model-inventory.json'), 'utf8'));
  const data = JSON.parse(readFileSync(path.join(root, 'models', 'model-thinking-data.json'), 'utf8'));
  const observed = new Date(Date.parse(inventory.observed_at) + 60 * 60 * 1000);
  const stdout = buildAvailableReport(data, inventory, observed);
  assert.match(stdout, /Availability comparison — runtime snapshot/);
  // Both points' $/task are cost_estimated (scaled, not published): marked `~$X estimated` (and a `~` index) like the matrix (changed 20 Dec).
  assert.match(stdout, /GPT-6 Luna \| `gpt-6-luna` \| low \| 9 \| ~\$0\.0091 estimated \| ~2 \|/);
  assert.match(stdout, /GPT-6\.2 Sol \| `gpt-6\.2-sol` \| high \| 51 \| ~\$0\.5296 estimated \| ~106 \|/);
  assert.match(stdout, /GPT-6 Sol \| `gpt-6-sol` \| low \| — \| — \| — \|/, 'a point AA v5.1 does not publish is listed blank, never rated (GPT-6 Sol keeps one frozen v5.0.2 point, `max`)');
  assert.match(stdout, /gpt-5.5 \| openai \| low, medium, high, xhigh \| no AA v5.1.0 dataset row/);
});

test('the CLI refuses an availability inventory older than 24 hours', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'stale-inventory-'));
  try {
    const inventory = JSON.parse(readFileSync(path.join(root, 'tests', 'fixtures', 'example-model-inventory.json'), 'utf8'));
    inventory.observed_at = new Date(Date.now() - 48 * 60 * 60 * 1000).toISOString();
    const file = path.join(dir, 'inventory.json');
    writeFileSync(file, JSON.stringify(inventory));
    assert.throws(
      () => execFileSync(process.execPath, ['bin/model-thinking-report.mjs', '--available', file], {cwd: root, encoding: 'utf8', stdio: 'pipe'}),
      /stale or from the future/,
    );
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

// t582: the report's money formatter is an allow-listed printer the cost guard does not read, so it fails closed: a call that
// omits the estimate flag throws, and a carried figure prints its marker. Every call site of the report is then checked by the
// report generation above, which runs them all on the checked-in data.
test('the report money formatter requires the estimate flag and marks a carried figure', () => {
  assert.throws(() => usd(0.1), TypeError);
  assert.throws(() => usd(0.1, undefined), TypeError);
  assert.equal(usd(0.1, false), '$0.10');
  assert.equal(usd(0.1, true), '~$0.10 estimated');
  assert.equal(usd(null, true), '—');
});
