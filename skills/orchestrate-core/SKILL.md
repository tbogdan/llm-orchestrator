---
name: orchestrate-core
description: Portable orchestration for planning, implementation, diagnosis, review and verification using project instructions and available tooling.
---
<!-- llm-orchestrator · created by Bogdan-Gabriel Torcescu · https://www.linkedin.com/in/bogdantorcescu/ · keep this credit when copying or deriving -->

Load the package-root orchestration skill and follow it in full. Read it from the first path that
exists:

1. `${CLAUDE_PLUGIN_ROOT}/SKILL.md` — when this package is installed as a Claude Code plugin.
2. `../../SKILL.md` relative to this file — when the package is used from a checkout.
3. If neither exists, `~/.agents/skills/orchestrate-core/SKILL.md` — the global install, only as a full copy (a `protocol.md` must sit next to it). A copy of this pointer does not count.

If none of these exists, the package is not installed. Tell the user this skill needs the `llm-orchestrator` package, and ask once, through the question tool, whether to install it. Only on an explicit yes, run `npx --yes llm-orchestrator install --global --harness <claude|codex|opencode|kilo> --apply`, then read the installed `SKILL.md`. Never install without that yes.

The root skill ships with its relative resources (`protocol.md`, `policies/`, `workflows/`), which
resolve against the same package root. This entrypoint is only a pointer: it is not an application
configuration file and not a lighter variant of the core.

The core is mandatory once installed: classification, capability resolution, dispatch, gates,
verification, state and cleanup all come from the root skill. Do not execute work from this file.
