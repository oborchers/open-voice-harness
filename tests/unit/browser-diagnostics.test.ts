import { expect, test } from 'bun:test';
import { parseId } from '@ovh/core/contracts';
import type { AudioWelcome, BrowserDiagnosticBatch } from '@ovh/core/contracts';
import { BrowserDiagnostics } from '../../apps/web/platform/browser-diagnostics';
import { parseBrowserDiagnosticBatch } from '@ovh/core';
import { harness } from './helpers';
import { virtualTime } from './time';

function fixture() {
  const time = virtualTime();
  let online = false;
  let accepted = true;
  let stored: BrowserDiagnosticBatch[] = [];
  const sent: BrowserDiagnosticBatch[] = [];
  const beacons: BrowserDiagnosticBatch[] = [];
  let seq = 0;
  const env = {
    now: () => Date.parse(time.clock.now()),
    uuid: () => `00000000-0000-4000-8000-${String(++seq).padStart(12, '0')}`,
    online: () => online,
    read: () => structuredClone(stored),
    save: (batches: BrowserDiagnosticBatch[]) => {
      stored = structuredClone(batches);
    },
    send: (batch: BrowserDiagnosticBatch) => {
      sent.push(structuredClone(batch));
      return Promise.resolve({ status: accepted ? 200 : 503 });
    },
    beacon: (batch: BrowserDiagnosticBatch) => {
      beacons.push(structuredClone(batch));
    },
    after: (ms: number, work: () => void) => time.scheduler.after(ms, work),
  };
  const welcome = { diagnosticSessionId: `ses_${'1'.repeat(26)}`, clientGen: 1 } as AudioWelcome;
  return {
    time,
    env,
    sent,
    beacons,
    welcome,
    online: () => {
      online = true;
    },
    reject: () => {
      accepted = false;
    },
    stored: () => stored,
  };
}

test('offline events retain original timestamps and session through reconnect and reload', async () => {
  const f = fixture();
  const first = new BrowserDiagnostics(f.env);
  first.begin();
  first.record({ kind: 'audio_context', audioState: 'running' });
  first.bind(f.welcome);
  first.record({ kind: 'offline', online: false });
  f.time.advance(5000);
  await first.flush();
  expect(f.sent).toHaveLength(0);
  expect(f.stored()[0]!.events.map((event) => event.at)).toEqual([
    '2026-12-10T12:00:00.000Z',
    '2026-12-10T12:00:00.000Z',
  ]);
  const restored = new BrowserDiagnostics(f.env);
  restored.begin();
  restored.bind({
    ...f.welcome,
    diagnosticSessionId: parseId('ses', `ses_${'2'.repeat(26)}`),
    clientGen: 2,
  });
  restored.record({ kind: 'online', online: true });
  f.online();
  await restored.flush();
  await restored.flush();
  expect(f.sent.map((batch) => batch.sessionId)).toEqual([
    f.welcome.diagnosticSessionId!,
    parseId('ses', `ses_${'2'.repeat(26)}`),
  ]);
  expect(f.stored()).toHaveLength(0);
});

test('unload and failed requests retry immutable batches for server deduplication', async () => {
  const f = fixture();
  f.online();
  f.reject();
  const diagnostics = new BrowserDiagnostics(f.env);
  diagnostics.begin();
  diagnostics.bind(f.welcome);
  diagnostics.record({ kind: 'pagehide', persisted: true });
  await diagnostics.flush(true);
  diagnostics.record({ kind: 'pageshow', persisted: true });
  await diagnostics.flush();
  expect(f.sent[0]).toEqual(f.beacons[0]);
  diagnostics.record({
    kind: 'earcon',
    name: 'ended',
    outcome: 'skipped',
    reason: 'buffer_missing',
  });
  await diagnostics.flush();
  expect(f.sent[1]).toEqual(f.sent[0]);
});

