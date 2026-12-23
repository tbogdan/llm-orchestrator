// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// The default answer of `dispatch` is short and says what to pass the Agent tool; the reasoning is behind --explain and
// the reviewer's brief lines are in a file.
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { MINOR_LIFT_RULE } from '../lib/review-state.mjs';
import { REVIEW_FIX_ROUND_RULE } from '../lib/review-tokens.mjs';
import { fileURLToPath } from 'node:url';

import { writeRequest } from '../lib/request-file.mjs';
import { dispatchArgsRefusal } from '../lib/vocabulary.mjs';

const bin = fileURLToPath(new URL('../bin/dispatch.mjs', import.meta.url));

async function project() {
  const root = await mkdtemp(join(tmpdir(), 'dispatch-output-'));
  const home = await mkdtemp(join(tmpdir(), 'dispatch-output-home-'));
  await mkdir(join(root, '.git'));
  await writeRequest(root, 's1', ['Fix the total of the cart when a line is removed.']);
  return (args) => {
    const run = spawnSync(process.execPath, [bin, ...args, '--harness', 'claude', '--project', root], {
      encoding: 'utf8', env: { PATH: process.env.PATH, HOME: home, LLM_ORCHESTRATOR_SESSION: 's1' },
    });
    assert.equal(run.status, 0, run.stderr);
    return run.stdout;
  };
}

const IMPLEMENT = ['--task-type', 'BUG_FIX', '--phase', 'fix', '--role', 'llm-orchestrator:backend-fixer', '--area', 'none'];
const REVIEW = ['--task-type', 'BUG_FIX', '--phase', 'review', '--role', 'llm-orchestrator:code-reviewer', '--area', 'security'];
const RULE = /read by symbol or line range, cap test output, search project memory for the area before reading code, and put independent reads and searches in one message or one shell line/;

test('the default answer is at most 1,000 bytes and names the model and the effort to pass the Agent tool', async () => {
  const dispatch = await project();
  for (const args of [IMPLEMENT, REVIEW, [...REVIEW, '--dry-run'], ['--task-type', 'FEATURE', '--phase', 'implementation', '--role', 'llm-orchestrator:backend-fixer', '--area', 'payments']]) {
    const out = dispatch(args);
    assert.ok(Buffer.byteLength(out) <= 1000, `${Buffer.byteLength(out)} bytes:\n${out}`);
    assert.match(out, /^dispatch: \S+ \S+ — \S+ \(effort (low|medium|high|xhigh|max)\)/);
    assert.match(out, /^budget: /m);
    const [, header] = out.match(/\(effort (\w+)\)/);
    assert.match(out, new RegExp(`^next: start the subagent with model "[a-z]+" and effort "${header}" \\(Agent tool \`model\` and \`effort\` parameters\\)$`, 'm'));
    assert.match(out, /request-[0-9a-f]+\.md/);
    assert.doesNotMatch(out, /thinking/);
    assert.doesNotMatch(out, /^(learning|profile|seen): /m);
  }
});

test('--explain keeps the full reasoning, --json is complete, and the gate takes the flag', async () => {
  const dispatch = await project();
  const out = dispatch([...IMPLEMENT, '--dry-run', '--explain']);
  for (const line of [/^complexity /m, /^why: /m, /^profile: /m, /^learning: /m, /^budget: /m, /to deviate: /]) assert.match(out, line);
  assert.match(out, RULE);
  const json = JSON.parse(dispatch([...IMPLEMENT, '--dry-run', '--json']));
  assert.ok(json.next.some((step) => RULE.test(step)));
  assert.ok(json.dispatch.agent_effort && json.dispatch.why.length > 0 && json.evidence.length > 0);
  assert.equal(dispatchArgsRefusal([...IMPLEMENT, '--explain']), null);
});

test('an implementer brief carries the reading rule inline; a reviewer brief is stored with every rule', async () => {
  const dispatch = await project();
  assert.match(dispatch(IMPLEMENT), RULE);
  const out = dispatch(REVIEW);
  const [, request, brief] = out.match(/^next: start its prompt with: read `([^`]+request-[0-9a-f]+\.md)` \(the request: quote its exact strings\), then `([^`]+)` beside it, and follow it$/m) ?? [];
  assert.ok(brief, out);
  const path = resolve(dirname(request), brief);
  const stored = await readFile(path, 'utf8');
  assert.match(stored, RULE);
  assert.match(stored, /review record rule: /);
  assert.match(stored, /review verdict: APPROVE only when the review found nothing/);
  // One rule: every finding in one pass and fixed; only a blocker or major brings a new full review.
  assert.ok(stored.includes(`Fix round rule: ${REVIEW_FIX_ROUND_RULE}. ${MINOR_LIFT_RULE}`), stored);
  assert.doesNotMatch(stored, /not a block|known-gap/);
  assert.match(out, /review record --verdict APPROVE\|BLOCK --findings <n> --worst blocker\|major\|minor\|nit/);
});
