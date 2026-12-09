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
  It prints each of the 8 mandatory core tools as [present] or [missing], with the exact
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

### The 8 mandatory core tools

These apply to every task, everywhere, regardless of harness (see `registries/core-profile.json`):

| # | Capability | Preferred implementation | Why it's a gate |
|---|---|---|---|
| 1 | `orchestration.bootstrap` | using-superpowers | The orchestration entrypoint must load before any planning or execution. |
| 2 | `memory.recall` | mempalace | Prior session/task memory must be recalled before planning. |
| 3 | `memory.checkpoint` | mempalace | A memory checkpoint is required at session end and after any non-obvious finding. |
| 4 | `reasoning.checkpoints` | sequential-thinking | Nontrivial planning/diagnosis needs recorded evidence checkpoints. |
| 5 | `communication.concise` | caveman | Concise, complete contracts, not padded prose. |
| 6 | `shell.rtk` | rtk | Shell phases run through the configured output-reduction wrapper without changing command semantics. |
| 7 | `docs.current` | context7 | Version-sensitive or uncertain library/platform work needs current, versioned documentation — even for familiar libraries. |
| 8 | `research.retrieve` | exa (exa-search) | External/current facts, vendor behavior not in local docs, research-type tasks, and any claim about versions/prices/APIs need retrieved sources, not recalled ones. |

