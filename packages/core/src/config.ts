import type { ConfigLayer, EffectiveConfig } from './contracts';
import { parseConfig, parseRuntimeConfig } from './validation';

const defaults: ConfigLayer = {
  config_version: 1,
  default_profile: 'default',
  trusted_folders: [],
  server: { host: '127.0.0.1', port: 7878 },
  auth: { mode: 'none' },
  profile: { adapter: 'fake', budget: 4000, strings: {} },
};
export interface Layer {
  name: string;
  value: unknown;
}
function isObject(value: unknown): value is { [key: string]: unknown } {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function overlay(
  target: { [key: string]: unknown },
  input: { [key: string]: unknown },
  source: string,
  origins: { [key: string]: string },
  prefix = '',
): void {
  for (const [key, value] of Object.entries(input)) {
    const path = prefix ? `${prefix}.${key}` : key;
    if (isObject(value)) {
      const existing = target[key];
      const nested = isObject(existing) ? existing : {};
      target[key] = nested;
      overlay(nested, value, source, origins, path);
    } else {
      target[key] = value;
      origins[path] = source;
    }
  }
}
export function effectiveConfig(layers: Layer[], projectTrusted: boolean): EffectiveConfig {
  const values: { [key: string]: unknown } = {};
  const origins: { [key: string]: string } = {};
  for (const layer of [{ name: 'defaults', value: defaults }, ...layers]) {
    overlay(values, { ...parseConfig(layer.value) }, layer.name, origins);
  }
  return { values: parseRuntimeConfig(values), origins, projectTrusted };
}
