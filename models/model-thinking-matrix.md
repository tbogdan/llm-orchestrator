<!-- llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving -->
# Model thinking matrix — AA v5.1.0 snapshot

Observed: 2026-12-20. Scores and weighted USD/task costs come from the Artificial Analysis Intelligence Index v5.1.0 snapshot, not live account tariffs or a guarantee of repository outcomes. [Overall leaderboard](https://artificialanalysis.ai/leaderboards/models).

This report compares measurements. It cannot automatically select a model, establish account availability, or replace security, payment, migration, concurrency, or compatibility review floors.

## Indices

Benchmark cost index: `100 × observed benchmark cost / 0.50 USD`; index 100 is a fixed 0.50 USD per task, not a model. Token basket index: `100 × (input price + 0.25 × output price) / 9 USD`, using a synthetic 1M uncached input + 250K output basket, where a price of 4 USD input and 20 USD output per MTok is 100. The token basket is not a measured task cost.

## Per-model measurements and adjacent effort deltas

`~` marks an estimated point, not a measurement: a point Artificial Analysis v4.3.2 scored but v5.0.2 does not is carried to v5.0.2 through bridge models that have a value in both versions at the same effort (est = x v4.3.2 / bridge v4.3.2 × bridge v5.0.2; the bridges of the same provider when there are any, else all; the median of the per-bridge estimates; whole-number score, cost to four decimals). The bridges and their spread are in `models/top-models.json` under `estimated`. An estimate fills no measured cell, moves no tier and is never read as a score.

A `~` before a USD/task value with `estimated` after it (and a `~` alone before its benchmark cost index) marks a cost Artificial Analysis does not publish: v5.1 publishes the cost per task of one variant per model, and every other scored effort carries a cost scaled from that model's v5.0.2 effort curve (or a same-provider peer's curve for a model with no v5.0.2 reading), listed in `models/top-models.json` as `usd_estimated` / `usd_method`. It is an estimate, builds no adjacent delta and moves no tier. A model whose rows are labelled with the fallback note is a deprecated model Artificial Analysis no longer scores: its points are the last reading (`benchmark_version` v5.0.2 in the data file), frozen and not comparable with the v5.1 scores beside them.

