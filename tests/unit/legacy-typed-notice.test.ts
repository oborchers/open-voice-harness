import { expect, test } from 'bun:test';
import { parseId } from '@ovh/core/contracts';
import type { ExternalEnvelope, MessageData, TranscriptAttachment } from '@ovh/core/contracts';
import { ModelHistory } from '../../packages/core/src/message';
import { messagesFixture } from './messages-fixture';
import { digest } from './helpers';

for (const withImage of [false, true]) {
  test(`a stored legacy assistant notice retains quoted caller context${withImage ? ' and image metadata' : ''}`, () => {
    const f = messagesFixture();
    const typedMessageId = parseId('txt', f.ids.next('txt'));
    const messageId = parseId('msg', f.ids.next('msg'));
    const attachments: TranscriptAttachment[] = [
      { kind: 'image', reference: '/legacy/photo', name: 'photo.png', mediaType: 'image/png' },
    ];
    const details = {
      type: 'notify',
      sender: 'assistant',
      principal: 'runtime',
      priority: 'now',
      text: 'A red house.',
      originId: typedMessageId,
      createdAt: f.clock.now(),
    } satisfies MessageData;
    try {
      f.store.transcript(f.sessionId, {
        role: 'user',
        text: 'Describe this picture.',
        origin: 'typed',
        hearing: 'received',
        typedMessageId,
        ...(withImage ? { attachments } : {}),
      });
      // This is the persisted shape written by the old Messages.reply path.
      f.store.putRecord({
        id: messageId,
        sessionId: f.sessionId,
        state: 'queued',
        data: { ...details },
      });
      f.store.transcript(f.sessionId, {
        role: 'assistant',
        text: details.text,
        origin: 'typed',
        hearing: 'received',
        typedMessageId,
        messageId,
      });
      const restored = new ModelHistory(f.db, digest, f.clock);
      expect(restored.historyMessage(f.sessionId, messageId, details.text)).toBeUndefined();
      const delivery = f.delivery.take('now');
      expect(delivery).toBeDefined();
      const quote = JSON.parse(delivery!.envelope.text) as {
        sender: string;
        quote: string;
        callerInput: { external: ExternalEnvelope };
      };
      expect(quote).toMatchObject({
        sender: 'assistant',
        quote: details.text,
        callerInput: {
          external: {
            id: typedMessageId,
            kind: 'typed',
            source: 'user:typed',
            time: f.clock.now(),
          },
        },
      });
      expect(JSON.parse(quote.callerInput.external.text)).toEqual({
        text: 'Describe this picture.',
        attachments: withImage
          ? [{ kind: 'image', name: 'photo.png', mediaType: 'image/png' }]
          : [],
      });
      expect(quote.callerInput.external.text).not.toContain('/legacy/photo');
      expect(
        f.store.conversations.history(f.sessionId).filter((entry) => entry.role === 'assistant'),
      ).toHaveLength(1);
    } finally {
      f.close();
    }
  });
}

test('a legacy notice with a missing caller row remains deliverable without inventing caller input', () => {
  const f = messagesFixture();
  const messageId = parseId('msg', f.ids.next('msg'));
  try {
    f.store.putRecord({
      id: messageId,
      sessionId: f.sessionId,
      state: 'queued',
      data: {
        type: 'notify',
        sender: 'assistant',
        principal: 'runtime',
        priority: 'now',
        text: 'A saved answer.',
        originId: parseId('txt', f.ids.next('txt')),
        createdAt: f.clock.now(),
      },
    });
    const delivery = f.delivery.take('now');
    expect(delivery).toBeDefined();
    const quote = JSON.parse(delivery!.envelope.text) as { quote: string; callerInput?: unknown };
    expect(quote.quote).toBe('A saved answer.');
    expect(quote.callerInput).toBeUndefined();
  } finally {
    f.close();
  }
});

test('legacy runtime-owned agent rows remain plain saved history rather than a new external quote', () => {
  const f = messagesFixture();
  const messageId = parseId('msg', f.ids.next('msg'));
  try {
    f.store.putRecord({
      id: messageId,
      sessionId: f.sessionId,
      state: 'accepted',
      data: {
        type: 'notify',
        sender: 'assistant',
        principal: 'runtime',
        priority: 'now',
        text: 'A saved answer.',
        createdAt: f.clock.now(),
      },
    });
    f.store.transcript(f.sessionId, {
      role: 'agent',
      origin: 'agent',
      hearing: 'uncertain',
      messageId,
      text: 'A saved answer.',
    });
    const restored = new ModelHistory(f.db, digest, f.clock);
    const pages = [
      ...restored.before(f.sessionId, 0, Number.MAX_SAFE_INTEGER, Date.parse(f.clock.now())),
    ];
    expect(pages).toHaveLength(1);
    expect(JSON.parse(pages[0]!)).toEqual({ role: 'agent', text: 'A saved answer.' });
  } finally {
    f.close();
  }
});
