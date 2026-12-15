import { parseLiveSettingsInput, resolveLanguage } from '@ovh/core';
import { InputError } from '@ovh/core/contracts';
import type { EffectiveConfig, LiveSettingsInput } from '@ovh/core/contracts';
import { digest, readLayer, writeLayer } from '../platform/runtime';

type Scope = NonNullable<LiveSettingsInput['scope']>;

function readLanguage(path: string): string | null {
  try {
    const stored = readLayer(path);
    if (stored === undefined) return null;
    return parseLiveSettingsInput(stored).language ?? null;
  } catch {
    console.warn('Ignoring unreadable saved language preference.');
    return null;
  }
}

export function languageSettings(home: string, cwd: string, base: EffectiveConfig) {
  const root = `${home}/state/preferences`;
  const paths = {
    global: `${root}/language.toml`,
    project: base.projectTrusted ? `${root}/projects/${digest.hash(cwd)}.toml` : undefined,
  };
  const values = {
    global: readLanguage(paths.global),
    ...(paths.project ? { project: readLanguage(paths.project) } : {}),
  };
  const preferences = (folderProfile?: string | null) => ({
    ...values,
    ...(folderProfile != null ? { folderProfile } : {}),
  });
  return {
    preferences,
    resolve: (folderProfile?: string | null) => resolveLanguage(base, preferences(folderProfile)),
    set(scope: Scope, value: LiveSettingsInput) {
      if (
        value.language === undefined ||
        value.adapter !== undefined ||
        value.adapters !== undefined ||
        value.modelRoles !== undefined
      )
        throw new InputError('Global and project Live settings accept only a language preference');
      const path = paths[scope];
      if (!path) throw new InputError('Project settings require a trusted working folder');
      writeLayer(path, value.language === null ? {} : { language: value.language });
      values[scope] = value.language;
    },
  };
}
