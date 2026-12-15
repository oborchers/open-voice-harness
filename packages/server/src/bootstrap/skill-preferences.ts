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

type Scope = SkillSettingsInput['scope'];
type Workspace = {
  cwd: string;
  home: string;
  config: EffectiveConfig;
  sharedSkillConfig?: EffectiveConfig;
};
type Preference = Omit<SkillSettingsInput, 'scope'>;

function originBase({ home, cwd }: Workspace, origin: string): string {
  const [layer, scope, profile] = origin.split(':');
  if (layer === 'profile') {
    const root = scope === 'project' ? `${cwd}/.ovh` : home;
    return `${root}/profiles/${profile!}`;
  }
  return layer === 'project' ? `${cwd}/.ovh` : home;
}

function configured(loaded: Workspace, config: EffectiveConfig): SkillSourceSelection {
  const options = config.values.profile.sources;
  const nativeOrigin = config.origins['profile.sources.skill_sources'] ?? 'defaults';
  const pathOrigin = config.origins['profile.sources.skill_paths'] ?? 'defaults';
  const base = originBase(loaded, pathOrigin);
  return {
    skill_sources: { value: options?.skill_sources ?? [], origin: nativeOrigin },
    skill_paths: {
      value: (options?.skill_paths ?? []).map((path) => absolute(path, base)),
      origin: pathOrigin,
    },
  };
}

function readPreference(path: string | undefined, scope: Scope): Preference {
  if (!path) return {};
  try {
    const stored = readLayer(path);
    if (!stored || !Object.keys(stored).length) return {};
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

function projectValue<T>(shared: { value: T; origin: string }, base: typeof shared) {
  return base.origin === 'project' || base.origin.startsWith('profile:project:') ? base : shared;
}

export function skillPreferences(loaded: Workspace) {
  const { config, cwd, home } = loaded;
  const root = `${home}/state/preferences`;
  const paths = {
    global: `${root}/skills.toml`,
    project: config.projectTrusted ? `${root}/projects/${digest.hash(cwd)}.skills.toml` : undefined,
  };
  const shared = configured(loaded, loaded.sharedSkillConfig ?? config);
  const local = configured(loaded, config);
  const read = () => ({
    global: readPreference(paths.global, 'global'),
    project: readPreference(paths.project, 'project'),
  });
  return {
    read,
    resolve(values: ReturnType<typeof read>) {
      const global = apply(shared, values.global, 'global-settings');
      const inherited = {
        skill_sources: projectValue(global.skill_sources, local.skill_sources),
        skill_paths: projectValue(global.skill_paths, local.skill_paths),
      };
      const project = paths.project ? apply(inherited, values.project, 'project-settings') : null;
      return { global, project, selection: project ?? global };
    },
    change(input: SkillSettingsInput, values: ReturnType<typeof read>) {
      const { scope } = input;
      const path = paths[scope];
      if (!path) throw new InputError('Project skill settings require a trusted working folder');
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
        save: () => writeLayer(path, preference),
      };
    },
  };
}
