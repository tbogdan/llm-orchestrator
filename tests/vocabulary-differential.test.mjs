// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// Differential test against v1.12.21 (review 13/14): task types × every phase name and label × every role name and
// synonym, through `route`, `strategy decide` and `dispatch`. The v1.12.21 answers are frozen in
// tests/fixtures/vocabulary-v1.12.21.json (tests/vocabulary-matrix.mjs --freeze), so no git is needed. It fails on any
// call v1.12.21 accepted that is now refused, and on any writer or reviewer priced lower than in v1.12.21.
import './state-preload.mjs';
import { FULL } from './full-suite.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { documentedValues, evaluate } from './vocabulary-matrix.mjs';
import { cheapSeatExemption } from '../lib/router.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const frozen = JSON.parse(readFileSync(join(root, 'tests', 'fixtures', 'vocabulary-v1.12.21.json'), 'utf8'));
const registry = JSON.parse(readFileSync(join(root, 'registries', 'agent-roles.json'), 'utf8')).roles;

const TIERS = 'WSXF';
const LEVELS = ['T0', 'T1', 'T2', 'T3', 'T4', 'T5'];
/** A compact pair (`ST2`, `WT0-T1`) as [tier, top level]; `-` (none) ranks below every pair. */
const rank = (pair) => {
  const match = /^([WSXF])(T[0-5])(?:-(T[0-5]))?$/.exec(pair);
  return match ? [TIERS.indexOf(match[1]), LEVELS.indexOf(match[3] ?? match[2])] : [-1, -1];
};
const below = (a, b) => {
  const [ta, la] = rank(a);
  const [tb, lb] = rank(b);
  return ta < tb || (ta === tb && la < lb);
};

// A package role that cannot write and reviews nothing (any case, any prefix or synonym) may be priced lower: the
// read-only scouts. Every other name, a foreign agent included, is a writer or a reviewer here.
const SYNONYMS = { explorer: 'explore', generalist: 'general' };
const isReviewer = (role) => /(?<!p)review/.test(role.toLowerCase()) || role.toLowerCase().endsWith('adversarial-skeptic');
const readOnly = (role) => {
  const id = role.replace(/^llm-orchestrator[:-]/i, '').toLowerCase();
  const entry = registry.find((row) => row.id === (SYNONYMS[id] ?? id));
  return Boolean(entry) && entry.permission_profile !== 'RW' && !isReviewer(role);
};
const guarded = (role) => role === '' || !readOnly(role);

const flows = frozen.flows;
const matrix = JSON.parse(readFileSync(join(root, 'registries', 'routing-matrix.json'), 'utf8'));
const floors = matrix.risk_floors;
// The one allowed difference from v1.12.21 for a writer: a cheap-seat exemption (cheapSeatExemption, the registry's
// cheap_seat_exemptions) takes the phase's own pair in place of the area floor. Only that cell, and only that pair, is allowed.
const exemptTo = (task, phase, role, area, cell) => {
  const entry = cheapSeatExemption({ task_type: task, phase, role, area }, matrix);
  const own = matrix.task_flows[task]?.phases.find((row) => row.phase === phase)?.pair;
  return Boolean(entry) && own !== undefined && cell.split('/')[0] === own.replace(/\s/g, '');
};
const nonWriting = new Set(Object.keys(floors).filter((area) => floors[area].non_writing));

/** `npm test` asks every fifth frozen answer, `npm run test:full` each one. */
let turn = 0;
const part = (table) => Object.fromEntries(Object.entries(table).filter(() => FULL || turn++ % 5 === 0));
const asked = {
  ...frozen,
  route: Object.fromEntries(Object.entries(frozen.route).map(([task, byPhase]) => [task, Object.fromEntries(Object.entries(byPhase).map(([phase, byRole]) => [phase, part(byRole)]))])),
  decide: part(frozen.decide),
  dispatch: part(frozen.dispatch),
};

test('every call v1.12.21 accepted is accepted, and no writer or reviewer is priced lower', { timeout: 600000 }, async () => {
  const now = await evaluate(root, frozen.lists, flows, asked);
  const refused = [];
  const cheaper = [];
  for (const [task, byPhase] of Object.entries(asked.route)) {
    for (const [phase, byRole] of Object.entries(byPhase)) {
      for (const [role, row] of Object.entries(byRole)) {
        const was = row.split(' ');
        const is = now.route[task]?.[phase]?.[role]?.split(' ');
        const call = `route --task ${task}${phase ? ` --phase "${phase}"` : ''}${role ? ` --role "${role}"` : ''}`;
        if (!is) { refused.push(call); continue; }
        was.forEach((cell, index) => {
          const area = frozen.lists.areas[index];
          if (cell === 'refused') return;
          if (is[index] === 'refused') { refused.push(`${call} --area ${area}`); return; }
          const [pairWas, floorWas] = cell.split('/');
          const [pairIs, floorIs] = is[index].split('/');
          if (guarded(role) && (below(pairIs, pairWas) || below(floorIs, floorWas)) && !exemptTo(task, phase, role, area, is[index])) cheaper.push(`${call} --area ${area}: ${cell} -> ${is[index]}`);
        });
      }
    }
  }
  for (const [key, was] of Object.entries(asked.decide)) {
    if (was && !now.decide[key]) refused.push(`strategy decide ${key}`);
  }
  for (const [key, was] of Object.entries(asked.dispatch)) {
    const is = now.dispatch[key];
    if (!is) { refused.push(`dispatch ${key}`); continue; }
    const role = key.split('|')[2];
    if (guarded(role) && below(is, was)) cheaper.push(`dispatch ${key}: ${was} -> ${is}`);
  }
  // `--role general-purpose` (Claude Code's own agent) routes as it did. One deliberate change: whoever writes takes the
  // area's implementation floor in every phase, so in an area with a `non_writing` floor it is priced higher, never lower.
  const drift = [];
  for (const [task, byPhase] of Object.entries(asked.route)) {
    for (const [phase, byRole] of Object.entries(byPhase)) {
      const was = byRole['general-purpose']?.split(' ');
      const is = now.route[task]?.[phase]?.['general-purpose']?.split(' ');
      if (!was) continue;
      frozen.lists.areas.forEach((area, index) => {
        if (is?.[index] !== was[index] && !nonWriting.has(area) && !exemptTo(task, phase, 'general-purpose', area, is?.[index] ?? '')) drift.push(`${task} ${phase} ${area}: ${was[index]} -> ${is?.[index]}`);
      });
    }
  }
  for (const [key, was] of Object.entries(asked.dispatch)) if (key.endsWith('|general-purpose') && now.dispatch[key] !== was) drift.push(key);
  assert.deepEqual(drift, [], 'general-purpose routes as in v1.12.21');
  assert.deepEqual(refused.slice(0, 40), [], `${refused.length} call(s) v1.12.21 accepted are refused now`);
  assert.deepEqual(cheaper.slice(0, 40), [], `${cheaper.length} writer or reviewer seat(s) priced lower than v1.12.21`);
});

