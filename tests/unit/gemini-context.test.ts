import { expect, test } from 'bun:test';
import { externalEnvelope, profileText } from '@ovh/core';
import type { InjectionMode } from '@ovh/core/contracts';
import { GeminiContext } from '../../packages/live/src/gemini-context';
import { harness } from './helpers';
import { virtualTime } from './time';

test('context batches material at the observed boundary and only the spoken batch completes a turn', () => {
  const time = virtualTime();
  const { store } = harness();
  const id = store.create('/test').id;
  const frames: object[] = [];
  const sent: { ids: string[]; mode: InjectionMode }[] = [];
  const context = new GeminiContext(
    time.scheduler,
    (frame) => {
      frames.push(frame);
      return true;
    },
    (ids, mode) => sent.push({ ids, mode }),
  );
  const external = (idValue: string, kind: string, source = 'fixture') =>
    externalEnvelope(store, id, {
      id: idValue,
      source,
      kind,
      text: idValue,
      time: time.clock.now(),
    });
  try {
    context.boundary();
    context.inject(external('old', 'state', 'runtime'), 'silent');
    context.activity(true);
    time.advance(0);
    context.activity(false);
    context.inject(external('latest', 'state', 'runtime'), 'silent');
    context.inject(profileText('Read this notice.'), 'silent');
    const fragment = external('fragment', 'ask');
    context.inject(fragment, 'spoken');
    time.advance(0);
    expect(frames).toEqual([]);
    context.boundary();
    time.advance(0);
    expect(frames).toEqual([
      {
        clientContent: {
          turns: [
            {
              role: 'user',
              parts: [
                { text: JSON.stringify({ external: external('latest', 'state', 'runtime') }) },
                { text: 'Read this notice.' },
                { text: JSON.stringify({ external: fragment }) },
              ],
            },
          ],
          turnComplete: true,
        },
      },
    ]);
    expect(sent).toEqual([{ ids: ['latest', 'fragment'], mode: 'spoken' }]);
    const silent = external('silent', 'result');
    context.inject(silent, 'silent');
    time.advance(0);
    expect(frames).toHaveLength(1);
    context.boundary();
    time.advance(0);
    expect(frames[1]).toMatchObject({ clientContent: { turnComplete: false } });
    expect(sent[1]).toEqual({ ids: ['silent'], mode: 'silent' });
    context.inject(profileText('Do not send after close.'), 'silent');
    context.close();
    time.advance(0);
    expect(frames).toHaveLength(2);
  } finally {
    store.close();
  }
});

test('transport rejection retains the batch for the next boundary with no premature sent observation', () => {
  const time = virtualTime();
  let sent = 0;
  let accepting = false;
  const frames: object[] = [];
  const context = new GeminiContext(
    time.scheduler,
    (frame) => {
      frames.push(frame);
      return accepting;
    },
    () => sent++,
  );
  context.boundary();
  context.inject(profileText('Context'), 'silent');
  time.advance(0);
  expect(sent).toBe(0);
  expect(frames).toHaveLength(1);
  accepting = true;
  context.boundary();
  time.advance(0);
  expect(frames).toHaveLength(2);
  expect(frames[1]).toEqual(frames[0]);
  expect(sent).toBe(1);
});

for (const spoken of [false, true]) {
  test(`own typed answers reach Gemini as user content with read-aloud ${spoken}`, () => {
    const time = virtualTime();
    const { store } = harness();
    const session = store.create('/test').id;
    const frames: object[] = [];
    const context = new GeminiContext(
      time.scheduler,
      (frame) => {
        frames.push(frame);
        return true;
      },
      () => {},
    );
    const envelope = (id: string, text: string) =>
      externalEnvelope(store, session, {
        id,
        source: id === 'answer' ? 'assistant:typed' : 'user:typed',
        kind: 'typed',
        time: time.clock.now(),
        text,
      });
    try {
      const input = envelope('request', 'Describe this picture');
      const answer = envelope('answer', 'A red house.');
      context.appendAssistant(
        input,
        answer,
        spoken
          ? profileText('Read the latest assistantReply answer aloud as your own answer.')
          : undefined,
      );
      time.advance(0);
      expect(frames).toEqual([]);
      context.boundary();
      time.advance(0);
      const assistantReply = { role: 'assistant', text: answer.text, replyTo: 'request' };
      const read = 'Read the latest assistantReply answer aloud as your own answer.';
      expect(frames).toEqual([
        {
          clientContent: {
            turns: [
              {
                role: 'user',
                parts: [
                  { text: JSON.stringify({ external: input }) },
                  { text: JSON.stringify({ assistantReply }) },
                  ...(spoken ? [{ text: read }] : []),
                ],
              },
            ],
            turnComplete: spoken,
          },
        },
      ]);
      expect(JSON.stringify(frames)).not.toContain('notify');
    } finally {
      context.close();
      store.close();
    }
  });
}
