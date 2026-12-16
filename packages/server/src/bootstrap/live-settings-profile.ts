import { hasResponsesChoices } from '@ovh/live';
import { InputError } from '@ovh/core/contracts';
import type { LiveSettingsInput, RuntimeConfig } from '@ovh/core/contracts';
import { applyModelRoles } from './model-role-connections';
import { summariesEnabled } from './summary-connection';
import { textTitleCredentialAvailable, type SummaryAccess } from './summary-access';

type Profile = RuntimeConfig['profile'];

export async function validateModelAccess(
  value: LiveSettingsInput,
  listModels: { summaryAccess?: (base: Profile, profile: Profile) => Promise<SummaryAccess> },
  base: Profile,
  next: LiveSettingsInput,
) {
  const profile = mergedProfile(base, next);
  applyModelRoles(profile, next.modelRoles);
  const requiresAccess = requiresSummaryAccess(value, profile);
  const requiresTextAccess = requiresNativeTextAccess(value, profile);
  if ((requiresAccess || requiresTextAccess) && listModels.summaryAccess) {
    const access = await listModels.summaryAccess(base, profile);
    if (requiresAccess && !access.available)
      throw new InputError(
        access.problem ??
          'The summary API key is unavailable. Set up an existing compatible connection first.',
      );
    if (requiresTextAccess && !textTitleCredentialAvailable(profile, access))
      throw new InputError(
        'The text model API key is unavailable. Check the existing text connection in API keys.',
      );
  }
}

function requiresSummaryAccess(value: LiveSettingsInput, profile: Profile): boolean {
  return Boolean(
    value.modelRoles?.summaries === true ||
    value.modelRoles?.titles === 'summary' ||
    (value.modelRoles?.summary?.credentialSource &&
      (summariesEnabled(profile) || profile.conversation_title_model === 'summary')),
  );
}

function requiresNativeTextAccess(value: LiveSettingsInput, profile: Profile): boolean {
  return Boolean(
    value.modelRoles?.titles === 'text' &&
    profile.dispatcher &&
    hasResponsesChoices(profile.dispatcher),
  );
}

export function mergedProfile(base: Profile, overrides: LiveSettingsInput): Profile {
  const profile = structuredClone(base);
  if (overrides.adapter) profile.live.adapter = overrides.adapter;
  const adapters = new Map(Object.entries(profile.live.adapters ?? {}));
  for (const [id, block] of Object.entries(overrides.adapters ?? {}))
    adapters.set(id, { ...adapters.get(id), ...block.values });
  profile.live.adapters = Object.fromEntries(adapters);
  return profile;
}
