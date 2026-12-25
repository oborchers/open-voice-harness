import { expect, test } from 'bun:test';
import type { LiveEvent } from '@ovh/core/contracts';
import { voiceMcpReload } from '../../packages/server/src/bootstrap/conversation/settings';

test('the tool offer is matched when a connection is ready or has been renewed', async () => {
  let listener!: (event: LiveEvent) => void;
  let matched = 0;
  const provider = {
    adapter: { subscribe: (added: typeof listener) => (listener = added) },
    resolved: () => ({ offerTools: false }),
    profile: () => ({}),
    toolOffer: () => ({ tools: [], unconfirmed: new Map() }),
    admitted: (tools: unknown[]) => tools,
  };
  const services = {
    voiceTools: { named: (tools: unknown[]) => (matched++, tools), room: { exceeded: false } },
    mcpCatalogs: { onChanged() {}, loadMissing() {} },
    mcp: { serverFor: () => undefined, onFound() {} },
    tools: { definitions: () => [] },
  };
  voiceMcpReload(provider as never, services as never, {} as never, () => true);
  const after = async (event: object) => {
    listener(event as LiveEvent);
    await Bun.sleep(1);
    return matched;
  };
  expect(await after({ type: 'transportRenewed', phase: 'started' })).toBe(0);
  expect(await after({ type: 'transportRenewed', phase: 'completed' })).toBe(1);
  expect(await after({ type: 'ready', providerGen: 1 })).toBe(2);
});
