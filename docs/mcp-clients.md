# Coding-agent MCP proof

Run from the checkout with Bun 1.4.5, Claude Code and Codex on PATH:

```sh
bun install --frozen-lockfile
bun run build
bun run test:mcp-clients
```

This optional proof launches both installed CLI clients. It creates a temporary
home for each client and a token-authenticated OVH server with the fake voice
provider. A loopback proxy records MCP methods, revision and capabilities,
without recording Authorization headers. The token stays in memory and child
environments. The proof checks that neither client configuration contains it.
Personal client configuration and credentials are not inherited. All listeners
stop and the temporary directory is removed at the end.

Local deterministic fake model endpoints return two tool calls followed by a
final response. Claude receives Anthropic Messages events. Codex receives
Responses events with the advertised MCP namespace. There is no paid inference.
Only the two test tools receive approval in the isolated client configuration.
The proof verifies actual authenticated MCP requests and four durable messages,
not just CLI exit codes. The normal delivery gate tests the server separately,
without requiring either coding-agent executable.

## Server address for normal client configuration

The proof uses a token-authenticated single listener without `server.public_url`.
The README's `http://127.0.0.1:7878/mcp` examples describe that configuration.
With an authenticated `public_url`, `server.api_scope` defaults to `local` and
MCP uses the separate `Local API` address printed at startup, with `mcp` appended.
Set `server.api_port = 7879` for a stable URL, `http://127.0.0.1:7879/mcp`, in both
Claude Code and Codex. The local API still requires the sender's bearer token.
Forward only the browser listener through the HTTPS proxy. To offer MCP on a
public HTTPS URL, enable [remote OAuth for REST and MCP](runtime-contract.md#remote-oauth-for-rest-and-mcp).
Personal bearer tokens stay on the loopback API. See
[the listener contract](runtime-contract.md#separate-local-api-listener).

## Sign-in to other servers

This section is about the other direction: OVH as the client of a server with `oauth = true`.

The sign-in stays with OVH. Its own agents do not get such a server. An agent that needs
it has its own setup of the server and its own sign-in.

### Renewal of a sign-in

When the server states how long its access lasts, OVH renews it in the last third of
that time. A message to the server starts the renewal and goes on at once with the access
it has. There is no timer: an unused server is not renewed, and a reconnecting event
stream does not count as use.

If the renewal fails for now, the current access stays in use until it expires, and the
next message after 30 seconds tries again. After the expiry, a refused request renews
and waits, as for a server that states no lifetime.

The service and the command line share one stored sign-in per server and renew it one at a
time. A connected client takes over a renewal of the same sign-in without reconnecting, so
its requests in flight go on. A provider that refuses a refresh token ends the sign-in only when no newer one is
stored.

## Send and fetch files

A file never goes into a tool argument. The agent declares it, sends the raw bytes to the
returned address and keeps the `file_id`:

```sh
size=$(wc -c < photo.png | tr -d ' ')
sha=$(shasum -a 256 photo.png | cut -d ' ' -f 1)
# Call file_upload with conversation_id, name "photo.png", media_type "image/png",
# size and sha256. Then send the bytes to the upload_url of the result:
curl --fail-with-body --data-binary @photo.png "$upload_url"

# Call file_download with conversation_id and file_id, then fetch the bytes:
curl --fail-with-body -o photo.png "$download_url"
```

The addresses need no token and expire after 10 minutes. The
[back channel](backchannel.md#files) lists limits, retries and the REST routes.

### A notice with a picture

Upload as above, then call `notify` with the returned `file_id`:

```json
{
  "conversation_id": "conv_…",
  "text": "The chart is ready.",
  "priority": "pause",
  "files": ["upl_…"]
}
```

The conversation shows the text and the picture, and a running call announces both once.
The [back channel](backchannel.md#files-with-a-notice) has the rules.

### A post with an image

Upload the picture as above, then put the text on screen with the returned `file_id`:

```json
{
  "conversation_id": "conv_…",
  "title": "Park post",
  "text": "The park gets shade.\n\n![Visitors per month](upl_…)\n\nWrite to us by Friday."
}
```

This is the input of `artifact_create`. The text shows the image in place. Copy takes
the text as written.

## Session answers in a voice call

This section also holds for typed messages: their replies arrive in the same
conversation.

When Open Voice Harness calls a tool on a server that advertises MCP Tasks,
the server can acknowledge the call with a task handle and publish the answer
through `tasks/get`. Open Voice Harness sends the answer to the conversation
that asked the question. The reply is delivered as readable text from the server,
with compact structured content as a fallback. Use `status` in that conversation to see outstanding
requests. Supply a call ID to `status` to look up its state, the bounded result
text and the saved result, or to `mcp_task_cancel` to request cancellation. Ask first
requires approval for cancellation. The task counts as cancelled only when the
server reports it. You can also end an open task in Tasks, see
[end a task of another system](runtime-contract.md#end-a-task-of-another-system).

How often OVH asks, and what it records, is described in the
[runtime contract](runtime-contract.md). A server that knows how long its work
takes can set `pollIntervalMs`; OVH never asks more often.

The voice model does not poll. When the task was started in the call that is still
running, the final outcome enters the model's context as soon as it is known, in the
form of a synchronous tool result with its source and the mark for external content.
Receiving it starts no model response. While that context holds the outcome, the queued message announces it with a short hint, not
the text again, at the next pause, so nobody has to ask first. If the provider cannot take the
silent context, the message speaks the full text. `status` is the fallback.
A new provider connection in the same call receives the outcome again, once. Outcomes
after hangup or in another conversation keep the message path only.

When upgrading a deployment that used the linked reply bridge, enable
`status` and `mcp_task_cancel` in its explicit voice tool list. Delete the old
`auth.reply_bridge_token_id` setting, which stops the start. The runtime drops
the old question table. Previously delivered answers remain in the conversation. Send any
unanswered questions again through Tasks.

## Announce a task receipt

A task receipt can carry a short spoken acknowledgement in `_meta.announcement`.
Any MCP server can set it, for example `{ "_meta": { "announcement": "The answer comes tomorrow." } }`.
Use it for something the caller needs to know. The default rules already announce the
sending itself once, so a receipt needs no "sent".
Open Voice Harness passes a string value to the voice model as `acknowledgement`
in the function result. Other values are ignored. The key replaces `_meta.ansage`,
which Open Voice Harness no longer reads.

## Correlate a tool call with the other side's observation

Set `diagnostic_context = true` in the receiving server's table in `mcp.toml`
to let the other side attribute its own observation to the same action. The
switch defaults to off for every server. It changes nothing about approval,
arguments or duplicate detection.

For `tools/call`, `tasks/get` and `tasks/cancel` the request then carries
three keys in `params._meta`:

| Key                                                     | Value                                                                                                                                                         |
| ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `traceparent`                                           | W3C Trace Context, version `00`, trace flags `00`. The trace ID is computed from the `call_` ID, also in the [export](telemetry.md). New span ID per request. |
| `io.github.oborchers.open-voice-harness/operationId`    | The original `call_` ID. It stays the same for every status check and for a cancel, also after a restart.                                                     |
| `io.github.oborchers.open-voice-harness/conversationId` | The public `conv_` ID of the conversation that owns the call. No title and no text. It is the same for `tools/call`, every status check and a cancel.         |

OVH sets the conversation ID itself; the model never supplies it. A call
started from a conversation that is not the selected one carries that
conversation's ID, not the selected one's. The ID lets the other side link back
to the conversation, for example as `https://<host>/c/<conversationId>`.
Status checks and a cancel carry it too, because the task belongs to the
conversation that started it and a late result must find its way back to that
conversation. The key is sent only with `diagnostic_context = true`.

`tools/call` also carries two more keys. The first is a list of references, never
file content:

| Key                                                  | Value                                                                                                                                                                                                                                                                                                         |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `io.github.oborchers.open-voice-harness/attachments` | The attachments the user sent during the current voice call, or since the last model answer outside a voice call, oldest first, then the files of the conversation that the arguments name by ID. At most 10. Each entry is `{id, name, mediaType, size, path}`. The name is cut to its first 200 characters. |

Arguments can name a file, for example in the image lines of a shown text that the model
passes on with `{{art_…@n}}`. A receiver that runs elsewhere fetches such a file with
`file_download`, using the `conversationId` of the request and the `id` of the entry.
The named files come last, so they stay when the list is full. The text itself always
holds every ID, whether or not the receiver reads this key. `agent_submit` and task
follow-ups carry the text only.

Screenshots sent during a call stay eligible for later requests in that call,
including after a spoken reply. OVH sets the list itself. `id` is the `upl_` ID of the
upload. `path` is the absolute path of the stored file below the attachment
directory of the configured OVH home (`state/attachments/<ses_ID>/<upl_ID>`),
so the receiving session can open it after the call. Only regular files that
exist and belong to this conversation are listed. Without such attachments the
key is absent. If the user sent more than 10, the newest 10 are listed. Status
checks and a cancel do not carry it, and neither does a repeat of the call
after a lost receipt, also after a restart. The key is sent only with `diagnostic_context = true`; the
receiving side decides what to trust, for example path, file type, size and
name.

The second is what the user last said or typed, verbatim. The arguments of a call
are written by a model, which can present its own wording as the user's. This key
lets the receiver tell the two apart:

| Key                                                  | Value                                                                           |
| ---------------------------------------------------- | ------------------------------------------------------------------------------- |
| `io.github.oborchers.open-voice-harness/callerWords` | A list of `{time, source, text}`, oldest first. `source` is `voice` or `typed`. |

An entry is one contribution. The fragments of speech recognition are joined as
the shown conversation joins them, so a turn that the model interrupted can come
in parts. `time` is when it began. The list holds the last 10 contributions of
the conversation, at most 4000 characters together. The newest come first in that
budget. The oldest one that fits only partly keeps its end and has
`truncated: true`. Contributions of earlier calls in the same conversation count,
and `time` shows their age. It never holds text of a model, a session, a message
or a tool, and the model never supplies it. Without contributions the list is
empty. A missing key means that this OVH version does not support it, except on
status checks, a cancel and a repeat of the call after a lost receipt, which do
not carry it. Speech recognition can lag behind, so a call can leave before the
last words are written down. The words are context and prove no approval. OVH
keeps them out of its observations and its trace export: for an HTTP error to a
request that holds words it records no response excerpt. What a `stdio` server
writes to its error output is recorded as before. The key is sent only
with `diagnostic_context = true`.

The trace ID is stable for one operation while the process runs, for up to 256
recent operations. An attempt is one handoff to the protocol SDK, so an SDK
retry of the same request after an OAuth refresh keeps its span ID. A repeat of
a call after a lost receipt is a new attempt with a new span ID and the same
operation ID. If two calls resolve to the same remote task, status checks use
the journal entry that was kept, with its own call ID. A restart can
begin a new trace, but the operation ID stays the original call ID. A
`request_id` argument is never used as the operation ID. Keys that are not
enabled for a server are never sent. The keys are independent of each other.

With the switch on, each of these requests also records a local
`mcp.observation` with its `method`, `traceId`, `spanId` and `callId`
(phase `call` for the first request, `task` for a status check or cancel).
The `dispatch_started` and `response_received` reasons keep their meaning:
handoff to the SDK, and a response seen. Neither proves that the other side
ran the work. Compare the span ID with the other side's own record to see which
side holds the last evidence. A server that does not read the keys can ignore
them. OVH exports its own tool spans (`docs/telemetry.md`) under a separate
trace ID; join them by operation ID, not by trace ID.

A status check records its observations only when its outcome differs from the
one before, so an unchanged long task adds none.

## Declare safe recovery after a lost task receipt

Configure `idempotency_keys` only when the receiving integration guarantees that
identical arguments with the same nonempty string key cannot repeat an effect.
It must return the original task or stored result for at least 24 hours. This is
an integration contract, not an inference from a tool name or an MCP annotation.
For example, an integration with two question tools can declare:

```toml
[servers.sessions]
transport = "http"
url = "http://localhost:3000/mcp"
idempotency_keys = { forward_question = "request_id", forward_priority_question = "request_id" }
```

A different tool can use its own argument, for example
`idempotency_keys = { enqueue_research = "operation_key" }`. OVH validates the
arguments, fills a missing key with its durable call ID, and stores them before
handoff. Recovery repeats the exact arguments using the original account.
When a voice or typed call gets no receipt, for example after an HTTP 503, the
model learns that the request is `dispatching`, that OVH repeats it and that it
must not send it again. The conversation shows the call as waiting for a reply.
The first repeat follows after five seconds, later ones up to a minute apart,
for at most 24 hours. After that the outcome is `unknown`.
Removing the declaration stops pending receipt recovery. Without it, an ambiguous
call remains unknown and is not sent again. An empty map disables this recovery.
Status checks for an acknowledged task do not require a replay guarantee.
Loading a catalog reports a configured tool missing from it, or a key argument
missing from its input schema, in the diagnostic log and in the server's entry of
`mcp_discover` under `warnings`.

## Words of the user

Open Voice Harness does not send the user's words with a tool call and does not
check them. A tool argument such as `text` comes from the model and carries no
authority to speak for the user. A receiving server that needs an approval reads
back the artifact, its version and its target to the user.

## Observed on 2026-12-12

| Client              | Protocol path                                                    | Tools listed | `notify`        | `ask`            |
| ------------------- | ---------------------------------------------------------------- | ------------ | --------------- | ---------------- |
| Claude Code 2.1.346 | `server/discover`, revision `2026-07-28`                         | yes          | durable message | durable question |
| Codex 0.174.0       | `initialize`, revision `2025-06-18`, `notifications/initialized` | yes          | durable message | durable question |

Before the compatibility change, Codex's `initialize` returned HTTP 400 with
`Missing or mismatched routing headers`. Claude already connected through July
discovery. `codex mcp list` only displays configured servers, so the proof also
starts `codex exec` against the local fake model to exercise a real connection.
Claude's `mcp list` performs discovery and tool listing before the print-mode run.

The probe emits JSON containing installed client versions, observed requests,
capabilities, result types and the number of durable messages. Successful runs
must contain `tools/call` for both tools from each client, and matching messages
owned by the authenticated sender. The integration suite separately proves
answer retrieval, sender isolation, invalid-token and Origin rejection, argument
validation, and preservation of July framing and Tasks behavior.

## Tasks observation

Neither tested client advertised `io.modelcontextprotocol/tasks`. Claude sent
`roots` and `elicitation` capabilities. Codex sent `elicitation` capabilities.
For both `notify` and `ask`, neither client sent task augmentation, and neither
called `tasks/get`. Both received `resultType: "complete"` and ordinary message
handles. The JSON observation includes these fields so a future version can be
checked again. This result describes the tested versions and configuration.
It does not establish that every mode of either client lacks Tasks support.

OVH's July Tasks path remains available to clients that advertise its extension
per request. The classic path does not promote initialization capabilities into
July task requests. Use `messages/get` to poll ordinary question handles.

## Limits and configuration sources

This proves client transport, discovery and tool execution with local fake
models. It does not prove a paid model chooses those tools, microphone capture,
spoken delivery, or autonomous handling of later task updates. The README shows
normal setup with tool approval prompts. Test-only approvals stay in temporary
configuration and do not change personal permissions.

Claude's [MCP configuration reference](https://code.claude.com/docs/en/mcp)
documents HTTP transport and `${VAR}` expansion in headers. The
[Codex configuration reference](https://developers.openai.com/codex/config-reference)
documents `bearer_token_env_var` and per-tool approvals. The installed CLIs'
`claude mcp add --help` and `codex mcp add --help` were also checked.

## External job proof

Run `bun run test:agent-clients` after `bun run build`. The separate
probe keeps the existing notify/ask proof intact. It starts the installed Claude
Code and Codex executables with isolated configuration, a token with explicit
job permission, a profile allowlist and a local ACP fixture. Both clients call
`agent_submit`, `agent_status` and `agent_result`. The probe checks the actual
MCP requests and the returned `Offline job result`, rather than only exit codes.
All model endpoints and the ACP worker are deterministic local fixtures. There
is no paid inference. The proxy never records Authorization headers.

The local model endpoint handles token-count requests separately from inference.
Those requests must not advance the tool-call sequence. The proxy holds only
result queries until the fixture finishes. This makes the result check deterministic
without delaying the submit response. This proxy wait is test coordination, not
OVH behavior. Queued work remains server-owned.

Claude is additionally run with `--input-format stream-json`, open input,
`CLAUDE_AUTO_BACKGROUND_TASKS=1` and `CLAUDE_CODE_MCP_AUTO_BACKGROUND_MS=2000`.
No SDK-generation or legacy-negotiation override is inherited. Telemetry and
error reporting are disabled, while the broad nonessential-traffic switch is
not set. The API endpoint and credentials are fixture values in the child
process, never personal configuration or a real provider account.

On 2026-12-12, Claude Code 2.1.346 and Codex 0.174.0 completed all three job
operations in this setup. Claude used July discovery but still advertised only
roots and elicitation, without the Tasks extension. Codex negotiated revision
2025-06-18. Neither returned an MCP Task or polled `tasks/get`. The emitted
`claudeTasks` value records this observation explicitly. This does not establish
that Claude lacks Tasks in authenticated interactive sessions. It establishes
that this isolated fake-provider probe did not activate them.

The [official Claude Code Tasks documentation](https://code.claude.com/docs/en/mcp#what-a-call-needs-to-become-an-mcp-task)
says a one-shot `claude -p` call cannot receive Tasks. It documents support from
2.1.304 for eligible terminal/SDK sessions on revision 2026-07-28, and requires
open stream-json input plus automatic background tasks for noninteractive
sessions. OVH accepts the extension only when the actual request advertises it.
The server integration tests separately prove agent Tasks, terminal results,
cooperative cancellation, polling and `notifications/tasks`. A native Tasks
exchange with an installed real CLI remains unproven under the no-paid-service
constraint. The ordinary job tools work with both tested clients.
