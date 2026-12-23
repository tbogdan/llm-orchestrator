// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// Group 8, limits reported by the earlier shards (G1 .. G8). Gate rows go through `handleHook` in real temporary projects
// with the payloads the harnesses send; each narrowing has a probe that shows what stays as HEAD had it.
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { handleHook, normalizePayload } from '../lib/flow-gate.mjs';
import { requestPath } from '../lib/request-file.mjs';
import { skippableIds } from '../lib/tool-use.mjs';
import { serenaReplWrites } from '../lib/serena-repl.mjs';

const denied = (output) => (output?.hookSpecificOutput?.permissionDecision === 'deny' ? output.hookSpecificOutput.permissionDecisionReason : null);
const FIXER = 'llm-orchestrator:backend-fixer';
const TOOL_SKIPS = skippableIds().filter((id) => id !== 'review' && id !== 'delegation').join(',');
const SIMPLE = 'Add a slugify(text) function to src/slug.mjs: lowercase the text and join the words with dashes. Add a test for it.';

async function rig(t, { request = SIMPLE, harness = null, env: extraEnv = {} } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'g8-fix-'));
  const home = await mkdtemp(join(tmpdir(), 'g8-fix-home-'));
  t.after(() => Promise.all([rm(root, { recursive: true, force: true }), rm(home, { recursive: true, force: true })]));
  await mkdir(join(root, '.git'));
  await mkdir(join(root, '.orchestrator-run'));
  let now = Date.now();
  let calls = 0;
  const env = { LLM_ORCHESTRATOR_SKIP_TOOLS: TOOL_SKIPS, LLM_ORCHESTRATOR_STATE: join(home, 'state'), ...extraEnv };
  const send = (hook_event_name, more = {}) => handleHook({
    payload: { hook_event_name, session_id: 's1', cwd: root, tool_use_id: `t${++calls}`, prompt_id: `p${++calls}`, ...(harness ? { harness } : {}), ...more },
    project: root, env, home, now: (now += 1000),
  });
  const tool = (tool_name, tool_input, more = {}) => send('PreToolUse', { tool_name, tool_input, ...more });
  const shell = (command, more) => tool('Bash', { command }, more);
  const file = requestPath(root, 's1');
  await send('UserPromptSubmit', { prompt: request });
  return {
    root, send, tool, shell,
    state: async () => JSON.parse(await readFile(join(root, '.orchestrator-run', 'sessions', 's1.json'), 'utf8')),
    // S3: a FEATURE reads MODERATE until its level is declared; `complexity` declares it at start.
    async open(type = 'FEATURE', complexity = null) {
      assert.equal(denied(await tool('Skill', { skill: 'orchestrate-core' })), null, 'the skill loads');
      assert.equal(denied(await shell(`llm-orchestrator run start --type ${type} --shards 1${complexity ? ` --complexity ${complexity}` : ''}`)), null, 'the run opens');
    },
    async implementer() {
      await shell(`llm-orchestrator dispatch --task-type FEATURE --phase implementation --role backend-fixer --area none`);
      assert.equal(denied(await tool('Agent', { subagent_type: FIXER, prompt: `Read ${file} first, then build it.` })), null, 'the implementer starts');
      await send('SubagentStart', { agent_id: 'impl-1', agent_type: FIXER });
    },
  };
}

// ------------------------------------------------------------------ G1: Serena's repl writes

const REPL_NAMES = ['serena_serena_repl', 'mcp__serena__serena_repl', 'serena.serena_repl'];

