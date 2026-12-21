import type {
  AskInput,
  AttentionSignal,
  Clock,
  Identity,
  NotifyInput,
  Scheduler,
  VoiceStatus,
  VoiceStatusInput,
  Attempt,
  Event,
  Message,
  MessageView,
  Record as StateRecord,
  Session,
  SessionId,
  Snapshot,
  TaskId,
  TranscriptEntry,
  TranscriptInput,
} from '../contracts';
import type { ModelHistory } from './history';
import type { VoiceState } from '../call';
import type { PendingInputs } from '../request';

export interface MessageRecordPort {
  record(id: string): StateRecord | undefined;
}

export interface MessageRelevancePort extends MessageRecordPort {
  voice: Pick<VoiceState, 'deliveryGeneration' | 'messageGeneration'>;
}

/** Shared commands and queries used by messages and delivery. */
export interface MessageStorePort extends MessageRelevancePort {
  session(id: SessionId): Session;
  transaction<T>(work: () => T): T;
  mutate<T>(scope: string, key: string, fingerprint: string, work: () => T): T;
  putRecord(record: StateRecord): void;
  recordEvent(id: SessionId, type: string, data: unknown): void;
  external(id: SessionId, data: unknown): void;
  transcript(id: SessionId, input: TranscriptInput): TranscriptEntry | undefined;
  subscribe(listener: (event: Event) => void): () => void;
  messages(id: SessionId, selection?: 'all' | 'open' | 'queued'): Message[];
  deliveryAttempts(id: SessionId, messageId: string): Attempt[];
  keyedNotices(id: SessionId, key: string, principal: string, taskId?: TaskId): Message[];
  hasAnnouncement(id: SessionId, origin: string, text: string): boolean;
  openRequests(id: SessionId): Snapshot['requests'];
  pendingNotices(id: SessionId): Snapshot['tasks'];
  pendingDelivery(id: SessionId): Attempt[];
  accepts(
    id: SessionId,
    generations: Partial<
      Pick<Session, 'clientGen' | 'providerGen' | 'backendGen' | 'playbackEpoch'>
    >,
  ): boolean;
  voice: Pick<
    VoiceState,
    | 'deliveryGeneration'
    | 'messageGeneration'
    | 'callGeneration'
    | 'transcriptStart'
    | 'holdsResult'
    | 'markResultSpoken'
    | 'offerResults'
  >;
  modelHistory: Pick<ModelHistory, 'sourceReference' | 'quoteMessage'>;
}

export type MessageScopeKind = 'notify' | 'ask' | 'webhook';

export interface MessageRuntimePorts<Owner> {
  store: MessageStorePort;
  sessionId: SessionId;
  clock: Clock;
  ids: Identity;
  scheduler: Scheduler;
  inputs: PendingInputs;
  attention: AttentionSignal;
  betweenCallMessagesSpoken?: () => boolean;
  readVoiceStatus?: (id: SessionId) => VoiceStatus | undefined;
  voiceTarget?: (input: VoiceStatusInput, principal: string, backend?: string) => SessionId;
  owner?: (id: SessionId) => Owner;
  route?: (
    input: NotifyInput | AskInput,
    principal: string,
    kind: MessageScopeKind,
    operation: (owner: Owner, taskId?: TaskId, standalone?: true) => MessageView,
    backend?: string,
  ) => MessageView;
}

/** Message handoff reports only the exact view accepted by the model. */
export interface MessageModelReadPort {
  modelMessageRead(session: SessionId, view: MessageView): void;
}

/** State changes used by receipt processing, without depending on the message facade. */
export interface MessageStatePort {
  readonly ports: Pick<MessageRuntimePorts<never>, 'store' | 'sessionId' | 'attention'>;
  get(id: string): MessageView;
  save(view: MessageView, state: Message['state']): void;
  terminal(message: Message): boolean;
}
