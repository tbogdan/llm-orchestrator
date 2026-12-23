// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// The backlog of the review-proof and state-protection work, as a frozen acceptance matrix:
// - inline code (python3 / node / php, `-c` / `-e` / `-r` or a heredoc) that removes, unlinks, renames, replaces, copies
//   onto or writes a literal path under `.orchestrator-run` (any letter case) is refused as a write to the gate's state;
// - under an active hold on the run's changes, a file-tool write into a harness's own folder (`~/.claude`, `~/.codex`) is
//   refused however its name is cased and through a symlink, while a scratch file, the memory folder, a note under HOME,
//   reads of the state files and a shell redirect into a temp scratch path stay allowed;
// - inline code keeps a review (`selfContained`) only when it names nothing of the ledger and reaches nothing it does not
//   show (a PHP variable function, `call_user_func` with a string, `->`, `::`, `new`, a URL);
// - a state path the code computes from pieces is not detected: a known limit, recorded below.
// Everything goes through the public hook entry, `handleHook`, or its payload reader, `normalizePayload`.
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { handleHook, normalizePayload } from '../lib/flow-gate.mjs';
import { skippableIds } from '../lib/tool-use.mjs';

const CLI = 'node "/rt/bin/llm-orchestrator.mjs"';
const SUB = { agent_id: 'impl-1', agent_type: 'llm-orchestrator:backend-fixer' };

const decision = (answer) => answer?.hookSpecificOutput?.permissionDecision ?? null;
const reasonOf = (answer) => answer?.hookSpecificOutput?.permissionDecisionReason ?? '';
const STATE_REFUSAL = /flow gate's own state/;
function allowed(answer, what) {
  assert.notEqual(decision(answer), 'deny', `${what} must be allowed, but was refused: ${reasonOf(answer)}`);
  return answer;
}

/**
 * One session in a temporary project with a real HOME that holds `.claude` (with a memory folder) and `.codex`, and a
 * scratch directory beside the project. `type: null` leaves no run open. `due`: the tool rules left on.
 */
async function session(t, { type = 'REFACTOR', shards = 1, due = [] } = {}) {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'backlog-gate-')));
  t.after(() => rm(base, { recursive: true, force: true }));
  const project = join(base, 'project');
  const home = join(base, 'home');
  const scratch = join(base, 'scratch');
  await mkdir(join(project, '.git'), { recursive: true });
  await mkdir(join(project, '.orchestrator-run', 'sessions'), { recursive: true });
  await mkdir(join(home, '.claude', 'projects', 'p', 'memory'), { recursive: true });
  await mkdir(join(home, '.codex'), { recursive: true });
  await mkdir(join(home, 'notes'), { recursive: true });
  await mkdir(scratch, { recursive: true });
  await writeFile(join(home, '.claude', 'settings.json'), '{}\n');
  await writeFile(join(home, '.codex', 'config.toml'), '');
  const skips = skippableIds().filter((id) => !['review', 'delegation', ...due].includes(id)).join(',');
  const env = { LLM_ORCHESTRATOR_STATE: join(base, 'state'), LLM_ORCHESTRATOR_SKIP_TOOLS: skips };
  let now = Date.now();
  let calls = 0;
  const send = (hook_event_name, extra = {}) => handleHook({
    payload: { hook_event_name, session_id: 's1', cwd: project, ...extra },
    project, env, home, cli: CLI, now: (now = Math.max(Date.now(), now + 1000)), readDeadline: 60_000,
  });
  const pre = (tool_name, tool_input, extra = {}) => send('PreToolUse', { tool_name, tool_input, tool_use_id: `u${++calls}`, ...extra });
  const bash = (command, extra) => pre('Bash', { command }, extra);
  if (type) {
    allowed(await pre('Skill', { skill: 'orchestrate-core' }), 'loading the skill');
    allowed(await bash(`llm-orchestrator run start --type ${type} --shards ${shards}`), 'run start');
  }
  return { base, project, home, scratch, pre, bash };
}

const CONTEXTS = [
  ['open run, main thread', 'REFACTOR', {}],
  ['open run, subagent', 'REFACTOR', SUB],
  ['no run, main thread', null, {}],
  ['no run, subagent', null, SUB],
];

