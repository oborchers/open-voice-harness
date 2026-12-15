import { bindPolicy } from '../ingress/security';
import {
  archiveLayer,
  createLayer,
  digest,
  folder,
  globalFolder,
  profileDirectories,
} from '../platform/runtime';
import { serverLock } from '../platform/server-lock';
import {
  configurationFiles,
  configuredProfile,
  readProfileLayers,
  resolveConfiguration,
  type LaunchOptions,
} from './configuration';
import { configuredLiveSettings, readBrowserGroups, settingsPath } from './live-settings';
import { liveRegistry } from './live-registry';
import {
  readWorkspaceSettings,
  workspaceSettingsPath,
  type WorkspaceSettings,
} from './workspace-settings';
import { describeTransition } from './transition-preview';

type Files = ReturnType<typeof configurationFiles>;

function candidate(options: LaunchOptions, files: Files, name: string) {
  const named = readProfileLayers(files, name);
  const loaded = resolveConfiguration(options, files, { name, named });
  const browser = readBrowserGroups(settingsPath(loaded.home, loaded.cwd, name));
  const inputs = {
    version: 1 as const,
    source: name,
    requiresTrust: loaded.config.projectTrusted,
    layers: named,
    browser,
  };
  const registry = liveRegistry();
  const validate = () => {
    bindPolicy(loaded.config.values);
    registry.validateProfiles(loaded.config.values.profile);
    const settings = configuredLiveSettings(loaded, registry);
    if (loaded.config.values.profile.live.adapter)
      registry.resolveLive(loaded.config.values.profile);
    return settings.languagePreferences();
  };
  let language;
  try {
    language = validate();
  } finally {
    registry.close();
  }
  const plan = `${name}.${digest.hash(
    JSON.stringify({
      inputs,
      folder: loaded.cwd,
      home: loaded.home,
      database: loaded.statePath,
      config: loaded.config,
      language,
    }),
  )}`;
  return { loaded, language, settings: { ...inputs, plan } satisfies WorkspaceSettings };
}

function choices(files: Files, suggested: string, selected: string) {
  const names = new Set([suggested, selected, ...profileDirectories(`${files.home}/profiles`)]);
  if (files.trusted) {
    for (const name of profileDirectories(`${files.cwd}/.ovh/profiles`)) names.add(name);
  }
  return [...names].filter((name) => /^[a-zA-Z0-9_-]+$/.test(name));
}

function hasImport(files: Files, settings: WorkspaceSettings, alternatives: string[]): boolean {
  return (
    alternatives.length > 1 ||
    files.project.default_profile !== undefined ||
    files.global.default_profile !== undefined ||
    Object.keys(settings.layers).length > 0 ||
    Object.keys(settings.browser).length > 0
  );
}

function safeCandidate(options: LaunchOptions, files: Files, name: string) {
  try {
    return candidate(options, files, name);
  } catch {
    // Config parse errors can include the original source text.
    throw new Error(`Could not resolve "${name}". Inspect its configuration files locally.`);
  }
}

function migrationFiles(options: LaunchOptions): Files {
  try {
    return configurationFiles(options);
  } catch {
    throw new Error('Could not read the installation or trusted project configuration.');
  }
}

function alternativesFor(
  options: LaunchOptions,
  files: Files,
  names: string[],
): { name: string; candidate?: ReturnType<typeof candidate> }[] {
  return names.map((name) => {
    try {
      return { name, candidate: candidate(options, files, name) };
    } catch {
      return { name };
    }
  });
}

export function previewTransition(options: LaunchOptions): string {
  const files = migrationFiles(options);
  const path = workspaceSettingsPath(files.home, files.cwd);
  if (readWorkspaceSettings(path))
    return 'This working folder already uses imported settings. Run ovh migrate restore to return to the previous start.';
  const suggested = configuredProfile({ cwd: options.cwd }, files);
  const name = configuredProfile(options, files);
  const names = choices(files, suggested, name);
  const selected = safeCandidate(options, files, name);
  if (!hasImport(files, selected.settings, names))
    return 'No named settings to import for this working folder.';
  if (selected.loaded.canCreateDefault && !selected.loaded.config.values.profile.live.adapter)
    return 'This start still needs setup. Run ovh setup, or run ovh migrate preview --profile <name> to review an existing configuration.';
  return describeTransition({
    suggested,
    selected,
    alternatives: alternativesFor(
      options,
      files,
      names.filter((other) => other !== name),
    ),
  });
}

function offlineTransition<T>(options: LaunchOptions, change: (path: string) => T): T {
  const lock = serverLock(options.home ?? globalFolder());
  try {
    return change(workspaceSettingsPath(lock.home, folder(options.cwd)));
  } finally {
    lock.release();
  }
}

export function applyTransition(options: LaunchOptions, plan: string): string {
  const name = /^([a-zA-Z0-9_-]+)\.[0-9a-f]{64}$/.exec(plan)?.[1];
  if (!name) throw new Error('Run ovh migrate preview, then supply the plan shown there.');
  return offlineTransition(options, (path) => {
    const current = readWorkspaceSettings(path);
    if (current?.plan === plan) return 'This plan is already applied to this working folder.';
    if (current)
      throw new Error(
        'This working folder already uses imported settings. Run ovh migrate restore first.',
      );
    const files = migrationFiles(options);
    const proposed = safeCandidate(options, files, name);
    if (proposed.settings.plan !== plan)
      throw new Error('Settings changed since the preview. Run ovh migrate preview again.');
    createLayer(path, proposed.settings);
    return 'Settings imported. Start OVH in this working folder with the same home.';
  });
}

export function restoreTransition(options: LaunchOptions): string {
  return offlineTransition(options, (path) => {
    try {
      const archived = archiveLayer(path);
      return `Previous start restored. Imported settings and edits were saved to ${JSON.stringify(archived)}.`;
    } catch (error) {
      if ((error as { code?: string }).code === 'ENOENT')
        return 'This working folder has no imported settings.';
      throw error;
    }
  });
}