| Model | Display name | Effort | Score | USD/task | Benchmark cost index | Token basket index | Adjacent measured delta | Internal reading |
| --- | --- | --- | ---: | ---: | ---: | ---: | --- | --- |
| gpt-5-6-luna | GPT-5.6 Luna | none | — | — | — | 6 | — | Segregate from standalone cross-model comparisons. |
| gpt-5-6-luna | GPT-5.6 Luna | low | ~15 | ~$0.0143 estimated | ~3 | 6 | — | Estimated, not measured: 2 bridges (gpt-6-astra, gpt-6-luna), score spread 10–20; never compared with a measured point. |
| gpt-5-6-luna | GPT-5.6 Luna | medium | ~21 | ~$0.0388 estimated | ~8 | 6 | — | Estimated, not measured: 2 bridges (gpt-6-astra, gpt-6-luna), score spread 16–26; never compared with a measured point. |
| gpt-5-6-luna | GPT-5.6 Luna | high | ~28 | ~$0.086 estimated | ~17 | 6 | — | Estimated, not measured: 2 bridges (gpt-6-astra, gpt-6-luna), score spread 21–35; never compared with a measured point. |
| gpt-5-6-luna | GPT-5.6 Luna | xhigh | ~30 | ~$0.1884 estimated | ~38 | 6 | — | Estimated, not measured: 2 bridges (gpt-6-astra, gpt-6-luna), score spread 24–37; never compared with a measured point. |
| gpt-5-6-luna | GPT-5.6 Luna | max | 24 | $0.3313 | 66 | 6 | — | Segregate from standalone cross-model comparisons. |
| gpt-6-luna | GPT-6 Luna | none | 9 | ~$0.1268 estimated | ~25 | 3 | — | Score published; $/task estimated from the v5.0.2 effort curve, not published: no delta is built from it. |
| gpt-6-luna | GPT-6 Luna | low | 9 | ~$0.0091 estimated | ~2 | 3 | — | Score published; $/task estimated from the v5.0.2 effort curve, not published: no delta is built from it. |
| gpt-6-luna | GPT-6 Luna | medium | 16 | ~$0.075 estimated | ~15 | 3 | — | Score published; $/task estimated from the v5.0.2 effort curve, not published: no delta is built from it. |
| gpt-6-luna | GPT-6 Luna | high | 19 | ~$0.1295 estimated | ~26 | 3 | — | Score published; $/task estimated from the v5.0.2 effort curve, not published: no delta is built from it. |
| gpt-6-luna | GPT-6 Luna | xhigh | 21 | ~$0.1849 estimated | ~37 | 3 | — | Score published; $/task estimated from the v5.0.2 effort curve, not published: no delta is built from it. |
| gpt-6-luna | GPT-6 Luna | max | 24 | $0.27 | 54 | 3 | — | First measured effort for this model; no internal effort comparison. |
| gpt-5-6-terra | GPT-5.6 Terra | none | — | — | — | 56 | — | Segregate from standalone cross-model comparisons. |
| gpt-5-6-terra | GPT-5.6 Terra | low | ~19 | ~$0.2009 estimated | ~40 | 56 | — | Estimated, not measured: 2 bridges (gpt-6-astra, gpt-6-luna), score spread 13–25; never compared with a measured point. |
| gpt-5-6-terra | GPT-5.6 Terra | medium | ~25 | ~$0.3496 estimated | ~70 | 56 | — | Estimated, not measured: 2 bridges (gpt-6-astra, gpt-6-luna), score spread 19–31; never compared with a measured point. |
| gpt-5-6-terra | GPT-5.6 Terra | high | ~29 | ~$0.7313 estimated | ~146 | 56 | — | Estimated, not measured: 2 bridges (gpt-6-astra, gpt-6-luna), score spread 22–37; never compared with a measured point. |
| gpt-5-6-terra | GPT-5.6 Terra | xhigh | ~33 | ~$1.3187 estimated | ~264 | 56 | — | Estimated, not measured: 2 bridges (gpt-6-astra, gpt-6-luna), score spread 26–40; never compared with a measured point. |
| gpt-5-6-terra | GPT-5.6 Terra | max | 32 | $3.7349 | 747 | 56 | — | Segregate from standalone cross-model comparisons. |
| gpt-6-1-terra | GPT-6.1 Terra | none | 28 | ~$0.2538 estimated | ~51 | 25 | — | Score published; $/task estimated from the v5.0.2 effort curve, not published: no delta is built from it. |
| gpt-6-1-terra | GPT-6.1 Terra | low | 25 | ~$0.0801 estimated | ~16 | 25 | — | Score published; $/task estimated from the v5.0.2 effort curve, not published: no delta is built from it. |
| gpt-6-1-terra | GPT-6.1 Terra | medium | 34 | ~$0.1897 estimated | ~38 | 25 | — | Score published; $/task estimated from the v5.0.2 effort curve, not published: no delta is built from it. |
| gpt-6-1-terra | GPT-6.1 Terra | high | 38 | ~$0.2914 estimated | ~58 | 25 | — | Score published; $/task estimated from the v5.0.2 effort curve, not published: no delta is built from it. |
| gpt-6-1-terra | GPT-6.1 Terra | xhigh | 41 | ~$0.4503 estimated | ~90 | 25 | — | Score published; $/task estimated from the v5.0.2 effort curve, not published: no delta is built from it. |
| gpt-6-1-terra | GPT-6.1 Terra | max | 47 | $1.08 | 216 | 25 | — | First measured effort for this model; no internal effort comparison. |
| gpt-6-sol | GPT-6 Sol | none | — | — | — | 50 | — | Segregate from standalone cross-model comparisons. |
| gpt-6-sol | GPT-6 Sol | low | ~24 | ~$0.1865 estimated | ~37 | 50 | — | Estimated, not measured: 2 bridges (gpt-6-astra, gpt-6-luna), score spread 16–32; never compared with a measured point. |
| gpt-6-sol | GPT-6 Sol | medium | ~33 | ~$0.4855 estimated | ~97 | 50 | — | Estimated, not measured: 2 bridges (gpt-6-astra, gpt-6-luna), score spread 25–42; never compared with a measured point. |
| gpt-6-sol | GPT-6 Sol | high | ~37 | ~$0.7959 estimated | ~159 | 50 | — | Estimated, not measured: 2 bridges (gpt-6-astra, gpt-6-luna), score spread 28–46; never compared with a measured point. |
| gpt-6-sol | GPT-6 Sol | xhigh | ~38 | ~$1.1094 estimated | ~222 | 50 | — | Estimated, not measured: 2 bridges (gpt-6-astra, gpt-6-luna), score spread 30–47; never compared with a measured point. |
| gpt-6-sol | GPT-6 Sol | max | 44 | $2.4658 | 493 | 50 | — | Segregate from standalone cross-model comparisons. |
| gpt-6-1-sol | GPT-6.1 Sol | low | 35 | $0.1615 | 32 | 50 | — | Segregate from standalone cross-model comparisons. |
| gpt-6-1-sol | GPT-6.1 Sol | medium | 46 | $0.3594 | 72 | 50 | +$0.1979 (2.23×); +11 score | Segregate from standalone cross-model comparisons. |
| gpt-6-1-sol | GPT-6.1 Sol | high | 50 | $0.591 | 118 | 50 | +$0.2316 (1.64×); +4 score | Segregate from standalone cross-model comparisons. |
| gpt-6-1-sol | GPT-6.1 Sol | xhigh | 52 | $0.764 | 153 | 50 | +$0.173 (1.29×); +2 score | Segregate from standalone cross-model comparisons. |
| gpt-6-1-sol | GPT-6.1 Sol | max | 55 | $1.2721 | 254 | 50 | +$0.5081 (1.67×); +3 score | Segregate from standalone cross-model comparisons. |
| gpt-6-2-sol | GPT-6.2 Sol | low | 36 | ~$0.1447 estimated | ~29 | 50 | — | Score published; $/task estimated from the v5.0.2 effort curve, not published: no delta is built from it. |
| gpt-6-2-sol | GPT-6.2 Sol | medium | 48 | ~$0.3221 estimated | ~64 | 50 | — | Score published; $/task estimated from the v5.0.2 effort curve, not published: no delta is built from it. |
| gpt-6-2-sol | GPT-6.2 Sol | high | 51 | ~$0.5296 estimated | ~106 | 50 | — | Score published; $/task estimated from the v5.0.2 effort curve, not published: no delta is built from it. |
| gpt-6-2-sol | GPT-6.2 Sol | xhigh | 52 | ~$0.6847 estimated | ~137 | 50 | — | Score published; $/task estimated from the v5.0.2 effort curve, not published: no delta is built from it. |
| gpt-6-2-sol | GPT-6.2 Sol | max | 54 | $1.14 | 228 | 50 | — | First measured effort for this model; no internal effort comparison. |
| gpt-6-astra | GPT-6 Astra | low | 43 | $1.4237 | 285 | 250 | — | Segregate from standalone cross-model comparisons. |
| gpt-6-astra | GPT-6 Astra | medium | 52 | $2.7324 | 546 | 250 | +$1.3087 (1.92×); +9 score | Segregate from standalone cross-model comparisons. |
| gpt-6-astra | GPT-6 Astra | high | 55 | $3.2386 | 648 | 250 | +$0.5062 (1.19×); +3 score | Segregate from standalone cross-model comparisons. |
| gpt-6-astra | GPT-6 Astra | xhigh | 55 | $3.6589 | 732 | 250 | +$0.4203 (1.13×); no measured gain at displayed precision | Segregate from standalone cross-model comparisons. |
| gpt-6-astra | GPT-6 Astra | max | 57 | $6.2447 | 1249 | 250 | +$2.5858 (1.71×); +2 score | Segregate from standalone cross-model comparisons. |
| gpt-6-2-astra | GPT-6.2 Astra | low | 46 | $0.6617 | 132 | 200 | — | Segregate from standalone cross-model comparisons. |
| gpt-6-2-astra | GPT-6.2 Astra | medium | 57 | $1.6177 | 324 | 200 | +$0.956 (2.44×); +11 score | Segregate from standalone cross-model comparisons. |
| gpt-6-2-astra | GPT-6.2 Astra | high | 60 | $2.0739 | 415 | 200 | +$0.4562 (1.28×); +3 score | Segregate from standalone cross-model comparisons. |
| gpt-6-2-astra | GPT-6.2 Astra | xhigh | 62 | $2.5211 | 504 | 200 | +$0.4472 (1.22×); +2 score | Segregate from standalone cross-model comparisons. |
| gpt-6-2-astra | GPT-6.2 Astra | max | 62 | $3.9979 | 800 | 200 | +$1.4768 (1.59×); no measured gain at displayed precision | Segregate from standalone cross-model comparisons. |
| claude-sonnet-5-5 | Claude Sonnet 5.5 | low | 23 | ~$0.6251 estimated | ~125 | 50 | — | Segregate from standalone cross-model comparisons. |
| claude-sonnet-5-5 | Claude Sonnet 5.5 | medium | 28 | ~$0.9544 estimated | ~191 | 50 | — | Segregate from standalone cross-model comparisons. |
| claude-sonnet-5-5 | Claude Sonnet 5.5 | high | 38 | ~$2.0001 estimated | ~400 | 50 | — | Segregate from standalone cross-model comparisons. |
| claude-sonnet-5-5 | Claude Sonnet 5.5 | xhigh | 46 | ~$5.0024 estimated | ~1000 | 50 | — | Segregate from standalone cross-model comparisons. |
| claude-sonnet-5-5 | Claude Sonnet 5.5 | max | 52 | $12.25 | 2450 | 50 | — | Segregate from standalone cross-model comparisons. |
| claude-opus-5 | Claude Opus 5 | low | ~32 | ~$2.0131 estimated | ~403 | 125 | — | Estimated, not measured: 2 bridges (claude-fable-5-1, claude-opus-5-5), score spread 32–33; never compared with a measured point. |
| claude-opus-5 | Claude Opus 5 | medium | ~41 | ~$4.0476 estimated | ~810 | 125 | — | Estimated, not measured: 2 bridges (claude-fable-5-1, claude-opus-5-5), score spread 39–42; never compared with a measured point. |
| claude-opus-5 | Claude Opus 5 | high | ~45 | ~$6.9169 estimated | ~1383 | 125 | — | Estimated, not measured: 2 bridges (claude-fable-5-1, claude-opus-5-5), score spread 44–46; never compared with a measured point. |
| claude-opus-5 | Claude Opus 5 | xhigh | ~49 | ~$8.6906 estimated | ~1738 | 125 | — | Estimated, not measured: 2 bridges (claude-fable-5-1, claude-opus-5-5), score spread 47–52; never compared with a measured point. |
| claude-opus-5 | Claude Opus 5 | max | 44 | $11.8215 | 2364 | 125 | — | Segregate from standalone cross-model comparisons. |
| claude-opus-5-5 | Claude Opus 5.5 | low | 32 | $1.16 | 232 | 100 | — | Segregate from standalone cross-model comparisons. |
| claude-opus-5-5 | Claude Opus 5.5 | medium | 45 | $2.91 | 582 | 100 | +$1.75 (2.51×); +13 score | Segregate from standalone cross-model comparisons. |
| claude-opus-5-5 | Claude Opus 5.5 | high | 48 | $4.17 | 834 | 100 | +$1.26 (1.43×); +3 score | Segregate from standalone cross-model comparisons. |
| claude-opus-5-5 | Claude Opus 5.5 | xhigh | 54 | $7.40 | 1480 | 100 | +$3.23 (1.77×); +6 score | Segregate from standalone cross-model comparisons. |
| claude-opus-5-5 | Claude Opus 5.5 | max | 55 | $12.22 | 2444 | 100 | +$4.82 (1.65×); +1 score | Segregate from standalone cross-model comparisons. |
| claude-fable-5-1 | Claude Fable 5.1 | low | 39 | $4.4711 | 894 | 250 | — | Segregate from standalone cross-model comparisons. |
| claude-fable-5-1 | Claude Fable 5.1 | medium | 43 | $5.5643 | 1113 | 250 | +$1.0932 (1.24×); +4 score | Segregate from standalone cross-model comparisons. |
| claude-fable-5-1 | Claude Fable 5.1 | high | 47 | $7.54 | 1508 | 250 | +$1.9757 (1.36×); +4 score | Segregate from standalone cross-model comparisons. |
| claude-fable-5-1 | Claude Fable 5.1 | xhigh | 50 | $10.8475 | 2170 | 250 | +$3.3075 (1.44×); +3 score | Segregate from standalone cross-model comparisons. |
| claude-fable-5-1 | Claude Fable 5.1 | max | 49 | $12.994 | 2599 | 250 | +$2.1465 (1.20×); -1 score | Segregate from standalone cross-model comparisons. |
| claude-fable-5-2 | Claude Fable 5.2 | low | 51 | ~$3.8081 estimated | ~762 | 200 | — | Segregate from standalone cross-model comparisons. |
| claude-fable-5-2 | Claude Fable 5.2 | medium | 54 | ~$4.6754 estimated | ~935 | 200 | — | Segregate from standalone cross-model comparisons. |
| claude-fable-5-2 | Claude Fable 5.2 | high | 58 | ~$11.1622 estimated | ~2232 | 200 | — | Segregate from standalone cross-model comparisons. |
| claude-fable-5-2 | Claude Fable 5.2 | xhigh | 59 | ~$18.2322 estimated | ~3646 | 200 | — | Segregate from standalone cross-model comparisons. |
| claude-fable-5-2 | Claude Fable 5.2 | max | 62 | $32.63 | 6526 | 200 | — | Segregate from standalone cross-model comparisons. |
| claude-4-5-haiku | Claude Haiku 4.5 | disabled | — | — | — | 25 | — | Segregate from standalone cross-model comparisons. |
| claude-4-5-haiku | Claude Haiku 4.5 | enabled | 7 | $0.5318 | 106 | 25 | — | Segregate from standalone cross-model comparisons. |
| claude-haiku-5-5 | Claude Haiku 5.5 | low | 17 | ~$0.243 estimated | ~49 | 3 | — | Score published; $/task estimated from the v5.0.2 effort curve, not published: no delta is built from it. |
| claude-haiku-5-5 | Claude Haiku 5.5 | medium | 22 | ~$0.5093 estimated | ~102 | 3 | — | Score published; $/task estimated from the v5.0.2 effort curve, not published: no delta is built from it. |
| claude-haiku-5-5 | Claude Haiku 5.5 | high | 26 | ~$0.8798 estimated | ~176 | 3 | — | Score published; $/task estimated from the v5.0.2 effort curve, not published: no delta is built from it. |
| claude-haiku-5-5 | Claude Haiku 5.5 | xhigh | 31 | ~$1.378 estimated | ~276 | 3 | — | Score published; $/task estimated from the v5.0.2 effort curve, not published: no delta is built from it. |
| claude-haiku-5-5 | Claude Haiku 5.5 | max | 34 | $2.28 | 456 | 3 | — | First measured effort for this model; no internal effort comparison. |
| grok-4-7 | Grok 4.7 | low | 28 | ~$5.5989 estimated | ~1120 | 39 | — | Score published; $/task estimated from the v5.0.2 effort curve, not published: no delta is built from it. |
| grok-4-7 | Grok 4.7 | medium | — | — | — | 39 | — | No complete current benchmark tuple; do not infer. |
| grok-4-7 | Grok 4.7 | high | 33 | ~$11.8476 estimated | ~2370 | 39 | — | Score published; $/task estimated from the v5.0.2 effort curve, not published: no delta is built from it. |
| grok-4-7 | Grok 4.7 | xhigh | 34 | $14.89 | 2978 | 39 | — | First measured effort for this model; no internal effort comparison. |
| mimo-v2-6-pro | MiMo V2.6 Pro | default | 27 | $0.32 | 64 | 7 | — | First measured effort for this model; no internal effort comparison. |
| glm-5-3-flash | GLM 5.3 Flash | low | — | — | — | 3 | — | No complete current benchmark tuple; do not infer. |
| glm-5-3-flash | GLM 5.3 Flash | high | — | — | — | 3 | — | No complete current benchmark tuple; do not infer. |
| glm-5-3-flash | GLM 5.3 Flash | max | 26 | $0.81 | 162 | 3 | — | First measured effort for this model; no internal effort comparison. |
| step-5 | Step 5 | default | 36 | $1.93 | 386 | 19 | — | First measured effort for this model; no internal effort comparison. |
| gemini-4-carbon | Gemini 4 Carbon | low | 50 | ~$8.1545 estimated | ~1631 | 100 | — | Score published; $/task estimated from the v5.0.2 effort curve, not published: no delta is built from it. |
| gemini-4-carbon | Gemini 4 Carbon | medium | 53 | ~$7.4728 estimated | ~1495 | 100 | — | Score published; $/task estimated from the v5.0.2 effort curve, not published: no delta is built from it. |
| gemini-4-carbon | Gemini 4 Carbon | high | 55 | $8.80 | 1760 | 100 | — | First measured effort for this model; no internal effort comparison. |
| gemini-4-neon | Gemini 4 Neon | low | 39 | ~$1.029 estimated | ~206 | 75 | — | Score published; $/task estimated from the v5.0.2 effort curve, not published: no delta is built from it. |
| gemini-4-neon | Gemini 4 Neon | medium | 51 | ~$2.2223 estimated | ~444 | 75 | — | Score published; $/task estimated from the v5.0.2 effort curve, not published: no delta is built from it. |
| gemini-4-neon | Gemini 4 Neon | high | 57 | ~$4.3671 estimated | ~873 | 75 | — | Score published; $/task estimated from the v5.0.2 effort curve, not published: no delta is built from it. |
| gemini-4-neon | Gemini 4 Neon | xhigh | 59 | $7.52 | 1504 | 75 | — | First measured effort for this model; no internal effort comparison. |
| gemini-4-hydrogen | Gemini 4 Hydrogen | low | 22 | ~$0.4197 estimated | ~84 | 38 | — | Score published; $/task estimated from the v5.0.2 effort curve, not published: no delta is built from it. |
| gemini-4-hydrogen | Gemini 4 Hydrogen | medium | 36 | ~$0.9116 estimated | ~182 | 38 | — | Score published; $/task estimated from the v5.0.2 effort curve, not published: no delta is built from it. |
| gemini-4-hydrogen | Gemini 4 Hydrogen | high | 47 | ~$2.1399 estimated | ~428 | 38 | — | Score published; $/task estimated from the v5.0.2 effort curve, not published: no delta is built from it. |
| gemini-4-hydrogen | Gemini 4 Hydrogen | xhigh | 50 | $3.61 | 722 | 38 | — | First measured effort for this model; no internal effort comparison. |
| deepseek-v4-1-flash | DeepSeek V4.1 Flash | none | — | — | — | 7 | — | No complete current benchmark tuple; do not infer. |
| deepseek-v4-1-flash | DeepSeek V4.1 Flash | low | — | — | — | 7 | — | No complete current benchmark tuple; do not infer. |
| deepseek-v4-1-flash | DeepSeek V4.1 Flash | high | 36 | ~$0.735 estimated | ~147 | 7 | — | Score published; $/task estimated from the v5.0.2 effort curve, not published: no delta is built from it. |
| deepseek-v4-1-flash | DeepSeek V4.1 Flash | max | 38 | $0.97 | 194 | 7 | — | First measured effort for this model; no internal effort comparison. |
| qwen4-max | Qwen4 Max | low | — | — | — | 29 | — | No complete current benchmark tuple; do not infer. |
| qwen4-max | Qwen4 Max | high | — | — | — | 29 | — | No complete current benchmark tuple; do not infer. |
| qwen4-max | Qwen4 Max | xhigh | 39 | $3.72 | 744 | 29 | — | First measured effort for this model; no internal effort comparison. |
| glm-5-4 | GLM 5.4 | low | 27 | ~$3.5349 estimated | ~707 | 28 | — | Score published; $/task estimated from the v5.0.2 effort curve, not published: no delta is built from it. |
| glm-5-4 | GLM 5.4 | high | — | — | — | 28 | — | No complete current benchmark tuple; do not infer. |
| glm-5-4 | GLM 5.4 | max | 37 | $6.62 | 1324 | 28 | — | First measured effort for this model; no internal effort comparison. |
| kimi-k3-1-pro | Kimi K3.1 Pro | low | — | — | — | 50 | — | No complete current benchmark tuple; do not infer. |
| kimi-k3-1-pro | Kimi K3.1 Pro | high | — | — | — | 50 | — | No complete current benchmark tuple; do not infer. |
| kimi-k3-1-pro | Kimi K3.1 Pro | max | 43 | $4.59 | 918 | 50 | — | First measured effort for this model; no internal effort comparison. |
| minimax-m4 | MiniMax M4 | low | 37 | — | — | 18 | — | No complete current benchmark tuple; do not infer. |
| minimax-m4 | MiniMax M4 | medium | — | — | — | 18 | — | No complete current benchmark tuple; do not infer. |
| minimax-m4 | MiniMax M4 | high | — | — | — | 18 | — | No complete current benchmark tuple; do not infer. |
| minimax-m4 | MiniMax M4 | xhigh | — | — | — | 18 | — | No complete current benchmark tuple; do not infer. |
| minimax-m4 | MiniMax M4 | max | 43 | $1.91 | 382 | 18 | — | First measured effort for this model; no internal effort comparison. |
| gpt-6-3-astra | GPT-6.3 Astra | low | 39 | ~$1.5858 estimated | ~317 | 200 | — | Score published; $/task estimated from the v5.0.2 effort curve, not published: no delta is built from it. |
| gpt-6-3-astra | GPT-6.3 Astra | medium | 54 | ~$3.394 estimated | ~679 | 200 | — | Score published; $/task estimated from the v5.0.2 effort curve, not published: no delta is built from it. |
| gpt-6-3-astra | GPT-6.3 Astra | high | 58 | ~$4.1806 estimated | ~836 | 200 | — | Score published; $/task estimated from the v5.0.2 effort curve, not published: no delta is built from it. |
| gpt-6-3-astra | GPT-6.3 Astra | xhigh | 59 | ~$4.9026 estimated | ~981 | 200 | — | Score published; $/task estimated from the v5.0.2 effort curve, not published: no delta is built from it. |
| gpt-6-3-astra | GPT-6.3 Astra | max | 61 | $8.06 | 1612 | 200 | — | First measured effort for this model; no internal effort comparison. |
| gemini-helium | Gemini Helium | minimal | 21 | — | — | 38 | — | No complete current benchmark tuple; do not infer. |
| gemini-helium | Gemini Helium | low | 25 | ~$0.4809 estimated | ~96 | 38 | — | Score published; $/task estimated from the v5.0.2 effort curve, not published: no delta is built from it. |
| gemini-helium | Gemini Helium | medium | 40 | ~$1.0413 estimated | ~208 | 38 | — | Score published; $/task estimated from the v5.0.2 effort curve, not published: no delta is built from it. |
| gemini-helium | Gemini Helium | high | 50 | ~$2.2297 estimated | ~446 | 38 | — | Score published; $/task estimated from the v5.0.2 effort curve, not published: no delta is built from it. |
| gemini-helium | Gemini Helium | xhigh | 55 | $3.80 | 760 | 38 | — | First measured effort for this model; no internal effort comparison. |
| mistral-5-flash | Mistral 5 Flash | max | 37 | $0.99 | 198 | 4 | — | First measured effort for this model; no internal effort comparison. |
| mistral-5-nano | Mistral 5 Nano | max | 33 | $0.56 | 112 | 2 | — | First measured effort for this model; no internal effort comparison. |
| tencent-hy4 | Tencent Hy4 | default | 32 | $1.19 | 238 | 16 | — | First measured effort for this model; no internal effort comparison. |
| amazon-ergo | Amazon Ergo | default | 35 | $2.12 | 424 | 19 | — | First measured effort for this model; no internal effort comparison. |
| muse-wonder | Muse Wonder | high | 36 | — | — | 100 | — | No complete current benchmark tuple; do not infer. |
| muse-wonder | Muse Wonder | max | 40 | $7.83 | 1566 | 100 | — | First measured effort for this model; no internal effort comparison. |
| muse-ember | Muse Ember 1.1 | max | 37 | $0.0882 | 18 | 2 | — | First measured effort for this model; no internal effort comparison. |
| claude-opus-5-6 | Claude Opus 5.6 | low | 59 | $1.44 | 288 | 100 | — | First measured effort for this model; no internal effort comparison. |
| claude-opus-5-6 | Claude Opus 5.6 | medium | 59 | $1.62 | 324 | 100 | +$0.18 (1.13×); no measured gain at displayed precision | No measured score gain at displayed precision; retain lower-cost prior level unless another need is evidenced. |
| claude-opus-5-6 | Claude Opus 5.6 | high | 61 | $2.20 | 440 | 100 | +$0.58 (1.36×); +2 score | Compare only with adjacent measured effort; higher effort raises observed cost. |
| claude-opus-5-6 | Claude Opus 5.6 | xhigh | 62 | $3.48 | 696 | 100 | +$1.28 (1.58×); +1 score | Compare only with adjacent measured effort; higher effort raises observed cost. |
| claude-opus-5-6 | Claude Opus 5.6 | max | 65 | $11.56 | 2312 | 100 | +$8.08 (3.32×); +3 score | Compare only with adjacent measured effort; higher effort raises observed cost. |
| claude-sonnet-5-6 | Claude Sonnet 5.6 | low | 46 | $0.56 | 112 | 50 | — | First measured effort for this model; no internal effort comparison. |
| claude-sonnet-5-6 | Claude Sonnet 5.6 | medium | 49 | $0.74 | 148 | 50 | +$0.18 (1.32×); +3 score | Compare only with adjacent measured effort; higher effort raises observed cost. |
| claude-sonnet-5-6 | Claude Sonnet 5.6 | high | 54 | $1.42 | 284 | 50 | +$0.68 (1.92×); +5 score | Compare only with adjacent measured effort; higher effort raises observed cost. |
| claude-sonnet-5-6 | Claude Sonnet 5.6 | xhigh | 57 | $2.83 | 566 | 50 | +$1.41 (1.99×); +3 score | Compare only with adjacent measured effort; higher effort raises observed cost. |
| claude-sonnet-5-6 | Claude Sonnet 5.6 | max | 59 | $7.89 | 1578 | 50 | +$5.06 (2.79×); +2 score | Compare only with adjacent measured effort; higher effort raises observed cost. |

