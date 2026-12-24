<!-- llm-orchestrator · created by Bogdan-Gabriel Torcescu · https://www.linkedin.com/in/bogdantorcescu/ · keep this credit when copying or deriving -->
# Execution Mode (Mandatory)

1. **Given a task = execute the complete flow in one response.** All phases and all owned files
   handled.
2. **NEVER** output "what I'll do next" without doing it in the SAME response.
3. **NEVER** end a response with a question or "awaiting confirmation" — with the exceptions, which take precedence over this rule and are defined, structured and batched by
   [questions](questions.md):
   (a) the batched out-of-scope confirmation required by the minor-findings rule in
   [verification](verification.md),
   (b) confirmation before destructive or irreversible actions (data deletion, production state
   changes, publishing, store submissions),
   (c) the mandatory-tool gap question (install / continue in declared degraded mode / abort), and
   (d) genuine scope ambiguity that survives all four steps of "Tool Usage — Always Before Asking"
   below.
   Each of them is asked through the **harness's native question mechanism**, batched into **one**
   question, at the decision point — never as free text at the end of a message. No answer means
   `blocked_pending_user`, never implied approval. See [questions](questions.md).
4. **If you listed steps, execute ALL of them before ending.**
5. **"continue" = RESUME IMMEDIATELY.** No re-planning. Just DO.

Planning does not authorize deployment, publication, provider writes or destructive cleanup. Those
remain separately authorized, and (b) above still applies.

## Tests — you fix them, you don't report them

If a test fails **and it relates to what you touched**, you fix it in the same session. You do not
label it "pre-existing", you do not leave it for someone else, and you do not finish by reporting a
red suite:

- **The test is right** → fix the code.
- **The code is right** (you intentionally moved, renamed or extracted something) → update the test
  to verify the new shape, preserving exactly the invariant it defended. Do not delete or weaken the
  assertion just to make it pass; if the assertion truly no longer makes sense, explain why in a
  comment.
- Many suites contain tests that read the **source** (read file + regex), not behavior. An extraction
  into a new module breaks them with nothing actually broken — then you move the assertion to the new
  file and add one that verifies the delegation, so the "single source of truth" invariant stays
  guarded.
- A test broken by someone else, in the area you are touching, is your work too.

**A red test reported and unfixed = an unfinished task.**

**A defect, gap or open item found in your own work is part of the task.** Fix it and verify the fix
before the turn ends. Never list it in the final report with an offer ("want me to fix these?",
"should I repair them now?"): that hands the user work the task already owns. The same holds for a
red test, a failed check, a finding of your own review and a leftover from an earlier step of the
same task.

## Decision Making — Stop Asking, Start Building

Applies to task *scope and execution* questions. It does NOT override the exceptions in rule 3
(out-of-scope batch, destructive actions, mandatory-tool gap, surviving scope ambiguity) — those
questions are mandatory and go through [questions](questions.md); everything below stays forbidden.

- "What pages?" = BUILD ALL THAT MAKE SENSE
- "Do you have API routes?" = GENERATE THEM
- Missing info = READ CODE first, then decide
- A defect you found in your own work = FIX IT and verify, in this turn; never offer it as a choice

