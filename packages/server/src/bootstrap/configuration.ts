import type { logLevel } from '../platform/process-diagnostics';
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
  hearingCaptureSeconds?: number;
  logLevel?: ReturnType<typeof logLevel>;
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
/** Choices made in the settings, applied on top of the profile's own file. */
export function unlockPath(home: string, profileName: string): string {
  return `${home}/profiles/${profileName}/unlock.toml`;
}
export function profilePath(home: string, profileName: string): string {
  return `${home}/profiles/${profileName}/profile.toml`;
}
export function configuration(
  options: LaunchOptions,
  starter?: ConfigLayer,
  /** A candidate unlock layer to validate before it is written. */
  unlock?: ConfigLayer,
): {
  config: EffectiveConfig;
  sharedSkillConfig: EffectiveConfig;
  cwd: string;
  statePath: string;
  home: string;
  trustedAgentFolders: ReadonlySet<string>;
  canCreateDefault: boolean;
  warnings: string[];
} {
  const cwd = folder(options.cwd);
  const home = options.home ?? globalFolder();
  const warnings = new Set<string>();
  const warn = (message: string) => {
    warnings.add(message);
  };
  const global = parseConfig(readLayer(`${home}/config.toml`) ?? { config_version: 1 }, warn);
  const trusted = global.trusted_folders?.includes(cwd) ?? false;
  const project: ConfigLayer = trusted
    ? parseConfig(readLayer(`${cwd}/.ovh/config.toml`) ?? { config_version: 1 }, warn)
    : ({ config_version: 1 } as const);
  const profileName = selectedProfile(options, project, global);
  const layers: Layer[] = [{ name: 'global', value: global }];
  const profiles = profileLayers({ home, cwd, profileName, trusted }, starter, unlock);
  layers.push(...profiles);
  if (trusted) layers.push({ name: 'project', value: project });
  layers.push(cliLayer(options, profileName));
  const config = effectiveConfig(layers, trusted, warn);
  validateProfile(config.values.profile);
  return {
    config,
    sharedSkillConfig: trusted
      ? effectiveConfig(
          layers.filter(({ name }) => name !== 'project' && !name.startsWith('profile:project:')),
          false,
          warn,
        )
      : config,
    warnings: [...warnings],
    cwd,
    home,
    trustedAgentFolders: new Set([
      cwd,
      ...(global.trusted_folders ?? []).map((path) => canonicalTrustEntry(path, home)),
    ]),
    canCreateDefault: canCreateDefault(
      profileName,
      profiles.filter(({ name }) => !name.startsWith('unlock:')),
      global,
      project,
    ),
    statePath: absolute(config.values.state_path ?? `${home}/state/runtime.sqlite`, home),
  };
}
function canonicalTrustEntry(path: string, home: string): string {
  try {
    return folder(absolute(path, home));
  } catch {
    return path;
  }
}

function profileLayers(
  context: { home: string; cwd: string; profileName: string; trusted: boolean },
  starter: ConfigLayer | undefined,
  candidate: ConfigLayer | undefined,
): Layer[] {
  const { home, cwd, profileName, trusted } = context;
  const global = readLayer(profilePath(home, profileName));
  const project = trusted ? readLayer(profilePath(`${cwd}/.ovh`, profileName)) : undefined;
  if (profileName !== 'default' && !global && !project) throw new Error('Profile not found');
  const layers: Layer[] = [];
  if (global || starter)
    layers.push({ name: `profile:global:${profileName}`, value: global ?? starter });
  const unlock = candidate ?? readLayer(unlockPath(home, profileName));
  if (unlock) layers.push({ name: `unlock:${profileName}`, value: unlock });
  if (project) layers.push({ name: `profile:project:${profileName}`, value: project });
  return layers;
}

function canCreateDefault(
  name: string,
  profiles: Layer[],
  global: ConfigLayer,
  project: ConfigLayer,
) {
  return name === 'default' && !profiles.length && !global.profile && !project.profile;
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
