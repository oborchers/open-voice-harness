# Silero v6.3 and interruption timing

The browser now serves the official MIT Silero v6.3 model from release commit
`63d4a2a7bfce8cd9bb39ed8fa0afcb5236d73e01`. Its SHA-256 is
`f6f4407b41e05e277e7f5cfd9b9ae957b1dfe763c6076a934734c0b448e09b31`.
The model is vendored, and ONNX Runtime Web 1.22.0 WASM is served locally.
Builds check their hashes. Neither requires a runtime CDN.

The [official release](https://github.com/snakers4/silero-vad/releases/tag/v6.3)
retains the input ABI. Its
[official runner](https://github.com/snakers4/silero-vad/blob/63d4a2a7bfce8cd9bb39ed8fa0afcb5236d73e01/src/silero_vad/utils_vad.py)
requires 512 samples at 16 kHz, plus 64 context samples. That is 32 ms, so the
10 ms reference window cannot be used directly with this model. Padding or
repeating samples to claim 10 ms inference would change the recurrent stream.

The default attack now requires 64 ms (two frames), and release remains 800 ms.
Even existing 20 ms profile overrides require two frames for a hard stop.
Thresholds remain 0.65 to start and 0.35 to end. Release measures consecutive
below-threshold frames. Intermediate probabilities reset the release counter.
See [interruption recovery](false-stop-recovery.md) for the current timing,
quiet-speech comparison, suspicion gates and recovery deadlines. The table below
records the earlier 20/800 candidate before the false-stop correction.

The existing worklet, shared microphone and band-limited resampler remain.
`@ricky0123/vad-web` 0.0.31 (ISC) is a development-only reference. It floors
20/32 to zero speech frames, so its real-start event does not fire for that
candidate. Its full microphone path would also duplicate capture and replace
our resampler. A small bounded streaming detector implements `BargeInDetector`
and retains no utterance audio. The inference queue remains bounded.
Ducking is outside this change.

## Reproducible digital comparison

Run `bun test tests/integration/vad-comparison.test.ts` after a frozen install.
It runs the actual v5 and v6.3 model bytes with the same local WASM runtime and
identical 16 kHz PCM. Fixtures in `tests/fixtures/vad` contain neutral local TTS,
silence, synthetic music and a simulated attenuated, filtered speech echo.
Speech uses eSpeak NG 1.52.0 with its built-in `en-us` formant voice, at
165 words/minute. The fixture text, generator and generated WAVs are licensed
under MIT in `apps/web/ASSET-LICENSES.txt`. The eSpeak NG program itself is
GPL-3.0-or-later and is not shipped. The [GNU output FAQ](https://www.gnu.org/licenses/gpl-faq.html#GPLOutput)
explains the distinction between program and generated output from our own text.
`generate.py` documents the exact local command and synthesizes the other files.
No API, credentials, microphone or paid service is used.

Every recording lasts 5.557 seconds. The speech baseline uses the old public
FrameProcessor and 64/300 ms settings. The v6.3 comparison first retains those
settings, then used the streaming detector with 20/800 ms settings. The current executable
comparison instead tests 64/800 and 96/800, including 20 dB quieter speech.
Latency below is the first sample above -40 dBFS to the end of the first frame
that confirms speech. It excludes inference wall time, device flush and acoustic
latency. False stops count starts in non-user fixtures. Additional starts during
user speech are segmentation, not false stops. The older 300 ms release splits
the two-sentence fixture into two starts; the 800 ms candidate keeps one start.

| Fixture              | v5, 64/300                     | v6.3, 64/300                   | v6.3, 20/800                  |
| -------------------- | ------------------------------ | ------------------------------ | ----------------------------- |
| User speech          | 0 false stops, 2 starts, 86 ms | 0 false stops, 2 starts, 86 ms | 0 false stops, 1 start, 54 ms |
| Silence              | 0 false stops                  | 0 false stops                  | 0 false stops                 |
| Music                | 1 false stop, 588 ms           | 0 false stops                  | 0 false stops                 |
| Residual speech echo | 1 false stop, 90 ms            | 1 false stop, 122 ms           | 1 false stop, 90 ms           |

These are short fixture results, not general error rates. The faster candidate
also reacts 32 ms faster to residual speech echo than v6.3 with the old settings. A speech classifier alone cannot
identify whose speech produced an echo. The real loudspeaker test remains
necessary. No physical echo-cancellation improvement is claimed.
The [numeric evidence](silero-v6-evidence.json) contains all runs.

## Existing session report

`ovh report` was run on a copy of the previous function-test database, including
its SQLite sidecars. SHA-256 checks confirmed the original files stayed unchanged.
The report has 28 WebRTC observations. ERLE (echo return loss enhancement)
averages 1.145 dB. The receive buffer averages 209.269 ms, with a 412.692 ms
maximum. Maximum interval concealment is 18.007%, loss 1.961%, and RTT 401 ms.

The reported false stop at sequence 95 was a reporting-order defect. The client
sent `clear(reason=speech)` 1 ms before sequence 100, a positive speech event
with probability 0.777. The new client publishes speech before clearing playback.
For historical logs, reports correlate a speech clear with the following speech
observation only within 50 ms, without crossing client/provider boundaries.
This removes that false_stop finding. It does not prove the classifier heard
user speech rather than echo. Stops without nearby speech evidence still fail.

The historical report still fails for `slow_first_word`: 6553 ms from peer
creation to first audio. This is separate transport timing work. It is not a
new v6.3 session and does not establish a passed owner hearing test.

## Owner loudspeaker check

1. Run `bun install --frozen-lockfile` and `bun run build`, then start the normal
   voice profile with `bun run ovh --profile german`. Existing profiles retain
   explicit overrides: set `[profile.detector]` to `minSpeechMs = 64` and
   `redemptionMs = 800` for this test, as in the updated example. Use normal
   local credential loading. Do not copy credentials into the browser.
2. Select laptop speakers, start one session and request a short spoken answer.
   Stay quiet during playback, then interrupt once with a neutral sentence.
3. Confirm that quiet playback and room noise do not stop the answer. Confirm
   that the interruption stops playback promptly and short pauses do not cause
   repeated stop events. Then test a second answer after the 800 ms release.
4. End the session. Run `bun run ovh report <session> --profile german --json`.
   Inspect `false_stop`, WebRTC echo values and any missing observations. Report
   audible echo stops even when local VAD evidence makes the report pass.

Oliver performs this final acoustic acceptance. The ready pull request does not
claim it has passed. Rollback is a revert of this change.
