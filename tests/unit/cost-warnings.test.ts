import { expect, test } from 'bun:test';
import { usageReport } from '@ovh/core';
import type { UsageOwner } from '@ovh/core';
import { harness } from './helpers';

const berlin = { timeZone: 'Europe/Berlin' };
const utc = { timeZone: 'UTC' };

function fixture(started: string) {
  let now = started;
  const { db, store } = harness(undefined, { now: () => now });
  const a = store.create('/voice-a').id;
  const b = store.create('/voice-b').id;
  const owner: UsageOwner = {
    sessionId: a,
    source: 'text',
    payer: 'operator',
    executionRoute: 'direct_model_api',
  };
  return {
    db,
    store,
    a,
    b,
    owner,
    at: (next: string) => {
      now = next;
    },
  };
}

test('warnings use decimal amounts before display rounding and count across pages and folders', () => {
  const start = '2026-04-01T00:00:00.000Z';
  const { db, store, a, b, owner, at } = fixture(start);
  const ledger = store.usage;
  const read = () => ledger.costWarnings({ ...utc, dailyUsd: 1, monthlyUsd: 1 }, false).periods;
  try {
    expect(ledger.costWarnings(utc, false).periods).toEqual([]);
    for (let i = 0; i < 10; i++) {
      const sessionId = i % 2 ? a : b;
      ledger.record(
        `direct-${i}`,
        { ...owner, sessionId },
        { usd: 0.1, ...(i % 2 ? { estimated: true } : {}) },
      );
    }
    for (let i = 0; i < 110; i++)
      ledger.record(
        `external-${i}`,
        {
          ...owner,
          sessionId: b,
          source: 'agent',
          payer: 'external',
          executionRoute: 'agent_managed',
        },
        { usd: 100 },
      );
    expect(read()).toMatchObject([
      { period: 'day', reached: true, reportedUsd: 0.5, estimatedUsd: 0.5, externalSamples: 110 },
      { period: 'month', reached: true, reportedUsd: 0.5, estimatedUsd: 0.5 },
    ]);
    const range = { from: start, until: '2026-05-01T00:00:00.000Z' };
    expect(usageReport(db, { ...range, offset: 0 }).nextOffset).toBe(100);
    expect(usageReport(db, { ...range, offset: 100 }).evidence).toHaveLength(20);
    store.conversations.remove(a);
    expect(read()[0]?.reached).toBe(true);
    at('2026-04-02T00:00:00.000Z');
    for (let i = 0; i < 1000; i++)
      ledger.record(`tiny-${i}`, { ...owner, sessionId: b }, { usd: 0.0000001 });
    ledger.record('just-under', { ...owner, sessionId: b }, { usd: 0.999899999999 });
    expect(read()[0]).toMatchObject({ reached: false, reportedUsd: 0.999999999999 });
    ledger.record('exactly-enough', { ...owner, sessionId: b }, { usd: 0.000000000001 });
    expect(read()[0]).toMatchObject({ reached: true, reportedUsd: 1 });
    at(range.until);
    expect(read()).toMatchObject([
      { period: 'day', reached: false, reportedUsd: null },
      { period: 'month', reached: false, reportedUsd: null },
    ]);
  } finally {
    store.close();
  }
});

