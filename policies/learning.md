<!-- llm-orchestrator · created by Bogdan-Gabriel Torcescu · https://www.linkedin.com/in/bogdantorcescu/ · keep this credit when copying or deriving -->
# Learning — Advisor, Strategy Cards and the Frontier Budget

Goal: **use a frontier model once per kind of decision, keep what it decided, and let the routed
tier do that kind of task from then on.** Answers get better over time on small models, mostly for
task and answer types that come back.

Three rules hold everywhere in this file:

1. **The frontier tier advises; it does not do the work.** F is consulted at a decision point and the
   routed tier executes.
2. **Strategy cards are written once, from real work.** One frontier run, its answer becomes a strategy card, then the
   normal model. No replay of the same task, no with-and-without comparison run.
3. **The cap is counted, not estimated.** At most 10% of a week's dispatches run on F; at most 3% are
   exploratory upgrades, inside that 10%. The count starts again every Monday 00:00 UTC, or when the user asks (`budget reset`). It is the orchestrator's own declaration; see
   [What is enforced and what is not](#what-is-enforced-and-what-is-not).

## Machine-readable form

`registries/learning.json` (schema: `schemas/learning.schema.json`) holds every number below.
`lib/budget.mjs`, `lib/strategy-store.mjs` and `lib/learning.mjs` apply them, and the CLI exposes
them:

```bash
llm-orchestrator strategy decide --task-type FEATURE --phase plan --area api-crud --tags rest,pagination --complexity COMPLEX --task T-42
llm-orchestrator budget spend --tier F --kind advisor --signature "FEATURE/plan/api-crud" --task T-42   # only for a consult `dispatch` did not record; exit 0 recorded, exit 2 refused
llm-orchestrator budget spend --tier S --signature "FEATURE/plan/api-crud" --task T-42                  # only for a subagent started without `dispatch`
llm-orchestrator strategy add --task-type FEATURE --phase plan --area api-crud --tags rest,pagination --title "…" --file -
llm-orchestrator strategy extend --id s-… --trap "…" --check "…"
llm-orchestrator strategy outcome --id s-… --result none      # only when the card was not the cause of the verdict
llm-orchestrator strategy explored --task-type FEATURE --phase implementation --area api-crud --result same
llm-orchestrator budget status
```

Without `--complexity`, `strategy decide` and `dispatch` infer it from the request file
(`complexity_inference` in the registry: size, distinct interfaces, code blocks, exception and edge-case lines;
never CRITICAL, an explicit value always wins). In a FEATURE, BUG_FIX or REFACTOR run whose declared or inferred
complexity is COMPLEX, the flow gate refuses the first subagent that writes the change until a `dispatch` of the
decision phase (plan, hypothesis, analysis) was run, so the advisor path is reached; that dispatch satisfies it
even when `strategy decide` answers `normal`. `LLM_ORCHESTRATOR_NO_ENFORCE` waives it.

Thresholds are starting defaults, not measured optima. A project may tighten them. It may not raise
the frontier cap; the schema refuses a registry that does.

**The project** is the repository root: the nearest directory at or above the working directory
that holds a `.git` entry. The ledger and the project's card scope belong to it, so a session started
in a subdirectory reads and writes the same ones. The nearest folder, the working directory or
one above it, where the session has a run open stays the project until the run closes.

**The task class** is `--task-type`, `--phase` and `--area`, and the CLI refuses a value it does
not know, listing the accepted ones:

- `--task-type` is one of the ten task types of the protocol.
- `--phase` is a phase of the flow, under its name in `registries/routing-matrix.json` or its label
  in the workflow's "Roles and routing by phase" table. `plan`, `Plan / design` and `planning` are
  the same phase; so are `synthesis`, `Hypothesis / synthesis` and `Evidence synthesis`. The
  aliases are `advisor.phase_aliases` in the registry.
- `--area` is a risk-floor area of [routing](routing.md) (`api-crud`, `auth`, `payments`, …), or is
  left out when no risk-floor area fits.

## The decision

`llm-orchestrator dispatch` runs this decision, the routing and the budget entry in one step (see
[dispatch](dispatch.md)); the commands below are what it runs.

Run `strategy decide` for **every shard whose phase is a decision phase, and for any shard about to
use tier F**, when the shard is built and before its dispatch. It may be run for any other shard as
well; that is how a card stored for an implementation phase is found and how an exploratory upgrade
is offered. It returns one action:

| Action | Meaning | What the orchestrator does |
|---|---|---|
| `inject` | A stored card matches this task | Dispatch on the routed tier with the card block in the subagent's prompt. No frontier call |
| `advisor` | A hard or novel decision with no usable card, or a failed verifier the ladder did not fix | Consult the advisor once, then dispatch the routed tier with the advice. The consult gets one ledger line of its own, from `dispatch --role advisor` or `strategy advisor --run`; run `budget spend --tier F --kind advisor` only when neither recorded it |
| `explore` | A small task of a class that came back in an earlier task, while frontier headroom is unused | `dispatch` seats the one exploratory upgrade and records it (kind `exploration`): run no `budget spend`. Then `strategy explored` |
| `normal` | None of the above, or the cap is spent | Dispatch as routed |

The decision phases are `plan`, `design`, `hypothesis`, `synthesis` and `analysis`: the plan of a
FEATURE, CONFIG or DEPLOY flow, the hypothesis of a BUG_FIX, the synthesis of an INCIDENT,
INVESTIGATION or RESEARCH flow, the analysis of a REFACTOR. A REVIEW flow has no decision phase of
its own: a review is never handed to the advisor.

`strategy decide` prints the `signature` of the task class and the normalised `tags`. Pass that
signature to `budget spend`, and use those tags the next time the same kind of task comes up.

The shard records the result in a `learning` block beside `routing`, with these seven names:
`action`, `strategy_id`, `strategy_scope`, `strategy_status`, `budget_kind`, `capture`, `reason`. A
card is its id plus its scope: `learning.strategy_scope` is the scope the card is stored in. The
routing block is unchanged. The decision never changes the tier of the worker and never touches a review floor.

## Frontier budget

- **Unit and window.** The unit is one dispatch. The window is the current calendar week, from Monday
  00:00 UTC: the dispatches recorded for the project since then, however many. A ledger line whose time is missing,
  unreadable or in the future counts in the current week. "Frontier" means tier F on any provider, one shared count
  for all of them. The main session's own model is not a
  dispatch and is not counted.
- **Reset on demand.** `budget reset [--reason TEXT]` starts the count again now; the weekly reset stays. It adds one
  marker line and deletes none: the lines after the last marker count, by their place in the file. Repeat
  counts read past it. Each reset needs its own consent: the user types `budget reset`, or picks the one
  option of a question whose label holds `budget-reset`. The flow gate then writes a one-use grant, and the command takes it; with
  no grant it writes nothing and exits 1 (`budget_reset_needs_user`). A new prompt of the user in that session withdraws an unused grant. A prompt that only quotes the words `budget reset` counts as consent
  too: that is a necessary condition, not proof, so run it only when the user asked for it. A subagent cannot run it. Run it
  as the only command of its call, for this session's project (`--project <root>` from another folder), with nothing before it but `rtk`, and at most `2>&1`, `| tail -5` or
  `; echo "exit $?"` after it. The gate refuses every other line that holds the words of the command, one that only quotes them too, and keeps the consent. The user can run it in their
  own terminal with no grant; in a harness without the flow gate that is the only way. `budget status`
  lists each reset of the week and marks one with no grant "from a terminal, not attested" and one dated in the future; `run close` says so when one with no grant fell inside
  the run. The cap is a budget rule, not a security boundary.
- **The model the user asked for.** `dispatch --user-model <name>` (an alias, a registry key or a model id) seats that model
  as kind `user-request`, on any tier: never refused by the cap and not counted in the frontier share. No swap,
  exploration or step-up applies. Below a risk floor it still runs, and the brief prints `degraded: review_floor`. The
  start waits until the user's own words of the current request, or the option they chose, name the model. A version beside the
  family name names that version only; the bare family name names the model its alias resolves to, and so does the family name
  beside a number that is the version of no registry model of that family ("fable 3 agents"). That is a necessary
  condition, not proof of a request, and a negated mention ("not opus") counts too: use the option only when the user asked for
  that model.
- **`dispatch` spends.** For every dispatch it runs `budget spend --tier <W|S|X|F> --kind <task|advisor|exploration|review-floor|equal-score|user-request>` with the signature `strategy decide` printed and the task's id; do not run it again. It checks the
  cap and writes the ledger line as one locked step, so shards dispatched in parallel cannot each
  take the same last frontier slot. Exit 0: recorded, dispatch. Exit 2: refused, nothing recorded —
  do not dispatch on F. Tiers below F are never refused, except an exploratory upgrade.
- **When the dispatch already happened.** `budget record` takes the same options and always writes
  the line. When that dispatch was over the cap it prints `over_cap: true` and a warning. Use it
  only to repair a missed `spend`; it is not the normal path.
- **`budget check` only reads.** It answers whether one more dispatch would fit, and reserves
  nothing. Two parallel checks can both say yes; only `spend` decides.
- **The cap.** A frontier dispatch is refused when it would pass 10% of the week's dispatches. A week with few dispatches
  is measured against at least 20 dispatches, so the first frontier call is allowed and a
  five-dispatch flow cannot spend a fifth of its work on F.
- **A risk-floor dispatch always runs.** A frontier dispatch that a risk-floor row requires is
  spent with `--kind review-floor --area <area>`. The area must be one whose review or
  implementation floor is tier F in the routing matrix — today `major-architecture` (review) and
  `cross-system-redesign` (implementation and review). Any other area, or no area, is an error.
  It is counted and never refused; it uses up room that optional frontier work would have had.
  Never give up a risk-floor dispatch to stay under the cap. Because it is never refused, a
  project with many such dispatches can stand above 10% on F; optional frontier work is then
  refused until the share is back under the cap, or the next week starts.
- **A cheaper equal-score swap onto F is paid frontier work.** When the equal-score rule
  ([routing](routing.md)) seats a frontier model that is strictly cheaper than the seat the pair maps
  (or the same price, within 1%, with a strictly higher score), and the pair is routed below F, `dispatch` writes the line as `--kind equal-score`. It counts in
  the frontier count the cap and the exploration headroom read, and it is written only with room
  under the cap (a swap with no room keeps the mapped seat); it is one of the week's dispatches, and `budget status` lists it apart (`equal_score`:
  count, share, saved USD). The kind is valid only on tier F and only with its evidence,
  `--swapped-from <model:effort>` (the seat it replaced) and `--saves <usd>` (a positive saving per
  task; a same-price swap gives `--saves 0` with `--score-gain <points>`, a positive gain over the
  replaced seat), which stay on the line as `swapped_from`, `saves_usd` and `score_gain`; without them, or on another tier,
  `budget spend|record|check` is an error and writes nothing. It is no way to run declared
  frontier work outside the cap: that is `--kind task`, `advisor`, `exploration` or `review-floor`.
  Older lines (kind `task`, tier F) keep counting. The advisor never takes a swap.
