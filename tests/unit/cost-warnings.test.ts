import { expect, test } from 'bun:test';
import { costPeriods, costWarningReport, usageReport } from '@ovh/core';
import type { CostWarningPreferences } from '@ovh/core/contracts';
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
    async warnings(this: void, preferences: CostWarningPreferences, includeDisabled: boolean) {
      const windows = costPeriods(now, preferences).filter(
        ({ thresholdUsd }) => includeDisabled || thresholdUsd !== null,
      );
      const periods = await costWarningReport(db, windows, () => Promise.resolve());
      return { periods, coverageSince: store.usage.coverageSince };
    },
    at: (next: string) => {
      now = next;
    },
  };
}

test('warnings use decimal amounts before display rounding and count across pages and folders', async () => {
  const start = '2026-04-01T00:00:00.000Z';
  const { db, store, a, b, owner, at, warnings } = fixture(start);
  const ledger = store.usage;
  const read = async () => (await warnings({ ...utc, dailyUsd: 1, monthlyUsd: 1 }, false)).periods;
  try {
    expect((await warnings(utc, false)).periods).toEqual([]);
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
    expect(await read()).toMatchObject([
      { period: 'day', reached: true, reportedUsd: 0.5, estimatedUsd: 0.5, externalSamples: 110 },
      { period: 'month', reached: true, reportedUsd: 0.5, estimatedUsd: 0.5 },
    ]);
    const range = { from: start, until: '2026-05-01T00:00:00.000Z' };
    expect(usageReport(db, { ...range, offset: 0 }).nextOffset).toBe(100);
    expect(usageReport(db, { ...range, offset: 100 }).evidence).toHaveLength(20);
    store.conversations.remove(a);
    expect((await read())[0]?.reached).toBe(true);
    at('2026-04-02T00:00:00.000Z');
    for (let i = 0; i < 1000; i++)
      ledger.record(`tiny-${i}`, { ...owner, sessionId: b }, { usd: 0.0000001 });
    ledger.record('just-under', { ...owner, sessionId: b }, { usd: 0.999899999999 });
    expect((await read())[0]).toMatchObject({ reached: false, reportedUsd: 0.999999999999 });
    ledger.record('exactly-enough', { ...owner, sessionId: b }, { usd: 0.000000000001 });
    expect((await read())[0]).toMatchObject({ reached: true, reportedUsd: 1 });
    at(range.until);
    expect(await read()).toMatchObject([
      { period: 'day', reached: false, reportedUsd: null },
      { period: 'month', reached: false, reportedUsd: null },
    ]);
  } finally {
    store.close();
  }
});

test('Calendar windows follow both time changes and the first local day of a month', async () => {
  const { store, at, owner, warnings } = fixture('2026-03-01T00:00:00.000Z');
  const ledger = store.usage;
  const read = async (preferences = berlin) => (await warnings(preferences, true)).periods;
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
    expect((await read())[0]).toMatchObject({
      from: '2026-03-29T22:00:00.000Z',
      reportedUsd: 32,
      missing: {},
    });
    expect((await read(utc))[0]).toMatchObject({ reportedUsd: 56 });
    at('2026-03-29T21:59:59.999Z');
    expect((await read())[0]).toMatchObject({
      from: '2026-03-28T23:00:00.000Z',
      until: '2026-03-29T22:00:00.000Z',
      reportedUsd: 26,
    });
    at('2026-10-25T01:00:00.000Z');
    expect((await read())[0]).toMatchObject({
      from: '2026-10-24T22:00:00.000Z',
      until: '2026-10-25T23:00:00.000Z',
    });
    at('2026-10-31T23:00:00.000Z');
    expect((await read())[1]).toMatchObject({
      from: '2026-10-31T23:00:00.000Z',
      until: '2026-11-30T23:00:00.000Z',
    });
  } finally {
    store.close();
  }
});

