// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// Group 10, the user's decision after the first review (rows R1..R5): on OpenCode and Kilo the package installs its
// fallback role `general` as the agent `generalist` (no built-in has that name), the gate accepts it like any role and
// treats it as the `general` role, and the harness's own `general` stays refused as in v1.12.21. Every test works in
// temporary projects and home directories only.
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstat, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';

import { denialFor, dispatchFollowupFor, dispatchNudgeFor, handleHook, roleKind, roleName, routingDenialFor } from '../lib/flow-gate.mjs';
import { requestPath } from '../lib/request-file.mjs';
import { skippableIds } from '../lib/tool-use.mjs';
import { agentFiles } from '../adapters/agents.mjs';

const REPO = join(import.meta.dirname, '..');
const CLI = join(REPO, 'bin', 'llm-orchestrator.mjs');
const PLUGIN_HARNESSES = ['opencode', 'kilo'];
const AGENTS = { claude: '.claude/agents', opencode: '.opencode/agent', kilo: '.kilo/agent', codex: '.agents/agents' };
const SIMPLE = 'Add a slugify(text) function to src/slug.mjs: lowercase the text and join the words with dashes. Add a test for it.';
/** A request the router reads MODERATE: a FEATURE run then owes the failing test before its implementer. */
const MODERATE = (() => {
  const parts = ['Implement the following interfaces.'];
  for (let index = 0; index < 2; index += 1) parts.push(`### Interface ${index}\n\`\`\`python\ndef handler_${index}(value, strict=False):\n    ...\n\`\`\`\nIt raises ValueError when the value is invalid.`);
  let text = parts.join('\n\n');
  while (Buffer.byteLength(text) < 3000) text += '\nThe behaviour is described in prose here, with the surrounding context of the product.';
  return text;
})();
const denied = (output) => (output?.hookSpecificOutput?.permissionDecision === 'deny' ? output.hookSpecificOutput.permissionDecisionReason : null);
const said = (output) => output?.hookSpecificOutput?.additionalContext ?? '';
const sha = (text) => createHash('sha256').update(text).digest('hex');
const exists = (path) => lstat(path).then(() => true, () => false);
const put = async (path, text) => { await mkdir(join(path, '..'), { recursive: true }); await writeFile(path, text); };

// ------------------------------------------------------------------ the gate rig

async function rig(t, { harness = null, request = SIMPLE } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'g10r-'));
  const home = await mkdtemp(join(tmpdir(), 'g10r-home-'));
  t.after(() => Promise.all([rm(root, { recursive: true, force: true }), rm(home, { recursive: true, force: true })]));
  await mkdir(join(root, '.git'));
  await mkdir(join(root, '.orchestrator-run'));
  let now = Date.now();
  let calls = 0;
  const env = { LLM_ORCHESTRATOR_SKIP_TOOLS: skippableIds().filter((id) => id !== 'review' && id !== 'delegation').join(','), LLM_ORCHESTRATOR_STATE: join(home, 'state') };
  const send = (hook_event_name, more = {}) => handleHook({
    payload: { hook_event_name, session_id: 's1', cwd: root, tool_use_id: `t${++calls}`, prompt_id: `p${++calls}`, ...(harness ? { harness } : {}), ...more },
    project: root, env, home, now: (now += 1000),
  });
  const tool = (tool_name, tool_input) => send('PreToolUse', { tool_name, tool_input });
  const shell = (command) => tool('Bash', { command });
  const file = requestPath(root, 's1');
  await send('UserPromptSubmit', { prompt: request });
  const cli = (args) => spawnSync(process.execPath, [CLI, ...args], {
    encoding: 'utf8', cwd: root,
    env: { PATH: process.env.PATH, HOME: home, LLM_ORCHESTRATOR_STATE: join(home, 'state'), LLM_ORCHESTRATOR_SESSION: 's1', LLM_ORCHESTRATOR_SKIP_TOOLS: env.LLM_ORCHESTRATOR_SKIP_TOOLS },
  });
  return {
    root, home, env, send, tool, shell, file, cli,
    // S3: a FEATURE reads MODERATE until its level is declared; `complexity` declares it at start.
    async open(type = 'FEATURE', shards = 1, complexity = null) {
      assert.equal(denied(await tool('Skill', { skill: 'orchestrate-core' })), null, 'the skill loads');
      assert.equal(denied(await shell(`llm-orchestrator run start --type ${type} --shards ${shards}${complexity ? ` --complexity ${complexity}` : ''}`)), null, 'the run opens');
    },
    /** A subagent start through the harness's own tool: OpenCode and Kilo `task`, Claude Code `Agent`. */
    start(name, prompt = `Read ${file} first, then build it.`) {
      return harness && PLUGIN_HARNESSES.includes(harness)
        ? tool('task', { subagent_type: name, description: 'build', prompt })
        : tool('Agent', { subagent_type: name, prompt });
    },
  };
}

