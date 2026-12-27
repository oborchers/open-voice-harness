import { expect, test } from 'bun:test';
import { conversationId, ProjectInbox } from '@ovh/core';
import { topicKey } from '@ovh/core/contracts';
import type { Message } from '@ovh/core/contracts';
import { conversationMarkdown } from '../../apps/web/state/conversation-markdown';
import { messagesFixture } from './messages-fixture';

const subject = { topic: 'Kitchen renovation', context: 'The grey floor tiles are ordered.' };
const ask = { question: 'Which wall tiles?', sender: 'planner', idempotency_key: 'walls' };
const notice = { text: 'The tiler comes Monday.', sender: 'planner', priority: 'pause' } as const;

test('topic and context are stored with the message and reach transcript and model quote', () => {
  const f = messagesFixture();
  try {
    const view = f.messages.notify({
      ...notice,
      topic: '  Kitchen   renovation ',
      context: ' A. ',
    });
    expect(view.details).toMatchObject({ topic: 'Kitchen renovation', context: 'A.' });
    const entry = f.store.modelHistory.voiceHistory(f.sessionId).at(-1)!;
    expect(entry).toMatchObject({ topic: 'Kitchen renovation', context: 'A.', text: notice.text });
    const item = f.delivery.take('pause')!;
    expect(JSON.parse(item.envelope.text)).toMatchObject({
      topic: 'Kitchen renovation',
      context: 'A.',
      quote: notice.text,
    });
  } finally {
    f.close();
  }
});

test('restored calls and the text model get both as quoted material of the sender', () => {
  const f = messagesFixture();
  try {
    const { message } = f.messages.notify({ ...notice, ...subject });
    const history = f.store.modelHistory;
    const item = f.delivery.take('pause')!;
    f.delivery.settle(item.attemptId, { outcome: 'accepted' });
    expect(history.historyMessage(f.sessionId, message.id, notice.text, 'restored')).toMatchObject({
      ...subject,
      quote: notice.text,
    });
    const typed = [...history.before(f.sessionId, 0, Number.MAX_SAFE_INTEGER, Date.now())].join();
    expect(JSON.parse(`[${typed}]`)).toMatchObject([
      { role: 'agent', external: { ...subject, quote: notice.text } },
    ]);
  } finally {
    f.close();
  }
});

test('a message without them carries neither field anywhere', () => {
  const f = messagesFixture();
  try {
    const view = f.messages.notify(notice);
    const item = f.delivery.take('pause')!;
    const stored = [view.details, f.store.modelHistory.voiceHistory(f.sessionId).at(-1)!];
    for (const value of [...stored, JSON.parse(item.envelope.text) as object]) {
      expect(value).not.toHaveProperty('topic');
      expect(value).not.toHaveProperty('context');
    }
  } finally {
    f.close();
  }
});

test('a question keeps one copy: the request finds topic and context by its message', () => {
  const f = messagesFixture();
  try {
    const view = f.messages.ask({ ...ask, ...subject });
    expect(view.details).toMatchObject(subject);
    const request = f.store.record(view.details.requestId!)!;
    expect(JSON.stringify(request.data)).not.toContain(subject.topic);
    expect(JSON.stringify(request.data)).not.toContain(subject.context);
    expect(f.messages.ask({ ...ask, ...subject }).message.id).toBe(view.message.id);
    expect(() => f.messages.ask({ ...ask, ...subject, topic: 'Bathroom' })).toThrow();
    expect(() => f.messages.ask(ask)).toThrow();
  } finally {
    f.close();
  }
});

test('too long, blank and multiline topics and context sentences are rejected', () => {
  const f = messagesFixture();
  try {
    for (const bad of [
      { topic: 'a'.repeat(81) },
      { topic: 'two\nlines' },
      { topic: '   ' },
      { context: 'a'.repeat(301) },
      { context: 'two\r\nlines' },
    ]) {
      expect(() => f.messages.notify({ ...notice, ...bad })).toThrow();
      expect(() => f.messages.ask({ ...ask, ...bad })).toThrow();
    }
    expect(f.messages.list()).toHaveLength(0);
    const limits = { topic: 'a'.repeat(80), context: 'b'.repeat(300) };
    expect(f.messages.notify({ ...notice, ...limits }).details).toMatchObject(limits);
  } finally {
    f.close();
  }
});

test('the inbox of another conversation lists and opens both fields beside the shared tag', () => {
  const f = messagesFixture();
  try {
    f.messages.notify({ ...notice, ...subject });
    const other = f.store.create('/test').id;
    const reader = new ProjectInbox({
      ...f.messages,
      ports: { ...f.messages.ports, sessionId: other },
    } as never);
    const input = { view: 'shared_notices', topic: null, id: null, offset: null } as const;
    expect(reader.read(input)).toMatchObject({ items: [subject] });
  } finally {
    f.close();
  }
});

test('the inbox filter finds a topic whatever its case and spacing', () => {
  const f = messagesFixture();
  try {
    const { messages } = f;
    const named = messages.notify({ ...notice, topic: 'Kitchen  Renovation' });
    const umlaut = messages.notify({ ...notice, topic: 'Küche', text: 'Ordered.' });
    messages.notify({ ...notice, text: 'Without a topic.' });
    const reader = new ProjectInbox({
      ...messages,
      ports: { ...messages.ports, sessionId: f.store.create('/test').id },
    } as never);
    const found = (topic: string) => {
      const input = { view: 'shared_notices', topic, id: null, offset: null } as const;
      return (reader.read(input) as { items: { id: string }[] }).items.map(({ id }) => id);
    };
    expect(found('kitchen renovation')).toEqual([named.message.id]);
    expect(found(' KÜCHE ')).toEqual([umlaut.message.id]);
    expect(found('bathroom')).toEqual([]);
  } finally {
    f.close();
  }
});

test('a message stored with the removed shared tag stays readable without it', () => {
  const f = messagesFixture();
  try {
    const { message } = f.messages.notify(notice);
    const record = f.store.record(message.id)!;
    f.store.putRecord({
      ...record,
      sessionId: f.sessionId,
      data: { ...(record.data as object), sharedTopic: 'location' },
    } as Message);
    expect(f.messages.get(message.id).details.text).toBe(notice.text);
    expect(f.messages.get(message.id).details).not.toHaveProperty('sharedTopic');
  } finally {
    f.close();
  }
});

test('the export names topic and context before the message', () => {
  const f = messagesFixture();
  try {
    f.messages.notify({ ...notice, ...subject });
    const { store, sessionId } = f;
    const saved = conversationMarkdown(
      store.conversations.get('/test', conversationId(sessionId)),
      store.modelHistory.voiceHistory(sessionId),
    );
    expect(saved).toContain(`Topic: ${subject.topic}`);
    expect(saved.indexOf('Context: ')).toBeLessThan(saved.indexOf('The tiler comes Monday'));
  } finally {
    f.close();
  }
});

test('two spellings of a topic name one subject', () => {
  expect(topicKey(' Kitchen  Renovation')).toBe(topicKey('kitchen renovation'));
  expect(topicKey('Kitchen')).not.toBe(topicKey('Bathroom'));
});
