import { expect, test } from 'bun:test';
import { sdkModelProvider } from '@ovh/agents';
import { externalEnvelope } from '@ovh/core';
import { modelAccess } from '../../packages/server/src/platform/model';
import { modelPeer } from './model-peer';
import { modelTurn } from '../model-turn';
import { harness } from '../unit/helpers';
import { rejects } from '../rejections';

for (const adapter of ['anthropic', 'openai', 'openai-compatible']) {
  for (const mode of ['tools', 'empty', 'duplicate', 'invalid', 'stop', 'limit', 'usage-missing']) {
    test(`${adapter}: one step maps ${mode} without SDK execution, retries or provider call identities`, async () => {
      const peer = modelPeer(adapter, mode);
      try {
        const config = {
          adapter,
          stream: false,
          ...(adapter === 'openai' ? { api: 'chat-completions' as const } : {}),
          model: 'fixture',
          base_url: peer.url,
          api_key: 'secret:model-fixture',
        };
        let reads = 0;
        const access = modelAccess(config, {
          home: '.',
          registry: new Map([
            [
              'bun',
              {
                get: () => {
                  reads++;
                  return Promise.resolve('fixture-model-key');
                },
                set: () => Promise.resolve(),
              },
            ],
          ]),
        });
        expect(reads).toBe(0);
        const provider = sdkModelProvider({ config, ...access });
        if (mode === 'invalid')
          await rejects(provider.turn(modelTurn(), new AbortController().signal), '');
        else {
          const result = await provider.turn(modelTurn(), new AbortController().signal);
          expect(result.text).not.toContain('reasoning');
          expect(result.finish).toBe(
            mode === 'limit' ? 'limit' : mode === 'stop' ? 'stop' : 'tools',
          );
          expect(result.toolCalls).toHaveLength(
            mode === 'duplicate' ? 2 : mode === 'stop' || mode === 'limit' ? 0 : 1,
          );
          if (result.toolCalls.length) {
            expect(result.toolCalls[0]).toMatchObject({
              name: 'effect',
              input: { value: 'ok' },
            });
            expect(typeof result.toolCalls[0]!.id).toBe('string');
          }
          if (mode !== 'usage-missing' || adapter === 'anthropic') expect(result.tokens).toBe(5);
          else expect(result.tokens).toBeUndefined();
        }
        expect(peer.requests).toHaveLength(1);
        expect(reads).toBe(1);
        const request = peer.requests[0]!;
        expect(request.path).toBe(
          adapter === 'anthropic' ? '/v1/messages' : '/v1/chat/completions',
        );
        expect(request.headers.get(adapter === 'anthropic' ? 'x-api-key' : 'authorization')).toBe(
          adapter === 'anthropic' ? 'fixture-model-key' : 'Bearer fixture-model-key',
        );
        const serialized = JSON.stringify(request.body);
        expect(serialized).toContain('^ok$');
        expect(serialized).toContain('Profile rules');
        expect(serialized).toContain('Do work');
      } finally {
        peer.close();
      }
    });
  }
  test(`${adapter}: abort interrupts a slow HTTP body and never retries`, async () => {
    const peer = modelPeer(adapter, 'slow');
    const controller = new AbortController();
    try {
      const config = { adapter, model: 'fixture', base_url: peer.url };
      const provider = sdkModelProvider({
        config,
        http: fetch,
        key: () => Promise.resolve('fixture'),
      });
      const result = provider.turn(modelTurn(), controller.signal);
      await peer.ready;
      controller.abort();
      await rejects(result, 'abort');
      expect(peer.requests).toHaveLength(1);
    } finally {
      peer.close();
    }
  });
  test(`${adapter}: history preserves envelopes and replaces provider call IDs with OVH history identities`, async () => {
    const peer = modelPeer(adapter, 'history');
    const { store } = harness();
    const sessionId = store.create('/test').id;
    try {
      const turn = modelTurn();
      const envelope = externalEnvelope(store, sessionId, {
        id: 'result',
        source: 'tool:effect',
        kind: 'tool_result',
        time: '2026-12-11T00:00:00.000Z',
        text: '{"status":"denied"}',
      });
      turn.exchanges = [
        {
          response: {
            text: '',
            toolCalls: [{ name: 'effect', input: { value: 'ok' } }],
            finish: 'tools',
          },
          results: [envelope],
        },
      ];
      const provider = sdkModelProvider({
        config: {
          adapter,
          model: 'fixture',
          base_url: peer.url,
          stream: false,
          ...(adapter === 'openai' ? { api: 'chat-completions' } : {}),
        },
        http: fetch,
        key: () => Promise.resolve('fixture'),
      });
      expect((await provider.turn(turn, new AbortController().signal)).text).toBe('Done');
      const body = JSON.stringify(peer.requests[0]!.body);
      expect(body).toContain('step_0_call_0');
      expect(body).toContain('tool:effect');
      expect(body).toContain('denied');
      expect(body).toContain('external');
      turn.exchanges[0]!.results = [];
      await rejects(provider.turn(turn, new AbortController().signal), 'one envelope');
      expect(peer.requests).toHaveLength(1);
    } finally {
      peer.close();
      store.close();
    }
  });
}

