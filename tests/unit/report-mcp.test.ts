import { expect, test } from 'bun:test';
import { effectiveConfig, parseEvent } from '@ovh/core';
import type { JsonValue } from '@ovh/core/contracts';
import { sessionReport } from '../../packages/server/src/ingress/report';

const profile = effectiveConfig([], false).values.profile;
function event(type: string, seq: number, data: JsonValue) {
  return parseEvent({
    schemaVersion: 1,
    type,
    seq,
    time: new Date(seq * 1000).toISOString(),
    data,
    sessionId: 'ses_00000000000000000000000000',
    source: 'synthetic',
    refs: [],
    clientGen: 0,
    providerGen: 0,
  });
}
function observation(seq: number, callId: string, delivery: string, reason = 'auth_required') {
  return event('mcp.observation', seq, {
    server: 'remote',
    transport: 'http',
    phase: 'call',
    previousState: 'ready',
    state: 'ready',
    callId,
    delivery,
    reason,
  });
}

test('parallel MCP actions correlate only by invocation identity, including preflight auth and dispatched auth failure', () => {
  const report = sessionReport(
    [
      event('tool.requested', 1, { id: 'a', name: 'mcp_call', input: { name: 'remote__one' } }),
      event('tool.requested', 2, { id: 'b', name: 'mcp_call', input: { name: 'remote__two' } }),
      observation(3, 'a', 'not_sent'),
      observation(4, 'b', 'unknown'),
      event('tool.needs auth', 5, { id: 'b', name: 'mcp_call' }),
      event('tool.needs auth', 6, { id: 'a', name: 'mcp_call' }),
      event('tool.needs auth', 7, { id: 'unobserved', name: 'mcp_call' }),
    ],
    profile,
  );
  expect(report.status).toBe('FAIL');
  expect(report.toolFailures.map(({ delivery }) => delivery)).toEqual([
    'unknown',
    'not_sent',
    'unknown',
  ]);
  expect(report.toolFailures.map(({ server }) => server)).toEqual(['remote', 'remote', undefined]);
});

test('individual non-MCP failures are visible without delivery claims or a new FAIL rule', () => {
  for (const type of [
    'tool.failed',
    'tool.timeout',
    'tool.unavailable',
    'tool.needs auth',
    'tool.unknown',
  ]) {
    const report = sessionReport([event(type, 1, { id: 'other', name: 'local_read' })], profile);
    expect(report.status).toBe('PASS');
    expect(report.information.map(({ check }) => check)).toEqual(['tool_failure']);
    expect(report.toolFailures[0]?.delivery).toBeUndefined();
    expect(report.information[0]?.detail).not.toContain('dispatch');
  }
});

test('a normal MCP tool error stays informational while a locally blocked MCP action fails', () => {
  const log = [
    observation(1, 'a', 'unknown', 'protocol_error'),
    event('tool.failed', 2, { id: 'a', name: 'mcp_call' }),
  ];
  expect(sessionReport(log, profile).status).toBe('PASS');
  const blocked = sessionReport(
    [
      observation(1, 'a', 'not_sent', 'backoff'),
      event('tool.failed', 2, { id: 'a', name: 'mcp_call' }),
    ],
    profile,
  );
  expect(blocked.status).toBe('FAIL');
  expect(blocked.toolFailures[0]?.delivery).toBe('not_sent');
});

test('idle MCP connection failure produces its own finding and later recovery does not erase it', () => {
  const report = sessionReport(
    [
      event('mcp.observation', 1, {
        server: 'remote',
        phase: 'transport',
        previousState: 'ready',
        state: 'unavailable',
        reason: 'connection_closed',
      }),
      event('mcp.observation', 2, {
        server: 'remote',
        phase: 'connect',
        previousState: 'unavailable',
        state: 'ready',
        reason: 'connected',
      }),
    ],
    profile,
  );
  expect(report.status).toBe('FAIL');
  expect(report.findings.map(({ check }) => check)).toEqual(['mcp_connection_failure']);
  expect(report.timeline.map(({ observations }) => observations['server'])).toEqual([
    'remote',
    'remote',
  ]);
});

test('unknown outcomes do not change the existing repeated-failure rule', () => {
  const result = sessionReport(
    [
      event('tool.unknown', 1, { id: 'a', name: 'mcp_call' }),
      event('tool.unknown', 2, { id: 'b', name: 'mcp_call' }),
    ],
    profile,
  );
  expect(result.findings.map(({ check }) => check)).toEqual(['tool_failure', 'tool_failure']);
});

test('an unused server that needs login or cannot connect is information, while a blocked action fails', () => {
  for (const state of ['needs auth', 'unavailable']) {
    const initial = event('mcp.observation', 1, {
      server: 'remote',
      transport: 'http',
      phase: 'connect',
      previousState: 'idle',
      state,
      reason: 'auth_required',
    });
    const unused = sessionReport([initial], profile);
    expect(unused.status).toBe('PASS');
    expect(unused.information.map(({ check }) => check)).toEqual(['mcp_initial_state']);
    const used = sessionReport(
      [
        initial,
        observation(2, 'a', 'not_sent'),
        event('tool.needs auth', 3, { id: 'a', name: 'mcp_call' }),
      ],
      profile,
    );
    expect(used.status).toBe('FAIL');
    expect(used.findings.map(({ check }) => check)).toEqual(['tool_failure']);
    expect(used.toolFailures[0]?.delivery).toBe('not_sent');
  }
});

test('user cancellation remains distinct from failure even when a tool emits failed', () => {
  const result = sessionReport(
    [
      observation(1, 'a', 'unknown', 'cancelled'),
      event('tool.failed', 2, { id: 'a', name: 'mcp_call' }),
    ],
    profile,
  );
  expect(result.status).toBe('PASS');
  expect(result.toolFailures[0]?.reason).toBe('cancelled');
  expect(result.toolFailures[0]?.delivery).toBe('unknown');
  expect(result.information[0]?.detail).toContain('cancelled');
});
