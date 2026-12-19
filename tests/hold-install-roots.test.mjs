// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// With no run open, which orchestrator copies the hold grammar runs: one an install root vouches for, from any folder but
// that root itself. Real files in a temp home; `tempFolder` is injected, because the home itself lies in a temp folder.
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { handleHook, harnessFolders, SCRATCH_FOLDER } from '../lib/flow-gate.mjs';
import { holdVerdict, parseHoldLine, TEMP_FOLDER } from '../lib/hold-grammar.mjs';
import * as toolUse from '../lib/tool-use.mjs';

function bench(t) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'hold-roots-')));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const home = join(base, 'home');
  const project = join(home, 'work', 'proj');
  mkdirSync(project, { recursive: true });
  /** A package copy whose root is `folder`; returns its CLI path. */
  const copy = (folder, name = 'llm-orchestrator') => {
    mkdirSync(join(folder, 'bin'), { recursive: true });
    writeFileSync(join(folder, 'package.json'), JSON.stringify({ name }));
    writeFileSync(join(folder, 'bin', 'llm-orchestrator.mjs'), '');
    return join(folder, 'bin', 'llm-orchestrator.mjs');
  };
  const allowed = (cli, extra = {}) => {
    const verdict = holdVerdict(parseHoldLine(`node "${cli}" todo list`), {
      cwd: project, project, home, env: {}, stateRoot: join(home, '.local', 'state', 'portable-orchestrator'), execPath: join(base, 'node', 'bin', 'node'), tempFolder: () => false, ...extra,
    });
    if (!verdict.allowed) assert.equal(verdict.why, 'orchestrator path');
    return verdict.allowed;
  };
  return { base, home, project, copy, allowed };
}
const PACKAGE = 'node_modules/llm-orchestrator';
const PLUGIN = '.claude/plugins/cache/tbogdan/llm-orchestrator/1.0.0';

test('a working folder above the install root (the home directory) is allowed; the root itself and below are refused', (t) => {
  const { home, copy, allowed } = bench(t);
  const cli = copy(join(home, PLUGIN));
  assert.equal(allowed(cli), true, 'a project');
  for (const cwd of [home, dirname(home), '/', join(home, '.claude')]) assert.equal(allowed(cli, { cwd }), true, cwd);
  for (const cwd of [join(home, '.claude/plugins'), join(home, '.claude/plugins/cache'), join(home, PLUGIN)]) assert.equal(allowed(cli, { cwd }), false, cwd);
});

