import { expect, test } from 'bun:test';
import { cleanup, launch, workspace } from './mcp-helpers';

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
      return response.json();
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
    const periods = (await (await fetch(report)).json()).periods;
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
