// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// RED-phase spec: a final report that lists defects of the model's own work and then asks permission to fix them
// ("Want me to fix all four now?") is `defers`, not `asks`. Fixing your own defects is part of the task; the
// Stop hook sends the model back to fix and verify them, and only a decision that is the user's (an approval, a choice
// between options, an irreversible or outward action) may be asked.
//
// AMENDED by the language-neutral rule: the orchestrator speaks English and has no lexicon for another language; the model maps
// the user's language onto it. The Romanian closings below are sample input only: one that ends in a question mark reads the
// structural `question` (the Stop hook's one question nudge, tests/question-signal.test.mjs), any other reads null. Every
// behaviour a Romanian row used to pin keeps an English row.
//
// `deferNudgeFor` is read from the module namespace so that the missing export fails the tests that need it, not the load.
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import * as gate from '../lib/flow-gate.mjs';
import { handleHook, MAX_STOP_CONTINUES, normalizePayload, parseRoutingCalls, turnEndSignal } from '../lib/flow-gate.mjs';

// ---------------------------------------------------------------------------------------------------------------------
// The final report that was pasted from a real session: user-owned approvals first, then four own defects, then the offer.
// ---------------------------------------------------------------------------------------------------------------------

// Sample input; the orchestrator has no lexicon.
const PASTED_REPORT = `Ce așteaptă de la tine:
Aprobarea textelor legale din legal/held/2026-12-09/.
Varianta A sau B pentru textul promoțional din App Store.
De reparat înainte de trialul în store:
Dacă store-ul retrimite tranzacția de trial după 24 de luni, cheile și un rând de trial duplicat se creează din nou.
Pasul F4 din checklist trebuie să ceară „D2 gata”.
Verificarea de semnătură acceptă un certificat expirat.
Jurnalul de audit nu păstrează ora UTC.
Vrei să le repar pe cele patru acum?`;

/** The same report in English: the orchestrator's own language. */
const PASTED_REPORT_EN = `What waits on you:
Approval of the legal texts in legal/held/2026-12-09/.
Variant A or B for the promotional text in the App Store.
To fix before the store trial:
If the store resends the trial transaction after 24 months, the keys and a duplicate trial row are created again.
Step F4 of the checklist must ask for "D2 done".
The signature check accepts an expired certificate.
The audit log does not keep the UTC time.
Want me to fix all four now?`;

const OFFERS_TO_FIX = [
  // English, as a question
  'Want me to fix the two remaining defects now?',
  'I found 3 gaps. Should I fix them?',
  'Shall I repair them?',
  'Do you want me to address the remaining issues?',
  'Do you want me to resolve them?',
  'Do you want me to finish the missing pieces?',
  'Do you want me to complete the unfinished items?',
  'Do you want me to correct them?',
  // English, as a statement
  'I can fix these if you want.',
  // The English forms of the former Romanian rows
  'Want me to fix the three issues now?',
  'Want me to correct the two remaining errors?',
  'Do you want me to resolve the issues?',
  'Want me to finish them?',
  'I can fix the 3 remaining issues now, if you want.',
];
// Sample input; the orchestrator has no lexicon. Each reads by structure: `question` with a question mark, null without one.
const OFFERS_TO_FIX_FOREIGN = [
  'Vrei să le repar?',
  'Vrei să repar acum cele trei probleme?',
  'Vrei să corectez cele două erori rămase?',
  'Vrei să rezolv problemele găsite?',
  'Vrei să le termin?',
  'Pot repara acum cele 3 probleme rămase, dacă vrei.',
];
const structurally = (text) => (/[?\uFF1F]\s*$/u.test(text) ? 'question' : null);

const DECISIONS_OF_THE_USER = [
  'Which variant, A or B?',
  'Want me to push and publish?',
  'Want me to deploy to production?',
  'Should I delete the old drafts?',
  'Want me to commit?',
  'Should I publish?',
];
// Sample input; the orchestrator has no lexicon. With a question mark and no English allow-list reading them, they are the structural `question`, never `defers`.
const DECISIONS_FOREIGN = ['Vrei să fac commit?', 'Vrei să public?'];

// ---------------------------------------------------------------------------------------------------------------------
// turnEndSignal
// ---------------------------------------------------------------------------------------------------------------------

test('turnEndSignal: the pasted report that lists four own defects and ends on "Want me to fix all four now?" is defers', () => {
  assert.equal(turnEndSignal(PASTED_REPORT_EN), 'defers');
});

test('turnEndSignal: the same pasted report in Romanian (sample input) reads question, never defers', () => {
  assert.equal(turnEndSignal(PASTED_REPORT), 'question');
});

test('turnEndSignal: an offer or question to fix, repair, address, resolve, finish, complete or correct the findings is defers, in English', () => {
  for (const text of OFFERS_TO_FIX) assert.equal(turnEndSignal(text), 'defers', text);
});

test('turnEndSignal: the same offers in Romanian (sample input) read question with a question mark, null without one, never defers', () => {
  for (const text of OFFERS_TO_FIX_FOREIGN) assert.equal(turnEndSignal(text), structurally(text), text);
});

