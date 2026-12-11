import { expect, test } from 'bun:test';
import type { LiveSocketEvents } from '@ovh/core/contracts';
import reconstructedEvents from '../fixtures/provider-close-events.json';
import { observeProviderClose } from '../live/provider-close';

// Reconstructed provider sequence: saved OpenRouter reports contain no raw event stream.
// Multiple periodic usage updates precede the explicit session.closed acknowledgment.
test('probe waits for session.closed despite intermediate usage and transport close', async () => {
  let incoming!: LiveSocketEvents;
  const forwarded: string[] = [];
  let transportClosed = false;
  const observer = observeProviderClose({
    open(events) {
      incoming = events;
      return { send: () => true, close() {} };
    },
  });
  observer.sockets.open({
    open() {},
    message: (raw) => forwarded.push(raw),
    error() {},
    closed() {
      transportClosed = true;
    },
  });
  let released = false;
  void observer.done.then(() => {
    released = true;
  });
  for (const event of reconstructedEvents.slice(0, -1)) {
    incoming.message(JSON.stringify(event));
    await Promise.resolve();
    expect(observer.acknowledged).toBe(false);
    expect(released).toBe(false);
  }
  incoming.closed();
  await Promise.resolve();
  expect(transportClosed).toBe(true);
  expect(observer.acknowledged).toBe(false);
  expect(released).toBe(false);
  incoming.message(JSON.stringify(reconstructedEvents.at(-1)));
  await observer.done;
  expect(observer.acknowledged).toBe(true);
  expect(released).toBe(true);
  expect(forwarded).toEqual(reconstructedEvents.map((event) => JSON.stringify(event)));
});
