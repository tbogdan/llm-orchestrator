// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// lib/cost-figure.mjs: the one helper every printed or emitted cost goes through. Contract (the builder creates the module):
//
//   pointCost(point)               -> { usd, usd_estimated }   a registry point ({ usd_per_task }) or a ranked row
//                                     ({ est_usd_per_task }); null or a point with no cost -> { usd: null, usd_estimated: false }
//   costFlag(...sources)           -> boolean   true iff ANY source (a point, a row or a cost) has `usd_estimated === true`;
//                                     null and undefined sources are skipped; a BRIDGED point (`estimated: true` WITH a cost,
//                                     `usd_per_task` or `est_usd_per_task`) is flagged too (owner decision: a bridged point's
//                                     cost counts as estimated everywhere); `estimated: true` with no cost is no cost flag
//   costFields(source)             -> { est_usd_per_task, usd_estimated? }   `usd_estimated: true` only when flagged; the key
//                                     is ABSENT for a measured cost, never false
//   derivedCost(key, usd, ...sources) -> { [key]: usd, [`${key}_estimated`]?: true }   a saving, total or mean derived from
//                                     the sources: the sibling flag is present (true) iff any source is flagged
//   renderCost(cost, { unit })     -> text   `$0.78/task estimated`, `$0.78/task`; unit defaults to `/task`; null -> `—`
//   sumCost(costs)                 -> { usd, usd_estimated, count, estimatedCount }   carried costs stay in the sum
import './state-preload.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';

const figure = await import('../lib/cost-figure.mjs').catch((error) => ({ importError: error }));
const need = (name) => {
  assert.ok(!figure.importError, `lib/cost-figure.mjs does not exist yet: ${figure.importError?.message}`);
  assert.equal(typeof figure[name], 'function', `lib/cost-figure.mjs does not export ${name}`);
  return figure[name];
};

test('pointCost reads a registry point and a ranked row, with the carried flag', () => {
  const pointCost = need('pointCost');
  assert.deepEqual(pointCost({ score: 31, usd_per_task: 0.78, usd_estimated: true }), { usd: 0.78, usd_estimated: true });
  assert.deepEqual(pointCost({ score: 31, usd_per_task: 0.78 }), { usd: 0.78, usd_estimated: false });
  assert.deepEqual(pointCost({ est_usd_per_task: 0.4104, usd_estimated: true }), { usd: 0.4104, usd_estimated: true });
  assert.deepEqual(pointCost({ score: 31, usd_per_task: 0, usd_estimated: true }), { usd: 0, usd_estimated: true }, 'zero is a figure');
  for (const missing of [null, undefined, {}, { usd_per_task: null, usd_estimated: true }]) {
    assert.deepEqual(pointCost(missing), { usd: null, usd_estimated: false }, `no cost: ${JSON.stringify(missing)}`);
  }
});

test('costFlag is an OR over every source: one carried point flags the figure, a score estimate does not', () => {
  const costFlag = need('costFlag');
  assert.equal(costFlag({ usd_estimated: true }), true);
  assert.equal(costFlag({ usd_estimated: true }, { usd_per_task: 1 }), true, 'the first alone');
  assert.equal(costFlag({ usd_per_task: 1 }, { usd_estimated: true }), true, 'the last alone');
  assert.equal(costFlag({ usd_per_task: 1 }, { est_usd_per_task: 2 }), false);
  assert.equal(costFlag({ usd_per_task: 1 }, null, undefined), false, 'null sources are skipped');
  assert.equal(costFlag(null, { usd_estimated: true }), true);
  assert.equal(costFlag(), false, 'no sources, no flag');
  assert.equal(costFlag({ usd_estimated: false }), false);
  // Flipped by the owner decision (a bridged point's cost counts as estimated everywhere): a bridged point with a cost is
  // flagged, a bare `estimated: true` with no cost is not.
  assert.equal(costFlag({ usd_per_task: 1, estimated: true }), true, 'a bridged registry point with a cost is an estimated cost');
  assert.equal(costFlag({ est_usd_per_task: 1, estimated: true }), true, 'a bridged ranked row with a cost is an estimated cost');
  assert.equal(costFlag({ estimated: true }), false, 'estimated: true with no cost is no cost flag');
  assert.equal(costFlag({ estimated: true, usd_per_task: null }), false, 'a bridged point with a null cost has nothing to flag');
});

test('a bridged point (estimated: true with a cost) reads as a flagged cost through pointCost, costFields and derivedCost', () => {
  const [pointCost, costFields, derivedCost] = [need('pointCost'), need('costFields'), need('derivedCost')];
  assert.deepEqual(pointCost({ score: 25, usd_per_task: 0.3496, estimated: true }), { usd: 0.3496, usd_estimated: true });
  assert.deepEqual(pointCost({ est_usd_per_task: 0.3496, estimated: true }), { usd: 0.3496, usd_estimated: true });
  assert.deepEqual(pointCost({ estimated: true }), { usd: null, usd_estimated: false });
  assert.deepEqual(costFields({ est_usd_per_task: 0.3496, estimated: true }), { est_usd_per_task: 0.3496, usd_estimated: true });
  assert.deepEqual(derivedCost('saved_usd', 0.0796, { est_usd_per_task: 0.3496, estimated: true }, { est_usd_per_task: 0.27 }), { saved_usd: 0.0796, saved_usd_estimated: true });
});

