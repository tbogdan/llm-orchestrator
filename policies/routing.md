<!-- llm-orchestrator · created by Bogdan-Gabriel Torcescu · https://www.linkedin.com/in/bogdantorcescu/ · keep this credit when copying or deriving -->
# CRITIC — Cost-Aware Model and Thinking Routing

Goal: **the cheapest model that solves the task reliably, with the smallest thinking level that is
sufficient.** Do not automatically map "hard task" to the biggest model, and do not automatically
pair a big model with maximum thinking.

These rules are **provider-neutral**. Every dispatch is classified into a *tier* and a *thinking
level*; the provider you are running on resolves that pair to a concrete model via the tables below.
The same task must land on the same tier regardless of provider.

**A harness is not a provider.** Codex, Claude Code, OpenCode and Kilo may expose different model
sets on different installations. A public catalog entry, a benchmark row, or credentials in a config
file does not prove the current agent can dispatch that model. Do not launch another harness,
install providers or spend inference credits merely to discover availability.

## Machine-readable form

This policy is executable. Everything below — tiers, thinking levels, the tier × thinking resolution
table, default routing, the flow matrix, risk floors, agent defaults, the escalation ladders, fan-out
minimums, caps, the target distribution and the quota degradation ladder — is encoded in
`registries/routing-matrix.json` (schema: `schemas/routing-matrix.schema.json`). The model shortlist
with prices, thinking controls, context windows and measured cost per task lives in
`models/top-models.json` (schema: `schemas/top-models.schema.json`), whose `measured` values are
copied verbatim from `models/model-thinking-data.json`.

`lib/router.mjs` applies them (`classify`, `rankModels`, `cheapestThinkingFor`, `estimateFlow`,
`explain`) and `bin/route.mjs` exposes them:

```bash
node bin/route.mjs --task BUG_FIX --phase fix --area refund --risk critical --harness codex
node bin/route.mjs --task FEATURE --flow --complexity COMPLEX --provider openai --json
node bin/route.mjs --task FEATURE --phase implementation --include-candidates --cheapest-thinking
node bin/route.mjs --task FEATURE --phase implementation --harness kilo --inventory inventory.json
node bin/route.mjs --list        # task types, phases, roles, risk-floor areas, providers, every registry model
```

`--provider` accepts any provider the registry carries a model for (`route.mjs --list` prints them);
the list is read from `models/top-models.json`, not hard-coded.

**Complexity is read from the request when no `--complexity` is given.** `dispatch` and `strategy decide`
count what the request file holds (`lib/complexity.mjs`): its size, the distinct interfaces it declares, its
code blocks and the lines that state an exception or an edge case. Two or more of them over their threshold,
one of them an interface or a code block, make the task COMPLEX; a short request with next to none is SIMPLE;
anything else is MODERATE. CRITICAL is never inferred and an explicit `--complexity` always wins. The
thresholds and their rationale are `registries/learning.json#complexity_inference`, and the brief prints
`complexity COMPLEX (inferred: <signals>)`. COMPLEX raises an implementation shard to S T3 and sends a
decision phase (plan, hypothesis, analysis) to the advisor when the frontier budget allows.

`classify` resolves in this order: default routing → agent default → task-flow phase → complexity →
risk floor (upward only) → context rules → caps. Risk raises the **review** floor, never the
implementation tier — "route by risk, not by LOC" is mechanised, not merely advised. `rankModels`
excludes configurations that violate a cap (Terra/Sol above `high`, Fable 5.1 without an explicit
flag) rather than clamping them silently, and intersects with a runtime inventory when one is passed.
It also enforces admission: a model marked `admission: "candidate"` is returned with an
`excluded_reason` instead of a seat unless the caller opts in — see "Candidate alternatives and
admission". `cheapestThinkingFor(pair, { maxScoreLoss })` is the thinking-cost optimisation: for the
tier a pair resolves to, it returns the lowest-cost (model, effort) whose measured score is within
`maxScoreLoss` (default 2) of the incumbent config the resolution row names.

One deliberate registry decision: `agent_defaults` is taken from the Agent-defaults table below
wherever `registries/agent-roles.json` disagreed — the prose wins, and the registry matches it. The
`concurrency` risk-floor row (X T3 implementation / X T4 review) is derived from the
"security/payments/concurrency/migrations → X T4" default-routing line and is now tabulated
explicitly in "Risk floors" below, so registry and prose carry the same 21 areas under the same keys.

## Discovery before dispatch

1. Inspect the active session's model picker, collaboration tool schema or supported read-only
   model-list endpoint. Record `harness`, version, timestamp, source, exact IDs, provider and
   supported effort values.
2. Distinguish **exposed** (the current runtime advertises dispatch), **configured** (listed but
   dispatch not established) and **verified** (a successful prior dispatch in this same context).
   Unknown access or effort stays unknown. Never emit credentials, config dumps or auth headers.
3. Intersect that inventory with the tables below. An unrecognized model is available-but-unrated:
   it gets neither an invented score nor automatic promotion to critical reviewer.
4. Refresh at session start, on account/provider/workspace change, on a model-not-found or
   effort-rejection error, and on a quota change. A saved inventory is evidence, never a permanent
   allowlist.
5. **Record `model_requested` and `model_effective`** (and `effort_requested` / `effort_effective`).
   A runtime substitution that violates a floor invalidates that phase. Do not silently fall back.

On OpenCode and Kilo, resolve the actual `provider/model` identifier and variant from the runtime;
the incumbents below are role mappings, not guarantees of availability.

### Claude Code model aliases

The Agent tool takes `haiku`, `sonnet`, `opus` or `fable`, not a model id. `llm-orchestrator models
discover --harness claude --probe` learns what each runs (four short model calls, a few cents; only
run when the user asks) and caches it per Claude Code version and provider environment; an `ANTHROPIC_DEFAULT_<ALIAS>_MODEL` override
wins. `dispatch` names the model that runs. A routed model no alias runs is reported, never a reason
to move to a bigger tier.

### What `models discover` can read

`llm-orchestrator models discover --harness <h>` has three read-only sources. None of them calls a
model (only the Claude `--probe` above does).

| Source | Reads | Status it can give |
| --- | --- | --- |
| `--input <snapshot.json>` | an active-session snapshot you supply | whatever the snapshot states: `exposed`, `configured` or `verified` |
| `--native` | the harness CLI's own listing (OpenCode only) | none — a bare public catalog proves nothing |
| `--config` | the model and provider ids named in the harness configuration | `configured` only |

