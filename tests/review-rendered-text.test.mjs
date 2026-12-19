// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// The block reason and every message that carries it, rendered as the user reads them (round 44; round 46 moved the counts and
// the records' facts to the data line and froze the hold's wording in tests/fixtures/review-hold.golden.txt): each rule is said
// once per sentence, and every message ends its sentence once. The guard itself (tests/rendered-text.mjs) is pinned by fixtures
// it must flag; the CLI renders are in tests/security-records.test.mjs, which has the bench.
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { securityBlockData, securityBlockSentence } from '../lib/decisions.mjs';
import { dodLines } from '../lib/done-definition.mjs';
import { denialFor, followUpNoteFor, reviewDueFor, todoCloseLine } from '../lib/flow-gate.mjs';
import { approveLine, dataLine, HOLD, HOLD_ACTIONS, holdKey, OWED_NO_REASON, owedText, reviewState } from '../lib/review-state.mjs';
import { countOf, REVIEW_ANY_RANK_RULE, REVIEW_LIFT_RULE, REVIEW_SECURITY_SEVERITY_RULE } from '../lib/review-tokens.mjs';
import { OWED_REASONS } from '../lib/security-review.mjs';
import { ONCE_RULES, textDamage } from './rendered-text.mjs';
import { FINDING_STATES, findingHold, OWED_CASE, owedHold, STATE_CASES } from './review-hold-renders.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const COUNTS = [0, 1, 2, 3, undefined];
const SECURITY = (records, extra = {}) => ({ security: true, records, where: 'src/a.js:10', line: 'x', ...extra });
const RANK = (records, extra = {}) => ({ security: false, records, ranks: ['minor', 'nit'], where: 'a.js:1', line: 'y', ...extra });
const BARE = [{ security: true, records: 1 }, { security: false, records: 2, ranks: ['nit'] }, { security: false, records: 1 }, null];

const FINDING_COUNTS = [undefined, null, 0, 1, 2];
/** Every reason a reviewer's verdict is owed, as the hold carries it, and none (`null`) or one the gate does not know. */
const OWED = [null, ...OWED_REASONS.map((reason) => ({ reason, n: 3, line: 'verdict = maybe' })), { reason: 'encoded', n: 3, line: 'x', class: 'bidi' }, { reason: 'unknown' }];
const ITEMS = (n) => Array.from({ length: n }, (_, at) => ({ id: `t${at + 1}`, title: `item ${at + 1}`, status: at === 1 ? 'handoff' : 'open', session: at === 2 ? 's2' : 's1' }));

