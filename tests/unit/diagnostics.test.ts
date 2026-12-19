import { expect, mock, test } from 'bun:test';
import { parseId } from '@ovh/core/contracts';
import { harness } from './helpers';

test('a late diagnostic for a missing conversation publishes nothing and leaves the active conversation usable', () => {
  const { store, ids } = harness();
  const active = store.resume('/active');
  const missing = parseId('ses', ids.next('ses'));
  const cursor = store.watermark();
  const published = mock(() => {});
  const unsubscribe = store.subscribe(published);
  try {
    store.diagnostic(missing, 'live.error', {}, 'message', 'Late provider failure. '.repeat(200));
    expect(store.watermark()).toBe(cursor);
    expect(store.events(cursor)).toEqual([]);
    expect(published).not.toHaveBeenCalled();
    expect(store.conversations.selected('/active')).toBe(active.id);

    store.diagnostic(active.id, 'live.error', { providerStatus: 429 }, 'message', 'Try again');
    expect(published).toHaveBeenCalledTimes(1);
    expect(store.events(cursor)).toMatchObject([
      {
        type: 'live.error',
        sessionId: active.id,
        source: 'diagnostic',
        refs: [active.id],
        data: { providerStatus: 429, message: 'Try again' },
      },
    ]);
  } finally {
    unsubscribe();
    store.close();
  }
});
