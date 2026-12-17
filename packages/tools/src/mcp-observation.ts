import { McpBackoff } from './mcp-client-support';
import type { McpObservation } from '@ovh/core/contracts';
import { McpError, ErrorCode } from '@modelcontextprotocol/sdk/types.js';
import { StreamableHTTPError } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { UnauthorizedError } from '@modelcontextprotocol/sdk/client/auth.js';

/** Never inspect or retain exception messages, response bodies or request data. */
export function mcpFailureEvidence(
  error: unknown,
  expired = false,
): Pick<McpObservation, 'reason' | 'code' | 'errorClass'> {
  const code =
    error instanceof McpError || error instanceof StreamableHTTPError ? error.code : undefined;
  let reason: McpObservation['reason'] = 'unknown';
  if (error instanceof McpBackoff) reason = 'backoff';
  else if (expired) reason = 'session_expired';
  else if (
    error instanceof UnauthorizedError ||
    (error instanceof StreamableHTTPError && code === 401)
  )
    reason = 'auth_required';
  else if (
    (error instanceof McpError && code === Number(ErrorCode.RequestTimeout)) ||
    (error instanceof Error && error.name === 'TimeoutError')
  )
    reason = 'timeout';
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
