import { InputError } from '@ovh/core/contracts';
import { Conflict, messageScope } from '@ovh/core';
import type { Messages, Store } from '@ovh/core';
import type {
  AgentResult,
  AskInput,
  MessageView,
  NotifyInput,
  SessionId,
  TaskId,
} from '@ovh/core/contracts';

interface Owner {
  agentControl: {
    messages: Messages;
    agents: { statusFor(id: TaskId, principal: string): Promise<AgentResult> };
  };
}
/** IDs resolve their durable owner; a new unbound principal uses the selected conversation. */
export function messageRouting(options: {
  store: Store;
  folder: string;
  current(): SessionId;
  load(id: SessionId): Owner;
  use<R>(id: SessionId, operation: (runtime: Owner) => R): R;
}) {
  const owned = (id: string) => {
    const record = options.store.record(id);
    if (!record || options.store.session(record.sessionId).folder !== options.folder)
      throw new InputError('Record not found');
    return record;
  };
  const target = (
    input: NotifyInput | AskInput,
    principal: string,
    kind: 'notify' | 'ask',
  ): SessionId => {
    const key = input.idempotency_key;
    const prior = key
      ? options.store.idempotentResult<string>(messageScope(options.folder, kind, principal), key)
      : undefined;
    if (prior) return owned(prior).sessionId;
    if (input.task_id) {
      const task = owned(input.task_id);
      if (!('conversationId' in task) || task.data['principal'] !== principal)
        throw new InputError('Task not found');
      if (
        input.conversation_id &&
        options.store.conversations.get(options.folder, input.conversation_id).sessionId !==
          task.sessionId
      )
        throw new Conflict('Task and conversation differ');
      return task.sessionId;
    }
    if (input.conversation_id)
      return options.store.conversations.get(options.folder, input.conversation_id).sessionId;
    const owners = options.store.conversations.taskOwners(options.folder, principal);
    if (owners.length > 1)
      throw new Conflict('Target conversation is ambiguous; supply task_id or conversation_id');
    return owners[0] ?? options.current();
  };
  return {
    owner: (id: SessionId) => options.load(id).agentControl.messages,
    route: (
      input: NotifyInput | AskInput,
      principal: string,
      kind: 'notify' | 'ask',
      operation: (owner: Messages) => MessageView,
    ) =>
      options.use(target(input, principal, kind), (runtime) =>
        operation(runtime.agentControl.messages),
      ),
    status: (id: TaskId, principal: string) =>
      options.use(owned(id).sessionId, (runtime) =>
        runtime.agentControl.agents.statusFor(id, principal),
      ),
  };
}
