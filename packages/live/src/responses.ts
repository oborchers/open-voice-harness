import { gptProviderEvents } from './provider-events';
import type { ExternalEnvelope, LiveEvent, Scheduler } from '@ovh/core/contracts';
import { number, object, text } from './protocol';
import { RateLimitRetry } from './gpt-rate-limit';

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
  private cancelContinuation: (() => void) | undefined;
  /** The backend model or a hosted tool runs. Calls waiting for their result are journaled. */
  get working(): boolean {
    return (
      this.awaitingContinuation ||
      this.rateLimit.working ||
      this.active.size > 0 ||
      this.hosted.size > 0
    );
  }
  private readonly rateLimit: RateLimitRetry;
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
        | Omit<Extract<LiveEvent, { type: 'delegationFailed' }>, 'providerGen'>,
    ) => void,
    private readonly send: (event: object) => boolean,
    private readonly continuation?: { scheduler: Scheduler; timeoutMs: number; expired(): void },
  ) {
    this.rateLimit = new RateLimitRetry({
      scheduler: continuation?.scheduler,
      resume: (eventId) => this.resume({ event_id: eventId }),
      failed: (delegationId) =>
        emit({ type: 'delegationFailed', delegationId, reason: 'rate_limit' }),
    });
  }
  /** The provider refused a command this object sent. */
  rejected(eventId: string): void {
    this.stopWaiting();
    this.rateLimit.rejected(eventId);
  }
  ready(session: string): void {
    this.session = session;
    for (const [id, call] of this.calls) if (call.output && !call.delivered) this.push(id);
    for (const id of this.complete) this.continue(id);
  }
  event(value: unknown, delegationId: string): void {
    const event = object(value);
    const item = object(event['item']);
    const response = object(event['response']);
    if (event['type'] === gptProviderEvents.responseCreated) {
      this.delegations.set(delegationId, text(response['id']));
      this.active.add(text(response['id']));
      this.stopWaiting();
      this.rateLimit.responseCreated(delegationId);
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
    if (terminalResponses.has(text(event['type']))) {
      this.settle(responseId, event['type'] === gptProviderEvents.responseCompleted);
      if (event['type'] === gptProviderEvents.responseFailed)
        this.rateLimit.responseFailed(delegationId, response);
      else this.rateLimit.settled(delegationId);
    }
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
    if (!call || call.delivered) return;
    call.output = envelope;
    this.push(callId);
    this.continue(call.responseId);
  }
  private push(callId: string): void {
    const call = this.calls.get(callId)!;
    call.delivered = this.send({
      type: gptProviderEvents.createResponseItem,
      item: {
        type: 'function_call_output',
        call_id: call.providerId,
        output: JSON.stringify({ external: call.output }),
      },
    });
    if (call.delivered) delete call.output;
  }
  /** The provider session ended, so nothing asks its backend again. */
  stopRetries(): void {
    this.rateLimit.close();
  }
  private stopWaiting(): void {
    this.awaitingContinuation = false;
    this.cancelContinuation?.();
    this.cancelContinuation = undefined;
  }
  close(): void {
    this.stopWaiting();
    this.stopRetries();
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
    if (!this.resume()) return;
    this.complete.delete(responseId);
    this.continued.add(responseId);
  }
  private resume(command: { event_id?: string } = {}): boolean {
    if (!this.send({ type: gptProviderEvents.createResponse, ...command })) return false;
    this.stopWaiting();
    this.awaitingContinuation = true;
    const continuation = this.continuation;
    if (continuation && continuation.timeoutMs > 0)
      this.cancelContinuation = continuation.scheduler.after(continuation.timeoutMs, () => {
        this.stopWaiting();
        continuation.expired();
      });
    return true;
  }
}
