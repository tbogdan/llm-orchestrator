// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// Shared by the review seat tests (tests/review-seat.*.test.mjs): a seeded generator and a registry model fixture. Not a test file.
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { reviewContext } from '../lib/router.mjs';
import { loadMatrix } from '../lib/router.mjs';

/** A small seeded generator (mulberry32): the same seed, the same cases. */
export function random(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
export const TIERS = ['W', 'S', 'X', 'F'];

/** A registry model: `measured` and `estimated` map an effort to `[score, usd_per_task]`. */
export function model({ key, provider = 'anthropic', tier, measured = {}, estimated = {} }) {
  const points = Object.fromEntries(EFFORTS.map((effort) => [effort, { score: null, usd_per_task: null }]));
  for (const [effort, [score, usd]] of Object.entries(measured)) points[effort] = { score, usd_per_task: usd };
  const entry = {
    key, display_name: key, provider, ladder: provider === 'openai' ? 'codex' : 'claude', admission: 'incumbent', tier, eligible_tiers: [tier],
    api_ids: { codex: null, claude: null, opencode: null, kilo: null }, canonical_api_id: key, context_window: null, max_output_tokens: null,
    thinking: { control: 'effort', levels: EFFORTS, always_on: false },
    price: { input_usd_per_mtok: 1, output_usd_per_mtok: 5, cache_read_usd_per_mtok: null, cache_write_multiplier: null },
    long_context_surcharge: null, measured: points, indices: { thinking_cost_index: {}, marginal_thinking: {} },
    caps: { max_effort: 'max', share_max: null }, notes: [], sources: [], observed_at: '2026-12-09', price_as_of: '2026-12-09', price_source: 'fixture',
  };
  if (Object.keys(estimated).length > 0) {
    entry.estimated = Object.fromEntries(Object.entries(estimated).map(([effort, [score, usd]]) => [effort, { score, usd_per_task: usd, bridges: [] }]));
  }
  return entry;
}

export const registry = (models) => ({ schema_version: 1, models: [...models].sort((a, b) => a.key.localeCompare(b.key)) });

/**
 * The fixed baseline commit for the differential tests: the last release commit before the 1.12.30 router rewrite
 * (d149247). A fixed commit, not HEAD: HEAD moves with every commit, so a baseline read from HEAD changes under the tests.
 */
export const BASELINE = 'd149247';

// The baseline's bridge reader parsed the English of its own estimate note (`bridge model(s): `). Today's producer writes a
// count-aware note and carries the bridge models as the structural field `estimate_bridges` (lib/router.mjs bridgeList), and the
// baseline's reader cannot parse that note. Its reader is given the same structural read here; the decision logic is untouched.
const BASELINE_BRIDGE_READER = /function bridgeList\(row\) \{[\s\S]*?\n\}/;
const STRUCTURAL_BRIDGE_READER = "function bridgeList(row) { if (row?.estimated !== true) return ''; return (row.estimate_bridges ?? []).join(', ') || 'none named'; }";

/** The router as committed at BASELINE, loaded beside today's lib/ (its relative imports and URLs pointed at lib/). */
export async function headRouter() {
  const root = fileURLToPath(new URL('..', import.meta.url));
  const libUrl = pathToFileURL(join(root, 'lib', 'router.mjs')).href;
  const committed = execFileSync('git', ['show', `${BASELINE}:lib/router.mjs`], { cwd: root, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
  if (!BASELINE_BRIDGE_READER.test(committed)) throw new Error(`${BASELINE}: bridgeList not found in lib/router.mjs`);
  const source = committed
    .replace(BASELINE_BRIDGE_READER, STRUCTURAL_BRIDGE_READER)
    .replace(/from '\.\/([^']+)'/g, (_, file) => `from '${new URL(file, libUrl).href}'`)
    .replace(/import\.meta\.url/g, JSON.stringify(libUrl))
    // The baseline reads the seats from `matrix.resolution`, which the registry derivation (lib/seats.mjs) replaced: give it the
    // same table, built from the current data, so only the code under test differs.
    .replace("matrixCache = JSON.parse(readFileSync(MATRIX_URL, 'utf8'));", "matrixCache = __legacyMatrix(JSON.parse(readFileSync(MATRIX_URL, 'utf8')), JSON.parse(readFileSync(MODELS_URL, 'utf8')));");
  const seatsUrl = new URL('seats.mjs', libUrl).href;
  const legacy = `import { seatFor as __seatFor } from ${JSON.stringify(seatsUrl)};
function __legacyMatrix(matrix, registry) {
  const resolution = {};
  for (const pair of matrix.pairs) {
    resolution[pair] = {};
    for (const ladder of Object.keys(matrix.ladders)) {
      const seat = __seatFor(registry, matrix, { ladder, pair });
      resolution[pair][ladder] = seat ? { ...seat } : null;
    }
  }
  return { ...matrix, resolution };
}
`;
  const file = join(mkdtempSync(join(tmpdir(), 'router-head-')), 'router-head.mjs');
  writeFileSync(file, `${legacy}${source}`);
  return import(pathToFileURL(file).href);
}

/**
 * A seat's equal-score options with its review context built the one way (lib/router.mjs reviewContext): the
 * review flag (`reviewSeat` or `seat: 'review'`), the writer (`writerModel`, `writerEffort`; `writerMechanical` makes it the
 * ledger's mechanical-phase dispatch) and the harness. Every other option is passed through.
 */
export function withCtx(options = {}) {
  const { reviewSeat, seat, writerModel = null, writerEffort = null, writerMechanical = false, ...rest } = options;
  const ctx = reviewContext({
    reviewFloor: reviewSeat === true || seat === 'review', harness: options.harness ?? null, topModels: options.topModels ?? null,
    ...(writerMechanical
      ? { ledger: [{ kind: 'dispatch', phase: loadMatrix().mechanical_phases[0], model: writerModel, effort: writerEffort }] }
      : { writerName: writerModel, writerEffort }),
  });
  return { ...rest, ctx };
}