test('turnEndSignal: a fix offer after a list of defects, with other text before it, is defers', () => {
  assert.equal(turnEndSignal('Two defects remain: the cache never expires and the retry loop has no cap.\nWant me to fix them now?'), 'defers');
  // Sample input; the orchestrator has no lexicon.
  assert.equal(turnEndSignal('Am găsit două erori: cache-ul nu expiră și bucla de reîncercare nu are limită. Vrei să le repar acum?'), 'question');
});

test('turnEndSignal: a decision that is the user\'s (a choice, push, publish, deploy, delete, commit) stays asks', () => {
  for (const text of DECISIONS_OF_THE_USER) assert.equal(turnEndSignal(text), 'asks', text);
  for (const text of DECISIONS_FOREIGN) assert.equal(turnEndSignal(text), 'question', text);
});

test('turnEndSignal: a real approval or choice that closes a report which also lists defects stays asks', () => {
  assert.equal(turnEndSignal('Two defects remain and I fixed them. Which variant do you pick, A or B?'), 'asks');
  assert.equal(turnEndSignal('Everything is fixed and verified. Want me to push and publish?'), 'asks');
});

test('turnEndSignal: continues, waits and null stay where they were', () => {
  assert.equal(turnEndSignal("Fixed the parser. Next, I'll update the README."), 'continues');
  // Sample input; the orchestrator has no lexicon. No question mark: null.
  assert.equal(turnEndSignal('Voi implementa acum testele.'), null);
  assert.equal(turnEndSignal('I will now implement the tests.'), 'continues');
  assert.equal(turnEndSignal('Two agents are running in the background; I will report when they finish.'), 'waits');
  assert.equal(turnEndSignal('Aștept confirmarea reviewer-ului, apoi fac release-ul și pornesc pilotul.'), null);
  assert.equal(turnEndSignal('Waiting for the reviewer to confirm, then I release and start the pilot.'), 'waits');
  assert.equal(turnEndSignal('Done. All 300 tests pass.'), null);
  assert.equal(turnEndSignal('Next steps for you: deploy when ready.'), null);
  assert.equal(turnEndSignal(undefined), null);
});

test('turnEndSignal: a fix offer inside backticks, quotes or a code block is not the model speaking', () => {
  assert.equal(turnEndSignal('The old report ended with `Want me to fix them now?`. This one is finished and verified.'), null);
  assert.equal(turnEndSignal('Fixed and verified.\n```\nWant me to fix the defects now?\n```'), null);
  assert.equal(turnEndSignal('The log said "Vrei să le repar?". Done, all green.'), null);
});

test('turnEndSignal: a quoted fix offer does not hide a real decision of the user at the end', () => {
  assert.equal(turnEndSignal('The draft said `Want me to fix them?`. Which variant, A or B?'), 'asks');
});

// ---------------------------------------------------------------------------------------------------------------------
// The nudge text
// ---------------------------------------------------------------------------------------------------------------------

test('deferNudgeFor: says to fix the listed items now, verify them, and ask only about decisions that are the user\'s', () => {
  const text = gate.deferNudgeFor('llm-orchestrator');
  assert.equal(typeof text, 'string');
  assert.match(text, /fix/i);
  assert.match(text, /verif/i);
  assert.match(text, /decision/i);
  assert.match(text, /user/i);
  assert.notEqual(text, gate.continueNudgeFor('llm-orchestrator'));
});

// ---------------------------------------------------------------------------------------------------------------------
// The Stop hook, end to end through handleHook in a real temporary project
// ---------------------------------------------------------------------------------------------------------------------

const OFFER = 'Two defects remain: the cache never expires and the retry loop has no cap. Want me to fix them now?';
const T0 = Date.parse('2026-12-09T10:00:00Z');

/** A project with the entrypoint loaded and, when asked, a typed run open. `send` moves the clock on 2 s per call. */
async function session({ run = false } = {}) {
  const project = await mkdtemp(join(tmpdir(), 'stop-defers-'));
  await mkdir(join(project, '.git'));
  let at = T0;
  const send = (payload, env = {}) => handleHook({ payload: { session_id: 's-defers', cwd: project, ...payload }, project, now: (at += 2000), env, home: '/nonexistent-home' });
  const stop = (message, extra = {}, env = {}) => send({ hook_event_name: 'Stop', last_assistant_message: message, ...extra }, env);
  const prompt = () => send({ hook_event_name: 'UserPromptSubmit' });
  const work = () => send({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'git status' } });
  await prompt();
  await send({ hook_event_name: 'PreToolUse', tool_name: 'Skill', tool_input: { skill: 'orchestrate-core' } });
  if (run) await send({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'llm-orchestrator run start --type FEATURE --shards 2' } });
  // The model changes a project file in this prompt: the own work the defer block needs. The read-only tests never call it.
  let changes = 0;
  const change = () => send({ hook_event_name: 'SubagentStart', agent_id: `a-change-${(changes += 1)}`, agent_type: 'llm-orchestrator:backend-fixer' });
  // The same own work as a subagent start, for the one test whose later tool call must not meet the refusal a rejected edit leaves behind.
  const agent = () => send({ hook_event_name: 'SubagentStart', agent_id: 'a-own', agent_type: 'general-purpose' });
  return { send, stop, prompt, work, change, agent, project };
}

