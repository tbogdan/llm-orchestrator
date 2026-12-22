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

`watchlist` in `models/top-models.json` (schema: `schemas/top-models.schema.json`) lists provider models
that are known but unscored: same fields as a candidate, with no `measured` score and no `tier`. A watchlist
entry has no measured score; it is not routable until Artificial Analysis publishes one. No ranker reads the
array, and an entry moves to `candidates` only once its score is measured.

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
decision phase (plan, hypothesis, analysis) to the advisor when the frontier budget allows. Complexity raises only
the seats that decide or write: evidence collection (`read_only_phases` of the matrix: evidence, specialist_evidence,
reproduce, evidence_collection, source_collection, pre_checks, smoke, soak) and mechanical phases (`mechanical_phases`)
keep their own pair at COMPLEX and CRITICAL. Risk floors and review floors are untouched: read-only is a property of
the seated roles, never of a phase name, so with no role named a collecting phase whose seated roles are all read-only
takes the area's non-writing floor (payments: S T3), one that seats a role that writes (INCIDENT specialist_evidence,
DEPLOY pre_checks and smoke, RESEARCH source_collection) takes the implementation floor, and so does whoever writes, a
mechanical step included.

`classify` resolves in this order: default routing → agent default → task-flow phase → complexity →
risk floor (upward only) → context rules → caps. Risk raises the **review** floor, never the
implementation tier — "route by risk, not by LOC" is mechanised, not merely advised. `rankModels`
excludes configurations that violate a cap (Terra/Sol above `high`, the deprecated Fable 5.1 without an explicit
flag) rather than clamping them silently, and intersects with a runtime inventory when one is passed.
It also enforces admission: a model marked `admission: "candidate"` is returned with an
`excluded_reason` instead of a seat unless the caller opts in — see "Candidate alternatives and
admission". `cheapestThinkingFor(pair, { maxScoreLoss })` is the thinking-cost optimisation: for the
tier a pair resolves to, it returns the lowest-cost (model, effort) whose measured score is within
`maxScoreLoss` (default 2) of the incumbent config the derived seat names.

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
the incumbents below are role mappings (derived from the registry), not guarantees of availability.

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
  whose registry efforts include it. A model's own `thinking.tier_effort` names the effort where its
  seat differs from the generic mapping (a worker that thinks deeper at W T3, a frontier model at F T4,
  a senior model one notch down where it stands in on S).

### The inventory ladder

The matrix hard-codes two ladders, Claude and Codex. Any other harness or provider — OpenCode, Kilo,
`--provider google` — takes its seats from the **inventory ladder**
(`registries/routing-matrix.json` → `inventory_ladder`, `inventoryLadder()` in `lib/router.mjs`):
for the pair's tier, the inventory-exposed registry models eligible there (an incumbent's tier seat
or a candidate's `tier_bands` placement), cheapest measured `$/task` first, then token price index,
under every admission rule and cap above. The first admitted model holds the seat, and
`model_requested` is that seat — never a default to the Claude row.

- Nothing eligible ⇒ `blocked: "no eligible model"`. Never a quieter tier, never a borrowed ladder.
  Every surface names a blocked seat with one reason from one rule (`blockedReason` in `lib/router.mjs`, first
  match wins): `no ladder for this harness: pass --inventory (see models discover)` (`BLOCKED_NO_LADDER`) when the
  seat is not seatable, `no eligible model` (`BLOCKED_NO_MODEL`) when no admitted model seats the pair, `no eligible
  review model` (`BLOCKED_NO_REVIEW_MODEL`) when the review floor seats none. An `estimateFlow` phase, a shard's
  routing and `route --json` (its `blocked` field; text mode prints `blocked: <reason>`, and the command exits 2)
  carry the same string. A blocked seat seats nothing: its equal-score decision reads `equal-score: none - registry, not seated
  (<reason>)` (`blockedSeatText`), and `dispatch` prints `no seat (<reason>)` and no cost for it.
- A named harness or provider with no hard-coded ladder **and no inventory** ⇒ blocked as well: a
  registry entry is not evidence that this runtime can dispatch anything. With **no harness and no
  provider named**, the seat is priced across the model registry (an estimate, no evidence of
  exposure); `estimateFlow`, `buildShardRouting` and `route` share the one rule (`seatable` in
  `lib/router.mjs`). `route --flow` says so per phase — `blocked: "no ladder for
  this harness: pass --inventory (see models discover)"` — and exits 2; `--provider openai` or
  `--provider anthropic` selects a ladder explicitly.
- Candidates, free variants and gateway variants still never take a T4/T5 pair, an
  independent-review seat or a risk-floor review row.
- A flow phase gated by `risk_floor_review`, `independent_review` or `independent_challenge` is a
  review seat, in `estimateFlow` and in `buildShardRouting` alike.
- A pair the matrix's `pair_policy` gives no seat on a ladder (`no_seat`, W T3 on the Claude ladder) seats no model of
  that ladder: the policy says escalate to S, and the router follows it.

## Single model registry and derived seats

Every model lives in `models/top-models.json`, and nowhere else in code or data except the harness bindings
(`models/harness-models.json`: the api ids and public listings per harness) and the generated
`models/model-thinking-data.json`. `registries/routing-matrix.json` keeps policy only: tiers, thinking levels, floors,
flows, the `pairs` the router recognises, `pair_policy` (a ladder with no seat at a pair, an alternate effort, a note)
and `ladders`, the table that gives each hard-coded ladder its provider and the thinking-level column its effort reads
from (a provider with no entry takes its models' own levels). The seat of a pair is derived by `lib/seats.mjs`
(`deriveSeats`, `seatFor`): per ladder (or provider) and tier, the head of the registry's `supersedes` chain that is
not deprecated is the incumbent, its older links are the fallbacks (newest first), and the measured candidates follow
by cheapest measured $/task; a watchlist entry is never seated. Promoting a model is a registry edit (a `supersedes`
link), never a code or matrix edit. A model that is capped (`caps.requires_explicit_flag`) is ranked only when named
with `--explicit-capped <model-key>`.

## Tiers and provider models

| Tier | Role | Claude incumbent | Codex incumbent |
| --- | --- | --- | --- |
| **W** worker | local, mechanical, repetitive, well-defined: code search, classification, extraction, small edits, boilerplate, simple tests, consistency checks, scoped transforms | Haiku 5.5 (`claude-haiku-5-5`), falling back to Haiku 4.5 (`claude-haiku-4-5`) | `gpt-6-luna`, falling back to `gpt-5.6-luna` |
| **S** standard | default software-engineering model: normal implementation, frontend/backend, moderate debugging, tests, reasonable multi-file refactors, codebase analysis, tool use | Sonnet 5.6 (`claude-sonnet-5-6`), falling back to Sonnet 5.5 (`claude-sonnet-5-5`) | `gpt-6.1-terra`, falling back to `gpt-6-sol` one notch down, then `gpt-5.6-terra` |
| **X** senior | hard debugging, architecture, concurrency, migrations, security, auth, payments, billing, backwards compatibility, critical code review, many invariants | Opus 5.6 (`claude-opus-5-6`), falling back to Opus 5.5 (`claude-opus-5-5`), then Opus 5 (`claude-opus-5`) | `gpt-6.2-sol`, falling back to `gpt-6.1-sol`, then `gpt-6-sol` |
| **F** frontier | exceptional escalation: very ambiguous, long-horizon, cross-system, major architecture, very large codebase, planning under heavy constraints, or when X fails to produce a solid solution | Fable 5.2 (`claude-fable-5-2`) — default F. Fable 5.1 (`claude-fable-5-1`, deprecated) is a hard-capped exception: **≤2% of all dispatches**, explicit request or documented F-T4 failure on the default F only | GPT-6.3 Astra (`gpt-6.3-astra`), falling back to GPT-6.2 Astra (`gpt-6.2-astra`), then GPT-6 Astra (`gpt-6-astra`) — a real single-agent frontier tier, no decomposition workaround needed |

Escalation order within a provider: **W → S → X → F**.

List prices, USD in/out per MTok. Each registry model records the date its price was read
(`price_as_of`) and the page it was read from (`price_source`); every price below was read from the
provider's own page on 2026-12-09.

| Tier | Claude model | Claude $ in/out | Codex model | Codex $ in/out |
| --- | --- | --- | --- | --- |
| W | Haiku 5.5 (1M ctx); fallback Haiku 4.5 (200K ctx, 64K out) $1 / $5 | $0.10 / $0.50 up to a 100K-token prompt, $0.50 / $2.50 above it | `gpt-6-luna` (1.05M ctx); fallback `gpt-5.6-luna` $0.20 / $1.20 | $0.10 / $0.50 |
| S | Sonnet 5.6 (1M ctx); fallback Sonnet 5.5 $2 / $10 | $2 / $10 | `gpt-6.1-terra` (1.05M ctx); fallbacks `gpt-6-sol` one effort notch down (T1/T2 `low`, T3 `medium`) $2 / $10, `gpt-5.6-terra` $2 / $12 | $1 / $5 |
| X | Opus 5.6 (1M ctx); fallbacks Opus 5.5 $4 / $20, Opus 5 $5 / $25 | $4 / $20 | `gpt-6.2-sol` (1.05M ctx); fallbacks `gpt-6.1-sol` $2 / $10, `gpt-6-sol` $2 / $10 | $2 / $10 |
| F | Fable 5.2 (1M ctx) $8 / $40 | $8 / $40 | `gpt-6.3-astra` (1M ctx); fallbacks `gpt-6.2-astra` $8 / $40, `gpt-6-astra` $10 / $50 — the cheapest F-band Codex model per completed task: `high` 58 @ ~$4.1806 against Fable 5.2 `high` 58 @ ~$11.1622 (both costs estimated from each model's headline cost); Opus 5.6 reaches the same band cheaper still (`low` 59 @ $1.44) | $8 / $40 |
| F+ (≤2%, explicit only) | Fable 5.1 (1M ctx, deprecated) | $10 / $50 list — Artificial Analysis no longer scores it on v5.1; its frozen v5.0.2 reading is on another scale and is never compared with a v5.1 point | — (Astra covers F) | — |

**One benchmark version, one read.** Every live `measured` value and the `tier_bands` are Artificial
Analysis Intelligence Index **v5.1.0**, read on 2026-12-20. Artificial Analysis states that v5.1 scores
are not directly comparable with v5.0.2 (FrontierPhysics replaces CritPt, AutomationBench-AA 1.0.6 ->
1.5, GDP.pdf 1.0 -> 1.1), so a v5.1 score is never set beside a v5.0.2 or v4.3.2 number. A point
Artificial Analysis does not publish is null in `measured`: the model keeps its seat, and a
measured-only dispatch on that point records `est_usd_per_task: null`.

- **Cost is published for one variant per model.** Artificial Analysis publishes the $/task of the
  leaderboard variant (for every live incumbent, the `max` effort). Every other scored effort of a live
  model carries a $/task scaled from that headline, from the model's own v5.0.2 effort curve or, for a
  model with no v5.0.2 reading, from a same-provider peer's curve (`usd_estimated`, `usd_method` on
  the point; 49 points). It is an estimate, shown with a leading `~` here and in the matrix, never a
  measurement. The score of such a point is the published one. Every printer that shows such a $/task (route text and `--json`, `--flow`, the dispatch
  first line, evidence line and `dispatch.usd_estimated`) says `estimated`, on a kept seat as on a swap. So does every
  figure derived from one: a saving (`saved_usd_estimated`, `savings_usd_per_task_estimated`, `saves_usd_estimated`), a
  phase cost (`est_usd_phase_estimated`), a flow or plan total and mean (`est_total_usd_estimated`,
  `mean_usd_per_task_estimated`), the evidence line's difference and the `budget status` saved total (a swap recorded with
  `--saves-estimated`). A carried $/task stays in every total and mean; the flag key is absent on a measured figure, never
  false. A flow or plan total is the exception: it rests on an assumed fan-out (the matrix's minimum per parallel phase, or
  the shards a plan routed), so it is flagged in every case, even when every per-dispatch figure is measured: text
  `projected total ~$T estimated (assumed fan-out)`, `est_total_usd_estimated: true`, `total_estimated: true` and
  `total_estimated_reason`. A phase figure keeps its own measured or estimated marker. One module renders and flags every cost (`lib/cost-figure.mjs`), and `tests/cost-printer-guard.test.mjs` fails a
  printer that bypasses it.
