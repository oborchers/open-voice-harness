import { expect, test } from 'bun:test';
import { LiveConnectionRejected, liveHttpRejected } from '@ovh/core/contracts';
import { gptWebRtcProvider } from '@ovh/live';
import { virtualTime } from './time';

const cases = [
  { status: 400, rejected: true },
  { status: 401, rejected: true },
  { status: 403, rejected: true },
  { status: 404, rejected: true },
  { status: 422, rejected: true },
  { status: 408, rejected: false },
  { status: 429, rejected: false },
  { status: 500, rejected: false },
  { status: 503, rejected: false },
];

test.each(cases)('live HTTP classification for $status', ({ status, rejected }) => {
  expect(liveHttpRejected(status)).toBe(rejected);
});

test.each(cases)('WebRTC HTTP failure classification for $status', async ({ status, rejected }) => {
  const provider = gptWebRtcProvider(
    {
      scheduler: virtualTime().scheduler,
      http: () => Promise.resolve(new Response('Provider failure', { status })),
      socket() {
        throw new Error('Rejected HTTP creation must not attach a socket');
      },
    },
    { header: 'Authorization', secret: () => 'synthetic-test-value' },
  );
  const offer =
    'v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\nm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\n';
  const error: unknown = await provider.create({}, offer).catch((error: unknown) => error);
  expect(error).toBeInstanceOf(Error);
  expect(error instanceof LiveConnectionRejected).toBe(rejected);
  expect(error).toHaveProperty('cause', { type: 'http', status, message: 'Provider failure' });
});
