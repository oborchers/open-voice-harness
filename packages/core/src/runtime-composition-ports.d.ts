import type { SessionId, TaskId, MessageView } from './contracts';
import type { AgentTaskStorePort } from './agent-task';
import type { MessageStorePort, MessageRuntimePorts } from './message';
import type { ProjectInboxStorePort, ConversationUpdatesStorePort } from './inbox';

/** Preserve the existing public constructor inputs and Messages.ports paths. */
export interface AgentRuntimeStorePort extends AgentTaskStorePort {
  transaction<T>(work: () => T): T;
  recordEvent(id: SessionId, type: string, data: unknown): void;
  inbox: {
    outcomeRevision(session: SessionId, id: TaskId): { id: string; revision: number } | undefined;
    preferences: { markRead(id: string, revision: number, keepChoice?: boolean): boolean };
  };
}

export type ComposedMessagePorts<Owner> = MessageRuntimePorts<Owner> & {
  store: MessageStorePort &
    ProjectInboxStorePort &
    ConversationUpdatesStorePort & {
      inbox: ProjectInboxStorePort['inbox'] & {
        deliveryRead(view: MessageView): { id: string; revision: number } | undefined;
      };
      conversations: {
        modelHistory: MessageStorePort['modelHistory'];
        inbox: ProjectInboxStorePort['inbox'] & {
          deliveryRead(view: MessageView): { id: string; revision: number } | undefined;
        };
      };
    };
};
