import { externalEnvelope } from './envelope';
import { ToolCalls } from './tool-calls';
import { EffectExecution } from './effect-execution';
import type { EffectExecutor, EffectPermit } from './contracts/effect-executor';
import type {
  ExternalEnvelope,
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
  async run(
    input: Omit<ToolCallData, 'result'>,
    acceptsResult: () => boolean = () => true,
    options: EffectRunOptions = {},
  ): Promise<ExternalEnvelope | undefined> {
    if (this.closed) return;
    options.signal?.throwIfAborted();
    const { call, fresh } = this.journal.prepare(input);
    if (!fresh) {
      const data = this.journal.data(call);
      if (data.name !== input.name || JSON.stringify(data.input) !== JSON.stringify(input.input))
        return this.failure(call.id, input.name, 'failed', 'Call correlation conflict');
      if (call.state === 'unknown')
        return this.failure(
          call.id,
          input.name,
          'unknown',
          'Interrupted call will not be repeated',
        );
      if (data.result)
        return externalEnvelope(this.options.store, this.options.sessionId, data.result);
      return;
    }
    this.journal.running(call);
    const result = await this.execution.invoke(input.name, input.input, call.id, {
      ...options,
      model: options.canonical === true || input.taskId !== undefined,
      background: backgroundCall(input),
    });
    if (this.closed || !acceptsResult()) return;
    const status = (JSON.parse(result.text) as { status: string }).status;
    const state = status === 'succeeded' ? 'succeeded' : status === 'denied' ? 'denied' : 'failed';
    this.journal.finish(call, result, state);
    return result;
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
