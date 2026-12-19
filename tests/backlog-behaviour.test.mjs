// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// The backlog's behaviour fixes, one block per item, each driven through the public hook entry (`handleHook`) or the real CLI
// in a temporary project. The invariant they share: the gate judges a command by everything it runs and credits only what it
// observed.
//  1. A question's e2e words count only in its question text (per harness shape), and `e2e` inside a path is no e2e word.
//  2. `impact map` split by a newline in the question still names the impact map.
//  3. The DEPLOY refusal for a hidden test status names every way the status is lost (pipe, `||`, `;`, `&`, `!`, `if`/`while`).
//  4. A closing question does not get the question nudge once the question tool was used in this prompt.
//  5. A refused `run close` says nothing on the line ran; `todo done|drop|handoff` before the close on the line is credited.
//  6. The impact/e2e environment waiver is snapshotted at the session's first hook event too.
//  7. A shell read of a skill names the real skill folder; a whitespace-only SKILL.md is no read.
//  8. A Codex child that starts with no agent type takes the type of the spawn_agent call it matches.
//  9. `prisma db push|db execute|migrate deploy|migrate reset` (npx/pnpm too) change state.
// 10. `echo "$(python3 …)" | ssh host` runs a script and changes a server.
// 11. `curl -o /dev/null` reads; `curl -o <file>` does not.
// 12. SubagentStop: hooked, recorded per shard, large shards noted, the close nudge waits for running subagents.
// 13. A file changed unseen after the reviewer's end takes the review back at `run close`.
// 14. Main-thread inline code that removes, renames or copies a project file is a change (os.system stays a script run).
// 15. Another session's follow-ups name --other-session; `todo assess` needs it too; unknown routing input is blocked routing.
// 16. The reference documents the work-item rules, routing, keys, dispatch order and installer links.
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { handleHook, normalizePayload, shellReadSkill } from '../lib/flow-gate.mjs';
import { skippableIds } from '../lib/tool-use.mjs';
import { dodBench, refusal } from './fixtures/dod-bench.mjs';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const CLI_FILE = join(ROOT, 'bin', 'llm-orchestrator.mjs');
const CLI = 'node "/rt/bin/llm-orchestrator.mjs"';
const SKIP_ENV = 'LLM_ORCHESTRATOR_SKIP_TOOLS';
const GIT_ENV = { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@invalid' };
const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('LLM_ORCHESTRATOR_') && !name.startsWith('GIT_') && !name.startsWith('CLAUDE')));

const decision = (answer) => answer?.hookSpecificOutput?.permissionDecision ?? null;
const reasonOf = (answer) => answer?.hookSpecificOutput?.permissionDecisionReason ?? '';
function allowed(answer, what) {
  assert.notEqual(decision(answer), 'deny', `${what} must be allowed, but was refused: ${reasonOf(answer)}`);
  return answer;
}

async function put(root, relative, content) {
  await mkdir(dirname(join(root, relative)), { recursive: true });
  await writeFile(join(root, relative), content);
}

function git(cwd, ...args) {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8', env: { ...cleanEnv(), ...GIT_ENV } });
  assert.equal(result.status, 0, `setup: git ${args.join(' ')}: ${result.stderr}`);
}

/**
 * One session in a temporary project. `type`: the typed run opened (null: none); `light`: a light run of that type instead;
 * `repo`: a real git repository with two committed files; `ops`: an OPS run with its --pre and --rollback.
 */
