// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
/**
 * The differential matrix behind tests/vocabulary-differential.test.mjs: task types × every phase name and label ×
 * every role name and synonym, run through `route` (in process), `strategy decide` and `dispatch` (as commands) of one
 * package tree. The v1.12.21 answers are frozen in tests/fixtures/vocabulary-v1.12.21.json, so the test needs no git.
 *
 * Regenerate the fixture (only when the matrix itself changes):
 *   git archive v1.12.21 | tar -x -C <dir>
 *   node tests/vocabulary-matrix.mjs --freeze <dir> tests/fixtures/vocabulary-v1.12.21.json
 * Every command runs in a temporary HOME, state root and project: nothing reaches the real ledger.
 */
import { execFile } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { cpus, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);

/** Areas whose floors differ: none, a cheap one, a standard one, a review-heavy one, one with a non-writing floor, the top one. */
export const AREAS = ['none', 'ui-cosmetic', 'api-crud', 'business-logic', 'payments', 'major-architecture'];

/** Agent names that are not the package's own roles, and spellings of its own. */
const FOREIGN_ROLES = ['general-purpose', 'Explore', 'Plan', 'claude', 'explorer', 'worker', 'default', 'generalist',
  'feature-dev:code-reviewer', 'api-builder'];

const literal = (value) => value && !/[<>|]/.test(value) && value !== value.toUpperCase();

/** `--phase X` / `--role X` values written in docs and workflows of a tree (placeholders left out). */
export function documentedValues(root) {
  const phases = new Set();
  const roles = new Set();
  const files = [];
  for (const dir of ['docs', 'workflows', 'policies', 'skills', 'commands', 'agents']) {
    const walk = (path) => {
      let entries = [];
      try { entries = readdirSync(path, { withFileTypes: true }); } catch { return; }
      for (const entry of entries) {
        if (entry.isDirectory()) walk(join(path, entry.name));
        else if (entry.name.endsWith('.md')) files.push(join(path, entry.name));
      }
    };
    walk(join(root, dir));
  }
  for (const doc of ['README.md', 'SKILL.md', 'protocol.md']) files.push(join(root, doc));
  for (const file of files) {
    let text = '';
    try { text = readFileSync(file, 'utf8'); } catch { continue; }
    for (const [, flag, value] of text.matchAll(/--(phase|role)[ =]([A-Za-z][A-Za-z0-9:_.-]*)/g)) {
      if (!literal(value)) continue;
      (flag === 'phase' ? phases : roles).add(value);
    }
  }
  return { phases: [...phases].sort(), roles: [...roles].sort() };
}

/** The first cell of every phase table row in a tree's workflows ("Plan / design", "TDD"). */
function workflowLabels(root) {
  const labels = new Set();
  for (const name of readdirSync(join(root, 'workflows'))) {
    const lines = readFileSync(join(root, 'workflows', name), 'utf8').split('\n');
    let inTable = false;
    for (const line of lines) {
      if (/^\| *Phase *\|/.test(line)) { inTable = true; continue; }
      if (!line.startsWith('|')) { inTable = false; continue; }
      if (!inTable || /^\|[-| ]+\|$/.test(line)) continue;
      const cell = line.split('|')[1].trim();
      if (cell) labels.add(cell);
    }
  }
  return [...labels];
}

/** The matrix axes, read from a tree's registries, workflows and docs. */
export function buildLists(root) {
  const read = (name) => JSON.parse(readFileSync(join(root, 'registries', name), 'utf8'));
  const matrix = read('routing-matrix.json');
  const advisor = read('learning.json').advisor;
  const roleFile = read('agent-roles.json');
  const ids = roleFile.roles.map((role) => role.id);
  const docs = documentedValues(root);
  const phases = [...new Set([
    ...Object.values(matrix.task_flows).flatMap((flow) => flow.phases.map((entry) => entry.phase)),
    ...advisor.decision_phases, ...advisor.extra_phases, ...Object.keys(advisor.phase_aliases),
    ...workflowLabels(root), ...docs.phases, 'explore',
  ])];
  const roles = [...new Set([
    ...ids, ...ids.map((id) => `llm-orchestrator:${id}`), 'Backend-Fixer', 'CODE-REVIEWER',
    ...FOREIGN_ROLES, ...Object.keys(roleFile.role_aliases ?? {}), ...docs.roles,
  ])];
  return { task_types: Object.keys(matrix.task_flows), phases, roles, areas: AREAS };
}

const compact = (pair) => (pair ? pair.replace(/ /g, '') : '-');

/** `route` in process: the pair and review floor per area, or null when it refuses. */
async function routeAll(root, lists, only = null) {
  const { run: route } = await import(join(resolve(root), 'bin', 'route.mjs'));
  const priced = (task, phase, role, area) => {
    const argv = ['--task', task, ...(phase ? ['--phase', phase] : []), ...(role ? ['--role', role] : []), '--area', area, '--json'];
    try {
      const out = JSON.parse(route(argv));
      return `${compact(out.pair)}/${compact(out.review_floor)}`;
    } catch {
      return null;
    }
  };
  const result = {};
  for (const task of lists.task_types) {
    for (const phase of ['', ...lists.phases]) {
      for (const role of ['', ...lists.roles]) {
        if (only && !only[task]?.[phase]?.[role]) continue;
        // area `none` is not a risk-floor area to the old route; leaving --area out is the same request there.
        const first = priced(task, phase, role, 'none') ?? priceNoArea(route, task, phase, role);
        if (first === null) continue;
        const row = [first];
        for (const area of lists.areas.slice(1)) row.push(priced(task, phase, role, area) ?? 'refused');
        ((result[task] ??= {})[phase] ??= {})[role] = row.join(' ');
      }
    }
  }
  return result;
}

