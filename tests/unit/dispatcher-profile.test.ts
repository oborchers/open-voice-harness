import { expect, test } from 'bun:test';
import { effectiveConfig } from '@ovh/core';
import { voiceRelay } from '../../packages/server/src/bootstrap/voice';
import { configuredLive, resolvedLive } from '../live/configured-adapter';
import { harness } from './helpers';

test('responsesModel selects the hosted model through voice bootstrap', async () => {
  const config = effectiveConfig(
    [
      {
        name: 'profile',
        value: {
          config_version: 1,
          profile: {
            prompt: 'Voice instructions',
            backend_prompt: 'Dispatcher instructions',
            live: {
              adapter: 'gpt-live',
              adapters: {
                'gpt-live': {
                  model: 'test-live',
                  responsesModel: 'test-dispatcher',
                  transport: 'websocket',
                },
              },
            },
          },
        },
      },
    ],
    false,
  );
  const { values: runtime } = config;
  const { store } = harness();
  const sessionId = store.resume('/test').id;
  const requests: { type: string; session?: { instructions: string; delegation: unknown } }[] = [];
  const live = configuredLive(runtime, {
    open(events) {
      queueMicrotask(() => events.open());
      return {
        send(raw) {
          requests.push(JSON.parse(raw) as (typeof requests)[number]);
          return true;
        },
        close() {},
      };
    },
  });
  const relay = voiceRelay(store, sessionId, { config, cwd: '/test', home: '/test/.ovh' }, live, {
    instructions: () => [],
    startCall() {},
    resolved: resolvedLive(runtime.profile),
    definitions: () => [],
    hostedTools: [],
    summarySecrets: () => () => {
      throw new Error('Unexpected summary request');
    },
  });
  try {
    const client = { send: () => true, close() {} };
    relay.attach(client);
    relay.receive(client, JSON.stringify({ type: 'hello', version: 1 }));
    await Promise.resolve();
    expect(requests[0]?.type).toBe('session.start');
    expect(requests[0]?.session?.instructions).toContain('Voice instructions');
    const delegation = requests[0]?.session?.delegation;
    expect(delegation).toMatchObject({
      type: 'responses',
      responses: { model: 'test-dispatcher' },
    });
    expect(delegation).toHaveProperty(
      'responses.instructions',
      expect.stringContaining('Dispatcher instructions'),
    );
    expect(delegation).not.toHaveProperty('responses.parallel_tool_calls');
    runtime.profile.live.adapters!['gpt-live']!.transport = 'webrtc';
    expect(() => configuredLive(runtime)).not.toThrow();
  } finally {
    relay.close();
    store.close();
  }
});
