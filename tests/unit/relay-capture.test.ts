import { expect, test } from 'bun:test';
import type { HearingCapture, LiveEvent, Session } from '@ovh/core/contracts';
import { captureRelayOutput } from '../../packages/server/src/ingress/hearing-capture';

const session = {
  id: 'ses_fixture',
  clientGen: 2,
  providerGen: 3,
  playbackEpoch: 4,
} as unknown as Session;
const audio: Extract<LiveEvent, { type: 'audio' }> = {
  type: 'audio',
  providerGen: 3,
  audio: 'AAAA',
  segment: 1,
  position: 2,
  attribution: 'unknown',
};

test('relayed provider audio is captured with its place, and never for a WebRTC call', () => {
  const written: object[] = [];
  const hearingCapture = {
    write: (_id: string, chunk: object) => written.push(chunk),
  } as unknown as HearingCapture;
  const relayed = { hearingCapture, resolved: { transport: 'websocket' as const } };
  captureRelayOutput(relayed, session, audio, 10);
  captureRelayOutput(relayed, session, { ...audio, responseId: 'answer', turnId: 5 }, 11);
  captureRelayOutput({ hearingCapture, resolved: { transport: 'webrtc' } }, session, audio, 12);
  captureRelayOutput({ resolved: { transport: 'websocket' } }, session, audio, 13);
  expect(written).toMatchObject([
    { source: 'relay', clientGen: 2, playbackEpoch: 4, sourceSegment: 1, receivedAtMs: 10 },
    { responseId: 'answer', turnId: 5 },
  ]);
  expect(written[0]).not.toHaveProperty('responseId');
});
