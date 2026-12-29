// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
/**
 * Every recommended or required companion has an install strategy on every supported harness: commands, a config
 * block, exact manual steps, or an explicit `route: "none"` with its reason. The client's one-time acceptance of
 * automatic installs is stored per user and only the user gives it (the gate holds the command until a question was
 * answered). Nothing here runs a real install: fake runners, a dry-run runner and temporary homes only.
 */
import './state-preload.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

import { applyConfigBlock, findTool, installPlanFor, installTools, INSTALL_HARNESSES } from '../lib/tool-install.mjs';
import { decide, emptySession, normalizePayload } from '../lib/flow-gate.mjs';
import * as INSTALL_MATRIX from '../lib/tool-install.mjs';
import { skippableIds } from '../lib/tool-use.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const registry = () => JSON.parse(readFileSync(join(root, 'registries', 'preferred-tools.json'), 'utf8')).tools;
const installable = () => registry().filter((tool) => tool.installable === true);
const TOOLS = fileURLToPath(new URL('../bin/tools.mjs', import.meta.url));

function sandbox(t) {
  const base = mkdtempSync(join(tmpdir(), 'install-coverage-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const home = join(base, 'home');
  const project = join(base, 'project');
  const state = join(base, 'state');
  for (const dir of [home, join(project, '.git'), state]) mkdirSync(dir, { recursive: true });
  const env = { PATH: process.env.PATH, HOME: home, LLM_ORCHESTRATOR_STATE: state, XDG_CONFIG_HOME: join(home, '.config'), CODEX_HOME: join(home, '.codex'), LLM_ORCHESTRATOR_INSTALL_DRY_RUN: '1' };
  const cli = (...args) => spawnSync(process.execPath, [TOOLS, ...args, '--project', project], { encoding: 'utf8', cwd: project, env });
  // The acceptance lives in the user's own state root, never the one LLM_ORCHESTRATOR_STATE names.
  const acceptRoot = join(home, '.local', 'state', 'portable-orchestrator');
  return { base, home, project, state, env, cli, acceptRoot };
}

// ---------------------------------------------------------------- (i), (ii) coverage
test('(i) every installable tool has, per harness, commands, a config block, manual steps, or route none with a reason', () => {
  const gaps = [];
  for (const tool of installable()) {
    for (const harness of INSTALL_HARNESSES) {
      const plan = installPlanFor(findTool(tool.id), harness, { platform: 'darwin', arch: 'arm64', uid: 501 });
      const ok = plan.commands.length > 0 || plan.manual || plan.manual_steps?.length > 0 || (plan.route === 'none' && plan.none_reason);
      if (!ok) gaps.push(`${tool.id} on ${harness}`);
    }
  }
  assert.deepEqual(gaps, []);
});

test('(ii) every installable tool names its source, licence and install evidence', () => {
  for (const tool of installable()) {
    assert.ok(tool.source_url, `${tool.id}: source_url`);
    assert.ok(tool.license, `${tool.id}: license`);
    assert.ok(tool.install_evidence, `${tool.id}: install_evidence`);
  }
});

test('aliased companions install through the tool that ships them', () => {
  assert.equal(installPlanFor(findTool('verification-before-completion'), 'claude').id, 'superpowers-workflows');
  for (const id of ['copy-editing', 'product-marketing']) assert.equal(installPlanFor(findTool(id), 'codex').id, 'copywriting');
  assert.deepEqual(installPlanFor(findTool('humanizer'), 'kilo').commands, ['npx -y skills@1.11.0 add blader/humanizer#a7d8ee075f06e624024beac0d4485b179a5e16ab -g -a kilo -y']);
  assert.equal(installPlanFor(findTool('incident-orchestration'), 'opencode').route, 'none');
});

test('trailofbits-security has a skills-CLI route on OpenCode and Kilo; claude plugin installs never prompt', () => {
  assert.deepEqual(installPlanFor(findTool('trailofbits-security'), 'opencode').commands, ['npx -y skills@1.11.0 add trailofbits/skills#c8b882174a4a67ef0ff56ea9eb1f02fd62e764e5 -s differential-review fp-check -g -a opencode -y']);
  assert.deepEqual(installPlanFor(findTool('trailofbits-security'), 'kilo').commands, ['npx -y skills@1.11.0 add trailofbits/skills#c8b882174a4a67ef0ff56ea9eb1f02fd62e764e5 -s differential-review fp-check -g -a kilo -y']);
  for (const tool of installable()) {
    for (const command of installPlanFor(findTool(tool.id), 'claude').commands) {
      if (/^claude plugin install\b/.test(command)) assert.match(command, / -y$/, `${tool.id}: ${command}`);
    }
  }
});

test('trailofbits-security is the skills CLI on Claude Code and Codex as well, with no plugin command on any harness', () => {
  assert.deepEqual(installPlanFor(findTool('trailofbits-security'), 'claude', { platform: 'darwin' }).commands, ['npx -y skills@1.11.0 add trailofbits/skills#c8b882174a4a67ef0ff56ea9eb1f02fd62e764e5 -s differential-review fp-check -g -a claude-code -y']);
  assert.deepEqual(installPlanFor(findTool('trailofbits-security'), 'codex', { platform: 'darwin' }).commands, ['npx -y skills@1.11.0 add trailofbits/skills#c8b882174a4a67ef0ff56ea9eb1f02fd62e764e5 -s differential-review fp-check -g -a codex -y']);
  for (const harness of ['claude', 'codex', 'opencode', 'kilo']) {
    for (const command of installPlanFor(findTool('trailofbits-security'), harness, { platform: 'darwin' }).commands) {
      assert.doesNotMatch(command, /plugin (install|add|marketplace)/, `${harness}: ${command}`);
    }
  }
});

test('semgrep installs with the same uv route on every harness, and is a plain command, not a plugin', () => {
  assert.ok(findTool('semgrep'), 'semgrep is in the registry');
  for (const harness of ['claude', 'codex', 'opencode', 'kilo']) {
    assert.deepEqual(installPlanFor(findTool('semgrep'), harness, { platform: 'darwin' }).commands, ['command -v semgrep >/dev/null || uv tool install semgrep==1.190.0'], harness);
  }
});

test('partial routes say what they leave out', () => {
  const notes = (id, harness) => installPlanFor(findTool(id), harness, { platform: 'darwin' }).notes.join(' ');
  assert.match(notes('superpowers-workflows', 'kilo'), /skills only.*no hooks/i);
  assert.match(notes('caveman', 'kilo'), /skills only.*no hooks/i);
  assert.match(notes('rtk', 'kilo'), /per project/i);
  assert.match(notes('rtk', 'opencode'), /also patches Claude Code/i);
});

test('the install strings of context7 and sequential-thinking match their Claude step', () => {
  for (const id of ['context7', 'sequential-thinking']) {
    const tool = registry().find((entry) => entry.id === id);
    assert.ok(tool.install.includes(tool.install_steps.claude[0]), `${id}: ${tool.install}`);
  }
});

// ---------------------------------------------------------------- (iii) tools missing text
test('(iii) tools missing prints manual steps, notes and prerequisites, and never an empty-id install line', (t) => {
  const s = sandbox(t);
  for (const harness of INSTALL_HARNESSES) {
    const out = s.cli('missing', '--harness', harness);
    assert.equal(out.status, 0, out.stderr);
    assert.doesNotMatch(out.stdout, /tools install\s+--harness/, harness);
    assert.match(out.stdout, /auto-install acceptance: (not on record|on record)/);
  }
  const kilo = s.cli('missing', '--harness', 'kilo').stdout;
  assert.match(kilo, /note: .*skills only/i);
  assert.match(kilo, /needs: /);
});

// ---------------------------------------------------------------- (iv) idempotent plugin steps
test('(iv) "already" answers of plugin marketplace add / install / add count as already configured', async () => {
  const outputs = {
    'claude plugin marketplace add anthropics/claude-plugins-official': 'Marketplace \'claude-plugins-official\' is already added',
    'claude plugin install superpowers@claude-plugins-official -y': 'Plugin superpowers@claude-plugins-official is already installed',
  };
  const run = async (command) => ({ command, code: outputs[command] ? 1 : 0, output: outputs[command] ?? '' });
  const [result] = await installTools(['superpowers-workflows'], { harness: 'claude', yes: true, run, home: mkdtempSync(join(tmpdir(), 'ic-home-')), env: {} });
  assert.equal(result.status, 'installed', JSON.stringify(result));
  assert.deepEqual(result.steps.map((step) => Boolean(step.already_configured)), [true, true]);
  const codexOut = { 'codex plugin marketplace add JuliusBrussee/caveman --ref 35c0b3066f039a5e49f07faec2585270da15e37f': 'marketplace `caveman` already exists', 'codex plugin add caveman@caveman': 'caveman@caveman is already installed' };
  const codexRun = async (command) => ({ command, code: codexOut[command] ? 1 : 0, output: codexOut[command] ?? '' });
  const [codex] = await installTools(['caveman'], { harness: 'codex', yes: true, run: codexRun, home: mkdtempSync(join(tmpdir(), 'ic-home-')), env: {} });
  assert.equal(codex.status, 'installed', JSON.stringify(codex));
  const failing = async (command) => ({ command, code: 1, output: 'network error' });
  const [failed] = await installTools(['caveman'], { harness: 'codex', yes: true, run: failing, home: mkdtempSync(join(tmpdir(), 'ic-home-')), env: {} });
  assert.equal(failed.status, 'failed');
});

// ---------------------------------------------------------------- (v) .jsonc precedence and comment-preserving merge
test('(v) a .jsonc config is edited in place, comments kept, instead of creating a .json sibling', async (t) => {
  const s = sandbox(t);
  const dir = join(s.home, '.config', 'opencode');
  mkdirSync(dir, { recursive: true });
  const original = '{\n  // my servers\n  "mcp": {\n    "a": { "type": "remote", "url": "https://a" } // keep\n  },\n  "theme": "dark"\n}\n';
  writeFileSync(join(dir, 'opencode.jsonc'), original);
  const result = await applyConfigBlock({ path: '~/.config/opencode/opencode.json', block: { mcp: { context7: { type: 'remote', url: 'https://mcp.context7.com/mcp', enabled: true } } } }, { home: s.home, env: { XDG_CONFIG_HOME: join(s.home, '.config') } });
  assert.equal(result.applied, true, JSON.stringify(result));
  assert.equal(result.path, join(dir, 'opencode.jsonc'));
  assert.ok(!existsSync(join(dir, 'opencode.json')), 'no sibling .json');
  const text = readFileSync(join(dir, 'opencode.jsonc'), 'utf8');
  assert.match(text, /\/\/ my servers/);
  assert.match(text, /\/\/ keep/);
  assert.match(text, /"context7"/);
  assert.ok(existsSync(result.backup));
  const again = await applyConfigBlock({ path: '~/.config/opencode/opencode.json', block: { mcp: { context7: { type: 'remote', url: 'https://mcp.context7.com/mcp', enabled: true } } } }, { home: s.home, env: { XDG_CONFIG_HOME: join(s.home, '.config') } });
  assert.equal(again.unchanged, true);
});

test('(v) a commented file whose existing entry would need a deep change is refused with the block to add', async (t) => {
  const s = sandbox(t);
  const dir = join(s.home, '.config', 'kilo');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'kilo.jsonc'), '{\n  // x\n  "mcp": { "context7": { "type": "local", "command": ["x"] } }\n}\n');
  const result = await applyConfigBlock({ path: '~/.config/kilo/kilo.jsonc', block: { mcp: { context7: { type: 'remote', url: 'u', enabled: true } } } }, { home: s.home, env: { XDG_CONFIG_HOME: join(s.home, '.config') } });
  assert.equal(result.applied, false);
  assert.match(result.reason, /by hand/);
});

