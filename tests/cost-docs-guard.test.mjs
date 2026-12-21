// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// The docs side of the cost invariant: a figure the docs quote as a dispatch brief prints is marked as the brief marks it,
// and the routing policy names the seat the router actually picks.
//
//   M3   policies/routing.md, the `--cheapest-thinking` item: on S T3 WITH candidates the pick is Muse Ember 1.1 `max`
//        (37 @ $0.0882, tests/router.test.mjs:397-400); GPT-6.1 Terra `high` is the pick only WITHOUT candidates. Today
//        the item says "GPT-6.1 Terra `high`, with or without candidates" (policies/routing.md ~747).
//   Docs a `dispatch:` sample line (README.md, docs/**, SKILL.md, protocol.md) quoting `about ~?$X per task` for a seat
//        whose registry point is carried (`usd_estimated`) or bridged ends with `(estimated, not measured)`, as dispatch
//        prints it; its model is a registry key or a registry api id.
//   Site the published site's brief samples (../site-llm, or LLM_ORCHESTRATOR_SITE_DIR: index.html with its orders-data
//        JSON, llms.txt, llms-full.txt; skipped with a message when the directory is absent): a brief whose `dispatch:` line
//        is marked `(estimated, not measured)` marks EVERY `$` figure of its why/evidence lines (`~` before or `estimated`
//        after), as dispatch prints them; a brief whose dispatch line is unmarked (a sample printed on the day of an older
//        run) marks none.
import './state-preload.mjs';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

import { printedFigures, root, runCli } from './cost-registry-fixture.mjs';

const read = (path) => readFileSync(join(root, path), 'utf8');

// ---------------------------------------------------------------------------
// M3
// ---------------------------------------------------------------------------

test('M3: policies/routing.md names Muse Ember `max` 37 @ $0.0882 for S T3 with candidates, and Terra only beside "without candidates"', () => {
  const item = read('policies/routing.md').split(/\n\s*\n/).flatMap((paragraph) => paragraph.split(/\n(?=\d+\. )/)).find((entry) => /^\s*8\. `--cheapest-thinking`/.test(entry)) ?? assert.fail('the --cheapest-thinking item moved');
  const s3 = item.slice(item.indexOf('`S T3`'));
  assert.ok(item.includes('`S T3`'), 'the item no longer names S T3');
  assert.doesNotMatch(item, /with or without candidates/, 'the item still says one pick "with or without candidates"');
  const clauses = s3.split(/;\s|\.\s|\.$/).map((clause) => clause.replace(/\s+/g, ' ').trim()).filter(Boolean);
  const ember = clauses.find((clause) => clause.includes('Muse Ember')) ?? assert.fail(`no Muse Ember for S T3 in: ${s3.replace(/\s+/g, ' ')}`);
  assert.match(ember, /0\.0882/, `the Muse Ember clause has no $0.0882: ${ember}`);
  assert.match(ember, /with candidates|--include-candidates|includeCandidates/, `the Muse Ember clause does not say it is the with-candidates pick: ${ember}`);
  const terra = clauses.filter((clause) => /Terra/.test(clause));
  assert.ok(terra.length > 0, 'the item no longer names the Terra pick');
  for (const clause of terra) assert.match(clause, /without candidates/, `Terra is named outside the without-candidates case: ${clause}`);
});

// ---------------------------------------------------------------------------
// Docs `dispatch:` samples
// ---------------------------------------------------------------------------

const registry = JSON.parse(read('models/top-models.json'));
const allModels = [...registry.models, ...(registry.candidates ?? [])];

/** The registry model a docs sample names: by key, else by an api id of any harness. */
function modelNamed(name) {
  return allModels.find((model) => model.key === name) ?? allModels.find((model) => Object.values(model.api_ids ?? {}).includes(name)) ?? null;
}

/** Carried (`usd_estimated`) or bridged (no measured score, a bridge map point): the brief marks its cost estimated. */
function costIsEstimated(model, effort) {
  const point = model.measured?.[effort] ?? null;
  if (typeof point?.score === 'number') return point.usd_estimated === true;
  return typeof model.estimated?.[effort]?.usd_per_task === 'number';
}

