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
export function telemetryExporter(
  config: TelemetryConfig,
  secrets: SecretOptions,
  ports: { fetch?: typeof fetch; diagnostic?: (value: string) => void; deadlineMs?: number } = {},
) {
  const endpoint = telemetryEndpoint(config);
  const queue: Entry[] = [];
  const counts = { exported: 0, dropped: 0, failed: 0, rejected: 0 };
  let queuedBytes = 0;
  let active: AbortController | undefined;
  let inFlightBytes = 0;
  let closed = false;
  let scheduled = false;
  let dirty = false;
  let credentials: Promise<Headers> | undefined;
  const diagnostic = ports.diagnostic ?? ((value: string) => console.warn(value));
  const report = () => {
    if (!dirty) return;
    dirty = false;
    diagnostic(`OVH telemetry losses ${JSON.stringify(counts)}`);
  };
  const timer = endpoint ? setInterval(report, 1000) : undefined;
  timer?.unref();
  function schedule() {
    if (scheduled || active || closed || !endpoint || !queue.length) return;
    scheduled = true;
    queueMicrotask(() => {
      scheduled = false;
      void send();
    });
  }
  function take() {
    const signal = queue[0]!.signal;
    const batch: object[] = [];
    let bytes = 1024;
    while (queue[0]?.signal === signal && batch.length < telemetryLimits.batchRecords) {
      const next = queue[0]!;
      if (bytes + next.bytes > telemetryLimits.batchBytes) break;
      queue.shift();
      queuedBytes -= next.bytes;
      bytes += next.bytes;
      batch.push(next.record);
    }
    return { signal, batch, body: telemetryBatch(signal, batch) };
  }
  async function send() {
    if (closed || active || !queue.length) return;
    const { signal, batch, body } = take();
    const controller = new AbortController();
    active = controller;
    inFlightBytes = new TextEncoder().encode(body).length;
    const timeout = setTimeout(
      () => controller.abort(),
      ports.deadlineMs ?? telemetryLimits.deadlineMs,
    );
    try {
      credentials ??= telemetryHeaders(config, secrets);
      const headers = await abortableCredentials(credentials, controller.signal);
      controller.signal.throwIfAborted();
      const response = await (ports.fetch ?? fetch)(`${endpoint}/v1/${signal}`, {
        method: 'POST',
        headers,
        body,
        signal: controller.signal,
        redirect: 'manual',
      });
      const rejected = await readResponse(response, signal, batch.length);
      counts.rejected += rejected;
      counts.exported += batch.length - rejected;
      dirty ||= rejected > 0;
    } catch {
      counts.failed += batch.length;
      dirty = true;
    } finally {
      clearTimeout(timeout);
      active = undefined;
      inFlightBytes = 0;
      if (closed) report();
      schedule();
    }
  }
  return {
    offer(signal: TelemetrySignal, record: object) {
      if (!endpoint || closed) return;
      const bytes = new TextEncoder().encode(JSON.stringify(record)).length;
      if (
        bytes > telemetryLimits.batchBytes - 1024 ||
        queue.length >= telemetryLimits.queuedRecords ||
        queuedBytes + bytes > telemetryLimits.queuedBytes
      ) {
        counts.dropped++;
        dirty = true;
        return;
      }
      queue.push({ signal, record, bytes });
      queuedBytes += bytes;
      schedule();
    },
    loss() {
      counts.dropped++;
      dirty = true;
    },
    snapshot() {
      return {
        ...counts,
        queuedRecords: queue.length,
        queuedBytes,
        inFlight: active ? 1 : 0,
        inFlightBytes,
      };
    },
    close() {
      if (closed) return;
      closed = true;
      if (timer) clearInterval(timer);
      counts.dropped += queue.length;
      dirty ||= queue.length > 0;
      queue.length = 0;
      queuedBytes = 0;
      active?.abort();
      report();
    },
  };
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
