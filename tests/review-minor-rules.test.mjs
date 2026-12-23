// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// The delta check: its limits come from the registry, its rule is stated once in the policy, and its rank is kept on the verdict.
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

import { validate } from './schema-validator.mjs';
import { settleVerdicts } from '../lib/decisions.mjs';
import { reviewerEntry } from '../lib/security-review.mjs';
import { DELTA_LIMIT, MINOR_LIFT_RULE } from '../lib/review-state.mjs';
import { severer, worstOf } from '../lib/review-tokens.mjs';

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');
const LEDGER_SCHEMA = JSON.parse(await read('schemas/flow-ledger.schema.json'));

test('the delta limits are the ones of registries/learning.json', async () => {
  const { review_streak: streak } = JSON.parse(await read('registries/learning.json'));
  assert.deepEqual({ ...DELTA_LIMIT }, streak.delta_limit);
  assert.ok(MINOR_LIFT_RULE.includes(`${streak.delta_limit.files} files`) && MINOR_LIFT_RULE.includes(`${streak.delta_limit.lines} changed lines`));
});

test('policies/verification.md holds the delta rule whole, once', async () => {
  assert.equal((await read('policies/verification.md')).split(MINOR_LIFT_RULE).length, 2);
});

test('the more severe rank wins, whichever comes first', () => {
  assert.equal(severer('minor', 'major'), 'major');
  assert.equal(severer('major', 'nit'), 'major');
  assert.equal(severer(worstOf([]) ?? 'nit', 'blocker'), 'blocker');
});

test('a reviewer\'s end taken together with the command BLOCK of the same review keeps the more severe rank, as one entry', () => {
  const end = (message) => ({ ...reviewerEntry(message, { agent: 'rev', mark: 'rev40', since: 20 }), at: 40 });
  const command = (worst) => ({ kind: 'verdict', verdict: 'BLOCK', findings: 1, worst, at: 30 });
  const nit = 'rank: nit\nfile:line: src/a.js:9: the name is odd\n\nverdict: BLOCK';
  for (const [worst, want] of [['blocker', 'blocker'], ['minor', 'minor']]) {
    const settled = settleVerdicts([{ kind: 'dispatch', phase: 'review', role: 'code-reviewer', at: 20 }, command(worst), end(nit)]);
    assert.equal(worstOf(settled.at(-1)), want);
    assert.equal(settled.some((entry) => entry.kind === 'worst'), false);
  }
});

test('the ledger schema takes the token figures of a model as the usage reader writes them', () => {
  const tokens = { input: 1, output: 2, cache_read: 3, cache_write: 4, cache_write_5m: 4, cache_write_1h: 0, usd_list_price: 0.1, requests: 2, single_tool_requests: 1, first_request_context: 9 };
  const schema = LEDGER_SCHEMA.$defs.modelTokens;
  assert.equal(LEDGER_SCHEMA.$defs.historyLine.properties.tokens.additionalProperties.$ref, '#/$defs/modelTokens');
  assert.deepEqual(validate(schema, tokens), []);
  assert.notDeepEqual(validate(schema, { ...tokens, input: 'one' }), []);
});
