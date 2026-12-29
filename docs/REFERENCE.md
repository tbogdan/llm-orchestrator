<!-- llm-orchestrator · created by Bogdan-Gabriel Torcescu · https://www.linkedin.com/in/bogdantorcescu/ · keep this credit when copying or deriving -->
# llm-orchestrator — reference

The [README](../README.md) says what the orchestrator is for and how to install it. This page holds
everything else: installing with an agent, the mandatory tools and their install routes, per-IDE
installs, flow adherence, cost-aware routing, the advisor and strategy cards, updating, development
and troubleshooting.

## Let an agent install it for you

Paste the block below into any capable coding agent (Claude Code, Codex, OpenCode, Kilo). It
installs the orchestrator itself without asking, then **stops and asks you once** before touching
anything else — installing third-party tools on someone's machine is not a decision an agent gets to
make silently.

````text
Install llm-orchestrator in this project, then report back.

STEP 1 — install the orchestrator (do this without asking):
  - On Claude Code: run `/plugin marketplace add tbogdan/llm-orchestrator` then
    `/plugin install llm-orchestrator@tbogdan`.
  - On any other harness, or if you also want the project files (commands, agent, AGENTS.md
    bindings): run `npx llm-orchestrator install --project . --harness <harness> --apply`,
    where <harness> is one of codex | claude | opencode | kilo.

STEP 2 — find the gaps (read-only, writes nothing):
  Run `npx llm-orchestrator init --project .`
  It prints each of the 7 mandatory core tools as [present] or [missing], with the exact
  install command for each missing one, and whether AGENTS.md has the orchestration
  bindings section.

STEP 3 — ASK ME BEFORE INSTALLING ANYTHING ELSE. Do not skip this step.
  Use your harness's native question mechanism (AskUserQuestion on Claude Code,
  request_user_input on Codex, question on OpenCode, ask_followup_question on Kilo).
  Ask once, batched, and include in the question:
    - the list of missing tools,
    - the exact command you would run for each,
    - that `brew install rtk` needs Homebrew (on Linux RTK's upstream install script is the
      route) and that the `/plugin` lines only work on Claude Code,
    - that declining is fine: the core still runs, in declared degraded mode.
  Then install exactly the ones I approve, and nothing I did not approve.

STEP 4 — verify and report:
  Run `npx llm-orchestrator doctor --project . --harness <harness>` and show me the output.
  Tell me plainly which tools are still missing and which gates are therefore degraded.
  Do not claim the install succeeded without showing the doctor output.
````

The same shape works as a standing instruction in `AGENTS.md`/`CLAUDE.md` if you want new sessions
to self-install. Keep step 3 intact if you do — an agent that installs MCP servers and Homebrew
formulae unprompted is a worse problem than a missing gate.

## Why

Ask an agent to fix a bug and you usually get one long session: it reads a bit, guesses, edits,
declares victory, and you find out later that nothing was verified. Ask it to parallelize and you
spend your afternoon writing subagent prompts by hand, then merging the mess when two of them edited
the same file.

The work that makes the difference is the same every time — classify the task, gather evidence
before theorizing, write a failing test first, split what can run in parallel, keep agents out of
each other's files, review independently, verify before claiming done, record what was learned. It
is mechanical, and nobody wants to re-type it into every prompt.

`llm-orchestrator` makes that flow the default. It ships as a skill your agent must load before it
does anything, so the process runs whether or not you remembered to ask for it, and it is written
once in portable form instead of being copy-pasted and left to drift across every project's
`AGENTS.md` and every harness's config.

## How it works

1. **Discover** — `lib/project-discovery.mjs` reads the project (languages, frameworks, domains, commands, and any `## Orchestration bindings (project)` section in AGENTS.md) into a `ProjectProfile`.
2. **Inventory** — the running session reports which tools/MCPs/skills it actually has, with permission and evidence, into a `ToolInventory`. Nothing is inferred from config files; only live, observed access counts.
3. **Resolve** — `lib/capability-resolver.mjs` combines the task, the project profile, the tool inventory, the registries (`registries/*.json`) and any explicit user decisions into a `CapabilityPlan`: which capabilities are mandatory/required/optional, which concrete tool binds each one, what's missing, and whether the plan is running in declared degraded mode.
4. **Dispatch** — `lib/dispatch-contract.mjs` narrows that plan into a `DispatchContract` for each bounded subagent shard: only the facts, bindings and acceptance conditions that shard needs.
5. **Render** — `adapters/*` turn the plan into native artifacts per harness (Codex prompts/AGENTS.md, Claude Code commands/agents/skills, OpenCode/Kilo commands/agents), installed atomically and idempotently by `lib/installation.mjs`.

### Obligation levels

- **Mandatory** — skipping it makes the work invalid, not merely worse. It is a gate. If it cannot run, the orchestrator states the gap *first*, recommends installation once (exact command), and only after an explicit user refusal continues in **declared degraded mode** — every plan, handoff and final report carries a `degraded:` line naming the missing item. Silent fallback is a violation.
- **Optional** — used when its stated trigger holds. Judgment call, but the trigger is not.
- **Available** — exists, costs nothing to ignore, reach for it when it fits.

### The 7 mandatory core tools

These apply to every task, everywhere, regardless of harness (see `registries/core-profile.json`):

| # | Capability | Preferred implementation | Why it's a gate |
|---|---|---|---|
| 1 | `orchestration.bootstrap` | using-superpowers | The orchestration entrypoint must load before any planning or execution. |
| 2 | `memory.recall` | mempalace | Prior session/task memory must be recalled before planning. |
| 3 | `memory.checkpoint` | mempalace | A memory checkpoint is required at session end and after any non-obvious finding. |
| 4 | `communication.concise` | caveman | Concise, complete contracts, not padded prose. |
| 5 | `shell.rtk` | rtk | Shell phases run through the configured output-reduction wrapper without changing command semantics. |
| 6 | `docs.current` | context7 | Version-sensitive or uncertain library/platform work needs current, versioned documentation — even for familiar libraries. |
| 7 | `research.retrieve` | exa (exa-search) | External/current facts, vendor behavior not in local docs, research-type tasks, and any claim about versions/prices/APIs need retrieved sources, not recalled ones. |