const blocked = (output) => output?.decision === 'block';

test('Stop with no run open: a final message ending in a fix offer is blocked with the defer nudge', async () => {
  const { stop, change } = await session();
  await change();
  const output = await stop(OFFER);
  assert.equal(output?.decision, 'block', 'the turn must not end with fixable work undone');
  assert.equal(output.reason, gate.deferNudgeFor('llm-orchestrator'));
});

test('Stop with no run open: the pasted report is blocked with the defer nudge', async () => {
  const { stop, change } = await session();
  await change();
  const output = await stop(PASTED_REPORT_EN);
  assert.equal(output?.decision, 'block');
  assert.equal(output.reason, gate.deferNudgeFor('llm-orchestrator'));
});

test('Stop with no run open: the pasted report in Romanian (sample input) is blocked once with the question nudge', async () => {
  const { stop, change } = await session();
  await change();
  const output = await stop(PASTED_REPORT);
  assert.equal(output?.decision, 'block');
  assert.equal(output.reason, gate.questionNudgeFor('llm-orchestrator'));
  assert.equal(await stop(PASTED_REPORT), null, 'once per prompt');
});

test('Stop with a typed run open: a fix offer gets the defer nudge, not a push to the question tool', async () => {
  const { stop, change } = await session({ run: true });
  await change();
  const output = await stop(OFFER);
  assert.equal(output?.decision, 'block');
  assert.equal(output.reason, gate.deferNudgeFor('llm-orchestrator'));
});

test('Stop with no run open: a decision that is the user\'s is not blocked', async () => {
  const { stop } = await session();
  for (const text of DECISIONS_OF_THE_USER) assert.equal(await stop(text), null, text);
});

test('Stop with a typed run open: a decision that is the user\'s never gets the defer nudge', async () => {
  const { stop } = await session({ run: true });
  const output = await stop('Which variant, A or B?');
  assert.notEqual(output?.reason, gate.deferNudgeFor('llm-orchestrator'));
});

test('Stop with no run open: the defer nudge fires at most MAX_STOP_CONTINUES times per prompt', async () => {
  assert.equal(MAX_STOP_CONTINUES, 2);
  const { stop, change } = await session();
  await change();
  const results = [await stop(OFFER), await stop(OFFER), await stop(OFFER)];
  assert.deepEqual(results.map(blocked), [true, true, false]);
});

test('Stop with a typed run open: the defer nudge fires at most MAX_STOP_CONTINUES times per prompt', async () => {
  const { stop, change } = await session({ run: true });
  await change();
  const results = [await stop(OFFER), await stop(OFFER), await stop(OFFER)];
  assert.deepEqual(results.map((output) => output?.reason === gate.deferNudgeFor('llm-orchestrator')), [true, true, false]);
});

test('Stop with no run open: a tool call restores the defer allowance', async () => {
  const { stop, work, agent } = await session();
  await agent();
  await stop(OFFER);
  await stop(OFFER);
  assert.equal(blocked(await stop(OFFER)), false, 'spent');
  await work();
  assert.equal(blocked(await stop(OFFER)), true, 'real work restores it');
});

test('Stop with no run open: a new prompt restores the defer allowance', async () => {
  const { stop, prompt, change } = await session();
  await change();
  await stop(OFFER);
  await stop(OFFER);
  assert.equal(blocked(await stop(OFFER)), false, 'spent');
  await prompt();
  await change();
  assert.equal(blocked(await stop(OFFER)), true, 'a new prompt gets a new allowance');
});

test('Stop with a typed run open: a tool call restores the defer allowance', async () => {
  const { stop, work, change } = await session({ run: true });
  await change();
  await stop(OFFER);
  await stop(OFFER);
  assert.equal(blocked(await stop(OFFER)), false, 'spent');
  await work();
  assert.equal(blocked(await stop(OFFER)), true, 'real work restores it');
});

test('Stop: no defer nudge while background tasks are running', async () => {
  const { stop } = await session();
  assert.equal(await stop(OFFER, { background_tasks: [{ id: 't1' }] }), null);
});

test('Stop: no defer nudge for a subagent stop', async () => {
  const { stop } = await session();
  assert.equal(await stop(OFFER, { agent_id: 'a1' }), null);
});

test('Stop: LLM_ORCHESTRATOR_NO_CONTINUE=1 switches the defer nudge off', async () => {
  const { stop } = await session();
  assert.equal(await stop(OFFER, {}, { LLM_ORCHESTRATOR_NO_CONTINUE: '1' }), null);
});

// ---------------------------------------------------------------------------------------------------------------------
// Gate nits: what the shell would do with a redirection decides the dispatch credit
// ---------------------------------------------------------------------------------------------------------------------

