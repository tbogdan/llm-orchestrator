<!-- llm-orchestrator · created by Bogdan-Gabriel Torcescu · https://www.linkedin.com/in/bogdantorcescu/ · keep this credit when copying or deriving -->
# Orchestration Protocol

**Single entry point. Every request → pre-evaluation → optimal flow → dispatch → gates → verify.
No direct execution without planning.**

One exception, the light run: a single-part task with no risk area opens
`llm-orchestrator run start --light --type <TYPE>` and skips pre-evaluation and dispatch. See
[SKILL.md](SKILL.md#light-run).

## Entry and intent

Load the applicable project instructions, the current task authorization and the installed package.
Natural-language requests and native commands use the same protocol. A bridge cannot claim
successful injection unless the runtime actually loaded the skill. A missing package produces the
gap statement and the single installation recommendation described in `SKILL.md`, and an honest
native/manual fallback only after explicit refusal.

Commands express intent, not permission:

| Intent | Purpose |
|---|---|
| `task "request"` | Universal entry — classify, plan, execute authorized work, verify, report |
| `task-plan "request"` | Read-only: show the optimal flow without executing. No builders, no installs, no provider writes |
| `task-status [id]` | Read existing task state: phase, agents, gates. Never resumes execution, never probes models by inference |
| `task-cancel [id]` | Stop only agents/processes owned by the task; preserve changes and resumable evidence. Cancellation is not cleanup authorization |
| `task-verify [id]` | Run the applicable authorized checks and report evidence. Cleanup is a separate authorized operation |
| `incident-start` | Alias for an `INCIDENT` task |
| `incident-evidence` | Alias for the `INCIDENT` evidence phase |
| `incident-fix` | Alias for the `INCIDENT` fix phase |
| `incident-verify` | Alias for `INCIDENT` verification |
| `incident-close` | Alias for `INCIDENT` close (persist runbook + regression refs, then cleanup) |

The orchestrator generates the `task_id` before dispatching anything, writes `task:{task_id}` and
`flow:{task_id}`, and returns the `task_id` in its response so status, cancellation and verification
can target it.

## Pre-Evaluation (MANDATORY for every request but a light run, auto, <30s)

No dispatch, edit or shell command may precede this object. Opening the run
(`llm-orchestrator run start --type <TASK_TYPE>`) follows it immediately.

**Inline shards.** A run whose shards must stay in the main thread because they hold live state
(a browser session, an interactive shell, a simulator) says so when it opens:
`run start --type <T> --shards <n> --inline "stateful:<what>"`. `FEATURE` and `BUG_FIX` take no `--inline`, and in
`REFACTOR` runs file changes are still delegated. An `OPS` run (`--pre` and `--rollback` required) is the type for ssh, server and deploy work. Independent reads around that state
are still dispatched — see "A shard ends where state ends" in [dispatch](policies/dispatch.md).

**Trivial tasks.** A one-line, obviously scoped change (a typo, a version bump) may skip the full
flow, but only by declaring it: `llm-orchestrator run start --trivial "<reason>"`. The
declaration and its reason are recorded; an undeclared skip is recorded as a skipped flow. A bug
fix that needs a regression test, or any change across two or more files, is **not** trivial — it
is a typed run. A trivial run that grows past that line gets one reminder to reopen it as a typed
run, and the audit counts it as `trivial_overreach`. A trivial run lasts one turn. A trivial or light
run never replaces an open typed `FEATURE`, `BUG_FIX` or `REFACTOR` run. Skipping the
flow never lifts edit denial: under the orchestrator agent the trivial change is dispatched to
`general` (on OpenCode and Kilo the agent `generalist`); without an orchestrator agent it is made by the harness's default build agent.

```json
{
  "raw_request": "user exact words",
  "task_type": "INCIDENT|FEATURE|BUG_FIX|REFACTOR|INVESTIGATION|DEPLOY|CONFIG|REVIEW|RESEARCH|OPS",
  "domain": "<project domain from the bindings section>|FRONTEND|BACKEND|DB|INFRA|UNKNOWN",
  "complexity": "SIMPLE|MODERATE|COMPLEX|CRITICAL",
  "urgency": "LOW|MEDIUM|HIGH|CRITICAL",
  "requires_evidence": true,
  "requires_code_change": true,
  "requires_deploy": false,
  "estimated_agents": 3,
  "required_mcps": ["mempalace", "context7", "exa"],
  "required_skills": ["using-superpowers", "caveman", "search", "verification-before-completion"],
  "required_workflows": ["workflows/bug-fix.md"],
  "required_cli_tools": ["rtk"],
  "available_tools": [],
  "used_mcps": [],
  "permission_profile": "ORCHESTRATOR",
  "rtk_preflight": "command -v rtk && rtk --version",
  "fallback_plan": "sequential builders if the harness worktree manager is unavailable",
  "open_questions": [],
  "degraded": []
}
```

- `available_tools` is filled from live discovery (installed / loaded / callable / denied / unknown),
  never from memory or from a config file's existence.
- `used_mcps` is filled by each dispatched agent on return. Silent omission is a gate failure.
- `open_questions` accumulates every question that must go to the user — mandatory-tool gap, batched
  out-of-scope confirmation, destructive confirmation, genuine scope ambiguity. They are asked **once, together,
  through the harness's native question mechanism**; see [questions](policies/questions.md). An
  unanswered question resolves to `blocked_pending_user`, never to implied approval.
- `degraded` lists every mandatory item missing after an explicit user refusal, or, in a headless session
  or when the question tool fails or gets no answer, every one missing or not callable (never asked). A non-empty
  `degraded` array must be echoed as a `degraded:` line in every plan, handoff and final report.

### Capability check (part of pre-evaluation)

- Which agent roles exist and are relevant?
- Which skills, workflows, MCPs and CLI tools does this task type require?
- Are the required MCPs actually loaded and callable?
- Any conflicts with existing worktrees or in-flight flows?
- Does every selected agent have its required permission profile (`RO`, `RW`, `ORCHESTRATOR`)?
- Does the RTK preflight pass in each delegated session?

### Flow construction

Build a TaskFlow object with phases, `plan_shards`, parallel groups, dependencies, gates, risks and
per-shard `max_iterations`. Do not dispatch until every shard has scope, owner, outputs, acceptance
checks, `restart_count: 0` and its own `routing` block. The PlanShard schema lives in
[dispatch](policies/dispatch.md).

**Model and thinking selection happens per shard, at dispatch time, against the live inventory — not
once per task.** Every PlanShard carries `routing` with `pair`, `tier`, `thinking_level`,
`model_requested`, `effort_requested`, `model_effective`, `effort_effective`, `review_floor`,
`independent_review`, `selection_reason`, `inventory_revision`, `price_source` and
`est_usd_per_task`. A shard without a filled `routing` block fails G0. When the inventory changes
mid-flow (model-not-found, rejected effort, quota change), selection is re-run for the **remaining**
shards only. See [dispatch](policies/dispatch.md) and [routing](policies/routing.md).

## Task classification and flows

| Type | Triggers | Flow | Core agent roles |
|---|---|---|---|
| **INCIDENT** | production error, 5xx, stuck state, webhook failure, alert | Evidence → Hypothesis → Fix → Verify → Close | production-telemetry-collector ×N + route-data-flow-tracer → adversarial-skeptic → builders → code-reviewer |
| **FEATURE** | "build", "add", "create", "implement" | Plan → TDD → Build → Test → Review → Verify | orchestrator → test-engineer → backend-fixer / frontend-fixer → code-reviewer |
| **BUG_FIX** | "fix", "repair", "broken" | Reproduce → Evidence → Hypothesis → Regression → Fix → Review | investigation → test-engineer → builders → code-reviewer |
| **REFACTOR** | "refactor", "clean up", "extract", "simplify" | Analyze → Coverage → Incremental → Review | code-simplifier → test-engineer → builders → code-reviewer |
| **INVESTIGATION** | "why", "analyze", "how does", "debug" | Evidence → Synthesis → Challenge → Report | evidence collectors ×N → synthesizer → adversarial-skeptic |
| **DEPLOY** | "deploy", "release", "ship" | Pre-checks → Deploy → Smoke → Soak | production-telemetry-collector → test-engineer |
| **CONFIG** | "configure", "migrate", "set up" | Plan → Change → Validate → Review | backend-fixer → db-migration-author → code-reviewer |
| **REVIEW** | "review", "audit", "check" | Analyze → Report | code-reviewer → adversarial-skeptic |
| **RESEARCH** | "research", "compare", "find out", time-sensitive facts | Source → Extract → Corroborate → Document | research collectors ×N → synthesizer → adversarial-skeptic |
| **OPS** | "ssh", "restart", "deploy to the server", "rotate", cost or server work | Pre-check → Change → Verify | explore → general → test-engineer |

Model and thinking assignments for every phase come from the flow matrix in
[routing](policies/routing.md). Agent role names above are the generic roster; the project's
bindings section maps them onto the roles that actually exist in the consuming project.

## Universal gates

G0 Plan Approved → G1 Evidence/Requirements Complete → G2 Hypothesis/Design Valid → G3 Test RED →
G4 Build GREEN → G5 Review PASS → G6 Verification Complete

| Gate | Criteria |
|---|---|
| **G0** Plan Approved | Flow built, agents available, resources allocated, ownership defined, every shard has scope/owner/outputs/acceptance and a filled `routing` block |
| **G1** Evidence / Requirements Complete | All required inputs gathered; evidence artifacts written and indexed by scope and revision |
| **G2** Hypothesis / Design Valid | A single falsifiable hypothesis (bugs, incidents) or an approved design (features, refactors) |
| **G3** Test RED | A failing test exists for the exact failure or requirement, and it has been observed failing |
| **G4** Build GREEN | All tests pass, lint clean, build succeeds — on fresh local evidence, not a builder's report |
| **G5** Review PASS | No ownership conflicts, hypothesis/requirements addressed, full suite GREEN, independent reviewer where a risk floor applies |
| **G6** Verification Complete | Domain smoke checks pass for the affected surfaces |

Each gate resolves to `passed`, `failed`, `unverified` or `not_applicable`, always with evidence or a
reason, recorded in `gate:{task_id}:{phase}`. **`not_applicable` requires a written reason** — it is
never a default and never a way to skip a gate that is merely inconvenient. Documentation and
research tasks do not fabricate a RED test; they mark G3 `not_applicable` with that reason. Missing
named tooling changes the bindings, not the truth of the acceptance criteria. Independent review
required by a risk floor is preserved even under quota pressure.

## Advisor, strategy cards and the frontier budget

The frontier tier (F) advises at decision points and is capped at **10% of each week's dispatches**; at most 3%
are exploratory upgrades, inside that cap. What a frontier model decides is kept as a strategy card,
so the routed tier handles the same class of task next time. The rules are in
[learning](policies/learning.md); the sequence is:

| When | Command | Effect |
|---|---|---|
| Building a shard whose phase is a decision phase (plan, design, hypothesis, synthesis, analysis), or any shard about to use tier F | `strategy decide` | One action: `inject`, `advisor`, `explore` or `normal`; it prints the signature and the tags |
| Every dispatch | `dispatch` (it runs the spend) | Checks the cap and writes one ledger line in one locked step; a frontier dispatch over the cap falls back one tier |
| A dispatch that already happened without a spend | `budget record` | Writes the line whatever the cap says; warns when it was over |
| Before an advisor consult | `strategy match --near`, then `strategy consider` | The near cards and memory are looked at; `--card <id>` uses a card instead, `--none --reason` continues the advisor call. The advisor's start waits for it |
| After an exploratory upgrade | `strategy explored` | Same or different direction, kept per task class |
| After G4 and G5, when a card was used | `strategy outcome` | The card's counters move; status follows |
| After G4 and G5, when a frontier model was consulted and the task passed | `strategy add` | The advisor's answer is stored as a provisional card |

The cap counts what the orchestrator declares: no hook sees which model a harness ran, so a subagent started without `dispatch` is not capped.
A matched card or a spent cap never lowers a review floor and never removes an independent reviewer.
The `advisor` role is seated on tier F and is outside the 10% frontier cap (the cap is for tier F seats on normal tasks): it is never refused by it and not counted in it.
Two consecutive review BLOCKs in a run hold the next implementer until an advisor or a plan subagent started
after the last BLOCK (`review_streak`; details in [dispatch](policies/dispatch.md)).
A frontier review that a risk floor requires always runs and is counted.
A cheaper equal-score swap onto F (or one at the same price with a higher score) is the economical variant, not frontier work:
`dispatch` records it as kind `equal-score` (counted against the frontier cap and refused once it is spent, with the replaced seat and the saving,
or the score gain of a same-price swap, on the line); the advisor never takes a swap.
A security-area review brief always carries `policies/security-review-checklist.md`; with the Trail of Bits skills
installed the reviewer runs `differential-review` on the diff and `fp-check` on each finding, without them the dispatch
declares the gap (and names `semgrep --config auto` when semgrep is on PATH). The security seat's verdict rule: BLOCK when a finding of any severity is reported (HIGH, MEDIUM or LOW). The gate
counts every plain severity or rank record whatever its confidence or fp_verdict: a finding below confidence 8 is not
reported, and a cleared false positive is left out of the message as a record and explained in prose without the key words. Where the
harness reports a subagent's final message (Claude Code, Codex), the gate reads its finding records and counts that review as
BLOCK whatever its verdict line says, and it lifts only by the review lift rule: Except where the delta check lifts it (worst finding minor or nit), a BLOCK, read from a reviewer's message or recorded by command, lifts only when a change was recorded after it, a reviewer started after that change, and an APPROVE follows: that reviewer's, by its json block or the older last line, or `review record --verdict APPROVE` recorded after that reviewer started; an APPROVE recorded by command between a blocking reviewer's start and its end is set aside. Elsewhere
the reviewer applies the rule. Every such finding is fixed in this run: the next implementer round fixes every finding, and a new reviewer reviews again, except after minor findings whose fix passes the delta check (policies/verification.md); every finding is settled in this run: when the delta check stands in for the new review, each goes on the work list and is settled there with its check.
Every reviewer seat ends its final message the same way (policies/verification.md, Reviewer grammar): one fenced json block with its outcome, one finding per defect (rank, place, problem, fix) and the checks it ran. Here a finding of any rank is a finding, a nit as much as a blocker, so a block with a finding, or a BLOCK line of the older line grammar, is a BLOCK that lifts only by the review lift rule above. A block that does not count leaves the outcome owed and the close held; so does a message with none that the line grammar cannot prove: A message with no record, no BLOCK line and no exact APPROVE last line, or one the reader cannot prove, leaves its outcome owed.

## Work items

Every task and every finding goes on the project's work list (`llm-orchestrator todo`), so nothing known stays unfinished and nothing noticed is lost. The orchestrator speaks English: write titles, evidence and reasons in English, mapping the user's language onto them.

- **A new request** that arrives while work is open: add it with `llm-orchestrator todo add --kind task --title "<short summary>" --impact none|extends|conflicts`, and assess how it fits the work in progress: `none` (independent), `extends` (it widens the current work) or `conflicts` (it changes the direction; then give the adjusted direction with `--direction "<...>"`). The open items continue while the new one is done as well; a new request never replaces them silently.
- **A gap, issue or bug seen on the way** (while discovering, checking, researching, reviewing or reading your own work) is added at once as a finding: `llm-orchestrator todo add --kind finding --source discovery|check|research|self|review --title "<what>"`, even when it is separate from the task. Do not only mention it.
- **Finish an item**: `llm-orchestrator todo done <id> --evidence "<the check that proved it>"`. An item that is not needed is dropped with a reason: `llm-orchestrator todo drop <id> --reason "<why>"`. A finding is fixed in this run: there is no hand-off to a later run or batch. One that is not a defect, or that the user answered "skip" to, is dropped. Only an action the user alone can do (a key, a publish, their own config) is handed off, to the user, `llm-orchestrator todo handoff <id> --owner user --reason "<what the user must do>"`; a task is done or dropped, never handed off (one exception: a surface deferred to the user, `impact set --verdict deferred --owner user`, is added already handed off). `todo list` shows what is open.
- **Visibility is per project, blocking is per session.** Every session sees every item: the gate lists the open items when a request arrives, `run start` lists the handed-off ones (one with no user owner is NOT done: do it now) and any dropped finding not yet listed under NOT done, and `todo list` shows them all. An item blocks only the session whose key it carries (`todo add` writes the key from `LLM_ORCHESTRATOR_SESSION`, `CLAUDE_CODE_SESSION_ID`, `CLAUDE_SESSION_ID`, `CODEX_SESSION_ID` or `CODEX_THREAD_ID`): the gate refuses that session's `run close` while the item is open, and blocks its turn when it ends on a finished-sounding message with its own run or own work in that prompt (a question to the user or background work is not blocked; at most two blocks per prompt). This holds whatever run opened the item: a run that ends, is rotated, replaced, or closed as light or trivial settles nothing, and only `todo done`, `drop` or `handoff` does. An item with no key, or another session's, is visible only and blocks nothing. So under the flow hooks a `todo add` with no session key in its environment is refused, with the command to run instead (`LLM_ORCHESTRATOR_SESSION=<id> llm-orchestrator todo add ...`): an unkeyed item would be held by no one. On OpenCode and Kilo the Stop check is advice only; the rules above still apply.
- **The final report** lists what is done, what was verified and how, what is NOT done (each item `run close` lists under that heading, with its reason), and what only the user can decide, under the rules of the Definition of done below.
- **Self-review**: after a release-sized task on this package, read the run ledger, `llm-orchestrator report` and the shard reports through a read-only evidence agent; add what it finds as findings (`--source self`) and fix them.

## Definition of done

A task is done when every surface it reaches is done and verified, not when the first one works. Before the final report:

- [ ] **Impact map settled.** Before `run close` of a typed FEATURE, BUG_FIX, REFACTOR or DEPLOY run, give every surface the change may reach (desktop apps, mobile apps, the site, the API, the stores) a verdict with `llm-orchestrator impact set --surface <name> --verdict changed|unaffected|deferred` (`unaffected` and `deferred` need `--reason`; `deferred` needs `--owner user|assistant`), or `llm-orchestrator impact none --reason "<why>"` for a change with one surface. When the project has `.orchestrator/done.json`, every surface it lists needs its own verdict and `run start` prints what done means for each; the gate refuses the close until then.
- [ ] **Every finding fixed in this run.** A review that finds any real defect, a minor one or a nit included, is a BLOCK (`llm-orchestrator review record --verdict BLOCK --findings N`); APPROVE means the review found nothing, and `review record` refuses an APPROVE with findings. The reviewer reports every finding in one pass; the next implementer round fixes every finding, and a new reviewer reviews again, except after minor findings whose fix passes the delta check (that first round after the BLOCK needs no `--reopen` and owes no fix-loop breaker, only the `systematic-debugging` load when it is not loaded in the run). An item that is not a defect (a documented known gap, a false positive) is no finding: the review says why in its text and leaves it out of the count, and it never goes on the list as a review item; an action only the user can do is added with another source (`--source check` or `self`) and handed off (`llm-orchestrator todo handoff <id> --owner user --reason "<what the user must do>"`). A review finding (`--source review`) is not dropped, handed off or marked done within 60 seconds of its add: a real fix takes longer. `run close` is refused while the last verdict is BLOCK, and that BLOCK lifts by the review lift rule: Except where the delta check lifts it (worst finding minor or nit), a BLOCK, read from a reviewer's message or recorded by command, lifts only when a change was recorded after it, a reviewer started after that change, and an APPROVE follows: that reviewer's, by its json block or the older last line, or `review record --verdict APPROVE` recorded after that reviewer started; an APPROVE recorded by command between a blocking reviewer's start and its end is set aside. Until then a recorded approval delivers nothing. A reviewer that ended owes a verdict recorded since it started (`llm-orchestrator review record --verdict APPROVE|BLOCK`, by the reviewer or by the main thread with its answer): `run close` is refused until one is. The gate reads the json block that ends a reviewer's final message (policies/verification.md, Reviewer grammar); a recorded verdict lifts an owed entry. Only the user waives this (`llm-orchestrator tools skip review`). An APPROVE recorded with findings by an older version still holds the close until each of them is a work item. A call that adds an item (`todo add`, `impact set --verdict deferred` with `--owner assistant` (or no owner), `e2e --answer yes`) runs before `run close` in a call of its own: the gate refuses a close whose line carries one (a deferral with `--owner user` may be chained when the line settles nothing).
- [ ] **Money asks about end-to-end.** A run that changed money code (payments, billing, checkout, invoices, subscriptions, webhooks, purchases, trials, VAT) or dispatched a money area asks the user through the question tool whether to run an end-to-end test in a local sandbox that simulates production, then records the answer with `llm-orchestrator e2e --answer yes|no`; a yes is a work item held to the sandbox minimum of [dispatch](policies/dispatch.md).
- [ ] **No completion words while assistant-owned work is open.** Say what is left instead.
- [ ] **No defect left for later.** Never close with work "remaining for a next batch", "minors left" or an offer to fix a found defect separately: every defect found is fixed in this run, or handed to the user with the exact action only they can take.
- [ ] **Turn end marked.** End the final message with the marker as its last line, `[[llm-orchestrator:turn-end continues]]` (or `defers`, `waits`), that names how the turn ends: a status line that tells the flow gate whether work goes on (none when it ends on a question asked through the question tool); the Stop hook reads the marker first.
- [ ] **The report has the surface table**, and the owner-only and assistant-owned lists below.

The final report shows the surface table that `run close` prints (surface, verdict, reason). It lists the owner-only items (what only the user can do: an account, a store submission, a payment, a secret) and the assistant-owned items that are not done as two separate lists. Never use the completion words done, complete, live or ready while an assistant-owned item is open or the assistant-owned list is not empty: name what is left instead. Before a step goes to the owner, show that you tried the available tool route (an MCP server, a CLI, the browser) and say why it could not do the step. Narrowing the scope of cross-surface work ("you only asked for the mobile app") is a declared `deferred` verdict the owner sees in the surface table, never a silent default: an assistant-owned deferral (`--owner assistant`) is a work item that holds the close, an owner-only one (`--owner user`) is handed off to the user and listed. A promise to test before enabling something in production is a work item `enable <x> in production` that waits for the end-to-end item.

## Harness compatibility

The protocol is harness-neutral; only the mechanisms differ.

| Mechanism | Codex | Claude Code | OpenCode | Kilo |
|---|---|---|---|---|
| Command / prompt location | `~/.codex/prompts/*.md` (`$1 $2` positional or `$ARGUMENTS`) | `.claude/commands/*.md` (`$ARGUMENTS`) | `.opencode/command/*.md`, `.opencode/commands/*.md` | `.kilo/command/*.md`, `.kilo/commands/*.md` |
| Agent definition | `AGENTS.md` + spawned agent prompts | `.claude/agents/*.md` (frontmatter: `name`, `description`, `tools`, `model`) | `.opencode/agent/*.md` (frontmatter: `description`, `mode`, `permission`) | `.kilo/agent/*.md` |
| Dispatch primitive | `spawn_agent` (use `fork_turns="none"`) | Agent tool | `task` tool | `task` tool / `agent_manager` |
| The `general` role's agent | role prompt in a built-in agent | `general` (`llm-orchestrator:general` with the plugin) | `generalist` (the built-in `general` carries no role and is refused) | `generalist` (as on OpenCode) |
| Plan primitive | `update_plan` | plan mode / todo list | native plan/todo | native plan/todo |
| Worktree mechanism | git worktree (manual) | git worktree (manual) | git worktree (manual) | Agent Manager worktrees under `.kilo/worktrees/` |
| Skills root | `.agents/skills/*/SKILL.md` | `.claude/skills/*/SKILL.md`; `CLAUDE.md` imports with `@AGENTS.md` | `~/.config/opencode/skills` | `~/.kilo/skills` and `.kilo/skills` |
| Sequential Thinking permission key | MCP configured in `~/.codex/config.toml` | MCP server entry | `sequentialthinking_sequentialthinking` | `sequentialthinking_sequentialthinking` |

Resolve your harness here before dispatching. Do not import another harness's permission syntax,
agent roster or worktree layout, and never launch a second harness to obtain a capability.

Long commands are launched, checked and split by [Long-running commands](policies/execution.md#long-running-commands).

## Workflow selection

After classification, load `workflows/<type>.md` for the selected lowercase type, and nothing else.
Read installed Superpowers workflows when applicable. Application commands are discovered from the
project's bindings section — they are never bundled in this package.

---

**Orchestrator = brain. Agents = hands. Every task gets the right hands, in the right order.**
