import { expect, test } from 'bun:test';
import { conversationApi } from '../../packages/server/src/ingress/conversation-api';
import { harness } from './helpers';

for (const reason of ['abort', 'revoke'] as const) {
  test(`an in-flight history search stops when the request is told to ${reason}`, async () => {
    const { store } = harness();
    const folder = '/fixture';
    const { id } = store.create(folder);
    try {
      for (let number = 0; number < 2300; number++)
        store.transcript(id, {
          role: 'user',
          origin: 'typed',
          hearing: 'received',
          text: number === 2299 ? 'Final match' : `Line ${number}`,
        });
      const signal = new AbortController();
      let valid = true;
      let yields = 0;
      const route = conversationApi({
        store,
        folder,
        control: { current: () => id, callRunning: () => false, select() {}, remove() {} },
        liveReady() {},
        searchYield: () => {
          yields++;
          if (reason === 'abort') signal.abort();
          else valid = false;
          return Promise.resolve();
        },
      });
      const response = await route(
        new Request('http://localhost/v1/conversations/search?q=match', { signal: signal.signal }),
        { principal: 'fixture', valid: () => valid },
      );
      expect(yields).toBe(1);
      expect(response?.status).toBe(reason === 'abort' ? 499 : 401);
      expect(await response?.text()).not.toContain('Final match');
      expect(store.conversations.selected(folder)).toBe(id);
    } finally {
      store.close();
    }
  });
}

test('search passes the first conversation batch and skips a history deleted while it is being read', async () => {
  const { store } = harness();
  const folder = '/fixture';
  try {
    const first = store.create(folder);
    store.conversations.rename(folder, first.conversationId, 'Oldest');
    store.transcript(first.id, {
      role: 'user',
      origin: 'typed',
      hearing: 'received',
      text: 'Needle in oldest',
    });
    for (let number = 0; number < 33; number++) store.create(folder);
    const removed = store.create(folder);
    store.transcript(removed.id, {
      role: 'user',
      origin: 'typed',
      hearing: 'received',
      text: 'Needle in deleted history',
    });
    for (let number = 0; number < 2300; number++)
      store.transcript(removed.id, {
        role: 'user',
        origin: 'typed',
        hearing: 'received',
        text: `Line ${number}`,
      });
    store.conversations.select(folder, first.id);

    const paused = Promise.withResolvers<void>();
    const resumed = Promise.withResolvers<boolean>();
    const search = store.conversations.search(folder, { text: 'needle', limit: 20 }, () => {
      paused.resolve();
      return resumed.promise;
    });
    await paused.promise;
    store.conversations.remove(removed.id);
    resumed.resolve(true);
    expect((await search)?.hits.map((hit) => hit.conversation.id)).toEqual([first.conversationId]);
  } finally {
    store.close();
  }
});