test('coverage, measured zero, pending confirmations, missing tariffs and separate payers stay distinct', async () => {
  const started = '2026-04-15T12:05:00.000Z';
  const { store, owner, warnings } = fixture(started);
  const ledger = store.usage;
  const read = () => warnings({ ...utc, dailyUsd: 1 }, false);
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
    expect(await read()).toMatchObject({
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
    expect((await read()).periods[0]).toMatchObject({ reached: true, reportedUsd: 0.75 });
    expect((await read()).periods[0]?.missing).not.toHaveProperty('model_usage_unconfirmed');
    expect((await read()).coverageSince).toBe(started);
  } finally {
    store.close();
  }
});

test('a late final voice receipt uses the closed connection period once', async () => {
  const { store, a, owner, at, warnings } = fixture('2026-04-30T23:55:00.000Z');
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
    const read = async () => (await warnings({ ...utc, dailyUsd: 0.1 }, false)).periods[0];
    expect(await read()).toMatchObject({ estimatedUsd: null, reached: false, missing: {} });
    at('2026-04-30T23:59:59.999Z');
    expect(await read()).toMatchObject({ estimatedUsd: 0.1, reached: true, missing: {} });
  } finally {
    store.close();
  }
});

test('periods count the same evidence differently when a live connection spans a boundary', async () => {
  const { store, a, b, owner, at, warnings } = fixture('2026-04-30T23:55:00.000Z');
  const ledger = store.usage;
  const voice: UsageOwner = { ...owner, source: 'voice', providerGen: 1 };
  try {
    ledger.openVoice(voice, null);
    ledger.openVoice({ ...voice, providerGen: 2 }, null);
    ledger.openVoice({ ...voice, sessionId: b }, null);
    ledger.closeVoice(a, 2);
    ledger.voice(a, 1, { reporting: 'cumulative', usd: 0.1 });
    at('2026-05-01T00:00:01.000Z');
    ledger.closeVoice(b, 1);
    ledger.voice(a, 1, { reporting: 'cumulative', usd: 0.2 });
    at('2026-05-01T23:59:59.999Z');
    ledger.voice(a, 1, { reporting: 'cumulative', usd: 0.3 });
    at('2026-05-02T00:00:01.000Z');
    ledger.voice(a, 1, { reporting: 'cumulative', usd: 0.4 });
    ledger.record('later-text', owner, { usd: 8 });
    at('2026-05-01T23:59:59.999Z');
    expect((await warnings({ ...utc, dailyUsd: 1, monthlyUsd: 1 }, false)).periods).toMatchObject([
      {
        period: 'day',
        reportedUsd: 0.1,
        reached: false,
        missing: {
          final_connection_usage_unconfirmed: 1,
          connection_usage_pending: 1,
          usage_crosses_period_boundary: 2,
        },
      },
      {
        period: 'month',
        reportedUsd: 8.2,
        reached: true,
        missing: {
          final_connection_usage_unconfirmed: 1,
          connection_usage_pending: 1,
          usage_crosses_period_boundary: 1,
        },
      },
    ]);
  } finally {
    store.close();
  }
});

test('the smallest separately recorded decimal remains an amount', async () => {
  const { store, owner, warnings } = fixture('2026-05-01T12:05:00.000Z');
  try {
    store.usage.record('smallest', owner, { usd: Number.MIN_VALUE, estimated: true });
    const report = await warnings({ ...utc, dailyUsd: Number.MIN_VALUE }, false);
    expect(report.periods[0]).toMatchObject({
      reached: true,
      estimatedUsd: Number.MIN_VALUE,
      reportedUsd: null,
    });
  } finally {
    store.close();
  }
});

test('a later voice amount leaves earlier unmetered standby visible once', async () => {
  const { store, a, owner, warnings } = fixture('2026-04-15T12:05:00.000Z');
  const ledger = store.usage;
  const gap = 'standby_usage_unavailable';
  try {
    ledger.openVoice({ ...owner, source: 'voice', providerGen: 1 }, 0.05);
    ledger.voiceGap(a, 99, gap);
    ledger.voiceGap(a, 1, gap);
    ledger.voiceGap(a, 1, gap);
    ledger.voice(a, 1, { reporting: 'cumulative', seconds: 60, final: true });
    const read = await warnings({ ...utc, dailyUsd: 0.05 }, false);
    expect(read.periods[0]).toMatchObject({
      reached: true,
      estimatedUsd: 0.05,
      missing: { standby_usage_unavailable: 1 },
    });
  } finally {
    store.close();
  }
  expect(() => ledger.voiceGap(a, 1, gap)).not.toThrow();
});
