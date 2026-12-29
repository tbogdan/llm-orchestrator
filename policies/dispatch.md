<!-- llm-orchestrator · created by Bogdan-Gabriel Torcescu · https://www.linkedin.com/in/bogdantorcescu/ · keep this credit when copying or deriving -->
# Dispatch, Sessions and Evidence

## Before every dispatch: one command

`llm-orchestrator dispatch --task-type <TYPE> --phase <phase> --role <role> --area <area|none>
[--tags a,b] [--complexity <level>] [--task <id>]` runs the three decisions a dispatch needs and
prints one brief:

1. **route** — the cheapest tier and thinking level that clear the risk floor, and the model that
   seats them on this harness. When another (model, effort) scores the same, or within `--score-margin`
   points (default 2), at a lower cost, it takes the seat, in any tier; the brief carries an `equal-score`
   line saying so (see [routing](routing.md), "Equal score, cheaper seat"). A SIMPLE writing phase is routed one thinking
   level below its matrix pair (never below the area floor), and `route --flow` seats a review seat on a model other
   than the flow's writer: the first row, under one order (at most the mapped cost first, by price; then dearer rows within
   2x, by price too; a seat that scores clearly higher, above the margin, at up to 5% more than that one takes its place),
   of the rows another model than the writer's holds at or above the review bar (the writer's score + 3 on SIMPLE or
   MODERATE work with no T4/T5 pair, and on a T3 pair, in a strict-risk area and under the independent-review rule never
   below the mapped seat's score; else the mapped seat's
   score; when no other model
   clears the writer + 3, the first that clears the mapped seat's score, status `below_bar`; routing, "Reviewer
   independence"); `dispatch` passes `route` the run's dispatches (`--ledger`) and the harness, and a named
   `--writer-model` / `--writer-effort` as given: `route` reads the writer off them by the one rule
   (`lib/router.mjs` `reviewContext`). An alias name of the harness's alias table (a `--writer-model`, or a ledger
   entry's model) is resolved first through the session's resolver (`resolveAlias`); when the review seat still runs on
   the writer's model, a `next:` line states the residual limit;
2. **strategy decide** — inject a strategy card written from an earlier run and stay on that
   tier, consult the advisor once, explore an upgrade that is in budget, or run as routed;
3. **budget spend** — the dispatch recorded under the frontier cap; a refused frontier dispatch
   falls back one tier and the brief says so. A cheaper equal-score swap onto F is recorded as kind
   `equal-score`, and it counts against the cap like any other tier F dispatch. A model
   the user asked for (`--user-model`) is recorded as kind `user-request`, outside the cap.

In a `FEATURE`, `BUG_FIX` or `REFACTOR` run the brief also prints a `next:` line for a role that writes the
change (RW) or reviews it: put the user's request file (`.orchestrator-run/request-<session>.md`, written by the flow gate
from the user's prompts) in the subagent prompt and tell it to read it first. The start is refused otherwise;
a MemPalace drawer id (the request text stored in wing `<project>`, room `requests`, only when it holds no credentials) counts the same.
The brief itself quotes the exact strings, names, error messages and signatures from the request verbatim and
lists the requirements item by item, because a summary drops them.

`--area` names the risk area the change touches, so its risk floor applies (`dispatch --help` and
`route --list` name them); `none` says it touches no such area. For `FEATURE`, `BUG_FIX`, `REFACTOR`
and `CONFIG` a `dispatch` without it exits 1 with nothing recorded (`--dry-run` aside); other types
get a note that no floor was applied. In a typed run of those four, `budget spend` or `record` pays
for a subagent only with `--area <area|none>`, and an invalid value never pays.
`--files a,b` names the paths the shard changes; an area they imply (security code: gates, guards, sanitizers, permissions, ACLs, RBAC, CORS, CSP, sandboxes, CSRF/XSS, crypto, ciphers, HMAC) replaces a `none` or lower `--area` unless `--area-reason "<why>"` keeps the named one, and a `decided:` line names the files.
**The run's area is a shard's floor only without the shard's own evidence.** The files this session already touched in a risk area (the run's area) raise a shard that names no `--area`, and one that gives `--area none` with no `--files` (nothing shows it stays out of them). A shard that gives `--area none` and `--files` that imply no risk area is seated at its own floor: the run's area does not apply to it. A review or re-review covers the run's changes and keeps the run's area. Either way a `decided:` line says whether the run's area was applied and why; `--area-reason` still keeps a named area. A security, auth or payments floor is never lowered for a shard whose `--files` or declared `--area` name that area, and the review's under-declared check (below) routes at the area of the files the run actually changed.

