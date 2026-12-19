import { expect, test } from 'bun:test';
import { browserDiagnostics } from '../../packages/server/src/ingress/browser-diagnostics';
import { harness } from './helpers';

test('diagnostic ingress rejects oversized, malformed and revoked requests without session writes', async () => {
  const { store } = harness();
  const session = store.resume('/diagnostics');
  const cursor = store.watermark();
  const identity = {
    kind: 'operator',
    sender: 'owner',
    valid: () => false,
    watch: () => () => {},
  } as const;
  const request = (body: string) =>
    new Request('http://localhost/v1/browser-diagnostics', { method: 'POST', body });
  try {
    expect(
      (await browserDiagnostics(request('x'.repeat(24_001)), store, session.folder, identity))
        .status,
    ).toBe(413);
    expect(browserDiagnostics(request('{'), store, session.folder, identity)).rejects.toThrow(
      'Invalid JSON body',
    );
    const batch = {
      id: '00000000-0000-4000-8000-000000000001',
      sessionId: session.id,
      clientGen: 1,
      events: [{ kind: 'offline', at: '2026-12-19T10:00:00Z' }],
    };
    expect(
      (await browserDiagnostics(request(JSON.stringify(batch)), store, session.folder, identity))
        .status,
    ).toBe(401);
    expect(store.events(cursor)).toEqual([]);
  } finally {
    store.close();
  }
});

test('offline backlog above the server rate limit retries the same batch next minute without a stored rejection receipt', async () => {
  const { BrowserDiagnostics } = await import('../../apps/web/platform/browser-diagnostics');
  const { virtualTime } = await import('./time');
  const time = virtualTime();
  const { store } = harness(undefined, time.clock);
  const session = store.resume('/diagnostics');
  const identity = {
    kind: 'operator',
    sender: 'owner',
    valid: () => true,
    watch: () => () => {},
  } as const;
  const backlog = Array.from({ length: 4 }, (_, i) => ({
    id: `00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`,
    sessionId: session.id,
    clientGen: 1,
    events: Array.from({ length: 32 }, () => ({ kind: 'offline' as const, at: time.clock.now() })),
  }));
  let stored = structuredClone(backlog);
  const statuses: number[] = [];
  const client = new BrowserDiagnostics({
    now: () => Date.parse(time.clock.now()),
    uuid: () => crypto.randomUUID(),
    online: () => true,
    read: () => backlog,
    save: (batches) => {
      stored = structuredClone(batches) as typeof backlog;
    },
    after: () => () => {},
    beacon() {},
    async send(batch) {
      const response = await browserDiagnostics(
        new Request('http://localhost/v1/browser-diagnostics', {
          method: 'POST',
          body: JSON.stringify(batch),
        }),
        store,
        session.folder,
        identity,
      );
      statuses.push(response.status);
      if (response.status === 429) expect(response.headers.get('Retry-After')).toBe('60');
      return {
        status: response.status,
        retryAfterMs: Number(response.headers.get('Retry-After')) * 1000,
      };
    },
  });
  try {
    client.begin();
    for (let i = 0; i < 4; i++) await client.flush();
    expect(statuses).toEqual([200, 200, 200, 429]);
    expect(stored).toEqual([backlog[3]!]);
    expect(store.events(0).filter((event) => event.type === 'browser.offline')).toHaveLength(96);
    time.advance(60_000);
    await client.flush();
    expect(statuses.at(-1)).toBe(200);
    expect(stored).toEqual([]);
    expect(store.events(0).filter((event) => event.type === 'browser.offline')).toHaveLength(128);
    const replay = await browserDiagnostics(
      new Request('http://localhost/v1/browser-diagnostics', {
        method: 'POST',
        body: JSON.stringify(backlog[3]),
      }),
      store,
      session.folder,
      identity,
    );
    expect(await replay.json()).toEqual({ accepted: 32 });
    expect(store.events(0).filter((event) => event.type === 'browser.offline')).toHaveLength(128);
    client.end();
  } finally {
    store.close();
  }
});
