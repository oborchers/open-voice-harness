import { expect, test } from 'bun:test';
import { parseId } from '@ovh/core/contracts';
import { harness } from './helpers';

const first = parseId('call', 'call_00000000000000000000000001');
const second = parseId('call', 'call_00000000000000000000000002');
const input = {
  scope: 'live:provider',
  providerCallId: 'call',
  providerGen: 1,
  name: 'mcp_call',
  input: {},
};

test('the MCP tool journal reads only valid calls in the owner conversation', () => {
  const { store } = harness();
  try {
    const sessionId = store.create('/test').id;
    const other = store.create('/test').id;
    store.putRecord({ id: first, sessionId, state: 'running', data: input });
    expect(store.remoteMcp.read(sessionId, first)?.data).toEqual(input);
    expect(store.remoteMcp.read(other, first)).toBeUndefined();
    expect(store.remoteMcp.read(sessionId, 'temporary-mcp-result')).toBeUndefined();
    store.putRecord({ id: second, sessionId, state: 'running', data: {} });
    expect(() => store.remoteMcp.read(sessionId, second)).toThrow('Invalid persisted tool call');
  } finally {
    store.close();
  }
});
