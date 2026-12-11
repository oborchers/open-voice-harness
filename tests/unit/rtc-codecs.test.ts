import { expect, test } from 'bun:test';
import { rtcFixture } from './rtc-browser.test';
import { preferRed } from '../../apps/web/platform/rtc-codecs';

const opus = {
  mimeType: 'audio/opus',
  clockRate: 48000,
  channels: 2,
  sdpFmtpLine: 'useinbandfec=1',
};
const red = { mimeType: 'audio/red', clockRate: 48000, channels: 2 };
const pcmu = { mimeType: 'audio/PCMU', clockRate: 8000, channels: 1 };

test('audio RED precedes intact Opus and fallback codecs, video is untouched', () => {
  const calls: RTCRtpCodec[][] = [];
  const transceiver = (kind: string) => ({
    receiver: { track: { kind } },
    setCodecPreferences: (codecs: RTCRtpCodec[]) => calls.push(codecs),
  });
  const peer = {
    getTransceivers: () => [transceiver('video'), transceiver('audio')],
  } as unknown as RTCPeerConnection;
  const codecs = [pcmu, opus, red];
  preferRed(peer, codecs);
  expect(calls).toEqual([[red, opus, pcmu]]);
  expect(calls[0]?.[1]).toBe(opus);
  expect(codecs).toEqual([pcmu, opus, red]);
});
test('missing RED or Opus and unavailable preferences retain browser defaults', () => {
  const peer = {
    getTransceivers: () => [{ receiver: { track: { kind: 'audio' } } }],
  } as unknown as RTCPeerConnection;
  preferRed(peer, []);
  preferRed(peer, [opus]);
  preferRed(peer, [red]);
  preferRed(peer, [opus, red]);
});

test('RTC offers request RED before creating the offer when the browser supports it', async () => {
  const f = rtcFixture();
  const makePeer = f.environment.peer.bind(f.environment);
  const calls: RTCRtpCodec[][] = [];
  f.environment.audioCodecs = () => [opus, red];
  f.environment.peer = () => {
    const peer = makePeer();
    peer.getTransceivers = () => [
      {
        receiver: { track: { kind: 'audio' } },
        setCodecPreferences: (codecs: RTCRtpCodec[]) => {
          calls.push(codecs);
          expect(f.order).toEqual(['track']);
        },
      } as unknown as RTCRtpTransceiver,
    ];
    return peer;
  };
  await f.open();
  expect(calls).toEqual([[red, opus]]);
  f.rtc.closePeer();
});

test('a rejected codec preference list preserves the ordinary browser offer', async () => {
  const f = rtcFixture();
  const makePeer = f.environment.peer.bind(f.environment);
  f.environment.audioCodecs = () => [opus, red];
  f.environment.peer = () => {
    const peer = makePeer();
    peer.getTransceivers = () => [
      {
        receiver: { track: { kind: 'audio' } },
        setCodecPreferences() {
          throw new Error('Rejected codec preference list');
        },
      } as unknown as RTCRtpTransceiver,
    ];
    return peer;
  };
  await f.open();
  expect(f.order).toEqual(['track', 'oai-events', 'offer']);
  expect(f.errors).toBe(0);
  f.rtc.closePeer();
});