// ------------------------------------------------------------------ R1: no detection of who defines `general`

test('R1: lib/flow-gate.mjs carries no detection of who defines `general`', async () => {
  const source = await readFile(join(REPO, 'lib', 'flow-gate.mjs'), 'utf8');
  for (const word of ['packageGeneralOnly', 'packageGeneral', 'AGENT_SUBDIRECTORIES', 'kilocodemodes', 'CONFIG_CONTENT']) {
    assert.equal(source.includes(word), false, `${word} is gone`);
  }
});

for (const harness of PLUGIN_HARNESSES) {
  test(`R1 must stay refused: ${harness} — \`general\` is refused as in v1.12.21, whatever agent file defines it`, async (t) => {
    const ownGeneral = agentFiles('x', 'claude').find(({ path }) => path === 'x/general.md').content;
    const table = [
      ['no agent file: the built-in', async () => {}],
      ['the v1.12.21 package render of general.md in the project', (r) => put(join(r.root, AGENTS[harness], 'general.md'), ownGeneral.replace(/^name: general$/m, 'name: general'))],
      ['the user\'s own general.md', (r) => put(join(r.root, AGENTS[harness], 'general.md'), '---\ndescription: mine\nmode: subagent\n---\nDo anything.\n')],
      ['the package generalist.md installed beside it', (r) => put(join(r.root, AGENTS[harness], 'generalist.md'), agentFiles('x', harness).find(({ path }) => path === 'x/generalist.md')?.content ?? 'missing')],
    ];
    for (const [label, setup] of table) {
      for (const name of ['general', 'General', 'general-purpose']) {
        const r = await rig(t, { harness });
        await setup(r);
        await r.open();
        await r.shell('llm-orchestrator dispatch --task-type FEATURE --phase implementation --role general --area none');
        assert.match(denied(await r.start(name)) ?? '', /not a generic agent/, `${label}, \`${name}\`: refused`);
      }
    }
  });
}

test('R1 must stay refused: Claude Code and Codex generic agents are unchanged', async (t) => {
  const claude = await rig(t);
  await claude.open();
  assert.match(denied(await claude.start('general-purpose')) ?? '', /not a generic agent/);
  assert.match(denied(await claude.tool('Agent', { prompt: 'build it' })) ?? '', /not a generic agent/);
  // Claude Code still offers its own `general` role, by the plugin name.
  assert.match(denied(await claude.start('general-purpose')) ?? '', /when no specialist fits, `llm-orchestrator:general`/);
  assert.equal(roleName('general', 'claude'), 'llm-orchestrator:general');
  assert.equal(roleName('general', 'codex'), 'general');
});

// ------------------------------------------------------------------ R3: the gate treats `generalist` as the `general` role