test('every --phase and --role written in the docs and workflows is in the frozen matrix', () => {
  const { phases, roles } = documentedValues(root);
  assert.deepEqual(phases.filter((phase) => !frozen.lists.phases.includes(phase)), []);
  assert.deepEqual(roles.filter((role) => !frozen.lists.roles.includes(role)), []);
});

// The commands themselves, in a sandbox HOME and state root (no real ledger).
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';

function cli(script, args) {
  const home = mkdtempSync(join(tmpdir(), 'vocab-cli-'));
  const project = join(home, 'project');
  mkdirSync(join(project, '.git'), { recursive: true });
  try {
    const env = { PATH: process.env.PATH, HOME: home, LLM_ORCHESTRATOR_STATE: join(home, 'state'), LLM_ORCHESTRATOR_HEADLESS: '1' };
    const filled = args.map((word) => word.replaceAll('$PROJECT', project).replaceAll('$HOME', home));
    if (script === 'strategy.mjs' && filled[0] === 'add') writeFileSync(join(home, 'card.md'), '## When\n- a\n## Steps\n- b\n## Traps\n- c\n## Verify\n- d\n');
    const out = spawnSync(process.execPath, [join(root, 'bin', script), ...filled], { cwd: project, env, encoding: 'utf8' });
    return { status: out.status, stdout: out.stdout, stderr: out.stderr };
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

test('strategy decide, add, match and explored accept the same phases, CONFIG plan included', () => {
  const cls = ['--task-type', 'CONFIG', '--phase', 'plan', '--tags', 'node,cli', '--project', '$PROJECT', '--state-root', '$HOME/state'];
  for (const args of [['decide', ...cls, '--no-require'], ['match', ...cls], ['explored', ...cls, '--result', 'same'],
    ['add', ...cls, '--title', 'A card', '--file', '$HOME/card.md']]) {
    const out = cli('strategy.mjs', args);
    assert.equal(out.status, 0, `strategy ${args[0]}: ${out.stderr}`);
  }
});

test('a role that is not a package role is routed with one note; explore stays for the evidence roles', () => {
  const base = ['--task-type', 'FEATURE', '--area', 'none', '--dry-run', '--harness', 'claude', '--project', '$PROJECT'];
  for (const role of ['api-builder', 'feature-dev:code-reviewer', 'general-purpose']) {
    const out = cli('dispatch.mjs', [...base, '--phase', 'implementation', '--role', role]);
    assert.equal(out.status, 0, out.stderr);
    const notes = out.stderr.split('\n').filter((line) => line.startsWith('note: role '));
    assert.equal(notes.length, 1, out.stderr);
    assert.match(notes[0], new RegExp(`role ${role} is unknown to the package.*Package roles: orchestrator, .*backend-fixer`));
  }
  const known = cli('dispatch.mjs', [...base, '--phase', 'implementation', '--role', 'BACKEND-FIXER']);
  assert.equal(known.status, 0, known.stderr);
  assert.doesNotMatch(known.stderr, /unknown to the package/);
  for (const role of ['api-builder', 'general-purpose', 'backend-fixer', 'code-reviewer']) {
    const out = cli('dispatch.mjs', [...base, '--phase', 'explore', '--role', role]);
    assert.equal(out.status, 1, `explore with ${role}`);
    assert.match(out.stderr, /Unknown phase explore/);
  }
  for (const role of ['explore', 'Route-Data-Flow-Tracer', 'llm-orchestrator:production-telemetry-collector']) {
    assert.equal(cli('dispatch.mjs', [...base, '--phase', 'explore', '--role', role]).status, 0, `explore with ${role}`);
  }
  const route = cli('route.mjs', ['--task', 'FEATURE', '--phase', 'implementation', '--role', 'api-builder']);
  assert.equal(route.status, 0, route.stderr);
  assert.equal(route.stderr.split('\n').filter((line) => line.startsWith('note: role ')).length, 1);
});
