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
including retries across REST and MCP. Optional `sender` is a display name
for ordinary messages. The token principal supplies its default and owns
the message.

The message tools are `voice_status`, `notify`, `ask`, `messages/get` and
`messages/cancel`.
The same tool list also exposes the agent job operations described below.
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
| `POST /v1/messages/notify` | `text`, `priority`, `sender`, optional `key`, `idempotency_key`, `expires_in`             | `MessageView`                                            |
| `POST /v1/messages/ask`    | `question`, `sender`, `idempotency_key`, optional `options`, `wait_seconds`, `expires_in` | `MessageView`                                            |
| `POST /v1/messages/get`    | `message_id`                                                                              | The current `MessageView`, including attempts and answer |
| `POST /v1/messages/cancel` | `message_id`                                                                              | The current `MessageView` after withdrawal               |

A view contains `message` (durable ID and state), `details` (sender, content,
priority, expiry and answer), and `attempts`. The same ID survives caller
disconnection and runtime restart. Polling is available without MCP Tasks.
An optional `Idempotency-Key` header supplies the same key as the body. If both
are present, they must agree. Changing the content under an existing key
returns HTTP 409. Changing only `wait_seconds` does not create another question.

For `notify` over REST or MCP, `expires_in` is a positive duration of up to
2592000 seconds. The server records `createdAt` and calculates `expiresAt` once
at acceptance. A retry or restart keeps that deadline. The notice expires
exactly at `expiresAt`, including offline. Without a deadline, the server
does not infer one from words such as “today”.

Replacement keys are scoped to the conversation, authenticated sender and
task association. A correction or withdrawal stops the old notice being
current even after delivery. `MessageView.validity` reports `current`,
`superseded`, `withdrawn` or `expired`. Delivery attempts and the original
transcript remain accessible. Time expiry alone does not write a delivery
event, make a summary, start a model request or reconnect voice. Polling an
expired notice with `tasks/get` reports failure if delivery is still waiting
to start. An attempt already in progress can still settle. A confirmed
delivery keeps its completion status and reports the separate notice validity.

To receive the answer, set `wait_seconds` on `ask` or pass the returned ID
to `POST /v1/messages/get`. On the shared loopback listener, a local agent
token can read its own `record.changed` updates via `GET /v1/events`. Match
`data.id` to the message ID and read the answer in `data.data.answer`. With
MCP Tasks, poll `tasks/get` or subscribe to task updates.

## Voice presence and conditional delivery

Use `GET /v1/voice/status` or call `voice_status`. Both use the back-channel
permissions for local agent and remote OAuth client tokens. Pass `task_id`
or `conversation_id` as a REST query parameter or MCP argument to use the same
destination rules as message delivery. Polling presence by an owned task ID
can also use a closed task. A standalone grant resolves presence in its
configured conversation, including when a different conversation is selected.

The result contains `active`, `state` and, while active, `since`.
The states `connecting`, `idle` and `ready` indicate an active call.
`inactive` indicates that no voice client is attached to the target.
MCP returns this object in `structuredContent` and as JSON text.

Voice is active after the harness accepts the client's audio handshake and
while the client remains attached. Provider startup, standby, idle shutdown
and renewal can occur during the same call. If its idle policy supports wake,
a message can wake a closed provider. A disconnected client is inactive even
during the reconnect grace period. A successful reconnect starts a new
attachment interval. A persisted conversation can outlive a call and a
server restart.

Set `only_if_active: true` on `notify` or `ask` to require an attached
client in the message's destination conversation. The harness checks presence
inside the transaction that accepts the message. An inactive destination
returns HTTP 409 with `code: "voice_inactive"` in REST, or an MCP tool result
with `isError: true` and that code in `structuredContent`. The rejection
creates no message, pending question, idempotency entry or task handle.

A retry with the same idempotency key and content returns the existing result
even after the call ends. Changing the option under the same key is an
idempotency conflict. Omit it or set it to `false` for normal durable queuing.
If the owning conversation was deleted, a retry under an accepted key returns
`Idempotency key belongs to a deleted conversation` as an HTTP 409 in REST or
a JSON-RPC error in MCP.