for (const harness of PLUGIN_HARNESSES) {
  test(`R3: ${harness} — \`generalist\` starts after a \`dispatch --role general\`, and is no generic agent`, async (t) => {
    const r = await rig(t, { harness, request: 'Find where the parser is defined and summarise it.' });
    await r.open('INVESTIGATION', 1);
    await r.shell('llm-orchestrator dispatch --task-type INVESTIGATION --phase evidence_collection --role general --area none');
    assert.equal(denied(await r.start('generalist', 'Find the parser.')), null);
    assert.equal(roleKind('generalist'), 'role');
    assert.equal(roleName('general', harness), 'generalist');
  });

  test(`R3: ${harness} — a \`generalist\` start is a writer: in a FEATURE run it waits for the failing test, as \`backend-fixer\` does`, async (t) => {
    for (const name of ['generalist', 'backend-fixer']) {
      const r = await rig(t, { harness, request: MODERATE });
      await r.open();
      await r.shell(`llm-orchestrator dispatch --task-type FEATURE --phase implementation --role ${name === 'generalist' ? 'general' : name} --area none`);
      const refused = denied(await r.start(name)) ?? '';
      assert.match(refused, /test-engineer/, `${name}: held for the failing test`);
      assert.doesNotMatch(refused, /not a generic agent/, name);
    }
  });

  test(`R3: ${harness} — a \`generalist\` start is matched to the \`dispatch --role general\` record (brief) and closed by an APPROVE`, async (t) => {
    const r = await rig(t, { harness });
    await r.open('FEATURE', 1, 'SIMPLE');
    assert.equal(r.cli(['run', 'start', '--type', 'FEATURE', '--shards', '1', '--project', r.root]).status, 0);
    const brief = join(r.root, 'brief.md');
    await writeFile(brief, 'BRIEF-FIRST-LINE build the slug helper\nmore\n');
    const routed = r.cli(['dispatch', '--task-type', 'FEATURE', '--phase', 'tdd', '--role', 'general', '--area', 'none', '--harness', harness, '--project', r.root, '--brief-file', brief]);
    assert.equal(routed.status, 0, routed.stderr);
    assert.match(routed.stdout, /role generalist/, routed.stdout);
    const decisions = await readFile(join(r.root, '.orchestrator-run', 'decisions.jsonl'), 'utf8');
    assert.match(decisions, /"role":"general"/, 'the record keeps the role id');
    await r.shell('llm-orchestrator dispatch --task-type FEATURE --phase tdd --role general --area none');
    assert.match(denied(await r.start('generalist', `Read ${r.file}. Build it.`)) ?? '', /given a brief/, 'the brief of the `general` dispatch holds the `generalist` start');
    // An APPROVE closes the run to implementers: `generalist` is one.
    const { currentRun } = await import('../lib/decisions.mjs');
    await writeFile(join(r.root, '.orchestrator-run', 'decisions.jsonl'), `${decisions}${JSON.stringify({ kind: 'verdict', verdict: 'APPROVE', run: await currentRun(r.root), at: Date.now() })}\n`);
    await r.shell('llm-orchestrator dispatch --task-type FEATURE --phase implementation --role general --area none');
    assert.match(denied(await r.start('generalist', `Read ${r.file}. BRIEF-FIRST-LINE build the slug helper`)) ?? '', /recorded an APPROVE/);
  });

  test(`R3: ${harness} — the generic-agent refusal names \`generalist\`, which then starts`, async (t) => {
    const r = await rig(t, { harness, request: 'Find where the parser is defined and summarise it.' });
    await r.open('INVESTIGATION', 1);
    const refused = denied(await r.start('general')) ?? '';
    assert.match(refused, /when no specialist fits, `generalist`/, refused);
    assert.match(refused, /subagent_type: "<role>"/);
    await r.shell('llm-orchestrator dispatch --task-type INVESTIGATION --phase evidence_collection --role general --area none');
    assert.equal(denied(await r.start('generalist', 'Find the parser.')), null);
  });
}

