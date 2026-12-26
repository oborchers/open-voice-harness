import { profileText, taskText } from '@ovh/core';
import type { Store } from '@ovh/core';
import type { ModelHttp, RuntimeConfig, SessionId, SlotResolver } from '@ovh/core/contracts';
import {
  FakeSummarizer,
  ModelSummarizer,
  fakeSummaryAdapter,
  sdkModelProvider,
  summaryInstructions,
} from '@ovh/live';
import { ConversationSummaryWorker } from '../ingress/conversation-summary';
import { modelHttp } from '../platform/model';
import { scheduler } from '../platform/provider';
import { providerBackground, summariesEnabled } from './background-roles';
import { modelUsage } from './usage';

type Profile = RuntimeConfig['profile'];

export function conversationSummary(
  store: Store,
  id: SessionId,
  profile: Profile,
  access: { key: SlotResolver | undefined; http?: ModelHttp | undefined },
): ConversationSummaryWorker | undefined {
  if (!summariesEnabled(profile)) return;
  const summarizer =
    profile.live.adapter === fakeSummaryAdapter
      ? new FakeSummarizer()
      : providerSummarizer(store, id, profile, access);
  if (!summarizer) return;
  return new ConversationSummaryWorker({
    store,
    id,
    config: profile.summary ?? {},
    scheduler,
    model: summarizer,
    pricing: summarizer,
  });
}

function providerSummarizer(
  store: Store,
  id: SessionId,
  profile: Profile,
  { key, http = modelHttp }: { key: SlotResolver | undefined; http?: ModelHttp | undefined },
): ModelSummarizer | undefined {
  const background = providerBackground(profile);
  if (!background || !key) return;
  const { config, contextTokens, outputTokens, budgetOutputTokens } = background.summary;
  const maxOutputTokens =
    profile.summary?.maxOutputTokens ??
    (profile.summary?.maxUsdPerHour === undefined ? undefined : budgetOutputTokens);
  const provider = sdkModelProvider({
    config,
    http,
    key: () => summaryKey(key),
    maxRetries: 0,
    usage: modelUsage(store, {
      source: 'summary',
      sessionId: id,
      executionRoute: 'direct_model_api',
    })(config),
  });
  return new ModelSummarizer({
    provider,
    model: config.model,
    instructions: profileText(profile.summary?.instructions ?? summaryInstructions),
    task: taskText('Compact the conversation.'),
    contextTokens,
    outputTokens,
    ...(maxOutputTokens === undefined ? {} : { maxOutputTokens }),
  });
}

async function summaryKey(resolve: SlotResolver): Promise<string> {
  try {
    return await resolve('api_key')();
  } catch {
    throw Object.assign(new Error('The voice provider API key is unavailable'), {
      chargeable: false,
      retryable: false,
    });
  }
}