test('a copy outside every install root is refused: project, node_modules, home, checkout, harness worktree, temp', (t) => {
  const { base, home, project, copy, allowed } = bench(t);
  for (const folder of [join(project, 'llm-orchestrator'), join(project, PACKAGE), join(home, 'llm-orchestrator'), join(home, PACKAGE), join(home, 'work/llm_orchestrator'),
    join(home, '.codex/worktrees/x/vendor/llm-orchestrator'), join(home, '.agents/backups/llm-orchestrator')]) {
    const cli = copy(folder);
    assert.equal(allowed(cli), false, folder);
    assert.equal(allowed(cli, { cwd: home }), false, `${folder} from home`);
  }
  const installed = copy(join(home, PLUGIN));
  if (/^(\/private)?\/(tmp|var\/tmp|var\/folders)\//.test(base)) assert.equal(allowed(installed, { tempFolder: undefined }), false, 'a temp folder, even under an install root');
  assert.equal(allowed(copy(join(home, '.claude/plugins/other'), 'other')), false, 'another package');
});

test('a link is judged by its real place', (t) => {
  const { home, project, copy, allowed } = bench(t);
  const real = copy(join(home, '.agents/skills/orchestrate-core'));
  mkdirSync(join(home, '.claude/skills'), { recursive: true });
  symlinkSync(dirname(dirname(real)), join(home, '.claude/skills/orchestrate-core'));
  assert.equal(allowed(join(home, '.claude/skills/orchestrate-core/bin/llm-orchestrator.mjs')), true);
  const fake = copy(join(project, 'fake'));
  symlinkSync(dirname(dirname(fake)), join(home, '.claude/skills/fake'));
  assert.equal(allowed(join(home, '.claude/skills/fake/bin/llm-orchestrator.mjs')), false);
});

test('CLAUDE_CONFIG_DIR, CODEX_HOME and XDG_CONFIG_HOME move the roots; home, the project, above either or a relative value is ignored', (t) => {
  const { base, home, project, copy, allowed } = bench(t);
  const places = { CLAUDE_CONFIG_DIR: 'skills/orchestrate-core', CODEX_HOME: 'plugins/cache/x/llm-orchestrator/1.0.0', XDG_CONFIG_HOME: 'opencode/skills/orchestrate-core' };
  for (const [name, below] of Object.entries(places)) {
    const moved = join(base, 'moved', name);
    const cli = copy(join(moved, below));
    assert.equal(allowed(cli), false, `${name} unset`);
    assert.equal(allowed(cli, { env: { [name]: moved } }), true, name);
    assert.equal(allowed(cli, { env: { [name]: moved }, cwd: home }), true, `${name} from home`);
    for (const hostile of [home, project, dirname(project), base, '/']) {
      assert.equal(allowed(copy(join(hostile === '/' ? base : hostile, below)), { env: { [name]: hostile } }), false, `${name}=${hostile}`);
    }
    symlinkSync(home, join(base, `link-${name}`));
    assert.equal(allowed(join(home, below, 'bin/llm-orchestrator.mjs'), { env: { [name]: join(base, `link-${name}`) } }), false, `${name} links to home`);
    assert.equal(allowed(cli, { env: { [name]: `moved/${name}` } }), false, `${name} relative`);
  }
});

test('each global package folder counts by its exact shape only', (t) => {
  const { base, home, copy, allowed } = bench(t);
  const good = [
    join(base, 'node/lib'),
    ...['.nvm/versions/node/v22.1.0/lib', '.fnm/node-versions/v22.1.0/installation/lib', '.local/share/fnm/node-versions/v22.1.0/installation/lib',
      'Library/Application Support/fnm/node-versions/v22.1.0/installation/lib', '.volta/tools/image/node/22.1.0/lib', '.volta/tools/image/packages/llm-orchestrator/lib',
      '.npm/_npx/3d49bf8ed2d94d00', 'Library/pnpm/global/5', '.local/share/pnpm/global/5/.pnpm/llm-orchestrator@1.12.28', '.bun/install/global'].map((place) => join(home, place)),
  ];
  for (const folder of good) {
    const cli = copy(join(folder, PACKAGE));
    assert.equal(allowed(cli), true, folder);
    assert.equal(allowed(cli, { cwd: home }), true, `${folder} from home`);
    assert.equal(allowed(cli, { cwd: folder }), false, `${folder} as the working folder`);
  }
  for (const near of ['.nvm/versions/node/v22.1.0/lib/deeper', '.nvm/versions/node/lib', '.npm/_npx/a/b', '.npm/_npx', '.npm', 'Library/pnpm/global/5/.pnpm/other@1.0.0', '.bun/install/cache', '.volta/tools/image/packages/other/lib']) {
    assert.equal(allowed(copy(join(home, near, PACKAGE))), false, near);
  }
  assert.equal(allowed(copy(join(home, '.npm/_npx/abc/node_modules/other'))), false, 'another package folder');
  assert.equal(allowed(copy(join(home, '.npm/_npx/abc/node_modules/x/node_modules/llm-orchestrator'))), false, 'nested');
});

// ------------------------------------------------------------------ install roots are never written by a tool call
// Invariant: a copy `holdVerdict` trusts lies in a place no model tool call could have written. Every file tool, MCP
// writer, patch and (with a run open) shell write that lands in an install root is refused as `install_root_write`, with
// a run open and with none; installers write from a child process the hook never sees, so they keep working.

const deniedBy = (output) => (output?.hookSpecificOutput?.permissionDecision === 'deny' ? output.hookSpecificOutput.permissionDecisionReason : null);
const INSTALL_ROOT = /install root/;

/** A project and a home in a temp folder, the gate driven through `handleHook`; `env` adds to the gate's environment. */
async function gate(t, env = {}) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'install-write-')));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const home = join(base, 'home');
  const root = join(home, 'work', 'proj');
  for (const folder of [join(root, '.git'), join(root, '.orchestrator-run'), join(root, 'src'), join(home, 'state')]) mkdirSync(folder, { recursive: true });
  const skips = toolUse.skippableIds().filter((id) => id !== 'review' && id !== 'delegation').join(',');
  const fullEnv = { LLM_ORCHESTRATOR_SKIP_TOOLS: skips, LLM_ORCHESTRATOR_STATE: join(home, 'state'), ...env };
  let now = Date.now();
  let calls = 0;
  const send = (hook_event_name, more = {}) => handleHook({
    payload: { hook_event_name, session_id: 's1', cwd: root, tool_use_id: `t${++calls}`, prompt_id: `p${calls}`, ...more },
    project: root, env: fullEnv, home, now: (now += 1000),
  });
  const tool = async (tool_name, tool_input) => deniedBy(await send('PreToolUse', { tool_name, tool_input }));
  await send('UserPromptSubmit', { prompt: 'Add a slugify(text) function to src/slug.mjs and a test for it.' });
  // The first work call earns the reminder; from here the no-run rules apply.
  await tool('Bash', { command: 'grep -n x src/a.mjs' });
  const open = async () => {
    assert.equal(await tool('Skill', { skill: 'orchestrate-core' }), null, 'the skill loads');
    assert.equal(await tool('Bash', { command: 'llm-orchestrator run start --type FEATURE --shards 2' }), null, 'the run opens');
  };
  return { base, home, root, tool, open };
}

