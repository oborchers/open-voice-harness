import type { ExternalEnvelope, LiveEvent } from '@ovh/core/contracts';
import { object, text } from './protocol';

/** Deduplicate calls and continue only after the whole response has its results. */
export class Responses {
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
  ) {}
  event(value: unknown, delegationId: string): void {
    const event = object(value);
    const item = object(event['item']);
    const response = object(event['response']);
    if (event['type'] === 'response.created')
      this.delegations.set(delegationId, text(response['id']));
    const responseId =
      text(event['response_id']) ||
      text(response['id']) ||
      this.delegations.get(delegationId) ||
      '';
    if (event['type'] === 'response.output_item.done' && item['type'] === 'function_call') {
      const callId = text(item['call_id']);
      if (!callId || !responseId || this.calls.has(callId)) return;
      this.calls.set(callId, { responseId, done: false });
      this.emit({
        type: 'toolRequested',
        callId,
        responseId,
        name: text(item['name']),
        arguments: text(item['arguments']),
      });
    }
    if (event['type'] === 'response.output_item.done' && item['type'] === 'web_search_call') {
      this.emit({
        type: 'hostedToolResult',
        id: text(item['id']),
        name: 'web_search',
        text: JSON.stringify(item),
      });
    }
    if (event['type'] === 'response.completed') {
      this.complete.add(responseId);
      this.continue(responseId);
    }
  }
  result(callId: string, envelope: ExternalEnvelope): void {
    const call = this.calls.get(callId);
    if (!call || call.done) return;
    call.done = true;
    this.send({
      type: 'response.item.create',
      item: {
        type: 'function_call_output',
        call_id: callId,
        output: JSON.stringify({ external: envelope }),
      },
    });
    this.continue(call.responseId);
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
    this.send({ type: 'response.create' });
  }
}
