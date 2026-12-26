# Approval mode

The default is `profile.approvals.mode = "ask"`. Set it to `"auto"` in a trusted
profile to start with automatic approvals. A server setting overrides
the profile after the first explicit change. The setting is stored in SQLite
per canonical working folder. All conversations and agent backends in that
folder share it, including background tasks. Restart preserves the setting.

## Built-in tools

Ask first opens a single-use approval for `bash`, `write`, `edit`, `web_fetch`
and locally dispatched `web_search` in calls, typed conversations and built-in
agent tasks. Commands can change local or remote state.
File tools change file contents. Local web tools transmit a URL or search query
to another service. File reads (`read`, `glob`, `grep`) and saved-result reads
run without an approval. Ask first does not cover provider-hosted web search.

The browser shows the pending command or tool arguments. During a call, the
voice reads the same request and waits for your response. If you maintain an
explicit `profile.tools.enabled` list, include `answer` for spoken answers.
You can answer from an authorized browser. The typed model has no tools for
answering requests. It prepares a confirmation and points to it in the app. Each approval applies to the exact arguments shown for one
call. An invocation without an interactive question channel is denied in Ask
first mode.

The live model receives an approval-required receipt so it can continue the call.
The journal keeps the effect waiting for input until the answer. An allowed
call enters the execution queue and still passes the configured `pre_tool`
hooks. Independent voice tools can run while an approval waits. Live progress
and detachment timers start only after the effect starts running. The journal
keeps the result. Live callers hear it through the conversation back-channel.
A denial or interruption before execution leaves the effect unperformed.

Auto mode runs newly requested built-in tools through the usual hooks
without opening a question. Any built-in request already waiting still needs
an answer.

## Browser and REST contract

`GET /v1/settings/approvals` returns `{"mode":"ask"}` or `{"mode":"auto"}`.
`PUT /v1/settings/approvals` accepts exactly the same shape. It saves the value
and immediately applies it to new requests and already open agent permissions.
The existing Host, Origin and authentication rules apply. OIDC browser sessions
can read and write this route without a bearer token. Enabling `auto` requires
a same-origin browser request without an Authorization header: either a
loopback browser in unauthenticated mode or an authenticated OIDC browser.
Agent sender tokens may read the mode and set `ask`, but cannot enable `auto`.
The same browser rule applies to HTTP answers that confirm a prepared mode switch. A browser should show the
current mode continuously, with a clear marker when automatic approval is on.

Listen on `/v1/events` for `approvals.mode_changed`. Its normal event envelope
contains `data: {mode, previous, folder}` (`ApprovalModeChanged` in the generated
contracts). Each existing conversation in the folder receives an event, so a
browser stream scoped to the selected conversation also sees changes made by
another conversation. Read the setting on initial connection and after a replay
reset. The effective configuration reports the profile default, while the
settings endpoint reports the current runtime value.

Switching back to `ask` does not retract permission answers already in flight.
It applies from the next request. Existing task/session scope grants retain
their established lifetime in `ask`.

## Voice and audit

For a built-in tool, spoken approval requires an assistant transcript after
the request and a newer user voice transcript. The server checks their order
and leaves interpretation to the voice model. A brief acknowledgment such as
“mhm” can satisfy the speech check. Use the browser to approve an exact action
without relying on spoken interpretation.

The `approval_mode` tool takes `{"mode":"get"}`, `{"mode":"ask"}` or
`{"mode":"auto"}`. `auto` prepares a confirmation request and returns its full
question and exact answer options. Read the question aloud, wait for an explicit
yes, then answer through `answer`. The server rejects a voice-tool
confirmation until an assistant voice transcript follows the request and a newer
user transcript with `hearing: received` follows that readback.
A confirmation expires after 60 seconds. Only `confirm-auto` activates the mode.
This question is internal and never automatically allowed. `ask` switches back
directly. Questions and labels come from profile strings
`approval_auto_question`, `approval_auto_confirm` and `approval_auto_decline`.
English defaults and a German example are included.

For agent permissions, automatic mode answers with the agent's
`allow_once` option. Questions, forms, cancellation
confirmations and mode confirmations still need an answer. A peer without an
`allow_once` option remains pending.

Before forwarding an allowed agent permission, OVH runs the existing `pre_tool`
hooks. The hook receives the request ID, session ID, `agent:<source>`, working
folder, tool name (or ACP kind) and raw tool arguments. A denial selects
`reject_once` or cancels when that option is absent. OVH tools continue through
the existing effect gate in either mode. External agent effect guarantees are
unchanged.

Every automatic grant produces `request.auto_allowed` in the event journal and
a silent transcript entry with `kind: "input_request"`, its request ID and task
ID when present. Its text uses `approval_auto_transcript`, including source and
question. A denied request produces `request.denied` and no automatic-grant entry.
These entries do not trigger attention or enter spoken conversation history.

OVH keeps ACP peers in their normal permission flow. The current adapter has no
`session/set_mode` integration. Activating a peer's bypass mode could suppress
permission requests before OVH can apply hooks or audit them. OVH-side handling
therefore applies equally to `acp` and external request events.

Offline verification uses real ACP subprocess peers, local HTTP and SSE, mode
persistence, voice-tool confirmation, hook denials and a switch back while a hook
is in flight. No paid model or audio service is required. The coordinator owns
the listening check with the user after merge.

In `auth.mode = "none"`, a local process can forge the Origin header. This is the
same residual risk as every loopback browser route. Use OIDC when this boundary
needs an authenticated browser identity.