/** Every render of the block reason and the messages around it: [name, text, whole]. */
function renders() {
  const out = [];
  const blocks = [...COUNTS.flatMap((n) => [SECURITY(n), RANK(n)]), ...BARE];
  blocks.forEach((block, at) => {
    const tag = `${block?.security ? 'security' : 'rank'} ${block?.records} #${at}`;
    out.push([`securityBlockSentence ${tag}`, securityBlockSentence(block), true]);
    for (const replacing of [false, true]) {
      out.push([`refusalFor security_block ${tag} replacing=${replacing}`, denialFor('cli', 'security_block', { block, replacing }), true]);
      out.push([`refusalFor security_block ${tag} replacing=${replacing} missing`, denialFor('cli', 'security_block', { block, replacing, missing: ['verification', 'memory'], todo: ITEMS(2), todoSession: 's1' }), true]);
    }
    out.push([`securityCloseLine ${tag}`, denialFor('cli', 'close_incomplete', { security: block }), true]);
  });
  // The close's review hold, over every state the fold reaches, with or without the BLOCK's first line (the counts are data:
  // the golden file renders them, tests/review-hold-text.test.mjs).
  for (const [need, why, approve] of FINDING_STATES) {
    for (const line of [undefined, 'z']) {
      const hold = findingHold(need, why, approve, 2, line);
      out.push([`findingCloseLine ${need} ${why} ${line}`, denialFor('cli', 'close_incomplete', { finding: hold }), true]);
      out.push([`findingCloseLine ${need} ${why} ${line} dod`, denialFor('cli', 'close_incomplete', { finding: hold, dod: { findings: 2 } }), true]);
    }
  }
  for (const ended of [1, 2, 3]) {
    for (const owed of OWED) out.push([`findingCloseLine owed ${ended} ${owed?.reason}`, denialFor('cli', 'close_incomplete', { finding: owedHold(ended, owed) }), true]);
  }
  for (const owed of OWED) out.push([`owedText ${owed?.reason}`, owedText(owed), false]);
  for (const delivered of [false, true]) out.push([`approveLine ${delivered}`, approveLine({ delivered }, 'cli'), true]);
  for (const findings of [1, 2, 3]) out.push([`dodLines findings ${findings}`, dodLines({ findings }, 'cli').join('\n'), true]);
  // The other lines a close refusal is assembled from, alone and together.
  for (const unexecuted of [false, true]) {
    for (const scriptNote of [false, true]) out.push([`reviewDueFor ${unexecuted} ${scriptNote}`, reviewDueFor('cli', 'BUG_FIX', unexecuted, { scriptNote }), true]);
  }
  for (const n of [1, 2, 7]) {
    for (const session of [undefined, 's1']) out.push([`todoCloseLine ${n} ${session}`, todoCloseLine('cli', ITEMS(n), session), true]);
    for (const key of [null, 's1']) out.push([`followUpNoteFor ${n} ${key}`, followUpNoteFor('cli', ITEMS(n), key), true]);
    out.push([`refusalFor ops_unverified todo ${n}`, denialFor('cli', 'ops_unverified', { todo: ITEMS(n), todoSession: 's1' }), true]);
  }
  for (const type of ['BUG_FIX', 'NOPE']) out.push([`captureCloseLine ${type}`, denialFor('cli', 'close_incomplete', { capture: true, type }), true]);
  for (const surfaces of [['web'], ['web', 'ios']]) out.push([`surfaceCloseLine ${surfaces.length}`, denialFor('cli', 'close_incomplete', { surfaces }), true]);
  const differs = [null, { drift: true }, { path: 'a.js', count: 1 }, { path: 'a.js', count: 3, drift: true }, { path: 'a.js', count: 2, textOnly: true }];
  differs.forEach((diff, at) => {
    for (const tampered of [null, { how: 'removed' }, { how: 'rewritten', legacy: true }]) {
      for (const unexecuted of [false, true]) {
        out.push([`tamperedLine differsLine review ${at} ${tampered?.how} ${unexecuted}`, denialFor('cli', 'close_incomplete', { review: 'BUG_FIX', unexecuted, differs: diff, tampered, cleared: 'a.js' }), true]);
      }
    }
  });
  out.push(['close_incomplete everything', denialFor('cli', 'close_incomplete', { missing: ['verification'], review: 'BUG_FIX', todo: ITEMS(2), dod: { findings: 1 }, security: SECURITY(2), finding: findingHold('fix', 'block', false, 2, 'z'), surfaces: ['web'], capture: true, type: 'BUG_FIX' }), true]);
  out.push(['close_incomplete missing only', denialFor('cli', 'close_incomplete', { missing: ['verification', 'memory'] }), true]);
  for (const replacing of [false, true]) out.push([`close_incomplete todo replacing=${replacing}`, denialFor('cli', 'close_incomplete', { todo: ITEMS(1), replacing }), true]);
  return out;
}

test('countOf: the count and its noun agree', () => {
  assert.equal(countOf(0, 'finding'), '0 findings');
  assert.equal(countOf(1, 'finding'), '1 finding');
  assert.equal(countOf(2, 'finding record'), '2 finding records');
  assert.equal(countOf(3, 'finding record'), '3 finding records');
});

test('the block reason says no count: the count, the ranks, the place and the first line read are its data line', () => {
  for (const make of [SECURITY, RANK]) {
    for (const n of COUNTS) {
      assert.doesNotMatch(securityBlockSentence(make(n)), /\d/, 'the sentence names no count');
      assert.ok(dataLine(securityBlockData(make(n))).includes(`records=${n ?? 'unknown'}`), `${n}`);
    }
  }
  assert.equal(dataLine(securityBlockData(SECURITY(1))), 'Data: `records=1 where="src/a.js:10" first_line="x"`.');
  assert.equal(dataLine(securityBlockData(RANK(2))), 'Data: `records=2 ranks="minor,nit" where="a.js:1" first_line="y"`.');
  // The rank rule stays verbatim; the lift rule is the hold's (every refusal of a standing block quotes it).
  assert.ok(securityBlockSentence(RANK(2)).includes(REVIEW_ANY_RANK_RULE));
  for (const block of [SECURITY(1), RANK(2)]) assert.ok(denialFor('cli', 'security_block', { block }).includes(REVIEW_LIFT_RULE));
});

