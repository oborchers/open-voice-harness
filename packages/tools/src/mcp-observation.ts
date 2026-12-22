import { McpBackoff, authError, failureReason, rejectedSessionRequest } from './mcp-client-support';
import type { McpObservation } from '@ovh/core/contracts';
import { McpError, ErrorCode } from '@modelcontextprotocol/sdk/types.js';
import { StreamableHTTPError } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { UnauthorizedError } from '@modelcontextprotocol/sdk/client/auth.js';
import { McpUnreachable } from './mcp-outage';

/** Never inspect or retain exception messages, response bodies or request data. */
export function mcpFailureEvidence(
  error: unknown,
  expired = false,
): Pick<McpObservation, 'reason' | 'code' | 'errorClass'> {
  const code =
    error instanceof McpError || error instanceof StreamableHTTPError ? error.code : undefined;
  let reason: McpObservation['reason'] = 'unknown';
  if (error instanceof McpBackoff) reason = 'backoff';
  else if (error instanceof McpUnreachable) reason = 'server_unreachable';
  else if (expired) reason = 'session_expired';
  else if (authError(error)) reason = 'auth_required';
  else if (failureReason(error) === 'idle_timeout') reason = 'timeout';
  else if (error instanceof McpError)
    reason = code === Number(ErrorCode.ConnectionClosed) ? 'connection_closed' : 'protocol_error';
  return { reason, errorClass: mcpErrorClass(error), ...(code !== undefined ? { code } : {}) };
}

function mcpErrorClass(error: unknown): NonNullable<McpObservation['errorClass']> {
  if (error instanceof UnauthorizedError) return 'authorization';
  if (error instanceof StreamableHTTPError) return 'http';
  if (error instanceof McpError) return 'protocol';
  if (error instanceof Error) return error.name === 'TimeoutError' ? 'timeout' : 'exception';
  return 'unknown';
}

/** Evidence for a failed request. An aborted request is a timeout or a cancellation, never an error. */
export function mcpCallEvidence(error: unknown, signal: AbortSignal | undefined, expired: boolean) {
  if (signal?.aborted) {
    const evidence = mcpFailureEvidence(signal.reason);
    return evidence.reason === 'timeout' ? evidence : { reason: 'cancelled' as const };
  }
  return mcpFailureEvidence(error, expired);
}

/** Only rejection of this request proves non-delivery, not an expired background stream. */
export function mcpCallFailure(
  error: unknown,
  signal: AbortSignal | undefined,
  expired: boolean,
  dispatched: boolean,
) {
  const rejected = expired && rejectedSessionRequest(error);
  const sent = dispatched && !rejected && !(error instanceof McpUnreachable);
  return {
    ...mcpCallEvidence(error, signal, expired),
    delivery: sent ? ('unknown' as const) : ('not_sent' as const),
    rejected,
  };
}
