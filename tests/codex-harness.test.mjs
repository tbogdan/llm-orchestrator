// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
import './state-preload.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, realpath, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { parseOptions } from '../bin/cli-options.mjs';
import { checkMandatoryTools, checkRecommendedTools, codexHomeDir, codexMcpServerNames, codexTrustedHookKeys } from '../lib/first-run.mjs';
import { findTool, installPlanFor, installTools, runStep } from '../lib/tool-install.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const cli = join(repoRoot, 'bin', 'llm-orchestrator.mjs');
const MARKER = 'orchestrate-core:flow';

/** A fresh home and project; HOME (and CODEX_HOME when given) point at them while `body` runs. */
async function withEnv(body, { codexHome = null } = {}) {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'codex-harness-')));
  const home = join(base, 'home');
  const project = join(base, 'project');
  await mkdir(home, { recursive: true });
  await mkdir(project, { recursive: true });
  const chosen = codexHome ? codexHome(home) : null;
  const saved = { HOME: process.env.HOME, CODEX_HOME: process.env.CODEX_HOME };
  process.env.HOME = home;
  if (chosen) process.env.CODEX_HOME = chosen; else delete process.env.CODEX_HOME;
  try {
    return await body({ base, home, project, codexHome: chosen ?? join(home, '.codex') });
  } finally {
    for (const [key, value] of Object.entries(saved)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
  }
}

function cliCall(args, env) {
  const clean = { ...process.env };
  for (const name of ['CODEX_HOME', 'XDG_CONFIG_HOME', 'CLAUDE_CONFIG_DIR', 'LLM_ORCHESTRATOR_OFF']) delete clean[name];
  return spawnSync(process.execPath, [cli, ...args], { cwd: repoRoot, encoding: 'utf8', env: { ...clean, ...env } });
}

const flowHandler = { type: 'command', command: `node "$HOME/.agents/skills/orchestrate-core/bin/llm-orchestrator.mjs" gate 2>/dev/null || true # ${MARKER}`, timeout: 3 };
const otherHandler = { type: 'command', command: 'node "/x/caveman-activate.js"' };
// The shape of a real ~/.codex/hooks.json: another tool's group first, ours second.
const HOOKS_JSON = {
  hooks: {
    SessionStart: [{ hooks: [otherHandler] }, { hooks: [flowHandler] }],
    UserPromptSubmit: [{ hooks: [otherHandler] }, { hooks: [flowHandler] }],
    PreToolUse: [{ hooks: [otherHandler], matcher: 'Bash' }, { hooks: [flowHandler], matcher: '.*' }],
    Stop: [{ hooks: [flowHandler] }],
  },
};

/** config.toml text as Codex writes it after the user trusted some hooks in /hooks. */
const trustedConfig = (hooksFile) => `model = "x"

[hooks.state]

[hooks.state."${hooksFile}:session_start:0:0"]
trusted_hash = "sha256:aaaa"

[hooks.state."${hooksFile}:session_start:1:0"]
trusted_hash = "sha256:bbbb"

[hooks.state."${hooksFile}:pre_tool_use:0:0"]
trusted_hash = "sha256:cccc"

[hooks.state."other@market:hooks/hooks.json:stop:0:0"]
trusted_hash = "sha256:dddd"
`;

// -------------------------------------------------------------------------- 1. hook trust

test('codexTrustedHookKeys reads only [hooks.state."…"] tables that carry a trusted_hash', () => {
  const keys = codexTrustedHookKeys(`[hooks.state]\n\n[hooks.state."/h/.codex/hooks.json:stop:0:0"]\ntrusted_hash = "sha256:1"\n\n[hooks.state."/h/.codex/hooks.json:stop:1:0"]\nenabled = false\n\n[mcp_servers.exa]\ntrusted_hash = "x"\n\n[hooks.state."/h/.codex/hooks.json:user_prompt_submit:1:0"] # trusted\ntrusted_hash = 'sha256:2'\n`);
  assert.deepEqual([...keys].sort(), ['/h/.codex/hooks.json:stop:0:0', '/h/.codex/hooks.json:user_prompt_submit:1:0']);
});

