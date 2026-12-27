import { AgentTasks as DomainAgentTasks, confirmTaskNotice, taskNoticeText } from './agent-task';
import {
  Messages as DomainMessages,
  MessageDelivery as DomainMessageDelivery,
  askMessageForRequest,
} from './message';
import type { AgentRuntimeStorePort, ComposedMessagePorts } from './runtime-composition-ports';

/** Bind upward collaboration while keeping the public constructors unchanged. */
export class AgentTasks extends DomainAgentTasks {
  constructor(
    ports: ConstructorParameters<typeof DomainAgentTasks>[0] & { store: AgentRuntimeStorePort },
  ) {
    const { store } = ports;
    super(ports, {
      hasLinkedMessage: (request) => askMessageForRequest(store, request) !== undefined,
      modelResultRead: (session, task) =>
        store.inbox.read.conveyedOutcome(session, task, 'agent_result'),
    });
  }
}

export class Messages extends DomainMessages {
  declare readonly ports: ComposedMessagePorts<Messages>;
  constructor(ports: ComposedMessagePorts<Messages>) {
    super(ports);
  }
}

export class MessageDelivery extends DomainMessageDelivery {
  constructor(messages: Messages) {
    const { store } = messages.ports;
    super(
      messages,
      {
        modelMessageRead: (session, view) => {
          const entry = store.inbox.deliveryRead(view);
          if (entry) store.inbox.read.conveyed(session, [entry], 'announcement');
        },
      },
      { text: taskNoticeText, confirm: (id, text) => confirmTaskNotice(store, id, text) },
    );
  }
}
