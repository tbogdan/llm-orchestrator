// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// A start belongs to the unused dispatch whose brief its prompt carries, never to a weaker seat than one it owes, and one
// refusal names every step the start owes. Everything runs through the real `handleHook` (tests/fixtures/shard-bench.mjs).
import './state-preload.mjs';
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';

import { briefFirstLine, briefMarker } from '../lib/decisions.mjs';
import { ambiguousResumeFor, resumedReviewerFor } from '../lib/flow-gate.mjs';
import { context, denied } from './fixtures/gate-bench.mjs';
import { CLASS_LEVEL, FIXER, shardBench } from './fixtures/shard-bench.mjs';

const ALPHA = 'Shard alpha: the cart total\nFix the rounding in src/cart.mjs.\n';
const BETA = 'Shard beta: the invoice total\nFix the rounding in src/invoice.mjs.\n';
const GAMMA = 'Shard gamma: the tax total\nFix the rounding in src/tax.mjs.\n';
const TWIN = 'Shard alpha: the cart total\nFix the rounding in src/order.mjs.\n';
const strong = { family: 'opus', tier: 'X' };
const weak = { family: 'sonnet', tier: 'S' };
const weakest = { family: 'haiku', tier: 'W' };
const NO_BRIEF = /^Subagent not started: the `dispatch` for \S+ this start goes to has a brief \(--brief-file\), and this prompt does not carry it\. /;
const OWES_OPUS = /printed "opus"/;
/** The way out a `model` refusal ends with when the call names a model: the user's own request for it. Regex source; `name` is the model it says. */
const askedFor = (name) => ` If the user asked for "${name}", run \`[^\`]+ dispatch \\.\\.\\. --user-model "${name}"\` for this role instead; that start waits until the user's own words name the model\\.`;
const used = async (b) => ((await b.run()).used_dispatches ?? []).length;
const ITS_START = 'then start it with what that dispatch prints: its model (the `model` parameter of the subagent call) and, when it has a brief, its marker line';
/** The refusal of a start with no open dispatch of its role, whole. The command is read from the text. */
const spentText = (text, codex) => {
  const cli = text.match(/Run `([^`]+) dispatch`/)?.[1];
  return `Subagent not started: no \`dispatch\` for \`${codex ? 'backend-fixer' : FIXER}\` seats a start any more, so this start has none behind it (one dispatch pays for one start). `
    + `Run \`${cli} dispatch\` for this role again (with \`--brief-file <path>\` when this start has a brief), ${ITS_START} in the prompt.`;
};

for (const codex of [false, true]) {
  for (const order of ['first', 'last']) {
    test(`two parallel starts of one role each take the dispatch of their own brief, the ${order} one first (${codex ? 'Codex' : 'Claude Code'})`, async (t) => {
      const b = await shardBench(t, { codex });
      const markers = [await b.dispatch({ brief: ALPHA }), await b.dispatch({ brief: BETA })];
      if (order === 'last') markers.reverse();
      for (const marker of markers) assert.equal(await b.call(FIXER, { model: 'sonnet', prompt: marker }), null);
      assert.equal(await used(b), 2);
    });
  }
}

for (const order of ['weaker first', 'stronger first']) {
  test(`parallel starts routed to different models start in either order: ${order}`, async (t) => {
    const b = await shardBench(t);
    const starts = [
      { model: 'sonnet', prompt: await b.dispatch({ ...weak, brief: ALPHA }) },
      { model: 'opus', prompt: await b.dispatch({ ...strong, brief: BETA }) },
    ];
    if (order === 'stronger first') starts.reverse();
    for (const start of starts) assert.equal(await b.call(FIXER, start), null);
    assert.equal(await used(b), 2);
  });
}

test('real dispatches of two briefs routed apart by their area each seat their own start, the weaker first', async (t) => {
  const b = await shardBench(t);
  const seats = [];
  for (const [name, text, area] of [['alpha.md', ALPHA, 'none'], ['beta.md', BETA, 'security']]) {
    await writeFile(join(b.project, name), text);
    seats.push(await b.routed('--task-type', 'BUG_FIX', '--phase', 'fix', '--role', 'backend-fixer', '--area', area, '--brief-file', name));
  }
  for (const { family, brief } of seats) assert.equal(await b.call(FIXER, { model: family, prompt: brief.marker }), null, `${family} starts`);
  assert.equal(await used(b), 2);
});

test('the stronger dispatch a weaker start leaves unused is owed at the close', async (t) => {
  const b = await shardBench(t);
  const alpha = await b.dispatch({ ...weak, brief: ALPHA });
  await b.dispatch({ ...strong, brief: BETA });
  assert.equal(await b.call(FIXER, { model: 'sonnet', prompt: alpha }), null);
  const starts = (await readFile(join(b.ledger, 'decisions.jsonl'), 'utf8')).trim().split('\n').map((line) => JSON.parse(line));
  const [first, second] = starts.filter(({ kind }) => kind === 'dispatch');
  const started = starts.filter(({ kind }) => kind === 'start').map(({ dispatch }) => dispatch);
  assert.deepEqual([started.includes(first.id), started.includes(second.id)], [true, false]);
});

test('the first line pairs a start as the marker does; with one first line for two briefs the marker decides', async (t) => {
  const b = await shardBench(t);
  await b.dispatch({ ...weak, brief: ALPHA });
  await b.dispatch({ ...strong, brief: BETA });
  assert.equal(await b.call(FIXER, { model: 'sonnet', prompt: ALPHA }), null);
  const c = await shardBench(t);
  await c.dispatch({ ...weak, brief: ALPHA });
  await c.dispatch({ ...strong, brief: TWIN });
  const marker = JSON.parse((await readFile(join(c.ledger, 'decisions.jsonl'), 'utf8')).trim().split('\n')[0]).brief.marker;
  assert.equal(await c.call(FIXER, { model: 'sonnet', prompt: `${ALPHA}${marker}` }), null);
});

test('a prompt that carries no brief, and one whose brief a start already used, are refused', async (t) => {
  const b = await shardBench(t);
  const alpha = await b.dispatch({ brief: ALPHA });
  await b.dispatch({ brief: BETA });
  assert.match(await b.call(FIXER, { model: 'sonnet', prompt: 'fix it' }) ?? '', NO_BRIEF);
  assert.equal(await b.call(FIXER, { model: 'sonnet', prompt: alpha }), null);
  assert.match(await b.call(FIXER, { model: 'sonnet', prompt: alpha }) ?? '', NO_BRIEF);
  assert.equal(await used(b), 1);
});

test('after a step up the same brief never seats the weaker model', async (t) => {
  const b = await shardBench(t);
  const alpha = await b.dispatch({ ...weak, brief: ALPHA });
  await b.dispatch({ ...strong, brief: ALPHA });
  const refused = await b.call(FIXER, { model: 'sonnet', prompt: alpha });
  assert.match(refused ?? '', OWES_OPUS);
  assert.equal(await b.call(FIXER, { model: 'opus', prompt: alpha }), null);
});

test('a later dispatch of the same brief that declined the upgrade answers the stronger one', async (t) => {
  const b = await shardBench(t);
  await b.dispatch({ ...strong, brief: ALPHA });
  const alpha = await b.dispatch({ ...weak, brief: ALPHA, declined: true });
  assert.equal(await b.call(FIXER, { model: 'sonnet', prompt: alpha }), null);
});

