import { readLiveUsage } from '@ovh/core';
import type { Store, UsageOwner } from '@ovh/core';
import type {
  DelegatedUsage,
  ResolvedLive,
  SessionId,
  VoiceUsageObserver,
} from '@ovh/core/contracts';

export function voiceUsage(
  store: Store,
  session: SessionId,
  billing: ResolvedLive['billing'],
): VoiceUsageObserver {
  return (event) => {
    const usage = readLiveUsage(event);
    if (!usage) return;
    const { seconds, final, reporting, evidenceId, pricingGap } = usage;
    const usd =
      !usage.estimate || billing?.usageEstimateKnown !== false ? usage.estimatedUsd : undefined;
    store.usage.voice(session, event.providerGen, {
      reporting,
      ...(seconds === undefined ? {} : { seconds }),
      ...(usd === undefined ? {} : { usd }),
      ...(usage.estimate ? { estimated: true } : {}),
      ...tokenReading(usage),
      ...(pricingGap ? { gap: pricingGap } : {}),
      ...(final ? { final } : {}),
      ...(evidenceId ? { evidenceId } : {}),
    });
  };
}

function tokenReading({
  tokens,
  totalTokens,
  ...usage
}: NonNullable<ReturnType<typeof readLiveUsage>>) {
  // Zero-filled modalities carry no observation on their own. An explicit total can report zero.
  const input = tokens && tokens.input.text + tokens.input.audio;
  const output = tokens && tokens.output.text + tokens.output.audio + tokens.thoughts;
  const inputTokens = usage.inputTokens ?? (input || undefined);
  const outputTokens = usage.outputTokens ?? (output || undefined);
  return {
    ...(inputTokens === undefined ? {} : { inputTokens }),
    ...(outputTokens === undefined ? {} : { outputTokens }),
    ...(totalTokens === undefined ? {} : { totalTokens }),
  };
}

export function delegatedUsage(store: Store, sessionId: SessionId, provider: string) {
  return (event: DelegatedUsage) => {
    const { providerGen, id, source, model, time, delegationId, final, ...usage } = event;
    const key = (scope: string, value: string) =>
      JSON.stringify([scope, sessionId, providerGen, value]);
    if (delegationId) store.usage.resolve(key('reasoning', delegationId), {});
    const owner: UsageOwner = {
      source,
      payer: 'operator',
      executionRoute: 'direct_model_api',
      sessionId,
      providerGen,
      provider,
      reference: id,
      ...(model ? { model } : {}),
    };
    const receipt = key(source, id);
    store.usage.record(
      receipt,
      owner,
      {
        ...(id.startsWith('delegation:') ? {} : { requests: 1 }),
        gap: source === 'reasoning' ? 'model_usage_unconfirmed' : 'hosted_tool_amount_unavailable',
      },
      time,
    );
    if (final) store.usage.finishResponse(receipt, { ...usage, model, time });
  };
}