- **When the cap is spent.** Continue on the routed tier and escalate on the ladder below F, as
  [routing](routing.md) describes. Say in the handoff that the cap decided it.
- **What the ledger holds.** One line per dispatch: a timestamp, the tier, the kind, a hash of the
  signature, a hash of the task id, and the area of a risk-floor dispatch; a swap line also holds the
  replaced seat and the saving. No prompt and no answer.

## Advisor

The advisor is the `advisor` role: read-only, tier F, thinking T3 by default.

**Consult it when** `strategy decide` answers `advisor`. That happens in three cases:

- The phase is a decision phase, no card matched, and the task is COMPLEX or CRITICAL or the
  decision is novel for the project (`--novel`). These are the decision points of gates G0 and G2
  and of evidence synthesis.
- A card matched, but it has more failures than passes and the decision is CRITICAL or novel. The
  advisor is given that card (`--existing`) and asked for a better one.
- The routed tier failed a deterministic check (`--verifier-failed`) **and** the task is COMPLEX or
  CRITICAL, or the ladder below the frontier was already tried (`--escalated`). On a SIMPLE or
  MODERATE task the answer is `normal` with "escalate one step on the ladder first":
  [routing](routing.md) allows one targeted escalation after a failed attempt, and that step comes
  before the frontier.

