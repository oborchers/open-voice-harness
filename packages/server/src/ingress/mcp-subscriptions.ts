import { jobState, requireCurrent, type AgentJobs, type JobAccess } from './mcp-jobs';
import type { Messages } from '@ovh/core';
import type { McpRequest } from './mcp-framing';
import { McpError, object, requireTasks, taskState } from './mcp-task';

interface Notification {
  jsonrpc: '2.0';
  method: string;
  params: Record<string, unknown>;
}
export async function taskSubscription(
  messages: Messages,
  request: McpRequest,
  sender: string,
  send: (notification: Notification) => Promise<void>,
  options: { jobs?: AgentJobs; access?: JobAccess } = {},
): Promise<() => void> {
  requireTasks(request.params);
  const ids = object(request.params['notifications'])['taskIds'] ?? [];
  if (!Array.isArray(ids) || ids.some((id: unknown) => typeof id !== 'string'))
    throw new McpError(-32602, 'taskIds must be strings');
  const { jobs, access = { owner: '', submit: false } } = options;
  for (const id of ids as string[]) if (id.startsWith('task_') && jobs) await jobs.read(id, access);
  requireCurrent(access);
  const stateFor = (id: string) =>
    id.startsWith('task_') && jobs
      ? jobState(jobs.snapshot(id, access.owner))
      : taskState(messages.get(id, sender));
  const states = new Map<string, string>();
  for (const id of ids as string[]) states.set(id, JSON.stringify(stateFor(id)));
  const _meta = { 'io.modelcontextprotocol/subscriptionId': request.id };
  let pending = send({
    jsonrpc: '2.0',
    method: 'notifications/subscriptions/acknowledged',
    params: { _meta, notifications: { taskIds: [...states.keys()] } },
  });
  const unsubscribe = messages.ports.store.subscribe((event) => {
    if (access.valid?.() === false) return unsubscribe();
    for (const id of states.keys()) {
      if (!event.refs.includes(id)) continue;
      const state = stateFor(id);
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
