// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// The reader contract for a plain verdict-BLOCK line is one sentence owned by code (lib/review-tokens.mjs,
// REVIEW_BLOCK_FORM_RULE and REVIEW_APPROVE_WORD_RULE), quoted verbatim where a reviewer or a reader meets it; every other
// text points to it. A paraphrase anywhere else drifts, so this test fails on one.
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import * as TOKENS from '../lib/review-tokens.mjs';
import { VERDICT_BLOCK_BRIEF, HOOK_ENVELOPE_BYTES, JSON_BYTES_PER_UNIT, MAX_HOOK_PAYLOAD_BYTES, MAX_HOOK_PAYLOAD_BYTES_TEXT, REVIEW_APPROVE_WORD_RULE, REVIEW_BLOCK_FORM_RULE, REVIEW_LAST_LINE_RULE, REVIEW_LENGTH_RULE, REVIEW_MESSAGE_LIMIT, REVIEW_MESSAGE_LIMIT_TEXT, REVIEW_OWED_RULE, REVIEW_PLAIN_RECORD_RULE, REVIEW_RULES } from '../lib/review-tokens.mjs';
import { owedReason, readVerdict, REVIEW_RECORD_RULE, SECURITY_VERDICT_RULE } from '../lib/security-review.mjs';
import { denialFor } from '../lib/flow-gate.mjs';
import { securityBlockSentence } from '../lib/decisions.mjs';
import { MINOR_LIFT_RULE, owedText } from '../lib/review-state.mjs';
import { goldenRows } from './review-hold-renders.mjs';
import { BIDI_CONTROLS, TAG_BLOCK_RANGE, uPlus } from './review-oracle.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const flat = (text) => text.replace(/\s+/g, ' ');
const read = (...parts) => readFile(join(ROOT, ...parts), 'utf8');

/** One reviewer role's charter.done_when items from the registry; a missing role or a wrong path fails here. */
async function doneWhenItems(id) {
  const roles = JSON.parse(await read('registries', 'agent-roles.json'));
  const role = Object.values(roles.roles ?? roles).find((entry) => entry?.id === id || entry?.name === id) ?? null;
  assert.ok(role, `the ${id} role is in the registry`);
  const done = role.charter?.done_when;
  assert.ok(Array.isArray(done) && done.length > 0 && done.every((item) => typeof item === 'string' && item.length > 0), `the ${id} role has charter.done_when items`);
  return done;
}
const reviewerDoneWhen = async () => (await doneWhenItems('code-reviewer')).join('\n');

function reviewHelp() {
  return execFileSync(process.execPath, [join(ROOT, 'bin', 'review.mjs'), '--help'], { cwd: ROOT, encoding: 'utf8' });
}

// The texts that state the reviewer grammar, by name: the two rule strings, the review help, the two registry briefs and the
// shipped files that quote the rules. A source file that builds its text from a rule says so by its interpolation
// (`src:` names: the file must hold `${NAME}`).
const SURFACES = {
  REVIEW_RECORD_RULE: async () => REVIEW_RECORD_RULE,
  SECURITY_VERDICT_RULE: async () => SECURITY_VERDICT_RULE,
  'review --help': async () => reviewHelp(),
  'registry code-reviewer done_when': reviewerDoneWhen,
  'registry adversarial-skeptic done_when': async () => (await doneWhenItems('adversarial-skeptic')).join('\n'),
};
const surfaceText = (name) => (SURFACES[name] ? SURFACES[name]() : read(name.replace(/^src:/, '')));
const RULE_TEXTS = ['REVIEW_RECORD_RULE', 'SECURITY_VERDICT_RULE'];
const BRIEFS = ['agents/code-reviewer.md', 'registry code-reviewer done_when'];
const SKEPTIC = ['agents/adversarial-skeptic.md', 'registry adversarial-skeptic done_when'];
const READERS = [...RULE_TEXTS, 'review --help', ...BRIEFS, ...SKEPTIC, 'policies/verification.md', 'policies/security-review-checklist.md', 'docs/REFERENCE.md'];
const WORK_ITEMS = ['protocol.md', 'SKILL.md', 'policies/execution.md'];
// Where each rule of REVIEW_RULES must stand verbatim. Every rule has a row: a new one cannot skip the guard.
const REQUIRED_COPIES = {
  REVIEW_LIFT_RULE: [...RULE_TEXTS, 'review --help', ...BRIEFS, 'policies/verification.md', ...WORK_ITEMS, 'docs/REFERENCE.md'],
  // The briefs teach the json block (VERDICT_BLOCK_BRIEF, BLOCK_BRIEF_COPIES below); the line grammar's clauses stand in the
  // reference (Reviewer line grammar) and the review help.
  REVIEW_BLOCK_FORM_RULE: ['review --help', 'docs/REFERENCE.md'],
  REVIEW_APPROVE_WORD_RULE: ['docs/REFERENCE.md'],
  REVIEW_LENGTH_RULE: READERS,
  REVIEW_READ_RULE: READERS,
  REVIEW_ENCODING_RULE: ['docs/REFERENCE.md'],
  REVIEW_KEY_FORMS_RULE: ['docs/REFERENCE.md'],
  REVIEW_PROSE_RULE: ['docs/REFERENCE.md'],
  REVIEW_LAST_LINE_RULE: ['docs/REFERENCE.md'],
  REVIEW_PLAIN_RECORD_RULE: ['docs/REFERENCE.md'],
  REVIEW_OWED_RULE: ['review --help', 'policies/verification.md', 'protocol.md'],
  REVIEW_ANY_FINDING_RULE: [...BRIEFS, ...WORK_ITEMS, 'policies/dispatch.md', 'review --help', 'registries/learning.json', 'docs/REFERENCE.md',
    'policies/verification.md', 'workflows/review.md', 'policies/questions.md', 'README.md', 'docs/examples/bug-fix.md',
    'src:bin/dispatch.mjs', 'src:lib/flow-gate.mjs'],
  REVIEW_ANY_RANK_RULE: ['REVIEW_RECORD_RULE', 'policies/verification.md', 'protocol.md', 'docs/REFERENCE.md', 'src:lib/decisions.mjs'],
  REVIEW_FIX_ROUND_RULE: ['SECURITY_VERDICT_RULE', ...WORK_ITEMS, 'policies/dispatch.md', 'review --help', 'policies/security-review-checklist.md',
    'docs/REFERENCE.md', 'protocol.md', 'policies/questions.md', 'policies/verification.md', 'workflows/review.md', 'README.md',
    'docs/examples/bug-fix.md', 'src:bin/dispatch.mjs', 'src:bin/review.mjs', 'src:lib/flow-gate.mjs', 'src:lib/review-state.mjs'],
  REVIEW_SECURITY_SEVERITY_RULE: ['SECURITY_VERDICT_RULE', 'policies/security-review-checklist.md', 'docs/REFERENCE.md', 'protocol.md', 'src:lib/decisions.mjs'],
};

test('every rule of the reviewer grammar is owned by one constant and quoted verbatim where it is told', async () => {
  assert.ok(REVIEW_BLOCK_FORM_RULE.length > 80);
  assert.doesNotMatch(REVIEW_BLOCK_FORM_RULE, /\bverdict\s*:/i, 'the rule names no colon-form key');
  assert.doesNotMatch(REVIEW_APPROVE_WORD_RULE, /\bverdict\s*:/i, 'the rule names no colon-form key');
  // Every exported rule is in REVIEW_RULES and has a row: a new constant cannot skip the guards below.
  const exported = Object.keys(TOKENS).filter((name) => name.endsWith('_RULE')).sort();
  assert.deepEqual(Object.keys(REVIEW_RULES).sort(), exported, 'REVIEW_RULES lists every *_RULE export of lib/review-tokens.mjs');
  assert.deepEqual(Object.keys(REQUIRED_COPIES).sort(), exported, 'REQUIRED_COPIES has a row for every rule');
  const missing = [];
  for (const [name, surfaces] of Object.entries(REQUIRED_COPIES)) {
    assert.ok(surfaces.length > 0, `${name} is quoted somewhere`);
    for (const surface of surfaces) {
      const text = await surfaceText(surface);
      const quoted = surface.startsWith('src:') ? text.includes(`\${${name}}`) : flat(text).includes(REVIEW_RULES[name]);
      if (!quoted) missing.push(`${surface}: ${name}`);
    }
  }
  assert.deepEqual(missing, [], 'quote each rule from lib/review-tokens.mjs verbatim (paste the constant, never retype it)');
});

// The agent file and its registry entry are one brief: every Done when bullet equals its done_when item, whole.
async function doneWhenBullets(file) {
  const text = await read('agents', file);
  const section = text.slice(text.indexOf('## Done when\n') + '## Done when\n'.length);
  const body = section.slice(0, section.indexOf('\n## '));
  assert.ok(body.length > 0, `agents/${file} has a Done when section`);
  return body.split(/\n(?=- )/).map((bullet) => flat(bullet.replace(/^- /, '')).trim());
}

test('each reviewer agent file and its registry entry carry the same Done when items, whole', async () => {
  for (const [file, id] of [['code-reviewer.md', 'code-reviewer'], ['adversarial-skeptic.md', 'adversarial-skeptic']]) {
    assert.deepEqual(await doneWhenBullets(file), (await doneWhenItems(id)).map((item) => flat(item).trim()), `agents/${file} equals the registry ${id} done_when`);
  }
});

// Every text the package ships: each entry of package.json "files", plus docs (EXTRA: the examples a reader meets on the
// site), each directory walked whole (node_modules and dot directories below the root skipped), so a paraphrase in a
// skill, a command, an adapter, a hook, a model file or an example is caught too, and a new packed entry is scanned with no
// edit here.
const EXTRA = ['docs'];
const TEXT_EXT = /\.(md|mjs|js|json|txt|sh|toml|ya?ml|ts)$/;
// A packed root entry that is no text the scan reads.
const PACKED_NON_TEXT = /^(LICENSE|NOTICE)$/;
// The owners of the rule and the places that quote it verbatim; each may state the contract in its own words.
const ALLOWED = new Set([
  'lib/security-review.mjs', // the reader itself (`plainKind`), and REVIEW_RECORD_RULE, which quotes the rule
  'lib/review-tokens.mjs', // the constants and the comment that describes them
]);
const PARAPHRASE_PHRASES = ['APPROVE after it', 'reads (as )?ambiguous', 'every (such |BLOCK )?form', 'cannot replace', 'explicit APPROVE',
  'BLOCK in any (letter )?case', 'any line[^.]{0,80}BLOCK', 'BLOCK[^.]{0,30}\\banywhere\\b', 'never (read )?(prose|a table)',
  'prose, a table or a line quoted', 'a line quoted with `>`', 'between the key and', 'before the colon', 'after the colon', '\\bfiller\\b',
  'BLOCKED (is|counts)', 'ASCII colon', '(at most|up to) (six|seven|eight|\\d+) (spaces|tabs|quotes|filler|characters (between|before|after|of))',
  'text after the key', 'names both (a )?BLOCK', '(holds|names) (both )?(a |the )?BLOCK word', 'followed by an APPROVE',
  'BLOCKED (does|is) not', '(up to|at most) (six|[0-9]+) [a-z]+ (before|after|around)', 'block(s|ing)? form', 'lower-?case (block|approve)',
  'same (verdict|key)( key)? line', 'BLOCKED never', 'characters of padding',
  'padding (may|can|is|are|sits?|around|on|before|after|either)\\b', 'either side of the colon', 'unless an APPROVE'];
const PARAPHRASE = new RegExp(PARAPHRASE_PHRASES.join('|'), 'i');
// The structural check: a sentence that names the upper-case tokens BLOCK and APPROVE with an owed or withheld outcome
// (ambiguous, owed, unsettled, no verdict, gives no, neither, held, holds the close, unless) or a settled one (counts, reads,
// is treated, taken, handled, resolves or settles as BLOCK or APPROVE; wins, beats, trumps, overrides, prevails, takes
// precedence; still blocks, counts, reads or wins; results in or takes BLOCK or APPROVE) within 100 characters of either
// token restates the reader in words no phrase list foresees.
const BLOCK_TOKEN = /\bBLOCK\b/g;
const APPROVE_TOKEN = /\bAPPROVE\b/g;
const OWED_ALTERNATIVES = ['ambiguous', '\\bowed\\b', 'unsettled', '\\bno verdict\\b', '\\bgives? no\\b', '\\bneither\\b', '\\bheld\\b', '\\bholds? the close\\b', '\\bunless\\b'];
const OUTCOME_ALTERNATIVES = [
  '\\b(counts?|reads?|read|treated|taken|handled|resolves?|settles?) (as|to) (a |an |the )?(BLOCK|APPROVE)\\b',
  '\\bwins?\\b', '\\bbeats?\\b', '\\btrumps?\\b', '\\boverrides?\\b', '\\bprevails?\\b', '\\btakes? precedence\\b',
  '\\bstill (blocks?|counts?|reads?|wins?)\\b', '\\bresults? in (a |an )?(BLOCK|APPROVE)\\b', '\\btakes? (the )?(BLOCK|APPROVE)\\b',
  // A settled outcome said as what the line is or becomes, or as one token dropped.
  '\\bis (a |an |the )?(BLOCK|APPROVE)\\b', '\\bbecomes? (a |an |the )?(BLOCK|APPROVE)\\b', '\\bturns? into (a |an |the )?(BLOCK|APPROVE)\\b',
  '\\bdropped\\b', '\\bdiscarded\\b', '\\bset aside\\b'];
