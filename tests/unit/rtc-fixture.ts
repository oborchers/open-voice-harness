import { expect } from 'bun:test';
import type { AudioControl, AudioWelcome } from '@ovh/core/contracts';
import type { DeviceState } from '../../apps/web/client/ports';
import { RtcMedia } from '../../apps/web/platform/rtc';
import type { RtcEnvironment } from '../../apps/web/platform/rtc';
import { virtualTime } from './time';
import { webkitAudio } from '../fixtures/webkit-audio';

export const settleRtc = async () => {
  for (let i = 0; i < 30; i++) await Promise.resolve();
};
export const rtcWelcome: AudioWelcome = {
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
export function fakeDataChannel() {
  const channel = {
    readyState: 'open' as RTCDataChannelState,
    binaryType: 'blob' as BinaryType,
    sent: [] as string[],
    onmessage: null as ((event: MessageEvent<string | ArrayBuffer>) => void) | null,
    onclose: null as (() => void) | null,
    send(data: string) {
      channel.sent.push(data);
    },
    receive(data: string | ArrayBuffer) {
      channel.onmessage?.({ data } as MessageEvent<string | ArrayBuffer>);
    },
  };
  return channel;
}
export function rtcFixture(source?: MediaStream, resumeOnTap = false) {
  const time = virtualTime();
  const phone = webkitAudio();
  const order: string[] = [];
  const controls: AudioControl[] = [];
  const states: DeviceState[] = [];
  const startup: string[] = [];
  let errors = 0;
  const began = Date.parse(time.clock.now());
  const now = () => Date.parse(time.clock.now()) - began + 100;
  let energy = 0;
  let discardedPackets = 0;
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
  const silences: { plays: number; closed: number }[] = [];
  // The page captures before a call connects, which lets it play without a tap.
  const stream = source ?? phone.grant();
  const track = stream.getAudioTracks()[0]!;
  if (source) phone.adopt(track);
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
          packetsReceived: Math.round(duration * 50),
          packetsDiscarded: discardedPackets,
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
      channel: undefined as ReturnType<typeof fakeDataChannel> | undefined,
      ondatachannel: null as ((event: RTCDataChannelEvent) => void) | null,
      createDataChannel(name: string) {
        order.push(name);
        peer.channel = fakeDataChannel();
        return peer.channel as unknown as RTCDataChannel;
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
    const element = phone.element();
    const play = element.play;
    const audio = Object.assign(element, {
      setAttribute(name: string, value: string) {
        expect([name, value]).toEqual(['playsinline', '']);
      },
      play() {
        if (!rejectPlay) return play();
        // A failure that is no refusal by the phone.
        audio.paused = false;
        return Promise.reject(new Error('autoplay'));
      },
    });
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
    silence() {
      const silence = { plays: 1, closed: 0 };
      silences.push(silence);
      return {
        resume() {
          silence.plays++;
        },
        close() {
          silence.closed++;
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
  const rtc = new RtcMedia(rtcWelcome, events, environment, { resumeOnTap });
  return {
    startup,
    phone,
    rtc,
    peers,
    audios,
    silences,
    controls,
    states,
    time,
    order,
    stream,
    track,
    environment,
    events,
    discardPackets(count: number) {
      discardedPackets += count;
    },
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
      await settleRtc();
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