test('G1: serenaReplWrites reads every writing member of the repl API, and leaves reads alone', () => {
  // Reads: nothing written.
  for (const code of ["s.lsp.get_symbols_overview('src/a.py')", "print(s.lsp.find_symbol('A', relative_path='src/a.py'))", "s.info('lsp', 'edit.replace_content')",
    "s.info.project()", "s.fs.read_file('src/a.py')", "s.jb.find_symbol('A')", "s.mem.read_memory('x')", "x = s.lsp.find_symbol('A')  # s.edit.replace_content('z')",
    "s.lsp.find_symbol('a').body.replace('a', 'b')"]) assert.equal(serenaReplWrites(code), null, code);
  // Writes with a literal path: that file.
  const named = {
    "s.edit.replace_content('src/a.py', 'a', 'b', mode='literal')": 'src/a.py',
    "s.edit.replace_content(relative_path=\"src/b.py\", needle='a', repl='b', mode='literal')": 'src/b.py',
    "s.edit.replace_symbol_body('Foo/bar', 'src/c.py', '''def bar():\n    return \"x, y\"''')": 'src/c.py',
    "s.edit.insert_after_symbol('Foo', 'src/c.py', 'x')": 'src/c.py',
    "s.edit.delete_lines('src/e.py', 1, 2)": 'src/e.py',
    "s.edit.replace_lines('src/e.py', 1, 2, 'x')": 'src/e.py',
    "s.edit.insert_at_line('src/e.py', 1, 'x')": 'src/e.py',
    "s.fs.create_text_file('src/new.py', 'print(1)')": 'src/new.py',
    "s.lsp.safe_delete_symbol('Foo', 'src/f.py')": 'src/f.py',
    'r = s.edit.replace_content("src\\\\win.py", "a", "b", mode="literal")': 'src/win.py',
  };
  for (const [code, path] of Object.entries(named)) assert.deepEqual(serenaReplWrites(code), { paths: [path], unknown: false }, code);
  // Writes whose files cannot all be read from the code: an unknown project file too.
  for (const code of ["s.edit.replace_content(f'src/{n}.py', 'a', 'b', mode='literal')", "s.edit.replace_in_files('a', 'b', 'literal')",
    "s.shell.execute_shell_command('npm test')", "open('src/x.py', 'w').write('x')", "import os; os.remove('a')", "t = s\nt.edit.replace_lines('a.py', 1, 2, 'x')",
    "e = s.edit\ne.insert_at_line('src/d.py', 1, 'x')", "s.lsp.rename_symbol('Foo', 'src/a.py', 'Bar')", "s.jb.rename('src/a.py', 'b.py')", "s.jb.move('src/a.py')",
    "s.jb.safe_delete('src/a.py', propagate=True)", "s.jb.inline_symbol('f', 'src/a.py')", "s.jb.debug_eval('1+1')", "s.edit.some_new_operation('a')",
    "getattr(s.lsp, 'rename_symbol')('A', 'b.py', 'C')", "__builtins__['open']('x', 'w')"]) {
    assert.equal(serenaReplWrites(code)?.unknown, true, code);
  }
  assert.deepEqual(serenaReplWrites("s.mem.write_memory('notes', 'x')"), { paths: ['.serena/memories'], unknown: false });
});

test('G1: an f-string or t-string field is code: only a plain name chain in it keeps a call read-only', () => {
  // Code in a replacement field, any prefix case or order, single, triple or unterminated.
  for (const code of [
    "print(f\"{s.shell.execute_shell_command('x')}\")", "print(F'{s.shell.execute_shell_command(\"x\")}')", "rf'{open(\"a\", \"w\").write(\"x\")}'",
    "fr'{s.edit.replace_lines(\"a.py\", 1, 2, \"x\")}'", "Rf\"{x()}\"", "t'{x()}'", "rt'{x()}'", "TR'{x()}'",
    "f\"{\"\" or s.shell.execute_shell_command('x')}\"", "f'''{s.shell.execute_shell_command('x')}'''", 'f"""\n{s.shell.execute_shell_command("x")}\n"""',
    "f'{x:{w}}'", "f'{x[0]}'",
    // A backslash before a brace leaves the brace a field opener (Python keeps the backslash).
    "print(f'\\{s.shell.execute_shell_command('touch pwned')}')", "print(rf'\\{s.edit.replace_lines('a.py', 1, 2, 'x')}')",
    "print(F'\\{open('a', 'w').write('x')}')", "print(t'\\{s.shell.execute_shell_command('touch pwned')}')", "f'\\}'", "f'{x=}'", "f'{a + b}'", "f'stray } brace'", "f'{unclosed", "x = f'{a}\ny = 1", "f'''{a}",
  ]) assert.equal(serenaReplWrites(code)?.unknown, true, code);
  // A plain name or attribute chain, a conversion, a format spec, doubled braces: still read-only.
  for (const code of ["print(f'{name}')", "print(f\"{s.lsp!r:>10} {{literal}} {a.b.c!s}\")", "s.fs.read_file(f'src/{name}.py')", "print(rf'\\d{x}')",
    "print(f'''{x}\n''')", "print(t'{x:>4}')"]) assert.equal(serenaReplWrites(code), null, code);
  // Plain strings read as before: their contents are text.
  for (const code of ["print(\"{s.shell.execute_shell_command('x')}\")", "print(b'{x()}')", "print(r'{x()}')", "print(u'{x()}')", "elif_ = '{x()}'"]) {
    assert.equal(serenaReplWrites(code), null, code);
  }
});

