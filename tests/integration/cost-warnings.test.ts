import { expect, test } from 'bun:test';
import type { CostWarnings } from '@ovh/core/contracts';
import { join } from 'node:path';
import { mkdirSync } from 'node:fs';
import { costPeriods, costWarningReport, type UsageOwner } from '@ovh/core';
import { configuration } from '@ovh/server';
import { costWarningSettings } from '../../packages/server/src/bootstrap/cost-warnings';
import { readDatabaseSnapshot } from '../../packages/server/src/platform/database';
import { clock } from '../../packages/server/src/platform/runtime';
import { cleanup, launch, put, workspace } from './mcp-helpers';

test('cost warnings default to off and can be set independently across server restarts', async () => {
  const options = workspace();
  try {
    let runtime = launch(options);
    const endpoint = () => new URL('/v1/settings/cost-warnings', runtime.url);
    const put = (value: object, confirmed = true) =>
      fetch(endpoint(), {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          ...(confirmed ? { Origin: endpoint().origin } : {}),
        },
        body: JSON.stringify(value),
      });
    const read = async () => {
      const response = await fetch(endpoint());
      expect(response.status).toBe(200);
      expect(response.headers.get('Cache-Control')).toBe('no-store');
      return (await response.json()) as CostWarnings;
    };
    expect(await read()).toMatchObject({ preferences: { timeZone: 'UTC' }, periods: [] });
    expect((await put({ timeZone: 'UTC', dailyUsd: 1 }, false)).status).toBe(403);
    expect((await put({ timeZone: 'Moon/Sea', dailyUsd: 1 })).status).toBe(400);
    expect((await put({ timeZone: 'UTC', dailyUsd: 0 })).status).toBe(400);
    expect((await put({ timeZone: 'Europe/Berlin', dailyUsd: 1 })).status).toBe(200);
    expect(await read()).toMatchObject({
      preferences: { timeZone: 'Europe/Berlin', dailyUsd: 1 },
      periods: [{ period: 'day', thresholdUsd: 1, reached: false, reportedUsd: null }],
    });
    runtime.close();
    runtime = launch(options);
    expect(await read()).toMatchObject({
      preferences: { timeZone: 'Europe/Berlin', dailyUsd: 1 },
      periods: [{ period: 'day', reached: false }],
    });
    expect((await put({ timeZone: 'Europe/Berlin', monthlyUsd: 2 })).status).toBe(200);
    expect(await read()).toMatchObject({
      preferences: { timeZone: 'Europe/Berlin', monthlyUsd: 2 },
      periods: [{ period: 'month', thresholdUsd: 2, reached: false }],
    });
    const report = new URL(endpoint());
    report.searchParams.set('includeDisabled', 'true');
    const periods = ((await (await fetch(report)).json()) as CostWarnings).periods;
    expect(periods).toMatchObject([
      { period: 'day', thresholdUsd: null, reached: false },
      { period: 'month', thresholdUsd: 2, reached: false },
    ]);
  } finally {
    cleanup
      .splice(0)
      .reverse()
      .forEach((close) => close());
  }
});

test('both calendar periods keep a single snapshot while receipts arrive between batches', async () => {
  const options = workspace();
  try {
    const runtime = launch(options);
    const { store } = runtime;
    const window = costPeriods(clock.now(), { timeZone: 'UTC', dailyUsd: 4, monthlyUsd: 4 });
    const owner: UsageOwner = {
      sessionId: store.conversations.selected(options.cwd)!,
      source: 'text',
      payer: 'operator',
      executionRoute: 'direct_model_api',
    };
    store.transaction(() => {
      for (let i = 0; i < 600; i++) store.usage.record(`charge-${i}`, owner, { usd: 0.005 });
      store.usage.record('pending', owner, { requests: 1, gap: 'model_usage_unconfirmed' });
    });
    const path = configuration(options).statePath;
    let batches = 0;
    const initial = await readDatabaseSnapshot(path, (db) =>
      costWarningReport(db, window, () => {
        if (++batches === 1) {
          store.usage.resolve('pending', { usd: 1 });
          store.usage.record('parallel', owner, { usd: 2 });
        }
        return Promise.resolve();
      }),
    );
    expect(batches).toBeGreaterThan(1);
    expect(initial).toMatchObject([
      { period: 'day', reportedUsd: 3, missing: { model_usage_unconfirmed: 1 }, reached: false },
      { period: 'month', reportedUsd: 3, missing: { model_usage_unconfirmed: 1 }, reached: false },
    ]);
    const revised = await readDatabaseSnapshot(path, (db) =>
      costWarningReport(db, window, () => Promise.resolve()),
    );
    expect(revised).toMatchObject([
      { period: 'day', reportedUsd: 6, missing: {}, reached: true },
      { period: 'month', reportedUsd: 6, missing: {}, reached: true },
    ]);
    const settings = costWarningSettings({ home: options.home, statePath: path }, store.usage);
    const saved = await settings.set({ timeZone: 'UTC', dailyUsd: 4, monthlyUsd: 4 });
    store.usage.record('parallel', owner, { usd: 2 });
    const [tablet, phone] = await Promise.all([settings.get(true), settings.get(false)]);
    expect(tablet.periods).toBe(saved.periods);
    expect(phone.periods[0]).toBe(saved.periods[0]);
    store.usage.record('new', owner, { usd: 1 });
    const reading = settings.get(false);
    store.usage.record('newer', owner, { usd: 1 });
    const newer = settings.get(true);
    expect((await reading).periods.map(({ reportedUsd }) => reportedUsd)).toEqual([7, 7]);
    expect((await newer).periods.map(({ reportedUsd }) => reportedUsd)).toEqual([8, 8]);
  } finally {
    cleanup
      .splice(0)
      .reverse()
      .forEach((close) => close());
  }
});

test('a malformed saved preference is visible and saving new preferences restores warnings', async () => {
  const options = workspace();
  put(join(options.home, 'state/cost-warnings.toml'), 'dailyUsd = ');
  try {
    const runtime = launch(options);
    const endpoint = new URL('/v1/settings/cost-warnings', runtime.url);
    const read = async () => (await (await fetch(endpoint)).json()) as CostWarnings;
    expect(await read()).toMatchObject({
      preferencesAvailable: false,
      preferences: { timeZone: 'UTC' },
      periods: [],
    });
    endpoint.searchParams.set('includeDisabled', 'true');
    const invalid = await read();
    expect(invalid.preferencesAvailable).toBe(false);
    expect(invalid.periods).toHaveLength(2);
    const saved = await fetch(endpoint, {
      method: 'PUT',
      headers: { Origin: endpoint.origin },
      body: JSON.stringify({ timeZone: 'UTC', dailyUsd: 1 }),
    });
    expect(saved.status).toBe(200);
    expect(await read()).toMatchObject({
      preferencesAvailable: true,
      preferences: { timeZone: 'UTC', dailyUsd: 1 },
    });
  } finally {
    cleanup
      .splice(0)
      .reverse()
      .forEach((close) => close());
  }
});

test('a filesystem error reading preferences does not look like the default off state', async () => {
  const options = workspace();
  mkdirSync(join(options.home, 'state/cost-warnings.toml'), { recursive: true });
  try {
    const runtime = launch(options);
    const endpoint = new URL('/v1/settings/cost-warnings', runtime.url);
    const response = await fetch(endpoint);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ preferencesAvailable: false, periods: [] });
  } finally {
    cleanup
      .splice(0)
      .reverse()
      .forEach((close) => close());
  }
});
