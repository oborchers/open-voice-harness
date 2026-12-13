import { rememberDiagnosticSecret } from '../platform/diagnostic-secrets';
import { searchNeedsKey, summaryKeySlot } from '@ovh/live';
import type { LiveAdapterDescriptor, RuntimeConfig, SlotResolver } from '@ovh/core/contracts';
import type { SecretSlot } from '../ingress/secret-settings';
import { secretStore, validateSecretName } from '../platform/secrets';
import type { SecretOptions } from '../platform/secrets';

type Profile = RuntimeConfig['profile'];
type Declaration = Pick<LiveAdapterDescriptor['secrets'][number], 'slot' | 'defaultEnv'>;

interface BoundSlots {
  resolve: SlotResolver;
  entries: ReadonlyMap<string, SecretSlot>;
}

function slotSecrets(
  owner: string,
  declarations: readonly Declaration[],
  references: Readonly<Record<string, string | undefined>>,
  options: SecretOptions,
  defaultStore = 'bun',
): BoundSlots {
  const local = new Map<string, SecretSlot | undefined>();
  const entries = new Map<string, SecretSlot>();
  for (const { slot, defaultEnv } of declarations) {
    const reference = Object.hasOwn(references, slot) ? references[slot] : undefined;
    const target = reference ?? (defaultEnv ? `env:${defaultEnv}` : undefined);
    const bound = target ? binding(target, defaultStore, options) : undefined;
    local.set(slot, bound);
    if (bound) entries.set(`${owner}.${slot}`, bound);
  }
  return {
    entries,
    resolve(slot) {
      if (!local.has(slot)) throw new Error(`Unknown secret slot for ${owner}`);
      return async () => {
        const bound = local.get(slot);
        if (!bound) throw new Error(`Credential reference required for ${owner}.${slot}`);
        const value = await bound
          .open()
          .get(bound.name)
          .catch(() => undefined);
        if (!value) throw new Error(`Credential unavailable for ${owner}.${slot}`);
        rememberDiagnosticSecret(value);
        return value;
      };
    },
  };
}

function binding(reference: string, defaultStore: string, options: SecretOptions): SecretSlot {
  const match = /^(secret|env):(.+)$/.exec(reference);
  if (!match) throw new Error('Invalid credential reference');
  const [, kind, name] = match;
  validateSecretName(name!);
  if (kind === 'env' && !/^[A-Za-z_][A-Za-z0-9_]*$/.test(name!))
    throw new Error('Invalid environment credential reference');
  const store = kind === 'env' ? 'env' : defaultStore;
  return { name: name!, store, open: () => secretStore(store, options) };
}

export function liveSecrets(
  profile: Profile,
  descriptor: LiveAdapterDescriptor,
  options: SecretOptions,
): BoundSlots {
  return slotSecrets(
    `live.${descriptor.id}`,
    descriptor.secrets,
    profile.live.adapters?.[descriptor.id]?.secrets ?? {},
    options,
    profile.secret_store,
  );
}

export function dispatcherSecrets(profile: Profile, options: SecretOptions): BoundSlots {
  const config = profile.dispatcher;
  return slotSecrets(
    'dispatcher',
    config ? [{ slot: 'api_key' }] : [],
    { api_key: config?.api_key },
    options,
    config?.secret_store ?? profile.secret_store,
  );
}

export function summarySecrets(profile: Profile, options: SecretOptions): BoundSlots {
  const config = profile.summary;
  return slotSecrets(
    'summary',
    config?.adapter === 'responses' ? [summaryKeySlot] : [],
    { api_key: config?.api_key },
    options,
    profile.secret_store,
  );
}

export function searchSecrets(profile: Profile, options: SecretOptions): BoundSlots {
  const config = profile.tools?.search;
  const needsKey = searchNeedsKey(config);
  return slotSecrets(
    `search.${config?.provider ?? 'none'}`,
    needsKey ? [{ slot: 'api_key' }] : [],
    { api_key: config?.api_key },
    options,
    config?.secret_store ?? profile.secret_store,
  );
}

export async function setSecret(
  options: import('./configuration').LaunchOptions,
  name: string,
  stdin: boolean,
): Promise<void> {
  const { configuration } = await import('./configuration');
  const { secretInput } = await import('../platform/secret-input');
  const { validateSecretName } = await import('../platform/secrets');
  validateSecretName(name);
  const loaded = configuration(options);
  const store = secretStore(loaded.config.values.profile.secret_store ?? 'bun', {
    home: loaded.home,
  });
  await store.set(name, await secretInput(stdin));
}
