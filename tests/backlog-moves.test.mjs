// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// In a typed run that delegates, the main thread changes no project file, whichever interpreter the change is spelled in,
// through the public hook entry on a real repository:
// - inline perl (`unlink`, `rename`, with or without parentheses) likewise;
// - inline ruby (`File.delete`, `File.unlink`, `File.rename`, `FileUtils.rm` / `mv` / `cp`), deno (`Deno.remove`,
//   `Deno.rename`, `Deno.copyFile`) and bun (`node:fs`, `Bun.file(…).delete()`, `Bun.write`) code that removes, renames
//   or copies a project file is refused by delegation as the python and node spellings are;
// - a literal shell command the code hands to a process call (`os.system`, `subprocess.run`, `execSync`, `spawnSync`,
//   `system`, backticks) is read as that shell command: an `rm` or `mv` of a project file is refused as the shell one is;
// - the same calls on a file outside the project, a command that changes nothing (`npm test`), and the dispatched
//   subagent's own calls stay allowed (invariant I3);
// - a command string the code computes is not on the line: a known limit, recorded below.
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { handleHook } from '../lib/flow-gate.mjs';
import { codeCommands, codeMoves } from '../lib/script-writes.mjs';
import { skippableIds } from '../lib/tool-use.mjs';

const CLI = 'node "/rt/bin/llm-orchestrator.mjs"';
const GIT_ENV = { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@invalid' };
const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('LLM_ORCHESTRATOR_') && !name.startsWith('GIT_') && !name.startsWith('CLAUDE')));
const decision = (answer) => answer?.hookSpecificOutput?.permissionDecision ?? null;
const reasonOf = (answer) => answer?.hookSpecificOutput?.permissionDecisionReason ?? '';
const DELEGATE = /in a FEATURE run the main thread does not change project files[\s\S]*dispatch[\s\S]*subagent/;
const START = 'llm-orchestrator run start --type FEATURE --shards 1';
const SUB = { agent_id: 'impl-1', agent_type: 'llm-orchestrator:backend-fixer' };

function git(cwd, ...args) {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8', env: { ...cleanEnv(), ...GIT_ENV } });
  assert.equal(result.status, 0, `setup: git ${args.join(' ')}: ${result.stderr}`);
}

/** A session on a fresh repository with a FEATURE run open; `scratch` is a directory outside the project. */
async function session(t) {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'backlog-moves-')));
  t.after(() => rm(base, { recursive: true, force: true }));
  const project = join(base, 'project');
  const home = join(base, 'home');
  const scratch = join(base, 'scratch');
  for (const directory of [project, home, scratch]) await mkdir(directory, { recursive: true });
  for (const [relative, content] of Object.entries({ 'src/a.mjs': 'export const a = 1;\n', 'src/b.mjs': 'export const b = 2;\n', 'package.json': '{ "name": "fixture" }\n' })) {
    await mkdir(dirname(join(project, relative)), { recursive: true });
    await writeFile(join(project, relative), content);
  }
  git(project, 'init', '-q', '-b', 'main');
  git(project, 'add', '-A');
  git(project, 'commit', '-q', '-m', 'initial');
  const skips = skippableIds().filter((id) => !['review', 'delegation'].includes(id)).join(',');
  const env = { LLM_ORCHESTRATOR_STATE: join(base, 'state'), LLM_ORCHESTRATOR_SKIP_TOOLS: skips, ...GIT_ENV, PATH: process.env.PATH };
  let now = Date.now();
  let calls = 0;
  const send = (hook_event_name, extra = {}) => handleHook({
    payload: { hook_event_name, session_id: 's1', cwd: project, ...extra },
    project, env, home, cli: CLI, now: (now = Math.max(Date.now(), now + 1000)), readDeadline: 60_000,
  });
  const sh = async (command, extra = {}) => {
    const id = `b${++calls}`;
    const answer = await send('PreToolUse', { tool_name: 'Bash', tool_input: { command }, tool_use_id: id, ...extra });
    if (decision(answer) !== 'deny') await send('PostToolUse', { tool_name: 'Bash', tool_input: { command }, tool_response: { stdout: '', stderr: '', interrupted: false }, tool_use_id: id, ...extra });
    return answer;
  };
  assert.notEqual(decision(await send('PreToolUse', { tool_name: 'Skill', tool_input: { skill: 'orchestrate-core' }, tool_use_id: 'k1' })), 'deny', 'setup: the skill loads');
  assert.notEqual(decision(await sh(START)), 'deny', 'setup: the run opens');
  return { project, scratch, sh };
}

