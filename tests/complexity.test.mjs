// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// A hard task is told apart from the request text: dispatch and `strategy decide` infer the complexity,
// a COMPLEX code run needs its decision phase dispatched before a subagent writes the change, and the
// charters tell a writer or reviewer to check a claim about an object by executing code.
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { complexityFor, decideRouting, inferComplexity, measureRequest, signalReasons } from '../lib/complexity.mjs';
import { handleHook } from '../lib/flow-gate.mjs';
import { requestPath, writeRequest } from '../lib/request-file.mjs';
import { readSessionSignals } from '../lib/session-signals.mjs';
import { topicId, topicKey } from '../lib/signals.mjs';

const bin = (name) => fileURLToPath(new URL(`../bin/${name}`, import.meta.url));

/** A request that names `count` interfaces, each with a code block and an error case, padded to `bytes`. */
const request = ({ count, bytes }) => {
  const parts = ['Implement the following interfaces.'];
  for (let index = 0; index < count; index += 1) {
    parts.push(`### Interface ${index}\n\`\`\`python\ndef handler_${index}(value, strict=False):\n    ...\n\`\`\`\nIt raises ValueError when the value is invalid.`);
  }
  let text = parts.join('\n\n');
  while (Buffer.byteLength(text) < bytes) text += '\nThe behaviour is described in prose here, with the surrounding context of the product.';
  return text;
};
const BIG = request({ count: 6, bytes: 21 * 1024 });
const SMALL = request({ count: 0, bytes: 0 }).replace('Implement the following interfaces.', 'Rename the helper and keep its behaviour.');

async function project(text, session = 's1') {
  const root = await mkdtemp(join(tmpdir(), 'complexity-'));
  const home = await mkdtemp(join(tmpdir(), 'complexity-home-'));
  await mkdir(join(root, '.git'));
  if (text !== null) await writeRequest(root, session, [text]);
  return { root, home };
}
const dispatch = (p, args, env = {}) => spawnSync(process.execPath, [bin('dispatch.mjs'), ...args, '--dry-run', '--explain', '--project', p.root], { encoding: 'utf8', env: { ...process.env, HOME: p.home, LLM_ORCHESTRATOR_SESSION: 's1', ...env } });

test('the measures count size, distinct interfaces, code blocks, list items and files', () => {
  const m = measureRequest(BIG);
  assert.ok(m.bytes >= 21 * 1024);
  assert.equal(m.interfaces, 6);
  assert.equal(m.code_blocks, 6);
  assert.equal(m.list_items, 0);
  assert.equal(m.files, 0);
  assert.equal(measureRequest('- one\n2) two\n```js\n- in a fence\n```\nsee lib/a.mjs and lib/b.mjs').list_items, 2);
  assert.equal(measureRequest('see lib/a.mjs and lib/b.mjs').files, 2);
});

test('a large multi-interface request is COMPLEX, a short one SIMPLE, between them MODERATE; CRITICAL is never inferred', () => {
  assert.equal(inferComplexity(BIG).complexity, 'COMPLEX');
  assert.equal(inferComplexity(SMALL).complexity, 'SIMPLE');
  assert.equal(inferComplexity(request({ count: 2, bytes: 3000 })).complexity, 'MODERATE');
  // Size alone (a pasted log) is not enough: an interface or a code block must be there too.
  assert.equal(inferComplexity('error '.repeat(4000)).complexity, 'MODERATE');
  for (const text of [BIG, SMALL, request({ count: 40, bytes: 200000 })]) assert.notEqual(inferComplexity(text).complexity, 'CRITICAL');
  assert.equal(inferComplexity(''), null);
});

