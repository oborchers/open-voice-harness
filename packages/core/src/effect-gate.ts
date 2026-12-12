import { externalEnvelope } from './envelope';
import { ToolCalls } from './tool-calls';
import { EffectExecution } from './effect-execution';
import type { EffectExecutor, EffectPermit } from './contracts/effect-executor';
import type {
  ExternalEnvelope,
  Call,
  Identity,
  JsonValue,
  SessionId,
  ToolBoundary,
  ToolCallData,
  EffectRunOptions,
  TaskId,
} from './contracts';
import type { Store } from './store';

function executionPermit(): EffectPermit {
  return {} as EffectPermit;
}

/** Owns authorization and execution. Provider correlation adds the existing durable journal. */
export class EffectGate {
  private readonly journal: ToolCalls;
  private readonly execution: EffectExecution;
  private closed = false;
  constructor(
    private readonly options: {
      store: Store;
      sessionId: SessionId;
      identity: Identity;
      executor: EffectExecutor;
      boundary: ToolBoundary;
    },
  ) {
    this.journal = new ToolCalls(options.store, options.sessionId, options.identity);
    this.execution = new EffectExecution(options.executor, executionPermit(), options.boundary);
  }
  /** Direct calls retain their original unjournalled identity and cancellation scopes. */
  invoke(
    name: string,
    input: JsonValue,
    callId?: string,
    background = false,
    signal?: AbortSignal,
  ) {
    return this.execution.invoke(name, input, callId, {
      background,
      ...(signal ? { signal } : {}),
    });
  }
  /** Server-side model tools use their canonical argument schemas. */
  invokeModel(name: string, input: JsonValue, signal?: AbortSignal) {
    return this.execution.invoke(name, input, undefined, {
      background: true,
      model: true,
      ...(signal ? { signal } : {}),
    });
  }
  async run(
    input: Omit<ToolCallData, 'result'>,
    acceptsResult: () => boolean = () => true,
    options: EffectRunOptions = {},
  ): Promise<ExternalEnvelope | undefined> {
    if (this.closed) return;
    options.signal?.throwIfAborted();
    const signal = options.callSignal;
    signal?.throwIfAborted();
    const { call, fresh } = this.journal.prepare(input);
    if (!fresh) return this.repeat(call, input);
    const cancel = () => this.journal.cancel(call.id);
    signal?.addEventListener('abort', cancel, { once: true });
    try {
      const result = await this.execute(call, input, options);
      if (signal?.aborted) return;
      return this.finish(call, result, acceptsResult);
    } catch (error) {
      if (!signal?.aborted) throw error;
    } finally {
      signal?.removeEventListener('abort', cancel);
    }
  }
  private execute(call: Call, input: Omit<ToolCallData, 'result'>, options: EffectRunOptions) {
    const onStart = () => this.journal.running(call);
    if (!options.callSignal) onStart();
    return this.execution.invoke(input.name, input.input, call.id, {
      ...options,
      model: options.canonical === true || input.taskId !== undefined,
      background: backgroundCall(input),
      ...(input.taskId ? { taskId: input.taskId } : {}),
      ...(options.callSignal ? { onStart, signal: options.callSignal } : {}),
    });
  }
  private finish(call: Call, result: ExternalEnvelope, acceptsResult: () => boolean) {
    if (this.closed || !acceptsResult()) return;
    const status = (JSON.parse(result.text) as { status: string }).status;
    const state =
      (['succeeded', 'denied', 'unknown'] as const).find((state) => state === status) ?? 'failed';
    this.journal.finish(call, result, state);
    return result;
  }
  private repeat(call: Call, input: Omit<ToolCallData, 'result'>): ExternalEnvelope | undefined {
    const data = this.journal.data(call);
    if (data.name !== input.name || JSON.stringify(data.input) !== JSON.stringify(input.input))
      return this.failure(call.id, input.name, 'failed', 'Call correlation conflict');
    if (
      call.state === 'unknown' &&
      data.result &&
      (JSON.parse(data.result.text) as { status?: string }).status === 'unknown'
    )
      return externalEnvelope(this.options.store, this.options.sessionId, data.result);
    if (call.state === 'unknown' || call.state === 'cancelled')
      return this.failure(call.id, input.name, call.state, 'Interrupted call will not be repeated');
    if (data.result)
      return externalEnvelope(this.options.store, this.options.sessionId, data.result);
  }
  private failure(id: string, name: string, status: string, error: string): ExternalEnvelope {
    return this.options.boundary.envelope({
      id,
      source: `tool:${name}`,
      kind: 'tool_result',
      time: this.options.boundary.now(),
      text: JSON.stringify({ status, error }),
    });
  }
  interrupt(): void {
    this.journal.interrupt();
  }
  cancel(taskId?: TaskId): void {
    if (taskId) this.journal.interrupt(false, taskId);
    else this.execution.cancel();
  }
  close(): void {
    this.closed = true;
    this.execution.close();
  }
}

function backgroundCall(input: Omit<ToolCallData, 'result'>): boolean {
  return input.taskId !== undefined || input.typedMessageId !== undefined;
}
