// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// The structured verdict block: one fenced json block that ends a reviewer's message. It replaces only the APPROVE proof of
// the line grammar. INVARIANT: appending a valid block that approves never changes how a message of the line grammar reads
// when that message did not approve; every clause of the block's validity makes an owed outcome that names the clause.
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { DELTA_LIMIT, deltaCheck, OWED_SENTENCES, owedText, reviewState } from '../lib/review-state.mjs';
import { BLOCK_CLAUSES, OWED_REASONS, owedEntry, owedReason, READER_SCAN, readVerdict, REVIEW_RECORD_RULE, reviewerEntry, SECURITY_VERDICT_RULE } from '../lib/security-review.mjs';
import { BLOCK_SAMPLE_CHECK, RANKS, REVIEW_BLOCK_SHAPE, REVIEW_MESSAGE_LIMIT, VERDICT_BLOCK_BRIEF, SEVERITY_RANK } from '../lib/review-tokens.mjs';

const FENCE = '```';
const fenced = (body, { fence = FENCE, info = 'json' } = {}) => `${fence}${info}\n${body}\n${fence}`;
const APPROVE = { verdict: 'APPROVE', findings: [], checks: ['npm test: 12 passed, 0 failed'] };
const finding = (rank, place = 'src/a.js:1') => ({ rank, place, problem: 'the name is wrong', fix: 'rename it' });
const blockOf = (...ranks) => ({ verdict: 'BLOCK', findings: ranks.map((rank, index) => finding(rank, `src/a.js:${index + 1}`)), checks: ['npm test: 1 failed'] });
const OK = fenced(JSON.stringify(APPROVE));
const withBlock = (prose, block = OK) => `${prose}\n\n${block}`;
const owedClass = (message) => { const owed = owedReason(message); return owed?.reason === 'block' ? owed.class : owed?.reason ?? readVerdict(message); };

/** Every string literal of a source file that holds no template expression, evaluated; a literal the scan cannot read is passed over. */
function literalsOf(source) {
  const found = [];
  for (let at = 0; at < source.length; at += 1) {
    const quote = source[at];
    if (source.startsWith('//', at)) { at = source.indexOf('\n', at); if (at < 0) break; continue; }
    if (quote !== '\'' && quote !== '"' && quote !== '`') continue;
    let end = at + 1;
    while (end < source.length && source[end] !== quote && (quote === '`' || source[end] !== '\n')) end += source[end] === '\\' ? 2 : 1;
    if (source[end] !== quote) continue;
    const literal = source.slice(at, end + 1);
    at = end;
    if (quote === '`' && literal.includes('${')) continue;
    try { found.push(new Function(`return ${literal}`)()); } catch { /* no literal */ }
  }
  return found.filter((text) => typeof text === 'string' && text.length > 0 && text.length < 4000);
}

const READER_TESTS = ['review-verdict-holes', 'reviewer-grammar', 'security-records', 'review-proof.property', 'review-invariant.property', 'review-reader-contract', 'review-minor-delta', 'review-minor-rules', 'security-review-gate'];
// Lines of the grammar in the places a reviewer writes them, beside what the existing reader tests hold.
const GENERATED = (() => {
  const keys = ['rank', 'Rank', 'RANK', 'severity', '**rank**', '"rank"', '`severity`'];
  const words = [...RANKS, ...Object.keys(SEVERITY_RANK), 'HIGH', 'Major'];
  const places = [(line) => line, (line) => `> ${line}`, (line) => `- ${line}`, (line) => `## ${line}`, (line) => `| ${line} |`, (line) => `${FENCE}\n${line}\n${FENCE}`, (line) => `{ ${line} }`, (line) => `    ${line}`];
  const out = [];
  for (const key of keys) for (const word of words) for (const place of places) out.push(`Review.\n${place(`${key}: ${word}`)}\nfile:line: a.js:1 x\nverdict: BLOCK`, `${place(`${key}: ${word}`)}\nverdict: APPROVE`);
  for (const line of ['verdict: BLOCK', 'Verdict: **BLOCK**', 'verdict : block', 'verdict: (BLOCK)', '"verdict": "BLOCK"', 'verdict: BLOCK or APPROVE', 'verdict: APPROVE or BLOCK', 'verdict: APPROVE|BLOCK', 'verdict: not BLOCK but APPROVE']) {
    for (const place of places) out.push(place(line), `ok\n${place(line)}\nverdict: APPROVE`, `${place(line)}\n\nfine`);
  }
  out.push(fenced(JSON.stringify(blockOf('minor'))), fenced(JSON.stringify(blockOf('minor'), null, 2)), `rank: nit\n${fenced(JSON.stringify(blockOf('minor')))}`);
  return out;
})();

