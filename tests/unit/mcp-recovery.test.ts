import { expect, test } from 'bun:test';
import type { JsonValue } from '@ovh/core/contracts';
import type { McpClient } from '../../packages/tools/src/mcp-client';
import { McpRecovery, retryableArguments } from '../../packages/tools/src/mcp-recovery';

const server = { source: { name: 'sessions' } } as unknown as McpClient;
const schema = { type: 'object' as const, properties: { request_id: { type: 'string' } } };

test('a catalog that is not ready ends recovery with its state and never repeats an action', async () => {
  const cases: [JsonValue, string][] = [
    [{ status: 'needs auth' }, 'needs auth'],
    [{ status: 'failed' }, 'unavailable'],
    ['unexpected', 'unavailable'],
  ];
  for (const [reply, status] of cases) {
    const recovery = new McpRecovery(() => Promise.resolve(reply));
    expect(await recovery.recover(server)).toEqual({ status });
  }
  const ready = new McpRecovery(() => Promise.resolve({ status: 'ready' }));
  expect(await ready.recover(server)).toBeUndefined();
});

test('only a validated request key lets recovery repeat a call', () => {
  const route = (validate?: (value: unknown) => boolean) => ({
    tool: 'ask_session',
    server: {
      source: { config: { idempotency_keys: { ask_session: 'request_id' } } },
    } as unknown as McpClient,
    schema,
    ...(validate ? { validate: validate as never } : {}),
  });
  expect(
    retryableArguments(
      route(() => true),
      { text: 'Which build?' },
      'call_1',
    ),
  ).toEqual({
    text: 'Which build?',
    request_id: 'call_1',
  });
  expect(
    retryableArguments(
      route(() => true),
      { request_id: 'mine' },
      'call_1',
    ),
  ).toEqual({
    request_id: 'mine',
  });
  expect(
    retryableArguments(
      route(() => true),
      'plain text',
      'call_1',
    ),
  ).toEqual({
    request_id: 'call_1',
  });
  expect(
    retryableArguments(
      route(() => false),
      {},
      'call_1',
    ),
  ).toBeUndefined();
  expect(retryableArguments(route(), {}, 'call_1')).toBeUndefined();
  expect(
    retryableArguments({ tool: 'other', schema, server: route().server }, {}, 'call_1'),
  ).toBeUndefined();
  expect(
    retryableArguments(
      { tool: 'ask_session', schema: { type: 'object' }, server: route().server },
      {},
      'call_1',
    ),
  ).toBeUndefined();
});

test('a differently named tool uses its declared idempotency argument', () => {
  const route = {
    tool: 'enqueue_research',
    server: {
      source: { config: { idempotency_keys: { enqueue_research: 'operation_key' } } },
    } as unknown as McpClient,
    schema: { type: 'object' as const, properties: { operation_key: { type: 'string' } } },
    validate: (() => true) as never,
  };
  expect(retryableArguments(route, { text: 'Which build?' }, 'call_2')).toEqual({
    text: 'Which build?',
    operation_key: 'call_2',
  });
});

test('the same tool name and request_id schema without a guarantee never permit replay', () => {
  for (const tool of ['ask_session', 'ask_chief']) {
    const route = {
      tool,
      schema,
      server: { source: { config: {} } } as unknown as McpClient,
      validate: (() => true) as never,
    };
    expect(retryableArguments(route, { request_id: 'known' }, 'call_3')).toBeUndefined();
  }
});

test.each(['', ' ', 42, false])('an invalid explicit key %j never permits replay', (key) => {
  const route = {
    tool: 'enqueue_research',
    schema,
    server: {
      source: { config: { idempotency_keys: { enqueue_research: 'request_id' } } },
    } as unknown as McpClient,
    validate: (() => true) as never,
  };
  expect(retryableArguments(route, { request_id: key }, 'call_4')).toBeUndefined();
});
