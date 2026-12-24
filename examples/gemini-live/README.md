# Google Gemini Live

This example uses `gemini-live-1` over the WebSocket relay. It supports native
tools, agent approvals, context updates and session resumption at safe turn boundaries.

To use `gemini-4-live` instead, change the model in the profile or in the
browser settings. It applies to the next call.

## Start

Use Bun 1.4.5. From the repository root:

```sh
bun install --frozen-lockfile
bun run build
OVH_GEMINI_TEST_HOME="$(mktemp -d "${TMPDIR:-/tmp}/ovh-gemini.XXXXXX")"
cp examples/gemini-live/profile.toml "$OVH_GEMINI_TEST_HOME/config.toml"
```

Use a separate configuration directory so existing agents, tools, credentials and
saved browser settings do not enter the test. The browser settings catalog offers
Google Gemini Live when its profile and provider key slot are available.

Supply `GEMINI_API_KEY` in the server process environment, then run:

```sh
bun run ovh --home "$OVH_GEMINI_TEST_HOME" --new --port 0 --open
```

Allow the browser's microphone prompt and press Start. Speak German. Press End
when finished. Stop the server with Ctrl+C. Do not copy a secret into a profile,
command argument, log or a second credential file.

## Usage and recovery

- The conversation's Usage panel and `ovh usage` report available token
  counts, costs and gaps. `ovh report` also shows the recorded usage events
  per provider generation.
- The Gemini Live standard rates per million tokens are 0.75 and 3 USD for
  text and audio input and 4.5 and 12 USD for text and audio output. Cached
  input on Gemini Live 1 costs 0.0375 USD for text and 0.15 USD for audio. The
  estimate uses classified tokens on Gemini Live 1 and Gemini 4 Live. It can
  omit unclassified and thought tokens, and the input of a report whose cached
  tokens are not fully classified. Usage reports can include billed history,
  and delayed or missing reports leave gaps.
- The cost limit still uses its conservative allowance for unclassified
  tokens. Delayed or missing reports can allow spending beyond the limit.
- Browser input stays PCM16LE mono at 24 kHz. A streaming area resampler converts
  it to 16 kHz for Gemini. Gemini output stays at 24 kHz. Large output chunks are
  split to fit the relay's one-second packet limit.
- Interruption detection is configurable under Settings, Voice and preferences. The
  adapter advertises supported sources and controls. Gemini defaults to `provider`,
  GPT-Live supports `local` only. Browser overrides apply on the next call and
  Reset restores the profile. Gemini's automatic speech detection interrupts generation. An observed
  `live.outputInterrupted` clears the relay recovery buffer and changes the
  playback epoch, causing the browser player to discard queued audio. The
  microphone continues streaming. In `provider` mode Silero still reports activity
  and controls temporary ducking, but only Gemini interrupts playback. In `local`
  mode automatic provider detection is disabled; confirmed Silero boundaries send
  `activityStart` and `activityEnd`. A bounded 200 ms audio prefix preserves speech
  onset. Only speech and this prefix enter the local-mode provider turn.
- The manual stop button stops local playback. It sends no Gemini cancel command
  or behavioral update. The log therefore reports steering as unaccepted. Speech
  can still interrupt the provider through automatic detection. A manual stop
  alone does not prove provider cancellation.
- Google compresses the context using its default sliding window. Google can
  request a socket change during a long call. At a safe turn boundary, the
  adapter resumes the same session using Google's handle. Without a usable
  handle it opens a fresh session and sends retained conversation context. A
  resumption that Google rejects ends the call with a provider error. The report
  records the reason, outcome and any microphone audio dropped during renewal.
- Plain text typed during a call goes into Gemini's live text stream. The
  conversation records it as typed input and marks it `delivered` when the
  WebSocket accepts the send. Gemini speaks its response in the same call.
  Gemini processes audio and text concurrently, so wait for a pause in speech
  when the order matters. Messages with attachments use the text model and
  show the answer in the thread.

