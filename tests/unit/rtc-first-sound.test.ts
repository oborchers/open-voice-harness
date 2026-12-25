import { expect, test } from 'bun:test';
import { RtcFirstSound } from '../../apps/web/platform/rtc-first-sound';
import type { RtcEventChannel } from '@ovh/core/contracts';
import { rtcFixture, rtcWelcome, settleRtc } from './rtc-fixture';
import { virtualTime } from './time';

const microphone = { kind: 'audio' } as MediaStreamTrack;

function fixture(refuse = false) {
  const time = virtualTime();
  let failures = 0;
  const changes: string[] = [];
  const sender = {
    track: microphone as MediaStreamTrack | null,
    replaceTrack(track: MediaStreamTrack | null) {
      sender.track = track;
      return refuse ? Promise.reject(new Error('closed')) : Promise.resolve();
    },
  };
  const first = new RtcFirstSound({
    scheduler: time.scheduler,
    sender: () => sender as unknown as RTCRtpSender,
    failed: () => failures++,
    changed: (action, reason) => changes.push(`${action}:${reason}`),
  });
  return {
    time,
    first,
    sender,
    changes,
    get failures() {
      return failures;
    },
  };
}

test('the microphone is held until the first answer has been heard for a moment', () => {
  const f = fixture();
  f.first.starts();
  expect(f.sender.track).toBeNull();
  f.time.advance(600);
  f.first.sound(true);
  f.time.advance(1499);
  expect(f.sender.track).toBeNull();
  f.time.advance(1);
  expect(f.sender.track).toBe(microphone);
  expect(f.changes).toEqual(['paused:first_sound', 'released:first_sound_over']);
  // Only the first answer of a connection.
  f.first.sound(false);
  f.first.starts();
  f.first.sound(true);
  expect(f.sender.track).toBe(microphone);
});

test('pauses in the first answer do not start the time again', () => {
  const f = fixture();
  f.first.starts();
  f.time.advance(600);
  f.first.sound(true);
  for (let i = 0; i < 3; i++) {
    f.time.advance(300);
    f.first.sound(false);
    f.time.advance(100);
    f.first.sound(true);
    f.first.starts();
  }
  f.time.advance(299);
  expect(f.sender.track).toBeNull();
  f.time.advance(1);
  expect(f.sender.track).toBe(microphone);
  // The same when the sound is already heard as the hold begins.
  const late = fixture();
  late.first.voice(true);
  late.first.starts();
  late.first.voice(false);
  late.first.sound(true);
  late.time.advance(1000);
  late.first.sound(false);
  late.first.sound(true);
  late.time.advance(500);
  expect(late.sender.track).toBe(microphone);
});

test('a voice that the page hears gets through at once', () => {
  const f = fixture();
  f.first.starts();
  f.first.voice(true);
  expect(f.sender.track).toBe(microphone);
  f.first.voice(false);
  f.first.starts();
  expect(f.sender.track).toBe(microphone);
});

test('while someone speaks the first audible sound decides', () => {
  const late = fixture();
  late.first.voice(true);
  late.first.starts();
  expect(late.sender.track).toBe(microphone);
  late.first.voice(false);
  late.first.sound(true);
  expect(late.sender.track).toBeNull();
  late.time.advance(1500);
  expect(late.sender.track).toBe(microphone);
  const talking = fixture();
  talking.first.voice(true);
  talking.first.starts();
  talking.first.sound(true);
  talking.first.voice(false);
  talking.first.starts();
  expect(talking.sender.track).toBe(microphone);
});

test('without audible sound the microphone comes back after four seconds', () => {
  const f = fixture();
  // Sound that nothing announced, such as before the first answer, holds nothing.
  f.first.sound(true);
  f.first.sound(false);
  expect(f.sender.track).toBe(microphone);
  f.first.starts();
  f.time.advance(3999);
  expect(f.sender.track).toBeNull();
  f.time.advance(1);
  expect(f.sender.track).toBe(microphone);
});

test('a sender that refuses ends the connection, and a closed peer leaves no timer', async () => {
  const refused = fixture(true);
  refused.first.starts();
  await refused.first.release();
  expect(refused.failures).toBe(2);
  const closed = fixture();
  closed.first.starts();
  closed.first.close();
  expect(closed.time.pending).toBe(0);
});

test('a new microphone waits for a running restore and is not held meanwhile', async () => {
  const f = fixture();
  let finish = () => {};
  f.first.starts();
  f.sender.replaceTrack = (track) =>
    new Promise<void>((resolve) => {
      finish = () => {
        f.sender.track = track;
        resolve();
      };
    });
  f.time.advance(4000);
  let replaced = false;
  const replacing = f.first.whileReleased(() => {
    expect(f.sender.track).toBe(microphone);
    replaced = true;
    return Promise.resolve();
  });
  await settleRtc();
  expect(replaced).toBe(false);
  finish();
  await replacing;
  expect(replaced).toBe(true);
  const idle = fixture();
  await idle.first.whileReleased(() => {
    idle.first.starts();
    expect(idle.sender.track).toBe(microphone);
    return Promise.resolve();
  });
});

const config: RtcEventChannel = {
  label: 'events',
  connection: 1,
  mute: '"output.interrupted"',
  unmute: '"output.audio.start"',
  farewell: '{}',
};
const announced = '{"event_type":"output.audio.start"}';

/** A call whose page hears the user itself. */
function listening() {
  const f = rtcFixture();
  f.rtc.configure({
    ...rtcWelcome,
    detector: { ...rtcWelcome.detector, implementation: 'silero' },
  });
  return f;
}

test('only a forwarded call holds the microphone, and a new microphone replaces a held one', async () => {
  const f = listening();
  await f.rtc.offer(f.stream, config);
  const peer = f.peers[0]!;
  const track = peer.sender.track;
  peer.channel!.receive(announced);
  expect(peer.sender.track).toBeNull();
  await f.rtc.replaceMicrophone(f.stream);
  expect(peer.sender.track).toBe(track);
  await f.rtc.offer(f.stream);
  f.peers[1]!.channel!.receive(announced);
  expect(f.peers[1]!.sender.track).toBe(track);
});

test('a user who speaks while a new peer starts is not held', async () => {
  const f = listening();
  f.rtc.forwarded.heard(true);
  await f.rtc.offer(f.stream, config);
  f.peers[0]!.channel!.receive(announced);
  expect(f.peers[0]!.sender.track).not.toBeNull();
});

test('a page without its own speech detection never holds the microphone', async () => {
  const f = rtcFixture();
  await f.rtc.offer(f.stream, config);
  f.peers[0]!.channel!.receive(announced);
  expect(f.peers[0]!.sender.track).not.toBeNull();
});
