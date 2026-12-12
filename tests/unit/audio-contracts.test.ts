import { expect, test } from 'bun:test';
import { encodeAudio, decodeAudio } from '@ovh/core/contracts';
import type { AudioPacket, LiveEvent, PlaybackProgress } from '@ovh/core/contracts';
import { profileText, effectiveConfig } from '@ovh/core';
import { FakeLive } from '@ovh/live';

const packet: AudioPacket = {
  header: {
    version: 1,
    clientGen: 1,
    providerGen: 2,
    playbackEpoch: 0,
    segment: 7,
    position: 100,
    sampleRate: 24000,
    samples: 3,
  },
  samples: new Int16Array([-32768, 0, 32767]),
};
test('live adapter selection retains its layer origin', () => {
  const defaults = effectiveConfig([], false);
  expect(defaults.selectedAdapter).toEqual({ name: 'fake', origin: 'defaults' });
  expect(defaults.values.profile.live).toEqual({ adapter: 'fake', transport: 'websocket' });
  const config = effectiveConfig(
    [
      {
        name: 'profile:example',
        value: { config_version: 1, profile: { live: { adapter: 'gpt-live' } } },
      },
      { name: 'project', value: { config_version: 1, profile: { budget: 2000 } } },
    ],
    true,
  );
  expect(config.selectedAdapter).toEqual({ name: 'gpt-live', origin: 'profile:example' });
  const fake = effectiveConfig(
    [{ name: 'profile', value: { config_version: 1, profile: { live: { adapter: 'fake' } } } }],
    false,
  );
  expect(fake.values.profile.live?.transport).toBe('websocket');
});
test('versioned binary framing preserves PCM and generations at unaligned byte offsets', () => {
  const encoded = encodeAudio(packet);
  const padded = new Uint8Array(encoded.length + 1);
  padded.set(encoded, 1);
  expect(decodeAudio(padded.subarray(1))).toEqual(packet);
  expect(() => decodeAudio(encoded.subarray(0, -1))).toThrow('samples');
  expect(() => decodeAudio(new Uint8Array(2))).toThrow('Truncated');
  const invalid = encoded.slice();
  new DataView(invalid.buffer).setUint32(0, 1025, true);
  expect(() => decodeAudio(invalid)).toThrow('length');
  for (const header of [
    { ...packet.header, version: 2 },
    { ...packet.header, sampleRate: 48000 },
    { ...packet.header, position: -1 },
    { ...packet.header, position: Infinity },
    { ...packet.header, position: 1.5 },
    { ...packet.header, extra: 1 },
    { ...packet.header, samples: 24001 },
    { ...packet.header, samples: 1 },
  ])
    expect(() => encodeAudio({ ...packet, header } as AudioPacket)).toThrow();
});
test('fake audio port fences provider generations and exposes progress without claiming heard', () => {
  const live = new FakeLive();
  const events: LiveEvent[] = [];
  const unsubscribe = live.subscribe((event) => events.push(event));
  expect(live.sendAudio(packet)).toBe(false);
  live.connect({ instructions: profileText('test'), history: [], providerGen: 2 });
  expect(events).toEqual([{ type: 'ready', providerGen: 2 }]);
  expect(live.sendAudio(packet)).toBe(true);
  const progress: PlaybackProgress = {
    clientGen: 1,
    providerGen: 2,
    playbackEpoch: 0,
    segment: 7,
    received: 3,
    rendered: 2,
    discarded: 1,
    missing: 0,
    concealed: 0,
    state: 'running',
    status: 'uncertain',
  };
  live.reportPlayed(progress);
  expect(live.progress).toEqual([progress]);
  live.inject(profileText('trusted profile context'), 'silent');
  live.cancelResponse();
  expect(live.audio).toEqual([packet]);
  unsubscribe();
  live.close();
  expect(live.sendAudio(packet)).toBe(false);
});
