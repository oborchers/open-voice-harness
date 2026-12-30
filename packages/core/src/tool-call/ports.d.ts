import type {
  Call,
  CallerWord,
  Record as StateRecord,
  SessionId,
  ToolCallData,
} from '../contracts';

export interface ToolCallStorePort {
  transaction<T>(work: () => T): T;
  record(id: string): StateRecord | undefined;
  putRecord(record: Call): void;
  callByKey(
    id: SessionId,
    input: Pick<ToolCallData, 'taskId' | 'scope' | 'providerCallId'>,
  ): Call | undefined;
  interruptedCalls(id: SessionId, all: boolean, taskId?: ToolCallData['taskId']): Call[];
}

export interface OrphanCallStorePort {
  remoteMcp: { orphans(folder: string, loaded: readonly SessionId[]): Call[] };
  putRecord(record: Call): void;
}

export interface TaskToolResultsPort {
  taskCalls(id: SessionId, taskId: ToolCallData['taskId']): Call[];
}

export interface EffectStorePort extends ToolCallStorePort {
  external(id: SessionId, data: unknown): void;
  recordEvent(id: SessionId, type: string, data: unknown): void;
  callerWords(id: SessionId): CallerWord[];
}