test('R3: `dispatch` prints `generalist` on OpenCode and Kilo, `general` elsewhere, and accepts `--role generalist`', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'g10r-cli-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const run = (...args) => spawnSync(process.execPath, [CLI, 'dispatch', '--task-type', 'INVESTIGATION', '--phase', 'evidence_collection', '--area', 'none', '--dry-run', '--project', home, ...args],
    { encoding: 'utf8', cwd: home, env: { PATH: process.env.PATH, HOME: home, LLM_ORCHESTRATOR_STATE: join(home, 'state') } });
  for (const harness of PLUGIN_HARNESSES) {
    for (const role of ['general', 'generalist', 'llm-orchestrator:general']) {
      const out = run('--role', role, '--harness', harness);
      assert.equal(out.status, 0, out.stderr);
      assert.match(out.stdout, /, role generalist[,\n]/, `${harness} ${role}: ${out.stdout.split('\n')[0]}`);
    }
    const json = JSON.parse(run('--role', 'general', '--harness', harness, '--json').stdout);
    assert.equal(json.dispatch.role, 'generalist');
  }
  assert.match(run('--role', 'general', '--harness', 'codex').stdout, /, role general[,\n]/);
  assert.match(run('--role', 'llm-orchestrator:general', '--harness', 'claude').stdout, /role (llm-orchestrator:)?general[,\n]/);
});

// ------------------------------------------------------------------ R2 / R4: install, upgrade, uninstall

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'g10r-install-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const [project, home] = ['project', 'home'].map((name) => join(root, name));
  await Promise.all([mkdir(project), mkdir(home)]);
  const call = (args) => spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', cwd: root, env: { PATH: process.env.PATH, HOME: home } });
  const install = (harness, extra = []) => {
    const result = call(['install', '--project', project, '--harness', harness, ...extra, '--apply']);
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  };
  return { root, project, home, call, install };
}

/** A rendered agent file without its front matter: the charter and the permissions. */
const body = (text) => text.replace(/^---\n[\s\S]*?\n---\n/, '');