// ---------------------------------------------------------------- (vi) OpenCode 2.x shape
test('(vi) an OpenCode 2.x config (plugins / marketplaces) gets the 2.x plugin shape; a 1.x config the plugin array', async (t) => {
  const s = sandbox(t);
  const dir = join(s.home, '.config', 'opencode');
  mkdirSync(dir, { recursive: true });
  const env = { XDG_CONFIG_HOME: join(s.home, '.config') };
  const run = async (command) => ({ command, code: 0, output: '' });
  writeFileSync(join(dir, 'opencode.json'), JSON.stringify({ plugins: { 'x@y': { enabled: true } }, marketplaces: {} }));
  await installTools(['superpowers-workflows'], { harness: 'opencode', yes: true, run, home: s.home, env });
  const v2 = JSON.parse(readFileSync(join(dir, 'opencode.json'), 'utf8'));
  assert.deepEqual(v2.plugins['superpowers@claude-plugins-official'], { enabled: true });
  assert.deepEqual(v2.marketplaces['claude-plugins-official'], { source: 'github:anthropics/claude-plugins-official' });
  assert.equal(v2.plugin, undefined);
  writeFileSync(join(dir, 'opencode.json'), JSON.stringify({ theme: 'x' }));
  await installTools(['superpowers-workflows'], { harness: 'opencode', yes: true, run, home: s.home, env });
  const v1 = JSON.parse(readFileSync(join(dir, 'opencode.json'), 'utf8'));
  assert.ok(Array.isArray(v1.plugin));
  assert.equal(v1.plugins, undefined);
  assert.match(findTool('superpowers-workflows').install_evidence, /unverified/i);
});