/** Each command, on the main thread of one FEATURE run: the ones that were not refused by delegation. */
async function throughDelegation(t, commands) {
  const s = await session(t);
  const through = [];
  for (const [name, command] of Object.entries(commands)) {
    const answer = await s.sh(typeof command === 'function' ? command(s) : command);
    if (decision(answer) !== 'deny' || !DELEGATE.test(reasonOf(answer))) through.push(`${name}: ${decision(answer) ?? 'allow'} ${reasonOf(answer).slice(0, 80)}`);
  }
  return through;
}

/** Each command, in one FEATURE run, from the main thread or as `extra` says: the ones that were refused. */
async function refusedOf(t, commands, extra = {}) {
  const s = await session(t);
  const refused = [];
  for (const [name, command] of Object.entries(commands)) {
    const answer = await s.sh(typeof command === 'function' ? command(s) : command, extra);
    if (decision(answer) === 'deny') refused.push(`${name}: ${reasonOf(answer).slice(0, 120)}`);
  }
  return refused;
}

// ------------------------------------------------------------------ ruby, deno and bun file calls
const RUBY = {
  'File.delete': `ruby -e "File.delete('src/b.mjs')"`,
  'File.delete, no parentheses': `ruby -e 'File.delete "src/b.mjs"'`,
  'File.delete of two files, the project one last': (s) => `ruby -e "File.delete('${s.scratch}/x', '${s.scratch}/y', 'src/b.mjs')"`,
  'File.unlink': `ruby -e "File.unlink('src/b.mjs')"`,
  'File.rename': `ruby -e "File.rename('src/b.mjs', 'src/c.mjs')"`,
  'File.rename onto a project file': (s) => `ruby -e "File.rename('${s.scratch}/x', 'src/b.mjs')"`,
  'File.delete(variable)': `ruby -e "p = 'src/b.mjs'; File.delete(p)"`,
  'FileUtils.rm': `ruby -rfileutils -e "FileUtils.rm('src/b.mjs')"`,
  'FileUtils.rm, no parentheses, with an option': `ruby -rfileutils -e 'FileUtils.rm "src/b.mjs", force: true'`,
  'FileUtils.rm_f': `ruby -rfileutils -e "FileUtils.rm_f('src/b.mjs')"`,
  'FileUtils.rm_rf': `ruby -rfileutils -e "FileUtils.rm_rf('src')"`,
  'FileUtils.rm of a list': `ruby -rfileutils -e "FileUtils.rm(['src/a.mjs', 'src/b.mjs'])"`,
  'FileUtils.mv': `ruby -rfileutils -e "FileUtils.mv('src/b.mjs', 'src/c.mjs')"`,
  'FileUtils.cp': `ruby -rfileutils -e "FileUtils.cp('src/a.mjs', 'src/b.mjs')"`,
  'FileUtils.cp_r': `ruby -rfileutils -e "FileUtils.cp_r('src', 'lib')"`,
  'heredoc FileUtils.mv': `ruby <<'EOF'\nrequire 'fileutils'\nFileUtils.mv('src/b.mjs', 'src/c.mjs')\nEOF`,
  'Pathname#delete': `ruby -rpathname -e "Pathname.new('src/b.mjs').delete"`,
  'File.write': `ruby -e "File.write('src/b.mjs', 'x')"`,
};

