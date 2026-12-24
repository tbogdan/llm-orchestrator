// A marketplace pinned to a commit needs a new enough Claude Code: `tools install` says so before it runs anything.
import './state-preload.mjs';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const CLI = fileURLToPath(new URL('../bin/tools.mjs', import.meta.url));
const REGISTRY = JSON.parse(await readFile(new URL('../registries/preferred-tools.json', import.meta.url), 'utf8')).tools;

/** `tools install <id> --yes` (caveman: a commit-pinned Claude marketplace with two steps) with a fake `claude` on PATH that answers `--version` with `answer`. */
async function install(t, answer, id = 'caveman') {
  const base = await mkdtemp(join(tmpdir(), 'claude-version-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const bin = join(base, 'bin');
  const calls = join(base, 'calls');
  await mkdir(bin);
  await mkdir(join(base, 'project'));
  await writeFile(join(bin, 'claude'), `#!/bin/sh\nif [ "$1" = "--version" ]; then ${answer}; exit 0; fi\necho "$*" >> "${calls}"\n`);
  await chmod(join(bin, 'claude'), 0o755);
  const env = { HOME: base, PATH: `${bin}:/usr/bin:/bin`, LLM_ORCHESTRATOR_STATE_DIR: join(base, 'state') };
  const result = await promisify(execFile)(process.execPath, [CLI, 'install', id, '--harness', 'claude', '--yes', '--project', join(base, 'project')], { env })
    .then(({ stdout }) => ({ code: 0, stdout }), (error) => ({ code: error.code, stdout: `${error.stdout}${error.stderr}` }));
  return { ...result, calls: await readFile(calls, 'utf8').catch(() => '') };
}

test('an older Claude Code stops the install before any step, in one line', async (t) => {
  const { code, stdout, calls } = await install(t, 'echo "2.1.310 (Claude Code)"');
  assert.equal(calls, '', 'no step ran');
  assert.equal(code, 2);
  const line = stdout.split('\n').find((text) => text.includes('claude update'));
  assert.match(line ?? '', /: failed .*2\.1\.310.*2\.1\.324.*claude update/);
});

test('the minimum version itself and newer ones run the steps', async (t) => {
  for (const version of ['2.1.324', '2.2.0', '10.0.0']) {
    const { code, stdout, calls } = await install(t, `echo "${version} (Claude Code)"`);
    assert.equal(code, 0, stdout);
    assert.equal(calls.trim().split('\n').length, 2, version);
  }
});

test('a version that cannot be read is a warning, not a stop', async (t) => {
  const { code, stdout, calls } = await install(t, 'echo "unreleased build"');
  assert.equal(code, 0, stdout);
  assert.equal(calls.trim().split('\n').length, 2);
  assert.match(stdout, /note: warning: .*2\.1\.324/);
});

test('every commit-pinned Claude marketplace step records its minimum version beside the pin', () => {
  const pinned = REGISTRY.flatMap((tool) => (Array.isArray(tool.install_steps?.claude) ? tool.install_steps.claude : [])
    .map((entry) => (typeof entry === 'string' ? { command: entry } : entry))
    .filter((entry) => /^claude plugin marketplace add \S+#[0-9a-f]{40}$/.test(entry.command))
    .map((entry) => ({ id: tool.id, min: entry.min_claude_version })));
  assert.equal(pinned.length, 3, 'mempalace, design-system and caveman: trailofbits-security no longer adds a marketplace');
  assert.deepEqual(pinned.filter((entry) => entry.min !== '2.1.324'), []);
});
