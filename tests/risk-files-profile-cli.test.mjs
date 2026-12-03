// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// Around adaptive routing: the gate records the files touched in risk areas (session state only), the area they imply,
// `llm-orchestrator profile set|show`, and `strategy decide` reading the same signals as dispatch.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { handleHook } from '../lib/flow-gate.mjs';
import { writeRequest } from '../lib/request-file.mjs';
import { areaOfPath, areaOfPaths, isRiskPath } from '../lib/risk-paths.mjs';
import { recordRound, topicKey } from '../lib/signals.mjs';

const CLI = fileURLToPath(new URL('../bin/llm-orchestrator.mjs', import.meta.url));
const KEY = 'a1b2c3d4'.repeat(8);
const FIRST = 'fix the checkout total rounding in the cart';
const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('LLM_ORCHESTRATOR_') && !name.startsWith('CLAUDE')));

async function fixture(t) {
  const base = await mkdtemp(join(tmpdir(), 'risk-files-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const project = join(base, 'project');
  const state = join(base, 'state');
  await mkdir(join(project, '.git'), { recursive: true });
  await mkdir(state, { recursive: true });
  return { base, project, state };
}
const cli = (f, args, extra = {}) => spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', cwd: f.project, env: { ...cleanEnv(), HOME: f.base, LLM_ORCHESTRATOR_STATE: f.state, ...extra } });

test('risk paths imply their area, a migration wins over a refund word, documents and ordinary files imply none', () => {
  assert.equal(areaOfPath('src/auth/session.ts'), 'auth');
  assert.equal(areaOfPath('db/migrations/20261203_add_refund_table.sql'), 'schema-migration');
  assert.equal(areaOfPath('src/billing/Invoice.ts'), 'payments');
  assert.equal(areaOfPath('.env.production'), 'security');
  assert.equal(areaOfPath('docs/auth.md'), null);
  assert.equal(areaOfPath('src/ui/Button.tsx'), null);
  assert.equal(areaOfPaths(['src/auth/login.ts', 'src/payments/charge.ts']), 'payments');
  assert.equal(areaOfPaths([]), 'none');
  assert.equal(isRiskPath('infra/main.tf'), true, 'a risk path that implies no matrix area is still a risk path');
  assert.equal(areaOfPath('infra/main.tf'), null);
});

test('profile set and show: project wins over global, balanced by default, an unknown name is refused', async (t) => {
  const f = await fixture(t);
  assert.match(cli(f, ['profile', 'show']).stdout, /^profile: balanced \(default\)/);
  assert.equal(cli(f, ['profile', 'set', 'economy', '--global']).status, 0);
  assert.match(cli(f, ['profile', 'show']).stdout, /^profile: economy \(cli; global profile\)/);
  assert.equal(cli(f, ['profile', 'set', 'quality']).status, 0);
  assert.match(cli(f, ['profile', 'show']).stdout, /^profile: quality \(cli; project profile\)/);
  assert.match(cli(f, ['profile', 'show', '--global']).stdout, /^profile: economy/);
  assert.equal(JSON.parse(await readFile(join(f.state, 'profile.json'), 'utf8')).profile, 'economy');
  const bad = cli(f, ['profile', 'set', 'cheapest']);
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /economy, balanced, quality|economy\|balanced\|quality/);
});

test('strategy decide reads the same signals as dispatch: a reopened topic makes the level COMPLEX', async (t) => {
  const f = await fixture(t);
  await writeFile(join(f.state, 'signal-key'), `${KEY}\n`, { mode: 0o600 });
  await writeRequest(f.project, 's1', [FIRST]);
  const topic = topicKey({ requestText: FIRST, files: [] }, { key: KEY });
  const signals = ['implementation', 'complaint'].reduce((state, kind, index) => recordRound(state, topic, kind, { now: 1000 + index }), {});
  await mkdir(join(f.project, '.orchestrator-run', 'sessions'), { recursive: true });
  await writeFile(join(f.project, '.orchestrator-run', 'sessions', 's1.json'), JSON.stringify({ signals }));
  const run = cli(f, ['strategy', 'decide', '--task-type', 'BUG_FIX', '--phase', 'hypothesis', '--complexity', 'SIMPLE', '--complexity-reason', 'tiny', '--project', f.project, '--no-require', '--json'], { LLM_ORCHESTRATOR_SESSION: 's1' });
  assert.equal(run.status, 0, run.stderr);
  const answer = JSON.parse(run.stdout);
  assert.equal(answer.complexity.level, 'COMPLEX');
  assert.equal(answer.complexity.source, 'signals');
  assert.equal(answer.step_up, 1, 'the complaint is a new failure: the round after it steps up');
  assert.equal(answer.profile.name, 'balanced');
  assert.ok(answer.decided.some((line) => /SIMPLE/.test(line) && /reopen/i.test(line)));
});
