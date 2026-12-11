// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// Docs versus code (advisor strategy card s-cfdf0faaa6, integrity audit item 11, the S6 class): every backticked
// `llm-orchestrator ...` command in SKILL.md, protocol.md, policies/*.md and docs/REFERENCE.md, and every command the work-items
// text builders of lib/flow-gate.mjs print, parses: the subcommand exists and the CLI accepts its flags.
// What this adds to the existing coverage: tests/group10-printed-commands.test.mjs runs the commands of the gate's refusals and
// nudges (denialFor and the nudge builders it lists) but not the documents, the defer nudge, the work-items builders
// (todoIntakeFor, todoStopFor, todoCloseLine, followUpNoteFor, the carry note while it exists) nor the close refusal that lists open
// items; tests/coherence.test.mjs checks README flags and `--help` subcommands only.
// Each command runs through the real CLI in a temporary project, state root and home, its placeholders filled with a value of the
// shape asked (the first of `a|b` alternatives, optional `[...]` parts included). Acting forms run in their asking form: no
// `--apply`, `--yes`, `--run` or `--probe`; a dispatch runs with `--dry-run`. A state answer (no run open, no such item) is not a
// rejection; a usage text, an unknown subcommand, option or value is.
import './state-preload.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import * as gate from '../lib/flow-gate.mjs';
import { skippableIds } from '../lib/tool-use.mjs';

const run = promisify(execFile);
const ROOT = fileURLToPath(new URL('../', import.meta.url));
const BIN = join(ROOT, 'bin', 'llm-orchestrator.mjs');
const DOCS = ['SKILL.md', 'protocol.md', 'docs/REFERENCE.md', ...readdirSync(join(ROOT, 'policies')).filter((name) => name.endsWith('.md')).map((name) => `policies/${name}`)];
const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('LLM_ORCHESTRATOR_') && !name.startsWith('CLAUDE')));
// The first line of a parser's rejection (as tests/group10-printed-commands.test.mjs reads it), and an unknown subcommand of the entry point.
const REJECTED = /^(Usage|Unknown|Missing value|.*\bneeds --|.*\bis required\b|.*\bnot a number\b|Invalid|Unexpected argument|.*\btakes no value\b|.*\bmust be one of\b|unknown option)/i;
/** A command span: optional `NAME=value` words, an optional `npx [--yes]` or `node <path>/bin/`, then the CLI and its arguments. */
const COMMAND = /^((?:[A-Z_]+=\S+\s+)*)(?:npx\s+(?:--yes\s+)?|node\s+\S*?)?llm-orchestrator(?:\.mjs)?\s+(\S.*)$/;