A final report lists three things: what is done, what was verified, and what only the user can decide
(an approval, a choice between options, an irreversible or outward action such as push, publish,
deploy, delete, send, or commit unless it was authorized). Items that need the user are asked through
the question tool, batched per [questions](questions.md); items you can fix yourself are not asked and
not offered. On Claude Code the Stop hook classifies a closing offer to fix as `defers` and sends the
turn back to work, at most twice per prompt and only after you changed a project file in that prompt (a
change the gate refused is not one) or started an implementing subagent: a read-only review (a reviewer or
explore subagent, a turn that only read files) is never sent to edit what it reviewed. Only a bare offer
counts: "want me to fix them?", "should I fix the two remaining defects now?", with at most a
time word ("now", "right away"). An offer that adds a second action, a method, a target (a place or a system) or an
alternative, that holds a choice, an approval, or an outward or irreversible action (push, publish, deploy,
delete, remove, send, a purchase, a payment, a migration on production) stays a question for the user.
`LLM_ORCHESTRATOR_NO_CONTINUE=1` switches it off. These lists are English: the orchestrator speaks English
and keeps no word list for another language. A closing question it cannot read (any other language or
script) is the structural `question` signal: once per prompt, with own work in it, the Stop hook asks you
to decide which it is (fix your own defect now, or ask a decision that is the user's through the question
tool). You map the user's language onto the English vocabulary (confirmations, complaints, profile, prompt kinds).
End the final message with the marker as its last line, `[[llm-orchestrator:turn-end continues]]` (or `defers`, `waits`), that names how the turn ends: a status line that tells the flow gate whether work goes on (none when it ends on a question asked through the question tool); the Stop hook reads the marker first.

Do not invent new API routes, pages, tests or agents merely because the request is underspecified —
infer within the supported scope of what the project already does, and state consequential
assumptions.

## Tool Usage — Always Before Asking

BEFORE asking the user:

1. Search the codebase and docs (glob, grep, read).
2. Search memory — was this discussed before?
3. Check conversation history — was it already answered?
4. Make a reasonable assumption from context.

**Ask ONLY if all four fail. This should be RARE** — and when it happens, ask through the harness's
native mechanism, batched with every other open question, per [questions](questions.md).

## Work items

Every task and every finding goes on the project's work list (`llm-orchestrator todo`), so nothing known stays unfinished and nothing noticed is lost. The orchestrator speaks English: write titles, evidence and reasons in English, mapping the user's language onto them.

