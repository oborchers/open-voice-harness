import { profileText } from '@ovh/core';
import type { Store } from '@ovh/core';
import type { RuntimeConfig, SessionId, SlotResolver, SummaryTransport } from '@ovh/core/contracts';
import {
  FakeSummarizer,
  ResponsesSummarizer,
  summaryInstructions,
  summaryDefaults,
  fakeSummaryAdapter,
  summaryEndpoint,
} from '@ovh/live';
import { ConversationSummaryWorker } from '../ingress/conversation-summary';
import { scheduler } from '../platform/provider';
import { summaryTransport } from '../platform/summary';

export function validateSummaryProfile(profile: RuntimeConfig['profile']): void {
  const config = profile.summary;
  if (!config || config.adapter === 'none') return;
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

export function conversationSummary(
  store: Store,
  id: SessionId,
  profile: RuntimeConfig['profile'],
  transport: SummaryTransport | undefined,
  secret: SlotResolver,
): ConversationSummaryWorker | undefined {
  validateSummaryProfile(profile);
  const config = profile.summary;
  if (!config || config.adapter === 'none') return;
  const model = config.model ?? summaryDefaults.model;
  const summarizer =
    config.adapter === fakeSummaryAdapter
      ? new FakeSummarizer()
      : new ResponsesSummarizer({
          transport: transport ?? summaryTransport(secret, summaryEndpoint, config.networkIdleMs),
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