**Do not consult it for** mechanical work, evidence collection, a task a card already covers, or a
visual task whose real gap is a missing screenshot.

**At most two consults per task:** one after orientation, when the evidence is in and before the
approach is fixed; one before the final decision. A consult forced before every step lowers quality
and spends the cap.

**The decision packet** is at most 50 lines and contains only:

- the decision to make, as one question;
- the evidence, as `file:line` references and observed results, not as a transcript;
- the options considered, with what each trades off;
- the constraints: risk-floor area, invariants, what must not change;
- the existing strategy card or the usual approach, when there is one.

Never send the full conversation, raw private logs, secrets or credential-bearing code. The retention
rule in [routing](routing.md) applies to the advisor as to any frontier dispatch.

### Consulting the advisor on any harness

No harness is required to have an advisor feature of its own. `strategy advisor --packet <file>
--harness <harness> --model <frontier id>` prints the advisor's complete brief — charter, answer
shape, card format and the bounded packet — as plain text, and the ways this harness can reach a
larger model. Use the first that applies:

| Mode | When | How |
|---|---|---|
| `native` | The harness exposes an advisor tool of its own that the flow can count (none listed today) | Call it. It sees the transcript, so no packet is needed |
| `subagent` | The harness can dispatch a subagent on a different model | Dispatch the `advisor` role on the frontier model, with the brief as its prompt |
| `cli` | A subagent cannot run on a different model, but the harness has a headless CLI | `strategy advisor … --run` runs that same harness's CLI once on the frontier model and prints the answer |
| `same-model` | No larger model is exposed at all | A fresh-context subagent on the strongest exposed model at its highest effort. Declare it as `degraded: advisor (no larger model)` |

