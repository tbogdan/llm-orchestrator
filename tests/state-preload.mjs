// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// Imported first by every test file (and preloaded by `npm test`): the hooks a test drives with the default environment
// keep their state (session seals, signal key) in a throwaway root, never in the developer's own, however the suite is
// started. `XDG_STATE_HOME` rather than `HOME` (tests read the real one) or `LLM_ORCHESTRATOR_STATE` (it would win over
// the temporary home a test passes with a copy of this environment).
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';

const temporary = (path) => Boolean(path) && resolve(path).startsWith(join(resolve(tmpdir()), sep));
const within = (path, base) => resolve(path) === base || resolve(path).startsWith(base + sep);

// A variable of the developer's that points elsewhere would win over the root set here.
if (!temporary(process.env.LLM_ORCHESTRATOR_STATE)) delete process.env.LLM_ORCHESTRATOR_STATE;

// The Codex session the suite may run in is not the session a test drives.
for (const name of ['CODEX_SESSION_ID', 'CODEX_THREAD_ID']) delete process.env[name];

// `XDG_STATE_HOME` beats the temporary home a test passes, so processes sharing one root would see each other's state:
// each process makes its own, under the base the first one made. A temporary root a test sets on purpose is kept.
const inherited = process.env.XDG_STATE_HOME;
const base = temporary(process.env.SUITE_STATE_BASE) ? resolve(process.env.SUITE_STATE_BASE) : null;
if (!temporary(inherited) || (base && within(inherited, base))) {
  if (base) mkdirSync(base, { recursive: true });
  const root = mkdtempSync(join(base ?? tmpdir(), 'suite-state-'));
  process.env.SUITE_STATE_BASE = base ?? root;
  process.env.XDG_STATE_HOME = root;
  const remove = () => rmSync(root, { recursive: true, force: true });
  process.on('exit', remove);
  // `exit` does not run for a signal: remove the root, then die of it unless someone else is handling it.
  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.once(signal, () => {
      remove();
      if (process.listenerCount(signal) === 0) process.kill(process.pid, signal);
    });
  }
}
