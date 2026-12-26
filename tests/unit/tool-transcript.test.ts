import { expect, test } from 'bun:test';
import { parseId } from '@ovh/core/contracts';
import type { Call } from '@ovh/core/contracts';
import { agentTranscript } from '../../packages/core/src/agent-task';
import { callTranscript } from '../../packages/core/src/tool-call';
import { task } from './web-fakes';

test('the tool transcript tracks live approvals and skips repeated record writes', () => {
  const call: Call = {
    id: parseId('call', 'call_00000000000000000000000001'),
    sessionId: parseId('ses', 'ses_00000000000000000000000001'),
    state: 'waiting_input',
    data: {
      scope: 'live:provider',
      providerCallId: 'one',
      providerGen: 1,
      name: 'read',
      input: {},
    },
  };
  expect(callTranscript(call, 'requested')).toMatchObject({
    toolEvent: { kind: 'tool_result', state: 'input_required' },
  });
  expect(callTranscript({ ...call, state: 'running' }, 'waiting_input')).toMatchObject({
    toolEvent: { kind: 'tool_result', state: 'running' },
  });
  expect(callTranscript({ ...call, state: 'failed' }, 'failed')).toBeUndefined();
});

test('a live call persists round and catalog title through its result', () => {
  const record = {
    id: parseId('call', 'call_00000000000000000000000002'),
    sessionId: parseId('ses', 'ses_00000000000000000000000001'),
    state: 'requested',
    data: {
      scope: 'live:provider',
      providerCallId: 'message',
      providerGen: 3,
      toolRoundId: 'round',
      displayName: 'Find a note',
      source: 'mcp:fixture/find_note',
      name: 'fixture__find_note',
      input: { name: 'test' },
    },
  } satisfies Call;
  const event = {
    tool: 'find_note',
    source: 'fixture',
    toolRoundId: 'round',
    displayName: 'Find a note',
  };
  expect(callTranscript(record)).toMatchObject({
    providerGen: 3,
    toolEvent: { ...event, kind: 'tool_call', detail: '{"name":"test"}' },
  });
  expect(callTranscript({ ...record, state: 'unknown' }, 'running')).toMatchObject({
    toolEvent: { ...event, kind: 'tool_result', state: 'unknown' },
  });
  expect(callTranscript(record, 'waiting_input')).toBeUndefined();
  const typed = {
    ...record,
    state: 'waiting_input' as const,
    data: { ...record.data, scope: 'typed' },
  };
  expect(callTranscript(typed, 'requested')).toBeUndefined();
});

test.each(['denied', 'failed'] as const)(
  'a %s agent submission appears as one agent action',
  (state) => {
    const record: Call = {
      id: parseId('call', 'call_00000000000000000000000002'),
      sessionId: parseId('ses', 'ses_00000000000000000000000001'),
      state,
      data: {
        scope: 'typed:provider',
        providerCallId: 'submit',
        providerGen: 1,
        name: 'agent_submit',
        input: { agent: 'worker', prompt: 'Run the tests.' },
      },
    };
    expect(callTranscript({ ...record, state: 'requested' })).toBeUndefined();
    expect(callTranscript(record, 'requested')).toMatchObject({
      toolEvent: { kind: 'agent_call', state, source: 'worker', title: 'Run the tests.' },
    });
  },
);

test.each([
  ['unknown', 'Agent task outcome could not be verified.'],
  ['completed', 'Agent task completed.'],
] as const)('an %s agent task without output retains a readable status', (state, text) => {
  expect(agentTranscript(task(state), 'running')).toMatchObject({
    toolEvent: { kind: 'agent_result', state },
    text,
  });
});

test.each(['failed', 'cancelled'] as const)(
  'an agent task that %s retains its explanation',
  (state) => {
    const record = task(state);
    record.data['startError'] = 'No process was started.';
    expect(agentTranscript(record, 'starting')).toMatchObject({
      toolEvent: { kind: 'agent_result', state },
      text: 'No process was started.',
    });
  },
);