test('doctor lists the flow hook handlers Codex has no trusted_hash for, and says how to trust them', async () => {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'codex-trust-')));
  const home = join(base, 'home');
  const project = join(base, 'app');
  await mkdir(join(home, '.codex'), { recursive: true });
  await mkdir(join(project, '.git'), { recursive: true });
  const hooksFile = join(home, '.codex', 'hooks.json');
  await writeFile(hooksFile, `${JSON.stringify(HOOKS_JSON, null, 2)}\n`);
  await writeFile(join(home, '.codex', 'config.toml'), trustedConfig(hooksFile));

  const result = cliCall(['doctor', '--project', project, '--harness', 'codex', '--home', home], { HOME: join(base, 'elsewhere') });
  assert.equal(result.status, 0, result.stderr);
  const { flow } = JSON.parse(result.stdout);
  // SessionStart group 1 and PreToolUse group 0 are trusted; PreToolUse group 1 (ours), UserPromptSubmit group 1 and Stop are not.
  assert.deepEqual(flow.hooks.codex_untrusted.map(({ event, group, handler }) => `${event}:${group}:${handler}`), ['UserPromptSubmit:1:0', 'PreToolUse:1:0', 'Stop:0:0']);
  assert.ok(flow.hooks.codex_untrusted.every(({ file }) => file === hooksFile));
  const note = flow.notes.find((entry) => /trusted_hash/.test(entry));
  assert.match(note, /open \/hooks in Codex and trust them; `codex exec` needs --dangerously-bypass-hook-trust/);
  assert.match(note, /UserPromptSubmit/);
});

test('doctor reports no untrusted handler once every flow hook is trusted, and honours CODEX_HOME', async () => {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'codex-trust-all-')));
  const home = join(base, 'home');
  const project = join(base, 'app');
  const codexHome = join(home, 'cfg', 'codex');
  await mkdir(codexHome, { recursive: true });
  await mkdir(join(project, '.git'), { recursive: true });
  const hooksFile = join(codexHome, 'hooks.json');
  await writeFile(hooksFile, `${JSON.stringify(HOOKS_JSON, null, 2)}\n`);
  const everyKey = ['session_start:1:0', 'user_prompt_submit:1:0', 'pre_tool_use:1:0', 'stop:0:0'];
  await writeFile(join(codexHome, 'config.toml'), everyKey.map((key) => `[hooks.state."${hooksFile}:${key}"]\ntrusted_hash = "sha256:ok"\n`).join('\n'));

  const flow = JSON.parse(cliCall(['doctor', '--project', project, '--harness', 'codex'], { HOME: home, CODEX_HOME: codexHome }).stdout).flow;
  assert.deepEqual(flow.hooks.codex_untrusted, []);
  // Without CODEX_HOME the default ~/.codex holds nothing, so nothing is judged.
  const other = JSON.parse(cliCall(['doctor', '--project', project, '--harness', 'codex'], { HOME: home }).stdout).flow;
  assert.deepEqual(other.hooks.codex_untrusted, []);
  assert.equal(other.notes.some((entry) => /trusted_hash/.test(entry)), false);
});

test('doctor warns about AGENTS.override.md and an AGENTS.md past project_doc_max_bytes (32 KiB)', async () => {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'codex-docs-')));
  const home = join(base, 'home');
  const project = join(base, 'app');
  await mkdir(join(home, '.codex'), { recursive: true });
  await mkdir(join(project, '.git'), { recursive: true });
  const run = () => JSON.parse(cliCall(['doctor', '--project', project, '--harness', 'codex', '--home', home]).stdout).flow;

  assert.deepEqual(run().codex_instructions, { overrides: [], oversize: [] });
  await writeFile(join(project, 'AGENTS.override.md'), '# local\n');
  await writeFile(join(home, '.codex', 'AGENTS.override.md'), '# global\n');
  await writeFile(join(project, 'AGENTS.md'), 'x'.repeat(32 * 1024 + 1));
  const flow = run();
  assert.deepEqual(flow.codex_instructions.overrides, [join(project, 'AGENTS.override.md'), join(home, '.codex', 'AGENTS.override.md')]);
  assert.deepEqual(flow.codex_instructions.oversize.map(({ file, bytes, limit }) => [file, bytes, limit]), [[join(project, 'AGENTS.md'), 32769, 32768]]);
  assert.ok(flow.notes.some((note) => /AGENTS\.override\.md exists: Codex reads it instead of AGENTS\.md/.test(note)));
  assert.ok(flow.notes.some((note) => /over Codex's project_doc_max_bytes \(32768\).*cut off/.test(note)));

  // A raised limit in config.toml is honoured; a different harness is not warned about Codex files.
  await writeFile(join(home, '.codex', 'config.toml'), 'project_doc_max_bytes = 65536\n');
  assert.deepEqual(run().codex_instructions.oversize, []);
  const claude = JSON.parse(cliCall(['doctor', '--project', project, '--harness', 'claude', '--home', home]).stdout).flow;
  assert.equal(claude.codex_instructions, undefined);
});

// -------------------------------------------------------------------------- 2. exa install does not block

