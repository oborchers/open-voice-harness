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
Forward only the browser listener through the HTTPS proxy. Explicit
`server.api_scope = "public"` preserves the single listener and public HTTPS MCP
URL. See [the listener contract](runtime-contract.md#separate-local-api-listener).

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
