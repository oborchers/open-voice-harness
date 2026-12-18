import { expect, test } from 'bun:test';
import { conversationId, externalEnvelope, OperatorInbox } from '@ovh/core';
import { parseId } from '@ovh/core/contracts';
import type { TranscriptInput } from '@ovh/core/contracts';
import { messagesFixture } from './messages-fixture';

function fixture() {
  const f = messagesFixture();
  const inbox = new OperatorInbox(f.store, '/test', f.time.clock);
  const taskId = parseId('task', f.ids.next('task'));
  const task = {
    id: taskId,
    sessionId: f.sessionId,
    conversationId: conversationId(f.sessionId),
    state: 'completed' as const,
    data: {
      agent: 'worker',
      title: 'Write report',
      noticePending: true,
      output: 'Done',
      finishedAt: f.time.clock.now(),
    },
  };
  f.store.putRecord(task);
  const say = (input: Partial<TranscriptInput> & Pick<TranscriptInput, 'role' | 'origin'>) =>
    f.store.transcript(f.sessionId, {
      hearing: input.role === 'user' ? 'received' : 'uncertain',
      text: 'text',
      ...input,
    });
  const retrieve = (
    result: 'completed' | 'failed' = 'completed',
    detail: string = JSON.stringify({ task_id: taskId }),
    tool = 'agent_result',
  ) => {
    const toolEvent = {
      kind: 'tool_call' as const,
      callId: parseId('call', f.ids.next('call')),
      source: 'Runtime',
      tool,
      state: 'running' as const,
      detail,
    };
    f.store.transcript(f.sessionId, {
      role: 'agent',
      origin: 'agent',
      hearing: 'received',
      text: '',
      toolEvent,
    });
    f.store.transcript(f.sessionId, {
      role: 'agent',
      origin: 'agent',
      hearing: 'received',
      text: '',
      toolEvent: { ...toolEvent, kind: 'tool_result', state: result },
    });
  };
  const read = () => inbox.page('result', null).items[0]!.readState;
  const settleSpoken = (outcome: 'uncertain' | 'interrupted', speak: boolean) => {
    const item = f.delivery.take('pause')!;
    f.delivery.settle(item.attemptId, { outcome: 'accepted' });
    if (speak) say({ role: 'assistant', origin: 'voice' });
    f.delivery.settle(item.attemptId, { outcome });
  };
  return { ...f, inbox, taskId, task, say, retrieve, read, settleSpoken };
}

function toolReplyFixture() {
  const f = messagesFixture();
  const inbox = new OperatorInbox(f.store, '/test', f.time.clock);
  const id = parseId('call', f.ids.next('call'));
  const time = f.clock.now();
  f.store.putRecord({
    id,
    sessionId: f.sessionId,
    state: 'succeeded',
    data: {
      scope: 'live:1',
      providerCallId: 'original',
      providerGen: 1,
      name: 'ask_session',
      input: {},
      remoteTask: {
        server: 'fixture',
        endpoint: 'fixture',
        account: 'fixture',
        tool: 'ask_session',
        state: 'completed',
        taskId: 'remote-task',
        createdAt: time,
        result: { text: 'The other session answered.' },
      },
    },
  });
  const notify = (state: 'completed' | 'input_required', text: string) =>
    f.messages.toolResult(
      'fixture',
      externalEnvelope(f.store, f.sessionId, {
        id,
        kind: 'tool_result',
        source: 'fixture',
        time,
        text,
      }),
      { kind: 'task_reply', state, source: 'fixture', tool: 'ask_session', callId: id },
    );
  const complete = () => notify('completed', 'The other session answered.');
  const speak = () =>
    f.store.transcript(f.sessionId, {
      role: 'assistant',
      origin: 'voice',
      hearing: 'uncertain',
      text: 'A spoken update.',
    });
  const read = () => inbox.page('result', null).items[0]!.readState;
  return { ...f, inbox, notify, complete, speak, read };
}

for (const outcome of ['uncertain', 'interrupted'] as const) {
  test(`an ask_session reply is read after speech even when delivery ends ${outcome}`, () => {
    const f = toolReplyFixture();
    try {
      f.complete();
      const item = f.delivery.take('pause')!;
      f.delivery.settle(item.attemptId, { outcome: 'accepted' });
      expect(f.read()).toBe('unread');
      f.speak();
      const start = f.store.watermark();
      f.delivery.settle(item.attemptId, { outcome });
      expect(f.read()).toBe('read');
      expect(f.inbox.status()).toMatchObject({ unreadCount: 0 });
      expect(f.store.events(start).some((event) => event.type === 'inbox.changed')).toBe(true);
    } finally {
      f.close();
    }
  });
}

for (const muted of [false, true]) {
  test(`an ask_session reply stays unread ${muted ? 'with sound off' : 'without speech'}`, () => {
    const f = toolReplyFixture();
    try {
      f.complete();
      const item = f.delivery.take('pause')!;
      f.delivery.settle(item.attemptId, { outcome: 'accepted' });
      if (muted) {
        f.store.resultReading.setSound(f.sessionId, true);
        f.speak();
      }
      f.delivery.settle(item.attemptId, { outcome: 'uncertain' });
      expect(f.read()).toBe('unread');
    } finally {
      f.close();
    }
  });
}

