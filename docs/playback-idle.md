# Continuous playback and idle closure

DR-1151 (Dauerhaft vollen Wiedergabepuffer und fehlenden Leerlaufabschluss im Open Voice Harness beheben)
fixes the WebSocket player and idle observation on base `6336f25`.

## Evidence and cause

The owner-test event log was inspected read-only. For the reported session,
from sequence 887 onward, `playback.received` contains 1,912 packets of 2,400
samples at 24 kHz. This is 191.2 seconds of audio over 191.217 seconds of wall
time, from 13:07:13.158 to 13:10:24.375 UTC on 2026-12-11. Audio continued
for about 95 seconds after the final transcript at sequence 3285. The log stores
sample counts, not PCM. It establishes continuous audio transport, but cannot
prove that the post-transcript audio was silent.

Diagnostic sequence 1171 records an underrun, a 150 ms target and 7,072 queued
samples. Later sequence 5194 records 24,992 queued samples and 929 backlog
faults. The queue stays near one second while faults increase on each packet.
This is consistent with a temporary stall followed by real-time audio:
rendering at the source rate cannot remove the accumulated delay.

At the base, `Player.receive` only increments a fault above the backlog limit.
The limit does not remove delay. `VoiceIdle.playback` treats any nonempty queue
as output and refreshes the quiet timer on every diagnostic. Continuous silent
PCM therefore prevents idle closure, even when the server's own audio-level
check detects no speech. The WebSocket relay already starts and feeds
`VoiceIdle`. Power transitions were sent to the browser without corresponding
persisted `idle.*` events. Their absence cannot establish missing wiring.

## Change and regression proof

The player now observes the rendered signal with the profile's low RMS floor
and a sustained quiet interval. The browser sends the existing `media_output`
control. Idle uses this observation rather than queue depth after it arrives.
Quiet prefixes let the player remove excess delay without skipping audible
speech. Catch-up tests whole 10 ms blocks against the RMS floor and stops before
the first block above it. This admits low-level noise with individual peaks above
the floor, unlike a peak-sample check. Only whole blocks are discarded, so catch-up
can retain up to one extra block above the target. Receipts count those source
samples as discarded. Output observation never establishes semantic completion
or a heard message, and delivery does not depend on it. If catch-up discards a
segment's end, its receipt may remain `uncertain`. That conservative result is
intentional, because discarded content cannot prove hearing.

`tests/unit/playback-idle.test.ts` sends synthetic speech-shaped PCM followed
by continuous silence in the observed 100 ms / 2,400-sample cadence. A 900 ms
arrival stall releases a burst and normal cadence resumes. On the base, the
regression fails at 4 seconds: 23,760 samples remain queued, above its 5,760
sample limit. With the fix, the queue recovers, the provider closes after the
15-second quiet policy, the client stays attached and speech wake opens a new
provider generation. The log contains the idle close, wake and active events.

Separate player tests retain a quiet speech tail at about minus 52 dBFS and a
500 ms sentence pause, exercise custom profile thresholds and verify discard
accounting at 24 and 48 kHz. Relay tests cover persisted away and observed
standby transitions. Worklet and controller tests verify observation forwarding
and recovery of the displayed latency fault.
A noise-floor regression at about minus 62 dBFS reproduces the review finding:
before block RMS trimming, 20,950 samples remain after three seconds at 24 kHz,
despite `playing: false`. Block RMS trimming recovers within the target range at
24 and 48 kHz. A ring-wrap test verifies that trimming stops at an audible block
and leaves partial blocks intact.

The fixture establishes the mechanism with deterministic PCM, not the contents
of the owner's original stream. No paid probe was run. An owner listening test
remains necessary for acoustic behavior. Sustained audible backlog still needs
time or user interruption, because speech is neither accelerated nor dropped.
See [the runtime contract](runtime-contract.md) for profile settings and events.
