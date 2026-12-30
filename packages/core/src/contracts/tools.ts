import type {
  ExternalEnvelope,
  ExternalInput,
  CallerWord,
  ForwardedAttachment,
  JsonValue,
  LiveTool,
  HostedTool,
  RuntimeFailure,
  TaskId,
  TranscriptAttachment,
} from './generated';

export interface McpInvocationOptions {
  attachmentSubmission?: true;
}

export interface McpCall {
  accepts?(name: string, input: JsonValue): boolean | Promise<boolean>;
  invoke(
    name: string,
    input: JsonValue,
    signal?: AbortSignal,
    options?: McpInvocationOptions,
  ): Promise<JsonValue>;
}
export type ToolHandler = (
  input: JsonValue,
  signal?: AbortSignal,
  context?: ToolExecutionContext,
) => Promise<JsonValue>;
/** Stores one base64 image of a tool or agent result, or says why it cannot be shown. */
export type ResultImageKeeper = (data: string) => TranscriptAttachment;
/** One stored result or message and its version. Never its text. */
export type ContentRef = { id: string; revision: number };
/** The reads with which a model fetches results and messages through a tool. */
export type FetchPath =
  'agent_result' | 'mcp_result' | 'conversation_updates' | 'inbox_tool' | 'task_request';
/** One fetched item and the read that fetched it. */
export type FetchedContent = ContentRef & { path: FetchPath };
/** A read names what it put into the result of the current tool call. */
export type Fetched = (path: FetchPath, items: readonly ContentRef[]) => void;

export interface ToolExecutionContext {
  invocationId?: string | undefined;
  approvalKey?: string | undefined;
  voiceCallId?: string | undefined;
  /**
   * The journalled conversation call that can track a remote task, for requests from a voice call
   * or a typed message. Its result returns to that conversation.
   */
  taskCallId?: string | undefined;
  /** Public ID of the conversation that owns the call. */
  conversationId?: string | undefined;
  /** Lazy list of the user's recent attachments. Only a server that wants them reads it. */
  attachments?: (() => ForwardedAttachment[]) | undefined;
  /** Lazy list of what the user last said or typed. Only a server that wants it reads it. */
  callerWords?: (() => CallerWord[]) | undefined;
  taskId?: TaskId | undefined;
  /** Stores the images of a result and returns it with notes in their place. */
  keepImages?: ((result: JsonValue) => JsonValue) | undefined;
  /** Present for journalled calls, which record what they fetched. */
  fetched?: Fetched | undefined;
  /**
   * Called synchronously, right before a request leaves for its peer. False means the call was
   * abandoned and nothing may be sent. True means the request now outlives the provider.
   */
  handOver?: (() => boolean) | undefined;
}
export interface ToolRegistration {
  /** `accepts` is the schema for arguments when the model is offered a narrower one. */
  register(definition: LiveTool, handler: ToolHandler, accepts?: LiveTool['parameters']): void;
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
export interface ToolBoundary {
  envelope(input: ExternalInput): ExternalEnvelope;
  /** Stores everything that `work` records in one write. */
  batch?<T>(work: () => T): T;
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