test('speaking a request for input does not mark a later reply to the same call read', () => {
  const f = toolReplyFixture();
  try {
    f.notify('input_required', 'The other session needs input.');
    const item = f.delivery.take('pause')!;
    f.delivery.settle(item.attemptId, { outcome: 'accepted' });
    f.complete();
    f.speak();
    f.delivery.settle(item.attemptId, { outcome: 'interrupted' });
    expect(f.read()).toBe('unread');
  } finally {
    f.close();
  }
});

for (const outcome of ['uncertain', 'interrupted'] as const) {
  test(`a spoken result that began playing is read when delivery ends ${outcome}`, () => {
    const f = fixture();
    try {
      expect(f.read()).toBe('unread');
      const start = f.store.watermark();
      f.settleSpoken(outcome, true);
      expect(f.read()).toBe('read');
      expect(f.inbox.status()).toMatchObject({ unreadCount: 0 });
      expect(f.store.events(start).some((event) => event.type === 'inbox.changed')).toBe(true);
    } finally {
      f.close();
    }
  });
}

test('a spoken result whose playback never began stays unread', () => {
  const f = fixture();
  try {
    f.settleSpoken('uncertain', false);
    expect(f.read()).toBe('unread');
    expect(f.inbox.status()).toMatchObject({ unreadCount: 1 });
  } finally {
    f.close();
  }
});

test('a silent notice and a refused injection do not mark the result', () => {
  const f = fixture();
  try {
    const item = f.delivery.take('pause')!;
    f.say({ role: 'assistant', origin: 'voice' });
    f.delivery.settle(item.attemptId, { outcome: 'uncertain' });
    expect(f.read()).toBe('unread');
  } finally {
    f.close();
  }
});

test('a new revision of the result is unread again', () => {
  const f = fixture();
  try {
    f.settleSpoken('uncertain', true);
    expect(f.read()).toBe('read');
    f.store.putRecord({ ...f.task, data: { ...f.task.data, output: 'Second run' } });
    f.store.transcript(f.sessionId, {
      role: 'agent',
      origin: 'agent',
      hearing: 'uncertain',
      text: 'Second run',
      taskId: f.taskId,
      toolEvent: { kind: 'agent_result', tool: 'agent_submit', state: 'completed' },
    });
    expect(f.read()).toBe('unread');
    expect(f.inbox.status()).toMatchObject({ unreadCount: 1 });
  } finally {
    f.close();
  }
});

test('reading never overrides a choice made for the same revision', () => {
  const f = fixture();
  try {
    const item = f.inbox.page('result', null).items[0]!;
    const change = (readState: 'read' | 'unread') =>
      f.inbox.setRead(item.id, { readState, readRevision: item.readRevision! });
    change('read');
    change('unread');
    f.settleSpoken('uncertain', true);
    expect(f.read()).toBe('unread');
  } finally {
    f.close();
  }
});

test('an answer after retrieving the result marks it read, a bare retrieval does not', () => {
  const f = fixture();
  try {
    f.say({ role: 'user', origin: 'voice' });
    f.retrieve();
    expect(f.read()).toBe('unread');
    f.say({ role: 'assistant', origin: 'voice', text: 'Hier das Ergebnis' });
    expect(f.read()).toBe('read');
    expect(f.inbox.status()).toMatchObject({ unreadCount: 0 });
  } finally {
    f.close();
  }
});

test('a typed answer marks the retrieved result read, a later unrelated answer does not repeat it', () => {
  const f = fixture();
  try {
    f.retrieve();
    f.say({ role: 'assistant', origin: 'typed', hearing: 'received' });
    expect(f.read()).toBe('read');
    const item = f.inbox.page('result', null).items[0]!;
    f.inbox.setRead(item.id, { readState: 'unread', readRevision: item.readRevision! });
    f.say({ role: 'assistant', origin: 'voice' });
    expect(f.read()).toBe('unread');
  } finally {
    f.close();
  }
});

test('a user turn between retrieval and answer keeps the result unread', () => {
  const f = fixture();
  try {
    f.retrieve();
    f.say({ role: 'user', origin: 'voice' });
    f.say({ role: 'assistant', origin: 'voice' });
    expect(f.read()).toBe('unread');
  } finally {
    f.close();
  }
});

test('a failed retrieval does not mark the result read', () => {
  const f = fixture();
  try {
    f.retrieve('failed');
    f.say({ role: 'assistant', origin: 'voice', text: 'Der Abruf ist fehlgeschlagen' });
    expect(f.read()).toBe('unread');
  } finally {
    f.close();
  }
});

