<!-- llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving -->
# Model thinking matrix — AA v5.0.2 snapshot

Observed: 2026-12-09. Scores and weighted USD/task costs come from the Artificial Analysis Intelligence Index v5.0.2 snapshot, not live account tariffs or a guarantee of repository outcomes. [Overall leaderboard](https://artificialanalysis.ai/leaderboards/models).

This report compares measurements. It cannot automatically select a model, establish account availability, or replace security, payment, migration, concurrency, or compatibility review floors.

## Indices

Benchmark cost index: `100 × observed benchmark cost / $0.50`; index 100 is a fixed $0.50 per task, not a model. Token basket index: `100 × (input price + 0.25 × output price) / $9`, using a synthetic 1M uncached input + 250K output basket, where a $4/$20 price is 100. The token basket is not a measured task cost.

## Per-model measurements and adjacent effort deltas

`~` marks an estimated point, not a measurement: a point Artificial Analysis v4.3.2 scored but v5.0.2 does not is carried to v5.0.2 through bridge models that have a value in both versions at the same effort (est = x v4.3.2 / bridge v4.3.2 × bridge v5.0.2; the bridges of the same provider when there are any, else all; the median of the per-bridge estimates; whole-number score, cost to four decimals). The bridges and their spread are in `models/top-models.json` under `estimated`. An estimate fills no measured cell, moves no tier and is never read as a score.

| Model | Display name | Effort | Score | USD/task | Benchmark cost index | Token basket index | Adjacent measured delta | Internal reading |
| --- | --- | --- | ---: | ---: | ---: | ---: | --- | --- |
| gpt-5-6-luna | GPT-5.6 Luna | none | — | — | — | 6 | — | No complete current benchmark tuple; do not infer. |
| gpt-5-6-luna | GPT-5.6 Luna | low | ~15 | ~$0.0143 | ~3 | 6 | — | Estimated, not measured: 2 bridges (gpt-6-astra, gpt-6-luna), score spread 10–20; never compared with a measured point. |
| gpt-5-6-luna | GPT-5.6 Luna | medium | ~21 | ~$0.0388 | ~8 | 6 | — | Estimated, not measured: 2 bridges (gpt-6-astra, gpt-6-luna), score spread 16–26; never compared with a measured point. |
| gpt-5-6-luna | GPT-5.6 Luna | high | ~28 | ~$0.086 | ~17 | 6 | — | Estimated, not measured: 2 bridges (gpt-6-astra, gpt-6-luna), score spread 21–35; never compared with a measured point. |
| gpt-5-6-luna | GPT-5.6 Luna | xhigh | ~30 | ~$0.1884 | ~38 | 6 | — | Estimated, not measured: 2 bridges (gpt-6-astra, gpt-6-luna), score spread 24–37; never compared with a measured point. |
| gpt-5-6-luna | GPT-5.6 Luna | max | 24 | $0.3313 | 66 | 6 | — | First measured effort for this model; no internal effort comparison. |
| gpt-6-luna | GPT-6 Luna | none | 9 | $0.0714 | 14 | 3 | — | First measured effort for this model; no internal effort comparison. |
| gpt-6-luna | GPT-6 Luna | low | 10 | $0.0051 | 1 | 3 | -$0.0663 (0.07×); +1 score | Compare only with adjacent measured effort; higher effort raises observed cost. |
| gpt-6-luna | GPT-6 Luna | medium | 18 | $0.0422 | 8 | 3 | +$0.0371 (8.27×); +8 score | Compare only with adjacent measured effort; higher effort raises observed cost. |
| gpt-6-luna | GPT-6 Luna | high | 21 | $0.0729 | 15 | 3 | +$0.0307 (1.73×); +3 score | Compare only with adjacent measured effort; higher effort raises observed cost. |
| gpt-6-luna | GPT-6 Luna | xhigh | 23 | $0.1041 | 21 | 3 | +$0.0312 (1.43×); +2 score | Compare only with adjacent measured effort; higher effort raises observed cost. |
| gpt-6-luna | GPT-6 Luna | max | 28 | $0.152 | 30 | 3 | +$0.0479 (1.46×); +5 score | Compare only with adjacent measured effort; higher effort raises observed cost. |
| gpt-5-6-terra | GPT-5.6 Terra | none | — | — | — | 56 | — | No complete current benchmark tuple; do not infer. |
| gpt-5-6-terra | GPT-5.6 Terra | low | ~19 | ~$0.2009 | ~40 | 56 | — | Estimated, not measured: 2 bridges (gpt-6-astra, gpt-6-luna), score spread 13–25; never compared with a measured point. |
| gpt-5-6-terra | GPT-5.6 Terra | medium | ~25 | ~$0.3496 | ~70 | 56 | — | Estimated, not measured: 2 bridges (gpt-6-astra, gpt-6-luna), score spread 19–31; never compared with a measured point. |
| gpt-5-6-terra | GPT-5.6 Terra | high | ~29 | ~$0.7313 | ~146 | 56 | — | Estimated, not measured: 2 bridges (gpt-6-astra, gpt-6-luna), score spread 22–37; never compared with a measured point. |
| gpt-5-6-terra | GPT-5.6 Terra | xhigh | ~33 | ~$1.3187 | ~264 | 56 | — | Estimated, not measured: 2 bridges (gpt-6-astra, gpt-6-luna), score spread 26–40; never compared with a measured point. |
| gpt-5-6-terra | GPT-5.6 Terra | max | 32 | $3.7349 | 747 | 56 | — | First measured effort for this model; no internal effort comparison. |
| gpt-6-1-terra | GPT-6.1 Terra | none | 30 | $0.2259 | 45 | 25 | — | First measured effort for this model; no internal effort comparison. |
| gpt-6-1-terra | GPT-6.1 Terra | low | 29 | $0.0713 | 14 | 25 | -$0.1546 (0.32×); -1 score | Compare only with adjacent measured effort; higher effort raises observed cost. |
| gpt-6-1-terra | GPT-6.1 Terra | medium | 38 | $0.1688 | 34 | 25 | +$0.0975 (2.37×); +9 score | Compare only with adjacent measured effort; higher effort raises observed cost. |
| gpt-6-1-terra | GPT-6.1 Terra | high | 43 | $0.2593 | 52 | 25 | +$0.0905 (1.54×); +5 score | Compare only with adjacent measured effort; higher effort raises observed cost. |
| gpt-6-1-terra | GPT-6.1 Terra | xhigh | 45 | $0.4007 | 80 | 25 | +$0.1414 (1.55×); +2 score | Compare only with adjacent measured effort; higher effort raises observed cost. |
| gpt-6-1-terra | GPT-6.1 Terra | max | 51 | $0.9611 | 192 | 25 | +$0.5604 (2.40×); +6 score | Compare only with adjacent measured effort; higher effort raises observed cost. |
| gpt-5-6-sol | GPT-5.6 Sol | low | ~23 | ~$0.373 | ~75 | 139 | — | Estimated, not measured: 2 bridges (gpt-6-astra, gpt-6-luna), score spread 16–31; never compared with a measured point. |
| gpt-5-6-sol | GPT-5.6 Sol | medium | ~32 | ~$0.9711 | ~194 | 139 | — | Estimated, not measured: 2 bridges (gpt-6-astra, gpt-6-luna), score spread 24–41; never compared with a measured point. |
| gpt-5-6-sol | GPT-5.6 Sol | high | ~36 | ~$1.7423 | ~348 | 139 | — | Estimated, not measured: 2 bridges (gpt-6-astra, gpt-6-luna), score spread 28–45; never compared with a measured point. |
| gpt-5-6-sol | GPT-5.6 Sol | xhigh | ~38 | ~$2.47 | ~494 | 139 | — | Estimated, not measured: 2 bridges (gpt-6-astra, gpt-6-luna), score spread 30–47; never compared with a measured point. |
| gpt-5-6-sol | GPT-5.6 Sol | max | ~36 | ~$4.3211 | ~864 | 139 | — | Estimated, not measured: 5 bridges (gpt-5-6-luna, gpt-5-6-terra, gpt-6-astra, gpt-6-luna, gpt-6-sol), score spread 30–51; never compared with a measured point. |
| gpt-6-sol | GPT-6 Sol | none | — | — | — | 50 | — | No complete current benchmark tuple; do not infer. |
| gpt-6-sol | GPT-6 Sol | low | ~24 | ~$0.1865 | ~37 | 50 | — | Estimated, not measured: 2 bridges (gpt-6-astra, gpt-6-luna), score spread 16–32; never compared with a measured point. |
| gpt-6-sol | GPT-6 Sol | medium | ~33 | ~$0.4855 | ~97 | 50 | — | Estimated, not measured: 2 bridges (gpt-6-astra, gpt-6-luna), score spread 25–42; never compared with a measured point. |
| gpt-6-sol | GPT-6 Sol | high | ~37 | ~$0.7959 | ~159 | 50 | — | Estimated, not measured: 2 bridges (gpt-6-astra, gpt-6-luna), score spread 28–46; never compared with a measured point. |
| gpt-6-sol | GPT-6 Sol | xhigh | ~38 | ~$1.1094 | ~222 | 50 | — | Estimated, not measured: 2 bridges (gpt-6-astra, gpt-6-luna), score spread 30–47; never compared with a measured point. |
| gpt-6-sol | GPT-6 Sol | max | 44 | $2.4658 | 493 | 50 | — | First measured effort for this model; no internal effort comparison. |
| gpt-6-1-sol | GPT-6.1 Sol | low | 35 | $0.1615 | 32 | 50 | — | First measured effort for this model; no internal effort comparison. |
| gpt-6-1-sol | GPT-6.1 Sol | medium | 46 | $0.3594 | 72 | 50 | +$0.1979 (2.23×); +11 score | Compare only with adjacent measured effort; higher effort raises observed cost. |
| gpt-6-1-sol | GPT-6.1 Sol | high | 50 | $0.591 | 118 | 50 | +$0.2316 (1.64×); +4 score | Compare only with adjacent measured effort; higher effort raises observed cost. |
| gpt-6-1-sol | GPT-6.1 Sol | xhigh | 52 | $0.764 | 153 | 50 | +$0.173 (1.29×); +2 score | Compare only with adjacent measured effort; higher effort raises observed cost. |
| gpt-6-1-sol | GPT-6.1 Sol | max | 55 | $1.2721 | 254 | 50 | +$0.5081 (1.67×); +3 score | Compare only with adjacent measured effort; higher effort raises observed cost. |
| gpt-6-2-sol | GPT-6.2 Sol | low | 41 | $0.1836 | 37 | 50 | — | First measured effort for this model; no internal effort comparison. |
| gpt-6-2-sol | GPT-6.2 Sol | medium | 52 | $0.4061 | 81 | 50 | +$0.2225 (2.21×); +11 score | Compare only with adjacent measured effort; higher effort raises observed cost. |
| gpt-6-2-sol | GPT-6.2 Sol | high | 55 | $0.5636 | 113 | 50 | +$0.1575 (1.39×); +3 score | Compare only with adjacent measured effort; higher effort raises observed cost. |
| gpt-6-2-sol | GPT-6.2 Sol | xhigh | 56 | $0.648 | 130 | 50 | +$0.0844 (1.15×); +1 score | Compare only with adjacent measured effort; higher effort raises observed cost. |
| gpt-6-2-sol | GPT-6.2 Sol | max | 57 | $1.0144 | 203 | 50 | +$0.3664 (1.57×); +1 score | Compare only with adjacent measured effort; higher effort raises observed cost. |
| gpt-6-astra | GPT-6 Astra | low | 43 | $1.4237 | 285 | 250 | — | First measured effort for this model; no internal effort comparison. |
| gpt-6-astra | GPT-6 Astra | medium | 52 | $2.7324 | 546 | 250 | +$1.3087 (1.92×); +9 score | Compare only with adjacent measured effort; higher effort raises observed cost. |
| gpt-6-astra | GPT-6 Astra | high | 55 | $3.2386 | 648 | 250 | +$0.5062 (1.19×); +3 score | Compare only with adjacent measured effort; higher effort raises observed cost. |
| gpt-6-astra | GPT-6 Astra | xhigh | 55 | $3.6589 | 732 | 250 | +$0.4203 (1.13×); no measured gain at displayed precision | No measured score gain at displayed precision; retain lower-cost prior level unless another need is evidenced. |
| gpt-6-astra | GPT-6 Astra | max | 57 | $6.2447 | 1249 | 250 | +$2.5858 (1.71×); +2 score | Compare only with adjacent measured effort; higher effort raises observed cost. |
| gpt-6-2-astra | GPT-6.2 Astra | low | 46 | $0.6617 | 132 | 200 | — | First measured effort for this model; no internal effort comparison. |
| gpt-6-2-astra | GPT-6.2 Astra | medium | 57 | $1.6177 | 324 | 200 | +$0.956 (2.44×); +11 score | Compare only with adjacent measured effort; higher effort raises observed cost. |
| gpt-6-2-astra | GPT-6.2 Astra | high | 60 | $2.0739 | 415 | 200 | +$0.4562 (1.28×); +3 score | Compare only with adjacent measured effort; higher effort raises observed cost. |
| gpt-6-2-astra | GPT-6.2 Astra | xhigh | 62 | $2.5211 | 504 | 200 | +$0.4472 (1.22×); +2 score | Compare only with adjacent measured effort; higher effort raises observed cost. |
| gpt-6-2-astra | GPT-6.2 Astra | max | 62 | $3.9979 | 800 | 200 | +$1.4768 (1.59×); no measured gain at displayed precision | No measured score gain at displayed precision; retain lower-cost prior level unless another need is evidenced. |
| claude-sonnet-5 | Claude Sonnet 5 | low | ~20 | ~$0.9333 | ~187 | 50 | — | Estimated, not measured: 2 bridges (claude-fable-5-1, claude-opus-5-5), score spread 20–20; never compared with a measured point. |
| claude-sonnet-5 | Claude Sonnet 5 | medium | ~25 | ~$1.8482 | ~370 | 50 | — | Estimated, not measured: 2 bridges (claude-fable-5-1, claude-opus-5-5), score spread 25–26; never compared with a measured point. |
| claude-sonnet-5 | Claude Sonnet 5 | high | ~30 | ~$3.4297 | ~686 | 50 | — | Estimated, not measured: 2 bridges (claude-fable-5-1, claude-opus-5-5), score spread 29–31; never compared with a measured point. |
| claude-sonnet-5 | Claude Sonnet 5 | xhigh | ~34 | ~$5.1111 | ~1022 | 50 | — | Estimated, not measured: 2 bridges (claude-fable-5-1, claude-opus-5-5), score spread 32–35; never compared with a measured point. |
| claude-sonnet-5 | Claude Sonnet 5 | max | ~35 | ~$8.6683 | ~1734 | 50 | — | Estimated, not measured: 3 bridges (claude-fable-5-1, claude-opus-5, claude-opus-5-5), score spread 33–39; never compared with a measured point. |
| claude-sonnet-5-5 | Claude Sonnet 5.5 | low | 26 | $0.5113 | 102 | 50 | — | Segregate from standalone cross-model comparisons. |
| claude-sonnet-5-5 | Claude Sonnet 5.5 | medium | 31 | $0.7807 | 156 | 50 | +$0.2694 (1.53×); +5 score | Segregate from standalone cross-model comparisons. |
| claude-sonnet-5-5 | Claude Sonnet 5.5 | high | 41 | $1.6361 | 327 | 50 | +$0.8554 (2.10×); +10 score | Segregate from standalone cross-model comparisons. |
| claude-sonnet-5-5 | Claude Sonnet 5.5 | xhigh | 50 | $4.092 | 818 | 50 | +$2.4559 (2.50×); +9 score | Segregate from standalone cross-model comparisons. |
| claude-sonnet-5-5 | Claude Sonnet 5.5 | max | 55 | $10.0206 | 2004 | 50 | +$5.9286 (2.45×); +5 score | Segregate from standalone cross-model comparisons. |
| claude-opus-5 | Claude Opus 5 | low | ~32 | ~$2.0131 | ~403 | 125 | — | Estimated, not measured: 2 bridges (claude-fable-5-1, claude-opus-5-5), score spread 32–33; never compared with a measured point. |
| claude-opus-5 | Claude Opus 5 | medium | ~41 | ~$4.0476 | ~810 | 125 | — | Estimated, not measured: 2 bridges (claude-fable-5-1, claude-opus-5-5), score spread 39–42; never compared with a measured point. |
| claude-opus-5 | Claude Opus 5 | high | ~45 | ~$6.9169 | ~1383 | 125 | — | Estimated, not measured: 2 bridges (claude-fable-5-1, claude-opus-5-5), score spread 44–46; never compared with a measured point. |
| claude-opus-5 | Claude Opus 5 | xhigh | ~49 | ~$8.6906 | ~1738 | 125 | — | Estimated, not measured: 2 bridges (claude-fable-5-1, claude-opus-5-5), score spread 47–52; never compared with a measured point. |
| claude-opus-5 | Claude Opus 5 | max | 44 | $11.8215 | 2364 | 125 | — | First measured effort for this model; no internal effort comparison. |
| claude-opus-5-5 | Claude Opus 5.5 | low | 35 | $0.9755 | 195 | 100 | — | Segregate from standalone cross-model comparisons. |
| claude-opus-5-5 | Claude Opus 5.5 | medium | 48 | $2.4511 | 490 | 100 | +$1.4756 (2.51×); +13 score | Segregate from standalone cross-model comparisons. |
| claude-opus-5-5 | Claude Opus 5.5 | high | 52 | $3.4647 | 693 | 100 | +$1.0136 (1.41×); +4 score | Segregate from standalone cross-model comparisons. |
| claude-opus-5-5 | Claude Opus 5.5 | xhigh | 58 | $6.0472 | 1209 | 100 | +$2.5825 (1.75×); +6 score | Segregate from standalone cross-model comparisons. |
| claude-opus-5-5 | Claude Opus 5.5 | max | 59 | $10.0364 | 2007 | 100 | +$3.9892 (1.66×); +1 score | Segregate from standalone cross-model comparisons. |
| claude-fable-5-1 | Claude Fable 5.1 | low | 39 | $4.4711 | 894 | 250 | — | Segregate from standalone cross-model comparisons. |
| claude-fable-5-1 | Claude Fable 5.1 | medium | 43 | $5.5643 | 1113 | 250 | +$1.0932 (1.24×); +4 score | Segregate from standalone cross-model comparisons. |
| claude-fable-5-1 | Claude Fable 5.1 | high | 47 | $7.54 | 1508 | 250 | +$1.9757 (1.36×); +4 score | Segregate from standalone cross-model comparisons. |
| claude-fable-5-1 | Claude Fable 5.1 | xhigh | 50 | $10.8475 | 2170 | 250 | +$3.3075 (1.44×); +3 score | Segregate from standalone cross-model comparisons. |
| claude-fable-5-1 | Claude Fable 5.1 | max | 49 | $12.994 | 2599 | 250 | +$2.1465 (1.20×); -1 score | Segregate from standalone cross-model comparisons. |
| claude-fable-5 | Claude Fable 5 | max | ~46 | ~$14.9014 | ~2980 | 250 | — | Estimated, not measured: 3 bridges (claude-fable-5-1, claude-opus-5, claude-opus-5-5), score spread 43–51; never compared with a measured point. |
| claude-fable-5-2 | Claude Fable 5.2 | low | 54 | $3.0972 | 619 | 200 | — | Segregate from standalone cross-model comparisons. |
| claude-fable-5-2 | Claude Fable 5.2 | medium | 56 | $3.8026 | 761 | 200 | +$0.7054 (1.23×); +2 score | Segregate from standalone cross-model comparisons. |
| claude-fable-5-2 | Claude Fable 5.2 | high | 62 | $9.0784 | 1816 | 200 | +$5.2758 (2.39×); +6 score | Segregate from standalone cross-model comparisons. |
| claude-fable-5-2 | Claude Fable 5.2 | xhigh | 62 | $14.8286 | 2966 | 200 | +$5.7502 (1.63×); no measured gain at displayed precision | Segregate from standalone cross-model comparisons. |
| claude-fable-5-2 | Claude Fable 5.2 | max | 65 | $26.5386 | 5308 | 200 | +$11.71 (1.79×); +3 score | Segregate from standalone cross-model comparisons. |
| claude-4-5-haiku | Claude Haiku 4.5 | disabled | — | — | — | 25 | — | No complete current benchmark tuple; do not infer. |
| claude-4-5-haiku | Claude Haiku 4.5 | enabled | 7 | $0.5318 | 106 | 25 | — | First measured effort for this model; no internal effort comparison. |
| claude-haiku-5-5 | Claude Haiku 5.5 | low | 19 | $0.0438 | 9 | 3 | — | First measured effort for this model; no internal effort comparison. |
| claude-haiku-5-5 | Claude Haiku 5.5 | medium | 25 | $0.0918 | 18 | 3 | +$0.048 (2.10×); +6 score | Compare only with adjacent measured effort; higher effort raises observed cost. |
| claude-haiku-5-5 | Claude Haiku 5.5 | high | 30 | $0.1586 | 32 | 3 | +$0.0668 (1.73×); +5 score | Compare only with adjacent measured effort; higher effort raises observed cost. |
| claude-haiku-5-5 | Claude Haiku 5.5 | xhigh | 35 | $0.2484 | 50 | 3 | +$0.0898 (1.57×); +5 score | Compare only with adjacent measured effort; higher effort raises observed cost. |
| claude-haiku-5-5 | Claude Haiku 5.5 | max | 37 | $0.411 | 82 | 3 | +$0.1626 (1.65×); +2 score | Compare only with adjacent measured effort; higher effort raises observed cost. |
| muse-spark-1-3 | Muse Spark 1.3 | minimal | — | — | — | 26 | — | No complete current benchmark tuple; do not infer. |
| muse-spark-1-3 | Muse Spark 1.3 | low | — | — | — | 26 | — | No complete current benchmark tuple; do not infer. |
| muse-spark-1-3 | Muse Spark 1.3 | medium | — | — | — | 26 | — | No complete current benchmark tuple; do not infer. |
| muse-spark-1-3 | Muse Spark 1.3 | high | — | — | — | 26 | — | No complete current benchmark tuple; do not infer. |
| muse-spark-1-3 | Muse Spark 1.3 | xhigh | ~38 | ~$2.6244 | ~525 | 26 | — | Estimated, not measured: 6 bridges (claude-fable-5-1, claude-opus-5-5, gpt-6-astra, gpt-6-luna, grok-4-6, grok-4-7), score spread 30–48; never compared with a measured point. |
| muse-spark-1-3 | Muse Spark 1.3 | max | 37 | $2.3858 | 477 | 26 | — | First measured effort for this model; no internal effort comparison. |
| grok-4-7 | Grok 4.7 | low | 31 | $2.9222 | 584 | 39 | — | First measured effort for this model; no internal effort comparison. |
| grok-4-7 | Grok 4.7 | medium | — | — | — | 39 | — | No complete current benchmark tuple; do not infer. |
| grok-4-7 | Grok 4.7 | high | 35 | $6.1836 | 1237 | 39 | — | First measured effort for this model; no internal effort comparison. |
| grok-4-7 | Grok 4.7 | xhigh | 35 | $7.7715 | 1554 | 39 | +$1.5879 (1.26×); no measured gain at displayed precision | No measured score gain at displayed precision; retain lower-cost prior level unless another need is evidenced. |
| grok-4-6 | Grok 4.6 | low | ~29 | ~$0.8424 | ~168 | 39 | — | Estimated, not measured: 5 bridges (claude-fable-5-1, claude-opus-5-5, gemini-3-8-flash, gpt-6-astra, gpt-6-luna), score spread 17–33; never compared with a measured point. |
| grok-4-6 | Grok 4.6 | medium | ~38 | ~$2.8008 | ~560 | 39 | — | Estimated, not measured: 5 bridges (claude-fable-5-1, claude-opus-5-5, gemini-3-8-flash, gpt-6-astra, gpt-6-luna), score spread 27–45; never compared with a measured point. |
| grok-4-6 | Grok 4.6 | high | ~33 | ~$4.213 | ~843 | 39 | — | Estimated, not measured: 1 bridge (grok-4-7), score spread 33–33; never compared with a measured point. |
| grok-4-6 | Grok 4.6 | xhigh | 31 | $4.68 | 936 | 39 | — | First measured effort for this model; no internal effort comparison. |
| mimo-v2-6-pro | MiMo V2.6 Pro | default | 30 | $0.2572 | 51 | 7 | — | First measured effort for this model; no internal effort comparison. |
| qwen3-8-max | Qwen3.8 Max | default | 34 | $10.0285 | 2006 | 39 | — | First measured effort for this model; no internal effort comparison. |
| glm-5-3 | GLM 5.3 | low | 23 | $1.5749 | 315 | 28 | — | First measured effort for this model; no internal effort comparison. |
| glm-5-3 | GLM 5.3 | high | — | — | — | 28 | — | No complete current benchmark tuple; do not infer. |
| glm-5-3 | GLM 5.3 | max | 32 | $5.0093 | 1002 | 28 | — | First measured effort for this model; no internal effort comparison. |
| glm-5-3-flash | GLM 5.3 Flash | low | — | — | — | 3 | — | No complete current benchmark tuple; do not infer. |
| glm-5-3-flash | GLM 5.3 Flash | high | — | — | — | 3 | — | No complete current benchmark tuple; do not infer. |
| glm-5-3-flash | GLM 5.3 Flash | max | 28 | $0.5833 | 117 | 3 | — | First measured effort for this model; no internal effort comparison. |
| step-5 | Step 5 | default | 40 | $1.4779 | 296 | 19 | — | First measured effort for this model; no internal effort comparison. |
| kimi-k3 | Kimi K3 | low | 17 | $2.3688 | 474 | 75 | — | First measured effort for this model; no internal effort comparison. |
| kimi-k3 | Kimi K3 | high | — | — | — | 75 | — | No complete current benchmark tuple; do not infer. |
| kimi-k3 | Kimi K3 | max | ~36 | ~$4.0346 | ~807 | 75 | — | Estimated, not measured: 11 bridges (claude-fable-5-1, claude-opus-5, claude-opus-5-5, deepseek-v4-1-flash, glm-5-3, gpt-5-6-luna, gpt-5-6-terra, gpt-6-astra, gpt-6-luna, gpt-6-sol, muse-spark-1-3), score spread 29–47; never compared with a measured point. |
| gemini-3-8-flash | Gemini 3.8 Flash | low | 23 | — | — | 19 | — | No complete current benchmark tuple; do not infer. |
| gemini-3-8-flash | Gemini 3.8 Flash | medium | 30 | $2.6064 | 521 | 19 | — | First measured effort for this model; no internal effort comparison. |
| gemini-3-8-flash | Gemini 3.8 Flash | high | 31 | $3.0217 | 604 | 19 | +$0.4153 (1.16×); +1 score | Compare only with adjacent measured effort; higher effort raises observed cost. |
| gemini-4-carbon | Gemini 4 Carbon | low | 54 | $7.1866 | 1437 | 100 | — | First measured effort for this model; no internal effort comparison. |
| gemini-4-carbon | Gemini 4 Carbon | medium | 58 | $6.5858 | 1317 | 100 | -$0.6008 (0.92×); +4 score | Compare only with adjacent measured effort; higher effort raises observed cost. |
| gemini-4-carbon | Gemini 4 Carbon | high | 60 | $7.7555 | 1551 | 100 | +$1.1697 (1.18×); +2 score | Compare only with adjacent measured effort; higher effort raises observed cost. |
| gemini-4-neon | Gemini 4 Neon | low | 44 | $0.8819 | 176 | 75 | — | First measured effort for this model; no internal effort comparison. |
| gemini-4-neon | Gemini 4 Neon | medium | 55 | $1.9046 | 381 | 75 | +$1.0227 (2.16×); +11 score | Compare only with adjacent measured effort; higher effort raises observed cost. |
| gemini-4-neon | Gemini 4 Neon | high | 60 | $3.7427 | 749 | 75 | +$1.8381 (1.97×); +5 score | Compare only with adjacent measured effort; higher effort raises observed cost. |
| gemini-4-neon | Gemini 4 Neon | xhigh | 62 | $6.4448 | 1289 | 75 | +$2.7021 (1.72×); +2 score | Compare only with adjacent measured effort; higher effort raises observed cost. |
| gemini-4-hydrogen | Gemini 4 Hydrogen | low | 27 | $0.3674 | 73 | 38 | — | First measured effort for this model; no internal effort comparison. |
| gemini-4-hydrogen | Gemini 4 Hydrogen | medium | 41 | $0.798 | 160 | 38 | +$0.4306 (2.17×); +14 score | Compare only with adjacent measured effort; higher effort raises observed cost. |
| gemini-4-hydrogen | Gemini 4 Hydrogen | high | 51 | $1.8733 | 375 | 38 | +$1.0753 (2.35×); +10 score | Compare only with adjacent measured effort; higher effort raises observed cost. |
| gemini-4-hydrogen | Gemini 4 Hydrogen | xhigh | 54 | $3.1602 | 632 | 38 | +$1.2869 (1.69×); +3 score | Compare only with adjacent measured effort; higher effort raises observed cost. |
| deepseek-v4-1-flash | DeepSeek V4.1 Flash | none | 19 | $0.4254 | 85 | 7 | — | First measured effort for this model; no internal effort comparison. |
| deepseek-v4-1-flash | DeepSeek V4.1 Flash | low | — | — | — | 7 | — | No complete current benchmark tuple; do not infer. |
| deepseek-v4-1-flash | DeepSeek V4.1 Flash | high | 29 | $0.4562 | 91 | 7 | — | First measured effort for this model; no internal effort comparison. |
| deepseek-v4-1-flash | DeepSeek V4.1 Flash | max | 32 | $0.6021 | 120 | 7 | +$0.1459 (1.32×); +3 score | Compare only with adjacent measured effort; higher effort raises observed cost. |
| minimax-m3 | MiniMax M3 | default | 19 | $1.291 | 258 | 7 | — | First measured effort for this model; no internal effort comparison. |
| qwen4-max | Qwen4 Max | low | — | — | — | 29 | — | No complete current benchmark tuple; do not infer. |
| qwen4-max | Qwen4 Max | high | — | — | — | 29 | — | No complete current benchmark tuple; do not infer. |
| qwen4-max | Qwen4 Max | xhigh | 43 | $3.2681 | 654 | 29 | — | First measured effort for this model; no internal effort comparison. |
| glm-5-4 | GLM 5.4 | low | 31 | $2.7139 | 543 | 28 | — | First measured effort for this model; no internal effort comparison. |
| glm-5-4 | GLM 5.4 | high | 36 | $3.3018 | 660 | 28 | +$0.5879 (1.22×); +5 score | Compare only with adjacent measured effort; higher effort raises observed cost. |
| glm-5-4 | GLM 5.4 | max | 42 | $5.0825 | 1016 | 28 | +$1.7807 (1.54×); +6 score | Compare only with adjacent measured effort; higher effort raises observed cost. |
| kimi-k3-1-pro | Kimi K3.1 Pro | low | — | — | — | 50 | — | No complete current benchmark tuple; do not infer. |
| kimi-k3-1-pro | Kimi K3.1 Pro | high | — | — | — | 50 | — | No complete current benchmark tuple; do not infer. |
| kimi-k3-1-pro | Kimi K3.1 Pro | max | 47 | $3.6812 | 736 | 50 | — | First measured effort for this model; no internal effort comparison. |
| minimax-m4 | MiniMax M4 | low | — | — | — | 18 | — | No complete current benchmark tuple; do not infer. |
| minimax-m4 | MiniMax M4 | medium | — | — | — | 18 | — | No complete current benchmark tuple; do not infer. |
| minimax-m4 | MiniMax M4 | high | — | — | — | 18 | — | No complete current benchmark tuple; do not infer. |
| minimax-m4 | MiniMax M4 | xhigh | — | — | — | 18 | — | No complete current benchmark tuple; do not infer. |
| minimax-m4 | MiniMax M4 | max | 47 | $1.7373 | 347 | 18 | — | First measured effort for this model; no internal effort comparison. |
| minimax-m3-1-flash | MiniMax M3.1 Flash | low | — | — | — | 3 | — | No complete current benchmark tuple; do not infer. |
| minimax-m3-1-flash | MiniMax M3.1 Flash | medium | — | — | — | 3 | — | No complete current benchmark tuple; do not infer. |
| minimax-m3-1-flash | MiniMax M3.1 Flash | high | — | — | — | 3 | — | No complete current benchmark tuple; do not infer. |
| minimax-m3-1-flash | MiniMax M3.1 Flash | xhigh | — | — | — | 3 | — | No complete current benchmark tuple; do not infer. |
| minimax-m3-1-flash | MiniMax M3.1 Flash | max | 29 | $0.492 | 98 | 3 | — | First measured effort for this model; no internal effort comparison. |

## Raw token prices

| Model family | Input USD/MTok | Output USD/MTok | Price note |
| --- | ---: | ---: | --- |
| GPT-5.6 Luna | $0.200 | $1.200 | Provider list price read 2026-12-09 (standard tier, short context); not a live account tariff. $0.40/$1.80 above a 272K-token prompt. |
| GPT-6 Luna | $0.100 | $0.500 | Provider list price read 2026-12-09 (standard tier, short context); not a live account tariff. $0.20/$0.75 above a 272K-token prompt. |
| GPT-5.6 Terra | $2.000 | $12.000 | Provider list price read 2026-12-09 (standard tier, short context); not a live account tariff. $4.00/$18.00 above a 272K-token prompt. |
| GPT-6.1 Terra | $1.000 | $5.000 | Provider list price read 2026-12-09 (standard tier, short context); not a live account tariff. $2.00/$7.50 above a 272K-token prompt. |
| GPT-5.6 Sol | $5.000 | $30.000 | Provider list price read 2026-12-09 (standard tier, short context); not a live account tariff. $10.00/$45.00 above a 272K-token prompt. |
| GPT-6 Sol | $2.000 | $10.000 | Provider list price read 2026-12-09 (standard tier, short context); not a live account tariff. $4.00/$15.00 above a 272K-token prompt. |
| GPT-6.1 Sol | $2.000 | $10.000 | Provider list price read 2026-12-09 (standard tier, short context); not a live account tariff. $4.00/$15.00 above a 272K-token prompt. |
| GPT-6.2 Sol | $2.000 | $10.000 | Provider list price read 2026-12-09 (standard tier, short context); not a live account tariff. $4.00/$15.00 above a 272K-token prompt. |
| GPT-6 Astra | $10.000 | $50.000 | Provider list price read 2026-12-09 (standard tier, short context); not a live account tariff. $20.00/$75.00 above a 272K-token prompt. |
| GPT-6.2 Astra | $8.000 | $40.000 | Provider list price read 2026-12-09 (standard tier, short context); not a live account tariff. $16.00/$60.00 above a 272K-token prompt. |
| Claude Sonnet 5 | $2.000 | $10.000 | Provider list price read 2026-12-09 (standard tier, short context); not a live account tariff. |
| Claude Sonnet 5.5 | $2.000 | $10.000 | Provider list price read 2026-12-09 (standard tier, short context); not a live account tariff. |
| Claude Opus 5 | $5.000 | $25.000 | Provider list price read 2026-12-09 (standard tier, short context); not a live account tariff. |
| Claude Opus 5.5 | $4.000 | $20.000 | Provider list price read 2026-12-09 (standard tier, short context); not a live account tariff. |
| Claude Fable 5.1 | $10.000 | $50.000 | Provider list price read 2026-12-09 (standard tier, short context); not a live account tariff. |
| Claude Fable 5 | $10.000 | $50.000 | Provider list price read 2026-12-09 (standard tier, short context); not a live account tariff. |
| Claude Fable 5.2 | $8.000 | $40.000 | Provider list price read 2026-12-09 (standard tier, short context); not a live account tariff. |
| Claude Haiku 4.5 | $1.000 | $5.000 | Provider list price read 2026-12-09 (standard tier, short context); not a live account tariff. |
| Claude Haiku 5.5 | $0.100 | $0.500 | Provider list price read 2026-12-09 (standard tier, short context); not a live account tariff. $0.50/$2.50 above a 100K-token prompt. |
| Muse Spark 1.3 | $1.250 | $4.250 | Provider list price read 2026-12-09 (standard tier, short context); not a live account tariff. |
| Grok 4.7 | $2.000 | $6.000 | Provider list price read 2026-12-09 (standard tier, short context); not a live account tariff. $4/$12 at or above a 200K-token prompt. |
| Grok 4.6 | $2.000 | $6.000 | Provider list price read 2026-12-09 (standard tier, short context); not a live account tariff. $4/$12 at or above a 200K-token prompt. |
| MiMo V2.6 Pro | $0.435 | $0.870 | Provider list price read 2026-12-09 (standard tier, short context); not a live account tariff. |
| Qwen3.8 Max | $2.000 | $6.000 | Provider list price read 2026-12-09 (standard tier, short context); not a live account tariff. International price. |
| GLM 5.3 | $1.400 | $4.400 | Provider list price read 2026-12-09 (standard tier, short context); not a live account tariff. |
| GLM 5.3 Flash | $0.150 | $0.500 | Provider list price read 2026-12-09 (standard tier, short context); not a live account tariff. |
| Step 5 | $1.000 | $2.700 | Provider list price read 2026-12-09 (standard tier, short context); not a live account tariff. |
| Kimi K3 | $3.000 | $15.000 | Provider list price read 2026-12-09 (standard tier, short context); not a live account tariff. |
| Gemini 3.8 Flash | $0.750 | $3.750 | Provider list price read 2026-12-09 (standard tier, short context); not a live account tariff. Through 2026-12-31; from 2027-01-01 the list price is $1.50/$7.50. |
| Gemini 4 Carbon | $4.000 | $20.000 | Provider list price read 2026-12-09 (standard tier, short context); not a live account tariff. Introductory pricing ended 2026-11-30. |
| Gemini 4 Neon | $3.000 | $15.000 | Provider list price read 2026-12-09 (standard tier, short context); not a live account tariff. |
| Gemini 4 Hydrogen | $1.500 | $7.500 | Provider list price read 2026-12-09 (standard tier, short context); not a live account tariff. |
| DeepSeek V4.1 Flash | $0.300 | $1.200 | Provider list price read 2026-12-09 (standard tier, short context); not a live account tariff. Peak rate; off-peak is half. |
| MiniMax M3 | $0.300 | $1.200 | Provider list price read 2026-12-09 (standard tier, short context); not a live account tariff. $0.60/$2.40 above a 512K-token prompt. |
| Qwen4 Max | $1.500 | $4.500 | Provider list price read 2026-12-09 (standard tier, short context); not a live account tariff. International price. |
| GLM 5.4 | $1.400 | $4.400 | Provider list price read 2026-12-09 (standard tier, short context); not a live account tariff. |
| Kimi K3.1 Pro | $2.000 | $10.000 | Provider list price read 2026-12-09 (standard tier, short context); not a live account tariff. |
| MiniMax M4 | $0.800 | $3.100 | Provider list price read 2026-12-09 (standard tier, short context); not a live account tariff. |
| MiniMax M3.1 Flash | $0.150 | $0.600 | Provider list price read 2026-12-09 (standard tier, short context); not a live account tariff. |

## Availability and API identity

| Model family | Canonical API ID | Availability evidence |
| --- | --- | --- |
| GPT-5.6 Luna | `gpt-5.6-luna` | Canonical ID recorded in this dataset; exposure in a specific harness remains unverified. |
| GPT-6 Luna | `gpt-6-luna` | Canonical ID recorded in this dataset; exposure in a specific harness remains unverified. |
| GPT-5.6 Terra | `gpt-5.6-terra` | Canonical ID recorded in this dataset; exposure in a specific harness remains unverified. |
| GPT-6.1 Terra | `gpt-6.1-terra` | Canonical ID recorded in this dataset; exposure in a specific harness remains unverified. |
| GPT-5.6 Sol | `gpt-5.6-sol` | Canonical ID recorded in this dataset; exposure in a specific harness remains unverified. |
| GPT-6 Sol | `gpt-6-sol` | Canonical ID recorded in this dataset; exposure in a specific harness remains unverified. |
| GPT-6.1 Sol | `gpt-6.1-sol` | Canonical ID recorded in this dataset; exposure in a specific harness remains unverified. |
| GPT-6.2 Sol | `gpt-6.2-sol` | Canonical ID recorded in this dataset; exposure in a specific harness remains unverified. |
| GPT-6 Astra | `gpt-6-astra` | Canonical ID recorded in this dataset; exposure in a specific harness remains unverified. |
| GPT-6.2 Astra | `gpt-6.2-astra` | Canonical ID recorded in this dataset; exposure in a specific harness remains unverified. |
| Claude Sonnet 5 | `claude-sonnet-5` | Canonical ID recorded in this dataset; exposure in a specific harness remains unverified. |
| Claude Sonnet 5.5 | `claude-sonnet-5-5` | Canonical ID recorded in this dataset; exposure in a specific harness remains unverified. |
| Claude Opus 5 | `claude-opus-5` | Canonical ID recorded in this dataset; exposure in a specific harness remains unverified. |
| Claude Opus 5.5 | `claude-opus-5-5` | Canonical ID recorded in this dataset; exposure in a specific harness remains unverified. |
| Claude Fable 5.1 | `claude-fable-5-1` | Canonical ID recorded in this dataset; exposure in a specific harness remains unverified. |
| Claude Fable 5 | `claude-fable-5` | Canonical ID recorded in this dataset; exposure in a specific harness remains unverified. |
| Claude Fable 5.2 | `claude-fable-5-2` | Canonical ID recorded in this dataset; exposure in a specific harness remains unverified. |
| Claude Haiku 4.5 | `claude-haiku-4-5` | Canonical ID recorded in this dataset; exposure in a specific harness remains unverified. |
| Claude Haiku 5.5 | `claude-haiku-5-5` | Canonical ID recorded in this dataset; exposure in a specific harness remains unverified. |
| Muse Spark 1.3 | `muse-spark-1.3` | Canonical ID recorded in this dataset; exposure in a specific harness remains unverified. |
| Grok 4.7 | `grok-4.7` | Canonical ID recorded in this dataset; exposure in a specific harness remains unverified. |
| Grok 4.6 | `grok-4.6` | Canonical ID recorded in this dataset; exposure in a specific harness remains unverified. |
| MiMo V2.6 Pro | `mimo-v2.6-pro` | Canonical ID recorded in this dataset; exposure in a specific harness remains unverified. |
| Qwen3.8 Max | `qwen3.8-max` | Canonical ID recorded in this dataset; exposure in a specific harness remains unverified. |
| GLM 5.3 | `glm-5.3` | Canonical ID recorded in this dataset; exposure in a specific harness remains unverified. |
| GLM 5.3 Flash | `glm-5.3-flash` | Canonical ID recorded in this dataset; exposure in a specific harness remains unverified. |
| Step 5 | `step-5` | Canonical ID recorded in this dataset; exposure in a specific harness remains unverified. |
| Kimi K3 | `kimi-k3` | Canonical ID recorded in this dataset; exposure in a specific harness remains unverified. |
| Gemini 3.8 Flash | `gemini-3.8-flash` | Canonical ID recorded in this dataset; exposure in a specific harness remains unverified. |
| Gemini 4 Carbon | `gemini-4-carbon` | Canonical ID recorded in this dataset; exposure in a specific harness remains unverified. |
| Gemini 4 Neon | `gemini-4-neon` | Canonical ID recorded in this dataset; exposure in a specific harness remains unverified. |
| Gemini 4 Hydrogen | `gemini-4-hydrogen` | Canonical ID recorded in this dataset; exposure in a specific harness remains unverified. |
| DeepSeek V4.1 Flash | `deepseek-flash` | Canonical ID recorded in this dataset; exposure in a specific harness remains unverified. |
| MiniMax M3 | `MiniMax-M3` | Canonical ID recorded in this dataset; exposure in a specific harness remains unverified. |
| Qwen4 Max | `qwen4-max` | Canonical ID recorded in this dataset; exposure in a specific harness remains unverified. |
| GLM 5.4 | `glm-5.4` | Canonical ID recorded in this dataset; exposure in a specific harness remains unverified. |
| Kimi K3.1 Pro | `kimi-k3.1-pro` | Canonical ID recorded in this dataset; exposure in a specific harness remains unverified. |
| MiniMax M4 | `MiniMax-M4` | Canonical ID recorded in this dataset; exposure in a specific harness remains unverified. |
| MiniMax M3.1 Flash | `MiniMax-M3.1-Flash` | Canonical ID recorded in this dataset; exposure in a specific harness remains unverified. |

## Source and interpretation limits

- [GPT-5.6 Luna](https://artificialanalysis.ai/models/gpt-5-6-luna) — Provider list price read 2026-12-09 (standard tier, short context); not a live account tariff. $0.40/$1.80 above a 272K-token prompt. Price source: https://developers.openai.com/api/docs/pricing
- [GPT-6 Luna](https://artificialanalysis.ai/models/gpt-6-luna) — Provider list price read 2026-12-09 (standard tier, short context); not a live account tariff. $0.20/$0.75 above a 272K-token prompt. Price source: https://developers.openai.com/api/docs/pricing
- [GPT-5.6 Terra](https://artificialanalysis.ai/models/gpt-5-6-terra) — Provider list price read 2026-12-09 (standard tier, short context); not a live account tariff. $4.00/$18.00 above a 272K-token prompt. Price source: https://developers.openai.com/api/docs/pricing
- [GPT-6.1 Terra](https://artificialanalysis.ai/models/gpt-6-1-terra) — Provider list price read 2026-12-09 (standard tier, short context); not a live account tariff. $2.00/$7.50 above a 272K-token prompt. Price source: https://developers.openai.com/api/docs/pricing
- [GPT-5.6 Sol](https://artificialanalysis.ai/models/gpt-5-6-sol) — Artificial Analysis publishes no v5.0.2 index or cost for this model at any effort (read 2026-12-09), so nothing is measured. `estimated` carries cross-version bridge estimates for the efforts v4.3.2 scored: estimates, not measurements. It keeps its ladder seat as a fallback and is ranked on list price, never on a measured score. Provider list price read 2026-12-09 (standard tier, short context); not a live account tariff. $10.00/$45.00 above a 272K-token prompt. Price source: https://developers.openai.com/api/docs/pricing
- [GPT-6 Sol](https://artificialanalysis.ai/models/gpt-6-sol) — Provider list price read 2026-12-09 (standard tier, short context); not a live account tariff. $4.00/$15.00 above a 272K-token prompt. Price source: https://developers.openai.com/api/docs/pricing
- [GPT-6.1 Sol](https://artificialanalysis.ai/models/gpt-6-1-sol) — Provider list price read 2026-12-09 (standard tier, short context); not a live account tariff. $4.00/$15.00 above a 272K-token prompt. Price source: https://developers.openai.com/api/docs/pricing
- [GPT-6.2 Sol](https://artificialanalysis.ai/models/gpt-6-2-sol) — Provider list price read 2026-12-09 (standard tier, short context); not a live account tariff. $4.00/$15.00 above a 272K-token prompt. Price source: https://developers.openai.com/api/docs/pricing
- [GPT-6 Astra](https://artificialanalysis.ai/models/gpt-6-astra) — Provider list price read 2026-12-09 (standard tier, short context); not a live account tariff. $20.00/$75.00 above a 272K-token prompt. Price source: https://developers.openai.com/api/docs/pricing
- [GPT-6.2 Astra](https://artificialanalysis.ai/models/gpt-6-2-astra) — Provider list price read 2026-12-09 (standard tier, short context); not a live account tariff. $16.00/$60.00 above a 272K-token prompt. Price source: https://developers.openai.com/api/docs/pricing
- [Claude Sonnet 5](https://artificialanalysis.ai/models/claude-sonnet-5) — Artificial Analysis publishes no v5.0.2 index or cost for this model at any effort (read 2026-12-09), so nothing is measured. `estimated` carries cross-version bridge estimates for the efforts v4.3.2 scored: estimates, not measurements. It keeps its ladder seat as a fallback and is ranked on list price, never on a measured score. Provider list price read 2026-12-09 (standard tier, short context); not a live account tariff. Price source: https://platform.claude.com/docs/en/about-claude/pricing
- [Claude Sonnet 5.5](https://artificialanalysis.ai/models/claude-sonnet-5-5) — Artificial Analysis labels every variant of this model 'Default Fallback': the displayed scores include the benchmark default fallback and are not standalone scores. Provider list price read 2026-12-09 (standard tier, short context); not a live account tariff. Price source: https://platform.claude.com/docs/en/about-claude/pricing
- [Claude Opus 5](https://artificialanalysis.ai/models/claude-opus-5) — Provider list price read 2026-12-09 (standard tier, short context); not a live account tariff. Price source: https://platform.claude.com/docs/en/about-claude/pricing
- [Claude Opus 5.5](https://artificialanalysis.ai/models/claude-opus-5-5) — Artificial Analysis labels every variant of this model 'Default Fallback': the displayed scores include the benchmark default fallback and are not standalone scores. Provider list price read 2026-12-09 (standard tier, short context); not a live account tariff. Price source: https://platform.claude.com/docs/en/about-claude/pricing
- [Claude Fable 5.1](https://artificialanalysis.ai/models/claude-fable-5-1) — Artificial Analysis labels every variant of this model 'Default Fallback': the displayed scores include the benchmark default fallback and are not standalone scores. Provider list price read 2026-12-09 (standard tier, short context); not a live account tariff. Price source: https://platform.claude.com/docs/en/about-claude/pricing
- [Claude Fable 5](https://artificialanalysis.ai/models/claude-fable-5) — Artificial Analysis lists one variant of this model (`max`, labelled 'Opus 4.8 Fallback') and publishes no v5.0.2 index or cost for it (read 2026-12-09). Every level is unmeasured; `max` carries a cross-version bridge estimate in `estimated` (an estimate, not a measurement). It keeps its ladder seat as a fallback and is ranked on list price, never on a measured score. Provider list price read 2026-12-09 (standard tier, short context); not a live account tariff. Price source: https://platform.claude.com/docs/en/about-claude/pricing
- [Claude Fable 5.2](https://artificialanalysis.ai/models/claude-fable-5-2) — Artificial Analysis labels every variant of this model 'Default Fallback': the displayed scores include the benchmark default fallback and are not standalone scores. Provider list price read 2026-12-09 (standard tier, short context); not a live account tariff. Price source: https://platform.claude.com/docs/en/about-claude/pricing
- [Claude Haiku 4.5](https://artificialanalysis.ai/models/claude-4-5-haiku) — Provider list price read 2026-12-09 (standard tier, short context); not a live account tariff. Price source: https://platform.claude.com/docs/en/about-claude/pricing
- [Claude Haiku 5.5](https://artificialanalysis.ai/models/claude-haiku-5-5) — Provider list price read 2026-12-09 (standard tier, short context); not a live account tariff. $0.50/$2.50 above a 100K-token prompt. Price source: https://platform.claude.com/docs/en/about-claude/pricing
- [Muse Spark 1.3](https://artificialanalysis.ai/models/muse-spark-1-3) — Provider list price read 2026-12-09 (standard tier, short context); not a live account tariff. Price source: https://dev.meta.ai/docs/pricing-rate-limits
- [Grok 4.7](https://artificialanalysis.ai/models/grok-4-7) — Provider list price read 2026-12-09 (standard tier, short context); not a live account tariff. $4/$12 at or above a 200K-token prompt. API identity source: https://docs.grok.com/developers/models Price source: https://docs.grok.com/developers/models
- [Grok 4.6](https://artificialanalysis.ai/models/grok-4-6) — Provider list price read 2026-12-09 (standard tier, short context); not a live account tariff. $4/$12 at or above a 200K-token prompt. Price source: https://docs.grok.com/developers/models
- [MiMo V2.6 Pro](https://artificialanalysis.ai/models/mimo-v2-6-pro) — Provider list price read 2026-12-09 (standard tier, short context); not a live account tariff. API identity source: https://mimo.mi.com/docs/en-US/price/pay-as-you-go Price source: https://mimo.mi.com/docs/en-US/price/pay-as-you-go
- [Qwen3.8 Max](https://artificialanalysis.ai/models/qwen3-8-max) — Provider list price read 2026-12-09 (standard tier, short context); not a live account tariff. International price. Price source: https://www.alibabacloud.com/help/en/model-studio/model-pricing
- [GLM 5.3](https://artificialanalysis.ai/models/glm-5-3) — Provider list price read 2026-12-09 (standard tier, short context); not a live account tariff. Price source: https://docs.z.ai/guides/overview/pricing
- [GLM 5.3 Flash](https://artificialanalysis.ai/models/glm-5-3-flash) — Provider list price read 2026-12-09 (standard tier, short context); not a live account tariff. Price source: https://docs.z.ai/guides/overview/pricing
- [Step 5](https://artificialanalysis.ai/models/step-5) — Artificial Analysis publishes one variant and does not say which effort it ran; it is filed as `default`. Provider list price read 2026-12-09 (standard tier, short context); not a live account tariff. Price source: https://platform.stepfun.ai/docs/en/guides/pricing/details
- [Kimi K3](https://artificialanalysis.ai/models/kimi-k3) — Provider list price read 2026-12-09 (standard tier, short context); not a live account tariff. Price source: https://platform.kimi.ai/docs/pricing/chat
- [Gemini 3.8 Flash](https://artificialanalysis.ai/models/gemini-3-8-flash) — Provider list price read 2026-12-09 (standard tier, short context); not a live account tariff. Through 2026-12-31; from 2027-01-01 the list price is $1.50/$7.50. Price source: https://aistudio.google.com/docs/pricing
- [Gemini 4 Carbon](https://artificialanalysis.ai/models/gemini-4-carbon) — Provider list price read 2026-12-09 (standard tier, short context); not a live account tariff. Introductory pricing ended 2026-11-30. Price source: https://aistudio.google.com/docs/pricing
- [Gemini 4 Neon](https://artificialanalysis.ai/models/gemini-4-neon) — Provider list price read 2026-12-09 (standard tier, short context); not a live account tariff. Price source: https://aistudio.google.com/docs/pricing
- [Gemini 4 Hydrogen](https://artificialanalysis.ai/models/gemini-4-hydrogen) — Provider list price read 2026-12-09 (standard tier, short context); not a live account tariff. Price source: https://aistudio.google.com/docs/pricing
- [DeepSeek V4.1 Flash](https://artificialanalysis.ai/models/deepseek-v4-1-flash-1017) — Provider list price read 2026-12-09 (standard tier, short context); not a live account tariff. Peak rate; off-peak is half. Price source: https://api-docs.deepseek.com/quick_start/pricing/
- [MiniMax M3](https://artificialanalysis.ai/models/minimax-m3) — Provider list price read 2026-12-09 (standard tier, short context); not a live account tariff. $0.60/$2.40 above a 512K-token prompt. Price source: https://platform.minimax.io/docs/pricing/overview
- [Qwen4 Max](https://artificialanalysis.ai/models/qwen4-max) — Provider list price read 2026-12-09 (standard tier, short context); not a live account tariff. International price. Price source: https://www.alibabacloud.com/help/en/model-studio/model-pricing
- [GLM 5.4](https://artificialanalysis.ai/models/glm-5-4) — Provider list price read 2026-12-09 (standard tier, short context); not a live account tariff. Price source: https://docs.z.ai/guides/overview/pricing
- [Kimi K3.1 Pro](https://artificialanalysis.ai/models/kimi-k3-1-pro) — Provider list price read 2026-12-09 (standard tier, short context); not a live account tariff. Price source: https://platform.kimi.ai/docs/pricing/chat
- [MiniMax M4](https://artificialanalysis.ai/models/minimax-m4) — Provider list price read 2026-12-09 (standard tier, short context); not a live account tariff. Price source: https://platform.minimax.io/docs/pricing/overview
- [MiniMax M3.1 Flash](https://artificialanalysis.ai/models/minimax-m3-1-flash) — Provider list price read 2026-12-09 (standard tier, short context); not a live account tariff. Price source: https://platform.minimax.io/docs/pricing/overview

Missing score or cost values stay `—`; no values are interpolated, and the only derived values are the `~` bridge points above, which are labelled as such. Adjacent deltas are emitted only where both consecutive measured tuples are complete. Equal displayed scores mean no measured gain at displayed precision, not proof that the underlying scores are identical. Pareto claims, if made downstream, must stay within one model and the same benchmark settings.
