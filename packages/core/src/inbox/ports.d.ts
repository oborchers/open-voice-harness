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
import type { ReadState } from './read-state';
import type { ConversationOutcomes } from './outcomes';
import type { RemoteMcpJournal } from '../tool-call';
import type { VoiceState } from '../call';

/** What the read state owner needs from the store: one transaction for the mark and its event. */
export interface ReadStateStorePort {
  transaction<T>(work: () => T): T;
  recordEvent(id: SessionId, type: string, data: unknown): void;
  record(id: string): StateRecord | undefined;
  putRecord(record: StateRecord): void;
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
  > & {
    preferences: Pick<InboxPreferences, 'state'>;
    read: Pick<ReadState, 'choose' | 'seen'>;
  };
}

export interface ProjectInboxStorePort extends InboxDetailPort {
  record(id: string): StateRecord | undefined;
  session(id: SessionId): { folder: string };
  voice: Pick<VoiceState, 'callId'>;
  inbox: Pick<
    InboxRows,
    'notices' | 'questions' | 'outcomes' | 'counts' | 'lastSequence' | 'voiceReply'
  > & {
    read: Pick<ReadState, 'retrieved'>;
  };
}

export interface ConversationUpdatesStorePort {
  inbox: Pick<InboxRows, 'unreadTexts'> & { read: Pick<ReadState, 'conveyed' | 'retrieved'> };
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
