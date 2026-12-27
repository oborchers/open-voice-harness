# Optional telemetry

OVH can export the path of each tool call and agent task as OpenTelemetry
spans over OTLP/HTTP JSON, from the server. It is off by default. Ambient `OTEL_*` variables do not
activate or configure it. There are no browser exporters, resource detectors,
paid probes or automatic instrumentation.

Configure the existing OVH configuration file, then restart the server:

```toml
[server.telemetry]
enabled = true
endpoint = "http://127.0.0.1:4318"

# Optional reference to the complete Authorization header, never its value.
[server.telemetry.authorization]
store = "env"
name = "OVH_TELEMETRY_AUTHORIZATION"
```

Use HTTPS for non-loopback receivers. The base URL has no credentials, query
or fragment. The exporter appends `/v1/traces`. Redirects are rejected. The
credential uses the existing secret-store adapters, independently of agent
authentication. It is resolved once per server lifetime. Restart after rotation.
Set `enabled = false` or remove the section to disable export, then restart.
No listener or network work is installed when disabled.
Each configuration layer replaces the complete `server.telemetry` block.
A new endpoint therefore inherits neither activation nor authorization from
another layer. Repeat the explicit activation and credential reference when
changing targets. An empty block also disables export.

## What one trace holds

Search the receiver for `ovh.operation.id`, the durable `call_` ID of the
work. A task that no tool call submitted, such as one of the REST API, uses its
own `task_` ID. The trace ID is computed from that ID. The spans of a result
that arrives after hangup or a restart are therefore in the same trace, and an
MCP server with [diagnostic context](mcp-clients.md#correlate-a-tool-call-with-the-other-sides-observation)
receives the same trace ID in `traceparent`.

Each span carries `ovh.stage`, the stage of [`ovh trace`](runtime-contract.md#trace-of-a-piece-of-work)
that it belongs to.

| Span                                                                                                                                    | Meaning                                                                                                                              |
| --------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `tool.requested`, `tool.running`, `tool.waiting_input`                                                                                  | The model asked for the tool, it started, it waits for approval.                                                                     |
| `tool.succeeded`, `tool.failed`, `tool.denied`, `tool.cancelled`, `tool.unknown`, `tool.unavailable`, `tool.timeout`, `tool.needs_auth` | The stored end of a call.                                                                                                            |
| `tool.accepted`                                                                                                                         | A server answered with a task handle. This is the receipt, not the end. Such a call has no `tool.succeeded`.                         |
| `mcp.dispatch`                                                                                                                          | One request to an MCP server, with the span ID that the server received. `ovh.mcp.delivery` is `responded`, `unknown` or `not_sent`. |
| `task.submitted`, `task.running`, `task.input_required`                                                                                 | A local agent task, or a remote task that asks for input.                                                                            |
| `task.completed`, `task.failed`, `task.cancelled`, `task.expired`, `task.unknown`                                                       | The end of a task. `ovh.task.kind` is `agent` or `external`.                                                                         |
| `message.queued`, `delivery.attempted`, `delivery.interrupted`                                                                          | The notice or question about the work, and each attempt to hand it to a call.                                                        |
| `result.handed_over`, `result.handoff_failed`                                                                                           | The silent context of a late result, a local handoff only.                                                                           |
| `result.sent`, `result.held`, `result.offered`, `result.dropped`                                                                        | What became of a tool result on its way to the voice model.                                                                          |
| `delivery.handed_to_page`, `model.accepted`                                                                                             | Handed to the browser page, or acknowledged by the model. Gemini Live reports no acknowledgment.                                     |
| `result.fetched`                                                                                                                        | A later call returned this content. `ovh.fetch.operation.id` names that call.                                                        |

Status polls of a remote task are not exported, only changes of its state.
Every span describes a committed local observation. It does not prove remote
execution or human playback. A denial may finish without a running span.
Cancellation and unknown outcomes remain distinct.

A span that ends a call or a task begins at the request when this process saw
it, with `ovh.tool.start_observed=true`. An agent task's end begins at the time
it was created. Otherwise the span is a point in time. Every time is from the
clock of this server, never from another system. Execution duration, when
available, is also reported as `ovh.tool.execution_duration_ms`.

Spans carry IDs, fixed words, times and durations only. They never carry tool
arguments, results, prompts, transcript text, task or message titles, tool or
server names, error messages, headers, device IDs or audio. A tool name outside
the built-in allowlist becomes `external`. Only the explicit `typed` scope
becomes `text`. HTTP and built-in task paths remain distinct. Other scopes stay
unknown. Timeout, unavailability and required authentication retain their
specific terminal reason and have an error status. User cancellation, policy
denial and unknown outcomes remain separate from errors.

There is one post-commit listener per Store, across conversations and calls.
The listener only projects and queues small records. Export runs in a later
microtask. Shutdown removes the listener, discards pending records and aborts
the current request without waiting. There is no disk spool or retry.

Limits per process:

| Resource                                 | Bound                                         |
| ---------------------------------------- | --------------------------------------------- |
| Requests across traces, logs and metrics | 1                                             |
| Queued records                           | 256                                           |
| Queued encoded record bytes              | 256 KiB                                       |
| Batch                                    | 32 records, at most 32 KiB including envelope |
| Response read                            | 4 KiB                                         |
| Request including credential resolution  | 2 seconds                                     |
| Remembered operation correlations        | 256                                           |
| Remembered exported steps                | 4096                                          |

Queue overflow, oversize records, failed batches, partial rejection and lost
unfinished correlations are counted locally. `OVH telemetry losses` in the
existing process log reports cumulative counters at most once per second,
and on shutdown when counters changed. Exporter diagnostics never enter the
Store or export queue. Failed credential resolution can be attempted for a
new batch after a one-second cooldown. Failed batches are never retried. A
hanging resolution remains single-flight, even after an export deadline.
Losses are possible even when the receiver succeeds. A process crash loses
queued records and in-memory counters. A later update of a record, such as a
delivered notice, does not export the end of a task again. After a restart, an
unfinished agent task can name a step such as `task.running` again. Calls, audio, production metrics and structured error
logs are not exported.

## Adapter decision

The [official JavaScript exporter guide](https://opentelemetry.io/docs/languages/js/exporters/)
describes manual exporters for traces, logs and metrics. The reviewed packages
on 2026-12-17 were `@opentelemetry/exporter-{trace,logs,metrics}-otlp-http`
0.303.0, with API 1.10.0, SDK trace/logs/metrics 3.2.0 and resources 3.2.0.
Their Apache-2.0 license is compatible. No SDK package is added to production.

An isolated synthetic Bun 1.4.5 executable compiled all three exporters and
successfully sent one JSON request to each signal endpoint. Compilation alone
therefore does not justify rejecting them. No resource detectors or global
provider registration were used. A second executable probe returned HTTP 503
with `Retry-After: 0`. Despite `concurrencyLimit: 1`, each signal made six
requests. The source `otlp-exporter-base` 0.303.0
`dist/platform/node/otlp-http-export-delegate.mjs` unconditionally wraps the
HTTP transport in `createRetryingTransport`. Its public manual exporter options
provide no no-retry switch. Independent signal pipelines also do not provide
one shared concurrency or byte budget. The transport does bound responses to
4 MiB, but that exceeds this slice's chosen bound.

The mandatory no-retry check failed. The planned fallback is therefore a
small OTLP/HTTP JSON adapter with one shared queue and explicit limits.
Synthetic conformance fixtures cover the envelopes and partial-success
responses for all three signals, so later slices can reuse this transport.
Integration tests use a deterministic loopback collector, and executable
tests exercise the compiled distribution. CI requires no installed collector.
The implementation was also checked against a real isolated collector with
synthetic data only; see the pull request validation evidence.
