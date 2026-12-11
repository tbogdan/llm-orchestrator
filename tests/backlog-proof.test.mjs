// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// The snapshot behind a kept review (lib/tree-proof.mjs), on real git repositories:
// - the "only text files differ" hint names a positive list (README*, CHANGELOG*, docs/**/*.md) with the mode unchanged;
//   any other file, or a mode change, gives no hint;
// - what git reads for the repository is in the snapshot: `.git/info/attributes` and every `.git/modules/**` config and hook;
// - a symlink that resolves outside every root gives no proof;
// - only the root's own ledger is left out: a `.orchestrator-run` deeper in the tree is project code like any other.
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmod, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { compareSnapshots, takeSnapshot } from '../lib/tree-proof.mjs';

const GIT_ENV = { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@invalid' };
const ENV = { ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_') && !name.startsWith('LLM_ORCHESTRATOR_'))), ...GIT_ENV };

function git(cwd, ...args) {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8', env: ENV });
  assert.equal(result.status, 0, `setup: git ${args.join(' ')}: ${result.stderr}`);
}

async function put(root, relative, content) {
  await mkdir(dirname(join(root, relative)), { recursive: true });
  await writeFile(join(root, relative), content);
}

const FILES = {
  'README.md': '# fixture\n',
  'CHANGELOG.md': '# changes\n',
  'docs/guide/setup.md': '# setup\n',
  'requirements.txt': 'requests==2.0\n',
  'CMakeLists.txt': 'project(x)\n',
  'policies/execution.md': '# policy\n',
  'SKILL.md': '# skill\n',
  'src/a.mjs': 'export const a = 1;\n',
};

/** A committed repository in a fresh directory; `base` holds it and room beside it. */
async function repository(t) {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'backlog-proof-')));
  t.after(() => rm(base, { recursive: true, force: true }));
  const root = join(base, 'project');
  await mkdir(root, { recursive: true });
  git(root, 'init', '-q');
  for (const [path, content] of Object.entries(FILES)) await put(root, path, content);
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'init');
  return { base, root };
}

const snap = (root) => takeSnapshot([root], { project: root, env: ENV, until: Date.now() + 30_000 });

/** What differs after `change` runs on the repository. */
async function differsAfter(root, change) {
  const before = await snap(root);
  assert.ok(before, 'setup: a snapshot before');
  await change();
  const after = await snap(root);
  assert.ok(after, 'setup: a snapshot after');
  return compareSnapshots(before, after);
}

for (const path of ['README.md', 'CHANGELOG.md', 'docs/guide/setup.md']) {
  test(`hint: a change to ${path} alone reads as only text files differing`, async (t) => {
    const { root } = await repository(t);
    const differs = await differsAfter(root, () => put(root, path, 'changed\n'));
    assert.equal(differs?.textOnly, true, path);
  });
}

for (const path of ['requirements.txt', 'CMakeLists.txt', 'policies/execution.md', 'SKILL.md']) {
  test(`hint: a change to ${path} gives no text-only hint`, async (t) => {
    const { root } = await repository(t);
    const differs = await differsAfter(root, () => put(root, path, 'changed\n'));
    assert.ok(differs, 'the files differ');
    assert.notEqual(differs.textOnly, true, path);
  });
}

test('hint: a mode change on README.md gives no text-only hint', async (t) => {
  const { root } = await repository(t);
  const differs = await differsAfter(root, () => chmod(join(root, 'README.md'), 0o755));
  assert.ok(differs, 'the files differ');
  assert.notEqual(differs.textOnly, true);
});

test('snapshot: a change to .git/info/attributes is seen', async (t) => {
  const { root } = await repository(t);
  const differs = await differsAfter(root, () => put(root, '.git/info/attributes', '*.mjs filter=x\n'));
  assert.ok(differs, '.git/info/attributes is read');
});

for (const path of ['.git/modules/lib/config', '.git/modules/lib/hooks/pre-commit', '.git/modules/lib/modules/inner/config', '.git/modules/lib/modules/inner/hooks/post-checkout']) {
  test(`snapshot: a change to ${path} is seen`, async (t) => {
    const { root } = await repository(t);
    for (const file of ['.git/modules/lib/config', '.git/modules/lib/hooks/pre-commit', '.git/modules/lib/modules/inner/config', '.git/modules/lib/modules/inner/hooks/post-checkout']) {
      await put(root, file, 'before\n');
    }
    const differs = await differsAfter(root, () => put(root, path, 'after\n'));
    assert.ok(differs, `${path} is read`);
  });
}

test('snapshot: a symlink that resolves outside every root gives no proof; one inside the root does', async (t) => {
  const { base, root } = await repository(t);
  await put(base, 'outside/target.mjs', 'export const x = 1;\n');
  await symlink('src/a.mjs', join(root, 'inside-link.mjs'));
  assert.ok(await snap(root), 'a link inside the root keeps the proof');
  await symlink(join(base, 'outside', 'target.mjs'), join(root, 'outside-link.mjs'));
  assert.equal(await snap(root), null, 'a link outside every root');
});

test('snapshot: a relative symlink climbing out of the root gives no proof', async (t) => {
  const { base, root } = await repository(t);
  await put(base, 'outside/target.mjs', 'export const x = 1;\n');
  await symlink('../outside/target.mjs', join(root, 'up-link.mjs'));
  assert.equal(await snap(root), null);
});

test('ledger: only the root\'s own .orchestrator-run is left out', async (t) => {
  const { root } = await repository(t);
  await put(root, '.orchestrator-run/sessions/s1.json', '{}\n');
  await put(root, 'src/.orchestrator-run/x.mjs', 'export const x = 1;\n');
  const ledger = await differsAfter(root, () => put(root, '.orchestrator-run/sessions/s1.json', '{"changed":true}\n'));
  assert.equal(ledger, null, 'the root ledger is not read');
  const nested = await differsAfter(root, () => put(root, 'src/.orchestrator-run/x.mjs', 'export const x = 2;\n'));
  assert.ok(nested, 'src/.orchestrator-run/x.mjs voids the proof');
});

test('snapshot: a hook that links out of every root gives no proof', async (t) => {
  const { base, root } = await repository(t);
  await put(base, 'outside/hook.sh', '#!/bin/sh\n');
  await symlink(join(base, 'outside', 'hook.sh'), join(root, '.git', 'hooks', 'pre-commit'));
  assert.equal(await snap(root), null);
});
