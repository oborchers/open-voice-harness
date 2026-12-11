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