- **The marker split (frozen).** A `$` figure derived from a carried or bridged point carries the word `estimated`
  after it, and every printed output puts a `~` before it as well: `~$0.95/task estimated`, in a dispatch
  line, a reason clause and a total alike. A doc table cell carries the `~` alone (`low 17 @ ~$0.243`). A dimensionless value derived from such a cost (a thinking-cost index, a
  benchmark cost index, a `cost_multiplier`, an `N×` ratio) gets a leading `~` only, never the word. In JSON a cost
  carries `usd_estimated: true` and a derived value `<key>_estimated: true` (`cost_multiplier_estimated` on a marginal
  thinking step whose either endpoint is carried or bridged: the value is flagged, never nulled); the key is absent on a
  measured value, never false. One output uses one marker style. The marker changes labels only: no pick, total or
  mean depends on it. `tests/cost-sweep.test.mjs` runs every CLI mode on a carried, a bridged and a measured registry
  and fails an output that breaks the split.
- **Nine deprecated incumbents are frozen fallbacks.** Artificial Analysis marks GPT-5.6 Luna, GPT-5.6
  Terra, GPT-6 Sol, GPT-6.1 Sol, GPT-6 Astra, GPT-6.2 Astra, Claude Haiku 4.5, Claude Opus 5 and Claude
  Fable 5.1 deprecated and publishes N/A for them on v5.1. Their `measured` points are the last v5.0.2
  reading, stamped `measured_version: v5.0.2`; they stay routable as fallback seats and for harness-id
  resolution, rank behind every live model and are skipped by the cost-aware pool.
- **Left the registry.** GPT-5.6 Sol, Claude Sonnet 5 and Claude Fable 5 never had a v5.0.2 point and have
  none on v5.1, so there is nothing to freeze; `not_listed` in `models/top-models.json` records each with
  its reason, together with the candidates Artificial Analysis deprecated (Grok 4.6, Gemini 3.8 Flash,
  Muse Spark 1.3, Qwen3.8 Max, GLM 5.3, Kimi K3, MiniMax M3).
- **Estimated points.** 16 points of four deprecated incumbents (GPT-5.6 Luna, GPT-5.6 Terra, GPT-6
  Sol, Opus 5) carry a separate bridge estimate in `estimated` (see "Estimated points" below); v5.1
  publishes nothing for a deprecated model, so they were not re-made.
- **Fallback-labelled.** Artificial Analysis labels every variant of Sonnet 5.5, Opus 5.5 and Fable 5.2
  (and the frozen Fable 5.1); Sonnet 5.6 and Opus 5.6 carry no such label "Default Fallback" — the run may have fallen back to another model. The
  registry keeps the numbers and carries that label in `measurement_note`; read those curves as
  fallback-assisted, not as clean standalone measurements.

Succession rule (`supersedes`, one successor per seat-holder): a new model takes its family's seat
only when its input and output list prices are published and at or below the model it succeeds, at
the base rate and at the highest long-context band either publishes. A cache-read price is compared
when both publish one; a higher one does not block succession, the successor is judged by its per-task
cost inside the `successor_preference` band (below); when one side has none it is not compared, and the
ranking says so. The older model stays routable as the fallback.

**Newer model of the same family wins.** A model that supersedes the mapped seat's model (the `supersedes`
chain, any depth, same provider and ladder) is smarter at a similar price, so the equal-score rule takes it
at an **equal or higher score** and a per-task cost up to `successor_preference.max_price_share` (25%,
`registries/routing-matrix.json`) above the mapped seat's, and sorts it ahead of the other rows of its cost
band. An estimated `$/task` does not stop it (the figure is printed `~$... estimated`); on a critical seat an
estimated **score** still does. A model of another family gets no recency preference.

**List price is not evidence of quality.** A successor the benchmark has not scored takes the
**non-critical** seat only. On a T4/T5 pair, an independent-review seat or a review row the measured
predecessor keeps the seat and the successor is listed as the alternative, with the reason
`unmeasured: not seated for critical review`; every measured model ranks ahead of every unmeasured
one there. It is seated on such a seat only when the inventory exposes nothing measured, and the
row says so. On v5.1 every current successor is measured, so the rule binds only a future unmeasured model; each
seat-holder's standing, from `models/top-models.json`:

| Seat-holder | Succeeds | List price | v5.1 standing |
| --- | --- | --- | --- |
| Claude Haiku 5.5 | Haiku 4.5 (Claude W) | $0.1/$0.5, cache read $0.01 | low 17 @ ~$0.243 … max 34 @ $2.28; holds every W seat |
| Claude Sonnet 5.6 | Sonnet 5.5 (Claude S) | $2/$10, cache read $0.2 | low 46 @ $0.56 … max 59 @ $7.89; holds every S seat, review seats included; measured at every effort |
| Claude Sonnet 5.5 | no listed predecessor (Claude S) | $2/$10, cache read $0.1 | low 23 @ ~$0.6251 … max 52 @ $12.25; fallback of Sonnet 5.6; fallback-labelled |
| Claude Opus 5.6 | Opus 5.5 (Claude X) | $4/$20, cache read $0.2 | low 59 @ $1.44 … max 65 @ $11.56; holds every X seat; measured at every effort |
| Claude Opus 5.5 | Opus 5 (Claude X) | $4/$20, cache read $0.2 | low 32 @ $1.16 … max 55 @ $12.22; fallback of Opus 5.6; fallback-labelled |
| Claude Fable 5.2 | no listed predecessor (Claude F) | $8/$40, cache read $0.2 | low 51 @ ~$3.8081 … max 62 @ $32.63; holds F T3, F T4, F T5 and the F review seats; fallback-labelled |
| GPT-6 Luna | GPT-5.6 Luna (Codex W) | $0.1/$0.5, cache read $0.01 | none 9 @ ~$0.1268 … max 24 @ $0.27; holds every W seat |
| GPT-6.1 Terra | GPT-5.6 Terra (Codex S) | $1/$5, cache read $0.05 | none 28 @ ~$0.2538 … max 47 @ $1.08; holds the Codex S seat; GPT-6 Sol one notch down and GPT-5.6 Terra are its fallbacks |
| GPT-6.2 Sol | GPT-6.1 Sol (Codex X) | $2/$10, cache read $0.1 | low 36 @ ~$0.1447 … max 54 @ $1.14; holds every X seat, X T4 and its independent second reviewer included; GPT-6.1 Sol is the frozen fallback |
| GPT-6.3 Astra | GPT-6.2 Astra (Codex F) | $8/$40, cache read not recorded | low 39 @ ~$1.5858 … max 61 @ $8.06; holds F T3, F T4, F T5 and the F review seats; GPT-6.2 Astra and GPT-6 Astra are the frozen fallbacks |

Claude notes: Fable 5.1 ($10 / $50 list) is deprecated: Artificial Analysis no longer scores it, so its
frozen v5.0.2 reading (best point `xhigh` 50 @ $10.8475; its `max` is 49 @ $12.994, lower than its own
`xhigh`) is not comparable with the v5.1 Fable 5.2 curve. **When F is needed, use the default F, Fable
5.2; Fable 5.1 stays behind its explicit flag and is capped at ≤2% of dispatches.** Fable 5.1 cache
reads bill at $0.25/MTok; Fable 5.2 cache reads bill at $0.20/MTok and Sonnet 5.6 at $0.20/MTok (Sonnet 5.5 $0.10).
Anthropic cache writes bill at 1.25x input for the
5-minute cache and 2x for the 1-hour cache. Haiku 5.5 takes `effort` (five levels, API default
`medium`), unlike Haiku 4.5's budget-only control; Sonnet 5.5 and Fable 5.2 default to `high`; Sonnet 5.6 and Opus 5.6 default to `medium`.
Opus 5.6 and Opus 5.5 are at or below Opus 5 on every per-token price (input $4 vs $5,
output $20 vs $25, cache read $0.20 vs $0.50, cache write $5 vs $6.25), and are measured at every
effort; the router ranks Opus 5.6 ahead of Opus 5.5, and Opus 5.5 ahead of Opus 5, by measured cost and by `supersedes` price
succession — never by an estimated $/task — and keeps the older model as the fallback when the newer one is not exposed
or refuses. Opus 5.6's and Opus 5.5's API default effort is `medium`, one below Opus 5, so X always sets effort
explicitly. Fast mode (`speed: "fast"`) reprices Opus 5.5 and Opus 5.6 to $8 / $40 and Opus 5 to $10 / $50 —
never a replacement for an F dispatch, off by default.
Legacy fallbacks: Opus 4.8 / 4.7 / 4.6 $5 / $25, Sonnet 4.6 $3 / $15 (more expensive than Sonnet 5.6 —
never pick it for cost).