async function session(t, { type = null, light = false, repo = false, ops = false, harness = null, request = 'rename the helper files in src and update every import' } = {}) {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'backlog-behaviour-')));
  t.after(() => rm(base, { recursive: true, force: true }));
  const project = join(base, 'project');
  const home = join(base, 'home');
  const state = join(base, 'state');
  for (const directory of [project, home, state]) await mkdir(directory, { recursive: true });
  if (repo) {
    await put(project, 'src/a.mjs', 'export const a = 1;\n');
    await put(project, 'README.md', '# fixture\n');
    git(project, 'init', '-q', '-b', 'main');
    git(project, 'add', '-A');
    git(project, 'commit', '-q', '-m', 'initial');
  } else {
    await mkdir(join(project, '.git'), { recursive: true });
  }
  const skips = skippableIds().filter((id) => !['review', 'delegation'].includes(id)).join(',');
  const env = { LLM_ORCHESTRATOR_STATE: state, [SKIP_ENV]: skips, ...GIT_ENV, PATH: process.env.PATH };
  let now = Date.now();
  let calls = 0;
  // Codex is told apart by its turn id; the OpenCode and Kilo plugin names its harness on every payload.
  const turn = harness === 'codex' ? { turn_id: 'turn-1' } : ['opencode', 'kilo'].includes(harness) ? { harness } : {};
  const send = (hook_event_name, extra = {}) => handleHook({
    payload: { hook_event_name, session_id: 's1', cwd: project, ...turn, ...extra },
    project, env, home, cli: CLI, now: (now = Math.max(Date.now(), now + 1000)), readDeadline: 60_000,
  });
  const pre = (tool_name, tool_input, extra = {}) => send('PreToolUse', { tool_name, tool_input, tool_use_id: `u${++calls}`, ...extra });
  const bash = (command, extra) => pre('Bash', { command }, extra);
  /** A shell call that ran and exited 0: its Pre, then its Post. */
  const ran = async (command, extra = {}) => {
    const id = `b${++calls}`;
    const answer = await send('PreToolUse', { tool_name: 'Bash', tool_input: { command }, tool_use_id: id, ...extra });
    if (decision(answer) !== 'deny') await send('PostToolUse', { tool_name: 'Bash', tool_input: { command }, tool_response: { stdout: '', stderr: '', interrupted: false }, tool_use_id: id, ...extra });
    return answer;
  };
  const saved = async () => JSON.parse(await readFile(join(project, '.orchestrator-run', 'sessions', 's1.json'), 'utf8'));
  const history = async () => (await readFile(join(project, '.orchestrator-run', 'history.jsonl'), 'utf8').catch(() => '')).trim().split('\n').filter(Boolean).map((line) => JSON.parse(line));
  // No prompt (`request: null`): no request file is owed, so a start needs no pointer to it in its prompt.
  if (request) await send('UserPromptSubmit', { prompt: request });
  if (ops) {
    allowed(await pre('Skill', { skill: 'orchestrate-core' }), 'loading the skill');
    allowed(await bash('llm-orchestrator run start --type OPS --shards 1 --pre "nginx running, health 200" --rollback "restore the config and reload"'), 'the OPS start');
  } else if (type && light) {
    allowed(await bash(`llm-orchestrator run start --light --type ${type}`), 'the light start');
  } else if (type) {
    allowed(await pre('Skill', { skill: 'orchestrate-core' }), 'loading the skill');
    allowed(await bash(`llm-orchestrator run start --type ${type} --shards 1`), 'run start');
  }
  /** Moves the session's clock forward (the next event is at least `ms` later). */
  const advance = (ms) => { now += ms; };
  return { base, project, home, state, env, send, pre, bash, ran, saved, history, advance, close: () => bash('llm-orchestrator run close') };
}

// ------------------------------------------------------------------ 1 and 2: the words a question names
/** A reviewed FEATURE run whose close is held for the impact map. */
async function impactHold(t) {
  const b = await dodBench(t);
  await b.open('FEATURE');
  await b.change('src/report.mjs');
  await b.review();
  assert.match(await b.close() ?? '', /impact/i, 'setup: the close is held for the impact map');
  return b;
}

/** The user answers one question through the Claude Code question tool, its options as given. */
async function askClaude(b, question, options) {
  const asked = { questions: [{ question, header: 'Decide', options, multiSelect: false }] };
  await b.tool('AskUserQuestion', asked, { tool_use_id: 'ask-1' });
  await b.send('PostToolUse', { tool_name: 'AskUserQuestion', tool_input: asked, tool_response: { ...asked, answers: { [question]: options[0].label } }, tool_use_id: 'ask-1' });
}

const skipE2e = ['tools', 'skip', 'e2e', '--reason', 'the user said so'];
const skipImpact = ['tools', 'skip', 'impact', '--reason', 'the user said so'];

test('1: e2e in an option label or description does not name the end-to-end check', async (t) => {
  const b = await impactHold(t);
  await askClaude(b, 'Which colour should the download button be?', [
    { label: 'Blue (the e2e suite covers it)', description: 'see tests/e2e/colour.spec.ts' },
    { label: 'Green', description: 'end-to-end unchanged' },
  ]);
  assert.deepEqual((await b.session()).run.answered_about ?? [], [], 'the question named no check of the definition of done');
  assert.notEqual(refusal((await b.command(skipE2e)).hook), null, 'the e2e skip is refused');
});

test('1: `e2e` inside a path in the question text does not name the end-to-end check', async (t) => {
  const b = await impactHold(t);
  await askClaude(b, 'Should I also update tests/e2e/login.spec.ts and src/e2e-helpers.mjs?', [{ label: 'Yes', description: 'yes' }, { label: 'No', description: 'no' }]);
  assert.deepEqual((await b.session()).run.answered_about ?? [], []);
  assert.notEqual(refusal((await b.command(skipE2e)).hook), null);
});