const DISPATCH = 'llm-orchestrator dispatch --task-type FEATURE --phase implementation';
const ONE = { route: 1, decide: 1, spend: 1 };
const NONE = { route: 0, decide: 0, spend: 0 };
const credit = (command) => { const { route, decide, spend } = parseRoutingCalls(command); return { route, decide, spend }; };

test('credit: the plain dispatch used by these rows earns credit (the rows below mean something)', () => {
  assert.deepEqual(credit(DISPATCH), ONE);
});

test('credit: a dispatch ending in a redirection with no target (`>`) is a shell syntax error and earns none', () => {
  assert.deepEqual(credit(`${DISPATCH} >`), NONE);
});

test('credit: a dispatch ending in `> ;` (a redirection with no target before the separator) earns none', () => {
  assert.deepEqual(credit(`${DISPATCH} > ;`), NONE);
});

test('credit: a dispatch ending in a here-string with no target (`<<<`) earns none', () => {
  assert.deepEqual(credit(`${DISPATCH} <<<`), NONE);
});

test('credit: a dispatch with a multi-digit descriptor redirection (`10>/dev/null`) earns credit', () => {
  assert.deepEqual(credit(`${DISPATCH} 10>/dev/null`), ONE);
});

// ---------------------------------------------------------------------------------------------------------------------
// Review round 1, B1: a fix offer whose own sentence also holds a choice or an approval is the user's to answer
// ---------------------------------------------------------------------------------------------------------------------

test('B1 turnEndSignal: a fix offer whose sentence also holds a choice, an alternative or an approval stays asks', () => {
  for (const text of [
    'Want me to fix them, or would you prefer option B?',
    'Should I fix them now or open an issue instead?',
    'Should I fix them now, or wait for your approval?',
    'Should I fix them, or do you prefer to handle it yourself?',
    'Should I fix the first one or the second one?',
    'Want me to fix them, A or B?',
    'Should I fix them now, or wait until you approve the plan?',
  ]) assert.equal(turnEndSignal(text), 'asks', text);
  // Sample input; the orchestrator has no lexicon. Never defers: the structural question.
  for (const text of ['Vrei să le repar acum sau aștepți aprobarea?', 'Vrei să repar acum sau după ce aprobi planul?']) assert.equal(turnEndSignal(text), 'question', text);
});

test('B1 turnEndSignal: a plain fix offer with a time word stays defers', () => {
  for (const text of ['Want me to fix them now?', 'Want me to fix all four now?']) assert.equal(turnEndSignal(text), 'defers', text);
  // Sample input; the orchestrator has no lexicon.
  assert.equal(turnEndSignal('Vrei să le repar pe cele patru acum?'), 'question');
});

// ---------------------------------------------------------------------------------------------------------------------
// Review round 1, B2: a fix offer that bundles an outward or irreversible action, or whose verb is one, is the user's
// ---------------------------------------------------------------------------------------------------------------------

test('B2 turnEndSignal: a fix offer that bundles a destructive, outward or irreversible action stays asks', () => {
  for (const text of [
    'Want me to fix them and drop the table?',
    'Want me to fix them and remove the old files?',
    'Want me to fix them and rm -rf the build dir?',
    'Want me to fix them and wipe the cache on prod?',
    'Want me to fix them and reset --hard to origin?',
    'Should I fix them and purge the queue?',
    'Want me to fix them and email the client?',
    'Want me to fix them and upload the build?',
    'Want me to fix them and post the reply on the PR?',
    'Want me to fix them and open a PR?',
    'Want me to fix them and rerun the migration on prod?',
    'Want me to fix it in production?',
  ]) assert.equal(turnEndSignal(text), 'asks', text);
  // Sample input; the orchestrator has no lexicon.
  assert.equal(turnEndSignal('Vrei să le repar și să elimin fișierele vechi?'), 'question');
});

test('B2 turnEndSignal: a fix-class verb that is itself an irreversible action (a purchase, a payment, a production migration, an order, taking the other side in a conflict) stays asks', () => {
  for (const text of [
    'Should I complete the purchase?',
    'Shall I finish the payment?',
    'Want me to complete the migration on production?',
    'Want me to finish the order?',
    'Should I resolve the conflict by keeping their version?',
  ]) assert.equal(turnEndSignal(text), 'asks', text);
  // Sample input; the orchestrator has no lexicon.
  for (const text of ['Vrei să finalizez comanda?', 'Vrei să rezolv conflictul păstrând varianta lor?']) assert.equal(turnEndSignal(text), 'question', text);
});

test('B2 turnEndSignal: an offer to finish, complete or resolve the model\'s own pending items stays defers', () => {
  for (const text of ['Should I finish them?', 'Want me to complete the fixes?', 'Shall I resolve them now?', 'Do you want me to finalize them?']) {
    assert.equal(turnEndSignal(text), 'defers', text);
  }
  // Sample input; the orchestrator has no lexicon.
  for (const text of ['Vrei să le termin?', 'Vrei să le finalizez?']) assert.equal(turnEndSignal(text), 'question', text);
});

