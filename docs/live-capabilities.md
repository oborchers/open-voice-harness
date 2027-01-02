# Live adapter capability matrix

**Provider can** shows what each service offers. **OVH uses** shows what Open
Voice Harness sends or accepts for the listed model and connection. **Gap**
marks a feature the integration still lacks. A blank reason means both columns
match. Offline tests compare the tables with the adapter settings and the
requests sent by each test adapter. The separate text and summary endpoints
are described in [the runtime contract](runtime-contract.md). Model Context Protocol
and Agent Client Protocol use a [separate matrix](protocol-capabilities.md).

Local ACP folder selection uses the existing function-tool transport. Gemini
Live declares the preview and submission when it creates the session. GPT-Live
Responses declares both tools. The selected path is carried as tool result data.

The voice model controls its own call with the function tool `call_control`
([call control](runtime-contract.md#call-control)). Gemini Live declares it when
it creates the session, and GPT-Live Responses declares it too. A hang-up waits for the tool result to reach the
provider and then for one second of silence on the device. It never requires a
further response of the model. The same tool turns the
[updates while a task runs](backchannel.md#updates-while-a-task-runs) off and on
for the call, with both providers. With GPT-Live Responses the adapter also tells the
voice model silently that a carried out control is settled, because it otherwise
delegates the same request again. When the caller turns on again what the model
turned off, the model of both providers gets that state as silent context, which
asks for no answer. A press for something the model did not turn off says nothing
to it. Offline peers exercise the GPT-Live Responses
and Gemini Live paths. No paid call has checked the timing of a
spoken goodbye.

The project inbox uses function-tool results for GPT-Live and Gemini Live.
Inbox reads return source quotes in small pages on request. Offline peers exercise the actual tool declarations and
results for GPT-Live Responses and Gemini Live. A tool retrieval marks the exact
returned revision read. A pushed message becomes read on provider acknowledgement
or new model speech after handoff in the same call. GPT-Live uses reflected
output audio or spoken transcript after one second without either to identify
new speech because it has no speech-end event. Gemini Live also
provides output-end boundaries. Queued Gemini messages count only after transport
handoff. Existing speech fragments do not count. Interruption and playback end
retain the correlation for late acknowledgement or new speech. Browser loss and
resume retain it within the same call and provider connection. Provider disconnect
or call end clears it. A new peer for the same session keeps them for Gemini. GPT-Live has no such proof, so later speech after renewal
does not read its earlier unacknowledged handoffs. Read state proves neither playback nor complete hearing and does not change
an uncertain delivery outcome, retries, answers or approvals. A newer revision
stays unread. Personal read status never restricts model access to a valid notice.

## fake

| Capability                     | Provider can             | OVH uses         | Reason for any difference                                                                   |
| ------------------------------ | ------------------------ | ---------------- | ------------------------------------------------------------------------------------------- |
| Endpoint                       | In-process               | In-process       |                                                                                             |
| Models                         | None                     | None             |                                                                                             |
| Transports                     | In-process               | WebRTC           | The browser gets a marker as SDP answer and keeps the call silent. No media peer is opened. |
| Audio input                    | None                     | None             |                                                                                             |
| Audio output                   | None                     | None             |                                                                                             |
| Interruption                   | None                     | None             |                                                                                             |
| Stop speech from a button      | No model speech          | Unsupported      | There is no model audio to stop.                                                            |
| How tools run                  | None                     | None             |                                                                                             |
| Provider-run tools             | None                     | None             |                                                                                             |
| Context updates                | Keep envelopes in memory | Unacknowledged   | No remote peer to acknowledge delivery.                                                     |
| Context window                 | None                     | None             |                                                                                             |
| Context message size           | No wire packet           | No practical cap | The test adapter stores context in memory.                                                  |
| Keep the same provider session | No remote session        | Unsupported      | There is no provider session.                                                               |
| Usage                          | None                     | None             |                                                                                             |

## gpt-live

OpenAI Live references checked on 2026-12-19 for all three listed models. GPT-Live 1.2 is the default when no model was saved. Explicit
1.1 and 1 selections remain unchanged. A missing catalog entry or rejected
1.2 session offers 1.1 in the error message, without silently changing models.
Only first-time setup explicitly saves 1.1 if a successful catalog omits 1.2
and includes 1.1, and displays that choice in its result.
[GPT-Live 1 deprecation][openai-deprecations] schedules shutdown for 2027-06-01
and recommends 1.1 as replacement. It remains selectable until then.

| Capability                     | Provider can                                                                                                              | OVH uses                                                                                                                                                                                                                               | Reason for any difference                                                                                                                                                                                                                                                                                                        |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Endpoint                       | [Live Sessions API][openai-live]                                                                                          | `/v1/live/sessions`                                                                                                                                                                                                                    | OVH posts the offer and opens a separate WebSocket for control messages.                                                                                                                                                                                                                                                         |
| Models                         | [GPT-Live model family][openai-live]                                                                                      | gpt-live-1.2, gpt-live-1.1, gpt-live-1                                                                                                                                                                                                 | The browser also accepts provider model IDs entered by the operator.                                                                                                                                                                                                                                                             |
| Transports                     | [WebRTC, WebSocket and SIP][openai-live]                                                                                  | WebRTC                                                                                                                                                                                                                                 | OVH removed the audio WebSocket by design, so a network that blocks WebRTC gets no voice. Gap: The integration has no telephone connection.                                                                                                                                                                                      |
| Audio input                    | [PCM at 24 or 16 kHz, G.711 μ-law or A-law at 8 kHz on WebSocket][openai-audio]                                           | Negotiated WebRTC track                                                                                                                                                                                                                | The browser negotiates media with the provider. No audio passes through OVH, and OVH converts none.                                                                                                                                                                                                                              |
| Audio output                   | [The same format as input on WebSocket][openai-audio]                                                                     | Negotiated WebRTC track                                                                                                                                                                                                                | The browser plays the negotiated media track.                                                                                                                                                                                                                                                                                    |
| Conversation language          | [Startup instructions and documented built-in voice languages][openai-context] plus [regional examples][openai-languages] | Suggestions from those sources and a custom language tag. An explicit choice goes in startup instructions on GPT-Live 1, 1.1 and 1.2.                                                                                                  | OpenAI publishes examples and voice languages. Other languages can be entered directly. Sources checked 2026-12-13.                                                                                                                                                                                                              |
| Speech wake and standby        | [WebRTC speech wake and idle timeout][openai-context]                                                                     | The configured threshold (0 to 1), and a speech wake policy with enabled standby. The threshold is omitted when unset.                                                                                                                 | Wake controls when inference starts or resumes, independently of active turn detection.                                                                                                                                                                                                                                          |
| Active turn detection          | [Built into full-duplex GPT-Live][openai-live]                                                                            | GPT-Live 1, 1.1 and 1.2 handle active turns.                                                                                                                                                                                           | The [create-session][openai-create] schema exposes no active speech threshold, end-of-speech silence or automatic interruption setting. Speech eagerness is a separate startup setting on 1.2.                                                                                                                                   |
| Speech eagerness               | [Startup `speech_eagerness`: low, medium, high][openai-context]                                                           | Optional `speechEagerness` on 1.2. Unset sends no field.                                                                                                                                                                               | Medium is the provider default. Immutable after startup. OVH does not offer or send it for 1.1 or 1 because their support is unverified.                                                                                                                                                                                         |
| Voice defaults                 | [Documented voice languages][openai-context]                                                                              | One fixed voice for a configured language without a choice. See [voices](voices.md).                                                                                                                                                   | OpenAI names no default voice by language, so OVH picks one. A chosen voice always stays.                                                                                                                                                                                                                                        |
| Built-in voices                | [48 voices and documented language/regional influence][openai-context]                                                    | All 48 choices, custom voice IDs, optional BCP-47 `language` and `accent` metadata                                                                                                                                                     | Ten legacy voices have no published language metadata. Unspecified accents are omitted. No voice language is enforced.                                                                                                                                                                                                           |
| Video input                    | [GPT-Live 1.2 WebRTC video][openai-model-12]                                                                              | Audio only                                                                                                                                                                                                                             | Gap: Video negotiation and video delegation are outside this integration.                                                                                                                                                                                                                                                        |
| Local speech sensitivity       | Browser speech detector                                                                                                   | The local detector arms a stop after 64 ms by default, at 0.65 or 0.8 for low sensitivity. Independent suspicion ducks after 64 ms at 0.5. See the [runtime contract](runtime-contract.md#speech-suspicion-ducking) for the rationale. | This setting is local to OVH.                                                                                                                                                                                                                                                                                                    |
| WebRTC browser events          | [Allowlisted server and client events][openai-create]                                                                     | Input and output transcript deltas                                                                                                                                                                                                     | The server owns commands and tool results. The browser data channel cannot submit commands or receive backend tool data.                                                                                                                                                                                                         |
| Typed input                    | [Typed text can ask for a spoken reply][openai-tools]                                                                     | Live reply or text model                                                                                                                                                                                                               | The backend gets a user message and a run, after a running response and open tool results. Receipt covers the voice appends only.                                                                                                                                                                                                |
| Image input during a call      | No image append in the [Live client events][openai-wire]                                                                  | Text model                                                                                                                                                                                                                             | GPT-Live 1, 1.1 and 1.2 send image bytes through the text endpoint. No pending-image context is appended to Live. Only the completed answer enters Live as own assistant context. The read-aloud setting controls speech.                                                                                                        |
| Interruption                   | [Full-duplex speech][openai-live]                                                                                         | Local                                                                                                                                                                                                                                  | A user transcript triggers the local stop. Local detector activity without one only ducks. Profiles can disable the confirmation wait. Browser suspicion ducks the received audio. The gain holds for at least 750 ms, with a 300 ms tail and 1000 ms return. Ducking can be disabled.                                           |
| Stop speech from a button      | [Steering instructions][openai-tools]                                                                                     | Unsupported                                                                                                                                                                                                                            | The [GPT-Live commands][openai-wire] have no general speech cancellation command. `session.output_audio.fixture.play` interrupts speech to play an external recording and mutes incoming audio during playback. OVH does not implement fixture playback. The button stops local playback.                                        |
| How tools run                  | [Responses, Client][openai-tools]                                                                                         | Responses                                                                                                                                                                                                                              | Client delegation needed a second model to choose tools, with its own permission rules that every tool change had to maintain. Decisions delegation has no use case in the voice harness.                                                                                                                                        |
| Responses backend              | [Model-specific effort and live updates][openai-tools]                                                                    | GPT-6 Luna at setup. On GPT-Live 1, 1.1 and 1.2, the Responses model and effort can change via `session.update`.                                                                                                                       | The [Responses model table](#responses-models) gives effort choices and defaults. A custom Live model ID can start a call if accepted by the provider. Its Responses changes apply from the next call because in-call updates are unverified.                                                                                    |
| Provider-run tools             | [Responses tools including web search][openai-tools]                                                                      | web_search, file_search, code_interpreter, image_generation                                                                                                                                                                            | Tools run only when the profile enables them. Local shell, computer, patch and remote MCP execution stay behind the local tool gate.                                                                                                                                                                                             |
| Responses tool rounds          | [Multiple calls per response][openai-tools]                                                                               | Parallel reads and ordered effects                                                                                                                                                                                                     | The request passes the provider setting only if set. The server groups calls and finishes the results before continuing.                                                                                                                                                                                                         |
| Responses function rules       | [Optional strict mode and tool selection][openai-create]                                                                  | Optional strict mode and tool selection                                                                                                                                                                                                | Without `functionStrict`, a function with optional fields says `strict: false`, because the API [turns an omitted `strict` into strict mode][openai-strict], which makes every field mandatory. `functionStrict = true` requires every field and lets optional ones be `null`. All calls still use the local argument validator. |
| Reload MCP tools               | [Live tool list replacement][openai-tools]                                                                                | Responses declarations are replaced through `session.update`.                                                                                                                                                                          | The provider acknowledges the update before Responses validation. Another reload can retry an unconfirmed update. Refused declarations stay out for the conversation.                                                                                                                                                            |
| Own text-model answers         | [Thinking and commentary appends][openai-context]                                                                         | GPT-Live 1, 1.1 and 1.2 receive `assistantReply` context, separate from external notices. A short spoken response in the model’s own words is always requested.                                                                        | There is no mid-call assistant-role item command on this endpoint. Commentary plus a profile instruction requests a short response without reading the answer verbatim. The provider may repeat any appended context. Checked 2026-12-19.                                                                                        |
| Context updates                | [Acknowledged][openai-context]                                                                                            | Acknowledged                                                                                                                                                                                                                           |                                                                                                                                                                                                                                                                                                                                  |
| Context window                 | [128000 tokens by default][openai-context]                                                                                | 128000 tokens                                                                                                                                                                                                                          | Profile can set an explicit context limit.                                                                                                                                                                                                                                                                                       |
| Context display                | [Latest context usage ratio][openai-context-usage]                                                                        | Last measured share on GPT-Live 1, 1.1 and 1.2                                                                                                                                                                                         | The sideband uses the provider ratio against the documented 128000-token model window. The receipt time identifies the latest available measurement.                                                                                                                                                                             |
| Context message size           | [500 content tokens][openai-context]                                                                                      | 500 content tokens                                                                                                                                                                                                                     | Larger updates are split without shortening the content.                                                                                                                                                                                                                                                                         |
| Startup instructions           | [16384 tokens in session.instructions][openai-context]                                                                    | 16384 tokens                                                                                                                                                                                                                           | GPT-Live 1, 1.1 and 1.2 share this API limit. OVH uses a 15564-token startup budget, 5% below the provider cap, with the local OpenAI o200k_base tokenizer. Overflow can use instruction appends.                                                                                                                                |
| Responses startup instructions | [Separate backend instructions][openai-create]                                                                            | No separate field limit documented                                                                                                                                                                                                     | Checked on 2026-12-13. The 16,384-token cap is documented for the voice field. The selected Responses model still has a context window, for example [1,050,000 tokens for GPT-6 Luna][openai-luna]. That window is shared with the rest of the model input and output.                                                           |
| Keep the same provider session | [Attach controls to an active session][openai-sideband]                                                                   | Unsupported                                                                                                                                                                                                                            | OVH reattaches to the active media session after losing its control connection. Only the control channel reconnects.                                                                                                                                                                                                             |
| Fork a stored provider session | [Fork a finalized recording][openai-fork]                                                                                 | Supported                                                                                                                                                                                                                              | GPT-Live 1, 1.1 and 1.2 use the [WebRTC][openai-fork-rtc] fork endpoint when storage is enabled and settings can be inherited or overridden.                                                                                                                                                                                     |
| Usage                          | [Cumulative voice duration][openai-context]                                                                               | Cumulative seconds                                                                                                                                                                                                                     | Delegated Responses usage is separate from Live session time. Conversation estimates use reported active seconds and a recorded rate for GPT-Live 1.1 and 1.2. Missing final or standby usage stays visible.                                                                                                                     |

### Responses models

These choices apply to the GPT-Live Responses backend.
The offered effort levels follow the model pages. For Sol, the model page
explicitly excludes `none`. For custom model IDs, the picker offers all effort
levels used by the built-in choices. The provider can reject an unsupported pair.
An empty default in the table means the picker has no documented fixed default.

| Model           | Effort choices                      | Default | Source                                                                              | Checked    |
| --------------- | ----------------------------------- | ------- | ----------------------------------------------------------------------------------- | ---------- |
| `gpt-6-luna`    | none, low, medium, high, xhigh, max | medium  | [GPT-6 Luna](https://developers.openai.com/api/docs/models/gpt-6-luna)              | 2026-12-13 |
| `gpt-6.1-terra` | none, low, medium, high, xhigh, max | medium  | [GPT-6.1 Terra](https://developers.openai.com/api/docs/models/gpt-6.1-terra)        | 2026-12-13 |
| `gpt-6.2-sol`   | low, medium, high, xhigh, max       |         | [GPT-6.2 Sol](https://developers.openai.com/api/docs/models/gpt-6.2-sol)            | 2026-12-13 |
| `gpt-6.3-astra` | low, medium, high, xhigh, max       |         | [GPT-6.3 Astra](https://developers.openai.com/api/docs/models/gpt-6.3-astra)        | 2026-12-13 |
| `gpt-6-astra`   | low, medium, high, xhigh, max       |         | [GPT-6 Astra](https://developers.openai.com/api/docs/models/gpt-6-astra)            | 2026-12-16 |
| `gpt-6.2-astra` | low, medium, high, xhigh, max       |         | [GPT-6.2 Astra](https://developers.openai.com/api/docs/guides/deployment-checklist) | 2026-12-16 |
| `gpt-6.1-sol`   | low, medium, high, xhigh, max       | medium  | [GPT-6.1 Sol](https://developers.openai.com/api/docs/models/gpt-6.1-sol)            | 2026-12-16 |
| `gpt-6-sol`     | none, low, medium, high, xhigh, max | medium  | [GPT-6 Sol](https://developers.openai.com/api/docs/models/gpt-6-sol)                | 2026-12-16 |

The deployment checklist explicitly lists the positive GPT-6.2 Astra effort
levels in its “Set up reasoning.effort” section. Its model card documents
rejection of `none`.

Choose **Use profile setting** to inherit that profile's reasoning effort.
Choose **Provider default** to omit effort at startup. A running session
uses a documented model default to replace a prior explicit choice. When
there is no documented default, this change may have to wait for the next call.
The [session update reference][openai-update] describes the update payload.
Its effort enum omits `max`, which the model pages list. This discrepancy
leaves live acceptance of `max` unconfirmed.

### GPT-Live playback evidence

[Missing reply recovery](live-reply-recovery.md) uses an eight-second local
activity or transcript-quiet estimate. It sends one Live
instruction, preserves actual provider lifecycle observations, and can be
disabled with an empty `profile.strings.reply_recovery`. This is not a provider
voice-turn completion signal.

The [GPT-Live conversation guide][openai-context] and [sideband reference][openai-sideband]
describe `session.output_transcript.delta` as a fragment with approximate session
times. The fragment has no documented response ID, and the stream has no final
transcript event per answer. The input delta likewise has no input ID. The
conversation view joins timed fragments by speaker and provider session on the
WebRTC sideband. It keeps explicit IDs separate when present.
The first received fragment sets the row position, even when fragments arrive
out of audio order. Tool events and overlapping speech leave those blocks open.
Reflected sideband audio has session timestamps,
but no completed answer range or link to rendered browser samples.
`session.paused` reports inference standby. Nested `response.event` messages
describe delegated backend work. The server buffer events
`output_audio_buffer.stopped` and `output_audio_buffer.cleared` belong to the
[separate Realtime API][openai-realtime-events] and report server state. Live's
fixture completion event also reports a server mixer drain, for audio supplied
by the application.

The [GPT-Live WebRTC guide][openai-live-webrtc] puts audio on a media track and
events on the data channel. OVH reads transcript fragments from the sideband.
The [session creation request][openai-create] permits transcript events on the
browser data channel, which OVH opens without a message handler. OVH observes
remote audio activity and local interruptions. Receiver samples also quantify
output received during local stops. The [runtime contract](runtime-contract.md#webrtc-output-accounting)
describes the accounting and attribution limits.

[WebRTC receiver statistics][webrtc-inbound] count samples across the track.
`totalSamplesReceived` includes `concealedSamples`, which replace missing or
late audio. `audioLevel` measures recent signal strength. OVH's Web Audio meter
taps the remote track before local muting, and only the audio element plays
sound. Even an [audio output timestamp][web-audio-timestamp] would need a known
final sample tied to the answer. A speech pause, delayed tail audio, and
completed speech can all produce the same quiet reading.

GPT-Live transcript entries stay `uncertain` after a local stop.
A nonempty user transcript during a local speech candidate
and the Stop button can clear local playback. The [WebRTC media path](../apps/web/platform/rtc.ts)
then sends a clear with the playback generation through the
[browser controller](../apps/web/client/controller.ts). It identifies the stream of audio the browser cleared.
The [interruption handler](../packages/server/src/ingress/voice-interruption.ts)
uses the transcript that arrived before the confirmed clear for steering. The
fragment identifies user input, with no link to the answer it interrupted.

The [primary WebSocket][openai-wire] and [WebRTC sideband][openai-sideband]
define delivery order for assembling transcript fragments. The
[conversation guide][openai-context] says delivery can be uneven and a gap in
arrival may be network delay. A fragment received after a clear could still
describe audio from before it, and adjacent fragments can span a turn boundary
that Live does not signal. The [GPT-Live adapter](../packages/live/src/gpt-live.ts)
accepts a transcript `response_id` if present. The Live references document
neither that field on transcript fragments nor an answer-specific interruption
event. A steering command acknowledgement confirms the timeline append.
It gives no answer ID and does not guarantee that the model acted on it.

OVH therefore marks no stored GPT-Live answer as `interrupted` or `played`.
Picking the most recent fragment could mark an earlier answer, and `played`
would need evidence that the device rendered through a documented end of that
answer.

[openai-live-webrtc]: https://developers.openai.com/api/docs/guides/voice-webrtc?voice-api=live
[openai-realtime-events]: https://developers.openai.com/api/reference/resources/realtime/server-events
[webrtc-inbound]: https://www.w3.org/TR/webrtc-stats/#inboundrtpstats-dict*
[web-audio-timestamp]: https://www.w3.org/TR/webaudio/#dom-audiocontext-getoutputtimestamp

Primary and sideband payload review (2026-12-19): WebSocket `session.start`
and WebRTC create-session keep the same audio configuration and Responses
structure for 1.1 and 1.2. `session.update` can replace the Responses backend
model for following delegations. Validation is asynchronous, and a validation
failure does not roll back the configuration. Startup speech eagerness cannot
be changed by that command. All three text appends require nullable
`delegation_id`, split content at 500 tokens, and receive `*.appended`
acknowledgements for timeline admission, not playback. Reflected audio appends
are not acknowledgements. Responses events retain the outer `delegation_id`.
The entire [primary event list][openai-wire] contains no end or cancellation
event for normal model speech. Fixture playback receipts are about the supplied
recording. Additional gaps are Decisions, SIP/DTMF, independent input mute,
`info`, fixture playback and video delegation. None establishes a 1.2 breaking
change. The [create reference][openai-create] deprecates `connector_id` for new
models. OVH sends neither that field nor a connector-based configuration.

Audio pricing for 1.1 remains versioned 2026-12-11. The independently checked
1.2 price version is 2026-12-19: [active audio 0.05 USD/minute and standby
0.02 USD/minute][openai-pricing], billed per second. Backend inference and tools
are separate. The 1.2 video rate is 0.07 USD/minute and is not used by OVH.
The documented context window remains 128000 tokens and calls last at most
two hours. Offline conformance exercises every listed model.
Actual 1.2 voice quality, interruptions, tool use, photo replies, notices between
calls and reconnect still require a provider acceptance call by the operator.

## gemini-live

| Capability                            | Provider can                                                                                               | OVH uses                                                                                                                                                                              | Reason for any difference                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| ------------------------------------- | ---------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Endpoint                              | [`/v1beta/interactions` and `/v1beta/interactions/{id}:webrtc`][gemini-interactions]                       | `/v1beta/interactions` and `/v1beta/interactions/{id}:webrtc`                                                                                                                         |                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Models                                | [`gemini-live-1` and `gemini-live-duplex-1`][gemini-models] over the Live Interactions API                 | gemini-live-1                                                                                                                                                                         | Shipped choice and default. `gemini-live-duplex-1` is not offered for two reasons. Google documents text `input` for [`gemini-live-1` only][gemini-models], so notices and agent results would not reach a Duplex call. OVH records a [price][gemini-pricing] only for `gemini-live-1`, so a cost limit would not count a Duplex call. Other IDs can be entered by hand, and Usage then shows the price as unavailable. The model list also names models of the old WebSocket API, which OVH cannot connect to, and names no methods for `gemini-live-1` (checked 2026-12-27). `gemini-4-live` is one of the old ones. OVH reads an old line as `gemini-live-1`. |
| Transports                            | [WebRTC and WebSocket][gemini-interactions]                                                                | WebRTC                                                                                                                                                                                | Audio travels between the browser and Google. The page forwards the data channel to OVH, because Google attaches one transport per session. A WebSocket carries only the cancel of a session whose page is gone.                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Audio input                           | [Negotiated media][gemini-interactions]                                                                    | Negotiated WebRTC track                                                                                                                                                               | The browser negotiates media with the provider. No audio passes through OVH, and OVH converts none.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| Audio output                          | [Mono PCM16LE at 24000 Hz][gemini-live]                                                                    | Negotiated WebRTC track                                                                                                                                                               | The browser plays the negotiated media track.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Transcript grouping                   | [Transcripts with IDs for both sides][gemini-interactions]                                                 | Each utterance keeps its transcript ID                                                                                                                                                | Interim parts only signal that the caller speaks. A turn ends when the status is `idle` or `requires_action`, or on `output.interrupted`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Voices                                | [30 built-in voices][gemini-speech] and the [voice library][gemini-voices]                                 | Both, by language, plus a custom ID. See [voices](voices.md).                                                                                                                         | The library is read for one language and region at a time, because Google's list matches no bare language code. Voices of languages outside the SpeechConfig codes can only be entered by ID. Over WebRTC, eight German library voices were accepted (2026-12-26).                                                                                                                                                                                                                                                                                                                                                                                               |
| Conversation language                 | [Live supported languages][gemini-languages] and the narrower [SpeechConfig language codes][gemini-speech] | The picker uses the Live list and accepts a custom tag. An explicit language goes in system instructions. OVH also sends the code in `speech_config` for documented codes.            | Unset language leaves both the instruction and code out. Languages outside the SpeechConfig list use instructions alone. Sources checked 2026-12-13.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Other media input                     | [Text and images][gemini-live]                                                                             | User text                                                                                                                                                                             | Gap: DR-1263 (Bilder und Video aus dem Chat direkt an Gemini Live im Open Voice Harness übergeben).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| Interruption                          | [Server detection over WebRTC][gemini-interactions]                                                        | Provider                                                                                                                                                                              | Google rejects manual detection over WebRTC. The page mutes on `output.interrupted` and unmutes at the next answer.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| Voice and provider detection settings | [Optional voice, sensitivity and timing][gemini-interactions]                                              | Explicit voice and detection options only                                                                                                                                             | With no settings the request omits both sections. Google documents the detection fields without saying whether they apply over WebRTC.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| Stop speech from a button             | [Interruption when user activity starts][gemini-interactions]                                              | Unsupported                                                                                                                                                                           | Gap: The button stops local playback. Gemini interrupts generation when it detects speech.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| How tools run                         | [Native][gemini-tools]                                                                                     | Native                                                                                                                                                                                | Calls run while the conversation continues. A repeat with the same arguments gets the stored answer and never runs again.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Cancel a pending tool                 | [No cancel event][gemini-interactions]                                                                     | None from Google                                                                                                                                                                      | OVH's own cancellation is unaffected. A result still arrives after an interruption.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| Reload MCP tools                      | [`interaction.update`][gemini-interactions]                                                                | Sends `interaction.update` with all declarations                                                                                                                                      | Updates have no acknowledgment. Another explicit reload can resend the unconfirmed catalog.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Provider-run tools                    | [Google Search][gemini-interactions]                                                                       | None                                                                                                                                                                                  | Gap: The integration has no path for provider-run tools.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| Own text-model answers                | [Text input][gemini-interactions]                                                                          | User content that names the answer as `assistantReply` with role `assistant`, after the attributed caller text. A short spoken response in the model’s own words is always requested. | An input carries user content only. No provider acceptance acknowledgement.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Restored history                      | [Silent input at creation][gemini-interactions]                                                            | One `user_input` per history item, with the original role inside the quoted record                                                                                                    | The history boundary instruction tells the model to answer no past turn.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| Thinking level                        | [`thinkingLevel` from `minimal` to `high`][gemini-live-1]                                                  | Provider default                                                                                                                                                                      | Gap: OVH sends no thinking setting.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| Context updates                       | [`input` with `silent` or `queue` mode][gemini-interactions]                                               | Unacknowledged                                                                                                                                                                        | Silent context goes during a pause. A spoken update is queued behind the current answer and first waits for the ready tone. A turn of the caller begins with Google's transcript. The page's own speech detection, which also hears noise, holds context back only while it hears speech and for one second after. Sending it gives OVH no confirmation that Gemini used it.                                                                                                                                                                                                                                                                                     |
| Context window                        | [Gemini Live context limits][gemini-interactions]                                                          | 131072 tokens                                                                                                                                                                         | Connection lifetime is a separate limit.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| Context display                       | [Input tokens in running totals][gemini-interactions]                                                      | Estimated share on Gemini Live 1                                                                                                                                                      | OVH divides the input tokens of the latest step by the documented input limit. Other model IDs show an unavailable value until their limits are documented.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Context message size                  | [One data channel message up to the negotiated maximum][gemini-interactions]                               | 131072 content tokens                                                                                                                                                                 | OVH declares the model window as the context budget.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Startup instructions                  | [`system_instruction`][gemini-interactions]                                                                | Gemini Live context budget                                                                                                                                                            | OVH sends the assembled instructions. A separate profile prompt is optional. The history boundary goes only with history or a summary of it. When there is no instruction text or boundary to send, OVH omits the field. Google publishes a [131072-token input limit][gemini-live-1] with no separate instruction field limit. OVH estimates Google tokens using o200k_base plus 5%. The startup budget uses the context bridge ratio (85% by default) minus tool declarations. Overflow uses paged references. Custom model IDs with unknown limits have no startup estimate.                                                                                  |
| Keep the same provider session        | [Reconnect to the same interaction][gemini-interactions]                                                   | Supported                                                                                                                                                                             | When Google drains a server (`interaction.requires_reconnection`), a new peer takes over the same interaction. A lost network starts a new interaction with restored history and cancels the old one, because Google holds the lost peer for about 43 seconds.                                                                                                                                                                                                                                                                                                                                                                                                   |
| Context compression                   | [Automatic on the server][gemini-interactions]                                                             | Automatic on the server                                                                                                                                                               | Google sets the trigger and target. Google documentation checked 2026-12-24.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| Usage                                 | [Running totals in status updates][gemini-interactions]                                                    | Delta tokens                                                                                                                                                                          | Each report is priced as the step since the last one, with the recorded Gemini Live tariff, thinking as text output and [cached input rates][gemini-pricing] on `gemini-live-1`. The tokens of an aborted answer can be missing. OVH keeps unavailable prices and unclassified usage visible. Checked 2026-12-24.                                                                                                                                                                                                                                                                                                                                                |

### Schemas of connected tools

Both providers get the same [reduced schema](runtime-contract.md#tools-offered-from-the-start).
OpenAI documents strict mode and says to send `strict: false` otherwise; which
keywords a non-strict function refuses is mostly reported, not documented. Google
documents the keywords of a
[structured output schema](https://ai.google.dev/gemini-api/docs/structured-output)
and not what `parametersJsonSchema` of a function declaration does with others.
The limit of 128 declarations is
[documented for Vertex](https://docs.cloud.google.com/gemini-enterprise-agent-platform/reference/models/function-calling)
and reported for OpenAI. Checked 2026-12-25 without a request to a model.

### Measured Gemini Live behaviour

Measured with the [tool choice probe](tool-choice-probe.md), not taken from provider
documentation. Model `gemini-live-1` over WebSocket, 2026-12-25. A few runs show what the model did,
not what it always does.

- **Tool added during a call:** called in the same turn, directly and with the
  right values, in 4 of 4 runs.
- **Unused required fields of a schema** (measured before DR-2012, when OVH's own tools
  required every field): filled with invented values. OVH refused such calls and the model
  corrected them. [With optional fields](tool-choice-probe.md#what-we-know), no own tool call
  was refused in 8 runs.

### Context of the Responses backend

With Responses delegation, the provider keeps the backend history for the whole
session. The [delegation guide][openai-tools] documents Live as a subset of
Responses without truncation, compaction, state chaining or item removal. What
enters the history therefore stays. Tool catalogs are the largest single part
OVH can bound without losing content:

- `mcp_discover` returns full descriptions for its five best matches only. Its
  name list holds one name and sentence per tool.
- [Connected tools are offered directly](runtime-contract.md#tools-offered-from-the-start)
  from the start of a conversation, up to 32 KiB. Every other tool stays callable
  through `mcp_call`.

This slows the growth but sets no ceiling. Results, model output and repeated
reads still add up. Only a new provider session empties the backend history.

A failed response, for example at the per minute limit or while the provider is
overloaded, arrives as a bare error without a final event for its response. OVH
ends the response the error names, otherwise the newest active one, so the call
does not stay working. Errors that name one of OVH's own appends or session
updates end none. The error `Responses websocket closed before all active streams
completed` ends every active response. OVH asks for nothing itself. The voice
model can delegate again.

### Long instruction sources

OVH checks the composed startup prompt before opening a provider connection.
The profile prompt, back-channel and agent-task handling stay inline.
When a call with a skill or agent catalog exceeds the inline budget, OVH
prefers references when the call can use the reader.
With Responses delegation, OVH includes the complete catalog metadata in
`delegation.responses.instructions` when it fits the startup context budget.
When the catalog exceeds the voice budget and fits in Responses, the voice prompt
tells the model to delegate catalog questions and tasks. A catalog that also
exceeds the startup context budget is available through the reader.
Deferred rule files remain available through the reader.
For other GPT-Live calls with room in the context budget, OVH sends trusted
continuation packets after `session.started` using
[`session.instructions.append`][openai-context]. Each packet stays within 500 tokens.
The context estimate counts the serialized setup
including the Responses instructions and tool declarations, plus the tokens in
the split continuation packets. OVH uses the same budget when restoring history.
The provider consumes these packets over time, so the startup prompt tells it to
wait for the final marker before handling requests. WebRTC media flows independently\nof relay readiness. This prompt instruction is the only control keeping the model\nfrom acting on audio before the continuation arrives. WebRTC sideband reattachment
keeps the existing continuation. Sessions that need continuation use a fresh
provider session with restored OVH history instead of forking a recording with
possibly unacknowledged instructions.

Gemini takes conversation history as silent user input when the session is
created, and OVH names the original role inside each quoted record. It cannot carry
trusted system instructions or extend the model's total input limit.
When Gemini's estimated input budget is exceeded, or GPT-Live lacks room for
the continuation, OVH replaces the largest sources with references to
`read_live_instructions`. This reads the resolved snapshot through the normal tool
gate in pages up to 16 KiB, subject to `profile.tools.output_bytes`. When the
reader is unavailable or the core prompt is too large, the call gives a local
error with source paths and sizes. `ovh doctor` reports the planned delivery
and identifies sources that cannot fit.

## Text inference

This matrix applies to the built-in agent's `model` and to the Live adapters' own
text connections for separate typed replies. Separate typed replies use only the
two Live rows.
Provider references were checked on 2026-12-12, the Google rows on 2026-12-26. Protocol probes are offline and
inspect actual HTTP requests from the SDK. Live probes inspect the request for
each model and transport, including omitted, explicit and disabled options.
Invalid combinations must fail before creating a provider connection.

| Endpoint                                       | Model selection                                                                                                                                                                               | Transport                                                               | Settings and limits                                                                                                                                                                                                                                                                                                                                                                                                                                           | Offline conformance                                                                                                                                                                                                            |
| ---------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| [OpenAI Responses][text-responses]             | Default for `openai`. Select any supported model ID. GPT-5.1 covers reasoning and function calls.                                                                                             | HTTP with server-sent events by default. Set `stream = false` for JSON. | Output tokens, reasoning effort, text verbosity, storage and sampling where the model supports it. The API has no stop sequences, seed, top-k or frequency/presence penalty fields.                                                                                                                                                                                                                                                                           | `model-responses.test.ts` checks the default request, incremental text, completion, partial arguments, abort and replay with `store = false`.                                                                                  |
| [GPT-Live Responses fallback][text-luna]       | Uses `responsesModel` and the Live credential. GPT-6 Luna accepts image input.                                                                                                                | Responses over HTTP with server-sent events for Live voice.             | `responsesEffort` selects reasoning effort. Separate inference uses the local tool catalog.                                                                                                                                                                                                                                                                                                                                                                   | `typed-messages.test.ts` checks the endpoint, model, credential, reasoning and image bytes.                                                                                                                                    |
| [Gemini text connection][text-gemini]          | Used with `gemini-live` and its Live credential. `gemini-helium` by default. A conversation can choose `gemini-4-neon` or `gemini-4-carbon` when the key lists them.                          | `generateContent` with server-sent events.                              | Text, images, PDF, audio and video files and the local tool catalog with each schema as written. Thinking is `minimal` to `xhigh` on Helium, `low` to `xhigh` on Neon and `low` to `high` on Carbon. It cannot be turned off, and an unset level stays with Google. Costs use the [list prices][gemini-pricing] with cached input. Google reports no cache writes, so their surcharge from 2027-01-12 is not included. Google's hosted tools are not offered. | `typed-gemini-text.test.ts` checks the endpoint, credential, image bytes, thought signatures, thinking level, model choice and cost. `tests/live/typed-text-probe.ts` is the paid check, for both providers with `--provider`. |
| [OpenAI Chat Completions][text-chat]           | Select `api = "chat-completions"`. GPT-4.1 covers sampling and tool calls.                                                                                                                    | HTTP with server-sent events or JSON.                                   | Sampling, penalties, seed, stop sequences and output tokens depend on the model. The endpoint has no top-k field. Use the model's documented reasoning effort and text verbosity where supported.                                                                                                                                                                                                                                                             | `model-provider.test.ts` checks the endpoint, generation fields, usage and tool exchange.                                                                                                                                      |
| [OpenRouter Chat Completions][text-openrouter] | Default with `openai-compatible`. Select a model with the required parameters and tool support, for example DeepSeek V4 Flash.                                                                | HTTP with server-sent events or JSON.                                   | OpenRouter routes parameters according to model and provider. Use `reasoning_enabled` or `reasoning_effort` for models that accept them.                                                                                                                                                                                                                                                                                                                      | `model-provider.test.ts` checks reasoning settings, function arguments and replay of indexed reasoning details.                                                                                                                |
| [Ollama OpenAI endpoints][text-ollama]         | Chat Completions is the default with `openai-compatible`. Opt into `api = "responses"` on a server that supports it. Choose an installed, tool-capable model, for example Gemma 4 or GPT-OSS. | HTTP with server-sent events or JSON.                                   | Chat uses `max_tokens` and supports model-defined thinking effort. Use `store = false` on Ollama's stateless Responses endpoint. Ollama documents that stateful Responses and built-in web search are unavailable there.                                                                                                                                                                                                                                      | `model-provider.test.ts` and `model-responses.test.ts` check both endpoints without credentials or network calls to Ollama.                                                                                                    |
| [Anthropic Messages][text-anthropic]           | Select `anthropic` and a Messages model.                                                                                                                                                      | HTTP with server-sent events or JSON.                                   | Anthropic accepts its own sampling, stop and thinking settings. OpenAI API selection and storage options apply to OpenAI endpoints.                                                                                                                                                                                                                                                                                                                           | `model-provider.test.ts` checks tool exchange, signed thinking replay and HTTP abort.                                                                                                                                          |

Opening Models settings or a model picker loads identifiers using its configured
connection. Native OpenAI Responses choices intersect that list with exact
documented text, image and function support, then keep the highest numeric major.
The independently checked effort matrix above supplies effort controls.
The browser retains current and inherited IDs outside recommendations.
Catalog availability supplies no new capability or price claim.
`provider-model-catalog.test.ts` checks generations, credentials, extension slots,
empty results, retries and save plus reopen. `model-roles.test.ts` inspects text
and summary requests using isolated GPT-Live and Gemini Live peers.

### Attached files

What a text endpoint receives of an attached file. This table is the rule in
`packages/live/src/model-files.ts`; `typed-unreadable-files.test.ts` checks the request
that the SDK sends. Text files (`text/*`) and JSON go to every endpoint as quoted text,
read as UTF-8, marked UTF-16 or else Windows-1252, and HTML as its extracted text. A model
with `image_input = false` gets no image bytes. Every other file outside the row
goes out as its name and type with an ID for `agent_submit`, and the model says that it
cannot read it. Agents get every file unchanged.

| Endpoint                             | Bytes sent as they are                                                                                                                            | Source, checked 2027-01-02                                                                                                                                              |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| OpenAI Responses (GPT-Live fallback) | PNG, JPEG, GIF, WebP, PDF, Word (`.doc`, `.docx`), Excel (`.xls`, `.xlsx`), PowerPoint (`.ppt`, `.pptx`), `.odt`, RTF, Pages, Keynote             | [Images][files-openai-images] and [file inputs][files-openai]. HEIC, ZIP and macro workbooks are not listed.                                                            |
| Compatible Responses server          | PNG, JPEG, GIF, WebP, PDF                                                                                                                         | Office files are an OpenAI feature.                                                                                                                                     |
| OpenAI Chat Completions              | PNG, JPEG, GIF, WebP, PDF, WAV, MP3                                                                                                               | [Chat reference][text-chat].                                                                                                                                            |
| Compatible Chat Completions          | PNG, JPEG, GIF, WebP, PDF, WAV, MP3, and MP4, MPEG, WebM and QuickTime video                                                                      | [OpenRouter video][files-openrouter-video]. Support depends on the model.                                                                                               |
| Anthropic Messages                   | PNG, JPEG, GIF, WebP, PDF                                                                                                                         | [Vision][files-anthropic].                                                                                                                                              |
| Gemini                               | PNG, JPEG, WebP, HEIC, HEIF, GIF, PDF, WAV, MP3, AIFF, AAC, OGG and FLAC audio, and MP4, MPEG, QuickTime, AVI, FLV, MPG, WebM, WMV and 3GPP video | [Images][files-gemini-images], [audio][files-gemini-audio], [video][files-gemini-video]. GIF is on the [API reference][files-gemini-blob] list, not in the image guide. |

QuickTime goes out as `video/mov`, the name that Google and OpenRouter list. No
endpoint gets an image type outside its row, so a HEIC photo is read by Gemini only.

Titles and summaries follow `profile.live.adapter`, use the voice API key and
never fall back to the other provider. Both are on by default.

| Voice adapter | Model           | Titles                                                   | Summaries                                                       |
| ------------- | --------------- | -------------------------------------------------------- | --------------------------------------------------------------- |
| `gpt-live`    | `gpt-6-luna`    | Responses, `reasoning.effort = none`, 128 output tokens  | Responses, strict JSON schema, `store: false`                   |
| `gemini-live` | `gemini-helium` | generateContent, `minimal`, 1,024 tokens, no cache write | generateContent, JSON schema, `low`, 8,192 tokens with a budget |

The SDK maps portable parameters to each API. For OpenAI, [reasoning model
limitations][text-reasoning] govern sampling and effort. Omit generation fields
to use provider defaults. Remove `max_output_tokens` to leave the model's output
limit to the provider, subject to any explicit agent budget. On OpenAI Responses,
omitting `store` uses OpenAI's storage default. Set `store = false` to send tool
history inline and request encrypted reasoning from reasoning-capable models.
Function schemas use non-strict mode so the provider preserves optional
arguments. OVH validates complete arguments against the canonical schema before
authorizing a local effect.

Text inference exposes the canonical local tool catalog. Hosted provider tools
run on the separate Live delegation path. This preserves the local effect
gate's approvals and journal for text inference. Independent reads retain the
existing parallel execution policy. The typed thread and built-in agent panel
receive display text while inference runs.

Gemini Live sends plain typed messages over the call's data channel as an
`input` event. Images, attachments and text outside a call use the Gemini text
connection. The fake Gemini peer in
`gemini-live.test.ts` checks typed delivery, tool responses and routing to text
inference.

Attachment requests send no pending context to either Live adapter, including
when a provider becomes ready again while the text model is working. This
avoids an extra spoken turn before the completed answer. GPT-Live's
[thinking append][openai-wire] accepts silent context but can influence speech;
it is not a guarantee of silence. The text model still receives the caption,
image bytes and conversation history. The completed answer uses the existing
spoken back-channel. Its payload also carries the caller’s text and attachment
names and media types as a separate external quote, without image bytes.
The profile instructs Live to retain that context and speak only the answer. `typed-route.test.ts` blocks the text answer and checks
both delegation modes with no caption, a short caption and a longer caption.
The fake peer echoes any pending-image append, so the test also detects the
extra output rather than relying on a cooperative model.

A browser reconnect reads the latest typed message or task state from OVH.
The connection to the text provider stays open while a browser reconnects.
The HTTP transports here supply no stream-resumption cursor. A lost provider
stream fails the current step. Cancelling one message aborts its request and
releases the queue. An already dispatched effect remains subject to its own
journal outcome.

[text-responses]: https://developers.openai.com/api/reference/resources/responses/methods/create
[text-luna]: https://developers.openai.com/api/docs/models/gpt-6-luna
[text-gemini]: https://aistudio.google.com/docs/models/gemini-helium
[text-chat]: https://developers.openai.com/api/reference/resources/chat/subresources/completions/methods/create
[text-openrouter]: https://openrouter.ai/docs/api/reference/parameters
[text-ollama]: https://docs.ollama.com/api/openai-compatibility
[text-anthropic]: https://platform.claude.com/docs/en/api/messages/create
[text-reasoning]: https://developers.openai.com/api/docs/guides/reasoning
[files-openai]: https://developers.openai.com/api/docs/guides/file-inputs
[files-openai-images]: https://developers.openai.com/api/docs/guides/images-vision
[files-openrouter-video]: https://openrouter.ai/docs/guides/overview/multimodal/videos
[files-anthropic]: https://platform.claude.com/docs/en/build-with-claude/vision
[files-gemini-images]: https://aistudio.google.com/docs/image-understanding
[files-gemini-audio]: https://aistudio.google.com/docs/audio
[files-gemini-blob]: https://aistudio.google.com/api-reference/generate-content
[files-gemini-video]: https://aistudio.google.com/docs/video-understanding

Call duration and cost limits are OVH settings. Leave either setting blank or
set it to zero to disable it. WebRTC also has an optional standby policy.
Use the active policy to leave standby off.

OpenAI references for GPT-Live speech wake, active turn detection and interruption
were checked on 2026-12-13.
The [delegation guide][openai-tools] and [GPT-6 Luna model page][openai-luna]
were checked on 2026-12-13 for the backend model and its reasoning settings.

Set `typedInput = "text-model"` under `profile.live.adapters.gpt-live` to
choose the text model during a call. With `typedInput = "live"`,
text without attachments goes to GPT-Live. The [Live reference][openai-wire]
exposes user-role items at session startup. During an active call,
`session.thinking.append` carries the caller's text, and a separate
`session.instructions.append` asks the model to answer. Recent assistant audio
or captions add a request to stop the previous reply. The provider may finish
a short fragment of speech first. The transcript carries the reply. The next
typed message waits for both acknowledgments. A missing receipt becomes
unconfirmed after 30 seconds or when the provider closes.

The [Live reference][openai-wire] applies the 16,384-token instruction limit
to the startup field. Each runtime append has its own 500-token limit. OVH
counts both the typed context and the reply instruction against the running
conversation context window.

### Updates for slow local tools

On GPT-Live 1, 1.1 and 1.2, the [primary WebSocket][openai-wire] and the WebRTC
[sideband][openai-sideband] accept `session.commentary.append` for spoken
progress. The pending function output releases the Responses continuation. The
existing back-channel sends the result as speakable context, with the original
result available in the conversation. Each append stays within the 500-token
provider limit.

The [Create session reference][openai-create] allows 0 to 800 ms for the
automatic acknowledgement delay. OVH forwards the setting when the profile
supplies it and otherwise uses the provider default. The setting controls
when OpenAI requests an acknowledgement. The model may speak earlier, and a
commentary or thinking append cancels pending acknowledgements. Sources
checked on 2026-12-13.

On Gemini, the caller can keep speaking while a tool runs. OVH sends progress
text as queued input when the conversation is idle, and sends a pending
function result at the configured deadline. The original outcome uses the
back-channel.

A typed user turn without attachments goes to Gemini as text input during a
call. Outside a call, the configured text model answers typed messages. It also
handles image attachments during a Gemini call, because OVH does not send image
bytes to Gemini Live. Silent context stays on its own path. Delayed MCP Task
replies use the back-channel at an idle boundary, with the server name and the
reply text quoted as external content. Sending that update counts as acceptance by the model,
without evidence of playback. On a continued provider session,
a notice already sent can remain in context. For both Live adapters, a fresh
`conversation_updates` read returns the current notices for the conversation.
See [notice validity](backchannel.md#notice-validity-in-model-context).

Put `store`, `safety_identifier`, `acknowledgement_delay_ms` and
`functionStrict` in the `options` table. The `options.responses` table accepts
`parallel_tool_calls`, `max_output_tokens`, `reasoning`, `service_tier`,
`text`, `tool_choice` and `hostedTools`. Omit other fields to use the provider's
defaults. Set `store = true` to fork a finalized recording on a later call in
the same conversation. OpenAI must permit storage for the project. OpenAI
keeps recordings for 30 days and disables storage under Zero Data Retention.
OVH sends the current task state and any local history missing from the
recording. Omit `store` or set it to `false` to start from local history.
OVH also uses local history if finalization is unconfirmed, the recording is
unavailable, a notice has become invalid since the recording was started,
or the requested settings cannot be inherited or overridden.
The fork inherits the voice model, voice, and startup instructions. The
WebRTC fork endpoint offers no override for standby or speech wake settings.
OVH uses the provider's last reported context usage, when available, to
budget the appended history. If the inherited context and the missing
history exceed the configured window, OVH starts from local history.
When finalization is still in progress, the browser shows “Restoring
conversation” while it waits for the recorded context. Audio starts after
the append is sent. OpenAI
acknowledges it when the session timeline reaches the end of the added
context, so holding audio until acknowledgement could keep it pending.
[OpenAI context acknowledgement timing][openai-context-ack], checked on
2026-12-12.

The [search profile][search] can enable local search. To also offer OpenAI's
hosted search in Responses, add
`{ type = "web_search" }` to `options.responses.hostedTools`. The Live
create-session reference only declares the tool type for hosted web search.
Use a local search backend for options outside that schema.

The GPT-Live references describe [audio appends][openai-wire] and a
three-second sideband replay window with stable event IDs where available
([sideband][openai-sideband], checked 2026-12-12). The sideband window affects
what can be recovered from OpenAI. OVH keeps retrying the attachment to the same
media session. The [WebRTC guide][openai-webrtc] documents waiting for ICE
gathering and session startup. Its example uses an application timeout.

[openai-wire]: https://developers.openai.com/api/reference/resources/live/primary-websocket#client-events
[openai-strict]: https://developers.openai.com/api/docs/guides/function-calling#strict-mode
[openai-create]: https://developers.openai.com/api/reference/resources/live/methods/create
[openai-audio]: https://developers.openai.com/api/docs/guides/voice-websockets#choose-the-audio-format
[openai-live]: https://developers.openai.com/api/docs/guides/live
[openai-context]: https://developers.openai.com/api/docs/guides/live-conversations
[openai-context-usage]: https://developers.openai.com/api/reference/resources/live/primary-websocket#session-usage-updated
[openai-context-ack]: https://developers.openai.com/api/docs/guides/live-conversations#understand-when-context-reaches-the-model
[openai-tools]: https://developers.openai.com/api/docs/guides/live-delegation
[openai-update]: https://developers.openai.com/api/reference/resources/live#session-update-config
[openai-luna]: https://developers.openai.com/api/docs/models/gpt-6-luna
[openai-sideband]: https://developers.openai.com/api/reference/resources/live/sideband-websocket
[openai-fork]: https://developers.openai.com/api/docs/guides/live-conversations#store-and-fork-a-session
[openai-fork-ws]: https://developers.openai.com/api/reference/resources/live/fork-websocket
[openai-fork-rtc]: https://developers.openai.com/api/reference/resources/live/subresources/sessions/methods/fork
[gemini-live]: https://aistudio.google.com/docs/live-api
[gemini-interactions]: https://aistudio.google.com/docs/live-api/live-interactions
[gemini-models]: https://aistudio.google.com/docs/live-api/live-interactions#supported-models
[gemini-tools]: https://aistudio.google.com/docs/live-api/tools
[search]: web-search.md
[openai-webrtc]: https://developers.openai.com/api/docs/guides/voice-webrtc?api=live
[gemini-live-1]: https://aistudio.google.com/docs/models/gemini-live-1
[gemini-pricing]: https://aistudio.google.com/docs/pricing#gemini-live-1
[openai-languages]: https://developers.openai.com/blog/prompting-multilingual-voice-agents
[gemini-languages]: https://aistudio.google.com/docs/live-api/capabilities#supported-languages
[gemini-voices]: https://ai.google.dev/api/voices
[gemini-speech]: https://aistudio.google.com/api-reference/generate-content#SpeechConfig

### Text-model answers during a call

Completed text-model answers during a call, including image requests, always
request a short spoken response in the voice model's own words. The profile text
instructs the model to briefly respond, without reading the answer verbatim,
announcing a message, naming a sender, or repeating the caller input. The full
answer remains visible once as a text bubble. There is no setting for this behavior.
Direct typed requests routed to Live still use the existing spoken reply behavior.

Own answers are stored as assistant transcript entries with the original typed
message ID. They create no notice, sender announcement, or message delivery attempt.
Genuine back-channel notices keep their source attribution and delivery protocol.
GPT-Live receives bounded `assistantReply` context with the original caller text
and attachment metadata. It receives no image bytes or `notify` envelope.
Its append API does not guarantee silence, exact wording, or output correlation.
Spoken reactions are recorded immediately as separate voice transcript entries,
including a reaction that repeats text or starts with the same words. The full
text-model answer remains one typed entry. No transcript deduplication is inferred.
A live-provider acceptance run is still needed to assess those model behaviors.

Gemini Live receives the caller's attributed text followed by the answer as
`assistantReply` user content in an `input` event. An explicit profile
instruction requests a short response in its own words, and the input is queued
with `mode: "queue"` at an observed idle boundary. A new session restores
history separately, when it is created. The documented Gemini Live endpoint and
model capability limits still apply.

[openai-model-12]: https://developers.openai.com/api/docs/models/gpt-live-1.2
[openai-pricing]: https://developers.openai.com/api/docs/pricing#live-session-duration
[openai-deprecations]: https://developers.openai.com/api/docs/deprecations#2026-12-01-gpt-live-1