A conditional message belongs to the call that accepted it. If that call
ends before any delivery attempt, the message becomes `expired`. An attempt
still pending at call end becomes `uncertain`. A message already marked
`uncertain` keeps that state. Its `callEnded` flag confirms that a later call
will skip it. Both outcomes close an open question and return the final view
to any waiting `ask`. Look up the view later with `messages/get`.

A question that was already heard can still be answered. For silent delivery,
provider context acceptance counts as delivery.

A valid resume within the call preserves its pending messages. Ending the
call, replacing it without a valid resume, or reaching the configured
disconnect deadline ends conditional delivery for that call. Without a grace
period, a disconnect ends it immediately. After a server restart, the
harness resolves undelivered conditional messages when it restores the conversation.

Cancellation uses the same service as the MCP tool `messages/cancel`.
Repeating cancellation returns the current view. An answer already recorded
remains available.

Conversation selection does not change message identity. `get`, task polling and
cancellation route by the stored owner, then check the authenticated principal.
An accepted `ask` or `notify` retry keeps its original conversation across
selection, a restart or loss of standalone access. Pass the `task_id` of an
open task you own to send a task update to its original conversation. If you also
supply `conversation_id`, it must match. A closed task cannot accept new
updates. An unknown task outcome is insufficient to authorize a new message.

### Standalone access

New installations require a grant for new messages without an open task ID.
The operator can grant one existing conversation to an issued local token or a
registered OAuth client. The grant belongs to the exact authenticated identity,
survives rotation or refresh of that identity, and keeps its destination after
selection or restart. The request can omit `conversation_id` or name that
exact conversation. Requests from another working folder, ungranted
credentials and a stale or mismatched target return HTTP 403 (MCP returns a
JSON-RPC error). Deleting the conversation removes its grant. The permission
does not grant transcript access, job submission or control of a call.

