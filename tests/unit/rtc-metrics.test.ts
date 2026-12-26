import { expect, test } from 'bun:test';
import { parseAudioControl } from '@ovh/core';
import { RtcMetrics, negotiatedAudio } from '../../apps/web/platform/rtc-metrics';
import { rtcFixture } from './rtc-fixture';

const answer = [
  'v=0',
  'm=audio 9 UDP/TLS/RTP/SAVPF 111 63',
  'a=rtpmap:111 opus/48000/2',
  'a=rtpmap:63 red/48000/2',
  'a=fmtp:111 minptime=10;useinbandfec=1',
  'a=extmap:3 http://www.ietf.org/id/draft-holmer-rmcat-transport-wide-cc-extensions-01',
  'a=rtcp-fb:111 transport-cc',
  'm=video 9 UDP/TLS/RTP/SAVPF 100',
].join('\r\n');
function stats(
  n: number,
  options: { id?: string; lost?: number; omit?: boolean } = {},
): RTCStatsReport {
  const id = options.id ?? 'in';
  return new Map<string, object>([
    [
      id,
      {
        id,
        type: 'inbound-rtp',
        kind: 'audio',
        transportId: 'transport',
        jitter: 0.003,
        ...(options.omit
          ? {}
          : {
              jitterBufferDelay: n * 4,
              jitterBufferTargetDelay: n * 5,
              jitterBufferEmittedCount: n * 50,
              totalSamplesReceived: n * 48000,
              concealedSamples: n * 480,
              packetsLost: options.lost ?? n,
              packetsReceived: n * 99,
              bytesReceived: n * 4000,
            }),
      },
    ],
    ['out', { id: 'out', type: 'outbound-rtp', kind: 'audio', bytesSent: n * 3000 }],
    ['transport', { id: 'transport', type: 'transport', selectedCandidatePairId: 'selected' }],
    ['wrong', { id: 'wrong', type: 'candidate-pair', currentRoundTripTime: 9 }],
    ['selected', { id: 'selected', type: 'candidate-pair', currentRoundTripTime: 0.02 }],
    [
      'source',
      {
        id: 'source',
        type: 'media-source',
        kind: 'audio',
        echoReturnLoss: -4,
        echoReturnLossEnhancement: 12,
      },
    ],
  ]);
}
test('answer flags are scoped to active audio payloads and transport feedback', () => {
  expect(negotiatedAudio(answer)).toEqual({ opus: true, fec: true, red: true, transportCc: true });
  expect(
    negotiatedAudio(
      answer.replace('useinbandfec=1', 'useinbandfec=0').replace('a=rtcp-fb:111 transport-cc', ''),
    ),
  ).toMatchObject({ fec: false, transportCc: false });
  expect(
    negotiatedAudio('v=0\r\nm=audio 0 UDP/TLS/RTP/SAVPF 111\r\na=rtpmap:111 opus/48000/2'),
  ).toEqual({ opus: false, fec: false, red: false, transportCc: false });
  expect(
    negotiatedAudio(
      'm=audio 9 UDP/TLS/RTP/SAVPF 0\na=rtpmap:0 PCMU/8000\nm=video 9 UDP/TLS/RTP/SAVPF 111\na=rtpmap:111 opus/48000/2',
    ),
  ).toMatchObject({ opus: false, fec: false });
  expect(negotiatedAudio('')).toMatchObject({ opus: false });
});
test('one-second deltas produce actual/target buffer, loss, bitrate, selected RTT and echo dB', () => {
  const m = new RtcMetrics(100);
  m.answer(answer);
  m.connected(500);
  m.connected(900);
  m.sound(800);
  m.sound(900);
  expect(m.sample(stats(10), 1000)).toMatchObject({
    iceConnectedMs: 400,
    firstAudioMs: 700,
    rttMs: 20,
    erlDb: -4,
    erleDb: 12,
  });
  expect(m.sample(stats(11), 1999)).toBeUndefined();
  expect(m.sample(stats(11), 2000)).toMatchObject({
    intervalMs: 1000,
    jitterBufferMs: 80,
    jitterBufferTargetMs: 100,
    concealmentRatio: 0.01,
    packetLossRatio: 0.01,
    receiveBitrate: 32000,
    sendBitrate: 24000,
    jitterMs: 3,
  });
});
test('more filled than received samples stay a share the server accepts', () => {
  const m = new RtcMetrics(0);
  m.sample(stats(1), 0);
  const silent = stats(2);
  Object.assign(silent.get('in') as object, { concealedSamples: 200_000 });
  const sample = m.sample(silent, 1000)!;
  expect(sample.concealmentRatio).toBe(1);
  expect(() =>
    parseAudioControl({
      type: 'webrtc_stats',
      clientGen: 1,
      providerGen: 1,
      playbackEpoch: 1,
      time: 1000,
      ...sample,
    }),
  ).not.toThrow();
});
test('new stream IDs, resets, missing fields and zero denominators stay unknown', () => {
  const m = new RtcMetrics(0);
  m.sample(stats(2), 0);
  expect(m.sample(stats(3, { id: 'new' }), 1000)?.concealmentRatio).toBeUndefined();
  expect(m.sample(stats(0), 2000)?.receiveBitrate).toBeUndefined();
  expect(m.sample(stats(0), 3000)?.concealmentRatio).toBeUndefined();
  expect(m.sample(stats(1, { omit: true }), 4000)?.jitterBufferMs).toBeUndefined();
  expect(m.sample(new Map(), 5000)?.rttMs).toBeUndefined();
  const missing = new RtcMetrics(0);
  expect(
    missing.sample(
      new Map([
        ['out', { id: 'out', type: 'outbound-rtp', kind: 'audio', transportId: 'missing' }],
      ]) as unknown as RTCStatsReport,
      0,
    )?.rttMs,
  ).toBeUndefined();
});
test('browser emits interval controls, carries timing, and resets on a new peer', async () => {
  const f = rtcFixture();
  await f.open();
  const peer = f.peers[0]! as unknown as RTCPeerConnection;
  Object.defineProperty(peer, 'iceConnectionState', { value: 'connected' });
  peer.oniceconnectionstatechange?.(new Event('iceconnectionstatechange'));
  await f.tick();
  await f.tick(true);
  for (let i = 0; i < 10; i++) await f.tick(true);
  const samples = f.controls.filter((c) => c.type === 'webrtc_stats');
  expect(samples).toHaveLength(2);
  expect(samples[1]).toMatchObject({
    iceConnectedMs: 0,
    firstAudioMs: 200,
    jitterBufferRequestedMs: 100,
  });
  f.rtc.closePeer();
  await f.open();
  await f.tick();
  expect(f.controls.filter((c) => c.type === 'webrtc_stats').at(-1)?.firstAudioMs).toBeUndefined();
  f.rtc.closePeer();
});