test('a stale weaker dispatch with its own brief seats no start over a BLOCK or a --reopen recorded since', async (t) => {
  const b = await shardBench(t);
  await b.build();
  const alpha = await b.dispatch({ ...weak, brief: ALPHA });
  await b.review('BLOCK');
  const beta = await b.dispatch({ ...strong, brief: BETA });
  assert.match(await b.call(FIXER, { model: 'sonnet', prompt: alpha }) ?? '', OWES_OPUS);
  assert.equal(await b.call(FIXER, { model: 'opus', prompt: beta }), null);

  const c = await shardBench(t);
  const early = await c.dispatch({ ...weak, brief: ALPHA });
  await c.dispatch({ ...strong, brief: BETA, reopen: true });
  assert.match(await c.call(FIXER, { model: 'sonnet', prompt: early }) ?? '', OWES_OPUS);
});

test('a prompt that carries both markers belongs to the stronger dispatch', async (t) => {
  for (const reversed of [false, true]) {
    const b = await shardBench(t);
    const rows = [{ ...weak, brief: ALPHA }, { ...strong, brief: BETA }];
    if (reversed) rows.reverse();
    const prompt = [await b.dispatch(rows[0]), await b.dispatch(rows[1])].join('\n');
    assert.match(await b.call(FIXER, { model: 'sonnet', prompt }) ?? '', OWES_OPUS);
    assert.equal(await b.call(FIXER, { model: 'opus', prompt }), null);
  }
});

test('a call whose prompt cannot be read takes the latest dispatch of its model, as before', async (t) => {
  const b = await shardBench(t);
  await b.dispatch({ ...weak, brief: ALPHA });
  await b.dispatch({ ...weak, brief: BETA });
  const answer = await b.tool('Agent', { subagent_type: FIXER, description: 'shard', model: 'sonnet' });
  assert.notEqual(answer?.hookSpecificOutput?.permissionDecision, 'deny');
  assert.equal(await used(b), 1);
});

test('with enforcement off the start uses the dispatch of its brief too', async (t) => {
  const b = await shardBench(t, { enforce: false });
  const alpha = await b.dispatch({ brief: ALPHA });
  await b.dispatch({ brief: BETA });
  await b.start(FIXER, { model: 'sonnet', prompt: alpha });
  const rows = (await readFile(join(b.ledger, 'decisions.jsonl'), 'utf8')).trim().split('\n').map((line) => JSON.parse(line));
  assert.equal(rows.find(({ kind }) => kind === 'start').dispatch, rows.find(({ kind }) => kind === 'dispatch').id);
});

// ------------------------------------------------------------------ one refusal names every step
test('a start that owes the debugging skill, the request file and the brief is told all three at once, and starts once they are met', async (t) => {
  const b = await shardBench(t, { debugging: false });
  const first = await b.dispatch();
  assert.equal(first, null);
  await b.work(await b.start(FIXER, { model: 'sonnet' }));
  const marker = await b.dispatch({ brief: BETA });
  const before = await b.run();
  const refused = await b.call(FIXER, { model: 'sonnet', prompt: 'fix it', request: false });
  assert.match(refused ?? '', /systematic-debugging/);
  assert.ok(refused.includes(b.requestFile), 'the request file');
  assert.match(refused, /\n- brief: /);
  assert.deepEqual((await b.run()).used_dispatches, before.used_dispatches, 'reading what is owed uses no dispatch');
  await b.tool('Skill', { skill: 'superpowers:systematic-debugging' });
  assert.equal(await b.call(FIXER, { model: 'sonnet', prompt: marker }), null);
});

test('the request refusal lists the model and the brief of the dispatch, or the delivered work alone', async (t) => {
  const b = await shardBench(t);
  await b.dispatch({ ...strong, brief: ALPHA });
  const refused = await b.call(FIXER, { model: 'sonnet', prompt: 'fix it', request: false });
  assert.ok(refused?.includes(b.requestFile));
  assert.match(refused, /\n- model, as the dispatches for this role stand now: start it with model "opus"/);
  assert.match(refused, /\n- brief: /);

  const c = await shardBench(t, { shards: 1 });
  await c.build();
  await c.review('APPROVE');
  // Its own dispatch is used; one of another role still pays for a start.
  await c.dispatch({ role: 'frontend-fixer' });
  const again = await c.call(FIXER, { model: 'sonnet', prompt: 'fix it' });
  assert.match(again ?? '', /fix-loop breaker/);
  assert.match(again, /\n- approved: .*--reopen "<reason>"/);
  assert.doesNotMatch(again, /\n- (model|brief)/);
});

// ------------------------------------------------------------------ a superseded dispatch seats no start
const rowsOf = async (b) => (await readFile(join(b.ledger, 'decisions.jsonl'), 'utf8')).trim().split('\n').map((line) => JSON.parse(line));
/** The implementer dispatch each start used, as its place among the implementer dispatches (from 0). */
const seats = async (b) => {
  const rows = await rowsOf(b);
  const ids = rows.filter(({ kind, role }) => kind === 'dispatch' && role === 'backend-fixer').map(({ id }) => id);
  return rows.filter(({ kind, dispatch }) => kind === 'start' && ids.includes(dispatch)).map(({ dispatch }) => ids.indexOf(dispatch));
};
/** A call whose prompt the gate cannot read: only its model, if the harness gives one, says which dispatch it means. */
const unread = async (b, codex, model) => (codex
  ? await b.tool('spawn_agent', { agent_type: 'backend-fixer' })
  : await b.tool('Agent', { subagent_type: FIXER, description: 'shard', model }))?.hookSpecificOutput ?? {};
const REPLACED = /seats no start any more: a later `dispatch` of the same brief has a stronger route, printed "opus" \(tier X\), and replaced it/;

for (const codex of [false, true]) {
  const shape = codex ? 'Codex' : 'Claude Code';
  for (const between of ['nothing', 'APPROVE', 'BLOCK']) {
    test(`a dispatch that a stronger one of its brief replaced seats no start, with ${between} recorded since; a new dispatch does (${shape})`, async (t) => {
      const b = await shardBench(t, { codex });
      const alpha = await b.dispatch({ ...weak, brief: ALPHA });
      await b.dispatch({ ...strong, brief: ALPHA });
      await b.work(await b.start(FIXER, { model: 'opus', prompt: alpha }));
      assert.deepEqual(await seats(b), [1], 'the stronger one starts');
      if (between !== 'nothing') await b.review(between);

      const byBrief = await b.call(FIXER, { model: 'sonnet', prompt: alpha });
      assert.equal(byBrief, spentText(byBrief, codex), 'by the brief');
      const byModel = await unread(b, codex, 'sonnet');
      assert.equal(byModel.permissionDecision, 'deny', 'by the model alone');
      assert.equal(byModel.permissionDecisionReason, spentText(byModel.permissionDecisionReason, codex));
      assert.deepEqual(await seats(b), [1]);

      // A weaker dispatch recorded after the stronger one is a new decision.
      await b.dispatch({ ...weak, brief: ALPHA });
      assert.equal(await b.call(FIXER, { model: 'sonnet', prompt: alpha }), null);
      assert.deepEqual(await seats(b), [1, 2]);
    });
  }

  test(`a decline lets the weaker dispatches of its brief start, and a stronger one after it replaces them again (${shape})`, async (t) => {
    const b = await shardBench(t, { codex });
    const alpha = await b.dispatch({ ...weak, brief: ALPHA });
    await b.dispatch({ ...strong, brief: ALPHA });
    await b.dispatch({ ...weak, brief: ALPHA, declined: true });
    assert.equal(await b.call(FIXER, { model: 'sonnet', prompt: alpha }), null);
    assert.deepEqual(await seats(b), [2]);

    const c = await shardBench(t, { codex });
    await c.dispatch({ ...weak, brief: ALPHA });
    await c.dispatch({ ...weak, brief: ALPHA, declined: true });
    await c.dispatch({ ...strong, brief: ALPHA });
    assert.equal(await c.call(FIXER, { model: 'opus', prompt: alpha }), null);
    const refused = await c.call(FIXER, { model: 'sonnet', prompt: alpha });
    assert.equal(refused, spentText(refused, codex));
    assert.deepEqual(await seats(c), [2]);
  });

  test(`a declined dispatch that a start used still answers the stronger one before it (${shape})`, async (t) => {
    const b = await shardBench(t, { codex });
    const alpha = await b.dispatch({ ...strong, brief: ALPHA });
    await b.dispatch({ ...weak, brief: ALPHA, declined: true });
    assert.equal(await b.call(FIXER, { model: 'sonnet', prompt: alpha }), null);
    await b.dispatch({ ...weak, brief: ALPHA });
    assert.equal(await b.call(FIXER, { model: 'sonnet', prompt: alpha }), null);
    assert.deepEqual(await seats(b), [1, 2]);
  });

  test(`the weaker dispatch of another brief, and one with no brief, are not replaced (${shape})`, async (t) => {
    const b = await shardBench(t, { codex });
    const alpha = await b.dispatch({ ...weak, brief: ALPHA });
    const beta = await b.dispatch({ ...strong, brief: BETA });
    assert.equal(await b.call(FIXER, { model: 'opus', prompt: beta }), null);
    assert.equal(await b.call(FIXER, { model: 'sonnet', prompt: alpha }), null);
    assert.deepEqual(await seats(b), [1, 0]);

    const c = await shardBench(t, { codex });
    await c.dispatch(weak);
    await c.dispatch(strong);
    assert.equal(await c.call(FIXER, { model: 'opus' }), null);
    assert.equal(await c.call(FIXER, { model: 'sonnet' }), null);
    assert.deepEqual(await seats(c), [1, 0]);
  });
}

