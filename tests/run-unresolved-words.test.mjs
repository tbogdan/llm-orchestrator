// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// A `run close` or `run start` with a word the reader cannot resolve (`$EMPTY`, "$@", `${X:-}`) is judged as the close or
// start it is: the shell may expand that word to nothing, and the CLI then runs the plain command. A literal unknown option
// stays no run to the gate, as the CLI refuses it.
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';

import { parseRunCommand } from '../lib/flow-gate.mjs';
import { denied, gateBench } from './fixtures/gate-bench.mjs';

const UNRESOLVED = ['$EMPTY', '"$@"', '${X:-}', '"${ARGS[@]}"', '$(true)', '`true`'];
const WRAPS = [(line) => line, (line) => `sh -c '${line}'`, (line) => `rtk ${line}`, (line) => `env A=1 ${line}`, (line) => `bash -lc "${line.replaceAll('"', '\\"').replaceAll('$', '\\$').replaceAll('`', '\\`')}"`];

test('a close with an unresolvable word reads as the close, plain or wrapped', () => {
  for (const word of UNRESOLVED) {
    for (const wrap of WRAPS) {
      const line = wrap(`llm-orchestrator run close ${word}`);
      assert.deepEqual(parseRunCommand(line), { action: 'close' }, line);
    }
  }
});

test('a start with an unresolvable word reads as the start without it', () => {
  for (const word of UNRESOLVED) {
    for (const wrap of WRAPS) {
      for (const start of ['run start --type BUG_FIX --shards 2', 'run start --light --type CONFIG', 'run start --trivial typo']) {
        const plain = parseRunCommand(`llm-orchestrator ${start}`);
        assert.ok(plain, start);
        const line = wrap(`llm-orchestrator ${start} ${word}`);
        assert.deepEqual(parseRunCommand(line), plain, line);
        assert.deepEqual(parseRunCommand(wrap(`llm-orchestrator ${start.replace('run start', `run start ${word}`)}`)), plain, `${line} (first)`);
      }
    }
  }
});

test('a run with an unresolvable action reads as a close, or as the start whose options it carries, plain or wrapped', () => {
  for (const word of UNRESOLVED) {
    for (const wrap of WRAPS) {
      const line = wrap(`llm-orchestrator run ${word}`);
      assert.deepEqual(parseRunCommand(line), { action: 'close' }, line);
      const both = wrap(`llm-orchestrator run ${word} $MORE`);
      assert.deepEqual(parseRunCommand(both), { action: 'close' }, both);
      const start = wrap(`llm-orchestrator run ${word} --type BUG_FIX --shards 2`);
      assert.deepEqual(parseRunCommand(start), parseRunCommand('llm-orchestrator run start --type BUG_FIX --shards 2'), start);
    }
  }
  assert.deepEqual(parseRunCommand('llm-orchestrator run ${ACTION:-close}'), { action: 'close' });
  assert.equal(parseRunCommand('llm-orchestrator run $ACTION --force'), null, 'a literal unknown option is refused by the CLI');
});

test('a word `run` of another program is no run, whatever follows it', () => {
  for (const program of ['npm', 'docker', 'rtk npm', 'gh workflow', './tool']) {
    for (const word of UNRESOLVED) for (const wrap of WRAPS) assert.equal(parseRunCommand(wrap(`${program} run ${word}`)), null, `${program} ${word}`);
  }
  assert.equal(parseRunCommand('echo llm-orchestrator run $ACTION'), null);
});

test('a literal unknown option, alone or beside an unresolvable word, is still no run', () => {
  for (const line of ['llm-orchestrator run close --force', 'llm-orchestrator run close now', 'llm-orchestrator run close --force $EMPTY',
    'llm-orchestrator run start --type BUG_FIX --shard 2 $EMPTY', 'llm-orchestrator run start --light --type CONFIG --bogus "$@"']) {
    assert.equal(parseRunCommand(line), null, line);
  }
});

test('a value that holds a variable stays the value it is', () => {
  assert.equal(parseRunCommand('llm-orchestrator run start --trivial "fix $THING"').reason, 'fix $THING');
});

test('the gate holds a close with an unresolvable word as it holds the plain close', async (t) => {
  const answers = [];
  for (const tail of ['close', ...UNRESOLVED.map((word) => `close ${word}`), ...UNRESOLVED]) {
    const s = await gateBench(t);
    await s.prompt('fix the parser of the config loader');
    await s.run('start --type BUG_FIX --shards 1');
    await s.tool('Edit', { file_path: join(s.project, 'src/a.js'), old_string: 'a', new_string: 'b' }, { agent_id: 'f', agent_type: 'llm-orchestrator:backend-fixer' });
    const refusal = denied(await s.shell(`llm-orchestrator run ${tail}`));
    assert.ok(refusal, `${tail} is not refused`);
    answers.push(refusal);
  }
  // The same hold: the review the change owes (the session id in the texts differs by nothing else).
  for (const answer of answers) assert.match(answer, /Run not closed yet[\s\S]*Independent review \(`review`\)/);
});