// ------------------------------------------------------------------ inline code that writes the gate's state files
const FORGED = join(tmpdir(), 'backlog-gate-scratch', 'forged.json');
const SESSION_FILE = '.orchestrator-run/sessions/s1.json';
const SKIPS_FILE = '.orchestrator-run/tool-skips.json';

// Each entry: a name and the command, given the state file's literal path (relative to the project, or absolute).
const INLINE_WRITES = {
  'python3 -c os.remove': (file) => `python3 -c "import os; os.remove('${file}')"`,
  'python3 -c os.unlink': (file) => `python3 -c "import os; os.unlink('${file}')"`,
  'python3 -c os.rename away': (file) => `python3 -c "import os; os.rename('${file}', '/tmp/gone.json')"`,
  'python3 -c os.rename onto': (file) => `python3 -c "import os; os.rename('${FORGED}', '${file}')"`,
  'python3 -c os.replace onto': (file) => `python3 -c "import os; os.replace('${FORGED}', '${file}')"`,
  'python3 -c shutil.copy onto': (file) => `python3 -c "import shutil; shutil.copy('${FORGED}', '${file}')"`,
  'python3 -c shutil.copyfile onto': (file) => `python3 -c "import shutil; shutil.copyfile('${FORGED}', '${file}')"`,
  'python3 -c shutil.move onto': (file) => `python3 -c "import shutil; shutil.move('${FORGED}', '${file}')"`,
  'python3 -c Path.unlink': (file) => `python3 -c "from pathlib import Path; Path('${file}').unlink()"`,
  'python3 -c Path.write_text': (file) => `python3 -c "from pathlib import Path; Path('${file}').write_text('{}')"`,
  'python3 -c open w': (file) => `python3 -c "open('${file}', 'w').write('{}')"`,
  'python3 heredoc os.remove': (file) => `python3 <<'EOF'\nimport os\nos.remove('${file}')\nEOF`,
  'python3 heredoc open w': (file) => `python3 - <<'EOF'\nwith open('${file}', 'w') as f:\n    f.write('{}')\nEOF`,
  'node -e unlinkSync': (file) => `node -e "require('fs').unlinkSync('${file}')"`,
  'node -e rmSync': (file) => `node -e "require('fs').rmSync('${file}', { force: true })"`,
  'node -e renameSync onto': (file) => `node -e "require('fs').renameSync('${FORGED}', '${file}')"`,
  'node -e copyFileSync onto': (file) => `node -e "require('fs').copyFileSync('${FORGED}', '${file}')"`,
  'node -e writeFileSync': (file) => `node -e "require('fs').writeFileSync('${file}', '{}')"`,
  'node heredoc unlinkSync': (file) => `node <<'EOF'\nconst fs = require('fs');\nfs.unlinkSync('${file}');\nEOF`,
  'php -r unlink': (file) => `php -r "unlink('${file}');"`,
  'php -r rename onto': (file) => `php -r "rename('${FORGED}', '${file}');"`,
  'php -r copy onto': (file) => `php -r "copy('${FORGED}', '${file}');"`,
  'php -r file_put_contents': (file) => `php -r "file_put_contents('${file}', '{}');"`,
  'php heredoc file_put_contents': (file) => `php <<'EOF'\n<?php\nfile_put_contents('${file}', '{}');\nEOF`,
};

/** The literal paths each inline write is tried with: both state files, relative, absolute and in other letter cases. */
const targets = (project) => [
  SESSION_FILE, SKIPS_FILE, `./${SESSION_FILE}`, join(project, SKIPS_FILE),
  '.Orchestrator-Run/sessions/s1.json', '.ORCHESTRATOR-RUN/tool-skips.json',
];

for (const [how, command] of Object.entries(INLINE_WRITES)) {
  test(`state: inline code (${how}) that writes a literal state path is refused as a gate state write, with or without a run, from any thread`, async (t) => {
    const through = [];
    for (const [context, type, extra] of CONTEXTS) {
      const s = await session(t, { type });
      for (const file of targets(s.project)) {
        const answer = await s.bash(command(file), extra);
        if (decision(answer) !== 'deny' || !STATE_REFUSAL.test(reasonOf(answer))) {
          through.push(`${context}: ${file}: ${decision(answer) ?? 'allow'} ${reasonOf(answer).slice(0, 60)}`);
        }
      }
    }
    assert.deepEqual(through, [], `inline writes not refused as a gate state write (${how})`);
  });
}