`--config` reads, per harness: Claude Code `~/.claude/settings.json` (`model`, `availableModels` and
the model-id environment keys, by name); Codex `~/.codex/config.toml` (`model`, `model_provider`, top
level and `[profiles.*]`) and `~/.codex/models_cache.json` (each model's id and the efforts it lists);
OpenCode `~/.config/opencode/opencode.json[c]` and Kilo `~/.config/kilo/kilo.json[c]` / `~/.kilo`
(default models, per-agent model pins, each provider's model list). `--home <dir>` reads under
another directory instead of the user home. Every id it finds is `configured` with its source file
recorded, and the inventory status is `unknown`: **a configuration entry does not prove dispatch
works.** It never opens an auth file and never reads a credential, header or environment value other
than the model ids named above. The router seats only `exposed` or `verified` models, so a
config-discovered inventory is a list of what to confirm in the session, not something to route on.

### Matching an inventory id to a registry model

Harnesses and gateways spell the same model many ways. `lib/router.mjs` (`normalizeModelId`,
`resolveInventoryModel`) reduces an id by rule, never by resemblance:

1. a `[1m]` context-window marker is dropped;
2. `gateway/vendor/model` keeps the last path segment (`openrouter/anthropic/claude-opus-5-5`);
3. a `:free`, `-free` or `-contributor-free` suffix is dropped and recorded as a free variant;
4. a Vertex `@YYYYMMDD`, a Bedrock `-v1:N` and a dated `-YYYYMMDD` suffix are dropped — the date
   only when it is a calendar date (2020–2039, month 01–12, day 01–31), never any eight digits;
5. Bedrock `region.vendor.` prefixes are dropped (`us.anthropic.claude-sonnet-5-v1:0`);
6. dots and dashes are the same character (`muse-spark-1.3` ≡ `muse-spark-1-3`).

The result must equal the normalised `key`, a per-harness `api_ids` value, the `canonical_api_id` or
an explicit `aliases` entry of **exactly one** registry model, and any vendor segment that names a
registry provider must be that model's provider. Anything else — `opus`, `gpt-6-sol-mini`,
`claude-sonnet-5-v2:0`, `openai/claude-sonnet-5`, an alias two models share — stays unmatched. A
wrong match would send real work to the wrong model, so unmatched is the safe failure.

- A matched row carries the **inventory's own id** as `api_id` and as `model_effective`: that is the
  string the harness can dispatch. The registry id stays available as `registry_api_id`.
- When several inventory ids name one model, an exposed or verified id beats a configured one, the
  provider's own id beats a gateway variant and that beats a free variant, then the stronger
  availability wins. A free variant that is the only id is used and labelled — its quota and
  retention terms may differ from the paid model's.
- An id whose vendor segments do not name the model's own provider (`ollama/kimi-k3`,
  `us.claude-opus-5`) is a **gateway variant** (`variant: "gateway"`): what answers there is not
  known to be the model the registry measured. `openrouter/anthropic/claude-opus-5-5` names the
  provider and is not one.
- A free or gateway variant is routable on noncritical lanes only. It is never eligible for a
  T4/T5 pair, an independent-review seat or a review row (`excluded_reason: "free variant: not
  admitted for critical review"` / `"gateway variant: …"`).
- An inventory id that matches nothing is returned in the ranking as `admission: "unrated"` with
  `excluded_reason: "unrated: not in the model registry"`, in its own block in `explain()`. It is
  never seated, on any pair. A registry model that holds no tier (Grok 4.7, the Gemini 4 models) is
  reported the same way when an inventory exposes it.
- Effort is resolved per model from its own registry `thinking.levels` on the scale `none < low <
  medium < high < xhigh < max < ultra`. Only a model on the Codex ladder inherits the Codex ceiling
  (T4 = `high` plus a second reviewer). When the inventory lists efforts for a model, that list is
  evidence and a missing effort excludes the model; when it lists none, the effort is
  unknown-but-allowed and the selection reason says so. `none` is the T0 end of `W T0–T1`: the seat
  defaults to `low`, and runs at `none` when the inventory lists `none` and not `low` for a model
  whose registry efforts include it (GPT-6 Luna). A model's own `thinking.tier_effort` names the
  effort where its resolution row differs from the generic mapping (Luna `xhigh` at W T3, Astra
  `xhigh` at F T4, GPT-6 Sol one notch down on S).

### The inventory ladder

The matrix hard-codes two ladders, Claude and Codex. Any other harness or provider — OpenCode, Kilo,
`--provider google` — takes its seats from the **inventory ladder**
(`registries/routing-matrix.json` → `inventory_ladder`, `inventoryLadder()` in `lib/router.mjs`):
for the pair's tier, the inventory-exposed registry models eligible there (an incumbent's tier seat
or a candidate's `tier_bands` placement), cheapest measured `$/task` first, then token price index,
under every admission rule and cap above. The first admitted model holds the seat, and
`model_requested` is that seat — never a default to the Claude row.

- Nothing eligible ⇒ `blocked: "no eligible model"`. Never a quieter tier, never a borrowed ladder.
- No hard-coded ladder **and no inventory** ⇒ blocked as well: a registry entry is not evidence that
  this runtime can dispatch anything. `route --flow` says so per phase — `blocked: "no ladder for
  this harness: pass --inventory (see models discover)"` — and exits 2; `--provider openai` or
  `--provider anthropic` selects a ladder explicitly.
- Candidates, free variants and gateway variants still never take a T4/T5 pair, an
  independent-review seat or a risk-floor review row.
- A flow phase gated by `risk_floor_review`, `independent_review` or `independent_challenge` is a
  review seat, in `estimateFlow` and in `buildShardRouting` alike.
- A pair whose resolution row is empty for a ladder (W T3 on Claude) seats no model of that ladder:
  the row says escalate to S, and the router follows the row.

## Tiers and provider models

| Tier | Role | Claude incumbent | Codex incumbent |
| --- | --- | --- | --- |
| **W** worker | local, mechanical, repetitive, well-defined: code search, classification, extraction, small edits, boilerplate, simple tests, consistency checks, scoped transforms | Haiku 5.5 (`claude-haiku-5-5`), falling back to Haiku 4.5 (`claude-haiku-4-5`) | `gpt-6-luna`, falling back to `gpt-5.6-luna` |
| **S** standard | default software-engineering model: normal implementation, frontend/backend, moderate debugging, tests, reasonable multi-file refactors, codebase analysis, tool use | Sonnet 5.5 (`claude-sonnet-5-5`), falling back to Sonnet 5 (`claude-sonnet-5`) | `gpt-6-sol` one notch down, falling back to `gpt-6.1-terra`, then `gpt-5.6-terra` |
| **X** senior | hard debugging, architecture, concurrency, migrations, security, auth, payments, billing, backwards compatibility, critical code review, many invariants | Opus 5.5 (`claude-opus-5-5`), falling back to Opus 5 (`claude-opus-5`) | `gpt-6.2-sol`, falling back to `gpt-6-sol`, then `gpt-5.6-sol` |
| **F** frontier | exceptional escalation: very ambiguous, long-horizon, cross-system, major architecture, very large codebase, planning under heavy constraints, or when X fails to produce a solid solution | Fable 5.2 (`claude-fable-5-2`) — default F, falling back to Fable 5 (`claude-fable-5`). Fable 5.1 (`claude-fable-5-1`) is a hard-capped exception: **≤2% of all dispatches**, explicit request or documented F-T4 failure on the default F only | GPT-6.2 Astra (`gpt-6.2-astra`), falling back to GPT-6 Astra (`gpt-6-astra`) — a real single-agent frontier tier, no decomposition workaround needed |

Escalation order within a provider: **W → S → X → F**.

List prices, USD in/out per MTok. Each registry model records the date its price was read
(`price_as_of`) and the page it was read from (`price_source`); rows marked † were read on
2026-12-01, the rest in September 2026.

| Tier | Claude model | Claude $ in/out | Codex model | Codex $ in/out |
| --- | --- | --- | --- | --- |
| W | Haiku 5.5 † (1M ctx); fallback Haiku 4.5 (200K ctx, 64K out) $1 / $5 | $0.10 / $0.50 up to a 100K-token prompt, $0.50 / $2.50 above it | `gpt-6-luna` (1.05M ctx); fallback `gpt-5.6-luna` $0.20 / $1.20 | $0.10 / $0.50 |
| S | Sonnet 5.5 † (1M ctx); fallback Sonnet 5 $2 / $10 | $2 / $10 | `gpt-6-sol` one effort notch down (T1/T2 `low`, T3 `medium`); fallbacks `gpt-6.1-terra` † $1 / $5, `gpt-5.6-terra` $2 / $12 | $2 / $10 |
| X | Opus 5.5 (1M ctx); fallback Opus 5 $5 / $25 | $4 / $20 | `gpt-6.2-sol` † (1.05M ctx); fallbacks `gpt-6-sol` $2 / $10, `gpt-5.6-sol` $4 / $20 | $2 / $10 |
| F | Fable 5.2 † (1M ctx); fallback Fable 5 $10 / $50 | $8 / $40 | `gpt-6.2-astra` † (1.05M ctx); fallback `gpt-6-astra` $10 / $50 — **the cheapest *measured* F per completed task of any model here** | $8 / $40 |
| F+ (≤2%) | Fable 5.1 (1M ctx) | $10 / $50 list — **effective cost significantly higher** (always-on thinking, longer turns, more output tokens per task) | — (Astra covers F) | — |

**The benchmark is one major version behind, and the new seats are not measured.** `measured`
values and `tier_bands` are pinned to Artificial Analysis v4.3.2; Artificial Analysis now publishes
v5.0.2. Three v5.0.2 `max` points were read and deliberately not imported — three points cannot
re-pull the curves, and mixing versions in one dataset would corrupt the frontier. So every model
added after the snapshot (Haiku 5.5, Sonnet 5.5, Fable 5.2, GPT-6.1 Terra, GPT-6.1 Sol, GPT-6.2 Sol,
GPT-6.2 Astra, the Gemini 4 models) carries **no score and no `$/task`**. It is placed by list price
and provider succession, never by score, and a dispatch on it records `est_usd_per_task: null` — so a
flow that runs on the new seats has a partial cost estimate until the dataset is re-pulled.

Succession rule (`supersedes`, one successor per seat-holder): a new model takes its family's seat
only when its input and output list prices are published and at or below the model it succeeds, at
the base rate and at the highest long-context band either publishes. A cache-read price is compared
when both publish one, and blocks succession when the successor's is higher; when one side has none
it is not compared, and the ranking says so. The older model stays routable as the fallback.

**List price is not evidence of quality.** A successor the benchmark has not scored takes the
**non-critical** seat only. On a T4/T5 pair, an independent-review seat or a review row the measured
predecessor keeps the seat and the successor is listed as the alternative, with the reason
`unmeasured: not seated for critical review`; every measured model ranks ahead of every unmeasured
one there. It is seated on such a seat only when the inventory exposes nothing measured, and the
row says so. Decided case by case:

| New model | Succeeds | List price | Decision |
| --- | --- | --- | --- |
| Haiku 5.5 | Haiku 4.5 (Claude W) | $0.10/$0.50, or $0.50/$2.50 above 100K, vs $1/$5 | non-critical seat — at or below at every prompt size; cache read not compared. Unmeasured: a review seat keeps Haiku 4.5 |
| Sonnet 5.5 | Sonnet 5 (Claude S) | $2/$10, cache read $0.10 vs $2/$10, $0.20 | non-critical seat. Unmeasured: a review or independent-review S seat keeps Sonnet 5 |
| Fable 5.2 | Fable 5 (Claude F) | $8/$40, cache read $0.20 vs $10/$50, $1.00 | non-critical F T3 seat only. Unmeasured: F T4, F T5 and any review or independent-review F seat keep Fable 5 |
| GPT-6.2 Sol | GPT-6 Sol (Codex X) | $2/$10 vs $2/$10 | non-critical X T2/X T3 seat only — X T4, its independent second reviewer and every review X seat keep GPT-6 Sol (unmeasured successor). The Codex S seat stays GPT-6 Sol one notch down, a measured score match an unmeasured model cannot inherit; cache read not compared |
| GPT-6.2 Astra | GPT-6 Astra (Codex F) | $8/$40 vs $10/$50 | non-critical F T3 seat only. Unmeasured: F T4, F T5 and any review or independent-review F seat keep GPT-6 Astra; cache read not compared |
| GPT-6.1 Terra | GPT-5.6 Terra (Codex S fallback) | $1/$5 vs $2/$12 | takes Terra's place as the S fallback, not the S seat; cache read not compared |
| GPT-6.1 Sol | — | $2/$10 | no seat change: priced like GPT-6 Sol but not a current flagship, so it is a rated, routable registry entry that supersedes nothing |

Claude notes: Fable 5.1 shares Fable 5's list price but costs significantly more per completed task
— judge it on cost per task, not per token. **When F is needed, use the default F (Fable 5.2, or
Fable 5 where 5.2 is not exposed or the seat is a critical one); Fable 5.1 is capped at ≤2% of dispatches.** Fable 5.1 cache reads
bill at $0.25/MTok; Fable 5 uses the standard 10%-of-input cache-read rate; Fable 5.2 cache reads
bill at $0.20/MTok and Sonnet 5.5 at $0.10/MTok. Anthropic cache writes bill at 1.25x input for the
5-minute cache and 2x for the 1-hour cache. Haiku 5.5 takes `effort` (five levels, API default
`medium`), unlike Haiku 4.5's budget-only control; Sonnet 5.5 and Fable 5.2 default to `high`.
Opus 5.5 is at or below Opus 5 on every per-token price (input $4 vs $5,
output $20 vs $25, cache read $0.20 vs $0.50, cache write $5 vs $6.25), and is measured at every
effort; the router ranks it ahead of Opus 5 by `supersedes` price
succession — never by an estimated $/task — and keeps Opus 5 as the fallback when 5.5 is not exposed
or refuses. Opus 5.5's API default effort is `medium`, one below Opus 5, so X always sets effort
explicitly. Fast mode (`speed: "fast"`) reprices Opus 5.5 to $8 / $40 and Opus 5 to $10 / $50 —
never a replacement for an F dispatch, off by default.
Legacy fallbacks: Opus 4.8 / 4.7 / 4.6 $5 / $25, Sonnet 4.6 $3 / $15 (more expensive than Sonnet 5 —
never pick it for cost).

Codex notes: the current flagships are GPT-6.2 Astra, GPT-6.2 Sol, GPT-6.1 Terra and GPT-6 Luna, all
with a 1,050,000-token window and 128K max output; their cache-read price and long-context repricing
were not read, so both stay null in the registry — assume the >272K repricing below may apply. The
OpenAI models page also lists effort `none` for `gpt-6-luna` and `gpt-6.1-terra`; no thinking level
maps to it, so it is never routed by default.
All three gpt-5.6 models have a 1,050,000-token window and 128K max output.
**Long-context surcharge: a request whose input exceeds 272K tokens bills the *entire request* at 2x
input and 1.5x output** — Luna $0.40/$1.80, Terra $4/$18, Sol $8/$30. Cached reads are 10% of input;
cache *writes* bill at 1.25x uncached input. Legacy `gpt-5.5` ($5/$30) and `gpt-5.4` ($2.50/$15) are
capped at 272K — more expensive *and* smaller-context than the tier that replaces them, so they are
fallback-only.

Astra: `low`/`medium`/`high`/`xhigh`/`max` on the public API. (`none` exists in prerelease
evaluations only and is **not** publicly callable — never dispatch it.)

## Cost per task ≠ price per token

Cost-per-completed-task figures come from a public benchmark suite with its own weighting — not from
a consuming project's workload. They do not track list price, because thinking-token volume varies
enormously between models at the same effort:

| Config | Score | $/task | Read |
| --- | --- | --- | --- |
| Haiku 4.5 thinking on | 22 | $0.20 | W floor |
| Luna `xhigh` / `max` | 42 / 43 | $0.06 / $0.10 | cheapest measured anything |
| Terra `high` / `max` | 41 / 47 | $0.30 / $0.81 | |
| Sol `low` / `medium` / `high` / `max` | 41 / 46 / 48 / 51 | $0.23 / $0.37 / $0.61 / $1.25 | X tier, cheap |
| **Astra `high`** | **53** | **$1.41** | **best score-per-dollar at the top** |
| Astra `medium` / `xhigh` / `max` | 52 / 54 / 55 | $1.16 / $1.85 / $2.57 | |
| Opus 5 `medium` / `high` / `xhigh` / `max` | 50 / 52 / 53 / 54 | $1.36 / $2.44 / $3.36 / $4.21 | |
| Sonnet 5 `max` | 45 | $3.31 | only measured Sonnet point |
| Fable 5 `max` | 53 | $5.62 | |
| Fable 5.1 `max` | 57 | $6.12 | highest score measured, highest cost |

**Which numbers bind.** The two tables in this section are an earlier reading and they do **not**
match the machine-readable dataset: `models/model-thinking-data.json` (Artificial Analysis v4.3.2,
observed 2026-09-23) records Luna `xhigh` at 35 @ $0.09 rather than 42 @ $0.06, Astra `high` at 51 @
$1.73 rather than 53 @ $1.41, Opus 5 `medium` at 45 @ $2.19 rather than 50 @ $1.36, and Fable 5.1
`max` at 53 @ $7.63 rather than 57 @ $6.12. **Where prose and dataset disagree, the dataset wins** —
it is what the router reads and what `bin/model-thinking-report.mjs` renders. Two of the frontier
rows below also fall off the frontier under that data: **Sol `xhigh`** is dominated by Astra `low`
(46 @ $0.82 vs 44 @ $1.18) and **Fable 5.1 `max`** is dominated by Astra `max` (same 53 at less than
half the cost). Everything else in this section — the shape of the argument, the dominated list, the
Terra verdict, "never run Sonnet at `max`" — survives both readings unchanged.

### The efficient frontier — pick by $/task, not by tier label

A config is on the **efficient frontier** if no cheaper config scores at least as high. Everything
else is *dominated* — strictly worse on both axes, never the right default.

| Frontier config | Score | $/task |
| --- | --- | --- |
| Luna `xhigh` | 42 | $0.06 |
| Luna `max` | 43 | $0.10 |
| Sol `medium` | 46 | $0.37 |
| Sol `high` | 48 | $0.61 |
| Astra `low` | 49 | $0.63 |
| Sol `xhigh` | 50 | $0.89 |
| Astra `medium` | 52 | $1.16 |
| Astra `high` | 53 | $1.41 |
| Astra `xhigh` | 54 | $1.85 |
| Astra `max` | 55 | $2.57 |
| Fable 5.1 `max` | 57 | $6.12 |

Dominated, with what beats them: Haiku 4.5 (22 @ $0.20 — Luna `xhigh` is 3.3x cheaper *and* 20
points higher), Sol `low`, Terra `high` (5x), Terra `xhigh`, Terra `max`, Sol `max`, Opus 5
`low`/`medium`/`high` (2.1x)/`xhigh` (2.4x)/`max` (2.3x), **Sonnet 5 `max`** (45 @ $3.31 — Sol
`medium` is 8.9x cheaper for a higher score), **Fable 5 `max`** (53 @ $5.62 — Astra `high` is 4x
cheaper for the same score).

Read that as the default *preference* when a task is provider-flexible, and weigh it against limits
the price data cannot see:

- **The benchmark suite is not your workload.** Ratios transfer better than absolute dollars.
- **Sonnet 5 is measured only at `max`**, its worst-value point. Its lower efforts are unrated, not
  proven bad. The safe conclusion is narrower: never run Sonnet at `max`.
- **Score is not reliability.** On the strict end-to-end "fully resolved" cut the ranking reorders.
- **Risk floors, retention and independence still bind** and are not priced here. A cheaper frontier
  config never overrides a risk-floor row.
- **Quota reality**: subscription windows are not per-token billing. See "Quota windows".

**Terra is the squeezed tier.** Every measured Terra config is dominated. Two conclusions of
different strength: **firm — never run Terra above `high`** (Sol `medium` is cheaper and
higher-scoring than Terra `xhigh`; Sol `high` beats Terra `max`; escalate the model, never the dial);
**provisional — Terra `high` as the standard review config is worth re-examining**, but score is not
capacity and Terra `medium` (the actual S T2 default) has no measured point, so the S tier is not
indicted as a whole. Test it on real tasks; do not move reviews onto a small model today.

Benchmark hygiene: fallback-assisted runs are labelled as such and must not be read as clean
measurements. Where a headline number depends on fallback credit, treat that model's figure as
unmeasured rather than good.

Relative **list** cost within each provider (vs its own W tier): Claude 1x / 2x / 5x / 10x; Codex
1x / 10x / 20x / 50x — the Codex W→S jump is much steeper, so keeping mechanical work on the W model
matters even more there. Per *task*, the real spread is far narrower at the top and far wider at the
bottom. Both readings matter: list price governs a long-context single call, $/task governs a flow.

## Context as a routing axis

Context windows and repricing bands are not uniform, and the router reads both from the seated
model's own registry entry (`context_window`, `long_context_surcharge.threshold_input_tokens`),
never from a constant: the Claude models carry 1M context (128K max output), and the W seat, Haiku
5.5, reprices 5x above a 100K-token prompt; its fallback Haiku 4.5 is capped at 200K. On Codex all
models take ~1.05M, but input beyond 272K bills at the premium rate.

- **Context can force escalation independent of difficulty.** A mechanical task over a >150K-token
  working set is not a W dispatch — W work is sharded, and on a 200K worker it would truncate or
  thrash. Route it S T0–T1, or shard the input so each W dispatch stays well under the cap. The
  selection reason names the seated W model and its real window.
- **The worker's own repricing threshold raises the cost bump.** A W dispatch on Haiku 5.5 over a
  100K-token prompt is flagged `long_context_cost_bump`: it stays on W, at five times the price.
- **Don't pay for context you don't ship.** A small, well-scoped task does not justify a 1M model
  "just in case". Give subagents trimmed inputs.
- **>150K conversations**: prefer chunking/sharding for W work; for long-horizon single-agent runs,
  server-side compaction on the 1M models is a factor before escalating to F purely for size.
- **Where every model is large-context, the window floor does not apply** — the constraint is
  pricing, not capability.
- **The >272K pricing cliff**: input past 272K reprices the **whole request** — one token over the
  line raises the cost of everything before it. Shard below 272K whenever the task allows; at that
  size, recheck the provider choice, and treat any >272K dispatch as a tier bump in the cost ledger.
  Where a model's long-context repricing is not documented, assume it may apply — off the Claude
  ladder the router flags it at 272K — and prefer the known-flat-priced option.

Thinking tokens bill as **output** — high thinking is real cost. **F is NOT the default for every
hard task**: on pure hard coding, X is within noise of frontier at a fraction of the price. F earns
its premium only when several of these stack: long horizon + ambiguity + many subsystems + huge
context + planning under incomplete information + architectural judgment. For hard coding alone, try
X before F.

Only name models callable by the current tooling. Never use date-suffixed IDs.

## Thinking levels (separate axis from model)

| Level | Use | Claude `effort` | Codex `reasoning_effort` |
| --- | --- | --- | --- |
| T0 | mechanical: copy, grep, formatting, trivial edit | none/disabled | `low` |
| T1 | local, well-defined task | `low` | `low` |
| T2 | standard implementation, moderate reasoning | `medium` | `medium` |
| T3 | multi-file reasoning, review, debugging, serious planning | `high` | `high` |
| T4 | very hard debugging, security, money, concurrency, migrations, architecture, critical compatibility | `xhigh` | `high` + independent second reviewer on gpt-5.6; `xhigh` on Astra |
| T5 | frontier-only; can over-think simple tasks — diminishing returns | `max` | Astra `max` only; not available on gpt-5.6 |

Claude: S/X/F models take effort levels directly; X defaults to `high`. Start F at `high`, not
xhigh/max. Fable 5.1 API rules (rare): thinking is always on (omit `thinking` or send `adaptive`;
`disabled` and `budget_tokens` return 400); forced `tool_choice` `any`/`tool` returns 400 — use
`auto` + instruction, `strict: true`, or structured outputs; no assistant prefill; thinking blocks
are bound to the model and the transcript must stay append-only; per-message `effort` via a
mid-conversation `system` message avoids cache resets. **The W model has no effort parameter** —
only `thinking: enabled + budget_tokens`. Map T0/T1 = thinking off, T2 = small budget, T3 = moderate
budget; if it would need T4+, escalate to S instead of inflating the budget. A small model that
thinks a lot does not become a frontier model — thinking and model size are not substitutes.

Codex: `high` is the **ceiling for Terra and Sol** — never dispatch `xhigh` or `max` there; escalate
the model instead. (Sol `xhigh` at $0.89/task is on the frontier and is a legitimate exception when
Astra `medium` is unavailable; Sol `max` is dominated and never correct.)

**Luna is the exception.** Luna `xhigh` scores 42 @ $0.06/task and `max` 43 @ $0.10 — both
higher-scoring and 3–5x cheaper than Terra `high`. **Run W-tier work at Luna `xhigh` by default,
`max` when it stalls.** Thinking is cheap on a small model; that is exactly where high effort pays.
Escalate to S when the task needs **capacity** — judgment, cross-file scope, ambiguity, context
beyond what a small model holds — not merely more reasoning depth. **Astra is exempt from the Codex
ceiling** because it is the F tier and F needs a T4/T5 expression: `high` (default F), `xhigh`
(F T4), `max` (F T5, essentially never). Astra `low`/`medium` are priced like a strong X tier but
are not a substitute for Sol on X work.

### Thinking strategy per model (non-incumbent)

Defaults below are starting policies, not proven optima for any consuming project. They apply only
when the model and its control are exposed by the active runtime. None of them replaces a critical
reviewer on benchmark score alone. Unknown data retention or endpoint eligibility blocks sending
sensitive material there.

| Model | Tier (band) | Economical start | Raise thinking / switch condition |
| --- | --- | --- | --- |
| Grok 4.7 | — (unrated) | `high` is the cheapest measured configuration | Evaluate low/medium locally; `xhigh` gives the same displayed score at greater cost. 500K context, cached input $0.50/MTok. Price long prompts separately |
| Grok 4.6 | S (44) | `medium` — the cheapest measured effort that reaches the S band | `low` (35) falls below the band; `xhigh` shows no gain over `high`; prefer 4.7 when justified by evidence, not by version number. 500K context, cached input $0.50/MTok |
| Muse Spark 1.3 (Meta) — **deprecated**, successor Muse Wonder | X (48) | `xhigh` is the lower-cost of the two measured points | `max` buys ~3 displayed points for ~17% more; use only when those capabilities matter. Prefer another X-band candidate for new work: Muse Wonder is not in the registry because its data is unverified |
| Gemini 3.8 Flash | S (41) | `medium` when the task fits | `high` buys 1 displayed point for ~33% more. Multimodal/latency needs may justify it. `low` has a score but no published cost. $0.75/$3.75 until 2027-01-01, then $1.50/$7.50 |
| Gemini 4 Carbon ($4/$20 from 2026-12-01), Gemini 4 Neon ($3/$15), Gemini 4 Hydrogen ($1.50/$7.50) | — (unrated) | none: no measurement, no verified thinking control | Priced registry entries only. They hold no tier and are never seated; measure locally before proposing a band placement |
| MiMo V2.6 Pro (X, 46), GLM 5.3 Flash (S, 42), Qwen3.8 Max (X, 45), MiniMax M3 (W, 29), Step 5 (unpromoted) | from the single `default` point | verified provider default; no multi-effort curve established | Do not send invented effort enums. Measure supported variants locally first |
| GLM 5.3 (X, 45), Kimi K3 (S, 44), DeepSeek V4.1 Flash (S, 39) | from the single `max` point | only `max` has a complete measured score/cost pair | GLM 5.3 only `max` measured — that is not evidence to default to `max`. Confirm controls; evaluate lower settings on noncritical checkable work first |

An effort label from a benchmark table is not automatically a valid API parameter, and a per-agent
effort field in an IDE is not the same capability as the API's thinking budget controls. Where a
model publishes a sparser curve than the thinking level asks for, the router substitutes that model's
cheapest published setting at or above the request and labels the substitution — it never invents an
enum, and it never silently drops to a shallower one.

### Candidate alternatives and admission

The measured alternatives above are **in the matrix**, not in a footnote: `models/top-models.json`
carries 33 entries — 19 seated on a provider ladder (the seat-holders, the models they succeeded,
which stay routable as fallbacks, and GPT-6.1 Sol), ten measured candidates (`admission:
"candidate"`) and four available-but-unrated models that hold no tier (Grok 4.7 and the three
Gemini 4 models). A candidate's `tier` is not a ladder seat; it is a placement from `tier_bands`,
read off the best measured Artificial Analysis v4.3.2 score — the bands stay on that version until
the whole dataset is re-pulled:

| Band | Score | Candidates placed there |
| --- | --- | --- |
| W | ≤ 37 | MiniMax M3 (29) |
| S | 38–44 | DeepSeek V4.1 Flash (39), Gemini 3.8 Flash (41), GLM 5.3 Flash (42), Kimi K3 (44), Grok 4.6 (44) |
| X | 45–50 | Qwen3.8 Max (45), GLM 5.3 (45), MiMo V2.6 Pro (46), Muse Spark 1.3 (48) |
| F | ≥ 51 | none measured |

The bands are calibrated on the incumbents' measured range (Luna tops W at 37; Terra 38–42; the X
seats sit 45–50; Astra and Fable 5.1 cover 51 up). They place candidates only. **An incumbent's tier
is its seat on its own provider ladder and is never re-derived from a score** — which is why Opus 5
`max` (51) and Fable 5 `max` (50) sit outside their own band without moving tier.