## Raw token prices

| Model family | Input USD/MTok | Output USD/MTok | Price note |
| --- | ---: | ---: | --- |
| GPT-5.6 Luna | $0.200 | $1.200 | Provider list price read 2026-12-09 (standard tier, short context); not a live account tariff. $0.40/$1.80 per MTok above a 272K-token prompt. |
| GPT-6 Luna | $0.100 | $0.500 | Provider list price read 2026-12-09 (standard tier, short context); not a live account tariff. $0.20/$0.75 per MTok above a 272K-token prompt. |
| GPT-5.6 Terra | $2.000 | $12.000 | Provider list price read 2026-12-09 (standard tier, short context); not a live account tariff. $4.00/$18.00 per MTok above a 272K-token prompt. |
| GPT-6.1 Terra | $1.000 | $5.000 | Provider list price read 2026-12-09 (standard tier, short context); not a live account tariff. $2.00/$7.50 per MTok above a 272K-token prompt. |
| GPT-6 Sol | $2.000 | $10.000 | Provider list price read 2026-12-09 (standard tier, short context); not a live account tariff. $4.00/$15.00 per MTok above a 272K-token prompt. |
| GPT-6.1 Sol | $2.000 | $10.000 | Provider list price read 2026-12-09 (standard tier, short context); not a live account tariff. $4.00/$15.00 per MTok above a 272K-token prompt. |
| GPT-6.2 Sol | $2.000 | $10.000 | Provider list price read 2026-12-09 (standard tier, short context); not a live account tariff. $4.00/$15.00 per MTok above a 272K-token prompt. |
| GPT-6 Astra | $10.000 | $50.000 | Provider list price read 2026-12-09 (standard tier, short context); not a live account tariff. $20.00/$75.00 per MTok above a 272K-token prompt. |
| GPT-6.2 Astra | $8.000 | $40.000 | Provider list price read 2026-12-09 (standard tier, short context); not a live account tariff. $16.00/$60.00 per MTok above a 272K-token prompt. |
| Claude Sonnet 5.5 | $2.000 | $10.000 | Provider list price read 2026-12-09 (standard tier, short context); not a live account tariff. |
| Claude Opus 5 | $5.000 | $25.000 | Provider list price read 2026-12-09 (standard tier, short context); not a live account tariff. |
| Claude Opus 5.5 | $4.000 | $20.000 | Provider list price read 2026-12-09 (standard tier, short context); not a live account tariff. |
| Claude Fable 5.1 | $10.000 | $50.000 | Provider list price read 2026-12-09 (standard tier, short context); not a live account tariff. |
| Claude Fable 5.2 | $8.000 | $40.000 | Provider list price read 2026-12-09 (standard tier, short context); not a live account tariff. |
| Claude Haiku 4.5 | $1.000 | $5.000 | Provider list price read 2026-12-09 (standard tier, short context); not a live account tariff. |
| Claude Haiku 5.5 | $0.100 | $0.500 | Provider list price read 2026-12-09 (standard tier, short context); not a live account tariff. $0.50/$2.50 per MTok above a 100K-token prompt. |
| Grok 4.7 | $2.000 | $6.000 | Provider list price read 2026-12-09 (standard tier, short context); not a live account tariff. $4/$12 per MTok at or above a 200K-token prompt. |
| MiMo V2.6 Pro | $0.435 | $0.870 | Provider list price read 2026-12-09 (standard tier, short context); not a live account tariff. |
| GLM 5.3 Flash | $0.150 | $0.500 | Provider list price read 2026-12-09 (standard tier, short context); not a live account tariff. |
| Step 5 | $1.000 | $2.700 | Provider list price read 2026-12-09 (standard tier, short context); not a live account tariff. |
| Gemini 4 Carbon | $4.000 | $20.000 | Provider list price read 2026-12-09 (standard tier, short context); not a live account tariff. Introductory pricing ended 2026-11-30. |
| Gemini 4 Neon | $3.000 | $15.000 | Provider list price read 2026-12-09 (standard tier, short context); not a live account tariff. |
| Gemini 4 Hydrogen | $1.500 | $7.500 | Provider list price read 2026-12-09 (standard tier, short context); not a live account tariff. |
| DeepSeek V4.1 Flash | $0.300 | $1.200 | Provider list price read 2026-12-09 (standard tier, short context); not a live account tariff. Peak rate; off-peak is half. |
| Qwen4 Max | $1.500 | $4.500 | Provider list price read 2026-12-09 (standard tier, short context); not a live account tariff. International price. |
| GLM 5.4 | $1.400 | $4.400 | Provider list price read 2026-12-09 (standard tier, short context); not a live account tariff. |
| Kimi K3.1 Pro | $2.000 | $10.000 | Provider list price read 2026-12-09 (standard tier, short context); not a live account tariff. |
| MiniMax M4 | $0.800 | $3.100 | Provider list price read 2026-12-09 (standard tier, short context); not a live account tariff. |
| GPT-6.3 Astra | $8.000 | $40.000 | List price as shown on the Artificial Analysis model page, read 2026-12-20; not a live account tariff. |
| Gemini Helium | $1.500 | $7.500 | List price as shown on the Artificial Analysis model page, read 2026-12-20 (standard tier); not a live account tariff and not a provider page. |
| Mistral 5 Flash | $0.210 | $0.600 | List price as shown on the Artificial Analysis model page, read 2026-12-20 (standard tier); not a live account tariff and not a provider page. |
| Mistral 5 Nano | $0.100 | $0.300 | List price as shown on the Artificial Analysis model page, read 2026-12-20 (standard tier); not a live account tariff and not a provider page. |
| Tencent Hy4 | $0.830 | $2.500 | List price as shown on the Artificial Analysis model page, read 2026-12-20 (standard tier); not a live account tariff and not a provider page. |
| Amazon Ergo | $1.000 | $3.000 | List price as shown on the Artificial Analysis model page, read 2026-12-20 (standard tier); not a live account tariff and not a provider page. |
| Muse Wonder | $4.000 | $20.000 | List price as shown on the Artificial Analysis model page, read 2026-12-20 (standard tier); not a live account tariff and not a provider page. |
| Muse Ember 1.1 | $0.070 | $0.350 | List price as shown on the Artificial Analysis model page, read 2026-12-20 (standard tier); not a live account tariff and not a provider page. |
| Claude Opus 5.6 | $4.000 | $20.000 | Provider list price read 2026-12-22 (Anthropic announcement and pricing page); not a live account tariff. Every $/task point is measured (Artificial Analysis v5.1 comparison page, read 2026-12-22). |
| Claude Sonnet 5.6 | $2.000 | $10.000 | Provider list price read 2026-12-22 (Anthropic announcement and pricing page); not a live account tariff. Every $/task point is measured (Artificial Analysis v5.1 comparison page, read 2026-12-22). |

