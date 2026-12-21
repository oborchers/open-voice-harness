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

## Session answers in a voice call

When Open Voice Harness calls a tool on a server that advertises MCP Tasks,
the server can acknowledge the call with a task handle and publish the answer
through `tasks/get`. Open Voice Harness sends the answer to the conversation
that asked the question. The reply is delivered as readable text from the server,
with compact structured content as a fallback. Use `mcp_tasks` in that conversation to see outstanding
requests. Supply a call ID to `mcp_tasks` to look up its state, the bounded result
text and the saved result, or to `mcp_task_cancel` to request cancellation. Ask first
requires approval for cancellation.

The voice model does not poll. When the task was started in the call that is still
running, the final outcome enters the model's context as soon as it is known, in the
form of a synchronous tool result with its source and the mark for external content.
Receiving it starts no model response. While that context holds the outcome, the queued message announces it with a short hint, not
the text again, at the next pause, so nobody has to ask first. If the provider cannot take the
silent context, the message speaks the full text. `mcp_tasks` is the fallback.
A new provider connection in the same call receives the outcome again, once. Outcomes
after hangup or in another conversation keep the message path only.

When upgrading a deployment that used the linked reply bridge, enable
`mcp_tasks` and `mcp_task_cancel` in its explicit voice tool list. Open Voice
Harness ignores the old `auth.reply_bridge_token_id` setting during startup
and reports it in the runtime log and `ovh doctor`. The runtime drops the old
question table. Previously delivered answers remain in the conversation. Send any
unanswered questions again through Tasks.

## Announce a task receipt

A task receipt can carry a short spoken acknowledgement in `_meta.announcement`.
Any MCP server can set it, for example `{ "_meta": { "announcement": "Question sent." } }`.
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

| Key                                                     | Value                                                                                                                                                 |
| ------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `traceparent`                                           | W3C Trace Context, version `00`, trace flags `00`. A new span ID for every request attempt.                                                           |
| `io.github.oborchers.open-voice-harness/operationId`    | The original `call_` ID. It stays the same for every status check and for a cancel, also after a restart.                                             |
| `io.github.oborchers.open-voice-harness/conversationId` | The public `conv_` ID of the conversation that owns the call. No title and no text. It is the same for `tools/call`, every status check and a cancel. |

OVH sets the conversation ID itself; the model never supplies it. A call
started from a conversation that is not the selected one carries that
conversation's ID, not the selected one's. The ID lets the other side link back
to the conversation, for example as `https://<host>/c/<conversationId>`.
Status checks and a cancel carry it too, because the task belongs to the
conversation that started it and a late result must find its way back to that
conversation. The key is sent only with `diagnostic_context = true`.

`tools/call` also carries one more key. It is a list of references, never file
content:

| Key                                                  | Value                                                                                                                                                                                                                                       |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `io.github.oborchers.open-voice-harness/attachments` | The attachments the user sent during the current voice call, or since the last model answer outside a voice call, oldest first, at most 10. Each entry is `{id, name, mediaType, size, path}`. The name is cut to its first 200 characters. |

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

The trace ID is stable for one operation while the process runs, for up to 256
recent operations. An attempt is one handoff to the protocol SDK, so an SDK
retry of the same request after an OAuth refresh keeps its span ID. A repeat of
a call after a lost receipt is a new attempt with a new span ID and the same
operation ID. If two calls resolve to the same remote task, status checks use
the journal entry that was kept, with its own call ID. A restart can
begin a new trace, but the operation ID stays the original call ID. A
`request_id` argument is never used as the operation ID. Keys that are not
enabled for a server are never sent. The keys and `ovh/userTranscript` can
appear together and are independent of each other.

With the switch on, each of these requests also records a local
`mcp.observation` with its `method`, `traceId`, `spanId` and `callId`
(phase `call` for the first request, `task` for a status check or cancel).
The `dispatch_started` and `response_received` reasons keep their meaning:
handoff to the SDK, and a response seen. Neither proves that the other side
ran the work. Compare the span ID with the other side's own record to see which
side holds the last evidence. A server that does not read the keys can ignore
them. OVH exports its own tool spans (`docs/telemetry.md`) under a separate
trace ID; join them by operation ID, not by trace ID.

Status checks run at the interval the server asks for, so a long task on an
enabled server records two observations for each check. Leave the switch off
when that volume matters.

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
Removing the declaration stops pending receipt recovery. Without it, an ambiguous
call remains unknown and is not sent again. An empty map disables this recovery.
Status checks for an acknowledged task do not require a replay guarantee.
Discovery reports a configured tool missing from the completed catalog, or a key
argument missing from its input schema, in the diagnostic log and in `mcp_list`
under `warnings`. Tools on later catalog pages are checked when those pages arrive.

## Verify the user's words on inbound voice tool calls

Set `transcript_proof = true` in the receiving server's table in `mcp.toml` to
receive `params._meta["ovh/userTranscript"]` on calls from the conversation model.
The switch defaults to off for every server. The proof carries the session ID,
the Open Voice Harness `call_` ID, and the UTC request time (`requestedAt`).
The lower bound (`sinceSequence`) is the latest model transcript contribution
from an earlier response or round. A preamble in the same response does not
move the lower bound. Before the first such contribution in a call, the
sequence is null and the window starts at the beginning of that call.
`since` continues to carry the timestamp of the lower bound.

The proof contains the original user entries (`id`, `sequence`, `time`,
`text`). Every entry's time is at or before `requestedAt`. Tools invoked by
the text model for a typed message receive a proof too. Outside a voice call
it contains only typed entries. A retry preserves the original proof.

If there are more than 64 entries or any entry exceeds 4,096 UTF-8 bytes, the
proof has `overflow: true`, `none: false`, and an empty `entries` array.
`references` then carries every entry's `id` and `sequence`. Fetch those IDs
in batches of at most 64 to obtain their original text and time.

On a trusted connection from Open Voice Harness, verify the proof using
[the local transcript route](runtime-contract.md#user-transcript-verification).
Send the session ID and `callId` with a local bearer that has
`transcript:verify`. Compare the attached proof with the record in the response.
Use the recorded `since`, `sinceSequence`, `requestedAt`, and entry lists for
verification. If the proof contains references, request their IDs separately as
described above. Accept only `user` and `typed` entries and require times at or
before `requestedAt`. When `sinceSequence` is set, require every entry's
`sequence` to be greater than that value.

Missing metadata, `none: true`, or a failed verification provides no user
statement. Tool arguments such as `text` come from the model and carry no
authority to speak for the user.

Speaker echo can appear in the input transcript as user speech. A late speech
recognition fragment can arrive during the next request's window. Treat typed
entries as user statements only in authenticated deployments or with
`server.api_scope = "local"`. The verification grant covers the whole serving workspace.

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
