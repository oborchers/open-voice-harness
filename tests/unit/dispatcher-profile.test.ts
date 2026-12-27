import { expect, test } from 'bun:test';
import type { LiveSocketFactory } from '@ovh/core/contracts';
import { socketWebRtc } from '../fixtures/rtc-provider';
import { syntheticOffer } from '../fixtures/voice-offer';
import { turns } from '../builtin-helper';
import { effectiveConfig } from '@ovh/core';
import { voiceRelay } from '../../packages/server/src/bootstrap/voice';
import { configuredLive, resolvedLive } from '../live/configured-adapter';
import { harness } from './helpers';

test.each([
  { set: 'test-dispatcher', sent: 'test-dispatcher' },
  { set: undefined, sent: 'gpt-6-luna' },
])('voice bootstrap sends $sent as the hosted model', async ({ set, sent }) => {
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
                  ...(set ? { responsesModel: set } : {}),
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
  const sockets: LiveSocketFactory = {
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
  };
  const live = configuredLive(runtime, undefined, socketWebRtc(sockets));
  const relay = voiceRelay(store, sessionId, { config, cwd: '/test', home: '/test/.ovh' }, live, {
    instructions: () => [],
    startCall() {},
    resolved: resolvedLive(runtime.profile),
    definitions: () => [],
    hostedTools: [],
    backgroundKey: () => () => {
      throw new Error('Unexpected summary request');
    },
  });
  try {
    const frames: string[] = [];
    const client = {
      send: (frame: string | Uint8Array) => !!frames.push(String(frame)),
      close() {},
    };
    relay.attach(client);
    relay.receive(client, JSON.stringify({ type: 'hello', version: 1, capabilities: ['rtc'] }));
    const welcome = JSON.parse(frames[0]!) as { [key: string]: number };
    const { clientGen, providerGen, playbackEpoch } = welcome;
    relay.receive(
      client,
      JSON.stringify({
        type: 'webrtc_offer',
        clientGen,
        providerGen,
        playbackEpoch,
        sdp: syntheticOffer,
      }),
    );
    await turns();
    expect(requests[0]?.type).toBe('session.start');
    expect(requests[0]?.session?.instructions).toContain('Voice instructions');
    const delegation = requests[0]?.session?.delegation;
    expect(delegation).toMatchObject({
      type: 'responses',
      responses: { model: sent },
    });
    expect(delegation).toHaveProperty(
      'responses.instructions',
      expect.stringContaining('Dispatcher instructions'),
    );
    expect(delegation).not.toHaveProperty('responses.parallel_tool_calls');
  } finally {
    relay.close();
    store.close();
  }
});