test('while the stronger dispatch still waits, a call for the replaced one is told to start that one', async (t) => {
  const b = await shardBench(t);
  await b.dispatch({ ...weak, brief: ALPHA });
  await b.dispatch({ ...strong, brief: ALPHA });
  const { permissionDecisionReason: refused = '' } = await unread(b, false, 'sonnet');
  assert.match(refused, REPLACED);
  assert.match(refused, /and replaced it\. Start it with model "opus" \(the `model` parameter of the subagent call\)\.$/);
  assert.equal((await unread(b, false, 'opus')).permissionDecision, undefined);
  assert.deepEqual(await seats(b), [1]);
});

test('the request refusal names a new dispatch when a replaced one is all that is left, and calls none used', async (t) => {
  const b = await shardBench(t);
  const alpha = await b.dispatch({ ...weak, brief: ALPHA });
  await b.dispatch({ ...strong, brief: ALPHA });
  assert.equal(await b.call(FIXER, { model: 'opus', prompt: alpha }), null);
  const refused = await b.call(FIXER, { model: 'sonnet', prompt: alpha, request: false });
  assert.ok(refused?.includes(b.requestFile));
  assert.match(refused, /\n- model, as the dispatches for this role stand now: none seats a start, so run/);
  assert.doesNotMatch(refused, /replaced|is used/);
});

test('with enforcement off a start uses no replaced dispatch and still goes ahead', async (t) => {
  const b = await shardBench(t, { enforce: false });
  const alpha = await b.dispatch({ ...weak, brief: ALPHA });
  await b.dispatch({ ...strong, brief: ALPHA });
  await b.start(FIXER, { model: 'opus', prompt: alpha });
  await b.start(FIXER, { model: 'sonnet', prompt: alpha });
  assert.deepEqual(await seats(b), [1]);
});

// ------------------------------------------------------------------ a model refusal names one step, and that step starts
/** Tools and calls only Claude Code has: no text for a Codex event names one. */
const CLAUDE_ONLY = ['SendMessage', 'Agent tool', 'Agent call'];
const saysNoClaudeTool = (text) => { for (const name of CLAUDE_ONLY) assert.ok(!text?.includes(name), `"${name}" on Codex: ${text}`); };
/**
 * One start in either hook shape: the refusal, or null. A null `model` is a call with none, a null `prompt` one the gate cannot
 * read. No refusal of a Codex start, in any row or in the property, names the tool only Claude Code has.
 */
const startOn = async (b, codex, model, prompt, { request = true } = {}) => {
  const text = prompt === null ? null : `${request ? `Read ${b.requestFile} first. ` : ''}${prompt}`;
  const named = model === null ? {} : { model };
  const refused = denied(codex
    ? await b.tool('spawn_agent', { ...(text === null ? {} : { message: text }), agent_type: 'backend-fixer', ...named })
    : await b.tool('Agent', { subagent_type: FIXER, description: 'shard', ...(text === null ? {} : { prompt: text }), ...named }));
  if (codex) saysNoClaudeTool(refused);
  return refused;
};
const ALSO = '\nAlso owed before this start:\n';

/** What the gate says to a Codex `send_input`: its refusal, or its note. */
const resumeOnCodex = async (b, id) => {
  const output = await b.tool('send_input', { id, message: 'one more case fails: fix it' });
  return denied(output) ?? context(output);
};
/** Each resume text, as a Codex event gets it: what it must say, and how it comes about. */
const RESUMES = {
  'an implementer that owes a fix round': [/This message resumes an implementer, so it is that round/, async (t) => {
    const b = await shardBench(t, { codex: true, debugging: false });
    const agent = await b.build();
    await b.review('BLOCK');
    return resumeOnCodex(b, agent.agent_id);
  }],
  'a reviewer by its id': [/^This message resumes a reviewer\. /, async (t) => {
    const b = await shardBench(t, { codex: true });
    await b.build();
    return resumeOnCodex(b, (await b.reviewer()).agent_id);
  }],
  // Not reached through the gate: it needs a reviewer name from the start call's `name`, a field of Claude Code's call.
  'a reviewer by a name tied to no agent, rendered directly': [/^This message resumes a reviewer by a name /, () => resumedReviewerFor('llm-orchestrator', { known: false })],
  'a type two implementers share, no round owed': [/^This message names an agent type .* no round is counted\. .*by the name its start gave it\.$/, async (t) => {
    const b = await shardBench(t, { codex: true });
    await b.build();
    await b.build();
    return resumeOnCodex(b, 'backend-fixer');
  }],
  'a type two implementers share, a round owed': [/ This message names an agent type .* counts as a fix round all the same\. .*by the name its start gave it\. It is that round/, async (t) => {
    const b = await shardBench(t, { codex: true, debugging: false });
    // Both start before either changes a file: a start after a change is a later round, held for the skill.
    for (let index = 0; index < 2; index += 1) await b.dispatch();
    const agents = [await b.start(FIXER), await b.start(FIXER)];
    for (const agent of agents) await b.work(agent);
    await b.review('BLOCK');
    const text = await resumeOnCodex(b, 'backend-fixer');
    assert.ok(text.includes(ambiguousResumeFor({ counted: true })), text);
    return text;
  }],
};
for (const [what, [says, render]] of Object.entries(RESUMES)) {
  test(`t684: a Codex resume text names no tool that only Claude Code has: ${what}`, async (t) => {
    const text = await render(t);
    saysNoClaudeTool(text);
    assert.match(text, says);
  });
}
const MODEL_LINE = '- model, as the dispatches for this role stand now: ';
const FIRST_LINE = 'its first line unchanged';
/**
 * The one next step a model refusal names, read from its text alone: from its own text, or with `also` from its line of the
 * "Also owed" list. `model`, and the `marker` of the brief the step needs (`FIRST_LINE` for one with none); no model for a new
 * `dispatch`.
 */