const DENO = {
  'Deno.remove': `deno eval "await Deno.remove('src/b.mjs')"`,
  'Deno.removeSync': `deno eval "Deno.removeSync('src/b.mjs')"`,
  'Deno.removeSync recursive': `deno eval "Deno.removeSync('src', { recursive: true })"`,
  'Deno.rename': `deno eval "await Deno.rename('src/b.mjs', 'src/c.mjs')"`,
  'Deno.renameSync': `deno eval "Deno.renameSync('src/b.mjs', 'src/c.mjs')"`,
  'Deno.copyFile': `deno eval "await Deno.copyFile('src/a.mjs', 'src/b.mjs')"`,
  'Deno.copyFileSync': `deno eval "Deno.copyFileSync('src/a.mjs', 'src/b.mjs')"`,
  'Deno.removeSync(variable)': `deno eval "const p = 'src/b.mjs'; Deno.removeSync(p)"`,
  'Deno.writeTextFileSync': `deno eval "Deno.writeTextFileSync('src/b.mjs', 'x')"`,
};

const BUN = {
  'fs.unlinkSync': `bun -e "require('fs').unlinkSync('src/b.mjs')"`,
  'fs.rmSync': `bun -e "require('node:fs').rmSync('src/b.mjs')"`,
  'fs.renameSync': `bun -e "require('fs').renameSync('src/b.mjs', 'src/c.mjs')"`,
  'fs.copyFileSync': `bun -e "require('fs').copyFileSync('src/a.mjs', 'src/b.mjs')"`,
  'Bun.file().delete()': `bun -e "await Bun.file('src/b.mjs').delete()"`,
  'Bun.file().unlink()': `bun -e "await Bun.file('src/b.mjs').unlink()"`,
  'Bun.write as a copy': `bun -e "await Bun.write('src/b.mjs', Bun.file('src/a.mjs'))"`,
};

// Perl's own calls, with or without parentheses.
const PERL = {
  'unlink()': `perl -e "unlink('src/b.mjs')"`,
  'unlink, no parentheses': `perl -e 'unlink "src/b.mjs";'`,
  'unlink of a variable, no parentheses': `perl -e 'my $f = "src/b.mjs"; unlink $f;'`,
  'rename, no parentheses': `perl -e 'rename "src/b.mjs", "src/c.mjs";'`,
};

for (const [language, commands] of [['ruby', RUBY], ['deno', DENO], ['bun', BUN], ['perl', PERL]]) {
  test(`typed run: inline ${language} that removes, renames or copies a project file on the main thread is refused by delegation`, async (t) => {
    assert.deepEqual(await throughDelegation(t, commands), []);
  });

  test(`typed run: the same inline ${language} calls by the dispatched subagent are allowed`, async (t) => {
    assert.deepEqual(await refusedOf(t, commands, SUB), []);
  });
}

test('typed run: inline ruby, deno and bun removals, renames and copies of files outside the project stay allowed', async (t) => {
  assert.deepEqual(await refusedOf(t, {
    'ruby File.delete': (s) => `ruby -e "File.delete('${s.scratch}/x')"`,
    'ruby File.rename': (s) => `ruby -e "File.rename('${s.scratch}/x', '${s.scratch}/y')"`,
    'ruby FileUtils.rm with an option': (s) => `ruby -rfileutils -e 'FileUtils.rm "${s.scratch}/x", force: true'`,
    'ruby FileUtils.mv': (s) => `ruby -rfileutils -e "FileUtils.mv('${s.scratch}/x', '${s.scratch}/y')"`,
    'ruby FileUtils.cp': (s) => `ruby -rfileutils -e "FileUtils.cp('${s.scratch}/x', '${s.scratch}/y')"`,
    'deno Deno.removeSync': (s) => `deno eval "Deno.removeSync('${s.scratch}/x', { recursive: true })"`,
    'deno Deno.renameSync': (s) => `deno eval "Deno.renameSync('${s.scratch}/x', '${s.scratch}/y')"`,
    'deno Deno.copyFileSync': (s) => `deno eval "Deno.copyFileSync('${s.scratch}/x', '${s.scratch}/y')"`,
    'bun Bun.file().delete()': (s) => `bun -e "await Bun.file('${s.scratch}/x').delete()"`,
    'bun fs.rmSync': (s) => `bun -e "require('fs').rmSync('${s.scratch}/x')"`,
  }), []);
});

