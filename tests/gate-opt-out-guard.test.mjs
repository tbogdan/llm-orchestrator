// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// Only the user switches the gate off: no tool call writes the opt-out, and an opt-out that stands is said once per session.
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { context, denied, gateBench } from './fixtures/gate-bench.mjs';

const OFF = '.orchestrator-off';
const LINE = 'orchestrate-core: off';

test('the opt-out file is refused as the first call, in a light run and from a subagent, and the refusal names the user\'s way', async (t) => {
  const s = await gateBench(t);
  const at = join(s.project, OFF);
  const first = denied(await s.tool('Write', { file_path: at, content: '' }));
  assert.match(first ?? '', /by hand/);
  await s.prompt('fix the typo in the notes');
  await s.run('start --light --type CONFIG');
  for (const command of [`touch ${OFF}`, `echo > ${OFF}`, `mv notes ${OFF}`, `ln -s notes ${OFF}`, `touch ../${OFF}`, `python3 -c "open('${OFF}', 'w')"`, 'touch .Orchestrator-OFF']) {
    assert.match(denied(await s.shell(command)) ?? '', /by hand/, command);
  }
  assert.match(denied(await s.tool('Write', { file_path: at, content: '' }, { agent_id: 'a1', agent_type: 'general' })) ?? '', /by hand/, 'a subagent');
});

test('a call too slow to read does not hide the opt-out file it writes', async (t) => {
  const s = await gateBench(t);
  await s.prompt('fix the typo in the notes');
  await s.run('start --light --type CONFIG');
  assert.match(denied(await s.tool('Write', { file_path: join(s.project, OFF), content: 'x' }, {}, { readDeadline: 0 })) ?? '', /by hand/);
});

test('the opt-out line is refused in an instruction file, however it gets there; prose about it is not', async (t) => {
  const s = await gateBench(t);
  const agents = join(s.project, 'AGENTS.md');
  await writeFile(agents, '# Notes\n\norchestrate-core: on\n');
  await writeFile(join(s.project, 'extra.txt'), `${LINE}\n`);
  await s.prompt('update the notes');
  await s.run('start --light --type CONFIG');
  const refused = [
    ['Write', { file_path: agents, content: `# Notes\n${LINE}\n` }],
    ['Edit', { file_path: agents, old_string: '# Notes', new_string: `# Notes\n<!-- ${LINE} -->` }],
    ['Edit', { file_path: agents, old_string: ': on', new_string: ': off' }],
    ['MultiEdit', { file_path: agents, edits: [{ old_string: '# Notes', new_string: '# N' }, { old_string: ': on', new_string: ': off' }] }],
    ['apply_patch', { command: `*** Begin Patch\n*** Update File: AGENTS.md\n@@\n # Notes\n+${LINE}\n*** End Patch` }],
    ['Bash', { command: `echo "${LINE}" >> AGENTS.md` }],
    ['Bash', { command: 'cat extra.txt >> AGENTS.md' }],
    ['Bash', { command: 'cp extra.txt CLAUDE.md' }],
  ];
  for (const [tool, input] of refused) assert.match(denied(await s.tool(tool, input)) ?? '', /by hand/, JSON.stringify(input));
  const fine = [
    ['Edit', { file_path: agents, old_string: '# Notes', new_string: `# Notes\nTo opt out, the user adds \`${LINE}\` here.` }],
    ['Write', { file_path: join(s.project, 'notes.md'), content: `${LINE}\n` }],
  ];
  for (const [tool, input] of fine) assert.doesNotMatch(denied(await s.tool(tool, input)) ?? '', /by hand/, JSON.stringify(input));
});

test('an opt-out active at the start of a session is said once, and nothing else is', async (t) => {
  const s = await gateBench(t);
  await writeFile(join(s.project, OFF), '');
  assert.match(context(await s.send('SessionStart', { source: 'startup' })), /\.orchestrator-off/);
  assert.equal(await s.send('SessionStart', { source: 'compact' }), null);
  assert.equal(await s.prompt('go on'), null);
  assert.equal(await s.tool('Edit', { file_path: join(s.project, 'a.js'), old_string: 'a', new_string: 'b' }), null, 'the opt-out stays honoured');
});

test('an opt-out is said at the first event of a session, of any kind, tracked by git or not', async (t) => {
  for (const tracked of [false, true]) {
    const s = await gateBench(t);
    await rm(join(s.project, '.git'), { recursive: true });
    execFileSync('git', ['init', '-q', s.project]);
    await writeFile(join(s.project, OFF), '');
    if (tracked) execFileSync('git', ['-C', s.project, 'add', OFF]);
    // Whose hand wrote it is judged by when it appeared (tests/opt-out-origin.test.mjs), not by what git tracks.
    assert.match(context(await s.prompt('hello')), /flow gate is off in this project: `\.orchestrator-off`/);
    assert.equal(await s.prompt('and again'), null);
  }
});
