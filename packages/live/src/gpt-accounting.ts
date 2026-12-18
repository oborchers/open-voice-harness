import type { DelegatedUsage, LiveEvent, VoiceUsageObserver } from '@ovh/core/contracts';
import { gptProviderEvents as events } from './provider-events';
import { gptUsage, gptFinalUsage } from './gpt-usage';
import { number, object, text } from './protocol';
import { openAiPrice } from './openai-pricing';

const terminal: readonly string[] = [
  events.responseCompleted,
  events.responseFailed,
  events.responseCancelled,
  events.responseIncomplete,
];

function delegatedReceipt(
  packet: Record<string, unknown>,
  providerGen: number,
): DelegatedUsage | undefined {
  const delegation = object(packet['delegation']);
  const delegated = text(delegation['id']);
  if (packet['type'] === events.delegationCreated && delegated && delegation['target'] !== 'client')
    return { source: 'reasoning', id: 'delegation:' + delegated, providerGen };
  if (packet['type'] !== events.responseEvent) return;
  const event = object(packet['event']);
  const type = text(event['type']);
  const response = object(event['response']);
  if (type === events.responseCreated || terminal.includes(type))
    return responseReceipt(
      response,
      providerGen,
      text(packet['delegation_id']),
      type !== events.responseCreated,
    );
  const item = object(event['item']);
  const name = text(item['type']);
  const id = text(item['id']);
  if (
    (type === events.responseOutputItemAdded || type === events.responseOutputItemDone) &&
    id &&
    name.endsWith('_call') &&
    name !== 'function_call'
  )
    return { source: 'tool', id, model: name.slice(0, -'_call'.length), providerGen };
}

function responseReceipt(
  response: Record<string, unknown>,
  providerGen: number,
  delegationId: string,
  final: boolean,
): DelegatedUsage | undefined {
  const id = text(response['id']);
  if (!id) return;
  const usage = final ? object(response['usage']) : {};
  const inputTokens = number(usage['input_tokens']);
  const outputTokens = number(usage['output_tokens']);
  const totalTokens = number(usage['total_tokens']);
  const model = text(response['model']);
  const created = new Date((number(response['created_at']) ?? NaN) * 1000);
  return {
    source: 'reasoning',
    ...openAiPrice(
      model,
      inputTokens,
      outputTokens,
      number(object(usage['input_tokens_details'])['cached_tokens']),
    ),
    ...(final ? { final: true } : {}),
    id,
    providerGen,
    ...(delegationId ? { delegationId: 'delegation:' + delegationId } : {}),
    ...(model ? { model } : {}),
    ...(Number.isFinite(created.getTime()) ? { time: created.toISOString() } : {}),
    ...(inputTokens === undefined ? {} : { inputTokens }),
    ...(outputTokens === undefined ? {} : { outputTokens }),
    ...(totalTokens === undefined ? {} : { totalTokens }),
  };
}

function lateGptUsage(
  packet: Record<string, unknown>,
  providerGen: number,
): Extract<LiveEvent, { type: 'usage' }> | undefined {
  if (packet['type'] === events.sessionClosed) return gptFinalUsage(packet, providerGen);
  if (packet['type'] === events.usageUpdated) return gptUsage(packet, providerGen).usage;
}

export function accountLateVoice(
  packet: Record<string, unknown>,
  generation: number,
  observe: VoiceUsageObserver | undefined,
): void {
  if (!observe) return;
  const usage = lateGptUsage(packet, generation);
  if (usage) observe(usage);
}

export type ObserveDelegation = (packet: Record<string, unknown>, generation: number) => void;

export function observeDelegation(observe: (event: DelegatedUsage) => void): ObserveDelegation {
  return (packet, generation) => {
    const receipt = delegatedReceipt(packet, generation);
    if (receipt) observe(receipt);
  };
}

export function lateAccounting(
  generation: number,
  observe: ObserveDelegation | undefined,
  observeVoice: VoiceUsageObserver | undefined,
) {
  return (data: string) => {
    let packet: Record<string, unknown>;
    try {
      packet = object(JSON.parse(data));
    } catch {
      return;
    }
    accountLateVoice(packet, generation, observeVoice);
    observe?.(packet, generation);
  };
}
