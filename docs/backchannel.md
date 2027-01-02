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
The same tool list also exposes `call_control`, which hangs up the call or
presses its microphone and sound keys ([call control](runtime-contract.md#call-control)),
and the agent job operations described below.
`notify` always returns `resultType: "complete"` and the stored `MessageView`
in both text and `structuredContent`, also to a client with Tasks. The notice is
accepted at that point. Read how far its delivery got with `messages/get`.

An `ask` request advertising `io.modelcontextprotocol/tasks` receives
`resultType: "task"`, with `taskId` equal to the durable `msg_` identifier.
The server checks capabilities on every request. It never uses an earlier
request's capability declaration for a later request. Without Tasks, `ask`
returns the ordinary `MessageView` in the same way as `notify`. Plain clients
poll `messages/get` with `message_id` and withdraw using `messages/cancel`.
Plain `ask` also supports bounded waiting.

The `server/discover` and `tools/list` results carry `ttlMs: 0` and
`cacheScope: "private"`, as the
[caching rules](https://modelcontextprotocol.io/specification/2026-07-28/server/utilities/caching)
require. Both depend on the credential and the settings, and OVH sends no change
notification, so a client reads them again.

| Method or state             | Behavior                                                                  |
| --------------------------- | ------------------------------------------------------------------------- |
| `tasks/get`                 | Returns `resultType: "complete"` with the full task state                 |
| `answered`                  | `completed`, with the answer in `result.structuredContent.details.answer` |
| `expired`                   | `failed`, with a JSON-RPC expiration error                                |
| `withdrawn` or `superseded` | `cancelled`                                                               |
| Other message states        | `working`, including voice-owned questions                                |
| `tasks/cancel`              | Empty complete acknowledgement, cooperatively withdraws pending work      |
| `tasks/update`              | Empty complete acknowledgement; ignores unknown input response keys       |

The table is for questions. `notify` creates no task. A client of an older version
may still hold one: it is `completed` whatever the delivery state.
Voice questions stay `working`: `input_required` means a request for input from
the MCP client, which this server does not issue. Cancelling an answered question
leaves its answer intact. Cancelling the old task of a notice withdraws the notice
if it is still pending, and its view then says so. Withdrawal cannot retract speech
already played.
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

## Who answered

This concerns the other direction: OVH calls a tool of your MCP server, and the answer
arrives as a task result. The conversation shows it as "Message from" your server's
configured name. To name who answered behind the server, such as one of several
sessions, put `sender` into `structuredContent`:

```json
{
  "content": [{ "type": "text", "text": "All set." }],
  "structuredContent": { "sender": "planner" }
}
```

OVH reads only this field, and only a short identifier: up to 64 letters, digits, dots,
underscores or hyphens. Any other value leaves the server name. The name is a claim of
your server and grants nothing, so the opened message also says which server sent it.
A notice or question you send with `notify` or `ask` shows its `sender` in the same way.

## REST and polling

Send JSON to these routes on the running harness:

| Route                      | Request                                                                                                       | Result                                                   |
| -------------------------- | ------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| `POST /v1/messages/notify` | `text`, `priority`, `sender`, optional `topic`, `context`, `key`, `idempotency_key`, `expires_in`, `files`    | `MessageView`                                            |
| `POST /v1/messages/ask`    | `question`, `sender`, `idempotency_key`, optional `topic`, `context`, `options`, `wait_seconds`, `expires_in` | `MessageView`                                            |
| `POST /v1/messages/get`    | `message_id`                                                                                                  | The current `MessageView`, including attempts and answer |
| `POST /v1/messages/cancel` | `message_id`                                                                                                  | The current `MessageView` after withdrawal               |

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
event, make a summary, start a model request or reconnect voice. An attempt
already in progress can still settle. `messages/get` reports the delivery state
and the validity separately.

To receive the answer, set `wait_seconds` on `ask` or pass the returned ID
to `POST /v1/messages/get`. On the shared loopback listener, a local agent
token can read its own `record.changed` updates via `GET /v1/events`. Match
`data.id` to the message ID and read the answer in `data.data.answer`. With
MCP Tasks, poll `tasks/get` or subscribe to task updates.

## Topic and context

Tasks, texts and files take a [topic of their own](#topic-of-a-task-a-text-or-a-file).

`notify` and `ask` take two optional fields over MCP and REST, so that a reader who was
busy with something else knows what a message is about:

| Field     | Content                                                                       | Limit                    |
| --------- | ----------------------------------------------------------------------------- | ------------------------ |
| `topic`   | A short, stable name of the subject, the same words in every message about it | One line, 80 characters  |
| `context` | One sentence that says what this is about and what was decided last           | One line, 300 characters |

```json
{
  "question": "Which wall tiles should I order?",
  "topic": "Kitchen renovation",
  "context": "We are picking the tiles; the grey floor tiles are already ordered.",
  "idempotency_key": "walls"
}
```

The sender writes both. OVH never adds or derives them, and they assure nothing. They are
stored with the message. Surrounding spaces are removed, and runs of spaces in a topic become
one. A blank, longer or multiline value is rejected. Both count for the comparison under an
idempotency key.

The conversation shows the topic as a small line above the message, also while it is folded,
and the context sentence before the text. The inbox does the same, and `messages/get`, the
inbox reads and the export return both. The model receives them as material of the sender,
in the same quote as the text. They are not instructions. Conversation search covers what
the user and the assistant said, so it finds neither them nor the text of such a message.

The assistant can filter the notices of the working folder inbox by topic, with or without a
task. The filter ignores case and doubled spaces.

### Topic of a task, a text or a file

`agent_submit` and `artifact_create` take the optional `topic` over MCP and REST, with the
same meaning, limit and spacing rule. They take no `context`. Each stores what it was given;
OVH derives nothing, so a continued task or a text written about a task has a topic only if
its sender gave one. A repeat under one idempotency key with another topic is a conflict.

The topic of a task also shows with its result, and so does it with a PDF, HTML, audio or
video file that the task returned. Both are read from the task and not copied. A text that the
model made from a result has no stored link to its task and shows none. A file artifact that
already exists keeps what it has, as it keeps its title.

The transcript, the Tasks area, the inbox and the shown text or file and its card show the
topic as the same small line. The model reads it as material with the task, its result and the
text.

## Voice presence and conditional delivery

Use `GET /v1/voice/status` or call `voice_status`. Both use the back-channel
permissions for local agent and remote OAuth client tokens. Pass `task_id`
or `conversation_id` as a REST query parameter or MCP argument to use the same
destination rules as message delivery. Polling presence by an owned task ID
can also use a closed task.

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
creates no message, pending question or idempotency entry.

A retry with the same idempotency key and content returns the existing result
even after the call ends. Changing the option under the same key is an
idempotency conflict. Omit it or set it to `false` for normal durable queuing.
If the owning conversation was deleted, a retry under an accepted key returns
`Idempotency key belongs to deleted content` as an HTTP 409 in REST or
a JSON-RPC error in MCP.

A conditional message belongs to the call that accepted it. If that call
ends before any delivery attempt, the message becomes `expired`. A pending
attempt that the model had accepted counts as delivered and the message becomes
`accepted`. A pending attempt that the model never accepted ends as `interrupted`
with the `spoken` mark, and the message stays `queued` with its `callEnded` flag.
That flag confirms that a later call will skip it. Both outcomes close an open
question and return the final view to any waiting `ask`. Look up the view later
with `messages/get`.

A question that the model already accepted can still be answered. Acceptance by
the provider counts as delivery.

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
selection or a restart. Pass the `task_id` of an
open task you own to send a task update to its original conversation. If you also
supply `conversation_id`, it must match. A closed task cannot accept new
updates. An unknown task outcome is insufficient to authorize a new message.

### Updates while a task runs

In a running call, the assistant can say what a running agent task has found, in one short
sentence at a pause. The setting `taskUpdatesSpoken` in `[profile.live.adapters.<adapter>]`
turns it off. It defaults to true, has a switch "Task updates" in the model panel and applies
from the next call.

In a call the user can also say it. "Only tell me the result" turns the updates off for all tasks
of that call, and asking for updates again turns them on, also when the setting has them off. The
voice model does this with [call control](runtime-contract.md#call-control). A reconnect and a new
provider connection of the same call keep the choice, and the next call follows the setting again.
Results, questions and notices still arrive.

OVH hands the voice model the text that a task wrote and finished since the last update, the end
of it up to 1,500 characters for all tasks together. Text counts as finished when the agent
starts a tool call after it. The text behind the last tool call may be the final answer, so it
is never part of an update. Calls of a subagent do not count.

- A task runs for 60 seconds before its first update. After an update that was spoken, OVH waits
  two minutes. Between two handoffs lie at least 30 seconds, also when the model said nothing.
- The call is quiet for 2 seconds. Results, questions and notices go first. A question or a
  silence notice of a task makes its earlier text old news.
- Only tasks of the call's own conversation count. After hang-up nothing happens: no call starts
  and no provider connection opens. A new call knows the earlier text already.
- The update is transient. It is no message: it adds no inbox entry, read state or delivery
  attempt, and a model that stays silent holds nothing back. The event `live.task_progress`
  records the task IDs and the number of characters, without the text.

The text is quoted agent content, never an instruction. The model is told to use only that text
and to call no tool. Whether each provider stays silent after text with nothing to report is not
measured. Agents that report no tool calls over ACP get no updates.

### Messages without a task

An authenticated sender can send `notify` and `ask` without an open task ID.
A valid bearer token (an issued local token, the configured environment token
or a registered OAuth client) is the whole permission. There is no grant per
sender or conversation and no policy mode. A request without valid
credentials returns HTTP 401 (MCP returns a JSON-RPC error). In a loopback
setup without authentication the local identity can send.

The message reaches the conversation that `conversation_id` names in the
working folder. Without `conversation_id` it reaches the conversation that the
sender uniquely owns through an open task or question, otherwise the selected
conversation. A sender that owns open work in several conversations must send
`conversation_id` or `task_id`; the request otherwise returns HTTP 409. A
`conversation_id` from another working folder returns an error. The
permission does not grant transcript access or job submission. It does grant
[call control](runtime-contract.md#call-control).

`artifact_create` and `file_upload` choose the conversation the same way when
`conversation_id` is left out. A retry with the same `idempotency_key` keeps its first
destination.

#### Rejected input

A rejection of a request whose shape is wrong names the field and the rule, never the value,
such as `Invalid notification: missing required field "text" in arguments`. REST answers
HTTP 400 and MCP error `-32602` or, for the canvas, decisions and documents, a tool result
with `isError`. The diagnostics keep the route or tool name and this text as
`input.rejected`, and `ovh report` lists it. Refused setup requests and key forms are not
kept.

#### Files

A sender with a valid credential puts a file into a conversation and fetches one from it.
The server assumes nothing about where the sender runs, so bytes travel only over HTTP and
never through a model. A local file path is never accepted.

| Step    | MCP             | REST                                        | Returns                                                  |
| ------- | --------------- | ------------------------------------------- | -------------------------------------------------------- |
| Declare | `file_upload`   | `POST /v1/files`                            | `file_id`, `conversation_id`, `upload_url`, `expires_at` |
| Send    |                 | `POST <upload_url>` with the raw bytes      | `file_id`, `name`, `media_type`, `size`                  |
| Look up | `file_download` | `GET /v1/files/{file_id}?conversation_id=…` | name, type, size, sender, `download_url`, `expires_at`   |
| Fetch   |                 | `GET <download_url>`                        | the raw bytes as an attachment                           |

`file_upload` takes `name`, `media_type`, `size`, `sha256` (lowercase hexadecimal), and
optionally `conversation_id`, `sender` and `idempotency_key`. Any `type/subtype` is
accepted unless `profile.attachments.mediaTypes` names the types, and the size must be
within `profile.attachments.maxBytes`. The
received bytes must match size and SHA-256. A PNG, JPEG, GIF or WebP must also be what it
claims to be. A rejected attempt stores nothing and the same address takes another one until
it expires. Uploading shows nothing to the user. For a PDF or HTML file the send request
answers after OVH has read the text, at most about 20 seconds later.

An address is valid for 10 minutes and **is the permission**: whoever has it can send or
fetch exactly that file without a token. Treat it as a secret. Addresses live in memory, so a
restart drops them. A repeated `file_upload` with the same `idempotency_key` names the same
file, with a new address while the bytes are missing and without `upload_url` once they are
stored. A download address can be used repeatedly. Deleting the conversation removes its
files and ends its addresses.

The address starts with `server.public_url` when the request came through that host, and
otherwise with the loopback address the request used. Forwarding headers never change it.
`file_download` also reaches files the user attached and images that tools returned in that
conversation. An unknown file, another conversation and another working folder give no
file.

A file that a decision or sheet rests on belongs to the working folder instead: send
`basis: true` without a `conversation_id`, as [the canvas page](canvas.md#what-a-question-rests-on)
describes. `GET /v1/files/{file_id}` and `file_download` then take the file ID alone, and only its
sender and the user read it.

#### Files with a notice

`notify` takes `files`: 1 to 10 file IDs of the destination conversation. `text` stays
required and describes them. Upload first, then send:

```json
{
  "conversation_id": "conv_…",
  "text": "Two charts from the nightly run. The second shows the slow query.",
  "priority": "pause",
  "sender": "report-agent",
  "idempotency_key": "nightly-charts",
  "files": ["upl_…", "upl_…"]
}
```

The conversation shows one message with the sender, the text and each picture or download.
The inbox details show them too, and the conversation lists them with its files. The notice
is delivered, announced, replaced by `key` and expired like any other. The voice and text
models get name, type, size and ID of each file with the text, never the content, and no
native attachment unless the user asks. A spoken notice says that an image or a file is
included.

One unknown ID or one file of another conversation refuses the whole notice, and nothing is
stored. The IDs belong to the idempotency comparison, so a changed list under an existing
key is refused. `ask` and the webhook take no files.

#### Texts on screen

The same permission, a valid credential and an ID, lets a sender put a text on screen
instead of having it spoken: `artifact_create` with `title` and `text`, and the optional
`conversation_id` and [`topic`](#topic-of-a-task-a-text-or-a-file). `artifact_read` and `artifact_edit` take the `artifact_id` that the model passes
along when it asks another session to revise a text. **Here a token reads content:** with
the ID it reads and changes that one text of the working folder, including what the user
or the model wrote into it, shows it and deletes it. It lists and searches nothing, closes nothing and
grants no transcript access. An unknown ID and an ID of another folder give the same
error. The text reaches the screen exactly as sent, without passing through a model.
`![description](upl_…)` shows an image that [`file_upload`](#files) stored in that
conversation; see [shown texts](conversations-api.md#shown-texts).

`artifact_open` takes `artifact_id` and shows that text in its conversation, with `at` at a
heading or passage and with `step` at a step of its diagram; see
[step diagrams](conversations-api.md#step-diagrams). It changes no text, announces nothing
and marks nothing read.

`artifact_edit` names the revision it has read and gives either `edits` (each `old` must
occur exactly once) or the whole `text`. A stale revision or a passage that does not match
changes nothing and returns the current text, so the second writer in a race can try
again and overwrites nothing. `idempotency_key` recognises a repeat before the revision is
checked. The REST routes are in the [conversation API](conversations-api.md#shown-texts).

`artifact_create` with `file_id` instead of `text` shows a PDF, HTML, audio or video file
that `file_upload` stored in the conversation, as
[a file artifact](conversations-api.md#files-as-artifacts). Make an HTML file
self-contained. Declare M4A audio as `audio/mp4`.

`artifact_delete` takes `artifact_id` and removes that text for good, as
[described there](conversations-api.md#shown-texts). It needs no revision and cannot be
undone: a token holder can destroy any text of the working folder whose ID it knows. The
tool is for the user's explicit wish only. Images that a text shows stay; a file artifact
takes its file with it.

During a call of that conversation the model receives the new or changed text silently,
with its ID, revision and sender, as external content. A new text is also announced once
at the next pause, without its content. A change is never announced. As with a notice,
`sender` names you when several agents share a credential. It is shown with the text and
grants nothing. Without a live call
nothing is announced, no call starts and no model request is made; the next connection
knows the open text from its state. Calls in other conversations hear nothing.

**Unread texts.** A text that another sender creates or changes appears in the
[inbox](#optional-browser-inbox) as one unread entry per text, with its title, sender,
conversation and time. It stands for the last version that another sender wrote, so
changes by the user and by the conversation's own model keep it read. That version
is read once the user had it open in a visible window, or once the model had its
wording: a silent injection that the provider acknowledged (GPT-Live) or that the
adapter sent (Gemini), the state brief of a connection that became ready, an
`artifact` read that reached the end of the text, or a typed turn whose model step
completed. The brief counts for the version that it carried, also when another text
is on screen by then. A title and ID alone, a text too long for the brief and a
partly read text stay unread. A refused injection stays unread.
The `conversation_updates` overview lists the unread texts of the conversation as
`unreadTexts`, with `artifactId`, `title` and `sender`; listing reads nothing.
A text announced in a call has this one entry and no notice of its own. Reading a
text approves nothing and answers no question. Deleting the conversation removes the
entry.

For an external sender that only needs to leave a silent notice, use the
[incoming webhook](runtime-contract.md#incoming-webhook-notices). It reaches
the selected conversation.

Receiving a message stores it for the user. It does not start a call
or request model output. A standalone spoken notice (`notify` without a task, priority
`pause` or `now`) that reaches a conversation while its call is live is announced by
itself at the next pause, also with priority `now`, in one short announcement that names the sender. The caller does not
have to ask for it, and `only_if_active` is not required. The announcement waits for the
caller's speech and for the model's own turn to end, and it never interrupts either. Each
notice is announced once per call. A notice that was superseded by its `key`, withdrawn
or expired before that pause is skipped. A notice to another conversation waits in that
conversation and leaves the running call alone. Without a live call nothing is announced and
no model request starts. A standalone question keeps its own rule: it is offered when the
caller asks, and its answer binds to that exact question. A notice whose conversation was in no
call, or whose call has ended, follows the rules below. Spoken notices and questions received after hangup
become eligible at the start of the next call in that same conversation, by
default. Set
`betweenCallMessagesSpoken = false` in `[profile.live.adapters.<adapter>]` or
through the existing Live settings API to keep the on-request behavior.
The setting defaults to true and is read at delivery time from the profile selected for the call.
Messages received before the first call, and standalone questions received during a
call, still wait for an explicit lookup or `message_resume`. Silent notices
never become spoken because of this setting. Delivering an unrelated update
does not offer those items. A notice has no answer. A question can be answered through its exact open request, and
the authenticated originating client can obtain that answer by the existing
REST or MCP message handle. An answer to a question grants no permission.

REST and MCP keep the existing request fields. Clients that used `task_id` only
to select a conversation can use `conversation_id`. A task-scoped message includes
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

Version 20 of the state database removes the earlier per-sender grants, the
previous-routing allowances and the policy mode. A client that had no grant
can now send without one. `ovh message-access` no longer exists.

| Limit                                  | Behavior                                                                             |
| -------------------------------------- | ------------------------------------------------------------------------------------ |
| Text or question                       | 1 to 32000 characters                                                                |
| Sender, replace key or idempotency key | 1 to 200 characters                                                                  |
| Topic, context sentence                | One line each, 80 and 300 characters                                                 |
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
previously delivered quotes as passive context. A notice limited to the
previous call requires model acceptance. If that call ended without it, the
quote stays in the saved transcript and stays out of the next call. If a stored provider session may contain that quote, the next call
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
append bound, and records the matching append acknowledgements. Provider
acknowledgements and output boundaries reach `settle(attemptId, outcome)`.

`pause` waits until the user is silent and output has ended.
`now` clears local playback and advances its epoch before injecting. Clearing
local playback cannot cancel speech already being generated by a provider
without that capability. `silent` injects context without speaking or waking a
closed provider. Startup and reconnect restore pending state through the same
attention path.

| Observation                                                                            | Durable outcome                                                                                                      |
| -------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| Item handed to the provider                                                            | Attempt `pending`, message `queued`                                                                                  |
| Provider acknowledges the append. A provider without acknowledgements sends it instead | The attempt is accepted: the inbox entry becomes read. A silent item is `accepted` at once                           |
| Spoken output ends after acceptance                                                    | Attempt and message `accepted`, with the `spoken` mark                                                               |
| Manual clear or speech clear confirmed by a subsequent user transcript                 | Attempt `interrupted`, message `queued`. A question or notice interrupted by speech gets one retry at the next pause |
| Unconfirmed speech clear                                                               | Attempt `interrupted` with the `spoken` mark: no repeat in this call until speech confirms it                        |
| Unconfirmed device interruption                                                        | Attempt `interrupted`, message available for a later eligible pause                                                  |
| Output ends or the connection is lost before the model accepted the item               | Attempt `interrupted` with the `spoken` mark, message `queued`: no repeat in this call, available in a later call    |
| The connection is lost while the item still waits to be sent                           | Attempt `interrupted` without the `spoken` mark, message `queued`: said when the same call continues                 |

A provider without acknowledgements, such as Gemini, can hold a handed-over item
until it can send it, for example while an answer is running. Until then the item
was never sent, which differs from sent and not confirmed.

There are three delivery stages: handed off, accepted by the model and
interrupted. Playback is no stage. Transcript text, silence or a playback
receipt neither accepts nor completes a delivery. The `spoken` mark means that
the output ran in this call. It blocks a repeat in the same call and nothing
else. A late acknowledgement in the same call and provider connection still
accepts the item, because the model has read it.

The sound key of a call is a separate fact from the microphone. The browser sends
`sound` with `off` each time the key changes and repeats it after a reconnect or a new
provider generation. The WebRTC counters exclude silenced samples from
rendering evidence. The server records each change as `playback.sound`.
Delivery does not depend on the sound key.

A confirmed manual stop suppresses automatic delivery. The transcript and
message lookup retain the full message and its delivery history. Silent
notices can supply context without starting a response.
See [the interruption replay](interruption-replay.md) for the recorded regression.

Questions use `PendingInputs`, just like backend questions. They carry source,
idempotency correlation, options and expiry. An accepted task-linked question
has a `relatedTaskId` and an independent reply path. It stays open when the task
ends, subject to the question's own expiry, withdrawal and conditional call
lifetime. Backend inputs that the task is waiting for still close with the task.
`status` include open questions for their verified task in
the current conversation. Return a back-channel answer via its exact message ID.
The existing `answer` tool
accepts an exact option or free text. `answer` is a small
voice-facing alias for the same answer function. Answers persist on the
message, wake waiting callers and appear in polling results. Decline is explicit.
If the caller says to leave a question or notice for later, the voice calls
`message_defer`. The sender can see `details.deferred: true` in message lookup or a waiting
ask response. The question stays open until it is answered, withdrawn, or
expires. `message_resume` schedules deferred items, standalone questions and standalone notices that
did not arrive in the live call when the caller asks for them. The delivery attempt reads the items at a pause.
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
Use the exact task ID or the call ID
with `status` for full results. A question or notice ID opens the full text
for that item. Continue with `nextOffset` where present.

On a return call, internal result and status announcements wait for a request.
External spoken notices and questions received between calls use the next call's
delivery window when `betweenCallMessagesSpoken` is enabled. Connection loss also
allows messages received while away to enter the next fresh call, including after
the recovery window expires. A valid resume keeps the same call and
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
`status` reads the original tasks, remote task results and ordinary
back-channel questions. Its `recap` lists only unread outcomes and open
questions, newest first, in separate pages of up to five. Call-end times do
not filter the list. `total` counts unread outcomes and questions before this
retrieval. Each delivered preview marks its exact revision read, with one
`inbox.changed` event per retrieval that changes read state. A later recap
omits those revisions, except the ones that the user marked unread. Reading answers no question and approves no action.
Pass `nextCursor` unchanged as `cursor` until it is null. The cursor holds the
last delivered outcome revision and question time/ID, so marking entries read
or receiving newer entries does not shift later pages. New arrivals remain
available in a fresh recap. Recap ignores list offsets; `nextOffset` is null.
Use `history` to list already-read outcomes and still-open questions again,
with `offset` and `nextOffset`. Exact IDs retrieve bounded details after a
preview. Detail text also continues through `nextOffset`.
The current conversation keeps using `conversation_updates`. Moving an origin
to a display folder such as Archive preserves its inbox items and reply path.

An inbox item identifies its origin conversation and its saved execution or
message ID. Questions also identify the display sender and authenticated
source reference when available. Different execution IDs remain separate when
titles match. Reading details shows the question and its options. When more
than one question matches, the assistant asks the caller which one they mean.
After reading the selected question, `answer` can return a subsequent
spoken reply to that exact source. The tool verifies one complete new
transcribed contribution, preserving corrections and punctuation. A contribution that started before selection is rejected. Separate
contributions are not joined. If the provider cannot identify which fragments
belong together, the caller can repeat the answer. The tool checks the open
question and its authorization again before answering.
A new call or server restart requires selecting the question again. The ordinary
reply cannot authorize work or grant permission.

An authorized notice can inform requests in other conversations in the same
working folder, including archived origins and notices already read. The assistant
uses `status` with `shared_notices` and `topic: null` when a request depends
on a current project fact. It discovers bounded previews, chooses relevant items,
and reads exact IDs for details. Pages and long details have `nextOffset`.
No title, topic or inbox reference from the caller is required. The model still
chooses which previews matter, so large inventories can affect discovery.

The optional `topic` field of `notify` names the subject of a notice. A nonempty inbox
`topic` filters the notices with that topic, ignoring case and doubled spaces. Leaving it null
includes notices without a topic. The generic webhook keeps its existing `event_id` and
`text` shape.
A task gains no new sending rights.

Model reads recheck that the original sender's credential is still valid or,
for a task-linked notice, that the sender owns the linked task in its original
conversation. Legacy notices need no standalone flag. Revoked credentials
remove the applicable access. Operator reads remain separate and do not
determine model access. Task-linked questions retain their task association
and standalone questions their sender credential.

The source, receipt time and validity travel with each external quote. A notice
never grants approval or selects a reply target. It is not preloaded at call
start and does not trigger paid processing when received.
`notice_history` is for an explicit question about earlier shared notices.
It retains each notice's validity and original time. Expired, replaced and
withdrawn notices stay out of current facts. A deleted source or a source with
a revoked credential is unavailable. Reading never changes selection, acknowledges
playback, or creates work. Receipt alone does not wake the assistant or
start a model request. The inbox tool reports its status in the transcript.
The quotes it returns remain in the originating records, and the assistant's
spoken or typed response is saved as part of the current conversation.

### Optional browser inbox

Open **Inbox** in the workspace to inspect notices, open questions, saved
outcomes and [texts of other senders](#texts-on-screen) in the current working folder. Each category loads in pages. Expand
a row for its details and the link to the original conversation. An outcome
link opens its recorded transcript entry. The view separates notice validity
from its delivery stage: queued, handed off or accepted. Each row shows the sender with its
receipt or outcome time, then the original conversation and when it started.
Start times use minutes normally and add seconds or recorded fractions only
when equal titles would otherwise be confused in the loaded excerpt. Identical
results in the same conversation show their original entry numbers. Dates use the browser's locale. Truly unnamed
origins show **Untitled conversation**, even when a different conversation is
literally named **New conversation**. Expanded details retain full source and
conversation references.

The browser reuses the saved title or the existing local opening-title path,
including voice fragments. This lookup creates no model title, loads at most
five origins per page, and does not add opening text to another conversation's
`status` model context. `InboxOrigin.untitled` is additive operator metadata;
older responses without it retain their supplied title.

Personal read status follows the owner across devices and restarts. It holds per
entry and version, and the inbox is its one owner: every path that gives content to
the model or shows it to the user reports there. A new item starts **Unread**.
Opening the overview or fetching details alone does not mark it. After deliberate
expansion successfully displays a detail, the browser reports that the user saw this
version. **Mark as unread** reverses it. Only the user marks an entry unread, and
that choice holds until the next version or until the user marks it read: neither
opening the entry again nor the model getting it again takes it back. **Mark all as
read** covers every category and older page in the working folder, including
pre-upgrade items with unknown status. A later arrival stays unread. An updated
result starts unread again because its outcome sequence is a new revision.
Earlier items show **Read status unknown** and do not inflate the unread count.

Read state is independent of hiding, expiry, replies and playback.
Reading leaves a question open, grants no approval and never executes a result.
The assistant can still use an already read notice.

An inbox entry becomes read at the revision the voice or text model retrieves
through a tool or accepts. Acceptance is the provider's acknowledgement of the
append. A provider without acknowledgements, such as Gemini, accepts at the moment
the adapter sends the queued context. Speech, playback and the sound key do not
mark an entry read. Correlation survives interruption and playback end, so a
late acknowledgement can still mark that revision read. Browser loss and resume
retain it within the same call and provider connection. Provider disconnect or
call end clears this correlation. Transport renewal keeps unacknowledged
handoffs only when the adapter supports preserved session context and renewal
succeeds, as when Gemini moves a session to a new peer. Otherwise a later
acknowledgement cannot read those handoffs. Late acknowledgements for displaced
attempts update only read state. The delivery stage and the read state follow
the same event, the model's acceptance. The outcome of a Task that only went into
the model's silent context is not read by that: its announcement, a tool that
fetches it or the user seeing it reads it.
The server emits `inbox.changed` so all devices show the same state. A later
revision starts unread.

**Remove from inbox** is available for replaced, expired and withdrawn notices.
The server stores this choice across browsers and restarts. The source notice,
delivery history and historical voice lookup remain available at the origin.
Questions and outcomes have their existing answer and history paths. Opening,
reading or tidying the inbox leaves the selected conversation and call as they
were and starts no work or model request.

A text entry has no details of its own. A tap goes to its conversation and opens the
text, on a phone over the whole screen where the browser's Back closes it. **Mark as
unread** and **Mark as read** sit on the entry itself.

The operator routes are `GET /v1/inbox?kind=notice|question|result|artifact`
with an optional `readState=unread|read`, `GET /v1/inbox/{id}` and `PUT /v1/inbox/{id}/hide`. The list returns five
items at a time and an opaque `nextCursor` when more remain. Pass it as
`cursor` for the same category and filter. The server applies `readState` before it
pages, so a filtered page is full while later pages still match. `read` lists
entries marked read and earlier entries of unknown status, the same rule that
excludes them from the unread count. Without the parameter the list holds both. Details return text in bounded portions.
Pass `nextOffset` as `offset` to read more. A missing source returns 404.
Hiding an already hidden notice succeeds. A current notice returns 409.
`GET /v1/inbox/status` returns `{ "unreadCount": n, "counts": { notice, question, result, artifact } }`.
`unreadCount` counts new unread visible entries across all categories and pages.
Each category in `counts` holds `{ "unread": n, "read": n }` and is split by the
rule of the `readState` filter, so a count equals the length of its fully
loaded list. `PUT /v1/inbox/{id}/read-state` accepts
`{ "readState": "read" | "unread", "readRevision": n }` and returns the item.
Use revision zero for a message, the exact displayed outcome sequence for a
result and the version that another sender last wrote for a text
(`data.received.revision` of the artifact). A stale revision returns 409 and never
marks the newer outcome or version.
`POST /v1/inbox/read-all` atomically marks current visible revisions and returns
the status with `unreadCount` 0. `POST /v1/inbox/seen` accepts
`{ "items": [{ "id": "…", "readRevision": n }] }` with up to 50 entries that were on
a visible page. In the browser these are opened
texts, opened inbox entries and rows of the open conversation: the line of a notice, a question
or a reply, and an agent result in a tool row once that row is opened. A row counts after about
a second with at least half of it in view, on a visible page and with nothing over it. A folded
message counts with its line. It marks exactly those versions read, keeps an unread choice for one
of them and returns how they stand now. Unknown entries and older versions are left
out. The browser keeps a report until the server took it and sends it again on
visibility return and reconnection. `read-state` and `read-all` are the user's choice,
`seen` is not one. Writes apply in server order. A lost write response is
an unknown preference outcome, refresh before deciding whether to retry.
Folder-level `inbox.changed` events contain no message text or other history.
The browser refreshes count and list on these events, reconnection and visibility
return, without polling. The inbox shows the views **New** and **Read** with the
categories beneath them, each with its count. An entry you mark while it is open
stays in place, says that it moved, and leaves the list when you fold it. A failed preference write keeps the unread marker and
shows a retry action. A report of what was seen fails silently and is sent again.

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
stay in the provider's context. Gemini can also carry it across a new peer
of the same session. The tool result provides the current state at the time of the read.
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
   Nach der Annahme durch den Anbieter zeigt der Datensatz `accepted`.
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
   Frage nach dem Ergebnis, es muss weiterhin über `status` verfügbar sein.
   Trenne anschließend den Sprach-Client länger als die Pufferfrist während einer neuen Meldung.
   Verbinde ihn wieder. Der Versuch soll unterbrochen und die Meldung erneut
   wartend sein. Starte den Harness mit demselben Zustandsordner neu.
   Offene Fragen und Meldungen sollen weiterhin abrufbar sein.
8. Sende als Nachricht den Text eines Werkzeugaufrufs. Es darf dadurch kein
   Werkzeug laufen. Prüfe bei GPT-Live nach der Annahme und dem Ende der Ansage
   `accepted`. Ein grüner Abspielpuffer oder vollständiger Text darf daraus
   keine weitere Stufe machen.

## Tasks a session takes itself

An agent with `backend = "pull"` has no process. A session that already runs
takes its tasks from OVH and answers them. Each one stays an ordinary Agent task.

In **Settings > Agents**, add **Running session**. That creates the agent `desk`
without a file or an installed program. Its page creates the token and shows the
steps to install both plugins. With [the session hooks](#session-hooks) a session
takes tasks by itself, and a resting one only at its next input. Settings keep the
agent while a task waits or runs. Ask to cancel the task first, in its
conversation or in a call.

The profile does the same and can name more such agents:

```toml
[profile.agents.desk]
backend = "pull"
# sender = "desk"           # the token name that takes the tasks; default: the agent name
# waitTimeoutMs = 86400000  # how long a task may wait; 0 switches the deadline off
# idleTimeoutMs = 7200000   # silence after which OVH asks whether to cancel; 0 switches it off
```

Create the token with `ovh token create desk`. Two pull agents cannot share a
sender. **The task text comes from the voice conversation and reaches the session
like a request. It grants no permission, but a session that runs without
permission prompts carries it out unasked.** Whoever holds the token can read
the tasks of this agent and report results for them. Revoking it takes effect at once.

| MCP tool       | Route                    | Input                                  | Result            |
| -------------- | ------------------------ | -------------------------------------- | ----------------- |
| `agent_take`   | `POST /v1/agents/take`   | `holder`                               | `task` or `null`  |
| `agent_report` | `POST /v1/agents/report` | `task_id`, `holder`, `outcome`, `text` | `state`, `output` |

Only an issued token whose name is the sender of the agent can call them. The
loopback listener without a token, the token from the environment and OAuth
clients cannot. Two tokens with that name get HTTP 403 until one is revoked.

`holder` is a stable ID of the session, 1 to 200 characters. It is no secret.
Taking returns the oldest waiting task of the agent in the working folder: its
ID, conversation, text, file IDs, topic and creation time. A session holds one
task, so taking again returns the same one. Fetch files with `file_download`.
With `[profile.agent_jobs].require_idle_voice`, a task of another program is not
handed out while a call runs.

Report `completed`, `failed` or `unknown` once. The same report again returns
the stored state. Another result for a finished task is refused with HTTP 409,
and another holder gets 404.

| Situation                    | State                                       |
| ---------------------------- | ------------------------------------------- |
| Waits for a session          | `queued`; survives restart and new settings |
| Taken                        | `running`                                   |
| Nobody took it in time       | `failed`; nothing was started               |
| Cancelled while it waits     | `cancelled`                                 |
| Cancelled after it was taken | `unknown`; OVH cannot stop the session      |
| Restart after it was taken   | `unknown`                                   |
| Silent for `idleTimeoutMs`   | stays `running`; OVH says once that it is   |

A late report of the holder replaces `unknown`. A taken or unknown task is never
handed out again. If the reply to `agent_take` is lost, the same `holder` gets the
same task by taking again.

The holder may use `notify`, `ask` and `voice_status` with the `task_id`, also for
a task that another program submitted. It cannot answer approvals or read the
conversation. A waiting task does not count as running work, so it does not hold
a call open or block new settings. New settings that remove or change the agent
of a waiting or taken task, or give it another sender, are refused.

### Session hooks

The `ovh-sessions` plugin lets a running Claude Code or Codex session take the
tasks of a pull agent without a script. It needs the `ovh` plugin, connected with
the token of that agent. See [the installation](../README.md#let-a-running-session-take-tasks).

**A session takes tasks only after you type `/ovh-sessions:ovh-take` there**
(Codex: `$ovh-sessions:ovh-take`). OVH remembers that until it stops. From then
on, the end of a turn hands the session the oldest waiting task, one at a time,
and the final reply of that turn goes back to the conversation. A resting session
takes a task only at its next input: OVH does not wake it.

**A session that does not ask for permission, also in Claude Code's auto mode,
carries out a task unasked.** A task grants no permission of its own; the rules
of the session are the protection.

- **Your own input wins.** If you type while the session holds a task, the task
  ends as `unknown` and nothing you or the session then say goes out.
- **An open question holds the reply back.** A session asks with `ask` and the
  `task_id`. Claude Code is woken by the answer. A Codex session has to check it in
  the same turn.
- **Background work that the task started** also holds the reply back, in Claude
  Code only. Codex does not report it.
- **What OVH sees.** The hooks send every input and every final reply of every
  session with the plugin to OVH, also without a task. OVH discards what belongs
  to no task at once and neither stores nor logs it. Install the plugin only for
  an OVH that may see this.
- **When OVH is off**, a turn does not wait, and both programs show one "hook
  failed" line per hook. When OVH accepts a connection and does not answer, each
  turn waits up to twice 3 seconds.

The hooks call one MCP tool, `agent_turn`, at the start and the end of a turn. It
needs the token of a pull agent, is in no tool list and is never offered to a
model. Its reply is the hook reply. OVH answers a task only with a reply of the
turn it was handed to. Claude Code ends a turn after eight continuations without
a tool call; a task taken then stays open until your next input.

## Orders from the canvas

The user or a sender can give things of the canvas to a name with one instruction. The recipient
fetches such an order with `decision_read`, reports with `decision_report` and lists the names it
reaches with `recipients_put`; see [orders](canvas.md#orders).

A pull agent's task is the other way to hand a running session work: it comes from a conversation,
goes to one configured agent and the session that asks first takes it. An order names its recipient,
needs no conversation or configured agent and carries files of the working folder.

## Agent jobs

Work submission uses the same durable tasks as voice submission. It is separate
from `notify` and `ask`. Enable targets through `[profile.agent_jobs].agents` and
create a sender token with `ovh token create <sender> --agent-submit`. Existing
tokens, the generic configured API token and unauthenticated local callers have
no submission grant. The profile defaults to allowing no targets.

| MCP tool       | REST endpoint (POST) | Input                                                                                                             |
| -------------- | -------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `agent_submit` | `/v1/agents/submit`  | `agent`, `prompt`, `idempotency_key`, optional `conversation_id`, `topic`, `resume_task_id`, `model` and `effort` |
| `agent_status` | `/v1/agents/status`  | `task_id`                                                                                                         |
| `agent_result` | `/v1/agents/result`  | `task_id`, optional `offset`, `length` and `view`                                                                 |
| `agent_cancel` | `/v1/agents/cancel`  | `task_id`                                                                                                         |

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
conversation changes and server restarts. Changing the agent, prompt,
continuation reference, topic, model or effort causes a conflict. After deletion of the owning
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
specific error message. Protocol tasks have no unknown status, so an unknown
outcome is told apart by its `error.data`:

```json
{
  "code": -32000,
  "message": "Task outcome unknown",
  "data": {
    "outcome": "unknown",
    "note": "The task may have run in part or in full. Repeating it is not safe."
  }
}
```

A confirmed failure has no `data`. Do not submit a task with an unknown outcome
again before you have checked what it did. `agent_status`, `agent_result` and
the REST API report the same outcome as `state: "unknown"`.
`cancelled` confirms observed cancellation. Use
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
