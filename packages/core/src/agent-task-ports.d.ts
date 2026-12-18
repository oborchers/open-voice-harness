import type {
  AgentResult,
  Record as StateRecord,
  SessionId,
  Snapshot,
  Task,
  TaskId,
  TranscriptEntry,
  TranscriptInput,
} from './contracts';
import type { AcpOutput } from './acp-output';
import type { UsageLedger } from './usage';

export interface AgentTranscriptPort {
  transcript(id: SessionId, input: TranscriptInput): TranscriptEntry | undefined;
}

/** Only the read-preference commands used when a task result reaches the model. */
export interface AgentResultReadPort {
  transaction<T>(work: () => T): T;
  recordEvent(id: SessionId, type: string, data: unknown): void;
  conversations: {
    inbox: {
      outcomeRevision(session: SessionId, id: TaskId): { id: string; revision: number } | undefined;
      preferences: { markRead(id: string, revision: number): boolean };
    };
  };
}

export interface AgentTaskStorePort extends AgentTranscriptPort, AgentResultReadPort {
  snapshot(id: SessionId): Snapshot;
  record(id: string): StateRecord | undefined;
  putRecord(record: StateRecord): void;
  mutate<T>(scope: string, key: string, fingerprint: string, work: () => T): T;
  taskPage(id: SessionId, limit: number, offset: number): { tasks: Task[]; total: number };
  usage: Pick<UsageLedger, 'acceptAgent'>;
  acpOutput: Pick<AcpOutput, 'page'>;
}

export type StoredTaskResult = AgentResult & Pick<Task['data'], 'agent' | 'title'>;
