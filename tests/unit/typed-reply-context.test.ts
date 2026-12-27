import { expect, test } from 'bun:test';
import { externalEnvelope, profileText } from '@ovh/core';
import type { LiveEvent } from '@ovh/core/contracts';
import { GptInput } from '../../packages/live/src/gpt-input';
import { preloadTokenizer } from '../../packages/live/src/append-tokens';
import { fitsAppend } from '../../packages/live/src/gpt-injection';
import { harness } from './helpers';

for (const spoken of [false, true]) {
  test(`GPT-Live splits own answers as assistant context with read-aloud ${spoken}`, () => {
    const { store } = harness();
    const session = store.create('/test').id;
    const frames: { type: string; content: string; event_id: string }[] = [];
    const events: LiveEvent[] = [];
    const input = new GptInput({
      ready: () => true,
      generation: () => 1,
      contextLimit: () => 128000,
      send: (payload) => {
        frames.push(JSON.parse(payload) as { type: string; content: string; event_id: string });
        return true;
      },
      startup: () => true,
      emit: (event) => events.push(event),
      error: () => {},
      contextTokens: () => {},
      acknowledged: () => {},
    });
    const envelope = (id: string, text: string) =>
      externalEnvelope(store, session, {
        id,
        source: id === 'answer' ? 'assistant:typed' : 'user:typed',
        kind: 'typed',
        time: '2026-12-19T10:00:00Z',
        text,
      });
    const text = 'An answer with Unicode: ä and 漢字. '.repeat(300);
    try {
      const caller = envelope('request', 'Describe the picture');
      const answer = envelope('answer', text);
      expect(
        input.appendAssistant(
          caller,
          answer,
          spoken ? profileText('Read only the answer.') : undefined,
        ),
      ).toBe(true);
      const context = frames.filter((frame) => frame.content.includes('assistantReply'));
      expect(context.length).toBeGreaterThan(1);
      expect(
        context.every(
          (frame) =>
            frame.type === (spoken ? 'session.commentary.append' : 'session.thinking.append') &&
            fitsAppend(frame.content),
        ),
      ).toBe(true);
      const contributions = context.map(
        (frame) =>
          (
            JSON.parse(frame.content) as {
              assistantReply: { text: string; role: string; replyTo: string };
            }
          ).assistantReply,
      );
      expect(contributions.map((part) => part.text).join('')).toBe(text);
      expect(
        contributions.every((part) => part.role === 'assistant' && part.replyTo === caller.id),
      ).toBe(true);
      expect(JSON.stringify(frames)).not.toContain('"notify"');
      expect(contributions.every((part) => !Object.hasOwn(part, 'readAloud'))).toBe(true);
      frames.forEach((frame) => input.ack(frame.event_id));
      expect(events).toEqual([
        { type: 'injectAck', providerGen: 1, id: 'request', mode: 'silent' },
        { type: 'injectAck', providerGen: 1, id: 'answer', mode: spoken ? 'spoken' : 'silent' },
      ]);
    } finally {
      input.clear();
      store.close();
    }
  });
}

test('own answer context reports unavailable connections and context budgets without sending', () => {
  preloadTokenizer();
  const { store } = harness();
  const session = store.create('/test').id;
  let ready = false;
  const events: LiveEvent[] = [];
  const input = new GptInput({
    ready: () => ready,
    generation: () => 1,
    contextLimit: () => 1,
    send: () => {
      throw new Error('must not send');
    },
    startup: () => true,
    emit: (event) => events.push(event),
    error: () => {},
    contextTokens: () => {},
    acknowledged: () => {},
  });
  try {
    const envelope = externalEnvelope(store, session, {
      id: 'answer',
      source: 'assistant:typed',
      kind: 'typed',
      time: '2026-12-19T10:00:00Z',
      text: 'Already displayed answer.',
    });
    expect(input.appendAssistant(envelope, envelope)).toBe(false);
    ready = true;
    expect(input.appendAssistant(envelope, envelope)).toBe(false);
    expect(events).toMatchObject([{ type: 'contextOmitted', id: 'answer' }]);
  } finally {
    store.close();
  }
});
