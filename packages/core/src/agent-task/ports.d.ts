import type {
  AgentResult,
  AttentionSignal,
  Clock,
  Identity,
  Scheduler,
  Record as StateRecord,
  SessionId,
  Snapshot,
  Task,
  TaskId,
  TranscriptEntry,
  TranscriptInput,
  ContentRef,
} from '../contracts';
import type { PendingInputs } from '../request';
import type { CancellationPresentation } from './cancellation';
import type { AcpOutput } from './output';
import type { UsageLedger } from '../usage';

export interface AgentTranscriptPort {
  transcript(id: SessionId, input: TranscriptInput): TranscriptEntry | undefined;
}

/** Collaboration toward message and inbox, bound by composition. */
export interface AgentTaskCollaborationPort {
  hasLinkedMessage(request: StateRecord): boolean;
  modelResultRead(session: SessionId, task: TaskId): ContentRef | undefined;
}

export interface AgentTaskStorePort extends AgentTranscriptPort {
  recordEvent(id: SessionId, type: string, data: unknown): void;
  snapshot(id: SessionId): Snapshot;
  record(id: string): StateRecord | undefined;
  putRecord(record: Task): void;
  mutate<T>(scope: string, key: string, fingerprint: string, work: () => T): T;
  taskPage(id: SessionId, limit: number, offset: number): { tasks: Task[]; total: number };
  usage: Pick<UsageLedger, 'acceptAgent'>;
  acpOutput: Pick<AcpOutput, 'page'>;
}

export type StoredTaskResult = AgentResult & Pick<Task['data'], 'agent' | 'title'>;

export interface AgentTaskPorts {
  store: AgentTaskStorePort;
  sessionId: SessionId;
  clock: Clock;
  ids: Identity;
  inputs: PendingInputs;
  attention: AttentionSignal;
  principal?: (name: string) => string;
  preferredAgent?: (() => string | null) | undefined;
  scheduler: Scheduler;
  startFailure: string;
  cancellation?: CancellationPresentation;
  silenceNotice?: string;
  queuedNotice?: string;
  /** Said for a task that waits until a session takes it. */
  waitingNotice?: string;
  /** Why a task failed that no session took in time. */
  notTaken?: string;
  attachments?: (
    ids: import('../contracts').AttachmentId[],
  ) => import('../contracts').AttachmentContent[];
}

/** Prepared submission data retained only for the accepted launch. */
export interface TaskLaunch {
  key: string;
  attachments: import('../contracts').AttachmentContent[];
  resumeSessionId?: string;
}