test('property: a valid APPROVE block appended to a message that reads BLOCK or ambiguous changes nothing', () => {
  const harvested = READER_TESTS.flatMap((name) => literalsOf(readFileSync(fileURLToPath(new URL(`./${name}.test.mjs`, import.meta.url)), 'utf8')));
  const corpus = [...new Set([...harvested, ...GENERATED])].filter((message) => readVerdict(message) === 'BLOCK' || owedReason(message)?.reason === 'ambiguous');
  assert.ok(harvested.filter((message) => readVerdict(message) === 'BLOCK').length >= 40, 'the existing reader tests give BLOCK messages');
  assert.ok(corpus.filter((message) => readVerdict(message) === null).length >= 10, 'the corpus holds ambiguous messages');
  assert.ok(corpus.length >= 400, String(corpus.length));
  const rank = (worst) => (worst ? RANKS.indexOf(worst) : RANKS.indexOf('major'));
  for (const message of corpus) {
    for (const block of [OK, fenced(JSON.stringify(APPROVE, null, 2)), fenced(JSON.stringify(APPROVE), { fence: '~~~' })]) {
      for (const joined of [`${message}\n${block}`, `${message}\n\n${block}\n`, `${message}\r\n${block.replaceAll('\n', '\r\n')}`]) {
        if (joined.length > REVIEW_MESSAGE_LIMIT) continue;
        const label = JSON.stringify(joined.slice(0, 200));
        assert.equal(readVerdict(joined), readVerdict(message), label);
        assert.equal(owedReason(joined)?.reason ?? null, owedReason(message)?.reason ?? null, label);
        if (readVerdict(message) === 'BLOCK') {
          assert.ok(rank(reviewerEntry(joined).worst) <= rank(reviewerEntry(message).worst), `the rank is never lower: ${label}`);
          assert.equal(reviewerEntry(joined).via, 'grammar', label);
        }
      }
    }
  }
});

test('the three clean reviews the line grammar lost read APPROVE with the block, in each form', () => {
  for (const prose of ['Tom & Jerry both pass; a && b holds.', '## Verdict\nAll requirements hold.', 'No finding of any severity was found.', 'The ranking code is right <ok>.']) {
    assert.notEqual(readVerdict(`${prose}\nverdict: APPROVE`), 'APPROVE', `lost without the block: ${prose}`);
    for (const block of [OK, fenced(JSON.stringify(APPROVE, null, 2)), fenced(JSON.stringify(APPROVE), { fence: '~~~~' }), `${OK}\n\n  \n`, OK.replaceAll('\n', '\r\n')]) {
      const message = withBlock(prose, block);
      assert.equal(readVerdict(message), 'APPROVE', JSON.stringify(message));
      assert.equal(owedReason(message), null);
      const entry = reviewerEntry(message, { agent: 'a', mark: 'm', since: 5 });
      assert.deepEqual(entry, { kind: 'verdict', verdict: 'APPROVE', by: 'reviewer', via: 'block', agent: 'a', mark: 'm', since: 5 });
      assert.equal(owedEntry(message), null);
    }
  }
});

test('a clean message of the line grammar still reads APPROVE, and says which path decided', () => {
  assert.equal(reviewerEntry('All requirements hold.\nverdict: APPROVE').via, 'grammar');
  assert.equal(reviewerEntry('rank: minor\nfile:line: a.js:1 x\nverdict: BLOCK').via, 'grammar');
});

test('a check is read for its shape only: its text need not equal a command the gate saw', () => {
  for (const check of ['rtk npm test -- --grep "a b": 3 passed', 'node --test tests/a.test.mjs => exit 0', 'pytest -q', 'проверка: ок']) {
    assert.equal(readVerdict(withBlock('Fine.', fenced(JSON.stringify({ ...APPROVE, checks: [check] })))), 'APPROVE', check);
  }
});

