import type { Message, MessageData, SessionId } from './contracts';
import type { Store } from './store';

export function currentCallMessage(store: Store, session: SessionId, data: MessageData) {
  const generation = store.voice.deliveryGeneration(session);
  return data.priority === 'silent' || generation <= 1 || data.deliveryCallGen === generation;
}

export function obsoleteProgress(store: Store, message: Message, data: MessageData) {
  const { taskId } = data;
  if (data.type !== 'notify' || !taskId) return false;
  const task = store.record(taskId);
  return (
    task?.sessionId === message.sessionId &&
    'conversationId' in task &&
    ['completed', 'failed', 'cancelled'].includes(task.state)
  );
}
