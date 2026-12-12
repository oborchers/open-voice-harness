import { validateSearchConfig } from '@ovh/live';
import { validateSecretName } from '../platform/secrets';
import { validateSummaryProfile } from './summary';
import { effectiveConfig, parseConfig } from '@ovh/core';
import type { ConfigLayer, EffectiveConfig } from '@ovh/core/contracts';
import type { Layer } from '@ovh/core';
import { absolute, folder, globalFolder, readLayer, writeLayer } from '../platform/runtime';

export interface LaunchOptions {
  cwd: string;
  home?: string;
  profile?: string;
  host?: string;
  port?: number;
  fresh?: boolean;
}
function selectedProfile(
  options: LaunchOptions,
  project: ConfigLayer,
  global: ConfigLayer,
): string {
  const name = options.profile ?? project.default_profile ?? global.default_profile ?? 'default';
  if (!/^[a-zA-Z0-9_-]+$/.test(name)) throw new Error('Invalid profile name');
  return name;
}
function cliLayer(options: LaunchOptions, profile: string): Layer {
  const server: NonNullable<ConfigLayer['server']> = {};
  if (options.host !== undefined) server.host = options.host;
  if (options.port !== undefined) server.port = options.port;
  return { name: 'command-line', value: { config_version: 1, server, default_profile: profile } };
}
export function configuration(options: LaunchOptions): {
  config: EffectiveConfig;
  cwd: string;
  statePath: string;
  home: string;
} {
  const cwd = folder(options.cwd);
  const home = options.home ?? globalFolder();
  const global = parseConfig(readLayer(`${home}/config.toml`) ?? { config_version: 1 });
  const trusted = global.trusted_folders?.includes(cwd) ?? false;
  const project: ConfigLayer = trusted
    ? parseConfig(readLayer(`${cwd}/.ovh/config.toml`) ?? { config_version: 1 })
    : ({ config_version: 1 } as const);
  const profileName = selectedProfile(options, project, global);
  const globalProfile = readLayer(`${home}/profiles/${profileName}/profile.toml`);
  const projectProfile = trusted
    ? readLayer(`${cwd}/.ovh/profiles/${profileName}/profile.toml`)
    : undefined;
  if (profileName !== 'default' && !globalProfile && !projectProfile)
    throw new Error('Profile not found');
  const layers: Layer[] = [{ name: 'global', value: global }];
  if (globalProfile) layers.push({ name: `profile:global:${profileName}`, value: globalProfile });
  if (projectProfile)
    layers.push({ name: `profile:project:${profileName}`, value: projectProfile });
  if (trusted) layers.push({ name: 'project', value: project });
  layers.push(cliLayer(options, profileName));
  const config = effectiveConfig(layers, trusted);
  validateProfile(config.values.profile);
  return {
    config,
    cwd,
    home,
    statePath: absolute(config.values.state_path ?? `${home}/state/runtime.sqlite`, home),
  };
}
export function trust(options: LaunchOptions): void {
  const home = options.home ?? globalFolder();
  const global = parseConfig(readLayer(`${home}/config.toml`) ?? { config_version: 1 });
  global.trusted_folders = [...new Set([...(global.trusted_folders ?? []), folder(options.cwd)])];
  writeLayer(`${home}/config.toml`, global);
}

function validateProfile(profile: EffectiveConfig['values']['profile']): void {
  if (new TextEncoder().encode(profile.strings['interruption_instructions'] ?? '').length > 500)
    throw new Error('interruption_instructions must fit within 500 UTF-8 bytes');
  validateSummaryProfile(profile);
  validateSearchConfig(profile.tools?.search, validateSecretName);
}