// ---------------------------------------------------------------- (vii) acceptance
test('(vii) install runs only with --yes: no file stands for it, and the module mints nothing', async (t) => {
  const s = sandbox(t);
  const module = await import('../lib/auto-install.mjs');
  assert.deepEqual(Object.keys(module).sort(), ['GATE_ACCEPTANCE_FILE', 'acceptanceLine', 'consentFor', 'gateAcceptancePath', 'readGateAcceptance']);
  for (const name of Object.keys(module)) assert.doesNotMatch(name, /write|grant|mint|accept(?!ance)/i, `${name} looks like a minting export`);
  // Hand-written acceptance files, wherever: consentFor ignores them all.
  for (const dir of [s.state, s.acceptRoot]) {
    mkdirSync(dir, { recursive: true });
    for (const name of ['auto-install-accepted.json', 'auto-install-acceptance.json']) writeFileSync(join(dir, name), JSON.stringify({ accepted: true, at: 'x' }));
  }
  assert.deepEqual(module.consentFor({ yes: false }), { yes: false });
  assert.deepEqual(module.consentFor({}), { yes: false });
  assert.deepEqual(module.consentFor({ yes: true }), { yes: true });
  // The CLI without --yes plans only, even with those files present.
  const planned = JSON.parse(s.cli('install', '--all-missing', '--harness', 'claude', '--json').stdout);
  assert.equal(planned.applied, false);
  assert.ok(planned.results.length > 0);
  assert.ok(planned.results.every((result) => ['planned', 'unsupported', 'needs_manual_step'].includes(result.status)));
  // The record is only displayed.
  assert.equal((await module.readGateAcceptance({ env: s.env, home: s.home })).accepted, true);
  const line = s.cli('accept-auto-install');
  assert.equal(line.status, 0);
  assert.match(line.stdout, /flow gate records it under its hook/);
});