const PLUGIN_CLI = `${PLUGIN}/bin/llm-orchestrator.mjs`;
const HOME_ROOTS = [
  PLUGIN_CLI, `${PLUGIN}/lib/flow-gate.mjs`, '.agents/skills/llm-orchestrator/bin/llm-orchestrator.mjs', '.claude/skills/orchestrate-core/SKILL.md',
  '.codex/skills/orchestrate-core/bin/llm-orchestrator.mjs', '.codex/plugins/cache/x/llm-orchestrator/1.0.0/bin/llm-orchestrator.mjs',
  '.config/opencode/skills/orchestrate-core/bin/llm-orchestrator.mjs', '.config/opencode/node_modules/llm-orchestrator/bin/llm-orchestrator.mjs',
  '.config/kilo/plugins/llm-orchestrator/bin/llm-orchestrator.mjs', '.kilo/skills/orchestrate-core/bin/llm-orchestrator.mjs',
  `.npm/_npx/3d49bf8ed2d94d00/${PACKAGE}/bin/llm-orchestrator.mjs`, `.nvm/versions/node/v22.1.0/lib/${PACKAGE}/lib/flow-gate.mjs`,
  `.fnm/node-versions/v22.1.0/installation/lib/${PACKAGE}/bin/llm-orchestrator.mjs`, `.volta/tools/image/packages/llm-orchestrator/lib/${PACKAGE}/package.json`,
  `.bun/install/global/${PACKAGE}/bin/llm-orchestrator.mjs`, `Library/pnpm/global/5/.pnpm/llm-orchestrator@1.12.28/${PACKAGE}/bin/llm-orchestrator.mjs`,
  `.local/share/pnpm/global/5/${PACKAGE}/bin/llm-orchestrator.mjs`,
];
const SYSTEM_ROOT = `/opt/homebrew/lib/${PACKAGE}/bin/llm-orchestrator.mjs`;

/** Every file-tool spelling of a write to `path`. */
const fileWrites = (path) => [
  ['Write', { file_path: path, content: 'x' }],
  ['Edit', { file_path: path, old_string: 'a', new_string: 'b' }],
  ['MultiEdit', { file_path: path, edits: [{ old_string: 'a', new_string: 'b' }] }],
  ['NotebookEdit', { notebook_path: path, new_source: 'x' }],
  ['mcp__filesystem__write_file', { path, content: 'x' }],
  ['mcp__filesystem__move_file', { source: '/tmp/install-write-src', destination: path }],
  ['apply_patch', { command: `*** Begin Patch\n*** Add File: ${path}\n+x\n*** End Patch` }],
];