// Each clause of the block's validity, by one message that fails it alone: an APPROVE becomes owed, with the clause named.
const raw = (text) => fenced(text);
const CLAUSE_CASES = {
  key_repeated: [withBlock(`As the brief says, "verdict": "APPROVE" ends it.`), withBlock(fenced('{"verdict": "APPROVE"}')), `${OK}\n\n${OK}`],
  not_last: [`${OK}\nThanks.`, `${OK}\n-- reviewer`, `Fine.\n${OK.slice(0, -3)}`, `> ${OK.replaceAll('\n', '\n> ')}`],
  no_json_fence: [withBlock('Fine.', fenced(JSON.stringify(APPROVE), { info: '' })), withBlock('Fine.', fenced(JSON.stringify(APPROVE), { info: 'js' })), withBlock('Fine.', `${FENCE}json\n${JSON.stringify(APPROVE)}\n~~~`),
    withBlock('Fine.', `    ${FENCE}json\n${JSON.stringify(APPROVE)}\n${FENCE}`)],
  nested: [`Fine.\n${FENCE}${FENCE[0]}markdown\n${OK}`, `~~~\nquoted\n${OK}`, `Fine.\n        ${FENCE}text\n${OK}`],
  key_outside: [withBlock('The "verdict": see below.', raw('{"verdict"\n: "APPROVE", "findings": [], "checks": ["npm test: ok"]}')),
    withBlock('Fine.', raw('{"verdict"\n:"BLOCKED","verdict":"APPROVE","findings":[],"checks":["npm test: ok"]}'))],
  escape: [withBlock('Fine.', raw('{"verdict":"APPROVE","findings":[],"checks":["npm test: ok \\u0041"]}')), withBlock('Fine.', raw('{"verdict":"APPROVE","\\u0066indings":[],"findings":[],"checks":["npm test: ok"]}'))],
  not_json: [withBlock('Fine.', raw('{"verdict":"APPROVE","findings":[],"checks":["npm test: ok"],}')), withBlock('Fine.', raw('{"verdict": APPROVE, "findings": [], "checks": ["npm test: ok"]}')), withBlock('Fine.', raw('"verdict": "APPROVE"'))],
  keys: [withBlock('Fine.', raw('{"verdict":"APPROVE","findings":[]}')), withBlock('Fine.', raw('{"verdict":"APPROVE","findings":[],"checks":["npm test: ok"],"note":"x"}')),
    withBlock('Fine.', raw('{"verdict":"APPROVE","findings":[{"rank":"major","place":"a:1","problem":"p","fix":"f"}],"findings":[],"checks":["npm test: ok"]}').replace('"rank":"major"', '"rank":\n"major"')),
    withBlock('Fine.', raw('{"verdict":"APPROVE","findings":[],"checks":["x"],"checks":["npm test: ok"]}')), withBlock('Fine.', raw('[{"verdict":"APPROVE","findings":[],"checks":["npm test: ok"]}]'))],
  verdict_value: [withBlock('Fine.', raw('{"verdict":"approve","findings":[],"checks":["npm test: ok"]}')), withBlock('Fine.', raw('{"verdict":"APPROVED","findings":[],"checks":["npm test: ok"]}')), withBlock('Fine.', raw('{"verdict":["APPROVE"],"findings":[],"checks":["npm test: ok"]}'))],
  finding: [withBlock('Fine.', raw('{"verdict":"APPROVE","findings":"none","checks":["npm test: ok"]}')), withBlock('Fine.', raw('{"verdict":"APPROVE","findings":[{"place":"a:1","problem":"p","fix":"f"}],"checks":["npm test: ok"]}')),
    withBlock('Fine.', raw('{"verdict":"APPROVE","findings":[{"rank":"\\n","place":"a:1","problem":"p","fix":"f"}],"checks":["npm test: ok"]}'))],
  findings_with_approve: [withBlock('Fine.', raw('{"verdict":"APPROVE","findings":[{"rank":\n"minor","place":"a:1","problem":"p","fix":"f"}],"checks":["npm test: ok"]}'))],
  checks: [withBlock('Fine.', raw('{"verdict":"APPROVE","findings":[],"checks":[]}')), withBlock('Fine.', raw('{"verdict":"APPROVE","findings":[],"checks":[""]}')), withBlock('Fine.', raw('{"verdict":"APPROVE","findings":[],"checks":["..."]}')),
    withBlock('Fine.', raw(`{"verdict":"APPROVE","findings":[],"checks":["${BLOCK_SAMPLE_CHECK}"]}`)), withBlock('Fine.', raw('{"verdict":"APPROVE","findings":[],"checks":"npm test: ok"}')),
    withBlock('Fine.', raw('{"verdict":"APPROVE","findings":[],"checks":["npm test: ok", 3]}'))],
  finding_outside: [withBlock('The outcome is BLOCK.'), withBlock('| severity | place |\n| --- | --- |'), withBlock('- [MAJOR] src/a.js:3: a torn read')],
};

