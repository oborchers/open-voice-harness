import { expect, test } from 'bun:test';
import { offlineSdpAnswer } from '@ovh/core/contracts';
import { rtcFixture } from './rtc-fixture';

test('the offline answer connects the call without a media peer and keeps it silent', async () => {
  const f = rtcFixture();
  await f.rtc.offer(f.stream);
  await f.rtc.answer(offlineSdpAnswer);
  expect(f.rtc.connected()).toBe(true);
  expect(f.peers[0]!.remote).toBe('');
  f.time.advance(20_000);
  expect(f.controls.filter(({ type }) => type === 'webrtc_failed')).toEqual([]);
  f.rtc.closePeer();
  expect(f.rtc.connected()).toBe(false);
});
