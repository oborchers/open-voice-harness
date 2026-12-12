# Live adapter capability matrix

**Provider can** shows what each service offers. **OVH uses** shows what Open
Voice Harness sends or accepts for the listed model and connection. **Gap**
marks a feature the integration still lacks. A blank reason means both columns
match. Offline tests compare the tables with the adapter settings and the
requests sent by each test adapter. The separate text and summary endpoints
are described in [the runtime contract](runtime-contract.md).

## fake

| Capability | Provider can | OVH uses | Reason for any difference |
| --- | --- | --- | --- |
| Endpoint | In-process | In-process | |
| Models | None | None | |
| Transports | In-process | WebSocket | Matches the application relay without opening a socket. |
| Audio input | Mono PCM16LE at 24000 Hz | Mono PCM16LE at 24000 Hz | |
| Audio output | No generated media | Mono PCM16LE at 24000 Hz | Fixtures use this format for local audio. |
| Audio format conversion | None | None | |
| Interruption | None | None | |
| Stop speech from a button | No model speech | Unsupported | There is no model audio to stop. |
| How tools run | None | None | |
| Provider-run tools | None | None | |
| Context updates | Keep envelopes in memory | Unacknowledged | No remote peer to acknowledge delivery. |
| Context window | None | None | |
| Context message size | No wire packet | No practical cap | The test adapter stores context in memory. |
| Keep the same provider session | No remote session | Unsupported | There is no provider session. |
| Usage | None | None | |

## gpt-live

| Capability | Provider can | OVH uses | Reason for any difference |
| --- | --- | --- | --- |
| Endpoint | [Live Sessions API][openai-live] | `/v1/live/sessions` | WebSocket sends the start event. WebRTC posts the offer and opens a separate WebSocket for control messages. |
| Models | [GPT-Live model family][openai-live] | gpt-live-1.1 | Shipped choice. Profile and catalog can select other models. |
| Transports | [WebRTC, WebSocket and SIP][openai-live] | WebRTC, WebSocket | Gap: The integration has no telephone connection. |
| Audio input | [PCM on WebSocket and a media track on WebRTC][openai-live] | Mono PCM16LE at 24000 Hz | OVH sends PCM appends in order and splits larger input chunks. WebRTC negotiates browser audio directly. |
| Audio output | [Socket audio events or a WebRTC media track][openai-live] | Mono PCM16LE at 24000 Hz | OVH splits larger output events into relay packets and queues them for playback. WebRTC negotiates browser audio directly. |
| Audio format conversion | None | None | |
| Interruption | [Full-duplex speech][openai-live] | Local | OVH detects speech locally so the browser can stop playback. Provider output alone cannot establish what the caller heard. |
| Stop speech from a button | [Steering instructions][openai-tools] | Unsupported | The [GPT-Live commands][openai-wire] have no speech cancellation command. The button stops local playback. |
| How tools run | [Responses, Client][openai-tools] | Responses, Client | |
| Provider-run tools | [Responses tools including web search][openai-tools] | web_search | [Search configuration can turn it off][search]. Client delegation runs its own tools. |
| Context updates | [Acknowledged][openai-context] | Acknowledged | |
| Context window | [128000 tokens by default][openai-context] | 128000 tokens | Profile can set an explicit context limit. |
| Context message size | [500 content tokens][openai-context] | 500 content tokens | Larger updates are split without shortening the content. |
| Keep the same provider session | [Attach controls to an active session][openai-sideband] or [start a new session from a stored recording][openai-context] | Unsupported | Gap: DR-1258 (GPT-Live im Open Voice Harness voll nutzen: parallele Werkzeuge, Client-Delegation, getippter Text und Anbieteroptionen). WebRTC reconnects to an existing sideband. A replacement conversation session receives restored context. |
| Usage | [Cumulative voice duration][openai-context] | Cumulative seconds | Delegated Responses usage is separate from Live session time. |

## gemini-live

