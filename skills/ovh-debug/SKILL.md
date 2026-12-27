---
name: ovh-debug
description: Diagnose a reported Open Voice Harness failure from its session report and diagnostics. Prepare a GitHub issue or a focused pull request when requested.
---

# Diagnose an Open Voice Harness failure

1. Check `command -v ovh` and `ovh --help`. To use a checkout with Bun, follow
   [command selection](../ovh/references/interfaces.md#command-selection) so
   the command still runs in the reported project folder.
2. Record the version or checkout commit, operating system, browser, provider,
   model, transport, invocation, approximate time, and smallest reproduction.
3. Run `ovh report --json` in the project folder. Use
   `ovh report <session-id> --home <home> --json` to select an earlier session
   or another configuration directory. Exit status 1 may contain a valid
   report with findings. A missing database or session is a command failure.
4. When the report lacks detail, collect a local bundle in a new private
   directory with `ovh report <session-id> --bundle ./ovh-diagnostics --json`.
   Inspect `version.json`, `config.json`, `doctor.json`, `events.jsonl`, and
   `records.jsonl`, along with the report. The bundle runs the same connectivity,
   credential, and port checks as `ovh doctor`. It includes no audio files.
5. For one piece of work that did not arrive, run `ovh trace`. It lists the newest
   tool calls; run it again with an ID as its argument to see that path. It reads
   only, shows no texts, and names the last stored proof and the first missing one.
   `no evidence` and `not observable` are no success. For a call that stayed silent or
   did not start, run `ovh trace --calls` and then `ovh trace` with the call ID.
6. Match events by time, sequence, session, and task or call identifier. Start
   with `server.started`, `config.changed`, `provider.opened`, and the earliest
   related error. For a preview marked `truncated`, join the `diagnostic.text`
   entries with the matching `eventSeq` in `part` order. Browser error
   fragments also carry a shared browser error ID and part number.
7. For startup failures or crashes, inspect `state/server.log` and
   `state/server.log.1` under the selected configuration directory
   (`~/.ovh` by default). These files cover foreground launches too.
   Use `--log-level debug` on a fresh start to include debug entries.
8. Classify the result as configuration, unsupported behavior, unconfirmed
   symptom, reproduced defect, or security concern. Preserve exact errors and
   observations. A queued, handed-off or accepted delivery does not prove the user heard it.

Read existing state without editing SQLite, replaying effects, changing
credentials, or restarting a service. Reproduce in a separate test setup when
possible. Ordinary reports are offline and need no paid provider calls.

## Review evidence before sharing

Read the exact excerpts, issue text, and patch locally. Search them for API keys,
bearer tokens, authorization headers, cookies, passwords, private keys, signed
URLs, and any known credential identifiers or prefixes. Where available, scan
the proposed files with `gitleaks dir --redact <directory>` and inspect the
matches. Review transcripts, profile text, command output, and local paths for
private material. Share the smallest relevant excerpt. Keep the bundle, logs,
database, and recordings local unless the user approves the exact material
and destination.

## Prepare a GitHub issue

Search open and closed issues first with
`gh issue list --repo oborchers/open-voice-harness --state all --search "<symptom>"`.
Draft a title and body with the version, environment, minimal steps, expected
and observed results, reproducibility, and a reviewed diagnostic excerpt.
Follow [SECURITY.md](../../SECURITY.md) for suspected vulnerabilities and use
private reporting. For a regular issue, show the full draft before publishing.
After approval, use
`gh issue create --repo oborchers/open-voice-harness --title "<title>" --body-file <reviewed-draft.md>`
and verify the returned issue URL.

## Contribute a fix

Follow [CONTRIBUTING.md](../../CONTRIBUTING.md) and [AGENTS.md](../../AGENTS.md).
Make a focused branch on current upstream `main`. Reproduce with a test,
fix the cause, and use `bun run generate` if you change `schemas/runtime.json`.
Use Bun 1.4.5 and run `bun install --frozen-lockfile` and `bun run check`.
The local pre-push hook is optional. Review the diff for private diagnostic
data. Push the branch to a writable remote or your fork and open a pull
request targeting upstream `main` with `gh pr create`. GitHub Actions runs
the required check on Linux.
Explain the cause and the fix, link the issue, and include the verification
results and any observations still missing.