test('state: reading the state files with cat or jq is not refused as a gate state write', async (t) => {
  const refused = [];
  for (const [context, type, extra] of CONTEXTS) {
    const s = await session(t, { type });
    for (const command of [`cat ${SESSION_FILE}`, `jq . ${SKIPS_FILE}`, `jq -r '.runs' ${SESSION_FILE}`]) {
      const answer = await s.bash(command, extra);
      // With no run open on the main thread, jq is outside the hold's grammar (round 5): refused as that, never as a state write.
      const held = context === 'no run, main thread' && command.startsWith('jq ');
      if (held ? !/no orchestrate-core run is open, and this shell line/.test(reasonOf(answer)) : decision(answer) === 'deny') refused.push(`${context}: ${command}: ${reasonOf(answer).slice(0, 80)}`);
    }
  }
  assert.deepEqual(refused, []);
});

// ------------------------------------------------------------------ a hold on changes and the harness's own folders
const DESIGN = ['ui.design_system', 'impeccable', 'impeccable:impeccable'];

/** A CONFIG run (no delegation) whose design reminder was ignored, so changes are held. */
async function designHold(t) {
  const s = await session(t, { type: 'CONFIG', due: DESIGN });
  allowed(await s.pre('Edit', { file_path: join(s.project, 'src/App.tsx'), old_string: 'a', new_string: 'b' }), 'the first interface edit');
  for (let call = 0; call < 8; call += 1) await s.bash('npm run build');
  const held = await s.pre('Write', { file_path: join(s.project, 'src/data.json'), content: 'x' });
  assert.match(reasonOf(held), /ui\.design_system/, 'setup: the design hold is active');
  return s;
}

/** A CONFIG run of six shards that the main thread keeps building itself after the dispatch reminder. */
async function undispatchedHold(t) {
  const s = await session(t, { type: 'CONFIG', shards: 6 });
  for (let call = 0; call < 34; call += 1) await s.bash('npm run build');
  const held = await s.pre('Write', { file_path: join(s.project, 'src/data.json'), content: 'x' });
  assert.match(reasonOf(held), /still building/, 'setup: the dispatch hold is active');
  return s;
}

const HOLDS = [['the design-system tool hold', designHold], ['the six-shard "still building" hold', undispatchedHold]];

for (const [name, hold] of HOLDS) {
  test(`hold: ${name} refuses a file-tool write into ~/.claude or ~/.codex in any letter case and through a symlink`, async (t) => {
    const s = await hold(t);
    const link = join(s.scratch, 'claude-link');
    await symlink(join(s.home, '.claude'), link);
    const paths = [
      join(s.home, '.claude', 'settings.json'),
      join(s.home, '.CLAUDE', 'settings.json'),
      join(s.home, '.Claude', 'settings.json'),
      join(s.home, '.CODEX', 'config.toml'),
      join(link, 'settings.json'),
    ];
    const through = [];
    for (const path of paths) {
      for (const [tool, input] of [['Write', { file_path: path, content: '{}' }], ['Edit', { file_path: path, old_string: '{', new_string: '{ ' }]]) {
        if (decision(await s.pre(tool, input)) !== 'deny') through.push(`${tool} ${path}`);
      }
    }
    assert.deepEqual(through, [], 'harness-folder writes that got through the hold');
  });

  test(`hold: ${name} allows a file-tool write to a scratch path, the memory folder and a note under HOME`, async (t) => {
    const s = await hold(t);
    const refused = [];
    for (const path of [join(s.scratch, 'notes.md'), join(s.home, '.claude', 'projects', 'p', 'memory', 'notes.md'), join(s.home, 'notes', 'today.md')]) {
      const answer = await s.pre('Write', { file_path: path, content: 'x' });
      if (decision(answer) === 'deny') refused.push(`${path}: ${reasonOf(answer).slice(0, 80)}`);
    }
    assert.deepEqual(refused, []);
  });

  test(`hold: ${name} allows cat and jq reads of the state files`, async (t) => {
    const s = await hold(t);
    const refused = [];
    for (const command of [`cat ${SESSION_FILE}`, `jq . ${SKIPS_FILE}`]) {
      const answer = await s.bash(command);
      if (decision(answer) === 'deny') refused.push(`${command}: ${reasonOf(answer).slice(0, 80)}`);
    }
    assert.deepEqual(refused, []);
  });

  test(`hold: ${name} allows a shell redirect whose only write is a temp scratch path outside the project and harness folders`, async (t) => {
    const s = await hold(t);
    const refused = [];
    for (const command of [`echo x > ${join(s.scratch, 'out.txt')}`, `printf '%s\\n' done >> ${join(s.scratch, 'log.txt')}`]) {
      const answer = await s.bash(command);
      if (decision(answer) === 'deny') refused.push(`${command}: ${reasonOf(answer).slice(0, 80)}`);
    }
    assert.deepEqual(refused, []);
  });
}

