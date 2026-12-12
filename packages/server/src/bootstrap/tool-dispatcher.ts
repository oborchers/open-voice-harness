import { externalEnvelope } from '@ovh/core';
import type { EffectGate, Store } from '@ovh/core';
import type {
  LiveAdapter,
  LiveEvent,
  SessionId,
  ExternalEnvelope,
  JsonValue,
} from '@ovh/core/contracts';

export class ToolDispatcher {
  private generation: number | undefined;
  private closed = false;
  private readonly hosted = new Set<string>();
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
      void this.dispatch(event).catch(() => {
        if (!this.closed && this.generation === event.providerGen) this.interrupt();
      });
    else if (event.type === 'hostedToolResult' && !this.hosted.has(event.id)) {
      this.hosted.add(event.id);
      this.envelope(event.id, event.text, 'web:hosted-search');
    }
  }
  private async dispatch(event: Extract<LiveEvent, { type: 'toolRequested' }>): Promise<void> {
    let input: JsonValue;
    try {
      input = JSON.parse(event.arguments) as JsonValue;
    } catch {
      input = event.arguments;
    }
    const result = await this.options.gate.run(
      {
        providerCallId: event.callId,
        providerGen: event.providerGen,
        name: event.name,
        input,
      },
      () => !this.closed,
      {
        ...(this.options.allowed && !this.options.allowed(event.name, input)
          ? { allowedTools: [] }
          : {}),
      },
    );
    if (!result || this.closed) return;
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
    this.options.stop();
  }
  close(): void {
    this.interrupt();
    this.closed = true;
    this.unsubscribers.forEach((unsubscribe) => unsubscribe());
  }
}
