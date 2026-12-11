import { expect, test } from 'bun:test';
import type { AudioControl, AudioWelcome } from '@ovh/core/contracts';
import type { DeviceState } from '../../apps/web/client/ports';
import { RtcMedia, rtcEnvironment } from '../../apps/web/platform/rtc';
import type { RtcEnvironment } from '../../apps/web/platform/rtc';
import { virtualTime } from './time';

const settle = async () => {
  for (let i = 0; i < 30; i++) await Promise.resolve();
};
const welcome: AudioWelcome = {
  type: 'welcome',
  clientGen: 1,
  providerGen: 1,
  playbackEpoch: 1,
  transport: 'webrtc',
  detector: { implementation: 'manual' },
  player: {},
  earcons: false,
  strings: {},
};
export function rtcFixture(source?: MediaStream) {
  const time = virtualTime();
  const order: string[] = [];
  const controls: AudioControl[] = [];
  const states: DeviceState[] = [];
  let errors = 0;
  let now = 100;
  let energy = 0;
  let duration = 0;
  let supported = true;
  let failStats = false;
  let rejectPlay = false;
  let pendingStats: Promise<RTCStatsReport> | undefined;
  const peers: ReturnType<typeof makePeer>[] = [];
  const audios: ReturnType<typeof makeAudio>[] = [];
  const track = source?.getAudioTracks()[0] ?? ({ kind: 'audio' } as MediaStreamTrack);
  const stream = source ?? ({ getAudioTracks: () => [track] } as unknown as MediaStream);
  function stats() {
    return new Map<string, object>([
      [
        'audio',
        {
          id: 'audio',
          type: 'inbound-rtp',
          kind: 'audio',
          ...(supported ? { totalAudioEnergy: energy, totalSamplesDuration: duration } : {}),
          codecId: 'codec',
          jitter: 0.02,
          concealedSamples: 123,
          concealmentEvents: 2,
          packetsLost: 1,
        },
      ],
      ['codec', { type: 'codec', mimeType: 'audio/opus' }],
      ['video', { type: 'inbound-rtp', kind: 'video' }],
    ]) as unknown as RTCStatsReport;
  }
  function makePeer() {
    const peer = {
      iceGatheringState: 'complete',
      connectionState: 'new',
      localDescription: { type: 'offer', sdp: 'offer' },
      ontrack: null as
        | ((event: {
            track: MediaStreamTrack;
            streams: MediaStream[];
            receiver?: RTCRtpReceiver;
          }) => void)
        | null,
      onconnectionstatechange: null as (() => void) | null,
      onicegatheringstatechange: null as (() => void) | null,
      receiver: { jitterBufferTarget: null } as RTCRtpReceiver,
      closes: 0,
      remote: '',
      addTrack(value: MediaStreamTrack, source: MediaStream) {
        expect(value).toBe(track);
        expect(source).toBe(stream);
        order.push('track');
      },
      createDataChannel(name: string) {
        order.push(name);
      },
      createOffer() {
        order.push('offer');
        return Promise.resolve({ type: 'offer' as const, sdp: 'offer' });
      },
      setLocalDescription() {
        return Promise.resolve();
      },
      setRemoteDescription(value: RTCSessionDescriptionInit) {
        peer.remote = value.sdp!;
        return Promise.resolve();
      },
      getStats() {
        return failStats
          ? Promise.reject(new Error('stats'))
          : (pendingStats ?? Promise.resolve(stats()));
      },
      close() {
        peer.closes++;
      },
    };
    return peer;
  }
  function makeAudio() {
    const audio = {
      autoplay: false,
      muted: false,
      paused: true,
      srcObject: null as MediaStream | null,
      setAttribute(name: string, value: string) {
        expect([name, value]).toEqual(['playsinline', '']);
      },
      play() {
        audio.paused = false;
        return rejectPlay ? Promise.reject(new Error('autoplay')) : Promise.resolve();
      },
      pause() {
        audio.paused = true;
      },
    };
    return audio;
  }
  const environment: RtcEnvironment = {
    peer() {
      const p = makePeer();
      peers.push(p);
      return p as unknown as RTCPeerConnection;
    },
    audio() {
      const a = makeAudio();
      audios.push(a);
      return a as unknown as HTMLAudioElement;
    },
    stream: () => stream,
    scheduler: time.scheduler,
    now: () => now,
  };
  const events = {
    control: (c: AudioControl): void => {
      controls.push(c);
    },
    state: (s: DeviceState) => states.push(s),
    audio() {},
    speech() {},
    error() {
      errors++;
    },
  };
  const rtc = new RtcMedia(welcome, events, environment);
  return {
    rtc,
    peers,
    audios,
    controls,
    states,
    time,
    order,
    stream,
    track,
    environment,
    events,
    get errors() {
      return errors;
    },
    async tick(sound = false, rms = 0.1) {
      now += 100;
      energy += sound ? rms * rms * 0.1 : 0;
      duration += 0.1;
      time.advance(100);
      await settle();
    },
    unsupported() {
      supported = false;
    },
    failStats() {
      failStats = true;
    },
    rejectPlay() {
      rejectPlay = true;
    },
    pendingStats(value: Promise<RTCStatsReport>) {
      pendingStats = value;
    },
    async open() {
      expect(await rtc.offer(stream)).toBe('offer');
      peers.at(-1)!.ontrack?.({ track, streams: [stream], receiver: peers.at(-1)!.receiver });
      await rtc.answer('answer');
    },
  };
}

