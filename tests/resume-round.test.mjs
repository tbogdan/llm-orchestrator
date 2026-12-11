// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// Resuming a subagent with `SendMessage` is a round. A resumed implementer starts no new Agent call, so the fix-round
// rules (the debugging skill, the decision phase, the advisor) never saw it; they must apply to the resume too. A resumed
// reviewer is no review: a new one must start. Everything goes through `handleHook`, with the payloads Claude Code sends.
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { handleHook } from '../lib/flow-gate.mjs';
import { requestPath } from '../lib/request-file.mjs';

const denied = (output) => (output?.hookSpecificOutput?.permissionDecision === 'deny' ? output.hookSpecificOutput.permissionDecisionReason : null);
const said = (output) => output?.hookSpecificOutput?.additionalContext ?? '';

/** A request that reads MODERATE: two interfaces, a few kilobytes. A SIMPLE one owes no failing test first. */
const MODERATE = (() => {
  const parts = ['Implement the following interfaces.'];
  for (let index = 0; index < 2; index += 1) parts.push(`### Interface ${index}\n\`\`\`python\ndef handler_${index}(value, strict=False):\n    ...\n\`\`\`\nIt raises ValueError when the value is invalid.`);
  let text = parts.join('\n\n');
  while (Buffer.byteLength(text) < 3000) text += '\nThe behaviour is described in prose here, with the surrounding context of the product.';
  return text;
})();

/**
 * A FEATURE run in which the failing test ran, an implementer (`fix1`, backend-fixer) started and changed a project file,
 * and a reviewer (`rev1`) then started: the work is delivered, and the next implementer round changes it.
 */
async function delivered({ name = null } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'resume-round-'));
  const home = await mkdtemp(join(tmpdir(), 'resume-round-home-'));
  await mkdir(join(root, '.git'));
  await mkdir(join(root, '.orchestrator-run'));
  let now = Date.now();
  let calls = 0;
  const send = (hook_event_name, extra = {}) => handleHook({ payload: { hook_event_name, session_id: 's1', cwd: root, tool_use_id: `t${++calls}`, prompt_id: `p${++calls}`, ...extra }, project: root, env: {}, home, now: (now += 1000) });
  const tool = (tool_name, tool_input, extra = {}) => send('PreToolUse', { tool_name, tool_input, ...extra });
  const shell = (command) => tool('Bash', { command });
  const file = requestPath(root, 's1');
  const start = async (role, extra = {}) => {
    await shell('llm-orchestrator budget spend --tier S --area none');
    return tool('Agent', { subagent_type: `llm-orchestrator:${role}`, prompt: `Read ${file} first, then do the work.`, ...extra });
  };
  const state = async () => JSON.parse(await readFile(join(root, '.orchestrator-run', 'sessions', 's1.json'), 'utf8'));
  await send('UserPromptSubmit', { prompt: MODERATE });
  await tool('Skill', { skill: 'orchestrate-core' });
  await shell('llm-orchestrator run start --type FEATURE --shards 3');
  await shell('llm-orchestrator dispatch --task-type FEATURE --phase tdd --role llm-orchestrator:test-engineer --area none');
  assert.equal(denied(await start('test-engineer')), null, 'the test-engineer starts');
  assert.equal(denied(await start('backend-fixer', name ? { name } : {})), null, 'the implementer starts');
  await send('SubagentStart', { agent_id: 'fix1', agent_type: 'llm-orchestrator:backend-fixer' });
  await tool('Edit', { file_path: join(root, 'src/a.js'), old_string: 'a', new_string: 'b' }, { agent_id: 'fix1', agent_type: 'llm-orchestrator:backend-fixer' });
  await shell('llm-orchestrator dispatch --task-type FEATURE --phase review --role llm-orchestrator:code-reviewer --area none');
  assert.equal(denied(await start('code-reviewer')), null, 'the reviewer starts');
  await send('SubagentStart', { agent_id: 'rev1', agent_type: 'llm-orchestrator:code-reviewer' });
  // The decision phase of a FEATURE (the plan) was dispatched after the first round: only the debugging skill is left owed.
  await shell('llm-orchestrator dispatch --task-type FEATURE --phase plan --role llm-orchestrator:orchestrator --area none');
  // The dispatch alone is a command: the fix-loop breaker waits for a plan subagent that started after it.
  assert.equal(denied(await start('orchestrator')), null, 'the plan subagent starts');
  await send('SubagentStart', { agent_id: 'plan1', agent_type: 'llm-orchestrator:orchestrator' });
  return { root, send, tool, shell, state, start, resume: (to) => tool('SendMessage', { to, message: 'one more case fails: fix it', summary: 'fix the failing case' }) };
}

