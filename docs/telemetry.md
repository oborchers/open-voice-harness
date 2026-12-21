# Optional tool telemetry

DR-1573 (Werkzeugaufrufe optional an OpenTelemetry melden) adds server-side
OTLP/HTTP JSON export. It is off by default. Ambient `OTEL_*` variables do not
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

Search the receiver for `ovh.operation.id`, the original durable `call_` ID.
For example, a typed tool request that fails produces `tool.requested`,
`tool.running` and `tool.failed` spans with that ID. A terminal span includes
the observed request-to-outcome duration in its timestamps. Execution duration,
when available, is also reported as `ovh.tool.execution_duration_ms`.
Every exported phase describes a committed local observation. It does not
prove remote dispatch, acceptance, execution or human playback. A denial may
finish without a running phase. Cancellation and unknown outcomes remain distinct.

The explicit projection exports only operational IDs, fixed phase names,
bounded tool classes, input mode, timestamps, duration and persistence evidence.
It never copies tool arguments, results, prompts, transcript text, arbitrary
tool/server names, error messages, headers, device IDs or audio. A tool name
outside the built-in allowlist becomes `external`. A phase without an observed
request has `ovh.tool.start_observed=false`, with no invented duration or parent.
Only the explicit `typed` scope becomes `text`. HTTP and built-in task paths
remain distinct. Other scopes stay unknown. Timeout, unavailability and required
authentication retain their specific terminal reason and have an error status.
User cancellation, policy denial and unknown outcomes remain separate from errors.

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

Queue overflow, oversize records, failed batches, partial rejection and lost
unfinished correlations are counted locally. `OVH telemetry losses` in the
existing process log reports cumulative counters at most once per second,
and on shutdown when counters changed. Exporter diagnostics never enter the
Store or export queue. Failed credential resolution can be attempted for a
new batch after a one-second cooldown. Failed batches are never retried. A
hanging resolution remains single-flight, even after an export deadline.
Losses are possible even when the receiver succeeds. A process crash loses
queued records and in-memory counters. Restart can start a new trace for the
same operation ID. This first slice exports tool spans only. External tasks,
cross-process propagation, model/audio delivery, production metrics and
structured error logs belong to the subsequent planned slices.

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
