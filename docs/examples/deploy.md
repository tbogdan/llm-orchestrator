<!-- llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving -->
# Example run: a release the gate held back twice

Condensed from a real run; anonymized.

A `DEPLOY` run for a patch release of a command-line tool and its website. The gate held the push until a test run passed on its own, and held the close until verification was done. Orchestrator messages are quoted as printed, in full or as excerpts, with private or shortened values written as ⟨...⟩ and left-out lines marked as omitted.

## What the orchestrator did

- Opened a `DEPLOY` run and brought up 3 follow-ups from earlier runs.
- Held the push until a test run passed on its own.
- Held the close until verification ran and a memory note was filed.
- Recorded 3 surfaces: release changed, site changed, npm publish handed to the user.

## Task

The user's request, translated:

> Cut release ⟨new version⟩ and push it; I will publish to the package registry myself.

## Run opened

The main thread added the request to the work list, then opened the run:

```
⟨1 line omitted⟩
{"run":"start","type":"DEPLOY","trivial":false,"shards":null,"reason":null,"inline":null}
3 follow-ups from earlier runs: t11 "⟨title⟩"; t13 "⟨title⟩"; t56 "surface release deferred: not pushed, not released, not published; npm publish needs ⟨the user's confirmation step⟩". Assess each against this request ⟨rest of the line omitted⟩
⟨rest of the output omitted⟩
```

## Plan and shards

The main thread did the release itself, following the project's release script. This release ran with no subagent and no review.

## Safeguards

**Push held until tests passed.** The orchestrator held the push until a test run had passed on its own. Excerpt of what it printed:

```
Not released yet: in a DEPLOY run `git push` and `npm publish` wait for a test run that passed after the last change, and none has. Run the test suite now as its own shell command (`npm test`, `pytest`, the project's own; no pipe, `tail`, `;` or `&&`), read that it passed, then push or publish again. A test run that failed does not count, and a change made after the passing run owes a new one.
```

The main thread ran `npm test` alone, waited for it to finish with exit code 0, and only then committed, tagged and pushed:

```
⟨3 lines omitted⟩
## ⟨branch⟩...⟨remote branch⟩

⟨hash⟩	refs/tags/⟨new version tag⟩
```

Then it updated the version on the project's website, deployed it and checked that the pages answered 200.

**Close held until verification.** Before closing, it recorded the surfaces:

```
done t57
done t56
recorded: surface release changed
recorded: surface site changed
recorded: surface npm deferred (owner: user): npm publish of ⟨new version⟩: ⟨publish script⟩ --publish-only needs the user's ⟨confirmation step⟩
added t58 handed off to the user (owner-only): it holds nothing and run close prints it for the final report
```

At the close the orchestrator asked for the verification and the memory note first. Excerpt:

```
Run not closed yet — it is missing:
- Verification before completion (`verification.checks`): Run `verification-before-completion` before any claim of done: the command you ran, its exit status and the output that shows it.
- MemPalace (`memory.checkpoint`): Before the turn ends, file what the next session needs (`mempalace_add_drawer`): the decision, the non-obvious finding and what is left to do — never credentials or raw logs.
Do these, then close the run again. If one cannot be done, say why in the final report; the next `run close` goes through and records what was missing.
```

## Verification

Held at the close, the main thread loaded `verification-before-completion`, filed a memory note (what was released, what was left to the user, and that the test run must be its own command), then checked the real state: branch in sync with the remote, the new tag present on the remote, the website answering, and the package registry still on the previous version, as expected.

```
## ⟨branch⟩...⟨remote branch⟩

⟨hash⟩ chore: release ⟨new version⟩
⟨hash⟩ ⟨previous commit⟩
⟨hash⟩	refs/heads/⟨branch⟩
⟨hash⟩	refs/tags/⟨new version tag⟩
⟨previous version⟩
site 200
```

## Close

The close output shown here is the current format of the close message, not text recorded in this run; the run's own close printed the same kinds of lines.

```
{"run":"close"}
NOT done (3); name each as not done in the final answer:
⟨2 lines omitted: t11 and t13, handed off in earlier runs⟩
- t58 "surface npm deferred: npm publish of ⟨new version⟩: ⟨publish script⟩ --publish-only needs the user's ⟨confirmation step⟩": handed off to the user: owner-only (the user does it): npm publish of ⟨new version⟩: ⟨publish script⟩ --publish-only needs the user's ⟨confirmation step⟩
Surface table (report it in the final answer):
- release | changed
- site | changed
- npm | deferred (owner: user) | npm publish of ⟨new version⟩: ⟨publish script⟩ --publish-only needs the user's ⟨confirmation step⟩
```

## Totals

| Item | Value |
|---|---|
| Subagents | 0 |
| Safeguards that held the run | 2 (push, close) |
| Handed to the user | 1 (registry publish) |
