import { expect, mock, test } from 'bun:test';
import { EffectGate, externalEnvelope } from '@ovh/core';
import type { ToolBoundary } from '@ovh/core/contracts';
import { installMcpTools } from '../../packages/tools/src/mcp-install';
import type { McpToolsPort } from '../../packages/tools/src/mcp-tools-port';
import { Tools } from '@ovh/tools';
import { harness } from './helpers';

test('malformed MCP arguments say that nothing was sent and how to repeat the call', async () => {
  const { store, ids } = harness();
  const session = store.create('/test');
  const execute = mock(() => Promise.resolve({ status: 'delivered' }));
  const failure = mock(() => {});
  const boundary: ToolBoundary = {
    envelope: (input) => externalEnvelope(store, session.id, input),
    now: () => '2026-12-22T00:00:00.000Z',
    next: () => ids.next('call'),
    before: () => Promise.resolve({ allowed: true, reason: '' }),
    event: (type, data) => store.recordEvent(session.id, type, data),
    failure,
  };
  const tools = new Tools(boundary);
  installMcpTools(tools, {
    execute,
    source: () => 'mcp:fixture',
    knownRoute: () => undefined,
    tasks: undefined,
  } as unknown as McpToolsPort);
  const gate = new EffectGate({
    store,
    sessionId: session.id,
    identity: ids,
    executor: tools,
    boundary,
  });
  const call = async (text: string) =>
    JSON.parse((await gate.invoke('mcp_call', { name: 'fixture__ask', arguments: text })).text) as {
      status: string;
      result: { error?: string };
    };
  try {
    // Both shapes come from a real call: a typographic closing quote and surplus brackets.
    for (const text of [
      '{"text":"Fixture“ ,"wait":false}',
      '{"text":"Fixture","wait":false}}]}}',
    ]) {
      const { status, result } = await call(text);
      expect(status).toBe('failed');
      expect(result.error).toContain('Nothing was sent to fixture__ask');
      expect(result.error).toContain('not valid JSON');
      expect(result.error).toContain('repeat the call once');
    }
    expect(execute).not.toHaveBeenCalled();
    expect(failure).not.toHaveBeenCalled();
    expect((await call('{"text":"Fixture","wait":false}')).status).toBe('succeeded');
    expect(execute).toHaveBeenCalledTimes(1);
  } finally {
    store.close();
  }
});
