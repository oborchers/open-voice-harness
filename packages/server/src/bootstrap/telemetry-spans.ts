import type { TelemetrySpan } from '../platform/telemetry-wire';

export interface SpanFacts {
  traceId: string;
  spanId: string;
  name: string;
  startMs: number;
  endMs: number;
  attributes: Record<string, string>;
  startObserved: boolean;
  durationMs?: number | undefined;
  failed: boolean;
}

const nanos = (ms: number) => String(BigInt(Math.trunc(ms)) * 1_000_000n);

export function telemetrySpan(facts: SpanFacts): TelemetrySpan {
  const { attributes, durationMs, startMs } = facts;
  return {
    traceId: facts.traceId,
    spanId: facts.spanId,
    name: facts.name,
    kind: 1,
    startTimeUnixNano: nanos(startMs),
    endTimeUnixNano: nanos(Math.max(startMs, facts.endMs)),
    attributes: [
      ...Object.entries(attributes).map(([key, stringValue]) => ({ key, value: { stringValue } })),
      { key: 'ovh.tool.start_observed', value: { boolValue: facts.startObserved } },
      ...(durationMs === undefined
        ? []
        : [{ key: 'ovh.tool.execution_duration_ms', value: { doubleValue: durationMs } }]),
    ],
    status: { code: facts.failed ? 2 : 0 },
  };
}
