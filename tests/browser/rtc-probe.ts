import type { AudioControl, AudioWelcome } from '@ovh/core/contracts';
import type { DeviceState } from '../../apps/web/client/ports';
import { RtcMedia, rtcEnvironment } from '../../apps/web/platform/rtc';
import { rtcMeter } from '../../apps/web/platform/rtc-meter';
import { rtcSilence } from '../../apps/web/platform/rtc-silence';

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
const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const report = document.querySelector('pre')!;
const checkpoints: string[] = [];
function assert(value: unknown, name: string) {
  if (!value) throw new Error(name);
  checkpoints.push(name);
}
async function until(predicate: () => unknown, name: string, timeout = 2500) {
  const end = performance.now() + timeout;
  while (!predicate() && performance.now() < end) await wait(40);
  assert(predicate(), name);
}
async function run() {
  const context = new AudioContext();
  const local = new RTCPeerConnection();
  const remote = new RTCPeerConnection();
  const element = document.createElement('audio');
  const controls: AudioControl[] = [];
  const states: DeviceState[] = [];
  const order: string[] = [];
  let errors = 0;
  let calls = 0;
  const observations: object[] = [];
  const localAdd = local.addTrack.bind(local);
  local.addTrack = (...args) => {
    order.push('track');
    return localAdd(...args);
  };
  const localChannel = local.createDataChannel.bind(local);
  local.createDataChannel = (...args) => {
    order.push(args[0]);
    return localChannel(...args);
  };
  const localOffer = local.createOffer.bind(local);
  local.createOffer = new Proxy(localOffer, {
    apply(target, receiver, args) {
      order.push('offer');
      return Reflect.apply(target, receiver, args) as unknown;
    },
  });
  const localStats = local.getStats.bind(local);
  local.getStats = (...args) => {
    calls++;
    return localStats(...args).then((stats) => {
      stats.forEach((row: RTCInboundRtpStreamStats) => {
        if (row.type === 'inbound-rtp' && row.kind === 'audio')
          observations.push({
            time: performance.now(),
            energy: row.totalAudioEnergy,
            duration: row.totalSamplesDuration,
            muted: element.muted,
          });
      });
      return stats;
    });
  };
  const media = new RtcMedia(
    welcome,
    {
      control: (event) => controls.push(event),
      state: (state) => states.push(state),
      error: () => {
        errors++;
      },
      audio: () => {},
      speech: () => {},
    },
    {
      ...rtcEnvironment,
      peer: () => local,
      audio: () => element,
      meter: (stream) => rtcMeter(context, stream),
      silence: () => rtcSilence(context, document.createElement('audio')),
    },
  );
  const latest = () => controls.filter((c) => c.type === 'media_output').at(-1)?.playing;
  const sound = context.createOscillator();
  const gain = context.createGain();
  const output = context.createMediaStreamDestination();
  sound.connect(gain).connect(output);
  gain.gain.value = 0.3;
  sound.start();
  const mic = context.createOscillator();
  const micDestination = context.createMediaStreamDestination();
  mic.frequency.value = 200;
  mic.connect(micDestination);
  mic.start();
  let remoteTrack: MediaStreamTrack | undefined;
  let remoteChannel: RTCDataChannel | undefined;
  remote.ontrack = ({ track }) => {
    remoteTrack = track;
  };
  remote.ondatachannel = ({ channel }) => {
    remoteChannel = channel;
  };
  const alarm = setTimeout(() => {
    media.closePeer();
    remote.close();
    void context.close();
  }, 18000);
  try {
    await context.resume();
    const offer = await media.offer(micDestination.stream);
    assert(
      offer && order.join(',') === 'track,oai-events,offer',
      'Native addTrack, data channel, offer order',
    );
    await remote.setRemoteDescription({ type: 'offer', sdp: offer! });
    remote.addTrack(output.stream.getAudioTracks()[0]!, output.stream);
    await remote.setLocalDescription(await remote.createAnswer());
    await until(() => remote.iceGatheringState === 'complete', 'Answer ICE completed', 5000);
    await media.answer(remote.localDescription!.sdp);
    await until(
      () => local.connectionState === 'connected' && remote.connectionState === 'connected',
      'Both native peers connected',
    );
    await until(
      () => remoteTrack?.kind === 'audio' && remoteChannel?.label === 'oai-events',
      'Actual remote microphone track and data channel',
    );
    await until(
      () =>
        element.srcObject instanceof MediaStream &&
        element.srcObject.getAudioTracks().length === 1 &&
        !element.paused,
      'Actual remote audio srcObject and playback',
    );
    await until(
      () => states.some((s) => s.rtcCodec === 'audio/opus') && latest() === true,
      'Real Opus counters and media_output true',
    );
    gain.gain.value = 0;
    await until(() => latest() === false, 'Remote silence emits media_output false');
    gain.gain.value = 0.3;
    await until(() => latest() === true, 'Remote audio resumes');
    const epoch = media.position().playbackEpoch;
    const clears = controls.filter((c) => c.type === 'clear').length;
    media.suspect(true);
    media.speech();
    await wait(100);
    assert(
      element.volume > 0 && element.volume <= 0.25 && !element.muted,
      'Suspicion ducks the actual audio element without muting',
    );
    assert(
      latest() === true &&
        media.position().playbackEpoch === epoch &&
        controls.filter((c) => c.type === 'clear').length === clears,
      'Suspicion keeps playing, epoch and clear count unchanged',
    );
    media.suspect(false);
    media.speech(false);
    await wait(400);
    assert(element.volume < 1, 'Minimum duck duration holds');
    await until(() => element.volume === 1, 'False alarm returns to full volume', 2000);
    media.suspect(true);
    await wait(100);
    media.speech();
    media.confirmUser();
    assert(latest() === false, 'Confirmed stop immediately clears playing');
    await until(() => element.muted, 'Confirmed stop mutes after short local fade', 200);
    media.suspect(false);
    assert(
      controls.some((c) => c.type === 'clear') &&
        controls.some(
          (c) =>
            c.type === 'receipt' &&
            c.progress.status === 'uncertain' &&
            c.progress.playbackEpoch === 2,
        ),
      'Clear and uncertain stop receipt',
    );
    await wait(350);
    assert(element.muted, 'Mute holds through continued remote output');
    assert(
      media.position().received > 0 &&
        media.position().rendered > 0 &&
        media.position().discarded > 0,
      'Receiver samples distinguish continued reception, playout and muted output',
    );
    gain.gain.value = 0;
    await wait(800);
    assert(element.muted, 'Silence during user speech cannot unmute');
    gain.gain.value = 0.3;
    await wait(400);
    assert(element.muted && latest() === false, 'Delayed old audio remains muted while speaking');
    media.speech(false);
    await until(
      () => !element.muted && element.volume === 1 && latest() === true,
      'Provider-confirmed new response plays without a remote silence gap',
    );
    media.stop();
    await until(() => element.muted, 'Manual stop still mutes', 200);
    await wait(1400);
    assert(element.muted, 'Speech recovery never releases a manual stop');
    media.closePeer();
    const after = calls;
    await wait(350);
    assert(
      local.connectionState === 'closed' &&
        element.paused &&
        element.srcObject === null &&
        calls === after,
      'Close stops native peer, audio and stats',
    );
    assert(errors === 0, 'No device errors');
    report.textContent = JSON.stringify(
      { outcome: 'PASS', checkpoints, statsCalls: calls, lastDiagnostic: states.at(-1), controls },
      null,
      2,
    );
  } catch (error) {
    report.textContent = JSON.stringify(
      {
        outcome: 'FAIL',
        checkpoints,
        reason: String(error),
        observations,
        states: states.slice(-2),
        controls,
        errors,
        connection: local.connectionState,
        remoteConnection: remote.connectionState,
        muted: element.muted,
        paused: element.paused,
      },
      null,
      2,
    );
  } finally {
    clearTimeout(alarm);
    media.closePeer();
    remote.close();
    mic.stop();
    sound.stop();
    await context.close().catch(() => {});
  }
}
document.querySelector('button')!.addEventListener(
  'click',
  () => {
    void run();
  },
  { once: true },
);
