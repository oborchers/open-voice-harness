import { expect, test } from 'bun:test';
import { effectiveConfig, parseConfig } from '@ovh/core';
import { liveAdapter, voiceRelay } from '../../packages/server/src/bootstrap/voice';
import { harness } from './helpers';

test('dispatcher model rejects both names in a layer and across layers', () => {
  const profile = { dispatcher_model: 'new', backend_model: 'old' };
  const error = 'Set only profile.dispatcher_model or its alias profile.backend_model, not both';
  expect(() => parseConfig({ config_version: 1, profile })).toThrow(error);
  expect(() =>
    effectiveConfig(
      [
        { name: 'global', value: { config_version: 1, profile: { backend_model: 'same' } } },
        { name: 'project', value: { config_version: 1, profile: { dispatcher_model: 'same' } } },
      ],
      true,
    ),
  ).toThrow(error);
});

test('legacy and new profile names start the same Dispatcher through voice bootstrap', async () => {
  const delegations: unknown[] = [];
  for (const field of ['backend_model', 'dispatcher_model']) {
    const config = effectiveConfig(
      [
        {
          name: 'profile',
          value: {
            config_version: 1,
            profile: {
              model: 'test-live',
              voice: 'nuri',
              prompt: 'Voice instructions',
              backend_prompt: 'Dispatcher instructions',
              [field]: 'test-dispatcher',
              live: { adapter: 'gpt-live', transport: 'websocket' },
            },
          },
        },
      ],
      false,
    ).values;
    const { store } = harness();
    const sessionId = store.resume('/test').id;
    const requests: { type: string; session?: { delegation: unknown } }[] = [];
    const live = liveAdapter(config, {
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
    const relay = voiceRelay(store, sessionId, config, live, {
      definitions: () => [],
      hostedTools: [],
    });
    try {
      const client = { send: () => true, close() {} };
      relay.attach(client);
      relay.receive(client, JSON.stringify({ type: 'hello', version: 1 }));
      await Promise.resolve();
      expect(requests[0]?.type).toBe('session.start');
      const delegation = requests[0]?.session?.delegation;
      expect(delegation).toMatchObject({
        type: 'responses',
        responses: { model: 'test-dispatcher', parallel_tool_calls: false },
      });
      delegations.push(delegation);
      config.profile.live!.transport = 'webrtc';
      expect(() => liveAdapter(config)).not.toThrow();
    } finally {
      relay.close();
      store.close();
    }
  }
  expect(delegations[0]).toEqual(delegations[1]);
});