test('1: a question that names e2e or end-to-end in its own text still counts (Claude Code and Codex shapes)', async (t) => {
  const b = await impactHold(t);
  await askClaude(b, 'Skip the e2e sandbox test for this run?', [{ label: 'Yes', description: 'skip it' }, { label: 'No', description: 'run it' }]);
  assert.deepEqual((await b.session()).run.answered_about, ['e2e']);

  const c = await impactHold(t);
  const asked = { questions: [{ id: 'q1', header: 'End-to-end', question: 'Skip the end-to-end test?', options: [{ label: 'Yes', description: 'skip' }] }] };
  await c.tool('request_user_input', asked, { tool_use_id: 'cx-1', turn_id: 't1' });
  await c.send('PostToolUse', { tool_name: 'request_user_input', tool_input: asked, tool_response: JSON.stringify({ answers: { q1: { answers: ['Yes'] } } }), tool_use_id: 'cx-1', turn_id: 't1' });
  assert.deepEqual((await c.session()).run.answered_about, ['e2e'], 'the Codex question text names it');

  const d = await impactHold(t);
  const codexOptions = { questions: [{ id: 'q1', header: 'Colour', question: 'Which colour?', options: [{ label: 'Blue', description: 'the e2e suite covers it' }] }] };
  await d.tool('request_user_input', codexOptions, { tool_use_id: 'cx-2', turn_id: 't1' });
  await d.send('PostToolUse', { tool_name: 'request_user_input', tool_input: codexOptions, tool_response: JSON.stringify({ answers: { q1: { answers: ['Blue'] } } }), tool_use_id: 'cx-2', turn_id: 't1' });
  assert.deepEqual((await d.session()).run.answered_about ?? [], [], 'a Codex option naming e2e names nothing');
});

test('2: `impact map` split by a newline in the question text names the impact map', async (t) => {
  const b = await impactHold(t);
  await askClaude(b, 'Waive the impact\nmap for this run?', [{ label: 'Yes', description: 'waive it' }, { label: 'No', description: 'keep it' }]);
  assert.deepEqual((await b.session()).run.answered_about, ['impact']);
  assert.equal(refusal((await b.command(skipImpact)).hook), null, 'the impact skip is accepted');
});

// ------------------------------------------------------------------ 3: every way a test status is lost is named
test('3: the DEPLOY refusal for a hidden test status names pipe, ||, ;, &, ! and if/while', async (t) => {
  const s = await session(t, { type: 'DEPLOY' });
  await s.ran('npm test | grep x');
  const answer = await s.bash('git push origin main');
  assert.equal(decision(answer), 'deny');
  const reason = reasonOf(answer);
  for (const word of ['pipe', '`||`', '`;`', '`&`', '`!`', '`if`', '`while`']) assert.ok(reason.includes(word), `the refusal names ${word}: ${reason}`);
  for (const line of ['npm test &', '! npm test', 'if npm test; then echo ok; fi', 'while npm test; do break; done']) {
    const other = await session(t, { type: 'DEPLOY' });
    await other.ran(line);
    assert.equal(decision(await other.bash('git push origin main')), 'deny', `${line} releases nothing`);
  }
});

// ------------------------------------------------------------------ 4: the question nudge after the question tool
test('4: a closing question gets no question nudge once the question tool was used in this prompt', async (t) => {
  const s = await session(t, { type: 'FEATURE' });
  await s.send('SubagentStart', { agent_id: 'w1', agent_type: 'llm-orchestrator:backend-fixer' });
  const asked = { questions: [{ question: 'Which colour?', header: 'Colour', options: [{ label: 'Blue', description: 'b' }, { label: 'Red', description: 'r' }], multiSelect: false }] };
  await s.pre('AskUserQuestion', asked);
  const stop = await s.send('Stop', { last_assistant_message: 'El bucle de reintentos no tiene límite. ¿Quieres que lo arregle?' });
  assert.notEqual(stop?.decision, 'block', `no nudge after the question tool: ${stop?.reason}`);

  const control = await session(t, { type: 'FEATURE' });
  await control.send('SubagentStart', { agent_id: 'w1', agent_type: 'llm-orchestrator:backend-fixer' });
  const nudged = await control.send('Stop', { last_assistant_message: 'El bucle de reintentos no tiene límite. ¿Quieres que lo arregle?' });
  assert.equal(nudged?.decision, 'block', 'without the question tool the nudge still fires');
});

// ------------------------------------------------------------------ 5: a refused close on a chained line
async function investigationWithItem(t) {
  const b = await dodBench(t);
  await b.open('INVESTIGATION', { shards: 1 });
  const added = b.todo('add', '--kind', 'finding', '--source', 'discovery', '--title', 'the cache never expires');
  const id = /added (t\d+)/.exec(added.stdout)?.[1];
  assert.ok(id, added.stdout);
  return { b, id };
}

test('5: a refused `run close` on a chained line says that nothing on the line ran', async (t) => {
  const { b } = await investigationWithItem(t);
  const reason = refusal(await b.shell('npm run build && llm-orchestrator run close'));
  assert.ok(reason, 'the close is held by the open item');
  assert.match(reason, /nothing on this (command )?line ran/i);
  const alone = refusal(await b.shell('llm-orchestrator run close'));
  assert.doesNotMatch(alone, /nothing on this (command )?line ran/i, 'a bare close does not say it');
});

