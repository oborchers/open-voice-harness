import {
  operationTraceId,
  type CallerWord,
  type ForwardedAttachment,
  type JsonValue,
  type McpObservation,
} from '@ovh/core/contracts';

export const operationIdKey = 'io.github.oborchers.open-voice-harness/operationId';
export const conversationIdKey = 'io.github.oborchers.open-voice-harness/conversationId';
export const attachmentsKey = 'io.github.oborchers.open-voice-harness/attachments';
const callerWordsKey = 'io.github.oborchers.open-voice-harness/callerWords';
/** A server can echo a request in its error, so no excerpt is kept for one that holds words. */
export const carriesCallerWords = (body: unknown): boolean =>
  typeof body === 'string' && body.includes(`${JSON.stringify(callerWordsKey)}:[{`);
/** The protocol allows at most this many references. */
export const attachmentLimit = 10;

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
 * One trace ID per operation, computed from its ID and so the same after a restart and in the
 * OpenTelemetry export. One new span ID per request attempt.
 * Trace flags stay 00: nothing here samples or promises that the trace is recorded.
 */
export class DiagnosticContext {
  /** The conversation ID is the public conv_ ID of the conversation that owns the call. */
  attempt(
    operationId: string,
    conversationId?: string,
    attachments?: readonly ForwardedAttachment[],
    /** Set only for tools/call. An empty list is sent too: the user has said nothing. */
    callerWords?: readonly CallerWord[],
  ): DiagnosticAttempt {
    const traceId = operationTraceId(operationId) ?? hex(16);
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
        ...(callerWords ? { [callerWordsKey]: callerWords.map((entry) => ({ ...entry })) } : {}),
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