## Availability and API identity

| Model family | Canonical API ID | Availability evidence |
| --- | --- | --- |
| GPT-5.6 Luna | `gpt-5.6-luna` | Canonical ID recorded in this dataset; exposure in a specific harness remains unverified. |
| GPT-6 Luna | `gpt-6-luna` | Canonical ID recorded in this dataset; exposure in a specific harness remains unverified. |
| GPT-5.6 Terra | `gpt-5.6-terra` | Canonical ID recorded in this dataset; exposure in a specific harness remains unverified. |
| GPT-6.1 Terra | `gpt-6.1-terra` | Canonical ID recorded in this dataset; exposure in a specific harness remains unverified. |
| GPT-6 Sol | `gpt-6-sol` | Canonical ID recorded in this dataset; exposure in a specific harness remains unverified. |
| GPT-6.1 Sol | `gpt-6.1-sol` | Canonical ID recorded in this dataset; exposure in a specific harness remains unverified. |
| GPT-6.2 Sol | `gpt-6.2-sol` | Canonical ID recorded in this dataset; exposure in a specific harness remains unverified. |
| GPT-6 Astra | `gpt-6-astra` | Canonical ID recorded in this dataset; exposure in a specific harness remains unverified. |
| GPT-6.2 Astra | `gpt-6.2-astra` | Canonical ID recorded in this dataset; exposure in a specific harness remains unverified. |
| Claude Sonnet 5.5 | `claude-sonnet-5-5` | Canonical ID recorded in this dataset; exposure in a specific harness remains unverified. |
| Claude Opus 5 | `claude-opus-5` | Canonical ID recorded in this dataset; exposure in a specific harness remains unverified. |
| Claude Opus 5.5 | `claude-opus-5-5` | Canonical ID recorded in this dataset; exposure in a specific harness remains unverified. |
| Claude Fable 5.1 | `claude-fable-5-1` | Canonical ID recorded in this dataset; exposure in a specific harness remains unverified. |
| Claude Fable 5.2 | `claude-fable-5-2` | Canonical ID recorded in this dataset; exposure in a specific harness remains unverified. |
| Claude Haiku 4.5 | `claude-haiku-4-5` | Canonical ID recorded in this dataset; exposure in a specific harness remains unverified. |
| Claude Haiku 5.5 | `claude-haiku-5-5` | Canonical ID recorded in this dataset; exposure in a specific harness remains unverified. |
| Grok 4.7 | `grok-4.7` | Canonical ID recorded in this dataset; exposure in a specific harness remains unverified. |
| MiMo V2.6 Pro | `mimo-v2.6-pro` | Canonical ID recorded in this dataset; exposure in a specific harness remains unverified. |
| GLM 5.3 Flash | `glm-5.3-flash` | Canonical ID recorded in this dataset; exposure in a specific harness remains unverified. |
| Step 5 | `step-5` | Canonical ID recorded in this dataset; exposure in a specific harness remains unverified. |
| Gemini 4 Carbon | `gemini-4-carbon` | Canonical ID recorded in this dataset; exposure in a specific harness remains unverified. |
| Gemini 4 Neon | `gemini-4-neon` | Canonical ID recorded in this dataset; exposure in a specific harness remains unverified. |
| Gemini 4 Hydrogen | `gemini-4-hydrogen` | Canonical ID recorded in this dataset; exposure in a specific harness remains unverified. |
| DeepSeek V4.1 Flash | `deepseek-flash` | Canonical ID recorded in this dataset; exposure in a specific harness remains unverified. |
| Qwen4 Max | `qwen4-max` | Canonical ID recorded in this dataset; exposure in a specific harness remains unverified. |
| GLM 5.4 | `glm-5.4` | Canonical ID recorded in this dataset; exposure in a specific harness remains unverified. |
| Kimi K3.1 Pro | `kimi-k3.1-pro` | Canonical ID recorded in this dataset; exposure in a specific harness remains unverified. |
| MiniMax M4 | `MiniMax-M4` | Canonical ID recorded in this dataset; exposure in a specific harness remains unverified. |
| GPT-6.3 Astra | `gpt-6.3-astra` | Canonical ID recorded in this dataset; exposure in a specific harness remains unverified. |
| Gemini Helium | — | Unknown API ID: discovery must use an explicit mapping; do not guess from the display name. |
| Mistral 5 Flash | — | Unknown API ID: discovery must use an explicit mapping; do not guess from the display name. |
| Mistral 5 Nano | — | Unknown API ID: discovery must use an explicit mapping; do not guess from the display name. |
| Tencent Hy4 | — | Unknown API ID: discovery must use an explicit mapping; do not guess from the display name. |
| Amazon Ergo | — | Unknown API ID: discovery must use an explicit mapping; do not guess from the display name. |
| Muse Wonder | — | Unknown API ID: discovery must use an explicit mapping; do not guess from the display name. |
| Muse Ember 1.1 | — | Unknown API ID: discovery must use an explicit mapping; do not guess from the display name. |
| Claude Opus 5.6 | `claude-opus-5-6` | Canonical ID recorded in this dataset; exposure in a specific harness remains unverified. |
| Claude Sonnet 5.6 | `claude-sonnet-5-6` | Canonical ID recorded in this dataset; exposure in a specific harness remains unverified. |