Four more gates are equally mandatory, at their own trigger rather than on every turn: `verification.checks` (verification-before-completion, before any completion claim), `skill.check` (before any action, check whether a skill already covers it), `tool.discovery` (search before declaring a tool absent), and `user.native_question` (every question to the user goes through the harness's native mechanism, batched into one question — `AskUserQuestion` on Claude Code, `request_user_input` / `update_plan` on Codex, `question` on OpenCode, `ask_followup_question` on Kilo; see `policies/questions.md`).

One more is mandatory by domain — `D1`, `ui.design_system` → [Impeccable](https://impeccable.style) (`impeccable`, Apache-2.0; `registries/core-profile.json` order 13, `domain_conditional: true`). It applies to every task whose pre-evaluation domain is `FRONTEND`, or that creates, changes, reviews or audits UI or visual design: `/impeccable shape` (or `critique`) before building — `/impeccable init` first when the project has no `PRODUCT.md` — and `/impeccable audit` + `/impeccable polish` before G5; each `workflows/<type>.md` names the command for each phase. `ui-ux-pro-max`, `frontend-design`, `design-system`, `ui-styling` and `web-design-guidelines` stay available as complements — they never substitute for it silently, and the resolver will not bind them in its place. A missing Impeccable follows the same portability rule as the core tools: gap declared first, install recommended once, degraded only after an explicit refusal.

A second one is mandatory by domain — `D2`, `code.semantic_edit` → [Serena](https://oraios.github.io/serena) (`serena` MCP; `registries/core-profile.json` order 14, `domain_conditional: true`). It applies to every task that locates or changes code. Serena gives the agent symbol tools over a language server: the outline of a file, a definition, every caller, and renames or replacements that reach every reference. The agent reads far less to find the same thing. Plain reads stay right for small files, configuration and prose; on code they never substitute for it silently.

#### Recommended: decision notes

`reasoning.checkpoints` → Sequential Thinking (`sequentialthinking` MCP) keeps a short note of an important decision: the decision, the options compared, the evidence and what is open. A plain note counts the same. The gate reminds once, on a `COMPLEX` or `CRITICAL` run after 8 work calls, and never holds or refuses anything for it; a missing tool is no gap. When and how: the section Decision notes in `policies/dispatch.md`.

#### Installing the core tools

**Let the agent do it.** Every tool the orchestrator requires or recommends is registered with its
official source, licence, what it adds and the exact install steps for each harness
(`registries/preferred-tools.json`, checked against each project's own README). At the start of a
session the agent is told which are missing, says what each adds and where it comes from, and asks
you once. On a yes it installs them itself:

```sh
llm-orchestrator tools missing --harness codex          # what is missing (presence only), why it matters, where it comes from
llm-orchestrator tools install serena context7 --harness codex          # the plan, nothing runs
llm-orchestrator tools install serena context7 --harness codex --yes    # runs the steps, then checks
llm-orchestrator tools check --harness codex [--json]   # do the configured MCP servers answer?
```

**Once for all installs.** When the user agrees that missing recommended and required tools may be installed
automatically from now on, the agent runs `llm-orchestrator tools accept-auto-install` once, and the flow gate records
that acceptance in its own ledger (its state root, `auto-install-accepted.json`, written by the hook only; `--revoke`
clears it). The command itself writes nothing, and no file is authority for the CLI: `tools install` runs only with
`--yes`. With the acceptance on record the agent installs with `--yes` without asking again, unless the install output says a
tool fetches the newest code: the agent asks about that tool by name first. The gate refuses a
main-thread `tools install` without `--yes` with "acceptance on record; re-run with --yes".
`tools install --all-missing --harness <h> --yes` installs what `tools missing` lists, except a tool with a step that
fetches the newest code: the acceptance does not cover it, so the agent asks about that tool by name and runs
`tools install <tool> --harness <h> --yes` only on a yes.

**Exact versions.** Every third-party fetch in an install step names one: an npm or PyPI version, or a full git commit (the
skills CLI, `npx github:`, OpenCode plugins, `codex plugin marketplace add` with its ref option, `claude plugin
marketplace add owner/repo#<commit>`). Claude Code takes a commit there from 2.1.324 on: with an older one, `tools install`
stops before any step and says to run `claude update`. The pin covers the
named package, not its own dependencies. What cannot be pinned carries an
`unpinned` reason in the registry, and `tools missing`, `tools install` and the question to the user show it: rtk from
Homebrew, Google Chrome for Playwright, the `claude-plugins-official` marketplace on Claude Code
(for Superpowers: it has no release tag, and Claude Code refuses a commit for that reserved name), and the OpenCode 2.x marketplace entries. A server, plugin
or marketplace you already have is kept at the version you wrote, pinned or not; a marketplace of the same name from
another repository fails the step.
Consent is tied to the question's structure, not to words of any language: the agent asks through the question tool
with an option whose label contains the literal token `accept-auto-install` and an option to decline without it. The
flow gate lets `tools accept-auto-install` through only from the main thread, once, right after the user chose that
option (an unrelated answer or the decline does not count). When the record cannot be written, or removed by `--revoke`, the
gate refuses the command with the error, and the answer or the acceptance stays as it was. Any other write that names the record or
`lib/auto-install.mjs` is refused. `tools missing` and `doctor` (`recommended.auto_install`) show the record.

This protects against an accidental or casual self-grant; it is not a hard boundary. Known gaps: code running as the
same user can install by itself (through the harness CLIs, or by passing `--yes`, which the gate does not police
without a record); `LLM_ORCHESTRATOR_NO_ENFORCE` turns the gate off; a wiped state root forgets the acceptance (fails
closed: the user is asked again).

**Routes per harness.** Every installable tool has one of these on each harness: `command` (CLI steps the install runs),
`config` (a block merged into the harness config; a `.jsonc` file is edited in place with its comments kept, and an
entry the user already has is never changed), `manual` (exact steps printed, never run) or `none` (nothing to install
there, with the reason). A plugin or marketplace that is already there counts as configured, not failed. On OpenCode,
a config that already has `plugins` / `marketplaces` (2.x) gets the plugin in that shape (unverified: no OpenCode CLI
was available to check). `cloudflare-builds` ends as `needs_sign_in`: it is configured, and answers only
after the sign-in the output names. Partial routes say so in their notes: Kilo gets Superpowers and Caveman as skills only (no
hooks, no plugin wiring); every harness gets the Trail of Bits skills as skills only; rtk's Kilo setup patches one project at a time; rtk's global OpenCode setup also patches Claude Code.

| Tool | claude | codex | opencode | kilo |
|---|---|---|---|---|
| `mempalace` | command | command | command + config | command + config |
| `skill-discovery` | command | command | command | command |
| `verification-before-completion` (via `superpowers-workflows`) | command | command | config | command |
| `incident-orchestration` | none | none | none | none |
| `serena` | command | command | command + config | command + config |
| `impeccable` | command | command | command | command |
| `copywriting` | command | command | command | command |
| `copy-editing` (via `copywriting`) | command | command | command | command |
| `marketing-psychology` | command | command | command | command |
| `product-marketing` (via `copywriting`) | command | command | command | command |
| `humanizer` | command | command | command | command |
| `design-system` | command | command | command | command |
| `xcodebuildmcp` | command | command | config | config |
| `cloudflare-builds` | command | command | config | config |
| `caveman` | command | command | command | command |
| `superpowers-workflows` | command | command | config | command |
| `rtk` | command | command | command | command |
| `sequential-thinking` | command | command | config | config |
| `exa-search` | command | command | config | config |
| `context7` | command | command | config | config |
| `playwright` | command | command | command + config | command + config |
| `trailofbits-security` | command | command | command | command |
| `semgrep` | command | command | command | command |

`tools missing` checks that a tool is present, not that it works: a configured server that fails to start
still counts as present. `tools check --harness <h>` starts each recommended MCP server configured for that
harness, sends `initialize` and `tools/list` (and, for Playwright, one `browser_navigate` to `about:blank`), and
exits 1 naming each server that failed and its error. A server the repository's config defines or changes (one
key is enough) is started only with `--trust-project`, with a minimal environment. The repository's config is a
file inside the project (by its path or its real path), or one the harness finds walking up from the project, so a
file above the project counts too. When unsure, a file is the repository's. The sources, per harness:
- Claude Code: `~/.claude.json` (user and local scope) is the user's. `.mcp.json` is the repository's (`~/.mcp.json`
  too). A plugin's servers are the user's only when the user's own settings enable it and its files sit outside the
  project or in the user's Claude directory; one that the project's `.claude/settings.json` or
  `.claude/settings.local.json` enables is the repository's. A `CLAUDE_CONFIG_DIR` inside the project (other than
  `~/.claude`) is the repository's: a custom `CLAUDE_CONFIG_DIR` under the home directory with the project at home is
  reported untrusted.
- Codex: `codex mcp list` runs in the project and in an empty temporary directory. A server the second listing lacks
  or defines differently is the repository's (a `.codex/config.toml` of the project or of a directory above it, up to
  the repository root), and so is one such a file names in a table header. If the second listing fails, every
  server is.
- OpenCode: `config.json`, `opencode.json` and `opencode.jsonc` in `opencode/` of the config home
  (`XDG_CONFIG_HOME`, else `~/.config`), `OPENCODE_CONFIG`, `opencode.json(c)` in every directory from the filesystem
  root down to the project, the `.opencode` directories on that walk, `~/.opencode`, `OPENCODE_CONFIG_DIR`, then
  `OPENCODE_CONFIG_CONTENT`. The project files and directories are left out only when both
  `OPENCODE_DISABLE_PROJECT_CONFIG` and `OPENCODE_CONFIG_PROJECT_DISABLE` (which falls back to the first) are set,
  since OpenCode 1.x reads one and 2.x the other.
- Kilo: the legacy `.kilocode/mcp.json` and `.kilo/mcp.json` of the project, `config.json`, `kilo.json(c)` and
  `opencode.json(c)` in `kilo/` of the config home, `KILO_CONFIG`, `kilo.json(c)` then `opencode.json(c)` in every
  directory from the repository root (the filesystem root outside one) down to the project, the `.kilocode` and
  `.kilo` directories from the project up to that root, `~/.kilocode`, `~/.kilo`, `KILO_CONFIG_DIR`, then
  `KILO_CONFIG_CONTENT`. `KILO_DISABLE_PROJECT_CONFIG` leaves out the project files and directories, not the legacy
  `mcp.json`. Kilo reads none of OpenCode's variables.

The variables come from the user's environment, but a file or directory one of them names inside the project is
still the repository's. The user's own files at their fixed place in the home directory (`~/.claude`,
`~/.claude.json`, `~/.codex/config.toml`, `~/.config/<harness>`, `~/.kilo`, `~/.kilocode`, `~/.opencode`) stay the
user's when the project is the home directory, or the home directory is a repository above it, unless one is a link
into the project. A path is the user's only when both the path as written and its real path lie in such a place: a
project file or directory that links into one (`kilo.json` to `~/.config/kilo/other.json`, a plugin's install path in
the project linked into `~/.claude/plugins/cache`) stays the repository's. A config path that is not a regular file (a FIFO, a device) is never read: it is an error of the
check.

`install --yes` runs each step in order, stops at the first failure and runs the tool's check. On
OpenCode and Kilo, where a server is a config entry, the block is merged into the config file (under
`XDG_CONFIG_HOME` when set) and the previous file is kept beside it, whether or not a prerequisite
command succeeded; a file with comments is never rewritten, and the block is printed for you to add.
The OpenCode blocks use the 1.x shape (`mcp.<name>` with `enabled: true`, plugins under `plugin`), which
OpenCode 1.x, OpenCode 2.x and Kilo all read; `opencode mcp add` is not used, since it is 2.x-only
and interactive on 1.x. Reload the session afterwards.


`llm-orchestrator init` reports which of these are missing and prints the matching command. The
routes below are the ones it prints — each was checked against the published source, because three
of them are not what the obvious guess would be: `rtk` on crates.io is an unrelated "Rust Type Kit",
and `mempalace-mcp` and `superpowers` are binaries their plugin ships rather than npm packages you
can `npx`.

| Capability | Tool | Install |
|---|---|---|
| `orchestration.bootstrap`, `skill.check`, `verification.checks` | using-superpowers | `/plugin marketplace add anthropics/claude-plugins-official` then `/plugin install superpowers@claude-plugins-official`; Codex: `codex plugin marketplace add anthropics/claude-plugins-official@03ee161f621d745fa84a4b88e935cebdbf446fd3` then `codex plugin add superpowers@claude-plugins-official` (the `openai-curated-remote` route needs a ChatGPT login) |
| `memory.recall`, `memory.checkpoint` | mempalace | `/plugin marketplace add MemPalace/mempalace#4df7b830ff1398332d4118884520a24f1aab9cc1` (Claude Code 2.1.324 or later) then `/plugin install mempalace@mempalace` |
| `reasoning.checkpoints` (an important decision; recommended, never blocking) | sequential-thinking | `claude mcp add --scope user sequential-thinking -- npx -y @modelcontextprotocol/server-sequential-thinking@1.0.0` (2.x needs Node.js 24; this package runs on Node.js 22) |
| `communication.concise` | caveman | `/plugin marketplace add JuliusBrussee/caveman#35c0b3066f039a5e49f07faec2585270da15e37f` (Claude Code 2.1.324 or later) then `/plugin install caveman@caveman` |
| `shell.rtk` | rtk | macOS: `brew install rtk` (Homebrew core; **not** `cargo install rtk`); Linux: the upstream install script, `curl -fsSL https://raw.githubusercontent.com/rtk-ai/rtk/53db0fe8254ac6589b4c7f8ff8e4d00b880a3a56/install.sh \| RTK_VERSION=v1.4.0 sh` (it installs into `~/.local/bin`) |
| `docs.current` | context7 | the Context7 HTTP MCP server `https://mcp.context7.com/mcp`, nothing downloaded (`llm-orchestrator tools install context7 --harness <h>` adds it) |
| `research.retrieve` | exa | the Exa HTTP MCP server `https://mcp.exa.ai/mcp`, no key and no sign-in (`llm-orchestrator tools install exa-search --harness <h>` adds it; on Codex `codex mcp add` may start a browser sign-in, so that step is limited to 20 s and counts once `[mcp_servers.exa]` is in `config.toml` — run `codex mcp login exa` if the server asks) |
| `tool.discovery` | harness-native tool search | built in, nothing to install |
| `content.copywriting` (text written for people; recommended, never blocking) | copywriting + copy-editing; marketing-psychology for persuasive text at G0/G2 (angle) and G5 (honesty check) | `npx -y skills@1.11.0 add coreyhaines31/marketingskills#90606af73c0848bc7d86e011a2e305c83961e0b3 --skill copywriting copy-editing marketing-psychology product-marketing` (MIT; those four skills, for the harnesses it detects — the whole pack is offered as a Claude Code and Codex plugin marketplace). Complement for README and release-note prose: `npx -y skills@1.11.0 add blader/humanizer#a7d8ee075f06e624024beac0d4485b179a5e16ab` (MIT) |
| `code.semantic_edit` (any task on code) | serena | `uv tool install -p 3.13 serena-agent==2.1.0 && serena init`, then `serena setup claude-code` or `serena setup codex`; any other harness: register `serena start-mcp-server` as an MCP server (client list in its docs) (GPL-3.0-or-later; docs at https://oraios.github.io/serena) |
| `ui.design_system` (frontend/UI tasks) | impeccable | `npx -y impeccable@4.13.16 install` from the project root (detects Claude Code, Codex, Cursor, Gemini CLI, OpenCode, Copilot, … and installs into each; `npx impeccable update` moves to the newest release), or on Claude Code `/plugin marketplace add pbakaus/impeccable#6df22262fda8ad18dafced5b4f5ab5c77c5250e3` (Claude Code 2.1.324 or later) then `/plugin install impeccable@impeccable` (skill id `impeccable:impeccable`). On Kilo, which its installer does not list, the skills CLI installs it: `npx -y skills@1.11.0 add pbakaus/impeccable#6df22262fda8ad18dafced5b4f5ab5c77c5250e3 -a kilo -g -y`. Start a new project with `/impeccable init` |

The `/plugin ...` lines are Claude Code commands, typed in a session. The `claude mcp add ...` lines
are shell commands; on Codex, OpenCode or Kilo, register the same MCP server through that harness's
own config instead — the server package and arguments are identical.

Every one of these is optional in the sense that the core still runs without it — but it then runs
in **declared degraded mode**, and every plan and report says so. That is the design, not a
workaround. The exception is `reasoning.checkpoints`: a plain note does the same, so a missing one is no gap.

`init` reports a missing `impeccable` on a project whose discovery finds a UI framework (the `frontend` domain: Vue, Nuxt, React, Next, Svelte, Angular, Solid, Preact, Astro, Lit). `doctor` reports it, with the install hint, when the task it is asked about triggers it — `doctor --project . --harness claude --task feature --domain FRONTEND`, or a UI signal such as `--signals web-ui`.

The seven rows of the core table above are `registries/core-profile.json` orders 1–7, in that order. The same seven, in the same order, appear in `SKILL.md`, `policies/capabilities.md` and the `task` command checklist, and `lib/first-run.mjs` checks exactly these for presence — `tests/coherence.test.mjs` fails if any of those six lists drifts.

### Registries

- `registries/capabilities.json` — the full capability vocabulary.
- `registries/core-profile.json` — the always-on mandatory/required core.
- `registries/task-mappings.json` — per-task-type (feature, bug, incident, refactor, investigation, review, deployment, config, research, ops...) mandatory/optional/available obligations.
- `registries/preferred-tools.json` — concrete tool bindings (MCP, skill, CLI, workflow, native fallback, agent role) per capability, with install hints.
- `registries/agent-roles.json` — the specialist agent roster, their capabilities/skills/MCPs, and the RO/RW/ORCHESTRATOR permission profiles.
- `registries/learning.json` — the frontier cap and exploration share, when the advisor is consulted, and the shape and lifecycle of strategy cards.

Project-specific bindings live in the consuming project's `AGENTS.md`, under `## Orchestration bindings (project)`; they can only **add or tighten** obligations, never loosen a core mandatory one.

## Install for your IDE

Dry runs by default — inspect conflicts, then repeat with `--apply`. Existing user-owned files are never silently overwritten.

```sh
npx llm-orchestrator install --project /path/to/app --harness codex
npx llm-orchestrator install --project /path/to/app --harness claude-code
npx llm-orchestrator install --project /path/to/app --harness opencode
npx llm-orchestrator install --project /path/to/app --harness kilo
```

`npx llm-orchestrator` (or the bare `llm-orchestrator` after `npm install -g llm-orchestrator`) is
the entry point. From a clone the same commands are `node bin/llm-orchestrator.mjs ...`; every
example below spells the clone form, and the npm form is identical minus the `node bin/…` prefix.
`node bin/install.mjs ...` (same options) still works underneath it.

`--skills-root` is optional: it defaults per harness (`codex` → `~/.agents/skills`, `claude` → `~/.claude/skills`, `opencode` → `~/.config/opencode/skills`, `kilo` → `~/.kilo/skills`), so the four commands above are already complete — pass `--skills-root <dir>` only to override that default. `claude`, `claude-code`, and `claude code` resolve to the same harness.

`--package-root <dir>` (where the package's own files are read from) and `--state-root <dir>` (where the installation manifest is kept; defaults to `$XDG_STATE_HOME/portable-orchestrator` or `~/.local/state/portable-orchestrator`) exist on `install`, `uninstall` and `init` for testing and for non-standard layouts — you normally leave both alone.

An install never overwrites a package file you edited: it reports a conflict. `install --repair` puts the package's version back and keeps your copy beside it as `<file>.bak` (`.bak.1`, ... when that name is taken), naming each one. An install or upgrade that was killed halfway is finished or rolled back by the next `install` or `uninstall`.

Multiple harnesses may share one explicitly enabled skill root using a comma-separated `--harness` value; when you don't pass `--skills-root` in that case it defaults to the shared `~/.agents/skills`, and *you* must ensure every selected harness is actually pointed at that root (see "Several harnesses at once" below). A project install also renders one agent file per role in `registries/agent-roles.json` under the per-harness agent directory (`.claude/agents/`, `.opencode/agent/`, `.kilo/agent/`): the flow gate has a subagent make every change, so the roles must exist. By default it leaves out three sets: `explore` on OpenCode and Kilo (it would replace those harnesses' built-in `explore` subagent; there the `general` role is written as `generalist`, a name no built-in has), every role agent for Codex (it has no native agent files), and every role agent for Claude Code when the llm-orchestrator plugin is enabled (the plugin ships them). `--with-agents` writes every one, those included (for Codex the generic copy under `.agents/agents/`); `--no-agents` writes none. A global install writes one agent file, on OpenCode and Kilo only: generalist.md. It is not written when the agent folder or the file is itself a symbolic link. Add `--link-claude` to have the installer create the `~/.claude/skills/orchestrate-core -> <skills-root>/orchestrate-core` symlink itself when Claude is one of several harnesses sharing a non-default root (idempotent; it never replaces a real directory). Restart/reload a session whose skill catalog is cached.

Each rendered agent carries native frontmatter for its harness: Claude Code gets `disallowedTools: Write, Edit, NotebookEdit` on an edit-denied role (read-only roles and the orchestrator); OpenCode and Kilo get `mode: subagent` (`primary` for the orchestrator) and `permission: edit: deny` on the same roles. Edit denial does not sandbox shell writes: it removes the edit tools only, and read-only roles keep Bash for inspection; the rendered Permissions section tells them never to write through the shell, and a hard boundary needs the harness's own shell permissions. On OpenCode and Kilo the `general` role is rendered as `generalist.md` (`name: generalist`, the same charter and permissions): those harnesses ship a built-in `general` subagent, which carries no role and which the flow gate refuses in a typed run, so the package's role takes a name no built-in has and a default install writes it. `dispatch --role general` (or `--role generalist`) prints `generalist` there, the gate's refusals name it, and the gate treats a `generalist` start as the `general` role. `explore.md` shares its name with the built-in `explore` subagent and would replace its prompt project-wide, so a default install does not write it; `--with-agents` does, and the replacement stays read-only. An upgrade removes a `general.md` an earlier install wrote when it is unchanged; a changed one, or the user's own, is kept and named in the install report (it replaces the built-in `general`). Uninstall removes `generalist.md`.

**Install once, for every project — `--global`.** A project install steers one project. `--global`
takes no `--project`: it writes to the harness's own user-scope configuration, so orchestrate-core
engages in every project you open with that harness, with nothing to add per project.

```sh
npx llm-orchestrator install --global --harness codex            # dry run: prints the plan
npx llm-orchestrator install --global --harness codex --apply
npx llm-orchestrator uninstall --global --harness codex --apply   # that harness only
npx llm-orchestrator uninstall --global --apply                   # everything a global install wrote
```

| Harness | What `--global` writes (relative to your home directory) |
| --- | --- |
| Codex | a managed span in `.codex/AGENTS.md`; marked flow-hook groups merged into `.codex/hooks.json` (trust them once in `/hooks`); the Codex prompts in `.codex/prompts/*.md` (Codex marks custom prompts deprecated in favour of skills; `$orchestrate-core`, the skill mentioned by name, starts the flow too). `CODEX_HOME` replaces `.codex` when set (an absolute path inside the home directory) |
| Claude Code | a managed span in `.claude/CLAUDE.md`; marked flow-hook groups merged into `.claude/settings.json` — skipped, and listed under `skipped`, when the llm-orchestrator plugin is enabled, because the plugin already ships those hooks and both would fire. `CLAUDE_CONFIG_DIR` replaces `.claude` when set (an absolute path; Claude Code reads its instructions and settings there). The runtime skill and the `--link-claude` link still go to `~/.claude/skills`; with `CLAUDE_CONFIG_DIR` set, install the Claude Code plugin or pass `--skills-root` |
| OpenCode | a managed span in `.config/opencode/AGENTS.md`; the flow plugin at `.config/opencode/plugins/orchestrate-flow.js`. `XDG_CONFIG_HOME` replaces `.config` when set, for Kilo too |
| Kilo | a managed span in `.config/kilo/AGENTS.md` (created when absent); the flow plugin at `.config/kilo/plugin/orchestrate-flow.js`, the global plugin directory Kilo auto-loads (kilo.ai/docs/automate/extending/plugins, checked 2026-12-02) |

The runtime is copied to the skills root as usual, since the hooks call it. Everything written is
delimited and recorded in one manifest per home directory, which also records the skills root: a
second run changes nothing, a later run with more harnesses extends the same install (and keeps
that skills root unless you pass `--skills-root`), and `uninstall --global` removes exactly those
spans, hook groups and files — for the harnesses named, or all of them when `--harness` is omitted
— leaving the rest of each file byte for byte. The runtime copy under the skills root goes with the last install that uses it,
as on a project uninstall; while it stays, `retained_shared_runtime` lists it and `retained_runtime_reason` says why. A file this package did not write is never replaced — an existing
`orchestrate-flow.js` of your own, or a hooks file that is not plain JSON, is reported under
`conflicts`, and `conflict_reasons` says why for each path. A harness in conflict is skipped whole
and listed under `skipped`; the harnesses without one are applied (`applied_harnesses`), and the
exit status is non-zero only when nothing could be applied. Move the file away and run the command
again to add the skipped harness. `--no-flow-hooks` installs the instruction spans alone, but it
applies to the whole install, not to one harness. A linked instruction or settings file of your own (CLAUDE.md, AGENTS.md, settings.json, hooks.json) takes the installer's marked block through the link, and is never deleted through one.
The package's own files are created and upgraded through a linked folder that resolves inside the install root.
A package file that is itself a link is never written or removed, and nothing is deleted through any link: uninstall lists it under preserved, an install under skipped.
A link that leaves the install root is a conflict. A global
install only writes inside the home directory, so a `CLAUDE_CONFIG_DIR`, `CODEX_HOME` or `XDG_CONFIG_HOME` outside it
skips that harness. `--home <dir>` says where user scope is (default: your home directory) and rebases the
default skills, state and Codex prompts roots under it — for tests and non-standard layouts; with
it, `CLAUDE_CONFIG_DIR`, `CODEX_HOME` and `XDG_CONFIG_HOME` are ignored.

A project opts out of a global install — and of the Claude Code plugin — with any one of: a
`.orchestrator-off` file in its root, a line `orchestrate-core: off` in its `AGENTS.md` or
`CLAUDE.md`, or `LLM_ORCHESTRATOR_OFF=1` in the environment (see "Flow adherence"). Only the user opts out, by hand: a
tool call that writes the file or the line is refused, from a subagent and in a light run too. An opt-out is said once
per session: that the gate is off, or that it stays on.

**A session decides once** (`lib/opt-out.mjs`), at its first event in a project: a file or line opt-out present then is
honoured; one that appears later is not honoured in that session, by any hand and any route (a `git checkout`, a
script, an editor, the user's own hand). An opt-out made during a session counts from the next session; to stop now,
start a new session.
The unit is the chain, the folders from the event's start folder up to the project root of that moment. The rule: at every event after which the gate is on, every folder of the present chain is marked, and an opt-out counts only while no folder of the present chain is marked; so a root that moves (`git init` in a subfolder, a `.git` that appears above) changes nothing. A subagent's call that the gate has nothing to judge in (`idleSubagent`, `lib/flow-gate.mjs`) marks nothing until an open run counts it (a `run start|close` line aside), and a session's end marks nothing.
Decided case: an opt-out older than the session, in a folder below a root the session already works in (`packages/a`), is refused too; one sentence serves both cases (the session already works in this project with the gate on; the opt-out counts for a session started after it).
The state is a set of empty files in the state root, created once and never rewritten:
`opt-out/<session>/<hash of a folder's real path>` says that the session saw the folder without an opt-out, and every
folder of the chain gets one at every event that finds it so, in a folder that is not a project yet too. The session is told once that the gate
stays on, with the file; removing the file removes the message. At the session's end the ledger work runs with the same
verdict, then the session's markers go; a folder not used for 30 days goes at another session's start (a user prompt renews a live session's folder once a day). A session start after a
compaction or a resume is the same session. The CLI gives the same answer as the hook (`run`, `todo`, `impact`, `e2e`,
`doctor`) by the session its environment names. `LLM_ORCHESTRATOR_OFF=1` is the user's shell and is always honoured.
Stated gaps: a new project that a call creates with an opt-out inside is honoured, since no folder of its chain was seen;
an event with no session id keeps no marker, so the opt-out is honoured; a state root that cannot be
written keeps none either; a command line with no session in its environment (OpenCode, Kilo, the user's own terminal)
follows the file, while the hook still holds; a session id resumed after its end, or after `/clear`, decides anew.

### Step by step

Same five steps for every harness; only the skills root and the reload differ.

1. **Get the package** (Node 22+) — either straight from npm:
   ```sh
   npx llm-orchestrator --help        # or: npm install -g llm-orchestrator
   ```
   or from a clone, when you want to read or pin the source:
   ```sh
   git clone https://github.com/tbogdan/llm-orchestrator.git
   cd llm-orchestrator && npm test
   ```
2. **Dry run** against your application — nothing is written, conflicts are listed:
   ```sh
   node bin/llm-orchestrator.mjs install --project /path/to/app --harness <harness>
   ```
3. **Apply** the same command with `--apply`. Re-running is idempotent; a file you edited by hand is reported as a conflict, never overwritten.
4. **Add project bindings** to `/path/to/app/AGENTS.md` (template below, or run `init --apply` to append it automatically when the section is missing). `install` reports `bindings.present` and, when false, the exact `init --apply` command. The core reads this section on every task; without it the core still runs with its generic matrix.
5. **Verify and reload**: `node bin/llm-orchestrator.mjs doctor --project /path/to/app --harness <harness>` must list every mandatory core tool as `present` (or as a declared gap with an install hint). Then reload the harness session so the skill catalog is refreshed.

`node bin/llm-orchestrator.mjs init --project /path/to/app` runs steps 2, 4 (report only) and 5 together, before you commit to a harness — it proposes `--harness` from what it detects, shows the same dry-run plan, and lists exactly which of the 7 mandatory tools are missing with an install command for each.

| Harness | `--harness` | `--skills-root` | Where things land | Reload |
| --- | --- | --- | --- | --- |
| Codex | `codex` | `~/.agents/skills` (default) | `AGENTS.md` span, `.agents/skills/orchestrate/SKILL.md`, `~/.codex/prompts/*.md`; no role agents by default (`--with-agents` writes the generic copy under `.agents/agents/`) | new Codex session |
| Claude / Claude Code | `claude` | `~/.claude/skills` (or symlink it to `~/.agents/skills/orchestrate-core`) | `.claude/commands/*.md`, `CLAUDE.md` gets `@AGENTS.md`, one agent file per role under `.claude/agents/` (none by default when the plugin is enabled; `--with-agents` writes them all, `--no-agents` none) | `/reload` or new session |
| OpenCode | `opencode` | `~/.config/opencode/skills` | `.opencode/commands/*.md`, one agent file per role under `.opencode/agent/` (the `general` role as `generalist.md`), except `explore` by default (`--with-agents` writes them all, `--no-agents` none) | restart `opencode` |
| Kilo | `kilo` | `~/.kilo/skills` | `.kilo/commands/*.md`, one agent file per role under `.kilo/agent/` (the `general` role as `generalist.md`), except `explore` by default (`--with-agents` writes them all, `--no-agents` none) | restart Kilo / `kilo debug skill --pure` to confirm discovery |

Several harnesses at once: `--harness codex,claude,opencode,kilo --skills-root ~/.agents/skills`, then make sure each IDE is pointed at that root (Claude Code accepts a personal skill-folder symlink; OpenCode and Kilo need the root enabled in their config).

#### Project bindings template (paste into AGENTS.md)

```markdown
## Orchestration bindings (project)

Generic rules live in `orchestrate-core`; this section only adds or tightens.

**Mandatory on every task (project):**

| What | When |
|---|---|
| `<your compat / schema / lint check command>` | any API or schema change |

**MCP servers confirmed live:** `context7`, `mempalace`, `<your MCPs>`. If a call fails, say the server is unreachable — never silently fall back.

**Per task type (Mandatory | Optional (trigger) | Available):**

| Task type | Mandatory | Optional | Available |
|---|---|---|---|
| FEATURE | failing test first | `context7` (any library API) | … |
| BUG_FIX | reproduce before fixing | `playwright` (UI-visible) | … |

**Risk floors (override upward only):** `<area>` → implementation `<tier>`, independent review `<tier>`.

**Agent defaults:** `<role>` → `<tier>` (W T0–T1 / S T2 / S T3 / X T3 …).
```

### Per-harness notes

- **Codex** reads `AGENTS.md` plus `.agents/skills/*/SKILL.md`; custom prompts install to `$CODEX_HOME/prompts/*.md` — `~/.codex/prompts` unless `CODEX_HOME` is an absolute path inside the home directory — or `--codex-prompts-root <dir>`, for `install --project` and `install --global` alike (Codex marks custom prompts deprecated in favour of skills, so `$orchestrate-core`, the skill named in a prompt, starts the flow as well); subagents dispatch via `spawn_agent`, plans via `update_plan`.
- **Claude Code** installs `.claude/commands/*.md`, `.claude/agents/*.md` (not when the llm-orchestrator plugin is enabled, which ships them, unless `--with-agents`; never with `--no-agents`), `.claude/skills/*/SKILL.md`, and adds `@AGENTS.md` to `CLAUDE.md`; subagents dispatch via the Agent tool.
- **OpenCode** installs `.opencode/command(s)/*.md`, `.opencode/agent/*.md` (the `general` role as `generalist.md`; all but `explore` unless `--with-agents`; none with `--no-agents`), skills under `~/.config/opencode/skills`; subagents dispatch via the task tool. Sequential Thinking's permission key is `sequentialthinking_sequentialthinking`.
- **Kilo** installs `.kilo/command(s)/*.md`, `.kilo/agent/*.md` (the `general` role as `generalist.md`; all but `explore` unless `--with-agents`; none with `--no-agents`), skills under `~/.kilo/skills`/`.kilo/skills`; Agent Manager worktrees live under `.kilo/worktrees/`. Same Sequential Thinking permission key as OpenCode.

### Flow adherence

Agents tend to skip a mandatory skill out of habit — they see a quick lookup, reach for `grep` or
`ssh`, and never classify or plan. The installer adds small hooks that steer instead of relying on
more instructions:

- When the main agent starts working on a prompt with no orchestrate-core run open, the model gets
  one sentence (`additionalContext`, invisible in your conversation) pointing it back at the flow:
  classify, then `llm-orchestrator run start --type <TYPE>`, or declare the task trivial with
  `llm-orchestrator run start --trivial "<reason>"`. Once per prompt, never for subagents, never for
  reading the orchestration instructions.
- The first prompt of a session gets one more sentence, once per session: orchestrate-core is
  mandatory here, load the skill (Claude Code: the Skill tool, `orchestrate-core` or the plugin's
  `llm-orchestrator:orchestrate-core`; elsewhere the installed skill or the bridge), classify, open a
  run — the light run that skips all of that for a single-part task that is not a new feature, and how a project opts out. It arrives on `SessionStart` or `UserPromptSubmit`, whichever
  fires first, and never again once the skill was loaded in the session. Until then the work
  reminder above also says to load the skill first.
- **One tool call is refused: an unrouted subagent start.** A subagent (`Agent`/`Task` on Claude
  Code, `spawn_agent` on Codex, `task` on OpenCode and Kilo) starts only inside a typed run and after
  a `llm-orchestrator dispatch` (or `budget spend`) paid for it; one dispatch pays for one subagent.
  Otherwise the `PreToolUse` hook answers `permissionDecision: "deny"` with the command to run, and
  the OpenCode/Kilo plugin throws the same sentence. A subagent's own helpers are not checked.
  A Bash call the gate refuses runs none of its commands, so a `dispatch` chained with other commands on it pays for
  nothing: the refusal of that call says so, the next refused start names it as the cause, and the text output of a
  `dispatch` that is not a dry run ends with a `credit:` line saying to run each `dispatch` as the only command in its
  Bash call (`--dry-run` and `--json` print no such line). The next refused start names only the run's last dispatch:
  either one dropped on a refused line (it never ran and was not counted) or one the CLI refused (it ran and paid for
  nothing), never both. A `dispatch` the CLI accepts, credited or not, takes the CLI refusal away; any `dispatch` that
  runs, accepted or refused by the CLI, takes the drop away; a dry run or a usage-only call touches neither.
  When several starts in a row find no dispatch of any kind left (a parallel fan-out), only the first gets the full
  refusal. Each further one before the next counted dispatch gets a short one: how many starts were refused
  since the last counted dispatch, and that each start needs its own `dispatch`. A counted dispatch brings back the full text,
  and so, once, does a dispatch tried since the last refusal that was refused for a new reason or paid for nothing (the full text says why); a start refused
  while another role's credit is left (an `explore` dispatch) always gets the full text.
  A start that owes more than one step (the request file, approved work, the dispatch's model or brief, the fix-loop
  breaker, a review streak, the look before an advisor consult, the
  decision phase, the advisor consult, the failing test, a fix round's debugging load, a strategy card) is refused with
  the first step's own text, then one "Also owed before this start:" list: a short line with its command for each
  further step, in the order the gate checks them. A step that an earlier one may settle is left out of the list: the
  decision phase after a breaker or a review streak (their plan dispatch is that phase), the advisor consult after a
  review streak, and the debugging load after a breaker that asks for it. Each step still refuses on its own once it is
  the first one left.
  `LLM_ORCHESTRATOR_NO_ENFORCE=1` turns the refusal back into a once-per-run reminder; `doctor`
  counts `denied_dispatches`.
- **Other refusals, each where a reminder alone was ignored in real sessions.** A typed `run start` is
  refused until the `orchestrate-core` skill was loaded in the session (the command line alone
  leaves out routing, roles and tools). `--inline` is refused on a plan of more than one shard, and
  on `FEATURE` always. On a
  trivial run that has outgrown one line, the next edit is refused until the run is reopened as
  typed. With no run open, a shell line runs only when the no-run hold's fixed grammar takes all of it (see "The no-run
  hold grammar" below), the first work call of a prompt included: a line outside the grammar is refused at once, and
  that refusal is the prompt's reminder. A file tool that changes a project file with no run open is refused after the
  first reminder of the prompt, as before; a file tool that writes only outside the project (the harness's memory
  folder, a scratch or temp directory) needs no run: no reminder, no refusal. `npm test`, `flutter test`, `git fetch`,
  deploy scripts, interpreters and every other program off the list stay refused with no run open, by design.
  In every rule, not this hold alone, `git -c` is a read only with a `color.*`, `core.quotepath` or `log.*` setting, and
  the option that takes a setting from the environment (config-env) never is: other settings can name a program git runs
  (`core.fsmonitor`, `core.pager`, an alias). For the same reason a command with a `GIT_*` variable set in front of it, or
  through `env`, is no read, `GIT_PAGER=cat` and `GIT_OPTIONAL_LOCKS=0` aside. (With no run open the grammar takes none of
  these: no `-c`, no config-env option, no variable in front of git.) In a typed run on Claude Code, an
  `Agent` call with a generic type (`general-purpose`, or none) is refused in favour of a named
  role; on OpenCode and Kilo so is the built-in `general` (the package's `general` role is the agent `generalist`
  there, which starts like any role). At turn end, a typed run that ends on a plain-text question is sent back once to ask it
  through the question tool (the classifier matches English tokens only, so a word of another language spelled like one, Romanian
  "Decide ..." say, can cost one extra such nudge); a closing offer to fix defects found in its own work ("want me to fix these?") is `defers`, not a
  question, and is sent back to fix them (see the turn-end bullet below). A mandatory tool reminded and still unused three work calls later
  holds back changes (reads stay allowed; on Claude Code so does a file-tool write that lands only in
  `~/.claude/projects/<project>/memory/`, with no `.`, `..` or symlink on the way) until it is used — by the main thread or a subagent — or
  skipped: by the user's decision, or as unavailable in this session
  (`tools skip <tool> --reason "unavailable: <what failed>"`). A run of several shards whose main
  thread keeps editing four work calls after the dispatch reminder has its edits refused until it
  dispatches or reopens as one stateful shard. `run close` is sent back once when the run did real
  work without its verification pass or memory checkpoint; the next close goes
  through and records `closed_without`.
  `LLM_ORCHESTRATOR_NO_ENFORCE=1` turns every refusal back
  into a reminder. Every other tool call passes; the handler fails open on any error but one in reading the payload
  (see the reading deadline below) and is wrapped so a missing runtime is a silent no-op.
- **Enforced code runs: delegation and review.** In a typed (not light, not trivial) `FEATURE`,
  `BUG_FIX` or `REFACTOR` run:
  - A project file is one under the project root or in any other git work tree (not the home
    directory's); never `~/.claude`, `~/.codex`, temp directories or `/dev`.
  - On Claude Code and Codex the main thread changes no project file: edit tools, MCP file writes,
    shell writes, and interpreter code on the line or in a heredoc that calls `open(…, 'w'|'a'|'x')`,
    `write_text`, `write_bytes`, `writeFile`, `appendFile` or `createWriteStream` are refused, whatever
    path it names. So is interpreter code on the line that removes, renames or copies a project file, or
    one whose path it computes (`os.remove`, `os.rename`, `shutil.copy`, `fs.unlinkSync`, `fs.renameSync`;
    Ruby's `File.delete`, `File.unlink`, `File.rename`, `FileUtils.rm` / `mv` / `cp`, with or without parentheses;
    Deno's `Deno.remove`, `Deno.rename`, `Deno.copyFile`; Bun's `Bun.file(…).delete()` and `Bun.write`; Perl's `unlink` and `rename`),
    as a shell `rm`, `mv`, `unlink`, `truncate`, `ln`, `git rm`, `git mv` or `find … -delete` is; the refusal names the `dispatch` that hands the change to a subagent.
    A command another command runs is read for what it writes: a `find` whose `-exec`, `-execdir`, `-ok` or `-okdir` runs
    a writer (`rm`, `mv`, `tee`, `truncate`, `sed -i`, `perl -i`, a child shell whose script does more than read) on a
    start path that may reach the project changes files it does not name, as `find … -delete` does: a start inside the
    project or the ledger, above it (`/`, `~`), reached through a link, or a word the line does not spell out (a variable,
    a substitution, a pattern whose fixed part is above the project). A `find` whose every start stays outside
    (`find /tmp/scratch -delete`, `find /tmp/x -exec rm {} +`) changes nothing in it. So does `xargs` (with or
    without `-I`) running such a writer on words fed by a program; `-fprint` and its kin write the file they name. They
    are refused on the main thread like `rm`, are a source change in an OPS run, and owe a check in a light run. A `find`
    or `xargs` that runs a reader (`cat`, `grep`, `wc`, `sh -c 'cat "$1"'`) stays a read. `{}` is one word wherever it
    stands, as the shell reads it, so `find src -exec cat {} +` (or `{} \;`) is no check either: the `+` or `;` after it is
    never a command of its own. A `$( … )`, a backtick pair, `<( … )` and `>( … )` stay part of their command's word
    too, and what they run is read as commands of their own: `rm $(pwd)/src/a.mjs` is one `rm`, not a `rm` and a
    `/src/a.mjs` that counted as a check. A file a substitution names (`rm $(git ls-files)`, `> "$(pwd)/x"`), and a
    command word one computes (`$(which rm) x`), may be any file: an unplaced change, never a check.
    A literal shell command the code hands to a process call (`os.system('rm a')`, `subprocess.run('mv a b', shell=True)`,
    `subprocess.run(['rm', path])`, `execSync`, `spawnSync('rm', ['a'])`, `system(…)`, a backtick string or `%x(…)` in Ruby,
    Perl or PHP, `new Deno.Command(…)`, Bun's `` $`…` ``) is read as that shell command, so an `rm` or `mv` of a project file
    in it is refused as the shell one is; a word of a list the code computes counts as a path in the project.
    Code that starts a process which changes no project file (`os.system('npm test')`, `subprocess.run(['npm', 'test'])`,
    `execSync('npm test')`) stays a script run. Known limit: a command the code computes whole (a variable, a
    concatenation, an f-string, `subprocess.run(cmd)`) is not on the line and is not read, so it stays a script run too.
    Subagents may write; reads, tests, builds, git, the CLI, remote MCP servers and
    other writes outside the project pass.
    OpenCode and Kilo get the review rule only. Codex needs a version whose hook input names
    subagents (`agent_id`). A Codex child of a built-in type (`default`, `worker`, `explorer`) is the
    reviewer when the spawn call names a reviewer role or, naming none, was routed with
    `dispatch --phase review --role code-reviewer`.
  - `run close` is refused every time until a reviewer subagent (`code-reviewer`,
    `adversarial-skeptic` or a name containing `review`) started, or was resumed, after the last change and then
    executed a test runner or a script (reads and searches do not count); asking for one is not enough.
    A child shell's script is that check only when every option the shell is given is one known to run it: `-c`,
    `-s`, `-e`, `-u`, `-x`, `-v`, `-l` (alone or grouped, `-ec`, `-lc`, `+e`), `-o` / `+o` with `errexit`, `nounset`,
    `pipefail`, `xtrace`, `verbose`, `posix`, `errtrace`, `functrace`, `noclobber` or `allexport`, the long
    options `login`, `noprofile`, `norc` and `posix` (written with two dashes), and `--` or `-`. Any other option, before or after `-c` (`bash -n -c`,
    `bash -c -o noexec`, `bash -t -c`, any other long option), earns nothing; nor does a script, or a line, that turns
    noexec on anywhere (`set -n`, `set -o noexec`, also behind `builtin` or `command`, zsh's `setopt noexec` or
    `unsetopt exec`), nor a shell whose stdin has more than one source (several here-strings, a here-string and a
    heredoc or a pipe), nor any command with a here-string written before its command word (`<<<'npm test' bash`,
    `<<<y npm test`, `<<<x make test`), though what it writes or releases is still read — also when the here-string
    starts a child shell's `-c` script (`bash -c '<<<x git push'`, `bash -c -- '<<<x git push'`, `sh -c '<<<x cp a src/b.js'`): the gate reads that
    word both as a here-string on the shell's stdin and as the script, so a release or a write by a command in it counts,
    and it earns no check. The same holds for the test run that clears a change and the test suite a DEPLOY release waits for.
    After a close was refused because the reviewer ran nothing, a newly started reviewer is accepted even
    if it runs nothing too, and `review.executed` is recorded in `closed_without`; reviewers started
    together do not count for this, and a later change resets it. A script run counts as a change. A child shell
    given a script (`bash -c`, `sh -ce`, a here-string, a heredoc, `echo '…' | sh`; any POSIX shell, `fish` or `csh`)
    is a script run unless the script only changes directory, reads, sets the shell's own options (`set` or `shopt`
    with options only, `export NAME=literal` of a variable that does not change what runs, so not `PATH`, `BASH_ENV`,
    `ENV`, `NODE_OPTIONS`, `LD_*`, `DYLD_*` and the like) and runs tests (one at least), substitutes nothing
    and redirects only into `/dev/null` or a `.log` / `.out` file. A long option other than `norc` and `noprofile` (written with two dashes), or `BASH_ENV` / `ENV` on it, makes it
    one, since either may load other code. A script that only reads (`bash -c 'git status'`) is none either, when no
    startup file may run before it: `sh`, `bash`, `dash`, `ksh` or `mksh`, not a login or interactive shell, and no
    `BASH_ENV`, `ENV` or `ZDOTDIR` anywhere on the line (`bash -lc 'ls'` and `zsh -c 'ls'` are script runs). A shell
    that reads its script from any other pipe (`curl … | sh`, a group or a subshell such as `{ echo …; echo ls; } | sh`)
    runs a script that cannot be read: a script run and a change whose files are unknown. What the script writes is read as the line's own writes. A reviewer's own writing code does not when every
    path is a literal outside the project or comes from a temp-dir API, and nothing else in it can
    change a file: a reviewer's code that removes, renames or copies a file, or runs a process (`os.remove`, `os.rename`,
    `shutil`, `fs.unlinkSync`, `subprocess`, a path in a variable), is a change of its own, so its later check does not
    settle the review. One case is taken back: a line that is such a change only by a write the gate cannot place, when the
    files are the same before and after the call (see "Script runs and the review"). Any later change clears that. A `run start` over a run with unreviewed changes is
    judged the same way, and so is a script run (see "Script runs and the review").
    Remaining hole: the gate cannot tell that a reviewer finished, so a reviewer started after that refusal is accepted at once, even while it or an earlier one is still running.
  - `--trivial` and `--light` do not replace the run, and creating `.orchestrator-off`, or writing the
    `orchestrate-core: off` line, is refused from any thread, in any run and before one: only the user opts out.
  - Once such a run was opened, until the user's next prompt (a task or subagent notification is not
    one), a passed review or a waiver: trivial, light and other-type runs are refused, and on Claude
    Code and Codex so are project changes with no run open. Another code run may be opened.
  - Only the user waives either rule: `LLM_ORCHESTRATOR_NO_ENFORCE=1` in the hook's environment, or
    `tools skip review|delegation` run after the user answered a question in the same run. Asking is
    not enough: the gate reads what the tool returned (`PostToolUse` for `AskUserQuestion` on Claude
    Code and `request_user_input` on Codex, the flow plugin's after-tool hook for `question` on
    OpenCode and Kilo), and every question of that call needs an answer. A denied, dismissed,
    auto-resolved or still open question counts for nothing. Without that signal only the variable
    waives: no question tool to answer (headless runs, a Codex mode without `request_user_input`),
    another question tool (`ask_followup_question`, `request_user_input_async`), or hooks from an
    earlier version (run `install` again; `doctor` says so, and Codex asks to trust the new handler
    in `/hooks`). Stored skips do not count. When nobody can answer, the run stays open and the
    `Stop` hook says so once.
  - The gate reads command words and call names only. Writes by a script file, a formatter, a patch
    or `git` command, or through a shell variable are not refused; running an interpreter still
    counts as a change to review. A child shell's script (`-c`, a here-string on its stdin (`<<<`, or with digits that
    name descriptor 0: `0<<<`, `00<<<`; before the command word too, `<<<'…' bash`; every one of them when there are
    several), a heredoc on its stdin (`<<EOF`, `0<<EOF`), or what is piped into it by an `echo` with no escape but `\n` and nothing substituted, by a `printf`
    with one operand that has no `%`, no escape but `\n` and nothing substituted, or by a `cat <<EOF` with no file
    operand) is read like the line itself, to four nested shells; one it cannot read (deeper, longer than 20000
    characters, piped from any other command, a group or a subshell, or after the line lost track of its directory)
    counts as a change. A heredoc fed to any other program (`cat`, `tee`, `git commit -F -`) is data,
    whatever its delimiter (`<<\EOF`, `<<"E F"`, `<<EOF-1`). When the gate cannot tell the delimiter (a `$` or a backtick in it, an open quote, a `<<` in an
    open unquoted `[` such as `$[1<<2]`), no check or test on that line counts, and the lines after it are read as commands, so a call in them can be held.
    Known gaps for a call of this CLI: a variable set outside a quoted substitution or an inner script is not carried into it, quoted
    substitutions are read two levels deep, and a `todo add` counts as keyed when its key is exported only after it or in another substitution.
- **One thing is decided, at the end of a turn.** When a typed run is still open and the model's
  last message announces more work instead of doing it ("Next, I'll…", "I will now…"), the `Stop`
  hook answers `decision: "block"` with one sentence: continue, or ask the user explicitly, or
  verify and close the run. It never fires when the message ends with a question to you, when the
  model says it is waiting on background work or the harness reports background tasks, for a
  subagent, for a trivial run or with no run open. At most two continuations per prompt. Only the
  end of the message is classified and nothing of it is stored; the audit counts
  `forced_continues`. The allowance is restored by a tool call, so only a model that keeps talking
  without working is bounded; work that waits for your approval ("once you approve…") and quoted or
  code text never count. `LLM_ORCHESTRATOR_NO_CONTINUE=1` switches it off. Claude Code and Codex honour
  it; OpenCode and Kilo have no documented way to continue a turn, so there it is not sent.
  The model is asked to end its last message with one status line, for example `[[llm-orchestrator:turn-end continues]]`
  (`continues`, `defers` or `waits`): it tells the gate how the turn ended, in any language, and you can ignore it. The
  gate reads it before the wording, inside a Markdown link definition or an HTML comment too.
  The closing message is read as one of five turn-end signals: `asks` (a real question or an approval
  only you can give), `waits` (background work will report, or the stop is deliberate), `continues` (it
  announced its next action and stopped) and `defers` (it lists defects it found in its own work and offers
  to fix them, "want me to fix these?"). A defect found in the model's own work is part of the task, so
  `defers` is not a question for you: the hook sends the turn back to fix and verify, within the same
  two-per-prompt allowance, and only after the model changed a project file on the main thread in this prompt (a
  change the gate refused is not one; neither is a write outside the project) or started an implementing subagent
  (not a reviewer, an explorer or another read-only role): a read-only review of someone else's code is never
  sent to edit it. `defers` is an allow-list: the closing sentence must be a bare offer (a lead such as "want me
  to", "should I", a fix verb, the findings as the object, at most a time word like "now").
  An offer that adds a second action, a method ("by"), a target (a place or a system), an alternative
  ("instead of"), that names an outward or irreversible action (push, publish, deploy, delete, send, remove,
  drop, upload, post, a pull request, a purchase, a payment, an order, a migration or anything on production),
  that holds a choice or an approval in its own sentence ("fix them, or wait for your approval?") or sits beside
  a real question stays `asks`. When a neighbouring sentence is ambiguous between a description of the defect and a decision of the
  user, the classifier prefers `defers` (a false `asks` silently disables the end-turn block, and the defers nudge already says to ask
  through the question tool about a choice or an irreversible action): a bare "it / this / that will / would / also" followed by an
  action ("It will charge the card twice."), a gerund cure with a qualifier ("Clearing the cache fixes it locally, but the real bug is
  ..."), and a count of options or paths without choice wording ("The two code paths, sync or async, ...") do not make the message
  `asks`. The strong cues stay `asks`: "the fix / fixing it" with an action, "I'd / I will" with an irreversible one, a bare "it will" with an
  irreversible verb or an approval, "Deploying it to production needs a maintenance window.", an approval or a decision, an imperative
  choice, "either ... or ... pick one", "we could ... or ...", options listed after a colon, and "Which do you prefer?". The audit counts these blocks apart, as `stop_defers` on the run, and
  `forced_continues` adds them to the continuations.
  The fifth signal, `question`, is structural: a closing that ends in a question mark of any script (`?`, the
  full-width and Arabic ones, the Greek, Ethiopic and Armenian ones) that no English allow-list reads as `defers` or `asks`. The
  orchestrator speaks English. It has no word list or lexicon for any other language; the model maps the user's language onto
  the orchestrator's English vocabulary (confirmation, complaint, profile, closing questions). So a closing question in another
  language (or an English one no allow-list knows) is `question`, never `defers` and never `asks`, and a closing in another
  language without a question mark reads no signal. With own work in the prompt (the same condition as `defers`), the Stop hook
  blocks a `question` closing once per prompt with one English nudge (`questionNudgeFor`) that lets the model decide: a bare
  offer to fix its own defect is done now instead of asked, and a decision only the user can make is asked through the question
  tool. Not for a subagent stop, background work or `LLM_ORCHESTRATOR_NO_CONTINUE=1`; in a typed run it takes the place of the
  ask-natively nudge, which reads English `asks` only. Like `asks`, a `question` closing is not also held by the work-items or the
  close nudge on the same stop.
- **Tool reminders.** The gate records which tool each call uses and reminds once per run when a
  mandatory or recommended one should have been used by now: memory recall and checkpoint
  (`mempalace`), a decision note on a `COMPLEX` or `CRITICAL` run (`sequentialthinking` or a plain note), `exa` on a plain web search,
  `context7` when a dependency changes (an `Edit` of package.json that changes only the package's own top-level
  `version` is none), `impeccable` on interface code, `serena` after a streak of
  plain code searches, `systematic-debugging` on a bug, `test-driven-development` when production
  code is edited, `playwright` on a UI bug, `copywriting` on prose, and
  `verification-before-completion` when the run closes. The rules are data
  (`registries/tool-use.json`). The gate sees the main thread only, and a reminder is a sentence,
  never a denial.
- **Strategy card at close.** In a typed run of any type, a consult that happened with no later
  `strategy add` or `strategy extend` refuses `run close`, and a `run start` over the run, every time. A consult is the
  `advisor` subagent starting, the start of a subagent whose call named a frontier model
  (`fable`/`astra`; a reviewer or skeptic is a review seat, not a consult, and neither is a writing seat that a
  `dispatch` printed on the frontier tier by the equal-score rule or a floor: it counts as a frontier start in the
  budget and owes no card; an exploratory upgrade and the advisor role do), or `strategy advisor --run` returning an answer (the CLI records it in
  `.orchestrator-run/consults.jsonl`; a rejected `strategy add` or `strategy extend` is recorded there too and does not
  settle it). A command that asks `--run` and closes in one is refused. Only the user waives it:
  `tools skip strategy` after an answered question, or `LLM_ORCHESTRATOR_NO_ENFORCE=1`.
- **Built-in advisor.** On Claude Code, when `advisorModel` is set and
  `CLAUDE_CODE_DISABLE_ADVISOR_TOOL` is not, the gate says so once per session and `doctor` reports
  it: its calls are not counted, budgeted or captured. Nothing is written; the setting is
  `"env": { "CLAUDE_CODE_DISABLE_ADVISOR_TOOL": "1" }` in `~/.claude/settings.json`.
- **Light run.** The fast path for a single-part task (one cause, one behaviour, no public interface
  change, a few files, no risk area):
  `llm-orchestrator run start --light --type <TYPE>` (`--shards` and `--inline` are ignored;
  `--trivial`, `DEPLOY`, `INCIDENT`, `FEATURE` or no valid type is refused). It needs no skill load or dispatch
  and gets no tool reminders, mandatory-tool refusals or memory and strategy checks.
  - On Claude Code and Codex, once `--light --type FEATURE` was asked for, every `--light` start is
    refused until the user's next prompt.
  - It never replaces an open run, and since the user's last message it follows only light runs closed
    verified and not escalated; those share the file limit, and test runners may be run again after
    one. It ends at the next prompt if not closed.
  - `run close` is sent back once if files were edited and nothing that can check them ran after the
    last edit; reading, version control and file chores do not count. A light run that ends any way
    with that check owed records `closed_without: ["verification"]`.
  - Refused outright: a fourth distinct file, a subagent start, and a change or command in a risk area
    (environment files, auth and sign-in, tokens, sessions, payments, migrations, secrets, credentials,
    deploy, production configuration, CI workflows, Terraform, Kubernetes; not docs or stylesheets).
    A 21st work call gets one reminder. After any of these, edits are refused for the rest of that
    request, and so are light and trivial runs, unless a typed run opens. The next prompt starts clean.
  - Edits are edit tools, MCP file writes and shell writes (`sed -i`, `perl -i`, `tee`, `mv`, `cp`,
    `rm`, redirects; not the recursive removal of build and cache directories). This reads command
    words only, in the first 20000 characters (what a longer line does past them counts as a change in a risk
    area, never as a check): files written by a script, formatter or generator are not seen, and a check is not
    known to have passed. A test file is spared the security words
    (csrf, hmac, sanitize and the like), but Django settings modules (`test_settings.py`,
    `settings_test.py`) are not test files. A line that changes directory more than 2000 times loses
    track of where it stands, and whatever it writes after that counts as a change in a risk area.
  - The turn-end rules of typed runs apply. The history line carries `light: true`.
- **OPS run.** The run type for ssh, server and deploy work:
  `llm-orchestrator run start --type OPS --shards <n> --pre "<the state before>" --rollback "<how to undo it>"`.
  An OPS run needs both `--pre` and `--rollback`. It changes no project source file and no risk-area
  file (those changes belong to a reviewed FEATURE or BUG_FIX run), a command that changes server
  state is treated like a file change, and the run closes only after a check command ran since the
  last change. A `git push` is such a change (a dry run is not), and `git ls-remote` checks it, on the same line
  (`git push origin main && git ls-remote origin main`) or on a later one. It checks a push and nothing else: while any
  other change of the run is unchecked (a restart or an edit before the push, or after it), the run still owes a check of
  that change (a health call, a service status), and that check clears the push too. `git status` checks nothing. The gate
  does not compare the remote or the branch the two name. A push or a restart that `xargs` or `find -exec` runs is such a
  change too. Code on the line that writes to a path it computes is refused, because that path may be a file with a code
  extension; the refusal says that the path was not read and that the literal path of the document passes. A check that a
  literal `true` or `false` keeps from running clears nothing (`false && curl …`, `true || curl …`), and a line break after
  `&&`, `||` or `|` changes nothing in that. Known gaps: one in a group or a substitution there (`false && { cd x; curl …; }`,
  `false && echo $(curl …)`) or behind any other command (`test -f x && curl …`) counts as run; a line break after `(`, `{`,
  `then`, `do` or `|&` still separates; a command with no words between operators (`false && (( 1 )) && curl …`) is not
  followed; and a passed test is read without the literal (`true || npm test`).
- **A tool you do not want.** `llm-orchestrator tools skip <tool> --reason "<why>"` stops its
  reminder in this project (`--global`: everywhere); `tools unskip <tool>` undoes it and
  `tools status` lists rules and skips. A line `orchestrate-core: skip <tool>` in `AGENTS.md` or
  `CLAUDE.md`, or `LLM_ORCHESTRATOR_SKIP_TOOLS=<tool>`, does the same. The work then carries a
  `degraded: <tool>` line (not for `sequential-thinking`, which is optional). The agent is told to skip only on your word. For a gate check (`review`, `delegation`,
  `strategy`, `advisor`, `tdd`, `surface`, `loop_breaker`, `review_streak`, `impact`, `e2e`) `tools skip` prints `"scope":"run"`, the stored entry's
  scope as `stored`, and a `note`: the skip waives that check for the open run only, and only when the gate saw it
  after the user answered a question in that run. `strategy` is waived so in a typed run of any type (not a light or
  trivial one), `impact` and `e2e` in a typed `FEATURE`, `BUG_FIX`, `REFACTOR` or `DEPLOY` run (see
  [Definition of done](#definition-of-done)), the others in a typed `FEATURE`, `BUG_FIX` or `REFACTOR` run. For `impact` and `e2e`
  the user may also declare the skip for every run, only through `LLM_ORCHESTRATOR_SKIP_TOOLS` in the environment the harness
  starts with; an `orchestrate-core: skip` line naming them is ignored (the assistant can write an instruction file; the
  refused close says "line ignored: impact/e2e waiver is user-only" and prints both ways the user has), and the variable is
  read from the hook's own environment at the session's first hook event and at `run start`: a later change, a settings file or a command the assistant
  writes is ignored (the gate does not refuse commands for naming it). The stored entry of `tools skip` never does. The stored entry waives no later run;
  for `review` alone, with `LLM_ORCHESTRATOR_NO_ENFORCE=1` it silences the review reminder in later runs too, until
  `tools unskip review`.
- **Rounds, complaints and the prompt classification.** The gate counts implementation rounds per
  topic (a topic is HMAC-hashed word stems of the request and paths of the files changed, keyed with a
  per-install secret in the state root, `signal-key`, mode 0600; the ledger never holds words, the session
  state holds no prompt text, and prompts live only in 0600 files) across the session and the project's
  closed runs of the last 14 days. A real user prompt after a fix round waits for the session model to say
  what it is, in any language, when it continues the open run's work, or, after the run was reviewed or
  closed, shares word stems with that topic (an unrelated request holds nothing; a topic classified `new`
  stops holding). The next writing subagent is refused until the model runs `llm-orchestrator signal --prompt-kind new|followup|reopened|confirm`
  (`--topic <key>` picks the topic, the key is in the refusal; `reopened` records that the earlier fix
  did not work). A short "yes" or "continue" is classified too, and `followup` releases it. `confirm` says the prompt
  only confirms the proposal before it: the run's request then carries that proposal (the one kept at the prior Stop, else
  the transcript's). The gate reads that kind and never a confirmation word, so a bare "ok" or "yes" with no kind is new work
  and carries nothing. The hook never
  reads the prompt for this and spends no inference; `registries/signals.json` lists a few English
  phrases ("still broken", "still not", "not fixed") only as a safety net (a prompt in another language is mapped by the model): when one matches, calling the prompt
  `followup` or `new` needs `--reason "<why>"`. A prompt before any fix round holds nothing.
  The refusal prints the exact command with `LLM_ORCHESTRATOR_SESSION=<id>`; with no session named and
  several waiting, `signal` refuses and lists them, and a named session with no state falls back to the one
  session waiting.
- **Fix-loop breaker.** Another implementation round on a topic whose earlier work was delivered is
  refused (reason `fix-loop breaker`) until `systematic-debugging` is loaded in the run and the type's
  decision phase (`hypothesis` for BUG_FIX, `plan` for FEATURE) was dispatched since the previous writer
  **and** the decision happened. A `dispatch --phase plan` alone is a command and does not release it: a plan
  subagent must have started after that dispatch (the `orchestrator` role or the built-in Plan), or the brief of
  the implementer's start (an Agent prompt, or a `SendMessage` that resumes it) must name the class-level step,
  that is contain the words caller, sibling and regression test (any case) in the prompt or message itself, since a
  brief file it names is not read: every caller and sibling path of
  the changed behaviour listed, and one regression test at the invariant the failure broke.
  Delivered means a reviewer started on the topic since the previous writer, the model classified a prompt
  `reopened`, or an earlier run of the session or a ledger row of the 14-day window had rounds on it;
  parallel writers of one round with no review between them never trigger it, and a topic classified `new`
  is not an earlier round. An earlier run of the session does not count for the first writer of a run whose type is listed in
  `complexity_inference.gate.continuation_types` (`registries/learning.json`; `FEATURE` as shipped), when `run close` ended that
  earlier run with its APPROVE standing and a check the reviewer ran, no delta lift, no waiver of `review`, `loop_breaker`,
  `fix_round` or `review_streak`, and no report from the user since. That start is no fix round for the tier or the pending fix
  either, and it uses the exception up: the next one is earned by a new approved close. A run ended in any other way, a run
  of another type and a ledger row count as before. In a run of two or more planned shards, the first start of a shard that has not started yet
  is no further round because an earlier shard was reviewed, its reviewer still running included: the run counts the shards
  that started (`shards_started`: every implementer start that is no repair, parallel ones too; a resume starts none). It is a
  repair, held as before, while a BLOCK stands, a finished review's verdict is missing, a complaint is unanswered or a
  `--reopen` was given, and so is every start once all planned shards have started. A match with only another session's closed run (ledger rows, no round of this
  session) is not decided by words: the first writer start is held for `signal --prompt-kind`; `new` releases
  that topic for the session, `followup` or `reopened` makes the breaker apply. Headless runs satisfy it with those two steps.
  One round owes no breaker (and no `systematic-debugging` load): the first implementer start (or resume) after a BLOCK of
  the run that named findings (`review record --verdict BLOCK --findings N`, N >= 1, or the gate's security records), when no
  implementer started since that BLOCK (the run keeps `implementer_at`, when its last implementer started or was
  resumed) and the BLOCK still stands (an APPROVE recorded over it with no fix and no later reviewer does not count,
  so that round takes no `--reopen` either); that review's finding list is the round's decision. From the second BLOCK in a row
  (`review_streak.escalate_at`) the breaker and the review streak hold as before. Waiver: after an answered
  question, `tools skip loop_breaker`; `LLM_ORCHESTRATOR_NO_ENFORCE=1` turns the refusal off.
- **Review streak.** The streak is the number of trailing BLOCK verdicts of the open run whose worst finding is a blocker or a major
  (`review record --verdict BLOCK` rows in `.orchestrator-run/decisions.jsonl`, in a `FEATURE`, `BUG_FIX` or
  `REFACTOR` run). An APPROVE resets it to 0, and so does a new run (a `--reopen` after an APPROVE starts from 0).
  At 2 in a row (`review_streak.escalate_at` in `registries/learning.json`) the next fix round is not one more
  of the same kind. `dispatch` prints `escalation:` lines: the streak, the stepped seat, the re-analysis and a
  pre-review checklist (the invariant in one sentence with no "or" and no "unless", one property test of it,
  the predicate defined in one place, no deadlock, the full suite run as its own command). The seats step
  (`review_streak` in `registries/routing-matrix.json`): an implementer goes one tier up (S T2 to X T2, W T1 to
  S T1), an implementer already on X takes one thinking level more instead, and none is raised to tier F; the
  `test-engineer` keeps its tier and takes one thinking level more; the reviewer keeps its seat. With no higher
  seat, the brief says `degraded: escalation`. The gate refuses an implementer start (reason `review_streak`)
  until an advisor or a plan subagent (the `orchestrator` role or the built-in Plan) started after the last
  BLOCK. At the advisor levels, 2, 4 and 6 in a row (`review_streak.advisor_at` in `registries/learning.json`), only an
  advisor that started after the last BLOCK releases the hold: a plan subagent alone does not, and the refusal says so.
  At the other levels (3, 5, ...) a plan subagent releases it as before. A dispatch alone releases nothing. The ways out are
  (at an advisor level only the first)
  `llm-orchestrator dispatch --task-type FEATURE --phase plan --role llm-orchestrator:advisor --area none`,
  then `strategy consider` and the advisor's start, or
  `llm-orchestrator dispatch --task-type FEATURE --phase plan --role llm-orchestrator:orchestrator --area none`
  and the plan subagent's start. A `test-engineer` start is never held by it. Every review brief states the BLOCK
  criteria from the first round (any real defect, a minor one or a nit included, is a BLOCK); at a streak of 2 or more it carries
  `review_streak.block_criteria` ("any real defect, a minor one or a nit included, is a BLOCK ...; APPROVE only when the
  review found nothing; no finding goes to a later round"), asks for all findings in one pass and for the invariant in one sentence. At 4 in a row (`user_decides_at`) the
  refusal also says to ask the user, through the question tool, whether to redesign, descope or continue.
  Waiver: after an answered question, `tools skip review_streak`; it holds until the next BLOCK, not for the
  rest of the run. `LLM_ORCHESTRATOR_NO_ENFORCE=1` turns the refusal off. The closed run's history row carries
  `review_streak`, the largest streak the run had. No deadlock: each hold names a command that clears it, and
  `strategy consider --none` is always accepted.
- **Surface check.** When the request or a complaint names a surface (`surface_patterns` in
  `registries/signals.json`: Safari/WebKit, Firefox, Chrome, iOS, Android, Windows, macOS, a store build;
  a URL is not one), the first `run close` with no reviewer check naming it is refused once (reason
  `surface`). A check is a command or a browser or device call made by a reviewer, after the last change,
  whose own text names the surface (a command counts only for what it executes beyond `echo`, `printf`, `cat` and `true`); a brief that only mentions it, a writer's call and the main thread's
  do not count. The next close goes through and records `closed_without: ["surface"]`. Waiver: after an
  answered question, `tools skip surface` (nothing is recorded). The `code-reviewer` charter asks for the
  invariant test and the surface check on a fix round.
- **Run rotation.** A real prompt that shares no content word with the open typed run's request (and is not a
  confirmation of four words or fewer) only earns one note asking the model to classify it: words cannot tell a
  new task from a follow-up in every language. `signal --prompt-kind new` then closes the run with
  `closed_by: "rotated"` (verification state recorded), keeps the new prompt as the next request and asks for
  a new `run start`; `followup` and `reopened` never rotate. A run that still owes a review, or whose
  recorded verdicts hold its close (the same check as `run close`), is not rotated: one note asks to close it first,
  and `signal` prints `kept`. A run open longer than `long_run_hours` (8) gets one note, and a BUG_FIX
  run whose new prompt adds an interface (`interface_patterns`) is asked once to re-type as FEATURE.
- **Ledger writes.** A ledger directory (`.orchestrator-run`) that is a symlink is refused and the hook does nothing; every helper also checks that the directory it writes to resolves inside the project. Every write under `.orchestrator-run/` to a fixed name (profile, announced stamp,
  request, prompts, skips, run task) goes to a new temporary file and is renamed into place, so a symlink
  planted there is replaced, never followed; appends (history, consults, deliveries, dispatch ledger)
  refuse a target that is not a regular file and open without following links.
- **Telemetry.** Each closed run's ledger row may carry `topic` (hashes), `rounds`, `complaints`,
  `review_failed`, `settled` (`true` only when the run closed cleanly), and on Claude Code `tokens` per model (`input`, `output`, `cache_read`, and `cache_write` with its `cache_write_5m` and `cache_write_1h` parts when there was a write; `usd_list_price`, the counts at the registry's list prices of that day, when the model is priced; `requests`, `single_tool_requests` and, on the first request's model, `first_request_context`; main and subagent
  transcripts together) and `tokens_subagents`, read at run close with a 1 s budget; an unreadable transcript only leaves `tokens` out.
  `llm-orchestrator report [--project <dir>]` prints rounds per topic (one id and counts) and tokens per model from the ledger.
- **Subagents per shard.** On Claude Code and Codex the hooks also listen to `SubagentStop`; OpenCode and Kilo (the package's
  plugin) send no `SubagentStop`, only `SubagentStart` when a child session is created. Each stop adds one shard to the
  run (`shards`, at most 100 per run): its role, and when the subagent's transcript is readable its tool calls, its tokens per
  model and its duration since its start. `report` prints them under "Subagents per shard", with "not available" for a figure
  the harness did not give, and marks a shard over 80 tool calls as too large: such work is split into smaller shards. The
  hook answers a `SubagentStop` with nothing, since any answer there keeps the subagent running. While a subagent the gate
  saw start has not stopped, the close reminder at the turn end is not given, for at most 30 minutes from its start on a
  harness that delivers `SubagentStop` to the hooks (Claude Code), 5 on any other (Codex), so a harness that sends none never
  holds it for good. On OpenCode and Kilo a turn end cannot be continued, so there is no close reminder to hold. A start with no recorded time counts from the
  session's start. A new prompt clears that list.
- **Routed dispatches.** See the refusal above and "Cost-aware routing". `doctor` counts
  dispatches, refused and unrouted dispatches, and runs that dispatched without a strategy decision.
- **The project's own tools.** With the first-prompt notice, the session is told once which MCP
  servers and skills the project declares (`.mcp.json`, harness configuration, project skill
  folders) — names only — so they are used in place of a generic equivalent.
- Each project keeps a ledger in `.orchestrator-run/` (self-gitignored): ids, task types, counts
  and timestamps only — never prompts, tool inputs or file contents. `doctor` reports it under
  `flow.adherence`: runs, trivial declarations, tasks that skipped the flow, runs started outside
  it, runs opened without a PlanShard count, runs that planned several shards but started no
  subagents, and runs still open.
- Trivial is the narrow exception — a one-line change such as a typo or a version bump. A run
  declared trivial that then edits a second file, touches tests, queries a live source twice, or keeps
  working past eight calls (an investigation is not trivial) gets one reminder to reopen it as
  a typed run, and counts as `trivial_overreach` in the audit. Trivial runs close at the end of the
  turn (`Stop` hook), so single-prompt sessions still reach the history. Typed runs stay open across
  turns and close when the session ends (`SessionEnd`), so an unclosed run is never lost.
  The state goes only after the history row is on disk; a row written twice for one run (a session killed between the two)
  counts once where the history is read. A session that ended closed its run: when it is resumed it starts with no run, and an open BLOCK of
  that run no longer holds, while its open work items still do.
- A `SendMessage` resumes a subagent by its id or the name it was started with (a trailing ` [ref]` is ignored).
  Resuming an implementer after a review or a complaint since its last start or resume is a fix round, held like a restart (fix-loop breaker, decision phase, advisor, `systematic-debugging`) and counted;
  a message with neither in between is mid-work and is not. A resume is no review by itself, and the main thread is told
  so. A reviewer resumed after the last change (`SendMessage`, `send_input`, or its start fired again) counts once it
  executes a test runner or a script that writes nothing into the project, unless it made one of the changes no review
  has passed yet (its resume does not review its own change; a new reviewer does); a later change voids that, so it is
  resumed again or a new reviewer starts. A `SendMessage` counts so only when it names the reviewer by its id or by a name the
  gate tied to its start. Claude Code's `SubagentStart` carries no name, so a name only the Agent call gave is not
  tied: the main thread is told that it counts only if the gate sees its start again after the resume, and to start a
  new reviewer or resume it by the agent id its start reported to be sure. A start with an id the gate saw among its
  last 64 events is taken as a repeat of that event and dropped, so it is seen again only after that. On `security` and `auth` work the decision
  phase freezes an acceptance matrix (must refuse, must allow, known gaps) and `tdd` writes one test per row; the
  reviewer charter, printed for every review and re-review on `security` or `auth`, checks the regressions and every
  row; a new heuristic bypass is a finding too, and a security escape is a blocker; any real defect, a minor one or a nit included, is a BLOCK; the next implementer round fixes every finding, and a new reviewer reviews again, except after minor findings whose fix passes the delta check. A re-review on `security` or `auth` is routed one tier below the first review
  (X T4 becomes X T3), never below the area's implementation floor, and stays an independent review; payments and
  the other areas keep their review floor. The security review gate (`dispatch --phase review|re_review --area security`,
  source `review_skills.security` in `registries/routing-matrix.json`, lines from `lib/security-review.mjs`): the brief
  always tells the main thread to put the package checklist `policies/security-review-checklist.md` (adapted from
  Anthropic's MIT security-review prompt: categories, hard exclusions, severity HIGH/MEDIUM/LOW, confidence 1-10, report
  only confidence >= 8, records `{severity, confidence, file:line, scenario, fp_verdict}`) in the reviewer brief. When the
  Trail of Bits skills `differential-review` and `fp-check` are installed (a skill folder in any harness skills root, or
  a plugin in a harness plugin cache), the reviewer runs `differential-review` on the diff, then `fp-check` on each
  finding. When they are not, the brief states a `declared gap:` and the reviewer says so in the review; it offers and
  installs nothing. The main thread makes the offer: the default answer of `dispatch` has one `declared gap:` line that names what is
  missing (the skills, semgrep or both) and the `tools install trailofbits-security --harness <h> --yes` command to run after the
  user's yes; `--explain` and `--json` give each gap in full with its command. With those skills or without them, the executed check is a `semgrep scan`
  of the changed files (rules `p/default`, metrics off; the brief prints the command) when `semgrep` is on PATH: exit 0 is clean, 1 is
  findings (each is checked like any other), 2 or higher means the check did not run. The files are the `--files` that
  exist, or else the changed and untracked files git names in the project folder, without deleted or ignored ones; with
  none left, the brief says there is no file to scan. Symbolic links are left out, because `semgrep` refuses the whole command for one of them;
  the brief names them (at most 100), and the reviewer reads them and what they point to by hand. When git fails, or the folder is
  not a git repository, the brief says so and the command scans the project folder. Over 100 files, the command scans the project folder (`-- .`) and the
  reviewer reports only the findings in the changed files; a folder scan leaves out some files, such as those in tests folders, and
  the reviewer reads those by hand. Without semgrep the brief says so, and the same line of the answer offers
  `tools install semgrep --harness <h> --yes`. The verdict rule: BLOCK when a finding of any severity is reported (HIGH, MEDIUM or LOW). The gate
  counts every plain severity or rank record whatever its `confidence` or `fp_verdict`: a finding below confidence 8 is
  not reported, and a cleared false positive is left out of the message as a record and explained in prose without the key words;
  the next implementer round fixes every finding, and a new reviewer reviews again, except after minor findings whose fix passes the delta check; none goes to a later round, and every finding is settled in this run: when the delta check stands in for the new review, each goes on the work list and is settled there with its check. The gate applies the BLOCK part itself where the
  harness reports a subagent's end with its last message (`SubagentStop`, `last_assistant_message`): it reads the reviewer's final message by the reviewer grammar (policies/verification.md, Reviewer grammar; the Verdict reader table below): the plain forms are read on every raw line, so a record inside a quote, a code fence, a table row or a sentence of prose counts, and a JSON or JSON-like record counts by its plain key line (`"severity": "HIGH"` is a plain form), and one record that meets the rule makes that review a BLOCK, whatever verdict it gave or `review record` says. It counts once in the review streak, `review record` prints why, and `run close` is refused (`security_block`) until it lifts by the review lift rule: Except where the delta check lifts it (worst finding minor or nit), a BLOCK, read from a reviewer's message or recorded by command, lifts only when a change was recorded after it, a reviewer started after that change, and an APPROVE follows: that reviewer's, by its json block or the older last line, or `review record --verdict APPROVE` recorded after that reviewer started; an APPROVE recorded by command between a blocking reviewer's start and its end is set aside. The user may also waive it (`tools skip review`). A record block is a BLOCK like any other in the fold
  (`reviewState`): a review that ends with no record and no verdict, or one that started before the change, lifts nothing. No field drops a record: a status, a FALSE POSITIVE or a confidence below 8 on a record still counts it, so a fixed or sub-threshold finding is written in prose with no keys. This security reading works only where `SubagentStop` arrives with
  `last_assistant_message`: it is verified on Claude Code (its hook reference names the field; the gate's tests feed that
  shape) and not verified on Codex (its hooks receive `SubagentStop`, but whether the event carries the reviewer's last
  message has not been checked; without it the recorded verdict stands). OpenCode and Kilo send no `SubagentStop` at all:
  there the recorded verdict stands. The skills are a recommended tool
  (`review.security`; `setup`, `tools missing` and `doctor` report `differential-review`, `fp-check` and `semgrep` present or not);
  `tools install trailofbits-security` gets the skills through the skills CLI on every harness, pinned to one commit, only with `--yes`. It does not install the
  plugins: the `fp-check` plugin adds `Stop` and `SubagentStop` prompt hooks, an extra model call at the end of every turn
  and every subagent, in every project. A plugin you already have still counts as present. Their CC-BY-SA-4.0 text is not
  bundled. `tools install semgrep` runs `uv tool install semgrep==1.190.0` unless semgrep is on PATH already; uv puts it in
  `~/.local/bin`, which must be on PATH. The scan reads the code on this machine and sends no usage metrics; its rules are
  downloaded from semgrep.dev. A request file holding only a confirmation ("yes, continue"), or a
  confirmation with a short reference ("yes, continue with group 6", "ok, go ahead with the plan"), is read as
  MODERATE by dispatch and the gate alike (so a FEATURE owes `tdd`); one that adds work ("yes, and also add X to
  Y") is an instruction. A fix round over delivered work never takes the exploratory upgrade to a larger model.
- Codex resumes a spawned agent with `send_input` (`collaboration.send_input` too), by the agent's `id`: it counts
  exactly as a `SendMessage` does. A resume by a type that several implementers of the run share names none of
  them, so no round is counted against a guess, except while a fix round is owed: then it is that round, held
  and counted like a resume by id, with a note.
- **Declared facts (S3).** What a request is comes as codes the run declares, never as the words of the request:
  `run start --type FEATURE --shards <n> --complexity <SIMPLE|MODERATE|COMPLEX|CRITICAL> --surface <codes>` (codes:
  `surface_codes` in `registries/signals.json`: safari, webkit, firefox, chrome, ios, android, windows, macos, store build;
  an unlisted code is refused by the CLI, before any run is written). A FEATURE with no declared complexity reads MODERATE
  and no surface, so it never takes the short flow by its wording; a declared level is the run's level, and a declared
  surface is the run's surface (the words of its later prompts add none). The words of the request remain the fallback
  for the other run types (their surfaces), and the risk words below stay the safety reading.
- **Risk words (S5).** The English path words that make a change a risk and name its area (`auth`, `payments`, `refund`,
  `schema-migration`, `security`, and the stems in `registries/risk-areas.json`) are data: the defaults always apply. A project
  adds its own words in `.orchestrator/risk-areas.json` (schema `schemas/risk-areas-project.schema.json`):
  `{ "risk_words": ["zahlung"], "areas": { "payments": ["rechnung"] } }`. A project file only adds: a word is letters and
  digits (at most 40), an unknown key or an area the registry does not have makes the file read as no file, with the
  defaults in force. The gate and `dispatch` read the file of the project they run in.
- **The short flow.** A FEATURE run takes it when the router reads the request SIMPLE (a SIMPLE declared on a
  routing call below that reading does not qualify), the request names no risk area, no routing call names an area
  other than `none`, no file in a risk area is touched and at most 3 project files change. It gets one implementer
  and one cheap reviewer: no plan, `tdd` or advisor phase, no strategy card, and no MemPalace (`memory.recall`,
  `memory.checkpoint`) or Sequential Thinking (`reasoning.checkpoints`) reminder, hold or close check. Delegation
  and review stay enforced. The run start says it is in the short flow; the first named area, risk file or fourth
  file ends it, said once, and the full flow applies from then on. The history row carries `short_flow`: `kept`,
  or why it ended (`complexity`, `area`, `risk`, `files`).
- **Headless sessions.** A session is headless with `LLM_ORCHESTRATOR_HEADLESS=1`, a harness payload carrying
  `headless: true` or `interactive: false`, or one of these signals:
  - Codex: the session's rollout names `exec` as its source (`codex exec`).
  - Claude Code: `CLAUDE_CODE_ENTRYPOINT=sdk-cli`, no `CLAUDE_CODE_SESSION_ATTENDED`, and the nearest `claude` command
    line above the hook in print mode (`claude -p`), taking no stream-json input, permission prompt tool or SDK URL.
    Only that nearest one decides: an attended session started under an outer `claude -p` is not headless. The walk
    reads at most six ancestors and stops after 800 ms of `ps` calls. Not detected on Windows.
  - OpenCode 1.x and Kilo: the plugin runs in an `opencode run` or `kilo run` process that is neither attached to a
    server nor interactive, or the session was created with the question tool denied for every pattern (a
    non-interactive `kilo run`, attached to a server too).

  OpenCode 2.x one-shot runs are not detected. In a headless session nobody answers a question: the first-prompt notice
  says so in place of the question about missing tools, a mandatory-tool reminder asks nothing and says to continue with `degraded: <tool>`, and a
  reminded tool that stays unused holds no change back. The instructions say the same for a question tool that
  fails or gets no answer. Review and delegation are not waived: only the user waives them, so with nobody to
  answer the run stays open until a reviewer has run a check after the last change.
- **The DEPLOY release gate.** In a DEPLOY run, `git push` and `npm publish` wait for a test suite that passed,
  run as its own shell command and started after the last change; a subagent waits as the main thread does
  (a quoted or split command word is still a release). A run whose status is masked
  (`| tail`, `|| true`, `; echo ok`, `| tee`), one that failed, or one that started before a change and ended after it
  does not count; a change made after the passing run owes a new one. `set -o pipefail` keeps a piped status only when
  it is set earlier on the line, at the top level of the line's own shell: not in a subshell, a pipeline, the
  background, after `&&` or `||`, in a condition, a loop or a function body. Nothing on the line may turn it off again
  (`set +o pipefail`, a `shopt` that names `pipefail`).
  A release is also read inside `$(…)` and backticks, from a shell variable set on the line, through `xargs`,
  `find -exec`, `watch`, `npx`, the `exec`, `dlx` or `x` of a package manager, `busybox`, or a child shell (any shell
  given `-c`, and one that reads its script from a here-string, a heredoc or a pipe), in an interpreter one-liner that
  runs it (its code given on the line or on stdin), and through a git alias. An alias counts when given with `-c`, set
  on the line (`git config`, `GIT_CONFIG_*`), set in the hook's environment (`GIT_CONFIG_*`), or in the repository's,
  user's or system git config; an alias of an alias and a value continued over lines count too. Options before the
  verb (`yarn npm publish`, or `npm` and `pnpm` options that take a value) still make it a release. A command that only
  names the words (`echo git push`) is not one, nor is the text of a heredoc in `$(…)` (the message of
  `git commit -m "$(cat <<'EOF' … EOF )"`): its body is data whatever quotes or parentheses it holds, and only a `$(…)`
  or backtick in an unquoted body runs. Accepted gap: on bash 3.2 (the macOS `/bin/bash`) a `)` inside a heredoc body can close `$(…)`
  there, and that shell then runs the rest of the body as commands, so a release command following it is hidden from the gate. A line that names a release word but cannot be read within the gate's bounds
  is held as a release: a substitution it cannot read (`${x:-$(…)}`, `$(…)` in an unquoted heredoc, a heredoc
  in `$(…)` whose delimiter line never comes, a heredoc whose delimiter cannot be told), a command or verb the line computes (`git $(echo push)`), a script a shell reads from a pipe it cannot see (any source
  but the `echo`, `printf` and `cat <<EOF` forms above; a group or a subshell such as `{ echo 'git push'; echo ls; } | sh`;
  `printf '%s' 'git push' | sh`) or one the line builds (`bash <(…)`), nesting past four levels, an alias chain longer
  than that, a line longer than 200000 characters, or more than a million characters read in all (interpreter code
  included). A git config file is read only when it is a regular file of at most 1 MB. Not seen: a release
  inside a script file the line runs, a shell alias or function from a profile, a whole command held in an environment
  variable, an included git config, and a package script that releases.
- **The gate's own failures.** A crash, a failed import or a lock timeout of the hook is one JSON line in
  `gate-errors.jsonl` in the state root (at most 64 KB, the newest rows kept): the time, the event, the tool and the error, never the
  call's text. The model is told once per session, and `doctor` counts those of the last 7 days.
- **The context notice.** When the main conversation's last request carried more than 200,000 tokens (read from the
  transcript's end), the gate says so once in the run, and again after each further 200,000: file the state in the memory
  server, then compact or start a fresh session. It is advice; nothing is refused.
- **The reading deadline.** The parsing of a hook payload's text into the call's facts (the command and the git aliases
  it may run, a patch, an edit, `serena_repl` code, a subagent's prompt or name, a message, a prompt) is done within
  500 ms of CPU time in all, inside the hook process (waiting for a busy machine does not count); V8 stops the reading wherever it is, in a loop or in a regular expression. When the gate
  cannot finish reading a call in that time, or the reading throws, the call is taken as a line past the read bound is:
  a change to files it does not name, in a risk area (refused on the main thread of an enforced run; it voids a passed
  review), a source change (refused in an OPS run), and a release (held in a DEPLOY run until a test passes, whether or
  not it names push or publish); never a check, a test run or an orchestrator command. When the command itself was read and
  only the git aliases were not, the call keeps the facts of its text and counts as a possible release as well: in a DEPLOY
  run with no passed test it is refused as an unread call, with the sentence below. A call not read to its end is also never cleared:
  an unread shell line, and an unread call of any tool that carries a command or a path-like field (`Read`, `Grep`,
  `Glob`, `execute_command`, `shell_command`, `list_files`, `search_files` and the like),
  is refused with or without a run, a subagent's and a reviewer's included, because what it reaches (a link to the signal
  key, say) is not known without reading it; nothing of it ran, so it counts for nothing. An edit tool, and a tool that
  names no path (code run through an MCP tool), keep the change rules above. A `PreToolUse` call whose identity itself (event, session, agent, tool name) could not be read within 50 ms, inside
  the 500 ms of CPU time, is refused too: in an engaged project every such call, and outside one every such call of a
  session steered into an engaged project, whatever the tool's name; never under an opt-out. On a machine that stays overloaded, every such call is refused, `run close` and the opt-out
  included, until the load drops and the call is read in time. Every refusal of such a call ends
  with the sentence `The flow gate did not finish reading this call within its time limit: run it again, shorter or when
  the machine is less busy.`, and a call of an open run the gate lets through unread (a reviewer's `npm test`, which then
  counts toward no review; a tool's end whose result is then dropped) carries the same sentence as context. A call read in
  time never carries it. Only reading is stopped: the
  ledger, the session lock and every other state change run to their end. The hook runs under a 10 s timeout (every footprint the
  package writes: the Claude Code and Codex hook entries, the plugin's `hooks/hooks.json`, the OpenCode and Kilo plugin)
  and its command ends in `|| true`, so a killed gate would let the call through: Node's start, this deadline and the
  session lock's wait (at most 2 s from the hook's start, the reading included) keep the answer well inside it, with room
  for a loaded machine; the internal deadlines are the same as under the earlier 3 s timeout. No environment
  variable, file or payload field changes the deadline. Bounded on their own: the `ps` walk of headless detection
  (800 ms), a git config file (1 MB), the transcript tail (1 MB) and the token usage read at close (1 s, ending 2.5 s
  into the hook). Outside the deadline, some text it was given or found is still scanned: the dispatch prompt for
  the request path or a MemPalace drawer id, the prompt and the kept request (at most 200 KB, the proposal a
  confirmation carries included) for its shape, files, topic, surfaces, complexity and risk words, the instruction files
  for the opt-out and skip lines, and the project's MCP config files for the brief. Each of these is read in one pass, in
  time linear in its size (a hook payload is parsed up to `MAX_HOOK_PAYLOAD_BYTES` (lib/review-tokens.mjs); past it the gate
  does not parse it: every SubagentStop with an agent id is handled as an end whose message is past the limit, so a
  reviewer's end is owed (`over_limit`) and another agent's end is recorded as a stop, and every other payload fails
  open); none waits on the deadline, so none can end it. A PreToolUse payload past the limit is denied (fail closed), and
  the denial names the size limit, so the call is made smaller and run again.
- **The restart notice.** When a newer version of the Claude Code plugin is installed than the one this session's
  hooks run, the first prompt (or session start) says once: restart the session to load the new version. Only
  Claude Code's `installed_plugins.json` is read, so only a Claude Code session hears it.
- **The stale-copy notice.** When the project is this package's own repository (its `package.json` is named
  `llm-orchestrator`) and its version is newer than the copy that runs, `doctor` (in `flow.notes`) and the first
  prompt or session start of any harness say once that the running package is older than the working tree: update
  the plugin and restart, or the fixes under edit are not active in the session. Equal or newer, another package
  or no `package.json` says nothing.
- **Long commands.** The first shell call of a run started in the background (Claude Code's `run_in_background`, the
  only background flag the gate reads) gets one `Long command:` sentence, context only and never a refusal: estimate
  the duration, check the status periodically, re-estimate at each check. The rules for every harness are in
  [Long-running commands](../policies/execution.md#long-running-commands).
- Subagents are counted once each: resuming one (SendMessage) is not a new dispatch. Each is also
  classified by its agent type — one of the orchestrator's roles, or a generic agent such as
  `general-purpose` — and the dispatch reminder names the roles of the task's flow. The audit
  reports `role_dispatches`, `generic_dispatches` and `runs_without_roles`. The Claude Code plugin
  ships the roles as agents (`llm-orchestrator:<role>`), so they are available without a project
  install.
- A run opened with two or more shards whose main thread keeps doing the work — two work calls per planned shard (one per shard in incident, investigation and research flows, whose reads *are* the shards, with one firmer follow-up if the first reminder is ignored and the evidence is live — `ssh`, remote databases, cluster/cloud CLIs, HTTP; a few small local files are fine read inline), no
  subagent started — gets one more sentence: dispatch the independent shards (searching for the
  Agent tool if it is deferred), or declare the chain inline with
  `run start --type <T> --shards <n> --inline "stateful:<what>"`. Work is inline only while it holds
  live state a subagent cannot inherit (a browser mid-flow, an interactive shell); independent reads
  are never inline. The audit adds `inline_declared`, `inline_after_nudge` (an `--inline` declared only
  after a dispatch reminder — a retroactive justification) and `below_fan_out` (incident, investigation
  or research runs opened with fewer than two shards).
- Once the entrypoint is loaded, read-only discovery (reading files, `grep`, `git status`, tool
  version checks) before `run start` is SKILL.md steps 2–3, not a deviation. An edit, a write, a
  dispatch or any other shell command before the run is.
- Every project is steered unless it opts out. The hooks of a global install or of the Claude Code
  plugin fire everywhere, so no per-project install or instruction line is needed. A project says no
  with a `.orchestrator-off` file in its root, a line `orchestrate-core: off` in its `AGENTS.md` or
  `CLAUDE.md`, or `LLM_ORCHESTRATOR_OFF=1` in the environment; it then gets no reminders and no
  `.orchestrator-run/` directory, even if a run is started. Outside a project — no `.git`,
  `AGENTS.md`, `CLAUDE.md` or ledger, or your home directory itself — the hooks stay silent until a
  main-thread tool call points into a project (an absolute file path, a leading `cd` or `git -C`, a
  read command; not the home directory, dot-folders under home such as `~/.claude`, system or
  dependency checkouts such as `/opt/homebrew` or `node_modules`, this package or an instruction
  file), which then holds the ledger for the rest of the session (never for a session started in the
  home directory), or until a run is started there, or until a prompt opens with one of the package
  commands (`/llm-orchestrator:task`, `/task`, `/prompts:task` and the other
  commands); that explicit invocation opts the directory in. The home directory and an opted-out
  project stay silent even then. `doctor` reports which applies under `flow.engagement`: `global`,
  `per_project`, `opted_out` or `none`. It also lists under `flow.hooks.double_firing` the case
  where the Claude Code plugin is enabled and a settings copy of the hooks exists as well.
- After a compaction or a resumed session (`SessionStart` with source `compact` or `resume`) an
  open run is restated to the model — its type and how many planned shards were dispatched — so
  the flow continues instead of being re-planned or forgotten.
- A run command counts only where the shell would run it. Text that merely contains one — a
  `grep` pattern, a commit message, a comment, a heredoc body — never opens or closes a run.
- The project is the repository: a session started in a subdirectory shares the ledger and the
  opt-out of the repository root. An open run keeps its root: from the hook that lets `run start` through up to the last
  `run start` or `run close` command of the line that closes the run, the root of the session, for the gate and for every command whose environment
  names the session, is the nearest folder, the start folder first and then the folders above it, for which this install
  holds a valid seal of the session with an open run. So with a run open above and one in the start folder, the start
  folder's own run wins from there. Only the seal in the state root decides (`sealedCopy`, `lib/session-seal.mjs`): a
  `.git` that appears below (`git init`), a state file written by hand, a ledger that is a link and a removed ledger
  change nothing. The home directory, or a folder that holds it, is never kept. After the close the nearest `.git`
  decides again. Another session's run changes nothing. A lookup makes no file: with no key in the state root it stops
  there. Known gaps:
  - No key, a state root that cannot be written, or a seal write that failed: the rule is off.
  - State written by hand or by an older version does not count until the gate's first write seals it.
  - A project moved while its run is open is not found until the next hook in the new place.
  - A line note whose `run close` never ran: the commands of that session may go to the folder the note names (the start
    folder or one above it, when it holds the session's seal), until its next `run start` or `run close` line. The gate
    is not affected.
  - A command after the last `run start` or `run close` of the closing line (`run close && todo list`) goes to the folder the nearest `.git` names.
  - A start folder that is itself a link into the project is walked by its own path.
- A shell command that carries several run commands (`… run close; … run start --type <T>`) applies
  them in order: the last one is the state the session is left in.

| Harness | Where the hooks live |
| --- | --- |
| Claude Code (plugin) | the plugin's own `hooks/hooks.json` — active on `/plugin install` |
| Claude Code (CLI install) | marked entries merged into `.claude/settings.json`; the rest of the file is untouched. Skipped, and listed under `skipped`, when the plugin is enabled for you (`enabledPlugins` in `~/.claude/settings.json`, unless the project's own settings switch it off): both would answer every event. `--flow-hooks` on that run writes them anyway, for a repository shared with people who do not use the plugin |
| Codex | marked entries in `.codex/hooks.json`. Codex skips a non-managed hook until it is trusted once in `/hooks` (it records a `trusted_hash` under `[hooks.state."<hooks file>:<event>:<group>:<handler>"]` in `$CODEX_HOME/config.toml`, and asks again when the hook command changes); a non-interactive `codex exec` run has no `/hooks` and needs Codex's hook-trust bypass option (see `codex exec --help`; the doctor note spells it out). `doctor --harness codex` lists the untrusted handlers under `flow.hooks.codex_untrusted`, and `install` prints the same list |
| OpenCode / Kilo | `.opencode/plugins/orchestrate-flow.js` / `.kilo/plugin/orchestrate-flow.js` (auto-loaded by each); the reminder is appended to the tool's output, since these harnesses have no pre-tool context channel — the once-per-session sentence rides on the session's first tool output for the same reason |
| Any of them, `install --global` | the same entries at user scope: `~/.claude/settings.json`, `~/.codex/hooks.json`, `~/.config/opencode/plugins/orchestrate-flow.js`, `~/.config/kilo/plugin/orchestrate-flow.js` |

`install --no-flow-hooks` skips them (and withdraws hooks an earlier install wrote); the choice is
remembered until `--flow-hooks` turns them back on. `uninstall` removes exactly the marked entries
and restores the rest of each file as it was.

### Script runs and the review

An interpreter run (`python3 tools/report.py`, `php -r …`, `node -e …`) may write files the line does not name, so in a
typed `FEATURE`, `BUG_FIX` or `REFACTOR` run every script run is a change at its start, and a passed review owes a new one.
One case keeps the review. The invariant: **a passed review survives an inline-code call only when the gate saw identical
files before that call started and after it had ended.**

- **Which calls.** An allowlist: a call qualifies only when everything it runs is on the line, and anything the list does
  not name is a script run like any other (it owes a review, and the user is asked to waive it).
  - *One interpreter:* `python`/`python3`, `php` or `node`, as the first word of its command, by its bare name or under
    `/usr`, `/opt` or `/bin`. Never `ruby`, `perl`, `deno`, `bun`, a script file (`python3 tools/x.py`), a module
    (`python3 -m …`) or an interpreter at a project path (`./python3`, `.venv/bin/python`).
  - *Options that load nothing:* Python `-c`, `-`, `-I`, `-B`, `-u`, `-E`, `-s`, `-S`, `-q`, `-W <action>`; PHP `-r`, `-n`,
    `-d memory_limit=…|error_reporting=…|display_errors=…`; Node `-e`, `-p`, `-pe`, their long forms (eval, print) and
    the input-type option. Any other option disqualifies (`node -r` and the other preloads, `php -d auto_prepend_file=…`,
    `php -c`, `python3 -X`), before the code or, for Node and PHP, after it.
  - *Code on the line:* after `-c`, `-r`, `-e`/`-p`, or the interpreter's own single heredoc with no other `<` on the
    line. Code piped or redirected in from a file (`cat x.py | python3`, `python3 - < x.py`) and a here-string do not
    qualify.
  - *Code the shell leaves as written:* no `$` and no backtick outside single quotes anywhere on the line (`-c "$CODE"`,
    `"print('$HOME')"`), nor in a heredoc whose delimiter is not quoted; `<<'EOF'` with a `$` in its body is fine, as is
    `\$` in double quotes. No unquoted `*`, `?`, `[`, `(`, `)` or `#`.
  - *Nothing set on the line:* no variable assignment and no environment prefix, on any command (`PYTHONPATH=… python3`,
    `NODE_OPTIONS=… node`, `X=1; …`, `env`, `export`), and no `sudo`, `command`, `exec`, `eval`, `source` or `alias`.
  - *Imports from a list.* Python: `json`, `re`, `sys`, `os`, `os.path`, `pathlib`, `csv`, `collections`,
    `collections.abc`, `math`, `datetime`, `itertools`, `glob`, `hashlib`, `io`, `textwrap`, `shutil`, `functools`,
    `string`, `copy`, `difflib`, `base64`, `uuid`, `time`, `argparse`, `ast`, each import a whole statement
    `import A[ as x][, …]` or `from A import names|*` (an `import` that is anything else disqualifies: relative, continued
    over lines, inside a string). Node: every `require` is `require('[node:]fs|fs/promises|path|util|crypto')` with the name
    as a literal, and every `import`, `import(…)` and `from` names one of the same. PHP: no `include`, `require`,
    `include_once`, `require_once` or `dl(`.
  - *PHP calls from a list.* Every call names a function or construct on the list by its literal name: control words,
    `isset`, `empty`, `unset`, `echo`, `print`, `exit`, `die`, the `var_dump`/`print_r`/`var_export`, `json_*`, string,
    array (sorting without a callback), math, hash, encoding and date functions, and the file functions `file_get_contents`,
    `file_put_contents`, `file`, `readfile`, `fopen`/`fwrite`/`fread`/`fgets`/`fclose`, `unlink`, `rename`, `copy`,
    `mkdir`, `rmdir`, `touch`, `chmod`, `scandir`, `glob` and the `is_*`/`file*` checks. A function that opens a path takes
    it as one plain literal with no scheme (`file_get_contents('x.json')`; never `"ht" . "tp://…"` or a variable). Not
    on the list, so the call owes a review: a variable or computed function (`$f(`, `$a[0](`, `"name"(`, a call on a
    call's result), a callback by name (`call_user_func`, `array_map`, `usort`, `preg_replace_callback`), `->`, `::`,
    `new`, `://` anywhere in the code, a double-quoted string with `$` in it, a heredoc, and a function the code defines.
  - *Never the gate's ledger:* code, or a line, that names `.orchestrator-run` in any letter case, or a pattern that may
    expand to it (`.orch*`, `.orch?strator-run`, `{.orchestrator-run,x}`, `.*`), never keeps a review (and is refused, below).
  - *No word that loads or starts what the line does not show,* read as text with case folded on the whole line:
    `daemon…`, `ctypes`, `fiddle`, `ffi`, `dlopen`, `getattr`, `importlib`, `__import__`, `mail` (not `email`), `cluster`,
    `worker_threads`, `worker`, `inspector`, `mainModule`, `process.binding`, and `eval(` or `compile(` called by its bare
    name (`re.compile(` and `ast.literal_eval(` are fine); in Python code also a dunder (`__class__`), a private attribute
    (`._x`), `vars(`, `globals(`, `locals(`, `setattr(`, `help`, `breakpoint`, `Formatter`, `get_field`, `modules`, `import_module`, `sys.path` and
    `path.insert(`/`append(`/`extend(`; in Node code `eval`, `Function`, `constructor`, `globalThis`, `getBuiltinModule`,
    `createRequire`, `fetch`; in PHP code a name with `socket`, `sockopen` or `_connect` in it and the `imap_`, `ftp_`,
    `ssh2_` and `ldap_` functions. Code with a character outside printable ASCII does not qualify (Python folds
    look-alike letters into names).
  - *The rest, as before:* every other command on the line a `cd` or one that reads (`| head`, `cat x |`). No lone `&`
    anywhere, quoted or not (`&&`, `2>&1`, `&>` and `|&` are not one), and no word that starts a process, read as text
    with case folded on the line and its code: `nohup`, `setsid`, `disown`, `coproc`, `subprocess`, `popen`, `fork`,
    `spawn`, `exec`, `system`, `shell_exec`, `passthru`, `proc_open`, `child_process`, `thread`, `multiprocessing`,
    `pcntl`, backticks, `$(…)`, a pipe opened as a file. Not a call that reaches past the work tree (below, and a
    `/dev/tcp` redirect), releases, runs in the background (`run_in_background`), has no call id, or comes from a reviewer
    (a reviewer's call has terms of its own, below).
- **How.** The call's Pre marks the change as any script run does. When the call qualifies and the run was clean before
  it (nothing changed and no writing subagent started, or its review passed), the gate also takes a snapshot of the git
  work trees and keeps one slot with the review state from before the call. That call's own Post, when it succeeded, came
  back in the foreground and carries the same call id, takes the snapshot again: identical files and a git index that differs from
  them nowhere it did not before (so a file staged as it stands is no change, and a `git update-index` that gives the index
  other content or another mode is one) put the review back (the
  hook says the files are unchanged, and the close's history row carries `review_kept_by: "snapshot"`); different files
  leave the change, and the next refusal names the first differing file. When only prose files differ, by a positive
  list (a `README*` or `CHANGELOG*` anywhere, Markdown under the project's `docs/`), each there before and after with
  its mode unchanged, it says so and has the agent recommend skipping as it asks; nothing is skipped without the user's
  answer. Any other file gives no such hint: `requirements.txt`, `CMakeLists.txt`, a policy or a `SKILL.md` is read by
  a program, and a `chmod` is no text change.
- **What drops the slot.** Any other change, a second script call before the first ended, and a reviewer's executed
  check. A Post that never comes, a failed call, a call moved to the background (`backgroundTaskId`) and the end of
  another call leave the change. The end of every script call that does not put the review back is a change again, so a
  reviewer that started or checked while it ran does not answer for it. There is no new refusal: every refusal is the
  ordinary "owes review", settled by a reviewer's executed check or the user's waiver.
- **A reviewer's own call.** A reviewer often tests in a scratch copy named by a variable (`$S/x`) or by a path its code
  computes. The gate cannot place such a write, so the call is a change of the reviewer's at its start, and its end may
  take that back. The invariant: **a change noted from a reviewer's call is taken back only when the gate observed, over
  the reviewed work trees, a state before that call equal to the state after it ended.** Any shell line of a reviewer
  is asked, an interpreter on it or not (`rsync`, `rm`, a redirect), unless it is a change on another ground: a write the
  gate places in the project (even with the bytes put back), an edit tool, a word that may name the gate's ledger, a
  command left running (`&`, `coproc`, `run_in_background`, `backgroundTaskId`), or a line past the size limit. The
  run need not be clean. The end that counts is the call's own, passed and in the foreground, with no other change and no
  reviewer start, end or check noted since the call began. The review state is then as it was before the call, and
  the call counts as the check it would have been. A repository of its own in a scratch directory is not one of the
  reviewed work trees. The files and the index from before the reviewer's first such call are kept until it stops, and
  compared with the snapshot its stop takes: when they differ (a detached child wrote after the call's end), or the stop
  has no snapshot, the change stands as that reviewer's. A change noted from anyone in between drops what was kept: it
  owes a review already. After the stop, the close's own comparison with the reviewed files covers a later write; it does not
  compare the index. A plain `git add` of files as they stand is no change at the call's end, at the stop or at the close.
  While such a reviewer runs, any other change of the index is its change: unstaging, `git add -N`, partial staging, staging
  a log or an ignored file (except a `.env*` outside ignored directories), staging under a clean filter, LFS or line-ending
  conversion, or with `core.fileMode=false` and another executable bit, and any staging where over 1,000 paths differ between
  the index and the work tree (a converted, ignored or log file differs at the close too). The run's own ledger paths are
  left out of the comparison of the index. Not seen: the index flags
  `assume-unchanged` and `skip-worktree`, one stage of a conflict taken out by hand, and a file absent under a sparse checkout
  taken out of the index. A build output, a `git config` or another session's write to a file that is not ignored is its
  change too, because the gate cannot tell who wrote it: do such work before the review or after the reviewer's stop.
  Limits: an ignored directory is not read, nor is a repository reached only by a computed path; a check that
  fails stays a change; two reviewers' calls that overlap both stay changes; a harness that sends no end with
  the call's id never takes a change back. Known gaps: a late write is not seen where the harness sends no reviewer stop,
  or when the run is closed while the reviewer still runs; of two reviewers running at once, a write between the first
  one's stop and the second one's is taken into the second one's snapshot; at the stop, an ignored file other than
  `.env*` is not compared.
- **What reaches past the work tree.** No file shows it, so the main thread's or an implementer's inline code with it never qualifies: `git push`, `npm publish`, a deploy or a
  migration (`flask db upgrade`, `dotnet ef database update`, `python -m alembic`, `artisan tinker`), `ssh`, `scp`,
  `kubectl`, `docker exec`, `docker push`, a database client or restore (`psql`, `pg_restore`, `mongorestore`), `rsync`
  to a remote, `aws` and `gh` commands that change something, a production deploy with `vercel`, `twine upload`, a `curl`/`wget` that sends
  or writes; in code on the line, a process, the network (`fetch(`, `urllib`, `requests`, an HTTP client, a socket), a
  database (`PDO`, `mysqli`, a driver or an ORM) or a removed directory tree (`shutil.rmtree`).
- **What is read.** Per work tree: tracked and untracked files, individually ignored files (`.env`), executable bits,
  assume-unchanged and skip-worktree files, `.git/config`, `.git/info/exclude`, `.git/info/attributes`, the hooks, and
  for every repository kept under `.git/modules` (nested ones and names with slashes too) its `config`, `info/attributes`,
  `info/exclude` and hooks, up to 2000 entries and 12 levels (past them, no snapshot). A symlink in the tree, or a hook
  or configuration that is one, that resolves outside every root read (and outside the repository's git directory) leaves
  no snapshot: what it points to may change unseen. Only the root's own `.orchestrator-run`, and the project's when the
  project is a directory of the root, is left out: a `.orchestrator-run` deeper in the tree (`src/.orchestrator-run/x.mjs`)
  is read like any other file. The reading runs nothing the
  repository configures: every filter driver git knows for the tree (the `filter.*` keys of `git config`, whatever file or
  variable sets them) is turned off for it (`-c filter.<name>.clean= -c filter.<name>.process= -c
  filter.<name>.required=false`) and files are hashed as they are, with no filter (`hash-object`); a driver whose name has an `=` in it, a listing that fails, or a nested
  repository with a checked-out repository of its own leaves no snapshot. Roots are the project, the
  trees the run wrote into and those the line names by an absolute or `..` path. A project that is a subdirectory of a
  repository is read as that whole repository. Only hashes and paths are stored, and nothing is written into the
  repository. No snapshot (no git, a dirty nested repository, more than 20000 files, git failing or slower than the hook
  allows, a line naming more than 40 paths or 6 work trees) leaves the change. The hook allows 1.5 s of wall time: on a
  machine too busy to read the files in that time, harmless inline code after a passed review asks for one more review.
- **Limits.** Ignored directories (`dist/`, `node_modules/`) are not read. A write to a path the code computes outside the
  roots read is not seen. A project file that shadows a standard-library module is loaded in its place and runs unread:
  `python3 -c` looks in the directory it stands in first, so `import csv` beside a `csv.py` runs that file. The lists
  read text: code that builds a name from pieces to reach a call none of them shows (a computed member in JavaScript) is
  not recognised (PHP calls only listed names, so a variable function there owes a review), nor is what the interpreter loads from the environment the session
  already has (`PYTHONPATH`, `NODE_OPTIONS`, a `php.ini`). `DEPLOY`, `INCIDENT` and `OPS` runs keep no snapshot, and a
  DEPLOY run's passed test is voided by any script run whatever the files say.

### The gate's state files

The invariant:

> The gate refuses a command when its static reading shows a destructive action that can reach `.orchestrator-run`. Any other change to the session's gate state not made by the gate's own writer is detected at the next hook. On detection the gate withdraws the review proof and blocks close. It never grants anything. Limit: a command that deletes or rewrites both the state and the out-of-tree seal with arbitrary code is not prevented.

**The seal.** Each write of a session's state (`.orchestrator-run/sessions/<session>.json`) by the gate's own writers
(the hooks, and the package command that records a prompt's kind) goes through a seal kept outside the project, in the
install's state root: `<state root>/session-seals/<hash of the project's real path>/<session file>`. It holds HMACs, keyed
with the install's `signal-key`, of the state before and after the write, and a copy of what the gate wrote. It is
written before the state and again after it, so once a write is done only its text is accepted: writing an older state
back (a passed review) is a rewrite. At its next hook the gate compares the file with its seal. A file rewritten or removed
by anything else is replaced by the gate's own copy, with the review proof withdrawn (`run.tampered`: `rewritten` or
`removed`); `run close` is refused, says why, and a new reviewer started after that point clears it. When the rewritten
file still reads as this session's state, an older install of the gate may be writing beside this one (a plugin and a CLI
install of different versions): the refusal says to update it and restart the session. Nothing here fires on ordinary
work: a session with no seal yet (a session from before this version, a test that writes state before any hook) is
adopted as it is; a state root that cannot be written, or no key, leaves the session unsealed (fail open); each project
has its own seals, so the same session id in another project is another seal; the session's end removes the seal before
the state. A seal that cannot be removed then keeps the state as well, so the next session of that id adopts it rather
than read a removal. A seal that cannot be written is tried once more with its folder's mode given back, then removed; one
that can be neither written nor removed stays, and the next hook reads the state as rewritten (a refusal, never a pass).
The state root itself (the seals, the key) is the gate's state as much as the ledger: file tools and shell writes into it
are refused, in-place edits of a seal (`sed -i`, `perl -pi`, `ruby -i`) included, and reading it is not, except the key.

**The no-run hold grammar.** With no run open, a shell line passes only when the fixed grammar of
`lib/hold-grammar.mjs` parses all of it, so every word is a literal, every program is on the list, and every path the
line names resolves, symlinks followed, to a place that neither is, lies inside, nor contains the state root. One
predicate decides it (`holdVerdict`), for the first work call of a prompt and every later one alike; no other exemption
(an `llm-orchestrator` call, a skill read, a read-only line) opens a shell line on its own, so `cat $(echo sk); echo
llm-orchestrator` is refused like `cat $(echo sk)`. Windows sessions get no allowance: every shell line but one that
opens a run with the orchestrator's CLI is refused until a run is open.

The words. The whole line is refused on a newline other than one that ends a command or a heredoc body line, a NUL or a
`\r`, a character outside ASCII, a line longer than 1500 characters (heredoc bodies aside, at most 20000), and any of
these unquoted: `$`, a backtick, `\`, `(`, `)`, `{`, `}`, `[`, `]`, `<` (but a heredoc), `>` (but the redirects below),
`!`, `#`, a single `&`, `*`, `?`, a word that starts with `=` or `^`, and `~` other than alone or before `/` (no `~user`,
`~+`, `~-`). An unquoted word holds only letters, digits and `_ @ % + = , . : / -`. Single quotes are literal (no newline
inside); double quotes may hold neither `$` nor a backtick (`\$`, `\"`, `\\` and `` \` `` are literal). Joined pieces
(`a'b'"c"`) are one word. `^` and `~` inside a word are allowed only in a git revision (`HEAD~2`, `main^`). Commands are
joined by `&&`, `||`, `;`, `|` and a newline, at most 12. Redirects: `2>&1`, `>/dev/null`, `2>/dev/null`, `> T` and
`>> T`; no input redirect, here-string, process substitution or `&`.

The programs. The first word is a bare name or an absolute path in `/usr/bin`, `/bin`, `/usr/local/bin` or
`/opt/homebrew/bin`; a leading `rtk` is set aside, and under it only `git`, `ls`, `read` (as `cat`) and `proxy` with a
listed program.

| Program | Allowed |
|---|---|
| `cat` | `-n -b -s -A -E -T -v`; path words |
| `head`, `tail` | `-N`, `-n N`, `-c N`; no `-f`/`-F`; path words |
| `wc` | `-l -w -c -m -L`; path words |
| `ls` | `-a -A -l -h -t -r -S -d -1 -F -p -s -G -c -u -U -k -n -i -T`; no `-R`, `-L`, `-@`; path words |
| `grep` | `-i -v -n -c -l -L -o -w -x -E -F -H -h -s -q -I -a`, `-A/-B/-C/-m N`, `-e PAT`, the long options include, exclude, exclude-dir, color and binary-files (each written with `=`); no `-f`, `-P`, `-R`, `-S`; the first other word is the pattern, the rest are paths |
| `grep -r` | only when each start passes the path test (no path is `.`), and not while the key has a hard link |
| `find` | start paths (none is `.`), then only `-name -iname -path -ipath -type -maxdepth -mindepth -mtime -mmin -atime -size -newer -print -print0 -empty -not -o -a`; no `-exec`, `-ok`, `-delete`, `-fprint*`, `-fls`, `-L`, `-follow` |
| `sed` | `-n` with only `N,Mp` forms joined by `;`, or one `s` command (delimiter `/`, `#`, `,` or `\|`, flags `g I i` and digits); `-E`/`-r`; no `-i`, `-f`, `-s`, no `e` or `w` |
| `sort` | `-r -n -u -f -k -b -V`; no `-o`, `-T` |
| `uniq` | `-c -d -u`, stdin only |
| `cut` | `-d X`, `-f LIST`, `-c LIST` |
| `tr` | `-d -s -c`, at most two words |
| `echo`, `true`, `pwd`, `date`, `uname`, `whoami`, `sleep N` | no path use |
| `cd` | one literal existing folder, followed for later relative paths; refused on a line with `\|\|` or inside a pipeline. No `..` in a `cd` word or in any word after a `cd` on the line: the shell's `cd` is logical (`cd lk/..` lands beside the link `lk`), the path test physical |
| `git` | globals `-p` and `-P`, and the long options no-pager and no-optional-locks, only (never `-C`, `-c`, or the git-dir, work-tree and exec-path options); `status`, `log`/`show`/`diff` with output flags (never the output, no-index, ext-diff or textconv options), `branch` with list flags, `remote [-v]`, `rev-parse`, `rev-list`, `merge-base`, `describe`, `tag -l`, `ls-files`, `shortlog -sn`, `stash list`, `grep` (not with no-index); pathspecs only after `--`; the repository's root must keep clear of the state root. Long options are named here without their dashes |
| orchestrator CLI | the CLI run as `node "<abs>/llm-orchestrator.mjs"` (this package's own CLI as the hook prints it, or a copy an [install root](#orchestrator-install-roots) vouches for), by its bare name, or as an absolute `.mjs` path, each followed by literal arguments, path-like ones through the path test; one optional `LLM_ORCHESTRATOR_SESSION=<id>` in front (or `export`ed), no other variable |

<a id="orchestrator-install-roots"></a>**Install roots.** A copy of the CLI runs with no run open only when its real path (links followed) lies in a place an
installer writes to, and its package.json names `llm-orchestrator`. Only the orchestrator's own layouts count, never a
user's other skills or plugins: `plugins/cache/<marketplace>/llm-orchestrator` and `skills/orchestrate-core`,
`skills/llm-orchestrator`, `skills/orchestrate` of `~/.claude` and `~/.codex` (also under `CLAUDE_CONFIG_DIR` and
`CODEX_HOME`); in `opencode` and `kilo` under `~/.config` (also under `XDG_CONFIG_HOME`) those three `skills` folders,
`plugin/llm-orchestrator`, `plugins/llm-orchestrator`, the flow plugin `plugin(s)/orchestrate-flow.js` and
`node_modules/llm-orchestrator`; the three skill folders in `~/.agents/skills` and `~/.kilo/skills`; or exactly
`<folder>/node_modules/llm-orchestrator/bin/llm-orchestrator.mjs` where the folder is the global one of the running node, of
`/opt/homebrew`, `/usr/local`, `/usr` or Linuxbrew, of an nvm, fnm or volta node, of pnpm or bun, or one `~/.npm/_npx/<hash>`. A variable
that is relative, or is the home directory, the project or a folder above either, is ignored; one that names a folder not
there yet is placed by the part of its path that exists, as the default folders are, so it is a root before it exists. A
session may stand above an install root (the home directory); one that stands in the folder that holds the layout
(`plugins`, `skills`, …) or below is refused. Every other copy is refused on purpose, because the session could have
written it: a project's `node_modules`, a git checkout, a temp directory, a user's own skill. That includes a copy put by
`install --skills-root <custom>` in a folder outside every listed layout: the hold refuses it (run the CLI with a run
open, or install to a listed folder). A harness folder whose real place lies inside the project (`~/.claude` linked into
it) is the project's, not a root, unless the project holds the home directory.

The same list is the one no tool call writes into (`install_root_write`): a write in a layout, or at a folder above one
below home (`~/.claude/skills`, `~/.claude/plugins/cache/<marketplace>`; a move or a link there replaces the layout whole),
is refused, with or without a run; a user's own skills and plugins stay writable. The refusal of a write to a folder
above a root, such as a new file directly in `~/.claude/skills`, is intended: that folder holds the layout, and the deny
text names the install root it protects. Known gaps, each a reproducer in
`tests/hold-install-roots.test.mjs`, run as todo: `git clone` into a root, `npm i -g <local>`, inline code with a computed
path (G1-G3); a hard link to a root's file made elsewhere and then written there (G4); `rsync`, `tar -C`, `install -D`,
`ditto`, `unzip -d`, `dd of=` and `git -C <root> checkout` (G5); a path whose `..` follows a link, read as written but
written through the link (G6); the installer routes `npx <local .tgz>` and `claude plugin marketplace add <local dir>`
followed by `claude plugin install`, with a run open (G1/G2 variants: a child process the hook never sees writes the
root). Closing all of them needs a content digest of the installed copy on the trust side, which is not done.

Never in the grammar: Python and every other interpreter, `node` (but the orchestrator CLI form), npm, pnpm and test
runners, `awk`, `jq`, `xargs`, `ssh`, `curl`, `docker`, `gh`, `ps`, `pgrep`, `command`, loops, `if`, `source`, `.`,
`export` (but the session prefix), `env`, `timeout`, `nice`, `time`, `bash -n`, `tee`, `dd`, `ln`, `cp`, `mv`, `rm`,
`touch`, `mkdir`, `printf`.

No path word is empty (`cat ""` names the folder the line stands in for some programs). The path test, one rule for every word that can name a place: each path word, each `cd` target, each redirect target, the
implicit `.` of a path-less `grep -r` or `find`, and any other word that names a file that exists (`--file=sk`, a pattern,
an option's value). A leading `~` is the hook's HOME; a relative word is read from where the line stands, every place a
`cd` on it may have left it; each existing part is resolved by the file system (a `..` from the real folder reached, a
dangling link to where it points), the rest appended as written; the result is compared, letter case folded, with the
state root and its real path. Refused when it is the state root, lies inside it, or contains it (`~`, `~/.local`, `/`);
when it is the key by another name (the same device and inode: a hard link); and anything under `/proc`, `/sys` or
`/dev` but `/dev/null`.

Writes are only redirects of these programs and the heredoc `cat > T <<'TAG'` or `cat >> T <<"TAG"` (a quoted
delimiter, no `<<-`; the terminator must be there; the body is data, and the lines after the terminator are read as
grammar lines). A target is `/dev/null`; a literal path whose real place is in a temp directory (`/tmp`, `/var/tmp`,
`/var/folders`, under `/private` too), outside the project and the harness's folders, a target that is itself a link
resolving into one; or, on Claude Code, a literal path in `~/.claude/projects/<project>/memory/` with no `..`, link or hard
link on the way. Every target passes the path test too, so a redirect into the key under the state root is refused even
when HOME lies in a temp directory. `cd ~/.claude/projects/<p> && cat >> memory/x.md <<'EOF'` … `EOF`, then `tail -c
120 memory/x.md`, runs.

The refusal says which shapes run with no run open (read-only git, `ls`, `cat`/`head`/`tail`/`wc`, `grep`, `find`, the
filters, scratch and memory writes), that anything else needs a run, and gives the commands that open one:
`llm-orchestrator run start --light --type <TYPE>` for a single-part task that is not a new feature, `run start --type <TYPE> --shards <n>`, or
`run start --trivial "<reason>"`. Every command the gate prints for the model parses under the grammar, so it cannot hold
itself out. Known limits: a repository's own git config can run code on a read-only git command (`core.fsmonitor`, a
`textconv` driver, an alias the line does not name); `PATH` may put another program in front of a listed name; and
another process may swap a file or link between the check and the read.

**The key is never read.** `<state root>/signal-key` keys every seal, so whoever holds it can write a state the gate
accepts. With no run open, the no-run hold grammar above is the guarantee for shell lines: a line it takes cannot name the
key, the state root or a folder above it, and the reading below does not refuse such a line a second time. With a run
open, and for the Read, Grep and Glob tools at any time, the gate reads each call for the key on a best-effort basis
(`readsSignalKey`), and that reading can be got round: a substitution, a variable, or a recursive read such as `grep -r
x ~` can still reach the key there. What follows describes that best-effort reading. Other known gaps of it: a path that inline code computes
(`os.path.join`, joined strings); zsh's glob groups and qualifiers (`(s|x)ignal-key`, `*(.)`), its `^` and `~` operators
and its `<->` number ranges; and bash's extglob (`@(s)ignal-key`). A read of the key it finds is
refused, from the main thread and from subagents, with its own reason: the Read tool;
the Grep tool on the key, on the state root or on a folder above the root and below the home directory (never the home
directory itself); the Glob tool whose pattern, from its path, may match the key (`signal*` or `**/*` in the root); a shell
word that may expand to it from where its command stands (`~`, `~+`, `$HOME`, `$LLM_ORCHESTRATOR_STATE` and
`$XDG_STATE_HOME` put in place, the line's own `cd`, `pushd` and `popd` followed), a literal path or a pattern matched
segment by segment (`…/signal*`, `…/s?gnal-key`, `…/*`, `…/[s]ignal-key`, `cd <root> && cat *`). A bracket is never
read inside: a `[` is either a plain `[`, or any one character followed by a jump to just after any later `]` at least two
places on. So every bracket stands for any one character, whatever it holds: a range in either order, a negation, a class
(`[[:alpha:]]`), a quoted dash or `]`, and a `/` (zsh keeps a `/` inside a bracket as a member: `[s/a]ignal-key`, and a
`/../` there is not folded away). `[!]ignal-key`, `[x-z]ignal-key` and `signal-k[e]y` are key reads; `[x-z]ignal-keyz`
is not (one letter too many). A bracket takes a `/` only where a `*` does (find's `-path`, a `**` pattern), and not a
leading dot unless a `*` would. A pattern too long to match in the time allowed is read as one that may name the key.
Letter case does not count, on every platform, since a case-insensitive volume opens `SIGNAL-KEY` as the key: a path, a
pattern or a filter is compared with the key and with the folders above it after the case of both is folded (`SIGNAL-KEY`,
`S*-KEY`, `~/.LOCAL/State/Portable-Orchestrator/signal-key`, a `cd` into that folder, `grep -r x ~/.LOCAL/state`, the
Read, Grep and Glob tools on such a path). The comparison of names never asks the file system; links are followed
besides it. Every word of a shell line is also tested where it really
leads: with no wildcard, the whole path resolved by the file system, a raw `..` read on the real folder before anything
is collapsed (`cat <project>/lk/../portable-orchestrator/signal-key` with `lk` a link to the state root, `cat sk` with `sk`
a link to the key); with a wildcard, the literal folder before the first segment with `*`, `?` or `[` resolved the same
way (`cat <project>/lk/s*`, `cat <project>/lk2/s*` through a link to a link), and for that segment the real target of
each link in that folder, at most 200 entries read (`cat <project>/l*/signal-key`). Limits: a link reached only at a
deeper wildcard level (`cat <project>/*/*/signal-key` where the second level is a link) is not followed, and a link
swapped between the check and the read is not seen. For the same reason find's `-name`
and `-path` are read as `-iname` and `-ipath`, and an rg glob without case as well. So a
list comprehension such as `[json.loads(l) for l in open('results-n1.jsonl')]` in a quoted pattern is not taken for the key
from a folder as deep as the state root), a redirect from it
(`base64 < …/signal-key`), and its absolute path anywhere on the line, inline code included (`cat`, `head`, `xxd`,
`openssl dgst -hmac … <key>`, `cp <key> …`, `python3 -c "open('…/signal-key')"`); and a command that reads a whole tree
(`grep -r`, `rg`, `ag`, `cp -r`, `scp -r`, `tar`, `zip -r`, `7z`, `rsync`, `diff -r`, `find … -exec`) handed the root or a
folder above it and below the home directory, or run from one with no folder named, with a reason of its own that names
the state root and the ways on: name subfolders that do not hold it, or ask the user to run it in their own terminal. No
exclude option or filter makes such a read allowed, in any spelling. A recursive read from any folder above the state root,
the home directory and `/` included, whose include filter may match the key is refused too (grep's include option given
`signal-key` from `~`, `rg -g '*-key' x ~`, `find ~ -name signal-key -exec cat {} +`, find's `-path`, `-ipath`,
`-wholename` and `-iwholename` matched against the key's path as find prints it from that folder, `find ~ -path '*/signal-key'
-exec cat {} +`); find's `-regex` and `-iregex` from such a folder are refused whatever they say. Since a bracket stands for
any one character, such a filter with a bracket that may cover a letter of the key's name is refused from the home
directory or `/` as well: `find ~ -name '[A-Z]*' -exec cat {} +`, `rg -g '[0-9]*' x ~`, `find ~ -name '*[0-9]' -exec cat {} +`.
`find ~ -name '[a-z]*.js'` and `'*.[ch]'` stay allowed: they cannot end in `-key`. An option's value
after `=` is read as the word it names (du's or wc's files0-from option given the key from the root), a filter's pattern
(include, exclude, glob) excepted. `ls` of the root (`ls <root>/*` too), `echo` of a pattern, `du -sh` of the root, and
`cat` of a seal or of another state file stay reads like any other; a names-only program (`ls`, `stat`, `du`, `echo`,
`printf`, `realpath`, …) reads its words as names only while what it prints goes to no pipe or file and it reads no
redirect (`ls <root>/signal* | xargs cat` is refused, and so is du reading its list of names from `- < signal-key`), and
`du` with its files0-from or exclude-from option, or `-X`, reads the file it names. No step of the flow needs it. If the key must change, the user removes the file in their own terminal; the gate makes a
new one at its next hook, and the open sessions start unsealed.

**Odd state never fails open.** Every read of a session's state, of a seal and of the key looks at the entry first (lstat)
and opens it without following a link and without blocking, so a FIFO never makes a hook wait. Before anything reads the
state, each writer (the hooks and the prompt-kind command) and each unlocked look at it put the entry and its `sessions`
folder back in a shape the gate can use: while a seal stands, the `.orchestrator-run` folder and then its `sessions` (looked
at again once the folder above is open) left mode 000 get their owner's permissions back, a file, FIFO or symlink in their
place is removed, and then, under the session lock (a hook that holds it is waited for, and an entry it put back in the
meantime is left alone), the session's entry is removed when it is still a directory, a FIFO, a symlink or a file the gate
cannot read, and always when a folder above it was closed (`chmod 000 .orchestrator-run` as much as `chmod 000
.orchestrator-run/sessions`), unless the lock's holder restored it in the meantime (the seal, read again under the lock, has
moved on since and names the entry's text as its `next`; the entry that stood while the folder was closed is never kept):
the next read finds it removed and restores the sealed copy, the review withdrawn and the
close refused with the tampered line, until a new reviewer. The session lock is taken over at once when it is not a
directory the gate can enter (a file, a FIFO or a symlink in its place, a folder left mode 000), or when its `owner` is not
a regular file. A lock with no owner yet (its maker is between the `mkdir` and the owner write) is taken over only once
the waiter has itself seen it ownerless for 250 ms, whatever the folder's mtime reads; a lock whose owner write fails (a
process umask that leaves the folder unwritable) is given its mode back and written again, and when that fails too it is
released and the call ends as a locked one, never working under a lock that names no owner. With no seal to restore from (no key, or
a session from before this version), a state entry or folder that is there but cannot be read refuses a `run close` with a
reason of its own (put it back, then start the run again); any other call goes on as before. The `.orchestrator-run`
folder itself is put back the same way. A close is also refused, with a reason that says to run it again, when another
handler held the session lock for the whole wait, or when the state cannot be read at all: a lock that cannot be taken
never lets it through. Every other file of the ledger and of the state root, read by the gate or by a package command
(`todo.json`, `history.jsonl`, the dispatch ledger, `decisions.jsonl`, `impact.json`, `profile.json`, the prompts, the
request, the proposal, `run-task`, the writes log, a lock's `owner`), is read the same way: never through a FIFO or a
link, so a FIFO planted there makes nothing wait. A transcript the harness names, and the project's instruction, MCP and
done files, are read only when they are regular files (a link to one is followed). A tool-use rule a command makes due
(a dependency install, a code search) is read as the shell runs the words too: `n''pm install x` makes the docs rule due.

No tool writes the files the gate and the package commands keep in `.orchestrator-run/`, on any thread, with or without
a run: `sessions/`, every `*.jsonl`, `tool-skips.json`, `impact.json`, `profile.json`, `profile-announced.json`,
`todo.json` (with its `todo.json.bad*` and `todo.json.unreadable-*` copies and `todo.next`), `prompts-*.json`, `request-*.md`, `proposal-*.md`,
`run-task` and each session's `run-task-<key>`. Every name is read under every literal spelling: any letter case
(`.Orchestrator-Run`), and a pattern the shell, `find` or a library expands (`.orch*`, `.orch?strator-run`,
`.orchestrator-run/*.json`, `.orchestrator-run/sess*`, `{.orchestrator-run,tmp}`), read per path segment. Edit tools, patches, and shell or code writes whose target the line names are refused, including `truncate`,
`dd of=`, `ln`, `install`, `rsync`, `unlink`, `shred`, `tee`, `chmod`, `chown`, `chgrp`, `chattr`, `chflags`, an in-place
`sed -i`, `perl -pi` or `ruby -i`, and `mkfifo` or `mknod` in a file's place. A line that
removes or replaces the whole directory is refused too: `rm`, `rmdir` or `mv` of `.orchestrator-run`, a copy over it
(`cp`, `ln`, `install`, `rsync`, with rsync's delete option into it and its remove-source-files option from it), `tar` with
its remove-files option, `zip -m`, `git stash -a` in either spelling (and `-u` when the ledger is not kept out of git), `git checkout` or `git restore` of it, a
forced `git clean` of ignored files (`-x`, `-X`) that reaches it (`git clean -fdX .Orchestrator-Run`; only the exact
`-e .orchestrator-run` excludes it), and the same commands handed to a process by inline code (`os.system('rm -rf
.orch*')`, `subprocess.run([...])`, under an alias too: `import subprocess as sp`). A line is read the same way where it
hands a command on, up to three levels deep: the `-c` script of `sh`, `bash`, `zsh`, `dash` or `ksh`, an `eval`, the
command `xargs` runs with the words an `echo`, a `printf` or a heredoc feeds it (`-I` replacements too), each `-exec` of a
`find`, an ssh `-o RemoteCommand`, `ProxyCommand` or `LocalCommand`, and a command word that is a brace expansion
(`{rm,-rf,.orchestrator-run}`), the body of a `trap` (any signal), and the applet a `busybox` or `toybox` runs. A word is
read as the shell runs it, its quotes and backslashes removed: `r''m`, `r""m`, `r\m`, `'rm'`, `c''d`, `py''thon3` and the
CLI's own name split the same way are read as the bare spelling by every prefilter of the line, the hook's own PostToolUse
check in `bin/gate.mjs` included. `$'…'` (ANSI-C quoting) is decoded as bash decodes it, by the prefilters and the full
reading alike: `$'r\x6d' -rf .orchestrator-run` is `rm`, a NUL ends the word (`$'rm\0x'` is `rm`), a `$'` inside quotes
or a comment opens no such word (the prefilters read the line with every `$'` decoded and with only those outside quotes and
comments decoded, so `echo "$'"; $'\x72m' -rf .orchestrator-run` is `rm` to them as to the full reading), and a decoded word runs
nothing, so a read-only line spelled with it (`cut -d $'\t' -f1 x.tsv`, `printf $'a\tb\n'`, `grep -rn $'\t' src`) keeps
a passed review like any other read. `$@`, `$*`, `${@}` and `${*}` glued to other text expand to nothing in the hook's
shell (it has no positional parameters) and are read so: `r$@m -rf .orchestrator-run` and `rm -rf .orchestrator$@-run` are
refused; one standing alone (`echo "$@"`) stays as written, and as the command word it is nothing, so the next word runs
(`"$@" rm -rf .orchestrator-run` is refused, `"$@" llm-orchestrator run close` is a close and `"$@" git push` a release).
Positional parameters given by `set`, a function or `bash -c` arguments are computed values and are not read; the seal
answers. A command word that holds a brace expansion with text glued to
it runs the words it expands to (`r{m,}` is `rm r`, `{r,}m` is `rm m`, `m{v,}` is `mv m`), and each later word it makes is
read as the command too (`{,r}m x` is `m rm x`), so those spellings of `rm`, `mv` or `chmod` on the ledger are refused,
while `l{s,} .orchestrator-run` or `ca{t,} …` only read. The line's own bindings are put in
place: a `for NAME in WORD…` loop variable stands for each word (a loop opened in another's body, `do for b in …`, too), a
`while read NAME` variable for what the line feeds it (a here-string, an `echo` or `printf` piped in, a heredoc), and a
link `ln` makes on the line for its target, so `for d in .orchestrator-run; do rm -rf $d; done`,
`echo .orchestrator-run | while read f; do rm -rf "$f"; done` and `ln -s .orchestrator-run L && rm -rf L/` are refused (a
plain `rm L` removes only the link and is read so). A variable the line binds to no value it shows (`read f < list`,
`while read f; do …; done < list`) keeps its command: a word that names the ledger once the variable reads as `*` takes
`*` there (`rm -rf .orchestrator-run/$f`, `mv .orchestrator-run/sessions/$f x` are refused), and the rest of the command
is read as written (`read f < list; rm -rf .orchestrator-run $f` is refused). A command whose loop values make more than
16 forms is read in the first 16 and, besides, once per value that may name the ledger, that value in its variable's place
and `*` in every other's (`for a in … .orchestrator-run; do for b in … sessions; do rm -rf $a/$b; done; done` is refused;
the same loop over other paths, or one that only echoes, is not). `~+` is where
the line stands (`find ~+ -delete`). Brace sequences (`{1..5}`, `{a..e}`) are expanded; an expansion too
large to list is refused only when, its braces read as wildcards, it may still name the ledger (`echo {1..500}` is not),
and so is a line whose command words expand to more than 256 commands.
The line's own directory moves are followed, as the shell makes them: `cd` with its options (`-L`, `-P`, `-e`, `-@`, `--`),
behind `builtin` or `command` (`command -p cd`; `command -v cd` only prints), `pushd` (a directory, or none: the top two
swap) and `popd`, and `cd -` back to the place before. So `cd .orchestrator-run && rm -rf sessions`,
`pushd .orchestrator-run; rm -r sessions` and `cd -P -- .orchestrator-run && chmod 000 sessions` are refused as the direct
spelling is, while `pushd .orchestrator-run && ls && popd && rm tmp.txt` and `pushd -n .orchestrator-run && rm x` are not. A
rotation of the directory stack (`pushd +1`, `popd -0`) loses where the line stands: what the rest of it writes is then an
unplaced change. A move ends with the subshell it was made in: `( … )`, `$( … )` and backticks, a pipeline command before
a `|`, and the list a lone `&` sends to the background, so `(cd .orchestrator-run && ls); rm -rf sessions` removes the
project's `sessions`, not the ledger's, and `(cd /tmp); rm src/a.mjs` is a change to the project. A pipeline's last command
moves the shell itself under zsh and not under bash: after `true | cd .orchestrator-run` the line is read from both places.
What a `$( … )` runs is read from every place the line stands in.

A `find` is refused when it can destroy one of the gate's files: a destructive action (`-delete`, or `-exec`/`-ok` of a
program that removes or changes files), on a start path that is the ledger or a directory above it, with no test that rules
the gate's files out. Its expression is tried on the gate's own file names: `-name` matches the base name, `-path` and
`-regex` the whole path, `-type` the kind, and `-prune` of a directory keeps `find` out of it except with `-depth` or
`-delete`, which turn it off. So `find . -path './dist/*' -delete`, `find build -name '*' -delete`,
`find . -name .orchestrator-run -prune -o -name "*.log" -delete` and
`find . -path '*/node_modules' -prune -o -name '*.ts' -exec grep -l foo {} +` pass, and `find . -name '*.json' -delete` or
`find . -mtime +7 -delete` are refused; the refusal names the fix (start below the project root, or rule the ledger out with
`-not -path './.orchestrator-run/*'`, or `-path ./.orchestrator-run -prune -o … -exec rm {} +`). A pattern refused inside
the ledger (`rm -f .orchestrator-run/*.md`) is refused because it may match the gate's own files: the refusal says to name
your own file exactly. A refused `git clean` says to add the exact name, quoted (`-e '.orchestrator-run'`). Interpreter code (`python`, `node`, `php`, `ruby`, `perl`,
inline with `-c`/`-e`/`-r`, in a heredoc, a here-string, or piped in by `echo`/`printf`) that names `.orchestrator-run`
by a literal word, in any letter case (`.Orchestrator-Run/…`) or as a pattern with a letter in it (`.orch*`), is refused
whatever it does with it (`os.remove`, `os.rename`, `shutil.copy`, `fs.unlinkSync`, `unlink(`, `open(…, 'w')`, a read):
a write is refused as a write to the state, any other naming as code that names the ledger. Read the state with `cat` or
`jq` instead. The directory ignores itself, so a plain `git clean -fd`
leaves it alone; add `-e .orchestrator-run` to a `git clean -fdx` (with `-X`, name the paths to clean instead). Reading
the files and the package commands that write them stay allowed, and a note of your own in that directory is not a state
file.

Only the user resets the ledger: they remove `.orchestrator-run` themselves, in their own terminal, with no session
working in the project. An agent never does; the refusal says so.

Limits of the static reading (the seal answers for each of them at the next hook): a write to a path a script computes
is not seen (`'.orchestrator-' + 'run/…'` in code is not the literal name, so it is not refused); a script file run from
disk is not read; what another program pipes into `xargs` or a shell is not known; in inline code a pattern made only of wildcards and dots (`.*`) is read as an expression, not
a path, and does not drop a kept review (only a word in a path position for the shell does); `touch` is not refused, since
it changes no content; `rm "$X"` on a variable the line never sets is not read (its value comes from outside the line),
and neither is `~-`; a value split across two loop variables (`$a$b` with `.orch` and `estrator-run`) past the 16 forms read
is not put together; what a program other than `echo`, `printf` or a heredoc pipes into a `while read` loop is not known;
a link made by an earlier line is not followed.

A hold on the run's changes (an unused mandatory tool, an undispatched plan) does not stop a file tool that writes outside
the project, such as a scratch file or a note, nor a shell line that only reads and prints and whose every redirect
writes outside the project and the harness's folders (`echo x > /tmp/scratch/out.txt`), with no script run on it. The
harness's own folders stay held, except the memory folder, however their names are cased (`~/.CLAUDE`), through a
symlink to them, and through a symlinked HOME: `~/.claude` and `$CLAUDE_CONFIG_DIR` (with Claude Code's settings file `~/.claude.json` and `$CLAUDE_CONFIG_DIR/.claude.json`, as those exact files), `~/.codex` and `$CODEX_HOME`,
`~/.agents`, `opencode` and `kilo` under `$XDG_CONFIG_HOME` (and under `~/.config`), `~/.kilo`, `~/.kilocode` and
`~/.opencode`, and in every directory above the project what OpenCode and Kilo read there (`opencode.json`,
`opencode.jsonc`, `kilo.json`, `kilo.jsonc`, `.opencode/`, `.kilo/`, `.kilocode/`: `~/opencode.json` included).
`~/.opencode.json` and `~/.config/opencode.json` are not held: no supported harness reads either. A variable is read as the harness reads it (absolute only); one that is the home directory, the project or a
directory above either is ignored. Claude Code's memory folder is the one under `$CLAUDE_CONFIG_DIR` when that is set.

### Uninstall

```sh
node bin/llm-orchestrator.mjs uninstall --project /path/to/app --harness codex
node bin/llm-orchestrator.mjs uninstall --project /path/to/app --harness codex --apply
```

Dry run first, then `--apply`. It removes only unchanged, package-owned files it installed — never a file a human has since edited, and never user tools or provider credentials. A hand-edited `AGENTS.md` span or command file is reported under `preserved`, left exactly as you wrote it, and the (now orphaned) manifest entry for it is dropped so a future reinstall treats it as fresh. Without `--harness` (and without `--skills-root`), every record the project has is removed, wherever its runtime is; when no record matches, uninstall says so and exits with status 1. The shared `orchestrate-core` runtime under `--skills-root` is removed with the last install that uses it: a record of a project folder that no longer exists does not count. It stays while another state root that installed it may still use it, or when it was there before this state root installed it and nothing says whose it is (a small `.installed-by.*` note inside it records this). `retained_shared_runtime` in the JSON output lists what stayed and `retained_runtime_reason` why.

## Using it from an already-installed project

Once a harness has the core installed and its skill catalog reloaded, nothing further is required from you: the harness's own bootstrap step (Codex's `AGENTS.md` sentence, Claude's `@AGENTS.md` import, or the native `/orchestrate`-style command) loads `orchestrate-core` on the **first prompt of the session**, before any planning happens. That load does three things in order:

1. **Bootstrap** — the entrypoint skill is discovered and read (this is itself the first of the 7 mandatory core tools).
2. **Mandatory check** — the remaining 6 core tools (`memory.recall`/`memory.checkpoint` via MemPalace, `communication.concise` via caveman, `shell.rtk`, `docs.current` via context7, `research.retrieve` via Exa) are checked for live evidence, not assumed present from a config file.
3. **Degraded rule** — for any of those that are missing, the orchestrator states the gap *first*, recommends the exact install command once, and only continues after an explicit user refusal — carrying a `degraded: <capability>` line on every plan, handoff and final report from then on for that session. It never falls back silently.

From there, the `/task` family (`/task`, `/task-plan`, `/task-status`, `/task-verify`, `/task-cancel`) and the `/incident-*` lifecycle commands are available in whatever native form the harness renders (see "Usage once installed" below). Cost-aware routing is available directly from the shell at any time:

```sh
node bin/llm-orchestrator.mjs route --task FEATURE --phase implementation --role backend-fixer --complexity MODERATE --harness claude
```

This resolves (task type, phase, role, risk, complexity, context size, harness) to a tier, thinking level, a ranked list of eligible models with a $/task estimate, the independent-review floor and the fan-out minimum — the same resolution the orchestrator uses internally, callable standalone for planning or auditing a routing decision. $/task is the Artificial Analysis benchmark cost of one benchmark task for that model and effort: a relative comparison between models, not the billed cost of a dispatch. A risk-area floor (for example auth or payments) can raise the price of a flow far more than the model choice does.

## Cost-aware routing (built in)

Routing is data, not prose: `registries/routing-matrix.json` encodes the W/S/X/F tiers, the T0–T5 thinking levels with their per-provider controls (`effort` on Claude, `reasoning_effort` on Codex, budget-only on Haiku), the `pairs` the router recognises with their per-ladder `pair_policy` (no seat, alternate effort, notes; no model is named), the `ladders` table (per ladder: its provider and the thinking-level column its effort reads from), default routing, the per-task-type flows (phase → pair → roles → gate), 21 risk-floor areas with implementation and independent-review floors, agent defaults, fan-out minimums (2 MODERATE / 3 COMPLEX / 4 CRITICAL), the target tier distribution and the quota degradation ladder. `models/top-models.json` is the one place every model lives; no other file names one except the harness bindings (`models/harness-models.json`) and the generated `models/model-thinking-data.json`. The seat of a pair is derived from it (`lib/seats.mjs` `deriveSeats` / `seatFor`): per ladder or provider and tier, the head of the `supersedes` chain that is not deprecated is the incumbent, the older links follow as fallbacks (newest first), and the measured candidates follow by cheapest measured $/task. It holds 37 models: 19 seated on a provider ladder (the current seat-holders and the models they succeeded, nine of them deprecated and frozen at their last v5.0.2 reading, ranked last as fallbacks) and 18 measured candidates placed by `tier_bands` — with their supported thinking levels, list prices with the date and page each was read from (`price_as_of`, `price_source`), measured $/task per effort and thinking-cost indices (Artificial Analysis v5.1.0, read 2026-12-20, copied verbatim; a cost Artificial Analysis does not publish is flagged `usd_estimated`, never presented as measured). `route --flow` judges its cost ceiling and tier-share targets on the discretionary dispatches only: a dispatch whose seat a risk floor raised (`classify` `floor_forced`) is excluded, a flow every dispatch of which was forced prints a note instead of the warnings, and `--json` lists them (`floor_forced_dispatches`, `floor_forced_phases`, `notes`); a plan's shard routings carry `floor_forced` and its ledger judges the same way (`floor_forced_dispatches`, `notes`). `lib/router.mjs` resolves a dispatch; `bin/route.mjs` exposes it:

```sh
node bin/llm-orchestrator.mjs route --list                                   # vocab: task types, phases, roles, areas
node bin/llm-orchestrator.mjs route --task BUG_FIX --phase fix --area refund --risk critical --harness codex
node bin/llm-orchestrator.mjs route --task FEATURE --complexity COMPLEX --flow --provider anthropic   # whole flow, $ estimate, tier histogram
node bin/llm-orchestrator.mjs route --task FEATURE --phase implementation --include-candidates --cheapest-thinking
node bin/llm-orchestrator.mjs route --task FEATURE --phase implementation --harness kilo --inventory inventory.json   # seats from what the runtime exposes
```

- `--include-candidates` ranks the fifteen measured candidates alongside the incumbents. They are held out by default, and an exposed candidate in a runtime inventory is admitted for noncritical lanes only — never for an independent-review seat, a T4/T5 pair or a risk-floor review row, and not for the implementation seat of a dispatch that requires an independent reviewer. The same seats are closed to a free variant (`…:free`) and to a gateway variant (an id whose vendor segments do not name the model's provider, such as `ollama/kimi-k3`), and an unmeasured model is never promoted into one while a measured model is available: the measured model keeps the seat and the unmeasured one is listed as the alternative, `unmeasured: not seated for critical review`.
- `--trust-configured` seats models that an inventory only marks `configured` — read from the harness configuration by `models discover --config`, dispatch not proven. Without it such an inventory seats nothing and the output says why; with it every seat carries the label "configured, not verified in this session".
- `--review-streak <n>` (`route`) routes a seat as at that many consecutive review BLOCKs: from 2 an implementer of a `FEATURE`, `BUG_FIX` or `REFACTOR` goes one tier up (one thinking level on X, never tier F), a `test-engineer` one thinking level up; `dispatch` passes it from the run's verdicts.
- `--writer-effort <effort>` (`route` and `dispatch`) names the effort the writer ran at; with the writer's model it gives the writer's measured score, and a review seat on SIMPLE or MODERATE work (no T4/T5 pair, a writer of a writing phase rather than a mechanical one) must score at least that plus 3 (`REVIEW_OVER_WRITER_POINTS`, in `lib/router.mjs`; on a T3 pair, in a strict-risk area and under the independent-review rule never below the mapped seat's score, so a floor never lowers the bar) instead of the mapped review seat's score; on a T3 pair the bar never falls below the mapped seat's score. When no other model clears it within 2x the mapped cost, the seat is judged against the mapped seat's score (status `below_bar`), and the writer's own model at a strictly higher thinking level is taken (status `effort`) when no other model clears the bar; only when nothing clears either does the writer's model at its own effort or lower keep the seat with `review independence: none within the ceiling`. `route` takes it from the `--ledger` entry it reads the writer from when no writer is named; with the effort or its score unknown, at COMPLEX or CRITICAL complexity and on a T4/T5 pair, the mapped seat's score is the bar. An unknown effort name is refused with exit 1.
- `--frontier-spent` (`route`; `dispatch` passes it) says this week's 10% frontier cap is spent: a review seat's independence pick then takes no tier F seat: a paid step-up is refused, and so is a tier F seat that costs no more than the reference (the first admitted non-F seat, else the mapped one) and scores higher, because that seat counts against the cap too. `route --json` says which kind a pick is in `equal_score.frontier` (`free`, `paid` or null; `free` means no extra cost, not outside the cap); `dispatch` reads that one field, and when the budget refuses a tier F pick at spend time it routes the seat again with `--frontier-spent`. An advisor dispatch is outside the cap.
- `--frontier <count>/<total>` (`route`; `dispatch` passes this week's frontier count and dispatch count from `budget status`) lets `route` read the cap by the budget's own rule (`frontierRoomFor`): a paid tier F independence pick needs room for one more frontier dispatch. With `--flow`, each seat the flow picks counts by the one predicate `countsAgainstFrontier` (charged on tier F, kind not `advisor`; an equal-score swap onto F counts), and the result's `frontier` gives the count and window after the flow.
- `--explore F` (`route`) raises the seat for an exploratory upgrade: the cheapest seat that no cheaper one matches and that scores above the seat this dispatch would run by more than the score margin, on a tier of `registries/learning.json` `advisor.tiers` (X or F). `F` names the highest tier it may take, so the seat is often below the frontier tier. No equal-score swap is weighed: its line reads `equal-score: off (--explore: an exploration takes no swap)`. It is refused when no such seat exists, with `--tier`, with `--flow`, for another tier name, for the advisor, for a review seat and outside `registries/learning.json` `advisor.exploration_phases`. `dispatch` passes it when the learning step answers `explore`: the brief, the ledger line (kind `exploration`) and the decisions row then name that seat and its family, which the gate holds the start to; when the exploration is not taken, for any cause, the dispatch is a normal task on its routed tier, alike on every path: `--decline-upgrade "<reason>"` gives `learning: normal — the exploration was declined: --decline-upgrade: <reason>; run as routed` (with its `upgrade declined` line); route finding no such seat (blocked, or refused), or the budget refusing the exploration at spend time (another dispatch took the last slot), gives `learning: normal — the exploration was not taken: <cause>; run as routed` and one `note: exploration not taken: <cause>; ...` line (no separate frontier-refusal note). On every path `--json` carries `learning.action` `normal`, `budget_kind` null and `capture` false (no strategy card to write), the ledger and budget kind is `task`, and the decisions row has no `exploration`.
- `--tier <W|S|X|F>` (`route`) lowers the routed seat to that tier, keeping the thinking level; a tier above the routed one is refused, and so is a lowered pair with no matrix row (the error names the pairs of that tier). A refusal (that pair, or an unknown phase) exits 3 and its stderr ends with one line `error_code=<code>` (`no_matrix_row`, `unknown_phase`); 1 is a defect or a bad argument, 2 a blocked seat. `dispatch` reads the code and the exit status, never the words: on `no_matrix_row` it prices the tier below from the ranking, and any other failure stops it. `dispatch` uses it when the frontier budget refused the routed tier: it routes the seat again at the lower tier (with `--frontier-spent` and the same `--ledger`) and runs that seat and its equal-score decision.
- `--user-model <name>` (`dispatch`) seats the model the user asked for: an alias of the harness's alias table, a registry key, or an id a registry model records; an unknown name exits 1 with the aliases, and nothing is written. The routed effort is kept, and no equal-score swap, exploration or step-up applies. The ledger line has the kind `user-request`, which is outside the 10% frontier cap. A model below a risk floor is seated, and the brief says `degraded: review_floor` with both tiers. The brief also names the seat the router would have picked. With `--decline-upgrade` or `--score-margin` it exits 1. The flow gate holds the start of that subagent until the user's own prompt, or the one option the user chose that names it, names the model; the refusal asks for one option whose label holds the exact model id. A chosen option also counts for a run that opens before the user's next prompt, whether no run, a light run or a typed run was open when it was chosen. A version beside the family name names that version only ("Opus 5" is not Opus 5.6); the bare family name names only the model its alias resolves to, and a number that is the version of no registry model of that family ("fable 3 agents") leaves the bare family name. A negated mention ("not opus") counts as naming it: the gate matches names, not meaning.
- `--writer-model <key>` (`route` and `dispatch`) names the model that wrote the change under review (a registry key, an id a registry model records, or an alias the `--harness`'s own alias table holds, so on Codex, OpenCode and Kilo, and with no harness named, no alias resolves; a name that resolves nowhere is refused with exit 1), so a review seat is seated on another model where one fits, else on the writer's own model at a strictly higher thinking level (status `effort`, within `review_seat.same_model_cost_factor` times the mapped cost; the writer's model at its own effort or lower is `none`) (see the reviewer independence rule in [policies/routing.md](../policies/routing.md)); `route --flow` finds the writer itself, and `dispatch` passes the flag as given; the brief's `why:` then carries the `review independence` line.
- `--ledger <json|file>` (`route`; `dispatch` passes the run's dispatches) is a JSON array of `{ "kind": "dispatch", "phase", "model", "effort" }` entries. With no `--writer-model`, a review seat's writer is the last entry in a writing phase, else the last in a mechanical phase (whose review bar is then the mapped seat's score): the one rule every surface reads (`reviewContext` in `lib/router.mjs`). `route --json` prints the seat's `review_context` (`reviewSeat`, `writerKey`, `writerEffort`, `writerMechanical`, `harness`), and `review_floor_context` for the review floor's seat; a shard's routing carries the same, with `review_independence` and `frontier`.
- The text output of `route` prints `Resolved: <model> <effort>` from the one seat decision (the model `route --json` seats as `seat`, which `dispatch` and the `--flow` rows read too). When the seat is not the pair's ladder model because the inventory does not expose it, the line names the seat and carries `ladder not exposed`; with the ladder model exposed the line names the ladder model, as before. A blocked seat prints no `Resolved:` line.
- `--score-margin <n|off>` (`route` and `dispatch`; default 2, `off` switches the rule off, `0` takes exact ties only) sets the equal-score rule. Dispatch seats the cheapest measured (model, effort) whose score is at least the mapped seat's score minus the margin, across the tiers W < S < X < F in either direction; a (model, effort) at the same price (within 1%) with a strictly higher score takes the seat too, under the same rules (its line says `same price, higher score` and saves $0), and so does, below the frontier tier, one that scores more than the margin higher at up to `clear_gain_price_share` (5%) more. A newer model of the same family that supersedes the mapped seat's model takes the seat at an equal or higher score and up to `successor_preference.max_price_share` (25%) more per task, even on an estimated cost; on a critical seat an estimated score still bars it, and another family gets no recency preference. A downward swap is made only for SIMPLE or MODERATE work outside a judgment phase; a phase complexity does not raise (`read_only_phases`, `mechanical_phases`, `explore`) is judged as MODERATE for that check. A review or critical seat takes only the same tier or higher (one exception: a tier F floor whose frontier seat is dominated, below), and never an estimated-score row (`estimated`) or a candidate row. A swap onto tier F from a pair routed below it, cheaper than the mapped seat or the same price at a higher score, is paid frontier work: it is written as ledger kind `equal-score` (with `swapped_from` and `saves_usd`, and `score_gain` for a same-price swap), it counts in the frontier count the cap and the exploration headroom read, and it is made only with room under the cap (with the cap spent the mapped seat is kept); the advisor never takes a swap. On a tier F pair that a risk floor asks for, writing or review, a dominated frontier seat gives way to the best-scoring seat that dominates it (cheaper and scoring at least as high), never one that scores below the seat of the pair under it; so an F review floor may run on tier X when that seat scores at least as high and costs less. The floor order: a higher floor never scores lower than the pair under it, unless its seat is another model and the lower seat is the writer's own (another model first outranks the score: the writer's model at a higher effort is not taken from the pair under it). A candidate is no measure for a critical lane, which never takes one whatever it scores. A SIMPLE lowering is not made when the seat's score would drop by more than `simple_lowering.max_score_drop` (10 points, registries/routing-matrix.json): the pair is kept and the reason says so. An estimated-score row (`estimated`, shown with `~`) may replace a measured mapped seat only on a non-critical writing seat. `estimateFlow` seats a review seat on the first row, under one order, of the rows another model than the flow's writer holds at or above the review bar within 2x the mapped cost (when none clears the writer + 3, at or above the mapped seat's score: status `below_bar`; the statuses are `met`, `relaxed`, `below_bar`, `effort`, `unmet` and `none`) (at most the mapped cost first, by price; then dearer rows, by price too: the cheapest seat that clears the bar on every pair, which keeps the floor order, except that a seat scoring clearly higher (above the margin) at up to `clear_gain_price_share` (5%) more than the cheapest takes its place; a different provider than the writer's first at each step; tier F free when it costs no more than the reference and scores higher, a dearer one only with room under the 10% cap and no admitted non-F row), else on the mapped seat; the reason says `review independence: none within the ceiling` exactly when the seat's model is the writer's at the writer's effort or lower, lowers SIMPLE work on a bounded writing phase one thinking level (never below the area floor), and reports `picked_tier_histogram` beside `tier_histogram`. The brief always carries an `equal-score` line (swap, none or off); the full rule is in [policies/routing.md](../policies/routing.md), "Equal score, cheaper seat". A swap whose replaced or replacing seat rests on a carried $/task (`usd_estimated`, `~` in the tables) is still taken, and a carried $/task is marked `estimated` on every printer, on a kept seat as on a swap: the equal-score line (`$C/task estimated`), `--json` (`usd_estimated` on the seat, `equal_score.swap`, `equal_score.mapped`, and the flow phase and its `swapped_from`), the `--flow` line, the dispatch brief (first line, evidence line, `dispatch.usd_estimated`). A figure derived from a carried $/task is marked the same way and keeps it in the sum: a saving (`saved_usd_estimated`, `saves_usd_estimated`), a phase cost (`est_usd_phase_estimated`), a flow or plan mean (`mean_usd_per_task_estimated`), the evidence line's difference, and the `budget status` saved total of a swap `dispatch` records with `--saves-estimated`; the flag key is absent on a measured figure, never false. A flow or plan total is always flagged (`est_total_usd_estimated`, `total_estimated`, `total_estimated_reason`; text `projected total ~$T estimated (assumed fan-out)`), because it rests on an assumed fan-out, whether or not every per-dispatch figure is measured. `lib/cost-figure.mjs` renders and flags every cost.
- `--cheapest-thinking` (with `--max-score-loss <n>`, default 2) returns the lowest-cost (model, effort) whose measured score is within that many displayed points of the incumbent config for the resolved pair — the thinking-cost optimisation, in one line. The score is measured (a bridged score is never taken); a carried $/task (`usd_estimated`) is kept and marked `estimated` on the pick, the baseline and the saving (`usd_estimated`, `baseline.usd_estimated`, `savings_usd_per_task_estimated` in `--json`).
- `--provider <name>` ranks one provider's models. Any provider in the registry is accepted (`route --list` prints them: openai, anthropic, google, xai, meta, moonshot and the rest) — the list is read from the registry, not hard-coded.
- `--flow` takes the options `--phase` takes (`--role`, `--profile`, `--step-up`, `--area`, `--risk`, `--complexity`, `--harness`, `--provider`, ...) and applies them to every phase; it exits 2 when a phase is blocked.
- An unknown value blocks only its own shard: in a plan, a shard with an unknown area, task type, phase or role gets blocked routing (`blocked` names the reason, no model is seated) and the other shards are routed as usual. `route` and `dispatch` themselves refuse an unknown value with the list of accepted ones.
- `dispatch` with no `--harness` reads the harness from the environment in this order: `CLAUDECODE` or `CLAUDE_PROJECT_DIR` (Claude Code), then `CODEX_HOME`, `CODEX_SANDBOX` or `CODEX_MANAGED_BY_NPM` (Codex), then `KILO` or `KILOCODE` (Kilo), then `OPENCODE`; so `CLAUDECODE` wins when both it and `KILO` are set.
- `--kind <default-routing kind>` overrides the starting row of the resolution order; `--context-tokens <n>` feeds the context axis (the W working-set cap, and the seated model's own repricing threshold — Haiku 5.5 above a 100K prompt, the Codex models above 272K); `--json` prints the machine-readable form of any of the above.

**Inferred complexity.** With no `--complexity`, `dispatch` and `strategy decide` read the session's request file and count its size, distinct interfaces, code blocks and exception/edge-case lines (`registries/learning.json#complexity_inference`); the brief prints `complexity COMPLEX (inferred: <signals>)`. SIMPLE, MODERATE or COMPLEX only, never CRITICAL. `--complexity` is read in any case; a higher level than the reading wins, but a lower one is not taken silently: the inferred level stands (one `note:` line says so) unless `--complexity-reason "<why>"` comes with it, and the reason is kept in the brief and the dispatch ledger. The gate holds a run to the same effective level. In a COMPLEX FEATURE, BUG_FIX or REFACTOR run the flow gate refuses the first writing subagent until the decision phase (plan, hypothesis, analysis) was dispatched; `LLM_ORCHESTRATOR_NO_ENFORCE` waives it.

**Automatic decisions from observed signals.** `dispatch` and `strategy decide` read the session state the flow gate keeps (`.orchestrator-run/sessions/<session>.json`, key `signals`) for the topic of the session's request, and take three decisions without any flag from the model. (1) Complexity: the larger of the inferred level and COMPLEX when the topic has 2 or more fix rounds, was reopened by the user, or had a review that failed; a declared lower level (even with `--complexity-reason`) is not taken while such a signal is present, and the brief says so (`complexity COMPLEX (signals: …)`, a `decided:` line). What a clean `run close` settled does not count here for a later run of a type in `complexity_inference.gate.continuation_types` (FEATURE): the close (review approved, nothing waived, no complaint unanswered) stores the topic's counts as `settled` and marks its ledger row `settled: true`, and only what came after raises the level. The counts themselves are not reset. A BUG_FIX run, a new complaint and a state or row with no `settled` count in full. A COMPLEX decision phase then reaches the advisor as for any COMPLEX task. (2) Tier: the writing round after a new failure (a failed review, or a complaint the session model recorded with `signal`) goes one tier up for a writing seat (S to X, W to S), never to the frontier tier (a step-up that is already at X stays there) and never below the risk floor; `route` takes it as `--step-up`. It is owed once per failure: the writing subagent start that follows records the failures it answered on that topic (`stepped` of the topic, so that work on another topic in between does not make them owed again; `signals.stepped_for` in a state of an older version), and a complaint that exists only in another session's ledger row raises the complexity but steps nothing up. In a run with `--shards` of 2 or more, the dispatch and the start of a planned shard that has not started yet are no fix round: they count no round, record no failed review, step nothing up, and the brief does not call the work delivered. With a BLOCK open or lost, a complaint not answered, or `--reopen`, the round is a repair and counts as one. (3) Area: when `--area` is `none` or missing, the files a writing subagent or the main thread touched in risk areas (the gate's RISK_WORDS and RISK_FILE) give the area whose floor applies (`schema-migration`, then `payments`, `refund`, `auth`, `security`). Those files are `signals.risk_files` in the session state only: project-relative paths, in the gitignored `.orchestrator-run/`, never in the ledger or in `report`. The gate records them for allowed writes by writers (not reviewers) while a run is open, and clears them when the run closes. The rounds of this session's own closed runs are not counted twice (ledger rows carry a hash of their session). Read-only workers (`explore`, `route-data-flow-tracer`, `production-telemetry-collector`) keep the cheapest seat that clears the area's non-writing floor, whatever the signals say (`route --cheap-read-only`; the brief says `read-only role … cheapest seat`), except in a phase that seats that role by name (INCIDENT `specialist_evidence`, DEPLOY `soak`), which keeps its pair. Every automatic decision is a `decided: <why>` line in the text brief and an entry of `decided` in the JSON brief.

**Cost profile.** `llm-orchestrator profile set <economy|balanced|quality> [--global] [--project <dir>]` stores the profile for the project (`.orchestrator-run/profile.json`, which wins) or for every project (`<state root>/profile.json`); `profile show [--global] [--project <dir>] [--json]` prints the one in effect and where it came from; `route --profile <name>` takes it for one call. Precedence everywhere: risk floor, then the failed-round step-up (one tier, once), then the profile. economy: read-only workers on the W tier, the test-engineer (E2E running) and a reviewer with no risk area capped at S; nothing goes below an area's floor, so money, auth and migration work keeps its tier, and a failed round still steps up. A cost profile never goes below a risk-area floor. A phase that seats a read-only role keeps its pair, and the profile does not move it. quality: a writing role's thinking level goes up one notch inside its tier (S T2 to S T3). The profile changes only through `profile set`: the session model decides what the user meant, in any language, as it does for `signal`. A short prompt that says "economy", "cheaper" (economy) or "quality first" (quality) (English phrases only; the model maps a request in another language) only makes the prompt hook add one note telling the model to run `profile set` if the user asked for it; nothing changes by itself. The first dispatch brief after a change prints `profile changed: <old> -> <new>` once (the JSON brief carries `profile: { name, source, scope, changed }`), then the `profile: <name> (<source>; <scope> profile)` line as always. `strategy decide` reports the same `step_up`, `area` and `profile`. The phrases are in `registries/routing-matrix.json` (`profiles`).

**Same dispatch, three budgets.** A BUG_FIX fix by the backend-fixer at MODERATE with no risk area, on the Claude ladder (`route --task BUG_FIX --phase fix --role llm-orchestrator:backend-fixer --complexity MODERATE --provider anthropic --score-margin off --profile <name>`): quality seats claude-sonnet-5-6 at high, $1.42 per task; balanced and economy both seat it at medium, $0.74 per task. Economy does not move a writing seat, so the two match here.

**Where economy changes the seat.** A FEATURE review by the code-reviewer at CRITICAL with no risk area: balanced seats claude-opus-5-6 at medium, $1.62 per task; economy seats claude-sonnet-5-6 at high, $1.42 per task (`route --task FEATURE --phase review --role llm-orchestrator:code-reviewer --complexity CRITICAL --provider anthropic --score-margin off --profile <name>`). A risk floor beats the profile: with `--area auth` under economy the seat is claude-opus-5-6 at xhigh (X T4, $3.48 per task), the independent review floor.

A risk floor beats the profile every time. $/task is the Artificial Analysis benchmark cost proxy for one task, a relative comparison between seats, not a billed figure.


**Order, enforced when a subagent starts (`FEATURE`, `BUG_FIX`, `REFACTOR` runs).** Three starts are
refused until the step before them happened. (1) After a `dispatch` or `strategy decide` of the run
answered `advisor`, a subagent that writes waits for the consult: the `advisor` subagent started, or
`strategy advisor --run` answered. A consult that fails, answers nothing or is refused by the
frontier budget is recorded and releases the hold with a note, so no run waits on a model that
cannot answer. (2) In a `FEATURE`, the implementer (`backend-fixer`, `frontend-fixer`,
`frontend-specialist`, `general`) waits for `dispatch --phase tdd` and a started `test-engineer`;
a generic writer (Claude Code's `general-purpose`, a Codex `worker` or `default` child) is held like
`general`, and a SIMPLE feature (declared on a routing call, or read from the request) owes none.
(3) An implementer started once an earlier one's work exists (a subagent changed or ran something
since, or a reviewer started) waits for the `systematic-debugging` skill, loaded by the main
thread; its prompt states the reproduction on real objects built the way the library builds them
(a factory, a fixture from the repo's own tests, a real call). A hand-built stand-in that fails
proves nothing about the code. Only the user waives them, after an answered question:
`tools skip advisor`, `tools skip tdd`, and for (3) `tools skip workflow.systematic_debugging`.
`LLM_ORCHESTRATOR_NO_ENFORCE=1` waives all three. The CLI's advisor records carry the session that
wrote them, so one session's consult neither holds nor settles another's.

**The look before an advisor consult.** In a typed run, the `advisor` subagent's start and
`strategy advisor --run` wait until `strategy consider` recorded what the near strategy cards and the project
memory hold for the type and phase of the advisor's own dispatch. First run
`llm-orchestrator strategy match --near --task-type FEATURE --phase plan --tags review-loop,escalation`
(the exact match, then the cards near the task: the same area, a shared tag, or the same type in another phase)
and search the project memory (MemPalace, or the memory notes). Then record one decision. Use card X:
`llm-orchestrator strategy consider --task-type FEATURE --phase plan --card <id> --memory-checked`; a dispatch of
the class then injects that card and skips the learning step's advisor consult; a review streak's advisor still starts.
Continue the advisor call:
`llm-orchestrator strategy consider --task-type FEATURE --phase plan --none --reason "<why nothing fits>" --memory-checked`.
`--none` is always accepted, so the hold never blocks a consult. The check applies only where the gate can read
the run's CLI decision rows, and it is waived with the consult (`tools skip advisor`). A dispatch whose learning
answers `advisor` prints both commands before the consult line.

**The advisor's seat.** A `dispatch` of the `advisor` role seats the frontier tier (F T3: on Claude Code the
`fable` family, passed as `model: "fable"`), whatever the phase pair or the complexity; no equal-score swap
moves it. It is outside the 10% frontier cap (kind `advisor` is never refused by it and not counted in it; `budget status` reports `frontier.advisor_count` apart): the cap is for tier F seats on normal tasks. `dispatch` passes `--frontier-spent` to `route` when that cap is spent, so a review seat's independence pick takes no tier F seat, paid or not; an F seat that costs no more than the reference (the first admitted non-F seat, else the mapped one; within the same-price share) and scores higher is recorded as an equal-score seat, and it counts against the cap like any other frontier seat.

Resolution order: default routing → agent default → task-flow phase → complexity → risk floor (upward only) → context rules (the 150K W working-set cap, each seated model's own window and repricing threshold from the registry) → caps (Terra/Sol never above `high`, the deprecated Fable 5.1 only with `--explicit-capped <model-key>`, which names a registry model whose `caps.requires_explicit_flag` is true). A runtime inventory (`--inventory`) filters the ranking to models actually exposed in the session.

**Cheap-seat exemptions.** `cheap_seat_exemptions` in `registries/routing-matrix.json` names the seats that keep their phase's own pair under a risk area: the production telemetry collector's INCIDENT evidence seat (read-only, it decides nothing), and FEATURE's mechanical step under an area whose implementation floor is S T2 or lower (api-crud). An entry matches by task type, phase and, when named, role, and every other seat keeps its floor, including the tracer and the INCIDENT specialist, synthesis, fix, verify and review seats under payments. The rule is one function in `classify()`, so estimates, `route --phase`, `dispatch --dry-run` and `routePlan` agree.

Every task type also takes `--phase explore`, for the read-only roles `explore`, `route-data-flow-tracer` and `production-telemetry-collector` alone (any other role, or none, is refused; a reviewer is told the phase it reviews in): it routes at RESEARCH source collection's W T0–T1 pair, raised only by the area's non-writing floor (never by complexity), and its `dispatch` pays for a start of the role it names only, counting as no decision, `tdd`, implementation or review phase.

One vocabulary serves `route`, `dispatch`, `strategy decide`, `budget` and the gate's credit (`lib/vocabulary.mjs`): task types, phases, roles, areas and risks in any case, with `-` or `_`; the type spellings `run start` takes (`bugfix`, `fix`, `release`); the common names of a phase where the flow has one (`implement`, `build` and `execute` are FEATURE's `implementation` and BUG_FIX's `fix`; `test` is `tdd`, `regression_test` or `verification`; `re-review`, `Plan / design`, `evidence`, `research`); an option written as `--phase=tdd`; `--area none`; `claude-code` for claude. A dispatch the CLI refuses earns the gate's credit for no start. Every refusal names the accepted values, and an unknown phase lists the flow's phases with the roles each seats. Whoever writes takes the area's implementation floor in every phase (a test, a mechanical step, a verification); a role that cannot write keeps the non-writing floor.

**Routing adapts to what the harness exposes.** Only Claude Code and Codex have a hard-coded ladder. Any other harness or provider — OpenCode, Kilo, `--provider google` — takes each tier's seat from the inventory: the exposed registry models of that tier, cheapest measured `$/task` first, then token price index, under every admission rule. Inventory ids are matched to registry models by rule, never by resemblance: gateway and vendor prefixes (`openrouter/anthropic/claude-opus-5-5`), Bedrock and Vertex forms (`us.anthropic.claude-sonnet-5-v1:0`, `claude-sonnet-5@20260101`), free-tier suffixes (`opencode/muse-spark-1.3-contributor-free`) and dot-versus-dash spellings all resolve, and the row carries the inventory's own id as the one to dispatch. An id that does not reduce to exactly one registry model is listed as **unrated** and never seated. With nothing eligible the result is `blocked: "no eligible model"`; with no ladder and no inventory at all it is `blocked: "no ladder for this harness: pass --inventory (see models discover)"`; never a quieter tier and never a default to Claude. One rule names the reason on every surface (`blockedReason` in `lib/router.mjs`: no ladder, then no eligible model, then `no eligible review model` for a review floor that seats none): an `estimateFlow` phase, a shard's routing and `route --json` (field `blocked`; text mode prints `blocked: <reason>`; the command exits 2) carry the same string, and `dispatch` names it in its header and prints first a `next: BLOCKED:` line with the way out: write the session's model list to a snapshot, run `models discover --input` on it and pass the result with `--inventory`, the same command to refresh an inventory that was passed; for a review floor with no inventory, another harness or the user's decision, since the floor is never lowered. `--flow` reports that per phase: on a harness with no ladder and no `--inventory`, every phase is `blocked: "no ladder for this harness: pass --inventory (see models discover)"` and the command exits 2; `--provider openai` or `--provider anthropic` selects a ladder explicitly. A flow total (always an estimate: the fan-out is assumed) is the sum over the priced dispatches (a measured score and a `$/task`, a carried `$/task` included; a bridged seat stays out), and the mean divides by those alone; `priced_dispatches`, `estimated_dispatches` (of the priced ones, carried or bridged) and `measured_dispatches` (`priced_dispatches - estimated_dispatches`) count them, on the flow estimate and on the plan ledger. When any dispatch is not priced the total is marked partial (`est_total_partial`; text `projected total ~$T estimated (assumed fan-out) (partial: P of N dispatches priced, E of them estimated)`) and the cost band is not judged — `cost band not evaluated: N of M dispatches have no measured $/task`.

`models discover --harness <h>` builds that inventory from an active-session snapshot (`--input`): the session's own model list, in the format that `models discover --help` shows. Only this one gives models that dispatch seats. `--native` (OpenCode only) asks the harness CLI, whose public list proves no access, so it reports no model. `--config` lists the ids in the harness configuration (Claude Code `settings.json`, Codex `config.toml` and its models cache, OpenCode and Kilo config files; `--home <dir>` reads under another directory and overrides `CLAUDE_CONFIG_DIR`, `CODEX_HOME` and `XDG_CONFIG_HOME`, which are honoured otherwise). `--config` reads model and provider ids only — never credentials. A value in a model field is accepted only when it matches a conservative id grammar; a URL, a `user:secret@host` form, a key-shaped segment or a long opaque token is counted (`rejected: <n> values that did not look like a model id`, `value` when n is 1) and never echoed. A settings file or config directory whose real path leaves its root is not followed. It reports every id as `configured`, not `exposed`: a configuration entry does not prove dispatch works, so confirm it against the session before routing on it.

### Per-shard selection, not per task

The CLI resolves one dispatch. Inside a flow, the same resolution runs **for every PlanShard, at dispatch time, against the live inventory** — `lib/dispatch-contract.mjs` exposes `buildShardRouting(shard, options)` for one shard, `buildShardContracts(flow, { inventory, harness, includeCandidates })` for all of them (returning the flow ledger: tier histogram against the target distribution, mean `$/task` over the priced shards, the priced, estimated and measured shard counts, a partial-total marker, blocked shards, warnings), and `rerouteRemaining(flow, inventory)` when a model-not-found, a rejected effort or a quota change invalidates the inventory mid-flow — remaining shards only, so the ledger stays true. Every shard is seated at the plan's complexity (`flow.complexity` or the `complexity` option, canonical; a shard may name its own), with the flow's `area`, `risk`, `profile`, `cheapReadOnly`, `stepUp`, `reviewStreak` and `reviewThresholds` (`planDefaults`), so a one-shard plan seats a phase as `estimateFlow` does: same pair, model, effort, cost, blocked flag, `fan_out_min`, review context and independence line. With no harness and no provider named the seat is priced across the model registry (`seatable`); a named harness with no ladder and no inventory blocks. Every input is read once, alike on every surface: the harness spelling (`claude-code` is claude; `readHarness` refuses an unknown name with `Unknown harness`, while `classify` on its own keeps an unknown name and seats no hard-coded ladder for it), the review-streak thresholds (`registries/learning.json` `review_streak` unless passed, read in `classify` and again when the file changes; a null value means that default, not "no escalation"), a truthy step-up, the matrix's fan-out minimum; a shard's writer is one pair (its own `writer_model`/`writer_effort`, else the plan's), and a shard that names only `writer_effort` gives the effort of the plan's or the ledger's writer, as `route --writer-effort` does; the plan's frontier window counts exactly what `budget spend` records (one line per shard, no pad; `rerouteRemaining` adds only its pending shards to the live budget status it is given, or counts nothing with no frontier passed), while `estimateFlow` assumes the fan-out minimum on every parallel phase and a plan below it warns `phase P has N shards` (`shard` when N is 1), `below the fan-out minimum M: the estimate assumes M; the plan and the budget record N` (the ledger's `count_basis` names the basis of each figure); every shard is seated at the ledger and frontier window of every shard routed before it, in spend order (a shard of the same phase included), and `estimateFlow` decides each dispatch of a phase the same way, one at a time, charging it and writing its ledger entry before the next: its `role_groups` fold consecutive dispatches on one seat (role, pair, model, effort, frontier; `roles` names the role seated), so expanded in order (each group `dispatches` times) they are the plan's shards of the phase in order, a mixed phase's roles taken in turn; it models neither an exploratory upgrade nor a review-streak escalation, which dispatch decides at run time; one function decides every seat (`seatDecision` in `lib/router.mjs`), and a blocked seat describes no seat (`route --json` `seat: null`, no model, effort, cost or ledger entry); a blocked seat carries the one `blockedReason` string; and the SIMPLE notch's score check reads the inventory's seats when one is passed. The routing trace keeps the main seat's equal-score lines (prefix `seat: `) apart from the review floor seat's (`review floor seat: `). The plan surface routes shards as they run: in `depends_on` order (ties by the flow phase's place in the task's flow, a phase the flow does not list last; a cycle adds a warning and routes on), each against the dispatches before it — the `ledger` option, then a plan-level `writerModel` as the last writing dispatch before the flow (as `estimateFlow` seeds it), then the shards that already ran (`rerouteRemaining`), then the shards routed before it — so its review context equals `estimateFlow` and `route --ledger`. A bad writer model or effort throws before any shard is routed (`assertWriter`, shared with `estimateFlow` and `route`); an unknown task type gives `flow_estimate: null` and a warning, and every other error propagates. With `frontier: { count, total }` each shard counts against the cap by `countsAgainstFrontier`, and the ledger's `frontier` gives the count and window total after the plan, the figures the budget records. Each shard carries a `routing` block with exactly these thirteen fields: `pair`, `tier`, `thinking_level`, `model_requested`, `effort_requested`, `model_effective`, `effort_effective`, `review_floor`, `independent_review`, `selection_reason`, `inventory_revision`, `price_source`, `est_usd_per_task`. An inventory that exposes nothing eligible for the resolved tier yields `blocked: "no eligible model"` — the floor is never lowered to fit what happens to be available.

### Shortlisted models and thinking levels (benchmark snapshot 2026-12-20)

Incumbents hold a seat on a provider ladder; a model that succeeded another on list price holds the seat and the older one stays as its fallback. Every live measured value is Artificial Analysis Intelligence Index v5.1.0, read on 2026-12-20; versions are never mixed on one scale, and v5.1 scores are not comparable with the v5.0.2 or v4.3.2 ones. Artificial Analysis publishes the cost per task of one variant per model; every other scored effort of a live model carries a cost scaled from that headline (marked `usd_estimated`, shown with a leading `~`), an estimate and not a measurement. Nine superseded incumbents (GPT-5.6 Luna, GPT-5.6 Terra, GPT-6 Sol, GPT-6.1 Sol, GPT-6 Astra, GPT-6.2 Astra, Claude Haiku 4.5, Claude Opus 5, Claude Fable 5.1) are deprecated: Artificial Analysis publishes nothing for them on v5.1, so their `measured` points are the last v5.0.2 reading, stamped `measured_version: v5.0.2`, frozen, kept as fallback seats and for harness-id resolution and ranked last. Models with no point at all (GPT-5.6 Sol, Claude Sonnet 5, Claude Fable 5) are no longer registry entries; `not_listed` records each with its reason. 16 points of the four deprecated incumbents GPT-5.6 Luna, GPT-5.6 Terra, GPT-6 Sol and Claude Opus 5 carry a separate, marked `estimated` entry — a cross-version bridge estimate made on the v5.0.2 import (median of `x_v4 / bridge_v4 × bridge_v5`; method in `policies/routing.md`, 'Estimated points'); an estimate is never a measurement, no tier or band moves because of it, and the matrix shows it with a leading `~`. Artificial Analysis labels every variant of Claude Sonnet 5.5, Opus 5.5, Fable 5.2 (and the frozen Fable 5.1) "Default Fallback"; the registry carries that label in `measurement_note`. Candidates are measured but unseated: their tier is a `tier_bands` placement from the best measured v5.1.0 score (W ≤ 34, S 35–44, X 45–54, F ≥ 55), and they rank only with `--include-candidates` or an inventory that exposes them. The Codex F seat is GPT-6.3 Astra; Claude F is Fable 5.2.

| Model | Provider | Ladder | Admission | Tier | Thinking levels | Measured score (AA v5.1.0 unless frozen) | $ in / out per MTok | Price read |
|---|---|---|---|---|---|---|---|---|
| GPT-5.6 Luna | openai | codex | incumbent (deprecated, fallback for GPT-6 Luna) | W | none, low, medium, high, xhigh, max (reasoning_effort) | 1 of 5 levels scored, best 24 (frozen v5.0.2 reading); 4 estimated points (not measured) | $0.2 / $1.2 | 2026-12-09 |
| GPT-6 Luna | openai | codex | incumbent (succeeds GPT-5.6 Luna) | W | none, low, medium, high, xhigh, max (reasoning_effort) | best 24 | $0.1 / $0.5 | 2026-12-09 |
| GPT-5.6 Terra | openai | codex | incumbent (deprecated, fallback for GPT-6.1 Terra) | S | none, low, medium, high, xhigh, max (reasoning_effort) | 1 of 5 levels scored, best 32 (frozen v5.0.2 reading); 4 estimated points (not measured) | $2 / $12 | 2026-12-09 |
| GPT-6.1 Terra | openai | codex | incumbent (succeeds GPT-5.6 Terra) | S | none, low, medium, high, xhigh, max (reasoning_effort) | best 47 | $1 / $5 | 2026-12-09 |
| GPT-6 Sol | openai | codex | incumbent (deprecated, fallback for GPT-6.1 Sol) | X | none, low, medium, high, xhigh, max (reasoning_effort) | 1 of 5 levels scored, best 44 (frozen v5.0.2 reading); 4 estimated points (not measured) | $2 / $10 | 2026-12-09 |
| GPT-6.1 Sol | openai | codex | incumbent (succeeds GPT-6 Sol); deprecated, fallback for GPT-6.2 Sol | X | low, medium, high, xhigh, max (reasoning_effort) | best 55 (frozen v5.0.2 reading) | $2 / $10 | 2026-12-09 |
| GPT-6.2 Sol | openai | codex | incumbent (succeeds GPT-6.1 Sol) | X | low, medium, high, xhigh, max (reasoning_effort) | best 54 | $2 / $10 | 2026-12-09 |
| GPT-6 Astra | openai | codex | incumbent (deprecated, fallback for GPT-6.2 Astra) | F | low, medium, high, xhigh, max (reasoning_effort) | best 57 (frozen v5.0.2 reading) | $10 / $50 | 2026-12-09 |
| GPT-6.2 Astra | openai | codex | incumbent (succeeds GPT-6 Astra); deprecated, fallback for GPT-6.3 Astra | F | low, medium, high, xhigh, max (reasoning_effort) | best 62 (frozen v5.0.2 reading) | $8 / $40 | 2026-12-09 |
| GPT-6.3 Astra | openai | codex | incumbent (succeeds GPT-6.2 Astra) | F | low, medium, high, xhigh, max (reasoning_effort) | best 61 | $8 / $40 | 2026-12-20 |
| Claude Haiku 4.5 | anthropic | claude | incumbent (deprecated, fallback for Claude Haiku 5.5) | W | disabled, enabled (budget_tokens) | 1 of 2 levels scored, best 7 (frozen v5.0.2 reading) | $1 / $5 | 2026-12-09 |
| Claude Haiku 5.5 | anthropic | claude | incumbent (succeeds Claude Haiku 4.5) | W | low, medium, high, xhigh, max (effort) | best 34 | $0.1 / $0.5 | 2026-12-09 |
| Claude Sonnet 5.5 | anthropic | claude | incumbent; fallback for Claude Sonnet 5.6 | S | low, medium, high, xhigh, max (effort) | best 52 | $2 / $10 | 2026-12-09 |
| Claude Sonnet 5.6 | anthropic | claude | incumbent (succeeds Claude Sonnet 5.5) | S | low, medium, high, xhigh, max (effort) | best 59 | $2 / $10 | 2026-12-22 |
| Claude Opus 5 | anthropic | claude | incumbent (deprecated, fallback for Claude Opus 5.5) | X | low, medium, high, xhigh, max (effort) | 1 of 5 levels scored, best 44 (frozen v5.0.2 reading); 4 estimated points (not measured) | $5 / $25 | 2026-12-09 |
| Claude Opus 5.5 | anthropic | claude | incumbent (succeeds Claude Opus 5); fallback for Claude Opus 5.6 | X | low, medium, high, xhigh, max (effort) | best 55 | $4 / $20 | 2026-12-09 |
| Claude Opus 5.6 | anthropic | claude | incumbent (succeeds Claude Opus 5.5) | X | low, medium, high, xhigh, max (effort) | best 65 | $4 / $20 | 2026-12-22 |
| Claude Fable 5.2 | anthropic | claude | incumbent | F | low, medium, high, xhigh, max (effort) | best 62 | $8 / $40 | 2026-12-09 |
| Claude Fable 5.1 | anthropic | claude | incumbent (deprecated, fallback for Claude Fable 5.2) | F | low, medium, high, xhigh, max (effort) | best 50 (frozen v5.0.2 reading) | $10 / $50 | 2026-12-09 |
| Grok 4.7 | xai | third-party | candidate | W (34) | low, medium, high, xhigh (reasoning_effort) | 3 of 4 levels scored, best 34 | $2 / $6 | 2026-12-09 |
| MiMo V2.6 Pro | xiaomi | third-party | candidate | W (27) | default (provider-default) | best 27 | $0.435 / $0.87 | 2026-12-09 |
| Gemini 4 Carbon | google | third-party | candidate | F (55) | low, medium, high (provider-default) | best 55 | $4 / $20 | 2026-12-09 |
| Gemini 4 Neon | google | third-party | candidate | F (59) | low, medium, high, xhigh (provider-default) | best 59 | $3 / $15 | 2026-12-09 |
| Gemini 4 Hydrogen | google | third-party | candidate | X (50) | low, medium, high, xhigh (provider-default) | best 50 | $1.5 / $7.5 | 2026-12-09 |
| GLM 5.3 Flash | z.ai | open | candidate | W (26) | low, high, max (provider-default) | 1 of 3 levels scored, best 26 | $0.15 / $0.5 | 2026-12-09 |
| DeepSeek V4.1 Flash | deepseek | open | candidate | S (38) | none, low, high, max (provider-default) | 2 of 3 levels scored, best 38 | $0.3 / $1.2 | 2026-12-09 |
| Qwen4 Max | alibaba | third-party | candidate | S (39) | low, high, xhigh (provider-default) | 1 of 3 levels scored, best 39 | $1.5 / $4.5 | 2026-12-09 |
| GLM 5.4 | z.ai | open | candidate | S (37) | low, high, max (provider-default) | 2 of 3 levels scored, best 37 | $1.4 / $4.4 | 2026-12-09 |
| Kimi K3.1 Pro | moonshot | open | candidate | S (43) | low, high, max (provider-default) | 1 of 3 levels scored, best 43 | $2 / $10 | 2026-12-09 |
| MiniMax M4 | minimax | open | candidate | S (43) | low, medium, high, xhigh, max (provider-default) | 2 of 5 levels scored, best 43 | $0.8 / $3.1 | 2026-12-09 |
| Gemini Helium | google | third-party | candidate | F (55) | minimal, low, medium, high, xhigh (provider-default) | best 55 | $1.5 / $7.5 | 2026-12-20 |
| Mistral 5 Flash | mistral | third-party | candidate | S (37) | max (provider-default) | best 37 | $0.21 / $0.6 | 2026-12-20 |
| Mistral 5 Nano | mistral | third-party | candidate | W (33) | max (provider-default) | best 33 | $0.1 / $0.3 | 2026-12-20 |
| Tencent Hy4 | tencent | third-party | candidate | W (32) | default (provider-default) | best 32 | $0.83 / $2.5 | 2026-12-20 |
| Amazon Ergo | amazon | third-party | candidate | S (35) | default (provider-default) | best 35 | $1 / $3 | 2026-12-20 |
| Muse Wonder | meta | third-party | candidate | S (40) | high, max (provider-default) | best 40 | $4 / $20 | 2026-12-20 |
| Muse Ember 1.1 | meta | third-party | candidate | S (37) | max (provider-default) | best 37 | $0.07 / $0.35 | 2026-12-20 |

`control: provider-default` means the real thinking parameter is unverified for that model — dispatch the provider default and never send an invented effort enum. Data retention and endpoint eligibility are unknown for every candidate: no secrets, PII, production tokens or credential-bearing code.

Prices and measured costs are dated evidence, not live tariffs; refresh `models/` before relying on the numbers. DeepSeek V4.1 Flash is priced at its peak-hours rate (off-peak is half). The OpenAI models reprice the whole request above a 272K-token prompt, Grok 4.7 above 200K, Claude Haiku 5.5 above 100K.

### One command before every dispatch

```bash
llm-orchestrator dispatch --task-type FEATURE --phase implementation --role backend-fixer --area api-crud --tags api,validation --harness claude
```

Its output, taken with `--dry-run` (without it the `budget:` line says what was recorded). The default answer is short: the seat, one why, the budget, what to pass
the Agent tool (`model` and `effort`, which are parameters, not words in the prompt) and the steps left; `--explain` prints the full
reasoning (every why, the profile, the learning step, the evidence, how to deviate), and `--json` is always complete. An answer
over 1,000 bytes leaves out reasoning and advice, never a needed step, and its `more:` line names the file that has every line (a dry
run: the command). A real dispatch that cannot write a file it needs prints the full text instead:

```text
dispatch: S T2 — claude-sonnet-5-6 (effort medium), role backend-fixer, about $0.74 per task
complexity MODERATE (default: no request file)
why: risk floor api-crud implementation S T2 already met by S T2
budget: dry run: nothing written
next: order: refused until a tdd dispatch and its test-engineer ran; name the failing test in its prompt
next: start the subagent with model "sonnet" and effort "medium" (Agent tool `model` and `effort` parameters)
next: in the subagent's brief: read by symbol or line range, cap test output, search project memory for the area before reading code, and put independent reads and searches in one message or one shell line
```

It runs `route`, `strategy decide` and `budget spend` in order, so the cost-effective choice is the
default path. The brief says which model and effort to pass, whether a strategy card from an
earlier run should be injected (and the cheap tier kept), whether one advisor consult or an upgrade
is useful and in budget, and whether an independent reviewer is required. In a `FEATURE`, `BUG_FIX` or
`REFACTOR` run it also prints the user's request file for a role that writes or reviews the change (see
*The user's request* below). A frontier dispatch over
the cap falls back one tier and says so. Add `--dry-run` to decide without writing the ledger. The
three commands remain available on their own. `--files a,b` names the paths the shard changes: an area
they imply (security code such as `lib/flow-gate.mjs`, a guard, a sanitizer) replaces `--area none` or a lower area, unless
`--area-reason "<why>"` says why the named area stands. The files this session already touched in a risk area (the
run's area) raise a shard that names no `--area`, or `--area none` with no `--files`; a shard that gives `--area none`
and `--files` implying no risk area keeps its own floor, while a review keeps the run's area. A review seat never goes
below its files' area or the run's area: `--area-reason` keeps a lower area for a shard of its own only, and a review that
names a lower `--area` (or `--area none` with a reason) still routes at the run's area. A `decided:` line says
whether the run's area was applied and why.

On Claude Code the subagent is started by alias (`haiku`, `sonnet`, `opus`, `fable`). The brief
says what the alias runs, says when the routed model is not that one, and `--json` carries it as
`model_effective`. It is resolved in this order: `ANTHROPIC_DEFAULT_<ALIAS>_MODEL`; this machine's
probe for the same Claude Code version and provider environment
(`llm-orchestrator models discover --harness claude --probe`, which spends a few cents; nothing runs
it automatically); the package's `models/harness-models.json`, only on the first-party provider (no
Bedrock, Vertex, Foundry or `ANTHROPIC_BASE_URL`); else unknown. Provider configuration that lives
only in a settings file is not seen.

**Model map and probes.** `models discover --harness <codex|opencode|kilo> --probe` records the free
local listing (no model call) in the state root: model ids and efforts only. `install` (dry run too)
asks the user to run the probe for each installed harness that has none valid: none, another harness
version or provider environment, or older than 28 days, with no fresh package entry for the same
version. It runs none itself. When the map in use (this machine's, else the package's) is older than
28 days, `dispatch` prints a `next:` line and `doctor` notes it: it asks the user to update the
package, or, when the map in use is this machine's probe, to run that probe again.
`LLM_ORCHESTRATOR_MODEL_MAP` names another map file, which replaces the package's for every reader of its listing
dates, client versions and model lists (`lib/model-families.mjs` `modelMap`; an unreadable file gives none); the
`claude` aliases are the one exception: the named file's aliases merge over the package's name by name (`aliasTable`).
`off` or empty reads no map file: no ids, no listing dates (the alias names stay, with no ids).

`models/harness-models.json` is committed and ships in the package: only model ids a first-party public
source vouches for, never a custom provider or a configuration value. `bin/model-map.mjs` rewrites it
(Claude is probed, at a cost, only for another Claude Code version or an entry older than 14 days; a
probe that fails or gives nothing is not repeated for the same version within 24 hours, recorded in the
state root as `model-map-probe.json`). The sources:

| Harness | Source of the public ids |
| --- | --- |
| claude | each alias id must appear whole, with or without its `[1m]` suffix, in `platform.claude.com/docs/en/about-claude/models/overview.md`; a rejected one is warned by alias name |
| codex | the catalog shipped inside the Codex binary (`codex debug models`, bundled only), asked with an empty `HOME` and `CODEX_HOME`; `models_cache.json` is not read |
| opencode | `opencode.models` of `models.dev/api.json`, without the entries marked `deprecated`; `opencode models` is not run, the binary only gives the version |
| kilo | the listing from an empty home, intersected with `api.kilo.ai/api/gateway/models` |

The fetches are plain GETs that send nothing about the user. A harness that is absent or fails, or
whose source cannot be read or vouches for nothing, keeps its previous entry. `.githooks/pre-commit`
runs the refresh on every commit except a partial one (`git commit <path>`). A clone turns the hook on
with `git config core.hooksPath .githooks`.

**Declared deviations, evidence and verdicts.** Every brief ends with up to six short evidence lines (earlier tasks of
the class, the cost against the tier below, for an exploration what it measures and how `strategy explored --result
same|different` settles it) and one `to deviate:` line naming the flag for a different choice. A deviation is declared,
never silent: `--decline-upgrade "<reason>"` stays below a step-up or exploration (recorded as `declined`, listed by
`report`), `--area-reason` / `--complexity-reason` keep a lower area or level, `--reopen "<reason>"` reopens approved
work. On Claude Code a subagent start is matched to a dispatch of its role that no start used yet and that printed
the family of its `model`: the latest open one (unused, and not superseded: below), or an earlier open one whose route
(its tier) is not weaker than the latest open one's, the latest such; the start uses that dispatch up. With none, the start is refused (unless no
dispatch of the role printed a Claude model), so parallel starts of one role routed apart each need their own
dispatch. A start whose prompt carries the brief of an unused dispatch (its marker, or its first line) takes that one first,
in any order: of several carried ones the strongest route, then the latest that printed this call's model, then the
latest. A later `--decline-upgrade` dispatch of the same brief answers the stronger one while that one, or a newer one of
the brief, is open: the stronger one is then not owed. A weaker dispatch is taken by its brief only when
every later, stronger one has another brief and no BLOCK and no `--reopen` lies between them in the decisions file.
A superseded dispatch seats no start, by its brief or by its model: a dispatch is superseded once a dispatch of its role
and brief, recorded after it and no earlier than that brief's last `--decline-upgrade`, has a stronger route, whether a
start used that one or not. "Stronger" means the tier, not the model or the effort. With none open
(each is used or superseded), one refusal text asks for a new `dispatch`; a weaker dispatch recorded after the stronger one is
a new decision and seats its start once the stronger one is used. A dispatch without a brief is not covered by this rule.
Every model refusal names one next step. With a dispatch open, that step was tried with the same pairing before it is named:
this prompt on the model of an open dispatch; else the start of another dispatch, with that dispatch's own brief (the refusal
prints its marker line, or asks for its first line). With none open it is a new `dispatch`, which nothing tried: the refusal
promises no result, and the start is checked again. A start that does only what each refusal says is refused at most once
more than there were open dispatches when it began, and no text comes twice with no other start in between.
After `sonnet` (area none) then `opus` (area security), both with no brief, the `opus` start goes first, then the `sonnet` one.
Known gaps of this pairing:
- Several stronger dispatches that wait take one named step each: after `haiku`, `sonnet` and `opus` with no brief, the `haiku` start is told `opus` first, then `sonnet` first.
- A prompt with another brief may start on a dispatch with no brief: after `sonnet` with brief A and `opus` with none, an `opus` start with brief A uses the `opus` dispatch. A refusal may name such a dispatch too: after `haiku` with none, then `sonnet` and `opus` with brief A and the `opus` one started, a `sonnet` start with brief A is told `haiku`, not a new `dispatch`.
- A brief refusal may be followed by one model refusal: after `haiku`, `sonnet` and `haiku`, all with brief A, a `haiku` start with no brief is told the brief first, then, with it, `sonnet`.
- After an APPROVE, a `--reopen` dispatch with a weaker route than an older open one of the same brief is followed by one model refusal: after `opus` with brief A, then `sonnet --reopen` with brief A, a `sonnet` start with brief A is told `opus`.
- With no model in the call or a prompt the hook cannot read, the step is named without a check of the brief: after `opus` with brief A, a `haiku` start with an unreadable prompt is told `opus` and not the brief; after `sonnet` with brief A and `opus` with none, a start with brief A and no known model uses the `opus` dispatch.

`--brief-file <path>` routes on the brief too (the larger complexity of request and brief) and prints a marker
line; the start that uses that dispatch must carry the brief's first line or that marker. A review dispatch routes at the floor of the files
the implementers changed when the implementation declared a lower area, and records `under_declared`.
Known gap (t234): a shard dispatched with `--area none` and false `--files` can edit files of a risk area below that area's
floor. Nothing refuses the write: only the review's `under_declared` check catches it afterwards and routes the review at the
real floor. The closing step, a flow-gate check on each write against the area its dispatch declared, is not done.
`llm-orchestrator review record --verdict APPROVE|BLOCK [--findings N]` records the reviewer's verdict. APPROVE means the
review found nothing: an APPROVE with `--findings N`, N > 0, is refused (exit 1) and says to record a BLOCK. After an
APPROVE that stands (no BLOCK left open before it) a new implementer start is refused unless its dispatch says
`--reopen "<reason>"` or it is the first start of a planned shard that has not started yet; when the plan was too small,
`--reopen` declares the added work. After an APPROVE recorded over a BLOCK the command says that `run close` decides, never that the work
is delivered. The first implementer round after
a BLOCK with findings (or a security records BLOCK) of the run, with no implementer started since that BLOCK, owes no
`--reopen` and no fix-loop breaker (no plan dispatch, no class-level brief): the review's finding list is its decision. It
owes one step, the `systematic-debugging` load in the main thread (`fix_round`) when the skill is not loaded in the run and
not waived; once loaded it is not owed again. From the second BLOCK in a row the review streak holds as before.
A dispatch of a money area (`payments`, `in-app-purchase`, `store-billing`, `refund`, `entitlement`) prints a `next:` line naming
`llm-orchestrator e2e`, and the test-engineer and provider-webhook-specialist briefs carry the sandbox minimum (see
[Definition of done](#definition-of-done)).

### Reviewer line grammar

The older form of a reviewer's final message, still read. The reader runs its BLOCK scan over every line first, the lines
of a json block included; a message with no json block is read by this grammar alone. The briefs teach only the json
block (policies/verification.md, Reviewer grammar).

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

**The json block.** It counts only when the quoted key `"verdict"` with its colon stands once in the message, in a `json`
fence whose closing fence is the last non-blank line and whose opener has at most three spaces of indent and stands in no
other fence; the text parses, with exactly the keys verdict, findings and checks; the verdict is `APPROVE` or `BLOCK`; each
finding has exactly rank, place, problem and fix as non-empty strings, the rank a rank or severity word; APPROVE goes with
no finding and BLOCK with at least one; there is at least one check, not empty and not a placeholder; and the block holds
no `\u` escape. A message that holds the quoted key and fails a clause is owed (`block`, with the clause as `class`:
key_repeated, not_last, no_json_fence, nested, key_outside, escape, not_json, keys, verdict_value, finding,
findings_with_approve, block_without_finding, checks, finding_outside). A check that only says none, n/a, todo, not run
or no checks were run is a placeholder (matched whole, in any letter case); a unicode escape is an odd run of backslashes
before a `u`; the info word `json` is read in any letter case. **Before an approving block is accepted** each line above
it is read alone, in the block's own words and no other: the message stays owed (`finding_outside`, with the line) when a
line holds BLOCK in capitals as a word, a rank or severity key before `:`, `=` or `|`, or a rank or severity word as the
first word of the line or of a table cell (after a list marker, a markdown checkbox and markup) followed by `:`, `|`, a closing bracket or
markup, a spaced dash or the end. The reader stops there: no synonym is searched (level, priority), so
a prose finding beside an approving block reads as an approval, and the block is otherwise the reviewer's own answer.
Accepted costs, fail-closed: a check string that holds a plain record
(a rank key, a colon and a rank word) makes the review a BLOCK; a check string that names the other outcome on the line
of the quoted key, or any text after the closing fence, loses the approval until it is recorded by command. A line of the line grammar that blocks, beside a block that says the opposite or one that does not count, keeps the
review blocked with its rank unread (it counts as a major, or as a blocker when a record line names one). The checks are read for their shape only: no check is matched against a command the gate saw. Each verdict entry
says which path decided it (`via`: `block` or `grammar`), so the line grammar can be dropped on data.

### Reviewer grammar: bounds and known gaps

Every bound on the state the review fold reads keeps the strict side, or is a known gap pinned by a test
(tests/reviewer-grammar.test.mjs):

- **Verdict reader (substring proof with a plain check, fail-closed).** `readVerdict` (lib/security-review.mjs) parses no
  record to let an APPROVE through, parses no gap, delimiter or bracket, and decodes nothing. Invariant: a message reads
  APPROVE only if its raw last non-blank line is exactly the colon APPROVE line outside an open fence, and every other line
  is plain (holds none of `&`, `\`, `<`, `](`, `][`, an encoding-capable non-ASCII character (class `compatibility`, below), a
  Unicode tag character (class `tag`: the whole Tags block, U+E0000 to U+E007F, unassigned code points included), or a bidi
  control (class `bidi`: the Unicode Bidi_Control property, U+061C, U+200E, U+200F, U+202A to U+202E, U+2066 to U+2069), so
  LRM, RLM, ALM and a language tag on a line but the last leave the verdict owed), and the raw ASCII
  letters of those lines, joined across line breaks (S1), hold none of the words `verdict`, `rank`, `severity`. The message
  is split on every line break (CR, LF, VT, FF, NEL, LS, PS). S1 is the raw text's ASCII letters a-z, lower case, so a key
  word split by an invisible character, a combining mark, spaces, markup or a line break, or standing inside another word,
  is a hit. A non-ASCII character is encoding-capable (class `compatibility`) when its NFKD holds an ASCII letter or digit
  and either its NFKD differs from its NFD (compatibility form: fullwidth, circled and math letters, ligatures,
  superscripts, ordinal indicators) or its NFD is entirely ASCII (a singleton such as U+212A KELVIN SIGN), or one of its
  forms under repeated compatibility, canonical, composing (NFC, NFKC), upper-case or lower-case steps is entirely ASCII with a letter or digit
  (U+0131, U+00DF; U+1D6A4 and U+1E9E in two steps); a canonical letter-plus-mark accent (U+00E9,
  U+0130) stays the stated gap.
  Non-ASCII punctuation and other scripts (Greek, CJK, emoji, dashes, curly quotes, a fullwidth colon) stay plain.

  Threat model: the reader defends against an accidental or cooperative reviewer, an LLM that writes a finding in a garbled
  form. It does not defend against a reviewer who deliberately obfuscates with an unbounded set of encodings. A character
  that could encode a letter makes the message owed instead of being decoded: ten review rounds found one more edge case in
  each decoder of entities, escapes, comments and link tails, and a closed class of refused characters needs no decoder.

  The reader counts the characters each pass reads in the exported `READER_SCAN` counter, which the tests hold linear (no
  wall clock): at most six characters read per input character, plus a bounded cost (its NFD and NFKD output and the strings
  of its form closure) for each distinct non-ASCII code point the plain check tests, once per message. Each message is read
  in this order, first match wins:

  | Message | Reads as |
  | --- | --- |
  | a raw line (the last one included) with a plain finding: `rank` or `severity` in any letter case with no ASCII letter or digit before it, at most six of space, tab, `*`, `_`, a backtick or a quote, an ASCII colon, at most six characters, each one of those or `(` or `[`, then a rank word (blocker, major, minor, nit, high, medium, low, in any letter case) with no ASCII letter after it (a digit may follow) | BLOCK (a finding) |
  | a raw line with a plain verdict key (`verdict` in any letter case with no ASCII letter or digit before it, the same filler and colon), then BLOCK in any letter case with no ASCII letter after it (BLOCKED is not read, BLOCK2 is), where at least one such form on the line has no APPROVE after it (APPROVE in any letter case, as a whole word: no ASCII letter or digit either side) | BLOCK |
  | a plain verdict key line whose text after the key and its colon (the same filler and colon) names both a BLOCK word (no ASCII letter or digit before it, no ASCII letter after it) and APPROVE (as above), where every BLOCK form on it has an APPROVE after it or it holds no BLOCK form (in either order of the two words: `verdict: BLOCK APPROVE`, `verdict: APPROVE BLOCK` and `verdict: maybe BLOCK or APPROVE` all read ambiguous) | owed, `ambiguous` |
  | a key word in S1 of the lines but the last non-blank one, with a raw key (no ASCII letter or digit before it, then at most six of the same filler) before `=` or `\|` on one of them | owed, `weak_key` (a label only) |
  | a key word in S1 of the lines but the last non-blank one | owed, `key_elsewhere` (the line holding the key's first letter) |
  | a line but the last non-blank one that is not plain | owed, `encoded` (the first such line, and the class: `&`, `\`, `<`, `](`, `][`, `compatibility`, `tag` or `bidi`) |
  | the last line inside a code fence (``` or ~~~) left open above it, by CommonMark's reading or by a looser one that takes any indent | owed, `open_fence` |
  | a last line that is not exact | owed, `last_line` |

  An APPROVE needs the last non-blank line, with `*`, `_` and backticks deleted and trailing white space and any trailing run of `.` and `!`, with white space around it, dropped, to match
  `^ {0,3}verdict[ \t]*:[ \t]*APPROVE$` (key in any case, token in upper case, a colon only: `verdict = APPROVE` is owed),
  tested on the raw line with no normalisation. Fences only refuse an APPROVE; they never hide a line. A key hit with no
  plain BLOCK reads owed, never BLOCK: a rank word after a key in a letter skeleton is true of almost any message, and a
  false BLOCK costs a fix round. A BLOCK lifts only by the review lift rule (`REVIEW_LIFT_RULE`, lib/review-tokens.mjs),
  while an owed review lifts with no change by `llm-orchestrator review record --verdict APPROVE` recorded since that
  reviewer started, or by a new run of the reviewer.

  A message with no verdict is owed for the first of these reasons, which the reviewer's end writes as an `owed` decision
  entry (no verdict: the review fold passes over it) and the close's hold names: `over_limit` (past the limit, 163,840 UTF-16 code units;
  derived from `MAX_HOOK_PAYLOAD_BYTES`), `empty`, `ambiguous`, `weak_key`, `key_elsewhere` (with the line number and the line, 80 characters),
  `encoded` (the same, and `class`), `open_fence`, `last_line` (the last line is not the exact APPROVE line, quoted). A
  SubagentStop payload past `MAX_HOOK_PAYLOAD_BYTES` is not parsed: the gate reads the top-level string fields named in
  `SNIFF_KEYS` (lib/review-tokens.mjs: `hook_event_name`, `agent_id`, `agent_type`, `session_id`, `cwd`,
  `agent_transcript_path`) from the bytes (a field nested in `tool_input` or `tool_response` is never read) and
  handles it as an end whose message is past the limit; a reviewer's end is owed (`over_limit`). The structured parse (`reviewRecords`) only counts the records of a BLOCK with a plain rank or severity line (`records`,
  `ranks`, `where`); when it finds none, those lines are counted. `security` names the seat: the run's last review dispatch
  before that reviewer started (`--area security` or not), or the severity vocabulary when no dispatch is known; the hold
  names the security verdict rule only for the security seat, else agents/code-reviewer.md. A BLOCK entry carries `line`,
  the first line that decided it (80 characters), which the close refusal quotes.

  Stated consequences. The invariant is "no hidden key", not "no finding": an obfuscated real finding (a key that is not
  plain, or any encoding-capable character) reads owed, and `review record --verdict APPROVE` lifts it with no change, so
  a deliberately hidden finding can pass that way; a reviewer that hides a finding can also leave the keys out, and no
  grammar sees a finding with no key. The cost of the plain check: a clean APPROVE whose body holds `&&`, `<`, a
  backslash, `](`, `][` or an encoding-capable character (such as a ligature, a superscript, a fullwidth letter, dotless i
  or sharp s) reads owed
  (`encoded`), and one command lifts it. Clean prose that holds a key word (ranking, frankly, the severity of, fp_verdict, a
  file name such as review-verdict-holes.test.mjs) reads owed; self-reviews of this repository often do, and owed costs
  one command. A clean APPROVE that quotes a plain record in prose reads BLOCK; it clears by a trivial change plus a rerun
  of the reviewer, or by the user's `tools skip review`. Known gaps: letter homoglyphs (the Cyrillic letter U+0430 for the
  a of `rank`, Greek and other scripts' look-alike letters) and accented Latin letters are not folded; percent-encoding,
  base64, rot13 and leet stay ASCII letters that S1 reads raw and that never spell the words; visual ASCII-only tricks
  (reordered words) beyond what S1 joins are not seen; non-HTML markup dialects that hide letters without the listed
  characters hide none from S1, which sees the same letters; a fence dialect other than CommonMark around the final line (an
  HTML block, a list item's fence, a backtick fence whose info string holds a backtick) is not modelled.
- **Lifecycles.** A subagent's start and stop are keyed by its id and its lifecycle (`agent_stops`, the 50 agents stopped last):
  a resumed agent's start and stop are new events, a second delivery of one is dropped. A stop with no `agent_id` (no harness
  sends one) has no key: each delivery logs an end that owes a verdict.
- **Review log.** Cut to 64 marks, change and start marks first, then ends a verdict paid; an end that still owes is never cut,
  up to 128 marks, and past that the two oldest become one end owing one verdict since the earlier start. Known gap: a paid end
  that leaves the log frees its verdict, which may then pay a later end that overlaps it.
  Known gap: verdicts pay the ends in order, the oldest first, so the verdict of a later reviewer can pay an earlier end
  whose own recorded entry was lost.
- **Lost BLOCK.** The run keeps which verdicts it read (`block_read`: the open BLOCK and the last 64 verdicts, by their time,
  verdict and order in the file), so a BLOCK whose line leaves the decisions still holds the close and a fix round, whatever the
  clock says, until a new verdict is recorded. Past 64 the hold also stays, never lifts, while the file holds no more
  verdicts than were read before those 64; the way out is the user's `tools skip review`.
  The run also keeps that a reviewer was dispatched (`review_dispatched`), so a reviewer that ends with no verdict still owes
  one after its dispatch left the file, until a verdict is recorded.
  Known gap: a BLOCK dated in the future (the clock went back) whose line is still in the file holds until the clock passes
  its time, or until the user's waiver.
  Known gap: an approved run that a new topic replaces is written to the history with no new check of its other close duties.
- **Starts.** A reviewer whose start left the bounded start map (`agent_started`, 50) is read with `since` null (unknown; an
  older version's 0 is read the same): its BLOCK sets aside every APPROVE by command before it, and takes in a BLOCK by command
  no further back than the run's last reviewing dispatch, so an earlier round's BLOCK keeps its count in the streak; its own
  APPROVE settles no BLOCK (nothing shows it started after the change); its end owes a verdict recorded from its end on. A resume list past 20
  (`resumed_reviewers`) only stops a resumed reviewer's check from counting as a review. `shards` (100) is telemetry only.
- **Seen window.** `seen` keeps 64 keys: a second delivery of one event arrives within milliseconds; one later than 64 keyed
  events would be taken again (one more shard row, one more end owing a verdict: the strict side).
- **Dispatches.** A used dispatch that leaves `used_dispatches` (200) leaves its time as `used_floor`: no dispatch recorded at or
  before it pays for another start. The decisions are read per run before any cut (`readDecisions`, 5000 entries of a run).
- **Names.** `reviewer_by_name` keeps the last reviewer a name started; agent ids are hashed to 12 hex digits (48 bits), where a
  collision between two agents of one run is not a practical case.
- **Generic reviewers.** A generic agent used as a reviewer earns no review start credit, so its end logs nothing and the close
  stays held for the missing review.
- **Ties.** A change in the millisecond of a verdict goes before it (no fix for that verdict); a reviewer start or end in the
  millisecond of a verdict goes after it (an APPROVE in the millisecond of a start does not count; the reviewer's own verdict
  pays its end).
- **Harnesses.** OpenCode and Kilo send no SubagentStop: nothing is read there and the recorded verdict stands alone. Codex may
  send an empty `last_assistant_message`: no line is read and the end stays owed until a verdict is recorded.

## Work items

One list per project, `.orchestrator-run/todo.json` (local, gitignored, never in `report`), so nothing known stays unfinished and every gap, issue or bug seen on the way is kept. Titles are the model's own short words (at most 160 characters), never a prompt or file contents; evidence, reason and direction are at most 200 characters. Ids run `t1`, `t2`, ... and are not reused, not even after the list was damaged: a counter file beside it (`todo.next`) keeps the next number, and every damaged list is kept (`todo.json.bad`, then `todo.json.bad.1`, ...). The counter and a list's `next` read only a whole number from 1 to 1000000000 (anything else is ignored, never written); the last id is `t999999999`, after it `todo add` is refused with a message, an id is never reused or dropped silently, and a counter that cannot be written refuses `todo add` (`done`, `drop`, `handoff` and `assess` never write it). Each item also carries `session`, an optional opaque key (12 hex characters, the short hash the request files use for a session) of the session that added it, taken from the environment of `todo add` (`LLM_ORCHESTRATOR_SESSION`, `CLAUDE_CODE_SESSION_ID`, `CLAUDE_SESSION_ID`, `CODEX_SESSION_ID` or `CODEX_THREAD_ID`); it is absent when the command ran with none. Titles stay in `todo.json` only; the orchestrator speaks English, so titles, evidence and reasons are written in English, the model mapping the user's language onto them. A directory at the name `todo.json` is never deleted or overwritten: every `todo` command but `todo repair`, `todo list` (with `--all` or `--json` too) included, exits non-zero with a message naming `.orchestrator-run/todo.json` ("is a directory, not a file") and writes nothing. In a project that opted out (`.orchestrator-off`, `LLM_ORCHESTRATOR_OFF` or an `orchestrate-core: off` line) `todo add` prints one line, writes nothing, makes no `.orchestrator-run/` and exits 0.

```bash
llm-orchestrator todo add --kind task|finding --title "<what>" [--note "<what it must cover>"] [--source user|discovery|check|research|review|self|assistant] [--severity high|medium|low] [--impact none|extends|conflicts [--direction "<adjusted direction>"]]
llm-orchestrator todo list [--all] [--json]      # open items first, then handed-off ones; --all adds done and dropped
llm-orchestrator todo done <id> --evidence "<the check that proved it>" [--other-session]
llm-orchestrator todo drop <id> --reason "<why it is not needed>" [--other-session]
llm-orchestrator todo handoff <id> --owner user --reason "<what the user must do>" [--other-session]   # a finding only, to the user only; a task is done or dropped (a surface deferred to the user is added handed off)
llm-orchestrator todo assess <id> --impact none|extends|conflicts [--direction "<adjusted direction>"] [--other-session]
llm-orchestrator todo repair                      # only when the gate says the list cannot be read
```

- **A list that cannot be read.** A `todo.json` that is there and is a directory, a link, closed to its owner or not a valid list never counts as empty: the turn end (bounded like the Stop block below) and `run close` (every time) hold for a session with a key, and the message names the file and `llm-orchestrator todo repair`. That command opens a closed file again with its items; anything else it renames to `todo.json.unreadable-<time>`, never written through and never deleted, and the items still open are added again. A missing file is no items.

- **`todo add`** takes `--kind task` (the default source is `user`) or `--kind finding` (the default source is `self`). A task from the user added while other items are open needs `--impact`: `none` (independent of the work in progress), `extends` (it widens it) or `conflicts` (it changes the direction, and `--direction` then carries the adjusted direction). A gap, issue or bug seen on the way is added at once as a finding (`--source discovery|check|research|self|review`), even when it is separate from the task. The source `assistant` marks work the assistant owns and has not done yet (`impact set --verdict deferred --owner assistant` adds one). `--note` (one line, at most 400 characters) says what the item must cover; `todo list` prints it under the item, and the end-to-end item carries the sandbox minimum in it. At most 200 items are open or handed off per session, and 1000 across all sessions.
- **`todo done`** needs the check that proved the item (`--other-session` for another session's item, as for `drop`, `handoff` and `assess`); **`todo drop`** and **`todo handoff`** need a reason. A `todo drop`, `todo handoff` or `todo done` of a finding with source `review` within 60 seconds of its `created_at` is refused (see Review below). A done or dropped item is not changed again. A finding is fixed in the run: there is no hand-off to a later run or batch, and `todo handoff` is refused without `--owner user` (an action the user alone can do: a key, a publish, their own config). A handed-off finding stays on the list: it is shown at the next `run start` and in every `run close` answer, and can be done or dropped, or handed to the user again with a new reason. One handed off with no user owner (a record of an earlier version) is shown as NOT done, to be done now; it holds no run. **`todo assess`** records or revises the impact of an open item.
- **Intake nudge.** When a real prompt arrives while the list holds open or handed-off items, with a typed run open, a light run (the prompt closes it, but the items still wait) or none, the hook adds one note to that prompt: the item titles (five at most, then "and N more"; every waiting item, whichever session added it, keyed or not), the line that only an item with the session's key holds its turn end and `run close`, and the instruction to add the request with `todo add --kind task --impact ...`, assess how the request fits the work in progress, keep going on the open items and do the new one as well. A bare confirmation (up to four words, or only a confirmation), a prompt a task or a subagent generated, and a subagent's prompt get none.
- **Whose items.** Visibility is per project, blocking is per session. Every session sees every item (the intake nudge, the `run start` brief, `todo list`). An item blocks (the Stop block, the close refusal) only the session whose key it carries: `session` equals the session's key (`ownsItem` in lib/todo.mjs, the one rule every blocking path uses). That holds whatever run opened the item: a run that ends by any path (a typed run rotated by `signal --prompt-kind new`, a light run the next prompt closes, a trivial run the gate closes at its turn end, a run a `run start` replaces) settles nothing; only `todo done`, `drop` or `handoff` does. An item with no `session`, or another session's, is visible only and blocks no session; a hook payload with no session id has no key and is held by nothing. The run the item was opened in (`run_opened`) only feeds the history counts (see Ledger). The `--impact` rule of `todo add` counts only this session's own open items: a task from the user needs `--impact` while another item of this session is open, and another session's open item does not ask for it. A session holds at most 200 items that are open or handed off (200 per session), and the list at most 1000 across all sessions; `todo add` past either limit is refused with a message. Settling is per session too: `todo done`, `todo drop`, `todo handoff` and `todo assess` of another session's item need `--other-session`, and are refused without it with a message naming the flag; the run-start follow-up note names `--other-session` for the items another session handed off. An unkeyed item (no `session`) and a caller with no session key need no flag: neither can be told apart from the caller's own.
- **Session keys.** Three keys name a session, each for its own store. Work items, decisions and request files use `sha256` of the session id, first 12 hex characters (`request-<key>.md`, an item's `session`). The history ledger uses `session_tag`, an HMAC-SHA256 of the session id under the install's secret key (`signal-key` in the state root), first 12 hex characters, so a ledger row cannot be joined to a session id without that key. The gate's session file uses the raw session id (`.orchestrator-run/sessions/<id>.json`) when it is a plain name (letters, digits, `.`, `_`, `-`, at most 128 characters), and `sha256` of it, first 32 hex characters, otherwise.
- **Keyed adds.** Under the flow hooks (Claude Code, Codex, and the OpenCode/Kilo plugin), a `todo add` whose shell has no session key (none of `LLM_ORCHESTRATOR_SESSION`, `CLAUDE_CODE_SESSION_ID`, `CLAUDE_SESSION_ID`, `CODEX_SESSION_ID`, `CODEX_THREAD_ID` in the hook's environment, assigned in front of the call, or set earlier on the same line) is refused before it runs, with the same command prefixed by the session id from the hook payload: `LLM_ORCHESTRATOR_SESSION=<id> llm-orchestrator todo add ...` (the `npx` form too). The two other commands that add a work item are refused the same way: `impact set` with `--owner assistant` (the deferred surface becomes the assistant's task) and `e2e --answer yes` (the end-to-end task); `impact set --owner user` adds an item already handed off and is not refused. The reason: an unkeyed item would block no session, so nothing would hold it to being done (the shell of Codex, for one, carries no session key). `todo done`, `drop`, `handoff`, `list` and `assess` are never refused, so a blocked session can always settle what holds it. Outside the hooks the CLI still adds an unkeyed item, which is then visible only; `LLM_ORCHESTRATOR_NO_ENFORCE=1` lifts the refusal.
- **Close refusal.** `run close` is refused while an item this session holds is `open`, with its titles (five at most), `todo done|drop|handoff --owner user` and the rule about findings. Unlike the review and verification checks it is refused every time, a second try does not pass it; it is said in the same message as the other missing items. A `run start` that replaces a run is not refused over open items and says nothing about them: the session's items stay the session's, so the new run's `run close` and the turn end hold them. Only the other missing checks of a replaced run (review, strategy card) still refuse the start. On an OPS run whose change is unverified, the first `run close` refusal names the open items too. Handed-off items are allowed: after its JSON line `run close` prints a `NOT done` list of everything left (every handed-off item, from any run, with the user's action or "do it now"; the findings and assistant-owned work this run dropped, with the reason, or still has open), and `run start` prints the follow-ups earlier runs handed off, whichever session handed them off (count, five titles, "assess each against this request"), plus, under `NOT done`, the dropped findings no earlier answer has listed (dropped with no run open, or in a run that ended or is replaced with no list). A finding dropped is listed at the close of the run that dropped it or, failing that, at the next start or close, and is not repeated by later runs.
- **Stop block.** A turn that ends with open items this session holds (whatever run opened them, or none) is sent back with the open titles, saying to continue them (a finding is handed off only to the user, for an action the user alone can do). It needs the session's own run or work of its own in this prompt (a file change, a script, a writing subagent starting): a prompt that only answered a question is not blocked. It is its own kind (`todo`) with its own count per prompt, at most 2 as for the other Stop blocks, restored by a new prompt, by work on the project (a file change, a script, a writing subagent starting) or by a different non-empty open set (a stop that attaches no block, such as a question, a wait, background work or `LLM_ORCHESTRATOR_NO_CONTINUE=1`, does not restore it), not by a read, and counted on the run as `stop_todo`; it takes precedence over the close reminder. It never fires for a message that asks the user or waits for background work, while background tasks run, for a subagent's stop, or with `LLM_ORCHESTRATOR_NO_CONTINUE=1`. OpenCode and Kilo send no real Stop: there the rules are advice in the skill text only.
- **Ledger.** The history row of a run that had items carries counts only: `todo_open`, `todo_done`, `todo_dropped`, `todo_handoff` (the items opened in that run, `run_opened` equal to the run id the project's run file names when it ends, the session's own or unkeyed, never another session's; by status when it ended; the `rotated` close of `signal --prompt-kind new` carries them like every other close) and `stop_todo`; titles are never written.
- **Review.** A review that finds any real defect, a minor one or a nit included, is a BLOCK (`review record --verdict BLOCK --findings N`): the next implementer round fixes every finding, and a new reviewer reviews again, except after minor findings whose fix passes the delta check (policies/verification.md, The delta check); no finding waits for a later round; every finding is settled in this run: when the delta check stands in for the new review, each goes on the work list and is settled there with its check. The close compares the settled items with the largest count one BLOCK of the round named, and says how many are missing. A finding named only by a label beside a block raises the worst rank but does not add to that count, because the label often repeats a finding of the block. `review record --verdict APPROVE --findings N` with N > 0 is refused. An item that is no defect is not a finding: the review says why in its text and leaves it out of the count, and it never goes on the list as a review item to be dropped; an action only the user can do is added with another source (`todo add --kind finding --source check|self`) and handed off to the user (`todo handoff <id> --owner user --reason "<what the user must do>"`). A finding added with `--source review` is not dropped, handed off or marked done within 60 seconds of its `created_at` (`REVIEW_DROP_WAIT_MS` in lib/todo.mjs): `todo drop` refuses it with "a finding is fixed or shown not to be a defect by a later check, not dropped as it is added", `todo handoff` with "not handed off as it is added", `todo done` with "not marked done as it is added", so an add and a settle in one shell call settle nothing. The wait applies to `todo done` too: a real fix (an implementer round, then the check that proves it) takes longer than a minute, so the wait refuses only a done written as the item is added. `run close` is refused while the run's last review verdict is BLOCK, until that BLOCK lifts by the review lift rule (REVIEW_LIFT_RULE, quoted below; the main thread may record the APPROVE); only the user waives this (`tools skip review`). One function holds these rules, `reviewState` (lib/review-state.mjs), and every reader asks it: the close, the fix round (`fix_round`, the fix-loop breaker), the reopen rule (`approved`), the review streak, and the text `review record` and the building brief print. It folds the run's verdicts (`.orchestrator-run/decisions.jsonl`) with the gate's review log of the run (`review_log` in the sealed session state: one mark per stretch of changes, per reviewer start after a change, and per reviewer end, with what was recorded for that end), in order: a BLOCK opens a block; a change after it, then a reviewer start after that change, then an APPROVE recorded after that start settle it; any other APPROVE over an open BLOCK is recorded and ignored (it delivers nothing, the fix round takes no `--reopen`, and it keeps the review streak: the streak counts the BLOCKs since the last APPROVE that counted, or since a `--reopen` dispatch; a command, which cannot read the log, keeps it over any APPROVE after a BLOCK). The sealed log outlives the decisions file: when that file was removed, emptied, cut, or cannot be read, an end whose recorded entry is gone holds the close until `review record` gives its verdict again. A BLOCK recorded by command needs no reviewer end: the gate keeps the time of the last open BLOCK it read (`block_read` in the sealed run), at the end of the shell call that ran `review record` and wherever it reads the decisions, and when that BLOCK can no longer be read it holds the close, the rotation to another task and a `run start` over the run, until `review record` gives its verdict again, whichever it is. The delta check lifts nothing meanwhile. A BLOCK recorded and lost inside one shell call is never read, and holds nothing. The command first makes the file usable: a file closed to its owner is opened again, so its entries stand again, and a folder or a link in its place is renamed to `decisions.jsonl.unreadable-<time>`, never written through; a run-task file that is gone is put back at the gate's next command of the run. A reviewer that ended owes one verdict recorded since it started (by itself before it ended, or by the main thread after, from its answer): until then `run close` is refused with `review_block` and says `record your verdict: llm-orchestrator review record --verdict APPROVE|BLOCK`. The gate reads the reviewer's final message for its verdict by the reviewer grammar (policies/verification.md), where a finding of any rank is a finding, a nit as much as a blocker: a record (`rank:` blocker, major, minor or nit, or the security seat's `severity:`) makes the review a BLOCK (`security_block`, worded as finding records for a rank record); so does a raw line the Verdict reader table (Reviewer grammar: bounds and known gaps) reads as BLOCK, by REVIEW_BLOCK_FORM_RULE (lib/review-tokens.mjs, quoted in policies/verification.md), wherever the line stands, which also sets aside an APPROVE recorded by command since that reviewer started, and a BLOCK recorded by command since then, or after it before the next reviewing dispatch, is the same BLOCK (the larger finding count kept, counted once in the streak, and standing from its own time). Both kinds lift by the review lift rule (REVIEW_LIFT_RULE): Except where the delta check lifts it (worst finding minor or nit), a BLOCK, read from a reviewer's message or recorded by command, lifts only when a change was recorded after it, a reviewer started after that change, and an APPROVE follows: that reviewer's, by its json block or the older last line, or `review record --verdict APPROVE` recorded after that reviewer started; an APPROVE recorded by command between a blocking reviewer's start and its end is set aside. A reviewer resumed after the change counts as started after it. `verdict: APPROVE` is read only as the exact last non-blank line, outside any open code fence, with no other line whose letters hold a grammar key word (see Reviewer grammar: bounds and known gaps, Verdict reader): `verdict: APPROVE with changes (...)`, `verdict: APPROVE or BLOCK` and a fenced `verdict: APPROVE` give no verdict. One reader does it all (`readVerdict`, lib/security-review.mjs). The adversarial skeptic, seated as a reviewer, writes its verdict in the same grammar: holds is `verdict: APPROVE` with no record; holds with conditions or does not hold is `verdict: BLOCK`, with one record per condition or confirmed objection. Known gap: a BLOCK or APPROVE written in prose with no verdict key and colon before it on its line (the forms REVIEW_BLOCK_FORM_RULE reads) is not read: a reviewer that writes APPROVE in prose without a `verdict:` line owes its verdict, and what the main thread records is taken as the review's verdict. The flow gate reads the message, quotes, code fences, headings, tables and JSON included, up to 163,840 UTF-16 code units; a longer message is owed (over_limit). This hold needs a dispatch of a reviewing shard in the run (an end whose recorded entry is gone needs none) and a delivered SubagentStop of a reviewer of work that exists: where the harness sends no SubagentStop (the OpenCode and Kilo plugin), no end is logged and the hold does not apply, except for a lost BLOCK the gate had read (`block_read`). The review log is kept when the gate restores its sealed state after a rewrite, so a run fixed before the restore is released by a new reviewer and its verdict. A command cannot read the review log: `review record` and `dispatch` say that `run close` decides whether an APPROVE after a BLOCK counts. On Codex, where a child starts with no role of its own, a dispatch to a reviewer role on any phase (a reviewing one or not) earns the review start credit for the next child, and a writer role on a reviewing phase earns none: the credit goes by the role alone. An APPROVE recorded with findings by an older version is still read as before: each of its findings goes on the list (`llm-orchestrator todo add --kind finding --source review --title "<finding>"`), and the gate refuses `run close` while that APPROVE's findings outnumber the review finding items the run settled (done with evidence, dropped, or handed off to the user, at least 60 seconds after the add).
- **A review of the fix only.** `dispatch` narrows the brief of a `review` or `re_review` shard (`review brief: fix only`) while the last recorded verdict sent the work back and the worst finding of its round is minor or nit (`fixOnlyReview`, lib/review-state.mjs). A round is new only when the decisions show a writer dispatched after the earlier BLOCK and a reviewer that began after that writer. The fix-only brief is given only while nothing says that the review it relies on missed something (`reportedAgain`, lib/session-signals.mjs): after a complaint of the user on the topic (`complained_at` of its entry, `unplaced_complaint_at` of the session, a prompt that reads as a complaint and has no kind yet, or the row of another session's closed run), or a repair declared with `--reopen`, the next review reads the whole change. A complaint made before the dispatch of that review was covered by it and changes nothing; the fix that answers a later one does not bring the short brief back. A complaint with no known time (the state of an older version), one made at the same moment, or a record that cannot be read: the brief is the full review's. With the fix-only brief the reviewer keeps the first review's seat: the rounds of the topic raise nothing, and there is no exploration and no advisor. What lifts the BLOCK does not change.
- **Files git ignores, in the delta check** (lib/local-script.mjs). When a reviewer ends, the gate reads the ignored, untracked files this run's calls wrote (the newest 300), and at the close after a fix it reads them again. A fix of one the reviewer did not see, or one that changed in no call the gate saw, lifts nothing. For a local script (outside the published package, in no risk area, not hidden, no `.env*`, no instruction file, nothing the gate guards) the lines between the two readings are the lines of the fix, so a shell command is counted. Published is read from each `package.json` above the file, on the safe side: no `files` and not `private`, an entry that covers the file or is a pattern, or a manifest that cannot be read. The sealed state keeps, per file, its path and a keyed hash, and a short keyed hash per line for at most 8 files of 128 KB and 4,000 lines in all, never the text; past the limits a changed file is held. When git does not answer in time at the close, `run close` is refused and says to try again; no new review is owed for that alone. A run opened by an older version has no such reading, so its first minor fix takes a review.

The skill text (`## Work items` in SKILL.md and policies/execution.md) states the same rules for every harness: the final report lists what is done, what was verified, what is NOT done with its reason and what only the user can decide; after a release-sized task on this package, run `llm-orchestrator report` and read the run ledger and the transcript through a read-only evidence agent, add what it finds as findings and fix them.

## Definition of done

A task is done when every surface it reaches is done and verified. The gate holds `run close` of a typed `FEATURE`,
`BUG_FIX`, `REFACTOR` or `DEPLOY` run (never a light or trivial run, never another type) to three things, each refused on
every close attempt until it is settled, each named with the command that settles it:

- **The impact map.** One verdict per surface the change may reach: `llm-orchestrator impact set --surface <name> --verdict changed|unaffected|deferred [--reason "<why>"] [--owner user|assistant]`
  (`unaffected` and `deferred` need `--reason`; `deferred` needs `--owner`), or, for a change with one surface,
  `llm-orchestrator impact none --reason "<why>"`. `llm-orchestrator impact show [--json]` prints the map. A deferral with
  `--owner assistant` adds the work item `surface <name> deferred: <reason>` (task, source `assistant`), which holds the close
  until it is done or dropped; one with `--owner user` adds the item already handed off to the user (owner-only work such as a
  store submission): it holds nothing and `run close` prints it. Narrowing the scope of cross-surface work is such a declared
  deferral, never a silent default. A project without `.orchestrator/done.json` is held too: a run of these types that
  changed a file is refused at `run close` until `impact none --reason "<why>"` or at least one `impact set` is recorded (by
  design: the map is owed whether or not the project describes its surfaces). Waiver: the user's `tools skip impact` after an
  answered question, or `LLM_ORCHESTRATOR_SKIP_TOOLS` naming `impact` in the environment the harness starts with (see
  the waiver snapshot below).
- **The findings of an APPROVE on the list.** See [Work items](#work-items): the close is refused while the findings an
  APPROVE recorded outnumber the finding items the run added (`todo add --kind finding`).
- **The end-to-end question of a money run.** A run is a money run when a dispatch named a money area, a writer changed a path
  that `money.paths` of `done.json` matches, or a writer changed a path that carries a money word. The words are one data table
  (`MONEY_WORD_TABLE` in `lib/done-definition.mjs`): payment, billing, invoice, subscription, purchase, checkout and webhook
  match their forms and compounds (`repurchase`, `prepayment`, `inapppurchase`, `stripeWebhook`; never `purchased`); pay,
  paypal, iap, vat, stripe, trial, tax, refund, paywall, chargeback, payout, coupon, entitlement and receipt match their exact
  forms only (`ApplePay`, `IAPManager`, `VATRate`, `PayPal`, `ChargeBack` are money; `PayloadParser`, `StripedTable`,
  `pinstripe`, `taxonomy`, `trialogue` are not). `pricing` and `ledger` are not words on purpose (a pricing page is UI and
  marketing copy, a ledger often accounting or a log): only the pairs pricing with table (`PricingTable`,
  `pricing/table/Row.tsx`) and ledger with balance (`ledger/Balance.ts`) are money. The two words of a pair stand in one
  path segment, in either word order (`PricingTable` and `TablePricing`, `BalanceLedger`), or the first in a directory and the second in its direct child: `components/table/PricingPage.tsx` is not
  money. A project lists its own such paths in `money.paths`. A `tools skip impact|e2e` counts only after the user answered
  a question that named it, in any language, with these literal words: "impact map" or `tools skip impact` for the first
  (the word "impact" alone names nothing), "end-to-end" or "e2e" for the second. A path is read up to
  4096 characters and each segment up to 255, so the time stays bounded whatever a call names. Only the path relative to the project root is
  read, split at separators, digits, `camelCase` and `UPPERCase` runs. Generated, vendored, test and documentation paths are
  not read for words (`node_modules`, `vendor`, `dist`, `build`, `coverage`, `tests`, `test`, `spec`, `__tests__`, `fixtures`,
  `__mocks__`, `docs`, and `*.test.*`, `*.spec.*`, `*_test.*`, `*.md` files): a change only there asks nothing, unless a
  `money.paths` glob names it. The words are English; a project lists its own words as globs in `money.paths` (`src/<your-money-dir>/**`). The cases are
  pinned in `tests/fixtures/money-path-corpus.json`: a new case is a corpus row and, for a new word, a table row. Its close is refused until the user answered, through the question tool
  and after the last money change, "This change touches money. Run an end-to-end test in a local sandbox that simulates
  production (payment provider test mode, webhooks, API calls)?" (yes / no), and the answer was recorded with
  `llm-orchestrator e2e --answer yes|no [--note "<text>"]`. The gate refuses `e2e --answer` (and the package's
  `bin/e2e.mjs --answer` run directly) until the user answered that question, as printed, in the run: an answer to another
  question does not count, and a money change after the answer needs it asked again. A yes adds the work item `end-to-end sandbox test of the money path` (task, source user) whose note
  carries the sandbox minimum, and it holds the close until it is done (an earlier yes keeps its item only while that item is
  open: after a later money change a new item is added); a no is printed by `run close` as "e2e declined by the user". Only an
  answer the gate let through counts: the gate keeps the answer of the last `llm-orchestrator e2e --answer yes|no` it saw after the
  answered end-to-end question, and an answer in `impact.json` written another way (the script run directly, `bash -c`, a hand-written
  file) answers nothing. Waiver: the user's `tools skip e2e` after an answered question, or `LLM_ORCHESTRATOR_SKIP_TOOLS`
  naming `e2e` in the environment the harness starts with (an `orchestrate-core: skip` line naming it is ignored). The run's
  history row records who waived a hold (`dod_waived_by`: `answer` or `environment`).

  **The waiver snapshot.** For `impact` and `e2e`, `LLM_ORCHESTRATOR_SKIP_TOOLS` is read from the hook's own
  environment (what the harness was started with) at the session's first hook event and again when the hook sees `run
  start`; an id named at either point is kept on the run as `dod_env_waiver` (`ids`, `source:
  environment`); the close reads only that snapshot. A change after the start is ignored, and nothing the assistant runs or
  writes reaches it: an inline `NAME=... llm-orchestrator run close` sets the variable for that command, never for the hook
  process; a shell profile or a harness settings file the assistant writes counts for nothing in the running run. The gate does
  not inspect command text for the name, so searching for it, documenting it or committing a message that mentions it is never
  refused. A light or trivial run, and a run started with no hook environment, have an empty snapshot. The user's two release
  paths, both printed by the refusal: set `LLM_ORCHESTRATOR_SKIP_TOOLS=impact,e2e` before starting the harness and then start a
  new run, or answer a question about it, after which the assistant runs `llm-orchestrator tools skip impact|e2e`.

**The project's done definition.** `.orchestrator/done.json` (optional, committed; schema
`schemas/done-definition.schema.json`) lists the surfaces, with what done means for each and the paths that belong to it, and
the money paths:

```json
{ "surfaces": [ { "name": "desktop", "done": "rebuilt and published on the site", "paths": ["apps/desktop/**"] } ],
  "money": { "paths": ["server/payments/**", "**/webhook*"], "e2e": "what a sandbox run must cover here" },
  "notes": "free text" }
```

A glob: `**` as a whole segment matches zero or more segments, `*` and `?` stay inside one segment (a `**` inside a segment is
one `*`), every other character is literal. `money.paths` holds at most 64 globs of at most 256 characters and 32 segments; a
glob past a cap is ignored with one warning that names it (`run start` and `doctor` print it) and the word table keeps
working; a path longer than 4096 characters matches no glob. An `impact.json` that cannot be read (a directory, not JSON) is
read as empty and the refused close says so; the next `impact` or `e2e` command moves it aside and writes a new one.

With the file, every listed surface needs its own verdict and `impact none` is refused (the refusal names the surfaces and
the `impact set` command); without it, any verdict or `impact none` is a map. `run start` prints the definition (each
surface and what done is for it); `run close` prints the surface table (surface, verdict, owner, reason) and the e2e answer for
the final report. Paths are globs relative to the project root (`**` any number of segments, `*` and `?` within one). A file
that is not valid JSON or does not fit the schema reads as no file and never blocks; `doctor` reports it as malformed. The map
and the answer are kept per run and session in `.orchestrator-run/impact.json` (local; `$defs/impactFile` of
schemas/flow-ledger.schema.json), the reasons in the model's own short words.

**The sandbox minimum** (the e2e work item, the refusal and the money briefs carry it; generic, for any provider): the payment
provider in test mode with a local webhook listener (for example `stripe listen`) forwarding to the local server; provider
webhook events delivered with valid signatures and with an invalid signature, which must be refused; store and in-app purchase
notifications replayed locally with signed fixtures (Apple signed transactions, Google real-time developer notifications); API
calls through the real HTTP routes, not by calling functions; the paths success, card decline, 3DS/authentication required,
cancel, refund, duplicate webhook delivery (idempotent), out-of-order delivery and a second trial or duplicate purchase refused;
a controllable clock for trials and renewals; the database state asserted after each path; teardown of every resource created;
the report labels each layer REAL (a real provider test-mode call) or SIMULATED (a local fake) and states what was not covered.
Never use live keys or real cards, and never print secrets.

A promise to "test before enabling" is not visible to the gate, so it is a rule: enabling a money feature in production is a
work item `enable <x> in production` that waits until the end-to-end item is settled.

**The final report** (SKILL.md and policies/execution.md, "Definition of done") shows the surface table, lists the
owner-only items and the assistant-owned items that are not done as two separate lists, never uses the completion words
done, complete, live or ready while an assistant-owned item is open, and shows that the tool route (MCP, CLI, browser) was
tried before a step goes to the owner.

## The user's request

A brief written by the main thread is a summary, and a summary drops the exact strings a task requires.
So the flow gate collects every real user prompt since the last run closed (generated prompts, a payload without
a prompt and a bare slash command add nothing; the total is capped at 200 KB with the cut noted) and, at a typed
`FEATURE`, `BUG_FIX` or `REFACTOR` run start, writes them in order to the session's own file,
`.orchestrator-run/request-<hash of the session id>.md` (mode 0600, in the ledger's gitignored folder). A later
prompt of the open run is added to it; closing the run or ending the session removes it. A subagent start for a role
that writes the change (an `RW` role in `registries/agent-roles.json`) or reviews it (reviewer, skeptic) is refused
unless its prompt contains that file's absolute path or a MemPalace drawer id (`drawer_<wing>_<room>_<hex>`; the
hook cannot call MCP, so the file is always written, and the main thread may store the request as a drawer in wing
`<project>`, room `requests`, as text only and only when it holds no credentials). Nothing is refused when the file
does not exist, for a resumed task or a read-only role; `LLM_ORCHESTRATOR_NO_ENFORCE=1` waives it. The refusal joins
the card and `--area` refusals in one message. `dispatch` cannot see the harness's session: it names the file of the
session in `LLM_ORCHESTRATOR_SESSION`, `CLAUDE_CODE_SESSION_ID`, `CLAUDE_SESSION_ID`, `CODEX_SESSION_ID` or `CODEX_THREAD_ID` (the first set
one with a file). With none set it names the request of the only live session of this project, as the gate recorded it in the state root;
otherwise it names no file and says so, never another session's. The refusal always names the right one. The implementer, test-engineer and reviewer charters say to read the request
first: exact strings in it are requirements.

## Advisor, strategy cards and the frontier budget

A frontier model (tier F: Fable, Astra and their equivalents) is consulted at a decision point, and what it decides is kept, so the normal model handles that kind of task next time. Three things make that work without raising consumption:

- **The frontier tier advises; the routed tier works.** The `advisor` role (read-only, F T3) receives a decision packet of at most 50 lines at a plan, design, hypothesis, synthesis or analysis decision, at most twice per task, and only when no usable stored strategy matched and the task is COMPLEX, CRITICAL or novel — or after a failed verifier that one step up the escalation ladder did not fix.
- **Strategy cards are written once, from real work.** The advisor's answer *is* the strategy card: cues, single steps written as "when cue, do action, check result", traps and a verification, in at most 60 lines and with no finished output. What a later task of the class teaches is added to the same card (`strategy extend`). There is no replay and no with-and-without comparison run. A card starts `provisional` and is validated by the next real task of its class, on the normal model, through the gates that task runs anyway.
- **The cap is counted.** The cap is for tier F seats on normal tasks: an advisor dispatch (kind `advisor`) and a model the user asked for (kind `user-request`, `dispatch --user-model`) are outside it, and an equal-score F seat is inside it. At most 10% of a calendar week's dispatches (from Monday 00:00 UTC; a line with a missing, unreadable or future time counts in the current week) may run on tier F, one shared count for all frontier models, and at most 3% may be exploratory upgrades of small tasks, inside that 10% and only while frontier use is under 7%. A frontier dispatch that a risk floor requires always runs and is counted. A cheaper equal-score swap onto tier F (ledger kind `equal-score`) is paid frontier work: it is counted against the cap, and a spent cap refuses it and keeps the mapped seat; `budget status` still lists these apart (`equal_score`), and the kind is valid only on tier F with `--swapped-from <model:effort>` and `--saves <usd>`. `budget reset` starts the count again when the user asks; the weekly reset stays.

```sh
# For a decision shard, or any shard about to use tier F: inject a card, consult the advisor, explore, or run as routed
node bin/llm-orchestrator.mjs strategy decide --task-type FEATURE --phase plan --area api-crud --tags rest,pagination --complexity COMPLEX --task T-42

# Only for a subagent started without `dispatch`, which writes the line itself: check the cap and record it (exit 2 = refused, nothing written)
node bin/llm-orchestrator.mjs budget spend --tier S --signature "FEATURE/plan/api-crud" --task T-42
node bin/llm-orchestrator.mjs budget status

# After the task passed its gates: extend the card that covers what was learned, or add one. The close scores a used card
node bin/llm-orchestrator.mjs strategy extend --id s-0123456789 --trap "The mistake made here, and what to do instead"
node bin/llm-orchestrator.mjs strategy add --task-type FEATURE --phase plan --area api-crud --tags rest,pagination --title "Endpoint beside an existing resource" --file card.md
node bin/llm-orchestrator.mjs strategy outcome --id s-0123456789 --result none   # only when the card was not the cause of the verdict
node bin/llm-orchestrator.mjs strategy list
```

| Command | What it does |
|---|---|
| `strategy decide` | Matches the task to stored cards and reads the budget, then answers `inject`, `advisor`, `explore` or `normal` with the reason, and prints the `signature` and the normalised tags to reuse. `--task-type` is one of the ten task types, `--phase` a phase of the flow by its name or its workflow label ("Plan / design"), `--area` a risk-floor area or left out; an unknown value is refused with the accepted list. `--novel` sends a decision to the advisor; `--verifier-failed` does so only for a COMPLEX or CRITICAL task or together with `--escalated` (the ladder below the frontier was tried); `--consults <n>` says how many consults the task already used; `--task <id>` keeps sibling shards of the same task from counting as repeats of its class; `--reopen TEXT` says the task repairs work the run already delivered (`dispatch --reopen` passes it on): a fix round, never explored, also while planned shards are left; `--json` prints the machine-readable form On `inject` it prints the card block; `dispatch` does too (`card_block` in `--json`). A subagent started for a `dispatch --role` (same role) must carry the card id and steps in its prompt, or the flow gate refuses the Claude Code `Agent`/`Task`, Codex `spawn_agent`/`spawn_agents_on_csv` or OpenCode/Kilo `task` call. A new prompt or `run start` ends the refusal. A requirement without a role, a resumed `task`, a retired or unreadable card, or a prompt the hook cannot read blocks nothing; `LLM_ORCHESTRATOR_NO_ENFORCE=1` waives the refusal. |
| `strategy advisor` | Prints the advisor's full brief for a decision `--packet <file>` and how `--harness <claude\|codex\|opencode\|kilo>` can reach a larger model: a subagent on the frontier `--model <id>`, that harness's own headless CLI, or, with no larger model exposed, a declared degraded same-model consult. `--run` executes the headless CLI and prints the answer; it first spends from the budget (`--tier <F\|X>`, default F) and exits 2 without calling the model when the cap is spent by an exploration (an advisor consult is outside the cap and never refused). `--existing <id>` (`--scope` as for `show`) and `--exploration` ask for same-or-different direction against a stored card |
| `strategy consider` | Records, before an advisor consult, what the look at the near cards and memory found: `--card <id>` (use that card, `--scope` as for `show`: a dispatch of the class injects it and skips the learning step's advisor consult; a review streak's advisor still starts) or `--none --reason "<why nothing fits>"` (continue the advisor call); `--memory-checked` says the project memory was searched too. It needs an open run, `--task-type` and `--phase`; an unknown or a retired card, `--none` without a reason, or neither flag exits 1 and records nothing, so an earlier decision stands; the refusal of a retired project card names a live global one with its id. A card that was retired or lost after the decision is not injected: `dispatch` says so in a note and keeps the learning step's own answer |
| `strategy match` | With `--near` it also lists the cards near the task (`near`: id, scope, signature, title, and why it is near: a shared tag, the same area, or the same type in another phase), retired and stale cards left out. Without it: one card or none: exact task type, phase and area (or a wildcard on the card), then enough shared tags. A task without tags matches nothing. When no card matches that way, an execution phase takes the card of the decision phase that feeds it (same task type and area, two shared tags): FEATURE `plan` to `tdd`, `implementation`, `mechanical`; BUG_FIX `hypothesis` to `fix`, `regression_test`; REFACTOR `analysis` to `mechanical_steps`; INCIDENT `synthesis` to `fix`; never into review or verification. Such a card is injected like an exact match, under the same delivery rule, and the answer names the phase it comes from. A `dispatch` that gives `--tags` and injects no card names at most two near cards that share a tag (`near` in `--json`), except for a review or a verification shard and in the short flow. `strategy decide` and `dispatch` also name, as `related` (id, scope and title, not injected), a remaining card of the same task type and area with two shared tags but another phase |
| `strategy add` | Validates and stores a card (`--file card.md`, or `--file -` for standard input). It needs `--title` and at least two known `--tags` (from the tag vocabulary, or on a live card already); with fewer it names the closest known ones, and `--new-tags` stores the card as it is. A new title beside a live card of the same type or area that shares two tags is refused with that card's id: extend it, or pass `--distinct`. A revision of a stored card, active or retired, is never refused for another card. Only a card of the scope the command writes to is revised: a project's card and a global one may have the same title side by side, and neither stands in the way of the other. The title is stored as one line: line breaks, control and format characters become a space. Accepted limit: the few visible characters Unicode counts as format characters (such as U+06DD) become a space too. It refuses a card that is too long, holds a `name.ext:123` or `.env:3` reference, lacks the `When` / `Steps` / `Verify` sections, carries more than 40 lines of code, or matches a secret, home-path or email pattern. A `host.tld:443` without a scheme reads as such a reference: write `https://host.tld:443`. Accepted limit: `Makefile:12`, a file name without an extension, is not refused, because it reads like `localhost:3000`. The same title on the same task class becomes a new revision: provisional again, counters restarted, earlier totals kept. `--kind <advisor\|exploration\|escalation>`, `--source-model <id>`, `--scope <project\|global>` |
| `strategy extend` | Adds what a task taught to the card `--id <id>`: `--cue`, `--action`, `--trap` and `--check` each add one item to When, Steps, Traps or Verify, and each may be given again. It is a new revision that keeps the counters and is provisional until its next pass; a text the section holds already is skipped, and each text is folded to one line as a title is. A retired card, or a result that is too long or holds a secret, is refused, and so is a text that begins with `--`. `--scope <project\|global>` as for `show`. A global index that cannot be read stops neither this command nor `strategy add` for a project's card; a note names the file. It settles the card a consult owes, as `strategy add` does |
| `strategy outcome` | Rarely needed: `run close` (or a `run start` over the open run) records the outcome of each card a subagent started with, from the first review that began after the first start that received it (a later dispatch that never started changes nothing): APPROVE is a pass, a BLOCK with a blocker or major finding is a fail when no other card was in play by then, a BLOCK without a rank records nothing. A card whose text reached no subagent scores nothing and is not in play, a delivery in another session does not count for a start of this one, and the result of a text that `strategy add` replaced since is not counted on the new one. `--result none` before the close says the card was not the cause, `--result pass` or `--result fail` settles it by hand (`--scope` as for `show`); the close then leaves that card alone. A card is counted once per run: a second outcome of the same run changes nothing. `strategy decide` injects a card without a dispatch, so nothing is recorded for that card by itself. Three passes and no failure in the current revision promote a card; two failures not outnumbered by passes retire it. `pass` is refused when the card's latest gated requirement reached no subagent and no earlier one of the same run did in the last four hours; a delivery earlier than that requirement does not count when `strategy add` replaced its text since, and one that settles the latest requirement always counts; a block delivered late, or a start whose prompt the hook cannot read, settles it, and a later `run start` or four hours retire it. `fail` is always accepted. Without a flow gate nothing is required. |
| `strategy explored` | `--result same` or `--result different` after an exploratory upgrade. A class found to go the same direction is not explored again for 90 days |
| `strategy list` / `show` / `retire` | Inspect the store, or retire a card by hand (`--id`). A project's card and a global one with the same title share an id: every command that takes `--id`, `consider --card` and `advisor --existing` use the project's, and `--scope <project\|global>` names the one meant. Wherever a global card is named, its scope is too: `--scope global` after the id where the id can be copied into a command (`match`, `list`, `show`, `related:`, the commands `dispatch` prints), `(global)` in a sentence, and a `scope` field in JSON (`dispatch --json`: `strategy`, `related`, `near`; `learning.strategy_scope` beside `learning.strategy_id`). `list` ends with a summary line. `show --id <id> --block` prints the block to paste into a subagent prompt. |
| `budget spend` | Checks the cap and writes one ledger line, as one locked step, so parallel dispatches cannot share the last frontier slot: `--tier <W\|S\|X\|F>`, `--kind <task\|advisor\|exploration\|review-floor\|equal-score\|user-request>`, the `--signature` that `strategy decide` printed, and `--task <id>`. Exit 2 means refused and nothing written. `--kind review-floor` is never refused and needs `--area`: a risk-floor area whose floor is tier F (`major-architecture`, `cross-system-redesign`). `--kind equal-score` is a cheaper (or same-price, higher-score) equal-score swap onto tier F (`dispatch` writes it): counted in the frontier count and refused with the cap spent, valid only on tier F and only with `--swapped-from <model:effort>` (the seat it replaced) and `--saves <usd>` (a positive saving per task), or `--saves 0` with `--score-gain <points>` (a positive gain) for a same-price swap; without them it is an error and nothing is written. `--kind user-request` is the model the user asked for (`dispatch --user-model` writes it): any tier, never refused by the cap and not in the frontier count |
| `budget record` | The same line for a dispatch that already happened: always written, with `over_cap: true` and a warning when it was past the cap |
| `budget reset` | Starts this week's count again from now: adds one marker line (`--reason <text>` is kept on it) and deletes none. The weekly reset stays. One consent of the user pays for one reset: a prompt with the words `budget reset`, or the one chosen option whose label holds `budget-reset`. The flow gate then lets the main thread's plain command through and writes a one-use grant in the state root (`budget-reset-grants/`), which the command takes. The user's next prompt or answer in the same session withdraws an unused grant. With no grant the command writes nothing and exits 1 with `budget_reset_needs_user`. The gate knows one form of the reset, as the only command of its call: the CLI by its name, through `npx` or `node <path>` (or `bin/budget.mjs` straight), with `rtk` before it or not, then `--reason`, `--project` and `--json`; `2>&1`, one `tail` or `head` with a count from 1 to 999999, and `; echo "exit $?"` may stand after it, and no other command before it. `reset` ignores `CLAUDE_PROJECT_DIR`: its project is the one of `--project`, else of the folder it runs in. A reason does not start with a dash, in quotes too. No other variable than `$HOME` in the quoted path of the CLI, and no backslash or `$` in a reason in double quotes. Every other line that holds the reset words is refused with the consent kept, also one that only quotes or searches for them (`grep`, `git commit -m`, `echo`): leave out the name of the CLI or use the file tools; `--help` needs no consent. Also refused with the consent kept: a subagent's reset, a reset whose line names a variable of the state root or of the session, a reset of another project than this session's or of a folder that is not there (the CLI must find this session's project both in a shell that names the session and in one that names none), and a grant that could not be written. With no run open an older rule (`no_run_work`) also refuses, consent kept, some lines of the form: through `rtk`, `npx` or `node <path>` (except the path of the CLI that a refusal names), with an `echo` after it, or with a `--project` that holds letters outside ASCII or goes through a link and back; the plain line and the line that a refusal names pass (with the state root moved into the project, only the plain line). A grant counts in the shell of its own session: when the environment holds session ids and none is the grant's, the command writes nothing. In the user's own interactive terminal, outside a harness session, no grant is needed; in a harness without the flow gate that is the only way. With `LLM_ORCHESTRATOR_NO_ENFORCE` the gate refuses nothing, but it writes a grant only on a consent. The cap is a budget rule, not a security boundary. Known gaps: (G1) a reset reached with no reset words in the line (assembled at run time, encoded, from a file, by an alias, a function or a `PATH` entry prepared outside the line, code that imports the library), and whatever is done there: a fake terminal, a removed session id, a moved state root, a forged grant, a marker written straight to the ledger; (G2) a process detached from the session, or started by a program that gives it an environment of its own (`sudo`, `ssh`, `launchctl`, `exec -c`, a scheduler), or whose environment is emptied by code (`os.environ.clear()` in an interpreter); (G3) a harness without hooks, where only the command's own check holds, and an IDE harness that runs agent commands in the user's terminal, which equals the user's own terminal; (G4) that check observes a terminal, it does not prove the user; (G5) a line the gate lets through can still write no marker, for a cause the gate cannot see (the CLI's path is not there, `npx` fails, the state root is hidden from the shell, a lock, a variable set outside the line, another session id in the shell): the consent is spent and the user says the words again. A marker left through a gap shows in `budget status` |
| `budget check` / `status` | Read-only: whether one more dispatch would fit, and this week's shares, with its start and reset time; `status` also lists each reset of the week with its time, its reason and its route, "on the user's consent" or, when its marker has no grant id of the form the gate writes, "from a terminal, not attested" (`--json`: `week_resets`, each with `attested` and `future`); a marker dated in the future is flagged and is not the last reset, though the dispatches before its line do not count, and `run close` says in one line when a reset of the second kind fell inside the run; `status` lists the equal-score swaps apart (`equal_score`: count, share, saved USD) from the frontier count |

Where things live: the dispatch ledger is `.orchestrator-run/dispatches.jsonl` at the repository root — the nearest directory with a `.git` entry above `--project` or the working directory, or the folder an open run of the session keeps as its root (while a `run start` or `run close` line runs, its commands use the folder the hook answered for; limits of that under the NOT done list) (a tier, a kind, a timestamp and hashes of the signature and the task id per line, never a prompt; a `dispatch` line also carries `id`, `model` and `effort`, the seat the dispatch printed: the equal-score swap seat when one was applied; a swap onto tier F is kind `equal-score` and also carries `swapped_from` (the replaced seat) and `saves_usd`. A line no subagent start ever used gets a `released` timestamp when the run closes, or when the next run opens, and stops counting in `budget status`, the frontier window and the repeat count). Cards live outside every repository, under the package state root (`--state-root`, default `~/.local/state/portable-orchestrator/strategies/`), in one scope per project plus a shared `global` scope. Only the CLI writes the card index and its counters, one writer at a time, and it keeps the previous index as `index.json.bak`. That one writer at a time is a lock folder beside the file (`<file>.lock`, its `owner` inside), put in place and taken away by rename; a waiter takes a lock over as stale only while the owner it judged gone (or too old) still holds it, read again after the judgment, so a lock that changed hands meanwhile is never taken from its live holder; a lock folder left without write permission (mode 0500, by the work or by hand) is given its owner's permissions back, folder by folder, and removed again when `rm` cannot empty it, so no `.lock.<pid>.<token>.old` or `.new` folder stays behind.

The advisor does not depend on a harness feature. Claude Code dispatches the `advisor` agent with a model override; Codex gets the brief as a `spawn_agent` prompt; OpenCode and Kilo take a subagent's model from its agent file, so `install --advisor-model <provider/model>` pins the `advisor` agent to your frontier model. Where none of that is possible, `strategy advisor --run` calls the harness's own CLI headless. The OpenCode and Kilo headless commands are unverified and are labelled so.

What it cannot do: no hook sees which model a harness actually ran, so the ledger is what the orchestrator declares, not a measurement — an orchestrator that never calls `budget spend` is not capped, and one that dispatches on tier F after an exit 2 is not stopped. The secret scan on cards is pattern-based and incomplete. And because nothing is replayed, a bad card is found at its second use; cards are short, one per dispatch, and retired quickly for that reason. Tasks with no deterministic verifier keep their decisions on the advisor path. The full rules are in [policies/learning.md](../policies/learning.md), and every threshold is in `registries/learning.json`.

## Behaviour changes after 1.12.24

- **Named waivers read the question only.** "impact map" (or `impact-map`, the two words split by a line break too) and "e2e" or "end to end" count only in the question text of the question tool (`question`, and each entry's `header` and `question`), never in its options; a path or file name that holds `e2e` (`tests/e2e/x.spec.ts`) does not count.
- **Piped DEPLOY tests.** The refusal names every form that hides the exit status of the test command: a pipe, `||` or `;` after it, `&`, `!`, and `if` or `while` around it.
- **Question nudge.** The nudge to ask through the question tool is not given when the question tool was already used in the prompt.
- **A refused `run close` on a chained line.** The refusal says that nothing on the line ran, the commands chained with `run close` included. A `todo done|drop <id>`, or a `todo handoff <id> --owner user`, before the close on its own line counts as settled for that close only on a line the gate can vouch for, read from the line's first character to the close: at most one `cd` first (to a path written out: absolute, `.`, `..`, or starting `./` or `../`, and resolving into this project), then only plain calls of this CLI (`llm-orchestrator`, a path to it, `node <path>`, `npx llm-orchestrator`, each optionally behind `rtk` and `LLM_ORCHESTRATOR_SESSION=<id>`), all joined by `&&`. With no `cd`, the directory the shell stands in must resolve into this project, and so must every `--project` on the line. Anything else before the close (another variable or wrapper, `;`, `||`, a pipe, a newline, a `$` or a backtick outside single quotes, a glob, a `~`, a second `cd`, `cd -`, any other command) settles nothing, and the refusal says to run the calls separately. What follows the close is not read (`… run close | head -1`). A call that adds a work item (`todo add`, `impact set --verdict deferred` with `--owner assistant` (or no owner), or with `--owner user` on a line that also carries a `todo done|drop|handoff`, `e2e --answer yes`), or a settle that is not credited, on the close's own line is refused (`settle_apart`), even when no open item holds the close and even in a session with no run of its own. The exceptions: a settle that is not credited counts only on a list that has items (an adding call counts on any list); a subagent's line is not read; and with an open item holding the close, the open-items refusal (which carries the same "separately" note) applies instead. Not seen from the line's text: a `cd` or a CLI name that a shell alias, a function or PATH replaces, a shell that stands elsewhere than the hook's `cwd` says, and a `CLAUDE_PROJECT_DIR` the shell itself exports.
- **The NOT done list in the hook's answer.** When the gate lets a `run start` or `run close` through, its own answer (PreToolUse `additionalContext`; appended to the tool's output on OpenCode and Kilo) carries the same list the command prints, read from this project's work items: at a close everything left unfixed, at a start the follow-ups and the drops no list has named, with the drops and user hand-offs the line itself makes before its close (the ones credited above) already counted. So a pipe, a redirect, or a close aimed at another project cannot hide it; the session needs no run of its own. A subagent's call gets no list. The command marks a dropped finding as listed only after its note is written to stdout, and under the hooks only when the hook's answer named it for that line (a note in the install's state root, `<state root>/todo-shown/<session key>.json`, written by the hook with the project it answered for and used once per run command; it ends with its line: when the call ends, at the same thread's next call that runs a command (any tool but an edit tool whose input has a `command`, a shell or not), at the subagent's stop, or at the session's next prompt, start or end): a drop the answer did not name, or one of another project the command was aimed at, stays unlisted and is named at the next start or close. With no hook (the CLI in a terminal) the command marks what it printed. Known limits of the note: a foreground line's note ends with the line. A line sent with `run_in_background`, or moved to the background by the harness, that never runs its command keeps the folder until the session's next prompt, start or end (or its subagent's stop); one still running after that goes by the folder's own rule. Where one thread runs commands in parallel (Codex), or the harness does not report that a call runs on in the background, the next such call ends the note of a line that still runs, and its command then goes by the folder's own rule and marks what it prints itself.
- **Impact and e2e waiver from the environment.** `LLM_ORCHESTRATOR_SKIP_TOOLS` is read at the session's first hook event as well as at `run start`: an id it named at either point waives that check for the run, even when the hook that sees the start no longer carries it.
- **Skill reads.** A `cat` of a `SKILL.md` names the skill by the folder its real path sits in; a `SKILL.md` that holds only whitespace is no read.
- **Codex subagent roles.** A Codex `SubagentStart` with no agent type takes the role from the `spawn_agent` call it matches.
- **State commands.** `prisma db push`, `prisma db execute`, `prisma migrate deploy` and `prisma migrate reset` are state commands, also through `npx`, `pnpm`, `pnpm dlx`, `yarn`, `bunx` and `npm exec`.
- **Remote scripts.** `echo "$(python3 ...)" | ssh host` runs the script inside the substitution, and a remote shell fed from standard input is a server change.
- **curl downloads.** `curl -o`/`--output` keeps a read only when it writes to `/dev/null`; a download into a project file (`curl -o`, `-O`, `wget`, `wget -O`) is a project change.
- **Subagents per shard.** See "Telemetry": `SubagentStop` records each shard; the close reminder waits while started subagents run.
- **A write after the review.** A reviewer that passes the review takes a snapshot of the tree when it stops; `run close` takes another, and a difference no call of the run explains (a script without a PostToolUse event, a test run that wrote a file) counts as an unreviewed change. The refusal names the first differing file. The comparison counts every tracked file (content, mode, removal, symlink), the untracked files that are not ignored except exactly what editors, the system and test tools write (`.DS_Store`, `Thumbs.db`, `*.swp`, `*~`, `*.log`, `*.tmp`, `.idea/workspace.xml`, `.idea/shelf/`, `.vscode/*.log`, `*.tsbuildinfo`, `test-results/`, `playwright-report/`, `.mypy_cache/`, `.ruff_cache/`, `.pytest_cache/`, `.coverage`, `coverage/`, `.nyc_output/`, `.turbo/`, `.cache/`, and a `__pycache__/*.pyc` whose `.py` is there; anything else counts, `.vscode/tasks.json` included), of the ignored files only `.env*`, and git's hooks, info files, submodule repositories and `.git/config` without its `branch.*`, `gui.*`, `maintenance.*` and `user.*` sections and without the `url`, `fetch` and `pushurl` keys of a `remote.*` section (any other key of a remote counts). A file whose content another session's edit tool wrote is that session's, not this run's: only a successful edit (`PostToolUse` of `Write`, `Edit`, `MultiEdit`, `NotebookEdit`, `apply_patch`, or the OpenCode and Kilo edit tools, with no error in its result), logged in `.orchestrator-run/writes.jsonl` with its time after this run's review passed, by another session, while the file still holds the content it wrote. The log is bounded (512 KB; past it only the lines a close reads are kept). An inline-code call that keeps the review keeps this comparison too. When the files cannot be read again at the close, the passed review stands: a large project has no snapshot to compare, and a refusal there would have no way out.
- **Large files.** A file past 4 MB, and every `.git` file the snapshots read, is known by its content (git hashes the large ones in a call of its own), not by its size and modification time; only the close's comparison, when git cannot hash a large file in time, keys it by size and time instead of leaving it out.
- **Run ids per session.** `run start` writes the run's task id to `.orchestrator-run/run-task-<session key>` as well as the shared `run-task`; the package commands read their session's own file first. A close removes its own file, and the shared one only while it holds its own id, so another session's close never takes a run away (its dispatches, decisions and `review record` stay with it).
- **ssh with nothing to run.** `ssh` with no remote command (`ssh -T git@github.com`) changes a server only when its standard input is fed: a pipe, a heredoc, a here-string or an input redirect. Its options are read as ssh reads them (which letters take a value), so `-N`, `-n`, `-O` and `-V` count only as options of their own, never as a value (`-l N`). A command ssh runs from an option is a change: `-o RemoteCommand`, `-o ProxyCommand`, and `-o LocalCommand` with `PermitLocalCommand yes`.
- **pandas.** A Python `.rename(` with `columns=`, `index=`, `mapper=` or `axis=`, or a dict first, renames labels, not files: no move. `Path('a').rename('b')`, `p.rename(dst)` and `os.rename` still are.
- **Inline code that keeps a review.** In Python, `help` and `breakpoint` load or run what the line does not show: such code owes a review. Ruby writers with no parentheses (`File.write 'p', x`, `IO.binwrite "p", x`, `File.open 'p', 'w'`) are read as writes.
- **A slash between words.** In a question, `e2e/end-to-end` names the end-to-end check; only a real path (from a root, two separators or more, or a file name at its end) is taken out first. A slash word names checks only when every part is a check's name or one of its spellings (`e2e`, `end-to-end`, `impact`, `impact-map`): `impact-map/e2e` names both, `unit/e2e` names none.
- **Main-thread file moves.** Inline interpreter code on the main thread that removes, renames or copies a file inside the project (`os.remove`, `os.rename`, `shutil.copy`, `fs.unlinkSync`, Ruby's `File.delete` / `FileUtils.mv`, Deno's `Deno.remove` / `Deno.rename` / `Deno.copyFile`, Bun's `Bun.file(…).delete()`, a path in a variable), or that hands a process call a literal shell command which does (`os.system('rm a')`, `subprocess.run(['mv', a, b])`, `execSync('rm a')`, `system('rm a')`), is a project change on a light run or with no run, as a write is. In a typed `FEATURE`, `BUG_FIX` or `REFACTOR` run that delegates it is refused on the main thread as a write is, with the `dispatch` that hands it to a subagent; code that starts a process which changes no project file (`os.system('npm test')`) stays a script run, and so does a command string the code computes (a known limit).
- **Spellings of a CLI call.** The gate reads `run start`, `run close`, `dispatch` and the other calls of this CLI through a package runner and through a shell given a script, as the shell runs them: `npx -y llm-orchestrator@<version> …` (also `pnpx`, `bunx`, `--package`/`-p`), `npm exec llm-orchestrator -- …` and `npm x`, `pnpm exec|dlx llm-orchestrator …`, `bash -c "llm-orchestrator …"` (`sh`, `zsh`, `dash`, `ksh`; two levels deep), a heredoc such a shell reads, `eval "…"` and `npx -c "…"`. `timeout <duration>`, `nice` and `nohup` in front of any of them change nothing. A call behind `sudo` or `xargs`, on another host, or in a script a pipe feeds a shell is not read: it opens nothing, and the refusal that follows says to run it as written. A scoped package (`@scope/llm-orchestrator`) is another package, not this CLI. It reads the arguments as the program receives them: `npm exec llm-orchestrator run start --type FEATURE` with no `--` hands the CLI `run start FEATURE` (npm keeps the options), and `npx llm-orchestrator -- run …` hands it the `--`; the CLI refuses both, so neither opens a run. `run start --type=FEATURE` and `-t FEATURE` are refused by the CLI and open no run either: the type is written `--type FEATURE`.
- **Other sessions' items.** `todo done`, `drop`, `handoff` and `assess` of another session's item need `--other-session`; the run-start follow-up note names the flag (see "Whose items").

## Behaviour changes in 1.12.23

- **Question nudge.** A closing that ends in a question mark (of any script) that no English rule recognises reads the `question` signal: the Stop hook nudges once per prompt to ask through the question tool instead of ending the turn on a bare question.
- **English only.** The orchestrator holds no non-English lexicon in code, registries, hooks or docs; the model maps the user's language onto the English rules.
- **Work items.** `todo` keeps one list per project; an open item blocks the turn end and `run close` of the session whose key it carries (see Work items).
- **Review-streak escalation.** Consecutive review BLOCKs escalate: a step-up seat for the next implementer, an advisor before it (at 2, 4 and 6 in a row the advisor is owed; a plan subagent alone does not release it), and the user decides at the fourth.
- **Advisor look first.** Before an advisor consult the session looks at its memory and the stored strategy cards (`strategy consider`); the user waives it with `tools skip advisor` after a question.
- **Impact map.** A typed FEATURE, BUG_FIX, REFACTOR or DEPLOY run closes only with an impact map (`llm-orchestrator impact`) that settles every surface listed in `.orchestrator/done.json`, or `impact none` (see Definition of done).
- **End-to-end question for money runs.** A run that touches money is held at close until the user was asked whether to run an e2e (end-to-end) sandbox test and the answer was recorded with `llm-orchestrator e2e`.
- **Routing estimates.** `route --flow` prices each phase on the seat a dispatch prints: `--complexity COMPLEX` raises every deciding or writing phase to at least S T3 (evidence-collection and mechanical phases keep their own pair), and `--area` applies its risk floors (payments: implementation X T3, review X T4). The cost band is the ladder's own and is derived, not hand-set: the mean of the ladder's MODERATE FEATURE, BUG_FIX and REFACTOR flows times the multiples in `cost_discipline.calibration`, rounded outward to cents (`calibratedCostBands()` in lib/router.mjs; `tests/cost-calibration-drift.test.mjs` fails when a stored band is stale). Today the Codex band is $0.11-0.21 per task (too cheap below $0.07, too expensive above $0.30) and Claude's, the default, $0.56-1.00 (floor $0.35, ceiling $1.42); see `cost_discipline` in registries/routing-matrix.json. The ceiling is a MODERATE-flow expectation: a COMPLEX or CRITICAL flow is flagged too expensive only above `cost_discipline.complex_ceiling_factor` (2) times its ladder's ceiling ($2.84 default, $0.60 Codex); too cheap is the same for every complexity. A plan's ledger `flow_estimate` is priced on the area and risk floors of its shards (the dearest area, the highest risk).
- **Work-item adds are keyed.** Under the flow hooks, `impact set --owner assistant` and `e2e --answer yes` with no session key are refused like a bare `todo add`, with the prefixed command; the work-item texts print the finding command with the `LLM_ORCHESTRATOR_SESSION=<id>` prefix. In an opted-out project `todo done`, `drop`, `handoff`, `assess` and `repair` write nothing, like `add`.
- **Findings after APPROVE hold the close.** An APPROVE recorded with findings sends each finding to the work-item list; `run close` is refused until each is done, dropped with a reason or handed off to the user.

## Updating

From npm — `npx` always resolves the latest published version, so there is nothing to pull:

```sh
npx llm-orchestrator@latest install --project /path/to/app --harness <harness> --apply
```

From a clone:

```sh
git -C llm-orchestrator pull
node bin/llm-orchestrator.mjs install --project /path/to/app --harness <harness> --apply
```

In Claude Code, the plugin updates on its own terms: `/plugin update llm-orchestrator@tbogdan`.

Re-running `install --apply` after an update is the entire update procedure — it is the same idempotent apply as a fresh install. Files the package generated and you haven't touched are refreshed to the new version; a project file you hand-edited (an `AGENTS.md` bindings section, a command you customized) is reported as a **conflict** and left untouched — nothing is overwritten silently. Resolve a reported conflict by reviewing the diff yourself and either keeping your edit or deleting the file so the next apply can regenerate it.

## Usage once installed

The command set is listed in the [README](../README.md#the-commands). Exact command names and argument shapes are rendered per harness by `adapters/commands.mjs`; run `--help` on any installed command for the harness-native form.

## Development

```sh
npm test                                                    # node --test tests/*.test.mjs tests/models/*.test.mjs, with tests/state-preload.mjs preloaded; the slow property and matrix files run a reduced set of cases
npm run test:full                                           # the same files with every case; run it before a release (CI runs it)
node bin/llm-orchestrator.mjs doctor  --project /path/to/app --harness codex   # also: untrusted Codex hooks, AGENTS.override.md, AGENTS.md past project_doc_max_bytes
node bin/llm-orchestrator.mjs check                         # attribution markers
node bin/attribution-check.mjs --fix                        # insert missing ones
node bin/llm-orchestrator.mjs models report --check         # model matrix is current
node bin/llm-orchestrator.mjs models discover --harness codex --native
```

`models discover` writes a model-availability inventory for one harness (`--harness`) — from an
active-session snapshot (`--input`), by asking that harness's CLI (`--native`, which only OpenCode
exposes today), from the harness configuration (`--config`, optionally under `--home <dir>`; ids
only, each reported as `configured`), or, given none of them, an
explicitly `unknown` inventory rather than a guess; `--output` writes it to a file instead of stdout.
`models report` renders the matrix the router reads: `--check` fails when
`models/model-thinking-matrix.md` no longer matches `models/model-thinking-data.json`, and
`--available <inventory.json>` narrows the report to what that inventory actually exposes. Routing uses the inventory to refuse work rather than fake it: a
model the harness does not expose is never selected, and a shard whose tier has nothing eligible is
blocked instead of silently downgraded.

`docs/COHERENCE.md` names, for each cross-reference class (field names, drawer names, the 7 mandatory tools, task types, agent roles, risk-floor areas, gate labels, the bridge text, CLI flags, policy references), which file is the single source of truth. `tests/coherence.test.mjs` checks those classes mechanically, so drift fails CI instead of being discovered by a reader.

`doctor` prints project bindings, resolved mandatory gaps, and the recommended install command for each — read-only, no mutation. `check` (== `bin/attribution-check.mjs`) verifies every package-owned file carries the attribution marker described below; `--fix` inserts a missing one at the correct position for that file type. `tests/e2e-install.test.mjs` drives the real CLI as a subprocess (temp `HOME`/`XDG_STATE_HOME`, no writes outside the test's own temp directories) through install → doctor → init → uninstall for all four harnesses, plus a realistic fixture project and a `--with-agents` run; `tests/cli.test.mjs` covers help text, unknown subcommands and `check`.

## Troubleshooting

- **A newly installed skill isn't discovered.** The harness caches its skill catalog per session — reload it (`/reload` in Claude Code, a new Codex session, restarting `opencode`/Kilo, or `kilo debug skill --pure` to confirm discovery) after any `install --apply`.
- **`install`/`uninstall` reports a conflict.** That path was hand-edited since the last install (or was never installer-owned to begin with). Nothing was overwritten. Diff it yourself; either keep your version or delete the file so the next `--apply` can (re)generate it. Multiple harnesses claiming inconsistent content for the same shared file (e.g. two different renders of the bridge) also surfaces as a conflict — install one harness at a time in that case, or confirm they'd render identically first.
- **A mandatory tool is reported missing.** Run `init` (or `doctor`) — both print the exact install command from `registries/preferred-tools.json` for each gap. Until it's installed, the orchestrator runs in declared degraded mode for that capability; it does not pretend the tool is present.
- **`--skills-root is required` no longer appears.** It used to be mandatory for non-Codex harnesses; it now defaults per harness (see "Install for your IDE"). If several harnesses share a root, make sure each IDE's own config actually points at it — `install` cannot verify a harness's native skill-discovery configuration for you, only render the files.
