import { test, expect } from 'bun:test';
import { secretStore, SecretStoreError } from '../../packages/server/src/platform/secrets';
import { liveSecrets } from '../../packages/server/src/bootstrap/secrets';
import { effectiveConfig } from '@ovh/core';
import { liveRegistry } from '../../packages/server/src/bootstrap/live-registry';

const gpt = liveRegistry().definitions.find(
  ({ descriptor }) => descriptor.id === 'gpt-live',
)!.descriptor;
import { opStore } from '../../packages/server/src/platform/secrets-op';

const options = { home: '/unused', service: 'ovh-test-unit' };
for (const selector of ['bun']) {
  test(`${selector} isolated backend roundtrip and sanitized errors`, async () => {
    const values = new Map<string, string>();
    const store = secretStore(selector, {
      ...options,
      native: {
        get(service, name) {
          expect(service).toBe(options.service);
          return Promise.resolve(values.get(name) ?? null);
        },
        set(service, name, value) {
          expect(service).toBe(options.service);
          values.set(name, value);
          return Promise.resolve();
        },
      },
    });
    expect(await store.get('openai')).toBeUndefined();
    await store.set('openai', 'sentinel');
    expect(await store.get('openai')).toBe('sentinel');
    expect(store.set('openai', '')).rejects.toBeInstanceOf(SecretStoreError);
    expect(store.get('../bad-name')).rejects.toThrow('invalid');
    const broken = secretStore(selector, {
      ...options,
      native: {
        get() {
          return Promise.reject(new Error('sentinel'));
        },
        set() {
          return Promise.reject(new Error('sentinel'));
        },
      },
    });
    expect(broken.get('openai')).rejects.toThrow(`${selector}: unavailable`);
    expect(broken.set('openai', 'sentinel')).rejects.toThrow(`${selector}: unavailable`);
  });
}
test('open registry, unknown adapter and environment read-only', async () => {
  expect(() => secretStore('absent', options)).toThrow('absent: unknown');
  const env = secretStore('env', options);
  expect(await env.get('OVH_MISSING_TEST_KEY')).toBeUndefined();
  expect(env.set('NAME', 'value')).rejects.toThrow('env: read-only');
  const custom = { get: () => Promise.resolve('sentinel'), set: async () => {} };
  expect(secretStore('custom', { ...options, registry: new Map([['custom', custom]]) })).toBe(
    custom,
  );
});
test('a live slot ignores unrelated credential names and does not resolve eagerly', async () => {
  let calls = 0;
  const profile = effectiveConfig(
    [
      {
        name: 'test',
        value: {
          config_version: 1,
          profile: {
            live: { adapters: { 'gpt-live': { secrets: { api_key: 'secret:openai' } } } },
            secret_store: 'custom',
            credentials: { api_key: { store: 'absent', name: 'ignored' } },
          },
        },
      },
    ],
    false,
  ).values.profile;
  const registry = new Map([
    [
      'custom',
      {
        get: (name: string) => {
          calls++;
          expect(name).toBe('openai');
          return Promise.resolve('sentinel');
        },
        set: async () => {},
      },
    ],
  ]);
  const resolved = liveSecrets(profile, gpt, { ...options, registry });
  expect(calls).toBe(0);
  expect(await resolved.resolve('api_key')()).toBe('sentinel');
  expect(calls).toBe(1);
  expect(JSON.stringify(profile)).not.toContain('sentinel');
  profile.live.adapters!['gpt-live']!.secrets!.api_key = 'env:OVH_MISSING_TEST_KEY';
  const missing = liveSecrets(profile, gpt, { ...options, registry });
  expect(missing.resolve('api_key')()).rejects.toThrow(
    'Credential unavailable for live.gpt-live.api_key',
  );
});
test('op uses argv references, stdin values and sanitized failures', async () => {
  const calls: { args: string[]; input?: string }[] = [];
  const store = opStore((args, input) => {
    calls.push({ args, ...(input ? { input } : {}) });
    if (args[0] === 'read') return Promise.resolve('sentinel');
    return Promise.resolve(JSON.stringify({ fields: [{ id: 'password', value: 'old' }] }));
  });
  expect(await store.get('vault/item/password')).toBe('sentinel');
  await store.set('vault/item/password', 'sentinel');
  expect(JSON.stringify(calls.map((call) => call.args))).not.toContain('sentinel');
  expect(calls[2]?.input).toContain('sentinel');
  expect(store.get('invalid')).rejects.toThrow('vault/item/field');
  expect(store.set('vault/item/password', '')).rejects.toThrow('invalid');
  const broken = opStore(() => Promise.reject(new Error('sentinel')));
  expect(broken.get('vault/item/password')).rejects.toThrow('op: unavailable');
  expect(broken.set('vault/item/password', 'sentinel')).rejects.toThrow('op: unavailable');
  const missing = opStore(() => Promise.resolve('{"fields":[]}'));
  expect(missing.set('vault/item/password', 'sentinel')).rejects.toThrow('op: unavailable');
});

