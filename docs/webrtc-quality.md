# WebRTC audio quality investigation

The first spoken owner test exposed a temporary concealment spike and a buffer
that stayed high. The browser now requests RED before Opus and a 100 ms receiver
target. Neither codec negotiation nor the receiver target guarantees a sound
improvement. The owner listening test remains the acoustic acceptance step.

## Starting observation

An offline SQLite backup, analysed with `ovh report`, contains these observations:

| Observation                                  | Result                                     |
| -------------------------------------------- | ------------------------------------------ |
| First energy after peer creation             | 6553 ms                                    |
| First detected speech end to received output | 565 ms                                     |
| ICE connected                                | 1980.6 ms                                  |
| Concealment peak                             | 18.01% in one interval, then 8.82%         |
| Actual buffer before the spike               | approximately 122 ms                       |
| Actual buffer peak / last interval           | 412.69 / 382.5 ms                          |
| Selected candidate-pair RTT                  | approximately 130 ms, peak 401 ms          |
| Negotiation                                  | Opus, in-band FEC and transport-cc, no RED |

The 6553 ms includes setup, user silence and the first question. There was no
startup greeting in the observed event sequence. Comparing peer lifetime with a
three-second answer threshold was a measurement error. The report retains this
raw value and separately measures the first response from detected speech end.
The latter uses server receipt times, detector end timing and 100 ms energy
sampling, not acoustic timing.

The apparent speech stop occurred eight seconds before the concealment spike.
The speech activity event followed the clear event by one millisecond. Adjacent
intervals had zero packet loss and zero concealment, with RTT 143 ms. The Silero
change owns detector ordering and historical correlation. Low echo-return-loss
enhancement alone does not establish acoustic echo without device conditions.

## Receiver target limits

The [receiver specification](https://www.w3.org/TR/webrtc/#dom-rtcrtpreceiver-jitterbuffertarget)
allows a target between zero and 4000 ms, or `null`. The effective target is
clamped to the browser's implementation minimum and maximum. The getter returns
the requested value even when the effective target differs. Network conditions
can raise the minimum above the application's request. Reassigning 100 ms cannot
force a network-induced 400 ms buffer back to 100 ms. Reconnecting would discard
media and is not used as a quality fix.

A free Chromium local-peer probe with steady synthetic audio changed the target
from 400 to 100 ms. Each phase lasted six seconds. Interval means were:

| Requested | Actual delay | Measured target | Network minimum |
| --------- | ------------ | --------------- | --------------- |
| 400 ms    | 227.14 ms    | 400 ms          | 27.54 ms        |
| 100 ms    | 218.60 ms    | 100 ms          | 22.99 ms        |

Both phases had zero packet loss and concealed samples. These observations prove
target adjustment and its limited effect on immediate playout. They do not prove
recovery after a loss spike. No network impairment was introduced. The production
native-peer probe passed all 15 playback, stop, silence and cleanup checkpoints,
with zero device errors. Both local peers retained RED in their SDP.

The default request of 100 ms follows the supplied target reference of 93 to
102 ms (reference, not self-measured). A profile can override it through
`player.rtcJitterBufferTargetMs`, or use `null` for browser defaults. The report
keeps the assigned getter (`jitterBufferRequestedMs`) separate from the measured
interval target and actual delay. Unsupported implementations omit the getter.

## RTT reference and API signaling

No comparable media RTT was measured for the supplied reference. The previous
50 ms threshold had no evidence for the public API path. The default
`report.rtcRttMs = 0` disables its light. Numeric RTT stays visible with an
unknown light. A positive profile value enables a deployment-specific threshold.
This preserves the existing numeric configuration contract.

The [documented API endpoint](https://developers.openai.com/api/reference/resources/live/methods/create/)
creates a session and returns its SDP answer after initialization. The examined
documentation provides no free, sessionless answer endpoint. The
[cost documentation](https://developers.openai.com/api/docs/guides/voice-latency-cost)
bills active duration including silence. A negotiation-only request cannot be
claimed free. Local capability and answer checks were therefore performed first.

## Corrected reference observation

The supplied reference was rechecked against the answer SDP in five sessions.
Each answer accepted payloads 111, 0 and 8 (Opus, PCMU and PCMA), without RED.
RED appeared only in the browser offers. The earlier claim of simultaneous FEC
and RED relied on an offer, not negotiated support. The reference therefore also
had no negotiated RED. Its supplied echo-return-loss enhancement was 0.18 dB
(reference, not self-measured). Low enhancement alone does not establish worse
echo cancellation in this client. Device conditions remain unknown.

## Two bounded public-API probes

Both offers preferred RED. Both API answers omitted RED while retaining Opus,
in-band FEC and transport-cc. Concealment improvement through RED cannot be
measured on this path because the provider did not negotiate it. The preference
remains a preparation for provider support, with ordinary browser negotiation
when preferences are unsupported or rejected.

The first probe used the full runtime and produced four persisted statistics in
`ovh report`: requested target 100 ms and RTT 133 ms (unknown light). A provider
error immediately followed ready. Its minimal profile contained an invalid test
backend model, but the sanitized provider error does not prove that was the
cause. A subsequent commentary attempt failed because the provider was already
disconnected. No received audio was measured. The browser peer closed and the
runtime requested closure. No provider closure acknowledgment or usage was
retained. Cost remains unknown, rather than zero. Fifteen initialization seconds
would correspond to USD 0.0125 at the documented active rate, but that is not a
usage receipt.

The second and final probe used the existing provider adapter directly with the
example models, a silent synthetic microphone and the production RTC media
class. The provider confirmed `session.closed`, reason `close_requested`, with
15 active seconds and zero standby seconds. Estimated live cost is USD 0.0125 at
USD 0.05 per active minute. Backend charges and an invoice are not included.
The browser peer, tracks, context and tab were closed.

| Second probe observation                     | Result            |
| -------------------------------------------- | ----------------- |
| Statistics controls                          | 12                |
| Requested receiver target                    | 100 ms throughout |
| Actual interval buffer delay                 | 97.84 to 346 ms   |
| Measured interval target                     | 100 to 430.4 ms   |
| Selected candidate-pair RTT                  | 129 to 455 ms     |
| Late concealment intervals                   | 15.84% and 14.71% |
| Packet loss in those intervals               | 0%                |
| ICE connected                                | 1366.2 ms         |
| Negotiated RED                               | no                |
| Confirmed active usage / estimated live cost | 15 s / USD 0.0125 |

Concealment without reported packet loss is an observation, not a diagnosis.
The measured target exceeded the assigned getter despite a 100 ms request. This
agrees with the specification's limit on control over browser buffering. The
probe ended before recovery could be measured. No packet loss was induced.

Receive bitrate was mostly about 1200 bit/s. First audio energy was not observed.
The provider emitted `context_injection_incomplete` near closure after the
commentary attempt. No spoken output or audible crackle improvement is claimed.
The two-probe limit is exhausted; no third run was made. The first probe's
unconfirmed usage prevents a verified total cost.

[Neutral evidence](webrtc-quality-evidence.json) includes the observed controls,
relative provider event times, local target experiment and summary from the
original runtime report. A separate offline `ovh report` replay of the second
probe's actual controls retains the same buffer, concealment and RTT values.
That replay reconstructs report events; it is not a second production runtime
log. All acoustic acceptance remains with the owner listening test.