test('unauthenticated compatible endpoints do not inherit SDK environment credentials and permanent authentication errors stop immediately', async () => {
  const peer = modelPeer('openai-compatible', 'error');
  try {
    const config = { adapter: 'openai-compatible', model: 'fixture', base_url: peer.url };
    const provider = sdkModelProvider({ config, ...modelAccess(config, { home: '.' }) });
    await rejects(provider.turn(modelTurn(), new AbortController().signal), 'fixture error');
    expect(peer.requests).toHaveLength(1);
    expect(peer.requests[0]!.headers.has('authorization')).toBe(false);
  } finally {
    peer.close();
  }
});

test('model secret references fail closed without exposing store failures', async () => {
  const config = { adapter: 'anthropic', model: 'fixture', api_key: 'secret:model-fixture' };
  await rejects(
    modelAccess(config, {
      home: '.',
      registry: new Map([
        [
          'bun',
          {
            get: () => Promise.reject(new Error('store-private-detail')),
            set: () => Promise.resolve(),
          },
        ],
      ]),
    }).key(),
    'Model credential unavailable: secret:model-fixture',
  );
  await rejects(
    modelAccess(config, {
      home: '.',
      registry: new Map([
        ['bun', { get: () => Promise.resolve(undefined), set: () => Promise.resolve() }],
      ]),
    }).key(),
    'Model credential unavailable',
  );
  await rejects(
    modelAccess({ adapter: 'openai', model: 'fixture' }, { home: '.' }).key(),
    'reference required',
  );
  process.env['OVH_MODEL_TEST_KEY'] = 'fixture-model-env';
  try {
    expect(
      await modelAccess({ ...config, api_key: 'env:OVH_MODEL_TEST_KEY' }, { home: '.' }).key(),
    ).toBe('fixture-model-env');
  } finally {
    delete process.env['OVH_MODEL_TEST_KEY'];
  }
});

for (const adapter of ['anthropic', 'openai']) {
  test(`${adapter}: SDK environment URLs cannot redirect model credentials`, async () => {
    const peer = modelPeer(adapter, 'stop');
    const variable = adapter === 'anthropic' ? 'ANTHROPIC_BASE_URL' : 'OPENAI_BASE_URL';
    const prior = process.env[variable];
    process.env[variable] = 'https://example.invalid/credential-trap';
    const urls: string[] = [];
    try {
      const provider = sdkModelProvider({
        config: {
          adapter,
          model: 'fixture',
          stream: false,
          ...(adapter === 'openai' ? { api: 'chat-completions' } : {}),
        },
        key: () => Promise.resolve('fixture'),
        http: (url, init) => {
          urls.push(url instanceof Request ? url.url : url.toString());
          return fetch(
            peer.url + (adapter === 'anthropic' ? '/messages' : '/chat/completions'),
            init,
          );
        },
      });
      await provider.turn(modelTurn(), new AbortController().signal);
      expect(urls).toEqual([
        adapter === 'anthropic'
          ? 'https://api.anthropic.com/v1/messages'
          : 'https://api.openai.com/v1/chat/completions',
      ]);
    } finally {
      if (prior === undefined) delete process.env[variable];
      else process.env[variable] = prior;
      peer.close();
    }
  });
}