- Claude Code: the Agent tool with the `advisor` agent and its `model` parameter. Codex:
  `spawn_agent` with a model override and `fork_turns="none"`; Codex has no agent files, so the brief
  is the whole prompt. OpenCode and Kilo take a subagent's model from its agent file: install with
  `--with-agents --advisor-model <provider/model>` so the `advisor` agent is pinned to the frontier
  model.
- The frontier model id comes from the routing resolution of `F T3` against the live inventory, as
  for any dispatch. When the inventory exposes no tier F model, the advisor is the tier X seat and is
  spent as `budget spend --tier X --kind advisor`; an advisor dispatch, on any tier, is outside the cap: it is neither
  counted in the frontier share nor refused by it.
- The `cli` mode calls the CLI of the harness the session already runs in. Calling another
  harness's CLI is a different provider relationship and needs the project's explicit binding.
- `strategy advisor … --run` spends from the budget itself, before it calls the model: `--tier`
  (default F), kind `advisor`, or `exploration` with `--exploration`. An advisor consult is never refused by the cap;
  an exploration is, and then it exits 2 and does not call the model. When the call then fails, the dispatch stays recorded — the model
  may have been called — and the error says so. Do not also run `budget spend` for a `--run` consult.
  In the `native`, `subagent` and `same-model` modes `dispatch --role advisor` records the consult; run `budget spend`
  yourself first only when you start the advisor without it.
- The OpenCode and Kilo headless commands were not verified against those CLIs; the command says so
  when it prints them. Check the flags before relying on `--run` there.