test('5: `todo done|drop|handoff` before `run close` on the same line settles the item for that close', async (t) => {
  for (const verb of [['done', '--evidence', 'checked the TTL'], ['drop', '--reason', 'not needed'], ['handoff', '--owner', 'user', '--reason', 'the user must approve the cache TTL change']]) {
    const { b, id } = await investigationWithItem(t);
    const line = `llm-orchestrator todo ${verb[0]} ${id} ${verb[1]} "${verb[2]}" && llm-orchestrator run close`;
    assert.equal(refusal(await b.shell(line)), null, `${verb[0]}: ${line}`);
  }
  const { b, id } = await investigationWithItem(t);
  b.todo('add', '--kind', 'finding', '--source', 'discovery', '--title', 'a second item');
  const partial = refusal(await b.shell(`llm-orchestrator todo done ${id} --evidence x && llm-orchestrator run close`));
  assert.ok(partial && /a second item/.test(partial) && !partial.includes('the cache never expires'), `only the unsettled item holds: ${partial}`);
  const after = refusal(await b.shell(`llm-orchestrator run close; llm-orchestrator todo done ${id} --evidence x`));
  assert.ok(after, 'a settle after the close on the line does not count');
});

// ------------------------------------------------------------------ 6: the environment waiver at the first event
test('6: the impact/e2e waiver the hook environment held at the session\'s first event is kept for the run', async (t) => {
  const b = await dodBench(t);
  b.hookEnv({ [SKIP_ENV]: 'impact,e2e' });
  await b.prompt('add a CSV export of the monthly usage report to the admin page with a download button');
  b.hookEnv({ [SKIP_ENV]: undefined });
  await b.open('FEATURE', { shards: 1 });
  assert.deepEqual((await b.session()).run.dod_env_waiver, { ids: ['impact', 'e2e'], source: 'environment' });
});

// ------------------------------------------------------------------ 7: a shell read of a skill
test('7: a shell read through a linked skill folder names the real skill; a whitespace-only SKILL.md is no read', async (t) => {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'skill-read-')));
  t.after(() => rm(base, { recursive: true, force: true }));
  const skills = join(base, 'project', '.agents', 'skills');
  await put(skills, 'systematic-debugging-real/SKILL.md', '# the real skill\n');
  await symlink(join(skills, 'systematic-debugging-real'), join(skills, 'alias'));
  await put(skills, 'blank/SKILL.md', '  \n\t\n');
  const options = { root: join(base, 'project'), home: join(base, 'home'), env: {} };
  assert.equal(shellReadSkill(`cat ${join(skills, 'alias', 'SKILL.md')}`, options), 'systematic-debugging-real');
  assert.equal(shellReadSkill(`cat ${join(skills, 'blank', 'SKILL.md')}`, options), null);
  assert.equal(shellReadSkill(`cat ${join(skills, 'systematic-debugging-real', 'SKILL.md')}`, options), 'systematic-debugging-real');
});

// ------------------------------------------------------------------ 8: a Codex child with no agent type
test('8: a Codex SubagentStart with no agent type takes the type of the spawn_agent call it matches', async (t) => {
  const s = await session(t, { type: 'FEATURE', harness: 'codex', request: null });
  allowed(await s.bash('llm-orchestrator dispatch --task-type FEATURE --area none --phase tdd --role test-engineer'), 'dispatch tdd');
  allowed(await s.pre('spawn_agent', { message: 'x', agent_type: 'test-engineer' }), 'spawn tdd');
  await s.send('SubagentStart', { agent_id: 'tdd-1' });
  allowed(await s.bash('llm-orchestrator dispatch --task-type FEATURE --area none --phase implementation --role backend-fixer'), 'dispatch implementation');
  allowed(await s.pre('spawn_agent', { message: 'x', agent_type: 'backend-fixer' }), 'spawn implementer');
  await s.send('SubagentStart', { agent_id: 'impl-1' });
  const run = (await s.saved()).run;
  const roles = Object.values(run.implementer_agents ?? {}).map((entry) => entry.role);
  assert.ok(roles.includes('backend-fixer'), `the implementer is known by its type: ${JSON.stringify(run.implementer_agents)}`);
});

// ------------------------------------------------------------------ 9, 10, 11: what a command does
const facts = (command) => normalizePayload({ hook_event_name: 'PreToolUse', session_id: 's', cwd: '/tmp/x', tool_name: 'Bash', tool_input: { command }, tool_use_id: 'u1' }, { root: '/tmp/x', home: '/tmp/h', env: {} });

