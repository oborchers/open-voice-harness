import type {
  AgentId,
  TaskId,
  JsonValue,
  ExternalEnvelope,
  LiveCapabilities,
  LiveConnect,
  InjectionMode,
  AgentCapabilities,
  AgentSubmission,
  AgentAcceptance,
  AgentStatus,
} from './generated';

export interface Statement {
  run(...values: (string | number | null)[]): void;
  get(...values: (string | number | null)[]): unknown;
  all(...values: (string | number | null)[]): unknown[];
}
export interface DatabasePort {
  exec(sql: string): void;
  query(sql: string): Statement;
  transaction<T>(work: () => T): T;
  close(): void;
}
export interface Clock {
  now(): string;
}
export interface Identity {
  next(prefix: string): string;
}
export interface Digest {
  hash(text: string): string;
}

export interface LiveAdapter {
  readonly capabilities: LiveCapabilities;
  connect(input: LiveConnect): void;
  inject(envelope: ExternalEnvelope, mode: InjectionMode): void;
  submitToolResult(callId: string, envelope: ExternalEnvelope): void;
  cancelResponse(): void;
  close(): void;
}
export interface AgentBackend {
  readonly capabilities: AgentCapabilities;
  listAgents(): AgentId[];
  submit(input: AgentSubmission): AgentAcceptance;
  status(taskId: TaskId): AgentStatus;
  cancel(taskId: TaskId): 'requested';
  close(): void;
}
export interface ToolInvoker {
  invoke(name: string, input: JsonValue): ExternalEnvelope;
}
