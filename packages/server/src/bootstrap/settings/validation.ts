import { InputError } from '@ovh/core/contracts';
import type { AdapterSettingsBlock, RegisteredLiveAdapter } from '@ovh/core/contracts';
import { validField } from '../adapter-profile';
import type { LiveRegistry } from '../live-registry';
import type { Profile } from '../live-settings-profile';
import type { liveModels } from '../live-models';
import type { BackgroundAccess } from '../background-roles';

export type MissingKey = (
  profile: Profile,
  descriptor: RegisteredLiveAdapter['descriptor'],
) => Promise<string | undefined>;

export type ModelList = ReturnType<typeof liveModels> & {
  backgroundAccess?: BackgroundAccess;
  missingKey?: MissingKey;
};
export type DefinitionMap = ReadonlyMap<string, RegisteredLiveAdapter>;

export async function validateChanges(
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

export function validateSelections(
  registry: LiveRegistry,
  target: Profile,
  changes: [string, AdapterSettingsBlock][],
) {
  for (const id of new Set([target.live.adapter!, ...changes.map(([id]) => id)])) {
    const issue = selectionIssue(registry, target, id);
    if (issue) throw new InputError(`Unavailable Live adapter: ${id}. ${issue}`);
  }
}

/** Switching to a provider needs its key; other changes can be saved without it. */
export async function validateSwitch(
  adapter: string | undefined,
  definitions: DefinitionMap,
  listModels: ModelList,
  profile: Profile,
) {
  if (!adapter || adapter === profile.live.adapter) return;
  const { descriptor } = lookup(definitions, adapter);
  const issue = await listModels.missingKey?.(profile, descriptor);
  if (issue) throw new InputError(`Unavailable Live adapter: ${adapter}. ${issue}`);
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

export function lookup(definitions: DefinitionMap, id: string): RegisteredLiveAdapter {
  const definition = definitions.get(id);
  if (!definition) throw new InputError(`Unknown Live adapter: ${id}`);
  return definition;
}

export function validateBlock(
  block: AdapterSettingsBlock,
  { descriptor }: RegisteredLiveAdapter,
): void {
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

export function selectionIssue(
  registry: LiveRegistry,
  profile: Profile,
  id: string,
): string | undefined {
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