Pricing and protocol were checked on 2026-12-24:
[Google pricing](https://aistudio.google.com/docs/pricing#gemini-live-1),
[Live protocol](https://aistudio.google.com/api-reference/live).

## Listen and inspect

Use the same German prompts, device, room and volume for GPT-Live over WebSocket.
Start with headphones, then try speakers. Keep one call going for at least 12
minutes. Introduce a name or number early and ask for it again after a transport
renewal. Check whether the model follows its original instructions and whether
an open agent approval remains reachable in the web interface and status tools.
Ask for a story of at least 60 seconds. Try pauses and interruptions during a
long answer. Observe any echoed words or unrequested continuation.

Export the report after ending the call:

```sh
bun run ovh report --home "$OVH_GEMINI_TEST_HOME" --json > "$OVH_GEMINI_TEST_HOME/report.json"
```

Check `transportRenewals` for the outcome and `context.observedContextReductions`
for signs of compression. Twelve minutes can exercise socket renewal.
Compression depends on prompt usage, so record whether it was observed.

The report timeline retains provider interruption events, local `playback.clear`,
`playback.activity`, `playback.media_output` and usage details. Its existing
`webrtc.firstResponses` field also works with WebSocket player observations: it
measures detected speech end to the first positive player output per connection
generation. This is a browser observation, not an acoustic latency measurement.
For later turns, compare speech-end and media-output timestamps in the timeline.
Read the conversation transcript in the UI for repeated user words and unwanted
continuations. Record the model, repository commit, transport and listening
observations alongside the report. An audio recording is needed to verify actual
acoustic timing and subjective quality.

Local validation uses fake providers only:

```sh
bun test --preload ./tests/unit/preload.ts tests/unit/gemini-live.test.ts
bun run build
bun test tests/integration/gemini-live.test.ts
bun run check
```

## Detection and response length

The Gemini example prompt asks for detailed explanations and stories in several
paragraphs, and short follow-up questions. The adapter uses the model's
default thinking mode. The shared generation settings describe
`maxOutputTokens` as a ceiling and `temperature` as a sampling control.
Gemini Live 1 and Gemini 4 Live document `thinkingLevel` for reasoning depth and
exclude `thinkingBudget`. On Gemini 4 Live, proactive audio is enabled at all times. Affective dialogue
is unavailable. Google lists other live
models, including Gemini 3.8 Live and an Extended Thinking variant. Its older
half-cascade Live endpoints are retired.
[Generation settings](https://ai.google.dev/api/generate-content#GenerationConfig),
[Live model comparison](https://ai.google.dev/gemini-api/docs/live-api/capabilities#model-comparison),
[Live deprecations](https://ai.google.dev/gemini-api/docs/deprecations#live-api-deprecated-models).

Gemini reports `generationComplete` and `turnComplete` separately. The adapter
uses `turnComplete` to finish a turn and `live.outputInterrupted` to record an
interruption.

Profile detection controls live in `[profile.live.adapters.gemini-live]`:

```toml
interruptionSource = "provider" # or "local"
startSensitivity = "low"       # low or high, independent of interruption timing
endSensitivity = "high"       # provider only
prefixPaddingMs = 100          # provider only
silenceDurationMs = 300        # provider only
```

The example explicitly sets the Kore voice and the detection values above.
Remove an option to use the Gemini default for that option.
Gemini defaults to `START_OF_ACTIVITY_INTERRUPTS`. Low start sensitivity asks
Gemini to detect speech less often. It adds no client delay. End sensitivity and
silence duration control turn completion rather than the interruption trigger.
Local start sensitivity selects a Silero probability threshold (low: 0.8,
high: 0.65), while preserving its existing 64 ms confirmation and 800 ms release.
Without an explicit sensitivity, existing detector thresholds remain effective.

Each completed Gemini turn carries a response ID and a source audio range.
Transcripts arrive independently of audio, so the complete range is joined only
at turn completion. Correlated transcript fragments lose the hearing warning
only after a matching client, provider and playback epoch reports playback
through the end of the range. Deliberate quiet trimming during catch-up counts
separately from lost samples. Interrupted, partial or unobserved playback stays
uncertain. This is evidence of device playback.

Responses summaries use `OPENAI_API_KEY` by default. Set
`profile.summary.api_key` to choose a different reference. The example disables
summary inference. A typed message without attachments uses the live connection.
Text inference for attachments uses `profile.dispatcher` and its own credential.
The configured `profile.language` is sent in the live speech settings.

The adapter declares the enabled workspace tools. Calls pass through the same
effect gate and approval flow as other adapters. To enable `web_search`, configure
a local SearXNG instance with the optional block in `profile.toml`. Web search
runs through the workspace tool.

The adapter batches context at an observed turn boundary. A spoken update can
start a new response. The transport reports when it has sent the batch.
Approval delivery remains uncertain and the open request stays available in
the web interface, `status`.
