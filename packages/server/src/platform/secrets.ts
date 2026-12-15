import { rememberDiagnosticSecret } from './diagnostic-secrets';
import type { SecretStore } from '@ovh/core/contracts';
import { resolve } from 'node:path';
import { createRestrictedFile, readRestrictedFile, removeRestrictedFile } from './restricted-file';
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
export class LinuxKeychainUnavailable extends SecretStoreError {
  constructor() {
    super('bun', 'unavailable');
  }
}

interface NativeSecrets {
  get(service: string, name: string): Promise<string | null>;
  set(service: string, name: string, value: string): Promise<void>;
  remove?(service: string, name: string): Promise<void>;
}
export interface SecretOptions {
  home: string;
  providerScope?: string;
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
  const store = openSecretStore(selector, options);
  return {
    async set(name, value) {
      await store.set(name, value);
      rememberDiagnosticSecret(value);
    },
    ...(store.remove ? { remove: store.remove.bind(store) } : {}),
    async get(name) {
      const value = await store.get(name);
      rememberDiagnosticSecret(value);
      return value;
    },
  };
}

function openSecretStore(selector: string, options: SecretOptions): SecretStore {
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
    if (!Bun.which('op', { PATH: environment('PATH') ?? '' }))
      throw new SecretStoreError('op', 'unavailable');
    return guardedStore('op', opStore());
  }
  if (selector !== 'bun') throw new SecretStoreError(selector, 'unknown');
  const service = options.service ?? 'open-voice-harness';
  if (environment('NODE_ENV') === 'test' && !service.startsWith('ovh-test-'))
    throw new SecretStoreError(selector, 'invalid');
  if (!options.native && process.platform === 'linux' && !environment('DBUS_SESSION_BUS_ADDRESS'))
    throw new LinuxKeychainUnavailable();
  const native = options.native ?? nativeBackend();
  return guardedStore(selector, {
    async get(name) {
      return (await native.get(service, name)) ?? undefined;
    },
    async set(name, value) {
      await native.set(service, name, value);
    },
    async remove(name) {
      if (!native.remove) throw new SecretStoreError(selector, 'unavailable');
      await native.remove(service, name);
    },
  });
}
function nativeBackend(): NativeSecrets {
  return {
    get: (service, name) => Bun.secrets.get({ service, name }).catch(nativeError),
    set: (service, name, value) => Bun.secrets.set({ service, name, value }).catch(nativeError),
    async remove(service, name) {
      await Bun.secrets.delete({ service, name }).catch(nativeError);
    },
  };
}
function nativeError(error: unknown): never {
  if (
    process.platform === 'linux' &&
    error instanceof Error &&
    /libsecret not available|org\.freedesktop\.DBus\.Error\.(ServiceUnknown|NameHasNoOwner)/.test(
      error.message,
    )
  )
    throw new LinuxKeychainUnavailable();
  throw new SecretStoreError('bun', 'unavailable');
}

function guardedStore(adapter: string, store: SecretStore): SecretStore {
  return {
    async get(name) {
      validateSecretName(name);
      try {
        return await store.get(name);
      } catch (error) {
        if (error instanceof LinuxKeychainUnavailable) throw error;
        throw new SecretStoreError(adapter, 'unavailable');
      }
    },
    async remove(name) {
      validateSecretName(name);
      if (!store.remove) throw new SecretStoreError(adapter, 'read-only');
      try {
        await store.remove(name);
      } catch {
        throw new SecretStoreError(adapter, 'unavailable');
      }
    },
    async set(name, value) {
      validateSecretName(name);
      if (!value) throw new SecretStoreError(adapter, 'invalid');
      try {
        await store.set(name, value);
      } catch (error) {
        if (error instanceof LinuxKeychainUnavailable) throw error;
        throw new SecretStoreError(adapter, 'unavailable');
      }
    },
  };
}
export function secretFilePath(home: string, name: string): string {
  return resolve(home, 'secrets', `${Buffer.from(name).toString('hex')}.secret`);
}
function fileStore(home: string): SecretStore {
  if (process.platform === 'win32') throw new SecretStoreError('file', 'unavailable');
  const path = (name: string) => secretFilePath(home, name);
  return guardedStore('file', {
    get(name) {
      return Promise.resolve(readRestrictedFile(path(name)));
    },
    remove(name) {
      removeRestrictedFile(path(name));
      return Promise.resolve();
    },
    set(name, value) {
      createRestrictedFile(path(name), value);
      return Promise.resolve();
    },
  });
}
