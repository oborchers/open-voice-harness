import { expect, spyOn, test } from 'bun:test';
import type { Event, Task } from '@ovh/core/contracts';
import { parseId } from '@ovh/core/contracts';
import { harness } from './helpers';
import { messagesFixture } from './messages-fixture';

function sequence(events: Event[]) {
  return events.map(({ type, refs, source }) => ({ type, refs, source }));
}

test('task completion publishes record, transcript and inbox in their stored order after commit', () => {
  const { store, ids } = harness();
  try {
    const session = store.resume('/test');
    const task: Task = {
      id: parseId('task', ids.next('task')),
      sessionId: session.id,
      conversationId: session.conversationId,
      state: 'running',
      data: { agent: 'worker', title: 'Run checks' },
    };
    store.putRecord(task);
    const cursor = store.watermark();
    const published: Event[] = [];
    store.subscribe((event) => {
      expect(store.record(task.id)?.state).toBe('completed');
      expect(store.conversations.history(session.id)).toHaveLength(1);
      published.push(event);
    });
    store.putRecord({
      ...task,
      state: 'completed',
      data: { ...task.data, output: 'Passed', finishedAt: '2026-12-10T12:00:00.000Z' },
    });
    const events = store.events(cursor);
    expect(sequence(events)).toEqual([
      { type: 'record.changed', refs: [task.id], source: 'runtime' },
      { type: 'conversation.transcript', refs: [session.id], source: 'runtime' },
      { type: 'inbox.changed', refs: [], source: 'runtime' },
    ]);
    expect(published).toEqual(events);
    expect(events[1]!.data).toMatchObject({ taskId: task.id, text: 'Passed' });
  } finally {
    store.close();
  }
});

test('external sender message precedes its transcript and a linked question follows it', () => {
  const f = messagesFixture();
  try {
    let cursor = f.store.watermark();
    const notice = f.messages.notify(
      { text: 'Checks passed', priority: 'pause', sender: 'worker', idempotency_key: 'notice' },
      'agent:worker',
    );
    expect(sequence(f.store.events(cursor))).toEqual([
      { type: 'record.changed', refs: [notice.message.id], source: 'runtime' },
      { type: 'inbox.changed', refs: [], source: 'runtime' },
      { type: 'conversation.transcript', refs: [f.sessionId], source: 'runtime' },
    ]);
    cursor = f.store.watermark();
    const question = f.messages.ask(
      { question: 'Which branch?', sender: 'worker', idempotency_key: 'question' },
      'agent:worker',
    );
    expect(sequence(f.store.events(cursor))).toEqual([
      { type: 'record.changed', refs: [question.message.id], source: 'runtime' },
      { type: 'inbox.changed', refs: [], source: 'runtime' },
      { type: 'conversation.transcript', refs: [f.sessionId], source: 'runtime' },
      { type: 'record.changed', refs: [question.details.requestId!], source: 'runtime' },
      { type: 'inbox.changed', refs: [], source: 'runtime' },
      { type: 'record.changed', refs: [question.details.requestId!], source: 'runtime' },
      { type: 'inbox.changed', refs: [], source: 'runtime' },
    ]);
  } finally {
    f.close();
  }
});

test('agent result transcript changes the inbox without checkpointing voice or adding memory', () => {
  const { store } = harness();
  try {
    const session = store.resume('/test');
    const checkpoint = spyOn(store.voice, 'checkpoint');
    const memory = spyOn(store.conversation, 'append');
    const cursor = store.watermark();
    store.transcript(session.id, {
      role: 'agent',
      origin: 'agent',
      hearing: 'received',
      text: 'Passed',
      toolEvent: {
        kind: 'agent_result',
        source: 'worker',
        tool: 'agent_submit',
        state: 'completed',
      },
    });
    expect(sequence(store.events(cursor))).toEqual([
      { type: 'conversation.transcript', refs: [session.id], source: 'runtime' },
      { type: 'inbox.changed', refs: [], source: 'runtime' },
    ]);
    expect(checkpoint).not.toHaveBeenCalled();
    expect(memory).not.toHaveBeenCalled();
    const afterResult = store.watermark();
    expect(
      store.transcript(session.id, {
        role: 'user',
        origin: 'typed',
        hearing: 'received',
        text: '',
      }),
    ).toBeUndefined();
    expect(store.events(afterResult)).toEqual([]);
    expect(checkpoint).not.toHaveBeenCalled();
    expect(memory).not.toHaveBeenCalled();
    checkpoint.mockRestore();
    memory.mockRestore();
  } finally {
    store.close();
  }
});
