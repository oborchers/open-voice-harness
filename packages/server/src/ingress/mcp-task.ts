import { currentAttempts } from '@ovh/core';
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
  const delivered = view.details.type === 'notify' && state === 'accepted';
  const base = {
    taskId: view.message.id,
    createdAt: view.details.createdAt,
    lastUpdatedAt: view.details.updatedAt ?? view.details.createdAt,
    ttlMs: null,
    pollIntervalMs: 1000,
  };
  if (state === 'answered' || delivered)
    return { ...base, status: 'completed', result: toolResult(view) };
  const stopped = stoppedDelivery(view);
  if (stopped) return { ...base, ...stopped };
  const last = view.attempts.at(-1);
  const interrupted =
    last?.state === 'interrupted' && currentAttempts(view.attempts, view.details).includes(last);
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
function stoppedDelivery({ attempts, details, message: { state }, validity }: MessageView) {
  if (state === 'expired')
    return failure(details.type === 'ask' ? 'Question expired' : 'Message expired');
  if (details.callEnded) return failure('Voice delivery uncertain');
  if (state === 'withdrawn' || state === 'superseded') return { status: 'cancelled' };
  if (attempts.some((attempt) => attempt.state === 'pending')) return;
  if (validity === 'expired')
    return { ...failure('Message expired'), lastUpdatedAt: details.expiresAt ?? details.createdAt };
  if (validity === 'withdrawn' || validity === 'superseded') return { status: 'cancelled' };
}
function failure(message: string) {
  return { status: 'failed', error: { code: -32000, message } };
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
/**
 * The `error.data` of a failed task whose outcome is unknown. Protocol tasks have no unknown
 * status, so the status stays `failed` and this data tells the two apart.
 */
export const unknownOutcome = {
  outcome: 'unknown',
  note: 'The task may have run in part or in full. Repeating it is not safe.',
} as const;
export function hasUnknownOutcome(error: unknown): boolean {
  return object(object(error)['data'])['outcome'] === unknownOutcome.outcome;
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