Codex notes: the current flagships are GPT-6.3 Astra (F), GPT-6.2 Sol (X), GPT-6.1 Terra (S) and GPT-6 Luna (W).
Luna, Terra and Sol have a 1,050,000-token window and 128K max output; GPT-6.3 Astra has a 1,000,000-token
window, and its output limit, cache-read price and long-context surcharge are not recorded in the registry
(null). Cache-read prices: Luna $0.01, Terra $0.05, Sol $0.10 per MTok; those three reprice above a
272K-token prompt. The OpenAI models page also lists effort `none` for `gpt-6-luna` and `gpt-6.1-terra`; v5.1 scores
Luna `none` 9 @ ~$0.1268 (the same score as `low` at ~$0.0091) and Terra `none` 28 @ ~$0.2538
(Terra `medium` is 34 @ ~$0.1897, cheaper and higher; every cost here is estimated), so no thinking level maps
to `none` and it is never routed by default.
Both listed gpt-5.6 models (Luna, Terra) are frozen fallbacks with a 1,050,000-token window and 128K max output.
**Long-context surcharge: a request whose input exceeds 272K tokens bills the *entire request* at 2x
input and 1.5x output** — GPT-6 Luna $0.20/$0.75, GPT-6.1 Terra $2/$7.50, GPT-6.2 Sol $4/$15; the frozen
GPT-6.2 Astra $16/$60, GPT-5.6 Luna $0.40/$1.80, GPT-5.6 Terra $4/$18 (GPT-6.3 Astra: not recorded, assume
it may apply). Cached reads are priced per model in the registry;
cache *writes* bill at 1.25x uncached input. Legacy `gpt-5.5` ($5/$30) and `gpt-5.4` ($2.50/$15) are
capped at 272K — more expensive *and* smaller-context than the tier that replaces them, so they are
fallback-only (`gpt-5.5` is in `not_listed`: the Codex CLI still lists the id but there is no score to hold).

Astra: `low`/`medium`/`high`/`xhigh`/`max` on the public API. (`none` exists in prerelease
evaluations only and is **not** publicly callable — never dispatch it.)

## Cost per task ≠ price per token

Cost-per-completed-task figures come from a public benchmark suite with its own weighting — not from
a consuming project's workload. They do not track list price, because thinking-token volume varies
enormously between models at the same effort:

| Config | Score | $/task | Read |
| --- | --- | --- | --- |
| GPT-5.6 Luna (frozen v5.0.2) `max` | 24 | $0.3313 | frozen fallback; `max` only |
| GPT-6 Luna `low` / `medium` / `high` / `xhigh` / `max` | 9 / 16 / 19 / 21 / 24 | ~$0.0091 / ~$0.075 / ~$0.1295 / ~$0.1849 / $0.27 | Codex W; `low` is the cheapest point in the registry |
| GPT-5.6 Terra (frozen v5.0.2) `max` | 32 | $3.7349 | frozen fallback; `max` only |
| GPT-6.1 Terra `low` / `medium` / `high` / `xhigh` / `max` | 25 / 34 / 38 / 41 / 47 | ~$0.0801 / ~$0.1897 / ~$0.2914 / ~$0.4503 / $1.08 | Codex S; `low` 25 @ ~$0.0801 beats every Luna point from `high` up |
| GPT-6 Sol (frozen v5.0.2) `max` | 44 | $2.4658 | frozen fallback; `max` only |
| GPT-6.1 Sol (frozen v5.0.2) `low` / `medium` / `high` / `xhigh` / `max` | 35 / 46 / 50 / 52 / 55 | $0.1615 / $0.3594 / $0.591 / $0.764 / $1.2721 | frozen fallback for Sol |
| GPT-6.2 Sol `low` / `medium` / `high` / `xhigh` / `max` | 36 / 48 / 51 / 52 / 54 | ~$0.1447 / ~$0.3221 / ~$0.5296 / ~$0.6847 / $1.14 | Codex X; every point is on the efficient frontier |
| GPT-6 Astra (frozen v5.0.2) `low` / `medium` / `high` / `xhigh` / `max` | 43 / 52 / 55 / 55 / 57 | $1.4237 / $2.7324 / $3.2386 / $3.6589 / $6.2447 | frozen fallback |
| GPT-6.2 Astra (frozen v5.0.2) `low` / `medium` / `high` / `xhigh` / `max` | 46 / 57 / 60 / 62 / 62 | $0.6617 / $1.6177 / $2.0739 / $2.5211 / $3.9979 | frozen fallback for Astra |
| GPT-6.3 Astra `low` / `medium` / `high` / `xhigh` / `max` | 39 / 54 / 58 / 59 / 61 | ~$1.5858 / ~$3.394 / ~$4.1806 / ~$4.9026 / $8.06 | Codex F; `xhigh` 59 and `max` 61 are the top Codex points |
| Claude Haiku 4.5 (frozen v5.0.2) `enabled` | 7 | $0.5318 | frozen W fallback; thinking on only |
| Claude Haiku 5.5 `low` / `medium` / `high` / `xhigh` / `max` | 17 / 22 / 26 / 31 / 34 | ~$0.243 / ~$0.5093 / ~$0.8798 / ~$1.378 / $2.28 | Claude W |
| Claude Sonnet 5.6 `low` / `medium` / `high` / `xhigh` / `max` | 46 / 49 / 54 / 57 / 59 | $0.56 / $0.74 / $1.42 / $2.83 / $7.89 | Claude S |
| Claude Sonnet 5.5 `low` / `medium` / `high` / `xhigh` / `max` | 23 / 28 / 38 / 46 / 52 | ~$0.6251 / ~$0.9544 / ~$2.0001 / ~$5.0024 / $12.25 | Claude S fallback, fallback-labelled |
| Claude Opus 5 (frozen v5.0.2) `max` | 44 | $11.8215 | frozen X fallback; `max` only |
| Claude Opus 5.6 `low` / `medium` / `high` / `xhigh` / `max` | 59 / 59 / 61 / 62 / 65 | $1.44 / $1.62 / $2.20 / $3.48 / $11.56 | Claude X; `max` 65 is the top Claude point and above the `xhigh` cap |
| Claude Opus 5.5 `low` / `medium` / `high` / `xhigh` / `max` | 32 / 45 / 48 / 54 / 55 | $1.16 / $2.91 / $4.17 / $7.40 / $12.22 | Claude X fallback, fallback-labelled |
| Claude Fable 5.2 `low` / `medium` / `high` / `xhigh` / `max` | 51 / 54 / 58 / 59 / 62 | ~$3.8081 / ~$4.6754 / ~$11.1622 / ~$18.2322 / $32.63 | Claude F, fallback-labelled; highest score measured, highest cost |
| Claude Fable 5.1 (frozen v5.0.2) `low` / `medium` / `high` / `xhigh` / `max` | 39 / 43 / 47 / 50 / 49 | $4.4711 / $5.5643 / $7.54 / $10.8475 / $12.994 | frozen; `max` scores below `xhigh` |

**Which numbers bind.** This table is generated from `measured` in `models/top-models.json` (Artificial
Analysis v5.1.0, observed 2026-12-20, Sonnet 5.6 and Opus 5.6 read 2026-12-22; the frozen rows are the last v5.0.2 reading, a different scale,
never to be compared with a live row). **Where prose and dataset disagree, the dataset wins** — it is
what the router reads and what `bin/model-thinking-report.mjs` renders. Scores are the displayed integer;
`$/task` is the value to four decimals, and a leading `~` marks a cost scaled from the model's headline
cost (an estimate, see "One benchmark version"). The per-level cost of a live model is therefore only as
good as that scaling; its score is the published one.

### Estimated points (cross-version bridge)

16 points of the four deprecated incumbents GPT-5.6 Luna, GPT-5.6 Terra, GPT-6 Sol and Opus 5 (`low`..`xhigh`
— four efforts each) have no published value on
Artificial Analysis v5.0.2 or v5.1. Each carries an **estimate**, not a measurement, in the model's
`estimated[effort]` map in `models/top-models.json`; `measured` is never touched. The estimates were made on the
v5.0.2 import and are not re-made: v5.1 publishes nothing for a deprecated model. The other 16 of the 32 points
the earlier registry estimated belonged to models that have since left it (see `not_listed`).

Method (same arithmetic for every point, so the numbers can be reproduced):

1. Target: model x, effort e, with a v4.3.2 score at e, no v5.0.2 score at e, and e one of x's
   `thinking.levels`.
2. Bridges: every other model y with a score in **both** versions at the **same effort name** e. The
   bridges of x's own provider when there is at least one, otherwise all of them.
3. Per bridge: `est_y = x_v4(e) / y_v4(e) × y_v5(e)` (x = 30 and y = 35 in v4.3.2, y = 10 in v5.0.2
   gives 10 × 30 / 35 = 8.57, so 9). `$/task` the same way, from the bridges that carry all three
   cost values; none gives `null`.
4. The estimate is the **median** of the `est_y` (mean of the two middle values for an even count);
   score rounded to a whole number, `$/task` to four decimals.
5. The entry records `method: "cross-version-bridge"`, `from_version`, `to_version`, the sorted
   `bridges`, `bridge_count` and the `spread` (rounded min and max of the `est_y`).

