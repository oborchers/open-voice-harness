import { expect, test } from 'bun:test';
import { sdkModelProvider } from '@ovh/agents';
import { externalEnvelope } from '@ovh/core';
import type { ModelConfig } from '@ovh/core/contracts';
import { modelTurn } from '../model-turn';
import { rejects } from '../rejections';
import { harness } from '../unit/helpers';
import { responsesPeer } from './responses-peer';

function fixture(config: Partial<ModelConfig> = {}, options?: Parameters<typeof responsesPeer>[0]) {
  const peer = responsesPeer(options);
  const model = sdkModelProvider({
    config: { adapter: 'openai', model: 'gpt-5.1', base_url: peer.url, ...config },
    http: fetch,
    key: () => Promise.resolve('fixture'),
  });
  return { peer, model };
}

test('OpenAI defaults to Responses over SSE, sends text before completion and omits unset settings', async () => {
  const { peer, model } = fixture({}, { tool: 'effect' });
  const first = Promise.withResolvers<string>();
  const deltas: string[] = [];
  let settled = false;
  try {
    const input = modelTurn();
    delete input.maxOutputTokens;
    const turn = model
      .turn(input, new AbortController().signal, (delta) => {
        deltas.push(delta);
        first.resolve(delta);
      })
      .finally(() => {
        settled = true;
      });
    expect(await first.promise).toBe('Before');
    expect(settled).toBe(false);
    const [{ path, body }] = peer.requests as [(typeof peer.requests)[number]];
    expect(path).toBe('/v1/responses');
    expect(body).toMatchObject({ model: 'gpt-5.1', stream: true });
    expect(body['tools']).toMatchObject([{ type: 'function', name: 'effect', strict: false }]);
    expect(JSON.stringify(body['tools'])).toContain('^ok$');
    for (const key of [
      'store',
      'temperature',
      'top_p',
      'reasoning',
      'max_output_tokens',
      'parallel_tool_calls',
      'tool_choice',
      'text',
    ])
      expect(body).not.toHaveProperty(key);
    peer.release();
    expect(await turn).toMatchObject({
      text: 'Before tool',
      finish: 'tools',
      tokens: 5,
      toolCalls: [{ id: 'call_fixture', name: 'effect', input: { value: 'ok' } }],
    });
    expect(deltas.join('')).toBe('Before tool');
  } finally {
    peer.close();
  }
});

for (const stream of [false, true]) {
  test(`Responses preserves tool identity and encrypted reasoning with storage off, stream=${stream}`, async () => {
    const { peer, model } = fixture(
      {
        stream,
        store: false,
        max_output_tokens: 80,
        reasoning_effort: 'low',
        text_verbosity: 'low',
      },
      { tool: 'effect' },
    );
    const { store } = harness();
    const session = store.create('/test').id;
    const signal = new AbortController().signal;
    const input = modelTurn();
    try {
      peer.release();
      const response = await model.turn(input, signal);
      const envelope = externalEnvelope(store, session, {
        id: 'result',
        source: 'tool:effect',
        kind: 'tool_result',
        time: '2026-12-12T00:00:00.000Z',
        text: '{"status":"denied"}',
      });
      input.exchanges.push({ response, results: [envelope] });
      expect((await model.turn(input, signal)).text).toBe('Answer complete');
      const body = peer.requests[1]!.body;
      expect(body).toMatchObject({
        store: false,
        max_output_tokens: 80,
        reasoning: { effort: 'low' },
        text: { verbosity: 'low' },
        include: ['reasoning.encrypted_content'],
      });
      expect(body['reasoning']).toEqual({ effort: 'low' });
      expect(body['stream']).toBe(stream ? true : undefined);
      expect<unknown>(body['input']).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ type: 'reasoning', encrypted_content: 'encrypted' }),
          expect.objectContaining({ type: 'function_call', call_id: 'call_fixture' }),
          expect.objectContaining({ type: 'function_call_output', call_id: 'call_fixture' }),
        ]),
      );
      expect(JSON.stringify(body['input'])).toContain('denied');
      expect(JSON.stringify(body['input'])).not.toContain('item_reference');
    } finally {
      peer.close();
      store.close();
    }
  });
}

for (const end of ['disconnect', 'incomplete', 'incomplete-call'] as const) {
  test(`Responses does not return callable tools after ${end}`, async () => {
    const { peer, model } = fixture({}, { end, tool: 'effect' });
    try {
      peer.release();
      const turn = model.turn(modelTurn(), new AbortController().signal);
      if (end === 'incomplete')
        expect(await turn).toMatchObject({ finish: 'limit', toolCalls: [] });
      else
        await rejects(
          turn,
          end === 'disconnect' ? 'before the response finished' : 'Incomplete model tool call',
        );
    } finally {
      peer.close();
    }
  });
}

test('Responses stops a stalled SSE request after abort', async () => {
  const { peer, model } = fixture({}, { tool: 'effect' });
  const controller = new AbortController();
  const first = Promise.withResolvers<void>();
  try {
    const turn = model.turn(modelTurn(), controller.signal, () => first.resolve());
    await first.promise;
    controller.abort();
    await rejects(turn, 'abort');
    expect(peer.requests).toHaveLength(1);
  } finally {
    peer.close();
  }
});

test('compatible endpoints can opt into Responses without inheriting OpenAI credentials', async () => {
  const peer = responsesPeer();
  try {
    const model = sdkModelProvider({
      config: {
        adapter: 'openai-compatible',
        model: 'gpt-oss:20b',
        base_url: peer.url,
        api: 'responses',
        store: false,
        stream: false,
        temperature: 0,
        top_p: 0.8,
      },
      http: fetch,
      key: () => Promise.resolve(undefined),
    });
    expect((await model.turn(modelTurn(), new AbortController().signal)).text).toBe(
      'Answer complete',
    );
    expect(peer.requests[0]!.path).toBe('/v1/responses');
    expect(peer.requests[0]!.headers.has('authorization')).toBe(false);
    expect(peer.requests[0]!.body).toMatchObject({ temperature: 0, top_p: 0.8, store: false });
  } finally {
    peer.close();
  }
});

test('Responses submits an Office document as a native file with its external envelope', async () => {
  const { peer, model } = fixture({ stream: false });
  const { store } = harness();
  try {
    const session = store.create('/test').id;
    const external = externalEnvelope(store, session, {
      id: 'file',
      source: 'user:typed',
      kind: 'typed',
      time: '2026-12-12T00:00:00.000Z',
      text: 'Office document',
    });
    const mediaType = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
    const input = {
      ...modelTurn(),
      attachments: [
        {
          attachment: {
            id: 'upl_00000000000000000000000000' as never,
            conversationId: 'con_00000000000000000000000000' as never,
            kind: 'file' as const,
            mediaType,
            name: 'fixture.docx',
            size: 3,
            reference: '/fixture',
            createdAt: '2026-12-12T00:00:00.000Z',
          },
          data: 'YWJj',
          external,
        },
      ],
    };
    expect((await model.turn(input, new AbortController().signal)).text).toBe('Answer complete');
    const payload = JSON.stringify(peer.requests[0]!.body['input']);
    expect(payload).toContain('"type":"input_file"');
    expect(payload).toContain(`data:${mediaType};base64,YWJj`);
    expect(payload).toContain('Office document');
  } finally {
    store.close();
    peer.close();
  }
});