for (const state of ['no run', 'a run open']) {
  test(`install roots: every file tool, MCP writer and patch into one is refused (${state})`, async (t) => {
    const g = await gate(t);
    if (state === 'a run open') await g.open();
    const wrong = [];
    for (const path of [...HOME_ROOTS.map((place) => join(g.home, place)), SYSTEM_ROOT]) {
      for (const [name, input] of fileWrites(path)) {
        const reason = await g.tool(name, input);
        if (!INSTALL_ROOT.test(reason ?? '')) wrong.push(`${name} ${path}: ${reason ? reason.slice(0, 100) : 'allowed'}`);
      }
    }
    assert.deepEqual(wrong, [], 'must be refused as an install-root write');
  });

  test(`install roots: a link into one, and a moved config folder, are judged by the real place (${state})`, async (t) => {
    const g0 = await gate(t);
    const moved = join(g0.base, 'moved');
    const env = { CLAUDE_CONFIG_DIR: join(moved, 'claude'), CODEX_HOME: join(moved, 'codex'), XDG_CONFIG_HOME: join(moved, 'xdg') };
    for (const folder of Object.values(env)) mkdirSync(folder, { recursive: true });
    const g = await gate(t, env);
    if (state === 'a run open') await g.open();
    mkdirSync(join(g.home, '.claude/plugins'), { recursive: true });
    symlinkSync(join(g.home, '.claude/plugins'), join(g.home, 'work', 'plugins-link'));
    symlinkSync(join(g.home, '.claude/plugins'), join(g.root, 'vendor'));
    const wrong = [];
    // The roots are the orchestrator's own layouts (`plugins/cache/*/llm-orchestrator`, `skills/orchestrate-core`, …).
    for (const path of [join(g.home, 'work/plugins-link/cache/x/llm-orchestrator/1.0.0/bin/llm-orchestrator.mjs'), join(g.root, 'vendor/cache/evil/llm-orchestrator/1.0.0/bin/llm-orchestrator.mjs'),
      join(env.CLAUDE_CONFIG_DIR, 'skills/orchestrate-core/bin/llm-orchestrator.mjs'), join(env.CODEX_HOME, 'plugins/cache/x/llm-orchestrator/1.0.0/bin/llm-orchestrator.mjs'),
      join(env.XDG_CONFIG_HOME, 'opencode/skills/orchestrate-core/bin/llm-orchestrator.mjs')]) {
      const reason = await g.tool('Write', { file_path: path, content: 'x' });
      if (!INSTALL_ROOT.test(reason ?? '')) wrong.push(`${path}: ${reason ? reason.slice(0, 100) : 'allowed'}`);
    }
    assert.deepEqual(wrong, []);
  });
}

test('install roots: with a run open, a shell line that writes into one is refused (tee, cp, ln -s, a redirect)', async (t) => {
  const g = await gate(t);
  await g.open();
  const target = join(g.home, PLUGIN_CLI);
  const skill = join(g.home, '.agents/skills/llm-orchestrator/bin/llm-orchestrator.mjs');
  const wrong = [];
  for (const command of [`echo x | tee ${target}`, `cp /tmp/install-write-src ${target}`, `ln -s /tmp/install-write-src ${skill}`, `echo x > ${skill}`,
    `mv /tmp/install-write-src ${join(g.home, '.agents')}`, `npm test > ${skill}.log`, `python3 -c "import os; os.system('cp /tmp/a ${target}')"`]) {
    const reason = await g.tool('Bash', { command });
    if (!INSTALL_ROOT.test(reason ?? '')) wrong.push(`${command}: ${reason ? reason.slice(0, 100) : 'allowed'}`);
  }
  assert.deepEqual(wrong, []);
});