For an external sender that only needs to leave a silent notice, use the
[incoming webhook](runtime-contract.md#incoming-webhook-notices) with the
same explicit conversation grant.

Receiving a granted message stores it for the user. It does not start a call
or request model output. Spoken notices and questions received after hangup
become eligible at the start of the next call in that same conversation, by
default. This also applies to granted standalone messages. Set
`betweenCallMessagesSpoken = false` in `[profile.live.adapters.<adapter>]` or
through the existing Live settings API to keep the previous on-request behavior.
The setting defaults to true and is read at delivery time from the profile selected for the call.
Standalone messages received before the first call or while its client is
attached still wait for an explicit lookup or `message_resume`. Silent notices
never become spoken because of this setting. Delivering an unrelated update
does not offer those standalone items. A notice has no answer. A question can be answered through its exact open request, and
the authenticated originating client can obtain that answer by the existing
REST or MCP message handle. An answer to a question grants no permission.

REST and MCP keep the existing request fields. Clients that used `task_id` only
to select a conversation can use `conversation_id` with a standalone grant
or an eligible transition allowance. A task-scoped message includes
the optional `details.taskId` in acceptance, status and lookup responses. Its
transcript entry carries the same `taskId`. Messages accepted before this change
retain their original data and can still be read, answered or cancelled by ID.

`sender` is a display name. In token mode, the token's registered principal owns
idempotency, replacement and polling access. Loopback can run without
authentication.
Non-loopback hosting requires the existing token configuration. Configure
`auth.mode = "token"` and use `ovh token create <name>` to register an
agent token. Supply the returned token to the consuming client through its
secret store and send it as a Bearer token. Never put it in a repository.

#### Preview and switch an existing installation

From the destination working folder, run `ovh message-access preview` (use
`--home` for a non-default installation). It reports the configured listener
and authentication, the current or pending mode, and each client ID and target
in both modes. Preview does not create or upgrade a database. As a local
operator, use the public conversation ID shown by the conversations API and
the principal shown in the preview:

```sh
ovh message-access grant <token:ID-or-oauth:ID> <conversation-id>
ovh message-access revoke <token:ID-or-oauth:ID>
ovh message-access mode restricted
```

Grants, revocations and mode changes apply to new requests immediately. An
explicit grant replaces any previous transition allowance for that identity.
Revocation removes both kinds of access and leaves accepted messages and
their answer paths available to the original credential.

On upgrade, transition mode preserves the old routing for existing issued
tokens, confirmed OAuth registrations, the enabled configured environment
token and the local loopback identity in an existing conversation database.
Only the old configured token value can use that allowance. A new
registration or token acquires no transition access. An operator can grant
access explicitly while still in transition mode. There is no ambient or
environment-token grant in restricted mode. For clients without a grant, send
an owned open `task_id` or migrate to an issued token or registered OAuth
client before switching.

Transition routing can use the selected conversation for an unbound caller
or the uniquely owned conversation for an existing task or question. It stays
available through at least June 30, 2027. After previewing the impact, an
operator can deliberately select `ovh message-access mode transition` to
restore the old allowances that have not been replaced or revoked.

| Limit                                  | Behavior                                                                             |
| -------------------------------------- | ------------------------------------------------------------------------------------ |
| Text or question                       | 1 to 32000 characters                                                                |
| Sender, replace key or idempotency key | 1 to 200 characters                                                                  |
| Options                                | At most 20, each with an exact ID and label, optional open-string kind               |
| `wait_seconds`                         | Default 0, maximum 25 seconds; timeout returns the handle, leaving the question open |
| `expires_in`                           | No expiry by default; optional maximum 2592000 seconds, must be positive             |

Model context carries notices and questions as external quotes with their exact
message ID, message kind, display name and verified task ID when available.
A conversation-scoped source reference
distinguishes authenticated clients with the same display name. One bridge can
use different display names for its sessions while keeping the same authenticated
source reference. The reference does not authorize actions or replies. The server
checks ownership and resolves replies by the stored message ID. The server
records the source reference at authenticated acceptance. Earlier records
without this evidence retain the available quote and display name.

Text reads quotes from the conversation being answered. Voice recovery keeps
previously delivered quotes as passive context. For an ordinary silent notice,
a transport receipt can contribute context while model acceptance and hearing
remain uncertain. A notice limited to the previous call requires confirmed
model acceptance for silent delivery. If that call ended with delivery
uncertain, the quote stays in the saved transcript and stays out of the next
call. If a stored provider session may contain that quote, the next call
starts from local history instead of inheriting the recording. Queued,
withdrawn and superseded messages do not enter locally restored history. Pending
messages continue through their usual delivery path.

The conversation summary remains separate from the original quotes. Live
history is subject to the provider context window. The original transcript
remains available in pages or in the conversation's text history. Reading
history leaves open questions pending.

Notifications keep their requested priority. A replace `key` supersedes
undelivered messages from the same authenticated sender in the same conversation
and bound to the same task. For messages without a task link, it supersedes
only other unbound messages. In-flight and delivered messages keep their state.
Each new notification gets its own message ID.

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

| Observation                                                                                                                                                | Durable outcome                                                                                                          |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| Accepted silent injection                                                                                                                                  | `context_accepted`                                                                                                       |
| Accepted injection, observed complete content attribution, confirmed end, exact sample position and uninterrupted current-client rendering of every sample | `heard`                                                                                                                  |
| Manual clear or speech clear confirmed by a subsequent user transcript                                                                                     | Attempt `interrupted`, message `uncertain`. A question or notice interrupted by speech gets one retry at the next pause. |
| Unconfirmed device interruption                                                                                                                            | Attempt `interrupted`, message available for a later eligible pause                                                      |
| Playback ends or the connection is lost before hearing is proven                                                                                           | Attempt and message `uncertain`, available on request in a later call                                                    |

GPT-Live does not supply reliable content-to-audio attribution or a content-end
signal. Its production delivery therefore remains `uncertain`. Transcript text,
an empty buffer and append acknowledgement alone cannot establish `heard`.
The fake tests exercise complete evidence independently of that provider limit.

The sound key of a call is a separate fact from the microphone. The browser sends
`sound` with `off` each time the key changes and repeats it after a reconnect or a new
provider generation. While sound is off, or was off at any time since a delivery attempt
began, no spoken answer counts as heard. The player and RTC counters exclude
silenced samples from rendering evidence. A turn that played while the sound
was off is never confirmed as played in the transcript. The sound state belongs
to the client link. Each connection starts with sound on and the browser repeats
its state after reconnecting.

A pending delivery can collect evidence for as long as it remains active.
A confirmed manual stop suppresses automatic delivery. The transcript and
message lookup retain the full message and its delivery history. Silent
notices can supply context without starting a response. Acceptance by the
provider is independent of playback evidence.
See [the interruption replay](interruption-replay.md) for the recorded regression.

Questions use `PendingInputs`, just like backend questions. They carry source,
idempotency correlation, options and expiry. An accepted task-linked question
has a `relatedTaskId` and an independent reply path. It stays open when the task
ends, subject to the question's own expiry, withdrawal and conditional call
lifetime. Backend inputs that the task is waiting for still close with the task.
`agent_status` and `agent_tasks` include open questions for their verified task in
the current conversation. Return a back-channel answer via its exact message ID.
The existing `request_answer` tool
accepts an exact option or free text. `ask_answer(msg_id, answer)` is a small
voice-facing alias for the same answer function. Answers persist on the
message, wake waiting callers and appear in polling results. Decline is explicit.
If the caller says to leave a question or notice for later, the voice calls
`message_defer`. The sender can see `details.deferred: true` in message lookup or a waiting
ask response. The question stays open until it is answered, withdrawn, or
expires. `message_resume` schedules deferred and queued standalone items when the caller asks for
them. The delivery attempt reads the items at a pause.
Expiry records `timeout`; cancellation records `withdrawn`. Answering a question
grants no permission and executes no requested action. The existing tool
dispatcher handles only actual model tool calls, never incoming message text.

### Ask what happened while you were away

`conversation_updates` reads the current conversation. `overview` counts
outcomes since the last confirmed call end and separates earlier results.
`results` lists the outcomes recorded after that boundary. `history` lists
saved outcomes of any age. When the call end is unavailable, the overview
reports saved outcomes without classifying them by time. Reconnecting to the
same call keeps its previous boundary.

Every `results` page includes a `history` reference with the total saved outcome
count and arguments for the first history page. This reference remains available
when the recent window is empty. A short intervening call can move an earlier
answer outside that window. An empty window never proves that work is pending.
For a question about earlier work, follow history pages, identify the relevant
source, time and task or call ID, and read that exact saved result. Distinguish
similar job titles by their identifiers. If no match is found, describe the
search and its uncertainty. Do not execute the work again to discover its result.
History is fetched only on request, never injected or spoken at call startup.
Reading leaves conversation selection and open questions intact.

Use `questions` for answer targets that remain open, or `notices` for relevant
back-channel notices that are current at the read time. Use `notice_history`
when the caller asks about earlier notices. Its pages and exact-ID reads
report the source, acceptance time, deadline, validity and delivery state.
The `asOf` timestamp shows when validity was evaluated. A history read
leaves the notice, any related work and all delivery evidence intact.

The result list includes agent work and confirmed external MCP tasks. It
reports unknown outcomes separately.
Use the exact task ID with `agent_result` or the call ID
with `mcp_tasks` for full results. A question or notice ID opens the full text
for that item. Continue with `nextOffset` where present.

On a return call, internal result and status announcements wait for a request.
External spoken notices and questions received between calls use the next call's
delivery window when `betweenCallMessagesSpoken` is enabled. Connection loss also
allows messages received while away to enter the next fresh call, including after
the recovery window expires. A valid resume keeps the same delivery window and
delivers messages received during the short interruption without repeating a
delivered item. These messages never start a
call, move to another conversation, or create work. Expired, superseded and
withdrawn notices are excluded. Explicit deferral and existing delivery evidence
still apply. An idempotent retry keeps the original message and destination.
Handoff is not proof of playback, and hearing a question does not answer it.
Replies bind to the exact message and request. Linked progress for a finished task gives way to its outcome. Older
notices without a verified task link keep their original attribution. An open
question keeps its own deadline and answer target after the task finishes.
Reopening or interrupting a recap leaves the underlying entries available.

Messages, requests, attempts and events remain in the existing SQLite store.
Message and attempt changes commit together. On restart, interrupted attempts
remain honest, open questions regain their timeout and callback, and a committed
request answer is reconciled into its message if the previous process stopped
between those writes. Existing state-change events intentionally contain the
record content. Tokens are never recorded there.

## Project inbox

Ask what you missed from another conversation in the same working folder.
`inbox_read` reads the original tasks, remote task results and ordinary
back-channel questions. Its `recap` lists only unread outcomes and open
questions, newest first, in separate pages of up to five. Call-end times do
not filter the list. `total` counts unread outcomes and questions before this
retrieval. Each delivered preview marks its exact revision read, with one
`inbox.changed` event per retrieval that changes read state. A later recap
omits those revisions. Reading answers no question and approves no action.
Pass `nextCursor` unchanged as `cursor` until it is null. The cursor holds the
last delivered outcome revision and question time/ID, so marking entries read
or receiving newer entries does not shift later pages. New arrivals remain
available in a fresh recap. Recap ignores list offsets; `nextOffset` is null.
Use `history` to list already-read outcomes and still-open questions again,
with `offset` and `nextOffset`. Exact IDs retrieve bounded details after a
preview. Detail text also continues through `nextOffset`.
The deprecated `older_before` input remains accepted as an alias for the
outcome cursor until at least 18 January 2027. It no longer selects a separate
older block. Prefer `cursor`; its outcome bound takes precedence.
The current conversation keeps using `conversation_updates`. Moving an origin
to a display folder such as Archive preserves its inbox items and reply path.

An inbox item identifies its origin conversation and its saved execution or
message ID. Questions also identify the display sender and authenticated
source reference when available. Different execution IDs remain separate when
titles match. Reading details shows the question and its options. When more
than one question matches, the assistant asks the caller which one they mean.
After reading the selected question, `inbox_answer` can return a subsequent
spoken reply to that exact source. The tool verifies one complete new
transcribed contribution, preserving corrections and punctuation. A contribution that started before selection is rejected. Separate
contributions are not joined. If the provider cannot identify which fragments
belong together, the caller can repeat the answer. The tool checks the open
question and its authorization again before answering.
A new call or server restart requires selecting the question again. The ordinary
reply cannot authorize work or grant permission.

An authorized notice can inform requests in other conversations in the same
working folder, including archived origins and notices already read. The assistant
uses `inbox_read` with `shared_notices` and `topic: null` when a request depends
on a current project fact. It discovers bounded previews, chooses relevant items,
and reads exact IDs for details. Pages and long details have `nextOffset`.
No title, topic or inbox reference from the caller is required. The model still
chooses which previews matter, so large inventories can affect discovery.

The optional `shared_topic` field on REST and MCP `notify` calls remains available
to senders with an explicit standalone grant. A nonempty inbox `topic` filters
matching tags, ignoring ASCII letter case. Leaving it null includes untagged
notices. The generic webhook keeps its existing `event_id` and `text` shape.
Task and transition allowances gain no new sending rights.

Model reads recheck the original sender's current grant for the origin, active
previous-routing allowance, or ownership of the linked task in its original
conversation. Legacy notices need no standalone flag. Revoked credentials,
disabled transitions and grants moved elsewhere remove the applicable access.
Operator reads remain separate and do not determine model access. Task-linked
questions retain their task association and standalone questions their grant.

The source, receipt time and validity travel with each external quote. A notice
never grants approval or selects a reply target. It is not preloaded at call
start and does not trigger paid processing when received.
`notice_history` is for an explicit question about earlier shared notices.
It retains each notice's validity and original time. Expired, replaced and
withdrawn notices stay out of current facts. A deleted source or a source with
a revoked grant is unavailable. Reading never changes selection, acknowledges
playback, or creates work. Receipt alone does not wake the assistant or
start a model request. The inbox tool reports its status in the transcript.
The quotes it returns remain in the originating records, and the assistant's
spoken or typed response is saved as part of the current conversation.

### Optional browser inbox

Open **Inbox** in the workspace to inspect notices, open questions and saved
outcomes in the current working folder. Each category loads in pages. Expand
a row for its details and the link to the original conversation. An outcome
link opens its recorded transcript entry. The view separates notice validity
from model handoff and playback evidence. Each row shows the sender with its
receipt or outcome time, then the original conversation and when it started.
Start times use minutes normally and add seconds or recorded fractions only
when equal titles would otherwise be confused in the loaded excerpt. Identical
results in the same conversation show their original entry numbers. Dates use the browser's locale. Truly unnamed
origins show **Untitled conversation**, even when a different conversation is
literally named **New conversation**. Expanded details retain full source and
conversation references. Delivery uncertainty remains separate from playback.

The browser reuses the saved title or the existing local opening-title path,
including voice fragments. This lookup creates no model title, loads at most
five origins per page, and does not add opening text to another conversation's
`inbox_read` model context. `InboxOrigin.untitled` is additive operator metadata;
older responses without it retain their supplied title.

Personal read status follows the owner across devices and restarts. A new item
starts **Unread**. Opening the overview or fetching details alone does not mark
it. After deliberate expansion successfully displays a detail, the browser sends
a separate preference mutation. **Mark as unread** reverses it. **Mark all as
read** covers every category and older page in the working folder, including
pre-upgrade items with unknown status. A later arrival stays unread. An updated
result starts unread again because its outcome sequence is a new revision.
Earlier items show **Read status unknown** and do not inflate the unread count.

Read state is independent of hiding, expiry, replies and playback.
Reading leaves a question open, grants no approval and never executes a result.
The assistant can still use an already read notice.

An inbox entry becomes read at the revision the voice or text model retrieves
through a tool or the provider acknowledges. A message handed to the voice model
also becomes read when the model starts new speech in the same call, even without
an acknowledgement. Without either acknowledgement or new speech it stays unread.
For GPT-Live, new speech means audio or spoken transcript after at least one second
without either, measured from the last fragment before or after handoff. Gemini
also provides an explicit output-end boundary before new output. Fragments of
speech already running at handoff do not count. Queued Gemini context counts only
after the adapter sends it. Correlation survives interruption and playback end,
so a late acknowledgement or new speech can still mark that revision read.
Browser loss and resume retain it within the same call and provider connection.
Provider disconnect or call end clears this correlation. Transport renewal keeps
unacknowledged handoffs only when the adapter supports preserved session context
and renewal succeeds, as with Gemini's checkpoint resumption. Otherwise new speech
cannot read those handoffs. Late acknowledgements for displaced attempts update
only read state, leaving their delivery evidence unchanged. Playback, speaker settings and
the delivery outcome remain independent: an uncertain attempt stays uncertain.
The server emits `inbox.changed` so all devices show the same state. A later
revision starts unread, and automatic marking preserves an explicit preference
for the same revision.

**Remove from inbox** is available for replaced, expired and withdrawn notices.
The server stores this choice across browsers and restarts. The source notice,
delivery evidence and historical voice lookup remain available at the origin.
Questions and outcomes have their existing answer and history paths. Opening,
reading or tidying the inbox leaves the selected conversation and call as they
were and starts no work or model request.

The operator routes are `GET /v1/inbox?kind=notice|question|result`
with an optional `readState=unread|read`, `GET /v1/inbox/{id}` and `PUT /v1/inbox/{id}/hide`. The list returns five
items at a time and an opaque `nextCursor` when more remain. Pass it as
`cursor` for the same category and filter. The server applies `readState` before it
pages, so a filtered page is full while later pages still match. `read` lists
entries marked read and earlier entries of unknown status, the same rule that
excludes them from the unread count. Without the parameter the list holds both. Details return text in bounded portions.
Pass `nextOffset` as `offset` to read more. A missing source returns 404.
Hiding an already hidden notice succeeds. A current notice returns 409.
`GET /v1/inbox/status` returns `{ "unreadCount": n, "counts": { notice, question, result } }`.
`unreadCount` counts new unread visible entries across all categories and pages.
Each category in `counts` holds `{ "unread": n, "read": n }` and is split by the
rule of the `readState` filter, so a count equals the length of its fully
loaded list. `PUT /v1/inbox/{id}/read-state` accepts
`{ "readState": "read" | "unread", "readRevision": n }` and returns the item.
Use revision zero for a message and the exact displayed outcome sequence for a
result. A stale revision returns 409 and never marks the newer outcome.
`POST /v1/inbox/read-all` atomically marks current visible revisions and returns
the status with `unreadCount` 0. Writes apply in server order. A lost write response is
an unknown preference outcome, refresh before deciding whether to retry.
Folder-level `inbox.changed` events contain no message text or other history.
The browser refreshes count and list on these events, reconnection and visibility
return, without polling. The inbox shows the views **New** and **Read** with the
categories beneath them, each with its count. An entry you mark while it is open
stays in place, says that it moved, and leaves the list when you fold it. A failed preference write keeps the unread marker and
shows a retry action.

These routes require browser operator access or direct loopback operation
with browser authentication disabled. The sender routes retain their own
authorization and message state.

## Notice validity in model context

Fresh text requests and voice restoration omit inactive notice quotes. The
automatic summary journal receives caller and assistant turns. A paraphrase
can still occur in historical turns or a summary. A new text request gets
up-to-date validity in its context. The voice model uses a fresh
`conversation_updates` notice read when a request depends on a notice.
Previously delivered text in a running GPT-Live or Gemini Live session can
stay in the provider's context. Gemini can also carry it across transport
renewal. The tool result provides the current state at the time of the read.
Gemini checks a queued notice again before sending it at the next idle boundary.
The runtime does not retract provider context or guarantee that a model
follows the tool instructions.

On a later GPT-Live connection, a newly invalid notice causes local
reconstruction in place of forking a recording that can contain that notice.
This runs only when a connection would open anyway.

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
   Alle vier sollen `priority: "now"` behalten.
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

## Agent jobs

Work submission uses the same durable tasks as voice submission. It is separate
from `notify` and `ask`. Enable targets through `[profile.agent_jobs].agents` and
create a sender token with `ovh token create <sender> --agent-submit`. Existing
tokens, the generic configured API token and unauthenticated local callers have
no submission grant. The profile defaults to allowing no targets.

| MCP tool       | REST endpoint (POST) | Input                                                                                 |
| -------------- | -------------------- | ------------------------------------------------------------------------------------- |
| `agent_submit` | `/v1/agents/submit`  | `agent`, `prompt`, `idempotency_key`, optional `conversation_id` and `resume_task_id` |
| `agent_status` | `/v1/agents/status`  | `task_id`                                                                             |
| `agent_result` | `/v1/agents/result`  | `task_id`, optional `offset`, `length` and `view`                                     |
| `agent_cancel` | `/v1/agents/cancel`  | `task_id`                                                                             |

A local job belongs to the exact submitting token, regardless of its display
name. An OAuth job belongs to the authenticated client and remains available
after that client refreshes its access token.
Each result is scoped to the job owner. Results carry
`contentKind: "external"` and include the job state and its output page.
`agent_result` returns up to 16000 characters, `total`, `nextOffset` and
`outputTruncated`. For Agent Client Protocol (ACP) jobs, use `view: "acp"`
to page the complete stream of session updates. Append the `output` strings
before parsing the newline-delimited JSON. That view includes history the agent
replayed from a job owned by the same token.
`agent_status` returns a shorter output excerpt. Cancellation is cooperative and
cannot undo completed effects. The voice can inspect and cancel the same task
through its existing tools, with the usual spoken confirmation.

REST returns the result object directly. MCP returns it in text and
`structuredContent`. Submit accepts the idempotency key in its body or the
`Idempotency-Key` header. If both are present they must agree. Retries with the
same token, working folder and key return the same task across MCP, REST,
conversation changes and server restarts. Changing the agent, prompt or
continuation reference causes a conflict. After deletion of the owning
conversation, the used key returns the same deletion error as a message retry.
With `resume_task_id`, the earlier task must have a confirmed ACP session and
belong to the same token and agent.
A supplied `conversation_id` must match the continuation. For new work, a
client can target the current conversation or one with a message or job it
already owns. Conversation and attachment views require the operator.

For example, after putting the token in `OVH_SENDER_TOKEN`:

```sh
curl --fail-with-body http://127.0.0.1:7878/v1/agents/submit   -H "Authorization: Bearer $OVH_SENDER_TOKEN"   -H 'Content-Type: application/json'   -H 'Idempotency-Key: read-probe-once'   --data '{"agent":"claude","prompt":"Read probe.txt. Do not change files."}'
```

"Free" means a free runtime slot and a free slot for the named agent. All
conversations and both submission paths share this admission budget with voice
work. ACP uses its existing isolated-process queue. Other backends use the same
admission budget. Eligible tasks start in FIFO order. Per-agent
`maxConcurrentTasks` and `queueLimit`, plus `profile.agent_process_limit`, still
apply. Set `[profile.agent_jobs].require_idle_voice = true` to additionally hold
external jobs until the voice connection ends. A disconnected call remains active
through its recovery grace period. A later call does not stop work already running.
Waiting for a slot or the end of a call consumes no process slot or start timeout.
After a server restart, unfinished work becomes `unknown` and is never replayed.

Every request passes the existing `pre_tool` submission hook before acceptance.
Status, result, cancellation and subscription authorization also pass the
corresponding voice-tool hook. Submission then calls `AgentTasks.submit` directly,
with durable idempotency. Submission itself does not call `EffectGate.invoke`.
ACP permission requests retain the configured approval mode. Built-in task tools
continue to use their existing effect gate during execution.
The MCP tools cannot answer human permission requests or change approval mode.
Submission records a short profile string, `agent_job_received`, using the
placeholder `{sender}`. Delivery follows the existing next-pause voice boundary.

A July client advertising `io.modelcontextprotocol/tasks` receives
`resultType: "task"` with the same `task_` ID. `tasks/get` returns `working` while
queued, starting, running or waiting for the voice user. `completed` includes
this job's result page. `failed` covers failure and unknown outcome, with a
specific error message. `cancelled` confirms observed cancellation. Use
`agent_result` to page through output longer than the initial result page.
`tasks/cancel` requests the same cooperative cancellation. `tasks/update` does
not grant permission or answer voice requests. `subscriptions/listen` accepts
both `msg_` and `task_` IDs and sends `notifications/tasks` only for selected,
owned records. Disconnecting does not cancel the work.

REST rejects a missing submission grant with HTTP 403 and `Agent submission forbidden`.
An unknown task or a task owned by another token returns HTTP 404 and `Task not found`.
MCP uses the same fixed messages with application codes `-32003` and `-32004`.
These rejections contain no task, conversation or configuration details.

With `server.api_scope = "local"`, use the separately printed API URL for agent
jobs and MCP. The browser listener returns 404 for all `/v1/agents` operations
and `/mcp`, even with a valid token. The web interface uses the existing
conversation, event and approval paths, which remain browser exceptions.
