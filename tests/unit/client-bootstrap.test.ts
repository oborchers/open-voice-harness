import { liveRegistry } from '../../packages/server/src/bootstrap/live-registry';
import { expect, test } from 'bun:test';
import { effectiveConfig } from '@ovh/core';
import { clientDispatcherPorts } from '../../packages/server/src/bootstrap/client-dispatcher';
import { harness } from './helpers';

test('client configuration requires a dispatcher', () => {
  const profile = effectiveConfig([], false).values.profile;
  profile.prompt = 'Fixture';
  profile.live = { adapter: 'gpt-live', adapters: { 'gpt-live': { delegation: 'client' } } };
  expect(() => liveRegistry().resolveLive(profile)).toThrow('requires profile.dispatcher');
});
test('bootstrap uses the shared model adapter, profile instructions and envelope boundary without eager credentials', () => {
  const { store } = harness();
  const sessionId = store.create('/test').id;
  const profile = effectiveConfig([], false).values.profile;
  const options = {
    profile,
    store,
    sessionId,
    secrets: { home: '.' },
    validate: () => false,
    enabled: false,
  };
  try {
    expect(clientDispatcherPorts(options)).toBeUndefined();
    options.enabled = true;
    expect(() => clientDispatcherPorts(options)).toThrow('requires profile.dispatcher');
    profile.dispatcher = {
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
    expect(fallback.instructions).toContain('The server still checks tool authorization.');
  } finally {
    store.close();
  }
});