test('typed run: inline ruby, deno and bun code that only reads stays allowed', async (t) => {
  assert.deepEqual(await refusedOf(t, {
    'ruby File.read': `ruby -e "puts File.read('src/b.mjs')"`,
    'ruby a hash delete': `ruby -e "h = { 'a' => 1 }; h.delete('a'); puts h"`,
    'deno readTextFileSync': `deno eval "console.log(Deno.readTextFileSync('src/b.mjs'))"`,
    'bun Bun.file().text()': `bun -e "console.log(await Bun.file('src/b.mjs').text())"`,
    'perl a string that says rename': `perl -e 'print "please rename \\"src/b.mjs\\" yourself\\n";'`,
    'python3 a string that says unlink': `python3 -c "print('to unlink \\'src/b.mjs\\' run rm')"`,
    'node a Map delete': `node -e "const m = new Map([['src/b.mjs', 1]]); m.delete('src/b.mjs'); console.log(m.size)"`,
  }), []);
});

// ------------------------------------------------------------------ a shell command the code hands to a process call
const SHELL_STRINGS = {
  'python3 os.system rm': `python3 -c "import os; os.system('rm src/b.mjs')"`,
  'python3 os.system rm -rf': `python3 -c "import os; os.system('rm -rf src')"`,
  'python3 os.system mv': `python3 -c "import os; os.system('mv src/b.mjs src/c.mjs')"`,
  'python3 os.system cd then rm': `python3 -c "import os; os.system('cd src && rm b.mjs')"`,
  'python3 os.popen rm': `python3 -c "import os; os.popen('rm src/b.mjs')"`,
  'python3 subprocess.run shell=True': `python3 -c "import subprocess; subprocess.run('rm src/b.mjs', shell=True)"`,
  'python3 subprocess.run shell=True mv': `python3 -c "import subprocess; subprocess.run('mv src/b.mjs src/c.mjs', shell=True, check=True)"`,
  'python3 subprocess.run list': `python3 -c "import subprocess; subprocess.run(['rm', 'src/b.mjs'])"`,
  'python3 subprocess.run list mv': `python3 -c "import subprocess; subprocess.run(['mv', 'src/b.mjs', 'src/c.mjs'], check=True)"`,
  'python3 subprocess.run list, a computed path': `python3 -c "import subprocess; p = 'src/b.mjs'; subprocess.run(['rm', '-f', p])"`,
  'python3 subprocess.check_call list': `python3 -c "import subprocess; subprocess.check_call(['rm', '-f', 'src/b.mjs'])"`,
  'python3 subprocess.call sh -c': `python3 -c "import subprocess; subprocess.call(['sh', '-c', 'rm src/b.mjs'])"`,
  'python3 subprocess.Popen list': `python3 -c "import subprocess; subprocess.Popen(['git', 'rm', 'src/b.mjs'])"`,
  'python3 heredoc os.system': `python3 <<'EOF'\nimport os\nos.system('rm src/b.mjs')\nEOF`,
  'python3 os.system of inline python': `python3 -c "import os; os.system('python3 -c \\"import os; os.remove(\\'src/b.mjs\\')\\"')"`,
  'node execSync rm': `node -e "require('child_process').execSync('rm src/b.mjs')"`,
  'node execSync mv with options': `node -e "require('child_process').execSync('mv src/b.mjs src/c.mjs', { stdio: 'inherit' })"`,
  'node destructured execSync': `node -e "const { execSync } = require('node:child_process'); execSync('rm src/b.mjs')"`,
  'node exec': `node -e "require('child_process').exec('rm src/b.mjs')"`,
  'node spawnSync': `node -e "require('child_process').spawnSync('rm', ['-f', 'src/b.mjs'])"`,
  'node execFileSync': `node -e "require('child_process').execFileSync('mv', ['src/b.mjs', 'src/c.mjs'])"`,
  'node heredoc execSync': `node <<'EOF'\nconst { execSync } = require('child_process');\nexecSync('rm src/b.mjs');\nEOF`,
  'bun spawnSync list': `bun -e "Bun.spawnSync(['rm', 'src/b.mjs'])"`,
  'bun shell': "bun -e 'await Bun.$`rm src/b.mjs`'",
  'ruby system': `ruby -e "system('rm src/b.mjs')"`,
  'ruby system, no parentheses': `ruby -e 'system "rm src/b.mjs"'`,
  'ruby system, words': `ruby -e "system('mv', 'src/b.mjs', 'src/c.mjs')"`,
  'ruby backticks': `ruby -e 'puts \`rm src/b.mjs\`'`,
  'ruby %x': `ruby -e 'puts %x(rm src/b.mjs)'`,
  'ruby exec': `ruby -e "exec('rm src/b.mjs')"`,
  'perl system': `perl -e "system('rm src/b.mjs')"`,
  'perl system, words': `perl -e 'system("rm", "-f", "src/b.mjs");'`,
  'php system': `php -r "system('rm src/b.mjs');"`,
  'php exec': `php -r "exec('mv src/b.mjs src/c.mjs');"`,
  'php shell_exec': `php -r "shell_exec('rm src/b.mjs');"`,
  'php passthru': `php -r "passthru('rm src/b.mjs');"`,
  'deno Deno.Command': `deno eval "await new Deno.Command('rm', { args: ['src/b.mjs'] }).output()"`,
};