test('the refusal says each rule once, with no lead-in of its own', () => {
  for (const replacing of [false, true]) {
    const security = denialFor('cli', 'security_block', { block: SECURITY(1), replacing });
    assert.equal(security.split(REVIEW_SECURITY_SEVERITY_RULE).length - 1, 1, security);
    assert.equal((security.match(/security verdict rule/gi) ?? []).length, 1, security);
    assert.match(security, /policies\/security-review-checklist\.md/);
    const rank = denialFor('cli', 'security_block', { block: RANK(2), replacing });
    assert.equal(rank.split(REVIEW_ANY_RANK_RULE).length - 1, 1, rank);
    assert.equal((rank.match(/review record rule/gi) ?? []).length, 1, rank);
    assert.match(rank, /policies\/verification\.md/);
    for (const text of [security, rank]) {
      assert.doesNotMatch(text, /By the (security verdict|review record) rule/, text);
      assert.doesNotMatch(text, /\.\.|\. \./, text);
    }
  }
});

test('the block sentence ends with one period, which the callers do not add again', () => {
  for (const block of [SECURITY(1), RANK(2), ...BARE]) {
    const sentence = securityBlockSentence(block);
    assert.ok(sentence.endsWith('.') && !sentence.endsWith('..'), sentence);
    // A close with no standing block (null) has no security line.
    const line = denialFor('cli', 'close_incomplete', { security: block }).split('\n').find((l) => l.includes('security_block'));
    assert.equal(Boolean(line), Boolean(block));
    if (line) assert.doesNotMatch(line, /\.\./, line);
  }
});

test('no "(s)" hedge: the finding counts are data in the close and agree in the done definition', () => {
  const block = (findings) => denialFor('cli', 'close_incomplete', { finding: { why: 'block', need: 'fix', block: { findings } } });
  assert.match(block(1), /`findings=1`/);
  assert.match(block(2), /`findings=2`/);
  assert.match(dodLines({ findings: 1 }, 'cli')[0], /recorded 1 more finding than/);
  assert.match(dodLines({ findings: 2 }, 'cli')[0], /recorded 2 more findings than/);
  for (const text of [block(1), block(2), ...dodLines({ findings: 2 }, 'cli')]) assert.doesNotMatch(text, /\(s\)/, text);
});

test('every render of the block reason and of the review close passes the rendered-text guard', () => {
  const all = renders();
  assert.ok(all.length >= 200, `${all.length} renders`);
  const offenders = all.flatMap(([name, text, whole]) => textDamage(text, { whole }).map((hit) => `${name}: ${hit}`));
  assert.deepEqual(offenders, []);
});

