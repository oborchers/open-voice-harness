---
name: ovh-debug
description: Use when the user reports an Open Voice Harness (OVH) failure or asks to debug an OVH session. Diagnose through read-only JSON session reports and documented event logs.
---

# Open Voice Harness Debug

Work on the reported folder and session. Start read-only.

1. Check whether `ovh` is available with `command -v ovh`. If available, run
   `ovh --help`. Otherwise, use `bun run ovh --help` from an Open Voice Harness
   checkout. Follow [command selection](../ovh/references/interfaces.md#command-selection)
   to preserve the reported working folder.
2. Record the failing invocation, profile, approximate time and observed behavior.
3. Run `ovh report --json` from that folder. For another configuration home,
   use the report recipe in [the interface reference](../ovh/references/interfaces.md).
   Preserve findings, timestamps, thresholds and observation availability.
   Exit status 1 can contain a valid report with findings. A missing session or
   database is an error, not a clean report.
4. Correlate the report's JSON timeline and available server logs by session,
   task, message and request IDs. Read only the logs relevant to that failure.
   Do not assume a fixed log-file path or parse terminal screen output.
5. Distinguish configuration errors, unsupported capabilities, incomplete
   observations and reproduced runtime failures. Queued or uncertain messages
   do not establish that the user heard them. Missing observations do not prove
   correct behavior.
6. Return the smallest reproduction, exact errors, evidence and next action.
   Review logs for credentials before sharing any excerpt.

Reporting does not start the server, contact a provider or migrate state.
Do not edit runtime databases, replay effects, rotate tokens, change profiles,
restart services or upload logs during diagnosis. Propose a separate fix when
needed. No paid probe is required.
