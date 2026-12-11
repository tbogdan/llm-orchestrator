// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// Group 10, second review. F1: an upgrade that takes back the old `general.md` removes only a regular file reached
// through no symbolic link; a link, or a file inside a linked folder, is kept and named with a reason that says so.
// F2: `install --global --harness opencode|kilo` writes exactly one agent file, `generalist.md`, to the harness's global
// agent folder, never over a file the package did not write and never through a link; uninstall removes it only when
// unchanged. The invariant: after any install, upgrade or uninstall over a tree with linked agent files and folders,
// every file the user owns still has its bytes. Temporary home directories only.
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstat, mkdir, mkdtemp, readdir, readFile, readlink, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { agentFiles } from '../adapters/agents.mjs';
import { denialFor } from '../lib/flow-gate.mjs';
import { applyInstallation, uninstallInstallation } from '../lib/installation.mjs';

const REPO = join(import.meta.dirname, '..');
const CLI = join(REPO, 'bin', 'llm-orchestrator.mjs');
const HARNESSES = ['opencode', 'kilo'];
const AGENTS = { claude: '.claude/agents', opencode: '.opencode/agent', kilo: '.kilo/agent' };
// A CLI run with the developer's PATH finds their `kilo` and `codex`, and install asks each its version (60 s allowed
// apiece): no harness binary is on this one. A run that still stalls fails here instead of holding the suite.
const spawnOptions = { encoding: 'utf8', timeout: 120_000 };
const PATH = '/usr/bin:/bin';
const sha = (text) => createHash('sha256').update(text).digest('hex');
const exists = (path) => lstat(path).then(() => true, () => false);
const put = async (path, text) => { await mkdir(dirname(path), { recursive: true }); await writeFile(path, text); };
const render = (harness, id) => agentFiles('x', harness).find(({ path }) => path === `x/${id}.md`).content;
const OLD_GENERAL = render('claude', 'general').replace(/^name: general$/m, 'name: general\nmode: subagent');

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'g10s-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const [project, home] = ['project', 'home'].map((name) => join(root, name));
  await Promise.all([mkdir(project), mkdir(home)]);
  const call = (args) => spawnSync(process.execPath, [CLI, ...args], { ...spawnOptions, cwd: root, env: { PATH, HOME: home } });
  const run = (args) => {
    const result = call(args);
    assert.equal(result.status, 0, `${args.join(' ')}: ${result.stderr}${result.stdout}`);
    return JSON.parse(result.stdout);
  };
  return {
    root, project, home, call,
    install: (harness, extra = []) => run(['install', '--project', project, '--harness', harness, ...extra, '--apply']),
    uninstall: (harness) => run(['uninstall', '--project', project, '--harness', harness, '--apply']),
    globalInstall: (harness) => run(['install', '--global', '--harness', harness, '--home', home, '--apply']),
    globalUninstall: (harness) => run(['uninstall', '--global', '--harness', harness, '--home', home, '--apply']),
  };
}

/** Records `path` with `content` as an earlier install's manifest would, so the installer believes it wrote it. */
async function claim(manifestPath, path, content, extra = {}) {
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  manifest.files = manifest.files.filter((file) => file.path !== path);
  manifest.files.push({ scope: 'project', path, hash: sha(content), kind: 'agent-file', ...extra });
  await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
}

/** The user's files: their bytes, and every link with where it points. `check` fails on any change. */
async function snapshot(files, links) {
  const bytes = new Map();
  for (const path of files) bytes.set(path, await readFile(path));
  const targets = new Map();
  for (const path of links) targets.set(path, await readlink(path));
  return async (label) => {
    for (const [path, value] of bytes) {
      assert.ok(await exists(path), `${label}: the user's ${path} still exists`);
      assert.deepEqual(await readFile(path), value, `${label}: the user's ${path} keeps its bytes`);
    }
    for (const [path, target] of targets) {
      assert.ok((await lstat(path).catch(() => null))?.isSymbolicLink(), `${label}: the user's link ${path} is still a link`);
      assert.equal(await readlink(path), target, `${label}: the user's link ${path} still points where it did`);
    }
  };
}

// ------------------------------------------------------------------ F1: the upgrade never removes through a link

