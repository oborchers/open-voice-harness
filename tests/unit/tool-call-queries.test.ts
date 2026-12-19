import { expect, test } from 'bun:test';
import { parseId } from '@ovh/core/contracts';
import { ToolCalls } from '../../packages/core/src/tool-calls';
import { harness } from './helpers';

test('unscoped interruption selects voice calls without a task and excludes typed calls', () => {
  const { store, ids } = harness();
  const id = store.create('/test').id;
  try {
    const journal = new ToolCalls(store, id, ids);
    const input = { scope: 'live:fixture', providerGen: 1, name: 'effect', input: {} };
    const { call } = journal.prepare({ ...input, providerCallId: 'voice' });
    journal.prepare({
      ...input,
      providerCallId: 'task',
      taskId: parseId('task', ids.next('task')),
    });
    journal.prepare({
      ...input,
      providerCallId: 'typed',
      typedMessageId: parseId('txt', ids.next('txt')),
    });
    expect(store.toolCallQueries.interruptedCalls(id, false)).toEqual([call]);
    expect(store.interruptedCalls(id, false)).toEqual([call]);
  } finally {
    store.close();
  }
});

test('active voice tools omit requested calls until execution has started', () => {
  const { store, ids } = harness();
  const id = store.create('/test').id;
  try {
    const journal = new ToolCalls(store, id, ids);
    const { call } = journal.prepare({
      scope: 'live:fixture',
      providerCallId: 'voice',
      providerGen: 1,
      name: 'effect',
      input: {},
    });
    expect(store.toolCallQueries.hasLiveCalls(id)).toBe(true);
    expect(store.toolCallQueries.activeTools(id)).toEqual([]);
    const startedAt = '2026-12-10T12:00:00.000Z';
    expect(journal.running(call, startedAt)).toBe(true);
    expect(store.toolCallQueries.activeTools(id)).toEqual([
      { id: call.id, name: 'effect', startedAt },
    ]);
    expect(store.voice.activeTools(id)).toEqual(store.toolCallQueries.activeTools(id));
  } finally {
    store.close();
  }
});
