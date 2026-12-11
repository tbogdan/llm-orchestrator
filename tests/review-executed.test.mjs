// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// A review counts only when the reviewer ran something after the last change.
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';

import { decide, denialFor, emptySession, normalizePayload } from '../lib/flow-gate.mjs';
import { skippableIds } from '../lib/tool-use.mjs';
import { agentFiles } from '../adapters/agents.mjs';

const claude = (event, extra = {}) => normalizePayload({ hook_event_name: event, session_id: 's1', cwd: '/p', ...extra });
const tool = (tool_name, tool_input, extra = {}) => claude('PreToolUse', { tool_name, tool_input, ...extra });
const bash = (command, extra) => tool('Bash', { command }, extra);

const OPEN = [claude('UserPromptSubmit'), tool('Skill', { skill: 'orchestrate-core' }), bash('llm-orchestrator run start --type FEATURE --shards 1')];
const EDIT = tool('Edit', { file_path: '/p/src/a.mjs', old_string: 'a', new_string: 'b' }, { agent_id: 'impl', agent_type: 'llm-orchestrator:backend-fixer' });
const CLOSE = bash('llm-orchestrator run close');
const DISPATCH = bash('llm-orchestrator dispatch --task-type FEATURE --area none --phase review --role code-reviewer');
const reviewer = (agent_id = 'r1') => ({ agent_id, agent_type: 'llm-orchestrator:code-reviewer' });
const started = (id) => claude('SubagentStart', reviewer(id));
const ran = (command, id) => bash(command, reviewer(id));
const SKIPS = new Set(skippableIds().filter((id) => id !== 'review'));

function play(events, flags = {}) {
  let session = emptySession('s1');
  const outputs = [];
  const history = [];
  let now = Date.parse('2026-12-03T10:00:00Z');
  for (const event of [...OPEN, ...events]) {
    const result = decide(session, { ...event, skips: SKIPS, ...flags }, (now += 1000));
    ({ session } = result);
    outputs.push(result.output);
    history.push(...result.history);
  }
  const output = outputs.at(-1);
  return { session, output, history, end: output?.kind === 'deny' ? `deny:${output.why}` : null };
}
const closes = (...events) => play([EDIT, DISPATCH, ...events, CLOSE]);

test('a reviewer that only read and searched has not reviewed', () => {
  const result = closes(started(), tool('Read', { file_path: '/p/src/a.mjs' }, reviewer()), tool('Grep', { pattern: 'x' }, reviewer()),
    ran('grep -rn x src'), ran('cat src/a.mjs && git diff'), ran('node --version'), ran('npx eslint src'), ran('echo "npm test"'),
    ran('llm-orchestrator tools missing'));
  assert.equal(result.end, 'deny:close_incomplete');
  const reason = denialFor('llm-orchestrator', result.output.why, result.output);
  // Audit G2: the reviewer may still be running, so the reason says it has run no check yet and to wait for it first.
  assert.match(reason, /has run no check/);
  assert.match(reason, /If it is still running, wait for it/);
  assert.match(reason, /one check per original requirement/);
  assert.match(reason, /not read-only/);
  assert.match(reason, /nothing into the project/);
});

test('with no reviewer at all the refusal does not claim one ran nothing', () => {
  const result = play([EDIT, CLOSE]);
  const reason = denialFor('llm-orchestrator', result.output.why, result.output);
  assert.match(reason, /no reviewer has seen/);
  assert.doesNotMatch(reason, /ran nothing/);
});

test('a test runner or a script run by the reviewer completes the review', () => {
  for (const command of [
    'npm test', 'rtk proxy npm test 2>&1 | tail -5', 'cd /p && node --test tests/a.test.mjs', 'pytest -q', 'rtk pytest', 'cargo test',
    'python3 -m pytest', './vendor/bin/phpunit', 'bundle exec rspec', './gradlew test', 'node -e "console.log(1)"', 'python3 check.py',
    "python3 - <<'EOF'\nprint(1)\nEOF", 'bash /tmp/check.sh',
  ]) {
    const result = closes(started(), ran(command));
    assert.equal(result.end, null, command);
    assert.deepEqual(result.history.at(-1).closed_without, [], command);
  }
});

test('a bound child without an agent type counts by its id', () => {
  const kilo = (event, extra) => claude(event, { harness: 'kilo', ...extra });
  const call = kilo('PreToolUse', { tool_name: 'task', tool_input: { agent: 'code-reviewer', prompt: 'x' } });
  const child = kilo('SubagentStart', { agent_id: 'c1' });
  const check = kilo('PreToolUse', { tool_name: 'bash', tool_input: { command: 'npm test' }, agent_id: 'c1' });
  assert.equal(closes(call, child).end, 'deny:close_incomplete');
  assert.equal(closes(call, child, check).end, null);
});