**Enforcement tasks (area `security` or `auth`).** The decision phase freezes an acceptance matrix (must refuse, must allow, known gaps), and the `tdd` brief has the tests written from it, one test per row.
**Reviewer charter** (a review or re-review on area `security` or `auth`, or any review after a failed one): check the regressions and every matrix row; a new heuristic bypass is a finding too, and a security escape is a blocker.
**A re-review on `security` or `auth`** (`--phase re_review`) checks the fixes of a round the first review already read in full, so it is routed one tier below the first review (X T4 becomes X T3), never below the area's implementation floor, and the reviewer stays independent. The brief's `why` lines say so. Other areas, payments included, keep their review floor.
**Review findings.** Every review brief says: APPROVE only when the review found nothing; any real defect, a minor one or a nit included, is a BLOCK (`review record --verdict BLOCK --findings N`; an APPROVE with findings is refused). The reviewer reports every finding in one pass; the next implementer round fixes every finding, and a new reviewer reviews again, except after minor findings whose fix passes the delta check (with no `--reopen` and no fix-loop breaker on that first round after the BLOCK); the delta check is stated in [verification](verification.md). No finding goes to a later round; every finding is settled in this run: when the delta check stands in for the new review, each goes on the work list and is settled there with its check. No "skip or fix?" question is needed to fix one. An item that is no defect (a documented known gap, an action only the user can do, a false positive) is not counted as a finding.
**A review of the fix only.** When the last verdict recorded sent the work back and the worst finding of its round is minor or nit, the brief of a `review` or `re_review` shard says `review brief: fix only`: the fix of each named finding, the callers of what it changed, and the tests. A blocker or a major found there is still a BLOCK. That review keeps the first review's seat: no step up, no exploration, no advisor. After a blocker or a major in the round, after an APPROVE, for a role that has not reviewed the change, and when the user reported the work broken after that review was dispatched (or `--reopen` declared it), it is the full review.
**A `SendMessage` that resumes an implementer** after a review or a user complaint is a fix round, held like a restart (fix-loop breaker, decision phase, advisor, `systematic-debugging`) and counted. A resume with no review or complaint since the implementer last started is mid-work: it is no fix round and is not counted. A `SendMessage` resumes a subagent by its id or by the name it was started with. One sent to a reviewer is no review by itself: a reviewer resumed after the last change counts once it executes a check that writes nothing into the project. Codex's `send_input` (by the spawned agent's `id`) counts exactly as a `SendMessage`. A resume by a type several implementers of the run share names none of them and counts no round, except while a fix round is owed: then it is that round, held and counted, with a note. A fix round over delivered work never takes an exploratory upgrade.
**A confirmation is not a task.** A request file holding only a confirmation ("yes, continue"), or a confirmation with a short reference to what it confirms ("yes, continue with group 6", "ok, go ahead with the plan"), is no evidence of complexity (MODERATE default), and the brief asks for the agreed scope in the subagent's brief. A confirmation that adds work ("yes, and also add X to Y") is an instruction and is read as one.
**An OPS run** (`run start --type OPS --pre "<state before>" --rollback "<how to undo>"`) is the type for ssh, server and deploy work. It is opened with the state it starts from (`--pre`) and the way back (`--rollback`), changes no project source file and no risk-area file (that is a reviewed FEATURE or BUG_FIX run), and closes only after a check command ran after the last change.

Pass the model and thinking level from the brief in the dispatch itself: a subagent does not inherit
them. `--dry-run` decides without writing the ledger. **Enforced:** the flow gate refuses a
subagent start with no typed run open, or with no `dispatch` (or `budget spend`) before it — one
dispatch pays for one subagent — and `doctor` reports `denied_dispatches`. Run each `dispatch` as the only command in
its Bash call: a call the gate refuses runs none of its commands, and a `dispatch` chained on it pays for nothing.
`LLM_ORCHESTRATOR_NO_ENFORCE=1` turns the refusal into a reminder. Running `route`, `strategy decide` and `budget spend` separately is the same
thing in three steps.

**Order, enforced when a subagent starts (`FEATURE`, `BUG_FIX`, `REFACTOR` runs).** Three starts are
refused until the step before them happened. (1) After a `dispatch` or `strategy decide` of the run
answered `advisor`, a subagent that writes waits for the consult: the `advisor` subagent started, or
`strategy advisor --run` answered. A consult that fails, answers nothing or is refused by the
frontier budget is recorded and releases the hold with a note, so no run waits on a model that
cannot answer. (2) In a `FEATURE`, the implementer (`backend-fixer`, `frontend-fixer`,
`frontend-specialist`, `general`) waits for `dispatch --phase tdd` and a started `test-engineer`;
a generic writer (Claude Code's `general-purpose`, a Codex `worker` or `default` child) is held like
`general`, and a SIMPLE feature (declared on a routing call, or read from the request) owes none.
(3) An implementer started once an earlier one's work exists (a subagent changed or ran something
since, or a reviewer started) waits for the `systematic-debugging` skill, loaded by the main
thread; its prompt states the reproduction on real objects built the way the library builds them
(a factory, a fixture from the repo's own tests, a real call). A hand-built stand-in that fails
proves nothing about the code. Only the user waives them, after an answered question:
`tools skip advisor`, `tools skip tdd`, and for (3) `tools skip workflow.systematic_debugging`.
`LLM_ORCHESTRATOR_NO_ENFORCE=1` waives all three. The CLI's advisor records carry the session that
wrote them, so one session's consult neither holds nor settles another's.

**Before the advisor is called (any typed run).** The near strategy cards and the project memory are
looked at, and the outcome is recorded: `llm-orchestrator strategy match --near --task-type FEATURE --phase plan --tags <a,b>`
(the cards near the task: the same area, a shared tag, the same type in another phase), a MemPalace search or
the memory notes, then `llm-orchestrator strategy consider --task-type FEATURE --phase plan --card <id> --memory-checked`
(use card X: a dispatch of the class injects it and skips the learning step's advisor consult; a review streak's advisor
still starts) or
`llm-orchestrator strategy consider --task-type FEATURE --phase plan --none --reason "<why nothing fits>" --memory-checked`
(continue the advisor call). The `advisor` subagent's start and `strategy advisor --run` are refused until a
`consider` row of the run exists for the type and phase of the advisor's dispatch. `--none` is always accepted,
so the hold never blocks a consult; it is waived with the consult (`tools skip advisor`). A dispatch whose
learning answers `advisor` prints both commands.

**The advisor's seat.** `dispatch --role advisor` seats the frontier tier (F T3; on Claude Code the top tier's
family, `topFamily()` in lib/model-families.mjs, passed as `model: "<family>"`), whatever the phase pair or the complexity, with no equal-score swap. It
is a frontier dispatch of kind `advisor`, outside the 10% cap: the cap is for tier F seats on normal tasks, so the
advisor is never refused by it and is not counted in it (`budget status` shows `advisor_count` apart). A tier F seat
that reviewer independence picks is free when it costs no more than the reference (the first admitted non-F seat, else
the mapped one; within the same-price share) and scores higher (an equal-score seat, counted against the cap like any tier F dispatch). Any
other F seat is a paid step-up, taken only with room under the cap and no admitted non-F seat; it counts like any
normal-task F seat. When the budget refuses a paid pick at spend time (the cap filled after dispatch read it), dispatch
drops it and routes the seat again with `--frontier-spent`; the brief and the ledger carry that seat. When the budget
refuses the routed tier itself, dispatch routes the seat again at the lower tier (`route --tier <tier> --frontier-spent`
with the same ledger, lowering only) and runs that seat and its equal-score decision. An exploratory upgrade is seated
the same way: dispatch routes the pair again with `route --explore F` (the cheapest seat that scores clearly above the routed one, on tier X or F,
no swap) and runs that seat; the brief, the ledger line and the decisions row name it, and the gate holds the start to
its family. When route finds no such seat, or the budget refuses the exploration, the dispatch runs on its
routed seat and records no exploration. Every dispatch, whatever its kind, takes its seat only from route's `seat` for
the pair it runs on: the tier it prints is the tier route decided (`routed_pair`), and a seat that is not blocked always
names a model and an effort. The gate accepts the start on the printed model and refuses one on a lower model.