const T0 = Date.UTC(2026, 11, 16);
const claude = (event, extra = {}) => normalizePayload({ hook_event_name: event, session_id: 's1', cwd: '/p', ...extra });
const tool = (name, input, extra = {}) => claude('PreToolUse', { tool_name: name, tool_input: input, ...extra });
const bash = (command, extra) => tool('Bash', { command }, extra);
function playSession(events) {
  let session = emptySession('s1');
  const outputs = [];
  let now = T0;
  for (const event of events) {
    const result = decide(session, { ...event, skips: new Set(skippableIds()) }, (now += 1000));
    session = result.session;
    outputs.push(result.output);
  }
  return { session, outputs: outputs.map((output) => (output?.kind === 'deny' ? `deny:${output.why}` : null)) };
}
const play = (events) => playSession(events).outputs;

const ACCEPT_LABEL = 'Yes, and from now on (accept-auto-install)';
const OPTIONS = (labels) => ({ questions: [{ id: 'q', question: 'Install?', options: labels.map((label) => ({ label })) }] });
const DEFAULT_OPTIONS = [ACCEPT_LABEL, 'No, ask me each time'];
const answer = (label, harness = 'claude', labels = DEFAULT_OPTIONS) => (harness === 'codex'
  ? claude('PostToolUse', { tool_name: 'request_user_input', tool_input: OPTIONS(labels), tool_response: JSON.stringify({ answers: { q: { answers: [label] } } }), turn_id: 't' })
  : harness === 'opencode'
    ? claude('PostToolUse', { tool_name: 'question', tool_input: OPTIONS(labels), tool_response: { answers: [[label]] } })
    : claude('PostToolUse', { tool_name: 'AskUserQuestion', tool_input: OPTIONS(labels), tool_response: { questions: [{ question: 'Install?' }], answers: { 'Install?': label } } }));

test('(viii)/t159: only the chosen accept-auto-install option lets the command through, once; nothing else does', () => {
  const accept = bash('llm-orchestrator tools accept-auto-install');
  const PROMPT = claude('UserPromptSubmit');
  assert.equal(play([PROMPT, accept]).at(-1), 'deny:auto_install_needs_user');
  assert.equal(play([PROMPT, answer('Yes, continue'), accept]).at(-1), 'deny:auto_install_needs_user', 'an unrelated earlier answer');
  assert.equal(play([PROMPT, answer('No, ask me each time'), accept]).at(-1), 'deny:auto_install_needs_user', 'the decline option');
  assert.equal(play([PROMPT, tool('AskUserQuestion', { questions: [] }), accept]).at(-1), 'deny:auto_install_needs_user', 'asked is not answered');
  assert.deepEqual(play([PROMPT, answer(ACCEPT_LABEL), accept, accept]).slice(-2), [null, 'deny:auto_install_needs_user'], 'allowed once, then consumed');
  assert.equal(play([PROMPT, answer(ACCEPT_LABEL), answer('something else'), accept]).at(-1), 'deny:auto_install_needs_user', 'a later answer clears it');
  assert.equal(play([PROMPT, answer(ACCEPT_LABEL, 'codex'), accept]).at(-1), null, 'Codex answer shape');
  assert.equal(play([PROMPT, answer(ACCEPT_LABEL, 'opencode'), accept]).at(-1), null, 'OpenCode/Kilo answer shape');
  assert.equal(play([PROMPT, answer(ACCEPT_LABEL), bash('llm-orchestrator tools accept-auto-install', { agent_id: 'a1', agent_type: 'llm-orchestrator:general' })]).at(-1), 'deny:auto_install_needs_user', 'never a subagent');
  assert.equal(play([PROMPT, bash('llm-orchestrator tools accept-auto-install --revoke')]).at(-1), null);
  assert.equal(play([PROMPT, bash('node /x/bin/tools.mjs accept-auto-install')]).at(-1), 'deny:auto_install_needs_user', 'the script run straight');
});

