---
description: "Cancel active task work through the portable orchestration entrypoint"
---
<!-- llm-orchestrator · created by Bogdan-Gabriel Torcescu · keep this credit when copying or deriving -->

Load and follow the `orchestrate-core` skill (or, in a project install, the bridge `.agents/skills/orchestrate/SKILL.md`) before handling this request.
Mode: cancel
Arguments: $ARGUMENTS

Cancel only agents and work owned by this task. Preserve current changes and do not perform cleanup. A cancelled typed FEATURE, BUG_FIX or REFACTOR run with changes still ends only through a reviewer started after the last change, or a review skip the user agreed to through a question.
