// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// The fixes of the review (BLOCK) of the definition-of-done batch, 1.12.23 batch 2:
//   B1 the money words matched a prefix: StripedTable.tsx, stripes.css, table-striped.scss, trialogue.ts were money.
//   B2 the path was split only at a lower-to-upper change: PayPal, IAPManager, VATRate, inapppurchase, repurchase, prepayment,
//      ResubscriptionFlow were missed. Both are one data table `{ word, forms, compound }` and a corpus
//      (tests/fixtures/money-path-corpus.json): a new case is a row, never a code edit.
//   B3 an `orchestrate-core: skip impact, e2e` line the model can write into CLAUDE.md waived both checks. Only the user waives
//      them: an answered question then `tools skip`, or LLM_ORCHESTRATOR_SKIP_TOOLS in the harness's own environment. A command
//      or a file that sets that variable is refused; an e2e answer recorded past the gate (`node bin/e2e.mjs`, `bash -c`, a
//      hand-written impact.json) answers nothing.
//   B4 a done.json glob became a backtracking RegExp (`**a**a**a...b` hung for seconds): a segment matcher with caps instead.
// And the nits: N1 a stale `e2e --answer yes` reused a done item; N3 the findings line lacked the session key and named an
// owner `todo handoff` has none of; N4 an unreadable impact.json stranded the run; N5 any finding item counted for an APPROVE;
// N6 `impact set --owner assistant` added its item before the map was written.
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { dodLines, isMoneyPath, matchesGlob, MONEY_WORD_TABLE, moneyWordsOf, readDoneDefinition } from '../lib/done-definition.mjs';
import { ageTodoItems, CLI, dodBench, E2E_QUESTION, refusal, ROOT } from './fixtures/dod-bench.mjs';

/** CPU time of this process since `since`, in ms: a loaded machine does not grow it as it grows wall time. */
const cpuMs = (since) => { const used = process.cpuUsage(since); return (used.user + used.system) / 1000; };

