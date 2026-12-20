// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// t436: `--phase advisor` is refused (the advisor is a role, not a phase), and the refusal names the working command:
// the phase the advisor runs in, with `--role advisor`. A real phase name given with a role keeps its old text.
import './state-preload.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';

import { readDispatch } from '../lib/vocabulary.mjs';

test('t436: --phase advisor on BUG_FIX is refused and the refusal names --phase fix --role advisor', () => {
  const result = readDispatch({ task_type: 'BUG_FIX', phase: 'advisor' });
  assert.ok(result.problems.length > 0, 'refused');
  const [text] = result.problems;
  assert.match(text, /^Unknown phase advisor for task type BUG_FIX\. Valid phases: /);
  assert.ok(text.includes('`--phase fix --role advisor`'), text);
  assert.match(text, /advisor is a role, not a phase/);
});

test('t436: an unknown word that is no role gets no role hint', () => {
  const [text] = readDispatch({ task_type: 'BUG_FIX', phase: 'vibes' }).problems;
  assert.match(text, /^Unknown phase vibes for task type BUG_FIX\./);
  assert.ok(!/not a phase/.test(text), text);
});
