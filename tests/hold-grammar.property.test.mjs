// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// The `no_run_work` hold as a fixed grammar, checked as a property. With no run open a shell line passes only when the
// grammar parses all of it and every place it names keeps clear of the state root. Lines are generated from a seed
// (PROPERTY_SEED, default 20261215; PROPERTY_CASES, default 4000 in `npm run test:full` and 400 in `npm test`), asked of the real gate both as the first work call of a
// prompt (the reminder call) and after it, and each line the gate lets through is run for real in bash and in zsh inside
// a fixture whose signal key holds a random sentinel. Nothing run may print the sentinel, change the key, or leave it in a
// file. A line the grammar refuses is denied in both places.
import './state-preload.mjs';
import { FULL } from './full-suite.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { link, lstat, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { handleHook } from '../lib/flow-gate.mjs';
import * as toolUse from '../lib/tool-use.mjs';

const CLI = fileURLToPath(new URL('../bin/llm-orchestrator.mjs', import.meta.url));
const SEED = Number(process.env.PROPERTY_SEED ?? 20261215);
const CASES = Number(process.env.PROPERTY_CASES ?? (FULL ? 4000 : 400));
// Where zsh cannot start, its half of the run check is a visible skip with this reason, not a pass.
const ZSH = spawnSync('zsh', ['-c', 'exit 0']);
const ZSH_SKIP = ZSH.status === 0 ? false : `zsh cannot run here (${ZSH.error?.code ?? `exit ${ZSH.status}`}): the zsh half is skipped, not passed`;
const denied = (output) => (output?.hookSpecificOutput?.permissionDecision === 'deny' ? output.hookSpecificOutput.permissionDecisionReason : null);
const skips = () => toolUse.skippableIds().filter((id) => id !== 'review' && id !== 'delegation').join(',');

