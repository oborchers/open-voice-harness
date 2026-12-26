/** The upper bound of what one call cost, by the cause of each open amount. Nothing is paid. */
import { expect, test } from 'bun:test';
import { boundUsd, type Billed } from '../live/tool-choice/cost-bound';

type Entry = Billed['usage']['evidence'][number];

const entry = (change: Partial<Entry>): Entry => ({
  id: 'id',
  time: '2030-01-02T10:00:00.000Z',
  source: 'voice',
  payer: 'operator',
  executionRoute: 'direct_model_api',
  sessionId: 'session' as Entry['sessionId'],
  providerGen: 1,
  ...change,
});
const reasoning = entry({ source: 'reasoning', usd: 0.004 });
const unconfirmed = 'final_connection_usage_unconfirmed';

/** A call that ended 36 seconds after its provider session opened, at 0.05 USD per minute. */
const billed = (evidence: Entry[], change: Partial<Billed> = {}) =>
  boundUsd({
    usage: { evidence, nextOffset: null } as Billed['usage'],
    until: '2030-01-02T10:00:36.000Z',
    usdPerMinute: 0.05,
    allowanceUsd: 0,
    atRest: true,
    ...change,
  });

test('counts unreported voice time for as long as each provider session can have lasted', () => {
  const open = entry({ gap: unconfirmed });
  const first = entry({ usd: 0.0125, seconds: 15 });
  expect(billed([open, first, reasoning])).toBeCloseTo(0.03 + 0.004);
  // More reported than measured counts as reported.
  expect(billed([open, entry({ usd: 0.04 })])).toBeCloseTo(0.04);
  // A final count closes the session.
  expect(billed([first, reasoning])).toBeCloseTo(0.0165);
  const later = entry({ gap: unconfirmed, providerGen: 2, time: '2030-01-02T10:00:24.000Z' });
  expect(billed([open, later])).toBeCloseTo(0.03 + 0.01);
});

test('counts a voice billed by tokens at the allowance of its adapter', () => {
  const evidence = [
    entry({ gap: unconfirmed }),
    entry({ usd: 0.01, gap: 'token_pricing_incomplete' }),
    entry({ source: 'text', includedIn: 'id', requests: 1 }),
  ];
  expect(billed(evidence, { usdPerMinute: null, allowanceUsd: 0.018 })).toBeCloseTo(0.018);
  expect(billed([entry({ usd: 0.02 })], { allowanceUsd: 0.018 })).toBeCloseTo(0.02);
});

test('bounds a broken off call that is billed by time all the same', () => {
  expect(billed([entry({ gap: unconfirmed })], { atRest: false })).toBeCloseTo(0.03);
});

test('has no bound when an open amount has no limit', () => {
  const open = entry({ gap: unconfirmed });
  for (const [evidence, change] of [
    [[open], { usdPerMinute: null }],
    [[open, entry({ source: 'reasoning', gap: 'model_usage_unconfirmed' })], {}],
    [[open, entry({ source: 'tool', requests: 1 })], {}],
    [[open, entry({ payer: 'unknown' })], {}],
    [[open, entry({ gap: 'usage_crosses_period_boundary' })], {}],
    [[open, entry({ gap: 'usage_crosses_period_boundary' })], { allowanceUsd: 0.01 }],
    // A broken off call can have left a step unreported, which no allowance holds.
    [[open, entry({ usd: 0.01 })], { allowanceUsd: 0.01, atRest: false }],
    [[reasoning], {}],
  ] as [Entry[], Partial<Billed>][])
    expect(billed(evidence, change)).toBeUndefined();
  const usage = { evidence: [open], nextOffset: 100 } as Billed['usage'];
  expect(billed([], { usage })).toBeUndefined();
});
