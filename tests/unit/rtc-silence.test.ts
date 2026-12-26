import { expect, test } from 'bun:test';
import type { ReceptionReport } from '../../apps/web/platform/media-log';
import { rtcSilence } from '../../apps/web/platform/rtc-silence';
import { RtcReception } from '../../apps/web/platform/rtc-reception';
import { webkitAudio } from '../fixtures/webkit-audio';

// The loss itself only shows on an iPhone, so these tests fix the setup, not what is heard.
// Measurement and its limits: docs/iphone-call-test.md#start-of-playback.

/** The silent track on a phone's element, whose plays the test counts. */
function silentTrack() {
  const phone = webkitAudio();
  const element = phone.tap(() => phone.element());
  const done: string[] = [];
  const connections: unknown[] = [];
  const track = { stop: () => done.push('track') };
  const stream = { getTracks: () => [track] };
  const destination = { stream };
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
  const context = Object.assign(new EventTarget(), {
    state: 'running',
    createMediaStreamDestination: () => destination,
    createOscillator: () => tone,
    createGain: () => mute,
  });
  const play = element.play;
  let plays = 0;
  let refusal: DOMException | undefined;
  element.play = () => {
    plays++;
    return refusal ? Promise.reject(refusal) : play();
  };
  const start = () =>
    phone.tap(() =>
      rtcSilence(
        context as unknown as AudioContext,
        element as unknown as HTMLAudioElement,
        phone.document,
      ),
    );
  return {
    phone,
    element,
    done,
    connections,
    mute,
    destination,
    start,
    get plays() {
      return plays;
    },
    refuse(error?: DOMException) {
      refusal = error;
    },
    change(state: string) {
      context.state = state;
      context.dispatchEvent(new Event('statechange'));
    },
  };
}
const settle = () => Bun.sleep(0);

test('the silent sound is its own element with a running track at zero gain, and ends completely', async () => {
  const f = silentTrack();
  const silence = f.start();
  expect(f.mute.gain.value).toBe(0);
  expect(f.connections).toEqual([f.mute, f.destination]);
  expect(f.element.srcObject as unknown).toBe(f.destination.stream);
  expect(f.element.muted).toBe(false);
  expect(f.plays).toBe(1);
  await settle();
  expect(silence.state()).toBe('playing');
  f.done.length = 0;
  silence.close();
  await settle();
  expect(f.element.srcObject).toBeNull();
  expect(f.done).toEqual(['stop', 'gain', 'track']);
  f.change('running');
  f.phone.visible(false);
  expect(f.plays).toBe(1);
});

test('it plays again after a pause, a change of visibility and the return of the audio context', async () => {
  const f = silentTrack();
  const silence = f.start();
  await settle();
  // The page goes away right after the tap, and the phone stops the element.
  f.phone.visible(false);
  f.element.pause();
  expect(f.element.paused).toBe(true);
  await settle();
  expect(f.element.paused).toBe(false);
  expect(silence.state()).toBe('playing');
  let plays = f.plays;
  f.phone.visible(true);
  expect(f.plays).toBe(++plays);
  f.change('interrupted');
  expect(f.plays).toBe(plays);
  f.change('running');
  expect(f.plays).toBe(++plays);
  silence.resume();
  expect(f.plays).toBe(plays + 1);
  silence.close();
});

test('a phone that refuses it keeps the call, is asked once per pause and names the refusal', async () => {
  const f = silentTrack();
  f.refuse(new DOMException('tap first', 'NotAllowedError'));
  const silence = f.start();
  await settle();
  expect(silence.state()).toBe('NotAllowedError');
  // A pause, and no playing since: it is tried once, so a phone cannot make a loop.
  f.element.onpause?.();
  f.element.onpause?.();
  await settle();
  expect(f.plays).toBe(2);
  f.refuse();
  f.phone.tap(() => silence.resume());
  await settle();
  expect(silence.state()).toBe('playing');
  silence.close();
});

test('without a refusal it names whether the element is paused or still starting', async () => {
  const f = silentTrack();
  f.refuse(new TypeError('no such output') as unknown as DOMException);
  const silence = f.start();
  await settle();
  expect(silence.state()).toBe('Error');
  silence.close();
  const g = silentTrack();
  const other = g.start();
  // The phone has not reported playing yet.
  expect(other.state()).toBe('starting');
  g.element.paused = true;
  expect(other.state()).toBe('paused');
  other.close();
});

test('the report of an answer says whether the silent track played at its first sound', () => {
  let state = 'paused';
  const reports: ReceptionReport[] = [];
  const reception = new RtcReception(
    0,
    () => 7,
    (report) => reports.push(report),
    () => state,
  );
  reception.mark('sound');
  state = 'playing';
  reception.mark('sound');
  reception.quiet();
  reception.mark('sound');
  reception.quiet();
  expect(reports).toEqual([
    { connection: 0, soundMs: 7, silentTrack: 'paused', packetsDiscarded: 0 },
    { connection: 0, soundMs: 7, silentTrack: 'playing', packetsDiscarded: 0 },
  ]);
});
