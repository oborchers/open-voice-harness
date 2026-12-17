import type { McpToolRequestMeta } from '@ovh/core/contracts';

export const operationIdKey = 'io.github.oborchers.open-voice-harness/operationId';
const operationLimit = 256;

export interface DiagnosticAttempt {
  traceId: string;
  spanId: string;
  /** Keys to merge into params._meta. Add further diagnostic keys here. */
  meta: Pick<McpToolRequestMeta, 'traceparent' | typeof operationIdKey>;
}

function hex(bytes: number): string {
  for (;;) {
    const value = Array.from(crypto.getRandomValues(new Uint8Array(bytes)), (byte) =>
      byte.toString(16).padStart(2, '0'),
    ).join('');
    if (/[1-9a-f]/.test(value)) return value;
  }
}

/**
 * One trace ID per operation while the process runs, one new span ID per request attempt.
 * A restart may begin a new trace. The operation ID stays the original call ID.
 * Trace flags stay 00: nothing here samples or promises that the trace is recorded.
 */
export class DiagnosticContext {
  private readonly traces = new Map<string, string>();
  attempt(operationId: string): DiagnosticAttempt {
    let traceId = this.traces.get(operationId);
    if (!traceId) {
      traceId = hex(16);
      if (this.traces.size >= operationLimit) this.traces.delete(this.traces.keys().next().value!);
      this.traces.set(operationId, traceId);
    }
    const spanId = hex(8);
    return {
      traceId,
      spanId,
      meta: { traceparent: `00-${traceId}-${spanId}-00`, [operationIdKey]: operationId },
    };
  }
}
