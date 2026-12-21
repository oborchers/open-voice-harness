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

test('a client connection grants read tools by default and follows an explicit list', () => {
  // The status tool declares a read effect, so the default needs no grant. Writing needs one.
  expect(permissions({ offerTools: true, needsDispatcher: true })).toMatchObject({
    call: 'missing',
    status: 'allowed',
  });
  // An explicit list decides registration for every tool, reading ones included.
  expect(permissions({ offerTools: true, needsDispatcher: true }, ['mcp_discover'])).toMatchObject({
    call: 'missing',
    status: 'missing',
  });
  expect(
    permissions({ offerTools: true, needsDispatcher: true, readOnlyTools: true }, ['mcp_call']),
  ).toMatchObject({ call: 'unavailable', status: 'missing' });
  expect(
    permissions({ offerTools: true, needsDispatcher: true, readOnlyTools: true }),
  ).toMatchObject({ call: 'unavailable', status: 'allowed' });
});

test('hosted tool execution follows the enabled list and tools can be unavailable', () => {
  expect(permissions({ offerTools: true, needsDispatcher: false })).toMatchObject({
    call: 'allowed',
    status: 'allowed',
  });
  expect(permissions({ offerTools: true, needsDispatcher: false }, ['mcp_call'])).toMatchObject({
    call: 'allowed',
    status: 'missing',
  });
  expect(permissions({ offerTools: false, needsDispatcher: false })).toMatchObject({
    call: 'unavailable',
    status: 'unavailable',
  });
});
