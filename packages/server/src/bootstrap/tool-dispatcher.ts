import { externalEnvelope, profileText } from '@ovh/core';
import { DelegationFailures } from './delegation-failure';
import { RepeatedReads } from './repeated-reads';
import { previewsAgentFolder, runtimeErrorClass, voiceToolName } from '@ovh/core/contracts';
import { ToolOrder } from '@ovh/agents';
import type { EffectGate, Store } from '@ovh/core';
import type {
  LiveAdapter,
  LiveEvent,
  SessionId,
  ExternalEnvelope,
  JsonValue,
  LiveTool,
  ToolSchedule,
  Scheduler,
  RuntimeConfig,
  RuntimeFailure,
} from '@ovh/core/contracts';

type ToolRequest = Extract<LiveEvent, { type: 'toolRequested' }>;
function correlation(event: ToolRequest) {
  return { scope: `live:${event.callScope}`, providerCallId: event.callId };
}
interface PendingCall {
  key: string;
  event: ToolRequest;
  abort: AbortController;
  deferred?: true;
  /** The request left for its peer. No provider event cancels it from then on. */
  sent?: true;
  /** The model withdrew a sent call. Its result goes to the conversation, not to the model. */
  cancelled?: true;
  approvalReceipt?: true;
  slot: { promise: Promise<void>; resolve(): void };
  clearTimers?: () => void;
}