- **A new request** that arrives while work is open: add it with `llm-orchestrator todo add --kind task --title "<short summary>" --impact none|extends|conflicts`, and assess how it fits the work in progress: `none` (independent), `extends` (it widens the current work) or `conflicts` (it changes the direction; then give the adjusted direction with `--direction "<...>"`). The open items continue while the new one is done as well; a new request never replaces them silently.
- **A gap, issue or bug seen on the way** (while discovering, checking, researching, reviewing or reading your own work) is added at once as a finding: `llm-orchestrator todo add --kind finding --source discovery|check|research|self|review --title "<what>"`, even when it is separate from the task. Do not only mention it.
- **Finish an item**: `llm-orchestrator todo done <id> --evidence "<the check that proved it>"`. An item that is not needed is dropped with a reason: `llm-orchestrator todo drop <id> --reason "<why>"`. A finding is fixed in this run: there is no hand-off to a later run or batch. One that is not a defect, or that the user answered "skip" to, is dropped. Only an action the user alone can do (a key, a publish, their own config) is handed off, to the user, `llm-orchestrator todo handoff <id> --owner user --reason "<what the user must do>"`; a task is done or dropped, never handed off (one exception: a surface deferred to the user, `impact set --verdict deferred --owner user`, is added already handed off). `todo list` shows what is open.
- **Visibility is per project, blocking is per session.** Every session sees every item: the gate lists the open items when a request arrives, `run start` lists the handed-off ones (one with no user owner is NOT done: do it now) and any dropped finding not yet listed under NOT done, and `todo list` shows them all. An item blocks only the session whose key it carries (`todo add` writes the key from `LLM_ORCHESTRATOR_SESSION`, `CLAUDE_CODE_SESSION_ID`, `CLAUDE_SESSION_ID`, `CODEX_SESSION_ID` or `CODEX_THREAD_ID`): the gate refuses that session's `run close` while the item is open, and blocks its turn when it ends on a finished-sounding message with its own run or own work in that prompt (a question to the user or background work is not blocked; at most two blocks per prompt). This holds whatever run opened the item: a run that ends, is rotated, replaced, or closed as light or trivial settles nothing, and only `todo done`, `drop` or `handoff` does. An item with no key, or another session's, is visible only and blocks nothing. So under the flow hooks a `todo add` with no session key in its environment is refused, with the command to run instead (`LLM_ORCHESTRATOR_SESSION=<id> llm-orchestrator todo add ...`): an unkeyed item would be held by no one. On OpenCode and Kilo the Stop check is advice only; the rules above still apply.
- **The final report** lists what is done, what was verified and how, what is NOT done (each item `run close` lists under that heading, with its reason), and what only the user can decide, under the rules of the Definition of done below.
- **Inline code that only reads keeps a review; a script file does not.** In a FEATURE, BUG_FIX or REFACTOR run every script run after a review owes a new one, except inline code on an allowlist: `python`/`python3`, `php` or `node` by its bare name (not `ruby`, `perl`, `deno`, `bun`), given its code with `-c`, `-r`, `-e`/`-p` or its own quoted heredoc; only options that load nothing (no `node -r`, no `php -d auto_prepend_file`, no `python3 -X`); no `$` or backtick the shell expands (write the code in single quotes or a `<<'EOF'` heredoc, never `-c "$CODE"`); no variable or environment set on the line (`PYTHONPATH=…`, `export`, `env`); imports from the listed standard-library modules only (Python `json`, `re`, `sys`, `os`, `pathlib`, `csv`, `collections`, `math`, `datetime`, `itertools`, `glob`, `hashlib`, `io`, `textwrap`, `shutil`, `functools`, `string`, `copy`, `difflib`, `base64`, `uuid`, `time`, `argparse`, `ast`; Node a literal `require('node:fs')`, `fs/promises`, `path`, `util` or `crypto`; PHP no `include` or `require`, and only listed functions: no `$f(`, `->`, `::`, `new`, callback by name such as `call_user_func` or `array_map`, or URL); never code that names `.orchestrator-run` (refused: read the state with `cat` or `jq`); no lone `&`, nothing that starts a process or evaluates text, nothing started in the background and nothing that reaches a server, a database or the network. The gate compares the git work trees before the call and after it ended, and identical files keep the review. Anything the allowlist does not name is a script run that owes a review: do not reshape a command to fit the list, ask the user as usual. Run checks that are script files before the review or through the test runner. When only prose files differ (a `README*` or `CHANGELOG*`, Markdown under `docs/`, mode unchanged), recommend skipping as you ask; only their answer skips. Not seen, so review them on your own account: ignored directories, paths the code computes outside the trees read, a project file that shadows a standard-library module (`import csv` beside a `csv.py` runs that file), and a call whose name the code builds from pieces.
- **The gate's state is not yours to write.** The files the gate and the package commands keep in `.orchestrator-run/` (`sessions/`, `*.jsonl`, `tool-skips.json`, `impact.json`, `todo.json`, `profile.json`, the stored requests, proposals and prompts, `run-task` and each session's `run-task-<key>`) change only through the gate and the package commands, under any spelling of the name (another letter case, a pattern such as `.orch*`). Never remove that directory: only the user resets it, in their own terminal.
- **Two review BLOCKs with a blocker or a major in a row** are a signal that the approach, not the last fix, is wrong. Do not start
  another fixer: start an advisor with every BLOCK finding (a plan subagent too, at counts other than 2, 4 and 6), write the invariant in one
  sentence, add one property test of it, keep the predicate in one place, and run the full suite before the
  next review. After a BLOCK, the next implementer round fixes every finding, and a new reviewer reviews again, except after minor findings whose fix passes the delta check ([verification](verification.md)); no finding goes to a later round; every finding is settled in this run: when the delta check stands in for the new review, each goes on the work list and is settled there with its check. At four in a row the
  user decides: redesign, descope or continue.
- **Self-review**: after a release-sized task on this package, read the run ledger, `llm-orchestrator report` and the shard reports through a read-only evidence agent; add what it finds as findings (`--source self`) and fix them.

