import type { logLevel } from '../platform/process-diagnostics';
import { validateSearchConfig, withoutClientDelegation, withoutSetupLines } from '@ovh/live';
import { keepClientDelegationLimit } from './client-delegation-limit';
import { validateSecretName } from '../platform/secrets';
import { effectiveConfig, parseConfig } from '@ovh/core';
import type { ConfigLayer, EffectiveConfig } from '@ovh/core/contracts';
import type { Layer } from '@ovh/core';
import { absolute, folder, globalFolder, readLayer, writeLayer } from '../platform/runtime';
import { readWorkspaceSettings, workspaceSettingsPath } from './workspace-settings';
import type { ImportedLayers, WorkspaceSettings } from './workspace-settings';
import { renameSavedTools } from './saved-tools';
import { updateWorkspaceSettings } from './workspace-settings';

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
interface ConfigFiles {
  home: string;
  cwd: string;
  global: ConfigLayer;
  project: ConfigLayer;
  trusted: boolean;
  warn(this: void, message: string): void;
  warnings: Set<string>;
}

export function configurationFiles(options: LaunchOptions): ConfigFiles {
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
    : { config_version: 1 };
  return { home, cwd, global, project, trusted, warn, warnings };
}

export function configuredProfile(options: LaunchOptions, files: ConfigFiles): string {
  return selectedProfile(options, files.project, files.global);
}

export function readProfileLayers(files: ConfigFiles, name: string): ImportedLayers {
  const { home, cwd, trusted, warn } = files;
  const read = (path: string) => {
    const value = readLayer(path);
    return value === undefined ? undefined : parseConfig(value, warn);
  };
  const global = read(profilePath(home, name));
  const project = trusted ? read(profilePath(`${cwd}/.ovh`, name)) : undefined;
  if (name !== 'default' && !global && !project) throw new Error('Profile not found');
  const unlock = read(unlockPath(home, name));
  return { ...(global && { global }), ...(unlock && { unlock }), ...(project && { project }) };
}

export function configuration(
  options: LaunchOptions,
  starter?: ConfigLayer,
  /** A candidate unlock layer to validate before it is written. */
  unlock?: ConfigLayer,
) {
  const files = configurationFiles(options);
  const { home, cwd, trusted } = files;
  const path = workspaceSettingsPath(home, cwd);
  const imported = options.profile === undefined ? readWorkspaceSettings(path) : undefined;
  if (imported?.requiresTrust && !trusted)
    throw new Error(
      'This working folder is no longer trusted. Run ovh migrate restore or explicitly trust it again.',
    );
  const name = configuredProfile(
    imported ? { ...options, profile: imported.source } : options,
    files,
  );
  const named = migrateSavedTools(
    imported?.layers ?? readProfileLayers(files, name),
    imported ? { path } : { path: unlockPath(home, name) },
    Boolean(imported),
  );
  return resolveConfiguration(options, files, {
    name,
    named,
    starter,
    unlock,
    workspace: imported && { path, settings: imported },
  });
}

export const unlockHeader = `# Written by Open Voice Harness from Settings.
# This layer is applied on top of profile.toml in the same folder: its values win,
# lists replace and tables merge. Edit it freely, or delete it to undo every choice.

`;

/** Saved settings keep working across a tool rename: rewrite them once, on first read. */
function migrateSavedTools(layers: ImportedLayers, target: { path: string }, imported: boolean) {
  const keys = imported ? (['global', 'unlock', 'project'] as const) : (['unlock'] as const);
  const next: ImportedLayers = { ...layers };
  let changed = false;
  for (const key of keys) {
    const layer = layers[key];
    const renamed = layer && renameSavedTools(layer);
    if (renamed) {
      next[key] = renamed;
      changed = true;
    }
  }
  if (!changed) return layers;
  if (imported)
    updateWorkspaceSettings(target.path, (settings) => {
      for (const key of keys) if (next[key]) settings.layers[key] = next[key];
    });
  else writeLayer(target.path, next.unlock!, unlockHeader);
  return next;
}

interface Selection {
  name: string;
  named: ImportedLayers;
  starter?: ConfigLayer | undefined;
  unlock?: ConfigLayer | undefined;
  workspace?: { path: string; settings: WorkspaceSettings } | undefined;
}

function configurationLayers(
  options: LaunchOptions,
  files: ConfigFiles,
  selection: Selection,
): Layer[] {
  const { global, project, trusted } = files;
  const { name, named, starter } = selection;
  const layers: Layer[] = [{ name: 'global', value: global }];
  const profile = named.global ?? starter;
  const unlock = selection.unlock ?? named.unlock;
  if (profile) layers.push({ name: `profile:global:${name}`, value: profile });
  if (unlock) layers.push({ name: `unlock:${name}`, value: unlock });
  if (trusted && named.project)
    layers.push({ name: `profile:project:${name}`, value: named.project });
  if (trusted) layers.push({ name: 'project', value: project });
  return [...layers, cliLayer(options, name)];
}

export function resolveConfiguration(
  options: LaunchOptions,
  files: ConfigFiles,
  selection: Selection,
) {
  const { home, cwd, global, project, trusted, warn, warnings } = files;
  const { name, named, workspace } = selection;
  const layers = configurationLayers(options, files, selection);
  const config = effectiveConfig(layers, trusted, warn);
  migrateProfile(config.values.profile, warn);
  validateProfile(config.values.profile);
  return {
    config,
    sharedSkillConfig: sharedSkillConfiguration(config, layers, Boolean(workspace), warn),
    warnings: [...warnings],
    cwd,
    home,
    workspace,
    unlock: { path: workspace?.path ?? unlockPath(home, name), layer: named.unlock },
    profileFile:
      workspace?.path ??
      (named.global
        ? profilePath(home, name)
        : named.project
          ? profilePath(`${cwd}/.ovh`, name)
          : `${home}/config.toml`),
    trustedAgentFolders: new Set([
      cwd,
      ...(global.trusted_folders ?? []).map((path) => canonicalTrustEntry(path, home)),
    ]),
    canCreateDefault:
      !workspace &&
      name === 'default' &&
      !named.global &&
      !named.project &&
      !global.profile &&
      !project.profile,
    statePath: absolute(config.values.state_path ?? `${home}/state/runtime.sqlite`, home),
  };
}
/** Lines of earlier versions that must not stop the start. */
function migrateProfile(
  profile: EffectiveConfig['values']['profile'],
  warn: (message: string) => void,
): void {
  const { live } = profile;
  const old = withoutClientDelegation(withoutSetupLines(live.adapters ?? {}, warn), warn);
  if (live.adapters) live.adapters = old.blocks;
  keepClientDelegationLimit(profile, old.limit, warn);
}

function sharedSkillConfiguration(
  config: EffectiveConfig,
  layers: Layer[],
  imported: boolean,
  warn: ConfigFiles['warn'],
) {
  if (!config.projectTrusted && !imported) return config;
  const shared = layers.filter(
    ({ name }) =>
      name === 'global' ||
      (!imported && (name.startsWith('profile:global:') || name.startsWith('unlock:'))),
  );
  return effectiveConfig(shared, false, warn);
}

function canonicalTrustEntry(path: string, home: string): string {
  try {
    return folder(absolute(path, home));
  } catch {
    return path;
  }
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
  validateSearchConfig(profile.tools?.search, validateSecretName);
}
