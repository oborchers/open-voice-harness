import type {
  ForwardedAttachment,
  JsonValue,
  McpTaskPort,
  McpTaskTarget,
  UserTranscriptProof,
  ToolExecutionContext,
} from '@ovh/core/contracts';
import { mcpTaskReceipt } from './mcp-july';
import { retryableArguments } from './mcp-recovery';
import { ownership } from './mcp-client-support';
import type { McpRoute } from './mcp-projection';

export function fields(value: JsonValue | undefined): Record<string, JsonValue> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

export interface VoiceCall {
  callId: string;
  input: JsonValue;
  signal?: AbortSignal | undefined;
  userTranscript?: UserTranscriptProof | undefined;
  /** Public conv_ ID of the conversation that owns the call. */
  conversationId?: string | undefined;
  /** The user's recent attachments, read only for a server with diagnostic context. */
  attachments?: (() => ForwardedAttachment[]) | undefined;
  /** Synchronous last check before the request leaves. False means nothing may be sent. */
  handOver?: (() => boolean) | undefined;
}

/**
 * A voice call keeps its recovery entry while the request is on its way. Only an abandoned call
 * clears the entry, because nothing was sent. Once the request has left, an abort leaves the
 * entry for recovery to repeat with the same key.
 */
export async function callForVoice(
  journal: McpTaskPort,
  route: Pick<McpRoute, 'server' | 'tool' | 'schema' | 'validate'>,
  { callId, input, signal, userTranscript, conversationId, attachments, handOver }: VoiceCall,
): Promise<JsonValue> {
  let target: McpTaskTarget | undefined;
  let retry = false;
  let sent = false;
  const onAbort = () => {
    if (!sent) journal.settleDispatch(callId, false);
  };
  signal?.addEventListener('abort', onAbort, { once: true });
  try {
    const result = await route.server.call(route.tool, input, signal, {
      userTranscript,
      callId,
      conversationId,
      attachments,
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
    retry = !signal?.aborted && fields(result)['status'] === 'unknown';
    if (!target || fields(result)['resultType'] !== 'task') return result;
    const receipt = mcpTaskReceipt(result);
    if (!receipt) return { status: 'failed', reason: 'Invalid MCP task receipt' };
    const id = journal.accept(callId, target, receipt);
    const acknowledgement = receipt._meta?.['ansage'];
    return {
      ...fields(result),
      callId: id,
      ...(typeof acknowledgement === 'string' ? { acknowledgement } : {}),
    };
  } finally {
    signal?.removeEventListener('abort', onAbort);
    if (!sent || !signal?.aborted) journal.settleDispatch(callId, retry);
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
  const userTranscript = route.server.transcriptProofEnabled ? context.userTranscript : undefined;
  const options = { userTranscript, ...ownership(context), handOver: context.handOver };
  return context.voiceCallId && tasks
    ? callForVoice(tasks, route, { ...options, callId: context.voiceCallId, input, signal })
    : route.server.call(route.tool, input, signal, { ...options, callId: context.invocationId });
}