test('an ended call reports its last sound to its own session after the next call began', () => {
  const f = fixture();
  const diagnostics = new BrowserDiagnostics(f.env);
  const first = diagnostics.begin();
  diagnostics.bind(f.welcome);
  const second = diagnostics.begin();
  diagnostics.bind({ ...f.welcome, clientGen: f.welcome.clientGen + 1 });
  first.record({ kind: 'earcon', name: 'ended', outcome: 'ended' });
  first.end();
  first.record({ kind: 'offline' });
  second.record({ kind: 'online' });
  expect(
    f.stored().flatMap((batch) => batch.events.map(({ kind }) => [batch.clientGen, kind])),
  ).toEqual([
    [f.welcome.clientGen, 'earcon'],
    [f.welcome.clientGen + 1, 'online'],
  ]);
});

test('capture is limited to calls, 120 events per minute and 128 queued events', () => {
  const f = fixture();
  const diagnostics = new BrowserDiagnostics(f.env);
  diagnostics.record({ kind: 'offline' });
  diagnostics.begin();
  diagnostics.bind(f.welcome);
  for (let i = 0; i < 200; i++) diagnostics.record({ kind: 'offline' });
  expect(f.stored().flatMap((batch) => batch.events)).toHaveLength(120);
  f.time.advance(60_000);
  for (let i = 0; i < 20; i++) diagnostics.record({ kind: 'online' });
  expect(f.stored().flatMap((batch) => batch.events)).toHaveLength(128);
  diagnostics.end();
  diagnostics.record({ kind: 'offline' });
  expect(f.stored().flatMap((batch) => batch.events)).toHaveLength(128);
});

test('server validates fixed vocabulary, writes diagnostic events and bounds session rate', () => {
  const { store } = harness();
  const session = store.resume('/diagnostics');
  const batch = parseBrowserDiagnosticBatch({
    id: '00000000-0000-4000-8000-000000000001',
    sessionId: session.id,
    clientGen: 1,
    events: [{ kind: 'pagehide', at: '2026-12-19T10:00:00Z', persisted: false }],
  });
  expect(() =>
    parseBrowserDiagnosticBatch({
      ...batch,
      events: [{ ...batch.events[0], text: 'not allowed' }],
    }),
  ).toThrow();
  expect(() =>
    parseBrowserDiagnosticBatch({ ...batch, events: Array(33).fill(batch.events[0]) }),
  ).toThrow();
  for (let i = 0; i < 120; i++) expect(store.browserDiagnostics(batch)).toBe(1);
  expect(() => store.browserDiagnostics(batch)).toThrow('Browser diagnostic rate limit');
  const events = store.events(0).filter((event) => event.type === 'browser.pagehide');
  expect(events).toHaveLength(120);
  expect(events[0]).toMatchObject({
    sessionId: session.id,
    source: 'diagnostic',
    data: {
      kind: 'pagehide',
      at: '2026-12-19T10:00:00Z',
      persisted: false,
      clientGen: 1,
    },
  });
  store.close();
});

test('page observers preserve cached-page evidence, visibility and network events', async () => {
  const { watchDiagnosticPage } = await import('../../apps/web/platform/browser-diagnostics');
  const f = fixture();
  const diagnostics = new BrowserDiagnostics(f.env);
  diagnostics.begin();
  diagnostics.bind(f.welcome);
  const view = Object.assign(new EventTarget(), {
    navigator: { onLine: false },
    document: Object.assign(new EventTarget(), { visibilityState: 'hidden', hidden: true }),
  });
  watchDiagnosticPage(diagnostics, view as unknown as typeof globalThis);
  view.dispatchEvent(Object.assign(new Event('pagehide'), { persisted: true }));
  view.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }));
  view.document.dispatchEvent(new Event('visibilitychange'));
  view.dispatchEvent(new Event('offline'));
  view.navigator.onLine = true;
  f.online();
  view.dispatchEvent(new Event('online'));
  // Beacon snapshots seal earlier batches; drain all queued groups.
  for (let remaining = f.stored().length; remaining > 0; remaining--) await diagnostics.flush();
  await diagnostics.flush();
  const events = f.sent.flatMap((batch) => batch.events);
  expect(events.map((event) => event.kind)).toEqual([
    'pagehide',
    'pageshow',
    'visibilitychange',
    'offline',
    'online',
  ]);
  expect(events[0]).toMatchObject({ persisted: true, online: false });
  expect(events[2]).toMatchObject({ visibility: 'hidden' });
});