**Review streak (`FEATURE`, `BUG_FIX`, `REFACTOR`).** The streak is the number of trailing BLOCK verdicts
(`review record --verdict BLOCK`) of the open run whose worst finding is a blocker or a major (no `--worst` counts as a major); an APPROVE, a new run, or a `--reopen` after an APPROVE
starts it at 0. At 2 the next fix round is not one more of the same kind:
- The gate refuses an implementer start (`review_streak`) until an advisor or a plan subagent (the
  `orchestrator` role or the built-in Plan) started after the last BLOCK. At 2, 4 and 6 in a row (`advisor_at` in
  `registries/learning.json`) the advisor is owed: only an advisor that started after the last BLOCK releases the
  hold, and a plan subagent alone does not. A dispatch alone releases nothing.
  Brief that subagent with every BLOCK finding: it re-analyses the strategy, the fix plan and the checks, and
  states the invariant in one sentence. A `test-engineer` start is never held.
- `dispatch` prints `escalation:` lines: the streak, the stepped seat and the pre-review checklist (the
  invariant in one sentence with no "or" and no "unless"; one property test of it; the predicate defined in one
  place; no deadlock, every refusal names a command that clears it; the full suite run as its own command).
- Seats: an implementer goes one tier up (an X seat takes one thinking level more instead; never tier F), the
  `test-engineer` takes one thinking level more on its tier, and the reviewer keeps its seat. With no higher
  seat the brief says `degraded: escalation`.
- Review briefs: every review brief states the BLOCK criteria from round 1 (any real defect, a minor one or a nit included, is a BLOCK). From a streak of 2 they carry registries/learning.json `review_streak.block_criteria` ("any real defect, a minor one or a nit included, is a BLOCK ...; APPROVE only when the review found nothing; no finding goes to a later round"), ask for all findings in one pass and for the invariant in one sentence.
- At 4 in a row the refusal says to ask the user through the question tool: redesign, descope or continue.

No deadlock: the advisor path (`dispatch --role advisor`, `strategy consider`, the start) and the plan path
(`dispatch --role orchestrator`, the start) both clear it. Only the user waives it, after an answered question:
`tools skip review_streak`, which holds until the next BLOCK. `LLM_ORCHESTRATOR_NO_ENFORCE=1` turns it off.
The closed run's history row carries `review_streak`, the largest streak of the run.

**Enforced in a typed `FEATURE`, `BUG_FIX` or `REFACTOR` run.** Subagents make the changes: the
main thread's edits, shell writes and writing interpreter runs on project files are refused (Claude
Code and Codex; OpenCode and Kilo are review-only). The run is closed only after a reviewer started
following the last change has also executed a check (a test runner or a script; reading is not one):
`dispatch --phase review --role code-reviewer`. After a close refused because the reviewer ran nothing, a newly started reviewer is
accepted even if it runs nothing too, and recorded as `review.executed`.

### Follow the router, or declare the deviation

The brief is the router's answer and its reasons. Up to six short lines carry the evidence: how many earlier tasks of
this class the ledger holds (and what they explored or declined), the cost of the chosen tier against the tier below,
for an exploration what it measures and the command that settles it (`strategy explored ... --result same|different`),
and one `to deviate:` line naming the flag for a different choice. Follow the brief; when you disagree, say so on the
dispatch, with a reason, never by starting another model:

