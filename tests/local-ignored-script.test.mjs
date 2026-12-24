// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// A local script: git does not track it, git ignores it, and the published package does not hold it. It is reviewed once;
// after that, a small minor-only fix of it alone closes on the delta check, its changed lines counted from the content
// the gate has already seen. Every other file keeps the treatment it has today. Each test uses a repository of its own,
// with the real gate and the real CLI.
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { appendFile, mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { denied } from './fixtures/gate-bench.mjs';
import { FIXER, LIFTED, reviewed } from './fixtures/reviewed-run.mjs';

const SCRIPT = 'tools/notes.sh';
const REVIEW_OWED = /Independent review/;
const script = (word, extra = 0) => `#!/bin/sh\necho ${word}\n${Array.from({ length: extra }, (_, index) => `echo line-${index}\n`).join('')}`;

let calls = 0;

/** A write by the fixer through the Write tool: the gate sees the call, then the file holds the content. */
async function write(b, path, content) {
  const file = join(b.project, path);
  assert.equal(denied(await b.tool('Write', { file_path: file, content }, FIXER)), null, path);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, content);
}

/** A change by a shell command of the fixer: the call does not say what it writes, the file holds the content after it. */
async function shellFix(b, contents, command = `sed -i.bak 's/one/two/' ${Object.keys(contents).join(' ')}`) {
  calls += 1;
  const call = { tool_name: 'Bash', tool_input: { command }, tool_use_id: `fix-${calls}`, ...FIXER };
  assert.equal(denied(await b.send('PreToolUse', call)), null, command);
  for (const [path, content] of Object.entries(contents)) await writeFile(join(b.project, path), content);
  await b.send('PostToolUse', { ...call, tool_response: { stdout: '', stderr: '', interrupted: false } });
}

/**
 * A run whose reviewer has seen the files of `made` and answered `said` (a minor-only BLOCK unless said otherwise).
 * `ignore`: where the path is named ('exclude': .git/info/exclude, 'gitignore', or null: nowhere). `published`: the `files`
 * of package.json (null: no such field, so everything is published). `tracked`: paths committed before the review.
 */