test('typed run: a literal shell rm or mv of a project file inside a process call on the main thread is refused by delegation', async (t) => {
  assert.deepEqual(await throughDelegation(t, SHELL_STRINGS), []);
});

test('typed run: the same process calls by the dispatched subagent are allowed', async (t) => {
  assert.deepEqual(await refusedOf(t, SHELL_STRINGS, SUB), []);
});

// Invariant I3: code that only starts a process that changes no project file is a script run.
const SCRIPT_RUNS = {
  'python3 os.system npm test': `python3 -c "import os; os.system('npm test')"`,
  'python3 os.system git status': `python3 -c "import os; os.system('git status --short')"`,
  'python3 subprocess.run list': `python3 -c "import subprocess; subprocess.run(['npm', 'test'])"`,
  'python3 subprocess.run list, a computed word': `python3 -c "import subprocess, sys; subprocess.run(['npm', 'run', sys.argv[1]], check=True)" lint`,
  'python3 subprocess.run shell=True': `python3 -c "import subprocess; subprocess.run('npm run lint', shell=True, check=True)"`,
  'python3 subprocess.check_output': `python3 -c "import subprocess; print(subprocess.check_output(['git', 'log', '-1']))"`,
  'python3 os.system rm outside the project': (s) => `python3 -c "import os; os.system('rm -f ${s.scratch}/x')"`,
  'python3 subprocess.run mv outside the project': (s) => `python3 -c "import subprocess; subprocess.run(['mv', '${s.scratch}/x', '${s.scratch}/y'])"`,
  'python3 exec of code that names rm': `python3 -c "exec('rm = 1'); print('done')"`,
  'python3 a string that names rm': `python3 -c "print('rm src/b.mjs')"`,
  'node execSync npm test': `node -e "require('child_process').execSync('npm test')"`,
  'node execSync with options': `node -e "require('child_process').execSync('npm test', { stdio: 'inherit' })"`,
  'node spawnSync': `node -e "require('child_process').spawnSync('npm', ['test'], { stdio: 'inherit' })"`,
  'node execSync rm outside the project': (s) => `node -e "require('child_process').execSync('rm -f ${s.scratch}/x')"`,
  'node a regular expression exec': `node -e "console.log(/rm (\\\\S+)/.exec('rm src/b.mjs'))"`,
  'ruby system npm test': `ruby -e "system('npm test')"`,
  'ruby system, words': `ruby -e "system('npm', 'test')"`,
  'ruby backticks': `ruby -e 'puts \`git status --short\`'`,
  'perl system': `perl -e "system('npm test')"`,
  'php system': `php -r "system('npm test');"`,
};

