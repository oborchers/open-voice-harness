import { expect, test } from 'bun:test';
import { parseId } from '@ovh/core/contracts';
import { ToolCalls } from '../../packages/core/src/tool-calls';
import { harness } from './helpers';

test('tool correlation keeps a Responses or client call across generations and separates connection and local scopes', () => {
  const { store, ids } = harness();
  const id = store.create('/test').id;
  try {
    const journal = new ToolCalls(store, id, ids);
    const input = {
      providerCallId: 'same',
      providerGen: 1,
      name: 'effect',
      input: {},
    };
    const gpt = journal.prepare({ ...input, scope: 'live:gpt-live' });
    expect(journal.prepare({ ...input, providerGen: 2, scope: 'live:gpt-live' })).toEqual({
      ...gpt,
      fresh: false,
    });
    for (const scope of ['live:gemini-live:2', 'live:gemini-live:3', 'builtin', 'http', 'typed'])
      expect(journal.prepare({ ...input, scope }).fresh).toBe(true);
    expect(store.calls(id)).toHaveLength(6);
  } finally {
    store.close();
  }
});

test('cancellation ignores a missing call and keeps an already cancelled call terminal', () => {
  const { store, ids } = harness();
  const id = store.create('/test').id;
  try {
    const journal = new ToolCalls(store, id, ids);
    const { call } = journal.prepare({
      scope: 'live:fixture',
      providerCallId: 'native',
      providerGen: 1,
      name: 'effect',
      input: {},
    });
    journal.cancel(parseId('call', ids.next('call')));
    expect(store.calls(id)).toMatchObject([{ id: call.id, state: 'requested' }]);
    journal.cancel(call.id);
    journal.cancel(call.id);
    expect(store.calls(id)).toMatchObject([{ id: call.id, state: 'cancelled' }]);
  } finally {
    store.close();
  }
});