test('an explicit complexity wins when it is not lower than the reading; a lower one needs a reason; no request file means MODERATE', async () => {
  const p = await project(BIG);
  const env = { LLM_ORCHESTRATOR_SESSION: 's1' };
  const lowered = await complexityFor({ declared: 'moderate', project: p.root, env });
  assert.equal(lowered.complexity, 'COMPLEX');
  assert.equal(lowered.source, 'inferred');
  assert.match(lowered.note, /^inferred COMPLEX stands over declared MODERATE; to lower it add --complexity-reason "<why>"$/);
  const reasoned = await complexityFor({ declared: 'moderate', reason: 'only the README changes', project: p.root, env });
  assert.deepEqual([reasoned.complexity, reasoned.source, reasoned.reason], ['MODERATE', 'declared', 'only the README changes']);
  const small = await project(SMALL);
  assert.equal((await complexityFor({ declared: 'Complex', project: small.root, env })).complexity, 'COMPLEX', 'a higher declared level wins');
  assert.equal((await complexityFor({ declared: 'critical', project: p.root, env })).source, 'declared');
  await assert.rejects(complexityFor({ declared: 'huge', project: p.root, env }), /complexity must be one of/);
  const bare = await project(null);
  assert.deepEqual((await complexityFor({ project: bare.root, env: {} })).source, 'default');
  assert.equal((await complexityFor({ declared: 'simple', project: bare.root, env: {} })).complexity, 'SIMPLE', 'nothing is inferred, so nothing is overridden');
});