/** The commands in one text: each single-line code span that runs this package. */
function commandsIn(text) {
  const spans = [...text.replaceAll('\\`', '`').matchAll(/`([^`\n]+)`/g)].map((match) => match[1].trim());
  return spans.map((span) => COMMAND.exec(span)).filter(Boolean).map((match) => ({ env: match[1].trim(), rest: match[2].trim(), span: match[0] }));
}

/**
 * A mention names a step rather than giving a command to run: a span with `...`, or at most two bare words and no flag or
 * placeholder (`dispatch`, `budget spend`, `strategy decide`, `init`, `report`). Mentions are not run; the subcommand they name is
 * still checked by the next test.
 */
const mention = (rest) => /(^|\s)(\.\.\.|…)(\s|$)/.test(rest) || (rest.split(/\s+/).length <= 2 && !/[-<"|]/.test(rest));

/** The words of a command, placeholders filled; null for a mention. */
function fill(rest, project) {
  if (mention(rest)) return null;
  const words = rest.replace(/[[\]]/g, ' ').match(/(?:"[^"]*"|'[^']*'|<[^>]*>|[^\s"'<])+/g) ?? [];
  const args = words.map((word) => {
    let value = word.replace(/^(["'])(.*)\1$/, '$2');
    const holder = /<([^>]+)>/.exec(value);
    const inner = holder ? holder[1] : value;
    let filled;
    if (inner.includes('|')) filled = inner.split('|').find((option) => option && option !== '…' && option !== '...');
    else if (!holder) return value;
    else if (/^(id)$/i.test(inner)) filled = 't1';
    else if (/^(n|N|count)$/.test(inner)) filled = '1';
    else if (/^(TYPE|TASK_TYPE)$/.test(inner)) filled = 'INVESTIGATION';
    else if (/^(h|harness)$/.test(inner)) filled = 'claude';
    else if (/^tool/.test(inner)) filled = 'serena';
    else if (/^(dir|ROOT|path)$/i.test(inner)) filled = project;
    else if (/^key$/.test(inner)) filled = '0123456789ab';
    else if (/\.md$/i.test(inner)) filled = 'card.md';
    else if (/^a,b$/.test(inner)) filled = 'a,b';
    else filled = 'free text';
    value = holder ? value.replace(holder[0], filled) : filled;
    return value;
  });
  if (args.length === 0) return null;
  // The asking form of what acts outside the sandbox, as tests/group10-printed-commands.test.mjs runs them.
  let out = args.filter((word) => !['--apply', '--yes', '--run', '--probe'].includes(word));
  if (out[0] === 'dispatch') out = [...out, '--dry-run'];
  return out.map((word) => (word === '.' ? project : word));
}

async function sandbox(t) {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'docs-commands-')));
  t.after(() => rm(base, { recursive: true, force: true }));
  const project = join(base, 'project');
  await mkdir(join(project, '.git'), { recursive: true });
  await writeFile(join(project, 'card.md'), '## When\nx\n## Steps\nx\n## Traps\nx\n## Verify\nx\n');
  await writeFile(join(project, 'PACKET.md'), 'decision packet\n');
  return { base, project };
}

/** Run every command; return the ones the CLI rejects, with where each was found. */
async function rejected(base, project, commands) {
  const jobs = new Map();
  for (const { env, rest, where } of commands) {
    const args = fill(rest, project);
    if (!args) continue;
    const vars = Object.fromEntries(env.split(/\s+/).filter(Boolean).map((pair) => [pair.slice(0, pair.indexOf('=')), pair.slice(pair.indexOf('=') + 1)]));
    const key = JSON.stringify([args, vars]);
    if (!jobs.has(key)) jobs.set(key, { args, vars, where });
  }
  const queue = [...jobs.values()];
  const results = [];
  const worker = async () => {
    for (let job = queue.shift(); job; job = queue.shift()) {
      const env = { ...cleanEnv(), HOME: base, LLM_ORCHESTRATOR_STATE: join(base, 'state'), LLM_ORCHESTRATOR_SESSION: 's1', CLAUDE_PROJECT_DIR: project, ...job.vars };
      const out = await run(process.execPath, [BIN, ...job.args], { cwd: project, env, encoding: 'utf8', timeout: 30_000 })
        .then((result) => ({ code: 0, ...result }), (error) => ({ code: error.code, stdout: error.stdout, stderr: error.stderr }));
      results.push({ ...job, ...out });
    }
  };
  await Promise.all(Array.from({ length: 6 }, worker));
  return { count: jobs.size, bad: results.filter((result) => REJECTED.test(String(result.stderr ?? '').trim()) || /^Unknown|Usage: llm-orchestrator <install/m.test(String(result.stdout ?? '')))
    .map((result) => `${result.where}: \`llm-orchestrator ${result.args.join(' ')}\` → ${String(result.stderr || result.stdout).trim().split('\n')[0].slice(0, 200)}`) };
}

