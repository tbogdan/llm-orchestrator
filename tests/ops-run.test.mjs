// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// Task 9: the typed OPS run (ssh, deploy, server and cost work). Everything goes through the real `run` command and
// `handleHook`, in a real temporary project. Interfaces these tests fix (see the report):
//   - `run start --type OPS` takes `--pre "<state before>"` and `--rollback "<how to undo>"`; without either (or with an
//     empty one) the command exits 1 and its stderr names the missing option; the gate opens no run for such a start;
//     both lines are kept in the run's session state in the ledger;
//   - the type aliases are read case-insensitively and the command prints the canonical type as `type`;
//   - an OPS run refuses a change to a project file whose extension is in `registries/signals.json` `source_extensions`
//     (the refusal names FEATURE and BUG_FIX); other files, and files outside the project, stay editable;
//   - `run close` of an OPS run is refused while the last change has no command run after it ("check" or "command" in
//     the refusal); it needs no review and no delegation;
//   - `--inline "stateful:..."` is refused on FEATURE and BUG_FIX (the refusal names `--inline`), still accepted on CONFIG;
//   - code on the command line, patches and restores are judged like edits; a risk-area file is refused ("review");
//   - `registries/signals.json` `ops_state_commands` (and `ssh` with a changing remote command) owe a check like a change;
//     a subagent's command counts as the check; the refusal says the check is a shell command and names MCP.
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { handleHook, joinedCommands, normalizePayload, parseRoutingCalls, readWithin, shellCommands } from '../lib/flow-gate.mjs';
import { skippableIds } from '../lib/tool-use.mjs';
import { dodBench, refusal } from './fixtures/dod-bench.mjs';
import { validate } from './schema-validator.mjs';

const CLI_FILE = fileURLToPath(new URL('../bin/llm-orchestrator.mjs', import.meta.url));
const LEDGER_SCHEMA = JSON.parse(await readFile(fileURLToPath(new URL('../schemas/flow-ledger.schema.json', import.meta.url)), 'utf8'));
const SIGNALS = JSON.parse(await readFile(fileURLToPath(new URL('../registries/signals.json', import.meta.url)), 'utf8'));
const T0 = Date.parse('2026-12-03T10:00:00Z');
const CLI = 'node "/rt/bin/llm-orchestrator.mjs"';
const HOME = '/nonexistent-home';
// Every reminder is skipped except the two checks an OPS run must not be held by: review and delegation.
const TOOL_SKIPS = skippableIds().filter((id) => id !== 'review' && id !== 'delegation').join(',');
const REQUEST = 'restart nginx on the staging server and check the health endpoint answers';
const PRE = 'nginx 1.24 running, active config sha 3fa9c1, health endpoint answers 200';
const ROLLBACK = 'restore /etc/nginx/nginx.conf.bak and reload nginx';
const START = `llm-orchestrator run start --type OPS --shards 1 --pre "${PRE}" --rollback "${ROLLBACK}"`;

const decision = (answer) => answer?.hookSpecificOutput?.permissionDecision ?? null;
const reasonOf = (answer) => answer?.hookSpecificOutput?.permissionDecisionReason ?? '';
const allowed = (answer, what) => assert.notEqual(decision(answer), 'deny', `${what} must be allowed, but was refused: ${reasonOf(answer)}`);
function refused(answer, what, pattern) {
  assert.equal(decision(answer), 'deny', `${what} must be refused`);
  if (pattern) assert.match(reasonOf(answer), pattern, what);
}
const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('LLM_ORCHESTRATOR_')));