test('9: prisma db push, db execute, migrate deploy and migrate reset change state, also through npx and pnpm; generate does not', async (t) => {
  for (const command of ['prisma db push', 'npx prisma migrate deploy', 'npx --yes prisma db push', 'pnpm prisma migrate reset --force',
    'pnpm exec prisma db execute --file x.sql', 'pnpm dlx prisma migrate deploy', 'bunx prisma db push', 'yarn prisma migrate deploy']) {
    assert.equal(facts(command).opsEffect, 'dirty', command);
  }
  for (const command of ['prisma generate', 'npx prisma migrate status', 'npx prisma validate', 'npm test']) assert.equal(facts(command).opsEffect, 'clean', command);
  const s = await session(t, { ops: true });
  allowed(await s.bash('npx prisma migrate deploy'), 'the migration');
  assert.equal(decision(await s.close()), 'deny', 'the close waits for a check after the migration');
});

test('10: `echo "$(python3 …)" | ssh host` runs a script and changes the server', async (t) => {
  for (const command of ['echo "$(python3 gen.py)" | ssh host', `echo "$(python3 -c 'print(1)')" | ssh host bash`]) {
    const read = facts(command);
    assert.equal(read.scripted, true, `${command}: a script run`);
    assert.equal(read.opsEffect, 'dirty', `${command}: a server change`);
  }
  for (const command of ['cat deploy.sh | ssh host', 'ssh host < deploy.sh']) assert.equal(facts(command).opsEffect, 'dirty', command);
  assert.equal(facts('ssh host uptime').opsEffect, 'clean', 'a remote read stays a read');
  const s = await session(t, { ops: true });
  allowed(await s.bash('echo "$(python3 gen.py)" | ssh host'), 'the remote script');
  assert.equal(decision(await s.close()), 'deny', 'the close waits for a check after the remote script');
});

test('11: `curl -o /dev/null` reads; `curl -o <file>` does not; with no run open curl is outside the hold grammar (round 5)', async (t) => {
  const s = await session(t);
  // No run: a refused change sets the session's hold on further work.
  assert.equal(decision(await s.pre('Edit', { file_path: join(s.project, 'src/a.mjs'), old_string: 'a', new_string: 'b' })), 'deny', 'setup: the edit with no run is refused');
  // With no run open a shell line runs only inside the hold's grammar, and curl is never in it, whatever it writes.
  for (const command of [`curl -sS -o /dev/null -w '%{http_code}' http://localhost:3000/health`, 'curl -s --output /dev/null http://localhost:3000/health', 'curl -sS -o page.html http://localhost:3000/']) {
    // A download into the project is refused as a project change; the others by the hold grammar.
    assert.match(reasonOf(await s.bash(command)), /no orchestrate-core run is open, and this shell line|No orchestrate-core run is open/, command);
  }
  assert.equal(facts('curl -sS -o /dev/null http://x').readOnly, true);
  assert.equal(facts('curl -sSo/dev/null http://x').readOnly, true);
  assert.equal(facts('curl -o out.html http://x').readOnly, false);
  // What a download writes into the project is a project change, as any other write is.
  for (const command of ['curl -o out.html http://x', 'curl -sSo page.html http://x/a', 'curl -O http://x/f.tgz', 'wget http://x/f.zip', 'wget -O data.json http://x']) {
    assert.equal(facts(command).projectChange, true, command);
  }
  for (const command of ['curl -sS -o /dev/null http://x', 'curl http://x', 'wget -q -O - http://x', 'wget --spider http://x']) {
    assert.equal(facts(command).projectChange, false, command);
  }
});

// ------------------------------------------------------------------ 12: SubagentStop
test('12: the plugin hooks and the installed footprints register SubagentStop', async () => {
  const plugin = JSON.parse(await readFile(join(ROOT, 'hooks', 'hooks.json'), 'utf8'));
  assert.ok(Array.isArray(plugin.hooks.SubagentStop), 'hooks/hooks.json has SubagentStop');
  const { claudeHookGroups, pluginHooksFile } = await import('../lib/../adapters/hooks.mjs');
  assert.ok(claudeHookGroups('/rt').SubagentStop, 'a Claude install writes SubagentStop');
  assert.deepEqual(JSON.parse(pluginHooksFile()), plugin, 'the shipped hooks file is the generated one');
});

/** A subagent transcript: `calls` tool uses over `calls` assistant messages, each with usage. */
async function transcript(path, calls) {
  const lines = [];
  for (let at = 0; at < calls; at += 1) {
    lines.push(JSON.stringify({ type: 'assistant', timestamp: new Date().toISOString(), message: { id: `m${at}`, model: 'claude-sonnet-4-5', usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 100 }, content: [{ type: 'tool_use', id: `tu${at}`, name: 'Bash', input: {} }] } }));
  }
  await put(dirname(path), path.split('/').pop(), `${lines.join('\n')}\n`);
}

