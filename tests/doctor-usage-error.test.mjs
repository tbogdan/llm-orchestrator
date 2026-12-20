// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// t574: bin/doctor.mjs prints a refusal's usage by its type (UsageError), not by matching "Usage:" in the message text. A usage
// refusal prints its message with the usage and exits 2; any other failure prints the generic line and exits 2.
import './state-preload.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const root = fileURLToPath(new URL('../', import.meta.url));
const doctor = (args) => spawnSync(process.execPath, [`${root}bin/doctor.mjs`, ...args], { encoding: 'utf8' });

test('a duplicate flag is a usage refusal: its message and the usage go to stderr, exit 2', () => {
  const result = doctor(['--project', root, '--harness', 'claude', '--confirm-runtime-inventory', '--confirm-runtime-inventory']);
  assert.equal(result.status, 2, result.stderr);
  assert.match(result.stderr, /--confirm-runtime-inventory is given twice/);
  assert.match(result.stderr, /^Usage: doctor /m);
});

test('--help prints the usage on stdout and exits 0 (not a usage error)', () => {
  const result = doctor(['--help']);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /^Usage: doctor /m);
});
