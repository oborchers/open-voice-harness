# Interruption recovery and false alarms

> Historical evidence for the earlier local-stop recovery behavior. Current
> browsers wait for a user transcript before stopping. See
> [the current playback contract](runtime-contract.md#confirmed-speech-interruption).

A brief local speech spike previously stopped RTC output for the rest of a
response. A real interruption could also lose the next answer when the provider
started it without a 600 ms silence gap. Both failures occurred in the same
hearing-test session on 11 December 2026.

## Detection

The default confirmation threshold remains 0.65. Confirmation now requires two
consecutive 32 ms frames, even for an existing profile specifying `minSpeechMs =
20`. The default duration is 64 ms. Suspicion now requires two consecutive frames
at 0.5 instead of one frame at 0.35. Short isolated noise therefore neither ducks
nor stops playback. A lower sustained probability can still duck before a hard
stop. One inference supplies both gates.

```toml
[profile.detector]
startThreshold = 0.65
minSpeechMs = 64
redemptionMs = 800
suspectThreshold = 0.5
suspectMs = 64

[profile.player]
rtcSpeechEndReleaseMs = 400
rtcFalseStopMs = 1200
```

Durations round up to the 32 ms model cadence. Both onset gates enforce a minimum
of two frames. Existing explicit thresholds remain profile choices.

Only ten speech-transition scores were retained in the historical log. The two
starts without subsequent user transcripts had scores 0.659 and 0.727. The real
interruption started at 0.785. There are no frame scores or duck events from
which to derive an assistant-only probability distribution or maximum. Raising
the threshold above the observed false starts would also risk rejecting quiet
speech. Duration is the primary filter instead.

The existing fixtures compare two and three consecutive frames on the actual
local v6.3 model. Normal and 20 dB quieter speech both stop in 86 ms with two
frames and 118 ms with three. Both speech fixtures are detected in each setting
(2/2 fixtures, not a population detection rate). Silence and synthetic music
produce no starts. Timings measure digital onset to confirmation, excluding
inference wall time, browser dispatch, the final 15 ms stop fade and acoustics.
Two frames keep the digital timing close to 100 ms.

Sustained simulated speech echo still produces a stop at 122 ms. Neither a
probability threshold nor low ERLE identifies whose speech reached the microphone.
No extra output-energy/ERLE gate is added: the retained log provides no calibrated
echo-score boundary, and suppressing real quiet speech would break interruption.
The existing ERLE-based attenuation remains. This change rejects isolated spikes,
not every sustained echo. Owner speaker/headphone listening remains outstanding.

## RTC release

After a speech stop, continued remote audio stays muted while locally confirmed
speech continues. The existing user-transcript event confirms the provider's user
turn. Current-generation `userActivity` observations from other adapters also
qualify. Assistant transcripts and empty user deltas do not qualify. Confirmation
never releases output during local speech.

After local speech end, provider confirmation releases immediately. Without it,
`rtcSpeechEndReleaseMs` releases after 400 ms. A full remote silence gap followed
by new sound can release earlier, but is no longer required. The return fades
from zero over 40 ms in visible tabs. Hidden tabs restore gain synchronously,
so throttled timers cannot add a second of silence. A brief old response tail is accepted to prevent permanent
silence. This does not claim semantic attribution of RTC samples.

Without either provider confirmation or five further consecutive above-threshold
local frames after the stop (160 ms of fresh evidence), `rtcFalseStopMs` releases
an unconfirmed stop after 1200 ms, even if a local speech-end event is missing.
The 800 ms detector hangover alone cannot establish sustained speech. Once local
speech is sustained, speech end still receives its bounded 400 ms fallback.
Deadlines use the scheduler independently of remote RMS or `getStats` completion.
Manual stops retain the remote-gap rule and never expire through speech recovery.
Closing or replacing the peer cancels recovery timers. Replacing the microphone
also ends the old local speech state, so a device change cannot strand a stop.
Accepted residual risk: very short or quiet genuine speech may fail the sustained
local confirmation gate. The 1200 ms fallback can then release while speech
continues, if the provider transcript has not arrived yet.

The GPT-Live adapter already maps `session.input_transcript.delta` to user
transcripts and forwards them over the generation-fenced server connection.
The current adapter has no speech-start/commit mapping. Its documented event
contract provides input transcripts, so this fix uses that observed signal
rather than inventing a Realtime-style event name. See the
[GPT-Live session guide](https://developers.openai.com/api/docs/guides/live).

## Reporting and evidence

Ducking transitions now emit `playback.diagnostic` with `ducking`,
`duckProbability` and capture time. The existing relay records them with client,
provider and playback generations. The report retains these fields in its timeline.
The report waits throughout local speech, then allows five observed seconds after
speech end for a user transcript. Seven-second user turns therefore do not fail
before their transcript arrives. A later stop, generation change or explicit
session/provider end also settles outstanding confirmations. Unconfirmed stops
produce `stop_without_user_transcript` failures, including at session end.
Unconfirmed ducks appear under `information` as `duck_without_user_transcript` and
print as `INFO`, preserving PASS for a cough that legitimately ducks. These count
missing confirmations, not proven acoustic false alarms. Incomplete live log tails
remain unknown. A later unrelated turn cannot confirm an expired event.

`sustained_muted_output` accumulates positive duration increments across counter
resets until audible output, a new clear or a generation change. Short remote
quiet gaps and repeated local speech observations no longer erase accumulated
suppression. It reports each affected interruption separately.

The offline report on the copied full session fails at both locations:

| Observation                            | Result                                     |
| -------------------------------------- | ------------------------------------------ |
| False stop at 21:37:43                 | 5.7 seconds accumulated mute, sequence 258 |
| Real interruption at 21:39:23          | 5.2 seconds accumulated mute, sequence 611 |
| Stop without following user transcript | sequence 164                               |

The entire source folder, including SQLite WAL and SHM sidecars, was copied before
opening it. SHA-256 checks before and after analysis match for all four originals.
The copied database was checkpointed and switched to DELETE journal mode for the
read-only Bun report. Source files were not changed. The committed regression
fixture retains only neutral timing, roles and diagnostic observations.

The unpaid Chromium local-peer probe verifies recovery with uninterrupted remote
sound, suppression throughout confirmed user speech, bounded false-stop recovery,
manual-stop persistence, actual element gain and cleanup. The
[numeric evidence](false-stop-recovery-evidence.json) includes the fixture runs,
report findings and browser checkpoints. No paid provider test or acoustic
acceptance is claimed. Rollback is a revert of this change.
