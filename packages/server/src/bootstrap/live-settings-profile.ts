import { applyEarcons } from './earcon-settings';
import { applyCallLimits } from './call-limits';
import type { languageSettings } from './language-settings';
import { hasResponsesChoices } from '@ovh/live';
import { InputError } from '@ovh/core/contracts';
import type {
  AdapterSettingsBlock,
  CallLimitsInput,
  EarconSettingsInput,
  EffectiveConfig,
  LiveSettingsInput,
  RuntimeConfig,
} from '@ovh/core/contracts';
import { applyModelRoles, updateModelRoles } from './model-role-connections';
import { summariesEnabled } from './summary-connection';
import { textTitleCredentialAvailable, type SummaryAccess } from './summary-access';

export type Profile = RuntimeConfig['profile'];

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

export function nextLiveSettings(
  overrides: LiveSettingsInput,
  value: LiveSettingsInput,
  changes: [string, AdapterSettingsBlock][],
  profile: Profile,
): LiveSettingsInput {
  const versioned = new Map(Object.entries(overrides.adapters ?? {}));
  for (const [id, block] of changes) {
    if (Object.keys(block.values).length) versioned.set(id, block);
    else versioned.delete(id);
  }
  const adapter = value.adapter ?? overrides.adapter;
  const language = value.language === undefined ? overrides.language : value.language;
  const modelRoles = value.modelRoles
    ? updateModelRoles(profile, overrides.modelRoles, value.modelRoles)
    : overrides.modelRoles;
  return {
    ...(adapter && adapter !== profile.live.adapter ? { adapter } : {}),
    ...(language != null ? { language } : {}),
    ...(modelRoles ? { modelRoles } : {}),
    adapters: Object.fromEntries(versioned),
  };
}

function originPath(id: string, key: string): string {
  return `profile.live.adapters.${id}.${key}`;
}

export function adapterSettingOrigin(config: EffectiveConfig, id: string, key: string) {
  const nestedOrigin =
    key === 'responsesEffort'
      ? config.origins[originPath(id, 'options.responses.reasoning.effort')]
      : undefined;
  return config.origins[originPath(id, key)] ?? nestedOrigin ?? 'defaults';
}

export function applySettings(
  base: EffectiveConfig,
  config: EffectiveConfig,
  settings: {
    overrides: LiveSettingsInput;
    soundOverrides: EarconSettingsInput;
    limits: CallLimitsInput;
  },
  language: ReturnType<ReturnType<typeof languageSettings>['resolve']>,
): void {
  const { overrides, soundOverrides, limits } = settings;
  const profile = mergedProfile(base.values.profile, overrides);
  const origins = {
    ...base.origins,
    ...Object.fromEntries(
      Object.entries(config.origins).filter(([field]) => field.startsWith('server.')),
    ),
  };
  if (overrides.adapter) origins['profile.live.adapter'] = 'browser-settings';
  if (language.value === undefined) delete profile.language;
  else profile.language = language.value;
  origins['profile.language'] = language.origin;
  for (const [id, block] of Object.entries(overrides.adapters ?? {}))
    for (const key of Object.keys(block.values)) origins[originPath(id, key)] = 'browser-settings';
  applyModelRoles(profile, overrides.modelRoles, origins);
  applyEarcons(profile, origins, soundOverrides);
  applyCallLimits(profile, origins, limits);
  config.values.profile = profile;
  config.origins = origins;
  if (profile.live.adapter)
    config.selectedAdapter = {
      name: profile.live.adapter,
      origin: origins['profile.live.adapter'] ?? 'defaults',
    };
}
