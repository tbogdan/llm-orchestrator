<!-- llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving -->
# Example run: a feature, blocked by review

Condensed from a real run; anonymized.

A `FEATURE` run with an implementer, a review that blocked, a fix round, an approving re-review, a release and a close. Orchestrator messages are quoted as printed, in full or as excerpts, with private or shortened values written as ⟨...⟩ and left-out lines marked as omitted. The task, prompts and reports are translated or condensed.

## What the orchestrator did

- Opened a `FEATURE` run with 2 shards and routed every subagent: implementer S at T2, reviewer S at T3, re-reviewer S at T1.
- Got 9 new tests from the implementer, 7 of which fail against the previous code.
- Blocked the change at review: 2 blockers and 3 majors, all reproduced end to end. All five were fixed, with 6 new or updated tests that failed before and pass after, and the re-review approved.
- Held the close until verification ran: 805 of 805 tests and the validator passed.

## Task

A live test run in another session reported that reuse of a saved guidance note worked at planning level, but the note reached none of the five worker briefs, and could still be recorded as having helped. The main thread checked the claim in the code and asked the user whether to fix it now. The user chose to do it now.

The requirement: when the router says to reuse a note, the worker started for that dispatch must receive the note, and the note must not be marked as successful if no worker received it.

## Run opened

The same command made the first dispatch, whose output is under Dispatch output.

```
{"run":"start","type":"FEATURE","trivial":false,"shards":2,"reason":null,"inline":null}
```

## Plan and shards

The run declared 2 shards. One implementer did the whole change; a reviewer checked it.

## Dispatch output

Implementation:

```
dispatch: S T2 — claude-sonnet-5-5 (effort medium), role backend-fixer, about ~$0.9544 per task (estimated, not measured)
why: default routing (standard_implementation) → S T2; agent default for backend-fixer → S T2; FEATURE/implementation flow phase → S T2; risk floor api-crud implementation S T2 already met by S T2; review floor → S T3; equal-score: off (--score-margin off); claude-sonnet-5-5 medium (score 28, ~$0.9544/task estimated) is kept
learning: normal — no stored strategy and no trigger for the advisor; run as routed (this class of task was seen 9 time(s) before)
budget: recorded as task; frontier 1 in window (2.6% of cap 10%)
next: start the subagent with model "sonnet" (runs claude-sonnet-5-5 by the package's model map of 2026-12-19) (Agent tool `model` parameter) and ask for T2 thinking in its prompt; a subagent does not inherit them
```

Review:

```
dispatch: S T3 — claude-sonnet-5-5 (effort high), role code-reviewer, about ~$2.0001 per task (estimated, not measured)
why: default routing (standard_implementation) → S T2; agent default for code-reviewer → S T2; FEATURE/review flow phase → S T3; review floor → S T3; ⟨rest of line omitted⟩
learning: normal — no stored strategy and no trigger for the advisor; run as routed (this class of task was seen 5 time(s) before)
budget: recorded as task; frontier 1 in window (2.5% of cap 10%)
next: start the subagent with model "sonnet" (Agent tool `model` parameter) and ask for T3 thinking in its prompt; a subagent does not inherit them
```

Re-review:

```
dispatch: S T1 — claude-sonnet-5-5 (effort low), role code-reviewer, about ~$0.6251 per task (estimated, not measured)
why: default routing (standard_implementation) → S T2; agent default for code-reviewer → S T2; FEATURE/re_review flow phase → S T1; equal-score: off (--score-margin off); claude-sonnet-5-5 low (score 23, ~$0.6251/task estimated) is kept
learning: normal — no stored strategy and no trigger for the advisor; run as routed (this class of task was seen 2 time(s) before)
budget: recorded as task; frontier 1 in window (2.4% of cap 10%)
next: start the subagent with model "sonnet" (runs claude-sonnet-5-5 by the package's model map of 2026-12-19) (Agent tool `model` parameter) and ask for T1 thinking in its prompt; a subagent does not inherit them
```

## Worker prompt

<details>
<summary>Implementer prompt (condensed)</summary>

