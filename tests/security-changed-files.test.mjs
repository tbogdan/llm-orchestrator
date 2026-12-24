// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
/**
 * `changedFiles(project)` is the list the semgrep scan of a security review runs on: the files the diff changes, as
 * paths that exist and that a shell can take, with the symbolic links apart and a word on what git could not tell. The
 * reviewer's brief is made from it. Each case builds a real git repository in a temp folder.
 */
import './state-preload.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import test from 'node:test';

import { changedFiles, securityReviewLines } from '../lib/security-review.mjs';

// The user's and the system's git config must not change what git prints here.
process.env.GIT_CONFIG_GLOBAL = '/dev/null';
process.env.GIT_CONFIG_NOSYSTEM = '1';

const temp = (t, name) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), name)));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};

/** A fresh repository in a temp folder, with `git` run inside it and `write` for files. */
function repo(t) {
  const dir = temp(t, 'sr-changed-');
  const git = (...args) => {
    const r = spawnSync('git', ['-C', dir, '-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { encoding: 'utf8' });
    assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
    return r.stdout;
  };
  const write = (path, text = 'x') => {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  };
  git('init', '-q');
  return { dir, git, write };
}

/** The paths of the list that a scan can take, sorted; git must have answered. */
async function scannable(dir) {
  const { files, problem } = await changedFiles(dir);
  assert.equal(problem, null);
  return files.sort();
}

test('a file deleted since the last commit is not a changed file, because there is nothing to scan', async (t) => {
  const { dir, git, write } = repo(t);
  write('a.js');
  write('b.js');
  git('add', '.');
  git('commit', '-qm', 'base');
  unlinkSync(join(dir, 'a.js'));
  write('b.js', 'changed');
  assert.deepEqual(await scannable(dir), ['b.js']);
});

test('an untracked file that git does not ignore is a changed file', async (t) => {
  const { dir, git, write } = repo(t);
  write('a.js');
  git('add', '.');
  git('commit', '-qm', 'base');
  write('new.js', 'added');
  assert.deepEqual(await scannable(dir), ['new.js']);
});

test('an untracked file that .gitignore ignores is not a changed file', async (t) => {
  const { dir, git, write } = repo(t);
  write('.gitignore', 'build.log\n');
  write('a.js');
  git('add', '.');
  git('commit', '-qm', 'base');
  write('build.log', 'noise');
  assert.deepEqual(await scannable(dir), []);
});

test('paths with a space or non-ASCII letters come out as the real names, not quoted or escaped', async (t) => {
  const { dir, git, write } = repo(t);
  write('a b.js');
  write('café.js');
  git('add', '.');
  git('commit', '-qm', 'base');
  write('a b.js', 'changed');
  write('café.js', 'changed');
  assert.deepEqual(await scannable(dir), ['a b.js', 'café.js']);
});

test('a file that is staged and then edited again is listed once', async (t) => {
  const { dir, git, write } = repo(t);
  write('x.js');
  git('add', '.');
  git('commit', '-qm', 'base');
  write('x.js', 'staged');
  git('add', 'x.js');
  write('x.js', 'edited again');
  assert.deepEqual(await scannable(dir), ['x.js']);
});

test('staged and unstaged changes are both listed', async (t) => {
  const { dir, git, write } = repo(t);
  write('a.js');
  write('b.js');
  git('add', '.');
  git('commit', '-qm', 'base');
  write('a.js', 'staged');
  git('add', 'a.js');
  write('b.js', 'unstaged');
  assert.deepEqual(await scannable(dir), ['a.js', 'b.js']);
});

test('when the project is a folder inside the repository, the paths are relative to that folder', async (t) => {
  const { dir, git, write } = repo(t);
  write('sub/x.js');
  write('y.js');
  git('add', '.');
  git('commit', '-qm', 'base');
  write('sub/x.js', 'changed');
  write('y.js', 'changed outside the project folder');
  assert.deepEqual(await scannable(join(dir, 'sub')), ['x.js']);
});

test('a repository with no commit yet: what is staged and what is untracked is the change', async (t) => {
  const { dir, git, write } = repo(t);
  write('a.js');
  git('add', '.');
  write('a.js', 'edited again');
  write('b.js');
  assert.deepEqual(await scannable(dir), ['a.js', 'b.js']);
});

// ---------------------------------------------------------------- the brief made from the list
const GIT = process.env.PATH.split(delimiter).map((dir) => join(dir, 'git')).find((path) => existsSync(path));

/** An environment that has a semgrep, and a git that runs `first` (shell, with git's arguments) before the real one. */
function tools(t, first = '') {
  const dir = temp(t, 'sr-tools-');
  writeFileSync(join(dir, 'semgrep'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  writeFileSync(join(dir, 'git'), `#!/bin/sh\n${first}\nexec '${GIT}' "$@"\n`, { mode: 0o755 });
  return { ...process.env, PATH: [dir, process.env.PATH].join(delimiter) };
}

/** What the reviewer's brief says of the static check: `text`, and the `targets` of its semgrep commands. */
async function staticCheck(project, env, files = []) {
  const lines = (await securityReviewLines({ project, harness: 'claude', files, env })).map((line) => line.brief);
  const text = lines.filter((line) => /semgrep/.test(line)).join('\n');
  return { text, targets: [...text.matchAll(/`semgrep scan --config p\/default --metrics=off --error -- ([^`]+)`/g)].map((match) => match[1]) };
}

/** A repository with a changed link and a new, broken one; a.js is changed too, unless `edit` is false. */
function linked(t, { edit = true } = {}) {
  const r = repo(t);
  r.write('a.js');
  r.write('b.js');
  symlinkSync('b.js', join(r.dir, 'link.js'));
  r.git('add', '.');
  r.git('commit', '-qm', 'base');
  unlinkSync(join(r.dir, 'link.js'));
  symlinkSync('a.js', join(r.dir, 'link.js'));
  symlinkSync('nowhere.js', join(r.dir, 'new link.js'));
  if (edit) r.write('a.js', 'changed');
  return r;
}

test('a changed or an untracked symbolic link is not a scan target: semgrep refuses the whole command for one', async (t) => {
  const { dir } = linked(t);
  const { files, links, problem } = await changedFiles(dir);
  assert.deepEqual([files, links.sort(), problem], [['a.js'], ['link.js', 'new link.js'], null]);
  const { text, targets } = await staticCheck(dir, tools(t));
  assert.deepEqual(targets, ['a.js'], text);
  assert.match(text, /symbolic links?.* by hand: link\.js, 'new link\.js'$/m);
});

test('when every changed file is a symbolic link there is no scan, and the brief does not say that no file changed', async (t) => {
  const { dir } = linked(t, { edit: false });
  const { text, targets } = await staticCheck(dir, tools(t));
  assert.deepEqual(targets, [], text);
  assert.match(text, /semgrep does not run/);
  assert.match(text, /by hand: link\.js, 'new link\.js'$/m);
  assert.doesNotMatch(text, /neither --files nor git names/);
});

test('--files: a link to a file, to nothing or to a folder is named to read by hand; a file under a linked folder is scanned', async (t) => {
  const { dir, write } = linked(t);
  write('real/c.js');
  symlinkSync('real', join(dir, 'folder'));
  const env = tools(t);
  const some = await staticCheck(dir, env, ['a.js', 'link.js', 'new link.js', 'folder/', 'folder/c.js', 'gone.js']);
  assert.deepEqual(some.targets, ['a.js folder/c.js'], some.text);
  assert.match(some.text, /by hand: link\.js, 'new link\.js', folder\/$/m);
  assert.doesNotMatch(some.text, /gone\.js/);
  const only = await staticCheck(dir, env, ['link.js']);
  assert.deepEqual(only.targets, [], only.text);
  assert.match(only.text, /semgrep does not run/);
  assert.match(only.text, /by hand: link\.js$/m);
});

test('up to 100 symbolic links are named; the others are counted', async (t) => {
  const { dir } = repo(t);
  for (let n = 1; n <= 103; n += 1) symlinkSync('x', join(dir, `l${n}.js`));
  const { text } = await staticCheck(dir, tools(t));
  assert.equal(text.match(/\bl\d+\.js/g)?.length, 100, text);
  assert.match(text, /and 3 more/);
});

for (const [name, first] of [
  ['git diff ends with an error', 'case " $* " in *" diff "*" HEAD "*) exit 128;; esac'],
  ['git diff is killed, as at the time limit', 'case " $* " in *" diff "*" HEAD "*) kill -9 $$;; esac'],
  ['git ls-files fails', 'case " $* " in *" ls-files "*) exit 128;; esac'],
  ['every git command fails', 'echo "fatal: detected dubious ownership in repository" >&2; exit 128'],
]) {
  test(`${name}: the brief says that git failed, and the scan takes the project folder`, async (t) => {
    const { dir, git, write } = repo(t);
    write('a.js');
    git('add', '.');
    git('commit', '-qm', 'base');
    write('a.js', 'changed, not staged');
    const { text, targets } = await staticCheck(dir, tools(t, first));
    assert.deepEqual(targets, ['.'], text);
    assert.match(text, /git failed.* list of changed files is unknown or incomplete/);
    assert.doesNotMatch(text, /no file to scan|not a git repository/);
  });
}

test('no git on PATH: the brief says that git failed, and the scan takes the project folder', async (t) => {
  const { dir, write } = repo(t);
  write('a.js');
  const [first] = tools(t).PATH.split(delimiter);
  unlinkSync(join(first, 'git'));
  const { text, targets } = await staticCheck(dir, { ...process.env, PATH: first });
  assert.deepEqual(targets, ['.'], text);
  assert.match(text, /git failed/);
});

test('--files is a list of its own: it is scanned also where git fails', async (t) => {
  const { dir, write } = repo(t);
  write('a.js');
  const { text, targets } = await staticCheck(dir, tools(t, 'exit 128'), ['a.js']);
  assert.deepEqual(targets, ['a.js'], text);
  assert.doesNotMatch(text, /git failed/);
});

test('a folder that is not a git repository has no list: the brief says that, and the scan takes the folder', async (t) => {
  const dir = temp(t, 'sr-nogit-');
  writeFileSync(join(dir, 'a.js'), 'x');
  const { files, links } = await changedFiles(dir);
  assert.deepEqual([files, links], [[], []]);
  const { text, targets } = await staticCheck(dir, tools(t));
  assert.deepEqual(targets, ['.'], text);
  assert.match(text, /not a git repository/);
  assert.doesNotMatch(text, /git failed|no file to scan/);
});
