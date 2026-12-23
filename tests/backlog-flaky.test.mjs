// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// Backlog guards: a long path through the startup-file reading stays cheap, and a `=` inside a commit message changes no
// hook decision. Time is this process's CPU time, which a busy machine does not stretch the way it stretches wall time.
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { handleHook, normalizePayload } from '../lib/flow-gate.mjs';
import { requestPath } from '../lib/request-file.mjs';
import { skippableIds } from '../lib/tool-use.mjs';

const denied = (output) => (output?.hookSpecificOutput?.permissionDecision === 'deny' ? output.hookSpecificOutput.permissionDecisionReason : null);
const FIXER = 'llm-orchestrator:backend-fixer';
const REVIEWER = 'llm-orchestrator:code-reviewer';
const TOOL_SKIPS = skippableIds().filter((id) => id !== 'review' && id !== 'delegation').join(',');

// ------------------------------------------------------------------ the startup-file reading

const event = (command) => normalizePayload({ hook_event_name: 'PreToolUse', session_id: 's', cwd: '/p', tool_name: 'Bash', tool_input: { command } }, { root: '/p', home: '/nonexistent-home' });
const cpuTimed = (fn) => {
  const started = process.cpuUsage();
  const value = fn();
  const used = process.cpuUsage(started);
  return { value, ms: (used.user + used.system) / 1000 };
};

test('a child shell line with a 30000-character path is read within a CPU-time bound, a startup-file name on it still counted', () => {
  // Near misses of BASH_ENV / ENV / ZDOTDIR all along the path, each a place a startup-file search could dwell.
  for (const unit of ['/ENVx_ENV9', '_ENV', 'ENV', '/BASH_EN', 'a/']) {
    const path = `/tmp/a${unit.repeat(Math.ceil(30000 / unit.length))}x`;
    const plain = cpuTimed(() => event(`bash -c 'ls' ${path}`));
    const named = cpuTimed(() => event(`bash -c 'ls' ${path}/ENV`));
    assert.ok(plain.ms < 1000, `${plain.ms.toFixed(0)} ms of CPU for '${unit}'`);
    assert.ok(named.ms < 1000, `${named.ms.toFixed(0)} ms of CPU for '${unit}' naming ENV`);
    assert.equal(plain.value.scripted, false, `'${unit}': no startup file is named, the read-only child shell runs no script`);
    assert.equal(named.value.scripted, true, `'${unit}': a startup file is named, the child shell may run a script`);
  }
});

// ------------------------------------------------------------------ `=` in a commit message

async function rig(t) {
  const root = await mkdtemp(join(tmpdir(), 'backlog-flaky-'));
  const home = await mkdtemp(join(tmpdir(), 'backlog-flaky-home-'));
  t.after(() => Promise.all([rm(root, { recursive: true, force: true }), rm(home, { recursive: true, force: true })]));
  await mkdir(join(root, '.git'));
  await mkdir(join(root, '.orchestrator-run'));
  // Never ahead of the wall clock, always moving forward.
  let now = Date.now();
  let calls = 0;
  const env = { LLM_ORCHESTRATOR_SKIP_TOOLS: TOOL_SKIPS, LLM_ORCHESTRATOR_STATE: join(home, 'state') };
  const send = (hook_event_name, fields = {}) => {
    while (Date.now() <= now);
    now = Date.now();
    return handleHook({
      payload: { hook_event_name, session_id: 's1', cwd: root, tool_use_id: `t${++calls}`, prompt_id: `p${++calls}`, ...fields },
      // A reading no machine load cuts short: what differs between two commands is then the commands, not the load.
      project: root, env, home, now, readDeadline: 30000,
    });
  };
  const tool = (tool_name, tool_input, fields = {}) => send('PreToolUse', { tool_name, tool_input, ...fields });
  const shell = (command, fields) => tool('Bash', { command }, fields);
  const file = requestPath(root, 's1');
  const start = async (role) => {
    await shell('llm-orchestrator budget spend --tier S --area none');
    return tool('Agent', { subagent_type: `llm-orchestrator:${role}`, prompt: `Read ${file} first, then do the work.` });
  };
  return { root, home, send, tool, shell, start };
}

/** A FEATURE run whose change was reviewed and tested, then closed. */
async function closedAfterReview(t) {
  const r = await rig(t);
  await r.send('UserPromptSubmit', { prompt: 'Add a slugify(text) function to src/slug.mjs, with a test.' });
  await r.tool('Skill', { skill: 'orchestrate-core' });
  assert.equal(denied(await r.shell('llm-orchestrator run start --type FEATURE --shards 3')), null);
  await r.shell('llm-orchestrator dispatch --task-type FEATURE --phase tdd --role llm-orchestrator:test-engineer --area none');
  await r.start('test-engineer');
  await r.start('backend-fixer');
  const fix = { agent_id: 'fix1', agent_type: FIXER };
  await r.send('SubagentStart', fix);
  await r.tool('Edit', { file_path: join(r.root, 'src/slug.mjs'), old_string: 'a', new_string: 'b' }, fix);
  await r.shell('llm-orchestrator dispatch --task-type FEATURE --phase review --role llm-orchestrator:code-reviewer --area none');
  await r.start('code-reviewer');
  const rev = { agent_id: 'rev1', agent_type: REVIEWER };
  await r.send('SubagentStart', rev);
  await r.shell('npm test', rev);
  assert.equal(denied(await r.shell('llm-orchestrator run close')), null, 'the reviewed run closes');
  return r;
}

/** Every decision the gate gives around one command: before it, after it, at the turn end, and for the push after it. */
async function decisions(r, command) {
  const outputs = {
    before: await r.shell(command, { tool_use_id: 'commit1' }),
    after: await r.send('PostToolUse', { tool_name: 'Bash', tool_input: { command }, tool_use_id: 'commit1', tool_response: { stdout: '', stderr: '', interrupted: false } }),
    stop: await r.send('Stop', { last_assistant_message: 'Committed.' }),
    push: await r.shell('git push origin main'),
  };
  // The two sides run in their own folders: the folder names are the only difference allowed.
  const text = JSON.stringify(outputs, (_, value) => value ?? null);
  return JSON.parse(text.replaceAll(r.root, '<root>').replaceAll(r.home, '<home>'));
}

const WITH_EQUALS = 'git commit -m "fix X=y"';
const PLAIN = 'git commit -m "fix"';

for (const [when, setup] of [
  ['with no run open and no prompt seen', rig],
  ['with no run open, after a prompt', async (t) => {
    const r = await rig(t);
    await r.send('UserPromptSubmit', { prompt: 'commit the change' });
    return r;
  }],
  ['after a reviewed run closed', closedAfterReview],
]) {
  test(`a commit message holding \`=\` gets the same hook decisions as one without it, ${when}`, async (t) => {
    const withEquals = await decisions(await setup(t), WITH_EQUALS);
    const plain = await decisions(await setup(t), PLAIN);
    assert.deepEqual(withEquals, plain);
  });
}
