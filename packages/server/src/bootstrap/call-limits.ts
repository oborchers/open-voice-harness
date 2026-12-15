import { idleDefaults } from '@ovh/core';
import type {
  CallLimits,
  CallLimitsInput,
  EffectiveConfig,
  RuntimeConfig,
} from '@ovh/core/contracts';

const keys = ['safetyCloseAfterSeconds', 'maxCallSeconds'] as const;

export function callLimits(base: EffectiveConfig, config: EffectiveConfig): CallLimits {
  const current = { ...idleDefaults, ...config.values.profile.idle };
  const inherited = { ...idleDefaults, ...base.values.profile.idle };
  const limit = (key: (typeof keys)[number]) => ({
    seconds: current[key],
    inheritedSeconds: inherited[key],
    // Effective config records an origin for every built-in value before applying overrides.
    origin: config.origins[`profile.idle.${key}`]!,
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
