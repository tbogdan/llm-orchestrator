<!-- llm-orchestrator · created by Bogdan-Gabriel Torcescu · https://www.linkedin.com/in/bogdantorcescu/ · keep this credit when copying or deriving -->
# FEATURE — plan and implement a feature

**Flow**: Plan → TDD → Build → Test → Review → Verify.
**Short flow** (a SIMPLE feature with no risk area): Build → Review → Verify. It applies when the router reads
the request SIMPLE (a SIMPLE declared below that reading does not qualify), the request names no risk area, every
routing call says `--area none`, no file in a risk area is touched and at most 3 files change: one implementer
(`dispatch --phase implementation`), one cheap reviewer (`dispatch --phase review`) that runs the tests after the
last change. No plan, `tdd` or advisor phase, no strategy card, no MemPalace or Sequential Thinking reminder, hold
or close check; delegation and review stay enforced. The first named area, risk file or fourth file ends it, and
the full flow below applies from then on.
**Triggers**: "build", "add", "create", "implement".

## Mandatory

- **Brainstorming before plan mode.** Explore intent, requirements and design before any
  implementation planning.
- **The test-engineer writes the failing test first.** No builder is dispatched before G3 RED.
  Enforced: the start of `backend-fixer`, `frontend-fixer`, `frontend-specialist` or `general` is
  refused until `dispatch --phase tdd` ran and a `test-engineer` started. That nothing in the change
  can be tested is the user's call only (question tool, then `tools skip tdd`). A SIMPLE feature
  (declared on a routing call, or read from the request) owes none.
- **An advisor answer is followed.** When the plan's `dispatch` answers `advisor`, no subagent that
  writes starts before the consult; a consult that fails releases the hold.
- **A fix round reproduces first.** An implementer sent over work already done is refused until the
  main thread loaded `systematic-debugging`; its prompt states the reproduction on real objects
  built the way the library builds them (a factory, a fixture from the repo's own tests, a real
  call). A hand-built stand-in that fails proves nothing about the code.
- Discover project conventions and acceptance criteria before designing against them.
- Independent review wherever a risk floor applies.
- **`impeccable` on any UI** (domain `FRONTEND`, or the feature creates or changes UI or visual
  design — `ui.design_system`): **Plan** — `/impeccable init` when the project has no `PRODUCT.md`,
  then `/impeccable shape` before any UI code; **Build** — an ordinary `/impeccable` new-work
  request after `shape`, or the targeted command the plan names (`layout`, `typeset`, `colorize`,
  `animate`, `adapt`, …); **Review** — `/impeccable critique` + `/impeccable audit` on the changed
  surface, run by the main thread, which passes the findings to the reviewer; **Verify** — `/impeccable polish` before G5. Design-system, UI-styling,
  `frontend-design` and `ui-ux-pro-max` skills are complements, never a substitute.

## Optional (trigger)

- `context7` — any library or SDK API surface, **including familiar ones**; training data lags.
- Design-system + UI-styling skills — alongside `impeccable` when the project has its own design
  system to follow.
- Payment-provider best-practices skill — the change touches a money path.
- Semantic-code MCP — a large cross-file edit.

## Available

Code-architect role, code-explorer, spec-complete code generator (only when the spec is complete and
no clarification is needed).

## Roles and routing by phase

| Phase | Roles | Pair | `dispatch --phase` |
|---|---|---|---|
| Plan / design | orchestrator (plus `feature-dev-code-architect` where the harness has it) | S T3; X T3–T4 complex; F T4 frontier | `plan` |
| TDD | test-engineer | S T2 | `tdd` |
| Standard implementation (API CRUD, UI components) | backend-fixer, frontend-fixer | S T2 | `implementation` |
| Complex state / realtime / native bridge | frontend-specialist | S T3 | `implementation` |
| Money or security implementation | backend-fixer under the domain floor | X T3 | `implementation` |
| Mechanical subtasks | code-simplifier | W T0–T1; the area's implementation floor when it names one | `mechanical` |
| Review | code-reviewer (independent) | S T3; risk floors override upward | `review` |
| Re-review (verify fixes landed) | code-reviewer | S T1, scoped to the fix range when the worst finding of the last round is minor or nit and no complaint came since (the brief says "fix only"), else the whole change | `re_review` |

The planning model must not execute all subtasks itself: X/F plans, S builds, W does mechanical work,
X reviews. Parallel builders require disjoint ownership.

## Gates

Canonical gate names come from [protocol.md](../protocol.md); the detail after each dash is what
that gate means in this flow.

- **G0** Plan Approved — flow built, design approved, ownership defined
- **G1** Evidence / Requirements Complete — requirements complete
- **G2** Hypothesis / Design Valid — design valid
- **G3** Test RED — the failing test observed failing before any builder is dispatched
- **G4** Build GREEN — fresh GREEN
- **G5** Review PASS — independent review after integration
- **G6** Verification Complete — acceptance verification on the affected surfaces

## Notes

Do not invoke incident or provider tooling without relevant evidence. Resolve required and optional
capabilities per phase via [capabilities](../policies/capabilities.md); a missing mandatory item is
declared first, recommended once, and only after explicit refusal carried as a `degraded:` line in
every plan, handoff and report.

## Advisor and strategy cards

Before a decision shard of this flow (plan, design, hypothesis, synthesis) and before any
frontier-tier dispatch, run `strategy decide` and follow its answer: inject the stored strategy card,
consult the `advisor` once, spend an exploratory upgrade, or dispatch as routed. Pass every
dispatch through `dispatch` first, which records the spend; after G4 and G5, record the card's outcome and keep the advisor's card.
See [learning](../policies/learning.md).
