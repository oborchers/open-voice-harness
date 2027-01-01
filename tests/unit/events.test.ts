import { expect, test } from 'bun:test';
import { eventStream } from '../../packages/server/src/ingress/events';
import { harness } from './helpers';

test('event stream abort and cancellation release subscriptions, replay drops old sequences', async () => {
  const { store } = harness();
  const session = store.resume('/project');
  const original = store.subscribe.bind(store);
  store.subscribe = (listener) => {
    listener(store.events(0)[0]!);
    return original(listener);
  };
  const controller = new AbortController();
  const response = eventStream(store, 0, controller.signal);
  const reader = response.body!.getReader();
  await reader.read();
  await reader.read();
  controller.abort();
  expect((await reader.read()).done).toBe(true);
  store.connect(session.id, 'client');
  const aborted = new AbortController();
  aborted.abort();
  const early = eventStream(store, store.watermark(), aborted.signal);
  await early.body!.cancel();
  const cancelled = eventStream(store, store.watermark(), new AbortController().signal);
  await cancelled.body!.cancel();
  store.close();
});

test('cookie event subscription expires and cancels its watcher exactly once', async () => {
  const { store } = harness();
  store.resume('/project');
  let expire = () => {};
  let unwatched = 0;
  const response = eventStream(store, store.watermark(), new AbortController().signal, {
    limit: 10000,
    watch(callback) {
      expire = callback;
      return () => {
        unwatched++;
      };
    },
  });
  const reader = response.body!.getReader();
  await reader.read();
  expire();
  expect((await reader.read()).done).toBe(true);
  expect(unwatched).toBe(1);
  store.close();
});

test('a slow event reader keeps one cursor and can catch up from durable events', async () => {
  const { store } = harness();
  const { id } = store.create('/test');
  const controller = new AbortController();
  const reader = eventStream(store, 0, controller.signal).body!.getReader();
  const read = store.workspace.feed.bind(store.workspace);
  const sizes: number[] = [];
  store.workspace.feed = (cursor, limit, session) => {
    const events = read(cursor, limit, session);
    sizes.push(events.length);
    return events;
  };
  try {
    await reader.read();
    for (let i = 0; i < 500; i++) store.recordEvent(id, 'test.event', { i });
    expect(sizes.filter((size) => size > 1)).toEqual([]);
    sizes.length = 0;
    for (let seq = 1; seq <= 501; seq++) {
      const frame = new TextDecoder().decode((await reader.read()).value);
      expect(frame).toStartWith(`id: ${seq}\n`);
    }
    expect(sizes).toEqual(Array<number>(501).fill(1));
  } finally {
    controller.abort();
    await reader.cancel();
    store.close();
  }
});

test('a reader overtaken by retention closes so it can request a fresh snapshot', async () => {
  let now = '2026-10-01T00:00:00.000Z';
  const { store } = harness(undefined, { now: () => now });
  store.create('/test');
  const signal = new AbortController().signal;
  const reader = eventStream(store, 0, signal).body!.getReader();
  try {
    await reader.read();
    now = '2026-11-02T00:00:00.000Z';
    store.prune();
    expect((await reader.read()).done).toBe(true);
    expect(() => eventStream(store, 0, signal)).toThrow('cursor expired');
  } finally {
    await reader.cancel();
    store.close();
  }
});

test('an event reader closes if its authorization expires while registering the watcher', async () => {
  const { store } = harness();
  store.create('/test');
  let unwatched = 0;
  try {
    const response = eventStream(store, 0, new AbortController().signal, {
      watch(expired) {
        expired();
        expired();
        return () => {
          unwatched++;
        };
      },
    });
    expect((await response.body!.getReader().read()).done).toBe(true);
    expect(unwatched).toBe(1);
  } finally {
    store.close();
  }
});

test('a stream with a closed event store reports the underlying read error', async () => {
  const { store } = harness();
  store.create('/test');
  const reader = eventStream(store, 0, new AbortController().signal).body!.getReader();
  await reader.read();
  store.close();
  const [read] = await Promise.allSettled([reader.read()]);
  expect(read?.status).toBe('rejected');
  if (read?.status === 'rejected') expect(String(read.reason)).toContain('closed');
});

test('a stream checks the credential before pulling and again before putting stored data on the wire', async () => {
  for (const expiresDuringRead of [false, true]) {
    const { store } = harness();
    store.resume('/project');
    let valid = true;
    const stream = eventStream(store, 0, new AbortController().signal, {
      valid: () => valid,
    });
    const reader = stream.body!.getReader();
    await reader.read();
    if (expiresDuringRead) {
      const feed = store.workspace.feed.bind(store.workspace);
      store.workspace.feed = (...args) => {
        valid = false;
        return feed(...args);
      };
    } else {
      valid = false;
    }
    expect((await reader.read()).done).toBe(true);
    store.close();
  }
});

test('an idle stream pings until it closes, and an expired access ends it', async () => {
  const { store } = harness();
  const { id } = store.create('/test');
  const timers = new Set<() => void>();
  const scheduler = {
    after(milliseconds: number, work: () => void) {
      expect(milliseconds).toBe(15_000);
      timers.add(work);
      return () => void timers.delete(work);
    },
  };
  const fire = () => [...timers].forEach((work) => work());
  const controller = new AbortController();
  let valid = true;
  const reader = eventStream(store, store.watermark(), controller.signal, {
    scheduler,
    valid: () => valid,
  }).body!.getReader();
  const next = async () => new TextDecoder().decode((await reader.read()).value);
  await next();
  const idle = next();
  await Bun.sleep(1);
  const events = store.events(0, 100).length;
  fire();
  expect(await idle).toBe(': ping\n\n');
  expect(store.events(0, 100)).toHaveLength(events);
  expect(timers.size).toBe(0);
  const real = next();
  await Bun.sleep(1);
  store.recordEvent(id, 'test.event', {});
  expect(await real).toContain('test.event');
  expect(timers.size).toBe(0);
  const last = reader.read();
  await Bun.sleep(1);
  valid = false;
  fire();
  expect((await last).done).toBe(true);
  expect(timers.size).toBe(0);

  const closed = eventStream(store, store.watermark(), controller.signal, {
    scheduler,
  }).body!.getReader();
  await closed.read();
  const waiting = closed.read();
  await Bun.sleep(1);
  controller.abort();
  await waiting;
  expect(timers.size).toBe(0);
  store.close();
});
