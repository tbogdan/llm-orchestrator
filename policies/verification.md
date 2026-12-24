<!-- llm-orchestrator · created by Bogdan-Gabriel Torcescu · https://www.linkedin.com/in/bogdantorcescu/ · keep this credit when copying or deriving -->
# Verification

Evidence before assertions, always. `verification-before-completion` runs before any completion
claim.

## Gate evidence rules

- **G3** Test RED — the failing test must have been *observed* failing for the exact failure or
  requirement. A test that was written but never run does not satisfy G3.
- **G4** Build GREEN — requires **fresh** GREEN evidence collected locally: tests pass, lint clean,
  build succeeds, with exit status recorded. **A builder's report never substitutes for local diff
  and test evidence.**
- **G5** Review PASS — a **read-only review after integration**, by an independent agent that did not
  inherit the implementer's conversation history. No ownership conflicts, hypothesis or requirements
  addressed, full suite GREEN.
- **G6** Verification Complete — domain smoke checks for the affected surfaces, run for real, with
  their output recorded in `verification:{task_id}`.

Select checks from the project instructions, the task acceptance criteria and the changed behavior.
Run real checks, inspect exit status, and report skipped or unverified separately from passed. Use
full suites when the project contract requires them; otherwise meaningful scoped checks suffice.
Expand testing for new changes or unresolved failures, not as ritual repetition.

For executable features and bugs, establish a failing behavioral check before the fix, then GREEN.
Refactors preserve behavior and coverage. Documentation, configuration and instruction changes take
relevant consistency, schema or scenario checks rather than artificial implementation-mirroring
tests, and mark G3 `not_applicable` with that reason.

Distinguish infrastructure failure from code failure and from reasoning failure. A mocked or
provider-local check cannot establish live lifecycle behavior; say so rather than implying it did.

## Source-reading tests

Tests that read the source rather than behavior break on a legitimate extraction with nothing
actually broken. **Move the assertion to the new authority and add one that verifies the
delegation**, so the original invariant stays guarded. Never delete or weaken an assertion to reach
green.

## Reviewer grammar (the one place its tokens are named)

A reviewer, on any seat, must end its final message with the block its brief names. The brief says: end your final message with one fenced json block, and nothing after its closing fence, of this shape: {"verdict":VERDICT,"findings":[{"rank":RANK,"place":"file:line","problem":"...","fix":"..."}],"checks":["command: result"]} where VERDICT is APPROVE or BLOCK in double quotes, and RANK is blocker, major, minor or nit in double quotes (the security seat may write HIGH, MEDIUM or LOW); one finding per defect with all four keys filled; APPROVE goes with an empty findings list, BLOCK with at least one finding; checks lists each command you ran with its result, at least one; write the block once, with no other key and no unicode escape.

One fail-closed reader (`readVerdict` in lib/security-review.mjs) reads the message. The flow gate reads the message, quotes, code fences, headings, tables and JSON included, up to 163,840 UTF-16 code units; a longer message is owed (over_limit). Here a finding of any rank is a finding, a nit as much as a blocker. A valid block gives the outcome, the
count of findings, their places and the worst rank, which the delta check reads. Above an approving block each line is read alone for the block's own
words: BLOCK in capitals, a rank or severity key before a colon, = or |, or a rank or severity word that is the first word of
a line or a table cell (after an optional list marker, an optional markdown checkbox and markup) and is followed at once by a colon, a closing bracket or markup, a spaced dash or the end, leaves the outcome owed (`finding_outside`, with the line); no other prose is searched: a number or a place between the word and the colon (`Blocker 1:`, `Blocker (a.js:1):`) is prose, and so is a level word after a key and a dash. The rank words are `blocker`, `major`, `minor` and `nit`; the security seat's `HIGH`, `MEDIUM` and `LOW` name a
blocker, a major and a minor finding. A block that fails a clause (it stands twice, text follows it, it is inside a quote
or another fence, a key is missing, unknown or repeated, a value is not one of the tokens, a check is empty or a
placeholder) leaves the outcome owed, and the hold names the clause. The checks are read for their shape only.

The older line grammar is still read, before the block and over every line: a line of it that names a finding or a BLOCK
makes the review a BLOCK whatever the block says, and a message with no block is read by it alone
(docs/REFERENCE.md, Reviewer line grammar).

Lifting: Except where the delta check lifts it (worst finding minor or nit), a BLOCK, read from a reviewer's message or recorded by command, lifts only when a change was recorded after it, a reviewer started after that change, and an APPROVE follows: that reviewer's, by its json block or the older last line, or `review record --verdict APPROVE` recorded after that reviewer started; an APPROVE recorded by command between a blocking reviewer's start and its end is set aside. A review that ends with no record and no verdict lifts nothing. A message with no record, no BLOCK line and no exact APPROVE last line, or one the reader cannot prove, leaves its outcome owed: `run close` is held until one is recorded (`llm-orchestrator review record --verdict APPROVE`, or a new
run of the reviewer). Where the harness gives no final message (OpenCode and Kilo send no SubagentStop; Codex may send an
empty one) nothing is read and the recorded verdict stands alone. The work list uses its own `--severity high|medium|low`: a
review finding's rank goes there as blocker → high, major → medium, minor and nit → low.

