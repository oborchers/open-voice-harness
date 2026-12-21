import type { Attempt, Message, MessageData, SessionId } from '../contracts';
import type { MessageRelevancePort, MessageRecordPort } from './ports';

export function currentCallMessage(
  store: MessageRelevancePort,
  session: SessionId,
  data: MessageData,
) {
  const { callId, previousCallId } = store.voice.callState(session);
  return data.priority === 'silent' || previousCallId === '' || (data.callId ?? '') === callId;
}

/**
 * A standalone notice that arrived while a call was live, with a voice that can speak it.
 * The caller never has to ask for it. Questions, silent notices and notices from before or
 * between calls do not qualify.
 */
export function liveCallNotice(store: MessageRelevancePort, session: SessionId, data: MessageData) {
  if (!data.standalone || data.type !== 'notify') return false;
  if (data.originId || data.priority === 'silent' || data.betweenCalls) return false;
  const { callId, betweenCalls } = store.voice.callState(session);
  return callId !== '' && !betweenCalls && data.callId === callId;
}

/** Only external, spoken messages queued after hangup may enter the next call. */
export function nextCallMessage(
  store: MessageRelevancePort,
  session: SessionId,
  data: MessageData,
) {
  if (data.originId || data.priority === 'silent' || !data.betweenCalls) return false;
  const { callId, previousCallId, betweenCalls } = store.voice.callState(session);
  const created = data.callId ?? '';
  // The call that was lost resumes, or the call that follows the one the message waited in.
  return created === previousCallId || (created === callId && !betweenCalls);
}

/** Attempts that count: those after the caller asked to hear deferred items. */
export function currentAttempts(attempts: Attempt[], data: Pick<MessageData, 'resumedAfter'>) {
  const resumed = attempts.findIndex(({ id }) => id === data.resumedAfter);
  return attempts.slice(resumed + 1);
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
export function deliverySuppressed(
  attempts: Attempt[],
  data: Pick<MessageData, 'resumedAfter'>,
  callId: string,
): boolean {
  const current = currentAttempts(attempts, data);
  return current.some(
    (attempt, index) =>
      attempt.state === 'accepted' ||
      attempt.data.interruptionReason === 'manual' ||
      (attempt.data.interruptionReason === 'speech' && index < current.length - 1) ||
      (attempt.data.callId === callId && attempt.data.spoken === true),
  );
}
