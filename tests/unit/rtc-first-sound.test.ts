import { expect, test } from 'bun:test';
import { RtcFirstSound } from '../../apps/web/platform/rtc-first-sound';
import type { RtcEventChannel } from '@ovh/core/contracts';
import { rtcFixture, settleRtc } from './rtc-fixture';
import { virtualTime } from './time';

const microphone = { kind: 'audio' } as MediaStreamTrack;

function fixture(refuse = false) {
  const time = virtualTime();
  let failures = 0;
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
  });
  return {
    time,
    first,
    sender,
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
  // Only the first answer of a connection.
  f.first.sound(false);
  f.first.starts();
  f.first.sound(true);
  expect(f.sender.track).toBe(microphone);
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

test('only a forwarded call holds the microphone, and a new microphone replaces a held one', async () => {
  const config: RtcEventChannel = {
    label: 'events',
    connection: 1,
    mute: '"output.interrupted"',
    unmute: '"output.audio.start"',
    farewell: '{}',
  };
  const f = rtcFixture();
  await f.rtc.offer(f.stream, config);
  const peer = f.peers[0]!;
  const track = peer.sender.track;
  peer.channel!.receive('{"event_type":"output.audio.start"}');
  expect(peer.sender.track).toBeNull();
  await f.rtc.replaceMicrophone(f.stream);
  await settleRtc();
  expect(peer.sender.track).toBe(track);
  await f.rtc.offer(f.stream);
  f.peers[1]!.channel!.receive('{"event_type":"output.audio.start"}');
  expect(f.peers[1]!.sender.track).toBe(track);
});
