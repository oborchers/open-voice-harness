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
export function rtcFixture(source?: MediaStream, resumeOnTap = false) {
  const time = virtualTime();
  const order: string[] = [];
  const controls: AudioControl[] = [];
  const states: DeviceState[] = [];
  let errors = 0;
  const began = Date.parse(time.clock.now());
  const now = () => Date.parse(time.clock.now()) - began + 100;
  let energy = 0;
  let duration = 0;
  let level = 0;
  let erle: number | undefined;
  let rejectMeter = false;
  let frozenEnergy = false;
  let metersClosed = 0;
  let failStats = false;
  let rejectPlay = false;
  let pendingStats: Promise<RTCStatsReport> | undefined;
  const graphGain = { value: 0 };
  let fixedElementVolume = false;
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
          totalAudioEnergy: energy,
          totalSamplesDuration: duration,
          codecId: 'codec',
          jitter: 0.02,
          totalSamplesReceived: Math.round(duration * 48000),
          jitterBufferEmittedCount: Math.round(duration * 48000),
          concealedSamples: 123,
          concealmentEvents: 2,
          packetsLost: 1,
        },
      ],
      ['codec', { type: 'codec', mimeType: 'audio/opus' }],
      [
        'source',
        { id: 'source', type: 'media-source', kind: 'audio', echoReturnLossEnhancement: erle },
      ],
      ['video', { type: 'inbound-rtp', kind: 'video' }],
    ]) as unknown as RTCStatsReport;
  }
  function makePeer() {
    const sender = {
      track,
      replaceTrack(value: MediaStreamTrack) {
        sender.track = value;
        return Promise.resolve();
      },
    };
    const peer = {
      sender,
      getSenders: () => [sender],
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
      volume: 1,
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
    if (fixedElementVolume) Object.defineProperty(audio, 'volume', { get: () => 1, set() {} });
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
    meter() {
      if (rejectMeter) throw new Error('meter');
      return {
        rms: () => level,
        playback: () => graphGain as AudioParam,
        close() {
          metersClosed++;
        },
      };
    },
    stream: () => stream,
    scheduler: time.scheduler,
    now,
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
  const rtc = new RtcMedia(welcome, events, environment, resumeOnTap);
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
    addReceiverAudio(ms: number) {
      duration += ms / 1000;
    },
    graphGain,
    fixedElementVolume() {
      fixedElementVolume = true;
    },
    get metersClosed() {
      return metersClosed;
    },
    get errors() {
      return errors;
    },
    async tick(sound = false, rms = 0.1) {
      level = sound ? rms : 0;
      energy += sound && !frozenEnergy ? rms * rms * 0.1 : 0;
      duration += 0.1;
      time.advance(100);
      await settle();
    },
    erle(value: number | undefined) {
      erle = value;
    },
    freezeEnergy() {
      frozenEnergy = true;
    },
    rejectMeter() {
      rejectMeter = true;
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
  expect(f.metersClosed).toBe(2);
});
test('RTC observes remote PCM and reports receiver samples without a source cursor', async () => {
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
      received: 38400,
      rendered: 38400,
      discarded: 0,
      evidence: { attribution: 'unknown', endConfirmed: false, rtcSamples: true },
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
test('recorded local speech without user transcript ducks RTC without clearing the response', async () => {
  const f = rtcFixture();
  await f.open();
  await f.tick(true);
  const epoch = f.rtc.position().playbackEpoch;
  // Replay the local onset and end, 992 ms apart in the recorded call.
  f.rtc.suspect(true);
  f.rtc.speech();
  for (let i = 0; i < 10; i++) await f.tick(true);
  f.rtc.suspect(false);
  f.rtc.speech(false);
  for (let i = 0; i < 14; i++) await f.tick(true);
  expect(f.controls.filter((c) => c.type === 'clear')).toHaveLength(0);
  expect(f.controls.filter((c) => c.type === 'media_output').map((c) => c.playing)).toEqual([true]);
  expect(f.rtc.position()).toMatchObject({ playbackEpoch: epoch, discarded: 0 });
  expect(f.audios[0]).toMatchObject({ muted: false, volume: 1 });
  f.rtc.closePeer();
});
test('RTC interruption stays muted through a gap and delayed old audio while the user speaks', async () => {
  const f = rtcFixture();
  await f.open();
  await f.tick();
  await f.tick(true);
  f.rtc.speech();
  expect(f.controls.find((c) => c.type === 'clear')).toBeUndefined();
  f.rtc.confirmUser();
  // Stop control is immediate; only the final 15 ms fade locally.
  expect(f.controls.find((c) => c.type === 'clear')).toBeDefined();
  f.time.advance(15);
  expect(f.audios[0]!.muted).toBe(true);
  expect(f.controls.find((c) => c.type === 'clear')).toMatchObject({
    playbackEpoch: 2,
    reason: 'speech',
    rendered: 9600,
    discarded: 0,
    speechEvidence: 'transcript',
  });
  for (let i = 0; i < 10; i++) await f.tick();
  await f.tick(true);
  expect(f.audios[0]!.muted).toBe(true);
  expect(f.rtc.position()).toMatchObject({ received: 62400, rendered: 9600, discarded: 52800 });
  expect(f.controls.filter((c) => c.type === 'receipt').at(-1)?.progress.discarded).toBeGreaterThan(
    0,
  );
  expect(f.controls.filter((c) => c.type === 'media_output').at(-1)).toMatchObject({
    playing: false,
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
test('RTC waits for slow ICE gathering and cancels pending offers on closure', async () => {
  const f = rtcFixture();
  const waiting = f.rtc.offer(f.stream);
  f.peers[0]!.iceGatheringState = 'gathering';
  await settle();
  expect(f.time.pending).toBe(0);
  f.time.advance(20000);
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
});
test('RTC distinguishes a failed peer needing recovery from device failures', async () => {
  const f = rtcFixture();
  f.rejectPlay();
  await f.open();
  await settle();
  expect(f.errors).toBe(1);
  f.rejectMeter();
  f.peers[0]!.ontrack?.({ track: f.track, streams: [] });
  expect(f.errors).toBe(2);
  f.failStats();
  await f.tick();
  expect(f.errors).toBe(3);
  f.peers[0]!.connectionState = 'failed';
  f.peers[0]!.onconnectionstatechange?.();
  expect(f.errors).toBe(3);
  expect(f.controls.at(-1)).toMatchObject({ type: 'webrtc_failed' });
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
      hidden: false,
    },
  });
  try {
    expect(rtcEnvironment.peer()).toBeDefined();
    expect(rtcEnvironment.audioCodecs?.()).toEqual([]);
    Object.assign(globalThis, { RTCRtpReceiver: {} });
    expect(rtcEnvironment.audioCodecs?.()).toEqual([]);
    expect(rtcEnvironment.audio()).toBeDefined();
    expect(rtcEnvironment.hidden?.()).toBe(false);
    Object.assign(document, { hidden: true });
    expect(rtcEnvironment.hidden?.()).toBe(true);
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

test('RTC remote PCM respects the shared profile RMS floor and silence interval', async () => {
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

test('provider-confirmed interruption releases continuous new output at local speech end', async () => {
  const f = rtcFixture();
  await f.open();
  await f.tick(true);
  f.rtc.speech();
  f.rtc.confirmUser();
  // Old output remains fenced for the whole user turn, even without remote gaps.
  for (let i = 0; i < 30; i++) await f.tick(true);
  expect(f.audios[0]!.muted).toBe(true);
  f.rtc.speech(false);
  f.time.advance(399);
  expect(f.audios[0]!.muted).toBe(true);
  f.time.advance(1);
  expect(f.audios[0]!.muted).toBe(false);
  expect(f.audios[0]!.volume).toBe(0);
  f.time.advance(20);
  expect(f.audios[0]!.volume).toBe(0.5);
  await f.tick(true);
  expect(f.audios[0]!.volume).toBe(1);
  expect(f.controls.filter((c) => c.type === 'media_output').at(-1)).toMatchObject({
    playing: true,
    playbackEpoch: 2,
  });
  f.rtc.closePeer();
});

test('a late transcript confirms short speech once, while an expired candidate does not clear', async () => {
  const f = rtcFixture();
  await f.open();
  await f.tick(true);
  f.rtc.speech();
  f.rtc.speech(false);
  for (let i = 0; i < 13; i++) await f.tick(true);
  f.rtc.confirmUser();
  expect(f.controls.filter((c) => c.type === 'clear')).toHaveLength(0);
  f.rtc.speech();
  f.rtc.speech(false);
  await f.tick(true);
  f.rtc.confirmUser();
  f.time.advance(15);
  expect(f.audios[0]!.muted).toBe(true);
  for (let i = 0; i < 5; i++) await f.tick(true);
  expect(f.audios[0]!.muted).toBe(false);
  f.rtc.confirmUser();
  expect(f.controls.filter((c) => c.type === 'clear')).toHaveLength(1);
  f.rtc.closePeer();
});

test('continuous local speech stops RTC after 2500 ms when no provider transcript arrives', async () => {
  const f = rtcFixture();
  await f.open();
  await f.tick(true);
  f.rtc.speech();
  for (let i = 0; i < 24; i++) await f.tick(true);
  f.time.advance(99);
  expect(f.controls.filter((c) => c.type === 'clear')).toHaveLength(0);
  f.time.advance(1);
  expect(f.controls.find((c) => c.type === 'clear')).toMatchObject({
    reason: 'speech',
    speechEvidence: 'sustained',
  });
  f.time.advance(15);
  expect(f.audios[0]!.muted).toBe(true);
  f.rtc.closePeer();
});

test('mobile echo warm-up allows a transcript stop and blocks the local fallback', async () => {
  const f = rtcFixture(undefined, true);
  await f.open();
  await f.tick(true);
  f.rtc.speech();
  for (let i = 0; i < 26; i++) await f.tick(true);
  expect(f.controls.filter((c) => c.type === 'clear')).toHaveLength(0);
  f.rtc.confirmUser();
  expect(f.controls.find((c) => c.type === 'clear')).toMatchObject({
    speechEvidence: 'transcript',
  });
  f.rtc.closePeer();
});

test('none restores an immediate local speech stop', async () => {
  const f = rtcFixture(undefined, true);
  f.rtc.configure({ ...welcome, player: { stopConfirmation: 'none' } });
  await f.open();
  await f.tick(true);
  f.rtc.speech();
  expect(f.controls.find((c) => c.type === 'clear')).toMatchObject({ speechEvidence: 'local' });
  f.rtc.closePeer();
});

test('release and close report the final mute interval between periodic samples', async () => {
  const f = rtcFixture();
  f.rtc.configure({ ...welcome, player: { rtcSpeechEndReleaseMs: 20 } });
  await f.open();
  await f.tick(true);
  f.rtc.speech();
  f.rtc.confirmUser();
  f.rtc.speech(false);
  f.addReceiverAudio(20);
  f.time.advance(20);
  await settle();
  const receipts = () => f.controls.filter((c) => c.type === 'receipt');
  expect(receipts().at(-1)?.progress.discarded).toBe(960);
  f.rtc.stop();
  f.addReceiverAudio(30);
  f.time.advance(30);
  f.rtc.closePeer();
  await settle();
  expect(receipts().at(-1)?.progress).toMatchObject({ discarded: 2400, received: 7200 });
});

test('RTC renewed speech invalidates an armed gap and manual stop also waits for a new onset', async () => {
  const f = rtcFixture();
  await f.open();
  await f.tick();
  f.rtc.stop();
  for (let i = 0; i < 8; i++) await f.tick();
  expect(f.audios[0]!.muted).toBe(true);
  f.rtc.speech();
  await f.tick(true);
  expect(f.audios[0]!.muted).toBe(true);
  f.rtc.speech(false);
  for (let i = 0; i < 8; i++) await f.tick();
  await f.tick(true);
  expect(f.audios[0]!.muted).toBe(false);
  f.rtc.closePeer();
});

test('RTC ordinary speech does not clear playback or swallow a response 300 ms after speech end', async () => {
  const f = rtcFixture();
  await f.open();
  await f.tick();
  f.rtc.speech();
  for (let i = 0; i < 5; i++) await f.tick();
  f.rtc.speech(false);
  await f.tick();
  await f.tick();
  await f.tick(true);
  expect(f.audios[0]!.muted).toBe(false);
  expect(f.controls.filter((c) => c.type === 'clear')).toHaveLength(0);
  expect(f.controls.filter((c) => c.type === 'media_output').at(-1)).toMatchObject({
    playing: true,
    playbackEpoch: 1,
  });
  f.rtc.closePeer();
});

test('RTC still interrupts playback during the silence hold after the last sound', async () => {
  const f = rtcFixture();
  await f.open();
  await f.tick(true);
  for (let i = 0; i < 3; i++) await f.tick();
  f.rtc.speech();
  expect(f.controls.find((c) => c.type === 'clear')).toBeUndefined();
  f.rtc.confirmUser();
  // Stop control is immediate; only the final 15 ms fade locally.
  expect(f.controls.find((c) => c.type === 'clear')).toBeDefined();
  f.time.advance(15);
  expect(f.audios[0]!.muted).toBe(true);
  expect(f.controls.find((c) => c.type === 'clear')).toMatchObject({
    reason: 'speech',
    playbackEpoch: 2,
  });
  f.rtc.closePeer();
});

test('RTC swaps only the audio sender and resets a supported sink without resetting the meter or stopped state', async () => {
  const f = rtcFixture();
  const next = { kind: 'audio' } as MediaStreamTrack;
  const stream = { getAudioTracks: () => [next] } as unknown as MediaStream;
  await f.rtc.replaceMicrophone(stream);
  await f.rtc.defaultOutput();
  await f.open();
  let sink = 'unset';
  Object.assign(f.audios[0]!, {
    setSinkId: (id: string) => {
      sink = id;
      return Promise.resolve();
    },
  });
  f.rtc.stop();
  f.time.advance(15);
  const epoch = f.rtc.position().playbackEpoch;
  await f.rtc.replaceMicrophone(stream);
  await f.rtc.defaultOutput();
  expect(sink).toBe('');
  expect(f.peers[0]!.sender.track).toBe(next);
  expect(f.rtc.position().playbackEpoch).toBe(epoch);
  expect(f.audios[0]!.muted).toBe(true);
  expect(f.metersClosed).toBe(0);
  expect(f.peers).toHaveLength(1);
  f.rtc.closePeer();
});

test('RTC rejects missing or incompatible senders without opening another peer', async () => {
  const f = rtcFixture();
  await f.open();
  const missing = { getAudioTracks: () => [] } as unknown as MediaStream;
  expect(f.rtc.replaceMicrophone(missing)).rejects.toThrow('Missing RTC microphone sender');
  const sender = f.peers[0]!.sender;
  sender.track = { kind: 'video' } as MediaStreamTrack;
  expect(f.rtc.replaceMicrophone(f.stream)).rejects.toThrow('Missing RTC microphone sender');
  sender.track = f.track;
  sender.replaceTrack = () => Promise.reject(new Error('incompatible capture'));
  expect(f.rtc.replaceMicrophone(f.stream)).rejects.toThrow('incompatible capture');
  expect(f.peers).toHaveLength(1);
  f.rtc.closePeer();
});

test('RTC suspicion retains playback and meter activity while getStats ERLE controls duck depth', async () => {
  const f = rtcFixture();
  await f.open();
  f.erle(0);
  await f.tick(true);
  f.rtc.suspect(true);
  await f.tick(true);
  expect(f.audios[0]!.volume).toBeCloseTo(0.0995268);
  expect(f.audios[0]!.muted).toBe(false);
  expect(f.controls.filter((c) => c.type === 'clear')).toHaveLength(0);
  expect(f.controls.filter((c) => c.type === 'media_output').at(-1)?.playing).toBe(true);
  f.rtc.suspect(false);
  for (let i = 0; i < 18; i++) await f.tick(true);
  expect(f.audios[0]!.volume).toBe(1);
  expect(f.rtc.position().playbackEpoch).toBe(1);
  f.rtc.suspect(true);
  await f.tick(true);
  f.rtc.speech();
  f.rtc.confirmUser();
  expect(f.controls.filter((c) => c.type === 'media_output').at(-1)?.playing).toBe(false);
  f.time.advance(15);
  expect(f.audios[0]!.muted).toBe(true);
  f.rtc.suspect(false);
  f.rtc.confirmUser();
  for (let i = 0; i < 20; i++) await f.tick(true);
  expect(f.audios[0]!.muted).toBe(true);
  expect(f.audios[0]!.volume).toBe(0);
  f.rtc.closePeer();
  expect(f.time.pending).toBe(0);
});

test('microphone replacement ends a held speech interruption without releasing manual stops', async () => {
  const f = rtcFixture();
  await f.open();
  await f.tick(true);
  f.rtc.speech();
  f.rtc.confirmUser();
  await f.tick(true);
  expect(f.audios[0]!.muted).toBe(true);
  await f.rtc.replaceMicrophone(f.stream);
  f.time.advance(400);
  expect(f.audios[0]!.muted).toBe(false);
  f.time.advance(40);
  expect(f.audios[0]!.volume).toBe(1);
  f.rtc.stop();
  f.time.advance(15);
  await f.rtc.replaceMicrophone(f.stream);
  f.time.advance(1400);
  expect(f.audios[0]!.muted).toBe(true);
  f.rtc.closePeer();
});

test('device policy clears RTC attenuation and cannot release a confirmed stop', async () => {
  const f = rtcFixture();
  f.rtc.allowDucking(false);
  await f.open();
  await f.tick(true);
  f.rtc.suspect(true);
  await f.tick(true);
  expect(f.audios[0]!.volume).toBe(1);
  f.rtc.allowDucking(true);
  f.rtc.suspect(false);
  f.rtc.suspect(true);
  await f.tick(true);
  expect(f.audios[0]!.volume).toBeLessThan(1);
  f.rtc.allowDucking(false);
  await f.tick(true);
  expect(f.audios[0]!.volume).toBe(1);
  f.rtc.speech();
  f.rtc.confirmUser();
  f.time.advance(15);
  f.rtc.allowDucking(true);
  f.rtc.allowDucking(false);
  f.time.advance(100);
  expect(f.audios[0]!.muted).toBe(true);
  expect(f.audios[0]!.volume).toBe(0);
  f.rtc.closePeer();
});

test('RTC uses upstream Web Audio gain when the browser ignores element volume', async () => {
  const f = rtcFixture();
  f.fixedElementVolume();
  await f.open();
  expect(f.audios[0]).toMatchObject({ muted: true, volume: 1 });
  expect(f.graphGain.value).toBe(1);
  await f.tick(true);
  f.rtc.suspect(true);
  await f.tick(true);
  expect(f.graphGain.value).toBe(0.25);
  expect(f.controls.filter((c) => c.type === 'media_output').at(-1)?.playing).toBe(true);
  expect(f.rtc.position().discarded).toBe(0);
  f.rtc.speech();
  f.rtc.confirmUser();
  await f.tick(true);
  expect(f.graphGain.value).toBe(0);
  expect(f.rtc.position().discarded).toBeGreaterThan(0);
  f.rtc.speech(false);
  f.time.advance(440);
  expect(f.graphGain.value).toBe(1);
  expect(f.audios[0]!.muted).toBe(true);
  f.rtc.closePeer();
});
