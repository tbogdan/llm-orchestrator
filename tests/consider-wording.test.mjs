// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// What a chosen strategy card skips. A card (`strategy consider --card`) replaces only the learning step's advisor consult.
// An advisor that a review streak owes (two consecutive BLOCKs) still starts, so the texts must not say the advisor is
// skipped without that clause.
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { denialFor } from '../lib/flow-gate.mjs';
import { fixture } from './dispatch-fixture.mjs';

const CLI = fileURLToPath(new URL('../bin/llm-orchestrator.mjs', import.meta.url));
const ROLE = (name) => `llm-orchestrator:${name}`;
const CRITICAL_PLAN = ['--task-type', 'FEATURE', '--phase', 'plan', '--role', ROLE('orchestrator'), '--area', 'none', '--complexity', 'CRITICAL'];
const CARD = `## When
- Two consecutive reviews BLOCK on the same predicate, each on the previous round's fix.

## Steps
1. When two BLOCKs cite the same predicate, stop the fix round and write the invariant in one sentence.
2. When briefing the next reviewer, paste the BLOCK criteria.

## Traps
- Adding an arm for each reviewed case.

## Verify
- The suite stays green.
`;
// The wording a card choice must carry: the learning step's consult, and the review streak's advisor that still starts.
const SKIPS = /learning step's advisor consult/;
const STREAK = /review streak's advisor still starts/;
const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('LLM_ORCHESTRATOR_') && !name.startsWith('CLAUDE') && name !== 'XDG_STATE_HOME'));

/** A temp project with an open FEATURE run and one stored card for the FEATURE plan phase. */
async function openedWithCard(t) {
  const f = await fixture(t);
  f.cli = (args, input) => spawnSync(process.execPath, [CLI, ...args, '--project', f.project], { encoding: 'utf8', cwd: f.project, input, env: { ...cleanEnv(), HOME: f.base, LLM_ORCHESTRATOR_STATE: f.state, LLM_ORCHESTRATOR_SESSION: 's1' } });
  const started = f.run('llm-orchestrator.mjs', ['run', 'start', '--type', 'FEATURE', '--shards', '2']);
  assert.equal(started.status, 0, `setup: run start: ${started.stderr}`);
  const added = f.cli(['strategy', 'add', '--task-type', 'FEATURE', '--phase', 'plan', '--area', 'none', '--tags', 'gate,review', '--title', 'Stop a repeated review-block loop', '--file', '-'], CARD);
  assert.equal(added.status, 0, `setup: strategy add: ${added.stderr}`);
  return { f, id: JSON.parse(added.stdout).id };
}

test('W1: strategy consider --card says the learning step\'s advisor consult is skipped, and that a review streak\'s advisor still starts', async (t) => {
  const { f, id } = await openedWithCard(t);
  const run = f.cli(['strategy', 'consider', '--task-type', 'FEATURE', '--phase', 'plan', '--card', id, '--memory-checked']);
  assert.equal(run.status, 0, run.stderr);
  const line = run.stdout.split('\n').find((text) => text.startsWith('consider: use card'));
  assert.ok(line, `no consider line:\n${run.stdout}`);
  assert.match(line, SKIPS, `the line names the learning step's consult: ${line}`);
  assert.match(line, STREAK, `the line keeps the review-streak advisor: ${line}`);
});

test('W2: a dispatch whose learning is answered by a chosen card names the learning step\'s consult and the streak advisor that still starts', async (t) => {
  const { f, id } = await openedWithCard(t);
  const considered = f.cli(['strategy', 'consider', '--task-type', 'FEATURE', '--phase', 'plan', '--card', id, '--memory-checked']);
  assert.equal(considered.status, 0, considered.stderr);
  const run = f.dispatch(CRITICAL_PLAN, { json: true });
  assert.equal(run.status, 0, run.stderr);
  const brief = JSON.parse(run.stdout);
  assert.equal(brief.learning.action, 'inject', `the chosen card is injected: ${JSON.stringify(brief.learning)}`);
  assert.match(brief.learning.reason ?? '', SKIPS, brief.learning.reason);
  assert.match(brief.learning.reason ?? '', STREAK, brief.learning.reason);
});

test('W3: the advice to record a card names the learning step\'s advisor consult and the streak advisor that still starts', async (t) => {
  const { f } = await openedWithCard(t);
  const run = f.dispatch(CRITICAL_PLAN);
  assert.equal(run.status, 0, run.stderr);
  const line = run.stdout.split('\n').find((text) => /strategy consider/.test(text) && /--card <id>/.test(text));
  assert.ok(line, `no card advice:\n${run.stdout}`);
  assert.match(line, SKIPS, line);
  assert.match(line, STREAK, line);
});

// The texts that tell the agent or the reader what `--card` does, each read around the place it says it.
test('W4: the refusal, the help and the documents say what a card skips and what it does not', async (t) => {
  const { f } = await openedWithCard(t);
  const read = (file) => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8').replace(/\s+/g, ' ');
  const help = f.cli(['strategy', '--help']);
  const texts = {
    'strategy --help': [`${help.stdout}${help.stderr}`.replace(/\s+/g, ' '), 'found: --card ID'],
    'the consider_first refusal': [denialFor('llm-orchestrator', 'consider_first', { type: 'FEATURE', phase: 'plan' }), 'To use card X'],
    'policies/dispatch.md': [read('policies/dispatch.md'), '(use card X:'],
    'docs/REFERENCE.md, the section': [read('docs/REFERENCE.md'), '--card <id> --memory-checked`; a dispatch of'],
    'docs/REFERENCE.md, the command table': [read('docs/REFERENCE.md'), '`--card <id>` (use that card'],
    'protocol.md': [read('protocol.md'), '`--card <id>`'],
  };
  for (const [where, [text, from]] of Object.entries(texts)) {
    const at = text.indexOf(from);
    assert.notEqual(at, -1, `${where}: no \`${from}\``);
    const part = text.slice(at, at + 420);
    assert.match(part, SKIPS, `${where}: ${part}`);
    assert.match(part, STREAK, `${where}: ${part}`);
  }
});
