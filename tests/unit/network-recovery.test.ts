import { expect, test } from 'bun:test';
import { Reconnect } from '../../apps/web/client/reconnect';
import { checkBrowserConnection, watchBrowserNetwork } from '../../apps/web/platform/network';
import type { ClientPorts } from '../../apps/web/client/ports';
import { virtualTime } from './time';

test('network return cancels backoff, reuses the call and ignores events after hangup', () => {
  const time = virtualTime();
  let changed!: (online: boolean) => void;
  let events!: Parameters<ClientPorts['connect']>[0];
  let connections = 0;
  let losses = 0;
  let unwatched = 0;
  const reconnect = new Reconnect(
    {
      scheduler: time.scheduler,
      networkEvents: (listener) => {
        changed = listener;
        return () => {
          unwatched++;
        };
      },
      connect(listener) {
        events = listener;
        connections++;
        return { send: () => true, close() {} };
      },
    },
    {
      open() {},
      data() {},
      lost() {
        losses++;
      },
    },
  );
  reconnect.start();
  // A dead socket can emit a failure before the browser reports radio loss.
  events.closed();
  expect(time.pending).toBe(1);
  changed(false);
  changed(false);
  expect(time.pending).toBe(0);
  const stale = events;
  time.advance(60_000);
  expect(connections).toBe(1);
  changed(true);
  changed(true);
  expect(connections).toBe(2);
  stale.closed();
  expect(losses).toBe(2);
  reconnect.connected();
  reconnect.close();
  expect(unwatched).toBe(1);
  changed(false);
  changed(true);
  time.advance(60_000);
  expect(connections).toBe(2);
  expect(time.pending).toBe(0);
});

test('a call started offline waits for online instead of opening a socket', () => {
  let changed!: (online: boolean) => void;
  let connections = 0;
  const reconnect = new Reconnect(
    {
      scheduler: virtualTime().scheduler,
      networkEvents(listener) {
        changed = listener;
        listener(false);
        return () => {};
      },
      connect() {
        connections++;
        return { send: () => true, close() {} };
      },
    },
    { open() {}, data() {}, lost() {} },
  );
  reconnect.start();
  expect(connections).toBe(0);
  changed(true);
  expect(connections).toBe(1);
  reconnect.close();
});

test('browser network observation reads online on foreground return and removes its listeners', () => {
  const view = new EventTarget();
  const document = Object.assign(new EventTarget(), { visibilityState: 'hidden' });
  const navigator = { onLine: true };
  const environment = Object.assign(view, { document, navigator });
  const online: boolean[] = [];
  const stop = watchBrowserNetwork(
    (value) => online.push(value),
    environment as unknown as Parameters<typeof watchBrowserNetwork>[1],
  );
  navigator.onLine = false;
  view.dispatchEvent(new Event('offline'));
  navigator.onLine = true;
  document.dispatchEvent(new Event('visibilitychange'));
  expect(online).toEqual([true, false]);
  document.visibilityState = 'visible';
  document.dispatchEvent(new Event('visibilitychange'));
  view.dispatchEvent(new Event('online'));
  expect(online).toEqual([true, false, true, true]);
  stop();
  navigator.onLine = false;
  view.dispatchEvent(new Event('offline'));
  document.dispatchEvent(new Event('visibilitychange'));
  expect(online).toEqual([true, false, true, true]);
});

test('foreground and pageshow check a stale online connection once and replace it only on failure', async () => {
  const time = virtualTime();
  const view = new EventTarget();
  const document = Object.assign(new EventTarget(), { visibilityState: 'visible' });
  const environment = Object.assign(view, { document, navigator: { onLine: true } });
  let connections = 0;
  let losses = 0;
  const reconnect = new Reconnect(
    {
      scheduler: time.scheduler,
      checkConnection: () => Promise.resolve(false),
      networkEvents: (changed) =>
        watchBrowserNetwork(
          changed,
          environment as unknown as Parameters<typeof watchBrowserNetwork>[1],
          () => Date.parse(time.clock.now()),
        ),
      connect() {
        connections++;
        return { send: () => true, close() {} };
      },
    },
    {
      open() {},
      data() {},
      lost() {
        losses++;
      },
    },
  );
  reconnect.start();
  document.visibilityState = 'hidden';
  document.dispatchEvent(new Event('visibilitychange'));
  time.advance(5001);
  document.visibilityState = 'visible';
  document.dispatchEvent(new Event('visibilitychange'));
  await Promise.resolve();
  expect(connections).toBe(2);
  view.dispatchEvent(new Event('pageshow'));
  expect(connections).toBe(2);
  view.dispatchEvent(new Event('pagehide'));
  time.advance(5001);
  view.dispatchEvent(new Event('pageshow'));
  await Promise.resolve();
  expect(connections).toBe(3);
  expect(losses).toBe(2);
  view.dispatchEvent(new Event('pagehide'));
  time.advance(5000);
  view.dispatchEvent(new Event('pageshow'));
  expect(connections).toBe(3);
  reconnect.close();
  view.dispatchEvent(new Event('pagehide'));
  time.advance(5001);
  view.dispatchEvent(new Event('pageshow'));
  expect(connections).toBe(3);
  expect(time.pending).toBe(0);
});

test('a stalled foreground check resumes after three seconds and a late reply cannot revive hangup', async () => {
  const time = virtualTime();
  const status = Promise.withResolvers<boolean>();
  let changed!: (online: boolean, stale?: boolean) => void;
  let connections = 0;
  const reconnect = new Reconnect(
    {
      scheduler: time.scheduler,
      networkEvents(listener) {
        changed = listener;
        return () => {};
      },
      checkConnection: () => status.promise,
      connect() {
        connections++;
        return { send: () => true, close() {} };
      },
    },
    { open() {}, data() {}, lost() {} },
  );
  reconnect.start();
  changed(true, true);
  time.advance(2999);
  expect(connections).toBe(1);
  time.advance(1);
  expect(connections).toBe(2);
  changed(true, true);
  reconnect.close();
  status.resolve(false);
  await Promise.resolve();
  time.advance(3000);
  expect(connections).toBe(2);
  expect(time.pending).toBe(0);
});

test('foreground status uses the existing call endpoint and distinguishes a disconnected or ended call', async () => {
  for (const [body, expected] of [
    [{ call: { state: 'ready' } }, true],
    [{ call: { state: 'disconnected' } }, false],
    [{ call: null }, false],
  ] as const) {
    const fetch = ((path: string, init: RequestInit) => {
      expect(path).toBe('/v1/call');
      expect(init.cache).toBe('no-store');
      expect(init.signal).toBeInstanceOf(AbortSignal);
      return Promise.resolve(Response.json(body));
    }) as unknown as typeof globalThis.fetch;
    expect(await checkBrowserConnection(fetch)).toBe(expected);
  }
  expect(
    await checkBrowserConnection((() =>
      Promise.resolve(new Response('', { status: 503 }))) as unknown as typeof globalThis.fetch),
  ).toBe(false);
});
