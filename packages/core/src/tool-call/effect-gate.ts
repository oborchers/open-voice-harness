import { externalEnvelope } from '../envelope';
import { ToolCalls } from './calls';
import { EffectExecution } from './effect-execution';
import { conversationId } from '../backend-contracts';
import { runtimeErrorClass, voiceToolName } from '../contracts';
import type { EffectExecutor, EffectPermit } from '../contracts/effect-executor';
import type {
  ExternalEnvelope,
  FetchedContent,
  ForwardedAttachment,
  Call,
  Identity,
  JsonValue,
  LoadedSkill,
  ResultImageKeeper,
  SessionId,
  ToolBoundary,
  ToolCallData,
  EffectApproval,
  EffectRunOptions,
  TaskId,
} from '../contracts';
import type { EffectStorePort } from './ports';

function executionPermit(): EffectPermit {
  return {} as EffectPermit;
}

const noApprovalChannel = 'Tool approval requires an interactive conversation';

/** Owns authorization and execution. Provider correlation adds the existing durable journal. */
export class EffectGate {
  private readonly journal: ToolCalls;
  private readonly execution: EffectExecution;
  private closed = false;
  constructor(
    private readonly options: {
      store: EffectStorePort;
      sessionId: SessionId;
      identity: Identity;
      executor: EffectExecutor;
      boundary: ToolBoundary;
      approval?: EffectApproval;
      toolSource?(name: string): string | undefined;
      toolDisplayName?(name: string): string | undefined;
      /** The listed skill that a call of this tool loads. */
      toolSkill?(name: string, input: JsonValue): LoadedSkill | undefined;
      /** References to the user's recent attachments and to the files the arguments name. */
      attachments?: ((input: JsonValue) => ForwardedAttachment[]) | undefined;
      /** Stores the images of a journalled call for its conversation entry. */
      images?: ResultImageKeeper | undefined;
    },
  ) {
    this.journal = new ToolCalls(options.store, options.sessionId, options.identity);
    this.execution = new EffectExecution(options.executor, executionPermit(), options.boundary);
  }
  /** Direct calls retain their original unjournalled identity and cancellation scopes. */
  async invoke(
    name: string,
    input: JsonValue,
    callId?: string,
    background = false,
    signal?: AbortSignal,
  ) {
    const result = await this.execution.invoke(name, input, callId, {
      ...this.owner(input),
      background,
      approvalDenial: this.directApprovalDenial(name),
      ...(signal ? { signal } : {}),
    });
    return result.envelope;
  }
  /** Server-side model tools use their canonical argument schemas. */
  async invokeModel(name: string, input: JsonValue, signal?: AbortSignal) {
    const result = await this.execution.invoke(name, input, undefined, {
      ...this.owner(input),
      background: true,
      model: true,
      approvalDenial: this.directApprovalDenial(name),
      ...(signal ? { signal } : {}),
    });
    return result.envelope;
  }
  async run(
    input: Omit<ToolCallData, 'result'>,
    acceptsResult: () => boolean = () => true,
    options: EffectRunOptions = {},
  ): Promise<ExternalEnvelope | undefined> {
    if (this.closed) return;
    const signal = options.signal;
    signal?.throwIfAborted();
    const { call, fresh } = this.prepare(input);
    if (!fresh) return this.repeat(call, input);
    const cancel = () => {
      if (!this.closed) this.journal.cancel(call.id);
    };
    signal?.addEventListener('abort', cancel, { once: true });
    try {
      const result = await this.execute(call, options);
      if (this.closed) return;
      if (!result || !acceptsResult()) {
        cancel();
        return;
      }
      const envelope = this.options.store.transaction(() => {
        const stored = result.transient ? undefined : result.envelope;
        if (!this.journal.finish(call, stored, result.state, { attachments: result.attachments }))
          return;
        options.onFinished?.(result.envelope);
        return result.envelope;
      });
      if (envelope) this.recordFetched(call.id, result);
      return envelope;
    } catch (error) {
      cancel();
      if (!signal?.aborted) throw error;
    } finally {
      signal?.removeEventListener('abort', cancel);
    }
  }
  /** IDs and versions only. A failed write changes nothing about the call. */
  private recordFetched(
    callId: string,
    { state, fetched: items }: { state: Call['state']; fetched: readonly FetchedContent[] },
  ): void {
    if (state !== 'succeeded' || !items.length) return;
    try {
      const { store, sessionId } = this.options;
      store.recordEvent(sessionId, 'content.fetched', { callId, items });
    } catch (error) {
      console.warn('Fetched content was not recorded', runtimeErrorClass(error));
    }
  }
  private prepare(input: Omit<ToolCallData, 'result'>) {
    const name = voiceToolName(input.name, input.input);
    const source = this.options.toolSource?.(name);
    const displayName = this.options.toolDisplayName?.(name);
    const skill = this.options.toolSkill?.(input.name, input.input);
    return this.journal.prepare({
      ...input,
      ...(source && source !== 'mcp:catalog' ? { source } : {}),
      ...(displayName ? { displayName } : {}),
      ...(skill ? { skill } : {}),
    });
  }
  private conversation(): string {
    return conversationId(this.options.sessionId);
  }
  /** The attachment list and the caller's words are read only when a call needs them. */
  private owner(input: JsonValue) {
    const list = this.options.attachments?.bind(this.options);
    const attachments = list && (() => list(input));
    const callerWords = () => this.options.store.callerWords(this.options.sessionId);
    return {
      owner: {
        conversationId: this.conversation(),
        callerWords,
        ...(attachments ? { attachments } : {}),
      },
    };
  }
  private directApprovalDenial(name: string): string | undefined {
    if (this.options.approval?.required(name)) return noApprovalChannel;
  }
  private async execute(call: Call, options: EffectRunOptions) {
    const input = this.journal.data(call);
    const context = {
      ...options,
      ...this.owner(input.input),
      ...(this.options.images ? { images: this.options.images } : {}),
      model: options.canonical === true || input.taskId !== undefined,
      background: options.signal !== undefined || backgroundCall(input),
      typed: input.typedMessageId !== undefined,
      ...(input.taskId ? { taskId: input.taskId } : {}),
      onStart: () => {
        if (!this.journal.running(call, this.options.boundary.now()))
          throw new Error('Tool execution interrupted');
        options.onStarted?.();
      },
      handOver: () => this.handOver(call, options),
    };
    const approval = this.options.approval;
    let approvalDenial: string | undefined;
    if (
      !options.rejection &&
      approval?.required(input.name) &&
      this.execution.accepts(input.name, input.input, context)
    ) {
      this.journal.waitingForApproval(call);
      approvalDenial = await approval.ask(call.id, structuredClone(input), options);
    }
    const run = async () => {
      try {
        return await this.execution.invoke(input.name, input.input, call.id, {
          ...context,
          approvalDenial,
        });
      } catch (error) {
        if (!options.signal?.aborted) throw error;
      }
    };
    return !approvalDenial && options.schedule ? options.schedule(run) : run();
  }
  /**
   * The last synchronous check before a request leaves. An abandoned call is cancelled with a
   * recorded delivery of not_sent. Once handed over, provider events no longer cancel the call.
   */
  private handOver(call: Call, options: EffectRunOptions): boolean {
    if (this.closed || options.signal?.aborted) {
      this.notSent(call);
      return false;
    }
    options.onHandOver?.();
    return true;
  }
  private notSent(call: Call): void {
    if ((this.options.store.record(call.id) as Call | undefined)?.state === 'cancelled') return;
    const { boundary } = this.options;
    const envelope = boundary.envelope({
      id: call.id,
      source: `tool:${this.journal.data(call).name}`,
      kind: 'tool_result',
      time: boundary.now(),
      text: JSON.stringify({
        status: 'cancelled',
        delivery: 'not_sent',
        reason: 'abandoned_before_dispatch',
      }),
    });
    this.journal.finish(call, envelope, 'cancelled', { abandoned: true });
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
    if (data.name === 'status' || data.name === 'recall')
      return this.failure(
        call.id,
        input.name,
        'failed',
        `Read the ${data.name === 'status' ? 'status' : 'past'} again with a new tool call`,
      );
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
  defer(input: Pick<ToolCallData, 'scope' | 'providerCallId'>): boolean {
    return this.journal.defer(input);
  }
  cancel(taskId?: TaskId): void {
    if (taskId) this.journal.interrupt(false, taskId);
    else this.execution.cancel();
  }
  close(): void {
    this.closed = true;
    this.journal.interrupt(true);
    this.execution.close();
  }
}

function backgroundCall(input: Omit<ToolCallData, 'result'>): boolean {
  return input.taskId !== undefined || input.typedMessageId !== undefined;
}
