// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// A role with a short tool list has no Skill tool: no rule or reminder of the gate may hold it, or ask it, for one.
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';

import { gateBench } from './fixtures/gate-bench.mjs';

test('a writer subagent works through a run with Bash, Read, Edit and Write alone', async (t) => {
  for (const type of ['FEATURE', 'BUG_FIX', 'REFACTOR', 'CONFIG']) {
    const s = await gateBench(t);
    const from = { agent_id: 'a1', agent_type: 'llm-orchestrator:backend-fixer' };
    await s.prompt('fix the parser');
    await s.run(`start --type ${type} --shards 2`);
    const answers = [await s.send('SubagentStart', from)];
    for (let round = 0; round < 25; round += 1) {
      const file = join(s.project, 'src', `f${round}.js`);
      answers.push(await s.tool('Read', { file_path: file }, from), await s.tool('Edit', { file_path: file, old_string: 'a', new_string: 'b' }, from),
        await s.tool('Write', { file_path: file, content: 'x' }, from), await s.shell('npm test', from), await s.shell('git status', from), await s.shell('sed -i "" s/a/b/ src/a.js', from));
    }
    for (const answer of answers) assert.equal(answer, null, `${type}: ${JSON.stringify(answer)}`);
  }
});
