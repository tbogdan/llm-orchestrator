// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// S2 (tests/fixtures/no-prose-regex.json): `signal --prompt-kind confirm` is the model's word that the prompt only confirms
// the proposal before it. The gate reads that kind, never confirmation words: a bare "ok" or "yes" with no kind is new work.
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import { classifyPrompt, proposalCarried } from '../lib/flow-gate.mjs';
import { promptShape, SIGNALS_REGISTRY } from '../lib/signals.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const NOW = Date.UTC(2026, 11, 21);

test('the prompt kinds the model may give are new, followup, reopened and confirm', () => {
  const session = { signals: {} };
  const answered = classifyPrompt(session, { kind: 'confirm' }, NOW);
  assert.equal(answered.error, undefined, 'confirm is a valid kind');
  const refused = classifyPrompt(session, { kind: 'agree' }, NOW);
  assert.match(refused.error, /new\|followup\|reopened\|confirm/);
});

test('a confirm answer is recorded as the kind of the last prompt, and a real prompt clears it', () => {
  const answered = classifyPrompt({ signals: {} }, { kind: 'confirm' }, NOW);
  assert.equal(answered.session.signals.prompt_kind.kind, 'confirm');
  assert.equal(proposalCarried(answered.session), true);
  const cleared = structuredClone(answered.session);
  delete cleared.signals.prompt_kind;
  assert.equal(proposalCarried(cleared), false);
});

test('a bare "ok" or "yes" with no kind carries no proposal: it is new work', () => {
  assert.equal(proposalCarried({ signals: {} }), false);
  assert.equal(proposalCarried({}), false);
  assert.equal(proposalCarried({ signals: { prompt_kind: { kind: 'followup', at: NOW } } }), false);
});

test('promptShape reads no confirmation words: the shape of a prompt is its words, stems and named files only', () => {
  const shape = promptShape('ok');
  assert.equal(shape.confirmation, undefined);
  assert.equal(promptShape('yes, continue with group 6').confirmation, undefined);
});

test('the confirmation word lists are gone from the signals registry', () => {
  for (const key of ['confirmation_words', 'confirmation_reference_words', 'confirmation_instruction_words']) {
    assert.equal(SIGNALS_REGISTRY[key], undefined, `${key} is no longer read`);
  }
});

test('the signal CLI names the confirm kind in its usage', () => {
  const help = spawnSync(process.execPath, [join(ROOT, 'bin', 'signal.mjs'), '--help'], { encoding: 'utf8' });
  assert.equal(help.status, 0);
  assert.match(help.stdout, /--prompt-kind <new\|followup\|reopened\|confirm>/);
  assert.match(help.stdout, /confirm {4}it only confirms the proposal/);
});