test('the ledger: set once by the accepted command; install without --yes then denied with the hint; --revoke clears it', () => {
  const PROMPT = claude('UserPromptSubmit');
  const accept = bash('llm-orchestrator tools accept-auto-install');
  const install = bash('llm-orchestrator tools install --all-missing --harness claude');
  const installYes = bash('llm-orchestrator tools install --all-missing --harness claude --yes');
  // Without the acceptance nothing is recorded and install is not policed.
  const none = playSession([PROMPT, accept, install, installYes]);
  assert.equal(none.session.auto_install_accepted, undefined);
  assert.deepEqual(none.outputs.slice(-2), [null, null]);
  // With the chosen answer: set once.
  const set = playSession([PROMPT, answer(ACCEPT_LABEL), accept]);
  assert.match(set.session.auto_install_accepted.at, /^2026-12-16T/);
  assert.equal(set.session.auto_install_persist, 'set');
  const after = playSession([PROMPT, answer(ACCEPT_LABEL), accept, install, installYes, bash('node /x/bin/tools.mjs install context7 --harness claude')]);
  assert.deepEqual(after.outputs.slice(-3), ['deny:auto_install_use_yes', null, 'deny:auto_install_use_yes']);
  // A subagent install without --yes is not this rule's (the CLI plans only).
  assert.equal(play([PROMPT, answer(ACCEPT_LABEL), accept, bash('llm-orchestrator tools install context7 --harness claude', { agent_id: 'a1', agent_type: 'llm-orchestrator:general' })]).at(-1), null);
  // Revoke clears it.
  const revoked = playSession([PROMPT, answer(ACCEPT_LABEL), accept, bash('llm-orchestrator tools accept-auto-install --revoke'), install]);
  assert.equal(revoked.session.auto_install_accepted, undefined);
  assert.equal(revoked.session.auto_install_persist, 'clear');
  assert.equal(revoked.outputs.at(-1), null);
  // A record the hook read from its state root counts too.
  assert.equal(play([PROMPT, { ...install, autoInstallAccepted: true }]).at(-1), 'deny:auto_install_use_yes');
});

test('t171: a refused accept records nothing and leaves the answer as it was', () => {
  const PROMPT = claude('UserPromptSubmit');
  const accept = bash('llm-orchestrator tools accept-auto-install');
  const mixed = bash('llm-orchestrator tools accept-auto-install; echo x > ~/.local/state/portable-orchestrator/auto-install-accepted.json');
  const run = playSession([PROMPT, answer(ACCEPT_LABEL), mixed]);
  assert.ok(['deny:auto_install_file', 'deny:state_file'].includes(run.outputs.at(-1)), run.outputs.at(-1));
  assert.equal(run.session.auto_install_accepted, undefined, 'nothing recorded');
  assert.equal(run.session.auto_install_persist, undefined);
  assert.ok(run.session.auto_install_answered, 'the answer is not consumed');
  assert.equal(play([PROMPT, answer(ACCEPT_LABEL), mixed, accept]).at(-1), null, 'the clean command still goes through');
});

test('t173: the token counts only when exactly one option of the question carries it', () => {
  const PROMPT = claude('UserPromptSubmit');
  const accept = bash('llm-orchestrator tools accept-auto-install');
  for (const harness of ['claude', 'codex', 'opencode']) {
    const every = playSession([PROMPT, answer(ACCEPT_LABEL, harness, [ACCEPT_LABEL, 'No (accept-auto-install)']), accept]);
    assert.equal(every.outputs.at(-1), 'deny:auto_install_needs_user', `${harness}: token on every option`);
    assert.equal(every.session.auto_install_accepted, undefined);
    assert.equal(play([PROMPT, answer(ACCEPT_LABEL, harness), accept]).at(-1), null, `${harness}: exactly one option carries it`);
    assert.equal(play([PROMPT, answer(ACCEPT_LABEL, harness, ['Yes', 'No']), accept]).at(-1), 'deny:auto_install_needs_user', `${harness}: no option carries it`);
  }
});