const stepOf = (refused, { also = false } = {}) => {
  const [main, list = ''] = String(refused).split(ALSO);
  const said = also ? list.split('\n').find((line) => line.startsWith(MODEL_LINE)) ?? '' : main;
  const models = [...new Set([...said.matchAll(/\bstart (?:it|it again) with model "(\w+)"|\bstart the "(\w+)" one first/gi)].map((found) => found[1] ?? found[2]))];
  const anew = /\brun `[^`]*dispatch` for (?:it|this role) again/i.test(said);
  assert.equal(models.length + Number(anew), 1, `one next step, in: ${refused}`);
  const own = said.match(/, with its own brief \((?:its marker line `([^`]+)`|(its first line unchanged)) in the prompt\)/);
  return { model: models[0] ?? null, marker: own?.[1] ?? own?.[2] ?? null, first: /" one first/.test(said) };
};
const NOT_REPLACED = /seats no start any more|replaced/;
/** Closed claims a refusal made that were false in some state; the last three spoke of a step or a dispatch no trial had shown. */
const FALSE_CLAIMS = ['that no start used yet', 'seats this start only', 'only while no stronger-routed', 'the last `dispatch`', 'carries neither', 'the one its dispatch printed', 'To stay below the upgrade', "never below the run's area", 'another route', 'belongs to that dispatch', 'its dispatch'];
const claimsNothingFalse = (text, told = '') => { for (const claim of FALSE_CLAIMS) assert.ok(!text.includes(claim), `"${claim}" in: ${text}\n${told}`); };
/** The refusal of a start on `model`, with its step checked in both places a refusal names it. */
const refusedWith = async (b, codex, model, prompt, step) => {
  const refused = await startOn(b, codex, model, prompt);
  assert.ok(refused, 'refused');
  assert.deepEqual(stepOf(refused), step, refused);
  const behind = await startOn(b, codex, model, prompt, { request: false });
  assert.ok(behind?.includes(b.requestFile), 'the request file comes first');
  assert.deepEqual(stepOf(behind, { also: true }), step, behind);
  return { refused, behind };
};

for (const codex of [false, true]) {
  const shape = codex ? 'Codex' : 'Claude Code';
  for (const blocked of [false, true]) {
    test(`a start behind a stronger dispatch is told to start that one first, not its own model again: ${blocked ? 'a BLOCK and another brief' : 'no brief'} (${shape})`, async (t) => {
      const b = await shardBench(t, { codex });
      if (blocked) await b.build();
      await b.dispatch({ ...weakest, brief: ALPHA });
      const alpha = await b.dispatch({ ...weak, brief: ALPHA });
      if (blocked) await b.review('BLOCK');
      const beta = await b.dispatch({ ...strong, ...(blocked ? { brief: BETA } : {}) });
      const { refused, behind } = await refusedWith(b, codex, 'sonnet', alpha, { model: 'opus', marker: beta, first: true });
      for (const text of [refused, behind]) assert.doesNotMatch(text, NOT_REPLACED);
      assert.doesNotMatch(behind, /\n- brief: /, 'the brief it names is the other dispatch\'s, not one for this prompt');
      assert.equal(await startOn(b, codex, 'opus', beta ?? alpha), null);
      assert.equal(await startOn(b, codex, 'sonnet', alpha), null);
      assert.deepEqual((await seats(b)).slice(-2), blocked ? [3, 2] : [2, 1]);
    });

    test(`an open dispatch of the call's model is not called replaced because another one was: ${blocked ? 'a BLOCK and two briefs' : 'no brief'} (${shape})`, async (t) => {
      const b = await shardBench(t, { codex });
      const alpha = await b.dispatch({ ...weak, brief: ALPHA });
      await b.dispatch({ ...strong, brief: ALPHA });
      await b.work(await b.start(FIXER, { model: 'opus', prompt: alpha }));
      const own = await b.dispatch({ ...weak, ...(blocked ? { brief: BETA } : {}) }) ?? 'fix it';
      if (blocked) await b.review('BLOCK');
      const other = await b.dispatch({ ...strong, ...(blocked ? { brief: GAMMA } : {}) });
      const { refused, behind } = await refusedWith(b, codex, 'sonnet', own, { model: 'opus', marker: other, first: true });
      for (const text of [refused, behind]) assert.doesNotMatch(text, NOT_REPLACED);
      assert.equal(await startOn(b, codex, 'opus', other ?? own), null);
      assert.equal(await startOn(b, codex, 'sonnet', own), null);
      assert.deepEqual(await seats(b), [1, 3, 2]);
    });
  }

  test(`a start whose dispatch a waiting stronger one replaced is told that one's model; once it is used, a new dispatch (${shape})`, async (t) => {
    const b = await shardBench(t, { codex });
    const alpha = await b.dispatch({ ...weak, brief: ALPHA });
    await b.dispatch({ ...strong, brief: ALPHA });
    const waiting = await refusedWith(b, codex, 'sonnet', alpha, { model: 'opus', marker: null, first: false });
    assert.match(waiting.refused, REPLACED);
    assert.equal(await startOn(b, codex, 'opus', alpha), null);
    const spent = await refusedWith(b, codex, 'sonnet', alpha, { model: null, marker: null, first: false });
    assert.equal(spent.refused, spentText(spent.refused, codex));
    assert.doesNotMatch(spent.behind, NOT_REPLACED);
    await b.dispatch({ ...weak, brief: ALPHA });
    assert.equal(await startOn(b, codex, 'sonnet', alpha), null);
    assert.deepEqual(await seats(b), [1, 2]);
  });

  test(`a stronger dispatch from before a brief's last decline does not replace the declined one's equals (${shape})`, async (t) => {
    const b = await shardBench(t, { codex });
    const alpha = await b.dispatch({ ...weak, brief: ALPHA });
    await b.dispatch({ ...strong, brief: ALPHA });
    await b.dispatch({ ...weak, brief: ALPHA, declined: true });
    for (const model of ['sonnet', 'opus', 'sonnet']) assert.equal(await startOn(b, codex, model, alpha), null);
    assert.deepEqual(await seats(b), [2, 1, 0]);
  });

  test(`the step named is one that starts when the latest dispatch is not: an earlier stronger one of its brief, or one with no brief (${shape})`, async (t) => {
    const b = await shardBench(t, { codex });
    const alpha = await b.dispatch({ ...strong, brief: ALPHA });
    await b.dispatch({ ...weak, brief: ALPHA });
    await refusedWith(b, codex, 'haiku', BETA, { model: 'opus', marker: alpha, first: false });
    assert.equal(await startOn(b, codex, 'opus', alpha), null);
    assert.deepEqual(await seats(b), [0]);

    const c = await shardBench(t, { codex });
    await c.dispatch(strong);
    await c.dispatch({ ...weak, brief: ALPHA });
    const { refused } = await refusedWith(c, codex, 'haiku', 'fix it', { model: 'opus', marker: null, first: false });
    assert.match(refused, /still seats a start printed model "haiku": one of them printed "opus"/);
    assert.equal(await startOn(c, codex, 'opus', 'fix it'), null);
    assert.deepEqual(await seats(c), [0]);
  });
}

