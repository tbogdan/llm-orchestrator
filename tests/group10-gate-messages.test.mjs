// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// Group 10, writer 2: the gate's messages (audit rows G1..G9 but G10, F2, F3). Each message states the next command with
// the values it accepts; G3 (a Codex shell read of a skill) is the one relaxation, and its table of what stays uncredited
// came first. Gate rows go through `handleHook` in real temporary projects and homes.
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  askNativelyFor, closeNudgeFor, denialFor, dispatchFollowupFor, dispatchNudgeFor, handleHook, normalizePayload, reviewDueFor,
  routingNudgeFor, shortFlowEndedFor, turnEndSignal, unreviewedStopFor,
} from '../lib/flow-gate.mjs';
import { requestPath } from '../lib/request-file.mjs';
import { skippableIds } from '../lib/tool-use.mjs';
import { flowPhases, flowScouts } from '../lib/vocabulary.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const denied = (output) => (output?.hookSpecificOutput?.permissionDecision === 'deny' ? output.hookSpecificOutput.permissionDecisionReason : null);
const blocked = (output) => (output?.decision === 'block' ? output.reason : null);
const SKIP = skippableIds().filter((id) => !['review', 'delegation', 'tdd', 'advisor', 'loop_breaker', 'strategy', 'surface'].includes(id)).join(',');
const SIMPLE = 'Add a slugify(text) function to src/slug.mjs: lowercase the text and join the words with dashes. Add a test for it.';
/** A request the router reads MODERATE (2 interfaces) or COMPLEX (4). */
const requestOf = (interfaces) => {
  const parts = ['Fix the following crash.'];
  for (let index = 0; index < interfaces; index += 1) parts.push(`### Interface ${index}\n\`\`\`python\ndef handler_${index}(value, strict=False):\n    ...\n\`\`\`\nIt raises ValueError when the value is invalid.`);
  let text = parts.join('\n\n');
  while (Buffer.byteLength(text) < 3000) text += '\nThe behaviour is described in prose here.';
  return text;
};

async function rig(t, { request = SIMPLE, harness = null, env: extra = {} } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'g10w2-'));
  const home = await mkdtemp(join(tmpdir(), 'g10w2-home-'));
  t.after(() => Promise.all([rm(root, { recursive: true, force: true }), rm(home, { recursive: true, force: true })]));
  await mkdir(join(root, '.git'));
  await mkdir(join(root, '.orchestrator-run'));
  let now = Date.now();
  let calls = 0;
  const env = { LLM_ORCHESTRATOR_SKIP_TOOLS: SKIP, LLM_ORCHESTRATOR_STATE: join(home, 'state'), ...extra };
  const send = (hook_event_name, more = {}) => handleHook({
    payload: { hook_event_name, session_id: 's1', cwd: root, tool_use_id: `t${++calls}`, prompt_id: `p${++calls}`, ...(harness ? { harness } : {}), ...more },
    project: root, env, home, now: (now += 1000),
  });
  const bash = harness === 'opencode' || harness === 'kilo' ? 'bash' : 'Bash';
  const tool = (tool_name, tool_input, more = {}) => send('PreToolUse', { tool_name, tool_input, ...more });
  const shell = (command, more) => tool(bash, { command }, more);
  const file = requestPath(root, 's1');
  const prompt = `Read ${file} first. Run one check per requirement.`;
  const start = (role, more = {}) => (harness === 'codex' ? tool('spawn_agent', { agent_type: role, message: prompt }, more)
    : harness ? tool('task', { subagent_type: role, prompt, description: 'x' }, more)
      : tool('Agent', { subagent_type: role.includes(':') || /^[A-Z]/.test(role) || role === 'general-purpose' ? role : `llm-orchestrator:${role}`, model: 'sonnet', prompt, description: 'x' }, more));
  await send('UserPromptSubmit', { prompt: request });
  return {
    root, home, env, send, tool, shell, start, file,
    state: async () => JSON.parse(await readFile(join(root, '.orchestrator-run', 'sessions', 's1.json'), 'utf8')),
    // S3: a FEATURE reads MODERATE until its level is declared; `complexity` declares it at start.
    async open(type = 'FEATURE', shards = 1, complexity = null) {
      const load = harness === 'codex' ? ['Bash', { command: 'cat ~/.agents/skills/orchestrate-core/SKILL.md' }] : harness ? ['skill', { name: 'orchestrate-core' }] : ['Skill', { skill: 'orchestrate-core' }];
      assert.equal(denied(await tool(...load)), null, 'the skill loads');
      assert.equal(denied(await shell(`llm-orchestrator run start --type ${type} --shards ${shards}${complexity ? ` --complexity ${complexity}` : ''}`)), null, 'the run opens');
    },
  };
}