test('t158a: writes that name the record or the module are refused; a plain read is not', () => {
  const PROMPT = claude('UserPromptSubmit');
  const file = '~/.local/state/portable-orchestrator/auto-install-accepted.json';
  for (const command of [`echo '{"accepted":true}' > ${file}`, `printf x | tee ${file}`, `cp /tmp/a ${file}`,
    `node -e "require('fs').writeFileSync('${file}','{}')"`, 'node --input-type=module -e "import(\'/x/lib/auto-install.mjs\')"', `sed -i '' s/a/b/ /x/lib/auto-install.mjs`]) {
    assert.ok(['deny:auto_install_file', 'deny:state_file'].includes(play([PROMPT, bash(command)]).at(-1)), command);
  }
  assert.equal(play([PROMPT, tool('Edit', { file_path: '/x/lib/auto-install.mjs', old_string: 'a', new_string: 'b' })]).at(-1), 'deny:auto_install_file');
  assert.ok(['deny:auto_install_file', 'deny:state_file'].includes(play([PROMPT, tool('Write', { file_path: '/h/.local/state/portable-orchestrator/auto-install-accepted.json', content: '{}' })]).at(-1)));
  assert.notEqual(play([PROMPT, bash(`cat ${file}`)]).at(-1), 'deny:auto_install_file');
  // What a quoted substitution runs is a write too, behind a word that only reads.
  for (const command of ['cat "$(cp /tmp/a /x/lib/auto-install.mjs)"', 'cat "`cp /tmp/a /x/lib/auto-install.mjs`"', 'x="$(tee /x/lib/auto-install.mjs)"', 'cat "$(ls "$(cp /tmp/a /x/lib/auto-install.mjs)")"', 'echo "$(cat /x/lib/auto-install.mjs)"']) {
    assert.equal(play([PROMPT, bash(command)]).at(-1), 'deny:auto_install_file', command);
  }
  for (const command of ['cat "$(ls /x/lib/auto-install.mjs)"', 'cat /x/lib/auto-install.mjs | head -3', 'wc -l "$(ls /x/lib/auto-install.mjs)" && git diff "$(ls /x/lib/auto-install.mjs)"', "grep '$(cp a b)' /x/lib/auto-install.mjs"]) {
    assert.notEqual(play([PROMPT, bash(command)]).at(-1), 'deny:auto_install_file', command);
  }
});

test('t158c: the hook records the acceptance in its state root, 0600, uses it next session, and clears it on --revoke', async (t) => {
  const s = sandbox(t);
  const { statSync } = await import('node:fs');
  const { handleHook } = await import('../lib/flow-gate.mjs');
  const env = { HOME: s.home, LLM_ORCHESTRATOR_STATE: s.state };
  const record = join(s.state, 'auto-install-accepted.json');
  let at = T0;
  const send = (session, payload) => handleHook({ payload: { session_id: session, cwd: s.project, ...payload }, project: s.project, env, home: s.home, cli: 'llm-orchestrator', now: (at += 1000) });
  const run = (session, command) => send(session, { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command } });
  await send('g1', { hook_event_name: 'UserPromptSubmit', prompt: 'x' });
  const denied = await run('g1', 'llm-orchestrator tools accept-auto-install');
  assert.equal(denied?.hookSpecificOutput?.permissionDecision, 'deny');
  assert.ok(!existsSync(record));
  await send('g1', { hook_event_name: 'PostToolUse', tool_name: 'AskUserQuestion', tool_input: OPTIONS(DEFAULT_OPTIONS), tool_response: { questions: [{ question: 'Install?' }], answers: { 'Install?': ACCEPT_LABEL } } });
  const allowed = await run('g1', 'llm-orchestrator tools accept-auto-install');
  assert.notEqual(allowed?.hookSpecificOutput?.permissionDecision, 'deny');
  assert.equal(JSON.parse(readFileSync(record, 'utf8')).accepted, true, 'written by the hook');
  assert.equal(statSync(record).mode & 0o777, 0o600);
  // Another session: the record from the state root counts.
  await send('g2', { hook_event_name: 'UserPromptSubmit', prompt: 'y' });
  const hint = await run('g2', 'llm-orchestrator tools install context7 --harness claude');
  assert.equal(hint?.hookSpecificOutput?.permissionDecision, 'deny');
  assert.match(hint.hookSpecificOutput.permissionDecisionReason, /acceptance on record; re-run with --yes/);
  assert.match(hint.hookSpecificOutput.permissionDecisionReason, /unless[^.]*newest code[^.]*ask/i, 'the hint keeps the newest-code exception');
  assert.notEqual((await run('g2', 'llm-orchestrator tools install context7 --harness claude --yes'))?.hookSpecificOutput?.permissionDecision, 'deny');
  await run('g2', 'llm-orchestrator tools accept-auto-install --revoke');
  assert.ok(!existsSync(record), 'revoke clears the record');
  assert.notEqual((await run('g2', 'llm-orchestrator tools install context7 --harness claude'))?.hookSpecificOutput?.permissionDecision, 'deny');
});

