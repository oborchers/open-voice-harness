import type {
  ExternalEnvelope,
  JsonValue,
  LiveConnect,
  LiveEvent,
  LiveTool,
  ModelProvider,
  ModelExchange,
  ModelStep,
  ProfileText,
  Scheduler,
  TaskText,
} from '@ovh/core/contracts';
import { ClientFormation } from './client-formation';
import { number, object, text } from './protocol';

export interface ClientDispatcherPorts {
  model: ModelProvider;
  instructions: ProfileText;
  task: TaskText;
  envelope(text: string): ExternalEnvelope;
  validate(name: string, input: JsonValue): boolean;
  now(): number;
  strings: { clarify: string; progress: string };
}
const clarifyTool: LiveTool = {
  name: 'client_clarify',
  description: 'The current user request is ambiguous. Ask for clarification.',
  parameters: { type: 'object', additionalProperties: false, properties: {}, required: [] },
};

interface PendingClient {
  id: string;
  offset: number;
  since: number;
  exchanges: ModelExchange[];
}

/** One model step produces a candidate. Only OVH may reserve and dispatch it. */
export class ClientDispatcher {
  private readonly formation: ClientFormation;
  private readonly callTimeoutMs: number;
  private readonly seen = new Set<string>();
  private readonly queue: PendingClient[] = [];
  private readonly calls = new Map<
    string,
    { id: string; step: ModelStep; continuation: boolean; cancelTimeout(): void }
  >();
  private stopTimer: (() => void) | undefined;
  private controller: AbortController | undefined;
  private closed = false;
  private paused = false;
  get pending(): boolean {
    return this.queue.length > 0 || this.calls.size > 0;
  }
  constructor(
    private readonly options: {
      ports: ClientDispatcherPorts;
      scheduler: Scheduler;
      input: LiveConnect;
      emit(event: Omit<Extract<LiveEvent, { type: 'toolRequested' }>, 'providerGen'>): void;
      send(event: object): void;
    },
  ) {
    this.callTimeoutMs = (options.input.idle?.continuationTimeoutSeconds ?? 30) * 1000;
    this.formation = new ClientFormation((options.input.confirmationTimeoutSeconds ?? 60) * 1000);
  }
  event(event: { [key: string]: unknown }): void {
    if (this.closed) return;
    const type = event['type'];
    if (type === 'session.started') this.paused = false;
    if (type === 'session.input_transcript.delta' || type === 'session.output_transcript.delta') {
      const start = number(event['start_ms']);
      const end = number(event['end_ms']);
      if (start === undefined || end === undefined) return;
      this.formation.add({
        role: type === 'session.input_transcript.delta' ? 'user' : 'assistant',
        text: text(event['delta']),
        start,
        end,
        received: this.options.ports.now(),
      });
    }
    if (type === 'session.delegation.created') {
      const delegation = object(event['delegation']);
      const id = text(delegation['id']);
      const offset = number(event['offset_ms']);
      if (delegation['target'] !== 'client' || !id || offset === undefined || this.seen.has(id))
        return;
      this.seen.add(id);
      this.queue.push({ id, offset, since: this.options.ports.now(), exchanges: [] });
    }
    this.schedule();
  }
  private schedule(): void {
    if (
      this.closed ||
      this.paused ||
      !this.queue.length ||
      this.controller ||
      this.stopTimer ||
      this.calls.size
    )
      return;
    this.stopTimer = this.options.scheduler.after(600, () => {
      this.stopTimer = undefined;
      void this.decide();
    });
  }
  private async decide(): Promise<void> {
    const pending = this.queue[0];
    if (!pending || this.closed) return;
    const { ports, scheduler, input } = this.options;
    const formed = this.formation.inspect(pending.offset, ports.now());
    if (formed.kind === 'wait') {
      if (ports.now() - pending.since >= 5000) this.finish(pending.id, ports.strings.clarify);
      else this.schedule();
      return;
    }
    if (!formed.order || formed.kind === 'clarify') {
      this.finish(pending.id, ports.strings.clarify);
      return;
    }
    const revision = this.formation.revision;
    const controller = new AbortController();
    this.controller = controller;
    const deadline = scheduler.after(15000, () => controller.abort());
    try {
      const step = await ports.model.turn(
        {
          instructions: ports.instructions,
          task: ports.task,
          summary: ports.envelope(
            JSON.stringify({
              order: formed.order,
              identity: `client:${input.providerGen}:${pending.id}`,
              state: input.stateBrief,
            }),
          ),
          exchanges: pending.exchanges,
          tools: [...(input.tools ?? []), clarifyTool],
          maxOutputTokens: 512,
        },
        controller.signal,
      );
      if (this.closed || this.paused) return;
      if (controller.signal.aborted) {
        this.finish(pending.id, ports.strings.clarify);
        return;
      }
      if (revision !== this.formation.revision) return;
      this.dispatch({ step, pending, order: formed.order });
    } catch {
      if (!this.closed && !this.paused) this.finish(pending.id, ports.strings.clarify);
    } finally {
      deadline();
      this.controller = undefined;
      this.schedule();
    }
  }
  private dispatch(candidate: {
    step: ModelStep;
    pending: PendingClient;
    order: import('./client-formation').ClientOrder;
  }): void {
    const { step, pending, order } = candidate;
    const { ports, input } = this.options;
    const proposed = step.toolCalls.length === 1 ? step.toolCalls[0] : undefined;
    const call =
      proposed &&
      proposed.name === 'agent_submit' &&
      proposed.input &&
      typeof proposed.input === 'object' &&
      !Array.isArray(proposed.input)
        ? {
            ...proposed,
            input: {
              ...proposed.input,
              idempotency_key: `client:${input.providerGen}:${order.anchor}`,
            },
          }
        : proposed;
    if (
      !call ||
      pending.exchanges.length >= 4 ||
      call.name === clarifyTool.name ||
      !ports.validate(call.name, call.input) ||
      !input.tools?.some((tool) => tool.name === call.name)
    ) {
      this.finish(pending.id, ports.strings.clarify);
      return;
    }
    const continuation = call.name === 'agent_list';
    if (!continuation) {
      this.formation.reserve(order);
      this.queue.shift();
    }
    const callId = `client:${input.providerGen}:${pending.id}:${pending.exchanges.length}`;
    const cancelTimeout = this.options.scheduler.after(this.callTimeoutMs, () =>
      this.expireCall(callId),
    );
    this.calls.set(callId, { id: pending.id, step, continuation, cancelTimeout });
    this.options.send({
      type: 'session.thinking.append',
      delegation_id: pending.id,
      event_id: `progress_${callId}`,
      content: ports.strings.progress,
    });
    this.options.emit({
      type: 'toolRequested',
      callId,
      responseId: pending.id,
      name: call.name,
      arguments: JSON.stringify(call.input),
    });
  }
  private finish(id: string, content: string): void {
    this.queue.shift();
    this.options.send({
      type: 'session.commentary.append',
      delegation_id: id,
      event_id: `clarify_${id}`,
      content,
    });
    this.schedule();
  }
  result(callId: string, envelope: ExternalEnvelope): void {
    const call = this.calls.get(callId);
    if (!call || this.closed) return;
    const { id } = call;
    call.cancelTimeout();
    this.calls.delete(callId);
    if (call.continuation) {
      this.queue[0]?.exchanges.push({ response: call.step, results: [envelope] });
      this.schedule();
      return;
    }
    this.schedule();
    // Each append remains a complete external quote, including metadata.
    let chunk = '';
    let part = 0;
    const quoted = (text: string) => JSON.stringify({ external: { ...envelope, text } });
    for (const character of envelope.text) {
      if (new TextEncoder().encode(quoted(chunk + character)).length > 500) {
        if (!chunk) {
          this.append(id, callId, part, this.options.ports.strings.clarify);
          return;
        }
        this.append(id, callId, part++, quoted(chunk));
        chunk = '';
      }
      chunk += character;
    }
    this.append(id, callId, part, quoted(chunk));
  }
  private expireCall(callId: string): void {
    const call = this.calls.get(callId);
    if (!call || this.closed) return;
    this.calls.delete(callId);
    if (call.continuation) this.finish(call.id, this.options.ports.strings.clarify);
    else {
      this.append(call.id, callId, 0, this.options.ports.strings.clarify);
      this.schedule();
    }
  }
  private append(id: string, callId: string, part: number, content: string): void {
    this.options.send({
      type: 'session.commentary.append',
      delegation_id: id,
      event_id: `result_${callId}_${part}`,
      content,
    });
  }
  suspend(): void {
    this.paused = true;
    this.stopTimer?.();
    this.stopTimer = undefined;
    this.controller?.abort();
  }
  close(): void {
    this.closed = true;
    this.stopTimer?.();
    this.controller?.abort();
    this.queue.length = 0;
    for (const call of this.calls.values()) call.cancelTimeout();
    this.calls.clear();
  }
}
