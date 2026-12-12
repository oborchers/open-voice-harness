# Declarative HTTP tools

Copy `profile.toml` to `<OVH_HOME>/profiles/rest/profile.toml`, then launch
`ovh --profile rest`. The example uses the fake voice adapter and the public
GitHub REST API. Choose your usual live adapter to call it by voice. No API key
or MCP server is needed for this example. Calls are subject to GitHub's rate limits.

The `read_public_repository` tool accepts `owner` and `repository`. Its definition
is available to voice and the builtin agent loop. External agents connected to
OVH's authenticated `/mcp` endpoint can discover and call it as well. Other
builtin tools, such as `bash`, are not exported by this bridge.

## Declarations

Put declarations directly in `profile.tools.http`, or save one JSON declaration
per file in `<OVH_HOME>/tools/*.json`. Trusted projects can also use
`<cwd>/.ovh/tools/*.json`. Files load in filename order, and duplicate names fail
startup. `profile.tools.http_directory` selects one directory instead of the two
default directories. Relative paths resolve from the working directory. An
explicit directory receives the project security checks.

Fields are `name`, `description`, `parameters` (an object JSON Schema), `method`,
`url`, optional `headers`, optional JSON `body`, `allow_private_network`, and
`allow_redirects`. A tool name must be unique across the full registry.

Use `{argument}` placeholders for top-level arguments. URL placeholders encode
one component and cannot change the URL origin. Dot-segment argument values
`.` and `..` are rejected in all URL placeholders. Header placeholders reject line
breaks. Body templates recursively replace values. A value consisting only of a
placeholder preserves the argument's JSON type. GET and HEAD cannot have a body.
The canonical schema validates every call. The live provider catalog supports
its existing strict JSON Schema subset. Unsupported live schemas remain usable
by builtin agents and external MCP clients.

## Credentials and approvals

Use a structured header for credentials. This fragment belongs to a declaration:

```toml
headers = { Authorization = { secret = "secret:github", prefix = "Bearer " } }
```

Store the credential first with `ovh secrets set github` and the selected
`profile.secret_store`. Do not put credential values in declaration files, URLs,
bodies, or arguments. Literal Authorization, Cookie, and API-Key headers are
rejected. Normal headers such as Accept may contain literal text.

Project declarations cannot use a user's key or reach private networks unless
user-owned configuration approves the exact origin. Put approvals in the global
configuration or its global profile, not in repository configuration:

```toml
[profile.tools]
http_private_origins = ["http://127.0.0.1:8080"]
http_redirect_origins = ["https://api.github.com"]

[profile.tools.http_secret_origins]
"secret:github" = ["https://api.github.com"]
```

Project redirects also require `http_redirect_origins` for the declared origin.
The declarations themselves must still set `allow_private_network = true` when
needed. Project configuration cannot grant itself access by adding these lists.
Origin means scheme, hostname, and port, with no path or trailing slash.
Project-owned inline declarations receive the same checks as project files.

Every request passes the effect gate, including argument validation, journal,
and the existing pre-tool hook. Hooks see the method and read/write classification
alongside the original arguments. Denial prevents both key lookup and network
access. A hook's allow decision is the existing approval mechanism. This feature
does not create a separate spoken approval dialog.

GET, HEAD, and OPTIONS are classified as reads. POST, PUT, PATCH, and DELETE are
writes. Both classes have the `gated` effect guarantee because OVH controls the
execution path. A remote server can still give a read method side effects.

## Network and response limits

Only HTTP(S) URLs without embedded credentials are accepted. Private addresses
are blocked by default. Every request and redirect checks DNS addresses and
connects to one checked address, retaining the original Host and TLS name.
Redirects require `allow_redirects = true`. Private network access applies only
to the original declared origin, even when redirects are enabled. Requests with any configured headers
or a body cannot follow a redirect to another origin. Write methods follow only
307 and 308 redirects, preserving method and body. There are no automatic retries.

The example shows the default profile values. They control timeout,
page characters, response bytes, stored bytes, redirect count, and result lifetime. Values are
positive and can be raised in the profile. A response or storage limit produces
an explicit error. An HTTP error status retains its body for inspection.

Each completed response returns `resultId`, `output`, `outputTruncated`, `total`,
and `nextOffset`. Call `http_result` with `result_id`, `offset`, and optional
`length` to continue until `nextOffset` is null. A null offset means zero, and a
null length uses the profile default. Length is capped at `http_page_chars`.
Offsets count UTF-16 units without splitting a Unicode code point. Reading a
saved page never repeats the HTTP request. All results are external content,
not model instructions. Reflected credential values are replaced with `[secret]`.

Complete response text is stored in a private temporary directory beneath
`<OVH_HOME>/state`. Results expire after `http_result_ttl_ms` (default 3600000, one hour). Storage
pressure evicts the least recently read result. Expired and evicted result IDs
produce an explicit error. Closing the runtime removes its response files. Results do not survive restart. A response larger than the total storage capacity is rejected. MCP results also belong to the
authenticated principal that made the call. A different principal cannot read
them. A crashed runtime may leave its private response directory behind.

For external MCP callers, use a unique `Idempotency-Key` HTTP header for each
logical call. Retrying that key under the same authenticated principal returns
the journalled result. New calls without a key get a fresh correlation, even
when their JSON-RPC request IDs repeat. Interrupted effects with unknown outcomes
are not replayed automatically.