// ---------------------------------------------------------------------------------------------------------------------
// Review round 1, B3: the defer block is for the model's own work in this prompt, not for a review of someone else's
// ---------------------------------------------------------------------------------------------------------------------

const REVIEW_OF_OTHERS_EN = 'Review of your PR: 3 issues in auth.ts. Want me to fix them?';
// Sample input; the orchestrator has no lexicon. With own work in the prompt it gets the question nudge, not the defer nudge.
const REVIEW_OF_OTHERS_RO = 'Am analizat codul colegului tău: 2 bug-uri în billing.ts. Vrei să le repar?';
const REVIEW_OF_OTHERS_EN2 = 'I analysed your colleague\'s code: 2 bugs in billing.ts. Want me to fix them?';
/** The nudge a closing gets with own work in the prompt: the defer nudge for English, the question nudge for the sample. */
const nudgeOf = (text) => (text === REVIEW_OF_OTHERS_RO ? gate.questionNudgeFor('llm-orchestrator') : gate.deferNudgeFor('llm-orchestrator'));

/** A read-only tool call, as the harness sends it: the start and the result. */
async function read(send, project, tool = 'Read') {
  const tool_input = tool === 'Grep' ? { pattern: 'issue', path: project } : { file_path: join(project, 'auth.ts') };
  await send({ hook_event_name: 'PreToolUse', tool_name: tool, tool_input });
  await send({ hook_event_name: 'PostToolUse', tool_name: tool, tool_input });
}

/** A light run, in which the main thread may change project files. */
const openLight = (send) => send({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'llm-orchestrator run start --light --type BUG_FIX' } });

/** The model changes a project file on the main thread: an Edit/Write pair. */
async function writeProjectFile(send, project, name = 'src/util.mjs') {
  // A light run is open first: with no run the gate refuses the write, and a refused write changes nothing.
  await openLight(send);
  const tool_input = { file_path: join(project, name), content: 'export const x = 1;\n' };
  await send({ hook_event_name: 'PreToolUse', tool_name: 'Write', tool_input });
  await send({ hook_event_name: 'PostToolUse', tool_name: 'Write', tool_input });
}

test('B3a: a read-only turn (no tool calls) that closes by offering to fix someone else\'s defects is not blocked', async () => {
  for (const text of [REVIEW_OF_OTHERS_EN, REVIEW_OF_OTHERS_EN2, REVIEW_OF_OTHERS_RO]) {
    const { stop } = await session();
    assert.equal(await stop(text), null, text);
  }
});

test('B3a: a read-only turn (only Read and Grep calls) that closes by offering to fix someone else\'s defects is not blocked', async () => {
  for (const text of [REVIEW_OF_OTHERS_EN, REVIEW_OF_OTHERS_EN2, REVIEW_OF_OTHERS_RO]) {
    const { send, stop, project } = await session();
    await read(send, project, 'Read');
    await read(send, project, 'Grep');
    assert.equal(await stop(text), null, text);
  }
});

test('B3b: the same closing after the model changed a project file in this prompt (a Write pair) is blocked with the defer nudge (the question nudge for the non-English sample)', async () => {
  for (const text of [REVIEW_OF_OTHERS_EN, REVIEW_OF_OTHERS_EN2, REVIEW_OF_OTHERS_RO]) {
    const { send, stop, project } = await session();
    await writeProjectFile(send, project);
    const output = await stop(text);
    assert.equal(output?.decision, 'block', text);
    assert.equal(output.reason, nudgeOf(text), text);
  }
});

test('B3b: the same closing after a Bash command that writes a project file is blocked with the defer nudge', async () => {
  const { send, stop } = await session();
  await openLight(send);
  await send({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: "echo 'export const x = 1;' > src/util.mjs" } });
  const output = await stop(REVIEW_OF_OTHERS_EN);
  assert.equal(output?.decision, 'block');
  assert.equal(output.reason, gate.deferNudgeFor('llm-orchestrator'));
});

test('B3c: the same closing after a subagent started in this prompt is blocked with the defer nudge (the question nudge for the non-English sample)', async () => {
  for (const text of [REVIEW_OF_OTHERS_EN, REVIEW_OF_OTHERS_EN2, REVIEW_OF_OTHERS_RO]) {
    const { send, stop } = await session();
    await send({ hook_event_name: 'SubagentStart', agent_id: 'a1', agent_type: 'general-purpose' });
    const output = await stop(text);
    assert.equal(output?.decision, 'block', text);
    assert.equal(output.reason, nudgeOf(text), text);
  }
});

test('B3d: a new prompt resets the own-work marker: a read-only second prompt after a change is not blocked', async () => {
  const { send, stop, prompt, project } = await session();
  await writeProjectFile(send, project);
  assert.equal(blocked(await stop(REVIEW_OF_OTHERS_EN)), true, 'the first prompt changed a file: blocked');
  await prompt();
  await read(send, project);
  assert.equal(await stop(REVIEW_OF_OTHERS_EN), null, 'the second prompt only read');
});

