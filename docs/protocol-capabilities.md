# MCP and ACP capability matrix

## Outbound Model Context Protocol (MCP)

The Model Context Protocol revision 2025-11-25 references below were read on
2026-12-12. The client uses July `server/discover` or classic `initialize`
to read server capabilities. The integration uses no provider-specific model.

| Capability                    | Protocol offers                                                                 | OVH uses                                                                                                                                                                                                                      | Reason for any difference                                                                                                                                                                                                        |
| ----------------------------- | ------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Endpoint, model, transport    | [Standard transports][mcp-transport]                                            | Configured stdio executable or Streamable HTTP URL. Any server that negotiates a supported revision.                                                                                                                          | Model selection belongs to the remote server. Custom transport selectors return unavailable.                                                                                                                                     |
| Authorization                 | OAuth discovery, PKCE, client registration and refresh                          | The command line and browser share the grant store for configured Streamable HTTP servers. The browser uses a session-bound callback on the OVH origin.                                                                       | The provider must accept the browser callback URI. Use the command line for a provider that only accepts a separate loopback callback.                                                                                           |
| Tool discovery and validation | [Tool catalogs][mcp-tools] and [opaque pagination][mcp-pages]                   | Pages accumulate in the active catalog. Original schemas and descriptions remain available. Advertised `tools/list_changed` invalidates the catalog.                                                                          | Direct declarations use a bounded schema projection. Both invocation paths validate inputs and identify the advertised definition for approval.                                                                                  |
| Tool result                   | [Structured results and content blocks][mcp-tools]                              | Complete JSON inline or session-local pages through `mcp_result`.                                                                                                                                                             | The bounded buffer and 1 MiB protocol messages protect memory. The result can be read in pages above 64 KiB.                                                                                                                     |
| Resources                     | [Resource catalogs, templates, reads and optional subscriptions][mcp-resources] | Capability-gated paginated catalogs and reads. Subscribe and unsubscribe, with revision changes on advertised notifications.                                                                                                  | Client selects an explicit URI. The revision is a signal to reread a subscribed resource.                                                                                                                                        |
| Prompts                       | [Prompt catalogs and retrieval][mcp-prompts]                                    | Capability-gated pagination and named retrieval. List changes update the revision.                                                                                                                                            | Returned messages enter as external content.                                                                                                                                                                                     |
| Progress and cancellation     | [Progress][mcp-progress] and [configurable request timeouts][mcp-lifecycle]     | Increasing progress extends the request deadline. HTTP headers and chunks have an inactivity deadline. Zero disables both deadlines. User cancellation is request-scoped.                                                     | A server effect may finish after cancellation.                                                                                                                                                                                   |
| Stream continuity             | [HTTP session headers and event ID replay][mcp-transport]                       | Resume a resumable HTTP response stream with `Last-Event-ID`. A later call can open a new session after expiry.                                                                                                               | The client holds an unknown outcome after loss without an event ID or expiry. It does not replay the tool call. stdio has no session replay protocol.                                                                            |
| Sampling                      | [Client-side generation callback][mcp-sampling]                                 | No capability advertised.                                                                                                                                                                                                     | Gap: explicit model authorization, external content handling and user approval are needed for server-initiated generation.                                                                                                       |
| Diagnostic context            | [Request `_meta`][mcp-tasks]                                                    | Opt-in per server (`diagnostic_context`). `tools/call`, `tasks/get` and `tasks/cancel` carry `traceparent`, the original call ID and the public conversation ID, over Streamable HTTP and stdio, for Tasks and classic calls. | A server that ignores the keys loses nothing. The keys prove no remote execution.                                                                                                                                                |
| Tasks                         | [July Tasks extension][mcp-tasks]                                               | Voice tool calls negotiate Tasks over Streamable HTTP and stdio. Receipts return immediately and the journal resumes `tasks/get` and supports `tasks/cancel`.                                                                 | Client-side sampling, elicitation and roots are not advertised. An `input_required` task remains visible and can be cancelled. Typed and agent-tool invocations use immediate results because they have no voice delivery owner. |