test('the rendered-text guard flags each defect it is for, and passes a whole sentence', () => {
  const flagged = (text, why) => assert.ok(textDamage(text).some((hit) => hit.includes(why)), `${why}: ${text}`);
  // The defects of round 44, as they rendered.
  flagged('the last records hold 1 finding records (src/a.js:10).', 'disagrees');
  flagged('the last records hold one finding records.', 'disagrees');
  flagged('it recorded 2 finding record.', 'disagrees');
  flagged('it holds 3 finding.', 'disagrees');
  flagged('it recorded 2 more finding than that.', 'disagrees');
  flagged('held (src/a.js:10) (first line read: "x").', 'back to back');
  flagged('held (a)(b).', 'back to back');
  flagged(`By the security verdict rule (x), by the security verdict rule (${REVIEW_SECURITY_SEVERITY_RULE}) it holds.`, 'named twice');
  flagged(`It holds: ${REVIEW_SECURITY_SEVERITY_RULE}, and ${REVIEW_SECURITY_SEVERITY_RULE}.`, 'quoted twice');
  flagged('recorded: BLOCK, 2 finding(s).', '(s)');
  flagged('note: the review counts as BLOCK until `cli review record --verdict APPROVE`', 'does not end its sentence');
  flagged('Missing:\n- an item with no end', 'list line');
  // Every rule said once in a whole sentence passes; so does a count that agrees, and a command in back-to-back parentheses
  // inside one code span.
  for (const [name, rule] of Object.entries(ONCE_RULES)) assert.deepEqual(textDamage(`Before, ${rule.replace(/[.]$/, '')}. After.`), [], name);
  assert.deepEqual(textDamage('It recorded 1 finding record, 0 findings and 2 records (a; b). Run `x (a) (b)` then.'), []);
  assert.deepEqual(textDamage('a clause with no end', { whole: false }), []);
  // The defects of round 45, as they rendered.
  flagged('Run `cli review record --verdict APPROVE` first, or `cli review record --verdict APPROVE` after it started.', 'quoted twice in one sentence');
  flagged('It recorded 2 finding records. Fix the finding, then start a new reviewer.', 'singular imperative');
  flagged('It recorded 2 findings; fix the defect then.', 'singular imperative');
  flagged('It recorded 0 findings. Fix the finding.', 'singular imperative');
  flagged("The BLOCK with 1 finding counts once that BLOCK's findings were fixed.", 'plural noun next to a count of one');
  flagged('recorded: BLOCK, 1 finding. After this BLOCK, one round for all of them.', 'plural noun next to a count of one');
  flagged('Its message gave no block the gate could count, and it gave no verdict the gate could count.', 'said twice in one sentence');
  flagged('Record the verdict (BLOCK with `--findings N`) (`x y` once done).', 'back to back');
  // A singular imperative with a count of one, a count-neutral order, two commands, one command in two sentences, a repeated
  // clause of three words, a clause said again in the next sentence, and a plural with a plural count pass.
  for (const text of ['It recorded 1 finding record. Fix the finding, then start a new reviewer.',
    'It recorded 2 finding records. Fix what the block names, then start a new reviewer.',
    'Run `cli a b` first, or `cli c d` after it.', 'Run `cli a b` first. Then run `cli a b` again.', 'Run `x`, `x` and `x` (no spaces).',
    'The gate could see it, and the gate could not.', 'A reviewer of this run ended. A reviewer of this run ended too.',
    'The BLOCK with 2 findings counts once all of them were fixed.']) assert.deepEqual(textDamage(text), [], text);
});

test('every caller of the block reason has its render above', async () => {
  // A new caller of securityBlockSentence is a new render: it is listed here and rendered above.
  const callers = new Set();
  for (const dir of ['lib', 'bin']) {
    for (const file of (await readdir(join(ROOT, dir))).filter((name) => name.endsWith('.mjs'))) {
      const lines = (await readFile(join(ROOT, dir, file), 'utf8')).split('\n');
      lines.forEach((line, at) => {
        if (!/securityBlockSentence\(/.test(line) || /^\s*(import|export const securityBlockSentence)/.test(line)) return;
        // The declaration the call stands in, read upward; a closing brace at the line start first means top-level code.
        const owner = lines.slice(0, at + 1).reverse().map((l) => (/^}/.test(l) ? ['top', 'top'] : l.match(/^(?:export )?(?:async )?(?:function (\w+)|const (\w+) = )/))).find(Boolean);
        callers.add(`${dir}/${file}:${owner ? owner[1] ?? owner[2] : 'top'}`);
      });
    }
  }
  assert.deepEqual([...callers].sort(), ['lib/flow-gate.mjs:securityBlockText', 'lib/review-state.mjs:recordText'].sort());
  const names = new Set(renders().map(([name]) => name.split(' ')[0]));
  for (const name of ['securityBlockSentence', 'refusalFor', 'securityCloseLine', 'findingCloseLine', 'dodLines']) assert.ok(names.has(name), name);
});

// ---- round 45: the review hold, from the state the fold reaches ------------------------------------------------------------

const verdict = (v, at, findings) => ({ kind: 'verdict', verdict: v, at, ...(findings === undefined ? {} : { findings }) });