/** A session on Claude Code in a real temporary project: the request typed, the skill loaded, no run open yet. */
async function session(t, { request = REQUEST, sub = '' } = {}) {
  const base = await mkdtemp(join(tmpdir(), 'ops-run-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const project = join(base, 'project');
  const outside = join(base, 'outside');
  await mkdir(join(project, '.git'), { recursive: true });
  await mkdir(outside, { recursive: true });
  // A session may stand in a subdirectory of the repository: the hook is given that directory, the ledger is the root's.
  const cwd = sub ? join(project, sub) : project;
  await mkdir(cwd, { recursive: true });
  const state = join(base, 'state');
  const hookEnv = { LLM_ORCHESTRATOR_SKIP_TOOLS: TOOL_SKIPS, LLM_ORCHESTRATOR_STATE: state };
  let now = T0;
  const send = (hook_event_name, extra = {}) => handleHook({
    payload: { hook_event_name, session_id: 's1', cwd, ...extra }, project: cwd, env: hookEnv, home: HOME, cli: CLI, now: (now += 1000),
    // A reading no machine load cuts short (handleHook's in-process option): an unread call is judged strictly, which is
    // tests/group9-fix4.test.mjs's subject, not this file's.
    readDeadline: 30000,
  });
  const pre = (tool_name, tool_input, extra = {}) => send('PreToolUse', { tool_name, tool_input, ...extra });
  const bash = (command, extra) => pre('Bash', { command }, extra);
  const s = {
    project, outside, send, pre, bash,
    edit: (file_path) => pre('Edit', { file_path, old_string: 'a', new_string: 'b' }),
    write: (file_path) => pre('Write', { file_path, content: 'x\n' }),
    close: () => bash('llm-orchestrator run close'),
    /** The open run of the session, or null. */
    async run() {
      const saved = await readFile(join(project, '.orchestrator-run', 'sessions', 's1.json'), 'utf8').then(JSON.parse, () => null);
      return saved?.run ?? null;
    },
    async history() {
      const text = await readFile(join(project, '.orchestrator-run', 'history.jsonl'), 'utf8').catch(() => '');
      return text.trim().split('\n').filter(Boolean).map((line) => JSON.parse(line));
    },
    /** The real `run` command against a throwaway project dir. */
    cli: (...args) => spawnSync(process.execPath, [CLI_FILE, 'run', ...args], { encoding: 'utf8', env: { ...cleanEnv(), CLAUDE_PROJECT_DIR: project, LLM_ORCHESTRATOR_STATE: state }, cwd: project }),
  };
  await send('UserPromptSubmit', { prompt: request });
  allowed(await pre('Skill', { skill: 'orchestrate-core' }), 'loading the skill');
  return s;
}

// ------------------------------------------------------------------ 1. the start
test('`run start --type OPS` needs --pre and --rollback', async (t) => {
  const s = await session(t);
  // The command itself.
  const bare = s.cli('start', '--type', 'OPS', '--shards', '1');
  assert.equal(bare.status, 1, 'no --pre and no --rollback is refused');
  assert.match(bare.stderr, /--pre/);
  assert.match(bare.stderr, /--rollback/);
  const onlyPre = s.cli('start', '--type', 'OPS', '--shards', '1', '--pre', PRE);
  assert.equal(onlyPre.status, 1, 'no --rollback is refused');
  assert.match(onlyPre.stderr, /--rollback/);
  const onlyRollback = s.cli('start', '--type', 'OPS', '--shards', '1', '--rollback', ROLLBACK);
  assert.equal(onlyRollback.status, 1, 'no --pre is refused');
  assert.match(onlyRollback.stderr, /--pre/);
  const empty = s.cli('start', '--type', 'OPS', '--shards', '1', '--pre', '', '--rollback', ROLLBACK);
  assert.equal(empty.status, 1, 'an empty --pre is no pre-state line');
  const both = s.cli('start', '--type', 'OPS', '--shards', '1', '--pre', PRE, '--rollback', ROLLBACK);
  assert.equal(both.status, 0, both.stderr);
  assert.equal(JSON.parse(both.stdout).type, 'OPS');

  // The gate: a start without either line opens no run, a start with both does.
  await s.bash('llm-orchestrator run start --type OPS --shards 1');
  assert.equal((await s.run())?.task_type ?? null, null, 'no run was opened without the two lines');
  await s.bash(`llm-orchestrator run start --type OPS --shards 1 --pre "${PRE}"`);
  assert.equal((await s.run())?.task_type ?? null, null, 'no run was opened without a rollback line');
  allowed(await s.bash(START), 'the OPS start with both lines');
  const run = await s.run();
  assert.equal(run?.task_type, 'OPS');
  // Recorded in the ledger: the session state of the open run holds both lines.
  const text = JSON.stringify(run);
  assert.ok(text.includes(PRE), 'the pre-state line is in the run\'s ledger state');
  assert.ok(text.includes(ROLLBACK), 'the rollback line is in the run\'s ledger state');

  // The run it opened closes into a history row of its type that the ledger schema accepts.
  allowed(await s.bash('curl -sf http://localhost/health'), 'a check');
  allowed(await s.close(), 'the close');
  const [row] = await s.history();
  assert.equal(row.task_type, 'OPS');
  assert.deepEqual(validate({ ...LEDGER_SCHEMA.$defs.historyLine, $defs: LEDGER_SCHEMA.$defs }, row), []);
});

// ------------------------------------------------------------------ 2. no source edits
test('an OPS run refuses edits to project source files', async (t) => {
  // The registry names the source extensions; this test fixes the key and a few members, not the whole list.
  const extensions = (SIGNALS.source_extensions ?? []).map((extension) => String(extension).replace(/^\./, '').toLowerCase());
  for (const extension of ['mjs', 'py', 'ts']) assert.ok(extensions.includes(extension), `registries/signals.json source_extensions names .${extension}`);
  for (const extension of ['md', 'conf', 'txt']) assert.ok(!extensions.includes(extension), `.${extension} is not source`);

  const s = await session(t);
  allowed(await s.bash(START), 'the OPS start');
  assert.equal((await s.run())?.task_type, 'OPS', 'the OPS run is open');
  const reason = /FEATURE[\s\S]*BUG_FIX|BUG_FIX[\s\S]*FEATURE/;
  refused(await s.edit(join(s.project, 'src', 'app.mjs')), 'an Edit of a .mjs file', reason);
  refused(await s.write(join(s.project, 'scripts', 'deploy.py')), 'a Write of a .py file', reason);
  refused(await s.edit(join(s.project, 'lib', 'server.ts')), 'an Edit of a .ts file', reason);
  refused(await s.bash("sed -i 's/a/b/' src/app.mjs"), 'a shell edit of a source file', reason);
  // Configuration, prose and files outside the project are what an operation changes.
  allowed(await s.edit(join(s.project, 'deploy', 'nginx.conf')), 'an Edit of a .conf file');
  allowed(await s.write(join(s.project, 'docs', 'runbook.md')), 'a Write of a .md file');
  allowed(await s.write(join(s.outside, 'server.mjs')), 'a file outside the project is not a project source file');
});

// ------------------------------------------------------------------ 3. close
test('OPS close needs a command run after the last change', async (t) => {
  const s = await session(t);
  allowed(await s.bash(START), 'the OPS start');
  assert.equal((await s.run())?.task_type, 'OPS', 'the OPS run is open');
  allowed(await s.edit(join(s.project, 'deploy', 'nginx.conf')), 'the change');
  refused(await s.close(), 'close with the change unchecked', /check|command|verif/i);
  assert.ok((await s.run()) !== null, 'the run is still open');
  allowed(await s.bash('nginx -t && systemctl reload nginx'), 'a command after the change');
  // A change after that check owes a new one.
  allowed(await s.write(join(s.project, 'deploy', 'upstream.conf')), 'a second change');
  refused(await s.close(), 'close with the second change unchecked', /check|command|verif/i);
  allowed(await s.bash('curl -sf http://localhost/health'), 'the check of the second change');
  // No review and no delegation are asked of an operation.
  allowed(await s.close(), 'close after a command ran after the last change');
  assert.equal(await s.run(), null);
  const [row] = await s.history();
  assert.equal(row.task_type, 'OPS');
});

// ------------------------------------------------------------------ 4. stateful inline
test('stateful inline is refused on FEATURE and BUG_FIX', async (t) => {
  for (const type of ['FEATURE', 'BUG_FIX']) {
    const s = await session(t);
    refused(await s.bash(`llm-orchestrator run start --type ${type} --shards 1 --inline "stateful: an open ssh session on the server"`), `${type} with --inline`, /--inline|inline/);
    assert.equal((await s.run())?.task_type ?? null, null, `no ${type} run was opened`);
    // The same run without it opens.
    allowed(await s.bash(`llm-orchestrator run start --type ${type} --shards 1`), `${type} without --inline`);
  }
  // Its original purpose stays: a shell or browser session a subagent cannot inherit, on a type that is not a code change.
  const s = await session(t);
  allowed(await s.bash('llm-orchestrator run start --type CONFIG --shards 1 --inline "stateful: an open ssh session on the server"'), 'CONFIG with --inline');
  assert.equal((await s.run())?.task_type, 'CONFIG');
});

// ------------------------------------------------------------------ 5. aliases
test('aliases echo the canonical type', async (t) => {
  const aliases = [
    ['ops', 'OPS'], ['operations', 'OPS'], ['deploy-ops', 'OPS'], ['Ops', 'OPS'], ['OPERATIONS', 'OPS'], ['Deploy-Ops', 'OPS'],
    ['bugfix', 'BUG_FIX'], ['fix', 'BUG_FIX'], ['Fix', 'BUG_FIX'], ['BUGFIX', 'BUG_FIX'],
    ['release', 'DEPLOY'], ['Release', 'DEPLOY'],
    ['diagnosis', 'INVESTIGATION'], ['Diagnosis', 'INVESTIGATION'],
  ];
  for (const [alias, canonical] of aliases) {
    const s = await session(t);
    const lines = canonical === 'OPS' ? ['--pre', PRE, '--rollback', ROLLBACK] : [];
    // The command prints the canonical type.
    const answer = s.cli('start', '--type', alias, '--shards', '1', ...lines);
    assert.equal(answer.status, 0, `${alias}: ${answer.stderr}`);
    assert.equal(JSON.parse(answer.stdout).type, canonical, `${alias} is ${canonical}`);
    // The gate records the canonical type for the run it opens.
    const given = canonical === 'OPS' ? ` --pre "${PRE}" --rollback "${ROLLBACK}"` : '';
    allowed(await s.bash(`llm-orchestrator run start --type ${alias} --shards 1${given}`), `${alias} start`);
    assert.equal((await s.run())?.task_type, canonical, `${alias}: the run is ${canonical}`);
  }
  // A name that is no type and no alias is still refused.
  const s = await session(t);
  assert.equal(s.cli('start', '--type', 'nonsense', '--shards', '1').status, 1);
});

// ------------------------------------------------------------------ 6. a session in a subdirectory
test('an OPS session started in a subdirectory still refuses source edits elsewhere in the repository', async (t) => {
  const s = await session(t, { sub: join('packages', 'a') });
  allowed(await s.bash(START), 'the OPS start');
  assert.equal((await s.run())?.task_type, 'OPS', 'the OPS run is open in the repository root\'s ledger');
  const reason = /FEATURE[\s\S]*BUG_FIX|BUG_FIX[\s\S]*FEATURE/;
  refused(await s.edit(join(s.project, 'lib', 'x.mjs')), 'an Edit of repo/lib/x.mjs from repo/packages/a', reason);
  refused(await s.bash("sed -i 's/a/b/' ../../lib/x.mjs"), 'a shell edit of repo/lib/x.mjs from repo/packages/a', reason);
  allowed(await s.edit(join(s.project, 'deploy', 'nginx.conf')), 'a configuration file elsewhere in the repository');
});

// ------------------------------------------------------------------ 7. script writes
test('an OPS run refuses code on the command line that writes source files or paths it cannot place', async (t) => {
  const s = await session(t);
  allowed(await s.bash(START), 'the OPS start');
  const reason = /FEATURE[\s\S]*BUG_FIX|BUG_FIX[\s\S]*FEATURE/;
  refused(await s.bash(`node -e "require('fs').writeFileSync('src/app.mjs','x')"`), 'node -e writing a .mjs file', reason);
  refused(await s.bash(`python3 -c "open('src/a.py','w').write(1)"`), 'python -c writing a .py file', reason);
  refused(await s.bash(`node -e "require('fs').writeFileSync(process.argv[1],'x')" src/app.mjs`), 'node -e writing a path it computes', reason);
  // A script that writes configuration or a file outside the project is an operation's, and owes a check like any change.
  allowed(await s.bash(`node -e "require('fs').writeFileSync('deploy/b.conf','x')"`), 'node -e writing a .conf file');
  refused(await s.close(), 'close after a script wrote a project file', /check|command/i);
  allowed(await s.bash('curl -sf http://localhost/health'), 'the check');
  allowed(await s.close(), 'close after the check');
});

// ------------------------------------------------------------------ 8. patches and restores
test('patch, git apply, git checkout -- and git restore are project writes', async (t) => {
  const reason = /FEATURE[\s\S]*BUG_FIX|BUG_FIX[\s\S]*FEATURE/;
  const s = await session(t);
  allowed(await s.bash(START), 'the OPS start');
  // A patch's files are not on the line: under OPS it may change code.
  refused(await s.bash('git apply fix.patch'), 'git apply', reason);
  refused(await s.bash('patch -p1 < fix.patch'), 'patch', reason);
  refused(await s.bash('git checkout -- src/app.mjs'), 'git checkout -- of a source file', reason);
  refused(await s.bash('git restore src/app.mjs'), 'git restore of a source file', reason);
  // Restoring configuration is an operation's change: it owes a check.
  allowed(await s.bash('git checkout -- deploy/nginx.conf'), 'git checkout -- of a .conf file');
  refused(await s.close(), 'close after a restore', /check|command/i);
  allowed(await s.bash('git apply --check fix.patch'), 'git apply --check changes nothing');

  // In a FEATURE run they are project changes the main thread does not make.
  const f = await session(t);
  allowed(await f.bash('llm-orchestrator run start --type FEATURE --shards 1'), 'the FEATURE start');
  assert.equal((await f.run())?.task_type, 'FEATURE');
  for (const command of ['git apply fix.patch', 'patch -p1 < fix.patch', 'git checkout -- src/app.mjs', 'git restore src/app.mjs']) {
    refused(await f.bash(command), `${command} on the main thread of a FEATURE run`, /subagent/i);
  }
});

// ------------------------------------------------------------------ 9. more source files, and risk areas
test('an OPS run refuses code and template files of every common kind, and risk-area files', async (t) => {
  const extensions = (SIGNALS.source_extensions ?? []).map((extension) => String(extension).replace(/^\./, '').toLowerCase());
  for (const extension of ['css', 'scss', 'html', 'vue', 'svelte', 'erb', 'twig', 'sql', 'sh', 'ps1', 'tf', 'ipynb', 'lua', 'ex', 'pl']) {
    assert.ok(extensions.includes(extension), `registries/signals.json source_extensions names .${extension}`);
  }
  const s = await session(t);
  allowed(await s.bash(START), 'the OPS start');
  const reason = /FEATURE[\s\S]*BUG_FIX|BUG_FIX[\s\S]*FEATURE/;
  for (const file of ['styles/app.css', 'templates/index.html', 'db/schema.sql', 'scripts/run.sh', 'infra/main.tf', 'views/show.erb']) {
    refused(await s.edit(join(s.project, file)), `an Edit of ${file}`, reason);
  }
  refused(await s.pre('NotebookEdit', { notebook_path: join(s.project, 'nb.ipynb'), new_source: 'x' }), 'a notebook edit', reason);
  // A risk area (secrets, auth, migrations) is changed only in a reviewed run.
  const review = /review/i;
  refused(await s.write(join(s.project, '.env.production')), 'a .env file', review);
  refused(await s.edit(join(s.project, 'config', 'auth', 'oauth.yaml')), 'an auth configuration file', review);
  refused(await s.edit(join(s.project, 'db', 'migrations', 'notes.txt')), 'a file under migrations', review);
  // The deploy configuration is what an operation changes.
  allowed(await s.edit(join(s.project, 'deploy', 'nginx.conf')), 'the deploy configuration');
  allowed(await s.write(join(s.project, 'docs', 'runbook.md')), 'a runbook');
});

// ------------------------------------------------------------------ 10. a subagent's check
test('a subagent command after the last change is the OPS check', async (t) => {
  const s = await session(t);
  allowed(await s.bash(START), 'the OPS start');
  await s.send('SubagentStart', { agent_id: 'g1' });
  allowed(await s.pre('Edit', { file_path: join(s.project, 'deploy', 'nginx.conf'), old_string: 'a', new_string: 'b' }, { agent_id: 'g1' }), 'the subagent\'s change');
  refused(await s.close(), 'close after the subagent\'s change', /check|command/i);
  await s.send('SubagentStart', { agent_id: 't1', agent_type: 'llm-orchestrator:test-engineer' });
  allowed(await s.bash('curl -sf http://localhost/health', { agent_id: 't1', agent_type: 'llm-orchestrator:test-engineer' }), 'the test-engineer\'s check');
  assert.equal((await s.run())?.unverified, false, 'the check is recorded');
  allowed(await s.close(), 'close after the subagent\'s check');
});

// ------------------------------------------------------------------ 11. server state
test('commands that change server or cluster state owe a check in an OPS run', async (t) => {
  const s = await session(t);
  allowed(await s.bash(START), 'the OPS start');
  const pairs = [
    ['ssh staging "sudo systemctl restart nginx"', 'ssh staging "systemctl status nginx"'],
    ['ssh -p 2222 staging "sed -i s/a/b/ /etc/nginx/nginx.conf"', 'ssh staging "curl -sf http://localhost/health"'],
    ['sudo systemctl reload nginx', 'systemctl status nginx'],
    ['kubectl apply -f k8s.yaml', 'kubectl get pods'],
    ['kubectl -n web rollout restart deployment/web', 'kubectl -n web rollout status deployment/web'],
    ['kubectl delete pod web-1', 'curl -sf http://localhost/health'],
    ['docker compose up -d', 'docker compose ps'],
    ['docker compose restart web', 'curl -sf http://localhost/health'],
    ['helm upgrade web ./chart', 'helm status web'],
    ['terraform apply -auto-approve', 'terraform plan'],
  ];
  for (const [change, check] of pairs) {
    allowed(await s.bash(change), change);
    refused(await s.close(), `close after \`${change}\``, /check|command/i);
    allowed(await s.bash(check), check);
  }
  allowed(await s.close(), 'close after the last check');
});

// ------------------------------------------------------------------ 12. the refusal names a shell command
test('the unverified OPS close says the check is a shell command, not an MCP call', async (t) => {
  const s = await session(t);
  allowed(await s.bash(START), 'the OPS start');
  allowed(await s.edit(join(s.project, 'deploy', 'nginx.conf')), 'the change');
  const answer = await s.close();
  refused(answer, 'close with the change unchecked', /shell command/i);
  assert.match(reasonOf(answer), /MCP/);
});

// ------------------------------------------------------------------ 13. the command refuses inline code runs too
test('`run start --inline` is refused for FEATURE and BUG_FIX by the command itself', async (t) => {
  const s = await session(t);
  for (const type of ['FEATURE', 'BUG_FIX']) {
    const answer = s.cli('start', '--type', type, '--shards', '1', '--inline', 'stateful: an open ssh session');
    assert.equal(answer.status, 1, `${type} --inline exits 1`);
    assert.match(answer.stderr, /--inline/);
  }
  assert.equal(s.cli('start', '--type', 'CONFIG', '--shards', '1', '--inline', 'stateful: an open ssh session').status, 0, 'CONFIG keeps --inline');
});

// ------------------------------------------------------------------ 14. a dirty operation is not replaced
test('a new start does not replace an OPS run whose last change is unchecked', async (t) => {
  for (const next of [
    'llm-orchestrator run start --type CONFIG --shards 1',
    'llm-orchestrator run start --trivial "typo"',
    START,
    'llm-orchestrator run start --type BUG_FIX --shards 1',
  ]) {
    const s = await session(t);
    allowed(await s.bash(START), 'the OPS start');
    allowed(await s.bash('systemctl restart nginx'), 'the change');
    refused(await s.bash(next), `\`${next}\` over the unchecked change`, /check|command/i);
    assert.equal((await s.run())?.task_type, 'OPS', 'the OPS run is still open');
    allowed(await s.bash('curl -sf http://localhost/health'), 'the check');
    allowed(await s.bash(next), `\`${next}\` after the check`);
    const [row] = await s.history();
    assert.equal(row.task_type, 'OPS');
    assert.deepEqual(row.closed_without, [], 'a checked operation closes with nothing owed');
  }
  // However it ends without its check, the row says so.
  const s = await session(t);
  allowed(await s.bash(START), 'the OPS start');
  allowed(await s.bash('systemctl restart nginx'), 'the change');
  await s.send('SessionEnd');
  const [row] = await s.history();
  assert.equal(row.task_type, 'OPS');
  assert.deepEqual(row.closed_without, ['verification'], 'an operation that ended unchecked owes its verification');
});

// ------------------------------------------------------------------ 15. sudo, ssh and kubernetes
test('sudo with options and ssh with -- or bash -c are judged by the command they run', async (t) => {
  const s = await session(t);
  allowed(await s.bash(START), 'the OPS start');
  refused(await s.bash('sudo -u www sed -i s/a/b/ src/x.js'), 'sudo -u www editing a source file', /FEATURE[\s\S]*BUG_FIX/);
  for (const change of ['sudo -u root systemctl restart nginx', 'sudo -n systemctl restart nginx', 'sudo -- systemctl restart nginx',
    'ssh staging -- systemctl restart nginx', `ssh staging "bash -c 'systemctl restart nginx'"`]) {
    allowed(await s.bash(change), change);
    refused(await s.close(), `close after \`${change}\``, /check|command/i);
    allowed(await s.bash('ssh staging uptime'), 'a remote read is the check');
  }
  // Kubernetes manifests are an operation's deploy configuration, as `kubectl apply` is its change.
  allowed(await s.edit(join(s.project, 'k8s', 'deployment.yaml')), 'a k8s manifest');
  allowed(await s.edit(join(s.project, 'kubernetes', 'service.yaml')), 'a kubernetes manifest');
  allowed(await s.bash('curl -sf http://localhost/health'), 'the check of the manifests');
  // Reads that name a state verb further on are no change; an index-only patch changes no file.
  for (const read of ['kubectl auth can-i create pods', 'docker run --rm img start', 'git apply --cached fix.patch']) {
    allowed(await s.bash(read), read);
    assert.equal((await s.run())?.unverified, false, `\`${read}\` changes nothing`);
  }
  allowed(await s.close(), 'close: none of the three changed anything');
});

// ------------------------------------------------------------------ 16. the two lines are values
test('an OPS start whose --pre or --rollback value is another option is refused', async (t) => {
  const s = await session(t);
  assert.equal(s.cli('start', '--type', 'OPS', '--shards', '1', '--pre', '--rollback', ROLLBACK).status, 1, '--pre --rollback …');
  assert.equal(s.cli('start', '--type', 'OPS', '--shards', '1', '--pre', PRE, '--rollback', '--shards').status, 1, '--rollback --shards');
});

// ------------------------------------------------------------------ 17. subagents of other runs stay lock-free
test('a subagent command in a FEATURE run does not wait for the session lock', async (t) => {
  const s = await session(t, { request: 'add a csv export to the reports page' });
  allowed(await s.bash('llm-orchestrator run start --type FEATURE --shards 1'), 'the FEATURE start');
  await s.send('SubagentStart', { agent_id: 'a1', agent_type: 'llm-orchestrator:backend-fixer' });
  // Another hook holds the lock (a live owner, a fresh lock): a call that needs it waits, then fails.
  const lock = join(s.project, '.orchestrator-run', 'sessions', 's1.json.lock');
  await mkdir(lock);
  await writeFile(join(lock, 'owner'), `${process.pid}\n`);
  const started = Date.now();
  const answer = await s.bash('curl -s http://localhost:3000/', { agent_id: 'a1', agent_type: 'llm-orchestrator:backend-fixer' });
  assert.equal(answer, null);
  assert.ok(Date.now() - started < 1000, 'the call did not wait for the lock');
  await rm(lock, { recursive: true, force: true });
});

// ------------------------------------------------------------------ 18. the refusal fits the command, and more option forms
test('the unverified refusal of a start says the new run is not opened, and how a failing check and a new prompt count', async (t) => {
  const s = await session(t);
  allowed(await s.bash(START), 'the OPS start');
  allowed(await s.bash('systemctl restart nginx'), 'the change');
  const start = await s.bash('llm-orchestrator run start --type CONFIG --shards 1');
  refused(start, 'a start over the unchecked change', /new run is not opened yet/i);
  assert.match(reasonOf(start), /fail/i, 'a check that reports a failure still counts');
  assert.match(reasonOf(start), /new prompt the gate rotates on[\s\S]*skipped/, 'a new prompt the gate rotates on ends the run with the verification skipped');
  const close = await s.close();
  refused(close, 'the close over the unchecked change', /Run not closed yet/);
});

test('valued options of compose, kubectl and combined sudo flags do not hide a change', async (t) => {
  const s = await session(t);
  allowed(await s.bash(START), 'the OPS start');
  for (const change of ['docker compose --profile web up -d', 'kubectl -s https://api apply -f x.yaml', 'kubectl --as admin delete pod web-1',
    'sudo -iu root systemctl restart nginx']) {
    allowed(await s.bash(change), change);
    refused(await s.close(), `close after \`${change}\``, /check|command/i);
    allowed(await s.bash('curl -sf http://localhost/health'), 'the check');
  }
});

test('each state command reads its own valued options; sudo flags and exec are read like the shell does', async (t) => {
  const s = await session(t);
  allowed(await s.bash(START), 'the OPS start');
  refused(await s.bash('sudo -uroot sed -i s/a/b/ src/x.js'), 'sudo -uroot editing a source file', /FEATURE[\s\S]*BUG_FIX/);
  for (const change of ['systemctl --user restart myapp', 'docker compose --project-directory deploy up -d', 'sudo -uroot systemctl restart nginx',
    'sudo -iu root systemctl restart nginx', 'docker exec web nginx -s reload', 'kubectl exec web-1 -- nginx -s reload']) {
    allowed(await s.bash(change), change);
    refused(await s.close(), `close after \`${change}\``, /check|command/i);
    allowed(await s.bash('curl -sf http://localhost/health'), 'the check');
  }
  allowed(await s.bash('docker exec web cat /etc/x'), 'a read inside a container');
  assert.equal((await s.run())?.unverified, false, 'a read inside a container changes nothing');
});

// ------------------------------------------------------------------ 19. nested remote commands are bounded
/** CPU time of this process since `since`, in ms: a busy machine does not stretch it the way it stretches wall time. */
const cpuMs = (since) => { const used = process.cpuUsage(since); return (used.user + used.system) / 1000; };

test('a deeply nested ssh line still has its project write refused in a FEATURE main thread', async (t) => {
  const s = await session(t, { request: 'add a discount field to checkout' });
  allowed(await s.bash('llm-orchestrator run start --type FEATURE --shards 1'), 'the FEATURE start');
  // Bounded CPU time, by a ratio: eight times the depth costs at most a few times as much (the least of three calls
  // each, all in this process; at both depths the first remote line is already longer than REMOTE_LENGTH, 4000
  // characters, so the length cap stops the reading there and the depth cap of 4 is never reached), where a reading
  // that follows every ssh costs eight to sixty-four times as much. The line is read to its end, not cut by the reading
  // deadline: it is read once more through readWithin with 5 s (readEvent would cap that at READ_DEADLINE_MS), so a
  // loaded machine does not cut it.
  const line = (depth) => `${'ssh h '.repeat(depth)}true; sed -i s/a/b/ src/a.js`;
  const quickest = async (depth) => {
    let least = Infinity;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const started = process.cpuUsage();
      refused(await s.bash(line(depth)), `a write after ${depth} nested ssh`);
      least = Math.min(least, cpuMs(started));
    }
    return least;
  };
  const shallow = await quickest(750);
  const deep = await quickest(6000);
  assert.ok(deep < 5000, `${deep.toFixed(0)} ms of CPU for 6000 nested ssh`);
  assert.ok(deep / Math.max(shallow, 1) < 6, `${deep.toFixed(1)} ms of CPU for 6000 nested ssh against ${shallow.toFixed(1)} ms of CPU for 750`);
  const read = readWithin(() => normalizePayload({ hook_event_name: 'PreToolUse', session_id: 's1', cwd: s.project, tool_name: 'Bash', tool_input: { command: line(6000) } }, { root: s.project, home: HOME }), 5000);
  assert.notEqual(read.unread, true, 'read to its end');
  assert.equal(read.projectChange, true, 'the write is seen');
});

test('a deeply nested remote restart is a change an OPS close must see checked', async (t) => {
  const s = await session(t);
  allowed(await s.bash(START), 'the OPS start');
  for (const change of [`${'ssh h '.repeat(1500)}sudo systemctl restart nginx`, `${'docker exec web '.repeat(50)}true`,
    `ssh h "${'x'.repeat(5000)}"`]) {
    allowed(await s.bash(change), 'a deeply nested or very long remote line');
    refused(await s.close(), 'close after a nested remote line nobody checked', /check|command/i);
    allowed(await s.bash('curl -sf http://localhost/health'), 'the check');
  }
  allowed(await s.close(), 'close after the check');
});

// ------------------------------------------------------------------ 13. a push is checked by reading the remote
test('a git push owes a check in an OPS run, and git ls-remote is that check', async (t) => {
  const s = await session(t);
  allowed(await s.bash(START), 'the OPS start');
  for (const [push, read] of [
    ['git push origin main', 'git ls-remote origin main'],
    ['rtk git push', 'rtk git ls-remote origin'],
    ['git -C deploy push --tags', 'git -C deploy ls-remote --tags origin'],
    ['bash -c "git push origin main"', 'bash -c "git ls-remote origin main"'],
    ['git push origin main 2>&1 | tail -3', 'git ls-remote origin main | head -1'],
  ]) {
    allowed(await s.bash(push), push);
    for (const idle of ['git status', 'git log origin/main -1', 'git fetch origin', 'git ls-remote --get-url origin']) {
      allowed(await s.bash(idle), idle);
      refused(await s.close(), `close after \`${push}\` and \`${idle}\``, /git ls-remote/);
    }
    allowed(await s.bash(read), read);
    assert.equal((await s.run()).unverified, false, `\`${read}\` checks \`${push}\``);
  }
  allowed(await s.close(), 'close after the remote was read');
});

test('git ls-remote clears a push only while no other change of the run is unchecked', async (t) => {
  const s = await session(t);
  allowed(await s.bash(START), 'the OPS start');
  const agent = { agent_id: 'g1', agent_type: 'llm-orchestrator:test-engineer' };
  await s.send('SubagentStart', agent);
  const push = 'git push origin main';
  const read = 'git ls-remote origin main';
  const health = 'curl -fsS http://localhost/health';
  const others = {
    'a restart': (extra) => s.bash('sudo systemctl restart nginx', extra),
    'an edit': () => s.edit(join(s.project, 'deploy', 'nginx.conf')),
    'a shell write': (extra) => s.bash('echo x > deploy/nginx.conf', extra),
  };
  for (const [who, extra] of [['the main thread', {}], ['a subagent', agent]]) {
    for (const [other, make] of Object.entries(others)) {
      const what = `${other}, ${who}`;
      // The change, then the push (committed or not, once or twice), then the read of the remote: the change is still unchecked.
      allowed(await make(extra), what);
      for (const line of ['git commit -am config && git push origin main', push, read]) {
        allowed(await s.bash(line, extra), line);
        assert.equal((await s.run()).pushed, undefined, `${what}, then \`${line}\`: not only a push is owed`);
        const answer = await s.close();
        refused(answer, `${what}, then \`${line}\``, /check/i);
        assert.doesNotMatch(reasonOf(answer), /ls-remote/, what);
      }
      allowed(await s.bash(health, extra), 'a real check');
      assert.equal((await s.run()).unverified, false, `${what}: a real check clears everything`);
      // Checked first, the change is out of the way: the push owes its own check, and the read is it.
      allowed(await make(extra), what);
      for (const line of [health, push]) allowed(await s.bash(line, extra), line);
      refused(await s.close(), `${what}, checked, then a push`, /git ls-remote/);
      allowed(await s.bash(read, extra), read);
      assert.equal((await s.run()).unverified, false, `${what}, checked, pushed and read`);
      // The other way round: a change after the push.
      allowed(await s.bash(push, extra), push);
      allowed(await make(extra), what);
      allowed(await s.bash(read, extra), read);
      refused(await s.close(), `a push, then ${what}`, /check/i);
      allowed(await s.bash(health, extra), 'a real check');
    }
    for (const line of [push, 'git push origin --tags', read]) allowed(await s.bash(line, extra), line);
    assert.equal((await s.run()).unverified, false, `two pushes, then the read, ${who}`);
  }
  // One thread's change is the other's too: the debt is the run's.
  allowed(await s.bash('sudo systemctl restart nginx', agent), 'a restart by the subagent');
  for (const line of [push, read]) allowed(await s.bash(line), line);
  refused(await s.close(), 'the restart of the subagent is unchecked', /check/i);
  allowed(await s.bash(health), 'a real check');
  allowed(await s.close(), 'close');
});

test('the same on one line and in a child shell: the read clears a push, never the change before it', async (t) => {
  const s = await session(t);
  allowed(await s.bash(START), 'the OPS start');
  const restart = 'systemctl restart nginx';
  const health = 'curl -fsS http://localhost/health';
  const read = 'git push && git ls-remote origin';
  const close = 'llm-orchestrator run close';
  const clear = async () => { allowed(await s.bash(health), 'a real check'); assert.equal((await s.run()).unverified, false); };
  const forms = { 'the line': (line) => line, 'bash -c': (line) => `bash -c '${line}'`, 'a here-string': (line) => `bash <<< '${line}'`, 'a pipe': (line) => `echo '${line}' | sh` };
  for (const [form, make] of Object.entries(forms)) {
    for (const line of [`${restart}; ${read}`, `${restart} && ${read}`, `git push && ${restart} && git ls-remote origin`, `${health} && ${restart} && ${read}`,
      `echo x > deploy/a.conf && ${read}`]) {
      allowed(await s.bash(make(line)), line);
      const answer = await s.close();
      refused(answer, `${form}: ${line}`, /check/i);
      assert.doesNotMatch(reasonOf(answer), /ls-remote/, `${form}: ${line}`);
      await clear();
      refused(await s.bash(`${make(line)} && ${close}`), `${form}, then the close: ${line}`, /check/i);
    }
    for (const line of [`${restart} && ${health} && ${read}`, `git push && ${read}`, read]) {
      allowed(await s.bash(make(line)), line);
      assert.equal((await s.run()).unverified, false, `${form}: ${line}`);
    }
    // A change left from an earlier call: only a real check on the line clears it.
    allowed(await s.bash(restart), restart);
    allowed(await s.bash(make(read)), read);
    refused(await s.close(), `${form}: the restart of an earlier call`, /check/i);
    allowed(await s.bash(make(`${health} && ${read}`)), 'a check, then the push and its read');
    assert.equal((await s.run()).unverified, false, `${form}: a check first on the line`);
  }
  // A child shell whose exit status is not its check's is no check: the change it made, or found, stays owed.
  for (const line of [`bash -c '${restart}; ${health} || true; ${read}'`, `bash -c '${restart}; ${health} || true'`]) {
    allowed(await s.bash(line), line);
    const answer = await s.close();
    refused(answer, line, /check/i);
    assert.doesNotMatch(reasonOf(answer), /ls-remote/, line);
    await clear();
  }
  // Before a close on the same line, a check whose status the line hides does not count, so what it stood for is owed.
  for (const line of [`${restart}; ${health} || true; ${read} && ${close}`, `bash -c '${restart}; ${health} || true; ${read}' && ${close}`]) refused(await s.bash(line), line, /check/i);
  allowed(await s.bash(restart), restart);
  refused(await s.bash(`${health}; ${read} && ${close}`), 'an earlier restart, a check that does not gate the close', /check/i);
  allowed(await s.bash(`${health} && ${read} && ${close}`), 'an earlier restart, checked on the closing line');
  assert.equal(await s.run(), null);
  allowed(await s.bash(START), 'a second OPS start');
  allowed(await s.bash(`${restart} && ${health} && ${read} && ${close}`), 'all of it on one line');
  assert.equal(await s.run(), null);
});

test('past `set -n` a line runs nothing, so it checks nothing in an OPS run', async (t) => {
  const s = await session(t);
  allowed(await s.bash(START), 'the OPS start');
  allowed(await s.bash('systemctl restart nginx'), 'a restart');
  allowed(await s.bash('set -n; curl -fsS http://localhost/health'), 'a line that runs nothing');
  refused(await s.close(), 'the restart is unchecked', /check/i);
});

test('schema: an OPS run that owes the check of a push validates against the flow-ledger schema', async (t) => {
  const s = await session(t);
  allowed(await s.bash(START), 'the OPS start');
  allowed(await s.bash('git push origin main'), 'the push');
  const run = await s.run();
  assert.equal(run.pushed, true);
  const schema = { ...LEDGER_SCHEMA.$defs.run, $defs: LEDGER_SCHEMA.$defs };
  assert.deepEqual(validate(schema, run), []);
  assert.notDeepEqual(validate(schema, { ...run, pushed: false }), [], 'the key is there or it is not');
});

test('git ls-remote checks no change but a push', async (t) => {
  const s = await session(t);
  allowed(await s.bash(START), 'the OPS start');
  const unchecked = async (what) => {
    refused(await s.close(), what, /check/i);
    allowed(await s.bash('curl -sf http://localhost/health'), 'the check');
  };
  allowed(await s.bash('sudo systemctl restart nginx'), 'a restart');
  allowed(await s.bash('git ls-remote origin main'), 'a read of the remote');
  await unchecked('restart, ls-remote');
  for (const command of ['git push origin main', 'sudo systemctl restart nginx', 'git ls-remote origin main']) allowed(await s.bash(command), command);
  await unchecked('push, restart, ls-remote');
  allowed(await s.bash('git push origin main && sudo systemctl restart nginx && git ls-remote origin main'), 'the same on one line');
  await unchecked('push, restart, ls-remote on one line');
  allowed(await s.bash('git push origin main && echo x > deploy/a.conf && git ls-remote origin main'), 'a write after the push');
  await unchecked('push, write, ls-remote on one line');
  // The check of a push with another check first, or none: a dry run changes nothing, and a later push owes a new read.
  allowed(await s.bash('git push --dry-run origin main'), 'a dry run');
  assert.equal((await s.run()).unverified, false, 'a dry run is no change');
  allowed(await s.bash('git ls-remote origin main && git push origin main'), 'a read before the push');
  await unchecked('ls-remote, then push');
  allowed(await s.close(), 'close after the check');
});

test('a push and the read of the remote on one line, and before a close on the same line', async (t) => {
  const s = await session(t);
  allowed(await s.bash(START), 'the OPS start');
  for (const line of ['git push origin main && git ls-remote origin main', 'bash -c "git push origin main && git ls-remote origin main"']) {
    allowed(await s.bash(line), line);
    assert.equal((await s.run()).unverified, false, line);
  }
  const close = 'llm-orchestrator run close';
  allowed(await s.bash('git push origin main'), 'the push');
  // The exit status of the read must reach the close, as for every check.
  for (const line of [`git ls-remote origin main; ${close}`, `git ls-remote origin main | tail -1 && ${close}`, `git ls-remote origin main || true && ${close}`,
    `bash -c "git ls-remote origin main | tail -1" && ${close}`, `git push origin main && ${close}`, `git push origin main && git status && ${close}`]) {
    refused(await s.bash(line), line, /git ls-remote/);
  }
  allowed(await s.bash(`git ls-remote origin main && ${close}`), 'the read, then the close');
  assert.equal(await s.run(), null);
  allowed(await s.bash(START), 'a second OPS start');
  allowed(await s.bash(`git push origin main && git ls-remote origin main && ${close}`), 'push, read and close on one line');
  assert.equal(await s.run(), null);
});

test('a subagent\'s push owes the check, and a subagent\'s git ls-remote is it', async (t) => {
  const s = await session(t);
  allowed(await s.bash(START), 'the OPS start');
  const agent = { agent_id: 'g1', agent_type: 'llm-orchestrator:test-engineer' };
  await s.send('SubagentStart', agent);
  allowed(await s.bash('git push origin main', agent), 'the push');
  refused(await s.close(), 'close after the push of a subagent', /git ls-remote/);
  allowed(await s.bash('git ls-remote origin main', agent), 'the read');
  allowed(await s.close(), 'close after the read of a subagent');
});

test('the unverified OPS refusal names git ls-remote only when a push is all that is owed', async (t) => {
  const s = await session(t);
  allowed(await s.bash(START), 'the OPS start');
  allowed(await s.bash('sudo systemctl restart nginx'), 'a restart');
  const restart = await s.close();
  refused(restart, 'close after a restart');
  assert.doesNotMatch(reasonOf(restart), /ls-remote/);
  allowed(await s.bash('git push origin main'), 'a push');
  const both = await s.close();
  refused(both, 'close after a restart and a push');
  assert.doesNotMatch(reasonOf(both), /ls-remote/, 'reading the remote would not check the restart');
  allowed(await s.bash('curl -fsS http://localhost/health'), 'the check of the restart');
  allowed(await s.bash('git push origin main'), 'a push');
  refused(await s.close(), 'close after a push', /git ls-remote/);
  refused(await s.bash('llm-orchestrator run start --type FEATURE --shards 1'), 'a new start after a push', /git ls-remote/);
});

test('the options of a git push are read in order: a value is no dry run, and the last of the two spellings stands', async (t) => {
  const s = await session(t);
  allowed(await s.bash(START), 'the OPS start');
  for (const command of ['git push -on origin main', 'git push -qon origin main', 'git push -o -n origin main', 'git push --push-option -n origin main',
    'git push --repo -n', 'git push -n --no-dry-run origin main', 'git push --dry-run --no-dry-run origin main', 'git push origin main --dry-run --no-dry-run',
    'git push origin -- -n']) {
    allowed(await s.bash(command), command);
    assert.equal((await s.run()).unverified, true, command);
    allowed(await s.bash('git ls-remote origin main'), 'the read of the remote');
    assert.equal((await s.run()).unverified, false, 'read');
  }
  for (const command of ['git push -n origin main', 'git push -nf origin main', 'git push -fn origin main', 'git push -noci.skip origin main', 'git push origin main -n',
    'git push --no-dry-run -n origin main', 'git push --push-option=x --dry-run origin main', 'git push -o ci.skip --dry-run origin main']) {
    allowed(await s.bash(command), command);
    assert.equal((await s.run()).unverified, false, command);
  }
});

test('a git ls-remote that prints its help reads no remote', async (t) => {
  const s = await session(t);
  allowed(await s.bash(START), 'the OPS start');
  allowed(await s.bash('git push origin main'), 'the push');
  for (const command of ['git ls-remote --help', 'git ls-remote origin --help', 'git ls-remote -h', 'git ls-remote --get-url origin']) {
    allowed(await s.bash(command), command);
    assert.equal((await s.run()).unverified, true, command);
  }
  // With a remote named, git takes `-h` as `--heads`: a read.
  allowed(await s.bash('git ls-remote -h origin main'), 'the heads of the remote');
  assert.equal((await s.run()).unverified, false);
});

test('a check that a literal true or false in front of it keeps from running clears nothing', async (t) => {
  const s = await session(t);
  allowed(await s.bash(START), 'the OPS start');
  const [push, read] = ['git push origin main', 'git ls-remote origin main'];
  const [restart, health] = ['systemctl restart nginx', 'curl -fsS http://localhost/health'];
  for (const [change, check] of [[push, read], [push, health], [restart, health], [restart, `bash -c "${health}"`]]) {
    for (const line of [`false && ${check}`, `true || ${check}`, `: || ${check}`, `false && echo x && ${check}`, `true || echo x | ${check}`,
      `echo x; false && ${check}`, `echo x || true || ${check}`, `false &&\n${check}`, `true || # c\n\n${check}`]) {
      allowed(await s.bash(change), change);
      allowed(await s.bash(line), line);
      assert.equal((await s.run()).unverified, true, `${change}; then ${line}`);
      allowed(await s.bash(`${change}; ${line}`), 'the same on one line');
      assert.equal((await s.run()).unverified, true, `on one line: ${change}; ${line}`);
    }
    for (const line of [`true && ${check}`, `false || ${check}`, `false; ${check}`, `true; ${check}`, `false && echo x || ${check}`, `true || echo x && ${check}`, `echo x || ${check}`, `echo x && true || ${check}`, `true ||\nfalse && ${check}`, `false ||\n${check}`]) {
      allowed(await s.bash(change), change);
      allowed(await s.bash(line), line);
      assert.equal((await s.run()).unverified, false, `${change}; then ${line}`);
    }
  }
  // A change behind one still counts as a change.
  allowed(await s.bash(`false && ${restart}`), 'a restart behind false');
  assert.equal((await s.run()).unverified, true);
});

// INVARIANT: the shell ignores a line break after `&&`, `||` or `|`, with only blanks and comments between, so it writes no
// mark of its own and every reader of the marks answers as for the line without it.
const BREAKS = ['\n', ' \n\n', ' # c\n', ' \\\n \n\t# c; d\n\n'];
/** The line with each break put after each of its `&&`, `||` and `|` in turn, and after all of them. */
function broken(line) {
  const ends = [...line.matchAll(/ (?:&&|\|\||\|)(?= )/g)].map((match) => match.index + match[0].length);
  assert.ok(ends.length > 0, `setup: ${line} has an operator`);
  const at = (places, text) => places.reduceRight((out, end) => out.slice(0, end) + text + out.slice(end), line);
  return BREAKS.flatMap((text) => [...ends.map((end) => at([end], text)), at(ends, text)]);
}

test('a line break after an operator writes no mark of its own', () => {
  for (const line of ['a && b', 'a || b', 'a | b', 'a && b || c | d; e', 'cd x && a & b', '( a && b ) || c', '{ a | b; } && c', 'if a && b; then c; fi',
    'set -o pipefail; a | b', 'a && ( b )', 'a > x && b 2>&1 | c', 'while a || b; do c; done', 'echo $(a && b | c) && d']) {
    const joins = [];
    const commands = shellCommands(line, { redirects: true, joins, hoist: 1 });
    for (const variant of broken(line)) {
      assert.deepEqual(joinedCommands(variant), joinedCommands(line), JSON.stringify(variant));
      const inner = [];
      assert.deepEqual(shellCommands(variant, { redirects: true, joins: inner, hoist: 1 }), commands, JSON.stringify(variant));
      assert.deepEqual(inner, joins, `with its substitutions: ${JSON.stringify(variant)}`);
    }
  }
  // The break after the operator is on the line that opened the heredoc: the body stands between it and the next command.
  assert.deepEqual(joinedCommands('cat <<EOF &&\nbody\nEOF\nnext').joins, joinedCommands('cat && next').joins);
  // Anything else after the operator ends its hold: a break there separates, even where no command was kept.
  for (const line of ['a && b\nc', 'a && (( 1 ))\nb', 'a && <<EOF\nx\nEOF\nb', 'a; \nb', 'a &\nb', 'a && (\nb )']) {
    assert.equal(joinedCommands(line).joins.some(({ op }) => op === ';'), true, JSON.stringify(line));
  }
});

test('a line break after an operator changes no reading of a line', async (t) => {
  const facts = (hook_event_name, command) => normalizePayload({
    hook_event_name, session_id: 's', cwd: '/Users/x/proj', tool_name: 'Bash', tool_input: { command }, tool_response: { stdout: '', stderr: '', interrupted: false }, tool_use_id: 'x',
  }, { project: '/Users/x/proj', root: '/Users/x/proj', home: '/Users/x', env: {} });
  // A passed test: the line's status is the suite's.
  for (const [line, passed] of [['npm test && echo ok', true], ['cd x && npm test', true], ['set -o pipefail; npm test | tail -5', true], ['npm test | tail -5', false], ['npm test || true', false]]) {
    for (const variant of [line, ...broken(line)]) assert.equal(facts('PostToolUse', variant).passed, passed, JSON.stringify(variant));
  }
  // What stands between the operator and the break is a command, though none is kept for it: the last line's status counts.
  for (const line of ['npm test && (( 1 ))\ntrue', 'npm test && <<EOF\nx\nEOF\ntrue']) assert.notEqual(facts('PostToolUse', line).passed, true, JSON.stringify(line));
  // Where the line stands: the list a lone `&` sends to the background ends its directory move.
  for (const [line, placed] of [
    ['cd x && echo 1 > a.mjs & echo 2 > b.mjs', 'echo 1 > x/a.mjs; echo 2 > b.mjs'],
    ['cd x && echo 1 > a.mjs; echo 2 > b.mjs', 'echo 1 > x/a.mjs; echo 2 > x/b.mjs'],
  ]) {
    const { writes } = facts('PreToolUse', placed);
    assert.equal(writes.length, 2, 'setup: both files are read');
    for (const variant of [line, ...broken(line)]) assert.deepEqual(facts('PreToolUse', variant).writes, writes, JSON.stringify(variant));
  }
  // Whether an OPS run still owes a check.
  const s = await session(t);
  allowed(await s.bash(START), 'the OPS start');
  const [restart, health] = ['systemctl restart nginx', 'curl -fsS http://localhost/health'];
  for (const [line, unverified] of [[`true || false && ${health}`, false], [`false && ${health}`, true], [`true || echo x | ${health}`, true], [`false || ${health}`, false], [`echo x | ${health}`, false]]) {
    for (const variant of [line, ...broken(line)]) {
      allowed(await s.bash(restart), restart);
      allowed(await s.bash(variant), variant);
      assert.equal((await s.run()).unverified, unverified, JSON.stringify(variant));
    }
  }
});

// The negative side of the same table: every blank of JavaScript's `\s` that is none to the shell is part of a word there.
const ODD_BLANKS = Array.from({ length: 0x10000 }, (_, code) => String.fromCharCode(code)).filter((char) => /\s/.test(char) && !' \t\n'.includes(char));
const passedBy = (command) => normalizePayload({
  hook_event_name: 'PostToolUse', session_id: 's', cwd: '/Users/x/proj', tool_name: 'Bash', tool_input: { command }, tool_response: { stdout: '', stderr: '', interrupted: false }, tool_use_id: 'x',
}, { project: '/Users/x/proj', root: '/Users/x/proj', home: '/Users/x', env: {} }).passed;

test('only a space, a tab, a line feed, a comment and an escaped line feed keep an operator waiting', async (t) => {
  assert.ok(ODD_BLANKS.length >= 22 && ODD_BLANKS.includes('\r') && ODD_BLANKS.includes('\ufeff'), 'setup: the characters');
  const s = await session(t);
  allowed(await s.bash(START), 'the OPS start');
  const [restart, health] = ['systemctl restart nginx', 'curl -fsS http://localhost/health'];
  for (const text of [...ODD_BLANKS, ' \r', '\n\r', '\\\r', '\\ ', '""', "''", '$@', '${*}', '>x', '2>&1', '{}', '!', '(( 1 ))', '<<EOF\nx\nEOF', ';', '&']) {
    const what = JSON.stringify(text);
    for (const op of ['&&', '||', '|']) assert.equal(joinedCommands(`a ${op}${text}\nb`).joins.some(({ op: mark }) => mark === ';'), true, `${op} ${what}`);
    assert.notEqual(passedBy(`npm test && ${text}\n true`), true, `a passed test: ${what}`);
    allowed(await s.bash(restart), restart);
    allowed(await s.bash(`true || ${text}\nfalse && ${health}`), what);
    assert.equal((await s.run()).unverified, true, `an OPS check: ${what}`);
  }
  for (const text of ['', ' \t', '\n \t\n', '# c\r', ' # c\r', '#', '\\\n', ' \\\n# c \\']) {
    for (const op of ['&&', '||', '|']) assert.deepEqual(joinedCommands(`a ${op}${text}\nb`), joinedCommands(`a ${op} b`), `${op} ${JSON.stringify(text)}`);
  }
});

// INVARIANT: a `#` starts a comment only where a word may start: at the start of the text, or after a blank of the shell or an
// operator, with any escaped line feeds between.
test('a # glued to what stands before it starts no comment', () => {
  for (const text of [...ODD_BLANKS.flatMap((char) => [char, ` ${char}`, `${char}\\\n`]), '$@', '${*}', '2>&1', '}', '{', '{}', '""']) {
    assert.notEqual(passedBy(`npm test x ${text}# || true`), true, JSON.stringify(text));
  }
  for (const line of ['npm test # || true', 'npm test\t# || true', 'npm test \\\n# || true', 'npm test \\\n\\\n# || true', 'npm test 2>&1 # || true', '# a \\\n# b || true\nnpm test',
    'npm test x\\\\\n# || true', '(npm test)# || true', '#\r|| true\nnpm test']) assert.equal(passedBy(line), true, JSON.stringify(line));
});

test('a blank that is none to the shell neither ends a heredoc delimiter nor opens or closes a [[ test', async (t) => {
  for (const char of ODD_BLANKS) {
    for (const line of [
      // The body goes on to a line `EOF<char>` that never comes: the test is only printed.
      `cat <<EOF${char}\nx\nEOF\nnpm test`, `cat <<${char}EOF\nx\nEOF\nnpm test`, `cat <<'EOF'${char}\nx\nEOF\nnpm test`, `cat <<${char}"EOF"\nx\nEOF\nnpm test`,
      // `[[<char>x` is a command that fails, and `<char>]]` and `]]<char>` are operands.
      `npm test && [[${char} x || true ]]`, `[[ a${char}]] || pytest ]]`, `[[ a == ]]${char} || pytest ]]`,
    ]) assert.notEqual(passedBy(line), true, JSON.stringify(line));
    assert.equal(passedBy(`cat <<EOF${char}\nx\nEOF${char}\nnpm test`), true, `its own delimiter ends it: ${JSON.stringify(char)}`);
  }
  const s = await session(t);
  allowed(await s.bash(START), 'the OPS start');
  const [restart, health] = ['systemctl restart nginx', 'curl -fsS http://localhost/health'];
  for (const line of [`cat <<EOF\r\nx\nEOF\n${health}`, `echo "$(cat <<EOF\r\nx\nEOF\n${health}\nEOF\r\n)"`]) {
    allowed(await s.bash(restart), restart);
    allowed(await s.bash(line), JSON.stringify(line));
    assert.equal((await s.run()).unverified, true, JSON.stringify(line));
  }
});

// INVARIANT: the body of a heredoc is never read as commands, whatever its delimiter. Opener, end line, and whether the shell
// expands the body; each row was run in bash 3.2 and zsh 5.9 (a line after the end line ran there, the body did not).
const HEREDOCS = [
  ['<<EOF', 'EOF', true], ["<<'EOF'", 'EOF', false], ['<<"EOF"', 'EOF', false], ['<<-EOF', '\tEOF', true],
  ['<<\\EOF', 'EOF', false], ['<<E\\OF', 'EOF', false], ['<<1', '1', true], ['<<"E F"', 'E F', false], ["<<'E F'", 'E F', false],
  ['<<EOF-1', 'EOF-1', true], ['<<-\\EOF', '\tEOF', false], ['<<E"O"F', 'EOF', false],
  ["<<$'EOF'", 'EOF', false], ["<<$'E\\tF'", 'E\tF', false], ["<<''", '', false], ['<<{a,b}', '{a,b}', true], ['<<!', '!', true], ['<<~/x', '~/x', true],
  ['<<E#F', 'E#F', true], ['<<\\#E', '#E', false], ['<<E=1', 'E=1', true], ['<<*', '*', true], ['<<E\\ F', 'E F', false], ['<<E\\;F', 'E;F', false], ['<<E\\\\', 'E\\', false],
  ['<<E\\\nOF', 'EOF', true], ['<<\\\nEOF', 'EOF', true], ['<<- \\\n EOF', '\tEOF', true], ['<<"E\\OF"', 'E\\OF', false], ['<<"E\\"F"', 'E"F', false], ['<<"E\\$F"', 'E$F', false],
  ["<<'E$F'", 'E$F', false], ["<<'E`F'", 'E`F', false], ['<<E\\$F', 'E$F', false], ['<<"E\\\nF"', 'EF', false],
];
// The reader cannot tell these: a `$` or a backtick the shells may read apart, an open quote, no delimiter at all, an operator
// split by an escaped line feed, a tab that `<<-` takes away in one shell only.
const UNTOLD_HEREDOCS = [['<<$X', '$X'], ['<<E$F', 'E$F'], ['<<"E$F"', 'E$F'], ['<<`x`', '`x`'], ['<<$"EOF"', 'EOF'], ['<<$"EOF"', '$EOF'], ['<<"EOF', 'EOF'], ["<<'EOF", 'EOF'], ['<<', 'EOF'],
  ['<<#E', '#E'], ['<\\\n<EOF', 'EOF'], ['<<\\\n-EOF', '\tEOF'], ["<<-'\tE'", 'E'], ["<<'E\nF'", 'F'], ['<<+(a)', '+(a)']];

test('no heredoc body is read as commands, and what follows its end line is, whatever its delimiter', async (t) => {
  const s = await session(t);
  allowed(await s.bash(START), 'the OPS start');
  const [restart, health] = ['systemctl restart nginx', 'curl -fsS http://localhost/health'];
  const unverified = async (line) => {
    allowed(await s.bash(restart), restart);
    allowed(await s.bash(line), JSON.stringify(line));
    return (await s.run()).unverified;
  };
  const programs = (line) => joinedCommands(line).commands.map((words) => words[0]);
  for (const [opener, end, expands] of HEREDOCS) {
    const what = JSON.stringify(opener);
    for (const [open, close] of [[`cat ${opener}`, end], [`cat ${opener} <<'Z Z'`, `${end}\nx\nZ Z`], [`cat <<\\Z ${opener}`, `x\nZ\nx\n${end}`]]) {
      // The body, with the end line and without it.
      for (const line of [`${open}\nnpm test\n${close}`, `${open}\nnpm test`]) assert.notEqual(passedBy(line), true, JSON.stringify(line));
      for (const line of [`${open}\n${health}\n${close}`, `${open}\n${health}`, `echo "$(${open}\n)"\n${health}\n${close}\n)"`]) assert.equal(await unverified(line), true, JSON.stringify(line));
      assert.deepEqual(programs(`${open}\nrm x\n${close}\nls`), ['cat', 'ls'], what);
      // What follows the end line.
      assert.equal(passedBy(`${open}\nx\n${close}\nnpm test`), true, `a test after ${JSON.stringify(open)}`);
      assert.equal(await unverified(`${open}\nx\n${close}\n${health}`), false, `a check after ${JSON.stringify(open)}`);
      assert.equal(await unverified(`${health} "$(${open}\nx )"\n${close}\n)"`), false, `a check around ${JSON.stringify(open)}`);
    }
    // A line feed escaped in a body the shell expands joins two lines of it: neither half is the end line.
    const joined = `cat ${opener}\nx\\\n${end.trim()}\nnpm test`;
    assert.equal(passedBy(joined) === true, !expands, JSON.stringify(joined));
    const bodies = [];
    const substitutions = [];
    shellCommands(`cat ${opener}\n$\\\n(x)\n${end}\nls`, { bodies, substitutions });
    assert.deepEqual([bodies, substitutions], [['$\\\n(x)\n'], expands ? [null] : []], `the body of ${what}`);
  }
  assert.equal(passedBy('cat <<EOF\nEO\\\nF\nnpm test'), true, 'the two halves of the end line');
  assert.equal(passedBy('cat <<EOF\nx\\\\\nEOF\nnpm test'), true, 'an escaped backslash joins nothing');
});

test('a heredoc body in a quoted substitution is no command either, a quote in it included', () => {
  const dispatch = 'llm-orchestrator dispatch --task-type BUG_FIX --phase implement --role backend-fixer';
  const message = (opener, end) => `git commit -m "$(cat ${opener}\nsay "a\n${dispatch}\nb"\n${end}\n)"`;
  for (const [line, what] of [...HEREDOCS.map(([opener, end]) => [message(opener, end), opener]), [`git commit -m "\`cat <<EOF\nsay "a\n${dispatch}\nb"\nEOF\n\`"`, 'in backticks']]) {
    for (const options of [{ drop: true }, { redirects: true, joins: [] }, { redirects: true, hoist: 1 }, { redirects: true, substitutions: [] }]) {
      const found = shellCommands(`${line}\nls`, options).map(([word]) => word);
      assert.deepEqual(found.filter((word) => word !== 'cat' && !word.startsWith('`')), ['git', 'ls'], `${what} ${JSON.stringify(Object.keys(options))}`);
    }
    assert.equal(parseRoutingCalls(line).spend, 0, `no dispatch is counted: ${what}`);
    assert.equal(parseRoutingCalls(`${line}\n${dispatch}`).spend, 1, `the one after it is: ${what}`);
  }
  // A quote in a comment of the substitution opens nothing, so nothing after it is taken for quoted text.
  for (const line of ["echo $(true # it's\n)", "echo $(true a\\\\ # it's\n)", `echo "$(true # it's\n)"`, `echo "$(true;# '\n)"`]) {
    assert.equal(parseRoutingCalls(`${line}\n${dispatch}; echo "'"`).spend, 1, line);
    for (const options of [{ redirects: true, hoist: 1 }, { redirects: true, substitutions: [] }]) assert.ok(shellCommands(`${line}\nrm x; echo "'"`, options).some((words) => words.join(' ') === 'rm x'), line);
  }
  // `#` inside a word, a count or a base is no comment.
  for (const line of ['echo "$(echo a#b)"', 'echo "$(echo \\ #b)"', 'echo "$(echo ${#x} $#)"', 'echo "$(( 16#ff ))"']) assert.equal(parseRoutingCalls(`${line}; ${dispatch}`).spend, 1, line);
});

test('a heredoc whose delimiter cannot be told credits nothing and hides nothing', async (t) => {
  const s = await session(t);
  allowed(await s.bash(START), 'the OPS start');
  const [restart, health] = ['systemctl restart nginx', 'curl -fsS http://localhost/health'];
  for (const [opener, end] of UNTOLD_HEREDOCS) {
    for (const [line, check] of [[`cat ${opener}\n`, ''], [`cat ${opener}\n`, `\n${end}`], [`cat ${opener}\n${end}\n`, ''], [`echo "$(cat ${opener}\n)"\n`, `\n${end}\n)"`]]) {
      assert.notEqual(passedBy(`${line}npm test${check}`), true, JSON.stringify(line));
      allowed(await s.bash(restart), restart);
      // Two are refused for what they are without a heredoc too: an end line in backticks, read as a command, runs what
      // `x` prints, and a single quote left open in a substitution never closes it.
      const verdict = await s.bash(`${line}${health}${check}`);
      if ((end === '`x`' && `${line}${check}`.includes(`\n${end}`)) || (opener === "<<'EOF" && line.startsWith('echo'))) refused(verdict, JSON.stringify(line), /FEATURE/);
      else allowed(verdict, JSON.stringify(line));
      assert.equal((await s.run()).unverified, true, `an OPS check: ${JSON.stringify(line)}`);
      const [joins, substitutions] = [[], []];
      assert.equal(shellCommands(`${line}npm test${check}`, { redirects: true, joins }).at(-1)[0], '(untold)', JSON.stringify(line));
      shellCommands(`${line}ls`, { redirects: true, substitutions });
      assert.ok(substitutions.includes(null), `held as a substitution that cannot be read: ${JSON.stringify(line)}`);
      const calls = shellCommands(`${line}npm test`, { drop: true });
      assert.equal(calls.at(-1)[0], '(untold)', `the calls of the CLI: ${JSON.stringify(line)}`);
      assert.ok(calls.some((words) => words.join(' ') === 'npm test'), `a call after it is in sight: ${JSON.stringify(line)}`);
    }
    assert.ok(joinedCommands(`cat ${opener}\n${end}\nrm x`).commands.some((words) => words.join(' ') === 'rm x'), opener);
  }
});

// INVARIANT: after a heredoc whose delimiter cannot be told, a reader that holds something back still sees every later command,
// and a reader that credits something credits nothing. The body may hold what hides the lines after it from one reading of the
// whole text: an open quote, substitution or expansion, a heredoc, a redirect with no target.
const HIDING_BODIES = ['x', "it's", 'say "a', 'cat <<EOF', 'x >', 'x > ; y', 'a $(b', 'a ${b', 'a `b', '((', 'a[', 'x \\\\'];
const untoldLines = (call) => [
  ...HIDING_BODIES.flatMap((body) => [`cat <<$X\n${body}\n$X\n${call}`, `echo "$(cat <<$X\n${body}\n$X\n)"\n${call}`]),
  ...UNTOLD_HEREDOCS.map(([opener, end]) => `cat ${opener}\nit's\n${end}\n${call}`),
  `cat <<$X\nit's\n$X\n${call.replace(' ', ' \\\n ')}`,
];
const toolEvent = (command, extra = {}) => normalizePayload({
  hook_event_name: 'PreToolUse', session_id: 's', cwd: '/Users/x/proj', tool_name: 'Bash', tool_input: { command }, tool_use_id: 'x', ...extra,
}, { project: '/Users/x/proj', root: '/Users/x/proj', home: '/Users/x', env: {} });

test('a call after a heredoc whose delimiter cannot be told is still held', () => {
  const accepts = (event) => String(event.autoInstallAction).startsWith('accept');
  const held = [
    ['llm-orchestrator tools accept-auto-install', accepts],
    ['node /x/bin/tools.mjs accept-auto-install', accepts],
    ['llm-orchestrator tools install x', (event) => event.installWithoutYes],
    ['llm-orchestrator e2e --answer no', (event) => event.e2eAnswer],
    ['node /x/bin/e2e.mjs --answer yes', (event) => event.e2eAnswer],
    ['llm-orchestrator run close', (event) => event.runs.some(({ action }) => action === 'close')],
    ['llm-orchestrator todo add x', (event) => event.unkeyedAdd?.name === 'todo add'],
    ['llm-orchestrator tools skip review --reason x', (event) => event.skippedChecks.includes('review')],
    ['llm-orchestrator strategy advisor --run', (event) => event.routing.advisor === 1],
    ['llm-orchestrator run start --light --type FEATURE', (event) => event.lightFeature],
    ['llm-orchestrator dispatch --task-type FEATURE --phase build --role backend-fixer --area auth', (event) => event.routing.areas?.includes('auth')],
  ];
  for (const [call, holds] of held) {
    assert.equal(Boolean(holds(toolEvent(call))), true, `setup: ${call}`);
    for (const line of untoldLines(call)) assert.equal(Boolean(holds(toolEvent(line))), true, JSON.stringify(line));
    // The shell stops at a syntax error: nothing after it runs, so nothing is there to hold.
    for (const line of [`cat >\n${call}`, `cat > ; cat <<$X\nx\n$X\n${call}`]) assert.equal(Boolean(holds(toolEvent(line))), false, JSON.stringify(line));
  }
  for (const line of untoldLines('llm-orchestrator tools install x --yes')) assert.equal(toolEvent(line).installWithoutYes, false, JSON.stringify(line));
});

test('a call beside a heredoc whose delimiter cannot be told is not credited', () => {
  const dispatch = 'llm-orchestrator dispatch --task-type BUG_FIX --phase implement --role backend-fixer --area none';
  const credited = [
    [dispatch, ({ routing }) => routing.route + routing.decide + routing.spend > 0 || routing.phases?.length > 0],
    [dispatch, (event) => event.routed.length > 0 || event.routedWithArea.length > 0 || event.dispatchRefusal === null],
    ['llm-orchestrator budget spend --area none', (event) => event.routing.spend > 0 || event.routed.length > 0],
    ['llm-orchestrator route --complexity SIMPLE --complexity-reason small', ({ routing }) => routing.route > 0 || routing.complexity_reasoned === true],
    ['llm-orchestrator strategy decide', (event) => event.routing.decide > 0],
    ['llm-orchestrator strategy add --task-type BUG_FIX', (event) => event.routing.capture > 0],
    ['llm-orchestrator strategy explored --task-type BUG_FIX --phase implement --result same', (event) => event.routing.explored > 0],
    ['llm-orchestrator tools skip review --reason x', (event) => event.waivedChecks?.length > 0],
    ['llm-orchestrator tools skip systematic-debugging --reason x', (event) => event.skipsDebugging],
    ['llm-orchestrator e2e --answer no', (event) => event.e2eAnswerValue !== null],
    [START, (event) => event.runs.length > 0 || event.run !== null],
    ['llm-orchestrator tools accept-auto-install', (event) => event.autoInstallAction === 'accept'],
    ['llm-orchestrator status', (event) => event.orchestratorCall],
  ];
  for (const [call, credits] of credited) {
    assert.equal(Boolean(credits(toolEvent(call))), true, `setup: ${call}`);
    for (const line of [...untoldLines(call), `${call}\ncat <<$X\nx\n$X`]) assert.equal(Boolean(credits(toolEvent(line))), false, JSON.stringify(line));
  }
  // The check of a reviewer, which its review waits for.
  const checks = (line) => toolEvent(line, { agent_id: 'r1', agent_type: 'llm-orchestrator:code-reviewer' }).check;
  assert.equal(checks('npm test'), true);
  for (const line of [...untoldLines('npm test'), 'npm test\ncat <<$X\nx\n$X', 'bash -c \'cat <<$X\nx\n$X\nnpm test\'']) assert.equal(checks(line), false, JSON.stringify(line));
  // A session key the body may only name is not one the shell has set; one in front of the call is.
  for (const key of ['CLAUDE_CODE_SESSION_ID=a', 'export CLAUDE_CODE_SESSION_ID=a']) {
    assert.equal(toolEvent(`${key}\nllm-orchestrator todo add x`).unkeyedAdd, null, `setup: ${key}`);
    assert.equal(toolEvent(`cat <<$X\n${key}\n$X\nllm-orchestrator todo add x`).unkeyedAdd?.name, 'todo add', key);
  }
  assert.equal(toolEvent('cat <<$X\nx\n$X\nCLAUDE_CODE_SESSION_ID=a llm-orchestrator todo add x').unkeyedAdd, null);
});

test("the user's consent is neither passed nor used up by a line whose heredoc cannot be told", async (t) => {
  const s = await session(t);
  const accept = 'llm-orchestrator tools accept-auto-install';
  const label = 'Yes, and from now on (accept-auto-install)';
  const asked = { questions: [{ question: 'Install without asking?', options: [{ label }, { label: 'No' }] }] };
  const saved = async () => JSON.parse(await readFile(join(s.project, '.orchestrator-run', 'sessions', 's1.json'), 'utf8'));
  allowed(await s.bash(START), 'the OPS start');
  for (const line of untoldLines(accept)) refused(await s.bash(line), JSON.stringify(line), /accept-auto-install/);
  await s.send('PostToolUse', { tool_name: 'AskUserQuestion', tool_input: asked, tool_response: { ...asked, answers: { [asked.questions[0].question]: label } }, tool_use_id: 'ask' });
  refused(await s.bash(untoldLines(accept)[0]), 'the choice made, on a line that cannot be told', /accept-auto-install[\s\S]*only command/);
  assert.equal((await saved()).auto_install_accepted, undefined);
  allowed(await s.bash(accept), 'the call by itself');
  assert.ok((await saved()).auto_install_accepted);
  for (const line of untoldLines('llm-orchestrator tools install x')) refused(await s.bash(line), JSON.stringify(line), /--yes/);
  allowed(await s.bash('systemctl restart nginx'), 'a change');
  for (const line of untoldLines('llm-orchestrator run close')) refused(await s.bash(line), JSON.stringify(line));
});

test('a waiver on a line whose heredoc cannot be told is held, and never recorded', async (t) => {
  const answered = { tool_name: 'AskUserQuestion', tool_input: { questions: [{ question: 'Skip the impact map and the e2e test?' }] }, tool_response: { answers: { 'Skip the impact map and the e2e test?': 'yes' } } };
  const agent = { agent_id: 'g1', agent_type: 'llm-orchestrator:general' };
  const deploy = 'llm-orchestrator run start --type DEPLOY --shards 1';
  const code = 'llm-orchestrator run start --type BUG_FIX --shards 2';
  for (const [start, ids, extra] of [[code, ['review', 'strategy', 'review_streak', 'impact'], {}], [code, ['review', 'review_streak'], agent], [deploy, ['impact', 'strategy'], {}]]) {
    for (const id of ids) {
      const s = await session(t, { request: 'fix the bug in the parser' });
      const skip = `llm-orchestrator tools skip ${id} --reason x`;
      const what = `${start} ${id} ${JSON.stringify(extra)}`;
      const waivers = async () => { const run = await s.run(); return [run.waived ?? [], run.streak_waived_at]; };
      allowed(await s.bash(start), start);
      if (extra.agent_id) await s.send('SubagentStart', extra);
      const before = await waivers();
      for (const line of untoldLines(skip)) refused(await s.bash(line, extra), `${what}: ${JSON.stringify(line)}`, /Skip refused/);
      await s.send('PostToolUse', answered);
      for (const line of untoldLines(skip)) {
        await s.bash(line, extra);
        assert.deepEqual(await waivers(), before, `${what}: ${JSON.stringify(line)}`);
      }
      allowed(await s.bash(skip, extra), what);
      assert.ok((await waivers())[0].includes(id), what);
    }
  }
  // Nor does it lift what the close on the same line is held for.
  for (const [type, ids] of [['BUG_FIX', ['review', 'delegation', 'impact', 'e2e']], ['DEPLOY', ['impact', 'e2e']]]) {
    const b = await dodBench(t);
    await b.open(type, { shards: 1 });
    await b.change('server/billing/invoice.mjs');
    await b.answer('Skip the impact map and the e2e test?');
    const both = [...ids.map((id) => `llm-orchestrator tools skip ${id} --reason x`), 'llm-orchestrator run close'].join('\n');
    for (const line of untoldLines(both)) assert.ok(refusal(await b.shell(line)), `${type}: ${JSON.stringify(line)}`);
    assert.equal(refusal(await b.shell(both)), null, `${type}: the same calls on a line that can be told`);
  }
});

// INVARIANT: whoever holds a call of this CLI back sees it wherever the shell of the line runs it; its text as data is no call.
const inShell = (call) => [
  `echo "$(${call})"`, `x=$(${call})`, `x="$(${call})"`, `echo "\`${call}\`"`, `bash -c '${call}'`, `sh -lc "true; ${call}"`,
  `echo "$(bash -c '${call}')"`, `bash -c 'echo "$(${call})"'`, `bash <<'EOF'\n${call}\nEOF`, `(( 2 > (1) )) && ${call}`,
  // Past the depth the inner scripts are read to: an open substitution splits the line at any depth.
  `echo $(echo $(echo $(echo $(${call}))))`,
];
const asText = (call) => [`echo '${call}'`, `echo '$(${call})'`, `true # ${call}`, `git commit -m "run ${call} first"`, `git commit -m '$(${call})'`, `cat <<'EOF'\n$(${call})\nEOF`];
const HELD_CALLS = [
  ['llm-orchestrator tools accept-auto-install', (event) => String(event.autoInstallAction).startsWith('accept')],
  ['node /x/bin/tools.mjs accept-auto-install', (event) => String(event.autoInstallAction).startsWith('accept')],
  ['llm-orchestrator tools install x', (event) => event.installWithoutYes],
  ['node /x/bin/tools.mjs install x', (event) => event.installWithoutYes],
  ['llm-orchestrator e2e --answer no', (event) => event.e2eAnswer],
  ['node /x/bin/e2e.mjs --answer yes', (event) => event.e2eAnswer],
  ['llm-orchestrator todo add x', (event) => event.unkeyedAdd?.name === 'todo add'],
  ['llm-orchestrator tools skip review --reason x', (event) => event.skippedChecks.includes('review')],
  ['llm-orchestrator strategy advisor --run', (event) => event.routing.advisor === 1],
  ['llm-orchestrator run start --light --type FEATURE', (event) => event.lightFeature],
  ['llm-orchestrator dispatch --task-type FEATURE --phase build --role backend-fixer --area auth', (event) => event.routing.areas?.includes('auth')],
];

test('a call that is held is seen wherever the shell of the line runs it, and its text as data is not', () => {
  for (const [call, holds] of HELD_CALLS) {
    for (const line of [call, ...inShell(call)]) assert.equal(Boolean(holds(toolEvent(line))), true, JSON.stringify(line));
    for (const line of asText(call)) assert.equal(Boolean(holds(toolEvent(line))), false, JSON.stringify(line));
  }
  for (const line of inShell('llm-orchestrator tools install x --yes')) assert.equal(toolEvent(line).installWithoutYes, false, JSON.stringify(line));
  // Seen for the hold only: what a quoted substitution runs is no credit, and no acceptance to store.
  const quoted = (call) => toolEvent(`echo "$(${call})"`);
  assert.deepEqual(quoted('llm-orchestrator tools skip review --reason x').waivedChecks, []);
  assert.equal(quoted('llm-orchestrator tools skip systematic-debugging --reason x').skipsDebugging, false);
  assert.equal(quoted('llm-orchestrator e2e --answer no').e2eAnswerValue, null);
  const paid = quoted('llm-orchestrator dispatch --task-type FEATURE --phase build --role backend-fixer --area auth');
  assert.deepEqual([paid.routed, paid.routing.spend, paid.routing.route, paid.routing.decide, paid.routing.phases, paid.dispatchRefusal], [[], 0, 0, 0, undefined, undefined]);
  assert.equal(quoted('llm-orchestrator strategy advisor --run').routing.decide, 0);
  for (const line of ['echo "$(llm-orchestrator tools accept-auto-install)"', "bash -c 'llm-orchestrator tools accept-auto-install'"]) assert.equal(toolEvent(line).autoInstallAction, 'accept_untold', line);
  assert.equal(toolEvent('x=$(llm-orchestrator tools accept-auto-install)').autoInstallAction, 'accept');
});

test('a `review record` makes the gate read the decisions wherever the shell of the line runs it', () => {
  const call = 'llm-orchestrator review record --verdict BLOCK --findings 1';
  // A line that also ends a child script says it on that event (`recorded`).
  const seen = (line) => { const event = toolEvent(line, { hook_event_name: 'PostToolUse', tool_response: {} }); return event.kind === 'review_recorded' || event.recorded === true; };
  for (const line of [call, ...inShell(call)]) assert.equal(seen(line), true, JSON.stringify(line));
  for (const line of asText(call)) assert.equal(seen(line), false, JSON.stringify(line));
});

test('a run opened or closed after an arithmetic comparison is seen', () => {
  const runs = (line) => toolEvent(line).runs.map((run) => run.action);
  for (const [call, action] of [['llm-orchestrator run close', 'close'], ['llm-orchestrator run start --type CONFIG --shards 1', 'start']]) {
    for (const line of [`(( 2 > (1) )) && ${call}`, `(( 2 > (1) ))\n${call}`, `if (( (3) > (1) )); then ${call}; fi`, `for ((i=0; 2 > (i); i++)); do ${call}; done`, `bash -c '(( 2 > (1) )) && ${call}'`,
      // Two subshells, and one in a group: commands, no arithmetic.
      `((true) || (${call}))`, `((${call}); (true))`, `( (${call}) )`]) assert.deepEqual(runs(line), [action], JSON.stringify(line));
    for (const line of [`(( 2 > (1) )) && echo '${call}'`, `(( 2 > )) && cat >\n${call}`]) assert.deepEqual(runs(line), [], JSON.stringify(line));
  }
});

test('a session key set on the line counts for a `todo add` the line runs in a substitution or a script', () => {
  const [add, key] = ['llm-orchestrator todo add x', 'CLAUDE_CODE_SESSION_ID=a'];
  for (const line of [`export ${key}\n${add}`, ...inShell(add).map((inner) => `export ${key}\n${inner}`), ...inShell(`${key} ${add}`)]) assert.equal(toolEvent(line).unkeyedAdd, null, JSON.stringify(line));
  assert.equal(toolEvent(`echo "$(export ${key})"\n${add}`).unkeyedAdd?.name, 'todo add', 'a substitution sets nothing for the line');
});

test('an adding or settling call beside a `run close` is seen wherever the shell of the line runs it', async (t) => {
  const add = 'LLM_ORCHESTRATOR_SESSION=s1 llm-orchestrator todo add --kind finding --source review --title x';
  const b = await dodBench(t);
  await b.openSmall(['--light', '--type', 'BUG_FIX']);
  b.todo('add', '--kind', 'task', '--source', 'user', '--title', 'a');
  b.todo('done', 't1', '--evidence', 'checked');
  for (const call of [add, 'llm-orchestrator todo done t1 --evidence x', 'llm-orchestrator todo drop t1 --reason x', 'llm-orchestrator todo handoff t1 --owner user']) {
    for (const line of inShell(call)) assert.match(refusal(await b.shell(`${line}\nllm-orchestrator run close`)) ?? '', /separate(ly)?\b/i, JSON.stringify(line));
    for (const line of asText(call)) {
      assert.equal(refusal(await b.shell(`${line}\nllm-orchestrator run close`)), null, JSON.stringify(line));
      await b.openSmall(['--light', '--type', 'BUG_FIX']);
    }
  }
  // Counted once: a settle the gate vouches for stays credited beside a substitution.
  assert.equal(refusal(await b.shell('llm-orchestrator todo done t1 --evidence "checked" && llm-orchestrator run close; echo "$(date)"')), null);
});

test("a reviewer's check on a line the shell cannot parse earns nothing", () => {
  const checks = (line) => toolEvent(line, { agent_id: 'r1', agent_type: 'llm-orchestrator:code-reviewer' }).check;
  for (const line of ['cat >\nnpm test', 'npm test\ncat >', 'npm test > ; true', "bash -c 'npm test\ncat >'"]) assert.equal(checks(line), false, JSON.stringify(line));
  for (const line of ['cat > x\nnpm test', 'npm test\ncat > x', 'npm test > out.log 2>&1; true', 'npm test > >(tee log)', 'npm test 2>&1 | tee x', 'node --test < <(true)', '[[ b > a ]] && npm test', '(( 2 > (1) )) && npm test', 'npm test > "$(mktemp)"', 'npm test > $(mktemp)', 'npm test &> /dev/null', "bash -c 'npm test > x'"]) assert.equal(checks(line), true, JSON.stringify(line));
});

test('a shift in arithmetic opens no heredoc', () => {
  for (const line of ['(( 1 << 2 ))', '(( a << b ))', 'echo $(( 1 << 2 ))', 'echo $(( a << "b"\n + 1 ))', '(( $(echo 1) << 2 ))', 'echo $[1<<2]', 'echo $[ 1 << 2 ]', 'a[1<<2]=5', 'for ((i=1; i << 2; i++)); do x; done', 'x=$(echo $[ 1 << 2 ])']) {
    for (const options of [{ redirects: true }, { redirects: true, hoist: 1 }, { redirects: true, substitutions: [] }]) {
      assert.ok(shellCommands(`${line}\nrm x`, options).some((words) => words.join(' ') === 'rm x'), `${JSON.stringify(line)} ${JSON.stringify(Object.keys(options))}`);
    }
  }
  const inner = [];
  shellCommands('echo $(( 1 << "2"\n + $(rm x) ))', { redirects: true, substitutions: inner });
  const nested = [];
  shellCommands(inner[0], { redirects: true, substitutions: nested });
  assert.ok(nested.includes('rm x') || nested.includes(null), 'what the arithmetic runs is still read');
  assert.deepEqual(joinedCommands('(( 1 << 2 )) && npm test'), joinedCommands('(( 1 + 2 )) && npm test'));
});

test('a change that xargs or find runs is a change of an OPS run', async (t) => {
  const s = await session(t);
  allowed(await s.bash(START), 'the OPS start');
  const [read, health] = ['git ls-remote origin main', 'curl -fsS http://localhost/health'];
  for (const command of ['echo main | xargs git push origin', 'echo main | sudo xargs -n 1 git push origin', 'cat branches | xargs -I{} git push origin {}', 'echo origin main | xargs env git push']) {
    allowed(await s.bash(command), command);
    assert.equal((await s.run()).unverified, true, command);
    refused(await s.close(), command, /git ls-remote/);
    allowed(await s.bash(read), 'the read of the remote');
    assert.equal((await s.run()).unverified, false, command);
  }
  for (const command of ['xargs systemctl restart x', 'echo nginx | xargs sudo systemctl restart', 'cat hosts | xargs -I{} ssh {} systemctl restart nginx', 'find units -name "*.unit" -exec systemctl restart nginx \\;',
    'echo x | xargs xargs systemctl restart']) {
    allowed(await s.bash(command), command);
    allowed(await s.bash(read), 'a read of the remote checks no restart');
    assert.equal((await s.run()).unverified, true, command);
    allowed(await s.bash(health), 'the check');
    assert.equal((await s.run()).unverified, false, command);
  }
  // What the call's own redirect writes is still read.
  for (const command of ['echo main | xargs git push origin > src/app.mjs', 'find /tmp/none -delete > src/app.mjs']) refused(await s.bash(command), command, /FEATURE/);
  for (const command of ['echo main | xargs git push --dry-run origin', 'echo nginx | xargs systemctl status', 'find . -name "*.md" -exec cat {} +', 'echo main | xargs git log']) {
    allowed(await s.bash(command), command);
    assert.equal((await s.run()).unverified, false, command);
  }
});

// ------------------------------------------------------------------ 14. the source refusal names an unread path
test('the source refusal says so when the target path could not be read from the code, and a literal path of the document passes', async (t) => {
  const s = await session(t);
  allowed(await s.bash(START), 'the OPS start');
  const unread = /target path could not be read from the code[\s\S]*literal path/i;
  const agent = { agent_id: 'g1', agent_type: 'llm-orchestrator:test-engineer' };
  await s.send('SubagentStart', agent);
  const computed = `node -e "const f = process.argv[1]; require('fs').writeFileSync(f, 'see src/app.mjs')" docs/NOTES.md`;
  for (const extra of [{}, agent]) {
    refused(await s.bash(computed, extra), 'a computed path beside the name of a source file', unread);
    for (const [command, what] of [
      [`node -e "require('fs').writeFileSync('src/app.mjs','x')"`, 'a source file by a literal path'],
      ['echo x > src/app.mjs', 'a redirect into a source file'],
      ['git apply fix.patch', 'a patch'],
      [`echo x > src/app.mjs; ${computed}`, 'a source file and a computed path'],
    ]) {
      const answer = await s.bash(command, extra);
      refused(answer, what, /FEATURE/);
      assert.doesNotMatch(reasonOf(answer), unread, what);
    }
    allowed(await s.bash(`node -e "require('fs').writeFileSync('docs/NOTES.md', 'see src/app.mjs')"`, extra), 'the literal path of the document');
  }
  refused(await s.edit(join(s.project, 'src', 'app.mjs')), 'an edit tool on a source file', /FEATURE/);
  // The line need not name a source file: a path the code computes may be one, and the text claims no more.
  const nothingNamed = await s.bash(`node -e "require('fs').writeFileSync(process.argv[1], 'x')" docs/NOTES.md`);
  refused(nothingNamed, 'a computed path, no source file named', unread);
  assert.doesNotMatch(reasonOf(nothingNamed), /which names such a file/);
  assert.match(reasonOf(nothingNamed), /may be such a file/);
});
