import { expect, test } from 'bun:test';
import { externalEnvelope, profileText } from '@ovh/core';
import type { LiveConnect, LiveEvent, LiveSocketEvents } from '@ovh/core/contracts';
import { GptLive } from '@ovh/live';
import { typedHandoffNote } from '../../packages/live/src/protocol';
import { harness } from './helpers';

type Frame = Record<string, unknown> & { type: string; event_id?: string };
const reply = profileText('Answer aloud.');

function call(options: LiveConnect['options'] = { backendModel: 'test-backend' }) {
  let connection!: LiveSocketEvents;
  const sent: Frame[] = [];
  const live = new GptLive({
    open(events) {
      connection = events;
      return {
        send(data) {
          sent.push(JSON.parse(data) as Frame);
          return true;
        },
        close() {},
      };
    },
  });
  const events: LiveEvent[] = [];
  live.subscribe((event) => events.push(event));
  const receive = (value: object) => connection.message(JSON.stringify(value));
  live.connect({
    instructions: profileText('Profile prompt'),
    history: [],
    providerGen: 1,
    model: 'gpt-live-1.1',
    voice: 'nuri',
    ...(options ? { options } : {}),
  });
  connection.open();
  receive({ type: 'session.started' });
  const { store } = harness();
  const session = store.resume('/test');
  let messages = 0;
  const type = (text: string) => {
    const input = externalEnvelope(store, session.id, {
      source: 'user:typed',
      kind: 'typed',
      id: `txt_${++messages}`,
      time: '2026-12-11T12:00:00Z',
      text,
    });
    const before = sent.length;
    expect(live.sendText(input, reply)).toBe(true);
    return { input, frames: sent.slice(before) };
  };
  const backend = (event: object) =>
    receive({ type: 'response.event', delegation_id: 'delegation', event });
  const response = (kind: 'created' | 'completed' | 'failed', id: string) =>
    backend({ type: `response.${kind}`, response: { id } });
  const runs = () => sent.filter((frame) => frame.type === 'response.create').length;
  return { live, events, sent, connection, receive, type, backend, response, runs, store };
}

test('typed words go to the backend as one user message and run it', () => {
  const t = call();
  const text = 'Ask the session which version runs. '.repeat(200);
  const { input, frames } = t.type(text);
  expect(frames[0]).toMatchObject({
    type: 'response.item.create',
    item: {
      type: 'message',
      role: 'user',
      content: [{ type: 'input_text', text: JSON.stringify({ external: input }) }],
    },
  });
  expect(frames[1]).toMatchObject({ type: 'response.create' });
  const appends = frames.slice(2);
  expect(appends.at(-1)).toMatchObject({
    type: 'session.instructions.append',
    content: typedHandoffNote,
  });
  expect(appends.slice(0, -1).every((frame) => frame.type === 'session.thinking.append')).toBe(
    true,
  );
  expect(appends.length).toBeGreaterThan(2);
  expect(t.live.delegatedWork).toBe(true);
  t.response('created', 'r1');
  t.response('completed', 'r1');
  expect(t.live.delegatedWork).toBe(false);
  expect(t.runs()).toBe(1);
  t.live.close();
});

test('what the server knows about a typed message reaches the voice model and the backend', () => {
  const t = call();
  const input = externalEnvelope(t.store, t.store.resume('/test').id, {
    source: 'user:typed',
    kind: 'typed',
    id: 'txt_context',
    time: '2026-12-11T12:00:00Z',
    text: 'What time is it?',
  });
  const before = t.sent.length;
  const context = profileText('The caller typed this message at 21:00.');
  expect(t.live.sendText(input, reply, context)).toBe(true);
  const frames = t.sent.slice(before);
  expect(frames[0]).toMatchObject({
    item: {
      content: [{ type: 'input_text', text: `${context}\n${JSON.stringify({ external: input })}` }],
    },
  });
  expect(frames.at(-1)).toMatchObject({
    type: 'session.instructions.append',
    content: `${context}\n${typedHandoffNote}`,
  });
  t.live.close();
});

test('typed words join the continuation of a backend that waits for a tool result', () => {
  const t = call();
  t.response('created', 'r1');
  t.backend({
    type: 'response.output_item.done',
    response_id: 'r1',
    item: { type: 'function_call', call_id: 'c1', name: 'read', arguments: '{}' },
  });
  expect(t.type('And the second file?').frames[0]!.type).toBe('response.item.create');
  t.response('completed', 'r1');
  expect(t.runs()).toBe(0);
  const request = t.events.find((event) => event.type === 'toolRequested')!;
  t.live.submitToolResult(request.callId, t.type('unused').input, 1);
  expect(t.runs()).toBe(1);
  t.response('created', 'r2');
  t.response('completed', 'r2');
  expect(t.runs()).toBe(1);
  t.live.close();
});

test.each(['completed', 'failed'] as const)(
  'typed words run after a running response %s without calls',
  (outcome) => {
    const t = call();
    t.response('created', 'r1');
    t.type('One more thing.');
    expect(t.runs()).toBe(0);
    t.response(outcome, 'r1');
    expect(t.runs()).toBe(1);
    t.live.close();
  },
);

test('words queued behind a rejected run still get their own run', () => {
  const t = call();
  const first = t.type('First question.').frames[1]!;
  t.type('Second question.');
  expect(t.runs()).toBe(1);
  t.receive({
    type: 'error',
    error: { type: 'invalid_request_error', client_event_id: first.event_id },
  });
  expect(t.runs()).toBe(2);
  t.live.close();
});

test.each(['item', 'run'])('a rejected backend %s fails the typed message', (command) => {
  const t = call();
  const { input, frames } = t.type('What is left to do?');
  const rejected = frames[command === 'item' ? 0 : 1]!;
  t.receive({
    type: 'error',
    error: { type: 'invalid_request_error', client_event_id: rejected.event_id },
  });
  expect(t.events.at(-1)).toMatchObject({
    type: 'error',
    message: 'Provider rejected typed input',
    injectionId: input.id,
  });
  // A rejected run is not waited for.
  if (command === 'run') expect(t.live.delegatedWork).toBe(false);
  t.live.close();
});