test('an earlier unknown status becomes read when the same revision is delivered', () => {
  const f = fixture();
  try {
    const item = f.inbox.page('result', null).items[0]!;
    f.db
      .query("INSERT INTO inbox_read_preferences(record_id,revision,state) VALUES(?,?,'unknown')")
      .run(item.id, item.readRevision!);
    expect(f.read()).toBe('unknown');
    f.settleSpoken('uncertain', true);
    expect(f.read()).toBe('read');
  } finally {
    f.close();
  }
});

test('retrievals with unusable input or another tool never mark a result', () => {
  const f = fixture();
  try {
    f.retrieve('completed', 'not json');
    f.retrieve('completed', JSON.stringify({ task_id: 7 }));
    f.retrieve('completed', JSON.stringify({ task_id: 'task_nope' }));
    f.retrieve('completed', JSON.stringify({ task_id: f.taskId }), 'agent_status');
    f.retrieve('completed', JSON.stringify({ task_id: parseId('task', f.ids.next('task')) }));
    f.say({ role: 'assistant', origin: 'voice' });
    expect(f.read()).toBe('unread');
  } finally {
    f.close();
  }
});

test('an answer to the first turn without earlier entries marks nothing', () => {
  const f = fixture();
  try {
    f.say({ role: 'assistant', origin: 'typed', hearing: 'received' });
    expect(f.read()).toBe('unread');
  } finally {
    f.close();
  }
});

test('a retrieval followed by many tool entries is still linked, but not beyond the search window', () => {
  for (const [count, expected] of [
    [25, 'read'],
    [70, 'unread'],
  ] as const) {
    const f = fixture();
    try {
      f.retrieve();
      for (let i = 0; i < count; i++) f.retrieve('completed', '{}', 'agent_list');
      f.say({ role: 'assistant', origin: 'voice' });
      expect(f.read()).toBe(expected);
    } finally {
      f.close();
    }
  }
});

test('a spoken result stays unread while the sound is off, however delivery ends', () => {
  for (const outcome of ['uncertain', 'interrupted'] as const) {
    const f = fixture();
    try {
      f.store.resultReading.setSound(f.sessionId, true);
      f.settleSpoken(outcome, true);
      expect(f.read()).toBe('unread');
      expect(f.inbox.status()).toMatchObject({ unreadCount: 1 });
    } finally {
      f.close();
    }
  }
});

test('turning the sound on in the middle of a spoken result does not make it read', () => {
  const f = fixture();
  try {
    const item = f.delivery.take('pause')!;
    f.delivery.settle(item.attemptId, { outcome: 'accepted' });
    f.time.advance(1000);
    f.store.resultReading.setSound(f.sessionId, true);
    f.time.advance(1000);
    f.store.resultReading.setSound(f.sessionId, false);
    f.time.advance(1000);
    f.say({ role: 'assistant', origin: 'voice' });
    f.delivery.settle(item.attemptId, { outcome: 'uncertain' });
    expect(f.read()).toBe('unread');
  } finally {
    f.close();
  }
});

test('a spoken result is read when the sound was on again before the delivery began', () => {
  const f = fixture();
  try {
    f.store.resultReading.setSound(f.sessionId, true);
    f.time.advance(1000);
    f.store.resultReading.setSound(f.sessionId, false);
    f.time.advance(1000);
    f.settleSpoken('uncertain', true);
    expect(f.read()).toBe('read');
  } finally {
    f.close();
  }
});

test('an answer after retrieving the result does not mark it read while the sound is off', () => {
  const f = fixture();
  try {
    f.say({ role: 'user', origin: 'voice' });
    f.retrieve();
    f.store.resultReading.setSound(f.sessionId, true);
    f.say({ role: 'assistant', origin: 'voice', text: 'Hier das Ergebnis' });
    expect(f.read()).toBe('unread');
    expect(f.inbox.status()).toMatchObject({ unreadCount: 1 });
  } finally {
    f.close();
  }
});

test('sound turned on after a retrieval does not make the answer read, a later retrieval does', () => {
  const f = fixture();
  try {
    f.store.resultReading.setSound(f.sessionId, true);
    f.time.advance(1000);
    f.retrieve();
    f.time.advance(1000);
    f.store.resultReading.setSound(f.sessionId, false);
    f.say({ role: 'assistant', origin: 'voice' });
    expect(f.read()).toBe('unread');
    f.time.advance(1000);
    f.say({ role: 'user', origin: 'voice' });
    f.retrieve();
    f.say({ role: 'assistant', origin: 'voice' });
    expect(f.read()).toBe('read');
  } finally {
    f.close();
  }
});

test('a typed answer marks the result read with the sound off, because it appears on screen', () => {
  const f = fixture();
  try {
    f.store.resultReading.setSound(f.sessionId, true);
    f.retrieve();
    f.say({ role: 'assistant', origin: 'typed', hearing: 'received' });
    expect(f.read()).toBe('read');
  } finally {
    f.close();
  }
});

test('a new call starts with the sound on', () => {
  const f = fixture();
  try {
    f.store.resultReading.setSound(f.sessionId, true);
    f.store.resultReading.resetSound(f.sessionId);
    f.settleSpoken('uncertain', true);
    expect(f.read()).toBe('read');
  } finally {
    f.close();
  }
});
