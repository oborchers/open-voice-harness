import { expect, test } from 'bun:test';
import type { PlayerConfig } from '@ovh/core/contracts';
import { RtcRecovery } from '../../apps/web/platform/rtc-recovery';
import { virtualTime } from './time';

function fixture(config: PlayerConfig = {}) {
  const time = virtualTime();
  let releases = 0;
  const recovery = new RtcRecovery(
    () => config,
    time.scheduler,
    () => {
      releases++;
      recovery.reset();
    },
  );
  return {
    time,
    recovery,
    get releases() {
      return releases;
    },
  };
}

test('speech holds a confirmed mute until speech end and the configured deadline', () => {
  const f = fixture({ rtcSpeechEndReleaseMs: 300 });
  f.recovery.speech(false);
  expect(f.time.pending).toBe(0);
  f.recovery.start(true);
  f.time.advance(2000);
  expect(f.releases).toBe(0);
  f.recovery.speech(false);
  f.time.advance(299);
  expect(f.releases).toBe(0);
  f.time.advance(1);
  expect(f.releases).toBe(1);
});

test('confirmation after speech end starts the same hold and renewed speech cancels it', () => {
  const f = fixture();
  f.recovery.start(false);
  f.time.advance(200);
  f.recovery.speech(true);
  f.time.advance(500);
  expect(f.releases).toBe(0);
  f.recovery.speech(false);
  f.time.advance(400);
  expect(f.releases).toBe(1);
  f.recovery.start(false);
  f.recovery.reset();
  f.time.advance(2000);
  expect(f.releases).toBe(1);
});

test('zero additional hold still leaves time for the stop fade', () => {
  const f = fixture({ rtcSpeechEndReleaseMs: 0 });
  f.recovery.start(true);
  f.recovery.speech(false);
  f.time.advance(20);
  expect(f.releases).toBe(1);
});
