import { expect, test } from 'bun:test';
import type { RtcEventChannel } from '@ovh/core/contracts';
import { RtcProviderChannel } from '../../apps/web/platform/rtc-provider-channel';
import { fakeDataChannel, rtcFixture, settleRtc } from './rtc-fixture';
import { virtualTime } from './time';

const config: RtcEventChannel = {
  label: 'events',
  connection: 3,
  mute: '"output.interrupted"',
  unmute: '"output.audio.start"',
  farewell: '{"event_type":"interaction.cancel"}',
};
const binary = (value: string) => new TextEncoder().encode(value).buffer;
const interrupted = '{"event_type":"output.interrupted"}';
const audioStart = '{"event_type":"output.audio.start","stream_id":"out_1"}';

function fixture() {
  const time = virtualTime();
  // A page whose scripts stand still sees the time move without its timers running.
  let paused = 0;
  const own = fakeDataChannel();
  const labels: string[] = [];
  const peer = {
    ondatachannel: null as ((event: { channel: unknown }) => void) | null,
    createDataChannel(label: string) {
      labels.push(label);
      return own;
    },
  };
  const forwarded: [string, boolean][] = [];
  const muted: boolean[] = [];
  let silent = 0;
  let closes = 0;
  const channel = new RtcProviderChannel(peer as unknown as RTCPeerConnection, config, {
    scheduler: time.scheduler,
    now: () => Date.parse(time.clock.now()) + paused,
    forward: (data, more) => forwarded.push([data, more]),
    mute: (value) => muted.push(value),
    silent: () => silent++,
  });
  return {
    time,
    channel,
    own,
    peer,
    labels,
    forwarded,
    muted,
    close: () => closes++,
    pause(ms: number) {
      paused += ms;
    },
    get silent() {
      return silent;
    },
    get closes() {
      return closes;
    },
  };
}

test('messages of the own and the channel the provider opens are passed on, also binary ones', () => {
  const f = fixture();
  expect(f.labels).toEqual(['events']);
  expect(f.own.binaryType).toBe('arraybuffer');
  const theirs = fakeDataChannel();
  f.peer.ondatachannel!({ channel: theirs });
  expect(theirs.binaryType).toBe('arraybuffer');
  theirs.receive(binary('{"event_type":"interaction.connected","note":"Grüße"}'));
  f.own.receive('{"event_type":"interaction.status_update","status":"idle"}');
  expect(f.forwarded).toEqual([
    ['{"event_type":"interaction.connected","note":"Grüße"}', false],
    ['{"event_type":"interaction.status_update","status":"idle"}', false],
  ]);
  expect(f.muted).toEqual([]);
});

test('an interrupted answer is muted until the next one starts', () => {
  const f = fixture();
  f.own.receive(binary(interrupted));
  f.own.receive('{"event_type":"output.transcript.stop"}');
  f.own.receive(audioStart);
  expect(f.muted).toEqual([true, false]);
});

test('a long message goes to the server in parts that fit one control frame', () => {
  const f = fixture();
  const message = 'ü'.repeat(25_000);
  f.own.receive(binary(message));
  expect(f.forwarded.map(([data, more]) => [data.length, more])).toEqual([
    [10_000, true],
    [10_000, true],
    [5_000, false],
  ]);
  expect(f.forwarded.map(([data]) => data).join('')).toBe(message);
});

test('the server’s commands reach the open channel unchanged', () => {
  const f = fixture();
  f.channel.command('{"event_type":"input"}');
  f.channel.command();
  f.own.readyState = 'closing';
  f.channel.command('{"event_type":"late"}');
  expect(f.own.sent).toEqual(['{"event_type":"input"}']);
});

test('a refused message does not end the call', () => {
  const f = fixture();
  const warn = console.warn;
  const warnings: unknown[] = [];
  console.warn = (...values: unknown[]) => warnings.push(values[0]);
  f.own.send = () => {
    throw new TypeError('message too large');
  };
  try {
    f.channel.command('{}');
  } finally {
    console.warn = warn;
  }
  expect(warnings).toEqual(['Data channel message refused']);
});

test('ten seconds without a command make the page give up, once', () => {
  const f = fixture();
  f.time.advance(8000);
  f.channel.command();
  f.time.advance(9999);
  expect(f.silent).toBe(0);
  f.time.advance(1);
  expect(f.silent).toBe(1);
  f.time.advance(60_000);
  expect(f.silent).toBe(1);
  expect(f.time.pending).toBe(0);
});

