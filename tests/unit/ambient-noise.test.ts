import { expect, test } from 'bun:test';
import type { PlayerConfig } from '@ovh/core/contracts';
import { SileroDetector } from '../../apps/web/audio/detector';
import { SpeechSuspicion } from '../../apps/web/audio/speech-suspicion';
import { rtcFixture, rtcWelcome, settleRtc } from './rtc-fixture';

/** Garden noise that the speech model scores as likely speech, without a single word. */
const noise = (frame: number) => [0.7, 0.95, 0.82, 0.74, 0.9][frame % 5]!;
const frameMs = 32;
const seconds = (value: number) => Math.round((value * 1000) / frameMs);

/** The real local detector and suspicion gate over scripted model scores. */
function microphone(sink: { speech(speaking: boolean): void; suspect(speaking: boolean): void }) {
  let score = 0;
  let now = 0;
  const suspicion = new SpeechSuspicion((speaking) => sink.suspect(speaking));
  const detector = new SileroDetector(
    {
      probability: () => Promise.resolve(score),
      reset() {},
      close: () => Promise.resolve(),
    },
    { implementation: 'silero' },
    {
      probability: (value) => suspicion.observe(value),
      speech: (event) => sink.speech(event.speaking),
      error: () => {
        throw new Error('detector');
      },
      now: () => now,
    },
  );
  return async (value: number, time: number) => {
    score = value;
    now = time;
    detector.process(new Float32Array(512));
    await settleRtc();
  };
}

async function webrtcCall(options: { fixedVolume?: boolean; player?: PlayerConfig } = {}) {
  const f = rtcFixture(undefined, options.fixedVolume);
  if (options.fixedVolume) f.fixedElementVolume();
  f.rtc.configure({ ...rtcWelcome, player: options.player ?? {} });
  await f.open();
  f.peers[0]!.connectionState = 'connected';
  f.peers[0]!.onconnectionstatechange?.();
  await f.tick(true);
  let time = 0;
  const hear = microphone({
    speech: (speaking) => f.rtc.speech(speaking),
    suspect: (speaking) => f.rtc.suspect(speaking),
  });
  const gains: number[] = [];
  return {
    f,
    gains,
    clears: () => f.controls.filter((c) => c.type === 'clear'),
    get time() {
      return time;
    },
    /** One model frame of the answer playing while the microphone hears `score`. */
    async frame(score: number) {
      time += frameMs;
      f.addReceiverAudio(frameMs);
      f.time.advance(frameMs);
      await hear(score, time);
      const audio = f.audios[0]!;
      gains.push(audio.muted ? 0 : audio.volume);
    },
    async noise(frames: number) {
      for (let i = 0; i < frames; i++) await this.frame(noise(i));
    },
  };
}

test('sustained ambient noise only lowers a WebRTC answer and no audio is lost', async () => {
  const call = await webrtcCall();
  await call.noise(seconds(8));
  expect(call.clears()).toEqual([]);
  expect(call.f.rtc.position()).toMatchObject({ playbackEpoch: 1, discarded: 0 });
  expect(Math.min(...call.gains)).toBe(0.25);
  for (let i = 0; i < seconds(3); i++) await call.frame(0);
  expect(call.f.audios[0]).toMatchObject({ muted: false, volume: 1 });
  call.f.rtc.closePeer();
});

test('with fixed element volume, as on iPhone, ambient noise never mutes the answer', async () => {
  const call = await webrtcCall({ fixedVolume: true });
  // Noise that starts well after the call did, past any start-of-call grace period.
  for (let i = 0; i < seconds(11); i++) await call.frame(0);
  await call.noise(seconds(8));
  expect(call.clears()).toEqual([]);
  expect(call.gains).not.toContain(0);
  expect(call.f.rtc.position()).toMatchObject({ playbackEpoch: 1, discarded: 0 });
  call.f.rtc.closePeer();
});

test.each([
  [1.3, false],
  [4, false],
  [1.3, true],
  [4, true],
])(
  'a WebRTC interruption over ambient noise stops when words arrive after %d s (fixed volume %p)',
  async (after, fixedVolume) => {
    const call = await webrtcCall({ fixedVolume });
    await call.noise(seconds(after));
    expect(call.clears()).toEqual([]);
    call.f.rtc.confirmUser();
    expect(call.clears()).toMatchObject([{ reason: 'speech', speechEvidence: 'transcript' }]);
    call.f.time.advance(15);
    expect(call.f.audios[0]!.muted).toBe(true);
    call.f.rtc.closePeer();
  },
);

test('the Stop button and stopConfirmation none still stop at once over ambient noise', async () => {
  const button = await webrtcCall();
  await button.noise(seconds(4));
  button.f.rtc.stop();
  expect(button.clears()).toMatchObject([{ reason: 'manual' }]);
  button.f.time.advance(15);
  expect(button.f.audios[0]!.muted).toBe(true);
  button.f.rtc.closePeer();
  const immediate = await webrtcCall({ player: { stopConfirmation: 'none' } });
  await immediate.frame(noise(0));
  expect(immediate.clears()).toEqual([]);
  await immediate.frame(noise(1));
  expect(immediate.clears()).toMatchObject([{ speechEvidence: 'local' }]);
  immediate.f.rtc.closePeer();
});
