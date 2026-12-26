import { expect, test } from 'bun:test';
import { rtcSilence } from '../../apps/web/platform/rtc-silence';
import { rtcFixture } from './rtc-fixture';

// The loss itself only shows on an iPhone, so these tests fix the setup, not what is heard.
// Measurement and its limits: docs/iphone-call-test.md#start-of-playback.

test('the silent sound is its own element with a running track at zero gain, and ends completely', () => {
  const connections: unknown[] = [];
  const done: string[] = [];
  const track = { stop: () => done.push('track') };
  const destination = { stream: { getTracks: () => [track] } };
  const mute = {
    gain: { value: 1 },
    connect: (to: unknown) => connections.push(to),
    disconnect: () => done.push('gain'),
  };
  const tone = {
    connect(to: unknown) {
      connections.push(to);
      return to;
    },
    start: () => done.push('start'),
    stop: () => done.push('stop'),
  };
  const audio = {
    autoplay: false,
    muted: false,
    srcObject: null as unknown,
    setAttribute: (name: string) => done.push(name),
    play: () => {
      done.push('play');
      return Promise.resolve();
    },
    pause: () => done.push('pause'),
  };
  const context = Object.assign(new EventTarget(), {
    state: 'running',
    createMediaStreamDestination: () => destination,
    createOscillator: () => tone,
    createGain: () => mute,
  });
  const change = (state: string) => {
    context.state = state;
    context.dispatchEvent(new Event('statechange'));
  };
  const silence = rtcSilence(
    context as unknown as AudioContext,
    audio as unknown as HTMLAudioElement,
  );
  expect(mute.gain.value).toBe(0);
  expect(connections).toEqual([mute, destination]);
  expect(audio.srcObject).toBe(destination.stream);
  expect(audio.muted).toBe(false);
  // It plays from its creation on, and again when the phone paused it.
  expect(done).toEqual(['start', 'playsinline', 'play']);
  silence.resume();
  expect(done.at(-1)).toBe('play');
  done.length = 0;
  // An interruption of the phone ends: it plays again without being asked.
  change('interrupted');
  expect(done).toEqual([]);
  change('running');
  expect(done).toEqual(['play']);
  done.length = 0;
  silence.close();
  expect(audio.srcObject).toBeNull();
  expect(done).toEqual(['pause', 'stop', 'gain', 'track']);
  change('running');
  expect(done).toHaveLength(4);
});

test('a phone that refuses to play it does not break the call', async () => {
  const stream = { getTracks: () => [] };
  const node = { gain: { value: 1 }, connect: () => node, disconnect() {}, start() {}, stop() {} };
  const context = Object.assign(new EventTarget(), {
    state: 'suspended',
    createMediaStreamDestination: () => ({ stream }),
    createOscillator: () => node,
    createGain: () => node,
  });
  let refusals = 0;
  const audio = {
    setAttribute() {},
    play: () => {
      refusals++;
      return Promise.reject(new DOMException('tap first', 'NotAllowedError'));
    },
    pause() {},
  };
  const silence = rtcSilence(
    context as unknown as AudioContext,
    audio as unknown as HTMLAudioElement,
  );
  silence.resume();
  // Still suspended: nothing is tried again on its own.
  context.dispatchEvent(new Event('statechange'));
  await Promise.resolve();
  expect(refusals).toBe(2);
  silence.close();
});

test('it starts with the offer, before any voice, and stays while the voice is muted or stopped', async () => {
  const f = rtcFixture();
  await f.rtc.offer(f.stream);
  expect(f.silences).toEqual([{ plays: 1, closed: 0 }]);
  expect(f.audios.at(-1)!.srcObject ?? null).toBeNull();
  await f.open();
  const silence = f.silences.at(-1)!;
  f.rtc.setSound(true);
  f.rtc.stop();
  await f.tick();
  expect(f.audios.at(-1)!.muted).toBe(true);
  expect(silence).toEqual({ plays: 1, closed: 0 });
});

test('it resumes with the playback, is new for a new connection and ends with the call', async () => {
  const f = rtcFixture();
  await f.open();
  await f.rtc.resumePlayback();
  expect(f.silences).toEqual([{ plays: 2, closed: 0 }]);
  await f.open();
  expect(f.silences).toEqual([
    { plays: 2, closed: 1 },
    { plays: 1, closed: 0 },
  ]);
  f.rtc.closePeer();
  expect(f.silences.at(-1)).toEqual({ plays: 1, closed: 1 });
});