const SIGNAL_ALTERNATIVES = [...OWED_ALTERNATIVES, ...OUTCOME_ALTERNATIVES];
const signalOf = (alternatives) => new RegExp(alternatives.join('|'), 'gi');
const SIGNAL = signalOf(SIGNAL_ALTERNATIVES);
const WINDOW = 100;
const sentences = (text) => flat(text).split(/(?<=[.!?;])\s+/);
function structural(text, signal = SIGNAL) {
  for (const sentence of sentences(text)) {
    const tokens = [...sentence.matchAll(BLOCK_TOKEN), ...sentence.matchAll(APPROVE_TOKEN)];
    if (!tokens.some((match) => match[0] === 'BLOCK') || !tokens.some((match) => match[0] === 'APPROVE')) continue;
    const signals = [...sentence.matchAll(signal)];
    if (tokens.some((token) => signals.some((signal) => Math.abs(signal.index - token.index) <= WINDOW))) return sentence;
  }
  return null;
}
/** What in `text` restates the reader: a PARAPHRASE phrase, or a sentence the structural check finds; null when none. */
function restates(text, phrases = PARAPHRASE) {
  const hit = flat(text).match(phrases);
  return hit ? hit[0] : structural(text);
}
// Wrong restatements of the padding the guard must catch.
const WRONG_RESTATEMENTS = ['up to seven spaces before an ASCII colon, then BLOCK', 'up to eight filler characters after the colon and BLOCKED counts',
  'A verdict key line whose text after the key and its colon names both BLOCK and APPROVE is owed',
  'When the text after the key and its colon holds a BLOCK word and an APPROVE word the review is owed',
  'The gate reads a verdict line as owed when it names the BLOCK word and the APPROVE word together',
  'A BLOCK verdict line followed by an APPROVE word is unsettled and owed',
  'The gate reads BLOCK on a verdict line unless an APPROVE comes later on that line.', 'BLOCK2 counts, but BLOCKED never does.',
  'Six characters of padding may sit on either side of the colon.',
  'The line carries six characters of padding.', // only 'characters of padding'
  'Any padding can hold markup.', // only 'padding (may|can|...)'
  'Markup may sit on either side of the colon.', // only 'either side of the colon'
  // One sentence per phrase of PARAPHRASE that no other fixture pins: each is caught by that phrase alone.
  'One verdict line with no APPROVE after it is enough.', 'The reader checks every such form on a verdict line.',
  'A fenced line cannot replace the last verdict line.', 'Only an explicit APPROVE on the last line closes the review.',
  'The reader takes BLOCK in any letter case.', 'On any line the key verdict with BLOCK counts.', 'A verdict BLOCK read anywhere is enough.',
  'The gate will never read a table for a verdict.', 'A verdict in prose, a table or a line quoted is still read.',
  'A verdict in a line quoted with `>` is read too.', 'Markup may stand between the key and its colon.',
  'Spaces may stand before the colon of the key.', 'A bracket may stand after the colon of the key.', 'The key allows some filler on its line.',
  'BLOCKED is a word the reader skips.', 'The key needs an ASCII colon.', 'The key takes up to six spaces.',
  'The text after the key decides the verdict.', 'A line that names both BLOCK and approve is unsettled.',
  ...new Set(['A KEY line with both tokens reads as ambiguous.', 'BLOCK and APPROVE on the same KEY line make it owed.',
    'The KEY may have up to 6 blanks before its colon.', 'BLOCK2 counts as a block, BLOCKED does not.',
    'Lower-case block after the KEY still blocks.', 'one blocking form that no approve follows is enough to block']
    .flatMap((sentence) => [sentence.replaceAll('KEY', 'key'), sentence.replaceAll('KEY', 'verdict')]))];
// Restatements no phrase of PARAPHRASE names: the structural check alone must catch them.
const STRUCTURAL_ONLY = ['BLOCK and APPROVE on a line leave the review owed.', 'A line that holds BLOCK before APPROVE stays unsettled.',
  'If the text names APPROVE then BLOCK the line is ambiguous.', 'Both BLOCK and APPROVE on a line make the review owed.',
  'A verdict line with BLOCK and then APPROVE gives no verdict.', 'A verdict line with both BLOCK and APPROVE counts as neither.',
  'A verdict line with BLOCK and APPROVE leaves no verdict.', // no verdict ('gives no verdict' is also caught by 'gives no')
  'A verdict line with both BLOCK and APPROVE is held.', // held
  'A verdict line with both BLOCK and APPROVE holds the close.', // holds the close
  'BLOCK counts unless APPROVE follows it on the line.', // unless
  'A verdict line with both BLOCK and APPROVE gives no outcome.', // gives no
  // A settled outcome, one sentence per word of the family.
  'A verdict line naming both APPROVE and BLOCK counts as BLOCK.', 'When a verdict line holds both BLOCK and APPROVE, BLOCK wins.',
  'A verdict line with APPROVE after BLOCK still blocks.', 'BLOCK beats APPROVE on one verdict line.', 'A BLOCK on the line trumps an APPROVE.',
  'BLOCK overrides APPROVE when both stand on a verdict line.', 'A verdict line with BLOCK and APPROVE: BLOCK prevails.',
  'BLOCK takes precedence over APPROVE on a verdict line.', 'BLOCK together with APPROVE on a verdict line results in BLOCK.',
  'If a verdict line has APPROVE and BLOCK, the gate takes BLOCK.',
  'A verdict line with both BLOCK and APPROVE is a BLOCK.', 'A verdict line with BLOCK and then APPROVE becomes a BLOCK.',
  'A verdict line with BLOCK and APPROVE turns into a BLOCK.', 'If a verdict line holds BLOCK and APPROVE, the APPROVE is dropped.',
  'If a verdict line holds BLOCK and APPROVE, the APPROVE is discarded.', 'If a verdict line holds BLOCK and APPROVE, the APPROVE is set aside.'];
// Sentences that name a token with no restatement: the guard leaves them alone.
const NOT_RESTATEMENTS = ['A BLOCK lifts by the lift rule.',
  'A plain record line counts as BLOCK whatever its confidence, fp_verdict or status and whatever is recorded here; so does a line that holds the form.',
  'An APPROVE needs the exact last line, and a BLOCK lifts by the lift rule.'];
// Unrelated hits that are no paraphrase of the reader contract: file ('*' for any file), then the text (white space may differ).
const UNRELATED = [
  ['lib/flow-gate.mjs', 'a trivial or light run cannot replace the open'], // a light run and an open full run
  ['docs/REFERENCE.md', 'The refusal names every form that hides the exit status'], // DEPLOY piped tests
  ['lib/review-state.mjs', 'names BLOCK and APPROVE in a way the gate cannot settle.'], // the owed close text (OWED_SENTENCES)
  ['lib/flow-gate.mjs', 'REVIEW_BLOCK_FORM_RULE (lib/review-tokens.mjs): a BLOCK, or ambiguous and owed,'], // the outcomes, naming the rule
  ['*', 'what it records (a BLOCK, an APPROVE, or an owed entry)'], // the three outcomes of a review record
  ['docs/REFERENCE.md', 'an owed review lifts with no change by `llm-orchestrator review record --verdict APPROVE`'], // the lift command
  ['tests/review-invariant.property.test.mjs', 'BLOCK, owed with its reason, or APPROVE'], // the three outcomes
  ['tests/review-verdict-holes.test.mjs', 'owed, never BLOCK and never APPROVE'], // a weak form's outcome
  ['tests/review-verdict-holes.test.mjs', 'owed, not BLOCK and not APPROVE'], // a weak form's outcome
  ['tests/security-records.test.mjs', '(owed, or BLOCK where a line starts with the BLOCK verdict)'], // a security message's outcome
  ['lib/flow-gate.mjs', 'an APPROVE that stands, no BLOCK left open'], // the reopen rule (`reviewState`)
  ['docs/REFERENCE.md', 'APPROVE that stands (no BLOCK left open before it)'], // the reopen rule
  ['docs/REFERENCE.md', 'verdict: APPROVE or BLOCK` and a fenced'], // examples of no exact APPROVE line, pointing to the Verdict reader
  ['docs/REFERENCE.md', '`verdict: APPROVE or BLOCK` and a `verdict: APPROVE` inside a fence give no verdict'], // the same examples, in the line grammar's section
  ['docs/REFERENCE.md', 'a BLOCK or APPROVE written in prose with no verdict key and colon before it on its line'], // the known gap, naming the rule
  ['tests/review-minors-fail.test.mjs', "the BLOCK's findings were never fixed, so it is still held"], // the lift rule's outcome in a case
  ['docs/REFERENCE.md', 'reads as BLOCK, by REVIEW_BLOCK_FORM_RULE (lib/review-tokens.mjs, quoted in policies/verification.md), wherever the line stands, which also sets aside an APPROVE recorded by command'], // a line read as BLOCK, and the APPROVE recorded by command that it sets aside
  ['bin/review.mjs', 'is an APPROVE like this one'], // the exact APPROVE last line, after the lift rule's quote
];
const phraseSource = (phrase) => phrase.trim().split(/\s+/).map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('\\s+');
/** `text` with every UNRELATED phrase for `file` (or for any file) cut out, white space between its words tolerated. */
function withoutUnrelated(text, file) {
  let out = text;
  for (const [where, phrase] of UNRELATED) if (where === file || where === '*') out = out.replace(new RegExp(phraseSource(phrase), 'g'), '');
  return out;
}
// The owned rules, quoted verbatim, are no restatement: each is cut out before the scan (REVIEW_LIFT_RULE says "is set aside").
// The json block's brief is owned too (lib/review-tokens.mjs), as written and as a JSON string holds it.
const OWNED_RULES = [...Object.values(REVIEW_RULES), VERDICT_BLOCK_BRIEF, JSON.stringify(VERDICT_BLOCK_BRIEF).slice(1, -1)];
const withoutOwnedRules = (text) => OWNED_RULES.reduce((out, rule) => out.split(rule).join(' '), flat(text));
// docs/REFERENCE.md tabulates the reader (the Verdict reader table): the table is read out, the rest of the file is scanned.
const TABLE_HEAD = /^\s*\|\s*Message\s*\|\s*Reads as\s*\|\s*$/;

function withoutVerdictTable(text) {
  const lines = text.split('\n');
  const heads = lines.flatMap((line, at) => (TABLE_HEAD.test(line) ? [at] : []));
  assert.equal(heads.length, 1, 'docs/REFERENCE.md holds exactly one Verdict reader table header');
  let end = heads[0] + 1;
  while (end < lines.length && /^\s*\|/.test(lines[end])) end += 1;
  const table = lines.slice(heads[0], end);
  assert.ok(table.length - 1 >= 8, 'the Verdict reader table has at least 8 lines after its header');
  assert.ok(table.join('\n').includes('owed, `ambiguous`'), 'the span cut out is the Verdict reader table');
  return [...lines.slice(0, heads[0]), ...lines.slice(end)].join('\n');
}

async function walk(rel, out) {
  for (const entry of await readdir(join(ROOT, rel), { withFileTypes: true })) {
    const path = `${rel}/${entry.name}`;
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
      await walk(path, out);
    } else if (entry.isFile() && TEXT_EXT.test(entry.name)) out.push(path);
  }
}

async function shippedTexts() {
  const packed = JSON.parse(await read('package.json')).files;
  assert.ok(Array.isArray(packed) && packed.length > 0, 'package.json lists the files it packs');
  const files = [];
  for (const entry of [...packed, ...EXTRA]) {
    assert.ok(existsSync(join(ROOT, entry)), `the packed entry ${entry} exists`);
    if ((await stat(join(ROOT, entry))).isDirectory()) {
      const before = files.length;
      await walk(entry, files);
      assert.ok(files.length > before, `the packed directory ${entry} gives the scan a file`);
    } else if (TEXT_EXT.test(entry)) files.push(entry);
    else assert.match(entry, PACKED_NON_TEXT, `the packed entry ${entry} is text the scan reads, or LICENSE or NOTICE`);
  }
  // A folder git ignores is local: it does not ship, so the scan does not depend on it.
  const ignored = new Set(gitIgnored(files));
  return [...new Set(files)].filter((file) => !ignored.has(file));
}

/** The paths git ignores among these; none outside a repository (`check-ignore` exits 1 for none, 128 for no repository). */
function gitIgnored(files) {
  try {
    return execFileSync('git', ['check-ignore', '--stdin', '-z'], { cwd: ROOT, input: files.join('\0'), encoding: 'utf8', stdio: ['pipe', 'pipe', 'ignore'] }).split('\0').filter(Boolean);
  } catch {
    return [];
  }
}

test('no other file paraphrases the reader contract', async () => {
  for (const wrong of WRONG_RESTATEMENTS) assert.match(wrong, PARAPHRASE, `the guard catches: ${wrong}`);
  for (const wrong of STRUCTURAL_ONLY) {
    assert.doesNotMatch(wrong, PARAPHRASE, `no phrase names: ${wrong}`);
    assert.ok(structural(wrong), `the structural check catches: ${wrong}`);
  }
  assert.equal(restates('A BLOCK lifts by the lift rule.'), null, 'a BLOCK with no APPROVE and no owed outcome is no restatement');
  for (const ok of NOT_RESTATEMENTS) assert.equal(restates(ok), null, `no restatement: ${ok}`);
  assert.equal(restates(withoutUnrelated('A review says what it records (a BLOCK, an APPROVE, or an owed entry).', 'any/file.md')), null,
    'an UNRELATED phrase for any file is cut out before the check');
  const files = await shippedTexts();
  // The scan reaches every shipped surface: a walk that silently found nothing would pass any text.
  assert.ok(files.length > 100, `the scan found ${files.length} files`);
  for (const dir of ['skills', 'commands', 'adapters', 'hooks', 'models', 'docs/examples']) {
    assert.ok(existsSync(join(ROOT, dir)), `${dir} exists`);
    assert.ok(files.some((file) => file.startsWith(`${dir}/`)), `the scan reads a file under ${dir}/`);
  }
  const offenders = [];
  for (const file of files) {
    if (ALLOWED.has(file)) continue;
    let text = await read(file);
    if (file === 'docs/REFERENCE.md') text = withoutVerdictTable(text);
    const hit = restates(withoutOwnedRules(withoutUnrelated(text, file)));
    if (hit) offenders.push(`${file}: ${hit}`);
  }
  assert.deepEqual(offenders, [], 'point to REVIEW_BLOCK_FORM_RULE or policies/verification.md instead');
});

