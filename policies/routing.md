<!-- llm-orchestrator · created by Bogdan-Gabriel Torcescu · https://www.linkedin.com/in/bogdantorcescu/ · keep this credit when copying or deriving -->
# CRITIC — Cost-Aware Model and Thinking Routing

Goal: **the cheapest model that solves the task reliably, at the smallest sufficient thinking level.** A hard task does not
mean the biggest model or maximum thinking. Every dispatch is a tier and a thinking level, the same on every provider.

## Let `dispatch` decide the seat

For every shard run `llm-orchestrator dispatch --task-type <BUG_FIX|FEATURE|…> --phase <fix|…> --role <backend-fixer|…> --area <none|area> --tags <a,b>`
and pass the model and effort it prints as the Agent tool's `model` and `effort` parameters (or your harness's own). Do
not work the seat out by hand: it applies floors, caps, the equal-score rule, the review seat and the frontier budget, and
writes the ledger line (do not run `budget spend` again).

- Name the risk-floor area (`--area`, table below); `--risk` adds a review floor.
- With no `--complexity` it is inferred from the request. `CRITICAL` is never inferred; an explicit value wins.
  Complexity raises the seats that decide or write, not collection or mechanical phases.
- `--phase explore` seats the read-only `explore`, `route-data-flow-tracer` and `production-telemetry-collector` roles.
- `route` shows a seat, `route --flow` estimates a flow, `route --list` prints every accepted value.

## Where each number lives

The registry wins over prose. Quote a price, score or total only as a repo command prints it, with its `~`/`estimated` mark. A fallback-labelled figure (`measurement_note`) is not a clean measurement.

| What | File and key |
| --- | --- |
| Prices, scores, estimates, caps, context windows | `models/top-models.json` (`measured`, `estimated`, `caps`, `context_window`, `long_context_surcharge`, `watchlist`) |
| Alias each harness's Agent tool takes | `models/harness-models.json` |
| Pairs, defaults, floors, review seat, fan-out, context, quota, cost bands | `registries/routing-matrix.json` (`pairs`, `ladders`, `default_routing`, `task_flows`, `agent_defaults`, `risk_floors`, `cheap_seat_exemptions`, `review_seat`, `escalation_rules`, `fan_out_minimum`, `target_distribution`, `context_rules`, `quota_degradation_ladder`, `never_give_up`, `cost_discipline`) |
| Frontier cap, advisor, review streak, complexity inference | `registries/learning.json` (`budget`, `advisor`, `review_streak`, `complexity_inference`) |
| Equal-score margin | `DEFAULT_SCORE_MARGIN` in `lib/vocabulary.mjs`; `--score-margin <n\|off>` |

## Discovery before dispatch

A catalog entry, a benchmark row or a configured credential does not prove this session can dispatch a model. Never launch another harness, install a provider or spend credits only to find out.

- Read the session's model picker, tool schema or a read-only model list, or check a snapshot of it with `llm-orchestrator models discover --harness <h> --input <snapshot>`
  (`--probe` spends money: only when the user asks). Unknown access or effort stays unknown. Never emit credentials, config dumps or auth headers.
- Refresh on session start, account, provider or workspace change, a model or effort rejection, or a quota change.
- Name only models the current tooling can call, never date-suffixed ids.

## When the routed model is not selectable

