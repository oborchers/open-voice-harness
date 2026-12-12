# Brief task notices and traceable interruption requests

DR-1222 (Alte Aufgabenmeldungen beim Gesprächsstart im Open Voice Harness still halten und Unterbrechungen nachvollziehbar protokollieren)
keeps previously attempted notices quiet on a later call. A task completed while
no call was active may still receive its first short announcement at the next
start. Several pending task notices share one status announcement. Detailed
results remain in the transcript and available through `agent_result`.

## Delivery behavior

A prior call generation on any delivery attempt prevents automatic delivery
on the new call. The durable call counter advances only for `newStart` without
a `resumeToken`. Browser reconnection changes `clientGen` but preserves the
call counter, as does a provider restart. Legacy attempts without a call stamp
have unknown call attribution and remain quiet. An uncertain attempt also blocks automatic retry in the current
call. Neither rule claims that the user heard anything. A proven transport or
device interruption without hearing uncertainty retains the existing bounded
retry behavior within the same call. Confirmed speech and manual stops retain
their durable suppression.

Only task ID, agent name, bounded title, status and a short start-failure
explanation enter a single-task spoken notice. A batch supplies total count and counts by status. Result objects,
outputs and prompts are excluded. The profile's `task_notice` instruction asks
for one short sentence and details only on request. Existing open questions
retain their question and options. Previously attempted unanswered questions
are not automatically asked again on a later call. They remain open and
answerable through the existing answer tools. Old or uncertain messages are also omitted
from automatic voice state refreshes. The full durable records remain intact.

Each batched message has its own durable attempt. All append acknowledgements
must arrive before those attempts become accepted. No shared playback receipt
can prove that every batched message was heard, so batched attribution remains
unknown. `delivery.deadline`, `delivery.finished` and `delivery.suppressed`
explain the relevant transitions without logging the same exclusion every tick.

## Interruption evidence

The server derives `interruptionId` from the client generation, provider
generation and playback epoch of the local stop. `live.interruption` records
stopping, transcript confirmation, explicit release and confirmation expiry.
The stop captures the last observed assistant `responseId` so trailing output
cannot replace that association. Missing response IDs remain `null`.

The adapter preserves `event_id` and `response_id` on transcript deltas only
when those strings are actually present. They are provider observations, not
proof of which words reached an output device. No audio-to-word attribution or
provider acknowledgement is invented.

`live.steerResult` records the interruption ID, captured response ID, generated
instruction `eventId`, complete profile instruction, UTF-8 byte count and the
actual socket result for `session.instructions.append`:

| Field | Meaning |
| --- | --- |
| `transportResult: accepted` | The socket's send method returned true. |
| `transportResult: rejected` | The send method returned false or threw. |
| `transportResult: unavailable` | The adapter was inactive, not ready, or the instruction exceeded its byte limit. |
| `providerAcceptance: unknown` | No independent provider processing acknowledgement is available. |

`live.interruption_requested.accepted` reflects the adapter's return value.
It is not a provider acknowledgement. Both `bun run ovh report` and its `--json`
form retain the new fields in the timeline, alongside the generation counters.
An explicit client false-stop release is reported as `stop_released` information
instead of an unexplained stop. Existing echo metrics remain available.

## Offline replay and listening boundary

```sh
bun run replay run tests/fixtures/replay/start-quiet.json
```

The neutral fixture records eleven observations from the December 12, 2026
13:15 owner test, inclusive source sequences 4848 through 7775. It retains
readiness at 4854 and 7677, the two distinct attempts beginning at 4856 and 5049,
their acceptance/uncertainty transitions and the first call's closure. Relative
timing and message/attempt indices come from the copied log. Names, original
IDs, paths, output and audio are absent.

The task content and its pre-start presence are reconstructed. The original
notice was created at sequence 3875 and had never been attempted before the
first recorded start. The approved refinement therefore allows one brief
announcement on that first start. The replay rejects the observed retry after
15 seconds and any renewed announcement on the second start. A second variant
seeds a previous-call interrupted attempt and requires both starts to remain
silent. A fresh task during the running call must still be delivered. A
separate unit test proves that multiple disconnected completions are bundled
and never retried after an accepted append with unknown hearing.

The historical selection method from `da43fca` fails this replay because it
selects the notice again after the deadline. The repaired selection passes.
Tests also cover actual relay startup, stored transcript/result retention,
failed socket sends and plain/JSON report output. These are deterministic
application proofs. The coordinator and owner perform the short listening test
on the reviewed head. No paid provider is used by this replay or the gate.
