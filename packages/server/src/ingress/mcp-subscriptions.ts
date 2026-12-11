import type { Messages } from '@ovh/core';
import type { McpRequest } from './mcp-framing';
import { McpError, object, requireTasks, taskState } from './mcp-task';

interface Notification {
  jsonrpc: '2.0';
  method: string;
  params: Record<string, unknown>;
}
export function taskSubscription(
  messages: Messages,
  request: McpRequest,
  sender: string,
  send: (notification: Notification) => Promise<void>,
): () => void {
  requireTasks(request.params);
  const ids = object(request.params['notifications'])['taskIds'] ?? [];
  if (!Array.isArray(ids) || ids.some((id: unknown) => typeof id !== 'string'))
    throw new McpError(-32602, 'taskIds must be strings');
  const states = new Map<string, string>();
  for (const id of ids as string[])
    states.set(id, JSON.stringify(taskState(messages.get(id, sender))));
  const _meta = { 'io.modelcontextprotocol/subscriptionId': request.id };
  let pending = send({
    jsonrpc: '2.0',
    method: 'notifications/subscriptions/acknowledged',
    params: { _meta, notifications: { taskIds: [...states.keys()] } },
  });
  const unsubscribe = messages.ports.store.subscribe((event) => {
    for (const id of states.keys()) {
      if (!event.refs.includes(id)) continue;
      const state = taskState(messages.get(id, sender));
      const serialized = JSON.stringify(state);
      if (states.get(id) === serialized) continue;
      states.set(id, serialized);
      pending = pending.then(() =>
        send({ jsonrpc: '2.0', method: 'notifications/tasks', params: { ...state, _meta } }),
      );
      void pending.catch(unsubscribe);
    }
  });
  void pending.catch(unsubscribe);
  return unsubscribe;
}
