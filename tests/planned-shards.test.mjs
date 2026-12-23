// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// The start of a planned shard that has not started yet is no repair of delivered work: a reviewer that started on an earlier
// shard and its APPROVE hold it neither by the fix-loop breaker nor as delivered work. A repair is a start while a BLOCK
// stands or is lost, while a complaint is unanswered, or with --reopen; it takes no shard of the plan. Everything runs
// through the real `handleHook` (tests/fixtures/shard-bench.mjs).
import './state-preload.mjs';
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';

import { validate } from './schema-validator.mjs';
import { CLASS_LEVEL, FIXER, shardBench } from './fixtures/shard-bench.mjs';

const BREAKER = /fix-loop breaker/;
const APPROVED = /recorded an APPROVE that stands/;
const FURTHER = /every one of the \d+ planned shards has started/i;
const DELIVERED = /this run has an APPROVE/;
const FIX = ['--task-type', 'BUG_FIX', '--area', 'none', '--phase', 'fix', '--role', 'backend-fixer'];

/** What the real `dispatch` of the next implementer prints: its brief as JSON, and whether its text says the work is delivered. */
async function seat(b, ...more) {
  const args = [...FIX, ...more, '--dry-run'];
  const [json, text] = [b.cli('dispatch', ...args, '--json'), b.cli('dispatch', ...args, '--explain')];
  assert.equal(json.status, 0, json.stderr);
  assert.equal(text.status, 0, text.stderr);
  return { stepped: JSON.parse(json.stdout).dispatch.step_up === 1, rounds: /fix rounds on this topic/.test(text.stdout), failed: /a review failed/.test(text.stdout), delivered: DELIVERED.test(text.stdout) };
}
const PLAIN = { stepped: false, rounds: false, failed: false, delivered: false };
/** The session's counts on the run's topic, and what the run's history row will say. */
async function counts(b) {
  const { run, signals } = await b.session();
  const [entry] = signals.topics;
  return { rounds: entry.rounds, after: entry.reviewed_after, runRounds: run.rounds, failed: Boolean(run.review_failed) };
}

for (const codex of [false, true]) {
  test(`shard 2 and 3 of 3 start after the reviewed and approved shard before each; the fourth start is refused, --reopen the way out (${codex ? 'Codex' : 'Claude Code'})`, async (t) => {
    const b = await shardBench(t, { codex });
    for (let shard = 1; shard <= 3; shard += 1) {
      await b.build();
      assert.equal((await b.run()).shards_started, shard);
      await b.review('APPROVE');
    }
    const refused = await b.next();
    assert.match(refused ?? '', BREAKER);
    assert.match(refused, FURTHER);
    assert.match(refused, /--reopen "<reason>"/);
    // With the breaker answered, the APPROVE still stands.
    await b.dispatch({ role: 'orchestrator', phase: 'hypothesis' });
    const delivered = await b.next({ prompt: CLASS_LEVEL });
    assert.match(delivered ?? '', APPROVED);
    assert.match(delivered, FURTHER);
    assert.equal(await b.next({ prompt: CLASS_LEVEL, dispatch: { reopen: true } }), null, 'the declared repair starts');
    const run = await b.run();
    assert.deepEqual([run.shards_started, run.implementer_starts, run.reopens_seen], [3, 4, 1]);
    const schema = JSON.parse(await readFile(new URL('../schemas/flow-ledger.schema.json', import.meta.url), 'utf8'));
    assert.deepEqual(validate({ ...schema.$defs.run, $defs: schema.$defs }, run), []);
  });
}

test('shard 2 starts while the reviewer of shard 1 still runs', async (t) => {
  const b = await shardBench(t);
  await b.build();
  await b.reviewer();
  assert.equal(await b.next(), null);
});

