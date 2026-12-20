// llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving
// renderCost and meanCost at their edges (lib/cost-figure.mjs). Decided order of a rendered cost: the lead (`~` or a word
// prefix such as `about `) comes FIRST, then the sign or the `<` of a figure below the precision, then `$`:
//   {usd: 0.00001, usd_estimated: true}, {tilde: true}  -> `~<$0.0001/task estimated`   (never `<~$...`)
//   {usd: -0.5}, {prefix: 'about '}                     -> `about -$0.50/task`          (never `-about $0.50/task`)
// and a mean keeps the unrounded sum / count, so a mean below the precision still renders `<$0.0001`, never `$0.00`.
import './state-preload.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';

import { meanCost, renderCost } from '../lib/cost-figure.mjs';

test('renderCost: the ~ of a flagged figure below the precision goes before the `<` (`~<$0.0001/task estimated`)', () => {
  const text = renderCost({ usd: 0.00001, usd_estimated: true }, { tilde: true });
  assert.ok(!text.includes('<~$'), `the lead is glued after the <: ${text}`);
  assert.equal(text, '~<$0.0001/task estimated');
});

test('renderCost: a word prefix goes before the sign (`about -$0.50/task`)', () => {
  const text = renderCost({ usd: -0.5 }, { prefix: 'about ' });
  assert.ok(!text.startsWith('-about'), `the sign is printed before the prefix word: ${text}`);
  assert.equal(text, 'about -$0.50/task');
});

test('meanCost keeps the unrounded mean: two costs of $0.00004 render `<$0.0001/task`, never `$0.00/task`', () => {
  const mean = meanCost([{ usd: 0.00004 }, { usd: 0.00004 }]);
  assert.ok(mean.usd > 0, `the mean of two positive costs rounded to ${mean.usd}`);
  assert.ok(Math.abs(mean.usd - 0.00004) < 1e-12, `the mean is not the unrounded 0.00004: ${mean.usd}`);
  assert.equal(renderCost(mean), '<$0.0001/task');
});

// t580: the cost band reads the unrounded mean. A mean below the registry precision is never rendered as `$0.00` in its warning.
test('the band warning of a tiny mean reads the unrounded mean: <$0.01, never $0.00 (costSummary, router)', async () => {
  const { costSummary } = await import('../lib/router.mjs');
  const summary = costSummary({ costs: [{ usd: 0.00004, usd_estimated: false }], dispatches: 1, harness: 'claude', complexity: 'MODERATE' });
  assert.equal(summary.mean_usd_per_task, 0, 'the JSON field is rounded to the registry precision');
  const band = summary.warnings.find((warning) => /below/.test(warning)) ?? assert.fail(`no band warning: ${summary.warnings.join(' | ')}`);
  assert.match(band, /^mean <\$0\.01\/task is below /, band);
  assert.doesNotMatch(band, /\$0\.00/);
});