const DISPATCH_LINE = /^dispatch: ([WSXF] T[\d-]+) — (\S+) \(effort (\w+)\), role [\w-]+, about (~?\$[\d.]+) per task(.*)$/;
const MARK = ' (estimated, not measured)';

const DOC_FILES = (() => {
  const found = ['README.md', 'SKILL.md', 'protocol.md'];
  const walk = (directory) => {
    for (const name of readdirSync(join(root, directory))) {
      const path = `${directory}/${name}`;
      if (statSync(join(root, path)).isDirectory()) { if (name !== 'superpowers') walk(path); } else if (name.endsWith('.md')) found.push(path);
    }
  };
  walk('docs');
  return found;
})();

const samples = DOC_FILES.flatMap((file) => read(file).split('\n').map((line, index) => ({ file, number: index + 1, line })).filter((entry) => /^dispatch: .*about ~?\$\d/.test(entry.line)));

test('GUARD: the docs hold dispatch samples to check, and each parses as the brief prints it', () => {
  assert.ok(samples.length >= 5, `only ${samples.length} dispatch samples found`);
  const unparsed = samples.filter((entry) => !DISPATCH_LINE.test(entry.line)).map((entry) => `${entry.file}:${entry.number}: ${entry.line}`);
  assert.deepEqual(unparsed, []);
});

test('docs: every dispatch sample names a registry model (a key or an api id)', () => {
  const unknown = samples.map((entry) => ({ ...entry, match: DISPATCH_LINE.exec(entry.line) })).filter((entry) => entry.match && !modelNamed(entry.match[2]))
    .map((entry) => `${entry.file}:${entry.number}: ${entry.match[2]} is not a registry key or api id${allModels.some((model) => model.key === `${entry.match[2]}-5`) ? ` (the key is ${entry.match[2]}-5)` : ''}`);
  assert.deepEqual(unknown, [], `${unknown.length} sample(s) name a model the registry does not have`);
});

test('docs: a dispatch sample of a carried or bridged seat ends with `(estimated, not measured)`', () => {
  const unmarked = [];
  for (const entry of samples) {
    const match = DISPATCH_LINE.exec(entry.line);
    // A sample naming no registry model is the test above's finding; the closest key prices it here.
    const model = match && (modelNamed(match[2]) ?? modelNamed(`${match[2]}-5`));
    if (!model) continue;
    const estimated = costIsEstimated(model, match[3]);
    if (estimated && !entry.line.endsWith(MARK)) unmarked.push(`${entry.file}:${entry.number}: ${model.key} ${match[3]} is ${model.measured?.[match[3]]?.usd_estimated ? 'carried' : 'bridged'}: ${entry.line}`);
    if (!estimated && entry.line.includes('estimated')) unmarked.push(`${entry.file}:${entry.number}: ${model.key} ${match[3]} is measured but marked: ${entry.line}`);
  }
  assert.deepEqual(unmarked, [], `${unmarked.length} sample(s) disagree with the brief's marker`);
});

test('GUARD: a real dispatch --dry-run prints the format the docs guard parses, marked for a carried seat', () => {
  const result = runCli(root, 'bin/dispatch.mjs', ['--task-type', 'BUG_FIX', '--phase', 'fix', '--role', 'backend-fixer', '--complexity', 'MODERATE', '--harness', 'claude', '--dry-run']);
  assert.equal(result.status, 0, result.stderr);
  const line = result.stdout.split('\n').find((entry) => entry.startsWith('dispatch: ')) ?? assert.fail('no dispatch line');
  const match = DISPATCH_LINE.exec(line);
  assert.ok(match, `the docs guard does not parse the real line: ${line}`);
  const model = modelNamed(match[2]) ?? assert.fail(`the real line names ${match[2]}, not a registry model`);
  assert.equal(line.endsWith(MARK), costIsEstimated(model, match[3]), `the real line's marker disagrees with the registry: ${line}`);
  assert.equal(match[4].startsWith('~'), costIsEstimated(model, match[3]), `the real line's ~ disagrees with the registry: ${line}`);
});

