import type {
  Clock,
  Identity,
  Message,
  MessageView,
  Record as StateRecord,
  RequestAnswer,
  SessionId,
} from '../contracts';
import type { Conversations } from '../conversation';
import type { InboxPreferences } from './preferences';
import type { InboxRows } from './rows';
import type { ConversationOutcomes } from './outcomes';
import type { RemoteMcpJournal } from '../tool-call';
import type { VoiceState } from '../call';

export interface ModelInboxReadPort {
  transaction<T>(work: () => T): T;
  recordEvent(id: SessionId, type: string, data: unknown): void;
  inbox: { preferences: Pick<InboxPreferences, 'markRead'> };
}

export interface InboxDetailPort {
  remoteMcp: Pick<RemoteMcpJournal, 'read'>;
}

export interface OperatorInboxStorePort extends InboxDetailPort {
  record(id: string): StateRecord | undefined;
  transaction<T>(work: () => T): T;
  recordEvent(id: SessionId, type: string, data: unknown): void;
  conversations: Pick<Conversations, 'selected' | 'inboxOrigin'>;
  inbox: Pick<
    InboxRows,
    | 'notices'
    | 'questions'
    | 'outcomes'
    | 'artifacts'
    | 'hideNotice'
    | 'counts'
    | 'markAllRead'
    | 'messageSequence'
    | 'deliveryAttempt'
  > & { preferences: Pick<InboxPreferences, 'state' | 'set'> };
}

export interface ProjectInboxStorePort extends ModelInboxReadPort, InboxDetailPort {
  putRecord(record: StateRecord): void;
  record(id: string): StateRecord | undefined;
  session(id: SessionId): { folder: string };
  voice: Pick<VoiceState, 'callId'>;
  inbox: Pick<
    InboxRows,
    'notices' | 'questions' | 'outcomes' | 'counts' | 'lastSequence' | 'voiceReply'
  > & {
    preferences: Pick<InboxPreferences, 'markRead'>;
  };
}

export interface ConversationUpdatesStorePort extends ModelInboxReadPort {
  inbox: ModelInboxReadPort['inbox'] & Pick<InboxRows, 'unreadTexts'>;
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
