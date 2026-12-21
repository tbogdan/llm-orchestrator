<!-- llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving -->
# Example run: a bug fix

Condensed from a real run; anonymized.

A `BUG_FIX` run with one fixer, failing tests first, one independent review, one fix round and a close. Orchestrator messages are quoted as printed, in full or as excerpts, with private or shortened values written as ⟨...⟩ and left-out lines marked as omitted. The task, prompts and reports are translated or condensed.

## What the orchestrator did

- Opened a `BUG_FIX` run with 2 shards and routed each one: the fixer to S at T3, the reviewer to X at T3.
- Had a failing test run before any code changed (`exit 1`); the fixer added 16 new tests.
- Sent the change to a separate read-only reviewer, which found 2 majors. The same fixer fixed both, and reported 868 of 868 tests passing.
- Verified on a clean copy (867 passed, 0 failed, of 868), ran the validator and checked that a dispatch without a risk area now exits 1.
- Released the fix as a patch version and closed the run.

## Task

Before going on, the main thread checked a weakness it had noted earlier: a routing minimum for risky work applies only when an optional flag, `--area`, is passed to `dispatch`. It measured recent trial runs and local sessions:

```
dispatch calls: 35  with --area: 0
local sessions: dispatch calls: 403  with --area: 137
```

The minimum had therefore never applied in the trial runs.

## Run opened

The run was opened and the first dispatch made in one shell command:

```
{"run":"start","type":"BUG_FIX","trivial":false,"shards":2,"reason":null,"inline":null}
```

## Plan and shards

The run declared 2 shards: one implementation shard (a fixer) and one review.

## Dispatch output

The `dispatch` and `next:` lines (`--role backend-fixer --area business-logic --tags ⟨tags⟩`):

```
dispatch: S T3 — claude-sonnet-5-5 (effort high), role backend-fixer, about ~$2.0001 per task (estimated, not measured)
next: start the subagent with model "sonnet" (runs claude-sonnet-5-5 by the package's model map of 2026-12-19) (Agent tool `model` parameter) and ask for T3 thinking in its prompt; a subagent does not inherit them
```

For the review:

```
dispatch: X T3 — claude-opus-5-5 (effort medium), role code-reviewer, about ~$2.9844 per task (estimated, not measured)
next: start the subagent with model "opus" (runs claude-opus-5-5 by the package's model map of 2026-12-19) (Agent tool `model` parameter) and ask for T3 thinking in its prompt; a subagent does not inherit them
```

## Worker prompt

Fixer, started with model `sonnet`:

<details>
<summary>Prompt (condensed)</summary>

> Think hard (T3); the token budget is very tight, aim under 25 tool calls. Repository ⟨repo⟩, clean at the last release. Tests first. No commits, no version bump.
>
> Finding: the risk minimums apply only with `dispatch --area`, and models do not pass it: 0 of 35 `dispatch` calls in trial runs had it. So the stronger model chosen for risky review and implementation work is never used.
>
> Change:
> 1. `dispatch` also accepts `--area none`, meaning "no minimum". Without `--area` the command behaves as before and adds one line saying no minimum was applied.
> 2. The gate: in a typed code-changing run, a `dispatch` without `--area` does not pay for a subagent start. The refusal says to run `dispatch` again with an area, or `--area none`. Other run types are unchanged. An invalid area value must not pay either.
> 3. Every message that prints a `dispatch` command to the model includes `--area`.
>
> Update old tests that dispatch without `--area` (do not delete or weaken them). Finish with the full test suite and the package validator; report briefly.

</details>

## Worker result

The fixer wrote a new test file and ran it before changing any code. It failed:

```
exit 1
# Subtest: risk area: in a FEATURE run a dispatch without --area pays for no subagent
not ok 1 - risk area: in a FEATURE run a dispatch without --area pays for no subagent
⟨remaining subtests omitted⟩
```

<details>
<summary>Final report (condensed)</summary>

> Status: done, not committed.
>
> Cause: a minimum applied only with `dispatch --area`, and nothing required the flag.
>
> Changes: `--area none` accepted; the gate gives no subagent credit for a `dispatch` without a valid area in the four code-changing run types; refusals and reminders list the areas; policy and instruction files updated; 16 new tests. In old tests only inputs changed; no assertion was removed.
>
> Evidence: new tests failed before the fix (exit 1); final full suite exit 0, 863 of 863 pass; package validator exit 0.

</details>

## Review verdict and fix

Reviewer, started with the model and effort the dispatch named, read-only, told to report blockers and majors only. This run was recorded before the rule that any real defect, a minor one or a nit included, is a BLOCK, so its verdict reads:

```
**Verdict: approve with changes.** I found no deadlock.
```

Under the current rule this review is a BLOCK with two findings (`llm-orchestrator review record --verdict BLOCK --findings 2`): the next implementer round fixes every finding, and a new reviewer reviews again until a review finds nothing; the run cannot close until then. The fix round is below.

<details>
<summary>The two majors (condensed)</summary>

> 1. A `dispatch` with no `--area` still exits 0 and records a spend, but the gate gives it no credit. The model learns this only when the subagent start is refused. Running it again records a second spend, so each corrected dispatch counts twice toward the model budget.
> 2. A bare `budget spend` still gives credit with no area check, so the rule has a way round it.

</details>

The main thread sent both back to the same fixer with `SendMessage` (no new dispatch): a missing `--area` now exits 1 before anything is routed or recorded, and a bare `budget spend` needs `--area` too. The fixer reported 868 of 868 tests passing. In this recorded run no second reviewer followed; under the current rule a new reviewer reviews the fix and records its verdict before `run close` goes through.

## Verification

The main thread ran the release script's test step on a clean copy, then the validator and a direct check of the new safeguard: a `FEATURE` dispatch without a risk area is now refused, with nothing routed or recorded.

```
==> tests (clean copy, root plugin.json symlink excluded)
# tests 868
# pass 867
# fail 0
Attribution check: 116 files OK.
✔ Validation passed
a FEATURE dispatch needs --area: the risk area the change touches (⟨list of risk areas⟩), or --area none when it touches none of them. Nothing was routed or recorded
⟨rest of the output omitted⟩
```

Its exit status:

```
no-area exit=1
⟨rest of the output omitted⟩
```

## Close

The fix was committed, released as a patch version and pushed. The main thread then closed the run:

```
{"run":"close"}
```

## Totals

| Subagent | Tokens (about) | Tool calls | Duration (about) |
|---|---|---|---|
| Fixer, implementation | 138k | 17 | 5.5 min |
| Reviewer | 96k | 9 | 1.5 min |
| Fixer, review round | 154k | 5 | 3 min |