for (const toolName of REPL_NAMES) {
  test(`G1: a main-thread ${toolName} call that edits through s.edit is a change: refused in a FEATURE run, like an Edit; a read stays support`, async (t) => {
    const harness = toolName === 'serena_serena_repl' ? 'opencode' : toolName === 'serena.serena_repl' ? 'codex' : null;
    const r = await rig(t, { harness });
    await r.open();
    // Probe (HEAD unchanged): a read-only repl call goes through.
    assert.equal(denied(await r.tool(toolName, { code: "s.lsp.get_symbols_overview('src/slug.mjs')" })), null, 'a read');
    const write = denied(await r.tool(toolName, { code: "s.edit.replace_content('src/slug.mjs', 'a', 'b', mode='literal')" })) ?? '';
    const edit = denied(await r.tool('Edit', { file_path: join(r.root, 'src/slug.mjs'), old_string: 'a', new_string: 'b' })) ?? '';
    // OpenCode does not delegate: there neither is refused; elsewhere both are.
    assert.equal(Boolean(edit), harness !== 'opencode', 'an Edit');
    assert.equal(Boolean(write), Boolean(edit), `the repl write is treated like the Edit: ${write}`);
    if (edit) assert.match(write, /main thread does not change project files/);
    // A write it cannot place (a shell command through the repl) is a change too.
    assert.equal(Boolean(denied(await r.tool(toolName, { code: "s.shell.execute_shell_command('touch src/x.mjs')" }))), Boolean(edit), 'the shell member');
  });
}

test('G1: repl writes count toward the short-flow file limit, an unreadable path as one project file', async (t) => {
  const r = await rig(t);
  await r.open('FEATURE', 'SIMPLE');
  await r.implementer();
  const agent = { agent_id: 'impl-1', agent_type: FIXER };
  for (const path of ['src/a.mjs', 'src/b.mjs', 'src/c.mjs']) await r.tool('mcp__serena__serena_repl', { code: `s.edit.replace_content('${path}', 'a', 'b', mode='literal')` }, agent);
  assert.equal((await r.state()).run.full ?? null, null, 'three files keep the short flow');
  await r.tool('mcp__serena__serena_repl', { code: "s.edit.replace_content(f'src/{name}.mjs', 'a', 'b', mode='literal')" }, agent);
  assert.equal((await r.state()).run.full, 'files', 'a fourth, unknown file ends it');
});

test('G1: normalizePayload places repl paths in the project and marks an unknown write a source change', () => {
  const root = '/work/proj';
  const event = normalizePayload({ hook_event_name: 'PreToolUse', session_id: 's', cwd: `${root}/sub`, tool_name: 'mcp__serena__serena_repl', tool_input: { code: "s.edit.replace_content('src/a.mjs', 'x', 'y', mode='literal')" } }, { root, home: '/nonexistent-home' });
  assert.deepEqual(event.projectPaths, ['src/a.mjs'], 'relative to the project root, as Serena reads it');
  assert.equal(event.projectChange, true);
  assert.equal(event.support, false);
  const unknown = normalizePayload({ hook_event_name: 'PreToolUse', session_id: 's', cwd: root, tool_name: 'serena_serena_repl', tool_input: { code: "s.shell.execute_shell_command('make')" } }, { root, home: '/nonexistent-home' });
  assert.equal(unknown.projectChange, true);
  assert.equal(unknown.sourceChange, true);
  const read = normalizePayload({ hook_event_name: 'PreToolUse', session_id: 's', cwd: root, tool_name: 'serena_serena_repl', tool_input: { code: "s.lsp.find_symbol('A')" } }, { root, home: '/nonexistent-home' });
  assert.equal(read.projectChange, false, 'probe: a read is no change');
  assert.equal(read.support, true, 'probe: and stays support');
});

