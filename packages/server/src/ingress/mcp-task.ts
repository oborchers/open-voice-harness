import type { MessageView, VoiceInactiveError, VoiceStatus } from '@ovh/core/contracts';

export const tasksExtension = { extensions: { 'io.modelcontextprotocol/tasks': {} } };
export const complete = (value: object = {}) => ({ resultType: 'complete', ...value });
export const toolResult = (view: MessageView | VoiceStatus | VoiceInactiveError, isError = false) =>
  complete({
    content: [{ type: 'text', text: JSON.stringify(view) }],
    structuredContent: view,
    isError,
  });
/** Voice-owned questions are working, not client-side elicitation (input_required). */
export function taskState(view: MessageView): Record<string, unknown> {
  const state = view.message.state;
  const delivered = view.details.type === 'notify' && ['heard', 'context_accepted'].includes(state);
  const base = {
    taskId: view.message.id,
    createdAt: view.details.createdAt,
    lastUpdatedAt: view.details.updatedAt ?? view.details.createdAt,
    ttlMs: null,
    pollIntervalMs: 1000,
  };
  const expiredBeforeDelivery =
    view.validity === 'expired' && !delivered && !view.details.callEnded;
  if (state === 'expired' || expiredBeforeDelivery)
    return {
      ...base,
      ...(state !== 'expired' && view.details.expiresAt
        ? { lastUpdatedAt: view.details.expiresAt }
        : {}),
      status: 'failed',
      error: {
        code: -32000,
        message: view.details.type === 'ask' ? 'Question expired' : 'Message expired',
      },
    };
  if (state === 'uncertain' && view.details.callEnded)
    return {
      ...base,
      status: 'failed',
      error: { code: -32000, message: 'Voice delivery uncertain' },
    };
  if (['withdrawn', 'superseded'].includes(state)) return { ...base, status: 'cancelled' };
  if (state === 'answered' || delivered)
    return { ...base, status: 'completed', result: toolResult(view) };
  if (view.validity === 'withdrawn' || view.validity === 'superseded')
    return { ...base, status: 'cancelled' };
  const last = view.attempts.at(-1);
  const interrupted = last?.state === 'interrupted' && !last.data.beforeResume;
  return {
    ...base,
    status: 'working',
    ...(view.details.deferred
      ? { statusMessage: 'Deferred by the caller' }
      : interrupted
        ? { statusMessage: 'Voice delivery interrupted' }
        : {}),
  };
}
export function object(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}
export function supportsTasks(params: Record<string, unknown>): boolean {
  const capabilities = object(
    object(params['_meta'])['io.modelcontextprotocol/clientCapabilities'],
  );
  const extensions = object(capabilities['extensions']);
  const value = extensions['io.modelcontextprotocol/tasks'];
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
export class McpError extends Error {
  constructor(
    readonly code: number,
    message: string,
    readonly data?: object,
  ) {
    super(message);
  }
}
export function requireTasks(params: Record<string, unknown>): void {
  if (!supportsTasks(params))
    throw new McpError(-32021, 'Missing required client capability', {
      requiredCapabilities: tasksExtension,
    });
}
