import { InputError } from '@ovh/core/contracts';
import { Conflict, isTerminalTask, messageScope, jobPrincipal, ownsResource } from '@ovh/core';
import type { Messages, Store } from '@ovh/core';
import type {
  AgentResult,
  AskInput,
  MessageView,
  NotifyInput,
  SessionId,
  TaskId,
  VoiceStatus,
  VoiceStatusInput,
} from '@ovh/core/contracts';

interface Owner {
  agentControl: {
    messages: Messages;
    agents: {
      statusFor(id: TaskId, principal: string): Promise<AgentResult>;
      heard(id: TaskId): void;
    };
  };
}
interface RoutingOptions {
  store: Store;
  folder: string;
  current(): SessionId;
  load(id: SessionId): Owner;
  readVoiceStatus(this: void, id: SessionId): VoiceStatus | undefined;
  use<R>(id: SessionId, operation: (runtime: Owner) => R): R;
}

/** Accepted IDs, verified tasks and configured grants each keep their own destination. */
export function messageRouting(options: RoutingOptions) {
  return {
    voiceTarget: (input: VoiceStatusInput, principal: string, backend?: string) =>
      input.task_id
        ? owningTask(options, input, principal, backend).sessionId
        : messageTarget(options, input, principal, backend).id,
    readVoiceStatus: options.readVoiceStatus,
    owner: (id: SessionId) => options.load(id).agentControl.messages,
    route: (
      input: NotifyInput | AskInput,
      principal: string,
      kind: Parameters<typeof messageScope>[1],
      operation: (owner: Messages, taskId?: TaskId, standalone?: true) => MessageView,
      backend?: string,
    ) => {
      const webhookTarget =
        kind === 'webhook' ? { id: options.current(), standalone: true as const } : undefined;
      const key = input.idempotency_key;
      const prior = key
        ? options.store.idempotentResult<string>(messageScope(options.folder, kind, principal), key)
        : undefined;
      if (prior && webhookTarget && options.store.record(prior)?.sessionId !== webhookTarget.id)
        throw new Conflict('Webhook event already belongs to another conversation');
      if (prior)
        return options.use(owned(options, prior).sessionId, (runtime) =>
          operation(runtime.agentControl.messages),
        );
      if (input.task_id) {
        const task = openTask(owningTask(options, input, principal, backend));
        return options.use(task.sessionId, (runtime) => {
          // Loading a conversation can reconcile persisted work with an unknown outcome.
          const current = options.store.record(task.id);
          if (!current || !('conversationId' in current)) throw new InputError('Task not found');
          const view = operation(runtime.agentControl.messages, openTask(current).id);
          if (current.data.mailbox?.takenBy === principal)
            runtime.agentControl.agents.heard(openTask(current).id);
          return view;
        });
      }
      return options.store.transaction(() => {
        const target = webhookTarget ?? messageTarget(options, input, principal, backend);
        return options.use(target.id, (runtime) =>
          operation(runtime.agentControl.messages, undefined, target.standalone),
        );
      });
    },
    status: (id: TaskId, principal: string) =>
      options.use(owned(options, id).sessionId, (runtime) =>
        runtime.agentControl.agents.statusFor(id, principal),
      ),
  };
}

function owned(options: RoutingOptions, id: string) {
  const record = options.store.record(id);
  if (!record || options.store.session(record.sessionId).folder !== options.folder)
    throw new InputError('Record not found');
  return record;
}
function owningTask(
  options: RoutingOptions,
  input: VoiceStatusInput,
  principal: string,
  backend?: string,
) {
  const task = owned(options, input.task_id!);
  if (!('conversationId' in task)) throw new InputError('Task not found');
  const requester = task.data['requester'];
  const permitted =
    typeof requester === 'string'
      ? ownsResource(principal, jobPrincipal(requester)) ||
        // The session that took the task writes about it too.
        ownsResource(principal, task.data.mailbox?.takenBy)
      : ownsResource(backend ?? principal, task.data['principal']);
  if (!permitted) throw new InputError('Task not found');
  if (
    input.conversation_id &&
    options.store.conversations.get(options.folder, input.conversation_id).sessionId !==
      task.sessionId
  )
    throw new Conflict('Task and conversation differ');
  return task;
}
/** An authenticated sender reaches a named conversation of this folder, else its owner or the selected one. */
function messageTarget(
  options: RoutingOptions,
  input: VoiceStatusInput,
  principal: string,
  backend?: string,
) {
  if (input.conversation_id)
    return {
      id: options.store.conversations.get(options.folder, input.conversation_id).sessionId,
      standalone: true as const,
    };
  const sender = { principal, backend };
  const id = senderConversation(options, sender, 'task_id or conversation_id');
  return { id, standalone: true as const };
}

/** Where a sender's content goes that names no conversation: that of its tasks, else the selected one. */
export function senderConversation(
  { store, folder, current }: Pick<RoutingOptions, 'store' | 'folder' | 'current'>,
  { principal, backend }: { principal: string; backend?: string | undefined },
  supply: string,
): SessionId {
  const owners = store.messageRouting.taskOwners(folder, principal, backend ?? principal);
  if (owners.length > 1) throw new Conflict(`Target conversation is ambiguous; supply ${supply}`);
  return owners[0] ?? current();
}

function openTask<T extends { state: Parameters<typeof isTerminalTask>[0] }>(task: T): T {
  if (isTerminalTask(task.state) || task.state === 'unknown')
    throw new Conflict('Task is not open for new messages');
  return task;
}
