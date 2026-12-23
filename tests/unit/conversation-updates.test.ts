import { expect, test } from 'bun:test';
import { conversationId, conversationUpdates } from '@ovh/core';
import { parseId } from '@ovh/core/contracts';
import type { JsonValue, MessageView, TaskId } from '@ovh/core/contracts';
import { messagesFixture } from './messages-fixture';
import { digest } from './helpers';

const overview = { view: 'overview', offset: null, id: null } as const;

test('unclassified outcomes and unknown execution remain readable in history', () => {
  const f = messagesFixture();
  try {
    const read = conversationUpdates(f.messages, f.inputs);
    const id = parseId('task', f.ids.next('task'));
    const task = {
      id,
      sessionId: f.sessionId,
      conversationId: conversationId(f.sessionId),
      data: { agent: 'worker', title: 'Review the report' },
    };
    f.store.putRecord({ ...task, state: 'unknown' });
    expect(read(overview)).toEqual({
      since: null,
      results: { sinceCallEnd: {}, earlier: {}, unclassified: { unknown: 1 } },
      openQuestions: 0,
    });
    expect(read({ ...overview, view: 'results' })).toMatchObject({
      items: [],
      history: { count: 1, view: 'history', offset: 0, id: null },
    });
    expect(read({ ...overview, view: 'history' })).toMatchObject({
      items: [{ taskId: id, state: 'unknown', period: 'unclassified' }],
    });
    f.store.voice.endCall(f.sessionId);
    f.store.putRecord({
      ...task,
      state: 'completed',
      data: { ...task.data, output: 'Reviewed.', finishedAt: f.clock.now() },
    });
    expect(read(overview)).toMatchObject({
      results: { sinceCallEnd: { completed: 1 }, earlier: {}, unclassified: {} },
    });
    expect(() => read({ ...overview, view: 'results', id })).toThrow('linked result tool');
    expect(() => read({ ...overview, id })).toThrow('Select questions or notices');
  } finally {
    f.close();
  }
});

test('the overview names unread texts of other senders in pages, without reading them', () => {
  const f = messagesFixture();
  try {
    const read = conversationUpdates(f.messages, f.inputs);
    const made = Array.from({ length: 6 }, (_, n) =>
      f.store.artifacts.create(f.sessionId, {
        id: parseId('art', f.ids.next('art')),
        title: `Text ${n}`,
        text: 'Wording',
        changedBy: { kind: 'client', name: 'content-agent' },
        closed: true,
      }),
    );
    const first = read(overview) as { unreadTexts: { items: object[]; nextOffset: number } };
    expect(first.unreadTexts.items).toHaveLength(5);
    expect(first.unreadTexts.items).toContainEqual({
      artifactId: made[5]!.id,
      title: 'Text 5',
      sender: 'content-agent',
    });
    expect(JSON.stringify(first)).not.toContain('Wording');
    expect(read({ ...overview, offset: first.unreadTexts.nextOffset })).toMatchObject({
      unreadTexts: { items: [{ artifactId: made[0]!.id }], nextOffset: null },
    });
    expect(JSON.stringify(read(overview))).toBe(JSON.stringify(first));
  } finally {
    f.close();
  }
});