test('each clause of the block turns an APPROVE into an owed verdict that names it', () => {
  for (const [clause, messages] of Object.entries(CLAUSE_CASES)) {
    assert.ok(BLOCK_CLAUSES.includes(clause), clause);
    for (const message of messages) {
      assert.equal(readVerdict(message), null, `${clause}: ${JSON.stringify(message)}`);
      const { n, line, ...owed } = owedReason(message);
      assert.deepEqual(owed, { reason: 'block', class: clause }, JSON.stringify(message));
      assert.equal(typeof line === 'string' && n > 0, clause === 'finding_outside', 'only the line the tripwire holds on is quoted');
      assert.equal(owedEntry(message, { agent: 'a' }).class, clause);
    }
  }
  // The one clause only a BLOCK meets: it stays a BLOCK by the line it holds, with its rank unread.
  const empty = withBlock('Bad.', raw('{"verdict":"BLOCK","findings":[],"checks":["npm test: 1 failed"]}'));
  assert.equal(readVerdict(empty), 'BLOCK');
  assert.equal(reviewerEntry(empty).worst, undefined);
  assert.deepEqual(Object.keys(CLAUSE_CASES).sort(), BLOCK_CLAUSES.filter((clause) => clause !== 'block_without_finding').sort());
  assert.ok(OWED_REASONS.indexOf('block') < OWED_REASONS.indexOf('key_elsewhere') && OWED_REASONS.indexOf('block') > OWED_REASONS.indexOf('ambiguous'));
  assert.match(owedText({ reason: 'block', class: 'not_last' }), /class in the data names the clause/);
  assert.ok(OWED_SENTENCES.block);
});

test('a BLOCK or a record beside an APPROVE block is a BLOCK or owed, never an approval', () => {
  for (const [message, reads] of [
    [withBlock('rank: minor\nfile:line: a.js:1 x'), 'BLOCK'],
    [withBlock('verdict: BLOCK'), 'BLOCK'],
    [withBlock('> severity: HIGH'), 'BLOCK'],
    [withBlock('Fine.', raw('{"verdict":"BLOCK","verdict":"APPROVE","findings":[],"checks":["npm test: ok"]}')), null],
    [withBlock('Fine.', raw('{"verdict":"BLOCK",\n"verdict":"APPROVE","findings":[],"checks":["npm test: ok"]}')), 'BLOCK'],
    [withBlock('Fine.', raw('{"verdict"\n:"BLOCK","verdict":"APPROVE","findings":[],"checks":["npm test: ok"]}')), null],
    [withBlock('Fine.', raw('{"verdict":\n"BLOCK","verdict":"APPROVE","findings":[],"checks":["npm test: ok"]}')), null],
    [withBlock('Fine.', raw('{"verdict"\n: "APPROVE", "findings": [], "checks": ["npm test: ok"]}')), null],
    [withBlock('Fine.', raw('{"verdict":"APPROVE","findings":[],"checks":["npm test: rank: major seen"]}')), 'BLOCK'],
    [withBlock('Fine.', raw('{"verdict":"APPROVE","findings":[],"checks":["grep BLOCK: none"]}')), null],
    [withBlock('verdict: APPROVE or BLOCK'), null],
  ]) assert.equal(readVerdict(message), reads, JSON.stringify(message));
});

test('a valid BLOCK block gives the records, the ranks, the worst rank and the place from its findings', () => {
  const one = withBlock('Three defects, the blocker flag among the words.', fenced(JSON.stringify(blockOf('minor', 'nit', 'minor'))));
  const entry = reviewerEntry(one, { seat: 'code' });
  assert.equal(entry.verdict, 'BLOCK');
  assert.equal(entry.records, 3, 'a one-line block counts each finding');
  assert.deepEqual(entry.ranks, ['minor', 'nit']);
  assert.equal(entry.worst, 'minor');
  assert.equal(entry.where, 'src/a.js:1');
  assert.equal(entry.security, false);
  assert.equal(entry.via, 'block');
  const pretty = reviewerEntry(withBlock('Bad.', fenced(JSON.stringify(blockOf('nit', 'major'), null, 2))));
  assert.deepEqual([pretty.records, pretty.worst, pretty.via], [2, 'major', 'block']);
  // The security seat writes severity words; the seat decides `security`.
  const seat = reviewerEntry(withBlock('Bad.', fenced(JSON.stringify(blockOf('LOW', 'HIGH')))), { seat: 'security' });
  assert.deepEqual([seat.records, seat.worst, seat.security, seat.ranks], [2, 'blocker', true, ['minor', 'blocker']]);
  assert.equal(reviewerEntry(withBlock('Bad.', fenced(JSON.stringify(blockOf('low')))), {}).security, true);
  // A plain record line beside the block counts toward the worst rank.
  assert.equal(reviewerEntry(withBlock('rank: blocker\nfile:line: b.js:2 y', fenced(JSON.stringify(blockOf('nit'))))).worst, 'blocker');
  // A verdict value on the line after its key is read by the block alone.
  const split = withBlock('Bad.', raw('{"verdict":\n"BLOCK","findings":[{"rank":\n"minor","place":"a:1","problem":"p","fix":"f"}],"checks":["npm test: 1 failed"]}'));
  assert.deepEqual([readVerdict(split), reviewerEntry(split).worst, reviewerEntry(split).records], ['BLOCK', 'minor', 1]);
});

