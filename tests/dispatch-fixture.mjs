// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// Shared setup for the tests that run the real `dispatch` and `strategy` commands in a temp project: a project with
// its own state root and home, an optional request file, and an optional session state that records what the gate saw
// of the topic (a review, a fix round) the way the gate itself writes it. Not a test file.
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { writeRequest } from '../lib/request-file.mjs';
import { recordRound, topicKey } from '../lib/signals.mjs';

export const bin = (name) => fileURLToPath(new URL(`../bin/${name}`, import.meta.url));
export const KEY = 'a1b2c3d4'.repeat(8);

const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('LLM_ORCHESTRATOR_') && !name.startsWith('CLAUDE')));

/**
 * A project with a `.git`, a state root and a home of its own. `request` is written as the session's request file
 * (null: none). `rounds` are the kinds the gate recorded for that topic, in order (`implementation`, `review`,
 * `complaint`); with none, there is no session state at all.
 */
export async function fixture(t, { request = null, rounds = [], session = 's1' } = {}) {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'group6-')));
  t.after(() => rm(base, { recursive: true, force: true }));
  const project = join(base, 'project');
  const state = join(base, 'state');
  await mkdir(join(project, '.git'), { recursive: true });
  await mkdir(state, { recursive: true });
  const f = { base, project, state, session };
  /** Writes the session state of the gate: the install secret, the request, and one round per kind. */
  f.record = async (kinds, text = request) => {
    await writeFile(join(state, 'signal-key'), `${KEY}\n`, { mode: 0o600 });
    await writeRequest(project, session, [text]);
    const topic = topicKey({ requestText: text, files: [] }, { key: KEY });
    const signals = kinds.reduce((current, kind, index) => recordRound(current, topic, kind, { now: 1000 + index }), {});
    await mkdir(join(project, '.orchestrator-run', 'sessions'), { recursive: true });
    await writeFile(join(project, '.orchestrator-run', 'sessions', `${session}.json`), JSON.stringify({ signals }));
  };
  if (request !== null && rounds.length === 0) await writeRequest(project, session, [request]);
  if (rounds.length > 0) await f.record(rounds);
  /** `dispatch --dry-run` (the brief, as text, or as JSON with `json: true`). */
  f.dispatch = (args, { json = false, env = {} } = {}) => spawnSync(process.execPath, [bin('dispatch.mjs'), ...args, '--harness', 'claude', '--dry-run', '--project', project, ...(json ? ['--json'] : [])],
    { encoding: 'utf8', cwd: project, env: { ...cleanEnv(), HOME: base, LLM_ORCHESTRATOR_STATE: state, LLM_ORCHESTRATOR_SESSION: session, ...env } });
  /** Any other command of the CLI, in this session. */
  f.run = (script, args, env = {}) => spawnSync(process.execPath, [bin(script), ...args], { encoding: 'utf8', cwd: project, env: { ...cleanEnv(), HOME: base, LLM_ORCHESTRATOR_STATE: state, LLM_ORCHESTRATOR_SESSION: session, ...env } });
  return f;
}

/** The lines of a brief that match every pattern. */
export const linesWith = (text, ...patterns) => String(text).split('\n').filter((line) => patterns.every((pattern) => pattern.test(line)));
