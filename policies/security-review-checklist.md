<!-- llm-orchestrator · created by Bogdan-Gabriel Torcescu · https://www.linkedin.com/in/bogdantorcescu/ · keep this credit when copying or deriving -->
# Security review checklist

Every reviewer of a security-area change gets this file in its brief. It is adapted from the
`security-review` command of anthropics/claude-code-security-review (MIT; notice at the end).
Review only what the change adds or alters; an older issue the diff does not touch is not a finding.

## How to review

1. Context: find the project's security frameworks, its validation and sanitisation patterns, and its trust boundaries.
2. Compare: hold the new code against those patterns; a deviation or a new attack surface is a lead.
3. Assess: trace data from each untrusted input to each sensitive operation in the changed files.
4. Filter: check every candidate against the hard exclusions and the precedents below, then score it.

## Categories

**Input validation**: SQL and NoSQL injection, command injection in system calls or subprocesses, XXE in XML parsing,
template injection, path traversal in file operations.

**Authentication and authorization**: authentication bypass, privilege escalation, session management flaws,
token (JWT) flaws, authorization logic that a request can sidestep.

**Crypto and secrets**: hardcoded keys, passwords or tokens; weak algorithms or implementations; poor key storage;
weak randomness; certificate validation bypass.

**Injection and code execution**: unsafe deserialization (pickle, YAML and the like), eval of dynamic code,
XSS (reflected, stored, DOM-based).

**Data exposure**: secrets or personal data in logs or storage, personal data handling violations, endpoints that leak data,
debug information exposed.

A flaw reachable only from the local network can still be HIGH.

## Hard exclusions (never report)

1. Denial of service, resource exhaustion, memory or CPU exhaustion, rate limiting.
2. Secrets on disk that are otherwise secured.
3. Missing validation on fields that are not security-relevant, with no proven impact.
4. Missing hardening in general: report concrete vulnerabilities only.
5. Theoretical races or timing attacks; report a race only when it is concretely exploitable.
6. Outdated third-party libraries (handled separately).
7. Memory-safety issues in memory-safe languages.
8. Files that are only tests or only run by tests.
9. Log spoofing; unsanitised input written to a log.
10. SSRF that controls only the path, not the host or the protocol.
11. User content in an AI prompt.
12. Regex injection and regex denial of service.
13. Findings in documentation files.
14. Missing audit logs.
15. Workflow (CI) input concerns, unless untrusted input clearly triggers them with a specific attack path.

## Precedents

- Logging high-value secrets in plain text is a vulnerability; logging URLs is not.
- UUIDs are unguessable. Environment variables and CLI flags are trusted input.
- Resource leaks (memory, file descriptors) are not findings.
- Tabnabbing, XS-Leaks, prototype pollution and open redirects only at very high confidence.
- React and Angular escape by default: XSS there only through `dangerouslySetInnerHTML`, `bypassSecurityTrustHtml` or the like.
- Client-side code needs no authorization checks; the server owns them.
- Shell-script command injection only with a concrete path for untrusted input. Notebooks likewise.
- A MEDIUM finding only when it is obvious and concrete.

## Severity and confidence

- **HIGH**: directly exploitable: remote code execution, data breach, authentication bypass.
- **MEDIUM**: needs specific conditions, with significant impact.
- **LOW**: defence in depth, lower impact.

Give each finding a confidence 1-10 (1-3 likely noise, 4-6 needs investigation, 7-10 likely real).
Report only findings with confidence >= 8.

## Output

One finding per defect, in the json block that ends the message (policies/verification.md, Reviewer grammar): `rank` is the
severity (HIGH, MEDIUM and LOW name a blocker, a major and a minor finding), `place` the file:line, `problem` the scenario
(the concrete exploit path, input to impact, in one or two sentences) and `fix` the remedy. Say the confidence and the
false-positive check (the `fp-check` skill when installed, otherwise this file's exclusions and precedents applied to the
finding one by one) in the prose above the block.

The flow gate reads the message, quotes, code fences, headings, tables and JSON included, up to 163,840 UTF-16 code units; a longer message is owed (over_limit). It counts every finding of the block, whatever is said of it. So list only a current TRUE POSITIVE with confidence
>= 8; a FALSE POSITIVE, a finding below confidence 8 and an earlier finding that is fixed go in plain prose. A line of the
older line grammar that names a severity or a BLOCK still makes the review a BLOCK (docs/REFERENCE.md, Reviewer line grammar).

Limit: a standing record block is lifted like any BLOCK, by the review lift rule (policies/verification.md, Reviewer
grammar). The gate takes the seat from the run's last review dispatch before that reviewer started (`--area security` or
not) only to word its hold (the security verdict rule or the review record rule); it does not hold the re-review to that
seat, so the orchestrator dispatches the re-review of a security finding on it.

## Verdict

- BLOCK when a finding of any severity is reported (HIGH, MEDIUM or LOW). Only a TRUE POSITIVE with confidence >= 8 is
  reported as a record; the flow gate counts every severity or rank record as a finding, and counts a review with one as
  BLOCK whatever its verdict line says, where the harness gives it the final message.
- Every such finding is fixed in the same run: the next implementer round fixes every finding, and a new reviewer reviews again, except after minor findings whose fix passes the delta check; none goes to a
  later round, and with the delta check each goes on the work list and is settled there with its check. APPROVE only when no such finding is left.
- A finding below confidence 8 is not reported as a record (see above); a FALSE POSITIVE is no finding.

---

Adapted from https://github.com/anthropics/claude-code-security-review (`.claude/commands/security-review.md`),
under this licence:

MIT License

Copyright (c) 2025 Anthropic

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