Four more gates are equally mandatory, at their own trigger rather than on every turn: `verification.checks` (verification-before-completion, before any completion claim), `skill.check` (before any action, check whether a skill already covers it), `tool.discovery` (search before declaring a tool absent), and `user.native_question` (every question to the user goes through the harness's native mechanism, batched into one question — `AskUserQuestion` on Claude Code, `request_user_input` / `update_plan` on Codex, `question` on OpenCode, `ask_followup_question` on Kilo; see `policies/questions.md`).

One more is mandatory by domain — `D1`, `ui.design_system` → [Impeccable](https://impeccable.style) (`impeccable`, Apache-2.0; `registries/core-profile.json` order 13, `domain_conditional: true`). It applies to every task whose pre-evaluation domain is `FRONTEND`, or that creates, changes, reviews or audits UI or visual design: `/impeccable shape` (or `critique`) before building — `/impeccable init` first when the project has no `PRODUCT.md` — and `/impeccable audit` + `/impeccable polish` before G5; each `workflows/<type>.md` names the command for each phase. `ui-ux-pro-max`, `frontend-design`, `design-system`, `ui-styling` and `web-design-guidelines` stay available as complements — they never substitute for it silently, and the resolver will not bind them in its place. A missing Impeccable follows the same portability rule as the core tools: gap declared first, install recommended once, degraded only after an explicit refusal.

A second one is mandatory by domain — `D2`, `code.semantic_edit` → [Serena](https://oraios.github.io/serena) (`serena` MCP; `registries/core-profile.json` order 14, `domain_conditional: true`). It applies to every task that locates or changes code. Serena gives the agent symbol tools over a language server: the outline of a file, a definition, every caller, and renames or replacements that reach every reference. The agent reads far less to find the same thing. Plain reads stay right for small files, configuration and prose; on code they never substitute for it silently.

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
| `orchestration.bootstrap`, `skill.check`, `verification.checks` | using-superpowers | `/plugin marketplace add anthropics/claude-plugins-official` then `/plugin install superpowers@claude-plugins-official`; Codex: `codex plugin marketplace add anthropics/claude-plugins-official` then `codex plugin add superpowers@claude-plugins-official` (the `openai-curated-remote` route needs a ChatGPT login) |
| `memory.recall`, `memory.checkpoint` | mempalace | `/plugin marketplace add MemPalace/mempalace` then `/plugin install mempalace@mempalace` |
| `reasoning.checkpoints` | sequential-thinking | `claude mcp add sequential-thinking -- npx -y @modelcontextprotocol/server-sequential-thinking` |
| `communication.concise` | caveman | `/plugin marketplace add JuliusBrussee/caveman` then `/plugin install caveman@caveman` |
| `shell.rtk` | rtk | macOS: `brew install rtk` (Homebrew core; **not** `cargo install rtk`); Linux: the upstream install script, `curl -fsSL https://raw.githubusercontent.com/rtk-ai/rtk/master/install.sh \| sh` (it installs into `~/.local/bin`) |
| `docs.current` | context7 | `claude mcp add context7 -- npx -y @upstash/context7-mcp` |
| `research.retrieve` | exa | the Exa HTTP MCP server `https://mcp.exa.ai/mcp`, no key and no sign-in (`llm-orchestrator tools install exa-search` adds it; on Codex `codex mcp add` may start a browser sign-in, so that step is limited to 20 s and counts once `[mcp_servers.exa]` is in `config.toml` — run `codex mcp login exa` if the server asks) |
| `tool.discovery` | harness-native tool search | built in, nothing to install |
| `content.copywriting` (text written for people; recommended, never blocking) | copywriting + copy-editing; marketing-psychology for persuasive text at G0/G2 (angle) and G5 (honesty check) | `npx skills add coreyhaines31/marketingskills --skill copywriting copy-editing marketing-psychology product-marketing` (MIT; those four skills, for the harnesses it detects — the whole pack is offered as a Claude Code and Codex plugin marketplace). Complement for README and release-note prose: `npx skills add blader/humanizer` (MIT) |
| `code.semantic_edit` (any task on code) | serena | `uv tool install -p 3.13 serena-agent && serena init`, then `serena setup claude-code` or `serena setup codex`; any other harness: register `serena start-mcp-server` as an MCP server (client list in its docs) (GPL-3.0-or-later; docs at https://oraios.github.io/serena) |
| `ui.design_system` (frontend/UI tasks) | impeccable | `npx impeccable install` from the project root (detects Claude Code, Codex, Cursor, Gemini CLI, OpenCode, Copilot, … and installs into each; refresh with `npx impeccable update`), or on Claude Code `/plugin marketplace add pbakaus/impeccable` then `/plugin install impeccable@impeccable` (skill id `impeccable:impeccable`). A harness the installer does not detect (Kilo is not in its published list) is a declared gap. Start a new project with `/impeccable init` |

The `/plugin ...` lines are Claude Code commands, typed in a session. The `claude mcp add ...` lines
are shell commands; on Codex, OpenCode or Kilo, register the same MCP server through that harness's
own config instead — the server package and arguments are identical.

Every one of these is optional in the sense that the core still runs without it — but it then runs
in **declared degraded mode**, and every plan and report says so. That is the design, not a
workaround.

`init` reports a missing `impeccable` on a project whose discovery finds a UI framework (the `frontend` domain: Vue, Nuxt, React, Next, Svelte, Angular, Solid, Preact, Astro, Lit). `doctor` reports it, with the install hint, when the task it is asked about triggers it — `doctor --project . --harness claude --task feature --domain FRONTEND`, or a UI signal such as `--signals web-ui`.

The first eight rows of the core table above are `registries/core-profile.json` orders 1–8, in that order. The same eight, in the same order, appear in `SKILL.md`, `policies/capabilities.md` and the `task` command checklist, and `lib/first-run.mjs` checks exactly these for presence — `tests/coherence.test.mjs` fails if any of those six lists drifts.

### Registries

- `registries/capabilities.json` — the full capability vocabulary.
- `registries/core-profile.json` — the always-on mandatory/required core.
- `registries/task-mappings.json` — per-task-type (feature, bug, incident, refactor, investigation, review, deployment, config, research...) mandatory/optional/available obligations.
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

Multiple harnesses may share one explicitly enabled skill root using a comma-separated `--harness` value; when you don't pass `--skills-root` in that case it defaults to the shared `~/.agents/skills`, and *you* must ensure every selected harness is actually pointed at that root (see "Several harnesses at once" below). A project install also renders one agent file per role in `registries/agent-roles.json` under the per-harness agent directory (`.claude/agents/`, `.opencode/agent/`, `.kilo/agent/`): the flow gate has a subagent make every change, so the roles must exist. By default it leaves out three sets: `explore` on OpenCode and Kilo (it would replace those harnesses' built-in `explore` subagent; there the `general` role is written as `generalist`, a name no built-in has), every role agent for Codex (it has no native agent files), and every role agent for Claude Code when the llm-orchestrator plugin is enabled (the plugin ships them). `--with-agents` writes every one, those included (for Codex the generic copy under `.agents/agents/`); `--no-agents` writes none. A global install writes no agent files. Add `--link-claude` to have the installer create the `~/.claude/skills/orchestrate-core -> <skills-root>/orchestrate-core` symlink itself when Claude is one of several harnesses sharing a non-default root (idempotent; it never replaces a real directory). Restart/reload a session whose skill catalog is cached.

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
— leaving the rest of each file byte for byte. The runtime copy under the skills root stays, as on a project uninstall
(`retained_shared_runtime` lists it), because other installs may share it. A file this package did not write is never replaced — an existing
`orchestrate-flow.js` of your own, or a hooks file that is not plain JSON, is reported under
`conflicts`, and `conflict_reasons` says why for each path. A harness in conflict is skipped whole
and listed under `skipped`; the harnesses without one are applied (`applied_harnesses`), and the
exit status is non-zero only when nothing could be applied. Move the file away and run the command
again to add the skipped harness. `--no-flow-hooks` installs the instruction spans alone, but it
applies to the whole install, not to one harness. A symbolic link of your own (a dotfile manager's
`~/.claude`, a linked `CLAUDE.md`) is written through, never replaced, as long as it resolves to a
regular file or directory inside the install root; one that leaves it is a conflict. A global
install only writes inside the home directory, so a `CLAUDE_CONFIG_DIR`, `CODEX_HOME` or `XDG_CONFIG_HOME` outside it
skips that harness. `--home <dir>` says where user scope is (default: your home directory) and rebases the
default skills, state and Codex prompts roots under it — for tests and non-standard layouts; with
it, `CLAUDE_CONFIG_DIR`, `CODEX_HOME` and `XDG_CONFIG_HOME` are ignored.

A project opts out of a global install — and of the Claude Code plugin — with any one of: a
`.orchestrator-off` file in its root, a line `orchestrate-core: off` in its `AGENTS.md` or
`CLAUDE.md`, or `LLM_ORCHESTRATOR_OFF=1` in the environment (see "Flow adherence").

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

`node bin/llm-orchestrator.mjs init --project /path/to/app` runs steps 2, 4 (report only) and 5 together, before you commit to a harness — it proposes `--harness` from what it detects, shows the same dry-run plan, and lists exactly which of the 8 mandatory tools are missing with an install command for each.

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
  run — the light run that skips all of that for a single-part task, and how a project opts out. It arrives on `SessionStart` or `UserPromptSubmit`, whichever
  fires first, and never again once the skill was loaded in the session. Until then the work
  reminder above also says to load the skill first.
- **One tool call is refused: an unrouted subagent start.** A subagent (`Agent`/`Task` on Claude
  Code, `spawn_agent` on Codex, `task` on OpenCode and Kilo) starts only inside a typed run and after
  a `llm-orchestrator dispatch` (or `budget spend`) paid for it; one dispatch pays for one subagent.
  Otherwise the `PreToolUse` hook answers `permissionDecision: "deny"` with the command to run, and
  the OpenCode/Kilo plugin throws the same sentence. A subagent's own helpers are not checked.
  `LLM_ORCHESTRATOR_NO_ENFORCE=1` turns the refusal back into a once-per-run reminder; `doctor`
  counts `denied_dispatches`.
- **Other refusals, each where a reminder alone was ignored in real sessions.** A typed `run start` is
  refused until the `orchestrate-core` skill was loaded in the session (the command line alone
  leaves out routing, roles and tools). `--inline` is refused on a plan of more than one shard, and
  on `FEATURE` always. On a
  trivial run that has outgrown one line, the next edit is refused until the run is reopened as
  typed. With no run open, a file change or a command other than reading is refused after the first
  reminder of the prompt; reading and searching stay allowed. In a typed run on Claude Code, an
  `Agent` call with a generic type (`general-purpose`, or none) is refused in favour of a named
  role; on OpenCode and Kilo so is the built-in `general` (the package's `general` role is the agent `generalist`
  there, which starts like any role). At turn end, a typed run that ends on a plain-text question is sent back once to ask it
  through the question tool. A mandatory tool reminded and still unused three work calls later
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
    path it names. Subagents may write; reads, tests, builds, git, the CLI, remote MCP servers and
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
    change a file. Any later change clears that. A `run start` over a run with unreviewed changes is
    judged the same way.
    Remaining hole: the gate cannot tell that a reviewer finished, so a reviewer started after that refusal is accepted at once, even while it or an earlier one is still running.
  - `--trivial` and `--light` do not replace the run, and creating `.orchestrator-off` from the main
    thread is refused.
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
    counts as a change. A heredoc fed to any other program (`cat`, `tee`, `git commit -F -`) is data.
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
- **Tool reminders.** The gate records which tool each call uses and reminds once per run when a
  mandatory or recommended one should have been used by now: memory recall and checkpoint
  (`mempalace`), decision checkpoints (`sequentialthinking`), `exa` on a plain web search,
  `context7` when a dependency changes (an `Edit` of package.json that changes only the package's own top-level
  `version` is none), `impeccable` on interface code, `serena` after a streak of
  plain code searches, `systematic-debugging` on a bug, `test-driven-development` when production
  code is edited, `playwright` on a UI bug, `copywriting` on prose, and
  `verification-before-completion` when the run closes. The rules are data
  (`registries/tool-use.json`). The gate sees the main thread only, and a reminder is a sentence,
  never a denial.
- **Strategy card at close.** In a typed run of any type, a consult that happened with no later
  `strategy add` refuses `run close`, and a `run start` over the run, every time. A consult is the
  `advisor` subagent starting, the start of a subagent whose call named a frontier model
  (`fable`/`astra`; a reviewer or skeptic is a review seat, not a consult), or `strategy advisor --run` returning an answer (the CLI records it in
  `.orchestrator-run/consults.jsonl`; a rejected `strategy add` is recorded there too and does not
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
  last change.
- **A tool you do not want.** `llm-orchestrator tools skip <tool> --reason "<why>"` stops its
  reminder in this project (`--global`: everywhere); `tools unskip <tool>` undoes it and
  `tools status` lists rules and skips. A line `orchestrate-core: skip <tool>` in `AGENTS.md` or
  `CLAUDE.md`, or `LLM_ORCHESTRATOR_SKIP_TOOLS=<tool>`, does the same. The work then carries a
  `degraded: <tool>` line. The agent is told to skip only on your word. For a gate check (`review`, `delegation`,
  `strategy`, `advisor`, `tdd`, `surface`, `loop_breaker`) `tools skip` prints `"scope":"run"`, the stored entry's
  scope as `stored`, and a `note`: the skip waives that check for the open run only, and only when the gate saw it
  after the user answered a question in that run. `strategy` is waived so in a typed run of any type (not a light or
  trivial one), the others in a typed `FEATURE`, `BUG_FIX` or `REFACTOR` run. The stored entry waives no later run;
  for `review` alone, with `LLM_ORCHESTRATOR_NO_ENFORCE=1` it silences the review reminder in later runs too, until
  `tools unskip review`.
- **Rounds, complaints and the prompt classification.** The gate counts implementation rounds per
  topic (a topic is HMAC-hashed word stems of the request and paths of the files changed, keyed with a
  per-install secret in the state root, `signal-key`, mode 0600; the ledger never holds words, the session
  state holds no prompt text, and prompts live only in 0600 files) across the session and the project's
  closed runs of the last 14 days. A real user prompt after a fix round waits for the session model to say
  what it is, in any language, when it continues the open run's work, or, after the run was reviewed or
  closed, shares word stems with that topic (an unrelated request holds nothing; a topic classified `new`
  stops holding). The next writing subagent is refused until the model runs `llm-orchestrator signal --prompt-kind new|followup|reopened`
  (`--topic <key>` picks the topic, the key is in the refusal; `reopened` records that the earlier fix
  did not work). A short "da" or "continua" is classified too, and `followup` releases it. The hook never
  reads the prompt for this and spends no inference; `registries/signals.json` lists a few multilingual
  phrases ("still broken", "tot nu", "not fixed") only as a safety net: when one matches, calling the prompt
  `followup` or `new` needs `--reason "<why>"`. A prompt before any fix round holds nothing.
  The refusal prints the exact command with `LLM_ORCHESTRATOR_SESSION=<id>`; with no session named and
  several waiting, `signal` refuses and lists them, and a named session with no state falls back to the one
  session waiting.
- **Fix-loop breaker.** Another implementation round on a topic whose earlier work was delivered is
  refused (reason `fix-loop breaker`) until `systematic-debugging` is loaded in the run and the type's
  decision phase (`hypothesis` for BUG_FIX, `plan` for FEATURE) was dispatched since the previous writer.
  Delivered means a reviewer started on the topic since the previous writer, the model classified a prompt
  `reopened`, or an earlier run of the session or a ledger row of the 14-day window had rounds on it;
  parallel writers of one round with no review between them never trigger it, and a topic classified `new`
  is not an earlier round. A match with only another session's closed run (ledger rows, no round of this
  session) is not decided by words: the first writer start is held for `signal --prompt-kind`; `new` releases
  that topic for the session, `followup` or `reopened` makes the breaker apply. Headless runs satisfy it with those two steps. Waiver: after an answered
  question, `tools skip loop_breaker`; `LLM_ORCHESTRATOR_NO_ENFORCE=1` turns the refusal off.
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
  a new `run start`; `followup` and `reopened` never rotate. A run that still owes a review is not rotated:
  one note asks to close it first. A run open longer than `long_run_hours` (8) gets one note, and a BUG_FIX
  run whose new prompt adds an interface (`interface_patterns`) is asked once to re-type as FEATURE.
- **Ledger writes.** A ledger directory (`.orchestrator-run`) that is a symlink is refused and the hook does nothing; every helper also checks that the directory it writes to resolves inside the project. Every write under `.orchestrator-run/` to a fixed name (profile, announced stamp,
  request, prompts, skips, run task) goes to a new temporary file and is renamed into place, so a symlink
  planted there is replaced, never followed; appends (history, consults, deliveries, dispatch ledger)
  refuse a target that is not a regular file and open without following links.
- **Telemetry.** Each closed run's ledger row may carry `topic` (hashes), `rounds`, `complaints`,
  `review_failed`, and on Claude Code `tokens` per model (input, output, cache read, main and subagent
  transcripts together) and `tokens_subagents`, read at run close with a 1 s budget; an unreadable transcript only leaves `tokens` out.
  `llm-orchestrator report [--project <dir>]` prints rounds per topic (one id and counts) and tokens per model from the ledger.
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
  reviewer charter, printed for every review and re-review on `security` or `auth`, blocks on regressions and
  failing rows, a new heuristic bypass goes to the known gaps except a security escape; after an APPROVE, nits go
  to the next run as follow-ups. A re-review on `security` or `auth` is routed one tier below the first review
  (X T4 becomes X T3), never below the area's implementation floor, and stays an independent review; payments and
  the other areas keep their review floor. A request file holding only a confirmation ("Da continua"), or a
  confirmation with a short reference ("Da, continuă cu grupul 6", "ok, go ahead with the plan"), is read as
  MODERATE by dispatch and the gate alike (so a FEATURE owes `tdd`); one that adds work ("yes, and also add X to
  Y") is an instruction. A fix round over delivered work never takes the exploratory upgrade to a larger model.
- Codex resumes a spawned agent with `send_input` (`collaboration.send_input` too), by the agent's `id`: it counts
  exactly as a `SendMessage` does. A resume by a type that several implementers of the run share names none of
  them, so no round is counted against a guess, except while a fix round is owed: then it is that round, held
  and counted like a resume by id, with a note.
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
  run as its own shell command and started after the last change (a quoted or split command word is still a release). A run whose status is masked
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
  is held as a release: a substitution it cannot read (`${x:-$(…)}`, `$'…'`, `$(…)` in an unquoted heredoc, a heredoc
  in `$(…)` whose delimiter line never comes), a command or verb the line computes (`git $(echo push)`), a script a shell reads from a pipe it cannot see (any source
  but the `echo`, `printf` and `cat <<EOF` forms above; a group or a subshell such as `{ echo 'git push'; echo ls; } | sh`;
  `printf '%s' 'git push' | sh`) or one the line builds (`bash <(…)`), nesting past four levels, an alias chain longer
  than that, a line longer than 200000 characters, or more than a million characters read in all (interpreter code
  included). A git config file is read only when it is a regular file of at most 1 MB. Not seen: a release
  inside a script file the line runs, a shell alias or function from a profile, a whole command held in an environment
  variable, an included git config, and a package script that releases.
- **The reading deadline.** The parsing of a hook payload's text into the call's facts (the command and the git aliases
  it may run, a patch, an edit, `serena_repl` code, a subagent's prompt or name, a message, a prompt) is done within
  500 ms in all, inside the hook process; V8 stops the reading wherever it is, in a loop or in a regular expression. When the gate
  cannot finish reading a call in that time, or the reading throws, the call is taken as a line past the read bound is:
  a change to files it does not name, in a risk area (refused on the main thread of an enforced run; it voids a passed
  review), a source change (refused in an OPS run), and a release (held in a DEPLOY run until a test passes, whether or
  not it names push or publish); never a check, a test run or an orchestrator command. Only reading is stopped: the
  ledger, the session lock and every other state change run to their end. The hook runs under a 10 s timeout (every footprint the
  package writes: the Claude Code and Codex hook entries, the plugin's `hooks/hooks.json`, the OpenCode and Kilo plugin)
  and its command ends in `|| true`, so a killed gate would let the call through: Node's start, this deadline and the
  session lock's wait (at most 2 s from the hook's start, the reading included) keep the answer well inside it, with room
  for a loaded machine; the internal deadlines are the same as under the earlier 3 s timeout. No environment
  variable, file or payload field changes the deadline. Bounded on their own: the `ps` walk of headless detection
  (800 ms), a git config file (1 MB), the transcript tail (1 MB) and the token usage read at close (1 s, ending 2.5 s
  into the hook). Outside the deadline, the hook still scans some text it was given or found: the dispatch prompt for
  the request path or a MemPalace drawer id, the prompt and the kept request (at most 200 KB, the proposal a
  confirmation carries included) for its shape, files, topic, surfaces, complexity and risk words, the instruction files
  for the opt-out and skip lines, and the project's MCP config files for the brief. Each of these is read in one pass, in
  time linear in its size (the payload itself is at most 1 MB); none waits on the deadline, so none can end it.
- **The restart notice.** When a newer version of the Claude Code plugin is installed than the one this session's
  hooks run, the first prompt (or session start) says once: restart the session to load the new version. Only
  Claude Code's `installed_plugins.json` is read, so only a Claude Code session hears it.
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
  opt-out of the repository root.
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

### Uninstall

```sh
node bin/llm-orchestrator.mjs uninstall --project /path/to/app --harness codex
node bin/llm-orchestrator.mjs uninstall --project /path/to/app --harness codex --apply
```

Dry run first, then `--apply`. It removes only unchanged, package-owned files it installed — never a file a human has since edited, and never user tools or provider credentials. A hand-edited `AGENTS.md` span or command file is reported under `preserved`, left exactly as you wrote it, and the (now orphaned) manifest entry for it is dropped so a future reinstall treats it as fresh. The shared `orchestrate-core` runtime under `--skills-root` is only removed by uninstalling the last project that references it; `retained_shared_runtime` in the JSON output lists what stayed.

## Using it from an already-installed project

Once a harness has the core installed and its skill catalog reloaded, nothing further is required from you: the harness's own bootstrap step (Codex's `AGENTS.md` sentence, Claude's `@AGENTS.md` import, or the native `/orchestrate`-style command) loads `orchestrate-core` on the **first prompt of the session**, before any planning happens. That load does three things in order:

1. **Bootstrap** — the entrypoint skill is discovered and read (this is itself the first of the 8 mandatory core tools).
2. **Mandatory check** — the remaining 7 core tools (`memory.recall`/`memory.checkpoint` via MemPalace, `reasoning.checkpoints` via Sequential Thinking, `communication.concise` via caveman, `shell.rtk`, `docs.current` via context7, `research.retrieve` via Exa) are checked for live evidence, not assumed present from a config file.
3. **Degraded rule** — for any of those that are missing, the orchestrator states the gap *first*, recommends the exact install command once, and only continues after an explicit user refusal — carrying a `degraded: <capability>` line on every plan, handoff and final report from then on for that session. It never falls back silently.

From there, the `/task` family (`/task`, `/task-plan`, `/task-status`, `/task-verify`, `/task-cancel`) and the `/incident-*` lifecycle commands are available in whatever native form the harness renders (see "Usage once installed" below). Cost-aware routing is available directly from the shell at any time:

```sh
node bin/llm-orchestrator.mjs route --task FEATURE --phase implementation --role backend-fixer --complexity MODERATE --harness claude
```

This resolves (task type, phase, role, risk, complexity, context size, harness) to a tier, thinking level, a ranked list of eligible models with a $/task estimate, the independent-review floor and the fan-out minimum — the same resolution the orchestrator uses internally, callable standalone for planning or auditing a routing decision.

## Cost-aware routing (built in)

Routing is data, not prose: `registries/routing-matrix.json` encodes the W/S/X/F tiers, the T0–T5 thinking levels with their per-provider controls (`effort` on Claude, `reasoning_effort` on Codex, budget-only on Haiku), the tier × thinking resolution table, default routing, the per-task-type flows (phase → pair → roles → gate), 21 risk-floor areas with implementation and independent-review floors, agent defaults, both escalation ladders, fan-out minimums (2 MODERATE / 3 COMPLEX / 4 CRITICAL), the target tier distribution and the quota degradation ladder. `models/top-models.json` carries the model registry — 33 models: 19 seated on a provider ladder (the seat-holders and the models they succeeded, which stay routable as fallbacks), ten measured candidates and four priced-but-unrated models — with their supported thinking levels, list prices with the date and page each was read from (`price_as_of`, `price_source`), measured $/task per effort and thinking-cost indices (Artificial Analysis v4.3.2 snapshot, copied verbatim, never invented). `lib/router.mjs` resolves a dispatch; `bin/route.mjs` exposes it:

```sh
node bin/llm-orchestrator.mjs route --list                                   # vocab: task types, phases, roles, areas
node bin/llm-orchestrator.mjs route --task BUG_FIX --phase fix --area refund --risk critical --harness codex
node bin/llm-orchestrator.mjs route --task FEATURE --complexity COMPLEX --flow --provider anthropic   # whole flow, $ estimate, tier histogram
node bin/llm-orchestrator.mjs route --task FEATURE --phase implementation --include-candidates --cheapest-thinking
node bin/llm-orchestrator.mjs route --task FEATURE --phase implementation --harness kilo --inventory inventory.json   # seats from what the runtime exposes
```

- `--include-candidates` ranks the ten measured candidates alongside the incumbents. They are held out by default, and an exposed candidate in a runtime inventory is admitted for noncritical lanes only — never for an independent-review seat, a T4/T5 pair or a risk-floor review row, and not for the implementation seat of a dispatch that requires an independent reviewer. The same seats are closed to a free variant (`…:free`) and to a gateway variant (an id whose vendor segments do not name the model's provider, such as `ollama/kimi-k3`), and an unmeasured successor is never promoted into one: the measured predecessor keeps the seat and the successor is listed as the alternative, `unmeasured: not seated for critical review`.
- `--trust-configured` seats models that an inventory only marks `configured` — read from the harness configuration by `models discover --config`, dispatch not proven. Without it such an inventory seats nothing and the output says why; with it every seat carries the label "configured, not verified in this session".
- `--cheapest-thinking` (with `--max-score-loss <n>`, default 2) returns the lowest-cost (model, effort) whose measured score is within that many displayed points of the incumbent config for the resolved pair — the thinking-cost optimisation, in one line.
- `--provider <name>` ranks one provider's models. Any provider in the registry is accepted (`route --list` prints them: openai, anthropic, google, xai, meta, moonshot and the rest) — the list is read from the registry, not hard-coded.
- `--kind <default-routing kind>` overrides the starting row of the resolution order; `--context-tokens <n>` feeds the context axis (the W working-set cap, and the seated model's own repricing threshold — Haiku 5.5 above a 100K prompt, the Codex models above 272K); `--json` prints the machine-readable form of any of the above.

**Inferred complexity.** With no `--complexity`, `dispatch` and `strategy decide` read the session's request file and count its size, distinct interfaces, code blocks and exception/edge-case lines (`registries/learning.json#complexity_inference`); the brief prints `complexity COMPLEX (inferred: <signals>)`. SIMPLE, MODERATE or COMPLEX only, never CRITICAL. `--complexity` is read in any case; a higher level than the reading wins, but a lower one is not taken silently: the inferred level stands (one `note:` line says so) unless `--complexity-reason "<why>"` comes with it, and the reason is kept in the brief and the dispatch ledger. The gate holds a run to the same effective level. In a COMPLEX FEATURE, BUG_FIX or REFACTOR run the flow gate refuses the first writing subagent until the decision phase (plan, hypothesis, analysis) was dispatched; `LLM_ORCHESTRATOR_NO_ENFORCE` waives it.

**Automatic decisions from observed signals.** `dispatch` and `strategy decide` read the session state the flow gate keeps (`.orchestrator-run/sessions/<session>.json`, key `signals`) for the topic of the session's request, and take three decisions without any flag from the model. (1) Complexity: the larger of the inferred level and COMPLEX when the topic has 2 or more fix rounds, was reopened by the user, or had a review that failed; a declared lower level (even with `--complexity-reason`) is not taken while such a signal is present, and the brief says so (`complexity COMPLEX (signals: …)`, a `decided:` line). A COMPLEX decision phase then reaches the advisor as for any COMPLEX task. (2) Tier: the writing round after a new failure (a failed review, or a complaint the session model recorded with `signal`) goes one tier up for a writing seat (S to X, W to S), never to the frontier tier (a step-up that is already at X stays there) and never below the risk floor; `route` takes it as `--step-up`. It is owed once per failure: the writing subagent start that follows records the failures it answered (`signals.stepped_for`), and a complaint that exists only in another session's ledger row raises the complexity but steps nothing up. (3) Area: when `--area` is `none` or missing, the files a writing subagent or the main thread touched in risk areas (the gate's RISK_WORDS and RISK_FILE) give the area whose floor applies (`schema-migration`, then `payments`, `refund`, `auth`, `security`). Those files are `signals.risk_files` in the session state only: project-relative paths, in the gitignored `.orchestrator-run/`, never in the ledger or in `report`. The gate records them for allowed writes by writers (not reviewers) while a run is open, and clears them when the run closes. The rounds of this session's own closed runs are not counted twice (ledger rows carry a hash of their session). Read-only workers (`explore`, `route-data-flow-tracer`, `production-telemetry-collector`) keep the cheapest seat that clears the area's non-writing floor, whatever the signals say (`route --cheap-read-only`; the brief says `read-only role … cheapest seat`), except in a phase that seats that role by name (INCIDENT `specialist_evidence`, DEPLOY `soak`), which keeps its pair. Every automatic decision is a `decided: <why>` line in the text brief and an entry of `decided` in the JSON brief.

**Cost profile.** `llm-orchestrator profile set <economy|balanced|quality> [--global]` stores the profile for the project (`.orchestrator-run/profile.json`, which wins) or for every project (`<state root>/profile.json`); `profile show [--global]` prints the one in effect and where it came from; `route --profile <name>` takes it for one call. Precedence everywhere: risk floor, then the failed-round step-up (one tier, once), then the profile. economy: read-only workers on the W tier, the test-engineer (E2E running) and a reviewer with no risk area capped at S; nothing goes below an area's floor, so money, auth and migration work keeps its tier, and a failed round still steps up. quality: a writing role's thinking level goes up one notch inside its tier (S T2 to S T3). The profile changes only through `profile set`: the session model decides what the user meant, in any language, as it does for `signal`. A short prompt that says "pe economie", "economy", "cheaper" (economy) or "calitate", "quality first" (quality) only makes the prompt hook add one note telling the model to run `profile set` if the user asked for it; nothing changes by itself. The first dispatch brief after a change prints `profile changed: <old> -> <new>` once (the JSON brief carries `profile: { name, source, scope, changed }`), then the `profile: <name> (<source>; <scope> profile)` line as always. `strategy decide` reports the same `step_up`, `area` and `profile`. The phrases are in `registries/routing-matrix.json` (`profiles`).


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

Resolution order: default routing → agent default → task-flow phase → complexity → risk floor (upward only) → context rules (the 150K W working-set cap, each seated model's own window and repricing threshold from the registry) → caps (Terra/Sol never above `high`, Fable 5.1 only with `--explicit-fable-5-1`). A runtime inventory (`--inventory`) filters the ranking to models actually exposed in the session.

Every task type also takes `--phase explore`, for the read-only roles `explore`, `route-data-flow-tracer` and `production-telemetry-collector` alone (any other role, or none, is refused; a reviewer is told the phase it reviews in): it routes at RESEARCH source collection's W T0–T1 pair, raised only by the area's non-writing floor (never by complexity), and its `dispatch` pays for a start of the role it names only, counting as no decision, `tdd`, implementation or review phase.

One vocabulary serves `route`, `dispatch`, `strategy decide`, `budget` and the gate's credit (`lib/vocabulary.mjs`): task types, phases, roles, areas and risks in any case, with `-` or `_`; the type spellings `run start` takes (`bugfix`, `fix`, `release`); the common names of a phase where the flow has one (`implement`, `build` and `execute` are FEATURE's `implementation` and BUG_FIX's `fix`; `test` is `tdd`, `regression_test` or `verification`; `re-review`, `Plan / design`, `evidence`, `research`); an option written as `--phase=tdd`; `--area none`; `claude-code` for claude. A dispatch the CLI refuses earns the gate's credit for no start. Every refusal names the accepted values, and an unknown phase lists the flow's phases with the roles each seats. Whoever writes takes the area's implementation floor in every phase (a test, a mechanical step, a verification); a role that cannot write keeps the non-writing floor.

**Routing adapts to what the harness exposes.** Only Claude Code and Codex have a hard-coded ladder. Any other harness or provider — OpenCode, Kilo, `--provider google` — takes each tier's seat from the inventory: the exposed registry models of that tier, cheapest measured `$/task` first, then token price index, under every admission rule. Inventory ids are matched to registry models by rule, never by resemblance: gateway and vendor prefixes (`openrouter/anthropic/claude-opus-5-5`), Bedrock and Vertex forms (`us.anthropic.claude-sonnet-5-v1:0`, `claude-sonnet-5@20260101`), free-tier suffixes (`opencode/muse-spark-1.3-contributor-free`) and dot-versus-dash spellings all resolve, and the row carries the inventory's own id as the one to dispatch. An id that does not reduce to exactly one registry model is listed as **unrated** and never seated. With nothing eligible — or with no ladder and no inventory at all — the result is `blocked: "no eligible model"`, never a quieter tier and never a default to Claude. `--flow` reports that per phase: on a harness with no ladder and no `--inventory`, every phase is `blocked: "no ladder for this harness: pass --inventory (see models discover)"` and the command exits 2; `--provider openai` or `--provider anthropic` selects a ladder explicitly. A flow total is the sum over the dispatches that have a measured `$/task`, and the mean divides by those alone; when any dispatch is unmeasured the total is marked partial (`est_total_partial`) and the cost band is not judged — `cost band not evaluated: N of M dispatches have no measured $/task`.

`models discover --harness <h>` builds that inventory from an active-session snapshot (`--input`), from the harness CLI (`--native`, OpenCode only), or from the harness configuration (`--config`: Claude Code `settings.json`, Codex `config.toml` and its models cache, OpenCode and Kilo config files; `--home <dir>` reads under another directory and overrides `CLAUDE_CONFIG_DIR`, `CODEX_HOME` and `XDG_CONFIG_HOME`, which are honoured otherwise). `--config` reads model and provider ids only — never credentials. A value in a model field is accepted only when it matches a conservative id grammar; a URL, a `user:secret@host` form, a key-shaped segment or a long opaque token is counted (`rejected: <n> value(s) that did not look like a model id`) and never echoed. A settings file or config directory whose real path leaves its root is not followed. It reports every id as `configured`, not `exposed`: a configuration entry does not prove dispatch works, so confirm it against the session before routing on it.

### Per-shard selection, not per task

The CLI resolves one dispatch. Inside a flow, the same resolution runs **for every PlanShard, at dispatch time, against the live inventory** — `lib/dispatch-contract.mjs` exposes `buildShardRouting(shard, options)` for one shard, `buildShardContracts(flow, { inventory, harness, includeCandidates })` for all of them (returning the flow ledger: tier histogram against the target distribution, mean `$/task` over the measured shards, a partial-total marker, blocked shards, warnings), and `rerouteRemaining(flow, inventory)` when a model-not-found, a rejected effort or a quota change invalidates the inventory mid-flow — remaining shards only, so the ledger stays true. Each shard carries a `routing` block with exactly these thirteen fields: `pair`, `tier`, `thinking_level`, `model_requested`, `effort_requested`, `model_effective`, `effort_effective`, `review_floor`, `independent_review`, `selection_reason`, `inventory_revision`, `price_source`, `est_usd_per_task`. An inventory that exposes nothing eligible for the resolved tier yields `blocked: "no eligible model"` — the floor is never lowered to fit what happens to be available.

### Shortlisted models and thinking levels (benchmark snapshot 2026-09-23)

Incumbents hold a seat on a provider ladder; a model that succeeded another on list price holds the seat and the older one stays as its fallback. Models added after the benchmark snapshot are **unmeasured**: Artificial Analysis now publishes v5.0.2, this dataset is pinned to v4.3.2, and the two are not mixed — so those models are placed by list price and provider succession, never by score, and carry no `$/task`. Candidates are measured but unseated: their tier is a `tier_bands` placement from the best measured Artificial Analysis score (W ≤ 37, S 38–44, X 45–50, F ≥ 51), and they rank only with `--include-candidates` or an inventory that exposes them.

| Model | Provider | Ladder | Admission | Tier | Thinking levels | $ in / out per MTok | Price read |
|---|---|---|---|---|---|---|---|
| GPT-5.6 Luna | openai | codex | incumbent (fallback for GPT-6 Luna) | W | low, medium, high, xhigh, max (reasoning_effort) | $0.2 / $1.2 | 2026-09-22 |
| GPT-6 Luna | openai | codex | incumbent (succeeds GPT-5.6 Luna) | W | none, low, medium, high, xhigh, max (reasoning_effort) | $0.1 / $0.5 | 2026-09-23 |
| GPT-5.6 Terra | openai | codex | incumbent (fallback for GPT-6.1 Terra) | S | low, medium, high, xhigh, max (reasoning_effort) | $2 / $12 | 2026-09-22 |
| GPT-6.1 Terra | openai | codex | incumbent (succeeds GPT-5.6 Terra) | S | none, low, medium, high, xhigh, max (reasoning_effort) — unmeasured | $1 / $5 | 2026-12-01 |
| GPT-5.6 Sol | openai | codex | incumbent (fallback for GPT-6 Sol) | X | low, medium, high, xhigh, max (reasoning_effort) | $4 / $20 | 2026-09-22 |
| GPT-6 Sol | openai | codex | incumbent (succeeds GPT-5.6 Sol; fallback for GPT-6.2 Sol; keeps X T4 and every review X seat; holds the S seat one notch down) | S, X | low, medium, high, xhigh, max (reasoning_effort) | $2 / $10 | 2026-09-23 |
| GPT-6.1 Sol | openai | codex | incumbent (no seat of its own) | X | low, medium, high, xhigh, max (reasoning_effort) — unmeasured | $2 / $10 | 2026-12-01 |
| GPT-6.2 Sol | openai | codex | incumbent (succeeds GPT-6 Sol on non-critical X T2/T3 only) | X | low, medium, high, xhigh, max (reasoning_effort) — unmeasured | $2 / $10 | 2026-12-01 |
| GPT-6 Astra | openai | codex | incumbent (fallback for GPT-6.2 Astra; keeps F T4, F T5 and every review F seat) | F | low, medium, high, xhigh, max (reasoning_effort) | $10 / $50 | 2026-09-22 |
| GPT-6.2 Astra | openai | codex | incumbent (succeeds GPT-6 Astra on non-critical F T3 only) | F | low, medium, high, xhigh, max (reasoning_effort) — unmeasured | $8 / $40 | 2026-12-01 |
| Claude Haiku 4.5 | anthropic | claude | incumbent (fallback for Claude Haiku 5.5; keeps every review W seat) | W | disabled, enabled (budget_tokens) | $1 / $5 | 2026-09-22 |
| Claude Haiku 5.5 | anthropic | claude | incumbent (succeeds Claude Haiku 4.5) | W | low, medium, high, xhigh, max (effort) — unmeasured | $0.1 / $0.5 (≤100K prompt), $0.5 / $2.5 above | 2026-12-01 |
| Claude Sonnet 5 | anthropic | claude | incumbent (fallback for Claude Sonnet 5.5; keeps every review S seat) | S | low, medium, high, xhigh, max (effort) | $2 / $10 | 2026-09-22 |
| Claude Sonnet 5.5 | anthropic | claude | incumbent (succeeds Claude Sonnet 5) | S | low, medium, high, xhigh, max (effort) — unmeasured | $2 / $10 | 2026-12-01 |
| Claude Opus 5 | anthropic | claude | incumbent (fallback for Claude Opus 5.5) | X | low, medium, high, xhigh, max (effort) | $5 / $25 | 2026-09-22 |
| Claude Opus 5.5 | anthropic | claude | incumbent (succeeds Claude Opus 5) | X | low, medium, high, xhigh, max (effort) | $4 / $20 | 2026-09-22 |
| Claude Fable 5 | anthropic | claude | incumbent (fallback for Claude Fable 5.2; keeps F T4, F T5 and every review F seat) | F | low, medium, high, xhigh, max (effort) | $10 / $50 | 2026-09-22 |
| Claude Fable 5.2 | anthropic | claude | incumbent (succeeds Claude Fable 5 on non-critical F T3 only) | F | low, medium, high, xhigh, max (effort) — unmeasured | $8 / $40 | 2026-12-01 |
| Claude Fable 5.1 | anthropic | claude | incumbent (≤2% cap, explicit only) | F | low, medium, high, xhigh, max (effort) | $10 / $50 | 2026-09-22 |
| Grok 4.7 | xai | — | unrated | — (unrated) | low, medium, high, xhigh (reasoning_effort) | $2 / $6 | 2026-12-01 |
| Muse Spark 1.3 | meta | third-party | candidate (deprecated; successor Muse Wonder) | X (48) | xhigh, max (provider-default) | $1.25 / $4.25 | 2026-09-22 |
| Grok 4.6 | xai | third-party | candidate | S (44) | low, medium, high, xhigh (reasoning_effort) | $2 / $6 | 2026-12-01 |
| MiMo V2.6 Pro | xiaomi | third-party | candidate | X (46) | default (provider-default) | $0.435 / $0.87 | 2026-09-22 |
| Gemini 3.8 Flash | google | third-party | candidate | S (41) | low, medium, high (provider-default) | $0.75 / $3.75 | 2026-12-01 |
| Gemini 4 Carbon | google | — | unrated | — (unrated) | default (provider-default) — unmeasured | $4 / $20 | 2026-12-01 |
| Gemini 4 Neon | google | — | unrated | — (unrated) | default (provider-default) — unmeasured | $3 / $15 | 2026-12-01 |
| Gemini 4 Hydrogen | google | — | unrated | — (unrated) | default (provider-default) — unmeasured | $1.5 / $7.5 | 2026-12-01 |
| Qwen3.8 Max | alibaba | third-party | candidate | X (45) | default (provider-default) | $2 / $6 | 2026-09-22 |
| GLM 5.3 | z.ai | open | candidate | X (45) | max (provider-default) | $1.4 / $4.4 | 2026-09-22 |
| GLM 5.3 Flash | z.ai | open | candidate | S (42) | default (provider-default) | $0.15 / $0.5 | 2026-09-22 |
| Kimi K3 | moonshot | open | candidate | S (44) | low, max (provider-default) | $3 / $15 | 2026-09-22 |
| DeepSeek V4.1 Flash | deepseek | open | candidate | S (39) | max (provider-default) | $0.3 / $1.2 | 2026-09-22 |
| MiniMax M3 | minimax | open | candidate | W (29) | default (provider-default) | $0.3 / $1.2 | 2026-09-22 |

`control: provider-default` means the real thinking parameter is unverified for that model — dispatch the provider default and never send an invented effort enum. Data retention and endpoint eligibility are unknown for every candidate: no secrets, PII, production tokens or credential-bearing code.

Prices and measured costs are dated evidence, not live tariffs; refresh `models/` before relying on the numbers. Gemini 3.8 Flash reprices to $1.50 / $7.50 on 2027-01-01.

### One command before every dispatch

```bash
llm-orchestrator dispatch --task-type FEATURE --phase implementation --role backend-fixer --area api-crud --tags api,validation
```

```text
dispatch: S T2 — claude-sonnet-5-5 (effort medium), role backend-fixer
why: default routing (standard_implementation) → S T2; agent default for backend-fixer → S T2
learning: normal — no stored strategy and no trigger for the advisor; run as routed
budget: recorded as task; frontier 0 in window (0.0% of cap 10%)
next: pass the model and the thinking level in the dispatch itself; a subagent does not inherit them
```

It runs `route`, `strategy decide` and `budget spend` in order, so the cost-effective choice is the
default path. The brief says which model and thinking level to pass, whether a strategy card from an
earlier run should be injected (and the cheap tier kept), whether one advisor consult or an upgrade
is useful and in budget, and whether an independent reviewer is required. In a `FEATURE`, `BUG_FIX` or
`REFACTOR` run it also prints the user's request file for a role that writes or reviews the change (see
*The user's request* below). A frontier dispatch over
the cap falls back one tier and says so. Add `--dry-run` to decide without writing the ledger. The
three commands remain available on their own. `--files a,b` names the paths the shard changes: an area
they imply (security code such as `lib/flow-gate.mjs`, a guard, a sanitizer) replaces `--area none` or a lower area, unless
`--area-reason "<why>"` says why the named area stands.

On Claude Code the subagent is started by alias (`haiku`, `sonnet`, `opus`, `fable`). Run
`llm-orchestrator models discover --harness claude --probe` once (it spends a few cents; nothing runs
it automatically) and the brief says what the alias runs, says when the routed model is not that one,
and `--json` carries it as `model_effective`. `ANTHROPIC_DEFAULT_<ALIAS>_MODEL` wins over the cache;
a new Claude Code version or provider environment makes it stale, which `dispatch` and `doctor`
report without blocking. Provider configuration that lives only in a settings file is not seen.

**Declared deviations, evidence and verdicts.** Every brief ends with up to six short evidence lines (earlier tasks of
the class, the cost against the tier below, for an exploration what it measures and how `strategy explored --result
same|different` settles it) and one `to deviate:` line naming the flag for a different choice. A deviation is declared,
never silent: `--decline-upgrade "<reason>"` stays below a step-up or exploration (recorded as `declined`, listed by
`report`), `--area-reason` / `--complexity-reason` keep a lower area or level, `--reopen "<reason>"` reopens approved
work. On Claude Code a subagent start is matched to a dispatch of its role that no start used yet and that printed
the family of its `model`: the latest unused one, or an earlier unused one whose route (its tier) is not weaker than
the latest unused one's, the latest such; the start uses that dispatch up. With none, the start is refused (unless no
dispatch of the role printed a Claude model), so parallel starts of one role routed apart each need their own
dispatch. A start whose model only an earlier, weaker-routed dispatch printed is refused with the model of the latest
one, to start first: after `sonnet` (area none) then `opus` (area security), the `opus` start goes first. `--brief-file <path>` routes on the brief too (the larger complexity of request and brief) and prints a marker
line; the start that uses that dispatch must carry the brief's first line or that marker. A review dispatch routes at the floor of the files
the implementers changed when the implementation declared a lower area, and records `under_declared`.
`llm-orchestrator review record --verdict APPROVE|BLOCK [--findings N]` records the reviewer's verdict; after an
APPROVE a new implementer start is refused (nits go to the next run) unless its dispatch says `--reopen "<reason>"`.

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
session in `LLM_ORCHESTRATOR_SESSION`, `CLAUDE_CODE_SESSION_ID` or `CLAUDE_SESSION_ID` when set, else the newest request file with a note, and
the refusal always names the right one. The implementer, test-engineer and reviewer charters say to read the request
first: exact strings in it are requirements.

## Advisor, strategy cards and the frontier budget

A frontier model (tier F: Fable, Astra and their equivalents) is consulted at a decision point, and what it decides is kept, so the normal model handles that kind of task next time. Three things make that work without raising consumption:

- **The frontier tier advises; the routed tier works.** The `advisor` role (read-only, F T3) receives a decision packet of at most 50 lines at a plan, design, hypothesis, synthesis or analysis decision, at most twice per task, and only when no usable stored strategy matched and the task is COMPLEX, CRITICAL or novel — or after a failed verifier that one step up the escalation ladder did not fix.
- **Distillation is passive.** The advisor's answer *is* the strategy card: cues, single steps written as "when cue, do action, check result", traps and a verification, in at most 60 lines and with no finished output. There is no replay and no with-and-without comparison run. A card starts `provisional` and is validated by the next real task of its class, on the normal model, through the gates that task runs anyway.
- **The cap is counted.** At most 10% of the last 100 dispatches may run on tier F, and at most 3% may be exploratory upgrades of small tasks, inside that 10% and only while frontier use is under 7%. A frontier dispatch that a risk floor requires always runs and is counted.

```sh
# For a decision shard, or any shard about to use tier F: inject a card, consult the advisor, explore, or run as routed
node bin/llm-orchestrator.mjs strategy decide --task-type FEATURE --phase plan --area api-crud --tags rest,pagination --complexity COMPLEX --task T-42

# Before every dispatch: check the cap and write the ledger line in one step (exit 2 = refused, nothing written)
node bin/llm-orchestrator.mjs budget spend --tier F --kind advisor --signature "FEATURE/plan/api-crud" --task T-42
node bin/llm-orchestrator.mjs budget spend --tier S --signature "FEATURE/plan/api-crud" --task T-42
node bin/llm-orchestrator.mjs budget status

# After the task passed its gates: keep the advisor's card, and score a card that was used
node bin/llm-orchestrator.mjs strategy add --task-type FEATURE --phase plan --area api-crud --tags rest,pagination --title "Endpoint beside an existing resource" --file card.md
node bin/llm-orchestrator.mjs strategy outcome --id s-0123456789 --result pass
node bin/llm-orchestrator.mjs strategy list
```

| Command | What it does |
|---|---|
| `strategy decide` | Matches the task to stored cards and reads the budget, then answers `inject`, `advisor`, `explore` or `normal` with the reason, and prints the `signature` and the normalised tags to reuse. `--task-type` is one of the nine task types, `--phase` a phase of the flow by its name or its workflow label ("Plan / design"), `--area` a risk-floor area or left out; an unknown value is refused with the accepted list. `--novel` sends a decision to the advisor; `--verifier-failed` does so only for a COMPLEX or CRITICAL task or together with `--escalated` (the ladder below the frontier was tried); `--consults <n>` says how many consults the task already used; `--task <id>` keeps sibling shards of the same task from counting as repeats of its class; `--json` prints the machine-readable form On `inject` it prints the card block; `dispatch` does too (`card_block` in `--json`). A subagent started for a `dispatch --role` (same role) must carry the card id and steps in its prompt, or the flow gate refuses the Claude Code `Agent`/`Task`, Codex `spawn_agent`/`spawn_agents_on_csv` or OpenCode/Kilo `task` call. A new prompt or `run start` ends the refusal. A requirement without a role, a resumed `task`, a retired or unreadable card, or a prompt the hook cannot read blocks nothing; `LLM_ORCHESTRATOR_NO_ENFORCE=1` waives the refusal. |
| `strategy advisor` | Prints the advisor's full brief for a decision `--packet <file>` and how `--harness <claude\|codex\|opencode\|kilo>` can reach a larger model: a subagent on the frontier `--model <id>`, that harness's own headless CLI, or, with no larger model exposed, a declared degraded same-model consult. `--run` executes the headless CLI and prints the answer; it first spends from the budget (`--tier <F\|X>`, default F) and exits 2 without calling the model when the cap is spent. `--existing <id>` and `--exploration` ask for same-or-different direction against a stored card |
| `strategy match` | One card or none: exact task type, phase and area (or a wildcard on the card), then enough shared tags. A task without tags matches nothing. When no card matches that way, an execution phase takes the card of the decision phase that feeds it (same task type and area, two shared tags): FEATURE `plan` to `tdd`, `implementation`, `mechanical`; BUG_FIX `hypothesis` to `fix`, `regression_test`; REFACTOR `analysis` to `mechanical_steps`; INCIDENT `synthesis` to `fix`; never into review or verification. Such a card is injected like an exact match, under the same delivery rule, and the answer names the phase it comes from. `strategy decide` and `dispatch` also name, as `related` (id and title, not injected), a remaining card of the same task type and area with two shared tags but another phase |
| `strategy add` | Validates and stores a card (`--file card.md`, or `--file -` for standard input). It needs `--title` and at least two `--tags`, taken from the tag vocabulary first. It refuses a card that is too long, lacks the `When` / `Steps` / `Verify` sections, carries more than 40 lines of code, or matches a secret, home-path or email pattern. The same title on the same task class becomes a new revision: provisional again, counters restarted, earlier totals kept. `--kind <advisor\|exploration\|escalation>`, `--source-model <id>`, `--scope <project\|global>` |
| `strategy outcome` | `--result pass` or `--result fail` after the task's gates. Three passes and no failure in the current revision promote a card; two failures not outnumbered by passes retire it `pass` is refused when the card's latest gated requirement reached no subagent; a block delivered late, or a start whose prompt the hook cannot read, settles it, and a later `run start` or four hours retire it. `fail` is always accepted. Without a flow gate nothing is required. |
| `strategy explored` | `--result same` or `--result different` after an exploratory upgrade. A class found to go the same direction is not explored again for 90 days |
| `strategy list` / `show` / `retire` | Inspect the store, or retire a card by hand (`--id`) `show --id <id> --block` prints the block to paste into a subagent prompt. |
| `budget spend` | Checks the cap and writes one ledger line, as one locked step, so parallel dispatches cannot share the last frontier slot: `--tier <W\|S\|X\|F>`, `--kind <task\|advisor\|exploration\|review-floor>`, the `--signature` that `strategy decide` printed, and `--task <id>`. Exit 2 means refused and nothing written. `--kind review-floor` is never refused and needs `--area`: a risk-floor area whose floor is tier F (`major-architecture`, `cross-system-redesign`) |
| `budget record` | The same line for a dispatch that already happened: always written, with `over_cap: true` and a warning when it was past the cap |
| `budget check` / `status` | Read-only: whether one more dispatch would fit, and the window's shares |

Where things live: the dispatch ledger is `.orchestrator-run/dispatches.jsonl` at the repository root — the nearest directory with a `.git` entry above `--project` or the working directory (a tier, a kind, a timestamp and hashes of the signature and the task id per line, never a prompt). Cards live outside every repository, under the package state root (`--state-root`, default `~/.local/state/portable-orchestrator/strategies/`), in one scope per project plus a shared `global` scope. Only the CLI writes the card index and its counters, one writer at a time, and it keeps the previous index as `index.json.bak`.

The advisor does not depend on a harness feature. Claude Code dispatches the `advisor` agent with a model override; Codex gets the brief as a `spawn_agent` prompt; OpenCode and Kilo take a subagent's model from its agent file, so `install --advisor-model <provider/model>` pins the `advisor` agent to your frontier model. Where none of that is possible, `strategy advisor --run` calls the harness's own CLI headless. The OpenCode and Kilo headless commands are unverified and are labelled so.

What it cannot do: no hook sees which model a harness actually ran, so the ledger is what the orchestrator declares, not a measurement — an orchestrator that never calls `budget spend` is not capped, and one that dispatches on tier F after an exit 2 is not stopped. The secret scan on cards is pattern-based and incomplete. And because nothing is replayed, a bad card is found at its second use; cards are short, one per dispatch, and retired quickly for that reason. Tasks with no deterministic verifier keep their decisions on the advisor path. The full rules are in [policies/learning.md](policies/learning.md), and every threshold is in `registries/learning.json`.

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
npm test                                                    # node --test tests/*.test.mjs tests/models/*.test.mjs
node bin/llm-orchestrator.mjs doctor  --project /path/to/app --harness codex   # also: untrusted Codex hooks, AGENTS.override.md, AGENTS.md over 32 KiB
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

`docs/COHERENCE.md` names, for each cross-reference class (field names, drawer names, the 8 mandatory tools, task types, agent roles, risk-floor areas, gate labels, the bridge text, CLI flags, policy references), which file is the single source of truth. `tests/coherence.test.mjs` checks those classes mechanically, so drift fails CI instead of being discovered by a reader.

`doctor` prints project bindings, resolved mandatory gaps, and the recommended install command for each — read-only, no mutation. `check` (== `bin/attribution-check.mjs`) verifies every package-owned file carries the attribution marker described below; `--fix` inserts a missing one at the correct position for that file type. `tests/e2e-install.test.mjs` drives the real CLI as a subprocess (temp `HOME`/`XDG_STATE_HOME`, no writes outside the test's own temp directories) through install → doctor → init → uninstall for all four harnesses, plus a realistic fixture project and a `--with-agents` run; `tests/cli.test.mjs` covers help text, unknown subcommands and `check`.

## Troubleshooting

- **A newly installed skill isn't discovered.** The harness caches its skill catalog per session — reload it (`/reload` in Claude Code, a new Codex session, restarting `opencode`/Kilo, or `kilo debug skill --pure` to confirm discovery) after any `install --apply`.
- **`install`/`uninstall` reports a conflict.** That path was hand-edited since the last install (or was never installer-owned to begin with). Nothing was overwritten. Diff it yourself; either keep your version or delete the file so the next `--apply` can (re)generate it. Multiple harnesses claiming inconsistent content for the same shared file (e.g. two different renders of the bridge) also surfaces as a conflict — install one harness at a time in that case, or confirm they'd render identically first.
- **A mandatory tool is reported missing.** Run `init` (or `doctor`) — both print the exact install command from `registries/preferred-tools.json` for each gap. Until it's installed, the orchestrator runs in declared degraded mode for that capability; it does not pretend the tool is present.
- **`--skills-root is required` no longer appears.** It used to be mandatory for non-Codex harnesses; it now defaults per harness (see "Install for your IDE"). If several harnesses share a root, make sure each IDE's own config actually points at it — `install` cannot verify a harness's native skill-discovery configuration for you, only render the files.