test('RTC adds the shared processed microphone before the empty channel and uses remote srcObject', async () => {
  const f = rtcFixture();
  await f.open();
  expect(f.order).toEqual(['track', 'oai-events', 'offer']);
  expect(f.audios[0]!.srcObject).toBe(f.stream);
  expect(f.peers[0]!.remote).toBe('answer');
  f.peers[0]!.ontrack?.({ track: { kind: 'video' } as MediaStreamTrack, streams: [] });
  f.peers[0]!.ontrack?.({ track: f.track, streams: [] });
  expect(f.audios[0]!.srcObject).toBe(f.stream);
  f.rtc.closePeer();
  expect(f.time.pending).toBe(0);
  expect(f.audios[0]!.srcObject).toBeNull();
  expect(f.peers[0]!.closes).toBe(1);
});
test('RTC observes remote energy, debounces silence and records codec and jitter without invented render counts', async () => {
  const f = rtcFixture();
  await f.open();
  await f.tick();
  await f.tick(true);
  expect(f.controls.at(-1)).toMatchObject({ type: 'media_output', playing: true, providerGen: 1 });
  await f.tick();
  await f.tick();
  expect(f.controls.filter((c) => c.type === 'media_output')).toHaveLength(1);
  for (let i = 0; i < 4; i++) await f.tick();
  expect(f.controls.at(-2)).toMatchObject({ type: 'media_output', playing: false });
  expect(f.controls.at(-1)).toMatchObject({
    type: 'receipt',
    progress: {
      status: 'uncertain',
      rendered: 0,
      evidence: { attribution: 'unknown', endConfirmed: false },
    },
  });
  expect(f.rtc.position().samplePosition).toBeUndefined();
  expect(f.states[0]).toMatchObject({
    rtcCodec: 'audio/opus',
    rtcJitterMs: 20,
    rtcConcealedSamples: 123,
    rtcConcealmentEvents: 2,
    rtcPacketsLost: 1,
  });
  f.rtc.closePeer();
});
test('RTC local stop mutes synchronously, advances clear epoch, waits for silence and preserves microphone', async () => {
  const f = rtcFixture();
  f.rtc.stop();
  await f.open();
  await f.tick();
  await f.tick(true);
  f.rtc.speech();
  expect(f.audios[0]!.muted).toBe(true);
  expect(f.controls.find((c) => c.type === 'clear')).toMatchObject({
    playbackEpoch: 2,
    reason: 'speech',
    rendered: 0,
    discarded: 0,
  });
  await f.tick(true);
  expect(f.audios[0]!.muted).toBe(true);
  await f.tick();
  await f.tick();
  expect(f.audios[0]!.muted).toBe(true);
  for (let i = 0; i < 4; i++) await f.tick();
  expect(f.audios[0]!.muted).toBe(false);
  f.rtc.speech();
  expect(f.controls.filter((c) => c.type === 'clear')).toHaveLength(1);
  await f.tick(true);
  expect(f.controls.at(-1)).toMatchObject({
    type: 'media_output',
    playing: true,
    playbackEpoch: 2,
  });
  f.rtc.closePeer();
});
test('RTC generation and lease changes close the old peer and discard pending stats', async () => {
  const f = rtcFixture();
  await f.open();
  let resolve!: (value: RTCStatsReport) => void;
  f.pendingStats(
    new Promise((done) => {
      resolve = done;
    }),
  );
  await f.tick();
  f.rtc.configure({ ...welcome, providerGen: 2 });
  resolve(new Map());
  await settle();
  expect(f.peers[0]!.closes).toBe(1);
  expect(f.time.pending).toBe(0);
  f.rtc.configure({ ...welcome, providerGen: 2, clientGen: 2 });
  await f.rtc.offer(f.stream);
  expect(f.peers).toHaveLength(2);
  f.rtc.closePeer();
  await f.rtc.answer('late');
  expect(f.time.pending).toBe(0);
});
test('RTC bounds ICE gathering and cancels pending offers on closure', async () => {
  const f = rtcFixture();
  const waiting = f.rtc.offer(f.stream);
  f.peers[0]!.iceGatheringState = 'gathering';
  await settle();
  expect(f.time.pending).toBe(1);
  f.peers[0]!.iceGatheringState = 'complete';
  f.peers[0]!.onicegatheringstatechange?.();
  expect(await waiting).toBe('offer');
  f.rtc.closePeer();
  const cancelled = f.rtc.offer(f.stream);
  f.peers[1]!.iceGatheringState = 'gathering';
  await settle();
  f.rtc.closePeer();
  expect(await cancelled).toBeUndefined();
  expect(f.time.pending).toBe(0);
  const timeout = f.rtc.offer(f.stream);
  f.peers[2]!.iceGatheringState = 'gathering';
  const result = timeout.catch((error: unknown) => String(error));
  await settle();
  f.time.advance(5000);
  expect(await result).toContain('timed out');
  f.rtc.closePeer();
});
test('RTC fails visibly for autoplay, unavailable energy, stats failures and failed media connection', async () => {
  const f = rtcFixture();
  f.rejectPlay();
  await f.open();
  await settle();
  expect(f.errors).toBe(1);
  f.unsupported();
  await f.tick();
  expect(f.errors).toBe(2);
  f.failStats();
  await f.tick();
  expect(f.errors).toBe(3);
  f.peers[0]!.connectionState = 'failed';
  f.peers[0]!.onconnectionstatechange?.();
  expect(f.errors).toBe(4);
  f.rtc.closePeer();
  expect(f.time.pending).toBe(0);
});
test('RTC platform factories use browser primitives without provider configuration', () => {
  const f = rtcFixture();
  const keys = ['RTCPeerConnection', 'RTCRtpReceiver', 'MediaStream', 'document'];
  const saved = keys.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
  Object.assign(globalThis, {
    RTCRtpReceiver: { getCapabilities: () => ({ codecs: [] }) },
    RTCPeerConnection: class {
      constructor() {
        return {};
      }
    },
    MediaStream: class {
      constructor(tracks: MediaStreamTrack[]) {
        expect(tracks).toEqual([f.track]);
        return f.stream;
      }
    },
    document: {
      createElement(name: string) {
        expect(name).toBe('audio');
        return {};
      },
    },
  });
  try {
    expect(rtcEnvironment.peer()).toBeDefined();
    expect(rtcEnvironment.audioCodecs?.()).toEqual([]);
    Object.assign(globalThis, { RTCRtpReceiver: {} });
    expect(rtcEnvironment.audioCodecs?.()).toEqual([]);
    expect(rtcEnvironment.audio()).toBeDefined();
    expect(rtcEnvironment.stream(f.track)).toBe(f.stream);
    expect(rtcEnvironment.now()).toBeGreaterThan(0);
    rtcEnvironment.scheduler.after(10000, () => {})();
  } finally {
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});

test('RTC sentence pauses shorter than 600 ms remain playing and stationary diagnostics are sampled at most once per second', async () => {
  const f = rtcFixture();
  await f.open();
  for (let i = 0; i < 20; i++) await f.tick();
  expect(f.states).toHaveLength(2);
  const before = f.states.length;
  await f.tick(true);
  expect(f.states).toHaveLength(before + 1);
  for (let i = 0; i < 5; i++) await f.tick();
  expect(f.controls.filter((c) => c.type === 'media_output')).toHaveLength(1);
  await f.tick(true);
  expect(f.controls.filter((c) => c.type === 'media_output')).toHaveLength(1);
  for (let i = 0; i < 6; i++) await f.tick();
  expect(f.controls.at(-2)).toMatchObject({ type: 'media_output', playing: false });
  const last = f.controls.at(-2) as Extract<AudioControl, { type: 'media_output' }>;
  expect(f.states.at(-1)?.time).toBe(last.time);
  f.rtc.closePeer();
});

test('RTC remote energy respects the shared profile RMS floor and silence interval', async () => {
  const f = rtcFixture();
  f.rtc.configure({ ...welcome, player: { outputSilenceRms: 0.0005, outputSilenceMs: 900 } });
  await f.open();
  await f.tick();
  await f.tick(true, 0.0007);
  expect(f.controls.at(-1)).toMatchObject({ type: 'media_output', playing: true });
  for (let i = 0; i < 8; i++) await f.tick();
  expect(f.controls.filter((c) => c.type === 'media_output')).toHaveLength(1);
  await f.tick();
  expect(f.controls.at(-2)).toMatchObject({ type: 'media_output', playing: false });
  f.rtc.closePeer();
});

test('manual RTC stop records its intent without fabricating a false speech stop', async () => {
  const f = rtcFixture();
  await f.open();
  f.rtc.stop();
  expect(f.controls.find((c) => c.type === 'clear')).toMatchObject({ reason: 'manual' });
  f.rtc.closePeer();
});
