import { profileText } from '@ovh/core';
import type { Store } from '@ovh/core';
import type { RuntimeConfig, SessionId, SlotResolver, SummaryTransport } from '@ovh/core/contracts';
import {
  FakeSummarizer,
  ResponsesSummarizer,
  summaryInstructions,
  summaryDefaults,
  summaryUsage,
  fakeSummaryAdapter,
  summaryEndpoint,
  summaryProvider,
} from '@ovh/live';
import { ConversationSummaryWorker } from '../ingress/conversation-summary';
import { scheduler } from '../platform/provider';
import { identity } from '../platform/runtime';
import { summaryTransport } from '../platform/summary';
import {
  compatibleSummaryCredential,
  summariesEnabled,
  summaryModelReady,
} from './summary-connection';

export function summaryModelId(profile: RuntimeConfig['profile']) {
  if (!summaryRuntimeEnabled(profile)) return;
  if (profile.summary?.adapter === 'responses')
    return profile.summary.model ?? summaryDefaults.model;
  if (profile.summary?.adapter === fakeSummaryAdapter) return fakeSummaryAdapter;
}

export function validateSummaryProfile(profile: RuntimeConfig['profile']): void {
  const config = profile.summary;
  if (!config || config.adapter === 'none') return;
  if (unavailableSummarySource(profile)) return;
  if (!['responses', fakeSummaryAdapter].includes(config.adapter))
    throw new Error('Unknown conversation summarizer');
  const model = config.model ?? summaryDefaults.model;
  if (
    model !== summaryDefaults.model &&
    config.maxUsdPerHour !== undefined &&
    config.maxOutputTokens === undefined
  )
    throw new Error('Summary model requires a maximum output token count for an hourly budget');
  if (
    model !== summaryDefaults.model &&
    (config.inputUsdPerMillion === undefined || config.outputUsdPerMillion === undefined)
  )
    throw new Error('Summary model requires explicit USD token prices');
  if (
    config.adapter === 'responses' &&
    model !== summaryDefaults.model &&
    config.contextWindowTokens === undefined
  )
    throw new Error('Custom summary model requires its context window in tokens');
}

function unavailableSummarySource(profile: RuntimeConfig['profile']) {
  const source = profile.summary?.credentialSource;
  return Boolean(source && !compatibleSummaryCredential(profile, source));
}

function summaryRuntimeEnabled(profile: RuntimeConfig['profile']) {
  return summariesEnabled(profile) && summaryModelReady(profile);
}

function validateRuntimeSummary(profile: RuntimeConfig['profile']) {
  // Invalid profile configuration still fails; a saved bound model can remain unavailable.
  if (!profile.summary?.credentialSource || summaryModelReady(profile))
    validateSummaryProfile(profile);
}

export function conversationSummary(
  store: Store,
  id: SessionId,
  profile: RuntimeConfig['profile'],
  transport: SummaryTransport | undefined,
  secret: SlotResolver,
): ConversationSummaryWorker | undefined {
  const config = profile.summary;
  validateRuntimeSummary(profile);
  if (!config || !summaryRuntimeEnabled(profile)) return;
  const model = config.model ?? summaryDefaults.model;
  const priceSource =
    config.inputUsdPerMillion !== undefined || config.outputUsdPerMillion !== undefined
      ? 'Configured summary token rates'
      : summaryDefaults.priceSource;
  const dispatched = (): ((response: unknown) => void) => {
    const receipt = identity.next('usage');
    store.usage.record(
      receipt,
      {
        source: 'summary',
        sessionId: id,
        provider: summaryProvider,
        model,
        payer: 'operator',
        executionRoute: 'direct_model_api',
        priceSource,
      },
      { requests: 1, gap: 'summary_usage_unconfirmed' },
    );
    return (response) => {
      const usage = summaryUsage(response);
      if (!usage) return;
      const actual = (response as { model?: unknown }).model;
      const reportedModel = typeof actual === 'string' ? actual : model;
      store.usage.finishResponse(receipt, {
        ...usage,
        model: reportedModel,
        ...(reportedModel === model
          ? { usd: summarizer.cost(usage), estimated: true }
          : { gap: 'summary_model_rate_unavailable' }),
      });
    };
  };
  const summarizer: FakeSummarizer | ResponsesSummarizer =
    config.adapter === fakeSummaryAdapter
      ? new FakeSummarizer()
      : new ResponsesSummarizer({
          transport: transport
            ? observedSummary(transport, dispatched)
            : summaryTransport(secret, summaryEndpoint, config.networkIdleMs, dispatched),
          instructions: profileText(config.instructions ?? summaryInstructions),
          ...(config.reasoningEffort === undefined
            ? {}
            : { reasoningEffort: config.reasoningEffort }),
          ...(config.store === undefined ? {} : { store: config.store }),
          model,
          ...(config.contextWindowTokens === undefined
            ? {}
            : { contextWindowTokens: config.contextWindowTokens }),
          ...(config.maxOutputTokens === undefined
            ? {}
            : { maxOutputTokens: config.maxOutputTokens }),
          inputUsdPerMillion: config.inputUsdPerMillion ?? summaryDefaults.inputUsdPerMillion,
          outputUsdPerMillion: config.outputUsdPerMillion ?? summaryDefaults.outputUsdPerMillion,
        });
  return new ConversationSummaryWorker({
    store,
    id,
    config,
    scheduler,
    model: summarizer,
    pricing: summarizer,
  });
}

function observedSummary(
  transport: SummaryTransport,
  begin: () => (response: unknown) => void,
): SummaryTransport {
  return {
    async send(body, signal) {
      signal.throwIfAborted();
      const observe = begin();
      const result = await transport.send(body, signal);
      observe(result);
      return result;
    },
  };
}
