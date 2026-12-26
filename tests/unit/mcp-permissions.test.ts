import { expect, test } from 'bun:test';
import type { RuntimeConfig } from '@ovh/core/contracts';
import { mcpToolPermissions } from '../../packages/server/src/bootstrap/mcp-permissions';

type Profile = RuntimeConfig['profile'];

function permissions(resolved: { offerTools: boolean }, enabled?: string[]) {
  const profile = {
    live: { adapter: 'fixture' },
    ...(enabled ? { tools: { enabled } } : {}),
  } as unknown as Profile;
  const loaded = { config: { values: { profile }, origins: {} }, workspace: undefined };
  const registry = { resolveLive: () => ({ resolved }) };
  return mcpToolPermissions(loaded as never, () => loaded as never, registry as never, undefined);
}

test('hosted tool execution follows the enabled list and tools can be unavailable', () => {
  expect(permissions({ offerTools: true })).toMatchObject({
    call: 'allowed',
    status: 'allowed',
  });
  expect(permissions({ offerTools: true }, ['mcp_call'])).toMatchObject({
    call: 'allowed',
    status: 'missing',
  });
  expect(permissions({ offerTools: false })).toMatchObject({
    call: 'unavailable',
    status: 'unavailable',
  });
});
