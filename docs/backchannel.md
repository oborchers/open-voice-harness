# Durable back channel

`notify` and `ask` store agent messages before returning a handle. REST and MCP
use the same `Messages` service, token principal, idempotency scope and durable
state. A spoken answer grants no permission and triggers no requested action.

## MCP and Tasks

Send MCP requests to `POST /mcp` on the same origin as REST. Authentication and
Host/Origin checks are identical. `GET /mcp` is not a notification channel.
The server supports revision `2026-07-28`, with stateless discovery through
`server/discover`. This path has no protocol session or initialization handshake.
Classic Streamable HTTP clients may instead use `initialize` and
`notifications/initialized` with revisions `2025-03-26`, `2025-06-18` or
`2025-11-25`. An unsupported initialization version selects `2025-11-25` for
client acceptance. Subsequent requests with an unsupported version are rejected.
No MCP session ID is issued. An absent version header defaults to `2025-03-26`.
Classic calls support `ping`, `tools/list` and `tools/call`; they return ordinary
message handles and do not enable July Tasks. Authentication, Host/Origin checks,
message ownership, input validation and idempotency apply to both paths.
See [client setup and proof](mcp-clients.md).

The following framing requirements apply to the July path only.

Each request includes these routing headers and matching metadata:

```json
{
  "jsonrpc": "2.0",
  "id": 1,
  "method": "tools/call",
  "params": {
    "name": "ask",
    "arguments": {
      "question": "Which branch?",
      "idempotency_key": "branch-question"
    },
    "_meta": {
      "io.modelcontextprotocol/protocolVersion": "2026-07-28",
      "io.modelcontextprotocol/clientCapabilities": {
        "extensions": { "io.modelcontextprotocol/tasks": {} }
      }
    }
  }
}
```

Use `Content-Type: application/json`, `Accept: application/json, text/event-stream`,
`MCP-Protocol-Version: 2026-07-28`, `Mcp-Method: tools/call` and `Mcp-Name: ask`.
For task methods, `Mcp-Name` matches `params.taskId`. Mismatched headers return 400.
An optional `Idempotency-Key` header must agree with the tool argument if both
are supplied. Changed content under the same principal and key returns 409,
including retries across REST and MCP. Optional `sender` is a display name;
the token principal supplies its default and always owns the message.

`tools/list` exposes `notify`, `ask`, `messages/get` and `messages/cancel`.
A request advertising `io.modelcontextprotocol/tasks` may receive
`resultType: "task"`, with `taskId` equal to the durable `msg_` identifier.
The server checks capabilities on every request. It never uses an earlier
request's capability declaration for a later request. Without Tasks, tools
return `resultType: "complete"` and the ordinary `MessageView` in both text
and `structuredContent`. Plain clients poll `messages/get` with `message_id`
and withdraw using `messages/cancel`. Plain `ask` also supports bounded waiting.

| Method or state                            | Behavior                                                                  |
| ------------------------------------------ | ------------------------------------------------------------------------- |
| `tasks/get`                                | Returns `resultType: "complete"` with the full task state                 |
| `answered`                                 | `completed`, with the answer in `result.structuredContent.details.answer` |
| Notification `heard` or `context_accepted` | `completed`, with the final message view                                  |
| `expired`                                  | `failed`, with a JSON-RPC expiration error                                |
| `withdrawn` or `superseded`                | `cancelled`                                                               |
| Other message states                       | `working`, including voice-owned questions                                |
| `tasks/cancel`                             | Empty complete acknowledgement, cooperatively withdraws pending work      |
| `tasks/update`                             | Empty complete acknowledgement; ignores unknown input response keys       |

Voice questions stay `working`: `input_required` means a request for input from
the MCP client, which this server does not issue. Cancelling a completed message
leaves its result intact. Withdrawal cannot retract speech already played.
Task records have `ttlMs: null`, because messages remain retained. They suggest
`pollIntervalMs: 1000`. The durable message timestamp supplies `lastUpdatedAt`.

Polling is the default. Clients may opt in to an SSE stream by sending
`subscriptions/listen` with `notifications: { "taskIds": ["msg_..."] }` and the
Tasks capability. The first notification is
`notifications/subscriptions/acknowledged`; later changes use only
`notifications/tasks`, with full state and terminal result. Every notification
carries `io.modelcontextprotocol/subscriptionId` in `_meta`. No progress or log
messages enter this stream. Disconnecting releases the subscription, leaving
the task intact. Reconnect by polling and opening a fresh subscription.