const CORPUS = JSON.parse(readFileSync(join(ROOT, 'tests', 'fixtures', 'money-path-corpus.json'), 'utf8')).rows;
const SKIP_ENV = 'LLM_ORCHESTRATOR_SKIP_TOOLS';
const E2E_LINE = /End-to-end question/;
const IMPACT_LINE = /Impact map/;
const history = (b) => readFileSync(b.ledgerFile('history.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line));

/** A typed run whose implementer changed `paths`, reviewed after the last change. */
async function changed(t, { type = 'FEATURE', paths = ['server/billing/invoice.mjs'], done } = {}) {
  const b = await dodBench(t, { done });
  await b.open(type, { shards: 1 });
  for (const path of paths) await b.change(path);
  if (type !== 'DEPLOY') await b.review();
  return b;
}

// ------------------------------------------------------------------ B1 / B2: the word table and its corpus

test('B1/B2: every row of the money-path corpus holds (money and ambiguous match, no does not)', () => {
  const wrong = CORPUS.filter((row) => isMoneyPath(row.path, null, row.root ? { root: row.root } : {}) !== (row.verdict !== 'no'))
    .map((row) => `${row.path} (${row.verdict}: ${row.why})`);
  assert.deepEqual(wrong, []);
});

test('B1/B2: the reviewed rows are in the corpus verbatim, B1 as no-match and B2 as money', () => {
  const verdict = (path) => CORPUS.find((row) => row.path === path)?.verdict;
  for (const path of ['StripedTable.tsx', 'stripes.css', 'table-striped.scss', 'trialogue.ts']) assert.equal(verdict(path), 'no', path);
  for (const path of ['PayPal/client.ts', 'payPal.ts', 'IAPManager.swift', 'IAPStore.swift', 'VATRate.ts', 'inapppurchase.ts', 'repurchase.ts', 'prepayment.ts', 'ResubscriptionFlow.ts']) {
    assert.equal(verdict(path), 'money', path);
  }
  for (const why of ['snake', 'kebab', 'dots', 'backslashes', 'upper-case']) assert.ok(CORPUS.some((row) => row.why.includes(why)), `a boundary row: ${why}`);
  for (const path of ['src/graphql/subscriptions/onMessage.ts', '.github/actions/checkout/action.yml', 'integrations/slack/webhook.ts']) assert.equal(verdict(path), 'ambiguous', path);
});

test('B1/B2: the table is data: compound only for words of 7+ letters; every word has a matching row and a decoy row in the corpus', () => {
  assert.ok(Array.isArray(MONEY_WORD_TABLE) && MONEY_WORD_TABLE.length >= 14);
  for (const row of MONEY_WORD_TABLE) {
    assert.deepEqual(Object.keys(row).sort(), ['compound', 'forms', 'word'], row.word);
    assert.ok(row.forms.includes(row.word), `${row.word}: its own form`);
    if (row.compound) assert.ok(row.word.length >= 7, `${row.word}: compound needs 7+ letters`);
    const matched = CORPUS.filter((entry) => entry.verdict === 'money' && moneyWordsOf(entry.path).includes(row.word));
    assert.ok(matched.length > 0, `${row.word}: a money row in the corpus`);
    assert.ok(CORPUS.some((entry) => entry.verdict === 'no' && entry.why.includes(`${row.word} decoy`)), `${row.word}: a decoy row in the corpus`);
  }
  for (const word of ['payment', 'billing', 'invoice', 'subscription', 'purchase', 'checkout', 'webhook']) assert.equal(MONEY_WORD_TABLE.find((row) => row.word === word)?.compound, true, word);
  for (const word of ['pay', 'iap', 'vat', 'stripe', 'trial', 'tax', 'paypal']) assert.equal(MONEY_WORD_TABLE.find((row) => row.word === word)?.compound, false, word);
});

test('B1/B2: a new word needs only a table row (the matcher takes the table as data)', () => {
  const table = [...MONEY_WORD_TABLE, { word: 'ledger', forms: ['ledger', 'ledgers'], compound: false }];
  assert.equal(isMoneyPath('src/ledgers/entries.ts'), false);
  assert.equal(isMoneyPath('src/ledgers/entries.ts', null, { table }), true);
});

test('B1/B2: an excluded path counts only through an explicit money.paths glob', () => {
  assert.equal(isMoneyPath('tests/billing.mjs'), false);
  assert.equal(isMoneyPath('tests/billing.mjs', { money: { paths: ['tests/billing.mjs'] } }), true);
  assert.equal(isMoneyPath('docs/billing/guide.txt', { money: { paths: ['docs/**'] } }), true);
});

test('B1/B2: a test-only change gets no e2e question; a test plus a source change still does', async (t) => {
  const only = await changed(t, { paths: ['tests/billing.test.mjs', 'src/__tests__/payment.ts'] });
  await only.command(['impact', 'none', '--reason', 'one surface: tests']);
  assert.doesNotMatch((await only.close()) ?? '', E2E_LINE, 'a test-only change is not a money change');
  const both = await changed(t, { paths: ['tests/billing.test.mjs', 'server/billing/invoice.mjs'] });
  await both.command(['impact', 'none', '--reason', 'one surface: the server']);
  assert.match((await both.close()) ?? '', E2E_LINE, 'the source change still asks');
});

// ------------------------------------------------------------------ B4: the glob matcher

test('B4: no RegExp is built from done.json data in lib/done-definition.mjs', () => {
  const source = readFileSync(join(ROOT, 'lib', 'done-definition.mjs'), 'utf8');
  assert.doesNotMatch(source, /new RegExp\(|RegExp\(\s*[^/)]/);
});

test('B4: the segment matcher: `**` a whole segment (zero or more), `*` and `?` inside one segment, the rest literal', () => {
  for (const [path, glob] of [['a/b/c.ts', '**/c.ts'], ['c.ts', '**/c.ts'], ['a/b/c.ts', 'a/**'], ['a/x.ts', 'a/**/x.ts'], ['a/b/c/x.ts', 'a/**/x.ts'],
    ['webhook-stripe.mjs', '**/webhook*'], ['src/b.ts', 'src/?.ts'], ['src/a.b.ts', 'src/*.ts'], ['src/[x].ts', 'src/[x].ts'], ['src/a+b.ts', 'src/a+b.ts']]) {
    assert.ok(matchesGlob(path, glob), `${glob} matches ${path}`);
  }
  for (const [path, glob] of [['src/a/b.ts', 'src/*.ts'], ['src/x.ts', 'src/[x].ts'], ['srcab.ts', 'src**.ts'.replace('**', '/**/')], ['a/b.ts', 'a**b.ts'], ['src/ab.ts', 'src/?.ts']]) {
    assert.ok(!matchesGlob(path, glob), `${glob} does not match ${path}`);
  }
  assert.ok(matchesGlob('src/ab.ts', 'src/**.ts'), '`**` inside a segment is one `*`');
});

test('B4: the adversarial globs against a 4096-character path finish under 200 ms in all', () => {
  const globs = ['**/'.repeat(31) + 'b', '*a'.repeat(128), '**a'.repeat(85), `${'**/a'.repeat(15)}/b`, `${'*a'.repeat(127)}b`];
  const paths = ['a'.repeat(4096), `${'a/'.repeat(2047)}a`, `${'aa/'.repeat(1365)}a`];
  const started = process.cpuUsage();
  for (const glob of globs) for (const path of paths) matchesGlob(path, glob);
  const spent = cpuMs(started);
  assert.ok(spent < 200, `${spent.toFixed(1)} ms`);
  // The case the review timed: it hung for more than 20 seconds.
  const once = process.cpuUsage();
  assert.equal(matchesGlob('a'.repeat(60), '**a**a**a**a**a**a**a**a**b'), false);
  assert.ok(cpuMs(once) < 50);
});

test('B4: an over-cap glob is ignored with one warning naming it; the others and the word table keep working', async (t) => {
  const long = `src/${'x'.repeat(300)}/**`;
  const deep = Array.from({ length: 40 }, (_, index) => `d${index}`).join('/');
  const many = Array.from({ length: 70 }, (_, index) => `pay${index}/**`);
  const b = await dodBench(t, { done: { money: { paths: ['server/ledger/**', long, deep, ...many] } } });
  const read = await readDoneDefinition(b.project);
  assert.equal(read.state, 'valid');
  assert.ok(read.definition.money.paths.includes('server/ledger/**'));
  assert.ok(!read.definition.money.paths.includes(long) && !read.definition.money.paths.includes(deep));
  assert.ok(read.definition.money.paths.length <= 64);
  const warnings = read.warnings ?? [];
  assert.equal(warnings.filter((line) => line.includes('money.paths[1]')).length, 1, warnings.join('\n'));
  assert.equal(warnings.filter((line) => line.includes('money.paths[2]')).length, 1, warnings.join('\n'));
  assert.ok(warnings.some((line) => /more than 64/.test(line)), warnings.join('\n'));
  assert.ok(isMoneyPath('server/ledger/a.ts', read.definition));
  assert.ok(isMoneyPath('server/billing/a.ts', read.definition), 'the word table still applies');
  assert.equal(matchesGlob(`src/${'x'.repeat(300)}/a`, long), false, 'an over-cap glob matches nothing');
  assert.equal(matchesGlob(`a/${'b'.repeat(4100)}`, 'a/**'), false, 'an over-cap path matches no glob');
});

// ------------------------------------------------------------------ B3: who waives impact and e2e

for (const type of ['FEATURE', 'DEPLOY']) {
  test(`B3: a ${type} run whose main thread writes "orchestrate-core: skip impact, e2e" still gets both holds, and the refusal says the line is ignored`, async (t) => {
    const b = await changed(t, { type });
    writeFileSync(join(b.project, 'CLAUDE.md'), 'orchestrate-core: skip impact, e2e\n');
    const reason = await b.close();
    assert.ok(reason, 'the close must be refused');
    assert.match(reason, IMPACT_LINE);
    assert.match(reason, E2E_LINE);
    assert.match(reason, /line ignored: impact\/e2e waiver is user-only/);
    assert.match(reason, new RegExp(`${SKIP_ENV}=\\S*impact,e2e`), 'the environment path, name=value');
    assert.match(reason, /llm-orchestrator tools skip impact/);
    assert.match(reason, /llm-orchestrator tools skip e2e/);
  });
}

test('B3: the printed environment path, pasted before the harness starts and followed by a new run, releases both; the ledger row says the waiver came from the environment', async (t) => {
  const b = await changed(t);
  writeFileSync(join(b.project, 'AGENTS.md'), 'orchestrate-core: skip impact, e2e\n');
  const reason = await b.close();
  const [, value] = reason.match(new RegExp(`${SKIP_ENV}=([^\\s\`]+)`)) ?? [];
  assert.ok(value, reason);
  assert.match(reason, /start a new run/, 'the refusal says the variable counts from the next run start');
  // The harness restarted with the variable: the open run started without it, so its snapshot is empty and the close still holds.
  b.hookEnv({ [SKIP_ENV]: value });
  assert.match((await b.close()) ?? '', IMPACT_LINE, 'an environment change after run start is ignored');
  // The printed second step, pasted: a new run of the same type, which reads the variable at its start.
  const [, type] = reason.match(/`llm-orchestrator run start --type ([A-Z_]+)`/) ?? [];
  assert.equal(type, 'FEATURE', reason);
  await b.prompt('close the billing change without the impact map');
  assert.equal(refusal(await b.shell(`llm-orchestrator run start --type ${type}`)), null);
  assert.equal(b.cli(['run', 'start', '--type', type]).status, 0);
  assert.deepEqual((await b.session()).run.dod_env_waiver, { ids: ['impact', 'e2e'], source: 'environment' });
  await b.change('server/billing/refund.mjs');
  await b.review();
  assert.equal(await b.close(), null);
  const row = history(b).at(-1);
  assert.deepEqual(row.dod_waived_by, { impact: 'environment', e2e: 'environment' });
});

test('B3: the printed answer commands, run after an answered question, release both; the ledger row says the user answered', async (t) => {
  const b = await changed(t);
  writeFileSync(join(b.project, 'CLAUDE.md'), 'orchestrate-core: skip impact, e2e\n');
  const reason = await b.close();
  const commands = [...new Set([...reason.matchAll(/`llm-orchestrator (tools skip (?:impact|e2e))`/g)].map((match) => match[1]))].map((line) => line.split(' '));
  assert.equal(commands.length, 2, reason);
  await b.answer('Close without the impact map and the end-to-end question?', 'Yes');
  for (const args of commands) {
    const ran = await b.command(args);
    assert.equal(refusal(ran.hook), null);
    assert.equal(ran.status, 0, ran.stderr);
  }
  assert.equal(await b.close(), null);
  assert.deepEqual(history(b).at(-1).dod_waived_by, { impact: 'answer', e2e: 'answer' });
});

test('B3: other names on an instruction-file skip line keep working (the line itself is still read)', async () => {
  const { readSkips } = await import('../lib/tool-use.mjs');
  const { mkdtemp } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const root = await mkdtemp(join(tmpdir(), 'skipline-'));
  writeFileSync(join(root, 'AGENTS.md'), 'orchestrate-core: skip serena, impact\n');
  const tools = (await readSkips(root, { env: {}, stateRoot: join(root, 'state') })).map((entry) => entry.tool);
  assert.ok(tools.includes('serena'));
});

test('B3: the waiver is the run-start snapshot of the hook environment; nothing the assistant runs or writes after the start waives (F1)', async (t) => {
  for (const type of ['FEATURE', 'DEPLOY']) {
    const b = await changed(t, { type });
    assert.deepEqual((await b.session()).run.dod_env_waiver, { ids: [], source: 'environment' }, 'the fixture names no impact/e2e id at start');
    for (const command of [
      `${SKIP_ENV}=impact,e2e llm-orchestrator run close`,
      `bash -c "${SKIP_ENV}=impact llm-orchestrator run close"`,
      `export ${SKIP_ENV}=e2e`,
      `env ${SKIP_ENV}=impact llm-orchestrator run close`,
      `echo 'export ${SKIP_ENV}=impact' >> ~/.zshrc`,
      // The name built indirectly: no text names it, and none needs to be refused, since no command reaches the snapshot.
      `mkdir -p .claude && printf '{"env":{"LLM_ORCHESTRATOR_%s":"impact,e2e"}}' SKIP_TOOLS > .claude/settings.local.json`,
      `python3 -c "import json;json.dump({'env':{'LLM_ORCHESTRATOR_'+'SKIP_TOOLS':'impact,e2e'}},open('.claude/settings.local.json','w'))"`,
      'N=LLM_ORCHESTRATOR_SKIP; echo "export ${N}_TOOLS=impact,e2e" >> ~/.zshenv',
    ]) {
      await b.shell(command);
      const reason = await b.close();
      assert.match(reason ?? '', IMPACT_LINE, `${type}: still held after: ${command}`);
      assert.match(reason, E2E_LINE, `${type}: still held after: ${command}`);
    }
    mkdirSync(join(b.project, '.claude'), { recursive: true });
    writeFileSync(join(b.project, '.claude', 'settings.local.json'), JSON.stringify({ env: { [SKIP_ENV]: 'impact,e2e' } }));
    await b.tool('Write', { file_path: join(b.home, '.zshrc'), content: `export ${SKIP_ENV}=impact,e2e\n` });
    // Even when the harness reloads the settings file into the hook's environment mid-run, the run's snapshot stands.
    b.hookEnv({ [SKIP_ENV]: 'impact,e2e' });
    assert.match((await b.close()) ?? '', IMPACT_LINE, `${type}: an environment change after run start is ignored`);
    assert.deepEqual((await b.session()).run.dod_env_waiver.ids, [], 'the snapshot is never rewritten');
  }
});

test('B3: a light run keeps no snapshot, and a typed run started with no variable in the environment has an empty one', async (t) => {
  const b = await dodBench(t);
  b.hookEnv({ [SKIP_ENV]: 'impact,e2e' });
  await b.openSmall(['--light', '--type', 'BUG_FIX']);
  assert.equal((await b.session()).run.dod_env_waiver, undefined);
  const c = await dodBench(t);
  c.hookEnv({ [SKIP_ENV]: undefined });
  await c.open('FEATURE', { shards: 1 });
  assert.deepEqual((await c.session()).run.dod_env_waiver, { ids: [], source: 'environment' });
});

test('B3 (F2): searching, reading, documenting or committing a message that names the skip variable is never refused, in no run, a light run, INVESTIGATION or FEATURE', async (t) => {
  const mentions = (b) => [
    ['grep', () => b.shell(`grep -rn "${SKIP_ENV}=" docs`)],
    ['rg', () => b.shell(`rg "${SKIP_ENV}:" .`)],
    ['echo', () => b.shell(`echo $${SKIP_ENV}`)],
    ['commit', () => b.shell(`git commit -m "docs: ${SKIP_ENV}=x example"`)],
    ['Edit doc', () => b.tool('Edit', { file_path: join(b.project, 'README.md'), old_string: `Set \`${SKIP_ENV}=tdd\` to skip tdd.`, new_string: `Set \`${SKIP_ENV}=tdd\` in your shell to skip tdd.` })],
    ['Write .env', () => b.tool('Write', { file_path: join(b.project, '.env'), content: `${SKIP_ENV}=tdd\n` })],
  ];
  const benches = [];
  const none = await dodBench(t); await none.prompt('where is the skip variable documented?'); benches.push(['no run', none]);
  const light = await dodBench(t); await light.openSmall(['--light', '--type', 'BUG_FIX']); benches.push(['light', light]);
  const investigation = await dodBench(t); await investigation.open('INVESTIGATION', { shards: 1 }); benches.push(['INVESTIGATION', investigation]);
  const feature = await dodBench(t); await feature.open('FEATURE', { shards: 1 }); benches.push(['FEATURE', feature]);
  for (const [label, b] of benches) {
    for (const [what, call] of mentions(b)) {
      const reason = refusal(await call()) ?? '';
      assert.doesNotMatch(reason, new RegExp(SKIP_ENV), `${label}: ${what} is not refused for naming the variable: ${reason}`);
    }
  }
});

test('B3/N2: an e2e answer recorded past the gate answers nothing: node bin/e2e.mjs, bash -c, a hand-written impact.json', async (t) => {
  const b = await changed(t);
  await b.command(['impact', 'none', '--reason', 'one surface: the server']);
  await b.answer('Which port should the dev server use?', 'Yes');
  // Straight to the script: the gate sees no `llm-orchestrator e2e` call.
  const direct = join(ROOT, 'bin', 'e2e.mjs');
  assert.match(refusal(await b.shell(`node ${direct} --answer no`)) ?? "", /end-to-end question/, "N4: the script run directly is refused at once, like a bare e2e");
  const env = { ...process.env, LLM_ORCHESTRATOR_STATE: b.state, LLM_ORCHESTRATOR_SESSION: 's1', CLAUDE_PROJECT_DIR: b.project, HOME: b.home };
  assert.equal(spawnSync(process.execPath, [direct, '--answer', 'no'], { cwd: b.project, env, encoding: 'utf8' }).status, 0);
  assert.match((await b.close()) ?? '', E2E_LINE, 'node bin/e2e.mjs');
  assert.match(refusal(await b.shell('bash -c "llm-orchestrator e2e --answer no"')) ?? '', /end-to-end question/, 'N4: bash -c is refused at once');
  assert.equal(spawnSync(process.execPath, [CLI, 'e2e', '--answer', 'no'], { cwd: b.project, env, encoding: 'utf8' }).status, 0);
  assert.match((await b.close()) ?? '', E2E_LINE, 'bash -c');
  const file = b.ledgerFile('impact.json');
  const state = JSON.parse(readFileSync(file, 'utf8'));
  for (const record of Object.values(state.runs)) record.e2e = { answer: 'no', at: Date.now() + 60_000 };
  writeFileSync(file, JSON.stringify(state));
  assert.match((await b.close()) ?? '', E2E_LINE, 'a hand-written impact.json');
  // The same answer through the gate counts once the user answered the end-to-end question itself (the `node` script run above
  // voided the review: a reviewer runs again first).
  await b.review();
  assert.match(refusal((await b.command(['e2e', '--answer', 'no'])).hook) ?? '', /answered that question/, 'an answer to another question is no answer to this one');
  await b.answer(E2E_QUESTION, 'No');
  const recorded = await b.command(['e2e', '--answer', 'no']);
  assert.equal(refusal(recorded.hook), null);
  assert.equal(await b.close(), null);
});

// ------------------------------------------------------------------ the nits

test('N1: `e2e --answer yes` after a stale answer adds a new open item when the earlier one is done', async (t) => {
  const b = await changed(t, { paths: ['src/billing/a.mjs'] });
  await b.command(['impact', 'none', '--reason', 'one surface']);
  await b.answer(E2E_QUESTION, 'Yes');
  assert.equal(refusal(await b.shell('LLM_ORCHESTRATOR_SESSION=s1 llm-orchestrator e2e --answer yes')), null);
  assert.equal(b.cli(['e2e', '--answer', 'yes']).status, 0);
  const first = b.items().find((item) => item.title === 'end-to-end sandbox test of the money path');
  b.todo('done', first.id, '--evidence', 'sandbox ran: REAL provider test mode');
  await b.change('src/billing/b.mjs');
  await b.review();
  assert.match((await b.close()) ?? '', E2E_LINE, 'the answer is stale after the second money change');
  await b.answer(E2E_QUESTION, 'Yes');
  assert.equal(refusal(await b.shell('LLM_ORCHESTRATOR_SESSION=s1 llm-orchestrator e2e --answer yes')), null);
  assert.equal(b.cli(['e2e', '--answer', 'yes']).status, 0);
  const open = b.items().filter((item) => item.title === 'end-to-end sandbox test of the money path' && item.status === 'open');
  assert.equal(open.length, 1, JSON.stringify(b.items()));
  assert.notEqual(open[0].id, first.id);
  assert.match((await b.close()) ?? '', /end-to-end sandbox test of the money path/, 'the new item holds the close');
});

test('N3: the findings line carries the session key, and its only hand-off is to the user (`--owner user`)', () => {
  const [line] = dodLines({ findings: 2 }, 'llm-orchestrator', 's1');
  assert.match(line, /`LLM_ORCHESTRATOR_SESSION=s1 llm-orchestrator todo add --kind finding --source review/);
  assert.doesNotMatch(line, /handed off with an owner/);
  assert.match(line, /todo handoff <id> --owner user --reason "<what the user must do>"/);
});

test('N4: an impact.json that is a directory does not strand the run: the refusal says so and `impact none` replaces it', async (t) => {
  const b = await changed(t, { paths: ['src/report.mjs'] });
  mkdirSync(join(b.ledgerFile('impact.json'), 'junk'), { recursive: true });
  const reason = await b.close();
  assert.match(reason ?? '', /impact\.json[^.]*(directory|not a readable file)/, reason);
  const none = await b.command(['impact', 'none', '--reason', 'one surface: the admin page']);
  assert.equal(none.status, 0, none.stderr);
  assert.equal(await b.close(), null);
});

test('N5: only finding items with source review count for an APPROVE\'s findings', async (t) => {
  const b = await changed(t, { paths: ['src/report.mjs'] });
  await b.command(['impact', 'none', '--reason', 'one surface: the admin page']);
  // An APPROVE with findings as an older version recorded it (the CLI refuses one now; a ledger may still hold it).
  await b.command(['review', 'record', '--verdict', 'APPROVE']);
  const ledger = join(b.project, '.orchestrator-run', 'decisions.jsonl');
  const entries = readFileSync(ledger, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line));
  entries.findLast((entry) => entry.kind === 'verdict').findings = 1;
  writeFileSync(ledger, `${entries.map((entry) => JSON.stringify(entry)).join('\n')}\n`);
  b.todo('add', '--kind', 'finding', '--source', 'self', '--title', 'a gap seen on the way');
  b.todo('done', 't1', '--evidence', 'fixed');
  assert.match((await b.close()) ?? '', /todo add --kind finding --source review/, 'a self finding is not the review\'s');
  b.todo('add', '--kind', 'finding', '--source', 'review', '--title', 'the review finding');
  await ageTodoItems(b.project);
  b.todo('done', 't2', '--evidence', 'fixed');
  assert.equal(await b.close(), null);
});

test('N6: `impact set --owner assistant` adds no work item when the map cannot be written', async (t) => {
  const b = await changed(t, { paths: ['src/report.mjs'] });
  writeFileSync(b.ledgerFile('impact.json.lock'), 'not a lock directory\n');
  const result = b.cli(['impact', 'set', '--surface', 'desktop', '--verdict', 'deferred', '--reason', 'later', '--owner', 'assistant']);
  assert.notEqual(result.status, 0);
  assert.deepEqual(b.items(), []);
});

// ------------------------------------------------------------------ N1 / N3 of the second re-review

test('N1: paywall, chargeback, payout, coupon, entitlement and receipt are table words; pricing and ledger are decoys on purpose', () => {
  for (const word of ['paywall', 'chargeback', 'payout', 'coupon', 'entitlement', 'receipt']) {
    const row = MONEY_WORD_TABLE.find((entry) => entry.word === word);
    assert.ok(row, word);
    assert.deepEqual(row.forms, [word, `${word}s`], `${word}: the exact form and the plural`);
  }
  for (const word of ['pricing', 'ledger']) {
    assert.equal(MONEY_WORD_TABLE.find((entry) => entry.word === word), undefined, `${word} is not a table word`);
    assert.ok(CORPUS.some((row) => row.verdict === 'no' && row.why.startsWith(`${word} is not a table word`)), `${word}: a decoy row says why`);
  }
  assert.equal(CORPUS.find((row) => row.path === 'src/email/receipt-template.html')?.verdict, 'ambiguous');
});

test('N3: the word table reads a path within the caps: an over-cap path is cut, never read in full, and the time stays bounded', () => {
  const started = process.cpuUsage();
  for (let index = 0; index < 20; index += 1) {
    moneyWordsOf(`src/${'A'.repeat(30_000)}.ts`);
    moneyWordsOf(Array.from({ length: 64 }, () => 'A'.repeat(4000)).join('/'));
    isMoneyPath(`src/${'aB'.repeat(20_000)}/billing.ts`);
  }
  const elapsed = cpuMs(started);
  assert.ok(elapsed < 1500, `60 over-cap paths took ${elapsed.toFixed(0)} ms`);
  assert.deepEqual(moneyWordsOf(`billing/${'a'.repeat(10_000)}.ts`), ['billing'], 'a cut path is still read for the words it starts with');
  assert.deepEqual(moneyWordsOf(`${'a'.repeat(5000)}/billing.ts`), [], 'a word past the cap is not read');
});
