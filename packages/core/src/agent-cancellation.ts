import { parseId } from './contracts';
import type { AgentResult, Clock, Identity, JsonValue, PendingInput } from './contracts';
import type { PendingInputs } from './pending-input';

export interface CancellationPresentation {
  question: string;
  confirm: string;
  decline: string;
  timeoutMs?: (agent: string) => number | undefined;
}

/** Voice-only preparation. Direct cancellation remains an ordinary agent operation. */
export function requestCancellation(ports: {
  task: AgentResult;
  inputs: PendingInputs;
  clock: Clock;
  ids: Identity;
  presentation: CancellationPresentation | undefined;
  cancel: () => Promise<'requested'>;
}): JsonValue {
  const { task, presentation, inputs } = ports;
  if (['completed', 'failed', 'cancelled', 'unknown', 'cancel_requested'].includes(task.state))
    return { taskId: task.taskId, state: task.state };
  if (!presentation?.question || !presentation.confirm || !presentation.decline)
    throw new Error('Voice cancellation confirmation is not configured in profile strings');
  const existing = inputs
    .list()
    .find(
      (input) => input.taskId === task.taskId && input.correlationId === `cancel:${task.taskId}`,
    );
  if (existing) return confirmation(existing);
  const timeoutMs = presentation.timeoutMs?.(task.agent ?? '');
  const input: PendingInput = {
    requestId: parseId('req', ports.ids.next('req')),
    source: task.agent ?? '',
    taskId: task.taskId,
    correlationId: `cancel:${task.taskId}`,
    kind: 'permission',
    question: presentation.question
      .replaceAll('{agent}', task.agent ?? '')
      .replaceAll('{title}', task.title ?? task.taskId),
    options: [
      { id: 'cancel', label: presentation.confirm, kind: 'allow_once' },
      { id: 'continue', label: presentation.decline, kind: 'reject_once' },
    ],
    details: {
      action: 'agent_cancel',
      taskId: task.taskId,
      agent: task.agent ?? '',
      title: task.title ?? task.taskId,
    },
    ...(timeoutMs === undefined
      ? {}
      : { expiresAt: new Date(Date.parse(ports.clock.now()) + timeoutMs).toISOString() }),
  };
  inputs.add(input, async (answer) => {
    if (answer.outcome === 'answered' && answer.optionId === 'cancel') await ports.cancel();
  });
  return confirmation(input);
}
function confirmation(input: PendingInput): JsonValue {
  return {
    state: 'confirmation_required',
    request: JSON.parse(JSON.stringify(input)) as JsonValue,
  };
}
