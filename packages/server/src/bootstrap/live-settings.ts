import { missingLiveKey, workspaceSecrets } from './secrets';
import { backgroundAccess } from './background-roles';
import { earconSettings } from './earcon-settings';
import type {
  CallLimitsInput,
  EarconSettingsInput,
  EffectiveConfig,
  LiveSelectionStatus,
  LiveSettings,
  LiveSettingsInput,
} from '@ovh/core/contracts';
import { parseCallLimitsInput } from '@ovh/core';
import type { configuration } from './configuration';
import type { RuntimePorts } from './conversation-runtime';
import { liveModels } from './live-models';
import { createVoiceCache, liveVoices } from './live-voices';
import type { LiveRegistry } from './live-registry';
import { languageSettings } from './language-settings';
import { callLimits } from './call-limits';
import {
  type Profile,
  applySettings,
  mergedProfile,
  nextLiveSettings,
} from './live-settings-profile';
import {
  browserSettingsStorage,
  loadLive,
  savedGroup,
  type SettingsLocation,
} from './settings/storage';
import { validateChanges, validateSelections, validateSwitch } from './settings/validation';
import { publicSettings } from './settings/public';
import type { MissingKey, ModelList } from './settings/validation';

export { settingsPath, readBrowserGroups } from './settings/storage';

type AfterSave = (before: Profile, after: Profile) => Promise<LiveSelectionStatus | undefined>;

export function configuredLiveSettings(
  loaded: ReturnType<typeof configuration>,
  registry: LiveRegistry,
  ports: RuntimePorts = {},
  earconPaths: Record<string, string> = {},
) {
  const secrets = workspaceSecrets(loaded, ports.secrets);
  const options = {
    ...secrets,
    ...(ports.liveModelGet ? { catalogGet: ports.liveModelGet } : {}),
  };
  const listModels = Object.assign(liveModels(loaded.config.values.profile, options), {
    backgroundAccess: backgroundAccess(secrets),
    // An injected voice provider, as in tests, needs no key, just like setup.
    ...(ports.live
      ? {}
      : {
          missingKey: ((profile, descriptor) =>
            missingLiveKey(profile, descriptor, secrets)) satisfies MissingKey,
        }),
  });
  const settings = liveSettings(loaded.config, loaded, earconPaths, registry, listModels);
  const cache = ports.voiceCache ?? createVoiceCache(ports.liveModelGet);
  const listVoices = liveVoices(cache, loaded.config.values.profile, registry, secrets);
  return {
    ...settings,
    voices: (adapter: string, language?: string) =>
      listVoices(
        adapter,
        language ??
          (loaded.config.origins['profile.language'] === 'defaults'
            ? undefined
            : loaded.config.values.profile.language),
      ),
  };
}

function liveSettings(
  config: EffectiveConfig,
  location: SettingsLocation,
  earconPaths: Record<string, string>,
  registry: LiveRegistry,
  listModels: ModelList,
) {
  const base = structuredClone(config);
  const { stored, save } = browserSettingsStorage(location, base.values.default_profile);
  const language = languageSettings(location.home, location.cwd, base);
  const defs = new Map(
    registry.definitions.map((definition) => [definition.descriptor.id, definition]),
  );
  const sounds = earconSettings(base, earconPaths);
  const issues = new Map<string, string>();
  let overrides = base.values.profile.live.adapter
    ? loadLive(stored.live, base.values.profile, defs, registry, issues)
    : {};
  let soundOverrides = savedGroup('sound', stored.earcons, sounds.validate, {});
  let limits = savedGroup('call limits', stored.callLimits, parseCallLimitsInput, {});
  const groups = () => ({ overrides, soundOverrides, limits });
  const apply = () => applySettings(base, config, groups(), language.resolve(overrides.language));
  const get = (includeCatalog = true, refresh = false) =>
    publicSettings(base, config, {
      saved: overrides,
      language,
      registry,
      listModels,
      issues,
      includeCatalog: includeCatalog && refresh ? 'refresh' : includeCatalog,
    });
  apply();
  return {
    get,
    languagePreferences: () => language.preferences(overrides.language),
    earcons: soundPreferences(
      sounds,
      config,
      () => soundOverrides,
      (value) => {
        save({ earcons: value });
        soundOverrides = structuredClone(value);
        apply();
      },
    ),
    callLimits: limitPreferences(base, config, (value) => {
      save({ callLimits: value });
      limits = value;
      apply();
    }),
    async set(
      value: LiveSettingsInput,
      afterSave?: AfterSave,
      includeCatalog = true,
    ): Promise<LiveSettings> {
      if (value.scope !== undefined) {
        language.set(value.scope, value);
        apply();
        return get(includeCatalog);
      }
      const changes = Object.entries(value.adapters ?? {});
      await validateChanges(changes, defs, listModels, config.values.profile, includeCatalog);
      await validateSwitch(value.adapter, defs, listModels, config.values.profile);
      const next = nextLiveSettings(overrides, value, changes, base.values.profile);
      validateSelections(registry, mergedProfile(base.values.profile, next), changes);
      const before = config.values.profile;
      save({ live: next });
      overrides = next;
      for (const [id] of changes) issues.delete(id);
      apply();
      const call = await afterSave?.(before, config.values.profile);
      return { ...(await get(includeCatalog)), ...(call ? { call } : {}) };
    },
  };
}

function soundPreferences(
  sounds: ReturnType<typeof earconSettings>,
  config: EffectiveConfig,
  overrides: () => EarconSettingsInput,
  save: (value: EarconSettingsInput) => void,
) {
  const listeners = new Set<() => void>();
  const get = () => sounds.get(config, overrides());
  const working = {
    enabled() {
      const { values } = get();
      return values.enabled !== false && values.assets?.['working'] !== 'off';
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
  /** A call also loads a switched-off working sound, so it can be turned on while it runs. */
  const callAssets = (): Record<string, string> => {
    const { previews, profilePreviews, stockPreviews } = get();
    const path = previews['working'] || profilePreviews['working'] || stockPreviews['working']!;
    return { ...previews, working: path };
  };
  return {
    get,
    set(value: EarconSettingsInput) {
      sounds.validate(value);
      save(value);
      for (const listener of listeners) listener();
      return get();
    },
    /** Unlike the other sounds, the working tone follows its setting during a running call. */
    callPorts: { earconAssets: callAssets, workingSound: working },
  };
}

function limitPreferences(
  base: EffectiveConfig,
  config: EffectiveConfig,
  save: (value: CallLimitsInput) => void,
) {
  return {
    get: () => callLimits(base, config),
    set(value: CallLimitsInput) {
      save(parseCallLimitsInput(value));
      return callLimits(base, config);
    },
  };
}
