import { externalEnvelope } from '@ovh/core';
import type { EffectGate, Store } from '@ovh/core';
import type {
  LiveAdapter,
  LiveEvent,
  SessionId,
  ExternalEnvelope,
  JsonValue,
} from '@ovh/core/contracts';

type ToolRequest = Extract<LiveEvent, { type: 'toolRequested' }>;

export class ToolDispatcher {
  private generation: number | undefined;
  private closed = false;
  private readonly hosted = new Set<string>();
  private readonly pending = new Map<string, { event: ToolRequest; abort: AbortController }>();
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
      this.envelope(event.id, event.text, 'web:hosted-search');
    }
  }
  private request(event: ToolRequest): void {
    if (this.options.live.capabilities.toolMode !== 'native') {
      void this.dispatch(event).catch(() => this.failed(event));
      return;
    }
    const key = JSON.stringify([event.providerGen, event.callScope, event.callId]);
    if (this.pending.has(key)) return;
    const abort = new AbortController();
    this.pending.set(key, { event, abort });
    void this.dispatch(event, abort.signal)
      .catch(() => this.failed(event, abort.signal))
      .finally(() => {
        if (this.pending.get(key)?.abort === abort) this.pending.delete(key);
      });
  }
  private failed(event: ToolRequest, signal?: AbortSignal): void {
    if (!signal?.aborted && !this.closed && this.generation === event.providerGen) this.interrupt();
  }
  private async dispatch(event: ToolRequest, signal?: AbortSignal): Promise<void> {
    let input: JsonValue;
    try {
      input = JSON.parse(event.arguments) as JsonValue;
    } catch {
      input = event.arguments;
    }
    const result = await this.options.gate.run(
      {
        scope: `live:${event.callScope}`,
        providerCallId: event.callId,
        providerGen: event.providerGen,
        name: event.name,
        input,
      },
      () => !this.closed && !signal?.aborted,
      {
        ...(signal ? { callSignal: signal } : {}),
        ...(this.options.allowed && !this.options.allowed(event.name, input)
          ? { allowedTools: [] }
          : {}),
      },
    );
    if (!result || signal?.aborted) return;
    this.submit(event, result);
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
    this.options.stop();
  }
  close(): void {
    this.interrupt();
    this.closed = true;
    this.unsubscribers.forEach((unsubscribe) => unsubscribe());
  }
}