test('costFields emits est_usd_per_task and usd_estimated: true only for a carried cost (the key is absent otherwise)', () => {
  const costFields = need('costFields');
  assert.deepEqual(costFields({ usd_per_task: 0.78, usd_estimated: true }), { est_usd_per_task: 0.78, usd_estimated: true });
  const measured = costFields({ usd_per_task: 0.78 });
  assert.deepEqual(measured, { est_usd_per_task: 0.78 });
  assert.equal('usd_estimated' in measured, false, 'a measured cost has no usd_estimated key, not even false');
  assert.deepEqual(costFields(null), { est_usd_per_task: null });
  assert.deepEqual(costFields({ usd_per_task: null, usd_estimated: true }), { est_usd_per_task: null }, 'no figure, nothing to flag');
  assert.deepEqual(costFields({ est_usd_per_task: 2, usd_estimated: true }), { est_usd_per_task: 2, usd_estimated: true }, 'a row reads as a point');
});

test('derivedCost puts the sibling flag `<key>_estimated` when any source is carried, and no key when none is', () => {
  const derivedCost = need('derivedCost');
  const carried = { usd_per_task: 4.2185, usd_estimated: true };
  const measured = { usd_per_task: 3.8081 };
  assert.deepEqual(derivedCost('saved_usd', 0.4104, carried, measured), { saved_usd: 0.4104, saved_usd_estimated: true });
  assert.deepEqual(derivedCost('saved_usd', 0.4104, measured, carried), { saved_usd: 0.4104, saved_usd_estimated: true }, 'either side');
  const clean = derivedCost('saved_usd', 0.4104, measured, { usd_per_task: 4.2185 });
  assert.deepEqual(clean, { saved_usd: 0.4104 });
  assert.equal('saved_usd_estimated' in clean, false, 'absent, never false');
  assert.deepEqual(derivedCost('savings_usd_per_task', 0, carried, carried), { savings_usd_per_task: 0, savings_usd_per_task_estimated: true }, 'a zero saving of carried points is still estimated');
  assert.deepEqual(derivedCost('mean_usd_per_task', null, carried), { mean_usd_per_task: null }, 'no figure, nothing to flag');
});

test('renderCost: the word style, null, zero and the two-decimals-or-more rule', () => {
  const renderCost = need('renderCost');
  assert.equal(renderCost({ usd: 0.78, usd_estimated: true }), '$0.78/task estimated');
  assert.equal(renderCost({ usd: 0.78, usd_estimated: false }), '$0.78/task');
  assert.equal(renderCost({ usd: 0.78 }), '$0.78/task');
  assert.equal(renderCost({ usd: 3.1 }), '$3.10/task', 'two decimals at least');
  assert.equal(renderCost({ usd: 4 }), '$4.00/task');
  assert.equal(renderCost({ usd: 0.248 }), '$0.248/task', 'more decimals are kept');
  assert.equal(renderCost({ usd: 0.87984 }), '$0.8798/task', 'rounded to four');
  assert.equal(renderCost({ usd: 0.4104, usd_estimated: true }), '$0.4104/task estimated');
  assert.equal(renderCost({ usd: 0 }), '$0.00/task', 'zero is a figure');
  assert.equal(renderCost({ usd: 0, usd_estimated: true }), '$0.00/task estimated');
  assert.equal(renderCost({ usd: null }), '—');
  assert.equal(renderCost({ usd: null, usd_estimated: true }), '—', 'no figure, no marker');
  assert.equal(renderCost({ usd: 3.44, usd_estimated: true }, { unit: '' }), '$3.44 estimated');
  assert.equal(renderCost({ usd: 0.88 }, { unit: ' per task' }), '$0.88 per task');
  assert.equal(renderCost({ usd: 0.88, usd_estimated: true }, { unit: ' per task' }), '$0.88 per task estimated');
  assert.equal(renderCost(need('pointCost')({ usd_per_task: 0.78, usd_estimated: true })), '$0.78/task estimated', 'a pointCost result renders as it is');
});