test('model access rejects malformed credential references before consulting a store', async () => {
  let reads = 0;
  for (const reference of [
    'missing-separator',
    'other:name',
    'secret:',
    'env:',
    '',
    'secret:invalid:name',
  ]) {
    const access = modelAccess(
      { adapter: 'openai', model: 'fixture', api_key: reference },
      {
        home: '.',
        registry: new Map([
          [
            'bun',
            {
              get: () => {
                reads++;
                return Promise.resolve('fixture');
              },
              set: () => Promise.resolve(),
            },
          ],
        ]),
      },
    );
    await rejects(access.key());
  }
  expect(reads).toBe(0);
});

for (const enabled of [false, true, undefined]) {
  test(`OpenRouter compatible URL preserves tool calls and reasoning setting ${enabled}`, async () => {
    const peer = modelPeer('openai-compatible');
    const urls: string[] = [];
    try {
      const provider = sdkModelProvider({
        config: {
          adapter: 'openai-compatible',
          model: 'deepseek/deepseek-v4-flash',
          base_url: 'https://openrouter.ai/api/v1',
          ...(enabled === undefined ? {} : { reasoning_enabled: enabled }),
        },
        key: () => Promise.resolve('fixture-openrouter-key'),
        http: (url, init) => {
          urls.push(url instanceof Request ? url.url : url.toString());
          return fetch(peer.url + '/chat/completions', init);
        },
      });
      const result = await provider.turn(modelTurn(), new AbortController().signal);
      expect(urls).toEqual(['https://openrouter.ai/api/v1/chat/completions']);
      expect(result.toolCalls).toEqual([
        { name: 'effect', input: { value: 'ok' }, id: 'provider-owned' },
      ]);
      expect(peer.requests).toHaveLength(1);
      expect(peer.requests[0]!.body['model']).toBe('deepseek/deepseek-v4-flash');
      expect(peer.requests[0]!.headers.get('authorization')).toBe('Bearer fixture-openrouter-key');
      expect(peer.requests[0]!.body['reasoning']).toEqual(
        enabled === undefined ? undefined : { enabled },
      );
    } finally {
      peer.close();
    }
  });
}

for (const adapter of ['anthropic', 'openai-compatible']) {
  test(`${adapter}: native reasoning and provider tool identities survive the next model turn`, async () => {
    const peer = modelPeer(adapter, 'sequence');
    const { store } = harness();
    const sessionId = store.create('/test').id;
    try {
      const provider = sdkModelProvider({
        config: {
          adapter,
          model: 'fixture',
          base_url: peer.url,
          ...(adapter === 'anthropic' ? { stream: false } : {}),
          provider_options:
            adapter === 'anthropic'
              ? { anthropic: { thinking: { type: 'enabled', budgetTokens: 1024 } } }
              : { compatible: { reasoning: { enabled: true } } },
        },
        http: fetch,
        key: () => Promise.resolve('fixture'),
      });
      const turn = modelTurn();
      const response = await provider.turn(turn, new AbortController().signal);
      expect(response.inputTokens).toBe(2);
      expect(response.outputTokens).toBe(3);
      expect(response.toolCalls[0]!.id).toBe('provider-owned');
      turn.exchanges = [
        {
          response,
          results: [
            externalEnvelope(store, sessionId, {
              id: 'tool-result',
              source: 'tool:effect',
              kind: 'tool_result',
              time: '2026-12-11T00:00:00.000Z',
              text: '{"status":"denied"}',
            }),
          ],
        },
      ];
      await provider.turn(turn, new AbortController().signal);
      const body = JSON.stringify(peer.requests[1]!.body);
      expect(body).toContain('provider-owned');
      expect(body).toContain('Discard private reasoning');
      if (adapter === 'anthropic') expect(body).toContain('fixture-signature');
      else expect(body).toContain('opaque-signed-data');
      expect(body).toContain('denied');
    } finally {
      peer.close();
      store.close();
    }
  });
}