Admission rules, enforced in `lib/router.mjs`, not merely advised:

1. A candidate is ranked **only** when the caller passes `--include-candidates` (`includeCandidates:
   true`), **or** when a runtime inventory marks that model `exposed` or `verified`. An exposed
   candidate is admitted for **noncritical lanes only**.
2. A candidate is **never** eligible for an independent-review seat, a **T4/T5** pair, or a
   risk-floor **review** row. It is returned with `excluded_reason: "candidate: not admitted for
   critical review"` — visible, so nobody concludes it was merely too expensive. The CLI tightens
   this one notch further: when a dispatch carries an independent-review requirement at all (money,
   auth, migrations, concurrency), the **implementation** seat closes to candidates too — an
   unvetted model does not write the change a second reviewer exists to catch.
3. Held candidates still appear in `explain()`, under a separate **"Candidates (not admitted by
   default)"** block with the flag needed. A ranking that hides its alternatives cannot be audited.
4. Ranking is by measured `$/task` where a measurement exists, and by the token-basket `price_index`
   where it does not. Each row carries `thinking_cost_index` (100 = Sol `medium` at $0.50/task) and
   the `marginal_thinking` step into that effort (`delta_score`, `cost_multiplier`) — the price of
   one more notch of thinking, so depth can be bought or refused on evidence.
