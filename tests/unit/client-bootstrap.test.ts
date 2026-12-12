import { expect, test } from 'bun:test';
import { effectiveConfig } from '@ovh/core';
import { clientDispatcherPorts } from '../../packages/server/src/bootstrap/client-dispatcher';
import { harness } from './helpers';

test('client configuration rejects missing dispatcher and reserved legacy modes', () => {
  const config = effectiveConfig([], false).values;
  const parseRuntimeConfig = (value: unknown) =>
    effectiveConfig([{ name: 'test', value }], false).values;
  for (const delegation of ['client', 'cascade'] as const)
    expect(() =>
      parseRuntimeConfig({ ...config, profile: { ...config.profile, delegation } }),
    ).toThrow('profile.live.delegation');
  expect(() =>
    parseRuntimeConfig({
      ...config,
      profile: { ...config.profile, live: { adapter: 'gpt-live', delegation: 'client' } },
    }),
  ).toThrow('requires live.dispatcher');
});
test('bootstrap uses the shared model adapter, profile instructions and envelope boundary without eager credentials', () => {
  const { store } = harness();
  const sessionId = store.create('/test').id;
  const profile = effectiveConfig([], false).values.profile;
  const options = { profile, store, sessionId, secrets: { home: '.' }, validate: () => false };
  try {
    expect(clientDispatcherPorts(options)).toBeUndefined();
    profile.live = { adapter: 'gpt-live', delegation: 'client' };
    expect(() => clientDispatcherPorts(options)).toThrow('requires live.dispatcher');
    profile.live.dispatcher = {
      adapter: 'openai-compatible',
      model: 'fixture',
      base_url: 'http://127.0.0.1:1/v1',
    };
    profile.backend_prompt = 'Trusted dispatcher instructions';
    const ports = clientDispatcherPorts(options)!;
    expect(ports.instructions).toContain('Trusted dispatcher instructions');
    expect(ports.validate('read', { path: 'alpha' })).toBe(false);
    expect(ports.validate('write', {})).toBe(false);
    expect(ports.now()).toBeGreaterThan(0);
    const envelope = ports.envelope('quoted transcript');
    expect(envelope.kind).toBe('internal');
    expect(store.events(0).some((e) => e.type === 'external.input')).toBe(true);
    delete profile.backend_prompt;
    delete profile.prompt;
    profile.strings = {};
    const fallback = clientDispatcherPorts(options)!;
    expect(fallback.strings).toEqual({ clarify: '', progress: '' });
    expect(fallback.instructions).toContain('experimental read-only');
  } finally {
    store.close();
  }
});
