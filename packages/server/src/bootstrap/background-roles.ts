import type { RuntimeConfig, SlotResolver } from '@ovh/core/contracts';
import { backgroundModels, fakeSummaryAdapter } from '@ovh/live';
import type { SecretOptions } from '../platform/secrets';
import { liveSecrets } from './secrets';

type Profile = RuntimeConfig['profile'];

export function summariesEnabled(profile: Profile): boolean {
  return profile.summary?.enabled !== false;
}

export function titlesEnabled(profile: Profile): boolean {
  return profile.conversation_titles !== false;
}

/** The fixed title and summary models of the voice provider. */
export function providerBackground(profile: Profile) {
  return backgroundModels(profile.live.adapter);
}

export function summaryModelId(profile: Profile): string | undefined {
  if (!summariesEnabled(profile)) return;
  if (profile.live.adapter === fakeSummaryAdapter) return fakeSummaryAdapter;
  return providerBackground(profile)?.summary.config.model;
}

/** Titles and summaries use the voice provider's API key, never another one. */
export function backgroundKey(profile: Profile, secrets: SecretOptions): SlotResolver | undefined {
  const background = providerBackground(profile);
  if (background) return liveSecrets(profile, background.descriptor, secrets).resolve;
}

/** Reads credential availability only. This never lists models or runs inference. */
export function backgroundAccess(secrets: SecretOptions) {
  return async (profile: Profile): Promise<boolean> => {
    const resolve = backgroundKey(profile, secrets);
    if (!resolve) return false;
    try {
      await resolve('api_key')();
      return true;
    } catch {
      return false;
    }
  };
}

export type BackgroundAccess = ReturnType<typeof backgroundAccess>;