test('12: a stopped subagent is recorded per shard (tool calls, tokens, duration); a shard over 80 tool calls is noted', async (t) => {
  const s = await session(t, { type: 'INVESTIGATION' });
  const small = join(s.base, 'transcripts', 'small.jsonl');
  const large = join(s.base, 'transcripts', 'large.jsonl');
  await transcript(small, 3);
  await transcript(large, 85);
  await s.send('SubagentStart', { agent_id: 'a1', agent_type: 'llm-orchestrator:explore' });
  assert.equal(await s.send('SubagentStop', { agent_id: 'a1', agent_type: 'llm-orchestrator:explore', agent_transcript_path: small, stop_hook_active: false, last_assistant_message: 'done' }), null, 'nothing is said to the subagent');
  await s.send('SubagentStart', { agent_id: 'a2', agent_type: 'llm-orchestrator:explore' });
  await s.send('SubagentStop', { agent_id: 'a2', agent_type: 'llm-orchestrator:explore', agent_transcript_path: large });
  await s.send('SubagentStart', { agent_id: 'a3', agent_type: 'llm-orchestrator:explore' });
  await s.send('SubagentStop', { agent_id: 'a3', agent_type: 'llm-orchestrator:explore' });
  allowed(await s.close(), 'the close');
  const row = (await s.history()).at(-1);
  assert.equal(row.shards?.length, 3, JSON.stringify(row));
  const [first, second, third] = row.shards;
  assert.equal(first.role, 'llm-orchestrator:explore');
  assert.equal(first.tool_calls, 3);
  assert.deepEqual(first.tokens, { 'claude-sonnet-4-5': { input: 30, output: 15, cache_read: 300 } });
  assert.ok(Number.isInteger(first.duration_ms) && first.duration_ms >= 0);
  assert.equal(first.large, undefined);
  assert.equal(second.tool_calls, 85);
  assert.equal(second.large, true, 'a shard over 80 tool calls is noted');
  assert.equal(third.tool_calls, undefined, 'no transcript: nothing invented');
  const report = spawnSync(process.execPath, [join(ROOT, 'bin', 'report.mjs'), '--project', s.project], { encoding: 'utf8', env: cleanEnv() });
  assert.equal(report.status, 0, report.stderr);
  assert.match(report.stdout, /tool calls 3/);
  assert.match(report.stdout, /over 80 tool calls/);
  assert.match(report.stdout, /not available/, 'a shard with no transcript says not available');
});

test('12: the close nudge waits while a started subagent has not stopped; a new prompt clears the wait', async (t) => {
  const s = await session(t, { type: 'INVESTIGATION' });
  allowed(await s.bash('ls src'), 'own work');
  await s.send('SubagentStart', { agent_id: 'bg-1', agent_type: 'llm-orchestrator:explore' });
  const waiting = await s.send('Stop', { last_assistant_message: 'The explorer is running.' });
  assert.notEqual(waiting?.decision, 'block', `no close nudge while the subagent runs: ${waiting?.reason}`);
  await s.send('SubagentStop', { agent_id: 'bg-1', agent_type: 'llm-orchestrator:explore' });
  const done = await s.send('Stop', { last_assistant_message: 'Everything is in place.' });
  assert.equal(done?.decision, 'block', 'the close nudge once the subagent stopped');

  const other = await session(t, { type: 'INVESTIGATION' });
  allowed(await other.bash('ls src'), 'own work');
  await other.send('SubagentStart', { agent_id: 'bg-2', agent_type: 'llm-orchestrator:explore' });
  await other.send('UserPromptSubmit', { prompt: 'and also list the docs folder please, then summarise' });
  allowed(await other.bash('ls docs'), 'own work');
  assert.equal((await other.saved()).running_agents, undefined, 'a new prompt clears the running list');
});