test('open questions use their stored ID, source and answer route across pages', async () => {
  const f = messagesFixture();
  try {
    const read = conversationUpdates(f.messages, f.inputs);
    const question = 'Which branch?';
    const first = f.messages.ask({ sender: 'Worker', question, idempotency_key: 'first' });
    const principal = `token:${f.ids.next('tok')}`;
    const second = f.messages.ask(
      { sender: 'Worker', question, idempotency_key: 'second' },
      principal,
    );
    const questions = { ...overview, view: 'questions' } as const;
    expect(read(questions)).toMatchObject({
      items: [
        { id: first.message.id, preview: question, sourceRef: null },
        { id: second.message.id, preview: question, sourceRef: second.details.sourceRef },
      ],
    });
    expect(second.details.sourceRef).toMatch(/^source_/);
    const backend = parseId('req', f.ids.next('req'));
    const permission = {
      action: 'read',
      target: 'report.txt',
      context: 'Review the report',
    } as const;
    f.inputs.add(
      {
        requestId: backend,
        source: 'backend',
        correlationId: 'report',
        kind: 'permission',
        question: 'Read '.repeat(1000),
        details: {},
        options: [{ id: 'later', label: 'Later' }],
        taskId: parseId('task', f.ids.next('task')),
        workingFolder: '/test',
        approval: permission,
      },
      () => Promise.resolve(),
    );
    expect(read({ ...questions, id: backend })).toMatchObject({
      approval: permission,
      workingFolder: '/test',
      options: [{ id: 'later', label: 'Later' }],
      nextOffset: 4000,
    });
    expect(read({ ...questions, id: backend, offset: 4000 })).toMatchObject({ nextOffset: null });
    await f.messages.answerHere(first.message.id, 'Use main.');
    expect(f.messages.get(second.message.id).message.state).toBe('queued');
    expect(() => read({ ...questions, id: first.message.id })).toThrow('Question is not open');
    const beforeExpiry = f.messages.ask({
      sender: 'Worker',
      question,
      idempotency_key: 'expire',
      expires_in: 1,
    });
    f.time.advance(1000);
    expect(() => read({ ...questions, id: beforeExpiry.message.id })).toThrow(
      'Question is not open',
    );
    const foreign = f.store.create('/test').id;
    const foreignId = parseId('msg', f.ids.next('msg'));
    f.store.putRecord({ ...second.message, id: foreignId, sessionId: foreign });
    expect(() => f.messages.answerHere(foreignId, 'Use main.')).toThrow('not found');
  } finally {
    f.close();
  }
});

function link(f: ReturnType<typeof messagesFixture>, view: MessageView, taskId: TaskId) {
  const data = JSON.parse(JSON.stringify({ ...view.details, taskId })) as JsonValue;
  f.store.putRecord({ ...view.message, data });
}

test('notice pages keep current context and prefer the latest progress on a known task', () => {
  const f = messagesFixture();
  try {
    const read = conversationUpdates(f.messages, f.inputs);
    const notices = { ...overview, view: 'notices' } as const;
    const input = { sender: 'Worker', priority: 'silent' };
    const taskId = parseId('task', f.ids.next('task'));
    const task = {
      id: taskId,
      sessionId: f.sessionId,
      conversationId: conversationId(f.sessionId),
      data: { agent: 'worker', title: 'Review the report' },
    };
    f.store.putRecord({ ...task, state: 'running' });
    link(f, f.messages.notify({ ...input, text: 'First update' }), taskId);
    const latest = f.messages.notify({ ...input, text: 'Current update' });
    link(f, latest, taskId);
    for (let n = 0; n < 5; n++) f.messages.notify({ ...input, text: `Unlinked ${n}` });
    expect(read(notices)).toMatchObject({
      items: Array.from({ length: 5 }, () => ({ taskId: null, createdAt: f.clock.now() })),
      nextOffset: 5,
    });
    expect(read({ ...notices, offset: 5 })).toMatchObject({
      nextOffset: null,
      items: [{ id: latest.message.id, taskId, preview: 'Current update' }],
    });
    expect(read({ ...notices, id: latest.message.id })).toMatchObject({
      taskId,
      createdAt: latest.details.createdAt,
      text: 'Current update',
    });
    expect(() => read({ ...notices, id: taskId })).toThrow('Notice is unavailable');
    f.store.putRecord({
      ...task,
      state: 'completed',
      data: { ...task.data, finishedAt: f.clock.now() },
    });
    expect(read({ ...notices, offset: 5 })).toMatchObject({ items: [], nextOffset: null });
    expect(() => read({ ...notices, id: latest.message.id })).toThrow('Notice is unavailable');
    const runtimeReply = f.messages.notify({ ...input, text: 'Internal result' }, 'runtime');
    const expired = f.messages.notify({ ...input, text: 'Withdrawn' });
    f.messages.cancel(expired.message.id, 'local');
    expect(() => read({ ...notices, id: runtimeReply.message.id })).toThrow(
      'Notice is unavailable',
    );
    expect(() => read({ ...notices, id: expired.message.id })).toThrow('Notice is unavailable');
  } finally {
    f.close();
  }
});

