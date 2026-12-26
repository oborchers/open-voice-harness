import { expect, test } from 'bun:test';
import { externalEnvelope, profileText } from '@ovh/core';
import type { InjectionMode } from '@ovh/core/contracts';
import { GeminiContext, geminiInputs } from '../../packages/live/src/gemini-context';
import { harness } from './helpers';
import { virtualTime } from './time';

const input = (texts: string[], mode: 'queue' | 'silent') => ({
  event_type: 'input',
  content: texts.map((text) => ({ type: 'text', text })),
  mode,
});

function fixture(send: (frame: object) => boolean = () => true) {
  const time = virtualTime();
  const frames: object[] = [];
  const sent: { ids: string[]; mode: InjectionMode }[] = [];
  const context = new GeminiContext(
    time.scheduler,
    (frame) => {
      frames.push(frame);
      return send(frame);
    },
    (ids, mode) => sent.push({ ids, mode }),
  );
  const listen = () => {
    context.connected();
    context.readyToneEnded();
  };
  return { time, frames, sent, context, listen };
}

test('context batches material at the observed boundary and only the spoken batch is queued to be said', () => {
  const { time, frames, sent, context, listen } = fixture();
  const { store } = harness();
  const id = store.create('/test').id;
  const external = (idValue: string, kind: string, source = 'fixture') =>
    externalEnvelope(store, id, {
      id: idValue,
      source,
      kind,
      text: idValue,
      time: time.clock.now(),
    });
  try {
    listen();
    context.boundary();
    context.inject(external('old', 'state', 'runtime'), 'silent');
    context.activity(true);
    context.userInput();
    time.advance(0);
    context.activity(false);
    time.advance(1000);
    context.inject(external('latest', 'state', 'runtime'), 'silent');
    context.inject(profileText('Read this notice.'), 'silent');
    const fragment = external('fragment', 'ask');
    context.inject(fragment, 'spoken');
    time.advance(0);
    expect(frames).toEqual([]);
    context.boundary();
    time.advance(0);
    expect(frames).toEqual([
      input(
        [
          JSON.stringify({ external: external('latest', 'state', 'runtime') }),
          'Read this notice.',
          JSON.stringify({ external: fragment }),
        ],
        'queue',
      ),
    ]);
    expect(sent).toEqual([{ ids: ['latest', 'fragment'], mode: 'spoken' }]);
    const silent = external('silent', 'result');
    context.inject(silent, 'silent');
    time.advance(0);
    expect(frames).toHaveLength(1);
    context.boundary();
    time.advance(0);
    expect(frames[1]).toMatchObject({ mode: 'silent' });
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
  let accepting = false;
  const { time, frames, sent, context, listen } = fixture(() => accepting);
  listen();
  context.boundary();
  context.inject(profileText('Context'), 'silent');
  time.advance(0);
  expect(sent).toEqual([]);
  expect(frames).toHaveLength(1);
  accepting = true;
  context.boundary();
  time.advance(0);
  expect(frames).toHaveLength(2);
  expect(frames[1]).toEqual(frames[0]);
  expect(sent).toHaveLength(1);
});

test('nothing is said before the ready tone, which counts as heard after four seconds', () => {
  const { time, frames, context } = fixture();
  context.connected();
  context.boundary();
  context.inject(profileText('Hello.'), 'spoken');
  time.advance(3999);
  expect(frames).toEqual([]);
  expect(context.canSpeak).toBe(false);
  time.advance(1);
  expect(frames).toEqual([input(['Hello.'], 'queue')]);
  // A new peer waits for its own tone.
  context.connected();
  context.connected();
  expect(context.canSpeak).toBe(false);
  expect(time.pending).toBe(1);
  context.readyToneEnded();
  expect(time.pending).toBe(0);
  context.close();
});

test('an input that its sender withdraws is left out, and speech holds back the boundary', () => {
  const { time, frames, sent, context, listen } = fixture();
  listen();
  context.boundary();
  context.inject(profileText('Withdrawn.'), 'spoken', () => false);
  time.advance(0);
  expect(frames).toEqual([]);
  expect(context.available).toBe(true);
  context.activity(true);
  context.boundary();
  context.inject(profileText('Later.'), 'silent');
  time.advance(0);
  expect(frames).toEqual([]);
  context.activity(false);
  context.tools(true);
  context.boundary();
  time.advance(1000);
  expect(context.canSpeak).toBe(true);
  expect(context.available).toBe(false);
  context.tools(false);
  // Speech that starts before the scheduled send holds it back.
  context.userInput();
  time.advance(0);
  expect(frames).toEqual([]);
  context.boundary();
  time.advance(0);
  expect(frames).toEqual([input(['Later.'], 'silent')]);
  expect(sent).toEqual([{ ids: [], mode: 'silent' }]);
});

test('a close while sending reports nothing as sent', () => {
  const closing = fixture(() => {
    closing.context.close();
    return false;
  });
  closing.listen();
  closing.context.boundary();
  closing.context.inject(profileText('Context'), 'silent');
  closing.time.advance(0);
  closing.listen();
  closing.context.boundary();
  closing.time.advance(0);
  expect(closing.frames).toHaveLength(1);
  expect(closing.sent).toEqual([]);
});

for (const spoken of [false, true]) {
  test(`own typed answers reach Gemini as user content with read-aloud ${spoken}`, () => {
    const { time, frames, context, listen } = fixture();
    const { store } = harness();
    const session = store.create('/test').id;
    const envelope = (id: string, text: string) =>
      externalEnvelope(store, session, {
        id,
        source: id === 'answer' ? 'assistant:typed' : 'user:typed',
        kind: 'typed',
        time: time.clock.now(),
        text,
      });
    try {
      listen();
      const request = envelope('request', 'Describe this picture');
      const answer = envelope('answer', 'A red house.');
      context.appendAssistant(
        request,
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
        input(
          [
            JSON.stringify({ external: request }),
            JSON.stringify({ assistantReply }),
            ...(spoken ? [read] : []),
          ],
          spoken ? 'queue' : 'silent',
        ),
      ]);
      expect(JSON.stringify(frames)).not.toContain('notify');
    } finally {
      context.close();
      store.close();
    }
  });
}