- `--decline-upgrade "<reason>"` stays on the tier below a step-up or an exploration. The ledger line records
  `declined` with the reason, and `llm-orchestrator report` lists every decline.
- `--area-reason "<why>"` and `--complexity-reason "<why>"` keep a lower area or level than the one read from the
  files or the request.
- `--reopen "<reason>"` lets an implementer start after the run's reviewer recorded an APPROVE (below); recorded.

**Enforced (Claude Code):** a subagent start is matched to a `dispatch` of its role that no start used yet and that
printed the family of its Agent `model`, and uses it up: the latest open one (unused, and not superseded: below), or an
earlier open one whose route (its tier) is not weaker than the latest open one's. With none, the start is refused, so parallel starts of one role
routed apart each need their own dispatch. A start whose prompt carries the brief of an unused dispatch (its marker, or
its first line) takes that one first, in any order: of several the strongest route, then the latest that printed this
call's model, then the latest. A later `--decline-upgrade` dispatch of the same brief answers the stronger one while that
one, or a newer one of the brief, is open. A weaker one is taken only when
every later, stronger one has another brief and no BLOCK and no `--reopen` lies between them. A start that
carries no brief takes an earlier dispatch only when its route is not weaker than the latest open one's. A refusal names the one next step. A
superseded dispatch seats no start: once a later dispatch of its role and brief has a higher tier, used or not, the
earlier one is out, unless a `--decline-upgrade` dispatch of that brief came after the stronger one. Run `dispatch`
again for a new start. A call with no `model` runs the agent definition's model, else the main thread's (from SessionStart); when
neither is known, only a dispatch that printed the lowest Claude alias (`haiku` today) is held. A role-less
dispatch, or a run the CLI did not open (`run start`), sets no expectation.

**The brief is the router's input.** `dispatch --brief-file <path>` reads the brief the subagent will get: the
complexity is the larger of what the request and the brief imply, and the `complexity` line names the brief when it
decided. The dispatch prints one marker line; the start is refused unless its prompt carries the brief's first line or
that marker.

**Declared area against the files changed.** A review dispatch compares the area the run's implementation dispatch
declared with the area of the files the implementers changed. When the declared one was lower, the review routes at
the real floor, a `decided:` line says so, and the ledger line records `under_declared` (area names only) once a run.

**The reviewer's verdict.** `llm-orchestrator review record --verdict APPROVE|BLOCK [--findings N]` records it (every
review brief says so). APPROVE means the review found nothing: `review record --verdict APPROVE --findings N` with N > 0
is refused (exit 1). A reviewer that ended owes a verdict recorded since it started: `run close` is refused until it is
recorded. Where the harness reports the reviewer's final message, the gate reads it with the one reader (`readVerdict`,
lib/security-review.mjs): what it records (a BLOCK, an APPROVE, or an owed entry) is decided by the reviewer grammar in
policies/verification.md (Reviewer grammar), and a recorded verdict lifts an owed entry. After an APPROVE that stands, a new implementer start in the run is
refused unless its dispatch says `--reopen "<reason>"` (a defect seen after it is fixed that way, then reviewed again); an
APPROVE recorded over a BLOCK with no fix and no later reviewer delivers nothing, and that BLOCK's fix round needs no `--reopen`. After a BLOCK with findings, the first implementer round after it is the fix round: it owes neither `--reopen` nor the fix-loop breaker (no plan
dispatch, no class-level brief); the review's finding list is its decision. It owes one step: the `systematic-debugging`
skill, loaded by the main thread when it is not loaded in the run and not waived (`fix_round`); once loaded it is not
owed again. From the second BLOCK in a row the review streak holds as below.
An APPROVE recorded with findings by an older version is still read: each of its findings goes on the work-item list (`llm-orchestrator todo add --kind finding --source review --title "<finding>"`) and they hold the run close (the gate refuses `run close`) while those findings outnumber the review finding items the run added.

**Money runs: the end-to-end question and the sandbox minimum.** A typed FEATURE, BUG_FIX, REFACTOR or DEPLOY run is a
money run when a dispatch named a money area (`payments`, `in-app-purchase`, `store-billing`, `refund`, `entitlement`),
when a writer changed a path with a word of the money table (payment, billing, checkout, invoice, subscription, webhook,
purchase with their forms and compounds; pay, paypal, iap, vat, stripe, trial, tax, refund, paywall, chargeback, payout,
coupon, entitlement, receipt as exact forms; the pairs pricing+table and ledger+balance; any case; test, docs,
vendored and generated paths aside), or a path of `money.paths` in `.orchestrator/done.json`. Its `run close`
is refused until the user answered the question, asked through the question tool after the last money change: "This change
touches money. Run an end-to-end test in a local sandbox that simulates production (payment provider test mode, webhooks,
API calls)?" (yes / no), and the answer was recorded with `llm-orchestrator e2e --answer yes|no [--note "<text>"]`. A yes adds
the work item "end-to-end sandbox test of the money path", which holds the close until it is done with evidence; a no is
printed by the close as "e2e declined by the user". Only an answer recorded through `llm-orchestrator e2e` after the user
answered that question (as printed) counts; `e2e --answer` is refused before it. Only the user waives the question: `tools
skip e2e` after an answered question, or `LLM_ORCHESTRATOR_SKIP_TOOLS` in the environment the harness starts with, which is
read once when the run starts (set it before starting the harness, then start a new run; a later change is ignored); an
`orchestrate-core: skip e2e` line is ignored, and nothing the assistant runs or writes reaches that snapshot. A dispatch of a money area prints a `next:` line naming `llm-orchestrator e2e`; the test-engineer and
provider-webhook-specialist briefs carry the minimum.

