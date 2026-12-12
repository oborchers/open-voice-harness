import { InputError } from '@ovh/core/contracts';
import type { RegisteredLiveAdapter, RuntimeConfig } from '@ovh/core/contracts';
import { liveAdapterDefinitions } from '@ovh/live';
import type { LiveSpend } from '../ingress/voice-limits';
import { adapterInput, adapterValues, profileValues } from './adapter-profile';

type Profile = RuntimeConfig['profile'];

export const defaultLiveAdapter = 'fake';

export function liveRegistry(extra: readonly RegisteredLiveAdapter[] = []) {
  const definitions = new Map<string, RegisteredLiveAdapter>();
  const costs = new Map<string, LiveSpend>();
  for (const definition of [...liveAdapterDefinitions(), ...extra]) {
    const { id } = definition.descriptor;
    if (!/^(?!(?:constructor|prototype)$)[a-z][a-z0-9-]*$/.test(id))
      throw new Error(`Invalid Live adapter ID: ${id}`);
    if (definitions.has(id)) throw new Error(`Duplicate Live adapter: ${id}`);
    definitions.set(id, definition);
  }
  const definitionFor = (id: string) => {
    const definition = definitions.get(id);
    if (!definition) throw new InputError(`Unknown Live adapter: ${id}`);
    return definition;
  };
  return {
    definitions: [...definitions.values()],
    spend(id: string): LiveSpend {
      const current = costs.get(id) ?? { usd: 0 };
      costs.set(id, current);
      return current;
    },
    validateProfiles(profile: Profile) {
      for (const [id, block] of Object.entries(profile.live.adapters ?? {})) {
        const { descriptor } = definitionFor(id);
        adapterValues(descriptor, profileValues(block));
        const declared = new Set(descriptor.secrets.map(({ slot }) => slot));
        for (const slot of Object.keys(block.secrets ?? {}))
          if (!declared.has(slot)) throw new InputError(`Unknown secret slot: live.${id}.${slot}`);
      }
    },
    resolveLive(profile: Profile) {
      const id = profile.live.adapter ?? defaultLiveAdapter;
      const definition = definitionFor(id);
      const fields = profileValues(profile.live.adapters?.[id]);
      const values = adapterValues(definition.descriptor, fields);
      if (
        profile.detector?.startThreshold !== undefined &&
        !Object.hasOwn(fields, 'startSensitivity')
      )
        delete values.startSensitivity;
      const selection = definition.select(adapterInput(profile, definition.descriptor, values));
      if (selection.resolved.needsDispatcher && !profile.dispatcher)
        throw new InputError('Client delegation requires profile.dispatcher');
      const { billing } = selection.resolved;
      return {
        ...selection,
        descriptor: definition.descriptor,
        resolved: {
          ...selection.resolved,
          ...(billing ? { billing: { ...billing, adapter: id } } : {}),
        },
      };
    },
    close() {
      for (const definition of definitions.values()) definition.close?.();
    },
  };
}

export type LiveRegistry = ReturnType<typeof liveRegistry>;
