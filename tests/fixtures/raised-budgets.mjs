// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// Preload for a bin/gate.mjs child in a test that measures no timing: `node --import <this file> bin/gate.mjs`.
// It loads lib/flow-gate.mjs with its fixed time budgets raised, so a loaded machine cannot turn a decision into the
// gate's out-of-time answer. Only this test-side hook does it: the gate itself has no setting for them.
import { register } from 'node:module';
import { isMainThread } from 'node:worker_threads';

// [the declaration as flow-gate.mjs writes it, the value the child gets]; the test asserts each pattern still matches.
export const RAISED = [
  [/^(export const READ_DEADLINE_MS = )[\d_]+;/m, 10_000],
  [/^(export const SNAPSHOT_BY_MS = )[\d_]+;/m, 12_000],
  [/^(const LOCK_WAIT_MS = )[\d_]+;/m, 15_000],
];

// Registered only in the gate's own process: a test importing RAISED changes nothing in its own.
if (isMainThread && process.argv[1]?.endsWith('gate.mjs')) register(import.meta.url);

export async function load(url, context, nextLoad) {
  const loaded = await nextLoad(url, context);
  if (!url.endsWith('/lib/flow-gate.mjs')) return loaded;
  return { ...loaded, source: RAISED.reduce((source, [pattern, value]) => source.replace(pattern, `$1${value};`), String(loaded.source)) };
}