export class ToolDispatcher {
  private generation: number | undefined;
  private closed = false;
  private order = new ToolOrder();
  private readonly pending = new Map<string, PendingCall>();
  private readonly batches = new Map<string, PendingCall[]>();
  private readonly repeated: RepeatedReads;
  private readonly failures: DelegationFailures;
  private readonly unsubscribers: (() => void)[];
  constructor(
    private readonly options: {
      store: Store;
      sessionId: SessionId;
      live: LiveAdapter;
      adapterId: () => string;
      gate: EffectGate;
      now: () => string;
      stop: () => void;
      background?: {
        scheduler: Scheduler;
        profile(): RuntimeConfig['profile'];
        result(name: string, result: ExternalEnvelope): void;
        warmCatalog(): void;
      };
      allowed?: (name: string, input: JsonValue) => boolean;
      resolveInput?: (name: string, input: JsonValue) => JsonValue;
      tools?(): LiveTool[];
      canonical?(): boolean;
      reads?: (name: string, input: JsonValue) => boolean;
    },
  ) {
    this.failures = new DelegationFailures(options);
    this.repeated = new RepeatedReads({
      live: options.live,
      reads: options.reads,
      envelope: (id, text, source) => this.envelope(id, text, source),
    });
    this.unsubscribers = [
      options.live.subscribe((event) => this.event(event)),
      options.store.subscribe((event) => {
        if (event.sessionId === options.sessionId && event.type === 'connection.provider')
          this.interrupt(event.source === 'audio');
      }),
    ];
  }
  private envelope(id: string, text: string, source: string): ExternalEnvelope {
    return externalEnvelope(this.options.store, this.options.sessionId, {
      id,
      text,
      source,
      kind: 'tool_result',
      time: this.options.now(),
    });
  }
  private event(event: LiveEvent): void {
    if (
      this.closed ||
      !this.options.store.accepts(this.options.sessionId, { providerGen: event.providerGen })
    )
      return;
    if (event.type === 'ready') {
      this.failures.reset();
      this.generation = event.providerGen;
      this.options.background?.warmCatalog();
    } else if (event.type === 'closed')
      this.interrupt(true, ['expired', 'renewal', 'go_away'].includes(event.reason ?? ''));
    else if (event.type === 'toolRequested' && this.generation === event.providerGen)
      this.request(event);
    else if (event.type === 'toolCancelled') this.cancel(event);
    else if (event.type === 'delegationFailed') this.delegationFailed(event);
    else if (event.type === 'providerEvent') this.delegationSeen(event);
    else if (event.type === 'hostedToolResult') this.hostedResult(event);
  }
  private cancel(event: Extract<LiveEvent, { type: 'toolCancelled' }>): void {
    for (const entry of this.pending.values()) {
      if (entry.event.providerGen !== event.providerGen || entry.event.callId !== event.callId)
        continue;
      if (this.handedOver(entry)) {
        entry.cancelled = true;
        continue;
      }
      entry.abort.abort();
      this.release(entry);
    }
  }
  private hostedResult(event: Extract<LiveEvent, { type: 'hostedToolResult' }>): void {
    const adapter = this.options.adapterId();
    this.options.store.hostedOnce(
      this.options.sessionId,
      JSON.stringify([adapter, event.id]),
      () => {
        this.envelope(event.id, event.text, `${adapter}:${event.source}`);
        this.options.store.transcript(this.options.sessionId, {
          role: 'agent',
          origin: 'agent',
          hearing: 'received',
          text: '',
          toolEvent: {
            kind: 'tool_result',
            source: event.source,
            tool: event.name,
            state: 'completed',
            detail: event.text,
          },
        });
      },
    );
  }
  private delegationSeen(event: Extract<LiveEvent, { type: 'providerEvent' }>): void {
    if (event.delegationId) this.failures.seen(event.delegationId);
  }
  private delegationFailed(event: Extract<LiveEvent, { type: 'delegationFailed' }>): void {
    const { background } = this.options;
    if (!background || this.generation !== event.providerGen) return;
    try {
      this.failures.failed(event.delegationId, background.profile(), this.options.now());
    } catch (error) {
      this.failure('provider', 'tool.result_delivery', error);
    }
  }
  private request(event: ToolRequest): void {
    const key = JSON.stringify([event.providerGen, event.callScope, event.callId]);
    if (this.pending.has(key)) return;
    const pending = {
      key,
      event,
      abort: new AbortController(),
      slot: Promise.withResolvers<void>(),
    };
    this.pending.set(key, pending);
    if (!event.batchSize) {
      void this.run([pending]);
      return;
    }
    const batchKey = JSON.stringify([
      event.providerGen,
      event.callScope,
      event.toolRoundId ?? event.responseId,
    ]);
    const group = this.batches.get(batchKey) ?? [];
    group.push(pending);
    if (group.length < event.batchSize) this.batches.set(batchKey, group);
    else {
      this.batches.delete(batchKey);
      void this.run(group);
    }
  }
  private async run(group: PendingCall[]): Promise<void> {
    const first = group[0]!.event;
    const round = first.toolRoundId ?? (first.responseId || (first.batchSize ? first.callId : ''));
    const toolRoundId = round
      ? JSON.stringify([first.providerGen, first.callScope, round])
      : undefined;
    const calls = group.map(({ event }) => {
      const input = parseArguments(event.arguments);
      return { name: event.name, input: this.options.resolveInput?.(event.name, input) ?? input };
    });
    const preview = previewsAgentFolder(calls);
    try {
      await this.order.batch(
        calls,
        this.options.tools?.() ?? [],
        async ({ input }, index, schedule) => {
          const entry = group[index]!;
          const { event, abort } = entry;
          if (abort.signal.aborted) return;
          try {
            const denied = preview && event.name === 'agent_submit';
            const result = await this.dispatch(entry, input, schedule, toolRoundId, denied);
            if (result && !entry.approvalReceipt && !entry.deferred && !abort.signal.aborted)
              this.deliver(entry, input, result);
          } finally {
            this.release(entry);
          }
        },
      );
    } catch (error) {
      if (
        group.some(
          ({ event, abort }) => !abort.signal.aborted && this.generation === event.providerGen,
        )
      ) {
        this.failure('internal', 'tool.dispatch', error);
        this.interrupt();
      }
    }
  }
  private failure(
    category: RuntimeFailure['category'],
    location: RuntimeFailure['location'],
    error: unknown,
  ): void {
    this.options.store.runtimeFailure(this.options.sessionId, {
      category,
      location,
      errorClass: runtimeErrorClass(error),
    });
  }
  private release(entry: PendingCall): void {
    entry.clearTimers?.();
    if (this.pending.get(entry.key) === entry) this.pending.delete(entry.key);
  }
  private dispatch(
    entry: PendingCall,
    input: JsonValue,
    schedule: ToolSchedule,
    toolRoundId: string | undefined,
    denied: boolean,
  ) {
    const {
      event,
      abort: { signal },
    } = entry;
    return this.options.gate.run(
      {
        ...correlation(event),
        providerGen: event.providerGen,
        ...(toolRoundId ? { toolRoundId } : {}),
        name: event.name,
        input,
      },
      () => !this.closed && !signal.aborted,
      {
        signal,
        schedule: (run) => schedule(run, entry.slot.promise),
        onApprovalOpened: (receipt) => {
          entry.approvalReceipt = true;
          this.submit(event, receipt);
        },
        onStarted: () => this.watch(entry),
        onHandOver: () => {
          entry.sent = true;
        },
        onFinished: (result) => {
          if (entry.deferred || entry.approvalReceipt)
            this.options.background?.result(voiceToolName(event.name, input), result);
        },
        voice: true,
        ...(this.options.canonical?.() ? { canonical: true, retainResultSource: true } : {}),
        ...(denied || (this.options.allowed && !this.options.allowed(event.name, input))
          ? { allowedTools: [] }
          : {}),
      },
    );
  }
  private watch(entry: PendingCall): void {
    if (entry.event.name === 'status') return;
    const { event } = entry;
    const background = this.options.background;
    if (!background) return;
    const profile = background.profile();
    const suffix = /^de(?:-|$)/i.test(profile.language ?? '') ? '_de' : '';
    const progress = profile.strings['tool_progress' + suffix];
    const wait = profile.tools?.live_wait_ms ?? 12000;
    const interval = profile.tools?.live_progress_ms ?? 2000;
    const cancelProgress =
      progress && interval > 0 && (!wait || interval < wait)
        ? background.scheduler.after(interval, () => {
            if (this.generation !== event.providerGen) return;
            try {
              const text = profileText(progress);
              if (this.options.live.toolProgress) this.options.live.toolProgress(text);
              else this.options.live.inject(text, 'spoken');
            } catch (error) {
              this.failure('provider', 'tool.progress', error);
            }
          })
        : undefined;
    const cancelWait =
      wait > 0
        ? background.scheduler.after(wait, () =>
            this.detach(entry, profile.strings['tool_pending' + suffix]),
          )
        : undefined;
    entry.clearTimers = () => {
      cancelProgress?.();
      cancelWait?.();
    };
  }
  private detach(entry: PendingCall, instruction: string | undefined): void {
    const { event } = entry;
    if (this.generation !== event.providerGen || entry.abort.signal.aborted) return;
    if (!this.deferRunning(entry) || entry.approvalReceipt) return;
    const result = this.envelope(
      `pending:${event.callId}`,
      JSON.stringify({ status: 'pending', message: instruction }),
      `tool:${event.name}`,
    );
    this.submit(event, result, false);
  }
  private deferRunning(entry: PendingCall): boolean {
    if (entry.event.name === 'status') return false;
    try {
      if (!this.options.gate.defer(correlation(entry.event))) return false;
    } catch (error) {
      this.failure('internal', 'tool.journal', error);
      return false;
    }
    entry.deferred = true;
    entry.clearTimers?.();
    entry.slot.resolve();
    return true;
  }
  /** A sent request outlives the call, so it holds the runtime until its result is placed. */
  get hasDeferred(): boolean {
    return [...this.pending.values()].some(({ deferred, sent }) => deferred || sent);
  }
  private current(event: ToolRequest): boolean {
    return (
      !this.closed &&
      this.generation === event.providerGen &&
      this.options.store.accepts(this.options.sessionId, { providerGen: event.providerGen })
    );
  }
  /** A finished result goes to its model. A sent call that lost its model announces it once instead. */
  private deliver(entry: PendingCall, input: JsonValue, result: ExternalEnvelope): void {
    const { event } = entry;
    if (this.current(event) && !entry.cancelled)
      this.submit(event, this.repeated.shorten(event, input, result));
    else if (entry.sent) this.options.background?.result(voiceToolName(event.name, input), result);
  }
  /** A sent request is never cancelled by a provider event. It continues unattached. */
  private handedOver(entry: PendingCall): boolean {
    if (!entry.sent) return false;
    this.deferRunning(entry);
    return true;
  }
  private submit(event: ToolRequest, result: ExternalEnvelope, interruptOnFailure = true): void {
    if (this.current(event)) {
      try {
        this.options.live.submitToolResult(event.callId, result, event.providerGen);
      } catch (error) {
        this.failure('provider', 'tool.result_delivery', error);
        // Deferred results can still arrive through the back-channel.
        if (interruptOnFailure) this.interrupt();
      }
    }
  }
  private interrupt(preserveApprovals = false, preserveRunning = false): void {
    this.generation = undefined;
    for (const entry of this.pending.values()) {
      if (!this.closed && (entry.deferred || (preserveApprovals && entry.approvalReceipt)))
        continue;
      if (!this.closed && this.handedOver(entry)) continue;
      if (preserveRunning && this.options.background && this.deferRunning(entry)) continue;
      entry.abort.abort();
      this.release(entry);
    }
    this.batches.clear();
    this.order = this.order.follow();
    this.options.stop();
  }
  endCall(): void {
    this.interrupt();
  }
  close(): void {
    this.closed = true;
    this.interrupt();
    this.unsubscribers.forEach((unsubscribe) => unsubscribe());
  }
}

function parseArguments(value: string): JsonValue {
  try {
    return JSON.parse(value) as JsonValue;
  } catch {
    return value;
  }
}
