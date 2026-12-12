# Interrupted speech and result redelivery

DR-1214 (Nachplappern nach Unterbrechung und wiederholte Aufgabenergebnisse im Open Voice Harness beheben)
uses two neutral recordings from the owner test on December 12, 2026.
The source ran `a83868f`. Recordings retain sequence numbers, relative timing,
roles and delivery states. Text is replaced and durable IDs become local indices.
No owner content, paths or audio enter the fixtures.

## Evidence and limits

The same task-result message began attempts at #1862 (11:34:03.278 UTC),
#3257 (11:35:40.293), #3877 (11:36:23.760), #4126 (11:36:41.625),
#4440 (11:37:02.269) and #4725 (11:37:20.391).
Each interruption returned it to `queued`. The retry limit counted only
`uncertain` attempts, allowing unlimited interrupted attempts.
The `repeated-result` fixture captures the last three attempts and their stops.

The provider also generated fragments resembling current user speech.
Some assistant fragments preceded their matching input transcripts, including
#1918 (11:34:07.218) before #1927 (11:34:07.642).
The `parrot-interruption` fixture captures #2498 through #2672.
No input transcript was appended back to the provider. Conversation recording
only persisted it. There was one provider generation, no restoration and no
context bridge. Runtime state refreshes contained tasks and messages, not user
transcripts. These observations exclude the proposed transcript feedback path.
They do not reveal the model's internal cause of echoing.

## Protocol and correction

The official [Live protocol](https://developers.openai.com/api/reference/resources/live/primary-websocket)
has no documented `conversation.item.truncate` or `response.cancel` command.
Realtime commands must not be sent to GPT-Live. Exact heard prefixes also
cannot be reconstructed from this provider's observations.

The fallback uses `session.instructions.append` with trusted profile text.
The [conversation guide](https://developers.openai.com/api/docs/guides/live-conversations)
documents instructions that can interrupt ongoing speech. Acceptance does not
prove the resulting behavior. A speech clear waits for a nonempty provider user
transcript. Confirmation expires eight seconds after local speech end and never
later than fifteen seconds after the clear. Residual assistant audio and transcript
fragments do not cancel it. The client explicitly reports a false-stop release
when neither sustained local speech nor provider confirmation was observed.
That release discards both provider steering and pending delivery suppression.
Manual stops send immediately only during output. Ducking sends no instruction.
Neither path cancels agent work or interrupts microphone capture.

Confirmed stops persist on delivery attempts, including attempts whose deadline
already expired. The message remains `uncertain` and is excluded from automatic
delivery and voice attention refresh. A disconnect alone can still retry.
Unknown hearing now prevents automatic retry, including without an explicit stop.
See [brief task notices](start-quiet.md) for the refined startup behavior.
Unconfirmed speech clears remain uncertain. Other interruptions permit at most
three total attempts. The profile loader rejects instructions over 500 UTF-8
bytes, and runtime steering rejects them without closing the session.

Repeated confirmed stops append the same behavioral instruction more than once.
Those instructions remain in provider history. This may add redundant context
until the provider compacts it. No model cancellation guarantee is inferred.

## Offline proof

```sh
bun run replay run tests/fixtures/replay/parrot-interruption.json
bun run replay run tests/fixtures/replay/repeated-result.json
```

With these replay drivers on `a83868f`, both fail: the first receives no provider
correction, and the second starts another delivery after the recorded stop.
With the fix, both pass. They verify application behavior under recorded timing,
not the speech a real model will produce. Fake providers never receive recorded
assistant output as new input.

## Listening acceptance

Use the German profile with its `interruption_instructions` string. Ask for a
task result, interrupt several times with a new request, and use the stop button.
The voice must yield without echoing the user's words or resuming the old result.
Wait beyond 15 seconds and the next state refresh. Ask for the result explicitly
and verify it remains retrievable. Also check that a false stop without a user
transcript sends no provider correction. Record the tested head and outcome.

The owner's listening confirmation remains required. Offline replays cannot
establish that a probabilistic voice model obeys the correction.
