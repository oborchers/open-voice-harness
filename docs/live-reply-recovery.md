# Recovering a missing Live voice reply

GPT-Live 1 and 1.1 on WebSocket and WebRTC can leave a spoken turn without
assistant output. OVH previously had no bounded recovery for that situation.
A new typed input or instruction could restart speech, but waiting alone did
not send a command.

## Evidence and provider boundaries

The [primary Live reference](https://developers.openai.com/api/reference/resources/live/primary-websocket)
was checked on 2026-12-18. It documents input and output transcript fragments,
not completed voice turns. `input_audio_buffer.speech_stopped` and `response.done`
are Realtime event names, not guaranteed Live speech boundaries. Nested
`response.event` messages describe delegated backend work, not the voice model's
answer. A completed backend response therefore does not prove speech began.

OVH records received speech-boundary and response lifecycle events as
`live.providerEvent`. The diagnostic timeline preserves their event type,
provider event ID, response ID, delegation ID, status and available session
relative timing. The enclosing event supplies the receipt time and provider
generation. `response.created`, `response.done`, `response.completed`, failed,
cancelled and incomplete responses remain distinct. These observations never
manufacture events that the provider did not send. Existing `live.transcript`
and `playback.activity` events remain the available evidence when Live supplies
no explicit boundary.

The original two long pauses had no retained provider lifecycle events.
An injection overlapped one pause's user speech. The other pause had no
injection, so injection alone cannot explain both. The retained evidence cannot
distinguish provider turn detection, an unfinished backend response or the
model's decision to remain silent. The confirmed application defect was the
missing recovery after user input. The original provider trigger remains
unverified.

## Recovery behavior

After nonempty user transcript evidence, OVH waits eight seconds from local
speech inactivity. Further speech cancels that wait until the caller stops.
A late transcript fragment starts a fresh eight-second quiet interval. Without
local activity evidence, transcript quiet is an estimated fallback. Neither
estimate is logged as a provider `speech_stopped` event.

Assistant captions, output audio or observed WebRTC media output satisfy the
wait. Silent context acknowledgments and backend response creation do not.
A tool request also satisfies the wait, unless provider or tool work was already
running when the caller began that turn. Such requests answer an earlier one.
Running work does not suppress recovery, so a correction or question during a
long task gets a reaction. A missing reply sends one `session.instructions.append` through the existing
steering port. It asks for the latest answer, or a brief progress update while
work runs, without repeating tool calls. It does not cancel or retry backend work. The
`live.reply_recovery` event records the wait source, elapsed time, pending work
and transport acceptance. Provider acceptance and actual speech remain unknown
until separate evidence arrives.

Hangup, client departure, provider loss, microphone shutdown and a manual stop
clear the wait. Recovery does not start a call or move work between conversations.
Set `profile.strings.reply_recovery = ""` to disable it. The default profile owns
the recovery wording. Adapters without a steering port do not send recovery.

Late user fragments cannot rearm the missing-reply watchdog after output.
They can still arm the question reminder, because a spoken promise does not
resolve an accepted back-channel question. A new local speech start
or input timing after the latest output starts a new eligible turn.

Residual limits: Live captions and local activity can arrive late. Quiet is an
estimate, and a delayed caption from an older answer can satisfy a wait. An
accepted instruction does not guarantee audible speech. Recovery is deliberately
one attempt per unanswered input, not an unbounded retry loop.

The five-second reminder for an unanswered back-channel question and the
eight-second reply watchdog share one recovery reservation per user turn.
Whichever policy sends first prevents the other from sending for that turn,
even if its transport result is rejected or uncertain. If the watchdog wins,
the question remains eligible for a reminder on the next user turn. New local speech or
provably later input timing permits a new reservation.

## Manual provider verification

No paid service is part of the automated tests. On an approved candidate:

1. Record its commit, model, transport and conversation. Enable normal diagnostics.
2. Ask a short spoken question and stop. Confirm normal replies produce no recovery.
3. Interrupt a long answer, speak a fresh request and stop. Repeat once while a
   silent runtime state update is appended. Keep existing work in the conversation.
4. If speech remains absent, verify one `live.reply_recovery` about eight seconds
   after the latest input evidence. Inspect `live.steerResult`, any append rejection
   and the first subsequent assistant transcript or media output.
5. Repeat with a slow tool and speak a correction while it runs. Verify at most
   one recovery for that turn and that the original tool call runs once. Hang up
   during a wait and verify no later recovery starts.
6. Read `ovh report <session-id> --json`. Correlate receipt times, provider
   generations and IDs. Preserve actual lifecycle events when supplied. Explicitly
   report unavailable `speech_stopped` or voice completion evidence as unavailable.

This listening check is still required to establish actual provider response
and audibility. A fake-provider test proves the command path and timer only.
