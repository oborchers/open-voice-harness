import type {
  ForwardedAttachment,
  JsonValue,
  McpTaskPort,
  McpTaskTarget,
  ToolExecutionContext,
} from '@ovh/core/contracts';
import { mcpTaskReceipt } from './mcp-july';
import { retryableArguments } from './mcp-recovery';
import { ownership } from './mcp-client-support';
import type { McpRoute } from './mcp-projection';

export function fields(value: JsonValue | undefined): Record<string, JsonValue> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

interface TrackedCall {
  callId: string;
  input: JsonValue;
  signal?: AbortSignal | undefined;
  /** Public conv_ ID of the conversation that owns the call. */
  conversationId?: string | undefined;
  /** The user's recent attachments, read only for a server with diagnostic context. */
  attachments?: (() => ForwardedAttachment[]) | undefined;
  /** Synchronous last check before the request leaves. False means nothing may be sent. */
  handOver?: (() => boolean) | undefined;
}

/** What the model learns while the request is repeated without it. */
const repeating =
  'Open Voice Harness repeats this request by itself with the same key. Do nothing and do not send it again. The outcome follows in this conversation.';

/**
 * A voice or typed request keeps its recovery entry while the request is on its way. Only an
 * abandoned call clears the entry, because nothing was sent. Once the request has left, an abort
 * leaves the entry and schedules recovery, which repeats the request with the same key.
 */
async function callTracked(
  journal: McpTaskPort,
  route: Pick<McpRoute, 'server' | 'tool' | 'schema' | 'validate' | 'readOnly'>,
  { callId, input, signal, conversationId, attachments, handOver }: TrackedCall,
): Promise<JsonValue> {
  let target: McpTaskTarget | undefined;
  let settled = false;
  let sent = false;
  const onAbort = () => {
    if (!sent) journal.settleDispatch(callId, false);
  };
  signal?.addEventListener('abort', onAbort, { once: true });
  try {
    const result = await route.server.call(route.tool, input, signal, {
      callId,
      conversationId,
      attachments,
      readOnly: route.readOnly,
      handOver: () => (sent = handOver?.() ?? true),
      dispatching(supported, account) {
        if (!supported || account === undefined) return;
        target = {
          server: route.server.source.name,
          endpoint: route.server.taskEndpoint(),
          account,
          tool: route.tool,
        };
        const args = retryableArguments(route, input, callId);
        if (args) journal.prepare(callId, target, args);
        return args;
      },
    });
    if (!signal?.aborted && fields(result)['status'] === 'unknown') {
      settled = true;
      if (!journal.settleDispatch(callId, true)) return result;
      const { reason = null } = fields(result);
      return { status: 'dispatching', callId, reason, note: repeating };
    }
    if (!target || fields(result)['resultType'] !== 'task') return result;
    const receipt = mcpTaskReceipt(result);
    if (!receipt) return { status: 'failed', reason: 'Invalid MCP task receipt' };
    const id = journal.accept(callId, target, receipt);
    const acknowledgement = receipt._meta?.['announcement'];
    return {
      ...fields(result),
      callId: id,
      ...(typeof acknowledgement === 'string' ? { acknowledgement } : {}),
    };
  } finally {
    signal?.removeEventListener('abort', onAbort);
    // An abort before the hand-over already cleared the entry, so this finds nothing to retry.
    if (!settled) journal.settleDispatch(callId, !!signal?.aborted);
  }
}

/** Both execution paths retain the original call identity during session recovery. */
export function callMcpRoute(
  route: McpRoute,
  input: JsonValue,
  signal: AbortSignal | undefined,
  context: ToolExecutionContext,
  tasks?: McpTaskPort,
): Promise<JsonValue> {
  const options = { ...ownership(context), handOver: context.handOver, readOnly: route.readOnly };
  return context.taskCallId && tasks
    ? callTracked(tasks, route, { ...options, callId: context.taskCallId, input, signal })
    : route.server.call(route.tool, input, signal, { ...options, callId: context.invocationId });
}
