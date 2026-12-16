import { workspaceSecrets } from './secrets';
import { summariesEnabled } from './summary-connection';
import { summaryAccess, type SummaryAccess } from './summary-access';
import { earconSettings, applyEarcons } from './earcon-settings';
import { InputError } from '@ovh/core/contracts';
import type {
  AdapterSettingValue,
  CallLimitsInput,
  AdapterProfile,
  LiveSelectionStatus,
  AdapterSettingsBlock,
  EarconSettingsInput,
  EffectiveConfig,
  LiveSettings,
  LiveSettingsInput,
  RegisteredLiveAdapter,
  RuntimeConfig,
} from '@ovh/core/contracts';
import { parseCallLimitsInput, parseLiveSettingsInput } from '@ovh/core';
import { latestModelGeneration, liveLanguages } from '@ovh/live';
import { digest, readLayer, writeLayer } from '../platform/runtime';
import { adapterValues, profileValues, validField, visibleField } from './adapter-profile';
import type { configuration } from './configuration';
import type { RuntimePorts } from './conversation-runtime';
import { liveModels, type CatalogResult, type CatalogRead } from './live-models';
import type { LiveRegistry } from './live-registry';
import { languageSettings } from './language-settings';
import { applyCallLimits, callLimits } from './call-limits';
import { updateWorkspaceSettings, type BrowserGroups } from './workspace-settings';
import { applyModelRoles, loadModelRoles, updateModelRoles } from './model-role-connections';
import { modelRoles } from './model-roles';

type Profile = RuntimeConfig['profile'];
type AfterSave = (before: Profile, after: Profile) => Promise<LiveSelectionStatus | undefined>;
type ModelList = ReturnType<typeof liveModels> & {
  summaryAccess?: (base: Profile, profile: Profile) => Promise<SummaryAccess>;
};
type DefinitionMap = ReadonlyMap<string, RegisteredLiveAdapter>;

export function settingsPath(home: string, cwd: string, profile: string): string {
  return `${home}/state/settings/${digest.hash(JSON.stringify([cwd, profile]))}.toml`;
}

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

async function validateModelAccess(
  value: LiveSettingsInput,
  listModels: ModelList,
  base: Profile,
  next: LiveSettingsInput,
) {
  const profile = mergedProfile(base, next);
  applyModelRoles(profile, next.modelRoles);
  const requiresAccess =
    value.modelRoles?.summaries === true ||
    value.modelRoles?.titles === 'summary' ||
    (value.modelRoles?.summary?.credentialSource &&
      (summariesEnabled(profile) || profile.conversation_title_model === 'summary'));
  if (requiresAccess && listModels.summaryAccess) {
    const access = await listModels.summaryAccess(base, profile);
    if (!access.available)
      throw new InputError(
        access.problem ??
          'The summary API key is unavailable. Set up an existing compatible connection first.',
      );
  }
}

type SettingsLocation = Pick<ReturnType<typeof configuration>, 'home' | 'cwd'> & {
  workspace?: ReturnType<typeof configuration>['workspace'];
};