The sandbox minimum, for the test-engineer and the provider-webhook-specialist alike:
- the payment provider in test mode with a local webhook listener (for example `stripe listen`) forwarding to the local server;
- provider webhook events delivered with valid signatures and with an invalid signature, which must be refused;
- store and in-app purchase notifications replayed locally with signed fixtures (Apple signed transactions, Google real-time developer notifications);
- API calls through the real HTTP routes, not by calling functions;
- the paths: success, card decline, 3DS/authentication required, cancel, refund, a duplicate webhook delivery (idempotent), out-of-order delivery, a second trial or duplicate purchase refused;
- a controllable clock for trials and renewals, and the database state asserted after each path;
- teardown of every resource the run created;
- the report labels each layer REAL (a real provider test-mode call) or SIMULATED (a local fake) and states what was not covered.
Never use live keys or real cards, and never print secrets.

A promise to "test before enabling" is not something the gate can see, so it is written down: enabling a money feature in production is a work item `enable <x> in production` that waits until the end-to-end item is settled (done, or the user declined the e2e test).

## Clean Session Protocol

Long tasks use short, bounded sessions. Do not carry the full transcript into every phase.

- **One session owns one phase**: evidence, RED tests, one builder scope, review, or verification.
- Prompts pass **compact drawer references** (`task:{id}`, `flow:{id}`, `hypothesis:{id}`,
  `ownership:{id}`), owned files, acceptance criteria and exact commands. Do not paste full logs or
  prior transcripts.
- **Never dispatch broad prompts.** First create small `PlanShard` records, each with one objective,
  one role, one scope, one output drawer, dependencies, acceptance checks and `max_iterations` 8–15.
- Split complex tasks by provider, layer, flow or verification stage. **Minimum fan-out: 2 agents
  MODERATE, 3 COMPLEX, 4 CRITICAL** when independent work exists. Parallel groups: **2–6 agents**,
  **maximum 8 active shards** before synthesis. Split a shard at >1 hypothesis, >1 write owner, or
  >5 checks.
- Require **disjoint ownership** for parallel writers. Keep contract decisions, migrations,
  integration and synthesis sequential.
- Batch at most **6–8 tool calls**, then write a compact memory checkpoint: current phase, files,
  evidence, blockers, next command. Write the checkpoint before compaction, at the first
  context-pressure warning, or after roughly **70% of the session budget**.
- **Terminal conditions** for a session: `Maximum steps reached`, context compaction, or tool
  disable. Never resume an exhausted context; start a fresh session from the checkpoint. At 70% of
  shard budget, stop safely, persist the handoff and dispatch the remainder as a new shard — never
  wait for hard step exhaustion.
- If a managed session is busy without a diff or handoff after one bounded observation window,
  prompt once; if still idle, stop it, preserve its worktree state and start a fresh scoped session.
- **Never dispatch builders before G3 RED.** Never run overlapping writers on the same files. Verify
  worktree path, `git status` and `git diff --stat` before integration.
- Record `base_branch`, `source_branch`, `source_commit`, `worktree_path`, `worktree_owner` and
  `cleanup_state` in `flow:{task_id}` before dispatch. Only the orchestrator cleans managed
  worktrees; dirty, unmerged, external or unknown-provenance worktrees stay untouched and block
  close.
- **G4 requires fresh GREEN evidence. G5 requires read-only review after integration. G6 requires
  domain smoke checks. A builder report never substitutes for local diff/test evidence.**
- Keep handoffs compact (target ≤50 lines) with exact commands, exit status, changed files and known
  gaps. Handoff schema: `task_id`, `phase`, `status`, `owned_files`, `commands`, `evidence`,
  `blockers`, `next_action`.

Configured `steps:` values are agent iteration budgets. Per-turn and per-tool runtime limits are
external harness limits; project configuration cannot raise them.

## PlanShard schema (minimum)

```json
{
  "shard_id": "phase.concern",
  "phase": "EVIDENCE|RED|BUILD|REVIEW|VERIFY",
  "objective": "one measurable outcome",
  "agent": "role",
  "mode": "RO|RW",
  "scope": ["owned files or provider surface"],
  "outputs": ["drawer or commit artifact"],
  "depends_on": [],
  "acceptance": ["exact checks"],
  "max_iterations": 12,
  "restart_count": 0,
  "status": "pending",
  "routing": {
    "pair": "S T2",
    "tier": "S",
    "thinking_level": "T2",
    "model_requested": "<model-id>",
    "effort_requested": "medium",
    "model_effective": "<model-id>",
    "effort_effective": "medium",
    "review_floor": "S T3",
    "independent_review": false,
    "selection_reason": "FEATURE/implementation flow phase → S T2",
    "inventory_revision": 7,
    "price_source": "Artificial Analysis Intelligence Index v5.1.0 (2026-12-20) via models/model-thinking-data.json; list price <provider pricing URL> as of 2026-12-09",
    "est_usd_per_task": 0.9544
  }
}
```

