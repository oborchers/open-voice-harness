import { expect, test } from 'bun:test';
import { externalEnvelope, profileText, storedExternalEnvelope } from '@ovh/core';
import { GeminiTools } from '../../packages/live/src/gemini-tools';
import { geminiSetup } from '../../packages/live/src/gemini-setup';
import { geminiFixture, geminiInput, google } from './gemini-fixture';
import { harness } from './helpers';

const input = {
  instructions: profileText('Speak clearly.'),
  history: [],
  model: 'gemini-live-1',
  providerGen: 7,
  voice: 'Kore',
};
const parameters = {
  type: 'object',
  properties: { note: { type: ['string', 'null'] } },
  required: ['note'],
  additionalProperties: false,
};
const tools = ['read', 'other'].map((name) => ({ name, description: name, parameters }));

function results(clock = harness()) {
  const { store } = clock;
  const id = store.create('/test').id;
  return {
    close: () => store.close(),
    result: (status: string) =>
      externalEnvelope(store, id, {
        id: status,
        source: 'fixture',
        time: '2026-12-11T00:00:00Z',
        kind: 'tool_result',
        text: JSON.stringify({ status, result: 'external' }),
      }),
  };
}

test('a call without a chosen voice takes one of its language, a chosen one stays', () => {
  const unchosen = {
    instructions: input.instructions,
    history: [],
    model: input.model,
    providerGen: input.providerGen,
    language: 'de-DE',
  };
  expect(geminiSetup(unchosen).generation_config?.speech_config).toEqual([
    { voice: 'de-de-assistant-5', language: 'de-DE' },
  ]);
  expect(geminiSetup({ ...input, language: 'de-DE' }).generation_config?.speech_config).toEqual([
    { voice: 'Kore', language: 'de-DE' },
  ]);
});

test('setup preserves the JSON Schema and forwards language only when supplied', () => {
  const setup = geminiSetup({
    ...input,
    language: 'de-DE',
    tools: [{ name: 'read', description: 'Read', parameters }],
  });
  expect(setup.generation_config?.speech_config).toEqual([{ voice: 'Kore', language: 'de-DE' }]);
  expect(setup.tools).toEqual([
    { type: 'function', name: 'read', description: 'Read', parameters },
  ]);
  expect(geminiSetup(input).generation_config?.speech_config).toEqual([{ voice: 'Kore' }]);
  // A language that Google does not document stays out of the speech settings.
  expect(geminiSetup({ ...input, language: 'tlh' }).generation_config?.speech_config).toEqual([
    { voice: 'Kore' },
  ]);
  expect(geminiSetup(input)).not.toHaveProperty('tools');
});

test("the caller's time is the last input, after the state brief with its UTC time", () => {
  const brief = storedExternalEnvelope({
    source: 'runtime',
    kind: 'state',
    id: 'state_1',
    time: '2026-12-26T20:51:00.000Z',
    text: '{}',
  });
  const { input: turns, input_mode } = geminiSetup({
    ...input,
    history: [{ role: 'user', text: 'Hello' }],
    stateBrief: brief,
    callTime: profileText('This voice connection started at 05:51.'),
  });
  const texts = JSON.stringify(turns);
  expect(texts.indexOf('05:51')).toBeGreaterThan(texts.indexOf('2026-12-26T20:51'));
  expect(texts.indexOf('05:51')).toBeGreaterThan(texts.indexOf('Hello'));
  expect((turns as unknown[]).at(-1)).toEqual({
    type: 'user_input',
    content: [{ type: 'text', text: expect.stringContaining('05:51') as string }],
  });
  expect(input_mode).toBe('silent');
});

test('calls keep their identity, run once per ID and refuse what was not offered', () => {
  const adapter = new GeminiTools();
  const f = results();
  try {
    adapter.open({ ...input, tools });
    const first = adapter.request(google.call('one', 'read', { note: null }), 7, 'turn');
    expect(first).toEqual({
      event: {
        type: 'toolRequested',
        providerGen: 7,
        callId: 'one',
        callScope: expect.stringMatching(/^gemini-live:7:/) as string,
        responseId: 'turn',
        name: 'read',
        arguments: '{"note":null}',
        toolRoundId: 'one',
      },
    });
    for (const ignored of [
      google.call('one', 'read', { note: null }),
      google.call('one', 'other'),
      google.call('', 'read'),
      google.call('unnamed', ''),
    ])
      expect(adapter.request(ignored, 7, 'turn')).toEqual({});
    for (const [id, name, args] of [
      ['unknown', 'delete', {}],
      ['list', 'read', []],
      ['text', 'read', 'note'],
      ['number', 'read', 4],
    ] as const)
      expect(adapter.request(google.call(id, name, args), 7, 'turn')).toEqual({
        reply: {
          event_type: 'function_result',
          call_id: id,
          name,
          is_error: true,
          result: { error: 'invalid_call' },
        },
      });
    // A missing argument object means a call without arguments.
    const second = adapter.request({ call_id: 'two', name: 'other' }, 7, 'turn');
    expect(second.event).toMatchObject({ callId: 'two', arguments: '{}', toolRoundId: 'one' });
    expect(adapter.hasPending).toBe(true);
    expect(adapter.result('missing', f.result('succeeded'))).toEqual([]);
    expect(adapter.result('two', f.result('succeeded'))).toEqual([
      {
        event_type: 'function_result',
        call_id: 'two',
        name: 'other',
        is_error: false,
        result: {
          status: 'succeeded',
          result: 'external',
          id: 'succeeded',
          source: 'fixture',
          time: '2026-12-11T00:00:00Z',
          kind: 'tool_result',
        },
      },
    ]);
    expect(adapter.result('two', f.result('succeeded'))).toEqual([]);
    expect(adapter.result('one', f.result('succeeded'))).toHaveLength(1);
    expect(adapter.hasPending).toBe(false);
  } finally {
    f.close();
  }
});

