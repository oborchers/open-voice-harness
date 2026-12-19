import type {
  PendingInput,
  RequestAnswer,
  Record as StateRecord,
  RuntimeFailure,
  SessionId,
  Snapshot,
  TranscriptEntry,
  TranscriptInput,
} from '../contracts';

/** Request persistence and shared write commands supplied by composition. */
export interface RequestStorePort {
  watermark(): number;
  openRequests(id: SessionId): Snapshot['requests'];
  record(id: string): StateRecord | undefined;
  putRecord(record: StateRecord): void;
  transaction<T>(work: () => T): T;
  recordEvent(id: SessionId, type: string, data: unknown): void;
  runtimeFailure(id: SessionId, failure: RuntimeFailure): void;
  transcript(id: SessionId, input: TranscriptInput): TranscriptEntry | undefined;
  voice: { deliveryGeneration(id: SessionId): number };
  conversations: { history(id: SessionId): TranscriptEntry[] };
}

/** Request recovery asks message about reciprocal links without importing it. */
export interface RequestMessageQueryPort {
  hasLinkedMessage(request: StateRecord): boolean;
}

export type Entry = {
  input: PendingInput;
  deliveryCallGen: number;
  callback: (answer: RequestAnswer) => Promise<void>;
  cancel: () => void;
  answer?: RequestAnswer;
  submitted?: RequestAnswer;
  forwardFailed?: boolean;
  conflict?: string;
  forwarding?: Promise<void>;
  taskEnded?: boolean;
  agentPermission?: boolean;
};