test('12: the OpenCode and Kilo plugin sends no SubagentStop; the docs say so and say where the security reading is verified', async (t) => {
  const { opencodePluginFile } = await import('../adapters/hooks.mjs');
  for (const harness of ['opencode', 'kilo']) {
    const plugin = opencodePluginFile('/rt', harness);
    assert.match(plugin, /hook_event_name: "SubagentStart"/, harness);
    assert.match(plugin, /hook_event_name: "Stop"/, harness);
    assert.doesNotMatch(plugin, /SubagentStop/, `${harness}: the plugin sends no SubagentStop`);
  }
  const reference = (await readFile(join(ROOT, 'docs', 'REFERENCE.md'), 'utf8')).replace(/\s+/g, ' ');
  assert.doesNotMatch(reference, /OpenCode through the package's plugin/, 'no claim that OpenCode delivers SubagentStop');
  assert.match(reference, /OpenCode and Kilo[^.]*send no `SubagentStop`/);
  assert.match(reference, /security[^.]*verified on Claude Code/i);
  assert.match(reference, /not verified on Codex/i);
  const gate = await readFile(join(ROOT, 'lib', 'flow-gate.mjs'), 'utf8');
  assert.doesNotMatch(gate, /deliver[^\n]*(SubagentStop|subagent's stop)[^\n]*OpenCode through/i, 'the gate does not say OpenCode delivers it');

  // Behaviour: on Claude Code an unstopped start holds the close nudge past 5 minutes; on OpenCode and Kilo a Stop never
  // continues the turn, so there is no nudge to hold (with or without a subagent).
  const claude = await session(t, { type: 'INVESTIGATION' });
  allowed(await claude.bash('ls src'), 'own work');
  await claude.send('SubagentStart', { agent_id: 'bg-1', agent_type: 'llm-orchestrator:explore' });
  claude.advance(10 * 60 * 1000);
  assert.notEqual((await claude.send('Stop', { last_assistant_message: 'Everything is in place.' }))?.decision, 'block', 'claude: held');
  for (const harness of ['opencode', 'kilo']) {
    const s = await session(t, { type: 'INVESTIGATION', harness });
    allowed(await s.bash('ls src'), 'own work');
    assert.equal(await s.send('Stop', { last_assistant_message: 'Everything is in place.' }), null, harness);
    assert.notEqual((await s.saved()).run?.close_nudged, true, `${harness}: no close nudge to hold`);
  }
});

// ------------------------------------------------------------------ 13: a change nobody saw, after the reviewer's end
async function reviewedRepository(t) {
  const s = await session(t, { type: 'REFACTOR', repo: true, request: null });
  const implementer = { agent_id: 'impl-1', agent_type: 'llm-orchestrator:backend-fixer' };
  await s.send('SubagentStart', implementer);
  allowed(await s.pre('Edit', { file_path: join(s.project, 'src/a.mjs'), old_string: '1', new_string: '10' }, implementer), 'the implementer edit');
  await put(s.project, 'src/a.mjs', 'export const a = 10;\n');
  await s.send('SubagentStop', implementer);
  const reviewer = { agent_id: 'review-1', agent_type: 'llm-orchestrator:code-reviewer' };
  allowed(await s.bash('llm-orchestrator dispatch --task-type REFACTOR --area none --phase review --role code-reviewer'), 'dispatch');
  allowed(await s.pre('Agent', { subagent_type: reviewer.agent_type, prompt: 'x' }), 'the reviewer start');
  await s.send('SubagentStart', reviewer);
  await s.ran('npm test', reviewer);
  await s.send('SubagentStop', reviewer);
  return s;
}

test('13: a file written unseen after the reviewer\'s end takes the review back at run close', async (t) => {
  const s = await reviewedRepository(t);
  // A script started earlier whose Post never came writes now.
  await put(s.project, 'src/a.mjs', 'export const a = 666;\n');
  const close = await s.close();
  assert.equal(decision(close), 'deny', 'the close is refused');
  assert.match(reasonOf(close), /review/i);

  const clean = await reviewedRepository(t);
  allowed(await clean.close(), 'nothing changed after the review');
});

// ------------------------------------------------------------------ 14: inline code that removes, renames or copies
const MOVES = [
  `python3 -c "import os; os.remove('src/a.mjs')"`,
  `python3 -c "import shutil; shutil.copy('README.md', 'src/b.mjs')"`,
  `python3 -c "from pathlib import Path; Path('src/a.mjs').rename('src/c.mjs')"`,
  `node -e "require('fs').renameSync('src/a.mjs', 'src/b.mjs')"`,
  `node -e "require('node:fs').rmSync('src', { recursive: true })"`,
  `php -r "unlink('src/a.php');"`,
];

test('14: inline code that removes, renames or copies a project file is a project change; os.system is not', () => {
  for (const command of MOVES) {
    const read = facts(command);
    assert.equal(read.projectChange, true, `${command}: a project change`);
    assert.equal(read.effect, 'dirty', `${command}: no check`);
  }
  for (const command of [`python3 -c "import os; os.system('npm test')"`, `python3 -c "import shutil; shutil.rmtree('/var/www/site')"`, `python3 -c "print(open('package.json').read())"`]) {
    assert.equal(facts(command).projectChange, false, `${command}: no project change`);
  }
});

test('14: in a light run the removal is a change the close owes a check for; in a typed run os.system is allowed and the removal is refused by delegation, as a write is', async (t) => {
  const light = await session(t, { type: 'BUG_FIX', light: true });
  allowed(await light.bash(MOVES[0]), 'the removal in a light run');
  assert.equal(decision(await light.close()), 'deny', 'the light close owes a check after the removal');

  const typed = await session(t, { type: 'REFACTOR' });
  allowed(await typed.bash(`python3 -c "import os; os.system('npm test')"`), 'a script that runs the tests');
  // In a typed run the main thread changes no project file: a removal by inline code is refused as a write is, and the
  // refusal names the dispatch that hands it to a subagent (tests/backlog-runstart.test.mjs).
  const held = await typed.bash(MOVES[0]);
  assert.equal(decision(held), 'deny', 'the removal in a typed run is refused by delegation');
  assert.match(reasonOf(held), /in a REFACTOR run the main thread does not change project files[\s\S]*dispatch --task-type REFACTOR/);
});

// ------------------------------------------------------------------ 15: other sessions' items, routing input
function cli(project, state, args, session) {
  return spawnSync(process.execPath, [CLI_FILE, ...args], {
    encoding: 'utf8', cwd: project,
    env: { ...cleanEnv(), HOME: join(project, '..', 'home'), LLM_ORCHESTRATOR_STATE: state, CLAUDE_PROJECT_DIR: project, ...(session ? { LLM_ORCHESTRATOR_SESSION: session } : {}) },
  });
}

test('15: follow-ups from another session name --other-session; todo assess refuses another session\'s item without it', async (t) => {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'other-session-')));
  t.after(() => rm(base, { recursive: true, force: true }));
  const project = join(base, 'project');
  const state = join(base, 'state');
  await mkdir(join(project, '.git'), { recursive: true });
  await mkdir(join(base, 'home'), { recursive: true });
  const added = cli(project, state, ['todo', 'add', '--kind', 'finding', '--source', 'discovery', '--title', 'the cache never expires'], 'other');
  assert.equal(added.status, 0, added.stderr);
  const id = /added (t\d+)/.exec(added.stdout)[1];
  assert.equal(cli(project, state, ['todo', 'handoff', id, '--owner', 'user', '--reason', 'the user approves the production change'], 'other').status, 0);
  const started = cli(project, state, ['run', 'start', '--type', 'INVESTIGATION', '--shards', '1'], 'mine');
  assert.equal(started.status, 0, started.stderr);
  assert.match(started.stdout, /--other-session/, `the follow-up line names the flag: ${started.stdout}`);
  const refused = cli(project, state, ['todo', 'assess', id, '--impact', 'none'], 'mine');
  assert.notEqual(refused.status, 0, 'assess of another session\'s item without the flag is refused');
  assert.match(refused.stderr, /--other-session/);
  const accepted = cli(project, state, ['todo', 'assess', id, '--impact', 'none', '--other-session'], 'mine');
  assert.equal(accepted.status, 0, accepted.stderr);
  assert.equal(cli(project, state, ['todo', 'assess', id, '--impact', 'extends'], 'other').status, 0, 'its own session needs no flag');
});

