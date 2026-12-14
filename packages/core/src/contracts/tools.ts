import type {
  ExternalEnvelope,
  ExternalInput,
  JsonValue,
  LiveTool,
  HostedTool,
  RuntimeFailure,
  TaskId,
} from './generated';

export interface McpCall {
  accepts?(name: string, input: JsonValue): boolean | Promise<boolean>;
  invoke(
    name: string,
    input: JsonValue,
    signal?: AbortSignal,
    options?: { attachmentSubmission: true },
  ): Promise<JsonValue>;
}
export type ToolHandler = (
  input: JsonValue,
  signal?: AbortSignal,
  context?: {
    approvalKey?: string | undefined;
    voiceCallId?: string | undefined;
    taskId?: TaskId | undefined;
  },
) => Promise<JsonValue>;
export interface ToolRegistration {
  register(definition: LiveTool, handler: ToolHandler): void;
}
export type SearchBackend = (registry: ToolRegistration) => HostedTool[];
export interface ToolInvocation {
  invoke(
    name: string,
    input: JsonValue,
    callId?: string,
    background?: boolean,
    signal?: AbortSignal,
  ): Promise<ExternalEnvelope>;
}
export interface ToolService extends ToolRegistration, ToolInvocation {
  definitions(): LiveTool[];
}
export interface ToolBoundary {
  envelope(input: ExternalInput): ExternalEnvelope;
  now(): string;
  next(): string;
  before(
    callId: string,
    name: string,
    input: JsonValue,
    origin: { source: string; approvalKey?: string | undefined },
    signal?: AbortSignal,
  ): Promise<{ allowed: boolean; reason: string }>;
  event(type: string, data: JsonValue): void;
  failure?(failure: RuntimeFailure): void;
  diagnostic?(
    type: string,
    data: { id: string; name: string; durationMs: number },
    error: string,
  ): void;
}

export type SearchHttp = (url: URL, init: RequestInit) => Promise<Response>;