- `dispatch` says which model the alias runs instead. That is never a reason to move to a bigger tier.
- `blocked: "no eligible model"` or `no ladder for this harness` seats nothing: pass `--inventory` (from
  `models discover --input <snapshot>`, the session's own model list; what `--config` or `--native` writes seats nothing). Never pick a quieter tier or borrow another provider's ladder by hand.
- A substitution that violates a floor invalidates the phase. Never fall back silently: say `degraded: <item>`.

## Tiers

| Tier | Use it for |
| --- | --- |
| **W** worker | local, mechanical, well-defined work: search, extraction, small edits, boilerplate, simple tests |
| **S** standard | the default: normal implementation, moderate debugging, tests, multi-file refactors |
| **X** senior | hard debugging, architecture, concurrency, migrations, security, money, compatibility, critical review |
| **F** frontier | the exception: very ambiguous, long-horizon, cross-system, or X failed to produce a solid solution |

## Thinking levels

`T0` mechanical, `T1` local, `T2` standard, `T3` multi-file reasoning, review or debugging, `T4` very hard debugging,
security, money, concurrency, migrations or architecture, `T5` frontier only. Thinking is a separate axis from the model
and bills as output. Escalate the model when the task needs capacity (judgment, cross-file scope, ambiguity, context),
not only deeper reasoning.

A model's `caps.max_effort` is firm: escalate the model, never the effort. Where the cap leaves no effort for `T4`, the
pair is the capped effort **plus an independent second reviewer** (a different agent, no shared history), and a frontier
model does not replace that reviewer. Never invent an effort value for a model that does not expose it.

## Equal score, cheaper seat

Dispatch takes a cheaper (model, effort) scoring within the margin of the mapped seat (or a same-price, higher-score one, or,
below the frontier tier, one that scores above the margin higher at up to `clear_gain_price_share`, 5%, more),
in either tier direction; its `equal-score` line says what it did. It never loosens a floor, cap or filter. A downward swap needs SIMPLE or MODERATE work outside a judgment phase. W tier: a W model takes no
higher seat in a strict-risk area (`independent_review` rows), and a review seat never moves a tier down (one exception:
the tier F floor below). A swap onto F is paid frontier work: it counts against the cap, and a spent cap keeps the mapped
seat.

On a tier F pair that a risk floor asks for, writing or review, a dominated frontier seat gives way to the best-scoring
seat that dominates it (cheaper, scoring at least as high), never one below the seat of the pair under it. So an F review
floor may run on tier X when that seat scores at least as high and costs less. A SIMPLE lowering is not made when the
seat's score would drop by more than `simple_lowering.max_score_drop` (10 points).

The floor order: a higher floor never scores lower than the pair under it, unless its seat is another model and the lower seat is the writer's own.
Another model first outranks the score, so the writer's model at a higher effort is not taken from the pair under it. To
keep the order, a review seat with a known writer takes the cheapest seat that clears its bar, within the mapped cost or
above it (not for cents: a seat that scores clearly higher, above the margin, at up to `clear_gain_price_share`, 5%, more
than the cheapest takes its place), and its bar (the writer's score + 3 on SIMPLE or MODERATE work, no T4/T5 pair) is never below the mapped seat's
score on a T3 pair, in a strict-risk area or under the independent-review rule. A candidate is no measure for a critical
lane: it never takes one, whatever it scores.

## Review seat

- A reviewer is an independent agent with no forked history of the implementer (on Codex, `fork_turns="none"` or a
  bounded recent-turn count).
- It runs **another model than the writer, or the same model at a strictly higher effort**. When the run ledger does not
  know the writer, pass `--writer-model` and `--writer-effort`. If the brief says `review independence: none within the
  ceiling`, report that; do not claim independence.
- A review seat takes the review floor, and only a measured model at the mapped tier or higher: never a candidate, a free
  or gateway variant, or an estimated point. One exception: a tier F review floor runs on tier X when that seat scores at
  least as high as the frontier seat and costs less ("Equal score, cheaper seat").

**Candidates** (`admission: "candidate"`) are ranked only by `route --include-candidates` or when the inventory exposes them,
for noncritical lanes; a higher benchmark score never gives one a critical review. A model with
`caps.requires_explicit_flag` runs only on an explicit user request or after a documented default-F `F T4` failure
(`route --explicit-capped <model-key>`), inside its `caps.share_max`.

**Sensitive material.** A candidate, a free or gateway variant, a model with unknown retention or endpoint eligibility,
and a frontier model with mandatory retention never receive secrets, PII, production tokens or credential-bearing code.

## Risk floors

Route by risk, not by lines of code. A floor holds the **review** model even when implementation was cheap, and no cost,
quota, retry or swap lowers it. Project rows in `## Orchestration bindings (project)` override these upward, never
downward; a project adds rows or raises floors, it never renames an area.

| Area | Implementation floor | Review floor | Independent review | Reading |
| --- | --- | --- | --- | --- |
| `text` | S T1 | S T2 | no | copy and strings |
| `i18n` | S T1 | S T2 | no | catalogs, locale keys |
| `ui-cosmetic` | W T0–T1 | S T1 | no | spacing, colour, markup |
| `ui-component` | S T2 | S T3 | no | has behavior |
| `api-crud` | S T2 | S T3 | no | ordinary CRUD |
| `business-logic` | S T3 | X T3 | yes | rules with invariants |
| `sql` | S T2 | S T3 | no | queries, not schema |
| `schema-migration` | X T3 | X T4 | yes | any schema change + provenance |
| `realtime` | S T3 | X T3 | yes | broadcasting, presence, sockets |
| `client-compatibility` | X T3 | X T4 | yes | shipped or frozen clients |
| `auth` | X T3 | X T4 | yes | sessions, tokens |
| `security` | X T3 | X T4 | yes | signatures, secrets, permissions |
| `payments` | X T3 | X T4 | yes | cards, gateways |
| `in-app-purchase` | X T3 | X T4 | yes | store purchase flows |
| `store-billing` | X T3 | X T4 | yes | store catalogs, prices, receipts |
| `refund` | X T3 | X T4 | yes | reversal and revocation |
| `entitlement` | X T3 | X T4 | yes | what the user is owed |
| `concurrency` | X T3 | X T4 | yes | locks, transactions, stale claims |
| `major-architecture` | X T4 | F T3 | yes | structural change |
| `cross-system-redesign` | F T3 | F T4 | yes | several systems |
| `test-boilerplate` | W T0–T1 | — | no | no invariant of its own |

## Agent defaults

Each role's pair is `agent_defaults`, raised by phase, complexity and floor. The `advisor` is consulted at a decision
point only and stays outside the frontier cap ([learning](learning.md)). When the user names a model for an agent, pass
`--user-model <name>`: it takes the seat, outside the cap.

## F — only when it pays for itself

F pays when several stack: long horizon, ambiguity, many subsystems, huge context, planning with incomplete information,
architectural judgment. For hard coding alone, try X first. Start at its default
effort; `T4` only for the hardest case, `T5` essentially never. Provider-flexible F work goes to the cheapest frontier
seat unless the flow is single-provider, long-context repricing is a risk, or retention terms forbid it.

- **Frontier cap**: F is at most 10% of a calendar week's dispatches (from Monday 00:00 UTC), exploration at most 3%
  (`budget.frontier_share_max`, `budget.exploration_share_max`). Equal-score swaps onto F count; the advisor and a model the user asked for
  (`dispatch --user-model`) are exempt. `budget reset` starts the count again when the user asks ([learning](learning.md)).
  `dispatch` checks and records it; a dispatch made outside the CLI is not counted but is still bound. A risk-floor
  dispatch is never refused.
- Spend it on decisions (plan, design, hypothesis, synthesis) and let the routed tier do the work.

## Escalation ladder

Order within a provider: **W → S → X → F**.

- Escalate one step at a time, never from a mid seat straight to the top. Raise thinking for deeper reasoning; raise the
  model for capacity, judgment, autonomy, context or consistency.
- Before escalating after a failure, drop redundant context and fix missing evidence, tool access or environment: no
  amount of thinking repairs those.
- Budget **one** targeted escalation after a failed attempt; preserve the diff and rerun the failed acceptance check. At a
  second relevant failure, narrow scope or move to a higher-capacity model.
- Never use a retry to lower a required implementation or review floor.
- A subagent that refuses a task as beyond it is re-dispatched one tier up at the same thinking level; never ask it to
  improvise an unsafe solution.
- If the top seat stalls, narrow and decompose, with it as synthesizer.

## Context

- A mechanical task over a large working set (`context_rules.worker_shard_soft_cap_tokens`) is not a W dispatch: run it
  S T0–T1 or shard it. A small model's window rules it out whatever the difficulty.
- Windows and repricing thresholds are each model's own. Past a threshold the **whole request** reprices: shard below it
  where the task allows.
- Give subagents trimmed inputs. In a long run, try compaction before escalating to F for size.

## Fan-out and multi-agent work

**W collects → S builds → X decides and reviews → F resolves the exceptional.** Never use a premium model for mechanical
evidence collection. The planner does not execute all subtasks itself, and F appearing once in a flow is usually enough.
Synthesizers, like reviewers, never share the implementer's history. Fan out to `fan_out_minimum`. A plan
and `route --flow` agree only where every parallel phase has exactly the fan-out minimum of shards; otherwise the plan
matches what the budget records.

## Route by verifiability, not by technology

Benchmarks reorder models by task shape and show nothing about technology: do not invent per-technology rules.

| Work | Self-verifiable? | Consequence |
| --- | --- | --- |
| Logic with a test runner | yes | tier moves the outcome |
| SQL / migrations | if it runs the query | force the real database loop and provenance check first |
| CSS / visual | with a screenshot | add browser automation or design skills, not a bigger model |
| Cache / concurrency | no | the risk floor applies; tier does not substitute |

## Dispatch metadata

**Selection runs per shard, at dispatch time, never once per task.** Every PlanShard carries exactly this `routing` block
(same names in [dispatch](dispatch.md) and [protocol.md](../protocol.md)):

| Field | Meaning |
| --- | --- |
| `pair` | tier × thinking, e.g. `S T3` |
| `tier` | `W` / `S` / `X` / `F` |
| `thinking_level` | `T0`…`T5` |
| `model_requested` | the model the pair names |
| `effort_requested` | the effort the pair names |
| `model_effective` | what the runtime accepted; `null` when blocked |
| `effort_effective` | the effort the runtime accepted |
| `review_floor` | minimum review pair, or `null` |
| `independent_review` | whether a separate reviewer is required |
| `selection_reason` | why this pair and model, never "complex task" |
| `inventory_revision` | inventory reading used |
| `price_source` | dated source of the cost figures |
| `est_usd_per_task` | measured cost, or `null` |

The flow record adds `dispatch_metadata_fields`. Re-run selection for the **remaining** shards when the inventory changes.
X or F, `T4` or `T5`, a legacy fallback or any override needs a specific reason. Never claim the parent's model changed
unless the harness confirms it.

## Cost discipline

Optimize the total cost of the solution: a cheap run with three reworks is not cheap. The metric is **mean $/task across
the flow**; tier shares (`target_distribution`) only check classification. Heed the band warnings
of `route --flow` (`cost_discipline`): the ceiling is a MODERATE-flow expectation, raised by `complex_ceiling_factor` for
COMPLEX and CRITICAL; dispatches a risk floor forced are not escalation; a partial total is not judged. Often hitting the
frontier cap means over-classification or uncaptured strategies.

## Quota windows

Before more than a handful of dispatches, read usage and record it with its window (`window_state`), or "unknown", never
a made-up percentage. Budget the flow against the tightest window; when it is tight give up, in this order:

1. parallel evidence fan-out (serialise it);
2. one thinking notch outside risk-floor rows;
3. full re-review, for a re-review of the fix range only;
4. implementer tier where the plan carries literal code;
5. separate same-shape tasks (batch and review them as one).

**Never give up** the independent reviewer of a risk-floor row, or the review model on money, security, concurrency,
migrations or client compatibility: cut the implementer, never the reviewer. If only that would fit, wait for the window
and tell the user when it resets. By fix round 3 decide whether to fund the rest or park the task; a
stronger implementer at round 4 is usually cheaper than more rounds of the same one. Run risk reviews early and leave
mechanical W work for the tail.