// The partial-copy guard: no shipped text holds a run of words of a rule (a shingle, compared word by word in any ASCII letter
// case, with the punctuation at either edge of a word dropped) outside a verbatim copy of some rule. A copy with one word
// changed, dropped, moved or recased, a comma dropped, or a period turned into a colon, leaves a shingle outside every
// verbatim copy, whatever its wording; the comment markers at the start of a line (`//`, `/*`, `*`, `*/`) are dropped first,
// so a copy wrapped over comment lines is read as one run. No file is exempt but the constants' own module.
/** The shingle length for a rule of `n` words: short enough that one change in its middle leaves a whole shingle on one side. */
const shingleSize = (n) => Math.min(6, Math.max(4, Math.floor((n - 2) / 2)));
const lowerAscii = (text) => text.replace(/[A-Z]/g, (letter) => letter.toLowerCase());
/** A comment marker at the start of a line, with one blank after it. */
const COMMENT_MARKER = /^[ \t]*(?:\/\*+|\*+\/|\*+|\/\/+)[ \t]?/gm;
const withoutCommentMarkers = (text) => text.replace(COMMENT_MARKER, '');
const LEAD_PUNCTUATION = /^[`"'(\[]*/;
const TRAIL_PUNCTUATION = /[`"'),.;:!?\]]*$/;
/** The words of `text`: each word's core (edge punctuation dropped, ASCII lower case) and the span of that core in `text`. */
function wordsOf(text) {
  const words = [];
  for (const match of text.matchAll(/\S+/g)) {
    const raw = match[0];
    const lead = LEAD_PUNCTUATION.exec(raw)[0].length;
    const trail = TRAIL_PUNCTUATION.exec(raw.slice(lead))[0].length;
    if (lead + trail >= raw.length) continue;
    words.push({ norm: lowerAscii(raw.slice(lead, raw.length - trail)), start: match.index + lead, end: match.index + raw.length - trail });
  }
  return words;
}
/** The shingles of `rules` (name to text) that `raw` holds outside every verbatim copy of a rule: `{ rule, shingle, near }`. */
function partialCopies(raw, rules = REVIEW_RULES) {
  const text = flat(withoutCommentMarkers(raw));
  // A verbatim copy is exact: its punctuation counts here. A word is covered only when its core lies wholly in one.
  const covered = new Uint8Array(text.length);
  for (const rule of Object.values(REVIEW_RULES)) {
    for (let from = text.indexOf(rule); from >= 0; from = text.indexOf(rule, from + 1)) covered.fill(1, from, from + rule.length);
  }
  const words = wordsOf(text);
  const at = new Map();
  for (const [index, word] of words.entries()) at.set(word.norm, [...(at.get(word.norm) ?? []), index]);
  const hits = [];
  for (const [name, rule] of Object.entries(rules)) {
    const ruleWords = wordsOf(flat(rule)).map((word) => word.norm);
    const size = shingleSize(ruleWords.length);
    search: for (let start = 0; start + size <= ruleWords.length; start += 1) {
      const shingle = ruleWords.slice(start, start + size);
      for (const first of at.get(shingle[0]) ?? []) {
        const run = words.slice(first, first + size);
        if (run.length < size || run.some((word, i) => word.norm !== shingle[i])) continue;
        if (run.every((word) => covered.subarray(word.start, word.end).every(Boolean))) continue;
        hits.push({ rule: name, shingle: shingle.join(' '), near: text.slice(Math.max(0, run[0].start - 40), run.at(-1).end + 40) });
        break search;
      }
    }
  }
  return hits;
}
// The module that owns the constants states them once, in code; every other shipped text is scanned.
const PARTIAL_SCAN_SKIP = new Set(['lib/review-tokens.mjs']);
// docs/REFERENCE.md's Verdict reader table renders the reader in cells, with code-formatted characters, and is pinned row by
// row by the Verdict reader test below: it is cut out, as for the paraphrase scan; the rest of the file is scanned.
const partialScanText = async (file) => (file === 'docs/REFERENCE.md' ? withoutVerdictTable(await read(file)) : read(file));

test('no shipped text holds a partial or edited copy of a reviewer-grammar rule', async () => {
  const offenders = [];
  for (const file of await shippedTexts()) {
    if (PARTIAL_SCAN_SKIP.has(file)) continue;
    for (const hit of partialCopies(await partialScanText(file))) offenders.push(`${file}: ${hit.rule}: "${hit.shingle}" in ...${hit.near}...`);
  }
  for (const name of ['REVIEW_RECORD_RULE', 'SECURITY_VERDICT_RULE', 'review --help', 'registry code-reviewer done_when', 'registry adversarial-skeptic done_when']) {
    for (const hit of partialCopies(await surfaceText(name))) offenders.push(`${name}: ${hit.rule}: "${hit.shingle}" in ...${hit.near}...`);
  }
  assert.deepEqual(offenders, [], 'paste the constant from lib/review-tokens.mjs whole, or say it in words that share no run with it');
});

// The mutations a hand edit makes, each derived from the rule itself (null when it does not apply to that rule).
const NUMBER_WORDS = { zero: 'one', one: 'two', two: 'three', three: 'four', four: 'five', five: 'six', six: 'seven', seven: 'eight', eight: 'nine' };
const middle = (indexes, count) => indexes.sort((a, b) => Math.abs(a - count / 2) - Math.abs(b - count / 2))[0];
/** `words` with a line break and the comment `marker` after every fourth word, as a comment wraps a long line; null stays null. */
const commentWrap = (words, marker) => (words ? words.map((word, i) => (i % 4 === 3 && i < words.length - 1 ? `${word}\n ${marker}` : word)) : null);
const MUTATIONS = {
  'delete a list item': (words) => {
    const at = middle(words.flatMap((word, i) => (word.endsWith(',') && i > 0 && i < words.length - 1 ? [i] : [])), words.length);
    return at === undefined ? null : words.filter((_, i) => i !== at);
  },
  'end with a colon, not a period': (words) => (words.at(-1).endsWith('.') ? [...words.slice(0, -1), words.at(-1).replace(/\.$/, ':')] : null),
  'a comma turned into and': (words) => {
    const at = middle(words.flatMap((word, i) => (word.endsWith(',') && i < words.length - 1 ? [i] : [])), words.length);
    return at === undefined ? null : words.flatMap((word, i) => (i === at ? [word.slice(0, -1), 'and'] : [word]));
  },
  'two words swapped': (words) => {
    const at = Math.floor(words.length / 2) - 1;
    return words[at] === words[at + 1] ? null : words.map((word, i) => (i === at ? words[at + 1] : i === at + 1 ? words[at] : word));
  },
  'the last word dropped': (words) => words.slice(0, -1),
  'a number word changed': (words) => {
    const at = words.findIndex((word) => Object.hasOwn(NUMBER_WORDS, word.replace(/\W+$/, '').toLowerCase()));
    return at < 0 ? null : words.map((word, i) => (i === at ? word.replace(/^[a-z]+/i, (number) => NUMBER_WORDS[number.toLowerCase()]) : word));
  },
  'comma dropped': (words) => {
    const at = middle(words.flatMap((word, i) => (word.endsWith(',') && i < words.length - 1 ? [i] : [])), words.length);
    return at === undefined ? null : words.map((word, i) => (i === at ? word.slice(0, -1) : word));
  },
  // The comma-dropped copy wrapped over JSDoc lines, and over line comments: the markers are no words of the copy.
  'wrapped in a comment': (words) => commentWrap(MUTATIONS['comma dropped'](words), '*'),
  'wrapped in line comments': (words) => commentWrap(MUTATIONS['comma dropped'](words), '//'),
  'one word in another letter case': (words) => {
    const at = middle(words.flatMap((word, i) => (/[A-Za-z]/.test(word) ? [i] : [])), words.length);
    const word = words[at];
    const recased = /[A-Z]/.test(word) ? lowerAscii(word) : word.replace(/[a-z]/, (letter) => letter.toUpperCase());
    return words.map((other, i) => (i === at ? recased : other));
  },
};

test('the partial-copy guard flags every hand mutation of every rule, and passes the rule itself', () => {
  const frame = (text) => `Some prose before the copy. ${text} Some prose after the copy.`;
  const applied = Object.fromEntries(Object.keys(MUTATIONS).map((kind) => [kind, 0]));
  for (const [name, rule] of Object.entries(REVIEW_RULES)) {
    assert.deepEqual(partialCopies(frame(rule)), [], `${name} quoted whole passes`);
    const words = flat(rule).trim().split(' ');
    for (const [kind, mutate] of Object.entries(MUTATIONS)) {
      const mutant = mutate([...words]);
      if (!mutant || mutant.join(' ') === words.join(' ')) continue;
      applied[kind] += 1;
      const hits = partialCopies(frame(mutant.join(' ')));
      assert.ok(hits.length > 0, `${name}, ${kind}: the guard flags ${mutant.join(' ')}`);
    }
  }
  // Every kind of mutation applies to some rule, so none is vacuous.
  for (const [kind, count] of Object.entries(applied)) assert.ok(count > 0, `the mutation "${kind}" applies to some rule`);
  // The R39 drift: the length clause joined to the next rule by a colon is a partial copy of REVIEW_READ_RULE.
  assert.ok(partialCopies(frame(`${REVIEW_RULES.REVIEW_READ_RULE.slice(0, -1)}: a plain record line`)).some((hit) => hit.rule === 'REVIEW_READ_RULE'));
  // The R40 drift: the read list with an item missing.
  assert.ok(partialCopies(frame(REVIEW_RULES.REVIEW_READ_RULE.replace('headings, ', ''))).some((hit) => hit.rule === 'REVIEW_READ_RULE'));
  // Every rule quoted whole, wrapped over JSDoc or line-comment lines, passes: the markers are dropped before the scan.
  for (const [name, rule] of Object.entries(REVIEW_RULES)) {
    for (const marker of ['*', '//']) {
      const wrapped = commentWrap(flat(rule).trim().split(' '), marker).join(' ');
      const text = marker === '*' ? `/**\n * ${wrapped}\n */` : `// ${wrapped}`;
      assert.deepEqual(partialCopies(`code();\n${text}\nmore();`), [], `${name} wrapped whole in ${marker} comments passes`);
    }
  }
  // The R41 drift (lib/flow-gate.mjs): the fix-round clause retyped with its comma dropped and a tail of its own, in a comment
  // line and in a string.
  for (const text of ['* the next implementer round fixes every finding with no reopen', '`whose next implementer round fixes every finding with no reopen; `']) {
    assert.ok(partialCopies(frame(text)).some((hit) => hit.rule === 'REVIEW_FIX_ROUND_RULE'), text);
  }
});

// The splice guard: a rule constant spliced into a sentence leaves the sentence whole. A rule that ends its own sentence is
// followed by a new sentence (no parenthesis, lower-case word or Or/And/But fragment after its period); a lower-case rule
// starts no sentence and a capitalised one starts no clause; no punctuation is doubled at either edge; and the rule stands
// neither between two colons nor after a colon lead-in when it holds a colon of its own near its start. Code spans are no
// punctuation: a colon inside backticks is no sentence colon.
const SPLICE_RULES = { ...REVIEW_RULES, REVIEW_RECORD_RULE, SECURITY_VERDICT_RULE };
const OWN_END = /[.!?]$/;
const AFTER_END = /^[.!?][)"'`*_\]]*\s+(?:\(|[a-z]|(?:Or|And|But|Nor|So|Yet)\b)/;
const DOUBLED = /(?<![.\s])\.\.(?![./])|:;|::|;;|,,|;\.|:\.|,\./;
const SENTENCE_COLON = /:(?=\s|$)/g;
const maskCode = (s) => s.replace(/`[^`]*`/g, (span) => span.replaceAll(':', '_'));
/** `text` with every `${NAME}` of a splice rule replaced by its value, as the code renders it. */
const renderSplices = (text) => Object.entries(SPLICE_RULES).reduce((out, [name, value]) => out.split('${' + name + '}').join(value), text);
/** Every string value of a parsed JSON document, each its own text, so adjacent items never merge into one sentence. */
const jsonStrings = (value, out = []) => {
  if (typeof value === 'string') out.push(value);
  else if (value && typeof value === 'object') for (const v of Object.values(value)) jsonStrings(v, out);
  return out;
};

/** The verbatim rules in `text` (`seen`) and the damage around each (`found`); `source`: .mjs code, whose `${NAME}` splices are rendered first. */
function spliceScan(text, { source = false } = {}) {
  const t = flat(source ? renderSplices(withoutCommentMarkers(text)) : text);
  // Sentence colons: in prose a code span holds none; in code the template delimiters are backticks, so only the rules are masked.
  let masked = source ? t : maskCode(t);
  if (source) for (const rule of Object.values(SPLICE_RULES)) for (let at = t.indexOf(rule); at >= 0; at = t.indexOf(rule, at + 1)) masked = masked.slice(0, at) + maskCode(rule) + masked.slice(at + rule.length);
  const found = [];
  let seen = 0;
  for (const [name, rule] of Object.entries(SPLICE_RULES)) {
    for (let at = t.indexOf(rule); at >= 0; at = t.indexOf(rule, at + 1)) {
      seen += 1;
      const end = at + rule.length;
      const before = t.slice(Math.max(0, at - 60), at);
      const tail = OWN_END.test(rule) ? t.slice(end - 1, end + 60) : t.slice(end, end + 60);
      const hit = (why) => found.push(`${name}: ${why}: ...${t.slice(Math.max(0, at - 30), end + 40)}...`);
      if (AFTER_END.test(tail)) hit('a parenthesis, lower-case word or Or/And/But fragment follows the sentence end');
      if (!/^[A-Z]/.test(rule) && /[.!?][)"'`*_\]]*\s$/.test(before)) hit('a sentence starts in lower case');
      if (/^[A-Z]/.test(rule) && /[a-z,;]\s$/.test(before)) hit('a capital starts inside a clause');
      if (DOUBLED.test(t.slice(Math.max(0, at - 3), at + 3)) || DOUBLED.test(t.slice(end - 3, end + 3))) hit('doubled punctuation');
      const lead = /:\s$/.test(before);
      if (lead && /^\s*:/.test(t.slice(end, end + 5))) hit('the rule stands between two colons');
      const inner = masked.slice(at, end).search(/:(?=\s)/);
      if (lead && inner >= 0 && inner <= 120) hit('a colon lead-in before a rule that holds its own colon');
      const cols = [...masked.matchAll(SENTENCE_COLON)].map((m) => m.index).filter((x) => x >= at - 120 && x < end + 120);
      for (let k = 0; k + 2 < cols.length; k += 1) {
        if (cols[k + 2] - cols[k] <= 120 && cols[k + 2] >= at && cols[k] < end) { hit('three colons within 120 characters'); break; }
      }
    }
  }
  return { found, seen };
}
const spliceDamage = (text, options) => spliceScan(text, options).found;
/** The rendered texts that splice a rule at run time: each is read as the user meets it. */
const RENDERED_SPLICES = {
  REVIEW_RECORD_RULE: () => REVIEW_RECORD_RULE,
  SECURITY_VERDICT_RULE: () => SECURITY_VERDICT_RULE,
  'review --help': () => reviewHelp(),
  'owedText weak_key': () => owedText({ reason: 'weak_key', n: 3, line: 'x' }),
  'owedText key_elsewhere': () => owedText({ reason: 'key_elsewhere', n: 3, line: 'x' }),
  // Round 44: every count, the sentence form and the two refusals that carry it (round 46: the counts and facts are data).
  ...Object.fromEntries([0, 1, 2].flatMap((records) => [
    [`securityBlockSentence ranks ${records}`, () => securityBlockSentence({ security: false, records, ranks: ['minor', 'nit'], where: 'a.js:1', line: 'verdict: BLOCK' })],
    [`securityBlockSentence security ${records}`, () => securityBlockSentence({ security: true, records, where: 'a.js:1', line: 'severity: HIGH' })],
  ])),
  'refusalFor security_block security': () => denialFor('cli', 'security_block', { block: { security: true, records: 1, where: 'a.js:1', line: 'x' } }),
  'refusalFor security_block rank replacing': () => denialFor('cli', 'security_block', { block: { security: false, records: 2, ranks: ['nit'] }, replacing: true }),
  'securityCloseLine security': () => denialFor('cli', 'close_incomplete', { security: { security: true, records: 1, where: 'a.js:1' } }),
  'securityCloseLine rank': () => denialFor('cli', 'close_incomplete', { security: { security: false, records: 2, ranks: ['nit'] } }),
  'findingCloseLine block 1': () => denialFor('cli', 'close_incomplete', { finding: { why: 'block', need: 'fix', block: { findings: 1, line: 'x' } } }),
  'findingCloseLine block 2': () => denialFor('cli', 'close_incomplete', { finding: { why: 'block', need: 'fix', block: { findings: 2 } } }),
  // Round 46: every row of the review hold's golden file (tests/fixtures/review-hold.golden.txt).
  ...Object.fromEntries(goldenRows().map(([id, text]) => [`golden ${id}`, () => text])),
};