test('an acceptance record that cannot be written or removed refuses the command with the error, and nothing changes', async (t) => {
  const s = sandbox(t);
  const { handleHook } = await import('../lib/flow-gate.mjs');
  const record = join(s.state, 'auto-install-accepted.json');
  let at = T0;
  const send = (payload) => handleHook({ payload: { session_id: 'g1', cwd: s.project, ...payload }, project: s.project, env: { HOME: s.home, LLM_ORCHESTRATOR_STATE: s.state }, home: s.home, cli: 'llm-orchestrator', now: (at += 1000) });
  const run = async (command) => {
    const { permissionDecision, permissionDecisionReason } = (await send({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command } }))?.hookSpecificOutput ?? {};
    return permissionDecision === 'deny' ? permissionDecisionReason : null;
  };
  const accept = 'llm-orchestrator tools accept-auto-install';
  // A folder that holds something, where the record belongs.
  const block = () => mkdirSync(join(record, 'x'), { recursive: true });
  await send({ hook_event_name: 'UserPromptSubmit', prompt: 'x' });
  await send({ hook_event_name: 'PostToolUse', tool_name: 'AskUserQuestion', tool_input: OPTIONS(DEFAULT_OPTIONS), tool_response: { questions: [{ question: 'Install?' }], answers: { 'Install?': ACCEPT_LABEL } } });
  block();
  assert.match(await run(accept) ?? '', /could not be written \(.+\)/);
  rmSync(record, { recursive: true });
  assert.equal(await run(accept), null, 'the answer still stands');
  assert.equal(JSON.parse(readFileSync(record, 'utf8')).accepted, true);
  rmSync(record);
  block();
  assert.match(await run(`${accept} --revoke`) ?? '', /could not be removed \(.+\)/);
  assert.match(await run('llm-orchestrator tools install context7 --harness claude') ?? '', /acceptance on record/, 'still in force');
  rmSync(record, { recursive: true });
  assert.equal(await run(`${accept} --revoke`), null);
});

test('(vii) the doctor acceptance line keeps the newest-code exception', async () => {
  const { acceptanceLine } = await import('../lib/auto-install.mjs');
  assert.match(acceptanceLine({ accepted: true, at: 'x' }), /newest code[^.]*ask|ask[^.]*newest code/i);
});

test('(vii) every acceptance text keeps the newest-code exception: such a tool is asked about by name first', async () => {
  const usage = spawnSync(process.execPath, [TOOLS, '--help'], { encoding: 'utf8' });
  const usageText = `${usage.stdout}${usage.stderr}`.replace(/\s+/g, ' ');
  assert.match(usageText, /without asking again[^.]*except[^.]*newest code/i);
  const reference = readFileSync(join(root, 'docs', 'REFERENCE.md'), 'utf8').replace(/\s+/g, ' ');
  assert.match(reference, /installs with `--yes` without asking again, unless[^.]*newest code[^.]*ask/i);
});

test('t161/t162: the day\'s first backup is kept; a JSONC merge keeps the file mode (temp file and rename)', async (t) => {
  const s = sandbox(t);
  const { statSync, chmodSync } = await import('node:fs');
  const dir = join(s.home, '.config', 'opencode');
  mkdirSync(dir, { recursive: true });
  const file = join(dir, 'opencode.jsonc');
  writeFileSync(file, '{\n  // original\n  "theme": "x"\n}\n');
  chmodSync(file, 0o640);
  const options = { home: s.home, env: { XDG_CONFIG_HOME: join(s.home, '.config') }, now: new Date('2026-12-16T10:00:00Z') };
  const first = await applyConfigBlock({ path: '~/.config/opencode/opencode.json', block: { a: 1 } }, options);
  assert.equal(statSync(file).mode & 0o777, 0o640);
  const second = await applyConfigBlock({ path: '~/.config/opencode/opencode.json', block: { b: 2 } }, { ...options, now: new Date('2026-12-16T11:00:00Z') });
  assert.equal(first.backup, second.backup);
  assert.match(readFileSync(first.backup, 'utf8'), /"theme": "x"\n}/);
  assert.doesNotMatch(readFileSync(first.backup, 'utf8'), /"a"/, 'the original, not the first change');
});