test('the delta check reads the severity of a block review from its findings', () => {
  const state = (worst) => reviewState([{ kind: 'verdict', verdict: 'BLOCK', by: 'reviewer', ...reviewerEntry(withBlock('Bad.', fenced(JSON.stringify(blockOf(worst))))), at: 10, since: 5 }], [['e', 10, 5, 'a']]);
  const run = { fix_delta: { from: 5, first: 20, files: ['a'], lines: Math.min(3, DELTA_LIMIT.lines) }, tests_passed: true };
  assert.equal(state('minor').worst, 'minor');
  assert.notEqual(deltaCheck(state('minor'), run, { findings: [] }), null, 'a minor block review is read by the delta check');
  assert.equal(deltaCheck(state('major'), run, { findings: [] }), null, 'a major one takes a full review');
});

test('the form the briefs show is no block: fed to the reader, the shape, the rule and each brief approve nothing', () => {
  assert.throws(() => JSON.parse(REVIEW_BLOCK_SHAPE));
  const roles = JSON.parse(readFileSync(new URL('../registries/agent-roles.json', import.meta.url), 'utf8')).roles;
  const briefs = ['code-reviewer', 'adversarial-skeptic'].flatMap((id) => {
    const items = roles.find((role) => role.id === id).charter.done_when;
    assert.ok(items.some((item) => item.includes(VERDICT_BLOCK_BRIEF)), `${id} is taught the block`);
    return items;
  });
  for (const text of [...briefs, REVIEW_BLOCK_SHAPE, fenced(REVIEW_BLOCK_SHAPE), VERDICT_BLOCK_BRIEF, REVIEW_RECORD_RULE, SECURITY_VERDICT_RULE, withBlock('Fine.', fenced(REVIEW_BLOCK_SHAPE))]) {
    assert.notEqual(readVerdict(text), 'APPROVE', text.slice(0, 80));
  }
  // The shape itself names no finding and no BLOCK: a reviewer that pastes it is owed, not blocked.
  assert.equal(readVerdict(fenced(REVIEW_BLOCK_SHAPE)), null);
  assert.equal(owedClass(withBlock('Fine.', fenced(REVIEW_BLOCK_SHAPE))), 'not_json');
  // Filled in as told but with the sample strings left in place, it still approves nothing.
  const copied = REVIEW_BLOCK_SHAPE.replace('VERDICT', '"APPROVE"').replace('RANK', '"minor"');
  assert.notEqual(readVerdict(withBlock('Fine.', fenced(copied))), 'APPROVE');
  assert.equal(owedClass(withBlock('Fine.', fenced(copied.replace(/\[\{.*\}\],"checks"/, '[],"checks"')))), 'checks');
});

test('the block pass is counted, and the reader stays within six characters read per input character', () => {
  const cost = (text) => { READER_SCAN.chars = 0; readVerdict(text); return READER_SCAN.chars; };
  const sized = (unit, size) => unit.repeat(Math.ceil(size / unit.length));
  const n = 1 << 14;
  for (const unit of ['ok ', 'fine\n', '"verdict": x\n', 'rank: minor "verdict": x\n', '"verdict":"APPROVE"\n', `${FENCE}json\n`, `${FENCE}\n`, 'é\n', 'a & b\n']) {
    for (const tail of [OK, fenced(JSON.stringify(blockOf('minor'))), fenced(sized('"checks": ["x"], ', 2000))]) {
      const text = `${sized(unit, n)}\n${tail}`;
      assert.ok(cost(text) <= 6 * text.length + 128, `${JSON.stringify(unit)}: ${cost(text)} for ${text.length}`);
    }
  }
  const body = JSON.stringify({ ...APPROVE, checks: [sized('npm test ok ', n)] });
  assert.ok(cost(fenced(body)) > fenced(body).length, 'the block pass is counted');
  assert.ok(cost(fenced(body)) <= 6 * fenced(body).length + 128);
});
