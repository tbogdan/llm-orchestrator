// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// Topic keys and per-topic signals: pure functions over hashed stems and hashed paths, no I/O.
// Whether a user prompt reopens a topic is never decided here from words: the session model classifies it
// (`signal --prompt-kind`, tests/signals-gate.test.mjs) and `recordRound(..., 'complaint')` records that.
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

import { recordRound, sameTopic, signalsFor, topicKey } from '../lib/signals.mjs';

const REGISTRY = JSON.parse(await readFile(fileURLToPath(new URL('../registries/signals.json', import.meta.url)), 'utf8'));
const CFG = { file_overlap: 0.3, stem_overlap: 0.4, window_days: 14 };
const NOW = Date.parse('2026-12-03T10:00:00Z');
const DAY = 24 * 3600 * 1000;
const FIX = 'the checkout total rounds wrong when a coupon is applied to the cart';
const iso = (ms) => new Date(ms).toISOString();

test('topic keys never contain readable words', () => {
  const key = topicKey({ requestText: FIX, files: ['src/cart.mjs', 'src/coupon.mjs'] });
  assert.ok(key.stems.length > 0, 'the request has stems');
  assert.ok(key.files.length === 2, 'both files are kept');
  for (const stem of [...key.stems, ...key.files]) assert.match(stem, /^[0-9a-f]{12}$/);
  const text = JSON.stringify(key);
  for (const word of ['checkout', 'coupon', 'cart', 'rounds', 'src/']) assert.ok(!text.includes(word), `${word} must not appear`);
});

test('words on the registry stoplist and words under four letters make no stems', () => {
  assert.ok(REGISTRY.stoplist.length > 0);
  const stop = REGISTRY.stoplist.find((word) => word.length >= 4);
  assert.ok(stop, 'the stoplist holds at least one word of four letters or more');
  const stems = topicKey({ requestText: `${stop} abc do it`, files: [] }).stems;
  assert.deepEqual(stems, [], 'only a stoplist word and short words');
});

test('stems ignore case and repeated words', () => {
  const lower = topicKey({ requestText: 'Checkout totals rounding', files: [] });
  const upper = topicKey({ requestText: 'CHECKOUT totals TOTALS rounding', files: [] });
  assert.deepEqual([...upper.stems].sort(), [...lower.stems].sort());
});

test('two requests on the same files are the same topic', () => {
  const a = topicKey({ requestText: FIX, files: ['src/cart.mjs', 'src/coupon.mjs'] });
  const b = topicKey({ requestText: 'something else entirely about invoices', files: ['src/cart.mjs', 'src/coupon.mjs'] });
  assert.equal(sameTopic(a, b, CFG), true);
});

test('requests that share neither files nor enough stems are different topics', () => {
  const a = topicKey({ requestText: FIX, files: ['src/cart.mjs'] });
  const b = topicKey({ requestText: 'the invoice pdf footer overlaps the logo on landscape pages', files: ['src/invoice.mjs'] });
  assert.equal(sameTopic(a, b, CFG), false);
});

test('two requests worded alike are the same topic without any file', () => {
  const a = topicKey({ requestText: 'checkout total rounds wrong with a coupon in the cart', files: [] });
  const b = topicKey({ requestText: 'still the checkout total rounds wrong with a coupon in the cart', files: [] });
  assert.equal(sameTopic(a, b, CFG), true);
});

test('rounds count across runs within 14 days and not beyond', () => {
  const topic = topicKey({ requestText: FIX, files: ['src/cart.mjs'] });
  const rows = [
    { topic, rounds: 2, closed_at: iso(NOW - 3 * DAY) },
    { topic, rounds: 5, closed_at: iso(NOW - 15 * DAY) },
    { topic: topicKey({ requestText: 'unrelated invoice footer', files: ['src/invoice.mjs'] }), rounds: 7, closed_at: iso(NOW - DAY) },
  ];
  let state = {};
  state = recordRound(state, topic, 'implementation');
  const got = signalsFor(state, rows, topic, CFG, NOW);
  assert.equal(got.rounds, 3, 'one round in this session plus the two recent ones on the topic');
});

test('review followed by implementation on the topic is review_failed', () => {
  const topic = topicKey({ requestText: FIX, files: ['src/cart.mjs'] });
  let state = recordRound({}, topic, 'implementation');
  state = recordRound(state, topic, 'review');
  assert.equal(signalsFor(state, [], topic, CFG, NOW).review_failed, false, 'a review alone fails nothing');
  state = recordRound(state, topic, 'implementation');
  assert.equal(signalsFor(state, [], topic, CFG, NOW).review_failed, true);
});

test('implementation shards before any review are not review_failed', () => {
  const topic = topicKey({ requestText: FIX, files: ['src/cart.mjs'] });
  let state = {};
  for (let i = 0; i < 3; i += 1) state = recordRound(state, topic, 'implementation');
  const got = signalsFor(state, [], topic, CFG, NOW);
  assert.equal(got.review_failed, false);
  assert.equal(got.rounds, 3);
});

