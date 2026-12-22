import { afterAll, afterEach, expect, test } from 'bun:test';
import { unregisterDom, registerDom } from './web-dom';
import { fakes } from './web-fakes';
import type { Fakes } from './web-fakes';
import type { Ports } from '../../apps/web/ui/hooks';
import { connectEvents, type EventConsumer } from '../../apps/web/platform/events';

afterAll(unregisterDom);
registerDom();
const { act } = await import('react');
const { mountApp } = await import('../../apps/web/ui/mount');

let unmount = () => {};
afterEach(async () => {
  await act(async () => {
    unmount();
    await Promise.resolve();
  });
  document.body.innerHTML = '';
});

function clock() {
  let now = 0;
  const timers = new Set<{ at: number; work: () => void }>();
  return {
    after: (milliseconds: number, work: () => void) => {
      const timer = { at: now + milliseconds, work };
      timers.add(timer);
      return () => void timers.delete(timer);
    },
    advance(milliseconds: number) {
      const until = now + milliseconds;
      for (;;) {
        const next = [...timers].filter(({ at }) => at <= until).sort((a, b) => a.at - b.at)[0];
        if (!next) break;
        timers.delete(next);
        now = next.at;
        next.work();
      }
      now = until;
    },
  };
}

const settle = async () => {
  for (let i = 0; i < 80; i++) await Promise.resolve();
};

/** A server whose event streams stay open until the test ends or cuts them. */
function server() {
  const encoder = new TextEncoder();
  const streams: ReadableStreamDefaultController<Uint8Array>[] = [];
  const signals: AbortSignal[] = [];
  const paths: string[] = [];
  const state = { up: true, status: 200 };
  const fetch = ((path: string, init: RequestInit) => {
    paths.push(path);
    if (!state.up) return Promise.reject(new TypeError('Failed to fetch'));
    if (state.status !== 200) return Promise.resolve(new Response(null, { status: state.status }));
    if (path === '/v1/session')
      return Promise.resolve(Response.json({ watermark: 0, session: { id: 'ses_1' } }));
    const signal = init.signal!;
    signals.push(signal);
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        streams.push(controller);
        controller.enqueue(encoder.encode(': connected\n\n'));
        signal.addEventListener('abort', () => controller.error(new Error('aborted')), {
          once: true,
        });
      },
    });
    return Promise.resolve(new Response(body));
  }) as unknown as typeof globalThis.fetch;
  return {
    fetch,
    paths,
    signals,
    state,
    open: () => signals.filter((signal) => !signal.aborted).length,
    ping: () => streams.at(-1)!.enqueue(encoder.encode(': ping\n\n')),
    cut: () => streams.at(-1)!.close(),
  };
}

function channel() {
  const time = clock();
  const remote = server();
  const seen: boolean[] = [];
  const consumer: EventConsumer = {
    snapshot() {},
    event() {},
    reload() {},
    connection: (live) => seen.push(live),
  };
  const stream = connectEvents(consumer, { fetch: remote.fetch, after: time.after });
  const pass = async (milliseconds: number) => {
    time.advance(milliseconds);
    await settle();
  };
  return { stream, remote, seen, pass };
}

test('the event channel reports each change of its connection once', async () => {
  const { stream, remote, seen, pass } = channel();
  await settle();
  expect(seen).toEqual([false, true]);
  remote.state.up = false;
  remote.cut();
  await settle();
  await pass(1000);
  await pass(2000);
  expect(seen).toEqual([false, true, false]);
  remote.state.up = true;
  await pass(4000);
  expect(seen).toEqual([false, true, false, true]);
  stream();
});

test('a retry replaces the waiting timer and the open stream, never adding a second one', async () => {
  const { stream, remote, seen, pass } = channel();
  await settle();
  stream.retry!();
  stream.retry!();
  await settle();
  expect(remote.open()).toBe(1);
  expect(seen.at(-1)).toBe(true);
  remote.state.up = false;
  remote.cut();
  await settle();
  remote.state.up = true;
  stream.retry!();
  await settle();
  expect(seen.at(-1)).toBe(true);
  const requests = remote.paths.length;
  await pass(30_000);
  expect(remote.paths).toHaveLength(requests);
  expect(remote.open()).toBe(1);
  stream();
  stream.retry!();
  await settle();
  expect(remote.open()).toBe(0);
});