> Think moderately (T2); the token budget is tight, aim under 35 tool calls. Repository ⟨repo⟩ (keep the uncommitted changes already there). Tests first. No commits, no version bump, no test deletions.
>
> A live test showed: `dispatch` said to reuse a saved note, but the note reached none of 5 worker briefs, and a "pass" outcome was accepted for a note no worker saw. The user decided:
>
> 1. When the router says to reuse a note, the worker started for that dispatch must carry it in its prompt. `dispatch` prints a ready block to paste. The gate refuses a start whose prompt lacks the block; naming the note's id alone does not pass. The refusal says exactly how to get the block. Match the requirement to the right role so an unrelated worker is not blocked, clear it once delivered, and drop stale ones. Cover every supported harness, or say which one cannot be covered.
> 2. A "pass" outcome is refused when delivery was required and no worker received the note. Without a gate, keep today's behaviour.
>
> No deadlock: a headless run must always be able to proceed by pasting the block, and a retired or unreadable note must not block.
>
> Update only the documentation lines that describe this. Finish with the full test suite and the package validator. Report behaviour and totals.

</details>

## Worker result

<details>
<summary>Implementer report (condensed)</summary>

> Done, uncommitted. Cause: `dispatch` only pointed at the command that shows a note, nothing checked the worker prompt, and recording an outcome had no precondition.
>
> Behaviour: `dispatch` prints the note as a marked block and records that delivery is owed; the gate refuses a matching worker start without it; a "pass" is refused when no delivery followed.
>
> Evidence: 9 new tests, of which 7 fail against the previous code and 2 pass. Full suite exit 0, 801 of 801 pass. Package validator exit 0.

</details>

## Safeguards

**Close held until verification.** At the first `run close` the orchestrator kept the run open until the work was verified. Excerpt of what it printed:

```
Run not closed yet — it is missing:
- Verification before completion (`verification.checks`): Run `verification-before-completion` before any claim of done: the command you ran, its exit status and the output that shows it.
Do these, then close the run again. If one cannot be done, say why in the final report; the next `run close` goes through and records what was missing.
```

## Review verdict and fix

The first review:

```
**Verdict: block.** 2 blockers, 3 majors. All five were reproduced end to end through `⟨hook entry point⟩` and the real CLIs.
```

<details>
<summary>Findings (condensed)</summary>

> - **Blocker 1, permanent deadlock.** The requirement is dropped after a new user prompt or a new run, so a later delivery is never recorded and "pass" is refused for ever, even when the model follows the refusal exactly.
> - **Blocker 2, stale record.** A requirement left by an earlier session that never started its worker blocks "pass" in later sessions.
> - **Major 1.** On a harness that encrypts the spawn message, no action can ever record delivery.
> - **Major 2.** A resumed worker that carries the block is not counted.
> - **Major 3.** A requirement with no role refuses unrelated workers, and pasting the block into the wrong worker then counts as delivery.

</details>

All five went back to the same implementer with `SendMessage`, each with the rule to apply and a request for a failing test per sequence. Its report: all five fixed; 6 new or updated tests failed before the change and pass after it; full suite 805 of 805, exit 0.

The re-review:

```
**Verdict: approve.** I found no blocker or major introduced by the five fixes, and none of them was left open.
```

## Verification

The main thread ran the release test step on a clean copy, the full suite and the validator:

```
==> tests (clean copy, root plugin.json symlink excluded)
# tests 805
# pass 804
# fail 0
Attribution check: 115 file(s) OK.
clean-copy exit=0
tests exit=0
# tests 805
# pass 805
# fail 0
✔ Validation passed
⟨git status lines omitted⟩
```

It then committed, ran the suite again (`tests exit=0`, 805 pass), pushed, and updated the local plugin. Held at the close, it loaded `verification-before-completion` and ran the remaining copy steps and state checks.

## Close

```
{"run":"close"}
```

## Totals

| Subagent | Tokens (about) | Tool calls | Duration (about) |
|---|---|---|---|
| Implementer | 155k | 19 | 5.5 min |
| Reviewer | 110k | 8 | 3 min |
| Implementer, fix round | 169k | 2 | 2.5 min |
| Re-reviewer | 102k | 6 | 1.5 min |

Figures are as the harness reported them.
