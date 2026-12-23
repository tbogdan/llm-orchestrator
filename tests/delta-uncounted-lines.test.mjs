// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// The delta check never lifts a minor BLOCK over a change whose lines the gate did not count: a shell write of any kind, or
// an edit tool whose text field it does not read. An uncounted change is unknown, and unknown owes a full review.
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';

import { denied } from './fixtures/gate-bench.mjs';
import { FIXER, LIFTED, reviewed } from './fixtures/reviewed-run.mjs';
import { toolNames } from '../lib/harness.mjs';
import { DELTA_LIMIT } from '../lib/review-state.mjs';

const FULL = /Independent review/;
const big = Array.from({ length: DELTA_LIMIT.lines + 100 }, (_, index) => `line ${index}`).join('\n');

/** The close after `fix` and a passed test run. */
async function closeAfter(t, fix, close = (b) => b.close()) {
  const b = await reviewed(t);
  await fix(b);
  await b.tests();
  return close(b);
}

// Every kind of shell write the gate places in the project: none shows its lines.
const SHELL_WRITES = {
  'here-document': `cat > src/a.js <<'EOF'\n${big}\nEOF`,
  append: 'echo x >> src/a.js',
  redirect: 'printf one > src/a.js',
  'sed in place': "sed -i '' 's/zero/one/' src/a.js",
  'perl in place': "perl -pi -e 's/zero/one/' src/a.js",
  copy: 'cp /tmp/big.js src/a.js',
  move: 'mv /tmp/big.js src/a.js',
  tee: 'tee src/a.js < /tmp/big.js',
  remove: 'rm src/a.js',
  'git apply': 'git apply /tmp/big.patch',
  'git checkout': 'git checkout HEAD~1 -- src/a.js',
};

test('a shell write of any kind after a minor BLOCK owes a full review', async (t) => {
  for (const [name, command] of Object.entries(SHELL_WRITES)) {
    const { refused, note } = await closeAfter(t, (b) => b.script(command));
    assert.doesNotMatch(note, LIFTED, name);
    assert.match(refused ?? '', FULL, name);
  }
});

// A large rewrite in each text field an edit tool may carry, and an input whose field the gate does not read.
const inputsOf = (project) => {
  const file = join(project, 'src/a.js');
  return {
    content: { file_path: file, content: big },
    file_text: { command: 'create', path: file, file_text: big },
    new_source: { notebook_path: join(project, 'src/n.ipynb'), new_source: big },
    new_string: { file_path: file, old_string: 'zero', new_string: big },
    newString: { filePath: file, oldString: 'zero', newString: big },
    new_str: { command: 'str_replace', path: file, old_str: 'zero', new_str: big },
    insert_text: { command: 'insert', path: file, insert_line: 1, insert_text: big },
    edits: { file_path: file, edits: [{ old_string: 'zero', new_string: 'one' }, { old_string: 'a', new_string: big }] },
    patch: { patchText: `*** Begin Patch\n*** Update File: src/a.js\n${big.split('\n').map((line) => `+${line}`).join('\n')}\n*** End Patch` },
    'a field not read': { file_path: file, replacement_text: big },
    'an edit with no text': { file_path: file, edits: [{ old_string: 'zero', new_string: 'one' }, { range: [1, 2] }] },
    'no text at all': { file_path: file },
  };
};

test('no edit tool of the harness table lifts a minor BLOCK over a large or an uncounted change', async (t) => {
  const tools = [...toolNames('editTools')];
  assert.ok(tools.length >= 5);
  for (const tool of tools) {
    for (const name of Object.keys(inputsOf(''))) {
      let call = null;
      const { refused, note } = await closeAfter(t, async (b) => { call = await b.tool(tool, inputsOf(b.project)[name], FIXER); });
      assert.equal(denied(call), null, `${tool} ${name}`);
      assert.doesNotMatch(note, LIFTED, `${tool} ${name}`);
      assert.match(refused ?? '', FULL, `${tool} ${name}`);
    }
  }
});

test('a small counted edit still lifts, with each field that carries one', async (t) => {
  const small = (project) => {
    const file = join(project, 'src/a.js');
    return [
      ['Edit', { file_path: file, old_string: 'zero', new_string: 'one' }],
      ['Write', { file_path: file, content: 'one' }],
      ['str_replace_based_edit_tool', { command: 'create', path: file, file_text: 'one' }],
      ['str_replace_based_edit_tool', { command: 'str_replace', path: file, old_str: 'zero', new_str: 'one' }],
      ['NotebookEdit', { notebook_path: join(project, 'src/n.ipynb'), new_source: 'one' }],
    ];
  };
  for (const index of small('').keys()) {
    const { refused, note } = await closeAfter(t, (b) => b.tool(...small(b.project)[index], FIXER), (b) => b.settle());
    assert.equal(refused, null, String(index));
    assert.match(note, LIFTED, String(index));
  }
});
