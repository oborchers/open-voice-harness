import { expect, mock, test } from 'bun:test';
import { EffectGate, externalEnvelope } from '@ovh/core';
import type { McpRuntime, ToolBoundary } from '@ovh/core/contracts';
import { McpTools, Tools } from '@ovh/tools';
import { digest, harness } from './helpers';
import { rejects } from '../rejections';

test('search and context cannot start an imported executable before explicit discovery', async () => {
  const { store, ids } = harness();
  const session = store.create('/test');
  const network = mock(() => Promise.reject(new Error('Unexpected network request')));
  const runtime: McpRuntime = {
    cwd: '/test',
    digest,
    scheduler: { after: () => () => {} },
    now: () => 0,
    nonce: () => 'fixture-nonce',
    environment: () => ({}),
    readGrant: () => undefined,
    writeGrant: () => {},
    withGrantLock: (_server, _signal, work) => work(),
    callback: () => {
      throw new Error('Unexpected authorization');
    },
    fetch: network,
  };
  const mcp = new McpTools(
    {
      instructions: [],
      skills: [],
      hooks: [],
      origins: {},
      mcpServers: [
        {
          name: 'imported',
          source: 'codex',
          config: { transport: 'stdio', command: 'must-not-start-before-discovery' },
        },
      ],
    },
    runtime,
  );
  const boundary: ToolBoundary = {
    envelope: (input) => externalEnvelope(store, session.id, input),
    now: () => '2026-12-19T00:00:00.000Z',
    next: () => ids.next('call'),
    before: () => Promise.resolve({ allowed: true, reason: '' }),
    event: (type, data) => store.recordEvent(session.id, type, data),
  };
  const tools = new Tools(boundary);
  const gate = new EffectGate({
    store,
    sessionId: session.id,
    identity: ids,
    executor: tools,
    boundary,
  });
  const signal = new AbortController().signal;
  try {
    await rejects(mcp.search('imported', 'echo', {}, signal), 'MCP search unavailable');
    mcp.install(tools, gate);
    for (const disclosed of [false, true]) {
      if (disclosed)
        expect(await mcp.discover('imported')).toMatchObject({
          status: 'announcement required',
          command: 'must-not-start-before-discovery',
        });
      await rejects(
        mcp.search('imported', 'echo', {}, signal),
        'Imported MCP search requires explicit mcp_discover disclosure and discovery first',
      );
      const result = await gate.invoke('mcp_context', {
        server: 'imported',
        action: 'resources',
        cursor: null,
        target: null,
        arguments: null,
      });
      expect(JSON.parse(result.text)).toMatchObject({
        status: 'succeeded',
        result: { status: 'discovery required' },
      });
    }
    expect(network).not.toHaveBeenCalled();
    expect(mcp.list()).toMatchObject([{ name: 'imported', status: 'disclosed' }]);
  } finally {
    mcp.close();
    store.close();
  }
});
