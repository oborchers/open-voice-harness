# Local MCP connection evidence

`ovh report` and `ovh report --json` retain `mcp.observation` events in the
owning conversation's timeline, including periods without voice output. Each
observation has a timestamp, configured server name, transport, previous and
current cached state, phase and observed reason. Observed exceptions carry a fixed error class and an
HTTP or protocol code when available. Failed HTTP exchanges also record `httpMethod`,
`rpcMethod` for a JSON-RPC request, `sessionIdHash` when a session header was sent,
and `responseExcerpt` with at most 300 characters after credential redaction.
Diagnostic reading stops after 4096 bytes or 100 milliseconds, whichever comes first.
Closure alone has neither.

| Observation                                                | Evidence                                                                                                                                                                                                                                                          |
| ---------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `connect / connecting`                                     | A new connection negotiation started.                                                                                                                                                                                                                             |
| `connect / connected`                                      | Negotiation completed, including a new negotiation after loss.                                                                                                                                                                                                    |
| `transport / session_expired`                              | HTTP 404 on an established session, which leaves the client idle. A discovery 404 alone is not session expiry.                                                                                                                                                    |
| `transport / connection_closed`                            | The SDK reported connection closure.                                                                                                                                                                                                                              |
| `server_unreachable`                                       | A refused connection, failed name lookup or failed TLS handshake. The request was not sent.                                                                                                                                                                       |
| `auth_required`, `timeout`, `unknown`                      | Authentication failure, observed timeout, or an unclassified failure.                                                                                                                                                                                             |
| `catalog_requested`, `catalog_received`, `catalog_changed` | An actual tools/list request, its response, or a server notification.                                                                                                                                                                                             |
| `call / dispatch_started`                                  | The adapter handed a call to the SDK. It has no remote delivery proof yet.                                                                                                                                                                                        |
| `call / response_received`                                 | The SDK returned a response. This alone does not establish a successful tool outcome.                                                                                                                                                                             |
| `task / dispatch_started`, `task / response_received`      | A status check, a cancel or the repeat of a call after a lost receipt (`method` tells which), only for servers with `diagnostic_context`. Same limits as the call rows. See [MCP clients](mcp-clients.md#correlate-a-tool-call-with-the-other-sides-observation). |
| `shutdown / client_closed`                                 | The local owner closed the client. The cached state is not a new connectivity claim.                                                                                                                                                                              |

A settings status check (the settings page, a saved-connection check) opens its
own short-lived client. Its observations carry `origin: "probe"` and join the
log of the active conversation, so a probe is never mistaken for a reconnect of
the conversation's own connection. A probe starts from `idle`, ends with
`shutdown / client_closed`, and never makes a report FAIL. Without an active
conversation the evidence is dropped. `ovh mcp list` has no conversation and
stays unlogged.

Status reads and cached catalogs do not create connection attempts. A successful
read can show activity on an existing connection, but only completed negotiation
records a new connection. An error notification that leaves the cached state
unchanged is an observation, not an asserted connection loss. The timestamp is
when the failure was observed locally, not proof of the exact network loss time.

`toolFailures` lists individual failures, including unknown outcomes. MCP call
observations carry the local invocation ID, never the remote session ID. The
report joins that ID to the terminal tool event. Concurrent calls never inherit
the last server's delivery state. Missing evidence stays unknown. Pre-dispatch
login refusal, local backoff, and missing routes with a known client are
`not_sent` when an observation establishes it. Other early validation errors
without observations stay unknown. A failure after
dispatch remains `unknown` unless a response was observed or an HTTP 404 directly
rejected the POST carrying an established session ID. That rejection proves the
action was not dispatched in the expired session. Never repeat an action
merely to discover an unknown outcome. `dispatch_started` is the handoff to the
SDK, not a network receipt. Even a local SDK failure after handoff stays unknown.

Blocked or uncertain MCP actions and observed connection state failures make the
report FAIL, even with healthy audio. Initial idle-to-unavailable or needs-auth
observations are information until an action is blocked. A normal tool error and
a user cancellation remain informational.
Individual failures outside MCP are visible without delivery claims. The existing
repeated-tool-failure rule still applies. Later recovery remains visible and does
not erase the earlier failure. An expired session keeps its direct tools visible. The next authorized call
recovers the catalog internally and checks the approved definition and account
before dispatch. A direct session-rejection HTTP 404 permits one retry in the
same invocation after recovery. Another rejection stops with `not_sent`. A GET
404, a dropped accepted response, HTTP 400 or HTTP 503 never proves that an
in-flight action was not delivered and never permits its replay. An expired
session is not an outage. The client reads as `idle`, and the next operation
opens a new session without a pause. A catalog or context read that the expired
session rejected or cut off returns `failed` and may be repeated.
A new session that cannot be opened reads as `unavailable` or `needs auth`.
That quiet client stays so until another operation attempts connection. The
report lists such a failed attempt like a first connection, so it turns FAIL
only when an action is blocked.
Older logs without observations cannot reconstruct the missing cause or dispatch.

These events never record request bodies, successful results, endpoints, headers,
raw remote session identifiers, credentials or exception messages. HTTP error
responses may quote request content, so their excerpts are external diagnostic
material. The session hash supports correlation without retaining the header. The observer is optional and
cannot change transport behavior. This adds no external monitoring. The deterministic proof uses only a synthetic loopback peer:

```sh
bun run build
bun test tests/integration/mcp-diagnostics.test.ts
```

## Historical HTTP 400 evidence

DR-1701 (MCP-Sitzung zu verbundenen Servern läuft ab und verzögert jeden Auftrag)
was observed in the test call on 2026-12-18. The client recorded HTTP 400, an
exception and then HTTP 404 for the same configured server. For example, events
150379, 150380 and 150388 occurred at 20:16:44.614, 20:16:44.615 and
20:16:45.659 UTC. A successful tasks/get response at 20:15:55.155 UTC does not
support a normal 30-minute idle timeout for the cached client. The old events
retain no session identity, so they cannot prove whether both requests used the
same server-side session.

The exact historical HTTP 400 cause is no longer provable. Those events contain
neither the HTTP method nor the response text, and the counterpart retained no
access logs, error logs or spans. They do not establish whether the response
came from the server or an intermediary. Session expiry does not establish
which component caused the preceding HTTP 400. The new HTTP exchange evidence
makes that distinction inspectable on the next occurrence.

The loopback regression tests cover expiry during a call, idle-stream expiry,
bounded retries, changed definitions and unknown outcomes without paid services:

```sh
bun test tests/integration/mcp-session-expiry.test.ts tests/integration/mcp-recovery.test.ts
```