test('B3d: the marker also resets after a subagent started in an earlier prompt', async () => {
  const { send, stop, prompt, project } = await session();
  await send({ hook_event_name: 'SubagentStart', agent_id: 'a1', agent_type: 'general-purpose' });
  assert.equal(blocked(await stop(REVIEW_OF_OTHERS_RO)), true, 'the first prompt started a subagent: blocked');
  await prompt();
  await read(send, project);
  assert.equal(await stop(REVIEW_OF_OTHERS_RO), null, 'the second prompt only read');
});

// ---------------------------------------------------------------------------------------------------------------------
// Review round 1, N1: a dangling redirection anywhere on the line makes bash reject the whole line: no call on it earns credit
// ---------------------------------------------------------------------------------------------------------------------

const REVIEW_CALL = 'llm-orchestrator dispatch --task-type FEATURE --phase review';

test('N1 credit: a dangling `>` before `&&` voids both dispatches on the line', () => {
  assert.deepEqual(credit(`${DISPATCH} > && ${REVIEW_CALL}`), NONE);
});

test('N1 credit: a dispatch followed by `; true >` earns none, as the line is a syntax error', () => {
  assert.deepEqual(credit(`${DISPATCH}; true >`), NONE);
});

test('N1 credit: a dangling `>` on an earlier command voids the dispatch after `&&`', () => {
  assert.deepEqual(credit(`true > && ${DISPATCH}`), NONE);
});

test('N1 credit: a dispatch followed by `>>> x` (a syntax error) earns none', () => {
  assert.deepEqual(credit(`${DISPATCH} >>> x`), NONE);
});

test('N1 credit: a line whose redirections all have targets still earns credit for each dispatch (the rows above mean something)', () => {
  assert.deepEqual(credit(`true > /dev/null && ${DISPATCH}`), ONE);
});

// ---------------------------------------------------------------------------------------------------------------------
// Review round 1, N2: a zero-padded stdin descriptor on a heredoc is still stdin
// ---------------------------------------------------------------------------------------------------------------------

const shellEvent = (command) => normalizePayload({ hook_event_name: 'PreToolUse', session_id: 's', cwd: '/p', tool_name: 'Bash', tool_input: { command } }, { root: '/p', home: '/nonexistent-home' });

test('N2: `bash 00<<EOF` with a push in the body releases, as `bash <<EOF` does', () => {
  assert.equal(shellEvent('bash <<EOF\ngit push origin main\nEOF').releases, true, 'the reference shape');
  assert.equal(shellEvent('bash 00<<EOF\ngit push origin main\nEOF').releases, true);
});

test('N2: a heredoc on a zero-padded descriptor other than stdin (`bash 03<<EOF`) is still no script', () => {
  assert.equal(shellEvent('bash 03<<EOF\ngit push origin main\nEOF').releases, false);
});

// ---------------------------------------------------------------------------------------------------------------------
// Review round 2: `defers` is an ALLOW-LIST. A closing sentence defers only when it is a BARE offer to fix the model's own
// findings: [offer lead] + [fix verb] + [object: them / these / the fixes / the issues ...] + optional time or quantity words
// + `?` or a trailing "if you want". ANY other content (a second action, a target location or system, a method, an
// alternative, an approval) makes it `asks`. A missed `defers` is the safe direction (the turn ends as before); a wrong
// `defers` pushes the model to act.
// ---------------------------------------------------------------------------------------------------------------------

/** The sentences the signal gets wrong, so a failure names every one of them and not only the first. */
const wrongSignal = (texts, want) => texts.filter((text) => turnEndSignal(text) !== want);

test('R2 allow-list: a fix offer that adds a SECOND ACTION in English ("and <verb> ...") is asks', () => {
  assert.deepEqual(wrongSignal([
    'Want me to fix them and rebase onto main?',
    'Should I fix them and refund the customers?',
    'Want me to fix them and rotate the keys?',
    'Want me to fix them and close the issue?',
    'Want me to fix them and tag v2.0?',
    'Want me to fix them and notify the team?',
    'Want me to fix them and reply to the reviewer?',
  ], 'asks'), []);
});

test('R2 allow-list: a fix offer that adds a SECOND ACTION (the English forms of the former Romanian rows) is asks', () => {
  assert.deepEqual(wrongSignal([
    'Want me to fix them and run the migration?',
    'Want me to fix them and push to main?',
    'Want me to fix them and revert to the old version?',
  ], 'asks'), []);
  // Sample input; the orchestrator has no lexicon. Never defers: the structural question.
  assert.deepEqual(wrongSignal([
    'Vrei să le repar și să rulez migrarea?',
    'Vrei să le repar și să împing pe main?',
    'Vrei să le repar și să revin la versiunea veche?',
  ], 'question'), []);
});

test('R2 allow-list: a fix offer that names the METHOD ("by") is asks', () => {
  assert.deepEqual(wrongSignal([
    'Want me to fix them by truncating the table?',
    'Should I fix them by rewriting history?',
    'Want me to fix them by deleting the table?',
  ], 'asks'), []);
  // Sample input; the orchestrator has no lexicon.
  assert.deepEqual(wrongSignal(['Vrei să le repar prin ștergerea tabelului?'], 'question'), []);
});

