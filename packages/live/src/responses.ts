import { gptProviderEvents } from './provider-events';
import type { ExternalEnvelope, LiveEvent, Scheduler } from '@ovh/core/contracts';
import { object, text } from './protocol';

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
  get pending(): boolean {
    return (
      this.awaitingContinuation ||
      this.active.size > 0 ||
      this.hosted.size > 0 ||
      [...this.calls.values()].some((call) => !call.done)
    );
  }
  private readonly calls = new Map<string, { responseId: string; done: boolean }>();
  private readonly complete = new Set<string>();
  private readonly continued = new Set<string>();
  private readonly delegations = new Map<string, string>();
  constructor(
    private readonly emit: (
      event:
        | Omit<Extract<LiveEvent, { type: 'toolRequested' }>, 'providerGen'>
        | Omit<Extract<LiveEvent, { type: 'hostedToolResult' }>, 'providerGen'>,
    ) => void,
    private readonly send: (event: object) => void,
    private readonly continuation?: { scheduler: Scheduler; timeoutMs: number; expired(): void },
  ) {}
  event(value: unknown, delegationId: string): void {
    const event = object(value);
    const item = object(event['item']);
    const response = object(event['response']);
    if (event['type'] === gptProviderEvents.responseCreated) {
      this.delegations.set(delegationId, text(response['id']));
      this.active.add(text(response['id']));
      this.awaitingContinuation = false;
      this.cancelContinuation?.();
      this.cancelContinuation = undefined;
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
      const callId = text(item['call_id']);
      if (!callId || !responseId || this.calls.has(callId)) return;
      this.calls.set(callId, { responseId, done: false });
      this.emit({
        type: 'toolRequested',
        callScope: 'gpt-live',
        callId,
        responseId,
        name: text(item['name']),
        arguments: text(item['arguments']),
      });
    }
    if (
      event['type'] === gptProviderEvents.responseOutputItemDone &&
      item['type'] === 'web_search_call'
    ) {
      this.emit({
        type: 'hostedToolResult',
        id: text(item['id']),
        name: 'web_search',
        text: JSON.stringify(item),
      });
    }
    if (terminalResponses.has(text(event['type']))) {
      this.active.delete(responseId);
      this.clearHosted(responseId);
    }
    if (event['type'] === gptProviderEvents.responseCompleted) {
      this.complete.add(responseId);
      this.continue(responseId);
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
    if (!call || call.done) return;
    call.done = true;
    this.send({
      type: gptProviderEvents.createResponseItem,
      item: {
        type: 'function_call_output',
        call_id: callId,
        output: JSON.stringify({ external: envelope }),
      },
    });
    this.continue(call.responseId);
  }
  close(): void {
    this.cancelContinuation?.();
    this.cancelContinuation = undefined;
    this.awaitingContinuation = false;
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
      calls.some((call) => !call.done)
    )
      return;
    this.complete.delete(responseId);
    this.continued.add(responseId);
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
    this.send({ type: gptProviderEvents.createResponse });
  }
}
