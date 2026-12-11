# Speech-suspicion ducking

A separate suspicion detector observes the same Silero probabilities as the
barge-in detector. It starts after two consecutive frames at 0.5 and ends after
three consecutive frames below 0.2 (96 ms at the model cadence). It shares one
inference per frame, not the confirmation state. Hard stops independently require
two consecutive frames at 0.65. Both durations and thresholds are profile values.
A probability between the suspicion and confirmation thresholds can lower playback
without clearing it.

Both PCM and RTC apply an output-only gain envelope. RTC uses the audio element's
`volume`: this preserves browser RTC playback, default output selection and the
upstream `rtc-meter` tap. The meter remains independent of attenuation and mute.
PCM measures output activity before attenuation and preserves its source ledger.
No equalization, compression, reverb or voice postprocessing is applied.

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

Confirmed barge-in and the stop button immediately signal clear/stop and fence
the old response. In hidden documents RTC mutes synchronously, without timers.
Visible documents apply the first attenuation synchronously, then fade over
15 ms based on elapsed time. The first overdue timer mutes immediately instead
of continuing a sequence of delayed steps. RTC holds mute through confirmed speech, then releases on provider user-turn
confirmation or a 400 ms speech-end deadline. An unconfirmed false stop also
expires after 1200 ms. A complete remote silence gap and new onset remain an
earlier release trigger. Manual stops retain the gap rule. See
[interruption recovery](false-stop-recovery.md) for profile values and limits.
Ducking return cannot release that mute. PCM flushes at the next render block
and fades its last sample to zero over 5 ms, without retaining queued speech.
Its existing speech-end and remote-quiet release policy remains intact.
Accepted residual risk: this PCM fade uses `lastOutput`, the last stored sample,
rather than continuing the original waveform. Its transition samples do not
add to the rendered source ledger.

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

No speaker listening test or reduction in false stops is claimed by this PR.

The [device-policy Chromium evidence](ducking-device-evidence.json) comes from
`bun run test:device-change-browser`. Native RTC peers, playback, capture worklets
and synthetic device metadata verify suppression for separated groups, renewed
ducking for shared groups, unknown-group fallback and independent confirmed
speech stops. It is an unpaid digital probe, not physical acoustic acceptance.