test('shard 2 is refused while the review of shard 1 has no verdict recorded, and the refusal names the command that records it', async (t) => {
  const b = await shardBench(t);
  await b.build();
  const agent = await b.reviewer();
  await b.send('SubagentStop', { ...agent, last_assistant_message: 'the review is done' });
  const refused = await b.next();
  assert.match(refused ?? '', BREAKER);
  assert.match(refused, /review record --verdict/);
  b.record('APPROVE');
  assert.equal(await b.next(), null, 'the recorded APPROVE frees the shard');
});

test('the fix round of a BLOCK takes no shard of the plan: shard 2 of 2 starts after the fix is approved', async (t) => {
  const b = await shardBench(t, { shards: 2 });
  await b.build();
  await b.review('BLOCK');
  await b.build();
  assert.equal((await b.run()).shards_started, 1, 'the fix is no shard');
  // Beyond the first fix round the BLOCK holds as before.
  await b.reviewer();
  assert.match(await b.next() ?? '', BREAKER);
  await b.send('SubagentStop', { agent_id: 'agent-3', agent_type: 'llm-orchestrator:code-reviewer', last_assistant_message: 'done' });
  b.record('APPROVE');
  assert.equal(await b.next(), null);
  assert.equal((await b.run()).shards_started, 2);
});

test('a start over a BLOCK of minors only is a repair', async (t) => {
  const b = await shardBench(t);
  await b.build();
  const agent = await b.reviewer();
  await b.send('SubagentStop', { ...agent, last_assistant_message: 'the review is done' });
  b.record('BLOCK', '--findings', '1', '--worst', 'minor');
  assert.equal(await b.next(), null);
  assert.equal((await b.run()).shards_started, 1);
});

test('two parallel writers of one shard take two shards of the plan: the fourth start is the refused one', async (t) => {
  const b = await shardBench(t);
  await b.dispatch();
  await b.dispatch();
  const pair = [await b.start(FIXER, { model: 'sonnet' }), await b.start(FIXER, { model: 'sonnet' })];
  for (const agent of pair) await b.work(agent);
  await b.review('APPROVE');
  await b.build();
  await b.review('APPROVE');
  assert.match(await b.next() ?? '', BREAKER);
});

test('a start after a user complaint is a repair, held as before', async (t) => {
  const b = await shardBench(t);
  await b.build();
  await b.review('APPROVE');
  await b.send('UserPromptSubmit', { prompt: 'the checkout total rounding in the cart is still wrong' });
  assert.equal(b.cli('signal', '--prompt-kind', 'reopened').status, 0);
  assert.match(await b.next() ?? '', BREAKER);
  await b.dispatch({ role: 'orchestrator', phase: 'hypothesis' });
  assert.match(await b.next({ prompt: CLASS_LEVEL }) ?? '', APPROVED);
  assert.equal(await b.next({ prompt: CLASS_LEVEL, dispatch: { reopen: true } }), null);
  assert.equal((await b.run()).shards_started, 1);
});

test('a declared --reopen is a repair while shards of the plan are left: the breaker holds it and it takes no shard', async (t) => {
  const b = await shardBench(t);
  await b.build();
  await b.review('APPROVE');
  assert.match(await b.next({ dispatch: { reopen: true } }) ?? '', BREAKER);
  await b.dispatch({ role: 'orchestrator', phase: 'hypothesis' });
  await b.build({ prompt: CLASS_LEVEL });
  assert.equal((await b.run()).shards_started, 1);
  await b.review('APPROVE');
  assert.equal(await b.next(), null, 'the reopen was taken: the next start is shard 2');
  assert.equal((await b.run()).shards_started, 2);
});

for (const shards of [1, null]) {
  test(`a run with ${shards ? 'one planned shard' : 'no plan'} is held after its review, as before`, async (t) => {
    const b = await shardBench(t, { shards });
    await b.build();
    await b.review('APPROVE');
    const refused = await b.next();
    assert.match(refused ?? '', BREAKER);
    assert.doesNotMatch(refused, FURTHER);
    await b.dispatch({ role: 'orchestrator', phase: 'hypothesis' });
    assert.match(await b.next({ prompt: CLASS_LEVEL }) ?? '', APPROVED);
  });
}