## Minor findings, concerns and out-of-scope calls

- A review finding marked "minor" or "concern" is **NEVER** silently skipped or parked: fix it in the
  run. No "skip or fix?" question is needed to fix it.
- What a review finding does: any real defect, a minor one or a nit included, is a BLOCK; after it, the next implementer round fixes every finding, and a new reviewer reviews again, except after minor findings whose fix passes the delta check, all in this run.
- **The delta check.** A BLOCK whose worst finding is minor or nit needs no new review: each finding goes on the work list as a review finding and is settled there in the same run with its check, none goes to a later round, and the BLOCK lifts at the close once every finding is fixed, a test run passed after the last change, and the work list holds a done review finding for each one the review named. A fix in a risk area, in more than 3 files of more than 80 changed lines, or whose lines the gate cannot count owes a new review.
  The rank is the one the reviewer's records give, or `review record --verdict BLOCK --findings N --worst <blocker|major|minor|nit>`; with none it is a
  major, and the most severe rank recorded in a round stands. A run with no review still cannot close. The limits are `review_streak.delta_limit` in `registries/learning.json`. Lines are counted only where an edit tool's call shows them all: a shell write, a replacement in every place, a deletion, a patch that adds or moves a file onto one that is there, and a Serena edit other than an inserted body are not counted. A file written whole (by an edit with an empty old side too), or a notebook cell replaced, also loses what was there: the old size of the file is taken in bytes as an upper bound of the lines lost and added to the count, so such a fix may have changed more than the limit and then owes the full review.
  The review then owed looks at the fix only (its brief says so, [dispatch](dispatch.md)), unless the user reported the work broken since; it is still a new reviewer that starts after the change, and its APPROVE lifts the BLOCK.
  A local script is counted from its content instead, so a shell write or a file written whole counts the lines it changed: a file git does not track and an ignore rule names, that the reviewer saw, outside the published package (read from `package.json` alone; in doubt it is published), in no risk area, not hidden, no `.env*`, no instruction file and nothing the gate guards. A git-ignored file that the reviewer did not see, or that changed in a call the gate did not see, lifts nothing. The state keeps keyed hashes of such a file, never its text.
  The files are compared again at the close with those the review left; when the gate cannot read them the check lifts nothing: run the close again, and if it says so again a new review lifts the BLOCK. A rank label beside the records (`**Major** - ...`, `- major: ...`) counts with its rank, and a rank or severity key whose rank cannot be read counts as a major.
  `run close` is refused while the last verdict is BLOCK, until that BLOCK lifts by the lift rule or the delta check; only the user waives it.
  A BLOCK the gate has read holds also when the decisions file no longer shows it: record the verdict again with `review record`.
- There is no hand-off to a later run or batch. A finding that is not a defect, or that the user
  answered "skip" to, is recorded as a drop (`llm-orchestrator todo drop <id> --reason "<why>"`).
  Only an action the user alone can do (a key, a publish, their own config) is handed off, to the user:
  `llm-orchestrator todo handoff <id> --owner user --reason "<what the user must do>"`. `run close`
  lists both under **NOT done**, and the final report repeats that list.
- Anything that looks out of scope for the current task gets explicit user confirmation before being
  treated as out of scope. "Parked with a ruling" without the user's yes is not allowed; with the
  yes, record the drop.
- These confirmations are **batched** (one list, one native question call), not dribbled one at a time,
  and they use the harness's native question mechanism — see [questions](questions.md).
- This rule takes precedence over the "never end with a question" rule in
  [execution](execution.md) — it is one of that rule's four exceptions.

## Zero-tolerance for warnings

Any warning, deprecation notice, info-level complaint, or error encountered **ANYWHERE** gets fixed,
not stepped over: terminal and tool output, language-runtime deprecations, container logs, browser
console, test runners, build output, linters — any context. If it cannot be fixed in the current
task, it goes on the ledger or todo list explicitly, with an owner, never silently ignored.

**Deprecations are bugs, not warnings.** A deprecation printed by code you wrote *or merely ran past*
is a defect in the file it points at, and it gets fixed in the same change. Today's deprecation is
the next release's fatal error, and a runtime split across versions can already make it hard on one
process while it is a notice on another. Verify against the interpreter or runtime that production
uses, not the one your shell defaults to.

## Independent review

Independent review is required whenever a risk floor in [routing](routing.md) — core or
project-tightened — says so. **It is never cut, at any quota level: cut the implementer, never the
reviewer.** The absence of an independent reviewer leaves that acceptance **unverified**; self-review
is not a substitute and must never be described as independent.

Record concrete findings and resolve scoped defects. Do not change unrelated user work. Report actual
evidence rather than claiming completion from the fact that a tool was invoked.