import { spyOn } from 'bun:test';
import { secretInput } from '../../packages/server/src/platform/secret-input';
import type { SecretInputPorts } from '../../packages/server/src/platform/secret-input';
import { EventEmitter } from 'node:events';
test('terminal input never echoes, restores raw mode on submit and SIGINT', async () => {
  const input = Object.assign(new EventEmitter(), {
    isTTY: true,
    isRaw: false,
    setRawMode(raw: boolean) {
      input.isRaw = raw;
      return input;
    },
    pause() {
      return input;
    },
    resume() {
      return input;
    },
  });
  let output = '';
  const signals = new EventEmitter();
  const ports: SecretInputPorts = {
    input: input as unknown as SecretInputPorts['input'],
    output: {
      write(chunk: string | Uint8Array) {
        output += String(chunk);
        return true;
      },
    },
    interrupt: signals,
    piped: () => Promise.resolve('piped\r\n'),
  };
  const entered = secretInput(false, ports);
  expect(input.isRaw).toBe(true);
  input.emit('data', Buffer.from('sentinelX\u007f\t\n'));
  expect(await entered).toBe('sentinel');
  expect(input.isRaw).toBe(false);
  expect(output).toBe('Secret: \n');
  const cancelled = secretInput(false, ports);
  signals.emit('SIGINT');
  expect(cancelled).rejects.toThrow('cancelled');
  expect(input.isRaw).toBe(false);
  expect(input.listenerCount('data')).toBe(0);
  const control = secretInput(false, ports);
  input.emit('data', Buffer.from('\u0003'));
  expect(control).rejects.toThrow('cancelled');
  const empty = secretInput(false, ports);
  input.emit('data', Buffer.from('\r'));
  expect(empty).rejects.toThrow('empty');
  input.isTTY = false;
  expect(secretInput(false, ports)).rejects.toThrow('--stdin');
  expect(await secretInput(true, ports)).toBe('piped');
  expect(secretInput(true, { ...ports, piped: () => Promise.resolve('') })).rejects.toThrow(
    'empty',
  );
});
test('Bun API binding uses only an isolated service; tests cannot use the default service', async () => {
  const get = spyOn(Bun.secrets, 'get').mockResolvedValue('native-sentinel');
  const set = spyOn(Bun.secrets, 'set').mockResolvedValue(undefined);
  const remove = spyOn(Bun.secrets, 'delete').mockResolvedValue(true);
  const bus = process.env['DBUS_SESSION_BUS_ADDRESS'];
  // The spies replace the keychain, so the Linux availability check needs only an address.
  process.env['DBUS_SESSION_BUS_ADDRESS'] = 'fixture-ignored-by-keychain-mock';
  try {
    expect(() => secretStore('bun', { home: '/unused' })).toThrow('bun: invalid');
    const store = secretStore('bun', options);
    await store.set('openai', 'native-sentinel');
    await store.remove!('openai');
    expect(remove).toHaveBeenCalledWith({ service: options.service, name: 'openai' });
    expect(await store.get('openai')).toBe('native-sentinel');
    expect(get).toHaveBeenCalledWith({ service: options.service, name: 'openai' });
    expect(set).toHaveBeenCalledWith({
      service: options.service,
      name: 'openai',
      value: 'native-sentinel',
    });
  } finally {
    if (bus === undefined) delete process.env['DBUS_SESSION_BUS_ADDRESS'];
    else process.env['DBUS_SESSION_BUS_ADDRESS'] = bus;
    get.mockRestore();
    set.mockRestore();
    remove.mockRestore();
  }
});

