# Speech-suspicion ducking

A separate suspicion detector observes the same Silero probabilities as the
local speech detector. It starts after two consecutive frames at 0.5 and ends
after three consecutive frames below 0.2 (96 ms at the model cadence). The local
speech detector requires at least two consecutive frames. The default local
speech threshold is 0.65. The low-sensitivity preset uses 0.8. Both detectors
share one inference per 32 ms frame. The default attack sizes stay at 64 ms to
keep ducking responsive. In the recorded call, false local onsets reached 1.0,
so increasing the threshold alone could still cut playback.

PCM and WebRTC apply the same gain envelope where the output supports it.
WebRTC always plays the remote stream through the audio element's `srcObject`.
The upstream Web Audio meter stays permanently silent. When element volume is fixed,
as on [iPhone Safari](https://developer.apple.com/library/archive/documentation/AudioVideo/Conceptual/Using_HTML5_Audio_Video/Device-SpecificConsiderations/Device-SpecificConsiderations.html),
partial suspicion ducking is unavailable. Sound off and confirmed or manual
interruptions use element mute instead. This preserves the direct RTC playback
path for browser echo cancellation rather than moving audible output into Web Audio.
A WebSocket call on an iPhone plays the PCM player through a media element for the
same reason: WebKit uses media stream playback as the reference of its echo
cancellation, and direct Web Audio output is not part of it. Other browsers play
the player directly. Suspicion ducking is off on this path, because leftovers of
the voice still reach the detector. Confirmed interruptions stop the voice as usual.
The remote meter runs upstream of element volume and mute. PCM also measures output
activity before attenuation and preserves its source ledger.

## Profile

```toml
[profile.player.ducking]
enabled = true
devices = "same_group"
level = 0.25
attackMs = 40
minMs = 750
tailMs = 300
releaseMs = 1000
releaseSteps = 20
erleDbForConfiguredDuckingDepth = 8
```

These are also the defaults when the section is absent. `level` is linear gain
(0.25 is about 12 dB attenuation). Minimum duration is measured from suspicion
start. Return begins only after both that minimum and the post-suspicion tail.
Renewed suspicion interrupts the return and ramps down again.

`devices` accepts `same_group` (default), `everywhere`, or `nowhere`.
The browser compares the active microphone's `groupId` with the OS-default
output from `enumerateDevices`: the `default` audiooutput entry, otherwise the
first audiooutput. Matching groups allow suspicion ducking. Different groups
suppress it. Missing groups, unavailable enumeration or browsers without output
entries preserve ducking. `everywhere` always permits it and `nowhere` suppresses
it. `enabled = false` still overrides every device policy.

The decision is refreshed after capture replacement, including device changes,
ended tracks and context resume. Disabling it removes an existing duck envelope
without clearing queued PCM or releasing a confirmed RTC stop. An ongoing
suspicion can duck again when the next device decision allows it. Confirmed
speech and manual stops retain their independent behavior.

Diagnostics and `ovh report` expose only `duckingDevices`, `duckingAllowed` and
`duckingDeviceReason` (`same_group`, `different_group`, `unknown`). Device labels,
device IDs and group IDs are never included. The comparison uses group metadata,
without device-name heuristics.

750 ms minimum, 300 ms tail, 1000 ms return in 20 steps and the 8 dB ERLE reference:
Referenz, nicht selbst gemessen. These are tuning candidates, not an acoustic
acceptance result. The attack duration and fixed level are implementation defaults.

Only RTC adapts to measured echo return loss enhancement (ERLE). Below the
configured ERLE reference, it adds the shortfall as attenuation, capped at that
reference. With the defaults, measured 0 dB gives gain about 0.100, 7 dB gives
about 0.223, and 8 dB or more gives 0.25. When the current statistics omit ERLE,
the configured fixed gain applies at the next duck onset. New measurements are
adopted only at suspicion onset and ramp through the attack. They do not change
a running hold or return, which avoids gain jumps between statistics. No ERLE
value is inferred from silence or
packet energy. Existing RTC statistics and `ovh report` retain their meaning.

A local speech onset during playback arms a stop. The first nonempty user
transcript fragment from the current provider confirms it. Confirmation can
arrive while local speech continues or within 1200 ms after it ends. The player
consumes the confirmation once and clears only if output is still active.
Local detector activity without a transcript leaves the response on the same
epoch however long it lasts. Ambient noise therefore only ducks, and where
element volume is fixed it changes nothing. A duration limit used to stop the
response without a transcript. It also fired on ambient noise and cut words from
the answer, because a stop discards audio that WebRTC cannot replay. The
accepted cost: if the transcript is missing or arrives after the confirmation
window, local speech does not stop playback. The model can still yield on its
own, a provider with native interruption still stops, and the Stop button and
sound key work as before. A transcript also cannot confirm speech whose local
onset came before the answer was audible, for example when noise already kept
the detector active. Set `profile.player.stopConfirmation = "none"` for
immediate local stops, which ambient noise then triggers too.

A confirmed stop and the Stop button immediately signal clear and fence the old
response. WebRTC fades over 15 ms in visible documents and mutes synchronously
in hidden documents. A speech stop holds mute through local speech plus a 400 ms
release delay, measured from speech end or from a late confirmation. A complete
remote silence gap and new onset can release it sooner. Manual stops retain the
gap rule. PCM flushes at the next render block and fades its last sample to zero
over 5 ms without retaining queued speech. The fade samples do not add to the
rendered source ledger.

The microphone requests echo cancellation, noise suppression and automatic gain
control through ordinary constraints. The report retains the settings the track
actually returns. The recorded phone call reported echo cancellation enabled.
It supplied no noise suppression or automatic gain control settings. Reports
from [OpenAI's community](https://community.openai.com/t/realtimeapi-echo-cancellation-doesn-t-work-for-the-first-10-seconds-of-session/1252805)
and [LiveKit users](https://github.com/livekit/agents/issues/3758) describe echo
during early playback. Echo can still reach provider
transcription. Acoustic suppression with direct RTC playback on a
physical iPhone still need listening verification.

## Verification

The unit tests cover independent suspicion, minimum and tail timing, stepped
return, renewed suspicion, ERLE depth, PCM source accounting at 24/48 kHz,
confirmed interruption and timer cleanup. `bun run test:rtc-browser` serves an
unpaid local peer probe. Run it in Chromium and click the button. It exercises
actual RTC playback, element attenuation and recovery, meter-driven activity,
confirmed mute and delayed old audio suppression. It does not establish acoustic
echo performance or fewer false stops.

Owner listening acceptance after the conversation-feel changes are combined:

1. Start the regular voice profile with speakers at the normal listening level.
2. During a spoken response, make a brief incidental noise. Listen for a smooth
   reduction and return without losing the response.
3. Speak a deliberate interruption. The old response must stop promptly, stay
   silent through continued speech, then allow the next response.
4. Repeat with headphones. Check that ducking does not cause output pumping.
5. Save comparable `ovh report` reports before and after. Compare speech clears
   and interruption timing, and inspect RTC ERLE when available. Record audible
   feedback and false stops manually. Existing report counters alone cannot
   classify a noise event as a false stop.

The offline replay exercises a recorded false onset. One bounded GPT-Live
WebRTC call used synthetic German speech. A local-only detector input caused
ducking without a clear. On the genuine interruption, output became inactive
520 ms after the sample began. The first nonempty user transcript delta arrived
1315 ms after sample start, or 1222 ms after local speech onset. GPT-Live had
already yielded, so the browser left the following answer intact. The offline
probe separately checks the local stop when output keeps coming. The live
session reported 27 seconds, estimated at $0.0225 for Live audio.

The [device-policy Chromium evidence](ducking-device-evidence.json) comes from
`bun run test:device-change-browser`. Native RTC peers, playback, capture worklets
and synthetic device metadata verify suppression for separated groups, renewed
ducking for shared groups, unknown-group fallback and independent confirmed
speech stops. It is an unpaid digital probe, not physical acoustic acceptance.
