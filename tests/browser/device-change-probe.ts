import { BrowserDevice, deviceEnvironment } from '../../apps/web/platform/device';
import { rtcEnvironment } from '../../apps/web/platform/rtc';
import { rtcMeter } from '../../apps/web/platform/rtc-meter';
import { rtcSilence } from '../../apps/web/platform/rtc-silence';
import type { DeviceState } from '../../apps/web/client/ports';

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(check: () => boolean | Promise<boolean>, label: string) {
  const end = performance.now() + 8000;
  while (!(await check()) && performance.now() < end) await wait(50);
  if (!(await check())) throw new Error(label);
}
async function run() {
  const context = new AudioContext({ sampleRate: 24000 });
  const peer = new RTCPeerConnection();
  const remote = new RTCPeerConnection();
  const audio = document.createElement('audio');
  const tracks: MediaStreamTrack[] = [];
  const oscillators: OscillatorNode[] = [];
  const states: DeviceState[] = [];
  const checkpoints: string[] = [];
  let errors = 0;
  let inferences = 0;
  let probability = 0;
  let outputGroup = 'capture';
  let peers = 0;
  let meters = 0;
  const assert = (condition: boolean, label: string) => {
    if (!condition) throw new Error(label);
    checkpoints.push(label);
  };
  const source = () => {
    const oscillator = context.createOscillator();
    oscillator.frequency.value = 300 + oscillators.length * 100;
    const destination = context.createMediaStreamDestination();
    oscillator.connect(destination);
    oscillator.start();
    oscillators.push(oscillator);
    tracks.push(...destination.stream.getTracks());
    for (const track of destination.stream.getAudioTracks()) {
      const settings = track.getSettings.bind(track);
      track.getSettings = () => ({ ...settings(), groupId: 'capture' });
    }
    return destination.stream;
  };
  const device = new BrowserDevice(
    {
      audio() {},
      speech() {},
      state: (state) => states.push(state),
      error() {
        errors++;
      },
    },
    {
      ...deviceEnvironment,
      context: () => context,
      devices: () =>
        Promise.resolve([
          { kind: 'audiooutput', deviceId: 'default', groupId: outputGroup } as MediaDeviceInfo,
        ]),
      microphone: () => Promise.resolve(source()),
      model: () =>
        Promise.resolve({
          probability: () => {
            inferences++;
            return Promise.resolve(probability);
          },
          reset() {},
          close: () => Promise.resolve(),
        }),
      rtc: {
        ...rtcEnvironment,
        peer: () => {
          peers++;
          return peer;
        },
        audio: () => audio,
        silence: () => rtcSilence(context, document.createElement('audio')),
        meter: (stream) => {
          meters++;
          return rtcMeter(context, stream);
        },
      },
    },
  );
  try {
    await device.prepare();
    await device.configure({
      type: 'welcome',
      clientGen: 1,
      providerGen: 1,
      playbackEpoch: 1,
      transport: 'webrtc',
      detector: { implementation: 'silero' },
      player: {},
      earcons: false,
      strings: {},
    });
    const offer = await device.offer();
    await remote.setRemoteDescription({ type: 'offer', sdp: offer! });
    remote.addTrack(source().getAudioTracks()[0]!);
    await remote.setLocalDescription(await remote.createAnswer());
    await until(() => remote.iceGatheringState === 'complete', 'Remote ICE');
    await device.answer(remote.localDescription!.sdp);
    await until(
      () => peer.connectionState === 'connected' && !audio.paused && meters === 1,
      'RTC connected',
    );
    await until(() => inferences > 2, 'Initial Silero frames');
    probability = 0.55; // Suspicion ducks output without confirmed speech or a stop.
    await until(() => audio.volume < 0.9, 'Ducking active before device switch');
    const initial = peer.getSenders()[0]!.track!;
    const epoch = (await device.position())!.playbackEpoch;
    outputGroup = 'headphones';
    navigator.mediaDevices.dispatchEvent(new Event('devicechange'));
    await until(
      () => states.some((s) => s.deviceChangeReason === 'devicechange'),
      'Device event recovered',
    );
    await until(() => audio.volume === 1, 'Separated device groups remove running duck');
    assert(audio.volume === 1, 'Separated groups suppress suspicion ducking');
    assert(
      states.some((s) => s.duckingDeviceReason === 'different_group' && s.duckingAllowed === false),
      'Separated group diagnostic',
    );
    const replaced = peer.getSenders()[0]!.track!;
    assert(
      initial !== replaced && initial.readyState === 'ended',
      'Sender replaced and old capture released',
    );
    const before = inferences;
    await until(() => inferences > before + 2, 'Silero frames after replacement');
    assert(inferences > before + 2, 'New capture feeds Silero through native worklet');
    outputGroup = 'capture';
    replaced.stop();
    replaced.dispatchEvent(new Event('ended'));
    await until(
      () => states.some((s) => s.deviceChangeReason === 'track_ended'),
      'Ended track recovered',
    );
    assert(peer.getSenders()[0]!.track !== replaced, 'Ended track replaced');
    await until(() => audio.volume < 0.9, 'Shared groups duck after switch');
    assert(audio.volume < 0.9, 'Shared groups enable ongoing suspicion');
    outputGroup = '';
    await context.suspend();
    await context.resume();
    await until(
      () => states.some((s) => s.deviceChangeReason === 'context_resumed'),
      'Resume recovered',
    );
    assert(peers === 1 && peer.signalingState === 'stable', 'Same peer and negotiation throughout');
    assert((await device.position())!.playbackEpoch === epoch, 'Playback epoch retained');
    assert(meters === 1 && !audio.paused, 'Same remote meter and active output');
    assert(audio.volume < 0.9 && !audio.muted, 'Unknown groups retain ducking');
    assert(
      states.some((s) => s.duckingDeviceReason === 'unknown' && s.duckingAllowed),
      'Unknown group diagnostic',
    );
    const received = async () => {
      const stats = await remote.getStats();
      let packets = 0;
      stats.forEach((row: RTCInboundRtpStreamStats) => {
        if (row.type === 'inbound-rtp') packets += row.packetsReceived ?? 0;
      });
      return packets;
    };
    const packets = await received();
    await until(async () => (await received()) > packets + 5, 'New RTP after final replacement');
    assert((await received()) > packets + 5, 'Remote receives new RTP after final replacement');
    assert(errors === 0, 'No fatal device error');
    outputGroup = 'headphones';
    navigator.mediaDevices.dispatchEvent(new Event('devicechange'));
    await until(
      () => states.at(-1)?.duckingAllowed === false || audio.volume === 1,
      'Separated output restored',
    );
    await until(() => audio.volume === 1, 'No suspicion attenuation');
    probability = 0.9;
    await until(() => audio.muted, 'Confirmed speech still stops separated output');
    assert(audio.muted, 'Confirmed speech stops with ducking disabled');
    await device.close();
    assert(
      tracks.filter((track) => track !== tracks[1]).every((track) => track.readyState === 'ended'),
      'Capture tracks closed',
    );
    document.querySelector('pre')!.textContent = JSON.stringify(
      {
        outcome: 'PASS',
        checkpoints,
        states: states.filter((s) => s.deviceChangeReason),
        inferences,
        peers,
        meters,
        errors,
        userAgent: navigator.userAgent,
      },
      null,
      2,
    );
  } catch (error) {
    document.querySelector('pre')!.textContent = JSON.stringify(
      { outcome: 'FAIL', reason: String(error), checkpoints, errors, states },
      null,
      2,
    );
  } finally {
    await device.close();
    peer.close();
    remote.close();
    tracks.forEach((track) => track.stop());
    oscillators.forEach((oscillator) => oscillator.stop());
  }
}
document.querySelector('button')!.addEventListener(
  'click',
  () => {
    void run();
  },
  { once: true },
);