| Capability | Provider can | OVH uses | Reason for any difference |
| --- | --- | --- | --- |
| Endpoint | [`/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent`][gemini-wire] | `/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent` | |
| Models | [Gemini Live][gemini-live] | gemini-4-live | Shipped choice. Profile and catalog can select other models. |
| Transports | [Native WebSocket][gemini-wire] | WebSocket | WebRTC integrations use a separate bridge or partner. |
| Audio input | [Mono PCM16LE at 16000 Hz][gemini-live] | Mono PCM16LE at 16000 Hz | |
| Audio output | [Mono PCM16LE at 24000 Hz][gemini-live] | Mono PCM16LE at 24000 Hz | |
| Audio format conversion | Native rates above | Input resampling | The browser relay produces 24000 Hz input. |
| Other media input | [Text and images][gemini-live] | User text | Gap: DR-1263 (Bilder und Video aus dem Chat direkt an Gemini Live im Open Voice Harness übergeben). |
| Interruption | [Automatic detection or explicit client activity][gemini-wire] | Provider, Local | Select local detection to disable provider detection and send client activity. |
| Stop speech from a button | [Interruption when user activity starts][gemini-wire] | Unsupported | Gap: The button stops local playback. Gemini interrupts generation when it detects speech or receives a speech activity event. |
| How tools run | [Native][gemini-tools] | Native | Function calls run while the conversation continues. Results are delivered when Gemini is idle. |
| Cancel a pending tool | [Cancel by tool call ID][gemini-cancel] | Cancel by tool call ID | Other pending calls can still finish. |
| Provider-run tools | [Google Search][gemini-tools] | None | Gap: The integration has no path for provider-run tools. |
| Context updates | [Client content updates][gemini-wire] | Unacknowledged | Silent updates wait for an idle turn. Sending the update gives OVH no confirmation that Gemini used it. |
| Context window | [Gemini Live context and session limits][gemini-resume] | 131072 tokens | OVH uses this value to estimate when context is full. Connection lifetime is a separate limit. |
| Context message size | [Client content messages][gemini-wire] | 131072 content tokens | OVH declares the model window as the context budget. |
| Keep the same provider session | [Provider resumption handle][gemini-resume] | Unsupported | Gap: DR-1254 (Wiederaufnahme, Kompression und Freigabe von Gemini Live als stabilen Anbieter im Open Voice Harness). |
| Usage | [Per-message token metadata][gemini-wire] | Delta tokens | OVH derives its cost estimate from the reported token counts. |

Call duration and cost limits are OVH settings. Leave either setting blank or
set it to zero to disable it. WebRTC also has an optional standby policy.
Use the active policy to leave standby off.

The GPT-Live references describe [audio appends][openai-wire] and a
three-second sideband replay window with stable event IDs where available
([sideband][openai-sideband], checked 2026-12-12). The sideband window affects
what can be recovered from OpenAI. OVH keeps retrying the attachment to the same
media session. The [WebRTC guide][openai-webrtc] documents waiting for ICE
gathering and session startup. Its example uses an application timeout.
GPT-Live transcript fragments have no completion event in the
[primary WebSocket reference][openai-wire]. OVH waits for transcript fragments
and uses a short quiet interval to form the candidate request for client
delegation.

[openai-wire]: https://developers.openai.com/api/reference/resources/live/primary-websocket#client-events
[openai-live]: https://developers.openai.com/api/docs/guides/live
[openai-context]: https://developers.openai.com/api/docs/guides/live-conversations
[openai-tools]: https://developers.openai.com/api/docs/guides/live-delegation
[openai-sideband]: https://developers.openai.com/api/reference/resources/live/sideband-websocket
[gemini-live]: https://aistudio.google.com/docs/live-api
[gemini-wire]: https://aistudio.google.com/api-reference/live
[gemini-tools]: https://aistudio.google.com/docs/live-api/tools
[gemini-resume]: https://aistudio.google.com/docs/live-api/session-management
[search]: web-search.md

[gemini-cancel]: https://aistudio.google.com/api-reference/live#BidiGenerateContentToolCallCancellation

[openai-webrtc]: https://developers.openai.com/api/docs/guides/voice-webrtc?api=live