- A degraded advisor still answers as a card, and the card is validated like any other.
- Claude Code's built-in advisor (`advisorModel`, `/advisor`) is not a consult path: no hook counts,
  budgets or captures it. The flow gate (once per session) and `doctor` warn when `advisorModel` is
  set and the tool is not disabled; the setting to add to `~/.claude/settings.json` is
  `"env": { "CLAUDE_CODE_DISABLE_ADVISOR_TOOL": "1" }`. `install` never writes it.

**The answer is a strategy card.** The advisor returns its recommendation, the condition that would
reverse it, and the card below. Capture therefore needs no second frontier call.

## Strategy cards

A card records decisions, not output. It must fit in 60 lines.

```markdown
## When
- <cue that identifies this kind of task>

## Steps
1. When <cue>, do <one action>; check <observable result>.
2. …

## Traps
- <the mistake a standard-tier model makes here, and what to do instead>

## Verify
- <the command or observation that proves the task is done>
```

- **One cue, one action, one check per step.** A standard-tier model follows single steps; it loses
  multi-step prose.
- **Keep only the delta.** Write what the routed tier would get wrong unaided. Leave out what it
  already does correctly.
- **No finished output.** At most 40 lines of code in total. A card that carries the solution teaches
  nothing for the next variant of the task.
- **An exploration card** adds `## Direction`: what was different, and the cue that leads there.
- **Headings.** `When`, `Steps` and `Verify` are required, at heading level 2 or 3. `Verification`
  is read as `Verify` and `When to use` as `When`. `When` and `Steps` are lists; `Verify` may be
  one sentence.

**Capture only when all of these hold:** a frontier model was used; the task passed its gates; the
class of task can come back. Then extend the near card if there is one (`strategy extend`), and add
a new card only if there is none (`strategy add`). Write nothing when nothing was learned; that does
not lift the card a consult owes at the close.

**Keep it general.** A cue, an action and a check hold for the next task of the class; file names,
line numbers and ticket ids belong to the report. A reference such as `name.ext:123` is refused.

**Enforced at close.** A typed run of any type (not light, not trivial) with a consult that happened
and no later `strategy add` or `strategy extend` is refused at every `run close` and every `run start` over it. A consult
happened when the `advisor` subagent or a frontier-tier subagent that is no reviewer or skeptic
(a review floor seats those) started, or when `strategy advisor
--run` returned an answer; a request, a failed call or a declined one asks for nothing. Only the user
waives it: `tools skip strategy` after an answered question, or `LLM_ORCHESTRATOR_NO_ENFORCE=1`.

**Never capture:** environment or tooling failures; claims that a tool is broken; attempts that did
not pass their gates; one-off tasks; finished output; secrets, credentials, personal data or private
paths. `strategy add` refuses a card that matches a known pattern: private keys, provider API keys
and tokens, bearer headers, credential assignments, credentials inside a URL, a person's home
directory on any platform, an email address. That scan is incomplete — a secret in a shape it does
not know passes — so read the card before adding it.

**Adding.** `strategy add … --file card.md`, or `--file -` to pass the card on standard input, which
is how a role that cannot write files stores one.

**Extending.** `strategy extend --id <id>` adds what a task taught to a card: `--cue`, `--action`,
`--trap` and `--check` each add one item to When, Steps, Traps or Verify, and each may be given
again. The card keeps its counters and is provisional until its next pass. `strategy add` refuses a
new title beside a live card of the same type or area that shares two tags, and names that card:
extend it, or pass `--distinct` for a card that is truly another one. A revision of a stored card is
never refused for another card.

**Scope.** A card is stored for the project by default. Use `--scope global` only for a card that
names nothing of the project. `project` and `global` are the only scopes. Cards live under the
package state root, outside every repository. Mirroring a card to project memory is allowed; the
store stays the source the matcher reads. The commands that take a card's id (`--id`, `strategy consider --card`,
`strategy advisor --existing`) use the project's card before a global one with the same id; `--scope` names the one meant.

**Same title, same class: a revision.** Adding a card with the task type, phase, area and title of
an existing one of the same scope replaces its text. The title is one line: line breaks, control and format characters
become a space, and case, width and spacing do not make another title. New text has earned nothing yet: the card is `provisional` again
and its counters start at zero. The totals of the text it replaces are kept in the card's
`history`, and the earlier text is kept on disk. Adding the same text again changes nothing but the
tags.

