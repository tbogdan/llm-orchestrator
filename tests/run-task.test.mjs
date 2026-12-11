import './state-preload.mjs';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const bin = (name) => fileURLToPath(new URL(`../bin/${name}.mjs`, import.meta.url));

async function sandbox(t) {
  const base = await mkdtemp(join(tmpdir(), 'run-task-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const project = join(base, 'project');
  await mkdir(join(project, '.git'), { recursive: true });
  await mkdir(join(project, 'src'));
  const env = { ...process.env, CLAUDE_PROJECT_DIR: project, LLM_ORCHESTRATOR_STATE: join(base, 'state') };
  delete env.LLM_ORCHESTRATOR_OFF;
  const cli = (name, ...args) => execFileSync(process.execPath, [bin(name), ...args], { cwd: project, env, encoding: 'utf8' });
  const decide = () => JSON.parse(cli('strategy', 'decide', '--task-type', 'FEATURE', '--phase', 'implementation', '--json'));
  const { signature } = decide();
  const spend = (...args) => JSON.parse(cli('budget', 'spend', '--tier', 'S', '--signature', signature, ...args)).seen_before;
  return { project, cli, decide, spend, marker: join(project, '.orchestrator-run', 'run-task') };
}

const start = ['start', '--type', 'FEATURE', '--shards', '3'];

test('dispatches inside one open run are not earlier tasks of their class', async (t) => {
  const { cli, spend, marker } = await sandbox(t);
  cli('run', ...start);
  assert.ok(existsSync(marker));
  const briefs = [1, 2, 3].map(() => JSON.parse(cli('dispatch', '--task-type', 'FEATURE', '--phase', 'implementation', '--area', 'none', '--harness', 'claude', '--json')));
  for (const brief of briefs) {
    assert.equal(brief.budget.seen_before, 0);
    assert.notEqual(brief.dispatch.tier, 'F');
  }
  assert.equal(spend(), spend());
  cli('run', 'close');
  assert.equal(existsSync(marker), false);
});

test('another run, an explicit --task and no run at all count as before', async (t) => {
  const { cli, decide, spend } = await sandbox(t);
  assert.deepEqual([spend(), spend()], [0, 1], 'no marker: each record counts');
  cli('run', ...start);
  assert.deepEqual([spend(), spend()], [2, 2]);
  cli('run', 'close');
  cli('run', ...start);
  assert.equal(spend(), 3, 'the earlier run is one earlier task');
  assert.equal(spend('--task', 'named'), 4, 'an explicit --task wins over the run');
  assert.equal(decide().seen_before, 4, 'decide excludes the open run too: 2 anonymous, the first run, the named task');
});

test('an opted-out project gets no run marker', async (t) => {
  const { project, cli, marker } = await sandbox(t);
  await writeFile(join(project, '.orchestrator-off'), '');
  cli('run', ...start);
  assert.equal(existsSync(marker), false);
});