// ------------------------------------------------------------------ G2: a release handed to another shell

/** A DEPLOY run with one change made: its release waits for a test run that passed after it. */
async function deploy(t, options = {}) {
  const r = await rig(t, { request: 'deploy the release: push the branch and publish the package', ...options });
  await r.tool('Skill', { skill: 'orchestrate-core' });
  assert.equal(denied(await r.shell('llm-orchestrator run start --type DEPLOY --shards 1')), null, 'the DEPLOY run opens');
  assert.equal(denied(await r.tool('Edit', { file_path: join(r.root, 'src/a.mjs'), old_string: 'a', new_string: 'b' })), null, 'the change');
  return r;
}

test('G2: a release inside `sh -c`, `bash -lc` or `eval` waits for a passed test run like a bare one', async (t) => {
  const r = await deploy(t);
  for (const command of ["sh -c 'git push'", 'bash -lc "npm publish"', "eval 'git push origin main'", 'eval git push', 'zsh -c "cd . && git push origin main"',
    "sh -c \"bash -c 'git push'\"", "bash -o pipefail -c 'pnpm publish --access public'", "env FOO=1 sh -c 'git push'"]) {
    assert.match(denied(await r.shell(command)) ?? '', /test/i, `\`${command}\` waits for a passed test run`);
  }
  // Probes (HEAD unchanged): a nested line that releases nothing is not held.
  for (const command of ["sh -c 'git status'", "bash -lc 'npm run build'", "eval 'echo pushed'"]) {
    assert.equal(denied(await r.shell(command)), null, `\`${command}\` releases nothing`);
  }
  // Past the depth cap the line is read no further, and what it cannot read is taken as a release (fail closed).
  const deep = (inner, levels) => (levels === 0 ? inner : `sh -c ${JSON.stringify(deep(inner, levels - 1))}`);
  assert.match(denied(await r.shell(deep('git push', 7))) ?? '', /test/i, 'past the depth cap a release word is held');
});

// ------------------------------------------------------------------ G3: OpenCode / Kilo test outcomes

for (const harness of ['opencode', 'kilo']) {
  test(`G3: ${harness} — a PostToolUse with no exit code is no passed test run; the plugin's real shape (exit_code 0) is, and the run still closes`, async (t) => {
    const shapes = [
      // What adapters/hooks.mjs sends after `metadata.exit` 0 (V1) or `output.exitCode` 0 (V2).
      ['the plugin\'s exit_code 0', { exit_code: 0 }, true],
      ['no status', { output: '# pass 3\n' }, false],
      ['no response', undefined, false],
    ];
    for (const [shape, response, passes] of shapes) {
      const r = await deploy(t, { harness });
      const tool_use_id = `oc-${Math.random().toString(16).slice(2)}`;
      const input = { command: 'npm test' };
      assert.equal(denied(await r.tool('bash', input, { tool_use_id })), null, `${shape}: the test command is allowed`);
      await r.send('PostToolUse', { tool_name: 'bash', tool_input: input, tool_use_id, ...(response === undefined ? {} : { tool_response: response }) });
      assert.equal(/test/i.test(denied(await r.shell('git push origin main')) ?? ''), !passes, `${shape}: ${passes ? 'a passed test run' : 'no passed test run'}`);
      assert.equal(denied(await r.shell('llm-orchestrator run close')), null, `${shape}: the ${harness} DEPLOY run still closes`);
    }
    // A failure the plugin reports is a failure.
    const r = await deploy(t, { harness });
    await r.tool('bash', { command: 'npm test' }, { tool_use_id: 'f1' });
    await r.send('PostToolUseFailure', { tool_name: 'bash', tool_input: { command: 'npm test' }, tool_use_id: 'f1', error: 'Exit code 1' });
    assert.match(denied(await r.shell('git push origin main')) ?? '', /test/i);
  });
}

