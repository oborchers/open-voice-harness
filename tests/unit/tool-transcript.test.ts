import { expect, test } from 'bun:test';
import { parseId } from '@ovh/core/contracts';
import type { Call } from '@ovh/core/contracts';
import { agentTranscript, callTranscript } from '../../packages/core/src/tool-transcript';
import { task } from './web-fakes';

test('the tool transcript skips approval transitions and repeated record writes', () => {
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
  expect(callTranscript(call, 'requested')).toBeUndefined();
  expect(callTranscript({ ...call, state: 'running' }, 'waiting_input')).toBeUndefined();
  expect(callTranscript({ ...call, state: 'failed' }, 'failed')).toBeUndefined();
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
