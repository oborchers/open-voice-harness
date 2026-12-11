# Agent acceptance

A single real subscription-backed run passed on 2026-12-11 in the assigned
disposable Git repository. No existing user session was controlled.

- Adapter: `@agentclientprotocol/codex-acp@2.13.0`.
- Published package source commit: `71ac83e8f1cef0ebf2d9d4187c534c8005ac2dd2`.
- Bundled Codex executable: `0.172.0`.
- ACP: v1, advertised adapter version checked at initialization.
- Selected rule file: final output contained `RULE_SEEN_X7`.
- Selected native skill: final output contained `SKILL_USED_V4`.
- Actual local MCP tool call: the server recorded `echo` with
  `{"text":"skill verification"}` and returned `MCP_CALLED_K9`.
- The real agent ran `bun test`: one passed, zero failed.
- Task completed, with its output and notification readiness persisted.
- After shutdown, the adapter PID and its process group were absent.
- Exactly one task was run. It consumed subscription quota. No separate API
  invoice or token-cost figure was supplied, so no monetary cost is inferred.

Reproduce only when another paid run is authorized:

```sh
CODEX_HOME=/path/to/disposable-repository/codex-home bun run test:agent-live /path/to/disposable-repository /path/to/codex-acp
```

Authenticate the CLI separately inside that disposable `CODEX_HOME` before
running the probe. Never copy or print credentials. The probe verifies its real
path stays inside the disposable repository. It also refuses to reuse a
directory containing a previous probe configuration.

The first recorded evidence run used the existing CLI login and native store,
rather than a separate disposable `CODEX_HOME`. This deviation was reported to
the coordinator. After review, future probes require an explicit disposable
native home. No second paid run was made. Login-path inheritance and exclusion
of unrelated server secrets are covered by free subprocess tests.
It writes a local evidence report, registers a deterministic stdio MCP server,
and closes the backend in `finally`. Its permission handler only selects
`allow_once` for this probe's fixed `bun test` action, using the normal REST
answer operation. Production permission policy is unchanged.

Free automated checks use scripted ACP/MCP peers, including a real subprocess.
They cover exact permission choices, merged tool-call details, forms, decline,
expiry, idempotency, status/result/cancel, stale generations, crashes and process
group cleanup. No paid service is part of `bun run check`.

The pause-policy increment owns the eventual spoken announcement. This change
supplies task/request state and `AttentionSignal`, with no parallel message
queue or independent Live dispatcher. Consequently, this acceptance establishes
real agent execution and notification readiness, not acoustic delivery.