test('registry: the Codex Exa step is time-limited and counted by what it wrote to config.toml', () => {
  const plan = installPlanFor(findTool('exa-search'), 'codex');
  assert.deepEqual(plan.commands, ['codex mcp add exa --url https://mcp.exa.ai/mcp']);
  assert.deepEqual(plan.step_options, [{ command: plan.commands[0], timeout_s: 20, success_if: { codex_mcp: 'exa' } }]);
  assert.ok(plan.notes.some((note) => /codex mcp login exa/.test(note)), 'tells the user how to sign in if the server asks');
  // Steps without options keep the plain shape other tools and callers rely on.
  assert.equal(installPlanFor(findTool('context7'), 'codex').step_options, undefined);
});

test('installing Exa on Codex succeeds when the add command is cut off but [mcp_servers.exa] is in config.toml', async () => {
  await withEnv(async ({ home, codexHome }) => {
    await mkdir(codexHome, { recursive: true });
    await writeFile(join(codexHome, 'config.toml'), '[mcp_servers.exa]\nurl = "https://mcp.exa.ai/mcp"\n');
    const calls = [];
    const run = async (command, options) => { calls.push({ command, ...options }); return { command, code: 143, output: 'waiting for the browser', timed_out: true }; };
    const [result] = await installTools(['exa-search'], { harness: 'codex', yes: true, home, env: {}, run });
    assert.equal(result.status, 'installed');
    assert.equal(calls[0].timeoutMs, 20000, 'the step runs with its own time limit, not the 600 s default');
    assert.equal(result.steps[0].code, 0);
    assert.equal(result.steps[0].exit_code, 143);
    assert.match(result.steps[0].output, /timed out.*\[mcp_servers\.exa\] is in the Codex config/);
    assert.ok(result.notes.some((note) => /codex mcp login exa/.test(note)));
  });
});

test('installing Exa on Codex still fails when the command failed and no [mcp_servers.exa] was written', async () => {
  await withEnv(async ({ home, codexHome }) => {
    await mkdir(codexHome, { recursive: true });
    await writeFile(join(codexHome, 'config.toml'), '[mcp_servers.other]\ncommand = "x"\n');
    const [result] = await installTools(['exa-search'], { harness: 'codex', yes: true, home, env: {}, run: async (command) => ({ command, code: 1, output: 'boom' }) });
    assert.equal(result.status, 'failed');
    assert.equal(result.steps[0].code, 1);
  });
});

test('a step with a time limit is stopped with its child processes, and says it timed out', async () => {
  const started = Date.now();
  const result = await runStep('sleep 30 & sleep 30; wait', { timeoutMs: 300 });
  assert.ok(Date.now() - started < 5000, 'returned long before the children would have ended');
  assert.equal(result.timed_out, true);
  assert.notEqual(result.code, 0);
  const ok = await runStep('echo hi', { timeoutMs: 5000 });
  assert.deepEqual([ok.code, ok.output, ok.timed_out], [0, 'hi', undefined]);
});

test('the config check follows CODEX_HOME', async () => {
  await withEnv(async ({ home }) => {
    const custom = join(home, 'cfg', 'codex');
    await mkdir(custom, { recursive: true });
    await writeFile(join(custom, 'config.toml'), '[mcp_servers."exa"]\nurl = "https://mcp.exa.ai/mcp"\n');
    const run = async (command) => ({ command, code: 1, output: 'cut off' });
    assert.equal((await installTools(['exa-search'], { harness: 'codex', yes: true, home, env: { CODEX_HOME: custom }, run }))[0].status, 'installed');
    assert.equal((await installTools(['exa-search'], { harness: 'codex', yes: true, home, env: {}, run }))[0].status, 'failed', 'the default ~/.codex has no entry');
  });
});

// -------------------------------------------------------------------------- 3. detection of Codex MCP tables

test('codexMcpServerNames: a [mcp_servers.<name>] table counts as the server, comments and other tables do not', () => {
  const names = codexMcpServerNames(`# [mcp_servers.commented]\n[mcp_servers.exa]\nurl = "u"\n[mcp_servers."context7"]\n[mcp_servers.'serena'.env]\n  [ mcp_servers . mempalace ]\n[projects."/x/mcp_servers.fake"]\n[mcp_servers."sequential-thinking"]\n[mcp_servers.playwright]\n`);
  assert.deepEqual([...names].sort(), ['context7', 'exa', 'mempalace', 'playwright', 'sequential-thinking', 'serena']);
});