Loopback conformance exercises the actual protocol messages in
[MCP capability fixtures](../tests/integration/mcp-capabilities.test.ts) and
[tool routing fixtures](../tests/integration/mcp.test.ts). The
[Tasks fixtures](../tests/integration/mcp-client-tasks.test.ts) exercise
the receipt, polling, restart recovery, cancellation and expiry.

## Inbound remote MCP authorization

The [MCP authorization specification, revision 2026-07-28][mcp-auth] was
checked on 2026-12-12. This capability applies to the advertised HTTPS `/mcp`
endpoint for every configured model. The same OAuth access token can authorize
the [listed REST operations](runtime-contract.md#remote-oauth-for-rest-and-mcp).

| Capability              | OVH uses                                                                                              | Reason for any difference                                                                                                                    |
| ----------------------- | ----------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| Transport and discovery | Streamable HTTP, protected resource metadata, authorization server metadata and the bearer challenge. | Remote access starts disabled. The loopback API keeps the existing personal bearer tokens.                                                   |
| Client registration     | Dynamic Client Registration with configured HTTPS and native loopback redirects.                      | Client ID Metadata Documents would add outbound document fetching. This flow uses registered client metadata.                                |
| Authorization           | Authorization Code with S256 PKCE, RFC 9207 issuer identification and session-bound OIDC consent.     | OAuth clients receive a harness grant. OpenID Connect supplies identity.                                                                     |
| Client authentication   | Public clients and `client_secret_post` through the official MCP SDK.                                 | The SDK router supports these token authentication methods.                                                                                  |
| Token use               | A short-lived access token for the public MCP resource, refresh rotation and revocation.              | The configured public MCP service is the single audience. It rejects a different resource.                                                   |
| Agent operations        | Explicit message and agent job operations with sender ownership across MCP and REST.                  | Submission requires an operator grant. Configured HTTP tools, internal agent events and browser operations are outside the public OAuth API. |

The [loopback integration test](../tests/integration/remote-oauth.test.ts) uses
the actual server endpoints and a local OIDC provider. Live Claude and ChatGPT
connector verification belongs to the tunnel test.

[mcp-auth]: https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization

## Agent Client Protocol (ACP) v1

ACP v1 sources below were read on 2026-12-12. The harness negotiates
`protocolVersion: 1` on the configured executable's stdio endpoint. Model IDs
come from that agent's session catalog. The loopback peer exercises the wire
messages through a real child process and the task tools, REST, and MCP.

| Capability                 | Protocol offers                                                    | OVH uses                                                                                                                                                                                                                                                                               | Reason for any difference                                                                                                                                                                                                                                                                                                  |
| -------------------------- | ------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Session settings           | [Configuration options][acp-config] and [session modes][acp-modes] | Profile choices use advertised model, mode, and option IDs. Selects can be flat or grouped. Boolean values use their typed request. Setter results and option notifications refresh the catalog. An agent that advertises a dedicated model or mode list can use its dedicated setter. | Omitted choices leave the agent's defaults in place. Explicit unavailable values fail before the prompt. Active turns have no caller-controlled setting changes. The profile controls the agent's oversight settings.                                                                                                      |
| Load and resume            | [Session loading and resuming][acp-session]                        | An explicit follow-up uses the stored reference of a settled task with the same owner, agent and conversation. `loadSession` enables `session/load` with history replay. A peer that advertises only `sessionCapabilities.resume` uses `session/resume`.                               | Replay has its own phase and never becomes the new answer. Missing capability, a missing or expired session, and other load rejection fail before the new prompt. Once a delivered prompt's outcome is uncertain, it stays `unknown`.                                                                                      |
| Start, cancel and capacity | [Prompt lifecycle][acp-prompt], local process admission            | Start waits for readiness, failure, or cancellation. A positive `startTimeoutMs` sets a deadline from admission. Four runtime process slots and two per agent protect local memory and CPU. Queues have no default size limit.                                                         | Explicit zero disables each optional limit. Processes closing their stdio still occupy a slot. One prompt runs at a time in each resumed session.                                                                                                                                                                          |
| Response blocks            | [Content blocks][acp-content]                                      | The task stream keeps text, image, audio, resource links and embedded text or binary resources in wire order. Agent message text also feeds the spoken report.                                                                                                                         | Resource and terminal references remain data. The harness does not dereference them or grant filesystem or terminal capabilities.                                                                                                                                                                                          |
| Activity and results       | [Plans][acp-plan] and [tool calls][acp-tools]                      | `agent_result` with `view: "acp"` pages setup, replay, and turn records from durable storage, including thought chunks, complete plans and tool updates with structured and raw fields.                                                                                                | The short status remains bounded. A 4,194,304-character stdio line limit protects the runtime from oversized child frames. ACP peers can stream separate updates and use resource references for large content. Pages remain available for the life of the task. Replayed and live updates share identical stored content. |

[ACP session conformance](../tests/integration/acp-session.test.ts) covers
settings, explicit resume, failed loads, loss, complete blocks and activity,
and retained pages after restart. [Pool conformance](../tests/integration/acp-pool.test.ts)
and [admission tests](../tests/unit/acp-pool.test.ts) cover capacity and cancellation.

[mcp-transport]: https://modelcontextprotocol.io/specification/2025-11-25/basic/transports
[mcp-tools]: https://modelcontextprotocol.io/specification/2025-11-25/server/tools
[mcp-pages]: https://modelcontextprotocol.io/specification/2025-11-25/server/utilities/pagination
[mcp-resources]: https://modelcontextprotocol.io/specification/2025-11-25/server/resources
[mcp-prompts]: https://modelcontextprotocol.io/specification/2025-11-25/server/prompts
[mcp-progress]: https://modelcontextprotocol.io/specification/2025-11-25/basic/utilities/progress
[mcp-lifecycle]: https://modelcontextprotocol.io/specification/2025-11-25/basic/lifecycle
[mcp-sampling]: https://modelcontextprotocol.io/specification/2025-11-25/client/sampling
[mcp-tasks]: https://github.com/modelcontextprotocol/ext-tasks/blob/main/specification/2026-07-28/tasks.md
[acp-session]: https://agentclientprotocol.com/protocol/v1/session-setup
[acp-config]: https://agentclientprotocol.com/protocol/v1/session-config-options
[acp-content]: https://agentclientprotocol.com/protocol/v1/content
[acp-plan]: https://agentclientprotocol.com/protocol/v1/agent-plan
[acp-modes]: https://agentclientprotocol.com/protocol/v1/session-modes
[acp-prompt]: https://agentclientprotocol.com/protocol/v1/prompt-turn
[acp-tools]: https://agentclientprotocol.com/protocol/v1/tool-calls

### Pi through pi-acp

The Pi profile uses the Agent Client Protocol (ACP) v1 endpoint over standard
input and output of `pi-acp@0.0.36`. The adapter starts the installed Pi in
[remote procedure call mode][pi-rpc]. Pi selects its own configured provider and model
unless the profile selects a model advertised by the adapter. See the
[pinned adapter source and documentation][pi-adapter].

| Capability                       | Pi through pi-acp                                                                                                                                                                                                                                                             |
| -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Start, status, result and cancel | Standard ACP session creation, prompt, streamed updates and cancellation. OVH exposes these through its agent tools.                                                                                                                                                          |
| Model, thinking and resume       | The adapter advertises available session settings and `loadSession`. OVH can apply explicit settings and load a settled session with `resume_task_id`. Omit settings to use Pi defaults.                                                                                      |
| Questions and approvals          | The adapter forwards extension choice and confirmation dialogs as ACP permission requests. The adapter cancels extension text entry and editor dialogs. Custom terminal dialogs require Pi's interactive terminal. Pi's native tools can run without requesting OVH approval. |
| Tools and context                | Pi reads files and runs tools locally. The adapter lacks ACP filesystem and terminal delegation. MCP server declarations sent via ACP are not connected by the adapter. Configure those servers in Pi.                                                                        |
| Follow-ups                       | Use an explicit follow-up after the turn settles. The adapter's experimental mid-turn steering method is outside OVH's ACP support.                                                                                                                                           |

[pi-adapter]: https://github.com/svkozak/pi-acp/tree/0f7cafcf761949d6b9a5d2d8e9a4d90a279066f1
[pi-rpc]: https://github.com/earendil-works/pi/blob/v1.9.0/packages/coding-agent/docs/rpc.md
