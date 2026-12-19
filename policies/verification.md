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

A reviewer's final message ends with one record per finding and a verdict line. One fail-closed reader (`readVerdict` in
lib/security-review.mjs) reads it. The flow gate reads the message, quotes, code fences, headings, tables and JSON included, up to 163,840 UTF-16 code units; a longer message is owed (over_limit). The grammar keys are rank, severity and verdict, each followed by a colon:

- The key rank, a colon, then `blocker`, `major`, `minor` or `nit` as the rank word: a finding of any rank is a finding, a nit as much as a blocker. The
  security seat writes the key severity instead, with `HIGH`, `MEDIUM` or `LOW` (and confidence 1-10, fp_verdict
  `TRUE POSITIVE`); HIGH names a blocker, MEDIUM a major and LOW a minor finding. Either key takes either vocabulary.
- A file:line line: the place, then what is wrong.
- Then a last line exactly `verdict: APPROVE` or `verdict: BLOCK`, at the start of the line (three spaces of indent at most), outside any code fence, with nothing after the token but markup or a trailing `.` or `!`; APPROVE only with zero records.

A plain record line (a rank or severity key in any letter case with no ASCII letter or digit before it, at most six spaces, tabs, quotes or markup characters, an ASCII colon, at most six characters, each one of those or an opening parenthesis or bracket, then a rank or severity word with no ASCII letter after it (a digit may follow)), or the key verdict, in any letter case with no ASCII letter or digit before it, at most six spaces, tabs, quotes or markup characters (asterisk, underscore, backtick) between the key and an ASCII colon, then at most six characters between the colon and BLOCK, each one of those or an opening parenthesis or bracket, then BLOCK in any letter case with no ASCII letter after it (a digit may follow) (one such form with no APPROVE after it is enough; when the text after the key and its colon (the bounded filler and colon above) names both a BLOCK word (no ASCII letter or digit before it, no ASCII letter after it) and APPROVE and no such form lacks an APPROVE after it, the line reads ambiguous, owed), makes the review a BLOCK whatever
its last line says. APPROVE in these forms is the word in any letter case, as a whole word (no ASCII letter or digit either side). No field drops a record: a finding that is fixed, a FALSE POSITIVE and one below confidence 8 go in prose without the
key words, never as a record. An APPROVE is a substring proof: the exact last line (with a colon, never `=`), outside any
open fence, no other line that holds the words verdict, rank or severity in any form (inside another word, split, spaced, in fullwidth or other compatibility letters, or escaped), read in its raw ASCII letters so a word split by markup,
spaces or a line break counts, and no other line that holds a character able to encode a letter (&, a backslash, <, ]( or ][, or any character that is a compatibility form, case form or singleton of an ASCII letter or digit, such as a fullwidth, circled, math, ligature or superscript letter or digit, a trademark sign, a fraction, a subscript, a Roman numeral, a parenthesized digit, an ordinal indicator, the Kelvin sign, long s, dotless i or sharp s, a Unicode tag character or a bidi control).
Nothing is decoded. Any such hit leaves the verdict owed (no finding is counted), and one `review record --verdict APPROVE` command lifts it; so use those three words only in real records and the last line: in prose say finding, level or outcome instead. `verdict: APPROVE with changes`, `verdict: APPROVE or BLOCK` and a
`verdict: APPROVE` inside a fence give no verdict.

Lifting: A BLOCK, read from a reviewer's message or recorded by command, lifts only when a change was recorded after it, a reviewer started after that change, and an APPROVE follows: that reviewer's final message ending with `verdict: APPROVE`, or `review record --verdict APPROVE` recorded after that reviewer started; an APPROVE recorded by command between a blocking reviewer's start and its end is set aside. A review that ends with no record and no verdict lifts nothing. A message with no record, no BLOCK line and no exact APPROVE last line, or one the reader cannot prove, leaves its outcome owed: `run close` is held until one is recorded (`llm-orchestrator review record --verdict APPROVE`, or a new
run of the reviewer). Where the harness gives no final message (OpenCode and Kilo send no SubagentStop; Codex may send an
empty one) nothing is read and the recorded verdict stands alone. The work list uses its own `--severity high|medium|low`: a
review finding's rank goes there as blocker → high, major → medium, minor and nit → low.

## Minor findings, concerns and out-of-scope calls

- A review finding marked "minor" or "concern" is **NEVER** silently skipped or parked: fix it in the
  run. No "skip or fix?" question is needed to fix it.
- What a review finding does: any real defect, a minor one or a nit included, is a BLOCK; after it, the next implementer round fixes every finding, and a new reviewer reviews again until a review finds nothing, all in this run.
  `run close` is refused while the last verdict is BLOCK, until that BLOCK lifts by the lift rule above; only the user waives it.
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
