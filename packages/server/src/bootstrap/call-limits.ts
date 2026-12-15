import { idleDefaults } from '@ovh/core';
import type {
  CallLimits,
  CallLimitsInput,
  EffectiveConfig,
  RuntimeConfig,
} from '@ovh/core/contracts';

const keys = ['safetyCloseAfterSeconds', 'maxCallSeconds'] as const;

export function callLimits(base: EffectiveConfig, config: EffectiveConfig): CallLimits {
  const limit = (key: (typeof keys)[number]) => ({
    seconds: config.values.profile.idle?.[key] ?? idleDefaults[key],
    inheritedSeconds: base.values.profile.idle?.[key] ?? idleDefaults[key],
    origin: config.origins[`profile.idle.${key}`] ?? 'defaults',
  });
  return {
    safetyCloseAfterSeconds: limit('safetyCloseAfterSeconds'),
    maxCallSeconds: limit('maxCallSeconds'),
    scope: 'folder-profile',
    applies: 'next-call',
  };
}

export function applyCallLimits(
  profile: RuntimeConfig['profile'],
  origins: EffectiveConfig['origins'],
  overrides: CallLimitsInput,
): void {
  for (const key of keys) {
    const value = overrides[key];
    if (value === undefined) continue;
    profile.idle = { ...profile.idle, [key]: value };
    origins[`profile.idle.${key}`] = 'browser-settings';
  }
}
