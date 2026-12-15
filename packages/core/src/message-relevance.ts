import type { Message, MessageData, SessionId } from './contracts';
import type { Store } from './store';
import { jsonObject } from './json';

export function currentCallMessage(store: Store, session: SessionId, data: MessageData) {
  const generation = store.voice.callGeneration(session);
  return data.priority === 'silent' || generation <= 1 || data.deliveryCallGen === generation;
}

export function obsoleteProgress(store: Store, message: Message, data: MessageData) {
  const { taskId } = jsonObject(message.data);
  if (data.type !== 'notify' || typeof taskId !== 'string') return false;
  const task = store.record(taskId);
  return (
    task?.sessionId === message.sessionId &&
    'conversationId' in task &&
    ['completed', 'failed', 'cancelled'].includes(task.state)
  );
}
