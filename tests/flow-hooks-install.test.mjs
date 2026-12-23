// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
import './state-preload.mjs';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

import { applyInstallation, planInstallation, planUninstall, uninstallInstallation } from '../lib/installation.mjs';
import { FLOW_MARKER, pluginHooksFile, extractFlowGroups, claudeHookGroups, codexHookGroups } from '../adapters/hooks.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));

async function fixture() {
  const base = await mkdtemp(join(tmpdir(), 'flow-hooks-'));
  const project = join(base, 'project');
  await mkdir(project, { recursive: true });
  return { base, project, stateRoot: join(base, 'state'), skillsRoot: join(base, 'skills'), prompts: join(base, 'prompts') };
}

const options = (fx, extra = {}) => ({ project: fx.project, packageRoot: root, stateRoot: fx.stateRoot, skillsRoot: fx.skillsRoot, harnesses: ['claude'], ...extra });
const readJson = async (path) => JSON.parse(await readFile(path, 'utf8'));

const USER_SETTINGS = {
  permissions: { allow: ['Bash(npm test)'] },
  hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'echo user-hook' }] }] },
};

test('claude: flow hooks merge into .claude/settings.json and leave everything else untouched', async () => {
  const fx = await fixture();
  const settingsPath = join(fx.project, '.claude', 'settings.json');
  await mkdir(join(fx.project, '.claude'), { recursive: true });
  await writeFile(settingsPath, `${JSON.stringify(USER_SETTINGS, null, 2)}\n`);

  const first = await applyInstallation(options(fx));
  assert.deepEqual(first.conflicts, []);
  const settings = await readJson(settingsPath);
  assert.deepEqual(settings.permissions, USER_SETTINGS.permissions);
  assert.equal(settings.hooks.PreToolUse[0].hooks[0].command, 'echo user-hook', 'the user hook stays first and unchanged');
  assert.deepEqual(settings.hooks.PostToolUse.slice(-3).map(({ matcher }) => matcher), ['AskUserQuestion', 'Bash', 'Write|Edit|MultiEdit|NotebookEdit'], 'no other tool call starts the gate after it ran');
  assert.equal(settings.hooks.PostToolUseFailure.at(-1).matcher, 'Bash', 'a failed shell call reaches the gate too');
  for (const event of ['SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'PostToolUseFailure', 'SubagentStart', 'SubagentStop', 'Stop', 'SessionEnd']) {
    assert.ok(settings.hooks[event].some((group) => group.hooks[0].command.includes(FLOW_MARKER)), `${event} flow hook missing`);
  }
  assert.equal(first.manifest.json_entries.length, 1);
  assert.equal(first.manifest.json_entries[0].created_file, false);
  assert.ok(!first.manifest.files.some((file) => file.path === '.claude/settings.json'), 'the settings file itself is never owned');

  const second = await applyInstallation(options(fx));
  assert.deepEqual(second.changes, [], 'a second install is a no-op');

  const removed = await uninstallInstallation(options(fx));
  assert.ok(removed.changes.some((change) => change.path === '.claude/settings.json' && change.action === 'remove-hooks'));
  assert.deepEqual(await readJson(settingsPath), USER_SETTINGS, 'uninstall restores the user settings exactly');
});

test('claude: a hand-edited flow hook is a conflict, not an overwrite', async () => {
  const fx = await fixture();
  await applyInstallation(options(fx));
  const settingsPath = join(fx.project, '.claude', 'settings.json');
  const settings = await readJson(settingsPath);
  settings.hooks.PreToolUse[0].hooks[0].timeout = 99;
  await writeFile(settingsPath, JSON.stringify(settings));
  const plan = await planInstallation(options(fx));
  assert.ok(plan.conflicts.includes('.claude/settings.json'));
  const removed = await uninstallInstallation(options(fx));
  assert.ok(removed.preserved.includes('.claude/settings.json'));
  assert.equal((await readJson(settingsPath)).hooks.PreToolUse[0].hooks[0].timeout, 99);
});

test('claude: an unparseable settings file is a conflict', async () => {
  const fx = await fixture();
  await mkdir(join(fx.project, '.claude'), { recursive: true });
  await writeFile(join(fx.project, '.claude', 'settings.json'), '{ "permissions": ');
  const plan = await planInstallation(options(fx));
  assert.ok(plan.conflicts.includes('.claude/settings.json'));
});

test('codex: a created .codex/hooks.json is removed entirely on uninstall; prompts leave with it', async () => {
  const fx = await fixture();
  const codex = options(fx, { harnesses: ['codex'], codexPromptsRoot: fx.prompts });
  await applyInstallation(codex);
  const hooks = await readJson(join(fx.project, '.codex', 'hooks.json'));
  assert.match(hooks.hooks.PreToolUse[0].hooks[0].command, /gate --project/);
  await readFile(join(fx.prompts, 'task.md'), 'utf8');

  await uninstallInstallation(codex);
  await assert.rejects(readFile(join(fx.project, '.codex', 'hooks.json')));
  await assert.rejects(readFile(join(fx.prompts, 'task.md')), 'codex prompts must be removed from the prompts root');
});

test('opencode and kilo: own plugin files, created and removed', async () => {
  const fx = await fixture();
  const both = options(fx, { harnesses: ['opencode', 'kilo'] });
  await applyInstallation(both);
  for (const path of ['.opencode/plugins/orchestrate-flow.js', '.kilo/plugin/orchestrate-flow.js']) {
    const text = await readFile(join(fx.project, path), 'utf8');
    assert.match(text, /tool\.execute\.before/);
    // One refusal only: a subagent start the gate denied. Every other path stays silent.
    assert.deepEqual([...text.matchAll(/throw /g)].length, 1, 'the plugin throws in exactly one place');
    assert.match(text, /if \(refusal\) throw new Error\(refusal\);/);
  }
  await uninstallInstallation(both);
  await assert.rejects(readFile(join(fx.project, '.opencode', 'plugins', 'orchestrate-flow.js')));
});

test('--no-flow-hooks installs none, persists, and withdraws hooks a previous install wrote', async () => {
  const fx = await fixture();
  const none = await applyInstallation(options(fx, { harnesses: ['claude', 'opencode'], flowHooks: false }));
  assert.equal(none.manifest.flow_hooks, false);
  await assert.rejects(readFile(join(fx.project, '.claude', 'settings.json')));
  await assert.rejects(readFile(join(fx.project, '.opencode', 'plugins', 'orchestrate-flow.js')));

  const again = await applyInstallation(options(fx, { harnesses: ['claude'] }));
  assert.equal(again.manifest.flow_hooks, false, 'the choice survives a reinstall without the flag');

  await applyInstallation(options(fx, { harnesses: ['claude', 'opencode'], flowHooks: true }));
  await readFile(join(fx.project, '.claude', 'settings.json'), 'utf8');
  const off = await applyInstallation(options(fx, { harnesses: ['claude', 'opencode'], flowHooks: false }));
  assert.deepEqual(off.conflicts, []);
  await assert.rejects(readFile(join(fx.project, '.claude', 'settings.json')), 'a settings file the install created goes when its hooks go');
  await assert.rejects(readFile(join(fx.project, '.opencode', 'plugins', 'orchestrate-flow.js')));
  assert.deepEqual(off.manifest.json_entries, []);
});

test('the plugin hooks/hooks.json is exactly the rendered plugin footprint', async () => {
  assert.equal(await readFile(join(root, 'hooks', 'hooks.json'), 'utf8'), pluginHooksFile());
  const groups = extractFlowGroups(JSON.parse(pluginHooksFile()));
  assert.deepEqual(Object.keys(groups).sort(), ['PostToolUse', 'PostToolUseFailure', 'PreToolUse', 'SessionEnd', 'SessionStart', 'Stop', 'SubagentStart', 'SubagentStop', 'UserPromptSubmit']);
  assert.deepEqual(groups.PostToolUse.map(({ matcher }) => matcher), ['AskUserQuestion', 'Bash', 'Write|Edit|MultiEdit|NotebookEdit']);
  assert.deepEqual(groups.PostToolUseFailure.map(({ matcher }) => matcher), ['Bash']);
  for (const [, eventGroups] of Object.entries(groups)) {
    const { command, timeout } = eventGroups[0].hooks[0];
    assert.match(command, /\|\| true # orchestrate-core:flow$/, 'a missing runtime must stay silent');
    assert.equal(timeout, 10);
  }
});

test('the post-tool hook matches the question tool, the shell tool and the edit tools only: the literal names per harness, same command and timeout', () => {
  for (const [groups, matcher, edit] of [[claudeHookGroups('/rt'), 'AskUserQuestion', 'Write|Edit|MultiEdit|NotebookEdit'], [codexHookGroups('/rt'), 'request_user_input', 'apply_patch']]) {
    assert.deepEqual(groups.PostToolUse.map((group) => group.matcher), [matcher, 'Bash', edit]);
    for (const group of groups.PostToolUse) assert.deepEqual(group.hooks, groups.PreToolUse[0].hooks);
  }
});

test('G7-8 hook registration: a failed shell call reaches the gate on Claude Code (PostToolUseFailure, Bash); Codex has no such event', () => {
  const claude = claudeHookGroups('/rt');
  assert.deepEqual(claude.PostToolUseFailure.map((group) => group.matcher), ['Bash']);
  assert.deepEqual(claude.PostToolUseFailure[0].hooks, claude.PreToolUse[0].hooks, 'the same command and timeout');
  assert.equal(codexHookGroups('/rt').PostToolUseFailure, undefined, 'Codex reads the exit code in its PostToolUse response instead');
  assert.deepEqual(extractFlowGroups(JSON.parse(pluginHooksFile())).PostToolUseFailure.map((group) => group.matcher), ['Bash'], 'the plugin footprint carries it');
});

/** What an install written before the post-tool hook looks like: the same files and manifest, without it. */
async function asOlderInstall(settingsPath, manifestPath) {
  const settings = await readJson(settingsPath);
  settings.hooks.PostToolUse = settings.hooks.PostToolUse.filter((group) => !group.hooks[0].command.includes(FLOW_MARKER));
  if (settings.hooks.PostToolUse.length === 0) delete settings.hooks.PostToolUse;
  await writeFile(settingsPath, `${JSON.stringify(settings, null, 2)}\n`);
  const manifest = await readJson(manifestPath);
  const groups = extractFlowGroups(settings);
  const hash = createHash('sha256').update(JSON.stringify(Object.keys(groups).sort().map((event) => [event, groups[event]]))).digest('hex');
  const entry = manifest.json_entries.find((item) => item.path.endsWith('.json'));
  assert.equal(entry.hash.length, hash.length, 'the manifest hash is a sha256 in hex');
  entry.hash = hash;
  await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
}

const OWN_POST = { matcher: 'Edit', hooks: [{ type: 'command', command: 'echo user-post' }] };

test('an older install: re-running install adds the post-tool hook, and uninstall removes it, user hooks untouched', async () => {
  const fx = await fixture();
  const settingsPath = join(fx.project, '.claude', 'settings.json');
  const userSettings = { ...USER_SETTINGS, hooks: { ...USER_SETTINGS.hooks, PostToolUse: [OWN_POST] } };
  await mkdir(join(fx.project, '.claude'), { recursive: true });
  await writeFile(settingsPath, `${JSON.stringify(userSettings, null, 2)}\n`);
  const first = await applyInstallation(options(fx));
  await asOlderInstall(settingsPath, first.manifestPath);
  assert.deepEqual((await readJson(settingsPath)).hooks.PostToolUse, [OWN_POST]);

  const again = await applyInstallation(options(fx));
  assert.deepEqual(again.conflicts, [], 'the older footprint is recognised as ours');
  const upgraded = await readJson(settingsPath);
  assert.deepEqual(upgraded.hooks.PostToolUse.map(({ matcher }) => matcher), ['Edit', 'AskUserQuestion', 'Bash', 'Write|Edit|MultiEdit|NotebookEdit']);

  await uninstallInstallation(options(fx));
  assert.deepEqual(await readJson(settingsPath), userSettings);
});

test('an older install can be uninstalled without re-running install first', async () => {
  const fx = await fixture();
  const settingsPath = join(fx.project, '.claude', 'settings.json');
  await mkdir(join(fx.project, '.claude'), { recursive: true });
  await writeFile(settingsPath, `${JSON.stringify(USER_SETTINGS, null, 2)}\n`);
  const first = await applyInstallation(options(fx));
  await asOlderInstall(settingsPath, first.manifestPath);
  await uninstallInstallation(options(fx));
  assert.deepEqual(await readJson(settingsPath), USER_SETTINGS);
});

test('an older Codex install: re-running install adds the post-tool hook, and uninstall removes the file it created', async () => {
  const fx = await fixture();
  const codex = options(fx, { harnesses: ['codex'], codexPromptsRoot: fx.prompts });
  const hooksPath = join(fx.project, '.codex', 'hooks.json');
  const first = await applyInstallation(codex);
  await asOlderInstall(hooksPath, first.manifestPath);
  assert.equal((await readJson(hooksPath)).hooks.PostToolUse, undefined);

  assert.deepEqual((await applyInstallation(codex)).conflicts, []);
  assert.deepEqual((await readJson(hooksPath)).hooks.PostToolUse.map(({ matcher }) => matcher), ['request_user_input', 'Bash', 'apply_patch']);

  await uninstallInstallation(codex);
  await assert.rejects(readFile(hooksPath));
});

test('an older OpenCode or Kilo plugin file is replaced by a re-run of install', async () => {
  for (const [harness, path] of [['opencode', '.opencode/plugins/orchestrate-flow.js'], ['kilo', '.kilo/plugin/orchestrate-flow.js']]) {
    const fx = await fixture();
    const only = options(fx, { harnesses: [harness] });
    const first = await applyInstallation(only);
    const file = join(fx.project, path);
    const current = await readFile(file, 'utf8');
    const older = current.replaceAll('PostToolUse', 'Removed');
    assert.notEqual(older, current);
    await writeFile(file, older);
    const manifest = await readJson(first.manifestPath);
    manifest.files.find((entry) => entry.path === path).hash = createHash('sha256').update(older).digest('hex');
    await writeFile(first.manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);

    assert.deepEqual((await applyInstallation(only)).conflicts, [], harness);
    assert.equal(await readFile(file, 'utf8'), current, harness);
    await uninstallInstallation(only);
    await assert.rejects(readFile(file), harness);
  }
});

test('the plugin ships the orchestrator roles as agents, exactly as rendered', async () => {
  const { agentFiles } = await import('../adapters/agents.mjs');
  const { readdir } = await import('node:fs/promises');
  const rendered = agentFiles('agents');
  assert.deepEqual((await readdir(join(root, 'agents'))).sort(), rendered.map(({ path }) => path.slice('agents/'.length)).sort());
  for (const { path, content } of rendered) assert.equal(await readFile(join(root, path), 'utf8'), content, `${path} drifted from the renderer`);
});

test('the plugin ships the native commands (/task and friends), exactly as rendered', async () => {
  const { nativeCommands } = await import('../adapters/commands.mjs');
  const { readdir } = await import('node:fs/promises');
  const rendered = nativeCommands('commands');
  assert.ok(rendered.some(({ path }) => path === 'commands/task.md'), 'the plugin must carry /task');
  assert.deepEqual((await readdir(join(root, 'commands'))).sort(), rendered.map(({ path }) => path.slice('commands/'.length)).sort());
  for (const { path, content } of rendered) assert.equal(await readFile(join(root, path), 'utf8'), content, `${path} drifted from the renderer`);
});

// ------------------------------------------------------------------ install --global
async function homeFixture() {
  const base = await mkdtemp(join(tmpdir(), 'flow-global-'));
  const home = join(base, 'home');
  await mkdir(home, { recursive: true });
  return { base, home, stateRoot: join(base, 'state'), skillsRoot: join(home, '.agents', 'skills') };
}
const globalOptions = (fx, harnesses, extra = {}) => ({ global: true, home: fx.home, packageRoot: root, stateRoot: fx.stateRoot, skillsRoot: fx.skillsRoot, harnesses, ...extra });
const text = (path) => readFile(path, 'utf8');
const SPAN = /<!-- orchestrate-core:global:begin -->\n(.+)\n<!-- orchestrate-core:global:end -->/;

test('global codex: one managed span in ~/.codex/AGENTS.md and flow hooks merged into ~/.codex/hooks.json; uninstall restores both byte for byte', async () => {
  const fx = await homeFixture();
  const agents = join(fx.home, '.codex', 'AGENTS.md');
  const hooksPath = join(fx.home, '.codex', 'hooks.json');
  const userAgents = '# My Codex rules\n\nAlways answer briefly.';
  const userHooks = `${JSON.stringify({ hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'echo mine' }] }], Notification: [{ hooks: [{ type: 'command', command: 'say done' }] }] } }, null, 2)}\n`;
  await mkdir(join(fx.home, '.codex'), { recursive: true });
  await writeFile(agents, userAgents);
  await writeFile(hooksPath, userHooks);

  const plan = await planInstallation(globalOptions(fx, ['codex']));
  assert.deepEqual(plan.conflicts, []);
  assert.ok(plan.changes.some((change) => change.path === '.codex/AGENTS.md'));
  assert.equal(await text(agents), userAgents, 'a dry run writes nothing');
  await assert.rejects(text(plan.manifestPath));

  const applied = await applyInstallation(globalOptions(fx, ['codex']));
  assert.deepEqual(applied.conflicts, []);
  const sentence = SPAN.exec(await text(agents))?.[1] ?? '';
  assert.ok((await text(agents)).startsWith(userAgents), 'hand-written instructions stay first and unchanged');
  assert.match(sentence, /^Mandatory — in every project/);
  assert.match(sentence, /~\/\.agents\/skills\/orchestrate-core\/SKILL\.md/, 'the span names the installed skill, not a project-relative bridge link');
  assert.match(sentence, /\.orchestrator-off/);
  assert.doesNotMatch(sentence, /\]\(\.agents/, 'no project-relative markdown link at user scope');

  const hooks = await readJson(hooksPath);
  assert.equal(hooks.hooks.PreToolUse[0].hooks[0].command, 'echo mine', 'other hook groups are merged around, not overwritten');
  assert.deepEqual(hooks.hooks.Notification, JSON.parse(userHooks).hooks.Notification);
  const command = hooks.hooks.UserPromptSubmit[0].hooks[0].command;
  assert.ok(command.includes(FLOW_MARKER));
  assert.match(command, /gate --project "\$\(git rev-parse --show-toplevel/, 'user-scope Codex hooks resolve the project per session');
  // The hook is wrapped in `|| true`: without the runtime it would be a silent no-op.
  const cliPath = /node "([^"]+)"/.exec(command)[1];
  assert.ok((await text(cliPath)).length > 0, 'the runtime the hook calls must exist after a global install');
  await text(join(fx.skillsRoot, 'orchestrate-core', 'SKILL.md'));

  assert.equal(applied.manifest.install_scope, 'global');
  assert.match(applied.manifestPath, /\/global\//, 'a global manifest never shares a slot with a project manifest');
  for (const path of ['AGENTS.md', '.agents/skills/orchestrate/SKILL.md', '.codex/prompts/task.md']) await assert.rejects(text(join(fx.home, path)), `${path} is a per-project footprint`);

  assert.deepEqual((await applyInstallation(globalOptions(fx, ['codex']))).changes, [], 'a second global install is a no-op');

  const dry = await planUninstall(globalOptions(fx, ['codex']));
  assert.deepEqual(dry.changes.filter(({ scope }) => !['skills', 'user'].includes(scope)).map(({ path, action }) => `${action} ${path}`).sort(), ['remove-hooks .codex/hooks.json', 'remove-span .codex/AGENTS.md']);
  assert.ok(dry.changes.some(({ scope, path }) => scope === 'skills' && path === 'SKILL.md'), 'the last install takes the runtime with it');
  await uninstallInstallation(globalOptions(fx, ['codex']));
  assert.equal(await text(agents), userAgents);
  assert.equal(await text(hooksPath), userHooks);
  await assert.rejects(text(applied.manifestPath));
});

test('global opencode: an unmanaged plugin already at the target is a conflict, never an overwrite', async () => {
  const fx = await homeFixture();
  const plugin = join(fx.home, '.config', 'opencode', 'plugins', 'orchestrate-flow.js');
  await mkdir(join(plugin, '..'), { recursive: true });
  await writeFile(plugin, '// hand-made\nexport const Mine = async () => ({});\n');
  await writeFile(join(fx.home, '.config', 'opencode', 'AGENTS.md'), '# hand-written\n');

  const blocked = await applyInstallation(globalOptions(fx, ['opencode']));
  assert.deepEqual(blocked.conflicts, ['.config/opencode/plugins/orchestrate-flow.js']);
  assert.deepEqual(blocked.changes, []);
  assert.equal(await text(plugin), '// hand-made\nexport const Mine = async () => ({});\n');
  assert.equal(await text(join(fx.home, '.config', 'opencode', 'AGENTS.md')), '# hand-written\n', 'a conflict applies nothing at all');

  // Without the hooks, the instruction span alone installs next to the hand-made plugin.
  const spanOnly = await applyInstallation(globalOptions(fx, ['opencode'], { flowHooks: false }));
  assert.deepEqual(spanOnly.conflicts, []);
  assert.match(await text(join(fx.home, '.config', 'opencode', 'AGENTS.md')), SPAN);
  await uninstallInstallation(globalOptions(fx, ['opencode']));
  assert.equal(await text(join(fx.home, '.config', 'opencode', 'AGENTS.md')), '# hand-written\n');
  assert.equal(await text(plugin), '// hand-made\nexport const Mine = async () => ({});\n', 'uninstall never removes a file it did not write');
});

test('global opencode and kilo on a clean home: plugin and span created for both, all removed again', async () => {
  const fx = await homeFixture();
  const applied = await applyInstallation(globalOptions(fx, ['opencode', 'kilo']));
  assert.deepEqual(applied.conflicts, []);
  assert.match(await text(join(fx.home, '.config', 'opencode', 'plugins', 'orchestrate-flow.js')), /tool\.execute\.before/);
  assert.match(await text(join(fx.home, '.config', 'opencode', 'AGENTS.md')), SPAN);
  assert.match(await text(join(fx.home, '.config', 'kilo', 'AGENTS.md')), SPAN, 'the file kilo.jsonc points at is created when absent');
  assert.deepEqual(applied.skipped, [], 'both harnesses have a user-scope plugin directory, so nothing is skipped');
  assert.match(await text(join(fx.home, '.config', 'kilo', 'plugin', 'orchestrate-flow.js')), /tool\.execute\.before/, 'Kilo auto-loads ~/.config/kilo/plugin/');
  await assert.rejects(text(join(fx.home, '.kilo', 'plugin', 'orchestrate-flow.js')));

  await uninstallInstallation(globalOptions(fx, ['opencode', 'kilo']));
  for (const path of ['.config/opencode/plugins/orchestrate-flow.js', '.config/opencode/AGENTS.md', '.config/kilo/AGENTS.md', '.config/kilo/plugin/orchestrate-flow.js']) await assert.rejects(text(join(fx.home, path)), path);
});

test('global claude: span plus settings hooks for a non-plugin user; with the plugin enabled the hooks are skipped, and said so', async () => {
  const plain = await homeFixture();
  await mkdir(join(plain.home, '.claude'), { recursive: true });
  await writeFile(join(plain.home, '.claude', 'CLAUDE.md'), '@RTK.md\n');
  await writeFile(join(plain.home, '.claude', 'settings.json'), `${JSON.stringify(USER_SETTINGS, null, 2)}\n`);
  const first = await applyInstallation(globalOptions(plain, ['claude']));
  assert.deepEqual(first.conflicts, []);
  assert.deepEqual(first.skipped, []);
  assert.match(await text(join(plain.home, '.claude', 'CLAUDE.md')), /^@RTK\.md\n\n<!-- orchestrate-core:global:begin -->/);
  const settings = await readJson(join(plain.home, '.claude', 'settings.json'));
  assert.deepEqual(settings.permissions, USER_SETTINGS.permissions);
  assert.ok(settings.hooks.SessionStart[0].hooks[0].command.includes(FLOW_MARKER));
  assert.doesNotMatch(settings.hooks.SessionStart[0].hooks[0].command, /--project/, 'Claude Code passes the project in CLAUDE_PROJECT_DIR');

  // The plugin gets enabled later: the next global install withdraws the now-duplicate hooks.
  await mkdir(join(plain.home, '.claude', 'plugins'), { recursive: true });
  await writeFile(join(plain.home, '.claude', 'plugins', 'installed_plugins.json'), '{"plugins":{"llm-orchestrator@tbogdan":[{"scope":"user"}]}}\n');
  const enable = async (value) => {
    const current = await readJson(join(plain.home, '.claude', 'settings.json'));
    if (value) current.enabledPlugins = { 'llm-orchestrator@tbogdan': true }; else delete current.enabledPlugins;
    await writeFile(join(plain.home, '.claude', 'settings.json'), `${JSON.stringify(current, null, 2)}\n`);
  };
  await enable(true);
  const withPlugin = await applyInstallation(globalOptions(plain, ['claude']));
  assert.deepEqual(withPlugin.conflicts, []);
  assert.equal(withPlugin.skipped.length, 1);
  assert.equal(withPlugin.skipped[0].target, '.claude/settings.json');
  assert.match(withPlugin.skipped[0].reason, /plugin .*already ships the flow hooks/);
  await enable(false);
  assert.deepEqual(await readJson(join(plain.home, '.claude', 'settings.json')), USER_SETTINGS, 'no double firing: our groups are gone, the user settings intact');
  assert.match(await text(join(plain.home, '.claude', 'CLAUDE.md')), SPAN, 'the instruction span stays');

  // A plugin that is installed but switched off does not count.
  const off = await homeFixture();
  await mkdir(join(off.home, '.claude', 'plugins'), { recursive: true });
  await writeFile(join(off.home, '.claude', 'plugins', 'installed_plugins.json'), '{"plugins":{"llm-orchestrator@tbogdan":[{"scope":"user"}]}}\n');
  await writeFile(join(off.home, '.claude', 'settings.json'), '{"enabledPlugins":{"llm-orchestrator@tbogdan":false}}\n');
  const disabled = await applyInstallation(globalOptions(off, ['claude']));
  assert.deepEqual(disabled.skipped, []);
  assert.ok((await readJson(join(off.home, '.claude', 'settings.json'))).hooks.PreToolUse.length > 0);
});

test('a global install and a project install of the same directory keep separate manifests', async () => {
  const fx = await homeFixture();
  const global = await applyInstallation(globalOptions(fx, ['codex']));
  const project = await applyInstallation({ project: fx.home, packageRoot: root, stateRoot: fx.stateRoot, skillsRoot: fx.skillsRoot, harnesses: ['codex'] });
  assert.notEqual(global.manifestPath, project.manifestPath);
  await uninstallInstallation({ project: fx.home, stateRoot: fx.stateRoot, skillsRoot: fx.skillsRoot, harnesses: ['codex'] });
  assert.match(await text(join(fx.home, '.codex', 'AGENTS.md')), SPAN, 'removing the project install leaves the global one');
  assert.equal(JSON.parse(await text(global.manifestPath)).install_scope, 'global');
});

test('the OpenCode plugin delivers the once-per-session notice on the first tool output of the session', async () => {
  const { opencodePluginFile } = await import('../adapters/hooks.mjs');
  const base = await mkdtemp(join(tmpdir(), 'flow-plugin-run-'));
  const project = join(base, 'app');
  await mkdir(join(project, '.git'), { recursive: true });
  const file = join(base, 'orchestrate-flow.mjs');
  await writeFile(file, opencodePluginFile(root.replace(/\/$/, '')));
  const { OrchestrateFlow } = await import(file);
  const plugin = await OrchestrateFlow({ directory: project });
  await plugin['chat.message']({ sessionID: 'oc1', messageID: 'm1' });
  await plugin['tool.execute.before']({ sessionID: 'oc1', tool: 'skill', callID: 'c1' }, { args: { skill: 'orchestrate-core' } });
  const output = { output: 'skill loaded' };
  await plugin['tool.execute.after']({ sessionID: 'oc1', callID: 'c1' }, output);
  assert.match(output.output, /^skill loaded\n\nThe orchestrate-core skill is mandatory in this project/);
  await plugin['chat.message']({ sessionID: 'oc1', messageID: 'm2' });
  await plugin['tool.execute.before']({ sessionID: 'oc1', tool: 'read', callID: 'c2' }, { args: { filePath: 'AGENTS.md' } });
  const second = { output: 'file' };
  await plugin['tool.execute.after']({ sessionID: 'oc1', callID: 'c2' }, second);
  assert.equal(second.output, 'file', 'once per session');
});

// ------------------------------------------------------------------ install --global: audit defects
const { symlink, lstat, realpath } = await import('node:fs/promises');
const { defaultSkillsRoot } = await import('../lib/first-run.mjs');
/** What the CLI passes when --skills-root is omitted: a default that depends on the harness list. */
const defaulted = (fx, harnesses, extra = {}) => globalOptions(fx, harnesses, { skillsRoot: defaultSkillsRoot(harnesses, fx.home), skillsRootDefaulted: true, ...extra });
const flowCount = async (path) => { try { return Object.keys(extractFlowGroups(await readJson(path))).length; } catch { return 0; } };

test('global: a second install with a longer harness list extends the same manifest, and uninstall removes it whatever list it is given', async () => {
  const fx = await homeFixture();
  const first = await applyInstallation(defaulted(fx, ['claude']));
  const second = await applyInstallation(defaulted(fx, ['claude', 'codex']));
  assert.deepEqual(second.conflicts, [], 'the claude footprint of the first install is recognised as owned');
  assert.equal(second.manifestPath, first.manifestPath, 'one global manifest per home directory');
  assert.deepEqual(second.manifest.harnesses, ['claude', 'codex']);
  assert.equal(second.manifest.skills_root, await realpath(join(fx.home, '.claude', 'skills')), 'the skills root is recorded, and a defaulted one never moves the runtime');
  assert.ok(await flowCount(join(fx.home, '.codex', 'hooks.json')) > 0);

  // Only one harness named: the other one stays installed.
  const partial = await uninstallInstallation(defaulted(fx, ['codex']));
  assert.deepEqual(partial.changes.filter(({ scope }) => scope !== 'user').map(({ path }) => path).sort(), ['.codex/AGENTS.md', '.codex/hooks.json']);
  assert.ok(await flowCount(join(fx.home, '.claude', 'settings.json')) > 0, 'claude was not named');
  assert.deepEqual((await readJson(first.manifestPath)).harnesses, ['claude']);

  await applyInstallation(defaulted(fx, ['codex']));
  const dry = await planUninstall(defaulted(fx, ['claude', 'codex']));
  assert.equal(dry.changes.filter(({ scope }) => !['skills', 'user'].includes(scope)).length, 4, 'a different harness list finds the same manifest');
  // No harness filter at all removes everything.
  await uninstallInstallation({ ...defaulted(fx, ['codex']), harnesses: null });
  for (const path of ['.claude/CLAUDE.md', '.claude/settings.json', '.codex/AGENTS.md', '.codex/hooks.json']) await assert.rejects(text(join(fx.home, path)), path);
  await assert.rejects(text(first.manifestPath));
});

test('global: a symlink that stays inside the home directory is written through, never replaced; one that leaves it is refused with a reason', async () => {
  const fx = await homeFixture();
  const dotfiles = join(fx.home, 'dotfiles');
  await mkdir(join(dotfiles, 'claude'), { recursive: true });
  await mkdir(join(fx.home, '.codex'), { recursive: true });
  await writeFile(join(dotfiles, 'claude', 'CLAUDE.md'), '@RTK.md\n');
  await writeFile(join(dotfiles, 'codex-agents.md'), '# mine\n');
  await symlink(join(dotfiles, 'claude'), join(fx.home, '.claude'));
  await symlink(join(dotfiles, 'codex-agents.md'), join(fx.home, '.codex', 'AGENTS.md'));

  const applied = await applyInstallation(globalOptions(fx, ['claude', 'codex']));
  assert.deepEqual(applied.conflicts, []);
  assert.match(await text(join(dotfiles, 'claude', 'CLAUDE.md')), SPAN, 'written through the directory link');
  assert.match(await text(join(dotfiles, 'codex-agents.md')), SPAN, 'written through the file link');
  assert.ok(await flowCount(join(dotfiles, 'claude', 'settings.json')) > 0);
  assert.ok((await lstat(join(fx.home, '.claude'))).isSymbolicLink());
  assert.ok((await lstat(join(fx.home, '.codex', 'AGENTS.md'))).isSymbolicLink(), 'the link itself is never replaced');

  await uninstallInstallation(globalOptions(fx, ['claude', 'codex']));
  assert.equal(await text(join(dotfiles, 'claude', 'CLAUDE.md')), '@RTK.md\n');
  assert.equal(await text(join(dotfiles, 'codex-agents.md')), '# mine\n');
  assert.ok((await lstat(join(fx.home, '.codex', 'AGENTS.md'))).isSymbolicLink());

  const out = await homeFixture();
  await mkdir(join(out.base, 'outside'), { recursive: true });
  await writeFile(join(out.base, 'outside', 'CLAUDE.md'), 'elsewhere\n');
  await mkdir(join(out.home, '.claude'), { recursive: true });
  await symlink(join(out.base, 'outside', 'CLAUDE.md'), join(out.home, '.claude', 'CLAUDE.md'));
  const refused = await applyInstallation(globalOptions(out, ['claude']));
  assert.deepEqual(refused.conflicts, ['.claude/CLAUDE.md']);
  assert.match(refused.conflict_reasons[0].reason, /symbolic link .*outside/);
  assert.equal(await text(join(out.base, 'outside', 'CLAUDE.md')), 'elsewhere\n');
});

test('global: one harness in conflict is skipped with its reason; the others are applied', async () => {
  const fx = await homeFixture();
  const commented = '{\n  // my hooks\n  "hooks": {}\n}\n';
  await mkdir(join(fx.home, '.codex'), { recursive: true });
  await writeFile(join(fx.home, '.codex', 'hooks.json'), commented);

  const applied = await applyInstallation(globalOptions(fx, ['codex', 'opencode']));
  assert.deepEqual(applied.conflicts, ['.codex/hooks.json']);
  assert.deepEqual(applied.conflict_reasons.map(({ harness, path }) => `${harness}: ${path}`), ['codex: .codex/hooks.json']);
  assert.match(applied.conflict_reasons[0].reason, /not valid JSON/);
  assert.deepEqual(applied.applied_harnesses, ['opencode']);
  assert.ok(applied.skipped.some(({ harness, reason }) => harness === 'codex' && /not valid JSON/.test(reason)), 'the skipped harness is listed with why');
  assert.match(await text(join(fx.home, '.config', 'opencode', 'AGENTS.md')), SPAN);
  assert.equal(await text(join(fx.home, '.codex', 'hooks.json')), commented);
  await assert.rejects(text(join(fx.home, '.codex', 'AGENTS.md')), 'a skipped harness gets nothing, not half a footprint');
  assert.deepEqual(applied.manifest.harnesses, ['opencode']);

  // The conflict is fixed later: codex joins, opencode is untouched.
  await writeFile(join(fx.home, '.codex', 'hooks.json'), '{}\n');
  const joined = await applyInstallation(globalOptions(fx, ['codex', 'opencode']));
  assert.deepEqual(joined.conflicts, []);
  assert.deepEqual(joined.manifest.harnesses, ['opencode', 'codex']);
  // …and breaks again: the entry already owned for codex is kept, not dropped.
  const owned = joined.manifest.json_entries;
  await writeFile(join(fx.home, '.codex', 'hooks.json'), '// broken\n{}\n');
  const again = await applyInstallation(globalOptions(fx, ['codex', 'opencode']));
  assert.equal(again.applicable, true);
  assert.deepEqual(again.manifest.json_entries, owned);

  const alone = await applyInstallation(globalOptions(await homeFixture(), ['kilo']));
  assert.equal(alone.applicable, true);
});

test('global: CODEX_HOME and XDG_CONFIG_HOME move the user-scope targets; an injected env, never the real one', async () => {
  const fx = await homeFixture();
  const env = { CODEX_HOME: join(fx.home, 'cfg', 'codex'), XDG_CONFIG_HOME: join(fx.home, 'xdg') };
  const applied = await applyInstallation(globalOptions(fx, ['codex', 'opencode', 'kilo'], { env }));
  assert.deepEqual(applied.conflicts, []);
  assert.match(await text(join(fx.home, 'cfg', 'codex', 'AGENTS.md')), SPAN);
  assert.ok(await flowCount(join(fx.home, 'cfg', 'codex', 'hooks.json')) > 0);
  assert.match(await text(join(fx.home, 'xdg', 'opencode', 'AGENTS.md')), SPAN);
  assert.match(await text(join(fx.home, 'xdg', 'opencode', 'plugins', 'orchestrate-flow.js')), /tool\.execute\.before/);
  assert.match(await text(join(fx.home, 'xdg', 'kilo', 'AGENTS.md')), SPAN);
  assert.match(await text(join(fx.home, 'xdg', 'kilo', 'plugin', 'orchestrate-flow.js')), /tool\.execute\.before/);
  await assert.rejects(text(join(fx.home, '.codex', 'AGENTS.md')));
  await assert.rejects(text(join(fx.home, '.config', 'opencode', 'AGENTS.md')));

  // Uninstall in a shell where the variables are gone still finds what was written.
  await uninstallInstallation(globalOptions(fx, ['codex']));
  await assert.rejects(text(join(fx.home, 'cfg', 'codex', 'AGENTS.md')));
  assert.match(await text(join(fx.home, 'xdg', 'opencode', 'AGENTS.md')), SPAN, 'only codex was named');
  await uninstallInstallation({ ...globalOptions(fx, []), harnesses: null });
  await assert.rejects(text(join(fx.home, 'xdg', 'opencode', 'AGENTS.md')));

  const outside = await homeFixture();
  const result = await applyInstallation(globalOptions(outside, ['codex', 'kilo'], { env: { CODEX_HOME: join(outside.base, 'elsewhere') } }));
  assert.deepEqual(result.applied_harnesses, ['kilo']);
  assert.match(result.conflict_reasons[0].reason, /CODEX_HOME .*outside the home directory/);
  await assert.rejects(text(join(outside.base, 'elsewhere', 'AGENTS.md')));
});

test('claudePluginEnabled reads enabledPlugins, not a substring, and honours scope', async () => {
  const { claudePluginEnabled } = await import('../lib/installation.mjs');
  const fx = await homeFixture();
  const project = join(fx.base, 'app');
  await mkdir(join(fx.home, '.claude', 'plugins'), { recursive: true });
  await mkdir(join(project, '.claude'), { recursive: true });
  const user = (value) => writeFile(join(fx.home, '.claude', 'settings.json'), JSON.stringify(value));
  await writeFile(join(fx.home, '.claude', 'plugins', 'installed_plugins.json'), '{"plugins":{"llm-orchestrator@tbogdan":[{"scope":"project","projectPath":"/somewhere/else"}]}}\n');
  assert.equal(await claudePluginEnabled(fx.home), false, 'installed for another project is not enabled at user scope');
  await user({ enabledPlugins: { 'not-llm-orchestrator@x': true, 'llm-orchestrator-extras@x': true }, note: '"llm-orchestrator@tbogdan": true' });
  assert.equal(await claudePluginEnabled(fx.home), false);
  await user({ enabledPlugins: { 'llm-orchestrator@tbogdan': false } });
  assert.equal(await claudePluginEnabled(fx.home), false);
  await user({ enabledPlugins: { 'llm-orchestrator@tbogdan': true } });
  assert.equal(await claudePluginEnabled(fx.home), true);
  // A project may switch the user-scope plugin off, or enable it for itself.
  await writeFile(join(project, '.claude', 'settings.json'), JSON.stringify({ enabledPlugins: { 'llm-orchestrator@tbogdan': false } }));
  assert.equal(await claudePluginEnabled(fx.home, { project }), false);
  assert.equal(await claudePluginEnabled(fx.home), true);
  await user({});
  await writeFile(join(project, '.claude', 'settings.local.json'), JSON.stringify({ enabledPlugins: { 'llm-orchestrator@tbogdan': true } }));
  assert.equal(await claudePluginEnabled(fx.home, { project }), true);
});

test('project install for claude skips the settings hooks when the plugin is enabled at user scope; --flow-hooks forces them', async () => {
  const fx = await homeFixture();
  const project = join(fx.base, 'app');
  await mkdir(join(fx.home, '.claude'), { recursive: true });
  await mkdir(project, { recursive: true });
  await writeFile(join(fx.home, '.claude', 'settings.json'), '{"enabledPlugins":{"llm-orchestrator@tbogdan":true}}\n');
  const opts = (extra = {}) => ({ project, home: fx.home, packageRoot: root, stateRoot: fx.stateRoot, skillsRoot: fx.skillsRoot, harnesses: ['claude', 'codex'], ...extra });

  const plan = await planInstallation(opts());
  assert.ok(plan.skipped.some(({ harness, target, reason }) => harness === 'claude' && target === '.claude/settings.json' && /plugin/.test(reason)), 'the plan says so');
  await applyInstallation(opts());
  await assert.rejects(text(join(project, '.claude', 'settings.json')));
  assert.ok(await flowCount(join(project, '.codex', 'hooks.json')) > 0, 'the plugin says nothing about Codex');
  await text(join(project, '.claude', 'commands', 'task.md'));

  const forced = await applyInstallation(opts({ flowHooks: true }));
  assert.deepEqual(forced.skipped, []);
  assert.ok(await flowCount(join(project, '.claude', 'settings.json')) > 0);
});

test('two targets linked to one real file are a conflict with a reason, never two writes over each other', async () => {
  const fx = await fixture();
  await writeFile(join(fx.project, 'AGENTS.md'), '# rules\n');
  await symlink(join(fx.project, 'AGENTS.md'), join(fx.project, 'CLAUDE.md'));
  const result = await applyInstallation(options(fx));
  assert.equal(result.applicable, false);
  assert.ok(result.conflict_reasons.some(({ path, reason }) => path === 'CLAUDE.md' && /same file as AGENTS\.md/.test(reason)));
  assert.equal(await text(join(fx.project, 'AGENTS.md')), '# rules\n');
});

test('global: hooks written under an earlier CODEX_HOME stay owned when the variable is gone, and uninstall removes both', async () => {
  const fx = await homeFixture();
  const old = join(fx.home, 'cfg', 'codex');
  await applyInstallation(globalOptions(fx, ['codex'], { env: { CODEX_HOME: old } }));
  const second = await applyInstallation(globalOptions(fx, ['codex']));
  assert.deepEqual(second.manifest.json_entries.map(({ path }) => path).sort(), ['.codex/hooks.json', 'cfg/codex/hooks.json']);
  await uninstallInstallation(globalOptions(fx, ['codex']));
  for (const path of [join(old, 'hooks.json'), join(old, 'AGENTS.md'), join(fx.home, '.codex', 'hooks.json')]) await assert.rejects(text(path), path);
});

test('globalTargets: CLAUDE_CONFIG_DIR replaces .claude like CODEX_HOME replaces .codex; relative or absent keeps the default', async () => {
  const { globalTargets } = await import('../lib/adapter-renderer.mjs');
  const home = '/h/user';
  const moved = globalTargets({ home, env: { CLAUDE_CONFIG_DIR: '/h/user/custom-claude' } }).claude;
  assert.equal(moved.instructions, 'custom-claude/CLAUDE.md');
  assert.deepEqual(moved.hooks, { path: 'custom-claude/settings.json', kind: 'json-hooks' });
  assert.equal(moved.outside, undefined);
  for (const env of [{}, { CLAUDE_CONFIG_DIR: '' }, { CLAUDE_CONFIG_DIR: 'relative/claude' }]) {
    const fallback = globalTargets({ home, env }).claude;
    assert.equal(fallback.instructions, '.claude/CLAUDE.md');
    assert.equal(fallback.hooks.path, '.claude/settings.json');
    assert.equal(fallback.outside, undefined);
  }
  const outside = globalTargets({ home, env: { CLAUDE_CONFIG_DIR: '/elsewhere/claude' } }).claude;
  assert.match(outside.outside.reason, /CLAUDE_CONFIG_DIR points outside the home directory/);
  assert.equal(outside.instructions, '.claude/CLAUDE.md');
});

test('global claude: CLAUDE_CONFIG_DIR inside home receives the span and the flow hooks; uninstall without the variable still removes them', async () => {
  const fx = await homeFixture();
  const env = { CLAUDE_CONFIG_DIR: join(fx.home, 'custom-claude') };
  const plan = await planInstallation(globalOptions(fx, ['claude'], { env }));
  assert.deepEqual(plan.conflicts, []);
  assert.ok(plan.changes.some((change) => change.path === 'custom-claude/CLAUDE.md'), 'the plan names the moved instruction file');
  const applied = await applyInstallation(globalOptions(fx, ['claude'], { env }));
  assert.deepEqual(applied.conflicts, []);
  assert.deepEqual(applied.applied_harnesses, ['claude']);
  assert.match(await text(join(fx.home, 'custom-claude', 'CLAUDE.md')), SPAN);
  assert.ok(await flowCount(join(fx.home, 'custom-claude', 'settings.json')) > 0);
  await assert.rejects(text(join(fx.home, '.claude', 'CLAUDE.md')), 'nothing lands in the default directory');
  await assert.rejects(text(join(fx.home, '.claude', 'settings.json')));
  assert.ok(applied.manifest.spans.some(({ path }) => path === 'custom-claude/CLAUDE.md'));
  assert.ok(applied.manifest.json_entries.some(({ path }) => path === 'custom-claude/settings.json'));

  await uninstallInstallation(globalOptions(fx, ['claude']));
  assert.doesNotMatch(await text(join(fx.home, 'custom-claude', 'CLAUDE.md')).catch(() => ''), SPAN);
  assert.equal(await flowCount(join(fx.home, 'custom-claude', 'settings.json')).catch(() => 0), 0);
});

test('global claude: the default directory is unchanged without CLAUDE_CONFIG_DIR', async () => {
  const fx = await homeFixture();
  const applied = await applyInstallation(globalOptions(fx, ['claude']));
  assert.deepEqual(applied.conflicts, []);
  assert.match(await text(join(fx.home, '.claude', 'CLAUDE.md')), SPAN);
  assert.ok(await flowCount(join(fx.home, '.claude', 'settings.json')) > 0);
});

test('global claude: a CLAUDE_CONFIG_DIR outside the home directory is reported, like CODEX_HOME, and nothing is written', async () => {
  const fx = await homeFixture();
  const elsewhere = join(fx.base, 'elsewhere');
  const result = await applyInstallation(globalOptions(fx, ['claude', 'kilo'], { env: { CLAUDE_CONFIG_DIR: elsewhere } }));
  assert.deepEqual(result.applied_harnesses, ['kilo']);
  assert.match(result.conflict_reasons[0].reason, /CLAUDE_CONFIG_DIR .*outside the home directory/);
  await assert.rejects(text(join(elsewhere, 'CLAUDE.md')));
  await assert.rejects(text(join(fx.home, '.claude', 'CLAUDE.md')));
});

test('claudePluginEnabled reads the user setting from an absolute CLAUDE_CONFIG_DIR, and ignores a relative one', async () => {
  const { claudePluginEnabled } = await import('../lib/installation.mjs');
  const fx = await homeFixture();
  const custom = join(fx.home, 'custom-claude');
  await mkdir(custom, { recursive: true });
  await writeFile(join(custom, 'settings.json'), JSON.stringify({ enabledPlugins: { 'llm-orchestrator@tbogdan': true } }));
  assert.equal(await claudePluginEnabled(fx.home), false, 'the default directory holds no setting');
  assert.equal(await claudePluginEnabled(fx.home, { env: { CLAUDE_CONFIG_DIR: custom } }), true);
  assert.equal(await claudePluginEnabled(fx.home, { env: { CLAUDE_CONFIG_DIR: 'custom-claude' } }), false);
  // A global install with the plugin enabled in that directory leaves the hooks to the plugin.
  const applied = await applyInstallation(globalOptions(fx, ['claude'], { env: { CLAUDE_CONFIG_DIR: custom } }));
  assert.ok(applied.skipped.some(({ harness }) => harness === 'claude'));
  assert.equal(await flowCount(join(custom, 'settings.json')), 0);
});

test('a Codex prompt already there and ours is adopted: identical, or differing only by the link in the credit line', async () => {
  const fx = await fixture();
  const codex = options(fx, { harnesses: ['codex'], codexPromptsRoot: fx.prompts });
  const { prompts } = await import('../adapters/codex/index.mjs');
  const task = prompts.find(({ path }) => path === 'task.md');
  const plan = prompts.find(({ path }) => path === 'task-plan.md');
  await mkdir(fx.prompts, { recursive: true });
  await writeFile(join(fx.prompts, 'task.md'), task.content);
  // An older release wrote the author's link into the credit line.
  await writeFile(join(fx.prompts, 'task-plan.md'), plan.content.replace('Torcescu · keep', 'Torcescu · https://example.com/author · keep'));
  const applied = await applyInstallation(codex);
  assert.deepEqual(applied.conflicts, []);
  assert.equal(await readFile(join(fx.prompts, 'task-plan.md'), 'utf8'), plan.content, 'updated to the current text');
  await uninstallInstallation(codex);
  await assert.rejects(readFile(join(fx.prompts, 'task.md')), 'an identical prompt was recorded as ours');
  await assert.rejects(readFile(join(fx.prompts, 'task-plan.md')));

  const edited = await fixture();
  await mkdir(edited.prompts, { recursive: true });
  await writeFile(join(edited.prompts, 'task-plan.md'), `${plan.content}my own line\n`);
  const refused = await applyInstallation(options(edited, { harnesses: ['codex'], codexPromptsRoot: edited.prompts }));
  assert.ok(refused.conflicts.includes('task-plan.md'), 'a prompt the user edited is still not overwritten');
});