test('docs: every backticked `llm-orchestrator ...` command in SKILL.md, protocol.md, policies/*.md and docs/REFERENCE.md parses through the CLI', async (t) => {
  const { base, project } = await sandbox(t);
  const commands = DOCS.flatMap((file) => commandsIn(readFileSync(join(ROOT, file), 'utf8')).map((command) => ({ ...command, where: file })));
  const { count, bad } = await rejected(base, project, commands);
  console.log(`docs commands run: ${count}`);
  assert.ok(count >= 25, `only ${count} commands found in the documents`);
  assert.deepEqual(bad, []);
});

test('docs: every subcommand a document names after `llm-orchestrator` is one the entry point dispatches', () => {
  const help = readFileSync(BIN, 'utf8');
  const known = new Set([...help.matchAll(/case '([a-z0-9-]+)':/g)].map((match) => match[1]));
  const named = DOCS.flatMap((file) => commandsIn(readFileSync(join(ROOT, file), 'utf8')).map(({ rest }) => [file, rest.split(/\s+/)[0]]));
  const unknown = named.filter(([, word]) => !known.has(word) && !/^-/.test(word) && word !== '...' && word !== '…').map(([file, word]) => `${file}: ${word}`);
  assert.deepEqual([...new Set(unknown)], []);
});

test('builders: every command the work-items texts, the defer nudge and the close refusal over open items print parses through the CLI', async (t) => {
  const { base, project } = await sandbox(t);
  const cli = 'llm-orchestrator';
  const items = [{ id: 't1', title: 'an open finding', status: 'open', kind: 'finding' }, { id: 't2', title: 'a handed-off finding', status: 'handoff', kind: 'finding', reason: 'later' }];
  const texts = [
    ['todoIntakeFor', gate.todoIntakeFor(cli, { items, open: 1, handed: 1 })],
    ['todoStopFor', gate.todoStopFor(cli, { items })],
    ['todoCloseLine', gate.todoCloseLine?.(cli, items)],
    ['todoCarryNoteFor', gate.todoCarryNoteFor?.(cli, items)],
    ['followUpNoteFor', gate.followUpNoteFor(cli, items)],
    ['deferNudgeFor', gate.deferNudgeFor(cli)],
    ...['INVESTIGATION', 'FEATURE', 'BUG_FIX'].map((type) => [`denial close_incomplete with items (${type})`, gate.denialFor(cli, 'close_incomplete', { missing: [], capture: false, review: null, todo: items, replacing: false, type })]),
  ].filter(([, text]) => typeof text === 'string' && text);
  const commands = texts.flatMap(([where, text]) => commandsIn(text).map((command) => ({ ...command, where })));
  const { count, bad } = await rejected(base, project, commands);
  console.log(`builder commands run: ${count}`);
  assert.ok(count >= 5, `only ${count} commands found in the builders`);
  assert.deepEqual(bad, []);
});

test('builders: when the gate refuses a bare `todo add`, the prefixed command it prints parses through the CLI', async (t) => {
  const { base, project } = await sandbox(t);
  const state = join(base, 'state');
  const send = (payload, at) => gate.handleHook({ payload: { session_id: 's1', cwd: project, ...payload }, project, env: { LLM_ORCHESTRATOR_STATE: state, LLM_ORCHESTRATOR_SKIP_TOOLS: skippableIds().join(',') }, home: base, now: at });
  await send({ hook_event_name: 'UserPromptSubmit', prompt: 'investigate why the nightly export is slow on large accounts' }, Date.parse('2026-12-09T10:00:00Z'));
  const answer = await send({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'llm-orchestrator todo add --kind finding --title "a bare add"' } }, Date.parse('2026-12-09T10:00:02Z'));
  const reason = answer?.hookSpecificOutput?.permissionDecision === 'deny' ? answer.hookSpecificOutput.permissionDecisionReason : '';
  // Nothing to check until the refusal exists (tests/own1.test.mjs D1 pins that it does).
  const commands = commandsIn(reason).map((command) => ({ ...command, where: 'todo add refusal' }));
  const { bad } = await rejected(base, project, commands);
  assert.deepEqual(bad, []);
});