for (const harness of HARNESSES) {
  test(`F1: ${harness} — an upgrade keeps a linked \`general.md\` and the file it points to, and says it is a link`, async (t) => {
    const dir = AGENTS[harness];
    const cases = [
      ['a link to a file inside the project, same bytes as the package wrote', async (fx) => {
        const real = join(fx.project, 'docs', 'my-general.md');
        await put(real, OLD_GENERAL);
        await mkdir(join(fx.project, dir), { recursive: true });
        await symlink('../../docs/my-general.md', join(fx.project, dir, 'general.md'));
        return { files: [real], links: [join(fx.project, dir, 'general.md')] };
      }],
      ['a link to a file outside the project', async (fx) => {
        const real = join(fx.root, 'outside', 'g.md');
        await put(real, OLD_GENERAL);
        await mkdir(join(fx.project, dir), { recursive: true });
        await symlink(real, join(fx.project, dir, 'general.md'));
        return { files: [real], links: [join(fx.project, dir, 'general.md')] };
      }],
      ['a linked agent folder', async (fx) => {
        const realDir = join(fx.project, 'agentreal');
        await put(join(realDir, 'general.md'), OLD_GENERAL);
        await mkdir(dirname(join(fx.project, dir)), { recursive: true });
        await rm(join(fx.project, dir), { recursive: true, force: true });
        await symlink('../agentreal', join(fx.project, dir));
        return { files: [join(realDir, 'general.md')], links: [join(fx.project, dir)] };
      }],
    ];
    for (const [label, prepare] of cases) {
      const fx = await fixture(t);
      const first = fx.install(harness);
      // The folder case moves the folder the first install wrote: start it from an empty one.
      if (label === 'a linked agent folder') await rm(join(fx.project, dir), { recursive: true, force: true });
      const { files, links } = await prepare(fx);
      await claim(first.manifestPath, `${dir}/general.md`, OLD_GENERAL);
      const check = await snapshot(files, links);
      const upgrade = fx.install(harness);
      await check(`${label}, upgrade`);
      assert.equal(upgrade.changes.some((change) => change.path === `${dir}/general.md` && change.action === 'remove'), false, `${label}: ${JSON.stringify(upgrade.changes)}`);
      assert.ok(upgrade.skipped.some((entry) => entry.target === `${dir}/general.md` && /kept/.test(entry.reason) && /symbolic link/.test(entry.reason)), `${label}: ${JSON.stringify(upgrade.skipped)}`);
      fx.uninstall(harness);
      await check(`${label}, uninstall`);
    }
  });
}

test('F1 must still remove: an unchanged package `general.md` that is a regular file reached through no link', async (t) => {
  const fx = await fixture(t);
  const first = fx.install('opencode');
  await put(join(fx.project, AGENTS.opencode, 'general.md'), OLD_GENERAL);
  await claim(first.manifestPath, `${AGENTS.opencode}/general.md`, OLD_GENERAL);
  const upgrade = fx.install('opencode');
  assert.equal(await exists(join(fx.project, AGENTS.opencode, 'general.md')), false);
  assert.ok(upgrade.changes.some((change) => change.path === `${AGENTS.opencode}/general.md` && change.action === 'remove'));
});

// ------------------------------------------------------------------ F2: a global install writes `generalist.md`

const globalAgentDir = (home, harness, config = join(home, '.config')) => join(config, harness, 'agent');