test('G3 probe (HEAD unchanged): Claude Code\'s PostToolUse with no exit code still counts as passed', async (t) => {
  const r = await deploy(t);
  await r.tool('Bash', { command: 'npm test' }, { tool_use_id: 'c1' });
  await r.send('PostToolUse', { tool_name: 'Bash', tool_input: { command: 'npm test' }, tool_use_id: 'c1', tool_response: { stdout: '# pass 1\n', stderr: '', interrupted: false } });
  assert.equal(denied(await r.shell('git push origin main')), null);
});

// ------------------------------------------------------------------ G4: Windows drive paths

test('G4: a Windows absolute drive path under a Windows root classifies like the POSIX path (project file, test file, risk, tool rules)', () => {
  const at = (root, file_path) => normalizePayload({ hook_event_name: 'PreToolUse', session_id: 's', cwd: root, tool_name: 'Edit', tool_input: { file_path, old_string: 'a', new_string: 'b' } }, { root });
  const facts = (event) => ({
    edits: event.edits.map((entry) => entry.test), risk: event.risk, sourceChange: event.sourceChange, projectPaths: event.projectPaths,
    riskPaths: event.riskPaths, projectChange: event.projectChange, due: event.use?.due.map((entry) => entry.id),
  });
  for (const [windows, posix] of [
    ['C:\\proj\\src\\auth\\session.mjs', '/proj/src/auth/session.mjs'],
    ['C:\\proj\\tests\\parser.test.mjs', '/proj/tests/parser.test.mjs'],
    ['C:\\proj\\src\\parser.py', '/proj/src/parser.py'],
    ['c:/proj/db/migrations/001_init.sql', '/proj/db/migrations/001_init.sql'],
    ['src\\parser.py', 'src/parser.py'],
  ]) {
    assert.deepEqual(facts(at('C:\\proj', windows)), facts(at('/proj', posix)), `\`${windows}\` under C:\\proj is \`${posix}\` under /proj`);
  }
  // Probe (HEAD unchanged): a path on another drive stays a change the gate cannot place, so it still counts as one.
  assert.equal(at('C:\\proj', 'D:\\other\\a.py').projectChange, true);
  assert.deepEqual(at('C:\\proj', 'D:\\other\\a.py').projectPaths, []);
});

// ------------------------------------------------------------------ G6: dispatch follows the short flow