test('sumCost keeps carried costs in the sum and counts them; nulls are skipped', () => {
  const sumCost = need('sumCost');
  const measured = sumCost([{ usd: 1.5 }, { usd: 2.25 }]);
  assert.deepEqual(measured, { usd: 3.75, usd_estimated: false, count: 2, estimatedCount: 0 });
  const mixed = sumCost([{ usd: 1.5, usd_estimated: true }, { usd: 2.25 }, { usd: 0.25, usd_estimated: true }]);
  assert.deepEqual(mixed, { usd: 4, usd_estimated: true, count: 3, estimatedCount: 2 }, 'the carried costs stay in the total, which carries the flag');
  assert.deepEqual(sumCost([{ usd: 1 }, { usd: null }, null, undefined]), { usd: 1, usd_estimated: false, count: 1, estimatedCount: 0 }, 'a null is not a dispatch');
  assert.deepEqual(sumCost([]), { usd: null, usd_estimated: false, count: 0, estimatedCount: 0 });
  assert.equal(sumCost([{ usd: 0.1 }, { usd: 0.2 }]).usd, 0.3, 'rounded to four decimals, not 0.30000000000000004');
  assert.equal(need('renderCost')(mixed, { unit: '' }), '$4.00 estimated', 'a sum renders with its flag');
});

test('renderCost: a negative figure puts the sign before the prefix and the `$`', () => {
  const renderCost = need('renderCost');
  assert.equal(renderCost({ usd: -0.5 }), '-$0.50/task');
  assert.equal(renderCost({ usd: -0.5, usd_estimated: true }), '-$0.50/task estimated');
  assert.equal(renderCost({ usd: -0.5, usd_estimated: true }, { prefix: '~' }), '-~$0.50/task estimated', 'the sign goes before the prefix');
  assert.equal(renderCost({ usd: -0.31 }, { digits: 2, unit: '' }), '-$0.31');
});

test('renderCost: a tiny negative figure never prints `-$0.00` (no negative zero)', () => {
  const renderCost = need('renderCost');
  for (const usd of [-0.00001, -0.000049, -0]) {
    for (const options of [{}, { digits: 2 }, { digits: 2, unit: '' }]) {
      const text = renderCost({ usd }, options);
      assert.doesNotMatch(text, /-~?\$0\.0+(?![\d]*[1-9])/, `${usd} ${JSON.stringify(options)} prints a negative zero: ${text}`);
      assert.doesNotMatch(text, /\$-/, `${usd} ${JSON.stringify(options)} puts the sign after the $: ${text}`);
    }
  }
});

test('renderCost: a huge figure prints digits, never an exponent', () => {
  const renderCost = need('renderCost');
  for (const usd of [1e21, 1e25, -1e21]) {
    const text = renderCost({ usd });
    assert.doesNotMatch(text, /e[+-]/i, `${usd} prints an exponent: ${text}`);
    assert.match(text, /^-?\$\d+\.\d{2}\/task$/, `${usd}: ${text}`);
  }
  assert.doesNotMatch(renderCost({ usd: 1e21 }, { digits: 2 }), /e\+/i, 'with fixed digits too');
});

test('renderCost: a positive figure below the registry precision prints `<$0.0001`, not `$0.00` or an exponent', () => {
  const renderCost = need('renderCost');
  assert.equal(renderCost({ usd: 1e-7 }), '<$0.0001/task');
  assert.equal(renderCost({ usd: 1e-7, usd_estimated: true }), '<$0.0001/task estimated');
  assert.equal(renderCost({ usd: 0.00004 }), '<$0.0001/task');
  assert.equal(renderCost({ usd: 0.0001 }), '$0.0001/task', 'the precision itself is a figure');
});

test('renderCost: a bad marker throws even when the figure is null', () => {
  const renderCost = need('renderCost');
  assert.throws(() => renderCost({ usd: 0.5 }, { marker: ' guessed' }), /marker/);
  assert.throws(() => renderCost({ usd: null }, { marker: ' guessed' }), /marker/, 'a null figure must not hide a bad marker');
  assert.throws(() => renderCost(null, { marker: '' }), /marker/, 'no cost at all must not hide a bad marker');
  assert.equal(renderCost({ usd: null }, { marker: ' (estimated)' }), '—', 'a good marker on a null figure is the dash');
});

test('renderCost: `tilde: true` prints `~$` exactly when the figure is flagged', () => {
  const renderCost = need('renderCost');
  assert.equal(renderCost({ usd: 0.78, usd_estimated: true }, { tilde: true }), '~$0.78/task estimated');
  assert.equal(renderCost({ usd: 0.78, usd_estimated: false }, { tilde: true }), '$0.78/task', 'a measured figure takes no ~');
  assert.equal(renderCost({ usd: 0.78 }, { tilde: true, digits: 2, unit: '' }), '$0.78');
  assert.equal(renderCost({ usd: 3.44, usd_estimated: true }, { tilde: true, digits: 2, unit: '' }), '~$3.44 estimated');
  assert.equal(renderCost({ usd: null, usd_estimated: true }, { tilde: true }), '—');
  assert.equal(renderCost({ usd: -0.5, usd_estimated: true }, { tilde: true }), '-~$0.50/task estimated', 'the sign goes before the ~');
});

test('renderPrice is sign-safe: the sign goes before the `$`', () => {
  const renderPrice = need('renderPrice');
  assert.equal(renderPrice(-1), '-$1.00');
  assert.equal(renderPrice(-0.001), '$0.00', 'no negative zero');
  assert.equal(renderPrice(4), '$4.00');
});
