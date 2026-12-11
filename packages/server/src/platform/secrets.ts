import type { SecretStore } from '@ovh/core/contracts';
import { resolve } from 'node:path';
import { createRestrictedFile, readRestrictedFile } from './restricted-file';
import { environment } from './runtime';
import { opStore } from './secrets-op';

export class SecretStoreError extends Error {
  constructor(
    readonly adapter: string,
    readonly reason: 'unavailable' | 'unknown' | 'read-only' | 'missing' | 'invalid',
  ) {
    super(`Secret store ${adapter}: ${reason}`);
    this.name = 'SecretStoreError';
  }
}
interface NativeSecrets {
  get(service: string, name: string): Promise<string | null>;
  set(service: string, name: string, value: string): Promise<void>;
}
export interface SecretOptions {
  home: string;
  service?: string;
  native?: NativeSecrets;
  registry?: ReadonlyMap<string, SecretStore>;
}
export function validateSecretName(name: string): void {
  if (
    !/^[A-Za-z0-9_][A-Za-z0-9_./ -]*$/.test(name) ||
    /^(sk_|ghp_|github_pat_)/.test(name) ||
    name.length > 200
  )
    throw new SecretStoreError('reference', 'invalid');
}
export function secretStore(selector: string, options: SecretOptions): SecretStore {
  const custom = options.registry?.get(selector);
  if (custom) return custom;
  if (selector === 'env')
    return {
      get(name) {
        validateSecretName(name);
        return Promise.resolve(environment(name));
      },
      set() {
        return Promise.reject(new SecretStoreError('env', 'read-only'));
      },
    };
  if (selector === 'file') return fileStore(options.home);
  if (selector === 'op') {
    if (!Bun.which('op')) throw new SecretStoreError('op', 'unavailable');
    return guardedStore('op', opStore());
  }
  if (selector !== 'bun') throw new SecretStoreError(selector, 'unknown');
  const service = options.service ?? 'open-voice-harness';
  if (environment('NODE_ENV') === 'test' && !service.startsWith('ovh-test-'))
    throw new SecretStoreError(selector, 'invalid');
  if (!options.native && process.platform === 'linux' && !environment('DBUS_SESSION_BUS_ADDRESS'))
    throw new SecretStoreError(selector, 'unavailable');
  const native = options.native ?? nativeBackend();
  return guardedStore(selector, {
    async get(name) {
      return (await native.get(service, name)) ?? undefined;
    },
    async set(name, value) {
      await native.set(service, name, value);
    },
  });
}
function nativeBackend(): NativeSecrets {
  return {
    get: (service, name) => Bun.secrets.get({ service, name }),
    set: (service, name, value) => Bun.secrets.set({ service, name, value }),
  };
}
function guardedStore(adapter: string, store: SecretStore): SecretStore {
  return {
    async get(name) {
      validateSecretName(name);
      try {
        return await store.get(name);
      } catch {
        throw new SecretStoreError(adapter, 'unavailable');
      }
    },
    async set(name, value) {
      validateSecretName(name);
      if (!value) throw new SecretStoreError(adapter, 'invalid');
      try {
        await store.set(name, value);
      } catch {
        throw new SecretStoreError(adapter, 'unavailable');
      }
    },
  };
}
function fileStore(home: string): SecretStore {
  if (process.platform === 'win32') throw new SecretStoreError('file', 'unavailable');
  const path = (name: string) =>
    resolve(home, 'secrets', `${Buffer.from(name).toString('hex')}.secret`);
  return guardedStore('file', {
    get(name) {
      return Promise.resolve(readRestrictedFile(path(name)));
    },
    set(name, value) {
      createRestrictedFile(path(name), value);
      return Promise.resolve();
    },
  });
}