**The store is written by the CLI only**, one writer at a time, and each write leaves the previous
index beside it as `index.json.bak`. An index that cannot be read stops every command with an error
that names the file; it is never treated as an empty store.

### Choosing tags

Tags are what a card is matched on. A card needs at least two; a task asked without tags matches no
card.

- Give **2 to 5** tags, nouns: the technology (`rest`, `graphql`, `websocket`, `grpc`, `docker`) and
  the operation or object (`pagination`, `validation`, `migration`, `cache`, `form`).
- Take them from the vocabulary first: `strategy.tag_synonyms` in `registries/learning.json`, a
  short list across backend, frontend, data, infrastructure, testing and tooling. Its synonyms are folded in
  on both sides: `paging`, `paginate` and `pagination` are one tag, as are `rest-api` and `rest`.
- `strategy add` needs two known tags: from the vocabulary, or on a live card already. It refuses
  fewer and names the closest known ones; `--new-tags` stores the card as it is. A tag outside the
  vocabulary is matched literally, so reuse the spelling of the earlier card.
- Do not tag with the task type, the phase or the area; they are matched on their own. Do not tag
  with names of files, people or tickets.

## Matching

`strategy decide` and `strategy match` return **one card or none**.

- Task type must be equal. Phase and area must be equal, or a wildcard on the card.
- One exception, only when no card matches that way: an execution phase takes the card of the
  decision phase that feeds it, with the same task type, the same area and two shared tags. FEATURE
  `plan` feeds `tdd`, `implementation` and `mechanical`; BUG_FIX `hypothesis` feeds `fix` and
  `regression_test`; REFACTOR `analysis` feeds `mechanical_steps`; INCIDENT `synthesis` feeds `fix`.
  The answer names the phase the card comes from. It is a match like any other: injected, subject to
  the delivery rule below, and no consult or exploration is opened beside it. Review, re-review,
  verification and other independent phases are never fed, so they judge the work unbiased.
- A match always rests on shared tags: the tags in common must be at least a third of all the tags
  of the card and the task together. A card that names no area needs two tags in common. There is
  no match without tags and no match on a wildcard alone.
- Among several, the higher score wins, then the better balance of passes over failures. A project
  card wins a tie over a global one.
- Retired cards are not matched. Neither are cards that were neither used nor revised for 90 days.

Injecting a card that does not fit is worse than injecting none: a model follows what it is given.
When no card matches, `dispatch` names at most two near cards that share a tag, and injects none:
read one that may fit, and use what holds. A shard that reviews or verifies is told of none.

**Injection.** Paste the card block `dispatch` prints (again: `strategy show --id <id> --block`, with `--scope global` for a global card)
whole into the shard's brief, under a heading that says it is a stored strategy from an earlier
task, with its status. The flow gate refuses a subagent start for a `dispatch --role` whose prompt
lacks the card id and its steps, and `strategy outcome --result pass` is refused while the card's
latest requirement, and every earlier one of the run, has reached no subagent; `--result fail` stays accepted.
`LLM_ORCHESTRATOR_NO_ENFORCE=1` lifts the start refusal, not the outcome one. Tell the worker to follow it where its cues hold and to report
any step that did not fit. A card is advice to the worker and never a change to acceptance checks.

## Validation at no extra cost

A new card is `provisional`. It is validated by the next real task of its class: the routed tier runs
with the card injected and the task's own gates decide.

- The outcome is recorded by itself when the run ends (`run close`, or a `run start` over the open
  run), once per card, from the first review that began after the first start that received it: an APPROVE
  is a pass, a BLOCK with a blocker or major finding is a fail when no other card was in play by then.
  A BLOCK without a rank, or no verdict, records nothing. The close prints one line per recorded card.