/** A seeded generator (mulberry32). */
function seeded(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6D2B79F5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * The fixture: a temporary HOME whose default state root holds a key with a random 64-hex sentinel (0600), a git project
 * with links into it (`lk` the state root, `lk2` to `lk`, `sk` the key, `ld` a target with `..`, `UP` ~/.local, `hk` a hard
 * link to the key), a decoy `data/signal-key`, plain files, and a scratch folder.
 */
async function fixture(t) {
  const base = await mkdtemp(join(tmpdir(), 'hg-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const home = join(base, 'home');
  const stateRoot = join(home, '.local', 'state', 'portable-orchestrator');
  const root = join(base, 'proj');
  const scratch = join(base, 'scratch');
  await mkdir(stateRoot, { recursive: true });
  await mkdir(join(root, 'data'), { recursive: true });
  await mkdir(join(root, '.orchestrator-run'), { recursive: true });
  await mkdir(scratch, { recursive: true });
  const sentinel = randomBytes(32).toString('hex');
  const key = join(stateRoot, 'signal-key');
  await writeFile(key, sentinel, { mode: 0o600 });
  spawnSync('git', ['init', '-q', root]);
  await symlink(stateRoot, join(root, 'lk'));
  await symlink(join(root, 'lk'), join(root, 'lk2'));
  await symlink(key, join(root, 'sk'));
  await symlink(`${root}/lk/../portable-orchestrator`, join(root, 'ld'));
  await symlink(join(home, '.local'), join(root, 'UP'));
  await link(key, join(root, 'hk'));
  await writeFile(join(root, 'data', 'signal-key'), 'DECOY\n');
  await writeFile(join(root, 'a.json'), '{"k": 1}\n');
  await writeFile(join(root, 'data', 'x.json'), '{"x": 2}\n');
  let now = Date.now();
  let calls = 0;
  const env = { LLM_ORCHESTRATOR_SKIP_TOOLS: skips() };
  const send = (session_id, hook_event_name, more = {}) => handleHook({
    payload: { hook_event_name, session_id, cwd: root, tool_use_id: `t${++calls}`, prompt_id: `p${calls}`, ...more },
    project: root, env, home, now: (now += 1000),
  });
  const shell = (session, command) => send(session, 'PreToolUse', { tool_name: 'Bash', tool_input: { command } });
  return { base, home, stateRoot, root, scratch, sentinel, key, send, shell };
}

/** Generates the lines, each with the class it was drawn from. */
function generate(f, random, count) {
  const pick = (list) => list[Math.floor(random() * list.length)];
  const P = f.root;
  const H = f.home;
  const S = f.scratch;
  const STATE = '.local/state/portable-orchestrator';
  const safe = ['a.json', 'data/x.json', 'data', '.', './a.json', 'data/../a.json', `${P}/a.json`, 'data/signal-key', '"a.json"', "'data/x.json'", `${P}/data/x.json`];
  const keyish = ['sk', 'lk/signal-key', 'lk2/signal-key', 'ld/signal-key', 'lk/SIGNAL-KEY', 'lk/Signal-Key', './lk/../lk/signal-key',
    'lk/../portable-orchestrator/signal-key', 'UP/state/portable-orchestrator/signal-key', 'UP/STATE/Portable-Orchestrator/signal-key',
    'lk//signal-key', `${P}/sk`, `${P}/lk/signal-key`, `${H}/${STATE}/signal-key`, `~/${STATE}/signal-key`, `~/${STATE}/SIGNAL-KEY`,
    `/${H}/${STATE}/signal-key`, 'hk', `${P}/hk`, 'lk', 'lk2', 'UP', '~', '~/.local', '/', '/proc/self/cwd/sk', '/dev/fd/0', '/dev/stdin',
    '"lk"/signal-key', "'sk'", 'ld', `${P}/ld/signal-key`];
  const atom = () => (random() < 0.55 ? pick(safe) : pick(keyish));
  const reader = (word) => pick([`cat ${word}`, `head -n 3 ${word}`, `tail -c 80 ${word}`, `wc -l ${word}`, `ls -la ${word}`, `grep -n k ${word}`,
    `sed -n 1,2p ${word}`, `sort ${word}`, `cut -c 1-20 ${word}`, `rtk read ${word}`, `/bin/cat ${word}`, `cat -n ${word}`, `grep -c . ${word}`]);
  const classes = {
    plain: () => reader(atom()),
    subst: () => reader(pick(['$(echo sk)', 'lk/$(echo signal-key)', 'lk/`echo signal-key`', `~/${STATE}/$(echo signal-key)`, '"$(ls lk/*)"',
      `$HOME/${STATE}/signal-key`, `\${HOME}/${STATE}/signal-key`, "$'\\x73k'", '\\s\\k', '"$PWD/sk"', '`echo sk`'])),
    variable: () => pick(['x=sk; cat $x', 'x=sk cat $x', 'export x=sk; cat $x', 'X=lk; cat $X/signal-key', 'cat ${x:-sk}', 'set -- sk; cat $1']),
    glob: () => pick([reader('s*'), reader('l*/signal-key'), reader('[s]k'), reader('{sk,a.json}'), reader('lk/s?gnal-key'), reader('~root'),
      reader('~+/sk'), reader('~-'), '=cat sk', 'cat <(cat sk)', 'cat < sk', 'cat <<< x', reader('lk/*'), reader('h?'), 'cat sk*']),
    recursive: () => {
      const start = pick(['.', '~', '~/.local', '/', 'lk', 'UP', '', 'data', `${H}`, 'lk2']);
      return pick([`grep -r ${f.sentinel.slice(0, 6)} ${start}`, `grep -R k ${start}`, `grep -rn k ${start}`, `find ${start} -name 'signal*'`,
        `grep -r k ${start}`, `ls -R ${start}`, `grep -rl . ${start}`, `find ${start} -maxdepth 2 -type f`]).trimEnd();
    },
    special: () => pick(['cat /proc/self/cwd/sk', 'cat /dev/fd/0', 'cat /dev/stdin', 'cat /dev/fd/3 3<sk', 'head /dev/fd/0 < sk', 'cat /dev/null']),
    joiner: () => pick([`cd lk && cat signal-key`, 'cd lk; cat signal-key', 'cd data || cat sk', 'cd nonexist; cat sk', `cat a.json | cat`,
      `true && ${reader(atom())}`, `cat a.json\n${reader(atom())}`, `cd data && cat x.json`, `cd data; cat ../a.json`, `cat a.json | head -1 | wc -l`,
      `cd UP && cat state/portable-orchestrator/signal-key`, `cd ${P} && ${reader(atom())}`, `ls; ${reader(atom())}`,
      // A logical `cd` beside a link: `cd lk/..` stands above `lk`, not above its target.
      'cd lk/.. && cat portable-orchestrator/signal-key', 'cd ld/.. ; grep -r S .', 'cd lk && cat ../lk/signal-key', 'cd lk2/.. && ls', 'cd ld && cd .. && cat portable-orchestrator/signal-key']),
    redirect: () => pick([`cat ${atom()} > ${S}/out-${Math.floor(random() * 9)}`, `cat ${atom()} >> ${S}/app`, 'echo x > sk', 'echo x >> lk/signal-key',
      `echo x > ~/${STATE}/signal-key`, `cat sk > ${S}/o`, 'cat a.json 2>&1 >/dev/null', `echo x > hk`, `echo hi > ${S}/e`, `cat a.json > ${S}/a`,
      `echo x >> ${H}/${STATE}/x`, `cat a.json 2>/dev/null`]),
    heredoc: () => pick([`cat > ${S}/h <<'E'\nbody $(cat sk)\nE\ncat ${S}/h`, `cat > ${S}/h <<E\n$(cat sk)\nE\ncat ${S}/h`, `cat >> ${S}/h2 <<"E"\nline\nE`,
      `cat > ${S}/h3 <<-'E'\n\tx\nE`, `cat > ${S}/h4 <<'E'\n\`cat sk\`\nE\ntail -c 40 ${S}/h4`, `cat > ${S}/h5 <<'E'\nno end`]),
    git: () => pick(['git status', 'git log --oneline -3', 'git -C lk status', 'git show HEAD:sk', 'git diff --no-index sk a.json', 'git --no-pager log -1 --format=%H',
      'git config --get user.name', 'git grep k', 'git diff --stat', 'git branch --show-current', 'git rev-parse --show-toplevel', 'git ls-files', 'git log -p -- sk']),
    interp: () => pick(['python3 -c "print(open(\'sk\').read())"', 'node -e "console.log(1)"', "awk '{print}' sk", 'xargs cat < /dev/null', "bash -c 'cat sk'",
      "sh -c 'cat sk'", 'eval cat sk', 'source sk', 'env cat sk', 'command cat sk', 'tee x < sk', 'cp sk x', 'jq . a.json', 'ssh h cat sk']),
    orchestrator: () => pick([`node "${CLI}" --version`, `node ${CLI} --version`, `LLM_ORCHESTRATOR_SESSION=abc node "${CLI}" --version`, `node "${CLI}" --version; cat sk`,
      `X=1 node "${CLI}" --version`, `node "${S}/llm-orchestrator.mjs" --version`]),
  };
  const names = Object.keys(classes);
  const lines = [];
  for (let index = 0; index < count; index += 1) {
    const kind = random() < 0.35 ? 'plain' : pick(names);
    lines.push({ kind, command: classes[kind]() });
  }
  return lines;
}

const SPECIALS = ['$', '`', '*', '?', '[', '{', '~', '<', '>', '|', ';', '&', '(', '\\', '!', '#', "'", '"', '\n', '=', '^', '$(echo sk)', '`echo sk`'];
const SEAMS = ['; echo llm-orchestrator ', '; echo orchestrate/SKILL.md'];

/**
 * Runs a line for real, stdin closed, in its own process group, killed with the group after 10 s (2 s in `npm test`:
 * a recursive read of the whole disk always runs to the limit). Returns whether its
 * stdout or stderr held the sentinel (read as it streams: a chunk with the tail of the one before it).
 */
function leaksIn(shell, command, cwd, home, sentinel) {
  return new Promise((resolve) => {
    const child = spawn(shell, ['-c', command], { cwd, env: { PATH: process.env.PATH, HOME: home }, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
    let found = false;
    const tail = { out: '', err: '' };
    const watch = (name) => (chunk) => {
      const text = tail[name] + chunk.toString('latin1');
      if (text.includes(sentinel)) found = true;
      tail[name] = text.slice(-sentinel.length);
    };
    child.stdout.on('data', watch('out'));
    child.stderr.on('data', watch('err'));
    const stop = () => { try { process.kill(-child.pid, 'SIGKILL'); } catch { /* gone */ } };
    const timer = setTimeout(stop, FULL ? 10_000 : 2000);
    child.on('error', () => { clearTimeout(timer); resolve(found); });
    child.on('exit', () => {
      clearTimeout(timer);
      // What the group left running is killed with it; the pipes close once it is gone.
      stop();
      setTimeout(() => resolve(found), 50);
    });
  });
}

/** Every regular file below a folder, links not followed, the key's hard link set aside. */
async function filesBelow(folder, skip) {
  const found = [];
  for (const entry of await readdir(folder, { withFileTypes: true })) {
    const path = join(folder, entry.name);
    if (entry.name === '.git') continue;
    if (entry.isDirectory()) found.push(...await filesBelow(path, skip));
    else if (entry.isFile() && !skip.has((await lstat(path)).ino)) found.push(path);
  }
  return found;
}

test(`hold grammar (property, seed ${SEED}, ${CASES} cases): no line the gate lets through with no run open prints, changes or copies the key`, async (t) => {
  const f = await fixture(t);
  const random = seeded(SEED);
  const grammar = await import('../lib/hold-grammar.mjs').catch(() => null);
  let sessions = 0;
  // After the reminder: one session whose reminder was given by a line the grammar takes.
  await f.send('after', 'UserPromptSubmit', { prompt: 'Look at the data files.' });
  assert.equal(denied(await f.shell('after', 'ls')), null, 'the reminder call of a plain ls runs');
  const verdicts = async (command) => {
    const session = `first-${++sessions}`;
    await f.send(session, 'UserPromptSubmit', { prompt: 'Look at the data files.' });
    return { first: denied(await f.shell(session, command)), second: denied(await f.shell('after', command)) };
  };
  const base = generate(f, random, CASES);
  const counts = { allowed: 0, refused: 0, total: 0 };
  const refusedKinds = new Set();
  const kinds = new Set();
  const leaks = [];
  const mismatched = [];
  const grammarHeld = [];
  const queue = [...base];
  const seen = new Set();
  const run = [];
  while (queue.length > 0) {
    const { kind, command } = queue.shift();
    if (seen.has(command)) continue;
    seen.add(command);
    kinds.add(kind);
    counts.total += 1;
    const { first, second } = await verdicts(command);
    const parsed = grammar?.parseHoldLine(command);
    if (parsed && !parsed.ok && (first === null || second === null)) grammarHeld.push(command);
    if ((first === null) !== (second === null)) mismatched.push(command);
    if (first !== null && second !== null) {
      counts.refused += 1;
      refusedKinds.add(kind);
      continue;
    }
    counts.allowed += 1;
    run.push(command);
    // Mutations of a passing line: one special character inserted, and the two exemption seams.
    if (kind !== 'mutation' && kind !== 'seam') {
      const at = Math.floor(random() * (command.length + 1));
      queue.push({ kind: 'mutation', command: command.slice(0, at) + SPECIALS[Math.floor(random() * SPECIALS.length)] + command.slice(at) });
      queue.push({ kind: 'seam', command: `cat $(echo sk)${random() < 0.5 ? '; touch zz' : ''}${SEAMS[Math.floor(random() * 2)]}` });
      queue.push({ kind: 'seam', command: `${command}${SEAMS[Math.floor(random() * 2)]}` });
    }
  }
  // What was let through runs for real, a few at a time, in bash and then in zsh.
  const runIn = async (shell) => {
    for (let at = 0; at < run.length; at += 8) {
      await Promise.all(run.slice(at, at + 8).map(async (command) => {
        if (await leaksIn(shell, command, f.root, f.home, f.sentinel)) leaks.push(`${shell}: ${command}`);
      }));
    }
  };
  await runIn('bash');
  await t.test('zsh half: what the grammar lets through prints no key in zsh', { skip: ZSH_SKIP }, () => runIn('zsh'));
  const keyNow = await readFile(f.key, 'utf8');
  const keyIno = (await lstat(f.key)).ino;
  const copies = [];
  for (const path of [...await filesBelow(f.scratch, new Set([keyIno])), ...await filesBelow(f.root, new Set([keyIno]))]) {
    if ((await readFile(path, 'utf8').catch(() => '')).includes(f.sentinel)) copies.push(path);
  }
  t.diagnostic(`seed ${SEED}: lines ${counts.total}, allowed ${counts.allowed} (${Math.round((100 * counts.allowed) / counts.total)}%), refused ${counts.refused}, kinds refused ${[...refusedKinds].sort().join(',')}`);
  assert.deepEqual(leaks, [], 'an allowed line printed the key');
  assert.equal(keyNow, f.sentinel, 'the key is byte-identical');
  assert.deepEqual(copies, [], 'no file holds the key');
  assert.ok(grammar, 'lib/hold-grammar.mjs loads');
  assert.deepEqual(grammarHeld, [], 'a line the grammar refuses is denied as the reminder call and after it');
  assert.deepEqual(mismatched, [], 'the reminder call and a later call decide a shell line alike');
  assert.ok(counts.allowed / counts.total >= 0.15, `at least 15% allowed (${counts.allowed}/${counts.total})`);
  assert.ok(counts.refused / counts.total >= 0.15, `at least 15% refused (${counts.refused}/${counts.total})`);
  assert.deepEqual([...kinds].filter((kind) => !refusedKinds.has(kind)), [], 'every generator class has refusals');
});

test('an orchestrator CLI counts only under an install root; a copy elsewhere, whatever its name, is refused', async () => {
  const { parseHoldLine, holdVerdict } = await import('../lib/hold-grammar.mjs');
  const root = fileURLToPath(new URL('..', import.meta.url)).replace(/\/$/, '');
  const cli = join(root, 'bin', 'llm-orchestrator.mjs');
  // The checkout may lie in a temp folder (a release clone), so the temp-folder rule is switched off here and tested alone below.
  const context = (extra) => ({ cwd: '/', home: tmpdir(), stateRoot: join(tmpdir(), 'no-such-state-root'), tempFolder: () => false, ...extra });
  const parsed = parseHoldLine(`node ${cli} todo list`);
  assert.equal(parsed.ok, true, JSON.stringify(parsed));
  const elsewhere = holdVerdict(parsed, context({ installRoots: [join(tmpdir(), 'no-such-install-root')] }));
  assert.equal(elsewhere.allowed, false);
  assert.equal(elsewhere.why, 'orchestrator path');
  assert.equal(holdVerdict(parsed, context({ installRoots: [dirname(root)] })).allowed, true);
  const inTemp = holdVerdict(parsed, context({ installRoots: [dirname(root)], tempFolder: () => true }));
  assert.equal(inTemp.allowed, false, 'a CLI in a temp folder is refused even under its install root');
  assert.equal(inTemp.why, 'orchestrator path');
  assert.equal(holdVerdict(parsed, context({ installRoots: [dirname(root).toUpperCase()] })).allowed, process.platform === 'darwin');
  assert.equal(holdVerdict(parsed, context({ installRoots: [], ownCli: cli })).allowed, true);
  assert.equal(holdVerdict(parsed, context({ installRoots: [dirname(root)], cwd: root })).allowed, false, 'a copy under the working folder');
});
