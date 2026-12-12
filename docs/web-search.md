# Built-in web search

The built-in task agent can search with any task model, including OpenRouter.
Search returns only titles, URLs and short snippets. Use `web_fetch` to retrieve
page content. Tool results, errors and denials cross the existing `ExternalEnvelope`
boundary. Every call passes `pre_tool` before reading a key or contacting a provider.
External agent harnesses retain their own search.

```toml
[profile.tools.search]
provider = "brave"
api_key = "secret:brave"
# secret_store inherits profile.secret_store, otherwise defaults to "bun".
# max_calls_per_session = 200
```

Store the key with `ovh secrets set brave` using your selected secret store.
Only the reference belongs in the profile. `env:BRAVE_API_KEY` is also supported.
There is no session search limit by default. This avoids stopping long research
unexpectedly while `pre_tool` continues to control every call. An explicit
`max_calls_per_session` counts permitted attempts, including provider failures,
across all tasks. Denied calls do not consume it. Attempts survive runtime restart
with the session. The event journal retains 30 days, so attempts older than the
retention window no longer count.

| Provider | Configuration                                                 | Result source                                                    |
| -------- | ------------------------------------------------------------- | ---------------------------------------------------------------- |
| Brave    | `provider = "brave"`, key reference                           | Web results and descriptions                                     |
| Tavily   | `provider = "tavily"`, key reference                          | Basic search snippets, no raw content or generated answer        |
| Exa      | `provider = "exa"`, key reference                             | Search highlights, no full text or summary                       |
| SearXNG  | `provider = "searxng"`, `base_url = "http://localhost:8888/"` | JSON search results, JSON output must be enabled on the instance |
| MCP      | `provider = "mcp"`, server and tool names below               | Structured results or a JSON text result                         |

`web_search` takes `query` and optional `count` (1 to 20, default 5).
It returns `{ provider, results: [{ title, url, snippet }] }`. Titles are capped
at 500 characters and snippets at 1000. Malformed result URLs are skipped.
Search API JSON responses are limited to 8 MiB by default. Set
`tools.search.response_bytes` to change this limit (up to 64 MiB). Authentication stays in the server.
HTTP redirects on search API requests are rejected. SearXNG may use a private
endpoint because it is explicitly configured, rather than supplied by a model.

## MCP search

Configure a server through the existing `mcp.toml` source system. Then select
its exact server and tool names:

```toml
[profile.tools.search]
provider = "mcp"
mcp_server = "searcher"
mcp_tool = "search"
mcp_query_argument = "query"
mcp_count_argument = "count"
```

The query argument defaults to `query`. Omit `mcp_count_argument` when the tool
has no count argument. The selected tool must return
`{ "results": [{ "title": "...", "url": "https://...", "snippet": "..." }] }`
in `structuredContent` or one JSON text content block. Extra fields are discarded.
MCP connection credentials stay in the existing MCP authentication system.
Both discovery and the qualified tool call retain their own `pre_tool` checks,
in addition to the `web_search` check. Disabled tools remain unavailable.
Imported executable servers retain the existing disclosure requirement.
No alternate provider is selected on failure.

## Voice search

Configure `profile.tools.search` to enable the local search tool in Client
and Responses delegation. The same tool is available to built-in agents.
If the profile has a `tools.enabled` allowlist, include `web_search`.

You can also offer OpenAI's hosted search to Responses delegation. Set
`search_backend = "openai-hosted"` under `profile.tools`, or add
`{ type = "web_search" }` to the adapter's `gptOptions.responses.hostedTools`.
Omit both settings to leave hosted search off. The local tool and the hosted
tool can be used in the same profile.

The [Live session reference](https://developers.openai.com/api/reference/resources/live/methods/create)
lists only the tool type for hosted `web_search` in this endpoint, checked
2026-12-12. Search settings such as the local provider and result limit belong
in `profile.tools.search`.

## Page domain rules

```toml
[profile.tools.web_fetch]
allowed_domains = ["example.org", "*.example.org"]
blocked_domains = ["private.example.org"]
```

Rules match hosts, without paths or ports. Exact rules match one host.
`*.example.org` matches subdomains, not `example.org` itself. Host matching ignores
case and a final dot. A deny rule wins. An omitted allowlist permits public hosts
as before. An empty allowlist permits none. Domain checks run before DNS and each
redirect. The existing public-address policy still blocks private page targets.
Search results do not authorize a subsequent fetch.

## Verification

The normal check uses fake credentials and fake provider responses. It covers
all five adapters, denied calls, concurrent session limits, page redirects,
the built-in model loop and GPT-Live transport declarations and dispatch.
Real provider probes are separate, explicitly authorized runs. No paid probe
runs as part of the test suite or delivery gate.

The optional driver is `tests/live/web-search-probe.ts`:

```sh
bun run test:web-search-live <cwd> <home> <profile> builtin <agent> <search-cost-upper-usd> <report.json> none
bun run test:web-search-live <cwd> <home> <profile> gpt-live <agent> <search-cost-upper-usd> <report.json> <question.pcm>
```

Both commands only validate configuration by default. They do not resolve keys,
contact providers or write a report. A separately approved paid run adds
`--execute` as the final argument. Use a fresh report path. The provider and
credential reference come from the selected profile, never a command-line key.
For GPT-Live, supply a short spoken search question as 24 kHz mono PCM16
little-endian audio, at most ten seconds.

The driver reserves the declared upper cost of one search first. OpenRouter
requires explicit `input_cost_per_token` and `output_cost_per_token` upper bounds
in the selected agent's model configuration. Before each model POST it reserves
UTF-8 request bytes plus 4096 input tokens for protocol overhead, and the full
requested output limit (at most 256 tokens). It refuses a request before transport
when total reservations would exceed USD 0.10. There are at most two model POSTs
and one search, with no retries. These reservations rely on the operator's declared
prices being valid upper bounds, including any provider surcharges.

GPT-Live reserves 60 seconds at the adapter's declared active rate and allows one
search and at most two observed Responses calls. It closes immediately after the
second call completes, on a further call, or at 60 seconds. This is a conservative
run budget, **not a hard USD 0.10 limit for server-side Responses**. The server
may start a further response before its event reaches the driver. Inspect actual
provider billing after the single run. No paid probe has been run for this change.
