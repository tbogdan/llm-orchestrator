// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
/**
 * The decision-note tool (`reasoning.checkpoints`) through the real `handleHook`: a COMPLEX run is reminded of it once, at
 * eight work calls, never held for it, and closes without it. Every other run, and a headless one, hears nothing of it.
 */
import './state-preload.mjs';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';

import { headlessNoteFor } from '../lib/flow-gate.mjs';
import { skippableIds } from '../lib/tool-use.mjs';
import { context, denied, gateBench } from './fixtures/gate-bench.mjs';

const RULE = 'reasoning.checkpoints';
const NAMES_TOOL = /sequential.?thinking|reasoning\.checkpoints/i;

/** An investigation of `calls` work calls: the calls the tool is named at, the refusals, the close, and the closed run's row. */
async function investigation(t, { complexity, headless = false, calls = 20 }) {
  const b = await gateBench(t);
  b.env.LLM_ORCHESTRATOR_SKIP_TOOLS = skippableIds().filter((id) => id !== RULE && !NAMES_TOOL.test(id)).join(',');
  const extra = headless ? { headless: true } : {};
  const first = context(await b.prompt('look into how the cart totals are computed', extra));
  await b.tool('Skill', { skill: 'orchestrate-core' }, extra);
  assert.equal(denied(await b.shell(`llm-orchestrator run start --type INVESTIGATION --shards 1 --complexity ${complexity}`, extra)), null, 'the run opens');
  const reminded = [];
  const refused = [];
  for (let call = 1; call <= calls; call += 1) {
    const output = await b.shell(`make step-${call}`, extra);
    if (NAMES_TOOL.test(context(output))) reminded.push(call);
    if (denied(output)) refused.push(denied(output));
  }
  const noted = JSON.parse(await readFile(b.sessionFile, 'utf8')).run.tool_use?.nudged?.filter((id) => id === RULE) ?? [];
  const close = await b.shell('llm-orchestrator run close', extra);
  const session = JSON.parse(await readFile(b.sessionFile, 'utf8'));
  const row = JSON.parse((await readFile(join(b.ledger, 'history.jsonl'), 'utf8')).trim().split('\n').at(-1));
  return { first, reminded, noted, refused, close: [denied(close), NAMES_TOOL.test(context(close))], open: Boolean(session.run), without: row.closed_without ?? [] };
}

for (const [name, options, reminded] of [
  ['a COMPLEX run gets one reminder at eight work calls', { complexity: 'COMPLEX' }, [8]],
  ['a MODERATE run gets none', { complexity: 'MODERATE' }, []],
  ['a headless COMPLEX run gets none', { complexity: 'COMPLEX', headless: true }, []],
]) {
  test(`gate: ${name}, is never held for the tool and closes without it`, async (t) => {
    const { first, ...seen } = await investigation(t, options);
    assert.deepEqual(seen, { reminded, noted: reminded.length > 0 ? [RULE] : [], refused: [], close: [null, false], open: false, without: [] });
    if (options.headless) assert.match(first, /This session is headless/);
  });
}

test('the headless note asks for `degraded` only for tools that a missing one degrades: never for the decision-note tool', () => {
  for (const id of ['sequential-thinking', 'sequentialthinking', RULE]) {
    const alone = headlessNoteFor('cli', [{ id }]);
    assert.doesNotMatch(alone, /degraded|tools skip|Missing now/, id);
    assert.doesNotMatch(alone, NAMES_TOOL, id);
    assert.match(alone, /This session is headless: nobody answers a question here\. Do not ask about a missing tool/, id);
    assert.match(alone, /continue without it\. Mandatory-tool reminders/, id);
    const both = headlessNoteFor('cli', [{ id }, { id: 'serena' }]);
    assert.match(both, /carry `degraded: <tool>`/);
    assert.match(both, /Missing now: serena\./);
    assert.doesNotMatch(both, NAMES_TOOL, id);
  }
  assert.match(headlessNoteFor('cli', []), /carry `degraded: <tool>`/, 'an unread or empty list keeps the general instruction');
});