async function ran(t, { made = { [SCRIPT]: script('one') }, ignore = 'exclude', ignored = Object.keys(made), published = ['src/'], tracked = [], said = null } = {}) {
  const b = await reviewed(t, { message: null });
  const git = (...args) => execFileSync('git', ['-C', b.project, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { stdio: 'ignore' });
  await writeFile(join(b.project, 'package.json'), `${JSON.stringify({ name: 'x', version: '1.0.0', ...(published ? { files: published } : {}) })}\n`);
  if (ignore && ignored.length > 0) {
    await mkdir(join(b.project, '.git', 'info'), { recursive: true });
    await appendFile(join(b.project, ignore === 'exclude' ? '.git/info/exclude' : '.gitignore'), ignored.map((path) => `\n${path}\n`).join(''));
  }
  for (const [path, content] of Object.entries(made)) await write(b, path, content);
  if (tracked.length > 0) {
    git('add', '-f', ...tracked);
    git('commit', '-qm', 'base');
  }
  await b.reviewer('rev1', said ?? `rank: minor\nfile:line: ${Object.keys(made)[0]}:2 a name\nverdict: BLOCK`);
  return b;
}

async function assertLifted(b) {
  await b.tests();
  const { refused, note } = await b.settle();
  assert.equal(refused, null, `the minor-only fix closes with no new review, and it was held: ${refused}`);
  assert.match(note ?? '', LIFTED);
}

async function assertHeld(b) {
  await b.tests();
  const { refused, note } = await b.settle();
  assert.match(refused ?? '', REVIEW_OWED, `a new review is owed; note: ${note ?? ''}`);
  assert.doesNotMatch(note ?? '', LIFTED);
}

// ------------------------------------------------------------------ the local script

for (const ignore of ['exclude', 'gitignore']) {
  test(`a small shell fix of a reviewed local script named by ${ignore === 'exclude' ? '.git/info/exclude' : '.gitignore'} closes on the delta check`, async (t) => {
    const b = await ran(t, { ignore });
    await shellFix(b, { [SCRIPT]: script('two') });
    await assertLifted(b);
  });
}

test('a local script written again with one line changed counts that line, not the whole file', async (t) => {
  const b = await ran(t, { made: { [SCRIPT]: script('one', 90) } });
  await write(b, SCRIPT, script('two', 90));
  await assertLifted(b);
});

test('a local script that changed by more than the calls showed is not lifted', async (t) => {
  const b = await ran(t);
  await b.edit(SCRIPT, script('two'), script('one'));
  await writeFile(join(b.project, SCRIPT), script('two', 120));
  await assertHeld(b);
});

test('a local script first written after the review is not lifted: no reviewer has seen it', async (t) => {
  const b = await ran(t, { made: {}, ignored: [SCRIPT], said: 'rank: minor\nfile:line: src/a.js:1 a name\nverdict: BLOCK' });
  await write(b, SCRIPT, script('one'));
  await assertHeld(b);
});

// ------------------------------------------------------------------ what keeps today's treatment

test('control: the first version of a local script still needs a review', async (t) => {
  const b = await ran(t, { made: {}, ignored: [SCRIPT], said: 'All is well.\nverdict: APPROVE' });
  await write(b, SCRIPT, script('one'));
  await b.tests();
  const { refused } = await b.close();
  assert.match(refused ?? '', REVIEW_OWED);
});

test('control: a shell fix of a local script over the line limit is not lifted', async (t) => {
  const b = await ran(t);
  await shellFix(b, { [SCRIPT]: script('two', 120) });
  await assertHeld(b);
});

test('control: a tool fix of a local script over the line limit is not lifted', async (t) => {
  const b = await ran(t);
  await b.edit(SCRIPT, script('two', 120), script('one'));
  await assertHeld(b);
});

test('control: an ignored .env file changed by a shell command keeps the review', async (t) => {
  const b = await ran(t, { made: { '.env.local': 'MODE=one\n' } });
  await shellFix(b, { '.env.local': 'MODE=two\n' });
  await assertHeld(b);
});

test('control: a tracked file changed by a shell command keeps the review, even when an ignore rule names it', async (t) => {
  const b = await ran(t, { tracked: [SCRIPT] });
  await shellFix(b, { [SCRIPT]: script('two') });
  await assertHeld(b);
});

test('control: an untracked script that git does not ignore keeps the review', async (t) => {
  const b = await ran(t, { ignore: null });
  await shellFix(b, { [SCRIPT]: script('two') });
  await assertHeld(b);
});

for (const [label, published] of [['inside a published folder', ['src/', 'tools/']], ['of a package with no files list', null]]) {
  test(`control: an ignored script ${label} is part of the package and keeps the review`, async (t) => {
    const b = await ran(t, { published });
    await shellFix(b, { [SCRIPT]: script('two') });
    await assertHeld(b);
  });
}

test('control: a local script fixed together with a product file by a shell command keeps the review', async (t) => {
  const b = await ran(t);
  await shellFix(b, { [SCRIPT]: script('two'), 'src/a.js': 'two\n' });
  await assertHeld(b);
});

test('control: an ignored script whose name is a risk area keeps the review', async (t) => {
  const b = await ran(t, { made: { 'deploy.sh': script('one') } });
  await shellFix(b, { 'deploy.sh': script('two') });
  await assertHeld(b);
});

test("control: the opt-out file and the gate's own state stay refused to a writer", async (t) => {
  const b = await ran(t);
  for (const path of [join(b.project, '.orchestrator-off'), b.sessionFile]) {
    assert.ok(denied(await b.tool('Write', { file_path: path, content: '{}' }, FIXER)), path);
  }
});
