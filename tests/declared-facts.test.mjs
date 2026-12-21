// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// S3 (tests/fixtures/no-prose-regex.json): what a request is (its complexity and its surfaces) comes as codes the run
// declares: `run start --complexity <LEVEL> --surface <codes>`. An undeclared FEATURE reads MODERATE with no surface.
// The words of the request stay the fallback for the other run types, and the risk words stay the safety reading.
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { handleHook, parseRunArgs, runDeclarationErrors } from '../lib/flow-gate.mjs';
import { SURFACE_CODES, surfaceIdsOfCodes } from '../lib/signals.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

test('run start takes the declared complexity and surfaces as codes', () => {
  const parsed = parseRunArgs(['start', '--type', 'FEATURE', '--shards', '2', '--complexity', 'simple', '--surface', 'webkit,ios']);
  assert.equal(parsed.complexity, 'SIMPLE');
  assert.deepEqual(parsed.surfaces, ['webkit', 'ios']);
  const plain = parseRunArgs(['start', '--type', 'FEATURE', '--shards', '2']);
  assert.equal('complexity' in plain, false, 'nothing declared: no key');
  assert.equal('surfaces' in plain, false);
});

test('a declared code the registry does not list is refused, and an unknown level too', () => {
  assert.deepEqual(runDeclarationErrors(['start', '--type', 'FEATURE', '--shards', '2', '--surface', 'safari,nope']), ['--surface nope is not a surface code (safari, webkit, firefox, chrome, ios, android, windows, macos, store build)']);
  assert.deepEqual(runDeclarationErrors(['start', '--type', 'FEATURE', '--shards', '2', '--complexity', 'huge']), ['--complexity huge is not a level (SIMPLE, MODERATE, COMPLEX, CRITICAL)']);
  assert.deepEqual(runDeclarationErrors(['start', '--type', 'FEATURE', '--shards', '2', '--complexity', 'MODERATE', '--surface', 'safari']), []);
});

test('the surface codes map to the ids the words and the reviewer checks read as', () => {
  assert.ok(SURFACE_CODES.includes('webkit'));
  assert.deepEqual(surfaceIdsOfCodes(['webkit', 'safari']), { ids: ['safari'], unknown: [] });
  assert.deepEqual(surfaceIdsOfCodes(['ios']), { ids: ['\\bios\\b'], unknown: [] });
});

test('the run start CLI refuses an unknown surface code with the list, and writes nothing', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'declared-cli-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, '.git'));
  const run = spawnSync(process.execPath, [join(ROOT, 'bin', 'run.mjs'), 'start', '--type', 'FEATURE', '--shards', '2', '--surface', 'nope'], { cwd: root, encoding: 'utf8', env: { ...process.env, CLAUDE_PROJECT_DIR: root } });
  assert.equal(run.status, 1);
  assert.match(run.stderr, /--surface nope is not a surface code/);
});

// The gate, through its hook: a typed FEATURE run opened from a request.
async function session(t, prompt) {
  const root = await mkdtemp(join(tmpdir(), 'declared-gate-'));
  const home = await mkdtemp(join(tmpdir(), 'declared-home-'));
  t.after(() => Promise.all([rm(root, { recursive: true, force: true }), rm(home, { recursive: true, force: true })]));
  await mkdir(join(root, '.git'));
  await mkdir(join(root, '.orchestrator-run'));
  let now = Date.now();
  let calls = 0;
  const env = { LLM_ORCHESTRATOR_STATE: join(home, 'state') };
  const send = (hook_event_name, more = {}) => handleHook({
    payload: { hook_event_name, session_id: 's1', cwd: root, tool_use_id: `t${++calls}`, prompt_id: `p${++calls}`, ...more },
    project: root, env, home, now: (now += 1000),
  });
  const tool = (tool_name, tool_input) => send('PreToolUse', { tool_name, tool_input });
  await send('UserPromptSubmit', { prompt });
  await tool('Skill', { skill: 'orchestrate-core' });
  return {
    start: (command) => tool('Bash', { command }),
    state: async () => JSON.parse(await readFile(join(root, '.orchestrator-run', 'sessions', 's1.json'), 'utf8')),
  };
}

test('an undeclared FEATURE reads MODERATE with no surface: the words of its request name neither', async (t) => {
  const s = await session(t, 'Fix the typo in the header and check it in Safari on iOS.');
  await s.start('llm-orchestrator run start --type FEATURE --shards 2');
  const run = (await s.state()).run;
  assert.equal(run.task_type, 'FEATURE');
  assert.equal(run.inferred, 'MODERATE', 'undeclared: MODERATE, not read off the words');
  assert.equal(run.surfaces, undefined, 'undeclared: no surface from the words');
});

test('a declared FEATURE complexity is the level of the run, and declared surfaces are its surfaces', async (t) => {
  const s = await session(t, 'Fix the typo in the header and check it in Safari on iOS.');
  await s.start('llm-orchestrator run start --type FEATURE --shards 2 --complexity SIMPLE --surface webkit,ios');
  const run = (await s.state()).run;
  assert.equal(run.inferred, 'SIMPLE');
  assert.equal(run.declared_complexity, 'SIMPLE');
  assert.deepEqual(run.surfaces, ['safari', '\\bios\\b']);
});

test('the words stay the fallback for another run type: a BUG_FIX names its surface in the words', async (t) => {
  const s = await session(t, 'The login button breaks in Firefox.');
  await s.start('llm-orchestrator run start --type BUG_FIX --shards 1');
  const run = (await s.state()).run;
  assert.equal(run.task_type, 'BUG_FIX');
  assert.deepEqual(run.surfaces, ['firefox']);
});

test('the registry lists the codes; the schema carries surface_codes', async () => {
  const schema = JSON.parse(await readFile(join(ROOT, 'schemas', 'signals.schema.json'), 'utf8'));
  assert.ok(schema.properties.surface_codes, 'the schema names surface_codes');
});
