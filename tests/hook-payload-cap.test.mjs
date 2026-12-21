// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// bin/gate.mjs does not parse a hook payload past MAX_HOOK_PAYLOAD_BYTES. A PreToolUse payload past the cap is not examined,
// so it must be refused (fail closed) with a message that names the size limit. A payload exactly at the cap is parsed and
// examined as any other: it gets the same decision as the same call at a small size, with no size refusal.
// Each run is a real spawn of bin/gate.mjs on stdin, in a temporary git project of its own with its own state root: the
// gate keeps its reminders in the project and in the state root, so two spawns that share either do not answer alike.
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { MAX_HOOK_PAYLOAD_BYTES, MAX_HOOK_PAYLOAD_BYTES_TEXT } from '../lib/review-tokens.mjs';

const GATE = join(dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'gate.mjs');
const SPAWN_TIMEOUT_MS = 60_000;

/** A PreToolUse Edit payload for `project` whose tool_input carries `padding`, so its serialized size is the one chosen. */
const editPayload = (project, padding = '') => JSON.stringify({
  hook_event_name: 'PreToolUse',
  session_id: 'hook-payload-cap',
  cwd: project,
  tool_name: 'Edit',
  tool_use_id: 'hook-payload-cap-1',
  tool_input: { file_path: join(project, 'src', 'a.mjs'), old_string: '1', new_string: '2', padding },
});

/** The payload for `project` of exactly `bytes` UTF-8 bytes (ASCII padding, one byte per character). */
function payloadOfSize(project, bytes) {
  const base = Buffer.byteLength(editPayload(project));
  const text = editPayload(project, 'x'.repeat(bytes - base));
  if (Buffer.byteLength(text) !== bytes) throw new Error(`setup: cannot size a payload to ${bytes} bytes`);
  return text;
}

/** A fresh temporary git project (the one a run of the gate is about), with its own state root. */
async function freshProject(base, name) {
  const root = join(base, name);
  const project = join(root, 'project');
  const home = join(root, 'home');
  await mkdir(join(project, 'src'), { recursive: true });
  await mkdir(home, { recursive: true });
  await writeFile(join(project, 'src', 'a.mjs'), 'export const a = 1;\n');
  spawnSync('git', ['init', '-q', '-b', 'main'], { cwd: project });
  return { project, home };
}

/** One spawn of the gate on `input`, in `where` (a fresh project and state root). */
function gate({ project, home }, input) {
  return spawnSync(process.execPath, [GATE], {
    input,
    encoding: 'utf8',
    cwd: project,
    timeout: SPAWN_TIMEOUT_MS,
    env: { PATH: process.env.PATH, HOME: home, LLM_ORCHESTRATOR_STATE: join(home, 'state'), CLAUDE_PROJECT_DIR: project },
  });
}

/** The decision and reason the gate printed; an empty stdout is a null decision (fail open). */
function answer(result) {
  const parsed = result.stdout.trim() ? JSON.parse(result.stdout) : null;
  return { decision: parsed?.hookSpecificOutput?.permissionDecision ?? null, reason: String(parsed?.hookSpecificOutput?.permissionDecisionReason ?? '') };
}

async function tempBase(t) {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'hook-payload-cap-')));
  t.after(() => rm(base, { recursive: true, force: true }));
  return base;
}

test('a PreToolUse payload one byte past the cap is denied, and the denial names the size limit', async (t) => {
  const base = await tempBase(t);
  const where = await freshProject(base, 'over');
  const result = gate(where, payloadOfSize(where.project, MAX_HOOK_PAYLOAD_BYTES + 1));
  assert.equal(result.status, 0, result.stderr);
  const { decision, reason } = answer(result);
  assert.equal(decision, 'deny', `expected a deny, got stdout: ${result.stdout.slice(0, 200)}`);
  assert.ok(reason.includes(MAX_HOOK_PAYLOAD_BYTES_TEXT), `the reason does not name the limit ${MAX_HOOK_PAYLOAD_BYTES_TEXT}: ${reason.slice(0, 200)}`);
});

test('a PreToolUse payload exactly at the cap is examined: no size refusal, the same decision as a small payload', async (t) => {
  const base = await tempBase(t);
  const small = await freshProject(base, 'small');
  const smallAnswer = answer(gate(small, editPayload(small.project)));
  const at = await freshProject(base, 'at-cap');
  const atCap = answer(gate(at, payloadOfSize(at.project, MAX_HOOK_PAYLOAD_BYTES)));
  assert.equal(atCap.decision, smallAnswer.decision, `small: ${smallAnswer.decision}, at the cap: ${atCap.decision}`);
  assert.ok(!atCap.reason.includes(MAX_HOOK_PAYLOAD_BYTES_TEXT), 'a payload at the cap is refused for its size');
});