test('much context goes as several inputs, and only the last one asks for speech', () => {
  const { time, frames, sent, context, listen } = fixture();
  const large = (name: string) => profileText(name.repeat(100_000));
  listen();
  context.boundary();
  context.inject(large('a'), 'silent');
  context.inject(large('b'), 'silent');
  context.inject(large('c'), 'spoken');
  time.advance(0);
  expect(frames.map((frame) => (frame as { mode: string }).mode)).toEqual([
    'silent',
    'silent',
    'queue',
  ]);
  expect(sent).toHaveLength(1);
});

test('one very long text is split, and nothing of it is lost', () => {
  const text = '界'.repeat(100_000);
  const frames = geminiInputs([text]);
  expect(frames.length).toBeGreaterThan(1);
  for (const frame of frames)
    expect(new TextEncoder().encode(JSON.stringify(frame)).length).toBeLessThan(262_144);
  expect(frames.flatMap(({ content }) => content.map((part) => part.text)).join('')).toBe(text);
  expect(frames.at(-1)).not.toHaveProperty('mode');
});

test('a cut never separates the halves of a character, and a fitting text stays whole', () => {
  const text = 'a' + '😀'.repeat(60_000);
  const parts = geminiInputs([text]).flatMap(({ content }) => content.map((part) => part.text));
  expect(parts.join('')).toBe(text);
  // A lone half would not survive the way through UTF-8.
  const utf8 = (part: string) => new TextDecoder().decode(new TextEncoder().encode(part));
  expect(parts.map(utf8)).toEqual(parts);
  const quoted = JSON.stringify({ external: { text: 'b'.repeat(100_000) } });
  expect(geminiInputs([quoted]).map(({ content }) => content.length)).toEqual([1]);
});

test('a noise that Google does not recognize holds back only while it is heard', () => {
  const { time, frames, context, listen } = fixture();
  listen();
  context.boundary();
  context.activity(true);
  context.inject(profileText('Waiting notice.'), 'spoken');
  time.advance(60_000);
  expect(frames).toEqual([]);
  context.activity(false);
  time.advance(999);
  expect(frames).toEqual([]);
  // The caller goes on, so the pause starts again.
  context.activity(true);
  time.advance(60_000);
  context.activity(false);
  context.activity(false);
  time.advance(999);
  expect(frames).toEqual([]);
  time.advance(1);
  expect(frames).toEqual([input(['Waiting notice.'], 'queue')]);
});

test("Google's end of turn counts although the page still hears something", () => {
  const { time, frames, context, listen } = fixture();
  listen();
  context.busy();
  context.activity(true);
  context.boundary();
  context.inject(profileText('Waiting notice.'), 'spoken');
  time.advance(0);
  expect(frames).toEqual([]);
  context.activity(false);
  time.advance(1000);
  expect(frames).toEqual([input(['Waiting notice.'], 'queue')]);
});

test('a turn that Google opened outlasts a pause in the speech', () => {
  const { time, frames, context, listen } = fixture();
  listen();
  context.boundary();
  context.activity(true);
  context.userInput();
  context.inject(profileText('Waiting notice.'), 'spoken');
  // The end of the interrupted answer arrives while the caller is still speaking.
  context.boundary();
  context.activity(false);
  time.advance(60_000);
  expect(frames).toEqual([]);
  context.boundary();
  time.advance(0);
  expect(frames).toEqual([input(['Waiting notice.'], 'queue')]);
});

test("an answer that Google ends right after the caller's words releases the turn", () => {
  const { time, frames, context, listen } = fixture();
  listen();
  context.boundary();
  context.activity(true);
  context.userInput();
  context.inject(profileText('Waiting notice.'), 'spoken');
  context.activity(false);
  context.boundary();
  time.advance(1000);
  expect(frames).toEqual([input(['Waiting notice.'], 'queue')]);
  context.close();
});