test('no shipped text damages the sentence around a rule it quotes', async () => {
  const files = (await shippedTexts()).filter((file) => !PARTIAL_SCAN_SKIP.has(file));
  assert.ok(files.length > 100, `the splice scan found ${files.length} files`);
  const offenders = [];
  let seen = 0;
  const scan = (where, text, options) => {
    const result = spliceScan(text, options);
    seen += result.seen;
    for (const hit of result.found) offenders.push(`${where}: ${hit}`);
  };
  for (const file of files) {
    const raw = await read(file);
    if (file.endsWith('.json')) for (const s of jsonStrings(JSON.parse(raw))) scan(file, s);
    else scan(file, raw, { source: file.endsWith('.mjs') });
  }
  for (const [name, render] of Object.entries(RENDERED_SPLICES)) scan(name, render());
  assert.ok(seen >= 50, `the splice scan met ${seen} verbatim rules`);
  assert.deepEqual(offenders, [], 'fix the sentence around the constant, never the constant');
});

test('the splice guard flags every shipped splice defect and every hand-made one, and passes a whole sentence', async () => {
  // The guard's shipped scan stays in this file: a deleted scan fails here.
  assert.match(await read('tests', 'review-reader-contract.test.mjs'), /^test\('no shipped text damages the sentence around a rule/m);
  const { REVIEW_LIFT_RULE, REVIEW_PROSE_RULE, REVIEW_FIX_ROUND_RULE } = REVIEW_RULES;
  const dot = (rule) => (OWN_END.test(rule) ? rule : `${rule}.`);
  // A whole sentence: a capitalised rule opens one, a lower-case rule follows a comma (a colon lead-in is no frame for a rule
  // with a colon of its own near its start, as REVIEW_PROSE_RULE).
  const whole = (rule) => (/^[A-Z]/.test(rule) ? `Before. ${dot(rule)} After.` : `Before, ${dot(rule)} After.`);
  // The damage as it shipped (round 43), each by the check that alone catches it.
  const SPLICE_FIXTURES = [
    ['a parenthesis', `Before: ${REVIEW_LIFT_RULE} (until then a recorded approval delivers nothing, and the fix round needs no \`--reopen\`). After.`],
    ['Or/And/But fragment', `Until it lifts: ${REVIEW_LIFT_RULE} Or the user waives it (\`tools skip review\`).`],
    ['colon lead-in', `The three key words are verdict, rank and severity: ${REVIEW_PROSE_RULE}`],
    ['between two colons', `the open BLOCK named findings: ${REVIEW_FIX_ROUND_RULE}: its last line lifts the BLOCK`],
  ];
  for (const [why, text] of SPLICE_FIXTURES) assert.ok(spliceDamage(text).some((hit) => hit.includes(why)), `${why}: ${text}`);
  // The hand-made damage, by kind: each kind applies to some rule, and each flagged text names that kind's check.
  const KINDS = {
    'parenthesis after the sentence end': [() => true, (r) => `Before: ${dot(r)} (until then it holds).`, 'a parenthesis'],
    'Or fragment': [() => true, (r) => `Before: ${dot(r)} Or the user waives it.`, 'Or/And/But fragment'],
    'And fragment': [() => true, (r) => `Before: ${dot(r)} And the user waives it.`, 'Or/And/But fragment'],
    'But fragment': [() => true, (r) => `Before: ${dot(r)} But the user waives it.`, 'Or/And/But fragment'],
    'lower-case after the sentence end': [() => true, (r) => `Before: ${dot(r)} then it holds.`, 'lower-case word'],
    'lower-case sentence start': [(r) => !/^[A-Z]/.test(r), (r) => `Before. ${r}. After.`, 'starts in lower case'],
    'capital inside a clause': [(r) => /^[A-Z]/.test(r), (r) => `Before, ${r} After.`, 'capital starts inside a clause'],
    'doubled period': [() => true, (r) => `Before: ${r}${OWN_END.test(r) ? '.' : '..'} After.`, 'doubled punctuation'],
    'colon-semicolon': [() => true, (r) => `Before: ${r}:; After.`, 'doubled punctuation'],
    'double colon': [() => true, (r) => `Before: ${r}:: After.`, 'doubled punctuation'],
    'between two colons': [() => true, (r) => `Before: ${r}: After.`, 'between two colons'],
    'three colons': [(r) => r.length < 110, (r) => `Say: it: ${r} then: more.`, 'three colons'],
  };
  const applied = Object.fromEntries(Object.keys(KINDS).map((kind) => [kind, 0]));
  for (const [name, rule] of Object.entries(SPLICE_RULES)) {
    assert.deepEqual(spliceDamage(whole(rule)), [], `${name} in a whole sentence passes`);
    for (const [kind, [applies, make, why]] of Object.entries(KINDS)) {
      if (!applies(rule)) continue;
      applied[kind] += 1;
      const text = make(rule);
      assert.ok(spliceDamage(text).some((hit) => hit.includes(why)), `${name}, ${kind}: flagged: ${text}`);
    }
  }
  for (const [kind, count] of Object.entries(applied)) assert.ok(count > 0, `the damage "${kind}" applies to some rule`);
  // A colon lead-in counts only when the rule's own colon is near its start: PROSE holds one, LIFT's stands far in.
  assert.ok(spliceDamage(`severity: ${REVIEW_PROSE_RULE}`).some((hit) => hit.includes('colon lead-in')));
  assert.deepEqual(spliceDamage(`rule: ${REVIEW_LIFT_RULE} After.`), []);
  // Code renders its splices first; a code span's colon is no sentence colon in prose.
  assert.ok(spliceDamage('return `x: ${REVIEW_FIX_ROUND_RULE}: ${lift}`;', { source: true }).some((hit) => hit.includes('between two colons')));
  assert.deepEqual(spliceDamage('return `x, so ${REVIEW_FIX_ROUND_RULE}; ${lift}`;', { source: true }), []);
  // A JSON string is read alone: the damage inside one is flagged, and two adjacent strings never merge into one.
  assert.ok(spliceDamage(JSON.parse(`{"a":["${REVIEW_LIFT_RULE.replaceAll('`', '\\u0060')} (until then it holds)."]}`).a[0]).length > 0);
  const pair = jsonStrings(JSON.parse(JSON.stringify({ a: [`Rule: ${dot(REVIEW_FIX_ROUND_RULE)}`, '(then it holds).'] })));
  assert.deepEqual(pair.flatMap((s) => spliceDamage(s)), [], 'two adjacent JSON strings are read one by one');
  assert.ok(spliceDamage(pair.join(' ')).length > 0, 'the same two strings joined are flagged');
});

// The stem guard: a rule retold in other words shares no shingle with it, so the partial-copy scan misses it. The clauses a
// text tends to retell have their stems here, and no shipped text (code, its comments and strings included, and every
// document) holds one outside a verbatim copy of a rule; a text quotes the constant (`${NAME}` in code) instead. Every rule
// has a row: its stems, or why it has none, so a new rule cannot skip this guard.
const RULE_STEMS = {
  REVIEW_ANY_FINDING_RULE: ['any real defect', 'minor ones? (are |is )?included', 'minors? (are |is )?included', 'nits? (are |is )?included', 'a minor one',
    'with any (real )?(finding|defect|issue)s?\\b',
    'any (real |single )?(finding|defect)s?\\b[^.;:]{0,30}\\b(is|are|makes?|gives?|means?|counts? as|blocks?)\\b[^.;:]{0,20}\\bBLOCK',
    'BLOCKs? on (it|them|a minor|a nit|any|every)', 'a minor (finding|defect|issue) is'],
  REVIEW_ANY_RANK_RULE: ['a nit as much', 'a finding of any (rank|severity)', '(record|finding)s? \\(?of any rank', 'no rank is too low'],
  REVIEW_FIX_ROUND_RULE: ['fix(es)? (every|all) (finding|of them)', 'next (implementer )?round', 'reviews? again',
    'every finding of each BLOCK is fixed', 'findings? (is|are) fixed in the (next |same )?round',
    'new (reviewer|review)[^.;]{0,60}finds? nothing', 'until (a|the) (new )?review(er)?[^.;]{0,40}finds? nothing', 'findings are fixed and a new review'],
  REVIEW_LIFT_RULE: 'no stem: the paraphrase scan above (PARAPHRASE and the structural check) guards how a BLOCK and an APPROVE settle',
  REVIEW_BLOCK_FORM_RULE: 'no stem: the paraphrase scan above guards the BLOCK form',
  REVIEW_APPROVE_WORD_RULE: 'no stem: the paraphrase scan above guards the APPROVE word',
  REVIEW_LENGTH_RULE: 'no stem: the length tests below pin every figure with a length unit to REVIEW_MESSAGE_LIMIT_TEXT',
  REVIEW_READ_RULE: 'no stem: a list of what is read, retold only by repeating its items, which the partial-copy scan catches',
  REVIEW_ENCODING_RULE: 'no stem: a closed list of characters, retold only by repeating its items, which the partial-copy scan catches',
  REVIEW_KEY_FORMS_RULE: 'no stem: a closed list of forms, retold only by repeating its items, which the partial-copy scan catches',
  REVIEW_PROSE_RULE: 'no stem: its words (finding, level, outcome) are the plain words every text uses',
  REVIEW_LAST_LINE_RULE: 'no stem: the paraphrase scan above guards the last line',
  REVIEW_PLAIN_RECORD_RULE: 'no stem: the paraphrase scan above guards the filler and the colon',
  REVIEW_OWED_RULE: 'no stem: the paraphrase scan above guards the owed outcome',
  REVIEW_SECURITY_SEVERITY_RULE: ['a finding of any severity', 'any severity (blocks?|is a BLOCK)', '(MEDIUM|LOW)( or (MEDIUM|LOW))? (blocks?|is a BLOCK)\\b',
    'severity is reported'],
};
const STEM = new RegExp(Object.values(RULE_STEMS).filter(Array.isArray).flat().join('|'), 'gi');
// Retellings the stem guard must catch, each by a stem.
const WRONG_STEM_PHRASES = ['the implementer fixes all of them in the next round', 'a review that found any real defect, minor ones included',
  'fix every finding in the next implementer round', 'a nit as much as a blocker', 'minor findings and nits included', 'a new reviewer reviews again',
  'it is fixed in the next round',
  // R42: one per shape the stems above missed.
  'A review with any finding, minors included, is a BLOCK', 'a review with any finding is a BLOCK', 'any defect, a nit or a minor, is a BLOCK',
  'minor ones are included', 'a nit is included', 'minors included', 'A minor finding is a defect like any other: the review BLOCKs on it',
  'every finding of each BLOCK is fixed in the round that follows it', 'findings are fixed in the next round',
  'the fix round changes the code and a new reviewer, started after that change, finds nothing',
  'run close is refused until a review started after the fix finds nothing',
  'a recorded BLOCK holds the close until its findings are fixed and a new reviewer reviewed the change',
  'a record of any rank is a BLOCK', 'a finding of any severity blocks', 'no rank is too low to count',
  // R43: the security seat's severity rule retold.
  'A confirmed MEDIUM or LOW blocks too', 'any severity blocks', 'BLOCK when any finding of any severity is reported'];
// The R42 retellings as they were shipped: each is caught by a stem, and each that names a severity and an outcome by the
// backstop too.
const OLD_RETELLINGS = [
  ['A review with any finding, minors included, is a BLOCK; the fix and a new review follow in this run.', true], // policies/verification.md, workflows/review.md
  ['This run was recorded before the rule that a review with any finding, minors included, is a BLOCK, so its verdict reads:', true], // docs/examples/bug-fix.md
  ['This run was recorded before the rule that a review with any finding is a BLOCK, so the reviewer wrote:', true], // README.md
  ['A minor finding is a defect like any other: the review BLOCKs on it, with no question:', true], // policies/questions.md
  ['**A review with any finding is a BLOCK.**', true], // policies/dispatch.md heading
  ['Every finding of each BLOCK is fixed in the round that follows it; none is moved to the todo list or to a later round.', false], // policies/execution.md
  ['`run close` is refused until the fix round changes the code and a new reviewer, started after that change, finds nothing.', false], // README.md, bug-fix.md
  ['`run close` is refused until a review started after the fix finds nothing; a second try does not lift it.', false], // lib/flow-gate.mjs
  ['A recorded BLOCK then holds the close until its findings are fixed and a new reviewer reviewed the change;', false], // lib/flow-gate.mjs
  ['A record of any rank, or a BLOCK line as the grammar reads it, is a BLOCK that lifts only by the review lift rule above.', true], // protocol.md
  ['a finding record of any rank (`rank:` blocker, major, minor or nit) makes the review a BLOCK', true], // docs/REFERENCE.md
  ['Finding records (of any rank) are a BLOCK with `records`, whatever its verdict line says;', true], // lib/flow-gate.mjs comment
];
// Stems that are no retelling of a rule: file, then the text cut out before the scan (white space may differ), then why.
// Each must still name text in its file. A STEM_OK text also exempts its sentence from the backstop below.
const STEM_OK = [
  ['bin/review.mjs', 'with a rank or severity word (blocker, major, minor, nit, HIGH, MEDIUM, LOW) counts as BLOCK',
    'the plain record line form: names the rank vocabulary the reader accepts, not the any-finding rule'],
  ['lib/review-state.mjs', 'A BLOCK whose worst finding is minor or nit needs no new review', 'the delta check (MINOR_LIFT_RULE): what lifts such a BLOCK, not what blocks'],
  ['lib/review-state.mjs', 'The last review BLOCK (worst finding minor or nit) was lifted', 'the delta check (DELTA_LIFTED): what the close says it did'],
  ['registries/learning.json', 'a BLOCK of minor findings or nits is not counted', 'what the review streak counts, not what blocks'],
  ['policies/verification.md', "The rank is the one the reviewer's records give, or `review record --verdict BLOCK --findings N --worst", 'where the rank is read from (the flag names the vocabulary)'],
  ['lib/security-review.mjs', 'each finding in the json block that ends the message', 'the json block: the word names the fenced block, not an outcome'],
  ['registries/agent-roles.json', 'RANK is blocker, major, minor or nit in double quotes', 'VERDICT_BLOCK_BRIEF: the vocabulary of the json block'],
  ['agents/code-reviewer.md', 'RANK is blocker, major, minor or nit in double quotes', 'VERDICT_BLOCK_BRIEF: the vocabulary of the json block'],
  ['agents/adversarial-skeptic.md', 'RANK is blocker, major, minor or nit in double quotes', 'VERDICT_BLOCK_BRIEF: the vocabulary of the json block'],
  ['policies/verification.md', 'RANK is blocker, major, minor or nit in double quotes', 'VERDICT_BLOCK_BRIEF: the vocabulary of the json block'],
  ['policies/security-review-checklist.md', 'in the json block that ends the message', 'the json block: the word names the fenced block, not an outcome'],
  ['lib/security-review.mjs', 'one per finding, of any rank, in a JSON-like object', 'parser comment: counts finding records, states no verdict rule'],
  ['lib/security-review.mjs', 'A list of choices joined by', 'comment on template detection: names the severity vocabulary as examples, states no verdict rule'],
];
/** `text` as the stem scan reads it: comment markers dropped, white space flattened, every verbatim rule and STEM_OK text cut out. */
function stemScanText(text, file) {
  let out = flat(withoutCommentMarkers(text));
  for (const [where, phrase] of STEM_OK) if (where === file) out = out.replace(new RegExp(phraseSource(phrase), 'g'), ' ');
  return withoutOwnedRules(out);
}
const stemHits = (text, file) => [...stemScanText(text, file).matchAll(STEM)].map((match) => match[0]);

test('every rule has stems or says why it has none, and the stems catch the retellings', () => {
  assert.deepEqual(Object.keys(RULE_STEMS).sort(), Object.keys(REVIEW_RULES).sort(), 'RULE_STEMS has a row for every rule');
  for (const [name, stems] of Object.entries(RULE_STEMS)) {
    assert.ok(Array.isArray(stems) ? stems.length > 0 : /^no stem: \S/.test(stems), `${name}: stems, or "no stem:" and why`);
  }
  for (const wrong of WRONG_STEM_PHRASES) assert.ok(stemHits(wrong, 'any/file.mjs').length > 0, `the stem guard catches: ${wrong}`);
  // A retelling wrapped over JSDoc lines is read as one run.
  assert.ok(stemHits('/**\n * the implementer fixes every\n * finding of the review\n */', 'any/file.mjs').length > 0, 'a JSDoc-wrapped retelling');
  assert.ok(stemHits('// the implementer fixes every\n// finding of the review', 'any/file.mjs').length > 0, 'a line-comment-wrapped retelling');
  // A quoted constant, in code or verbatim, is no hit.
  assert.deepEqual(stemHits('return `after a BLOCK, ${REVIEW_FIX_ROUND_RULE}; ${REVIEW_ANY_FINDING_RULE}`;', 'any/file.mjs'), []);
  for (const [name, rule] of Object.entries(REVIEW_RULES)) assert.deepEqual(stemHits(`Before. ${rule} After.`, 'any/file.md'), [], `${name} quoted whole`);
});

test('no shipped text, code comments and strings included, retells a rule by its stems', async () => {
  const files = await shippedTexts();
  // The scan reads code and its comments: the shipped .mjs files of lib/ and bin/, with bin/review.mjs's header comment.
  for (const dir of ['lib/', 'bin/']) assert.ok(files.some((file) => file.startsWith(dir) && file.endsWith('.mjs')), `the scan reads .mjs files under ${dir}`);
  assert.ok(files.includes('bin/review.mjs'));
  assert.ok(stemScanText(await read('bin/review.mjs'), 'bin/review.mjs').includes('the reviewer\'s verdict, written where the flow gate reads it'), 'the scan reads comments');
  const offenders = [];
  for (const file of files) {
    if (PARTIAL_SCAN_SKIP.has(file)) continue;
    for (const hit of stemHits(await read(file), file)) offenders.push(`${file}: ${hit}`);
  }
  assert.deepEqual(offenders, [], 'quote the constant from lib/review-tokens.mjs (`${NAME}` in code) instead of retelling it');
  for (const [where, phrase, why] of STEM_OK) {
    assert.ok(typeof why === 'string' && why.length > 0, `STEM_OK says why: ${where}: ${phrase}`);
    assert.match(flat(withoutCommentMarkers(await read(where))), new RegExp(phraseSource(phrase)), `STEM_OK still names text: ${where}: ${phrase}`);
  }
});

// The semantic backstop: a retelling in words no stem names still pairs a severity word with an outcome word. Every shipped
// sentence that does so quotes REVIEW_ANY_FINDING_RULE, REVIEW_ANY_RANK_RULE or REVIEW_SECURITY_SEVERITY_RULE, or is in
// STEM_OK with its reason. The token APPROVE is read in capitals only, so a sample output written in lower case ("approve with
// changes") stays out; the severity words MEDIUM and LOW count in capitals only.
const SEV_WORD = /\b(minors?|nits?|nitpicks?|cosmetic|low[- ]severity|any (real |single )?(finding|defect)s?|any (severity|rank)|of any rank|however (small|minor|slight))\b/i;
/** The security seat's severity words, in capitals only: "low" and "medium" are plain words. */
const SEV_UPPER = /\b(MEDIUM|LOW)\b/;
/** The outcome words. `pass` stays out: "report every finding in this one pass" names no outcome. A lower-case `block` as an
 * identifier (`block?.records`, `block.where`, `$block`) is no hit. */
const OUT_WORD = /\b(BLOCKs?|APPROVEs?)\b|(?<![.$])\b(blocks?|blocked|blocking|fails?|failed|failing|passes|approves|approved)\b(?![?.]+\w)/;
/** Sentence ends: after `.`, `!` or `;`, also after a closing bracket or quote and the comma of a list (`.",`), so a JSON
 * string list is not one sentence; `?` ends one only before a capital, so `a?.b` and the ternary `a ? b : c` never split. */
const SENT = /(?<=(?<!\?)[.!;][)"'`]*,?)\s+|(?<=\?[)"']*)\s+(?=[A-Z])/;
/** The rules that say how a BLOCK settles name ranks and outcomes themselves: a verbatim copy is cut out, the words around it are read. */
const SETTLE_RULES = [REVIEW_RULES.REVIEW_LIFT_RULE, REVIEW_RULES.REVIEW_FIX_ROUND_RULE, MINOR_LIFT_RULE];
/** The sentences of `file` as the backstop reads them: in code a ternary branch on its own line is its own sentence, and in
 * markdown a table row ends one. */
function backstopSentences(text, file) {
  let t = withoutCommentMarkers(text);
  if (file.endsWith('.mjs')) t = t.replace(/\n[ \t]*[?:][ \t]+(?=`)/g, ' ; ');
  if (file.endsWith('.md')) t = t.replace(/\|[ \t]*\n(?=[ \t]*\|)/g, '|;\n');
  return SETTLE_RULES.reduce((out, rule) => out.replaceAll(rule, '(quoted rule)'), flat(t)).split(SENT);
}
const BACKSTOP_QUOTES = [REVIEW_RULES.REVIEW_ANY_FINDING_RULE, REVIEW_RULES.REVIEW_ANY_RANK_RULE, REVIEW_RULES.REVIEW_SECURITY_SEVERITY_RULE];
const backstopQuoted = (s) => BACKSTOP_QUOTES.some((q) => s.includes(q)) || /\$\{REVIEW_(ANY_(FINDING|RANK)|SECURITY_SEVERITY)_RULE\}/.test(s);
/** Whether the backstop flags sentence `s` of `file`. */
const backstopFlags = (s, file) => (SEV_WORD.test(s) || SEV_UPPER.test(s)) && OUT_WORD.test(s) && !backstopQuoted(s)
  && !STEM_OK.some(([where, phrase]) => where === file && new RegExp(phraseSource(phrase)).test(s));
const BACKSTOP_BAD = ['A review with any finding is a BLOCK.', 'Minor findings make the review block and are fixed later; APPROVE needs none.',
  'A nit never passes the review.', 'Any severity blocks.', 'Cosmetic issues are a BLOCK too.', 'A finding however small blocks the close.',
  'Nits block the review.', 'A nit fails the review.', 'A confirmed MEDIUM or LOW blocks too.', 'A LOW finding fails the review.'];

test('every shipped sentence naming a severity word and a BLOCK/APPROVE word quotes ANY_FINDING, ANY_RANK or SECURITY_SEVERITY, or is in STEM_OK', async () => {
  for (const bad of BACKSTOP_BAD) assert.ok(backstopFlags(bad, 'any/file.md'), `the backstop flags: ${bad}`);
  for (const rule of BACKSTOP_QUOTES) assert.ok(!backstopFlags(`Under it ${rule}.`, 'any/file.md'), `a quote passes: ${rule}`);
  assert.ok(!backstopFlags('Verdict: block (two majors), approve with changes.', 'any/file.md'), 'a lower-case sample output stays out');
  assert.deepEqual('"One BLOCK item.",\n "A minor item."'.split(SENT).map((s) => s.trim()), ['"One BLOCK item.",', '"A minor item."'], 'a JSON string list splits per item');
  assert.ok(!backstopFlags('Rank each finding blocker, major, minor or nit, and report every finding in this one pass.', 'any/file.md'), 'a pass names no outcome');
  for (const code of ['cond ? `a nit` : `ok`', 'x = a?.b ? "a nit" : "BLOCK";']) assert.equal(backstopSentences(code, 'any/file.mjs').length, 1, `one sentence: ${code}`);
  // R43: a quote in one ternary branch hid the other (lib/decisions.mjs); each branch on its own line is its own sentence.
  const branches = backstopSentences('return ok\n    ? `${REVIEW_ANY_RANK_RULE}, so BLOCK`\n    : `of any severity, so that review counts as BLOCK`;', 'any/file.mjs');
  assert.equal(branches.length, 3, 'the head and each ternary branch are sentences of their own');
  assert.deepEqual(branches.map((s) => backstopFlags(s, 'any/file.mjs')), [false, false, true], 'the unquoted branch is flagged');
  const rows = backstopSentences('| 2 | a minor one |\n| 3 | it failed |', 'x.md');
  assert.equal(rows.length, 2, 'a table row ends a sentence');
  assert.ok(rows.every((s) => !backstopFlags(s, 'x.md')), 'a severity word and an outcome word in two rows are no sentence');
  const offenders = [];
  for (const file of await shippedTexts()) {
    if (PARTIAL_SCAN_SKIP.has(file)) continue;
    for (const s of backstopSentences(await partialScanText(file), file)) {
      if (backstopFlags(s, file)) offenders.push(`${file}: ${s.slice(0, 160)}`);
    }
  }
  assert.deepEqual(offenders, [], 'quote REVIEW_ANY_FINDING_RULE, REVIEW_ANY_RANK_RULE or REVIEW_SECURITY_SEVERITY_RULE, or list the sentence in STEM_OK with a reason');
});

test('the stem scan and the backstop catch every R42 retelling and every hand mutation of the three finding rules', async () => {
  // The backstop's shipped scan stays in this file: a deleted scan fails here.
  assert.match(await read('tests', 'review-reader-contract.test.mjs'), /^test\('every shipped sentence naming a severity word and a BLOCK\/APPROVE word/m);
  assert.match(await read('tests', 'review-reader-contract.test.mjs'), /backstopSentences\(await partialScanText\(file\), file\)/, 'the shipped scan reads sentences as the backstop splits them');
  for (const [old, named] of OLD_RETELLINGS) {
    assert.ok(stemHits(old, 'any/file.md').length > 0, `a stem catches: ${old}`);
    if (named) assert.ok(backstopFlags(old, 'any/file.md'), `the backstop catches: ${old}`);
  }
  const caught = (text) => stemHits(text, 'any/file.md').length > 0 || backstopSentences(text, 'any/file.md').some((s) => backstopFlags(s, 'any/file.md'));
  const MUTANTS = {
    REVIEW_ANY_FINDING_RULE: [['a minor one or a nit', 'minors and nits'], ['any real defect', 'any finding'], ['is a BLOCK', 'blocks'],
      ['a nit included', 'nits are included']],
    REVIEW_ANY_RANK_RULE: [['a nit as much as a blocker', 'a nit as well as a blocker']],
    REVIEW_FIX_ROUND_RULE: [['the next implementer round fixes every finding', 'the next round fixes every finding'],
      ['a new reviewer reviews again, except', 'a new reviewer, started after the fix, finds nothing, except']],
    REVIEW_SECURITY_SEVERITY_RULE: [['BLOCK when a finding of any severity is reported', 'a confirmed MEDIUM or LOW blocks too'],
      ['BLOCK when', 'the review blocks when']],
  };
  for (const [name, edits] of Object.entries(MUTANTS)) {
    const rule = REVIEW_RULES[name];
    for (const [from, to] of edits) {
      assert.ok(rule.includes(from), `${name} holds "${from}"`);
      const text = `Before. ${rule.replace(from, to)} After.`;
      assert.ok(caught(text), `${name}, "${from}" to "${to}": caught`);
    }
    assert.ok(!caught(`Before. ${rule} After.`), `${name} quoted whole passes`);
  }
});

// t397: the reference names the refusal ranges as the oracle writes them out (tests/review-oracle.mjs).
test('docs state the refusal ranges of the tag and bidi classes as the oracle writes them', async () => {
  const doc = flat(await read('docs', 'REFERENCE.md'));
  assert.ok(doc.includes(`${uPlus(TAG_BLOCK_RANGE[0])} to ${uPlus(TAG_BLOCK_RANGE[1])}`), 'the Tags block range');
  // The bidi controls as the reference writes them: a run of three or more consecutive code points as "first to last", the
  // others one by one.
  const runs = [];
  for (const code of BIDI_CONTROLS) {
    const last = runs.at(-1);
    if (last && code === last.at(-1) + 1) last.push(code);
    else runs.push([code]);
  }
  const named = runs.flatMap((run) => (run.length >= 3 ? [`${uPlus(run[0])} to ${uPlus(run.at(-1))}`] : run.map(uPlus))).join(', ');
  assert.ok(doc.includes(named), `the Bidi_Control points: ${named}`);
  assert.doesNotMatch(doc, /U\+E0020 to U\+E007E/, 'no stale tag range');
});

// The invariant of the length limit: the reader owes over_limit exactly when `message.length` (UTF-16 code units) passes
// REVIEW_MESSAGE_LIMIT, and every text that states the limit quotes REVIEW_MESSAGE_LIMIT_TEXT, the figure with its unit.
const ASTRAL = String.fromCodePoint(0x1F600); // two UTF-16 code units, one code point
const LATIN = String.fromCodePoint(0xE9); // one code unit outside ASCII
const LIMIT_HEAD = 'verdict: BLOCK\n';
/** A message of exactly `REVIEW_MESSAGE_LIMIT + delta` code units: the head, then `filler` as far as it fits, then 'a'. */
function messageOf(filler, delta) {
  const size = REVIEW_MESSAGE_LIMIT + delta;
  const room = size - LIMIT_HEAD.length;
  const body = filler.repeat(Math.floor((room - 1) / filler.length));
  return LIMIT_HEAD + body + 'a'.repeat(room - body.length);
}

test('the reader owes over_limit exactly when the message passes the limit in UTF-16 code units', () => {
  assert.equal(REVIEW_MESSAGE_LIMIT_TEXT, `${REVIEW_MESSAGE_LIMIT.toLocaleString('en-US')} UTF-16 code units`);
  assert.equal(ASTRAL.length, 2);
  assert.equal(LATIN.length, 1);
  for (const filler of ['a', ASTRAL, LATIN]) {
    for (const delta of [-1, 0, 1, 2]) {
      const message = messageOf(filler, delta);
      const name = `${filler.codePointAt(0).toString(16)} at limit ${delta >= 0 ? '+' : ''}${delta}`;
      assert.equal(message.length, REVIEW_MESSAGE_LIMIT + delta, name);
      assert.equal(owedReason(message)?.reason === 'over_limit', delta > 0, name);
      assert.equal(readVerdict(message), delta <= 0 ? 'BLOCK' : null, name);
    }
  }
  // Code points are not the unit: astral characters within the limit in code points are over it in units.
  const n = Math.ceil((REVIEW_MESSAGE_LIMIT - LIMIT_HEAD.length + 1) / 2);
  const astral = LIMIT_HEAD + ASTRAL.repeat(n);
  assert.ok([...astral].length <= REVIEW_MESSAGE_LIMIT);
  assert.ok(astral.length > REVIEW_MESSAGE_LIMIT);
  assert.equal(owedReason(astral)?.reason, 'over_limit');
  assert.equal(readVerdict(astral), null);
  // The texts quote the figure with its unit.
  assert.ok(owedText({ reason: 'over_limit' }).includes(REVIEW_MESSAGE_LIMIT_TEXT), 'the close names the limit with its unit');
  assert.ok(owedText({ reason: 'over_limit' }).includes(MAX_HOOK_PAYLOAD_BYTES_TEXT), 'the close names the payload cap with its unit');
  assert.equal(MAX_HOOK_PAYLOAD_BYTES_TEXT, `${MAX_HOOK_PAYLOAD_BYTES.toLocaleString('en-US')} bytes`);
  assert.ok(REVIEW_LENGTH_RULE.includes(REVIEW_MESSAGE_LIMIT_TEXT), 'REVIEW_LENGTH_RULE quotes the limit with its unit');
});

// The limit is derived from the hook payload cap: a message of REVIEW_MESSAGE_LIMIT units, however a harness JSON-encodes it,
// fits MAX_HOOK_PAYLOAD_BYTES with an envelope of the other fields, so the gate reads every message within the limit.
const CJK = String.fromCodePoint(0x4E00); // one code unit, three UTF-8 bytes
const CONTROL = String.fromCodePoint(1); // one code unit, six bytes once JSON-escaped
/** Python's ensure_ascii: every unit past ASCII written as \uXXXX. */
const ensureAscii = (json) => json.replace(/[\u0080-\uffff]/g, (unit) => `\\u${unit.charCodeAt(0).toString(16).padStart(4, '0')}`);
const ENVELOPE_FILL = 65000;

test('a message of exactly the limit, in the worst JSON encoding, fits the hook payload cap', () => {
  assert.equal(REVIEW_MESSAGE_LIMIT, Math.floor((MAX_HOOK_PAYLOAD_BYTES - HOOK_ENVELOPE_BYTES) / JSON_BYTES_PER_UNIT));
  assert.ok(ENVELOPE_FILL < HOOK_ENVELOPE_BYTES);
  for (const filler of ['a', CONTROL, CJK, ASTRAL]) {
    const body = filler.repeat(Math.floor(REVIEW_MESSAGE_LIMIT / filler.length));
    const message = body + 'a'.repeat(REVIEW_MESSAGE_LIMIT - body.length);
    assert.equal(message.length, REVIEW_MESSAGE_LIMIT);
    const payload = { hook_event_name: 'SubagentStop', session_id: 's1', agent_id: 'r1', agent_type: 'llm-orchestrator:code-reviewer', cwd: '/p', transcript_path: 'x'.repeat(ENVELOPE_FILL), last_assistant_message: message };
    for (const [name, encode] of [['JSON.stringify', JSON.stringify], ['ensure_ascii', (value) => ensureAscii(JSON.stringify(value))]]) {
      const bytes = Buffer.byteLength(encode(payload), 'utf8');
      assert.ok(bytes <= MAX_HOOK_PAYLOAD_BYTES, `${filler.codePointAt(0).toString(16)} by ${name}: ${bytes} bytes`);
    }
  }
});

// No text claims the message is read with no length cut. Each phrase is scoped to the message, so an unbounded set of
// encodings, an id of any length or a file read whatever its size is no hit.
const NO_CUT_ALTERNATIVES = ['length cut', 'past any length', "\\b(whole|entire|full|complete) (final |reviewer'?s? )?message\\b", 'and whole\\b',
  '\\bmessages?\\b[^.;]{0,60}\\b(whatever|regardless of|irrespective of) (its |the |their )?(size|length)\\b',
  '\\bmessages?\\b[^.;]{0,60}\\b(with|has|have|having|and) no (length |size )?(cap|limit|ceiling|maximum|bound)\\b',
  '\\bno (length |size )?(cap|limit|ceiling|maximum|bound)s?\\b[^.;]{0,60}\\bmessages?\\b',
  '\\b(reader|gate|reviewer)\\b[^.;]{0,40}\\b(has|have|with|applies|applying|and) no (length |size )?(cap|limit|ceiling|maximum|bound)\\b',
  '\\bmessages? of any (size|length)\\b',
  '\\bnever (cut|truncated|truncates?|trims?|trimmed)\\b[^.;]{0,40}\\bmessage|\\bmessage[^.;]{0,40}\\bnever (cut|truncated|truncates?|trimmed)\\b'];
const noCutOf = (alternatives) => new RegExp(alternatives.join('|'), 'i');
const NO_CUT = noCutOf(NO_CUT_ALTERNATIVES);
// One sentence per alternative that it alone catches (and more for the same alternative).
const NO_CUT_FIXTURES = ['The reader applies no length cut.', 'The verdict is found past any length.', 'The whole message is read.',
  'The gate reads the entire reviewer message.', 'Every line and whole.', 'The message is read, whatever its size.',
  'The message is read regardless of length.', 'The gate reads the reviewer message with no cap.', 'No cap on the message applies.',
  'The gate reads a message of any size.', 'The message is never truncated.', 'No length limit applies to the reviewer message.',
  // No subject word: the message alternative alone catches it (the sentence before is also caught by the reader alternative).
  'Each message is read with no cap.', 'The reader has no length limit.', 'The message is read with no size limit.', 'No limits apply to the message.'];

// A figure with a length unit, in a sentence about the message, the gate, the reader or a reviewer, is the limit's own text
// (REVIEW_MESSAGE_LIMIT_TEXT) and nothing else: a hand-typed figure or a wrong unit drifts.
const FIGURE_UNITS = ['UTF-16 code units?', 'code units?', 'code points?', 'characters?', 'chars?', 'bytes?', 'MiB', 'KiB', 'MB', 'KB'];
// A figure starts after no word character or hyphen, so the 16 of UTF-16 is no figure; a hyphen may join it to its unit.
const figureOf = (units) => new RegExp(`(?<![\\w-])\\d[\\d,_]*[\\s-]*(${units.join('|')})\\b`, 'gi');
const FIGURE_TOPIC = /\b(messages?|gate|reader|reviewer|limit)\b/i;
// A figure with a size unit, in a sentence about a payload or a cap, is the hook payload cap's own text
// (MAX_HOOK_PAYLOAD_BYTES_TEXT) and nothing else. The dot of a file name (lib/review-tokens.mjs) ends no sentence.
const PAYLOAD_UNITS = ['bytes?', 'MiB', 'KiB', 'MB', 'KB'];
// The words that make a sentence one about the hook payload; each is pinned by a PAYLOAD_TOPIC_FIXTURES sentence only it catches.
const PAYLOAD_TOPIC_WORDS = ['payloads?', 'caps?', 'stdin', 'input', 'hook'];
const payloadTopicOf = (words) => new RegExp(`\\b(${words.join('|')})\\b`, 'i');
const PAYLOAD_TOPIC = payloadTopicOf(PAYLOAD_TOPIC_WORDS);
const PAYLOAD_WORD = new RegExp(PAYLOAD_TOPIC.source, 'gi');
const MESSAGE_WORD = /\b(messages?|reviewers?|readers?)\b/i;
const fileDots = (text) => flat(text).replace(/(?<=\w)\.(?=(mjs|cjs|js|md|json|ts|txt|sh|toml|ya?ml)\b)/g, '_');
/** True when a payload word stands before offset `at` of `sentence`, with no message word between the last one and `at`. */
function afterPayloadWord(sentence, at) {
  const before = sentence.slice(0, at);
  let end = -1;
  for (const match of before.matchAll(PAYLOAD_WORD)) end = match.index + match[0].length;
  return end >= 0 && !MESSAGE_WORD.test(before.slice(end));
}
/**
 * The figures in `text` that are not REVIEW_MESSAGE_LIMIT_TEXT, in sentences about the message. The payload cap's own text
 * (MAX_HOOK_PAYLOAD_BYTES_TEXT) passes only as the figure of a payload: after a payload word, no message word between.
 */
function wrongFigures(text, units = FIGURE_UNITS) {
  const out = [];
  for (const sentence of fileDots(text).split(/[.!?;]/)) {
    if (!FIGURE_TOPIC.test(sentence)) continue;
    for (const match of sentence.matchAll(figureOf(units))) {
      if (match[0] === REVIEW_MESSAGE_LIMIT_TEXT) continue;
      if (match[0] === MAX_HOOK_PAYLOAD_BYTES_TEXT && afterPayloadWord(sentence, match.index)) continue;
      out.push(match[0]);
    }
  }
  return out;
}
// Figures with a unit that are no length limit of the message: file, then the text (white space may differ).
const FIGURE_UNRELATED = [
  ['docs/REFERENCE.md', 'the line, 80 characters'], // the owed line as the close quotes it
  ['docs/REFERENCE.md', 'at most 128 characters)'], // a name's length
];
function withoutFigureUnrelated(text, file) {
  let out = text;
  for (const [where, phrase] of FIGURE_UNRELATED) if (where === file) out = out.replace(new RegExp(phraseSource(phrase), 'g'), '');
  return out;
}
const FIGURE_POSITIVE = ['The gate reads up to 1,000,000 characters and ignores the rest.', 'a message over 500,000 characters is owed',
  'the message passed 2,000,000 characters', 'The reviewer message has a 1,000,000 character limit.', 'a 2,000,000-character message',
  'The limit is 2,000,000 characters.',
  // The payload cap's text, as the figure of a message: a wrong message figure all the same.
  `The message passed ${MAX_HOOK_PAYLOAD_BYTES_TEXT}.`, `The hook message passed ${MAX_HOOK_PAYLOAD_BYTES_TEXT}.`,
  `The reviewer message is read up to ${MAX_HOOK_PAYLOAD_BYTES_TEXT}.`, `The payload carries a message of ${MAX_HOOK_PAYLOAD_BYTES_TEXT}.`];
// One sentence per unit that it alone catches.
const FIGURE_UNIT_FIXTURES = ['The message passed 1,000,000 UTF-16 code units.', 'The message passed 2,000,000 code units.', 'The reader reads 2,000,000 code points.', 'The message passed 900 characters.',
  'The reader stops at 900 chars.', 'The message passed 4,000,000 bytes.', 'The message is capped at 2 MB.', 'The message is capped at 2 KB.',
  'The message is capped at 2 MiB.', 'The message is capped at 2 KiB.'];
const FIGURE_NEGATIVE = [`The gate reads a message ${REVIEW_LENGTH_RULE}.`, 'The line is quoted at 80 characters.', owedText({ reason: 'over_limit' }),
  `The gate parses a hook payload up to ${MAX_HOOK_PAYLOAD_BYTES_TEXT}.`, `A reviewer message whose hook payload passes ${MAX_HOOK_PAYLOAD_BYTES_TEXT} is owed.`,
  `The payload cap is ${MAX_HOOK_PAYLOAD_BYTES_TEXT}.`];
// A hand-typed limit in code: only lib/review-tokens.mjs holds the number; this file holds it in its golden text and fixtures.
// Built from the constant: the limit and the numbers next to it, each digit optionally followed by a separator.
const HAND_TYPED = new RegExp(`(?<![\\d,._])(${Array.from({ length: 19 }, (_, at) => String(REVIEW_MESSAGE_LIMIT - 9 + at).split('').join('[,_]?')).join('|')})(?![\\d,_])`);
const GOLDEN_LENGTH_RULE = 'up to 163,840 UTF-16 code units; a longer message is owed (over_limit)';

test('the message length limit is stated where the reader is described, and no text claims no length cut', async () => {
  assert.equal(REVIEW_LENGTH_RULE, GOLDEN_LENGTH_RULE);
  const head = 'verdict: BLOCK\n';
  const at = head + 'a'.repeat(REVIEW_MESSAGE_LIMIT - head.length);
  assert.equal(at.length, REVIEW_MESSAGE_LIMIT);
  assert.equal(readVerdict(at), 'BLOCK', 'a message of exactly the limit is read');
  assert.equal(readVerdict(`${at}a`), null);
  assert.equal(owedReason(`${at}a`)?.reason, 'over_limit', 'one code unit more is owed, a BLOCK line in it or not');
  const help = reviewHelp();
  for (const [name, text] of [['REVIEW_RECORD_RULE', REVIEW_RECORD_RULE], ['SECURITY_VERDICT_RULE', SECURITY_VERDICT_RULE],
    ['agents/code-reviewer.md', await read('agents', 'code-reviewer.md')], ['registry code-reviewer done_when', await reviewerDoneWhen()],
    ['policies/verification.md', await read('policies', 'verification.md')],
    ['policies/security-review-checklist.md', await read('policies', 'security-review-checklist.md')],
    ['docs/REFERENCE.md', await read('docs', 'REFERENCE.md')], ['review --help', help]]) {
    assert.ok(flat(text).includes(REVIEW_LENGTH_RULE), `${name} states the limit verbatim`);
  }
  for (const fixture of NO_CUT_FIXTURES) assert.match(fixture, NO_CUT, `the guard catches: ${fixture}`);
  for (const probe of ['The whole final message is read, whatever its size.', 'The gate reads the entire reviewer message with no cap.',
    'The gate reads a reviewer message of any size.']) assert.match(probe, NO_CUT, probe);
  for (const ok of [REVIEW_LENGTH_RULE, 'An unbounded set of encodings is refused.', 'An id of any length, 11+ digits.',
    'The file is hashed whatever its size.']) assert.doesNotMatch(ok, NO_CUT, ok);
  const offenders = [];
  for (const file of await shippedTexts()) {
    if (NO_CUT.test(flat(await read(file)))) offenders.push(file);
  }
  assert.deepEqual(offenders, [], 'no shipped text claims the message is read with no length cut');
});

// The length rule ends its clause: a colon after it joins it to the next rule (the record line), as if one explained the other.
const JOINED_LENGTH_RULE = new RegExp(`owed \\(over_limit\\)\\s*:`);

test('the length rule ends with a period in every copy, never a colon that joins it to the next rule', async () => {
  assert.match(`${REVIEW_LENGTH_RULE}: a plain record line`, JOINED_LENGTH_RULE, 'the guard catches the colon form');
  assert.doesNotMatch(`${REVIEW_LENGTH_RULE}. A plain record line`, JOINED_LENGTH_RULE);
  const offenders = [];
  for (const [name, text] of [['REVIEW_RECORD_RULE', REVIEW_RECORD_RULE], ['SECURITY_VERDICT_RULE', SECURITY_VERDICT_RULE],
    ['registry code-reviewer done_when', await reviewerDoneWhen()], ['review --help', reviewHelp()]]) {
    if (JOINED_LENGTH_RULE.test(flat(text))) offenders.push(name);
  }
  for (const file of await shippedTexts()) if (JOINED_LENGTH_RULE.test(flat(await read(file)))) offenders.push(file);
  assert.deepEqual(offenders, [], 'end the length rule with a period: "owed (over_limit). A plain record line"');
});

test('every figure with a length unit next to the message is the limit with its unit, and no code types the limit', async () => {
  for (const fixture of FIGURE_POSITIVE) assert.ok(wrongFigures(fixture).length > 0, `the figure rule catches: ${fixture}`);
  for (const fixture of FIGURE_UNIT_FIXTURES) assert.ok(wrongFigures(fixture).length > 0, `the figure rule catches: ${fixture}`);
  for (const ok of FIGURE_NEGATIVE) assert.deepEqual(wrongFigures(ok), [], ok);
  assert.deepEqual(wrongFigures(`The close says the message passed ${REVIEW_MESSAGE_LIMIT_TEXT}.`), []);
  const files = await shippedTexts();
  const offenders = [];
  for (const file of files) {
    for (const figure of wrongFigures(withoutFigureUnrelated(await read(file), file))) offenders.push(`${file}: ${figure}`);
  }
  assert.deepEqual(offenders, [], `quote REVIEW_MESSAGE_LIMIT_TEXT (${REVIEW_MESSAGE_LIMIT_TEXT}) instead`);
  const code = files.filter((file) => /\.(mjs|js|cjs|ts)$/.test(file));
  for (const name of await readdir(join(ROOT, 'tests'))) if (/\.(mjs|js)$/.test(name)) code.push(`tests/${name}`);
  if (existsSync(join(ROOT, 'tests', 'fixtures'))) await walk('tests/fixtures', code);
  const typed = [];
  for (const file of new Set(code)) {
    if (file === 'lib/review-tokens.mjs') continue;
    let text = await read(file);
    if (file === 'tests/review-reader-contract.test.mjs') {
      for (const allowed of [GOLDEN_LENGTH_RULE, ...FIGURE_POSITIVE, ...FIGURE_UNIT_FIXTURES]) text = text.split(allowed).join('');
    }
    const hit = text.match(HAND_TYPED);
    if (hit) typed.push(`${file}: ${hit[0]}`);
  }
  assert.deepEqual(typed, [], 'use REVIEW_MESSAGE_LIMIT (lib/review-tokens.mjs) instead of the typed number');
  assert.doesNotMatch('next: 2000000000', HAND_TYPED, 'a longer number is no hit');
  for (const near of [REVIEW_MESSAGE_LIMIT - 1, REVIEW_MESSAGE_LIMIT, REVIEW_MESSAGE_LIMIT + 1]) {
    assert.match(`size ${near}`, HAND_TYPED, `${near} is a hit`);
    assert.match(`size ${near.toLocaleString('en-US')}`, HAND_TYPED, `${near.toLocaleString('en-US')} is a hit`);
  }
});

/** The figures in `text` that are not MAX_HOOK_PAYLOAD_BYTES_TEXT, in sentences about the hook payload (PAYLOAD_TOPIC). */
function wrongPayloadFigures(text, units = PAYLOAD_UNITS, topic = PAYLOAD_TOPIC) {
  const out = [];
  for (const sentence of fileDots(text).split(/[.!?;]/)) {
    if (!topic.test(sentence)) continue;
    for (const match of sentence.matchAll(figureOf(units))) if (match[0] !== MAX_HOOK_PAYLOAD_BYTES_TEXT) out.push(match[0]);
  }
  return out;
}
const PAYLOAD_POSITIVE = ['A payload past 1 MiB is not read.', 'A hook payload is read up to 1 MB (lib/review-tokens.mjs); past it the gate stops.',
  'The payload cap (lib/review-tokens.mjs) is 1 MB.', 'a 2,000,000-byte payload', 'The hook input is read up to 2 MiB.',
  'Stdin is read up to 2 MiB, then the rest is skimmed.'];
// One sentence per topic word that it alone catches.
const PAYLOAD_TOPIC_FIXTURES = ['A payload passed 3 MB.', 'The cap is 3 MB.', 'Stdin is read up to 3 MB.', 'The input is read up to 3 MB.', 'The hook reads 3 MB.'];
// One sentence per unit that it alone catches.
const PAYLOAD_UNIT_FIXTURES = ['The payload passed 2,000,000 bytes.', 'The payload cap is 2 MiB.', 'The payload cap is 2 KiB.', 'The payload cap is 2 MB.', 'The payload cap is 2 KB.'];
const PAYLOAD_NEGATIVE = [`A payload past ${MAX_HOOK_PAYLOAD_BYTES_TEXT} is not parsed.`, 'The line is quoted at 80 characters.', owedText({ reason: 'over_limit' })];
/** docs/REFERENCE.md without its Verdict reader table; every other file as it is. */
const scanned = async (file) => (file === 'docs/REFERENCE.md' ? withoutVerdictTable(await read(file)) : read(file));

test('every figure with a size unit next to a payload or a cap is the hook payload cap with its unit', async () => {
  for (const fixture of [...PAYLOAD_POSITIVE, ...PAYLOAD_UNIT_FIXTURES, ...PAYLOAD_TOPIC_FIXTURES]) assert.ok(wrongPayloadFigures(fixture).length > 0, `the payload figure rule catches: ${fixture}`);
  for (const ok of PAYLOAD_NEGATIVE) assert.deepEqual(wrongPayloadFigures(ok), [], ok);
  const offenders = [];
  for (const file of await shippedTexts()) {
    for (const figure of wrongPayloadFigures(await scanned(file))) offenders.push(`${file}: ${figure}`);
  }
  for (const name of (await readdir(join(ROOT, 'tests'))).filter((entry) => entry.endsWith('.test.mjs'))) {
    if (COMMENT_ALLOWED.has(`tests/${name}`)) continue;
    for (const run of commentRuns(await read('tests', name))) for (const figure of wrongPayloadFigures(run)) offenders.push(`tests/${name}: ${figure}`);
  }
  assert.deepEqual(offenders, [], `quote MAX_HOOK_PAYLOAD_BYTES_TEXT (${MAX_HOOK_PAYLOAD_BYTES_TEXT}) instead`);
});

test('gate --help states the payload cap from MAX_HOOK_PAYLOAD_BYTES_TEXT, and the reference names the constant', async () => {
  const help = execFileSync(process.execPath, [join(ROOT, 'bin', 'gate.mjs'), '--help'], { cwd: ROOT, encoding: 'utf8' });
  // The whole cap sentence, built from the constant: no hand-typed number, and no other word may drift.
  const GOLDEN_CAP_SENTENCE = `A PreToolUse payload past ${MAX_HOOK_PAYLOAD_BYTES_TEXT} is denied (fail closed); a SubagentStop with an agent id past the limit is handled as an end whose message is past the limit (a reviewer's end is owed over_limit); any other payload past the limit is dropped.`;
  assert.ok(help.includes(GOLDEN_CAP_SENTENCE), 'gate --help states the cap sentence verbatim');
  assert.equal(help.split('over_limit').length - 1, 1, 'gate --help names over_limit once');
  assert.deepEqual(wrongPayloadFigures(help), [], 'gate --help states no other payload figure');
  assert.ok((await read('docs', 'REFERENCE.md')).includes('`MAX_HOOK_PAYLOAD_BYTES`'), 'docs/REFERENCE.md names the constant');
});

test('every guard alternative is pinned by a fixture only it catches', () => {
  SIGNAL_ALTERNATIVES.forEach((alternative, at) => {
    const rest = signalOf(SIGNAL_ALTERNATIVES.filter((_, i) => i !== at));
    assert.ok(STRUCTURAL_ONLY.some((s) => structural(s) && !structural(s, rest)), `no STRUCTURAL_ONLY sentence depends on ${alternative}`);
  });
  for (const phrase of ['characters of padding', 'padding (may|can|is|are|sits?|around|on|before|after|either)\\b', 'either side of the colon']) {
    assert.ok(PARAPHRASE_PHRASES.includes(phrase), `PARAPHRASE names ${phrase}`);
  }
  PARAPHRASE_PHRASES.forEach((phrase, at) => {
    const rest = new RegExp(PARAPHRASE_PHRASES.filter((_, i) => i !== at).join('|'), 'i');
    assert.ok(WRONG_RESTATEMENTS.some((w) => PARAPHRASE.test(w) && !rest.test(w)), `no WRONG_RESTATEMENTS sentence depends on ${phrase}`);
  });
  NO_CUT_ALTERNATIVES.forEach((alternative, at) => {
    const rest = noCutOf(NO_CUT_ALTERNATIVES.filter((_, i) => i !== at));
    assert.ok(NO_CUT_FIXTURES.some((f) => NO_CUT.test(f) && !rest.test(f)), `no NO_CUT_FIXTURES sentence depends on ${alternative}`);
  });
  FIGURE_UNITS.forEach((unit, at) => {
    const rest = FIGURE_UNITS.filter((_, i) => i !== at);
    assert.ok(FIGURE_UNIT_FIXTURES.some((f) => wrongFigures(f).length > 0 && wrongFigures(f, rest).length === 0), `no FIGURE_UNIT_FIXTURES sentence depends on ${unit}`);
  });
  assert.equal(PAYLOAD_UNIT_FIXTURES.length, PAYLOAD_UNITS.length, 'one PAYLOAD_UNIT_FIXTURES sentence per unit');
  for (const f of PAYLOAD_UNIT_FIXTURES) assert.ok(wrongPayloadFigures(f).length > 0, `the payload figure rule catches: ${f}`);
  PAYLOAD_UNITS.forEach((unit, at) => {
    const rest = PAYLOAD_UNITS.filter((_, i) => i !== at);
    assert.ok(PAYLOAD_UNIT_FIXTURES.some((f) => wrongPayloadFigures(f).length > 0 && wrongPayloadFigures(f, rest).length === 0), `no PAYLOAD_UNIT_FIXTURES sentence depends on ${unit}`);
  });
  assert.equal(PAYLOAD_TOPIC_FIXTURES.length, PAYLOAD_TOPIC_WORDS.length, 'one PAYLOAD_TOPIC_FIXTURES sentence per topic word');
  PAYLOAD_TOPIC_WORDS.forEach((word, at) => {
    const rest = payloadTopicOf(PAYLOAD_TOPIC_WORDS.filter((_, i) => i !== at));
    assert.ok(PAYLOAD_TOPIC_FIXTURES.some((f) => wrongPayloadFigures(f).length > 0 && wrongPayloadFigures(f, PAYLOAD_UNITS, rest).length === 0), `no PAYLOAD_TOPIC_FIXTURES sentence depends on ${word}`);
  });
});

// A test comment points to REVIEW_LIFT_RULE and REVIEW_BLOCK_FORM_RULE; it never restates them. Comment lines only (runs of
// consecutive `//`, `/*` and `*` lines, joined): test code and its strings may name the words.
const COMMENT_PHRASES = new RegExp(`${PARAPHRASE.source}|lifts only when|lifts when a change`, 'i');
const COMMENT_ALLOWED = new Set(['tests/review-reader-contract.test.mjs']); // this file names the phrases it guards
const COMMENT_LINE = /^\s*(\/\/|\/\*|\*)/;

function commentRuns(text) {
  const runs = [];
  let run = [];
  for (const line of [...text.split('\n'), '']) {
    if (COMMENT_LINE.test(line)) run.push(line.trim().replace(/^(\/\/|\/\*\*?|\*\/?)\s?/, ''));
    else if (run.length) {
      runs.push(flat(run.join(' ')));
      run = [];
    }
  }
  return runs;
}

test('no test comment restates the lift rule or the BLOCK-form rule', async () => {
  const files = (await readdir(join(ROOT, 'tests'))).filter((name) => name.endsWith('.test.mjs')).map((name) => `tests/${name}`);
  if (existsSync(join(ROOT, 'tests', 'models'))) await walk('tests/models', files);
  assert.ok(files.length > 50, `the comment scan found ${files.length} files`);
  const offenders = [];
  for (const file of new Set(files)) {
    if (COMMENT_ALLOWED.has(file)) continue;
    for (const run of commentRuns(await read(file))) {
      const hit = restates(withoutOwnedRules(withoutUnrelated(run, file)), COMMENT_PHRASES);
      if (hit) offenders.push(`${file}: ${hit}`);
    }
  }
  assert.deepEqual(offenders, [], 'point to REVIEW_LIFT_RULE or REVIEW_BLOCK_FORM_RULE (lib/review-tokens.mjs) instead');
});

test('every UNRELATED entry still names text in its file', async () => {
  const shipped = await shippedTexts();
  for (const [where, phrase] of [...UNRELATED, ...FIGURE_UNRELATED]) {
    const pattern = new RegExp(phraseSource(phrase));
    const files = where === '*' ? shipped : [where];
    let found = false;
    for (const file of files) {
      const text = await read(file);
      if (pattern.test(text) || commentRuns(text).some((run) => pattern.test(run))) found = true;
    }
    assert.ok(found, `${where}: ${phrase}`);
  }
});

test('pinned reads of the plain verdict-BLOCK line', () => {
  const read = (text) => readVerdict(text) ?? owedReason(text)?.reason ?? null;
  for (const [text, want] of [
    ['verdict: BLOCK approve verdict: BLOCK', 'BLOCK'],
    ['verdict: BLOCK approve verdict: BLOCK approve', 'ambiguous'],
    ['verdict: APPROVE or BLOCK', 'ambiguous'],
    ['verdict: BLOCK APPROVE2', 'BLOCK'],
    ['verdict: BLOCK approved', 'BLOCK'],
    ['verdict: BLOCK ApPrOvE', 'ambiguous'],
    ['verdict: Block', 'BLOCK'],
    ['verdict: bLoCk', 'BLOCK'],
    ['verdict: block2', 'BLOCK'],
    ['verdict: maybe BLOCK or APPROVE', 'ambiguous'],
    ['verdict: x BLOCK, APPROVE', 'ambiguous'],
    ['verdict: BLOCK, APPROVE', 'ambiguous'],
    ['verdict: x BLOCK', 'last_line'],
  ]) assert.equal(read(text), want, text);
});

// Each clause of REVIEW_BLOCK_FORM_RULE, in order, with the reads that pin it to the reader: a clause that drifts from the
// code fails here. 'last_line' is what a one-line message the reader does not read as BLOCK or ambiguous owes.
const S = (n) => ' '.repeat(n);
const BLOCK_FORM_CLAUSES = [
  ['the key verdict, in any letter case with no ASCII letter or digit before it, ', [
    ['verdict: BLOCK', 'BLOCK'], ['VERDICT: BLOCK', 'BLOCK'], ['Verdict: bLoCk', 'BLOCK'], ['**verdict**: BLOCK', 'BLOCK'],
    ['_verdict: BLOCK', 'BLOCK'], ['a verdict: BLOCK', 'BLOCK'], ['xverdict: BLOCK', 'last_line'], ['1verdict: BLOCK', 'last_line'],
    ['verdict: x 1verdict: BLOCK', 'last_line'], ['verdict: x xverdict: BLOCK', 'last_line'], ['verdict: x _verdict: BLOCK', 'BLOCK'],
    ['verdict: BLOCK approve 1verdict: BLOCK', 'ambiguous'], ['verdict: BLOCK approve xverdict: BLOCK', 'ambiguous'],
  ]],
  ['at most six spaces, tabs, quotes or markup characters (asterisk, underscore, backtick) between the key and an ASCII colon, ', [
    [`verdict${S(6)}: BLOCK`, 'BLOCK'], [`verdict${S(7)}: BLOCK`, 'last_line'], ['verdict\t: BLOCK', 'BLOCK'],
    ['verdict"\'`*_ : BLOCK', 'BLOCK'], ['verdict"\'`*_  : BLOCK', 'last_line'], ['verdict(: BLOCK', 'last_line'],
    ['verdict\uFF1A BLOCK', 'last_line'], [`verdict: x verdict${S(7)}: BLOCK`, 'last_line'], [`verdict: x verdict${S(6)}: BLOCK`, 'BLOCK'],
  ]],
  ['then at most six characters between the colon and BLOCK, each one of those or an opening parenthesis or bracket, ', [
    [`verdict:${S(6)}BLOCK`, 'BLOCK'], [`verdict:${S(7)}BLOCK`, 'last_line'], ['verdict:\tBLOCK', 'BLOCK'], ['verdict: (BLOCK', 'BLOCK'],
    ['verdict: [BLOCK', 'BLOCK'], ['verdict: ([BLOCK', 'BLOCK'], [`verdict:${S(5)}(BLOCK`, 'BLOCK'], [`verdict:${S(6)}(BLOCK`, 'last_line'],
    ['verdict:((((((BLOCK', 'BLOCK'], ['verdict:(((((((BLOCK', 'last_line'], ['verdict: {BLOCK', 'last_line'], ['verdict: <BLOCK', 'last_line'],
    [`verdict: x verdict:${S(7)}BLOCK`, 'last_line'], [`verdict: x verdict:${S(6)}BLOCK`, 'BLOCK'],
  ]],
  ['then BLOCK in any letter case with no ASCII letter after it (a digit may follow) ', [
    ['verdict: BLOCKED', 'last_line'], ['verdict: BLOCKS', 'last_line'], ['verdict: BLOCK2', 'BLOCK'], ['verdict: BLOCK_', 'BLOCK'],
    ['verdict: BLOCK.', 'BLOCK'], ['verdict: BLOCK\u00e9', 'BLOCK'], ['verdict: Block', 'BLOCK'], ['verdict: block', 'BLOCK'],
    ['verdict: bLoCk', 'BLOCK'], ['verdict: xBLOCK', 'last_line'], ['verdict: 2BLOCK', 'last_line'],
    ['verdict: x verdict: BLOCKED', 'last_line'], ['verdict: x verdict: BLOCK2', 'BLOCK'], ['verdict: x verdict: 1BLOCK', 'last_line'],
  ]],
  ['(one such form with no APPROVE after it is enough; ', [
    ['verdict: BLOCK approve verdict: BLOCK', 'BLOCK'], ['verdict: BLOCK approve verdict: BLOCK approve', 'ambiguous'],
    ['verdict: BLOCK\napprove', 'BLOCK'], ['verdict: BLOCK APPROVE2', 'BLOCK'], ['verdict: BLOCK 2APPROVE', 'BLOCK'],
    ['verdict: BLOCK approved', 'BLOCK'], ['verdict: BLOCK APPROVEs', 'BLOCK'], ['verdict: BLOCK aPpRoVe', 'ambiguous'],
    ['verdict: BLOCK APPROVE.', 'ambiguous'], ['verdict: BLOCK _approve', 'ambiguous'], ['verdict: BLOCK APPROVE\u00e9', 'ambiguous'],
    ['verdict: BLOCK APPROVE2 approve', 'ambiguous'], ['verdict: BLOCK approve verdict: BLOCKED', 'ambiguous'],
    ['verdict: BLOCK approve verdict: xBLOCK', 'ambiguous'],
  ]],
  ['when the text after the key and its colon (the bounded filler and colon above) names both a BLOCK word (no ASCII letter or digit before it, no ASCII letter after it) and APPROVE and no such form lacks an APPROVE after it, the line reads ambiguous, owed)', [
    ['verdict: APPROVE or BLOCK', 'ambiguous'], ['verdict: APPROVE BLOCK', 'ambiguous'], ['verdict: APPROVE _BLOCK', 'ambiguous'],
    ['verdict: APPROVE block2', 'ambiguous'], ['verdict: APPROVE \u00e9BLOCK', 'ambiguous'], ['verdict: APPROVE xBLOCK', 'last_line'],
    ['verdict: APPROVE 1BLOCK', 'last_line'], ['verdict: APPROVE BLOCKED', 'last_line'], ['verdict: APPROVE only', 'last_line'],
    ['BLOCK first, verdict: APPROVE', 'last_line'], ['1verdict: APPROVE BLOCK', 'last_line'], ['xverdict: APPROVE BLOCK', 'last_line'],
    ['verdict APPROVE BLOCK', 'last_line'], [`verdict${S(7)}: APPROVE BLOCK`, 'last_line'],
    [`verdict${S(6)}: APPROVE BLOCK`, 'ambiguous'], ['verdict approve block', 'last_line'],
  ]],
];
const readLine = (text) => readVerdict(text) ?? owedReason(text)?.reason ?? null;

test('REVIEW_BLOCK_FORM_RULE is its clauses, each pinned to the reader', () => {
  assert.equal(BLOCK_FORM_CLAUSES.map(([clause]) => clause).join(''), REVIEW_BLOCK_FORM_RULE);
  for (const [clause, probes] of BLOCK_FORM_CLAUSES) {
    for (const [text, want] of probes) assert.equal(readLine(text), want, `${clause.trim()} | ${JSON.stringify(text)}`);
  }
});

test('the plain record form is stated as the reader reads it', async () => {
  // The line grammar's home is the reference; the stored brief teaches the json block and says when it is owed.
  assert.ok(flat(await read('docs', 'REFERENCE.md')).includes(`A plain record line (${REVIEW_PLAIN_RECORD_RULE})`));
  assert.ok(REVIEW_RECORD_RULE.includes(VERDICT_BLOCK_BRIEF));
  assert.ok(REVIEW_RECORD_RULE.includes('A block that does not count leaves your outcome owed and the close held.'));
  assert.doesNotMatch(REVIEW_RECORD_RULE, /names no block/);
  // The plain record rule is pinned clause by clause by the reads below: six characters on either side of the colon at most.
  assert.ok(REVIEW_PLAIN_RECORD_RULE.includes('at most six spaces, tabs, quotes or markup characters, an ASCII colon, at most six characters, each one of those or an opening parenthesis or bracket'));
  for (const text of ['rank: nit', 'RANK: Nit', '_rank: nit', 'Rank : MAJOR', 'rank:nit', 'rank\t: nit', 'rank: (nit', 'rank: [(nit',
    'severity:\t[HIGH', 'severity: LOW9', 'rank: nit2', `rank${S(6)}: nit`, '1 rank: nit', '_severity: low',
    ...['blocker', 'major', 'minor', 'nit', 'high', 'medium', 'low'].map((word) => `rank: ${word}`)]) {
    assert.equal(readLine(text), 'BLOCK', JSON.stringify(text));
  }
  for (const text of ['xrank: nit', '1rank: nit', 'xseverity: low', '1severity: low', '9rank: major', 'rank: nits', `rank${S(7)}: nit`, `rank:${S(7)}nit`, `rank:${S(6)}(nit`, 'rank: ((((((nit', 'rank(: nit']) {
    assert.equal(readLine(text), 'last_line', JSON.stringify(text));
  }
});

// Each clause of REVIEW_LAST_LINE_RULE with the reads that pin it to the reader (`exactApprove`, `insideFence`).
test('REVIEW_LAST_LINE_RULE states the last line as the reader reads it', () => {
  for (const clause of ['exactly `verdict: APPROVE` or `verdict: BLOCK`', 'at the start of the line (three spaces of indent at most)', 'outside any code fence',
    'with nothing after the token but markup or a trailing `.` or `!`', 'APPROVE only with zero records']) assert.ok(REVIEW_LAST_LINE_RULE.includes(clause), clause);
  for (const [text, want] of [
    ['verdict: APPROVE', 'APPROVE'], ['verdict: BLOCK', 'BLOCK'], [`${S(3)}verdict: APPROVE`, 'APPROVE'], [`${S(4)}verdict: APPROVE`, 'last_line'],
    ['**verdict: APPROVE**', 'APPROVE'], ['`verdict: APPROVE`', 'APPROVE'], ['verdict: APPROVE.', 'APPROVE'], ['verdict: APPROVE!', 'APPROVE'],
    ['verdict: APPROVE, done', 'last_line'], ['x verdict: APPROVE', 'last_line'], ['```\nverdict: APPROVE', 'open_fence'],
    ['rank: nit\nverdict: APPROVE', 'BLOCK'],
  ]) assert.equal(readLine(text), want, JSON.stringify(text));
});

test('the Verdict reader table and the Review bullet state the reader as it reads', async () => {
  const text = await read('docs', 'REFERENCE.md');
  const lines = text.split('\n');
  const head = lines.findIndex((line) => TABLE_HEAD.test(line));
  let end = head + 1;
  while (end < lines.length && /^\s*\|/.test(lines[end])) end += 1;
  const table = lines.slice(head, end).join('\n');
  // The ambiguous row names both orders of the two words, and each example it gives reads as the row says.
  const ambiguousRow = lines.slice(head, end).find((line) => line.includes('owed, `ambiguous`'));
  assert.ok(ambiguousRow, 'the table has the ambiguous row');
  assert.ok(!ambiguousRow.includes('(the key, a colon, then APPROVE before a BLOCK word)'), 'the ambiguous row names no single order');
  assert.ok(ambiguousRow.includes('in either order of the two words'), 'the ambiguous row names either order');
  const examples = [...ambiguousRow.matchAll(/`(verdict: [^`]+)`/g)].map((match) => match[1]);
  assert.equal(examples.length, 3, 'the ambiguous row gives three examples');
  for (const example of examples) assert.equal(readLine(example), 'ambiguous', JSON.stringify(example));
  for (const phrase of ['with no ASCII letter after it (a digit may follow)', 'BLOCKED is not read, BLOCK2 is',
    'no ASCII letter or digit before it, no ASCII letter after it', 'text after the key and its colon']) assert.ok(table.includes(phrase), `the table says: ${phrase}`);
  assert.ok(!flat(withoutVerdictTable(text)).includes('tokens APPROVE and BLOCK in capitals'), 'the Review bullet names no capitals-only tokens');
  assert.ok(flat(withoutVerdictTable(text)).includes('trailing white space and any trailing run of `.` and `!`, with white space around it, dropped'),
    'the APPROVE paragraph says trailing white space and white space around the trailing run are dropped');
  for (const [line, want] of [['verdict: APPROVE   ', 'APPROVE'], ['verdict: APPROVE\t', 'APPROVE'], ['verdict: APPROVE !', 'APPROVE'],
    ['verdict: APPROVE!!', 'APPROVE'], ['verdict: APPROVE.', 'APPROVE'], ['verdict: APPROVE. !', 'last_line'],
    ['verdict: APPROVE ! ', 'APPROVE'], ['verdict: APPROVE.\t', 'APPROVE']]) {
    assert.equal(readLine(line), want, JSON.stringify(line));
  }
});

test('the owed close text says the gate could not settle the line, not that it named no block', async () => {
  // Round 46: the owed close text is the review hold's table (lib/review-state.mjs).
  const source = await read('lib', 'review-state.mjs');
  assert.doesNotMatch(source, /named no block/);
  assert.match(source, /names BLOCK and APPROVE in a way the gate cannot settle\./);
  assert.match(source, /gave no block or finding the gate could count/);
  assert.doesNotMatch(await read('lib', 'flow-gate.mjs'), /named no block/);
});
