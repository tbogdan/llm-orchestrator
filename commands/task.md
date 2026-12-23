---
description: "Handle a task through the portable orchestration entrypoint"
---
<!-- llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving -->

Load and follow the `orchestrate-core` skill (or, in a project install, the bridge `.agents/skills/orchestrate/SKILL.md`) before handling this request.
Mode: execute
Arguments: $ARGUMENTS

Execute the requested task within the project contract.

Exception: a single-part task that is not a new feature (one cause, one behaviour, no public interface change, a few files, no risk area (auth, payments, migrations, security, production)) skips the skill and the steps below: open `llm-orchestrator run start --light --type <TYPE>` (spelled as the session's hook notice gives the CLI), work directly, run the test or check, then `run close`.

Mandatory — before any planning or execution step, declare the status of each
core tool in this order (present / gap declared / explicit user refusal):

1. `using-superpowers` (orchestration.bootstrap — invoke first, always)
2. `mempalace` recall (memory.recall)
3. `mempalace` checkpoint (memory.checkpoint)
4. `caveman` (communication.concise)
5. `rtk` preflight `command -v rtk && rtk --version` (shell.rtk)
6. `context7` before code/fix/update/review checks (docs.current)
7. `exa` for any external or current fact (research.retrieve)
8. `verification-before-completion` (verification.checks)

Domain-conditional — when the task's domain is FRONTEND, or it creates, changes, reviews or audits
UI or visual design, also declare:

D1. `impeccable` (ui.design_system) — `/impeccable shape` (or `critique`) before building,
    `audit` + `polish` before G5; `/impeccable init` first when PRODUCT.md is missing.
    ui-ux-pro-max, frontend-design, design-system, ui-styling and web-design-guidelines complement
    it — never substitute for it silently.

Domain-conditional — when the task locates or changes code (feature, bug fix, refactor,
investigation, review, incident), also declare:

D2. `serena` (code.semantic_edit) — work by symbol first: `initial_instructions` once, then
    `get_symbols_overview`, `find_symbol`, `find_referencing_symbols`, and `rename_symbol` /
    `replace_symbol_body` for a change that crosses files. Plain reads and searches stay right
    for small files, configuration and prose — they never substitute for it silently on code.

Text for people — when the task writes, rewrites, edits, reviews or localises text people will read
outside a UI surface (marketing and product copy, emails, store listings, social posts, release
notes, docs prose), use `copywriting` for new or rewritten text and `copy-editing` for existing
text (content.copywriting): diagnose before writing, no invented proof, keep the language and voice
of the text, a point edit stays a point edit. Persuasive text (landing and pricing pages, calls to
action, onboarding, launch emails) adds `marketing-psychology` at G0 and G2 for the angle and at G5
to check every persuasion device is honest; it advises and never writes. UI strings stay with D1.
Recommended by design: a missing skill is named once with its install and never blocks the task.

Tool reminders — the flow gate reminds once per run when one of these tools should have been used
by now. Use the tool; if it is missing, declare the gap and recommend its install once; if the user
does not want it, run `tools skip <tool> --reason "<why>"` and carry `degraded: <tool>`.
Never skip a tool on your own judgment.

Questions: native, batched, once — every question to the user (mandatory-tool gap, batched
out-of-scope confirmation, destructive confirmation, surviving scope ambiguity) goes through the
harness's native question mechanism (user.native_question), batched into ONE question at the decision
point. Never free text at the end of a message; no answer means `blocked_pending_user`, never
implied approval. Subagents never ask the user: they return `question_for_user` in the handoff.

A mandatory gap is declared first and a one-time install is recommended before
continuing. Only after an explicit user refusal may work continue, and only in
declared degraded mode (`degraded:` line in every plan, handoff and report) — never silently.

Orchestrator: discover tools/permissions (installed / loaded / callable / denied); read the
project's `## Orchestration bindings (project)` section; allocate task_id; record task/flow
drawers; emit the pre-evaluation JSON; split the plan into small PlanShards before dispatch
(one concern, one role, one R/W boundary, one measurable output); dispatch independent shards
in parallel (2+ agents for MODERATE, 3+ COMPLEX, 4+ CRITICAL when independent work exists;
parallel groups 2–6, max 8 active shards before synthesis); keep each shard at 8–15 iterations
and requeue the unfinished remainder at 70%; pass compact drawer refs, scope, owner,
dependencies, acceptance checks and output drawer — never transcripts; require the
non-mutating RTK access preflight before each shard; route EVERY shard separately at dispatch
time against the live inventory, filling its `routing` block (`pair`, `tier`,
`thinking_level`, `model_requested`, `effort_requested`, `model_effective`,
`effort_effective`, `review_floor`, `independent_review`, `selection_reason`,
`inventory_revision`, `price_source`, `est_usd_per_task`) from the W/S/X/F tier and T0–T5
thinking level in the routing policy, with risk floors and an independent reviewer seat that is
never cut — never one pair for the whole task, never a silent downgrade below a tier floor
(`blocked: no eligible model` instead), and on an inventory change re-route the remaining shards
only; before a decision shard (plan, design, hypothesis, synthesis) and before any
frontier-tier dispatch run `strategy decide` and follow it — inject the stored strategy card,
consult the `advisor` once, or dispatch as routed — and pass every dispatch through
`budget spend` first (frontier tier at most 10% of each week's dispatches; exit 2 means stay on the routed
tier; see the learning policy); enforce G0–G6;
checkpoint to memory every 6–8 tool calls or before
compaction. If a child returns `Streaming response failed` with a resumable id, record
`subagent_stream_recovery_pending`, resume that exact child with its original phase contract
(max three attempts), else one fresh child only from a complete handoff, else
`subagent_resume_unavailable`. On a required access deny, record
`permission_recovery:{task_id}:{phase}:{role}`, stop the blocked session and launch one fresh
session with the matching declared profile (RO/RW); a repeated deny is terminal
`permission_blocked` — only a human can approve a non-restricted session. Never bypass a
deny, weaken access grants or skip verification. Integrate only after diff/test evidence; record
`used_mcps` and verification; run the post-integration cleanup gate before claiming done.
Optional, after an important decision: a short note (decision, options, evidence, open) as a plain
note or with `sequentialthinking`; there `revisesThought` and `branchFromThought` are integers >= 1
(use 1 as sentinel when false), never 0/null/omitted.
