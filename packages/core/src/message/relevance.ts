import type { Attempt, Message, MessageData, SessionId } from '../contracts';
import type { MessageRelevancePort, MessageRecordPort } from './ports';

export function currentCallMessage(
  store: MessageRelevancePort,
  session: SessionId,
  data: MessageData,
) {
  const generation = store.voice.deliveryGeneration(session);
  return data.priority === 'silent' || generation <= 1 || data.deliveryCallGen === generation;
}

/** Only external, spoken messages queued after hangup may enter the next call. */
export function nextCallMessage(
  store: MessageRelevancePort,
  session: SessionId,
  data: MessageData,
) {
  if (data.originId || data.priority === 'silent') return false;
  const generation = store.voice.deliveryGeneration(session);
  return (
    data.nextCallGen === generation ||
    (data.deliveryCallGen === generation &&
      data.nextCallGen === generation + 1 &&
      store.voice.messageGeneration(session) === generation)
  );
}

export function obsoleteProgress(store: MessageRecordPort, message: Message, data: MessageData) {
  const { taskId } = data;
  if (data.type !== 'notify' || !taskId) return false;
  const task = store.record(taskId);
  return (
    task?.sessionId === message.sessionId &&
    'conversationId' in task &&
    ['completed', 'failed', 'cancelled'].includes(task.state)
  );
}

/** Respect explicit stops. An accepted or spoken attempt is not repeated in the same call. */
export function deliverySuppressed(attempts: Attempt[], callGen: number): boolean {
  const current = attempts.filter(({ data }) => !data.beforeResume);
  return current.some(
    (attempt, index) =>
      attempt.state === 'accepted' ||
      attempt.data.interruptionReason === 'manual' ||
      (attempt.data.interruptionReason === 'speech' && index < current.length - 1) ||
      (attempt.data.callGen === callGen && attempt.data.spoken === true),
  );
}