// ---------------------------------------------------------------------------
// Site brief samples
// ---------------------------------------------------------------------------

const SITE_DIR = process.env.LLM_ORCHESTRATOR_SITE_DIR || join(root, '..', 'site-llm');
const SITE_FILES = ['index.html', 'llms.txt', 'llms-full.txt'];
const siteAbsent = !existsSync(SITE_DIR) && `the site directory ${SITE_DIR} is absent (set LLM_ORCHESTRATOR_SITE_DIR to check it)`;
const BRIEF_CONTINUATION = /^(?:why|evidence|complexity|profile|learning|budget|note|next|to deviate|credit):? /;

const plain = (line) => line.replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').trim();

/** The brief samples of a site file: [{ where, lines: [{ where, text }] }], a `dispatch:` line and its brief lines after it. */
function siteBriefs(file, base = SITE_DIR) {
  const text = readFileSync(join(base, file), 'utf8');
  const briefs = [];
  let open = null;
  text.split('\n').forEach((raw, index) => {
    const line = plain(raw);
    const where = `${file}:${index + 1}`;
    if (line.startsWith('dispatch: ')) { open = { where, lines: [{ where, text: line }] }; briefs.push(open); return; }
    if (open && BRIEF_CONTINUATION.test(line)) { open.lines.push({ where, text: line }); return; }
    open = null;
  });
  // index.html carries the same briefs again in its orders-data JSON (the tabs of the examples).
  const data = /<script type="application\/json" id="orders-data">([\s\S]*?)<\/script>/.exec(text);
  if (data) {
    const at = text.slice(0, data.index).split('\n').length;
    for (const order of JSON.parse(data[1])) {
      const lines = (order.brief ?? []).map((entry, index) => ({ where: `${file}:${at} orders-data[${order.id}].brief[${index}]`, text: entry }));
      if (lines.length > 0 && lines[0].text.startsWith('dispatch: ')) briefs.push({ where: lines[0].where, lines });
    }
  }
  return briefs;
}

test('GUARD: the site holds brief samples to check', { skip: siteAbsent }, () => {
  const briefs = SITE_FILES.filter((file) => existsSync(join(SITE_DIR, file))).flatMap((file) => siteBriefs(file));
  assert.ok(briefs.length >= 5, `only ${briefs.length} brief samples found under ${SITE_DIR}`);
  assert.ok(briefs.some((brief) => brief.lines.length > 1), 'no brief sample with a why or evidence line was found');
  assert.ok(briefs.some((brief) => brief.where.includes('orders-data')), 'the orders-data JSON of index.html was not read');
});

/**
 * The figures of the briefs that disagree with their marker. A dispatch line (and any other brief line) is judged by its
 * brief's marker. An `evidence:` line is MIXED (lib/dispatch-evidence.mjs prints the seat's cost and the tier below's
 * cost, each with its own marker), so each of its figures is judged by its own consistency: `~` before it and the word
 * `estimated` after it together, or neither (`$2.91 per task (measured)`).
 */
function briefDisagreements(briefs) {
  const wrong = [];
  for (const brief of briefs) {
    const estimated = brief.lines[0].text.endsWith(MARK);
    for (const { where, text } of brief.lines) {
      for (const entry of printedFigures(text)) {
        if (text.startsWith('evidence: ')) {
          const tilde = entry.figure.startsWith('~');
          if (tilde !== entry.marked) wrong.push(`${where}: ${entry.figure} has ${tilde ? 'a ~ but no (estimated) word' : 'an (estimated) word but no ~'}: ${text.slice(0, 160)}`);
          continue;
        }
        const marked = entry.marked || entry.figure.startsWith('~');
        if (estimated && !marked) wrong.push(`${where}: ${entry.figure} is unmarked in an estimated brief: ${text.slice(0, 160)}`);
        if (!estimated && marked) wrong.push(`${where}: ${entry.figure} is marked in a measured brief: ${text.slice(0, 160)}`);
      }
    }
  }
  return wrong;
}