5. A **free or gateway variant** of an inventory id follows rule 2 as well: noncritical lanes only.
6. An **unmeasured successor** is never promoted into a seat rule 2 closes: the measured
   predecessor keeps it, and the successor is listed behind every measured model as the alternative.
7. The reason trace covers **both seats**: `selection_reason` carries the review seat's model, its
   cap, variant and unmeasured notes, and what the review seat refused — not only the
   implementation seat's.
8. `--cheapest-thinking` (`cheapestThinkingFor(pair, { maxScoreLoss })`) answers the thinking-cost
   question directly: the lowest-cost (model, effort) within `maxScoreLoss` (default 2) displayed
   points of the incumbent config for that pair. On `W T3` that is Luna `xhigh`; on `S T3` it is
   Terra `high`, and GLM 5.3 Flash `default` only when candidates are included.

None of this overrides a risk floor, a retention constraint or reviewer independence. A candidate
that is cheaper *and* higher-scoring than the incumbent still does not get a money, auth, migration
or concurrency review seat, because score is not reliability and none of these models has verified
data-retention or endpoint-eligibility terms. Never send secrets, PII, production tokens or
credential-bearing code to one.

## Tier × thinking resolution table

Concrete pairs used throughout the matrices below. "S T3" always means the Claude and Codex cells of
this row.

