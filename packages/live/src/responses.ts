import { gptProviderEvents } from './provider-events';
import type { ExternalEnvelope, LiveEvent, Scheduler } from '@ovh/core/contracts';
import { number, object, text } from './protocol';

/** Deduplicate calls and continue only after the whole response has its results. */
const terminalResponses = new Set<string>([
  gptProviderEvents.responseCompleted,
  gptProviderEvents.responseFailed,
  gptProviderEvents.responseCancelled,
  gptProviderEvents.responseIncomplete,
]);

export class Responses {
  private readonly active = new Set<string>();
  private readonly hosted = new Map<string, string>();
  private awaitingContinuation = false;
  /** Caller words that wait in the backend conversation for a response. */
  private typed: string | undefined;
  private cancelContinuation: (() => void) | undefined;
  /** The backend model or a hosted tool runs. Calls waiting for their result are journaled. */
  get working(): boolean {
    return this.awaitingContinuation || this.active.size > 0 || this.hosted.size > 0;
  }
  get pending(): boolean {
    return this.working || [...this.calls.values()].some((call) => !call.delivered);
  }
  private readonly calls = new Map<
    string,
    {
      responseId: string;
      announced: boolean;
      delivered: boolean;
      output?: ExternalEnvelope;
      call: Omit<Extract<LiveEvent, { type: 'toolRequested' }>, 'providerGen'>;
      providerId: string;
      index: number;
    }
  >();
  private readonly complete = new Set<string>();
  private readonly continued = new Set<string>();
  private readonly delegations = new Map<string, string>();
  constructor(
    private session: string,
    private readonly emit: (
      event:
        | Omit<Extract<LiveEvent, { type: 'toolRequested' }>, 'providerGen'>
        | Omit<Extract<LiveEvent, { type: 'hostedToolResult' }>, 'providerGen'>
        | Omit<Extract<LiveEvent, { type: 'toolResultDelivery' }>, 'providerGen'>,
    ) => void,
    private readonly send: (event: object) => boolean,
    private readonly continuation?: { scheduler: Scheduler; timeoutMs: number; expired(): void },
  ) {}
  ready(session: string): void {
    this.session = session;
    for (const [id, call] of this.calls) if (call.output && !call.delivered) this.push(id);
    for (const id of this.complete) this.continue(id);
    this.runTyped();
  }
  /**
   * Put caller words into the backend conversation and run it. Queued words cancel nothing. A
   * backend that waits for tool results takes them with its continuation.
   */
  userMessage(eventId: string, runId: string, content: string): boolean {
    const queued = this.send({
      type: gptProviderEvents.createResponseItem,
      event_id: eventId,
      item: { type: 'message', role: 'user', content: [{ type: 'input_text', text: content }] },
    });
    if (!queued) return false;
    this.typed = runId;
    this.runTyped();
    return true;
  }
  private runTyped(): void {
    if (!this.typed || this.awaitingContinuation || this.active.size) return;
    if ([...this.calls.values()].some((call) => !call.delivered)) return;
    this.create(this.typed);
  }
  event(value: unknown, delegationId: string): void {
    const event = object(value);
    const item = object(event['item']);
    const response = object(event['response']);
    if (event['type'] === gptProviderEvents.responseCreated) {
      this.delegations.set(delegationId, text(response['id']));
      this.active.add(text(response['id']));
      this.stopAwaiting();
    }
    const responseId =
      text(event['response_id']) ||
      text(response['id']) ||
      this.delegations.get(delegationId) ||
      '';
    this.hostedEvent(event, responseId);
    if (
      event['type'] === gptProviderEvents.responseOutputItemDone &&
      item['type'] === 'function_call'
    ) {
      this.queue(item, responseId, number(event['output_index']));
    }
    if (
      event['type'] === gptProviderEvents.responseOutputItemDone &&
      typeof item['type'] === 'string' &&
      item['type'] !== 'function_call' &&
      item['type'].endsWith('_call')
    ) {
      const name = item['type'].slice(0, -'_call'.length);
      this.emit({
        type: 'hostedToolResult',
        id: text(item['id']),
        name,
        source: name === 'web_search' ? 'web:hosted-search' : name,
        text: JSON.stringify(item),
      });
    }
    if (terminalResponses.has(text(event['type'])))
      this.settle(responseId, event['type'] === gptProviderEvents.responseCompleted);
  }
  /**
   * A response failed with a bare error. Without a name in the error it is the newest active
   * one, and a name it does not know ends none. Its unannounced calls never ran.
   */
  failed(responseId?: string, delegationId?: string): void {
    const id =
      responseId === undefined && delegationId === undefined
        ? [...this.active].at(-1)
        : (responseId ?? this.delegations.get(delegationId!));
    if (id && this.active.has(id)) this.settle(id, false);
    // A continuation that failed before it was created is not waited for either.
    else if (!this.active.size) {
      this.stopAwaiting();
      this.runTyped();
    }
  }
  /** The backend connection closed, so no active response gets a final event. */
  disconnected(): void {
    for (const id of [...this.active]) this.settle(id, false);
    this.stopAwaiting();
  }
  private stopAwaiting(): void {
    this.awaitingContinuation = false;
    this.cancelContinuation?.();
    this.cancelContinuation = undefined;
  }
  private settle(responseId: string, completed: boolean): void {
    this.active.delete(responseId);
    this.clearHosted(responseId);
    if (completed) {
      this.complete.add(responseId);
      this.announce(responseId);
      this.continue(responseId);
    } else {
      for (const [id, call] of this.calls)
        if (call.responseId === responseId && !call.announced) this.calls.delete(id);
    }
    this.runTyped();
  }
  private queue(item: Record<string, unknown>, responseId: string, index?: number): void {
    const providerId = text(item['call_id']);
    if (!providerId || !responseId || this.continued.has(responseId)) return;
    const callId = `${this.session}:response:${providerId}`;
    if (this.calls.has(callId)) return;
    this.calls.set(callId, {
      responseId,
      providerId,
      index: index ?? this.calls.size,
      announced: false,
      delivered: false,
      call: {
        type: 'toolRequested',
        callScope: 'gpt-live',
        callId,
        responseId,
        name: text(item['name']),
        arguments: text(item['arguments']),
      },
    });
  }
  private announce(responseId: string): void {
    const pending = [...this.calls.values()]
      .filter((call) => call.responseId === responseId && !call.announced)
      .sort((left, right) => left.index - right.index);
    for (const call of pending) {
      call.announced = true;
      this.emit({ ...call.call, ...(pending.length > 1 ? { batchSize: pending.length } : {}) });
    }
  }
  private hostedEvent(event: { [key: string]: unknown }, responseId: string): void {
    const item = object(event['item']);
    if (
      event['type'] === gptProviderEvents.responseOutputItemAdded &&
      text(item['type']).endsWith('_call')
    )
      this.hosted.set(text(item['id']), responseId);
    if (event['type'] === gptProviderEvents.responseOutputItemDone)
      this.hosted.delete(text(item['id']));
  }
  private clearHosted(responseId: string): void {
    for (const [id, owner] of this.hosted) if (owner === responseId) this.hosted.delete(id);
  }
  result(callId: string, envelope: ExternalEnvelope): void {
    const call = this.calls.get(callId);
    if (!call || call.delivered) return this.evidence(callId, envelope.id, 'dropped');
    call.output = envelope;
    this.push(callId);
    this.continue(call.responseId);
  }
  private evidence(callId: string, resultId: string, outcome: 'sent' | 'held' | 'dropped'): void {
    this.emit({ type: 'toolResultDelivery', callId, resultId, outcome });
  }
  private push(callId: string): void {
    const call = this.calls.get(callId)!;
    const resultId = call.output!.id;
    call.delivered = this.send({
      type: gptProviderEvents.createResponseItem,
      item: {
        type: 'function_call_output',
        call_id: call.providerId,
        output: JSON.stringify({ external: call.output }),
      },
    });
    if (call.delivered) delete call.output;
    // A refused send can end the connection at once, which has recorded the result as dropped.
    if (this.calls.get(callId) === call)
      this.evidence(callId, resultId, call.delivered ? 'sent' : 'held');
  }
  close(): void {
    for (const [id, call] of this.calls)
      if (call.output) this.evidence(id, call.output.id, 'dropped');
    this.stopAwaiting();
    this.typed = undefined;
    this.active.clear();
    this.hosted.clear();
    this.calls.clear();
  }
  private continue(responseId: string): void {
    const calls = [...this.calls.values()].filter((call) => call.responseId === responseId);
    if (
      !this.complete.has(responseId) ||
      this.continued.has(responseId) ||
      !calls.length ||
      calls.some((call) => !call.delivered)
    )
      return;
    if (!this.create()) return;
    this.complete.delete(responseId);
    this.continued.add(responseId);
  }
  /** A response covers every item of the backend conversation, so also queued caller words. */
  private create(eventId?: string): boolean {
    const named = eventId ? { event_id: eventId } : {};
    if (!this.send({ type: gptProviderEvents.createResponse, ...named })) return false;
    this.typed = undefined;
    this.awaitingContinuation = true;
    this.cancelContinuation?.();
    this.cancelContinuation = this.continuation?.scheduler.after(
      this.continuation.timeoutMs,
      () => {
        this.awaitingContinuation = false;
        this.cancelContinuation = undefined;
        this.continuation?.expired();
      },
    );
    return true;
  }
}
