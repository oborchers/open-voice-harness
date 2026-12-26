# Google Gemini Live

This example uses `gemini-live-1` over WebRTC, on Google's Live Interactions API.
It supports native tools, agent approvals and context updates during a call. Audio
runs between your device and Google. The page passes Google's data channel messages
to Open Voice Harness, which keeps the API key and runs the tools.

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
  text and audio input and 4.5 and 12 USD for text and audio output. Thinking is
  billed as text output. Cached input on Gemini Live 1 costs 0.0375 USD for text
  and 0.15 USD for audio. Google reports running totals per session, and each
  report is priced as the step since the last one. The tokens of an aborted
  answer can be missing, and delayed or missing reports leave gaps.
- The cost limit still uses its conservative allowance for unclassified
  tokens. Delayed or missing reports can allow spending beyond the limit.
- Google detects interruptions. The page mutes the answer on `output.interrupted`
  and restores sound at the next answer. The local detector still ducks and the
  stop button stops local playback, which sends no command to Google.
- Google compresses the context itself. When it drains a server, the call keeps
  the same session over a new connection. After a network change, a new session
  starts at once with the retained history, and the old one is cancelled in the
  background.
- When the page disappears, Open Voice Harness cancels the session over a short
  control connection that carries no audio. Google refuses it while the page still
  counts as connected, which took up to 45 seconds in tests, so it repeats.
  A page whose scripts stand still while its media connection stays up cannot be
  cancelled; Google ends it after one hour without activity at the latest. The page
  itself hangs up after ten seconds without a sign of the server.
- Typed messages outside a call, and messages with attachments, are answered by
  `gemini-helium` with the same key. You can choose another Gemini text model
  and thinking level per conversation. Costs follow
  [Google's list prices](https://aistudio.google.com/docs/pricing).
- Plain text typed during a call goes into Gemini's live session. The
  conversation records it as typed input and marks it `delivered` when the page
  is connected. Messages with attachments use the text model and show the answer
  in the thread.
- Gemini repeats a tool call now and then. A repeat with the same arguments, while
  the first call runs or right after its result, gets the stored answer and never
  runs again.

Pricing and protocol were checked on 2026-12-24:
[Google pricing](https://aistudio.google.com/docs/pricing#gemini-live-1),
[Live Interactions](https://aistudio.google.com/docs/live-api/live-interactions).

## Listen and inspect

Use the same German prompts, device, room and volume for GPT-Live.
Start with headphones, then try speakers. Keep one call going for at least 12
minutes. Introduce a name or number early and ask for it again later. Check whether the model follows its original instructions and whether
an open agent approval remains reachable in the web interface and status tools.
Ask for a story of at least 60 seconds. Try pauses and interruptions during a
long answer. Observe any echoed words or unrequested continuation.

Export the report after ending the call:

```sh
bun run ovh report --home "$OVH_GEMINI_TEST_HOME" --json > "$OVH_GEMINI_TEST_HOME/report.json"
```

The report timeline retains provider interruption events, local `playback.clear`,
`playback.activity`, `playback.media_output` and usage details. Its existing
`webrtc.firstResponses` field measures detected speech end to the first received
output per connection. This is a browser observation, not an acoustic latency
measurement.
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
paragraphs, and short follow-up questions. The adapter leaves the thinking level
at Google's default.

Profile detection controls live in `[profile.live.adapters.gemini-live]`:

```toml
startSensitivity = "low"       # low or high
endSensitivity = "high"
prefixPaddingMs = 100
silenceDurationMs = 300
```

The example explicitly sets the Kore voice and the detection values above.
Remove an option to use the Gemini default for that option. Low start sensitivity
asks Gemini to detect speech less often. It adds no client delay. End sensitivity
and silence duration control turn completion rather than the interruption
trigger. Local start sensitivity selects a Silero probability threshold (low: 0.8,
high: 0.65), while preserving its existing 64 ms confirmation and 800 ms release.
Without an explicit sensitivity, existing detector thresholds remain effective.
Google documents these fields without saying whether they apply over WebRTC.

Titles and summaries use `gemini-helium` with the same Gemini key and may incur
costs. Set `conversation_titles = false` under `[profile]` or `enabled = false`
under `[profile.summary]` to switch them off. A typed message without attachments
uses the live connection. Text inference for attachments uses `gemini-helium`, or
`profile.dispatcher` and its own credential when configured.
The configured `profile.language` is sent in the live speech settings.

The adapter declares the enabled workspace tools. Calls pass through the same
effect gate and approval flow as other adapters. To enable `web_search`, configure
a local SearXNG instance with the optional block in `profile.toml`. Web search
runs through the workspace tool.

The adapter batches context at a pause. A spoken update waits for the current
answer and is first spoken after the ready tone. Approval delivery remains
uncertain and the open request stays available in the web interface, `status`.