test('site: a brief whose dispatch line is estimated marks every $ figure of its lines, an unmarked one none', { skip: siteAbsent }, () => {
  const wrong = briefDisagreements(SITE_FILES.filter((file) => existsSync(join(SITE_DIR, file))).flatMap((file) => siteBriefs(file)));
  assert.deepEqual(wrong, [], `${wrong.length} site brief figure(s) disagree with their dispatch line's marker`);
});

test('briefs: a measured seat beside an estimated tier below passes on its mixed evidence line', () => {
  const brief = {
    where: 'synthetic:1',
    lines: [
      { where: 'synthetic:1', text: 'dispatch: X T3 — claude-opus-5-5 (effort medium), role code-reviewer, about $2.91 per task (measured)' },
      { where: 'synthetic:2', text: 'evidence: $2.91 per task (measured) on X T3 vs ~$2.00 (estimated) on S T3, the tier below: ~$0.91 (estimated) more' },
    ],
  };
  assert.deepEqual(briefDisagreements([brief]), []);
});

test('briefs: an evidence figure with a ~ but no (estimated) word, or the reverse, is flagged', () => {
  const brief = (evidence) => ({
    where: 'synthetic:1',
    lines: [
      { where: 'synthetic:1', text: 'dispatch: X T3 — claude-opus-5-5 (effort medium), role code-reviewer, about $2.91 per task (measured)' },
      { where: 'synthetic:2', text: evidence },
    ],
  });
  const tildeOnly = briefDisagreements([brief('evidence: $2.91 per task (measured) on X T3 vs ~$2.00 on S T3, the tier below: ~$0.91 (estimated) more')]);
  assert.equal(tildeOnly.length, 1, `expected one flag for the ~ figure without the word: ${tildeOnly.join('\n')}`);
  assert.match(tildeOnly[0], /~\$2\.00 has a ~ but no \(estimated\) word/);
  const wordOnly = briefDisagreements([brief('evidence: $2.91 per task (measured) on X T3 vs $2.00 (estimated) on S T3, the tier below: ~$0.91 (estimated) more')]);
  assert.equal(wordOnly.length, 1, `expected one flag for the (estimated) word without the ~: ${wordOnly.join('\n')}`);
  assert.match(wordOnly[0], /\$2\.00 has an \(estimated\) word but no ~/);
});

// ---------------------------------------------------------------------------
// Site prose: every flow-total figure carries `~` and the word `estimated` after it (the frozen marker split, t553)
// ---------------------------------------------------------------------------

/** A site line that prints a flow total: `est.`, `estimated total`, `prints a total`, `Estimated whole-flow`, or `$N on the Claude|Codex ladder`. */
const SITE_TOTAL_LINE = /\best\. |\bestimated total\b|\bprints a total\b|Estimated whole-flow|\$\d[\d.]* (?:estimated )?on the (?:Claude|Codex) ladder/;
/** A historical sample printed on the day of an older run keeps that day's figures. */
const HISTORICAL = /as printed on the day of the run/;

/** The `$` figures of the site's flow-total lines and orders-data totals that lack the `~` before them: [{ where, figure }]. */
function siteTotalsUnmarked(base = SITE_DIR) {
  const unmarked = [];
  // A total's figure carries `~` before it and the word after it (`~$40.46 estimated on the Claude ladder`); a label before
  // the figure (`est. ~$40.46`, `estimated total of ~$40.46`) does not mark it.
  const check = (where, text) => {
    for (const entry of printedFigures(text)) {
      if (!entry.figure.startsWith('~') || !entry.marked) unmarked.push(`${where}: ${entry.figure} in: ${text.slice(0, 160)}`);
    }
  };
  for (const file of SITE_FILES.filter((name) => existsSync(join(base, name)))) {
    const text = readFileSync(join(base, file), 'utf8');
    text.split('\n').forEach((raw, index) => {
      const line = plain(raw);
      if (SITE_TOTAL_LINE.test(line) && !HISTORICAL.test(line)) check(`${file}:${index + 1}`, line);
    });
    const data = /<script type="application\/json" id="orders-data">([\s\S]*?)<\/script>/.exec(text);
    if (data) {
      const at = text.slice(0, data.index).split('\n').length;
      for (const order of JSON.parse(data[1])) {
        if (typeof order.total === 'string') check(`${file}:${at} orders-data[${order.id}].total`, order.total);
      }
    }
  }
  return unmarked;
}

