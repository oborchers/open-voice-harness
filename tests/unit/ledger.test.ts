import { expect, test } from 'bun:test';
import { PlaybackLedger } from '../../apps/web/audio/ledger';
import type { AudioHeader } from '@ovh/core/contracts';

const header = (segment: number, position: number): AudioHeader => ({
  version: 1,
  clientGen: 1,
  providerGen: 1,
  playbackEpoch: 0,
  segment,
  position,
  sampleRate: 24000,
  samples: 3,
});
test('playback ledger identifies rendered source ranges rather than the newest queued segment', () => {
  const ledger = new PlaybackLedger();
  ledger.consume(100);
  expect(ledger.played).toBeUndefined();
  ledger.received(header(7, 100));
  ledger.queued(0, 3, 1);
  ledger.received(header(9, 200));
  ledger.queued(3, 3, 1);
  ledger.consume(2);
  expect(ledger.played).toEqual({ segment: 7, samplePosition: 102 });
  ledger.consume(3);
  expect(ledger.played).toEqual({ segment: 9, samplePosition: 202 });
  ledger.clear();
  expect(ledger.played).toEqual({ segment: 9, samplePosition: 202 });
  ledger.received(header(10, 500));
  ledger.queued(0, 3, 1);
  ledger.consume(3);
  expect(ledger.played).toEqual({ segment: 10, samplePosition: 503 });
  ledger.clear(true);
  expect(ledger.played).toBeUndefined();
});
test('device-rate source clock is conservative for fractional output and never invents queued samples', () => {
  const ledger = new PlaybackLedger();
  ledger.received(header(2, 100));
  ledger.queued(0, 0, 0.5);
  ledger.consume(1);
  expect(ledger.played).toBeUndefined();
  ledger.queued(0, 6, 0.5);
  ledger.consume(1);
  expect(ledger.played).toEqual({ segment: 2, samplePosition: 100 });
  ledger.consume(1);
  expect(ledger.played).toEqual({ segment: 2, samplePosition: 101 });
  ledger.consume(10);
  expect(ledger.played).toEqual({ segment: 2, samplePosition: 103 });
});
