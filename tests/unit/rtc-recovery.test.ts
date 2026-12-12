import { expect, test } from 'bun:test';
import type { PlayerConfig } from '@ovh/core/contracts';
import { RtcRecovery } from '../../apps/web/platform/rtc-recovery';
import { virtualTime } from './time';

function fixture(config: PlayerConfig = {}) {
  const time = virtualTime();
  let releases = 0;
  const falseStops: boolean[] = [];
  const recovery = new RtcRecovery(
    () => config,
    time.scheduler,
    (falseStop) => {
      releases++;
      falseStops.push(falseStop);
    },
  );
  return {
    time,
    recovery,
    falseStops,
    get releases() {
      return releases;
    },
  };
}
test('isolated false stop expires even if the speech-end event is missing', () => {
  const f = fixture();
  f.recovery.confirm();
  f.recovery.probability(1, 0.65);
  f.recovery.speech(false);
  f.recovery.start(true);
  f.recovery.probability(0.9, 0.65);
  f.recovery.probability(0.1, 0.65);
  f.time.advance(1199);
  expect(f.releases).toBe(0);
  f.time.advance(1);
  expect(f.releases).toBe(1);
  expect(f.falseStops).toEqual([true]);
  expect(f.time.pending).toBe(0);
});
test('sustained local speech holds mute until end then releases at the configured deadline', () => {
  const f = fixture({ rtcSpeechEndReleaseMs: 300, rtcFalseStopMs: 900 });
  f.recovery.start(true);
  for (let i = 0; i < 5; i++) f.recovery.probability(0.8, 0.65);
  f.time.advance(2000);
  expect(f.releases).toBe(0);
  f.recovery.speech(false);
  f.time.advance(299);
  expect(f.releases).toBe(0);
  f.time.advance(1);
  expect(f.releases).toBe(1);
  expect(f.falseStops).toEqual([false]);
});
test('provider confirmation releases only after speech end, including a late transcript', () => {
  const early = fixture();
  early.recovery.start(true);
  early.recovery.confirm();
  early.time.advance(1600);
  expect(early.releases).toBe(0);
  early.recovery.speech(false);
  expect(early.releases).toBe(1);
  expect(early.falseStops).toEqual([false]);
  const f = fixture();
  f.recovery.start(true);
  f.recovery.speech(false);
  f.time.advance(200);
  f.recovery.confirm();
  expect(f.releases).toBe(1);
  expect(f.time.pending).toBe(0);
});
test('renewed speech and reset cancel an end deadline; a new stop replaces old evidence', () => {
  const f = fixture();
  f.recovery.start(true);
  f.recovery.speech(false);
  f.time.advance(200);
  f.recovery.speech(true);
  f.time.advance(500);
  expect(f.releases).toBe(0);
  f.recovery.confirm();
  f.recovery.start(true);
  f.time.advance(1200);
  expect(f.releases).toBe(1);
  f.recovery.start(true);
  f.recovery.reset();
  f.time.advance(2000);
  expect(f.releases).toBe(1);
});