test('a permanently rejected queue head does not block later valid reports', async () => {
  const f = fixture();
  f.online();
  let requests = 0;
  const diagnostics = new BrowserDiagnostics({
    ...f.env,
    send(batch) {
      f.sent.push(structuredClone(batch));
      return Promise.resolve({ status: ++requests === 1 ? 404 : 200 });
    },
  });
  diagnostics.begin();
  diagnostics.bind(f.welcome);
  diagnostics.record({ kind: 'pagehide', persisted: false });
  await diagnostics.flush(true);
  diagnostics.record({ kind: 'online', online: true });
  await diagnostics.flush();
  expect(f.stored()).toHaveLength(1);
  await diagnostics.flush();
  expect(f.sent.map((batch) => batch.events[0].kind)).toEqual(['pagehide', 'online']);
  expect(f.stored()).toEqual([]);
  diagnostics.end();
  expect(f.time.pending).toBe(0);
});

test('rate-limited batches respect Retry-After and finish draining after hangup', async () => {
  const f = fixture();
  f.online();
  let status = 429;
  const diagnostics = new BrowserDiagnostics({
    ...f.env,
    send: () => Promise.resolve({ status, retryAfterMs: 60_000 }),
  });
  diagnostics.begin();
  diagnostics.bind(f.welcome);
  diagnostics.record({ kind: 'offline' });
  await diagnostics.flush();
  f.time.advance(59_999);
  expect(f.time.pending).toBe(1);
  expect(f.stored()).toHaveLength(1);
  diagnostics.end();
  await Promise.resolve();
  expect(f.time.pending).toBe(1);
  status = 200;
  f.time.advance(60_000);
  await Promise.resolve();
  expect(f.time.pending).toBe(0);
  expect(f.stored()).toHaveLength(0);
});

test('an authentication failure arriving after hangup leaves no retry timer', async () => {
  const f = fixture();
  f.online();
  const pending = Promise.withResolvers<{ status: number }>();
  const diagnostics = new BrowserDiagnostics({ ...f.env, send: () => pending.promise });
  diagnostics.begin();
  diagnostics.bind(f.welcome);
  diagnostics.record({ kind: 'earcon', name: 'ended', outcome: 'started' });
  const sending = diagnostics.flush();
  diagnostics.end();
  pending.resolve({ status: 401 });
  await sending;
  expect(f.stored()).toHaveLength(1);
  expect(f.time.pending).toBe(0);
});

test('corrupt tab storage cannot break setup and restored queues contain at most 128 events', () => {
  const f = fixture();
  for (const value of [null, {}, 'invalid', [null, {}, { events: false }]]) {
    const diagnostics = new BrowserDiagnostics({ ...f.env, read: () => value });
    diagnostics.begin();
    diagnostics.bind(f.welcome);
    diagnostics.record({ kind: 'online' });
    expect(f.stored().flatMap((batch) => batch.events)).toHaveLength(1);
  }
  expect(
    () =>
      new BrowserDiagnostics({
        ...f.env,
        read() {
          throw new Error('Storage unavailable');
        },
      }),
  ).not.toThrow();
  const batch = {
    id: '00000000-0000-4000-8000-000000000001',
    sessionId: f.welcome.diagnosticSessionId!,
    clientGen: 1,
    events: Array.from({ length: 64 }, () => ({
      kind: 'offline' as const,
      at: f.time.clock.now(),
    })),
  };
  new BrowserDiagnostics({
    ...f.env,
    read: () => [{ ...batch, events: [] }, ...Array.from({ length: 10 }, () => batch)],
  });
  expect(f.stored().flatMap((entry) => entry.events)).toHaveLength(128);
  expect(f.stored().every((entry) => entry.events.length <= 32)).toBe(true);
});
