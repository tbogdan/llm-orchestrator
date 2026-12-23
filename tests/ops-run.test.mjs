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

import { handleHook, normalizePayload, readWithin } from '../lib/flow-gate.mjs';
import { skippableIds } from '../lib/tool-use.mjs';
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
test('a deeply nested ssh line still has its project write refused in a FEATURE main thread', async (t) => {
  const s = await session(t, { request: 'add a discount field to checkout' });
  allowed(await s.bash('llm-orchestrator run start --type FEATURE --shards 1'), 'the FEATURE start');
  // Bounded time, by a ratio a loaded machine does not upset: eight times the depth costs at most a few times as much
  // (the quickest of three calls each; at both depths the first remote line is already longer than REMOTE_LENGTH, 4000
  // characters, so the length cap stops the reading there and the depth cap of 4 is never reached), where a reading
  // that follows every ssh costs eight to sixty-four times as much. The line is read to its end, not cut by the reading
  // deadline: it is read once more through readWithin with 5 s (readEvent would cap that at READ_DEADLINE_MS), so a
  // loaded machine does not cut it.
  const line = (depth) => `${'ssh h '.repeat(depth)}true; sed -i s/a/b/ src/a.js`;
  const quickest = async (depth) => {
    let least = Infinity;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const started = performance.now();
      refused(await s.bash(line(depth)), `a write after ${depth} nested ssh`);
      least = Math.min(least, performance.now() - started);
    }
    return least;
  };
  const shallow = await quickest(750);
  const deep = await quickest(6000);
  assert.ok(deep < 5000, `${deep.toFixed(0)} ms for 6000 nested ssh`);
  assert.ok(deep / Math.max(shallow, 1) < 6, `${deep.toFixed(1)} ms for 6000 nested ssh against ${shallow.toFixed(1)} ms for 750`);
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
