import { parseSkillSettingsInput } from '@ovh/core';
import { InputError } from '@ovh/core/contracts';
import type {
  EffectiveConfig,
  SkillSettingsInput,
  SkillSourceSelection,
} from '@ovh/core/contracts';
import {
  absolute,
  absoluteSkillDirectory,
  digest,
  readLayer,
  writeLayer,
} from '../platform/runtime';

import type { configuration } from './configuration';
import { readWorkspaceSettings, updateWorkspaceSettings } from './workspace-settings';

type Scope = SkillSettingsInput['scope'];
type Loaded = ReturnType<typeof configuration>;
export type SkillWorkspace = Pick<Loaded, 'cwd' | 'home' | 'config'> &
  Partial<Pick<Loaded, 'sharedSkillConfig' | 'workspace'>>;
type Preference = Omit<SkillSettingsInput, 'scope'>;

function originBase({ home, cwd }: SkillWorkspace, origin: string): string {
  const [layer, scope, profile] = origin.split(':');
  if (layer === 'profile') {
    const root = scope === 'project' ? `${cwd}/.ovh` : home;
    return `${root}/profiles/${profile!}`;
  }
  return layer === 'project' ? `${cwd}/.ovh` : home;
}

function configured(
  loaded: SkillWorkspace,
  config: EffectiveConfig,
  imported = false,
): SkillSourceSelection {
  const options = config.values.profile.sources;
  const nativeOrigin = config.origins['profile.sources.skill_sources'] ?? 'defaults';
  const pathOrigin = config.origins['profile.sources.skill_paths'] ?? 'defaults';
  const base = originBase(loaded, pathOrigin);
  const origin = (name: string) =>
    imported && (name.startsWith('profile:') || name.startsWith('unlock:'))
      ? 'imported-profile'
      : name;
  return {
    skill_sources: { value: options?.skill_sources ?? [], origin: origin(nativeOrigin) },
    skill_paths: {
      value: (options?.skill_paths ?? []).map((path) => absolute(path, base)),
      origin: origin(pathOrigin),
    },
  };
}

function readPreference(read: () => unknown, scope: Scope): Preference {
  try {
    const stored = read();
    if (
      stored === undefined ||
      (stored && typeof stored === 'object' && !Object.keys(stored).length)
    )
      return {};
    if (!stored || typeof stored !== 'object') throw new Error('Invalid skill preferences');
    return parseSkillSettingsInput({ ...stored, scope });
  } catch {
    console.warn('Ignoring unreadable saved skill source settings.');
    return {};
  }
}

function pathSelection(path: string): string {
  const absolute = absoluteSkillDirectory(path);
  if (!absolute)
    throw new InputError('Enter an absolute directory path or a path starting with ~/');
  return absolute;
}

function apply(
  base: SkillSourceSelection,
  preference: Preference,
  origin: string,
): SkillSourceSelection {
  return {
    skill_sources:
      preference.skill_sources == null
        ? base.skill_sources
        : { value: preference.skill_sources, origin },
    skill_paths:
      preference.skill_paths == null ? base.skill_paths : { value: preference.skill_paths, origin },
  };
}

function inheritedValue<T>(shared: { value: T; origin: string }, base: typeof shared) {
  return base.origin === 'project' ||
    base.origin === 'imported-profile' ||
    base.origin.startsWith('profile:project:')
    ? base
    : shared;
}

export function skillPreferences(loaded: SkillWorkspace) {
  const { config, cwd, home, workspace } = loaded;
  const root = `${home}/state/preferences`;
  const paths = {
    global: `${root}/skills.toml`,
    project: config.projectTrusted ? `${root}/projects/${digest.hash(cwd)}.skills.toml` : undefined,
    folder: workspace?.path,
  };
  const shared = configured(loaded, loaded.sharedSkillConfig ?? config);
  const local = configured(loaded, config, Boolean(workspace));
  const read = () => ({
    global: readPreference(() => readLayer(paths.global), 'global'),
    project: readPreference(() => paths.project && readLayer(paths.project), 'project'),
    folder: readPreference(
      () => paths.folder && readWorkspaceSettings(paths.folder)?.browser.skills,
      'folder',
    ),
  });
  return {
    read,
    resolve(values: ReturnType<typeof read>) {
      const global = apply(shared, values.global, 'global-settings');
      const inherited = {
        skill_sources: inheritedValue(global.skill_sources, local.skill_sources),
        skill_paths: inheritedValue(global.skill_paths, local.skill_paths),
      };
      const folder = paths.folder ? apply(inherited, values.folder, 'folder-settings') : null;
      const project = paths.project
        ? apply(folder ?? inherited, values.project, 'project-settings')
        : null;
      return { global, folder, project, selection: project ?? folder ?? inherited };
    },
    change(input: SkillSettingsInput, values: ReturnType<typeof read>) {
      const { scope } = input;
      const path = paths[scope];
      if (!path)
        throw new InputError(
          scope === 'project'
            ? 'Project skill settings require a trusted working folder'
            : 'Folder skill settings require imported working folder settings',
        );
      const native =
        input.skill_sources !== undefined ? input.skill_sources : values[scope].skill_sources;
      const directories =
        input.skill_paths !== undefined
          ? input.skill_paths?.map(pathSelection)
          : values[scope].skill_paths;
      const preference: Preference = {
        ...(native != null && { skill_sources: native }),
        ...(directories != null && { skill_paths: [...new Set(directories)] }),
      };
      return {
        values: { ...values, [scope]: preference },
        save() {
          if (scope !== 'folder') writeLayer(path, preference);
          else
            updateWorkspaceSettings(path, (settings) => {
              settings.browser.skills = preference;
            });
        },
      };
    },
  };
}