test('only a succeeded or pending outcome is reported without an error', () => {
  const adapter = new GeminiTools();
  const f = results();
  const scopes: string[] = [];
  try {
    for (const status of [
      'succeeded',
      'pending',
      'denied',
      'unavailable',
      'failed',
      'timeout',
      'unknown',
    ]) {
      adapter.open({ ...input, tools });
      const { event } = adapter.request(google.call('one', 'read'), 7, 'another turn');
      scopes.push(event!.callScope);
      expect(adapter.result('one', f.result(status))).toMatchObject([
        {
          call_id: 'one',
          name: 'read',
          is_error: status !== 'succeeded' && status !== 'pending',
          result: { status, result: 'external' },
        },
      ]);
    }
    expect(new Set(scopes).size).toBe(7);
  } finally {
    f.close();
  }
});

test('a repeated call under a new ID gets the outcome of the first and never runs again', () => {
  const adapter = new GeminiTools();
  const f = results();
  const args = { order: '4712', filter: { open: true, tags: ['a', null] } };
  const reordered = { filter: { tags: ['a', null], open: true }, order: '4712' };
  const ask = (id: string, value: object = args, name = 'read') =>
    adapter.request(google.call(id, name, value), 7, 'turn');
  try {
    adapter.open({ ...input, tools });
    expect(ask('first').event).toMatchObject({ callId: 'first' });
    // Still running: the repeat waits for the same outcome.
    expect(ask('repeat', reordered)).toEqual({});
    expect(ask('different', { order: '4713' }).event).toMatchObject({ callId: 'different' });
    expect(ask('elsewhere', args, 'other').event).toMatchObject({ callId: 'elsewhere' });
    expect(adapter.result('repeat', f.result('succeeded'))).toEqual([]);
    expect(adapter.result('first', f.result('succeeded')).map(({ call_id }) => call_id)).toEqual([
      'first',
      'repeat',
    ]);
    // Answered, without new input in between: the stored answer goes out again.
    expect(ask('later').reply).toMatchObject({
      call_id: 'later',
      name: 'read',
      is_error: false,
      result: { status: 'succeeded' },
    });
    adapter.newInput();
    expect(ask('again').event).toMatchObject({ callId: 'again' });
    // New input keeps a running call, so its repeat still joins it.
    adapter.newInput();
    expect(ask('during')).toEqual({});
    adapter.clear();
    expect(adapter.result('again', f.result('succeeded'))).toEqual([]);
    expect(ask('first').event).toMatchObject({ callId: 'first' });
  } finally {
    f.close();
  }
});

test('the stand-in repeats a call: the page sends one request and both IDs their result', async () => {
  const s = geminiFixture();
  const f = results();
  await s.listen({ ...geminiInput, tools });
  // Recorded from Google: the same order is asked again under a new ID.
  s.receive(google.call('call_1', 'read', { order: '4712' }));
  s.receive(google.status('requires_action'));
  s.receive(google.call('call_2', 'read', { order: '4712' }));
  expect(s.ofType('toolRequested')).toHaveLength(1);
  s.live.submitToolResult('call_1', f.result('succeeded'));
  expect(s.commands()).toMatchObject([
    { event_type: 'function_result', call_id: 'call_1', result: { result: 'external' } },
    { event_type: 'function_result', call_id: 'call_2', result: { result: 'external' } },
  ]);
  s.receive(google.call('call_3', 'read', { order: '4712' }));
  expect(s.commands().at(-1)).toMatchObject({ call_id: 'call_3', is_error: false });
  s.receive(google.call('call_4', 'delete'));
  expect(s.commands().at(-1)).toMatchObject({ call_id: 'call_4', is_error: true });
  expect(s.ofType('toolRequested')).toHaveLength(1);
  // After the caller spoke, the same request is a new call.
  s.receive(google.transcriptStart('tr_1', 'user'));
  s.receive(google.call('call_5', 'read', { order: '4712' }));
  expect(s.ofType('toolRequested')).toHaveLength(2);
  s.live.close();
  f.close();
});