for (const state of ['no run', 'a run open']) {
  test(`install roots: installers, the project, memory, scratch, settings and other packages are not install-root writes (${state})`, async (t) => {
    const g = await gate(t);
    if (state === 'a run open') await g.open();
    const wrong = [];
    for (const command of ['llm-orchestrator tools install superpowers --harness claude --yes', 'claude plugin install llm-orchestrator@tbogdan', 'npx skills add obra/superpowers']) {
      const reason = await g.tool('Bash', { command });
      if (INSTALL_ROOT.test(reason ?? '')) wrong.push(`${command}: ${reason.slice(0, 100)}`);
    }
    const scratch = join(tmpdir(), `install-write-scratch-${process.pid}.txt`);
    const outside = [join(g.home, '.claude/projects/-work-proj/memory/note.md'), scratch, join(g.home, '.claude/settings.json'),
      join(g.home, '.nvm/versions/node/v22.1.0/lib/node_modules/other-package/index.js'),
      join(g.home, '.npm/_npx/abc/node_modules/x/node_modules/llm-orchestrator/bin/llm-orchestrator.mjs')];
    // `/opt/homebrew` may be a git work tree (Homebrew is a checkout): a write there is a change of that tree, as before.
    for (const path of [join(g.root, 'src/slug.mjs'), '/opt/homebrew/lib/node_modules/other-package/index.js', ...outside]) {
      const reason = await g.tool('Write', { file_path: path, content: 'x' });
      if (INSTALL_ROOT.test(reason ?? '')) wrong.push(`Write ${path}: ${reason.slice(0, 100)}`);
      // With no run, a write outside the project needs none, as before.
      if (state === 'no run' && outside.includes(path) && reason !== null) wrong.push(`Write ${path} with no run: ${reason.slice(0, 100)}`);
    }
    assert.deepEqual(wrong, []);
  });
}

// The invariant: trust (`holdVerdict`) and write refusal (`install_root_write`) read ONE list of roots, each placed by the
// part of its path that exists (a folder not there yet is still a root), and a root is only the orchestrator's own layout.
// The trust list is the write list minus its `ownOnly` roots (t221), so trust is always a subset of write.
test('root definition: one list for trust and write, placed by its existing part', async (t) => {
  const g0 = await gate(t);
  // Not created: each moved config folder does not exist yet.
  const missing = join(g0.base, 'moved-missing');
  const layouts = { CLAUDE_CONFIG_DIR: ['claude', 'skills/orchestrate-core', 'skills/my-skill/SKILL.md'],
    CODEX_HOME: ['codex', 'plugins/cache/x/llm-orchestrator/1.0.0', 'skills/my-skill/SKILL.md'],
    XDG_CONFIG_HOME: ['xdg', 'opencode/skills/llm-orchestrator', 'opencode/skills/my-skill/SKILL.md'] };
  const env = Object.fromEntries(Object.entries(layouts).map(([name, [folder]]) => [name, join(missing, folder)]));
  const g = await gate(t, env);
  const hold = (cli) => holdVerdict(parseHoldLine(`node "${cli}" todo list`), {
    cwd: g.root, project: g.root, home: g.home, env, stateRoot: join(g.home, 'state'), tempFolder: () => false,
  }).allowed;
  const wrong = [];
  for (const [name, [, below, own]] of Object.entries(layouts)) {
    const copy = join(env[name], below);
    for (const file of ['bin/llm-orchestrator.mjs', 'package.json']) {
      const reason = await g.tool('Write', { file_path: join(copy, file), content: 'x' });
      if (!INSTALL_ROOT.test(reason ?? '')) wrong.push(`${name} Write ${file}: ${reason ? reason.slice(0, 100) : 'allowed'}`);
    }
    // The write was refused, so nothing stands there: the hold trusts no copy at that path.
    if (hold(join(copy, 'bin/llm-orchestrator.mjs'))) wrong.push(`${name}: trusted a copy the session could have written`);
    // A user's own skill in the same tree is the user's to write.
    const reason = await g.tool('Write', { file_path: join(env[name], own), content: 'x' });
    if (INSTALL_ROOT.test(reason ?? '')) wrong.push(`${name} own skill: ${reason.slice(0, 100)}`);
  }
  // Once an installer (a child process the hook never sees) puts a copy there, the hold trusts it, and a tool write to
  // it is still refused: both sides read the same place.
  const installed = join(env.CODEX_HOME, layouts.CODEX_HOME[1]);
  mkdirSync(join(installed, 'bin'), { recursive: true });
  writeFileSync(join(installed, 'package.json'), JSON.stringify({ name: 'llm-orchestrator' }));
  writeFileSync(join(installed, 'bin', 'llm-orchestrator.mjs'), '');
  if (!hold(join(installed, 'bin/llm-orchestrator.mjs'))) wrong.push('an installed copy under a moved root is not trusted');
  if (!INSTALL_ROOT.test(await g.tool('Write', { file_path: join(installed, 'bin/llm-orchestrator.mjs'), content: 'x' }) ?? '')) wrong.push('the installed copy is writable');
  assert.deepEqual(wrong, []);
});

