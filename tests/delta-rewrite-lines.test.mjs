// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// The delta check and a change whose size the call does not fully show. INVARIANT: a change whose size was not fully
// counted never lets the delta check lift a BLOCK: a rewrite of a file that is there (by a write, an edit with an empty old
// side, or a patch that adds or moves a file onto it), a replacement in every place, a deletion, a symbol replaced by Serena. What a call does show in full (a new file, an inserted body) is counted.
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { cp, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { denied } from './fixtures/gate-bench.mjs';
import { FIXER, LIFTED, reviewed } from './fixtures/reviewed-run.mjs';
import { toolNames } from '../lib/harness.mjs';
import { DELTA_LIMIT } from '../lib/review-state.mjs';

const FULL = /Independent review/;
const MINOR = 'rank: minor\nfile:line: src/a.js:1 a name\nverdict: BLOCK';
const long = (lines) => Array.from({ length: lines }, (_, index) => `line ${index}`).join('\n');
const OVER = long(DELTA_LIMIT.lines + 20);
const SERENA = ['mcp__serena__', 'serena_', 'mcp__plugin_serena_serena__'];

// One reviewed run per test and per content of `src/a.js`, built once (a repository, two CLI processes, a dozen hook
// events) and copied aside whole: project, home and state root. Each row puts that copy back at the same paths and runs
// only its own fix, test run and close, so no row sees what another left.
const BASES = new WeakMap();
async function baseFor(t, before) {
  if (!BASES.has(t)) BASES.set(t, new Map());
  const made = BASES.get(t);
  if (!made.has(before)) {
    const b = await reviewed(t, { message: null });
    if (before !== 'zero') await b.edit('src/a.js', before, 'zero');
    await b.reviewer('rev1', MINOR);
    b.call = async (tool, input) => assert.equal(denied(await b.tool(tool, input, FIXER)), null, tool);
    b.put = async (path, text) => { await mkdir(dirname(join(b.project, path)), { recursive: true }); await writeFile(join(b.project, path), text); };
    const copy = await mkdtemp(join(tmpdir(), 'delta-base-'));
    t.after(() => rm(copy, { recursive: true, force: true }));
    await cp(b.base, copy, { recursive: true, preserveTimestamps: true });
    made.set(before, { b, copy, fresh: true });
  }
  const base = made.get(before);
  if (!base.fresh) {
    await rm(base.b.base, { recursive: true, force: true });
    await cp(base.copy, base.b.base, { recursive: true, preserveTimestamps: true });
  }
  base.fresh = false;
  return base.b;
}

/** A reviewed run whose file `src/a.js` holds `before` when the minor BLOCK is given; then `fix`, a passed test run, the close. */
async function closeAfter(t, fix, before = 'zero', close = (b) => b.close()) {
  const b = await baseFor(t, before);
  await fix(b, join(b.project, 'src/a.js'));
  await b.tests();
  return close(b);
}
const owesFull = async (t, name, fix, before) => {
  const { refused, note } = await closeAfter(t, fix, before);
  assert.doesNotMatch(note, LIFTED, name);
  assert.match(refused ?? '', FULL, name);
};
const lifts = async (t, name, fix, before) => {
  const { refused, note } = await closeAfter(t, fix, before, (b) => b.settle());
  assert.equal(refused, null, name);
  assert.match(note, LIFTED, name);
};

// One small-looking input per way a call hides the size of what it changes; `file` holds 600 lines.
const HIDDEN = {
  'a one-line write over a long file': (file) => ({ file_path: file, content: 'one' }),
  'a one-line create over a long file': (file) => ({ command: 'create', path: file, file_text: 'one' }),
  'replace_all': (file) => ({ file_path: file, old_string: 'line', new_string: 'row', replace_all: true }),
  'replaceAll': (file) => ({ filePath: file, oldString: 'line', newString: 'row', replaceAll: true }),
  'replace_all in one of several edits': (file) => ({ file_path: file, edits: [{ old_string: 'line 1', new_string: 'row 1' }, { old_string: 'line', new_string: 'row', replace_all: true }] }),
  'a patch that deletes a file': () => ({ patchText: '*** Begin Patch\n*** Delete File: src/a.js\n*** End Patch' }),
  'a patch that deletes a file, as a command': () => ({ command: '*** Begin Patch\n*** Delete File: src/a.js\n*** End Patch' }),
  'a patch that deletes one file and adds a line to another': () => ({ patchText: '*** Begin Patch\n*** Delete File: src/a.js\n*** Update File: src/b.js\n+x\n*** End Patch' }),
  'a patch that adds a file that is there': () => ({ patchText: '*** Begin Patch\n*** Add File: src/a.js\n+one\n*** End Patch' }),
  'a patch that adds a file that is there, as a command': () => ({ command: '*** Begin Patch\n*** Add File: src/a.js\n+one\n*** End Patch' }),
  'a patch that moves a file onto one that is there': () => ({ patchText: '*** Begin Patch\n*** Update File: src/b.js\n*** Move to: src/a.js\n@@\n-zero\n+one\n*** End Patch' }),
  'a patch whose added file cannot be sized': () => ({ patchText: '*** Begin Patch\n*** Add File: src\n+one\n*** End Patch' }),
  'a patch with padded headers': () => ({ patchText: '*** Begin Patch\n  *** Delete File: src/a.js\n*** Update File: src/b.js\n+x\n*** End Patch' }),
  'a patch with a padded add header': () => ({ patchText: '*** Begin Patch\n  *** Add File: src/a.js\n+one\n*** End Patch' }),
  'an edit with an empty old side, which writes the file whole': (file) => ({ filePath: file, oldString: '', newString: 'one' }),
  'the same in a list of edits': (file) => ({ file_path: file, edits: [{ old_string: '', new_string: 'one' }] }),
  'an undo of the last edit': (file) => ({ command: 'undo_edit', path: file }),
  'a notebook cell delete': (file) => ({ notebook_path: file, cell_id: 'c1', edit_mode: 'delete' }),
  'a notebook cell delete with a source': (file) => ({ notebook_path: file, cell_id: 'c1', edit_mode: 'delete', new_source: '' }),
  'a notebook cell replaced in a long notebook': (file) => ({ notebook_path: file, cell_id: 'c1', new_source: 'one' }),
};

test('no edit tool of the harness table lifts a minor BLOCK over a change whose size it does not fully show', async (t) => {
  const tools = [...toolNames('editTools')];
  assert.ok(tools.length >= 5);
  for (const tool of tools) for (const name of Object.keys(HIDDEN)) {
    await owesFull(t, `${tool}: ${name}`, (b, file) => b.call(tool, HIDDEN[name](file)), long(600));
  }
  // Control of the shared run: after every row above, the same base still lifts over a change it can count.
  await lifts(t, 'control: one counted line', (b, file) => b.call('Edit', { file_path: file, old_string: 'line 1\n', new_string: 'row 1\n' }), long(600));
});

test('a write that creates a file counts its lines: a short one lifts, a long one owes a full review', async (t) => {
  for (const [tool, input] of [
    ['Write', (file, content) => ({ file_path: file, content })],
    ['str_replace_based_edit_tool', (file, content) => ({ command: 'create', path: file, file_text: content })],
    ['NotebookEdit', (file, content) => ({ notebook_path: file, cell_id: 'c1', edit_mode: 'insert', new_source: content })],
  ]) {
    await lifts(t, `${tool}: short`, (b) => b.call(tool, input(join(b.project, 'src/new.js'), 'one\ntwo')));
    await owesFull(t, `${tool}: long`, (b) => b.call(tool, input(join(b.project, 'src/new.js'), OVER)));
  }
  // Over a file that is there, the bytes it held bound the lines it loses: a few bytes still lift.
  await lifts(t, 'a short file rewritten', (b, file) => b.call('Write', { file_path: file, content: 'one' }));
  await owesFull(t, 'a file just over the limit rewritten', (b, file) => b.call('Write', { file_path: file, content: 'one' }), long(DELTA_LIMIT.lines + 1));
  // A patch that adds a file that is not there shows all of it; so does an edit with an empty old side that creates one.
  await lifts(t, 'a patch that adds a new file', (b) => b.call('apply_patch', { command: '*** Begin Patch\n*** Add File: src/new.js\n+one\n*** End Patch' }));
  await lifts(t, 'a patch that moves a file to a new name', (b) => b.call('apply_patch', { command: '*** Begin Patch\n*** Update File: src/a.js\n*** Move to: src/moved.js\n@@\n-zero\n+one\n*** End Patch' }));
  await lifts(t, 'an edit with an empty old side that creates a file', (b) => b.call('edit', { filePath: join(b.project, 'src/new.js'), oldString: '', newString: 'one' }));
  // A target that is no file cannot be sized.
  await owesFull(t, 'a write onto a directory', (b) => b.call('Write', { file_path: join(b.project, 'src'), content: 'one' }));
});

test('a Serena edit counts the body it inserts; a symbol, a text or a file it replaces is not counted', async (t) => {
  for (const prefix of SERENA) {
    for (const tool of ['insert_after_symbol', 'insert_before_symbol']) {
      await lifts(t, `${prefix}${tool}: one line`, (b) => b.call(`${prefix}${tool}`, { name_path: 'parse', relative_path: 'src/a.js', body: 'const one = 1;' }));
      await owesFull(t, `${prefix}${tool}: long`, (b) => b.call(`${prefix}${tool}`, { name_path: 'parse', relative_path: 'src/a.js', body: OVER }));
      await owesFull(t, `${prefix}${tool}: no body`, (b) => b.call(`${prefix}${tool}`, { name_path: 'parse', relative_path: 'src/a.js' }));
    }
    for (const [tool, input] of Object.entries({
      replace_symbol_body: { name_path: 'parse', relative_path: 'src/a.js', body: 'return 1;' },
      replace_content: { relative_path: 'src/a.js', needle: 'line', repl: 'row', mode: 'literal', allow_multiple_occurrences: true },
      rename_symbol: { name_path: 'parse', relative_path: 'src/a.js', new_name: 'read' },
      safe_delete_symbol: { name_path_pattern: 'parse', relative_path: 'src/a.js' },
      create_text_file: { relative_path: 'src/a.js', content: 'one' },
    })) await owesFull(t, `${prefix}${tool}`, (b) => b.call(`${prefix}${tool}`, input));
  }
});
