// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// Risk floors apply only with `dispatch --area`: in a typed change run a dispatch that names no
// area (or `none`) pays for no subagent start.
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { dispatchFollowupFor, dispatchNudgeFor, handleHook, reviewDueFor, routingDenialFor, routingNudgeFor } from '../lib/flow-gate.mjs';
import { skippableIds } from '../lib/tool-use.mjs';

const ROOT = new URL('../', import.meta.url);
const CLI_FILE = fileURLToPath(new URL('bin/llm-orchestrator.mjs', ROOT));
const AREAS = Object.keys(JSON.parse(await readFile(new URL('registries/routing-matrix.json', ROOT), 'utf8')).risk_floors);
const AREA_TYPES = ['FEATURE', 'BUG_FIX', 'REFACTOR', 'CONFIG'];
// The building phase of the flows that have none called `implementation`.
const BUILD_PHASE = { INVESTIGATION: 'evidence_collection', DEPLOY: 'smoke', REVIEW: 'review', RESEARCH: 'source_collection' };
const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('LLM_ORCHESTRATOR_')));

async function session(t, { type = 'FEATURE', env = {}, harness } = {}) {
  const base = await mkdtemp(join(tmpdir(), 'risk-area-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const project = join(base, 'project');
  await mkdir(join(project, '.git'), { recursive: true });
  const hookEnv = { LLM_ORCHESTRATOR_SKIP_TOOLS: skippableIds().join(','), LLM_ORCHESTRATOR_STATE: join(base, 'state'), ...env };
  let now = Date.parse('2026-12-03T10:00:00Z');
  const send = (hook_event_name, extra) => handleHook({
    payload: { hook_event_name, session_id: 's1', cwd: project, ...(harness ? { harness } : {}), ...extra },
    project, env: hookEnv, home: '/nonexistent-home', now: (now += 1000),
  });
  const bash = (command) => send('PreToolUse', { tool_name: 'Bash', tool_input: { command } });
  const start = () => send('PreToolUse', { tool_name: 'Agent', tool_input: { subagent_type: 'llm-orchestrator:backend-fixer', prompt: 'do it' } });
  await send('UserPromptSubmit', {});
  await send('PreToolUse', { tool_name: 'Skill', tool_input: { skill: 'orchestrate-core' } });
  await bash(`llm-orchestrator run start --type ${type} --shards 1`);
  // A FEATURE's failing test comes first; its dispatch pays for its own test-engineer and leaves no credit.
  if (type === 'FEATURE') {
    await bash('llm-orchestrator dispatch --task-type FEATURE --phase tdd --role test-engineer --area none');
    await send('PreToolUse', { tool_name: 'Agent', tool_input: { subagent_type: 'llm-orchestrator:test-engineer', prompt: 'write the failing test' } });
  }
  const routed = async (flags) => {
    // A phase of the type's flow: the CLI refuses another, and the gate credits nothing for a refused dispatch.
    await bash(`llm-orchestrator dispatch --task-type ${type} --phase ${BUILD_PHASE[type] ?? 'implementation'} --role backend-fixer${flags}`);
    const output = (await start())?.hookSpecificOutput;
    return output?.permissionDecision === 'deny' ? output.permissionDecisionReason : null;
  };
  return { project, bash, start, routed };
}

for (const type of AREA_TYPES) {
  test(`risk area: in a ${type} run a dispatch without --area pays for no subagent`, async (t) => {
    const s = await session(t, { type });
    const reason = await s.routed('');
    assert.ok(reason, 'refused');
    for (const part of ['--area <area>', '--area none', ...AREAS]) assert.ok(reason.includes(part), `${part}: ${reason}`);
    assert.match(reason, /again/);
  });

  test(`risk area: in a ${type} run --area none and a named area each pay for one subagent`, async (t) => {
    const s = await session(t, { type });
    assert.equal(await s.routed(' --area none'), null);
    assert.equal(await s.routed(' --area=none'), null);
    assert.equal(await s.routed(` --area ${AREAS[0]}`), null);
    assert.ok((await s.start())?.hookSpecificOutput?.permissionDecisionReason, 'one dispatch, one start');
  });

  test(`risk area: in a ${type} run an invalid or missing area value does not pay`, async (t) => {
    const s = await session(t, { type });
    // `--area=none` is `--area none` to dispatch (and so to the gate): it pays, like the spaced form.
    for (const flags of [' --area nonsense', ' --area=nonsense', ' --area', ' --area none --area nonsense']) {
      assert.ok(await s.routed(flags), flags);
    }
  });
}

test('risk area: other run types still pay without --area', async (t) => {
  for (const type of ['INCIDENT', 'INVESTIGATION', 'DEPLOY', 'REVIEW', 'RESEARCH']) {
    const s = await session(t, { type });
    assert.equal(await s.routed(''), null, type);
  }
});

for (const verb of ['spend', 'record']) {
  test(`risk area: in an area-owing run budget ${verb} pays only with --area`, async (t) => {
    for (const type of AREA_TYPES) {
      const s = await session(t, { type });
      const paid = async (flags) => {
        await s.bash(`llm-orchestrator budget ${verb} --tier S${flags}`);
        return (await s.start())?.hookSpecificOutput;
      };
      for (const flags of ['', ' --area nonsense', ' --area=none']) {
        const reason = (await paid(flags))?.permissionDecisionReason;
        assert.ok(reason?.includes('budget spend') && reason.includes('--area none'), `${type}${flags}: ${reason}`);
      }
      for (const flags of [' --area none', ` --area ${AREAS[0]}`, ` --area ${AREAS[0].toUpperCase()}`]) {
        assert.equal((await paid(flags))?.permissionDecision, undefined, `${type}${flags}`);
      }
    }
    const other = await session(t, { type: 'RESEARCH' });
    await other.bash(`llm-orchestrator budget ${verb} --tier S`);
    assert.equal((await other.start())?.hookSpecificOutput?.permissionDecision, undefined);
  });

  test(`risk area: budget ${verb} --area none records no area`, async (t) => {
    const s = await session(t);
    const result = spawnSync(process.execPath, [CLI_FILE, 'budget', verb, '--tier', 'S', '--area', 'none', '--project', s.project], { encoding: 'utf8', env: cleanEnv() });
    assert.equal(result.status, 0, result.stderr);
    const lines = (await readFile(join(s.project, '.orchestrator-run', 'dispatches.jsonl'), 'utf8')).trim().split('\n');
    assert.equal(lines.length, 1);
    assert.equal(JSON.parse(lines[0]).area, undefined);
  });
}

test('risk area: in an area-owing type a real dispatch without --area exits 1 and records nothing', async (t) => {
  const s = await session(t);
  const env = { ...cleanEnv(), LLM_ORCHESTRATOR_STATE: join(s.project, '..', 'state') };
  const dispatch = (type, ...flags) => spawnSync(process.execPath, [CLI_FILE, 'dispatch', '--task-type', type, '--phase', 'review', '--role', 'code-reviewer',
    '--harness', 'claude', '--json', '--project', s.project, ...flags], { encoding: 'utf8', env });
  const ledger = () => readFile(join(s.project, '.orchestrator-run', 'dispatches.jsonl'), 'utf8').catch(() => '');
  for (const type of [...AREA_TYPES, 'bug_fix', 'Feature']) {
    const result = dispatch(type);
    assert.equal(result.status, 1, type);
    for (const part of [...AREAS, '--area none']) assert.ok(result.stderr.includes(part), `${type} ${part}: ${result.stderr}`);
    assert.equal(result.stdout, '');
  }
  assert.equal(await ledger(), '');
  const other = dispatch('REVIEW');
  assert.equal(other.status, 0, other.stderr);
  assert.ok(JSON.parse(other.stdout).notes.some((note) => note.startsWith('no risk floor')));
  const named = dispatch('FEATURE', '--area', 'none');
  assert.equal(named.status, 0, named.stderr);
  assert.equal((await ledger()).trim().split('\n').length, 2);
});

test('risk area: NO_ENFORCE is unchanged', async (t) => {
  const off = await session(t, { env: { LLM_ORCHESTRATOR_NO_ENFORCE: '1' } });
  await off.bash('llm-orchestrator dispatch --task-type FEATURE --phase implementation --role backend-fixer');
  const output = await off.start();
  assert.equal(output?.hookSpecificOutput?.permissionDecision, undefined);
  assert.ok(!/not routed/.test(output?.hookSpecificOutput?.additionalContext ?? ''), 'no routing reminder');
});

test('risk area: every printed dispatch command carries --area <area|none>', async (t) => {
  const messages = [routingDenialFor('x'), routingDenialFor('x', { noRun: true }), routingNudgeFor('x'), reviewDueFor('x'), reviewDueFor('x', 'FEATURE', true),
    dispatchNudgeFor('x', 2, 'FEATURE', true), dispatchFollowupFor('x', 2, 'INCIDENT')];
  const s = await session(t);
  messages.push((await s.bash(`echo a > ${s.project}/a.js`)).hookSpecificOutput.permissionDecisionReason);
  // The refusal with no run open prints no dispatch (no type, so no phase to list); every other one does.
  for (const message of messages.filter((text) => text.includes(' dispatch --'))) assert.ok(message.includes('--area <area|none>'), message);
  assert.equal(messages.filter((text) => !text.includes(' dispatch --')).length, 1, 'only the no-run refusal prints no dispatch');
  assert.match(await readFile(new URL('SKILL.md', ROOT), 'utf8'), /--area\s+<area\|none>/);
});

test('risk area: the dispatch CLI takes --area none and says when no floor was applied', async (t) => {
  const s = await session(t);
  const dispatch = (...flags) => spawnSync(process.execPath, [CLI_FILE, 'dispatch', '--task-type', 'FEATURE', '--phase', 'review', '--role', 'code-reviewer',
    '--harness', 'claude', '--dry-run', '--json', '--project', s.project, ...flags], { encoding: 'utf8', env: { ...cleanEnv(), LLM_ORCHESTRATOR_STATE: join(s.project, '..', 'state') } });
  const notes = (result) => JSON.parse(result.stdout).notes.filter((note) => note.startsWith('no risk floor'));

  const none = dispatch('--area', 'none');
  assert.equal(none.status, 0, none.stderr);
  assert.deepEqual(notes(none), []);
  const absent = dispatch();
  assert.equal(absent.status, 0, absent.stderr);
  assert.equal(notes(absent).length, 1);
  for (const area of [...AREAS, '--area none']) assert.ok(notes(absent)[0].includes(area), area);
  const bare = JSON.parse(absent.stdout).dispatch;
  assert.deepEqual(JSON.parse(none.stdout).dispatch, bare, 'none raises nothing');
  assert.deepEqual(notes(dispatch('--area', AREAS[0])), []);
  assert.equal(dispatch('--area', 'nonsense').status, 1);
});
