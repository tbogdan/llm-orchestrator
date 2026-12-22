// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
import './state-preload.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { loadTopModels } from '../lib/router.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const registry = loadTopModels();
const everyEntry = [...registry.models, ...registry.candidates, ...registry.watchlist];

test('Opus 5.6 and Sonnet 5.6 measurement notes state the AA launch-article gap as "up to 13 cents", not "slightly"', () => {
  for (const key of ['claude-opus-5-6', 'claude-sonnet-5-6']) {
    const entry = everyEntry.find((model) => model.key === key);
    assert.ok(entry, `${key} is missing from the registry`);
    assert.equal(typeof entry.measurement_note, 'string', `${key} has no measurement_note`);
    assert.ok(entry.measurement_note.includes('up to 13 cents'), `${key} measurement_note must contain "up to 13 cents": ${entry.measurement_note}`);
    assert.ok(!/slightly/i.test(entry.measurement_note), `${key} measurement_note must not contain "slightly": ${entry.measurement_note}`);
  }
});

test('lib/router.mjs names no model: no example literal and no registry key on any line', () => {
  const lines = readFileSync(`${ROOT}lib/router.mjs`, 'utf8').split('\n');
  const literals = ['kimi-k3', 'claude-opus-5', 'Fable 5.1', 'Terra', 'Sol'];
  const needles = [...new Set([...literals, ...everyEntry.map((model) => model.key)])];
  const hits = [];
  lines.forEach((line, index) => {
    for (const needle of needles) if (line.includes(needle)) hits.push(`line ${index + 1}: "${needle}"`);
  });
  assert.deepEqual(hits, [], `lib/router.mjs names models:\n${hits.join('\n')}`);
});