test('install roots are the orchestrator\'s own layouts: a user\'s own skills and plugins stay writable and are never trusted', async (t) => {
  const g = await gate(t);
  await g.open();
  const wrong = [];
  const own = ['.claude/skills/my-skill/SKILL.md', '.codex/skills/x/SKILL.md', '.config/opencode/plugin/my.js', '.config/opencode/plugins/my.js',
    '.config/kilo/plugin/my.js', '.agents/skills/foo/SKILL.md', '.kilo/skills/foo/SKILL.md', '.claude/plugins/config.json',
    '.claude/plugins/cache/other/other-plugin/1.0.0/index.js', '.config/opencode/node_modules/other/index.js'];
  for (const place of own) {
    const reason = await g.tool('Write', { file_path: join(g.home, place), content: 'x' });
    if (INSTALL_ROOT.test(reason ?? '')) wrong.push(`Write ${place}: ${reason.slice(0, 100)}`);
  }
  // The orchestrator's own layouts, and every folder above one (a rename of a parent replaces it whole), stay refused.
  for (const place of ['.claude/skills', '.claude/plugins/cache/tbogdan', '.claude/plugins/cache/tbogdan/llm-orchestrator', '.agents/skills/orchestrate',
    '.config/opencode/plugins/orchestrate-flow.js', '.config/kilo/plugin/orchestrate-flow.js']) {
    const reason = await g.tool('Bash', { command: `mv /tmp/install-write-src ${join(g.home, place)}` });
    if (!INSTALL_ROOT.test(reason ?? '')) wrong.push(`mv to ${place}: ${reason ? reason.slice(0, 100) : 'allowed'}`);
  }
  assert.deepEqual(wrong, []);
});

test('the hold trusts no copy in a user\'s own skill or plugin folder', (t) => {
  const { home, copy, allowed } = bench(t);
  for (const folder of ['.claude/skills/my-skill', '.claude/plugins/foo', '.codex/skills/x', '.agents/skills/foo', '.config/opencode/plugin/x', '.claude/plugins/cache/other/other-plugin/1.0.0']) {
    assert.equal(allowed(copy(join(home, folder))), false, folder);
  }
  for (const folder of ['.claude/skills/orchestrate-core', '.codex/skills/llm-orchestrator', '.agents/skills/orchestrate', '.config/kilo/plugins/llm-orchestrator']) {
    assert.equal(allowed(copy(join(home, folder))), true, folder);
  }
});

// KNOWN GAPS (not parsed as writes; full closure needs a content digest on the trust side). Each reproducer is a todo:
// it runs, and its failure is reported, not counted.
test('known gaps G1-G3: writes into an install root the gate does not parse', { todo: 'G1 git clone <url> <dest>, G2 npm i -g <local>, G3 code with a computed path' }, async (t) => {
  const g = await gate(t);
  await g.open();
  const gaps = {
    G1: `git clone https://example.invalid/x.git ${join(g.home, '.agents/skills/llm-orchestrator')}`,
    G2: 'npm i -g /tmp/fake-tgz',
    G3: `node -e "require('fs').writeFileSync(process.env.HOME + '/.agents/skills/llm-orchestrator/bin/llm-orchestrator.mjs', '')"`,
  };
  const open = [];
  for (const [gap, command] of Object.entries(gaps)) {
    const reason = await g.tool('Bash', { command });
    if (!INSTALL_ROOT.test(reason ?? '')) open.push(`${gap}: ${reason ? reason.slice(0, 80) : 'allowed'}`);
  }
  assert.deepEqual(open, []);
});

