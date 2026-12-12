# MCP and ACP capability matrix

## Outbound Model Context Protocol (MCP)

The Model Context Protocol revision 2025-11-25 references below were read on
2026-12-12. The client negotiates the revision and the server's capabilities at
initialization. The integration uses no provider-specific model.

| Capability | Protocol offers | OVH uses | Reason for any difference |
| --- | --- | --- | --- |
| Endpoint, model, transport | [Standard transports][mcp-transport] | Configured stdio executable or Streamable HTTP URL. Any server that negotiates a supported revision. | Model selection belongs to the remote server. Custom transport selectors return unavailable. |
| Tool discovery and validation | [Tool catalogs][mcp-tools] and [opaque pagination][mcp-pages] | Pages accumulate in the active catalog. Original schemas and descriptions remain available. Advertised `tools/list_changed` invalidates the catalog. | Direct declarations use a bounded schema projection. Both invocation paths validate inputs and identify the advertised definition for approval. |
| Tool result | [Structured results and content blocks][mcp-tools] | Complete JSON inline or session-local pages through `mcp_result`. | The bounded buffer and 1 MiB protocol messages protect memory. The result can be read in pages above 64 KiB. |
| Resources | [Resource catalogs, templates, reads and optional subscriptions][mcp-resources] | Capability-gated paginated catalogs and reads. Subscribe and unsubscribe, with revision changes on advertised notifications. | Client selects an explicit URI. The revision is a signal to reread a subscribed resource. |
| Prompts | [Prompt catalogs and retrieval][mcp-prompts] | Capability-gated pagination and named retrieval. List changes update the revision. | Returned messages enter as external content. |
| Progress and cancellation | [Progress][mcp-progress] and [configurable request timeouts][mcp-lifecycle] | Increasing progress extends the request deadline. HTTP headers and chunks have an inactivity deadline. Zero disables both deadlines. User cancellation is request-scoped. | A server effect may finish after cancellation. |
| Stream continuity | [HTTP session headers and event ID replay][mcp-transport] | Resume a resumable HTTP response stream with `Last-Event-ID`. A later call can open a new session after expiry. | The client holds an unknown outcome after loss without an event ID or expiry. It does not replay the tool call. stdio has no session replay protocol. |
| Sampling | [Client-side generation callback][mcp-sampling] | No capability advertised. | Gap: explicit model authorization, external content handling and user approval are needed for server-initiated generation. |
| Tasks | [Experimental task augmentation][mcp-tasks] | No outbound task augmentation. | Gap: durable task handles, polling, cancellation and pending effect reconciliation need a separate client path. |

Loopback conformance exercises the actual protocol messages in
[MCP capability fixtures](../tests/integration/mcp-capabilities.test.ts) and
[tool routing fixtures](../tests/integration/mcp.test.ts).

## Agent Client Protocol (ACP) v1

ACP v1 sources below were read on 2026-12-12. Configured ACP executables connect
through stdio. The selected model is agent-specific.

| Capability | Protocol offers | OVH uses | Reason for any difference |
| --- | --- | --- | --- |
| Session settings | [Session configuration][acp-config] and [session setup][acp-session] | An agent starts with its launch configuration. | Gap: DR-1266 (ACP-Anbindung des Open Voice Harness voll nutzen: Sitzungsoptionen, Wiederaufnahme, Inhaltsblöcke, Aktivität und Prozessgrenzen). |
| Session reuse and start | [Session loading and resuming][acp-session] | A fresh process per task, with a default start timeout. | Gap: DR-1266 (ACP-Anbindung des Open Voice Harness voll nutzen: Sitzungsoptionen, Wiederaufnahme, Inhaltsblöcke, Aktivität und Prozessgrenzen). |
| Response and activity | [Content blocks][acp-content] and [agent plans][acp-plan] | Text projection and bounded activity previews. | Gap: DR-1266 (ACP-Anbindung des Open Voice Harness voll nutzen: Sitzungsoptionen, Wiederaufnahme, Inhaltsblöcke, Aktivität und Prozessgrenzen). |
| Process and queue capacity | Local scheduling around ACP sessions | Profile and runtime defaults. | Gap: DR-1266 (ACP-Anbindung des Open Voice Harness voll nutzen: Sitzungsoptionen, Wiederaufnahme, Inhaltsblöcke, Aktivität und Prozessgrenzen). |

[mcp-transport]: https://modelcontextprotocol.io/specification/2025-11-25/basic/transports
[mcp-tools]: https://modelcontextprotocol.io/specification/2025-11-25/server/tools
[mcp-pages]: https://modelcontextprotocol.io/specification/2025-11-25/server/utilities/pagination
[mcp-resources]: https://modelcontextprotocol.io/specification/2025-11-25/server/resources
[mcp-prompts]: https://modelcontextprotocol.io/specification/2025-11-25/server/prompts
[mcp-progress]: https://modelcontextprotocol.io/specification/2025-11-25/basic/utilities/progress
[mcp-lifecycle]: https://modelcontextprotocol.io/specification/2025-11-25/basic/lifecycle
[mcp-sampling]: https://modelcontextprotocol.io/specification/2025-11-25/client/sampling
[mcp-tasks]: https://modelcontextprotocol.io/specification/2025-11-25/basic/utilities/tasks
[acp-session]: https://agentclientprotocol.com/protocol/v1/session-setup
[acp-config]: https://agentclientprotocol.com/protocol/v1/session-config-options
[acp-content]: https://agentclientprotocol.com/protocol/v1/content
[acp-plan]: https://agentclientprotocol.com/protocol/v1/agent-plan