test('invariant I3: code on the main thread that starts a process which changes no project file stays allowed', async (t) => {
  assert.deepEqual(await refusedOf(t, SCRIPT_RUNS), []);
});

// ------------------------------------------------------------------ what the readers return
test('codeCommands: a literal command is returned as written, a list as its words, a computed word as a shell variable', () => {
  assert.deepEqual(codeCommands(`os.system('rm src/b.mjs')`, 'python3'), ['rm src/b.mjs']);
  assert.deepEqual(codeCommands(`subprocess.run(['rm', '-f', 'my file.txt'], check=True)`, 'python3'), [`rm -f 'my file.txt'`]);
  assert.deepEqual(codeCommands(`subprocess.run(['rm', p])`, 'python3'), ['rm "$__computed"']);
  assert.deepEqual(codeCommands(`spawnSync('rm', ['-f', 'a'], { stdio: 'inherit' })`, 'node'), ['rm -f a']);
  assert.deepEqual(codeCommands(`execSync('npm test', options)`, 'node'), ['npm test']);
  assert.deepEqual(codeCommands(`system "rm a"`, 'ruby'), ['rm a']);
  assert.deepEqual(codeCommands('puts `rm a`', 'ruby'), ['rm a']);
  assert.deepEqual(codeCommands('console.log(`rm a`)', 'node'), [], 'a template literal in JavaScript is a string');
  assert.deepEqual(codeCommands(`exec('rm = 1')`, 'python3'), [], 'exec in Python runs code, not a command');
  assert.deepEqual(codeCommands(`new Deno.Command('rm', { args: ['a', 'b'] })`, 'deno'), ['rm a b']);
});

test('codeMoves: the ruby, deno and bun calls name their literal paths, and null for one the code computes', () => {
  assert.deepEqual(codeMoves(`File.delete('a', 'b', 'c')`), [['a', 'b', 'c']]);
  assert.deepEqual(codeMoves(`FileUtils.rm "a", force: true`), [['a']]);
  assert.deepEqual(codeMoves(`FileUtils.mv(src, 'b')`), [[null, 'b']]);
  assert.deepEqual(codeMoves(`Deno.removeSync('a', { recursive: true })`), [['a']]);
  assert.deepEqual(codeMoves(`await Bun.file('a').delete()`), [['a']]);
  assert.deepEqual(codeMoves(`m.delete('a')`), []);
});

// ------------------------------------------------------------------ known limit
// A command the code builds (a variable, a concatenation, an f-string) is not on the line as a literal: what it runs is
// not read, so the call stays a script run. Recorded so a change that starts reading it shows up here.
test('known limit: a shell command the code computes is not read, and the call stays a script run', async (t) => {
  assert.deepEqual(await refusedOf(t, {
    'python3 os.system(variable)': `python3 -c "import os; c = 'rm ' + 'src/b.mjs'; os.system(c)"`,
    'python3 os.system(concatenation)': `python3 -c "import os; os.system('r' + 'm src/b.mjs')"`,
    'python3 subprocess.run(variable)': `python3 -c "import subprocess; c = ['rm', 'src/b.mjs']; subprocess.run(c)"`,
    'node execSync(variable)': `node -e "const c = ['rm', 'src/b.mjs'].join(' '); require('child_process').execSync(c)"`,
  }), []);
});
