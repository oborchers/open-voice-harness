import { InputError } from '@ovh/core/contracts';
import type { AdapterSettingsBlock, LiveSettingsInput } from '@ovh/core/contracts';
import { parseLiveSettingsInput } from '@ovh/core';
import { withoutSavedPreviousRelease } from '@ovh/live';
import { digest, readLayer, writeLayer } from '../../platform/runtime';
import type { configuration } from '../configuration';
import { mergedProfile, type Profile } from '../live-settings-profile';
import type { LiveRegistry } from '../live-registry';
import { updateWorkspaceSettings, type BrowserGroups } from '../workspace-settings';
import { lookup, selectionIssue, validateBlock } from './validation';
import type { DefinitionMap } from './validation';

export function settingsPath(home: string, cwd: string, profile: string): string {
  return `${home}/state/settings/${digest.hash(JSON.stringify([cwd, profile]))}.toml`;
}

export type SettingsLocation = Pick<ReturnType<typeof configuration>, 'home' | 'cwd'> & {
  workspace?: ReturnType<typeof configuration>['workspace'];
  /** Hints that startup and `ovh doctor` show. */
  warnings?: string[];
};

export function browserSettingsStorage(
  { home, cwd, workspace }: SettingsLocation,
  profile: string,
) {
  const path = settingsPath(home, cwd, profile);
  return {
    stored: workspace?.settings.browser ?? readBrowserGroups(path),
    save(this: void, groups: BrowserGroups) {
      if (workspace)
        updateWorkspaceSettings(workspace.path, (settings) => {
          settings.browser = { ...settings.browser, ...groups };
        });
      else writeLayer(path, { ...readBrowserGroups(path), ...groups });
    },
  };
}

export function loadLive(
  value: unknown,
  base: Profile,
  defs: DefinitionMap,
  registry: LiveRegistry,
  issues: Map<string, string>,
): LiveSettingsInput {
  const parsed = savedGroup('Live', value, parseLiveSettingsInput, {});
  const adapters = new Map<string, AdapterSettingsBlock>();
  for (const [id, block] of Object.entries(parsed.adapters ?? {})) {
    try {
      validateBlock(block, lookup(defs, id));
      if (selectionIssue(registry, mergedProfile(base, { adapters: { [id]: block } }), id))
        throw new InputError('Unavailable adapter');
      adapters.set(id, block);
    } catch {
      issues.set(id, 'Saved settings could not be applied.');
      console.warn(`Ignoring saved Live settings for ${id}.`);
    }
  }
  const normalized = {
    adapters: Object.fromEntries(adapters),
    ...(parsed.language != null ? { language: parsed.language } : {}),
    ...(parsed.modelRoles ? { modelRoles: parsed.modelRoles } : {}),
  };
  if (!parsed.adapter) return normalized;
  if (
    !selectionIssue(
      registry,
      mergedProfile(base, { ...normalized, adapter: parsed.adapter }),
      parsed.adapter,
    )
  )
    return { ...normalized, adapter: parsed.adapter };
  console.warn('Ignoring saved Live adapter selection. Using the profile adapter.');
  return normalized;
}

/**
 * TRANSITION CODE for the update from v0.14.0, see previous-release.ts in live.
 *
 * The saved choices for calls as this release reads them. The hints also reach `ovh doctor`.
 */
export function currentLive(value: unknown, warnings: string[] | undefined): unknown {
  return withoutSavedPreviousRelease(value, (message) => {
    console.warn(message);
    warnings?.push(message);
  });
}

export function readBrowserGroups(path: string): BrowserGroups {
  try {
    const value = (readLayer(path) ?? {}) as { [key: string]: unknown };
    if (Object.keys(value).some((key) => !['live', 'earcons', 'callLimits'].includes(key)))
      console.warn('Ignoring unknown saved browser settings fields.');
    return {
      ...(value.live === undefined ? {} : { live: value.live }),
      ...(value.earcons === undefined ? {} : { earcons: value.earcons }),
      ...(value.callLimits === undefined ? {} : { callLimits: value.callLimits }),
    };
  } catch {
    console.warn(
      'Ignoring saved browser settings: file could not be read or parsed. Using profile defaults.',
    );
    return {};
  }
}

export function savedGroup<T>(
  name: string,
  value: unknown,
  parse: (value: unknown) => T,
  fallback: T,
): T {
  if (value === undefined) return fallback;
  try {
    return parse(value);
  } catch {
    console.warn(
      `Ignoring saved ${name} settings: invalid overrides. Using profile defaults for this group.`,
    );
    return fallback;
  }
}