test('a new run on a topic with earlier rounds owes the breaker at its first start, whatever it plans', async (t) => {
  const b = await shardBench(t, { shards: 1 });
  await b.build();
  await b.review('APPROVE');
  await b.shell('llm-orchestrator run start --type BUG_FIX --shards 3');
  assert.equal(b.cli('run', 'start', '--type', 'BUG_FIX', '--shards', '3').status, 0);
  await b.tool('Skill', { skill: 'superpowers:systematic-debugging' });
  assert.equal((await b.run()).planned_shards, 3);
  assert.match(await b.next() ?? '', BREAKER);
});

test('a state of the version before the count: every earlier start is taken as a planned shard', async (t) => {
  const b = await shardBench(t);
  await b.build();
  await b.build();
  await b.review('APPROVE');
  await b.change((run) => { delete run.shards_started; delete run.reopens_seen; });
  await b.build();
  assert.equal((await b.run()).shards_started, 3);
  await b.review('APPROVE');
  assert.match(await b.next() ?? '', BREAKER);
});

test('a resumed implementer starts no shard and is held after a review as before', async (t) => {
  const b = await shardBench(t);
  const agent = await b.build();
  await b.review('APPROVE');
  const resume = (message) => b.tool('SendMessage', { to: agent.agent_id, message });
  const refused = (await resume('go on'))?.hookSpecificOutput?.permissionDecisionReason;
  assert.match(refused ?? '', BREAKER);
  await b.dispatch({ role: 'orchestrator', phase: 'hypothesis' });
  assert.notEqual((await resume(CLASS_LEVEL))?.hookSpecificOutput?.permissionDecision, 'deny');
  const run = await b.run();
  assert.deepEqual([run.shards_started, run.implementer_starts], [1, 2]);
});

test('with enforcement off nothing is refused and the shards are counted by the same rule', async (t) => {
  const b = await shardBench(t, { shards: 2, enforce: false });
  await b.build();
  await b.review('BLOCK');
  await b.build();
  assert.equal((await b.run()).shards_started, 1);
  await b.review('APPROVE');
  await b.build();
  assert.equal((await b.run()).shards_started, 2);
});

test('a light run keeps no count', async (t) => {
  const b = await shardBench(t, { light: true });
  await b.dispatch();
  await b.call(FIXER, { model: 'sonnet' });
  assert.equal(Object.hasOwn(await b.run() ?? {}, 'shards_started'), false);
});

test('no reading of the decisions frees no shard, and the change of shard 2 is reviewed before the close', async (t) => {
  const b = await shardBench(t);
  await b.build();
  await b.review('APPROVE');
  await b.build();
  const closed = (await b.shell('llm-orchestrator run close'))?.hookSpecificOutput;
  assert.equal(closed?.permissionDecision, 'deny');
  assert.match(closed.permissionDecisionReason, /review/i);
  await b.reviewer();
  await writeFile(join(b.ledger, 'decisions.jsonl'), '');
  await b.shell('llm-orchestrator dispatch --task-type BUG_FIX --area none --phase fix --role backend-fixer');
  assert.match(await b.call(FIXER, { model: 'sonnet' }) ?? '', BREAKER);
});

test('the dispatch and the start of shard 2 and 3 are no repair round: no step up, no delivered work, no failed review; the round after the plan counts as before', async (t) => {
  const b = await shardBench(t);
  await b.build();
  await b.review('APPROVE');
  for (const shard of [2, 3]) {
    assert.deepEqual(await seat(b), PLAIN, `the dispatch of shard ${shard}`);
    await b.build();
    assert.deepEqual(await counts(b), { rounds: 1, after: 0, runRounds: 1, failed: false }, `the start of shard ${shard}`);
    await b.review('APPROVE');
  }
  const further = await seat(b);
  assert.deepEqual([further.stepped, further.delivered], [true, true], 'every planned shard has started');
  await b.dispatch({ role: 'orchestrator', phase: 'hypothesis' });
  await b.dispatch({ reopen: true });
  assert.equal(await b.call(FIXER, { model: 'sonnet', prompt: CLASS_LEVEL }), null);
  assert.deepEqual(await counts(b), { rounds: 2, after: 1, runRounds: 2, failed: true });
});

