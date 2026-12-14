import { expect, test } from 'bun:test';
import { parseId, type UserTranscriptProof } from '@ovh/core/contracts';
import { clock, harness } from './helpers';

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

test('a transcript proof can only be recorded on its own call and cannot be replaced', () => {
  const { store } = harness();
  try {
    const sessionId = store.create('/test').id;
    const other = store.create('/test').id;
    const proof: UserTranscriptProof = {
      sessionId,
      callId: first,
      requestedAt: clock.now(),
      since: clock.now(),
      sinceSequence: null,
      entries: [],
      none: true,
    };
    expect(() => store.remoteMcp.recordProof(proof)).toThrow(
      'MCP tool call is missing from the journal',
    );

    store.putRecord({ id: first, sessionId, state: 'running', data: input });
    expect(() => store.remoteMcp.recordProof({ ...proof, sessionId: other })).toThrow(
      'MCP tool call is missing from the journal',
    );
    store.remoteMcp.recordProof(proof);
    store.remoteMcp.recordProof(proof);
    expect(() =>
      store.remoteMcp.recordProof({
        ...proof,
        requestedAt: '2026-12-10T12:01:00.000Z',
      }),
    ).toThrow('MCP tool call transcript proof changed');
    expect(store.remoteMcp.read(sessionId, first)?.data.userTranscript).toEqual(proof);
  } finally {
    store.close();
  }
});