A shard may also carry a `learning` block beside `routing`, written from the output of
`llm-orchestrator strategy decide`. It has seven fields — `action` (`inject`, `advisor`, `explore` or
`normal`), `strategy_id`, `strategy_scope` (the scope the card of that id is stored in),
`strategy_status`, `budget_kind`, `capture`, `reason` — and it never
replaces or extends the routing block. See [learning](learning.md).

## Per-shard cost-aware model selection (Mandatory)

**Model and thinking level are chosen for every shard, at dispatch time, against the live inventory —
never once per task.** A shard whose `routing` block is missing or partially filled is not
dispatchable and fails G0.

- The selection is the `classify()` → `rankModels()` pair from [routing](routing.md), run with that
  shard's role, phase, task type, area, risk, complexity, `context_tokens`, harness and the live
  inventory. `lib/dispatch-contract.mjs` implements it: `buildShardRouting(shard, options)` for one
  shard, `buildShardContracts(flow, { inventory, harness, includeCandidates })` for all of them.
  Every shard is seated at the plan's complexity (`flow.complexity`, or the option; a shard may name its
  own), exactly as `estimateFlow` seats that phase; with no harness and no provider named it is priced
  across the model registry, and a named harness with no ladder and no inventory blocks. The harness, the
  review-streak thresholds, the step-up and the writer pair are read the one way `estimateFlow` and `route` read them;
  a shard that names only `writer_effort` gives the effort of the plan's or the ledger's writer, as
  `route --writer-effort` does. The plan's frontier window counts exactly what `budget spend` records, one line
  per shard and no pad (the fan-out minimum is the estimate's planning assumption; a plan below it warns, see "Size
  the fan-out to the evidence" below), and every shard is seated at the ledger and frontier window of every shard
  routed before it, in spend order (dependency order, ties by the flow phase's place; a shard of the same phase
  included), as `dispatch` routes each shard after the spend of the one before. One decision seats every surface
  (`seatDecision` in lib/router.mjs): a blocked seat carries one reason (`blockedReason`: no ladder, no eligible
  model, or no eligible review model) and describes no seat (no model, effort, cost, ledger entry or start line);
  `dispatch` puts a `next: BLOCKED: <reason> ...` line first when its seat is blocked and reads its seat only from
  route's `seat` field.
- The thirteen `routing` fields are `pair`, `tier`, `thinking_level`, `model_requested`,
  `effort_requested`, `model_effective`, `effort_effective`, `review_floor`, `independent_review`,
  `selection_reason`, `inventory_revision`, `price_source`, `est_usd_per_task`. These names are
  canonical. They appear with exactly these names in
  [routing](routing.md) ("Dispatch metadata"), in [protocol.md](../protocol.md) and in
  `schemas/capability-contract.schema.json`. Never introduce a synonym.
- Two shards with different roles or phases resolve to **different** pairs. One pair for a whole flow
  is a routing failure, not a simplification.
- **The tier floor is never lowered to fit an inventory.** If nothing eligible for the resolved tier
  is exposed, take the next eligible exposed model *at that tier*; if there is none, set
  `blocked: "no eligible model"` and stop the shard. Never silently downgrade below the floor, and
  never fill a risk-floor review seat with a candidate model.
- `buildShardContracts` returns the **flow ledger**: the tier histogram against the target
  distribution, mean `$/task`, blocked shards and the warnings — reusing `estimateFlow` for the
  reference estimate. That ledger is what the cost discipline in [routing](routing.md) is measured
  against.

### Re-routing when the inventory changes mid-flow

A model-not-found error, a rejected effort value or a quota change invalidates the inventory, not the
flow. Refresh the inventory and **re-run selection for the remaining shards only**
(`rerouteRemaining(flow, inventory)`): shards already integrated, running or cancelled keep the
routing they were dispatched with — rewriting it would falsify the ledger. Record the new
`inventory_revision` and the re-routed shard ids in `flow:{task_id}`.

## Permission profiles

| Profile | Required access | Rules |
|---|---|---|
| `RO` | `read`, `bash`, `mcp`, `skill`; `edit: deny` | Evidence and review only. No provider writes, code edits or migration changes |
| `RW` | `*`, `bash`, `edit`, `mcp`, `skill`, `task: allow` | Full MCP/skill/task/bash access. Edits only files listed in `ownership:{task_id}` |
| `ORCHESTRATOR` | `read`, `bash`, `mcp`, `skill`, `task`; `edit: deny` | Coordinates and gates. Dispatches RW agents; never edits application code |

If a delegated RW session reports `bash deny *`, `edit deny` or MCP access denied, stop that
session's work, record `permission_recovery_pending` in `flow:{task_id}`, and run the session
recovery protocol before G3. **Never work around a denial by asking a builder to skip tests or to use
raw shell.**

MCP write calls remain subject to task ownership and phase gates even when the profile is `RW`.
Provider state changes require evidence, an idempotency plan and post-write verification.

## Permission preflight and session recovery

Every delegated phase must prove its required access before task-specific reads, edits, tests or
provider calls. Agents that require shell access run only this non-mutating preflight first:

```sh
command -v rtk && rtk --version
```

Required startup MCPs prove access through their non-mutating initialization calls: a memory
task/session lookup, and a documentation library resolution when docs apply. A required domain MCP must use its narrowest read-only status/list operation before any
provider write.

If any required tool is denied:

1. Do not retry the denied call, run cleanup commands, edit files or substitute a weaker
   verification path.
2. Write `permission_recovery:{task_id}:{phase}:{role}` while memory remains available. Include
   `blocked_permission`, `blocked_pattern`, `source`, `preflight_command`, `required_profile`,
   `restart_count` and `next_action`.
3. Return the same structured fields in the handoff when memory is unavailable.
4. Initialize `restart_count` to `0` in `flow:{task_id}` for every phase/role. The blocked agent
   echoes that value; the orchestrator increments it immediately before a recovery launch.
5. **The orchestrator, not the blocked agent**, stops the failed delegated session and starts one
   fresh session for the same role and phase with that role's declared profile. Prefer a managed
   worktree session where the harness provides one; otherwise use a fresh scoped task session.
6. Allow **one** recovery launch per `task_id + phase + role`. A second effective denial is terminal
   `permission_blocked`: record the exact denial and state that only a human can launch or approve a
   non-restricted session.

**Effective permission precedence**: permissions are evaluated after project, global and session
layers. A `source:session` deny wins over a project or global allow and cannot be repaired by
configuration — the only automatic recovery is one fresh delegated session. Never broaden static
permissions to hide that fact. Session-level bash denial is independent from an MCP server's
permission.

## Subagent streaming recovery

When a child dispatch returns `Streaming response failed` and the runtime declares the session
resumable with a child ID, recover it before reporting any result:

1. Record `subagent_stream_recovery_pending` in `flow:{task_id}` with the failed child session ID,
   phase, role and `resume_count: 0`.
2. Call the dispatch tool again with that exact child ID, a compact continuation prompt and the
   original phase contract. The child keeps its context; do not create a parallel replacement while
   it is resumable.
3. Allow at most **three** resume attempts per child. Increment and persist `resume_count` before
   every call.
4. On success, merge its handoff into the original phase and continue normal gates without exposing
   the transient stream error to the user.
5. If the runtime reports `not a child of the current session`, **never retry that ID**. Start one
   fresh scoped child only when `flow:{task_id}` contains the original phase contract and ownership;
   otherwise record terminal `subagent_resume_unavailable` with the exact runtime error.
6. After the three-attempt budget, stop the child, write its last known phase state and evidence to
   memory, then start one fresh scoped child from that handoff. Do not reuse an exhausted context.

Never retry after a completed child handoff, and never duplicate a child that may still be running.
This applies only to runtime-declared resumable streaming failures — not cancellation, permission
denial or ordinary task errors.

## A start stopped by a safeguard

The harness can report that the provider declined a request. This is not a stream failure and not a
permission denial, so do not send the same prompt again and do not resume that child. What follows
depends on the category the harness reports:

- **`reasoning_extraction`.** The request asked for written-out reasoning, or looked as if it did.
  Remove that part, and do not use `sequentialthinking` again in that session: write a plain note
  instead. Then start one fresh child with a summary of the finished work.
- **Any other category (`cyber` among them), or none reported.** Stop that shard. Never reword the
  request to get past it. Tell the user what was declined, and let them decide.

## Decision notes

A decision note is a short record of an important decision, so that a later session or a reviewer can
check it. It is recommended, and never a condition for a start, a hold or a close.

**When.** A choice between real options that is costly to reverse, a diagnosis with competing causes, or
a plan in a risk area. Routine steps need none.

**What.** Four parts, at most about 120 words, written after the decision is made:

- **Decision**: what was chosen;
- **Options**: what it was compared with, and why each lost;
- **Evidence**: `file:line`, a command and its result, a source;
- **Open**: what is not settled yet.

**Where.** A plain note (a work list item, a strategy card, a shard report) or the `sequentialthinking`
MCP tool. Both count the same. Load the tool only when you will use it, and do not tell subagents to
use it.

**One rule for every prompt and brief.** Never ask a model or a subagent for its reasoning, its thoughts
or its transcript. Ask for the result, the evidence and a summary of the actions taken.

`sequentialthinking` is an **MCP tool, not a skill**. Call it with the complete schema:

```json
{
  "thought": "Decision: keep the session table and add an index. Options: a new table (needs a backfill), a cache (stale reads after logout). Evidence: src/session/store.ts:88 scans the table; EXPLAIN shows 410 ms before and 3 ms with the index. Open: the index build time on the production copy.",
  "nextThoughtNeeded": false,
  "thoughtNumber": 1,
  "totalThoughts": 1,
  "isRevision": false,
  "revisesThought": 1,
  "branchFromThought": 1,
  "branchId": "",
  "needsMoreThoughts": false
}
```

Schema constraints: `revisesThought` and `branchFromThought` are integers >= 1 even when
revision/branch is false. Use `1` as the sentinel. Never send `0`, `null`, or omit them. On Kilo and
OpenCode the permission key is `sequentialthinking_sequentialthinking`; on other harnesses use the
runtime's discovered tool identifier and never hard-code one from another host.

## Dispatch contract

Before dispatching any agent, the orchestrator discovers loaded MCP servers, built-in tools, project
skills, workflows, CLI tools and agent permissions, then writes into `flow:{task_id}`:

`available_tools`, `required_mcps`, `required_skills`, `required_workflows`, `required_cli_tools`,
`permission_profile`, `rtk_preflight`, `fallback_plan`, `degraded`, `used_mcps` (filled on return),
`restart_count`, `max_iterations`, `inventory_revision` and the shard's `routing` block.

These fields are the concrete projection of one typed contract: each capability the child needs is
declared as **required** or **optional**, with its kind (MCP / skill / workflow / CLI / role), its
phase and its fallback. The agent must report each required MCP call — or its explicit
unavailable/error result — in `used_mcps`. **Silent omission is a gate failure.**

Each child brief carries: objective, phase, file ownership, acceptance checks, project invariants,
relevant evidence paths, capability bindings, requested model/effort and budget. The child reports
back loaded workflows and skills, actual tools used, effective model/effort, evidence, substitutions,
skipped optional items and missing capabilities. Children inherit recorded refusal decisions so none
of them repeats an installation recommendation the user already declined — but a declared degraded
mode is carried into the child brief, not hidden from it.

Child effective access may differ from the parent's. Verify the minimal read-only relevant access
before phase work, with no credential dump and no provider writes.

## Evidence reuse — no duplicate read-only passes

A read-only pass (deep dive, evidence collection, exploration) runs **once per chain**. Two RO passes
over the same scope with no write in between is a protocol violation — the second rediscovers what
the first already paid for.

- Every investigation/evidence phase writes its findings to an **evidence artifact** (findings,
  `file:line` refs, open questions). The artifact, not the agent's context, is the durable output.
- Planning consumes the artifact. The planner does **not** re-dispatch investigation "to be sure".
- Re-investigation is allowed only when (a) a **write landed** on files the evidence covers, or
  (b) the plan surfaces a **concrete, named gap**. Case (b) dispatches a *targeted delta-dive scoped
  to the gap only* — never a full re-sweep.
- Post-build verification and review read the diff and the artifact; they are not a re-investigation
  of the codebase.
- The orchestrator tracks per chain which scopes have evidence artifacts, at what revision. Before
  dispatching any RO agent, check that ledger and hand the artifact over instead.

## Clean-context dispatch — fresh subagent per task

Every new task, and every phase within a flow, launches a **fresh subagent with a minimal briefing**
— never an agent carrying the previous phase's (or previous task's) conversation history.