test('every Codex MCP install is detected from $CODEX_HOME/config.toml, and a project .codex/config.toml counts too', async () => {
  await withEnv(async ({ codexHome, project }) => {
    const present = (list, id) => list.find((item) => item.id === id)?.present;
    await mkdir(codexHome, { recursive: true });
    await writeFile(join(codexHome, 'config.toml'), '[mcp_servers.exa]\nurl = "https://mcp.exa.ai/mcp"\n\n[mcp_servers.mempalace]\ncommand = "mempalace-mcp"\n\n[mcp_servers.sequential-thinking]\ncommand = "npx"\n');
    const first = await checkMandatoryTools(project);
    assert.equal(present(first, 'research.retrieve'), true, 'exa');
    assert.equal(present(first, 'memory.recall'), true, 'mempalace');
    assert.equal(present(await checkRecommendedTools(project), 'reasoning.checkpoints'), true, 'sequential-thinking');
    assert.equal(present(first, 'docs.current'), false, 'context7 is not declared');

    await mkdir(join(project, '.codex'), { recursive: true });
    await writeFile(join(project, '.codex', 'config.toml'), '[mcp_servers."context7"]\ncommand = "npx"\n');
    assert.equal(present(await checkMandatoryTools(project), 'docs.current'), true, 'project-scope config.toml');
  });
});

test('a commented-out [mcp_servers.exa] table is not an installed server', async () => {
  await withEnv(async ({ codexHome, project }) => {
    await mkdir(codexHome, { recursive: true });
    await writeFile(join(codexHome, 'config.toml'), '# [mcp_servers.exa]\n');
    assert.equal((await checkMandatoryTools(project)).find((item) => item.id === 'research.retrieve').present, false);
  });
});

// -------------------------------------------------------------------------- 4. CODEX_HOME

test('codexHomeDir: CODEX_HOME when absolute; with insideHome also within the home and without `..`', async () => {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'codex-home-')));
  const home = join(base, 'home');
  await mkdir(home, { recursive: true });
  assert.equal(codexHomeDir({}, home), join(home, '.codex'));
  assert.equal(codexHomeDir({ CODEX_HOME: 'relative/dir' }, home), join(home, '.codex'));
  assert.equal(codexHomeDir({ CODEX_HOME: join(base, 'outside') }, home), join(base, 'outside'));
  assert.equal(codexHomeDir({ CODEX_HOME: join(base, 'outside') }, home, { insideHome: true }), join(home, '.codex'));
  assert.equal(codexHomeDir({ CODEX_HOME: join(home, 'cfg', 'codex') }, home, { insideHome: true }), join(home, 'cfg', 'codex'));
  assert.equal(codexHomeDir({ CODEX_HOME: `${home}/a/../../outside` }, home, { insideHome: true }), join(home, '.codex'));
});

test('the Codex prompts root follows CODEX_HOME inside the home, and --home ignores the variable', async () => {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'codex-prompts-root-')));
  const home = join(base, 'home');
  await mkdir(home, { recursive: true });
  const saved = { HOME: process.env.HOME, CODEX_HOME: process.env.CODEX_HOME };
  process.env.HOME = home;
  try {
    delete process.env.CODEX_HOME;
    assert.equal(parseOptions(['--global', '--harness', 'codex'], 'install').codexPromptsRoot, join(home, '.codex', 'prompts'));
    process.env.CODEX_HOME = join(home, 'cfg', 'codex');
    assert.equal(parseOptions(['--global', '--harness', 'codex'], 'install').codexPromptsRoot, join(home, 'cfg', 'codex', 'prompts'));
    assert.equal(parseOptions(['--project', join(base, 'p'), '--harness', 'codex'], 'install').codexPromptsRoot, join(home, 'cfg', 'codex', 'prompts'));
    process.env.CODEX_HOME = join(base, 'outside');
    assert.equal(parseOptions(['--global', '--harness', 'codex'], 'install').codexPromptsRoot, join(home, '.codex', 'prompts'), 'outside the home: the default stays');
    process.env.CODEX_HOME = join(home, 'cfg', 'codex');
    assert.equal(parseOptions(['--global', '--harness', 'codex', '--home', home], 'install').codexPromptsRoot, join(home, '.codex', 'prompts'), '--home is self-contained');
    assert.equal(parseOptions(['--global', '--harness', 'codex', '--codex-prompts-root', join(base, 'mine')], 'install').codexPromptsRoot, join(base, 'mine'));
    assert.equal(parseOptions(['--global', '--harness', 'claude'], 'install').codexPromptsRoot, undefined);
  } finally {
    for (const [key, value] of Object.entries(saved)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
  }
});

