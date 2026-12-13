import { InputError } from '@ovh/core/contracts';
import { Conflict, messageScope, jobPrincipal, ownsResource } from '@ovh/core';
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
    agents: { statusFor(id: TaskId, principal: string): Promise<AgentResult> };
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

/** IDs resolve their durable owner; a new unbound principal uses the selected conversation. */
export function messageRouting(options: RoutingOptions) {
  const owned = (id: string) => {
    const record = options.store.record(id);
    if (!record || options.store.session(record.sessionId).folder !== options.folder)
      throw new InputError('Record not found');
    return record;
  };
  const voiceTarget = (input: VoiceStatusInput, principal: string, backend?: string): SessionId => {
    if (input.task_id) return taskTarget(input, principal, backend);
    if (input.conversation_id)
      return conversationTarget(options, input.conversation_id, principal, backend);
    const owners = options.store.conversations.taskOwners(
      options.folder,
      principal,
      backend ?? principal,
    );
    if (owners.length > 1)
      throw new Conflict('Target conversation is ambiguous; supply task_id or conversation_id');
    return owners[0] ?? options.current();
  };
  function taskTarget(input: VoiceStatusInput, principal: string, backend?: string) {
    const task = owned(input.task_id!);
    if (!('conversationId' in task)) throw new InputError('Task not found');
    const requester = task.data['requester'];
    const permitted =
      typeof requester === 'string'
        ? ownsResource(principal, jobPrincipal(requester))
        : ownsResource(backend ?? principal, task.data['principal']);
    if (!permitted) throw new InputError('Task not found');
    if (
      input.conversation_id &&
      options.store.conversations.get(options.folder, input.conversation_id).sessionId !==
        task.sessionId
    )
      throw new Conflict('Task and conversation differ');
    return task.sessionId;
  }
  return {
    voiceTarget,
    readVoiceStatus: options.readVoiceStatus,
    owner: (id: SessionId) => options.load(id).agentControl.messages,
    route: (
      input: NotifyInput | AskInput,
      principal: string,
      kind: 'notify' | 'ask',
      operation: (owner: Messages) => MessageView,
      backend?: string,
    ) => {
      if ('in_reply_to' in input && input.in_reply_to) {
        const question = options.store.sessionQuestions.get(input.in_reply_to);
        if (!question || options.store.session(question.sessionId).folder !== options.folder)
          throw new InputError('Session question not found');
        return options.use(question.sessionId, (runtime) =>
          operation(runtime.agentControl.messages),
        );
      }
      const key = input.idempotency_key;
      const prior = key
        ? options.store.idempotentResult<string>(messageScope(options.folder, kind, principal), key)
        : undefined;
      const target = prior ? owned(prior).sessionId : voiceTarget(input, principal, backend);
      return options.use(target, (runtime) => operation(runtime.agentControl.messages));
    },
    status: (id: TaskId, principal: string) =>
      options.use(owned(id).sessionId, (runtime) =>
        runtime.agentControl.agents.statusFor(id, principal),
      ),
  };
}

function conversationTarget(
  options: RoutingOptions,
  id: NonNullable<NotifyInput['conversation_id']>,
  principal: string,
  backend?: string,
) {
  const { store, folder } = options;
  const session = store.conversations.get(folder, id).sessionId;
  const requester = principal.startsWith('token:') ? principal.slice(6) : principal;
  if (
    session !== options.current() &&
    !store.conversations.hasOwner(session, principal, requester) &&
    !store.conversations.taskOwners(folder, principal, backend ?? principal).includes(session)
  )
    throw new InputError('Conversation not found');
  return session;
}
