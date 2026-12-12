import { expect, test } from 'bun:test';
import { sdkModelProvider, modelTools } from '@ovh/agents';
import type { ModelConfig } from '@ovh/core/contracts';
import { externalEnvelope } from '@ovh/core';
import { Tools } from '@ovh/tools';
import { harness } from './helpers';
import { rejects } from '../rejections';

import { modelTurn } from '../model-turn';

test('model tools preserve canonical optional arguments and constraints without SDK execution', () => {
  const turn = modelTurn();
  const mapped = modelTools(turn.tools);
  expect(mapped['effect']?.execute).toBeUndefined();
  expect(mapped['effect']?.inputSchema).toMatchObject({
    jsonSchema: turn.tools[0]!.parameters,
  });
  const { store, ids } = harness();
  const sessionId = store.create('/test').id;
  const tools = new Tools({
    envelope: (input) => externalEnvelope(store, sessionId, input),
    now: () => '2026-12-11T00:00:00.000Z',
    next: () => ids.next('call'),
    before: () => Promise.resolve({ allowed: true, reason: '' }),
    event() {},
  });
  tools.register(turn.tools[0]!, () => Promise.resolve(null));
  expect(tools.modelDefinitions()).toEqual(turn.tools);
  expect(tools.definitions()).toEqual([]);
  expect(tools.unavailable).toHaveLength(1);
  store.close();
});

test('model adapter validates selectors, endpoint and explicit credentials', async () => {
  const http = () => Promise.reject(new Error('No unit network'));
  for (const config of [
    { adapter: 'unknown', model: 'test' },
    { adapter: 'openai-compatible', model: 'test' },
  ])
    expect(() =>
      sdkModelProvider({ config, http, key: () => Promise.resolve(undefined) }),
    ).toThrow();
  const config: ModelConfig = { adapter: 'openai', model: 'test' };
  await rejects(
    sdkModelProvider({ config, http, key: () => Promise.resolve(undefined) }).turn(
      modelTurn(),
      new AbortController().signal,
    ),
    'credential',
  );
  const controller = new AbortController();
  controller.abort();
  await rejects(
    sdkModelProvider({ config, http, key: () => Promise.resolve('fixture') }).turn(
      modelTurn(),
      controller.signal,
    ),
    'aborted',
  );
});

test('canonical schemas remain unavailable to Live effects and unknown keywords stay rejected', async () => {
  const { EffectGate } = await import('@ovh/core');
  const { store, ids } = harness();
  const sessionId = store.create('/test').id;
  const boundary = {
    envelope: (input: import('@ovh/core/contracts').ExternalInput) =>
      externalEnvelope(store, sessionId, input),
    now: () => '2026-12-11T00:00:00.000Z',
    next: () => ids.next('call'),
    before: () => Promise.resolve({ allowed: true, reason: '' }),
    event() {},
  };
  const registry = new Tools(boundary);
  let effects = 0;
  registry.register(modelTurn().tools[0]!, () => {
    effects++;
    return Promise.resolve(null);
  });
  registry.register(
    {
      name: 'invalid',
      description: 'Unsupported vocabulary',
      parameters: { type: 'object', unknownConstraint: true },
    },
    () => Promise.resolve(null),
  );
  expect(registry.modelDefinitions()).toHaveLength(1);
  const gate = new EffectGate({ store, sessionId, identity: ids, executor: registry, boundary });
  const valid = await gate.run({
    scope: 'local',
    providerCallId: 'valid',
    providerGen: 1,
    name: 'effect',
    input: {},
  });
  expect(JSON.parse(valid!.text)).toMatchObject({ status: 'unavailable' });
  const result = await gate.run({
    scope: 'local',
    providerCallId: 'invalid',
    providerGen: 1,
    name: 'effect',
    input: { value: 'no' },
  });
  expect(JSON.parse(result!.text)).toMatchObject({ status: 'unavailable' });
  expect(effects).toBe(0);
  store.close();
});

test('compaction history keeps its external summary separate from profile instructions', async () => {
  const { modelMessages } = await import('../../packages/agents/src/model-messages');
  const { store } = harness();
  try {
    const turn = modelTurn();
    turn.summary = externalEnvelope(store, store.create('/test').id, {
      id: 'summary',
      source: 'builtin:context',
      kind: 'tool_result',
      time: '2026-12-11T00:00:00.000Z',
      text: 'Quoted prior decisions',
    });
    turn.compact = true;
    const messages = modelMessages(turn);
    expect(messages).toHaveLength(3);
    expect(messages[0]).toEqual({ role: 'user', content: 'Do work' });
    expect(JSON.stringify(messages[1])).toContain('Quoted prior decisions');
    expect(messages[1]!.role).toBe('user');
    expect(messages[2]!.content).toContain('Summarize this older task history');
    expect(String(turn.instructions)).toBe('Profile rules');
  } finally {
    store.close();
  }
});

test('model inference retries a transient provider response before returning tool calls', async () => {
  let requests = 0;
  const provider = sdkModelProvider({
    config: { adapter: 'openai', model: 'fixture', api: 'chat-completions', stream: false },
    key: () => Promise.resolve('fixture'),
    http: () => {
      requests++;
      if (requests === 1)
        return Promise.resolve(
          Response.json(
            { error: { message: 'Temporary rate limit' } },
            { status: 429, headers: { 'Retry-After': '0' } },
          ),
        );
      return Promise.resolve(
        Response.json({
          id: 'fixture',
          object: 'chat.completion',
          created: 0,
          model: 'fixture',
          choices: [
            {
              index: 0,
              message: { role: 'assistant', content: 'Ready' },
              finish_reason: 'stop',
            },
          ],
        }),
      );
    },
  });
  const result = await provider.turn(modelTurn(), new AbortController().signal);
  expect(result.text).toBe('Ready');
  expect(requests).toBe(2);
});
