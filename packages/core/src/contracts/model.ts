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
export interface EffectRunOptions {
  voice?: boolean;
  /** MCP and model callers use canonical JSON Schema rather than live-provider restrictions. */
  canonical?: boolean;
  retainResultSource?: boolean;
  signal?: AbortSignal;
  allowedTools?: readonly string[];
  /** Wait for a user decision before scheduling a validated effect. */
  approve?: (call: import('./generated').Call) => Promise<boolean>;
  /** Queue a fresh effect while the journal can already report its requested state. */
  schedule?: ToolSchedule;
}

export type ToolSchedule = <T>(run: () => Promise<T>) => Promise<T>;

/** Ordered execution of one model response through the owning effect gate. */
export type ToolBatchRunner = <T>(
  calls: ModelStep['toolCalls'],
  tools: readonly LiveTool[],
  run: (call: ModelStep['toolCalls'][number], index: number) => Promise<T>,
) => Promise<T[]>;