test('site: every flow-total $ figure (total lines and orders-data totals) is marked with ~ and followed by estimated', { skip: siteAbsent }, () => {
  const unmarked = siteTotalsUnmarked();
  assert.deepEqual(unmarked, [], `${unmarked.length} flow-total figure(s) of the site lack the ~ marker:\n${unmarked.join('\n')}`);
});

test('docs: the same brief rule holds for the repository docs (README.md, docs/**, SKILL.md, protocol.md)', () => {
  const briefs = DOC_FILES.flatMap((file) => siteBriefs(file, root));
  assert.ok(briefs.some((brief) => brief.lines.length > 1), 'GUARD: no docs brief sample with a why or evidence line');
  const wrong = briefDisagreements(briefs);
  assert.deepEqual(wrong, [], `${wrong.length} docs brief figure(s) disagree with their dispatch line's marker`);
});

// ---------------------------------------------------------------------------
// Site Fable seats: Fable is the advisor's seat, and no other seat of a site example shows it
// ---------------------------------------------------------------------------

/** A site line that names Fable as a model of an example seat (the advisor, a prose sentence about Fable in general, and the F tier are not that). */
const FABLE_WORD = /fable/i;
const ADVISOR_OR_FRONTIER = /advisor|\bF\s*·?\s*T3\b/i;
/** A seat token that is not the frontier tier: `X · fable`, `X·T3`, `X T3`, `dispatch: X T3`, or a bare `· fable` next to a tier. */
const NON_FRONTIER_SEAT = /\b[WSX]\s*·\s*T?\d|\b[WSX] T\d|\bX seat\b|\bdispatch: [WSX] T\d|·\s*fable\b|fable\s*·\s*(?:low|medium|high|xhigh|max)\b/i;

/** The site lines that name Fable as a seat's model: [{ where, text }]. orders-data is read ticket by ticket and brief line by brief line. */
function siteFableSeats(base = SITE_DIR) {
  const found = [];
  for (const file of SITE_FILES.filter((name) => existsSync(join(base, name)))) {
    const text = readFileSync(join(base, file), 'utf8');
    const data = /<script type="application\/json" id="orders-data">([\s\S]*?)<\/script>/.exec(text);
    const at = data ? text.slice(0, data.index).split('\n').length : -1;
    text.split('\n').forEach((raw, index) => {
      if (index + 1 === at) return;
      const line = plain(raw);
      if (FABLE_WORD.test(line)) found.push({ where: `${file}:${index + 1}`, text: line });
    });
    if (data) {
      for (const order of JSON.parse(data[1])) {
        for (const [index, ticket] of (order.tickets ?? []).entries()) {
          const line = ticket.join(' · ');
          if (FABLE_WORD.test(line)) found.push({ where: `${file}:${at} orders-data[${order.id}].tickets[${index}]`, text: line });
        }
        for (const [index, line] of (order.brief ?? []).entries()) {
          if (FABLE_WORD.test(line)) found.push({ where: `${file}:${at} orders-data[${order.id}].brief[${index}]`, text: line });
        }
      }
    }
  }
  return found;
}

test('site: Fable is named only on the advisor seat (or in prose about Fable), never on an X, S or W seat', { skip: siteAbsent }, () => {
  const offenders = siteFableSeats().filter(({ text }) => !ADVISOR_OR_FRONTIER.test(text) && NON_FRONTIER_SEAT.test(text));
  assert.deepEqual(offenders, [], `${offenders.length} site line(s) put fable on a non-advisor seat:\n${offenders.map(({ where, text }) => `${where}: ${text.slice(0, 140)}`).join('\n')}`);
});