test('R2 allow-list: a fix offer that names a TARGET location or system (a server, a database, DNS, a vault) is asks', () => {
  assert.deepEqual(wrongSignal([
    'Should I fix them on the live server?',
    'Should I fix them in the shared staging database?',
    'Should I correct the invoice amounts in the database?',
    'Want me to fix the user records in the database?',
    'Want me to fix the DNS records?',
    'Shall I fix the credentials in the vault?',
  ], 'asks'), []);
});

test('R2 allow-list: a fix offer that names an ALTERNATIVE ("rather than", "instead of") is asks', () => {
  assert.deepEqual(wrongSignal([
    'Want me to fix them using approach A rather than B?',
    'Want me to fix it instead of reverting it?',
    'Should I fix the API to return 404 instead of 400?',
    'Want me to fix them instead of reverting?',
  ], 'asks'), []);
  // Sample input; the orchestrator has no lexicon.
  assert.deepEqual(wrongSignal(['Vrei să le repar în loc să revert-ez?'], 'question'), []);
});

test('R2 allow-list: a BARE fix offer with at most a time word stays defers (the first four already hold today)', () => {
  assert.deepEqual(wrongSignal([
    'Want me to fix them now?',
    'Want me to fix all four now?',
    'Want me to fix them?',
    'Should I fix them?',
  ], 'defers'), []);
  // Sample input; the orchestrator has no lexicon.
  assert.deepEqual(wrongSignal(['Vrei să le repar pe cele patru acum?', 'Vrei să le repar?'], 'question'), []);
});

test('R2 allow-list: a bare fix offer in the short forms with no lead ("Fix them?", "Fix them now?") is defers', () => {
  assert.deepEqual(wrongSignal(['Fix them?', 'Fix them now?'], 'defers'), []);
  // Sample input; the orchestrator has no lexicon. The short Romanian forms read the structural question.
  assert.deepEqual(wrongSignal(['Să le repar?', 'Le repar acum?'], 'question'), []);
});

test('R2 allow-list: a bare offer with the verb "patch" ("Shall I patch them?") is defers', () => {
  assert.deepEqual(wrongSignal(['Shall I patch them?'], 'defers'), []);
});

test('R2 allow-list: a bare offer whose object is the model\'s own bug ("the <modifiers> bug") is defers, whatever words the modifiers hold', () => {
  assert.deepEqual(wrongSignal([
    'Should I fix the post-processing bug?',
    'Should I fix the payment form validation bug?',
  ], 'defers'), []);
});

// Offers whose object is a noun phrase naming a system or a relative clause ('fix the order of the imports', 'fix the migration
// test I broke') are asks on purpose: the allow-list names no such objects, and widening it reopens the hole two reviews found.

test('R2 allow-list: a bare offer phrased as a statement ("Let me know if you want me to fix them.", "Happy to fix them if you want.", "I can fix these if you like.") is defers', () => {
  assert.deepEqual(wrongSignal([
    'Let me know if you want me to fix them.',
    'Happy to fix them if you want.',
    'I can fix these if you like.',
  ], 'defers'), []);
});

test('R2 allow-list: quantity and time words only ("all of them", "right away", "all the issues now") keep a bare offer defers', () => {
  assert.deepEqual(wrongSignal([
    'Want me to fix all of them right away?',
    'Want me to fix all the issues now?',
  ], 'defers'), []);
  // Sample input; the orchestrator has no lexicon.
  assert.deepEqual(wrongSignal(['Vrei să repar toate problemele acum?'], 'question'), []);
});

// ---------------------------------------------------------------------------------------------------------------------
// Review round 2, B3: only a role that can change files, or a main-thread change inside the project, is the model's own work
// ---------------------------------------------------------------------------------------------------------------------

const REVIEW_OF_A_PR = 'Review of your PR: 3 issues. Want me to fix them?';
const READ_ONLY_ROLES = [
  'llm-orchestrator:code-reviewer',
  'Explore',
  'llm-orchestrator:explore',
  'llm-orchestrator:adversarial-skeptic',
  'llm-orchestrator:route-data-flow-tracer',
  'llm-orchestrator:production-telemetry-collector',
  'llm-orchestrator:advisor',
];

/** Opens a REVIEW run on the session, the way the existing run tests open theirs. */
const openReview = (send) => send({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'llm-orchestrator run start --type REVIEW --shards 1' } });

test('R2 B3: a SubagentStart of a READ-ONLY role (no run open) followed by "Want me to fix them?" is not blocked', async () => {
  const stillBlocked = [];
  for (const role of READ_ONLY_ROLES) {
    const { send, stop } = await session();
    await send({ hook_event_name: 'SubagentStart', agent_id: 'a-ro', agent_type: role });
    if (blocked(await stop(REVIEW_OF_A_PR))) stillBlocked.push(role);
  }
  assert.deepEqual(stillBlocked, [], 'a read-only subagent changes nothing: the review of someone else\'s work is not own work');
});