for (const harness of PLUGIN_HARNESSES) {
  test(`R2: ${harness} — a default install writes the fallback role as \`generalist\`, with the charter and permissions of \`general\``, async (t) => {
    const fx = await fixture(t);
    const report = fx.install(harness);
    const directory = join(fx.project, AGENTS[harness]);
    const files = await readdir(directory);
    assert.ok(files.includes('generalist.md'), files.join(', '));
    assert.equal(files.includes('general.md'), false, 'no file replaces the built-in general');
    assert.equal(files.includes('explore.md'), false, 'explore keeps its behaviour: not written by default');
    assert.ok(report.skipped.some((entry) => entry.target === `${AGENTS[harness]}/explore.md` && /built-in/.test(entry.reason)));
    assert.equal(report.skipped.some((entry) => /general\.md$/.test(entry.target)), false, JSON.stringify(report.skipped));
    const written = await readFile(join(directory, 'generalist.md'), 'utf8');
    assert.match(written, /^---\nname: generalist\n/);
    assert.match(written, /\nmode: subagent\n/);
    assert.doesNotMatch(written, /edit: deny/, 'RW like general');
    const general = agentFiles('x', 'claude').find(({ path }) => path === 'x/general.md').content;
    assert.equal(body(written).replace(/^# generalist$/m, '# general'), body(general), 'the same charter and permissions');
  });
}

test('R2 must stay unchanged: Claude Code and Codex render and install `general.md`, and no `generalist`', async (t) => {
  for (const harness of ['claude', 'codex']) {
    const fx = await fixture(t);
    fx.install(harness, ['--with-agents']);
    const files = await readdir(join(fx.project, AGENTS[harness]));
    assert.ok(files.includes('general.md'), `${harness}: ${files.join(', ')}`);
    assert.equal(files.includes('generalist.md'), false, harness);
    assert.match(await readFile(join(fx.project, AGENTS[harness], 'general.md'), 'utf8'), /^---\nname: general\n/);
  }
  assert.equal(await readFile(join(REPO, 'agents', 'general.md'), 'utf8'), agentFiles('agents', 'claude').find(({ path }) => path === 'agents/general.md').content, 'the plugin copy');
  assert.equal(agentFiles('x', 'claude').some(({ path }) => path === 'x/generalist.md'), false);
});

/** Records `general.md` with `content` as written by an earlier install, as that release's manifest did. */
async function ownedByEarlierInstall(fx, report, harness, content) {
  const path = `${AGENTS[harness]}/general.md`;
  await put(join(fx.project, path), content);
  const manifest = JSON.parse(await readFile(report.manifestPath, 'utf8'));
  manifest.files.push({ scope: 'project', path, hash: sha(content), kind: 'agent-file' });
  await writeFile(report.manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
}

for (const harness of PLUGIN_HARNESSES) {
  test(`R4: ${harness} — an upgrade removes the package-written \`general.md\` when unchanged; uninstall removes \`generalist.md\``, async (t) => {
    const fx = await fixture(t);
    const first = fx.install(harness);
    const old = agentFiles('x', 'claude').find(({ path }) => path === 'x/general.md').content.replace(/^name: general$/m, 'name: general\nmode: subagent');
    await ownedByEarlierInstall(fx, first, harness, old);
    const upgrade = fx.install(harness);
    assert.equal(await exists(join(fx.project, AGENTS[harness], 'general.md')), false, 'removed');
    assert.ok(upgrade.changes.some((change) => change.path === `${AGENTS[harness]}/general.md` && change.action === 'remove'), JSON.stringify(upgrade.changes));
    const manifest = JSON.parse(await readFile(upgrade.manifestPath, 'utf8'));
    assert.equal(manifest.files.some((file) => file.path.endsWith('/general.md')), false, 'no longer owned');
    assert.ok(manifest.files.some((file) => file.path === `${AGENTS[harness]}/generalist.md`));
    assert.equal(fx.call(['uninstall', '--project', fx.project, '--harness', harness, '--apply']).status, 0);
    assert.equal(await exists(join(fx.project, AGENTS[harness], 'generalist.md')), false, 'uninstall removes generalist.md');
  });

  test(`R4 must stay kept: ${harness} — a modified package \`general.md\` or the user's own is kept and named in the install report`, async (t) => {
    for (const [label, prepare] of [
      ['modified after the earlier install', async (fx, report) => { await ownedByEarlierInstall(fx, report, harness, 'package text\n'); await writeFile(join(fx.project, AGENTS[harness], 'general.md'), 'package text, edited\n'); }],
      ['the user\'s own file', async (fx) => put(join(fx.project, AGENTS[harness], 'general.md'), '---\ndescription: mine\n---\nMine.\n')],
    ]) {
      const fx = await fixture(t);
      const first = fx.install(harness);
      await prepare(fx, first);
      const before = await readFile(join(fx.project, AGENTS[harness], 'general.md'), 'utf8');
      const again = fx.install(harness);
      assert.equal(await readFile(join(fx.project, AGENTS[harness], 'general.md'), 'utf8'), before, `${label}: kept as it was`);
      assert.ok(again.skipped.some((entry) => entry.target === `${AGENTS[harness]}/general.md` && /kept/.test(entry.reason) && /generalist/.test(entry.reason)), `${label}: ${JSON.stringify(again.skipped)}`);
      assert.equal(fx.call(['uninstall', '--project', fx.project, '--harness', harness, '--apply']).status, 0);
      assert.equal(await readFile(join(fx.project, AGENTS[harness], 'general.md'), 'utf8'), before, `${label}: uninstall keeps it too`);
    }
  });
}

// ------------------------------------------------------------------ the invariant

/** Every file under `dir`, as [relative path, text]. */
async function walk(dir) {
  const out = [];
  for (const entry of await readdir(dir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const path = join(entry.parentPath ?? entry.path, entry.name);
    out.push([relative(dir, path), await readFile(path, 'utf8')]);
  }
  return out;
}

// What tells a model to start a subagent named `general`: the name as code, quoted, as the agent file's name, or as an
// item of a role list.
const NAMES_GENERAL = [/`general`/, /"general"/, /^name: general$/m, /[(,]\s*general\s*[,)]/, /\brole general\b(?!-)/];
// The subagent names a text tells the model to start: code spans and quoted names that are agent names.
const startNames = (text, known) => [...text.matchAll(/[`"]([a-z][a-z0-9-]*)[`"]/g)].map((match) => match[1]).filter((name) => known.has(name));

for (const harness of PLUGIN_HARNESSES) {
  test(`R3 invariant: ${harness} — no rendered file, gate or dispatch message names \`general\` to start, and every name they give starts`, async (t) => {
    const fx = await fixture(t);
    fx.install(harness, ['--with-agents']);
    const rendered = await walk(fx.project);
    const agentNames = new Set((await readdir(join(fx.project, AGENTS[harness]))).map((file) => file.slice(0, -3)));
    assert.ok(agentNames.has('generalist') && !agentNames.has('general'), [...agentNames].join(', '));
    const known = new Set([...agentNames, 'general', 'explore']);

    const types = ['FEATURE', 'BUG_FIX', 'REFACTOR', 'INVESTIGATION', 'RESEARCH', 'INCIDENT', 'OPS', 'DEPLOY', 'CONFIG', 'REVIEW'];
    const messages = [
      ['generic_role refusal', denialFor('llm-orchestrator', 'generic_role', { harness })],
      ['routing refusal', routingDenialFor('llm-orchestrator')],
      ...types.flatMap((type) => [
        [`dispatch reminder ${type}`, dispatchNudgeFor('llm-orchestrator', 2, type, false, harness)],
        [`dispatch follow-up ${type}`, dispatchFollowupFor('llm-orchestrator', 2, type, harness)],
      ]),
    ];
    // Through the hook too: the refusal of the harness's own `general`, and the reminders of a run with undispatched shards.
    for (const type of ['OPS', 'RESEARCH']) {
      const r = await rig(t, { harness, request: type === 'OPS' ? 'Restart the server and rotate the logs.' : 'Research which parser library fits.' });
      assert.equal(denied(await r.tool('Skill', { skill: 'orchestrate-core' })), null);
      const opened = await r.shell(type === 'OPS' ? 'llm-orchestrator run start --type OPS --shards 3 --pre "service up" --rollback "restart old"' : `llm-orchestrator run start --type ${type} --shards 3`);
      assert.equal(denied(opened), null);
      messages.push([`hook refusal ${type}`, denied(await r.start('general')) ?? '']);
      for (let index = 0; index < 12; index += 1) messages.push([`hook reminder ${type} ${index}`, said(await r.tool('Read', { file_path: join(r.root, `src/f${index}.mjs`) }))]);
    }
    for (const role of ['general', 'generalist']) {
      const out = spawnSync(process.execPath, [CLI, 'dispatch', '--task-type', 'OPS', '--phase', 'change', '--role', role, '--area', 'none', '--dry-run', '--harness', harness, '--project', fx.project],
        { encoding: 'utf8', cwd: fx.project, env: { PATH: process.env.PATH, HOME: fx.home, LLM_ORCHESTRATOR_STATE: join(fx.home, 'state') } });
      assert.equal(out.status, 0, out.stderr);
      messages.push([`dispatch --role ${role}`, out.stdout]);
    }
    assert.ok(messages.some(([, text]) => /generalist/.test(text)), 'some message names generalist');

    const offered = new Set();
    for (const [label, text] of [...rendered, ...messages]) {
      for (const pattern of NAMES_GENERAL) assert.doesNotMatch(text, pattern, `${label} names \`general\` to start`);
      for (const name of startNames(text, known)) offered.add(name);
    }
    for (const name of offered) {
      const r = await rig(t, { harness, request: 'Find where the parser is defined and summarise it.' });
      await r.open('INVESTIGATION', 1);
      assert.doesNotMatch(denied(await r.start(name, 'Find the parser.')) ?? '', /not a generic agent/, `${name} is offered and must start`);
    }
    assert.ok(offered.has('generalist'), [...offered].join(', '));
  });
}

// ------------------------------------------------------------------ R5: the reference

test('R5: docs/REFERENCE.md does not say the gate refuses `general` either way, and names `generalist` on OpenCode and Kilo', async () => {
  const reference = await readFile(join(REPO, 'docs', 'REFERENCE.md'), 'utf8');
  assert.doesNotMatch(reference, /refuses the built-in `general` in a typed run either way/);
  assert.doesNotMatch(reference, /unless the one `general` definition/);
  assert.doesNotMatch(reference, /except `general` and `explore`/);
  assert.match(reference, /`generalist`/);
});