test('B1: a SendMessage to the implementer after a review is a fix round: refused until systematic-debugging is loaded, allowed then, and counted', async () => {
  const b = await delivered();
  const before = (await b.state()).run.implementer_starts;
  assert.equal(before, 1);
  const held = await b.resume('fix1');
  assert.match(denied(held) ?? '', /systematic-debugging/, `the resume must be refused for the skill: ${JSON.stringify(held)}`);
  assert.equal((await b.state()).run.implementer_starts, before, 'a refused call is no round');
  await b.tool('Skill', { skill: 'superpowers:systematic-debugging' });
  const released = await b.resume('fix1');
  assert.equal(denied(released), null, 'with the skill loaded the resume goes ahead');
  assert.equal((await b.state()).run.implementer_starts, before + 1, 'the resumed implementer is a round');
});

test('B2: a SendMessage to a reviewer is allowed, and says a resumed reviewer does not count and a new one must start', async () => {
  const b = await delivered();
  const before = await b.state();
  const output = await b.resume('rev1');
  assert.equal(denied(output), null);
  assert.match(said(output), /resum/i);
  assert.match(said(output), /not count/i);
  assert.match(said(output), /new reviewer/i);
  assert.equal((await b.state()).run.implementer_starts, before.run.implementer_starts, 'a reviewer is no implementer round');
});

test('B3: a SendMessage to an id that is no known subagent is allowed and changes no state', async () => {
  const b = await delivered();
  const { run: before } = await b.state();
  const output = await b.resume('someone-else');
  assert.equal(denied(output), null);
  assert.doesNotMatch(said(output), /new reviewer/i);
  const { run: after } = await b.state();
  for (const key of ['implementer_starts', 'implemented', 'subagent_ids', 'reviewer_ids', 'subagents_started', 'role_dispatches']) {
    assert.deepEqual(after[key], before[key], key);
  }
});

// ------------------------------------------------------------------ review round 1, items 3, 4, 6
test('R3: an implementer started with name "fixer" and resumed by that name after a review meets the fix-loop breaker, with or without a " [ref]" suffix', async () => {
  for (const to of ['fixer', 'fixer [abc]']) {
    const b = await delivered({ name: 'fixer' });
    const output = await b.resume(to);
    assert.match(denied(output) ?? '', /fix-loop breaker/, `SendMessage to "${to}": ${JSON.stringify(output)}`);
  }
});

test('R3: the id with a " [ref]" suffix is the same implementer', async () => {
  const b = await delivered();
  assert.match(denied(await b.resume('fix1 [abc]')) ?? '', /fix-loop breaker/);
});

test('R4: a second resume with no review or complaint since the last one is mid-work: allowed and not counted', async () => {
  const b = await delivered();
  await b.tool('Skill', { skill: 'superpowers:systematic-debugging' });
  assert.equal(denied(await b.resume('fix1')), null);
  await b.send('SubagentStart', { agent_id: 'fix1', agent_type: 'llm-orchestrator:backend-fixer' });
  const { run: before } = await b.state();
  assert.equal(denied(await b.resume('fix1')), null, 'a mid-work message is allowed');
  assert.equal(denied(await b.resume('fix1')), null, 'and another');
  const { run: after } = await b.state();
  assert.equal(after.implementer_starts, before.implementer_starts, 'no round counted');
  assert.equal(after.rounds, before.rounds, 'no round counted');
});

test('R4: a resume before any review is mid-work too: allowed without the skill and not counted', async () => {
  const root = await mkdtemp(join(tmpdir(), 'r4-'));
  const home = await mkdtemp(join(tmpdir(), 'r4-home-'));
  await mkdir(join(root, '.git'));
  await mkdir(join(root, '.orchestrator-run'));
  let now = Date.now();
  let calls = 0;
  const send = (hook_event_name, extra = {}) => handleHook({ payload: { hook_event_name, session_id: 's1', cwd: root, tool_use_id: `t${++calls}`, ...extra }, project: root, env: {}, home, now: (now += 1000) });
  const tool = (tool_name, tool_input, extra = {}) => send('PreToolUse', { tool_name, tool_input, ...extra });
  const shell = (command) => tool('Bash', { command });
  await send('UserPromptSubmit', { prompt: MODERATE });
  await tool('Skill', { skill: 'orchestrate-core' });
  await shell('llm-orchestrator run start --type FEATURE --shards 3');
  await shell('llm-orchestrator dispatch --task-type FEATURE --phase tdd --role llm-orchestrator:test-engineer --area none');
  await shell('llm-orchestrator budget spend --tier S --area none');
  await tool('Agent', { subagent_type: 'llm-orchestrator:test-engineer', prompt: `Read ${requestPath(root, 's1')} first.` });
  await shell('llm-orchestrator budget spend --tier S --area none');
  assert.equal(denied(await tool('Agent', { subagent_type: 'llm-orchestrator:backend-fixer', prompt: `Read ${requestPath(root, 's1')} first.` })), null);
  await send('SubagentStart', { agent_id: 'fix1', agent_type: 'llm-orchestrator:backend-fixer' });
  const state = async () => JSON.parse(await readFile(join(root, '.orchestrator-run', 'sessions', 's1.json'), 'utf8'));
  const { run: before } = await state();
  assert.equal(denied(await tool('SendMessage', { to: 'fix1', message: 'also cover the empty case' })), null);
  const { run: after } = await state();
  assert.deepEqual([after.implementer_starts, after.rounds], [before.implementer_starts, before.rounds]);
});