- Briefing = task statement + acceptance criteria + paths to evidence/plan artifacts + only the
  constraints that apply. Nothing else. State lives in artifacts; context is disposable.
- Small briefing → small context → the dispatch stays eligible for the **cheap tier** and stays under
  long-context pricing cliffs. An agent dragged through a long chain inflates every subsequent call's
  input cost and silently forces escalation the task never needed.
- The orchestrator is the only long-lived context. Workers are stateless between phases: the
  implementer does not inherit the planner's context, and the reviewer does not inherit the
  implementer's — the reviewer gets the diff plus artifacts. That is also what makes the review
  independent under the risk-floor rules.
- On Codex, this is the `fork_turns="none"` rule: bounded or no history forks, never full-history.
- Continuing an *existing* conversation with a subagent that already holds exactly the needed state
  is fine — the rule bans *inherited unrelated history*, not legitimate continuation.

## Harness dispatch primitives

| Harness | Dispatch | Plan | Worktrees |
|---|---|---|---|
| Codex | `spawn_agent` with `fork_turns="none"` | `update_plan` | git worktree (manual) |
| Claude Code | Agent tool | plan mode / todo list | git worktree (manual) |
| OpenCode | `task` tool | native plan/todo | git worktree (manual) |
| Kilo | `task` tool / `agent_manager` | native plan/todo | Agent Manager worktrees under `.kilo/worktrees/` |