test('a stream without two server pings counts as lost and is opened again', async () => {
  const { stream, remote, seen, pass } = channel();
  await settle();
  for (let i = 0; i < 3; i++) {
    await pass(15_000);
    remote.ping();
    await settle();
  }
  expect(seen).toEqual([false, true]);
  await pass(34_000);
  expect(seen).toEqual([false, true]);
  await pass(1000);
  expect(seen).toEqual([false, true, false]);
  await pass(1000);
  expect(seen).toEqual([false, true, false, true]);
  expect(remote.open()).toBe(1);
  stream();
});

test('a request that never answers is replaced after the quiet time, or at once on a retry', async () => {
  const time = clock();
  const signals: AbortSignal[] = [];
  const seen: boolean[] = [];
  const stalled = ((_path: string, { signal }: RequestInit) => {
    signals.push(signal!);
    return new Promise<Response>((_resolve, reject) => {
      signal!.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
    });
  }) as unknown as typeof globalThis.fetch;
  const stream = connectEvents(
    { snapshot() {}, event() {}, reload() {}, connection: (live) => seen.push(live) },
    { fetch: stalled, after: time.after },
  );
  const open = () => signals.filter((signal) => !signal.aborted).length;
  time.advance(35_000);
  await settle();
  time.advance(1000);
  await settle();
  expect([signals.length, open()]).toEqual([2, 1]);
  stream.retry!();
  await settle();
  expect([signals.length, open()]).toEqual([3, 1]);
  expect(seen).toEqual([false]);
  stream();
});

test('an expired sign-in ends the channel and a retry does not reopen it', async () => {
  const { stream, remote, pass } = channel();
  await settle();
  remote.state.status = 401;
  remote.cut();
  await settle();
  await pass(1000);
  const requests = remote.paths.length;
  stream.retry!();
  await pass(60_000);
  expect(remote.paths).toHaveLength(requests);
  stream();
});

async function app() {
  const value: Fakes = fakes();
  const time = clock();
  const later = value.env.later.bind(value.env);
  value.env.later = (work, milliseconds) =>
    milliseconds === 2000 ? time.after(milliseconds, work) : later(work, milliseconds);
  let online = true;
  value.env.online = () => online;
  let retries = 0;
  let consumer: EventConsumer | undefined;
  const subscribe = value.ports.subscribe;
  value.ports.subscribe = ((next: EventConsumer) => {
    consumer = next;
    return Object.assign(subscribe(next), { retry: () => void retries++ });
  }) satisfies Ports['subscribe'];
  document.body.innerHTML = '<div id="root"></div>';
  await act(async () => {
    const root = mountApp(document, value.ports);
    unmount = () => root.unmount();
    await Bun.sleep(5);
  });
  const run = (work: () => void) =>
    act(async () => {
      work();
      await Bun.sleep(1);
    });
  return {
    value,
    retries: () => retries,
    text: () => document.body.textContent,
    field: () => document.querySelector('textarea'),
    live: (connected: boolean) => run(() => consumer!.connection!(connected)),
    signIn: () => run(() => consumer!.signIn!()),
    pass: (milliseconds: number) => run(() => time.advance(milliseconds)),
    network: (next: boolean) =>
      run(() => {
        online = next;
        value.env.refreshPage();
      }),
  };
}

test('a lost channel shows one line after two seconds and keeps the page as it is', async () => {
  const page = await app();
  const field = page.field();
  await page.live(false);
  await page.pass(1999);
  await page.live(true);
  await page.pass(5000);
  expect(page.text()).not.toContain('reach the server');
  await page.live(false);
  await page.pass(2000);
  expect(page.text()).toContain('Can’t reach the server.');
  expect(page.field()).toBe(field);
  const status = [...document.querySelectorAll('[role=status]')].find((node) =>
    node.textContent.includes('server'),
  );
  expect(status!.textContent).toBe('Can’t reach the server.');
  await page.live(true);
  expect(page.text()).not.toContain('reach the server');
  expect(page.text()).not.toContain('Try again');
});

test('the network only words the line; return and Try again connect at once', async () => {
  const page = await app();
  await page.network(false);
  expect(page.text()).not.toContain('No network connection.');
  await page.live(false);
  await page.pass(2000);
  expect(page.text()).toContain('No network connection.');
  const before = page.retries();
  await page.network(true);
  expect(page.retries()).toBe(before + 1);
  expect(page.text()).toContain('Can’t reach the server.');
  const button = [...document.querySelectorAll('button')].find(
    (node) => node.textContent === 'Try again',
  );
  await act(async () => {
    button!.click();
    await Bun.sleep(1);
  });
  expect(page.retries()).toBe(before + 2);
});

test('an expired sign-in keeps its own message without the connection line', async () => {
  const page = await app();
  await page.live(false);
  await page.signIn();
  await page.pass(5000);
  expect(page.text()).not.toContain('reach the server');
});
