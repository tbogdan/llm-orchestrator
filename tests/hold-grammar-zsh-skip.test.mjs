// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// Without zsh, the zsh half of the hold grammar property must be reported as a skip with its reason, never as a pass.
// The property file runs in a child process whose PATH holds bash only, so zsh cannot be found.
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const PROPERTY = fileURLToPath(new URL('./hold-grammar.property.test.mjs', import.meta.url));

test('without zsh on PATH the property reports its zsh half as a skip with a reason', async () => {
  const bash = spawnSync('sh', ['-c', 'command -v bash'], { encoding: 'utf8' }).stdout.trim();
  assert.ok(bash, 'bash is found on this machine');
  const bin = await mkdtemp(join(tmpdir(), 'no-zsh-bin-'));
  await symlink(bash, join(bin, 'bash'));
  const child = spawnSync(process.execPath, ['--test', '--test-reporter=tap', PROPERTY], {
    encoding: 'utf8',
    env: { PATH: bin, PROPERTY_CASES: '40' },
    timeout: 600_000, // only against a hang: over 120 s was measured on a loaded machine
  });
  const tap = `${child.stdout}${child.stderr}`;
  const zshLine = tap.split('\n').find((line) => /^\s*(not )?ok \d+ - zsh half/.test(line)) ?? '';
  assert.match(zshLine, /# SKIP zsh cannot run here/, `zsh half line: ${zshLine || '(missing)'}`);
  assert.doesNotMatch(tap, /^\s*not ok \d+ - zsh half/m);
});
