# Local MCP connection evidence

`ovh report` and `ovh report --json` retain `mcp.observation` events in the
owning conversation's timeline, including periods without voice output. Each
observation has a timestamp, configured server name, transport, previous and
current cached state, phase and observed reason. Failures also carry a fixed
error class and an HTTP or protocol code when available.

| Observation | Evidence |
| --- | --- |
| `connect / connecting` | A new connection negotiation started. |
| `connect / connected` | Negotiation completed, including a new negotiation after loss. |
| `transport / session_expired` | HTTP 404 on an established session. A discovery 404 alone is not session expiry. |
| `transport / connection_closed` | The SDK reported connection closure. |
| `auth_required`, `timeout`, `unknown` | Authentication failure, observed timeout, or an unclassified failure. |
| `catalog_requested`, `catalog_received`, `catalog_changed` | An actual tools/list request, its response, or a server notification. |
| `call / dispatch_started` | The adapter handed a call to the SDK. It has no remote delivery proof yet. |
| `call / response_received` | The SDK returned a response. This alone does not establish a successful tool outcome. |
| `shutdown / client_closed` | The local owner closed the client. The cached state is not a new connectivity claim. |

Status reads and cached catalogs do not create connection attempts. A successful
read can show activity on an existing connection, but only completed negotiation
records a new connection. An error notification that leaves the cached state
unchanged is an observation, not an asserted connection loss. The timestamp is
when the failure was observed locally, not proof of the exact network loss time.

`toolFailures` lists individual failures, including unknown outcomes. An
unavailable `mcp_call` is `not_sent`, because this wrapper returns unavailable
before dispatch. Other terminal statuses alone are `unknown` delivery evidence.
The report groups failures by server when the requested qualified name identifies
it. It does not guess the server from an opaque hashed name. A call observation
can establish `not_sent`, `unknown` after dispatch, or `responded`. Never repeat
an action merely to discover an unknown outcome.

A single failed or unknown tool call makes the report FAIL, even with healthy
audio. Connection state changes to unavailable or needs auth also produce a
finding. Later recovery remains visible and does not erase the earlier failure.
Older logs without these observations cannot reconstruct the missing cause.

These events contain no tool arguments, results, endpoints, headers, session
identifiers, credentials or exception messages. The observer is optional and
cannot change transport behavior. This adds no reconnect policy and no external
monitoring. The deterministic proof uses only a synthetic loopback peer:

```sh
bun run build
bun test tests/integration/mcp-diagnostics.test.ts
```
