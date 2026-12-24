# Answer tools in the same turn

A spoken promise does not return an answer or deliver a message. The Live profile
requires the corresponding tool in the same turn, before confirming delivery.
Only a successful tool result can support that confirmation.

When a nonempty voice transcript arrives with an open back-channel question
already accepted by the model, the server schedules one reminder five seconds
after the last transcript fragment. A queued question without model acceptance
is excluded. An accepted question remains eligible without claiming the user heard it. Each question gets at most one reminder per
provider generation.
It checks that the original questions remain open and are not deferred or expired.
The reminder includes their IDs and asks the model to check the user's actual
words. Ambiguous answers need clarification. Unrelated turns require no answer.
The server never selects an answer or grants approval itself.

An `answer` or `message_defer` tool attempt removes only its target question
from the reminder, even if its outcome is unknown. Deferring all questions
removes all pending targets. A running tool also suppresses the reminder.
Provider replacement and close cancel pending work. During model output the
reminder waits for `outputEnded`. GPT Live does not expose that event, so its
browser output stop (`playback.media_output` with `playing: false`) releases
the reminder instead. A new user transcript clears stale browser playback
state. Browser playback signals expire after 20 seconds without a new signal,
so a lost stop message cannot block the reminder indefinitely. This expiry
is a recovery estimate, not evidence that the audio actually ended. An adapter that declares
context injection unsupported receives no reminder. Set the profile string
`answer_followup_instructions` to an empty string to disable reminders.

`live.answer_followup` records the affected message IDs and local injection
acceptance. It also includes `providerGen`, `userTranscriptAt` (server receipt
time of the last user fragment) and `userProviderEventId` where available.
Another recovery controller can observe an accepted followup for that user
input and avoid a second intervention. This event proves neither provider
acceptance nor answer delivery.
The mechanism does not detect promises in arbitrary assistant text. Forwarding
without an open question relies on the profile instruction and tool evidence.

## Offline regression

Run with Bun 1.4.5 after `bun install --frozen-lockfile`:

```sh
bun test --preload ./tests/unit/preload.ts tests/unit/voice-answer-followup.test.ts
bun run build
bun test tests/integration/voice-answer-followup.test.ts
```

The fake provider first emits a user answer and a spoken promise without a tool.
No answer is stored. After five seconds it receives the correction over the
provider protocol. A subsequent `answer` call traverses the real dispatcher
and resolves the original question. No paid provider is contacted.

## Pending live proof

This verification uses a paid provider. Tell the owner before starting that the
configured voice and reasoning models incur their normal usage charges. Agree on
one short call, then inspect Usage for its actual cost. Do not run this as CI.

1. Start a call in an isolated test conversation using the configured provider.
2. Have a permitted test sender ask "Red or blue?" through the back channel.
3. Say "Red". Verify `tool.requested` for `answer` in the same turn, before
   a spoken delivery confirmation. Read the successful result and the sender's
   returned answer. Do not count the promise alone as delivery.
4. Ask "Send the test feedback 'answer tool test completed' to the receiving
   test session now." Verify the actual sending tool, including an MCP call
   where configured, occurs in that turn with one short announcement, and that
   a success is confirmed in two or three words, without a second hand-over. Verify receipt in the receiving session. Discovery alone does not count as sending.
5. End the call. Record the provider, model, transport, build commit, timestamps,
   event sequences, both tool results and actual cost. If the answer tool is
   omitted, also record `live.answer_followup` and whether it repairs the turn.

Both immediate tool calls and their successful delivery evidence remain an open
live check until observed with a real provider. Offline tests prove the reminder
and tool path, not that a model will always obey an instruction.

The question reminder and missing-reply watchdog share one local recovery
reservation per user turn. A reminder already sent for that turn suppresses
the eight-second watchdog. A watchdog instruction already sent suppresses a
later reminder for the same turn. Transport acceptance never proves speech.

A spoken promise does not block the reminder when later user fragments arrive.
The shared turn number remains available after speech output, while only the
missing-reply watchdog rejects those late fragments. If the watchdog has already
reserved that turn, the question remains open and eligible on the next turn.