test('15: buildShardRouting returns blocked routing for an unknown task type or phase instead of throwing', async () => {
  const { buildShardRouting } = await import('../lib/dispatch-contract.mjs');
  for (const shard of [{ shard_id: 'x', task_type: 'NOPE', phase: 'implementation' }, { shard_id: 'y', task_type: 'FEATURE', phase: 'nonsense' }]) {
    const routing = buildShardRouting(shard, { harness: 'claude' });
    assert.ok(typeof routing.blocked === 'string' && routing.blocked.length > 0, JSON.stringify(routing));
    assert.equal(routing.model_effective, null);
    assert.equal(routing.shard_id, shard.shard_id);
  }
});

// ------------------------------------------------------------------ 16: the reference
test('16: docs/REFERENCE.md documents the work-item rules, routing, keys, dispatch order and installer links', async () => {
  const text = (await readFile(join(ROOT, 'docs', 'REFERENCE.md'), 'utf8')).replace(/\s+/g, ' ');
  for (const words of [
    'A linked instruction or settings file of your own (CLAUDE.md, AGENTS.md, settings.json, hooks.json) takes the installer\'s marked block through the link, and is never deleted through one.',
    'The package\'s own files are created and upgraded through a linked folder that resolves inside the install root.',
    'A package file that is itself a link is never written or removed, and nothing is deleted through any link: uninstall lists it under preserved, an install under skipped.',
    'A link that leaves the install root is a conflict.',
    'A global install writes one agent file, on OpenCode and Kilo only: generalist.md. It is not written when the agent folder or the file is itself a symbolic link.',
    '--other-session', '200 per session', '1000', 'CLAUDECODE', 'KILO', 'session_tag', 'sha256',
  ]) assert.ok(text.includes(words), `the reference says: ${words}`);
  assert.ok(!text.includes('A global install writes no agent files.'), 'the old global-install sentence is gone');
  assert.ok(!/A symbolic link of your own[^.]*is written through/.test(text), 'the old link sentence is gone');
  assert.ok(!/any session can `?todo done/i.test(text), 'the old "any session can todo done" is gone');
  assert.match(text, /## Work items/);
});
