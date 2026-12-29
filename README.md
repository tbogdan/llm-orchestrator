<!-- llm-orchestrator · created by Bogdan-Gabriel Torcescu · https://www.linkedin.com/in/bogdantorcescu/ · keep this credit when copying or deriving -->
# llm-orchestrator

Give your AI coding agent the habits of a good engineering team.

<p align="center">
  <a href="https://llm-orchestrator.org/"><img src="docs/assets/readme-card.gif" width="900" alt="One /task becomes station tickets for cheaper models, a bill prints the routing for each part, and gates G0 to G6 are stamped until the tests pass. Click to open llm-orchestrator.org."></a>
</p>
<p align="center">
  <a href="https://llm-orchestrator.org/"><b>llm-orchestrator.org</b></a>: example runs for five kinds of task, how each part is routed to a model, and the seven gates.
</p>

You write one line. The agent works out what kind of task it is, plans it, splits it across
specialist subagents, gives each part to the cheapest model that can do it well, checks the work at
every step, and says "done" only when the tests prove it.

```
/task "users can't reset their password from the mobile app"
```

- **You stop babysitting.** One line in, a reviewed and tested result out.
- **You pay for the work, not for the biggest model.** Each part runs on the cheapest model that
  clears its risk level. The top-tier model is called only for hard decisions, and never for more
  than 10% of a week's work.
- **It keeps what it learns.** When a top-tier model solves a hard problem, the solution
  is saved as a short checklist. Next time, an everyday model follows the checklist.
- **It works where you already work.** Claude Code, Codex, OpenCode and Kilo, with 38 scored models from 15 providers (the counts in `models/top-models.json`). On OpenCode and Kilo there is no turn-end continuation and the headless advisor command is not verified; see What it does not do.

## License