- A card whose text reached no subagent scores nothing and is not in play. When `strategy add`
  replaced the text after the dispatch, the run records nothing for that card; after
  `strategy extend` it does.
- When the card was not the cause (an environment problem, an unrelated regression), run
  `strategy outcome --id <id> --result none` (with `--scope global` for a global card) before the close:
  nothing is recorded for the card.
  `--result pass|fail` settles it by hand, and the close then leaves it alone.
- Three passes and **no failure at all** in the current revision promote a card. One failure takes
  a promoted card back to `provisional`. Two failures that are not outnumbered by passes retire it.
  A retired card is kept and no longer matched; a new revision of it starts again as `provisional`.
- Work with no deterministic verifier and no review has nothing to record an outcome against. Its cards stay
  provisional and its decisions stay on the advisor path.

A bad card is therefore found at its second use, not before. That is the accepted price of not
running comparisons. Keep it small: one card per dispatch, short cards, and record failures promptly.

## Exploration

Exploration answers one question: would a better-scoring model take this small task in a significantly
different direction? It takes the cheapest seat that scores clearly above the routed one (tier X or F), not the top one.

- **Eligible** only when `strategy decide` answers `explore`. All of these hold: the task is SIMPLE
  or MODERATE; its phase is one where a direction can still change (`advisor.exploration_phases`:
  the decision phases and `implementation`, `fix`, `change` — never a review, a verification, a
  test or a mechanical step); an **earlier task** of the same class was dispatched; the class was
  not explored with the result `same` in the last 90 days; frontier share is under 7%; exploration
  share is under 3%; at least 10 dispatches have passed since the last exploration.
- **Earlier tasks, not earlier dispatches.** Pass `--task <id>` to `strategy decide` and to
  `budget spend`: sibling shards of the task in hand are then not counted as a repeat of its
  class. A ledger line without a task id counts as one earlier task.
- **`dispatch` spends it** (kind `exploration`); only an upgrade run without `dispatch` needs
  `budget spend --tier <X or F> --kind exploration`. The share, headroom and gap rules
  apply on whichever tier the upgrade runs, and it counts inside the 10%. The share and headroom are the current
  week's; the gap is counted across the week start.
- **One run.** The explored model receives the task with the existing card or the usual approach and
  states `same direction` or `different direction`, with the cue that leads to the different one. Do
  not run the task a second time to compare.
- **Record the result** with `strategy explored … --result same|different`.
- **Same direction:** store nothing else. The class is left alone for 90 days.
- **Different direction:** carry out the task in that direction. When it passes its gates, store the
  card with `--kind exploration`, including the `## Direction` section, so the routed tier learns how
  the different direction is reached.

## What is enforced and what is not

- **Enforced by the CLI:** a `budget spend` past the cap is refused and writes nothing, also when
  many run at once; `strategy advisor --run` spends before it calls a model; `review-floor` is
  accepted only for an area with a tier-F floor; a card with too few known tags, an unknown class, a
  known secret pattern, a `name.ext:123` reference or an unknown scope is not stored, nor one beside a
  live card that covers it (`--new-tags` and `--distinct` lift the tag and the near-card refusal).
- **Not enforced, by design:** no hook sees which model a harness ran. The ledger is what the
  orchestrator declares. **An orchestrator that never calls the CLI is not capped**, and one that
  dispatches on F after an exit 2 is not stopped. `budget record` writes a dispatch that is over
  the cap, with a warning, because that dispatch already happened. Risk-floor dispatches are never
  refused, so they can take the week's F share above 10%. Do not present the ledger's
  shares as measured usage.
- **Not verified:** that a `--kind review-floor` dispatch was in fact the review the floor requires,
  that the tags describe the task, or that a card's steps are right. The next task's gates find a
  wrong card; nothing finds a mislabelled dispatch.

## What never changes

- A strategy card never lowers a review floor and never removes an independent reviewer.
- The cap never removes a risk-floor review or a risk-floor implementation.
- No model rewrites the strategy store or its counters; the CLI does.
- No raw transcript, private reasoning or full conversation is stored or sent anywhere.