| Pair | Claude | Claude $ in/out | Codex | Codex $ in/out |
| --- | --- | --- | --- | --- |
| W T0–T1 | Haiku 5.5 `low` (fallback Haiku 4.5, thinking off) | $0.10 / $0.50 | GPT-6 Luna `low` | $0.10 / $0.50 |
| W T2 | Haiku 5.5 `medium` (fallback Haiku 4.5, small budget) | $0.10 / $0.50 | GPT-6 Luna `medium` | $0.10 / $0.50 |
| W T3 | — (escalate to S; no headroom) | — | GPT-6 Luna `xhigh` (default) / `max` | $0.10 / $0.50 (~$0.04 / $0.07 per task) |
| S T1 | Sonnet 5.5 `low` | $2 / $10 | GPT-6 Sol `low` | $2 / $10 |
| S T2 | Sonnet 5.5 `medium` | $2 / $10 | GPT-6 Sol `low` | $2 / $10 |
| S T3 | Sonnet 5.5 `high` | $2 / $10 | GPT-6 Sol `medium` | $2 / $10 |
| X T2 | Opus 5.5 `medium` | $4 / $20 | GPT-6.2 Sol `medium` | $2 / $10 |
| X T3 | Opus 5.5 `high` | $4 / $20 | GPT-6.2 Sol `high` | $2 / $10 |
| X T4 | Opus 5.5 `xhigh` | $4 / $20 | GPT-6 Sol `high` + independent GPT-6 Sol `high` reviewer (alternative: GPT-6.2 Sol, unmeasured) | 2x ($2 / $10) |
| F T3 | Fable 5.2 `high`; Fable 5 `high` on a review or independent-review seat | $8 / $40; $10 / $50 | GPT-6.2 Astra `high`; GPT-6 Astra `high` on a review or independent-review seat | $8 / $40; $10 / $50 |
| F T4 | Fable 5 `xhigh` (alternative: Fable 5.2, unmeasured) | $10 / $50 | GPT-6 Astra `xhigh` (alternative: GPT-6.2 Astra, unmeasured) | $10 / $50 |
| F T5 | Fable 5 `max` (essentially never); Fable 5.1 only under the ≤2% cap | $10 / $50 | GPT-6 Astra `max` (essentially never) | $10 / $50 |

Prices per MTok; thinking level does not change the unit price, but higher levels emit more
(billed-as-output) thinking tokens — same rate, more tokens. These cells are the seat-holders in
`registries/routing-matrix.json` → `resolution`; where a matrix further down still says "Sonnet",
"Opus", "Fable", "Terra", "Sol" or "Astra", read it as the current seat of that tier on that ladder.
Haiku 5.5, Sonnet 5.5, Fable 5.2, GPT-6.2 Sol and GPT-6.2 Astra have no measured `$/task` yet, so
they hold non-critical seats only: every T4/T5 row above, and every review or independent-review
seat on any row (`critical_seat` in the registry — Sonnet 5 on S, Haiku 4.5 on W, GPT-6 Sol on X
T2/T3), stays on the measured model. A harness with neither ladder uses the inventory ladder instead
("Discovery before dispatch").

