import { parseCostWarningPreferences, type Store } from '@ovh/core';
import type { CostWarningPreferences } from '@ovh/core/contracts';
import { readLayer, writeLayer } from './runtime';

function savedPreferences(path: string): CostWarningPreferences {
  const defaults = { timeZone: 'UTC' };
  try {
    const saved = readLayer(path);
    return saved === undefined ? defaults : parseCostWarningPreferences(saved);
  } catch {
    return defaults;
  }
}

export function costWarningSettings(home: string, usage: Store['usage']) {
  const path = `${home}/state/cost-warnings.toml`;
  let preferences = savedPreferences(path);
  return {
    get: (includeDisabled: boolean) => usage.costWarnings(preferences, includeDisabled),
    set(value: CostWarningPreferences) {
      writeLayer(path, value);
      preferences = value;
      return usage.costWarnings(preferences, true);
    },
  };
}
