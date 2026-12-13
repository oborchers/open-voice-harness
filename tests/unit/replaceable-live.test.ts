import { resolvedLive } from '../live/configured-adapter';
import { harness } from './helpers';
import { expect, test } from 'bun:test';
import { FakeLive } from '@ovh/live';
import { replaceableLive } from '../../packages/server/src/bootstrap/replaceable-live';
import { effectiveConfig, externalEnvelope, profileText } from '@ovh/core';
const fakeConfig = () =>
  effectiveConfig(
    [{ name: 'test', value: { config_version: 1, profile: { live: { adapter: 'fake' } } } }],
    false,
  );
import type { LiveAdapter, LiveEvent } from '@ovh/core/contracts';

test('provider replacement retains subscriptions and forwards optional and required ports', async () => {
  const first = new FakeLive();
  const second: LiveAdapter = new FakeLive();
  second.negotiate = (offer) => Promise.resolve(offer + '-answer');
  second.power = () => true;
  second.steer = () => true;
  const activity: boolean[] = [];
  second.activity = (speaking) => activity.push(speaking);
  let count = 0;
  const profile = fakeConfig().values.profile;
  const resolved = resolvedLive(profile);
  const owned = replaceableLive(() => ({
    adapter: count++ ? second : first,
    adapterId: 'fixture',
    resolved,
    profile,
  }));
  const live = owned.adapter;
  const seen: LiveEvent[] = [];
  const unsubscribe = live.subscribe((event) => seen.push(event));
  const input = { providerGen: 1, history: [], instructions: profileText('fixture'), tools: [] };
  live.connect(input);
  expect(seen).toHaveLength(1);
  expect(live.capabilities).toEqual(first.capabilities);
  expect(live.immediateWork).toBe(false);
  expect('power' in live).toBe(false);
  expect('steer' in live).toBe(false);
  const packet = {
    header: {
      version: 1 as const,
      clientGen: 1,
      providerGen: 1,
      playbackEpoch: 0,
      segment: 0,
      position: 0,
      sampleRate: 24000 as const,
      samples: 1,
    },
    samples: new Int16Array(1),
  };
  expect(live.sendAudio(packet)).toBe(true);
  live.reportPlayed({
    providerGen: 1,
    segment: 0,
    playbackEpoch: 0,
    clientGen: 1,
    received: 1,
    rendered: 1,
    discarded: 0,
    missing: 0,
    concealed: 0,
    state: 'running',
    status: 'uncertain',
  });
  const { store } = harness();
  const session = store.create('/fixture');
  const envelope = externalEnvelope(store, session.id, {
    id: 'fixture',
    source: 'test',
    kind: 'result',
    text: 'result',
    time: '2026-12-10T12:00:00.000Z',
  });
  live.submitToolResult('call', envelope, 1);
  store.close();
  live.inject(profileText('fixture'), 'silent');
  live.cancelResponse();
  live.activity?.(true);
  owned.refresh();
  expect(owned.current()).toBe(second);
  live.activity?.(true);
  live.activity?.(false);
  expect(activity).toEqual([true, false]);
  expect(await live.negotiate?.('offer')).toBe('offer-answer');
  expect(live.power?.('standby')).toBe(true);
  expect(live.steer?.(profileText('listen'))).toBe(true);
  live.connect(input);
  expect(seen).toHaveLength(2);
  unsubscribe();
  live.connect(input);
  expect(seen).toHaveLength(2);
  live.close();
});