## Default routing

- mechanical/scoped → W T0–T1
- standard implementation → S T2
- complex implementation → S T3
- planning default → S T3; hard planning → X T3–T4; frontier planning only → F T3–T4
- difficult debug/review → X T3
- security/payments/concurrency/migrations/critical compatibility → X T4
- frontier/long-horizon/cross-system/very ambiguous → F T3–T4
- F T5 = last escalation, never a default

## Escalation ladder

```
Claude: Haiku 5.5 low → Sonnet 5.5 low → Sonnet 5.5 medium → Sonnet 5.5 high → Opus 5.5 high → Opus 5.5 xhigh → Fable 5.2 high → Fable 5 xhigh/max → Fable 5.1 (≤2% cap, explicit only)
Codex:  GPT-6 Luna low → medium → xhigh → max → GPT-6 Sol low → GPT-6 Sol medium → GPT-6.2 Sol high → GPT-6 Sol high + independent GPT-6 Sol high reviewer → GPT-6.2 Astra high → GPT-6 Astra xhigh → max (essentially never)
```

Escalate incrementally — never jump from S medium to F max. Raise **thinking** first when the
problem needs deeper reasoning; raise the **model** when the problem needs capacity, judgment,
autonomy, context or consistency beyond the current tier. Measured on routine tasks: medium ==
high output quality at 3.5x speed — but do not treat "mid model + high thinking" as universally equal
to a bigger model; they are not perfectly substitutable.

Before escalating after a failure, first remove redundant context, duplicate evidence passes and
unnecessary dispatches, and fix missing evidence, tool access or environment — those are not
reasoning failures and no amount of thinking repairs them. Budget **one** targeted escalation after
a failed attempt, preserve the diff and rerun the failed acceptance check; at a second relevant
failure, narrow scope or move to a higher-capacity model rather than traversing every intermediate
setting. Never use a retry policy to lower a required implementation or review floor.

**Refusal loop**: a weaker subagent may explicitly refuse a task as beyond its capability →
re-dispatch one tier up, keeping the thinking level. Never ask it to improvise an unsafe solution.

**T4/T5 on Codex**: on the Sol and Terra families there is no usable effort above `high`, so X T4 stays
*GPT-6 Sol high + an independent GPT-6 Sol high reviewer* (different agent, no shared history) — that
pairing is a risk-floor rule, not a capability workaround, and Astra does not replace it. Both seats
are the measured model: GPT-6.2 Sol is unmeasured and is only the alternative. T5 exists only as
GPT-6 Astra `max` and is essentially never correct; narrow the task instead.

**F on Codex**: dispatch GPT-6.2 Astra at `high` (default F), and the measured GPT-6 Astra at
`xhigh` (F T4, hardest case) or `max` (essentially never) — one agent, exactly like the Claude F
seat (Fable 5.2 at `high`, Fable 5 at `xhigh`/`max`). The old decomposition workaround is
**obsolete as an F substitute**. It survives only as what it always genuinely was: a way to make a
task *smaller*. If Astra `xhigh` stalls on an F T4 problem, the answer is still to narrow and
decompose — with Astra as synthesizer, never by forking full history into one agent.

## Two scores, not one difficulty

Classify each dispatch on separate axes, not a single "difficulty":

```
MODEL CAPACITY = max(complexity, ambiguity, scope, novelty, cross_system, context_size)
THINKING       = max(reasoning_depth, ambiguity, debugging_uncertainty, risk)
REVIEW FLOOR   = risk
```

`context_size` is a floor, not a difficulty signal: a working set near or over a small model's window
rules that model out regardless of how mechanical the task is — shard it or run it S at T0–T1.

Worked example: "recolor 300 components" = complexity 3, risk 1 → W/S. "Change one condition in the
refund-eligibility function" = complexity 1, risk 5 → S implementation + X T4 independent review.
**Route by risk, not by LOC.** Client-compatibility, store/billing integrations and payment state are
far riskier than a UI component of the same size.

## Risk floors (review, not implementation)

For high-blast-radius work, impose a minimum **review** model even when implementation was cheap. A
cheap model implementing plus a strong model reviewing beats running the whole task on the expensive
model. The reviewer must be an independent agent — a separate child with no full-history fork.

The **area** column is the registry key: these rows are `registries/routing-matrix.json` →
`risk_floors`, one row per key, same names, same floors. A project binding adds rows or raises
floors; it never renames an area.

| Area | Implementation floor | Review floor | Independent review | Reading |
| --- | --- | --- | --- | --- |
| `text` | S T1 | S T2 | no | copy and strings |
| `i18n` | S T1 | S T2 | no | catalogs, locale keys |
| `ui-cosmetic` | W T0–T1 | S T1 | no | spacing, colour, non-semantic markup |
| `ui-component` | S T2 | S T3 | no | a component with behavior |
| `api-crud` | S T2 | S T3 | no | ordinary create/read/update/delete |
| `business-logic` | S T3 | X T3 | yes | rules with invariants |
| `sql` | S T2 | S T3 | no | queries, not schema |
| `schema-migration` | X T3 | X T4 | yes | any schema change + provenance |
| `realtime` | S T3 | X T3 | yes | broadcasting, presence, sockets |
| `client-compatibility` | X T3 | X T4 | yes | shipped or frozen clients |
| `auth` | X T3 | X T4 | yes | sessions, tokens, nonces |
| `security` | X T3 | X T4 | yes | signatures, secrets, permissions |
| `payments` | X T3 | X T4 | yes | card and gateway paths |
| `in-app-purchase` | X T3 | X T4 | yes | store purchase flows |
| `store-billing` | X T3 | X T4 | yes | store catalogs, prices, receipts |
| `refund` | X T3 | X T4 | yes | reversal and revocation |
| `entitlement` | X T3 | X T4 | yes | what the user is owed |
| `concurrency` | X T3 | X T4 | yes | locks, transactions, stale claims |
| `major-architecture` | X T4 | F T3 | yes | structural change across subsystems |
| `cross-system-redesign` | F T3 | F T4 | yes | several systems redesigned at once |
| `test-boilerplate` | W T0–T1 | — | no | scaffolding with no invariant of its own |

Concrete models per pair come from the **Tier × thinking resolution table** above: `X T4` is Opus
`xhigh` on Claude and Sol `high` + an independent second Sol `high` reviewer on Codex, and so on for
every row. Risk raises the **review** floor; it does not raise the implementation tier beyond the
row's own implementation floor.

**A review seat takes the review floor.** A review or challenge phase, a re-review, and any
reviewer or skeptic role are seated at least on the area's review floor and the `--risk` floor; the
area's implementation floor does not apply to them. A re-review keeps its cheap row (S T1) when no
area or risk floor is named, and takes the floor when one is. A reviewer or skeptic seated on a
frontier model this way is not a consult and owes no strategy card.

`auth`, `security`, `payments` and `schema-migration` put whoever writes on X T3, in every phase:
a role whose permission profile is RW (a test, a mechanical step, a verification included), and,
with no role named, a phase that writes the change (`implementation`, `fix`, `change`, `migration`;
`writing_phases` in the registry) or seats a role that writes, or no phase at all. A role whose
permission profile is not RW keeps S T3 (`non_writing`) in any phase or none. The X T3 choice rests on this: in [the model comparison](../models/model-thinking-matrix.md), Opus 5.5 `high`
scores 54 at $1.82 per task against 32 at $1.79 for Sonnet 5 `high`.

**Project risk-floor rows in the consuming project's `## Orchestration bindings (project)` section
override these upward, never downward.**

## Agent defaults

