# Audio devices and recovery

Settings > Device saves the microphone and audio output for the next call in this
browser. The microphone meter uses the same capture request as a call. The test
sound uses the saved output when the browser supports routing both playback
paths. Both checks run locally, and leaving Device releases test audio.

After `devicechange`, an ended capture track, or the audio context returning to
running, the browser reacquires the microphone selected for the call. A missing
microphone falls back to the system default. A permission refusal stays an error.
Recovery replaces the existing RTC sender track and connects the new capture to
the same worklet used by Silero. It keeps the peer, remote meter, playback epoch,
interruption state and provider session. Recovery reapplies the saved output.
Ducking uses the output actually routed by the browser.

Recovery requests are serialized and superseded requests release unused capture.
An already successful sender swap retains its track until a later swap succeeds,
even if a newer capture request fails. A failed output switch leaves capture recovery intact.
Ending the conversation also stops a replacement waiting in `replaceTrack`.
Temporary missing capture leaves the conversation alive. A later device event or
context resume retries. An incompatible track is reported as
`microphoneReason=device_change_failed`; it does not create another provider
session. This does not promise automatic renegotiation for incompatible formats.

A successful replacement emits `deviceChangeReason`, `previousDevice` and
`nextDevice` in diagnostics and the report timeline. Device identities are
represented by types only. No private device labels or identifiers are logged.
Browsers without sink selection on both playback paths use the system output.

## Reproduction and evidence

Run `bun run test:device-change-browser`, open the printed loopback URL in
Chromium and press Run. It uses native AudioContext, AudioWorklet, RTC peers and
synthetic microphones, without credentials or paid services. The detector uses
an injected scripted-probability model to count frames through the production
Silero detector and worklet. It does not evaluate the neural model's accuracy.
Device changes and track ending are simulated events. Suspend/resume uses the
native audio context.

[Recorded Chromium evidence](device-change-evidence.json) passed ten checkpoints:
new sender and released old capture, continued detector frames, recovery from
an ended track, stable peer/negotiation, retained playback epoch, retained remote
meter/output, new inbound RTP packets after the final replacement, retained ducking gain, no fatal
device errors and capture cleanup. One peer and one meter were created.

Focused regression tests cover recovery, overlapping events, failed acquisition,
invalid tracks, closing during acquisition or replacement, default sink support
and report visibility. Running the new regression tests against the starting
production code yielded seven failures and 28 passes, including missing recovery
and sender replacement. The final focused suite has 49 passing tests.

This is digital evidence, not a physical Bluetooth or acoustic acceptance test.
Oliver performs that test after the conversation-feel changes: request spoken
output, connect and disconnect headphones mid-answer, switch Bluetooth devices,
then suspend/resume the laptop and continue the conversation. Confirm input and
output use the new OS defaults and the conversation retains its context. Inspect
`deviceChangeReason` and device types in `ovh report` afterwards. Record audible
interruptions separately; the digital checks do not measure their duration.