The inputs are the two committed fixtures, `tests/fixtures/aa-v4.3.2-points.json` (the previous
registry's points) and `tests/fixtures/aa-v5.0.2-research.json`, plus the registry's own `measured`
and `thinking.levels`; the estimator ran after the v5.0.2 import as its own step and is idempotent.

What an estimate may not do: it fills no `measured` cell, sets no `tier_bands` edge, moves no
incumbent or candidate tier, and is never read as a score. `tests/models/aa-bridge-estimates.test.mjs`
recomputes every value independently. The matrix (`models/model-thinking-matrix.md`) shows them as
rows with a leading `~` on score and cost. A bridge estimate rests on one assumption — that the
ratio between two models carries over from v4.3.2 to v5.0.2 — and it is a poor one at the edges: the
spread is wide where bridges disagree, and two estimated curves are non-monotonic against their
neighbours (Opus 5 `xhigh` 49 above its measured `max` 44, GPT-5.6 Luna `xhigh` 30 above its
measured `max` 24). They are kept as computed, not smoothed.

### The efficient frontier — pick by $/task, not by tier label

A config is on the **efficient frontier** if no cheaper config scores at least as high. Everything
else is *dominated* — strictly worse on both axes, never the right default.

| Frontier config | Score | $/task |
| --- | --- | --- |
| GPT-6 Luna `low` | 9 | ~$0.0091 |
| GPT-6 Luna `medium` | 16 | ~$0.075 |
| GPT-6.1 Terra `low` | 25 | ~$0.0801 |
| GPT-6.2 Sol `low` | 36 | ~$0.1447 |
| GPT-6.1 Terra `high` | 38 | ~$0.2914 |
| GPT-6.2 Sol `medium` | 48 | ~$0.3221 |
| GPT-6.2 Sol `high` | 51 | ~$0.5296 |
| GPT-6.2 Sol `xhigh` | 52 | ~$0.6847 |
| GPT-6.2 Sol `max` | 54 | $1.14 |
| Claude Opus 5.6 `low` | 59 | $1.44 |
| Claude Opus 5.6 `high` | 61 | $2.20 |
| Claude Opus 5.6 `xhigh` | 62 | $3.48 |
| Claude Opus 5.6 `max` | 65 | $11.56 |

Computed over the live (non-deprecated) incumbents, v5.1 measured scores, with costs as printed (`~` = estimated from the headline cost). Dominated, with what beats them (each ratio is `$/task` of the dominated point over the dominating one): GPT-6 Luna `none`, `high`, `xhigh` and `max` (GPT-6.1 Terra `low`, 25 @ ~$0.0801, is cheaper and stronger than the last three), GPT-6.1 Terra `none`, `medium` and `xhigh` (GPT-6.2 Sol `low`, 36 @ ~$0.1447, is 1.8x and 1.3x cheaper than Terra `none` and `medium` at a higher score; GPT-6.2 Sol `medium`, 48 @ ~$0.3221, is 1.4x cheaper than Terra `xhigh` at a higher score), GPT-6.1 Terra `max` (GPT-6.2 Sol `medium`, 48 @ ~$0.3221, is 3.4x cheaper at a higher score), GPT-6.3 Astra `low` and `medium`, every Haiku 5.5 point (GPT-6.1 Terra `low` or GPT-6.2 Sol `low` is 3.0x to 15.8x cheaper at an equal or higher score), **every Sonnet 5.5 point** (`high` 38 @ ~$2.0001 — GPT-6.1 Terra `high` is 6.9x cheaper for the same score), **every Sonnet 5.6 point** (`high` 54 @ $1.42 — GPT-6.2 Sol `max`, 54 @ $1.14, is 1.2x cheaper for the same score; `medium` 49 @ $0.74 — GPT-6.2 Sol `high`, 51 @ ~$0.5296, is 1.4x cheaper at a higher score), **every Opus 5.5 point** (`high` 48 @ $4.17 — GPT-6.2 Sol `medium` is 12.9x cheaper for the same score), **Opus 5.6 `medium`** (59 @ $1.62 — Opus 5.6 `low`, 59 @ $1.44, is 1.1x cheaper for the same score), **every GPT-6.3 Astra point** (`high` 58 @ ~$4.1806 — Opus 5.6 `low` is 2.9x cheaper at a higher score; `xhigh` 59 @ ~$4.9026, 3.4x; `max` 61 @ $8.06 — Opus 5.6 `high`, 61 @ $2.20, is 3.7x cheaper for the same score), and **every Fable 5.2 point** (`high` 58 @ ~$11.1622 — Opus 5.6 `low` is 7.8x cheaper at a higher score; `max` 62 @ $32.63 — Opus 5.6 `xhigh`, 62 @ $3.48, is 9.4x cheaper for the same score). The frozen
v5.0.2 rows (Haiku 4.5, GPT-6.1 Sol, GPT-6 / 6.2 Astra, Opus 5, Fable 5.1 …) are on another scale and are not placed on this frontier.

Read that as the default *preference* when a task is provider-flexible, and weigh it against limits
the price data cannot see:

- **The benchmark suite is not your workload.** Ratios transfer better than absolute dollars.
- **Three live Claude curves are fallback-labelled** (Sonnet 5.5, Opus 5.5, Fable 5.2). Their
  figures may include another model's work, so the size of the Claude-vs-Codex gap at S and F is less
  certain than the table makes it look. Sonnet 5.6 and Opus 5.6 carry no such label; the Claude
  frontier points above (Opus 5.6) are clean measurements, but they are one benchmark's reading
  taken on 2026-12-22 and are a day old at the time of writing.
- **Score is not reliability.** On the strict end-to-end "fully resolved" cut the ranking reorders.
- **Risk floors, retention and independence still bind** and are not priced here. A cheaper frontier
  config never overrides a risk-floor row.
- **Quota reality**: subscription windows are not per-token billing. See "Quota windows".

**Terra holds the S seat on cost.** GPT-6.1 Terra `low` and `high` are on the frontier; `medium` and `xhigh` are dominated by GPT-6.2 Sol (see the table above),
and `low`, `medium` and `high` are the Codex S T1/T2/T3 seats. **Firm — never run Terra above `high`**:
GPT-6.2 Sol `medium` (48 @ ~$0.3221) is higher-scoring than Terra `xhigh` (41 @ ~$0.4503) at less cost, and beats
Terra `max` (47 @ $1.08) at under a third of the cost; escalate the model, never the dial. GPT-6.2 Sol `low` (36 @
~$0.1447) beats Terra `medium` (34 @ ~$0.1897) on both axes and costs less than Terra `high` (38 @ ~$0.2914), so the equal-score
rule below may seat it on an S pair.

Benchmark hygiene: fallback-assisted runs are labelled as such and must not be read as clean
measurements. Where a headline number depends on fallback credit, treat that model's figure as
unmeasured rather than good.

Relative **list** cost within each provider (vs its own W tier, input price): Claude 1x / 20x / 40x /
80x; Codex 1x / 10x / 20x / 80x — the W→S jump is steep on both ladders, so keeping mechanical work on
the W model matters. Per *task*, the real spread is far narrower at the top and far wider at the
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
| T4 | very hard debugging, security, money, concurrency, migrations, architecture, critical compatibility | `xhigh` | `high` + independent second reviewer on Terra and Sol; `xhigh` on Astra |
| T5 | frontier-only; can over-think simple tasks — diminishing returns | `max` | Astra `max` only; not available on Terra or Sol |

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
the model instead. (GPT-6.2 Sol `xhigh` at 52 @ ~$0.6847 and `max` at 54 @ $1.14 are on the v5.1
frontier, one and three points above `high` (51 @ ~$0.5296); the ceiling is a policy cap, kept because a T4 seat buys
an independent second reviewer rather than a deeper dial.)

**Luna runs `xhigh` at W T3 by policy, not on cost.** On v5.1 GPT-6 Luna `xhigh` is 21 @ ~$0.1849 and `max` 24 @ $0.27;
GPT-6.1 Terra `low` (25 @ ~$0.0801) is cheaper and stronger than both. The W T3 row still names Luna `xhigh`
because it is the W model's own deepest routed setting, but the equal-score rule below does not leave it
seated at the default margin: it takes the cheapest (model, effort) scoring within 2 points of Luna `xhigh`'s 21
on a non-critical writing seat, GPT-6.1 Terra `low` (25 @ ~$0.0801, an upward swap to the S tier; the
estimated cost is why the point is flagged). `--cheapest-thinking` stays inside the tier and answers Luna `high`
(19 @ ~$0.1295 estimated, two points under `xhigh`). No shipped flow phase maps to W T3, so the `dispatch` CLI does not
print this swap; it is what `equalScoreSwap` returns for that pair on the Codex ladder.
Escalate to S when the task needs **capacity** — judgment, cross-file scope, ambiguity, context
beyond what a small model holds — not merely more reasoning depth. **Astra is exempt from the Codex
ceiling** because it is the F tier and F needs a T4/T5 expression: `high` (default F), `xhigh`
(F T4), `max` (F T5, essentially never: 61 @ $8.06 against `xhigh` 59 @ ~$4.9026, two points for 1.6x the cost).
GPT-6.3 Astra
`low`/`medium` are dominated by GPT-6.2 Sol and are not a substitute for Sol on X work.

### Thinking strategy per model (non-incumbent)

Defaults below are starting policies, not proven optima for any consuming project. They apply only
when the model and its control are exposed by the active runtime. None of them replaces a critical
reviewer on benchmark score alone. Unknown data retention or endpoint eligibility blocks sending
sensitive material there.

| Model ($ in/out per MTok) | Tier (best score) | Scored points (score @ $/task; `~` = cost estimated) | Notes |
| --- | --- | --- | --- |
| Grok 4.7 ($2/$6) | W (34) | `low` 28 @ ~$5.5989, `high` 33 @ ~$11.8476, `xhigh` 34 @ $14.89 | `medium` unscored (not cheap, unmeasured); 500K ctx; $4/$12 above 200K; control: reasoning_effort |
| MiMo V2.6 Pro ($0.435/$0.87) | W (27) | `default` 27 @ $0.32 | 1M ctx; control: provider-default |
| Gemini 4 Carbon ($4/$20) | F (55) | `low` 50 @ ~$8.1545, `medium` 53 @ ~$7.4728, `high` 55 @ $8.8 | 1.05M ctx; control: provider-default |
| Gemini 4 Neon ($3/$15) | F (59) | `low` 39 @ ~$1.029, `medium` 51 @ ~$2.2223, `high` 57 @ ~$4.3671, `xhigh` 59 @ $7.52 | 1.05M ctx; control: provider-default |
| Gemini 4 Hydrogen ($1.5/$7.5) | X (50) | `low` 22 @ ~$0.4197, `medium` 36 @ ~$0.9116, `high` 47 @ ~$2.1399, `xhigh` 50 @ $3.61 | 1.05M ctx; control: provider-default |
| GLM 5.3 Flash ($0.15/$0.5) | W (26) | `max` 26 @ $0.81 | `low`, `high` unscored (not cheap, unmeasured); 1M ctx; control: provider-default |
| DeepSeek V4.1 Flash ($0.3/$1.2) | S (38) | `high` 36 @ ~$0.735, `max` 38 @ $0.97 | `low` unscored (not cheap, unmeasured); 1M ctx; control: provider-default |
| Qwen4 Max ($1.5/$4.5) | S (39) | `xhigh` 39 @ $3.72 | `low`, `high` unscored (not cheap, unmeasured); 1M ctx; control: provider-default |
| GLM 5.4 ($1.4/$4.4) | S (37) | `low` 27 @ ~$3.5349, `max` 37 @ $6.62 | `high` unscored (not cheap, unmeasured); 1M ctx; control: provider-default |
| Kimi K3.1 Pro ($2/$10) | S (43) | `max` 43 @ $4.59 | `low`, `high` unscored (not cheap, unmeasured); 1.05M ctx; control: provider-default |
| MiniMax M4 ($0.8/$3.1) | S (43) | `low` 37 @ no cost, `max` 43 @ $1.91 | `medium`, `high`, `xhigh` unscored (not cheap, unmeasured); 1M ctx; control: provider-default |
| Gemini Helium ($1.5/$7.5) | F (55) | `minimal` 21 @ no cost, `low` 25 @ ~$0.4809, `medium` 40 @ ~$1.0413, `high` 50 @ ~$2.2297, `xhigh` 55 @ $3.8 | 1M ctx; control: provider-default |
| Mistral 5 Flash ($0.21/$0.6) | S (37) | `max` 37 @ $0.99 | 1M ctx; control: provider-default |
| Mistral 5 Nano ($0.1/$0.3) | W (33) | `max` 33 @ $0.56 | 1M ctx; control: provider-default |
| Tencent Hy4 ($0.83/$2.5) | W (32) | `default` 32 @ $1.19 | 1M ctx; control: provider-default |
| Amazon Ergo ($1/$3) | S (35) | `default` 35 @ $2.12 | 1M ctx; control: provider-default |
| Muse Wonder ($4/$20) | S (40) | `high` 36 @ no cost, `max` 40 @ $7.83 | 1M ctx; control: provider-default |
| Muse Ember 1.1 ($0.07/$0.35) | S (37) | `max` 37 @ $0.0882 | 1M ctx; control: provider-default |

Every row is a candidate: it holds no ladder seat, ranks only with `--include-candidates` or an inventory that
exposes it, and never takes an independent-review seat. A single published point (a `default` or `max`) is not
evidence to default to that setting: confirm the control, and evaluate lower settings on noncritical, checkable
work first. Do not send an invented effort enum for a `provider-default` control. Two scored candidate points are not matched by a live incumbent point that is no dearer and scores at least as high:
Muse Ember 1.1 `max` (37 @ $0.0882) and Gemini Helium `xhigh` (55 @ $3.8); every other one is. Step 5 (36 @ $1.93, an unlabelled variant) sits in `candidates`
and is unpromoted. The Gemini 4 models and Grok 4.7 were previously unrated; they are now candidates placed by the bands.

An effort label from a benchmark table is not automatically a valid API parameter, and a per-agent
effort field in an IDE is not the same capability as the API's thinking budget controls. Where a
model publishes a sparser curve than the thinking level asks for, the router substitutes that model's
cheapest published setting at or above the request and labels the substitution — it never invents an
enum, and it never silently drops to a shallower one.

### Equal score, cheaper seat

Equal score is not a reason to pay more. When a lower model at higher thinking scores the same as, or
within `margin` points of, a higher model at lower thinking, dispatch takes the cheaper (model,
effort) across the tiers W < S < X < F and in either direction. A measured seat may be replaced by an
estimated candidate on a non-critical writing seat (the row is marked `~` / `(estimated)`); a review or
critical seat takes only a measured one (see "Review seats" and "Estimated points" below). The **bar**
is the measured score (the estimated score, where the mapped seat is an estimated point) of the seat
the router already maps for the pair, after the risk floors;
a seat qualifies when it is strictly cheaper per task and scores at least `bar - margin`, or when it costs the same (within
1% of the mapped seat's `$/task`) and scores strictly above the bar: a slightly better score at the same price
(the line says `same price, higher score` and saves $0; `--score-margin off` switches this off too). The lowest cost wins, then the
higher score, then the lower model key. `margin` is 2 points by default; `--score-margin <n|off>`
(`route.mjs`, `dispatch`) sets it, `0` takes exact ties only and `off` switches the rule off. A
mapped seat with no measured or estimated score has no bar, so it is kept and the reason line says so.

The rule never loosens a floor or a filter. It keeps everything `rankModels` enforces: provider and
harness, inventory exposure and listed efforts, `caps.max_effort`, `requires_explicit_flag`, a null
resolution for the pair, candidate admission; a deprecated model and one with no tier are skipped.

- **Task fit.** Equal score is not equal fit: small models fit bounded, well-defined work, larger
  ones nuanced or domain-heavy work. A **downward** swap (to a tier below the mapped one) is made
  only when the complexity is SIMPLE or MODERATE and the phase is not a judgment phase (the advisor's
  decision phases, plus every review, re-review and challenge phase of the flow matrix). An upward or
  same-tier swap needs no fit check. A refused downward swap leaves the next same-or-higher-tier
  qualifier in play, and the reason line says the swap was kept for task fit. The fit reads the
  complexity the phase is seated at: a phase complexity does not raise (`read_only_phases`,
  `mechanical_phases`, the `explore` phase) is bounded work whatever the task's complexity, so on a
  COMPLEX or CRITICAL task it is judged as MODERATE. Judgment phases and review seats are unchanged, and
  every floor still sets the mapped seat first.
- **W tier.** A W model replaces a higher seat only outside the strict-risk areas (the `risk_floors` rows
  with `independent_review`); review and critical seats never move a tier down.
- **Review seats.** A review seat (a review or challenge phase, an independent-review dispatch, a
  T4/T5 pair, the review floor's seat) takes only a model at the mapped tier or higher: never a
  candidate, never a free or gateway variant, never an unmeasured model.
- **Reviewer independence.** A review seat is seated on a model other than the one that wrote in the same run. Every
  surface (`route`, `buildShardRouting` and the plan ledger, `estimateFlow`, `dispatch` through `route`) reads the seat's
  **review context** from one call (`reviewContext`, lib/router.mjs) and from nothing else: the review flag (one rule,
  `reviewSeatOf` in lib/roles.mjs, which `classify` shares: a phase gated by a review or a challenge, a review floor, a
  reviewer role, or no role and a phase that seats reviewers only, such as `re_review`), the writer's registry key, its effort, whether it wrote in a mechanical phase, and the harness. The
  writer, on a review seat only: the named one (`--writer-model`), else the run ledger's last dispatch in a writing
  phase (`writing_phases`), else its last dispatch in a mechanical phase (`mechanical_phases`, flagged mechanical).
  `estimateFlow` feeds its simulated phases as that ledger, so a flow estimate and a live dispatch apply one rule;
  `dispatch` passes the run's dispatches (`route --ledger`) and the harness and decides nothing itself. `--json` output
  carries the context as `review_context` (route, a shard's routing, each `estimateFlow` phase). The writer's name
  resolves from a registry key, an id a registry model records or an alias of the named harness's own alias table
  (Codex, OpenCode and Kilo have none, and with no harness named no alias resolves); a name that resolves nowhere is
  refused (exit 1 in `route` and `dispatch`, an error in `estimateFlow`) and never makes an independence claim. One pool, one predicate, one order decide the seat (`equalScoreDecision`, lib/router.mjs):
  - **The pool** is every measurable (model, effort) the ranking filters let through, the mapped seat among them.
  - **The predicate** (`admits`) takes a row when it is measured (an estimated point never takes a review seat), of
    another model than the writer's, or the writer's own model at a strictly higher thinking level than the writer's
    (a second pass, below), scores at least the bar in force, costs at most 2x the mapped seat
    (`REVIEW_INDEPENDENCE_COST_FACTOR`; 2.4x for the writer's own model, `review_seat.same_model_cost_factor`), and is not barred: a review seat
    never moves a tier down (a W-tier row is a tier down from every higher seat). Tier F (below an F pair) has its own rule, below.
  - **The review bar** (`reviewBar`), the over-writer bar, is the writer's measured score plus `REVIEW_OVER_WRITER_POINTS` (3) on SIMPLE or
    MODERATE work outside the strict-risk areas, with no T4/T5 pair, no independent-review rule and a writer that did not
    write in a mechanical phase (`mechanical_phases`, such as REFACTOR's `mechanical_steps`); on a T3 pair it is never
    below the mapped seat's score (it may rise, never fall). Everywhere else, and with the writer's effort or its score
    unknown, it is the mapped seat's score. **When no row clears the over-writer bar** and that bar is above the mapped
    seat's score, the pool is settled again at the mapped seat's score: its first row takes the seat with status
    `below_bar` (independent of the writer, below the writer + 3). Worked example (`route --task FEATURE --phase review --harness claude --complexity MODERATE --writer-model claude-sonnet-5-6 --writer-effort medium`): the writer is Sonnet 5.6 `medium` (49), so the over-writer bar is 52; the pair is S T3, where the bar never falls below the mapped seat's score, Sonnet 5.6 `high` (54 @ $1.42, ceiling 2x = $2.84). The first other-model row at or above 54 within that ceiling is Opus 5.6 `low` (59 @ $1.44), which takes the seat. With writer effort `high` (54) the bar is 57 and the same row clears it.
  - **The order** (`order`): first the rows that cost at most the mapped seat (within the 1% same-price share), by price;
    with a writer, a price within 1% of the mapped one counts as the mapped one (with none, the real cost orders, as the
    equal-score rule always did); then the dearer rows, by score per dollar, best first; at each step a different provider
    than the writer's first, then the higher score, then the model key, then the effort. One boundary rule decides every
    "within 1%" (`sameCost`, `atMostSame` in lib/router.mjs).
  - **Tier F.** A frontier row that costs no more than the reference (the first admitted non-F row, else the mapped seat;
    within the same-price share) and scores strictly higher costs nothing extra and beats the reference (recorded as an
    equal-score seat with that reference as its evidence), but it is frontier work like any other: it is admitted only with
    room under the cap, and it counts against it. Any other frontier row is a paid step-up on a normal task: admitted only
    with room under the cap (`frontierRoom`; `--frontier-spent` says there is none; `--frontier <count>/<total>` passes the
    run's count and window, read by the budget's own rule `frontierRoomFor`) and no admitted non-F row, and it counts
    against the cap. With the cap spent both are refused and the seat stays on the non-F row, else the mapped seat. Every
    surface counts a dispatch by one predicate, `countsAgainstFrontier` (lib/router.mjs: charged on tier F and of a kind
    other than `advisor`), on the ledger kind `seatKind` names. Advisor dispatches stay outside the cap.
  - **The seat** is the first admitted row of another model at the over-writer bar (a free F, else the first non-F row,
    else a paid F), else the first row of the writer's model at a strictly higher effort at that bar, else the first
    admitted row of another model at the mapped seat's score, else the writer's model at a higher effort there, else the mapped seat. Everything said about it is read off that
    row alone: `none` and the fixed line `review independence: none within the ceiling` exactly when its model is the
    writer's at the writer's effort or lower (no other model, and no higher thinking level of the writer's model,
    clears the bar within the ceiling); `effort` when it is the writer's own model at a strictly higher effort: review
    independence does not require another model, the same model at a higher thinking level is enough, and it is taken
    only when no other model clears the bar (so a different model wins whenever one fits); `unmet` (the line says why the predicate does
    not admit it) when it is the mapped seat of another model that is not admitted; `below_bar` when it was taken at the
    mapped seat's score; else `met` (at most the mapped cost) or `relaxed` (dearer, within 2x).
    With no resolved writer nothing is said about independence and the equal-score rule alone decides.
  The line is said on every path that keeps the seat too: with the rule off (`--score-margin off`) and on an unmeasured
  or unpriced mapped seat, a seat on the writer's model carries it, and no other seat does.
  `estimateFlow` phases report `score`, `review_bar`, `review_independence`, `review_frontier`, `review_context` and the
  dispatches the phase adds to the ledger (`ledger_entries`). Passed the run's frontier count and window size
  (`frontier: { count, total }`), `estimateFlow` counts each paid tier F pick against the cap as it goes, so a later seat
  sees the cap the earlier ones spent. The brief's `why:` carries the line. `estimateFlow` prices a phase that seats reviewers only (`re_review`, the challenge) as a
  review seat, as dispatch does for the reviewer role, so the same bar and the same order apply to it.
- **SIMPLE lowers a bounded writing seat.** `classify` lowers the pair one thinking level for SIMPLE work on a phase in
  `writing_phases` that is not a judgment phase, not a review seat and not escalated (no step-up, no review streak, no
  cost profile, no declared risk above `low`). It never goes below the area's implementation floor, nor where the lowered seat's measured score
  would fall below the W T0-T1 seat's; both seats are the ones this runtime can take (the inventory's when one is
  passed, else the ladder's), so an inventory with nothing measured at the lowered pair keeps the pair. The equal-score
  swap then runs against the lowered pair's bar. MODERATE is unchanged.
- **Estimated points.** A (model, effort) with no measured score but an `estimated` point (see "Estimated
  points" above) is a usable seat on a non-critical seat: the row carries the estimate's score and
  `$/task`, `estimated: true` and a cap note that names the bridge models, and the equal-score line
  says the seat is estimated. It may be a swap candidate only on a non-critical seat and only with a
  cost; an estimated mapped seat still gives the bar, and the line says the bar is estimated. A
  critical seat (review seat, independent review, T4/T5) treats an estimated row as unmeasured, even
  when the model has measured points elsewhere: a measured row ranks first, the estimated one is seated
  only when no measured model is available, and a successor on an estimate is never promoted above its
  measured predecessor, because a bridge estimate is not evidence enough to hold the seat that checks
  the work. An estimate never dominates a measured point, and `--cheapest-thinking` takes no bridged
  score: it reads measured scores only, and it keeps a measured point whose `$/task` is carried (`usd_estimated`)
  and marks the figure `estimated` (the pick, the baseline and the saving derived from either).
  `estimateFlow` marks such a phase `estimated: true`, keeps its figure and leaves it out of the total,
  the mean and the cost-band check; the CLIs print it with a `~` and the word `estimated`.

`buildShardRouting` applies the rule to the implementation seat and to the review seat;
`model_requested` and `pair` stay what the matrix named, `model_effective` is the swapped seat, and
`selection_reason` carries an `equal-score` line with both models, scores and costs. `estimateFlow`
reports `tier_histogram` (by mapped pair tier) and `picked_tier_histogram` (by the tier of the model each dispatch is
seated on), and applies the same rule per phase, so the estimate prices what dispatch will run, and the `dispatch`
brief always carries an `equal-score` line (swap, none, or off). A swap onto the frontier tier from a
pair routed below it is paid frontier work: it is written as
ledger kind `equal-score` (with the replaced seat and the saving on the line; a same-price swap carries
`--saves 0 --score-gain <points>`), and it counts against the 10% frontier cap, in the count the cap and the
exploration headroom read, so it uses up room like any other frontier seat. A spent cap refuses the swap and
the mapped seat is kept. Only the advisor stays outside the cap. Real
dispatch, `--dry-run` and `route` give the same seat for the same cap state. A pair routed on the
frontier tier itself is a genuine frontier seat and the cap counts and refuses it the same way.
`--cheapest-thinking` is a separate
advisory that stays inside one tier; the `equal-score` line is what dispatch applies.

### Candidate alternatives and admission

The measured alternatives above are **in the matrix**, not in a footnote: `models/top-models.json`
carries 37 entries — 19 seated on a provider ladder (the current seat-holders and the models they succeeded, nine of
them deprecated and frozen as fallbacks) and 18 measured candidates (`admission: "candidate"`), plus one entry in
`candidates` (a model with no measured reading yet), never routed; the `watchlist` holds five unscored entries. A candidate's `tier` is not a ladder seat; it is a placement from `tier_bands`,
read off the best measured Artificial Analysis v5.1.0 score:

| Band | Score | Candidates placed there |
| --- | --- | --- |
| W | ≤ 34 | Grok 4.7 (34), MiMo V2.6 Pro (27), GLM 5.3 Flash (26), Mistral 5 Nano (33), Tencent Hy4 (32) |
| S | 35–44 | DeepSeek V4.1 Flash (38), Qwen4 Max (39), GLM 5.4 (37), Kimi K3.1 Pro (43), MiniMax M4 (43), Mistral 5 Flash (37), Amazon Ergo (35), Muse Wonder (40), Muse Ember 1.1 (37) |
| X | 45–54 | Gemini 4 Hydrogen (50) |
| F | ≥ 55 | Gemini 4 Carbon (55), Gemini 4 Neon (59), Gemini Helium (55) |

The bands were calibrated on the incumbents' measured v5.1.0 range before Opus 5.6 and Sonnet 5.6 were measured (Haiku 5.5 tops W at 34; the X seats
sat 45–54 — Opus 5.5 `medium`–`xhigh` and GPT-6.2 Sol `medium`–`max`; S is what lies between, 35–44; F starts at
55, where GPT-6.3 Astra, Fable 5.2, Sonnet 5.6 (from `xhigh`) and Opus 5.6 (every effort) reach). They are built from measured v5.1.0 scores
only; an estimated point (`estimated`, or a `usd_estimated` cost) never sets an edge or moves a tier. They place
candidates only.
**An incumbent's tier is its seat on its own provider ladder and is never re-derived from a score**
— the ladders overlap on v5.1, which is why GPT-6.1 Terra `max` (47), Sonnet 5.5 `max` (52), Opus 5.5 `max` (55), Sonnet 5.6 `xhigh` (57) and `max` (59), Opus 5.6 (59 to 65 across its efforts),
GPT-6 Sol `max` (44), Opus 5 `max` (44), GPT-5.6 Terra `max` (32) and Fable 5.1 (best 50, frozen) sit outside their own band without moving tier.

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
   where it does not. Each row carries `thinking_cost_index` (100 = a fixed $0.50/task; no model is pinned to it) and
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
   points of the incumbent config for that pair. On `W T3` that is Luna `high` (19 @ ~$0.1295 estimated, two
   points under `xhigh`). On `S T3` without candidates it is GPT-6.1 Terra `high` (38 @ ~$0.2914 estimated);
   with candidates (`--include-candidates`) it is the candidate Muse Ember 1.1 `max` (37 @ $0.0882, published),
   one point lower at under a third of the cost.

None of this overrides a risk floor, a retention constraint or reviewer independence. A candidate
that is cheaper *and* higher-scoring than the incumbent still does not get a money, auth, migration
or concurrency review seat, because score is not reliability and none of these models has verified
data-retention or endpoint-eligibility terms. Never send secrets, PII, production tokens or
credential-bearing code to one.

### Provenance of the flow cost grid

The flow cost comparison compares `estimateFlow` output across provider × task type × complexity (`node bin/route.mjs --task <TYPE> --flow --provider <anthropic|openai> --complexity <LEVEL> --json`, field `est_total_usd`). Artificial Analysis v5.1 re-priced the Claude configs, so Claude flow totals moved with the registry refresh. Figures quoted anywhere come from that command run on the registry at that date; a number no repo command reproduces is not claimed.

## Tier × thinking resolution table

Concrete pairs used throughout the matrices below. "S T3" always means the Claude and Codex cells of
this row.

| Pair | Claude | Claude $ in/out | Codex | Codex $ in/out |
| --- | --- | --- | --- | --- |
| W T0–T1 | Haiku 5.5 `low` (fallback Haiku 4.5, thinking off) | $0.10 / $0.50 | GPT-6 Luna `low` | $0.10 / $0.50 |
| W T2 | Haiku 5.5 `medium` (fallback Haiku 4.5, small budget) | $0.10 / $0.50 | GPT-6 Luna `medium` | $0.10 / $0.50 |
| W T3 | — (escalate to S; no headroom) | — | GPT-6 Luna `xhigh` (default) / `max` | $0.10 / $0.50 (~$0.1849 / $0.27 per task) |
| S T1 | Sonnet 5.6 `low` | $2 / $10 | GPT-6.1 Terra `low` | $1 / $5 |
| S T2 | Sonnet 5.6 `medium` | $2 / $10 | GPT-6.1 Terra `medium` | $1 / $5 |
| S T3 | Sonnet 5.6 `high` | $2 / $10 | GPT-6.1 Terra `high` | $1 / $5 |
| X T2 | Opus 5.6 `medium` | $4 / $20 | GPT-6.2 Sol `medium` | $2 / $10 |
| X T3 | Opus 5.6 `medium` | $4 / $20 | GPT-6.2 Sol `high` | $2 / $10 |
| X T4 | Opus 5.6 `xhigh` | $4 / $20 | GPT-6.2 Sol `high` + independent GPT-6.2 Sol `high` reviewer | 2x ($2 / $10) |
| F T3 | Fable 5.2 `high` | $8 / $40 | GPT-6.3 Astra `high` | $8 / $40 |
| F T4 | Fable 5.2 `xhigh` | $8 / $40 | GPT-6.3 Astra `xhigh` | $8 / $40 |
| F T5 | Fable 5.2 `max` (essentially never); the deprecated Fable 5.1 only under the ≤2% cap | $8 / $40 | GPT-6.3 Astra `max` (essentially never) | $8 / $40 |

Prices per MTok; thinking level does not change the unit price, but higher levels emit more
(billed-as-output) thinking tokens — same rate, more tokens. These cells are the seat-holders in
the seats derived from `models/top-models.json` (`lib/seats.mjs`: the head of the `supersedes` chain on a ladder and tier, at the effort of the pair's thinking level); where a matrix further down still says "Sonnet",
"Opus", "Fable", "Terra", "Sol" or "Astra", read it as the current seat of that tier on that ladder.
Every seat-holder above is measured on v5.1 at the effort its row names (a cost scaled from the headline is flagged `~`), so the same model holds
the review and independent-review seat of its row; the derived seat is the one seat of every pair. The equal-score
rule may still seat a cheaper measured (model, effort) at dispatch. A harness with neither ladder
uses the inventory ladder instead ("Discovery before dispatch").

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
Claude: Haiku 5.5 low → Sonnet 5.6 low → Sonnet 5.6 medium → Sonnet 5.6 high → Opus 5.6 high → Opus 5.6 xhigh → Fable 5.2 high → Fable 5.2 xhigh → max → Fable 5.1 (deprecated; ≤2% cap, explicit only)
Codex:  GPT-6 Luna low → medium → xhigh → max → GPT-6.1 Terra low → medium → high → GPT-6.2 Sol high → GPT-6.2 Sol high + independent GPT-6.2 Sol high reviewer → GPT-6.3 Astra high → xhigh → max (essentially never)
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
*GPT-6.2 Sol high + an independent GPT-6.2 Sol high reviewer* (different agent, no shared history) —
that pairing is a risk-floor rule, not a capability workaround, and Astra does not replace it. Both
seats are the measured model (GPT-6.2 Sol `high`, 51 @ ~$0.5296 on v5.1). T5 exists only as
GPT-6.3 Astra `max` and is essentially never correct; narrow the task instead.

**F on Codex**: dispatch GPT-6.3 Astra at `high` (default F), at `xhigh` (F T4, hardest case) or at
`max` (essentially never) — one agent, exactly like the Claude F seat (Fable 5.2 at `high`, `xhigh`
or `max`). The old decomposition workaround is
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
permission profile is not RW keeps S T3 (`non_writing`) in any phase or none. The X T3 choice rests on this: in [the model comparison](../models/model-thinking-matrix.md), Opus 5.6 `medium`
scores 59 at $1.62 per task against 54 at $1.42 for Sonnet 5.6 `high` (both costs are published measurements).

**Project risk-floor rows in the consuming project's `## Orchestration bindings (project)` section
override these upward, never downward.**

### Cheap-seat exemptions

`cheap_seat_exemptions` in `registries/routing-matrix.json` lists the seats that keep their phase's own pair even under a risk area: the INCIDENT evidence seat of the production telemetry collector, which only reads logs, metrics and traces and decides nothing, and the FEATURE mechanical step under an area whose implementation floor is S T2 or lower (api-crud). An entry matches a seat by task type, phase and, when it names one, role, and `max_implementation_floor` limits it to areas at or below that floor. Every other seat keeps its floor, including the INCIDENT specialist, synthesis, fix, verify and review seats under payments, the read-only tracer, and mechanical work under payments, auth, security and business-logic.

## Agent defaults

| Agent role | Pair | Claude | Codex |
| --- | --- | --- | --- |
| explore, route-data-flow-tracer, production-telemetry-collector | W T0–T1 | Haiku, thinking off | Luna `low` |
| test-engineer, code-simplifier, backend-fixer (standard), frontend-fixer (standard), code-reviewer (default), general | S T2 | Sonnet `medium` | Terra `medium` |
| db-migration-author, adversarial-skeptic, frontend-specialist | S T3 | Sonnet `high` | Terra `high` |
| db-concurrency-specialist | X T3 | Opus `medium` | Sol `high` |
| provider-webhook-specialist | X T2 (T3 on broken signatures/idempotency) | Opus `medium`/`high` | Sol `medium`/`high` |
| advisor | F T3 — consulted at a decision point only, outside the 10% frontier cap ([learning](learning.md)) | Fable `high` | Astra `high` |
| orchestrator / planning | S T3 default; X T3–T4 when complex; F only frontier | Sonnet high; Opus high/xhigh; Fable high | Terra high; Sol high for high-risk cross-system work; Astra high for frontier planning |

## Flow matrix (task segments)

| Flow | Segment | Pair | Claude | Codex |
| --- | --- | --- | --- | --- |
| INVESTIGATION | evidence collection (tracer, telemetry, explore) | W T0–T1 | Haiku | Luna low |
| | evidence synthesis | S T2; X T3 if complex | Sonnet medium; Opus medium | Terra medium; Sol high |
| | adversarial-skeptic | S T3 | Sonnet high | Terra high |
| FEATURE | plan / design | S T3; X T3–T4 complex; F T4 frontier | Sonnet high; Opus high/xhigh; Fable xhigh | Terra high; Sol high (+2nd Sol at T4); Astra xhigh |
| | TDD (test-engineer) | S T2 | Sonnet medium | Terra medium |
| | standard implementation (API CRUD / UI components) | S T2 | Sonnet medium | Terra medium |
| | money/security implementation | X T3 | Opus medium | Sol high |
| | mechanical subtasks | W T0–T1 | Haiku | Luna low |
| | review | S T3; risk floors override upward | Sonnet high | Terra high |
| | re-review (verify fixes landed) | S T1 | Sonnet low | Terra low |
| BUG_FIX | reproduce / evidence | W/S T0–T1 | Haiku/Sonnet low | Luna low/Terra low |
| | hypothesis (logic) | S T3 | Sonnet high | Terra high |
| | hypothesis money/concurrency/security | X T3–T4 | Opus high/xhigh | Sol high (+2nd Sol at T4) |
| | standard fix | S T2 | Sonnet medium | Terra medium |
| | money/concurrency/security fix | X T3 | Opus medium | Sol high |
| | regression test | S T2 | Sonnet medium | Terra medium |
| REFACTOR | analysis + incremental plan | S T2 | Sonnet medium | Terra medium |
| | mechanical steps (moves, scoped extractions) | W T0 | Haiku | Luna low |
| | refactor in money areas | S T3 impl + X T4 review | Sonnet high → Opus xhigh | Terra high → Sol high + 2nd Sol high |
| DEPLOY | pre-checks, smoke | W T0 | Haiku | Luna low |
| | soak / telemetry interpretation | S T2 | Sonnet medium | Terra medium |
| CONFIG | standard config change | S T2 | Sonnet medium | Terra medium |
| | DB migration (migration + provenance) | S T3; X T3 under the `schema-migration` floor | Sonnet high; Opus medium | Terra high; Sol high |
| | migration on money tables | X T3 impl + X T4 review | Opus medium → Opus xhigh | Sol high → Sol high + 2nd Sol high |
| REVIEW | default review | S T2–T3 | Sonnet medium/high | Terra medium/high |
| | money/security diff review | X T4 | Opus xhigh | Sol high + 2nd Sol high |
| RESEARCH | source collection | W T0–T1 | Haiku | Luna low |
| | synthesis + corroboration | S T2–T3 | Sonnet medium/high | Terra medium/high |
| OPS | pre-check (read the state) | W T0–T1 | Haiku | Luna low |
| | change (config, service, host) | S T2 | Sonnet medium | Terra medium |
| | verify (a command after the last change) | W T0–T1 | Haiku | Luna low |
| INCIDENT | evidence | 4x W/S T1–T2 + S log specialist + S DB/runtime specialist | Haiku/Sonnet + Sonnet + Sonnet | Luna/Terra + Terra + Terra |
| | synthesis | X T3; F T3 only if X finds no solid hypothesis | Opus medium; Fable high | Sol high; Astra high |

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
- **Which F**: provider-flexible F work goes to the cheapest frontier config (GPT-6.3 Astra
  `high`, 58 @ ~$4.1806) — the same displayed score as Fable 5.2 `high` (58 @ ~$11.1622, fallback-labelled)
  at 2.7x less per task (both costs are scaled from each model's headline cost, not measured). Choose Fable 5.2 instead when
  the flow is single-provider Claude, when the working set is large enough that long-context
  repricing is a risk, or when the task touches anything the other model's unverified retention
  terms make unwise. Choose Fable 5.1 only under its cap (it is deprecated).
- **F is capped at 10% of dispatches, counted from what the orchestrator declares.** Run
  `llm-orchestrator budget spend` before every dispatch: it checks the cap and writes the ledger
  line in one locked step, and refuses a frontier dispatch past 10% of the rolling window. Inside
  that cap, at most 3% may be exploratory upgrades of small tasks. No hook sees which model a
  harness ran, so an orchestrator that never calls the CLI is not capped; the rule binds the
  orchestrator, and the CLI makes it checkable. A cheaper (or same-price, higher-score) equal-score swap onto F (ledger kind
  `equal-score`) is paid frontier work: it counts against the cap, and a spent cap refuses it and keeps the mapped
  seat; it is valid only on F and only with the evidence of the swap. The advisor stays outside the cap. See [learning](learning.md).
- **Spend the cap on decisions, not on whole tasks.** F is consulted as an advisor at a plan,
  design, hypothesis or synthesis decision; the routed tier does the work. Each consult leaves a
  strategy card, so the same class of task does not need F again.
- **The cap belongs to cheap F first.** The expensive frontier configs stay rare inside it.
- **The guardrail is $/task, not the tier label.** Cheap F invites over-escalation; what stops it is
  the flow's mean cost per task. F for a rename is still waste, just waste that hides better.
- **Fable 5.1 cap**: never a default at any tier (deprecated, frozen fallback); only on explicit user request or after a
  documented default-F F-T4 failure. If it exceeds 2% of dispatches in a flow, the routing is wrong.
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
| `model_requested` | What the derived seat names for this pair on this ladder |
| `effort_requested` | The effort that seat names |
| `model_effective` | What the runtime actually accepted; `null` when the shard is blocked |
| `effort_effective` | The effort the runtime actually accepted |
| `review_floor` | The minimum review pair this shard's risk imposes, or `null` |
| `independent_review` | Whether a separate reviewer with no forked history is required |
| `selection_reason` | Why this pair and this model — never "complex task" |
| `inventory_revision` | Which inventory reading the choice was made against |
| `price_source` | Dated provenance: the benchmark snapshot behind the `$/task` figure and, when a model was chosen, the page and date its list price was read from (`…; list price <url> as of <date>`) |
| `est_usd_per_task` | Measured cost for the effective config, or `null` when unmeasured |

A plan seats every shard at the flow's complexity, as `estimateFlow` seats the phase: one source,
the plan's `complexity` (a shard may name its own), read once in its canonical spelling
(`planDefaults`), raises the pair through `classify` (a phase the matrix keeps from rising stays),
sets the equal-score decision and the fan-out minimum (`fan_out_min`, from `classify`). The flow's
`area` and `risk` and the dispatch terms (`profile`, `cheapReadOnly`, `stepUp`, `reviewStreak`,
`reviewThresholds`) reach every shard the same way. The plan's reference estimate (`flow_estimate`)
is priced on the plan's floors: the dearest area and the highest risk among the flow and its shards.
Each input is read once, the same way on every surface (`classify` holds the defaults): the harness in its one spelling
(`claude-code`, `Claude` are claude; `readHarness` refuses an unknown name with `Unknown harness`, while `classify`
called on its own keeps an unknown name as given and seats no hard-coded ladder for it), the review-streak thresholds
from `registries/learning.json` `review_streak` when none are passed (read again when the file changes; a null
`reviewThresholds` means that default, it does not turn escalation off), a step-up from any truthy value, the fan-out
minimum from the matrix's `fan_out_minimum`. A shard's writer is one pair, model and effort: the shard's own when it
names a model, else the plan's; a shard that names only `writer_effort` gives the effort that writer (the plan's or the
ledger's) ran at, as `route --writer-effort` does without `--writer-model`. The plan's frontier window counts exactly
what `budget spend` records: one line per shard, no minimum, no pad and no phase rounding; `rerouteRemaining` adds
only its pending shards, since the frontier it receives is the budget's live status and already holds the shards that
ran. The fan-out minimum is assumed by the estimate: `estimateFlow` prices every parallel phase at that many
dispatches, and a plan with fewer shards on such a phase warns `phase P has N shards` (`shard` when N is 1), `below the fan-out minimum M:
the estimate assumes M; the plan and the budget record N`. The flow ledger says which basis each figure uses
(`count_basis`): its dispatches, histogram and totals one per shard, `flow_estimate` the fan-out minimum. The two agree
where every parallel phase has exactly the fan-out minimum of shards; above or below it the plan, not the estimate,
matches the budget and `route --ledger --frontier`. Every shard is
seated at the ledger and the frontier window of every shard routed before it, in spend order (a shard of the same phase
included), as `dispatch` routes it after the spend of the one before; `estimateFlow` decides every dispatch of a phase
the same way, one at a time: one seat decision at the ledger and window the dispatches before it left, then that
dispatch is charged and its ledger entry written before the next is decided. Consecutive dispatches on one seat (role,
pair, model, effort, frontier) fold into one `role_groups` entry, so the groups expanded in order (each repeated
`dispatches` times) are the plan's shards of that phase in order, a mixed phase's roles taken in turn; at exactly the
fan-out minimum the plan of those shards equals the estimate dispatch by dispatch, and the window after both. The
estimate models neither an exploratory upgrade nor a review-streak escalation the learning step or the run decides at
dispatch time: it prices the routed seats. One function decides every seat (`seatDecision`): a phase whose review floor seats no model
is blocked on every surface with `no eligible review model`; a blocked seat describes no seat (no model, effort, cost or
ledger entry); the estimate ranks the review floor's seat but does not add its price.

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
sanity check on classification. A healthy flow lands around **$0.56–1.00 mean $/task** on the Claude ladder (AA v5.1 costs, 22 Dec): mostly the W
model for collection and mechanical work, the X model for the bulk of building and reviewing, and the
cheap frontier config on the genuinely hard decisions, never above 10% of dispatches. Above ~$1.42 the router is escalating work a
cheaper tier would have solved; below ~$0.35 mechanical models are probably being run on tasks that
need judgment, and the reworks are hiding in the wall-clock.

**The band is derived, never hand-set.** `cost_discipline.calibration` in `registries/routing-matrix.json` is the rule: the
basket is the MODERATE FEATURE, BUG_FIX and REFACTOR flows with no area and the score margin off, priced on the ladder's
calibration harness; the band is the basket mean times the multiples (too cheap 0.5, healthy 0.8 to 1.4, too expensive 2),
rounded outward to cents. `calibratedCostBands()` in `lib/router.mjs` recomputes it from the live registry, and
`tests/cost-calibration-drift.test.mjs` fails when a stored band differs, printing the figures to store; so promoting
or repricing a model moves the basket mean and the band follows, and no model is named in the rule. Today the Claude
basket mean is $0.7085 and the Codex one $0.1481 (the Claude band before the Opus and Sonnet 5.6 promotion was
$0.74–1.30, ceiling $1.86, floor $0.46).

That band is the Claude ladder's, and the default for a harness with no ladder. A ladder whose seats are
priced on another scale has its own band (`cost_discipline.by_ladder` in `registries/routing-matrix.json`), derived by the
same rule on its own basket: on Codex **$0.11–0.21**, too cheap below $0.07, too expensive above $0.30.

**The ceiling is a MODERATE-flow expectation.** A COMPLEX or CRITICAL flow seats every deciding or writing phase on S T3 at
least (a risk floor adds X T3–T4; collecting and mechanical phases keep their own pair), so its mean is up to 1.3 times a MODERATE flow's: a COMPLEX FEATURE
flow costs about $1.72 on the Claude ladder, which is the work it takes, not an escalation a cheaper tier
would have solved. So for COMPLEX and CRITICAL the *too expensive* ceiling is `cost_discipline.complex_ceiling_factor`
(2) times the ladder's own ceiling: $2.84 on the default band, $0.60 on Codex. SIMPLE and MODERATE flows keep
today's ceiling, and *too cheap* is the same for every complexity (a flow that cheap is under-seated at any
complexity). The healthy band is unchanged; the warning of a scaled flow names the complexity and the factor.
The factor is data (a number of at least 1; 1 turns the scaling off), read by `costBand`, `costSummary`
and `estimateFlow` in `lib/router.mjs`, so `route --flow`, a dispatch and a plan's ledger judge the same.

**A risk floor is policy, not escalation.** A dispatch whose seat a risk floor raised (the area's implementation floor, or a
review floor above the phase's own pair; `classify` sets `floor_forced`) is left out of the ceiling check and the tier-share
targets: the *too expensive* warning judges the mean of the discretionary dispatches only, and the share targets their
shares. When a floor forced every dispatch, `route --flow` prints `note: risk floor sets the seats; band and share checks
skipped` instead of the warnings. `--json` carries `floor_forced_dispatches`, `floor_forced_phases` and a per-phase
`floor_forced_dispatches`; the *too cheap* check and the printed histogram still read every dispatch. The plan ledger (`buildShardContracts` `ledger`) reads the same way: each shard routing carries `floor_forced` (from `classify`), and the ledger carries `floor_forced_dispatches` and `notes` beside its warnings.

`route --flow` prices each phase on
the seat a dispatch of that complexity and area prints (a COMPLEX dispatch raises every phase to at least
S T3; a risk floor raises the phases that write and the review), so its mean is what the run will pay.
A phase that seats both roles that write and roles that cannot (INCIDENT `specialist_evidence`: the
tracer and `backend-fixer`; REFACTOR `analysis`; RESEARCH `source_collection`) is priced per role:
its dispatches go to its roles in the order listed, one each in turn (one dispatch: which role takes it
is not known, so the phase is priced at its dearest role, and a writing role's cost is never left
out; only that one is charged; dispatch still seats each role at its own floor), each dispatch seated as `dispatch --role <its role>` seats it, so a writing role
keeps the area's implementation floor and a read-only one takes the non-writing floor. The phase line
names the dearest group's seat, its cost is the sum of the dispatches, and a `roles:` line under it says,
in spend order, which role took how many consecutive dispatches at which seat (`role_groups[].roles` is that role). With `--role` named, or a phase of one
kind of role, the phase is one seat as before. No floor of a writing role is lowered.

The mean is taken over the priced dispatches (those whose `$/task` is in the total: a measured score and a `$/task`,
a carried `$/task` included), never over all of them: a flow with unpriced, bridged or blocked dispatches would
otherwise read as cheaper than it is. Three counts say what the total holds: `priced_dispatches` (in the total),
`estimated_dispatches` (of those, the ones whose `$/task` is carried or bridged) and `measured_dispatches`
(`priced_dispatches - estimated_dispatches`); the plan ledger and its `flow_estimate` carry the same three. When any
dispatch is not priced the total is reported as partial (`est_total_partial: true`; text: `projected total ~$T
estimated (assumed fan-out) (partial: P of N dispatches priced, E of them estimated)`) and the band is **not** judged — the estimate carries one warning, `cost band not evaluated: N of M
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