test('DeepSeek thinking is explicitly disabled through the existing compatible provider port', async () => {
  const peer = modelPeer('openai-compatible', 'tools');
  try {
    const provider = sdkModelProvider({
      config: {
        adapter: 'openai-compatible',
        model: 'fixture',
        base_url: peer.url,
        thinking_enabled: false,
      },
      http: fetch,
      key: () => Promise.resolve(undefined),
    });
    await provider.turn(modelTurn(), new AbortController().signal);
    expect(peer.requests[0]!.body).toMatchObject({ thinking: { type: 'disabled' } });
  } finally {
    peer.close();
  }
});

for (const adapter of ['openai', 'openai-compatible']) {
  test(`${adapter} Chat Completions sends generation parameters over SSE`, async () => {
    const peer = modelPeer(adapter, 'stop');
    try {
      const direct = adapter === 'openai';
      const provider = sdkModelProvider({
        config: {
          adapter,
          ...(direct ? { api: 'chat-completions' } : {}),
          model: direct ? 'gpt-4.1' : 'gemma4:31b',
          base_url: peer.url,
          temperature: 0,
          top_p: 0.8,
          frequency_penalty: 0.2,
          presence_penalty: 0,
          seed: 42,
          stop_sequences: ['END'],
          max_output_tokens: 80,
          ...(direct ? { store: false } : { reasoning_effort: 'high' }),
        },
        http: fetch,
        key: () => Promise.resolve(direct ? 'fixture' : undefined),
      });
      const chunks: string[] = [];
      const result = await provider.turn(modelTurn(), new AbortController().signal, (chunk) =>
        chunks.push(chunk),
      );
      expect(chunks.join('')).toBe('Done');
      expect(result.text).toBe('Done');
      const [request] = peer.requests;
      expect(request!.path).toBe('/v1/chat/completions');
      expect(request!.headers.has('authorization')).toBe(direct);
      expect(request!.body).toMatchObject({
        temperature: 0,
        top_p: 0.8,
        frequency_penalty: 0.2,
        presence_penalty: 0,
        seed: 42,
        stop: ['END'],
        stream: true,
        ...(direct
          ? { store: false, max_tokens: 80 }
          : {
              reasoning: { effort: 'high' },
              max_tokens: 80,
              model: 'gemma4:31b',
            }),
      });
    } finally {
      peer.close();
    }
  });
}

for (const mode of ['interrupted', 'unknown-finish']) {
  test(`OpenAI Chat Completions reports ${mode} instead of completing partial text`, async () => {
    const peer = modelPeer('openai', mode);
    try {
      const provider = sdkModelProvider({
        config: {
          adapter: 'openai',
          api: 'chat-completions',
          model: 'gpt-4.1',
          base_url: peer.url,
        },
        http: fetch,
        key: () => Promise.resolve('fixture'),
      });
      const chunks: string[] = [];
      await rejects(
        provider.turn(modelTurn(), new AbortController().signal, (chunk) => chunks.push(chunk)),
        'without a complete response',
      );
      expect(chunks.join('')).toBe('Done');
      expect(peer.requests).toHaveLength(1);
    } finally {
      peer.close();
    }
  });
}
