# Idle and wake acceptance

The automated gate runs without paid services. Virtual-clock tests prove the
default stays active after 30 seconds, ends after 600 quiet seconds, honors a
custom safety duration and permits ongoing work until the two-hour budget.
The controller test proves safety closure stops capture and plays an end tone.
It also checks capability and profile
decisions, speech/output/immediate-work guards, earlier closure while detached,
onset sample order across delayed connection, measured queue overflow, attention
priorities, speech-only standby limitations and the shared provider-time budget. Hourly wake limits are separate from
failure renewals, attention wake is debounced and unaccepted Responses
continuations time out. Pending attention survives relay reconstruction.
The actual AudioWorklet test verifies that closed capture emits no microphone
frames, that the saved prefix contains onset samples, and that wake releases it
once before the next live block. Controller/device tests cover detector mode,
one microphone/model, open client socket, reactivation after reconnect and
standby/wake/restored tones. The stock WAV tones are generated deterministically
from versioned `scripts/web-build.ts` during every build. Static-route tests
verify distinct standby and wake WAV bytes.

These tests prove software sample retention. They do not prove that a real
provider recognizes the first word, or measure acoustic latency.

## Owner test

Start the German example on loopback with `bun run ovh --profile german`.
Supply the provider credential to the server through its environment.
The example now defaults to `active`. First confirm 30 seconds of silence
produce no standby tone. For the cost-saving wake tests below, explicitly set
`policy = "auto"` under `[profile.idle]`.
Use a foreground laptop first. Keep each session short and always press End.

1. Press Start and ask a short question. Stop speaking after its answer.
   After 15 seconds of quiet, confirm the standby tone. The client remains
   connected while the provider closes.
2. Without pressing Start, say "Nenne drei Farben." Confirm the wake tone,
   the complete first word and a useful response. Repeat with a short quiet
   command. Record missed speech, repeated words and false wakeups.
3. Submit an agent task which finishes after the provider has closed. Stay
   silent. Confirm wake and the spoken summary of the actual completed state.
   For a task requiring input, confirm the spoken question instead.
4. Trigger a `pause` update during speech or output. Confirm that it waits for
   a pause. A `silent` update while closed must not wake the provider.
5. In a separate short run set `maxSessionSeconds = 20`. Wake once after idle
   closure. Confirm that cumulative open time still reaches the local spoken
   limit and no further provider opens until an explicit Start.
6. End. Confirm no provider, microphone or detector remains active.

Record browser, audio device, command, retained first word and approximate
wake-to-audible-answer time. Compare with `wake.ready`, `wake.first_output` and
`playback.diagnostic` events containing `wakePrefixSamples`/`wakeToRenderMs`.
`wake.input_overflow` means the connecting queue lost new audio and invalidates
an onset-continuity success for that trial. Provider usage is reported only when
observed, never inferred as a bill.

No paid Live probe or owner device acceptance has been performed by this worker.
A suspended browser microphone cannot detect speech. Mobile foreground,
background and lock-screen behavior require separate device tests.