test('Calendar windows follow both time changes and the first local day of a month', () => {
  const { store, at, owner } = fixture('2026-03-01T00:00:00.000Z');
  const ledger = store.usage;
  const read = (preferences = berlin) => ledger.costWarnings(preferences, true).periods;
  try {
    at('2026-03-28T22:59:59.999Z');
    ledger.record('before', owner, { usd: 1 });
    at('2026-03-28T23:00:00.000Z');
    ledger.record('spring-start', owner, { usd: 2 });
    at('2026-03-29T01:00:00.000Z');
    ledger.record('clock-forward', owner, { usd: 8 });
    at('2026-03-29T21:59:59.999Z');
    ledger.record('late', owner, { gap: 'model_usage_unconfirmed' });
    at('2026-03-29T22:00:00.000Z');
    ledger.record('spring-next', owner, { usd: 32 });
    ledger.resolve('late', { usd: 16 });
    ledger.resolve('late', { usd: 16 });
    expect(read()[0]).toMatchObject({
      from: '2026-03-29T22:00:00.000Z',
      reportedUsd: 32,
      missing: {},
    });
    expect(read(utc)[0]).toMatchObject({ reportedUsd: 56 });
    at('2026-03-29T21:59:59.999Z');
    expect(read()[0]).toMatchObject({
      from: '2026-03-28T23:00:00.000Z',
      until: '2026-03-29T22:00:00.000Z',
      reportedUsd: 26,
    });
    at('2026-10-25T01:00:00.000Z');
    expect(read()[0]).toMatchObject({
      from: '2026-10-24T22:00:00.000Z',
      until: '2026-10-25T23:00:00.000Z',
    });
    at('2026-10-31T23:00:00.000Z');
    expect(read()[1]).toMatchObject({
      from: '2026-10-31T23:00:00.000Z',
      until: '2026-11-30T23:00:00.000Z',
    });
  } finally {
    store.close();
  }
});

test('coverage, measured zero, pending confirmations, missing tariffs and separate payers stay distinct', () => {
  const started = '2026-04-15T12:05:00.000Z';
  const { store, owner } = fixture(started);
  const ledger = store.usage;
  const read = () => ledger.costWarnings({ ...utc, dailyUsd: 1 }, false);
  try {
    ledger.record('zero', owner, { usd: 0 });
    ledger.record('price', owner, { usd: 0.25, estimated: true });
    ledger.record('pending', owner, { requests: 1, gap: 'model_usage_unconfirmed' });
    ledger.record('unpriced', owner, { requests: 1, inputTokens: 100, outputTokens: 20 });
    ledger.record(
      'credits',
      { ...owner, source: 'tool' },
      { requests: 1, credits: 3, gap: 'tool_amount_unavailable' },
    );
    ledger.record('payer', { ...owner, payer: 'unknown', executionRoute: 'unknown' }, { usd: 100 });
    ledger.record('external', {
      ...owner,
      source: 'agent',
      payer: 'external',
      executionRoute: 'agent_managed',
    });
    expect(read()).toMatchObject({
      coverageSince: started,
      periods: [
        {
          from: '2026-04-15T00:00:00.000Z',
          reportedUsd: 0,
          estimatedUsd: 0.25,
          reached: false,
          externalSamples: 1,
          missing: {
            model_usage_unconfirmed: 1,
            amount_unavailable: 1,
            tool_amount_unavailable: 1,
            payer_unknown: 1,
          },
        },
      ],
    });
    ledger.resolve('pending', { usd: 0.75 });
    expect(read().periods[0]).toMatchObject({ reached: true, reportedUsd: 0.75 });
    expect(read().periods[0]?.missing).not.toHaveProperty('model_usage_unconfirmed');
    expect(read().coverageSince).toBe(started);
  } finally {
    store.close();
  }
});

test('a late final voice receipt uses the closed connection period once', () => {
  const { store, a, owner, at } = fixture('2026-04-30T23:55:00.000Z');
  const ledger = store.usage;
  const voice: UsageOwner = { ...owner, source: 'voice', providerGen: 1 };
  try {
    ledger.openVoice(voice, 0.05);
    at('2026-04-30T23:59:59.000Z');
    ledger.closeVoice(a, 1);
    at('2026-05-01T00:00:01.000Z');
    const final = {
      reporting: 'cumulative',
      seconds: 120,
      evidenceId: 'final',
      final: true,
    } as const;
    ledger.voice(a, 1, final);
    ledger.voice(a, 1, final);
    const read = () => ledger.costWarnings({ ...utc, dailyUsd: 0.1 }, false).periods[0];
    expect(read()).toMatchObject({ estimatedUsd: null, reached: false, missing: {} });
    at('2026-04-30T23:59:59.999Z');
    expect(read()).toMatchObject({ estimatedUsd: 0.1, reached: true, missing: {} });
  } finally {
    store.close();
  }
});
