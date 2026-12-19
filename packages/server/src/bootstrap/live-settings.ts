import { workspaceSecrets } from './secrets';
import { summaryAccess } from './summary-access';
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
import type { LiveRegistry } from './live-registry';
import { languageSettings } from './language-settings';
import { callLimits } from './call-limits';
import {
  type Profile,
  applySettings,
  mergedProfile,
  nextLiveSettings,
  validateModelAccess,
} from './live-settings-profile';
import {
  browserSettingsStorage,
  loadLive,
  savedGroup,
  type SettingsLocation,
} from './settings/storage';
import { validateChanges, validateSelections } from './settings/validation';
import { publicSettings } from './settings/public';
import type { ModelList } from './settings/validation';

export { settingsPath, readBrowserGroups } from './settings/storage';

type AfterSave = (before: Profile, after: Profile) => Promise<LiveSelectionStatus | undefined>;

export function configuredLiveSettings(
  loaded: ReturnType<typeof configuration>,
  registry: LiveRegistry,
  ports: RuntimePorts = {},
  earconPaths: Record<string, string> = {},
) {
  const secrets = workspaceSecrets(loaded, ports.secrets);
  const listModels = Object.assign(
    liveModels(loaded.config.values.profile, {
      ...secrets,
      ...(ports.liveModelGet ? { catalogGet: ports.liveModelGet } : {}),
    }),
    { summaryAccess: summaryAccess(secrets) },
  );
  return liveSettings(loaded.config, loaded, earconPaths, registry, listModels);
}

export function liveSettings(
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
      const next = nextLiveSettings(overrides, value, changes, base.values.profile);
      await validateModelAccess(value, listModels, base.values.profile, next);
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
  return {
    get: () => sounds.get(config, overrides()),
    set(value: EarconSettingsInput) {
      sounds.validate(value);
      save(value);
      return sounds.get(config, overrides());
    },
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
