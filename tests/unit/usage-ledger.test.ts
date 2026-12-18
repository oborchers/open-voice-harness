import { expect, test } from 'bun:test';
import { usageReport } from '@ovh/core';
import type { UsageOwner } from '@ovh/core';
import { database, harness } from './helpers';

const december = '2026-12-31T23:59:00.000Z';
const january = '2027-01-01T00:00:00.000Z';
const end = '2027-02-01T00:00:00.000Z';

function fixture() {
  let now = december;
  const { store, db } = harness(undefined, { now: () => now });
  const a = store.create('/first').id;
  const b = store.create('/second').id;
  const voice = (sessionId = a, providerGen = 1): UsageOwner => ({
    source: 'voice',
    payer: 'operator',
    executionRoute: 'direct_model_api',
    sessionId,
    providerGen,
    provider: 'fixture',
    model: 'same-model',
  });
  return {
    store,
    db,
    a,
    b,
    voice,
    at: (time: string) => {
      now = time;
    },
    report: (from = december, until = end, offset = 0) => usageReport(db, { from, until, offset }),
  };
}

test('replays are idempotent and only new cumulative consumption enters the next month', () => {
  const { store, a, b, voice, at, report } = fixture();
  try {
    store.usage.openVoice(voice(), null);
    store.usage.openVoice(voice(b), null);
    store.usage.openVoice(voice(a, 2), null);
    at('2026-12-31T23:59:59.000Z');
    const before = {
      reporting: 'cumulative',
      seconds: 6,
      usd: 0.1,
      evidenceId: 'earlier',
    } as const;
    store.usage.voice(a, 1, before);
    store.usage.voice(b, 1, { ...before, usd: 0.3, final: true });
    store.usage.voice(a, 2, { ...before, usd: 0.2, final: true });
    at(january);
    store.usage.voice(a, 1, before);
    store.usage.voice(a, 1, { ...before, evidenceId: 'midnight-reading' });
    at('2027-01-01T00:00:05.000Z');
    store.usage.voice(a, 1, { ...before, usd: 0.17, evidenceId: 'final', final: true });
    store.usage.voice(a, 1, { ...before, usd: 0.17, evidenceId: 'final', final: true });
    expect(report(december, january).knownUsd).toBeCloseTo(0.6);
    const next = report(january);
    expect(next.knownUsd).toBeCloseTo(0.07);
    expect(next.complete).toBe(true);
    expect(next.totals[0]?.seconds).toBe(0);
    expect(next.evidence.filter(({ usd }) => usd !== undefined)).toMatchObject([
      { providerGen: 1, sessionId: a, since: january },
    ]);
  } finally {
    store.close();
  }
});

test('missing final evidence, unpriced tokens and an ambiguous boundary stay visible', () => {
  const { store, a, voice, report, at } = fixture();
  try {
    store.usage.openVoice(voice(), 0.6);
    store.usage.voice(a, 1, { reporting: 'cumulative' });
    at(january);
    store.usage.voice(a, 1, { reporting: 'cumulative', seconds: 10 });
    store.usage.voice(a, 1, { reporting: 'cumulative', seconds: 9 });
    store.usage.voice(a, 99, { reporting: 'delta', usd: 10 });
    const direct = { ...voice(), source: 'reasoning' } as const;
    const external = {
      ...direct,
      source: 'agent',
      payer: 'external',
      executionRoute: 'agent_managed',
    } as const;
    store.usage.record(
      'unknown',
      direct,
      { requests: 1, gap: 'model_usage_unconfirmed' },
      december,
    );
    store.usage.record('external', external, { usd: 2 });
    store.usage.record('unpriced', direct, { requests: 1, inputTokens: 2, outputTokens: 3 });
    store.usage.record('payer', { ...direct, payer: 'unknown', executionRoute: 'unknown' });
    expect(report(december, january)).toMatchObject({ complete: false, knownUsd: 0 });
    const all = report();
    expect(all.knownUsd).toBeCloseTo(0.1);
    expect(all.complete).toBe(false);
    expect(all.totals.map(({ missing }) => missing)).toContainEqual({
      connection_usage_pending: 1,
    });
    expect(all.totals.map(({ missing }) => missing)).toContainEqual({
      amount_unavailable: 1,
      model_usage_unconfirmed: 1,
    });
    expect(all.totals.map(({ missing }) => missing)).toContainEqual({ payer_unknown: 1 });
    expect(
      report(january).evidence.some(({ gap }) => gap === 'usage_crosses_period_boundary'),
    ).toBe(true);
  } finally {
    store.close();
  }
});

test('identical costs with different receipt IDs count, and paged evidence matches all totals', () => {
  const { store, a, voice, report, at } = fixture();
  try {
    store.usage.openVoice(voice(), null);
    at(january);
    const delta = { reporting: 'delta', estimated: true, usd: 0.07 } as const;
    store.usage.voice(a, 1, { ...delta, evidenceId: 'one' });
    store.usage.voice(a, 1, { ...delta, evidenceId: 'one' });
    store.usage.voice(a, 1, { ...delta, evidenceId: 'two' });
    store.usage.voice(a, 1, delta);
    expect(report(january)).toMatchObject({ knownUsd: 0.21000000000000002, nextOffset: null });
    for (let i = 0; i < 256; i++)
      store.usage.record(
        'fixture-' + i,
        { ...voice(), source: 'text' },
        { requests: 1, usd: 0.125 },
      );
    const page = report(january, end, 200);
    expect(page.evidence).toHaveLength(60);
    expect(page.knownUsd).toBeCloseTo(32.21);
    expect(page.nextOffset).toBeNull();
    expect(report(january).nextOffset).toBe(100);
    expect(report('2026-12-30T00:00:00.000Z').complete).toBe(false);
  } finally {
    store.close();
  }
});

