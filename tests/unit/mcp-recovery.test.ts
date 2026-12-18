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
  expect(retryableArguments({ tool: 'other', schema }, {}, 'call_1')).toBeUndefined();
  expect(
    retryableArguments({ tool: 'ask_chief', schema: { type: 'object' } }, {}, 'call_1'),
  ).toBeUndefined();
});
