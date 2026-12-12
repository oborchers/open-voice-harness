import { profileText } from '@ovh/core';
import type { Store } from '@ovh/core';
import type { RuntimeConfig, SessionId, SummaryTransport } from '@ovh/core/contracts';
import {
  FakeSummarizer,
  ResponsesSummarizer,
  summaryInstructions,
  summaryDefaults,
} from '@ovh/live';
import { ConversationSummaryWorker } from '../ingress/conversation-summary';
import { profileKeyEnvironment } from './live-registry';
import { scheduler } from '../platform/provider';
import { summaryTransport } from '../platform/summary';

export function validateSummaryProfile(profile: RuntimeConfig['profile']): void {
  const config = profile.summary;
  if (!config || config.adapter === 'none') return;
  if (!['responses', 'fake'].includes(config.adapter))
    throw new Error('Unknown conversation summarizer');
  const model = config.model ?? summaryDefaults.model;
  if (
    model !== summaryDefaults.model &&
    (config.inputUsdPerMillion === undefined || config.outputUsdPerMillion === undefined)
  )
    throw new Error('Summary model requires explicit USD token prices');
}

export function conversationSummary(
  store: Store,
  id: SessionId,
  profile: RuntimeConfig['profile'],
  transport?: SummaryTransport,
  key?: () => Promise<string>,
): ConversationSummaryWorker | undefined {
  validateSummaryProfile(profile);
  const config = profile.summary;
  if (!config || config.adapter === 'none') return;
  const model = config.model ?? summaryDefaults.model;
  const summarizer =
    config.adapter === 'fake'
      ? new FakeSummarizer(config.maxCharacters ?? 6000)
      : new ResponsesSummarizer({
          transport:
            transport ??
            summaryTransport(
              config.api_key?.slice(4) ??
                // DR-1249 (Profil, Schlüssel-Slots, Einstellungen und generische Oberfläche des Open Voice
                // Harness auf den Adaptervertrag umstellen) gives summaries their own slot.
                (profile.live.adapter === 'gemini-live'
                  ? 'OPENAI_API_KEY'
                  : (key ?? profileKeyEnvironment(profile))),
            ),
          instructions: profileText(summaryInstructions),
          model,
          maxCharacters: config.maxCharacters ?? 6000,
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