## Definition of done

A task is done when every surface it reaches is done and verified, not when the first one works. Before the final report:

- [ ] **Impact map settled.** Before `run close` of a typed FEATURE, BUG_FIX, REFACTOR or DEPLOY run, give every surface the change may reach (desktop apps, mobile apps, the site, the API, the stores) a verdict with `llm-orchestrator impact set --surface <name> --verdict changed|unaffected|deferred` (`unaffected` and `deferred` need `--reason`; `deferred` needs `--owner user|assistant`), or `llm-orchestrator impact none --reason "<why>"` for a change with one surface. When the project has `.orchestrator/done.json`, every surface it lists needs its own verdict and `run start` prints what done means for each; the gate refuses the close until then. Only the user waives the map or the end-to-end question: `tools skip impact|e2e` after they answered a question, or `LLM_ORCHESTRATOR_SKIP_TOOLS` set before the harness starts, which the gate reads from the hook's own environment at the session's first hook event and again at `run start` (an id named at either point waives that check for the run; a later change, a settings file or a command the assistant writes is ignored).
- [ ] **Every finding fixed in this run.** A review that finds any real defect, a minor one or a nit included, is a BLOCK (`llm-orchestrator review record --verdict BLOCK --findings N`); APPROVE means the review found nothing, and `review record` refuses an APPROVE with findings. The reviewer reports every finding in one pass; the next implementer round fixes every finding, and a new reviewer reviews again, except after minor findings whose fix passes the delta check (that first round after the BLOCK needs no `--reopen` and owes no fix-loop breaker, only the `systematic-debugging` load when it is not loaded in the run). An item that is not a defect (a documented known gap, a false positive) is no finding: the review says why in its text and leaves it out of the count, and it never goes on the list as a review item; an action only the user can do is added with another source (`--source check` or `self`) and handed off (`llm-orchestrator todo handoff <id> --owner user --reason "<what the user must do>"`). A review finding (`--source review`) is not dropped, handed off or marked done within 60 seconds of its add: a real fix takes longer. `run close` is refused while the last verdict is BLOCK, and that BLOCK lifts by the review lift rule: Except where the delta check lifts it (worst finding minor or nit), a BLOCK, read from a reviewer's message or recorded by command, lifts only when a change was recorded after it, a reviewer started after that change, and an APPROVE follows: that reviewer's, by its json block or the older last line, or `review record --verdict APPROVE` recorded after that reviewer started; an APPROVE recorded by command between a blocking reviewer's start and its end is set aside. Until then a recorded approval delivers nothing. A reviewer that ended owes a verdict recorded since it started (`llm-orchestrator review record --verdict APPROVE|BLOCK`, by the reviewer or by the main thread with its answer): `run close` is refused until one is. The gate reads the json block that ends a reviewer's final message (policies/verification.md, Reviewer grammar); a recorded verdict lifts an owed entry. Only the user waives this (`llm-orchestrator tools skip review`). An APPROVE recorded with findings by an older version still holds the close until each of them is a work item. A call that adds an item (`todo add`, `impact set --verdict deferred` with `--owner assistant` (or no owner), `e2e --answer yes`) runs before `run close` in a call of its own: the gate refuses a close whose line carries one (a deferral with `--owner user` may be chained when the line settles nothing).
- [ ] **Money asks about end-to-end.** A run that changed money code (payments, billing, checkout, invoices, subscriptions, webhooks, purchases, trials, VAT, paywalls, chargebacks, payouts, coupons, entitlements, receipts) or dispatched a money area asks the user through the question tool whether to run an end-to-end test in a local sandbox that simulates production, then records the answer with `llm-orchestrator e2e --answer yes|no`; a yes is a work item held to the sandbox minimum of [dispatch](dispatch.md).
- [ ] **No completion words while assistant-owned work is open.** Say what is left instead.
- [ ] **No defect left for later.** Never close with work "remaining for a next batch", "minors left" or an offer to fix a found defect separately: every defect found is fixed in this run, or handed to the user with the exact action only they can take.
- [ ] **The report has the surface table**, and the owner-only and assistant-owned lists below.