test('Linux never falls back when D-Bus is absent, Windows files fail unsupported', () => {
  const original = Object.getOwnPropertyDescriptor(process, 'platform')!;
  const bus = process.env['DBUS_SESSION_BUS_ADDRESS'];
  try {
    Object.defineProperty(process, 'platform', { value: 'linux', configurable: true });
    delete process.env['DBUS_SESSION_BUS_ADDRESS'];
    expect(() => secretStore('bun', options)).toThrow('bun: unavailable');
    Object.defineProperty(process, 'platform', { value: 'win32', configurable: true });
    expect(() => secretStore('file', options)).toThrow('file: unavailable');
  } finally {
    Object.defineProperty(process, 'platform', original);
    if (bus !== undefined) process.env['DBUS_SESSION_BUS_ADDRESS'] = bus;
  }
});

test('missing op executable fails before any credential input or lookup', () => {
  const which = spyOn(Bun, 'which').mockReturnValue(null);
  try {
    expect(() => secretStore('op', options)).toThrow('op: unavailable');
  } finally {
    which.mockRestore();
  }
});

test('explicit stdin rejects a terminal before it can read visible input', () => {
  let read = false;
  const ports: SecretInputPorts = {
    input: { isTTY: true } as SecretInputPorts['input'],
    output: {
      write() {
        throw new Error('Must not prompt');
      },
    },
    interrupt: new EventEmitter(),
    piped() {
      read = true;
      return Promise.resolve('sentinel');
    },
  };
  expect(secretInput(true, ports)).rejects.toThrow('requires a pipe');
  expect(read).toBe(false);
});
test('op permits common vault and item names as single argv entries', async () => {
  const calls: string[][] = [];
  const store = opStore((args) => {
    calls.push(args);
    if (args[0] === 'read') return Promise.resolve('sentinel');
    return Promise.resolve(JSON.stringify({ fields: [{ id: 'password', value: 'old' }] }));
  });
  const profile = effectiveConfig(
    [
      {
        name: 'test',
        value: {
          config_version: 1,
          profile: {
            live: {
              adapters: {
                'gpt-live': { secrets: { api_key: 'secret:My-Vault/Voice Key/password' } },
              },
            },
            secret_store: 'custom',
          },
        },
      },
    ],
    false,
  ).values.profile;
  const resolved = liveSecrets(profile, gpt, {
    ...options,
    registry: new Map([['custom', store]]),
  });
  expect(await resolved.resolve('api_key')()).toBe('sentinel');
  await store.set('My-Vault/Voice Key/password', 'sentinel');
  expect(calls[0]).toEqual(['read', 'op://My-Vault/Voice Key/password', '--no-newline']);
  expect(calls[1]).toEqual(['item', 'get', 'Voice Key', '--vault', 'My-Vault', '--format', 'json']);
  expect(calls[2]).toEqual(['item', 'edit', 'Voice Key', '--vault', 'My-Vault']);
  expect(JSON.stringify(calls)).not.toContain('sentinel');
  expect(() =>
    effectiveConfig(
      [
        {
          name: 'test',
          value: {
            config_version: 1,
            profile: {
              credentials: { api_key: { store: 'op', name: 'My-Vault/Voice Key/password' } },
            },
          },
        },
      ],
      false,
    ),
  ).not.toThrow();
});
