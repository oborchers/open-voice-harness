# Neutrality evidence

`bun run check` scans every tracked file and filename, then runs the offline
process test in `tests/integration/neutrality.test.ts`. Run only the scan with
`bun scripts/neutrality.ts`, or both neutrality suites with
`bun test tests/integration/neutrality*.test.ts` after `bun run build`.

## Isolated process test

The test creates an empty HOME and four empty XDG directories. It installs only
`examples/offline/` into that HOME, copies the example's MCP and hook declarations
into the global configuration directory, and starts the production bootstrap
in a separate Bun process. The child uses the CLI argument parser and the normal
profile selection. It calls `start()` from `@ovh/server` and `argumentsFor()`
from `apps/cli`, rather than calling CLI `main()` or the compiled executable.
The distribution smoke tests cover process-entry logic and the compiled program.
Its environment contains only HOME, XDG directories, PATH,
TMPDIR and LANG. PATH contains only Bun and Bash. Bun may populate its own new
XDG cache during startup. No native agent settings or credentials are inherited.

A test-only stdin pipe drives the built-in fake live adapter. The public server
has no test-control endpoint. The test exercises:

- A real browser-protocol WebSocket, microphone PCM, provider PCM and role-labelled
  conversation history. Unproven assistant playback stays uncertain.
- Built-in file and shell effects through live tool dispatch. The example's
  `pre_tool` hook denies one write and the target remains absent.
- Rule text and skill metadata in startup instructions. Skill bodies load only
  through `skill_load`.
- Discovery and calls through two local stdio MCP servers.
- An owned ACP child process, streamed output and a completed agent result.
- Back-channel `notify` and `ask` over MCP, Tasks polling and an answer through
  the registered `ask_answer` tool.
- Pause delivery blocked during user speech, queued assistant output and the
  first 500 ms after activity stops. Synthetic acceptance alone does not complete
  spoken delivery.
  Synthetic attribution and a socket playback receipt exercise completion.

The pause assertions test message delivery. They do not test automatic idle,
client-away or provider-close transitions; the idle and recovery suites cover
those transitions separately.

All protocol peers are local examples. The only network traffic is loopback.
No model, paid endpoint, personal orchestrator or existing agent session is used.
This proves wiring and state transitions with synthetic protocol input, not
speech recognition, acoustic quality or human perception.

## Provider boundary

The check scans production source, package manifests and runtime schemas for
provider names, SDK imports, endpoints, protocol events and provider option keys.
Provider code and dependency declarations live in `packages/live`. The
composition root may reference them in `packages/server/src/bootstrap/live-registry.ts`.
The `x-live-provider-defs` section of `schemas/runtime.json` generates contracts
and validators under `packages/live`. The public schema has no references to
those definitions. Invalid fixtures exercise each category outside the adapter
boundary.

## Tracked-file scan

`scripts/neutrality-policy.json` owns generic patterns and the small, reasoned
exception list. Exceptions are tied to a path and a rule, rather than excluding
whole directories from all checks. Historical research can name optional
integration products, but still fails for home paths and credential prefixes.

Public repository URLs in installation files, packaging and source citations have
a separate substring exception. Other text in those files still receives private
pattern checks. Generic path and credential checks always remain active.

Private identity and host patterns are optional. Set `OVH_PRIVATE_PATTERNS` to
an existing JSON file outside the repository. Its `patterns` array contains
objects with `label` and `pattern` strings. Patterns are case-insensitive regular
expressions. Findings show the filename and label, never matched file content.
No private pattern file is created by the scanner. Invalid pattern data fails.
Protection against specific private names and usernames, in both `policy.ts`
and the tracked-file scan, requires an existing pattern file selected by
`OVH_PRIVATE_PATTERNS`. Without that file there is no identity-specific name
check. The scanner prints a clear notice and continues with generic checks,
so contributors can run the gate.

The scanner covers the current tracked working tree, including indexed new
files. Stage new files before running a complete pre-commit scan. The integration
suite creates a disposable Git index and injects a fictional identity into a
tracked document and filename. Both must fail through the actual scanner command.
Other negative controls cover home paths, internal hosts, credential prefixes,
policy exceptions and the deliberately invalid orchestration fixture.

The Git history is not scanned or rewritten here. Historical private content
requires a separate decision before publication: start a new repository or
rewrite history. Neither action is part of this change.
