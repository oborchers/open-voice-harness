import { expect, test } from 'bun:test';
import { parseId } from '@ovh/core/contracts';
import type { AttachmentId } from '@ovh/core/contracts';
import { harness } from './helpers';

const user = { role: 'user', origin: 'typed', hearing: 'received' } as const;
const assistant = { role: 'assistant', origin: 'voice', hearing: 'uncertain' } as const;

test('an entry needs text, attachments or a tool event, and the others are appended in order', () => {
  const { store } = harness();
  try {
    const id = store.create('/project').id;
    expect(store.transcript(id, { ...user, text: '' })).toBeUndefined();
    expect(store.transcript(id, { ...user, text: '', attachments: [] })).toBeUndefined();
    const withFile = store.transcript(id, {
      ...user,
      text: '',
      attachments: [{ kind: 'file', reference: 'upl_1', name: 'a.txt', mediaType: 'text/plain' }],
    })!;
    const tool = store.transcript(id, {
      ...assistant,
      text: '',
      toolEvent: { kind: 'tool_result', tool: 'read', state: 'running' },
    })!;
    const spoken = store.transcript(id, { ...user, text: 'Hello' })!;
    expect([withFile, tool, spoken].map(({ sequence }) => sequence)).toEqual(
      [withFile, tool, spoken].map(({ sequence }) => sequence).sort((a, b) => a - b),
    );
    expect(store.conversations.history(id)).toHaveLength(3);
    expect(store.conversations.since(id, withFile.sequence).map(({ text }) => text)).toEqual([
      '',
      'Hello',
    ]);
    expect(store.conversations.since(id, spoken.sequence)).toEqual([]);
  } finally {
    store.close();
  }
});

test('a typed message maps to its transcript entry, and an unknown one is refused', () => {
  const { store, ids } = harness();
  try {
    const id = store.create('/project').id;
    const message = parseId('txt', ids.next('txt'));
    const entry = store.transcript(id, { ...user, text: 'Typed.', typedMessageId: message })!;
    expect(store.conversations.typedSequence(id, message)).toBe(entry.sequence);
    expect(() => store.conversations.typedSequence(id, parseId('txt', ids.next('txt')))).toThrow(
      'Typed message has no transcript entry',
    );
  } finally {
    store.close();
  }
});

test('model attachments keep their first sequence and order, and repeats change nothing', () => {
  const { store } = harness();
  try {
    const id = store.create('/project').id;
    const one = 'upl_one' as AttachmentId;
    const two = 'upl_two' as AttachmentId;
    const three = 'upl_three' as AttachmentId;
    const first = store.transcript(id, { ...user, text: 'First' })!.sequence;
    const second = store.transcript(id, { ...user, text: 'Second' })!.sequence;
    store.conversations.rememberModelAttachments(id, first, [two, one]);
    store.conversations.rememberModelAttachments(id, second, [one, three]);
    expect(store.conversations.modelAttachmentIds(id, second + 1)).toEqual([two, one, three]);
    expect(store.conversations.modelAttachmentIds(id, second)).toEqual([two, one]);
    expect(store.conversations.modelAttachmentIds(id, first)).toEqual([]);
  } finally {
    store.close();
  }
});

test('hearing settles once for the answer that was played or interrupted', () => {
  const { store } = harness();
  try {
    const id = store.create('/project').id;
    const entry = (responseId: string, providerGen = 1) =>
      store.transcript(id, { ...assistant, text: responseId, responseId, providerGen })!;
    entry('first');
    entry('second');
    entry('other generation', 2);
    store.markTranscript(id, 1, 'first', 'played');
    store.markTranscript(id, 1, 'first', 'interrupted');
    store.markTranscript(id, 1, 'second', 'interrupted');
    const hearing = Object.fromEntries(
      store.conversations.history(id).map(({ text, hearing }) => [text, hearing]),
    );
    expect(hearing).toEqual({
      first: 'played',
      second: 'interrupted',
      'other generation': 'uncertain',
    });
  } finally {
    store.close();
  }
});
