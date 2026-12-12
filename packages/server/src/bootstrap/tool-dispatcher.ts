import { externalEnvelope } from '@ovh/core';
import { runToolBatch } from '@ovh/agents';
import type { EffectGate, Store } from '@ovh/core';
import type {
  LiveAdapter,
  LiveEvent,
  SessionId,
  ExternalEnvelope,
  JsonValue,
  LiveTool,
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
  private readonly hosted = new Set<string>();
  private readonly pending = new Map<string, PendingCall>();
  private readonly batches = new Map<string, PendingCall[]>();
  private readonly unsubscribers: (() => void)[];
  constructor(
    private readonly options: {
      store: Store;
      sessionId: SessionId;
      live: LiveAdapter;
      gate: EffectGate;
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
      for (const { event: request, abort } of this.pending.values())
        if (request.providerGen === event.providerGen && request.callId === event.callId)
          abort.abort();
    } else if (event.type === 'hostedToolResult' && !this.hosted.has(event.id)) {
      this.hosted.add(event.id);
      this.envelope(
        event.id,
        event.text,
        event.name === 'web_search' ? 'web:hosted-search' : `gpt-live:${event.name}`,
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
      const results = await runToolBatch(
        calls,
        this.options.tools?.() ?? [],
        ({ input }, index) => {
          const { event, abort } = group[index]!;
          return abort.signal.aborted
            ? Promise.resolve(undefined)
            : this.dispatch(event, input, abort.signal);
        },
      );
      for (const [index, result] of results.entries()) {
        const { event, abort } = group[index]!;
        if (result && !abort.signal.aborted) this.submit(event, result);
      }
    } catch {
      if (
        group.some(
          ({ event, abort }) => !abort.signal.aborted && this.generation === event.providerGen,
        )
      )
        this.interrupt();
    } finally {
      for (const entry of group)
        if (this.pending.get(entry.key) === entry) this.pending.delete(entry.key);
    }
  }
  private dispatch(event: ToolRequest, input: JsonValue, signal: AbortSignal) {
    return this.options.gate.run(
      {
        scope: `live:${event.callScope}`,
        providerCallId: event.callId,
        providerGen: event.providerGen,
        name: event.name,
        input,
      },
      () => !this.closed && !signal.aborted,
      {
        callSignal: signal,
        ...(this.options.canonical?.() ? { canonical: true, retainResultSource: true } : {}),
        ...(this.options.allowed && !this.options.allowed(event.name, input)
          ? { allowedTools: [] }
          : {}),
      },
    );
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
    this.options.gate.interrupt();
    for (const { abort } of this.pending.values()) abort.abort();
    this.pending.clear();
    this.batches.clear();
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
