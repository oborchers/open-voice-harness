import type { MessageView } from './contracts';
import type { AgentTaskStorePort } from './agent-task';
import type { MessageStorePort, MessageRuntimePorts } from './message';
import type { ProjectInboxStorePort, ConversationUpdatesStorePort, ReadState } from './inbox';

/** Preserve the existing public constructor inputs and Messages.ports paths. */
export interface AgentRuntimeStorePort extends AgentTaskStorePort {
  inbox: { read: Pick<ReadState, 'conveyedOutcome'> };
}

type DeliveredInbox = ProjectInboxStorePort['inbox'] &
  ConversationUpdatesStorePort['inbox'] & {
    deliveryRead(view: MessageView): { id: string; revision: number } | undefined;
  };

export type ComposedMessagePorts<Owner> = MessageRuntimePorts<Owner> & {
  store: MessageStorePort &
    Pick<AgentTaskStorePort, 'putRecord'> &
    ProjectInboxStorePort &
    ConversationUpdatesStorePort & {
      inbox: DeliveredInbox;
      conversations: {
        modelHistory: MessageStorePort['modelHistory'];
        inbox: DeliveredInbox;
      };
    };
};