Parallel work requires disjoint ownership and a real critical-path reduction; do not pad fan-out
beyond the minimums to satisfy an appearance of breadth, and do not fall below them when independent
scopes exist. A serial fallback is valid only where no required independence is lost — a reviewer's
independence is never negotiable.

### A shard ends where state ends

"No independent work exists" is the claim that most often excuses skipping dispatch, so it has a
definition. Work is **inline** only while it holds live state a fresh subagent cannot inherit — a
browser session mid-flow (cookies, a half-filled form, an open modal), an interactive SSH shell with
context, a REPL, a booted simulator — **and** each step depends on the result of the one before.
Everything around that chain is still sharded:

- Independent reads are never inline: log, metric and database queries, code search, config
  lookups. An SSH query that only reads is a stateless command, not a session — five of them are
  five W-tier evidence shards, not one inline chain.
- Size the fan-out to the evidence, not to the task type. **Live or large sources** — anything
  behind `ssh`, a remote database, a cluster or cloud CLI, an HTTP API, or logs too long to read
  whole — are where parallel W-tier collectors pay, and where the incident/investigation/research
  minimums apply. A handful of small local files is read faster inline than dispatched; plan it as
  one shard and do not pad the fan-out to look thorough.
- "Cheaper inline" is not a reason. The main thread runs at the flow's highest tier; the same reads
  on a W-tier subagent cost less per token and keep the orchestrator's context for synthesis.
- A tool that is not visible is not absent. On Claude Code the Agent tool can be deferred — search
  for it (`tool.discovery`) before concluding dispatch is unavailable.
- Declare the inline chain when opening the run: `run start --type <T> --shards <n> --inline
  "stateful:<what state>"`. The reason must name the live state; `run start` rejects any other
  reason, `FEATURE` and `BUG_FIX` take none, and an `--inline` declared only after a dispatch reminder is recorded as retroactive. Undeclared, a planned multi-shard run whose main thread keeps working
  with no subagent started gets one reminder from the flow hooks, and the audit counts it.
- Name the real seam you will split at, e.g. iOS simulator vs Android emulator: independent devices
  with independent state are parallel shards even when each one is inline inside.