// ------------------------------------------------------------------ every sentence of a refusal is true where it is printed
for (const codex of [false, true]) {
  const shape = codex ? 'Codex' : 'Claude Code';
  test(`M1: with its dispatch replaced and the stronger one used, a start is told of the unrelated open one, and no unused dispatch is denied (${shape})`, async (t) => {
    const b = await shardBench(t, { codex });
    await b.dispatch(weakest);
    const alpha = await b.dispatch({ ...weak, brief: ALPHA });
    await b.dispatch({ ...strong, brief: ALPHA });
    assert.equal(await startOn(b, codex, 'opus', alpha), null);
    const { refused, behind } = await refusedWith(b, codex, 'sonnet', alpha, { model: 'haiku', marker: null, first: false });
    assert.match(refused, new RegExp(`${/that still seats a start printed model "sonnet": the latest of them printed "haiku", and this call passes "sonnet"\. Starting another model than the router chose is a silent override\. Start it again with model "haiku" \(the `model` parameter of the subagent call\)\./.source}${askedFor('sonnet')}$`));
    assert.match(behind, /\n- model, as the dispatches for this role stand now: start it with model "haiku" \(the `model` parameter of the subagent call\)\.(\n|$)/);
    for (const text of [refused, behind]) claimsNothingFalse(text);
  });

  test(`M2: a plain later dispatch of the same brief on the call's model seats the start the carried brief refused (${shape})`, async (t) => {
    const b = await shardBench(t, { codex });
    const alpha = await b.dispatch({ ...weak, brief: ALPHA });
    const { refused } = await refusedWith(b, codex, 'opus', alpha, { model: 'sonnet', marker: null, first: false });
    assert.match(refused, new RegExp(`${/this prompt carries the brief of the `dispatch` for \S+ that printed "sonnet" \(tier S\), and this call passes "opus"\. Start it with model "sonnet" \(the `model` parameter of the subagent call\)\./.source}${askedFor('opus')}$`));
    claimsNothingFalse(refused);
    await b.dispatch({ ...strong, brief: ALPHA });
    assert.equal(await startOn(b, codex, 'opus', alpha), null);
    assert.deepEqual(await seats(b), [1]);
  });

  test(`M5: the brief refusal speaks of the dispatch the start goes to, which is not always the last one (${shape})`, async (t) => {
    const b = await shardBench(t, { codex });
    const alpha = await b.dispatch({ ...strong, brief: ALPHA });
    await b.dispatch(weak);
    const refused = await startOn(b, codex, 'opus', 'fix it');
    assert.match(refused ?? '', NO_BRIEF);
    assert.match(refused, /Paste the marker line that dispatch printed into the prompt \(a brief with no marker line: its first line, unchanged\) and start the subagent again; the model is checked again with the brief in the prompt\. For a different brief, run its own `dispatch --brief-file <path>`\./);
    claimsNothingFalse(refused);
    const behind = await startOn(b, codex, 'opus', 'fix it', { request: false });
    assert.match(behind ?? '', /\n- brief: .*marker line.*\(no marker line: the brief's first line, unchanged\)\.(\n|$)/);
    claimsNothingFalse(behind);
    assert.equal(await startOn(b, codex, 'opus', alpha), null);
    assert.deepEqual(await seats(b), [0]);
  });

  test(`a start behind a stronger dispatch is told both texts of the same step, and an earlier one as strong as the latest needs no turn (${shape})`, async (t) => {
    const b = await shardBench(t, { codex });
    await b.dispatch(weak);
    await b.dispatch(strong);
    const { refused, behind } = await refusedWith(b, codex, 'sonnet', 'fix it', { model: 'opus', marker: null, first: true });
    assert.match(refused, /^Subagent not started: the latest `dispatch` for \S+ that still seats a start printed "opus" \(tier X\), a stronger route than the one this call's model matches\. Start the "opus" one first \(the `model` parameter of the subagent call: "opus"\), then start this one again\.$/);
    assert.match(behind, /\n- model, as the dispatches for this role stand now: start the "opus" one first \(the `model` parameter of the subagent call: "opus"\), then start this one again\.(\n|$)/);
    // sonnet, opus, haiku: the route of the sonnet one is not weaker than the latest open one's, so it starts while opus waits.
    await b.dispatch(weakest);
    assert.equal(await startOn(b, codex, 'sonnet', 'fix it'), null);
    assert.deepEqual(await seats(b), [0]);
  });

  test(`a known gap: after haiku, sonnet and haiku on one brief, a haiku start with no brief owes the brief, then one other model (${shape})`, async (t) => {
    const b = await shardBench(t, { codex });
    const alpha = await b.dispatch({ ...weakest, brief: ALPHA });
    await b.dispatch({ ...weak, brief: ALPHA });
    await b.dispatch({ ...weakest, brief: ALPHA });
    assert.match(await startOn(b, codex, 'haiku', 'fix it') ?? '', NO_BRIEF);
    await refusedWith(b, codex, 'haiku', alpha, { model: 'sonnet', marker: null, first: false });
    assert.equal(await startOn(b, codex, 'sonnet', alpha), null);
    assert.deepEqual(await seats(b), [1]);
  });
}

for (const codex of [false, true]) {
  test(`after an APPROVE the start belongs to the --reopen dispatch: no brief of the one it leaves is owed, and the new one's is (${codex ? 'Codex' : 'Claude Code'})`, async (t) => {
    const b = await shardBench(t, { codex, shards: 1 });
    await b.build();
    // With no APPROVE the brief is owed, in both places.
    await b.dispatch({ role: 'orchestrator', phase: 'hypothesis' });
    const open = await b.dispatch({ brief: ALPHA });
    assert.match(await startOn(b, codex, 'sonnet', CLASS_LEVEL) ?? '', NO_BRIEF);
    assert.match(await startOn(b, codex, 'sonnet', CLASS_LEVEL, { request: false }) ?? '', /\n- brief: /);

    await b.review('APPROVE');
    for (const model of ['sonnet', 'opus']) {
      const refused = await startOn(b, codex, model, CLASS_LEVEL);
      assert.match(refused ?? '', /^Subagent not started: this run recorded an APPROVE that stands/, model);
      assert.doesNotMatch(refused, /\n- (model|brief)/, model);
      const behind = await startOn(b, codex, model, CLASS_LEVEL, { request: false });
      assert.match(behind ?? '', /\n- approved: /, model);
      assert.doesNotMatch(behind, /\n- (model|brief)/, model);
    }

    const beta = await b.dispatch({ brief: BETA, reopen: true });
    for (const prompt of [CLASS_LEVEL, `${CLASS_LEVEL}\n${GAMMA}`]) assert.match(await startOn(b, codex, 'sonnet', prompt) ?? '', NO_BRIEF, 'the brief of the --reopen dispatch is owed');
    assert.notEqual(beta, open);
    assert.equal(await startOn(b, codex, 'sonnet', `${CLASS_LEVEL}\n${beta}`), null);
    assert.deepEqual((await seats(b)).at(-1), 2, 'the start uses the --reopen dispatch');
  });
}

// ------------------------------------------------------------------ one text per state, and no result promised for a step nothing tried
/** What the approved refusal and its line of the list ask for, whole. */
const REOPEN = new RegExp(`run \`[^\`]+ dispatch \\.\\.\\. --reopen "<reason>"\` for this role, ${ITS_START.replace(/[()]/g, '\\$&')} \\(none printed: the brief's first line\\) as the only marker line in the prompt\\. The model and the brief are checked again at that start\\.`);

for (const codex of [false, true]) {
  const shape = codex ? 'Codex' : 'Claude Code';
  test(`R1: with no open dispatch one text answers every start, whatever its prompt carries (${shape})`, async (t) => {
    const b = await shardBench(t, { codex });
    const alpha = await b.dispatch({ ...weakest, brief: ALPHA });
    await b.dispatch({ ...weak, brief: ALPHA });
    assert.equal(await startOn(b, codex, 'sonnet', alpha), null);
    for (const [model, prompt] of [['sonnet', briefMarker(BETA)], ['sonnet', 'fix it'], ['haiku', alpha], ['opus', 'fix it']]) {
      const refused = await startOn(b, codex, model, prompt) ?? '';
      assert.equal(refused, spentText(refused, codex), `${model}, ${prompt}`);
    }
  });

  test(`t681: a start with no model and no known default is held for a printed haiku only (${shape})`, async (t) => {
    for (const [row, held] of [[weakest, true], [weak, false], [strong, false]]) {
      const b = await shardBench(t, { codex });
      await b.dispatch(row);
      const refused = await startOn(b, codex, null, 'fix it');
      assert.equal(refused !== null, held, `${row.family}: ${refused}`);
      if (held) assert.match(refused, /of them printed "haiku", and this call passes no model, so it runs the harness default/);
    }
  });

  test(`t675: a haiku start with no brief, after sonnet and opus on one brief and the opus start, is told of no brief and no replaced dispatch (${shape})`, async (t) => {
    const b = await shardBench(t, { codex });
    const alpha = await b.dispatch({ ...weak, brief: ALPHA });
    await b.dispatch({ ...strong, brief: ALPHA });
    assert.equal(await startOn(b, codex, 'opus', alpha), null);
    const refused = await startOn(b, codex, 'haiku', 'fix it') ?? '';
    assert.equal(refused, spentText(refused, codex));
    const behind = await startOn(b, codex, 'haiku', 'fix it', { request: false });
    assert.match(behind ?? '', /\n- model, as the dispatches for this role stand now: none seats a start, so run `[^`]+ dispatch` for it again and start it with what that dispatch prints: its model \(the `model` parameter of the subagent call\) and, when it has a brief, its marker line in the prompt\.$/);
  });

  test(`t673: the refusal of a carried brief names one step, not a weaker route that is refused again (${shape})`, async (t) => {
    const b = await shardBench(t, { codex });
    const alpha = await b.dispatch({ ...strong, brief: ALPHA });
    const refused = await startOn(b, codex, 'sonnet', alpha);
    await b.dispatch({ ...weak, brief: ALPHA });
    assert.equal(await startOn(b, codex, 'sonnet', alpha), refused, 'a plain weaker dispatch of the brief changes nothing');
    assert.match(refused ?? '', new RegExp(`${/^Subagent not started: this prompt carries the brief of the `dispatch` for \S+ that printed "opus" \(tier X\), and this call passes "sonnet"\. Start it with model "opus" \(the `model` parameter of the subagent call\)\./.source}${askedFor('sonnet')}$`));
    assert.equal(await startOn(b, codex, 'opus', alpha), null);
  });

  /** A delivered run with an open opus dispatch of ALPHA from before the APPROVE: its marker, and a sonnet start's refusals. */
  const delivered = async (t) => {
    const b = await shardBench(t, { codex, shards: 1 });
    await b.build();
    const alpha = await b.dispatch({ ...strong, brief: ALPHA });
    await b.dispatch({ role: 'orchestrator', phase: 'hypothesis' });
    await b.review('APPROVE');
    const refused = await startOn(b, codex, 'sonnet', CLASS_LEVEL) ?? '';
    assert.match(refused, /^Subagent not started: this run recorded an APPROVE that stands/);
    const behind = await startOn(b, codex, 'sonnet', CLASS_LEVEL, { request: false }) ?? '';
    assert.ok(behind.includes(b.requestFile));
    return { b, alpha, refused, behind };
  };

  test(`R3: after an APPROVE both texts ask for the --reopen dispatch and what it prints, and that start is checked again (${shape})`, async (t) => {
    const { b, alpha, refused, behind } = await delivered(t);
    assert.match(refused, new RegExp(`To fix a defect seen after the APPROVE, ${REOPEN.source} The reason is recorded and listed by \`[^\`]+ report\`; a new reviewer then reviews the change\\.`));
    assert.match(behind, new RegExp(`\n- approved: an APPROVE stands, so ${REOPEN.source}(\n|$)`));
    // The route of the --reopen dispatch is weaker than the open one of its brief: one refusal more, then the start.
    await b.dispatch({ ...weak, brief: ALPHA, reopen: true });
    const prompt = `${CLASS_LEVEL}\n${alpha}`;
    assert.match(await startOn(b, codex, 'sonnet', prompt) ?? '', /Start it with model "opus"/);
    assert.equal(await startOn(b, codex, 'opus', prompt), null);
    assert.deepEqual((await seats(b)).at(-1), 1);
  });

  test(`R4: after an APPROVE no text names the model or the brief of a dispatch from before the --reopen one (${shape})`, async (t) => {
    const { refused, behind } = await delivered(t);
    for (const text of [refused, behind]) assert.doesNotMatch(text, /\n- (model|brief)/);
  });

  test(`R5: behind the review streak the model line speaks of the dispatches as they stand now (${shape})`, async (t) => {
    const b = await shardBench(t, { codex });
    for (let round = 0; round < 2; round += 1) {
      await b.build();
      await b.review('BLOCK');
    }
    await b.dispatch({ role: 'orchestrator', phase: 'hypothesis' });
    await b.dispatch(strong);
    const refused = await startOn(b, codex, 'sonnet', CLASS_LEVEL) ?? '';
    assert.match(refused, /^Subagent not started: [^\n]*(in a row|consecutive)/i);
    assert.match(refused, /\n- model, as the dispatches for this role stand now: start it with model "opus" \(the `model` parameter of the subagent call\)\.(\n|$)/);
  });
}

for (const [codex, given] of [[false, 'inherit'], [true, 'gpt-5.5']]) {
  test(`a call whose model is no Claude alias is not told that it passes none (${codex ? 'Codex' : 'Claude Code'})`, async (t) => {
    const b = await shardBench(t, { codex });
    const alpha = await b.dispatch({ ...strong, brief: ALPHA });
    const general = await startOn(b, codex, given, 'fix it') ?? '';
    assert.ok(general.includes(`printed model "${given}": the latest of them printed "opus", and this call passes "${given}". `), general);
    const carried = await startOn(b, codex, given, alpha) ?? '';
    assert.ok(carried.includes(`printed "opus" (tier X), and this call passes "${given}". `), carried);
    assert.equal(await startOn(b, codex, 'opus', alpha), null);
  });
}

/** Numbers from 0 to below 1, the same for one seed. */
const seeded = (seed) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let x = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
  return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
};
const RANK = { W: 0, S: 1, X: 2 };
/** A brief whose dispatch recorded no marker line, as an older version did: its first line is all a prompt can carry. */
const PLAIN = 'Shard delta: the discount total\nFix the rounding in src/discount.mjs.\n';
const pieceOf = (brief) => (brief === PLAIN ? briefFirstLine(PLAIN) : briefMarker(brief));
const fitsModel = (row, model) => (model ? row.family === model : row.family !== 'haiku');
/** The test's own reading of the rule: it walks forward from the dispatch, a decline clears and a stronger route sets. */
const replacedIn = (made, at) => {
  let replaced = false;
  for (const next of made.slice(at + 1)) {
    if (!made[at].brief || made[at].brief === PLAIN || next.brief !== made[at].brief) continue;
    if (next.declined) replaced = false;
    if (RANK[next.tier] > RANK[made[at].tier]) replaced = true;
  }
  return replaced;
};
const openIn = (made) => made.filter((row, at) => !row.used && !replacedIn(made, at));
/** The open dispatch a start takes by its model alone: the latest one on it that is not weaker than the latest open one. */
const takenBy = (open, model) => open.filter((row) => fitsModel(row, model) && RANK[row.tier] >= RANK[open.at(-1).tier]).at(-1);
/** The open dispatch whose brief the prompt carries, or null, read by the test on its own. `briefs`: what it carries, null when unread. */
const carriedBy = (made, briefs) => {
  const open = openIn(made);
  const after = (row) => made.slice(made.indexOf(row) + 1);
  // A decline since, with a dispatch of the brief open from it on, answers an earlier one.
  const answered = (row) => {
    let declined = false;
    for (const next of after(row)) {
      if (row.brief === PLAIN || next.brief !== row.brief) continue;
      declined ||= Boolean(next.declined);
      if (declined && open.includes(next)) return true;
    }
    return false;
  };
  let mine = null;
  for (const row of open) if (briefs?.includes(row.brief) && !answered(row) && (!mine || RANK[row.tier] >= RANK[mine.tier])) mine = row;
  // A stronger one after it leaves it its brief only when that has a brief too and no BLOCK lies between them.
  return mine && after(mine).every((next) => !open.includes(next) || RANK[next.tier] <= RANK[mine.tier] || (next.brief && next.blocks === mine.blocks)) ? mine : null;
};
/** What the rule gives a start: the dispatch it takes, or what refuses it (`model`, `brief`). */
const ruled = (made, briefs, model) => {
  const mine = carriedBy(made, briefs);
  if (mine) return fitsModel(mine, model) ? mine : 'model';
  const taken = takenBy(openIn(made), model);
  if (!taken) return 'model';
  return taken.brief && briefs && !briefs.includes(taken.brief) ? 'brief' : taken;
};
const NAMED = '\\(the `model` parameter of the subagent call\\)';
const OWN = '(, with its own brief \\((?:its marker line `[^`]+`|its first line unchanged) in the prompt\\))?';
const GENERAL = new RegExp(`^Subagent not started: no \`dispatch\` for \\S+ that still seats a start printed (?:model "(\\w+)"|the model this call runs): (the latest|one) of them printed "(\\w+)", and this call (?:passes "(\\w+)"|passes no model, so it runs the harness default \\(the main thread's model\\), not "(\\w+)")\\. Starting another model than the router chose is a silent override\\. Start it again with model "(\\w+)" ${NAMED}${OWN}\\.(?:${askedFor('(\\w+)')})?$`);
const EARLIER = new RegExp(`^Subagent not started: (the latest|a) \`dispatch\` for \\S+ that still seats a start printed "(\\w+)" \\(tier (\\w)\\), a stronger route than the one this call's model matches\\. Start the "(\\w+)" one first \\(the \`model\` parameter of the subagent call: "(\\w+)"\\)${OWN}, then start this one again\\.$`);
const CARRIED = new RegExp(`^Subagent not started: this prompt carries the brief of the \`dispatch\` for \\S+ that printed "(\\w+)" \\(tier (\\w)\\), and this call (?:passes "(\\w+)"|passes no model, so it runs the harness default)\\. Start it with model "(\\w+)" ${NAMED}\\.(?:${askedFor('(\\w+)')})?$`);
const REPLACES = new RegExp(`^Subagent not started: the \`dispatch\` for \\S+ that printed "(\\w+)" \\(tier (\\w)\\) seats no start any more: a later \`dispatch\` of the same brief has a stronger route, printed "(\\w+)" \\(tier (\\w)\\), and replaced it\\. Start it with model "(\\w+)" ${NAMED}\\.$`);
/** What each sentence of a model refusal says of the dispatches, held to the test's own reading of them. Gives the form it has. */
const claimsHold = (refused, made, briefs, model, codex, told) => {
  const [main] = refused.split(ALSO);
  const open = openIn(made);
  if (main === spentText(main, codex)) {
    assert.equal(open.length, 0, `it says that no dispatch seats a start, ${told()}`);
    const left = made.filter((row) => !row.used);
    if (left.length === 0) return 'spentAllUsed';
    if (left.some((row) => briefs?.includes(row.brief))) return 'spentCarried';
    return left.some((row) => fitsModel(row, model)) ? 'spentModel' : 'spentUnrelated';
  }
  if (/One `dispatch` pays for one subagent/.test(main)) {
    assert.ok(made.every((row) => row.used), told());
    return 'unpaid';
  }
  assert.ok(open.length > 0, `a dispatch is open, ${told()}`);
  const latestIs = (which, holds) => assert.ok(which === 'the latest' ? holds(open.at(-1)) : open.slice(0, -1).some(holds), `${which}, ${told()}`);
  const general = main.match(GENERAL);
  if (general) {
    const [, none, which, printed, passed, not, step, own, asked, askedAgain] = general;
    assert.deepEqual([none ?? null, passed ?? null, not ?? printed, step], [model, model, printed, printed], told());
    assert.deepEqual([asked ?? null, askedAgain ?? null], [model, model], told());
    assert.ok(!open.some((row) => fitsModel(row, model)), `no open dispatch printed ${model}, ${told()}`);
    latestIs(which, (row) => row.family === printed);
    return own ? 'generalBrief' : 'general';
  }
  const earlier = main.match(EARLIER);
  if (earlier) {
    const [, which, printed, tier, ...steps] = earlier;
    assert.deepEqual(steps.slice(0, 2), [printed, printed], told());
    const fitting = open.filter((row) => fitsModel(row, model));
    assert.ok(fitting.length > 0 && fitting.every((row) => RANK[tier] > RANK[row.tier]), `${tier} is above every open one on ${model}, ${told()}`);
    latestIs(which, (row) => row.family === printed && row.tier === tier);
    return 'earlier';
  }
  const carried = main.match(CARRIED);
  if (carried) {
    const [, printed, tier, passed, step, asked, askedAgain] = carried;
    assert.deepEqual([passed ?? null, step], [model, printed], told());
    assert.deepEqual([asked ?? null, askedAgain ?? null], [model, model], told());
    assert.ok(open.some((row) => briefs?.includes(row.brief) && row.family === printed && row.tier === tier), `the prompt carries its brief, ${told()}`);
    return 'carried';
  }
  const replaced = main.match(REPLACES);
  assert.ok(replaced, `a known form, ${told()}`);
  const [, printed, tier, by, byTier, step] = replaced;
  assert.equal(step, by, told());
  assert.ok(RANK[byTier] > RANK[tier] && fitsModel({ family: printed }, model), told());
  assert.ok(made.some((row, at) => !row.used && replacedIn(made, at) && row.family === printed && row.tier === tier
    && made.slice(at + 1).some((next) => next.brief === row.brief && open.includes(next) && next.family === by && next.tier === byTier)), `that one is replaced, ${told()}`);
  return 'replaced';
};
const FORMS = ['general', 'generalBrief', 'earlier', 'carried', 'replaced', 'brief', 'unpaid', 'spentAllUsed', 'spentCarried', 'spentModel', 'spentUnrelated'];
/** What the new dispatch after a refusal with nothing open is for. */
const NEXT = ['the same brief', 'another brief', 'no brief', 'the same brief, declined'];

