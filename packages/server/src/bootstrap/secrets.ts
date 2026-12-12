import type { RuntimeConfig, SecretStore } from '@ovh/core/contracts';
import { secretStore, SecretStoreError } from '../platform/secrets';
import type { SecretOptions } from '../platform/secrets';

export function profileSecrets(
  profile: RuntimeConfig['profile'],
  options: SecretOptions,
): {
  store: SecretStore;
  key: () => Promise<string>;
} {
  const selector = profile.secret_store ?? 'bun';
  const configured = profile.credentials?.['api_key'];
  const needsStore = profile.api_key?.startsWith('secret:') || profile.secret_store;
  const store = secretStore(needsStore ? selector : 'env', options);
  const reference =
    profile.api_key ??
    (configured ? `secret:${configured.name}` : `env:${profileKeyEnvironment(profile)}`);
  const [kind, ...names] = reference.split(':');
  const name = names.join(':');
  const source =
    kind === 'env'
      ? secretStore('env', options)
      : configured && !profile.api_key
        ? secretStore(configured.store, options)
        : store;
  return {
    store,
    async key() {
      try {
        const value = await source.get(name);
        if (!value) throw new SecretStoreError(kind === 'env' ? 'env' : selector, 'missing');
        return value;
      } catch {
        throw new Error(`Credential unavailable: ${reference}`);
      }
    },
  };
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

export function profileKeyEnvironment(profile: RuntimeConfig['profile']): string {
  return (
    profile.api_key_env ??
    (profile.live?.adapter === 'gemini-live' ? 'GEMINI_API_KEY' : 'OPENAI_API_KEY')
  );
}