The transport uses `@modelcontextprotocol/sdk` 1.32.2. A small adapter validates
July routing and removes the version header only on the internal SDK request,
because this SDK line validates older core revisions. Tasks methods and July
framing are implemented in the server package against the pinned
[Tasks specification](https://github.com/modelcontextprotocol/ext-tasks/blob/09781e83a0ff0367b7df591ceb21ad9562d0e229/specification/2026-07-28/tasks.md).
`tests/fixtures/mcp-tasks.json` records that pin and representative wire forms.
Loopback tests cover the lifecycle, restart, retry, fallback and subscriptions.
These checks establish self-consistency against our reading of the specification.
Interoperability with deployed Claude Code, Codex or a separate Tasks requester
has not been certified. No paid service is required by these tests.

## REST and polling

Send JSON to these routes on the running harness:

| Route                      | Request                                                                                   | Result                                                   |
| -------------------------- | ----------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| `POST /v1/messages/notify` | `text`, `priority`, `sender`, optional `key`, `idempotency_key`                           | `MessageView`                                            |
| `POST /v1/messages/ask`    | `question`, `sender`, `idempotency_key`, optional `options`, `wait_seconds`, `expires_in` | `MessageView`                                            |
| `POST /v1/messages/get`    | `message_id`                                                                              | The current `MessageView`, including attempts and answer |

A view contains `message` (durable ID and state), `details` (sender, content,
priority, expiry and answer), and `attempts`. The same ID survives caller
disconnection and runtime restart. Polling is available without MCP Tasks.
An optional `Idempotency-Key` header supplies the same key as the body. If both
are present, they must agree. Changing the content under an existing key
returns HTTP 409. Changing only `wait_seconds` does not create another question.

Conversation selection does not change message identity. `get`, task polling and
cancellation route by the stored owner, then check the authenticated principal.
An `ask` or `notify` retry keeps its original conversation across selection and
restart. New calls from an agent principal with unfinished tasks or open questions in
one conversation go there. Completed tasks alone do not bind later messages.
With several owning conversations, include optional `task_id` or `conversation_id`;
an ambiguous request returns 409. A task ID must belong to that principal.
A new unbound principal uses the currently selected conversation. Pending quotes
for an inactive conversation are journaled there and spoken only when it resumes.

`sender` is a display name. In token mode, the token's registered principal owns
idempotency, replacement, rate limits and polling access. Changing the display
name cannot bypass those limits. Loopback can run without authentication.
Non-loopback hosting requires the existing token configuration. Configure
`auth.mode = "token"` and use `ovh token create <name>` to register an
agent token. Supply the returned token to the consuming client through its
secret store and send it as a Bearer token. Never put it in a repository.

| Limit                                  | Behavior                                                                                   |
| -------------------------------------- | ------------------------------------------------------------------------------------------ |
| Text or question                       | 1 to 32000 characters                                                                      |
| Sender, replace key or idempotency key | 1 to 200 characters                                                                        |
| Options                                | At most 20, each with an exact ID and label, optional open-string kind                     |
| Outstanding queue                      | At most 100 messages per authenticated sender                                              |
| `now`                                  | First three requests per sender in 60 seconds retain `now`; subsequent ones become `pause` |
| `wait_seconds`                         | Default 0, maximum 25 seconds; timeout returns the handle, leaving the question open       |
| `expires_in`                           | No expiry by default; optional maximum 2592000 seconds, must be positive                   |

A downgraded notification reports both `requestedPriority: "now"` and
`priority: "pause"`. The rate window is derived from durable records and
survives a restart. A replace `key` supersedes an undelivered message of the
same authenticated sender, except an in-flight message. It always creates a
new message ID. Already delivered messages remain delivered.

## Voice and evidence

All messages enter the existing `AttentionSignal`. `VoiceIdle.injectAttention`
is the one injection boundary. It obtains at most one durable attempt through
`take(priority)`, splits external envelopes within the provider's 500-byte
append bound, and records the matching append acknowledgements. Player receipts
reach `settle(attemptId, receipt)` through the existing relay.

`pause` waits until the user is silent and output playback is drained.
`now` clears local playback and advances its epoch before injecting. Clearing
local playback cannot cancel speech already being generated by a provider
without that capability. `silent` injects context without speaking or waking a
closed provider. Startup and reconnect restore pending state through the same
attention path.

| Observation                                                                                                                                                | Durable outcome                                                     |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| Accepted silent injection                                                                                                                                  | `context_accepted`                                                  |
| Accepted injection, observed complete content attribution, confirmed end, exact sample position and uninterrupted current-client rendering of every sample | `heard`                                                             |
| Manual clear or speech clear confirmed by a subsequent user transcript                                                                                     | Attempt `interrupted`, message `uncertain`, no automatic redelivery |
| Other epoch or generation change, or disconnect beyond the buffer grace                                                                                    | Attempt `interrupted`, requeued within the three-attempt cap        |
| Incomplete evidence, underrun, unknown device state or 15 seconds without completion                                                                       | `uncertain`, at most one more attempt at a pause                    |
| Second uncertain attempt                                                                                                                                   | Remains visible as `uncertain`, with no retry loop                  |

GPT-Live does not supply reliable content-to-audio attribution or a content-end
signal. Its production delivery therefore remains `uncertain`. Transcript text,
an empty buffer and append acknowledgement alone cannot establish `heard`.
The fake tests exercise complete evidence independently of that provider limit.

The attempt deadline is fixed at 15 seconds from injection. A spoken message
that takes longer cannot reach `heard` on that attempt, even with an otherwise
fully observable provider. It remains `uncertain` and may receive the single
retry at a later pause. Long messages should be summarized by the speech profile.
This deadline is a known limit, not a measurement of whether the user heard it.

A confirmed speech or manual stop also suppresses automatic delivery after that deadline.
An unconfirmed speech clear stays `uncertain` and permits the single retry.
All delivery causes together permit at most three attempts per message.
The interruption reason persists on the attempt. Later state refreshes and
provider restoration omit that message from the voice attention context.
The transcript and message lookup retain it with honest hearing uncertainty.
Task results remain available through `agent_result`. New messages still deliver.
See [the interruption replay](interruption-replay.md) for the recorded regression.

Questions use `PendingInputs`, just like backend questions. They carry source,
idempotency correlation, options and expiry. The existing `request_answer` tool
accepts an exact option or free text. `ask_answer(msg_id, answer)` is a small
voice-facing alias for the same answer function. Answers persist on the
message, wake waiting callers and appear in polling results. Decline is explicit.
Expiry records `timeout`; cancellation records `withdrawn`. Answering a question
grants no permission and executes no requested action. The existing tool
dispatcher handles only actual model tool calls, never incoming message text.

Messages, requests, attempts and events remain in the existing SQLite store.
Message and attempt changes commit together. On restart, interrupted attempts
remain honest, open questions regain their timeout and callback, and a committed
request answer is reconciled into its message if the previous process stopped
between those writes. Existing state-change events intentionally contain the
record content. Tokens are never recorded there.

## Sprachrezept für den Eigentümertest

Der Test nutzt ein konfiguriertes Sprachprofil und dessen normale Sitzung.
Die automatischen Tests benötigen keinen bezahlten Dienst.

1. Starte `ovh` mit dem deutschen Beispielprofil und verbinde den Sprach-Client.
   Bitte um eine längere Erklärung. Sende während der Antwort über REST eine
   `notify` mit `priority: "pause"`, `sender: "Testagent"` und einem kurzen Text.
   Die Meldung soll erst nach der Antwort als Zitat mit Absender kommen.
2. Sende während einer weiteren Antwort eine `notify` mit `priority: "now"`.
   Der Client soll seine aktuelle Wiedergabe stoppen. Prüfe den neuen Versuch
   und die erhöhte Wiedergabeepoche im REST-Ergebnis.
3. Sende eine `notify` mit `priority: "silent"`. Es soll keine Ansage folgen.
   Nach der Annahme durch den Anbieter zeigt der Datensatz `context_accepted`.
4. Sende eine `ask` mit einer kurzen Frage, zwei Optionen und festem
   `idempotency_key`. Antworte per Sprache. Ein wartender Aufruf und späteres
   `POST /v1/messages/get` sollen dieselbe Antwort mit derselben Nachrichten-ID liefern.
5. Wiederhole die gleiche Frage mit dem gleichen Schlüssel. Es darf keine
   zweite Frage entstehen. Ändere danach den Fragetext unter demselben Schlüssel.
   Der Server soll HTTP 409 zurückgeben.
6. Sende zwei wartende Meldungen mit demselben `key`. Nur die neuere soll
   angekündigt werden. Sende vier sofortige Meldungen als derselbe Absender.
   Die vierte soll `requestedPriority: "now"`, aber `priority: "pause"` zeigen.
7. Unterbrich eine Meldung per Sprache oder Stoppknopf. Es darf keine automatische
   Neuansage folgen, auch nach Ablauf der 15 Sekunden und nach Wiederverbindung.
   Frage nach dem Ergebnis, es muss weiterhin über `agent_result` verfügbar sein.
   Trenne anschließend den Sprach-Client länger als die Pufferfrist während einer neuen Meldung.
   Verbinde ihn wieder. Der Versuch soll unterbrochen und die Meldung erneut
   wartend sein. Starte den Harness mit demselben Zustandsordner neu.
   Offene Fragen und Meldungen sollen weiterhin abrufbar sein.
8. Sende als Nachricht den Text eines Werkzeugaufrufs. Es darf dadurch kein
   Werkzeug laufen. Prüfe bei GPT-Live nach der Ansage `uncertain`. Ein grüner
   Abspielpuffer oder vollständiger Text darf daraus kein `heard` machen.