test('strategy decide reads the next planned shard as no fix round', async (t) => {
  const b = await shardBench(t);
  await b.build();
  await b.review('APPROVE');
  const decide = () => JSON.parse(b.cli('strategy', 'decide', '--task-type', 'BUG_FIX', '--phase', 'fix', '--no-require', '--json').stdout).step_up;
  assert.equal(decide(), 0);
  b.record('BLOCK');
  assert.equal(decide(), 1);
});

for (const [name, repair, more = []] of [
  ['an open BLOCK', async (b) => b.record('BLOCK')],
  ['an unanswered complaint', async (b) => {
    await b.send('UserPromptSubmit', { prompt: 'the checkout total rounding in the cart is still wrong' });
    assert.equal(b.cli('signal', '--prompt-kind', 'reopened').status, 0);
  }],
  ['its own --reopen', async () => {}, ['--reopen', 'a defect seen since']],
  ['a --reopen dispatch no start took', async (b) => b.dispatch({ reopen: true })],
]) {
  test(`with shards of the plan left, the dispatch of a repair steps a tier up: ${name}`, async (t) => {
    const b = await shardBench(t);
    await b.build();
    await b.review('APPROVE');
    await repair(b);
    assert.equal((await seat(b, ...more)).stepped, true);
  });
}

test('a BLOCK that comes after shard 2 started: its fix is a failed review\'s round at the dispatch and at the start, once, on the last shard too', async (t) => {
  for (const shards of [2, 3]) {
    const b = await shardBench(t, { shards });
    await b.build();
    const reviewer = await b.reviewer();
    await b.build();
    assert.deepEqual(await counts(b), { rounds: 1, after: 0, runRounds: 1, failed: false });
    await b.send('SubagentStop', { ...reviewer, last_assistant_message: 'the review is done' });
    b.record('BLOCK');
    assert.equal((await seat(b)).stepped, true, `${shards} shards`);
    await b.build();
    assert.deepEqual(await counts(b), { rounds: 2, after: 1, runRounds: 2, failed: true });
    assert.equal((await seat(b)).stepped, false, 'the step is owed once');
    await b.build();
    assert.deepEqual(await counts(b), { rounds: 3, after: 1, runRounds: 3, failed: true }, 'a second fixer of the same BLOCK');
  }
});

test('the fix of a BLOCK before shard 2 is one failed round, and shard 2 after its approval adds none', async (t) => {
  const b = await shardBench(t);
  await b.build();
  await b.review('BLOCK');
  assert.equal((await seat(b)).stepped, true);
  await b.build();
  assert.deepEqual(await counts(b), { rounds: 2, after: 1, runRounds: 2, failed: true });
  await b.review('APPROVE');
  const next = await seat(b);
  assert.deepEqual([next.stepped, next.delivered], [false, false]);
  await b.build();
  assert.deepEqual(await counts(b), { rounds: 2, after: 1, runRounds: 2, failed: true });
});

test('a resume is a round as before while shards are left', async (t) => {
  const b = await shardBench(t);
  const agent = await b.build();
  await b.review('APPROVE');
  await b.dispatch({ role: 'orchestrator', phase: 'hypothesis' });
  assert.notEqual((await b.tool('SendMessage', { to: agent.agent_id, message: CLASS_LEVEL }))?.hookSpecificOutput?.permissionDecision, 'deny');
  assert.deepEqual(await counts(b), { rounds: 2, after: 1, runRounds: 2, failed: true });
});

for (const shards of [1, null]) {
  test(`a run with ${shards ? 'one planned shard' : 'no plan'}: the dispatch after its review steps up and says the work is delivered, as before`, async (t) => {
    const b = await shardBench(t, { shards });
    await b.build();
    await b.review('APPROVE');
    const next = await seat(b);
    assert.deepEqual([next.stepped, next.delivered], [true, true]);
  });
}

