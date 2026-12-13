import { expect, test } from 'bun:test';
import type { AudioControl, AudioWelcome } from '@ovh/core/contracts';
import type { DeviceState } from '../../apps/web/client/ports';
import { RtcMedia, rtcEnvironment } from '../../apps/web/platform/rtc';
import { candidateKinds, selectedPair } from '../../apps/web/platform/rtc-startup';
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
test('startup summarizes candidate kinds and the selected transport without logging addresses', () => {
  const sdp = [
    'a=candidate:1 1 UDP 1 host.test 111 typ host',
    'a=candidate:2 1 UDP 1 relay.test 222 typ relay',
    'a=candidate:3 1 UDP 1 stun.test 333 typ srflx',
    'a=candidate:4 1 UDP 1 other.test 444 typ prflx',
    'a=candidate:5 1 UDP 1 other.test 444 typ other',
    'a=candidate:6 1 UDP 1 other.test 444 typ host',
  ].join('\r\n');
  expect(candidateKinds(sdp)).toEqual(['host', 'relay', 'srflx', 'prflx']);
  const rows = new Map<string, object>([
    ['transport', { type: 'transport', selectedCandidatePairId: 'chosen' }],
    ['chosen', { localCandidateId: 'local', remoteCandidateId: 'remote' }],
    ['local', { candidateType: 'relay', protocol: 'udp', relayProtocol: 'tls', address: 'hidden' }],
    ['remote', { candidateType: 'host', protocol: 'tcp', relayProtocol: 'unknown' }],
  ]);
  const stats: RTCStatsReport = rows;
  expect(selectedPair(stats)).toEqual({
    local: { kind: 'relay', protocol: 'udp', relayProtocol: 'tls' },
    remote: { kind: 'host', protocol: 'tcp' },
  });
  rows.set('remote', { candidateType: 'srflx' });
  expect(selectedPair(stats)?.remote).toEqual({ kind: 'srflx' });
  rows.delete('remote');
  expect(selectedPair(stats)).toBeUndefined();
  rows.delete('chosen');
  expect(selectedPair(stats)).toBeUndefined();
});
export function rtcFixture(source?: MediaStream) {
  const time = virtualTime();
  const order: string[] = [];
  const controls: AudioControl[] = [];
  const states: DeviceState[] = [];
  const startup: string[] = [];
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
      iceConnectionState: 'new',
      connectionState: 'new',
      onicecandidate: null as RTCPeerConnection['onicecandidate'],
      oniceconnectionstatechange: null as (() => void) | null,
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
    startup: (phase: string) => startup.push(phase),
    mediaReady: () => startup.push('media_ready'),
    audio() {},
    speech() {},
    error() {
      errors++;
    },
  };
  const rtc = new RtcMedia(welcome, events, environment);
  return {
    startup,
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
test('ICE alone is observed separately from media readiness', async () => {
  const f = rtcFixture();
  await f.open();
  const peer = f.peers[0]!;
  peer.onicecandidate?.call(
    peer as unknown as RTCPeerConnection,
    { candidate: { candidate: 'candidate' } } as RTCPeerConnectionIceEvent,
  );
  peer.iceConnectionState = 'connected';
  peer.oniceconnectionstatechange?.();
  expect(f.rtc.connected()).toBe(false);
  expect(f.startup).toContain('ice_first_candidate');
  expect(f.startup).toContain('ice_connected');
  expect(f.startup).not.toContain('media_ready');
  peer.connectionState = 'connected';
  peer.onconnectionstatechange?.();
  expect(f.rtc.connected()).toBe(true);
  expect(f.startup.slice(-2)).toEqual(['peer_connected', 'media_ready']);
  f.rtc.closePeer();
});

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
test('RTC observes remote PCM, debounces silence and records codec and jitter without invented render counts', async () => {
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
test('RTC interruption stays muted through a gap and delayed old audio while the user speaks', async () => {
  const f = rtcFixture();
  await f.open();
  await f.tick();
  await f.tick(true);
  f.rtc.speech();
  // Stop control is immediate; only the final 15 ms fade locally.
  expect(f.controls.find((c) => c.type === 'clear')).toBeDefined();
  f.time.advance(15);
  expect(f.audios[0]!.muted).toBe(true);
  expect(f.controls.find((c) => c.type === 'clear')).toMatchObject({
    playbackEpoch: 2,
    reason: 'speech',
    rendered: 0,
    discarded: 0,
  });
  for (let i = 0; i < 10; i++) await f.tick();
  await f.tick(true);
  expect(f.audios[0]!.muted).toBe(true);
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

test('false stop and missing provider confirmation have bounded recovery without a remote gap', async () => {
  const f = rtcFixture();
  await f.open();
  await f.tick(true);
  f.rtc.speech();
  // The provider continues the same answer. No fresh user transcript arrives.
  for (let i = 0; i < 8; i++) await f.tick(true);
  f.rtc.speech(false);
  f.time.advance(399);
  expect(f.audios[0]!.muted).toBe(true);
  f.time.advance(1);
  expect(f.audios[0]!.muted).toBe(false);
  f.time.advance(40);
  expect(f.audios[0]!.volume).toBe(1);
  await f.tick(true);
  expect(f.controls.filter((c) => c.type === 'media_output').at(-1)?.playing).toBe(true);
  expect(f.controls.filter((c) => c.type === 'interruption_released')).toEqual([
    { type: 'interruption_released', clientGen: 1, providerGen: 1, playbackEpoch: 2 },
  ]);
  f.rtc.closePeer();
});

test('sustained speech without a provider transcript never reports a false-stop release', async () => {
  const f = rtcFixture();
  await f.open();
  await f.tick(true);
  f.rtc.speech();
  for (let i = 0; i < 5; i++) f.rtc.probability(0.9);
  f.rtc.speech(false);
  f.time.advance(400);
  expect(f.audios[0]!.muted).toBe(false);
  expect(f.controls.filter((c) => c.type === 'interruption_released')).toEqual([]);
  f.rtc.closePeer();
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
  f.time.advance(15);
  f.rtc.allowDucking(true);
  f.rtc.allowDucking(false);
  f.time.advance(100);
  expect(f.audios[0]!.muted).toBe(true);
  expect(f.audios[0]!.volume).toBe(0);
  f.rtc.closePeer();
});
