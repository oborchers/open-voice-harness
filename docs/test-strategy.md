# Lean test strategy

Every pull request runs the existing `bun run check` gate. The intended PR runner
is Linux only, with a target below five minutes. It includes unit tests with
network access blocked, integration tests with local fakes, backend conformance,
the native standalone smoke and eight owner-test replays. No paid provider,
evaluation suite, audio test matrix or network-fault campaign belongs in this gate.
The workflow templates remain inactive in `.github/workflows-disabled/`.
`bun run check` is also the local pre-push hook. Do not run a second copy beside it.

Before every release, the owner must complete the
[listening checklist](release-listening-checklist.md) on the candidate build.
Also run the [platform distribution smoke](distribution.md#build-and-verify-locally),
including the Linux container with runtime networking disabled. Release checks
cover the shipped platforms. They do not add a platform matrix to every PR.
A green replay cannot replace the owner's listening result.

## Record a case

Use Bun 1.4.5 from the repository root. Stop the test server, hash the original
SQLite database and its existing `-wal` and `-shm` files, then copy all three into
an untracked scratch directory. Open only the copy. Check the original hashes
again after analysis. If the source changed during copying, repeat after stopping
its writer. Do not open the original through the runtime, which initializes the schema and prunes events.

```sh
bun run replay capture restart scratch/copy.sqlite 800 950 scratch/restart.json
bun run replay run scratch/restart.json
```

Capture takes a scenario (`restart`, `playback-idle`, `interruption`,
`hosted-search`, `parrot-interruption`, `repeated-result` or `start-quiet`), a copied database, an inclusive sequence range and a new output
file. Add the session ID as the last argument if the range spans sessions.
Existing output files are never overwritten. Narrow the range to one relevant
incident, including enough preceding context and subsequent observations.

The capture format is test data, not a new runtime wire contract. It stores source
date and sequence range, relative milliseconds, generation counters and selected
observations. Closed field and value allowlists discard paths, names, IDs,
references, tool arguments and nested content. Transcript and tool-result text
become `[redacted]`. Review the entire JSON for private transcript fragments,
paths and names before placing it in `tests/fixtures/replay/`. The parser rejects
unsupported fields and text that no longer matches the neutral format.
A synthetic capture test proves that private strings and nested payloads are removed.

Playback invokes only `tests/unit/owner-replay.test.ts` with the unit network
preload. Tests use virtual time, fake providers and the real player, relay,
startup serializer, RTC recovery, response tracking and report components.
Default unit discovery runs all eight recordings. Adding a fixture requires
adding its name to that test's file list. The scenario driver supplies missing
inputs explicitly. A recorded failure is evidence, not the expected output
of the repaired system. For example, old assistant speech is not injected back
into a fake provider during the silent-restart test.

## Initial cases and evidence limits

All recordings come from the owner's listening tests on 2026-12-11. Their text
has been replaced. The source database copies remain outside the repository.

| Recording                | Observed evidence                                                                                        | Offline assertion and reconstruction                                                                                                                                                                                             |
| ------------------------ | -------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `restart.json`           | Prior user transcript, close, new ready, assistant output before fresh input, sequences 800 through 950  | Restore the prior user tail and append the profile's wait boundary, without spoken injection. Provider inference is not simulated.                                                                                               |
| `playback-idle.json`     | 2,400-sample packets near 100 ms cadence and queue diagnostics, sequences 887 through 1450               | Replay packet counts and timing. Generate speech-shaped PCM then silence, with a reconstructed 900 ms delivery stall. Recover below 240 ms, close on quiet output and wake again. Original PCM was not logged.                   |
| `false-stop.json`        | Speech stop without a user transcript, sequences 161 through 250                                         | Replay activity timing and stop. Reconstruct five sustained VAD frames, require local recovery within 400 ms after speech end and report missing transcript confirmation. No acoustic claim about coughing follows from the log. |
| `real-interruption.json` | User transcript during an interruption, followed by received-but-muted output, sequences 526 through 649 | Hold mute during speech and release at confirmed speech end. The report still detects the historical suppressed output. Per-frame VAD is reconstructed.                                                                          |
| `hosted-search.json`     | Two hosted search results, provider pause at sequence 1393, then standby and close                       | Reconstruct the unlogged response lifecycle. Keep the provider open while its response remains pending, including an observed provider pause. Close after response completion and the quiet interval.                            |

Related mechanism notes:

- [Silent conversation restart](restart-regression.md).
- [Continuous playback and idle closure](playback-idle.md).
- [False-stop recovery](false-stop-recovery.md).
- [Idle acceptance and hosted-work protection](voice-idle-acceptance.md).

Historical regression proof uses the unchanged recordings and current harness,
with the relevant production module replaced by its `6336f25` version:

- `packages/live/src/protocol.ts`: restart fails because the last startup message
  is the old user message instead of the developer wait boundary.
- `apps/web/audio/player.ts`: playback fails at virtual second four with 21,360
  queued samples against a maximum of 5,760. The historical player has no rendered
  activity observation, so its replay uses queue diagnostics alone.

Both modules were restored byte for byte afterwards. All five replays pass on
current code. This proves regression sensitivity to the old mechanisms, not
silence from a real model or the acoustic content of the original stream.

## Gate duration

Measure a complete gate on an otherwise idle machine, with no parallel build,
test or push hook. Record platform, head, elapsed seconds, test counts and result
in the PR. Keep warm-cache local measurements distinct from Linux CI timing.
There is no active GitHub workflow in this increment, so no remote CI duration
is claimed. If the gate reaches five minutes, investigate before adding more
checks. Keep release-only listening and cross-platform smoke outside the PR gate.

The [brief task notice replay](start-quiet.md) uses neutral events from the
December 12 startup incident. It verifies first delivery of never attempted
results, suppression of prior-call attempts and no retry on unknown hearing.