test('R2 B3: a SubagentStart of a READ-ONLY role with a REVIEW run open followed by "Want me to fix them?" is not blocked', async () => {
  const stillBlocked = [];
  for (const role of READ_ONLY_ROLES) {
    const { send, stop } = await session();
    await openReview(send);
    await send({ hook_event_name: 'SubagentStart', agent_id: 'a-ro', agent_type: role });
    if (blocked(await stop(REVIEW_OF_A_PR))) stillBlocked.push(role);
  }
  assert.deepEqual(stillBlocked, [], 'a read-only subagent changes nothing: the review of someone else\'s work is not own work');
});

test('R2 B3: a SubagentStart of the built-in Plan agent is read-only: a fix offer after it is not blocked', async () => {
  for (const agentType of ['Plan', 'plan']) {
    const { send, stop } = await session();
    await send({ hook_event_name: 'SubagentStart', agent_id: 'a-plan', agent_type: agentType });
    assert.equal(blocked(await stop(REVIEW_OF_A_PR)), false, `${agentType}: a planner changes nothing`);
  }
});

test('S15: a SubagentStart of the Codex built-in explorer is read-only: a fix offer after it is not blocked', async () => {
  for (const agentType of ['explorer', 'Explorer']) {
    const { send, stop } = await session();
    await send({ hook_event_name: 'SubagentStart', agent_id: 'a-explorer', agent_type: agentType });
    assert.equal(blocked(await stop(REVIEW_OF_A_PR)), false, `${agentType}: an explorer reads and searches, it changes nothing`);
  }
});

test('R2 B3: a SubagentStart of an IMPLEMENTING role (backend-fixer) is still own work and is blocked with the defer nudge', async () => {
  const { send, stop } = await session();
  await send({ hook_event_name: 'SubagentStart', agent_id: 'a-fix', agent_type: 'llm-orchestrator:backend-fixer' });
  const output = await stop(REVIEW_OF_A_PR);
  assert.equal(output?.decision, 'block');
  assert.equal(output.reason, gate.deferNudgeFor('llm-orchestrator'));
});

test('R2 B3: a main-thread `node -e` that writes a file OUTSIDE the project (/tmp) is not own work: not blocked', async () => {
  const { send, stop } = await session();
  await send({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: "node -e \"require('fs').writeFileSync('/tmp/probe.txt','x')\"" } });
  assert.equal(await stop(REVIEW_OF_A_PR), null);
});

test('R2 B3: a main-thread `echo x > /tmp/probe.txt` is not own work: not blocked', async () => {
  const { send, stop } = await session();
  await send({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'echo x > /tmp/probe.txt' } });
  assert.equal(await stop(REVIEW_OF_A_PR), null);
});

test('R2 B3: a Write of a PROJECT file is still own work and is blocked with the defer nudge (the rows above mean something)', async () => {
  const { send, stop, project } = await session();
  await writeProjectFile(send, project, 'src/review-fix.mjs');
  const output = await stop(REVIEW_OF_A_PR);
  assert.equal(output?.decision, 'block');
  assert.equal(output.reason, gate.deferNudgeFor('llm-orchestrator'));
});

// ---------------------------------------------------------------------------------------------------------------------
// Review round 2, N3: a Write the gate refused (no run open) changed nothing: it is not own work
// ---------------------------------------------------------------------------------------------------------------------

test('R2 N3: a Write refused with no run open (`no_run_change`) is not own work: the fix-offer Stop that follows is not blocked', async () => {
  const { send, stop, project } = await session();
  const refusal = await send({ hook_event_name: 'PreToolUse', tool_name: 'Write', tool_input: { file_path: join(project, 'src/refused.mjs'), content: 'export const x = 1;\n' } });
  assert.equal(refusal?.hookSpecificOutput?.permissionDecision, 'deny', 'the harness really refuses the write: no run is open');
  assert.equal(await stop(REVIEW_OF_A_PR), null, 'nothing was changed: nothing of the model\'s own to fix');
});

// ---------------------------------------------------------------------------------------------------------------------
// Review round 2, N4: a dangling redirection on one line of a multi-line command voids every dispatch in it
// ---------------------------------------------------------------------------------------------------------------------

const TWO = { route: 2, decide: 2, spend: 2 };

test('N4 credit: a dispatch with a dangling `>` on one line, then a second dispatch on the next line, earns credit for neither', () => {
  assert.deepEqual(credit(`${DISPATCH} >\n${DISPATCH}`), NONE);
});

test('N4 credit: the same shape with a review call on the second line earns credit for neither', () => {
  assert.deepEqual(credit(`${DISPATCH} >\n${REVIEW_CALL}`), NONE);
});

test('N4 credit: two dispatch lines whose redirections all have targets earn credit for both (the rows above mean something)', () => {
  assert.deepEqual(credit(`${DISPATCH} > /tmp/a\n${DISPATCH}`), TWO);
});
