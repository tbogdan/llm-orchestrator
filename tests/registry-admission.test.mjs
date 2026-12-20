// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// Every entry of models/top-models.json carries an `admission` of "incumbent" or "candidate" (step 5 of the 2026-12-20
// refresh lacks it). The router reads admission to decide what may be seated, so a missing or other value is a defect.
import './state-preload.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const root = new URL('../', import.meta.url);
const top = JSON.parse(readFileSync(new URL('models/top-models.json', root), 'utf8'));

const ADMISSIONS = ['incumbent', 'candidate'];
const entries = [
  ...top.models.map((entry) => ['models', entry]),
  ...(top.candidates ?? []).map((entry) => ['candidates', entry]),
];

test('models/top-models.json has entries to check', () => {
  assert.ok(entries.length > 0);
});

for (const [list, entry] of entries) {
  test(`${list}/${entry.key ?? '(no key)'} in models/top-models.json has admission "incumbent" or "candidate"`, () => {
    assert.ok(
      ADMISSIONS.includes(entry.admission),
      `admission is ${JSON.stringify(entry.admission ?? null)}, expected one of ${ADMISSIONS.join(', ')}`,
    );
  });
}
