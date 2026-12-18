import type {
  Clock,
  Identity,
  Message,
  MessageView,
  Record as StateRecord,
  RequestAnswer,
  SessionId,
} from './contracts';
import type { Conversations } from './conversations';
import type { InboxPreferences } from './inbox-preferences';
import type { InboxRows } from './inbox-rows';
import type { ConversationOutcomes } from './conversation-outcomes';
import type { RemoteMcpJournal } from './remote-mcp';
import type { VoiceState } from './voice-state';

export interface ModelInboxReadPort {
  transaction<T>(work: () => T): T;
  recordEvent(id: SessionId, type: string, data: unknown): void;
  conversations: { inbox: { preferences: Pick<InboxPreferences, 'markRead'> } };
}

export interface InboxDetailPort {
  remoteMcp: Pick<RemoteMcpJournal, 'read'>;
}

export interface OperatorInboxStorePort extends InboxDetailPort {
  record(id: string): StateRecord | undefined;
  transaction<T>(work: () => T): T;
  recordEvent(id: SessionId, type: string, data: unknown): void;
  conversations: Pick<Conversations, 'selected' | 'inboxOrigin'> & {
    inbox: Pick<
      InboxRows,
      | 'notices'
      | 'questions'
      | 'outcomes'
      | 'hideNotice'
      | 'counts'
      | 'markAllRead'
      | 'messageSequence'
      | 'deliveryAttempt'
    > & { preferences: Pick<InboxPreferences, 'state' | 'set'> };
  };
}

export interface ProjectInboxStorePort extends ModelInboxReadPort, InboxDetailPort {
  putRecord(record: StateRecord): void;
  record(id: string): StateRecord | undefined;
  session(id: SessionId): { folder: string };
  voice: Pick<VoiceState, 'deliveryGeneration'>;
  conversations: {
    inbox: Pick<
      InboxRows,
      'notices' | 'questions' | 'outcomes' | 'counts' | 'lastSequence' | 'voiceReply'
    > & {
      preferences: Pick<InboxPreferences, 'markRead'>;
    };
  };
}

export interface ConversationUpdatesStorePort extends ModelInboxReadPort {
  putRecord(record: StateRecord): void;
  record(id: string): StateRecord | undefined;
  messages(id: SessionId): Message[];
  voice: Pick<VoiceState, 'lastCallEnd'>;
  outcomes: Pick<ConversationOutcomes, 'counts' | 'page'>;
}

/** Projections receive their own structural ports, independent of the Messages facade. */
export interface ProjectInboxMessagesPort {
  ports: { store: ProjectInboxStorePort; sessionId: SessionId; clock: Clock; ids: Identity };
  answer(id: string, text: string): Promise<RequestAnswer>;
}

export interface ConversationUpdatesMessagesPort {
  ports: { store: ConversationUpdatesStorePort; sessionId: SessionId; clock: Clock };
  get(id: string): MessageView;
}
