import { expect, test } from 'bun:test';
import { conversationId } from '@ovh/core';
import { parseId } from '@ovh/core/contracts';
import type { TypedMessage } from '@ovh/core/contracts';
import { typedReply } from '../../packages/server/src/ingress/typed-reply';
import { harness, clock } from './helpers';

for (const outcome of ['accepted', 'rejected', 'throws', 'unavailable', 'no-call'] as const) {
  test(`text completion survives Live context ${outcome}`, () => {
    const { store, ids } = harness();
    const session = store.create('/test').id;
    const message: TypedMessage = {
      id: parseId('txt', ids.next('txt')),
      conversationId: conversationId(session),
      input: { text: 'Explain this' },
      state: 'running',
    };
    const expected: string[] = [];
    try {
      typedReply(
        {
          store,
          session,
          now: () => clock.now(),
          files: {
            metadata: () => {
              throw new Error('No attachment');
            },
          },
          live:
            outcome === 'unavailable'
              ? {}
              : {
                  appendAssistant: () => {
                    if (outcome === 'throws') throw new Error('Socket closed');
                    return outcome === 'accepted';
                  },
                },
          audio: () => ({
            callState: { ready: outcome !== 'no-call' },
            expectTypedReply: (text) => expected.push(text),
          }),
          spokenReply: () => 'Read the answer.',
        },
        message,
        'A complete answer.',
        'stop',
      );
      expect(store.typed.get(message.id)).toMatchObject({
        state: 'completed',
        response: 'A complete answer.',
      });
      expect(store.conversations.history(session).map((entry) => entry.text)).toEqual([
        'A complete answer.',
      ]);
      const failed = ['rejected', 'throws'].includes(outcome);
      expect(
        store.events(0).filter((event) => event.type === 'conversation.reply_context_failed'),
      ).toHaveLength(failed ? 1 : 0);
      expect(expected).toEqual(
        outcome === 'no-call' || outcome === 'unavailable'
          ? []
          : failed
            ? ['A complete answer.', '']
            : ['A complete answer.'],
      );
    } finally {
      store.close();
    }
  });
}