test('reporting detects a database from before collection and ignores late writes after shutdown', () => {
  const range = { from: december, until: january, offset: 0 };
  const old = database();
  try {
    expect(usageReport(old, range)).toMatchObject({ complete: false, coverageSince: null });
    expect(usageReport(undefined, range)).toMatchObject({ complete: false, evidence: [] });
  } finally {
    old.close();
  }
  const { store, a, voice } = fixture();
  store.close();
  expect(() => {
    store.usage.record('late', voice());
    store.usage.resolve('late', {});
    store.usage.openVoice(voice(), null);
    store.usage.voice(a, 1, { reporting: 'cumulative', usd: 0.2 });
  }).not.toThrow();
});

test('a connection awaiting its final receipt leaves only overlapping periods incomplete', () => {
  const { store, a, voice, report, at } = fixture();
  const half = '2027-01-01T00:02:00.000Z';
  try {
    store.usage.openVoice(voice(), 0.6);
    at('2026-12-31T23:59:59.000Z');
    store.usage.voice(a, 1, { reporting: 'cumulative', seconds: 5, evidenceId: 'earlier' });
    at(half);
    expect(report(january, half)).toMatchObject({
      complete: false,
      knownUsd: 0,
      evidence: [{ gap: 'connection_usage_pending' }],
    });
    store.usage.closeVoice(a, 1);
    expect(report(january, half).complete).toBe(false);
    expect(report(end, '2027-03-01T00:00:00.000Z')).toMatchObject({ complete: true, evidence: [] });
    store.usage.voice(a, 1, {
      reporting: 'cumulative',
      seconds: 126,
      evidenceId: 'final',
      final: true,
    });
    expect(report(january, half)).toMatchObject({
      complete: false,
      knownUsd: 0,
      evidence: [{ gap: 'usage_crosses_period_boundary' }],
    });
  } finally {
    store.close();
  }
});

test('restart bounds interrupted connections by observations from the previous process', () => {
  const { store, a, voice, at, report } = fixture();
  try {
    store.usage.openVoice(voice(), 0.6);
    at(january);
    store.usage.voice(a, 1, { reporting: 'cumulative', seconds: 5 });
    at(end);
    store.usage.restart();
    expect(report(end, '2027-03-01T00:00:00.000Z')).toMatchObject({ complete: true, evidence: [] });
    expect(report(december, january).complete).toBe(false);
  } finally {
    store.close();
  }
});

test('a provider amount upgrades an estimate and the same model receipt still counts once', () => {
  const { store, voice, report } = fixture();
  try {
    const owner = { ...voice(), source: 'text' } as const;
    store.usage.resolve('missing', { usd: 2 });
    store.usage.record('turn', owner, { requests: 1, gap: 'model_usage_unconfirmed' });
    store.usage.resolve('turn', { inputTokens: 2, usd: 0.15, estimated: true });
    store.usage.resolve('turn', { usd: 0.03 });
    store.usage.resolve('turn', { usd: 3 });
    store.usage.resolve('turn', { usd: 0.15, estimated: true });
    expect(report().totals).toMatchObject([
      { requests: 1, inputTokens: 2, estimatedUsd: 0, reportedUsd: 0.03 },
    ]);
  } finally {
    store.close();
  }
});

test('an active connection awaits usage, a closed connection can lack final usage', () => {
  const { store, a, voice, report } = fixture();
  try {
    store.usage.openVoice(voice(), 0.05);
    expect(store.usage.conversation(a, december).totals[0]?.missing).toEqual({
      connection_usage_pending: 1,
    });
    expect(report().evidence[0]?.gap).toBe('connection_usage_pending');
    store.usage.closeVoice(a, 1);
    expect(store.usage.conversation(a, december).totals[0]?.missing).toEqual({
      final_connection_usage_unconfirmed: 1,
    });
    store.usage.voice(a, 1, { reporting: 'cumulative', seconds: 10, final: true });
    expect(store.usage.conversation(a, december).totals[0]?.missing).toEqual({});
  } finally {
    store.close();
  }
});

test('restart changes an open connection from pending to missing final usage', () => {
  const { store, a, voice, report } = fixture();
  try {
    store.usage.openVoice(voice(), 0.05);
    expect(store.usage.conversation(a, december).totals[0]?.missing).toEqual({
      connection_usage_pending: 1,
    });
    store.usage.restart();
    expect(store.usage.conversation(a, december).totals[0]?.missing).toEqual({
      final_connection_usage_unconfirmed: 1,
    });
    expect(report().evidence[0]?.gap).toBe('final_connection_usage_unconfirmed');
  } finally {
    store.close();
  }
});