for (const harness of HARNESSES) {
  test(`F2: ${harness} — the subagent name the gate and \`dispatch\` give exists as a file after a global-only install`, async (t) => {
    const fx = await fixture(t);
    fx.globalInstall(harness);
    const refusal = denialFor('llm-orchestrator', 'generic_role', { harness });
    const fromGate = refusal.match(/when no specialist fits, `([^`]+)`/)?.[1];
    const out = spawnSync(process.execPath, [CLI, 'dispatch', '--task-type', 'INVESTIGATION', '--phase', 'evidence_collection', '--role', 'general', '--area', 'none', '--dry-run', '--harness', harness, '--project', fx.home],
      { ...spawnOptions, cwd: fx.home, env: { PATH, HOME: fx.home, LLM_ORCHESTRATOR_STATE: join(fx.home, 'state') } });
    assert.equal(out.status, 0, out.stderr);
    const fromDispatch = out.stdout.match(/, role ([a-z-]+)[,\n]/)?.[1];
    assert.equal(fromGate, 'generalist', refusal);
    assert.equal(fromDispatch, 'generalist', out.stdout);
    for (const name of new Set([fromGate, fromDispatch])) {
      const path = join(globalAgentDir(fx.home, harness), `${name}.md`);
      assert.ok(await exists(path), `${path} exists`);
      assert.equal(await readFile(path, 'utf8'), render(harness, name), 'the package render');
    }
    assert.deepEqual(await readdir(globalAgentDir(fx.home, harness)), ['generalist.md'], 'exactly one agent file');
    // Uninstall takes it back while it is unchanged.
    fx.globalUninstall(harness);
    assert.equal(await exists(join(globalAgentDir(fx.home, harness), 'generalist.md')), false);
  });

  test(`F2: ${harness} — a global install follows XDG_CONFIG_HOME for the agent folder`, async (t) => {
    const fx = await fixture(t);
    const config = join(fx.home, 'xdg');
    const input = { global: true, project: fx.home, home: fx.home, harnesses: [harness], packageRoot: REPO, stateRoot: join(fx.home, 'state'), skillsRoot: join(fx.home, 'skills'), env: { XDG_CONFIG_HOME: config } };
    const result = await applyInstallation(input);
    assert.ok(result.applicable, JSON.stringify(result.conflict_reasons));
    assert.equal(await readFile(join(globalAgentDir(fx.home, harness, config), 'generalist.md'), 'utf8'), render(harness, 'generalist'));
    assert.equal(await exists(join(fx.home, '.config', harness, 'agent')), false, 'not the default folder');
    await uninstallInstallation(input);
    assert.equal(await exists(join(globalAgentDir(fx.home, harness, config), 'generalist.md')), false);
  });

  test(`F2 must stay kept: ${harness} — a global install never overwrites, links through, or removes what it did not write`, async (t) => {
    const cases = [
      ['the user\'s own generalist.md', async (_fx, dir) => { await put(join(dir, 'generalist.md'), 'mine\n'); return { files: [join(dir, 'generalist.md')], links: [] }; }, /not written by this installer/],
      ['an identical generalist.md the package never recorded', async (_fx, dir) => { await put(join(dir, 'generalist.md'), render(harness, 'generalist')); return { files: [join(dir, 'generalist.md')], links: [] }; }, /not written by this installer/],
      ['generalist.md as a link to the user\'s file', async (fx, dir) => {
        const real = join(fx.home, 'dotfiles', 'generalist.md');
        await put(real, 'my linked agent\n');
        await mkdir(dir, { recursive: true });
        await symlink(real, join(dir, 'generalist.md'));
        return { files: [real], links: [join(dir, 'generalist.md')] };
      }, /symbolic link/],
      ['a linked agent folder', async (fx, dir) => {
        const realDir = join(fx.home, 'dotfiles', 'agents');
        await put(join(realDir, 'mine.md'), 'mine\n');
        await mkdir(dirname(dir), { recursive: true });
        await symlink(realDir, dir);
        return { files: [join(realDir, 'mine.md')], links: [dir] };
      }, /symbolic link/],
    ];
    for (const [label, prepare, reason] of cases) {
      const fx = await fixture(t);
      const dir = globalAgentDir(fx.home, harness);
      const { files, links } = await prepare(fx, dir);
      const check = await snapshot(files, links);
      const report = fx.globalInstall(harness);
      await check(`${label}, install`);
      assert.ok(report.skipped.some((entry) => entry.target.endsWith(`${harness}/agent/generalist.md`) && reason.test(entry.reason)), `${label}: ${JSON.stringify(report.skipped)}`);
      if (label === 'a linked agent folder') assert.equal(await exists(join(fx.home, 'dotfiles', 'agents', 'generalist.md')), false, 'nothing written through the link');
      fx.globalInstall(harness);
      await check(`${label}, upgrade`);
      fx.globalUninstall(harness);
      await check(`${label}, uninstall`);
    }
  });

  test(`F2 must stay kept: ${harness} — global uninstall keeps a changed \`generalist.md\` and every other agent file`, async (t) => {
    const fx = await fixture(t);
    const dir = globalAgentDir(fx.home, harness);
    await put(join(dir, 'other.md'), 'another agent\n');
    fx.globalInstall(harness);
    assert.deepEqual((await readdir(dir)).sort(), ['generalist.md', 'other.md']);
    await writeFile(join(dir, 'generalist.md'), 'edited\n');
    fx.globalUninstall(harness);
    assert.equal(await readFile(join(dir, 'generalist.md'), 'utf8'), 'edited\n');
    assert.equal(await readFile(join(dir, 'other.md'), 'utf8'), 'another agent\n');
  });
}

