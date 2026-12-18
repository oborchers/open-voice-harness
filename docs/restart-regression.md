# Silent conversation restart

DR-1150 (Ungefragte Ansage nach Gesprächsneustart im Open Voice Harness verhindern)
fixes restoration that discarded generated answers and did not distinguish past
conversation from a fresh request.

## Evidence from the owner test

The read-only event log from the 2026-12-11 owner test on `6336f25` shows:

| Client generation | Ready event sequence | First assistant transcript | First new user transcript |
| ----------------- | -------------------- | -------------------------- | ------------------------- |
| 2                 | 471                  | 510                        | None before End           |
| 3                 | 677                  | 700                        | 861                       |
| 4                 | 895                  | 946                        | 1174                      |

State envelopes at sequences 467, 673 and 891 contain empty tasks, requests,
messages and calls. The log has no injection acknowledgements or attention
attempts. Generation 2 repeats the earlier response about feeling well.
Generation 3 does so again. Generation 4 answers the old user fragment at
sequences 861, 864 and 873 before receiving new user speech.

The startup code sends `VoiceState.history()` in `session.start.input`.
Previously, that method replaced every assistant answer with the same playback
uncertainty sentence. The real answers existed in SQLite but disappeared from
model context. Reconstruction from the transcript events also shows that
**generation 2 ends with an assistant placeholder**, so a trailing user message
alone does not explain every occurrence. No final instruction marked this
history as past conversation.

Startup sends no `response.create` and no commentary append. The only
`response.create` path continues a completed tool response after all results
arrive. `resume_brief` requires a recorded disconnection gap, while explicit End
does not enter that path. The empty state envelopes and absence of injections
exclude a queued attention announcement in this trace.

These observations establish the faulty restoration payload and unsolicited
output. They do not expose the provider's internal reasoning.

## Change and regression

Restore the actual generated answer unchanged. Keep playback uncertainty in the
profile-supplied developer boundary, outside the assistant speech text.
After state, optional conversation summary and separate user/assistant messages,
append the profile's developer instruction to wait for fresh input or a
back-channel message. Only the conversation turns are past context. The state
brief remains current and authoritative for tasks, requests and messages. Apply
this on every provider connection with history, including renewal and idle wake. WebRTC uses the same startup serializer.

The two `End then Start` cases in `tests/unit/live.test.ts` run the relay through
End and a new Start, once with an assistant tail and once with a user tail.
Both fail against the four original restoration modules from `6336f25` because
the final developer boundary is absent. Both pass with the fix. They check the
unchanged answer, developer-only playback uncertainty, current state authority,
role order and that startup sends only `session.start`, with no speech request
or synthetic transcript.

Other assertions cover summary ordering, expiry renewal, idle wake, WebRTC,
empty history and pending back-channel speech with an old unanswered question.
These are offline protocol tests. The scripted peer does not model Live
inference, so passing them does not prove that the real model remains silent.

## Owner listening check

Use the German example profile. Speak a short exchange, press End conversation,
then Start and remain silent. Repeat after ending immediately after a user
question. Expect silence until new user speech, with history still available
when speaking resumes. Pending back-channel messages may still be announced.
The owner performs this check after delivery. No paid probe was run for this fix.

The [Live primary WebSocket reference](https://developers.openai.com/api/reference/resources/live/primary-websocket)
describes initial role-labelled text history and startup instructions. It does
not establish that a local scripted test can verify model silence.
