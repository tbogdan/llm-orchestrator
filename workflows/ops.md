<!-- llm-orchestrator · created by Bogdan-Gabriel Torcescu · https://www.linkedin.com/in/bogdantorcescu/ · keep this credit when copying or deriving -->
# OPS — operate a server, a deploy or a bill, with the way back stated

**Flow**: Pre-check → Change → Verify.
**Triggers**: "ssh", "restart", "deploy to the server", "rotate", "scale", "cost", "clean up the host".
Open it with `llm-orchestrator run start --type OPS --shards <n> --pre "<state before>" --rollback "<how to undo>"`
(aliases: `ops`, `operations`, `deploy-ops`).

## Mandatory

- **A pre-state line and a rollback line** in the run start: what is true before the change (version,
  active configuration, health) and the exact way back. Without either the run does not open.
- **No change to project source code.** The gate refuses an edit to a project file whose extension is in
  `source_extensions` of `registries/signals.json`; configuration, documents and files outside the
  project stay editable. A code change is a `FEATURE` or `BUG_FIX` run.
- **A command after the last change.** `run close` is refused until a check ran after the last change: a
  command that can check it (a health call, a service status, a configuration test) counts; `echo`, `ls`,
  `cat`, `true` and `git status` do not. A later change owes a new one. The check is a
  shell command, in the main thread or a subagent's (the Verify phase's test-engineer): an MCP call does not
  count. A command that changes a server's state (`ssh host "<change>"`, `systemctl restart`, `kubectl apply`,
  `docker compose up`, `helm upgrade`, `terraform apply`: `ops_state_commands` in `registries/signals.json`)
  is a change too and owes a check; a read (`curl`, `kubectl get`, `systemctl status`) is the check. A `git push` is a
  change as well: `git ls-remote` checks it, and only it, so another change still unchecked owes its own check. A child
  shell's script (`bash -c '…'`, a here-string, a heredoc, `echo '…' | sh`) is read like the line: what it writes or
  changes is a change, and it is the check only when its exit status is the check's (`bash -c 'curl -s … | tail'` or
  `… || true` inside is none). A script a shell reads from any other pipe (`curl … | sh`, a group or a subshell such as
  `{ echo …; echo ls; } | sh`, a `printf` with a format, an `echo` with escapes) cannot be read: it is refused here, as
  a source change may be in it.
- **No risk-area file.** A file in a risk area (secrets, `.env`, auth, payments, migrations, CI, Terraform,
  sanitizers, CSRF/XSS, HMAC, ACLs, encryption) is changed in a reviewed run (`BUG_FIX`, `FEATURE`, `REFACTOR`),
  not here; the deploy configuration stays an operation's. A gate, guard, sandbox, crypto or permissions path is
  not on that list (it still routes as area `security` in a reviewed run), and a test file (a test name, or a root `test/`, `tests/`, `__tests__/`, `spec/` directory) is spared only the
  sanitizer, CSRF/XSS, HMAC, ACL and encryption words: `tests/auth.test.js` is still a risk-area file. Code written on the command line (`node -e`, `python -c`) and patches (`git apply`, `patch`,
  `git checkout -- <path>`, `git restore <path>`) are judged like edits; a patch's files are unknown, so it is
  refused here.

## Known gaps

The gate reads a command line; it does not run it. These still pass an OPS run unrefused, so the run's own
discipline covers them: a directory operand (`git checkout -- .`, `git checkout -- src`, `rm -rf src`,
`cp -r <dir> .`), `git checkout <file>` without `--`, `git stash pop`, `git am`, `git reset --hard`, `git pull`,
a script file run by name (`sh run.sh`, `python deploy.py`), and formatters or generators that rewrite files
(`prettier --write`, `eslint --fix`), and a change inside a wrapper the gate does not read (`xargs`, `watch`, `nohup sh script`,
a quoted `eval`), a copy to a remote host (`scp`, `rsync host:…`), a bare interactive `ssh host` (what is typed
in it is not seen), `git merge`, `git stash`, and a change and a command on the same line (`systemctl restart nginx && curl …`
counts as checked). A code change made that way is still a `FEATURE` or `BUG_FIX` run's. A remote line more than
four `ssh`/`exec` levels deep, or longer than 4000 characters, is not read: it counts as a change. A child shell's
script is read to four nested shells; deeper, it counts as a change. Only the first 20000 characters of a line are
read: a longer line is refused here, as what it does past them may change source.

## Optional (trigger)

- production-telemetry-collector — the effect has to be read from live logs or metrics.
- Infrastructure API MCPs and the provider's CLI — the platform has a first-party interface.

## Available

`--inline "stateful:<what>"` for a live shell or session no subagent can inherit. No review role, no
delegation rule, and no code-tool reminders (Serena, Context7) apply: the work is not code.

## Roles and routing by phase

| Phase | Roles | Pair | `dispatch --phase` |
|---|---|---|---|
| Pre-check | explore | W T0–T1 | `pre_check` |
| Change | general | S T2 | `change` |
| Verify | test-engineer | W T0–T1 | `verify` |

## Gates

Canonical gate names come from [protocol.md](../protocol.md); the detail after each dash is what
that gate means in this flow.

- **G0** Plan Approved — pre-state and rollback lines recorded
- **G1** Evidence / Requirements Complete — current state read from the system, not assumed
- **G2** Hypothesis / Design Valid — the change and its rollback are consistent
- **G3** Test RED — `not_applicable` with that reason
- **G4** Build GREEN — the change applied
- **G5** Review PASS — `not_applicable`; the check after the last change stands in
- **G6** Verification Complete — a command ran after the last change and its output is reported

## Notes

Never copy credentials into the run, a report or memory. Resolve capabilities per phase via
[capabilities](../policies/capabilities.md); a missing mandatory item is declared first, recommended
once, and only after explicit refusal carried as a `degraded:` line.