test('only the reviewer’s run counts, and only after the last change', () => {
  const other = bash('npm test', { agent_id: 'impl', agent_type: 'llm-orchestrator:backend-fixer' });
  assert.equal(closes(started(), other, bash('npm test')).end, 'deny:close_incomplete', 'implementer and main thread');
  assert.equal(closes(ran('npm test'), started()).end, 'deny:close_incomplete', 'before the start');
  assert.equal(closes(started(), ran('npm test'), EDIT).end, 'deny:close_incomplete', 'a later change');
  assert.equal(closes(started('r1'), ran('npm test', 'r1'), EDIT, started('r2')).end, 'deny:close_incomplete', 'the check is cleared with the start');
  assert.equal(closes(started('r1'), EDIT, started('r2'), ran('npm test', 'r1')).end, 'deny:close_incomplete', 'a reviewer from before the change');
  assert.equal(closes(started(), ran("sed -i 's/a/b/' src/a.mjs && npm test")).end, 'deny:close_incomplete', 'a reviewer that writes');
});

test('only a reviewer started after a refusal for running nothing is accepted without a check', () => {
  const refused = 'deny:close_incomplete';
  assert.equal(closes(started('r1'), started('r2')).end, refused, 'two started together');
  assert.equal(closes(started('r1'), CLOSE, started('r1')).end, refused, 'the same reviewer again');
  assert.equal(closes(CLOSE, started('r1'), started('r2')).end, refused, 'a refusal for no reviewer does not count');
  assert.equal(closes(started('r1'), CLOSE, EDIT, started('r2')).end, refused, 'a later change resets the refusal');
  assert.equal(closes(started('r1'), CLOSE, started('r2'), EDIT, started('r3')).end, refused, 'and the acceptance');
  for (const events of [[started('r1'), CLOSE, started('r2')], [started('r1'), started('r2'), CLOSE, started('r3')]]) {
    const result = closes(...events);
    assert.equal(result.end, null);
    assert.deepEqual(result.history.at(-1).closed_without, ['review.executed']);
  }
});

test('with enforcement off the close records the review as missing and says why', () => {
  const result = play([EDIT, DISPATCH, started(), CLOSE], { noEnforce: true });
  assert.deepEqual(result.history.at(-1).closed_without, ['review']);
  assert.match(result.output.additionalContext, /has run no check/);
});

test('standard test commands count as a check', () => {
  const missed = [
    'python manage.py test', 'poetry run python manage.py test', 'python3 -u -m pytest', 'python3.12 -m pytest', 'php artisan test',
    'php vendor/bin/phpunit', 'node node_modules/jest/bin/jest.js', 'node node_modules/.bin/jest', 'node --experimental-vm-modules --test a.mjs',
    'pnpm vitest', 'yarn jest', 'npm t', 'npm exec jest', 'pnpm --filter a test', 'npm --prefix web test', 'yarn workspace a test',
    'make check', 'make -C x test', 'ctest', 'tox', './mvnw test', './bin/rails test', 'flutter test', 'xcodebuild test',
    'xcodebuild -scheme App test', 'uv run --with x pytest', 'docker compose exec app pytest', 'deno test', 'bun test',
  ].filter((command) => closes(started(), ran(command)).end !== null);
  assert.deepEqual(missed, []);
});

test('listing, collecting, syntax checks and utilities are not a check', () => {
  const counted = [
    'pytest --collect-only', 'pytest -h', 'jest --listTests', 'mocha -V', 'go test -list .', 'cargo test --no-run', 'make test --dry-run',
    'make -n test', 'php -l a.php', 'ruby -c a.rb', 'perl -c a.pl', 'node --check a.js', 'python3 -m py_compile a.py',
    'python3 -m json.tool a.json', 'python3 -m pip list', 'npm install', 'bun install', 'deno lint', 'make build', 'bash -n a.sh',
    'npm run lint', 'docker compose exec app ls',
  ].filter((command) => closes(started(), ran(command)).end === null);
  assert.deepEqual(counted, []);
});

test('the rendered reviewer roles may run checks and are not told to only inspect', () => {
  for (const role of ['code-reviewer', 'adversarial-skeptic']) {
    const body = agentFiles('agents').find(({ path }) => path === `agents/${role}.md`).content;
    assert.doesNotMatch(body, /for inspection only|read-only\/inspection/, role);
    assert.match(body, /tests and one-off scripts is allowed/, role);
    assert.match(body, /never write into the project through the shell/, role);
  }
});