test('a topic is reopened only by a recorded complaint, which the model classification records', () => {
  const topic = topicKey({ requestText: FIX, files: ['src/cart.mjs'] });
  let state = recordRound({}, topic, 'implementation');
  assert.equal(signalsFor(state, [], topic, CFG, NOW).reopened, false, 'a fix round alone does not reopen');
  state = recordRound(state, topic, 'complaint');
  assert.equal(signalsFor(state, [], topic, CFG, NOW).reopened, true);
});

test('a complaint on another topic does not reopen this one', () => {
  const topic = topicKey({ requestText: FIX, files: ['src/cart.mjs'] });
  const other = topicKey({ requestText: 'invoice footer overlaps the logo', files: ['src/invoice.mjs'] });
  let state = recordRound({}, topic, 'implementation');
  state = recordRound(state, other, 'implementation');
  state = recordRound(state, other, 'complaint');
  assert.equal(signalsFor(state, [], topic, CFG, NOW).reopened, false);
});

test('a ledger row with a complaint inside the window reopens the topic, one outside it does not', () => {
  const topic = topicKey({ requestText: FIX, files: ['src/cart.mjs'] });
  assert.equal(signalsFor({}, [{ topic, rounds: 1, complaints: 1, closed_at: iso(NOW - DAY) }], topic, CFG, NOW).reopened, true);
  assert.equal(signalsFor({}, [{ topic, rounds: 1, complaints: 1, closed_at: iso(NOW - 20 * DAY) }], topic, CFG, NOW).reopened, false);
});

test('rows written before the signals existed keep working', () => {
  const topic = topicKey({ requestText: FIX, files: ['src/cart.mjs'] });
  const old = { session: 's', task_type: 'BUG_FIX', closed_at: iso(NOW - DAY) };
  assert.deepEqual(signalsFor({}, [old], topic, CFG, NOW), { rounds: 0, reopened: false, review_failed: false });
});

test('the numbers for the level leave out settled rows, and are there only for a run that may continue approved work', () => {
  const topic = topicKey({ requestText: FIX, files: ['src/cart.mjs'] });
  const row = (more) => ({ topic, rounds: 2, complaints: 0, closed_at: iso(NOW - DAY), ...more });
  const seen = (rows, state = {}, options = { continuation: true }) => signalsFor(state, rows, topic, CFG, NOW, options);
  const none = { rounds: 0, reopened: false, review_failed: false };
  assert.deepEqual(seen([row({ settled: true, complaints: 1 })]), { rounds: 2, reopened: true, review_failed: false, level: none });
  assert.deepEqual(seen([row({ settled: true }), row()]).level, { ...none, rounds: 2 }, 'a row of an older version counts in full');
  assert.deepEqual(seen([row({ settled: 'yes' })]).level, { ...none, rounds: 2 }, 'only the value the gate writes');
  assert.equal('level' in seen([row({ settled: true }), row({ complaints: 1 })]), false, 'a complaint no clean close settled');
  assert.equal('level' in seen([row({ settled: true })], { unplaced_complaint_at: NOW }), false, 'the user reopened work of another session');
  assert.equal('level' in seen([row({ settled: true })], {}, {}), false, 'a run of another type');
});

test('recordRound and signalsFor are pure: the input state is not changed', () => {
  const topic = topicKey({ requestText: FIX, files: ['src/cart.mjs'] });
  const before = {};
  const after = recordRound(before, topic, 'implementation');
  assert.deepEqual(before, {});
  assert.notEqual(after, before);
});

test('the registry keeps English phrases only as a safety net: multi-word, no bare common words', () => {
  // The two Romanian phrases of the earlier list are gone (the language-neutral rule): five English phrases remain.
  assert.ok(Array.isArray(REGISTRY.complaint_patterns) && REGISTRY.complaint_patterns.length >= 5);
  for (const phrase of REGISTRY.complaint_patterns) {
    if (phrase !== 'wtf') assert.ok(phrase.trim().split(/\s+/).length >= 2, `"${phrase}" is a single word`);
  }
  for (const word of ['still broken', 'still not', 'not fixed', 'again broken', 'wtf']) assert.ok(REGISTRY.complaint_patterns.includes(word), word);
  // Sample input; the orchestrator has no lexicon: no phrase of another language is a pattern.
  for (const word of ['tot nu', 'nu merge']) assert.ok(!REGISTRY.complaint_patterns.includes(word), word);
  for (const bare of ['iar', 'still', 'again', 'da', 'ok']) assert.ok(!REGISTRY.complaint_patterns.includes(bare), `bare "${bare}" must not be a pattern`);
});

test('the registry carries the thresholds the functions read', () => {
  assert.equal(REGISTRY.file_overlap, 0.3);
  assert.equal(REGISTRY.stem_overlap, 0.4);
  assert.equal(REGISTRY.window_days, 14);
  assert.equal(REGISTRY.confirmation_max_words, 4);
  // S2: a confirmation is the model's kind (`signal --prompt-kind confirm`), never a word list of the registry.
  assert.equal(REGISTRY.confirmation_words, undefined);
});