test('R6: a resumed reviewer\'s re-fired SubagentStart after a change is no review: the run stays unreviewed', async () => {
  const b = await delivered();
  await b.tool('Skill', { skill: 'superpowers:systematic-debugging' });
  assert.equal(denied(await b.resume('fix1')), null);
  await b.send('SubagentStart', { agent_id: 'fix1', agent_type: 'llm-orchestrator:backend-fixer' });
  await b.tool('Edit', { file_path: join(b.root, 'src/a.js'), old_string: 'b', new_string: 'c' }, { agent_id: 'fix1', agent_type: 'llm-orchestrator:backend-fixer' });
  assert.notEqual((await b.state()).run.reviewed, true, 'the change took the review back');
  assert.match(said(await b.resume('rev1')), /not count/i);
  // Its first start has left the gate's window of seen events (64 keys), so the re-fired start is not dropped as a duplicate.
  for (let index = 0; index < 70; index += 1) await b.tool('Read', { file_path: join(b.root, 'src/a.js') });
  const before = await b.state();
  await b.send('SubagentStart', { agent_id: 'rev1', agent_type: 'llm-orchestrator:code-reviewer' });
  const after = await b.state();
  assert.notEqual(after.run.reviewed, true, 'a resumed reviewer does not review the change');
  assert.deepEqual(after.signals?.topics, before.signals?.topics, 'and records no review round');
});

// ------------------------------------------------------------------ re-review, item 2
// Every alias of an implementer (its id, the name it was started with, its type) is the same agent: one mark.
test('RR2: a resume by id, then by name, with no review between, counts once', async () => {
  const b = await delivered({ name: 'fixer' });
  await b.tool('Skill', { skill: 'superpowers:systematic-debugging' });
  const start = (await b.state()).run.implementer_starts;
  assert.equal(denied(await b.resume('fix1')), null, 'the resume by id goes ahead');
  assert.equal((await b.state()).run.implementer_starts, start + 1, 'the resume by id is a round');
  for (const to of ['fixer', 'fixer [abc]', 'llm-orchestrator:backend-fixer', 'fix1']) {
    assert.equal(denied(await b.resume(to)), null, `"${to}" is mid-work`);
    assert.equal((await b.state()).run.implementer_starts, start + 1, `a resume by "${to}" with no feedback since is not counted again`);
  }
});

test('RR2: a resume by name, then by id, with no review between, counts once; a review after it makes the next one a round', async () => {
  const b = await delivered({ name: 'fixer' });
  await b.tool('Skill', { skill: 'superpowers:systematic-debugging' });
  const start = (await b.state()).run.implementer_starts;
  assert.equal(denied(await b.resume('fixer')), null);
  assert.equal(denied(await b.resume('fix1')), null);
  assert.equal((await b.state()).run.implementer_starts, start + 1, 'name then id: one round');
  await b.shell('llm-orchestrator dispatch --task-type FEATURE --phase review --role llm-orchestrator:code-reviewer --area none');
  await b.start('code-reviewer');
  await b.send('SubagentStart', { agent_id: 'rev2', agent_type: 'llm-orchestrator:code-reviewer' });
  await b.shell('llm-orchestrator dispatch --task-type FEATURE --phase plan --role llm-orchestrator:orchestrator --area none');
  assert.equal(denied(await b.start('orchestrator')), null, 'the plan subagent starts');
  await b.send('SubagentStart', { agent_id: 'plan2', agent_type: 'llm-orchestrator:orchestrator' });
  assert.equal(denied(await b.resume('fixer')), null);
  assert.equal((await b.state()).run.implementer_starts, start + 2, 'after a new review the resume is a round');
});

