import type { TelemetryConfig } from '@ovh/core/contracts';
import { secretStore, type SecretOptions } from './secrets';
import { telemetryBatch, telemetryRejected, type TelemetrySignal } from './telemetry-wire';

export const telemetryLimits = {
  queuedRecords: 256,
  queuedBytes: 256 * 1024,
  batchRecords: 32,
  batchBytes: 32 * 1024,
  responseBytes: 4096,
  deadlineMs: 2000,
} as const;

export function telemetryEndpoint(config: TelemetryConfig): string | undefined {
  if (config.enabled !== true) return;
  try {
    const url = new URL(config.endpoint ?? '');
    const local = ['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname);
    if (
      (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) ||
      url.username ||
      url.password ||
      url.search ||
      url.hash
    )
      throw new Error();
    return url.href.replace(/\/$/, '');
  } catch {
    throw new Error(
      'Telemetry requires an HTTPS OTLP base URL, or loopback HTTP, without credentials, query or fragment',
    );
  }
}

type Entry = { signal: TelemetrySignal; record: object; bytes: number };
interface ExportPorts {
  fetch?: typeof fetch;
  diagnostic?: (value: string) => void;
  deadlineMs?: number;
  credentialBackoffMs?: number;
  now?: () => number;
}
export function telemetryExporter(
  config: TelemetryConfig,
  secrets: SecretOptions,
  ports: ExportPorts = {},
): Pick<TelemetryExporter, 'offer' | 'loss' | 'snapshot' | 'close'> {
  return new TelemetryExporter(config, secrets, ports);
}

class TelemetryExporter {
  private readonly endpoint: string | undefined;
  private readonly queue: Entry[] = [];
  private readonly counts = { exported: 0, dropped: 0, failed: 0, rejected: 0 };
  private lastFailure: { signal: TelemetrySignal; cause: string } | undefined;
  private queuedBytes = 0;
  private active: AbortController | undefined;
  private inFlightBytes = 0;
  private closed = false;
  private scheduled = false;
  private dirty = false;
  private credentials: Promise<Headers> | undefined;
  private credentialRetryAt = 0;
  private readonly timer: ReturnType<typeof setInterval> | undefined;
  constructor(
    private readonly config: TelemetryConfig,
    private readonly secrets: SecretOptions,
    private readonly ports: ExportPorts,
  ) {
    this.endpoint = telemetryEndpoint(config);
    this.timer = this.endpoint ? setInterval(() => this.report(), 1000) : undefined;
    this.timer?.unref();
  }
  private report() {
    if (!this.dirty) return;
    this.dirty = false;
    const diagnostic = this.ports.diagnostic ?? ((value: string) => console.warn(value));
    diagnostic(
      `OVH telemetry losses ${JSON.stringify({ ...this.counts, lastFailure: this.lastFailure })}`,
    );
  }
  private schedule() {
    if (this.scheduled || this.active || this.closed || !this.endpoint || !this.queue.length)
      return;
    this.scheduled = true;
    queueMicrotask(() => {
      this.scheduled = false;
      void this.send();
    });
  }
  private take() {
    const signal = this.queue[0]!.signal;
    const batch: object[] = [];
    let bytes = 1024;
    while (this.queue[0]?.signal === signal && batch.length < telemetryLimits.batchRecords) {
      const next = this.queue[0];
      if (bytes + next.bytes > telemetryLimits.batchBytes) break;
      this.queue.shift();
      this.queuedBytes -= next.bytes;
      bytes += next.bytes;
      batch.push(next.record);
    }
    return { signal, batch, body: telemetryBatch(signal, batch) };
  }
  private async send() {
    if (this.closed || this.active || !this.queue.length) return;
    const { signal, batch, body } = this.take();
    const controller = new AbortController();
    this.active = controller;
    this.inFlightBytes = new TextEncoder().encode(body).length;
    const timeout = setTimeout(
      () => controller.abort(),
      this.ports.deadlineMs ?? telemetryLimits.deadlineMs,
    );
    let cause = 'credentials';
    try {
      const headers = await abortableCredentials(this.headers(), controller.signal);
      controller.signal.throwIfAborted();
      cause = 'network';
      const response = await (this.ports.fetch ?? fetch)(`${this.endpoint}/v1/${signal}`, {
        method: 'POST',
        headers,
        body,
        signal: controller.signal,
        redirect: 'manual',
      });
      cause = response.status === 200 ? 'invalid_response' : `http_${response.status}`;
      const rejected = await readResponse(response, signal, batch.length);
      this.counts.rejected += rejected;
      this.counts.exported += batch.length - rejected;
      this.dirty ||= rejected > 0;
    } catch {
      this.lastFailure = {
        signal,
        cause: controller.signal.aborted ? (this.closed ? 'shutdown' : 'deadline') : cause,
      };
      this.counts.failed += batch.length;
      this.dirty = true;
    } finally {
      clearTimeout(timeout);
      this.active = undefined;
      this.inFlightBytes = 0;
      if (this.closed) this.report();
      this.schedule();
    }
  }
  private now() {
    return (this.ports.now ?? Date.now)();
  }
  private headers() {
    if (this.now() < this.credentialRetryAt)
      return Promise.reject(new Error('Telemetry credential cooldown'));
    this.credentials ??= telemetryHeaders(this.config, this.secrets).catch(() => {
      this.credentials = undefined;
      this.credentialRetryAt = this.now() + (this.ports.credentialBackoffMs ?? 1000);
      throw new Error('Telemetry credential unavailable');
    });
    return this.credentials;
  }
  offer(signal: TelemetrySignal, record: object) {
    if (!this.endpoint || this.closed) return;
    const bytes = new TextEncoder().encode(JSON.stringify(record)).length;
    if (
      bytes > telemetryLimits.batchBytes - 1024 ||
      this.queue.length >= telemetryLimits.queuedRecords ||
      this.queuedBytes + bytes > telemetryLimits.queuedBytes
    ) {
      this.loss();
      return;
    }
    this.queue.push({ signal, record, bytes });
    this.queuedBytes += bytes;
    this.schedule();
  }
  loss() {
    this.counts.dropped++;
    this.dirty = true;
  }
  snapshot() {
    return {
      ...this.counts,
      queuedRecords: this.queue.length,
      queuedBytes: this.queuedBytes,
      inFlight: this.active ? 1 : 0,
      inFlightBytes: this.inFlightBytes,
    };
  }
  close() {
    if (this.closed) return;
    this.closed = true;
    if (this.timer) clearInterval(this.timer);
    this.counts.dropped += this.queue.length;
    this.dirty ||= this.queue.length > 0;
    this.queue.length = 0;
    this.queuedBytes = 0;
    this.active?.abort();
    this.report();
  }
}

async function abortableCredentials(credentials: Promise<Headers>, signal: AbortSignal) {
  let abort = () => {};
  const cancelled = new Promise<never>((_resolve, reject) => {
    abort = () => reject(new Error('Telemetry stopped'));
    signal.addEventListener('abort', abort, { once: true });
  });
  try {
    signal.throwIfAborted();
    return await Promise.race([credentials, cancelled]);
  } finally {
    signal.removeEventListener('abort', abort);
  }
}

async function telemetryHeaders(config: TelemetryConfig, options: SecretOptions) {
  const headers = new Headers({ 'content-type': 'application/json' });
  if (config.authorization) {
    const { store, name } = config.authorization;
    const value = await secretStore(store, options).get(name);
    if (!value || value.length > 8192) throw new Error('Telemetry credential unavailable');
    headers.set('authorization', value);
  }
  return headers;
}

async function readResponse(response: Response, signal: TelemetrySignal, count: number) {
  if (response.status !== 200) {
    await response.body?.cancel();
    throw new Error('Telemetry export failed');
  }
  const reader = response.body?.getReader();
  if (!reader) return 0;
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.length;
      if (length > telemetryLimits.responseBytes) throw new Error('Telemetry response too large');
      chunks.push(value);
    }
  } finally {
    await reader.cancel();
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  const text = new TextDecoder().decode(bytes);
  return text ? telemetryRejected(JSON.parse(text), signal, count) : 0;
}
