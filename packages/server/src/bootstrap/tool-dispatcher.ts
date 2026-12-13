import { externalEnvelope } from '@ovh/core';
import { ToolOrder } from '@ovh/agents';
import type { EffectGate, Store } from '@ovh/core';
import type { builtinApproval } from './builtin-approval';
import type {
  LiveAdapter,
  LiveEvent,
  SessionId,
  ExternalEnvelope,
  JsonValue,
  LiveTool,
  ToolSchedule,
} from '@ovh/core/contracts';

type ToolRequest = Extract<LiveEvent, { type: 'toolRequested' }>;
interface PendingCall {
  key: string;
  event: ToolRequest;
  abort: AbortController;
}

export class ToolDispatcher {
  private generation: number | undefined;
  private closed = false;
  private order = new ToolOrder();
  private readonly pending = new Map<string, PendingCall>();
  private readonly batches = new Map<string, PendingCall[]>();
  private readonly unsubscribers: (() => void)[];
  constructor(
    private readonly options: {
      store: Store;
      sessionId: SessionId;
      live: LiveAdapter;
      adapterId: () => string;
      gate: EffectGate;
      approval?: ReturnType<typeof builtinApproval>;
      now: () => string;
      stop: () => void;
      allowed?: (name: string, input: JsonValue) => boolean;
      tools?(): LiveTool[];
      canonical?(): boolean;
    },
  ) {
    this.unsubscribers = [
      options.live.subscribe((event) => this.event(event)),
      options.store.subscribe((event) => {
        if (event.sessionId === options.sessionId && event.type === 'connection.provider')
          this.interrupt();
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
    if (event.type === 'ready') this.generation = event.providerGen;
    else if (event.type === 'closed') this.interrupt();
    else if (event.type === 'toolRequested' && this.generation === event.providerGen)
      this.request(event);
    else if (event.type === 'toolCancelled') {
      for (const entry of this.pending.values()) {
        if (entry.event.providerGen !== event.providerGen || entry.event.callId !== event.callId)
          continue;
        entry.abort.abort();
        this.release(entry);
      }
    } else if (event.type === 'hostedToolResult') {
      const adapter = this.options.adapterId();
      this.options.store.hostedOnce(
        this.options.sessionId,
        JSON.stringify([adapter, event.id]),
        () => {
          this.envelope(event.id, event.text, `${adapter}:${event.source}`);
        },
      );
    }
  }
  private request(event: ToolRequest): void {
    const key = JSON.stringify([event.providerGen, event.callScope, event.callId]);
    if (this.pending.has(key)) return;
    const pending = { key, event, abort: new AbortController() };
    this.pending.set(key, pending);
    if (!event.batchSize) {
      void this.run([pending]);
      return;
    }
    const batchKey = JSON.stringify([event.providerGen, event.callScope, event.responseId]);
    const group = this.batches.get(batchKey) ?? [];
    group.push(pending);
    if (group.length < event.batchSize) this.batches.set(batchKey, group);
    else {
      this.batches.delete(batchKey);
      void this.run(group);
    }
  }
  private async run(group: PendingCall[]): Promise<void> {
    const calls = group.map(({ event }) => ({
      name: event.name,
      input: parseArguments(event.arguments),
    }));
    try {
      await this.order.batch(
        calls,
        this.options.tools?.() ?? [],
        async ({ input }, index, schedule) => {
          const entry = group[index]!;
          const { abort } = entry;
          if (abort.signal.aborted) return;
          await this.dispatch(entry, input, schedule);
        },
      );
    } catch {
      if (
        group.some(
          ({ event, abort }) => !abort.signal.aborted && this.generation === event.providerGen,
        )
      )
        this.interrupt();
    } finally {
      for (const entry of group) this.release(entry);
    }
  }
  private release(entry: PendingCall): void {
    if (this.pending.get(entry.key) === entry) this.pending.delete(entry.key);
  }
  private async dispatch(entry: PendingCall, input: JsonValue, schedule: ToolSchedule) {
    const {
      event,
      abort: { signal },
    } = entry;
    const { approval } = this.options;
    let waiting = false;
    const result = await this.options.gate.run(
      {
        scope: `live:${event.callScope}`,
        providerCallId: event.callId,
        providerGen: event.providerGen,
        name: event.name,
        input,
      },
      () => !this.closed && !signal.aborted,
      {
        signal,
        schedule,
        voice: true,
        ...(approval?.required(event.name)
          ? {
              approve: (call) =>
                approval.ask(call, { name: event.name, input }, signal, (receipt) => {
                  waiting = true;
                  this.submit(event, receipt);
                }),
            }
          : {}),
        ...(this.options.canonical?.() ? { canonical: true, retainResultSource: true } : {}),
        ...(this.options.allowed && !this.options.allowed(event.name, input)
          ? { allowedTools: [] }
          : {}),
      },
    );
    this.release(entry);
    if (!result || signal.aborted) return;
    if (waiting) approval?.result(result);
    else this.submit(event, result);
  }
  private submit(
    event: Extract<LiveEvent, { type: 'toolRequested' }>,
    result: ExternalEnvelope,
  ): void {
    if (
      !this.closed &&
      this.generation === event.providerGen &&
      this.options.store.accepts(this.options.sessionId, { providerGen: event.providerGen })
    )
      this.options.live.submitToolResult(event.callId, result, event.providerGen);
  }
  private interrupt(): void {
    this.generation = undefined;
    for (const { abort } of this.pending.values()) abort.abort();
    this.pending.clear();
    this.batches.clear();
    this.order = this.order.follow();
    this.options.stop();
  }
  close(): void {
    this.interrupt();
    this.closed = true;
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