test('F2 must stay unchanged: Claude Code and Codex global installs write no agent file', async (t) => {
  for (const harness of ['claude', 'codex']) {
    const fx = await fixture(t);
    const report = fx.globalInstall(harness);
    assert.equal(report.files.some((file) => /agent/.test(file.kind) || /\/agents?\//.test(file.path)), false, `${harness}: ${JSON.stringify(report.files)}`);
    for (const dir of ['.claude/agents', '.codex/agents', '.agents/agents', '.config']) assert.equal(await exists(join(fx.home, dir)), false, `${harness}: ${dir}`);
  }
});

// ------------------------------------------------------------------ the invariant

test('invariant: install, upgrade and uninstall (project and global) over linked agent files and folders keep every user file\'s bytes', async (t) => {
  const fx = await fixture(t);
  // Project: every harness with agent files, every agent file the package writes claimed by an "earlier install" and
  // then replaced by a link to the user's own copy (same bytes, the hardest case), plus a linked agent folder on Kilo.
  // One harness list throughout: the default skills root, and so the manifest, depends on it.
  const first = fx.install('claude,opencode,kilo', ['--with-agents']);
  const files = [];
  const links = [];
  for (const [harness, ids] of [['claude', ['backend-fixer', 'general']], ['opencode', ['generalist', 'general']]]) {
    for (const id of ids) {
      const content = id === 'general' && harness !== 'claude' ? OLD_GENERAL : render(harness, id);
      const real = join(fx.project, 'mine', harness, `${id}.md`);
      await put(real, content);
      const link = join(fx.project, AGENTS[harness], `${id}.md`);
      await rm(link, { force: true });
      await symlink(real, link);
      await claim(first.manifestPath, `${AGENTS[harness]}/${id}.md`, content);
      files.push(real);
      links.push(link);
    }
  }
  const kiloReal = join(fx.project, 'kilo-agents');
  await rm(join(fx.project, AGENTS.kilo), { recursive: true, force: true });
  for (const [id, content] of [['generalist', render('kilo', 'generalist')], ['general', OLD_GENERAL], ['notes', 'my notes\n']]) {
    await put(join(kiloReal, `${id}.md`), content);
    files.push(join(kiloReal, `${id}.md`));
    if (id !== 'notes') await claim(first.manifestPath, `${AGENTS.kilo}/${id}.md`, content);
  }
  await symlink('../kilo-agents', join(fx.project, AGENTS.kilo));
  links.push(join(fx.project, AGENTS.kilo));

  // Global: a linked OpenCode agent folder, and a linked Kilo generalist.md, both claimed by an "earlier install".
  const config = join(fx.home, '.config');
  const ocReal = join(fx.home, 'dotfiles', 'oc-agents');
  await put(join(ocReal, 'generalist.md'), render('opencode', 'generalist'));
  await mkdir(join(config, 'opencode'), { recursive: true });
  await symlink(ocReal, join(config, 'opencode', 'agent'));
  const kiloGlobalReal = join(fx.home, 'dotfiles', 'kilo-generalist.md');
  await put(kiloGlobalReal, render('kilo', 'generalist'));
  await mkdir(join(config, 'kilo', 'agent'), { recursive: true });
  await symlink(kiloGlobalReal, join(config, 'kilo', 'agent', 'generalist.md'));
  files.push(join(ocReal, 'generalist.md'), kiloGlobalReal);
  links.push(join(config, 'opencode', 'agent'), join(config, 'kilo', 'agent', 'generalist.md'));
  const globalFirst = fx.globalInstall('codex');
  for (const [harness, path] of [['opencode', '.config/opencode/agent/generalist.md'], ['kilo', '.config/kilo/agent/generalist.md']]) {
    await claim(globalFirst.manifestPath, path, render(harness, 'generalist'), { harness });
  }

  const check = await snapshot(files, links);
  const upgrade = fx.install('claude,opencode,kilo', ['--with-agents']);
  await check('project upgrade');
  // Exercised, not skipped: every harness applied, and each linked `general.md` was met and kept as a link.
  assert.deepEqual(upgrade.applied_harnesses.sort(), ['claude', 'kilo', 'opencode'], JSON.stringify(upgrade.skipped));
  for (const harness of HARNESSES) assert.ok(upgrade.skipped.some((entry) => entry.target === `${AGENTS[harness]}/general.md` && /symbolic link/.test(entry.reason)), `${harness}: ${JSON.stringify(upgrade.skipped)}`);
  const globalUpgrade = fx.globalInstall('opencode,kilo');
  await check('global upgrade');
  for (const harness of HARNESSES) assert.ok(globalUpgrade.skipped.some((entry) => entry.target === `.config/${harness}/agent/generalist.md` && /symbolic link/.test(entry.reason)), `${harness}: ${JSON.stringify(globalUpgrade.skipped)}`);
  fx.globalInstall('opencode,kilo');
  await check('global reinstall');
  fx.uninstall('claude,opencode,kilo');
  await check('project uninstall');
  fx.globalUninstall('opencode,kilo,codex');
  await check('global uninstall');
});