test('dispatch infers COMPLEX from the request: the brief says so, the advisor is asked at plan, implementation runs S T3', async () => {
  const p = await project(BIG);
  const plan = dispatch(p, ['--task-type', 'FEATURE', '--phase', 'plan', '--role', 'llm-orchestrator:orchestrator', '--area', 'none']);
  assert.equal(plan.status, 0, plan.stderr);
  assert.match(plan.stdout, /^complexity COMPLEX \(inferred: 21\.\d KB, 6 interfaces, 6 code blocks/m);
  assert.match(plan.stdout, /^learning: advisor /m);
  const build = dispatch(p, ['--task-type', 'FEATURE', '--phase', 'implementation', '--role', 'llm-orchestrator:backend-fixer', '--area', 'none']);
  assert.match(build.stdout, /^dispatch: S T3 /m);
  assert.match(build.stdout, /complexity COMPLEX raises to S T3/);
});

test('a short request is not COMPLEX: no advisor; a lower declared complexity keeps the inferred level unless a reason comes with it', async () => {
  const small = await project(SMALL);
  const brief = dispatch(small, ['--task-type', 'FEATURE', '--phase', 'plan', '--role', 'llm-orchestrator:orchestrator', '--area', 'none']);
  assert.match(brief.stdout, /^complexity SIMPLE \(inferred: /m);
  assert.match(brief.stdout, /^learning: normal /m);
  const higher = dispatch(small, ['--task-type', 'FEATURE', '--phase', 'plan', '--role', 'llm-orchestrator:orchestrator', '--area', 'none', '--complexity', 'complex']);
  assert.match(higher.stdout, /^complexity COMPLEX \(declared\)/m);
  assert.match(higher.stdout, /^learning: advisor /m);
  const big = await project(BIG);
  const plan = ['--task-type', 'FEATURE', '--phase', 'plan', '--role', 'llm-orchestrator:orchestrator', '--area', 'none'];
  const kept = dispatch(big, [...plan, '--complexity', 'MODERATE']);
  assert.equal(kept.status, 0, kept.stderr);
  assert.match(kept.stdout, /^complexity COMPLEX \(inferred: /m);
  assert.match(kept.stdout, /^note: inferred COMPLEX stands over declared MODERATE; to lower it add --complexity-reason "<why>"$/m);
  assert.match(kept.stdout, /^learning: advisor /m);
  const declared = dispatch(big, [...plan, '--complexity', 'moderate', '--complexity-reason', 'the request is mostly background']);
  assert.match(declared.stdout, /^complexity MODERATE \(declared; reason: the request is mostly background\)/m);
  assert.match(declared.stdout, /^learning: normal /m);
  const json = JSON.parse(dispatch(big, [...plan, '--json']).stdout);
  assert.equal(json.dispatch.complexity.level, 'COMPLEX');
  assert.equal(json.dispatch.complexity.source, 'inferred');
  const lowered = JSON.parse(dispatch(big, [...plan, '--complexity', 'SIMPLE', '--complexity-reason', 'docs only', '--json']).stdout);
  assert.deepEqual([lowered.dispatch.complexity.level, lowered.dispatch.complexity.reason], ['SIMPLE', 'docs only']);
});

test('complexity is read in any case by dispatch, strategy decide and route; the ledger keeps a stated reason', async () => {
  const small = await project(SMALL);
  const lower = dispatch(small, ['--task-type', 'FEATURE', '--phase', 'plan', '--role', 'llm-orchestrator:orchestrator', '--area', 'none', '--complexity', 'simple']);
  assert.equal(lower.status, 0, lower.stderr);
  assert.match(lower.stdout, /^complexity SIMPLE \(declared\)/m);
  const env = { ...process.env, HOME: small.home, LLM_ORCHESTRATOR_SESSION: 's1' };
  const decide = spawnSync(process.execPath, [bin('strategy.mjs'), 'decide', '--task-type', 'FEATURE', '--phase', 'plan', '--complexity', 'Moderate', '--project', small.root], { encoding: 'utf8', env });
  assert.equal(decide.status, 0, decide.stderr);
  const route = spawnSync(process.execPath, [bin('route.mjs'), '--task', 'FEATURE', '--phase', 'implementation', '--complexity', 'simple', '--complexity-reason', 'docs only', '--json'], { encoding: 'utf8', env });
  assert.equal(route.status, 0, route.stderr);
  const bad = spawnSync(process.execPath, [bin('route.mjs'), '--task', 'FEATURE', '--phase', 'implementation', '--complexity', 'huge'], { encoding: 'utf8', env });
  assert.match(bad.stderr, /Unknown complexity/);
  const spend = spawnSync(process.execPath, [bin('budget.mjs'), 'spend', '--tier', 'S', '--complexity', 'moderate', '--complexity-reason', 'docs only', '--project', small.root], { encoding: 'utf8', env });
  assert.equal(spend.status, 0, spend.stderr);
  const record = JSON.parse((await readFile(join(small.root, '.orchestrator-run', 'dispatches.jsonl'), 'utf8')).trim().split('\n').at(-1));
  assert.deepEqual([record.complexity, record.complexity_reason], ['MODERATE', 'docs only']);
});

test('strategy decide infers the complexity too', async () => {
  const p = await project(BIG);
  const run = spawnSync(process.execPath, [bin('strategy.mjs'), 'decide', '--task-type', 'FEATURE', '--phase', 'plan', '--project', p.root], { encoding: 'utf8', env: { ...process.env, HOME: p.home, LLM_ORCHESTRATOR_SESSION: 's1' } });
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /^advisor: /m);
  assert.match(run.stdout, /^complexity COMPLEX \(inferred: /m);
});

// The gate.
// `complexity` is declared on the run start (S3): an undeclared FEATURE reads MODERATE, whatever its words say.
async function bench({ type = 'FEATURE', env = {}, text = BIG, complexity = null } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'complexity-gate-'));
  const home = await mkdtemp(join(tmpdir(), 'complexity-gate-home-'));
  await mkdir(join(root, '.git'));
  await mkdir(join(root, '.orchestrator-run'));
  let now = Date.now();
  let calls = 0;
  const send = (hook_event_name, extra = {}) => handleHook({ payload: { hook_event_name, session_id: 's1', cwd: root, tool_use_id: `t${++calls}`, prompt_id: `p${++calls}`, ...extra }, project: root, env, home, now: (now += 1000) });
  const tool = (tool_name, tool_input) => send('PreToolUse', { tool_name, tool_input });
  const shell = (command) => tool('Bash', { command });
  const file = requestPath(root, 's1');
  await send('UserPromptSubmit', { prompt: text });
  await tool('Skill', { skill: 'orchestrate-core' });
  await shell(`llm-orchestrator run start --type ${type} --shards 3${complexity ? ` --complexity ${complexity}` : ''}`);
  const agent = async (role = 'llm-orchestrator:backend-fixer') => {
    await shell('llm-orchestrator budget spend --tier S --area none');
    return tool('Agent', { subagent_type: role, prompt: `Read ${file} first, then do the work.` });
  };
  // The failing test a FEATURE run owes before its implementer.
  const tdd = async () => {
    await shell('llm-orchestrator dispatch --task-type FEATURE --phase tdd --role llm-orchestrator:test-engineer --area none');
    return agent('llm-orchestrator:test-engineer');
  };
  return { shell, agent, tdd };
}
const denied = (output) => (output?.hookSpecificOutput?.permissionDecision === 'deny' ? output.hookSpecificOutput.permissionDecisionReason : null);

test('a COMPLEX run refuses the first writing subagent until its decision phase was dispatched', async () => {
  for (const [type, phase] of [['FEATURE', 'plan'], ['BUG_FIX', 'hypothesis'], ['REFACTOR', 'analysis']]) {
    const b = await bench({ type, complexity: 'COMPLEX' });
    const reason = denied(await b.agent());
    assert.ok(reason, type);
    assert.match(reason, new RegExp(`dispatch --task-type ${type} --phase ${phase} `), reason);
    assert.match(reason, /COMPLEX/, type);
    // The decision phase dispatched (even when strategy decide would answer `normal`) satisfies it.
    await b.shell(`llm-orchestrator dispatch --task-type ${type} --phase ${phase} --role llm-orchestrator:orchestrator --area none`);
    if (type === 'FEATURE') assert.equal(denied(await b.tdd()), null, 'the test-engineer writes too: it waited for the plan as well');
    assert.equal(denied(await b.agent()), null, type);
  }
});

test('the gate does not bind a dry run, a read-only role, a small request, a declared lower complexity or NO_ENFORCE', async () => {
  const dry = await bench({ complexity: 'COMPLEX' });
  await dry.shell('llm-orchestrator dispatch --task-type FEATURE --phase plan --area none --dry-run');
  assert.ok(denied(await dry.agent()));
  assert.equal(denied(await dry.agent('llm-orchestrator:explore')), null);
  const small = await bench({ text: SMALL });
  assert.equal(denied(await small.tdd()), null);
  assert.equal(denied(await small.agent()), null);
  const declared = await bench({ complexity: 'COMPLEX' });
  await declared.shell('llm-orchestrator route --task FEATURE --phase implementation --complexity MODERATE --complexity-reason "only docs change"');
  assert.equal(denied(await declared.tdd()), null);
  assert.equal(denied(await declared.agent()), null);
  // A lower level with no reason does not take the run out of the gate: the inferred level stands.
  const unreasoned = await bench({ complexity: 'COMPLEX' });
  await unreasoned.shell('llm-orchestrator dispatch --task-type FEATURE --phase tdd --role llm-orchestrator:test-engineer --area none --complexity moderate');
  assert.match(denied(await unreasoned.agent()), /COMPLEX \(inferred/);
  assert.equal(denied(await (await bench({ env: { LLM_ORCHESTRATOR_NO_ENFORCE: '1' } })).agent()), null);
});

test('S3: an undeclared FEATURE reads MODERATE: its long request does not make it COMPLEX; its writer waits for the failing test', async () => {
  const b = await bench();
  assert.match(denied(await b.agent()), /the test-engineer writes the failing test first/);
  assert.equal(denied(await b.tdd()), null);
  assert.equal(denied(await b.agent()), null, 'MODERATE needs the failing test, not a COMPLEX plan');
});

test('a declared COMPLEX binds a run whose request reads small', async () => {
  const b = await bench({ text: SMALL });
  await b.shell('llm-orchestrator dispatch --task-type FEATURE --phase tdd --role llm-orchestrator:test-engineer --area none --complexity COMPLEX');
  assert.match(denied(await b.agent()), /--phase plan/);
});

test('the charters of a writer and a reviewer say to check a claim about an object by executing code', async () => {
  const registry = JSON.parse(await readFile(new URL('../registries/agent-roles.json', import.meta.url), 'utf8'));
  for (const id of ['backend-fixer', 'frontend-fixer', 'frontend-specialist', 'test-engineer', 'code-reviewer', 'adversarial-skeptic']) {
    const role = registry.roles.find((entry) => entry.id === id);
    const text = role.charter.principles.join('\n');
    assert.match(text, /execut\w+ code/i, id);
    assert.match(text, /lookalike/i, id);
    assert.match(await readFile(new URL(`../agents/${id}.md`, import.meta.url), 'utf8'), /lookalike/, id);
    assert.ok(role.charter.principles.length <= 5, id);
  }
});

// Ordinary chat is not a spec.
const LOG = '```\nTraceback (most recent call last):\n  File "app.py", line 3, in run\nValueError: bad value\n2026-01-01 10:00:00 ERROR could not connect\n```';
const PROSE = 'The function returns the value after the class loads, and the interface should stay stable while the struct holds the state. ';
const CHAT = (() => {
  let text = '';
  while (Buffer.byteLength(text) < 8500) text += PROSE;
  return `${text}\n${[LOG, LOG.replace('```\n', '```log\n'), LOG, LOG].join('\nmore context\n')}`;
})();
const SPEC = (() => {
  const parts = ['Implement every function below.'];
  for (let index = 0; index < 24; index += 1) parts.push(`Interface ${index}:\n\`\`\`python\ndef spec_item_${index}(value, strict=False):\n    ...\n\`\`\`\nIt raises KeyError when the key is missing.`);
  let text = parts.join('\n\n');
  while (Buffer.byteLength(text) < 20 * 1024) text += '\nContext paragraph that explains the intended behaviour in prose.';
  return text;
})();

test('chat with pasted logs and prose that uses the words function, class, interface or struct is not COMPLEX', () => {
  assert.ok(Buffer.byteLength(CHAT) > 8 * 1024);
  const m = measureRequest(CHAT);
  assert.equal(m.interfaces, 0);
  assert.equal(m.code_blocks, 0);
  assert.notEqual(inferComplexity(CHAT).complexity, 'COMPLEX');
});

test('a 20 KB spec with many signatures in fences stays COMPLEX', () => {
  const m = measureRequest(SPEC);
  assert.equal(m.interfaces, 24);
  assert.equal(m.code_blocks, 24);
  assert.equal(inferComplexity(SPEC).complexity, 'COMPLEX');
});

test('the session id Claude Code sets picks the request file; another session\'s file is never read', async () => {
  const p = await project(BIG, 'mine');
  await writeRequest(p.root, 'other', [SMALL]);
  const own = await complexityFor({ project: p.root, env: { CLAUDE_CODE_SESSION_ID: 'mine' } });
  assert.equal(own.source, 'inferred');
  assert.equal(own.complexity, 'COMPLEX');
  const unknown = await complexityFor({ project: p.root, env: {} });
  assert.equal(unknown.complexity, 'MODERATE');
  assert.equal(unknown.source, 'unknown session');
  const foreign = await project(BIG, 'theirs');
  const known = await complexityFor({ project: foreign.root, env: { CLAUDE_CODE_SESSION_ID: 'mine' } });
  assert.equal(known.complexity, 'MODERATE');
  assert.equal(known.source, 'unknown session');
  const lone = await project(BIG, 'only');
  // The only file here, with no session named, may have come with the repository: it is not read as the request either.
  assert.equal((await complexityFor({ project: lone.root, env: {} })).source, 'unknown session');
});

test('the same request reads the same in any language; undecided counts are a MODERATE default a declaration may lower', async () => {
  const english = 'Fix the cart total. It raises an error when a line is removed and must not fail when the cart is empty.';
  const romanian = 'Repara totalul cosului. Da o eroare cand o linie e stearsa si nu trebuie sa cada cand cosul e gol acum.';
  assert.equal(inferComplexity(english).complexity, inferComplexity(romanian).complexity);
  const listed = 'Do these:\n- a\n- b\n- c\n- d\n- e';
  const undecided = inferComplexity(listed);
  assert.deepEqual([undecided.complexity, undecided.default], ['MODERATE', true]);
  const p = await project(listed);
  const read = await complexityFor({ project: p.root, env: { LLM_ORCHESTRATOR_SESSION: 's1' } });
  assert.deepEqual([read.complexity, read.source], ['MODERATE', 'default']);
  assert.match(read.signals, /neither SIMPLE nor COMPLEX/);
  assert.equal((await complexityFor({ declared: 'SIMPLE', project: p.root, env: { LLM_ORCHESTRATOR_SESSION: 's1' } })).complexity, 'SIMPLE');
});

test('the level reads the numbers after the last clean close when there are any, and the step-up its own count', () => {
  const full = { rounds: 5, reopened: true, review_failed: true };
  assert.equal(signalReasons(full).length, 3, 'no second set of numbers: the full ones');
  assert.deepEqual(signalReasons({ ...full, level: { rounds: 1, reopened: false, review_failed: false } }), []);
  assert.deepEqual(signalReasons({ ...full, level: { rounds: 2, reopened: false, review_failed: true } }), ['2 fix rounds on this topic', 'a review failed and another round followed']);
  const settled = { ...full, level: { rounds: 0, reopened: false, review_failed: false }, failures: 2, stepped_for: 2, pending_fix: false };
  const calm = decideRouting({ inferred: 'SIMPLE', signals: settled });
  assert.deepEqual([calm.complexity, calm.stepUp], ['SIMPLE', 0], 'every failure was answered');
  assert.equal(decideRouting({ inferred: 'SIMPLE', signals: { ...settled, failures: 3 } }).stepUp, 1, 'a failure no writer answered');
});

// The invariant of the step-up line: it names a cause that is open for this step, never one a round or a clean close settled.
test('the step-up names an open cause for every mix of settled and open complaint, failed review and pending fix', async () => {
  const key = 'a1b2c3d4'.repeat(8);
  const text = 'fix the checkout total rounding in the cart';
  const p = await project(text);
  await writeFile(join(p.home, 'signal-key'), `${key}\n`, { mode: 0o600 });
  const sessions = join(p.root, '.orchestrator-run', 'sessions');
  await mkdir(sessions, { recursive: true });
  const topic = topicKey({ requestText: text, files: [] }, { key });
  const count = { none: 0, settled: 1, open: 1 };
  for (const type of ['FEATURE', 'BUG_FIX']) for (const complaint of Object.keys(count)) for (const failed of Object.keys(count)) for (const reviewed of [false, true]) {
    const answered = { complaints: Number(complaint === 'settled'), reviewed_after: Number(failed === 'settled') };
    const entry = { id: topicId(topic), topic, rounds: 2, reviewed, last_at: 2, complaints: count[complaint], reviewed_after: count[failed],
      answered_complaints: answered.complaints, stepped: answered.complaints + answered.reviewed_after, settled: { rounds: 2, ...answered, at: 1 } };
    await writeFile(join(sessions, 's1.json'), JSON.stringify({ session: 's1', run: { task_type: type }, signals: { topics: [entry] } }));
    const { signals } = await readSessionSignals({ project: p.root, env: { LLM_ORCHESTRATOR_SESSION: 's1' }, stateRoot: p.home });
    const cause = complaint === 'open' ? 'the user reopened this topic' : failed === 'open' ? 'a review failed' : reviewed ? 'a review of this topic came before it' : null;
    const routing = decideRouting({ inferred: 'SIMPLE', signals });
    const line = routing.why.find((why) => why.startsWith('one tier up')) ?? null;
    const label = `${type}: complaint ${complaint}, failed review ${failed}, fix pending ${reviewed}`;
    assert.equal(routing.stepUp, cause === null ? 0 : 1, label);
    assert.equal(line === null ? null : line.slice(line.indexOf('): ') + 3), cause, label);
  }
});
