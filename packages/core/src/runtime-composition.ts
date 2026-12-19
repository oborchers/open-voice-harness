import { AgentTasks as DomainAgentTasks } from './agent-tasks';
import { Messages as DomainMessages, askMessageForRequest } from './messages';
import { MessageDelivery as DomainMessageDelivery } from './message-delivery';
import { markInboxRead } from './model-inbox-read';
import type { AgentRuntimeStorePort, ComposedMessagePorts } from './runtime-composition-ports';

/** Bind upward collaboration while keeping the public constructors unchanged. */
export class AgentTasks extends DomainAgentTasks {
  constructor(
    ports: ConstructorParameters<typeof DomainAgentTasks>[0] & { store: AgentRuntimeStorePort },
  ) {
    const { store } = ports;
    super(ports, {
      hasLinkedMessage: (request) => askMessageForRequest(store, request) !== undefined,
      modelResultRead: (session, task) => {
        const entry = store.inbox.outcomeRevision(session, task);
        if (entry) markInboxRead(store, session, [entry]);
      },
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
    super(messages, {
      modelMessageRead: (session, view) => {
        const entry = store.inbox.deliveryRead(view);
        if (entry) markInboxRead(store, session, [entry]);
      },
    });
  }
}
