import type { JsonValue, PendingInput, Request as ApprovalRequest, SessionId } from '../contracts';

/** A request before anyone runs it: no call, callback or timer yet. */
export function openRecord(sessionId: SessionId, input: PendingInput): ApprovalRequest {
  return {
    id: input.requestId,
    sessionId,
    kind: input.kind,
    state: 'open',
    data: JSON.parse(JSON.stringify({ input, answer: null, forward_failed: false })) as JsonValue,
  };
}