Licensed under the [Apache License, Version 2.0 (Apache-2.0)](https://www.apache.org/licenses/LICENSE-2.0). You may use, modify and distribute this software freely, including commercially. The license includes a patent grant. If you distribute it or a modified version, keep the copyright and license notices and the [NOTICE](NOTICE) file, and state significant changes you make. The author is **Bogdan-Gabriel Torcescu** (https://www.linkedin.com/in/bogdantorcescu/). See [LICENSE](LICENSE) and [NOTICE](NOTICE).

Copyright (c) 2026 Bogdan-Gabriel Torcescu — https://www.linkedin.com/in/bogdantorcescu/

## The problem it solves

AI coding agents are fast, and they have four bad habits. This package replaces each one.

| Without it | With it |
|---|---|
| The agent starts editing before it understands the task. | It classifies the task first (bug, feature, incident, refactor, investigation, review, deploy, config, research or operations) and follows that task's own plan. |
| One long session does everything on the most expensive model. | The work is split into parts. A small part goes to a small model; a risky part gets a stronger model and a stricter reviewer. |
| Every session starts from zero. | Decisions, evidence and lessons go into memory. A new session, or one that lost its context, picks up where the last one stopped. |
| "Done" means "I think it works". | Seven checkpoints, in order. A failing test exists before the fix. Done needs fresh test output, not the agent's own summary. |

Think of a building site. Nobody gives the whole house to one worker. A site manager reads the plans,
sends the electrician to the wiring and the apprentice to carry bricks, checks each stage, and calls
in the senior engineer only for the hard decisions. llm-orchestrator is that site manager for your
AI agents.

## What you get

**The right specialist for each part.** 16 roles, from a read-only code explorer to a database
migration author, a payment webhook specialist and an independent reviewer. Harder tasks fan out
wider: 2 agents for a moderate task, up to 4 for a critical one.

**Cost-effective by default.** Before every subagent starts, one command (`dispatch`) picks its
model tier, thinking level and model: the cheapest that clears the risk level of that part. It also
checks whether a saved checklist already covers this kind of work, and records the dispatch against
the weekly 10% cap for top-tier models. When a cheaper model at higher thinking scores the same, or within 2 points (`--score-margin`), as the mapped one, the cheaper seat is taken, except where the work needs judgment or the seat is a review; a cheaper seat on a top-tier model counts against the 10% cap like any other top-tier dispatch; only the advisor and a model you ask for by name are outside it. A risk area raises both the builder and the reviewer: a one-line change to a
refund rule is built on the X tier and reviewed there with more thinking, by an agent that did not write it.

**Top-tier models as consultants.** A frontier model (such as Fable or Astra) is asked for advice at a
plan, a design, a diagnosis or a synthesis. It answers in one short note; the everyday model does the
work.

**It learns from every expensive answer.** That note is saved as a strategy card: when this
situation appears, do these steps, avoid these traps, check this. The next similar task gets the card
on a cheap model. Cards earn trust on real work: three passes promote one, two failures retire it.
Learning never runs a task twice to compare, so it costs no extra calls.

**Memory that survives a closed laptop.** The plan, the evidence, each checkpoint and each decision
are written down as the task moves.

**It keeps itself on track.** Hooks in your IDE notice when the agent skips the plan, forgets a tool
it should use, or stops on "next, I'll…" while the task is still open, and send one short reminder.
Where reminders were ignored in real sessions, the rule is enforced instead: a subagent does not start
until `dispatch` has chosen its model, a run does not open until the skill is loaded, files are not
changed with no run open or while a mandatory tool is being ignored, and a run does not close
without its checks and, after a top-tier answer, its strategy card. Cost control is not something you have to ask for.

**Nothing is left unfinished.** Every request, and every gap or bug the agent notices on the way, goes
on a per-project list of work items (`llm-orchestrator todo`). A new request is checked against the work
in progress, a session's run does not close and its turn does not end while an item it added is open (every
session sees the whole list), and `run close` lists under NOT done what was dropped or waits on the user ([details](docs/REFERENCE.md#work-items)).
A definition of done holds the close of a code run: an impact map with a verdict for every surface the change reaches (desktop, mobile, site, stores), the review's findings on the list, and, after a change that touches money, the question whether to run an end-to-end test in a local sandbox ([details](docs/REFERENCE.md#definition-of-done)).

**It adapts to your project.** It reads your languages, frameworks, test commands and the rules in
your `AGENTS.md`. It tells the agent which MCP servers and skills your project has, so it uses yours
instead of a generic one.

**On everywhere, once.** Install it once and it engages in every project you open. A project that
does not want it adds an empty `.orchestrator-off` file.

**Safe to try.** Every install is a dry run until you add `--apply`. Uninstall removes only the files
it wrote. `install --repair` restores package files that were edited, keeping a `.bak` of each.

## The tools it brings in

Each task type has tools that make it better. The orchestrator knows which ones fit, reminds the
agent to use them, and tells you when one is missing, with the exact install command.

| Tool | What it adds | When |
|---|---|---|
| [Superpowers](https://github.com/obra/superpowers) | Proven workflows: brainstorm before building, test first, debug by evidence, verify before "done". | Every task |
| [MemPalace](https://github.com/MemPalace/mempalace) | Long-term memory across sessions and projects. | Every task |
| [Sequential Thinking](https://github.com/modelcontextprotocol/servers/tree/main/src/sequentialthinking) | Keeps a short note of an important decision: what was chosen, the options, the evidence. Recommended; a plain note does as well. | An important decision |
| [Caveman](https://github.com/JuliusBrussee/caveman) | Short, complete messages between agents. Fewer tokens, same facts. | Every task |
| [RTK](https://github.com/rtk-ai/rtk) | Compresses shell output before the model reads it. | Every shell command |
| [Context7](https://context7.com) | Current documentation for the exact library version you use. | Any code that uses a library |
| [Exa](https://exa.ai) | Web search with sources, for anything recent or external. | Any external fact, every research task |
| [Serena](https://oraios.github.io/serena) | Finds and edits code by symbol: a definition, every caller, a rename across files. Reads far less to find the same thing. | Any task on code |
| [Impeccable](https://impeccable.style) | A design pass before building and a polish pass before review. | Any UI work |
| [Copywriting skills](https://github.com/coreyhaines31/marketingskills) | Clear text for people, with no invented claims. | Copy, emails, docs, release notes |
| [Playwright](https://github.com/microsoft/playwright-mcp) | Reproduces and confirms a UI bug in a real browser. | UI bugs |
| [Trail of Bits skills](https://github.com/trailofbits/skills) (`differential-review`, `fp-check`) | A security review of the diff, then a false-positive check of each finding before it can block. Recommended; installed on your yes, as skills on every harness. | Security-area reviews |
| [Semgrep](https://github.com/semgrep/semgrep) | A static scan of the changed files, so a security review does not rest on reading alone. The code is scanned on your machine; the rules are downloaded from semgrep.dev. Recommended; installed on your yes. | Security-area reviews |

Every security-area review brief also carries a built-in checklist, `policies/security-review-checklist.md`
(adapted from Anthropic's MIT [security-review prompt](https://github.com/anthropics/claude-code-security-review)),
whether or not the Trail of Bits skills are installed.

Each row links to the tool's official source. When one is missing, the agent tells you what it adds
and asks once; say yes and it installs it for you (`llm-orchestrator tools install <tool> --harness
<ide> --yes`). If you would rather not be asked each time, say so once: the agent stores that with
`llm-orchestrator tools accept-auto-install` (only after you chose the `accept-auto-install` option in its question;
the flow gate records it, `--revoke` takes it back), and missing tools then install without asking
(`tools install --all-missing --yes`). This guards against an accidental self-grant, not a hard boundary; see the
reference for the known gaps. Install steps name an exact version or commit; the few that can only
fetch the newest code say so and are still asked about, one by one. Every separate tool has a route on Claude Code,
Codex, OpenCode and Kilo (commands, a config entry, or exact manual steps), while the incident skills ship with this package; the per-harness table is in the [reference](docs/REFERENCE.md#installing-the-core-tools).
A tool you do not want is skipped with one command, `llm-orchestrator tools skip <tool>`. The work
continues and every report says what was skipped. Install routes and the rules behind each reminder
are in the [reference](docs/REFERENCE.md#the-7-mandatory-core-tools).

`llm-orchestrator tools missing --harness <ide>` checks presence only. `llm-orchestrator tools check --harness <ide>`
starts each recommended MCP server configured for that IDE, lists its tools (and opens `about:blank` in Playwright), and
exits 1 naming the server and the error when one is dead. A server the repository's config defines or changes (a file
in the project, or one the IDE finds walking up from it) is started only with `--trust-project`. Your own config in
your home directory stays yours, even when the project is your home directory.

**Nobody to answer?** The gate detects some headless runs: `codex exec`, `claude -p` (decided by the nearest `claude`
above the hook; not on Windows, and not when a host answers for it), `opencode run` 1.x and `kilo run` (attached to a server too). OpenCode 2.x one-shot runs are not detected.
For any run it misses, set `LLM_ORCHESTRATOR_HEADLESS=1`. The agent then never stops to ask about a missing tool, or one
installed on disk but not callable: it continues and reports `degraded: <tool>`, and no change waits for that tool. The
same holds when a question tool fails or gets no answer. Review and delegation still apply.

## How it works

1. **Classify.** Which of ten task types is this? Each has its own plan and checkpoints.
2. **Plan.** Split the work into parts with clear owners, so no two agents edit the same file.
3. **Route.** For each part: model, thinking level, a saved strategy card if one exists, and the
   budget check.
4. **Build and check.** Seven checkpoints, from "plan approved" to "verified on the real system".
   An independent reviewer checks anything that touches money, auth, data migrations or security.
   In a feature, bug fix or refactor, subagents make the changes (Claude Code, Codex) and the run
   does not close until a reviewer has seen the last one and run a check on it. Only you can waive that: answer the
   question it asks you, or set `LLM_ORCHESTRATOR_NO_ENFORCE=1`.
   A release (`git push`, `npm publish`) in a deploy run waits for a test run that passed after the last change.
   A small feature takes the **short flow**: when the request reads SIMPLE (the router's own reading, not a lower level
   the agent declares), names and touches no risk area, and changes at most 3 files, it gets one implementer and one
   cheap reviewer. No plan, test-first or advisor phase, no strategy card, no memory or sequential-thinking checks. The
   first area, risk file or fourth file ends it, and the full flow applies from then on.
5. **Prove and remember.** Fresh test output, then a memory checkpoint and a strategy card if a
   top-tier model helped.

$/task is the Artificial Analysis benchmark cost of one benchmark task for that model and effort: a relative comparison between models, not the billed cost of a dispatch. A risk-area floor (for example auth or payments) can raise the price of a flow far more than the model choice does.

What one routing decision looks like (`llm-orchestrator dispatch --task-type FEATURE --phase implementation --role backend-fixer --area api-crud --tags api,validation --harness claude --dry-run`; `--explain` prints the full reasoning):

```text
dispatch: S T2 — claude-sonnet-5-6 (effort medium), role backend-fixer, about $0.74 per task
complexity MODERATE (default: no request file)
why: risk floor api-crud implementation S T2 already met by S T2
budget: dry run: nothing written
next: order: refused until a tdd dispatch and its test-engineer ran; name the failing test in its prompt
next: start the subagent with model "sonnet" and effort "medium" (Agent tool `model` and `effort` parameters)
next: in the subagent's brief: read by symbol or line range, cap test output, search project memory for the area before reading code, and put independent reads and searches in one message or one shell line
```

## Watch one task go through

Condensed from a real run; anonymized.

**What the orchestrator did** in this bug fix: opened a run with 2 shards, had a failing test run before any code changed, sent the change to a separate read-only reviewer that found 2 majors, had both fixed (the fixer reported 868 of 868 tests passing) and closed the run. Orchestrator lines are as printed, with private or shortened values written as ⟨...⟩ and left-out lines marked as omitted.

**Task.** A routing minimum for risky work applied only when `dispatch` got `--area`. Recent trial runs and local sessions showed:

```text
dispatch calls: 35  with --area: 0
local sessions: dispatch calls: 403  with --area: 137
```

**Run opened.**

```text
{"run":"start","type":"BUG_FIX","trivial":false,"shards":2,"reason":null,"inline":null}
```

**Dispatch.** The fixer gets a model and an effort before it starts:

```text
dispatch: S T3 — claude-sonnet-5-6 (effort high), role backend-fixer, about $1.42 per task
next: start the subagent with model "sonnet" and effort "high" (Agent tool `model` and `effort` parameters)
```

**Red test.** Written and run before any code changed:

```text
exit 1
# Subtest: risk area: in a FEATURE run a dispatch without --area pays for no subagent
not ok 1 - risk area: in a FEATURE run a dispatch without --area pays for no subagent
⟨remaining subtests omitted⟩
```

**Review verdict.** A separate read-only reviewer found two majors, and both went back to the fixer. This run was recorded before the rule that any real defect, a minor one or a nit included, is a BLOCK, so the reviewer wrote:

```text
**Verdict: approve with changes.** I found no deadlock.
```

Under the current rule this review is a BLOCK with two findings (`review record --verdict BLOCK --findings 2`): the next implementer round fixes every finding, and a new reviewer reviews again, except after minor findings whose fix passes the delta check; `run close` is refused until the BLOCK lifts.

**Close.**

```text
{"run":"close"}
```

The full runs, with prompts, safeguards and totals: [bug fix](docs/examples/bug-fix.md), [feature blocked by review](docs/examples/feature.md), [release held back twice](docs/examples/deploy.md).

## Quick start

**Claude Code.** Type these two in any session:

```
/plugin marketplace add tbogdan/llm-orchestrator
/plugin install llm-orchestrator@tbogdan
```

Keep it current with `/plugin update llm-orchestrator@tbogdan`. After an update the session says once that a newer
version is installed: restart the session, since until then its hooks run the old one.

**Codex, OpenCode, Kilo (and Claude Code project files).** Node 22+:

```sh
npx llm-orchestrator init    --project /path/to/app                          # read-only: what is missing
npx llm-orchestrator install --global --harness codex,opencode,kilo --apply  # once, for every project
npx llm-orchestrator install --project /path/to/app --harness codex --apply  # or one project
npx llm-orchestrator doctor  --project /path/to/app --harness codex          # check it
```

| Harness | Fastest install | What it gives you | Reload |
| --- | --- | --- | --- |
| Claude Code | `/plugin install llm-orchestrator@tbogdan` | the `orchestrate-core` skill, `/llm-orchestrator:task` and the other commands, the role agents | new session |
| Claude Code (full) | `npx llm-orchestrator install --project . --harness claude --apply` | skill + commands + role agents (none when the plugin is enabled, since it ships them) + `CLAUDE.md` binding | `/reload` or new session |
| Codex | `npx llm-orchestrator install --project . --harness codex --apply` | `AGENTS.md` span, skill, `~/.codex/prompts/*.md`; no role agents by default | new Codex session |
| OpenCode | `npx llm-orchestrator install --project . --harness opencode --apply` | `.opencode/command(s)/*.md`, skill, role agents (the `general` role as `generalist`) except `explore` (built-in) | restart `opencode` |
| Kilo | `npx llm-orchestrator install --project . --harness kilo --apply` | `.kilo/command(s)/*.md`, skill, role agents (the `general` role as `generalist`) except `explore` (built-in) | restart Kilo |

A project install writes the role agents by default, with those exceptions; `--with-agents` writes every one (for Codex, the generic copy), `--no-agents` none.

Prefer to let your agent do it? The [reference](docs/REFERENCE.md#let-an-agent-install-it-for-you)
has a prompt that installs the orchestrator and asks you once before installing anything else.

### The commands

```sh
/task "describe the work"        # plan, build, review and verify, end to end
/task-plan "describe the work"   # plan only: see the flow before anything runs
/task-status                     # where the active work stands
/task-verify                     # re-run verification against the evidence
/task-cancel                     # stop cleanly
/orchestrate                     # load the entrypoint without starting a task

/incident-start                  # open the record, start collecting evidence
/incident-evidence               # logs, metrics, traces: no fix yet
/incident-fix                    # fix inside the evidenced scope
/incident-verify                 # check against the recorded evidence
/incident-close                  # only after verification is recorded
```

## Cost profiles

Three profiles set how the router spends within the model matrix:

- **economy**: read-only workers on the cheapest tier; the test-engineer (E2E running) and reviews with no risk area are capped at S.
- **balanced** (the default): the routing as the matrix gives it.
- **quality**: a writing role thinks one notch deeper.

```
llm-orchestrator profile set quality              # this project
llm-orchestrator profile set economy --global     # every project; the project's own setting wins
llm-orchestrator profile show                     # the one in effect, and where it came from
```

A risk floor (money, auth, migrations) and the step-up after a failed review always come first: a profile never lowers either. A cost profile never goes below a risk-area floor. A phase that seats a read-only role keeps its pair, and the profile does not move it. The dispatch brief shows the one in effect as `profile: <name> (<source>)`. `profile set` and `profile show` take `--project <dir>` to act on another directory.

**Same dispatch, three budgets.** A BUG_FIX fix by the backend-fixer at MODERATE with no risk area, on the Claude ladder (`route --task BUG_FIX --phase fix --role llm-orchestrator:backend-fixer --complexity MODERATE --provider anthropic --score-margin off --profile <name>`): quality seats claude-sonnet-5-6 at high, $1.42 per task; balanced and economy both seat it at medium, $0.74 per task. Economy does not move a writing seat, so the two match here.

**Where economy changes the seat.** A FEATURE review by the code-reviewer at CRITICAL with no risk area: balanced seats claude-opus-5-6 at medium, $1.62 per task; economy seats claude-sonnet-5-6 at high, $1.42 per task (`route --task FEATURE --phase review --role llm-orchestrator:code-reviewer --complexity CRITICAL --provider anthropic --score-margin off --profile <name>`). A risk floor beats the profile: with `--area auth` under economy the seat is claude-opus-5-6 at xhigh (X T4, $3.48 per task), the independent review floor.

A risk floor beats the profile every time. $/task is the Artificial Analysis benchmark cost proxy for one task, a relative comparison between seats, not a billed figure.

## What it does not do

- It cannot see which model your IDE really ran. The weekly 10% cap counts the dispatches the orchestrator
  reports, so it holds when the agent follows the flow. It starts again each Monday, or when you ask for `budget reset`.
- The hooks see the main agent, not its subagents. A reminder is a sentence, not proof that a tool
  ran.
- A strategy card is tested by the next real task, so a bad card is found at its second use. That is
  why cards are short and are retired after two failures.
- New models have list prices but no measured score yet. They are kept out of critical review seats
  until they are measured.
- On OpenCode and Kilo there is no turn-end continuation, and the headless advisor command is not
  verified.

## Learn more

The [reference](docs/REFERENCE.md) covers everything else: the mandatory tools and their install
routes, per-IDE installs, project bindings, flow adherence and skips, cost-aware routing and the model
shortlist, the advisor and strategy cards, updating, development and troubleshooting. The rules
themselves live in [SKILL.md](SKILL.md), [policies/](policies/) and [workflows/](workflows/).

## Attribution

Every file this package owns (registries, schemas, lib, bin, adapters, policies, workflows, docs, skills, and every file the installer generates into a consuming project) carries a hidden-but-machine-readable attribution marker. Tests and fixtures are deliberately excluded — fixtures must stay byte-exact for discovery hashing.

- Markdown: line 1, or immediately after frontmatter's closing `---`.
- JS/MJS: line 1, or line 2 after a shebang.
- JSON: `"_attribution"` as the first key of the root object.

Keep the credit line when copying or deriving from this project.
