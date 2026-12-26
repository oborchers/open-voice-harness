import { InputError } from '@ovh/core/contracts';
import type {
  AdapterProfile,
  AdapterSettingsBlock,
  AdapterSettingValue,
  EffectiveConfig,
  LiveSettings,
  LiveSettingsInput,
  RegisteredLiveAdapter,
} from '@ovh/core/contracts';
import { latestModelGeneration, liveLanguages } from '@ovh/live';
import { adapterValues, profileValues, validField, visibleField } from '../adapter-profile';
import type { languageSettings } from '../language-settings';
import type { CatalogRead, CatalogResult } from '../live-models';
import type { LiveRegistry } from '../live-registry';
import { adapterSettingOrigin, type Profile } from '../live-settings-profile';
import { modelRoles } from '../model-roles';
import { selectionIssue } from './validation';
import type { ModelList } from './validation';

type SettingsContext = {
  saved: LiveSettingsInput;
  language: ReturnType<typeof languageSettings>;
  registry: LiveRegistry;
  listModels: ModelList;
  issues: ReadonlyMap<string, string>;
  includeCatalog: CatalogRead;
};

export async function publicSettings(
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
  const live = registry.resolveLive(snapshot.values.profile);
  const definition = registry.definitions.find(
    (entry) => entry.descriptor.id === live.descriptor.id,
  )!;
  const [adapters, dispatcherCatalog, summaryCatalog, textCatalog] = await Promise.all([
    publicAdapters(base, snapshot, context),
    listModels.forRole('dispatcher', includeCatalog, snapshot.values.profile),
    listModels.forRole('summary', includeCatalog, snapshot.values.profile),
    listModels.forText(definition, includeCatalog, snapshot.values.profile),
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
    modelRoles: modelRoles(base, snapshot, saved.modelRoles, live, {
      dispatcher: dispatcherCatalog,
      summary: summaryCatalog,
      text: textCatalog,
      access: (await listModels.summaryAccess?.(base.values.profile, snapshot.values.profile)) ?? {
        available: true,
      },
    }),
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
  definition: RegisteredLiveAdapter,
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
  const { descriptor } = definition;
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
    issues: [...issues, ...catalogIssues(definition, rawValues['model'], catalogs['model'])],
    selectable,
    catalog: catalogs['model']?.status ?? 'unchecked',
  };
}

function catalogIssues(
  definition: RegisteredLiveAdapter,
  model: AdapterSettingValue | undefined,
  catalog?: CatalogResult,
): string[] {
  if (typeof model !== 'string' || catalog?.status !== 'ready' || catalog.models.includes(model))
    return [];
  const message = definition.modelMetadata?.(model).unlistedMessage;
  return message ? [message] : [];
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