## Source and interpretation limits

- [GPT-5.6 Luna](https://artificialanalysis.ai/models/gpt-5-6-luna) — Frozen fallback: Artificial Analysis marks this model deprecated and publishes N/A on v5.1 at every effort. `measured` holds its last reading (v5.0.2, read 2026-12-09), version-stamped by `measured_version`: not comparable with v5.1 scores, never a band edge, never a dominance reference, and the cost-aware pool skips it (`lifecycle`). It stays for harness-id resolution and as a fallback seat. Provider list price read 2026-12-09 (standard tier, short context); not a live account tariff. $0.40/$1.80 per MTok above a 272K-token prompt. Price source: https://developers.openai.com/api/docs/pricing
- [GPT-6 Luna](https://artificialanalysis.ai/models/gpt-6-luna) — Provider list price read 2026-12-09 (standard tier, short context); not a live account tariff. $0.20/$0.75 per MTok above a 272K-token prompt. Price source: https://developers.openai.com/api/docs/pricing
- [GPT-5.6 Terra](https://artificialanalysis.ai/models/gpt-5-6-terra) — Frozen fallback: Artificial Analysis marks this model deprecated and publishes N/A on v5.1 at every effort. `measured` holds its last reading (v5.0.2, read 2026-12-09), version-stamped by `measured_version`: not comparable with v5.1 scores, never a band edge, never a dominance reference, and the cost-aware pool skips it (`lifecycle`). It stays for harness-id resolution and as a fallback seat. Provider list price read 2026-12-09 (standard tier, short context); not a live account tariff. $4.00/$18.00 per MTok above a 272K-token prompt. Price source: https://developers.openai.com/api/docs/pricing
- [GPT-6.1 Terra](https://artificialanalysis.ai/models/gpt-6-1-terra) — Provider list price read 2026-12-09 (standard tier, short context); not a live account tariff. $2.00/$7.50 per MTok above a 272K-token prompt. Price source: https://developers.openai.com/api/docs/pricing
- [GPT-6 Sol](https://artificialanalysis.ai/models/gpt-6-sol) — Frozen fallback: Artificial Analysis marks this model deprecated and publishes N/A on v5.1 at every effort. `measured` holds its last reading (v5.0.2, read 2026-12-09), version-stamped by `measured_version`: not comparable with v5.1 scores, never a band edge, never a dominance reference, and the cost-aware pool skips it (`lifecycle`). It stays for harness-id resolution and as a fallback seat. Provider list price read 2026-12-09 (standard tier, short context); not a live account tariff. $4.00/$15.00 per MTok above a 272K-token prompt. Price source: https://developers.openai.com/api/docs/pricing
- [GPT-6.1 Sol](https://artificialanalysis.ai/models/gpt-6-1-sol) — Frozen fallback: Artificial Analysis marks this model deprecated and publishes N/A on v5.1 at every effort. `measured` holds its last reading (v5.0.2, read 2026-12-09), version-stamped by `measured_version`: not comparable with v5.1 scores, never a band edge, never a dominance reference, and the cost-aware pool skips it (`lifecycle`). It stays for harness-id resolution and as a fallback seat. Provider list price read 2026-12-09 (standard tier, short context); not a live account tariff. $4.00/$15.00 per MTok above a 272K-token prompt. Price source: https://developers.openai.com/api/docs/pricing
- [GPT-6.2 Sol](https://artificialanalysis.ai/models/gpt-6-2-sol) — Provider list price read 2026-12-09 (standard tier, short context); not a live account tariff. $4.00/$15.00 per MTok above a 272K-token prompt. Price source: https://developers.openai.com/api/docs/pricing
- [GPT-6 Astra](https://artificialanalysis.ai/models/gpt-6-astra) — Frozen fallback: Artificial Analysis marks this model deprecated and publishes N/A on v5.1 at every effort. `measured` holds its last reading (v5.0.2, read 2026-12-09), version-stamped by `measured_version`: not comparable with v5.1 scores, never a band edge, never a dominance reference, and the cost-aware pool skips it (`lifecycle`). It stays for harness-id resolution and as a fallback seat. Provider list price read 2026-12-09 (standard tier, short context); not a live account tariff. $20.00/$75.00 per MTok above a 272K-token prompt. Price source: https://developers.openai.com/api/docs/pricing
- [GPT-6.2 Astra](https://artificialanalysis.ai/models/gpt-6-2-astra) — Frozen fallback: Artificial Analysis marks this model deprecated and publishes N/A on v5.1 at every effort. `measured` holds its last reading (v5.0.2, read 2026-12-09), version-stamped by `measured_version`: not comparable with v5.1 scores, never a band edge, never a dominance reference, and the cost-aware pool skips it (`lifecycle`). It stays for harness-id resolution and as a fallback seat. Provider list price read 2026-12-09 (standard tier, short context); not a live account tariff. $16.00/$60.00 per MTok above a 272K-token prompt. Price source: https://developers.openai.com/api/docs/pricing
- [Claude Sonnet 5.5](https://artificialanalysis.ai/models/claude-sonnet-5-5) — Artificial Analysis labels every variant of this model 'Default Fallback': the displayed scores include the benchmark default fallback and are not standalone scores. Provider list price read 2026-12-09 (standard tier, short context); not a live account tariff. Price source: https://platform.claude.com/docs/en/about-claude/pricing
- [Claude Opus 5](https://artificialanalysis.ai/models/claude-opus-5) — Frozen fallback: Artificial Analysis marks this model deprecated and publishes N/A on v5.1 at every effort. `measured` holds its last reading (v5.0.2, read 2026-12-09), version-stamped by `measured_version`: not comparable with v5.1 scores, never a band edge, never a dominance reference, and the cost-aware pool skips it (`lifecycle`). It stays for harness-id resolution and as a fallback seat. Provider list price read 2026-12-09 (standard tier, short context); not a live account tariff. Price source: https://platform.claude.com/docs/en/about-claude/pricing
- [Claude Opus 5.5](https://artificialanalysis.ai/models/claude-opus-5-5) — Artificial Analysis labels every variant of this model 'Default Fallback': the displayed scores include the benchmark default fallback and are not standalone scores. Provider list price read 2026-12-09 (standard tier, short context); not a live account tariff. Price source: https://platform.claude.com/docs/en/about-claude/pricing
- [Claude Fable 5.1](https://artificialanalysis.ai/models/claude-fable-5-1) — Artificial Analysis labels every variant of this model 'Default Fallback': the displayed scores include the benchmark default fallback and are not standalone scores. Frozen fallback: Artificial Analysis marks this model deprecated and publishes N/A on v5.1 at every effort. `measured` holds its last reading (v5.0.2, read 2026-12-09), version-stamped by `measured_version`: not comparable with v5.1 scores, never a band edge, never a dominance reference, and the cost-aware pool skips it (`lifecycle`). It stays for harness-id resolution and as a fallback seat. Provider list price read 2026-12-09 (standard tier, short context); not a live account tariff. Price source: https://platform.claude.com/docs/en/about-claude/pricing
- [Claude Fable 5.2](https://artificialanalysis.ai/models/claude-fable-5-2) — Artificial Analysis labels every variant of this model 'Default Fallback': the displayed scores include the benchmark default fallback and are not standalone scores. Provider list price read 2026-12-09 (standard tier, short context); not a live account tariff. Price source: https://platform.claude.com/docs/en/about-claude/pricing
- [Claude Haiku 4.5](https://artificialanalysis.ai/models/claude-4-5-haiku) — Frozen fallback: Artificial Analysis marks this model deprecated and publishes N/A on v5.1 at every effort. `measured` holds its last reading (v5.0.2, read 2026-12-09), version-stamped by `measured_version`: not comparable with v5.1 scores, never a band edge, never a dominance reference, and the cost-aware pool skips it (`lifecycle`). It stays for harness-id resolution and as a fallback seat. Provider list price read 2026-12-09 (standard tier, short context); not a live account tariff. Price source: https://platform.claude.com/docs/en/about-claude/pricing
- [Claude Haiku 5.5](https://artificialanalysis.ai/models/claude-haiku-5-5) — Provider list price read 2026-12-09 (standard tier, short context); not a live account tariff. $0.50/$2.50 per MTok above a 100K-token prompt. Price source: https://platform.claude.com/docs/en/about-claude/pricing
- [Grok 4.7](https://artificialanalysis.ai/models/grok-4-7) — Provider list price read 2026-12-09 (standard tier, short context); not a live account tariff. $4/$12 per MTok at or above a 200K-token prompt. API identity source: https://docs.grok.com/developers/models Price source: https://docs.grok.com/developers/models
- [MiMo V2.6 Pro](https://artificialanalysis.ai/models/mimo-v2-6-pro) — Provider list price read 2026-12-09 (standard tier, short context); not a live account tariff. API identity source: https://mimo.mi.com/docs/en-US/price/pay-as-you-go Price source: https://mimo.mi.com/docs/en-US/price/pay-as-you-go
- [GLM 5.3 Flash](https://artificialanalysis.ai/models/glm-5-3-flash) — Provider list price read 2026-12-09 (standard tier, short context); not a live account tariff. Price source: https://docs.z.ai/guides/overview/pricing
- [Step 5](https://artificialanalysis.ai/models/step-5) — Artificial Analysis publishes one variant and does not say which effort it ran; it is filed as `default`. Provider list price read 2026-12-09 (standard tier, short context); not a live account tariff. Price source: https://platform.stepfun.ai/docs/en/guides/pricing/details
- [Gemini 4 Carbon](https://artificialanalysis.ai/models/gemini-4-carbon) — Provider list price read 2026-12-09 (standard tier, short context); not a live account tariff. Introductory pricing ended 2026-11-30. Price source: https://aistudio.google.com/docs/pricing
- [Gemini 4 Neon](https://artificialanalysis.ai/models/gemini-4-neon) — Provider list price read 2026-12-09 (standard tier, short context); not a live account tariff. Price source: https://aistudio.google.com/docs/pricing
- [Gemini 4 Hydrogen](https://artificialanalysis.ai/models/gemini-4-hydrogen) — Provider list price read 2026-12-09 (standard tier, short context); not a live account tariff. Price source: https://aistudio.google.com/docs/pricing
- [DeepSeek V4.1 Flash](https://artificialanalysis.ai/models/deepseek-v4-1-flash-1017) — Provider list price read 2026-12-09 (standard tier, short context); not a live account tariff. Peak rate; off-peak is half. Price source: https://api-docs.deepseek.com/quick_start/pricing/
- [Qwen4 Max](https://artificialanalysis.ai/models/qwen4-max) — Provider list price read 2026-12-09 (standard tier, short context); not a live account tariff. International price. Price source: https://www.alibabacloud.com/help/en/model-studio/model-pricing
- [GLM 5.4](https://artificialanalysis.ai/models/glm-5-4) — Provider list price read 2026-12-09 (standard tier, short context); not a live account tariff. Price source: https://docs.z.ai/guides/overview/pricing
- [Kimi K3.1 Pro](https://artificialanalysis.ai/models/kimi-k3-1-pro) — Provider list price read 2026-12-09 (standard tier, short context); not a live account tariff. Price source: https://platform.kimi.ai/docs/pricing/chat
- [MiniMax M4](https://artificialanalysis.ai/models/minimax-m4) — Provider list price read 2026-12-09 (standard tier, short context); not a live account tariff. Price source: https://platform.minimax.io/docs/pricing/overview
- [GPT-6.3 Astra](https://artificialanalysis.ai/models/gpt-6-3-astra) — List price as shown on the Artificial Analysis model page, read 2026-12-20; not a live account tariff. Price source: https://artificialanalysis.ai/models/gpt-6-3-astra
- [Gemini Helium](https://artificialanalysis.ai/models/gemini-helium) — List price as shown on the Artificial Analysis model page, read 2026-12-20 (standard tier); not a live account tariff and not a provider page. Price source: https://artificialanalysis.ai/models/gemini-helium
- [Mistral 5 Flash](https://artificialanalysis.ai/models/mistral-5-0-flash) — List price as shown on the Artificial Analysis model page, read 2026-12-20 (standard tier); not a live account tariff and not a provider page. Price source: https://artificialanalysis.ai/models/mistral-5-0-flash
- [Mistral 5 Nano](https://artificialanalysis.ai/models/mistral-5-0-nano) — List price as shown on the Artificial Analysis model page, read 2026-12-20 (standard tier); not a live account tariff and not a provider page. Price source: https://artificialanalysis.ai/models/mistral-5-0-nano
- [Tencent Hy4](https://artificialanalysis.ai/models/tencent-hy4) — List price as shown on the Artificial Analysis model page, read 2026-12-20 (standard tier); not a live account tariff and not a provider page. Price source: https://artificialanalysis.ai/models/tencent-hy4
- [Amazon Ergo](https://artificialanalysis.ai/models/amazon-ergo) — List price as shown on the Artificial Analysis model page, read 2026-12-20 (standard tier); not a live account tariff and not a provider page. Price source: https://artificialanalysis.ai/models/amazon-ergo
- [Muse Wonder](https://artificialanalysis.ai/models/muse-wonder) — List price as shown on the Artificial Analysis model page, read 2026-12-20 (standard tier); not a live account tariff and not a provider page. Price source: https://artificialanalysis.ai/models/muse-wonder
- [Muse Ember 1.1](https://artificialanalysis.ai/models/muse-ember-1-1) — List price as shown on the Artificial Analysis model page, read 2026-12-20 (standard tier); not a live account tariff and not a provider page. Price source: https://artificialanalysis.ai/models/muse-ember-1-1
- [Claude Opus 5.6](https://artificialanalysis.ai/models/claude-opus-5-6) — Provider list price read 2026-12-22 (Anthropic announcement and pricing page); not a live account tariff. Every $/task point is measured (Artificial Analysis v5.1 comparison page, read 2026-12-22). Price source: https://platform.claude.com/docs/en/about-claude/pricing
- [Claude Sonnet 5.6](https://artificialanalysis.ai/models/claude-sonnet-5-6) — Provider list price read 2026-12-22 (Anthropic announcement and pricing page); not a live account tariff. Every $/task point is measured (Artificial Analysis v5.1 comparison page, read 2026-12-22). Price source: https://platform.claude.com/docs/en/about-claude/pricing

Missing score or cost values stay `—`; no values are interpolated, and the only derived values are the `~` bridge points and the `~` carried (`estimated`) USD/task values above, both labelled as such. Adjacent deltas are emitted only where both consecutive measured tuples are complete. Equal displayed scores mean no measured gain at displayed precision, not proof that the underlying scores are identical. Pareto claims, if made downstream, must stay within one model and the same benchmark settings.