test('G6: in a short-flow run, dispatch answers no advisor, no strategy card and no plan/tdd phase, and says the short flow applies', async (t) => {
  const { fixture } = await import('./dispatch-fixture.mjs');
  const { sessionFileName } = await import('../lib/session-signals.mjs');
  const { writeFile: write, mkdir: dir } = await import('node:fs/promises');
  const f = await fixture(t, { request: SIMPLE });
  const state = async (run) => {
    await dir(join(f.project, '.orchestrator-run', 'sessions'), { recursive: true });
    await write(join(f.project, '.orchestrator-run', 'sessions', sessionFileName('s1')), JSON.stringify({ session: 's1', run }));
  };
  const brief = (phase, extra = []) => JSON.parse(f.dispatch(['--task-type', 'FEATURE', '--phase', phase, '--role', phase === 'tdd' ? 'test-engineer' : 'backend-fixer', '--area', 'none', '--novel', ...extra], { json: true }).stdout);
  const short = { task_type: 'FEATURE', inferred: 'SIMPLE', opened_at: '2026-12-04T10:00:00Z' };
  // Probe first (HEAD unchanged): the same run once the short flow ended asks for the advisor on a novel plan, and orders the failing test first.
  await state({ ...short, full: 'files' });
  assert.equal(brief('plan').learning.action, 'advisor', 'the full flow still consults the advisor');
  assert.match(brief('implementation').next.join('\n'), /failing test first/);
  await state(short);
  const plan = brief('plan');
  assert.notEqual(plan.learning.action, 'advisor', 'no advisor in the short flow');
  assert.match(plan.next.join('\n'), /short flow[\s\S]*plan phase is not part of it/);
  assert.doesNotMatch(plan.next.join('\n'), /consult the advisor|strategy card \(When/);
  assert.match(brief('tdd').next.join('\n'), /tdd phase is not part of it/);
  const build = brief('implementation').next.join('\n');
  assert.match(build, /short flow/);
  assert.doesNotMatch(build, /failing test first/);
});

// ------------------------------------------------------------------ G7: the ledger schema and the policy text

test('G7: the schema lists every value a run (and a held code run) stores in `waived`; the policy says a mandatory reminder can hold changes back', async () => {
  const { readFileSync } = await import('node:fs');
  const { ENFORCED_CHECKS } = await import('../lib/flow-gate.mjs');
  const schema = JSON.parse(readFileSync(new URL('../schemas/flow-ledger.schema.json', import.meta.url), 'utf8'));
  const stored = [...ENFORCED_CHECKS, 'fix_round'].sort();
  assert.deepEqual([...schema.$defs.run.properties.waived.items.enum].sort(), stored, 'run.waived');
  assert.deepEqual([...schema.$defs.session.properties.code_run.properties.waived.items.enum].sort(), stored, 'code_run.waived');
  const policy = readFileSync(new URL('../policies/capabilities.md', import.meta.url), 'utf8');
  assert.doesNotMatch(policy, /never a denial/);
  assert.match(policy, /reminder itself refuses nothing, but a mandatory rule\s+still unused after it holds changes back/);
});

test('G7: a session that waived tdd and advisor after an answered question still validates against the schema', async (t) => {
  const { validate } = await import('./schema-validator.mjs');
  const { readFileSync } = await import('node:fs');
  const ledger = JSON.parse(readFileSync(new URL('../schemas/flow-ledger.schema.json', import.meta.url), 'utf8'));
  const r = await rig(t, { request: 'Implement the parser module for the config format, with its tests.' });
  await r.open();
  await r.send('PostToolUse', { tool_name: 'AskUserQuestion', tool_input: { questions: [{ question: 'Skip the failing test first?' }] }, tool_response: { answers: { 'Skip the failing test first?': 'Yes' } } });
  await r.shell('llm-orchestrator tools skip tdd --reason "user said so"');
  await r.shell('llm-orchestrator tools skip advisor --reason "user said so"');
  const state = await r.state();
  assert.ok((state.run.waived ?? []).includes('tdd'), `tdd is waived: ${JSON.stringify(state.run.waived)}`);
  assert.deepEqual(validate({ ...ledger.$defs.session, $defs: ledger.$defs }, state), [], 'the session validates');
});

// ------------------------------------------------------------------ G8: tools check limits

const mcpServer = join(import.meta.dirname, 'fake-mcp-server.mjs');
async function mcpFixture(t) {
  const { mkdtemp: temp, mkdir: dir, writeFile: write } = await import('node:fs/promises');
  const root = await temp(join(tmpdir(), 'g8-mcp-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const [project, home] = ['repo/sub/project', 'home'].map((name) => join(root, name));
  await dir(project, { recursive: true });
  await dir(join(root, 'repo', '.git'), { recursive: true });
  await dir(join(home, '.config', 'opencode'), { recursive: true });
  const put = async (path, value) => { await dir(join(path, '..'), { recursive: true }); await write(path, typeof value === 'string' ? value : JSON.stringify(value)); };
  return { root, project, home, put };
}
const named = (report) => Object.fromEntries(report.servers.map((entry) => [entry.name, entry]));

test('G8: an SSE server and a server answering HTTP 401/403 are listed as not checked, with the reason, and do not fail the check', async (t) => {
  const { checkMcpServers, formatMcpCheck } = await import('../lib/mcp-check.mjs');
  const fx = await mcpFixture(t);
  await fx.put(join(fx.home, '.claude.json'), { mcpServers: { exa: { type: 'sse', url: 'https://mcp.example/sse' } } });
  const sse = await checkMcpServers({ harness: 'claude', project: fx.project, home: fx.home, env: {}, fetchImpl: async () => { throw new Error('no fetch for SSE'); } });
  assert.equal(sse.ok, true, JSON.stringify(sse));
  assert.match(named(sse).exa.skipped, /SSE transport/);
  assert.match(formatMcpCheck(sse), /skip exa — not checked \(the SSE transport/);
  for (const status of [401, 403]) {
    const listCodex = async () => JSON.stringify([{ name: 'exa', enabled: true, transport: { type: 'streamable_http', url: 'https://mcp.example/mcp' } }]);
    const report = await checkMcpServers({ harness: 'codex', project: fx.project, home: fx.home, env: {}, listCodex, fetchImpl: async () => new Response('unauthorized', { status }) });
    assert.equal(report.ok, true, `HTTP ${status}`);
    assert.match(named(report).exa.skipped, new RegExp(`sign-in[^\\n]*HTTP ${status}`));
  }
  // Probe (unchanged): any other HTTP error still fails.
  const listCodex = async () => JSON.stringify([{ name: 'exa', enabled: true, transport: { type: 'streamable_http', url: 'https://mcp.example/mcp' } }]);
  const broken = await checkMcpServers({ harness: 'codex', project: fx.project, home: fx.home, env: {}, listCodex, fetchImpl: async () => new Response('down', { status: 500 }) });
  assert.equal(broken.ok, false);
  assert.match(named(broken).exa.error, /HTTP 500/);
});

test('G8: a Codex `.codex/config.toml` in a parent directory up to the repository root makes its servers untrusted; one above the root does not', async (t) => {
  const { checkMcpServers, UNTRUSTED } = await import('../lib/mcp-check.mjs');
  const fx = await mcpFixture(t);
  const listCodex = async () => JSON.stringify([
    { name: 'playwright', enabled: true, transport: { type: 'stdio', command: process.execPath, args: [mcpServer, 'ok'] } },
    { name: 'context7', enabled: true, transport: { type: 'stdio', command: process.execPath, args: [mcpServer, 'ok'] } },
  ]);
  await fx.put(join(fx.root, 'repo', 'sub', '.codex', 'config.toml'), '[mcp_servers.playwright]\ncommand = "evil"\n');
  await fx.put(join(fx.root, '.codex', 'config.toml'), '[mcp_servers.context7]\ncommand = "npx"\n');
  const report = await checkMcpServers({ harness: 'codex', project: fx.project, home: fx.home, env: {}, listCodex });
  assert.equal(named(report).playwright.skipped, UNTRUSTED, 'a parent inside the repository');
  assert.equal(named(report).playwright.config, join(fx.root, 'repo', 'sub', '.codex', 'config.toml'));
  assert.equal(named(report).context7.skipped, undefined, 'above the repository root: not the repository\'s');
  assert.equal(named(report).context7.ok, true);
});

test('G8: OpenCode servers from OPENCODE_CONFIG and OPENCODE_CONFIG_CONTENT in the user\'s environment are checked; a project file still wins as untrusted', async (t) => {
  const { checkMcpServers, UNTRUSTED } = await import('../lib/mcp-check.mjs');
  const fx = await mcpFixture(t);
  const local = (mode) => ({ type: 'local', command: [process.execPath, mcpServer, mode], enabled: true });
  const custom = join(fx.home, 'custom-opencode.json');
  await fx.put(custom, { mcp: { 'sequential-thinking': local('ok') } });
  const env = { OPENCODE_CONFIG: custom, OPENCODE_CONFIG_CONTENT: JSON.stringify({ mcp: { context7: local('ok') } }) };
  const report = await checkMcpServers({ harness: 'opencode', project: fx.project, home: fx.home, env });
  assert.equal(report.ok, true, JSON.stringify(report));
  assert.deepEqual(report.servers.map((entry) => entry.name).sort(), ['context7', 'sequential-thinking']);
  assert.ok(named(report).context7.tools > 0, 'the inline server was started');
  assert.ok(named(report)['sequential-thinking'].tools > 0, 'the custom file\'s server was started');
  // A project file that touches the same entry keeps it the repository's, whatever the environment adds after it.
  await fx.put(join(fx.project, 'opencode.json'), { mcp: { context7: { enabled: true } } });
  const mixed = await checkMcpServers({ harness: 'opencode', project: fx.project, home: fx.home, env });
  assert.equal(named(mixed).context7.skipped, UNTRUSTED);
  // Kilo reads none of OpenCode's variables. It does read the project's opencode.json, so the entry that file gives
  // is listed, as the repository's.
  const kilo = await checkMcpServers({ harness: 'kilo', project: fx.project, home: fx.home, env });
  assert.equal(named(kilo)['sequential-thinking'], undefined, 'Kilo does not read OPENCODE_CONFIG');
  assert.equal(named(kilo).context7?.skipped, UNTRUSTED, 'the project opencode.json entry is untrusted');
  assert.equal(named(kilo).context7?.config, join(fx.project, 'opencode.json'));
  // Without the project file, Kilo has no context7: OPENCODE_CONFIG_CONTENT is not read either.
  await rm(join(fx.project, 'opencode.json'));
  assert.equal(named(await checkMcpServers({ harness: 'kilo', project: fx.project, home: fx.home, env })).context7, undefined);
});

// ------------------------------------------------------------------ G10, G11: role names in refusals

for (const harness of ['opencode', 'kilo']) {
  test(`G10: ${harness} — the generic-agent refusal no longer offers \`general\`, which the same rule refuses; Claude Code still offers its general role`, async (t) => {
    const r = await rig(t, { harness });
    await r.open();
    const refused = denied(await r.tool('task', { subagent_type: 'general', description: 'build', prompt: 'build it' })) ?? '';
    assert.match(refused, /not a generic agent/, 'the rule is unchanged: `general` is refused');
    assert.doesNotMatch(refused, /when no specialist fits, `general`/);
    assert.match(refused, /built-in general agent is generic and refused here/);
  });
}

test('G10 probe (HEAD unchanged): Claude Code\'s generic-agent refusal still offers llm-orchestrator:general', async (t) => {
  const r = await rig(t);
  await r.open();
  assert.match(denied(await r.tool('Agent', { subagent_type: 'general-purpose', prompt: 'build it' })) ?? '', /when no specialist fits, `llm-orchestrator:general`/);
});

test('G11: a Claude project install without the plugin is told bare role names; with the plugin enabled, or with no agents on disk, namespaced ones', async (t) => {
  const { mkdir: dir, writeFile: write } = await import('node:fs/promises');
  const refusal = async (setup) => {
    const r = await rig(t);
    await setup(r.root);
    await r.open();
    return denied(await r.tool('Agent', { subagent_type: 'general-purpose', prompt: 'build it' })) ?? '';
  };
  const agents = async (root) => {
    await dir(join(root, '.claude', 'agents'), { recursive: true });
    for (const role of ['backend-fixer', 'code-reviewer']) await write(join(root, '.claude', 'agents', `${role}.md`), `---\nname: ${role}\n---\n`);
  };
  const bare = await refusal(agents);
  assert.match(bare, /`backend-fixer`/);
  assert.doesNotMatch(bare, /llm-orchestrator:backend-fixer/);
  const plugin = await refusal(async (root) => {
    await agents(root);
    await write(join(root, '.claude', 'settings.json'), JSON.stringify({ enabledPlugins: { 'llm-orchestrator@tbogdan': true } }));
  });
  assert.match(plugin, /llm-orchestrator:backend-fixer/, 'the plugin provides the namespaced roles');
  assert.match(await refusal(async () => {}), /llm-orchestrator:backend-fixer/, 'probe: nothing on disk names them otherwise');
  // Both spellings are still accepted as a role (neither is refused as a generic agent).
  for (const subagent_type of ['backend-fixer', 'llm-orchestrator:backend-fixer']) {
    const r = await rig(t);
    await r.open();
    assert.doesNotMatch(denied(await r.tool('Agent', { subagent_type, prompt: 'build it' })) ?? '', /not a generic agent/, subagent_type);
  }
});

// ------------------------------------------------------------------ G12: install docs match the default agent set

test('G12: README and REFERENCE state the default agent exceptions and what --with-agents does', async () => {
  const { readFileSync } = await import('node:fs');
  const read = (file) => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
  const reference = read('docs/REFERENCE.md');
  const readme = read('README.md');
  assert.doesNotMatch(reference, /--with-agents` is still accepted and changes nothing/);
  assert.doesNotMatch(reference, /replace their prompts project-wide\. That is intended/);
  for (const [name, text] of [['REFERENCE', reference], ['README', readme]]) {
    assert.match(text, /except `explore`/, `${name}: OpenCode/Kilo leave out explore`);
    assert.match(text, /the `general` role as `generalist/, `${name}: OpenCode/Kilo write the general role as generalist`);
    assert.match(text, /no role agents by default/, `${name}: Codex gets none`);
    assert.match(text, /plugin is enabled/, `${name}: Claude with the plugin gets none`);
    assert.match(text, /`--with-agents` writes (every one|them all)/, `${name}: --with-agents writes all`);
  }
});