test('RR2: a session written before aliases shared a mark (role strings, a mark per key) still resumes and counts', async () => {
  const { writeFile } = await import('node:fs/promises');
  const b = await delivered();
  await b.tool('Skill', { skill: 'superpowers:systematic-debugging' });
  const old = await b.state();
  const hashes = Object.keys(old.run.implementer_agents);
  old.run.implementer_agents = Object.fromEntries(hashes.map((hash) => [hash, 'llm-orchestrator:backend-fixer']));
  old.run.implementer_marks = Object.fromEntries(hashes.map((hash) => [hash, 0]));
  await writeFile(join(b.root, '.orchestrator-run', 'sessions', 's1.json'), JSON.stringify(old));
  const start = old.run.implementer_starts;
  assert.equal(denied(await b.resume('fix1')), null);
  assert.equal((await b.state()).run.implementer_starts, start + 1, 'an old-shape session counts the resume');
  assert.equal(denied(await b.resume('fix1')), null);
  assert.equal((await b.state()).run.implementer_starts, start + 1, 'and not the mid-work one after it');
});

// ------------------------------------------------------------------ narrow re-review, item 2
// A named Agent call A and an unnamed one B of the same role are in flight; B's start fires first. Which call a start
// belongs to is unknown while more than one waits: the name is bound to no agent then, never to B.
const { createHash } = await import('node:crypto');
const hashOf = (value) => createHash('sha256').update(value).digest('hex').slice(0, 12);

/** A FEATURE run past its failing test, with the given backend-fixer Agent calls made and their starts fired in order. */
async function inFlight(calls, starts) {
  const root = await mkdtemp(join(tmpdir(), 'resume-alias-'));
  const home = await mkdtemp(join(tmpdir(), 'resume-alias-home-'));
  await mkdir(join(root, '.git'));
  await mkdir(join(root, '.orchestrator-run'));
  let now = Date.now();
  let count = 0;
  const send = (hook_event_name, extra = {}) => handleHook({ payload: { hook_event_name, session_id: 's1', cwd: root, tool_use_id: `t${++count}`, prompt_id: `p${++count}`, ...extra }, project: root, env: {}, home, now: (now += 1000) });
  const tool = (tool_name, tool_input, extra = {}) => send('PreToolUse', { tool_name, tool_input, ...extra });
  const shell = (command) => tool('Bash', { command });
  const file = requestPath(root, 's1');
  const start = async (role, extra = {}) => {
    await shell('llm-orchestrator budget spend --tier S --area none');
    return tool('Agent', { subagent_type: `llm-orchestrator:${role}`, prompt: `Read ${file} first, then do the work.`, ...extra });
  };
  await send('UserPromptSubmit', { prompt: MODERATE });
  await tool('Skill', { skill: 'orchestrate-core' });
  await shell('llm-orchestrator run start --type FEATURE --shards 3');
  await shell('llm-orchestrator dispatch --task-type FEATURE --phase tdd --role llm-orchestrator:test-engineer --area none');
  await start('test-engineer');
  for (const call of calls) assert.equal(denied(await start('backend-fixer', call)), null, `the call ${JSON.stringify(call)} starts`);
  for (const extra of starts) await send('SubagentStart', { agent_type: 'llm-orchestrator:backend-fixer', ...extra });
  return JSON.parse(await readFile(join(root, '.orchestrator-run', 'sessions', 's1.json'), 'utf8')).run.implementer_agents;
}

test('NR2: with a named and an unnamed call of one role waiting, starts fixB then fixA: the name is never bound to fixB', async () => {
  const agents = await inFlight([{ name: 'fixer-a' }, {}], [{ agent_id: 'fixB' }, { agent_id: 'fixA' }]);
  assert.notEqual(agents[hashOf('fixer-a')]?.id, hashOf('fixB'), 'the name fixer-a is not bound to fixB');
});

test('NR2: a start that carries the name binds by that name, whatever fires first', async () => {
  const agents = await inFlight([{ name: 'fixer-a' }, {}], [{ agent_id: 'fixB' }, { agent_id: 'fixA', name: 'fixer-a' }]);
  assert.equal(agents[hashOf('fixer-a')]?.id, hashOf('fixA'), 'the name fixer-a is bound to fixA');
  assert.notEqual(agents[hashOf('fixB')]?.id, hashOf('fixA'));
});

test('NR2: one call waiting, named: its start takes the name (as before)', async () => {
  const agents = await inFlight([{ name: 'fixer-a' }], [{ agent_id: 'fixA' }]);
  assert.equal(agents[hashOf('fixer-a')]?.id, hashOf('fixA'));
});
