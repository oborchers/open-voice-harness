import { expect, test } from 'bun:test';
import type { RuntimeConfig } from '@ovh/core/contracts';
import { mcpToolPermissions } from '../../packages/server/src/bootstrap/mcp-permissions';

type Profile = RuntimeConfig['profile'];

function permissions(
  resolved: { offerTools: boolean; needsDispatcher: boolean; readOnlyTools?: true },
  enabled?: string[],
) {
  const profile = {
    live: { adapter: 'fixture' },
    ...(enabled ? { tools: { enabled } } : {}),
  } as unknown as Profile;
  const loaded = { config: { values: { profile }, origins: {} }, workspace: undefined };
  const registry = { resolveLive: () => ({ resolved }) };
  return mcpToolPermissions(loaded as never, () => loaded as never, registry as never, undefined);
}

test('client tool execution shows the same grants as the call catalog', () => {
  // Read tools run on a client connection without a grant, so Settings must not say missing.
  expect(permissions({ offerTools: true, needsDispatcher: true }, ['mcp_discover'])).toMatchObject({
    call: 'missing',
    result: 'allowed',
    tasks: 'allowed',
  });
  expect(
    permissions({ offerTools: true, needsDispatcher: true, readOnlyTools: true }, [
      'mcp_call',
      'mcp_discover',
    ]),
  ).toMatchObject({ call: 'unavailable', result: 'allowed', tasks: 'allowed' });
});

test('hosted tool execution follows the enabled list and tools can be unavailable', () => {
  expect(permissions({ offerTools: true, needsDispatcher: false })).toMatchObject({
    call: 'allowed',
    tasks: 'allowed',
  });
  expect(permissions({ offerTools: true, needsDispatcher: false }, ['mcp_call'])).toMatchObject({
    call: 'allowed',
    tasks: 'missing',
  });
  expect(permissions({ offerTools: false, needsDispatcher: false })).toMatchObject({
    call: 'unavailable',
    tasks: 'unavailable',
  });
});
