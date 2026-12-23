// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// `uninstall --project P` works from the project's own install records, and says when nothing matches.
import './state-preload.mjs';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {access} from 'node:fs/promises';
import {join} from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';

import {sandbox} from './install-fixture.mjs';

const bin = (name) => fileURLToPath(new URL(`../bin/${name}.mjs`, import.meta.url));
const exists = (path) => access(path).then(() => true, () => false);

function cli(box, name, args) {
  const env = {PATH: process.env.PATH, HOME: box.home, XDG_STATE_HOME: box.state};
  return spawnSync(process.execPath, [bin(name), ...args], {encoding: 'utf8', env});
}

for (const harness of ['claude', 'opencode', 'claude,opencode']) {
  test(`uninstall --project with no harness removes what was installed for ${harness}`, async (t) => {
    const box = await sandbox(t);
    const installed = cli(box, 'install', ['--project', box.project, '--harness', harness, '--package-root', box.source, '--apply']);
    assert.equal(installed.status, 0, installed.stderr);
    const dry = cli(box, 'uninstall', ['--project', box.project]);
    assert.equal(dry.status, 0, dry.stderr);
    assert.ok(JSON.parse(dry.stdout).changes.length > 0, 'the dry run lists the removals');
    const removed = cli(box, 'uninstall', ['--project', box.project, '--apply']);
    assert.equal(removed.status, 0, removed.stderr);
    assert.ok(JSON.parse(removed.stdout).changes.length > 0);
    assert.equal(await exists(join(box.project, 'AGENTS.md')), false, 'AGENTS.md this package wrote is gone');
    assert.equal(await exists(join(box.project, '.agents')), false);
  });
}

test('uninstall says when nothing matches and exits 1', async (t) => {
  const box = await sandbox(t);
  for (const args of [['--project', box.project], ['--project', box.project, '--apply'], ['--global', '--apply']]) {
    const run = cli(box, 'uninstall', args);
    assert.equal(run.status, 1, `${args.join(' ')}: ${run.stdout}`);
    assert.match(run.stderr, /Nothing to uninstall/);
  }
});

test('uninstall naming a harness that was not installed removes nothing and names what was', async (t) => {
  const box = await sandbox(t);
  assert.equal(cli(box, 'install', ['--project', box.project, '--harness', 'codex,opencode', '--package-root', box.source, '--apply']).status, 0);
  for (const harness of ['claude', 'claude,kilo']) {
    const run = cli(box, 'uninstall', ['--project', box.project, '--harness', harness, '--apply']);
    assert.equal(run.status, 1, run.stdout);
    assert.match(run.stderr, /Nothing to uninstall[\s\S]*codex, opencode/);
  }
  assert.equal(await exists(join(box.project, 'AGENTS.md')), true);
});