| Agent role | Pair | Claude | Codex |
| --- | --- | --- | --- |
| explore, route-data-flow-tracer, production-telemetry-collector | W T0–T1 | Haiku, thinking off | Luna `low` |
| test-engineer, code-simplifier, backend-fixer (standard), frontend-fixer (standard), code-reviewer (default), general | S T2 | Sonnet `medium` | Terra `medium` |
| db-migration-author, adversarial-skeptic, frontend-specialist | S T3 | Sonnet `high` | Terra `high` |
| db-concurrency-specialist | X T3 | Opus `high` | Sol `high` |
| provider-webhook-specialist | X T2 (T3 on broken signatures/idempotency) | Opus `medium`/`high` | Sol `medium`/`high` |
| advisor | F T3 — consulted at a decision point only, under the 10% frontier cap ([learning](learning.md)) | Fable `high` | Astra `high` |
| orchestrator / planning | S T3 default; X T3–T4 when complex; F only frontier | Sonnet high; Opus high/xhigh; Fable high | Terra high; Sol high for high-risk cross-system work; Astra high for frontier planning |

## Flow matrix (task segments)

| Flow | Segment | Pair | Claude | Codex |
| --- | --- | --- | --- | --- |
| INVESTIGATION | evidence collection (tracer, telemetry, explore) | W T0–T1 | Haiku | Luna low |
| | evidence synthesis | S T2; X T3 if complex | Sonnet medium; Opus high | Terra medium; Sol high |
| | adversarial-skeptic | S T3 | Sonnet high | Terra high |
| FEATURE | plan / design | S T3; X T3–T4 complex; F T4 frontier | Sonnet high; Opus high/xhigh; Fable xhigh | Terra high; Sol high (+2nd Sol at T4); Astra xhigh |
| | TDD (test-engineer) | S T2 | Sonnet medium | Terra medium |
| | standard implementation (API CRUD / UI components) | S T2 | Sonnet medium | Terra medium |
| | money/security implementation | X T3 | Opus high | Sol high |
| | mechanical subtasks | W T0–T1 | Haiku | Luna low |
| | review | S T3; risk floors override upward | Sonnet high | Terra high |
| | re-review (verify fixes landed) | S T1 | Sonnet low | Terra low |
| BUG_FIX | reproduce / evidence | W/S T0–T1 | Haiku/Sonnet low | Luna low/Terra low |
| | hypothesis (logic) | S T3 | Sonnet high | Terra high |
| | hypothesis money/concurrency/security | X T3–T4 | Opus high/xhigh | Sol high (+2nd Sol at T4) |
| | standard fix | S T2 | Sonnet medium | Terra medium |
| | money/concurrency/security fix | X T3 | Opus high | Sol high |
| | regression test | S T2 | Sonnet medium | Terra medium |
| REFACTOR | analysis + incremental plan | S T2 | Sonnet medium | Terra medium |
| | mechanical steps (moves, scoped extractions) | W T0 | Haiku | Luna low |
| | refactor in money areas | S T3 impl + X T4 review | Sonnet high → Opus xhigh | Terra high → Sol high + 2nd Sol high |
| DEPLOY | pre-checks, smoke | W T0 | Haiku | Luna low |
| | soak / telemetry interpretation | S T2 | Sonnet medium | Terra medium |
| CONFIG | standard config change | S T2 | Sonnet medium | Terra medium |
| | DB migration (migration + provenance) | S T3; X T3 under the `schema-migration` floor | Sonnet high; Opus high | Terra high; Sol high |
| | migration on money tables | X T3 impl + X T4 review | Opus high → Opus xhigh | Sol high → Sol high + 2nd Sol high |
| REVIEW | default review | S T2–T3 | Sonnet medium/high | Terra medium/high |
| | money/security diff review | X T4 | Opus xhigh | Sol high + 2nd Sol high |
| RESEARCH | source collection | W T0–T1 | Haiku | Luna low |
| | synthesis + corroboration | S T2–T3 | Sonnet medium/high | Terra medium/high |
| OPS | pre-check (read the state) | W T0–T1 | Haiku | Luna low |
| | change (config, service, host) | S T2 | Sonnet medium | Terra medium |
| | verify (a command after the last change) | W T0–T1 | Haiku | Luna low |
| INCIDENT | evidence | 4x W/S T1–T2 + S log specialist + S DB/runtime specialist | Haiku/Sonnet + Sonnet + Sonnet | Luna/Terra + Terra + Terra |
| | synthesis | X T3; F T3 only if X finds no solid hypothesis | Opus high; Fable high | Sol high; Astra high |

Every task type also takes `--phase explore`, for the read-only roles `explore`, `route-data-flow-tracer` and `production-telemetry-collector` alone (any other role, or none, is refused; a reviewer is told the phase it reviews in): it routes at RESEARCH source collection's W T0–T1 pair, raised only by the area's non-writing floor (never by complexity), and its `dispatch` pays for a start of the role it names only, counting as no decision, `tdd`, implementation or review phase.

One vocabulary serves `route`, `dispatch`, `strategy decide`, `budget` and the gate's credit (`lib/vocabulary.mjs`): task types, phases, roles, areas and risks in any case, with `-` or `_`; the type spellings `run start` takes (`bugfix`, `fix`, `release`); the common names of a phase where the flow has one (`implement`, `build` and `execute` are FEATURE's `implementation` and BUG_FIX's `fix`; `test` is `tdd`, `regression_test` or `verification`; `re-review`, `Plan / design`, `evidence`, `research`); an option written as `--phase=tdd`; `--area none`; `claude-code` for claude. A dispatch the CLI refuses earns the gate's credit for no start. Every refusal names the accepted values, and an unknown phase lists the flow's phases with the roles each seats. Whoever writes takes the area's implementation floor in every phase (a test, a mechanical step, a verification); a role that cannot write keeps the non-writing floor.

## Multi-agent orchestration

Never use premium models for mechanical evidence collection — a senior model as a grep agent is pure
waste. Invariant formula:

**W collects → S builds → X decides/reviews → F resolves the exceptional.**

For complex investigations: multiple W/S evidence agents → X synthesis → F only if the problem stays
ambiguous. For complex features: X/F planning → S builders → W mechanical subtasks → X review. The
planning model must not execute all subtasks itself. F appearing **once** in a whole flow (as planner
or synthesizer) is usually enough.

On Codex, when supplying a model override to `spawn_agent`, use `fork_turns="none"` or a bounded
recent-turn count, never a full-history fork. Independent reviewers and synthesizers must not share
the implementer's history — on any harness.

## Task shape moves the ranking — technology does not (measurably)

A model can be stronger on one kind of work and weaker on another. The benchmark evidence **proves
this for task shape** and **says nothing about technology**. Keep the two apart: rank the same models
across raw-pass coding, strict end-to-end completion, terminal/agentic loops and document reasoning
and they reorder by several places. A model that is last at finishing a code change end-to-end can be
second at shell/agentic loops and document reasoning — which makes it the value pick for deploys,
CI, container work and log spelunking, and a poor pick for "land this refactor green".

Nothing in that evidence separates CSS from JavaScript, one backend language from another, or one
datastore from another. **Do not invent per-technology routing rules from it.** Unverified stays
labelled unverified.

**Route by verifiability instead — that is the real per-technology axis.**

| Work | Model can self-verify? | Consequence |
|---|---|---|
| Application logic with a test runner | Yes | Model tier actually moves the outcome. Route by tier |
| SQL / migrations | Only if it runs the query | Tier matters less than forcing the real database loop + provenance check. A cheap model with the loop beats an expensive one without it |
| CSS / visual | **No** — not without a screenshot | Tier is nearly irrelevant. Route to browser automation and design skills, not to a bigger model. This is the most common over-escalation |
| Cache / concurrency | No — interleavings are invisible | Not a fluency problem; it is reasoning about schedules. The risk floor applies; tier does not substitute for it |

Corollary: **before escalating a tier on a CSS or visual task, add a screenshot instead.** It is free
relative to the tier jump and it fixes the actual gap.

If per-technology routing is wanted, measure it locally: take 10 closed tasks per stack, replay each
at a few frontier configs, record first-pass-green and $/task, and write the table from those
numbers. Until that exists, the per-technology map is empty and honestly so.

## F — only when it pays for itself

- Multi-system planning with entangled subsystems, hard debugging where X stalled, long-horizon
  autonomous refactors, genuinely frontier ambiguity. Default `high`; `xhigh` only for the hardest
  case; `max` essentially never.
- **Which F**: provider-flexible F work goes to the cheapest measured frontier config (Astra `high`)
  — same measured score as Fable 5 `max` at a quarter the cost per task. Choose Fable 5.2 instead when
  the flow is single-provider Claude, when the working set is large enough that long-context
  repricing is a risk, or when the task touches anything the other model's unverified retention
  terms make unwise. Choose Fable 5.1 only under its cap.