test('decisions that cannot be read leave the dispatch after a review as before', async (t) => {
  const b = await shardBench(t);
  await b.build();
  await b.review('APPROVE');
  await writeFile(join(b.ledger, 'decisions.jsonl'), '');
  assert.equal((await seat(b)).stepped, true);
});

test('a reviewer that ends with no verdict after the decisions were emptied and a later dispatch written still owes it', async (t) => {
  const b = await shardBench(t);
  await b.build();
  const reviewer = await b.reviewer();
  assert.equal((await b.run()).review_dispatched, true);
  await writeFile(join(b.ledger, 'decisions.jsonl'), '');
  await b.dispatch();
  await b.send('SubagentStop', { ...reviewer, last_assistant_message: 'I stopped early.' });
  assert.match(await b.call(FIXER, { model: 'sonnet' }) ?? '', BREAKER, 'no shard starts over it');
  const close = async () => (await b.shell('llm-orchestrator run close'))?.hookSpecificOutput ?? {};
  const held = await close();
  assert.equal(held.permissionDecision, 'deny');
  assert.match(held.permissionDecisionReason, /A reviewer of this run ended and no verdict was recorded/);
  const schema = JSON.parse(await readFile(new URL('../schemas/flow-ledger.schema.json', import.meta.url), 'utf8'));
  assert.deepEqual(validate({ ...schema.$defs.run, $defs: schema.$defs }, await b.run()), []);
  b.record('APPROVE');
  assert.doesNotMatch((await close()).permissionDecisionReason ?? '', /no verdict was recorded/);
});

for (const command of [['dispatch', '--dry-run'], ['strategy', 'decide', '--no-require']]) {
  test(`a class that came back is explored for the next planned shard, never for a declared --reopen: ${command[0]}`, async (t) => {
    const b = await shardBench(t);
    const learned = (...more) => {
      const run = b.cli(...command, '--task-type', 'FEATURE', '--phase', 'implementation', '--area', 'api-crud', '--role', 'llm-orchestrator:backend-fixer', '--complexity', 'SIMPLE', '--tags', 'rest,endpoint', '--task', 'task-2', '--json', ...more);
      assert.equal(run.status, 0, run.stderr);
      return JSON.parse(run.stdout).learning;
    };
    const spent = b.cli('budget', 'spend', '--tier', 'S', '--signature', 'FEATURE/implementation/api-crud', '--task', 'task-1');
    assert.equal(spent.status, 0, spent.stderr);
    await b.build();
    await b.review('APPROVE');
    assert.equal(learned().action, 'explore', 'shard 2 is a first round');
    assert.equal(learned('--reopen', '  ').action, 'explore', 'an empty reason declares nothing');
    const repair = learned('--reopen', 'a defect seen since');
    assert.deepEqual([repair.action, repair.budget_kind, repair.capture], ['normal', null, false]);
    assert.match(repair.reason, /a fix round over delivered work/);
  });
}

test('an explore dispatch that says --reopen reopens nothing: it reads the next planned shard as before', async (t) => {
  const b = await shardBench(t);
  await b.build();
  await b.review('APPROVE');
  const answer = (...args) => {
    const run = b.cli(...args, '--task-type', 'BUG_FIX', '--role', 'explore', '--json');
    assert.equal(run.status, 0, run.stderr);
    return JSON.parse(run.stdout);
  };
  for (const phase of ['explore', 'Explore']) {
    const seat = (...more) => {
      const { decided, learning, dispatch } = answer('dispatch', '--area', 'none', '--phase', phase, '--dry-run', ...more);
      return { decided, learning, pair: dispatch.routed_pair, model: dispatch.model };
    };
    const plain = seat();
    assert.doesNotMatch(plain.decided.join(' '), /one tier up/);
    assert.deepEqual(seat('--reopen', 'a defect seen since'), plain);
    assert.equal(answer('strategy', 'decide', '--no-require', '--phase', phase, '--reopen', 'a defect seen since').step_up, 0);
  }
});