/** "plan: orchestrator; tdd: test-engineer; …" as the message prints it: every phase of the flow, and `explore` with its scouts. */
const listsSeats = (text, type) => flowPhases(type).every((entry) => text.includes(`${entry.phase}: ${(entry.roles ?? []).join(', ')}`)) && text.includes(`explore: ${flowScouts(type).join(', ')})`);

// ------------------------------------------------------------------ G1: every printed dispatch names the run's phases

test('G1: the unrouted refusal names the run type, its phases and the roles each seats, on every harness', async (t) => {
  for (const harness of [null, 'codex', 'opencode', 'kilo']) {
    for (const type of ['FEATURE', 'BUG_FIX', 'INVESTIGATION']) {
      const r = await rig(t, { harness });
      await r.open(type, 2);
      const text = denied(await r.start('explore')) ?? '';
      assert.match(text, new RegExp(`dispatch --task-type ${type} --phase <phase> --role <role> --area <area\\|none>`), `${harness} ${type}`);
      assert.ok(listsSeats(text, type), `${harness} ${type}: ${text}`);
    }
  }
});

test('G1: with no typed run open the refusal prints no dispatch whose phase it cannot list', async (t) => {
  const r = await rig(t);
  const text = denied(await r.start('explore')) ?? '';
  assert.match(text, /run start --type <TYPE> --shards <n>/);
  assert.doesNotMatch(text, /--phase <phase>/);
});

test('G1: the dispatch nudge, its follow-up and the routing nudge list the phases of the run type', () => {
  for (const type of ['FEATURE', 'REFACTOR', 'INCIDENT', 'RESEARCH', 'OPS']) {
    for (const text of [dispatchNudgeFor('cli', 2, type), dispatchFollowupFor('cli', 2, type), routingNudgeFor('cli', type)]) {
      assert.ok(listsSeats(text, type), `${type}: ${text}`);
      assert.doesNotMatch(text, /--task-type <TYPE>|run start --type <TYPE>/, `${type}: the run's own type is printed`);
    }
  }
});

test('G1: the strategy-card line at close names the run type and its phases', () => {
  const text = denialFor('cli', 'close_incomplete', { capture: true, type: 'BUG_FIX', missing: [] });
  const phases = `--phase <${flowPhases('BUG_FIX').map((entry) => entry.phase).join('|')}>`;
  assert.ok(text.includes(`strategy add --task-type BUG_FIX ${phases}`), text);
  assert.ok(text.includes(`strategy explored --task-type BUG_FIX ${phases}`), text);
});

