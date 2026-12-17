/** The deliberately small OTLP/HTTP JSON surface used by the manual exporter. */
export type TelemetrySignal = 'traces' | 'logs' | 'metrics';
type TelemetryAttribute = {
  key: string;
  value: { stringValue: string } | { boolValue: boolean } | { doubleValue: number };
};
export interface TelemetrySpan {
  traceId: string;
  spanId: string;
  name: string;
  kind: number;
  startTimeUnixNano: string;
  endTimeUnixNano: string;
  attributes: TelemetryAttribute[];
  status: { code: number };
}

const fields = {
  traces: ['resourceSpans', 'scopeSpans', 'spans'],
  logs: ['resourceLogs', 'scopeLogs', 'logRecords'],
  metrics: ['resourceMetrics', 'scopeMetrics', 'metrics'],
} as const;

export function telemetryBatch(signal: TelemetrySignal, records: readonly object[]): string {
  const [resource, scope, items] = fields[signal];
  return JSON.stringify({
    [resource]: [
      {
        resource: {
          attributes: [{ key: 'service.name', value: { stringValue: 'open-voice-harness' } }],
        },
        [scope]: [{ scope: { name: 'ovh.tools' }, [items]: records }],
      },
    ],
  });
}

/** Do not read or forward the receiver's diagnostic message. */
export function telemetryRejected(value: unknown, signal: TelemetrySignal, count: number): number {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('Invalid OTLP response');
  const partial = (value as Record<string, unknown>)['partialSuccess'];
  if (partial === undefined) return 0;
  if (!partial || typeof partial !== 'object' || Array.isArray(partial))
    throw new Error('Invalid OTLP partial success');
  const field = {
    traces: 'rejectedSpans',
    logs: 'rejectedLogRecords',
    metrics: 'rejectedDataPoints',
  };
  const rejected = (partial as Record<string, unknown>)[field[signal]] ?? 0;
  if (typeof rejected !== 'string' && typeof rejected !== 'number')
    throw new Error('Invalid OTLP rejection count');
  if (!/^[0-9]+$/.test(String(rejected))) throw new Error('Invalid OTLP rejection count');
  const result = Number(rejected);
  if (!Number.isSafeInteger(result) || result > count)
    throw new Error('Invalid OTLP rejection count');
  return result;
}