test('finished work displaces queued and deferred progress when voice checks for delivery', () => {
  const f = messagesFixture();
  try {
    const taskId = parseId('task', f.ids.next('task'));
    const task = {
      id: taskId,
      sessionId: f.sessionId,
      conversationId: conversationId(f.sessionId),
      data: { agent: 'worker', title: 'Review the report' },
    };
    f.store.putRecord({ ...task, state: 'running' });
    const deferral = f.messages.notify({ sender: 'Worker', priority: 'pause', text: 'Half done' });
    link(f, deferral, taskId);
    expect(f.delivery.defer(deferral.message.id)).toEqual({ deferred: 1 });
    link(
      f,
      f.messages.notify({ sender: 'Worker', priority: 'pause', text: 'Still running' }),
      taskId,
    );
    f.store.putRecord({
      ...task,
      state: 'completed',
      data: { ...task.data, finishedAt: f.clock.now() },
    });
    expect(f.delivery.resume()).toEqual({ scheduled: 0 });
    expect(f.delivery.take('pause')).toBeUndefined();
    expect(f.messages.list()).toHaveLength(2);
  } finally {
    f.close();
  }
});

test('a backend question held over from a previous call stays available on request', () => {
  const f = messagesFixture();
  try {
    f.store.claimVoice(
      f.sessionId,
      0,
      { token: 'first', callId: 'call-first', newStart: true },
      digest,
    );
    const requestId = parseId('req', f.ids.next('req'));
    const question = 'Which report should I check?';
    f.inputs.add(
      {
        requestId,
        question,
        kind: 'input',
        source: 'backend',
        correlationId: 'report',
        details: {},
        options: [],
      },
      () => Promise.resolve(),
    );
    f.store.voice.endCall(f.sessionId);
    f.store.claimVoice(
      f.sessionId,
      1,
      { token: 'second', callId: 'call-second', newStart: true },
      digest,
    );
    expect(f.delivery.take('pause')).toBeUndefined();
    expect(
      conversationUpdates(f.messages, f.inputs)({ ...overview, view: 'questions' }),
    ).toMatchObject({
      items: [{ id: requestId, preview: question }],
    });
  } finally {
    f.close();
  }
});

test('notice history keeps the source and time of a notice stored before validity metadata', () => {
  const f = messagesFixture();
  try {
    const read = conversationUpdates(f.messages, f.inputs);
    const input = { sender: 'Worker', priority: 'silent' };
    const principal = `token:${f.ids.next('tok')}`;
    const earlier = f.messages.notify({ ...input, text: 'Previous office' }, principal);
    f.messages.save(earlier, 'superseded');
    const current = f.messages.notify({ ...input, text: 'Current office' }, principal);
    expect(read({ ...overview, view: 'notices' })).toMatchObject({
      items: [{ id: current.message.id, validity: 'current' }],
      nextOffset: null,
    });
    expect(read({ ...overview, view: 'notice_history', id: earlier.message.id })).toMatchObject({
      source: input.sender,
      sourceRef: earlier.details.sourceRef,
      createdAt: earlier.details.createdAt,
      expiresAt: null,
      deliveryState: 'superseded',
      validity: 'superseded',
      text: earlier.details.text,
    });
  } finally {
    f.close();
  }
});

test('an empty latest-call window still points to bounded saved history after three calls', () => {
  const f = messagesFixture();
  try {
    const read = conversationUpdates(f.messages, f.inputs);
    f.store.voice.endCall(f.sessionId);
    const wanted = parseId('task', f.ids.next('task'));
    const save = (id: TaskId, title: string) =>
      f.store.putRecord({
        id,
        conversationId: conversationId(f.sessionId),
        sessionId: f.sessionId,
        state: 'completed',
        data: { agent: 'worker', title, output: 'Saved answer.', finishedAt: f.clock.now() },
      });
    save(wanted, 'Check pronunciation');
    for (let n = 0; n < 12; n++) save(parseId('task', f.ids.next('task')), `Other work ${n}`);
    // The second call ends without reading any result. The third asks about the first job.
    f.store.voice.endCall(f.sessionId);
    const recent = read({ ...overview, view: 'results' });
    expect(recent).toMatchObject({
      items: [],
      nextOffset: null,
      history: { count: 13, view: 'history', offset: 0, id: null },
    });
    const seen: string[] = [];
    let offset: number | null = 0;
    while (offset !== null) {
      const page = read({ ...overview, view: 'history', offset }) as {
        items: { taskId: string; period: string }[];
        nextOffset: number | null;
      };
      expect(page.items.length).toBeLessThanOrEqual(5);
      expect(page.items.every(({ period }) => period === 'earlier')).toBe(true);
      seen.push(...page.items.map(({ taskId }) => taskId));
      offset = page.nextOffset;
    }
    expect(seen).toHaveLength(13);
    expect(seen).toContain(wanted);
  } finally {
    f.close();
  }
});