test('skills and plugin caches under CODEX_HOME are found', async () => {
  await withEnv(async ({ codexHome, project }) => {
    const present = (list, id) => list.find((item) => item.id === id)?.present;
    assert.equal(present(await checkMandatoryTools(project), 'communication.concise'), false);
    await mkdir(join(codexHome, 'skills', 'caveman'), { recursive: true });
    assert.equal(present(await checkMandatoryTools(project), 'communication.concise'), true, 'a skill under $CODEX_HOME/skills');
    assert.equal(present(await checkMandatoryTools(project), 'orchestration.bootstrap'), false);
    await mkdir(join(codexHome, 'plugins', 'cache', 'claude-plugins-official', 'superpowers'), { recursive: true });
    assert.equal(present(await checkMandatoryTools(project), 'orchestration.bootstrap'), true, 'a plugin under $CODEX_HOME/plugins/cache');
  }, { codexHome: (home) => join(home, 'cfg', 'codex') });
});

// -------------------------------------------------------------------------- 5. install --global writes the prompts

test('install --global --harness codex writes the prompts into $CODEX_HOME/prompts; uninstall removes them', async () => {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'codex-global-prompts-')));
  const home = join(base, 'home');
  const codexHome = join(home, 'cfg', 'codex');
  await mkdir(home, { recursive: true });
  const env = { HOME: home, CODEX_HOME: codexHome, XDG_STATE_HOME: join(base, 'state') };

  const dry = JSON.parse(cliCall(['install', '--global', '--harness', 'codex'], env).stdout);
  assert.ok(dry.changes.some(({ scope, path }) => scope === 'prompts' && path === 'orchestrate.md'), 'the plan lists the prompts');
  await assert.rejects(readdir(join(codexHome, 'prompts')), 'a dry run writes nothing');

  const applied = cliCall(['install', '--global', '--harness', 'codex', '--apply'], env);
  assert.equal(applied.status, 0, applied.stderr);
  const written = (await readdir(join(codexHome, 'prompts'))).sort();
  assert.ok(written.includes('orchestrate.md') && written.length > 3, written.join(','));
  assert.match(await readFile(join(codexHome, 'prompts', 'orchestrate.md'), 'utf8'), /orchestrate/i);
  const manifest = JSON.parse(await readFile(JSON.parse(applied.stdout).manifestPath, 'utf8'));
  assert.ok(manifest.files.some((file) => file.scope === 'prompts' && file.path === 'orchestrate.md'), 'recorded in the manifest');
  const install = JSON.parse(applied.stdout);
  assert.match(install.flow_hooks.note, /open \/hooks in Codex and trust them/);
  assert.deepEqual([...new Set(install.flow_hooks.codex_untrusted.map(({ file }) => file))], [join(codexHome, 'hooks.json')]);

  assert.deepEqual(JSON.parse(cliCall(['install', '--global', '--harness', 'codex', '--apply'], env).stdout).changes, [], 'a second install is a no-op');

  const removed = cliCall(['uninstall', '--global', '--harness', 'codex', '--apply'], env);
  assert.equal(removed.status, 0, removed.stderr);
  assert.deepEqual(await readdir(join(codexHome, 'prompts')).catch(() => []), [], 'the prompts are gone');
  assert.deepEqual(JSON.parse(removed.stdout).preserved, []);
});

test('a global prompt the user edited is left alone and blocks only the Codex harness', async () => {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'codex-global-prompts-edit-')));
  const home = join(base, 'home');
  await mkdir(join(home, '.codex', 'prompts'), { recursive: true });
  await writeFile(join(home, '.codex', 'prompts', 'orchestrate.md'), 'my own prompt\n');
  const env = { HOME: home, XDG_STATE_HOME: join(base, 'state') };
  const result = cliCall(['install', '--global', '--harness', 'codex', '--apply'], env);
  assert.notEqual(result.status, 0);
  assert.equal(await readFile(join(home, '.codex', 'prompts', 'orchestrate.md'), 'utf8'), 'my own prompt\n');
  assert.ok(JSON.parse(result.stdout).conflicts.includes('orchestrate.md'));
});

// -------------------------------------------------------------------------- 6. Superpowers on Codex

test('Superpowers on Codex comes from the claude-plugins-official marketplace, not the ChatGPT-login remote one', () => {
  const plan = installPlanFor(findTool('superpowers-workflows'), 'codex');
  assert.deepEqual(plan.commands, ['codex plugin marketplace add anthropics/claude-plugins-official --ref 03ee161f621d745fa84a4b88e935cebdbf446fd3', 'codex plugin add superpowers@claude-plugins-official']);
  assert.equal(plan.commands.some((command) => /openai-curated-remote/.test(command)), false);
});
