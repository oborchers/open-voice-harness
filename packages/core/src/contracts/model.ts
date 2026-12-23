import type {
  AttachmentContent,
  LiveTool,
  ModelCapabilities,
  ModelStep,
  ModelTurn,
} from './generated';

export type ModelAttachmentSource = Omit<AttachmentContent, 'data'> & { load: () => string };

/** One model step only. OVH owns effects, call identity, history and repetition. */
export interface ModelProvider {
  capabilities?(signal: AbortSignal): Promise<ModelCapabilities>;
  turn(input: ModelTurn, signal: AbortSignal, onText?: (delta: string) => void): Promise<ModelStep>;
  turnWithAttachments?(
    input: ModelTurn,
    signal: AbortSignal,
    onText: (delta: string) => void,
    sources: readonly ModelAttachmentSource[],
  ): Promise<ModelStep>;
}
/** Platform supplies HTTP. Adapters never discover credentials or a global fetch. */
export type ModelHttp = (url: string | URL | Request, init?: RequestInit) => Promise<Response>;

/** Only the core gate may authorize and execute a frozen task catalog. */
export interface TaskEffectGate {
  run(
    call: import('./generated').TaskEffectCall,
    signal: AbortSignal,
    allowedTools: readonly string[],
  ): Promise<import('./generated').ExternalEnvelope | undefined>;
  cancel(taskId: import('./generated').TaskId): void;
}
/** A requested call under the identity its provider repeats it with. */
export interface RequestedCall {
  name: string;
  input: import('./generated').JsonValue;
  scope: string;
  providerCallId: string;
}
export interface ResolvedCall extends RequestedCall {
  /** Why the request cannot be sent as written. */
  rejection?: string;
}
export type ToolInputResolver = (calls: readonly RequestedCall[]) => ResolvedCall[];

export interface EffectRunOptions {
  /** The call fails with this reason before hooks, approval and dispatch. */
  rejection?: string | undefined;
  voice?: boolean;
  /** MCP and model callers use canonical JSON Schema rather than live-provider restrictions. */
  canonical?: boolean;
  retainResultSource?: boolean;
  signal?: AbortSignal;
  allowedTools?: readonly string[];
  /** Send a waiting receipt to a provider that needs one to continue its conversation. */
  onApprovalOpened?: (receipt: import('./generated').ExternalEnvelope) => void;
  /** Queue a fresh effect while the journal can already report its requested state. */
  schedule?: ToolSchedule;
  /** Called after authorization when the journal has marked the effect running. */
  onStarted?: () => void;
  /** Called when a request has left for its peer. Provider events no longer cancel the call. */
  onHandOver?: () => void;
  /** Persist a dependent record in the same transaction as the outcome. */
  onFinished?: (result: import('./generated').ExternalEnvelope) => void;
}

export interface EffectApproval {
  required(name: string): boolean;
  ask(
    callId: import('./generated').CallId,
    data: Omit<import('./generated').ToolCallData, 'result'>,
    options: Pick<EffectRunOptions, 'signal' | 'onApprovalOpened'>,
  ): Promise<string | undefined>;
}

export type ToolSchedule = <T>(
  run: () => Promise<T>,
  /** Release the ordering slot without finishing or cancelling the underlying effect. */
  detached?: Promise<void>,
) => Promise<T>;

/** Ordered execution of one model response through the owning effect gate. */
export type ToolBatchRunner = <T>(
  calls: ModelStep['toolCalls'],
  tools: readonly LiveTool[],
  run: (call: ModelStep['toolCalls'][number], index: number) => Promise<T>,
) => Promise<T[]>;

/** One provider HTTP attempt. Dispatch can be billable even when the response is lost. */
export type ModelUsageObserver = (
  credentialed: boolean,
) => (usage: {
  inputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
  usd?: number;
  estimated?: true;
}) => void;