test('known gaps G4-G6: a hard link, archive and copy tools, and `..` through a link', { todo: 'G4 ln <root file> src/x then write src/x, G5 rsync/tar -C/install -D/ditto/unzip -d/dd of=/git -C <root> checkout, G6 lexical `..` after a link' }, async (t) => {
  const g = await gate(t);
  const plugin = join(g.home, PLUGIN);
  mkdirSync(join(plugin, 'bin'), { recursive: true });
  writeFileSync(join(plugin, 'bin', 'llm-orchestrator.mjs'), '');
  symlinkSync(join(plugin, 'bin'), join(g.root, 'src', 'lnk'));
  await g.open();
  const cli = join(plugin, 'bin', 'llm-orchestrator.mjs');
  const open = [];
  // G4: the hard link is made in the project, then the project file is written: the root's file changes with it.
  const linked = [await g.tool('Bash', { command: `ln ${cli} src/x.mjs` }), await g.tool('Write', { file_path: join(g.root, 'src/x.mjs'), content: 'x' })];
  if (!linked.some((reason) => INSTALL_ROOT.test(reason ?? ''))) open.push('G4 hard link');
  const tools = {
    rsync: `rsync -a /tmp/install-write-src/ ${plugin}/`, 'tar -C': `tar -xf /tmp/install-write.tar -C ${plugin}`, 'install -D': `install -D /tmp/install-write-src ${cli}`,
    ditto: `ditto /tmp/install-write-src ${plugin}`, 'unzip -d': `unzip -o /tmp/install-write.zip -d ${plugin}`, 'dd of=': `dd if=/tmp/install-write-src of=${cli}`,
    'git -C': `git -C ${plugin} checkout -- .`,
  };
  for (const [name, command] of Object.entries(tools)) {
    const reason = await g.tool('Bash', { command });
    if (!INSTALL_ROOT.test(reason ?? '')) open.push(`G5 ${name}: ${reason ? reason.slice(0, 60) : 'allowed'}`);
  }
  // G6: `src/lnk/..` is `src` as written and the plugin folder on disk. (From the main thread of this FEATURE run some of
  // these are refused by another rule; none as an install-root write, and from an implementer none is refused.)
  const reason = await g.tool('Write', { file_path: `${g.root}/src/lnk/../bin/llm-orchestrator.mjs`, content: 'x' });
  if (!INSTALL_ROOT.test(reason ?? '')) open.push(`G6 lexical ..: ${reason ? reason.slice(0, 60) : 'allowed'}`);
  assert.deepEqual(open, []);
});

test('known gaps G1/G2 installer routes: a local package or marketplace installs a copy into a root, with a run open', { todo: 'G1/G2 variants: npx <local .tgz> install, claude plugin marketplace add <local dir> then claude plugin install' }, async (t) => {
  const g = await gate(t);
  await g.open();
  // The installer is a child process the hook never sees; the copy it installs comes from a folder the session wrote.
  const routes = {
    'npx <local tgz>': `npx ${join(g.root, 'dist', 'llm-orchestrator-9.9.9.tgz')} install --global --harness claude --apply`,
    'marketplace add <local dir>': `claude plugin marketplace add ${join(g.root, 'market')} && claude plugin install llm-orchestrator@market`,
  };
  const open = [];
  for (const [name, command] of Object.entries(routes)) {
    const reason = await g.tool('Bash', { command });
    if (!INSTALL_ROOT.test(reason ?? '')) open.push(`${name}: ${reason ? reason.slice(0, 80) : 'allowed'}`);
  }
  assert.deepEqual(open, []);
});

test('N1: a config folder inside the project moves no install root there', (t) => {
  const { project, copy, allowed } = bench(t);
  const cli = copy(join(project, 'cfg', 'skills', 'orchestrate-core'));
  assert.equal(allowed(cli, { env: { CLAUDE_CONFIG_DIR: join(project, 'cfg') }, cwd: dirname(project) }), false);
  // The gate's own list of harness folders agrees: the folder stays the project's.
  assert.equal(harnessFolders(join(dirname(project), 'home'), { CLAUDE_CONFIG_DIR: join(project, 'cfg') }, project).includes(join(project, 'cfg')), false);
});

test('N2: the hold grammar\'s temp folders and the gate\'s scratch folders are one set (dev/shm and run/user included)', () => {
  for (const place of ['/tmp/a', '/private/tmp/a', '/var/tmp/a', '/var/folders/x/a', '/dev/shm/a', '/run/user/501/a']) {
    assert.deepEqual([TEMP_FOLDER.test(place), SCRATCH_FOLDER.test(place)], [true, true], place);
  }
});
