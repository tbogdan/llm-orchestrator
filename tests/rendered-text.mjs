// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// The rendered-text guard, frozen at round 46. It flags only the shape defects its fixtures in
// tests/review-rendered-text.test.mjs pin: two parenthesis groups back to back, a rule (or a rule's name), a command or a
// clause of four or more words said twice in one sentence, a count that disagrees with its noun (or a singular imperative or
// plural noun that disagrees with a count on its line), the "(s)" hedge, and a message or list line that does not end its
// sentence. Code spans and verbatim rules are masked first. It is a backstop, not the spec: the wording of the review hold is
// the table in lib/review-state.mjs, frozen by tests/fixtures/review-hold.golden.txt (exact match). Add no check here: change
// the table and regenerate the golden file.
import { REVIEW_RULES } from '../lib/review-tokens.mjs';
import { REVIEW_RECORD_RULE, SECURITY_VERDICT_RULE } from '../lib/security-review.mjs';

/** The rules and rule names a sentence says at most once. */
export const ONCE_RULES = { ...REVIEW_RULES, REVIEW_RECORD_RULE, SECURITY_VERDICT_RULE };
export const ONCE_NAMES = ['security verdict rule', 'review record rule', 'review lift rule'];
/** The counted nouns, longest first so "2 finding records" is read whole; "2 more findings" counts its noun too. */
const COUNTED = /\b(\d+|one) (?:more )?(finding records?|findings?|records?)\b/g;

const maskCode = (text) => text.replace(/`[^`]*`/g, '`c`');
/** A singular imperative on a finding: wrong on a line that counts 0 or 2 of them. */
const SINGULAR_ORDER = /\b(?:[Ff]ix|[Rr]eport|[Dd]rop|[Rr]epair)\s+(?:the|a|an|that|this)\s+(?:finding|defect|record)\b/;
/** A plural that names the findings (or "all of them"): wrong on a line that counts one. */
const PLURAL_NAMED = /\b(?:(?:the|that|these|those|all|its|their|BLOCK's) findings|(?:all|both|each) of them)\b/;
/**
 * The words of a sentence, lower case, its punctuation left out. A code span and any other token that is no word (a path, a
 * file:line, quoted data) is `@`, which no repeated clause holds: a clause is said in words.
 */
const words = (sentence) => maskCode(sentence).split(/\s+/).map((token) => token.replace(/^[("']+|[)"',.;:!?]+$/g, ''))
  .filter(Boolean).map((token) => (/^[a-z0-9][a-z0-9'-]*$/i.test(token) ? token.toLowerCase() : '@'));

/** A rule quoted verbatim is the constant's own text (the reader contract guards it): masked like a code span. */
const maskRules = (text) => Object.values(ONCE_RULES).sort((a, b) => b.length - a.length).reduce((out, rule) => out.split(rule).join('RULE'), text);
/** The sentences of a text: each line, then each sentence end followed by a capital, a list dash or a code span. */
const sentences = (text) => text.split('\n').flatMap((line) => line.split(/(?<=[.!?])\s+(?=[A-Z`-])/)).filter((s) => s.trim());
const count = (text, part) => text.split(part).length - 1;

/** Every defect in `text`, each a short reason; `whole`: the text is a message that must end its sentence. */
export function textDamage(text, { whole = true } = {}) {
  const found = [];
  const masked = maskCode(maskRules(text));
  for (const match of masked.matchAll(/\)\s*\(/g)) found.push(`two parentheses back to back: ...${masked.slice(Math.max(0, match.index - 30), match.index + 30)}...`);
  for (const sentence of sentences(text)) {
    for (const [name, rule] of Object.entries(ONCE_RULES)) if (count(sentence, rule) > 1) found.push(`${name} quoted twice in one sentence`);
    for (const name of ONCE_NAMES) if (count(sentence, name) > 1) found.push(`"${name}" named twice in one sentence`);
  }
  for (const sentence of sentences(maskRules(text))) {
    const spans = (sentence.match(/`[^`]*`/g) ?? []).filter((span) => /\s/.test(span));
    for (const span of new Set(spans)) if (spans.filter((other) => other === span).length > 1) found.push(`the command ${span} quoted twice in one sentence`);
    const said = words(sentence);
    const first = new Map();
    for (let at = 0; at + 4 <= said.length; at += 1) {
      const gram = said.slice(at, at + 4);
      if (gram.includes('@')) continue;
      const key = gram.join(' ');
      if (!first.has(key)) first.set(key, at);
      else if (at - first.get(key) >= 4) {
        found.push(`a clause of 4 or more words said twice in one sentence: "${key}"`);
        first.set(key, Infinity);
      }
    }
  }
  for (const line of maskCode(maskRules(text)).split('\n')) {
    if ([...line.matchAll(COUNTED)].some(([, n, noun]) => (n === '1' || n === 'one') && !noun.endsWith('s')) && PLURAL_NAMED.test(line)) {
      found.push(`a plural noun next to a count of one: ${line.slice(0, 80)}`);
    }
    if ([...line.matchAll(COUNTED)].some(([, n]) => !(n === '1' || n === 'one')) && SINGULAR_ORDER.test(line)) {
      found.push(`a singular imperative next to a counted plural: ${line.slice(0, 80)}`);
    }
  }
  for (const [phrase, n, noun] of masked.matchAll(COUNTED)) {
    const plural = noun.endsWith('s');
    if ((n === '1' || n === 'one') === plural) found.push(`the count disagrees with its noun: ${phrase}`);
  }
  for (const match of masked.matchAll(/[a-z]\(s\)/g)) found.push(`the plural hedge "(s)": ...${masked.slice(Math.max(0, match.index - 20), match.index + 5)}...`);
  const lines = text.split('\n').map((line) => line.trimEnd()).filter(Boolean);
  for (const line of lines) if (line.startsWith('- ') && !/[.!?]$/.test(line)) found.push(`a list line does not end its sentence: ...${line.slice(-40)}`);
  if (whole && lines.length > 0 && !/[.!?]$/.test(lines.at(-1))) found.push(`the message does not end its sentence: ...${lines.at(-1).slice(-40)}`);
  return found;
}