function browserSettingsStorage({ home, cwd, workspace }: SettingsLocation, profile: string) {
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

async function validateChanges(
  changes: [string, AdapterSettingsBlock][],
  definitions: DefinitionMap,
  listModels: ModelList,
  profile: Profile,
  includeCatalog: boolean,
) {
  await Promise.all(
    changes.map(([id, block]) =>
      validateChange(block, lookup(definitions, id), listModels, profile, includeCatalog),
    ),
  );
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

function nextLiveSettings(
  overrides: LiveSettingsInput,
  value: LiveSettingsInput,
  changes: [string, AdapterSettingsBlock][],
  profile: Profile,
): LiveSettingsInput {
  const versioned = new Map(Object.entries(overrides.adapters ?? {}));
  for (const [id, block] of changes) {
    if (Object.keys(block.values).length) versioned.set(id, block);
    else versioned.delete(id);
  }
  const adapter = value.adapter ?? overrides.adapter;
  const language = value.language === undefined ? overrides.language : value.language;
  const modelRoles = value.modelRoles
    ? updateModelRoles(profile, overrides.modelRoles, value.modelRoles)
    : overrides.modelRoles;
  return {
    ...(adapter && adapter !== profile.live.adapter ? { adapter } : {}),
    ...(language != null ? { language } : {}),
    ...(modelRoles ? { modelRoles } : {}),
    adapters: Object.fromEntries(versioned),
  };
}

function validateSelections(
  registry: LiveRegistry,
  target: Profile,
  changes: [string, AdapterSettingsBlock][],
) {
  for (const id of new Set([target.live.adapter!, ...changes.map(([id]) => id)])) {
    const issue = selectionIssue(registry, target, id);
    if (issue) throw new InputError(`Unavailable Live adapter: ${id}. ${issue}`);
  }
}

async function validateChange(
  block: AdapterSettingsBlock,
  definition: RegisteredLiveAdapter,
  listModels: ModelList,
  profile: Profile,
  includeCatalog: boolean,
): Promise<void> {
  validateBlock(block, definition);
  const { model } = block.values;
  const field = definition.descriptor.settings.find(({ key }) => key === 'model');
  if (typeof model === 'string' && field?.kind === 'choice' && !field.customChoice)
    validateModel(
      model,
      definition,
      await listModels
        .forAdapter(definition, includeCatalog)
        .then((catalogs) =>
          catalogs['model']?.status === 'ready' ? catalogs['model'].models : [],
        ),
      profile,
    );
}

type SettingsContext = {
  saved: LiveSettingsInput;
  language: ReturnType<typeof languageSettings>;
  registry: LiveRegistry;
  listModels: ModelList;
  issues: ReadonlyMap<string, string>;
  includeCatalog: CatalogRead;
};

async function publicSettings(
  base: EffectiveConfig,
  config: EffectiveConfig,
  context: SettingsContext,
): Promise<LiveSettings> {
  const { saved, language, registry, listModels, includeCatalog } = context;
  const snapshot = { ...config, values: { ...config.values } };
  const selected = snapshot.values.profile.live.adapter;
  if (!selected) throw new InputError('Live setup required');
  const origin = snapshot.origins['profile.language'] ?? 'defaults';
  const inherited = language.resolve();
  const [adapters, dispatcherCatalog, summaryCatalog] = await Promise.all([
    publicAdapters(base, snapshot, context),
    listModels.forRole('dispatcher', includeCatalog, snapshot.values.profile),
    listModels.forRole('summary', includeCatalog, snapshot.values.profile),
  ]);
  return {
    selected,
    selectedOrigin: snapshot.origins['profile.live.adapter'] ?? 'defaults',
    language: {
      ...(origin === 'defaults' ? {} : { value: snapshot.values.profile.language }),
      ...(inherited.origin === 'defaults' ? {} : { default: inherited.value }),
      origin,
      preferences: language.preferences(saved.language),
      overridden: saved.language != null,
      options: liveLanguages(selected),
    },
    adapters,
    modelRoles: modelRoles(
      base,
      snapshot,
      saved.modelRoles,
      registry.resolveLive(snapshot.values.profile),
      {
        dispatcher: dispatcherCatalog,
        summary: summaryCatalog,
        access: (await listModels.summaryAccess?.(
          base.values.profile,
          snapshot.values.profile,
        )) ?? { available: true },
      },
    ),
    applies: 'next-call',
  };
}

function publicAdapters(
  base: EffectiveConfig,
  snapshot: EffectiveConfig,
  context: SettingsContext,
) {
  const { saved, registry, listModels, issues, includeCatalog } = context;
  return Promise.all(
    registry.definitions.map(async (definition) => {
      const id = definition.descriptor.id;
      const available = selectionIssue(registry, snapshot.values.profile, id);
      return publicAdapter(definition, {
        base,
        config: snapshot,
        block: saved.adapters?.[id],
        selectable: available === undefined,
        supported: (key, value) =>
          !selectionIssue(registry, profileWithChoice(snapshot.values.profile, id, key, value), id),
        catalogs: await listModels.forAdapter(definition, available ? false : includeCatalog),
        issues: [available, issues.get(id)].filter((issue): issue is string => issue !== undefined),
      });
    }),
  );
}

function publicAdapter(
  { descriptor }: RegisteredLiveAdapter,
  options: {
    base: EffectiveConfig;
    config: EffectiveConfig;
    block: AdapterSettingsBlock | undefined;
    catalogs: Record<string, CatalogResult>;
    selectable: boolean;
    supported(this: void, key: string, value: string): boolean;
    issues: string[];
  },
): LiveSettings['adapters'][number] {
  const { id, label, status, configVersion } = descriptor;
  const { base, config, catalogs, block, issues, selectable, supported } = options;
  const rawDefaults = adapterValues(
    descriptor,
    publicProfileValues(base.values.profile.live.adapters?.[id], descriptor.settings),
  );
  const rawValues = adapterValues(
    descriptor,
    publicProfileValues(config.values.profile.live.adapters?.[id], descriptor.settings),
  );
  const published = browserFields(descriptor.settings, rawValues);
  const publicValues = (source: Record<string, AdapterSettingValue>) =>
    Object.fromEntries(
      published.flatMap(({ key }) => (Object.hasOwn(source, key) ? [[key, source[key]!]] : [])),
    );
  const origins = (configuration: EffectiveConfig) =>
    Object.fromEntries(
      published.map(({ key }) => [key, adapterSettingOrigin(configuration, id, key)]),
    );
  return {
    descriptor: {
      id,
      label,
      status,
      configVersion,
      settings: published.map((field) => publicChoice(field, catalogs, supported)),
    },
    values: publicValues(rawValues),
    defaults: publicValues(rawDefaults),
    overrides: block?.values ?? {},
    origins: origins(config),
    defaultOrigins: origins(base),
    issues,
    selectable,
    catalog: catalogs['model']?.status ?? 'unchecked',
  };
}

type Field = RegisteredLiveAdapter['descriptor']['settings'][number];

function publicChoice(
  field: Field,
  catalogs: Record<string, CatalogResult>,
  supported: (key: string, value: string) => boolean,
): Field {
  const { key, options, ...setting } = field;
  if (key !== 'model' && key !== 'transport' && !catalogs[key]) return field;
  const catalog = catalogs[key];
  const models = catalog?.status === 'ready' ? catalog.models : undefined;
  const suggestions =
    key !== 'transport' && models !== undefined
      ? models.map((value) => ({
          value,
          label: options?.find((option) => option.value === value)?.label ?? value,
        }))
      : options;
  const usable = suggestions?.filter(({ value }) => supported(key, value)) ?? [];
  const recommended = latestModelGeneration(usable.map(({ value }) => value));
  const choices =
    key === 'transport' ? usable : usable.filter(({ value }) => recommended.includes(value));
  const [first, ...rest] = choices;
  return { ...setting, key, ...(first ? { options: [first, ...rest] } : {}) };
}

function profileWithChoice(profile: Profile, id: string, key: string, value: string): Profile {
  const { adapters } = profile.live;
  return {
    ...profile,
    live: { adapter: id, adapters: { ...adapters, [id]: { ...adapters?.[id], [key]: value } } },
  };
}

function publicProfileValues(
  block: AdapterProfile | undefined,
  fields: RegisteredLiveAdapter['descriptor']['settings'],
) {
  const values = profileValues(block);
  if (!fields.some(({ key }) => key === 'responsesEffort')) return values;
  const responses = block?.options?.['responses'];
  const reasoning =
    responses && typeof responses === 'object' && !Array.isArray(responses)
      ? responses['reasoning']
      : undefined;
  if (reasoning && typeof reasoning === 'object' && !Array.isArray(reasoning)) {
    const effort = reasoning['effort'];
    const field = fields.find(({ key }) => key === 'responsesEffort')!;
    if (typeof effort === 'string' && validField(field, effort))
      values['responsesEffort'] ??= effort;
  }
  return values;
}

function browserFields(
  fields: RegisteredLiveAdapter['descriptor']['settings'],
  values: Record<string, AdapterSettingValue>,
) {
  const editable = fields.filter((field) => field.writable === 'browser');
  const keys = new Set(editable.map(({ key }) => key));
  return editable.flatMap((field) => {
    const { visibleWhen, ...publicField } = field;
    if (!visibleWhen || keys.has(visibleWhen.key)) return [field];
    return visibleField(field, values) ? [publicField] : [];
  });
}

function lookup(definitions: DefinitionMap, id: string): RegisteredLiveAdapter {
  const definition = definitions.get(id);
  if (!definition) throw new InputError(`Unknown Live adapter: ${id}`);
  return definition;
}

function validateBlock(block: AdapterSettingsBlock, { descriptor }: RegisteredLiveAdapter): void {
  if (block.configVersion !== descriptor.configVersion)
    throw new InputError(`Unsupported settings version for ${descriptor.id}`);
  const writable = new Map(
    descriptor.settings
      .filter((field) => field.writable === 'browser')
      .map((field) => [field.key, field]),
  );
  for (const [key, value] of Object.entries(block.values)) {
    const field = writable.get(key);
    if (key === 'secrets' || !field || !validField(field, value))
      throw new InputError(`Invalid browser setting for ${descriptor.id}: ${key}`);
    if (
      field.kind === 'choice' &&
      !field.customChoice &&
      field.key === 'voice' &&
      !field.options?.some((option) => option.value === value)
    )
      throw new InputError(`Unsupported browser voice for ${descriptor.id}`);
  }
}

function validateModel(
  model: string,
  { descriptor }: RegisteredLiveAdapter,
  models: string[],
  profile: Profile,
): void {
  const field = descriptor.settings.find(({ key }) => key === 'model');
  const listed = field?.options;
  if (model === profile.live.adapters?.[descriptor.id]?.model) return;
  if (models.length ? models.includes(model) : listed?.some((option) => option.value === model))
    return;
  throw new InputError(`Unsupported browser model for ${descriptor.id}`);
}

function selectionIssue(registry: LiveRegistry, profile: Profile, id: string): string | undefined {
  try {
    const selected = registry.resolveLive({ ...profile, live: { ...profile.live, adapter: id } });
    const refs = profile.live.adapters?.[id]?.secrets ?? {};
    if (
      selected.descriptor.secrets.some(
        ({ slot, required, defaultEnv }) => required && !defaultEnv && !Object.hasOwn(refs, slot),
      )
    )
      return `Set the required credential references in [profile.live.adapters.${id}.secrets].`;
  } catch (error) {
    if (error instanceof InputError) return error.message;
    return `Review [profile.live.adapters.${id}] in the profile.`;
  }
}

function loadLive(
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
    ...(parsed.modelRoles ? { modelRoles: loadModelRoles(base, parsed.modelRoles) } : {}),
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

function savedGroup<T>(name: string, value: unknown, parse: (value: unknown) => T, fallback: T): T {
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

function originPath(id: string, key: string): string {
  return `profile.live.adapters.${id}.${key}`;
}

function adapterSettingOrigin(config: EffectiveConfig, id: string, key: string) {
  const nestedOrigin =
    key === 'responsesEffort'
      ? config.origins[originPath(id, 'options.responses.reasoning.effort')]
      : undefined;
  return config.origins[originPath(id, key)] ?? nestedOrigin ?? 'defaults';
}

function mergedProfile(base: Profile, overrides: LiveSettingsInput): Profile {
  const profile = structuredClone(base);
  if (overrides.adapter) profile.live.adapter = overrides.adapter;
  const adapters = new Map(Object.entries(profile.live.adapters ?? {}));
  for (const [id, block] of Object.entries(overrides.adapters ?? {}))
    adapters.set(id, { ...adapters.get(id), ...block.values });
  profile.live.adapters = Object.fromEntries(adapters);
  return profile;
}

function applySettings(
  base: EffectiveConfig,
  config: EffectiveConfig,
  settings: {
    overrides: LiveSettingsInput;
    soundOverrides: EarconSettingsInput;
    limits: CallLimitsInput;
  },
  language: ReturnType<ReturnType<typeof languageSettings>['resolve']>,
): void {
  const { overrides, soundOverrides, limits } = settings;
  const profile = mergedProfile(base.values.profile, overrides);
  const origins = {
    ...base.origins,
    ...Object.fromEntries(
      Object.entries(config.origins).filter(([field]) => field.startsWith('server.')),
    ),
  };
  if (overrides.adapter) origins['profile.live.adapter'] = 'browser-settings';
  if (language.value === undefined) delete profile.language;
  else profile.language = language.value;
  origins['profile.language'] = language.origin;
  for (const [id, block] of Object.entries(overrides.adapters ?? {}))
    for (const key of Object.keys(block.values)) origins[originPath(id, key)] = 'browser-settings';
  applyModelRoles(profile, overrides.modelRoles, origins);
  applyEarcons(profile, origins, soundOverrides);
  applyCallLimits(profile, origins, limits);
  config.values.profile = profile;
  config.origins = origins;
  if (profile.live.adapter)
    config.selectedAdapter = {
      name: profile.live.adapter,
      origin: origins['profile.live.adapter'] ?? 'defaults',
    };
}