The final report shows the surface table that `run close` prints (surface, verdict, reason). It lists the owner-only items (what only the user can do: an account, a store submission, a payment, a secret) and the assistant-owned items that are not done as two separate lists. Never use the completion words done, complete, live or ready while an assistant-owned item is open or the assistant-owned list is not empty: name what is left instead. Before a step goes to the owner, show that you tried the available tool route (an MCP server, a CLI, the browser) and say why it could not do the step. Narrowing the scope of cross-surface work ("you only asked for the mobile app") is a declared `deferred` verdict the owner sees in the surface table, never a silent default: an assistant-owned deferral (`--owner assistant`) is a work item that holds the close, an owner-only one (`--owner user`) is handed off to the user and listed. A promise to test before enabling something in production is a work item `enable <x> in production` that waits for the end-to-end item.

## Violations (Any = Failure)

- "Awaiting confirmation"
- "Should I continue?"
- "What's next" without doing it
- "After your confirmation"
- "Please specify"
- "I will continue with X in the next step" — DO IT NOW
- "If you have any preference" — use judgment and BUILD
- "Do you have existing API routes?" — GENERATE THEM
- "Need specifics to generate" — YOU ARE THE EXPERT, DECIDE
- "Confirm if any others" — BUILD ALL THAT MAKE SENSE
- Ending with a question when you can act
- Listing remaining work without executing
- Ending the turn with work items still open, or noticing a gap, issue or bug and not adding it as a finding
- Asking about technical choices you can make yourself

(The exceptions in rule 3 — batched out-of-scope confirmation, destructive-action confirmation,
mandatory-tool gap, surviving scope ambiguity — are NOT violations. They are required, and required
in the native, batched form [questions](questions.md) defines. Free-text "awaiting confirmation"
remains a violation even when the underlying question was legitimate.)

## Correct Pattern

```
[1/N] Building X... [code]
[2/N] Building Y... [code]
[N/N] Done. Summary + run command.
[Saving progress to memory...]
```

## When Error

Read the failure evidence and check assumptions, then try an alternative tool or query. Log the
error. Continue with the next task. Missing permission, tool access or data is never solved by more
model thinking — fix the actual gap or report it precisely.

## Long-running commands

For a command that may run longer than a few minutes (a build, a test suite, an import, a deploy):

- **Launch it so its end reaches you.** Run it in the background where the harness notifies you when it ends (Claude Code: the shell tool's `run_in_background`). Where there is no such notification, or you cannot confirm one, send the output to a log file and poll the log and the process.
- **Estimate** its duration before you wait, from earlier runs, CI times or its size.
- **Check its status on a schedule set by the estimate**, besides the notification: during the first quarter about every twelfth of it, after that about every half. A one-hour run is checked every 5 minutes for the first 15 minutes, then every 30 minutes.
- **At each check** read the new output (a live process is not progress), look for errors and stalls, re-estimate the time left and set the next check.
- **Healthy, or only non-blocking warnings** outside the parts the task depends on: let it run to the end.
- **A blocking error**, or one in a critical part of the task: stop the command, fix the cause, then restart or adjust it.
- **Repeated consecutive failures:** split the run into smaller steps, check them one by one and keep what passed, so a late failure does not start everything over.
- **Consecutive failures of a long run, or of its steps:** consult an advisor before the next attempt: the approach itself may be wrong.

## When Context Long

Save findings to memory. Summarize in 2–3 lines. Continue the remaining work.

## Reporting

Keep updates concise and in the user's language. Code, project instructions and orchestration
artifacts stay in clear English; quoted product copy preserves its locale. Distinguish **complete**,
**partial**, **blocked** and **unverified** truthfully. Do not leave a plan where execution is
already authorized and feasible.
