import { externalEnvelope, ToolCalls } from '@ovh/core';
import type { Store } from '@ovh/core';
import type {
  Identity,
  LiveAdapter,
  LiveEvent,
  SessionId,
  ExternalEnvelope,
  JsonValue,
} from '@ovh/core/contracts';
import type { Tools } from '@ovh/tools';

export class ToolDispatcher {
  private readonly journal: ToolCalls;
  private generation: number | undefined;
  private closed = false;
  private readonly hosted = new Set<string>();
  private readonly unsubscribers: (() => void)[];
  constructor(
    private readonly options: {
      store: Store;
      sessionId: SessionId;
      live: LiveAdapter;
      tools: Tools;
      identity: Identity;
      now: () => string;
      stop: () => void;
    },
  ) {
    this.journal = new ToolCalls(options.store, options.sessionId, options.identity);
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
    const { call, fresh } = this.journal.prepare({
      providerCallId: event.callId,
      providerGen: event.providerGen,
      name: event.name,
      input,
    });
    if (!fresh) {
      const data = this.journal.data(call);
      if (data.name !== event.name || JSON.stringify(data.input) !== JSON.stringify(input)) {
        this.submit(
          event,
          this.envelope(
            call.id,
            JSON.stringify({ status: 'failed', error: 'Call correlation conflict' }),
            `tool:${event.name}`,
          ),
        );
      } else if (call.state === 'unknown') {
        this.submit(
          event,
          this.envelope(
            call.id,
            JSON.stringify({ status: 'unknown', error: 'Interrupted call will not be repeated' }),
            `tool:${event.name}`,
          ),
        );
      } else if (data.result) {
        this.submit(
          event,
          externalEnvelope(this.options.store, this.options.sessionId, data.result),
        );
      }
      return;
    }
    this.journal.running(call);
    const result = await this.options.tools.invoke(event.name, input, call.id);
    if (this.closed) return;
    const status = (JSON.parse(result.text) as { status: string }).status;
    const state = status === 'succeeded' ? 'succeeded' : status === 'denied' ? 'denied' : 'failed';
    this.journal.finish(call, result, state);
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
    this.journal.interrupt();
    this.options.stop();
  }
  close(): void {
    this.interrupt();
    this.closed = true;
    this.unsubscribers.forEach((unsubscribe) => unsubscribe());
  }
}