for (const codex of [false, true]) {
  test(`in any order of dispatches, starts and verdicts a start gets what the rule gives it, and one that does only what each refusal says starts within the bound (${codex ? 'Codex' : 'Claude Code'})`, async (t) => {
    const met = Object.fromEntries([...FORMS, ...NEXT, 'started', 'also', 'blocks', 'drained', 'noModel', 'unread', 'plain', 'both'].map((what) => [what, 0]));
    let longest = 0;
    for (let seed = 1; seed <= 32; seed += 1) {
      const random = seeded(seed);
      const pick = (...from) => from[Math.floor(random() * from.length)];
      const b = await shardBench(t, { codex, shards: 60 });
      const made = [];
      const trace = [];
      const told = () => `seed ${seed}\n${trace.join('\n')}`;
      let blocks = 0;
      // In every other run a dispatch of another role stays unused, so the count of dispatches never refuses a start.
      if (seed % 2 === 0) await b.dispatch({ role: 'frontend-fixer' });
      const dispatch = async (row) => {
        made.push({ ...row, blocks });
        trace.push(`dispatch ${JSON.stringify(row)}`);
        await b.dispatch({ ...row, ...(row.brief === PLAIN ? { marked: false } : {}) });
      };
      const promptOf = (briefs) => briefs && ['fix it', ...briefs.map(pieceOf)].join('\n');
      /** One start with these briefs in its prompt, held to the test's own reading: its refusal and the form of it, or null. */
      const start = async (briefs, model) => {
        const expected = ruled(made, briefs, model);
        const refused = await startOn(b, codex, model, promptOf(briefs));
        trace.push(`start ${model} ${briefs?.map((brief) => brief.slice(0, 11)).join(' and ') ?? 'unread'}: ${refused ?? 'started'}`);
        assert.equal(refused === null, typeof expected !== 'string', `the rule says ${JSON.stringify(expected)}, ${told()}`);
        if (refused === null) {
          assert.equal((await seats(b)).at(-1), made.indexOf(expected), told());
          expected.used = true;
          met.started += 1;
          return null;
        }
        claimsNothingFalse(refused, told());
        assert.equal(NO_BRIEF.test(refused), expected === 'brief', told());
        const form = expected === 'brief' ? 'brief' : claimsHold(refused, made, briefs, model, codex, told);
        met[form] += 1;
        return { refused, form };
      };
      /** A literal follower: it keeps its prompt, adds only what a refusal names, and does nothing else, until its start goes ahead. */
      const follow = async (briefs, model) => {
        const most = openIn(made).length + 1;
        const chain = [];
        const add = (brief) => { if (!briefs?.includes(brief)) briefs = [...(briefs ?? []), brief]; };
        met.noModel += Number(model === null);
        met.unread += Number(briefs === null);
        met.both += Number(briefs?.length > 1);
        met.plain += Number(Boolean(briefs?.includes(PLAIN)));
        // The texts met since the last start: a text met again without one would be a loop.
        const since = new Set();
        for (;;) {
          const answer = await start(briefs, model);
          if (answer === null) break;
          const { refused, form } = answer;
          chain.push(form);
          assert.ok(chain.length <= most, `${chain.join(', ')}: more refusals than ${most}, ${told()}`);
          assert.ok(!since.has(refused), `one text twice, ${chain.join(', ')}, ${told()}`);
          since.add(refused);
          const step = form === 'unpaid' ? { model: null } : form === 'brief' ? null : stepOf(refused);
          if (form !== 'unpaid' && briefs && random() < 0.4) {
            const behind = await startOn(b, codex, model, promptOf(briefs), { request: false });
            if (step) assert.deepEqual(stepOf(behind, { also: true }), step, `${behind}\n${told()}`);
            else assert.match(behind ?? '', /\n- brief: /, told());
            claimsNothingFalse(behind, told());
            met.also += 1;
          }
          if (form === 'brief') {
            add(takenBy(openIn(made), model).brief);
          } else if (!step.model) {
            const what = pick(...NEXT);
            const same = briefs?.[0] ?? null;
            const route = what.endsWith('declined') ? pick(weakest, weak) : pick(weakest, weak, strong);
            const brief = what === 'no brief' ? null : what === 'another brief' ? [GAMMA, ALPHA, BETA].find((other) => !briefs?.includes(other)) : same;
            await dispatch({ ...route, brief, ...(what.endsWith('declined') ? { declined: true } : {}) });
            met[what] += 1;
            if (brief) add(brief);
            model = route.family;
          } else {
            const named = step.marker && (step.marker === FIRST_LINE ? PLAIN : [ALPHA, BETA, GAMMA].find((text) => briefMarker(text) === step.marker));
            if (step.first) {
              const other = !named ? briefs : random() < 0.5 ? [named] : [...new Set([...(briefs ?? []), named])];
              assert.equal(await start(other, step.model), null, `the one to start first starts, ${told()}`);
              since.clear();
            } else {
              model = step.model;
              if (named) add(named);
            }
          }
        }
        longest = Math.max(longest, chain.length);
      };
      for (let step = 0; step < 16; step += 1) {
        const roll = random();
        if (roll < 0.6 || made.length === 0) {
          const route = pick(weakest, weak, strong);
          await dispatch({ ...route, brief: pick(ALPHA, ALPHA, BETA, PLAIN, null), ...(route !== strong && random() < 0.25 ? { declined: true } : {}) });
        } else if (roll < 0.88) {
          await follow(pick([ALPHA], [BETA], [PLAIN], [ALPHA, BETA], [], null), pick('haiku', 'sonnet', 'opus', null));
        } else if (blocks === 0 && made.some((row) => row.used)) {
          const verdict = pick('BLOCK', 'BLOCK', 'APPROVE');
          trace.push(verdict);
          await b.review(verdict);
          if (verdict === 'BLOCK') { blocks += 1; met.blocks += 1; }
        }
      }
      // What the rule leaves open starts too, each on its own brief and model, in any order.
      for (let left = openIn(made); left.length > 0; left = openIn(made)) {
        const row = pick(...left);
        await follow(row.brief ? [row.brief] : [], row.family);
        met.drained += 1;
      }
    }
    t.diagnostic(JSON.stringify({ ...met, longest }));
    for (const [what, count] of Object.entries(met)) assert.ok(count > 0, `the sequences meet ${what}`);
  });
}

