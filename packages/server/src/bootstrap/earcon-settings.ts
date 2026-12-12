import { effectiveConfig, parseEarconSettingsInput } from '@ovh/core';
import type {
  EarconChoice,
  EarconSettings,
  EarconSettingsInput,
  EffectiveConfig,
  RuntimeConfig,
} from '@ovh/core/contracts';

const stock = effectiveConfig([], false).values.profile.earcon_assets!;
function values(profile: RuntimeConfig['profile']): EarconSettingsInput {
  return {
    enabled: profile.earcons ?? true,
    assets: Object.fromEntries(
      Object.entries(stock).map(([name, path]) => {
        const current = profile.earcon_assets?.[name] ?? path;
        const choice: EarconChoice =
          current === '' ? 'off' : current === path ? 'stock' : 'profile';
        return [name, choice];
      }),
    ),
  };
}
function previews(
  input: EarconSettingsInput,
  profile: Record<string, string>,
): Record<string, string> {
  return Object.fromEntries(
    Object.entries(input.assets ?? {}).map(([name, choice]) => [
      name,
      choice === 'off' ? '' : choice === 'stock' ? stock[name]! : (profile[name] ?? ''),
    ]),
  );
}
export function earconSettings(base: EffectiveConfig, paths: Record<string, string>) {
  const defaults = values(base.values.profile);
  return {
    get(config: EffectiveConfig, overrides: EarconSettingsInput): EarconSettings {
      return {
        values: values(config.values.profile),
        defaults,
        overrides,
        stockPreviews: { ...stock },
        profilePreviews: { ...paths },
        applies: 'next-call',
        previews: previews(values(config.values.profile), paths),
        origins: Object.fromEntries(
          ['enabled', ...Object.keys(stock)].map((name) => [
            name,
            config.origins[
              name === 'enabled' ? 'profile.earcons' : `profile.earcon_assets.${name}`
            ] ?? 'defaults',
          ]),
        ),
      };
    },
    validate(this: void, value: unknown): EarconSettingsInput {
      return parseEarconSettingsInput(value);
    },
  };
}
export function applyEarcons(
  profile: RuntimeConfig['profile'],
  origins: Record<string, string>,
  input: EarconSettingsInput,
): void {
  if (input.enabled !== undefined) {
    profile.earcons = input.enabled;
    origins['profile.earcons'] = 'browser-settings';
  }
  for (const [name, choice] of Object.entries(input.assets ?? {})) {
    if (choice === 'profile') continue;
    profile.earcon_assets = {
      ...profile.earcon_assets,
      [name]: choice === 'off' ? '' : stock[name]!,
    };
    origins[`profile.earcon_assets.${name}`] = 'browser-settings';
  }
}