function priceNoArea(route, task, phase, role) {
  try {
    const out = JSON.parse(route(['--task', task, ...(phase ? ['--phase', phase] : []), ...(role ? ['--role', role] : []), '--json']));
    return `${compact(out.pair)}/${compact(out.review_floor)}`;
  } catch {
    return null;
  }
}

function sandbox() {
  const home = mkdtempSync(join(tmpdir(), 'vocab-matrix-'));
  const project = join(home, 'project');
  mkdirSync(join(project, '.git'), { recursive: true });
  const env = { PATH: process.env.PATH, HOME: home, LLM_ORCHESTRATOR_STATE: join(home, 'state'), XDG_STATE_HOME: join(home, 'xdg'), LLM_ORCHESTRATOR_HEADLESS: '1' };
  return { home, project, env };
}

async function pool(jobs, width = Math.max(4, Math.min(12, cpus().length))) {
  const results = new Array(jobs.length);
  let next = 0;
  await Promise.all(Array.from({ length: width }, async () => {
    while (next < jobs.length) {
      const index = next;
      next += 1;
      results[index] = await jobs[index]();
    }
  }));
  return results;
}

async function command(root, box, script, args) {
  try {
    const { stdout } = await run(process.execPath, [join(resolve(root), 'bin', script), ...args], { cwd: box.project, env: box.env, timeout: 30000, maxBuffer: 1 << 24 });
    return { ok: true, stdout };
  } catch {
    return { ok: false, stdout: '' };
  }
}

/**
 * The command combinations: every task type × every phase with no role, every role at the first phase of the task
 * type's flow, and each flow phase with the roles it seats. Pricing of every phase × role is `route`'s part of the matrix.
 */
export function commandCombos(lists, flows) {
  const combos = [];
  for (const task of lists.task_types) {
    for (const phase of lists.phases) combos.push([task, phase, '']);
    for (const role of lists.roles) combos.push([task, flows[task][0].phase, role]);
    for (const { phase, roles = [] } of flows[task].slice(1)) for (const role of roles) combos.push([task, phase, role]);
  }
  return combos;
}

/** `strategy decide` and `dispatch --dry-run` per combination: accepted (and the dispatch's tier), or refused. */
async function commandsAll(root, lists, flows, only = null) {
  const box = sandbox();
  try {
    const combos = commandCombos(lists, flows);
    const decide = {};
    const dispatch = {};
    const jobs = combos.map(([task, phase, role]) => async () => {
      const key = `${task}|${phase}|${role}`;
      const roleArgs = role ? ['--role', role] : [];
      if (!only || only.decide[key] !== undefined) {
        const out = await command(root, box, 'strategy.mjs', ['decide', '--task-type', task, '--phase', phase, ...roleArgs, '--tags', 'node,cli', '--project', box.project, '--state-root', join(box.home, 'state'), '--no-require', '--json']);
        if (out.ok) decide[key] = 1;
        else if (only) decide[key] = null;
      }
      if (!only || only.dispatch[key] !== undefined) {
        const out = await command(root, box, 'dispatch.mjs', ['--task-type', task, '--phase', phase, ...roleArgs, '--area', 'none', '--dry-run', '--harness', 'claude', '--project', box.project, '--json']);
        if (out.ok) {
          const brief = JSON.parse(out.stdout).dispatch;
          dispatch[key] = `${brief.tier}${brief.thinking_level}`;
        } else if (only) dispatch[key] = null;
      }
    });
    await pool(jobs);
    return { decide, dispatch };
  } finally {
    rmSync(box.home, { recursive: true, force: true });
  }
}

/** Every answer of one tree. `only` (a frozen result) limits the run to what that result accepted. */
export async function evaluate(root, lists, flows, only = null) {
  const route = await routeAll(root, lists, only?.route ?? null);
  const commands = await commandsAll(root, lists, flows, only ? { decide: only.decide, dispatch: only.dispatch } : null);
  return { route, ...commands };
}

if (process.argv[2] === '--freeze') {
  const [, , , oldRoot, out] = process.argv;
  const lists = buildLists(oldRoot);
  const matrix = JSON.parse(readFileSync(join(oldRoot, 'registries', 'routing-matrix.json'), 'utf8'));
  const flows = Object.fromEntries(Object.entries(matrix.task_flows).map(([task, flow]) => [task, flow.phases.map(({ phase, roles }) => ({ phase, roles: roles ?? [] }))]));
  const result = await evaluate(oldRoot, lists, flows);
  const fixture = {
    _attribution: 'llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving',
    version: '1.12.21',
    note: 'Frozen answers of v1.12.21 (tests/vocabulary-matrix.mjs --freeze). route: task → phase → role → "pair/review_floor" per area in `areas` order; decide and dispatch: "TASK|phase|role" of every accepted call (dispatch: its tier and thinking level). Absent means refused.',
    lists,
    flows,
    ...result,
  };
  writeFileSync(out, `${JSON.stringify(fixture)}\n`);
  process.stdout.write(`route ${Object.values(result.route).reduce((n, byPhase) => n + Object.values(byPhase).reduce((m, byRole) => m + Object.keys(byRole).length, 0), 0)} decide ${Object.keys(result.decide).length} dispatch ${Object.keys(result.dispatch).length}\n`);
}