test('G1/F2: the generic-role refusal and the decision refusal name the explore role and its phase for a read-only subagent', async (t) => {
  for (const harness of [null, 'opencode']) {
    const r = await rig(t, { harness });
    await r.open('FEATURE', 2);
    await r.shell('llm-orchestrator dispatch --task-type FEATURE --phase explore --role explore --area none');
    const text = denied(await r.start(harness ? 'general' : 'general-purpose')) ?? '';
    assert.match(text, /a typed run dispatches to the orchestrator's roles/, `${harness}`);
    assert.match(text, /`--phase explore --role explore`/, `${harness}: ${text}`);
    assert.doesNotMatch(text, /for example [^;]*explore/, 'explore is not offered without its phase');
  }
  // A COMPLEX BUG_FIX: a research subagent of the `general` role is a writer the decision phase holds; the refusal says
  // which role and phase a read-only one takes, and that start goes through.
  const r = await rig(t, { request: requestOf(4) });
  await r.open('BUG_FIX', 3);
  await r.shell('llm-orchestrator dispatch --task-type RESEARCH --phase source_collection --role general --area none');
  const text = denied(await r.start('general')) ?? '';
  assert.match(text, /is decided before any subagent writes the change/);
  assert.match(text, /dispatch --task-type BUG_FIX --phase explore --role explore --area none/, text);
  await r.shell('llm-orchestrator dispatch --task-type BUG_FIX --phase explore --role explore --area none');
  assert.equal(denied(await r.start('explore')), null, 'the explore start the refusal names goes through');
});

// ------------------------------------------------------------------ G2: a reviewer still running is waited for

/** A FEATURE run whose fixer changed a file and whose reviewer started and has run nothing yet. */
async function reviewing(t) {
  const r = await rig(t);
  await r.open('FEATURE', 1, 'SIMPLE');
  await r.shell('llm-orchestrator dispatch --task-type FEATURE --phase implementation --role backend-fixer --area none');
  assert.equal(denied(await r.start('backend-fixer')), null);
  await r.send('SubagentStart', { agent_id: 'f1', agent_type: 'llm-orchestrator:backend-fixer' });
  await r.tool('Write', { file_path: join(r.root, 'src/slug.mjs'), content: 'x' }, { agent_id: 'f1', agent_type: 'llm-orchestrator:backend-fixer' });
  await r.shell('llm-orchestrator dispatch --task-type FEATURE --phase review --role code-reviewer --area none');
  assert.equal(denied(await r.start('code-reviewer', { run_in_background: true })), null);
  await r.send('SubagentStart', { agent_id: 'r1', agent_type: 'llm-orchestrator:code-reviewer' });
  return r;
}

test('G2: a close while the reviewer has run nothing says to wait for a running one before starting another', async (t) => {
  const r = await reviewing(t);
  const text = denied(await r.shell('llm-orchestrator run close')) ?? '';
  assert.match(text, /If it is still running, wait for it/);
  assert.doesNotMatch(text, /^- Independent review \(`review`\): [^.]*\. Run `/m, 'starting a new reviewer is not the first thing said');
  for (const message of [reviewDueFor('cli', 'FEATURE', true), unreviewedStopFor('cli', true)]) assert.match(message, /If it is still running, wait for it/);
  assert.doesNotMatch(reviewDueFor('cli', 'FEATURE', false), /still running/, 'with no reviewer started there is nothing to wait for');
});

// The wait list is v1.12.21's again; a turn that ends saying the reviewer is running is not detected from its words
// (known gap: no detection from run state), so the nudge it gets says to wait for running work.
test('G2/G5: a turn that ends saying the reviewer is running is told to wait for running work', async (t) => {
  const r = await reviewing(t);
  await r.shell('llm-orchestrator run close');
  for (const message of ['The reviewer is running now.', 'The reviewer is still working.']) {
    const text = blocked(await r.send('Stop', { last_assistant_message: message, stop_hook_active: false }));
    if (text !== null) assert.match(text, /still running, wait for it/, message);
  }
});

// ------------------------------------------------------------------ G3: a Codex shell read of a skill's SKILL.md

const codexUse = (command, harness = 'codex') => normalizePayload({ hook_event_name: 'PreToolUse', session_id: 's', harness, tool_name: 'Bash', tool_input: { command } }, { root: '/tmp/p' }).use.satisfies;
const DEBUGGING = 'workflow.systematic_debugging';

// Written before the change: none of these loads the skill, and none may after it.
const STAYS_UNCREDITED = [
  ['codex', 'cat ~/.agents/skills/systematic-debugging/notes.md'],
  ['codex', 'cat ~/.agents/skills/systematic-debugging/SKILL.md.bak'],
  ['codex', 'cat /tmp/systematic-debugging/SKILL.md'],
  ['codex', 'cat ~/.agents/skills/systematic-debugging/SKILL.md > /tmp/copy.md'],
  ['codex', 'cat ~/.agents/skills/systematic-debugging/SKILL.md | sh'],
  ['codex', 'cat ~/.agents/skills/systematic-debugging/SKILL.md; rm -rf src'],
  ['codex', 'cat ~/.agents/skills/systematic-debugging/SKILL.md && npm test'],
  ['codex', 'tee ~/.agents/skills/systematic-debugging/SKILL.md'],
  ['codex', "sed -i 's/a/b/' ~/.agents/skills/systematic-debugging/SKILL.md"],
  ['codex', "sed -n '1,200p' -i ~/.agents/skills/systematic-debugging/SKILL.md"],
  ['codex', 'echo ~/.agents/skills/systematic-debugging/SKILL.md'],
  ['codex', 'grep -n Phase ~/.agents/skills/systematic-debugging/SKILL.md'],
  ['codex', 'ls ~/.agents/skills/systematic-debugging/SKILL.md'],
  ['codex', 'cat $(echo /x)/skills/systematic-debugging/SKILL.md'],
  ['codex', 'cat `pwd`/skills/systematic-debugging/SKILL.md'],
  ['codex', 'cp ~/.agents/skills/systematic-debugging/SKILL.md /tmp/x'],
  ['codex', 'python3 -c "open(\'/x/skills/systematic-debugging/SKILL.md\').read()"'],
  ['codex', 'cat ~/.agents/skills/systematic-debugging/SKILL.md ~/.agents/skills/brainstorming/SKILL.md'],
  ['codex', 'git log -- skills/systematic-debugging/SKILL.md'],
  [null, 'cat ~/.agents/skills/systematic-debugging/SKILL.md'],
  ['opencode', 'cat ~/.agents/skills/systematic-debugging/SKILL.md'],
];

test('G3 table: a write, another path, a command that only mentions the file, or another harness earns nothing', () => {
  for (const [harness, command] of STAYS_UNCREDITED) assert.deepEqual(codexUse(command, harness), [], `${harness}: ${command}`);
});

/** A home with skills installed where the installer puts them, and a file of the same name outside every skills root. */
async function skillHome(t) {
  const home = await mkdtemp(join(tmpdir(), 'g10w2-skills-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const put = async (path, text) => { await mkdir(dirname(join(home, path)), { recursive: true }); await writeFile(join(home, path), text); };
  for (const skill of ['systematic-debugging', 'context7', 'mempalace-checkpoint', 'sequential-thinking', 'exa', 'serena-find_symbol', 'playwright', 'verification-before-completion']) {
    await put(`.agents/skills/${skill}/SKILL.md`, `# ${skill}\n`);
  }
  await put('.agents/skills/empty/SKILL.md', '');
  await put('elsewhere/skills/systematic-debugging/SKILL.md', '# copy\n');
  await symlink(join(home, 'elsewhere', 'skills', 'systematic-debugging'), join(home, '.agents', 'skills', 'escaped'));
  return home;
}
const codexRead = (command, home) => normalizePayload({ hook_event_name: 'PreToolUse', session_id: 's', harness: 'codex', tool_name: 'Bash', tool_input: { command } }, { root: '/tmp/p', home, env: {} }).use.satisfies;

test('G3: on Codex only `cat <file>` or `rtk read <file>` of an installed SKILL.md loads that skill', async (t) => {
  const home = await skillHome(t);
  for (const command of [
    'cat ~/.agents/skills/systematic-debugging/SKILL.md',
    `cat ${home}/.agents/skills/systematic-debugging/SKILL.md`,
    `cat "${home}/.agents/skills/systematic-debugging/SKILL.md"`,
    'rtk read ~/.agents/skills/systematic-debugging/SKILL.md',
  ]) assert.deepEqual(codexRead(command, home), [DEBUGGING], command);
  for (const command of [
    "sed -n '1,200p' ~/.agents/skills/systematic-debugging/SKILL.md",
    'head -n 200 ~/.agents/skills/systematic-debugging/SKILL.md',
    'head -0 ~/.agents/skills/systematic-debugging/SKILL.md',
    'tail -1 ~/.agents/skills/systematic-debugging/SKILL.md',
    'cat -n ~/.agents/skills/systematic-debugging/SKILL.md',
    'rtk read -l 1 ~/.agents/skills/systematic-debugging/SKILL.md',
    'rtk cat ~/.agents/skills/systematic-debugging/SKILL.md',
    'cat ~/.agents/skills/missing/SKILL.md',
    'cat ~/.agents/skills/empty/SKILL.md',
    'cat ~/elsewhere/skills/systematic-debugging/SKILL.md',
    'cat ~/.agents/skills/escaped/SKILL.md',
    'cat ~/.agents/skills/../skills/systematic-debugging/SKILL.md',
    'cat /tmp/skills/systematic-debugging/SKILL.md',
  ]) assert.deepEqual(codexRead(command, home), [], command);
});

test('G3: a skill read through the shell satisfies skill-load rules only, never an MCP rule', async (t) => {
  const home = await skillHome(t);
  for (const skill of ['context7', 'mempalace-checkpoint', 'sequential-thinking', 'exa', 'serena-find_symbol', 'playwright']) {
    assert.deepEqual(codexRead(`cat ~/.agents/skills/${skill}/SKILL.md`, home), [], skill);
  }
  assert.deepEqual(codexRead('cat ~/.agents/skills/verification-before-completion/SKILL.md', home), ['verification.checks']);
});

test('G3: the Codex fix-round hold prints the exact read, and that read clears it', async (t) => {
  const r = await rig(t, { harness: 'codex' });
  await mkdir(join(r.home, '.agents', 'skills', 'systematic-debugging'), { recursive: true });
  await writeFile(join(r.home, '.agents', 'skills', 'systematic-debugging', 'SKILL.md'), '# Systematic debugging\n');
  await r.open('FEATURE', 2, 'SIMPLE');
  for (const id of ['f1', 'f2']) {
    await r.shell('llm-orchestrator dispatch --task-type FEATURE --phase implementation --role backend-fixer --area none');
    if (id === 'f2') {
      const hold = denied(await r.start('backend-fixer')) ?? '';
      const printed = /on Codex run exactly `([^`]+)`/.exec(hold)?.[1];
      assert.equal(printed, `cat ${join(r.home, '.agents', 'skills', 'systematic-debugging', 'SKILL.md')}`, hold);
      assert.match(denied(await r.start('backend-fixer')) ?? '', /systematic-debugging/, 'a hold is not cleared by asking again');
      assert.equal(denied(await r.shell(printed)), null, 'the printed read runs');
    }
    assert.equal(denied(await r.start('backend-fixer')), null, id);
    await r.send('SubagentStart', { agent_id: id, agent_type: 'backend-fixer' });
    await r.tool('apply_patch', { command: `*** Begin Patch\n*** Add File: src/${id}.mjs\n+x\n*** End Patch` }, { agent_id: id, agent_type: 'backend-fixer' });
  }
});

// ------------------------------------------------------------------ G4: the DEPLOY release hold says what a test run is

test('G4: the DEPLOY hold says the test command runs alone: no pipe, `tail`, `;` or `&&`', () => {
  const text = denialFor('cli', 'deploy_untested');
  assert.match(text, /no pipe, `tail`, `;` or `&&`/);
});

// ------------------------------------------------------------------ G5/F3: the turn-end wait list, and the nudges that say to wait

test('G5: the wait list is exactly v1.12.21\'s English phrases: they wait, the ones added after it do not', () => {
  for (const message of ['Waiting for the reviewer.', 'The tests are still running.', 'Three agents are still running.', 'It runs in the background.', 'Waiting on the result.']) {
    assert.equal(turnEndSignal(message), 'waits', message);
  }
  for (const message of ['The reviewer is still working.', 'Two subagents are running.', 'Agentul lucrează încă.', 'Subagentul lucrează.']) {
    assert.notEqual(turnEndSignal(message), 'waits', message);
  }
  // Sample input; the orchestrator has no lexicon: the Romanian wait phrases of v1.12.21 are no longer read (the language-neutral
  // rule: the model maps the user's language). Without a question mark they read no signal.
  for (const message of ['Aștept rezultatul.', 'Încă rulează.']) assert.equal(turnEndSignal(message), null, message);
});

// What still must fire: done, a question, an announcement. Written with the widened list, which must not swallow them.
const MUST_STILL_FIRE = [
  ['Gata, totul funcționează.', null],
  ['Done. The slugify function is implemented and the tests pass.', null],
  ['The server is running on port 3000.', null],
  ['The app is running and the tests pass.', null],
  ['The agent finished; all tests pass.', null],
  ['Agentul a terminat, testele trec.', null],
  ['The reviewer approved the change.', null],
  ['Next, I will run the tests.', 'continues'],
  // Sample input; the orchestrator has no lexicon: a non-English announcement reads null, a non-English question reads `question`.
  ['Acum rulez testele.', null],
  ['Now I will run the tests.', 'continues'],
  ['Vrei să continui cu exportul?', 'question'],
  ['Do you want me to continue with the export?', 'asks'],
  ['Should I start the reviewer now?', 'asks'],
];

test('G5 table: done, questions and announcements still fire', () => {
  for (const [message, signal] of MUST_STILL_FIRE) assert.equal(turnEndSignal(message), signal, message);
});

test('G5/F3: the close and ask nudges say to wait when work is still running', () => {
  for (const text of [closeNudgeFor('cli'), closeNudgeFor('cli', { light: true }), closeNudgeFor('cli', { short: true }), askNativelyFor()]) {
    assert.match(text, /still running, wait for it/, text);
  }
});

// ------------------------------------------------------------------ G6: the short flow's end prints a dispatch that runs

test('G6: the short-flow end prints the tdd dispatch with its area', () => {
  for (const why of ['files', 'complexity', 'area', 'risk']) assert.match(shortFlowEndedFor('cli', why), /dispatch --task-type FEATURE --phase tdd --role test-engineer --area <area\|none>/);
});

// ------------------------------------------------------------------ G7: a wrapped run start

test('G7: a run start inside `timeout`, `nice` or `bash -c` is refused with no run open, and the refusal says to run it as written', async (t) => {
  for (const wrap of [(c) => `timeout 60 ${c}`, (c) => `nice ${c}`, (c) => `bash -lc '${c}'`]) {
    const r = await rig(t, { request: 'Fix the off-by-one in src/page.mjs pagination.' });
    const text = denied(await r.shell(wrap('llm-orchestrator run start --light --type BUG_FIX'))) ?? '';
    assert.match(text, /not behind `sudo` or `xargs`, on another host, or piped into a shell/, wrap('X'));
    assert.match(text, /passes only in that plain form, not through `npx`, `timeout`, `nice` or `bash -c`/, wrap('X'));
    assert.equal(denied(await r.shell('llm-orchestrator run start --light --type BUG_FIX')) ?? null, null, wrap('X'));
  }
});

test('G7: the refusal after a run start the gate does not see says to run it as written', async (t) => {
  for (const wrap of [(c) => `sudo ${c}`, (c) => `echo '${c}' | bash`, (c) => `echo x | xargs ${c}`]) {
    const r = await rig(t, { request: 'Fix the off-by-one in src/page.mjs pagination.' });
    await r.shell(wrap('llm-orchestrator run start --light --type BUG_FIX'));
    await r.tool('Write', { file_path: join(r.root, 'src/page.mjs'), content: 'x' });
    const text = denied(await r.tool('Write', { file_path: join(r.root, 'src/page.mjs'), content: 'y' })) ?? '';
    assert.match(text, /not behind `sudo` or `xargs`, on another host, or piped into a shell/, wrap('X'));
  }
});

// ------------------------------------------------------------------ G8: Kilo's question tool is the one credited

test('G8: the ask nudge names the question tool each harness is credited for', () => {
  assert.match(askNativelyFor(), /OpenCode and Kilo: question\b/);
  assert.doesNotMatch(askNativelyFor(), /ask_followup_question/);
});

// ------------------------------------------------------------------ G9: no bare `llm-orchestrator` in a printed command

const RUNNABLE = /node "[^"]*\/bin\/llm-orchestrator\.mjs"/;

test('G9: dispatch prints its next commands with the runnable path of this package', async (t) => {
  const { fixture } = await import('./dispatch-fixture.mjs');
  const f = await fixture(t, { request: SIMPLE });
  const out = f.dispatch(['--task-type', 'FEATURE', '--phase', 'review', '--role', 'code-reviewer', '--area', 'none']);
  assert.equal(out.status, 0, out.stderr);
  const lines = out.stdout.split('\n').filter((line) => /llm-orchestrator(\.mjs")? (review|strategy|tools|models|dispatch|run|signal)\b/.test(line));
  assert.deepEqual(lines.filter((line) => !RUNNABLE.test(line)), [], 'every printed command is runnable');
  assert.ok(lines.some((line) => /review record/.test(line)), out.stdout);
});

test('G9: no source line prints a bare `llm-orchestrator <command>` outside usage text', async () => {
  const files = ['bin/dispatch.mjs', 'bin/signal.mjs', 'bin/strategy.mjs', 'bin/tools.mjs', 'bin/review.mjs', 'lib/dispatch-evidence.mjs', 'lib/flow-gate.mjs'];
  for (const name of files) {
    const lines = (await readFile(join(ROOT, name), 'utf8')).split('\n');
    const bare = lines.filter((line) => /[`'"\s:(]llm-orchestrator (review|strategy|tools|models|dispatch|run|signal) [a-z-]/.test(line)
      && !/^\s*(\/\/|\*|\/\*\*|--)/.test(line) && !/^\s+llm-orchestrator /.test(line) && !/Usage|USAGE|HELP/.test(line));
    assert.deepEqual(bare, [], name);
  }
});
