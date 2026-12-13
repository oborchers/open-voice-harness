import type { EffectiveConfig, PublicConfig } from '@ovh/core/contracts';
import { InputError } from '@ovh/core/contracts';
import type { LiveRegistry } from './live-registry';
import { profileValues } from './adapter-profile';

export function publicConfig(config: EffectiveConfig, registry: LiveRegistry): PublicConfig {
  const { profile, server } = config.values;
  const adapter = profile.live.adapter;
  if (!adapter) throw new InputError('Live setup required');
  const paths = new Set([
    'server.port',
    'server.api_scope',
    'server.api_port',
    'profile.live.adapter',
  ]);
  const adapters = Object.fromEntries(
    registry.definitions.map(({ descriptor }) => {
      const values = profileValues(profile.live.adapters?.[descriptor.id]);
      const fields = descriptor.settings
        .filter(
          (field) =>
            field.writable === 'browser' &&
            field.applies !== 'next-response' &&
            Object.hasOwn(values, field.key),
        )
        .map(({ key }) => {
          paths.add(`profile.live.adapters.${descriptor.id}.${key}`);
          return [key, values[key]!];
        });
      return [descriptor.id, Object.fromEntries(fields)];
    }),
  );
  for (const name of Object.keys(profile.earcon_assets ?? {}))
    paths.add(`profile.earcon_assets.${name}`);
  return {
    values: {
      server: {
        port: server.port,
        ...(server.api_scope === undefined ? {} : { api_scope: server.api_scope }),
        ...(server.api_port === undefined ? {} : { api_port: server.api_port }),
      },
      profile: {
        live: { adapter, adapters },
        ...(profile.earcon_assets ? { earcon_assets: profile.earcon_assets } : {}),
      },
    },
    origins: Object.fromEntries(Object.entries(config.origins).filter(([key]) => paths.has(key))),
    projectTrusted: config.projectTrusted,
    selectedAdapter: config.selectedAdapter ?? { name: adapter, origin: 'defaults' },
  };
}
