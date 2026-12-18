import type { ForwardedAttachment, JsonValue, McpObservation } from '@ovh/core/contracts';

export const operationIdKey = 'io.github.oborchers.open-voice-harness/operationId';
export const conversationIdKey = 'io.github.oborchers.open-voice-harness/conversationId';
export const attachmentsKey = 'io.github.oborchers.open-voice-harness/attachments';
/** The protocol allows at most this many references. */
export const attachmentLimit = 10;
const operationLimit = 256;

export interface DiagnosticAttempt {
  traceId: string;
  spanId: string;
  /** Observation fields that tie a local record to this request attempt. */
  evidence(
    method: NonNullable<McpObservation['method']>,
  ): Pick<McpObservation, 'method' | 'traceId' | 'spanId'>;
  /** Keys to merge into params._meta. Add further diagnostic keys here. */
  meta: Record<string, JsonValue>;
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
  /** The conversation ID is the public conv_ ID of the conversation that owns the call. */
  attempt(
    operationId: string,
    conversationId?: string,
    attachments?: readonly ForwardedAttachment[],
  ): DiagnosticAttempt {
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
      evidence: (method) => ({ method, traceId, spanId }),
      meta: {
        traceparent: `00-${traceId}-${spanId}-00`,
        [operationIdKey]: operationId,
        ...(conversationId ? { [conversationIdKey]: conversationId } : {}),
        ...(attachments?.length
          ? { [attachmentsKey]: attachments.slice(-attachmentLimit).map((entry) => ({ ...entry })) }
          : {}),
      },
    };
  }
}

export function jsonObject(value: JsonValue | undefined): Record<string, JsonValue> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

/** Merge the optional request metadata. Returns the params unchanged when there is none. */
export function withMeta<T extends object>(
  params: T,
  ...sources: (Record<string, JsonValue> | undefined)[]
) {
  const meta = Object.assign({}, ...sources) as Record<string, JsonValue>;
  return Object.keys(meta).length ? { ...params, _meta: meta } : params;
}

/** Fields that tie one observation to its call and, when enabled, to its request attempt. */
export function correlation(
  method: NonNullable<McpObservation['method']>,
  callId?: string,
  attempt?: DiagnosticAttempt,
): Pick<McpObservation, 'callId' | 'method' | 'traceId' | 'spanId'> {
  return { ...(callId ? { callId } : {}), ...attempt?.evidence(method) };
}
