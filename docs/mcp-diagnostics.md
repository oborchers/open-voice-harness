# Local MCP connection evidence

`ovh report` and `ovh report --json` retain `mcp.observation` events in the
owning conversation's timeline, including periods without voice output. Each
observation has a timestamp, configured server name, transport, previous and
current cached state, phase and observed reason. Observed exceptions carry a fixed error class and an
HTTP or protocol code when available. Closure alone has neither.

| Observation                                                | Evidence                                                                                                                                                                                                                                                          |
| ---------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `connect / connecting`                                     | A new connection negotiation started.                                                                                                                                                                                                                             |
| `connect / connected`                                      | Negotiation completed, including a new negotiation after loss.                                                                                                                                                                                                    |
| `transport / session_expired`                              | HTTP 404 on an established session. A discovery 404 alone is not session expiry.                                                                                                                                                                                  |
| `transport / connection_closed`                            | The SDK reported connection closure.                                                                                                                                                                                                                              |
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
dispatch remains `unknown` unless a response was observed. Never repeat an action
merely to discover an unknown outcome. `dispatch_started` is the handoff to the
SDK, not a network receipt. Even a local SDK failure after handoff stays unknown.

Blocked or uncertain MCP actions and observed connection state failures make the
report FAIL, even with healthy audio. Initial idle-to-unavailable or needs-auth
observations are information until an action is blocked. A normal tool error and
a user cancellation remain informational.
Individual failures outside MCP are visible without delivery claims. The existing
repeated-tool-failure rule still applies. Later recovery remains visible and does
not erase the earlier failure. This patch does not initiate recovery. A quiet,
unavailable client stays unavailable until another operation attempts connection.
Older logs without observations cannot reconstruct the missing cause or dispatch.

These events contain no tool arguments, results, endpoints, headers, remote session
identifiers, credentials or exception messages. The observer is optional and
cannot change transport behavior. This adds no reconnect policy and no external
monitoring. The deterministic proof uses only a synthetic loopback peer:

```sh
bun run build
bun test tests/integration/mcp-diagnostics.test.ts
```