test('the count starts again after the scripts of the page stood still', () => {
  const f = fixture();
  f.time.advance(8000);
  f.pause(60_000);
  f.time.advance(1000);
  expect(f.silent).toBe(0);
  f.time.advance(9000);
  expect(f.silent).toBe(0);
  f.time.advance(1000);
  expect(f.silent).toBe(1);
});

test.each(['closed by the provider', 'after two seconds'])(
  'a hang-up says the farewell and closes the peer %s',
  (end) => {
    const f = fixture();
    f.channel.hangUp(f.close);
    expect(f.own.sent).toEqual([config.farewell]);
    expect(f.closes).toBe(0);
    if (end === 'closed by the provider') {
      f.time.advance(100);
      f.own.onclose!();
      expect(f.closes).toBe(1);
      expect(f.time.pending).toBe(0);
      f.own.onclose!();
    } else {
      f.time.advance(1999);
      expect(f.closes).toBe(0);
      f.time.advance(1);
      expect(f.closes).toBe(1);
      f.own.onclose!();
    }
    f.time.advance(60_000);
    expect(f.closes).toBe(1);
    expect(f.silent).toBe(0);
    // Nothing of the old peer is passed on any more.
    f.own.receive(audioStart);
    expect(f.forwarded).toEqual([]);
  },
);

test('without an open channel a hang-up closes the peer at once', () => {
  const f = fixture();
  f.own.readyState = 'connecting';
  f.channel.hangUp(f.close);
  expect(f.closes).toBe(1);
  expect(f.own.sent).toEqual([]);
  expect(f.time.pending).toBe(0);
});

test('a replaced peer closes without a farewell and stops listening', () => {
  const f = fixture();
  const theirs = fakeDataChannel();
  f.peer.ondatachannel!({ channel: theirs });
  f.channel.replaced(f.close);
  expect(f.closes).toBe(1);
  expect(f.own.sent).toEqual([]);
  f.own.receive(audioStart);
  theirs.receive(audioStart);
  expect(f.forwarded).toEqual([]);
  f.time.advance(60_000);
  expect(f.silent).toBe(0);
});

test('the RTC peer forwards the provider’s channel with its generations and mutes interrupted sound', async () => {
  const f = rtcFixture();
  expect(await f.rtc.offer(f.stream, config)).toBe('offer');
  const peer = f.peers[0]!;
  expect(f.order).toEqual(['track', 'events', 'offer']);
  await f.rtc.answer('answer');
  peer.channel!.receive(binary(interrupted));
  expect(f.audios[0]!.muted).toBe(true);
  peer.channel!.receive('x'.repeat(10_001));
  const generations = { clientGen: 1, providerGen: 1, playbackEpoch: 1, connection: 3 };
  expect(f.controls).toEqual([
    { type: 'provider_event', ...generations, data: interrupted },
    { type: 'provider_event', ...generations, data: 'x'.repeat(10_000), more: true },
    { type: 'provider_event', ...generations, data: 'x' },
  ]);
  peer.channel!.receive(audioStart);
  await settleRtc();
  expect(f.audios[0]!.muted).toBe(false);
  f.rtc.command('{"event_type":"input"}');
  expect(peer.channel!.sent).toEqual(['{"event_type":"input"}']);
  f.rtc.closePeer();
  expect(peer.channel!.sent.at(-1)).toBe(config.farewell);
  expect(peer.closes).toBe(0);
  f.time.advance(2000);
  expect(peer.closes).toBe(1);
  // A command after the peer is gone reaches nobody.
  f.rtc.command('{"event_type":"late"}');
  expect(peer.channel!.sent).toHaveLength(2);
});

test('a new offer replaces the RTC peer without ending the provider session', async () => {
  const f = rtcFixture();
  await f.rtc.offer(f.stream, config);
  await f.rtc.offer(f.stream, { ...config, connection: 4 });
  expect(f.peers[0]!.closes).toBe(1);
  expect(f.peers[0]!.channel!.sent).toEqual([]);
  f.rtc.closePeer();
  f.time.advance(2000);
  expect(f.peers[1]!.closes).toBe(1);
});

test('a silent server ends the RTC peer and reports the failed connection', async () => {
  const f = rtcFixture();
  await f.rtc.offer(f.stream, config);
  await f.rtc.answer('answer');
  for (let i = 0; i < 100; i++) {
    f.time.advance(100);
    await settleRtc();
  }
  expect(f.peers[0]!.channel!.sent).toEqual([config.farewell]);
  expect(f.controls.filter(({ type }) => type === 'webrtc_failed')).toMatchObject([
    { providerGen: 1 },
  ]);
  f.time.advance(2000);
  expect(f.peers[0]!.closes).toBe(1);
});
