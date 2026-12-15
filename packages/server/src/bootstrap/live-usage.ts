import { readLiveUsage } from '@ovh/core';
import type { Store, UsageOwner } from '@ovh/core';
import type { DelegatedUsage, LiveAdapter, ResolvedLive, SessionId } from '@ovh/core/contracts';

export function trackLiveUsage(
  live: LiveAdapter,
  store: Store,
  session: SessionId,
  billing: ResolvedLive['billing'],
): void {
  // Accounting is scoped to the adapter, so its late receipts survive relay replacement.
  live.subscribe((event) => {
    if (event.type !== 'usage') return;
    const usage = readLiveUsage(event);
    if (!usage) return;
    const { tokens, seconds, final, reporting, evidenceId } = usage;
    const usd =
      !usage.estimate || billing?.usageEstimateKnown !== false ? usage.estimatedUsd : undefined;
    store.usage.voice(session, event.providerGen, {
      reporting,
      ...(seconds === undefined ? {} : { seconds }),
      ...(usd === undefined ? {} : { usd }),
      ...(usage.estimate ? { estimated: true } : {}),
      ...(tokens
        ? {
            inputTokens: tokens.input.text + tokens.input.audio,
            outputTokens: tokens.output.text + tokens.output.audio + tokens.thoughts,
          }
        : {}),
      ...(final ? { final } : {}),
      ...(evidenceId ? { evidenceId } : {}),
    });
  });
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
