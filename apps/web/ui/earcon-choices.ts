import type { EarconSettingsInput } from '@ovh/core/contracts';

/** What to save: only the choices that differ from the profile defaults. */
export function soundChanges(
  value: EarconSettingsInput,
  defaults: EarconSettingsInput,
): EarconSettingsInput {
  const assets = Object.fromEntries(
    Object.entries(value.assets ?? {}).filter(
      ([name, choice]) => choice !== 'profile' && choice !== defaults.assets?.[name],
    ),
  );
  return {
    ...(value.enabled !== undefined && value.enabled !== defaults.enabled
      ? { enabled: value.enabled }
      : {}),
    ...(Object.keys(assets).length ? { assets } : {}),
  };
}
