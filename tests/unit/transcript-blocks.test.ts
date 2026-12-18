import { expect, test } from 'bun:test';
import { profileText } from '@ovh/core';
import { parseId, voiceBlocks, voiceBlockText } from '@ovh/core/contracts';
import type { LiveSocketEvents } from '@ovh/core/contracts';
import { GptLive, GptWebRtc } from '@ovh/live';
import { threadItems } from '../../apps/web/state/thread';
import { rememberTranscript } from '../../packages/server/src/ingress/relay-output';
import { harness } from './helpers';
import { virtualTime } from './time';
import { entry } from './web-fakes';

test.each(['.', '!', '?'])('timed speech omits an orphan %s at the start of history', (ending) => {
  const first = {
    ...entry(1, 1, 'user', `${ending} A sample, with punctuation.`),
    providerTiming: { startMs: 1000, endMs: 1200 },
  };
  expect(voiceBlockText(voiceBlocks([first]).get(1)!)).toBe('A sample, with punctuation.');
});

test.each(['Hello. ', 'Hello! ', 'Hello? ', 'Hello… '])(
  'delayed punctuation does not duplicate the ending of %s',
  (text) => {
    const first = { ...entry(1, 1, 'user', text), providerTiming: { startMs: 0, endMs: 200 } };
    const next = {
      ...entry(1, 2, 'user', '. Next.'),
      providerTiming: { startMs: 2000, endMs: 2200 },
    };
    const blocks = voiceBlocks([first, next]);
    expect(voiceBlockText(blocks.get(1)!)).toBe(text.trimEnd());
    expect(voiceBlockText(blocks.get(2)!)).toBe('Next.');
  },
);

test('a leading ellipsis stays with its own utterance', () => {
  const first = { ...entry(1, 1, 'user', 'Hello'), providerTiming: { startMs: 0, endMs: 200 } };
  const next = {
    ...entry(1, 2, 'user', '… Next.'),
    providerTiming: { startMs: 2000, endMs: 2200 },
  };
  const blocks = voiceBlocks([first, next]);
  expect(voiceBlockText(blocks.get(1)!)).toBe('Hello');
  expect(voiceBlockText(blocks.get(2)!)).toBe('… Next.');
});

test('timed speech assigns delayed sentence punctuation to the preceding block', () => {
  const fragment = (
    sequence: number,
    role: 'user' | 'assistant',
    text: string,
    startMs: number,
  ) => ({
    ...entry(1, sequence, role, text),
    origin: 'voice' as const,
    providerGen: 1,
    providerTiming: { startMs, endMs: startMs + 200 },
  });
  const history = [fragment(1, 'user', 'Hello', 1000), fragment(2, 'assistant', 'Welcome.', 1000)];
  const incoming = [
    fragment(3, 'user', '. Could', 4200),
    fragment(4, 'user', ' you read', 4400),
    fragment(5, 'user', ' this, please?', 4800),
  ];
  const live = Object.fromEntries(incoming.map((part) => [part.sequence, part]));
  const expected = ['Hello.', 'Welcome.', 'Could you read this, please?'];
  expect(threadItems(history, live, history[0]!.conversationId).map((row) => row.text)).toEqual(
    expected,
  );
  expect(
    threadItems([...history, ...incoming], {}, history[0]!.conversationId).map((row) => row.text),
  ).toEqual(expected);
  expect(history[0]!.text).toBe('Hello');
  expect(incoming[0]!.text).toBe('. Could');
});

for (const transport of ['WebSocket', 'WebRTC'] as const) {
  test(`GPT-Live ${transport} replays the word break around a task reply at sequence 3975`, async () => {
    let peer: LiveSocketEvents;
    const socket = (events: LiveSocketEvents) => {
      peer = events;
      return { send: () => true, close() {} };
    };
    const time = virtualTime();
    const live =
      transport === 'WebRTC'
        ? new GptWebRtc(
            {
              create: () =>
                Promise.resolve({
                  answer: 'answer',
                  expiresAt: 12345,
                  attach: (events) => Promise.resolve(socket(events)),
                  close: () => Promise.resolve(),
                }),
            },
            time.scheduler,
            { hash: (text) => text },
          )
        : new GptLive({ open: socket });
    const { store, db } = harness(undefined, time.clock);
    try {
      const { id, conversationId } = store.create('/test');
      live.subscribe((event) => {
        if (event.type === 'transcript') rememberTranscript(store, id, event);
      });
      live.connect({
        model: 'gpt-live-1.1',
        providerGen: 1,
        instructions: profileText('Test prompt'),
        history: [],
        options: { backendModel: 'test-backend' },
      });
      if (live instanceof GptWebRtc) await live.negotiate('offer');
      else peer!.open();
      const receive = (event: object) => peer.message(JSON.stringify(event));
      receive({ type: 'session.started', session: { id: 'fixture', expires_at: 12345 } });
      db.query('INSERT INTO sqlite_sequence (name, seq) VALUES (?, ?)').run('transcript', 3972);
      const tool = {
        callId: parseId('call', 'call_00000000000000000000000001'),
        source: 'test',
        tool: 'ask_session',
      };
      store.transcript(id, {
        role: 'agent',
        origin: 'agent',
        hearing: 'received',
        text: '',
        toolEvent: { ...tool, kind: 'tool_call', state: 'running', detail: 'The question.' },
      });
      receive({
        type: 'session.output_transcript.delta',
        event_id: 'first',
        delta: ' eine Rück',
        start_ms: 33000,
        end_ms: 33200,
      });
      const initial = store.conversations.history(id);
      time.advance(700);
      store.transcript(id, {
        role: 'agent',
        origin: 'agent',
        hearing: 'received',
        text: 'Reply received.',
        toolEvent: { ...tool, kind: 'task_reply', state: 'completed' },
      });
      const deliveryTime = time.clock.now();
      receive({
        type: 'session.output_transcript.delta',
        event_id: 'second',
        delta: 'meldung',
        start_ms: 33200,
        end_ms: 33400,
      });
      const saved = store.conversations.history(id);
      expect(saved.map(({ sequence }) => sequence)).toEqual([3973, 3974, 3975, 3976]);
      const replay = Object.fromEntries(saved.map((entry) => [entry.sequence, entry]));
      const rows = threadItems(initial, replay, conversationId);
      expect(rows).toMatchObject([
        {
          id: tool.callId,
          text: '',
          time: initial[0]!.time,
          toolEvent: { kind: 'tool_call', state: 'completed', detail: 'The question.' },
        },
        { id: '3974', text: ' eine Rückmeldung', fresh: true },
        { id: '3975', text: 'Reply received.', time: deliveryTime, replyTo: tool.callId },
      ]);
      const reloaded = rows.map((row) => ({ ...row, fresh: false }));
      expect(threadItems(saved, {}, conversationId)).toEqual(reloaded);
      expect(threadItems(saved, replay, conversationId)).toEqual(reloaded);
    } finally {
      live.close();
      store.close();
    }
  });
}