test('the hold states rendered above are the ones the fold reaches, and (fix, unreviewed) is not one of them', () => {
  // [entries, log] for each row of FINDING_STATES (tests/review-hold-renders.mjs), then the owed row.
  const reached = STATE_CASES.map(([entries, log]) => {
    const { hold } = reviewState(entries, log);
    return [hold.need, hold.why, Boolean(hold.approve)];
  });
  assert.deepEqual(reached, FINDING_STATES);
  const owed = reviewState(...OWED_CASE).hold;
  assert.deepEqual([owed.need, owed.why, owed.ended, owed.block], ['verdict', 'verdict', 2, null]);
  // Every BLOCK with an APPROVE, over every log of changes and reviewer starts around it: an unreviewed APPROVE always has a change.
  const at = [5, 12, 15, 18, 25];
  for (const change of [null, ...at]) {
    for (const start of [null, ...at]) {
      for (const approveAt of [11, 16, 20, 30]) {
        const log = [...(change === null ? [] : [['c', change, change]]), ...(start === null ? [] : [['r', start]])].sort((a, b) => a[1] - b[1]);
        for (const known of [log, null]) {
          const { hold } = reviewState([verdict('BLOCK', 10, 1), verdict('APPROVE', approveAt)], known);
          if (hold) assert.ok(!(hold.need === 'fix' && hold.why === 'unreviewed'), JSON.stringify({ log: known, approveAt, hold }));
        }
      }
    }
  }
});

test('the hold row\'s action is count-neutral, and the close says the APPROVE command once', () => {
  for (const [need, why, approve] of FINDING_STATES) {
    // The row's one action, the same sentence whatever the BLOCK counted.
    const action = HOLD_ACTIONS[HOLD[holdKey({ need, why })].action]('cli');
    for (const findings of FINDING_COUNTS) {
      const line = denialFor('cli', 'close_incomplete', { finding: findingHold(need, why, approve, findings, 'z') }).split('\n').find((l) => l.includes('review_block'));
      assert.equal(line.split(action).length - 1, 1, line);
    }
  }
  for (const [need, why, approve] of FINDING_STATES) {
    for (const findings of FINDING_COUNTS) {
      const line = denialFor('cli', 'close_incomplete', { finding: findingHold(need, why, approve, findings, 'z') }).split('\n').find((l) => l.includes('review_block'));
      // The APPROVE command, as a span of its own (the verdict action's span names APPROVE|BLOCK).
      assert.ok((line.match(/review record --verdict APPROVE`/g) ?? []).length <= 1, line);
    }
  }
});

test('the owed close: its reason in one sentence, its action once, and the count of the reviewers that ended as data', () => {
  const owedText = (ended, owed) => denialFor('cli', 'close_incomplete', { finding: owedHold(ended, owed) });
  const owedLine = (ended, owed) => owedText(ended, owed).split('\n').find((l) => l.includes('review_block'));
  const none = owedLine(1, null);
  assert.ok(none.includes(OWED_NO_REASON), none);
  assert.equal(owedLine(1, { reason: 'unknown' }), none);
  assert.equal(none.split(HOLD_ACTIONS.owed('cli')).length, 2, none);
  assert.doesNotMatch(none, /\d/, 'the prose names no count');
  assert.match(owedText(2, null), /^  Data: `ended=2`\.$/m);
});

test('the CLI BLOCK record: every count and none render whole, with no plural that disagrees', (t) => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'rendered-text-')));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const root = join(base, 'project');
  for (const directory of [join(root, '.git'), join(base, 'home'), join(base, 'state')]) mkdirSync(directory, { recursive: true });
  const clean = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(LLM_ORCHESTRATOR_|CLAUDE|XDG_STATE_HOME)/.test(name)));
  const cli = (...args) => {
    const run = spawnSync(process.execPath, [join(ROOT, 'bin', 'llm-orchestrator.mjs'), ...args], { encoding: 'utf8', cwd: root, env: { ...clean, HOME: join(base, 'home'), LLM_ORCHESTRATOR_STATE: join(base, 'state'), LLM_ORCHESTRATOR_SESSION: 's1', CLAUDE_PROJECT_DIR: root } });
    assert.equal(run.status, 0, `${args.join(' ')}: ${run.stderr}`);
    return run.stdout;
  };
  cli('run', 'start', '--type', 'BUG_FIX', '--shards', '1');
  for (const findings of [null, 0, 1, 2]) {
    const said = cli('review', 'record', '--verdict', 'BLOCK', ...(findings === null ? [] : ['--findings', String(findings)]));
    assert.match(said, /^recorded: BLOCK/, said);
    assert.doesNotMatch(said, /all of them/, said);
    assert.deepEqual(textDamage(said), [], said);
  }
});