for (const codex of [false, true]) {
  for (const carried of [0, 1]) {
    test(`of two pending cards the "Also owed" line asks for either, and the ${carried === 0 ? 'first' : 'second'} alone settles the card check (${codex ? 'Codex' : 'Claude Code'})`, async (t) => {
      const b = await shardBench(t, { codex, debugging: false });
      const cards = [];
      for (const [name, tags] of [['locks', 'cache,locking'], ['taxes', 'tax,invoice']]) {
        await writeFile(join(b.project, `${name}.md`), `## When\n- ${name} fail.\n## Steps\n1. Check the ${name}.\n## Traps\n- Old ${name}.\n## Verify\n- Run the test.\n`);
        const added = b.cli('strategy', 'add', '--task-type', 'BUG_FIX', '--phase', 'fix', '--tags', tags, '--new-tags', '--title', name, '--file', `${name}.md`);
        assert.equal(added.status, 0, added.stderr);
        const { id } = JSON.parse(added.stdout);
        cards.push({ id, tags, block: b.cli('strategy', 'show', '--id', id, '--block').stdout });
      }
      await b.build();
      await b.review('BLOCK');
      let seat = null;
      for (const { tags } of cards) seat = await b.routed('--task-type', 'BUG_FIX', '--phase', 'fix', '--role', 'backend-fixer', '--area', 'none', '--tags', tags);
      const start = (prompt) => b.call(FIXER, { model: seat.family, prompt });
      const none = await start('Fix it.');
      const one = await start(cards[carried].block);
      for (const text of [none, one]) assert.match(text, /^Subagent not started: [^\n]*systematic-debugging/);
      assert.doesNotMatch(one, /\n- card: /, 'one of the two blocks settles the card check');
      await b.tool('Skill', { skill: 'superpowers:systematic-debugging' });
      assert.equal(await start(cards[carried].block), null, 'and the start goes through with it');
      // Last, so that a wrong word here still shows that the check above accepts either card.
      const [line] = /^- card: .*$/m.exec(none) ?? [];
      const show = cards.map(({ id }) => `\`[^\`]*strategy show --id ${id} --block\``);
      assert.match(line ?? '', new RegExp(`^- card: paste (?:${show.join(' or ')}|${[...show].reverse().join(' or ')}) whole into this prompt\\.$`));
    });
  }
}