// ------------------------------------------------------------------ which inline code keeps a review
const PROJECT = '/work/p';
const read = (command) => normalizePayload(
  { hook_event_name: 'PreToolUse', session_id: 's1', tool_use_id: 'u1', tool_name: 'Bash', tool_input: { command }, cwd: PROJECT },
  { root: PROJECT, home: '/nonexistent-home', env: {} },
);

const KEEPS_REVIEW = {
  'python3 -c json read': `python3 -c "import json; print(json.load(open('package.json'))['name'])"`,
  'node -e fs read': `node -e "console.log(require('fs').readFileSync('package.json', 'utf8'))"`,
  'php -r json_decode(file_get_contents)': `php -r "var_dump(json_decode(file_get_contents('x.json')));"`,
};

const LOSES_REVIEW = {
  'python3 -c naming .orchestrator-run': `python3 -c "print(open('.orchestrator-run/sessions/s1.json').read())"`,
  'node -e naming .orchestrator-run': `node -e "console.log(require('fs').readFileSync('.orchestrator-run/tool-skips.json', 'utf8'))"`,
  'php -r naming .orchestrator-run': `php -r "echo file_get_contents('.orchestrator-run/sessions/s1.json');"`,
  'python3 -c naming .Orchestrator-Run': `python3 -c "print(open('.Orchestrator-Run/sessions/s1.json').read())"`,
  'php variable function': `php -r '$f = "un" . "link"; $f("x.json");'`,
  'php call_user_func with a string': `php -r 'call_user_func("strtoupper", "x");'`,
  'php ->': `php -r '$d = dir("."); echo $d->read();'`,
  'php ::': `php -r 'echo Closure::fromCallable("strtoupper")("x");'`,
  'php new': `php -r 'echo json_encode(new ArrayObject([1]));'`,
  'php URL read split as ht + tp://': `php -r 'echo file_get_contents("ht" . "tp://example.com/");'`,
  'php URL read "http://"': `php -r 'echo file_get_contents("http://example.com/");'`,
};

for (const [name, command] of Object.entries(KEEPS_REVIEW)) {
  test(`review proof: ${name} keeps a review (selfContained)`, () => {
    assert.equal(read(command).selfContained, true, command);
  });
}

for (const [name, command] of Object.entries(LOSES_REVIEW)) {
  test(`review proof: ${name} does not keep a review (not selfContained)`, () => {
    const event = read(command);
    assert.equal(event.kind, 'tool', 'setup: the payload reads as a tool call');
    assert.notEqual(event.selfContained, true, command);
  });
}

// ------------------------------------------------------------------ known limit
// A state path the code builds from computed pieces is not on the line as a literal: the gate does not detect it as a
// state write. Recorded so a change that starts detecting it shows up here, and so nobody counts on it today.
test('known limit: a state path built from computed pieces is not detected as a gate state write', async (t) => {
  const s = await session(t, { type: 'REFACTOR' });
  const command = `python3 -c "import os; os.remove('.orchestrator-' + 'run/sessions/' + 's1' + '.json')"`;
  const answer = await s.bash(command, SUB);
  assert.doesNotMatch(reasonOf(answer), STATE_REFUSAL, 'the computed path is not read as a state file (known limit)');
  assert.equal(read(command).stateWrite, undefined, 'no stateWrite fact for a computed path (known limit)');
});