- **F is capped at 10% of dispatches, counted from what the orchestrator declares.** Run
  `llm-orchestrator budget spend` before every dispatch: it checks the cap and writes the ledger
  line in one locked step, and refuses a frontier dispatch past 10% of the rolling window. Inside
  that cap, at most 3% may be exploratory upgrades of small tasks. No hook sees which model a
  harness ran, so an orchestrator that never calls the CLI is not capped; the rule binds the
  orchestrator, and the CLI makes it checkable. See [learning](learning.md).
- **Spend the cap on decisions, not on whole tasks.** F is consulted as an advisor at a plan,
  design, hypothesis or synthesis decision; the routed tier does the work. Each consult leaves a
  strategy card, so the same class of task does not need F again.
- **The cap belongs to cheap F first.** The expensive frontier configs stay rare inside it.
- **The guardrail is $/task, not the tier label.** Cheap F invites over-escalation; what stops it is
  the flow's mean cost per task. F for a rename is still waste, just waste that hides better.
- **Fable 5.1 cap**: never a default at any tier; only on explicit user request or after a
  documented Fable 5 F-T4 failure. If it exceeds 2% of dispatches in a flow, the routing is wrong.
- **Retention caveat**: frontier models with mandatory 30-day retention (no zero-data-retention
  unless expressly authorized) never receive secrets, PII, production tokens or credential-bearing
  code. Safety classifiers may return a refusal stop reason — enable server-side fallbacks so the
  request reroutes automatically; a decline before any output is not billed. Single hard turns can
  run many minutes: stream, and plan timeouts and progress UX.

## Dispatch metadata

**Selection runs per shard, at dispatch time, against the live inventory — never once per task.**
Every dispatch is a PlanShard, and every PlanShard carries exactly this `routing` block (the same
thirteen names used in [dispatch](dispatch.md), [protocol.md](../protocol.md) and
`schemas/capability-contract.schema.json` — no synonyms):

| Field | Meaning |
| --- | --- |
| `pair` | The resolved tier × thinking pair, e.g. `S T3` |
| `tier` | `W` / `S` / `X` / `F` |
| `thinking_level` | `T0`…`T5` |
| `model_requested` | What the resolution row names for this pair on this ladder |
| `effort_requested` | The effort that row names |
| `model_effective` | What the runtime actually accepted; `null` when the shard is blocked |
| `effort_effective` | The effort the runtime actually accepted |
| `review_floor` | The minimum review pair this shard's risk imposes, or `null` |
| `independent_review` | Whether a separate reviewer with no forked history is required |
| `selection_reason` | Why this pair and this model — never "complex task" |
| `inventory_revision` | Which inventory reading the choice was made against |
| `price_source` | Dated provenance: the benchmark snapshot behind the `$/task` figure and, when a model was chosen, the page and date its list price was read from (`…; list price <url> as of <date>`) |
| `est_usd_per_task` | Measured cost for the effective config, or `null` when unmeasured |

A runtime substitution that violates a floor invalidates that phase. Never silently fall back: an
inventory that exposes nothing eligible for the tier yields `blocked: "no eligible model"`, never a
quieter tier. When the inventory changes mid-flow, re-run selection for the **remaining** shards only.
On a harness with no hard-coded ladder, `model_requested` is the inventory-ladder seat and
`model_effective` is the id the inventory uses for it; `price_as_of` is the effective model's
`price_as_of` from the registry.

Recorded alongside the block, in `flow:{task_id}` rather than inside it: `harness`, `provider`,
`role`, `risk`, `reason_for_tier`, `price_as_of`, `benchmark_version`, `inventory_source`,
`inventory_observed_at`, `availability`, `quota_state`, `window_state` and the acceptance outcome
(`registries/routing-matrix.json` → `dispatch_metadata_fields`). On Codex the thinking level maps to
`reasoning_effort`.

Choosing X/F, T4/T5, a legacy fallback or any override requires an explicit reason — e.g.
`provider=claude, model=opus, thinking=T4, risk=high, review_floor=X T4, reason="entitlement state +
backwards compatibility"`. Generic justifications like "complex task" are not acceptable. Never claim
the active parent model changed unless the harness confirms it.

## Cost discipline

Optimize the total cost of the solution, not one call. A W run that causes three reworks costs more
than S done right the first time; F for a rename is waste.

**The primary metric is mean $/task across the flow, not the tier histogram.** Tier shares are a
sanity check on classification. A healthy flow lands around **$0.40–0.70 mean $/task**: mostly the W
model for collection and mechanical work, the X model for the bulk of building and reviewing, and the
cheap frontier config on the genuinely hard decisions, never above 10% of dispatches. Above ~$1.00 the router is escalating work a
cheaper tier would have solved; below ~$0.25 mechanical models are probably being run on tasks that
need judgment, and the reworks are hiding in the wall-clock.

The mean is taken over the dispatches that carry a measured `$/task`, never over all of them: a flow
with unmeasured or blocked dispatches would otherwise read as cheaper than it is. When any dispatch
is unmeasured the total is reported as partial (`est_total_partial: true`, `measured_dispatches`)
and the band is **not** judged — the estimate carries one warning, `cost band not evaluated: N of M
dispatches have no measured $/task`, instead of a verdict it cannot support.

Target distribution, per provider: **W 30–40%** of dispatches, **S 40–50%**, **X 5–12%**, **F
at most 10%** (a cap, see [learning](learning.md)). If the cap is reached often, classification is too
aggressive or strategies are not being captured; 50% X is waste and strictly
dominated.

**Cost-effective routing, in one line:** climb the frontier, never step onto a dominated config, and
stop at the first one that solves the task reliably. Risk-floor rows override this — they buy
independence and care, not score.

Target: **minimum reliable model × minimum sufficient thinking × independent review proportional to
risk.**

## Quota windows — spend the budget, do not merely minimise it

The section above optimises **price per solution**. This one optimises **availability**, and the two
disagree exactly when a window is nearly spent. Providers meter in rolling windows, not one pool: a
short window (hours), a weekly window, and the billing month. A flow that ignores them either stalls
mid-task with a review unbought, or finishes a window with most of it unspent — and unspent headroom
on an expiring window bought nothing.

**Read before you spend.** Any flow that will dispatch more than a handful of agents starts by
reading current consumption from the harness's usage view and writing the reading, with the window it
belongs to, into the flow's ledger. Where usage is not exposed, record it as unknown — never invent a
percentage. Routing decisions made blind to the window are guesses.

**Budget the flow, not the call.** Before a multi-task flow, estimate dispatches × tier against
remaining headroom in the *tightest* window, usually the weekly one on multi-day work. If the flow
does not fit, decide what changes **now**, while every option is still open.

**The degradation ladder.** When a window is tight, give things up in this order:

| Order | Give up | Why it is cheap |
| --- | --- | --- |
| 1 | Parallel breadth on evidence gathering — serialise the fan-out | Costs wall-clock, not correctness |
| 2 | One thinking notch on dispatches that are **not** on a risk-floor row | Measured: medium ≈ high output quality on routine work |
| 3 | Full re-review → scoped re-review over the fix range only | Verifies the fix without re-reading the task |
| 4 | Implementation model tier where the plan carries literal code | Transcription does not need judgment |
| 5 | Batch same-shape tasks into one dispatch and review the batch as a unit | One context build instead of N |

**Never give up, at any consumption level:** the independent-review seat on a risk-floor row, or the
review model on money, security, concurrency, migrations or client compatibility. A miss there costs
more than an entire window. **Cut the implementer, never the reviewer.**

**Defer beats degrade.** If the only way to fit the remaining work into this window is to cut a
risk-floor review, stop and wait for the window to roll. Tell the human partner what you are waiting
for and when it resets.

**Watch the burn rate inside a task, not just across the flow.** Long fix loops are the largest
consumer — a task that reaches fix round 3 typically spends about as much again on rounds 4–5. Decide
at round 3 whether to fund the rest or park the task. Escalating to a stronger implementer at round 4
is usually *cheaper* than three more rounds of the same model failing the same way.

**Schedule against the window's shape.** Front-load risk-floor reviews while headroom is certain.
Leave mechanical W-tier work for the tail: it degrades gracefully, resumes cleanly, and is the only
work safe to run when a window is nearly gone.

**Record it.** When quota influenced a routing decision, add `window_state` to that dispatch's
metadata alongside `reason_for_tier` — otherwise the next reader cannot tell a considered downgrade
from sloppy routing.