test('t163/t164/t165: CRLF kept, a trailing comment stays with its member, a comment-only file has its own reason', async (t) => {
  const s = sandbox(t);
  const { insertIntoJsonc, parseJsonc } = await import('../lib/jsonc-edit.mjs');
  const crlf = insertIntoJsonc('{\r\n  "mcp": {\r\n    "a": 1 // keep\r\n  }\r\n}\r\n', { mcp: { b: 2 } }).text;
  assert.equal(crlf.replace(/\r\n/g, '').includes('\n'), false, 'no bare LF');
  assert.match(crlf, /"a": 1, \/\/ keep\r\n {4}"b": 2/);
  assert.deepEqual(parseJsonc(crlf), { mcp: { a: 1, b: 2 } });
  // t169: a block comment closed on an inline object's line stays on that line.
  const inline = insertIntoJsonc('{\r\n  // keep me\r\n  "mcp": { "a": 1 /* c */ },\r\n}\r\n', { mcp: { headroom: { x: 1 } } }).text;
  assert.match(inline, /"a": 1, \/\* c \*\/\r\n/);
  assert.match(inline, /\/\/ keep me/);
  assert.deepEqual(parseJsonc(inline), { mcp: { a: 1, headroom: { x: 1 } } });
  const withComma = insertIntoJsonc('{\n  "a": 1, // keep\n}\n', { b: 2 }).text;
  assert.match(withComma, /"a": 1, \/\/ keep\n {2}"b": 2/);
  const dir = join(s.home, '.config', 'kilo');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'kilo.jsonc'), '// nothing yet\n/* still nothing */\n');
  const result = await applyConfigBlock({ path: '~/.config/kilo/kilo.jsonc', block: { a: 1 } }, { home: s.home, env: { XDG_CONFIG_HOME: join(s.home, '.config') } });
  assert.equal(result.applied, false);
  assert.match(result.reason, /only comments/);
});

test('doctor shows whether the acceptance is stored; presence checks cover verification-before-completion and humanizer', async (t) => {
  const s = sandbox(t);
  const doctor = () => JSON.parse(spawnSync(process.execPath, [fileURLToPath(new URL('../bin/doctor.mjs', import.meta.url)), '--project', s.project, '--harness', 'claude', '--home', s.home], { encoding: 'utf8', env: s.env }).stdout).recommended;
  assert.equal(typeof doctor().auto_install.accepted, 'boolean', 'doctor reports the acceptance (of the real root, never written here)');
  const { checkRecommendedTools } = await import('../lib/first-run.mjs');
  const present = async (tool) => (await checkRecommendedTools(s.project, { home: s.home, env: { PATH: '' } })).find((item) => item.tool === tool).present;
  assert.equal(await present('humanizer'), false);
  assert.equal(await present('verification-before-completion'), false);
  mkdirSync(join(s.home, '.claude', 'skills', 'humanizer'), { recursive: true });
  mkdirSync(join(s.home, '.claude', 'skills', 'using-superpowers'), { recursive: true });
  assert.equal(await present('humanizer'), true);
  assert.equal(await present('verification-before-completion'), true, 'present with Superpowers');
});

test('MCP presence reads the config structure: a server name or its command, not any substring', async (t) => {
  const s = sandbox(t);
  const { checkMandatoryTools } = await import('../lib/first-run.mjs');
  const context7 = async () => (await checkMandatoryTools(s.project, { home: s.home, env: { PATH: '' }, platform: 'darwin' })).find((item) => item.tool === 'context7').present;
  writeFileSync(join(s.home, '.claude.json'), JSON.stringify({ notes: 'try context7 some day', mcpServers: {} }));
  assert.equal(await context7(), false, 'a mention outside mcpServers is not a server');
  writeFileSync(join(s.home, '.claude.json'), JSON.stringify({ mcpServers: { docs: { command: 'npx', args: ['-y', '@upstash/context7-mcp'] } } }));
  assert.equal(await context7(), true, 'found by its command line');
  writeFileSync(join(s.home, '.claude.json'), JSON.stringify({ projects: { '/p': { mcpServers: { context7: { type: 'http', url: 'https://mcp.context7.com/mcp' } } } } }));
  assert.equal(await context7(), true, 'a project-scoped entry');
});

test('the acceptance command and the per-harness routes are documented', () => {
  const reference = readFileSync(join(root, 'docs', 'REFERENCE.md'), 'utf8');
  const readme = readFileSync(join(root, 'README.md'), 'utf8');
  assert.match(reference, /tools accept-auto-install/);
  assert.match(readme, /tools accept-auto-install/);
  const { installRouteMatrix } = INSTALL_MATRIX;
  for (const row of installRouteMatrix()) assert.ok(reference.includes(row), `docs/REFERENCE.md lacks the row: ${row}`);
});

test('the session brief asks once (and about automatic installs) without acceptance, and installs without asking with it', async () => {
  const { missingToolsBrief } = await import('../lib/tool-install.mjs');
  const missing = [{ ...installPlanFor(findTool('context7'), 'codex'), level: 'mandatory', capability: 'docs.current' }];
  const ask = missingToolsBrief(missing, 'llm-orchestrator', 'codex');
  assert.match(ask, /ask once, through the question tool/);
  assert.match(ask, /tools accept-auto-install/);
  const go = missingToolsBrief(missing, 'llm-orchestrator', 'codex', { accepted: true });
  assert.match(go, /do not ask again/);
  assert.match(go, /tools install --all-missing --harness codex --yes/);
});
