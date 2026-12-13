import { expect, test } from 'bun:test';
import { externalEnvelope, profileText } from '@ovh/core';
import type { LiveEvent } from '@ovh/core/contracts';
import { GeminiTools } from '../../packages/live/src/gemini-tools';
import { geminiSetup } from '../../packages/live/src/gemini-setup';
import { harness } from './helpers';

const input = {
  instructions: profileText('Speak clearly.'),
  history: [],
  model: 'gemini-4-live',
  providerGen: 7,
  voice: 'Kore',
};
const parameters = {
  type: 'object',
  properties: { note: { type: ['string', 'null'] } },
  required: ['note'],
  additionalProperties: false,
};

test('setup preserves the JSON Schema and forwards language only when supplied', () => {
  const { setup } = geminiSetup({
    ...input,
    language: 'de-DE',
    tools: [{ name: 'read', description: 'Read', parameters }],
  });
  expect(setup.generationConfig.speechConfig?.languageCode).toBe('de-DE');
  expect(setup.tools).toEqual([
    {
      functionDeclarations: [
        {
          name: 'read',
          description: 'Read',
          parametersJsonSchema: parameters,
          behavior: 'NON_BLOCKING',
        },
      ],
    },
  ]);
  expect(geminiSetup(input).setup.generationConfig.speechConfig).not.toHaveProperty('languageCode');
});

test('native calls keep their identity, suppress duplicates and discard cancelled results', () => {
  const { store } = harness();
  const id = store.create('/test').id;
  const events: LiveEvent[] = [];
  const tools = new GeminiTools((event) => events.push(event));
  const result = (status: string) =>
    externalEnvelope(store, id, {
      id: status,
      source: 'fixture',
      time: '2026-12-11T00:00:00Z',
      kind: 'tool_result',
      text: JSON.stringify({ status, result: 'external' }),
    });
  const calls = {
    functionCalls: [
      { id: 'one', name: 'read', args: { note: null } },
      { id: 'one', name: 'duplicate' },
      { id: '', name: 'invalid' },
      { id: 'two', name: 'other' },
    ],
  };
  try {
    tools.open(input);
    tools.request(calls, 7, 'turn');
    tools.request(calls, 7, 'turn');
    expect(events).toHaveLength(2);
    expect(events[0]).toMatchObject({
      type: 'toolRequested',
      callId: 'one',
      callScope: expect.stringMatching(/^gemini-live:/) as unknown,
      responseId: 'turn',
      batchSize: 2,
      arguments: '{"note":null}',
    });
    expect(events[1]).toMatchObject({ callId: 'two', batchSize: 2 });
    tools.cancel({ ids: ['one', 'missing', 'one'] }, 7);
    expect(events[2]).toEqual({ type: 'toolCancelled', providerGen: 7, callId: 'one' });
    expect(tools.result('one', result('succeeded'))).toBeUndefined();
    expect(tools.result('two', result('succeeded'))!.toolResponse.functionResponses[0]).toEqual({
      id: 'two',
      name: 'other',
      response: {
        output: {
          status: 'succeeded',
          result: 'external',
          id: 'succeeded',
          source: 'fixture',
          time: '2026-12-11T00:00:00Z',
          kind: 'tool_result',
        },
      },
      scheduling: 'WHEN_IDLE',
    });
    expect(tools.result('two', result('succeeded'))).toBeUndefined();
    for (const status of ['denied', 'unavailable', 'failed', 'timeout', 'unknown']) {
      tools.open(input);
      tools.request(calls, 7, 'another turn');
      expect(tools.result('one', result(status))!.toolResponse.functionResponses[0]).toMatchObject({
        id: 'one',
        name: 'read',
        response: { output: { status, result: 'external' }, error: status },
        scheduling: 'WHEN_IDLE',
      });
    }
    const scopes = events.flatMap((event) =>
      event.type === 'toolRequested' && event.callId === 'one' ? [event.callScope] : [],
    );
    expect(new Set(scopes).size).toBe(6);
  } finally {
    store.close();
  }
});

test('legacy Gemini omits non-blocking declarations and models without scheduling omit it', () => {
  const legacy = 'gemini-3.1-flash-live-preview';
  const tools = [{ name: 'read', description: 'Read', parameters }];
  expect(
    geminiSetup({ ...input, model: legacy, tools }).setup.tools?.[0]?.functionDeclarations[0],
  ).not.toHaveProperty('behavior');
  const { store } = harness();
  try {
    const id = store.create('/test').id;
    const result = externalEnvelope(store, id, {
      id: 'pending',
      source: 'fixture',
      time: '2026-12-11T00:00:00Z',
      kind: 'tool_result',
      text: '{"status":"pending"}',
    });
    const adapter = new GeminiTools(() => {});
    for (const model of [legacy, 'gemini-3.8-live-extended-thinking']) {
      adapter.open({ ...input, model });
      expect(adapter.canSpeakWhilePending).toBe(model !== legacy);
      adapter.request({ functionCalls: [{ id: 'read', name: 'read' }] }, 7, 'turn');
      const reply = adapter.result('read', result)?.toolResponse.functionResponses[0];
      expect(reply).toMatchObject({ response: { output: { status: 'pending' } } });
      expect(reply).not.toHaveProperty('scheduling');
      expect(reply?.response).not.toHaveProperty('error');
    }
  } finally {
    store.close();
  }
});
